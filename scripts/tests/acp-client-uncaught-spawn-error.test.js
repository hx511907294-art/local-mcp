import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { AcpClientError, createAcpClient } from "../../src/agents/acp-client.js";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));

test("AcpClient rejects cleanly on ENOENT without crashing the host process when no 'error' listener is attached", async () => {
  const closeEvents = [];
  const client = createAcpClient({
    command: "definitely-nonexistent-acp-binary-999999",
    args: [],
  });
  client.on("close", (info) => closeEvents.push(info));

  // Without any 'error' listener attached, initialize() / start() must reject cleanly
  // rather than throwing an uncaught EventEmitter 'error' that kills Node.js.
  await assert.rejects(
    () => client.initialize(),
    (err) => {
      assert.ok(err instanceof AcpClientError, `Expected AcpClientError, got ${err}`);
      assert.match(err.message, /ENOENT|process error/i);
      return true;
    }
  );

  assert.equal(client.closed, true, "Failed spawn must mark AcpClient closed");
  assert.equal(client.child, null, "Failed spawn must clear dangling child reference");
  assert.equal(closeEvents.length, 1, "Failed spawn must emit 'close' exactly once for caller cleanup");

  // close() must return immediately instead of stalling for graceMs (600ms)
  const t0 = Date.now();
  await client.close({ graceMs: 600 });
  assert.ok(Date.now() - t0 < 250, "close() on failed spawn must not wait for grace timeout");

  // Subsequent start() must not resurrect a zombie client
  await assert.rejects(() => client.start(), AcpClientError);

  // Subprocess end-to-end verification: zero 'error' listeners + uncaughtException would exit non-zero before fix
  const acpClientUrl = pathToFileURL(path.join(repoRoot, "src", "agents", "acp-client.js")).href;
  const script = `
    import { createAcpClient } from ${JSON.stringify(acpClientUrl)};
    const c = createAcpClient({ command: "definitely-nonexistent-acp-binary-999999", args: [] });
    let caught = false;
    try {
      await c.initialize();
    } catch (err) {
      caught = true;
    }
    if (!caught || !c.closed) process.exit(2);
  `;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: repoRoot,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    encoding: "utf8",
    timeout: 10000,
  });
  assert.equal(run.status, 0, `Subprocess crashed on spawn ENOENT: stderr=${run.stderr}`);
});

test("AcpClient still notifies explicit 'error' listeners and handles runtime child errors safely", async () => {
  // 1. Explicit 'error' listener receives wrapped AcpClientError once + 'close' once on spawn failure
  const errEvents = [];
  const closeEvents = [];
  const missingClient = createAcpClient({
    command: "definitely-nonexistent-acp-binary-888888",
    args: [],
  });
  missingClient.on("error", (err) => errEvents.push(err));
  missingClient.on("close", (info) => closeEvents.push(info));

  await assert.rejects(() => missingClient.start(), AcpClientError);
  assert.equal(errEvents.length, 1);
  assert.ok(errEvents[0] instanceof AcpClientError);
  assert.equal(closeEvents.length, 1);

  // 2. Runtime child 'error' after spawn fails pending requests cleanly without crashing when no 'error' listener is attached
  const runtimeClose = [];
  const liveClient = createAcpClient({
    command: process.execPath,
    args: ["-e", "setTimeout(() => {}, 10000)"],
    env: { ELECTRON_RUN_AS_NODE: "1" },
    requestTimeoutMs: 5000,
  });
  liveClient.on("close", (info) => runtimeClose.push(info));

  await liveClient.start();
  assert.equal(liveClient.closed, false);
  const child = liveClient.child;
  assert.ok(child);

  const pendingReq = liveClient._sendRequest("initialize", { protocolVersion: 1 });
  child.emit("error", new Error("simulated runtime EIO"));

  await assert.rejects(
    () => pendingReq,
    (err) => err instanceof AcpClientError && /simulated runtime EIO/.test(err.message)
  );
  assert.equal(liveClient.closed, true);
  assert.equal(runtimeClose.length, 1);

  try {
    child.kill();
  } catch {}
});
