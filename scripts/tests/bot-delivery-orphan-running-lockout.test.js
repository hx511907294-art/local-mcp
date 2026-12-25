import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createBotsHttpHandler } from "../../src/bots/router.js";
import { createBotStore } from "../../src/bots/store.js";
import { createAgentTools } from "../../src/tools/agents.js";

test("POST /api/ui/bots/:id/session validates cwd before reserving delivery so invalid cwd never permanently bricks the Bot", async (t) => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "lmcp-bot-orphan-session-"));
  const prevRuntimeDir = process.env.LOCALMCP_RUNTIME_DIR;
  process.env.LOCALMCP_RUNTIME_DIR = path.join(tmp, "runtime");

  const store = createBotStore({ dataDir: path.join(tmp, "bots"), deviceId: "home" });
  t.after(() => {
    store.close();
    if (prevRuntimeDir === undefined) delete process.env.LOCALMCP_RUNTIME_DIR;
    else process.env.LOCALMCP_RUNTIME_DIR = prevRuntimeDir;
    rmSync(tmp, { recursive: true, force: true });
  });

  const bot = store.create({
    name: "SessionBot",
    defaultEngine: "codex",
    permissions: { engineModes: { codex: "auto" } },
  });

  let createCalls = 0;
  let lastStatus = 0;
  let lastBody = null;
  const handler = createBotsHttpHandler({
    getStore: () => store,
    getOwnerId: () => "owner",
    sessionCtl: {
      getPermissionMode: async () => ({ available: true, options: [{ id: "auto" }] }),
      createNewSession: async () => {
        createCalls += 1;
        return { ok: true, task: { taskId: `tsk_ok_${createCalls}`, sessionId: "sess-1", engine: "codex", status: "completed" } };
      },
    },
    resolveAllowedPath: async (p) => {
      if (String(p).includes("forbidden")) throw new Error("Path outside allowedRoots");
      return tmp;
    },
    readJsonBody: async (req) => req._body,
    sendJson: (_res, code, body) => {
      lastStatus = code;
      lastBody = body;
    },
  });

  const url = new URL(`http://127.0.0.1/api/ui/bots/${bot.botId}/session`);

  // 1. Invalid cwd fails BEFORE reservation -> zero orphan running deliveries, createNewSession never invoked
  await handler({ method: "POST", _body: { deliveryId: "del-bad-cwd", content: "hello", cwd: "/forbidden/dir" } }, {}, url, { isOwner: true });
  assert.equal(lastStatus, 400);
  assert.match(String(lastBody?.error || ""), /allowedRoots/);
  assert.equal(createCalls, 0);
  assert.equal(store.listOpenDeliveries(bot.botId).length, 0, "Invalid cwd must not leave an orphan running delivery");

  // 2. Subsequent valid /session call succeeds immediately (Bot is not bricked)
  await handler({ method: "POST", _body: { deliveryId: "del-good-cwd", content: "hello", cwd: tmp } }, {}, url, { isOwner: true });
  assert.equal(lastStatus, 200);
  assert.equal(lastBody?.ok, true);
  assert.equal(createCalls, 1);
  assert.equal(store.listOpenDeliveries(bot.botId).length, 0);
});

test("POST /api/ui/bots/:id/messages rolls back delivery when pre-send context preparation throws while preserving 202 uncertain on sendToSession throw", async (t) => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "lmcp-bot-orphan-msg-"));
  const prevRuntimeDir = process.env.LOCALMCP_RUNTIME_DIR;
  process.env.LOCALMCP_RUNTIME_DIR = path.join(tmp, "runtime");

  const store = createBotStore({ dataDir: path.join(tmp, "bots"), deviceId: "home" });
  t.after(() => {
    store.close();
    if (prevRuntimeDir === undefined) delete process.env.LOCALMCP_RUNTIME_DIR;
    else process.env.LOCALMCP_RUNTIME_DIR = prevRuntimeDir;
    rmSync(tmp, { recursive: true, force: true });
  });

  const bot = store.create({
    name: "MsgBot",
    defaultEngine: "codex",
    permissions: { engineModes: { codex: "auto" } },
  });
  store.switchPointer(bot.botId, { deviceId: "home", engine: "codex", sessionId: "sess-live" }, 0);

  // Inject a one-shot failure during pre-send context preparation (readDocument inside renderBotContext)
  let failReadOnce = true;
  const origReadDoc = store.readDocument.bind(store);
  const wrappedStore = Object.create(store);
  wrappedStore.readDocument = (id, name, opts) => {
    if (failReadOnce && name === "SOUL.md") {
      failReadOnce = false;
      throw new Error("Simulated transient context read failure");
    }
    return origReadDoc(id, name, opts);
  };

  let sendThrow = false;
  let lastStatus = 0;
  let lastBody = null;
  const handler = createBotsHttpHandler({
    getStore: () => wrappedStore,
    getOwnerId: () => "owner",
    sessionCtl: {
      getPermissionMode: async () => ({ available: true, live: true, mode: "auto", options: [{ id: "auto" }] }),
      resolveSessionTarget: () => ({ session: { engine: "codex", sessionId: "sess-live", status: "ready", cwd: tmp } }),
      sendToSession: async () => {
        if (sendThrow) throw new Error("ambiguous transport drop");
        return { ok: true, taskId: "tsk_msg_1" };
      },
    },
    getTask: () => ({ taskId: "tsk_msg_1", status: "completed" }),
    readJsonBody: async (req) => req._body,
    sendJson: (_res, code, body) => {
      lastStatus = code;
      lastBody = body;
    },
  });

  const url = new URL(`http://127.0.0.1/api/ui/bots/${bot.botId}/messages`);

  // 1. Pre-send context prep throws -> delivery rolled back to 'failed', no orphan 'running' lock
  await handler({ method: "POST", _body: { deliveryId: "m-prep-fail", content: "ping" } }, {}, url, { isOwner: true });
  assert.equal(lastStatus, 400);
  assert.equal(store.getDelivery(bot.botId, "m-prep-fail")?.status, "failed");
  assert.equal(store.listOpenDeliveries(bot.botId).length, 0);

  // 2. Retry succeeds immediately
  await handler({ method: "POST", _body: { deliveryId: "m-ok", content: "ping" } }, {}, url, { isOwner: true });
  assert.equal(lastStatus, 200);
  assert.equal(lastBody?.ok, true);

  // 3. Real sendToSession throw still preserves 202 uncertain semantics (do not auto-clear ambiguous send)
  sendThrow = true;
  await handler({ method: "POST", _body: { deliveryId: "m-uncertain", content: "ambiguous" } }, {}, url, { isOwner: true });
  assert.equal(lastStatus, 202);
  assert.equal(lastBody?.status, "uncertain");
  assert.equal(store.getDelivery(bot.botId, "m-uncertain")?.status, "running");
});

