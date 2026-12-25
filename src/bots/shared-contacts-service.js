import { randomUUID } from "node:crypto";
import { BOT_SHARE_MAX_MESSAGE_LENGTH, parseBotShareInput } from "./share-auth.js";

const TERMINAL_DELIVERY_STATUSES = new Set([
  "completed",
  "failed",
  "cancelled",
  "timed_out",
  "expired",
  "unverified",
]);
const ALLOWED_REMOTE_DELIVERY_STATUSES = new Set([
  "queued",
  "running",
  ...TERMINAL_DELIVERY_STATUSES,
]);

function normalizeRemoteDeliveryStatus(raw, fallback = "queued") {
  const clean = String(raw || "").trim().toLowerCase();
  return ALLOWED_REMOTE_DELIVERY_STATUSES.has(clean) ? clean : fallback;
}

function makeServiceError(message, code = "BOT_SHARE_UNAVAILABLE", status = 400) {
  const err = new Error(message);
  err.code = code;
  err.status = status;
  return err;
}

function classifyRemoteFailureStatus(res, { contact = null, nowMs = Date.now() } = {}) {
  const code = String(res?.data?.code || "").toUpperCase();
  const status = Number(res?.status || 0);
  if (code === "PUBLIC_SHARING_BLOCKED" || code === "BOT_PRIVACY_PENDING") {
    return { contactStatus: "blocked", errorCode: "PUBLIC_SHARING_BLOCKED", errorMessage: res?.data?.error || "Remote Bot sharing is temporarily blocked." };
  }
  if (code === "RATE_LIMITED" || status === 429) {
    return { contactStatus: null, errorCode: "RATE_LIMITED", errorMessage: res?.data?.error || "Rate limited by remote Bot host." };
  }
  if (code === "QUEUE_FULL") {
    return { contactStatus: null, errorCode: "QUEUE_FULL", errorMessage: res?.data?.error || "Remote Bot queue is full." };
  }
  if (status === 401 || status === 403) {
    const errText = String(res?.data?.error || "");
    const localExpired = Boolean(contact && Number(contact.expiresAt) > 0 && nowMs >= Number(contact.expiresAt));
    const isExpired =
      code === "BOT_SHARE_EXPIRED" ||
      localExpired ||
      (/expir/i.test(errText) && !/revok/i.test(errText));
    return {
      contactStatus: isExpired ? "expired" : "revoked",
      errorCode: isExpired ? "BOT_SHARE_EXPIRED" : "BOT_SHARE_REVOKED",
      errorMessage: errText || (isExpired ? "This shared Bot link has expired." : "This shared Bot link was revoked or is no longer authorized."),
    };
  }
  if (status === 404) {
    return {
      contactStatus: "revoked",
      errorCode: "BOT_SHARE_REVOKED",
      errorMessage: res?.data?.error || "This shared Bot link no longer exists.",
    };
  }
  return {
    contactStatus: "unreachable",
    errorCode: "SHARED_BOT_UNREACHABLE",
    errorMessage: res?.data?.error || `Remote Bot host returned HTTP ${status || "error"}.`,
  };
}

function normalizePreviewPayload(data, { endpointOrigin, shareId }) {
  const src = data?.preview && typeof data.preview === "object" ? data.preview : data || {};
  const rawStatus = String(src.status || "active").trim().toLowerCase();
  const status = ["active", "expired", "revoked", "blocked"].includes(rawStatus) ? rawStatus : "active";
  let sourceHost = "";
  try {
    sourceHost = new URL(endpointOrigin).host;
  } catch {
    sourceHost = endpointOrigin;
  }
  return {
    endpointOrigin,
    sourceHost,
    shareId: String(src.shareId || shareId).toLowerCase(),
    remoteBotId: String(src.botId || "").trim().slice(0, 128),
    name: String(src.name || src.botId || "Shared Bot").trim().slice(0, 120),
    avatar: String(src.avatar || "").trim().slice(0, 4096),
    description: String(src.description || "").trim().slice(0, 1000),
    shareLabel: String(src.label || "").trim().slice(0, 120),
    scope: String(src.scope || "message").trim().toLowerCase() || "message",
    status,
    expiresAt: Number.isFinite(Number(src.expiresAt)) && Number(src.expiresAt) > 0 ? Math.trunc(Number(src.expiresAt)) : 0,
  };
}

