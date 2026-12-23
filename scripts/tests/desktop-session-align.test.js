import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "/assets/markdown.js") {
      return {
        shortCircuit: true,
        url: new URL("../../src/ui/public/markdown.js", import.meta.url).href,
      };
    }
    if (specifier === "/assets/a2ui-renderer.js") {
      return {
        shortCircuit: true,
        url: new URL("../../src/ui/public/a2ui-renderer.js", import.meta.url).href,
      };
    }
    return nextResolve(specifier, context);
  },
});

import { readFileSync } from "node:fs";
import { createRuntimeConfig } from "../../src/core/config.js";
import {
  buildSessionCollaborationContext,
  hydrateTimelineCollabNodes,
  resolveInboundCollabMeta,
} from "../../src/ui/collab-nodes.js";
import { foldTimelineItems } from "../../src/ui/turn-folding.js";
import { buildFastDshIndexEntries, paginateSessionsIndex } from "../../src/ui/session-index.js";
import { createSessionController } from "../../src/ui/sessions.js";
import { parseAntigravityEntries, scanAntigravitySessions } from "../../src/ui/sessions/antigravity.js";
import { loadFullParsedDetailByEngine } from "../../src/ui/sessions/controller-helpers.js";
import { clearSummaryCache, TURNS_PARSER_VERSION } from "../../src/ui/sessions/io-cache.js";
import { openUiDb } from "../../src/ui/ui-db.js";

