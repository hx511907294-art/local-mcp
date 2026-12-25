import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";

import { createAgentHub } from "../../src/agents/hub.js";
import { createRuntimeConfig } from "../../src/core/config.js";
import { resolveSessionTaskCalibration } from "../../src/ui/sessions/controller-helpers.js";
import { createSnapshotStore } from "../../src/ui/sessions/snapshot-store.js";
import { openUiDb } from "../../src/ui/ui-db.js";

function extractFunctionSource(src, fnName) {
  const marker = `function ${fnName}(`;
  const start = src.indexOf(marker);
  assert.ok(start >= 0, `Expected to find ${marker}`);
  const braceStart = src.indexOf("{", start);
  let depth = 0;
  let inStr = "";
  let escaped = false;
  for (let i = braceStart; i < src.length; i += 1) {
    const ch = src[i];
    if (inStr) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === inStr) inStr = "";
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      inStr = ch;
      continue;
    }
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error(`Unclosed function body for ${fnName}`);
}

test("resolveSessionTaskCalibration respects authoritative live ready for result_verification-only tasks", () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "localmcp-qstat-cal-"));
  try {
    const hub = createAgentHub({ baseDir: path.join(home, "hub"), homeDir: home, defaultCwd: home });
    const rvTask = {
      taskId: "tsk_rv_only",
      engine: "antigravity",
      sessionId: "11111111-2222-4333-8444-555555555555",
      status: "input_required",
      transport: "agentapi_connectrpc",
      createdAt: new Date(Date.now() - 60_000).toISOString(),
      lastUpdatedAt: new Date(Date.now() - 30_000).toISOString(),
      inputRequests: {
        result_verification: {
          kind: "result_verification",
          requestId: "req-rv-1",
          taskId: "tsk_rv_only",
          summary: "Unverified reply",
        },
      },
    };
    let scheduled = 0;
    const noopSchedule = () => {
      scheduled += 1;
      return null;
    };

    // 1. With authoritative live ready, result_verification-only must NOT flip session back to waiting / pendingQuestion.
    const liveReadyCal = resolveSessionTaskCalibration(
      hub,
      noopSchedule,
      [rvTask],
      { available: true, desktopRunning: true },
      { status: "ready", _liveAuthoritative: true, _logTerminalDone: true, mtimeMs: Date.now() - 10_000 },
      Date.now()
    );
    assert.equal(liveReadyCal.effStatus, "ready");
    assert.equal(liveReadyCal.pendingQuestion, null);
    assert.equal(liveReadyCal.pendingPermission, null);
    assert.equal(scheduled, 0);

    // 2. Without authoritative live status (e.g. RPC offline), result_verification remains inspectable.
    const offlineCal = resolveSessionTaskCalibration(
      hub,
      noopSchedule,
      [rvTask],
      { available: true, desktopRunning: false },
      { status: "ready", _logTerminalDone: true, mtimeMs: Date.now() - 10_000 },
      Date.now()
    );
    assert.equal(offlineCal.effStatus, "waiting");
    assert.equal(offlineCal.pendingQuestion?.resultVerification, true);

    // 3. Real ask_question input_required is preserved even when existing has _liveAuthoritative ready.
    const realAskTask = {
      ...rvTask,
      taskId: "tsk_real_ask",
      inputRequests: {
        antigravity_question: {
          engine: "antigravity",
          requestId: "req-ask-1",
          questions: [{ question: "Continue?", options: [{ id: "0", label: "Yes" }] }],
        },
      },
    };
    const realAskCal = resolveSessionTaskCalibration(
      hub,
      noopSchedule,
      [realAskTask],
      { available: true, desktopRunning: true },
      { status: "ready", _liveAuthoritative: true, mtimeMs: Date.now() - 10_000 },
      Date.now()
    );
    assert.equal(realAskCal.effStatus, "waiting");
    assert.equal(realAskCal.pendingQuestion?.requestId, "req-ask-1");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("snapshot-store applies live status overlay on cold sqlite load and stale-while-revalidate without polluting sqlite", () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "localmcp-qstat-snap-"));
  const workDir = path.join(home, "repo");
  const sid = "22222222-3333-4444-8555-666666666666";
  const key = `antigravity:${sid}`;
  const logDir = path.join(home, ".gemini", "antigravity", "brain", sid, ".system_generated", "logs");
  mkdirSync(logDir, { recursive: true });
  mkdirSync(workDir, { recursive: true });
  const logPath = path.join(logDir, "transcript.jsonl");
  writeFileSync(
    logPath,
    [
      JSON.stringify({ source: "USER", type: "USER_INPUT", content: "Do work" }),
      JSON.stringify({ source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", content: "All done" }),
    ].join("\n") + "\n",
    "utf8"
  );

  let uiDb;
  let store;
  try {
    const dbPath = path.join(home, ".local-mcp", "ui-cache.sqlite");
    uiDb = openUiDb(dbPath);
    const nowMs = Date.now();
    uiDb.upsertSessions([
      {
        id: key,
        sessionId: sid,
        engine: "antigravity",
        title: "Done task",
        preview: "All done",
        cwd: workDir,
        status: "ready",
        mtimeMs: nowMs - 60_000,
        sourcePath: logPath,
        sourceMtimeMs: nowMs - 60_000,
        sourceSize: 120,
        _logTerminalDone: true,
      },
    ]);

    const hub = createAgentHub({ baseDir: path.join(home, "hub"), homeDir: home, defaultCwd: workDir });
    const createdTask = hub.store.createTask({
      engine: "antigravity",
      sessionId: sid,
      title: "Done task",
      prompt: "Do work",
      cwd: workDir,
      transport: "agentapi_connectrpc",
    });
    hub.store.updateTask(createdTask.taskId, {
      status: "input_required",
      statusMessage: "Unverified reply",
      inputRequests: {
        result_verification: {
          kind: "result_verification",
          requestId: "rv-cold-1",
          taskId: createdTask.taskId,
          summary: "Unverified reply",
        },
      },
    });

    const cfg = createRuntimeConfig({ cwd: workDir, env: { ALLOW_AGENTS: "1", ALLOWED_ROOTS: home, LOCALMCP_INLINE_SNAPSHOT_SYNC: "1" } });
    let overlayCalls = 0;
    const applyLiveStatusOverlay = (byKey) => {
      overlayCalls += 1;
      const cur = byKey.get(key);
      if (!cur) return [];
      if (cur.status !== "ready" || cur.pendingQuestion) {
        const next = {
          ...cur,
          status: "ready",
          canStop: false,
          _liveAuthoritative: true,
          pendingQuestion: null,
          pendingPermission: null,
        };
        byKey.set(key, next);
        return [next];
      }
      return [];
    };

    let fakeNow = nowMs;
    store = createSnapshotStore({
      config: cfg,
      agentHub: hub,
      homeDir: home,
      uiDb,
      followUpQueues: new Map(),
      discoveredCollabHints: new Map(),
      events: { emit() {} },
      scheduleTaskInspectReconcile: () => null,
      applyLiveStatusOverlay,
      isClosed: () => true,
      now: () => fakeNow,
    });

    // Cold sqlite load must overlay live ready status and never persist fake waiting to sqlite.
    const cold = store.getSnapshot();
    assert.ok(overlayCalls >= 1);
    assert.equal(cold.byKey.get(key)?.status, "ready");
    assert.equal(cold.byKey.get(key)?.pendingQuestion, null);
    assert.equal(uiDb.getSession(key)?.status, "ready");

    // Stale-while-revalidate must also keep live ready status consistent.
    const beforeCalls = overlayCalls;
    fakeNow += 20_000;
    const stale = store.getSnapshot();
    assert.ok(overlayCalls > beforeCalls);
    assert.equal(stale.byKey.get(key)?.status, "ready");
    assert.equal(stale.byKey.get(key)?.pendingQuestion, null);
    assert.equal(uiDb.getSession(key)?.status, "ready");
  } finally {
    store?.close?.();
    uiDb?.close?.();
    rmSync(home, { recursive: true, force: true });
  }
});

