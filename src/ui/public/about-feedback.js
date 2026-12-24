export const DEFAULT_ISSUE_BASE_URL = "https://github.com/ssesweb/local-mcp/issues/new";

const PLACEHOLDER_HOST_RE = /(?:^|\.)(?:example\.com|example\.org|example\.net|placeholder\.local|invalid|test)$/i;

export function sanitizeDiagnosticText(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return '';
  if (/timeout|timed out|超时/i.test(text)) return 'timeout';
  if (/unauthorized|authentication|认证失败|未授权/i.test(text)) return 'authentication error';
  if (/permission denied|forbidden|权限不足/i.test(text)) return 'permission error';
  if (/network|connection|连接失败|网络/i.test(text)) return 'connection error';
  return 'error';
}

export function normalizeDiagnosticPlatform(raw) {
  const value = String(raw || "").trim().toLowerCase();
  if (value === "desktop" || value === "electron") return "desktop";
  if (value === "android" || value === "mobile") return "android";
  return "web";
}

export function normalizeDiagnosticChannel(raw) {
  const value = String(raw || "").trim().toLowerCase();
  if (value === "preview" || value === "beta" || value === "canary" || value === "alpha" || value === "rc") {
    return "preview";
  }
  if (value === "stable") return "stable";
  return "unknown";
}

export function normalizeDiagnosticTransport(raw) {
  const value = String(raw || "").trim().toLowerCase();
  if (!value) return "unknown";
  if (["p2p", "udp", "webrtc", "p2p_udp"].includes(value)) return "p2p";
  if (value === "relay") return "relay";
  if (value === "local") return "local";
  if (value === "lan") return "lan";
  return "unknown";
}

export function formatDiagnosticLatency(latencyMs) {
  if (typeof latencyMs === "number" && Number.isFinite(latencyMs) && latencyMs >= 0) {
    return `${Math.round(latencyMs)}ms`;
  }
  const text = String(latencyMs ?? "").trim();
  const match = text.match(/^(\d+(?:\.\d+)?)\s*ms$/i);
  if (match) return `${Math.round(Number(match[1]))}ms`;
  return "--";
}

const SAFE_ENDPOINT_KINDS = new Set([
  "local",
  "lan",
  "ipv6",
  "cf_fixed",
  "cf_temp",
  "ts",
  "frp",
  "custom",
  "unknown",
]);
const SAFE_NAT_HINTS = new Set(["cone", "symmetric", "multi_ip", "unknown"]);
const SAFE_P2P_STATES = new Set(["idle", "connecting", "open", "failed", "closed"]);
const SAFE_FAIL_REASONS = new Set([
  "ping_timeout",
  "ping_send_failed",
  "ice_failed",
  "ice_disconnected",
  "ice_closed",
  "dc_closed",
  "dc_error",
  "conn_failed",
  "conn_closed",
  "handshake_timeout",
  "verify_ping_timeout",
  "p2p_timeout",
  "p2p_loss_timeout",
  "server_downgraded",
  "server_signal_error",
  "offer_failed",
  "answer_failed",
  "signal_send_failed",
  "send_failed",
  "browser_offline",
  "network_lost",
  "transport_changed",
  "route_pref_relay_only",
  "manual_reconnect",
  "closed",
]);

function normalizeDiagnosticNetProfile(raw) {
  const s = String(raw || "").trim().toLowerCase();
  if (!s) return "";
  const parts = s.split("+").filter(Boolean);
  const base = parts[0];
  if (!["wifi", "cellular", "ethernet", "unknown"].includes(base)) return "";
  const flags = [];
  if (parts.includes("vpn")) flags.push("vpn");
  if (parts.includes("v6")) flags.push("v6");
  return [base, ...flags].join("+");
}

function normalizeDiagnosticFailReason(raw) {
  const s = String(raw || "").trim().toLowerCase();
  if (!s) return "";
  if (SAFE_FAIL_REASONS.has(s)) return s;
  return "other";
}

