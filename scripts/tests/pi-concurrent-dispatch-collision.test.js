import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";

import { createPiAdapter } from "../../src/agents/providers/pi.js";
import { AgentStore } from "../../src/agents/store.js";

function createFakePiProcessFactory({ replyDelayMs = 80, emitAgentStart = true } = {}) {
  let seq = 0;
  const procs = [];

  function spawnRpc() {
    const id = ++seq;
    const child = new EventEmitter();
    child.pid = 20000 + id;
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.receivedCommands = [];
    let closed = false;
    child.kill = () => {
      if (closed) return;
      closed = true;
      setImmediate(() => child.emit("close", 0, null));
    };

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
              child.stdout.write(`${JSON.stringify({ type: "response", id: req.id, success: true, data: { sessionId: `pi-sess-${id}` } })}\n`);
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
        } else if (req.type === "follow_up" || req.type === "steer" || req.type === "set_model" || req.type === "set_thinking_level" || req.type === "abort") {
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
