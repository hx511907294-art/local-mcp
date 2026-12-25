import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes, randomInt, randomUUID } from "node:crypto";
import { createRuntimeConfig } from "../../src/core/config.js";
import { createAuthService } from "../../src/core/auth.js";
import { createAuditLogger } from "../../src/core/audit.js";
import { createBotStore } from "../../src/bots/store.js";
import { createBotsHttpHandler, renderBotContext, buildBotDispatchContext } from "../../src/bots/router.js";
import { createBotShareHttpHandler } from "../../src/bots/share-router.js";
import { createBotShareService } from "../../src/bots/share-service.js";
import { resolveBotShareClientIp, buildBotShareInviteUri, parseBotShareInput } from "../../src/bots/share-auth.js";
import {
  createSharedBotContactsStore,
  decryptShareToken,
  encryptShareToken,
} from "../../src/bots/shared-contacts-store.js";
import { createSharedBotClient } from "../../src/bots/shared-contacts-client.js";
import { createSharedBotContactsService } from "../../src/bots/shared-contacts-service.js";
import { createSharedBotContactsHttpHandler } from "../../src/bots/shared-contacts-router.js";
import { createPeerStore } from "../../src/peers/store.js";
import { createRoomService } from "../../src/rooms/service.js";
import { selectBypassArbiter } from "../../src/rooms/arbitration.js";

async function listenIsolated(server) {
  for (let tries = 0; tries < 40; tries += 1) {
    const port = randomInt(40000, 60000);
    const ok = await new Promise((resolve) => {
      const onErr = () => resolve(false);
      server.once("error", onErr);
      server.listen(port, "127.0.0.1", () => {
        server.off("error", onErr);
        resolve(true);
      });
    });
    if (ok) return server.address().port;
  }
  throw new Error("No isolated test port available");
}

async function readJsonBody(req, limit = 65536) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > limit) throw new Error("Body too large");
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? JSON.parse(raw) : {};
}

function sendJson(res, status, payload, extraHeaders = {}) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", ...extraHeaders });
  res.end(JSON.stringify(payload));
}

function createFakeAgentHarness() {
  const tasks = new Map();
  const listeners = new Set();
  const sessions = new Map();
  const prompts = [];
  let sendCount = 0;
  let delayMs = 20;

  const store = {
    getTask: (id) => tasks.get(id) || null,
    peekTask: (id) => {
      const t = tasks.get(id);
      return t ? { exists: true, expired: false, task: t } : { exists: false, expired: false, task: null };
    },
    onTaskUpdate: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };

  const sessionCtl = {
    async getPermissionMode({ engine, id }) {
      if (engine !== "codex") return { available: false, options: [] };
      return {
        available: true,
        live: Boolean(id),
        mode: "on-request",
        options: [{ id: "on-request", label: "On Request" }],
      };
    },
    resolveSessionTarget(key) {
      const sess = sessions.get(key);
      return sess ? { session: sess } : null;
    },
    getSessionDetail(key) {
      const sess = sessions.get(key);
      return sess ? { session: sess } : null;
    },
    async createNewSession({ engine, prompt }) {
      sendCount += 1;
      prompts.push(prompt);
      const taskId = `task_${randomUUID().slice(0, 8)}`;
      const sessionId = `sess_${randomUUID().slice(0, 8)}`;
      const key = `${engine}:${sessionId}`;
      const sess = { engine, sessionId, status: "running", timeline: [{ kind: "user", text: prompt }] };
      sessions.set(key, sess);
      const task = { taskId, engine, sessionId, status: "running" };
      tasks.set(taskId, task);
      const num = sendCount;
      setTimeout(() => {
        const reply = `HostA Reply #${num}`;
        sess.status = "ready";
        sess.timeline.push({ kind: "assistant", text: reply });
        const done = { ...task, status: "completed", resultText: reply };
        tasks.set(taskId, done);
        for (const fn of listeners) fn({ task: done });
      }, delayMs);
      return { ok: true, task };
    },
    async sendToSession({ id, prompt }) {
      const sess = sessions.get(id);
      if (!sess) return { ok: false, error: "Session not found" };
      sendCount += 1;
      prompts.push(prompt);
      const num = sendCount;
      const taskId = `task_${randomUUID().slice(0, 8)}`;
      const [engine, sessionId] = id.split(":");
      sess.status = "running";
      sess.timeline.push({ kind: "user", text: prompt });
      const task = { taskId, engine, sessionId, status: "running" };
      tasks.set(taskId, task);
      setTimeout(() => {
        const reply = `HostA Reply #${num}`;
        sess.status = "ready";
        sess.timeline.push({ kind: "assistant", text: reply });
        const done = { ...task, status: "completed", resultText: reply };
        tasks.set(taskId, done);
        for (const fn of listeners) fn({ task: done });
      }, delayMs);
      return { ok: true, taskId, task };
    },
  };

  return {
    agentHub: { store },
    sessionCtl,
    prompts,
    setDelayMs: (ms) => { delayMs = ms; },
  };
}