test("Antigravity top-level sessions sending/receiving cross-session notify stay top-level while real subagents fold", async (t) => {
  clearSummaryCache();
  const tmpRoot = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), "lmcp-ag-align-")));
  t.after(() => rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }));

  const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
  const agyRoot = path.join(tmpRoot, ".gemini", "antigravity");
  const brainDir = path.join(agyRoot, "brain");
  const wsDir = path.join(tmpRoot, "repo-local-mcp");
  mkdirSync(agyRoot, { recursive: true });
  mkdirSync(wsDir, { recursive: true });

  const arbiterId = "d68b01cf-5397-49f2-8874-0dd601f1ac0e";
  const peerId = "a4b19f46-fe64-4b7a-a119-1b0dc786bcc3";
  const realChildId = "8a7e2f12-74d0-42ff-94d7-8739b064430a";

  // Native Antigravity conversation_summaries.db ground truth
  const agyDb = new DatabaseSync(path.join(agyRoot, "conversation_summaries.db"));
  agyDb.exec(`
    CREATE TABLE conversation_summaries (
      conversation_id TEXT PRIMARY KEY,
      title TEXT NOT NULL DEFAULT '',
      preview TEXT NOT NULL DEFAULT '',
      step_count INTEGER NOT NULL DEFAULT 0,
      last_modified_time DATETIME NOT NULL,
      workspace_uris TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT '',
      source TEXT NOT NULL DEFAULT '',
      project_id TEXT NOT NULL DEFAULT '',
      agent_name TEXT NOT NULL DEFAULT '',
      parent_conversation_id TEXT NOT NULL DEFAULT '',
      nesting_depth INTEGER NOT NULL DEFAULT 0,
      killed NUMERIC NOT NULL DEFAULT 0
    );
  `);
  const wsUri = JSON.stringify([`file:///${wsDir.replace(/\\/g, "/").replace(/^([a-zA-Z]):/, (_, d) => `${d.toLowerCase()}%3A`)}`]);
  const ins = agyDb.prepare(
    "INSERT INTO conversation_summaries (conversation_id, title, preview, step_count, last_modified_time, workspace_uris, status, parent_conversation_id, nesting_depth, killed) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)"
  );
  ins.run(arbiterId, "裁决会话", "裁决会话", 508, "2026-12-16 12:27:59Z", wsUri, "CASCADE_RUN_STATUS_IDLE", "", 0);
  ins.run(peerId, "README And Website UI Redesign", "README", 120, "2026-12-16 11:23:55Z", wsUri, "CASCADE_RUN_STATUS_IDLE", "", 0);
  ins.run(realChildId, "", "", 12, "2026-12-16 09:07:53Z", wsUri, "CASCADE_RUN_STATUS_IDLE", arbiterId, 1);
  agyDb.close();

  const writeTranscript = (sid, rows) => {
    const dir = path.join(brainDir, sid, ".system_generated", "logs");
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "transcript.jsonl"), rows.map((r) => JSON.stringify(r)).join("\n") + "\n", "utf8");
  };

  // Arbiter sends notify via run_command (output contains conversationId) and later receives notify from peerId
  writeTranscript(arbiterId, [
    { step_index: 0, source: "USER_EXPLICIT", type: "USER_INPUT", content: "<USER_REQUEST>\n担任总协调者\n</USER_REQUEST>", created_at: "2026-12-16T09:00:00Z" },
    {
      step_index: 1,
      source: "MODEL",
      type: "PLANNER_RESPONSE",
      status: "DONE",
      content: "Notifying peer and spawning child.",
      tool_calls: [
        { id: "tc_notify", name: "run_command", args: { CommandLine: `antigravity-notify.ps1 send ${peerId} "ping"` }, status: "DONE" },
        { id: "tc_sub", name: "invoke_subagent", args: { Role: "Bug Fixer", TypeName: "self", Prompt: "Fix #33" }, status: "DONE" },
      ],
      created_at: "2026-12-16T10:00:00Z",
    },
    {
      step_index: 2,
      source: "TOOL",
      type: "TOOL_RESPONSE",
      tool_call_id: "tc_notify",
      name: "run_command",
      content: JSON.stringify({ response: { sendMessage: { conversationId: peerId } } }),
      created_at: "2026-12-16T10:00:01Z",
    },
    {
      step_index: 3,
      source: "TOOL",
      type: "TOOL_RESPONSE",
      tool_call_id: "tc_sub",
      name: "invoke_subagent",
      content: `Created the following subagent:\n{\n  "conversationId": "${realChildId}"\n}`,
      created_at: "2026-12-16T10:00:02Z",
    },
    {
      step_index: 508,
      source: "SYSTEM",
      type: "SYSTEM_MESSAGE",
      content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-16T12:27:00Z sender=${peerId} priority=MESSAGE_PRIORITY_HIGH content=【官网 UI 交付移交裁决】\n</SYSTEM_MESSAGE>`,
      created_at: "2026-12-16T12:27:00Z",
    },
    { step_index: 509, source: "MODEL", type: "TASK_COMPLETE", status: "DONE", content: "Received handoff.", created_at: "2026-12-16T12:27:59Z" },
  ]);

  // Peer session started by user, also received notify from arbiter
  writeTranscript(peerId, [
    { step_index: 0, source: "USER_EXPLICIT", type: "USER_INPUT", content: "<USER_REQUEST>\n更新 README 和官网 UI\n</USER_REQUEST>", created_at: "2026-12-16T09:43:18Z" },
    {
      step_index: 40,
      source: "SYSTEM",
      type: "SYSTEM_MESSAGE",
      content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-16T10:00:01Z sender=${arbiterId} priority=MESSAGE_PRIORITY_HIGH content=ping\n</SYSTEM_MESSAGE>`,
      created_at: "2026-12-16T10:00:01Z",
    },
    { step_index: 41, source: "MODEL", type: "TASK_COMPLETE", status: "DONE", content: "Done.", created_at: "2026-12-16T11:23:55Z" },
  ]);

  // Real subagent starts with SYSTEM_MESSAGE from parent arbiter
  writeTranscript(realChildId, [
    {
      step_index: 0,
      source: "SYSTEM",
      type: "SYSTEM_MESSAGE",
      content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-16T10:00:02Z sender=${arbiterId} priority=MESSAGE_PRIORITY_HIGH content=Fix Issue #33\n</SYSTEM_MESSAGE>`,
      created_at: "2026-12-16T10:00:02Z",
    },
    { step_index: 1, source: "MODEL", type: "TASK_COMPLETE", status: "DONE", content: "Fixed.", created_at: "2026-12-16T10:05:00Z" },
  ]);

  const scanned = scanAntigravitySessions(tmpRoot);
  assert.equal(scanned.length, 3);
  const arbiter = scanned.find((s) => s.sessionId === arbiterId);
  const peer = scanned.find((s) => s.sessionId === peerId);
  const child = scanned.find((s) => s.sessionId === realChildId);

  assert.equal(arbiter.title, "裁决会话");
  assert.equal(peer.title, "README And Website UI Redesign");
  assert.equal(arbiter.isSubagent, false);
  assert.equal(peer.isSubagent, false);
  assert.equal(child.isSubagent, true);
  assert.equal(child.parentSessionId, `antigravity:${arbiterId}`);

  const ctx = buildSessionCollaborationContext({ sessions: scanned });
  assert.equal(ctx.subagentParentByChild.has(`antigravity:${arbiterId}`), false);
  assert.equal(ctx.subagentParentByChild.has(`antigravity:${peerId}`), false);
  assert.equal(ctx.subagentParentByChild.get(`antigravity:${realChildId}`)?.parentId, `antigravity:${arbiterId}`);

  const paged = paginateSessionsIndex(scanned, [], { limit: 20 });
  const visibleIds = new Set(paged.sessions.map((s) => s.id));
  assert.equal(visibleIds.has(`antigravity:${arbiterId}`), true);
  assert.equal(visibleIds.has(`antigravity:${peerId}`), true);
  assert.equal(visibleIds.has(`antigravity:${realChildId}`), false);
});

