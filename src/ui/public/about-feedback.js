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
