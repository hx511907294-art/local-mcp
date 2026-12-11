import { closeSync, fstatSync, openSync, readSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { sanitizeSensitiveText } from "../../agents/store.js";
import {
  cleanToolOutput as cleanToolOutputBase,
  normalizeToolStep as normalizeToolStepBase,
} from "../tool-normalizer.js";
import { foldTimelineItems as foldTimelineItemsBase } from "../turn-folding.js";

const require = createRequire(import.meta.url);

export const ACTIVE_MTIME_WINDOW_MS = 85_000;
export const MAX_SESSIONS_PER_ENGINE = 500;
export const DAY_MS = 86_400_000;
export const TURNS_PARSER_VERSION = 5;

export function cleanToolOutput(rawOutput) {
  return cleanToolOutputBase(rawOutput, sanitizeSensitiveText);
}

export function normalizeToolStep(raw, cwd = "") {
  return normalizeToolStepBase(raw, cwd, { sanitize: sanitizeSensitiveText });
}

export function readByteSlice(filePath, offset, length) {
  let fd = -1;
  try {
    fd = openSync(filePath, "r");
    const st = fstatSync(fd);
    if (st.size <= 0) return { text: "", size: 0, mtimeMs: st.mtimeMs, truncatedHead: false };
    const start = offset < 0 ? Math.max(0, st.size + offset) : Math.min(offset, st.size);
    const toRead = Math.min(length, Math.max(0, st.size - start));
    if (toRead <= 0) return { text: "", size: st.size, mtimeMs: st.mtimeMs, truncatedHead: false };
    const buf = Buffer.allocUnsafe(toRead);
    const bytesRead = readSync(fd, buf, 0, toRead, start);
    return {
      text: buf.subarray(0, bytesRead).toString("utf8"),
      size: st.size,
      mtimeMs: st.mtimeMs,
      truncatedHead: start > 0,
    };
  } catch {
    return { text: "", size: 0, mtimeMs: 0, truncatedHead: false };
  } finally {
    if (fd >= 0) {
      try { closeSync(fd); } catch {}
    }
  }
}

export function streamJsonLines(filePath, onLine, { chunkSize = 262144, maxLineBytes = 4 * 1024 * 1024 } = {}) {
  let fd = -1;
  try {
    fd = openSync(filePath, "r");
    const st = fstatSync(fd);
    if (st.size <= 0) return { mtimeMs: st.mtimeMs, size: 0 };
    const buf = Buffer.allocUnsafe(chunkSize);
    let carry = Buffer.alloc(0);
    let skippingLongLine = false;
    while (true) {
      const bytesRead = readSync(fd, buf, 0, chunkSize, null);
      if (bytesRead <= 0) break;
      const chunk = carry.length > 0 ? Buffer.concat([carry, buf.subarray(0, bytesRead)]) : buf.subarray(0, bytesRead);
      let start = 0;
      if (skippingLongLine) {
        const nl = chunk.indexOf(10, 0);
        if (nl === -1) {
          carry = Buffer.alloc(0);
          continue;
        }
        start = nl + 1;
        skippingLongLine = false;
      }
      while (true) {
        const nl = chunk.indexOf(10, start);
        if (nl === -1) break;
        const end = nl > start && chunk[nl - 1] === 13 ? nl - 1 : nl;
        const len = end - start;
        if (len > 0 && len <= maxLineBytes) {
          onLine(chunk.toString("utf8", start, end));
        }
        start = nl + 1;
      }
      if (start < chunk.length) {
        if (chunk.length - start <= maxLineBytes) {
          carry = Buffer.from(chunk.subarray(start));
        } else {
          carry = Buffer.alloc(0);
          skippingLongLine = true;
        }
      } else {
        carry = Buffer.alloc(0);
      }
    }
    if (!skippingLongLine && carry.length > 0 && carry.length <= maxLineBytes) {
      let end = carry.length;
      if (end > 0 && carry[end - 1] === 13) end -= 1;
      if (end > 0) onLine(carry.toString("utf8", 0, end));
    }
    return { mtimeMs: st.mtimeMs, size: st.size };
  } catch {
    return { mtimeMs: 0, size: 0 };
  } finally {
    if (fd >= 0) {
      try { closeSync(fd); } catch {}
    }
  }
}

export function streamBufferLines(buf, onLine, { maxLineBytes = 4 * 1024 * 1024 } = {}) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) return;
  let start = 0;
  while (start < buf.length) {
    const nl = buf.indexOf(10, start);
    const lineEnd = nl === -1 ? buf.length : nl;
    const end = lineEnd > start && buf[lineEnd - 1] === 13 ? lineEnd - 1 : lineEnd;
    if (end > start && end - start <= maxLineBytes) {
      onLine(buf.toString("utf8", start, end));
    }
    if (nl === -1) break;
    start = nl + 1;
  }
}

