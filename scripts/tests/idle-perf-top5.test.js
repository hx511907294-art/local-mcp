import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { createAntigravityUsageObserver } from "../../src/ui/sessions/antigravity-usage-observer.js";
import { createUsageObserver } from "../../src/ui/sessions/usage-observer.js";
import { openPrivateBotAuthorityTestSandbox } from "../../src/bots/private-store.js";

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function removeOnlyOwnedSandbox(directory, expected) {
  if (!existsSync(directory)) return;
  assert.equal(path.resolve(directory), path.resolve(expected));
  const folder = lstatSync(directory);
  assert.ok(folder.isDirectory() && !folder.isSymbolicLink());
  const allowed = new Set(["authority.sqlite", "authority.sqlite-wal", "authority.sqlite-shm", "authority.sqlite-journal", ".authority.key"]);
  for (const name of readdirSync(directory)) {
    assert.ok(allowed.has(name), `unexpected sandbox entry: ${name}`);
    const file = path.join(directory, name);
    assert.ok(lstatSync(file).isFile());
    unlinkSync(file);
  }
  rmdirSync(directory);
}

test("createUsageObserver terminates idle worker, preserves snapshot, and lazily respawns", async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "localmcp-usage-idle-"));
  const countFile = path.join(dir, "spawns.txt");
  const workerPath = path.join(dir, "fake-worker.mjs");
  writeFileSync(
    workerPath,
    [
      'import { appendFileSync } from "node:fs";',
      'import { parentPort, workerData } from "node:worker_threads";',
      'appendFileSync(workerData.countFile, "1\\n");',
      'let scans = 0;',
      'parentPort.on("message", () => {',
      '  scans += 1;',
      '  parentPort.postMessage({ available: true, complete: true, totalTokens: 100 * scans });',
      '});',
    ].join("\n")
  );

  const updates = [];
  let resolveFirst;
  const firstUpdate = new Promise((resolve) => { resolveFirst = resolve; });
  let resolveSecond;
  const secondUpdate = new Promise((resolve) => { resolveSecond = resolve; });

  const observer = createUsageObserver({
    workerUrl: pathToFileURL(workerPath),
    workerData: { countFile },
    refreshIntervalMs: 120,
    idleTerminateMs: 50,
    onUpdate: (value) => {
      updates.push(value);
      if (updates.length === 1) resolveFirst(value);
      if (updates.length === 2) resolveSecond(value);
    },
  });
  t.after(async () => {
    await observer.close();
    rmSync(dir, { recursive: true, force: true });
  });

  assert.equal(observer.getSnapshot(), null);
  const first = await firstUpdate;
  assert.equal(first.totalTokens, 100);
  await sleep(140);
  assert.equal(updates.length, 1, "idle worker exit must not emit null update");
  assert.equal(observer.getSnapshot()?.totalTokens, 100, "cached snapshot must remain intact after idle terminate");
  const second = await secondUpdate;
  assert.equal(second.totalTokens, 100, "freshly respawned worker must start a new scan cycle");
  const spawns = readFileSync(countFile, "utf8").trim().split(/\r?\n/).filter(Boolean).length;
  assert.equal(spawns, 2, "worker must be terminated when idle and respawned on next refresh");
});

test("createAntigravityUsageObserver terminates idle worker, preserves snapshot, and lazily respawns", async (t) => {
  const home = mkdtempSync(path.join(os.tmpdir(), "localmcp-agy-idle-"));
  const file = path.join(home, ".gemini", "antigravity", "brain", "session-idle", ".system_generated", "logs", "transcript_full.jsonl");
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify({ type: "PLANNER_RESPONSE", status: "DONE", step_index: 1, input_tokens: 7, output_tokens: 3 })}\n`);

  const updates = [];
  let resolveFirst;
  const firstDone = new Promise((resolve) => { resolveFirst = resolve; });
  let resolveSecond;
  const secondDone = new Promise((resolve) => { resolveSecond = resolve; });

  const observer = createAntigravityUsageObserver({
    homeDir: home,
    env: {},
    refreshIntervalMs: 120,
    idleTerminateMs: 50,
    onUpdate: (value) => {
      updates.push(value);
      if (updates.length === 1) resolveFirst(value);
      if (updates.length === 2) resolveSecond(value);
    },
  });
  t.after(async () => {
    await observer.close();
    rmSync(home, { recursive: true, force: true });
  });

  assert.equal(observer.getSnapshot(), null);
  const first = await firstDone;
  assert.equal(first.totalTokens, 10);
  await sleep(160);
  assert.equal(updates.length, 1, "idle antigravity worker exit must not emit null update");
  writeFileSync(
    file,
    `${JSON.stringify({ type: "PLANNER_RESPONSE", status: "DONE", step_index: 1, input_tokens: 7, output_tokens: 3 })}\n${JSON.stringify({ type: "PLANNER_RESPONSE", status: "DONE", step_index: 2, input_tokens: 5, output_tokens: 5 })}\n`
  );
  assert.equal(observer.getSnapshot()?.totalTokens, 10, "cached snapshot must be returned immediately while respawning");
  const second = await secondDone;
  assert.equal(second.totalTokens, 20);
});

test("private bot authority lazily reopens Windows bridge after idle close", { timeout: 120000, skip: process.platform !== "win32" }, async (t) => {
  const sandboxRoot = mkdtempSync(path.join(os.tmpdir(), "localmcp-bot-idle-"));
  const namespace = randomBytes(16).toString("hex");
  const rootReal = realpathSync(sandboxRoot);
  const directory = path.join(rootReal, `LocalMCP-BotAuthority-Test-${namespace}`);
  let store;
  t.after(() => {
    try {
      store?.close();
    } finally {
      removeOnlyOwnedSandbox(directory, directory);
      rmSync(sandboxRoot, { recursive: true, force: true });
    }
  });

  store = openPrivateBotAuthorityTestSandbox(namespace, { sandboxRoot, idleBridgeTtlMs: 80 });
  const sealed = store.seal("idle-bridge-canary");
  assert.equal(store.unseal(sealed), "idle-bridge-canary");
  await sleep(220);
  store.verify();
  assert.equal(store.unseal(sealed), "idle-bridge-canary");
});

test("unfocused desktop CSS and StageOpticalBackdrop pause idle animation loop", () => {
  const root = path.resolve(import.meta.dirname, "../..");
  const css = readFileSync(path.join(root, "desktop/renderer-src/styles.css"), "utf8");
  assert.match(css, /html\.perf-unfocused \.hg-comet-arc/);
  assert.match(css, /html\.perf-unfocused \.hg-progress-indeterminate::after/);
  const backdrop = readFileSync(path.join(root, "desktop/renderer-src/components/StageOpticalBackdrop.jsx"), "utf8");
  assert.match(backdrop, /const frozenUnfocused = unfocused && !settling && !wavesLive;/);
  assert.match(backdrop, /if \(!paused && !unfocused && !reducedMotion\.matches\)/);
  const perfProfile = readFileSync(path.join(root, "desktop/perf-profile.cjs"), "utf8");
  assert.ok(!perfProfile.includes("perf-top5-touch"), "sanity");
});