test("MCP agent_dispatch(bot_id) rolls back unsent delivery when hub.dispatchTask throws so Bot is not permanently locked", async (t) => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "lmcp-bot-orphan-mcp-"));
  const prevRuntimeDir = process.env.LOCALMCP_RUNTIME_DIR;
  process.env.LOCALMCP_RUNTIME_DIR = path.join(tmp, "runtime");

  const store = createBotStore({ dataDir: path.join(tmp, "bots"), deviceId: "home" });
  t.after(() => {
    store.close();
    if (prevRuntimeDir === undefined) delete process.env.LOCALMCP_RUNTIME_DIR;
    else process.env.LOCALMCP_RUNTIME_DIR = prevRuntimeDir;
    rmSync(tmp, { recursive: true, force: true });
  });

  const bot = store.create({
    name: "McpBot",
    defaultEngine: "codex",
    permissions: { engineModes: { codex: "auto" } },
  });

  let shouldFail = true;
  const fakeHub = {
    store: {
      getTask: () => null,
      peekTask: () => ({ exists: false, expired: false, task: null }),
    },
    dispatchTask: async () => {
      if (shouldFail) throw new Error("Engine codex is unavailable");
      return {
        ok: true,
        task: { taskId: "tsk_mcp_1", engine: "codex", sessionId: "sess-mcp-1", status: "completed" },
      };
    },
  };

  const tools = createAgentTools({
    config: { state: { allowAgents: true, dataDir: path.join(tmp, "bots"), deviceId: "home" } },
    auth: { requireCapability: () => {} },
    agentHub: fakeHub,
    getBotStore: async () => store,
  });
  const dispatchTool = tools.find((item) => item.name === "agent_dispatch");
  assert.ok(dispatchTool);

  // 1. hub.dispatchTask throws -> error propagates AND unsent delivery is rolled back to 'failed'
  await assert.rejects(
    () => dispatchTool.handler({ target: `bot:${bot.botId}`, prompt: "run check" }, { authContext: { kind: "owner" } }),
    /Engine codex is unavailable/
  );
  assert.equal(store.listOpenDeliveries(bot.botId).length, 0, "Failed MCP dispatchTask must not leave orphan running delivery");

  // 2. Ambiguous delivery_outcome_unknown error MUST preserve running (uncertain) to prevent duplicate sends
  const origDispatch = fakeHub.dispatchTask;
  fakeHub.dispatchTask = async () => {
    const err = new Error("Ambiguous steer outcome");
    err.issue = "delivery_outcome_unknown";
    throw err;
  };
  await assert.rejects(
    () => dispatchTool.handler({ target: `bot:${bot.botId}`, prompt: "steer check" }, { authContext: { kind: "owner" } }),
    /Ambiguous steer outcome/
  );
  const openAfterAmbiguous = store.listOpenDeliveries(bot.botId);
  assert.equal(openAfterAmbiguous.length, 1, "delivery_outcome_unknown must remain running/uncertain rather than rolling back");
  store.failUnsentDelivery(bot.botId, openAfterAmbiguous[0].delivery_id);
  fakeHub.dispatchTask = origDispatch;

  // 3. Subsequent agent_dispatch succeeds immediately
  shouldFail = false;
  const res = await dispatchTool.handler({ target: `bot:${bot.botId}`, prompt: "run check again" }, { authContext: { kind: "owner" } });
  const parsed = JSON.parse(res.content[0].text);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.task.taskId, "tsk_mcp_1");
  assert.equal(store.listOpenDeliveries(bot.botId).length, 0);
});
