import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import zlib from "node:zlib";

import * as sessionsEntry from "../../src/ui/sessions.js";
import {
  ACTIVE_MTIME_WINDOW_MS,
  clearSummaryCache,
  cleanToolOutput,
  extractContentText,
  foldTimelineItems,
  normalizeToolStep,
  readByteSlice,
  readJsonLinesWindow,
  sliceTurnsPageInMemory,
  streamBufferLines,
  streamJsonLines,
  stripInjectedXml,
  summarizeTitle,
  withSummaryCache,
} from "../../src/ui/sessions/io-cache.js";
import { loadAntigravitySessionDetail, scanAntigravitySessions } from "../../src/ui/sessions/antigravity.js";
import { loadCodexSessionDetail, scanCodexSessions } from "../../src/ui/sessions/codex.js";
import { loadClaudeSessionDetail, scanClaudeSessions } from "../../src/ui/sessions/claude.js";
import { loadOpenCodeSessionDetail, scanOpenCodeSessions } from "../../src/ui/sessions/opencode.js";
import { loadGeminiSessionDetail, scanGeminiSessions } from "../../src/ui/sessions/gemini.js";
import { scanWorkBuddySessions } from "../../src/ui/sessions/workbuddy.js";
import { loadZCodeSessionDetail, scanZCodeSessions } from "../../src/ui/sessions/zcode.js";
import { loadDshSessionDetail, scanDshSessions } from "../../src/ui/sessions/dsh.js";
import { parseAntigravityEntries } from "../../src/ui/sessions/antigravity.js";
import { resolveSessionTaskCalibration } from "../../src/ui/sessions/controller-helpers.js";

async function makeTempDir(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "lmcp-sess-test-"));
  t.after(async () => {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  });
  return dir;
}

test("sessions.js export completeness contract", () => {
  const expectedExports = [
    "foldTimelineItems",
    "scanAntigravitySessions",
    "scanCodexSessions",
    "scanClaudeSessions",
    "scanDshSessions",
    "scanOpenCodeSessions",
    "scanWorkBuddySessions",
    "scanGeminiSessions",
    "scanZCodeSessions",
    "scanSessionIdsByEngine",
    "createSessionController",
  ];
  for (const name of expectedExports) {
    assert.equal(typeof sessionsEntry[name], "function", `sessions.js must export function ${name}`);
  }
});

