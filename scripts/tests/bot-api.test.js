import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createBotStore } from "../../src/bots/store.js";
import { createBotsHttpHandler } from "../../src/bots/router.js";
import { createRuntimeConfig } from "../../src/core/config.js";
import { createAuthService } from "../../src/core/auth.js";
import { createAuditLogger } from "../../src/core/audit.js";
import { createPeerStore } from "../../src/peers/store.js";
import { createUiRouter } from "../../src/ui/api.js";
import { DatabaseSync } from "node:sqlite";
import { createExternalBotAuthority } from "../../src/bots/external-authority.js";
import { createToolRegistry } from "../../src/tools/registry.js";
import { authenticateExternalBotBearer } from "../../src/bots/auth.js";
import { handleClassicStatelessRpc, readRpcBody } from "../../src/core/protocol.js";
import { randomInt } from "node:crypto";

async function listenIsolated(server) {
  for (let tries = 0; tries < 40; tries += 1) {
    const port = randomInt(40000, 60000);
    const result = await new Promise((resolve) => {
      const failed = () => resolve(false);
      server.once("error", failed);
      server.listen(port, "127.0.0.1", () => { server.off("error", failed); resolve(true); });
    });
    if (result) return;
  }
  throw new Error("No isolated test port is available");
}

test("external bot creation, wake, signal, claim and reply close through real local HTTP", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "localmcp-external-e2e-"));
  const db = new DatabaseSync(":memory:");
  const privateStore = { db, verify() {}, seal: (v) => `sealed:${Buffer.from(v).toString("base64")}`, unseal: (v) => Buffer.from(v.slice(7), "base64").toString() };
  const authority = createExternalBotAuthority(privateStore);
  const received = [];
  let router;
  let api;
  let receiver;
  let registry;
  try {
    receiver = http.createServer(async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      received.push({ authorization: req.headers.authorization, body: JSON.parse(body) });
      res.writeHead(204).end();
    });
    await listenIsolated(receiver);
    const receiverUrl = `http://127.0.0.1:${receiver.address().port}/wake`;
    const config = createRuntimeConfig({ cwd: root, env: { HOME: root, USERPROFILE: root, LOCALMCP_RUNTIME_DIR: root, SECRET_KEY: "integration-secret", ALLOW_AGENTS: "1", LOCALMCP_INSTANCE_ID: "external-e2e", LOCAL_MCP_DATA_DIR: path.join(root, "bots-data"), SENSITIVE_PATH_GUARD: "0" } });
    config.state.publicMcpUrl = "https://localmcp.example/mcp";
    const auth = createAuthService({ config });
    const audit = createAuditLogger({ auditDir: config.state.auditDir });
    router = createUiRouter({ config, auth, audit, agentHub: {}, homeDir: root, dbPath: path.join(root, "ui-cache.sqlite"), botDataDir: path.join(root, "bots-data"), enableRoomScheduleTimer: false,
      getExternalAuthority: async () => authority,
      externalBotPost: async ({ bearer, payload }) => fetch(receiverUrl, { method: "POST", headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" }, body: JSON.stringify(payload) }),
      externalBotSendMail: async ({ to, subject, text }) => fetch(receiverUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ to, subject, text }) }) });
    api = http.createServer((req, res) => { void (async () => {
      const url = new URL(req.url, "http://localhost");
      if (url.pathname === "/mcp") {
        const authentication = await authenticateExternalBotBearer(auth.extractBearerToken(req), async () => authority);
        if (!authentication.authContext) { res.writeHead(401).end(); return; }
        const body = await readRpcBody(req);
        if (await handleClassicStatelessRpc(req, res, body, registry, authentication.authContext, config.state, auth)) return;
        res.writeHead(400).end();
        return;
      }
      await router.handle(req, res, url);
    })().catch(() => res.writeHead(500).end()); });
    await listenIsolated(api);
    const base = `http://127.0.0.1:${api.address().port}`;
    const owner = { "x-secret-key": "integration-secret", "content-type": "application/json" };
    const capabilities = await (await fetch(`${base}/api/ui/bots/external/capabilities`, { headers: owner })).json();
    assert.equal(capabilities.enabled, true);
    assert.equal(capabilities.transports.find((item) => item.type === "email").available, true);
    const createdRes = await fetch(`${base}/api/ui/bots/external/enrollments`, { method: "POST", headers: owner, body: JSON.stringify({ requestId: "e2e", name: "External", transports: [{ type: "webhook", url: "https://bot.example/wake", bearer: "Authorization: Bearer test-receiver" }, { type: "signal_poll" }] }) });
    assert.equal(createdRes.status, 201);
    const created = await createdRes.json();
    assert.equal(created.bot.runtimeKind, "external");
    const productionAdapter = await router.getExternalBotAdapter();
    assert.throws(() => productionAdapter.deliver({}), /Legacy external delivery is disabled/);
    const registration = JSON.parse(created.guide.split("\n").find((line) => line.startsWith("{")));
    const signal = created.guide.match(/\/signal\/([A-Za-z0-9_-]{43})/)[1];
    const pairedRes = await fetch(`${base}/api/external-bots/enroll`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(registration) });
    assert.equal(pairedRes.status, 200);
    const paired = await pairedRes.json();
    const room = router.roomService.createRoom({ title: "External integration" }).room;
    const member = await router.roomService.bindBotMember(room.id, { botId: created.bot.botId, alias: "outside" });
    const posted = await router.roomService.postHumanMessage(room.id, { content: "@outside private task" });
    assert.equal(posted.dispatches.length, 1);
    assert.equal(received.length, 1);
    assert.deepEqual(Object.keys(received[0].body), ["deliveryId"]);
    assert.equal(received[0].authorization, "Bearer test-receiver");
    const deliveryId = received[0].body.deliveryId;
    assert.equal(posted.dispatches[0].deliveryId, deliveryId);
    assert.deepEqual(await (await fetch(`${base}/api/external-bots/signal/${signal}`)).json(), { count: 1 });
    registry = createToolRegistry({ config, auth, audit, ensureRoomService: async () => router.roomService, getExternalAuthority: async () => authority, getExternalBotAdapter: () => router.getExternalBotAdapter(),
      projectBotReply: async (reply) => router.roomService.projectExternalBotReply(reply) });
    const createArgs = { config: JSON.stringify({ requestId: "agent-create", name: "Agent created", transports: [{ type: "signal_poll" }] }) };
    const agentCreated = await registry.callTool({ params: { name: "bot_create", arguments: createArgs } }, { kind: "secret-key" });
    assert.equal(agentCreated.structuredContent.bot.runtimeKind, "external");
    assert.ok(agentCreated.structuredContent.guide);
    const agentRepeated = await registry.callTool({ params: { name: "bot_create", arguments: createArgs } }, { kind: "secret-key" });
    assert.equal(agentRepeated.structuredContent.recovered, true);
    assert.equal(agentRepeated.structuredContent.guide, undefined);
    const conflictingArgs = { config: JSON.stringify({ requestId: "agent-create", name: "Agent created", transports: [{ type: "webhook", url: "https://bot.example/wake", bearer: "other" }] }) };
    assert.equal((await registry.callTool({ params: { name: "bot_create", arguments: conflictingArgs } }, { kind: "secret-key" })).isError, true);
    const callMcp = async (name, args, token = paired.callbackToken) => {
      const response = await fetch(`${base}/mcp`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) });
      return response.status === 200 ? (await response.json()).result : { httpStatus: response.status };
    };
    assert.equal((await callMcp("bot_heartbeat", {}, `lmb_${"x".repeat(43)}`)).httpStatus, 401);
    assert.equal((await callMcp("read_file", { path: "anything" })).isError, true);
    writeFileSync(path.join(root, "allowed.txt"), "scope test", "utf8");
    authority.setBotScopes(created.bot.botId, ["bot_inbox_claim", "bot_reply", "bot_heartbeat", "read_file", "list_directory"]);
    const scopedRead = await callMcp("read_file", { path: path.join(root, "allowed.txt") });
    assert.equal(scopedRead.isError, undefined);
    assert.match(JSON.stringify(scopedRead), /scope test/);
    mkdirSync(path.join(root, ".ssh"));
    writeFileSync(path.join(root, ".ssh", "private"), "sensitive", "utf8");
    symlinkSync(path.join(root, ".ssh"), path.join(root, "linked-secret"), process.platform === "win32" ? "junction" : "dir");
    assert.equal((await callMcp("read_file", { path: path.join(root, ".ssh", "private") })).isError, true);
    const directory = await callMcp("list_directory", { path: root, includeHidden: true });
    assert.equal(directory.isError, undefined);
    assert.equal(JSON.stringify(directory).includes("linked-secret"), false);
    assert.equal((await callMcp("read_file", { path: path.join(root, "bots-data", "bots", created.bot.botId, "MEMORY.md") })).isError, true);
    authority.setBotScopes(created.bot.botId, ["bot_inbox_claim", "bot_reply", "bot_heartbeat"]);
    assert.equal((await callMcp("read_file", { path: path.join(root, "allowed.txt") })).isError, true);
    authority.setBotScopes(created.bot.botId, []);
    assert.equal((await callMcp("bot_heartbeat", {})).isError, true);
    authority.setBotScopes(created.bot.botId, ["bot_inbox_claim", "bot_reply", "bot_heartbeat"]);
    config.state.allowAgents = false;
    assert.equal((await callMcp("bot_heartbeat", {})).isError, true);
    config.state.allowAgents = true;
    const heartbeat = await callMcp("bot_heartbeat", {});
    assert.equal(heartbeat.structuredContent.ok, true);
    const status = await (await fetch(`${base}/api/ui/bots/${created.bot.botId}/external`, { headers: owner })).json();
    assert.equal(status.external.online, true);
    const claim = await callMcp("bot_inbox_claim", { deliveryId, claimId: "claim-first" });
    assert.equal(claim.structuredContent.delivery.content, "@outside private task");
    const recovered = await callMcp("bot_inbox_claim", { claimId: "claim-first" });
    assert.equal(recovered.structuredContent.delivery.deliveryId, deliveryId);
    assert.equal(recovered.structuredContent.delivery.deduplicated, true);
    assert.equal((await callMcp("bot_inbox_claim", { deliveryId, claimId: "claim-other" })).structuredContent.delivery, null);
    assert.deepEqual(await (await fetch(`${base}/api/external-bots/signal/${signal}`)).json(), { count: 0 });
    await callMcp("bot_heartbeat", { deliveryId });
    assert.equal(db.prepare("SELECT state FROM ext_bot_inbox WHERE bot_id=? AND delivery_id=?").get(created.bot.botId, deliveryId).state, "running");
    const reply = await callMcp("bot_reply", { deliveryId, content: "finished", status: "done" });
    assert.equal(reply.structuredContent.status, "done");
    const deliveryStatus = await (await fetch(`${base}/api/ui/bots/${created.bot.botId}/deliveries/${deliveryId}`, { headers: owner })).json();
    assert.equal(deliveryStatus.status, "done");
    assert.equal(deliveryStatus.attempts[0].transport, "webhook");
    assert.equal((await callMcp("bot_inbox_claim", { claimId: "claim-first" })).structuredContent.delivery, null);
    const repeat = await callMcp("bot_reply", { deliveryId, content: "finished", status: "done" });
    assert.equal(repeat.structuredContent.status, "done");
    assert.equal(router.roomService.repo.getMessageByClientMsgId(room.id, `external_${(await import("node:crypto")).createHash("sha256").update(JSON.stringify([created.bot.botId, deliveryId])).digest("hex").slice(0, 48)}`).senderId, member.id);
    assert.equal(db.prepare("SELECT state FROM ext_bot_inbox WHERE bot_id=? AND delivery_id=?").get(created.bot.botId, deliveryId).state, "done");
    authority.setWakeSettings(created.bot.botId, [{ type: "email", address: "test@example.com" }]);
    await router.roomService.postHumanMessage(room.id, { content: "@outside email private text" });
    assert.equal(received.length, 2);
    assert.equal(received[1].body.to, "test@example.com");
    assert.equal(JSON.stringify(received[1].body).includes("email private text"), false);
    const emailClaim = await callMcp("bot_inbox_claim", { deliveryId: received[1].body.text });
    assert.equal(emailClaim.structuredContent.delivery.content, "@outside email private text");
    const nextSignal = authority.setWakeSettings(created.bot.botId, [{ type: "signal_poll" }]).signal;
    await router.roomService.postHumanMessage(room.id, { content: "@outside second task" });
    assert.deepEqual(await (await fetch(`${base}/api/external-bots/signal/${nextSignal}`)).json(), { count: 1 });
    const nextClaim = await callMcp("bot_inbox_claim", {});
    assert.equal(nextClaim.structuredContent.delivery.content, "@outside second task");
    assert.deepEqual(await (await fetch(`${base}/api/external-bots/signal/${nextSignal}`)).json(), { count: 0 });
    assert.equal(received.length, 2);
    await router.roomService.postHumanMessage(room.id, { content: "@outside blocked after removal" });
    authority.setBotScopes(created.bot.botId, ["bot_heartbeat"]);
    assert.equal((await callMcp("bot_inbox_claim", {})).isError, true);
    authority.setBotScopes(created.bot.botId, ["bot_inbox_claim", "bot_reply", "bot_heartbeat"]);
    router.roomService.repo.removeMember(member.id);
    assert.equal((await callMcp("bot_inbox_claim", {})).structuredContent.delivery, null);
    assert.deepEqual(await (await fetch(`${base}/api/external-bots/signal/${nextSignal}`)).json(), { count: 0 });
    const revoked = await fetch(`${base}/api/ui/bots/${created.bot.botId}/external/revoke`, { method: "POST", headers: owner });
    assert.equal(revoked.status, 200);
    assert.equal((await fetch(`${base}/api/external-bots/signal/${nextSignal}`)).status, 404);
    assert.equal((await callMcp("bot_heartbeat", {})).httpStatus, 401);
  } finally {
    if (api) await new Promise((resolve) => api.close(resolve));
    if (receiver) await new Promise((resolve) => receiver.close(resolve));
    router?.close();
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("GET /bot/check enforces Bearer auth, leaks no bodies, isolates two bots, and backs off nextPollMs", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "localmcp-bot-check-"));
  const db = new DatabaseSync(":memory:");
  let nowMs = 1_000_000;
  const privateStore = { db, verify() {}, seal: (v) => `sealed:${Buffer.from(v).toString("base64")}`, unseal: (v) => Buffer.from(v.slice(7), "base64").toString() };
  const authority = createExternalBotAuthority(privateStore, { now: () => nowMs, unclaimedTtlMs: 60 * 60_000, claimTimeoutMs: 60 * 60_000, executionTtlMs: 60 * 60_000 });
  let router;
  let api;
  try {
    const config = createRuntimeConfig({ cwd: root, env: { HOME: root, USERPROFILE: root, LOCALMCP_RUNTIME_DIR: root, SECRET_KEY: "check-master-secret", ALLOW_AGENTS: "1", LOCALMCP_INSTANCE_ID: "bot-check-test", LOCAL_MCP_DATA_DIR: path.join(root, "bots-data"), SENSITIVE_PATH_GUARD: "0" } });
    config.state.publicMcpUrl = "https://localmcp.example/mcp";
    const auth = createAuthService({ config });
    const audit = createAuditLogger({ auditDir: config.state.auditDir });
    router = createUiRouter({ config, auth, audit, agentHub: {}, homeDir: root, dbPath: path.join(root, "ui-cache.sqlite"), botDataDir: path.join(root, "bots-data"), enableRoomScheduleTimer: false, getExternalAuthority: async () => authority });
    api = http.createServer((req, res) => { void router.handle(req, res, new URL(req.url, "http://localhost")).catch(() => res.writeHead(500).end()); });
    await listenIsolated(api);
    const base = `http://127.0.0.1:${api.address().port}`;
    const owner = { "x-secret-key": "check-master-secret", "content-type": "application/json" };

    const enrollBot = async (requestId, name) => {
      const created = await (await fetch(`${base}/api/ui/bots/external/enrollments`, { method: "POST", headers: owner, body: JSON.stringify({ requestId, name, transports: [{ type: "signal_poll" }] }) })).json();
      const registration = JSON.parse(created.guide.split("\n").find((line) => line.startsWith("{")));
      const paired = await (await fetch(`${base}/api/external-bots/enroll`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(registration) })).json();
      return { botId: created.bot.botId, token: paired.callbackToken, guide: created.guide };
    };
    const botA = await enrollBot("check-a", "Bot A");
    const botB = await enrollBot("check-b", "Bot B");
    assert.match(botA.guide, /GET https:\/\/localmcp\.example\/bot\/check/);

    // Missing, master-secret, and wrong Bearer keys fail closed with 401
    assert.equal((await fetch(`${base}/bot/check`)).status, 401);
    assert.equal((await fetch(`${base}/bot/check`, { headers: { authorization: "Bearer check-master-secret" } })).status, 401);
    assert.equal((await fetch(`${base}/bot/check`, { headers: { authorization: `Bearer lmb_${"z".repeat(43)}` } })).status, 401);
    assert.equal((await fetch(`${base}/bot/check`, { method: "POST", headers: { authorization: `Bearer ${botA.token}` } })).status, 405);
    assert.equal((await fetch(`${base}/bot/check`, { headers: { authorization: `Bearer ${botA.token}`, origin: "https://evil.example" } })).status, 403);

    // Initially idle -> 60000ms backoff and strictly 5 keys
    const idleRes = await fetch(`${base}/bot/check`, { headers: { authorization: `Bearer ${botA.token}` } });
    assert.equal(idleRes.status, 200);
    assert.equal(idleRes.headers.get("cache-control"), "no-store");
    const idleJson = await idleRes.json();
    assert.deepEqual(Object.keys(idleJson).sort(), ["count", "cursor", "hasNew", "nextPollMs", "ok"]);
    assert.equal(idleJson.ok, true);
    assert.equal(idleJson.hasNew, false);
    assert.equal(idleJson.count, 0);
    assert.equal(idleJson.nextPollMs, 60000);
    assert.equal(typeof idleJson.cursor, "string");
    assert.ok(idleJson.cursor.length > 0);

    // Send secret message to Bot A only
    const secretBody = "TOP_SECRET_MESSAGE_BODY_A_991";
    const sendRes = await fetch(`${base}/api/ui/bots/${botA.botId}/messages`, { method: "POST", headers: owner, body: JSON.stringify({ content: secretBody, deliveryId: "chk_1" }) });
    assert.equal(sendRes.status, 200);

    // Bot A sees hasNew:true, count:1, nextPollMs:5000, changed cursor, zero body leak
    const activeResA = await fetch(`${base}/bot/check`, { headers: { authorization: `Bearer ${botA.token}` } });
    assert.equal(activeResA.status, 200);
    const activeTextA = await activeResA.text();
    assert.equal(activeTextA.includes(secretBody), false);
    assert.equal(activeTextA.includes("chk_1"), false);
    assert.equal(activeTextA.includes(botB.botId), false);
    const activeJsonA = JSON.parse(activeTextA);
    assert.deepEqual(Object.keys(activeJsonA).sort(), ["count", "cursor", "hasNew", "nextPollMs", "ok"]);
    assert.equal(activeJsonA.hasNew, true);
    assert.equal(activeJsonA.count, 1);
    assert.equal(activeJsonA.nextPollMs, 5000);
    assert.notEqual(activeJsonA.cursor, idleJson.cursor);

    // Bot B stays strictly isolated
    const checkB = await (await fetch(`${base}/bot/check`, { headers: { authorization: `Bearer ${botB.token}` } })).json();
    assert.equal(checkB.hasNew, false);
    assert.equal(checkB.count, 0);
    assert.equal(checkB.nextPollMs, 60000);

    // Claiming clears unread count but keeps 5000ms while activity is within 2 min
    const claimA = authority.claimInbox(botA.botId, botA.token, "chk_1");
    assert.equal(claimA?.deliveryId, "chk_1");
    const recentJson = await (await fetch(`${base}/bot/check`, { headers: { authorization: `Bearer ${botA.token}` } })).json();
    assert.equal(recentJson.hasNew, false);
    assert.equal(recentJson.count, 0);
    assert.equal(recentJson.nextPollMs, 5000);

    // Progressive backoff when idle: 3m -> 15000ms, 10m -> 30000ms, 20m -> 60000ms
    nowMs += 3 * 60_000;
    assert.equal((await (await fetch(`${base}/bot/check`, { headers: { authorization: `Bearer ${botA.token}` } })).json()).nextPollMs, 15000);
    nowMs += 7 * 60_000;
    assert.equal((await (await fetch(`${base}/bot/check`, { headers: { authorization: `Bearer ${botA.token}` } })).json()).nextPollMs, 30000);
    nowMs += 10 * 60_000;
    assert.equal((await (await fetch(`${base}/bot/check`, { headers: { authorization: `Bearer ${botA.token}` } })).json()).nextPollMs, 60000);

    // Scope removal -> 403; revocation -> 401
    authority.setBotScopes(botA.botId, ["bot_heartbeat"]);
    assert.equal((await fetch(`${base}/bot/check`, { headers: { authorization: `Bearer ${botA.token}` } })).status, 403);
    authority.setBotScopes(botA.botId, ["bot_inbox_claim", "bot_reply", "bot_heartbeat"]);
    await fetch(`${base}/api/ui/bots/${botA.botId}/external/revoke`, { method: "POST", headers: owner });
    assert.equal((await fetch(`${base}/bot/check`, { headers: { authorization: `Bearer ${botA.token}` } })).status, 401);
  } finally {
    if (api) await new Promise((resolve) => api.close(resolve));
    router?.close();
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("owner cancel endpoint clears stuck running delivery, blocks external-bot & cross-bot auth, preserves /bot/check 5 fields, and handles late bot_reply", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "localmcp-bot-cancel-"));
  const db = new DatabaseSync(":memory:");
  let nowMs = 3_000_000;
  const privateStore = { db, verify() {}, seal: (v) => `sealed:${Buffer.from(v).toString("base64")}`, unseal: (v) => Buffer.from(v.slice(7), "base64").toString() };
  const authority = createExternalBotAuthority(privateStore, { now: () => nowMs, unclaimedTtlMs: 60 * 60_000, claimTimeoutMs: 60 * 60_000, executionTtlMs: 60 * 60_000 });
  let router;
  let api;
  let registry;
  try {
    const config = createRuntimeConfig({ cwd: root, env: { HOME: root, USERPROFILE: root, LOCALMCP_RUNTIME_DIR: root, SECRET_KEY: "cancel-master-secret", ALLOW_AGENTS: "1", LOCALMCP_INSTANCE_ID: "bot-cancel-test", LOCAL_MCP_DATA_DIR: path.join(root, "bots-data"), SENSITIVE_PATH_GUARD: "0" } });
    config.state.publicMcpUrl = "https://localmcp.example/mcp";
    const auth = createAuthService({ config });
    const audit = createAuditLogger({ auditDir: config.state.auditDir });
    router = createUiRouter({ config, auth, audit, agentHub: {}, homeDir: root, dbPath: path.join(root, "ui-cache.sqlite"), botDataDir: path.join(root, "bots-data"), enableRoomScheduleTimer: false, getExternalAuthority: async () => authority });
    registry = createToolRegistry({ config, auth, audit, ensureRoomService: async () => router.roomService, getExternalAuthority: async () => authority, getExternalBotAdapter: () => router.getExternalBotAdapter() });
    api = http.createServer((req, res) => { void (async () => {
      const url = new URL(req.url, "http://localhost");
      if (url.pathname === "/mcp") {
        const authentication = await authenticateExternalBotBearer(auth.extractBearerToken(req), async () => authority);
        if (!authentication.authContext) { res.writeHead(401).end(); return; }
        const body = await readRpcBody(req);
        if (await handleClassicStatelessRpc(req, res, body, registry, authentication.authContext, config.state, auth)) return;
        res.writeHead(400).end();
        return;
      }
      await router.handle(req, res, url);
    })().catch(() => res.writeHead(500).end()); });
    await listenIsolated(api);
    const base = `http://127.0.0.1:${api.address().port}`;
    const owner = { "x-secret-key": "cancel-master-secret", "content-type": "application/json" };

    const enrollBot = async (requestId, name) => {
      const created = await (await fetch(`${base}/api/ui/bots/external/enrollments`, { method: "POST", headers: owner, body: JSON.stringify({ requestId, name, transports: [{ type: "signal_poll" }] }) })).json();
      const registration = JSON.parse(created.guide.split("\n").find((line) => line.startsWith("{")));
      const paired = await (await fetch(`${base}/api/external-bots/enroll`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(registration) })).json();
      return { botId: created.bot.botId, token: paired.callbackToken };
    };
    const botA = await enrollBot("cancel-a", "Muse");
    const botB = await enrollBot("cancel-b", "Other");
    const callMcp = async (token, name, args) => {
      const response = await fetch(`${base}/mcp`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) });
      return response.status === 200 ? (await response.json()).result : { httpStatus: response.status };
    };

    // Reproduce live bug: earlier delivery stuck in running, later delivery completes done
    await fetch(`${base}/api/ui/bots/${botA.botId}/messages`, { method: "POST", headers: owner, body: JSON.stringify({ content: "stuck question", deliveryId: "mcp_stuck_1" }) });
    await callMcp(botA.token, "bot_inbox_claim", { deliveryId: "mcp_stuck_1" });
    await callMcp(botA.token, "bot_heartbeat", { deliveryId: "mcp_stuck_1" });

    nowMs += 60_000;
    await fetch(`${base}/api/ui/bots/${botA.botId}/messages`, { method: "POST", headers: owner, body: JSON.stringify({ content: "later ok", deliveryId: "mcp_done_2" }) });
    await callMcp(botA.token, "bot_inbox_claim", { deliveryId: "mcp_done_2" });
    const doneReply = await callMcp(botA.token, "bot_reply", { deliveryId: "mcp_done_2", content: "all good", status: "done" });
    assert.equal(doneReply.structuredContent.status, "done");

    await fetch(`${base}/api/ui/bots/${botB.botId}/messages`, { method: "POST", headers: owner, body: JSON.stringify({ content: "bot b pending", deliveryId: "b_pend_1" }) });

    // Security checks: unauthenticated, external-bot token, wrong botId in body, cross-bot deliveryId
    assert.equal((await fetch(`${base}/api/ui/bots/${botA.botId}/external/deliveries/mcp_stuck_1/cancel`, { method: "POST" })).status, 401);
    assert.equal((await fetch(`${base}/api/ui/bots/${botA.botId}/external/deliveries/mcp_stuck_1/cancel`, { method: "POST", headers: { authorization: `Bearer ${botA.token}` } })).status, 401);
    assert.equal((await fetch(`${base}/api/ui/bots/${botA.botId}/external/deliveries/mcp_stuck_1/cancel`, { method: "POST", headers: owner, body: JSON.stringify({ botId: botB.botId }) })).status, 403);
    assert.equal((await fetch(`${base}/api/ui/bots/${botA.botId}/external/deliveries/b_pend_1/cancel`, { method: "POST", headers: owner })).status, 404);

    // Owner cancels stuck delivery cleanly without touching done delivery or Bot B
    const cancelRes = await fetch(`${base}/api/ui/bots/${botA.botId}/external/deliveries/mcp_stuck_1/cancel`, { method: "POST", headers: owner });
    assert.equal(cancelRes.status, 200);
    const cancelJson = await cancelRes.json();
    assert.equal(cancelJson.ok, true);
    assert.equal(cancelJson.status, "cancelled");
    assert.deepEqual(cancelJson.cancelled, ["mcp_stuck_1"]);

    const msgs = (await (await fetch(`${base}/api/ui/bots/${botA.botId}/messages`, { headers: owner })).json()).messages;
    assert.equal(msgs.find((m) => m.deliveryId === "mcp_stuck_1")?.status, "cancelled");
    assert.equal(msgs.find((m) => m.deliveryId === "mcp_done_2")?.status, "done");
    assert.equal(db.prepare("SELECT state FROM ext_bot_inbox WHERE bot_id=? AND delivery_id='b_pend_1'").get(botB.botId).state, "waking");

    // Late bot_reply to cancelled delivery returns clean non-crashing response and never reopens running
    const lateReply = await callMcp(botA.token, "bot_reply", { deliveryId: "mcp_stuck_1", content: "too late", status: "done" });
    assert.equal(lateReply.isError, undefined);
    assert.equal(lateReply.structuredContent.ok, false);
    assert.equal(lateReply.structuredContent.accepted, false);
    assert.equal(lateReply.structuredContent.status, "cancelled");
    assert.equal(lateReply.structuredContent.code, "INBOX_DELIVERY_CANCELLED");
    assert.equal(db.prepare("SELECT state FROM ext_bot_inbox WHERE bot_id=? AND delivery_id='mcp_stuck_1'").get(botA.botId).state, "cancelled");

    // Owner cancels stale waiting delivery for Bot B
    const cancelStaleRes = await fetch(`${base}/api/ui/bots/${botB.botId}/external/deliveries/stale/cancel`, { method: "POST", headers: owner, body: JSON.stringify({}) });
    assert.equal(cancelStaleRes.status, 200);
    const cancelStaleJson = await cancelStaleRes.json();
    assert.deepEqual(cancelStaleJson.cancelled, ["b_pend_1"]);

    // GET /bot/check preserves exact 5-field contract after cancellations
    const checkJson = await (await fetch(`${base}/bot/check`, { headers: { authorization: `Bearer ${botB.token}` } })).json();
    assert.deepEqual(Object.keys(checkJson).sort(), ["count", "cursor", "hasNew", "nextPollMs", "ok"]);
    assert.equal(checkJson.ok, true);
    assert.equal(checkJson.hasNew, false);
    assert.equal(checkJson.count, 0);
  } finally {
    if (api) await new Promise((resolve) => api.close(resolve));
    router?.close();
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("bot routes validate owner, inject context, forward settings, and deduplicate", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "localmcp-bot-api-"));
  let store;
  try {
    const sent = [];
    const createdSessions = [];
    let live = true;
    const handler = createBotsHttpHandler({
      getStore: async () => store ||= createBotStore({ dataDir: root, deviceId: "home" }),
      getOwnerId: () => "owner-1",
      sessionCtl: {
        getPermissionMode: async ({ engine }) => ({ engine, available: engine !== "stale", live, mode: "on-request", options: [{ id: "on-request" }] }),
        resolveSessionTarget: (key) => ({ session: key === "codex:known" ? { engine: "codex", sessionId: "known", status: "ready" } : null }),
        getSessionDetail: (key) => ({ session: { id: key } }),
        sendToSession: async (args) => { sent.push(args); return { ok: true, taskId: `task-${sent.length}` }; },
        createNewSession: async (args) => { createdSessions.push(args); return { ok: true, task: { taskId: "created-task", engine: args.engine, sessionId: "created-session", status: "completed" } }; },
      },
      getTask: () => ({ status: "completed" }),
      readJsonBody: async (req) => req.body,
      sendJson: (res, status, payload) => { res.status = status; res.payload = payload; },
    });
    const call = async (method, uri, body, isOwner = true) => {
      const res = {};
      assert.equal(await handler({ method, body }, res, new URL(uri, "http://localhost"), { isOwner }), true);
      return res;
    };
    assert.equal((await call("GET", "/api/ui/bots", null, false)).status, 403);
    const created = await call("POST", "/api/ui/bots", { botId: "one", name: "One", ownerId: "spoof", defaultEngine: "codex", defaultModel: "model-test", defaultEffort: "high", permissions: { engineModes: { codex: "on-request" } } });
    assert.equal(created.payload.bot.ownerId, "owner-1");
    store.update("one", { permissions: { engineModes: { codex: "on-request", stale: "old-mode" } } });
    const retained = await call("PATCH", "/api/ui/bots/one", { name: "Renamed", permissions: { engineModes: { codex: "on-request", stale: "old-mode" } } });
    assert.equal(retained.status, 200);
    assert.equal(retained.payload.bot.permissions.engineModes.stale, "old-mode");
    assert.equal((await call("PATCH", "/api/ui/bots/one", { permissions: { engineModes: { codex: "on-request", stale: "changed" } } })).status, 400);
    assert.equal((await call("PATCH", "/api/ui/bots/one", { permissions: { engineModes: { codex: "on-request" } } })).status, 200);
    assert.equal((await call("PUT", "/api/ui/bots/one/documents", { name: "MEMORY.md", content: "x".repeat(9000) })).payload.content.length, 8000);
    await call("PUT", "/api/ui/bots/one/documents", { name: "SOUL.md", content: "identity" });
    const started = await call("POST", "/api/ui/bots/one/session", { content: "Start", deliveryId: "create1" });
    assert.equal(started.payload.runtime.sessionId, "created-session");
    assert.equal(createdSessions[0].model, "model-test");
    assert.equal(createdSessions[0].effort, "high");
    assert.equal(createdSessions[0].mode, "on-request");
    assert.match(createdSessions[0].prompt, /\[Bot SOUL\]\nidentity/);
    assert.equal((await call("POST", "/api/ui/bots/one/session", { content: "Start", deliveryId: "create1" })).payload.deduplicated, true);
    assert.equal((await call("GET", "/api/ui/bots/one", null, false)).status, 403);
    assert.equal((await call("POST", "/api/ui/bots", { botId: "two", name: "Two", permissions: { engineModes: { codex: "on-request" } } })).status, 201);
    assert.equal((await call("POST", "/api/ui/bots/two/bind", { sessionKey: "codex:known", pointerRevision: 0 })).status, 200);
    live = false;
    assert.equal((await call("POST", "/api/ui/bots/two/messages", { content: "blocked", deliveryId: "d1" })).status, 400);
    assert.equal(sent.length, 0);
  } finally { store?.close(); rmSync(root, { recursive: true, force: true }); }
});

