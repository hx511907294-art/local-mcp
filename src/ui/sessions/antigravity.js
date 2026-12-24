import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

import {
  ANTIGRAVITY_PLACEHOLDER_MODEL_MAP,
  fetchAgyHubModelConfigsCached,
  getCachedAgyModelsForHome,
  resolveAntigravityModelAndEffort,
} from "../../agents/model-catalog.js";
import { readAntigravityNativeMetaMap, readAntigravityWorkspaceMap } from "../../agents/projects.js";
import {
  BACKGROUND_TASK_STALE_TIMEOUT_MS,
  createBackgroundTaskTracker,
  detectAntigravityStorageFromPath,
  feedBackgroundTaskTracker,
  findActiveAntigravityHub,
  findAntigravityTranscriptLocation,
  preferFullAntigravityTranscriptPath,
  resolveAntigravityBrainDirs,
} from "../../agents/providers/antigravity-transcript.js";
import { isUuid } from "../../agents/providers/bin-resolve.js";
import { sanitizeSensitiveText } from "../../agents/store.js";
import { antigravityUsageStep } from "./antigravity-usage.js";
import { stripAntigravityHandoffResourceBlock } from "../handoff.js";
import {
  enrichToolStepWithOutput,
  extractAskQuestionsPayload,
  extractCollabHintsFromCall,
  parseInboundCollabHeader,
} from "../tool-normalizer.js";
import {
  ACTIVE_MTIME_WINDOW_MS,
  DEFAULT_DETAIL_PAGE_LIMIT,
  MAX_SESSIONS_PER_ENGINE,
  SUMMARY_CACHE,
  buildSessionSummary,
  extractAttachmentsFromContentBlocks,
  extractAttachmentsFromTextMetadata,
  extractQuotesFromTextMetadata,
  foldTimelineItems,
  loadJsonlSessionOptimized,
  mergeNormalizedAttachments,
  normalizeToolStep,
  readJsonLinesWindow,
  streamJsonLines,
  stripInjectedXml,
  stripResolvedQuoteTokens,
  summarizeTitle,
  withSummaryCache,
} from "./io-cache.js";

function cleanAntigravityUserText(raw) {
  return stripAntigravityHandoffResourceBlock(stripInjectedXml(raw));
}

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

function isAntigravityRestartNoticeText(text) {
  const clean = String(text || "").trim();
  if (!clean) return false;
  return /^\[Notice\]\s+(?:All your subagents|Your session|Antigravity|The (?:language )?server|All running|Background)/i.test(clean);
}

function extractAntigravitySystemMessageMeta(e) {
  if (!e || e.source !== "SYSTEM" || e.type !== "SYSTEM_MESSAGE") return null;
  const raw = String(e.content || "");
  if (!raw) return null;
  const innerMatch = raw.match(/<SYSTEM_MESSAGE>\s*([\s\S]*?)\s*<\/SYSTEM_MESSAGE>/i);
  const body = innerMatch ? innerMatch[1] : raw;
  const msgMatch = body.match(/^\[Message\]\s+timestamp=[^\n]*?\bsender=([^\s\n]+)\s+priority=[^\s\n]+\s+content=([\s\S]*)$/m);
  if (!msgMatch) return null;
  const sender = String(msgMatch[1] || "").trim();
  if (!sender) return null;
  const content = String(msgMatch[2] || "").trim();
  if (sender.toLowerCase() === "system" && isAntigravityRestartNoticeText(content)) {
    return null;
  }
  return {
    sender,
    isSystem: sender.toLowerCase() === "system",
    isParentUuid: isUuid(sender),
    content,
  };
}

export function extractAntigravitySystemUserMessage(e) {
  const meta = extractAntigravitySystemMessageMeta(e);
  return meta && meta.isSystem ? meta.content : "";
}

const isRunningToken = (val) => /^(?:running|pending|in_progress)$/i.test(String(val || "").trim());
const isWaitingToken = (val) => /(?:wait|pending_confirmation|requires_confirmation|pending_approval)/i.test(String(val || "").trim());

const MAX_OUTBOUND_COLLAB_HINTS = 12;
const ANTIGRAVITY_COLLAB_LINE_RE = /mesh\.mjs|agent_dispatch|agent_notify|agent_result|send_message|invoke_subagent|spawn_agent|send_input|wait_agent|"task"/i;

function isSubagentSpawnToolName(rawName) {
  const key = String(rawName || "")
    .trim()
    .toLowerCase()
    .replace(/[-_\s/]/g, "");
  return (
    key === "invokesubagent" ||
    key === "spawnagent" ||
    key === "subagent" ||
    key === "subagentfork" ||
    key === "spawnteammate"
  );
}

function isGenericAntigravityNativeTitle(title) {
  const clean = String(title || "").trim();
  if (!clean) return true;
  return /^(?:External Notification|New Chat|Untitled|默认标题)$/i.test(clean);
}

const EMPTY_ENTRY_TOOLS = Object.freeze([]);

function extractAntigravityEntryTools(e) {
  if (!e || typeof e !== "object") return EMPTY_ENTRY_TOOLS;
  if (e.type === "USER_INPUT" || e.type === "TOOL_RESPONSE" || e.source === "TOOL") {
    return EMPTY_ENTRY_TOOLS;
  }
  if (
    Array.isArray(e.tool_calls) &&
    !e.function_calls &&
    !e.tool_uses &&
    !e.tool_call &&
    !e.function_call
  ) {
    return e.tool_calls;
  }
  if (
    e.type === "PLANNER_RESPONSE" &&
    !e.tool_calls &&
    !e.function_calls &&
    !e.tool_uses &&
    !e.tool_call &&
    !e.function_call
  ) {
    return EMPTY_ENTRY_TOOLS;
  }
  const list = [];
  if (Array.isArray(e.tool_calls) && e.tool_calls.length > 0) list.push(...e.tool_calls);
  if (Array.isArray(e.function_calls) && e.function_calls.length > 0) list.push(...e.function_calls);
  if (Array.isArray(e.tool_uses) && e.tool_uses.length > 0) list.push(...e.tool_uses);
  if (e.tool_call && typeof e.tool_call === "object") list.push(e.tool_call);
  if (e.function_call && typeof e.function_call === "object") list.push(e.function_call);
  if (list.length > 0) return list;

  if (e.type === "CORTEX_STEP_TYPE_ASK_QUESTION") {
    return [
      {
        id: e.id || e.step_id || `ask_${e.step_index ?? ""}`,
        name: "ask_question",
        status: e.status || "",
        args: e.args ?? e.arguments ?? e.ask_question ?? e.payload ?? e,
      },
    ];
  }
  if (
    e.type === "TOOL_CALL" ||
    e.type === "FUNCTION_CALL" ||
    (typeof e.type === "string" &&
      /^CORTEX_STEP_TYPE_/i.test(e.type) &&
      e.type !== "CORTEX_STEP_TYPE_USER_INPUT" &&
      e.type !== "CORTEX_STEP_TYPE_PLANNER_RESPONSE" &&
      (e.name || e.tool_name || e.args !== undefined || e.arguments !== undefined || e.payload !== undefined))
  ) {
    return [
      {
        id: e.tool_call_id || e.call_id || e.id || e.step_id || `step_${e.step_index ?? ""}`,
        name: e.name || e.tool_name || String(e.type).replace(/^CORTEX_STEP_TYPE_/i, "").toLowerCase(),
        status: e.status || "",
        args: e.args ?? e.arguments ?? e.input ?? e.payload ?? "",
      },
    ];
  }
  return EMPTY_ENTRY_TOOLS;
}

function unwrapJsonQuotedString(raw) {
  const s = String(raw ?? "").trim();
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
    try {
      const parsed = JSON.parse(s);
      if (typeof parsed === "string") return parsed.trim();
    } catch {}
  }
  return s;
}

function extractSubagentRoleFromArgs(rawArgs) {
  if (!rawArgs) return "";
  if (typeof rawArgs === "object") {
    return unwrapJsonQuotedString(rawArgs.Role || rawArgs.role || rawArgs.title || "").slice(0, 80);
  }
  const s = String(rawArgs);
  const m = s.match(/"(?:Role|role)"\s*:\s*"((?:\\.|[^"\\]){1,120})"/);
  if (!m) return "";
  try {
    return unwrapJsonQuotedString(JSON.parse(`"${m[1]}"`)).slice(0, 80);
  } catch {
    return unwrapJsonQuotedString(m[1]).slice(0, 80);
  }
}

