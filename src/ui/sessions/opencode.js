import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

import {
  MAX_SESSIONS_PER_ENGINE,
  buildSessionSummary,
  foldTimelineItems,
  normalizeToolStep,
  stripInjectedXml,
  summarizeTitle,
} from "./io-cache.js";

export function loadOpenCodeSessionDetail(homeDir, sessionId, existingMeta = null, { collabCtx = null } = {}) {
  const storageRoot = path.join(homeDir, ".local", "share", "opencode", "storage");
  const msgDir = path.join(storageRoot, "message", sessionId);
  const cwd = existingMeta?.cwd || "";
  const title = existingMeta?.title || `OpenCode ${sessionId.slice(0, 8)}`;
  const mtimeMs = existingMeta?.mtimeMs || 0;
  let preview = "";
  let model = "";
  let contextTokens = 0;
  const rawItems = [];

  let parseWarnings = 0;
  if (existsSync(msgDir)) {
    try {
      const msgFiles = readdirSync(msgDir)
        .filter((x) => x.endsWith(".json"))
        .map((x) => {
          try {
            return JSON.parse(readFileSync(path.join(msgDir, x), "utf8"));
          } catch {
            parseWarnings += 1;
            return null;
          }
        })
        .filter(Boolean)
        .sort((a, b) => (Number(a.time?.created) || 0) - (Number(b.time?.created) || 0));
      for (const msg of msgFiles) {
        if (msg.modelID || msg.model?.modelID) model = String(msg.modelID || msg.model?.modelID);
        const tokIn = Number(msg.tokens?.input || 0) + Number(msg.tokens?.cache?.read || 0);
        if (tokIn > 0) contextTokens = tokIn;
        const role = msg.role === "user" ? "user" : "assistant";
        const t = msg.time?.created ? new Date(msg.time.created).toISOString() : "";
        const partDir = path.join(storageRoot, "part", String(msg.id || ""));
        if (!existsSync(partDir)) continue;
        let partNames = [];
        try {
          partNames = readdirSync(partDir).filter((x) => x.endsWith(".json"));
        } catch {
          parseWarnings += 1;
          continue;
        }
        const parts = partNames
          .map((x) => {
            try {
              return JSON.parse(readFileSync(path.join(partDir, x), "utf8"));
            } catch {
              parseWarnings += 1;
              return null;
            }
          })
          .filter(Boolean);
        for (const part of parts) {
          if (part.type === "text" && part.text) {
            const clean = stripInjectedXml(part.text);
            if (clean) {
              preview = clean.replace(/\s+/g, " ").slice(0, 140);
              rawItems.push({ kind: role, text: clean, time: t });
            }
          } else if (part.type === "reasoning" && part.text) {
            rawItems.push({ kind: "thinking", text: part.text, time: t });
          } else if (part.type === "tool" && part.tool) {
            rawItems.push({
              kind: "tool",
              ...normalizeToolStep(
                {
                  id: part.callID || part.id || "",
                  name: part.tool,
                  arguments: part.state?.input || {},
                  output: part.state?.output || part.state?.error || "",
                  isError: part.state?.status === "error",
                  time: t,
                },
                cwd
              ),
            });
          }
        }
      }
    } catch (err) {
      parseWarnings += 1;
      console.error(`[OpenCode] Failed reading ${msgDir}:`, err instanceof Error ? err.message : String(err));
    }
  }

  const usage =
    model || contextTokens > 0
      ? { ...(model ? { model } : {}), ...(contextTokens > 0 ? { contextTokens } : {}) }
      : existingMeta?.usage;
  return {
    ...(existingMeta || {}),
    id: `opencode:${sessionId}`,
    sessionId,
    engine: "opencode",
    title,
    cwd,
    ...(cwd ? { projectName: path.basename(cwd) } : {}),
    status: existingMeta?.status || "ready",
    updatedAt: mtimeMs ? new Date(mtimeMs).toISOString() : new Date().toISOString(),
    mtimeMs,
    sourcePath: msgDir,
    sourceMtimeMs: mtimeMs,
    preview: preview || existingMeta?.preview || "",
    ...(usage ? { usage } : {}),
    ...(parseWarnings > 0 ? { parseWarnings } : {}),
    canReply: false,
    canStop: false,
    timeline: foldTimelineItems(rawItems, {
      maxItems: 0,
      sessionStatus: "ready",
      cwd,
      collabCtx,
      currentSessionId: `opencode:${sessionId}`,
    }),
  };
}

export function scanOpenCodeSessions(homeDir, detailTargetId = "", { collabCtx = null } = {}) {
  const storageRoot = path.join(homeDir, ".local", "share", "opencode", "storage");
  const sessionRoot = path.join(storageRoot, "session");
  if (!existsSync(sessionRoot)) return [];
  const items = [];
  try {
    for (const proj of readdirSync(sessionRoot)) {
      const pDir = path.join(sessionRoot, proj);
      let st;
      try { st = statSync(pDir); } catch { continue; }
      if (!st.isDirectory()) continue;
      for (const f of readdirSync(pDir)) {
        if (!f.endsWith(".json")) continue;
        const full = path.join(pDir, f);
        try {
          const fst = statSync(full);
          const data = JSON.parse(readFileSync(full, "utf8"));
          const sid = String(data.id || f.replace(/\.json$/i, ""));
          items.push({
            sid,
            full,
            size: fst.size,
            title: summarizeTitle(data.title || "", `OpenCode ${sid.slice(0, 8)}`),
            cwd: String(data.directory || ""),
            mtimeMs: Number(data.time?.updated) || fst.mtimeMs,
          });
        } catch {}
      }
    }
  } catch {}

  return items
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, MAX_SESSIONS_PER_ENGINE)
    .map((item) => {
      const fullId = `opencode:${item.sid}`;
      const base = buildSessionSummary({
        engine: "opencode",
        sessionId: item.sid,
        title: item.title,
        cwd: item.cwd,
        status: "ready",
        mtimeMs: item.mtimeMs,
        sourcePath: item.full,
        sourceMtimeMs: item.mtimeMs,
        sourceSize: item.size,
        preview: "",
        canReply: false,
        canStop: false,
      });
      if (detailTargetId === fullId) {
        return loadOpenCodeSessionDetail(homeDir, item.sid, base, { collabCtx });
      }
      return base;
    });
}

export function scanOpenCodeSessionIds(homeDir, maxItems) {
  const sessionRoot = path.join(homeDir, ".local", "share", "opencode", "storage", "session");
  if (!existsSync(sessionRoot)) return [];
  const files = [];
  try {
    for (const proj of readdirSync(sessionRoot)) {
      const pDir = path.join(sessionRoot, proj);
      let st;
      try { st = statSync(pDir); } catch { continue; }
      if (!st.isDirectory()) continue;
      for (const f of readdirSync(pDir)) {
        if (!f.endsWith(".json")) continue;
        const full = path.join(pDir, f);
        try {
          const fst = statSync(full);
          files.push({ full, name: f, mtimeMs: fst.mtimeMs });
        } catch {}
      }
    }
  } catch {
    return [];
  }
  return files
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, maxItems)
    .map((f) => {
      let sid = f.name.replace(/\.json$/i, "");
      try {
        const data = JSON.parse(readFileSync(f.full, "utf8"));
        if (data?.id) sid = String(data.id);
      } catch {}
      return { engine: "opencode", sessionId: sid, updatedAt: new Date(f.mtimeMs).toISOString() };
    });
}