test("io-cache handles byte slicing, line streaming, windowed JSONL, XML stripping, title summarizing, and cache lifecycle", async (t) => {
  const dir = await makeTempDir(t);
  clearSummaryCache();

  // 1. readByteSlice + streamJsonLines + readJsonLinesWindow
  const jsonlPath = path.join(dir, "sample.jsonl");
  const lines = [];
  for (let i = 0; i < 40; i += 1) {
    lines.push(JSON.stringify({ idx: i, text: `line-${String(i).padStart(2, "0")}-${"x".repeat(40)}` }));
  }
  await writeFile(jsonlPath, lines.join("\r\n") + "\r\n", "utf8");

  const headSlice = readByteSlice(jsonlPath, 0, 32);
  assert.equal(headSlice.truncatedHead, false);
  assert.ok(headSlice.text.length === 32);
  const tailSlice = readByteSlice(jsonlPath, -48, 48);
  assert.equal(tailSlice.truncatedHead, true);
  assert.equal(readByteSlice(path.join(dir, "missing.jsonl"), 0, 10).size, 0);

  const streamed = [];
  streamJsonLines(jsonlPath, (l) => streamed.push(JSON.parse(l).idx), { chunkSize: 37, maxLineBytes: 512 });
  assert.equal(streamed.length, 40);
  assert.equal(streamed[0], 0);
  assert.equal(streamed[39], 39);

  // Oversized line is skipped cleanly
  const bigPath = path.join(dir, "big.jsonl");
  await writeFile(bigPath, `${JSON.stringify({ ok: 1 })}\n${"a".repeat(300)}\n${JSON.stringify({ ok: 2 })}\n`, "utf8");
  const filtered = [];
  streamJsonLines(bigPath, (l) => filtered.push(l), { chunkSize: 32, maxLineBytes: 100 });
  assert.equal(filtered.length, 2);

  const bufLines = [];
  streamBufferLines(Buffer.from("one\r\ntwo\n" + "z".repeat(200) + "\nthree", "utf8"), (l) => bufLines.push(l), { maxLineBytes: 50 });
  assert.deepEqual(bufLines, ["one", "two", "three"]);

  const smallWin = readJsonLinesWindow(jsonlPath, { headBytes: 10000, tailBytes: 10000 });
  assert.equal(smallWin.headLines.length, 40);
  assert.equal(smallWin.tailLines.length, 40);

  const splitWin = readJsonLinesWindow(jsonlPath, { headBytes: 150, tailBytes: 150 });
  assert.ok(splitWin.headLines.length >= 1 && splitWin.headLines.length < 40);
  assert.ok(splitWin.tailLines.length >= 1 && splitWin.tailLines.length < 40);

  // 2. stripInjectedXml, summarizeTitle, extractContentText, foldTimelineItems, normalizeToolStep, cleanToolOutput
  const rawXml = `<system-reminder>hidden</system-reminder><USER_REQUEST>## Fix   auth\nbug</USER_REQUEST>`;
  assert.equal(stripInjectedXml(rawXml), "## Fix   auth\nbug");
  assert.equal(summarizeTitle("[Task 123] ## Build   long " + "x".repeat(80)), "Build long " + "x".repeat(43) + "...");
  assert.equal(summarizeTitle("<system-reminder>only</system-reminder>", "Fallback"), "Fallback");

  assert.equal(extractContentText("plain"), "plain");
  assert.equal(
    extractContentText(["a", { type: "input_text", text: "b" }, { type: "output_text", text: "c" }, { type: "image" }]),
    "a\nb\nc"
  );
  assert.equal(extractContentText(null), "");

  assert.equal(typeof cleanToolOutput("hello"), "string");
  const step = normalizeToolStep({ id: "s1", name: "read_file", arguments: { Path: "/tmp/a.js" } }, "/tmp");
  assert.equal(step.id, "s1");

  const folded = foldTimelineItems([
    { kind: "user", text: "Hi" },
    { kind: "thinking", text: "hmm" },
    { kind: "assistant", text: "Answer" },
  ]);
  assert.ok(Array.isArray(folded) && folded.length >= 2);

  // 3. withSummaryCache hit / mtime invalidation / needFull bypass / running->ready aging
  let computeCount = 0;
  const oldMtime = Date.now() - ACTIVE_MTIME_WINDOW_MS - 5000;
  const first = withSummaryCache("k1", oldMtime, false, () => {
    computeCount += 1;
    return { id: "s1", status: "running" };
  });
  assert.equal(first.status, "running");
  const second = withSummaryCache("k1", oldMtime, false, () => {
    computeCount += 1;
    return { id: "s1", status: "running" };
  });
  assert.equal(computeCount, 1);
  assert.equal(second.status, "ready");

  const third = withSummaryCache("k1", oldMtime + 10, false, () => {
    computeCount += 1;
    return { id: "s1", status: "ready" };
  });
  assert.equal(computeCount, 2);
  assert.equal(third.status, "ready");

  const fullRes = withSummaryCache("k1", oldMtime + 10, true, () => {
    computeCount += 1;
    return { id: "s1", status: "ready", timeline: [1] };
  });
  assert.equal(computeCount, 3);
  assert.deepEqual(fullRes.timeline, [1]);

  // 4. sliceTurnsPageInMemory
  const turns = Array.from({ length: 10 }, (_, idx) => ({ id: `t-${idx + 1}`, seq: idx + 1 }));
  const page1 = sliceTurnsPageInMemory(turns, { limit: 4 });
  assert.equal(page1.timeline.length, 4);
  assert.equal(page1.oldestSeq, 7);
  assert.equal(page1.newestSeq, 10);
  assert.equal(page1.hasOlder, true);
  assert.equal(page1.olderCount, 6);

  const page2 = sliceTurnsPageInMemory(turns, { before: 7, limit: 4 });
  assert.equal(page2.oldestSeq, 3);
  assert.equal(page2.newestSeq, 6);
  assert.equal(page2.olderCount, 2);
});