function recordSubagentConversationHint(target, rawOut, role = "") {
  if (!rawOut || !rawOut.includes("conversationId")) return "";
  if (!Array.isArray(target?.outboundCollabHints) || target.outboundCollabHints.length >= MAX_OUTBOUND_COLLAB_HINTS) {
    return "";
  }
  const m = rawOut.match(/"conversationId"\s*:\s*"([a-zA-Z0-9_-]{8,})"/);
  if (!m) return "";
  const ref = `antigravity:${m[1]}`;
  if (!target.seenOutRefs.has(ref)) {
    target.seenOutRefs.add(ref);
    target.outboundCollabHints.push({
      targetRef: ref,
      peerEngine: "antigravity",
      isSubagent: true,
      ...(role ? { title: role } : {}),
    });
  }
  return m[1];
}

function collectAntigravityOutboundHints(entryTools, target) {
  if (!Array.isArray(entryTools) || entryTools.length === 0) return;
  if (!Array.isArray(target?.outboundCollabHints)) return;
  const seen = target.seenOutRefs || (target.seenOutRefs = new Set());
  for (const tc of entryTools) {
    if (target.outboundCollabHints.length >= MAX_OUTBOUND_COLLAB_HINTS) break;
    const hints = extractCollabHintsFromCall(tc?.name || "tool", tc?.args ?? tc?.arguments ?? "");
    for (const cHint of hints) {
      if (target.outboundCollabHints.length >= MAX_OUTBOUND_COLLAB_HINTS) break;
      if (cHint?.targetRef && !seen.has(cHint.targetRef)) {
        seen.add(cHint.targetRef);
        target.outboundCollabHints.push(cHint);
      }
    }
    if (isSubagentSpawnToolName(tc?.name)) {
      const role = extractSubagentRoleFromArgs(tc?.args ?? tc?.arguments ?? "");
      const tcId = String(tc?.id || tc?.call_id || tc?.tool_call_id || "").trim();
      if (tcId && role && target.toolRoleById) {
        target.toolRoleById.set(tcId, role);
      }
      const rawOut = String(tc?.output ?? tc?.result ?? "");
      const recordedId = recordSubagentConversationHint(target, rawOut, role);
      if (!recordedId && Array.isArray(target.pendingSubagentRoles)) {
        target.pendingSubagentRoles.push({ role, tcId });
      }
    }
  }
}

const LIVE_HUB_MODEL_CACHE_TTL_MS = 15_000;
const LIVE_HUB_MODEL_CACHE_MAX_SIZE = 128;
const LIVE_HUB_SUMMARIES_TTL_MS = 5_000;
const LIVE_HUB_MODEL_CACHE = new Map();
const LIVE_HUB_MODEL_INFLIGHT = new Map();
let liveHubSummariesCache = { hubKey: "", fetchedAt: 0, summaries: null };

function normalizeLiveModelInfo(info) {
  if (!info || typeof info !== "object") return null;
  const model = String(info.model || "").trim();
  if (!model) return null;
  return {
    model,
    modelLabel: String(info.modelLabel || model).trim(),
    modelEnum: String(info.modelEnum || "").trim(),
    rawPlanModel: String(info.rawPlanModel || "").trim(),
    planExecute: Boolean(info.planExecute),
  };
}

export function resolveAntigravityLiveModelInfo(
  rawPlanModel,
  { planExecute = false, executionModel = "", hubConfigs = null, agyModels = [] } = {}
) {
  const raw = String(rawPlanModel || "").trim();
  if (!raw) return null;
  const isPlanExecute = Boolean(planExecute || String(executionModel || "").trim());
  let resolved = resolveAntigravityModelAndEffort({
    model: raw,
    hubConfigs,
    agyModels,
    allowDefaultFallback: false,
  });
  let effectiveEnum = String(resolved?.enumModel || "").trim().toUpperCase();
  const slugLow = String(resolved?.slugModel || "").trim().toLowerCase();
  const alreadyOrchestrator =
    /orchestrator/i.test(slugLow) ||
    effectiveEnum === "MODEL_PLACEHOLDER_M537" ||
    effectiveEnum === "MODEL_PLACEHOLDER_M667" ||
    effectiveEnum === "MODEL_PLACEHOLDER_M681";
  if (isPlanExecute && !alreadyOrchestrator) {
    let promotedEnum = "";
    if (
      /^gemini-(?:4-)?carbon\b/i.test(slugLow) ||
      effectiveEnum === "MODEL_PLACEHOLDER_M427" ||
      effectiveEnum === "MODEL_PLACEHOLDER_M437" ||
      effectiveEnum === "MODEL_PLACEHOLDER_M438"
    ) {
      promotedEnum = "MODEL_PLACEHOLDER_M667";
    } else if (
      /^gemini-(?:4-)?neon\b/i.test(slugLow) ||
      effectiveEnum === "MODEL_PLACEHOLDER_M532" ||
      effectiveEnum === "MODEL_PLACEHOLDER_M533" ||
      effectiveEnum === "MODEL_PLACEHOLDER_M534" ||
      effectiveEnum === "MODEL_PLACEHOLDER_M535"
    ) {
      promotedEnum = "MODEL_PLACEHOLDER_M537";
    } else if (/\bargon\b/i.test(slugLow)) {
      promotedEnum = "MODEL_PLACEHOLDER_M681";
    }
    if (promotedEnum) {
      resolved = resolveAntigravityModelAndEffort({
        model: promotedEnum,
        hubConfigs,
        agyModels,
        allowDefaultFallback: false,
      });
      effectiveEnum = promotedEnum;
    }
  }
  const staticEntry = effectiveEnum ? ANTIGRAVITY_PLACEHOLDER_MODEL_MAP[effectiveEnum] : null;
  const slugModel = String(resolved?.slugModel || staticEntry?.id || "").trim();
  const label = String(resolved?.label || staticEntry?.label || slugModel || effectiveEnum || raw).trim();
  const model = slugModel || label || effectiveEnum || raw;
  return {
    model,
    modelLabel: label || model,
    modelEnum: effectiveEnum,
    rawPlanModel: raw,
    planExecute: isPlanExecute,
  };
}

function extractModelFromUserInputStep(step, opts) {
  const ui = step?.userInput;
  if (!ui || typeof ui !== "object") return null;
  const plannerCfg =
    ui?.userConfig?.plannerConfig ||
    ui?.cascadeConfig?.plannerConfig ||
    step?.metadata?.cascadeConfig?.plannerConfig ||
    null;
  const planModel = String(
    plannerCfg?.planModel ||
      ui?.requestedModel ||
      ui?.lastUserConfig?.plannerConfig?.planModel ||
      ""
  ).trim();
  if (!planModel) return null;
  const executionModel = String(plannerCfg?.planExecuteConfig?.executionModel || "").trim();
  const planExecute = Boolean(
    ui?.userAgentSpec?.builtinAgent?.defaultAgent?.planExecute || executionModel
  );
  return resolveAntigravityLiveModelInfo(planModel, {
    ...opts,
    planExecute,
    executionModel,
  });
}

export function extractAntigravityLiveModel(payload, { hubConfigs = null, agyModels = [] } = {}) {
  if (!payload || typeof payload !== "object") return null;
  const opts = { hubConfigs, agyModels };
  if (payload.userInput && typeof payload.userInput === "object") {
    return extractModelFromUserInputStep(payload, opts);
  }
  const steps = Array.isArray(payload.steps)
    ? payload.steps
    : Array.isArray(payload?.trajectory?.steps)
    ? payload.trajectory.steps
    : null;
  if (steps && steps.length > 0) {
    for (let i = steps.length - 1; i >= 0; i--) {
      const st = steps[i];
      if (!st || typeof st !== "object") continue;
      if (st.userInput || st.type === "CORTEX_STEP_TYPE_USER_INPUT") {
        const hit = extractModelFromUserInputStep(st, opts);
        if (hit) return hit;
      }
    }
  }
  const convMeta = payload?.response?.conversationMetadata || payload?.conversationMetadata || payload;
  const staticCfg = convMeta?.metadata?.staticConfig || convMeta?.staticConfig || {};
  const metaPlannerCfg =
    staticCfg?.cascadeConfig?.plannerConfig ||
    convMeta?.metadata?.cascadeConfig?.plannerConfig ||
    convMeta?.cascadeConfig?.plannerConfig ||
    null;
  const candidates = [
    metaPlannerCfg?.planModel,
    staticCfg?.builtinAgent?.model,
  ];
  for (const val of candidates) {
    const clean = String(val || "").trim();
    if (!clean) continue;
    const executionModel = String(metaPlannerCfg?.planExecuteConfig?.executionModel || "").trim();
    const planExecute = Boolean(
      staticCfg?.builtinAgent?.defaultAgent?.planExecute || executionModel
    );
    return resolveAntigravityLiveModelInfo(clean, {
      ...opts,
      planExecute,
      executionModel,
    });
  }
  return null;
}

