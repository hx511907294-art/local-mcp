import { renderBotAvatarMarkup } from "./bot-avatar.js";

function formatExpiryLabel(ts) {
  const n = Number(ts);
  if (!Number.isFinite(n) || n <= 0) return "";
  try {
    return new Date(n).toLocaleString();
  } catch {
    return "";
  }
}

export function resolveSharedContactStatusMeta(contact, copy = {}) {
  const c = copy || {};
  const raw = String(contact?.status || "active").trim().toLowerCase();
  if (raw === "revoked") {
    return {
      status: "revoked",
      label: c.sharedBotStatusRevoked || "Revoked",
      toneClass: "is-revoked",
      dotClass: "status-error",
      disabled: true,
    };
  }
  if (raw === "expired" || (Number(contact?.expiresAt) > 0 && Date.now() >= Number(contact.expiresAt) && raw === "active")) {
    return {
      status: "expired",
      label: c.sharedBotStatusExpired || "Expired",
      toneClass: "is-expired",
      dotClass: "status-waiting",
      disabled: true,
    };
  }
  if (raw === "blocked") {
    return {
      status: "blocked",
      label: c.sharedBotStatusBlocked || "Blocked",
      toneClass: "is-blocked",
      dotClass: "status-waiting",
      disabled: true,
    };
  }
  if (raw === "unreachable") {
    return {
      status: "unreachable",
      label: c.sharedBotStatusUnreachable || "Unreachable",
      toneClass: "is-unreachable",
      dotClass: "status-offline",
      disabled: false,
    };
  }
  return {
    status: "active",
    label: c.sharedBotStatusActive || "Active",
    toneClass: "is-active",
    dotClass: "status-ready",
    disabled: false,
  };
}

export function renderAddSharedBotModalMarkup({
  modal,
  copy = {},
  esc,
  icons = {},
} = {}) {
  if (!modal) return "";
  const c = copy || {};
  const inputVal = String(modal.inputDraft || "");
  const originVal = String(modal.originDraft || "");
  const noteVal = String(modal.noteDraft || "");
  const busy = Boolean(modal.previewing || modal.saving);
  const preview = modal.preview || null;
  const errMsg = String(modal.error || "").trim();
  const previewStatus = preview ? resolveSharedContactStatusMeta(preview, c) : null;
  const canConfirm = Boolean(preview && !previewStatus.disabled && !busy);
  const expText = preview ? formatExpiryLabel(preview.expiresAt) : "";

  const previewHtml = preview
    ? `
      <div class="shared-bot-preview-card" role="status">
        <div class="shared-bot-preview-head">
          <span class="shared-bot-preview-avatar">${renderBotAvatarMarkup({
            avatar: preview.avatar || "",
            seedName: preview.name || preview.remoteBotId || "Shared Bot",
            state: previewStatus.status === "active" ? "idle" : "blocked",
            size: 42,
            allowLocalPath: false,
            copy: c,
          })}</span>
          <div class="shared-bot-preview-body">
            <div class="shared-bot-preview-title">
              <strong>${esc(preview.name || preview.remoteBotId || "Shared Bot")}</strong>
              <span class="shared-bot-badge">${esc(c.sharedBotBadge || "External Bot")}</span>
              <span class="shared-bot-status-pill ${esc(previewStatus.toneClass)}">${esc(previewStatus.label)}</span>
            </div>
            <div class="shared-bot-preview-meta">${esc(preview.sourceHost || preview.endpointOrigin || "")}${preview.shareLabel ? ` · ${esc(preview.shareLabel)}` : ""}</div>
          </div>
        </div>
        ${preview.description ? `<div class="shared-bot-preview-desc">${esc(preview.description)}</div>` : ""}
        ${expText ? `<div class="shared-bot-preview-row"><span>${esc(c.botShareExpiry || "Expiry")}</span><span>${esc(expText)}</span></div>` : ""}
        ${
          modal.alreadyAdded
            ? `<div class="shared-bot-preview-hint">${esc(c.sharedBotAlreadyAddedHint || "Already added. Confirming updates the stored link without creating a duplicate.")}</div>`
            : ""
        }
      </div>
    `
    : "";

  return `
    <div class="modal-backdrop" data-action="close-modals">
      <div class="modal-card room-modal-card shared-bot-modal-card" id="shared-bot-add-modal" data-stop-prop="1" role="dialog" aria-modal="true" aria-label="${esc(c.sharedBotAddTitle || "Add Shared Bot")}">
        <div class="modal-head hg-hatch">
          <div class="modal-head-left">
            <h3 class="modal-title">${esc(c.sharedBotAddTitle || "Add Shared Bot")}</h3>
          </div>
          <button type="button" class="btn btn-icon btn-compact" data-action="close-modals" aria-label="${esc(c.cancelBtn || "Cancel")}" ${busy ? "disabled" : ""}>${icons.close || "×"}</button>
        </div>
        <form id="shared-bot-add-form" class="modal-body shared-bot-modal-body">
          ${errMsg ? `<div class="bot-share-alert is-error" role="alert">${esc(errMsg)}</div>` : ""}
          <div class="field-group">
            <label class="field-label" for="shared-bot-input">${esc(c.sharedBotInputLabel || "Share link or token")}</label>
            <textarea id="shared-bot-input" name="input" class="field-input shared-bot-input-area" rows="3" placeholder="${esc(c.sharedBotInputPlaceholder || "Paste localmcp://bot-share link, MCP URL, or lmcp_bs_ token")}" ${busy ? "disabled" : ""}>${esc(inputVal)}</textarea>
          </div>
          <div class="field-group">
            <label class="field-label" for="shared-bot-origin">${esc(c.sharedBotOriginOptionalLabel || "Host URL (only needed for bare token)")}</label>
            <input id="shared-bot-origin" name="endpointOrigin" class="field-input" type="text" value="${esc(originVal)}" placeholder="https://example.com" ${busy ? "disabled" : ""} />
          </div>
          <div class="shared-bot-preview-actions">
            <button type="button" class="btn btn-compact" data-action="shared-bot-preview" ${busy ? "disabled" : ""}>${icons.search || ""}<span>${esc(modal.previewing ? c.loadingLabel || "Loading..." : c.sharedBotPreviewBtn || "Preview")}</span></button>
          </div>
          ${previewHtml}
          <div class="field-group">
            <label class="field-label" for="shared-bot-note">${esc(c.sharedBotNoteLabel || "Note (optional)")}</label>
            <input id="shared-bot-note" name="note" class="field-input" type="text" maxlength="200" value="${esc(noteVal)}" placeholder="${esc(c.sharedBotNoteLabel || "Note")}" ${busy ? "disabled" : ""} />
          </div>
          <div class="modal-actions">
            <button type="button" class="btn" data-action="close-modals" ${busy ? "disabled" : ""}>${esc(c.cancelBtn || "Cancel")}</button>
            <button type="submit" class="btn btn-gold" ${canConfirm ? "" : "disabled"}>${esc(modal.saving ? c.savingLabel || "Saving..." : c.sharedBotConfirmAddBtn || "Add Bot")}</button>
          </div>
        </form>
      </div>
    </div>
  `;
}

