import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";

import { createPiAdapter } from "../../src/agents/providers/pi.js";
import { AgentStore } from "../../src/agents/store.js";

function createFakePiProcessFactory({ replyDelayMs = 80, emitAgentStart = true, setModelDelayMs = 0, exitOnSetModelProcIndex = -1 } = {}) {
  let seq = 0;
  const procs = [];

  function spawnRpc({ args = [] } = {}) {
    const id = ++seq;
    const child = new EventEmitter();
    child.pid = 20000 + id;
    child.spawnArgs = [...args];
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.receivedCommands = [];
    let closed = false;
    child.kill = () => {
      if (closed) return;
      closed = true;
      setImmediate(() => {
        child.emit("exit", 0, null);
        child.emit("close", 0, null);
      });
    };

    const resumeIdx = args.indexOf("--session");
    const initialSid = resumeIdx >= 0 && args[resumeIdx + 1] ? args[resumeIdx + 1] : `pi-sess-${id}`;

    let buf = "";
    child.stdin.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      const lines = buf.split("\n");
      buf = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.trim()) continue;
        const req = JSON.parse(line);
        child.receivedCommands.push(req);
        if (req.type === "get_state") {
          setImmediate(() => {
            if (!closed) {
              child.stdout.write(`${JSON.stringify({ type: "response", id: req.id, success: true, data: { sessionId: initialSid } })}\n`);
            }
          });
        } else if (req.type === "prompt") {
          setImmediate(() => {
            if (!closed) {
              child.stdout.write(`${JSON.stringify({ type: "response", id: req.id, success: true, data: {} })}\n`);
            }
          });
          const msg = req.message;
          setTimeout(() => {
            if (closed) return;
            if (emitAgentStart) {
              child.stdout.write(`${JSON.stringify({ type: "agent_start" })}\n`);
            }
            child.stdout.write(
              `${JSON.stringify({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: `Reply(${msg})` } })}\n`
            );
            child.stdout.write(`${JSON.stringify({ type: "agent_end", messages: [] })}\n`);
          }, replyDelayMs);
        } else if (req.type === "set_model") {
          if (exitOnSetModelProcIndex === id) {
            setTimeout(() => {
              if (!closed) {
                closed = true;
                child.emit("exit", 1, null);
                child.emit("close", 1, null);
              }
            }, Math.max(20, setModelDelayMs));
          } else {
            const respond = () => {
              if (!closed) {
                child.stdout.write(`${JSON.stringify({ type: "response", id: req.id, success: true, data: {} })}\n`);
              }
            };
            if (setModelDelayMs > 0) setTimeout(respond, setModelDelayMs);
            else setImmediate(respond);
          }
        } else if (req.type === "follow_up" || req.type === "steer" || req.type === "set_thinking_level" || req.type === "abort") {
          setImmediate(() => {
            if (!closed) {
              child.stdout.write(`${JSON.stringify({ type: "response", id: req.id, success: true, data: {} })}\n`);
            }
          });
        }
      }
    });

    procs.push(child);
    return child;
  }

  return { spawnRpc, procs, getSpawnCount: () => seq };
}

async function waitForTask(store, taskId, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const t = store.getTask(taskId);
    if (t && ["completed", "failed", "cancelled"].includes(t.status)) return t;
    await new Promise((r) => setTimeout(r, 20));
  }
  return store.getTask(taskId);
}