export function getCachedAntigravityLiveModel(sessionId, { maxAgeMs = 60_000 } = {}) {
  const sid = String(sessionId || "").trim();
  if (!sid) return null;
  const hit = LIVE_HUB_MODEL_CACHE.get(sid);
  if (!hit) return null;
  if (maxAgeMs >= 0 && Date.now() - hit.fetchedAt > maxAgeMs) return null;
  return hit;
}

export function setCachedAntigravityLiveModel(sessionId, info, fetchedAt = Date.now()) {
  const sid = String(sessionId || "").trim();
  if (!sid) return;
  const normalized = normalizeLiveModelInfo(info);
  if (!normalized) {
    LIVE_HUB_MODEL_CACHE.delete(sid);
    return;
  }
  LIVE_HUB_MODEL_CACHE.set(sid, { ...normalized, fetchedAt });
  if (LIVE_HUB_MODEL_CACHE.size > LIVE_HUB_MODEL_CACHE_MAX_SIZE) {
    const oldestKey = LIVE_HUB_MODEL_CACHE.keys().next().value;
    if (oldestKey) LIVE_HUB_MODEL_CACHE.delete(oldestKey);
  }
}

export function clearAntigravityLiveModelCache() {
  LIVE_HUB_MODEL_CACHE.clear();
  LIVE_HUB_MODEL_INFLIGHT.clear();
  liveHubSummariesCache = { hubKey: "", fetchedAt: 0, summaries: null };
}

function applyAntigravityLiveModelToSession(session, liveModel) {
  if (!session) return session;
  const normalized = normalizeLiveModelInfo(liveModel);
  if (!normalized) return session;
  return {
    ...session,
    usage: {
      ...(session.usage || {}),
      model: normalized.model,
      ...(normalized.modelLabel ? { modelLabel: normalized.modelLabel } : {}),
    },
  };
}

export async function refreshAntigravityLiveModel(
  homeDir,
  sessionId,
  { hub = null, fetchImpl = null, hubConfigs = null, force = false, timeoutMs = 1500 } = {}
) {
  const sid = String(sessionId || "").trim();
  if (!sid || !isUuid(sid)) return null;
  const activeHub = hub || findActiveAntigravityHub(path.join(homeDir, ".gemini", "antigravity", "daemon"));
  if (!activeHub || !activeHub.httpPort || !activeHub.csrfToken) return null;
  if (!force) {
    const cached = getCachedAntigravityLiveModel(sid, { maxAgeMs: LIVE_HUB_MODEL_CACHE_TTL_MS });
    if (cached) return cached;
  }
  if (LIVE_HUB_MODEL_INFLIGHT.has(sid)) {
    return LIVE_HUB_MODEL_INFLIGHT.get(sid);
  }
  const runFetch = typeof fetchImpl === "function" ? fetchImpl : fetch;
  const postHub = async (method, body) => {
    const res = await runFetch(
      `http://127.0.0.1:${activeHub.httpPort}/exa.language_server_pb.LanguageServerService/${method}`,
      {
        method: "POST",
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          "x-codeium-csrf-token": activeHub.csrfToken,
          "connect-protocol-version": "1",
        },
        body: JSON.stringify(body || {}),
      }
    );
    if (!res.ok) return null;
    return res.json().catch(() => null);
  };
  const promise = (async () => {
    try {
      const effectiveHubConfigs =
        hubConfigs ||
        (await fetchAgyHubModelConfigsCached(homeDir, {
          hub: activeHub,
          fetchImpl: runFetch,
          timeoutMs,
        }).catch(() => null));
      const agyModels = getCachedAgyModelsForHome(homeDir);
      const hubKey = `${activeHub.httpPort}:${activeHub.pid || ""}`;
      let summaries = null;
      if (
        !force &&
        liveHubSummariesCache.hubKey === hubKey &&
        liveHubSummariesCache.summaries &&
        Date.now() - liveHubSummariesCache.fetchedAt < LIVE_HUB_SUMMARIES_TTL_MS
      ) {
        summaries = liveHubSummariesCache.summaries;
      } else {
        const allRes = await postHub("GetAllCascadeTrajectories", {}).catch(() => null);
        if (allRes?.trajectorySummaries && typeof allRes.trajectorySummaries === "object") {
          summaries = allRes.trajectorySummaries;
          liveHubSummariesCache = { hubKey, fetchedAt: Date.now(), summaries };
        }
      }
      const summary = summaries?.[sid] || null;
      const lastUserIdx = Number(summary?.lastUserInputStepIndex);
      let resolved = null;
      if (Number.isInteger(lastUserIdx) && lastUserIdx >= 0) {
        const stepsRes = await postHub("GetCascadeTrajectorySteps", {
          cascadeId: sid,
          stepOffset: lastUserIdx,
          limit: 1,
        }).catch(() => null);
        resolved = extractAntigravityLiveModel(stepsRes, { hubConfigs: effectiveHubConfigs, agyModels });
      }
      if (!resolved) {
        const metaRes = await postHub("GetConversationMetadata", { conversationId: sid }).catch(() => null);
        resolved = extractAntigravityLiveModel(metaRes, { hubConfigs: effectiveHubConfigs, agyModels });
      }
      if (resolved) {
        setCachedAntigravityLiveModel(sid, resolved, Date.now());
        return getCachedAntigravityLiveModel(sid, { maxAgeMs: -1 });
      }
      return null;
    } catch {
      return null;
    }
  })().finally(() => {
    LIVE_HUB_MODEL_INFLIGHT.delete(sid);
  });
  LIVE_HUB_MODEL_INFLIGHT.set(sid, promise);
  return promise;
}

function createAntigravityState({
  wsInfo,
  id,
  logFile,
  needFull = false,
  collabCtx = null,
  headMeta = null,
  existingMeta = null,
  nativeMeta = null,
  liveModel = null,
} = {}) {
  const initialOutHints = Array.isArray(headMeta?.outboundCollabHints) ? [...headMeta.outboundCollabHints] : [];
  return {
    wsInfo,
    id,
    logFile,
    needFull,
    collabCtx,
    nativeMeta,
    liveModel: normalizeLiveModelInfo(liveModel),
    title: headMeta?.title || "",
    inboundCollabHint: headMeta?.inboundCollabHint || null,
    sawDirectUserTurn: Boolean(headMeta?.sawDirectUserTurn),
    truncatedAfterHead: false,
    existingMeta,
    last: null,
    preview: "",
    model: "",
    contextTokens: 0,
    outputTokens: 0,
    usageByStep: new Map(),
    rawItems: [],
    toolMap: new Map(),
    toolNameById: new Map(),
    toolRoleById: new Map(),
    pendingSubagentRoles: [],
    pendingSubagentItems: [],
    pendingAskItems: [],
    pendingToolIds: new Set(),
    openToolCount: 0,
    pendingAskCall: null,
    bgTaskTracker: createBackgroundTaskTracker(),
    outboundCollabHints: initialOutHints,
    seenOutRefs: new Set(initialOutHints.map((h) => h?.targetRef).filter(Boolean)),
  };
}

