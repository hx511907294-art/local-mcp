// Shared multi-endpoint descriptor, virtual TUN filter, NAT classifier, and TURN config helpers.
// Pure ESM with zero Node-only imports so server, desktop, web, and tests share one SSOT.

export const ENDPOINT_KINDS = Object.freeze([
  "local",
  "lan",
  "ipv6",
  "cf_fixed",
  "cf_temp",
  "ts",
  "frp",
  "custom",
]);

export const NAT_HINTS = Object.freeze(["cone", "symmetric", "multi_ip", "unknown"]);

const DEFAULT_KIND_PRIORITY = Object.freeze({
  local: 100,
  lan: 90,
  ipv6: 80,
  frp: 70,
  ts: 65,
  cf_fixed: 60,
  custom: 50,
  cf_temp: 30,
});

const VIRTUAL_TUN_IFACE_RE =
  /(?:^|\b)(?:utun|tun|tap|clash|mihomo|meta|wintun|sing-box|tailscale|wireguard|wg\d*|docker|vethernet|wsl|hyper-v|vmware|vbox|dummy)/i;

const TURN_URL_RE = /^turns?:\/\/?[^\s/]+(?::\d+)?(?:\?.*)?$/i;
const STUN_URL_RE = /^stuns?:\/\/?[^\s/]+(?::\d+)?(?:\?.*)?$/i;

export function normalizeEndpointIp(raw) {
  const s = String(raw || "")
    .trim()
    .replace(/^\[|\]$/g, "")
    .split("%")[0];
  if (!s) return "";
  const lower = s.toLowerCase();
  if (lower.startsWith("::ffff:")) {
    const v4 = lower.slice(7);
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(v4)) return v4;
  }
  return s;
}

export function isIpv4Address(raw) {
  const ip = normalizeEndpointIp(raw);
  if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(ip)) return false;
  const parts = ip.split(".").map((n) => Number(n));
  return parts.length === 4 && parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 255);
}

export function isLoopbackAddress(raw) {
  const ip = normalizeEndpointIp(raw).toLowerCase();
  if (!ip) return false;
  return ip === "::1" || ip === "localhost" || ip.startsWith("127.");
}

export function isPrivateOrLanIp(raw) {
  const ip = normalizeEndpointIp(raw).toLowerCase();
  if (!ip) return false;
  if (isLoopbackAddress(ip)) return true;
  if (isIpv4Address(ip)) {
    const [a, b] = ip.split(".").map((n) => Number(n));
    if (a === 10) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 169 && b === 254) return true;
    return false;
  }
  return (
    ip.startsWith("fe8") ||
    ip.startsWith("fe9") ||
    ip.startsWith("fea") ||
    ip.startsWith("feb") ||
    ip.startsWith("fc") ||
    ip.startsWith("fd")
  );
}