test("Pi concurrent dispatches on the same cwd isolate sessions so neither deadlocks nor misroutes output, while idle sessions remain reusable", async (t) => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "lmcp-pi-concurrent-"));
  const prevRuntimeDir = process.env.LOCALMCP_RUNTIME_DIR;
  process.env.LOCALMCP_RUNTIME_DIR = path.join(tmp, "runtime");

  const factory = createFakePiProcessFactory({ replyDelayMs: 90 });
  const adapter = createPiAdapter({
    findBin: () => "/usr/bin/pi",
    spawnRpc: factory.spawnRpc,
    checkQuarantine: () => ({ quarantined: false }),
  });
  t.after(async () => {
    await adapter.close();
    if (prevRuntimeDir === undefined) delete process.env.LOCALMCP_RUNTIME_DIR;
    else process.env.LOCALMCP_RUNTIME_DIR = prevRuntimeDir;
    rmSync(tmp, { recursive: true, force: true });
  });

  const store = new AgentStore(path.join(tmp, "store"));
  const t1 = store.createTask({ engine: "pi", targetAgent: "pi", title: "concurrent-1" });
  const t2 = store.createTask({ engine: "pi", targetAgent: "pi", title: "concurrent-2" });

  // 1. Concurrent Promise.all dispatch on identical cwd must spawn 2 isolated Pi RPC processes
  const [d1, d2] = await Promise.all([
    adapter.dispatch({ prompt: "PROMPT_ONE", cwd: tmp, taskId: t1.taskId, store }),
    adapter.dispatch({ prompt: "PROMPT_TWO", cwd: tmp, taskId: t2.taskId, store }),
  ]);
  assert.notEqual(d1.sessionId, d2.sessionId, "Concurrent new dispatches must not share a sessionId");
  assert.equal(factory.getSpawnCount(), 2, "Concurrent new dispatches on same cwd must spawn distinct Pi processes");

  const [r1, r2] = await Promise.all([waitForTask(store, t1.taskId), waitForTask(store, t2.taskId)]);
  assert.equal(r1.status, "completed", `Task 1 deadlocked or failed: ${r1.status}`);
  assert.equal(r2.status, "completed", `Task 2 deadlocked or failed: ${r2.status}`);
  assert.equal(r1.result?.summary, "Reply(PROMPT_ONE)", "Task 1 must receive its own reply");
  assert.equal(r2.result?.summary, "Reply(PROMPT_TWO)", "Task 2 must receive its own reply");

  // 2. Once idle, a subsequent dispatch on the same cwd still reuses the pooled idle session
  const t3 = store.createTask({ engine: "pi", targetAgent: "pi", title: "reused-idle" });
  await adapter.dispatch({ prompt: "PROMPT_THREE", cwd: tmp, taskId: t3.taskId, store });
  const r3 = await waitForTask(store, t3.taskId);
  assert.equal(r3.status, "completed");
  assert.equal(r3.result?.summary, "Reply(PROMPT_THREE)");
  assert.equal(factory.getSpawnCount(), 2, "Idle session should be reused once prior turns settle");
});

test("Pi pushMessage routes via follow_up/steer before agent_start arrives (isStreaming=false) without overwriting activeRun", async (t) => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "lmcp-pi-push-race-"));
  const prevRuntimeDir = process.env.LOCALMCP_RUNTIME_DIR;
  process.env.LOCALMCP_RUNTIME_DIR = path.join(tmp, "runtime");

  // Delay agent_start so pushMessage arrives while activeRun is unsettled AND isStreaming is still false
  const factory = createFakePiProcessFactory({ replyDelayMs: 120, emitAgentStart: false });
  const adapter = createPiAdapter({
    findBin: () => "/usr/bin/pi",
    spawnRpc: factory.spawnRpc,
    checkQuarantine: () => ({ quarantined: false }),
  });
  t.after(async () => {
    await adapter.close();
    if (prevRuntimeDir === undefined) delete process.env.LOCALMCP_RUNTIME_DIR;
    else process.env.LOCALMCP_RUNTIME_DIR = prevRuntimeDir;
    rmSync(tmp, { recursive: true, force: true });
  });

  const store = new AgentStore(path.join(tmp, "store"));
  const t1 = store.createTask({ engine: "pi", targetAgent: "pi", title: "initial" });
  const t2 = store.createTask({ engine: "pi", targetAgent: "pi", title: "followup" });

  const d1 = await adapter.dispatch({ prompt: "FIRST_TURN", cwd: tmp, taskId: t1.taskId, store });
  const pushRes = await adapter.pushMessage({
    targetId: d1.sessionId,
    message: "QUEUED_FOLLOWUP",
    cwd: tmp,
    deliveryMode: "queue",
    taskId: t2.taskId,
    store,
  });

  assert.equal(pushRes.queued, true, "pushMessage during unsettled activeRun must queue via follow_up");
  assert.equal(pushRes.targetTaskId, t1.taskId);
  assert.ok(
    factory.procs[0].receivedCommands.some((cmd) => cmd.type === "follow_up" && cmd.message === "QUEUED_FOLLOWUP"),
    "Expected follow_up RPC command instead of clobbering activeRun with a new prompt"
  );

  // Original turn must still settle cleanly with its own output (not orphaned in working)
  const r1 = await waitForTask(store, t1.taskId);
  assert.equal(r1.status, "completed");
  assert.equal(r1.result?.summary, "Reply(FIRST_TURN)");
});

