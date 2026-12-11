import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);

let cachedSqliteModule;
function getSqliteSync() {
  if (cachedSqliteModule !== undefined) return cachedSqliteModule;
  try {
    cachedSqliteModule = require("node:sqlite");
  } catch {
    cachedSqliteModule = null;
  }
  return cachedSqliteModule;
}

const THINKING_INLINE_LIMIT = 180;
const COMMENTARY_INLINE_LIMIT = 600;

/**
 * Strip heavyweight input/output/diff/events payloads from a timeline while extracting
 * a stepId -> full-detail map for lazy on-demand fetching.
 */
export function stripTimelineStepPayloads(timeline) {
  const detailsByStepId = new Map();
  const list = Array.isArray(timeline) ? timeline : [];

  const slimTimeline = list.map((item) => {
    if (!item || item.kind !== "process_group") return item;
    const isSettledGroup = Boolean(item.settled && !item.active);
    const steps = Array.isArray(item.steps) ? item.steps : [];
    const slimSteps = steps.map((step) => {
      if (!step) return step;
      const stepId = String(step.stepId || step.id || "");

      if (step.stepKind === "thinking") {
        const fullText = String(step.text || "");
        const payloadBytes = Buffer.byteLength(fullText, "utf8");
        const inlineLimit = isSettledGroup ? 0 : THINKING_INLINE_LIMIT;
        const preview = step.preview || fullText.slice(0, 120);
        const keepInline = !isSettledGroup && fullText.length <= inlineLimit;
        if (stepId && fullText) {
          detailsByStepId.set(stepId, {
            stepId,
            stepKind: "thinking",
            text: fullText,
            payloadBytes,
          });
        }
        return {
          stepKind: "thinking",
          stepId,
          preview,
          ...(keepInline ? { text: fullText } : {}),
          hasDetail: Boolean(fullText && (!keepInline || fullText.length > String(preview || "").length)),
          payloadBytes,
          time: step.time || "",
        };
      }

      if (step.stepKind === "commentary") {
        const fullText = String(step.text || "");
        const payloadBytes = Buffer.byteLength(fullText, "utf8");
        const inlineLimit = isSettledGroup ? 200 : COMMENTARY_INLINE_LIMIT;
        const previewCap = isSettledGroup ? 240 : 520;
        const minNlBreak = isSettledGroup ? 90 : 180;
        const isLarge = fullText.length > inlineLimit;
        let excerpt = fullText.slice(0, previewCap);
        if (fullText.length > previewCap) {
          const lastNl = excerpt.lastIndexOf("\n");
          if (lastNl > minNlBreak) excerpt = excerpt.slice(0, lastNl);
          const fenceCount = (excerpt.match(/```/g) || []).length;
          if (fenceCount % 2 === 1) excerpt += "\n```";
        }
        if (stepId && fullText) {
          detailsByStepId.set(stepId, {
            stepId,
            stepKind: "commentary",
            text: fullText,
            payloadBytes,
          });
        }
        return {
          stepKind: "commentary",
          stepId,
          preview: excerpt,
          ...(isLarge ? {} : { text: fullText }),
          hasDetail: Boolean(isLarge),
          payloadBytes,
          time: step.time || "",
        };
      }

      if (step.stepKind === "collab") {
        const rawCollab = step.collab || {};
        const events = Array.isArray(rawCollab.events) ? rawCollab.events : [];
        const payloadBytes =
          Number.isFinite(step.payloadBytes) && step.payloadBytes >= 0
            ? step.payloadBytes
            : Buffer.byteLength(JSON.stringify(events), "utf8");
        const hasDetail = events.length > 0;
        if (stepId && hasDetail) {
          detailsByStepId.set(stepId, {
            stepId,
            stepKind: "collab",
            name: step.name || "agent_collab",
            canonicalName: step.canonicalName || "agent_collab",
            category: step.category || "agent",
            durationMs: Number(step.durationMs || 0),
            status: step.status || "ok",
            collab: {
              direction: rawCollab.direction || "outbound",
              peerId: rawCollab.peerId || "",
              peerSessionId: rawCollab.peerSessionId || "",
              peerEngine: rawCollab.peerEngine || "",
              peerTitle: rawCollab.peerTitle || "",
              taskId: rawCollab.taskId || "",
              canNavigate: Boolean(rawCollab.canNavigate),
              callCount: Number(rawCollab.callCount || events.length),
            },
            events,
            payloadBytes,
          });
        }
        const { events: _omittedEvents, ...slimCollab } = rawCollab;
        return {
          stepKind: "collab",
          stepId,
          id: step.id || stepId,
          name: step.name || "agent_collab",
          canonicalName: step.canonicalName || "agent_collab",
          category: step.category || "agent",
          variant: step.variant || "agent",
          title: step.title || slimCollab.peerTitle || "",
          target: step.target || slimCollab.peerTitle || "",
          summary: step.summary || slimCollab.peerTitle || "",
          suffix: step.suffix || "",
          stats: step.stats || {},
          durationMs: Number(step.durationMs || 0),
          status: step.status || "ok",
          ...(step.recovered ? { recovered: true } : {}),
          hasDetail,
          payloadBytes,
          collab: slimCollab,
          time: step.time || "",
        };
      }

      // Standard tool step: strip inputPreview & outputPreview while keeping lightweight metadata
      const inputPreview = String(step.inputPreview || "");
      const outputPreview = String(step.outputPreview || "");
      const payloadBytes =
        Buffer.byteLength(inputPreview, "utf8") + Buffer.byteLength(outputPreview, "utf8");
      const hasDetail = Boolean(inputPreview || outputPreview);

      if (stepId && hasDetail) {
        detailsByStepId.set(stepId, {
          stepId,
          stepKind: "tool",
          name: step.name || "tool",
          canonicalName: step.canonicalName || step.name || "tool",
          category: step.category || step.variant || "others",
          variant: step.variant || step.category || "others",
          title: step.title || step.name || "",
          target: step.target || step.summary || "",
          isDiff: Boolean(step.isDiff),
          diffAdded: Number(step.diffAdded || 0),
          diffRemoved: Number(step.diffRemoved || 0),
          exitCode: step.exitCode ?? null,
          durationMs: Number(step.durationMs || 0),
          status: step.status || "ok",
          ...(step.openFilePath ? { openFilePath: step.openFilePath } : {}),
          inputPreview,
          outputPreview,
          payloadBytes,
        });
      }

      const hasStats = step.stats && typeof step.stats === "object" && Object.keys(step.stats).length > 0;
      return {
        stepKind: "tool",
        stepId,
        id: step.id || stepId,
        name: step.name || "tool",
        canonicalName: step.canonicalName || step.name || "tool",
        category: step.category || step.variant || "others",
        variant: step.variant || step.category || "others",
        title: step.title || step.name || "",
        target: step.target || step.summary || "",
        summary: step.summary || step.target || step.name || "",
        ...(step.suffix ? { suffix: step.suffix } : {}),
        ...(hasStats ? { stats: step.stats } : {}),
        ...(step.openFilePath ? { openFilePath: step.openFilePath } : {}),
        ...(Number(step.diffAdded || 0) > 0 ? { diffAdded: Number(step.diffAdded) } : {}),
        ...(Number(step.diffRemoved || 0) > 0 ? { diffRemoved: Number(step.diffRemoved) } : {}),
        ...(step.exitCode !== null && step.exitCode !== undefined ? { exitCode: step.exitCode } : {}),
        durationMs: Number(step.durationMs || 0),
        status: step.status || "ok",
        ...(step.recovered ? { recovered: true } : {}),
        ...(step.isDiff ? { isDiff: true } : {}),
        hasDetail,
        payloadBytes,
        time: step.time || "",
      };
    });

    const { tools: _omitTools, ...restGroup } = item;
    return {
      ...restGroup,
      steps: slimSteps,
    };
  });

  return { timeline: slimTimeline, detailsByStepId };
}

/**
 * Memory LRU + optional SQLite WAL cache for step details.
 * Opens and closes file-backed SQLite handles per cold-storage operation so Windows temp cleanups never hit EBUSY.
 */
export function createStepDetailStore({ dbPath = "", maxMemorySessions = 160 } = {}) {
  const memCache = new Map(); // sessionId -> { version, steps: Map<stepId, object> }
  let inMemoryDb = null; // Kept only if dbPath === ":memory:"
  let schemaReady = false;
  let closed = false;

  function withDb(fn) {
    if (closed || !dbPath) return undefined;
    const sqlite = getSqliteSync();
    if (!sqlite?.DatabaseSync) return undefined;

    if (dbPath === ":memory:") {
      if (!inMemoryDb) {
        inMemoryDb = new sqlite.DatabaseSync(":memory:");
        inMemoryDb.exec(`
          CREATE TABLE IF NOT EXISTS step_details (
            session_id TEXT NOT NULL,
            step_id TEXT NOT NULL,
            version TEXT NOT NULL DEFAULT '',
            detail_json TEXT NOT NULL,
            updated_at INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (session_id, step_id)
          ) WITHOUT ROWID;
        `);
      }
      try {
        return fn(inMemoryDb);
      } catch {
        return undefined;
      }
    }

    let db = null;
    try {
      mkdirSync(path.dirname(dbPath), { recursive: true });
      db = new sqlite.DatabaseSync(dbPath);
      db.exec("PRAGMA busy_timeout = 3000;");
      if (!schemaReady) {
        db.exec(`
          PRAGMA synchronous = NORMAL;
          CREATE TABLE IF NOT EXISTS step_details (
            session_id TEXT NOT NULL,
            step_id TEXT NOT NULL,
            version TEXT NOT NULL DEFAULT '',
            detail_json TEXT NOT NULL,
            updated_at INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (session_id, step_id)
          ) WITHOUT ROWID;
        `);
        schemaReady = true;
      }
      return fn(db);
    } catch {
      return undefined;
    } finally {
      if (db) {
        try {
          db.close();
        } catch {}
      }
    }
  }

  function touchMemoryEntry(sessionId, entry) {
    if (memCache.has(sessionId)) {
      memCache.delete(sessionId);
    }
    memCache.set(sessionId, entry);
    while (memCache.size > maxMemorySessions) {
      const oldestKey = memCache.keys().next().value;
      if (oldestKey === undefined) break;
      memCache.delete(oldestKey);
    }
  }

  function saveSessionSteps(sessionId, version, detailsByStepId) {
    if (closed || !sessionId || !(detailsByStepId instanceof Map)) return;
    const verStr = String(version || "");
    const existing = memCache.get(sessionId);
    if (existing && verStr && existing.version === verStr && existing.steps.size === detailsByStepId.size) {
      touchMemoryEntry(sessionId, existing);
      return;
    }

    const cloned = new Map(detailsByStepId);
    touchMemoryEntry(sessionId, { version: verStr, steps: cloned });

    if (!dbPath || cloned.size === 0) return;
    withDb((sqlDb) => {
      if (verStr) {
        const row = sqlDb.prepare("SELECT version FROM step_details WHERE session_id = ? LIMIT 1").get(sessionId);
        if (row && row.version === verStr) return;
      }
      const now = Date.now();
      const stmtDel = sqlDb.prepare("DELETE FROM step_details WHERE session_id = ?");
      const stmtIns = sqlDb.prepare(
        "INSERT OR REPLACE INTO step_details (session_id, step_id, version, detail_json, updated_at) VALUES (?, ?, ?, ?, ?)"
      );
      sqlDb.exec("BEGIN IMMEDIATE");
      try {
        stmtDel.run(sessionId);
        for (const [sid, detail] of cloned.entries()) {
          stmtIns.run(sessionId, sid, verStr, JSON.stringify(detail), now);
        }
        sqlDb.exec("COMMIT");
      } catch {
        try {
          sqlDb.exec("ROLLBACK");
        } catch {}
      }
    });
  }

  function getStepDetail(sessionId, stepId, expectedVersion = "") {
    if (closed || !sessionId || !stepId) return null;
    const verStr = String(expectedVersion || "");

    const mem = memCache.get(sessionId);
    if (mem && (!verStr || !mem.version || mem.version === verStr)) {
      const hit = mem.steps.get(stepId);
      if (hit) {
        touchMemoryEntry(sessionId, mem);
        return { ...hit, cached: "memory" };
      }
    }

    if (dbPath) {
      const hit = withDb((sqlDb) => {
        const row = sqlDb
          .prepare("SELECT version, detail_json FROM step_details WHERE session_id = ? AND step_id = ?")
          .get(sessionId, stepId);
        if (!row || (verStr && row.version && row.version !== verStr)) return null;
        const parsed = JSON.parse(row.detail_json);
        return parsed && typeof parsed === "object" ? { parsed, version: row.version } : null;
      });
      if (hit?.parsed) {
        const bucket = memCache.get(sessionId) || { version: hit.version || verStr, steps: new Map() };
        if (verStr && bucket.version && bucket.version !== verStr) {
          bucket.version = hit.version || verStr;
          bucket.steps.clear();
        }
        bucket.steps.set(stepId, hit.parsed);
        touchMemoryEntry(sessionId, bucket);
        return { ...hit.parsed, cached: "sqlite" };
      }
    }

    return null;
  }

  function getSessionVersion(sessionId) {
    if (closed || !sessionId) return "";
    const mem = memCache.get(sessionId);
    if (mem?.version) return mem.version;
    if (dbPath) {
      const ver = withDb((sqlDb) => {
        const row = sqlDb.prepare("SELECT version FROM step_details WHERE session_id = ? LIMIT 1").get(sessionId);
        return String(row?.version || "");
      });
      if (ver) return ver;
    }
    return "";
  }

  function clearSession(sessionId) {
    if (!sessionId) return;
    memCache.delete(sessionId);
    if (dbPath) {
      withDb((sqlDb) => {
        sqlDb.prepare("DELETE FROM step_details WHERE session_id = ?").run(sessionId);
      });
    }
  }

  function close() {
    if (closed) return;
    closed = true;
    memCache.clear();
    if (inMemoryDb) {
      try {
        inMemoryDb.close();
      } catch {}
      inMemoryDb = null;
    }
  }

  return {
    saveSessionSteps,
    getStepDetail,
    getSessionVersion,
    clearSession,
    close,
  };
}