test("Antigravity direct-user session without native DB ignores tail SYSTEM_MESSAGE notify while true head subagent folds", () => {
  clearSummaryCache();
  const mainUuid = "11111111-1111-4111-8111-111111111111";
  const peerUuid = "22222222-2222-4222-8222-222222222222";
  const childUuid = "33333333-3333-4333-8333-333333333333";

  const mainRes = parseAntigravityEntries(
    {
      headLines: [
        JSON.stringify({ source: "USER_EXPLICIT", type: "USER_INPUT", content: "Top Level User Prompt" }),
        JSON.stringify({ source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", content: "Working..." }),
      ],
      tailLines: [
        JSON.stringify({
          source: "SYSTEM",
          type: "SYSTEM_MESSAGE",
          content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-16T12:00:00Z sender=${peerUuid} priority=MESSAGE_PRIORITY_HIGH content=Peer report\n</SYSTEM_MESSAGE>`,
        }),
        JSON.stringify({ source: "MODEL", type: "TASK_COMPLETE", status: "DONE", content: "All done" }),
      ],
    },
    { id: mainUuid, logFile: "/fake/main.jsonl", mtimeMs: Date.now() - 120_000, size: 500_000 }
  );
  assert.equal(mainRes.title, "Top Level User Prompt");
  assert.equal(mainRes.isSubagent, false);
  assert.equal(mainRes.inboundCollabHint?.fromRef, `antigravity:${peerUuid}`);
  assert.equal(mainRes.inboundCollabHint?.isSubagent, false);

  const subRes = parseAntigravityEntries(
    (onLine) => {
      [
        { source: "SYSTEM_SDK", type: "SYSTEM_MESSAGE", content: "Subagent instructions" },
        {
          source: "SYSTEM",
          type: "SYSTEM_MESSAGE",
          content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-16T12:00:00Z sender=${mainUuid} priority=MESSAGE_PRIORITY_HIGH content=Child Task\n</SYSTEM_MESSAGE>`,
        },
        { source: "MODEL", type: "TASK_COMPLETE", status: "DONE", content: "Child done" },
      ].forEach((x) => onLine(JSON.stringify(x)));
    },
    { id: childUuid, logFile: "/fake/child.jsonl", mtimeMs: Date.now() - 120_000, size: 2048 }
  );
  assert.equal(subRes.isSubagent, true);
  assert.equal(subRes.parentSessionId, `antigravity:${mainUuid}`);
});

test("collab-nodes and session-index strictly break A<->B cycles and promote orphan subagents to top-level", () => {
  const sessA = {
    id: "antigravity:aaaa",
    sessionId: "aaaa",
    engine: "antigravity",
    title: "Session A",
    status: "ready",
    mtimeMs: 2000,
    createdAt: "2026-12-16T01:00:00Z",
    isSubagent: true,
    parentSessionId: "antigravity:bbbb",
    inboundCollabHint: { fromRef: "antigravity:bbbb", isSubagent: true },
  };
  const sessB = {
    id: "antigravity:bbbb",
    sessionId: "bbbb",
    engine: "antigravity",
    title: "Session B",
    status: "ready",
    mtimeMs: 3000,
    createdAt: "2026-12-16T02:00:00Z",
    isSubagent: true,
    parentSessionId: "antigravity:aaaa",
    inboundCollabHint: { fromRef: "antigravity:aaaa", isSubagent: true },
  };
  const orphan = {
    id: "antigravity:cccc",
    sessionId: "cccc",
    engine: "antigravity",
    title: "Orphan Session",
    status: "ready",
    mtimeMs: 1000,
    isSubagent: true,
    parentSessionId: "antigravity:missing-parent",
    inboundCollabHint: { fromRef: "antigravity:missing-parent", isSubagent: true },
  };

  const ctx = buildSessionCollaborationContext({ sessions: [sessA, sessB, orphan] });
  // Orphan must not be kept in subagentParentByChild
  assert.equal(ctx.subagentParentByChild.has("antigravity:cccc"), false);
  // Cycle must be broken: at least one of A/B is promoted to root (not both in subagentParentByChild!)
  const aIsChild = ctx.subagentParentByChild.has("antigravity:aaaa");
  const bIsChild = ctx.subagentParentByChild.has("antigravity:bbbb");
  assert.equal(aIsChild && bIsChild, false);
  // Earlier created sessA should win promotion over sessB
  assert.equal(aIsChild, false);

  // Even if raw objects with a cycle or orphan are passed straight to paginateSessionsIndex, none can vanish!
  const paged = paginateSessionsIndex([sessA, sessB, orphan], [], { limit: 20 });
  const ids = new Set(paged.sessions.map((s) => s.id));
  assert.equal(ids.has("antigravity:aaaa"), true);
  assert.equal(ids.has("antigravity:bbbb"), true);
  assert.equal(ids.has("antigravity:cccc"), true);
});

test("Dirty ui-cache.sqlite auto-heals mislabeled top-level cycles/orphans on upgrade and clears sticky is_subagent", async (t) => {
  const tmpRoot = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), "lmcp-dirty-cache-")));
  t.after(() => rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }));

  const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
  const lmcpDir = path.join(tmpRoot, ".local-mcp");
  const agyDir = path.join(tmpRoot, ".gemini", "antigravity");
  mkdirSync(lmcpDir, { recursive: true });
  mkdirSync(agyDir, { recursive: true });

  const dbPath = path.join(lmcpDir, "ui-cache.sqlite");
  const agyDbPath = path.join(agyDir, "conversation_summaries.db");

  const agyDb = new DatabaseSync(agyDbPath);
  agyDb.exec(`
    CREATE TABLE conversation_summaries (
      conversation_id TEXT PRIMARY KEY,
      title TEXT NOT NULL DEFAULT '',
      parent_conversation_id TEXT NOT NULL DEFAULT '',
      nesting_depth INTEGER NOT NULL DEFAULT 0
    );
  `);
  agyDb.prepare("INSERT INTO conversation_summaries VALUES (?, ?, '', 0)").run("d68b01cf-0000-4000-8000-000000000001", "裁决会话");
  agyDb.prepare("INSERT INTO conversation_summaries VALUES (?, ?, '', 0)").run("a4b19f46-0000-4000-8000-000000000002", "官网重构");
  agyDb.prepare("INSERT INTO conversation_summaries VALUES (?, ?, ?, 1)").run("893fd9a8-0000-4000-8000-000000000003", "", "d68b01cf-0000-4000-8000-000000000001");
  agyDb.close();

  // Seed legacy dirty ui-cache.sqlite without subagent_reconcile_ver
  const rawDb = new DatabaseSync(dbPath);
  rawDb.exec(`
    CREATE TABLE ui_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL DEFAULT '');
    CREATE TABLE sessions (
      id TEXT PRIMARY KEY, session_id TEXT NOT NULL, engine TEXT NOT NULL,
      title TEXT NOT NULL DEFAULT '', preview TEXT NOT NULL DEFAULT '', cwd TEXT NOT NULL DEFAULT '',
      project_key TEXT NOT NULL DEFAULT '', project_path TEXT NOT NULL DEFAULT '', project_name TEXT NOT NULL DEFAULT '',
      worktree_name TEXT NOT NULL DEFAULT '', is_worktree INTEGER NOT NULL DEFAULT 0, branch TEXT NOT NULL DEFAULT '',
      is_subagent INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'ready',
      updated_at TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT '', mtime_ms REAL NOT NULL DEFAULT 0,
      source_path TEXT NOT NULL DEFAULT '', source_mtime_ms REAL NOT NULL DEFAULT 0, source_size INTEGER NOT NULL DEFAULT 0,
      total_turns INTEGER NOT NULL DEFAULT 0, turns_populated INTEGER NOT NULL DEFAULT 0,
      turns_mtime_ms REAL NOT NULL DEFAULT 0, turns_size INTEGER NOT NULL DEFAULT 0, turns_parser_ver INTEGER NOT NULL DEFAULT 0,
      usage_json TEXT NOT NULL DEFAULT '', meta_json TEXT NOT NULL DEFAULT '', indexed_at INTEGER NOT NULL DEFAULT 0
    );
  `);
  rawDb.prepare("INSERT INTO ui_meta VALUES ('schema_version', '4')").run();
  const ins = rawDb.prepare(`
    INSERT INTO sessions (id, session_id, engine, title, preview, status, mtime_ms, source_path, source_mtime_ms, source_size, is_subagent, meta_json)
    VALUES (?, ?, 'antigravity', ?, 'preview', 'ready', ?, ?, ?, 1024, 1, ?)
  `);
  const id1 = "antigravity:d68b01cf-0000-4000-8000-000000000001";
  const id2 = "antigravity:a4b19f46-0000-4000-8000-000000000002";
  const id3 = "antigravity:893fd9a8-0000-4000-8000-000000000003";
  ins.run(
    id1,
    "d68b01cf-0000-4000-8000-000000000001",
    "Old Prompt Title",
    3000,
    path.join(tmpRoot, "1.jsonl"),
    3000,
    JSON.stringify({
      isSubagent: true,
      parentSessionId: id2,
      inboundCollabHint: { fromRef: id2, isSubagent: true },
      collabSummary: {
        subagents: [
          { id: id2, engine: "antigravity", status: "ready" },
          { id: id3, engine: "antigravity", status: "ready" },
        ],
        subagentCount: 2,
      },
    })
  );
  ins.run(
    id2,
    "a4b19f46-0000-4000-8000-000000000002",
    "Old Peer Title",
    2000,
    path.join(tmpRoot, "2.jsonl"),
    2000,
    JSON.stringify({ isSubagent: true, parentSessionId: id1, inboundCollabHint: { fromRef: id1, isSubagent: true } })
  );
  ins.run(
    id3,
    "893fd9a8-0000-4000-8000-000000000003",
    "Real Child",
    1000,
    path.join(tmpRoot, "3.jsonl"),
    1000,
    JSON.stringify({ isSubagent: true, parentSessionId: id1 })
  );
  rawDb.close();

  const db = openUiDb(dbPath);
  try {
    const s1 = db.getSession(id1);
    const s2 = db.getSession(id2);
    const s3 = db.getSession(id3);

    assert.equal(Boolean(s1.isSubagent), false);
    assert.equal(s1.title, "裁决会话");
    assert.equal(s1.parentSessionId, undefined);
    assert.equal(s1.inboundCollabHint?.isSubagent, false);
    assert.deepEqual(
      s1.collabSummary?.subagents?.map((x) => x.id),
      [id3]
    );

    assert.equal(Boolean(s2.isSubagent), false);
    assert.equal(s2.title, "官网重构");
    assert.equal(s2.parentSessionId, undefined);

    assert.equal(Boolean(s3.isSubagent), true);
    assert.equal(s3.parentSessionId, id1);

    // Ensure non-sticky upsertSessions overwrites stale is_subagent=1 when hydrated scan says isSubagent: false
    db.upsertSessions([
      {
        id: id3,
        sessionId: "893fd9a8-0000-4000-8000-000000000003",
        engine: "antigravity",
        title: "Real Child Promoted",
        preview: "hydrated preview",
        status: "ready",
        mtimeMs: 1000,
        sourcePath: path.join(tmpRoot, "3.jsonl"),
        sourceMtimeMs: 1000,
        sourceSize: 1024,
        isSubagent: false,
        _subagentAuthoritative: true,
      },
    ]);
    const updatedS3 = db.getSession(id3);
    assert.equal(Boolean(updatedS3.isSubagent), false);
    assert.equal(updatedS3.parentSessionId, undefined);
  } finally {
    db.close();
  }
});

