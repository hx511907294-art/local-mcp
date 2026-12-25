import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createOpenCodeRpcRuntime } from "../../src/agents/providers/opencode-rpc.js";
import { AgentStore } from "../../src/agents/store.js";

function createOpenSseResponse() {
  let controllerRef = null;
  const body = new ReadableStream({
    start(controller) {
      controllerRef = controller;
    },
    cancel() {
      controllerRef = null;
    },
  });
  return {
    response: new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } }),
    close() {
      try { controllerRef?.close(); } catch {}
    },
  };
}

test("OpenCode RPC dispatchPrompt cleans up activeRuns and fails task on fetch network errors so session is never permanently locked", async (t) => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "lmcp-oc-fetch-err-"));
  const prevRuntimeDir = process.env.LOCALMCP_RUNTIME_DIR;
  process.env.LOCALMCP_RUNTIME_DIR = path.join(tmp, "runtime");

  const sseStreams = [];
  let promptCalls = 0;
  const deletedSessions = [];

  const runtime = createOpenCodeRpcRuntime({
    engine: "opencode",
    fetchImpl: async (url, init = {}) => {
      const u = String(url);
      const method = String(init.method || "GET").toUpperCase();
      if (u.includes("/event")) {
        const stream = createOpenSseResponse();
        sseStreams.push(stream);
        return stream.response;
      }
      if (method === "POST" && /\/session(\?|$)/.test(u)) {
        return new Response(JSON.stringify({ id: "ses_created_orphan" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (method === "DELETE" && u.includes("/session/")) {
        deletedSessions.push(u);
        return new Response(null, { status: 204 });
      }
      if (u.includes("/prompt_async")) {
        promptCalls += 1;
        if (promptCalls === 1) {
          throw new Error("ECONNRESET simulated fetch failure");
        }
        if (promptCalls === 2) {
          // Trigger fallback to /message, which will then throw
          return new Response("Not Found", { status: 404 });
        }
        return new Response(null, { status: 404 });
      }
      if (u.includes("/message")) {
        if (promptCalls === 2) {
          throw new Error("ETIMEDOUT fallback message fetch failure");
        }
        return new Response(
          JSON.stringify({
            info: { id: "msg_ok_1", role: "assistant", time: { completed: Date.now() } },
            parts: [{ type: "text", text: "Recovered cleanly!" }],
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      return new Response(JSON.stringify({}), { status: 200, headers: { "content-type": "application/json" } });
    },
  });

  t.after(async () => {
    for (const s of sseStreams) s.close();
    await runtime.close();
    if (prevRuntimeDir === undefined) delete process.env.LOCALMCP_RUNTIME_DIR;
    else process.env.LOCALMCP_RUNTIME_DIR = prevRuntimeDir;
    rmSync(tmp, { recursive: true, force: true });
  });

  const store = new AgentStore(path.join(tmp, "store"));

  // 1. Network error during /prompt_async must mark task failed and leave session idle (not permanently busy)
  const t1 = store.createTask({ engine: "opencode", targetAgent: "opencode", title: "net-err-1" });
  await assert.rejects(
    () =>
      runtime.dispatchPrompt({
        baseUrl: "http://127.0.0.1:4096",
        sessionId: "ses_recover_1",
        prompt: "first attempt",
        cwd: tmp,
        taskId: t1.taskId,
        store,
      }),
    /ECONNRESET simulated fetch failure/
  );
  assert.equal(store.getTask(t1.taskId)?.status, "failed");
  assert.equal((await runtime.getSessionStatus("ses_recover_1")).busy, false);

  // 2. Network error during /message fallback on a newly created session cleans up both activeRuns AND remote orphan session
  const t2 = store.createTask({ engine: "opencode", targetAgent: "opencode", title: "net-err-2" });
  await assert.rejects(
    () =>
      runtime.dispatchPrompt({
        baseUrl: "http://127.0.0.1:4096",
        sessionId: "",
        prompt: "new session fallback error",
        cwd: tmp,
        taskId: t2.taskId,
        store,
      }),
    /ETIMEDOUT fallback message fetch failure/
  );
  assert.equal(store.getTask(t2.taskId)?.status, "failed");
  assert.equal((await runtime.getSessionStatus("ses_created_orphan")).busy, false);
  assert.ok(
    deletedSessions.some((u) => u.includes("ses_created_orphan")),
    "Newly created remote session must be deleted on dispatch fetch error"
  );

  // 3. Subsequent dispatch on ses_recover_1 succeeds cleanly (not hijacked as steer to a zombie run)
  const t3 = store.createTask({ engine: "opencode", targetAgent: "opencode", title: "recover-ok" });
  const res3 = await runtime.dispatchPrompt({
    baseUrl: "http://127.0.0.1:4096",
    sessionId: "ses_recover_1",
    prompt: "second attempt",
    cwd: tmp,
    taskId: t3.taskId,
    store,
  });
  assert.equal(res3.status, "completed");
  assert.equal(store.getTask(t3.taskId)?.result?.summary, "Recovered cleanly!");
});

test("OpenCode RPC dispatchPrompt with deferFailure releases activeRuns on fetch error without prematurely failing task", async (t) => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "lmcp-oc-defer-err-"));
  const prevRuntimeDir = process.env.LOCALMCP_RUNTIME_DIR;
  process.env.LOCALMCP_RUNTIME_DIR = path.join(tmp, "runtime");

  const sseStreams = [];
  const runtime = createOpenCodeRpcRuntime({
    engine: "opencode",
    fetchImpl: async (url) => {
      if (String(url).includes("/event")) {
        const stream = createOpenSseResponse();
        sseStreams.push(stream);
        return stream.response;
      }
      throw new Error("socket hang up");
    },
  });

  t.after(async () => {
    for (const s of sseStreams) s.close();
    await runtime.close();
    if (prevRuntimeDir === undefined) delete process.env.LOCALMCP_RUNTIME_DIR;
    else process.env.LOCALMCP_RUNTIME_DIR = prevRuntimeDir;
    rmSync(tmp, { recursive: true, force: true });
  });

  const store = new AgentStore(path.join(tmp, "store"));
  const task = store.createTask({ engine: "opencode", targetAgent: "opencode", title: "defer-fallback" });
  const initialStatus = store.getTask(task.taskId).status;

  await assert.rejects(
    () =>
      runtime.dispatchPrompt({
        baseUrl: "http://127.0.0.1:4096",
        sessionId: "ses_defer_1",
        prompt: "try rpc before cli fallback",
        cwd: tmp,
        taskId: task.taskId,
        store,
        deferFailure: true,
      }),
    /socket hang up/
  );

  assert.equal(store.getTask(task.taskId).status, initialStatus, "deferFailure must not mark task failed before CLI fallback");
  assert.equal((await runtime.getSessionStatus("ses_defer_1")).busy, false, "activeRuns must still be released on deferFailure error");
});