export function readJsonLinesWindow(filePath, { headBytes = 32768, tailBytes = 98304 } = {}) {
  let st;
  try {
    st = statSync(filePath);
  } catch {
    return { headLines: [], tailLines: [], mtimeMs: 0, size: 0 };
  }
  if (st.size <= headBytes + tailBytes) {
    const whole = readByteSlice(filePath, 0, st.size);
    const lines = whole.text.split(/\r?\n/).filter(Boolean);
    return { headLines: lines, tailLines: lines, mtimeMs: st.mtimeMs, size: st.size };
  }
  const head = readByteSlice(filePath, 0, headBytes);
  const tail = readByteSlice(filePath, -tailBytes, tailBytes);
  const headRaw = head.text.split(/\r?\n/);
  headRaw.pop();
  const tailRaw = tail.text.split(/\r?\n/);
  if (tail.truncatedHead) tailRaw.shift();
  return {
    headLines: headRaw.filter(Boolean),
    tailLines: tailRaw.filter(Boolean),
    mtimeMs: st.mtimeMs,
    size: st.size,
  };
}

export function stripInjectedXml(raw) {
  let text = String(raw || "");
  text = text.replace(
    /<(?:system-reminder|SYSTEM_MESSAGE|ADDITIONAL_METADATA|environment_context|permissions_instructions|collaboration_mode|skills_instructions|user_instructions|EPHEMERAL_MESSAGE)>[\s\S]*?<\/(?:system-reminder|SYSTEM_MESSAGE|ADDITIONAL_METADATA|environment_context|permissions_instructions|collaboration_mode|skills_instructions|user_instructions|EPHEMERAL_MESSAGE)>/gi,
    ""
  );
  text = text.replace(/^#\s*AGENTS\.md instructions for[^\n]*\n[\s\S]*?<\/INSTRUCTIONS>\s*/i, "");
  text = text.replace(/^Time sampled while preparing turn \d+[^\n]*(?:\nBrowser time zone[^\n]*)?(?:\nElapsed since[^\n]*)?\s*/i, "");
  const reqMatch = text.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i);
  if (reqMatch) text = reqMatch[1];
  return sanitizeSensitiveText(text).trim();
}

export function stripMarkdownSummaryTokens(text) {
  return String(text || "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\*\*|__|~~|`/g, "")
    .replace(/^\s{0,3}(?:#{1,6}\s+|[-*+]\s+|\d+\.\s+|>\s+)/gm, "")
    .trim();
}

export function summarizeTitle(text, fallback = "") {
  const clean = stripMarkdownSummaryTokens(
    stripInjectedXml(text).replace(/^\[Task [^\]]+\]\s*/i, "")
  )
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return fallback;
  return clean.length > 54 ? `${clean.slice(0, 54)}...` : clean;
}

export function extractContentText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts = [];
  for (const item of content) {
    if (typeof item === "string") {
      parts.push(item);
    } else if (item && typeof item === "object") {
      if (
        (item.type === "text" || item.type === "input_text" || item.type === "output_text") &&
        typeof item.text === "string"
      ) {
        parts.push(item.text);
      }
    }
  }
  return parts.join("\n");
}

export function toPreviewText(rawText) {
  return stripMarkdownSummaryTokens(stripInjectedXml(rawText))
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 140);
}

