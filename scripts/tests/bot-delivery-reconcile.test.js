import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { AgentStore, isResultVerificationOnlyTask } from "../../src/agents/store.js";
import { mapBotRuntimeToAvatarState } from "../../src/bots/avatar.js";
import { createBotsHttpHandler } from "../../src/bots/router.js";
import { createBotStore, DEFAULT_MISSING_TASK_GRACE_MS } from "../../src/bots/store.js";
import { createRuntimeConfig } from "../../src/core/config.js";
import { createAuthService } from "../../src/core/auth.js";
import { createAuditLogger } from "../../src/core/audit.js";
import { createUiRouter } from "../../src/ui/api.js";

const hash = (text) => createHash("sha256").update(text, "utf8").digest("hex");

test("AgentStore.peekTask distinguishes missing, live, and TTL-expired tasks", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "lmcp-peek-task-"));
  try {
    const store = new AgentStore(dir);
    assert.deepEqual(store.peekTask("tsk_0000000000000001"), { exists: false, expired: false, task: null });

    const created = store.createTask({
      engine: "antigravity",
      targetAgent: "antigravity",
      title: "ttl test",
      ttlMs: 60_000,
    });
    assert.equal(store.peekTask(created.taskId).exists, true);
    assert.equal(store.peekTask(created.taskId).expired, false);
    assert.equal(store.getTask(created.taskId).taskId, created.taskId);

    const metaPath = path.join(store.tasksDir, created.taskId, "meta.json");
    const meta = JSON.parse(readFileSync(metaPath, "utf8"));
    meta.createdAt = new Date(Date.now() - 120_000).toISOString();
    writeFileSync(metaPath, JSON.stringify(meta, null, 2), "utf8");

    assert.equal(store.getTask(created.taskId), null);
    const peeked = store.peekTask(created.taskId);
    assert.equal(peeked.exists, true);
    assert.equal(peeked.expired, true);
    assert.equal(peeked.task.taskId, created.taskId);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("reconcileOpenDeliveries closes result_verification and expired/missing tasks while preserving real waits and uncertain rows", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "lmcp-bot-reconcile-"));
  let time = 1_000_000;
  let store;
  try {
    store = createBotStore({ dataDir: dir, deviceId: "home", now: () => time });
    store.create({ botId: "b_unverified", name: "Unverified", defaultEngine: "antigravity" });
    store.create({ botId: "b_approval", name: "Approval", defaultEngine: "antigravity" });
    store.create({ botId: "b_expired", name: "Expired", defaultEngine: "antigravity" });
    store.create({ botId: "b_active_expired", name: "ActiveExpired", defaultEngine: "antigravity" });
    store.create({ botId: "b_missing", name: "Missing", defaultEngine: "antigravity" });
    store.create({ botId: "b_uncertain", name: "Uncertain", defaultEngine: "antigravity" });
    store.create({ botId: "b_mock_null", name: "MockNull", defaultEngine: "antigravity" });

    // 1. result_verification-only task (under TTL) -> unverified + binds pointer + unblocks bot
    store.beginDelivery("b_unverified", {
      deliveryId: "d_unv",
      contentHash: hash("hi"),
      binding: { intent: "create", engine: "antigravity", contextGeneration: 0 },
    });
    store.attachDeliveryTask("b_unverified", "d_unv", "tsk_0000000000000011");
    const rvTask = {
      taskId: "tsk_0000000000000011",
      engine: "antigravity",
      sessionId: "sess-unv",
      status: "input_required",
      inputRequests: { result_verification: { kind: "result_verification", requestId: "req-1", taskId: "tsk_0000000000000011" } },
    };
    assert.equal(isResultVerificationOnlyTask(rvTask), true);
    assert.equal(mapBotRuntimeToAvatarState({ bot: { enabled: true }, task: rvTask, session: { status: "ready" }, now: time }), "idle");
    const c1 = store.reconcileOpenDeliveries("b_unverified", {
      peekTask: () => ({ exists: true, expired: false, task: rvTask }),
      getSession: () => ({ status: "ready" }),
    });
    assert.equal(c1, 1);
    assert.equal(store.getDelivery("b_unverified", "d_unv").status, "unverified");
    assert.equal(store.runtime("b_unverified").sessionId, "sess-unv");
    assert.equal(store.listOpenDeliveries("b_unverified").length, 0);
    // Unblocked for next delivery
    assert.equal(store.beginDelivery("b_unverified", { deliveryId: "d_unv_2", contentHash: hash("next") }).inserted, true);

    // 2. Real approval prompt (not result_verification-only) stays running and waiting
    store.beginDelivery("b_approval", { deliveryId: "d_app", contentHash: hash("rm") });
    store.attachDeliveryTask("b_approval", "d_app", "tsk_0000000000000012");
    const approvalTask = {
      taskId: "tsk_0000000000000012",
      status: "input_required",
      inputRequests: { approval: { kind: "approval", summary: "Allow command?" } },
    };
    assert.equal(isResultVerificationOnlyTask(approvalTask), false);
    assert.equal(mapBotRuntimeToAvatarState({ bot: { enabled: true }, task: approvalTask, session: { status: "ready" }, now: time }), "waiting");
    assert.equal(
      store.reconcileOpenDeliveries("b_approval", {
        peekTask: () => ({ exists: true, expired: false, task: approvalTask }),
      }),
      0
    );
    assert.equal(store.getDelivery("b_approval", "d_app").status, "running");

    // 3. TTL-expired working task with idle session -> expired
    store.switchPointer("b_expired", { deviceId: "home", engine: "antigravity", sessionId: "sess-exp" }, 0);
    store.beginDelivery("b_expired", { deliveryId: "d_exp", contentHash: hash("old") });
    store.attachDeliveryTask("b_expired", "d_exp", "tsk_0000000000000013");
    assert.equal(
      store.reconcileOpenDeliveries("b_expired", {
        peekTask: () => ({ exists: true, expired: true, task: { taskId: "tsk_0000000000000013", status: "working" } }),
        getSession: () => ({ status: "ready" }),
      }),
      1
    );
    assert.equal(store.getDelivery("b_expired", "d_exp").status, "expired");
    assert.equal(mapBotRuntimeToAvatarState({ bot: { enabled: true }, delivery: store.getDelivery("b_expired", "d_exp"), session: { status: "ready" }, now: time }), "idle");

    // 4. TTL-expired working task whose session is STILL running stays running
    store.switchPointer("b_active_expired", { deviceId: "home", engine: "antigravity", sessionId: "sess-active" }, 0);
    store.beginDelivery("b_active_expired", { deliveryId: "d_act", contentHash: hash("long") });
    store.attachDeliveryTask("b_active_expired", "d_act", "tsk_0000000000000014");
    assert.equal(
      store.reconcileOpenDeliveries("b_active_expired", {
        peekTask: () => ({ exists: true, expired: true, task: { taskId: "tsk_0000000000000014", status: "working" } }),
        getSession: () => ({ status: "running" }),
      }),
      0
    );
    assert.equal(store.getDelivery("b_active_expired", "d_act").status, "running");

    // 5. Missing task file respects grace window, then expires once session is idle
    store.beginDelivery("b_missing", { deliveryId: "d_miss", contentHash: hash("gone") });
    store.attachDeliveryTask("b_missing", "d_miss", "tsk_0000000000000015");
    assert.equal(
      store.reconcileOpenDeliveries("b_missing", {
        peekTask: () => ({ exists: false, expired: false, task: null }),
        getSession: () => ({ status: "ready" }),
      }),
      0
    );
    time += DEFAULT_MISSING_TASK_GRACE_MS + 1;
    assert.equal(
      store.reconcileOpenDeliveries("b_missing", {
        peekTask: () => ({ exists: false, expired: false, task: null }),
        getSession: () => ({ status: "ready" }),
      }),
      1
    );
    assert.equal(store.getDelivery("b_missing", "d_miss").status, "expired");

    // 6. Uncertain delivery (task_id === '') is NEVER auto-cleared
    store.beginDelivery("b_uncertain", { deliveryId: "d_unc", contentHash: hash("ambiguous") });
    time += DEFAULT_MISSING_TASK_GRACE_MS * 100;
    assert.equal(
      store.reconcileOpenDeliveries("b_uncertain", {
        peekTask: () => ({ exists: false, expired: false, task: null }),
      }),
      0
    );
    assert.equal(store.getDelivery("b_uncertain", "d_unc").status, "running");

    // 7. Mock getTask: () => null without peekTask leaves running untouched
    store.beginDelivery("b_mock_null", { deliveryId: "d_mock", contentHash: hash("mock") });
    store.attachDeliveryTask("b_mock_null", "d_mock", "tsk_0000000000000016");
    assert.equal(store.reconcileOpenDeliveries("b_mock_null", { getTask: () => null }), 0);
    assert.equal(store.getDelivery("b_mock_null", "d_mock").status, "running");
  } finally {
    store?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("bot HTTP routes auto-reconcile expired result_verification deliveries and unblock sending", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "lmcp-bot-http-reconcile-"));
  let store;
  try {
    store = createBotStore({ dataDir: dir, deviceId: "home" });
    store.create({
      botId: "initial",
      name: "Initial",
      defaultEngine: "antigravity",
      permissions: { engineModes: { antigravity: "auto" } },
    });
    store.switchPointer("initial", { deviceId: "home", engine: "antigravity", sessionId: "sess-1" }, 0);
    store.beginDelivery("initial", { deliveryId: "old_d1", contentHash: hash("hello") });
    store.attachDeliveryTask("initial", "old_d1", "tsk_0000000000000021");

    const tasks = new Map([
      [
        "tsk_0000000000000021",
        {
          exists: true,
          expired: true,
          task: {
            taskId: "tsk_0000000000000021",
            status: "input_required",
            inputRequests: { result_verification: { kind: "result_verification", requestId: "rv-1", taskId: "tsk_0000000000000021" } },
          },
        },
      ],
      [
        "tsk_0000000000000022",
        {
          exists: true,
          expired: false,
          task: {
            taskId: "tsk_0000000000000022",
            status: "input_required",
            inputRequests: { result_verification: { kind: "result_verification", requestId: "rv-2", taskId: "tsk_0000000000000022" } },
          },
        },
      ],
    ]);

    const handler = createBotsHttpHandler({
      getStore: async () => store,
      getOwnerId: () => "owner-1",
      sessionCtl: {
        getPermissionMode: async () => ({ available: true, live: true, mode: "auto", options: [{ id: "auto" }] }),
        resolveSessionTarget: () => ({ session: { engine: "antigravity", sessionId: "sess-1", status: "ready" } }),
        sendToSession: async () => ({ ok: true, taskId: "tsk_0000000000000022" }),
      },
      getTask: (tid) => {
        const rec = tasks.get(tid);
        return rec && !rec.expired ? rec.task : null;
      },
      peekTask: (tid) => tasks.get(tid) || { exists: false, expired: false, task: null },
      readJsonBody: async (req) => req.body,
      sendJson: (res, status, payload) => { res.status = status; res.payload = payload; },
    });
    const call = async (method, url, body) => {
      const res = {};
      await handler({ method, body }, res, new URL(url, "http://localhost"), { isOwner: true });
      return res;
    };

    const listRes = await call("GET", "/api/ui/bots");
    assert.equal(listRes.status, 200);
    assert.equal(listRes.payload.bots[0].avatarState, "idle");
    assert.equal(store.getDelivery("initial", "old_d1").status, "unverified");

    const delRes = await call("GET", "/api/ui/bots/initial/deliveries/old_d1");
    assert.equal(delRes.status, 200);
    assert.equal(delRes.payload.status, "unverified");

    const sendRes = await call("POST", "/api/ui/bots/initial/messages", { content: "ping again", deliveryId: "new_d2" });
    assert.equal(sendRes.status, 200);
    assert.equal(sendRes.payload.ok, true);
    assert.equal(sendRes.payload.status, "unverified");
    assert.equal(store.getDelivery("initial", "new_d2").status, "unverified");

    const detailRes = await call("GET", "/api/ui/bots/initial");
    assert.equal(detailRes.status, 200);
    assert.equal(detailRes.payload.avatarState, "idle");
  } finally {
    store?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("createUiRouter reconciles stale result_verification deliveries on startup and live task updates", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "lmcp-ui-bot-reconcile-"));
  const botDataDir = path.join(root, "bots-data");
  let router;
  try {
    const seed = createBotStore({ dataDir: botDataDir, deviceId: "dev-1" });
    seed.create({ botId: "standup", name: "Standup", defaultEngine: "antigravity" });
    seed.switchPointer("standup", { deviceId: "dev-1", engine: "antigravity", sessionId: "sess-su" }, 0);
    seed.beginDelivery("standup", { deliveryId: "d_su_1", contentHash: hash("hi") });
    seed.attachDeliveryTask("standup", "d_su_1", "tsk_0000000000000031");
    seed.close();

    const listeners = new Set();
    const taskRecord = {
      exists: true,
      expired: true,
      task: {
        taskId: "tsk_0000000000000031",
        status: "input_required",
        inputRequests: { result_verification: { kind: "result_verification", requestId: "rv-su-1", taskId: "tsk_0000000000000031" } },
      },
    };
    const liveTask = {
      taskId: "tsk_0000000000000032",
      status: "input_required",
      inputRequests: { result_verification: { kind: "result_verification", requestId: "rv-su-2", taskId: "tsk_0000000000000032" } },
    };
    const agentHub = {
      store: {
        getTask: (tid) => (tid === liveTask.taskId ? liveTask : null),
        peekTask: (tid) => (tid === "tsk_0000000000000031" ? taskRecord : tid === liveTask.taskId ? { exists: true, expired: false, task: liveTask } : { exists: false, expired: false, task: null }),
        onTaskUpdate: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
      },
    };
    const config = createRuntimeConfig({
      cwd: root,
      env: {
        HOME: root,
        USERPROFILE: root,
        LOCALMCP_RUNTIME_DIR: root,
        SECRET_KEY: "test-secret",
        LOCALMCP_INSTANCE_ID: "reconcile-test",
        LOCAL_MCP_DATA_DIR: botDataDir,
        ALLOW_AGENTS: "1",
        SENSITIVE_PATH_GUARD: "0",
      },
    });
    config.state.deviceId = "dev-1";
    router = createUiRouter({
      config,
      auth: createAuthService({ config }),
      audit: createAuditLogger({ auditDir: config.state.auditDir }),
      agentHub,
      homeDir: root,
      botDataDir,
      dbPath: path.join(root, "ui-cache.sqlite"),
      enableRoomScheduleTimer: false,
    });
    const store = await router.getBotStore();
    assert.equal(store.getDelivery("standup", "d_su_1").status, "unverified");

    // Live onTaskUpdate for result_verification also transitions running -> unverified
    store.beginDelivery("standup", { deliveryId: "d_su_2", contentHash: hash("next") });
    store.attachDeliveryTask("standup", "d_su_2", liveTask.taskId);
    for (const fn of listeners) fn({ task: liveTask });
    assert.equal(store.getDelivery("standup", "d_su_2").status, "unverified");
  } finally {
    router?.close();
    rmSync(root, { recursive: true, force: true });
  }
});