test("engine session scanners and detail loaders parse synthetic fixtures end-to-end", async (t) => {
  clearSummaryCache();
  const home = await makeTempDir(t);
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite");

  // 1. Antigravity
  const agId = "9dc3b77d-89c9-432b-8cf0-14ae58a7c1bb";
  const agLogs = path.join(home, ".gemini", "antigravity", "brain", agId, ".system_generated", "logs");
  await mkdir(agLogs, { recursive: true });
  await writeFile(
    path.join(agLogs, "transcript.jsonl"),
    [
      JSON.stringify({ source: "USER", content: "Fix login", created_at: "2026-12-11T01:00:00Z" }),
      JSON.stringify({
        type: "PLANNER_RESPONSE",
        thought: "Checking files",
        content: "Reading auth",
        tool_calls: [{ id: "tc1", name: "read_file", args: { Path: "auth.js" } }],
        created_at: "2026-12-11T01:00:01Z",
      }),
      JSON.stringify({ type: "TOOL_RESPONSE", tool_call_id: "tc1", content: "ok" }),
      JSON.stringify({ type: "PLANNER_RESPONSE", status: "DONE", content: "Fixed!", tool_calls: [] }),
    ].join("\n") + "\n",
    "utf8"
  );
  const agList = scanAntigravitySessions(home);
  assert.equal(agList.length, 1);
  assert.equal(agList[0].title, "Fix login");
  const agDetail = loadAntigravitySessionDetail(home, agId);
  assert.ok(Array.isArray(agDetail.timeline) && agDetail.timeline.length >= 2);
  assert.equal(sessionsEntry.scanSessionIdsByEngine("antigravity", home).length, 1);

  // 2. Codex
  const codexSid = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
  const codexDir = path.join(home, ".codex", "sessions", "2026", "12", "11");
  await mkdir(codexDir, { recursive: true });
  await writeFile(
    path.join(codexDir, `rollout-2026-12-11-${codexSid}.jsonl`),
    [
      JSON.stringify({ type: "session_meta", payload: { id: codexSid, cwd: path.join(home, "repoA") } }),
      JSON.stringify({ type: "turn_context", payload: { model: "gpt-5-codex" } }),
      JSON.stringify({ type: "event_msg", payload: { type: "user_message", message: "Optimize query" } }),
      JSON.stringify({ type: "response_item", payload: { type: "function_call", call_id: "c1", name: "read_file", arguments: '{"path":"db.js"}' } }),
      JSON.stringify({ type: "response_item", payload: { type: "function_call_output", call_id: "c1", output: "contents" } }),
      JSON.stringify({ type: "event_msg", payload: { type: "task_complete", last_agent_message: "Done optimizing" } }),
    ].join("\n") + "\n",
    "utf8"
  );
  const codexList = scanCodexSessions(home);
  assert.equal(codexList.length, 1);
  assert.equal(codexList[0].title, "Optimize query");
  const codexDetail = loadCodexSessionDetail(home, codexSid, codexList[0]);
  assert.ok(Array.isArray(codexDetail.timeline) && codexDetail.timeline.length >= 1);
  assert.equal(sessionsEntry.scanSessionIdsByEngine("codex", home).length, 1);

  // 3. Claude
  const claudeDir = path.join(home, ".claude", "projects", "projA");
  await mkdir(claudeDir, { recursive: true });
  await writeFile(
    path.join(claudeDir, "cl-sess-1.jsonl"),
    [
      JSON.stringify({ type: "custom-title", customTitle: "Claude Refactor", cwd: path.join(home, "repoA") }),
      JSON.stringify({ type: "user", message: { content: "Start" } }),
      JSON.stringify({
        type: "assistant",
        message: {
          model: "claude-sonnet",
          usage: { input_tokens: 100, output_tokens: 20 },
          content: [{ type: "tool_use", id: "tu1", name: "Bash", input: { command: "ls" } }, { type: "text", text: "All good" }],
        },
      }),
      JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "tu1", content: "file.js" }] } }),
    ].join("\n") + "\n",
    "utf8"
  );
  const claudeList = scanClaudeSessions(home);
  assert.equal(claudeList.length, 1);
  assert.equal(claudeList[0].title, "Claude Refactor");
  const claudeDetail = loadClaudeSessionDetail(home, "cl-sess-1", claudeList[0]);
  assert.ok(claudeDetail.timeline.length >= 2);
  assert.equal(sessionsEntry.scanSessionIdsByEngine("claude", home).length, 1);

  // 4. OpenCode
  const ocRoot = path.join(home, ".local", "share", "opencode", "storage");
  await mkdir(path.join(ocRoot, "session", "proj1"), { recursive: true });
  await mkdir(path.join(ocRoot, "message", "oc-1"), { recursive: true });
  await mkdir(path.join(ocRoot, "part", "msg-1"), { recursive: true });
  await writeFile(
    path.join(ocRoot, "session", "proj1", "oc-1.json"),
    JSON.stringify({ id: "oc-1", title: "OpenCode Task", directory: path.join(home, "repoA"), time: { updated: Date.now() } }),
    "utf8"
  );
  await writeFile(path.join(ocRoot, "message", "oc-1", "msg-1.json"), JSON.stringify({ id: "msg-1", role: "user", time: { created: Date.now() } }), "utf8");
  await writeFile(path.join(ocRoot, "part", "msg-1", "p1.json"), JSON.stringify({ id: "p1", type: "text", text: "Hello OpenCode" }), "utf8");
  const ocList = scanOpenCodeSessions(home);
  assert.equal(ocList.length, 1);
  const ocDetail = loadOpenCodeSessionDetail(home, "oc-1", ocList[0]);
  assert.equal(ocDetail.timeline.length, 1);
  assert.equal(sessionsEntry.scanSessionIdsByEngine("opencode", home).length, 1);

  // 5. Gemini
  const gemChats = path.join(home, ".gemini", "tmp", "hash1", "chats");
  await mkdir(gemChats, { recursive: true });
  await writeFile(path.join(home, ".gemini", "tmp", "hash1", ".project_root"), path.join(home, "repoA"), "utf8");
  await writeFile(
    path.join(gemChats, "gem-1.json"),
    JSON.stringify({ sessionId: "gem-1", messages: [{ role: "user", content: "Explain bug" }, { role: "model", content: "Fixed" }] }),
    "utf8"
  );
  const gemList = scanGeminiSessions(home);
  assert.equal(gemList.length, 1);
  const gemDetail = loadGeminiSessionDetail(home, "gem-1", gemList[0]);
  assert.equal(gemDetail.timeline.length, 2);
  assert.equal(sessionsEntry.scanSessionIdsByEngine("gemini", home).length, 1);

  // 6. WorkBuddy
  await mkdir(path.join(home, ".workbuddy"), { recursive: true });
  const wbDb = new DatabaseSync(path.join(home, ".workbuddy", "workbuddy.db"));
  wbDb.exec("CREATE TABLE sessions (id TEXT PRIMARY KEY, cwd TEXT, title TEXT, custom_title TEXT, status TEXT, updated_at INTEGER, created_at INTEGER, deleted_at INTEGER)");
  wbDb.prepare("INSERT INTO sessions VALUES (?, ?, ?, NULL, ?, ?, ?, NULL)").run("wb-1", path.join(home, "repoA"), "WB Task", "completed", Date.now(), Date.now());
  wbDb.close();
  assert.equal(scanWorkBuddySessions(home).length, 1);
  assert.equal(sessionsEntry.scanSessionIdsByEngine("workbuddy", home).length, 1);

  // 7. ZCode
  await mkdir(path.join(home, ".zcode", "cli", "db"), { recursive: true });
  const zcDb = new DatabaseSync(path.join(home, ".zcode", "cli", "db", "db.sqlite"));
  zcDb.exec("CREATE TABLE session (id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT, title TEXT, time_created INTEGER, time_updated INTEGER, time_deleted INTEGER, time_archived INTEGER, last_outcome TEXT)");
  zcDb.exec("CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, sequence INTEGER, data TEXT)");
  zcDb.exec("CREATE TABLE part (id TEXT PRIMARY KEY, session_id TEXT, message_id TEXT, sequence INTEGER, data TEXT)");
  zcDb.prepare("INSERT INTO session VALUES ('zc-1', NULL, ?, 'ZCode Title', ?, ?, NULL, NULL, 'done')").run(path.join(home, "repoA"), Date.now(), Date.now());
  zcDb.prepare("INSERT INTO message VALUES ('m1', 'zc-1', 1, ?)").run(JSON.stringify({ role: "user", time: { created: Date.now() } }));
  zcDb.prepare("INSERT INTO part VALUES ('p1', 'zc-1', 'm1', 1, ?)").run(JSON.stringify({ type: "text", text: "ZCode question" }));
  zcDb.close();
  assert.equal(scanZCodeSessions(home, "", { inboxRoot: "" }).length, 1);
  const zcDetail = loadZCodeSessionDetail(home, "zc-1", null, { inboxRoot: "" });
  assert.equal(zcDetail.timeline.length, 1);
  assert.equal(sessionsEntry.scanSessionIdsByEngine("zcode", home).length, 1);

  // 8. DSH (when zstd compression is supported by Node 24)
  if (typeof zlib.zstdCompressSync === "function") {
    const dshDir = path.join(home, ".dsh", "sessions", "ws1", "session-dsh1");
    await mkdir(dshDir, { recursive: true });
    const zstdPayload = [
      JSON.stringify({ type: "session", cwd: path.join(home, "repoA"), time: Date.now() }),
      JSON.stringify({ type: "user/message", data: { content: "Check DSH" }, time: Date.now() }),
      JSON.stringify({ type: "assistant/message", data: { message: { content: [{ type: "text", text: "DSH answer" }] } }, time: Date.now() }),
    ].join("\n") + "\n";
    await writeFile(path.join(dshDir, "session.v4.jsonl.zstd"), zlib.zstdCompressSync(Buffer.from(zstdPayload, "utf8")));
    const dshList = scanDshSessions(home);
    assert.equal(dshList.length, 1);
    const dshDetail = loadDshSessionDetail(home, "session-dsh1", dshList[0]);
    assert.equal(dshDetail.timeline.length, 2);
    assert.equal(sessionsEntry.scanSessionIdsByEngine("dsh", home).length, 1);
  }
});

