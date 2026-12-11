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
export const TURNS_PARSER_VERSION = 6;
export const DEFAULT_DETAIL_PAGE_LIMIT = 15;
export const TAIL_FAST_PATH_MIN_BYTES = 512 * 1024;
export const TAIL_LADDER_BYTES = Object.freeze([64 * 1024, 512 * 1024, 1536 * 1024]);
export const TAIL_INCREMENTAL_MAX_BYTES = 256 * 1024;
export const TAIL_SEQ_BASE = 1_000_000_000;
const MAX_TAIL_HOT_CACHE = 80;
const DEFAULT_MAX_LINE_BYTES = 4 * 1024 * 1024;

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
    let skippedLongLines = 0;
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
        } else if (len > maxLineBytes) {
          skippedLongLines += 1;
        }
        start = nl + 1;
      }
      if (start < chunk.length) {
        if (chunk.length - start <= maxLineBytes) {
          carry = Buffer.from(chunk.subarray(start));
        } else {
          carry = Buffer.alloc(0);
          skippingLongLine = true;
          skippedLongLines += 1;
        }
      } else {
        carry = Buffer.alloc(0);
      }
    }
    if (!skippingLongLine && carry.length > 0 && carry.length <= maxLineBytes) {
      let end = carry.length;
      if (end > 0 && carry[end - 1] === 13) end -= 1;
      if (end > 0) onLine(carry.toString("utf8", 0, end));
    } else if (!skippingLongLine && carry.length > maxLineBytes) {
      skippedLongLines += 1;
    }
    return { mtimeMs: st.mtimeMs, size: st.size, skippedLongLines };
  } catch {
    return { mtimeMs: 0, size: 0, skippedLongLines: 0 };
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

export const TAIL_HOT_CACHE = new Map();

export function clearTailHotCache() {
  TAIL_HOT_CACHE.clear();
}

export function clearSummaryCache() {
  SUMMARY_CACHE.clear();
  TAIL_HOT_CACHE.clear();
}

export function computeTurnAnchorSig(item) {
  if (!item || typeof item !== "object") return "";
  if (item.kind === "process_group") {
    const steps = Array.isArray(item.steps) ? item.steps : [];
    const realStep = steps.find((s) => s?.stepId && !/^g\d+_/.test(String(s.stepId)));
    const firstId = realStep?.stepId || "";
    const lastText = String(item.latestSummary?.text || "").slice(0, 60);
    return `pg|${item.time || ""}|${item.count || 0}|${firstId}|${lastText}`;
  }
  return `${item.kind || ""}|${item.time || ""}|${String(item.text || "").slice(0, 120)}`;
}

function readExactFromFd(fd, offset, length) {
  if (length <= 0) return Buffer.alloc(0);
  const buf = Buffer.allocUnsafe(length);
  let total = 0;
  while (total < length) {
    const n = readSync(fd, buf, total, length - total, offset + total);
    if (n <= 0) break;
    total += n;
  }
  return total === length ? buf : buf.subarray(0, total);
}

function iterateLinesWithOffset(buf, baseOffset, startOffsetInBuf, onLine, { maxLineBytes = DEFAULT_MAX_LINE_BYTES } = {}) {
  let pos = startOffsetInBuf;
  let parsedEndOffset = baseOffset + pos;
  while (pos < buf.length) {
    const nl = buf.indexOf(10, pos);
    if (nl !== -1) {
      const end = nl > pos && buf[nl - 1] === 13 ? nl - 1 : nl;
      if (end > pos && end - pos <= maxLineBytes) {
        onLine(buf.toString("utf8", pos, end));
      }
      pos = nl + 1;
      parsedEndOffset = baseOffset + pos;
      continue;
    }
    const end = buf.length > pos && buf[buf.length - 1] === 13 ? buf.length - 1 : buf.length;
    if (end <= pos) {
      parsedEndOffset = baseOffset + buf.length;
      break;
    }
    if (end - pos > maxLineBytes) {
      parsedEndOffset = baseOffset + buf.length;
      break;
    }
    const tailStr = buf.toString("utf8", pos, end);
    if (!tailStr.trim()) {
      parsedEndOffset = baseOffset + buf.length;
      break;
    }
    try {
      JSON.parse(tailStr);
      onLine(tailStr);
      parsedEndOffset = baseOffset + buf.length;
    } catch {
      // Incomplete trailing line mid-write: keep parsedEndOffset at last newline so next append catches it cleanly.
    }
    break;
  }
  return parsedEndOffset;
}

function streamFdLinesWithOffset(fd, fileSize, onLine, { chunkSize = 262144, maxLineBytes = DEFAULT_MAX_LINE_BYTES } = {}) {
  if (fileSize <= 0) return 0;
  const buf = Buffer.allocUnsafe(chunkSize);
  let carry = Buffer.alloc(0);
  let carryBaseOffset = 0;
  let fileOffset = 0;
  let skippingLongLine = false;
  let parsedEndOffset = 0;

  while (fileOffset < fileSize) {
    const toRead = Math.min(chunkSize, fileSize - fileOffset);
    const bytesRead = readSync(fd, buf, 0, toRead, fileOffset);
    if (bytesRead <= 0) break;
    const rawSlice = buf.subarray(0, bytesRead);
    const chunk = carry.length > 0 ? Buffer.concat([carry, rawSlice]) : rawSlice;
    const chunkBaseOffset = carry.length > 0 ? carryBaseOffset : fileOffset;
    fileOffset += bytesRead;

    let start = 0;
    if (skippingLongLine) {
      const nl = chunk.indexOf(10, 0);
      if (nl === -1) {
        carry = Buffer.alloc(0);
        carryBaseOffset = fileOffset;
        parsedEndOffset = fileOffset;
        continue;
      }
      start = nl + 1;
      parsedEndOffset = chunkBaseOffset + start;
      skippingLongLine = false;
    }
    while (true) {
      const nl = chunk.indexOf(10, start);
      if (nl === -1) break;
      const end = nl > start && chunk[nl - 1] === 13 ? nl - 1 : nl;
      if (end > start && end - start <= maxLineBytes) {
        onLine(chunk.toString("utf8", start, end));
      }
      start = nl + 1;
      parsedEndOffset = chunkBaseOffset + start;
    }
    if (start < chunk.length) {
      if (chunk.length - start <= maxLineBytes) {
        carry = Buffer.from(chunk.subarray(start));
        carryBaseOffset = chunkBaseOffset + start;
      } else {
        carry = Buffer.alloc(0);
        carryBaseOffset = fileOffset;
        skippingLongLine = true;
        parsedEndOffset = fileOffset;
      }
    } else {
      carry = Buffer.alloc(0);
      carryBaseOffset = fileOffset;
    }
  }

  if (!skippingLongLine && carry.length > 0 && carry.length <= maxLineBytes) {
    const end = carry.length > 0 && carry[carry.length - 1] === 13 ? carry.length - 1 : carry.length;
    if (end > 0) {
      const tailStr = carry.toString("utf8", 0, end);
      if (!tailStr.trim()) {
        parsedEndOffset = fileOffset;
      } else {
        try {
          JSON.parse(tailStr);
          onLine(tailStr);
          parsedEndOffset = fileOffset;
        } catch {
          // Leave parsedEndOffset at last complete newline
        }
      }
    }
  }
  return parsedEndOffset;
}

function readHeadUntilDone(fd, fileSize, maxHeadBytes, onLine, isDone) {
  const limit = Math.min(fileSize, Math.max(0, maxHeadBytes || 0));
  if (limit <= 0) return;
  const step = Math.min(32768, limit);
  let offset = 0;
  let carry = Buffer.alloc(0);
  while (offset < limit && !isDone()) {
    const chunk = readExactFromFd(fd, offset, Math.min(step, limit - offset));
    if (chunk.length === 0) break;
    offset += chunk.length;
    const buf = carry.length > 0 ? Buffer.concat([carry, chunk]) : chunk;
    let pos = 0;
    while (pos < buf.length) {
      const nl = buf.indexOf(10, pos);
      if (nl === -1) break;
      const end = nl > pos && buf[nl - 1] === 13 ? nl - 1 : nl;
      if (end > pos && end - pos <= DEFAULT_MAX_LINE_BYTES) {
        onLine(buf.toString("utf8", pos, end));
        if (isDone()) return;
      }
      pos = nl + 1;
    }
    carry = pos < buf.length && buf.length - pos <= DEFAULT_MAX_LINE_BYTES ? Buffer.from(buf.subarray(pos)) : Buffer.alloc(0);
  }
  if (!isDone() && carry.length > 0 && offset >= fileSize) {
    const end = carry.length > 0 && carry[carry.length - 1] === 13 ? carry.length - 1 : carry.length;
    if (end > 0) {
      try {
        const s = carry.toString("utf8", 0, end);
        JSON.parse(s);
        onLine(s);
      } catch {}
    }
  }
}

function assignTurnSeqsInPlace(foldedList, prevSeqMap, allocSeq) {
  let userSeq = prevSeqMap?.userSeq || 0;
  let groupSeq = prevSeqMap?.groupSeq || 0;
  const assistantSeqs = Array.isArray(prevSeqMap?.assistantSeqs) ? [...prevSeqMap.assistantSeqs] : [];
  let assistantIdx = 0;

  for (const item of foldedList) {
    if (!item) continue;
    if (item.kind === "user") {
      if (!userSeq) userSeq = allocSeq();
      item.seq = userSeq;
    } else if (item.kind === "process_group") {
      if (!groupSeq) groupSeq = allocSeq();
      item.seq = groupSeq;
    } else {
      let sq = assistantSeqs[assistantIdx];
      if (!sq) {
        sq = allocSeq();
        assistantSeqs[assistantIdx] = sq;
      }
      item.seq = sq;
      assistantIdx += 1;
    }
  }
  return { userSeq, groupSeq, assistantSeqs };
}

function buildInitialFoldedSegments(rawItems, { seqBase = 0, foldOpts = {}, sessionStatus = "ready" } = {}) {
  const list = Array.isArray(rawItems) ? rawItems : [];
  let lastUserIdx = -1;
  for (let i = list.length - 1; i >= 0; i -= 1) {
    if (list[i]?.kind === "user") {
      lastUserIdx = i;
      break;
    }
  }

  const prefixRaw = lastUserIdx > 0 ? list.slice(0, lastUserIdx) : [];
  const activeRaw = lastUserIdx > 0 ? list.slice(lastUserIdx) : list;
  const activeTurnStartIdx = lastUserIdx > 0 ? lastUserIdx : 0;

  let nextSeq = seqBase;
  const allocSeq = () => {
    nextSeq += 1;
    return nextSeq;
  };

  const frozenItems =
    prefixRaw.length > 0
      ? foldTimelineItems(prefixRaw, {
          ...foldOpts,
          maxItems: 0,
          sessionStatus: "ready",
          forceNotLastTurn: true,
          groupOrdinalOffset: 0,
        })
      : [];
  for (const item of frozenItems) {
    item.seq = allocSeq();
  }
  const frozenGroupCount = frozenItems.reduce((acc, it) => acc + (it?.kind === "process_group" ? 1 : 0), 0);

  const activeItems =
    activeRaw.length > 0
      ? foldTimelineItems(activeRaw, {
          ...foldOpts,
          maxItems: 0,
          sessionStatus,
          groupOrdinalOffset: frozenGroupCount,
        })
      : [];
  const lastTurnSeqMap = assignTurnSeqsInPlace(activeItems, null, allocSeq);
  if (
    frozenItems.length > 0 &&
    activeItems.length > 0 &&
    frozenItems[frozenItems.length - 1]?.kind === "user" &&
    activeItems[0]?.kind === "user" &&
    frozenItems[frozenItems.length - 1].text === activeItems[0].text
  ) {
    activeItems.shift();
  }
  const timeline = [...frozenItems, ...activeItems];

  return {
    frozenItems,
    activeItems,
    timeline,
    activeTurnStartIdx,
    frozenGroupCount,
    nextSeq,
    lastTurnSeqMap,
  };
}

function touchTailHotCache(cacheKey, entry) {
  if (TAIL_HOT_CACHE.has(cacheKey)) {
    TAIL_HOT_CACHE.delete(cacheKey);
  }
  TAIL_HOT_CACHE.set(cacheKey, entry);
  while (TAIL_HOT_CACHE.size > MAX_TAIL_HOT_CACHE) {
    const oldestKey = TAIL_HOT_CACHE.keys().next().value;
    if (oldestKey === undefined) break;
    TAIL_HOT_CACHE.delete(oldestKey);
  }
}

/**
 * Unified high-speed JSONL session loader with:
 * 1. Exact hot cache hit (< 0.1ms)
 * 2. Byte-offset incremental append (< 1ms for <= 256 KB appends)
 * 3. Ladder tail fast-path for > 512 KB files (64 KB -> 256 KB -> 1 MB -> 1.5 MB)
 * 4. Full streaming parse fallback & cache seeding
 */
export function loadJsonlSessionOptimized({
  cacheKey,
  filePath,
  tailOnly = false,
  tailLimit = DEFAULT_DETAIL_PAGE_LIMIT,
  allowIncremental = true,
  headBytes = 32768,
  shouldReadHead = () => true,
  createHeadMeta = () => ({ done: false }),
  extractHeadLine = () => {},
  createParserState,
  processLine,
  resolveStatus,
  getFoldOptions,
  finalizeSession,
} = {}) {
  let fd = -1;
  try {
    fd = openSync(filePath, "r");
    const st = fstatSync(fd);
    const ino = Number(st.ino) || 0;
    const effLimit = Math.max(1, Math.min(200, Number(tailLimit) || DEFAULT_DETAIL_PAGE_LIMIT));

    // 1 & 2. Check TAIL_HOT_CACHE for exact hit or byte-offset incremental append
    const hit = cacheKey ? TAIL_HOT_CACHE.get(cacheKey) : null;
    const sameInode = !hit || st.ino === 0 || hit.ino === 0 || Number(st.ino) === hit.ino;
    const compatibleMode = Boolean(
      hit &&
        (!hit.hasTruncatedHead ||
          (tailOnly && (hit.reachedMaxTail || Number(hit.timelineCount || 0) >= effLimit)))
    );

    if (hit && compatibleMode && hit.filePath === filePath && sameInode) {
      if (hit.size === st.size && Math.abs(hit.mtimeMs - st.mtimeMs) <= 0.5) {
        touchTailHotCache(cacheKey, hit);
        const cloned = { ...hit.summary };
        if (cloned.status === "running" && Date.now() - st.mtimeMs >= ACTIVE_MTIME_WINDOW_MS) {
          cloned.status = "ready";
          cloned.canStop = false;
        }
        return cloned;
      }

      const deltaBytes = st.size - hit.lastParsedOffset;
      if (
        allowIncremental &&
        hit.lastParsedOffset > 0 &&
        st.size >= hit.lastParsedOffset &&
        deltaBytes <= TAIL_INCREMENTAL_MAX_BYTES
      ) {
        const state = hit.parserState;
        if (deltaBytes > 0) {
          const deltaBuf = readExactFromFd(fd, hit.lastParsedOffset, deltaBytes);
          const nextOffset = iterateLinesWithOffset(deltaBuf, hit.lastParsedOffset, 0, (line) => {
            processLine(line, state);
          });
          hit.lastParsedOffset = nextOffset;
        }
        hit.size = st.size;
        hit.mtimeMs = st.mtimeMs;

        const sessionStatus = resolveStatus(state, st);
        const foldOpts = getFoldOptions(state, sessionStatus);
        const rawItems = state.rawItems;

        // Check if any new user items appeared after activeTurnStartIdx
        let lastUserIdx = -1;
        for (let i = rawItems.length - 1; i >= hit.activeTurnStartIdx; i -= 1) {
          if (rawItems[i]?.kind === "user") {
            lastUserIdx = i;
            break;
          }
        }

        const allocSeq = () => {
          hit.nextSeq += 1;
          return hit.nextSeq;
        };

        if (lastUserIdx > hit.activeTurnStartIdx) {
          // Finalize the previous active turn & any intermediate completed turns
          const finishedSlice = rawItems.slice(hit.activeTurnStartIdx, lastUserIdx);
          const finishedTurns = [];
          let cur = [];
          for (const it of finishedSlice) {
            if (it?.kind === "user" && cur.length > 0) {
              finishedTurns.push(cur);
              cur = [it];
            } else {
              cur.push(it);
            }
          }
          if (cur.length > 0) finishedTurns.push(cur);

          for (let ti = 0; ti < finishedTurns.length; ti += 1) {
            const foldedDone = foldTimelineItems(finishedTurns[ti], {
              ...foldOpts,
              maxItems: 0,
              sessionStatus: "ready",
              forceNotLastTurn: true,
              groupOrdinalOffset: hit.frozenGroupCount,
            });
            if (ti === 0) {
              assignTurnSeqsInPlace(foldedDone, hit.lastTurnSeqMap, allocSeq);
            } else {
              for (const it of foldedDone) it.seq = allocSeq();
            }
            for (const it of foldedDone) {
              const prev = hit.frozenItems[hit.frozenItems.length - 1];
              if (prev && prev.kind === "user" && it.kind === "user" && prev.text === it.text) continue;
              hit.frozenItems.push(it);
              if (it.kind === "process_group") hit.frozenGroupCount += 1;
            }
          }
          hit.activeTurnStartIdx = lastUserIdx;
          hit.lastTurnSeqMap = null;
        }

        const activeRaw = rawItems.slice(hit.activeTurnStartIdx);
        const activeItems =
          activeRaw.length > 0
            ? foldTimelineItems(activeRaw, {
                ...foldOpts,
                maxItems: 0,
                sessionStatus,
                groupOrdinalOffset: hit.frozenGroupCount,
              })
            : [];
        hit.lastTurnSeqMap = assignTurnSeqsInPlace(activeItems, hit.lastTurnSeqMap, allocSeq);

        if (hit.hasTruncatedHead && hit.frozenItems.length > 160) {
          hit.frozenItems = hit.frozenItems.slice(-100);
          if (hit.activeTurnStartIdx > 250) {
            rawItems.splice(0, hit.activeTurnStartIdx);
            hit.activeTurnStartIdx = 0;
          }
        }

        const mergedTimeline = [...hit.frozenItems, ...activeItems];
        const summary = finalizeSession(state, {
          st,
          hasTruncatedHead: hit.hasTruncatedHead,
          foldedTimeline: mergedTimeline,
        });
        summary._partialTail = hit.hasTruncatedHead;
        summary._incrementalHit = true;
        hit.timelineCount = mergedTimeline.length;
        hit.summary = summary;
        touchTailHotCache(cacheKey, hit);
        return { ...summary };
      }
    }

    // 3. Cold Tail Fast-Path for large files (> 512 KB) when tailOnly === true
    if (tailOnly && st.size > TAIL_FAST_PATH_MIN_BYTES) {
      const headMeta = createHeadMeta();
      if (shouldReadHead()) {
        readHeadUntilDone(
          fd,
          st.size,
          headBytes,
          (line) => extractHeadLine(line, headMeta),
          () => Boolean(headMeta.done)
        );
      }

      let chosenState = null;
      let chosenSegs = null;
      let chosenParsedEnd = 0;
      let chosenTruncatedHead = true;
      let chosenReachedMaxTail = false;

      for (let wIdx = 0; wIdx < TAIL_LADDER_BYTES.length; wIdx += 1) {
        const winBytes = TAIL_LADDER_BYTES[wIdx];
        const isLastStep = wIdx === TAIL_LADDER_BYTES.length - 1 || winBytes >= st.size;
        const startOffset = Math.max(0, st.size - winBytes);
        const truncatedHead = startOffset > 0;
        const len = st.size - startOffset;
        const buf = readExactFromFd(fd, startOffset, len);
        const startInBuf = truncatedHead ? (() => {
          const nl = buf.indexOf(10);
          return nl === -1 ? buf.length : nl + 1;
        })() : 0;

        const state = createParserState(headMeta);
        const parsedEndOffset =
          startInBuf < buf.length
            ? iterateLinesWithOffset(buf, startOffset, startInBuf, (line) => processLine(line, state))
            : startOffset;

        // Trim leading partial turn before first user item if truncated, and cap surplus prefix turns beyond effLimit
        let trimIdx = 0;
        if (truncatedHead) {
          const userPositions = [];
          for (let ri = 0; ri < state.rawItems.length; ri += 1) {
            if (state.rawItems[ri]?.kind === "user") userPositions.push(ri);
          }
          if (userPositions.length === 0 && !isLastStep) {
            continue;
          }
          if (userPositions.length > effLimit) {
            trimIdx = userPositions[userPositions.length - effLimit];
          } else if (userPositions.length > 0 && userPositions[0] > 0) {
            trimIdx = userPositions[0];
          }
        }
        const trimmedRaw = trimIdx > 0 ? state.rawItems.slice(trimIdx) : state.rawItems;
        if (trimIdx > 0) state.rawItems = trimmedRaw;

        const sessionStatus = resolveStatus(state, st);
        const foldOpts = getFoldOptions(state, sessionStatus);
        const segs = buildInitialFoldedSegments(trimmedRaw, {
          seqBase: truncatedHead ? TAIL_SEQ_BASE : 0,
          foldOpts,
          sessionStatus,
        });

        const hasUser = trimmedRaw.some((it) => it?.kind === "user");
        const hasReplyOrProc = segs.timeline.some((it) => it?.kind === "assistant" || it?.kind === "process_group");
        const enoughItems = segs.timeline.length >= effLimit && hasUser && hasReplyOrProc;

        chosenState = state;
        chosenSegs = segs;
        chosenParsedEnd = parsedEndOffset;
        chosenTruncatedHead = truncatedHead;
        chosenReachedMaxTail = isLastStep;

        if (!truncatedHead || enoughItems || isLastStep) {
          break;
        }
      }

      const summary = finalizeSession(chosenState, {
        st,
        hasTruncatedHead: chosenTruncatedHead,
        foldedTimeline: chosenSegs.timeline,
      });
      summary._partialTail = chosenTruncatedHead;

      if (cacheKey) {
        touchTailHotCache(cacheKey, {
          filePath,
          ino,
          size: st.size,
          mtimeMs: st.mtimeMs,
          lastParsedOffset: chosenParsedEnd,
          hasTruncatedHead: chosenTruncatedHead,
          reachedMaxTail: chosenReachedMaxTail,
          timelineCount: chosenSegs.timeline.length,
          parserState: chosenState,
          frozenItems: chosenSegs.frozenItems,
          activeTurnStartIdx: chosenSegs.activeTurnStartIdx,
          frozenGroupCount: chosenSegs.frozenGroupCount,
          nextSeq: chosenSegs.nextSeq,
          lastTurnSeqMap: chosenSegs.lastTurnSeqMap,
          summary,
        });
      }
      return { ...summary };
    }

    // 4. Full streaming parse (file <= 512 KB OR explicit full parse requested)
    const state = createParserState(null);
    const parsedEndOffset = streamFdLinesWithOffset(fd, st.size, (line) => processLine(line, state));
    const sessionStatus = resolveStatus(state, st);
    const foldOpts = getFoldOptions(state, sessionStatus);
    const segs = buildInitialFoldedSegments(state.rawItems, {
      seqBase: 0,
      foldOpts,
      sessionStatus,
    });
    const summary = finalizeSession(state, {
      st,
      hasTruncatedHead: false,
      foldedTimeline: segs.timeline,
    });
    summary._partialTail = false;

    if (cacheKey) {
      touchTailHotCache(cacheKey, {
        filePath,
        ino,
        size: st.size,
        mtimeMs: st.mtimeMs,
        lastParsedOffset: parsedEndOffset,
        hasTruncatedHead: false,
        reachedMaxTail: true,
        timelineCount: segs.timeline.length,
        parserState: state,
        frozenItems: segs.frozenItems,
        activeTurnStartIdx: segs.activeTurnStartIdx,
        frozenGroupCount: segs.frozenGroupCount,
        nextSeq: segs.nextSeq,
        lastTurnSeqMap: segs.lastTurnSeqMap,
        summary,
      });
    }
    return { ...summary };
  } catch {
    return null;
  } finally {
    if (fd >= 0) {
      try { closeSync(fd); } catch {}
    }
  }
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

export function sliceTurnsPageInMemory(allTurns, { before = 0, limit = DEFAULT_DETAIL_PAGE_LIMIT } = {}) {
  const list = Array.isArray(allTurns) ? allTurns : [];
  const indexed = list.map((t, idx) => ({ ...t, seq: Number(t.seq) || idx + 1 }));
  const totalTurns = indexed.length;
  const pageLimit = Math.max(1, Math.min(200, Number(limit) || DEFAULT_DETAIL_PAGE_LIMIT));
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
    hasMore: olderCount > 0,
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