test("controller-helpers routes workbuddy detail loading and buildFastDshIndexEntries filters archived & marks subagents", (t) => {
  const tmpRoot = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), "lmcp-shared-align-")));
  t.after(() => rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }));

  // 1. WorkBuddy JSONL detail routing via loadFullParsedDetailByEngine
  const wbProjDir = path.join(tmpRoot, ".codebuddy", "projects", "demo-proj");
  mkdirSync(wbProjDir, { recursive: true });
  const wbSid = "wb-jsonl-route-1";
  const wbFile = path.join(wbProjDir, `${wbSid}.jsonl`);
  writeFileSync(
    wbFile,
    [
      JSON.stringify({ type: "session_meta", cwd: path.join(tmpRoot, "repo") }),
      JSON.stringify({ type: "message", role: "user", content: [{ type: "input_text", text: "Check CodeBuddy detail route" }] }),
      JSON.stringify({ type: "message", role: "assistant", content: [{ type: "output_text", text: "Routed to WorkBuddy parser." }] }),
    ].join("\n") + "\n",
    "utf8"
  );
  const wbDetail = loadFullParsedDetailByEngine(tmpRoot, "workbuddy", wbSid, { sourcePath: wbFile });
  assert.ok(wbDetail, "loadFullParsedDetailByEngine should load workbuddy JSONL detail");
  assert.equal(wbDetail.timeline?.length, 2);

  // 2. DSH fast index filters workspace.json global.archivedSessionIds & reads projcache subagent identity
  const dshRoot = path.join(tmpRoot, ".dsh");
  const dshWsDir = path.join(dshRoot, "sessions", "ws1");
  const dshStorages = path.join(dshRoot, "storages");
  const dshCacheDir = path.join(dshStorages, "session_projcache", "sessions");
  mkdirSync(dshCacheDir, { recursive: true });

  const sArch = "session-11111111-1111-4111-8111-111111111111";
  const sSub = "session-22222222-2222-4222-8222-222222222222";
  const sTop = "session-33333333-3333-4333-8333-333333333333";
  for (const sid of [sArch, sSub, sTop]) {
    const dir = path.join(dshWsDir, sid);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "session.v4.jsonl.zstd"), Buffer.from("stub"));
  }
  writeFileSync(
    path.join(dshStorages, "workspace.json"),
    JSON.stringify({ global: { archivedSessionIds: [sArch] } }),
    "utf8"
  );
  writeFileSync(
    path.join(dshCacheDir, `${sSub}.json`),
    JSON.stringify({
      record: {
        identity: { cwd: path.join(tmpRoot, "repo") },
        rows: { subagent: { ver: 2, seq: 1, val: { identity: { label: "DSH Delegated Subtask" } } } },
      },
    }),
    "utf8"
  );
  writeFileSync(
    path.join(dshCacheDir, `${sTop}.json`),
    JSON.stringify({
      record: {
        identity: { cwd: path.join(tmpRoot, "repo") },
        rows: { title: { ver: 1, seq: 1, val: { title: "DSH Top Session" } } },
      },
    }),
    "utf8"
  );

  const fastEntries = buildFastDshIndexEntries(tmpRoot, { force: true });
  assert.equal(fastEntries.some((x) => x.sessionId === sArch), false);
  const subEntry = fastEntries.find((x) => x.sessionId === sSub);
  assert.equal(subEntry?.isSubagent, true);
  assert.equal(subEntry?.title, "DSH Delegated Subtask");
  const topEntry = fastEntries.find((x) => x.sessionId === sTop);
  assert.equal(Boolean(topEntry?.isSubagent), false);
  assert.equal(topEntry?.title, "DSH Top Session");
});

