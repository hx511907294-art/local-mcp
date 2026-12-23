import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdtempSync, readFileSync, realpathSync, readdirSync, renameSync, rmSync, rmdirSync, unlinkSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { openPrivateBotAuthority, openPrivateBotAuthorityAsync, openPrivateBotAuthorityTestSandbox } from "../../src/bots/private-store.js";
import { createExternalBotAuthority } from "../../src/bots/external-authority.js";
import { createPrivateExternalBotAdapter } from "../../src/bots/private-external-adapter.js";
import { createExternalBotHttpHandler } from "../../src/bots/external-router.js";
import http from "node:http";

function sandboxPath(sandboxRoot, namespace) {
  const root = realpathSync(sandboxRoot);
  const name = process.platform === "win32" || process.platform === "darwin"
    ? `LocalMCP-BotAuthority-Test-${namespace}`
    : `.localmcp-bot-authority-test-${namespace}`;
  return path.join(root, name);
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

test("private authority rejects an alternate home, invalid test namespace, and real-profile test sandboxes", () => {
  const ns = randomBytes(16).toString("hex");
  const realHome = os.userInfo().homedir;
  assert.throws(() => openPrivateBotAuthority({ homeDir: os.tmpdir() }), { code: "BOT_PRIVATE_AUTHORITY_UNAVAILABLE" });
  assert.throws(() => openPrivateBotAuthorityTestSandbox("../escape", { sandboxRoot: os.tmpdir() }), { code: "BOT_PRIVATE_AUTHORITY_UNAVAILABLE" });
  assert.throws(() => openPrivateBotAuthorityTestSandbox(ns), { code: "BOT_PRIVATE_AUTHORITY_UNAVAILABLE" });
  assert.throws(() => openPrivateBotAuthorityTestSandbox(ns, { sandboxRoot: realHome }), { code: "BOT_PRIVATE_AUTHORITY_UNAVAILABLE" });
  const realAppDataLocal = path.join(realHome, "AppData", "Local");
  if (existsSync(realAppDataLocal)) {
    assert.throws(() => openPrivateBotAuthorityTestSandbox(ns, { sandboxRoot: realAppDataLocal }), { code: "BOT_PRIVATE_AUTHORITY_UNAVAILABLE" });
  }
  const realLocalMcp = path.join(realHome, ".local-mcp");
  if (existsSync(realLocalMcp)) {
    assert.throws(() => openPrivateBotAuthorityTestSandbox(ns, { sandboxRoot: realLocalMcp }), { code: "BOT_PRIVATE_AUTHORITY_UNAVAILABLE" });
  }
});

test("private external binding seals canaries and persists only authenticated event outbox", { timeout: 180000 }, (t) => {
  const sandboxRoot = mkdtempSync(path.join(os.tmpdir(), "localmcp-bot-auth-"));
  const namespace = randomBytes(16).toString("hex");
  const directory = sandboxPath(sandboxRoot, namespace);
  assert.equal(existsSync(directory), false);
  let store;
  t.after(() => { try { store?.close(); } finally { removeOnlyOwnedSandbox(directory, directory); rmSync(sandboxRoot, { recursive: true, force: true }); } });
  try { store = openPrivateBotAuthorityTestSandbox(namespace, { sandboxRoot }); } catch (error) {
    if (process.platform === "linux" && process.env.LOCALMCP_REQUIRE_PRIVATE_AUTHORITY !== "1" && error.code === "BOT_PRIVATE_AUTHORITY_UNAVAILABLE") { t.skip("Linux private authority refused an unverifiable filesystem or ACL"); return; }
    throw error;
  }
  const authority = createExternalBotAuthority(store);
  const urlCanary = `url-${randomBytes(18).toString("hex")}`;
  const secretCanary = `secret-${randomBytes(24).toString("hex")}`;
  authority.createIdentity({ botId: "bot", name: "Bot", ownerId: "owner", homeDeviceId: "device", type: "external_bot" });
  const issued = authority.issueEnrollment("bot", { actor: "owner" });
  const bound = authority.bindEnrollment({ botId: "bot", token: issued.token, agentId: "11111111-1111-4111-8111-111111111111", webhookUrl: `https://bot.example/${urlCanary}`, signingSecret: secretCanary });
  const challenge = authority.startChallenge("bot");
  assert.equal(authority.completeChallenge("bot", challenge.challenge, challenge.deliveryId), true);
  authority.setMember({ botId: "bot", roomId: "room", memberId: "member", enabled: true });
  const taskCanary = `task-${randomBytes(24).toString("hex")}`;
  const signal = authority.setWakeSettings("bot", [{ type: "webhook", url: `https://bot.example/${urlCanary}`, bearer: secretCanary }, { type: "signal_poll" }]).signal;
  authority.queueInbox({ botId: "bot", roomId: "room", memberId: "member", deliveryId: "private-delivery", content: taskCanary });
  assert.equal(authority.recordEvent({ botId: "bot", credential: bound.callbackToken, eventId: "event", roomId: "room", kind: "message", content: "hello" }).deduplicated, false);
  assert.equal(authority.pendingEvents().length, 1);
  store.verify();
  assert.equal(existsSync(`${store.filePath}-wal`), true);
  for (const name of readdirSync(directory)) {
    const bytes = readFileSync(path.join(directory, name));
    for (const canary of [urlCanary, secretCanary, issued.token, bound.callbackToken, signal, taskCanary]) assert.equal(bytes.includes(Buffer.from(canary)), false, `plaintext leaked into ${name}`);
  }
});

test("isolated HTTP callbacks use real private authority without storing credential canaries", { timeout: 180000 }, async (t) => {
  const sandboxRoot = mkdtempSync(path.join(os.tmpdir(), "localmcp-bot-http-"));
  const namespace = randomBytes(16).toString("hex");
  const directory = sandboxPath(sandboxRoot, namespace);
  let store;
  let server;
  let adapter;
  t.after(async () => {
    adapter?.close();
    if (server) { server.closeAllConnections?.(); await new Promise((resolve) => server.close(resolve)); }
    try { store?.close(); } finally { removeOnlyOwnedSandbox(directory, directory); rmSync(sandboxRoot, { recursive: true, force: true }); }
  });
  try { store = openPrivateBotAuthorityTestSandbox(namespace, { sandboxRoot }); } catch (error) {
    if (process.platform === "linux" && process.env.LOCALMCP_REQUIRE_PRIVATE_AUTHORITY !== "1" && error.code === "BOT_PRIVATE_AUTHORITY_UNAVAILABLE") { t.skip("Linux private authority refused an unverifiable filesystem or ACL"); return; }
    throw error;
  }
  const authority = createExternalBotAuthority(store);
  adapter = createPrivateExternalBotAdapter({ enableLegacy: true, authority, config: { state: { publicMcpUrl: "https://localmcp.example/mcp" } }, getOwnerId: () => "owner", getDeviceId: () => "device", projectMessage: async (input) => input,
    post: async ({ payload }) => ({ ok: true, json: { type: "pong", deliveryId: payload.deliveryId, challenge: payload.challenge } }) });
  const facade = { ...adapter, isAuthorityReady: () => true };
  const routes = createExternalBotHttpHandler({ adapter: facade,
    readJsonBody: async (req, limit) => { let body = ""; for await (const chunk of req) { body += chunk; if (Buffer.byteLength(body) > limit) throw new Error("Too large"); } return JSON.parse(body); },
    sendJson: (res, code, body) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(body)); } });
  server = http.createServer((req, res) => { void (async () => {
    const url = new URL(req.url, "http://localhost");
    if (await routes.handleExternal(req, res, url)) return;
    if (await routes.handleOwner(req, res, url, req.headers["x-test-owner"] === "yes")) return;
    res.writeHead(404).end();
  })().catch(() => res.writeHead(500).end()); });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (url, body, headers = {}) => fetch(base + url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  const issued = await (await post("/api/ui/bots/external/enrollments", { name: "HTTP Bot", requestId: "private-http" }, { "x-test-owner": "yes" })).json();
  const urlCanary = `url-${randomBytes(18).toString("hex")}`;
  const secretCanary = `secret-${randomBytes(24).toString("hex")}`;
  const enrolledResponse = await post("/api/external-bots/enroll", { botId: issued.bot.botId, enrollToken: issued.enrollToken, agentId: "55555555-5555-4555-8555-555555555555", webhookUrl: `https://bot.example/${urlCanary}`, signingSecret: secretCanary });
  assert.equal(enrolledResponse.status, 200);
  const enrolled = await enrolledResponse.json();
  assert.equal(enrolled.bot.status, "active");
  authority.setMember({ botId: issued.bot.botId, roomId: "room", memberId: "member", enabled: true });
  const eventUrl = `/api/external-bots/${issued.bot.botId}/events`;
  const event = { roomId: "room", eventId: "event", eventType: "message", content: "hello" };
  assert.equal((await post(eventUrl, event, { authorization: `Bearer ${"x".repeat(43)}` })).status, 403);
  const delivered = await post(eventUrl, event, { authorization: `Bearer ${enrolled.callbackToken}` });
  assert.equal(delivered.status, 200);
  assert.equal((await delivered.json()).ok, true);
  assert.equal((await (await post(eventUrl, event, { authorization: `Bearer ${enrolled.callbackToken}` })).json()).deduplicated, true);
  store.verify();
  for (const name of readdirSync(directory)) {
    const bytes = readFileSync(path.join(directory, name));
    for (const value of [issued.enrollToken, enrolled.callbackToken, urlCanary, secretCanary]) assert.equal(bytes.includes(Buffer.from(value)), false, `plaintext leaked into ${name}`);
  }
});

