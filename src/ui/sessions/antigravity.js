import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

import { readAntigravityWorkspaceMap } from "../../agents/projects.js";
import { isUuid } from "../../agents/providers/bin-resolve.js";
import { sanitizeSensitiveText } from "../../agents/store.js";
import { enrichToolStepWithOutput, extractAskQuestionsPayload, parseInboundCollabHeader } from "../tool-normalizer.js";
import {
  ACTIVE_MTIME_WINDOW_MS,
  MAX_SESSIONS_PER_ENGINE,
  SUMMARY_CACHE,
  buildSessionSummary,
  foldTimelineItems,
  normalizeToolStep,
  readJsonLinesWindow,
  streamJsonLines,
  stripInjectedXml,
  summarizeTitle,
  withSummaryCache,
} from "./io-cache.js";

function isAskQuestionToolCall(tc) {
  if (!tc || typeof tc !== "object") return false;
  const name = String(tc.name || "").trim().toLowerCase();
  const type = String(tc.type || "").trim().toLowerCase();
  return (
    name === "ask_question" ||
    name === "cortex_step_type_ask_question" ||
    type === "cortex_step_type_ask_question"
  );
}

function isClosedAskStatus(val) {
  return /^(?:cancel(?:led|ed)?|error|failed)$/i.test(String(val || "").trim());
}

export function extractAntigravitySystemUserMessage(e) {
  if (!e || e.source !== "SYSTEM" || e.type !== "SYSTEM_MESSAGE") return "";
  const raw = String(e.content || "");
  if (!raw) return "";
  const innerMatch = raw.match(/<SYSTEM_MESSAGE>\s*([\s\S]*?)\s*<\/SYSTEM_MESSAGE>/i);
  const body = innerMatch ? innerMatch[1] : raw;
  const msgMatch = body.match(/^\[Message\]\s+timestamp=[^\n]*?\bsender=([^\s\n]+)\s+priority=[^\s\n]+\s+content=([\s\S]*)$/m);
  if (!msgMatch) return "";
  const sender = String(msgMatch[1] || "").trim().toLowerCase();
  if (sender !== "system") return "";
  return String(msgMatch[2] || "").trim();
}