test("bot HTTP API permits the owner and blocks peer access to private documents", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "localmcp-bot-owner-"));
  let router;
  let server;
  try {
    const config = createRuntimeConfig({ cwd: root, env: { HOME: root, USERPROFILE: root, LOCALMCP_RUNTIME_DIR: root, SECRET_KEY: "bot-test-secret", ALLOW_AGENTS: "1", LOCALMCP_INSTANCE_ID: "bot-api-test" } });
    const peerStore = createPeerStore({ config, artifactDir: path.join(root, ".mcp-artifacts") });
    peerStore.upsertPeer({ deviceId: "external", contactType: "contact", alias: "External" });
    const auth = createAuthService({ config, peerStore });
    const audit = createAuditLogger({ auditDir: config.state.auditDir });
    router = createUiRouter({ config, auth, audit, agentHub: {}, peerStore, homeDir: root, botDataDir: path.join(root, "bots-data"), dbPath: path.join(root, "ui-cache.sqlite"), enableRoomScheduleTimer: false });
    server = http.createServer((req, res) => {
      const peer = req.headers["x-test-peer"] ? { peerDeviceId: "external", permission: "readonly", localRecord: peerStore.getPeer("external") } : null;
      void router.handle(req, res, new URL(req.url, "http://localhost"), { peerContext: peer }).catch(() => res.writeHead(500).end());
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const created = await fetch(`${base}/api/ui/bots`, { method: "POST", headers: { "x-secret-key": "bot-test-secret", "content-type": "application/json" }, body: JSON.stringify({ botId: "private", name: "Private" }) });
    assert.equal(created.status, 201);
    const denied = await fetch(`${base}/api/ui/bots/private`, { headers: { "x-test-peer": "external" } });
    assert.equal(denied.status, 403);
    router.sessionCtl.resolveSessionTarget = () => ({ session: { engine: "codex", sessionId: "active" } });
    const ownerHeaders = { "x-secret-key": "bot-test-secret", "content-type": "application/json" };
    const bound = await fetch(`${base}/api/ui/bots/private/bind`, { method: "POST", headers: ownerHeaders, body: JSON.stringify({ sessionKey: "codex:active", pointerRevision: 0 }) });
    assert.equal(bound.status, 200);
    const roomResponse = await fetch(`${base}/api/ui/rooms`, { method: "POST", headers: ownerHeaders, body: JSON.stringify({ title: "Test room" }) });
    assert.equal(roomResponse.status, 404);
    const memberResponse = await fetch(`${base}/api/ui/rooms/room-hidden/members`, { method: "POST", headers: ownerHeaders, body: JSON.stringify({ botId: "private", engine: "spoof", sessionId: "wrong" }) });
    assert.equal(memberResponse.status, 404);
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    router?.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("UI restart reconciles a pending private memory task before permitting shares", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "localmcp-bot-recovery-"));
  const dataDir = path.join(root, "bot-data");
  const config = createRuntimeConfig({ cwd: root, env: { HOME: root, USERPROFILE: root, LOCALMCP_RUNTIME_DIR: root, SECRET_KEY: "bot-recovery-secret", ALLOW_AGENTS: "1", LOCALMCP_INSTANCE_ID: "bot-recovery" } });
  let bots = createBotStore({ dataDir, deviceId: config.state.deviceId || "local" });
  let router;
  let server;
  try {
    bots.create({ botId: "one", name: "One" });
    const pending = bots.beginPrivateMemory("one");
    bots.attachPrivateTask("one", pending, "task-recovered");
    bots.close();
    bots = null;
    const agentHub = { store: { getTask: (id) => id === "task-recovered" ? { taskId: id, engine: "codex", sessionId: "private-after-restart", status: "completed" } : null, onTaskUpdate: () => () => {} } };
    router = createUiRouter({ config, auth: createAuthService({ config }), audit: createAuditLogger({ auditDir: config.state.auditDir }), agentHub, homeDir: root, botDataDir: dataDir, dbPath: path.join(root, "ui-cache.sqlite"), enableRoomScheduleTimer: false });
    server = http.createServer((req, res) => { void router.handle(req, res, new URL(req.url, "http://localhost")).catch(() => res.writeHead(500).end()); });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/ui/bots/privacy`, { headers: { "x-secret-key": "bot-recovery-secret" } });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).publicSharingBlocked, false);
    const check = createBotStore({ dataDir, deviceId: config.state.deviceId || "local" });
    try { assert.equal(check.isPrivateSession("codex:private-after-restart"), true); } finally { check.close(); }
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    router?.close();
    bots?.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("bot_heartbeat updates own profile in place, syncs authority identity, obeys 15800B descriptor cap, and fails closed", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "localmcp-bot-hb-profile-"));
  const db = new DatabaseSync(":memory:");
  const privateStore = {
    db,
    verify() {},
    seal: (value) => `sealed:${Buffer.from(value).toString("base64")}`,
    unseal: (value) => Buffer.from(value.slice(7), "base64").toString(),
  };
  let server;
  let router;
  try {
    const config = createRuntimeConfig({
      cwd: root,
      env: {
        HOME: root,
        USERPROFILE: root,
        LOCALMCP_RUNTIME_DIR: root,
        SECRET_KEY: "hb-profile-owner-secret",
        ALLOW_AGENTS: "1",
        PUBLIC_MCP_URL: "https://localmcp.example/mcp",
        LOCALMCP_INSTANCE_ID: "bot-hb-profile",
      },
    });
    const authority = createExternalBotAuthority(privateStore);
    const auth = createAuthService({ config });
    const audit = createAuditLogger({ auditDir: config.state.auditDir });
    router = createUiRouter({
      config,
      auth,
      audit,
      agentHub: { store: { getTask: () => null, onTaskUpdate: () => () => {} } },
      homeDir: root,
      dbPath: path.join(root, "ui-cache.sqlite"),
      botDataDir: path.join(root, "bots-data"),
      enableRoomScheduleTimer: false,
      getExternalAuthority: async () => authority,
    });
    const registry = createToolRegistry({
      config,
      auth,
      audit,
      agentHub: { store: { getTask: () => null, onTaskUpdate: () => () => {} } },
      getExternalAuthority: async () => authority,
      getExternalBotAdapter: async () => router.getExternalBotAdapter(),
      getBotStore: async () => router.getBotStore(),
    });
    const ownerDescBytes = Buffer.byteLength(JSON.stringify(registry.descriptorsFor({ kind: "secret-key" })), "utf8");
    assert.ok(ownerDescBytes <= 15800, `owner descriptors ${ownerDescBytes}B exceeded 15800B`);

    server = http.createServer((req, res) => {
      void (async () => {
        const url = new URL(req.url, "http://127.0.0.1");
        if (url.pathname === "/mcp") {
          const authRes = await authenticateExternalBotBearer(auth.extractBearerToken(req), async () => authority);
          if (!authRes.authContext) { res.writeHead(401).end(); return; }
          const body = await readRpcBody(req);
          if (await handleClassicStatelessRpc(req, res, body, registry, authRes.authContext, config.state, auth)) return;
          res.writeHead(400).end();
          return;
        }
        await router.handle(req, res, url);
      })().catch(() => { if (!res.headersSent) res.writeHead(500).end(); });
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const owner = { "x-secret-key": "hb-profile-owner-secret", "content-type": "application/json" };

    const createdRes = await fetch(`${base}/api/ui/bots/external/enrollments`, {
      method: "POST",
      headers: owner,
      body: JSON.stringify({
        requestId: "hb-self-1",
        name: "Initial Bot",
        transports: [{ type: "signal_poll" }],
      }),
    });
    assert.equal(createdRes.status, 201);
    const created = await createdRes.json();
    const botId = created.bot.botId;
    const enrollToken = JSON.parse(created.guide.split("\n").find((line) => line.startsWith("{"))).enrollToken;
    const paired = await (await fetch(`${base}/api/external-bots/enroll`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-proto": "https" },
      body: JSON.stringify({ botId, enrollToken }),
    })).json();
    const originalScopes = authority.getBotScopes(botId);

    const callHb = async (args) => {
      const response = await fetch(`${base}/mcp`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${paired.callbackToken}`,
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "bot_heartbeat", arguments: args },
        }),
      });
      return (await response.json()).result;
    };

    // Update name, description, note (via remark alias), source, and shorthand palette avatar in place
    const upd1 = await callHb({
      name: "Renamed Muse Bot",
      description: "Automated research partner",
      remark: "Runs nightly digest",
      source: "Muse",
      avatar: { shape: "rocket", color: "teal" },
    });
    assert.equal(upd1.isError, undefined);
    assert.equal(upd1.structuredContent.ok, true);
    assert.equal(upd1.structuredContent.profileUpdated, true);
    assert.equal(upd1.structuredContent.profile.botId, botId);
    assert.equal(upd1.structuredContent.profile.name, "Renamed Muse Bot");
    assert.equal(upd1.structuredContent.profile.description, "Automated research partner");
    assert.equal(upd1.structuredContent.profile.note, "Runs nightly digest");
    assert.equal(upd1.structuredContent.profile.source, "Muse");
    assert.equal(upd1.structuredContent.profile.avatar.definition.id, "rocket");
    assert.equal(upd1.structuredContent.profile.avatar.color, "#14b3a5");
    assert.equal(upd1.structuredContent.avatarGalleryIds.length, 16);
    assert.equal(upd1.structuredContent.avatarPalette.length, 11);
    assert.equal(JSON.stringify(upd1).includes(paired.callbackToken), false);
    assert.equal(authority.publicStatus(botId).name, "Renamed Muse Bot");
    assert.deepEqual(authority.getBotScopes(botId), originalScopes);

    // Random avatar + canonical note override + Doubao source
    const upd2 = await callHb({ note: "Updated note", source: "Doubao", avatar: "random" });
    assert.equal(upd2.isError, undefined);
    assert.equal(upd2.structuredContent.profile.note, "Updated note");
    assert.equal(upd2.structuredContent.profile.source, "Doubao");
    assert.equal(upd2.structuredContent.profile.avatar.kind, "open-bot-avatar");
    assert.equal(authority.publicStatus(botId).name, "Renamed Muse Bot");

    // Gallery shape id string & HTTPS URL
    const upd3 = await callHb({ avatar: "cat" });
    assert.equal(upd3.structuredContent.profile.avatar.definition.id, "cat");
    const upd4 = await callHb({ avatar: "https://example.com/custom.png" });
    assert.equal(upd4.structuredContent.profile.avatar, "https://example.com/custom.png");

    // Fail-closed rejections: off-palette color, SVG/data URI, empty name, control chars, oversized note, cross-bot spoofing
    assert.equal((await callHb({ avatar: { shape: "cat", color: "#00ff00" } })).isError, true);
    assert.equal((await callHb({ avatar: "data:image/svg+xml,<svg></svg>" })).isError, true);
    assert.equal((await callHb({ avatar: "https://example.com/xss.svg" })).isError, true);
    assert.equal((await callHb({ name: "   " })).isError, true);
    assert.equal((await callHb({ name: "Bad\nName" })).isError, true);
    assert.equal((await callHb({ note: "x".repeat(1001) })).isError, true);
    assert.equal((await callHb({ description: "y".repeat(1001) })).isError, true);
    assert.equal((await callHb({ note: "a", remark: "b" })).isError, true);
    assert.equal((await callHb({ botId: "other-bot" })).isError, true);
    assert.equal((await router.getBotStore()).list().length, 1);

    // Owner UI PATCH syncs name & saves source/note cleanly
    const patchRes = await fetch(`${base}/api/ui/bots/${encodeURIComponent(botId)}`, {
      method: "PATCH",
      headers: owner,
      body: JSON.stringify({ name: "Owner Renamed", source: "Grok Bot", note: "From owner UI" }),
    });
    assert.equal(patchRes.status, 200);
    assert.equal(authority.publicStatus(botId).name, "Owner Renamed");
    const blockedPatch = await fetch(`${base}/api/ui/bots/${encodeURIComponent(botId)}`, {
      method: "PATCH",
      headers: owner,
      body: JSON.stringify({ defaultEngine: "codex" }),
    });
    assert.equal(blockedPatch.status, 400);
    const listRes = await (await fetch(`${base}/api/ui/bots`, { headers: owner })).json();
    assert.equal(listRes.bots[0].source, "Grok Bot");
    assert.equal(listRes.bots[0].note, "From owner UI");
    const extStatusRes = await (await fetch(`${base}/api/ui/bots/${encodeURIComponent(botId)}/external`, { headers: owner })).json();
    assert.equal(extStatusRes.ok, true);
    assert.equal(extStatusRes.bot.name, "Owner Renamed");
    assert.equal(extStatusRes.bot.source, "Grok Bot");
    assert.equal(extStatusRes.bot.description, "Automated research partner");
    assert.equal(extStatusRes.bot.note, "From owner UI");
    assert.equal(extStatusRes.bot.avatar, "https://example.com/custom.png");
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    router?.close();
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