test("createSessionController lists sessions, loads details with version caching, queues follow-ups, and cleans up", async (t) => {
  clearSummaryCache();
  const home = await makeTempDir(t);
  const repoDir = path.join(home, "workspace", "demo");
  await mkdir(repoDir, { recursive: true });

  const gemChats = path.join(home, ".gemini", "tmp", "h1", "chats");
  await mkdir(gemChats, { recursive: true });
  await writeFile(path.join(home, ".gemini", "tmp", "h1", ".project_root"), repoDir, "utf8");
  await writeFile(
    path.join(gemChats, "g1.json"),
    JSON.stringify({ sessionId: "g1", messages: [{ role: "user", content: "Hello" }, { role: "model", content: "World" }] }),
    "utf8"
  );

  const taskMap = new Map();
  const agentHub = {
    events: new EventEmitter(),
    providers: new Map([
      [
        "gemini",
        {
          probe: () => ({ engine: "gemini", available: true, supportsPush: true, foregroundPush: false, queueSupported: false }),
          pushMessage: async () => ({ delivered: true, transport: "gemini_cli" }),
        },
      ],
    ]),
    probeEngines: () => [{ engine: "gemini", installed: true, available: true, supportsPush: true, foregroundPush: false, queueSupported: false }],
    store: {
      baseDir: path.join(home, ".local-mcp"),
      listTasks: () => Array.from(taskMap.values()),
      listRegistered: () => [],
      getTask: (id) => taskMap.get(id) || null,
      createTask: (tInit) => {
        const task = { taskId: "task-1", status: "working", ...tInit };
        taskMap.set(task.taskId, task);
        return task;
      },
      updateTask: (id, patch) => {
        const cur = taskMap.get(id) || { taskId: id };
        taskMap.set(id, { ...cur, ...patch });
      },
      readTaskOutput: () => ({ text: "" }),
    },
  };
  const config = {
    state: { allowAgents: true, allowedRoots: [repoDir], cwd: repoDir, disabledSessionEngines: [] },
    resolveAllowedPath: async (p) => p,
  };

  const controller = sessionsEntry.createSessionController({
    config,
    agentHub,
    homeDir: home,
    dbPath: path.join(home, ".local-mcp", "ui-cache.sqlite"),
  });
  t.after(() => controller.close());

  const listed = controller.listSessions({ force: true });
  assert.equal(listed.sessions.length, 1);
  assert.equal(listed.sessions[0].id, "gemini:g1");

  const detail1 = controller.getSessionDetail("gemini:g1");
  assert.equal(detail1.unchanged, false);
  assert.equal(detail1.session.timeline.length, 2);
  const detail2 = controller.getSessionDetail("gemini:g1", { version: detail1.session.version });
  assert.equal(detail2.unchanged, true);

  const queued = await controller.sendToSession({ id: "gemini:g1", prompt: "Follow up", forceQueue: true });
  assert.equal(queued.queued, true);
  assert.equal(queued.queuedCount, 1);
  assert.deepEqual(controller.clearQueue("gemini:g1"), { ok: true });
});

