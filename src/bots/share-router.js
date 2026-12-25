import { isSecureBotTransport } from "./auth.js";
import {
  authenticateBotShareToken,
  extractBotShareToken,
  isValidShareId,
} from "./share-auth.js";

function safeDecodeParam(raw) {
  try {
    return decodeURIComponent(String(raw ?? ""));
  } catch {
    return null;
  }
}

function corsHeadersForShare() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type, X-Secret-Key",
    "Cache-Control": "no-store",
  };
}

export function createBotShareHttpHandler({
  getBotStore,
  getBotShareService,
  config,
  readJsonBody,
  sendJson,
  clientIp = (req) => String(req.socket?.remoteAddress || "unknown"),
} = {}) {
  return async function handleBotShare(req, res, url) {
    const pathname = url.pathname;
    if (!pathname.startsWith("/api/bot-shares/")) return false;
    const extraHeaders = corsHeadersForShare();
    if (req.method === "OPTIONS") {
      res.writeHead(204, extraHeaders).end();
      return true;
    }

    const ip = clientIp(req);
    const previewMatch = pathname.match(/^\/api\/bot-shares\/([^/]+)\/preview$/);
    if (previewMatch) {
      if (req.method !== "GET") {
        sendJson(res, 405, { ok: false, error: "Method not allowed." }, extraHeaders);
        return true;
      }
      const decodedShareId = safeDecodeParam(previewMatch[1]);
      const shareId = decodedShareId ? decodedShareId.toLowerCase() : "";
      if (!isValidShareId(shareId)) {
        sendJson(res, 404, { ok: false, error: "Bot share not found." }, extraHeaders);
        return true;
      }
      const service = await getBotShareService();
      if (!service.checkPreviewLimit(ip)) {
        sendJson(res, 429, { ok: false, code: "RATE_LIMITED", error: "Too many requests." }, extraHeaders);
        return true;
      }
      const store = await getBotStore();
      const preview = store.getSharePublicInfo(shareId);
      if (!preview) {
        sendJson(res, 404, { ok: false, error: "Bot share not found." }, extraHeaders);
        return true;
      }
      sendJson(res, 200, { ok: true, preview }, extraHeaders);
      return true;
    }

    const messagesMatch = pathname.match(/^\/api\/bot-shares\/([^/]+)\/messages$/);
    const singleMsgMatch = pathname.match(/^\/api\/bot-shares\/([^/]+)\/messages\/([^/]+)$/);
    if (!messagesMatch && !singleMsgMatch) {
      sendJson(res, 404, { ok: false, error: "Not found." }, extraHeaders);
      return true;
    }
    if (messagesMatch && req.method !== "POST") {
      // Never expose message listing on bot shares.
      sendJson(res, 404, { ok: false, error: "Not found." }, extraHeaders);
      return true;
    }
    if (singleMsgMatch && req.method !== "GET") {
      sendJson(res, 405, { ok: false, error: "Method not allowed." }, extraHeaders);
      return true;
    }
    if (!isSecureBotTransport(req)) {
      sendJson(res, 403, { ok: false, code: "INSECURE_TRANSPORT", error: "Secure transport is required." }, extraHeaders);
      return true;
    }

    const decodedUrlShareId = safeDecodeParam((messagesMatch || singleMsgMatch)[1]);
    const urlShareId = decodedUrlShareId ? decodedUrlShareId.toLowerCase() : "";
    if (!isValidShareId(urlShareId)) {
      sendJson(res, 404, { ok: false, error: "Bot share not found." }, extraHeaders);
      return true;
    }
    const service = await getBotShareService();
    const rawToken = extractBotShareToken(req, url);
    if (!rawToken) {
      if (!service.checkAuthFailLimit(ip)) {
        sendJson(res, 429, { ok: false, code: "RATE_LIMITED", error: "Too many requests." }, extraHeaders);
        return true;
      }
      sendJson(res, 401, { ok: false, code: "BOT_SHARE_AUTH_REQUIRED", error: "Bot share authorization required." }, extraHeaders);
      return true;
    }
    const authRes = await authenticateBotShareToken(rawToken, { getBotStore, config });
    if (!authRes.handled || !authRes.authContext) {
      if (!service.checkAuthFailLimit(ip)) {
        sendJson(res, 429, { ok: false, code: "RATE_LIMITED", error: "Too many requests." }, extraHeaders);
        return true;
      }
      sendJson(res, authRes.status || 401, { ok: false, code: authRes.code || "BOT_SHARE_UNAVAILABLE", error: authRes.error || "Bot share authorization required." }, extraHeaders);
      return true;
    }
    if (authRes.authContext.shareId !== urlShareId) {
      if (!service.checkAuthFailLimit(ip)) {
        sendJson(res, 429, { ok: false, code: "RATE_LIMITED", error: "Too many requests." }, extraHeaders);
        return true;
      }
      sendJson(res, 403, { ok: false, code: "SHARE_SCOPE_MISMATCH", error: "Share credential does not match this share." }, extraHeaders);
      return true;
    }

    try {
      if (singleMsgMatch) {
        if (!service.checkStatusLimit(ip)) {
          sendJson(res, 429, { ok: false, code: "RATE_LIMITED", error: "Too many requests." }, extraHeaders);
          return true;
        }
        const deliveryId = safeDecodeParam(singleMsgMatch[2]);
        if (!deliveryId) {
          sendJson(res, 404, { ok: false, error: "Delivery not found." }, extraHeaders);
          return true;
        }
        const delivery = await service.getDelivery({ shareId: urlShareId, deliveryId });
        if (!delivery) {
          sendJson(res, 404, { ok: false, error: "Delivery not found." }, extraHeaders);
          return true;
        }
        sendJson(res, 200, delivery, extraHeaders);
        return true;
      }

      const body = await readJsonBody(req, 48 * 1024);
      const outcome = await service.sendMessage({
        share: authRes.authContext,
        content: body?.content ?? body?.message ?? "",
        channel: body?.channel || "https",
        senderLabel: body?.senderName ?? body?.senderLabel ?? "",
        deliveryId: body?.deliveryId || "",
        waitMs: body?.waitMs ?? 0,
        clientIp: ip,
      });
      const isTerminal = ["completed", "failed", "cancelled", "timed_out", "expired", "unverified"].includes(outcome?.status);
      sendJson(res, isTerminal ? 200 : 202, outcome, extraHeaders);
      return true;
    } catch (err) {
      sendJson(
        res,
        Number(err?.status) || 400,
        { ok: false, ...(err?.code ? { code: err.code } : {}), error: String(err?.message || "Bot share request failed.") },
        extraHeaders
      );
      return true;
    }
  };
}
