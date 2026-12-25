import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  createDesktopIdeAdapter,
  parseDesktopIdeStreamLine,
} from "../../src/agents/providers/desktop-ide.js";
import { AgentStore } from "../../src/agents/store.js";

function createFakeCursorCli(tmpDir, scriptBody) {
  const jsFile = path.join(tmpDir, `fake-cursor-${Math.random().toString(36).slice(2, 8)}.mjs`);
  writeFileSync(jsFile, scriptBody, "utf8");
  if (process.platform === "win32") {
    const cmdFile = path.join(tmpDir, `${path.basename(jsFile, ".mjs")}.cmd`);
    writeFileSync(cmdFile, `@echo off\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${process.execPath}" "${jsFile}" %*\r\n`, "utf8");
    return cmdFile;
  }
  const shFile = path.join(tmpDir, `${path.basename(jsFile, ".mjs")}.sh`);
  writeFileSync(shFile, `#!/bin/sh\nexport ELECTRON_RUN_AS_NODE=1\nexec "${process.execPath}" "${jsFile}" "$@"\n`, "utf8");
  chmodSync(shFile, 0o755);
  return shFile;
}

async function waitForTerminalTask(store, taskId, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const t = store.getTask(taskId);
    if (t && ["completed", "failed", "cancelled"].includes(t.status)) return t;
    await new Promise((r) => setTimeout(r, 30));
  }
  return store.getTask(taskId);
}

test("parseDesktopIdeStreamLine parses stream-json session_id, assistant content, result, errors, and stderr safely", () => {
  const state = { sessionId: "", finalMessage: "", errorMessage: "", abortError: "" };

  parseDesktopIdeStreamLine(JSON.stringify({ type: "system", subtype: "init", session_id: "cur-123" }), state, "stdout");
  assert.equal(state.sessionId, "cur-123");

  parseDesktopIdeStreamLine(
    JSON.stringify({
      type: "assistant",
      message: { role: "assistant", content: [{ type: "text", text: "Step 1 done." }] },
      session_id: "cur-123",
    }),
    state,
    "stdout"
  );
  assert.equal(state.finalMessage, "Step 1 done.");

  parseDesktopIdeStreamLine(
    JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "Final answer!", session_id: "cur-123" }),
    state,
    "stdout"
  );
  assert.equal(state.finalMessage, "Final answer!");
  assert.equal(state.abortError, "");

  // stderr must never pollute finalMessage
  parseDesktopIdeStreamLine("transient warning on stderr", state, "stderr");
  assert.equal(state.finalMessage, "Final answer!");
  assert.equal(state.errorMessage, "transient warning on stderr");

  // result with is_error: true must set abortError without overwriting finalMessage
  const errState = { sessionId: "", finalMessage: "", errorMessage: "", abortError: "" };
  parseDesktopIdeStreamLine(
    JSON.stringify({ type: "result", subtype: "error", is_error: true, result: "Not authenticated" }),
    errState,
    "stdout"
  );
  assert.equal(errState.finalMessage, "");
  assert.equal(errState.errorMessage, "Not authenticated");
  assert.equal(errState.abortError, "Not authenticated");
});

test("Cursor headless CLI dispatch and pushMessage parse stream-json output, persist sessionId, and handle is_error results", async (t) => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "lmcp-cursor-parse-line-"));
  const prevRuntimeDir = process.env.LOCALMCP_RUNTIME_DIR;
  process.env.LOCALMCP_RUNTIME_DIR = path.join(tmp, "runtime");
  t.after(() => {
    if (prevRuntimeDir === undefined) delete process.env.LOCALMCP_RUNTIME_DIR;
    else process.env.LOCALMCP_RUNTIME_DIR = prevRuntimeDir;
    rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  const store = new AgentStore(path.join(tmp, "store"));

  // 1. dispatch() succeeds and captures both final output and sessionId
  const okCli = createFakeCursorCli(
    tmp,
    [
      'const isResume = process.argv.includes("--resume");',
      'const sid = isResume ? "cur-sess-resumed" : "cur-sess-new";',
      'const msg = isResume ? "Follow-up reply from cursor-agent" : "Initial reply from cursor-agent";',
      'console.log(JSON.stringify({ type: "system", subtype: "init", session_id: sid }));',
      'console.log(JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: msg }] }, session_id: sid }));',
      'console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: msg, session_id: sid }));',
    ].join("\n")
  );

  const adapter = createDesktopIdeAdapter({
    engine: "cursor",
    label: "Cursor",
    dataDir: tmp,
    findCli: () => okCli,
    checkQuarantine: () => ({ quarantined: false }),
  });

  const dispatchTask = store.createTask({ engine: "cursor", targetAgent: "cursor", title: "cursor dispatch" });
  await adapter.dispatch({ prompt: "hello", cwd: tmp, taskId: dispatchTask.taskId, store });
  const doneDispatch = await waitForTerminalTask(store, dispatchTask.taskId);
  assert.equal(doneDispatch.status, "completed", `Expected completed, got ${doneDispatch.status}: ${doneDispatch.statusMessage}`);
  assert.equal(doneDispatch.sessionId, "cur-sess-new");
  assert.equal(doneDispatch.result?.summary, "Initial reply from cursor-agent");

  // 2. pushMessage() with --resume also parses stream-json and completes cleanly
  const pushTask = store.createTask({ engine: "cursor", targetAgent: "cursor", title: "cursor push" });
  const pushRes = await adapter.pushMessage({
    targetId: "cur-sess-new",
    message: "follow up",
    cwd: tmp,
    taskId: pushTask.taskId,
    store,
  });
  assert.equal(pushRes.delivered, true);
  const donePush = await waitForTerminalTask(store, pushTask.taskId);
  assert.equal(donePush.status, "completed", `Expected push completed, got ${donePush.status}: ${donePush.statusMessage}`);
  assert.equal(donePush.sessionId, "cur-sess-resumed");
  assert.equal(donePush.result?.summary, "Follow-up reply from cursor-agent");

  // 3. stream-json result with is_error: true (even with exit code 0) marks task failed with error message
  const errCli = createFakeCursorCli(
    tmp,
    'console.log(JSON.stringify({ type: "result", subtype: "error", is_error: true, result: "Cursor login required" }));'
  );
  const errAdapter = createDesktopIdeAdapter({
    engine: "cursor",
    label: "Cursor",
    dataDir: tmp,
    findCli: () => errCli,
    checkQuarantine: () => ({ quarantined: false }),
  });
  const errTask = store.createTask({ engine: "cursor", targetAgent: "cursor", title: "cursor is_error" });
  await errAdapter.dispatch({ prompt: "fail", cwd: tmp, taskId: errTask.taskId, store });
  const doneErr = await waitForTerminalTask(store, errTask.taskId);
  assert.equal(doneErr.status, "failed");
  assert.match(String(doneErr.statusMessage || ""), /Cursor login required/);
});
