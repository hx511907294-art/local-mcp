import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { Worker } from "node:worker_threads";

import { scanAgentEcosystem } from "../../agents/ecosystem-discovery.js";
import { discoverAgentProjects } from "../../agents/projects.js";
import { sanitizeSensitiveText } from "../../agents/store.js";
import { resolveBotDataDir } from "../../bots/catalog.js";
import { buildSessionCollaborationContext } from "../collab-nodes.js";
import { annotateSessionsWithProjects } from "../session-index.js";
import { scanAccioSessions } from "./accio.js";
import { scanAntigravitySessions } from "./antigravity.js";
import { scanClaudeSessions } from "./claude.js";
import { scanCodexSessions } from "./codex.js";
import {
  attachReplyCapabilities,
  getTasksGroupedBySession,
  isFallbackSessionTitle,
  mergeCollabSummaries,
  resolveSessionStopCapability,
  resolveSessionTaskCalibration,
} from "./controller-helpers.js";
import { scanCursorSessions } from "./cursor.js";
import { readDoubaoDbStorageAcpMeta, scanDoubaoSessions } from "./doubao.js";
import { scanDshSessions } from "./dsh.js";
import {
  scanClawShellAndDesktopSessions,
  scanCoPawSessions,
  scanMoonClawSessions,
  scanQoderSessions,
} from "./ecosystem.js";
import { scanFactorySessions } from "./factory.js";
import { scanGeminiSessions } from "./gemini.js";
import { scanHermesSessions } from "./hermes.js";
import { scanMiMoSessions } from "./mimo.js";
import { ACTIVE_MTIME_WINDOW_MS, DAY_MS, MAX_SESSIONS_PER_ENGINE, summarizeTitle } from "./io-cache.js";
import { scanOpenClawSessions } from "./openclaw.js";
import { scanOpenCodeSessions } from "./opencode.js";
import { scanWorkBuddySessions } from "./workbuddy.js";
import { scanZCodeSessions } from "./zcode.js";

const SNAPSHOT_FRESH_TTL_MS = 8_000;
const SNAPSHOT_INMEM_TTL_MS = 3_000;
const PROJECTS_CACHE_TTL_MS = 60_000;
const ECO_CACHE_TTL_MS = 60_000;
const BG_SYNC_MIN_GAP_MS = 4_000;
const PROBE_REUSE_BG_MS = 60_000;
const BG_WORKER_IDLE_TTL_MS = 120_000;
const WAL_CHECKPOINT_INTERVAL_MS = 10 * 60_000;
export const DOUBAO_CLI_REFRESH_TTL_MS = 30 * 60 * 1000;
const SNAPSHOT_WORKER_URL = new URL("./snapshot-worker.js", import.meta.url);

function pickSerializableEnv(env) {
  if (!env || typeof env !== "object") return {};
  const out = {};
  for (const [k, v] of Object.entries(env)) {
    if (typeof v === "string") out[k] = v;
  }
  return out;
}

function normalizeKnownAcpSessionStatus(status) {
  return status === "running" || status === "waiting" ? status : "ready";
}

function sessionStatusSortRank(status) {
  if (status === "waiting") return 0;
  if (status === "running") return 1;
  return 2;
}

