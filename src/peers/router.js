import { createHmac } from "node:crypto";
import { isIP } from "node:net";
import { isTrustedMobileOrigin } from "../core/auth.js";
import { readJsonBody } from "../core/protocol.js";
import { normalizeHttpOrigin } from "../core/remote-links.js";
import { safeEqualStr } from "../core/safe-equal.js";
import { generatePeerToken, wsUrlToHttpOrigin } from "./store.js";

const MOBILE_NODE_ID_RE = /^and_[a-z0-9_-]{4,64}$/i;
const MAX_MOBILE_NODE_TOKEN_LEN = 512;

const UI_COOKIE_NAME = "lmcp_ui_sess";
const ACCEPT_INVITE_WINDOW_MS = 15 * 60 * 1000;
const ACCEPT_INVITE_MAX_FAILURES = 10;

const SECURITY_HEADERS = {
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Cache-Control": "no-store",
};

function peerCorsHeaders() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers":
      "Content-Type, Authorization, Accept, x-secret-key, x-peer-token, X-LocalMCP-Caller, X-LocalMCP-Client, X-Idempotency-Key, Idempotency-Key",
    "Access-Control-Expose-Headers": "X-LocalMCP-Renewed-Token, X-LocalMCP-Token-Expires-At",
    "Access-Control-Allow-Private-Network": "true",
  };
}

function sendPeerJson(res, statusCode, payload, extraHeaders = {}) {
  const buf = Buffer.from(JSON.stringify(payload), "utf8");
  res.writeHead(statusCode, {
    ...peerCorsHeaders(),
    ...SECURITY_HEADERS,
    "content-type": "application/json; charset=utf-8",
    "Content-Length": String(buf.length),
    ...extraHeaders,
  });
  res.end(buf);
}

function parseCookies(header) {
  const out = {};
  if (typeof header !== "string" || !header) return out;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) {
      try {
        out[k] = decodeURIComponent(v);
      } catch {
        out[k] = v;
      }
    }
  }
  return out;
}

function verifyUiSessionCookie(req, config) {
  const cookies = parseCookies(req?.headers?.cookie);
  const raw = cookies[UI_COOKIE_NAME];
  if (!raw || !raw.includes(".")) return false;
  const [expStr, sig] = raw.split(".", 2);
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp <= Date.now()) return false;
  const secretKey = String(config?.state?.secretKey || "");
  if (!secretKey) return false;
  const expected = createHmac("sha256", `lmcp-ui-session-v2:${secretKey}`)
    .update(expStr)
    .digest("base64url");
  return safeEqualStr(sig, expected);
}

function checkSameOriginMutation(req, url, config, isBearerOwnerOk = false) {
  if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") return true;
  const origin = req.headers?.origin;
  if (!origin) return true;
  if (isBearerOwnerOk) return true;
  if (isTrustedMobileOrigin(origin) && !req.headers?.cookie) return true;
  try {
    const originHost = new URL(origin).host.toLowerCase();
    const fwdHost = String(req.headers["x-forwarded-host"] || "").split(",")[0].trim().toLowerCase();
    const reqHost = String(req.headers.host || "").trim().toLowerCase();
    if (originHost && (originHost === fwdHost || originHost === reqHost)) return true;
    if (config?.state?.publicMcpUrl && new URL(config.state.publicMcpUrl).origin === origin) return true;
  } catch {}
  return false;
}

function clientIp(req) {
  const fwd = String(req?.headers?.["cf-connecting-ip"] || req?.headers?.["x-forwarded-for"] || "")
    .split(",")[0]
    .trim();
  return fwd || String(req?.socket?.remoteAddress || "unknown");
}

