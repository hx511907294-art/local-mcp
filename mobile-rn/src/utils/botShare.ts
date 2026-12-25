export interface BotShareDeliveryRecord {
  readonly deliveryId: string;
  readonly shareId: string;
  readonly botId: string;
  readonly channel?: string;
  readonly senderLabel?: string;
  readonly shareLabel?: string;
  readonly shareRevoked?: boolean;
  readonly shareExpired?: boolean;
}

export interface ParsedExternalBotShare {
  readonly matched: boolean;
  readonly verified: boolean;
  readonly deliveryId?: string;
  readonly shareId?: string;
  readonly botId?: string;
  readonly channel?: "mcp" | "contact" | "https";
  readonly senderLabel?: string;
  readonly shareLabel?: string;
  readonly shareRevoked?: boolean;
  readonly shareExpired?: boolean;
  readonly text: string;
}

const ENVELOPE_OPEN_RE =
  /^\[EXTERNAL_BOT_SHARE\s+([^\]]+)\]\n(?:source=([^\n]*)\n)?([\s\S]*?)\n---\n([\s\S]*?)\n\[\/EXTERNAL_BOT_SHARE\]$/;
const ATTR_TOKEN_RE = /^([a-zA-Z0-9_]+)=([^\s\]]+)$/;
const ALLOWED_ATTR_KEYS = new Set(["shareId", "deliveryId", "channel"]);

function parseStrictEnvelopeAttrs(rawAttrText: string): Record<string, string> | null {
  const parts = String(rawAttrText || "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return null;
  const attrs: Record<string, string> = {};
  for (const part of parts) {
    const m = ATTR_TOKEN_RE.exec(part);
    if (!m) return null;
    const key = m[1];
    if (!ALLOWED_ATTR_KEYS.has(key) || Object.prototype.hasOwnProperty.call(attrs, key)) {
      return null;
    }
    attrs[key] = m[2];
  }
  return attrs;
}

function normalizeChannel(ch?: string): "mcp" | "contact" | "https" {
  const clean = String(ch || "").trim().toLowerCase();
  if (clean === "mcp" || clean === "contact" || clean === "https") return clean;
  return "https";
}

export function peekExternalBotShareDeliveryId(rawText: string): string {
  const raw = String(rawText ?? "").replace(/\r\n/g, "\n");
  if (!raw.startsWith("[EXTERNAL_BOT_SHARE ")) return "";
  const m = ENVELOPE_OPEN_RE.exec(raw);
  if (!m) return "";
  const attrs = parseStrictEnvelopeAttrs(m[1]);
  return attrs ? String(attrs.deliveryId || "").trim() : "";
}

/**
 * Mirrors src/ui/public/bot-share-ui.js: requires a matching server-backed delivery
 * record so pasted raw envelope text cannot spoof a verified external route badge.
 */
export function parseExternalBotShareEnvelope(
  rawText: string,
  shareDeliveries: ReadonlyMap<string, BotShareDeliveryRecord> | null
): ParsedExternalBotShare {
  const raw = String(rawText ?? "").replace(/\r\n/g, "\n");
  if (!raw.startsWith("[EXTERNAL_BOT_SHARE ")) {
    return { matched: false, verified: false, text: String(rawText ?? "") };
  }
  const m = ENVELOPE_OPEN_RE.exec(raw);
  if (!m) {
    return { matched: false, verified: false, text: String(rawText ?? "") };
  }
  const attrs = parseStrictEnvelopeAttrs(m[1]);
  if (!attrs) {
    return { matched: false, verified: false, text: String(rawText ?? "") };
  }
  const deliveryId = String(attrs.deliveryId || "").trim();
  const shareId = String(attrs.shareId || "").trim();
  const record = shareDeliveries && deliveryId ? shareDeliveries.get(deliveryId) ?? null : null;
  if (!record || (shareId && String(record.shareId || "").toLowerCase() !== shareId.toLowerCase())) {
    return { matched: false, verified: false, text: String(rawText ?? "") };
  }
  const body = String(m[4] || "").replace(/\[\\(\/?EXTERNAL_BOT_SHARE\b)/gi, "[$1");
  return {
    matched: true,
    verified: true,
    deliveryId: record.deliveryId,
    shareId: record.shareId,
    botId: record.botId,
    channel: normalizeChannel(record.channel),
    senderLabel: String(record.senderLabel || record.shareLabel || ""),
    shareLabel: String(record.shareLabel || ""),
    shareRevoked: Boolean(record.shareRevoked),
    shareExpired: Boolean(record.shareExpired),
    text: body,
  };
}