export function createSharedBotContactsService({
  store,
  client,
  audit = null,
  now = () => Date.now(),
  onUpdate = null,
  removeFromRooms = null,
  getDefaultSenderLabel = () => "LocalMCP Contact",
} = {}) {
  function emitUpdate() {
    try { onUpdate?.(); } catch {}
  }

  function recordAudit(entry) {
    try { audit?.record?.(entry); } catch {}
  }

  function listContacts() {
    return store.listContacts();
  }

  function getContact(contactId) {
    return store.getContact(contactId);
  }

  function listMessages(contactId, opts = {}) {
    return store.listMessages(contactId, opts);
  }

  async function inspectRemotePreview(parsed) {
    const res = await client.fetchPreview({
      endpointOrigin: parsed.endpointOrigin,
      shareId: parsed.shareId,
      timeoutMs: 10_000,
    });
    if (res.status === 404) {
      throw makeServiceError("Shared Bot link was not found.", "BOT_SHARE_UNAVAILABLE", 404);
    }
    if (!res.ok || !res.data?.ok) {
      const mapped = classifyRemoteFailureStatus(res);
      throw makeServiceError(mapped.errorMessage, mapped.errorCode, res.status || 502);
    }
    return normalizePreviewPayload(res.data, parsed);
  }

  async function previewShare({ input = "", endpointOrigin = "", shareToken = "" } = {}) {
    const parsed = parseBotShareInput(input, { endpointOrigin, shareToken });
    const preview = await inspectRemotePreview(parsed);
    const existingByShare = store.findByEndpointAndShare(parsed.endpointOrigin, parsed.shareId);
    const existingByBot = !existingByShare && preview.remoteBotId
      ? store.findByEndpointAndRemoteBot(parsed.endpointOrigin, preview.remoteBotId)
      : null;
    const existing = existingByShare || existingByBot;
    return {
      ok: true,
      preview,
      alreadyAdded: Boolean(existing),
      existingContactId: existing?.contactId || "",
      willUpdateExisting: Boolean(existing),
    };
  }

  async function addContact({ input = "", endpointOrigin = "", shareToken = "", note } = {}) {
    const parsed = parseBotShareInput(input, { endpointOrigin, shareToken });
    const preview = await inspectRemotePreview(parsed);
    if (preview.status === "revoked") {
      throw makeServiceError("This shared Bot link has already been revoked.", "BOT_SHARE_REVOKED", 403);
    }
    if (preview.status === "expired" || (preview.expiresAt > 0 && now() >= preview.expiresAt)) {
      throw makeServiceError("This shared Bot link has expired.", "BOT_SHARE_EXPIRED", 403);
    }
    if (preview.status === "blocked") {
      throw makeServiceError("Remote Bot sharing is temporarily blocked.", "PUBLIC_SHARING_BLOCKED", 409);
    }
    const result = store.upsertContact({
      endpointOrigin: parsed.endpointOrigin,
      shareId: parsed.shareId,
      remoteBotId: preview.remoteBotId,
      name: preview.name,
      avatar: preview.avatar,
      description: preview.description,
      shareLabel: preview.shareLabel,
      note,
      shareToken: parsed.shareToken,
      scope: preview.scope,
      status: "active",
      expiresAt: preview.expiresAt,
      lastError: "",
    });
    recordAudit({
      tool: "shared_bot_contact_add",
      ok: true,
      authKind: "ui-session",
      contactId: result.contact.contactId,
      shareId: parsed.shareId,
      botId: preview.remoteBotId,
      channel: "contact",
    });
    emitUpdate();
    return {
      ok: true,
      created: result.created,
      updated: result.updated,
      contact: result.contact,
    };
  }

  function updateContact(contactId, patch = {}) {
    const updated = store.updateContactMeta(contactId, patch);
    if (!updated) return null;
    emitUpdate();
    return updated;
  }

  async function refreshContact(contactId) {
    const current = store.getContact(contactId);
    if (!current) {
      throw makeServiceError("Shared Bot contact not found.", "SHARED_BOT_NOT_FOUND", 404);
    }
    const stamp = store.getContactCredentialStamp?.(current.contactId) || null;
    const isStampCurrent = () => {
      if (!stamp) return Boolean(store.getContact(current.contactId));
      const liveStamp = store.getContactCredentialStamp?.(current.contactId);
      return Boolean(liveStamp && liveStamp.shareId === stamp.shareId && liveStamp.tokenSha256 === stamp.tokenSha256);
    };
    const stampGuard = stamp ? { expectedShareId: stamp.shareId, expectedTokenSha256: stamp.tokenSha256 } : {};
    try {
      const res = await client.fetchPreview({
        endpointOrigin: current.endpointOrigin,
        shareId: current.shareId,
        timeoutMs: 10_000,
      });
      // Re-check existence and credential stamp after await to avoid resurrecting a deleted contact or clobbering a renewed link.
      if (!store.getContact(current.contactId)) {
        throw makeServiceError("Shared Bot contact not found.", "SHARED_BOT_NOT_FOUND", 404);
      }
      if (!isStampCurrent()) {
        return { ok: true, contact: store.getContact(current.contactId) };
      }
      if (!res.ok || !res.data?.ok) {
        const mapped = classifyRemoteFailureStatus(res, { contact: current, nowMs: now() });
        const updated = store.updateContactStatus(current.contactId, {
          ...stampGuard,
          status: mapped.contactStatus || current.status,
          lastError: mapped.errorMessage,
          lastCheckedAt: now(),
        });
        emitUpdate();
        return { ok: true, contact: updated };
      }
      const preview = normalizePreviewPayload(res.data, {
        endpointOrigin: current.endpointOrigin,
        shareId: current.shareId,
      });
      const updated = store.updateContactStatus(current.contactId, {
        ...stampGuard,
        status: preview.expiresAt > 0 && now() >= preview.expiresAt && preview.status === "active"
          ? "expired"
          : preview.status,
        lastError: "",
        lastCheckedAt: now(),
        name: preview.name,
        avatar: preview.avatar,
        description: preview.description,
        shareLabel: preview.shareLabel,
        expiresAt: preview.expiresAt,
      });
      emitUpdate();
      return { ok: true, contact: updated };
    } catch (err) {
      if (err?.code === "SHARED_BOT_NOT_FOUND") throw err;
      if (!store.getContact(current.contactId)) {
        throw makeServiceError("Shared Bot contact not found.", "SHARED_BOT_NOT_FOUND", 404);
      }
      if (!isStampCurrent()) {
        return { ok: true, contact: store.getContact(current.contactId) };
      }
      const updated = store.updateContactStatus(current.contactId, {
        ...stampGuard,
        status: "unreachable",
        lastError: String(err?.message || "Unable to reach shared Bot host."),
        lastCheckedAt: now(),
      });
      emitUpdate();
      return { ok: true, contact: updated };
    }
  }

  function removeContact(contactId) {
    const existing = store.getContact(contactId);
    if (!existing) return false;
    try { removeFromRooms?.(existing.contactId); } catch {}
    const deleted = store.deleteContact(existing.contactId);
    if (deleted) {
      recordAudit({
        tool: "shared_bot_contact_remove",
        ok: true,
        authKind: "ui-session",
        contactId: existing.contactId,
        shareId: existing.shareId,
        botId: existing.remoteBotId,
        channel: "contact",
      });
      emitUpdate();
    }
    return deleted;
  }

  async function sendMessage(
    contactId,
    { content = "", senderLabel = "", waitMs = 25_000, roomId = "", deliveryId = "" } = {}
  ) {
    const contact = store.getContact(contactId);
    if (!contact) {
      throw makeServiceError("Shared Bot contact not found.", "SHARED_BOT_NOT_FOUND", 404);
    }
    const text = String(content ?? "").trim();
    if (!text) {
      throw makeServiceError("Message content cannot be empty.", "INVALID_ARGUMENTS", 400);
    }
    if (text.length > BOT_SHARE_MAX_MESSAGE_LENGTH) {
      throw makeServiceError(`Message exceeds ${BOT_SHARE_MAX_MESSAGE_LENGTH} characters.`, "INVALID_ARGUMENTS", 400);
    }
    if (contact.status === "revoked") {
      throw makeServiceError("This shared Bot link has been revoked.", "BOT_SHARE_REVOKED", 403);
    }
    if (contact.status === "blocked") {
      throw makeServiceError("Remote Bot sharing is temporarily blocked.", "PUBLIC_SHARING_BLOCKED", 409);
    }
    if (contact.status === "expired" || (contact.expiresAt > 0 && now() >= contact.expiresAt)) {
      store.updateContactStatus(contact.contactId, {
        status: "expired",
        lastError: "This shared Bot link has expired.",
        lastCheckedAt: now(),
      });
      emitUpdate();
      throw makeServiceError("This shared Bot link has expired.", "BOT_SHARE_EXPIRED", 403);
    }
    const stamp = store.getContactCredentialStamp?.(contact.contactId) || null;
    const isStampCurrent = () => {
      if (!stamp) return Boolean(store.getContact(contact.contactId));
      const liveStamp = store.getContactCredentialStamp?.(contact.contactId);
      return Boolean(liveStamp && liveStamp.shareId === stamp.shareId && liveStamp.tokenSha256 === stamp.tokenSha256);
    };
    const stampGuard = stamp ? { expectedShareId: stamp.shareId, expectedTokenSha256: stamp.tokenSha256 } : {};
    const secret = store.getContactSecret(contact.contactId);
    if (!secret) {
      store.updateContactStatus(contact.contactId, {
        ...stampGuard,
        status: "revoked",
        lastError: "Stored share credential could not be decrypted.",
        lastCheckedAt: now(),
      });
      emitUpdate();
      throw makeServiceError("Stored share credential is unavailable.", "BOT_SHARE_REVOKED", 403);
    }

    const remoteDeliveryId = String(deliveryId || `sbd_${randomUUID()}`).slice(0, 128);
    const localMsg = store.createMessage({
      contactId: contact.contactId,
      roomId,
      remoteDeliveryId,
      content: text,
      status: "queued",
    });
    const effectiveSender = String(senderLabel || getDefaultSenderLabel() || "LocalMCP Contact").trim().slice(0, 80);

    let res;
    try {
      res = await client.postMessage({
        endpointOrigin: contact.endpointOrigin,
        shareId: contact.shareId,
        shareToken: secret,
        content: text,
        senderLabel: effectiveSender,
        deliveryId: remoteDeliveryId,
        waitMs,
        channel: "contact",
        timeoutMs: Math.max(12_000, Number(waitMs || 0) + 10_000),
      });
    } catch (err) {
      const stillThere = store.getContact(contact.contactId);
      if (stillThere) {
        const errCode = String(err?.code || "SHARED_BOT_UNREACHABLE");
        const errMsg = String(err?.message || "Unable to reach shared Bot host.");
        store.updateMessage(contact.contactId, localMsg.messageId, {
          status: "failed",
          errorCode: errCode,
          errorMessage: errMsg,
        });
        const nextStatus = errCode === "SHARED_BOT_SSRF_BLOCKED" || errCode === "SHARED_BOT_REDIRECT_BLOCKED"
          ? "blocked"
          : "unreachable";
        if (isStampCurrent()) {
          store.updateContactStatus(contact.contactId, {
            ...stampGuard,
            status: nextStatus,
            lastError: errMsg,
            lastCheckedAt: now(),
          });
          emitUpdate();
        }
      }
      recordAudit({
        tool: "shared_bot_contact_send",
        ok: false,
        authKind: "ui-session",
        contactId: contact.contactId,
        shareId: contact.shareId,
        botId: contact.remoteBotId,
        deliveryId: remoteDeliveryId,
        channel: "contact",
        errorCode: String(err?.code || "SHARED_BOT_UNREACHABLE"),
      });
      throw err;
    }

    // Re-check contact existence after await so delete wins over in-flight responses.
    if (!store.getContact(contact.contactId)) {
      throw makeServiceError("Shared Bot contact not found.", "SHARED_BOT_NOT_FOUND", 404);
    }

    if (!res.ok) {
      const mapped = classifyRemoteFailureStatus(res, { contact, nowMs: now() });
      const updatedMsg = store.updateMessage(contact.contactId, localMsg.messageId, {
        status: "failed",
        errorCode: mapped.errorCode,
        errorMessage: mapped.errorMessage,
      });
      const updatedContact = mapped.contactStatus && isStampCurrent()
        ? store.updateContactStatus(contact.contactId, {
            ...stampGuard,
            status: mapped.contactStatus,
            lastError: mapped.errorMessage,
            lastCheckedAt: now(),
          })
        : store.getContact(contact.contactId);
      emitUpdate();
      recordAudit({
        tool: "shared_bot_contact_send",
        ok: false,
        authKind: "ui-session",
        contactId: contact.contactId,
        shareId: contact.shareId,
        botId: contact.remoteBotId,
        deliveryId: remoteDeliveryId,
        channel: "contact",
        errorCode: mapped.errorCode,
        statusCode: res.status,
      });
      return {
        ok: false,
        pending: false,
        code: mapped.errorCode,
        error: mapped.errorMessage,
        contact: updatedContact,
        message: updatedMsg,
      };
    }

    const payload = res.data || {};
    const remoteStatus = normalizeRemoteDeliveryStatus(payload.status, "queued");
    const replyText = String(payload.replyText ?? payload.reply ?? "").trim();
    const remoteErr = String(payload.error || "").trim();
    const isTerminal = TERMINAL_DELIVERY_STATUSES.has(remoteStatus);
    const updatedMsg = store.updateMessage(contact.contactId, localMsg.messageId, {
      remoteDeliveryId: String(payload.deliveryId || remoteDeliveryId),
      status: remoteStatus,
      replyText,
      errorCode: remoteStatus !== "completed" && isTerminal ? "BOT_SHARE_UNAVAILABLE" : "",
      errorMessage: remoteStatus !== "completed" && isTerminal ? remoteErr : "",
    });
    const updatedContact = isStampCurrent()
      ? store.updateContactStatus(contact.contactId, {
          ...stampGuard,
          status: "active",
          lastError: "",
          lastCheckedAt: now(),
          ...(!roomId ? { lastMessageAt: now() } : {}),
        })
      : store.getContact(contact.contactId);
    emitUpdate();
    recordAudit({
      tool: "shared_bot_contact_send",
      ok: true,
      authKind: "ui-session",
      contactId: contact.contactId,
      shareId: contact.shareId,
      botId: contact.remoteBotId,
      deliveryId: String(payload.deliveryId || remoteDeliveryId),
      channel: "contact",
    });
    return {
      ok: true,
      pending: !isTerminal,
      contact: updatedContact,
      message: updatedMsg,
    };
  }

  async function pollMessage(contactId, messageId) {
    const contact = store.getContact(contactId);
    if (!contact) {
      throw makeServiceError("Shared Bot contact not found.", "SHARED_BOT_NOT_FOUND", 404);
    }
    const existingMsg = store.getMessage(contact.contactId, messageId);
    if (!existingMsg) {
      throw makeServiceError("Message not found.", "SHARED_BOT_NOT_FOUND", 404);
    }
    if (TERMINAL_DELIVERY_STATUSES.has(String(existingMsg.status || "").toLowerCase())) {
      return { ok: true, pending: false, contact, message: existingMsg };
    }
    if (!existingMsg.remoteDeliveryId) {
      return { ok: true, pending: false, contact, message: existingMsg };
    }
    const stamp = store.getContactCredentialStamp?.(contact.contactId) || null;
    const isStampCurrent = () => {
      if (!stamp) return Boolean(store.getContact(contact.contactId));
      const liveStamp = store.getContactCredentialStamp?.(contact.contactId);
      return Boolean(liveStamp && liveStamp.shareId === stamp.shareId && liveStamp.tokenSha256 === stamp.tokenSha256);
    };
    const stampGuard = stamp ? { expectedShareId: stamp.shareId, expectedTokenSha256: stamp.tokenSha256 } : {};
    const secret = store.getContactSecret(contact.contactId);
    if (!secret) {
      throw makeServiceError("Stored share credential is unavailable.", "BOT_SHARE_REVOKED", 403);
    }
    let res;
    try {
      res = await client.fetchDelivery({
        endpointOrigin: contact.endpointOrigin,
        shareId: contact.shareId,
        shareToken: secret,
        deliveryId: existingMsg.remoteDeliveryId,
        timeoutMs: 10_000,
      });
    } catch {
      return { ok: true, pending: true, contact: store.getContact(contact.contactId) || contact, message: existingMsg };
    }
    if (!store.getContact(contact.contactId)) {
      throw makeServiceError("Shared Bot contact not found.", "SHARED_BOT_NOT_FOUND", 404);
    }
    if (!isStampCurrent()) {
      return { ok: true, pending: false, contact: store.getContact(contact.contactId), message: existingMsg };
    }
    if (!res.ok) {
      const mapped = classifyRemoteFailureStatus(res, { contact, nowMs: now() });
      if (mapped.contactStatus === "revoked" || mapped.contactStatus === "expired") {
        const updatedMsg = store.updateMessage(contact.contactId, existingMsg.messageId, {
          status: "failed",
          errorCode: mapped.errorCode,
          errorMessage: mapped.errorMessage,
        });
        const updatedContact = store.updateContactStatus(contact.contactId, {
          ...stampGuard,
          status: mapped.contactStatus,
          lastError: mapped.errorMessage,
          lastCheckedAt: now(),
        });
        emitUpdate();
        return { ok: false, pending: false, code: mapped.errorCode, error: mapped.errorMessage, contact: updatedContact, message: updatedMsg };
      }
      return { ok: true, pending: true, contact, message: existingMsg };
    }
    const payload = res.data || {};
    const remoteStatus = normalizeRemoteDeliveryStatus(payload.status, existingMsg.status || "queued");
    const isTerminal = TERMINAL_DELIVERY_STATUSES.has(remoteStatus);
    const updatedMsg = store.updateMessage(contact.contactId, existingMsg.messageId, {
      status: remoteStatus,
      replyText: String(payload.replyText ?? payload.reply ?? existingMsg.replyText ?? "").trim(),
      errorMessage: remoteStatus !== "completed" && isTerminal ? String(payload.error || "") : "",
    });
    if (isTerminal) emitUpdate();
    return {
      ok: true,
      pending: !isTerminal,
      contact: store.getContact(contact.contactId),
      message: updatedMsg,
    };
  }

  function close() {
    store?.close?.();
  }

  return {
    listContacts,
    getContact,
    listMessages,
    previewShare,
    addContact,
    updateContact,
    refreshContact,
    removeContact,
    sendMessage,
    pollMessage,
    close,
  };
}