export function createSnapshotStore({
  config,
  agentHub,
  homeDir,
  uiDb,
  followUpQueues,
  discoveredCollabHints,
  events,
  scheduleTaskInspectReconcile,
  applyLiveStatusOverlay = null,
  isClosed,
  now = () => Date.now(),
  bgWorkerIdleMs = BG_WORKER_IDLE_TTL_MS,
}) {
  let snapshotCache = null;
  let projectsCache = null;
  let ecoCache = null;
  let bgSyncTimer = null;
  let bgSyncRunning = false;
  let bgWorker = null;
  let bgWorkerIdleTimer = null;
  let lastCommittedBucketSig = "";
  let bgSyncPending = false;
  let bgSyncPendingForceProjects = false;
  let lastBgSyncFinishedAt = 0;
  let lastProbesAt = 0;
  let lastWalMaintenanceAt = 0;
  let lastDoubaoCliRefreshAt = 0;
  let doubaoCliRefreshInflight = false;
  const workerIdleTtlMs = Math.max(0, Number.isFinite(Number(bgWorkerIdleMs)) ? Math.floor(Number(bgWorkerIdleMs)) : BG_WORKER_IDLE_TTL_MS);

  function resolveDisabledSpec() {
    const disabledList = (Array.isArray(config?.state?.disabledSessionEngines) ? config.state.disabledSessionEngines : [])
      .map((e) => String(e || "").trim().toLowerCase())
      .filter(Boolean)
      .sort();
    return {
      disabledList,
      disabledSig: disabledList.join(","),
      disabledSet: new Set(disabledList),
    };
  }

  function canUseWorkerThread() {
    const envObj = agentHub?.env || process.env;
    if (String(envObj?.LOCALMCP_INLINE_SNAPSHOT_SYNC || "").trim() === "1") return false;
    const dbPath = String(uiDb?.dbPath || "").trim();
    return Boolean(dbPath && dbPath !== ":memory:");
  }

  function getCachedEcoAgents({ force = false } = {}) {
    const now = Date.now();
    if (!force && ecoCache && now - ecoCache.at < ECO_CACHE_TTL_MS) {
      return ecoCache.agents;
    }
    try {
      const ecoScan = scanAgentEcosystem({ home: homeDir, env: agentHub?.env });
      const agents = Array.isArray(ecoScan?.agents)
        ? ecoScan.agents.map((ag) => ({ engine: ag.engine }))
        : [];
      ecoCache = { at: now, agents };
      return agents;
    } catch {
      return ecoCache?.agents || [];
    }
  }

  function getCachedProjects(sessionsList, { force = false } = {}) {
    const roots = Array.isArray(config.state.allowedRoots) ? config.state.allowedRoots : [];
    const rootsSig = roots.join("|");
    const now = Date.now();
    if (!force && projectsCache && projectsCache.rootsSig === rootsSig && now - projectsCache.at < PROJECTS_CACHE_TTL_MS) {
      return projectsCache.projects;
    }
    const projects = discoverAgentProjects({
      homeDir,
      allowedRoots: roots,
      sessions: sessionsList,
      registryDir: agentHub.store?.baseDir || "",
    });
    projectsCache = { at: now, rootsSig, projects };
    return projects;
  }

  function isActiveTaskStatus(status) {
    return status === "running" || status === "waiting";
  }

  function hasSessionDiskBacking(s) {
    return Boolean(
      s &&
        (s.sourcePath ||
          s.rolloutPath ||
          s._dshMeta?.zstdFile ||
          s.transport === "acp" ||
          s.source === "codex_sqlite" ||
          s.source === "workbuddy_sqlite" ||
          s.source === "cursor_sqlite" ||
          s.source === "cursor_transcript" ||
          s.source === "doubao_cli" ||
          s.extra?.source === "doubao_cli" ||
          Number(s.totalTurns || 0) > 0)
    );
  }

  function getDoubaoProviderSessions(disabledSet) {
    if (disabledSet?.has("doubao")) return [];
    let raw = [];
    try {
      raw = agentHub?.providers?.get?.("doubao")?.listSessions?.() || [];
    } catch {
      raw = [];
    }
    if (!Array.isArray(raw) || raw.length === 0) return [];
    const out = [];
    const seen = new Set();
    for (const item of raw) {
      if (!item || typeof item !== "object") continue;
      const sid = String(item.sessionId || "").trim();
      if (!sid || seen.has(sid)) continue;
      const eng = String(item.engine || "doubao").toLowerCase();
      if (disabledSet?.has(eng)) continue;
      seen.add(sid);
      const source = item.source || item.extra?.source || (!item.sourcePath && item.transport !== "acp" ? "doubao_cli" : undefined);
      out.push({
        ...item,
        engine: eng,
        sessionId: sid,
        id: item.id || `${eng}:${sid}`,
        ...(source ? { source } : {}),
      });
    }
    return out;
  }

  function mergeDoubaoProviderBucket(engineBuckets, disabledSet) {
    if (disabledSet?.has("doubao")) return engineBuckets;
    const providerList = getDoubaoProviderSessions(disabledSet);
    if (providerList.length === 0) return engineBuckets;
    const buckets = engineBuckets.map(([eng, list]) => [eng, Array.isArray(list) ? [...list] : []]);
    let doubaoEntry = buckets.find(([eng]) => eng === "doubao");
    if (!doubaoEntry) {
      doubaoEntry = ["doubao", []];
      buckets.push(doubaoEntry);
    }
    const bySid = new Map();
    for (const s of doubaoEntry[1]) {
      if (s?.sessionId) bySid.set(String(s.sessionId), s);
    }
    for (const cliItem of providerList) {
      const prev = bySid.get(cliItem.sessionId);
      if (prev) {
        const useCliTitle =
          cliItem.title && (!isFallbackSessionTitle(cliItem.title) || !prev.title || isFallbackSessionTitle(prev.title));
        const merged = {
          ...prev,
          title: useCliTitle ? cliItem.title : prev.title,
          preview: cliItem.preview || prev.preview || "",
          cwd: prev.cwd || cliItem.cwd || "",
          mtimeMs: Math.max(Number(prev.mtimeMs || 0), Number(cliItem.mtimeMs || 0)),
          updatedAt:
            Number(cliItem.mtimeMs || 0) > Number(prev.mtimeMs || 0)
              ? cliItem.updatedAt || new Date(cliItem.mtimeMs).toISOString()
              : prev.updatedAt,
          source: prev.source || cliItem.source || (!prev.sourcePath ? "doubao_cli" : undefined),
          ...(prev.acpSessionId || cliItem.acpSessionId
            ? { acpSessionId: cliItem.acpSessionId || prev.acpSessionId }
            : {}),
        };
        bySid.set(cliItem.sessionId, merged);
      } else {
        bySid.set(cliItem.sessionId, cliItem);
      }
    }
    doubaoEntry[1] = Array.from(bySid.values())
      .sort((a, b) => (b.mtimeMs || 0) - (a.mtimeMs || 0))
      .slice(0, MAX_SESSIONS_PER_ENGINE);
    return buckets;
  }

  function buildDoubaoAcpAliasMap(byKey, extraSessions = []) {
    const aliasToCanonicalKey = new Map();
    let needsDiskLookup = false;
    for (const s of byKey.values()) {
      if (!s || String(s.engine || "").toLowerCase() !== "doubao") continue;
      const acpId = String(s.acpSessionId || s.extra?.acpSessionId || "").trim();
      if (acpId && s.sessionId && acpId !== s.sessionId) {
        aliasToCanonicalKey.set(`doubao:${acpId}`, s.id || `doubao:${s.sessionId}`);
      } else if (s.sessionId && !/^[1-9]\d*$/.test(String(s.sessionId))) {
        needsDiskLookup = true;
      }
    }
    for (const s of extraSessions) {
      if (!s || String(s.engine || "").toLowerCase() !== "doubao") continue;
      const sid = String(s.sessionId || "").trim();
      if (sid && !/^[1-9]\d*$/.test(sid) && !aliasToCanonicalKey.has(`doubao:${sid}`)) {
        needsDiskLookup = true;
      }
    }
    if (needsDiskLookup) {
      try {
        const { acpToConv } = readDoubaoDbStorageAcpMeta(homeDir, { env: agentHub?.env });
        for (const [acpId, convId] of acpToConv.entries()) {
          aliasToCanonicalKey.set(`doubao:${acpId}`, `doubao:${convId}`);
        }
      } catch {}
    }
    return aliasToCanonicalKey;
  }

  function foldDoubaoAcpIntoCanonical(canonical, incoming, normalizedStatus) {
    if (!canonical || !incoming) return canonical;
    const incomingSid = String(incoming.sessionId || "").trim();
    const canonicalSid = String(canonical.sessionId || "").trim();
    const incomingTitle = String(incoming.title || "").trim();
    if (incomingSid && incomingSid !== canonicalSid && !canonical.acpSessionId) {
      canonical.acpSessionId = incomingSid;
    }
    if (incoming.transport) canonical.transport = incoming.transport;
    canonical.acpSupported = true;
    if (normalizedStatus) {
      canonical.status = normalizedStatus;
      if (normalizedStatus !== "waiting") canonical.pendingPermission = null;
    }
    if (!canonical.cwd && incoming.cwd) canonical.cwd = incoming.cwd;
    if (incomingTitle && !isFallbackSessionTitle(incomingTitle) && (!canonical.title || isFallbackSessionTitle(canonical.title))) {
      canonical.title = incomingTitle;
    }
    if (!canonical.preview && incoming.preview) canonical.preview = incoming.preview;
    const inMs = Number(incoming.mtimeMs || Date.parse(incoming.updatedAt || "") || 0);
    if (inMs > Number(canonical.mtimeMs || 0)) {
      canonical.mtimeMs = inMs;
      canonical.updatedAt = incoming.updatedAt || new Date(inMs).toISOString();
    }
    return canonical;
  }

  function maybeTriggerDoubaoCliRefresh({ force = false, disabledSet = null } = {}) {
    if (isClosed() || disabledSet?.has("doubao")) return false;
    const doubaoProvider = agentHub?.providers?.get?.("doubao");
    if (typeof doubaoProvider?.refreshProbe !== "function") return false;
    if (doubaoCliRefreshInflight) return false;
    const nowMs = now();
    const shouldRun = Boolean(
      force || lastDoubaoCliRefreshAt === 0 || nowMs - lastDoubaoCliRefreshAt >= DOUBAO_CLI_REFRESH_TTL_MS
    );
    if (!shouldRun) return false;
    doubaoCliRefreshInflight = true;
    lastDoubaoCliRefreshAt = nowMs;
    void Promise.resolve(doubaoProvider.refreshProbe({ force: Boolean(force) }))
      .then(() => {
        if (isClosed()) return;
        const refreshed = doubaoProvider.listSessions?.() || [];
        if (!Array.isArray(refreshed) || refreshed.length === 0) return;
        if (uiDb) {
          scheduleBackgroundSync({ immediate: true });
        } else {
          snapshotCache = null;
          events?.emit?.("change", {
            type: "sessions_updated",
            source: "doubao_cli_refresh",
            time: new Date().toISOString(),
          });
        }
      })
      .catch(() => {})
      .finally(() => {
        doubaoCliRefreshInflight = false;
      });
    return true;
  }

  function pruneEmptyVirtualShells(byKey, activePlaceholderKeys = null) {
    const prunedIds = [];
    for (const [id, session] of byKey.entries()) {
      const isOrphanedPlaceholder = Boolean(
        activePlaceholderKeys &&
          typeof id === "string" &&
          id.startsWith("task:") &&
          !activePlaceholderKeys.has(id)
      );
      if (!hasSessionDiskBacking(session) && (!isActiveTaskStatus(session?.status) || isOrphanedPlaceholder)) {
        byKey.delete(id);
        prunedIds.push(id);
      }
    }
    return prunedIds;
  }

  function applyTasksOverlay(byKey, probeMap, outActivePlaceholderKeys = null) {
    const grouped = getTasksGroupedBySession(agentHub);
    if (outActivePlaceholderKeys) {
      for (const k of grouped.keys()) {
        if (typeof k === "string" && k.startsWith("task:")) {
          outActivePlaceholderKeys.add(k);
        }
      }
    }
    const doubaoAliasMap = buildDoubaoAcpAliasMap(
      byKey,
      Array.from(grouped.keys())
        .filter((k) => k.startsWith("doubao:"))
        .map((k) => ({ engine: "doubao", sessionId: k.slice("doubao:".length) }))
    );
    const touched = [];
    const nowMs = Date.now();

    for (const [key, tasksForKey] of grouped.entries()) {
      const canonicalKey = doubaoAliasMap.get(key) || key;
      const existing = byKey.get(canonicalKey) || byKey.get(key);
      if (canonicalKey !== key && byKey.has(key) && byKey.has(canonicalKey)) {
        const dup = byKey.get(key);
        foldDoubaoAcpIntoCanonical(byKey.get(canonicalKey), dup, dup.status);
        byKey.delete(key);
      }
      const auth = resolveSessionTaskCalibration(
        agentHub,
        scheduleTaskInspectReconcile,
        tasksForKey,
        probeMap.get(tasksForKey[0]?.engine),
        existing,
        nowMs
      );
      if (!auth) continue;
      const {
        authTask,
        effStatus,
        canStop,
        stopMode,
        remoteStopSupported,
        pendingPermission,
        pendingQuestion,
        taskUpdatedMs,
        lastError,
        lastErrorTaskId,
        lastErrorAt,
      } = auth;

      if (existing) {
        existing.activeTaskId = authTask.taskId;
        if (authTask.transport) existing.transport = authTask.transport;
        existing.status = effStatus;
        existing.pendingQuestion = effStatus === "waiting" ? pendingQuestion ?? existing.pendingQuestion ?? null : null;
        existing.pendingPermission =
          effStatus === "waiting"
            ? pendingPermission ?? (existing.pendingQuestion ? null : existing.pendingPermission ?? null)
            : null;
        existing.lastError = effStatus === "error" ? lastError : "";
        existing.lastErrorTaskId = effStatus === "error" ? lastErrorTaskId : "";
        existing.lastErrorAt = effStatus === "error" ? lastErrorAt : "";
        existing.canStop = canStop;
        existing.stopMode = stopMode;
        existing.remoteStopSupported = remoteStopSupported;
        if (
          (effStatus === "running" ||
            effStatus === "waiting" ||
            (authTask.status === "completed" && taskUpdatedMs > (existing.mtimeMs || 0))) &&
          taskUpdatedMs > (existing.mtimeMs || 0)
        ) {
          existing.mtimeMs = taskUpdatedMs;
          existing.updatedAt = new Date(taskUpdatedMs).toISOString();
        }
        if (!existing.cwd && authTask.cwd) existing.cwd = authTask.cwd;
        if (
          authTask.title &&
          !authTask.title.startsWith("Task ") &&
          (!existing.title || isFallbackSessionTitle(existing.title))
        ) {
          existing.title = authTask.title;
        }
        if (canonicalKey !== key && !existing.acpSessionId && authTask.sessionId && authTask.sessionId !== existing.sessionId) {
          existing.acpSessionId = authTask.sessionId;
        }
        touched.push(existing);
      } else if (isActiveTaskStatus(effStatus) || authTask.transport === "acp") {
        const ts = taskUpdatedMs || Date.now();
        const outPreview = sanitizeSensitiveText(authTask.result?.summary || authTask.statusMessage || "").slice(0, 140);
        const probeForEngine = probeMap.get(authTask.engine);
        const sid = authTask.sessionId || "";
        const item = {
          id: key,
          sessionId: sid || authTask.taskId,
          activeTaskId: authTask.taskId,
          engine: authTask.engine || "custom",
          title: summarizeTitle(
            authTask.title && !authTask.title.startsWith("Task ") ? authTask.title : authTask.prompt,
            `任务 ${authTask.taskId.slice(0, 8)}`
          ),
          cwd: authTask.cwd || "",
          status: effStatus,
          transport: authTask.transport || probeForEngine?.transport || "",
          acpSupported: Boolean(probeForEngine?.acpSupported || authTask.transport === "acp"),
          updatedAt: new Date(ts).toISOString(),
          mtimeMs: ts,
          preview: outPreview,
          pendingPermission: effStatus === "waiting" ? pendingPermission : null,
          pendingQuestion: effStatus === "waiting" ? pendingQuestion : null,
          lastError: effStatus === "error" ? lastError : "",
          lastErrorTaskId: effStatus === "error" ? lastErrorTaskId : "",
          lastErrorAt: effStatus === "error" ? lastErrorAt : "",
          canReply: Boolean(
            sid &&
              (probeForEngine?.available || probeForEngine?.acpSupported || authTask.transport === "acp")
          ),
          canStop,
          stopMode,
          remoteStopSupported,
        };
        byKey.set(canonicalKey, { ...item, id: canonicalKey });
        touched.push(byKey.get(canonicalKey));
      }
    }

    for (const [id, session] of byKey.entries()) {
      const qCount = (followUpQueues.get(id) || []).length;
      session.queuedCount = qCount;
      if (!grouped.has(id)) {
        if ((session.status === "running" || session.status === "waiting") && !session._liveAuthoritative) {
          const ageMs = nowMs - (Number(session.sourceMtimeMs || session.mtimeMs || 0) || 0);
          const maxWin =
            session.engine === "workbuddy" ? 15 * 60_000 : session.status === "waiting" ? DAY_MS : ACTIVE_MTIME_WINDOW_MS;
          const terminalOverride = Boolean(
            session._logTerminalDone && !(session.status === "waiting" && (session.pendingQuestion || session.pendingPermission))
          );
          if (ageMs >= maxWin || terminalOverride) {
            session.status = "ready";
            session.pendingPermission = null;
            session.pendingQuestion = null;
            session.lastError = "";
            session.lastErrorTaskId = "";
            session.lastErrorAt = "";
            touched.push(session);
          }
        }
        const stopCap = resolveSessionStopCapability({
          engine: session.engine,
          status: session.status,
          transport: session.transport || "",
          activeTask: null,
          probe: probeMap.get(session.engine),
          hasAlivePid: false,
          isLiveAcp: Boolean(session.transport === "acp" && agentHub.acpManager?.hasSession?.(session.sessionId)),
          queuedCount: qCount,
        });
        session.canStop = stopCap.canStop;
        session.stopMode = stopCap.stopMode;
        session.remoteStopSupported = stopCap.remoteStopSupported;
      } else if (qCount > 0 && !session.canStop) {
        session.canStop = true;
        if (!session.stopMode || session.stopMode === "unsupported") {
          session.stopMode = "queue_only";
        }
      }
    }
    return touched;
  }

  let botCatalogCache = { at: 0, dir: "", bots: [] };
  function readBotsForCollab() {
    const dataDir = resolveBotDataDir({ config, homeDir, env: agentHub?.env || process.env });
    const ts = now();
    if (botCatalogCache.dir === dataDir && ts - botCatalogCache.at < 5_000) {
      return botCatalogCache.bots;
    }
    const root = path.join(dataDir, "bots");
    const bots = [];
    try {
      for (const entry of readdirSync(root, { withFileTypes: true })) {
        if (!entry.isDirectory() || !/^[a-zA-Z0-9_-]{1,100}$/.test(entry.name)) continue;
        try {
          const bot = JSON.parse(readFileSync(path.join(root, entry.name, "bot.json"), "utf8"));
          if (!bot || bot.botId !== entry.name || typeof bot.name !== "string") continue;
          bots.push({
            botId: bot.botId,
            name: bot.name,
            runtimeKind: bot.runtimeKind === "external" ? "external" : "local",
            engine: bot.runtimeKind === "external" ? "external" : String(bot.defaultEngine || ""),
          });
        } catch {}
      }
    } catch {}
    botCatalogCache = { at: ts, dir: dataDir, bots };
    return bots;
  }

  function applyCollabSummariesToList(sortedList, registered) {
    const tasks = agentHub.store.listTasks({ limit: 120 }).reverse();
    const bots = readBotsForCollab();
    const collabCtx = buildSessionCollaborationContext({
      sessions: sortedList,
      tasks,
      registered,
      bots,
    });
    for (const s of sortedList) {
      const hubCollab = collabCtx.collabSummaryBySession.get(s.id) || null;
      const hintCollab = discoveredCollabHints.get(s.id) || null;
      const mergedCollab = mergeCollabSummaries(hubCollab, hintCollab);
      if (mergedCollab) s.collabSummary = mergedCollab;
      const parentInfo = collabCtx.subagentParentByChild?.get(s.id) || null;
      if (parentInfo && !s._nativeTopLevel) {
        s.isSubagent = true;
        s.parentSessionId = parentInfo.parentId;
        s.parentTitle = parentInfo.parentTitle;
        s.parentEngine = parentInfo.parentEngine;
      } else {
        s.isSubagent = false;
        delete s.parentSessionId;
        delete s.parentTitle;
        delete s.parentEngine;
        if (s.inboundCollabHint?.isSubagent) {
          s.inboundCollabHint = { ...s.inboundCollabHint, isSubagent: false };
        }
      }
    }
    return collabCtx;
  }

  function resolveProbesForSync(disabledSet, { reuseCached = false } = {}) {
    const now = Date.now();
    if (
      reuseCached &&
      snapshotCache?.probes &&
      snapshotCache?.disabledSig === resolveDisabledSpec().disabledSig &&
      now - lastProbesAt < PROBE_REUSE_BG_MS
    ) {
      return { probes: snapshotCache.probes, probeMap: snapshotCache.probeMap };
    }
    const probes = agentHub.probeEngines().filter((p) => !disabledSet.has(String(p.engine || "").toLowerCase()));
    lastProbesAt = now;
    return { probes, probeMap: new Map(probes.map((p) => [p.engine, p])) };
  }

  function commitScannedEngineBuckets({
    engineBuckets,
    disabledSig,
    disabledSet,
    probes,
    probeMap,
    registered,
    projectsOverride = null,
    forceProjects = false,
  }) {
    const mergedBuckets = mergeDoubaoProviderBucket(engineBuckets, disabledSet);
    const truncatedEngines = mergedBuckets
      .filter(([, list]) => list.length >= MAX_SESSIONS_PER_ENGINE)
      .map(([eng]) => eng);

    const knownAcpRaw = (agentHub.acpManager?.listKnownSessions?.() || [])
      .filter((s) => !disabledSet.has(String(s.engine || "").toLowerCase()))
      .map((s) => ({ ...s, status: normalizeKnownAcpSessionStatus(s.status) }));
    const rawList = [...mergedBuckets.flatMap(([, list]) => list)];

    attachReplyCapabilities(rawList, probeMap, registered);
    attachReplyCapabilities(knownAcpRaw, probeMap, registered);

    const byKey = new Map();
    for (const s of rawList) {
      if (s?.id && !byKey.has(s.id)) byKey.set(s.id, s);
    }
    const doubaoAliasMap = buildDoubaoAcpAliasMap(byKey, knownAcpRaw);
    for (const ks of knownAcpRaw) {
      if (!ks?.id) continue;
      const canonicalKey = doubaoAliasMap.get(ks.id) || ks.id;
      const existing = byKey.get(canonicalKey);
      if (existing) {
        foldDoubaoAcpIntoCanonical(existing, ks, ks.status);
      } else {
        byKey.set(ks.id, ks);
      }
    }
    rawList.push(...knownAcpRaw);

    const activePlaceholderKeys = new Set();
    applyTasksOverlay(byKey, probeMap, activePlaceholderKeys);
    if (typeof applyLiveStatusOverlay === "function") {
      try {
        applyLiveStatusOverlay(byKey);
      } catch {}
    }
    pruneEmptyVirtualShells(byKey, activePlaceholderKeys);

    const activeTaskOverlay = (() => {
      const list = [];
      try {
        for (const t of agentHub.store.listTasks({ limit: 80 })) {
          if (t?.status === "working" || t?.status === "input_required" || t?.sessionId) {
            list.push(`${t.id || ""}:${t.status || ""}:${t.sessionId || ""}`);
          }
        }
      } catch {}
      return list.join(",");
    })();
    const rawBucketSig =
      uiDb && !forceProjects
        ? [
            disabledSig,
            registered.length,
            Array.isArray(projectsOverride) ? `po:${projectsOverride.map((p) => p?.key || p?.path || "").join(",")}` : "po:cache",
            activeTaskOverlay,
            ...mergedBuckets.map(([eng, list]) => `${eng}#${list.length}:${list.map((s) => `${s?.id || ""}|${s?.sourceMtimeMs ?? s?.mtimeMs ?? 0}|${s?.sourceSize ?? s?._dshMeta?.size ?? 0}|${s?.mtimeMs ?? 0}|${s?.status || "ready"}|${s?.title || ""}|${s?.preview || ""}|${s?.cwd || ""}|${s?.isSubagent ? 1 : 0}|${s?.parentSessionId || ""}|${s?.collabSummary?.runningSubagentCount || 0}`).join(";")}`),
            `acp:${rawList.length - mergedBuckets.reduce((acc, [, list]) => acc + list.length, 0)}`,
          ].join("\n")
        : "";
    if (
      rawBucketSig &&
      rawBucketSig === lastCommittedBucketSig &&
      snapshotCache &&
      !snapshotCache.stale &&
      snapshotCache.disabledSig === disabledSig
    ) {
      snapshotCache.at = Date.now();
      snapshotCache.probes = probes;
      snapshotCache.probeMap = probeMap;
      snapshotCache.registered = registered;
      snapshotCache.changedDuringSync = false;
      return snapshotCache;
    }

    const sortedList = Array.from(byKey.values())
      .filter((s) => !disabledSet.has(String(s.engine || "").toLowerCase()))
      .filter((s) => hasSessionDiskBacking(s) || isActiveTaskStatus(s.status))
      .sort((a, b) => {
        const ra = sessionStatusSortRank(a.status);
        const rb = sessionStatusSortRank(b.status);
        if (ra !== rb) return ra - rb;
        return (b.mtimeMs || 0) - (a.mtimeMs || 0);
      });

    const prevFingerprints = uiDb ? uiDb.getSourceFingerprints() : null;
    if (prevFingerprints) {
      // Restore richer DB-cached title/preview/cwd/size before building collabCtx & projects so
      // cross-session title lookups and project attribution immediately see non-fallback titles.
      for (const s of sortedList) {
        if (!s?.id) continue;
        const prev = prevFingerprints.get(s.id);
        if (!prev) continue;
        const curSourceMtime = Number(s.sourceMtimeMs ?? s.mtimeMs) || 0;
        const curSourceSize = Number(s.sourceSize ?? s._dshMeta?.size) || 0;
        const sameSource =
          Math.abs(curSourceMtime - prev.sourceMtimeMs) <= 0.5 &&
          (curSourceSize === 0 || prev.sourceSize === 0 || curSourceSize === prev.sourceSize);
        if (!sameSource) continue;
        if ((!s.title || isFallbackSessionTitle(s.title)) && prev.title && !isFallbackSessionTitle(prev.title)) {
          s.title = prev.title;
        }
        if (!s.preview && prev.preview) {
          s.preview = prev.preview;
        }
        if (!s.cwd && prev.cwd) {
          s.cwd = prev.cwd;
        }
        if (curSourceSize === 0 && prev.sourceSize > 0 && !s.sourceSize) {
          s.sourceSize = prev.sourceSize;
        }
      }
    }

    const collabCtx = applyCollabSummariesToList(sortedList, registered);
    let projectsRaw;
    if (Array.isArray(projectsOverride)) {
      const roots = Array.isArray(config.state.allowedRoots) ? config.state.allowedRoots : [];
      projectsCache = { at: Date.now(), rootsSig: roots.join("|"), projects: projectsOverride };
      projectsRaw = projectsOverride;
    } else {
      projectsRaw = getCachedProjects(sortedList, { force: forceProjects });
    }

    if (uiDb && prevFingerprints) {
      for (const s of sortedList) {
        if (!s?.id) continue;
        const prev = prevFingerprints.get(s.id);
        if (!prev) continue;
        const curSourceMtime = Number(s.sourceMtimeMs ?? s.mtimeMs) || 0;
        const curSourceSize = Number(s.sourceSize ?? s._dshMeta?.size) || 0;
        const sameSource =
          Math.abs(curSourceMtime - prev.sourceMtimeMs) <= 0.5 &&
          (curSourceSize === 0 || prev.sourceSize === 0 || curSourceSize === prev.sourceSize);
        if (!sameSource) continue;
        const isLazyStub = !s._subagentAuthoritative && isFallbackSessionTitle(s.title) && !s.preview;
        if (!s.isSubagent && prev.isSubagent && isLazyStub && !s._nativeTopLevel) {
          s.isSubagent = true;
          if (!s.parentSessionId && prev.parentSessionId) {
            s.parentSessionId = prev.parentSessionId;
          }
        }
      }
      const annotated = annotateSessionsWithProjects(sortedList, projectsRaw);
      const changedItems = [];
      const seenIds = new Set();
      for (const s of annotated) {
        if (!s?.id) continue;
        seenIds.add(s.id);
        const prev = prevFingerprints.get(s.id);
        const curSourceMtime = Number(s.sourceMtimeMs ?? s.mtimeMs) || 0;
        const curSourceSize = Number(s.sourceSize ?? s._dshMeta?.size) || 0;
        const curMtime = Number(s.mtimeMs) || 0;
        if (
          !prev ||
          Math.abs(curSourceMtime - prev.sourceMtimeMs) > 0.5 ||
          (curSourceSize > 0 && prev.sourceSize > 0 && curSourceSize !== prev.sourceSize) ||
          (curSourceSize > 0 && prev.sourceSize === 0) ||
          Math.abs(curMtime - prev.mtimeMs) > 0.5 ||
          String(s.status || "ready") !== String(prev.status || "ready") ||
          String(s.title || "") !== String(prev.title || "") ||
          String(s.preview || "") !== String(prev.preview || "") ||
          String(s.projectKey || "") !== String(prev.projectKey || "") ||
          String(s.cwd || "") !== String(prev.cwd || "") ||
          Boolean(s.isSubagent) !== Boolean(prev.isSubagent) ||
          String(s.parentSessionId || "") !== String(prev.parentSessionId || "") ||
          Number(s.collabSummary?.runningSubagentCount || 0) !== Number(prev.runningSubagentCount || 0)
        ) {
          changedItems.push(s);
        }
      }
      const removedIds = [];
      for (const prevId of prevFingerprints.keys()) {
        if (!seenIds.has(prevId)) removedIds.push(prevId);
      }
      let didDbWrite = false;
      if (changedItems.length > 0) {
        const written = uiDb.upsertSessions(changedItems, { pruneIds: false });
        if (written > 0) didDbWrite = true;
      }
      if (removedIds.length > 0) {
        const deleted = uiDb.deleteSessions(removedIds);
        if (deleted > 0) didDbWrite = true;
      }
      const changed = didDbWrite;
      if (didDbWrite && Date.now() - lastWalMaintenanceAt >= WAL_CHECKPOINT_INTERVAL_MS) {
        lastWalMaintenanceAt = Date.now();
        try {
          uiDb.pruneCache?.();
          uiDb.checkpoint?.({ mode: "TRUNCATE", onlyIfDirty: true });
        } catch {}
      }
      for (let i = 0; i < sortedList.length; i += 1) {
        if (annotated[i]) {
          sortedList[i].projectKey = annotated[i].projectKey;
          sortedList[i].projectPath = annotated[i].projectPath;
          if (annotated[i].projectName) sortedList[i].projectName = annotated[i].projectName;
          if (annotated[i].isWorktree) sortedList[i].isWorktree = true;
          if (annotated[i].worktreeName) sortedList[i].worktreeName = annotated[i].worktreeName;
        }
      }
      lastCommittedBucketSig = rawBucketSig || "";
      snapshotCache = {
        at: Date.now(),
        stale: false,
        disabledSig,
        disabledSet,
        probes,
        probeMap,
        registered,
        byKey,
        sortedList,
        collabCtx,
        truncatedEngines,
        changedDuringSync: changed,
      };
      return snapshotCache;
    }

    snapshotCache = {
      at: Date.now(),
      stale: false,
      disabledSig,
      disabledSet,
      probes,
      probeMap,
      registered,
      byKey,
      sortedList,
      collabCtx,
      truncatedEngines,
      changedDuringSync: true,
    };
    return snapshotCache;
  }

  function scanDiskSessionsSnapshot({ forceProjects = false } = {}) {
    const { disabledSig, disabledSet } = resolveDisabledSpec();
    const { probes, probeMap } = resolveProbesForSync(disabledSet, { reuseCached: false });
    const registered = agentHub.store.listRegistered({});

    const engineBuckets = [
      ["antigravity", disabledSet.has("antigravity") ? [] : scanAntigravitySessions(homeDir, "")],
      ["codex", disabledSet.has("codex") ? [] : scanCodexSessions(homeDir, "")],
      ["claude", disabledSet.has("claude") ? [] : scanClaudeSessions(homeDir, "")],
      ["dsh", disabledSet.has("dsh") ? [] : scanDshSessions(homeDir, "")],
      ["opencode", disabledSet.has("opencode") ? [] : scanOpenCodeSessions(homeDir, "", { env: agentHub?.env })],
      ["mimo", disabledSet.has("mimo") ? [] : scanMiMoSessions(homeDir, "", { env: agentHub?.env })],
      ["zcode", disabledSet.has("zcode") ? [] : scanZCodeSessions(homeDir, "")],
      ["workbuddy", disabledSet.has("workbuddy") ? [] : scanWorkBuddySessions(homeDir)],
      ["gemini", disabledSet.has("gemini") ? [] : scanGeminiSessions(homeDir)],
      ["doubao", disabledSet.has("doubao") ? [] : scanDoubaoSessions(homeDir, "", { env: agentHub?.env })],
      ["cursor", disabledSet.has("cursor") ? [] : scanCursorSessions(homeDir, "", { env: agentHub?.env })],
      ["accio", disabledSet.has("accio") ? [] : scanAccioSessions(homeDir, "")],
      ["factory-droid", disabledSet.has("factory-droid") ? [] : scanFactorySessions(homeDir, "")],
      ["hermes", disabledSet.has("hermes") ? [] : scanHermesSessions(homeDir, "")],
      ["openclaw", disabledSet.has("openclaw") ? [] : scanOpenClawSessions(homeDir, "", { env: agentHub?.env })],
      ["moonclaw", disabledSet.has("moonclaw") ? [] : scanMoonClawSessions(homeDir, "", { env: agentHub?.env })],
      ["qoder", disabledSet.has("qoder") ? [] : scanQoderSessions(homeDir, "")],
      ["copaw", disabledSet.has("copaw") ? [] : scanCoPawSessions(homeDir, "")],
    ];
    const coveredBucketEngines = new Set(engineBuckets.map(([eng]) => eng));
    try {
      const ecoAgents = getCachedEcoAgents({ force: forceProjects });
      for (const ag of ecoAgents) {
        if (!ag?.engine || coveredBucketEngines.has(ag.engine) || disabledSet.has(ag.engine)) continue;
        coveredBucketEngines.add(ag.engine);
        const list = scanClawShellAndDesktopSessions(homeDir, ag.engine, { env: agentHub?.env });
        if (list.length > 0) engineBuckets.push([ag.engine, list]);
      }
    } catch {}

    return commitScannedEngineBuckets({
      engineBuckets,
      disabledSig,
      disabledSet,
      probes,
      probeMap,
      registered,
      forceProjects,
    });
  }

  let bgWorkerSeq = 0;
  let bgWorkerPendingCtx = null;

  function clearBgWorkerIdleTimer() {
    if (bgWorkerIdleTimer) {
      clearTimeout(bgWorkerIdleTimer);
      bgWorkerIdleTimer = null;
    }
  }

  function scheduleBgWorkerIdleTerminate() {
    clearBgWorkerIdleTimer();
    if (isClosed() || !bgWorker || bgSyncRunning || bgSyncPending || bgSyncTimer || !(workerIdleTtlMs > 0)) return;
    bgWorkerIdleTimer = setTimeout(() => {
      bgWorkerIdleTimer = null;
      if (isClosed() || !bgWorker || bgSyncRunning || bgSyncPending || bgSyncTimer) return;
      const idleWorker = bgWorker;
      bgWorker = null;
      try {
        const terminating = idleWorker.terminate();
        terminating?.catch?.(() => {});
      } catch {}
    }, workerIdleTtlMs);
    bgWorkerIdleTimer.unref?.();
  }

  function ensurePersistentBgWorker() {
    if (bgWorker) return bgWorker;
    const w = new Worker(SNAPSHOT_WORKER_URL, {
      workerData: { persistent: true },
    });
    w.unref?.();
    bgWorker = w;

    const finishActiveSync = () => {
      bgWorkerPendingCtx = null;
      bgSyncRunning = false;
      lastBgSyncFinishedAt = Date.now();
      if (bgSyncPending && !isClosed()) {
        const nextForceProjects = bgSyncPendingForceProjects;
        bgSyncPending = false;
        bgSyncPendingForceProjects = false;
        scheduleBackgroundSync({ forceProjects: nextForceProjects });
      } else {
        scheduleBgWorkerIdleTerminate();
      }
    };

    w.on("message", (msg) => {
      if (bgWorker !== w) return;
      const ctx = bgWorkerPendingCtx;
      if (!ctx || (msg?.seq && msg.seq !== ctx.seq)) return;
      if (isClosed() || !msg || !msg.ok || !Array.isArray(msg.engineBuckets)) {
        finishActiveSync();
        return;
      }
      try {
        if (Array.isArray(msg.ecoAgents)) {
          ecoCache = { at: Date.now(), agents: msg.ecoAgents };
        }
        const { probes, probeMap } = resolveProbesForSync(ctx.disabledSet, { reuseCached: true });
        const registered = agentHub.store.listRegistered({});
        const res = commitScannedEngineBuckets({
          engineBuckets: msg.engineBuckets,
          disabledSig: ctx.disabledSig,
          disabledSet: ctx.disabledSet,
          probes,
          probeMap,
          registered,
          projectsOverride: Array.isArray(msg.projectsRaw) ? msg.projectsRaw : null,
          forceProjects: false,
        });
        if (res?.changedDuringSync) {
          events.emit("change", { type: "sessions_updated", source: "background_sync", time: new Date().toISOString() });
        }
      } catch {
      } finally {
        finishActiveSync();
      }
    });

    const handleWorkerDown = () => {
      if (bgWorker !== w) return;
      bgWorker = null;
      clearBgWorkerIdleTimer();
      if (bgWorkerPendingCtx) finishActiveSync();
    };
    w.on("error", handleWorkerDown);
    w.on("exit", handleWorkerDown);
    return w;
  }

  function runBackgroundSyncWorker({ forceProjects = false } = {}) {
    if (isClosed() || !uiDb || bgSyncRunning) return;
    clearBgWorkerIdleTimer();
    bgSyncRunning = true;
    const { disabledList, disabledSig, disabledSet } = resolveDisabledSpec();
    const roots = Array.isArray(config.state.allowedRoots) ? config.state.allowedRoots : [];
    const rootsSig = roots.join("|");
    const needProjects =
      forceProjects ||
      !projectsCache ||
      projectsCache.rootsSig !== rootsSig ||
      Date.now() - projectsCache.at >= Math.floor(PROJECTS_CACHE_TTL_MS * 0.75);
    const cachedEcoAgents =
      !forceProjects && ecoCache && Date.now() - ecoCache.at < Math.floor(ECO_CACHE_TTL_MS * 0.75) ? ecoCache.agents : null;

    let w = null;
    try {
      w = ensurePersistentBgWorker();
      const seq = ++bgWorkerSeq;
      bgWorkerPendingCtx = { seq, disabledSig, disabledSet };
      w.postMessage({
        seq,
        homeDir,
        env: pickSerializableEnv(agentHub?.env || process.env),
        disabledList,
        allowedRoots: roots,
        registryDir: agentHub.store?.baseDir || "",
        includeProjects: needProjects,
        cachedEcoAgents,
      });
    } catch {
      if (bgWorker === w) bgWorker = null;
      clearBgWorkerIdleTimer();
      bgWorkerPendingCtx = null;
      bgSyncRunning = false;
      try {
        const res = scanDiskSessionsSnapshot({ forceProjects });
        lastBgSyncFinishedAt = Date.now();
        if (res?.changedDuringSync) {
          events.emit("change", { type: "sessions_updated", source: "background_sync", time: new Date().toISOString() });
        }
      } catch {}
    }
  }

  function scheduleBackgroundSync({ forceProjects = false, immediate = false } = {}) {
    if (isClosed() || !uiDb) return;
    if (bgSyncRunning) {
      bgSyncPending = true;
      if (forceProjects) bgSyncPendingForceProjects = true;
      return;
    }
    if (bgSyncTimer) {
      if (forceProjects) bgSyncPendingForceProjects = true;
      return;
    }
    const sinceLast = lastBgSyncFinishedAt > 0 ? Date.now() - lastBgSyncFinishedAt : Infinity;
    const delay = immediate ? 15 : Math.max(15, BG_SYNC_MIN_GAP_MS - sinceLast);
    bgSyncTimer = setTimeout(() => {
      bgSyncTimer = null;
      const runForceProjects = forceProjects || bgSyncPendingForceProjects;
      bgSyncPendingForceProjects = false;
      if (isClosed() || bgSyncRunning) return;
      if (canUseWorkerThread()) {
        runBackgroundSyncWorker({ forceProjects: runForceProjects });
        return;
      }
      bgSyncRunning = true;
      try {
        const res = scanDiskSessionsSnapshot({ forceProjects: runForceProjects });
        lastBgSyncFinishedAt = Date.now();
        if (res?.changedDuringSync) {
          events.emit("change", { type: "sessions_updated", source: "background_sync", time: new Date().toISOString() });
        }
      } catch {
      } finally {
        bgSyncRunning = false;
      }
    }, delay);
    bgSyncTimer.unref?.();
  }

  function syncKnownAcpOverlay(byKey, disabledSet, probeMap, registered) {
    const knownAcpList = (agentHub.acpManager?.listKnownSessions?.() || []).filter(
      (s) => !disabledSet.has(String(s.engine || "").toLowerCase())
    );
    if (knownAcpList.length === 0) return [];
    attachReplyCapabilities(knownAcpList, probeMap, registered);
    const doubaoAliasMap = buildDoubaoAcpAliasMap(byKey, knownAcpList);
    const updated = [];
    for (const ks of knownAcpList) {
      if (!ks?.id) continue;
      const ksStatus = normalizeKnownAcpSessionStatus(ks.status);
      const canonicalKey = doubaoAliasMap.get(ks.id) || ks.id;
      const cur = byKey.get(canonicalKey);
      if (cur) {
        foldDoubaoAcpIntoCanonical(cur, ks, ksStatus);
        if (canonicalKey !== ks.id && byKey.has(ks.id)) {
          byKey.delete(ks.id);
        }
        updated.push(cur);
      } else {
        const created = { ...ks, status: ksStatus };
        byKey.set(ks.id, created);
        updated.push(created);
      }
    }
    return updated;
  }

  function invalidateSnapshot({ includeProjects = false, refreshProbes = false } = {}) {
    if (includeProjects) projectsCache = null;
    if (uiDb && snapshotCache && snapshotCache.byKey) {
      try {
        if (refreshProbes) {
          const disabledSet = snapshotCache.disabledSet || getDisabledEnginesSet();
          const refreshed = resolveProbesForSync(disabledSet, { reuseCached: false });
          snapshotCache.probes = refreshed.probes;
          snapshotCache.probeMap = refreshed.probeMap;
          const allCached = Array.from(snapshotCache.byKey.values());
          attachReplyCapabilities(allCached, snapshotCache.probeMap, snapshotCache.registered || []);
        }
        const acpTouched = syncKnownAcpOverlay(
          snapshotCache.byKey,
          snapshotCache.disabledSet || new Set(),
          snapshotCache.probeMap,
          snapshotCache.registered || []
        );
        const activePlaceholderKeys = new Set();
        const taskTouched = applyTasksOverlay(snapshotCache.byKey, snapshotCache.probeMap, activePlaceholderKeys);
        const liveTouched =
          typeof applyLiveStatusOverlay === "function"
            ? applyLiveStatusOverlay(snapshotCache.byKey) || []
            : [];
        const touchedMap = new Map();
        for (const item of [...acpTouched, ...taskTouched, ...liveTouched]) {
          if (item?.id) touchedMap.set(item.id, item);
        }
        const touched = Array.from(touchedMap.values());
        const pruned = pruneEmptyVirtualShells(snapshotCache.byKey, activePlaceholderKeys);
        if (touched.length > 0 || pruned.length > 0) {
          const sortedList = Array.from(snapshotCache.byKey.values()).sort((a, b) => {
            const ra = sessionStatusSortRank(a.status);
            const rb = sessionStatusSortRank(b.status);
            if (ra !== rb) return ra - rb;
            return (b.mtimeMs || 0) - (a.mtimeMs || 0);
          });
          snapshotCache.sortedList = sortedList;
          if (touched.length > 0) {
            const projs = projectsCache?.projects || [];
            uiDb.upsertSessions(annotateSessionsWithProjects(touched, projs), { pruneIds: false });
          }
          if (pruned.length > 0) {
            uiDb.deleteSessions?.(pruned);
          }
        }
      } catch {}
      lastCommittedBucketSig = "";
      snapshotCache.stale = true;
      scheduleBackgroundSync({ forceProjects: includeProjects, immediate: true });
      return;
    }
    lastCommittedBucketSig = "";
    snapshotCache = null;
  }

  function applyLiveOverlayNow() {
    if (!snapshotCache || !snapshotCache.byKey || typeof applyLiveStatusOverlay !== "function") return false;
    try {
      const touched = applyLiveStatusOverlay(snapshotCache.byKey) || [];
      if (touched.length === 0) return false;
      lastCommittedBucketSig = "";
      snapshotCache.sortedList = Array.from(snapshotCache.byKey.values()).sort((a, b) => {
        const ra = sessionStatusSortRank(a.status);
        const rb = sessionStatusSortRank(b.status);
        if (ra !== rb) return ra - rb;
        return (b.mtimeMs || 0) - (a.mtimeMs || 0);
      });
      if (uiDb) {
        const projs = projectsCache?.projects || [];
        uiDb.upsertSessions(annotateSessionsWithProjects(touched, projs), { pruneIds: false });
      }
      return true;
    } catch {
      return false;
    }
  }

  let hadActiveFollowUpQueues = false;

  function getSnapshot({ force = false } = {}) {
    const { disabledSig, disabledSet } = resolveDisabledSpec();
    maybeTriggerDoubaoCliRefresh({ force, disabledSet });
    const nowMs = now();

    if (!force && snapshotCache && snapshotCache.disabledSig === disabledSig) {
      if (followUpQueues.size > 0 || hadActiveFollowUpQueues) {
        for (const [id, session] of snapshotCache.byKey.entries()) {
          session.queuedCount = followUpQueues.size > 0 ? (followUpQueues.get(id) || []).length : 0;
        }
        hadActiveFollowUpQueues = followUpQueues.size > 0;
      }
      const ttl = uiDb ? SNAPSHOT_FRESH_TTL_MS : SNAPSHOT_INMEM_TTL_MS;
      const isFresh = !snapshotCache.stale && nowMs - snapshotCache.at < ttl;
      if (isFresh) {
        return snapshotCache;
      }
      if (uiDb) {
        // Stale-while-revalidate: serve immediately (< 1ms) and refresh off-thread in background.
        try {
          syncKnownAcpOverlay(
            snapshotCache.byKey,
            disabledSet,
            snapshotCache.probeMap,
            snapshotCache.registered || []
          );
          applyTasksOverlay(snapshotCache.byKey, snapshotCache.probeMap);
          const liveTouched =
            typeof applyLiveStatusOverlay === "function"
              ? applyLiveStatusOverlay(snapshotCache.byKey) || []
              : [];
          if (liveTouched.length > 0) {
            snapshotCache.sortedList = Array.from(snapshotCache.byKey.values()).sort((a, b) => {
              const ra = sessionStatusSortRank(a.status);
              const rb = sessionStatusSortRank(b.status);
              if (ra !== rb) return ra - rb;
              return (b.mtimeMs || 0) - (a.mtimeMs || 0);
            });
            const projs = projectsCache?.projects || [];
            uiDb.upsertSessions(annotateSessionsWithProjects(liveTouched, projs), { pruneIds: false });
          }
        } catch {}
        scheduleBackgroundSync({ forceProjects: false });
        return snapshotCache;
      }
    }

    if (!force && !snapshotCache && uiDb && uiDb.countSessions() > 0) {
      const { probes, probeMap } = resolveProbesForSync(disabledSet, { reuseCached: false });
      const registered = agentHub.store.listRegistered({});
      const cachedRows = uiDb.getAllSessions().filter((s) => !disabledSet.has(String(s.engine || "").toLowerCase()));

      attachReplyCapabilities(cachedRows, probeMap, registered);
      const byKey = new Map();
      const staleCachedIds = [];
      for (const s of cachedRows) {
        if (!s?.id || byKey.has(s.id)) continue;
        if (!hasSessionDiskBacking(s) && !isActiveTaskStatus(s.status)) {
          staleCachedIds.push(s.id);
          continue;
        }
        byKey.set(s.id, s);
      }
      const knownAcpList = (agentHub.acpManager?.listKnownSessions?.() || []).filter(
        (s) => !disabledSet.has(String(s.engine || "").toLowerCase())
      );
      if (knownAcpList.length > 0) {
        attachReplyCapabilities(knownAcpList, probeMap, registered);
        const doubaoAliasMap = buildDoubaoAcpAliasMap(byKey, knownAcpList);
        for (const ks of knownAcpList) {
          if (!ks?.id) continue;
          const ksStatus = normalizeKnownAcpSessionStatus(ks.status);
          const canonicalKey = doubaoAliasMap.get(ks.id) || ks.id;
          const cur = byKey.get(canonicalKey);
          if (cur) {
            foldDoubaoAcpIntoCanonical(cur, ks, ksStatus);
            if (canonicalKey !== ks.id && byKey.has(ks.id)) {
              byKey.delete(ks.id);
            }
          } else {
            byKey.set(ks.id, { ...ks, status: ksStatus });
          }
        }
      }
      const doubaoCliList = getDoubaoProviderSessions(disabledSet);
      if (doubaoCliList.length > 0) {
        attachReplyCapabilities(doubaoCliList, probeMap, registered);
        for (const ds of doubaoCliList) {
          if (!ds?.id) continue;
          const cur = byKey.get(ds.id);
          if (!cur) {
            byKey.set(ds.id, ds);
          } else {
            if ((!cur.title || isFallbackSessionTitle(cur.title)) && ds.title && !isFallbackSessionTitle(ds.title)) {
              cur.title = ds.title;
            }
            if (!cur.cwd && ds.cwd) cur.cwd = ds.cwd;
            if (!cur.preview && ds.preview) cur.preview = ds.preview;
            if (!cur.source && ds.source) cur.source = ds.source;
          }
        }
      }
      const activePlaceholderKeys = new Set();
      const touchedTasks = applyTasksOverlay(byKey, probeMap, activePlaceholderKeys);
      let touchedLive = [];
      if (typeof applyLiveStatusOverlay === "function") {
        try {
          touchedLive = applyLiveStatusOverlay(byKey) || [];
        } catch {}
      }
      const touchedMap = new Map();
      for (const item of [...touchedTasks, ...touchedLive]) {
        if (item?.id) touchedMap.set(item.id, item);
      }
      const touchedForDb = Array.from(touchedMap.values());
      const prunedOverlayIds = pruneEmptyVirtualShells(byKey, activePlaceholderKeys);
      const allPrunedIds = [...staleCachedIds, ...prunedOverlayIds];
      const sortedList = Array.from(byKey.values()).sort((a, b) => {
        if (a.status === "running" && b.status !== "running") return -1;
        if (b.status === "running" && a.status !== "running") return 1;
        return (b.mtimeMs || 0) - (a.mtimeMs || 0);
      });
      const collabCtx = applyCollabSummariesToList(sortedList, registered);
      if (allPrunedIds.length > 0) {
        uiDb.deleteSessions?.(allPrunedIds);
      }
      if (touchedForDb.length > 0) {
        const projectsForTouched = getCachedProjects(cachedRows);
        uiDb.upsertSessions(annotateSessionsWithProjects(touchedForDb, projectsForTouched), { pruneIds: false });
      }
      snapshotCache = {
        at: Date.now(),
        stale: false,
        disabledSig,
        disabledSet,
        probes,
        probeMap,
        registered,
        byKey,
        sortedList,
        collabCtx,
        fromColdCache: true,
      };
      scheduleBackgroundSync({ immediate: true });
      return snapshotCache;
    }

    return scanDiskSessionsSnapshot({ forceProjects: force });
  }

  function hasSnapshotCache() {
    return Boolean(snapshotCache);
  }

  function hasActiveSessions() {
    if (!snapshotCache) {
      if (agentHub.store.hasActiveTasks) return agentHub.store.hasActiveTasks(40);
      for (const t of agentHub.store.listTasks({ limit: 40 })) {
        if (t.status === "working" || t.status === "input_required") return true;
      }
      return false;
    }
    return Boolean(snapshotCache.sortedList?.some((s) => s.status === "running" || s.status === "waiting"));
  }

  function stopBackgroundSync() {
    bgSyncPending = false;
    bgSyncPendingForceProjects = false;
    clearBgWorkerIdleTimer();
    if (bgSyncTimer) {
      clearTimeout(bgSyncTimer);
      bgSyncTimer = null;
    }
    bgWorkerPendingCtx = null;
    if (bgWorker) {
      const w = bgWorker;
      bgWorker = null;
      bgSyncRunning = false;
      try {
        const terminating = w.terminate();
        terminating?.catch?.(() => {});
      } catch {}
    }
  }

  function getCachedSnapshot() {
    return snapshotCache;
  }

  return {
    invalidateSnapshot,
    applyLiveOverlayNow,
    getCachedProjects,
    getSnapshot,
    getCachedSnapshot,
    scheduleBackgroundSync,
    hasSnapshotCache,
    hasActiveSessions,
    stopBackgroundSync,
  };
}
