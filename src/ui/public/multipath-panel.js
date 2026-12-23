import { escHtml } from "./html-escape.js";

const KIND_LABELS = Object.freeze({
  local: "LOCAL",
  lan: "LAN",
  ipv6: "IPv6",
  cf_fixed: "CF",
  cf_temp: "CF-TEMP",
  ts: "TS",
  frp: "FRP",
  custom: "PUBLIC",
});

function formatRtt(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return "--";
  return `${Math.round(n)}ms`;
}

function safeOriginDisplay(raw) {
  const text = String(raw || "").trim();
  if (!text) return "";
  try {
    const u = new URL(text);
    return u.host || text;
  } catch {
    return text.replace(/[\r\n]/g, "").slice(0, 80);
  }
}

export function renderMultipathPanelHtml({
  snapshot = null,
  activeOrigin = "",
  natHint = "unknown",
  turnStatus = null,
  labels = {},
} = {}) {
  const snap = snapshot && typeof snapshot === "object" ? snapshot : {};
  const candidates = Array.isArray(snap.candidates) ? snap.candidates : [];
  const profileKey = String(snap.profileKey || "unknown");
  const cleanNat = ["cone", "symmetric", "multi_ip", "unknown"].includes(String(natHint || "").toLowerCase())
    ? String(natHint).toLowerCase()
    : "unknown";
  const titleText = labels.title || "Endpoints & Links";
  const probeBtnText = labels.probeBtn || "Re-test";
  const activeBadgeText = labels.activeBadge || "Active";
  const circuitBadgeText = labels.circuitBadge || "Cooldown";
  const emptyText = labels.emptyText || "No endpoints recorded";
  const natLabel = labels.natLabel || "NAT";
  const profileLabel = labels.profileLabel || "Network";
  const turnLabel = labels.turnLabel || "TURN";
  const turnConfiguredText = turnStatus?.configured
    ? labels.turnConfigured || "Configured"
    : labels.turnUnset || "Not set";

  const rowsHtml =
    candidates.length === 0
      ? `<div class="mp-empty">${escHtml(emptyText)}</div>`
      : candidates
          .map((item) => {
            const origin = String(item?.origin || "");
            const isActive = Boolean(origin && activeOrigin && origin === activeOrigin);
            const isOpen = Boolean(item?.circuitOpen);
            const kindKey = String(item?.kind || "custom").toLowerCase();
            const kindBadge = KIND_LABELS[kindKey] || "PUBLIC";
            const hostText = safeOriginDisplay(origin);
            const rttText = formatRtt(item?.ewmaRttMs);
            const statusCls = isActive ? "is-active" : isOpen ? "is-cooldown" : "is-idle";
            const badgeHtml = isActive
              ? `<span class="mp-badge is-active">${escHtml(activeBadgeText)}</span>`
              : isOpen
                ? `<span class="mp-badge is-cooldown">${escHtml(circuitBadgeText)}</span>`
                : "";
            return [
              `<div class="mp-row ${statusCls}" data-origin="${escHtml(origin)}">`,
              `<span class="mp-kind">${escHtml(kindBadge)}</span>`,
              `<span class="mp-host" title="${escHtml(origin)}">${escHtml(hostText)}</span>`,
              badgeHtml,
              `<span class="mp-rtt">${escHtml(rttText)}</span>`,
              `<button type="button" class="btn mp-switch-btn" data-action="mp-select-endpoint" data-origin="${escHtml(origin)}" ${isActive ? "disabled" : ""}>${escHtml(labels.useBtn || "Use")}</button>`,
              `</div>`,
            ].join("");
          })
          .join("");

  return [
    `<section class="mp-panel" data-mp-panel="1">`,
    `<div class="mp-head">`,
    `<span class="mp-title">${escHtml(titleText)}</span>`,
    `<button type="button" class="btn mp-probe-btn" data-action="mp-retest-endpoints">${escHtml(probeBtnText)}</button>`,
    `</div>`,
    `<div class="mp-meta">`,
    `<span>${escHtml(profileLabel)}: <strong>${escHtml(profileKey)}</strong></span>`,
    `<span>${escHtml(natLabel)}: <strong>${escHtml(cleanNat)}</strong></span>`,
    `<span>${escHtml(turnLabel)}: <strong>${escHtml(turnConfiguredText)}</strong></span>`,
    `</div>`,
    `<div class="mp-list">${rowsHtml}</div>`,
    `</section>`,
  ].join("");
}