export function buildSanitizedDiagnostics({
  version = "",
  platform = "web",
  channel = "",
  transport = "",
  latencyMs = null,
  lang = "en",
  errors = [],
  endpointKind = "",
  netProfile = "",
  natHint = "",
  p2pState = "",
  lastFailReason = "",
  candidateCount = null,
} = {}) {
  const versionValue = String(version || '').trim().replace(/^v/i, '');
  const cleanVer = /^\d+\.\d+\.\d+(?:-(?:alpha|beta|rc)\.\d+)?$/.test(versionValue) ? versionValue : '';
  const cleanPlatform = normalizeDiagnosticPlatform(platform);
  const cleanChannel = normalizeDiagnosticChannel(channel);
  const cleanTransport = normalizeDiagnosticTransport(transport);
  const cleanLatency = formatDiagnosticLatency(latencyMs);
  const langValue = String(lang || '').trim();
  const cleanLang = ['zh', 'zh-Hant', 'en', 'ja', 'es', 'ko', 'fr', 'de', 'pt'].includes(langValue) ? langValue : 'en';

  const errorItems = Array.isArray(errors) ? errors : errors ? [errors] : [];
  const cleanErrors = errorItems
    .map((item) => sanitizeDiagnosticText(item, { maxLength: 140 }))
    .filter(Boolean)
    .slice(0, 2);

  const lines = [
    "LocalMCP Diagnostics",
    `- Version: ${cleanVer ? `v${cleanVer}` : "unknown"}`,
    `- Platform: ${cleanPlatform}`,
    `- Channel: ${cleanChannel}`,
    `- Transport: ${cleanTransport}`,
    `- Latency: ${cleanLatency}`,
    `- Lang: ${cleanLang}`,
    cleanErrors.length > 0 ? `- Errors: ${cleanErrors.join(" | ")}` : "- Errors: none",
  ];
  const cleanKind = String(endpointKind || "").trim().toLowerCase();
  if (SAFE_ENDPOINT_KINDS.has(cleanKind)) lines.push(`- Endpoint: ${cleanKind}`);
  const cleanProfile = normalizeDiagnosticNetProfile(netProfile);
  if (cleanProfile) lines.push(`- NetProfile: ${cleanProfile}`);
  const cleanNat = String(natHint || "").trim().toLowerCase();
  if (SAFE_NAT_HINTS.has(cleanNat)) lines.push(`- NAT: ${cleanNat}`);
  const cleanP2pState = String(p2pState || "").trim().toLowerCase();
  if (SAFE_P2P_STATES.has(cleanP2pState)) lines.push(`- P2PState: ${cleanP2pState}`);
  const cleanFail = normalizeDiagnosticFailReason(lastFailReason);
  if (cleanFail) lines.push(`- LastFail: ${cleanFail}`);
  if (typeof candidateCount === "number" && Number.isFinite(candidateCount) && candidateCount >= 0) {
    lines.push(`- Candidates: ${Math.floor(candidateCount)}`);
  }
  return lines.join("\n");
}

export function buildReportIssueUrl(diagnosticsText, baseUrl = DEFAULT_ISSUE_BASE_URL) {
  const safeBase =
    typeof baseUrl === "string" && /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/issues\/new\/?$/i.test(baseUrl.trim())
      ? baseUrl.trim()
      : DEFAULT_ISSUE_BASE_URL;
  const body = String(diagnosticsText || "").trim();
  const params = new URLSearchParams();
  if (body) params.set("body", body);
  const qs = params.toString();
  return qs ? `${safeBase}?${qs}` : safeBase;
}

export function resolveCommunityLink(rawUrl) {
  const candidate = String(rawUrl ?? "").trim();
  if (!candidate || candidate === "#") return "";
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "https:") return "";
    if (!parsed.hostname || PLACEHOLDER_HOST_RE.test(parsed.hostname)) return "";
    return parsed.toString();
  } catch {
    return "";
  }
}