test("inboundCollab hydration resolves cached UUIDs to live titles, stays idempotent across renames, degrades cleanly, and unifies recordEdge()", () => {
  const senderUuid = "1d5697be-b379-40f9-b0da-60de35f78cb4";
  const senderId = `antigravity:${senderUuid}`;
  const receiverId = "antigravity:02b37308-686e-4840-ae45-5a6c991bf899";
  const missingUuid = "d4ac37af-255d-4c2b-b23b-7e54b22c3528";
  const missingId = `antigravity:${missingUuid}`;

  // 1. Fold WITHOUT collabCtx (simulates background turn-indexer-worker)
  const foldedOffline = foldTimelineItems(
    [
      {
        kind: "user",
        text: `[from: ${senderId} | reply_to: ${senderId}] 请裁决并合并修复`,
        time: "2026-12-23T11:20:00.000Z",
      },
      {
        kind: "user",
        text: `[from: ${missingId} | reply_to: ${missingId}] 未知会话消息`,
        time: "2026-12-23T11:21:00.000Z",
      },
      {
        kind: "user",
        text: `[Task tsk_in_99 | from: merge-master] 友好名发送方`,
        time: "2026-12-23T11:22:00.000Z",
      },
    ],
    {
      maxItems: 0,
      collabCtx: null,
      currentSessionId: receiverId,
    }
  );

  assert.equal(foldedOffline.length, 3);
  // Offline fold degrades UUID with known engine to 8-char short ID while preserving full fromRef/replyTo
  assert.equal(foldedOffline[0].inboundCollab.fromRef, senderId);
  assert.equal(foldedOffline[0].inboundCollab.replyTo, senderId);
  assert.equal(foldedOffline[0].inboundCollab.fromEngine, "antigravity");
  assert.equal(foldedOffline[0].inboundCollab.fromTitle, "1d5697be");
  assert.equal(foldedOffline[0].inboundCollab.fromId, "");
  assert.equal(foldedOffline[0].inboundCollab.canNavigate, false);
  // Friendly non-UUID agent label is preserved directly
  assert.equal(foldedOffline[2].inboundCollab.fromTitle, "merge-master");

  // Simulate legacy SQLite cache row that still has raw `antigravity:<uuid>` baked into fromTitle
  const legacyCachedTimeline = [
    {
      kind: "user",
      seq: 1058,
      text: "请裁决并合并修复",
      inboundCollab: {
        taskId: "",
        fromRef: senderId,
        replyTo: senderId,
        fromId: "",
        fromEngine: "antigravity",
        fromTitle: senderId,
        canNavigate: false,
        isApprovalNotice: false,
      },
    },
    foldedOffline[1],
  ];

  // 2. Hydrate with live collabCtx where sender session has a real title
  const ctxInitial = buildSessionCollaborationContext({
    sessions: [
      { id: senderId, sessionId: senderUuid, engine: "antigravity", title: "ui显示不合理诶", status: "ready" },
      { id: receiverId, sessionId: "02b37308-686e-4840-ae45-5a6c991bf899", engine: "antigravity", title: "裁决会话", status: "ready" },
    ],
    tasks: [
      {
        taskId: "tsk_in_99",
        fromAgent: "codex:11111111-1111-4111-8111-111111111111",
        title: "Recipient Task Title Must Not Leak As Sender",
        engine: "antigravity",
        sessionId: "02b37308-686e-4840-ae45-5a6c991bf899",
        status: "completed",
      },
    ],
  });

  const hydrated1 = hydrateTimelineCollabNodes(legacyCachedTimeline, ctxInitial, {
    currentSessionId: receiverId,
  });
  assert.equal(hydrated1[0].inboundCollab.fromTitle, "ui显示不合理诶");
  assert.equal(hydrated1[0].inboundCollab.fromId, senderId);
  assert.equal(hydrated1[0].inboundCollab.canNavigate, true);
  assert.equal(hydrated1[0].inboundCollab.fromRef, senderId, "must preserve original fromRef for future re-hydration");
  assert.equal(hydrated1[0].inboundCollab.replyTo, senderId, "must preserve original replyTo");
  // Missing session degrades to 8-char short ID (not full UUID, no duplicate engine prefix)
  assert.equal(hydrated1[1].inboundCollab.fromTitle, "d4ac37af");
  assert.equal(hydrated1[1].inboundCollab.canNavigate, false);
  assert.equal(hydrated1[1].inboundCollab.fromRef, missingId);

  // 3. Repeated hydration with identical collabCtx is strictly idempotent (same turn reference)
  const hydratedRepeat = hydrateTimelineCollabNodes(hydrated1, ctxInitial, {
    currentSessionId: receiverId,
  });
  assert.equal(hydratedRepeat[0], hydrated1[0]);
  assert.equal(hydratedRepeat[1], hydrated1[1]);

  // 4. Null collabCtx must not downgrade an already-hydrated usable title
  const hydratedNull = hydrateTimelineCollabNodes(hydrated1, null, {
    currentSessionId: receiverId,
  });
  assert.equal(hydratedNull[0], hydrated1[0]);

  // 5. Sender session rename propagates cleanly on subsequent hydration
  const ctxRenamed = buildSessionCollaborationContext({
    sessions: [
      { id: senderId, sessionId: senderUuid, engine: "antigravity", title: "外部 Bot 气泡上下文修复", status: "ready" },
      { id: receiverId, sessionId: "02b37308-686e-4840-ae45-5a6c991bf899", engine: "antigravity", title: "裁决会话", status: "ready" },
    ],
  });
  const hydratedRenamed = hydrateTimelineCollabNodes(hydrated1, ctxRenamed, {
    currentSessionId: receiverId,
  });
  assert.equal(hydratedRenamed[0].inboundCollab.fromTitle, "外部 Bot 气泡上下文修复");
  assert.equal(hydratedRenamed[0].inboundCollab.fromRef, senderId);

  // 6. Engine-prefixed UUID in resolved.title is rejected by isUsablePeerTitle; taskRec.title never leaks as sender title
  const ctxUuidTitle = buildSessionCollaborationContext({
    sessions: [
      { id: senderId, sessionId: senderUuid, engine: "antigravity", title: senderId, status: "ready" },
    ],
    tasks: [
      {
        taskId: "tsk_no_leak",
        fromAgent: senderId,
        title: "Do Not Use Recipient Task Title",
        engine: "antigravity",
        sessionId: "02b37308-686e-4840-ae45-5a6c991bf899",
        status: "working",
      },
    ],
  });
  const noLeakMeta = resolveInboundCollabMeta(
    { taskId: "tsk_no_leak", fromRef: senderId, replyTo: senderId },
    ctxUuidTitle,
    { currentSessionId: receiverId }
  );
  assert.equal(noLeakMeta.fromTitle, "1d5697be");
  assert.equal(noLeakMeta.canNavigate, true);

  // 7. Bare UUID with no engine prefix degrades cleanly without duplicating engine
  const bareMeta = resolveInboundCollabMeta(
    { fromRef: missingUuid, replyTo: missingUuid },
    null
  );
  assert.equal(bareMeta.fromEngine, "");
  assert.equal(bareMeta.fromTitle, "d4ac37af");

  // 8. Sidebar collabSummary via recordEdge() resolves titles and degrades unknown UUIDs instead of raw fromRaw/toRaw
  const ctxEdges = buildSessionCollaborationContext({
    sessions: [
      {
        id: receiverId,
        sessionId: "02b37308-686e-4840-ae45-5a6c991bf899",
        engine: "antigravity",
        title: "裁决会话",
        status: "ready",
        inboundCollabHint: { fromRef: missingId, fromEngine: "antigravity" },
        outboundCollabHints: [{ targetRef: senderId, peerEngine: "antigravity", title: "Hinted Sender Role" }],
      },
      {
        id: senderId,
        sessionId: senderUuid,
        engine: "antigravity",
        title: "ui显示不合理诶",
        status: "ready",
      },
    ],
  });
  const receiverSum = ctxEdges.collabSummaryBySession.get(receiverId);
  assert.ok(receiverSum, "receiver must have sidebar collabSummary");
  const inPeer = receiverSum.peers.find((p) => p.direction === "inbound");
  const outPeer = receiverSum.peers.find((p) => p.direction === "outbound");
  assert.equal(inPeer?.title, "antigravity:d4ac37af", "unknown inbound peer in sidebar summary must degrade to short engine:id");
  assert.equal(outPeer?.title, "ui显示不合理诶", "known outbound peer in sidebar summary must use real session title");

  // 9. Frontend markup tooltip escaping + partial refresh signature coverage
  const timelineSrc = readFileSync(new URL("../../src/ui/public/turn-timeline.js", import.meta.url), "utf8");
  assert.match(
    timelineSrc,
    /<span class="collab-peer-title" title="\$\{esc\(peerTooltip\)\}">\$\{esc\(peerLabel\)\}<\/span>/,
    "renderInboundCollabMarkup must render esc()-escaped title tooltip on .collab-peer-title"
  );
  const appSrc = readFileSync(new URL("../../src/ui/public/app.js", import.meta.url), "utf8");
  assert.match(
    appSrc,
    /const inboundCollabSig = item\.inboundCollab/,
    "renderSingleTimelineItemMarkup must include inboundCollab in userSig"
  );
  assert.match(
    appSrc,
    /const nextInboundCollabSig = item\.inboundCollab/,
    "incremental user turn patch must compare inboundCollab changes"
  );
  assert.match(
    appSrc,
    /const inboundParts = \[\];[\s\S]*const inboundSig = inboundParts\.length > 0/,
    "computeTimelineSignature must include inboundCollab signature so title updates repaint immediately"
  );
});