test("controller.stopSession falls back to session-level provider.cancel without activeTaskId and enables canStop for running Antigravity/DSH sessions", async (t) => {
  clearSummaryCache();
  const home = await makeTempDir(t);
  const repoDir = path.join(home, "workspace", "demo");
  await mkdir(repoDir, { recursive: true });

  // Running Antigravity desktop session with no activeTaskId or pid
  const agSid = "22222222-3333-4444-8555-666666666666";
  const agLogs = path.join(home, ".gemini", "antigravity", "brain", agSid, ".system_generated", "logs");
  await mkdir(agLogs, { recursive: true });
  await writeFile(
    path.join(agLogs, "transcript.jsonl"),
    [
      JSON.stringify({ type: "USER_INPUT", source: "USER_EXPLICIT", content: "Run live task" }),
      JSON.stringify({
        type: "PLANNER_RESPONSE",
        source: "MODEL",
        content: "Working...",
        tool_calls: [{ id: "t1", name: "run_command", args: { CommandLine: "npm test" } }],
      }),
    ].join("\n") + "\n",
    "utf8"
  );

  // Running DSH desktop session with no activeTaskId or pid (if zstd supported)
  const hasZstd = typeof zlib.zstdCompressSync === "function";
  const dshSid = "session-dsh-live-1";
  if (hasZstd) {
    const dshDir = path.join(home, ".dsh", "sessions", "ws1", dshSid);
    await mkdir(dshDir, { recursive: true });
    const zstdPayload = [
      JSON.stringify({ type: "session", cwd: repoDir, time: Date.now() }),
      JSON.stringify({ type: "turn/start", time: Date.now() }),
      JSON.stringify({ type: "user/message", data: { content: "Live DSH" }, time: Date.now() }),
    ].join("\n") + "\n";
    await writeFile(path.join(dshDir, "session.v4.jsonl.zstd"), zlib.zstdCompressSync(Buffer.from(zstdPayload, "utf8")));
  }

  const cancelCalls = [];
  const agentHub = {
    events: new EventEmitter(),
    providers: new Map([
      [
        "antigravity",
        {
          probe: () => ({ engine: "antigravity", available: true, running: true, supportsPush: true, foregroundPush: true }),
          cancel: async (task, reason) => {
            cancelCalls.push({ engine: "antigravity", task, reason });
            return { processKilled: true, remoteStopSupported: true, transport: "connect_rpc" };
          },
        },
      ],
      [
        "dsh",
        {
          probe: () => ({ engine: "dsh", available: true, running: true, supportsPush: true, foregroundPush: true, transport: "dsh_http" }),
          cancel: async (task, reason) => {
            cancelCalls.push({ engine: "dsh", task, reason });
            return { processKilled: false, remoteStopSupported: true, cancelled: true };
          },
        },
      ],
    ]),
    probeEngines: () => [
      { engine: "antigravity", installed: true, available: true, running: true, supportsPush: true, foregroundPush: true },
      { engine: "dsh", installed: true, available: true, running: true, supportsPush: true, foregroundPush: true, transport: "dsh_http" },
    ],
    store: {
      baseDir: path.join(home, ".local-mcp"),
      listTasks: () => [],
      listRegistered: () => [],
      getTask: () => null,
      readTaskOutput: () => ({ text: "" }),
    },
  };
  const config = {
    state: { allowAgents: true, allowedRoots: [repoDir], cwd: repoDir, disabledSessionEngines: [] },
    resolveAllowedPath: async (p) => p,
  };

  const controller = sessionsEntry.createSessionController({
    config,
    agentHub,
    homeDir: home,
    dbPath: "",
  });
  t.after(() => controller.close());

  const listed = controller.listSessions({ force: true });
  const agItem = listed.sessions.find((s) => s.id === `antigravity:${agSid}`);
  assert.ok(agItem, "Running Antigravity session should be listed");
  assert.equal(agItem.status, "running");
  assert.equal(agItem.canStop, true, "Running Antigravity session without activeTaskId must allow canStop");

  const agStopRes = await controller.stopSession({ id: `antigravity:${agSid}` });
  assert.equal(agStopRes.ok, true);
  assert.equal(agStopRes.stopped, true);
  assert.equal(agStopRes.transport, "connect_rpc");
  assert.equal(cancelCalls.length, 1);
  assert.equal(cancelCalls[0].task.sessionId, agSid);
  assert.equal(cancelCalls[0].task.engine, "antigravity");
  assert.equal(cancelCalls[0].reason, "Stopped from Web UI");

  if (hasZstd) {
    const dshItem = listed.sessions.find((s) => s.id === `dsh:${dshSid}`);
    assert.ok(dshItem, "Running DSH session should be listed");
    assert.equal(dshItem.status, "running");
    assert.equal(dshItem.canStop, true, "Running DSH session without activeTaskId must allow canStop");

    const dshStopRes = await controller.stopSession({ id: `dsh:${dshSid}` });
    assert.equal(dshStopRes.ok, true);
    assert.equal(dshStopRes.stopped, true);
    const dshCancel = cancelCalls.find((c) => c.engine === "dsh");
    assert.ok(dshCancel);
    assert.equal(dshCancel.task.sessionId, dshSid);
    assert.equal(dshCancel.task.transport, "dsh_http");
  }
});

