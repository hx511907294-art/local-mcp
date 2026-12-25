const ENVELOPE_OPEN_RE = /^\[EXTERNAL_BOT_SHARE\s+([^\]]+)\]\n(?:source=([^\n]*)\n)?([\s\S]*?)\n---\n([\s\S]*?)\n\[\/EXTERNAL_BOT_SHARE\]$/;
const ATTR_TOKEN_RE = /^([a-zA-Z0-9_]+)=([^\s\]]+)$/;
const ALLOWED_ATTR_KEYS = new Set(["shareId", "deliveryId", "channel"]);

function parseStrictEnvelopeAttrs(rawAttrText) {
  const parts = String(rawAttrText || "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return null;
  const attrs = {};
  for (const part of parts) {
    const m = ATTR_TOKEN_RE.exec(part);
    if (!m) return null;
    const key = m[1];
    if (!ALLOWED_ATTR_KEYS.has(key) || Object.hasOwn(attrs, key)) {
      return null;
    }
    attrs[key] = m[2];
  }
  return attrs;
}

export function peekExternalBotShareDeliveryId(rawText) {
  const raw = String(rawText ?? "").replace(/\r\n/g, "\n");
  if (!raw.startsWith("[EXTERNAL_BOT_SHARE ")) return "";
  const m = ENVELOPE_OPEN_RE.exec(raw);
  if (!m) return "";
  const attrs = parseStrictEnvelopeAttrs(m[1]);
  return attrs ? String(attrs.deliveryId || "").trim() : "";
}

function normalizeChannel(ch) {
  const clean = String(ch || "").trim().toLowerCase();
  if (clean === "mcp" || clean === "contact" || clean === "https") return clean;
  return "https";
}

function channelLabel(ch, copy = {}) {
  const norm = normalizeChannel(ch);
  if (norm === "mcp") return copy.botShareChannelMcp || "External MCP";
  if (norm === "contact") return copy.botShareChannelContact || "LocalMCP Contact";
  return copy.botShareChannelHttps || "HTTPS";
}

function formatExpiryText(ts) {
  const n = Number(ts);
  if (!Number.isFinite(n) || n <= 0) return "";
  try {
    return new Date(n).toLocaleString();
  } catch {
    return "";
  }
}

export function parseExternalBotShareEnvelope(rawText, shareDeliveries = null) {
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
  const map = shareDeliveries instanceof Map ? shareDeliveries : null;
  const record = map && deliveryId ? map.get(deliveryId) || null : null;
  if (!record || (shareId && String(record.shareId || "").toLowerCase() !== shareId.toLowerCase())) {
    // Require server-backed verification so raw pasted text cannot spoof an external badge.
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
    senderLabel: String(record.senderLabel || record.shareLabel || "Web Bot"),
    shareLabel: String(record.shareLabel || ""),
    shareRevoked: Boolean(record.shareRevoked),
    shareExpired: Boolean(record.shareExpired),
    text: body,
  };
}

export function renderExternalShareRouteHeaderMarkup(parsed, { botName = "Bot", copy = {}, esc, icons = {} } = {}) {
  if (!parsed?.matched || !parsed?.verified) return "";
  const chText = channelLabel(parsed.channel, copy);
  const srcText = String(parsed.senderLabel || parsed.shareLabel || "Web Bot").trim();
  const targetText = String(botName || parsed.botId || "Bot").trim();
  const prefix = copy.botShareExternalInbound || "External";
  const canRevoke = !parsed.shareRevoked && !parsed.shareExpired && parsed.shareId && parsed.botId;
  return `
    <div class="bot-share-route-bar" data-share-id="${esc(parsed.shareId)}" data-delivery-id="${esc(parsed.deliveryId)}">
      <span class="bot-share-route-badge">${icons.globe || icons.link || ""}<span>${esc(prefix)}</span></span>
      <span class="bot-share-route-path"><strong>${esc(srcText)}</strong><span class="bot-share-route-arrow" aria-hidden="true">-&gt;</span><span>${esc(targetText)}</span></span>
      <span class="bot-share-route-channel">${esc(chText)}</span>
      <span class="bot-share-route-actions">
        <button type="button" class="bot-share-route-btn" data-action="open-bot-share-modal" data-bot-id="${esc(parsed.botId)}">${esc(copy.botShareViewAction || "Manage")}</button>
        ${
          canRevoke
            ? `<button type="button" class="bot-share-route-btn is-danger" data-action="bot-share-revoke" data-bot-id="${esc(parsed.botId)}" data-share-id="${esc(parsed.shareId)}">${esc(copy.botShareQuickRevoke || "Revoke")}</button>`
            : `<span class="bot-share-route-state">${esc(parsed.shareRevoked ? copy.botShareRevoked || "Revoked" : copy.botShareExpired || "Expired")}</span>`
        }
      </span>
    </div>
  `;
}

export function renderBotShareModalMarkup({
  modal,
  copy = {},
  esc,
  icons = {},
} = {}) {
  if (!modal) return "";
  const c = copy;
  const botName = String(modal.botName || modal.botId || "Bot");
  const shares = Array.isArray(modal.shares) ? modal.shares : [];
  const created = modal.createdShare || null;
  const blocked = Boolean(modal.publicSharingBlocked);
  const saving = Boolean(modal.saving);
  const errMsg = String(modal.error || "").trim();
  const labelVal = String(modal.labelDraft || "");
  const ttlHours = Number(modal.ttlHoursDraft || 168) || 168;
  const rateVal = Number(modal.rateLimitDraft || 30) || 30;
  const riskChecked = Boolean(modal.riskAcceptedDraft);

  const createdHtml = created
    ? `
      <div class="bot-share-created-card" role="status">
        <div class="bot-share-created-title">${esc(c.botShareCreatedOnce || "Share token issued (shown once)")}</div>
        ${
          created.shareUri
            ? `
          <div class="field-group">
            <label class="field-label" for="bot-share-created-uri">${esc(c.botShareCopyInviteLink || "LocalMCP Share Link")}</label>
            <div class="bot-share-copy-row">
              <input id="bot-share-created-uri" class="field-input" type="text" readonly value="${esc(created.shareUri)}" />
              <button type="button" class="btn btn-compact btn-gold" data-action="copy-raw" data-copy="${esc(created.shareUri)}">${icons.copy || ""}<span>${esc(c.copyBtn || "Copy")}</span></button>
            </div>
          </div>`
            : ""
        }
        <div class="field-group">
          <label class="field-label" for="bot-share-created-token">${esc(c.botShareCopyToken || "Share Token")}</label>
          <div class="bot-share-copy-row">
            <input id="bot-share-created-token" class="field-input" type="text" readonly value="${esc(created.shareToken || "")}" />
            <button type="button" class="btn btn-compact${created.shareUri ? "" : " btn-gold"}" data-action="copy-raw" data-copy="${esc(created.shareToken || "")}">${icons.copy || ""}<span>${esc(c.copyBtn || "Copy")}</span></button>
          </div>
        </div>
        ${
          created.mcpQueryUrl
            ? `
          <div class="field-group">
            <label class="field-label" for="bot-share-created-mcp">${esc(c.botShareCopyMcp || "MCP URL")}</label>
            <div class="bot-share-copy-row">
              <input id="bot-share-created-mcp" class="field-input" type="text" readonly value="${esc(created.mcpQueryUrl)}" />
              <button type="button" class="btn btn-compact" data-action="copy-raw" data-copy="${esc(created.mcpQueryUrl)}">${icons.copy || ""}<span>${esc(c.copyBtn || "Copy")}</span></button>
            </div>
          </div>`
            : ""
        }
        ${
          created.previewUrl
            ? `
          <div class="field-group">
            <label class="field-label" for="bot-share-created-preview">${esc(c.botShareCopyPreview || "Preview URL")}</label>
            <div class="bot-share-copy-row">
              <input id="bot-share-created-preview" class="field-input" type="text" readonly value="${esc(created.previewUrl)}" />
              <button type="button" class="btn btn-compact" data-action="copy-raw" data-copy="${esc(created.previewUrl)}">${icons.copy || ""}<span>${esc(c.copyBtn || "Copy")}</span></button>
            </div>
          </div>`
            : ""
        }
      </div>
    `
    : "";

  const listHtml = shares.length
    ? shares
        .map((item) => {
          const st = String(item.status || (item.revokedAt ? "revoked" : item.expiresAt <= Date.now() ? "expired" : "active"));
          const stLabel = st === "revoked" ? c.botShareRevoked || "Revoked" : st === "expired" ? c.botShareExpired || "Expired" : c.botShareActive || "Active";
          const expText = formatExpiryText(item.expiresAt);
          return `
            <div class="bot-share-item${st !== "active" ? " is-inactive" : ""}" data-share-id="${esc(item.shareId)}">
              <div class="bot-share-item-main">
                <div class="bot-share-item-title">${esc(item.label || item.shareId.slice(0, 8))} <span class="bot-share-status-pill is-${esc(st)}">${esc(stLabel)}</span></div>
                <div class="bot-share-item-meta">${esc(expText)}${Number(item.rateLimitPerHour) ? ` · ${esc(String(item.rateLimitPerHour))}/h` : ""}${Number(item.useCount) ? ` · ${esc(String(item.useCount))}x` : ""}</div>
              </div>
              <div class="bot-share-item-actions">
                ${item.previewUrl ? `<button type="button" class="btn btn-compact" data-action="copy-raw" data-copy="${esc(item.previewUrl)}">${icons.copy || ""}</button>` : ""}
                ${
                  st === "active"
                    ? `<button type="button" class="btn btn-compact bp-danger-outline-btn" data-action="bot-share-revoke" data-bot-id="${esc(modal.botId)}" data-share-id="${esc(item.shareId)}" ${saving ? "disabled" : ""}>${esc(c.botShareRevokeBtn || "Revoke")}</button>`
                    : ""
                }
              </div>
            </div>
          `;
        })
        .join("")
    : `<div class="bot-share-empty">${esc(c.botShareEmpty || "No active shares yet.")}</div>`;

  return `
    <div class="modal-backdrop" data-action="close-modals">
      <div class="modal-card room-modal-card bot-share-modal-card" id="bot-share-modal" data-stop-prop="1" role="dialog" aria-modal="true" aria-label="${esc(c.botShareTitle || "Share Bot")}">
        <div class="modal-head hg-hatch">
          <div class="modal-head-left">
            <h3 class="modal-title">${esc(c.botShareTitle || "Share Bot")} · ${esc(botName)}</h3>
          </div>
          <button type="button" class="btn btn-icon btn-compact" data-action="close-modals" aria-label="${esc(c.cancelBtn || "Cancel")}" ${saving ? "disabled" : ""}>${icons.close || "×"}</button>
        </div>
        <div class="modal-body bot-share-modal-body">
          ${blocked ? `<div class="bot-share-alert is-blocked" role="alert">${esc(c.botShareBlockedPrivacy || "Sharing is blocked until pending private memory tasks are recovered.")}</div>` : ""}
          ${errMsg ? `<div class="bot-share-alert is-error" role="alert">${esc(errMsg)}</div>` : ""}
          ${createdHtml}
          <form id="bot-share-create-form" class="bot-share-form">
            <div class="field-group">
              <label class="field-label" for="bot-share-label">${esc(c.botShareLabel || "Source label")}</label>
              <input id="bot-share-label" name="label" class="field-input" type="text" maxlength="80" value="${esc(labelVal)}" placeholder="${esc(c.botShareLabelPlaceholder || "e.g. Web Bot / Partner Agent")}" ${saving || blocked ? "disabled" : ""} />
            </div>
            <div class="bot-share-form-grid">
              <div class="field-group">
                <label class="field-label" for="bot-share-ttl">${esc(c.botShareExpiry || "Expiry")}</label>
                <select id="bot-share-ttl" name="ttlHours" class="field-input" ${saving || blocked ? "disabled" : ""}>
                  <option value="24"${ttlHours === 24 ? " selected" : ""}>24h</option>
                  <option value="168"${ttlHours === 168 ? " selected" : ""}>7d</option>
                  <option value="720"${ttlHours === 720 ? " selected" : ""}>30d</option>
                </select>
              </div>
              <div class="field-group">
                <label class="field-label" for="bot-share-rate">${esc(c.botShareRateLimit || "Hourly limit")}</label>
                <input id="bot-share-rate" name="rateLimitPerHour" class="field-input" type="number" min="1" max="600" value="${esc(String(rateVal))}" ${saving || blocked ? "disabled" : ""} />
              </div>
            </div>
            <label class="bot-share-risk-ack" for="bot-share-risk-checkbox">
              <input id="bot-share-risk-checkbox" name="riskAccepted" type="checkbox" ${riskChecked ? "checked" : ""} ${saving || blocked ? "disabled" : ""} />
              <span>${esc(c.botShareRiskAck || "I understand this shares the existing Bot session. Model replies may indirectly reveal existing memory or rules, and revoking only stops future calls.")}</span>
            </label>
            <div class="bot-share-form-actions">
              <button type="submit" class="btn btn-gold" ${saving || blocked ? "disabled" : ""}>${esc(c.botShareCreateBtn || "Create Share Link")}</button>
            </div>
          </form>
          <div class="bot-share-list">${listHtml}</div>
        </div>
        <div class="modal-foot">
          <button type="button" class="btn" data-action="close-modals" ${saving ? "disabled" : ""}>${esc(c.cancelBtn || "Close")}</button>
        </div>
      </div>
    </div>
  `;
}