const SECRET_QUERY_PARAMS_RE =
  /([?&#](?:secret[-_]?key|k|token|access[-_]?token|refresh[-_]?token|id[-_]?token|peer[-_]?token|outbound[-_]?token|bridge[-_]?token|cf[-_]?token|api[-_]?key|key|code|auth|password|passwd|pin|sig|signature)=)[^&#\s"'`)>\]]+/gi;

const SECRET_KV_KEYS =
  "secret(?:[-_]?key)?|peer[-_]?token|outbound[-_]?token|bridge[-_]?token|cf[-_]?token|frp[-_]?auth[-_]?token|tailscale[-_]?auth[-_]?key|access[-_]?token|refresh[-_]?token|id[-_]?token|token|api[-_]?key|password|passwd|pin|lmcp_sid|session[-_]?secret";

const SECRET_KV_JSON_RE = new RegExp(
  `("(?:${SECRET_KV_KEYS})"\\s*:\\s*")([^"\\\\]*(?:\\\\.[^"\\\\]*)*)(")`,
  "gi"
);
const SECRET_KV_QUOTED_RE = new RegExp(
  `(\\b(?:${SECRET_KV_KEYS})\\s*[:=]\\s*["'])([^"'\\r\\n]+)(["'])`,
  "gi"
);
const SECRET_KV_UNQUOTED_RE = new RegExp(
  `(\\b(?:${SECRET_KV_KEYS})\\s*[:=]\\s*)([^\\s,;'"\`\\]})]+)`,
  "gi"
);
const SECRET_COOKIE_HEADER_RE = /(\b(?:set-cookie|cookie)\s*[:=]\s*)([^\r\n]+)/gi;
const SECRET_LMCP_SID_RE = /(\blmcp_sid=)[^\s;,"'`]+/gi;
const SECRET_AUTH_HEADER_RE = /(\bauthorization\s*:\s*(?:bearer|basic)\s+)([^\s,;'"`]+)/gi;
const SECRET_BEARER_BASIC_RE = /(\b(?:bearer|basic)\s+)([A-Za-z0-9._~+/=-]{8,})/gi;
const SECRET_KNOWN_TOKENS_RE =
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{10,}\b|\bgithub_pat_[A-Za-z0-9_]{10,}\b|\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{10,}\b|\btskey-(?:auth|api|client|ephemeral)?-?[A-Za-z0-9_-]{8,}\b|\blmcp_ui_v\d+\.[A-Za-z0-9._-]{10,}\b|\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{6,}\b/g;
const SECRET_AUTH_CONTEXT_BLOB_RE =
  /(\b(?:auth|authorization|bearer|basic|token|secret|apikey|api_key|credential|cookie|session|jwt|key)\b[^\r\n]{0,32}?\b)([A-Za-z0-9+/_=-]{32,})/gi;
const SECRET_URL_CREDS_RE = /(https?|wss?|socks5h?|socks4a?|socks):\/\/[^/\s@:]+:[^/\s@]+@/gi;

export function scrubSecretsFromText(raw, { maxLength = 600 } = {}) {
  let text = String(raw ?? "");
  if (!text) return "";

  text = text.replace(SECRET_URL_CREDS_RE, "$1://[REDACTED]@");
  text = text.replace(SECRET_AUTH_HEADER_RE, "$1[REDACTED]");
  text = text.replace(SECRET_BEARER_BASIC_RE, "$1[REDACTED]");
  text = text.replace(SECRET_QUERY_PARAMS_RE, "$1[REDACTED]");
  text = text.replace(SECRET_COOKIE_HEADER_RE, "$1[REDACTED]");
  text = text.replace(SECRET_LMCP_SID_RE, "$1[REDACTED]");
  text = text.replace(SECRET_KV_JSON_RE, "$1[REDACTED]$3");
  text = text.replace(SECRET_KV_QUOTED_RE, "$1[REDACTED]$3");
  text = text.replace(SECRET_KV_UNQUOTED_RE, (full, prefix, value) => {
    const cleanVal = String(value || "").trim().toLowerCase();
    if (
      cleanVal === "[redacted]" ||
      cleanVal === "true" ||
      cleanVal === "false" ||
      cleanVal === "null" ||
      cleanVal === "none" ||
      cleanVal === "unset"
    ) {
      return full;
    }
    return `${prefix}[REDACTED]`;
  });
  text = text.replace(SECRET_KNOWN_TOKENS_RE, "[REDACTED]");
  text = text.replace(SECRET_AUTH_CONTEXT_BLOB_RE, "$1[REDACTED]");

  const limit = Number.isFinite(maxLength) && maxLength > 0 ? Math.floor(maxLength) : 600;
  if (text.length > limit) {
    text = `${text.slice(0, Math.max(0, limit - 3))}...`;
  }
  return text.trim();
}

function stripUrlQueryAndCreds(raw) {
  const input = String(raw ?? "").trim();
  if (!input) return "";
  try {
    const parsed = new URL(input);
    if (!parsed.protocol || !parsed.hostname) return scrubSecretsFromText(input, { maxLength: 180 });
    const hostPort = parsed.port ? `${parsed.hostname}:${parsed.port}` : parsed.hostname;
    const cleanPath = parsed.pathname && parsed.pathname !== "/" ? parsed.pathname : "";
    return `${parsed.protocol}//${hostPort}${cleanPath}`;
  } catch {
    return scrubSecretsFromText(input.split(/[?#]/)[0], { maxLength: 180 });
  }
}

function stripProxyCredentials(raw) {
  const input = String(raw ?? "").trim();
  if (!input) return "";
  try {
    const normalized = /^[a-z][a-z0-9+.-]*:\/\//i.test(input) ? input : `http://${input}`;
    const parsed = new URL(normalized);
    if (!parsed.hostname) return "";
    const hostPort = parsed.port ? `${parsed.hostname}:${parsed.port}` : parsed.hostname;
    return `${parsed.protocol}//${hostPort}`;
  } catch {
    const hostOnly = input.replace(/^[^@]+@/, "").split(/[?#]/)[0];
    return scrubSecretsFromText(hostOnly, { maxLength: 120 });
  }
}

function formatBytesCompact(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return "";
  if (n >= 1024 * 1024 * 1024) return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${Math.round(n)} B`;
}

function sanitizeDiagField(raw, maxLength = 180) {
  const text = scrubSecretsFromText(String(raw ?? "").replace(/[\r\n]+/g, " "), { maxLength });
  return text;
}

function pushBullet(list, label, value) {
  if (value === null || value === undefined) return;
  if (typeof value === "boolean") {
    list.push(`- ${label}: ${value ? "true" : "false"}`);
    return;
  }
  const str = String(value).trim();
  if (!str) return;
  list.push(`- ${label}: ${str}`);
}

export function buildComprehensiveDiagnostics(data = {}) {
  const generatedAt = String(data.generatedAt || new Date().toISOString()).trim();
  const app = data.app && typeof data.app === "object" ? data.app : {};
  const runtime = data.runtime && typeof data.runtime === "object" ? data.runtime : {};
  const system = data.system && typeof data.system === "object" ? data.system : {};
  const network = data.network && typeof data.network === "object" ? data.network : {};
  const tunnels = data.tunnels && typeof data.tunnels === "object" ? data.tunnels : {};
  const permissions = data.permissions && typeof data.permissions === "object" ? data.permissions : {};
  const androidPerms = data.androidPermissions && typeof data.androidPermissions === "object" ? data.androidPermissions : {};
  const peers = Array.isArray(data.peers) ? data.peers : [];
  const engines = Array.isArray(data.engines) ? data.engines : [];
  const logs = data.logs && typeof data.logs === "object" ? data.logs : {};

  const sections = [
    [
      "# LocalMCP Diagnostics (AI Troubleshooting Bundle)",
      `- Generated At: ${sanitizeDiagField(generatedAt, 64)}`,
      "- Privacy: Secrets, API keys, tokens, cookies, and auth query strings are redacted; technical network/OS/error details are preserved.",
    ],
  ];

  // App & Runtime
  const appLines = [];
  const ver = sanitizeDiagField(app.version || data.version || "", 64);
  const rootVer = sanitizeDiagField(app.rootVersion || app.baseVersion || "", 64);
  if (ver) pushBullet(appLines, "Version", ver.startsWith("v") ? ver : `v${ver}`);
  if (rootVer && rootVer !== ver) pushBullet(appLines, "Base/Root Version", rootVer.startsWith("v") ? rootVer : `v${rootVer}`);
  if (app.appVersionCode) pushBullet(appLines, "Version Code", String(app.appVersionCode));
  if (app.packageName) pushBullet(appLines, "Package", sanitizeDiagField(app.packageName, 120));
  if (app.buildCommit || app.commit) pushBullet(appLines, "Commit", sanitizeDiagField(app.buildCommit || app.commit, 64));
  pushBullet(appLines, "Channel", sanitizeDiagField(app.channel || data.channel || "", 40));
  pushBullet(appLines, "Platform", sanitizeDiagField(app.platform || data.platform || "", 40));
  pushBullet(appLines, "Role", sanitizeDiagField(app.role || "", 40));
  pushBullet(appLines, "Device ID", sanitizeDiagField(app.deviceId || "", 80));
  pushBullet(appLines, "Server Name", sanitizeDiagField(app.serverName || "", 80));
  pushBullet(appLines, "Locale", sanitizeDiagField(app.locale || data.lang || "", 32));
  if (app.port) pushBullet(appLines, "Local Port", String(app.port));
  pushBullet(appLines, "Node", sanitizeDiagField(runtime.node || "", 40));
  pushBullet(appLines, "Electron", sanitizeDiagField(runtime.electron || "", 40));
  pushBullet(appLines, "Chrome", sanitizeDiagField(runtime.chrome || "", 40));
  pushBullet(appLines, "V8", sanitizeDiagField(runtime.v8 || "", 40));
  pushBullet(appLines, "WebView", sanitizeDiagField(runtime.webview || runtime.webViewVersion || "", 80));
  if (typeof runtime.uptimeSec === "number" && Number.isFinite(runtime.uptimeSec)) {
    pushBullet(appLines, "Process Uptime", `${Math.round(runtime.uptimeSec)}s`);
  }
  const mem = runtime.memory && typeof runtime.memory === "object" ? runtime.memory : null;
  if (mem) {
    const parts = [];
    if (Number.isFinite(Number(mem.rssBytes))) parts.push(`rss=${formatBytesCompact(mem.rssBytes)}`);
    if (Number.isFinite(Number(mem.heapUsedBytes))) parts.push(`heapUsed=${formatBytesCompact(mem.heapUsedBytes)}`);
    if (Number.isFinite(Number(mem.heapTotalBytes))) parts.push(`heapTotal=${formatBytesCompact(mem.heapTotalBytes)}`);
    if (parts.length > 0) pushBullet(appLines, "Process Memory", parts.join(", "));
  }
  pushBullet(appLines, "User Agent", sanitizeDiagField(runtime.userAgent || "", 260));
  if (appLines.length > 0) sections.push(["## App & Runtime", ...appLines]);

  // System & Kernel
  const sysLines = [];
  pushBullet(sysLines, "OS Type", sanitizeDiagField(system.osType || "", 60));
  pushBullet(sysLines, "OS Platform", sanitizeDiagField(system.osPlatform || "", 60));
  pushBullet(sysLines, "OS Release", sanitizeDiagField(system.osRelease || system.androidRelease || "", 80));
  pushBullet(sysLines, "Kernel Version", sanitizeDiagField(system.kernelVersion || "", 220));
  pushBullet(sysLines, "Arch", sanitizeDiagField(system.arch || "", 40));
  if (Array.isArray(system.supportedAbis) && system.supportedAbis.length > 0) {
    pushBullet(sysLines, "CPU ABIs", system.supportedAbis.map((a) => sanitizeDiagField(a, 32)).filter(Boolean).join(", "));
  }
  const deviceParts = [system.manufacturer, system.brand, system.model, system.device]
    .map((p) => sanitizeDiagField(p || "", 60))
    .filter(Boolean);
  if (deviceParts.length > 0) {
    const uniqueParts = [...new Set(deviceParts)];
    pushBullet(sysLines, "Device", uniqueParts.join(" / "));
  }
  if (system.sdkInt) pushBullet(sysLines, "Android SDK", String(system.sdkInt));
  if (system.securityPatch) pushBullet(sysLines, "Security Patch", sanitizeDiagField(system.securityPatch, 40));
  pushBullet(sysLines, "Hostname", sanitizeDiagField(system.hostname || "", 120));
  if (Number.isFinite(Number(system.totalMemBytes)) && Number(system.totalMemBytes) > 0) {
    const memText = Number.isFinite(Number(system.freeMemBytes))
      ? `${formatBytesCompact(system.freeMemBytes)} free / ${formatBytesCompact(system.totalMemBytes)} total`
      : formatBytesCompact(system.totalMemBytes);
    pushBullet(sysLines, "System Memory", memText);
  }
  if (typeof system.uptimeSec === "number" && Number.isFinite(system.uptimeSec)) {
    pushBullet(sysLines, "System Uptime", `${Math.round(system.uptimeSec)}s`);
  }
  pushBullet(sysLines, "Screen", sanitizeDiagField(system.screen || "", 60));
  pushBullet(sysLines, "Viewport", sanitizeDiagField(system.viewport || "", 60));
  if (sysLines.length > 0) sections.push(["## System & Kernel", ...sysLines]);

  // Network & IPs
  const netLines = [];
  pushBullet(netLines, "Route/Transport", sanitizeDiagField(network.transport || network.route || "", 60));
  if (network.latencyMs !== null && network.latencyMs !== undefined && network.latencyMs !== "") {
    pushBullet(netLines, "Latency", formatDiagnosticLatency(network.latencyMs));
  }
  pushBullet(netLines, "Endpoint Kind", sanitizeDiagField(network.endpointKind || "", 40));
  pushBullet(netLines, "Net Profile", sanitizeDiagField(network.netProfile || "", 60));
  pushBullet(netLines, "NAT Hint", sanitizeDiagField(network.natHint || "", 40));
  pushBullet(netLines, "P2P State", sanitizeDiagField(network.p2pState || "", 40));
  if (typeof network.candidateCount === "number" && Number.isFinite(network.candidateCount)) {
    pushBullet(netLines, "Candidates", String(Math.floor(network.candidateCount)));
  }
  pushBullet(netLines, "Last Fail Reason", sanitizeDiagField(network.lastFailReason || "", 160));
  if (network.connectionInfo && typeof network.connectionInfo === "object") {
    const ci = network.connectionInfo;
    const ciParts = [];
    if (ci.effectiveType) ciParts.push(`effectiveType=${sanitizeDiagField(ci.effectiveType, 20)}`);
    if (typeof ci.rtt === "number" && Number.isFinite(ci.rtt)) ciParts.push(`rtt=${Math.round(ci.rtt)}ms`);
    if (typeof ci.downlink === "number" && Number.isFinite(ci.downlink)) ciParts.push(`downlink=${ci.downlink}Mbps`);
    if (ci.saveData) ciParts.push("saveData=true");
    if (ciParts.length > 0) pushBullet(netLines, "Browser Network", ciParts.join(", "));
  }
  if (network.publicOrigin || network.publicEndpoint) {
    pushBullet(netLines, "Public Endpoint", stripUrlQueryAndCreds(network.publicOrigin || network.publicEndpoint));
  }
  if (network.systemProxy) {
    const cleanProxy = stripProxyCredentials(network.systemProxy);
    if (cleanProxy) pushBullet(netLines, "System Proxy", cleanProxy);
  }
  if (typeof network.tunDetected === "boolean") {
    const tunDetail = network.tunDetected
      ? `true${network.tunAdapter ? ` (${sanitizeDiagField(network.tunAdapter, 60)}${network.tunFakeIp ? ", fake-ip" : ""})` : ""}`
      : "false";
    pushBullet(netLines, "TUN/VPN Adapter", tunDetail);
  }
  if (Array.isArray(network.lanAddresses) && network.lanAddresses.length > 0) {
    pushBullet(netLines, "LAN IPv4", network.lanAddresses.map((a) => sanitizeDiagField(a, 64)).filter(Boolean).join(", "));
  }
  if (Array.isArray(network.ipv6Addresses) && network.ipv6Addresses.length > 0) {
    pushBullet(netLines, "IPv6", network.ipv6Addresses.map((a) => sanitizeDiagField(a, 80)).filter(Boolean).join(", "));
  }
  if (network.activeNetwork && typeof network.activeNetwork === "object") {
    const an = network.activeNetwork;
    const parts = [];
    if (Array.isArray(an.transports) && an.transports.length > 0) {
      parts.push(`transports=${an.transports.map((t) => sanitizeDiagField(t, 24)).filter(Boolean).join(",")}`);
    }
    if (typeof an.hasVpn === "boolean") parts.push(`vpn=${an.hasVpn}`);
    if (typeof an.validated === "boolean") parts.push(`validated=${an.validated}`);
    if (typeof an.hasInternet === "boolean") parts.push(`internet=${an.hasInternet}`);
    if (Array.isArray(an.dnsServers) && an.dnsServers.length > 0) {
      parts.push(`dns=${an.dnsServers.map((d) => sanitizeDiagField(d, 64)).filter(Boolean).join(",")}`);
    }
    if (an.httpProxy) {
      const cleanHttpProxy = stripProxyCredentials(an.httpProxy);
      if (cleanHttpProxy) parts.push(`httpProxy=${cleanHttpProxy}`);
    }
    if (parts.length > 0) pushBullet(netLines, "Active Network (OS)", parts.join("; "));
  }
  const webrtc = network.webrtc && typeof network.webrtc === "object" ? network.webrtc : null;
  if (webrtc) {
    const wParts = [];
    if (typeof webrtc.activeCount === "number") wParts.push(`active=${webrtc.activeCount}`);
    if (webrtc.natHint) wParts.push(`nat=${sanitizeDiagField(webrtc.natHint, 32)}`);
    if (Array.isArray(webrtc.srflx) && webrtc.srflx.length > 0) wParts.push(`srflx=${webrtc.srflx.length}`);
    if (typeof webrtc.iceCandidates === "number") wParts.push(`ice=${webrtc.iceCandidates}`);
    if (wParts.length > 0) pushBullet(netLines, "WebRTC", wParts.join(", "));
  }
  if (Array.isArray(network.interfaces) && network.interfaces.length > 0) {
    netLines.push("- Network Interfaces:");
    for (const iface of network.interfaces.slice(0, 40)) {
      if (!iface || typeof iface !== "object") continue;
      const name = sanitizeDiagField(iface.name || "?", 60);
      if (Array.isArray(iface.addresses)) {
        const flags = [];
        if (typeof iface.isUp === "boolean") flags.push(iface.isUp ? "up" : "down");
        if (iface.isLoopback) flags.push("loopback");
        const addrs = iface.addresses
          .map((a) => {
            if (typeof a === "string") return sanitizeDiagField(a, 80);
            if (!a || typeof a !== "object") return "";
            return [a.family, a.address, a.cidr ? `(${a.cidr})` : ""].filter(Boolean).join(" ");
          })
          .filter(Boolean)
          .join(", ");
        netLines.push(`  - ${name}${flags.length ? ` [${flags.join(",")}]` : ""}: ${addrs || "(no address)"}`);
      } else {
        const meta = [];
        if (iface.family) meta.push(sanitizeDiagField(iface.family, 16));
        if (iface.cidr) meta.push(sanitizeDiagField(iface.cidr, 80));
        if (iface.internal) meta.push("internal");
        netLines.push(`  - ${name}: ${sanitizeDiagField(iface.address || "", 80)}${meta.length ? ` (${meta.join(", ")})` : ""}`);
      }
    }
  }
  if (netLines.length > 0) sections.push(["## Network & IPs", ...netLines]);

  // Tunnels & Remote Access
  const tunLines = [];
  pushBullet(tunLines, "Mode", sanitizeDiagField(tunnels.mode || tunnels.connectionMode || "", 60));
  pushBullet(tunLines, "Provider", sanitizeDiagField(tunnels.provider || tunnels.activeProvider || "", 60));
  pushBullet(tunLines, "State", sanitizeDiagField(tunnels.state || tunnels.tunnelState || "", 60));
  if (typeof tunnels.quickTunnel === "boolean") pushBullet(tunLines, "Quick Tunnel", tunnels.quickTunnel);
  if (typeof tunnels.certReady === "boolean") pushBullet(tunLines, "certReady", tunnels.certReady);
  if (typeof tunnels.cfAuthorized === "boolean") pushBullet(tunLines, "cfAuthorized", tunnels.cfAuthorized);
  pushBullet(tunLines, "cfHostname", sanitizeDiagField(tunnels.cfHostname || "", 120));
  pushBullet(tunLines, "cfZoneName", sanitizeDiagField(tunnels.cfZoneName || "", 120));
  if (typeof tunnels.cfTokenSet === "boolean") pushBullet(tunLines, "cfTokenSet", tunnels.cfTokenSet);
  if (typeof tunnels.tsOnline === "boolean") pushBullet(tunLines, "Tailscale Online", tunnels.tsOnline);
  if (typeof tunnels.funnelReady === "boolean") pushBullet(tunLines, "Tailscale Funnel Ready", tunnels.funnelReady);
  pushBullet(tunLines, "Tailscale FQDN", sanitizeDiagField(tunnels.tailscaleFqdn || "", 160));
  pushBullet(tunLines, "Tailscale Status", sanitizeDiagField(tunnels.tailscaleStatus || "", 120));
  if (typeof tunnels.frpConfigured === "boolean") pushBullet(tunLines, "FRP Configured", tunnels.frpConfigured);
  if (tunnels.publicUrl) pushBullet(tunLines, "Public URL", stripUrlQueryAndCreds(tunnels.publicUrl));
  if (tunnels.lanUrl) pushBullet(tunLines, "LAN URL", stripUrlQueryAndCreds(tunnels.lanUrl));
  if (tunnels.mcpUrl) pushBullet(tunLines, "MCP URL", stripUrlQueryAndCreds(tunnels.mcpUrl));
  if (tunnels.authUrl) pushBullet(tunLines, "Auth URL", stripUrlQueryAndCreds(tunnels.authUrl));
  if (tunLines.length > 0) sections.push(["## Tunnels & Remote Access", ...tunLines]);

  // Permissions & Capabilities
  const permLines = [];
  const hostEntries = Object.entries(permissions).filter(([k, v]) => k && v !== undefined && v !== null && !/secret|token|key|password|pin$/i.test(k));
  if (hostEntries.length > 0) {
    const formatted = hostEntries
      .map(([k, v]) => `${sanitizeDiagField(k, 48)}=${typeof v === "boolean" ? (v ? "true" : "false") : sanitizeDiagField(String(v), 48)}`)
      .join(", ");
    pushBullet(permLines, "Host", formatted);
  }
  const andEntries = Object.entries(androidPerms).filter(([k, v]) => k && v !== undefined && v !== null && !/secret|token|key|password|pin$/i.test(k));
  if (andEntries.length > 0) {
    const formatted = andEntries
      .map(([k, v]) => `${sanitizeDiagField(k, 48)}=${typeof v === "boolean" ? (v ? "true" : "false") : sanitizeDiagField(String(v), 48)}`)
      .join(", ");
    pushBullet(permLines, "Android", formatted);
  }
  if (permLines.length > 0) sections.push(["## Permissions & Capabilities", ...permLines]);

  // Connected Devices / Peers
  if (peers.length > 0) {
    const peerLines = [];
    for (const p of peers.slice(0, 30)) {
      if (!p || typeof p !== "object") continue;
      const id = sanitizeDiagField(p.deviceId || "unknown", 64);
      const alias = sanitizeDiagField(p.alias || p.name || "", 64);
      const parts = [];
      if (alias && alias !== id) parts.push(`alias=${alias}`);
      if (p.role) parts.push(`role=${sanitizeDiagField(p.role, 32)}`);
      if (p.platform) parts.push(`platform=${sanitizeDiagField(p.platform, 32)}`);
      if (typeof p.online === "boolean") parts.push(`online=${p.online}`);
      if (typeof p.rttMs === "number" && Number.isFinite(p.rttMs)) parts.push(`rtt=${Math.round(p.rttMs)}ms`);
      if (p.transportMode) parts.push(`transport=${sanitizeDiagField(p.transportMode, 32)}`);
      if (p.permission) parts.push(`perm=${sanitizeDiagField(p.permission, 32)}`);
      if (p.endpointCounts && typeof p.endpointCounts === "object") {
        const ec = p.endpointCounts;
        const ecStr = Object.entries(ec)
          .filter(([, count]) => Number(count) > 0)
          .map(([ek, count]) => `${ek}:${Math.floor(Number(count))}`)
          .join("/");
        if (ecStr) parts.push(`endpoints=${ecStr}`);
      }
      peerLines.push(`- ${id}${parts.length ? ` (${parts.join(", ")})` : ""}`);
    }
    if (peerLines.length > 0) sections.push(["## Connected Devices / Peers", ...peerLines]);
  }

  // Engines / Providers
  if (engines.length > 0) {
    const engLines = [];
    for (const e of engines.slice(0, 40)) {
      if (!e || typeof e !== "object") continue;
      const id = sanitizeDiagField(e.engine || e.id || "unknown", 48);
      const parts = [];
      if (typeof e.installed === "boolean") parts.push(`installed=${e.installed}`);
      if (typeof e.available === "boolean") parts.push(`available=${e.available}`);
      if (e.transport) parts.push(`transport=${sanitizeDiagField(e.transport, 32)}`);
      if (typeof e.running === "boolean") parts.push(`running=${e.running}`);
      if (e.version) parts.push(`version=${sanitizeDiagField(e.version, 48)}`);
      if (typeof e.modelCount === "number" && Number.isFinite(e.modelCount)) parts.push(`models=${Math.floor(e.modelCount)}`);
      if (e.issue) parts.push(`issue=${sanitizeDiagField(e.issue, 64)}`);
      engLines.push(`- ${id}${parts.length ? ` (${parts.join(", ")})` : ""}`);
    }
    if (engLines.length > 0) sections.push(["## Engines / Providers", ...engLines]);
  }

  // Recent Errors & Logs
  const errLines = [];
  if (logs.lastError) pushBullet(errLines, "lastError", scrubSecretsFromText(logs.lastError, { maxLength: 500 }));
  if (logs.connectError) pushBullet(errLines, "connectError", scrubSecretsFromText(logs.connectError, { maxLength: 500 }));
  if (logs.standaloneNodeLastError) {
    pushBullet(errLines, "standaloneNode.lastError", scrubSecretsFromText(logs.standaloneNodeLastError, { maxLength: 500 }));
  }
  const stderrTail = Array.isArray(logs.stderrTail)
    ? logs.stderrTail
    : typeof logs.stderrTail === "string" && logs.stderrTail.trim()
      ? logs.stderrTail.split(/\r?\n/)
      : [];
  const cleanStderr = stderrTail
    .map((l) => scrubSecretsFromText(l, { maxLength: 360 }))
    .filter(Boolean)
    .slice(-20);
  if (cleanStderr.length > 0) {
    errLines.push("- stderrTail:", "```text", ...cleanStderr, "```");
  }
  const androidEvents = Array.isArray(logs.androidEvents) ? logs.androidEvents.slice(-20) : [];
  if (androidEvents.length > 0) {
    errLines.push("- Android Diagnostics Events:");
    for (const ev of androidEvents) {
      if (typeof ev === "string") {
        errLines.push(`  - ${scrubSecretsFromText(ev, { maxLength: 200 })}`);
      } else if (ev && typeof ev === "object") {
        const tsText = ev.ts ? new Date(Number(ev.ts)).toISOString() : "";
        const name = sanitizeDiagField(ev.event || "UNKNOWN", 64);
        errLines.push(`  - ${tsText ? `[${tsText}] ` : ""}${name}`);
      }
    }
  }
  const desktopErrors = Array.isArray(logs.desktopErrors)
    ? logs.desktopErrors
        .map((l) => scrubSecretsFromText(l, { maxLength: 360 }))
        .filter(Boolean)
        .slice(-20)
    : [];
  if (desktopErrors.length > 0) {
    errLines.push("- Desktop Recent Errors:", "```text", ...desktopErrors, "```");
  }
  if (errLines.length > 0) sections.push(["## Recent Errors & Logs", ...errLines]);

  return sections.map((lines) => lines.join("\n")).join("\n\n");
}