export function parseAntigravityEntries(linesOrStream, { wsInfo, id, logFile, mtimeMs, size = 0, needFull = false, collabCtx = null } = {}) {
  let title = "";
  let inboundCollabHint = null;
  let last = null;
  let preview = "";
  let model = "";
  let contextTokens = 0;
  let outputTokens = 0;
  let totalOutputTokens = 0;
  const rawItems = [];
  const toolMap = new Map();

  const pendingToolIds = new Set();
  let pendingAskCall = null;
  const isRunningToken = (val) => /^(?:running|pending|in_progress)$/i.test(String(val || "").trim());

  const processLine = (line) => {
    if (!line) return;
    let e;
    try { e = JSON.parse(line); } catch { return; }
    last = e;
    const time = e.created_at || e.timestamp || "";
    const isDirectUser = e.source === "USER" || e.source === "USER_EXPLICIT" || e.type === "USER_INPUT";
    const systemUserContent = isDirectUser ? "" : extractAntigravitySystemUserMessage(e);
    const userContent = isDirectUser ? String(e.content || "") : systemUserContent;
    if (!title && (userContent || (e.type === "GENERIC" && e.source === "USER"))) {
      const titleSource = userContent || e.content || "";
      if (!inboundCollabHint) inboundCollabHint = parseInboundCollabHeader(titleSource);
      title = summarizeTitle(titleSource);
    }
    if (e.model) model = String(e.model);
    const inTok = Number(e.input_tokens || 0) + Number(e.cache_read_tokens || 0);
    if (inTok > 0) contextTokens = inTok;
    const outTok = Number(e.output_tokens || 0);
    if (outTok > 0) {
      outputTokens = outTok;
      totalOutputTokens += outTok;
    }
    if (userContent || e.type === "PLANNER_RESPONSE" || e.type === "CORTEX_STEP_TYPE_ASK_QUESTION") {
      const c = stripInjectedXml(userContent || e.content || "")
        .replace(/\*\*|__|`/g, "")
        .replace(/^#+\s*/gm, "");
      if (c) preview = c.replace(/\s+/g, " ").trim().slice(0, 140);
    }

    const isAskStepEntry = e.type === "CORTEX_STEP_TYPE_ASK_QUESTION";
    const entryTools =
      e.type === "PLANNER_RESPONSE"
        ? Array.isArray(e.tool_calls)
          ? e.tool_calls
          : []
        : isAskStepEntry
        ? Array.isArray(e.tool_calls) && e.tool_calls.length > 0
          ? e.tool_calls
          : [
              {
                id: e.id || e.step_id || `ask_${e.step_index ?? ""}`,
                name: "ask_question",
                status: e.status || "",
                args: e.args ?? e.arguments ?? e.ask_question ?? e.payload ?? e,
              },
            ]
        : [];

    if (isDirectUser || systemUserContent) {
      if (pendingAskCall?.id) {
        pendingToolIds.delete(pendingAskCall.id);
      }
      pendingAskCall = null;
    } else if (e.type === "TASK_COMPLETE") {
      pendingToolIds.clear();
      pendingAskCall = null;
    } else if (e.type === "PLANNER_RESPONSE" || isAskStepEntry) {
      for (const tc of entryTools) {
        const tcId = String(tc?.id || "").trim();
        if (tcId) {
          const tcStat = String(tc?.status || "").trim().toUpperCase();
          if (tcStat === "DONE" || tcStat === "COMPLETED" || tcStat === "ERROR" || tcStat === "CANCELLED" || tcStat === "CANCELED") {
            pendingToolIds.delete(tcId);
          } else {
            pendingToolIds.add(tcId);
          }
        }
      }
      const askTc = [...entryTools]
        .reverse()
        .find((tc) => isAskQuestionToolCall(tc) && !isClosedAskStatus(tc?.status));
      if (askTc && !(isAskStepEntry && isClosedAskStatus(e.status))) {
        pendingAskCall = {
          id: String(askTc?.id || "").trim(),
          name: String(askTc?.name || "ask_question").trim() || "ask_question",
          args: askTc?.args ?? askTc?.arguments ?? e.args ?? e.arguments ?? "",
          promptFallback: String(e.content || ""),
          time,
        };
      } else {
        if (pendingAskCall?.id) {
          pendingToolIds.delete(pendingAskCall.id);
        }
        pendingAskCall = null;
      }
    } else if (e.type === "TOOL_RESPONSE" || e.source === "TOOL") {
      const tcId = String(e.tool_call_id || "").trim();
      if (tcId) {
        if (isRunningToken(e.status)) {
          pendingToolIds.add(tcId);
        } else {
          pendingToolIds.delete(tcId);
          if (pendingAskCall && pendingAskCall.id && tcId === pendingAskCall.id) {
            pendingAskCall = null;
          }
        }
      } else if (pendingAskCall && !pendingAskCall.id && (!e.name || isAskQuestionToolCall({ name: e.name }))) {
        pendingAskCall = null;
      }
    }

    if (!needFull) return;
    if (isDirectUser || systemUserContent) {
      if (userContent) {
        rawItems.push({ kind: "user", text: userContent, time });
      }
    } else if (e.type === "PLANNER_RESPONSE" || isAskStepEntry) {
      if (e.thought || e.thinking) {
        rawItems.push({ kind: "thinking", text: e.thought || e.thinking, time });
      }
      if (e.content) {
        rawItems.push({
          kind: "assistant",
          text: e.content,
          isStageReply: entryTools.length > 0,
          time,
        });
      }
      for (const tc of entryTools) {
        const step = normalizeToolStep(
          {
            id: tc?.id || "",
            name: tc?.name || "tool",
            arguments: tc?.args ?? tc?.arguments ?? "",
            time,
          },
          wsInfo?.cwd || ""
        );
        const toolItem = { kind: "tool", ...step };
        rawItems.push(toolItem);
        if (toolItem.id) toolMap.set(toolItem.id, toolItem);
      }
    } else if ((e.type === "TOOL_RESPONSE" || e.source === "TOOL") && e.tool_call_id) {
      const target = toolMap.get(String(e.tool_call_id));
      if (target) {
        enrichToolStepWithOutput(target, e.content || e.output || "", {
          isError: Boolean(e.is_error || e.status === "ERROR"),
          sanitize: sanitizeSensitiveText,
        });
      }
    }
  };

  let resolvedMtime = mtimeMs;
  let resolvedSize = size;
  if (typeof linesOrStream === "function") {
    const st = linesOrStream(processLine);
    if (st?.mtimeMs) resolvedMtime = st.mtimeMs;
    if (st?.size >= 0) resolvedSize = st.size;
  } else {
    for (const line of linesOrStream.headLines || []) {
      try {
        const obj = JSON.parse(line);
        const isDirectUser = obj.source === "USER" || obj.source === "USER_EXPLICIT" || obj.type === "USER_INPUT";
        const sysUser = isDirectUser ? "" : extractAntigravitySystemUserMessage(obj);
        if (!title && (isDirectUser || sysUser || (obj.type === "GENERIC" && obj.source === "USER"))) {
          const srcTxt = sysUser || obj.content || "";
          if (!inboundCollabHint) inboundCollabHint = parseInboundCollabHeader(srcTxt);
          title = summarizeTitle(srcTxt);
          if (title) break;
        }
      } catch {}
    }
    for (const line of linesOrStream.tailLines || []) {
      processLine(line);
    }
  }

  const ageMs = Date.now() - resolvedMtime;
  const lastToolCalls = Array.isArray(last?.tool_calls) ? last.tool_calls : [];
  const hasRunningToolStep = Boolean(
    pendingToolIds.size > 0 ||
      isRunningToken(last?.status) ||
      lastToolCalls.some((tc) => isRunningToken(tc?.status))
  );
  const agTerminalDone = Boolean(
    last &&
      (last.type === "TASK_COMPLETE" ||
        (last.type === "PLANNER_RESPONSE" &&
          lastToolCalls.length === 0 &&
          last.status === "DONE" &&
          !hasRunningToolStep))
  );
  let status = "ready";
  let pendingQuestion = null;
  if (last) {
    if (pendingAskCall && ageMs < 86_400_000) {
      status = "waiting";
      const parsedAsk = extractAskQuestionsPayload(pendingAskCall.args, {
        sanitize: sanitizeSensitiveText,
        fallbackPrompt: stripInjectedXml(pendingAskCall.promptFallback || ""),
      });
      if (parsedAsk && parsedAsk.questions.length > 0) {
        pendingQuestion = {
          toolName: pendingAskCall.name || "ask_question",
          stepId: pendingAskCall.id || "",
          time: pendingAskCall.time || "",
          questions: parsedAsk.questions,
        };
        if (!preview || last.type === "CORTEX_STEP_TYPE_ASK_QUESTION" || !String(last.content || "").trim()) {
          const firstQ = parsedAsk.questions[0]?.question || "";
          if (firstQ) preview = firstQ.replace(/\s+/g, " ").trim().slice(0, 140);
        }
      }
    } else if (ageMs < ACTIVE_MTIME_WINDOW_MS && (!agTerminalDone || hasRunningToolStep)) {
      status = "running";
    }
  }

  if (!title) title = summarizeTitle(preview, `会话 ${id.slice(0, 8)}`);
  const resolvedCwd = wsInfo?.cwd || "";
  const usage =
    model || contextTokens > 0 || outputTokens > 0
      ? {
          ...(model ? { model } : {}),
          ...(contextTokens > 0 ? { contextTokens } : {}),
          ...(outputTokens > 0 ? { outputTokens } : {}),
          ...(totalOutputTokens > 0 ? { totalTokens: contextTokens + totalOutputTokens } : {}),
        }
      : undefined;

  return buildSessionSummary({
    engine: "antigravity",
    sessionId: id,
    title,
    cwd: resolvedCwd,
    projectName: wsInfo?.projectName,
    status,
    mtimeMs: resolvedMtime,
    sourcePath: logFile,
    sourceMtimeMs: resolvedMtime,
    sourceSize: resolvedSize,
    preview,
    usage,
    canReply: true,
    canStop: status === "running" || status === "waiting",
    timeline: needFull
      ? foldTimelineItems(rawItems, {
          maxItems: 0,
          sessionStatus: status,
          cwd: resolvedCwd,
          collabCtx,
          currentSessionId: `antigravity:${id}`,
        })
      : undefined,
    extra: {
      ...(pendingQuestion ? { pendingQuestion } : {}),
      ...(agTerminalDone ? { _logTerminalDone: true } : {}),
      ...(inboundCollabHint?.fromRef ? { inboundCollabHint } : {}),
    },
  });
}

function parseSingleAntigravityDir(d, wsInfo, needFull = false, { collabCtx = null } = {}) {
  return withSummaryCache(`ag:${d.logFile}`, d.mtimeMs, needFull, () => {
    if (needFull) {
      return parseAntigravityEntries((onLine) => streamJsonLines(d.logFile, onLine), {
        wsInfo,
        id: d.id,
        logFile: d.logFile,
        mtimeMs: d.mtimeMs,
        size: d.size || 0,
        needFull: true,
        collabCtx,
      });
    }
    const win = readJsonLinesWindow(d.logFile, {
      headBytes: 32768,
      tailBytes: 32768,
    });
    return parseAntigravityEntries(win, {
      wsInfo,
      id: d.id,
      logFile: d.logFile,
      mtimeMs: win.mtimeMs || d.mtimeMs,
      size: win.size || d.size || 0,
      needFull: false,
      collabCtx,
    });
  });
}

export function loadAntigravitySessionDetail(homeDir, sessionId, existingMeta = null, { collabCtx = null } = {}) {
  const full = path.join(homeDir, ".gemini", "antigravity", "brain", sessionId);
  const logCompact = path.join(full, ".system_generated", "logs", "transcript.jsonl");
  const logFull = path.join(full, ".system_generated", "logs", "transcript_full.jsonl");
  const logFile =
    existingMeta?.sourcePath && existsSync(existingMeta.sourcePath)
      ? existingMeta.sourcePath
      : existsSync(logCompact)
      ? logCompact
      : existsSync(logFull)
      ? logFull
      : "";
  if (!logFile) return null;
  try {
    const st = statSync(logFile);
    const wsMap = readAntigravityWorkspaceMap(homeDir);
    return parseSingleAntigravityDir(
      { id: sessionId, full, logFile, mtimeMs: st.mtimeMs, size: st.size },
      wsMap.get(sessionId),
      true,
      { collabCtx }
    );
  } catch {
    return null;
  }
}

export function scanAntigravitySessions(homeDir, detailTargetId = "") {
  const brainDir = path.join(homeDir, ".gemini", "antigravity", "brain");
  if (!existsSync(brainDir)) return [];
  let dirs = [];
  try {
    dirs = readdirSync(brainDir)
      .filter((name) => isUuid(name))
      .map((name) => {
        const full = path.join(brainDir, name);
        const logCompact = path.join(full, ".system_generated", "logs", "transcript.jsonl");
        const logFull = path.join(full, ".system_generated", "logs", "transcript_full.jsonl");
        const logFile = existsSync(logCompact) ? logCompact : existsSync(logFull) ? logFull : "";
        const st = statSync(logFile || full);
        return { id: name, full, logFile, mtimeMs: st.mtimeMs, size: st.size || 0 };
      })
      .filter((d) => d.logFile)
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
      .slice(0, MAX_SESSIONS_PER_ENGINE);
  } catch {
    return [];
  }

  const wsMap = readAntigravityWorkspaceMap(homeDir);
  return dirs.map((d, idx) => {
    const wsInfo = wsMap.get(d.id);
    const needFull = detailTargetId === `antigravity:${d.id}`;
    if (!needFull && idx >= 48) {
      const hit = SUMMARY_CACHE.get(`ag:${d.logFile}`);
      if (hit && hit.mtimeMs === d.mtimeMs) {
        return { ...hit.summary };
      }
      const resolvedCwd = wsInfo?.cwd || "";
      return buildSessionSummary({
        engine: "antigravity",
        sessionId: d.id,
        title: wsInfo?.projectName ? `${wsInfo.projectName} · ${d.id.slice(0, 8)}` : `会话 ${d.id.slice(0, 8)}`,
        cwd: resolvedCwd,
        projectName: wsInfo?.projectName,
        status: "ready",
        mtimeMs: d.mtimeMs,
        sourcePath: d.logFile,
        sourceMtimeMs: d.mtimeMs,
        sourceSize: d.size,
        preview: "",
        canReply: true,
        canStop: false,
      });
    }
    return parseSingleAntigravityDir(d, wsInfo, needFull);
  });
}

export function scanAntigravitySessionIds(homeDir, maxItems) {
  const brainDir = path.join(homeDir, ".gemini", "antigravity", "brain");
  if (!existsSync(brainDir)) return [];
  try {
    return readdirSync(brainDir)
      .filter((name) => isUuid(name))
      .map((name) => {
        const full = path.join(brainDir, name);
        try {
          const st = statSync(full);
          return st.isDirectory() ? { sessionId: name, mtimeMs: st.mtimeMs } : null;
        } catch {
          return null;
        }
      })
      .filter(Boolean)
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
      .slice(0, maxItems)
      .map((item) => ({ engine: "antigravity", sessionId: item.sessionId, updatedAt: new Date(item.mtimeMs).toISOString() }));
  } catch {
    return [];
  }
}