test("app.js status helpers exclude resultVerification and empty questions from question icon and sync pendingQuestion changes", () => {
  const appPath = path.resolve("src/ui/public/app.js");
  const src = readFileSync(appPath, "utf8");
  const snippets = [
    extractFunctionSource(src, "hasPendingAskQuestion"),
    extractFunctionSource(src, "pendingInteractionSig"),
    extractFunctionSource(src, "sessionStatusLabel"),
    extractFunctionSource(src, "sessionStatusIcon"),
    extractFunctionSource(src, "syncActiveDetailStatusFromList"),
  ].join("\n\n");

  const uiCopy = { status: { ready: "Ready", waiting: "Waiting confirmation", waitingQuestion: "Needs Input", error: "Error" } };
  const ctx = {
    UI_COPY: uiCopy,
    ICONS: { statusRunning: "RUN", statusWaitingQuestion: "ASK_Q", statusWaiting: "WAIT_CLOCK", statusReady: "READY", statusError: "ERR" },
    statusLabel(st) {
      return uiCopy.status[st] || uiCopy.status.ready;
    },
    state: {
      activeDetail: {
        id: "antigravity:s1",
        status: "waiting",
        canStop: true,
        pendingQuestion: { resultVerification: true, requestId: "rv1", questions: [{ question: "check", options: [] }] },
        pendingPermission: null,
      },
    },
  };
  vm.createContext(ctx);
  vm.runInContext(snippets, ctx);

  // resultVerification must NOT render as question mark or "Needs Input".
  const rvSession = {
    id: "antigravity:s1",
    status: "waiting",
    pendingQuestion: { resultVerification: true, requestId: "rv1", questions: [{ question: "check", options: [] }] },
  };
  assert.equal(ctx.hasPendingAskQuestion(rvSession), false);
  assert.equal(ctx.sessionStatusLabel(rvSession), "Waiting confirmation");
  assert.equal(ctx.sessionStatusIcon(rvSession), "WAIT_CLOCK");

  // Empty questions payload must NOT render as question mark.
  const emptyQ = { id: "antigravity:s2", status: "waiting", pendingQuestion: { requestId: "q0", questions: [] } };
  assert.equal(ctx.hasPendingAskQuestion(emptyQ), false);
  assert.equal(ctx.sessionStatusIcon(emptyQ), "WAIT_CLOCK");

  // Genuine ask_question with non-empty questions renders as question mark.
  const realQ = {
    id: "antigravity:s3",
    status: "waiting",
    pendingQuestion: { requestId: "q1", stepId: "4", questions: [{ question: "Pick one", options: [{ id: "a", label: "A" }] }] },
  };
  assert.equal(ctx.hasPendingAskQuestion(realQ), true);
  assert.equal(ctx.sessionStatusLabel(realQ), "Needs Input");
  assert.equal(ctx.sessionStatusIcon(realQ), "ASK_Q");

  // syncActiveDetailStatusFromList updates pendingQuestion even when status stays "waiting" (and clears on null).
  ctx.syncActiveDetailStatusFromList([{ id: "antigravity:s1", status: "waiting", canStop: false, pendingQuestion: null, pendingPermission: null }]);
  assert.equal(ctx.state.activeDetail.pendingQuestion, null);
  assert.equal(ctx.state.activeDetail.canStop, false);

  // Verify renderSessionItemMarkup uses hasPendingAskQuestion(s) for .is-question class and mergeSessionDelta checks pendingInteractionSig.
  assert.ok(src.includes('hasPendingAskQuestion(s) ? " is-question" : ""'));
  assert.ok(src.includes("pendingInteractionSig(existingListSess) !== pendingInteractionSig(updated)"));
});