export function isVirtualTunIpv4(raw) {
  const ip = normalizeEndpointIp(raw);
  if (!isIpv4Address(ip)) return false;
  const [a, b, c, d] = ip.split(".").map((n) => Number(n));
  // RFC 2544 benchmarking range used by Clash/Mihomo/sing-box fake-ip and TUN
  if (a === 198 && (b === 18 || b === 19)) return true;
  // Common point-to-point Android/sing-box TUN address
  if (a === 172 && b === 19 && c === 0 && (d === 1 || d === 2)) return true;
  // Tailscale CGNAT reserved block (100.64.0.0/10) is treated separately as VPN overlay, not LAN
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

export function isVirtualTunInterfaceName(name) {
  return VIRTUAL_TUN_IFACE_RE.test(String(name || ""));
}

export function isGlobalUnicastIpv6(raw) {
  const ip = normalizeEndpointIp(raw).toLowerCase();
  if (!ip || !ip.includes(":") || isIpv4Address(ip)) return false;
  if (ip === "::" || ip === "::1") return false;
  if (
    ip.startsWith("fe8") ||
    ip.startsWith("fe9") ||
    ip.startsWith("fea") ||
    ip.startsWith("feb") ||
    ip.startsWith("ff") ||
    ip.startsWith("fc") ||
    ip.startsWith("fd")
  ) {
    return false;
  }
  const firstWord = parseInt(ip.split(":")[0] || "0", 16);
  return Number.isFinite(firstWord) && (firstWord & 0xe000) === 0x2000;
}

export function normalizeOriginUrl(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  try {
    const u = new URL(/^wss?:\/\//i.test(s) ? s.replace(/^ws/i, "http") : s);
    if (u.protocol !== "http:" && u.protocol !== "https:") return "";
    return u.origin;
  } catch {
    return "";
  }
}

export function originToWsUrl(raw) {
  const origin = normalizeOriginUrl(raw);
  if (!origin) return "";
  try {
    const u = new URL(origin);
    u.protocol = u.protocol === "https:" ? "wss:" : "ws:";
    return u.origin;
  } catch {
    return "";
  }
}

export function normalizeEndpointKind(raw, fallback = "custom") {
  const k = String(raw || "").trim().toLowerCase();
  if (ENDPOINT_KINDS.includes(k)) return k;
  if (k === "cf" || k === "cloudflare" || k === "cloudflare_auth") return "cf_fixed";
  if (k === "cloudflare_temp" || k === "trycloudflare" || k === "temp") return "cf_temp";
  if (k === "tailscale" || k === "tsfunnel" || k === "funnel") return "ts";
  if (k === "custom_frp" || k === "frpc") return "frp";
  if (k === "tunnel") return "custom";
  return ENDPOINT_KINDS.includes(fallback) ? fallback : "custom";
}

export function inferEndpointKindFromUrl(rawUrl, fallback = "custom") {
  const origin = normalizeOriginUrl(rawUrl);
  if (!origin) return normalizeEndpointKind(fallback);
  try {
    const u = new URL(origin);
    const host = u.hostname.toLowerCase();
    if (isLoopbackAddress(host)) return "local";
    if (isGlobalUnicastIpv6(host)) return "ipv6";
    if (isPrivateOrLanIp(host)) return "lan";
    if (host.endsWith(".trycloudflare.com")) return "cf_temp";
    if (host.endsWith(".ts.net")) return "ts";
    if (host.endsWith(".tunnl.gg") || host.endsWith(".lhr.life")) return "custom";
    return normalizeEndpointKind(fallback);
  } catch {
    return normalizeEndpointKind(fallback);
  }
}

export function normalizePublicEndpointItem(item, defaultKind = "custom") {
  if (!item) return null;
  const rawUrl = typeof item === "string" ? item : item.url || item.origin || item.httpUrl || item.wsUrl || "";
  const url = normalizeOriginUrl(rawUrl);
  if (!url) return null;
  const obj = typeof item === "object" && item ? item : {};
  const inferred = inferEndpointKindFromUrl(url, defaultKind);
  const kind = obj.kind ? normalizeEndpointKind(obj.kind, inferred) : inferred;
  if (kind === "local" || kind === "lan") {
    return null;
  }
  const temporary = typeof obj.temporary === "boolean" ? obj.temporary : kind === "cf_temp";
  const rawPriority = Number(obj.priority);
  const priority = Number.isFinite(rawPriority)
    ? Math.max(0, Math.min(1000, Math.round(rawPriority)))
    : DEFAULT_KIND_PRIORITY[kind] ?? 50;
  const rawUpdated = Number(obj.updatedAt);
  const updatedAt = Number.isFinite(rawUpdated) && rawUpdated > 0 ? Math.round(rawUpdated) : 0;
  const label = String(obj.label || "").trim().slice(0, 64);
  const wsUrl = originToWsUrl(obj.wsUrl || url);
  return {
    url,
    wsUrl,
    kind,
    priority,
    temporary,
    updatedAt,
    ...(label ? { label } : {}),
  };
}

export function mergePublicEndpoints(existing = [], incoming = [], { maxItems = 12 } = {}) {
  const byUrl = new Map();
  const ingest = (list, preferNew) => {
    if (!Array.isArray(list)) return;
    for (const raw of list) {
      const item = normalizePublicEndpointItem(raw);
      if (!item) continue;
      const prev = byUrl.get(item.url);
      if (!prev) {
        byUrl.set(item.url, item);
        continue;
      }
      const next = preferNew ? { ...prev, ...item } : { ...item, ...prev };
      // Preserve more specific kind if one side fell back to custom
      if (prev.kind !== "custom" && item.kind === "custom") {
        next.kind = prev.kind;
      }
      if (prev.temporary === false && item.temporary === true && prev.kind === "cf_fixed") {
        next.temporary = false;
      }
      next.updatedAt = Math.max(Number(prev.updatedAt || 0), Number(item.updatedAt || 0));
      next.priority = Math.max(Number(prev.priority || 0), Number(item.priority || 0));
      byUrl.set(item.url, next);
    }
  };
  ingest(existing, false);
  ingest(incoming, true);
  return Array.from(byUrl.values())
    .sort((a, b) => {
      if (a.temporary !== b.temporary) return a.temporary ? 1 : -1;
      if (b.priority !== a.priority) return b.priority - a.priority;
      return (b.updatedAt || 0) - (a.updatedAt || 0);
    })
    .slice(0, Math.max(1, Number(maxItems) || 12));
}

export function normalizeNatHint(raw) {
  const val = String(raw || "").trim().toLowerCase();
  return NAT_HINTS.includes(val) ? val : "unknown";
}

export function classifyNatMapping(mappedList = []) {
  const valid = (Array.isArray(mappedList) ? mappedList : [])
    .map((entry) => ({
      ip: normalizeEndpointIp(entry?.ip || entry?.address || ""),
      port: Number(entry?.port || 0),
    }))
    .filter((entry) => entry.ip && Number.isInteger(entry.port) && entry.port > 0 && entry.port <= 65535);
  if (valid.length === 0) return "unknown";
  const ips = new Set(valid.map((v) => v.ip));
  if (ips.size >= 2) return "multi_ip";
  if (valid.length === 1) return "unknown";
  const ports = new Set(valid.map((v) => v.port));
  return ports.size === 1 ? "cone" : "symmetric";
}

export function normalizePunchHints(raw = null) {
  if (!raw || typeof raw !== "object") {
    return {
      directPort: 0,
      directIpv6Port: 0,
      srflx: [],
      natHint: "unknown",
      lastVerifiedAt: 0,
    };
  }
  const directPort = Number(raw.directPort || 0);
  const directIpv6Port = Number(raw.directIpv6Port || 0);
  const seen = new Set();
  const srflx = [];
  for (const item of Array.isArray(raw.srflx) ? raw.srflx : []) {
    const ip = normalizeEndpointIp(item?.ip || item?.address || "");
    const port = Number(item?.port || 0);
    if (!ip || !Number.isInteger(port) || port <= 0 || port > 65535) continue;
    const key = `${ip}:${port}`;
    if (seen.has(key)) continue;
    seen.add(key);
    srflx.push({
      ip,
      port,
      ...(item?.server ? { server: String(item.server).trim().slice(0, 80) } : {}),
    });
    if (srflx.length >= 6) break;
  }
  const natHint =
    raw.natHint && raw.natHint !== "unknown" ? normalizeNatHint(raw.natHint) : classifyNatMapping(srflx);
  const lastVerifiedAt = Number(raw.lastVerifiedAt || 0);
  return {
    directPort: Number.isInteger(directPort) && directPort > 0 && directPort <= 65535 ? directPort : 0,
    directIpv6Port:
      Number.isInteger(directIpv6Port) && directIpv6Port > 0 && directIpv6Port <= 65535 ? directIpv6Port : 0,
    srflx,
    natHint,
    lastVerifiedAt: Number.isFinite(lastVerifiedAt) && lastVerifiedAt > 0 ? Math.round(lastVerifiedAt) : 0,
  };
}

function normalizeIceUrlList(raw, validatorRe) {
  const parts = Array.isArray(raw)
    ? raw
    : typeof raw === "string"
      ? raw.split(/[\s,;]+/)
      : [];
  const out = [];
  const seen = new Set();
  for (const entry of parts) {
    let clean = String(entry || "").trim();
    if (!clean) continue;
    // Normalize missing double slash like stun:host:3478 or turn:host:3478 (valid RFC 7064/7065 URIs)
    const normalizedCheck = /^(?:stuns?|turns?):/i.test(clean)
      ? clean.replace(/^(stuns?|turns?):([^/])/i, "$1://$2")
      : clean;
    if (!validatorRe.test(normalizedCheck)) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= 8) break;
  }
  return out;
}

export function normalizeTurnConfig(raw = null) {
  if (!raw || typeof raw !== "object") {
    return { urls: [], username: "", credential: "" };
  }
  const urls = normalizeIceUrlList(raw.urls ?? raw.turnUrls ?? "", TURN_URL_RE);
  const username = String(raw.username ?? raw.turnUsername ?? "").trim().slice(0, 256);
  const credential = String(raw.credential ?? raw.turnCredential ?? "").trim().slice(0, 512);
  return { urls, username, credential };
}

export function sanitizeTurnConfigForDisplay(raw = null) {
  const cfg = normalizeTurnConfig(raw);
  return {
    configured: cfg.urls.length > 0,
    urls: cfg.urls.map((u) => {
      // Strip any accidental embedded credentials if user pasted malformed URL
      return u.replace(/\/\/[^/@\s]+@/, "//");
    }),
    hasUsername: Boolean(cfg.username),
    hasCredential: Boolean(cfg.credential),
  };
}

export function buildBrowserIceServers({
  enableStun = true,
  baseStunUrls = ["stun:stun.l.google.com:19302", "stun:stun.cloudflare.com:3478"],
  extraStunUrls = [],
  turnConfig = null,
} = {}) {
  const servers = [];
  if (enableStun !== false) {
    const stunUrls = normalizeIceUrlList(
      [...(Array.isArray(baseStunUrls) ? baseStunUrls : []), ...(Array.isArray(extraStunUrls) ? extraStunUrls : [])],
      STUN_URL_RE
    );
    if (stunUrls.length > 0) {
      servers.push({ urls: stunUrls });
    }
  }
  const turn = normalizeTurnConfig(turnConfig);
  if (turn.urls.length > 0) {
    const entry = { urls: turn.urls };
    if (turn.username) entry.username = turn.username;
    if (turn.credential) entry.credential = turn.credential;
    servers.push(entry);
  }
  return servers;
}