test("parseBotShareInput supports invite URI, MCP URL, preview URL + token, and bare token + origin", () => {
  const shareId = "11111111-2222-4333-8444-555555555555";
  const secret = "A".repeat(43);
  const token = `lmcp_bs_${shareId}_${secret}`;
  const origin = "https://bot-host.example:8443";
  const uri = buildBotShareInviteUri(origin, token);
  assert.ok(uri.startsWith("localmcp://bot-share?"));

  assert.deepEqual(parseBotShareInput(uri), {
    endpointOrigin: origin,
    shareId,
    shareToken: token,
  });
  assert.deepEqual(parseBotShareInput(`${origin}/mcp?secret-key=${encodeURIComponent(token)}`), {
    endpointOrigin: origin,
    shareId,
    shareToken: token,
  });
  assert.deepEqual(parseBotShareInput(`${origin}/api/bot-shares/${shareId}/preview`, { shareToken: token }), {
    endpointOrigin: origin,
    shareId,
    shareToken: token,
  });
  assert.deepEqual(parseBotShareInput(token, { endpointOrigin: origin }), {
    endpointOrigin: origin,
    shareId,
    shareToken: token,
  });
  assert.throws(
    () => parseBotShareInput(`${origin}/api/bot-shares/99999999-2222-4333-8444-555555555555/preview`, { shareToken: token }),
    (err) => err?.code === "SHARE_SCOPE_MISMATCH"
  );
  assert.throws(
    () => parseBotShareInput("not-a-link"),
    (err) => err?.code === "INVALID_BOT_SHARE_INPUT"
  );
  // Reject userinfo/fragment confusion and embedded URL path shareId mismatch
  assert.throws(
    () => parseBotShareInput(`https://evil.example@bot-host.example:8443/mcp?secret-key=${encodeURIComponent(token)}`),
    (err) => err?.code === "INVALID_BOT_SHARE_INPUT"
  );
  assert.throws(
    () => parseBotShareInput(`${origin}/mcp?secret-key=${encodeURIComponent(token)}#frag`),
    (err) => err?.code === "INVALID_BOT_SHARE_INPUT"
  );
  assert.throws(
    () =>
      parseBotShareInput(
        `localmcp://bot-share?origin=${encodeURIComponent(`${origin}/api/bot-shares/99999999-2222-4333-8444-555555555555/preview`)}&token=${encodeURIComponent(token)}`
      ),
    (err) => err?.code === "SHARE_SCOPE_MISMATCH"
  );
  assert.throws(
    () => parseBotShareInput(`${origin}/api/bot-shares/99999999-2222-4333-8444-555555555555/`, { shareToken: token }),
    (err) => err?.code === "SHARE_SCOPE_MISMATCH"
  );
  assert.throws(
    () => parseBotShareInput(`${origin}/api/bot-shares/99999999-2222-4333-8444-555555555555/messages/sbd_1`, { shareToken: token }),
    (err) => err?.code === "SHARE_SCOPE_MISMATCH"
  );
});