export function renderSharedBotChatWorkbenchMarkup({
  contact,
  messages = [],
  draft = "",
  sending = false,
  refreshing = false,
  pcSidebarCollapsed = false,
  copy = {},
  navCopy = {},
  icons = {},
  esc,
  renderMarkdown = (text) => esc(text),
} = {}) {
  if (!contact) return "";
  const c = copy || {};
  const meta = resolveSharedContactStatusMeta(contact, c);
  const expText = formatExpiryLabel(contact.expiresAt);
  const sourceText = `${c.sharedBotBadge || "External Bot"} · ${contact.sourceHost || contact.endpointOrigin || ""}`;
  const isDisabled = meta.disabled;
  const disabledHint =
    meta.status === "revoked"
      ? c.sharedBotComposerDisabledRevoked || "This shared Bot link was revoked. Update the link to resume chatting."
      : meta.status === "expired"
      ? c.sharedBotComposerDisabledExpired || "This shared Bot link has expired. Update the link to resume chatting."
      : meta.status === "blocked"
      ? c.botShareBlockedPrivacy || "Remote Bot sharing is temporarily blocked."
      : "";

  const avatarHtml = renderBotAvatarMarkup({
    avatar: contact.avatar || "",
    seedName: contact.name || contact.contactId,
    state: meta.status === "active" ? "idle" : "blocked",
    size: 32,
    showStateDot: true,
    allowLocalPath: false,
    copy: c,
  });

  const timelineHtml =
    Array.isArray(messages) && messages.length > 0
      ? messages
          .map((m) => {
            const st = String(m.status || "queued").toLowerCase();
            const isPending = st === "queued" || st === "running";
            const isFailed = st === "failed" || st === "cancelled" || st === "timed_out" || st === "expired" || st === "unverified";
            const replyBody = String(m.replyText || "").trim();
            return `
              <div class="shared-bot-turn" data-message-id="${esc(m.messageId)}" data-status="${esc(st)}">
                <div class="shared-bot-bubble is-user">
                  <div class="shared-bot-bubble-text">${esc(m.content || "")}</div>
                </div>
                <div class="shared-bot-bubble is-bot${isFailed ? " is-failed" : ""}${isPending ? " is-pending" : ""}">
                  <div class="shared-bot-bubble-meta">
                    <span>${esc(contact.name || "Shared Bot")}</span>
                    <span class="shared-bot-badge">${esc(c.sharedBotBadge || "External Bot")}</span>
                    ${isPending ? `<span class="shared-bot-msg-state">${esc(c.loadingLabel || "Waiting...")}</span>` : ""}
                    ${isFailed ? `<span class="shared-bot-msg-state is-error">${esc(st)}</span>` : ""}
                  </div>
                  <div class="shared-bot-bubble-body">
                    ${
                      replyBody
                        ? renderMarkdown(replyBody)
                        : isPending
                        ? `<span class="shared-bot-muted">${esc(c.loadingLabel || "Waiting for reply...")}</span>`
                        : `<span class="shared-bot-muted">${esc(m.errorMessage || c.sharedBotStatusUnreachable || "No reply returned.")}</span>`
                    }
                  </div>
                </div>
              </div>
            `;
          })
          .join("")
      : `<div class="shared-bot-empty-chat"><div class="shared-bot-empty-title">${esc(c.sharedBotEmptyChat || "No messages yet")}</div><div class="shared-bot-empty-sub">${esc(c.sharedBotLocalOnlyHint || "Only messages sent from this device are stored here.")}</div></div>`;

  return `
    <div class="lmcp-top-progress" aria-hidden="true"></div>
    <div class="detail-header shared-bot-header" id="detail-header-region" data-shared-contact-id="${esc(contact.contactId)}">
      <div class="detail-header-left">
        <button type="button" class="btn btn-icon mobile-back-btn" data-action="back-list" aria-label="${esc(navCopy.backToList || "Back")}">${icons.back || ""}</button>
        <button type="button" class="btn btn-icon tablet-drawer-btn" data-action="toggle-tablet-drawer" aria-label="${esc(navCopy.toggleSidebar || "Menu")}">${icons.sidebar || ""}</button>
        ${
          pcSidebarCollapsed
            ? `<button type="button" class="btn btn-icon pc-collapse-btn" data-action="toggle-pc-sidebar" aria-label="${esc(navCopy.expandSidebar || "Expand")}">${icons.sidebar || ""}</button>`
            : ""
        }
        <span class="detail-bot-avatar is-oba" aria-hidden="true">${avatarHtml}</span>
        <div class="detail-heading-wrap">
          <div class="detail-title-row">
            <h2 class="detail-title">${esc(contact.name || contact.contactId)}</h2>
            <span class="shared-bot-status-pill ${esc(meta.toneClass)}">${esc(meta.label)}</span>
          </div>
          <div class="detail-sub shared-bot-header-sub">
            <span>${esc(sourceText)}</span>
            ${expText ? `<span class="detail-sub-sep" aria-hidden="true">·</span><span>${esc(expText)}</span>` : ""}
          </div>
        </div>
      </div>
      <div class="detail-header-actions">
        <button type="button" class="btn btn-compact" data-action="refresh-shared-bot" data-contact-id="${esc(contact.contactId)}" ${refreshing ? "disabled" : ""} aria-label="${esc(c.sharedBotRefreshBtn || "Refresh")}">${icons.refresh || ""}<span>${esc(c.sharedBotRefreshBtn || "Refresh")}</span></button>
        <button type="button" class="btn btn-compact bp-danger-outline-btn" data-action="remove-shared-bot" data-contact-id="${esc(contact.contactId)}" aria-label="${esc(c.sharedBotRemoveBtn || "Remove")}">${icons.trash || ""}<span>${esc(c.sharedBotRemoveBtn || "Remove")}</span></button>
      </div>
    </div>
    <div class="shared-bot-banner">
      <span>${esc(c.sharedBotLocalOnlyHint || "Only messages sent from this device are stored here.")}</span>
      ${contact.shareLabel ? `<span class="shared-bot-banner-tag">${esc(contact.shareLabel)}</span>` : ""}
    </div>
    <div class="timeline-stage">
      <div class="timeline-scroll shared-bot-timeline" id="shared-bot-timeline-region" data-shared-contact-id="${esc(contact.contactId)}">
        ${timelineHtml}
      </div>
    </div>
    <div class="composer-wrap shared-bot-composer-wrap" id="composer-region">
      ${
        isDisabled
          ? `<div class="shared-bot-disabled-bar" role="status">
               <span>${esc(disabledHint)}</span>
               <button type="button" class="btn btn-compact btn-gold" data-action="open-add-shared-bot-modal" data-origin="${esc(contact.endpointOrigin || "")}">${esc(c.sharedBotUpdateLinkBtn || "Update Link")}</button>
             </div>`
          : ""
      }
      <form id="shared-bot-composer-form" class="shared-bot-composer-form" data-contact-id="${esc(contact.contactId)}">
        <textarea id="shared-bot-composer-input" name="content" class="field-input shared-bot-composer-input" rows="2" maxlength="8000" placeholder="${esc(c.sharedBotSendPlaceholder || "Message this shared Bot...")}" ${isDisabled || sending ? "disabled" : ""}>${esc(draft)}</textarea>
        <button type="submit" class="btn btn-gold shared-bot-send-btn" ${isDisabled || sending ? "disabled" : ""}>${icons.send || ""}<span>${esc(sending ? c.sendingLabel || "Sending..." : c.sendBtn || "Send")}</span></button>
      </form>
    </div>
  `;
}
