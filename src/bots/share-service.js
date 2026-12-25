import { createHash, randomUUID } from "node:crypto";
import { resolveTerminalDeliveryStatusFromTask } from "./store.js";
import {
  BOT_SHARE_MAX_MESSAGE_LENGTH,
  formatExternalShareEnvelope,
  normalizeShareChannel,
  sanitizeExternalLabel,
} from "./share-auth.js";

const DEFAULT_SHARE_RATE_LIMIT_PER_HOUR = 30;
const IP_PREVIEW_LIMIT_PER_MIN = 60;
const IP_MESSAGE_LIMIT_PER_MIN = 15;
const IP_AUTH_FAIL_LIMIT_PER_MIN = 20;
const MAX_BOT_ACTIVE_QUEUE = 8;
const MAX_SHARE_ACTIVE_QUEUE = 4;
const MAX_WAIT_MS = 60_000;
const DRAIN_RETRY_MS = 500;
const RESTART_MISSING_GRACE_MS = 60_000;
const TERMINAL_STATUSES = new Set(["completed", "failed", "cancelled", "timed_out", "expired", "unverified"]);
const ACTIVE_SESSION_STATUSES = new Set(["running", "waiting", "queued", "busy", "working"]);

function createShareError(message, { status = 400, code = "BOT_SHARE_ERROR" } = {}) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

function sha256Hex(value) {
  return createHash("sha256").update(String(value ?? ""), "utf8").digest("hex");
}

function isAssistantTimelineItem(item) {
  if (!item || typeof item !== "object") return false;
  const role = String(item.role || item.kind || "").toLowerCase();
  return role === "assistant" && typeof item.text === "string" && item.text.trim().length > 0;
}

function extractAssistantTexts(detail) {
  const timeline = Array.isArray(detail?.session?.timeline) ? detail.session.timeline : [];
  const out = [];
  for (const item of timeline) {
    if (isAssistantTimelineItem(item)) out.push(item.text);
  }
  return out;
}

function extractTaskReplyText(task) {
  if (!task || typeof task !== "object") return "";
  for (const key of ["resultText", "output", "reply", "text", "summary"]) {
    const val = task[key];
    if (typeof val === "string" && val.trim()) return val;
  }
  return "";
}

function publicDeliveryView(row) {
  if (!row) return null;
  return {
    ok: true,
    deliveryId: row.delivery_id,
    status: row.status,
    reply: row.reply_text || "",
    error: row.error_message || "",
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    completedAt: row.completed_at || null,
  };
}

