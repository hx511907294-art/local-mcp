import test from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomInt } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { DatabaseSync } from "node:sqlite";
import { createRuntimeConfig } from "../../src/core/config.js";
import { createAuthService } from "../../src/core/auth.js";
import { createAuditLogger } from "../../src/core/audit.js";
import { createUiRouter } from "../../src/ui/api.js";
import { createExternalBotAuthority } from "../../src/bots/external-authority.js";
import { createToolRegistry } from "../../src/tools/registry.js";
import { authenticateExternalBotBearer } from "../../src/bots/auth.js";
import { handleClassicStatelessRpc, readRpcBody } from "../../src/core/protocol.js";
import { makeWebhookSignature } from "../../src/bots/external-transport.js";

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

function verifySignature(secret, header, rawBody) {
  const match = String(header || "").match(/^t=(\d+),v1=([a-f0-9]{64})$/);
  if (!match) return false;
  const expected = createHmac("sha256", secret).update(`${match[1]}.${rawBody}`, "utf8").digest("hex");
  return expected === match[2];
}

test("direct messages reach an external bot and return its reply while rooms stay disabled", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "localmcp-external-dm-"));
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
      received.push({
        authorization: req.headers.authorization,
        signature: req.headers["x-localmcp-signature-256"],
        raw: body,
        body: JSON.parse(body),
      });
      res.writeHead(204).end();
    });
    await listenIsolated(receiver);
    const receiverUrl = `http://127.0.0.1:${receiver.address().port}/wake`;
    const config = createRuntimeConfig({
      cwd: root,
      env: {
        HOME: root,
        USERPROFILE: root,
        LOCALMCP_RUNTIME_DIR: root,
        SECRET_KEY: "dm-secret",
        ALLOW_AGENTS: "1",
        LOCALMCP_INSTANCE_ID: "external-dm",
        LOCAL_MCP_DATA_DIR: path.join(root, "bots-data"),
        SENSITIVE_PATH_GUARD: "0",
      },
    });
    config.state.publicMcpUrl = "https://localmcp.example/mcp";
    const auth = createAuthService({ config });
    const audit = createAuditLogger({ auditDir: config.state.auditDir });
    router = createUiRouter({
      config,
      auth,
      audit,
      agentHub: {
        store: { getTask: () => null, onTaskUpdate: () => () => {} },
        getOrUpdateResult: async ({ task_id }) => { throw new Error(`Task not found or expired: ${task_id}`); },
        dispatchTask: async () => { throw new Error("local dispatch should not run for external bots"); },
        notifyOrInbox: async () => { throw new Error("local notify should not run for external bots"); },
      },
      homeDir: root,
      dbPath: path.join(root, "ui-cache.sqlite"),
      botDataDir: path.join(root, "bots-data"),
      enableRoomScheduleTimer: false,
      getExternalAuthority: async () => authority,
      externalBotPost: async ({ bearer, secret, signatureHeader, payload }) => {
        const raw = JSON.stringify(payload);
        const headers = { authorization: `Bearer ${bearer}`, "content-type": "application/json" };
        if (secret) headers[signatureHeader || "x-localmcp-signature-256"] = makeWebhookSignature(secret, raw);
        return fetch(receiverUrl, { method: "POST", headers, body: raw });
      },
    });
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
    const owner = { "x-secret-key": "dm-secret", "content-type": "application/json" };

    assert.equal((await fetch(`${base}/api/ui/rooms`, { headers: owner })).status, 404);

    const createdRes = await fetch(`${base}/api/ui/bots/external/enrollments`, {
      method: "POST",
      headers: owner,
      body: JSON.stringify({
        requestId: "dm-e2e",
        name: "AtaGrok",
        transports: [{ type: "webhook", url: "https://bot.example/wake", bearer: "receiver-bearer" }, { type: "signal_poll" }],
      }),
    });
    assert.equal(createdRes.status, 201);
    const created = await createdRes.json();
    const registration = JSON.parse(created.guide.split("\n").find((line) => line.startsWith("{")));
    const pairedRes = await fetch(`${base}/api/external-bots/enroll`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(registration) });
    assert.equal(pairedRes.status, 200);
    const paired = await pairedRes.json();
    assert.equal(typeof paired.callbackToken, "string");
    assert.equal(typeof paired.signingSecret, "string");
    assert.ok(paired.signingSecret.length >= 32);
    assert.equal(paired.signatureHeader, "X-LocalMCP-Signature-256");

    const listed = await (await fetch(`${base}/api/ui/bots`, { headers: owner })).json();
    const listedBot = listed.bots.find((item) => item.botId === created.bot.botId);
    assert.equal(listedBot?.name, "AtaGrok");
    assert.equal(listedBot?.source, "bot.example");
    assert.deepEqual(listedBot?.contactTransports, [
      { type: "webhook", address: "https://bot.example/wake" },
      { type: "signal_poll", address: "/api/external-bots/signal" },
    ]);
    const listedJson = JSON.stringify(listedBot);
    assert.equal(listedJson.includes("receiver-bearer"), false);
    assert.equal(listedJson.includes(paired.signingSecret), false);
    assert.equal(listedJson.includes("bearer"), false);

    registry = createToolRegistry({
      config,
      auth,
      audit,
      agentHub: {
        store: { getTask: () => null },
        getOrUpdateResult: async ({ task_id }) => { throw new Error(`Task not found or expired: ${task_id}`); },
        dispatchTask: async () => { throw new Error("local dispatch should not run for external bots"); },
        notifyOrInbox: async () => { throw new Error("local notify should not run for external bots"); },
        listAgents: async () => ({ ok: true, registered: [], discoveredSessions: [] }),
      },
      getBotStore: async () => router.getBotStore(),
      getExternalAuthority: async () => authority,
      getExternalBotAdapter: () => router.getExternalBotAdapter(),
      ensureRoomService: async () => router.roomService,
      projectBotReply: async (reply) => router.roomService.projectExternalBotReply(reply),
    });

    const dispatched = await registry.callTool({
      params: { name: "agent_dispatch", arguments: { target: created.bot.botId, prompt: "hello from muse", wait_seconds: 0 } },
    }, { kind: "secret-key" });
    assert.equal(dispatched.isError, undefined);
    assert.equal(dispatched.structuredContent.botId, created.bot.botId);
    assert.equal(dispatched.structuredContent.engine, "external");
    const deliveryId = dispatched.structuredContent.deliveryId;
    assert.equal(typeof deliveryId, "string");
    assert.equal(received.length, 1);
    assert.deepEqual(received[0].body, { deliveryId });
    assert.equal(received[0].authorization, "Bearer receiver-bearer");
    assert.equal(verifySignature(paired.signingSecret, received[0].signature, received[0].raw), true);

    const callMcp = async (name, args, token = paired.callbackToken) => {
      const response = await fetch(`${base}/mcp`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
      });
      return response.status === 200 ? (await response.json()).result : { httpStatus: response.status };
    };

    const claim = await callMcp("bot_inbox_claim", { deliveryId, claimId: "dm-claim-1" });
    assert.equal(claim.structuredContent.delivery.deliveryId, deliveryId);
    assert.match(claim.structuredContent.delivery.content, /hello from muse/);
    await callMcp("bot_heartbeat", { deliveryId });
    const reply = await callMcp("bot_reply", { deliveryId, content: "AtaGrok reply", status: "done" });
    assert.equal(reply.structuredContent.status, "done");

    const polled = await registry.callTool({
      params: { name: "agent_result", arguments: { task_id: deliveryId } },
    }, { kind: "secret-key" });
    assert.equal(polled.structuredContent.reply, "AtaGrok reply");
    assert.equal(polled.structuredContent.status, "completed");

    const httpSend = await fetch(`${base}/api/ui/bots/${created.bot.botId}/messages`, {
      method: "POST",
      headers: owner,
      body: JSON.stringify({ content: "hello from chat", deliveryId: "chat-dm-1" }),
    });
    assert.equal(httpSend.status, 200);
    const httpBody = await httpSend.json();
    assert.equal(httpBody.deliveryId, "chat-dm-1");
    const chatClaim = await callMcp("bot_inbox_claim", { deliveryId: "chat-dm-1", claimId: "dm-claim-2" });
    assert.match(chatClaim.structuredContent.delivery.content, /hello from chat/);
    await callMcp("bot_reply", { deliveryId: "chat-dm-1", content: "chat reply", status: "done" });
    const thread = await (await fetch(`${base}/api/ui/bots/${created.bot.botId}/messages`, { headers: owner })).json();
    const dmRow = thread.messages.find((item) => item.deliveryId === "chat-dm-1" && item.reply === "chat reply");
    assert.equal(Boolean(dmRow), true);
    assert.equal(dmRow.content, "hello from chat");

    const notified = await registry.callTool({
      params: { name: "agent_notify", arguments: { action: "send", to_agent: created.bot.botId, message: "notify path" } },
    }, { kind: "secret-key" });
    assert.equal(notified.structuredContent.engine, "external");
    const notifyClaim = await callMcp("bot_inbox_claim", { deliveryId: notified.structuredContent.deliveryId });
    assert.match(notifyClaim.structuredContent.delivery.content, /notify path/);
    await callMcp("bot_reply", { deliveryId: notified.structuredContent.deliveryId, content: "notify reply", status: "done" });

    const waited = registry.callTool({
      params: { name: "agent_dispatch", arguments: { target: `bot:${created.bot.botId}`, prompt: "wait for me", wait_seconds: 5 } },
    }, { kind: "secret-key" });
    const waitClaim = await (async () => {
      for (let i = 0; i < 40; i += 1) {
        const item = await callMcp("bot_inbox_claim", {});
        if (item.structuredContent?.delivery?.content?.includes("wait for me")) return item;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw new Error("wait delivery was not claimable");
    })();
    await callMcp("bot_reply", { deliveryId: waitClaim.structuredContent.delivery.deliveryId, content: "wait reply", status: "done" });
    const waitedResult = await waited;
    assert.equal(waitedResult.structuredContent.reply, "wait reply");
    assert.equal((await fetch(`${base}/api/ui/rooms`, { headers: owner })).status, 404);
  } finally {
    if (api) await new Promise((resolve) => api.close(resolve));
    if (receiver) await new Promise((resolve) => receiver.close(resolve));
    router?.close();
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("external bot inbox lifecycle pushes non-sensitive SSE events and handles late bot_reply gracefully after timeout", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "localmcp-external-sse-"));
  const db = new DatabaseSync(":memory:");
  const privateStore = { db, verify() {}, seal: (v) => `sealed:${Buffer.from(v).toString("base64")}`, unseal: (v) => Buffer.from(v.slice(7), "base64").toString() };
  let nowMs = 3_000_000;
  const authority = createExternalBotAuthority(privateStore, {
    now: () => nowMs,
    claimTimeoutMs: 2_000,
    executionTtlMs: 4_000,
  });
  let router;
  let api;
  let registry;
  const sseAbort = new AbortController();
  const sseEvents = [];
  let sseRaw = "";
  try {
    const config = createRuntimeConfig({
      cwd: root,
      env: {
        HOME: root,
        USERPROFILE: root,
        LOCALMCP_RUNTIME_DIR: root,
        SECRET_KEY: "sse-secret",
        ALLOW_AGENTS: "1",
        LOCALMCP_INSTANCE_ID: "external-sse",
        LOCAL_MCP_DATA_DIR: path.join(root, "bots-data"),
        SENSITIVE_PATH_GUARD: "0",
      },
    });
    config.state.publicMcpUrl = "https://localmcp.example/mcp";
    const auth = createAuthService({ config });
    const audit = createAuditLogger({ auditDir: config.state.auditDir });
    router = createUiRouter({
      config,
      auth,
      audit,
      agentHub: {
        store: { getTask: () => null, onTaskUpdate: () => () => {} },
        getOrUpdateResult: async () => { throw new Error("not local"); },
        dispatchTask: async () => { throw new Error("not local"); },
        notifyOrInbox: async () => { throw new Error("not local"); },
      },
      homeDir: root,
      dbPath: path.join(root, "ui-cache.sqlite"),
      botDataDir: path.join(root, "bots-data"),
      enableRoomScheduleTimer: false,
      getExternalAuthority: async () => authority,
    });
    registry = createToolRegistry({
      config,
      auth,
      audit,
      agentHub: {
        store: { getTask: () => null },
        listAgents: async () => ({ ok: true, registered: [], discoveredSessions: [] }),
      },
      getBotStore: async () => router.getBotStore(),
      getExternalAuthority: async () => authority,
      getExternalBotAdapter: () => router.getExternalBotAdapter(),
      ensureRoomService: async () => router.roomService,
      projectBotReply: async (reply) => router.roomService.projectExternalBotReply(reply),
      broadcastEvent: (ev) => router.broadcastEvent(ev),
    });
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
    })().catch(() => { try { res.writeHead(500).end(); } catch {} }); });
    await listenIsolated(api);
    const base = `http://127.0.0.1:${api.address().port}`;
    const owner = { "x-secret-key": "sse-secret", "content-type": "application/json" };

    const createdRes = await fetch(`${base}/api/ui/bots/external/enrollments`, {
      method: "POST",
      headers: owner,
      body: JSON.stringify({ requestId: "sse-bot-1", name: "SseBot", transports: [{ type: "signal_poll" }] }),
    });
    assert.equal(createdRes.status, 201);
    const created = await createdRes.json();
    const reg = JSON.parse(created.guide.split("\n").find((line) => line.startsWith("{")));
    const paired = await (await fetch(`${base}/api/external-bots/enroll`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(reg),
    })).json();

    // Subscribe to UI SSE stream
    const sseRes = await fetch(`${base}/api/ui/stream?clientId=test_ext_sse`, {
      headers: { "x-secret-key": "sse-secret" },
      signal: sseAbort.signal,
    });
    assert.equal(sseRes.status, 200);
    const reader = sseRes.body.getReader();
    const decoder = new TextDecoder();
    let sseBuf = "";
    const pump = (async () => {
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          const chunk = decoder.decode(value, { stream: true });
          sseRaw += chunk;
          sseBuf += chunk;
          let idx;
          while ((idx = sseBuf.indexOf("\n\n")) !== -1) {
            const frame = sseBuf.slice(0, idx);
            sseBuf = sseBuf.slice(idx + 2);
            const dataLine = frame.split(/\r?\n/).find((l) => l.startsWith("data: "));
            if (dataLine) {
              try { sseEvents.push(JSON.parse(dataLine.slice(6))); } catch {}
            }
          }
        }
      } catch {}
    })();

    const waitForEvent = async (pred, label) => {
      for (let i = 0; i < 40; i += 1) {
        const hit = sseEvents.find(pred);
        if (hit) return hit;
        await new Promise((r) => setTimeout(r, 25));
      }
      throw new Error(`Timed out waiting for SSE event: ${label}`);
    };
    await waitForEvent((ev) => ev.type === "connected", "connected");

    const callMcp = async (name, args) => {
      const response = await fetch(`${base}/mcp`, {
        method: "POST",
        headers: { authorization: `Bearer ${paired.callbackToken}`, "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
      });
      return (await response.json()).result;
    };

    // 1) Normal lifecycle: queued -> claimed -> running -> done (bot_reply)
    const sendRes = await fetch(`${base}/api/ui/bots/${created.bot.botId}/messages`, {
      method: "POST",
      headers: owner,
      body: JSON.stringify({ content: "SECRET_USER_PROMPT_BODY", deliveryId: "sse_dm_1" }),
    });
    assert.equal(sendRes.status, 200);
    await waitForEvent((ev) => ev.type === "external_bot_inbox_updated" && ev.deliveryId === "sse_dm_1" && ev.status === "queued", "queued");

    await callMcp("bot_inbox_claim", { deliveryId: "sse_dm_1", claimId: "sse_c_1" });
    await waitForEvent((ev) => ev.type === "external_bot_inbox_updated" && ev.deliveryId === "sse_dm_1" && ev.status === "claimed", "claimed");

    await callMcp("bot_heartbeat", { deliveryId: "sse_dm_1" });
    await waitForEvent((ev) => ev.type === "external_bot_inbox_updated" && ev.deliveryId === "sse_dm_1" && ev.status === "running", "running");

    await callMcp("bot_reply", { deliveryId: "sse_dm_1", content: "SECRET_BOT_REPLY_TEXT", status: "done" });
    const doneEv = await waitForEvent((ev) => ev.type === "external_bot_inbox_updated" && ev.deliveryId === "sse_dm_1" && ev.status === "done", "done");
    assert.equal(doneEv.botId, created.bot.botId);
    assert.equal(doneEv.reason, "bot_reply");

    // 2) Timeout convergence emits SSE timed_out and late bot_reply returns structured non-crashing response
    await fetch(`${base}/api/ui/bots/${created.bot.botId}/messages`, {
      method: "POST",
      headers: owner,
      body: JSON.stringify({ content: "will timeout", deliveryId: "sse_dm_2" }),
    });
    await callMcp("bot_inbox_claim", { deliveryId: "sse_dm_2", claimId: "sse_c_2" });
    nowMs += 2_500;
    const listAfterTimeout = await (await fetch(`${base}/api/ui/bots/${created.bot.botId}/messages`, { headers: owner })).json();
    const timedOutRow = listAfterTimeout.messages.find((m) => m.deliveryId === "sse_dm_2");
    assert.equal(timedOutRow?.status, "timed_out");
    assert.equal(timedOutRow?.failureReason, "claim_timeout");
    const timeoutEv = await waitForEvent((ev) => ev.type === "external_bot_inbox_updated" && ev.deliveryId === "sse_dm_2" && ev.status === "timed_out", "timed_out");
    assert.equal(timeoutEv.reason, "claim_timeout");

    // Late bot_reply via MCP does NOT crash and returns explicit INBOX_DELIVERY_TIMED_OUT
    const lateReply = await callMcp("bot_reply", { deliveryId: "sse_dm_2", content: "too late", status: "done" });
    assert.equal(lateReply.isError, undefined);
    assert.equal(lateReply.structuredContent.ok, false);
    assert.equal(lateReply.structuredContent.accepted, false);
    assert.equal(lateReply.structuredContent.status, "timed_out");
    assert.equal(lateReply.structuredContent.code, "INBOX_DELIVERY_TIMED_OUT");

    // Security check: SSE payload must NEVER leak message content, reply text, or bot tokens
    assert.equal(sseRaw.includes("SECRET_USER_PROMPT_BODY"), false);
    assert.equal(sseRaw.includes("SECRET_BOT_REPLY_TEXT"), false);
    assert.equal(sseRaw.includes(paired.callbackToken), false);
    assert.equal(sseRaw.includes("sse-secret"), false);

    sseAbort.abort();
    await pump;
  } finally {
    sseAbort.abort();
    if (api) await new Promise((resolve) => api.close(resolve));
    router?.close();
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