test("Pi rejects switching a busy write-capable session to read-only mode instead of reusing write tools", async (t) => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "lmcp-pi-ro-busy-"));
  const prevRuntimeDir = process.env.LOCALMCP_RUNTIME_DIR;
  process.env.LOCALMCP_RUNTIME_DIR = path.join(tmp, "runtime");

  const factory = createFakePiProcessFactory({ replyDelayMs: 120 });
  const adapter = createPiAdapter({
    findBin: () => "/usr/bin/pi",
    spawnRpc: factory.spawnRpc,
    checkQuarantine: () => ({ quarantined: false }),
  });
  t.after(async () => {
    await adapter.close();
    if (prevRuntimeDir === undefined) delete process.env.LOCALMCP_RUNTIME_DIR;
    else process.env.LOCALMCP_RUNTIME_DIR = prevRuntimeDir;
    rmSync(tmp, { recursive: true, force: true });
  });

  const store = new AgentStore(path.join(tmp, "store"));
  const t1 = store.createTask({ engine: "pi", targetAgent: "pi", title: "writable-turn" });
  const d1 = await adapter.dispatch({ prompt: "WRITE_TURN", cwd: tmp, mode: "auto", taskId: t1.taskId, store });

  await assert.rejects(
    () =>
      adapter.pushMessage({
        targetId: d1.sessionId,
        message: "read only please",
        cwd: tmp,
        mode: "read-only",
      }),
    /permission mode while a turn is active/i
  );

  const r1 = await waitForTask(store, t1.taskId);
  assert.equal(r1.status, "completed");
});

test("Pi reserves idle sessions during pushMessage async config switching so concurrent dispatch isolates cleanly without TOCTOU overwrite", async (t) => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "lmcp-pi-push-toctou-"));
  const prevRuntimeDir = process.env.LOCALMCP_RUNTIME_DIR;
  process.env.LOCALMCP_RUNTIME_DIR = path.join(tmp, "runtime");

  const factory = createFakePiProcessFactory({ replyDelayMs: 60, setModelDelayMs: 120 });
  const adapter = createPiAdapter({
    findBin: () => "/usr/bin/pi",
    spawnRpc: factory.spawnRpc,
    checkQuarantine: () => ({ quarantined: false }),
  });
  t.after(async () => {
    await adapter.close();
    if (prevRuntimeDir === undefined) delete process.env.LOCALMCP_RUNTIME_DIR;
    else process.env.LOCALMCP_RUNTIME_DIR = prevRuntimeDir;
    rmSync(tmp, { recursive: true, force: true });
  });

  const store = new AgentStore(path.join(tmp, "store"));
  // Seed an idle pooled session on tmp
  const seed = store.createTask({ engine: "pi", targetAgent: "pi", title: "seed" });
  const dSeed = await adapter.dispatch({ prompt: "SEED", cwd: tmp, model: "model-a", taskId: seed.taskId, store });
  await waitForTask(store, seed.taskId);

  // Start pushMessage that must await slow set_model on the idle entry, then immediately launch concurrent dispatch on same cwd
  const tPush = store.createTask({ engine: "pi", targetAgent: "pi", title: "push-idle" });
  const tDisp = store.createTask({ engine: "pi", targetAgent: "pi", title: "disp-concurrent" });

  const pushPromise = adapter.pushMessage({
    targetId: dSeed.sessionId,
    message: "PUSH_AFTER_IDLE",
    cwd: tmp,
    model: "model-b",
    taskId: tPush.taskId,
    store,
  });
  // Yield briefly so pushMessage enters await set_model while holding reservation
  await new Promise((r) => setTimeout(r, 20));
  const dispPromise = adapter.dispatch({
    prompt: "CONCURRENT_DISPATCH",
    cwd: tmp,
    model: "model-a",
    taskId: tDisp.taskId,
    store,
  });

  const [pushRes, dispRes] = await Promise.all([pushPromise, dispPromise]);
  assert.notEqual(pushRes.sessionId, dispRes.sessionId, "Concurrent dispatch during pushMessage set_model must isolate into a separate session");
  assert.equal(factory.getSpawnCount(), 2);

  const [rPush, rDisp] = await Promise.all([waitForTask(store, tPush.taskId), waitForTask(store, tDisp.taskId)]);
  assert.equal(rPush.status, "completed");
  assert.equal(rDisp.status, "completed");
  assert.equal(rPush.result?.summary, "Reply(PUSH_AFTER_IDLE)");
  assert.equal(rDisp.result?.summary, "Reply(CONCURRENT_DISPATCH)");
});

