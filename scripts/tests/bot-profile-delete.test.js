import assert from "node:assert/strict";
import { mkdtempSync, existsSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createBotStore } from "../../src/bots/store.js";
import { createBotsHttpHandler } from "../../src/bots/router.js";
import { extractBotLibraryItems, renderBotProfileModalMarkup } from "../../src/ui/public/bot-profile-module.js";
import { UI_LOCALES } from "../../src/ui/copy.js";

function makeTempDir(prefix) {
  return mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeMockRes() {
  const out = { status: 0, body: null, headers: {} };
  return {
    out,
    setHeader(k, v) { out.headers[k.toLowerCase()] = v; },
    writeHead(status, headers) { out.status = status; Object.assign(out.headers, headers || {}); },
    end(payload) { out.body = payload ? JSON.parse(String(payload)) : null; },
  };
}

function makeReq(method, body = null) {
  return {
    method,
    headers: { "content-type": "application/json" },
    async *[Symbol.asyncIterator]() {
      if (body !== null) yield Buffer.from(JSON.stringify(body));
    },
  };
}

async function readJsonBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
}

test("store.remove deletes bot dir and db rows while guarding running deliveries", () => {
  const root = makeTempDir("lmcp-bot-del-");
  try {
    const store = createBotStore({ dataDir: root, deviceId: "home" });
    const botA = store.create({ botId: "bot-a", name: "Bot A", ownerId: "u1" });
    const botB = store.create({ botId: "bot-b", name: "Bot B", ownerId: "u1" });
    store.beginDelivery(botA.botId, { deliveryId: "del-1", contentHash: "a".repeat(64) });
    assert.throws(() => store.remove(botA.botId), (err) => err?.code === "BOT_BUSY");
    assert.ok(store.get(botA.botId));

    store.failUnsentDelivery(botA.botId, "del-1");
    const res = store.remove(botA.botId);
    assert.deepEqual(res, { botId: "bot-a", removed: true });
    assert.equal(store.get(botA.botId), null);
    assert.equal(store.runtime(botA.botId), null);
    assert.equal(existsSync(path.join(root, "bots", "bot-a")), false);
    assert.ok(store.get(botB.botId));
    assert.deepEqual(store.list().map((b) => b.botId), ["bot-b"]);
    store.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("DELETE /api/ui/bots/:id handles busy guard, room cleanup, external revoke, and GET localSkills", async () => {
  const root = makeTempDir("lmcp-bot-api-del-");
  let store = null;
  try {
    store = createBotStore({ dataDir: root, deviceId: "home" });
    const local = store.create({ botId: "local-1", name: "Local One", ownerId: "u1", defaultEngine: "codex" });
    const ext = store.create({ botId: "ext-1", name: "Ext One", ownerId: "u1", runtimeKind: "external" });

    const removedRoomsCalls = [];
    const revokedIds = [];
    let authorityReady = false;
    let broadcasts = 0;

    const handler = createBotsHttpHandler({
      getStore: async () => store,
      getOwnerId: () => "u1",
      getExternalBotAdapter: async () => ({
        isAuthorityReady: () => authorityReady,
        revoke: async (botId) => { revokedIds.push(botId); },
      }),
      sessionCtl: {
        getPermissionMode: async () => ({ available: true, options: [{ id: "default" }] }),
      },
      listLocalSkills: () => [{ name: "my-skill", description: "Does things", path: "C:/secret/path", sourceLabel: "user", pinned: true }],
      removeBotFromRooms: async (botId) => { removedRoomsCalls.push(botId); return 2; },
      broadcastBotUpdate: () => { broadcasts += 1; },
      readJsonBody,
      sendJson: (res, status, payload) => { res.out.status = status; res.out.body = payload; },
    });

    // GET includes sanitized localSkills without leaking path
    const getRes = makeMockRes();
    await handler(makeReq("GET"), getRes, new URL("http://localhost/api/ui/bots/local-1"), { isOwner: true });
    assert.equal(getRes.out.status, 200);
    assert.equal(getRes.out.body.localSkillsCount, 1);
    assert.equal(getRes.out.body.localSkills[0].name, "my-skill");
    assert.equal(Object.hasOwn(getRes.out.body.localSkills[0], "path"), false);

    // PATCH persists notificationsEnabled in guardrails
    const patchRes = makeMockRes();
    await handler(makeReq("PATCH", { guardrails: { notificationsEnabled: false } }), patchRes, new URL("http://localhost/api/ui/bots/local-1"), { isOwner: true });
    assert.equal(patchRes.out.status, 200);
    assert.equal(patchRes.out.body.bot.guardrails.notificationsEnabled, false);

    // 409 when running delivery exists
    store.beginDelivery(local.botId, { deliveryId: "run-1", contentHash: "b".repeat(64) });
    const busyRes = makeMockRes();
    await handler(makeReq("DELETE"), busyRes, new URL("http://localhost/api/ui/bots/local-1"), { isOwner: true });
    assert.equal(busyRes.out.status, 409);
    assert.equal(busyRes.out.body.code, "BOT_BUSY");
    assert.equal(removedRoomsCalls.length, 0);

    // succeeds after clearing running delivery
    store.failUnsentDelivery(local.botId, "run-1");
    const delRes = makeMockRes();
    await handler(makeReq("DELETE"), delRes, new URL("http://localhost/api/ui/bots/local-1"), { isOwner: true });
    assert.equal(delRes.out.status, 200);
    assert.deepEqual(delRes.out.body, { ok: true, botId: "local-1", removedRooms: 2 });
    assert.deepEqual(removedRoomsCalls, ["local-1"]);
    assert.equal(broadcasts, 2);

    // second DELETE returns 404
    const missingRes = makeMockRes();
    await handler(makeReq("DELETE"), missingRes, new URL("http://localhost/api/ui/bots/local-1"), { isOwner: true });
    assert.equal(missingRes.out.status, 404);

    // external bot refuses when authority unavailable
    const ext503 = makeMockRes();
    await handler(makeReq("DELETE"), ext503, new URL("http://localhost/api/ui/bots/ext-1"), { isOwner: true });
    assert.equal(ext503.out.status, 503);
    assert.ok(store.get(ext.botId));

    // external bot revokes then deletes when authority ready
    authorityReady = true;
    const extOk = makeMockRes();
    await handler(makeReq("DELETE"), extOk, new URL("http://localhost/api/ui/bots/ext-1"), { isOwner: true });
    assert.equal(extOk.out.status, 200);
    assert.deepEqual(revokedIds, ["ext-1"]);
    assert.equal(store.get(ext.botId), null);
  } finally {
    store?.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("bot-profile-module extracts safe library items and renders all sub-views without XSS", () => {
  const lib = extractBotLibraryItems({
    sessionDetail: {
      timeline: [
        {
          timestamp: "2026-12-23",
          attachments: [
            { id: "a1", name: "photo.png", kind: "image", mime: "image/png" },
            { id: "a2", name: "notes.pdf", kind: "file", mime: "application/pdf" },
          ],
          text: "Check https://example.com/docs and ![pic](https://example.com/x.png) not javascript:alert(1)",
        },
      ],
    },
    memoryTopics: ["car.md"],
    soul: "Ref: https://github.com/ssesweb/local-mcp",
  });
  assert.equal(lib.media.length, 2);
  assert.equal(lib.links.length, 2);
  assert.equal(lib.links.some((l) => l.href.startsWith("javascript:")), false);
  assert.equal(lib.files.length, 2);

  const copy = UI_LOCALES.zh.rooms;
  const xssName = '<img src=x onerror="alert(1)">';
  const baseProfile = {
    botId: "b1",
    view: "home",
    menuOpen: true,
    automations: [{ id: "a1", name: "Daily Check", when: "09:00", enabled: true }],
    connectors: [{ kind: "slack", label: "Slack", status: "connected", enabled: false }],
    localSkills: [{ name: "my-skill", description: "Helper" }],
    localSkillsCount: 1,
    memoryTopics: ["car.md"],
  };
  const bot = { botId: "b1", name: xssName, skills: ["role-skill"], guardrails: { notificationsEnabled: true } };

  const homeHtml = renderBotProfileModalMarkup({ profile: baseProfile, bot, copy, renderBotAvatar: () => "<svg></svg>" });
  assert.doesNotMatch(homeHtml, /<img src=x/);
  assert.match(homeHtml, /data-action="bot-profile-copy-id"/);
  assert.match(homeHtml, /data-action="bot-delete-prompt"/);
  assert.match(homeHtml, /data-action="bot-profile-notify-toggle"/);
  assert.match(homeHtml, /data-action="bot-profile-edit"/);

  for (const view of ["library", "automations", "connectors", "skills", "confirm-delete"]) {
    const html = renderBotProfileModalMarkup({ profile: { ...baseProfile, view }, bot, copy, renderBotAvatar: () => "<svg></svg>" });
    assert.match(html, new RegExp(`data-bp-view="${view}"`));
    assert.doesNotMatch(html, /<img src=x/);
  }

  const extHomeHtml = renderBotProfileModalMarkup({
    profile: { ...baseProfile, botId: "ext_1" },
    bot: { botId: "ext_1", name: "AtaGrok", runtimeKind: "external", source: "Grok Bot", description: "External helper" },
    copy,
    renderBotAvatar: () => "<svg></svg>",
  });
  assert.match(extHomeHtml, /data-action="bot-profile-edit" data-bot-id="ext_1"/);
  assert.match(extHomeHtml, /AtaGrok/);
  assert.match(extHomeHtml, /Grok Bot/);
  assert.doesNotMatch(extHomeHtml, /data-action="bot-profile-notify-toggle"/);
});

test("DELETE /api/ui/bots/:id reconciles result_verification-only and expired running deliveries before checking BOT_BUSY", async () => {
  const root = makeTempDir("lmcp-bot-del-reconcile-");
  let store = null;
  try {
    store = createBotStore({ dataDir: root, deviceId: "home" });
    store.create({ botId: "b_rv", name: "RV Bot", ownerId: "u1", defaultEngine: "antigravity" });
    store.create({ botId: "b_exp", name: "Exp Bot", ownerId: "u1", defaultEngine: "antigravity" });
    store.create({ botId: "b_live", name: "Live Bot", ownerId: "u1", defaultEngine: "antigravity" });

    store.beginDelivery("b_rv", { deliveryId: "d_rv", contentHash: "c".repeat(64) });
    store.attachDeliveryTask("b_rv", "d_rv", "tsk_rv_1");

    store.beginDelivery("b_exp", { deliveryId: "d_exp", contentHash: "d".repeat(64) });
    store.attachDeliveryTask("b_exp", "d_exp", "tsk_exp_1");

    store.beginDelivery("b_live", { deliveryId: "d_live", contentHash: "e".repeat(64) });
    store.attachDeliveryTask("b_live", "d_live", "tsk_live_1");

    const tasks = {
      tsk_rv_1: {
        exists: true,
        expired: false,
        task: {
          taskId: "tsk_rv_1",
          engine: "antigravity",
          sessionId: "sess-rv",
          status: "input_required",
          inputRequests: { result_verification: { kind: "result_verification", requestId: "req-1", taskId: "tsk_rv_1" } },
        },
      },
      tsk_exp_1: {
        exists: true,
        expired: true,
        task: { taskId: "tsk_exp_1", engine: "antigravity", sessionId: "sess-exp", status: "working" },
      },
      tsk_live_1: {
        exists: true,
        expired: false,
        task: { taskId: "tsk_live_1", engine: "antigravity", sessionId: "sess-live", status: "working" },
      },
    };

    const handler = createBotsHttpHandler({
      getStore: async () => store,
      getOwnerId: () => "u1",
      sessionCtl: {
        resolveSessionTarget: () => ({ session: { status: "ready" } }),
        getPermissionMode: async () => ({ available: true, options: [{ id: "default" }] }),
      },
      getTask: (id) => (tasks[id] && !tasks[id].expired ? tasks[id].task : null),
      peekTask: (id) => tasks[id] || { exists: false, expired: false, task: null },
      readJsonBody,
      sendJson: (res, status, payload) => { res.out.status = status; res.out.body = payload; },
    });

    // result_verification-only delivery reconciles -> DELETE succeeds
    const rvRes = makeMockRes();
    await handler(makeReq("DELETE"), rvRes, new URL("http://localhost/api/ui/bots/b_rv"), { isOwner: true });
    assert.equal(rvRes.out.status, 200);
    assert.equal(store.get("b_rv"), null);

    // expired delivery reconciles -> DELETE succeeds
    const expRes = makeMockRes();
    await handler(makeReq("DELETE"), expRes, new URL("http://localhost/api/ui/bots/b_exp"), { isOwner: true });
    assert.equal(expRes.out.status, 200);
    assert.equal(store.get("b_exp"), null);

    // genuinely running live task -> still returns 409 BOT_BUSY
    const liveRes = makeMockRes();
    await handler(makeReq("DELETE"), liveRes, new URL("http://localhost/api/ui/bots/b_live"), { isOwner: true });
    assert.equal(liveRes.out.status, 409);
    assert.equal(liveRes.out.body.code, "BOT_BUSY");
    assert.ok(store.get("b_live"));
  } finally {
    store?.close();
    rmSync(root, { recursive: true, force: true });
  }
});