export function foldTimelineItems(rawItems, opts = {}) {
  const optObj = typeof opts === "number" ? { maxItems: opts } : opts || {};
  return foldTimelineItemsBase(rawItems, {
    ...optObj,
    stripInjectedXml,
    sanitize: sanitizeSensitiveText,
  });
}

// Per-file summary memoization keyed by filePath -> { mtimeMs, summary }
export const SUMMARY_CACHE = new Map();

export function clearSummaryCache() {
  SUMMARY_CACHE.clear();
}

export function withSummaryCache(cacheKey, mtimeMs, needFull, compute) {
  if (!needFull) {
    const hit = SUMMARY_CACHE.get(cacheKey);
    if (hit && hit.mtimeMs === mtimeMs) {
      const summary = { ...hit.summary };
      if (summary.status === "running" && Date.now() - mtimeMs >= ACTIVE_MTIME_WINDOW_MS) {
        summary.status = "ready";
      }
      return summary;
    }
  }
  const result = compute();
  if (!needFull && result) {
    if (SUMMARY_CACHE.size > 4000) {
      let drop = 500;
      for (const k of SUMMARY_CACHE.keys()) {
        SUMMARY_CACHE.delete(k);
        if (--drop <= 0) break;
      }
    }
    SUMMARY_CACHE.set(cacheKey, { mtimeMs, summary: { ...result } });
  }
  return result;
}

let cachedSqliteModule;
export function getSqliteSync() {
  if (cachedSqliteModule !== undefined) return cachedSqliteModule;
  try {
    cachedSqliteModule = require("node:sqlite");
  } catch {
    cachedSqliteModule = null;
  }
  return cachedSqliteModule;
}

export function sliceTurnsPageInMemory(allTurns, { before = 0, limit = 30 } = {}) {
  const list = Array.isArray(allTurns) ? allTurns : [];
  const indexed = list.map((t, idx) => ({ ...t, seq: Number(t.seq) || idx + 1 }));
  const totalTurns = indexed.length;
  const pageLimit = Math.max(1, Math.min(200, Number(limit) || 30));
  const cursorBefore = Number(before) || 0;
  const filtered = cursorBefore > 0 ? indexed.filter((t) => t.seq < cursorBefore) : indexed;
  const timeline = filtered.slice(-pageLimit);
  const oldestSeq = timeline.length > 0 ? timeline[0].seq : 0;
  const newestSeq = timeline.length > 0 ? timeline[timeline.length - 1].seq : 0;
  const olderCount = oldestSeq > 1 ? indexed.filter((t) => t.seq < oldestSeq).length : 0;
  return {
    timeline,
    totalTurns,
    oldestSeq,
    newestSeq,
    hasOlder: olderCount > 0,
    olderCount,
  };
}

export function buildSessionSummary({
  engine,
  sessionId,
  title,
  cwd = "",
  projectName,
  status = "ready",
  mtimeMs,
  sourcePath,
  sourceMtimeMs,
  sourceSize,
  preview = "",
  usage,
  canReply = false,
  canStop = false,
  timeline,
  extra,
}) {
  const resolvedProjectName = projectName || (cwd ? path.basename(cwd) : "");
  return {
    id: `${engine}:${sessionId}`,
    sessionId,
    engine,
    title,
    cwd,
    ...(resolvedProjectName ? { projectName: resolvedProjectName } : {}),
    status,
    updatedAt: new Date(mtimeMs).toISOString(),
    mtimeMs,
    ...(sourcePath !== undefined ? { sourcePath } : {}),
    sourceMtimeMs: sourceMtimeMs !== undefined ? sourceMtimeMs : mtimeMs,
    ...(sourceSize !== undefined ? { sourceSize } : {}),
    preview,
    ...(usage ? { usage } : {}),
    canReply,
    canStop,
    ...(timeline !== undefined ? { timeline } : {}),
    ...(extra || {}),
  };
}