export function createBotShareService({
  getBotStore,
  sessionCtl,
  config = null,
  getTask = () => null,
  peekTask = null,
  audit = null,
  renderContext = null,
  buildDispatchContext = null,
  resolveAllowedPath = null,
  broadcastBotUpdate = null,
  now = () => Date.now(),
} = {}) {
  const ipBuckets = new Map();
  const shareHourBuckets = new Map();
  const drainingBots = new Set();
  const drainRequested = new Set();
  const drainTimers = new Map();
  const waiters = new Map();
  let closed = false;

  function pruneExpiredBuckets(map, windowMs, nowMs) {
    if (map.size < 4096) return;
    for (const [key, list] of map.entries()) {
      const kept = list.filter((ts) => nowMs - ts < windowMs);
      if (kept.length === 0) map.delete(key);
      else map.set(key, kept);
    }
  }

  function consumeSlidingLimit(map, key, limit, windowMs, { failClosedWhenFull = false } = {}) {
    const nowMs = now();
    pruneExpiredBuckets(map, windowMs, nowMs);
    const hasKey = map.has(key);
    // Never evict active rate-limit entries to prevent rotating-IP floods resetting live counters.
    if (!hasKey && map.size >= 4096) {
      if (failClosedWhenFull) return false;
      const oldest = map.keys().next().value;
      if (oldest !== undefined) map.delete(oldest);
    }
    const existing = hasKey ? map.get(key) : [];
    const active = existing.filter((ts) => nowMs - ts < windowMs);
    if (active.length >= limit) {
      map.delete(key);
      map.set(key, active);
      return false;
    }
    active.push(nowMs);
    map.delete(key);
    map.set(key, active);
    return true;
  }

  function checkIpLimit(ip, bucket, limit = IP_PREVIEW_LIMIT_PER_MIN) {
    const safeIp = String(ip || "unknown").slice(0, 128);
    return consumeSlidingLimit(ipBuckets, `${safeIp}:${bucket}`, limit, 60_000, { failClosedWhenFull: true });
  }

  function isAuthFailLimited(ip) {
    const safeIp = String(ip || "unknown").slice(0, 128);
    const nowMs = now();
    const key = `${safeIp}:auth-fail`;
    const list = ipBuckets.get(key);
    if (!list) return false;
    const active = list.filter((ts) => nowMs - ts < 60_000);
    if (active.length === 0) {
      ipBuckets.delete(key);
      return false;
    }
    ipBuckets.set(key, active);
    return active.length >= IP_AUTH_FAIL_LIMIT_PER_MIN;
  }

  function checkAuthFailLimit(ip) {
    return checkIpLimit(ip, "auth-fail", IP_AUTH_FAIL_LIMIT_PER_MIN);
  }

  function checkPreviewLimit(ip) {
    return checkIpLimit(ip, "preview", IP_PREVIEW_LIMIT_PER_MIN);
  }

  function checkStatusLimit(ip) {
    return checkIpLimit(ip, "status", IP_PREVIEW_LIMIT_PER_MIN);
  }

  function recordAudit(event) {
    if (!audit?.record) return;
    try {
      void audit.record({
        tool: event.action,
        ok: event.ok !== false,
        authKind: event.authKind || "bot-share",
        ...(event.code ? { errorCode: event.code } : {}),
        ...(event.shareId ? { shareId: event.shareId } : {}),
        ...(event.botId ? { botId: event.botId } : {}),
        ...(event.deliveryId ? { deliveryId: event.deliveryId } : {}),
        ...(event.channel ? { channel: event.channel } : {}),
        ...(event.reqBytes !== undefined ? { reqBytes: event.reqBytes } : {}),
        ...(event.resBytes !== undefined ? { resBytes: event.resBytes } : {}),
      });
    } catch {}
  }

  function notifyWaiters(deliveryId, row) {
    const list = waiters.get(deliveryId);
    if (!list || !list.length) return;
    waiters.delete(deliveryId);
    const view = publicDeliveryView(row);
    for (const resolve of list) {
      try { resolve(view); } catch {}
    }
  }

  function waitForTerminal(store, shareId, deliveryId, waitMs) {
    const clamped = Math.min(MAX_WAIT_MS, Math.max(0, Math.trunc(Number(waitMs) || 0)));
    const current = store.getShareDelivery(shareId, deliveryId);
    if (!current || TERMINAL_STATUSES.has(current.status) || clamped <= 0) {
      return Promise.resolve(publicDeliveryView(current));
    }
    return new Promise((resolve) => {
      let settled = false;
      const done = (val) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const list = waiters.get(deliveryId);
        if (list) {
          const next = list.filter((fn) => fn !== onNotify);
          if (next.length) waiters.set(deliveryId, next);
          else waiters.delete(deliveryId);
        }
        resolve(val);
      };
      const onNotify = (view) => done(view);
      const timer = setTimeout(() => {
        const latest = store.getShareDelivery(shareId, deliveryId);
        done(publicDeliveryView(latest));
      }, clamped);
      timer.unref?.();
      const existing = waiters.get(deliveryId) || [];
      existing.push(onNotify);
      waiters.set(deliveryId, existing);
    });
  }

  function scheduleDrain(botId, delayMs = DRAIN_RETRY_MS) {
    if (closed || drainTimers.has(botId)) return;
    const timer = setTimeout(() => {
      drainTimers.delete(botId);
      void drainQueue(botId);
    }, delayMs);
    timer.unref?.();
    drainTimers.set(botId, timer);
  }

  function assertPrivacyUnblocked(store) {
    if (config?.state?.allowAgents === false) {
      throw createShareError("Agent capability is disabled.", { status: 403, code: "AGENTS_DISABLED" });
    }
    if (store.hasPendingMemoryPrivacy?.() || store.listPendingPrivateTasks().length > 0) {
      throw createShareError("Bot sharing is blocked until pending private memory tasks are recovered.", {
        status: 403,
        code: "PUBLIC_SHARING_BLOCKED",
      });
    }
  }

  async function verifyExecutionEligibility(store, bot) {
    if (!bot || !bot.enabled || bot.runtimeKind === "external") {
      throw createShareError("Bot is unavailable for sharing.", { status: 403, code: "BOT_UNAVAILABLE" });
    }
    const runtime = store.runtime(bot.botId);
    if (!runtime) {
      throw createShareError("Bot runtime is unavailable.", { status: 409, code: "BOT_UNAVAILABLE" });
    }
    if (runtime.sessionId && runtime.deviceId !== bot.homeDeviceId) {
      throw createShareError("Cross-device Bot share forwarding is denied.", {
        status: 403,
        code: "CROSS_DEVICE_HOP_DENIED",
      });
    }
    if (!sessionCtl?.getPermissionMode) {
      throw createShareError("Bot permission verification is unavailable.", {
        status: 409,
        code: "PERMISSION_UNVERIFIABLE",
      });
    }
    const hasSession = Boolean(runtime.engine && runtime.sessionId);
    const engine = hasSession ? String(runtime.engine).trim() : String(bot.defaultEngine || "").trim();
    const mode = bot.permissions?.engineModes?.[engine];
    if (!engine || !mode) {
      throw createShareError("Engine permission mode is not configured for this Bot.", {
        status: 409,
        code: "PERMISSION_UNVERIFIABLE",
      });
    }
    if (hasSession && bot.defaultEngine && bot.defaultEngine !== runtime.engine) {
      throw createShareError("Bot settings do not match the bound session engine.", {
        status: 409,
        code: "PERMISSION_UNVERIFIABLE",
      });
    }
    const sessionKey = hasSession ? `${runtime.engine}:${runtime.sessionId}` : "";
    let permission = null;
    try {
      permission = await sessionCtl.getPermissionMode(hasSession ? { engine, id: sessionKey } : { engine });
    } catch {
      permission = null;
    }
    const validOption = Boolean(permission?.available && permission.options?.some((opt) => opt.id === mode));
    const liveMatch = !hasSession || (Boolean(permission?.live) && permission.mode === mode);
    if (!validOption || !liveMatch) {
      throw createShareError("The selected engine permission cannot be verified as active.", {
        status: 409,
        code: "PERMISSION_UNVERIFIABLE",
      });
    }
    return { runtime, hasSession, engine, mode, sessionKey };
  }

  function extractReplyFromSession(sessionKey, baselineCount) {
    if (!sessionKey || typeof sessionCtl?.getSessionDetail !== "function") return "";
    try {
      const detail = sessionCtl.getSessionDetail(sessionKey, { rawSegment: true });
      const texts = extractAssistantTexts(detail);
      if (texts.length > baselineCount) {
        return texts.slice(baselineCount).join("\n\n").trim();
      }
      if (texts.length > 0 && baselineCount === 0) {
        return texts[texts.length - 1].trim();
      }
    } catch {}
    return "";
  }

  function finalizeShareDelivery(store, row, { status, reply = "", error = "" }) {
    const cleanStatus = TERMINAL_STATUSES.has(status) ? status : "failed";
    const expected = cleanStatus === "failed" ? ["queued", "running"] : ["queued", "running", "completed", "failed", "timed_out", "expired", "unverified"];
    const patch = {
      status: cleanStatus,
      replyText: String(reply || "").slice(0, 64000),
      errorMessage: String(error || "").slice(0, 1000),
      completedAt: now(),
      pendingText: "",
    };
    const res = typeof store.transitionShareDelivery === "function"
      ? store.transitionShareDelivery(row.delivery_id, expected, patch)
      : { transitioned: true, delivery: store.updateShareDelivery(row.delivery_id, patch) };
    if (!res.transitioned) {
      return res.delivery;
    }
    const updated = res.delivery;
    if (row.task_id) {
      const terminalForBot = cleanStatus === "timed_out" ? "failed" : cleanStatus;
      try { store.completeDeliveryByTask(row.task_id, terminalForBot); } catch {}
    }
    recordAudit({
      action: "bot_share_complete",
      ok: cleanStatus === "completed",
      shareId: row.share_id,
      botId: row.bot_id,
      deliveryId: row.delivery_id,
      channel: row.channel,
      resBytes: Buffer.byteLength(String(reply || ""), "utf8"),
    });
    if (updated) notifyWaiters(row.delivery_id, updated);
    try { broadcastBotUpdate?.(); } catch {}
    return updated;
  }

  function reconcileRow(store, row) {
    if (!row || row.status !== "running") return row;
    const taskId = String(row.task_id || "");
    if (!taskId) {
      return finalizeShareDelivery(store, row, { status: "failed", error: "Task interrupted before dispatch confirmation." });
    }
    let peek = null;
    if (typeof peekTask === "function") {
      try { peek = peekTask(taskId) || null; } catch { peek = null; }
    }
    let task = null;
    if (peek) task = peek.expired ? null : peek.task;
    else {
      try { task = getTask(taskId) || null; } catch { task = null; }
    }
    if (task) {
      try { store.bindCreatedTask(task); } catch {}
      const terminal = resolveTerminalDeliveryStatusFromTask(task);
      if (terminal) {
        const runtime = store.runtime(row.bot_id);
        const sessionKey = row.session_key || (task.engine && task.sessionId ? `${task.engine}:${task.sessionId}` : runtime?.engine && runtime?.sessionId ? `${runtime.engine}:${runtime.sessionId}` : "");
        const reply = terminal === "completed"
          ? extractTaskReplyText(task) || extractReplyFromSession(sessionKey, row.baseline_assistant_count || 0)
          : "";
        const errorMsg = terminal === "completed" ? "" : String(task.error || task.message || `Delivery ${terminal}.`).slice(0, 500);
        return finalizeShareDelivery(store, row, { status: terminal, reply, error: errorMsg });
      }
      return row;
    }
    const runtime = store.runtime(row.bot_id);
    const activeSessionKey = row.session_key || (runtime?.engine && runtime?.sessionId ? `${runtime.engine}:${runtime.sessionId}` : "");
    let sessionActive = false;
    if (activeSessionKey && typeof sessionCtl?.resolveSessionTarget === "function") {
      try {
        const sess = sessionCtl.resolveSessionTarget(activeSessionKey)?.session;
        sessionActive = Boolean(sess && ACTIVE_SESSION_STATUSES.has(String(sess.status || "").toLowerCase()));
      } catch {
        sessionActive = false;
      }
    }
    const ageMs = now() - Number(row.updated_at || row.created_at || 0);
    if (!sessionActive && ageMs >= RESTART_MISSING_GRACE_MS) {
      const recoveredReply = extractReplyFromSession(activeSessionKey, row.baseline_assistant_count || 0);
      if (recoveredReply) {
        return finalizeShareDelivery(store, row, { status: "completed", reply: recoveredReply });
      }
      return finalizeShareDelivery(store, row, { status: "failed", error: "Task interrupted by restart." });
    }
    if (peek && peek.exists && peek.expired && peek.task) {
      const terminal = resolveTerminalDeliveryStatusFromTask(peek.task);
      if (terminal) {
        const reply = terminal === "completed"
          ? extractTaskReplyText(peek.task) || extractReplyFromSession(activeSessionKey, row.baseline_assistant_count || 0)
          : "";
        return finalizeShareDelivery(store, row, { status: terminal, reply, error: terminal === "completed" ? "" : `Delivery ${terminal}.` });
      }
      if (!sessionActive) {
        return finalizeShareDelivery(store, row, { status: "expired", error: "Delivery expired." });
      }
    }
    return row;
  }

  async function reconcileBot(botId) {
    const store = await getBotStore();
    if (typeof store.reconcileOpenDeliveries === "function") {
      store.reconcileOpenDeliveries(botId, {
        getTask,
        peekTask,
        getSession: (key) => sessionCtl?.resolveSessionTarget?.(key)?.session || null,
      });
    }
    const running = store.listRunningShareDeliveries(botId);
    for (const row of running) {
      reconcileRow(store, row);
    }
  }

  async function reconcileAll() {
    if (closed) return;
    const store = await getBotStore();
    try { store.pruneOldShareDeliveries?.(); } catch {}
    const bots = store.list();
    for (const bot of bots) {
      if (bot.runtimeKind === "external") continue;
      await reconcileBot(bot.botId);
      if (store.listQueuedShareDeliveries(bot.botId).length > 0) {
        void drainQueue(bot.botId);
      }
    }
  }

  function checkRowStillRunnable(store, botId, row) {
    const currentRow = store.getShareDelivery(row.share_id, row.delivery_id);
    if (!currentRow || currentRow.status !== "queued") {
      return { ok: false, alreadySettled: true, reason: "Delivery is no longer queued." };
    }
    const shareMeta = store.getShareMetaById(row.share_id);
    if (!shareMeta || shareMeta.botId !== botId || shareMeta.revokedAt !== null || shareMeta.expiresAt <= now()) {
      return { ok: false, alreadySettled: false, reason: "Bot share is expired or revoked." };
    }
    try {
      assertPrivacyUnblocked(store);
    } catch (err) {
      return { ok: false, alreadySettled: false, reason: err.message };
    }
    const bot = store.get(botId);
    if (!bot || !bot.enabled || bot.runtimeKind === "external") {
      return { ok: false, alreadySettled: false, reason: "Bot is unavailable for sharing." };
    }
    return { ok: true, bot, currentRow };
  }

  async function drainQueue(botId) {
    if (closed) return;
    if (drainingBots.has(botId)) {
      drainRequested.add(botId);
      return;
    }
    drainingBots.add(botId);
    try {
      const store = await getBotStore();
      await reconcileBot(botId);
      while (!closed) {
        const queued = store.listQueuedShareDeliveries(botId);
        if (queued.length === 0) break;
        const openBotDeliveries = typeof store.listOpenDeliveries === "function" ? store.listOpenDeliveries(botId) : [];
        if (openBotDeliveries.length > 0 || store.listRunningShareDeliveries(botId).length > 0) {
          scheduleDrain(botId, DRAIN_RETRY_MS);
          break;
        }
        const row = queued[0];
        const initialCheck = checkRowStillRunnable(store, botId, row);
        if (!initialCheck.ok) {
          if (!initialCheck.alreadySettled) {
            finalizeShareDelivery(store, row, { status: "cancelled", error: initialCheck.reason });
          }
          continue;
        }
        const bot = initialCheck.bot;
        let eligibility;
        try {
          eligibility = await verifyExecutionEligibility(store, bot);
        } catch (err) {
          const postErrCheck = checkRowStillRunnable(store, botId, row);
          if (!postErrCheck.alreadySettled) {
            finalizeShareDelivery(store, row, { status: postErrCheck.ok ? "failed" : "cancelled", error: postErrCheck.ok ? err.message : postErrCheck.reason });
          }
          continue;
        }
        const afterVerifyCheck = checkRowStillRunnable(store, botId, row);
        if (!afterVerifyCheck.ok) {
          if (!afterVerifyCheck.alreadySettled) {
            finalizeShareDelivery(store, row, { status: "cancelled", error: afterVerifyCheck.reason });
          }
          continue;
        }
        if (eligibility.hasSession) {
          const sess = sessionCtl?.resolveSessionTarget?.(eligibility.sessionKey)?.session || null;
          if (!sess) {
            finalizeShareDelivery(store, row, { status: "failed", error: "Bound session is unavailable." });
            continue;
          }
          if (ACTIVE_SESSION_STATUSES.has(String(sess.status || "").toLowerCase())) {
            scheduleDrain(botId, DRAIN_RETRY_MS);
            break;
          }
        }
        const baselineCount = eligibility.hasSession
          ? extractAssistantTexts(sessionCtl?.getSessionDetail?.(eligibility.sessionKey, { rawSegment: true })).length
          : 0;
        // Read without wiping so retry after lock conflict or pointer revision drift keeps the payload intact.
        const pendingText = typeof store.readShareDeliveryPendingText === "function"
          ? store.readShareDeliveryPendingText(row.delivery_id)
          : store.consumeShareDeliveryPendingText(row.delivery_id);
        if (!pendingText) {
          finalizeShareDelivery(store, row, { status: "failed", error: "Queued message payload is unavailable after restart." });
          continue;
        }
        const wrappedPrompt = formatExternalShareEnvelope({
          shareId: row.share_id,
          deliveryId: row.delivery_id,
          channel: row.channel,
          senderLabel: row.sender_label,
          content: pendingText,
        });
        let effectiveCwd = "";
        if (!eligibility.hasSession) {
          const rawCwd = String(bot.defaultCwd || "").trim();
          try {
            effectiveCwd = rawCwd && typeof resolveAllowedPath === "function"
              ? await resolveAllowedPath(rawCwd, { mustExist: true })
              : rawCwd;
          } catch (err) {
            finalizeShareDelivery(store, row, { status: "failed", error: String(err?.message || "Invalid Bot working directory.").slice(0, 500) });
            continue;
          }
          const afterCwdCheck = checkRowStillRunnable(store, botId, row);
          if (!afterCwdCheck.ok) {
            if (!afterCwdCheck.alreadySettled) {
              finalizeShareDelivery(store, row, { status: "cancelled", error: afterCwdCheck.reason });
            }
            continue;
          }
        }
        let reservation;
        try {
          reservation = store.beginDelivery(botId, {
            deliveryId: row.delivery_id,
            contentHash: row.content_hash,
            binding: {
              intent: eligibility.hasSession ? "share_message" : "create",
              engine: eligibility.engine,
              contextGeneration: eligibility.runtime.contextGeneration,
              dispatchSource: "bot_share",
              senderAlias: row.sender_label,
            },
          });
        } catch {
          scheduleDrain(botId, DRAIN_RETRY_MS);
          break;
        }
        if (!reservation.inserted) {
          store.updateShareDelivery(row.delivery_id, { status: reservation.delivery.status, taskId: reservation.delivery.task_id || "", pendingText: "" });
          continue;
        }
        if (reservation.delivery.pointer_revision !== eligibility.runtime.pointerRevision) {
          store.failUnsentDelivery(botId, row.delivery_id);
          scheduleDrain(botId, 50);
          continue;
        }
        const preDispatchCheck = checkRowStillRunnable(store, botId, row);
        if (!preDispatchCheck.ok) {
          store.failUnsentDelivery(botId, row.delivery_id);
          if (!preDispatchCheck.alreadySettled) {
            finalizeShareDelivery(store, row, { status: "cancelled", error: preDispatchCheck.reason });
          }
          continue;
        }
        const context = typeof renderContext === "function"
          ? renderContext(store, botId, { engine: eligibility.engine, config, getTask })
          : "";
        const needsContext = !eligibility.hasSession ||
          eligibility.runtime.contextRevision !== eligibility.runtime.pointerRevision ||
          eligibility.runtime.injectedGeneration !== eligibility.runtime.contextGeneration;
        const botContext = typeof buildDispatchContext === "function"
          ? buildDispatchContext(store, botId, { engine: eligibility.engine, preamble: context, config, getTask })
          : null;
        const promptText = needsContext && context ? `${context}\n\n${wrappedPrompt}` : wrappedPrompt;
        let dispatchRes;
        try {
          if (!eligibility.hasSession) {
            dispatchRes = await sessionCtl.createNewSession({
              engine: eligibility.engine,
              model: String(bot.defaultModel || ""),
              effort: String(bot.defaultEffort || ""),
              mode: eligibility.mode,
              cwd: effectiveCwd,
              prompt: promptText,
              newSession: true,
              botContext,
            });
          } else {
            dispatchRes = await sessionCtl.sendToSession({
              id: eligibility.sessionKey,
              prompt: promptText,
              model: String(bot.defaultModel || ""),
              effort: String(bot.defaultEffort || ""),
              mode: eligibility.mode,
              rawSegment: true,
              noQueueFallback: true,
              clientMsgId: row.delivery_id,
              botContext,
            });
          }
        } catch (err) {
          store.failUnsentDelivery(botId, row.delivery_id);
          finalizeShareDelivery(store, row, { status: "failed", error: String(err?.message || "Failed to dispatch shared bot message.").slice(0, 500) });
          continue;
        }
        const taskId = String(dispatchRes?.taskId || dispatchRes?.task?.taskId || "");
        if (!dispatchRes?.ok || !taskId) {
          store.failUnsentDelivery(botId, row.delivery_id);
          finalizeShareDelivery(store, row, { status: "failed", error: "Shared bot delivery could not be confirmed." });
          continue;
        }
        store.attachDeliveryTask(botId, row.delivery_id, taskId);
        let nextSessionKey = eligibility.sessionKey;
        const rebound = String(dispatchRes?.nextSessionKey || "");
        let injectedRevision = eligibility.runtime.pointerRevision;
        if (rebound && eligibility.hasSession && rebound !== eligibility.sessionKey) {
          const prefix = `${eligibility.engine}:`;
          if (rebound.startsWith(prefix) && rebound.slice(prefix.length)) {
            try {
              injectedRevision = store.switchPointer(botId, {
                deviceId: eligibility.runtime.deviceId,
                engine: eligibility.engine,
                sessionId: rebound.slice(prefix.length),
              }, eligibility.runtime.pointerRevision).pointerRevision;
              nextSessionKey = rebound;
            } catch {}
          }
        }
        if (needsContext) {
          try { store.markContextInjected(botId, injectedRevision, eligibility.runtime.contextGeneration); } catch {}
        }
        store.recordInteraction(botId);
        store.recordShareUsage(row.share_id);
        const moved = typeof store.transitionShareDelivery === "function"
          ? store.transitionShareDelivery(row.delivery_id, ["queued"], {
              status: "running",
              taskId,
              sessionKey: nextSessionKey,
              baselineAssistantCount: baselineCount,
              pendingText: "",
            })
          : { transitioned: true, delivery: store.updateShareDelivery(row.delivery_id, { status: "running", taskId, sessionKey: nextSessionKey, baselineAssistantCount: baselineCount, pendingText: "" }) };
        if (!moved.transitioned) {
          store.updateShareDelivery(row.delivery_id, { taskId, sessionKey: nextSessionKey, pendingText: "" });
          continue;
        }
        recordAudit({
          action: "bot_share_dispatch",
          ok: true,
          shareId: row.share_id,
          botId,
          deliveryId: row.delivery_id,
          channel: row.channel,
        });
        try { broadcastBotUpdate?.(); } catch {}
        const latestTask = { ...(dispatchRes?.task || {}), ...(getTask(taskId) || {}) };
        if (latestTask.taskId) {
          handleTaskUpdate(latestTask, store);
        }
        const after = store.getShareDelivery(row.share_id, row.delivery_id);
        if (after && after.status === "running") {
          break;
        }
      }
    } finally {
      drainingBots.delete(botId);
      if (drainRequested.delete(botId) && !closed) {
        scheduleDrain(botId, 20);
      }
    }
  }

  function handleTaskUpdate(task, providedStore = null) {
    if (!task?.taskId) return false;
    const run = (store) => {
      const row = store.getShareDeliveryByTask(String(task.taskId));
      if (!row || TERMINAL_STATUSES.has(row.status)) return false;
      try { store.bindCreatedTask(task); } catch {}
      const terminal = resolveTerminalDeliveryStatusFromTask(task);
      if (!terminal) return false;
      const runtime = store.runtime(row.bot_id);
      const sessionKey = row.session_key || (task.engine && task.sessionId ? `${task.engine}:${task.sessionId}` : runtime?.engine && runtime?.sessionId ? `${runtime.engine}:${runtime.sessionId}` : "");
      const reply = terminal === "completed"
        ? extractTaskReplyText(task) || extractReplyFromSession(sessionKey, row.baseline_assistant_count || 0)
        : "";
      const errorMsg = terminal === "completed" ? "" : String(task.error || task.message || `Delivery ${terminal}.`).slice(0, 500);
      finalizeShareDelivery(store, row, { status: terminal, reply, error: errorMsg });
      scheduleDrain(row.bot_id, 20);
      return true;
    };
    if (providedStore) return run(providedStore);
    void getBotStore().then((store) => run(store)).catch(() => {});
    return true;
  }

  async function sendMessage({ share, content, channel = "https", senderLabel = "", deliveryId = "", waitMs = 0, clientIp = "" } = {}) {
    if (!share?.shareId || !share?.botId) {
      throw createShareError("Bot share authorization required.", { status: 401, code: "BOT_SHARE_UNAVAILABLE" });
    }
    const cleanContent = typeof content === "string" ? content.trim() : "";
    if (!cleanContent || cleanContent.length > BOT_SHARE_MAX_MESSAGE_LENGTH) {
      throw createShareError(`Message must be 1 to ${BOT_SHARE_MAX_MESSAGE_LENGTH} characters.`, {
        status: 400,
        code: "INVALID_MESSAGE",
      });
    }
    if (clientIp && !checkIpLimit(clientIp, "messages", IP_MESSAGE_LIMIT_PER_MIN)) {
      throw createShareError("Too many requests from this IP.", { status: 429, code: "RATE_LIMITED" });
    }
    const hourLimit = Math.min(600, Math.max(1, Number(share.rateLimitPerHour) || DEFAULT_SHARE_RATE_LIMIT_PER_HOUR));
    if (!consumeSlidingLimit(shareHourBuckets, share.shareId, hourLimit, 3600_000)) {
      throw createShareError("Share hourly rate limit exceeded.", { status: 429, code: "RATE_LIMITED" });
    }
    const cleanDeliveryId = deliveryId
      ? String(deliveryId).trim()
      : `shd_${randomUUID().replace(/-/g, "").slice(0, 24)}`;
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(cleanDeliveryId)) {
      throw createShareError("Invalid deliveryId.", { status: 400, code: "INVALID_DELIVERY_ID" });
    }
    const cleanChannel = normalizeShareChannel(channel);
    const cleanSenderLabel = sanitizeExternalLabel(senderLabel || share.label || "", "Web Bot");
    const contentHash = sha256Hex(cleanContent);
    const store = await getBotStore();
    assertPrivacyUnblocked(store);
    const shareMeta = store.getShareMetaById(share.shareId);
    if (!shareMeta || shareMeta.revokedAt !== null || shareMeta.expiresAt <= now()) {
      throw createShareError("Bot share is invalid, expired, or revoked.", { status: 401, code: "BOT_SHARE_UNAVAILABLE" });
    }
    await reconcileBot(share.botId);
    const bot = store.get(share.botId);
    await verifyExecutionEligibility(store, bot);

    // Re-check share state and privacy gate after async verification before persisting queue entry.
    assertPrivacyUnblocked(store);
    const shareMetaAfter = store.getShareMetaById(share.shareId);
    if (!shareMetaAfter || shareMetaAfter.botId !== share.botId || shareMetaAfter.revokedAt !== null || shareMetaAfter.expiresAt <= now()) {
      throw createShareError("Bot share is invalid, expired, or revoked.", { status: 401, code: "BOT_SHARE_UNAVAILABLE" });
    }

    const existing = store.getShareDeliveryAnyShare(cleanDeliveryId);
    if (existing) {
      if (existing.share_id !== share.shareId || existing.content_hash !== contentHash) {
        throw createShareError("deliveryId already used for a different request.", { status: 409, code: "DELIVERY_CONFLICT" });
      }
      return waitForTerminal(store, share.shareId, cleanDeliveryId, waitMs);
    }

    const active = store.countActiveShareDeliveries(share.botId, share.shareId);
    if (active.botCount >= MAX_BOT_ACTIVE_QUEUE || active.shareCount >= MAX_SHARE_ACTIVE_QUEUE) {
      throw createShareError("Shared bot message queue is full. Retry later.", { status: 429, code: "QUEUE_FULL" });
    }

    const created = store.createShareDelivery({
      deliveryId: cleanDeliveryId,
      shareId: share.shareId,
      botId: share.botId,
      channel: cleanChannel,
      senderLabel: cleanSenderLabel,
      contentHash,
      requestPreview: cleanContent.slice(0, 160),
      pendingText: cleanContent,
    });
    if (created.inserted) {
      recordAudit({
        action: "bot_share_enqueue",
        ok: true,
        shareId: share.shareId,
        botId: share.botId,
        deliveryId: cleanDeliveryId,
        channel: cleanChannel,
        reqBytes: Buffer.byteLength(cleanContent, "utf8"),
      });
      void drainQueue(share.botId);
    }
    return waitForTerminal(store, share.shareId, cleanDeliveryId, waitMs);
  }

  async function getDelivery({ shareId, deliveryId } = {}) {
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(String(deliveryId || ""))) {
      return null;
    }
    const store = await getBotStore();
    const initial = store.getShareDelivery(shareId, deliveryId);
    if (!initial) return null;
    if (initial.status === "running") {
      reconcileRow(store, initial);
    }
    return publicDeliveryView(store.getShareDelivery(shareId, deliveryId));
  }

  async function revokeShare(botId, shareId) {
    const store = await getBotStore();
    const meta = store.getShareMetaById(shareId);
    if (!meta || meta.botId !== botId) {
      return false;
    }
    const revoked = store.revokeShare(botId, shareId);
    if (!revoked) {
      return false;
    }
    const cancelledRows = store.cancelQueuedShareDeliveriesForShare(botId, shareId, "Bot share was revoked by the owner.");
    for (const row of cancelledRows) {
      notifyWaiters(row.delivery_id, row);
    }
    recordAudit({
      action: "bot_share_revoke",
      ok: true,
      shareId,
      botId,
      authKind: "owner",
    });
    try { broadcastBotUpdate?.(); } catch {}
    return true;
  }

  function close() {
    closed = true;
    for (const timer of drainTimers.values()) clearTimeout(timer);
    drainTimers.clear();
    waiters.clear();
  }

  return {
    sendMessage,
    getDelivery,
    revokeShare,
    handleTaskUpdate,
    reconcileBot,
    reconcileAll,
    checkPreviewLimit,
    checkStatusLimit,
    isAuthFailLimited,
    checkAuthFailLimit,
    close,
  };
}