test("Issue #141: resolveWaitingSummaryLabel, status summary bar, and project badge differentiate waiting reasons", () => {
  const appPath = path.resolve("src/ui/public/app.js");
  const src = readFileSync(appPath, "utf8");
  const snippets = [
    extractFunctionSource(src, "hasPendingAskQuestion"),
    extractFunctionSource(src, "resolveWaitingSummaryLabel"),
    extractFunctionSource(src, "renderStatusSummaryBarMarkup"),
  ].join("\n\n");

  const uiCopy = {
    status: {
      ready: "Ready",
      waiting: "Waiting confirmation",
      waitingQuestion: "Needs Input",
      waitingVerify: "Verify Result",
      error: "Error",
    },
  };
  const state = {
    statusFilter: "",
    hiddenSessionIds: new Set(),
    showArchived: false,
    sessions: [],
    stats: null,
  };
  const ctx = {
    UI_COPY: uiCopy,
    ICONS: { close: "X", chevronRight: ">" },
    esc: (v) => String(v ?? ""),
    state,
    getStatusCounts() {
      const waiting = state.sessions.filter((s) => s.status === "waiting").length;
      return { all: state.sessions.length, waiting };
    },
  };
  vm.createContext(ctx);
  vm.runInContext(snippets, ctx);

  const ask = {
    id: "s1",
    status: "waiting",
    pendingQuestion: { requestId: "q1", questions: [{ question: "Pick one", options: [] }] },
  };
  const verify = {
    id: "s2",
    status: "waiting",
    pendingQuestion: { resultVerification: true, requestId: "rv1", questions: [{ question: "Verify", options: [] }] },
  };
  const perm = {
    id: "s3",
    status: "waiting",
    pendingPermission: { requestId: "p1", kind: "bash" },
  };

  // Pure ask -> waitingQuestion
  assert.equal(ctx.resolveWaitingSummaryLabel([ask]), "Needs Input");
  state.sessions = [ask];
  assert.match(ctx.renderStatusSummaryBarMarkup(), /<span>Needs Input<\/span>/);

  // Pure resultVerification -> waitingVerify
  assert.equal(ctx.resolveWaitingSummaryLabel([verify]), "Verify Result");
  state.sessions = [verify];
  assert.match(ctx.renderStatusSummaryBarMarkup(), /<span>Verify Result<\/span>/);

  // Permission-only -> waiting
  assert.equal(ctx.resolveWaitingSummaryLabel([perm]), "Waiting confirmation");
  state.sessions = [perm];
  assert.match(ctx.renderStatusSummaryBarMarkup(), /<span>Waiting confirmation<\/span>/);

  // Mixed reasons -> waiting
  assert.equal(ctx.resolveWaitingSummaryLabel([ask, verify]), "Waiting confirmation");
  assert.equal(ctx.resolveWaitingSummaryLabel([ask, perm]), "Waiting confirmation");
  state.sessions = [ask, verify];
  assert.match(ctx.renderStatusSummaryBarMarkup(), /<span>Waiting confirmation<\/span>/);

  // Paginated / incomplete session list -> waiting (do not guess unloaded sessions)
  assert.equal(ctx.resolveWaitingSummaryLabel([ask], 2), "Waiting confirmation");
  state.sessions = [ask];
  state.stats = { statusCounts: { all: 2, waiting: 2 } };
  ctx.getStatusCounts = () => state.stats.statusCounts;
  assert.match(ctx.renderStatusSummaryBarMarkup(), /<span>Waiting confirmation<\/span>/);

  // Project badge uses resolveWaitingSummaryLabel(items, grpWaitingCount)
  assert.ok(src.includes('resolveWaitingSummaryLabel(items, grpWaitingCount)'));
  assert.equal(
    src.includes('title="${esc(`${UI_COPY.status.waitingQuestion || UI_COPY.status.waiting} ${grpWaitingCount}`)}"'),
    false
  );

  // Verify all 9 locales in mobile/assets/i18n carry status.waitingVerify
  const locales = ["zh", "zh-Hant", "en", "ja", "es", "ko", "fr", "de", "pt"];
  for (const code of locales) {
    const data = JSON.parse(readFileSync(path.resolve(`mobile/assets/i18n/${code}.json`), "utf8"));
    assert.ok(typeof data?.status?.waitingVerify === "string" && data.status.waitingVerify.trim().length > 0, `missing status.waitingVerify in ${code}.json`);
  }
});