test("private authority encrypts secrets, isolates credentials, and detects permission changes", (t) => {
  const sandboxRoot = mkdtempSync(path.join(os.tmpdir(), "localmcp-bot-sec-"));
  const namespace = randomBytes(16).toString("hex");
  const directory = sandboxPath(sandboxRoot, namespace);
  assert.equal(existsSync(directory), false);
  let authority;
  t.after(() => {
    try { authority?.close(); } finally { removeOnlyOwnedSandbox(directory, directory); rmSync(sandboxRoot, { recursive: true, force: true }); }
  });
  try { authority = openPrivateBotAuthorityTestSandbox(namespace, { sandboxRoot }); } catch (error) {
    if (process.platform === "linux" && process.env.LOCALMCP_REQUIRE_PRIVATE_AUTHORITY !== "1" && error.code === "BOT_PRIVATE_AUTHORITY_UNAVAILABLE") {
      t.skip("Linux private authority refused an unverifiable filesystem, ACL, or missing getfacl");
      return;
    }
    throw error;
  }
  assert.equal(path.dirname(authority.filePath), directory);
  const canary = `LOCALMCP_PRIVATE_CANARY_${randomBytes(24).toString("hex")}`;
  const sealed = authority.seal(canary);
  assert.notEqual(sealed, canary);
  assert.equal(authority.unseal(sealed), canary);
  authority.db.exec("CREATE TABLE secure_values (value TEXT NOT NULL)");
  authority.db.prepare("INSERT INTO secure_values VALUES (?)").run(sealed);
  authority.verify();
  const wal = `${authority.filePath}-wal`;
  assert.equal(existsSync(wal), true, "WAL must be exercised by the test");
  for (const name of readdirSync(directory)) {
    assert.equal(readFileSync(path.join(directory, name)).includes(Buffer.from(canary)), false, `plaintext leaked into ${name}`);
  }
  if (process.platform === "win32") {
    const systemRoot = process.env.SystemRoot || process.env.SYSTEMROOT || "C:\\Windows";
    const fileAcl = spawnSync(path.join(systemRoot, "System32", "icacls.exe"), [wal, "/grant", "*S-1-1-0:R"], { encoding: "utf8", windowsHide: true });
    assert.equal(fileAcl.status, 0, "could not construct a test WAL ACL");
    assert.throws(() => authority.verify(), { code: "BOT_PRIVATE_AUTHORITY_UNAVAILABLE" });
    const restore = spawnSync(path.join(systemRoot, "System32", "icacls.exe"), [wal, "/remove:g", "*S-1-1-0"], { encoding: "utf8", windowsHide: true });
    assert.equal(restore.status, 0, "could not restore the test WAL ACL");
    authority.verify();
    const result = spawnSync(path.join(systemRoot, "System32", "icacls.exe"), [directory, "/grant", "*S-1-1-0:(OI)(CI)F"], { encoding: "utf8", windowsHide: true });
    assert.equal(result.status, 0, "could not construct a test ACL");
    assert.throws(() => authority.verify(), { code: "BOT_PRIVATE_AUTHORITY_UNAVAILABLE" });
  } else {
    chmodSync(wal, 0o644);
    assert.throws(() => authority.verify(), { code: "BOT_PRIVATE_AUTHORITY_UNAVAILABLE" });
    chmodSync(wal, 0o600);
    authority.verify();
    chmodSync(directory, 0o777);
    assert.throws(() => authority.verify(), { code: "BOT_PRIVATE_AUTHORITY_UNAVAILABLE" });
    chmodSync(directory, 0o700);
    const original = authority.filePath;
    const moved = `${original}.moved`;
    renameSync(original, moved);
    try { assert.throws(() => authority.verify(), { code: "BOT_PRIVATE_AUTHORITY_UNAVAILABLE" }); }
    finally { renameSync(moved, original); }
  }
});

