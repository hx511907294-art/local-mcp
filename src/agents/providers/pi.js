import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  applyAvailabilityToProbe,
  evaluateEngineAvailability,
  inspectPiAuth,
} from "../availability.js";
import { normalizeEffortToken, resolveEngineDispatchDefaults } from "../model-catalog.js";
import { resolvePiPermissionMode } from "../permission-modes.js";
import { sanitizeSensitiveText } from "../store.js";
import { detectQuotaSignal, formatQuotaSystemMessage, formatUnverifiedResultMessage } from "../quota-signal.js";
import { createTaskDiskLogger } from "../task-log.js";
import { createBinResolver, guardMacAppQuarantine, resolveCwdPath } from "./bin-resolve.js";
import { createJsonlRpcProcess } from "./jsonl-rpc.js";
import {
  buildLocalMcpStdioServer,
  buildPiLaunchInjection,
  mergeBotMcpServers,
} from "../../bots/cli-inject.js";

const DEFAULT_IDLE_TTL_MS = 5 * 60_000;

function extractPiAssistantText(msg) {
  if (!msg || typeof msg !== "object") return "";
  if (typeof msg.content === "string") return msg.content;
  if (Array.isArray(msg.content)) {
    return msg.content
      .filter((part) => part?.type === "text" && typeof part.text === "string")
      .map((part) => part.text)
      .join("");
  }
  return "";
}

/**
 * Create the native persistent bidirectional `pi --mode rpc` provider adapter.
 */