async function probeReachableOrigin(origin, expectedHubId = "", timeoutMs = 1500) {
  try {
    const res = await fetch(`${origin}/health`, {
      method: "GET",
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text().catch(() => "");
    let parsed = null;
    try {
      parsed = JSON.parse(text);
    } catch {}
    if (expectedHubId && parsed?.deviceId && parsed.deviceId !== expectedHubId) {
      return null;
    }
    return { origin, status: res.status, deviceId: parsed?.deviceId || "" };
  } catch {
    return null;
  }
}

async function resolveBestRemoteJoinOrigin({ parsed, targetOrigin = "", nearbyPeers = [] }) {
  const explicit = normalizeHttpOrigin(targetOrigin);
  if (explicit) return [explicit];

  const lanCandidates = [];
  const ipv6Candidates = [];
  const publicCandidates = [];
  const seen = new Set();

  const addUnique = (arr, rawOrigin) => {
    const norm = normalizeHttpOrigin(rawOrigin);
    if (norm && !seen.has(norm)) {
      seen.add(norm);
      arr.push(norm);
    }
  };

  for (const addr of parsed?.endpoints?.lanAddresses || []) {
    addUnique(lanCandidates, /^https?:\/\//i.test(addr) ? addr : `http://${addr}`);
  }
  for (const addr of parsed?.endpoints?.ipv6Addresses || []) {
    addUnique(ipv6Candidates, /^https?:\/\//i.test(addr) ? addr : `http://${addr}`);
  }
  const pubOrigin =
    normalizeHttpOrigin(parsed?.endpoints?.publicHttpUrl || "") ||
    wsUrlToHttpOrigin(parsed?.endpoints?.publicWsUrl || "");
  if (pubOrigin) {
    addUnique(publicCandidates, pubOrigin);
  }

  if (parsed?.kind === "short-code" && Array.isArray(nearbyPeers)) {
    for (const peer of nearbyPeers) {
      if (peer?.address && peer?.httpPort) {
        addUnique(lanCandidates, `http://${peer.address}:${peer.httpPort}`);
      }
      for (const addr of peer?.endpoints?.lanAddresses || []) {
        addUnique(lanCandidates, /^https?:\/\//i.test(addr) ? addr : `http://${addr}`);
      }
    }
  }

  const probePool = [...lanCandidates, ...ipv6Candidates, ...publicCandidates];
  if (probePool.length > 0) {
    const results = await Promise.all(
      probePool.map((origin) => probeReachableOrigin(origin, parsed?.hubId || "", 1500))
    );
    const reachable = results.filter(Boolean).map((r) => r.origin);
    if (reachable.length > 0) {
      return reachable;
    }
  }

  if (parsed?.port > 0) {
    const loopback = `http://127.0.0.1:${parsed.port}`;
    const lbProbe = await probeReachableOrigin(loopback, parsed?.hubId || "", 1200);
    if (lbProbe) {
      return [loopback];
    }
  }

  return [...lanCandidates, ...ipv6Candidates, ...publicCandidates];
}

function sanitizeNodeLabel(raw, maxLen = 64) {
  if (typeof raw !== "string") return "";
  return raw.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, maxLen);
}

function isPrivateLanOrLoopbackIpv4(ip) {
  const parts = String(ip || "").split(".").map(Number);
  if (parts.length !== 4 || !parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) return false;
  const [a, b, c, d] = parts;
  if (a === 127) return true;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 169 && b === 254) {
    return !(c === 169 && d === 254);
  }
  return false;
}

function extractMappedIpv4FromIpv6(host) {
  const lower = String(host || "").toLowerCase().replace(/^\[|\]$/g, "");
  const dotted = lower.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (dotted) return dotted[1];
  const hex = lower.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hex) {
    const hi = parseInt(hex[1], 16);
    const lo = parseInt(hex[2], 16);
    return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
  }
  return "";
}

function isPrivateLanOrLoopbackIpv6(ip) {
  const lower = String(ip || "").toLowerCase().replace(/^\[|\]$/g, "").split("%")[0];
  if (lower === "::1") return true;
  const mapped = extractMappedIpv4FromIpv6(lower);
  if (mapped) return isPrivateLanOrLoopbackIpv4(mapped);
  if (/^fe[89ab][0-9a-f]:/i.test(lower)) return true;
  if (/^f[cd][0-9a-f]{2}:/i.test(lower)) return true;
  return false;
}

function isPrivateOrNonPublicHostname(rawHost) {
  const host = String(rawHost || "").trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!host) return true;
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
    return true;
  }
  const family = isIP(host);
  if (family === 4) {
    const [a, b] = host.split(".").map(Number);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a >= 224) return true;
    return false;
  }
  if (family === 6) {
    const clean = host.split("%")[0];
    if (clean === "::" || clean === "::1") return true;
    const mapped = extractMappedIpv4FromIpv6(clean);
    if (mapped) return isPrivateOrNonPublicHostname(mapped);
    if (/^f[cd][0-9a-f]{2}:/i.test(clean)) return true;
    if (/^fe[89ab][0-9a-f]:/i.test(clean)) return true;
    if (/^ff/i.test(clean)) return true;
    return false;
  }
  return false;
}

