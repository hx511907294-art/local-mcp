import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { existsSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  applyAvailabilityToProbe,
  evaluateEngineAvailability,
  inspectOpenCodeAuth,
} from "../availability.js";
import { pushViaCua } from "../cua-push.js";
import {
  buildOpenCodeLocationEnv,
  discoverOpenCodeLocations,
} from "../embedded-runtimes.js";
import { resolveEngineDispatchDefaults } from "../model-catalog.js";
import { resolveOpenCodePermissionMode } from "../permission-modes.js";
import { findOpenCodeSessionContext } from "../../ui/sessions/opencode.js";
import { sanitizeSensitiveText } from "../store.js";
import {
  PLATFORM,
  createBinResolver,
  findBundledAppExecutable,
  findBundledOpenCodeCandidates,
  guardMacAppQuarantine,
  resolveCwdPath,
} from "./bin-resolve.js";
import {
  createCliProcessCanceller,
  createCliProcessInspector,
  createWindowProbeState,
  formatCuaDispatchResult,
  spawnAsyncCli,
} from "./cli-runner.js";
import { childEnvironment } from "../../core/config.js";
import { resolveCliInvocation } from "../process-utils.js";
import {
  buildOpenCodeAuthHeaders,
  createOpenCodeRpcRuntime,
  isHtmlResponse,
  openCodeDirectoryHeaders,
} from "./opencode-rpc.js";
import {
  buildLocalMcpStdioServer,
  buildOpenCodeLaunchInjection,
  mergeBotMcpServers,
} from "../../bots/cli-inject.js";

const loopbackUrlCaches = new Map();

const execProbe = promisify(execFile);
let windowsTaskList;

async function readWindowsProcesses(run) {
  const options = {
    encoding: "utf8",
    timeout: 2500,
    windowsHide: true,
    stdio: ["ignore", "pipe", "ignore"],
  };
  // tasklist can stall for seconds even with an image filter. Get-Process
  // only needs the process name (without .exe) and PID. Keep the script static.
  try {
    const command = "Get-Process | Select-Object ProcessName,Id | ConvertTo-Csv -NoTypeInformation";
    const { stdout } = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], options);
    return { stdout, suffix: ".exe" };
  } catch {
    const { stdout } = await run("tasklist", ["/fo", "csv", "/nh"], options);
    return { stdout, suffix: "" };
  }
}

// OpenCode and MiMo refresh concurrently. Only share the in-flight process
// snapshot, never the set of matching PIDs or the resulting server URLs.
async function findWindowsPids(imageNames, run) {
  windowsTaskList ??= readWindowsProcesses(run).finally(() => { windowsTaskList = null; });
  const { stdout, suffix } = await windowsTaskList;
  const names = new Set(imageNames.map((name) => name.toLowerCase()));
  const pids = new Set();
  for (const line of stdout.split(/\r?\n/)) {
    const match = line.match(/^"([^"]+)","(\d+)"/);
    if (match && names.has(match[1].toLowerCase() + suffix)) pids.add(match[2]);
  }
  return pids;
}

export async function discoverLoopbackUrlsForProcess({
  platform = PLATFORM,
  run = execProbe,
  cacheKey = "opencode",
  winImageNames = ["opencode.exe"],
  lsofPattern = /\bopencode\b/i,
} = {}) {
  const now = Date.now();
  const cached = loopbackUrlCaches.get(cacheKey);
  if (cached && now - cached.at < 5000) {
    return cached.urls;
  }
  const urls = [];
  try {
    if (platform === "win32") {
      const pids = await findWindowsPids(winImageNames, run);
      if (pids.size === 0) {
        loopbackUrlCaches.set(cacheKey, { at: now, urls: [] });
        return [];
      }
      const { stdout: netOut } = await run("netstat", ["-ano", "-p", "tcp"], {
        encoding: "utf8",
        timeout: 1500,
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"],
      });
      for (const line of String(netOut || "").split(/\r?\n/)) {
        const m = line.trim().match(/^TCP\s+(127\.0\.0\.1|0\.0\.0\.0|\[::1\]|\[::\]):(\d+)\s+\S+\s+LISTENING\s+(\d+)$/i);
        if (m && pids.has(m[3])) {
          urls.push(`http://127.0.0.1:${m[2]}`);
        }
      }
    } else {
      const { stdout: lsofOut } = await run("lsof", ["-nP", "-iTCP", "-sTCP:LISTEN"], {
        encoding: "utf8",
        timeout: 1500,
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"],
      });
      for (const line of String(lsofOut || "").split(/\r?\n/)) {
        if (!lsofPattern.test(line)) continue;
        const m = line.match(/(?:127\.0\.0\.1|localhost|\[::1\]|\*):(\d+)\s+\(LISTEN\)/i);
        if (m) {
          urls.push(`http://127.0.0.1:${m[1]}`);
        }
      }
    }
  } catch {
    // A timed-out process lookup is not a confirmed empty result.
    if (platform !== "win32") loopbackUrlCaches.set(cacheKey, { at: now, urls: [] });
    return [];
  }
  const deduped = Array.from(new Set(urls));
  loopbackUrlCaches.set(cacheKey, { at: now, urls: deduped });
  return deduped;
}

async function discoverOpenCodeLoopbackUrls() {
  return await discoverLoopbackUrlsForProcess({
    cacheKey: "opencode",
    winImageNames: ["opencode.exe", "opencode-cli.exe"],
    lsofPattern: /\bopencode(?:-cli)?\b/i,
  });
}

