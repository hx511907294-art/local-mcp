import { annotateSessionsWithProjects } from "../session-index.js";
import { stripTimelineStepPayloads } from "../step-details.js";
import {
  attachReplyCapabilities,
  buildAcpRawItems,
  buildDetailVersion,
  extractCollabSummaryFromTimeline,
  getTasksGroupedBySession,
  loadFullParsedDetailByEngine,
  mergeCollabSummaries,
  resolveSessionTaskCalibration,
  resolveSourceFingerprint,
  stripInternalSession,
} from "./controller-helpers.js";
import { TURNS_PARSER_VERSION, foldTimelineItems, sliceTurnsPageInMemory } from "./io-cache.js";

export function createDetailLoader({
  agentHub,
  homeDir,
  uiDb,
  stepDetailStore,
  followUpQueues,
  discoveredCollabHints,
  snapshotStore,
  scheduleTaskInspectReconcile,
}) {
  function loadSingleSessionDetail(
    id,
    snap,
    { before = 0, limit = 30, version = "", includeStepDetails = false, bypassTurnCache = false } = {}
  ) {
    const cleanId = String(id || "").trim();
    if (!cleanId) return { session: null, unchanged: false };
    const existing = snap.byKey.get(cleanId) || uiDb?.getSession(cleanId) || null;
    const colonIdx = cleanId.indexOf(":");
    const engine = existing?.engine || (colonIdx > 0 ? cleanId.slice(0, colonIdx) : "");
    const sid = existing?.sessionId || (colonIdx > 0 ? cleanId.slice(colonIdx + 1) : cleanId);
    const collabCtx = snap.collabCtx || null;
    const q = followUpQueues.get(cleanId) || [];

    // 1. Live active task (ACP or streaming task output), calibrated consistently with list overlay
    if (existing?.activeTaskId) {
      const grouped = getTasksGroupedBySession(agentHub);
      const tasksForKey = grouped.get(cleanId) || [];
      const cal = tasksForKey.length
        ? resolveSessionTaskCalibration(agentHub, scheduleTaskInspectReconcile, tasksForKey, snap.probeMap.get(engine), existing)
        : null;
      const task = cal?.authTask || agentHub.store.getTask(existing.activeTaskId);
      if (task) {
        const mergedLive = {
          ...existing,
          ...(cal
            ? {
                status: cal.effStatus,
                activeTaskId: task.taskId,
                canStop: cal.canStop,
                pendingPermission: cal.pendingPermission,
                pendingQuestion: cal.effStatus === "waiting" ? existing.pendingQuestion ?? null : null,
              }
            : {}),
          queuedCount: q.length,
          queuedItems: q,
        };
        attachReplyCapabilities([mergedLive], snap.probeMap, snap.registered);
        let liveTimeline = null;
        const acpTimeline = agentHub.acpManager?.readTaskTimeline?.(task.taskId);
        if (acpTimeline?.items?.length) {
          const acpRaw = buildAcpRawItems(acpTimeline, task.cwd || mergedLive.cwd || "");
          if (acpRaw) {
            liveTimeline = foldTimelineItems(acpRaw, {
              maxItems: 0,
              sessionStatus: mergedLive.status,
              cwd: task.cwd || mergedLive.cwd || "",
              collabCtx,
              currentSessionId: cleanId,
            });
          }
        }
        if (
          (!liveTimeline || liveTimeline.length === 0) &&
          (mergedLive.status === "running" || mergedLive.status === "waiting")
        ) {
          const out = agentHub.store.readTaskOutput(task.taskId, { cursor: 0, maxChars: 8000 });
          const items = [];
          if (task.prompt) items.push({ kind: "user", text: task.prompt, time: task.createdAt });
          const outText = out?.text || out?.chunk || task.result?.summary || "";
          if (outText) items.push({ kind: "assistant", text: outText, time: task.lastUpdatedAt || "" });
          liveTimeline = foldTimelineItems(items, {
            maxItems: 0,
            sessionStatus: mergedLive.status,
            cwd: task.cwd || mergedLive.cwd || "",
            collabCtx,
            currentSessionId: cleanId,
          });
        }
        if (Array.isArray(liveTimeline) && liveTimeline.length > 0) {
          const { timeline: slimLive, detailsByStepId } = stripTimelineStepPayloads(liveTimeline);
          const liveVer = buildDetailVersion(
            mergedLive,
            liveTimeline.length,
            Date.parse(task.lastUpdatedAt || "") || mergedLive.mtimeMs,
            liveTimeline.length
          );
          stepDetailStore.saveSessionSteps(cleanId, liveVer, detailsByStepId);
          if (!includeStepDetails && version && !before && version === liveVer) {
            return { unchanged: true, version: liveVer, id: cleanId, session: null };
          }
          const page = sliceTurnsPageInMemory(includeStepDetails ? liveTimeline : slimLive, { before, limit });
          return {
            unchanged: false,
            session: {
              ...stripInternalSession(mergedLive),
              ...page,
              version: liveVer,
            },
          };
        }
      }
    }

    // 2. Fast SQLite turn cache check by (source_mtime_ms, source_size)
    const fp = resolveSourceFingerprint(homeDir, engine, sid, existing);
    if (
      !includeStepDetails &&
      !bypassTurnCache &&
      uiDb &&
      existing &&
      uiDb.hasValidTurns(cleanId, fp.mtimeMs, fp.size, TURNS_PARSER_VERSION)
    ) {
      const dbRow = uiDb.getSession(cleanId) || existing;
      const mergedStatus = existing.status || dbRow.status;
      const merged = {
        ...existing,
        ...dbRow,
        status: mergedStatus,
        activeTaskId: existing.activeTaskId || dbRow.activeTaskId,
        pendingPermission: existing.pendingPermission ?? dbRow.pendingPermission ?? null,
        pendingQuestion: mergedStatus === "waiting" ? existing.pendingQuestion ?? dbRow.pendingQuestion ?? null : null,
        canStop: Boolean(
          (mergedStatus === "running" || (mergedStatus === "waiting" && engine === "antigravity")) &&
            (existing.canStop || dbRow.canStop || (mergedStatus === "waiting" && engine === "antigravity"))
        ),
        queuedCount: q.length,
        queuedItems: q,
      };
      attachReplyCapabilities([merged], snap.probeMap, snap.registered);
      const curVer = buildDetailVersion(merged, dbRow.totalTurns || 0, fp.mtimeMs, fp.size);
      if (version && !before && version === curVer) {
        return { unchanged: true, version: curVer, id: cleanId, session: null };
      }
      const page = uiDb.getSessionTurnsPage(cleanId, { before, limit });
      return {
        unchanged: false,
        session: {
          ...stripInternalSession(merged),
          ...page,
          version: curVer,
        },
      };
    }

    // 3. Cache miss or source updated -> full streaming parse & persist slim turns + lazy step details
    const detailed = loadFullParsedDetailByEngine(homeDir, engine, sid, existing, { collabCtx });
    const merged = detailed && existing
      ? {
          ...existing,
          ...detailed,
          title: detailed.title || existing.title,
          cwd: detailed.cwd || existing.cwd,
          projectName: detailed.projectName || existing.projectName,
          usage: detailed.usage || existing.usage,
          activeTaskId: existing.activeTaskId || detailed.activeTaskId,
          transport: existing.transport || detailed.transport,
          pendingPermission: existing.pendingPermission ?? detailed.pendingPermission ?? null,
          pendingQuestion: detailed.status === "waiting" ? detailed.pendingQuestion ?? existing.pendingQuestion ?? null : null,
          canStop: Boolean(detailed.canStop || (detailed.status === "running" && existing.canStop)),
        }
      : detailed || (existing ? { ...existing } : null);

    if (!merged) return { session: null, unchanged: false };
    const tasksForDetail = getTasksGroupedBySession(agentHub).get(cleanId);
    if (tasksForDetail?.length) {
      const cal = resolveSessionTaskCalibration(agentHub, scheduleTaskInspectReconcile, tasksForDetail, snap.probeMap.get(engine), merged);
      if (cal) {
        merged.status = cal.effStatus;
        merged.activeTaskId = cal.authTask.taskId;
        merged.canStop = cal.canStop;
        merged.pendingPermission = cal.pendingPermission;
        if (cal.effStatus !== "waiting") {
          merged.pendingQuestion = null;
        }
      }
    }
    attachReplyCapabilities([merged], snap.probeMap, snap.registered);
    merged.queuedCount = q.length;
    merged.queuedItems = q;

    const fullTimeline = Array.isArray(merged.timeline) ? merged.timeline : [];
    const { timeline: slimTimeline, detailsByStepId } = stripTimelineStepPayloads(fullTimeline);
    const effMtime = Number(merged.sourceMtimeMs || fp.mtimeMs || merged.mtimeMs) || 0;
    const effSize = Number(merged.sourceSize ?? fp.size) || 0;
    const curVer = buildDetailVersion(merged, fullTimeline.length, effMtime, effSize);
    stepDetailStore.saveSessionSteps(cleanId, curVer, detailsByStepId);

    const hintCollab = extractCollabSummaryFromTimeline(slimTimeline);
    if (hintCollab) {
      discoveredCollabHints.set(cleanId, hintCollab);
      merged.collabSummary = mergeCollabSummaries(merged.collabSummary, hintCollab);
      if (existing) existing.collabSummary = merged.collabSummary;
    }

    if (uiDb) {
      const projectsRaw = snapshotStore.getCachedProjects(snap.sortedList);
      const [annotated] = annotateSessionsWithProjects([merged], projectsRaw);
      uiDb.saveSessionTurns(cleanId, {
        sessionObj: annotated || merged,
        turns: slimTimeline,
        sourceMtimeMs: effMtime,
        sourceSize: effSize,
        parserVer: TURNS_PARSER_VERSION,
        usage: merged.usage,
        title: merged.title,
        preview: merged.preview,
        status: merged.status,
      });
      if (!includeStepDetails && version && !before && version === curVer) {
        return { unchanged: true, version: curVer, id: cleanId, session: null };
      }
      const page = includeStepDetails
        ? sliceTurnsPageInMemory(fullTimeline, { before, limit })
        : uiDb.getSessionTurnsPage(cleanId, { before, limit });
      return {
        unchanged: false,
        session: {
          ...stripInternalSession(merged),
          ...page,
          version: curVer,
        },
      };
    }

    const page = sliceTurnsPageInMemory(includeStepDetails ? fullTimeline : slimTimeline, { before, limit });
    return {
      unchanged: false,
      session: {
        ...stripInternalSession(merged),
        ...page,
        version: curVer,
      },
    };
  }

  function getSessionStepDetail(id, stepId) {
    const cleanId = String(id || "").trim();
    const cleanStepId = String(stepId || "").trim();
    if (!cleanId || !cleanStepId) return null;
    const snap = snapshotStore.getSnapshot();
    const existing = snap.byKey.get(cleanId) || uiDb?.getSession(cleanId) || null;
    const colonIdx = cleanId.indexOf(":");
    const engine = existing?.engine || (colonIdx > 0 ? cleanId.slice(0, colonIdx) : "");
    const sid = existing?.sessionId || (colonIdx > 0 ? cleanId.slice(colonIdx + 1) : cleanId);
    const canTrustCached = Boolean(existing && existing.status !== "running" && existing.status !== "waiting");
    if (canTrustCached) {
      const fp = resolveSourceFingerprint(homeDir, engine, sid, existing);
      const effMtime = Math.round(Number(fp.mtimeMs || existing.sourceMtimeMs || existing.mtimeMs || 0));
      const effSize = Number(fp.size ?? existing.sourceSize ?? 0);
      const expectedPrefix = `${effMtime}:${effSize}:`;
      const cachedVer = stepDetailStore.getSessionVersion(cleanId);
      if (cachedVer && cachedVer.startsWith(expectedPrefix)) {
        const hit = stepDetailStore.getStepDetail(cleanId, cleanStepId, cachedVer);
        if (hit) {
          return { sessionId: cleanId, step: hit };
        }
      }
    }
    const loaded = loadSingleSessionDetail(cleanId, snap, { bypassTurnCache: true });
    const ver = loaded?.session?.version || loaded?.version || "";
    if (!ver) return null;
    const after = stepDetailStore.getStepDetail(cleanId, cleanStepId, ver);
    return after ? { sessionId: cleanId, step: after } : null;
  }

  return {
    loadSingleSessionDetail,
    getSessionStepDetail,
  };
}