test("parseAntigravityEntries distinguishes running USER_INPUT/tool_calls from terminal DONE", () => {
  const now = Date.now();
  const baseOpts = {
    id: "ag-test-1",
    logFile: "/tmp/transcript.jsonl",
    mtimeMs: now - 1000,
    size: 256,
    needFull: false,
  };

  // 1. Fresh USER_INPUT with status DONE must be running + canStop=true
  const userInputSummary = parseAntigravityEntries(
    {
      headLines: [JSON.stringify({ type: "USER_INPUT", source: "USER", status: "DONE", content: "Run check" })],
      tailLines: [JSON.stringify({ type: "USER_INPUT", source: "USER", status: "DONE", content: "Run check" })],
    },
    baseOpts
  );
  assert.equal(userInputSummary.status, "running");
  assert.equal(userInputSummary.canStop, true);
  assert.equal(userInputSummary._logTerminalDone, undefined);

  // 2. PLANNER_RESPONSE with tool_calls and status DONE must still be running + canStop=true
  const plannerWithTools = parseAntigravityEntries(
    {
      headLines: [JSON.stringify({ type: "USER_INPUT", source: "USER", status: "DONE", content: "Inspect" })],
      tailLines: [
        JSON.stringify({
          type: "PLANNER_RESPONSE",
          status: "DONE",
          content: "Running tool",
          tool_calls: [{ id: "tc-1", name: "run_command", args: { CommandLine: "npm test" } }],
        }),
      ],
    },
    baseOpts
  );
  assert.equal(plannerWithTools.status, "running");
  assert.equal(plannerWithTools.canStop, true);
  assert.equal(plannerWithTools._logTerminalDone, undefined);

  // 3. Tool step in RUNNING/PENDING keeps status running + canStop=true even on PLANNER_RESPONSE DONE
  const runningToolStep = parseAntigravityEntries(
    {
      headLines: [JSON.stringify({ type: "USER_INPUT", source: "USER", status: "DONE", content: "Wait" })],
      tailLines: [
        JSON.stringify({
          type: "PLANNER_RESPONSE",
          status: "DONE",
          content: "Running",
          tool_calls: [{ id: "tc-pending", name: "read_file", status: "RUNNING" }],
        }),
      ],
    },
    baseOpts
  );
  assert.equal(runningToolStep.status, "running");
  assert.equal(runningToolStep.canStop, true);

  // 4. Terminal PLANNER_RESPONSE without tool_calls and status DONE -> ready + canStop=false
  const terminalPlanner = parseAntigravityEntries(
    {
      headLines: [JSON.stringify({ type: "USER_INPUT", source: "USER", status: "DONE", content: "Done?" })],
      tailLines: [
        JSON.stringify({
          type: "PLANNER_RESPONSE",
          status: "DONE",
          content: "All finished.",
          tool_calls: [],
        }),
      ],
    },
    baseOpts
  );
  assert.equal(terminalPlanner.status, "ready");
  assert.equal(terminalPlanner.canStop, false);
  assert.equal(terminalPlanner._logTerminalDone, true);

  // 5. TASK_COMPLETE -> ready + canStop=false
  const taskComplete = parseAntigravityEntries(
    {
      headLines: [JSON.stringify({ type: "USER_INPUT", source: "USER", status: "DONE", content: "Complete?" })],
      tailLines: [JSON.stringify({ type: "TASK_COMPLETE", status: "DONE", content: "Finished" })],
    },
    baseOpts
  );
  assert.equal(taskComplete.status, "ready");
  assert.equal(taskComplete.canStop, false);
  assert.equal(taskComplete._logTerminalDone, true);
});