export function createPiAdapter({
  config,
  findBin: findBinOverride,
  spawnRpc: spawnRpcOverride,
  checkQuarantine,
  env: envOverride,
  homeDir: homeDirOverride,
  idleTtlMs = DEFAULT_IDLE_TTL_MS,
  onApprovalRequired = null,
} = {}) {
  const effectiveEnv = envOverride || process.env;
  const effectiveHome = homeDirOverride || os.homedir();
  const piBinCandidate = String(effectiveEnv.PI_COMMAND || effectiveEnv.PI_ACP_PI_COMMAND || "").trim();

  const resolvePiBin = createBinResolver({
    findBinOverride,
    names: ["pi"],
    extraCandidates: () => [
      ...(piBinCandidate ? [piBinCandidate] : []),
      path.join(effectiveHome, ".pi", "bin", process.platform === "win32" ? "pi.exe" : "pi"),
      path.join(effectiveHome, ".local", "bin", process.platform === "win32" ? "pi.exe" : "pi"),
    ],
    env: effectiveEnv,
    home: effectiveHome,
  });
  const findBin = () => resolvePiBin().path;

  const sessions = new Map(); // sessionKey -> { key, cwd, sessionId, rpc, isStreaming, reserved, idleTimer, activeRun }
  const activeRunsByTaskId = new Map();
  const pendingUiRequests = new Map();
  let ephemeralSeq = 0;
  let closing = false;
  let approvalHandler = typeof onApprovalRequired === "function" ? onApprovalRequired : null;

  function reserveEntry(entry) {
    if (!entry) return () => {};
    let released = false;
    let resolveWait = null;
    const waitPromise = new Promise((r) => {
      resolveWait = r;
    });
    entry.reserved = true;
    entry.reservePromise = waitPromise;
    return () => {
      if (released) return;
      released = true;
      entry.reserved = false;
      if (entry.reservePromise === waitPromise) {
        entry.reservePromise = null;
      }
      resolveWait?.();
    };
  }

  function isEntryClosed(entry) {
    return Boolean(!entry || entry.exited || entry.rpc?.closed);
  }

  function isEntryBusy(entry) {
    return Boolean(
      entry &&
        !isEntryClosed(entry) &&
        (entry.reserved || entry.isStreaming || (entry.activeRun && !entry.activeRun.settled))
    );
  }

  function unregisterEntry(entry) {
    if (!entry) return;
    if (entry.key && sessions.get(entry.key) === entry) {
      sessions.delete(entry.key);
    }
    if (entry.sessionId && sessions.get(`sid:${entry.sessionId}`) === entry) {
      sessions.delete(`sid:${entry.sessionId}`);
    }
  }

  function rollbackUnstartedRun(entry, run) {
    if (run && !run.settled) {
      run.settled = true;
      activeRunsByTaskId.delete(run.taskId);
      if (entry && entry.activeRun === run) {
        entry.activeRun = null;
        entry.isStreaming = false;
      }
      run.diskLogger?.logExit?.({ code: 1, status: "failed" });
      run.settleResolve?.("failed");
    }
    if (entry) {
      entry._releaseReserve?.();
      entry._releaseReserve = null;
      touchIdleTimer(entry);
    }
  }

  function setApprovalHandler(fn) {
    approvalHandler = typeof fn === "function" ? fn : null;
  }

  function clearIdleTimer(entry) {
    if (entry?.idleTimer) {
      clearTimeout(entry.idleTimer);
      entry.idleTimer = null;
    }
  }

  function touchIdleTimer(entry) {
    clearIdleTimer(entry);
    if (!entry || entry.rpc.closed || entry.activeRun || entry.reserved || !idleTtlMs || idleTtlMs <= 0) return;
    entry.idleTimer = setTimeout(() => {
      unregisterEntry(entry);
      void entry.rpc.close("Idle TTL expired").catch(() => {});
    }, idleTtlMs);
    entry.idleTimer.unref?.();
  }

  function finishRun(run, patch = {}) {
    if (!run || run.settled) return;
    run.settled = true;
    activeRunsByTaskId.delete(run.taskId);
    if (run.entry?.activeRun === run) {
      run.entry.activeRun = null;
      run.entry.isStreaming = false;
    }
    const cleanSummary = sanitizeSensitiveText(run.outputText || "").trim();
    const quota = patch.error ? detectQuotaSignal(patch.error, { engine: "pi", model: run.store?.getTask?.(run.taskId)?.model, errorContext: true }) : null;
    const empty = (patch.status || "completed") === "completed" && !cleanSummary;
    const status = empty ? "failed" : patch.status || "completed";
    const systemMessage = quota ? formatQuotaSystemMessage(quota) : empty ? formatUnverifiedResultMessage("Pi") : "";
    if (systemMessage) run.store?.appendTaskOutput?.(run.taskId, `\n[system] ${systemMessage}\n`);
    if (run.store && run.taskId) {
      run.store.updateTask(run.taskId, {
        status,
        statusMessage: systemMessage || patch.statusMessage || (status === "completed" ? "Pi turn completed" : "Pi turn stopped"),
        inputRequests: {},
        ...(run.sessionId ? { sessionId: run.sessionId } : {}),
        ...(status === "completed"
          ? { result: { summary: cleanSummary || "Pi turn completed.", ...(run.sessionId ? { sessionId: run.sessionId } : {}) } }
          : {}),
        ...(systemMessage ? { error: { code: -32000, message: systemMessage, ...(quota ? { quota } : {}) } } : patch.error ? { error: patch.error } : {}),
      });
    }
    run.diskLogger?.logExit?.({ code: status === "failed" ? 1 : 0, status });
    run.settleResolve?.(status);
    if (run.entry) touchIdleTimer(run.entry);
  }

  function handlePiEvent(entry, evt) {
    if (!evt || typeof evt !== "object") return;
    const type = String(evt.type || "").trim();

    if (type === "agent_start" || type === "turn_start") {
      entry.isStreaming = true;
      return;
    }

    if (type === "extension_ui_request") {
      const run = entry.activeRun;
      const reqId = String(evt.id || `pi_ui_${Date.now()}`);
      const method = String(evt.method || "confirm");
      if (!run || run.settled) {
        try {
          entry.rpc.sendRaw({ type: "extension_ui_response", id: reqId, cancelled: true });
        } catch {}
        return;
      }
      if (method === "notify" || method === "setStatus" || method === "setWidget") return;
      if (entry.permissionMode === "auto" && method === "confirm") {
        run.diskLogger?.logEvent?.("extension_ui_auto_approved", String(evt.title || evt.message || method));
        try {
          entry.rpc.sendRaw({ type: "extension_ui_response", id: reqId, confirmed: true });
        } catch {}
        return;
      }
      const title = sanitizeSensitiveText(String(evt.title || evt.message || `Pi UI request (${method})`));
      const options = Array.isArray(evt.options) && evt.options.length > 0
        ? evt.options.map((opt) =>
            typeof opt === "string" ? { optionId: opt, name: opt, kind: "allow_once" } : { optionId: String(opt.id || opt.value || opt.label), name: String(opt.label || opt.id), kind: "allow_once" }
          )
        : [
            { optionId: "allow_once", name: "Allow", kind: "allow_once" },
            { optionId: "deny", name: "Deny", kind: "reject_once" },
          ];
      const pendingPerm = {
        requestId: reqId,
        sessionId: run.sessionId || entry.sessionId,
        engine: "pi",
        kind: "other",
        title,
        reason: sanitizeSensitiveText(String(evt.message || "")),
        options,
      };
      pendingUiRequests.set(run.taskId, {
        taskId: run.taskId,
        requestId: reqId,
        sessionId: pendingPerm.sessionId,
        method,
        entry,
      });
      run.store?.updateTask?.(run.taskId, {
        status: "input_required",
        statusMessage: `Pi extension request: ${title}`,
        inputRequests: { acp_permission: pendingPerm },
      });
      run.diskLogger?.logEvent?.("extension_ui_request", title);
      const snap = run.store?.getTask?.(run.taskId) || {
        taskId: run.taskId,
        engine: "pi",
        sessionId: pendingPerm.sessionId,
        inputRequests: { acp_permission: pendingPerm },
      };
      approvalHandler?.(snap, pendingPerm);
      return;
    }

    const run = entry.activeRun;
    if (!run || run.settled) {
      if (type === "agent_end" || type === "agent_settled") entry.isStreaming = false;
      return;
    }

    if (type === "message_update") {
      const aEvt = evt.assistantMessageEvent;
      if (aEvt?.type === "text_delta" && typeof aEvt.delta === "string") {
        const clean = sanitizeSensitiveText(aEvt.delta);
        if (clean) {
          run.outputText += clean;
          run.hasStreamedDeltas = true;
          run.store?.appendTaskOutput?.(run.taskId, clean);
          run.diskLogger?.writeChunk?.("stdout", clean);
        }
      }
      return;
    }

    if (type === "message_end" && evt.message?.role === "assistant") {
      if (!run.hasStreamedDeltas) {
        const text = sanitizeSensitiveText(extractPiAssistantText(evt.message));
        if (text) {
          const sep = run.outputText ? "\n" : "";
          run.outputText += `${sep}${text}`;
          run.store?.appendTaskOutput?.(run.taskId, `${sep}${text}`);
          run.diskLogger?.writeChunk?.("stdout", `${sep}${text}`);
        }
      }
      if (evt.message.errorMessage) {
        run.lastError = sanitizeSensitiveText(String(evt.message.errorMessage));
      }
      return;
    }

    if (type === "tool_execution_start" && evt.toolName) {
      run.diskLogger?.writeChunk?.("stdout", `[tool:${evt.toolName}] start\n`);
      return;
    }

    if (type === "agent_end" || type === "agent_settled") {
      entry.isStreaming = false;
      const errMsg = run.lastError || "";
      if (errMsg) {
        finishRun(run, {
          status: "failed",
          statusMessage: errMsg,
          error: { code: -32000, message: errMsg },
        });
      } else {
        finishRun(run, {
          status: "completed",
          statusMessage: "Pi turn completed",
        });
      }
    }
  }

  async function acquireSession({ bin, cwd, sessionId = "", model = "", effort = "", mode = "", botContext = null, config: dispatchConfig = null, runtimeBaseDir = "", reserveForNewRun = false } = {}) {
    if (closing) throw new Error("Pi RPC provider is closed.");
    const cleanSid = String(sessionId || "").trim();
    const cleanModel = String(model || "").trim();
    const cleanEffort = normalizeEffortToken(effort);
    const cleanMode = resolvePiPermissionMode(mode);
    const wantReadOnlyTools = cleanMode === "read-only";
    const botId = String(botContext?.botId || "").trim();
    const poolKey = cleanSid ? `sid:${cleanSid}` : botId ? `bot:${botId}::${cwd}` : `cwd:${cwd}`;
    const existing = sessions.get(poolKey);
    if (!reserveForNewRun && existing) {
      // Wait for any in-flight idle-session reservation (from dispatch or another pushMessage)
      // to finish installing its activeRun or fail/exit before deciding how to proceed.
      while (existing.reservePromise && !isEntryClosed(existing)) {
        await existing.reservePromise;
      }
      if (isEntryClosed(existing)) {
        unregisterEntry(existing);
      }
    }
    const liveExisting = existing && !isEntryClosed(existing) ? existing : null;
    const existingBusy = isEntryBusy(liveExisting);
    const toolsChanged = Boolean(liveExisting && cleanMode && Boolean(liveExisting.readOnlyTools) !== wantReadOnlyTools);

    // Fail-closed: never reuse a busy Pi session when its tool/permission boundary changed
    // (e.g. switching a write-capable running session to read-only mode).
    if (cleanSid && liveExisting && toolsChanged && existingBusy) {
      throw new Error("Cannot change Pi session tool permission mode while a turn is active.");
    }

    // For a fresh dispatch without sessionId, never reuse or close a busy session on the same cwd/bot;
    // isolate concurrent new dispatches into separate Pi RPC processes so activeRun is never clobbered.
    const canReuseExisting = Boolean(
      liveExisting &&
        (cleanSid ? !toolsChanged : !toolsChanged && !existingBusy)
    );
    if (canReuseExisting) {
      // Reserve any idle session (for BOTH dispatch and pushMessage) before awaiting async
      // set_model/set_thinking_level so concurrent dispatch/pushMessage cannot race and clobber activeRun.
      const shouldReserve = !existingBusy;
      const releaseReserve = shouldReserve ? reserveEntry(liveExisting) : null;
      const busyNow = !shouldReserve;
      clearIdleTimer(liveExisting);
      try {
        if (cleanMode && !busyNow) liveExisting.permissionMode = cleanMode;
        if (cleanModel && liveExisting.lastModel !== cleanModel && !busyNow) {
          const slashIdx = cleanModel.indexOf("/");
          const setModelCmd =
            slashIdx > 0
              ? { type: "set_model", provider: cleanModel.slice(0, slashIdx), modelId: cleanModel.slice(slashIdx + 1) }
              : { type: "set_model", modelId: cleanModel };
          await liveExisting.rpc.command(setModelCmd, 5000).catch(() => {});
          liveExisting.lastModel = cleanModel;
        }
        if (cleanEffort && liveExisting.lastEffort !== cleanEffort && !busyNow) {
          await liveExisting.rpc.command({ type: "set_thinking_level", level: cleanEffort }, 5000).catch(() => {});
          liveExisting.lastEffort = cleanEffort;
        }
        if (isEntryClosed(liveExisting)) {
          releaseReserve?.();
          unregisterEntry(liveExisting);
        } else {
          if (releaseReserve) liveExisting._releaseReserve = releaseReserve;
          return liveExisting;
        }
      } catch (err) {
        releaseReserve?.();
        throw err;
      }
    }
    if (liveExisting && !existingBusy) {
      unregisterEntry(liveExisting);
      await liveExisting.rpc.close().catch(() => {});
    }

    const args = ["--mode", "rpc"];
    if (cleanSid) {
      args.push("--session", cleanSid);
    }
    if (cleanModel) {
      args.push("--model", cleanModel);
    }
    if (cleanEffort) {
      args.push("--thinking", cleanEffort);
    }
    if (wantReadOnlyTools) {
      args.push("--tools", "read,grep,find,ls");
    }

    const cleanups = [];
    let spawnEnv = effectiveEnv;
    const effectiveConfig = dispatchConfig || config || null;
    if (botContext) {
      const localMcp = buildLocalMcpStdioServer({
        config: effectiveConfig,
        cwd: cwd || effectiveHome,
        callerId: botId ? `bot:${botId}` : "pi:rpc",
        botContext,
        modeId: cleanMode || mode,
        runtimeBaseDir,
        homeDir: effectiveHome,
        prefix: "pi-mcp",
      });
      cleanups.push(localMcp.cleanup);
      const servers = mergeBotMcpServers({ localMcpServer: localMcp.server, botContext });
      const injected = buildPiLaunchInjection({
        servers,
        instructionsText: botContext.preamble || "",
        config: effectiveConfig,
        homeDir: effectiveHome,
      });
      cleanups.push(injected.cleanup);
      args.push(...injected.args);
      spawnEnv = {
        ...(effectiveEnv || {}),
        ...injected.env,
        ...(botId ? { LOCALMCP_BOT_ID: botId } : {}),
        ...(botContext.botName ? { LOCALMCP_BOT_NAME: String(botContext.botName) } : {}),
        ...(botContext.botHome ? { LOCALMCP_BOT_HOME: String(botContext.botHome) } : {}),
      };
    }
    const runCleanups = () => {
      while (cleanups.length > 0) {
        try { cleanups.pop()?.(); } catch {}
      }
    };

    const entryKey = !sessions.has(poolKey) ? poolKey : `${poolKey}#${++ephemeralSeq}`;
    const entry = {
      key: entryKey,
      cwd,
      sessionId: cleanSid,
      lastModel: cleanModel,
      lastEffort: cleanEffort,
      permissionMode: cleanMode || "default",
      readOnlyTools: wantReadOnlyTools,
      isStreaming: false,
      exited: false,
      reserved: false,
      reservePromise: null,
      _releaseReserve: null,
      idleTimer: null,
      activeRun: null,
      rpc: null,
    };
    entry._releaseReserve = reserveEntry(entry);

    const spawnWrapped =
      typeof spawnRpcOverride === "function"
        ? ({ command, args: sArgs, cwd: sCwd, env: sEnv }) =>
            spawnRpcOverride({ bin: command, args: sArgs, cwd: sCwd, env: sEnv })
        : null;

    entry.rpc = createJsonlRpcProcess({
      bin,
      args,
      cwd: cwd || effectiveHome,
      env: spawnEnv,
      spawnImpl: spawnWrapped,
      diagnosticName: "Pi RPC",
      onEvent: (evt) => handlePiEvent(entry, evt),
      onExit: ({ error }) => {
        runCleanups();
        entry.exited = true;
        entry.isStreaming = false;
        entry._releaseReserve?.();
        entry._releaseReserve = null;
        unregisterEntry(entry);
        if (entry.activeRun && !entry.activeRun.settled) {
          finishRun(entry.activeRun, {
            status: "failed",
            statusMessage: error?.message || "Pi process exited",
            error: { code: -32000, message: error?.message || "Pi process exited" },
          });
        }
      },
    });

    try {
      const state = await entry.rpc.command({ type: "get_state" }, 8000);
      if (state?.sessionId) {
        entry.sessionId = String(state.sessionId).trim();
      }
    } catch {
      // Allow tests / lightweight Pi mocks without get_state handler to proceed cleanly.
    }
    if (!entry.sessionId) {
      entry.sessionId = cleanSid || `pi_${Date.now()}_${++ephemeralSeq}`;
    }

    if (sessions.has(entry.key) && sessions.get(entry.key) !== entry) {
      entry.key = `${poolKey}#${++ephemeralSeq}`;
    }
    sessions.set(entry.key, entry);
    sessions.set(`sid:${entry.sessionId}`, entry);
    return entry;
  }

  return {
    name: "pi",
    supportsPush: true,
    setApprovalHandler,
    probe() {
      const binRes = resolvePiBin();
      const bin = binRes.path;
      const piAuth = bin ? inspectPiAuth({ home: effectiveHome, env: effectiveEnv }) : undefined;
      const cliReady = Boolean(bin && piAuth?.loggedIn);
      const dataDir = path.join(effectiveHome, ".pi");
      const baseProbe = {
        engine: "pi",
        available: Boolean(cliReady || bin),
        installed: Boolean(bin),
        running: sessions.size > 0,
        cliInstalled: Boolean(bin),
        cliReady,
        desktopInstalled: false,
        desktopRunning: false,
        supportsPush: Boolean(bin),
        foregroundPush: false,
        queueSupported: Boolean(cliReady),
        steerSupported: Boolean(bin),
        interruptSupported: Boolean(bin),
        bundledBin: Boolean(bin),
        windowDetected: false,
        transport: bin ? "pi_rpc" : "none",
        executable: bin || "",
        dataDir: existsSync(dataDir) ? dataDir : "",
        detail: bin ? `Pi persistent RPC (${path.basename(bin)} --mode rpc)` : "Pi CLI not installed",
      };
      const availability = evaluateEngineAvailability(baseProbe, {
        onPath: binRes.onPath,
        cliEntry: bin,
        home: effectiveHome,
        env: effectiveEnv,
        piAuth,
      });
      return applyAvailabilityToProbe(baseProbe, availability);
    },
    async dispatch({ prompt, cwd, model = "", effort = "", mode = "", botContext = null, config: dispatchConfig = null, taskId, store } = {}) {
      const bin = findBin();
      if (!bin) throw new Error("Pi CLI is not installed on this machine.");
      await guardMacAppQuarantine({ engine: "pi", bin, checkQuarantine, allowCuaFallback: false });
      const resolvedCwd = resolveCwdPath(cwd) || effectiveHome;
      const { model: effectiveModel, effort: effectiveEffort } = resolveEngineDispatchDefaults("pi", {
        model,
        effort,
        homeDir: effectiveHome,
        env: effectiveEnv,
        allowNativeFallback: true,
      });
      const entry = await acquireSession({ bin, cwd: resolvedCwd, model: effectiveModel, effort: effectiveEffort, mode, botContext, config: dispatchConfig || config || null, runtimeBaseDir: store?.baseDir || "", reserveForNewRun: true });

      let run;
      try {
        const diskLogger =
          taskId && store
            ? createTaskDiskLogger({
                taskId,
                bin,
                args: ["--mode", "rpc"],
                cwd: resolvedCwd,
                store,
                homeDir: effectiveHome,
                transport: "pi_rpc",
              })
            : null;
        diskLogger?.logStart?.({ pid: entry.rpc.pid || null });

        let settleResolve = null;
        const settlePromise = new Promise((r) => {
          settleResolve = r;
        });
        run = {
          taskId: taskId || `pi_rpc_${Date.now()}`,
          sessionId: entry.sessionId,
          entry,
          store,
          diskLogger,
          outputText: "",
          hasStreamedDeltas: false,
          lastError: "",
          settled: false,
          settleResolve,
          settlePromise,
        };
        entry.activeRun = run;
        activeRunsByTaskId.set(run.taskId, run);

        if (store && taskId) {
          store.updateTask(taskId, {
            sessionId: entry.sessionId,
            pid: entry.rpc.pid || null,
            status: "working",
            statusMessage: `Pi RPC session started (${entry.sessionId.slice(0, 8)})`,
            transport: "pi_rpc",
            foregroundVisible: false,
            remoteStopSupported: true,
            ...(diskLogger?.logPath ? { logPath: diskLogger.logPath } : {}),
          });
        }
        entry._releaseReserve?.();
        entry._releaseReserve = null;
      } catch (err) {
        rollbackUnstartedRun(entry, run);
        throw err;
      }

      await entry.rpc.command({ type: "prompt", message: prompt, streamingBehavior: "followUp" }, null).catch((err) => {
        finishRun(run, {
          status: "failed",
          statusMessage: err instanceof Error ? err.message : String(err),
          error: { code: -32000, message: err instanceof Error ? err.message : String(err) },
        });
        throw err;
      });

      return {
        sessionId: entry.sessionId,
        pid: entry.rpc.pid || null,
        status: run.settled ? "completed" : "working",
        statusMessage: `Pi RPC session active (${entry.sessionId.slice(0, 8)})`,
        remoteStopSupported: true,
        transport: "pi_rpc",
        foregroundVisible: false,
      };
    },
    async getSessionStatus(sessionId) {
      const cleanSid = String(sessionId || "").trim();
      if (!cleanSid) return { status: "idle", busy: false, waiting: false };
      for (const item of pendingUiRequests.values()) {
        if (item.sessionId === cleanSid) {
          return {
            status: "waiting",
            busy: true,
            waiting: true,
            taskId: item.taskId,
            reason: "Pi RPC waiting for extension UI confirmation",
          };
        }
      }
      const entry = sessions.get(`sid:${cleanSid}`);
      if (entry && !entry.rpc?.closed && (entry.isStreaming || (entry.activeRun && !entry.activeRun.settled))) {
        return {
          status: "busy",
          busy: true,
          waiting: false,
          taskId: entry.activeRun?.taskId || "",
          reason: "Pi RPC session is streaming",
        };
      }
      return { status: "idle", busy: false, waiting: false };
    },
    async steer({ targetId = "", message, cwd, model = "", effort = "", mode = "", taskId, store } = {}) {
      const cleanSid = String(targetId || "").trim();
      const existing = cleanSid ? sessions.get(`sid:${cleanSid}`) : null;
      if (!existing || existing.rpc?.closed || (!existing.isStreaming && (!existing.activeRun || existing.activeRun.settled))) {
        return { supported: false, reason: "no_active_pi_rpc_turn" };
      }
      return await this.pushMessage({
        targetId: cleanSid,
        message,
        cwd,
        model,
        effort,
        mode,
        deliveryMode: "steer",
        taskId,
        store,
      });
    },
    async pushMessage({ targetId = "", message, cwd, model = "", effort = "", mode = "", deliveryMode = "auto", botContext = null, config: dispatchConfig = null, taskId, store } = {}) {
      const bin = findBin();
      if (!bin) throw new Error("Pi CLI is not installed on this machine.");
      await guardMacAppQuarantine({ engine: "pi", bin, checkQuarantine, allowCuaFallback: false });
      const resolvedCwd = resolveCwdPath(cwd) || effectiveHome;
      const entry = await acquireSession({ bin, cwd: resolvedCwd, sessionId: targetId, model, effort, mode, botContext, config: dispatchConfig || config || null, runtimeBaseDir: store?.baseDir || "" });

      let diskLogger = null;
      try {
        diskLogger =
          taskId && store
            ? createTaskDiskLogger({
                taskId,
                bin,
                args: ["--mode", "rpc"],
                cwd: resolvedCwd,
                store,
                homeDir: effectiveHome,
                transport: "pi_rpc",
              })
            : null;
        diskLogger?.logStart?.({ pid: entry.rpc.pid || null });
      } catch (err) {
        rollbackUnstartedRun(entry, null);
        throw err;
      }

      if (entry.activeRun && !entry.activeRun.settled) {
        entry._releaseReserve?.();
        entry._releaseReserve = null;
        if (deliveryMode === "queue") {
          try {
            await entry.rpc.command({ type: "follow_up", message }, 10_000);
          } catch {
            await entry.rpc.command({ type: "prompt", message, streamingBehavior: "followUp" }, 10_000);
          }
          if (store && taskId) {
            store.updateTask(taskId, {
              sessionId: entry.sessionId,
              status: "completed",
              statusMessage: `Queued follow-up in Pi session (${entry.sessionId.slice(0, 8)})`,
              transport: "pi_rpc",
              foregroundVisible: false,
              remoteStopSupported: true,
              result: {
                summary: `Queued follow-up on Pi session ${entry.sessionId}.`,
                sessionId: entry.sessionId,
                queued: true,
                queueStrategy: "pi_follow_up",
                targetTaskId: entry.activeRun.taskId,
              },
              ...(diskLogger?.logPath ? { logPath: diskLogger.logPath } : {}),
            });
          }
          diskLogger?.logExit?.({ code: 0, status: "completed" });
          return {
            delivered: true,
            steered: false,
            queued: true,
            queueStrategy: "pi_follow_up",
            targetTaskId: entry.activeRun.taskId,
            sessionId: entry.sessionId,
            transport: "pi_rpc",
            foregroundVisible: false,
            pid: entry.rpc.pid || null,
          };
        }
        await entry.rpc.command({ type: "steer", message }, 10_000);
        if (store && taskId) {
          store.updateTask(taskId, {
            sessionId: entry.sessionId,
            status: "completed",
            statusMessage: `Steered active Pi session (${entry.sessionId.slice(0, 8)})`,
            transport: "pi_rpc",
            foregroundVisible: false,
            remoteStopSupported: true,
            result: {
              summary: `Steered active Pi turn on ${entry.sessionId}.`,
              sessionId: entry.sessionId,
              steered: true,
              steerStrategy: "pi_steer",
              targetTaskId: entry.activeRun.taskId,
            },
            ...(diskLogger?.logPath ? { logPath: diskLogger.logPath } : {}),
          });
        }
        diskLogger?.logExit?.({ code: 0, status: "completed" });
        return {
          delivered: true,
          steered: true,
          steerStrategy: "pi_steer",
          targetTaskId: entry.activeRun.taskId,
          queued: true,
          sessionId: entry.sessionId,
          transport: "pi_rpc",
          foregroundVisible: false,
          pid: entry.rpc.pid || null,
        };
      }

      let run = null;
      try {
        let settleResolve = null;
        const settlePromise = new Promise((r) => {
          settleResolve = r;
        });
        run = {
          taskId: taskId || `pi_rpc_${Date.now()}`,
          sessionId: entry.sessionId,
          entry,
          store,
          diskLogger,
          outputText: "",
          hasStreamedDeltas: false,
          lastError: "",
          settled: false,
          settleResolve,
          settlePromise,
        };
        entry.activeRun = run;
        activeRunsByTaskId.set(run.taskId, run);

        if (store && taskId) {
          store.updateTask(taskId, {
            sessionId: entry.sessionId,
            pid: entry.rpc.pid || null,
            status: "working",
            statusMessage: `Pi RPC follow-up sent (${entry.sessionId.slice(0, 8)})`,
            transport: "pi_rpc",
            foregroundVisible: false,
            remoteStopSupported: true,
            ...(diskLogger?.logPath ? { logPath: diskLogger.logPath } : {}),
          });
        }
        entry._releaseReserve?.();
        entry._releaseReserve = null;
      } catch (err) {
        rollbackUnstartedRun(entry, run);
        throw err;
      }

      await entry.rpc.command({ type: "prompt", message, streamingBehavior: "followUp" }, null).catch((err) => {
        finishRun(run, {
          status: "failed",
          statusMessage: err instanceof Error ? err.message : String(err),
          error: { code: -32000, message: err instanceof Error ? err.message : String(err) },
        });
        throw err;
      });

      return {
        delivered: true,
        sessionId: entry.sessionId,
        transport: "pi_rpc",
        foregroundVisible: false,
        pid: entry.rpc.pid || null,
      };
    },
    respondToPermission({ taskId = "", sessionId = "", requestId = "", optionId = "", allow = false, cancelled = false } = {}) {
      let pending = taskId ? pendingUiRequests.get(taskId) : null;
      if (!pending && (sessionId || requestId)) {
        for (const item of pendingUiRequests.values()) {
          if ((requestId && item.requestId === requestId) || (sessionId && item.sessionId === sessionId)) {
            pending = item;
            break;
          }
        }
      }
      if (!pending) return { ok: false, error: "No pending Pi UI request." };
      pendingUiRequests.delete(pending.taskId);

      const response =
        pending.method === "confirm"
          ? { type: "extension_ui_response", id: pending.requestId, confirmed: Boolean(allow) && !cancelled }
          : cancelled || !allow
          ? { type: "extension_ui_response", id: pending.requestId, cancelled: true }
          : { type: "extension_ui_response", id: pending.requestId, value: optionId || "allow" };
      pending.entry.rpc.sendRaw(response);

      const run = activeRunsByTaskId.get(pending.taskId);
      if (run && !run.settled && run.store) {
        run.store.updateTask(run.taskId, {
          status: "working",
          statusMessage: allow ? "Pi UI confirmed; resuming" : "Pi UI declined",
          inputRequests: {},
        });
      }
      return { ok: true, taskId: pending.taskId, requestId: pending.requestId, allow: Boolean(allow) };
    },
    async inspect(task) {
      if (!task?.taskId) return null;
      const run = activeRunsByTaskId.get(task.taskId);
      if (!run) return null;
      return {
        status: run.settled ? "completed" : task.status,
        statusMessage: task.statusMessage,
      };
    },
    async cancel(task, reason = "Cancelled by caller") {
      let run = task?.taskId ? activeRunsByTaskId.get(task.taskId) : null;
      const cleanSid = String(task?.sessionId || "").trim();
      if (!run && cleanSid) {
        const entry = sessions.get(`sid:${cleanSid}`);
        if (entry?.activeRun && !entry.activeRun.settled) {
          run = entry.activeRun;
        } else {
          for (const candidate of activeRunsByTaskId.values()) {
            if (candidate.sessionId === cleanSid && !candidate.settled) {
              run = candidate;
              break;
            }
          }
        }
      }
      const pending =
        (task?.taskId ? pendingUiRequests.get(task.taskId) : null) ||
        (cleanSid ? Array.from(pendingUiRequests.values()).find((item) => item.sessionId === cleanSid) : null);
      if (pending) {
        pendingUiRequests.delete(pending.taskId);
        try {
          pending.entry.rpc.sendRaw({ type: "extension_ui_response", id: pending.requestId, cancelled: true });
        } catch {}
      }
      if (!run || run.settled) {
        const entry = cleanSid ? sessions.get(`sid:${cleanSid}`) : null;
        if (entry && !entry.rpc?.closed && entry.isStreaming) {
          await entry.rpc.command({ type: "abort" }, 5000).catch(() => {});
          entry.isStreaming = false;
          return { processKilled: true, remoteStopSupported: true, transport: "pi_rpc" };
        }
        return { processKilled: false, remoteStopSupported: true };
      }
      await run.entry?.rpc?.command?.({ type: "abort" }, 5000).catch(() => {});
      if (!run.settled && run.settlePromise) {
        await Promise.race([run.settlePromise, new Promise((r) => setTimeout(r, 1500))]);
      }
      if (run.entry) run.entry.isStreaming = false;
      finishRun(run, { status: "cancelled", statusMessage: reason });
      return { processKilled: true, remoteStopSupported: true, transport: "pi_rpc" };
    },
    async close() {
      closing = true;
      for (const run of Array.from(activeRunsByTaskId.values())) {
        finishRun(run, { status: "cancelled", statusMessage: "Provider closed" });
      }
      pendingUiRequests.clear();
      const uniq = Array.from(new Set(sessions.values()));
      sessions.clear();
      for (const entry of uniq) clearIdleTimer(entry);
      await Promise.allSettled(uniq.map((entry) => entry.rpc.close("Provider closed")));
    },
  };
}