test("openPrivateBotAuthorityAsync enforces the same path boundary without freezing the event loop", async () => {
  let ticks = 0;
  const timer = setInterval(() => { ticks += 1; }, 10);
  try {
    await assert.rejects(() => openPrivateBotAuthorityAsync({ homeDir: os.tmpdir() }), {
      code: "BOT_PRIVATE_AUTHORITY_UNAVAILABLE",
    });
  } finally {
    clearInterval(timer);
  }
  if (process.platform === "win32") {
    assert.ok(ticks > 0, "Expected event loop timers to keep firing while Windows bridge initializes");
  }
});

test("openPrivateBotAuthorityAsync logs waitReady diagnostics and retries once only on timeout", (t) => {
  if (process.platform !== "win32") {
    t.skip("Windows bridge waitReady retry only applies on win32");
    return;
  }
  const moduleUrl = new URL("../../src/bots/private-store.js", import.meta.url).href;
  const runScenario = (actions) => {
    const script = [
      `import { registerHooks } from "node:module";`,
      `import os from "node:os";`,
      `const actions = ${JSON.stringify(actions)};`,
      `const delays = [];`,
      `const workers = [];`,
      `const origSetTimeout = globalThis.setTimeout;`,
      `globalThis.setTimeout = (fn, ms, ...args) => {`,
      `  if (ms >= 1000) { delays.push(ms); return origSetTimeout(fn, 15, ...args); }`,
      `  return origSetTimeout(fn, ms, ...args);`,
      `};`,
      `globalThis.__winPsTest = { actions, workers, origSetTimeout };`,
      `const fakeSource = [`,
      `  'import { EventEmitter } from "node:events";',`,
      `  'export class Worker extends EventEmitter {',`,
      `  '  constructor(_url, opts) {',`,
      `  '    super();',`,
      `  '    this.terminated = false;',`,
      `  '    this.idx = globalThis.__winPsTest.workers.length;',`,
      `  '    globalThis.__winPsTest.workers.push(this);',`,
      `  '    const ctrl = new Int32Array(opts.workerData.sab, 0, 8);',`,
      `  '    Atomics.store(ctrl, 2, 2);',`,
      `  '    const action = globalThis.__winPsTest.actions[this.idx] || "timeout";',`,
      `  '    const later = (fn) => globalThis.__winPsTest.origSetTimeout(fn, 2);',`,
      `  '    if (action === "ready") later(() => { Atomics.store(ctrl, 2, 9); this.emit("message", { type: "ready" }); });',`,
      `  '    else if (action === "ready-failed") later(() => { Atomics.store(ctrl, 3, 7); this.emit("message", { type: "ready-failed" }); });',`,
      `  '    else if (action === "worker-error") later(() => this.emit("error", new Error("boom")));',`,
      `  '    else if (action === "worker-exit") later(() => this.emit("exit", 1));',`,
      `  '    else if (action === "ready-then-exit") later(() => { Atomics.store(ctrl, 2, 9); this.emit("message", { type: "ready" }); this.emit("exit", 1); });',`,
      `  '  }',`,
      `  '  unref() {}',`,
      `  '  postMessage() {}',`,
      `  '  terminate() { this.terminated = true; return Promise.resolve(0); }',`,
      `  '}',`,
      `].join("\\n");`,
      `const fakeUrl = "data:text/javascript;base64," + Buffer.from(fakeSource, "utf8").toString("base64");`,
      `registerHooks({`,
      `  resolve(specifier, context, nextResolve) {`,
      `    if (specifier === "node:worker_threads") return { url: fakeUrl, shortCircuit: true };`,
      `    return nextResolve(specifier, context);`,
      `  },`,
      `});`,
      `const { openPrivateBotAuthorityAsync } = await import(${JSON.stringify(moduleUrl)});`,
      `const keepAlive = globalThis.setInterval(() => {}, 50);`,
      `let code = "";`,
      `try { await openPrivateBotAuthorityAsync({ homeDir: os.tmpdir() }); } catch (err) { code = err?.code || ""; } finally { clearInterval(keepAlive); }`,
      `console.log(JSON.stringify({ code, delays, workerCount: workers.length, allTerminated: workers.every((w) => w.terminated) }));`,
    ].join("\n");
    const res = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      env: { ...process.env, LOCALMCP_TEST_BOT_NAMESPACE: "0".repeat(32) },
      encoding: "utf8",
      timeout: 15000,
      windowsHide: true,
    });
    assert.equal(res.status, 0, `scenario ${JSON.stringify(actions)} crashed: ${res.stderr}`);
    const diagLines = res.stderr.split(/\r?\n/).filter((l) => l.startsWith("[win-ps-bridge]"));
    return { summary: JSON.parse(res.stdout.trim()), diagLines };
  };

  const retryOk = runScenario(["timeout", "ready"]);
  assert.equal(retryOk.summary.code, "BOT_PRIVATE_AUTHORITY_UNAVAILABLE");
  assert.deepEqual(retryOk.summary.delays, [30000, 45000]);
  assert.equal(retryOk.summary.workerCount, 2);
  assert.equal(retryOk.summary.allTerminated, true);
  assert.deepEqual(retryOk.diagLines, [
    "[win-ps-bridge] op=waitReady wait=timed-out status=timed-out stage=2 exit=0",
  ]);

  const doubleTimeout = runScenario(["timeout", "timeout"]);
  assert.equal(doubleTimeout.summary.code, "BOT_PRIVATE_AUTHORITY_UNAVAILABLE");
  assert.deepEqual(doubleTimeout.summary.delays, [30000, 45000]);
  assert.equal(doubleTimeout.summary.workerCount, 2);
  assert.equal(doubleTimeout.summary.allTerminated, true);
  assert.equal(doubleTimeout.diagLines.length, 2);

  for (const [action, expectedStatus, expectedExit, expectedTerminated] of [
    ["ready-failed", "ready-failed", "7", true],
    ["worker-error", "worker-error", "0", false],
    ["worker-exit", "worker-exit", "0", false],
  ]) {
    const failed = runScenario([action]);
    assert.equal(failed.summary.code, "BOT_PRIVATE_AUTHORITY_UNAVAILABLE");
    assert.deepEqual(failed.summary.delays, [30000]);
    assert.equal(failed.summary.workerCount, 1);
    assert.equal(failed.summary.allTerminated, expectedTerminated);
    assert.deepEqual(failed.diagLines, [
      `[win-ps-bridge] op=waitReady wait=failed status=${expectedStatus} stage=2 exit=${expectedExit}`,
    ]);
  }

  const readyThenExit = runScenario(["ready-then-exit"]);
  assert.equal(readyThenExit.summary.code, "BOT_PRIVATE_AUTHORITY_UNAVAILABLE");
  assert.equal(readyThenExit.summary.workerCount, 1);
  assert.equal(readyThenExit.summary.allTerminated, false);
});