test("resolveSessionTaskCalibration ignores stale _logTerminalDone until disk mtime advances past baselineMtimeMs", () => {
  const nowMs = Date.now();
  const reconcileCalls = [];
  const scheduleReconcile = (task, opts) => reconcileCalls.push({ taskId: task.taskId, opts });
  const mockHub = { acpManager: null };
  const probe = { engine: "antigravity", available: true, desktopRunning: true };

  // Newly dispatched task at baselineMtimeMs=10_000 while existing still has previous turn _logTerminalDone=true
  const authTask = {
    taskId: "t-follow-1",
    engine: "antigravity",
    sessionId: "ag-1",
    status: "working",
    createdAt: new Date(nowMs - 500).toISOString(),
    lastUpdatedAt: new Date(nowMs - 500).toISOString(),
    dispatchedAtMs: nowMs - 500,
    baselineMtimeMs: 10_000,
    remoteStopSupported: true,
  };

  const staleCalibration = resolveSessionTaskCalibration(
    mockHub,
    scheduleReconcile,
    [authTask],
    probe,
    { status: "ready", _logTerminalDone: true, sourceMtimeMs: 10_000, canStop: false },
    nowMs
  );
  assert.equal(staleCalibration.effStatus, "running");
  assert.equal(staleCalibration.canStop, true);
  assert.equal(reconcileCalls.some((c) => c.opts?.markDone), false);

  // Once disk log advances strictly past baselineMtimeMs with _logTerminalDone and ready -> completedOnDisk
  const doneCalibration = resolveSessionTaskCalibration(
    mockHub,
    scheduleReconcile,
    [authTask],
    probe,
    { status: "ready", _logTerminalDone: true, sourceMtimeMs: 11_500, canStop: false, preview: "Done!" },
    nowMs
  );
  assert.equal(doneCalibration.effStatus, "ready");
  assert.equal(doneCalibration.canStop, false);
  assert.equal(reconcileCalls.some((c) => c.opts?.markDone === true), true);
});