function processAntigravityLine(line, state) {
  if (!line) return;
  let e;
  try { e = JSON.parse(line); } catch { return; }
  state.last = e;
  feedBackgroundTaskTracker(state.bgTaskTracker, e);
  const time = e.created_at || e.timestamp || "";
  const isRawDirectUser = e.source === "USER" || e.source === "USER_EXPLICIT" || e.type === "USER_INPUT";
  const isDirectUser = isRawDirectUser && !isAntigravityRestartNoticeText(e.content);
  const sysMeta = isRawDirectUser ? null : extractAntigravitySystemMessageMeta(e);
  const systemUserContent = sysMeta?.isSystem ? sysMeta.content : "";
  if (isDirectUser || systemUserContent || (e.type === "GENERIC" && e.source === "USER")) {
    state.sawDirectUserTurn = true;
  }
  const subagentParentContent = sysMeta?.isParentUuid ? sysMeta.content : "";
  const allowAsSubagentSpawn = Boolean(
    sysMeta?.isParentUuid &&
      !state.nativeMeta?.isNativeTopLevel &&
      (state.nativeMeta?.isNativeSubagent || (!state.sawDirectUserTurn && !state.truncatedAfterHead && !state.title))
  );
  const subagentInbound = sysMeta?.isParentUuid
    ? {
        taskId: "",
        fromRef: `antigravity:${sysMeta.sender}`,
        replyTo: `antigravity:${sysMeta.sender}`,
        isSubagent: allowAsSubagentSpawn,
        bodyText: stripInjectedXml(subagentParentContent),
      }
    : null;
  if (subagentInbound && !state.inboundCollabHint) {
    state.inboundCollabHint = subagentInbound;
  }
  const userContent = isDirectUser ? String(e.content || "") : systemUserContent;
  const userAttachments = isDirectUser
    ? mergeNormalizedAttachments(
        Array.isArray(e.media) ? e.media : [],
        extractAttachmentsFromTextMetadata(e.content)
      )
    : [];
  const userQuotes = isDirectUser ? extractQuotesFromTextMetadata(e.content) : [];
  if (!state.title && (userContent || subagentParentContent || userAttachments.length > 0 || userQuotes.length > 0 || (e.type === "GENERIC" && e.source === "USER"))) {
    const titleSource = userContent || subagentParentContent || e.content || "";
    const handoffInfo = cleanAntigravityUserText(titleSource);
    const cleanedBody = handoffInfo.matched ? handoffInfo.text : stripInjectedXml(titleSource);
    if (!state.inboundCollabHint) state.inboundCollabHint = parseInboundCollabHeader(handoffInfo.matched ? cleanedBody : titleSource);
    const cleanedTitleSource =
      userQuotes.length > 0
        ? stripResolvedQuoteTokens(cleanedBody, userQuotes)
        : handoffInfo.matched
        ? cleanedBody
        : titleSource;
    const titleFallback =
      (handoffInfo.matched && handoffInfo.sourceTitle ? handoffInfo.sourceTitle : "") ||
      (userAttachments.length > 0
        ? userAttachments.map((a) => a.name).join(", ")
        : userQuotes.length > 0
        ? userQuotes[0].text
        : "");
    const nextTitle = summarizeTitle(cleanedTitleSource, titleFallback);
    if (nextTitle) state.title = nextTitle;
  }
  if (e.model) state.model = String(e.model);
  const inTok = Number(e.input_tokens || 0) + Number(e.cache_read_tokens || 0) + Number(e.cache_write_tokens || 0);
  if (inTok > 0) state.contextTokens = inTok;
  const outTok = Number(e.output_tokens || 0);
  if (outTok > 0) {
    state.outputTokens = outTok;
  }
  const stepUsage = antigravityUsageStep(e);
  if (Number.isSafeInteger(e.step_index) && e.step_index >= 0) {
    if (stepUsage) state.usageByStep.set(String(e.step_index), stepUsage);
    else state.usageByStep.delete(String(e.step_index));
  }
  if (userContent || subagentParentContent || userAttachments.length > 0 || userQuotes.length > 0 || e.type === "PLANNER_RESPONSE" || e.type === "CORTEX_STEP_TYPE_ASK_QUESTION") {
    const rawPreviewSrc = userContent || subagentParentContent || e.content || "";
    const strippedPreviewBase = cleanAntigravityUserText(rawPreviewSrc);
    const strippedPreview = (strippedPreviewBase.matched ? strippedPreviewBase.text : stripInjectedXml(rawPreviewSrc)).replace(
      /^(?:\[(?:Task|from|reply_to)\b[^\]]*\]\s*)+/i,
      ""
    );
    const c = (userQuotes.length > 0 ? stripResolvedQuoteTokens(strippedPreview, userQuotes) : strippedPreview)
      .replace(/\*\*|__|`/g, "")
      .replace(/^#+\s*/gm, "");
    if (c) state.preview = c.replace(/\s+/g, " ").trim().slice(0, 140);
    else if (userAttachments.length > 0) {
      state.preview = userAttachments.map((a) => a.name).join(", ").slice(0, 140);
    } else if (userQuotes.length > 0) {
      state.preview = userQuotes[0].text.replace(/\s+/g, " ").trim().slice(0, 140);
    }
  }

  const isAskStepEntry = e.type === "CORTEX_STEP_TYPE_ASK_QUESTION";
  const entryTools = extractAntigravityEntryTools(e);
  collectAntigravityOutboundHints(entryTools, state);

  if (isDirectUser || systemUserContent || subagentInbound) {
    if (state.pendingAskCall?.id) {
      state.pendingToolIds.delete(state.pendingAskCall.id);
    }
    state.pendingAskCall = null;
    state.openToolCount = 0;
  } else if (e.type === "TASK_COMPLETE") {
    state.pendingToolIds.clear();
    state.openToolCount = 0;
    state.pendingAskCall = null;
  } else if (e.type === "PLANNER_RESPONSE" || isAskStepEntry) {
    if (entryTools.length === 0 && e.status === "DONE") {
      state.openToolCount = 0;
    }
    for (const tc of entryTools) {
      const tcId = String(tc?.id || tc?.call_id || tc?.tool_call_id || "").trim();
      const tcStat = String(tc?.status || "").trim().toUpperCase();
      const tcClosed =
        tcStat === "DONE" || tcStat === "COMPLETED" || tcStat === "ERROR" || tcStat === "CANCELLED" || tcStat === "CANCELED";
      if (tcId) {
        if (tc?.name || tc?.tool_name) {
          state.toolNameById.set(tcId, String(tc.name || tc.tool_name));
        }
        if (tcClosed) {
          state.pendingToolIds.delete(tcId);
        } else {
          state.pendingToolIds.add(tcId);
        }
      } else if (!tcClosed) {
        state.openToolCount += 1;
      }
    }
    const askTc = [...entryTools]
      .reverse()
      .find((tc) => isAskQuestionToolCall(tc) && !isClosedAskStatus(tc?.status));
    if (askTc && !(isAskStepEntry && isClosedAskStatus(e.status))) {
      state.pendingAskCall = {
        id: String(askTc?.id || "").trim(),
        name: String(askTc?.name || "ask_question").trim() || "ask_question",
        args: askTc?.args ?? askTc?.arguments ?? e.args ?? e.arguments ?? "",
        promptFallback: String(e.content || ""),
        time,
      };
    } else {
      if (state.pendingAskCall?.id) {
        state.pendingToolIds.delete(state.pendingAskCall.id);
      }
      state.pendingAskCall = null;
    }
  } else if (e.type === "GENERIC" && e.source !== "USER") {
    const rawOut = String(e.output ?? e.content ?? "");
    if (
      rawOut &&
      rawOut.includes("conversationId") &&
      (state.pendingSubagentRoles.length > 0 || /Created the following subagent/i.test(rawOut))
    ) {
      const pending = state.pendingSubagentRoles.shift();
      const role = pending?.role || (pending?.tcId ? state.toolRoleById?.get(pending.tcId) || "" : "");
      recordSubagentConversationHint(state, rawOut, role);
    }
    if (!isRunningToken(e.status) && !isWaitingToken(e.status)) {
      if (state.pendingAskCall) {
        if (state.pendingAskCall.id) {
          state.pendingToolIds.delete(state.pendingAskCall.id);
        }
        state.pendingAskCall = null;
      }
      if (state.openToolCount > 0) {
        state.openToolCount -= 1;
      }
    }
  } else if (e.type === "TOOL_RESPONSE" || e.source === "TOOL") {
    const tcId = String(e.tool_call_id || e.call_id || "").trim();
    const respToolName = String(e.name || (tcId ? state.toolNameById.get(tcId) : "") || "");
    const rawOut = String(e.output ?? e.content ?? "");
    if (isSubagentSpawnToolName(respToolName) && rawOut && rawOut.includes("conversationId")) {
      let role = tcId ? state.toolRoleById?.get(tcId) || "" : "";
      if (tcId && state.pendingSubagentRoles.length > 0) {
        const idx = state.pendingSubagentRoles.findIndex((p) => p.tcId === tcId);
        if (idx >= 0) {
          const [matched] = state.pendingSubagentRoles.splice(idx, 1);
          if (!role) role = matched.role || "";
        }
      }
      recordSubagentConversationHint(state, rawOut, role);
    }
    if (tcId) {
      if (isRunningToken(e.status)) {
        state.pendingToolIds.add(tcId);
      } else {
        state.pendingToolIds.delete(tcId);
        if (state.pendingAskCall && state.pendingAskCall.id && tcId === state.pendingAskCall.id) {
          state.pendingAskCall = null;
        }
      }
    } else {
      if (!isRunningToken(e.status) && state.openToolCount > 0) {
        state.openToolCount -= 1;
      }
      if (state.pendingAskCall && !state.pendingAskCall.id && (!e.name || isAskQuestionToolCall({ name: e.name }))) {
        state.pendingAskCall = null;
      }
    }
  }

  if (!state.needFull) return;
  if (isDirectUser || systemUserContent || subagentInbound) {
    state.pendingAskItems = [];
    const rawItemText = subagentInbound ? subagentParentContent : userContent;
    const itemText = isDirectUser && !subagentInbound ? cleanAntigravityUserText(rawItemText).text : rawItemText;
    if (itemText || userAttachments.length > 0 || userQuotes.length > 0) {
      state.rawItems.push({
        kind: "user",
        text: itemText,
        ...(userAttachments.length > 0 ? { attachments: userAttachments } : {}),
        ...(userQuotes.length > 0 ? { quotes: userQuotes } : {}),
        ...(subagentInbound ? { inboundCollab: subagentInbound } : {}),
        time,
      });
    }
  } else if (e.type === "PLANNER_RESPONSE" || isAskStepEntry || entryTools.length > 0) {
    state.pendingAskItems = [];
    if (e.thought || e.thinking) {
      state.rawItems.push({ kind: "thinking", text: e.thought || e.thinking, time });
    }
    if (e.content) {
      state.rawItems.push({
        kind: "assistant",
        text: e.content,
        isStageReply: entryTools.length > 0,
        time,
      });
    }
    for (const tc of entryTools) {
      const step = normalizeToolStep(
        {
          id: tc?.id || tc?.call_id || tc?.tool_call_id || "",
          name: tc?.name || tc?.tool_name || tc?.function?.name || "tool",
          arguments: tc?.args ?? tc?.arguments ?? tc?.input ?? tc?.parameters ?? tc?.function?.arguments ?? "",
          time,
        },
        state.wsInfo?.cwd || ""
      );
      const toolItem = { kind: "tool", ...step };
      state.rawItems.push(toolItem);
      if (toolItem.id) state.toolMap.set(toolItem.id, toolItem);
      if (toolItem.variant === "ask" && !toolItem.id) {
        state.pendingAskItems.push(toolItem);
      }
      if (isSubagentSpawnToolName(tc?.name || tc?.tool_name || tc?.function?.name || "")) {
        state.pendingSubagentItems.push(toolItem);
      }
    }
  } else if (
    (e.type === "TOOL_RESPONSE" || e.type === "FUNCTION_RESPONSE" || e.source === "TOOL") &&
    (e.tool_call_id || e.call_id || e.function_call_id)
  ) {
    const respId = String(e.tool_call_id || e.call_id || e.function_call_id);
    const target = state.toolMap.get(respId);
    if (target) {
      enrichToolStepWithOutput(target, e.content ?? e.output ?? e.response ?? "", {
        isError: Boolean(e.is_error || e.status === "ERROR"),
        sanitize: sanitizeSensitiveText,
      });
      const subIdx = state.pendingSubagentItems.indexOf(target);
      if (subIdx >= 0) state.pendingSubagentItems.splice(subIdx, 1);
      const askIdx = state.pendingAskItems.indexOf(target);
      if (askIdx >= 0) state.pendingAskItems.splice(askIdx, 1);
    }
  } else if (e.type === "GENERIC" && e.source !== "USER") {
    const rawOut = String(e.content ?? e.output ?? e.response ?? "");
    if (rawOut && state.pendingAskItems.length > 0 && (/(?:^|\n)A\d+:/m.test(rawOut) || state.pendingSubagentItems.length === 0)) {
      const target = state.pendingAskItems.shift();
      if (target) {
        const durMatch = rawOut.match(/(?:^|\n)Duration:\s*(?:(\d+)h)?\s*(?:(\d+)m)?\s*(?:(\d+(?:\.\d+)?)s)?/im);
        const durationMs = durMatch
          ? Math.round(
              ((Number(durMatch[1] || 0) * 3600) + (Number(durMatch[2] || 0) * 60) + Number(durMatch[3] || 0)) * 1000
            )
          : 0;
        enrichToolStepWithOutput(target, rawOut, {
          isError: Boolean(e.is_error || e.status === "ERROR"),
          durationMs,
          sanitize: sanitizeSensitiveText,
        });
      }
    } else if (rawOut && rawOut.includes("conversationId") && state.pendingSubagentItems.length > 0) {
      const target = state.pendingSubagentItems.shift();
      if (target) {
        enrichToolStepWithOutput(target, rawOut, {
          isError: Boolean(e.is_error || e.status === "ERROR"),
          sanitize: sanitizeSensitiveText,
        });
      }
    }
  }
}

function resolveAntigravityStatus(state, mtimeMs) {
  const ageMs = Date.now() - mtimeMs;
  const last = state.last;
  const lastToolCalls = Array.isArray(last?.tool_calls) ? last.tool_calls : [];
  const hasActiveBgTask = Boolean(
    state.bgTaskTracker &&
      state.bgTaskTracker.activeTasks.size > 0 &&
      ageMs < BACKGROUND_TASK_STALE_TIMEOUT_MS
  );
  const hasRunningToolStep = Boolean(
    hasActiveBgTask ||
      state.pendingToolIds.size > 0 ||
      state.openToolCount > 0 ||
      isRunningToken(last?.status) ||
      lastToolCalls.some((tc) => isRunningToken(tc?.status))
  );
  const hasWaitingToolStep = Boolean(
    isWaitingToken(last?.status) || lastToolCalls.some((tc) => isWaitingToken(tc?.status))
  );
  const agTerminalDone = Boolean(
    !hasWaitingToolStep &&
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
    if (state.pendingAskCall && ageMs < 86_400_000) {
      status = "waiting";
      const parsedAsk = extractAskQuestionsPayload(state.pendingAskCall.args, {
        sanitize: sanitizeSensitiveText,
        fallbackPrompt: stripInjectedXml(state.pendingAskCall.promptFallback || ""),
      });
      if (parsedAsk && parsedAsk.questions.length > 0) {
        pendingQuestion = {
          toolName: state.pendingAskCall.name || "ask_question",
          stepId: state.pendingAskCall.id || "",
          time: state.pendingAskCall.time || "",
          questions: parsedAsk.questions,
        };
        if (!state.preview || last.type === "CORTEX_STEP_TYPE_ASK_QUESTION" || !String(last.content || "").trim()) {
          const firstQ = parsedAsk.questions[0]?.question || "";
          if (firstQ) state.preview = firstQ.replace(/\s+/g, " ").trim().slice(0, 140);
        }
      }
    } else if (hasWaitingToolStep && ageMs < 86_400_000) {
      status = "waiting";
    } else if (
      ageMs < (hasActiveBgTask ? BACKGROUND_TASK_STALE_TIMEOUT_MS : hasRunningToolStep ? 180_000 : ACTIVE_MTIME_WINDOW_MS) &&
      (!agTerminalDone || hasRunningToolStep)
    ) {
      status = "running";
    }
  }
  return { status, agTerminalDone, pendingQuestion, hasActiveBgTask };
}

function applyAntigravityNativeStatus(summary, nativeMeta, daemonAlive) {
  if (!summary || !daemonAlive || !nativeMeta) return summary;
  const rawSt = String(nativeMeta.status || "").trim();
  if (!rawSt) return summary;
  const isWaiting = /WAITING/i.test(rawSt);
  const isRunning = !isWaiting && /RUNNING|IN_PROGRESS/i.test(rawSt);
  const isIdle = !isWaiting && !isRunning && /IDLE|COMPLETED|DONE/i.test(rawSt);
  const nextMtime = Math.max(Number(summary.mtimeMs) || 0, Number(nativeMeta.updatedAtMs) || 0);
  if (isWaiting) {
    return {
      ...summary,
      status: "waiting",
      canStop: true,
      _liveAuthoritative: true,
      _logTerminalDone: false,
      ...(nextMtime > (Number(summary.mtimeMs) || 0)
        ? { mtimeMs: nextMtime, updatedAt: new Date(nextMtime).toISOString() }
        : {}),
    };
  }
  if (isRunning) {
    if (summary.status === "waiting" && (summary.pendingQuestion || summary.pendingPermission)) {
      return {
        ...summary,
        canStop: true,
        _liveAuthoritative: true,
        _logTerminalDone: false,
      };
    }
    const next = {
      ...summary,
      status: "running",
      canStop: true,
      _liveAuthoritative: true,
      _logTerminalDone: false,
      ...(nextMtime > (Number(summary.mtimeMs) || 0)
        ? { mtimeMs: nextMtime, updatedAt: new Date(nextMtime).toISOString() }
        : {}),
    };
    delete next.pendingQuestion;
    delete next.pendingPermission;
    return next;
  }
  if (isIdle) {
    if (summary._hasActiveBgTask) {
      return summary;
    }
    const srcMtime = Number(summary.sourceMtimeMs || summary.mtimeMs || 0);
    const nativeUpd = Number(nativeMeta.updatedAtMs || 0);
    if (nativeUpd === 0 || nativeUpd >= srcMtime - 2000) {
      const next = {
        ...summary,
        status: "ready",
        canStop: false,
        _logTerminalDone: true,
        _liveAuthoritative: true,
      };
      delete next.pendingQuestion;
      delete next.pendingPermission;
      return next;
    }
  }
  return summary;
}

function finalizeAntigravityState(state, { mtimeMs, size = 0, foldedTimeline, hasTruncatedHead = false } = {}) {
  const { status, agTerminalDone, pendingQuestion, hasActiveBgTask } = resolveAntigravityStatus(state, mtimeMs);
  if (state.needFull && status === "waiting" && state.pendingAskCall) {
    const waitId = String(state.pendingAskCall.id || "").trim();
    const waitItem =
      (waitId && state.toolMap.get(waitId)) ||
      [...state.rawItems].reverse().find((it) => it?.kind === "tool" && it.variant === "ask" && !it.outputPreview);
    if (waitItem) waitItem.status = "waiting";
  }
  const nativeMeta = state.nativeMeta || null;
  const resolvedCwd = state.wsInfo?.cwd || nativeMeta?.cwd || state.existingMeta?.cwd || "";
  const nativeTitle =
    nativeMeta && !isGenericAntigravityNativeTitle(nativeMeta.title)
      ? summarizeTitle(nativeMeta.title)
      : "";
  const title = nativeTitle || state.title || state.existingMeta?.title || summarizeTitle(state.preview, `会话 ${state.id.slice(0, 8)}`);
  const liveModelId = String(state.liveModel?.model || "").trim();
  const liveModelLabel = String(state.liveModel?.modelLabel || "").trim();
  const effModel = liveModelId || state.model || state.existingMeta?.usage?.model || "";
  const effContext = state.contextTokens || state.existingMeta?.usage?.contextTokens || 0;
  const totals = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, totalTokens: 0 };
  const hasCompleteUsage = state.needFull && !hasTruncatedHead && !state.truncatedAfterHead &&
    path.basename(String(state.logFile || "")) === "transcript_full.jsonl" && state.usageByStep.size > 0;
  const previousUsage = state.existingMeta?.usage;
  const preservePrevious = previousUsage?.usageVersion === 2 &&
    Number(state.existingMeta?.sourceMtimeMs || 0) > 0 && Number(mtimeMs || 0) > 0 &&
    Math.abs(Number(state.existingMeta?.sourceMtimeMs || 0) - Number(mtimeMs || 0)) <= 0.5;
  if (hasCompleteUsage) {
    for (const step of state.usageByStep.values()) {
      totals.inputTokens += step.inputTokens;
      totals.outputTokens += step.outputTokens;
      totals.cacheReadTokens += step.cacheReadTokens;
      totals.cacheCreationTokens += step.cacheCreationTokens;
      totals.totalTokens += step.inputTokens + step.outputTokens + step.cacheReadTokens + step.cacheCreationTokens;
    }
  }
  const totalInput = totals.inputTokens + totals.cacheReadTokens + totals.cacheCreationTokens;
  const usage =
    effModel || effContext > 0 || hasCompleteUsage || preservePrevious
      ? {
          ...(effModel ? { model: effModel } : {}),
          ...(liveModelId && liveModelLabel ? { modelLabel: liveModelLabel } : {}),
          ...(effContext > 0 ? { contextTokens: effContext } : {}),
          ...(hasCompleteUsage && !preservePrevious ? { ...totals, cacheHitRate: totalInput ? totals.cacheReadTokens / totalInput : null, inputTokenSemantics: 2, usageVersion: 2, usageSource: "agy-transcript" } : {}),
          ...(preservePrevious ? {
            inputTokens: previousUsage.inputTokens,
            outputTokens: previousUsage.outputTokens,
            cacheReadTokens: previousUsage.cacheReadTokens,
            cacheCreationTokens: previousUsage.cacheCreationTokens,
            cacheHitRate: previousUsage.cacheHitRate,
            totalTokens: previousUsage.totalTokens,
            inputTokenSemantics: 2,
            usageVersion: 2,
            usageSource: previousUsage.usageSource,
          } : {}),
        }
      : undefined;

  let effectiveInboundHint = state.inboundCollabHint?.fromRef ? state.inboundCollabHint : null;
  let subagentExtra = { _subagentAuthoritative: true };
  if (nativeMeta?.isNativeTopLevel) {
    subagentExtra = {
      _subagentAuthoritative: true,
      _nativeTopLevel: true,
      isSubagent: false,
    };
    if (effectiveInboundHint?.isSubagent) {
      effectiveInboundHint = { ...effectiveInboundHint, isSubagent: false };
    }
  } else if (nativeMeta?.isNativeSubagent) {
    subagentExtra = {
      _subagentAuthoritative: true,
      isSubagent: true,
      ...(nativeMeta.parentConversationId ? { parentSessionId: `antigravity:${nativeMeta.parentConversationId}` } : {}),
    };
  } else if (effectiveInboundHint?.isSubagent) {
    subagentExtra = {
      _subagentAuthoritative: true,
      isSubagent: true,
      parentSessionId: effectiveInboundHint.fromRef,
    };
  } else {
    subagentExtra = {
      _subagentAuthoritative: true,
      isSubagent: false,
    };
  }

  const ageMs = Date.now() - mtimeMs;
  const trackerFresh = Boolean(state.bgTaskTracker && ageMs < BACKGROUND_TASK_STALE_TIMEOUT_MS);
  const logTasksDir = state.logFile ? path.resolve(path.dirname(state.logFile), "..", "tasks") : "";
  const activeBackgroundTasks = trackerFresh
    ? Array.from(state.bgTaskTracker.activeTasks.values()).map((t) => ({
        taskId: t.taskId,
        kind: t.kind || "background_task",
        summary: t.summary || t.toolSummary || t.description || t.commandLine || t.taskId,
        ...(t.toolSummary ? { toolSummary: t.toolSummary } : {}),
        ...(t.commandLine ? { commandLine: t.commandLine } : {}),
        ...(t.description ? { description: t.description } : {}),
        startedAt: t.startedAt || t.createdAt || "",
        ...(logTasksDir && t.taskId ? { logPath: path.join(logTasksDir, `${t.taskId}.log`) } : {}),
      }))
    : [];
  const activeSubagents = trackerFresh
    ? Array.from(state.bgTaskTracker.pendingSubagents.values()).map((s) => ({
        conversationId: s.conversationId,
        sessionId: `antigravity:${s.conversationId}`,
        role: s.role || "",
        ...(s.typeName ? { typeName: s.typeName } : {}),
        startedAt: s.startedAt || s.createdAt || "",
      }))
    : [];

  return buildSessionSummary({
    engine: "antigravity",
    sessionId: state.id,
    title,
    cwd: resolvedCwd,
    projectName: state.wsInfo?.projectName || nativeMeta?.projectName || state.existingMeta?.projectName,
    status,
    mtimeMs,
    sourcePath: state.logFile,
    sourceMtimeMs: mtimeMs,
    sourceSize: size,
    preview: state.preview,
    usage,
    canReply: true,
    canStop: status === "running" || status === "waiting",
    timeline: state.needFull
      ? foldedTimeline !== undefined
        ? foldedTimeline
        : foldTimelineItems(state.rawItems, {
            maxItems: 0,
            sessionStatus: status,
            cwd: resolvedCwd,
            collabCtx: state.collabCtx,
            currentSessionId: `antigravity:${state.id}`,
          })
      : undefined,
    extra: {
      antigravityStorage: detectAntigravityStorageFromPath(state.logFile),
      activeBackgroundTasks,
      activeSubagents,
      ...(pendingQuestion ? { pendingQuestion } : {}),
      ...(agTerminalDone ? { _logTerminalDone: true } : {}),
      ...(hasActiveBgTask ? { _hasActiveBgTask: true } : {}),
      ...(effectiveInboundHint?.fromRef ? { inboundCollabHint: effectiveInboundHint } : {}),
      ...(state.outboundCollabHints.length > 0 ? { outboundCollabHints: state.outboundCollabHints } : {}),
      ...subagentExtra,
    },
  });
}

export function parseAntigravityEntries(linesOrStream, { wsInfo, id, logFile, mtimeMs, size = 0, needFull = false, collabCtx = null, nativeMeta = null, liveModel = null } = {}) {
  const state = createAntigravityState({ wsInfo, id, logFile, needFull, collabCtx, nativeMeta, liveModel });

  let resolvedMtime = mtimeMs;
  let resolvedSize = size;
  if (typeof linesOrStream === "function") {
    const st = linesOrStream((line) => processAntigravityLine(line, state));
    if (st?.mtimeMs) resolvedMtime = st.mtimeMs;
    if (st?.size >= 0) resolvedSize = st.size;
  } else {
    const headList = linesOrStream.headLines || [];
    const tailList = linesOrStream.tailLines || [];
    for (const line of headList) {
      if (state.title && !ANTIGRAVITY_COLLAB_LINE_RE.test(line)) continue;
      try {
        const obj = JSON.parse(line);
        const isRawDirectUser = obj.source === "USER" || obj.source === "USER_EXPLICIT" || obj.type === "USER_INPUT";
        const isDirectUser = isRawDirectUser && !isAntigravityRestartNoticeText(obj.content);
        const sysMeta = isRawDirectUser ? null : extractAntigravitySystemMessageMeta(obj);
        const isSysUser = Boolean(sysMeta?.isSystem);
        if (isDirectUser || isSysUser || (obj.type === "GENERIC" && obj.source === "USER")) {
          state.sawDirectUserTurn = true;
        }
        const sysUser = sysMeta?.isSystem || sysMeta?.isParentUuid ? sysMeta.content : "";
        if (sysMeta?.isParentUuid && !state.inboundCollabHint) {
          const allowSub = Boolean(
            !nativeMeta?.isNativeTopLevel &&
              (nativeMeta?.isNativeSubagent || (!state.sawDirectUserTurn && !state.title))
          );
          state.inboundCollabHint = {
            taskId: "",
            fromRef: `antigravity:${sysMeta.sender}`,
            replyTo: `antigravity:${sysMeta.sender}`,
            isSubagent: allowSub,
            bodyText: stripInjectedXml(sysMeta.content),
          };
        }
        if (!state.title && (isDirectUser || sysUser || (obj.type === "GENERIC" && obj.source === "USER"))) {
          const srcTxt = sysUser || obj.content || "";
          const cleaned = cleanAntigravityUserText(srcTxt);
          if (!state.inboundCollabHint) state.inboundCollabHint = parseInboundCollabHeader(cleaned.matched ? cleaned.text : srcTxt);
          const titleSrc = cleaned.matched ? cleaned.text || cleaned.sourceTitle : srcTxt;
          const nextTitle = summarizeTitle(titleSrc);
          if (nextTitle) state.title = nextTitle;
        }
        const entryTools = extractAntigravityEntryTools(obj);
        for (const tc of entryTools) {
          const tcId = String(tc?.id || tc?.call_id || tc?.tool_call_id || "").trim();
          if (tcId && (tc?.name || tc?.tool_name)) {
            state.toolNameById.set(tcId, String(tc.name || tc.tool_name));
          }
        }
        collectAntigravityOutboundHints(entryTools, state);
        if (
          obj.type === "GENERIC" &&
          obj.source !== "USER" &&
          state.pendingSubagentRoles.length > 0
        ) {
          const rawOut = String(obj.output ?? obj.content ?? "");
          if (rawOut && rawOut.includes("conversationId")) {
            const pending = state.pendingSubagentRoles.shift();
            const role = pending?.role || (pending?.tcId ? state.toolRoleById?.get(pending.tcId) || "" : "");
            recordSubagentConversationHint(state, rawOut, role);
          }
        }
      } catch {}
    }
    if (headList !== tailList) {
      state.truncatedAfterHead = true;
    }
    for (const line of tailList) {
      processAntigravityLine(line, state);
    }
  }

  return finalizeAntigravityState(state, { mtimeMs: resolvedMtime, size: resolvedSize });
}

function parseSingleAntigravityDir(d, wsInfo, needFull = false, { collabCtx = null, nativeMeta = null, daemonAlive = false } = {}) {
  const storage = d.storage || detectAntigravityStorageFromPath(d.logFile);
  const isDesktop = storage === "desktop";
  const parsed = withSummaryCache(`ag:${d.logFile}`, d.mtimeMs, needFull, () => {
    if (needFull) {
      return parseAntigravityEntries((onLine) => streamJsonLines(d.logFile, onLine), {
        wsInfo,
        id: d.id,
        logFile: d.logFile,
        mtimeMs: d.mtimeMs,
        size: d.size || 0,
        needFull: true,
        collabCtx,
        nativeMeta: isDesktop ? nativeMeta : null,
      });
    }
    const win = readJsonLinesWindow(d.logFile, {
      headBytes: 131072,
      tailBytes: 65536,
    });
    return parseAntigravityEntries(win, {
      wsInfo,
      id: d.id,
      logFile: d.logFile,
      mtimeMs: win.mtimeMs || d.mtimeMs,
      size: win.size || d.size || 0,
      needFull: false,
      collabCtx,
      nativeMeta: isDesktop ? nativeMeta : null,
    });
  });
  const withStorage =
    parsed && parsed.antigravityStorage !== storage
      ? { ...parsed, antigravityStorage: storage }
      : parsed;
  const withLiveModel =
    isDesktop && daemonAlive
      ? applyAntigravityLiveModelToSession(withStorage, getCachedAntigravityLiveModel(d.id))
      : withStorage;
  return isDesktop ? applyAntigravityNativeStatus(withLiveModel, nativeMeta, daemonAlive) : withLiveModel;
}

export function loadAntigravitySessionDetail(
  homeDir,
  sessionId,
  existingMeta = null,
  { collabCtx = null, tailOnly = false, tailLimit = DEFAULT_DETAIL_PAGE_LIMIT, allowIncremental = true } = {}
) {
  const located =
    existingMeta?.sourcePath && existsSync(existingMeta.sourcePath)
      ? {
          filePath: preferFullAntigravityTranscriptPath(existingMeta.sourcePath),
          storage: detectAntigravityStorageFromPath(existingMeta.sourcePath),
        }
      : findAntigravityTranscriptLocation(sessionId, { homeDir });
  const logFile = located?.filePath || "";
  if (!logFile) return null;
  try {
    const storage = located?.storage || detectAntigravityStorageFromPath(logFile);
    const isDesktop = storage === "desktop";
    const nativeMeta = isDesktop ? readAntigravityNativeMetaMap(homeDir).get(sessionId) || null : null;
    const daemonAlive = isDesktop
      ? Boolean(findActiveAntigravityHub(path.join(homeDir, ".gemini", "antigravity", "daemon")))
      : false;
    const liveModel = isDesktop && daemonAlive ? getCachedAntigravityLiveModel(sessionId) : null;
    if (isDesktop && daemonAlive && !getCachedAntigravityLiveModel(sessionId, { maxAgeMs: LIVE_HUB_MODEL_CACHE_TTL_MS })) {
      void refreshAntigravityLiveModel(homeDir, sessionId).catch(() => {});
    }
    const wsInfo = existingMeta?.cwd
      ? { cwd: existingMeta.cwd, projectName: existingMeta.projectName || path.basename(existingMeta.cwd) }
      : nativeMeta?.cwd
      ? { cwd: nativeMeta.cwd, projectName: nativeMeta.projectName || path.basename(nativeMeta.cwd) }
      : readAntigravityWorkspaceMap(homeDir).get(sessionId);
    const loaded = loadJsonlSessionOptimized({
      cacheKey: `ag:${logFile}`,
      filePath: logFile,
      tailOnly,
      tailLimit,
      allowIncremental,
      headBytes: 32768,
      createHeadMeta: () => ({ title: "", inboundCollabHint: null, sawDirectUserTurn: false, done: false }),
      extractHeadLine: (line, headMeta) => {
        try {
          const obj = JSON.parse(line);
          const isDirectUser = obj.source === "USER" || obj.source === "USER_EXPLICIT" || obj.type === "USER_INPUT";
          const sysMeta = isDirectUser ? null : extractAntigravitySystemMessageMeta(obj);
          if (isDirectUser || sysMeta?.isSystem || (obj.type === "GENERIC" && obj.source === "USER")) {
            headMeta.sawDirectUserTurn = true;
          }
          const sysUser = sysMeta?.isSystem || sysMeta?.isParentUuid ? sysMeta.content : "";
          if (sysMeta?.isParentUuid && !headMeta.inboundCollabHint) {
            const allowSub = Boolean(
              !nativeMeta?.isNativeTopLevel &&
                (nativeMeta?.isNativeSubagent || (!headMeta.sawDirectUserTurn && !headMeta.title))
            );
            headMeta.inboundCollabHint = {
              taskId: "",
              fromRef: `antigravity:${sysMeta.sender}`,
              replyTo: `antigravity:${sysMeta.sender}`,
              isSubagent: allowSub,
              bodyText: stripInjectedXml(sysMeta.content),
            };
          }
          if (!headMeta.title && (isDirectUser || sysUser || (obj.type === "GENERIC" && obj.source === "USER"))) {
            const srcTxt = sysUser || obj.content || "";
            const cleaned = cleanAntigravityUserText(srcTxt);
            if (!headMeta.inboundCollabHint) headMeta.inboundCollabHint = parseInboundCollabHeader(cleaned.matched ? cleaned.text : srcTxt);
            const titleSrc = cleaned.matched ? cleaned.text || cleaned.sourceTitle : srcTxt;
            const nextTitle = summarizeTitle(titleSrc);
            if (nextTitle) {
              headMeta.title = nextTitle;
              headMeta.done = true;
            }
          }
        } catch {}
      },
      createParserState: (headMeta) =>
        createAntigravityState({ wsInfo, id: sessionId, logFile, needFull: true, collabCtx, headMeta, existingMeta, nativeMeta, liveModel }),
      processLine: processAntigravityLine,
      resolveStatus: (state, st) => resolveAntigravityStatus(state, st.mtimeMs).status,
      getFoldOptions: (state, status) => ({
        sessionStatus: status,
        cwd: state.wsInfo?.cwd || state.existingMeta?.cwd || "",
        collabCtx,
        currentSessionId: `antigravity:${sessionId}`,
      }),
      finalizeSession: (state, { st, foldedTimeline, hasTruncatedHead }) =>
        finalizeAntigravityState(state, { mtimeMs: st.mtimeMs, size: st.size, foldedTimeline, hasTruncatedHead }),
    });
    const withStorage = loaded && loaded.antigravityStorage !== storage
      ? { ...loaded, antigravityStorage: storage }
      : loaded;
    const withLiveModel =
      isDesktop && daemonAlive
        ? applyAntigravityLiveModelToSession(withStorage, liveModel)
        : withStorage;
    return isDesktop ? applyAntigravityNativeStatus(withLiveModel, nativeMeta, daemonAlive) : withLiveModel;
  } catch {
    return null;
  }
}

const ANTIGRAVITY_DIR_CACHE = new Map();

function statQuiet(filePath) {
  try {
    return statSync(filePath, { throwIfNoEntry: false }) || null;
  } catch {
    return null;
  }
}

export function scanAntigravitySessions(homeDir, detailTargetId = "") {
  const dirById = new Map();
  for (const { storage, dir: brainDir } of resolveAntigravityBrainDirs(homeDir)) {
    if (!existsSync(brainDir)) continue;
    try {
      const names = readdirSync(brainDir).filter((name) => isUuid(name));
      let dirCache = ANTIGRAVITY_DIR_CACHE.get(brainDir);
      if (!dirCache) {
        dirCache = new Map();
        if (ANTIGRAVITY_DIR_CACHE.size > 16) ANTIGRAVITY_DIR_CACHE.clear();
        ANTIGRAVITY_DIR_CACHE.set(brainDir, dirCache);
      }
      const seen = new Set();
      for (const name of names) {
        seen.add(name);
        const full = path.join(brainDir, name);
        const cached = dirCache.get(name);
        let logFile = "";
        let mtimeMs = 0;
        let size = 0;

        if (cached && cached.logFile) {
          let candidate = cached.logFile;
          if (path.basename(candidate) === "transcript.jsonl") {
            const promoted = preferFullAntigravityTranscriptPath(candidate);
            if (promoted !== candidate) {
              candidate = promoted;
              dirCache.set(name, { logFile: candidate, dirMtimeMs: 0 });
            }
          }
          const st = statQuiet(candidate);
          if (st) {
            logFile = candidate;
            mtimeMs = st.mtimeMs;
            size = st.size || 0;
          }
        } else if (cached && cached.logFile === "") {
          const dirSt = statQuiet(full);
          if (dirSt && dirSt.mtimeMs === cached.dirMtimeMs) {
            continue;
          }
        }

        if (!logFile) {
          const logFull = path.join(full, ".system_generated", "logs", "transcript_full.jsonl");
          let st = statQuiet(logFull);
          if (st) {
            logFile = logFull;
            mtimeMs = st.mtimeMs;
            size = st.size || 0;
          } else {
            const logCompact = path.join(full, ".system_generated", "logs", "transcript.jsonl");
            st = statQuiet(logCompact);
            if (st) {
              logFile = logCompact;
              mtimeMs = st.mtimeMs;
              size = st.size || 0;
            }
          }
          if (logFile) {
            dirCache.set(name, { logFile, dirMtimeMs: 0 });
          } else {
            const dirSt = statQuiet(full);
            dirCache.set(name, { logFile: "", dirMtimeMs: dirSt ? dirSt.mtimeMs : 0 });
            continue;
          }
        }

        const prev = dirById.get(name);
        if (!prev || mtimeMs >= prev.mtimeMs) {
          dirById.set(name, { id: name, full, logFile, mtimeMs, size, storage });
        }
      }
      if (dirCache.size > seen.size) {
        for (const key of dirCache.keys()) {
          if (!seen.has(key)) dirCache.delete(key);
        }
      }
    } catch {
      continue;
    }
  }
  const dirs = [...dirById.values()]
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, MAX_SESSIONS_PER_ENGINE);
  if (dirs.length === 0) return [];

  const wsMap = readAntigravityWorkspaceMap(homeDir);
  const nativeMap = readAntigravityNativeMetaMap(homeDir);
  const daemonAlive = Boolean(findActiveAntigravityHub(path.join(homeDir, ".gemini", "antigravity", "daemon")));
  return dirs.map((d, idx) => {
    const isDesktop = d.storage === "desktop";
    const nativeMeta = isDesktop ? nativeMap.get(d.id) || null : null;
    const wsInfo =
      wsMap.get(d.id) ||
      (nativeMeta?.cwd ? { cwd: nativeMeta.cwd, projectName: nativeMeta.projectName } : undefined);
    const needFull = detailTargetId === `antigravity:${d.id}`;
    const isNativeActive = Boolean(isDesktop && daemonAlive && nativeMeta?.status && /RUNNING|IN_PROGRESS|WAITING/i.test(nativeMeta.status));
    if (!needFull && !isNativeActive && idx >= 48) {
      const hit = SUMMARY_CACHE.get(`ag:${d.logFile}`);
      if (hit && hit.mtimeMs === d.mtimeMs) {
        const cached = { ...hit.summary, antigravityStorage: d.storage };
        if (nativeMeta) {
          cached._subagentAuthoritative = true;
          if (nativeMeta.isNativeTopLevel) {
            cached._nativeTopLevel = true;
            cached.isSubagent = false;
            delete cached.parentSessionId;
          } else {
            cached.isSubagent = true;
            if (nativeMeta.parentConversationId) {
              cached.parentSessionId = `antigravity:${nativeMeta.parentConversationId}`;
            }
          }
          if (!isGenericAntigravityNativeTitle(nativeMeta.title)) {
            cached.title = summarizeTitle(nativeMeta.title);
          }
        }
        return isDesktop ? applyAntigravityNativeStatus(cached, nativeMeta, daemonAlive) : cached;
      }
      const resolvedCwd = wsInfo?.cwd || "";
      const nativeTitle =
        nativeMeta && !isGenericAntigravityNativeTitle(nativeMeta.title)
          ? summarizeTitle(nativeMeta.title)
          : "";
      const lazyExtra = {
        antigravityStorage: d.storage,
        ...(nativeMeta
          ? nativeMeta.isNativeTopLevel
            ? { _subagentAuthoritative: true, _nativeTopLevel: true, isSubagent: false }
            : {
                _subagentAuthoritative: true,
                isSubagent: true,
                ...(nativeMeta.parentConversationId ? { parentSessionId: `antigravity:${nativeMeta.parentConversationId}` } : {}),
              }
          : {}),
      };
      const summary = buildSessionSummary({
        engine: "antigravity",
        sessionId: d.id,
        title: nativeTitle || (wsInfo?.projectName ? `${wsInfo.projectName} · ${d.id.slice(0, 8)}` : `会话 ${d.id.slice(0, 8)}`),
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
        extra: lazyExtra,
      });
      return isDesktop ? applyAntigravityNativeStatus(summary, nativeMeta, daemonAlive) : summary;
    }
    return parseSingleAntigravityDir(d, wsInfo, needFull, { nativeMeta, daemonAlive });
  });
}

export function scanAntigravitySessionIds(homeDir, maxItems) {
  const byId = new Map();
  for (const { dir: brainDir } of resolveAntigravityBrainDirs(homeDir)) {
    if (!existsSync(brainDir)) continue;
    try {
      for (const name of readdirSync(brainDir).filter((n) => isUuid(n))) {
        const full = path.join(brainDir, name);
        try {
          const st = statSync(full);
          if (!st.isDirectory()) continue;
          const prev = byId.get(name);
          if (!prev || st.mtimeMs >= prev.mtimeMs) {
            byId.set(name, { sessionId: name, mtimeMs: st.mtimeMs });
          }
        } catch {
          continue;
        }
      }
    } catch {
      continue;
    }
  }
  return [...byId.values()]
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, maxItems)
    .map((item) => ({ engine: "antigravity", sessionId: item.sessionId, updatedAt: new Date(item.mtimeMs).toISOString() }));
}