function parseAllowedMobileLanAddress(rawEntry) {
  let raw = "";
  if (typeof rawEntry === "string") {
    raw = rawEntry.trim();
  } else if (rawEntry && typeof rawEntry === "object" && rawEntry.ip && rawEntry.port !== undefined) {
    const ipStr = String(rawEntry.ip).trim().replace(/^\[|\]$/g, "");
    raw = isIP(ipStr) === 6 ? `[${ipStr}]:${rawEntry.port}` : `${ipStr}:${rawEntry.port}`;
  } else {
    throw new Error("Each lanAddresses entry must be a host:port string.");
  }
  if (!raw) throw new Error("Empty lanAddresses entry.");
  let candidate = raw;
  if (/^http:\/\//i.test(candidate)) {
    candidate = candidate.slice("http://".length).replace(/\/.*$/, "");
  } else if (/^[a-z][a-z0-9+.-]*:\/\//i.test(candidate)) {
    throw new Error(`Invalid lanAddresses scheme in '${raw}'.`);
  }
  let host = "";
  let portStr = "";
  if (candidate.startsWith("[")) {
    const m = candidate.match(/^\[([^\]]+)\]:(\d+)$/);
    if (!m) throw new Error(`Invalid IPv6 lanAddress '${raw}'.`);
    host = m[1];
    portStr = m[2];
  } else {
    const m = candidate.match(/^([^:/\s]+):(\d+)$/);
    if (!m) throw new Error(`Invalid lanAddress '${raw}'.`);
    host = m[1];
    portStr = m[2];
  }
  const port = Number(portStr);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid port in lanAddress '${raw}'.`);
  }
  const family = isIP(host);
  if (family === 4) {
    if (!isPrivateLanOrLoopbackIpv4(host)) {
      throw new Error(`External or disallowed LAN IPv4 address '${host}'.`);
    }
    return `${host}:${port}`;
  }
  if (family === 6) {
    if (!isPrivateLanOrLoopbackIpv6(host)) {
      throw new Error(`External or disallowed LAN IPv6 address '${host}'.`);
    }
    return `[${host.toLowerCase()}]:${port}`;
  }
  throw new Error(`lanAddresses host must be a private, link-local, ULA, or loopback IP literal: '${host}'.`);
}

function sanitizeMobileNodeEndpoints(rawEndpoints) {
  if (rawEndpoints === undefined || rawEndpoints === null) {
    return { publicHttpUrl: "", lanAddresses: [] };
  }
  if (typeof rawEndpoints !== "object" || Array.isArray(rawEndpoints)) {
    throw new Error("endpoints must be an object.");
  }
  let publicHttpUrl = "";
  const rawPublic = rawEndpoints.publicHttpUrl ?? rawEndpoints.publicUrl ?? "";
  if (rawPublic !== undefined && rawPublic !== null && String(rawPublic).trim() !== "") {
    if (typeof rawPublic !== "string") {
      throw new Error("endpoints.publicHttpUrl must be a string.");
    }
    let parsed;
    try {
      parsed = new URL(rawPublic.trim());
    } catch {
      throw new Error("Invalid endpoints.publicHttpUrl.");
    }
    if (parsed.protocol !== "https:") {
      throw new Error("endpoints.publicHttpUrl must use https://.");
    }
    if (parsed.username || parsed.password) {
      throw new Error("endpoints.publicHttpUrl must not contain embedded credentials.");
    }
    if (!parsed.hostname || isPrivateOrNonPublicHostname(parsed.hostname)) {
      throw new Error("endpoints.publicHttpUrl must target a valid public hostname.");
    }
    if (parsed.port === "0") {
      throw new Error("Invalid port in endpoints.publicHttpUrl.");
    }
    publicHttpUrl = parsed.origin;
  }
  const lanAddresses = [];
  if (rawEndpoints.lanAddresses !== undefined) {
    if (!Array.isArray(rawEndpoints.lanAddresses)) {
      throw new Error("endpoints.lanAddresses must be an array.");
    }
    if (rawEndpoints.lanAddresses.length > 12) {
      throw new Error("endpoints.lanAddresses supports at most 12 entries.");
    }
    for (const item of rawEndpoints.lanAddresses) {
      const normalized = parseAllowedMobileLanAddress(item);
      if (!lanAddresses.includes(normalized)) {
        lanAddresses.push(normalized);
      }
    }
  }
  return { publicHttpUrl, lanAddresses };
}

export function createPeersRouter({
  config,
  auth,
  audit = null,
  peerStore,
  lanDiscovery,
  isOwnerAuthenticated = null,
  broadcastUiEvent = null,
  getPeerPresence = null,
  pingPeer = null,
} = {}) {
  if (!config || !auth || !peerStore || !lanDiscovery) {
    throw new Error("createPeersRouter requires config, auth, peerStore, and lanDiscovery.");
  }

  const acceptInviteFailures = new Map();

  function ownerAuthenticated(req, url) {
    if (typeof isOwnerAuthenticated === "function") {
      return Boolean(isOwnerAuthenticated(req, url));
    }
    if (config.state.connectionMode === "local" && auth.isDirectLoopback(req)) return true;
    if (auth.hasValidSecretKey(req, url)) return true;
    return verifyUiSessionCookie(req, config);
  }

  function emitUi(event) {
    if (typeof broadcastUiEvent === "function") {
      try {
        broadcastUiEvent(event);
      } catch {}
    }
  }

  function buildPresenceMap() {
    const map = new Map();
    for (const item of lanDiscovery.getNearbyPeers()) {
      map.set(item.deviceId, { online: true, directLan: true });
    }
    if (typeof getPeerPresence === "function") {
      try {
        const extra = getPeerPresence();
        if (extra && typeof extra.entries === "function") {
          for (const [deviceId, info] of extra.entries()) {
            const prev = map.get(deviceId) || { online: false, directLan: false };
            const online = Boolean(prev.online || info?.online);
            const preservePrevOnlineMode = Boolean(prev.online && info?.transportMode === "offline");
            map.set(deviceId, {
              online,
              status: online ? "online" : (info?.status || "offline"),
              directLan: Boolean(prev.directLan || info?.directLan),
              ...(!preservePrevOnlineMode && info?.transportMode ? { transportMode: info.transportMode } : {}),
              ...(!preservePrevOnlineMode && info?.tier ? { tier: info.tier } : {}),
              ...(typeof info?.rttMs === "number" ? { rttMs: info.rttMs } : {}),
              ...(typeof info?.jitterMs === "number" ? { jitterMs: info.jitterMs } : {}),
              ...(typeof info?.bandwidthBps === "number" ? { bandwidthBps: info.bandwidthBps } : {}),
              ...(typeof info?.rpcCount === "number" ? { rpcCount: info.rpcCount } : {}),
              ...(info?.remoteAddress ? { remoteAddress: info.remoteAddress } : {}),
              ...(info?.localAddress ? { localAddress: info.localAddress } : {}),
              ...(typeof info?.connectedAt === "number" ? { connectedAt: info.connectedAt } : {}),
              ...(typeof info?.packetLossPct === "number" ? { packetLossPct: info.packetLossPct } : {}),
              ...(info?.version ? { version: info.version } : {}),
              ...(info?.arch ? { arch: info.arch } : {}),
              ...(info?.osLabel ? { osLabel: info.osLabel } : {}),
            });
          }
        }
      } catch {}
    }
    return map;
  }

  async function handle(req, res, url) {
    const pathname = url.pathname;
    if (pathname !== "/api/peers" && !pathname.startsWith("/api/peers/")) {
      return false;
    }

    if (req.method === "OPTIONS") {
      res.writeHead(204, { ...peerCorsHeaders(), ...SECURITY_HEADERS });
      res.end();
      return true;
    }

    const hasBearerHeader = /^Bearer\s+\S+/i.test(String(req.headers?.authorization || "").trim());
    const isBearerOwnerOk = hasBearerHeader && ownerAuthenticated(req, url);
    if (!checkSameOriginMutation(req, url, config, isBearerOwnerOk)) {
      sendPeerJson(res, 403, { ok: false, error: "Invalid origin" });
      return true;
    }

    // 1. Remote pairing handshake endpoint (single-use inviteToken auth, allowed over quickTunnel)
    if (req.method === "POST" && pathname === "/api/peers/accept-invite") {
      const ip = clientIp(req);
      const now = Date.now();
      const bucket = acceptInviteFailures.get(ip);
      if (bucket && bucket.resetAt > now && bucket.count >= ACCEPT_INVITE_MAX_FAILURES) {
        sendPeerJson(res, 429, {
          ok: false,
          error: "Too many invalid pairing attempts.",
          retryAfterSec: Math.ceil((bucket.resetAt - now) / 1000),
        });
        return true;
      }

      let body;
      try {
        body = await readJsonBody(req, 32 * 1024);
      } catch {
        sendPeerJson(res, 400, { ok: false, error: "Invalid JSON payload" });
        return true;
      }

      try {
        const result = peerStore.acceptIncomingInvite({
          token: body.token,
          deviceId: body.deviceId || body.hubId,
          alias: body.alias,
          name: body.name,
          hostname: body.hostname,
          platform: body.platform,
          role: body.role,
          endpoints: body.endpoints,
          outboundTokenForHub: body.outboundTokenForHub,
        });
        if (!result) {
          const nextCount = bucket && bucket.resetAt > now ? bucket.count + 1 : 1;
          acceptInviteFailures.set(ip, { count: nextCount, resetAt: now + ACCEPT_INVITE_WINDOW_MS });
          sendPeerJson(res, 401, { ok: false, error: "Invalid, expired, or already used pairing invite." });
          return true;
        }
        acceptInviteFailures.delete(ip);
        await audit?.record?.({
          tool: "peer_accept_invite",
          peerDeviceId: result.peer.deviceId,
          permission: result.permission,
          ok: true,
          authKind: "invite-token",
        });
        emitUi({ type: "peer_paired", peer: result.peer, time: new Date().toISOString() });
        sendPeerJson(res, 200, {
          ok: true,
          hub: result.hub,
          peer: result.peer,
          peerToken: result.peerToken,
          permission: result.permission,
        });
      } catch (err) {
        sendPeerJson(res, 400, { ok: false, error: err?.message || "Failed to accept pairing invite." });
      }
      return true;
    }

    // 2. Peer token or owner health/identity verification endpoint
    if (req.method === "GET" && pathname === "/api/peers/ping") {
      const isOwner = ownerAuthenticated(req, url);
      const peerAuth = isOwner ? null : auth.authenticatePeer?.(req, url);
      if (!isOwner && !peerAuth) {
        sendPeerJson(res, 401, { ok: false, error: "Authorization required." });
        return true;
      }
      const self = peerStore.getSelfInfo();
      sendPeerJson(res, 200, {
        ok: true,
        hubId: self.hubId,
        deviceId: self.deviceId,
        displayName: self.displayName,
        hostname: self.hostname,
        platform: self.platform,
        version: self.version,
        authKind: isOwner ? "owner" : "peer",
        ...(peerAuth ? { peerDeviceId: peerAuth.deviceId, permission: peerAuth.permission } : {}),
      });
      return true;
    }

    // 2b. Owner-only Android standalone mobile-node registration and updates
    if (req.method === "POST" && pathname === "/api/peers/register-node") {
      const peerAuth = auth.authenticatePeer?.(req, url) || null;
      const isOwner = Boolean(ownerAuthenticated(req, url));
      if (!isOwner || peerAuth || req.peerContext) {
        sendPeerJson(res, 403, { ok: false, code: "OWNER_REQUIRED", error: "Owner authorization required." });
        return true;
      }

      let body;
      try {
        body = await readJsonBody(req, 32 * 1024);
      } catch {
        sendPeerJson(res, 400, { ok: false, error: "Invalid JSON payload" });
        return true;
      }
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        sendPeerJson(res, 400, { ok: false, error: "Invalid JSON payload" });
        return true;
      }

      const deviceId = String(body.deviceId || "").trim();
      if (!MOBILE_NODE_ID_RE.test(deviceId)) {
        sendPeerJson(res, 400, { ok: false, error: "Invalid mobile-node deviceId." });
        return true;
      }
      const self = peerStore.getSelfInfo();
      if (self?.hubId && deviceId === self.hubId) {
        sendPeerJson(res, 400, { ok: false, error: "Cannot register the host device as a mobile-node." });
        return true;
      }

      const role = body.role === undefined ? "mobile-node" : String(body.role || "").trim();
      if (role !== "mobile-node") {
        sendPeerJson(res, 400, { ok: false, error: "role must be 'mobile-node'." });
        return true;
      }

      const platform = body.platform === undefined ? "android" : String(body.platform || "").trim().toLowerCase();
      if (platform !== "android") {
        sendPeerJson(res, 400, { ok: false, error: "platform must be 'android'." });
        return true;
      }

      if (body.enabled !== undefined && typeof body.enabled !== "boolean") {
        sendPeerJson(res, 400, { ok: false, error: "enabled must be a boolean." });
        return true;
      }
      if (body.online !== undefined && typeof body.online !== "boolean") {
        sendPeerJson(res, 400, { ok: false, error: "online must be a boolean." });
        return true;
      }
      const enabled = body.enabled !== false;

      const existing = peerStore.getPeer(deviceId, { sanitize: true });
      if (existing && existing.role !== "mobile-node") {
        sendPeerJson(res, 409, { ok: false, error: "Device ID is already paired with a different role." });
        return true;
      }

      let permission = existing?.permission === "full" ? "full" : "readonly";
      if (body.permission !== undefined) {
        const cleanPerm = String(body.permission || "").trim().toLowerCase();
        if (cleanPerm !== "full" && cleanPerm !== "readonly") {
          sendPeerJson(res, 400, { ok: false, error: "permission must be 'full' or 'readonly'." });
          return true;
        }
        permission = cleanPerm;
      }

      let outboundToken = "";
      if (body.outboundToken !== undefined) {
        if (typeof body.outboundToken !== "string") {
          sendPeerJson(res, 400, { ok: false, error: "outboundToken must be a string." });
          return true;
        }
        outboundToken = body.outboundToken.trim();
        if (outboundToken.length > MAX_MOBILE_NODE_TOKEN_LEN) {
          sendPeerJson(res, 400, { ok: false, error: "outboundToken is too long." });
          return true;
        }
        if (!existing && !outboundToken) {
          sendPeerJson(res, 400, { ok: false, error: "outboundToken is required for first registration." });
          return true;
        }
      } else if (!existing) {
        sendPeerJson(res, 400, { ok: false, error: "outboundToken is required for first registration." });
        return true;
      }

      let sanitizedEndpoints;
      try {
        sanitizedEndpoints =
          body.endpoints === undefined && !enabled && existing
            ? {
                publicHttpUrl: existing.endpoints?.publicHttpUrl || "",
                lanAddresses: Array.isArray(existing.endpoints?.lanAddresses) ? [...existing.endpoints.lanAddresses] : [],
              }
            : sanitizeMobileNodeEndpoints(body.endpoints);
      } catch (err) {
        sendPeerJson(res, 400, { ok: false, error: err?.message || "Invalid endpoints." });
        return true;
      }

      if (enabled && !sanitizedEndpoints.publicHttpUrl && sanitizedEndpoints.lanAddresses.length === 0) {
        sendPeerJson(res, 400, { ok: false, error: "At least one valid endpoint is required." });
        return true;
      }

      const alias =
        sanitizeNodeLabel(body.alias) ||
        sanitizeNodeLabel(body.name) ||
        sanitizeNodeLabel(existing?.alias) ||
        "LocalMCP (Android)";
      const hostname = sanitizeNodeLabel(body.hostname) || sanitizeNodeLabel(existing?.hostname) || "";

      const saved = peerStore.upsertPeer({
        deviceId,
        alias,
        hostname,
        platform: "android",
        role: "mobile-node",
        contactType: "device",
        permission,
        outboundToken,
        endpoints: {
          publicHttpUrl: sanitizedEndpoints.publicHttpUrl,
          publicWsUrl: "",
          lanAddresses: sanitizedEndpoints.lanAddresses,
        },
      });

      await audit?.record?.({
        tool: "peer_register_node",
        peerDeviceId: deviceId,
        permission,
        enabled,
        ok: true,
        authKind: "owner",
      });
      emitUi({ type: existing ? "peer_updated" : "peer_paired", peer: saved, time: new Date().toISOString() });

      if (enabled && typeof pingPeer === "function") {
        void Promise.resolve(pingPeer(deviceId)).catch(() => {});
      }

      sendPeerJson(res, 200, {
        ok: true,
        updated: Boolean(existing),
        peer: saved,
      });
      return true;
    }

    // 3. All management routes below require strict local owner authentication
    if (!ownerAuthenticated(req, url)) {
      sendPeerJson(res, 401, { ok: false, error: "Owner authorization required." });
      return true;
    }

    if (req.method === "GET" && pathname === "/api/peers") {
      const self = peerStore.getSelfInfo();
      const presenceMap = buildPresenceMap();
      const peers = peerStore.listPeers({ sanitize: true, presenceMap });
      const discovery = lanDiscovery.getStatus();
      sendPeerJson(res, 200, {
        ok: true,
        self,
        isTemporaryTunnel: self.isTemporaryTunnel,
        tunnelKind: self.tunnelKind,
        peers,
        discovery,
      });
      return true;
    }

    if (req.method === "POST" && pathname === "/api/peers/invite") {
      let body = {};
      try {
        body = await readJsonBody(req, 16 * 1024);
      } catch {
        sendPeerJson(res, 400, { ok: false, error: "Invalid JSON payload" });
        return true;
      }
      const invite = peerStore.createPairingInvite({
        ttlMs: body.ttlMs,
        permission: body.permission,
      });
      await audit?.record?.({
        tool: "peer_invite_create",
        inviteId: invite.inviteId,
        permission: invite.permission,
        ok: true,
        authKind: "owner",
      });
      sendPeerJson(res, 200, { ok: true, ...invite });
      return true;
    }

    if (req.method === "POST" && pathname === "/api/peers/inspect-invite") {
      let body;
      try {
        body = await readJsonBody(req, 32 * 1024);
        const parsed = peerStore.parsePairingInput(String(body.uri || "").trim());
        if (parsed.expiresAt && parsed.expiresAt <= Date.now()) throw new Error("Pairing invite has expired.");
        if (parsed.hubId && parsed.hubId === peerStore.getSelfInfo().hubId) throw new Error("Cannot pair a device with itself.");
        sendPeerJson(res, 200, {
          ok: true,
          preview: {
            name: parsed.name || null,
            platform: parsed.platform || null,
            deviceId: parsed.hubId || null,
            online: null,
          },
        });
      } catch (err) {
        sendPeerJson(res, 400, { ok: false, error: err?.message || "Invalid pairing URI or code." });
      }
      return true;
    }

    if (req.method === "POST" && pathname === "/api/peers/join") {
      let body;
      try {
        body = await readJsonBody(req, 32 * 1024);
      } catch {
        sendPeerJson(res, 400, { ok: false, error: "Invalid JSON payload" });
        return true;
      }

      const rawInput = String(body.uri || body.code || body.input || "").trim();
      if (!rawInput) {
        sendPeerJson(res, 400, { ok: false, error: "Missing pairing URI or pairing code." });
        return true;
      }

      let parsed;
      try {
        parsed = peerStore.parsePairingInput(rawInput);
      } catch (err) {
        sendPeerJson(res, 400, { ok: false, error: err?.message || "Invalid pairing URI or code." });
        return true;
      }

      const self = peerStore.getSelfInfo();
      if (parsed.hubId && parsed.hubId === self.hubId) {
        sendPeerJson(res, 400, { ok: false, error: "Cannot pair a device with itself." });
        return true;
      }
      if (parsed.expiresAt && parsed.expiresAt <= Date.now()) {
        sendPeerJson(res, 400, { ok: false, error: "Pairing invite has expired." });
        return true;
      }

      const candidates = await resolveBestRemoteJoinOrigin({
        parsed,
        targetOrigin: body.targetOrigin || "",
        nearbyPeers: lanDiscovery.getNearbyPeers(),
      });
      if (candidates.length === 0) {
        sendPeerJson(res, 400, {
          ok: false,
          error:
            parsed.kind === "short-code"
              ? "Short pairing code requires targetOrigin or a nearby LAN device in discovery mode."
              : "No reachable network endpoint found in pairing invite.",
        });
        return true;
      }

      const inboundTokenForRemote = generatePeerToken();
      const localPermission = body.permission === "readonly" ? "readonly" : "full";
      const reqBody = JSON.stringify({
        token: parsed.token || parsed.shortCode,
        deviceId: self.hubId,
        alias: self.displayName,
        name: self.displayName,
        hostname: self.hostname,
        platform: self.platform,
        role: "peer",
        endpoints: self.endpoints,
        outboundTokenForHub: inboundTokenForRemote,
      });

      let remoteResp = null;
      let lastStatus = 502;
      let lastError = "Failed to reach peer hub.";

      for (const origin of candidates) {
        try {
          const resRemote = await fetch(`${origin}/api/peers/accept-invite`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: reqBody,
            redirect: "error",
            signal: AbortSignal.timeout(4000),
          });
          const data = await resRemote.json().catch(() => null);
          if (resRemote.ok && data?.ok && data?.peerToken && data?.hub?.hubId) {
            if (parsed.hubId && data.hub.hubId !== parsed.hubId) {
              lastStatus = 409;
              lastError = "Remote hubId mismatch.";
              continue;
            }
            remoteResp = data;
            break;
          }
          if (resRemote.status === 400 || resRemote.status === 401 || resRemote.status === 403 || resRemote.status === 429) {
            sendPeerJson(res, resRemote.status, {
              ok: false,
              error: data?.error || `Peer rejected pairing (${resRemote.status}).`,
            });
            return true;
          }
          lastStatus = resRemote.status || 502;
          lastError = data?.error || `HTTP ${resRemote.status}`;
        } catch (err) {
          lastError = err?.message || "Connection failed";
        }
      }

      if (!remoteResp) {
        sendPeerJson(res, lastStatus >= 400 ? lastStatus : 502, { ok: false, error: lastError });
        return true;
      }

      const remoteHub = remoteResp.hub;
      const contactType = String(body.contactType || "").trim().toLowerCase() === "contact" ? "contact" : "device";
      const effectivePermission = contactType === "contact" ? "readonly" : localPermission;
      const savedPeer = peerStore.upsertPeer({
        deviceId: remoteHub.hubId,
        alias: body.alias || remoteHub.displayName || parsed.name || remoteHub.hubId,
        hostname: remoteHub.hostname || "",
        platform: remoteHub.platform || parsed.platform || "linux",
        role: "peer",
        contactType,
        permission: effectivePermission,
        ...(body.contactProfile && typeof body.contactProfile === "object" ? { contactProfile: body.contactProfile } : {}),
        ...(Array.isArray(body.allowedEngines) ? { allowedEngines: body.allowedEngines } : {}),
        peerToken: inboundTokenForRemote,
        outboundToken: remoteResp.peerToken,
        endpoints: remoteHub.endpoints || parsed.endpoints || {},
      });

      await audit?.record?.({
        tool: "peer_join",
        peerDeviceId: savedPeer.deviceId,
        ok: true,
        authKind: "owner",
      });
      emitUi({ type: "peer_paired", peer: savedPeer, time: new Date().toISOString() });
      sendPeerJson(res, 200, {
        ok: true,
        peer: savedPeer,
        remotePermission: remoteResp.permission || "full",
        isTemporaryTunnel: Boolean(parsed.isTemporaryTunnel),
      });
      return true;
    }

    if (req.method === "POST" && pathname === "/api/peers/discovery/lease") {
      let body = {};
      try {
        body = await readJsonBody(req, 16 * 1024);
      } catch {
        sendPeerJson(res, 400, { ok: false, error: "Invalid JSON payload" });
        return true;
      }
      const status = await lanDiscovery.lease({
        ttlMs: body.ttlMs,
        probeTargets: body.probeTargets,
      });
      sendPeerJson(res, 200, { ok: true, ...status });
      return true;
    }

    if (req.method === "POST" && pathname === "/api/peers/discovery/stop") {
      const status = lanDiscovery.stop({ sendBye: true, clearNearby: true });
      sendPeerJson(res, 200, { ok: true, ...status });
      return true;
    }

    if (req.method === "POST" && pathname === "/api/peers/lan-request") {
      let body;
      try {
        body = await readJsonBody(req, 16 * 1024);
      } catch {
        sendPeerJson(res, 400, { ok: false, error: "Invalid JSON payload" });
        return true;
      }
      try {
        const result = await lanDiscovery.requestPairing({
          deviceId: body.deviceId,
          targetDeviceId: body.targetDeviceId,
          hubId: body.hubId,
          permission: body.permission,
        });
        await audit?.record?.({
          tool: "peer_lan_request",
          targetDeviceId: result.targetDeviceId,
          requestId: result.requestId,
          ok: true,
          authKind: "owner",
        });
        sendPeerJson(res, 200, { ok: true, ...result });
      } catch (err) {
        const msg = err?.message || "Failed to send LAN pairing request.";
        const status = /not found/i.test(msg) ? 404 : 400;
        sendPeerJson(res, status, { ok: false, error: msg });
      }
      return true;
    }

    if (req.method === "POST" && pathname === "/api/peers/lan-approve") {
      let body;
      try {
        body = await readJsonBody(req, 16 * 1024);
      } catch {
        sendPeerJson(res, 400, { ok: false, error: "Invalid JSON payload" });
        return true;
      }
      try {
        const result = await lanDiscovery.approvePairing({
          requestId: body.requestId,
          approve: body.approve,
          reject: body.reject,
          permission: body.permission,
        });
        await audit?.record?.({
          tool: "peer_lan_approve",
          requestId: result.requestId,
          approved: Boolean(result.approved),
          ok: true,
          authKind: "owner",
        });
        if (result.approved && result.peer) {
          emitUi({ type: "peer_paired", peer: result.peer, time: new Date().toISOString() });
        }
        sendPeerJson(res, 200, { ok: true, ...result });
      } catch (err) {
        const msg = err?.message || "Failed to process LAN approval.";
        const status = /not found|expired/i.test(msg) ? 404 : 400;
        sendPeerJson(res, status, { ok: false, error: msg });
      }
      return true;
    }

    if (req.method === "PATCH" && pathname === "/api/peers/self") {
      let body;
      try {
        body = await readJsonBody(req, 16 * 1024);
      } catch {
        sendPeerJson(res, 400, { ok: false, error: "Invalid JSON payload" });
        return true;
      }
      try {
        const nextName = body.displayName ?? body.alias ?? body.name;
        const hasName = nextName !== undefined;
        const hasNote = body.note !== undefined;
        if (!hasName && !hasNote) {
          throw new Error("Missing displayName or note.");
        }
        const self = peerStore.setLocalDeviceName(hasName ? nextName : undefined, hasNote ? { note: body.note } : null);
        emitUi({ type: "peer_self_updated", self, time: new Date().toISOString() });
        sendPeerJson(res, 200, { ok: true, self });
      } catch (err) {
        sendPeerJson(res, 400, { ok: false, error: err?.message || "Invalid displayName" });
      }
      return true;
    }

    // Active telemetry probe / instant reconnect: POST /api/peers/:deviceId/ping
    const pingMatch = pathname.match(/^\/api\/peers\/([^/]+)\/ping$/);
    if (pingMatch && req.method === "POST") {
      let deviceId = "";
      try {
        deviceId = decodeURIComponent(pingMatch[1]).trim();
      } catch {
        sendPeerJson(res, 400, { ok: false, error: "Invalid deviceId" });
        return true;
      }
      const existingPeer = peerStore.getPeer(deviceId, { sanitize: true });
      if (!existingPeer) {
        sendPeerJson(res, 404, { ok: false, error: "Peer device not found." });
        return true;
      }
      if (typeof pingPeer !== "function") {
        sendPeerJson(res, 200, { ok: true, connected: false, peer: existingPeer });
        return true;
      }
      try {
        const probe = await pingPeer(deviceId);
        const presenceMap = buildPresenceMap();
        const refreshed = peerStore.listPeers({ sanitize: true, presenceMap }).find((p) => p.deviceId === deviceId) || existingPeer;
        sendPeerJson(res, 200, {
          ok: Boolean(probe?.ok),
          connected: Boolean(probe?.connected ?? refreshed?.online),
          rttMs: probe?.rttMs ?? refreshed?.rttMs ?? null,
          error: probe?.error || "",
          peer: refreshed,
        });
      } catch (err) {
        sendPeerJson(res, 502, { ok: false, error: err?.message || "Failed to probe peer." });
      }
      return true;
    }

    // Dynamic :deviceId routes
    const devMatch = pathname.match(/^\/api\/peers\/([^/]+)$/);
    if (devMatch) {
      let deviceId = "";
      try {
        deviceId = decodeURIComponent(devMatch[1]).trim();
      } catch {
        sendPeerJson(res, 400, { ok: false, error: "Invalid deviceId" });
        return true;
      }

      if (req.method === "PATCH") {
        let body;
        try {
          body = await readJsonBody(req, 16 * 1024);
        } catch {
          sendPeerJson(res, 400, { ok: false, error: "Invalid JSON payload" });
          return true;
        }
        const self = peerStore.getSelfInfo();
        if (deviceId === "self" || deviceId === self.hubId) {
          try {
            const nextName = body.displayName ?? body.alias ?? body.name;
            const hasName = nextName !== undefined;
            const hasNote = body.note !== undefined;
            if (!hasName && !hasNote) {
              throw new Error("Missing displayName or note.");
            }
            const nextSelf = peerStore.setLocalDeviceName(hasName ? nextName : undefined, hasNote ? { note: body.note } : null);
            emitUi({ type: "peer_self_updated", self: nextSelf, time: new Date().toISOString() });
            sendPeerJson(res, 200, { ok: true, self: nextSelf });
          } catch (err) {
            sendPeerJson(res, 400, { ok: false, error: err?.message || "Invalid displayName" });
          }
          return true;
        }
        try {
          const updated = peerStore.updatePeer(deviceId, {
            ...(body.alias !== undefined ? { alias: body.alias } : {}),
            ...(body.name !== undefined ? { name: body.name } : {}),
            ...(body.note !== undefined ? { note: body.note } : {}),
            ...(body.permission !== undefined ? { permission: body.permission } : {}),
            ...(body.ownerAccess !== undefined ? { ownerAccess: body.ownerAccess } : {}),
            ...(body.contactType !== undefined ? { contactType: body.contactType } : {}),
            ...(body.contactProfile !== undefined ? { contactProfile: body.contactProfile } : {}),
            ...(body.allowedEngines !== undefined ? { allowedEngines: body.allowedEngines } : {}),
            ...(body.authScheme !== undefined ? { authScheme: body.authScheme } : {}),
            ...(body.publicKey !== undefined ? { publicKey: body.publicKey } : {}),
            ...(body.rateLimitPerMin !== undefined ? { rateLimitPerMin: body.rateLimitPerMin } : {}),
            ...(body.endpoints !== undefined ? { endpoints: body.endpoints } : {}),
          });
          if (!updated) {
            sendPeerJson(res, 404, { ok: false, error: "Peer device not found." });
            return true;
          }
          await audit?.record?.({
            tool: "peer_update",
            peerDeviceId: deviceId,
            permission: updated.permission,
            ownerAccess: updated.ownerAccess,
            ok: true,
            authKind: "owner",
          });
          emitUi({ type: "peer_updated", peer: updated, time: new Date().toISOString() });
          sendPeerJson(res, 200, { ok: true, peer: updated });
        } catch (err) {
          sendPeerJson(res, 400, { ok: false, error: err?.message || "Failed to update peer." });
        }
        return true;
      }

      if (req.method === "DELETE") {
        const removed = peerStore.removePeer(deviceId);
        if (!removed) {
          sendPeerJson(res, 404, { ok: false, error: "Peer device not found." });
          return true;
        }
        await audit?.record?.({
          tool: "peer_revoke",
          peerDeviceId: deviceId,
          ok: true,
          authKind: "owner",
        });
        emitUi({ type: "peer_revoked", deviceId, time: new Date().toISOString() });
        sendPeerJson(res, 200, { ok: true, deleted: true, deviceId });
        return true;
      }
    }

    sendPeerJson(res, 404, { ok: false, error: "Not Found" });
    return true;
  }

  return {
    handle,
  };
}
