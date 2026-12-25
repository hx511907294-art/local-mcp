import { lookup as dnsLookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { isPublicWebhookAddress } from "./external-transport.js";

const MAX_RESPONSE_BYTES = 256 * 1024;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function makeClientError(message, code = "SHARED_BOT_UNREACHABLE", status = 502) {
  const err = new Error(message);
  err.code = code;
  err.status = status;
  return err;
}

function isFakeIpAddress(address) {
  const normalized = String(address || "").replace(/^::ffff:/i, "");
  if (!net.isIPv4(normalized)) return false;
  const [a, b] = normalized.split(".").map(Number);
  return a === 198 && (b === 18 || b === 19);
}

function isLoopbackIpv4(address) {
  if (!net.isIPv4(address)) return false;
  return address.startsWith("127.");
}

function isAllowedResolvedAddress(address, { protocol, isIpLiteral, allowLoopback = false }) {
  if (isPublicWebhookAddress(address)) return true;
  if (allowLoopback && isLoopbackIpv4(address)) return true;
  return protocol === "https:" && !isIpLiteral && isFakeIpAddress(address);
}

export function validateSharedBotOrigin(rawOrigin, { allowLoopback = false } = {}) {
  let parsed;
  try {
    parsed = new URL(String(rawOrigin || "").trim());
  } catch {
    throw makeClientError("Invalid shared Bot endpoint origin.", "INVALID_BOT_SHARE_INPUT", 400);
  }
  const hostname = parsed.hostname.toLowerCase().replace(/\.$/, "");
  if (!hostname || parsed.username || parsed.password || parsed.hash) {
    throw makeClientError("Shared Bot endpoint origin must not include credentials or fragments.", "SHARED_BOT_SSRF_BLOCKED", 400);
  }
  const isLoopbackHost = hostname === "localhost" || hostname === "127.0.0.1";
  if (allowLoopback && isLoopbackHost && (parsed.protocol === "http:" || parsed.protocol === "https:")) {
    return parsed;
  }
  if (
    parsed.protocol !== "https:" ||
    hostname.includes(":") ||
    !hostname.includes(".") ||
    /(?:^|\.)(?:localhost|local|internal|lan|home\.arpa)$/.test(hostname)
  ) {
    throw makeClientError("Shared Bot endpoint must be a public HTTPS address.", "SHARED_BOT_SSRF_BLOCKED", 400);
  }
  if (net.isIP(hostname) && !isPublicWebhookAddress(hostname)) {
    throw makeClientError("Shared Bot endpoint address is not public.", "SHARED_BOT_SSRF_BLOCKED", 400);
  }
  return parsed;
}

async function resolvePinnedAddress(parsed, { resolve = dnsLookup, allowLoopback = false, deadline = 0 }) {
  const hostname = parsed.hostname.toLowerCase().replace(/\.$/, "");
  const isIpLiteral = net.isIP(hostname) !== 0;
  let results;
  if (net.isIPv4(hostname)) {
    results = [{ address: hostname, family: 4 }];
  } else {
    let dnsTimer = null;
    try {
      results = await Promise.race([
        resolve(hostname, { all: true, family: 4 }),
        new Promise((_, reject) => {
          dnsTimer = setTimeout(
            () => reject(makeClientError("Shared Bot DNS lookup timed out.", "SHARED_BOT_UNREACHABLE", 504)),
            Math.max(50, deadline - Date.now())
          );
          dnsTimer.unref?.();
        }),
      ]);
    } finally {
      if (dnsTimer) clearTimeout(dnsTimer);
    }
  }
  if (
    !Array.isArray(results) ||
    results.length === 0 ||
    results.some(
      (item) =>
        item.family !== 4 ||
        !isAllowedResolvedAddress(item.address, {
          protocol: parsed.protocol,
          isIpLiteral,
          allowLoopback,
        })
    )
  ) {
    throw makeClientError("Shared Bot endpoint DNS resolves to a non-public address.", "SHARED_BOT_SSRF_BLOCKED", 400);
  }
  return { hostname, pinnedIp: results[0].address };
}

export function createSharedBotClient({
  allowLoopback = false,
  resolve = dnsLookup,
  requestImpl = null,
  defaultTimeoutMs = 30_000,
} = {}) {
  async function requestJson({
    endpointOrigin,
    pathname,
    method = "GET",
    shareToken = "",
    body = null,
    timeoutMs = defaultTimeoutMs,
  }) {
    const deadline = Date.now() + Math.max(200, Math.min(60_000, Number(timeoutMs) || defaultTimeoutMs));
    const parsedOrigin = validateSharedBotOrigin(endpointOrigin, { allowLoopback });
    const { hostname, pinnedIp } = await resolvePinnedAddress(parsedOrigin, {
      resolve,
      allowLoopback,
      deadline,
    });
    const isHttps = parsedOrigin.protocol === "https:";
    const port = parsedOrigin.port ? Number(parsedOrigin.port) : isHttps ? 443 : 80;
    const payload = body !== null ? JSON.stringify(body) : "";
    if (shareToken && !/^[\x21-\x7e]{1,512}$/.test(String(shareToken))) {
      throw makeClientError("Invalid share authorization token format.", "INVALID_BOT_SHARE_INPUT", 400);
    }
    const headers = {
      Accept: "application/json",
      Host: parsedOrigin.host,
      "User-Agent": "LocalMCP-SharedBotClient/1",
      ...(shareToken ? { Authorization: `Bearer ${shareToken}` } : {}),
      ...(payload
        ? {
            "Content-Type": "application/json; charset=utf-8",
            "Content-Length": String(Buffer.byteLength(payload, "utf8")),
          }
        : {}),
    };
    const transport = requestImpl || (isHttps ? https.request : http.request);

    return new Promise((resolvePromise, rejectPromise) => {
      let settled = false;
      const finish = (err, val) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        if (err) rejectPromise(err);
        else resolvePromise(val);
      };
      const req = transport(
        {
          protocol: parsedOrigin.protocol,
          hostname: pinnedIp,
          port,
          path: pathname,
          method,
          headers,
          agent: false,
          ...(isHttps ? { servername: hostname, rejectUnauthorized: true } : {}),
        },
        (res) => {
          const status = Number(res.statusCode || 0);
          if (REDIRECT_STATUSES.has(status)) {
            res.resume();
            finish(makeClientError("Shared Bot redirects are blocked for security.", "SHARED_BOT_REDIRECT_BLOCKED", 502));
            return;
          }
          const chunks = [];
          let totalBytes = 0;
          res.on("data", (chunk) => {
            if (settled) return;
            totalBytes += chunk.length;
            if (totalBytes > MAX_RESPONSE_BYTES) {
              const limitErr = makeClientError("Shared Bot response exceeded size limit.", "SHARED_BOT_UNREACHABLE", 502);
              finish(limitErr);
              res.destroy();
              req.destroy(limitErr);
              return;
            }
            chunks.push(chunk);
          });
          res.on("end", () => {
            const raw = Buffer.concat(chunks).toString("utf8");
            let json = null;
            if (raw) {
              try {
                json = JSON.parse(raw);
              } catch {
                json = null;
              }
            }
            finish(null, { status, ok: status >= 200 && status < 300, data: json, raw });
          });
          res.on("error", (err) => {
            finish(makeClientError(err?.message || "Shared Bot response failed.", "SHARED_BOT_UNREACHABLE", 502));
          });
        }
      );
      const timer = setTimeout(() => {
        req.destroy(makeClientError("Shared Bot request timed out.", "SHARED_BOT_UNREACHABLE", 504));
      }, Math.max(50, deadline - Date.now()));
      timer.unref?.();
      req.on("error", (err) => {
        if (err?.code && String(err.code).startsWith("SHARED_BOT_")) {
          finish(err);
          return;
        }
        finish(makeClientError(err?.message || "Unable to reach shared Bot host.", "SHARED_BOT_UNREACHABLE", 502));
      });
      if (payload) req.write(payload);
      req.end();
    });
  }

  return {
    validateOrigin: (origin) => validateSharedBotOrigin(origin, { allowLoopback }),
    fetchPreview: ({ endpointOrigin, shareId, timeoutMs = 10_000 }) =>
      requestJson({
        endpointOrigin,
        pathname: `/api/bot-shares/${encodeURIComponent(shareId)}/preview`,
        method: "GET",
        timeoutMs,
      }),
    postMessage: ({
      endpointOrigin,
      shareId,
      shareToken,
      content,
      senderLabel = "",
      deliveryId = "",
      waitMs = 25_000,
      channel = "contact",
      timeoutMs = 35_000,
    }) =>
      requestJson({
        endpointOrigin,
        pathname: `/api/bot-shares/${encodeURIComponent(shareId)}/messages`,
        method: "POST",
        shareToken,
        body: {
          content,
          channel,
          ...(senderLabel ? { senderLabel } : {}),
          ...(deliveryId ? { deliveryId } : {}),
          waitMs: Math.max(0, Math.min(30_000, Math.trunc(Number(waitMs) || 0))),
        },
        timeoutMs,
      }),
    fetchDelivery: ({ endpointOrigin, shareId, shareToken, deliveryId, timeoutMs = 10_000 }) =>
      requestJson({
        endpointOrigin,
        pathname: `/api/bot-shares/${encodeURIComponent(shareId)}/messages/${encodeURIComponent(deliveryId)}`,
        method: "GET",
        shareToken,
        timeoutMs,
      }),
  };
}