test("AES-256-GCM rejects truncated auth tags and corrupted master key fails closed without overwrite", () => {
  const key = randomBytes(32);
  const enc = encryptShareToken("lmcp_bs_secret_payload", key);
  assert.equal(decryptShareToken(enc, key), "lmcp_bs_secret_payload");

  const [ivB64, tagB64, ctB64] = enc.split(":");
  const shortTag = Buffer.from(tagB64, "base64url").subarray(0, 4).toString("base64url");
  assert.equal(decryptShareToken(`${ivB64}:${shortTag}:${ctB64}`, key), "", "4-byte truncated tag must be rejected");
  const badIv = Buffer.from(ivB64, "base64url").subarray(0, 8).toString("base64url");
  assert.equal(decryptShareToken(`${badIv}:${tagB64}:${ctB64}`, key), "", "non-12-byte iv must be rejected");

  const dir = mkdtempSync(path.join(os.tmpdir(), "lmcp-sbc-key-"));
  try {
    const keyFile = path.join(dir, "shared-bot-contacts.key");
    writeFileSync(keyFile, "corrupted-key-content", "utf8");
    assert.throws(() => createSharedBotContactsStore({ dataDir: dir }), /corrupted or invalid/i);
    assert.equal(readFileSync(keyFile, "utf8"), "corrupted-key-content", "corrupted key file must not be overwritten");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("in-flight error from stale share does not clobber renewed contact credential, blocked fails closed, and poll survives transient error", async () => {
  const shareA = "11111111-1111-4111-8111-111111111111";
  const shareB = "22222222-2222-4222-8222-222222222222";
  const tokenA = `lmcp_bs_${shareA}_${"A".repeat(43)}`;
  const tokenB = `lmcp_bs_${shareB}_${"B".repeat(43)}`;
  const store = createSharedBotContactsStore({ dataDir: ":memory:" });
  let releaseStale;
  let fetchCount = 0;
  const fakeClient = {
    async fetchPreview({ shareId }) {
      fetchCount += 1;
      if (shareId === shareA && fetchCount === 1) {
        await new Promise((resolve) => { releaseStale = resolve; });
        return { ok: false, status: 401, data: { error: "revoked" } };
      }
      return { ok: true, status: 200, data: { ok: true, preview: { shareId, botId: "bot_r", name: "Renewed Bot", status: "active", scope: "message", expiresAt: Date.now() + 3600_000 } } };
    },
    async postMessage() {
      return { ok: true, status: 202, data: { status: "queued", deliveryId: "sbd_q1" } };
    },
    async fetchDelivery() {
      throw new Error("transient network drop");
    },
  };
  const svc = createSharedBotContactsService({ store, client: fakeClient });
  try {
    const initial = store.upsertContact({
      endpointOrigin: "https://host.example",
      shareId: shareA,
      remoteBotId: "bot_r",
      name: "Renewed Bot",
      shareToken: tokenA,
      status: "active",
      expiresAt: Date.now() + 3600_000,
    }).contact;

    // Kick off slow refresh on shareA
    const stalePromise = svc.refreshContact(initial.contactId);
    await new Promise((r) => setTimeout(r, 15));
    // User renews in place to shareB before shareA's 401 returns
    store.upsertContact({
      endpointOrigin: "https://host.example",
      shareId: shareB,
      remoteBotId: "bot_r",
      name: "Renewed Bot",
      shareToken: tokenB,
      status: "active",
      expiresAt: Date.now() + 3600_000,
    });
    releaseStale();
    await stalePromise;

    const after = svc.getContact(initial.contactId);
    assert.equal(after.shareId, shareB);
    assert.equal(after.status, "active", "stale 401 must not revoke renewed contact");

    // Transient fetchDelivery failure must keep message pending instead of throwing
    const sent = await svc.sendMessage(initial.contactId, { content: "hi", waitMs: 0 });
    assert.equal(sent.pending, true);
    const polled = await svc.pollMessage(initial.contactId, sent.message.messageId);
    assert.equal(polled.ok, true);
    assert.equal(polled.pending, true);

    // Blocked status must fail closed on sendMessage
    store.updateContactStatus(initial.contactId, { status: "blocked" });
    await assert.rejects(
      () => svc.sendMessage(initial.contactId, { content: "blocked check" }),
      (err) => err?.code === "PUBLIC_SHARING_BLOCKED"
    );
  } finally {
    svc.close();
  }
});

test("room privilege escalation guards protect shared_bot_contact from master/arbiter/updateMember/removeMember", async () => {
  const store = createSharedBotContactsStore({ dataDir: ":memory:" });
  const svc = createSharedBotContactsService({ store, client: {} });
  const roomSvc = createRoomService({ getSharedBotContactsService: async () => svc, enableScheduleTimer: false });
  try {
    const c = store.upsertContact({
      endpointOrigin: "https://host.example",
      shareId: "33333333-3333-4333-8333-333333333333",
      remoteBotId: "bot_x",
      name: "External Worker",
      shareToken: `lmcp_bs_33333333-3333-4333-8333-333333333333_${"C".repeat(43)}`,
      status: "active",
      expiresAt: Date.now() + 3600_000,
    }).contact;

    const room = roomSvc.createRoom({ title: "Security Room" }).room;
    const localMaster = roomSvc.bindExistingSessionMember(room.id, {
      engine: "codex",
      sessionId: "s1",
      alias: "localmaster",
      role: "master",
      setAsMaster: true,
    });
    const extMember = await roomSvc.bindSharedBotContactMember(room.id, { sharedContactId: c.contactId, alias: "extbot" });

    // Reject escalation payloads via updateMember without mutating DB
    for (const badPatch of [
      { memberOrigin: "local", role: "master", setAsMaster: true, restrictedSandbox: false },
      { role: "arbiter" },
      { cwd: "/tmp/host" },
      { policyAcked: true },
      { engine: "codex" },
    ]) {
      assert.throws(() => roomSvc.updateMember(room.id, extMember.id, badPatch), /restricted/i);
    }
    const persistedExt = roomSvc.repo.getMember(extMember.id);
    assert.equal(persistedExt.role, "worker");
    assert.equal(persistedExt.memberOrigin, "external_contact");
    assert.equal(persistedExt.restrictedSandbox, true);
    assert.equal(persistedExt.cwd, "");
    assert.equal(persistedExt.policyAcked, false);

    // Allowed display-only update still works
    const renamed = roomSvc.updateMember(room.id, extMember.id, { alias: "ext-helper", displayName: "Ext Helper" });
    assert.equal(renamed.alias, "ext-helper");

    // Direct repo.updateMember defense-in-depth ignores forbidden fields
    const dbAttempt = roomSvc.repo.updateMember(extMember.id, {
      role: "master",
      memberOrigin: "local",
      restrictedSandbox: false,
      cwd: "/secret",
      policyAcked: true,
    });
    assert.equal(dbAttempt.role, "worker");
    assert.equal(dbAttempt.memberOrigin, "external_contact");
    assert.equal(dbAttempt.restrictedSandbox, true);
    assert.equal(dbAttempt.cwd, "");
    assert.equal(dbAttempt.policyAcked, false);

    // Bypass arbiter selection must exclude external shared Bot even if marked arbiter
    assert.equal(selectBypassArbiter([localMaster, extMember], { masterMemberId: localMaster.id }), null);

    // Removing the local master must NOT silently promote shared_bot_contact to master
    roomSvc.removeMember(room.id, localMaster.id);
    assert.equal(roomSvc.repo.getRoom(room.id).masterMemberId, "");
    assert.equal(roomSvc.getRoomDetail(room.id).room.masterMemberId, "");
    assert.equal(roomSvc.repo.getMember(extMember.id).role, "worker");

    // Blocked contact cannot join room
    store.updateContactStatus(c.contactId, { status: "blocked" });
    await assert.rejects(
      () => roomSvc.bindSharedBotContactMember(room.id, { sharedContactId: c.contactId, alias: "ext2" }),
      /blocked/i
    );
  } finally {
    roomSvc.close();
    svc.close();
  }
});

test("shared bot client SSRF guard blocks loopback/private/http/redirects by default", async () => {
  const prodClient = createSharedBotClient({ allowLoopback: false });
  for (const badOrigin of [
    "http://127.0.0.1:24892",
    "https://127.0.0.1:8443",
    "https://localhost:8443",
    "https://169.254.169.254",
    "https://10.0.0.1",
    "https://192.168.1.20",
    "http://public.example",
  ]) {
    await assert.rejects(
      () => prodClient.fetchPreview({ endpointOrigin: badOrigin, shareId: "11111111-2222-4333-8444-555555555555" }),
      (err) => err?.code === "SHARED_BOT_SSRF_BLOCKED"
    );
  }

  // DNS rebinding to private IP must be rejected.
  const rebindClient = createSharedBotClient({
    allowLoopback: false,
    resolve: async () => [{ address: "10.0.0.5", family: 4 }],
  });
  await assert.rejects(
    () => rebindClient.fetchPreview({ endpointOrigin: "https://rebind.example", shareId: "11111111-2222-4333-8444-555555555555" }),
    (err) => err?.code === "SHARED_BOT_SSRF_BLOCKED"
  );

  // Redirect responses must fail closed without following.
  const redirectSrv = http.createServer((req, res) => {
    res.writeHead(302, { Location: "http://169.254.169.254/latest/meta-data" });
    res.end();
  });
  const redirectPort = await listenIsolated(redirectSrv);
  try {
    const redirectClient = createSharedBotClient({ allowLoopback: true });
    await assert.rejects(
      () =>
        redirectClient.fetchPreview({
          endpointOrigin: `http://127.0.0.1:${redirectPort}`,
          shareId: "11111111-2222-4333-8444-555555555555",
        }),
      (err) => err?.code === "SHARED_BOT_REDIRECT_BLOCKED"
    );
  } finally {
    await new Promise((resolve) => redirectSrv.close(resolve));
  }
});

test("cross-instance shared bot contacts: preview, dedupe/renew, 1:1 sync & async poll, room worker, revoke, and audit", { timeout: 60000 }, async (t) => {
  const hostRoot = mkdtempSync(path.join(os.tmpdir(), "lmcp-sbc-host-"));
  const recvRoot = mkdtempSync(path.join(os.tmpdir(), "lmcp-sbc-recv-"));
  const harness = createFakeAgentHarness();
  const hostBotDir = path.join(hostRoot, "bots");
  const recvDataDir = path.join(recvRoot, "bots");

  const hostConfig = createRuntimeConfig({
    cwd: hostRoot,
    env: {
      HOME: hostRoot,
      USERPROFILE: hostRoot,
      LOCALMCP_RUNTIME_DIR: hostRoot,
      SECRET_KEY: "host-owner-key",
      ALLOW_AGENTS: "1",
      LOCALMCP_INSTANCE_ID: "host-a",
      LOCAL_MCP_DATA_DIR: hostBotDir,
      SENSITIVE_PATH_GUARD: "0",
    },
  });
  const recvConfig = createRuntimeConfig({
    cwd: recvRoot,
    env: {
      HOME: recvRoot,
      USERPROFILE: recvRoot,
      LOCALMCP_RUNTIME_DIR: recvRoot,
      SECRET_KEY: "recv-owner-key",
      ALLOW_AGENTS: "1",
      LOCALMCP_INSTANCE_ID: "recv-b",
      LOCAL_MCP_DATA_DIR: recvDataDir,
      SENSITIVE_PATH_GUARD: "0",
    },
  });
  const hostAudit = createAuditLogger({ auditDir: hostConfig.state.auditDir });
  const recvAudit = createAuditLogger({ auditDir: recvConfig.state.auditDir });
  const hostBotStore = createBotStore({ dataDir: hostBotDir, deviceId: "host-a" });
  const hostShareService = createBotShareService({
    getBotStore: async () => hostBotStore,
    sessionCtl: harness.sessionCtl,
    config: hostConfig,
    audit: hostAudit,
    getTask: (id) => harness.agentHub.store.getTask(id),
    peekTask: (id) => harness.agentHub.store.peekTask(id),
    renderContext: renderBotContext,
    buildDispatchContext: buildBotDispatchContext,
    resolveAllowedPath: async (p) => ({ realPath: p }),
    broadcastBotUpdate: () => {},
  });
  harness.agentHub.store.onTaskUpdate(({ task }) => hostShareService.handleTaskUpdate(task, hostBotStore));
  const hostBotsHandler = createBotsHttpHandler({
    getStore: async () => hostBotStore,
    getBotShareService: async () => hostShareService,
    getOwnerId: () => "owner-host-a",
    sessionCtl: harness.sessionCtl,
    config: hostConfig,
    getTask: (id) => harness.agentHub.store.getTask(id),
    peekTask: (id) => harness.agentHub.store.peekTask(id),
    readJsonBody,
    sendJson,
  });
  const hostShareHandler = createBotShareHttpHandler({
    getBotStore: async () => hostBotStore,
    getBotShareService: async () => hostShareService,
    config: hostConfig,
    readJsonBody,
    sendJson,
    clientIp: (req) => resolveBotShareClientIp(req, hostConfig),
  });

  const hostServer = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || "127.0.0.1"}`);
    if (await hostShareHandler(req, res, url)) return;
    if (await hostBotsHandler(req, res, url, { isOwner: true })) return;
    sendJson(res, 404, { ok: false });
  });
  const hostPort = await listenIsolated(hostServer);
  const hostOrigin = `http://127.0.0.1:${hostPort}`;

  const recvPeerStore = createPeerStore({ config: recvConfig, artifactDir: recvRoot, allowMemoryFallback: true });
  const recvContactsStore = createSharedBotContactsStore({ dataDir: recvDataDir });
  let recvRoomService = null;
  const recvContactsService = createSharedBotContactsService({
    store: recvContactsStore,
    client: createSharedBotClient({ allowLoopback: true }),
    audit: recvAudit,
    getDefaultSenderLabel: () => "Receiver B User",
    removeFromRooms: (sharedContactId) => {
      if (!recvRoomService) return;
      for (const room of recvRoomService.listRooms()) {
        const members = recvRoomService.repo.listMembers(room.id);
        for (const m of members.filter((x) => x.kind === "shared_bot_contact" && x.sharedContactId === sharedContactId)) {
          recvRoomService.removeMember(room.id, m.id);
        }
      }
    },
  });
  recvRoomService = createRoomService({
    config: recvConfig,
    peerStore: recvPeerStore,
    getSharedBotContactsService: async () => recvContactsService,
    enableScheduleTimer: false,
  });
  const recvHandler = createSharedBotContactsHttpHandler({
    getService: async () => recvContactsService,
    readJsonBody,
    sendJson,
  });
  const recvServer = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || "127.0.0.1"}`);
    const isOwner = req.headers["x-test-owner"] === "1";
    if (await recvHandler(req, res, url, { isOwner })) return;
    sendJson(res, 404, { ok: false });
  });
  const recvPort = await listenIsolated(recvServer);
  const recvOrigin = `http://127.0.0.1:${recvPort}`;

  t.after(async () => {
    recvRoomService?.close?.();
    recvContactsService?.close?.();
    hostShareService?.close?.();
    hostBotStore?.close?.();
    await new Promise((r) => hostServer.close(r));
    await new Promise((r) => recvServer.close(r));
    rmSync(hostRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    rmSync(recvRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  // 1. Host A creates a Bot and issues a share containing shareUri
  const bot = hostBotStore.create({
    name: "Alpha Helper",
    description: "Helps partners",
    defaultEngine: "codex",
    permissions: { engineModes: { codex: "on-request" } },
  });
  const issueRes = await fetch(`${hostOrigin}/api/ui/bots/${encodeURIComponent(bot.botId)}/shares`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ label: "Partner B", ttlHours: 24, rateLimitPerHour: 20, riskAccepted: true }),
  });
  assert.equal(issueRes.status, 201);
  const share1 = (await issueRes.json()).share;
  assert.ok(share1.shareUri.startsWith("localmcp://bot-share?"));

  // 2. Non-owner is strictly denied
  const deniedRes = await fetch(`${recvOrigin}/api/ui/shared-bot-contacts`);
  assert.equal(deniedRes.status, 403);

  // 3. Preview does not persist or leak token
  const prevRes = await fetch(`${recvOrigin}/api/ui/shared-bot-contacts/preview`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-test-owner": "1" },
    body: JSON.stringify({ input: share1.shareUri }),
  });
  assert.equal(prevRes.status, 200);
  const prevJson = await prevRes.json();
  assert.equal(prevJson.preview.name, "Alpha Helper");
  assert.equal(prevJson.alreadyAdded, false);
  assert.equal(recvContactsService.listContacts().length, 0);
  assert.ok(!JSON.stringify(prevJson).includes(share1.shareToken));

  // 4. Add contact & verify peers table is untouched and token is never leaked in GET
  const addRes = await fetch(`${recvOrigin}/api/ui/shared-bot-contacts`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-test-owner": "1" },
    body: JSON.stringify({ input: share1.shareUri, note: "Team bot" }),
  });
  assert.equal(addRes.status, 201);
  const added = (await addRes.json()).contact;
  assert.equal(recvPeerStore.listPeers().length, 0, "peers table must remain untouched");
  const listRes = await fetch(`${recvOrigin}/api/ui/shared-bot-contacts`, { headers: { "x-test-owner": "1" } });
  const listRaw = await listRes.text();
  assert.ok(!listRaw.includes(share1.shareToken), "raw token must never be returned in list API");
  assert.ok(!listRaw.includes("token_enc"));

  // Re-adding same link updates in place (no duplicate)
  const dupRes = await fetch(`${recvOrigin}/api/ui/shared-bot-contacts`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-test-owner": "1" },
    body: JSON.stringify({ input: share1.shareUri, note: "Updated note" }),
  });
  assert.equal(dupRes.status, 200);
  assert.equal((await dupRes.json()).contact.contactId, added.contactId);
  assert.equal(recvContactsService.listContacts().length, 1);

  // 5. Sync 1:1 message round-trip + Host A records channel=contact
  const msgRes = await fetch(`${recvOrigin}/api/ui/shared-bot-contacts/${encodeURIComponent(added.contactId)}/messages`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-test-owner": "1" },
    body: JSON.stringify({ content: "SECRET_BODY_SYNC ping from B", waitMs: 5000 }),
  });
  assert.equal(msgRes.status, 200);
  const msgJson = await msgRes.json();
  assert.equal(msgJson.ok, true);
  assert.equal(msgJson.message.status, "completed");
  assert.equal(msgJson.message.replyText, "HostA Reply #1");
  const hostDeliveries = hostBotStore.listBotShareDeliveries(bot.botId);
  assert.ok(hostDeliveries.some((d) => d.deliveryId === msgJson.message.remoteDeliveryId && d.channel === "contact"));

  // 6. Async 202 polling round-trip
  harness.setDelayMs(120);
  const asyncSend = await fetch(`${recvOrigin}/api/ui/shared-bot-contacts/${encodeURIComponent(added.contactId)}/messages`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-test-owner": "1" },
    body: JSON.stringify({ content: "async ping", waitMs: 0 }),
  });
  assert.equal(asyncSend.status, 202);
  const asyncJson = await asyncSend.json();
  assert.equal(asyncJson.pending, true);
  let polled = null;
  for (let i = 0; i < 40; i += 1) {
    const pRes = await fetch(
      `${recvOrigin}/api/ui/shared-bot-contacts/${encodeURIComponent(added.contactId)}/messages/${encodeURIComponent(asyncJson.message.messageId)}`,
      { headers: { "x-test-owner": "1" } }
    );
    polled = await pRes.json();
    if (!polled.pending) break;
    await new Promise((r) => setTimeout(r, 40));
  }
  assert.equal(polled.message.status, "completed");
  assert.equal(polled.message.replyText, "HostA Reply #2");

  // 7. Room worker restricted membership & @mention dispatch
  harness.setDelayMs(20);
  const room = recvRoomService.createRoom({ title: "Collab Test" }).room;
  await assert.rejects(
    () => recvRoomService.bindSharedBotContactMember(room.id, { sharedContactId: added.contactId, setAsMaster: true }),
    /worker role only/i
  );
  const roomMember = await recvRoomService.bindSharedBotContactMember(room.id, {
    sharedContactId: added.contactId,
    alias: "alphabot",
  });
  assert.equal(roomMember.kind, "shared_bot_contact");
  assert.equal(roomMember.cwd, "");
  assert.equal(roomMember.policyAcked, false);

  const postRes = await recvRoomService.postHumanMessage(room.id, {
    content: "@alphabot summarize status",
    senderAlias: "Tong",
  });
  assert.equal(postRes.dispatches.length, 1);
  assert.equal(postRes.dispatches[0].ok, true);
  const roomDetail = recvRoomService.getRoomDetail(room.id);
  assert.ok(roomDetail.messages.some((m) => m.senderId === roomMember.id && m.content === "HostA Reply #3"));
  const lastRoomPrompt = harness.prompts[harness.prompts.length - 1] || "";
  assert.ok(lastRoomPrompt.includes("[Room: Collab Test]"));
  assert.ok(!lastRoomPrompt.includes("POLICY.md"));
  assert.ok(!lastRoomPrompt.includes(recvRoot));

  // 8. Host A revokes -> Receiver B transitions cleanly to revoked & blocks sending
  await hostShareService.revokeShare(bot.botId, share1.shareId);
  const postRevoke = await fetch(`${recvOrigin}/api/ui/shared-bot-contacts/${encodeURIComponent(added.contactId)}/messages`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-test-owner": "1" },
    body: JSON.stringify({ content: "should fail after revoke", waitMs: 2000 }),
  });
  assert.equal(postRevoke.status, 403);
  const postRevokeJson = await postRevoke.json();
  assert.equal(postRevokeJson.contact.status, "revoked");

  // Room dispatch after revocation degrades gracefully without throwing
  const degradedRes = await recvRoomService.postHumanMessage(room.id, {
    content: "@alphabot after revoke",
    senderAlias: "Tong",
  });
  assert.equal(degradedRes.dispatches[0].ok, false);
  const memberAfter = recvRoomService.repo.getMember(roomMember.id);
  assert.equal(memberAfter.status, "offline");

  // 9. Renewing with a fresh share link for the same remote Bot updates in place without duplicating
  const issueRes2 = await fetch(`${hostOrigin}/api/ui/bots/${encodeURIComponent(bot.botId)}/shares`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ label: "Partner B Renewed", ttlHours: 24, rateLimitPerHour: 20, riskAccepted: true }),
  });
  const share2 = (await issueRes2.json()).share;
  const renewRes = await fetch(`${recvOrigin}/api/ui/shared-bot-contacts`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-test-owner": "1" },
    body: JSON.stringify({ input: share2.shareUri }),
  });
  const renewJson = await renewRes.json();
  assert.equal(renewJson.created, false);
  assert.equal(renewJson.contact.contactId, added.contactId);
  assert.equal(renewJson.contact.status, "active");
  assert.equal(recvContactsService.listContacts().length, 1);

  // 10. Deleting contact also removes it from rooms
  const delRes = await fetch(`${recvOrigin}/api/ui/shared-bot-contacts/${encodeURIComponent(added.contactId)}`, {
    method: "DELETE",
    headers: { "x-test-owner": "1" },
  });
  assert.equal(delRes.status, 200);
  assert.equal(recvRoomService.repo.listMembers(room.id).some((m) => m.kind === "shared_bot_contact"), false);

  // 11. Verify persisted audit logs preserve contactId/shareId and leak zero secrets/plaintext
  const auditFile = path.join(recvConfig.state.auditDir, "actions.jsonl");
  const auditRaw = readFileSync(auditFile, "utf8");
  assert.ok(auditRaw.includes(added.contactId));
  assert.ok(auditRaw.includes(share1.shareId));
  assert.ok(!auditRaw.includes(share1.shareToken));
  assert.ok(!auditRaw.includes("SECRET_BODY_SYNC"));
});