test("Pi pushMessage recovers by respawning when a reserved entry exits while awaiting reservePromise", async (t) => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "lmcp-pi-reserve-exit-"));
  const prevRuntimeDir = process.env.LOCALMCP_RUNTIME_DIR;
  process.env.LOCALMCP_RUNTIME_DIR = path.join(tmp, "runtime");

  // Process #1 exits while handling set_model; Process #2 succeeds normally
  const factory = createFakePiProcessFactory({ replyDelayMs: 60, setModelDelayMs: 60, exitOnSetModelProcIndex: 1 });
  const adapter = createPiAdapter({
    findBin: () => "/usr/bin/pi",
    spawnRpc: factory.spawnRpc,
    checkQuarantine: () => ({ quarantined: false }),
  });
  t.after(async () => {
    await adapter.close();
    if (prevRuntimeDir === undefined) delete process.env.LOCALMCP_RUNTIME_DIR;
    else process.env.LOCALMCP_RUNTIME_DIR = prevRuntimeDir;
    rmSync(tmp, { recursive: true, force: true });
  });

  const store = new AgentStore(path.join(tmp, "store"));
  const t1 = store.createTask({ engine: "pi", targetAgent: "pi", title: "seed-exit" });
  const d1 = await adapter.dispatch({ prompt: "WARMUP", cwd: tmp, model: "model-a", taskId: t1.taskId, store });
  await waitForTask(store, t1.taskId);

  // Trigger a dispatch that reserves entry #1 and causes process #1 to exit during set_model
  const t2 = store.createTask({ engine: "pi", targetAgent: "pi", title: "fail-on-exit" });
  const t3 = store.createTask({ engine: "pi", targetAgent: "pi", title: "push-after-exit" });

  const failingDispatch = adapter
    .dispatch({ prompt: "WILL_EXIT", cwd: tmp, model: "model-b", taskId: t2.taskId, store })
    .catch(() => null);
  await new Promise((r) => setTimeout(r, 15));

  // pushMessage awaits reservePromise, wakes up after proc #1 closes, detects existing.rpc.closed, and respawns cleanly
  const pushRes = await adapter.pushMessage({
    targetId: d1.sessionId,
    message: "RECOVERED_PUSH",
    cwd: tmp,
    model: "model-a",
    taskId: t3.taskId,
    store,
  });
  await failingDispatch;

  assert.equal(pushRes.delivered, true);
  assert.ok(factory.getSpawnCount() >= 2, "Expected pushMessage to spawn a fresh process after closed reserved entry");
  const r3 = await waitForTask(store, t3.taskId);
  assert.equal(r3.status, "completed");
  assert.equal(r3.result?.summary, "Reply(RECOVERED_PUSH)");
});

test("Pi rolls back activeRun, activeRunsByTaskId, and reservation when store.updateTask throws during dispatch", async (t) => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "lmcp-pi-store-throw-"));
  const prevRuntimeDir = process.env.LOCALMCP_RUNTIME_DIR;
  process.env.LOCALMCP_RUNTIME_DIR = path.join(tmp, "runtime");

  const factory = createFakePiProcessFactory({ replyDelayMs: 50 });
  const adapter = createPiAdapter({
    findBin: () => "/usr/bin/pi",
    spawnRpc: factory.spawnRpc,
    checkQuarantine: () => ({ quarantined: false }),
  });
  t.after(async () => {
    await adapter.close();
    if (prevRuntimeDir === undefined) delete process.env.LOCALMCP_RUNTIME_DIR;
    else process.env.LOCALMCP_RUNTIME_DIR = prevRuntimeDir;
    rmSync(tmp, { recursive: true, force: true });
  });

  const store = new AgentStore(path.join(tmp, "store"));
  const t1 = store.createTask({ engine: "pi", targetAgent: "pi", title: "store-err" });
  const flakyStore = Object.create(store);
  let failOnce = true;
  flakyStore.updateTask = (id, patch) => {
    if (failOnce) {
      failOnce = false;
      throw new Error("Simulated SQLite write error");
    }
    return store.updateTask(id, patch);
  };

  await assert.rejects(
    () => adapter.dispatch({ prompt: "FAIL_STORE", cwd: tmp, taskId: t1.taskId, store: flakyStore }),
    /Simulated SQLite write error/
  );

  // Session must be completely unlocked (not stuck busy) and reusable immediately
  assert.equal((await adapter.getSessionStatus("pi-sess-1")).busy, false);

  const t2 = store.createTask({ engine: "pi", targetAgent: "pi", title: "after-rollback" });
  const d2 = await adapter.dispatch({ prompt: "RECOVERED_AFTER_ROLLBACK", cwd: tmp, taskId: t2.taskId, store });
  assert.equal(d2.sessionId, "pi-sess-1", "Rolled-back idle session should be cleanly reusable without spawning a duplicate");
  const r2 = await waitForTask(store, t2.taskId);
  assert.equal(r2.status, "completed");
  assert.equal(r2.result?.summary, "Reply(RECOVERED_AFTER_ROLLBACK)");
});