export function parseOpenCodeLine(line, state) {
  try {
    const obj = JSON.parse(line);
    const sid = obj.sessionID || obj.sessionId || obj.session_id || obj.id;
    if (typeof sid === "string" && sid.trim()) state.sessionId = sid.trim();
    if (typeof obj.text === "string" && obj.text) {
      state.finalMessage = obj.text;
    } else if (typeof obj.part?.text === "string" && obj.part.text) {
      state.finalMessage = `${state.finalMessage || ""}${obj.part.text}`;
    } else if (typeof obj.result === "string" && obj.result) {
      state.finalMessage = obj.result;
    }
  } catch {
    // Non-JSON line.
  }
}

export function createOpenCodeAdapter({
  config,
  findBin: findBinOverride,
  fetchImpl: fetchOverride,
  spawnCli: spawnCliOverride,
  serverUrls: serverUrlsOverride,
  probeServer: probeServerOverride,
  probeRunDirFlag: probeRunDirFlagOverride,
  manageServer: manageServerOption,
  sse: sseOption,
  spawnServer,
  onApprovalRequired,
  cuaClient,
  checkQuarantine,
  env: envOverride,
  homeDir: homeDirOverride,
} = {}) {
  const winState = createWindowProbeState("opencode", { cuaClient });
  const effectiveEnv = envOverride || process.env;
  const effectiveHome = homeDirOverride || os.homedir();
  const resolveOpenCodeBin = createBinResolver({
    findBinOverride,
    names: ["opencode", "opencode-cli"],
    engine: "opencode",
    extraCandidates: () =>
      findBundledOpenCodeCandidates({ platform: PLATFORM, home: effectiveHome, env: effectiveEnv }),
    env: effectiveEnv,
    home: effectiveHome,
  });
  const findBin = () => resolveOpenCodeBin().path;
  const resolveHostLocationEnv = (binRes) => {
    if (!binRes || binRes.source !== "host_bundled" || !binRes.hostId) return {};
    const locs = discoverOpenCodeLocations({ platform: PLATFORM, home: effectiveHome, env: effectiveEnv });
    const matched = locs.find((l) => l.hostId === binRes.hostId) || locs.find((l) => l.kind === "host_bundled");
    return matched ? buildOpenCodeLocationEnv(matched, effectiveEnv) : {};
  };
  const runFetch = typeof fetchOverride === "function" ? fetchOverride : fetch;
  const runSpawnCli = typeof spawnCliOverride === "function" ? spawnCliOverride : spawnAsyncCli;
  const hasMockTransport = Boolean(
    typeof probeServerOverride === "function" ||
      typeof fetchOverride === "function" ||
      typeof spawnCliOverride === "function"
  );
  const rpcRuntime = createOpenCodeRpcRuntime({
    env: effectiveEnv,
    homeDir: effectiveHome,
    fetchImpl: runFetch,
    spawnServer,
    onApprovalRequired,
  });
  const shouldUseRpcStream = ({ activeUrl = "", profile = "" } = {}) => {
    if (profile === "rpc" || sseOption === true || manageServerOption === true || typeof spawnServer === "function") {
      return true;
    }
    if (hasMockTransport || typeof findBinOverride === "function" || manageServerOption === false) return false;
    return Boolean(activeUrl);
  };

  const candidateUrls = async ({ discoveredOnly = false } = {}) => {
    if (Array.isArray(serverUrlsOverride)) return serverUrlsOverride.filter(Boolean);
    const envUrl = String(effectiveEnv.OPENCODE_SERVER_URL || effectiveEnv.OPENCODE_URL || "").trim();
    const list = [];
    if (envUrl && !discoveredOnly) list.push(envUrl.replace(/\/+$/, ""));
    if (!hasMockTransport && typeof findBinOverride !== "function") {
      list.push(...await discoverOpenCodeLoopbackUrls());
    }
    if (!discoveredOnly) list.push("http://127.0.0.1:4096", "http://127.0.0.1:4097");
    return Array.from(new Set(list));
  };

  let cachedServerUrl = "";
  let cachedServerAt = 0;
  const incompatibleServerUrls = new Map();
  const managedApiBaseUrls = new Map();
  const runDirFlagCache = new Map();
  const INCOMPATIBLE_SERVER_TTL_MS = 60_000;

  const isServerMarkedIncompatible = (url) => {
    const clean = String(url || "").replace(/\/+$/, "");
    if (!clean) return false;
    const expiresAt = incompatibleServerUrls.get(clean);
    if (!expiresAt) return false;
    if (Date.now() >= expiresAt) {
      incompatibleServerUrls.delete(clean);
      return false;
    }
    return true;
  };

  const markServerIncompatible = (url) => {
    const clean = String(url || "").replace(/\/+$/, "");
    if (!clean) return;
    incompatibleServerUrls.set(clean, Date.now() + INCOMPATIBLE_SERVER_TTL_MS);
    managedApiBaseUrls.delete(clean);
    const root = clean.replace(/\/api$/i, "");
    if (root && root !== clean) {
      incompatibleServerUrls.set(root, Date.now() + INCOMPATIBLE_SERVER_TTL_MS);
      managedApiBaseUrls.delete(root);
    }
  };

  const getActiveManagedUrl = (envOverrides = null) => {
    const managed = String(rpcRuntime.getManagedUrl(envOverrides) || "").replace(/\/+$/, "");
    if (!managed) return "";
    const resolved = managedApiBaseUrls.get(managed) || managed;
    if (isServerMarkedIncompatible(managed) || isServerMarkedIncompatible(resolved)) return "";
    return resolved;
  };

  const buildRunDirCacheKey = (bin) => {
    const clean = String(bin || "").trim();
    if (!clean) return "";
    try {
      const st = statSync(clean);
      return `${clean}|${st.mtimeMs}|${st.size}`;
    } catch {
      return clean;
    }
  };

  const supportsRunDirFlag = async (bin, targetEnv = effectiveEnv) => {
    const clean = String(bin || "").trim();
    if (!clean) return false;
    if (typeof probeRunDirFlagOverride === "function") {
      const key = `${clean}|override`;
      if (runDirFlagCache.has(key)) return runDirFlagCache.get(key);
      const supported = Boolean(await probeRunDirFlagOverride(clean));
      runDirFlagCache.set(key, supported);
      return supported;
    }
    if (hasMockTransport && !existsSync(clean)) {
      return true;
    }
    const key = buildRunDirCacheKey(clean);
    if (runDirFlagCache.has(key)) return runDirFlagCache.get(key);
    let supported = false;
    try {
      const resolved = resolveCliInvocation(clean, ["run", "--help"], childEnvironment(targetEnv));
      const out = await execProbe(resolved.bin, resolved.args, {
        encoding: "utf8",
        timeout: 2500,
        windowsHide: true,
        maxBuffer: 512 * 1024,
        env: resolved.env,
      });
      const combined = `${out?.stdout || ""}\n${out?.stderr || ""}`;
      if (/\b(?:options|flags|usage|commands|description)\b/i.test(combined)) {
        supported = /(?:^|[\s,])--dir(?:[\s=,]|$)/m.test(combined);
      }
    } catch (err) {
      const combined = `${err?.stdout || ""}\n${err?.stderr || ""}`;
      if (/\b(?:options|flags|usage|commands|description)\b/i.test(combined)) {
        supported = /(?:^|[\s,])--dir(?:[\s=,]|$)/m.test(combined);
      }
    }
    runDirFlagCache.set(key, supported);
    return supported;
  };

  const bestEffortDeleteSession = async (baseUrl, sessionId, dirQuery, headers) => {
    if (!baseUrl || !sessionId) return;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1500);
    timer.unref?.();
    try {
      await runFetch(`${baseUrl}/session/${encodeURIComponent(sessionId)}${dirQuery}`, {
        method: "DELETE",
        headers,
        signal: controller.signal,
      });
    } catch {
      // Best-effort cleanup only.
    } finally {
      clearTimeout(timer);
    }
  };

  const buildOcAuthHeaders = (targetEnv = effectiveEnv) =>
    buildOpenCodeAuthHeaders(targetEnv, {
      homeDir: effectiveHome,
      allowServiceConfigFallback: true,
    });

  const probeSessionApiBase = async (base, authHeaders) => {
    const cleanBase = String(base || "").replace(/\/+$/, "");
    if (!cleanBase) return "";
    const candidates = cleanBase.endsWith("/api")
      ? [cleanBase]
      : [cleanBase, `${cleanBase}/api`];
    for (const apiBase of candidates) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 700);
      try {
        const res = await runFetch(`${apiBase}/session`, {
          method: "GET",
          signal: controller.signal,
          headers: { accept: "application/json", ...authHeaders },
        });
        if (!res.ok) continue;
        // OpenCode 2.x serves its Web SPA HTML on /session while the real JSON API lives under /api/session.
        if (isHtmlResponse(res)) continue;
        const parsed = await res.json().catch(() => null);
        if (parsed && typeof parsed === "object") {
          return apiBase;
        }
      } catch {
        // Not listening or unreachable.
      } finally {
        clearTimeout(timer);
      }
    }
    return "";
  };

  const probeServerUrl = async ({ force = false, discoveredOnly = false } = {}) => {
    if (typeof probeServerOverride === "function") {
      const url = await probeServerOverride();
      cachedServerUrl = url ? String(url).replace(/\/+$/, "") : "";
      cachedServerAt = Date.now();
      return cachedServerUrl;
    }
    const now = Date.now();
    if (!force && now - cachedServerAt < 5000) return cachedServerUrl;
    const authHeaders = buildOcAuthHeaders(effectiveEnv);
    for (const base of await candidateUrls({ discoveredOnly })) {
      const matchedApiBase = await probeSessionApiBase(base, authHeaders);
      if (matchedApiBase) {
        incompatibleServerUrls.delete(matchedApiBase);
        incompatibleServerUrls.delete(String(base || "").replace(/\/+$/, ""));
        cachedServerUrl = matchedApiBase;
        cachedServerAt = Date.now();
        return cachedServerUrl;
      }
    }
    if (discoveredOnly) return "";
    cachedServerUrl = "";
    cachedServerAt = Date.now();
    return "";
  };

  const baseInspector = createCliProcessInspector("OpenCode process");
  const baseCanceller = createCliProcessCanceller({ remoteStopFromPid: false });

  return {
    name: "opencode",
    supportsPush: true,
    setApprovalHandler(fn) {
      rpcRuntime.setApprovalHandler(fn);
    },
    async respondToPermission(opts) {
      return await rpcRuntime.respondToPermission(opts);
    },
    async refreshProbe(opts = {}) {
      if (opts.discoveredOnly) return probeServerUrl({ force: true, discoveredOnly: true });
      await Promise.all([probeServerUrl({ force: true }), winState.refresh(opts)]);
    },
    probe() {
      const binRes = resolveOpenCodeBin();
      const bin = binRes.path;
      const desktopExe =
        typeof findBinOverride === "function"
          ? ""
          : findBundledAppExecutable("opencode", { home: effectiveHome, env: effectiveEnv });
      const locations =
        typeof findBinOverride === "function"
          ? []
          : discoverOpenCodeLocations({ platform: PLATFORM, home: effectiveHome, env: effectiveEnv });
      const defaultDataDir = path.join(effectiveHome, ".local", "share", "opencode");
      const dataDirs = Array.from(
        new Set(
          locations
            .filter((l) => l.hasDataDir || l.hasDb || l.hasLegacyStorage)
            .map((l) => l.opencodeDataDir)
            .filter(Boolean)
        )
      );
      if (dataDirs.length === 0 && existsSync(defaultDataDir)) {
        dataDirs.push(defaultDataDir);
      }
      const embeddedHostsMap = new Map();
      if (binRes.source === "host_bundled" && binRes.hostId) {
        embeddedHostsMap.set(binRes.hostId, {
          hostId: binRes.hostId,
          hostLabel: binRes.hostLabel || binRes.hostId,
          executable: bin,
        });
      }
      for (const loc of locations) {
        if (loc.kind !== "host_bundled" || !loc.hostId) continue;
        const prev = embeddedHostsMap.get(loc.hostId) || {
          hostId: loc.hostId,
          hostLabel: loc.hostLabel || loc.hostId,
        };
        if (loc.bundledBin && !prev.executable) prev.executable = loc.bundledBin;
        if (loc.hasDataDir || loc.hasDb) prev.dataDir = loc.opencodeDataDir;
        prev.hasDb = Boolean(loc.hasDb);
        embeddedHostsMap.set(loc.hostId, prev);
      }
      const embeddedHosts = Array.from(embeddedHostsMap.values());

      const envUrl = String(effectiveEnv.OPENCODE_SERVER_URL || effectiveEnv.OPENCODE_URL || "").trim().replace(/\/+$/, "");
      const managedUrl = getActiveManagedUrl();
      const activeUrl = managedUrl || cachedServerUrl || (cachedServerAt === 0 ? envUrl : "");
      const win = winState.get();
      const windowDetected = Boolean(win.detected);
      const opencodeAuth = !activeUrl && bin ? inspectOpenCodeAuth({ home: effectiveHome, env: effectiveEnv, platform: PLATFORM }) : undefined;
      const cliReady = Boolean(bin && opencodeAuth?.loggedIn);
      const desktopInstalled = Boolean(desktopExe || activeUrl || windowDetected);
      const desktopRunning = Boolean(activeUrl || windowDetected);
      const sseSupported = Boolean(sseOption === true || manageServerOption === true || typeof spawnServer === "function" || (!hasMockTransport && (activeUrl || cliReady)));
      const transport = activeUrl
        ? "opencode_http"
        : cliReady
        ? "opencode_cli"
        : windowDetected
        ? "cua_ui"
        : bin
        ? "opencode_cli"
        : "none";
      const available = Boolean(activeUrl || cliReady || windowDetected || bin);
      const primaryHostLabel = binRes.source === "host_bundled" ? binRes.hostLabel || "" : "";
      const primaryHostId = binRes.source === "host_bundled" ? binRes.hostId || "" : "";
      const detail = activeUrl
        ? `OpenCode server active at ${activeUrl}`
        : transport === "cua_ui"
        ? "OpenCode Desktop window ready (CUA UI)"
        : bin
        ? binRes.source === "host_bundled" && binRes.hostLabel
          ? `OpenCode CLI detected (${binRes.hostLabel} bundled: ${path.basename(bin)})`
          : embeddedHosts.length > 0
            ? `OpenCode CLI detected (${path.basename(bin)}; + ${embeddedHosts.map((h) => h.hostLabel).join(", ")})`
            : `OpenCode CLI detected (${path.basename(bin)})`
        : desktopExe
        ? "OpenCode Desktop installed (open window or install opencode CLI)"
        : "OpenCode not installed";
      const baseProbe = {
        engine: "opencode",
        available,
        installed: Boolean(bin || desktopExe || activeUrl || windowDetected),
        running: desktopRunning,
        cliInstalled: Boolean(bin),
        cliReady,
        desktopInstalled,
        desktopRunning,
        supportsPush: available,
        foregroundPush: desktopRunning,
        queueSupported: Boolean(activeUrl || (cliReady && sseSupported)),
        sseSupported,
        bundledBin: Boolean(bin || desktopExe),
        ...(primaryHostId ? { hostId: primaryHostId } : {}),
        ...(primaryHostLabel ? { hostLabel: primaryHostLabel } : {}),
        ...(embeddedHosts.length > 0 ? { embeddedHosts } : {}),
        ...(dataDirs.length > 0 ? { dataDirs } : {}),
        windowDetected,
        transport,
        foregroundHint: activeUrl
          ? `Live foreground push via OpenCode HTTP server (${activeUrl})`
          : cliReady
          ? "Persistent SSE serve + prompt_async (or opencode run fallback)"
          : windowDetected
          ? "OpenCode Desktop window open (CUA foreground push ready)"
          : desktopInstalled
          ? "Open OpenCode Desktop app (or install/login opencode-ai CLI)"
          : "OpenCode not installed",
        executable: bin || desktopExe || activeUrl || "",
        dataDir: dataDirs[0] || (existsSync(defaultDataDir) ? defaultDataDir : ""),
        detail,
      };
      const availability = evaluateEngineAvailability(baseProbe, {
        onPath: binRes.onPath,
        cliEntry: bin,
        home: effectiveHome,
        env: effectiveEnv,
        platform: PLATFORM,
        opencodeAuth,
      });
      return applyAvailabilityToProbe(baseProbe, availability);
    },
    resolveSessionContext(sessionId) {
      return findOpenCodeSessionContext(effectiveHome, sessionId, { env: effectiveEnv, platform: PLATFORM });
    },
    resolveSessionCwd(sessionId) {
      return findOpenCodeSessionContext(effectiveHome, sessionId, { env: effectiveEnv, platform: PLATFORM })?.cwd || "";
    },
    async dispatch({ prompt, cwd, model = "", effort = "", mode = "", title = "", profile = "", foreground = false, botContext = null, config: dispatchConfig = null, taskId, store, bin: binOverride = "", env: envOverride = null }) {
      const effectiveConfig = dispatchConfig || config || null;
      const targetCwd = resolveCwdPath(cwd);
      const binRes = resolveOpenCodeBin();
      const targetBin = binOverride || binRes.path;
      const hostEnvOverrides = envOverride ? { ...envOverride } : resolveHostLocationEnv(binRes);
      const hasEnvOverrides = Object.keys(hostEnvOverrides).length > 0;
      const effectiveRunEnv = hasEnvOverrides ? { ...effectiveEnv, ...hostEnvOverrides } : effectiveEnv;
      const cleanPermMode = resolveOpenCodePermissionMode(mode);
      const { model: effectiveModel } = resolveEngineDispatchDefaults("opencode", {
        model,
        effort,
        homeDir: effectiveHome,
        env: effectiveRunEnv,
        allowNativeFallback: true,
      });

      const envKeyOverrides = hasEnvOverrides ? hostEnvOverrides : null;
      const rawManagedUrl = String(rpcRuntime.getManagedUrl(envKeyOverrides) || "").replace(/\/+$/, "");
      const managedIncompatible = Boolean(rawManagedUrl && isServerMarkedIncompatible(rawManagedUrl));
      let activeUrl = getActiveManagedUrl(envKeyOverrides) || (hasEnvOverrides ? "" : await probeServerUrl());
      if (
        !foreground &&
        !activeUrl &&
        !managedIncompatible &&
        targetBin &&
        (manageServerOption === true ||
          profile === "rpc" ||
          typeof spawnServer === "function" ||
          (!hasMockTransport && typeof findBinOverride !== "function" && manageServerOption !== false))
      ) {
        try {
          const servedUrl = String(
            await rpcRuntime.ensureServer({
              bin: targetBin,
              cwd: targetCwd || effectiveHome,
              env: envKeyOverrides,
            })
          ).replace(/\/+$/, "");
          const apiBase =
            typeof probeServerOverride === "function"
              ? servedUrl
              : await probeSessionApiBase(servedUrl, buildOcAuthHeaders(effectiveRunEnv));
          if (apiBase) {
            managedApiBaseUrls.set(servedUrl, apiBase);
            activeUrl = apiBase;
            if (!hasEnvOverrides) {
              cachedServerUrl = apiBase;
              cachedServerAt = Date.now();
            }
          } else {
            markServerIncompatible(servedUrl);
            if (!hasEnvOverrides) {
              cachedServerUrl = "";
              cachedServerAt = Date.now();
            }
            activeUrl = "";
          }
        } catch {
          activeUrl = "";
        }
      }
      const strictRpc = manageServerOption === true || sseOption === true || profile === "rpc";
      let rpcAttempted = false;
      if (!foreground && activeUrl && shouldUseRpcStream({ activeUrl, profile })) {
        rpcAttempted = true;
        try {
          return await rpcRuntime.dispatchPrompt({
            baseUrl: activeUrl,
            prompt,
            title,
            cwd: targetCwd,
            model: effectiveModel,
            mode: cleanPermMode,
            taskId,
            store,
            bin: targetBin,
            deferFailure: !strictRpc,
          });
        } catch (err) {
          if (strictRpc) {
            throw err;
          }
          if (err?.httpIncompatible) {
            markServerIncompatible(activeUrl);
            if (!hasEnvOverrides && cachedServerUrl === activeUrl) {
              cachedServerUrl = "";
              cachedServerAt = Date.now();
            }
          }
        }
      }
      const ocModelObj =
        effectiveModel && effectiveModel.includes("/")
          ? { providerID: effectiveModel.split("/")[0], modelID: effectiveModel.split("/").slice(1).join("/") }
          : undefined;
      if (!foreground && activeUrl && !rpcAttempted) {
        try {
          const dirQuery = targetCwd ? `?directory=${encodeURIComponent(targetCwd)}` : "";
          const ocHeaders = {
            "content-type": "application/json",
            accept: "application/json",
            ...buildOcAuthHeaders(effectiveRunEnv),
            ...openCodeDirectoryHeaders(targetCwd),
          };
          const createBody = {
            ...(title ? { title } : {}),
            ...(targetCwd ? { directory: targetCwd } : {}),
          };
          const createRes = await runFetch(`${activeUrl}/session${dirQuery}`, {
            method: "POST",
            headers: ocHeaders,
            body: JSON.stringify(createBody),
          });
          if (createRes.ok && !isHtmlResponse(createRes)) {
            const created = await createRes.json().catch(() => ({}));
            const sessionId = String(created?.id || created?.sessionID || created?.data?.id || created?.data?.sessionID || "").trim();
            if (sessionId) {
              const msgRes = await runFetch(`${activeUrl}/session/${encodeURIComponent(sessionId)}/message${dirQuery}`, {
                method: "POST",
                headers: ocHeaders,
                body: JSON.stringify({
                  parts: [{ type: "text", text: prompt }],
                  ...(ocModelObj ? { model: ocModelObj } : {}),
                  ...(cleanPermMode === "plan" ? { agent: "plan" } : {}),
                }),
              });
              if (msgRes.ok && !isHtmlResponse(msgRes)) {
                return {
                  sessionId,
                  status: "working",
                  statusMessage: `OpenCode foreground session started (${sessionId.slice(0, 8)})`,
                  remoteStopSupported: false,
                  transport: "opencode_http",
                  foregroundVisible: true,
                };
              }
              await bestEffortDeleteSession(activeUrl, sessionId, dirQuery, ocHeaders);
              if (isHtmlResponse(msgRes) || [401, 403, 404, 405].includes(Number(msgRes.status || 0))) {
                markServerIncompatible(activeUrl);
                if (!hasEnvOverrides && cachedServerUrl === activeUrl) {
                  cachedServerUrl = "";
                  cachedServerAt = Date.now();
                }
              }
            }
          } else if (isHtmlResponse(createRes) || [401, 403, 404, 405].includes(Number(createRes.status || 0))) {
            markServerIncompatible(activeUrl);
            if (!hasEnvOverrides && cachedServerUrl === activeUrl) {
              cachedServerUrl = "";
              cachedServerAt = Date.now();
            }
          }
        } catch {
          // Fall back to opencode run CLI.
        }
      }

      if (foreground || !targetBin) {
        await winState.refresh();
        if (winState.get().detected) {
          const cuaRes = await pushViaCua({ engine: "opencode", message: prompt, title, cwd: targetCwd, newSession: true, cuaClient });
          return formatCuaDispatchResult(cuaRes);
        }
        if (!targetBin) throw new Error("OpenCode server is offline and opencode CLI is not installed.");
      }
      await guardMacAppQuarantine({ engine: "opencode", bin: targetBin, checkQuarantine, allowCuaFallback: false });
      const args = ["run", "--format", "json"];
      if (targetCwd && (await supportsRunDirFlag(targetBin, effectiveRunEnv))) args.push("--dir", targetCwd);
      if (title) args.push("--title", String(title).slice(0, 120));
      if (effectiveModel) args.push("-m", effectiveModel);
      if (cleanPermMode === "plan") args.push("--agent", "plan");
      if (cleanPermMode === "auto") args.push("--auto");
      args.push(prompt);
      const ocCleanups = [];
      let cliEnv = hasEnvOverrides ? effectiveRunEnv : undefined;
      if (botContext) {
        const botId = String(botContext.botId || "").trim();
        const localMcp = buildLocalMcpStdioServer({
          config: effectiveConfig,
          cwd: targetCwd || cwd || effectiveHome,
          callerId: botId ? `bot:${botId}` : "opencode:cli",
          botContext,
          modeId: cleanPermMode || mode,
          runtimeBaseDir: store?.baseDir || "",
          homeDir: effectiveHome,
          prefix: "opencode-mcp",
        });
        ocCleanups.push(localMcp.cleanup);
        const servers = mergeBotMcpServers({ localMcpServer: localMcp.server, botContext });
        const injected = buildOpenCodeLaunchInjection({
          servers,
          instructionsText: botContext.preamble || "",
          existingConfigContent: String(effectiveRunEnv?.OPENCODE_CONFIG_CONTENT || ""),
          config: effectiveConfig,
          homeDir: effectiveHome,
        });
        ocCleanups.push(injected.cleanup);
        cliEnv = {
          ...(effectiveRunEnv || {}),
          ...injected.env,
          ...(botId ? { LOCALMCP_BOT_ID: botId } : {}),
          ...(botContext.botName ? { LOCALMCP_BOT_NAME: String(botContext.botName) } : {}),
          ...(botContext.botHome ? { LOCALMCP_BOT_HOME: String(botContext.botHome) } : {}),
        };
      }
      const child = runSpawnCli({
        bin: targetBin,
        args,
        cwd: targetCwd || cwd,
        ...(cliEnv ? { env: cliEnv } : {}),
        taskId,
        store,
        parseLine: parseOpenCodeLine,
      });
      if (ocCleanups.length > 0 && typeof child?.once === "function") {
        child.once("exit", () => {
          while (ocCleanups.length > 0) {
            try { ocCleanups.pop()?.(); } catch {}
          }
        });
      }
      return {
        pid: child.pid || null,
        status: "working",
        statusMessage: "OpenCode CLI task started",
        remoteStopSupported: true,
        transport: "opencode_cli",
        foregroundVisible: false,
      };
    },
    async getSessionStatus(sessionId, { cwd = "" } = {}) {
      const cleanSid = String(sessionId || "").trim();
      if (!cleanSid) return { status: "idle", busy: false, waiting: false };
      const sessCtx = findOpenCodeSessionContext(effectiveHome, cleanSid, { env: effectiveEnv, platform: PLATFORM });
      const effectiveCwd = resolveCwdPath(cwd) || resolveCwdPath(sessCtx?.cwd || "");
      const baseUrl = rpcRuntime.getManagedUrl() || (await probeServerUrl());
      return await rpcRuntime.getSessionStatus(cleanSid, { baseUrl, cwd: effectiveCwd });
    },
    async steer({ targetId, message, cwd, model = "", mode = "", profile = "", taskId, store, bin: binOverride = "", env: envOverride = null } = {}) {
      const cleanSid = String(targetId || "").trim();
      const targetCwd = resolveCwdPath(cwd);
      const cleanPermMode = resolveOpenCodePermissionMode(mode);
      const sessCtx =
        !envOverride && cleanSid
          ? findOpenCodeSessionContext(effectiveHome, cleanSid, { env: effectiveEnv, platform: PLATFORM })
          : null;
      const effectiveCwd = targetCwd || resolveCwdPath(sessCtx?.cwd || "");
      const hostEnvOverrides = envOverride
        ? { ...envOverride }
        : sessCtx?.env && Object.keys(sessCtx.env).length > 0
          ? { ...sessCtx.env }
          : {};
      const hasEnvOverrides = Object.keys(hostEnvOverrides).length > 0;
      const effectiveRunEnv = hasEnvOverrides ? { ...effectiveEnv, ...hostEnvOverrides } : effectiveEnv;
      const activeUrl =
        rpcRuntime.getManagedUrl(hasEnvOverrides ? hostEnvOverrides : null) || (hasEnvOverrides ? "" : await probeServerUrl());
      if (activeUrl && cleanSid) {
        if (shouldUseRpcStream({ activeUrl, profile }) || rpcRuntime.hasActiveSession(cleanSid)) {
          return await rpcRuntime.dispatchPrompt({
            baseUrl: activeUrl,
            sessionId: cleanSid,
            prompt: message,
            cwd: effectiveCwd,
            model,
            mode: cleanPermMode,
            deliveryMode: "steer",
            taskId,
            store,
            bin: binOverride || sessCtx?.bin || "",
          });
        }
        const dirQuery = effectiveCwd ? `?directory=${encodeURIComponent(effectiveCwd)}` : "";
        const ocHeaders = {
          "content-type": "application/json",
          accept: "application/json",
          ...buildOcAuthHeaders(effectiveRunEnv),
          ...openCodeDirectoryHeaders(effectiveCwd),
        };
        const ocModelObj =
          model && model.includes("/")
            ? { providerID: model.split("/")[0], modelID: model.split("/").slice(1).join("/") }
            : undefined;
        const body = JSON.stringify({
          parts: [{ type: "text", text: message }],
          ...(ocModelObj ? { model: ocModelObj } : {}),
          ...(cleanPermMode === "plan" ? { agent: "plan" } : {}),
        });
        let res = await runFetch(`${activeUrl}/session/${encodeURIComponent(cleanSid)}/prompt_async${dirQuery}`, {
          method: "POST",
          headers: ocHeaders,
          body,
        });
        if (res.status === 404 || res.status === 405 || (res.ok && isHtmlResponse(res))) {
          res = await runFetch(`${activeUrl}/session/${encodeURIComponent(cleanSid)}/message${dirQuery}`, {
            method: "POST",
            headers: ocHeaders,
            body,
          });
        }
        if (res.ok && !isHtmlResponse(res)) {
          const text = sanitizeSensitiveText(await res.text().catch(() => "")).slice(0, 400);
          return {
            delivered: true,
            steered: true,
            steerStrategy: "opencode_prompt_async",
            sessionId: cleanSid,
            transport: "opencode_http",
            foregroundVisible: true,
            remoteStopSupported: true,
            output: text || `Steered OpenCode session ${cleanSid}`,
          };
        }
      }
      return { supported: false, reason: "no_live_opencode_http_server" };
    },
    async pushMessage({ targetId, message, cwd, model = "", mode = "", profile = "", deliveryMode = "auto", taskId, store, bin: binOverride = "", env: envOverride = null }) {
      const targetCwd = resolveCwdPath(cwd);
      const cleanPermMode = resolveOpenCodePermissionMode(mode);
      const sessCtx =
        !envOverride && targetId
          ? findOpenCodeSessionContext(effectiveHome, targetId, { env: effectiveEnv, platform: PLATFORM })
          : null;
      const effectiveCwd = targetCwd || resolveCwdPath(sessCtx?.cwd || "");
      const binRes = resolveOpenCodeBin();
      const targetBin = binOverride || sessCtx?.bin || binRes.path;
      const hostEnvOverrides = envOverride
        ? { ...envOverride }
        : sessCtx?.env && Object.keys(sessCtx.env).length > 0
          ? { ...sessCtx.env }
          : !sessCtx
            ? resolveHostLocationEnv(binRes)
            : {};
      const hasEnvOverrides = Object.keys(hostEnvOverrides).length > 0;
      const effectiveRunEnv = hasEnvOverrides ? { ...effectiveEnv, ...hostEnvOverrides } : effectiveEnv;

      const envKeyOverrides = hasEnvOverrides ? hostEnvOverrides : null;
      const rawManagedUrl = String(rpcRuntime.getManagedUrl(envKeyOverrides) || "").replace(/\/+$/, "");
      const managedIncompatible = Boolean(rawManagedUrl && isServerMarkedIncompatible(rawManagedUrl));
      let activeUrl = getActiveManagedUrl(envKeyOverrides) || (hasEnvOverrides ? "" : await probeServerUrl());
      if (
        !activeUrl &&
        !managedIncompatible &&
        targetBin &&
        targetId &&
        (manageServerOption === true ||
          profile === "rpc" ||
          typeof spawnServer === "function" ||
          (!hasMockTransport && typeof findBinOverride !== "function" && manageServerOption !== false))
      ) {
        try {
          const servedUrl = String(
            await rpcRuntime.ensureServer({
              bin: targetBin,
              cwd: effectiveCwd || effectiveHome,
              env: envKeyOverrides,
            })
          ).replace(/\/+$/, "");
          const apiBase =
            typeof probeServerOverride === "function"
              ? servedUrl
              : await probeSessionApiBase(servedUrl, buildOcAuthHeaders(effectiveRunEnv));
          if (apiBase) {
            managedApiBaseUrls.set(servedUrl, apiBase);
            activeUrl = apiBase;
            if (!hasEnvOverrides) {
              cachedServerUrl = apiBase;
              cachedServerAt = Date.now();
            }
          } else {
            markServerIncompatible(servedUrl);
            if (!hasEnvOverrides) {
              cachedServerUrl = "";
              cachedServerAt = Date.now();
            }
            activeUrl = "";
          }
        } catch {
          activeUrl = "";
        }
      }
      const strictRpc = manageServerOption === true || sseOption === true || profile === "rpc";
      let rpcAttempted = false;
      if (activeUrl && targetId && shouldUseRpcStream({ activeUrl, profile })) {
        rpcAttempted = true;
        try {
          return await rpcRuntime.dispatchPrompt({
            baseUrl: activeUrl,
            sessionId: targetId,
            prompt: message,
            cwd: effectiveCwd,
            model,
            mode: cleanPermMode,
            deliveryMode,
            taskId,
            store,
            bin: targetBin,
            deferFailure: !strictRpc,
          });
        } catch (err) {
          if (strictRpc) {
            throw err;
          }
          if (err?.httpIncompatible) {
            markServerIncompatible(activeUrl);
            if (!hasEnvOverrides && cachedServerUrl === activeUrl) {
              cachedServerUrl = "";
              cachedServerAt = Date.now();
            }
          }
        }
      }
      const ocModelObj =
        model && model.includes("/")
          ? { providerID: model.split("/")[0], modelID: model.split("/").slice(1).join("/") }
          : undefined;
      if (activeUrl && targetId && !rpcAttempted) {
        try {
          const dirQuery = effectiveCwd ? `?directory=${encodeURIComponent(effectiveCwd)}` : "";
          const ocHeaders = {
            "content-type": "application/json",
            accept: "application/json",
            ...buildOcAuthHeaders(effectiveRunEnv),
            ...openCodeDirectoryHeaders(effectiveCwd),
          };
          const res = await runFetch(`${activeUrl}/session/${encodeURIComponent(targetId)}/message${dirQuery}`, {
            method: "POST",
            headers: ocHeaders,
            body: JSON.stringify({
              parts: [{ type: "text", text: message }],
              ...(ocModelObj ? { model: ocModelObj } : {}),
              ...(cleanPermMode === "plan" ? { agent: "plan" } : {}),
            }),
          });
          if (res.ok && !isHtmlResponse(res)) {
            const text = sanitizeSensitiveText(await res.text().catch(() => "")).slice(0, 400);
            if (taskId && store) {
              store.updateTask(taskId, {
                status: "working",
                statusMessage: "Delivered to active OpenCode server session",
                remoteStopSupported: false,
              });
            }
            return {
              delivered: true,
              transport: "opencode_http",
              foregroundVisible: true,
              remoteStopSupported: false,
              output: text || `Delivered to OpenCode session ${targetId}`,
            };
          }
          if (isHtmlResponse(res) || [401, 403, 404, 405].includes(Number(res.status || 0))) {
            markServerIncompatible(activeUrl);
            if (!hasEnvOverrides && cachedServerUrl === activeUrl) {
              cachedServerUrl = "";
              cachedServerAt = Date.now();
            }
          }
        } catch {
          // Fall back to opencode run --session CLI.
        }
      }

      if (!targetBin || !targetId) {
        await winState.refresh();
        if (winState.get().detected) {
          return await pushViaCua({ engine: "opencode", message, cwd: targetCwd, cuaClient });
        }
        if (!targetBin) throw new Error("OpenCode server is offline and opencode CLI is not installed.");
      }
      const guard = await guardMacAppQuarantine({
        engine: "opencode",
        bin: targetBin,
        checkQuarantine,
        winState,
        cuaClient,
        message,
        allowCuaFallback: true,
      });
      if (guard.cuaResult) return guard.cuaResult;
      const args = ["run", "--session", targetId, "--format", "json"];
      if (effectiveCwd && (await supportsRunDirFlag(targetBin, effectiveRunEnv))) args.push("--dir", effectiveCwd);
      if (model) args.push("-m", model);
      if (cleanPermMode === "plan") args.push("--agent", "plan");
      if (cleanPermMode === "auto") args.push("--auto");
      args.push(message);
      const child = runSpawnCli({
        bin: targetBin,
        args,
        cwd: effectiveCwd || cwd,
        ...(hasEnvOverrides ? { env: effectiveRunEnv } : {}),
        taskId,
        store,
        parseLine: parseOpenCodeLine,
      });
      return {
        delivered: true,
        transport: "opencode_cli",
        foregroundVisible: false,
        pid: child.pid || null,
      };
    },
    async inspect(task) {
      if (task?.transport === "opencode_http" && task?.remoteStopSupported) {
        const baseUrl = rpcRuntime.getManagedUrl() || (await probeServerUrl());
        return await rpcRuntime.reconcileTask(task, { baseUrl });
      }
      return await baseInspector(task);
    },
    async cancel(task, reason) {
      if (
        task?.transport === "opencode_http" ||
        rpcRuntime.hasActiveSession(task?.sessionId) ||
        (!task?.pid && task?.sessionId)
      ) {
        const baseUrl = rpcRuntime.getManagedUrl() || (await probeServerUrl());
        if (baseUrl || rpcRuntime.hasActiveSession(task?.sessionId)) {
          return await rpcRuntime.abortTurn({ ...task, baseUrl }, reason);
        }
      }
      return await baseCanceller(task, reason);
    },
    async close() {
      await rpcRuntime.close();
    },
  };
}