test("renderInboundCollabMarkup uses real sender engine icon (fallback ICONS.agent) and displays currentSession — <title>", async () => {
  const { renderInboundCollabMarkup } = await import("../../src/ui/public/turn-timeline.js");
  const senderId = "antigravity:1d5697be-b379-40f9-b0da-60de35f78cb4";
  const receiverId = "antigravity:02b37308-686e-4840-ae45-5a6c991bf899";
  const fakeIcons = { agent: '<svg data-fallback="agent"></svg>' };
  const fakeEngineIcon = (eng, opts) => `<svg data-engine="${eng}" width="${opts?.size || 14}"></svg>`;
  const fakeCopy = {
    session: {
      collab: { inbound: "来自", currentSession: "当前会话", openSession: "打开会话" },
    },
  };
  const withEngineAndTitle = renderInboundCollabMarkup(
    {
      fromId: senderId,
      fromEngine: "antigravity",
      fromTitle: "这个ui显示 没修好吗",
      fromRef: senderId,
      canNavigate: true,
    },
    {
      UI_COPY: fakeCopy,
      ICONS: fakeIcons,
      engineLabel: (e) => (e === "antigravity" ? "Antigravity" : e),
      detailId: receiverId,
      currentSessionTitle: "Git 修正裁决会话",
      renderEngineIcon: fakeEngineIcon,
    }
  );
  assert.match(withEngineAndTitle, /inbound-collab-icon is-engine-icon[\s\S]*data-engine="antigravity"/);
  assert.doesNotMatch(withEngineAndTitle, /data-fallback="agent"/);
  assert.match(withEngineAndTitle, /inbound-collab-target-label">当前会话</);
  assert.match(withEngineAndTitle, /inbound-collab-target-sep[^>]*>—</);
  assert.match(withEngineAndTitle, /inbound-collab-target-title">Git 修正裁决会话</);

  const uuidTargetFallback = renderInboundCollabMarkup(
    { fromEngine: "unknown", fromTitle: "外部发送者", canNavigate: false },
    {
      UI_COPY: fakeCopy,
      ICONS: fakeIcons,
      engineLabel: (e) => e,
      detailId: receiverId,
      currentSessionTitle: receiverId,
      renderEngineIcon: fakeEngineIcon,
    }
  );
  assert.match(uuidTargetFallback, /data-fallback="agent"/, "unknown engine must fall back to ICONS.agent");
  assert.match(uuidTargetFallback, /inbound-collab-target-label">当前会话</);
  assert.doesNotMatch(uuidTargetFallback, /inbound-collab-target-title/, "raw session ID must not render as target title");
  assert.doesNotMatch(uuidTargetFallback, /inbound-collab-target-sep/);

  const xssEscaped = renderInboundCollabMarkup(
    { fromEngine: "codex", fromTitle: "A", canNavigate: false },
    {
      UI_COPY: fakeCopy,
      ICONS: fakeIcons,
      engineLabel: () => "Codex",
      detailId: receiverId,
      currentSessionTitle: "<script>alert(1)</script>",
      renderEngineIcon: fakeEngineIcon,
    }
  );
  assert.doesNotMatch(xssEscaped, /<script>/);
  assert.match(xssEscaped, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
});
