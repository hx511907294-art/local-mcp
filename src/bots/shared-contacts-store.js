import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { closeSync, constants as fsConstants, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, writeSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export const SHARED_CONTACT_STATUSES = Object.freeze([
  "active",
  "expired",
  "revoked",
  "blocked",
  "unreachable",
]);

export const SHARED_MESSAGE_TERMINAL_STATUSES = Object.freeze([
  "completed",
  "failed",
  "cancelled",
  "timed_out",
  "expired",
  "unverified",
]);

const DEFAULT_DB_FILE = "shared-bot-contacts.sqlite";
const DEFAULT_KEY_FILE = "shared-bot-contacts.key";

function tryChmod600(filePath) {
  if (process.platform === "win32") return;
  try {
    chmodSync(filePath, 0o600);
  } catch {}
}

function parseMasterKeyBuffer(rawBuf) {
  if (!Buffer.isBuffer(rawBuf) || rawBuf.length === 0) return null;
  if (rawBuf.length === 32) return Buffer.from(rawBuf);
  const text = rawBuf.toString("utf8").trim();
  if (!/^[A-Za-z0-9_-]{43}$/.test(text)) return null;
  const decoded = Buffer.from(text, "base64url");
  if (decoded.length !== 32 || decoded.toString("base64url") !== text) return null;
  return decoded;
}

function loadOrCreateMasterKey(dataDir, explicitKey = null) {
  if (Buffer.isBuffer(explicitKey) && explicitKey.length === 32) {
    return explicitKey;
  }
  if (!dataDir || dataDir === ":memory:") {
    return randomBytes(32);
  }
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const keyPath = path.join(dataDir, DEFAULT_KEY_FILE);
  if (existsSync(keyPath)) {
    const parsed = parseMasterKeyBuffer(readFileSync(keyPath));
    if (!parsed) {
      throw new Error("Shared bot contacts master key file is corrupted or invalid.");
    }
    tryChmod600(keyPath);
    return parsed;
  }
  const key = randomBytes(32);
  const encoded = Buffer.from(key.toString("base64url"), "utf8");
  const flags = fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY | (fsConstants.O_NOFOLLOW || 0);
  let fd = -1;
  try {
    fd = openSync(keyPath, flags, 0o600);
    writeSync(fd, encoded);
    fsyncSync(fd);
    closeSync(fd);
    fd = -1;
    tryChmod600(keyPath);
    return key;
  } catch (err) {
    if (fd >= 0) {
      try { closeSync(fd); } catch {}
    }
    if (err?.code === "EEXIST") {
      const parsed = parseMasterKeyBuffer(readFileSync(keyPath));
      if (!parsed) {
        throw new Error("Shared bot contacts master key file is corrupted or invalid.");
      }
      tryChmod600(keyPath);
      return parsed;
    }
    throw err;
  }
}

export function encryptShareToken(plainToken, masterKey) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", masterKey, iv, { authTagLength: 16 });
  const enc = Buffer.concat([cipher.update(String(plainToken), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString("base64url")}:${tag.toString("base64url")}:${enc.toString("base64url")}`;
}

export function decryptShareToken(payload, masterKey) {
  const parts = String(payload || "").split(":");
  if (parts.length !== 3) return "";
  try {
    const iv = Buffer.from(parts[0], "base64url");
    const tag = Buffer.from(parts[1], "base64url");
    const enc = Buffer.from(parts[2], "base64url");
    if (iv.length !== 12 || tag.length !== 16 || enc.length === 0) return "";
    const decipher = createDecipheriv("aes-256-gcm", masterKey, iv, { authTagLength: 16 });
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(enc), decipher.final()]).toString("utf8");
  } catch {
    return "";
  }
}

function hashTokenSha256(token) {
  return createHash("sha256").update(String(token || ""), "utf8").digest("hex");
}

function normalizeStatus(status, fallback = "active") {
  const clean = String(status || "").trim().toLowerCase();
  return SHARED_CONTACT_STATUSES.includes(clean) ? clean : fallback;
}

function sanitizeText(value, maxLen = 512) {
  return String(value ?? "").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, " ").trim().slice(0, maxLen);
}

export function createSharedBotContactsStore({
  dataDir = "",
  dbPath = "",
  masterKey = null,
  now = () => Date.now(),
} = {}) {
  const isMemory = dataDir === ":memory:" || dbPath === ":memory:";
  const resolvedDir = isMemory ? ":memory:" : String(dataDir || "").trim();
  if (!isMemory && !resolvedDir && !dbPath) {
    throw new Error("dataDir or dbPath is required for shared bot contacts store.");
  }
  if (!isMemory && resolvedDir) {
    mkdirSync(resolvedDir, { recursive: true, mode: 0o700 });
  }
  const resolvedDbPath = isMemory ? ":memory:" : dbPath || path.join(resolvedDir, DEFAULT_DB_FILE);
  const key = loadOrCreateMasterKey(isMemory ? ":memory:" : path.dirname(resolvedDbPath), masterKey);
  const db = new DatabaseSync(resolvedDbPath);
  if (!isMemory) {
    tryChmod600(resolvedDbPath);
    try { db.exec("PRAGMA journal_mode = WAL;"); } catch {}
  }
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS shared_bot_contacts (
      contact_id TEXT PRIMARY KEY,
      endpoint_origin TEXT NOT NULL,
      share_id TEXT NOT NULL,
      remote_bot_id TEXT NOT NULL DEFAULT '',
      name TEXT NOT NULL,
      avatar TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL DEFAULT '',
      share_label TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      token_enc TEXT NOT NULL,
      token_sha256 TEXT NOT NULL,
      scope TEXT NOT NULL DEFAULT 'message',
      status TEXT NOT NULL DEFAULT 'active',
      expires_at INTEGER NOT NULL DEFAULT 0,
      last_checked_at INTEGER NOT NULL DEFAULT 0,
      last_error TEXT NOT NULL DEFAULT '',
      last_message_at INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      UNIQUE(endpoint_origin, share_id)
    );
    CREATE INDEX IF NOT EXISTS idx_sbc_origin_bot ON shared_bot_contacts(endpoint_origin, remote_bot_id);
    CREATE INDEX IF NOT EXISTS idx_sbc_updated ON shared_bot_contacts(updated_at DESC);

    CREATE TABLE IF NOT EXISTS shared_bot_contact_messages (
      message_id TEXT PRIMARY KEY,
      contact_id TEXT NOT NULL,
      room_id TEXT NOT NULL DEFAULT '',
      remote_delivery_id TEXT NOT NULL DEFAULT '',
      content TEXT NOT NULL,
      reply_text TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'queued',
      error_code TEXT NOT NULL DEFAULT '',
      error_message TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      completed_at INTEGER,
      FOREIGN KEY (contact_id) REFERENCES shared_bot_contacts(contact_id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_sbm_contact_time ON shared_bot_contact_messages(contact_id, room_id, created_at ASC);
  `);

  function effectiveStatus(row, nowMs = now()) {
    const raw = normalizeStatus(row?.status, "active");
    const expiresAt = Number(row?.expires_at) || 0;
    if (raw === "active" && expiresAt > 0 && nowMs >= expiresAt) {
      return "expired";
    }
    return raw;
  }

  function toPublicContact(row, nowMs = now()) {
    if (!row) return null;
    const status = effectiveStatus(row, nowMs);
    let sourceHost = "";
    try {
      sourceHost = new URL(row.endpoint_origin).host;
    } catch {
      sourceHost = String(row.endpoint_origin || "");
    }
    return {
      contactId: row.contact_id,
      endpointOrigin: row.endpoint_origin,
      sourceHost,
      shareId: row.share_id,
      remoteBotId: row.remote_bot_id || "",
      name: row.name || row.remote_bot_id || "Shared Bot",
      avatar: row.avatar || "",
      description: row.description || "",
      shareLabel: row.share_label || "",
      note: row.note || "",
      scope: row.scope || "message",
      status,
      expiresAt: Number(row.expires_at) || 0,
      lastCheckedAt: Number(row.last_checked_at) || 0,
      lastError: row.last_error || "",
      lastMessageAt: Number(row.last_message_at) || 0,
      createdAt: Number(row.created_at) || 0,
      updatedAt: Number(row.updated_at) || 0,
    };
  }

  function toMessageDto(row) {
    if (!row) return null;
    return {
      messageId: row.message_id,
      contactId: row.contact_id,
      roomId: row.room_id || "",
      remoteDeliveryId: row.remote_delivery_id || "",
      content: row.content || "",
      replyText: row.reply_text || "",
      status: row.status || "queued",
      errorCode: row.error_code || "",
      errorMessage: row.error_message || "",
      createdAt: Number(row.created_at) || 0,
      updatedAt: Number(row.updated_at) || 0,
      completedAt: row.completed_at !== null && row.completed_at !== undefined ? Number(row.completed_at) : null,
    };
  }

  const stmtGetById = db.prepare("SELECT * FROM shared_bot_contacts WHERE contact_id = ?");
  const stmtFindByShare = db.prepare("SELECT * FROM shared_bot_contacts WHERE endpoint_origin = ? AND share_id = ? LIMIT 1");
  const stmtFindByRemoteBot = db.prepare(
    "SELECT * FROM shared_bot_contacts WHERE endpoint_origin = ? AND remote_bot_id = ? AND remote_bot_id != '' ORDER BY updated_at DESC LIMIT 1"
  );
  const stmtListAll = db.prepare(
    "SELECT * FROM shared_bot_contacts ORDER BY last_message_at DESC, updated_at DESC, contact_id ASC"
  );

  function listContacts() {
    const nowMs = now();
    return stmtListAll.all().map((row) => toPublicContact(row, nowMs));
  }

  function getContact(contactId) {
    const id = String(contactId || "").trim();
    if (!id) return null;
    return toPublicContact(stmtGetById.get(id), now());
  }

  function findByEndpointAndShare(endpointOrigin, shareId) {
    const origin = String(endpointOrigin || "").trim().toLowerCase();
    const sid = String(shareId || "").trim().toLowerCase();
    if (!origin || !sid) return null;
    return toPublicContact(stmtFindByShare.get(origin, sid), now());
  }

  function findByEndpointAndRemoteBot(endpointOrigin, remoteBotId) {
    const origin = String(endpointOrigin || "").trim().toLowerCase();
    const rbid = String(remoteBotId || "").trim();
    if (!origin || !rbid) return null;
    return toPublicContact(stmtFindByRemoteBot.get(origin, rbid), now());
  }

  function getContactSecret(contactId) {
    const id = String(contactId || "").trim();
    if (!id) return "";
    const row = stmtGetById.get(id);
    if (!row) return "";
    return decryptShareToken(row.token_enc, key);
  }

  function getContactCredentialStamp(contactId) {
    const id = String(contactId || "").trim();
    if (!id) return null;
    const row = stmtGetById.get(id);
    if (!row) return null;
    return { shareId: String(row.share_id || ""), tokenSha256: String(row.token_sha256 || "") };
  }

  function upsertContact({
    endpointOrigin,
    shareId,
    remoteBotId = "",
    name = "",
    avatar = "",
    description = "",
    shareLabel = "",
    note,
    shareToken,
    scope = "message",
    status = "active",
    expiresAt = 0,
    lastError = "",
  }) {
    const nowMs = now();
    const origin = String(endpointOrigin || "").trim().toLowerCase();
    const sid = String(shareId || "").trim().toLowerCase();
    const rbid = sanitizeText(remoteBotId, 128);
    const tokenStr = String(shareToken || "").trim();
    if (!origin || !sid || !tokenStr) {
      throw new Error("endpointOrigin, shareId, and shareToken are required.");
    }
    const tokenEnc = encryptShareToken(tokenStr, key);
    const tokenHash = hashTokenSha256(tokenStr);
    const safeName = sanitizeText(name, 120) || rbid || "Shared Bot";
    const safeAvatar = sanitizeText(avatar, 4096);
    const safeDesc = sanitizeText(description, 1000);
    const safeLabel = sanitizeText(shareLabel, 120);
    const safeNote = note !== undefined ? sanitizeText(note, 500) : undefined;
    const safeScope = String(scope || "message").trim().toLowerCase() === "message" ? "message" : "message";
    const safeStatus = normalizeStatus(status, "active");
    const safeExpires = Number.isFinite(Number(expiresAt)) && Number(expiresAt) > 0 ? Math.trunc(Number(expiresAt)) : 0;
    const safeErr = sanitizeText(lastError, 240);

    db.exec("BEGIN IMMEDIATE");
    try {
      let existing = stmtFindByShare.get(origin, sid);
      if (!existing && rbid) {
        existing = stmtFindByRemoteBot.get(origin, rbid);
      }
      if (existing) {
        db.prepare(`
          UPDATE shared_bot_contacts SET
            share_id = ?,
            remote_bot_id = ?,
            name = ?,
            avatar = ?,
            description = ?,
            share_label = ?,
            note = ?,
            token_enc = ?,
            token_sha256 = ?,
            scope = ?,
            status = ?,
            expires_at = ?,
            last_checked_at = ?,
            last_error = ?,
            updated_at = ?
          WHERE contact_id = ?
        `).run(
          sid,
          rbid || existing.remote_bot_id || "",
          safeName,
          safeAvatar,
          safeDesc,
          safeLabel,
          safeNote !== undefined ? safeNote : existing.note || "",
          tokenEnc,
          tokenHash,
          safeScope,
          safeStatus,
          safeExpires,
          nowMs,
          safeErr,
          nowMs,
          existing.contact_id
        );
        db.exec("COMMIT");
        return {
          created: false,
          updated: true,
          contact: getContact(existing.contact_id),
        };
      }
      const contactId = `sbc_${randomBytes(6).toString("hex")}`;
      db.prepare(`
        INSERT INTO shared_bot_contacts (
          contact_id, endpoint_origin, share_id, remote_bot_id,
          name, avatar, description, share_label, note,
          token_enc, token_sha256, scope, status,
          expires_at, last_checked_at, last_error, last_message_at,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
      `).run(
        contactId,
        origin,
        sid,
        rbid,
        safeName,
        safeAvatar,
        safeDesc,
        safeLabel,
        safeNote !== undefined ? safeNote : "",
        tokenEnc,
        tokenHash,
        safeScope,
        safeStatus,
        safeExpires,
        nowMs,
        safeErr,
        nowMs,
        nowMs
      );
      db.exec("COMMIT");
      return {
        created: true,
        updated: false,
        contact: getContact(contactId),
      };
    } catch (err) {
      try { db.exec("ROLLBACK"); } catch {}
      throw err;
    }
  }

  function updateContactMeta(contactId, patch = {}) {
    const existing = stmtGetById.get(String(contactId || "").trim());
    if (!existing) return null;
    const nowMs = now();
    const nextNote = patch.note !== undefined ? sanitizeText(patch.note, 500) : existing.note || "";
    db.prepare("UPDATE shared_bot_contacts SET note = ?, updated_at = ? WHERE contact_id = ?").run(
      nextNote,
      nowMs,
      existing.contact_id
    );
    return getContact(existing.contact_id);
  }

  function updateContactStatus(contactId, patch = {}) {
    const existing = stmtGetById.get(String(contactId || "").trim());
    if (!existing) return null;
    if (patch.expectedShareId && String(existing.share_id || "").toLowerCase() !== String(patch.expectedShareId).toLowerCase()) {
      return getContact(existing.contact_id);
    }
    if (patch.expectedTokenSha256 && String(existing.token_sha256 || "") !== String(patch.expectedTokenSha256)) {
      return getContact(existing.contact_id);
    }
    const nowMs = now();
    const nextStatus = patch.status !== undefined ? normalizeStatus(patch.status, existing.status) : existing.status;
    const nextErr = patch.lastError !== undefined ? sanitizeText(patch.lastError, 240) : existing.last_error || "";
    const nextChecked = patch.lastCheckedAt !== undefined ? Math.trunc(Number(patch.lastCheckedAt) || nowMs) : nowMs;
    const nextName = patch.name !== undefined && String(patch.name).trim() ? sanitizeText(patch.name, 120) : existing.name;
    const nextAvatar = patch.avatar !== undefined ? sanitizeText(patch.avatar, 4096) : existing.avatar || "";
    const nextDesc = patch.description !== undefined ? sanitizeText(patch.description, 1000) : existing.description || "";
    const nextLabel = patch.shareLabel !== undefined ? sanitizeText(patch.shareLabel, 120) : existing.share_label || "";
    const nextExpires =
      patch.expiresAt !== undefined && Number.isFinite(Number(patch.expiresAt)) && Number(patch.expiresAt) > 0
        ? Math.trunc(Number(patch.expiresAt))
        : Number(existing.expires_at) || 0;
    const nextLastMsg =
      patch.lastMessageAt !== undefined && Number.isFinite(Number(patch.lastMessageAt))
        ? Math.max(Number(existing.last_message_at) || 0, Math.trunc(Number(patch.lastMessageAt)))
        : Number(existing.last_message_at) || 0;
    db.prepare(`
      UPDATE shared_bot_contacts SET
        status = ?, last_error = ?, last_checked_at = ?,
        name = ?, avatar = ?, description = ?, share_label = ?,
        expires_at = ?, last_message_at = ?, updated_at = ?
      WHERE contact_id = ?
    `).run(
      nextStatus,
      nextErr,
      nextChecked,
      nextName,
      nextAvatar,
      nextDesc,
      nextLabel,
      nextExpires,
      nextLastMsg,
      nowMs,
      existing.contact_id
    );
    return getContact(existing.contact_id);
  }

  function deleteContact(contactId) {
    const id = String(contactId || "").trim();
    if (!id) return false;
    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare("DELETE FROM shared_bot_contact_messages WHERE contact_id = ?").run(id);
      const res = db.prepare("DELETE FROM shared_bot_contacts WHERE contact_id = ?").run(id);
      db.exec("COMMIT");
      return Number(res?.changes || 0) > 0;
    } catch (err) {
      try { db.exec("ROLLBACK"); } catch {}
      throw err;
    }
  }

  function createMessage({
    contactId,
    roomId = "",
    remoteDeliveryId = "",
    content = "",
    status = "queued",
  }) {
    const cid = String(contactId || "").trim();
    const existing = stmtGetById.get(cid);
    if (!existing) throw new Error("Shared bot contact not found.");
    const nowMs = now();
    const messageId = `sbm_${randomBytes(6).toString("hex")}`;
    const safeRoomId = sanitizeText(roomId, 128);
    const safeDeliveryId = sanitizeText(remoteDeliveryId, 128);
    const safeContent = String(content ?? "").slice(0, 8000);
    const safeStatus = sanitizeText(status, 32) || "queued";
    db.prepare(`
      INSERT INTO shared_bot_contact_messages (
        message_id, contact_id, room_id, remote_delivery_id,
        content, reply_text, status, error_code, error_message,
        created_at, updated_at, completed_at
      ) VALUES (?, ?, ?, ?, ?, '', ?, '', '', ?, ?, NULL)
    `).run(messageId, cid, safeRoomId, safeDeliveryId, safeContent, safeStatus, nowMs, nowMs);
    if (!safeRoomId) {
      db.prepare("UPDATE shared_bot_contacts SET last_message_at = ?, updated_at = ? WHERE contact_id = ?").run(
        nowMs,
        nowMs,
        cid
      );
    }
    return toMessageDto(db.prepare("SELECT * FROM shared_bot_contact_messages WHERE message_id = ?").get(messageId));
  }

  function getMessage(contactId, messageId) {
    const row = db
      .prepare("SELECT * FROM shared_bot_contact_messages WHERE contact_id = ? AND message_id = ?")
      .get(String(contactId || "").trim(), String(messageId || "").trim());
    return toMessageDto(row);
  }

  function updateMessage(contactId, messageId, patch = {}) {
    const cid = String(contactId || "").trim();
    const mid = String(messageId || "").trim();
    const existing = db
      .prepare("SELECT * FROM shared_bot_contact_messages WHERE contact_id = ? AND message_id = ?")
      .get(cid, mid);
    if (!existing) return null;
    const nowMs = now();
    const nextStatus = patch.status !== undefined ? sanitizeText(patch.status, 32) || existing.status : existing.status;
    const nextReply = patch.replyText !== undefined ? String(patch.replyText ?? "").slice(0, 64_000) : existing.reply_text || "";
    const nextDelivery = patch.remoteDeliveryId !== undefined ? sanitizeText(patch.remoteDeliveryId, 128) : existing.remote_delivery_id || "";
    const nextErrCode = patch.errorCode !== undefined ? sanitizeText(patch.errorCode, 64) : existing.error_code || "";
    const nextErrMsg = patch.errorMessage !== undefined ? sanitizeText(patch.errorMessage, 400) : existing.error_message || "";
    const isTerminal = SHARED_MESSAGE_TERMINAL_STATUSES.includes(nextStatus);
    const nextCompleted =
      patch.completedAt !== undefined
        ? patch.completedAt
        : isTerminal && existing.completed_at === null
        ? nowMs
        : existing.completed_at;
    db.prepare(`
      UPDATE shared_bot_contact_messages SET
        remote_delivery_id = ?, reply_text = ?, status = ?,
        error_code = ?, error_message = ?, updated_at = ?, completed_at = ?
      WHERE contact_id = ? AND message_id = ?
    `).run(nextDelivery, nextReply, nextStatus, nextErrCode, nextErrMsg, nowMs, nextCompleted, cid, mid);
    return getMessage(cid, mid);
  }

  function listMessages(contactId, { roomId = "", limit = 100 } = {}) {
    const cid = String(contactId || "").trim();
    const rid = String(roomId || "").trim();
    const safeLimit = Math.max(1, Math.min(500, Math.trunc(Number(limit) || 100)));
    const rows = db
      .prepare(`
        SELECT * FROM (
          SELECT * FROM shared_bot_contact_messages
          WHERE contact_id = ? AND room_id = ?
          ORDER BY created_at DESC, message_id DESC
          LIMIT ?
        ) ORDER BY created_at ASC, message_id ASC
      `)
      .all(cid, rid, safeLimit);
    return rows.map(toMessageDto);
  }

  function close() {
    try { db.close(); } catch {}
  }

  return {
    dbPath: resolvedDbPath,
    listContacts,
    getContact,
    findByEndpointAndShare,
    findByEndpointAndRemoteBot,
    getContactSecret,
    getContactCredentialStamp,
    upsertContact,
    updateContactMeta,
    updateContactStatus,
    deleteContact,
    createMessage,
    getMessage,
    updateMessage,
    listMessages,
    close,
  };
}
