function safeDecodeParam(raw) {
  try {
    return decodeURIComponent(String(raw ?? ""));
  } catch {
    return null;
  }
}

export function createSharedBotContactsHttpHandler({
  getService,
  readJsonBody,
  sendJson,
} = {}) {
  return async function handleSharedBotContacts(req, res, url, { isOwner = false } = {}) {
    const pathname = url.pathname;
    if (pathname !== "/api/ui/shared-bot-contacts" && !pathname.startsWith("/api/ui/shared-bot-contacts/")) {
      return false;
    }
    if (!isOwner) {
      sendJson(res, 403, { ok: false, error: "Owner authorization required." });
      return true;
    }

    try {
      const svc = await getService();

      if (pathname === "/api/ui/shared-bot-contacts/preview") {
        if (req.method !== "POST") {
          sendJson(res, 405, { ok: false, error: "Method not allowed." });
          return true;
        }
        const body = await readJsonBody(req, 16 * 1024);
        const result = await svc.previewShare({
          input: body?.input ?? body?.shareUri ?? body?.url ?? "",
          endpointOrigin: body?.endpointOrigin ?? body?.origin ?? "",
          shareToken: body?.shareToken ?? body?.token ?? "",
        });
        sendJson(res, 200, result);
        return true;
      }

      if (pathname === "/api/ui/shared-bot-contacts") {
        if (req.method === "GET") {
          sendJson(res, 200, { ok: true, contacts: svc.listContacts() });
          return true;
        }
        if (req.method === "POST") {
          const body = await readJsonBody(req, 16 * 1024);
          const result = await svc.addContact({
            input: body?.input ?? body?.shareUri ?? body?.url ?? "",
            endpointOrigin: body?.endpointOrigin ?? body?.origin ?? "",
            shareToken: body?.shareToken ?? body?.token ?? "",
            note: body?.note,
          });
          sendJson(res, result.created ? 201 : 200, result);
          return true;
        }
        sendJson(res, 405, { ok: false, error: "Method not allowed." });
        return true;
      }

      const refreshMatch = pathname.match(/^\/api\/ui\/shared-bot-contacts\/([^/]+)\/refresh$/);
      if (refreshMatch) {
        if (req.method !== "POST") {
          sendJson(res, 405, { ok: false, error: "Method not allowed." });
          return true;
        }
        const id = safeDecodeParam(refreshMatch[1]);
        if (!id) {
          sendJson(res, 400, { ok: false, error: "Invalid contact id." });
          return true;
        }
        const result = await svc.refreshContact(id);
        sendJson(res, 200, result);
        return true;
      }

      const singleMsgMatch = pathname.match(/^\/api\/ui\/shared-bot-contacts\/([^/]+)\/messages\/([^/]+)$/);
      if (singleMsgMatch) {
        if (req.method !== "GET") {
          sendJson(res, 405, { ok: false, error: "Method not allowed." });
          return true;
        }
        const id = safeDecodeParam(singleMsgMatch[1]);
        const messageId = safeDecodeParam(singleMsgMatch[2]);
        if (!id || !messageId) {
          sendJson(res, 400, { ok: false, error: "Invalid message identifier." });
          return true;
        }
        const result = await svc.pollMessage(id, messageId);
        sendJson(res, 200, result);
        return true;
      }

      const msgsMatch = pathname.match(/^\/api\/ui\/shared-bot-contacts\/([^/]+)\/messages$/);
      if (msgsMatch) {
        const id = safeDecodeParam(msgsMatch[1]);
        if (!id) {
          sendJson(res, 400, { ok: false, error: "Invalid contact id." });
          return true;
        }
        if (req.method === "GET") {
          const contact = svc.getContact(id);
          if (!contact) {
            sendJson(res, 404, { ok: false, code: "SHARED_BOT_NOT_FOUND", error: "Shared Bot contact not found." });
            return true;
          }
          const limit = Number(url.searchParams.get("limit") || 100) || 100;
          sendJson(res, 200, { ok: true, contact, messages: svc.listMessages(id, { limit }) });
          return true;
        }
        if (req.method === "POST") {
          const body = await readJsonBody(req, 48 * 1024);
          const result = await svc.sendMessage(id, {
            content: body?.content ?? body?.message ?? "",
            senderLabel: body?.senderLabel ?? "",
            waitMs: body?.waitMs ?? 25_000,
          });
          const statusCode = result.ok ? (result.pending ? 202 : 200) : result.code === "RATE_LIMITED" ? 429 : result.code === "BOT_SHARE_REVOKED" || result.code === "BOT_SHARE_EXPIRED" ? 403 : result.code === "PUBLIC_SHARING_BLOCKED" ? 409 : 502;
          sendJson(res, statusCode, result);
          return true;
        }
        sendJson(res, 405, { ok: false, error: "Method not allowed." });
        return true;
      }

      const itemMatch = pathname.match(/^\/api\/ui\/shared-bot-contacts\/([^/]+)$/);
      if (itemMatch) {
        const id = safeDecodeParam(itemMatch[1]);
        if (!id) {
          sendJson(res, 400, { ok: false, error: "Invalid contact id." });
          return true;
        }
        if (req.method === "GET") {
          const contact = svc.getContact(id);
          if (!contact) {
            sendJson(res, 404, { ok: false, code: "SHARED_BOT_NOT_FOUND", error: "Shared Bot contact not found." });
            return true;
          }
          sendJson(res, 200, { ok: true, contact });
          return true;
        }
        if (req.method === "PATCH") {
          const body = await readJsonBody(req, 8 * 1024);
          const updated = svc.updateContact(id, { note: body?.note });
          if (!updated) {
            sendJson(res, 404, { ok: false, code: "SHARED_BOT_NOT_FOUND", error: "Shared Bot contact not found." });
            return true;
          }
          sendJson(res, 200, { ok: true, contact: updated });
          return true;
        }
        if (req.method === "DELETE") {
          const deleted = svc.removeContact(id);
          if (!deleted) {
            sendJson(res, 404, { ok: false, code: "SHARED_BOT_NOT_FOUND", error: "Shared Bot contact not found." });
            return true;
          }
          sendJson(res, 200, { ok: true, deletedId: id });
          return true;
        }
        sendJson(res, 405, { ok: false, error: "Method not allowed." });
        return true;
      }

      sendJson(res, 404, { ok: false, error: "Not found." });
      return true;
    } catch (err) {
      sendJson(res, Number(err?.status) || 400, {
        ok: false,
        ...(err?.code ? { code: err.code } : {}),
        error: String(err?.message || "Shared Bot contact request failed."),
      });
      return true;
    }
  };
}