test("Antigravity waiting ask_question parses stringified questions JSON, sets canStop=true, and preserves state through SQLite controller", async (t) => {
  clearSummaryCache();
  const home = await makeTempDir(t);
  const agId = "bbbbbbbb-1111-4222-8333-cccccccccccc";
  const repoDir = path.join(home, "workspace", "demo");
  const agLogs = path.join(home, ".gemini", "antigravity", "brain", agId, ".system_generated", "logs");
  await mkdir(repoDir, { recursive: true });
  await mkdir(agLogs, { recursive: true });

  const questionsPayload = [
    {
      header: "架构选型",
      is_multi_select: false,
      question: "桌面端 UI 与执行引擎采用哪种方案？",
      options: [
        "(Recommended) 自绘同构 React UI + 轻量 Host",
        { label: "复用官方界面", description: "受限于原生 DOM 结构" },
      ],
    },
  ];

  const transcriptPath = path.join(agLogs, "transcript.jsonl");
  await writeFile(
    transcriptPath,
    [
      JSON.stringify({ source: "USER_EXPLICIT", type: "USER_INPUT", content: "对齐技术方案", created_at: "2026-12-11T12:00:00Z" }),
      JSON.stringify({
        type: "PLANNER_RESPONSE",
        status: "DONE",
        content: "",
        tool_calls: [
          {
            id: "tc_ask_1",
            name: "ask_question",
            args: { questions: JSON.stringify(questionsPayload) },
          },
        ],
        created_at: "2026-12-11T12:00:02Z",
      }),
    ].join("\n") + "\n",
    "utf8"
  );

  // 1. Direct parser verification (both tail summary and full detail)
  const scanned = scanAntigravitySessions(home);
  assert.equal(scanned.length, 1);
  assert.equal(scanned[0].status, "waiting");
  assert.equal(scanned[0].canStop, true);
  assert.equal(scanned[0].canReply, true);
  assert.equal(scanned[0].pendingQuestion?.questions?.length, 1);
  assert.equal(scanned[0].pendingQuestion.questions[0].question, "桌面端 UI 与执行引擎采用哪种方案？");
  assert.equal(scanned[0].pendingQuestion.questions[0].options.length, 2);

  const detail = loadAntigravitySessionDetail(home, agId);
  assert.equal(detail.status, "waiting");
  assert.equal(detail.canStop, true);
  assert.equal(detail.pendingQuestion?.questions?.[0]?.header, "架构选型");
  const pg = detail.timeline.find((it) => it.kind === "process_group");
  assert.ok(pg);
  const askStep = pg.steps.find((s) => s.variant === "ask");
  assert.ok(askStep);
  assert.equal(askStep.summary.includes("[架构选型] 桌面端 UI 与执行引擎采用哪种方案？"), true);
  assert.equal(askStep.summary.includes('\\"question\\"'), false, "process_group ask summary must not show raw escaped JSON");

  // 2. CORTEX_STEP_TYPE_ASK_QUESTION entry format also parses cleanly
  const directStepParsed = parseAntigravityEntries(
    {
      headLines: [JSON.stringify({ type: "USER_INPUT", source: "USER", content: "Confirm" })],
      tailLines: [
        JSON.stringify({
          type: "CORTEX_STEP_TYPE_ASK_QUESTION",
          id: "step_ask_9",
          args: { questions: JSON.stringify([{ question: "继续部署吗？", is_multi_select: true, options: ["A", "B"] }]) },
        }),
      ],
    },
    { id: agId, logFile: transcriptPath, mtimeMs: Date.now(), needFull: true }
  );
  assert.equal(directStepParsed.status, "waiting");
  assert.equal(directStepParsed.canStop, true);
  assert.equal(directStepParsed.pendingQuestion?.questions?.[0]?.multiSelect, true);
  assert.deepEqual(
    directStepParsed.pendingQuestion?.questions?.[0]?.options.map((o) => o.label),
    ["A", "B"]
  );

  // 3. resolveSessionTaskCalibration keeps canStop=true for waiting Antigravity task
  const cal = resolveSessionTaskCalibration(
    { acpManager: null },
    () => {},
    [
      {
        taskId: "t-wait-1",
        engine: "antigravity",
        sessionId: agId,
        status: "input_required",
        createdAt: new Date().toISOString(),
        lastUpdatedAt: new Date().toISOString(),
        remoteStopSupported: true,
      },
    ],
    { engine: "antigravity", available: true, desktopRunning: true },
    { status: "waiting", canStop: true },
    Date.now()
  );
  assert.equal(cal.effStatus, "waiting");
  assert.equal(cal.canStop, true);

  // 4. Full sessionController + SQLite ui-cache preserves pendingQuestion & canStop=true across cold and cached reads, and clears after reply
  const cancelCalls = [];
  const agentHub = {
    events: new EventEmitter(),
    providers: new Map([
      [
        "antigravity",
        {
          probe: () => ({ engine: "antigravity", installed: true, available: true, running: true, supportsPush: true, foregroundPush: true }),
          cancel: async (task, reason) => {
            cancelCalls.push({ task, reason });
            return { processKilled: true, remoteStopSupported: true, transport: "connect_rpc" };
          },
        },
      ],
    ]),
    probeEngines: () => [{ engine: "antigravity", installed: true, available: true, running: true, supportsPush: true, foregroundPush: true }],
    store: {
      baseDir: path.join(home, ".local-mcp"),
      listTasks: () => [],
      listRegistered: () => [],
      getTask: () => null,
      readTaskOutput: () => ({ text: "" }),
    },
  };
  const config = {
    state: { allowAgents: true, allowedRoots: [repoDir], cwd: repoDir, disabledSessionEngines: [] },
    resolveAllowedPath: async (p) => p,
  };
  const controller = sessionsEntry.createSessionController({
    config,
    agentHub,
    homeDir: home,
    dbPath: path.join(home, ".local-mcp", "ui-cache.sqlite"),
  });
  t.after(() => controller.close());

  const listed = controller.listSessions({ force: true });
  assert.equal(listed.sessions[0].status, "waiting");
  assert.equal(listed.sessions[0].canStop, true);
  assert.equal(listed.sessions[0].pendingQuestion?.questions?.length, 1);

  const firstDetail = controller.getSessionDetail(`antigravity:${agId}`);
  assert.equal(firstDetail.session.status, "waiting");
  assert.equal(firstDetail.session.canStop, true);
  assert.equal(firstDetail.session.pendingQuestion?.questions?.[0]?.question, "桌面端 UI 与执行引擎采用哪种方案？");

  // Second read hits SQLite turn cache -> must keep canStop=true and pendingQuestion
  const cachedDetail = controller.getSessionDetail(`antigravity:${agId}`);
  assert.equal(cachedDetail.session.status, "waiting");
  assert.equal(cachedDetail.session.canStop, true);
  assert.equal(cachedDetail.session.pendingQuestion?.questions?.[0]?.question, "桌面端 UI 与执行引擎采用哪种方案？");

  // Stop while waiting calls provider.cancel cleanly
  const stopRes = await controller.stopSession({ id: `antigravity:${agId}` });
  assert.equal(stopRes.ok, true);
  assert.equal(stopRes.stopped, true);
  assert.equal(cancelCalls.length, 1);

  // Answered transcript clears pendingQuestion and sets canStop=false
  await writeFile(
    transcriptPath,
    [
      JSON.stringify({ source: "USER_EXPLICIT", type: "USER_INPUT", content: "对齐技术方案" }),
      JSON.stringify({
        type: "PLANNER_RESPONSE",
        status: "DONE",
        content: "",
        tool_calls: [{ id: "tc_ask_1", name: "ask_question", args: { questions: JSON.stringify(questionsPayload) } }],
      }),
      JSON.stringify({ source: "USER", type: "USER_INPUT", content: "选第一个方案" }),
      JSON.stringify({ type: "PLANNER_RESPONSE", status: "DONE", content: "好的，已确认方案。", tool_calls: [] }),
    ].join("\n") + "\n",
    "utf8"
  );
  clearSummaryCache();
  const answeredList = controller.listSessions({ force: true });
  assert.equal(answeredList.sessions[0].status, "ready");
  assert.equal(answeredList.sessions[0].canStop, false);
  assert.equal(answeredList.sessions[0].pendingQuestion, null);
});
