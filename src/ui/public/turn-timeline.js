import { escHtml as esc, renderDiffLines, renderMarkdown } from "/assets/markdown.js";
import { renderA2uiToolOutputHtml } from "/assets/a2ui-renderer.js";

const FOLD_LINE_LIMIT = 14;
const COMMENTARY_MD_CACHE = new Map();
const MAX_COMMENTARY_MD_CACHE = 240;

function measureVisibleMarkdownLength(text) {
  return String(text || "")
    .replace(/\[([^\]]+)\]\([^)\n]+\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim().length;
}

function renderCommentaryMarkdownCached(text, copyCodeLabel) {
  const src = String(text || "");
  if (!src) return "";
  const label = String(copyCodeLabel || "");
  const key = `${label}\u0000${src}`;
  const hit = COMMENTARY_MD_CACHE.get(key);
  if (hit !== undefined) {
    COMMENTARY_MD_CACHE.delete(key);
    COMMENTARY_MD_CACHE.set(key, hit);
    return hit;
  }
  const html = renderMarkdown(src, { copyCodeLabel: label });
  COMMENTARY_MD_CACHE.set(key, html);
  if (COMMENTARY_MD_CACHE.size > MAX_COMMENTARY_MD_CACHE) {
    const oldest = COMMENTARY_MD_CACHE.keys().next().value;
    if (oldest !== undefined) COMMENTARY_MD_CACHE.delete(oldest);
  }
  return html;
}

export function formatCategorySummary(categories, { UI_COPY }) {
  const tplMap = UI_COPY?.session?.categorySummaries || {};
  const fallbackNames = UI_COPY?.session?.toolCategories || {};
  return (Array.isArray(categories) ? categories : [])
    .slice(0, 3)
    .map((c) => {
      const tpl = tplMap[c.category];
      if (tpl) return tpl.replace("{n}", String(c.count));
      return `${fallbackNames[c.category] || c.category} ${c.count}`;
    })
    .join(" · ");
}

/**
 * Determine whether a turn's process_group should currently render expanded.
 * Stays expanded while running or before final output settles; remembers manual user toggles.
 */
export function isProcessGroupOpen(gKey, group, userToggledGroups) {
  if (userToggledGroups && userToggledGroups.has(gKey)) {
    const entry = userToggledGroups.get(gKey);
    if (typeof entry === "boolean") return entry;
    if (entry && typeof entry === "object" && "open" in entry) {
      return Boolean(entry.open);
    }
  }
  if (group?.active) return true;
  if (typeof group?.settled === "boolean") {
    return !group.settled;
  }
  return !group?.hasFinalOutput;
}

export function buildProcessSummaryHtml(group, { UI_COPY, toolVerbLabel }) {
  const sessCopy = UI_COPY?.session || {};
  if (group.active) {
    const live = group.latestSummary;
    const verb =
      live?.variant === "thinking"
        ? sessCopy.thinkingRunning
        : live?.variant === "commentary"
        ? sessCopy.commentaryTitle || "Stage note"
        : toolVerbLabel(live?.variant);
    const tail = live?.text && live?.variant !== "thinking" ? ` · ${esc(live.text)}` : "";
    return `<span class="process-live-verb">${esc(sessCopy.processRunning)}</span><span> · ${esc(verb)}${tail}</span>`;
  }

  const totalTools = Number(group.count || 0);
  const cats = Array.isArray(group.categories) ? group.categories : [];
  const catSummary = formatCategorySummary(cats, { UI_COPY });

  if (totalTools === 0 && group.thinkingCount > 0) {
    const tLabel = sessCopy.capsuleSummaryThought || sessCopy.thinkingTitle || "Thought";
    return `<span>${esc(tLabel)}</span>`;
  }

  if (group.unrecoveredError && !group.hasFinalOutput) {
    return `<span>${esc(sessCopy.processFailed)}${catSummary ? `（${esc(catSummary)}）` : ""}</span>`;
  }

  const tpl =
    group.thinkingCount > 0
      ? sessCopy.capsuleSummaryThoughtOps || `${sessCopy.processCompleted} {n} ${sessCopy.processStepUnit}`
      : sessCopy.capsuleSummaryOps || `${sessCopy.processCompleted} {n} ${sessCopy.processStepUnit}`;
  const headline = String(tpl).replace("{n}", String(totalTools));
  return `<span>${esc(headline)}${catSummary ? `（${esc(catSummary)}）` : ""}</span>`;
}

function renderCollapsibleCodeHtml({
  blockKey,
  text,
  isDiff = false,
  isBash = false,
  expandedCodeBlocks,
  renderAnsiHtml,
  UI_COPY,
}) {
  const raw = String(text || "");
  const lines = raw.split(/\r?\n/);
  const shouldFold = lines.length > FOLD_LINE_LIMIT || raw.length > 1600;
  const isCodeOpen = Boolean(expandedCodeBlocks?.has(blockKey));
  const sessCopy = UI_COPY?.session || {};

  let bodyHtml = "";
  if (isDiff) {
    bodyHtml = renderDiffLines(raw);
  } else if (isBash && typeof renderAnsiHtml === "function") {
    bodyHtml = renderAnsiHtml(raw);
  } else {
    bodyHtml = esc(raw);
  }

  const foldBtn = shouldFold
    ? `<div class="tool-code-fold-row">
        <button type="button" class="tool-code-fold-btn" data-action="toggle-code-fold" data-code-key="${esc(blockKey)}">
          ${esc(isCodeOpen ? sessCopy.collapseLines || "Collapse" : String(sessCopy.expandAllLines || "Expand all ({n} lines)").replace("{n}", String(lines.length)))}
        </button>
      </div>`
    : "";

  return `
    <div class="tool-code-wrap${shouldFold && !isCodeOpen ? " is-folded" : ""}">
      <pre class="tool-detail-pre${isDiff ? " is-diff" : ""}${shouldFold && !isCodeOpen ? " is-folded" : ""}"><code>${bodyHtml}</code></pre>
      ${shouldFold && !isCodeOpen ? '<div class="tool-code-fade" aria-hidden="true"></div>' : ""}
    </div>
    ${foldBtn}
  `;
}

function resolveStepToolMeta(rawName, UI_COPY, localizeToolMeta) {
  const raw = String(rawName || "").trim();
  if (!raw) return { id: "", raw: "", name: "", description: "", known: false };
  if (typeof localizeToolMeta === "function") {
    return localizeToolMeta(raw, UI_COPY);
  }
  const fallback = UI_COPY?.desktop?.toolNames?.[raw] || "";
  return {
    id: raw.toLowerCase(),
    raw,
    name: fallback || raw,
    description: "",
    known: Boolean(fallback && fallback !== raw),
  };
}

function parseAskHistoryInput(inputText) {
  const lines = String(inputText || "").replace(/\r\n/g, "\n").split("\n");
  const questions = [];
  let current = null;
  for (const rawLine of lines) {
    const optMatch = rawLine.match(/^\s+-\s+(.*)$/);
    if (optMatch && current) {
      const optText = optMatch[1].trim();
      if (optText) {
        const parsedOpt = parseAskOptionDisplay(optText);
        current.options.push({ raw: optText, label: parsedOpt.label, recommended: parsedOpt.recommended });
      }
      continue;
    }
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const qMatch = trimmed.match(/^(\d+)\.\s+(.*)$/);
    if (qMatch) {
      current = { index: Number(qMatch[1]), question: qMatch[2].trim(), options: [] };
      questions.push(current);
      continue;
    }
    if (!current) {
      current = { index: 1, question: trimmed, options: [] };
      questions.push(current);
    } else if (current.options.length > 0) {
      const lastOpt = current.options[current.options.length - 1];
      lastOpt.raw = `${lastOpt.raw} ${trimmed}`;
      const parsedOpt = parseAskOptionDisplay(lastOpt.raw);
      lastOpt.label = parsedOpt.label;
      lastOpt.recommended = parsedOpt.recommended;
    } else {
      current.question = `${current.question} ${trimmed}`;
    }
  }
  return questions;
}

function parseAskHistoryOutput(outputText) {
  const raw = String(outputText || "").replace(/\r\n/g, "\n").trim();
  const answersByIndex = new Map();
  let durationLabel = "";
  const bodyLines = [];
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (/^(?:Created At|Completed At):\s*/i.test(trimmed)) continue;
    const durMatch = trimmed.match(/^Duration:\s*(.+)$/i);
    if (durMatch) {
      durationLabel = durMatch[1].trim();
      continue;
    }
    bodyLines.push(line);
  }
  let currentIdx = null;
  const leftoverLines = [];
  for (const line of bodyLines) {
    const ansMatch = line.match(/^\s*A(\d+):\s*(.*)$/);
    if (ansMatch) {
      currentIdx = Number(ansMatch[1]);
      answersByIndex.set(currentIdx, ansMatch[2].trim());
      continue;
    }
    if (currentIdx !== null) {
      const prev = answersByIndex.get(currentIdx) || "";
      answersByIndex.set(currentIdx, [prev, line.trim()].filter(Boolean).join("\n"));
    } else if (line.trim()) {
      leftoverLines.push(line.trim());
    }
  }
  return { answersByIndex, rawReply: leftoverLines.join("\n").trim(), durationLabel };
}

function matchAskAnswerToOptions(answerText, options) {
  const text = String(answerText || "").trim();
  const pickedIndices = new Set();
  if (!text) return { pickedIndices, customReplies: [] };
  const opts = Array.isArray(options) ? options : [];
  const exactIdx = opts.findIndex((opt) => text === opt.raw || text === opt.label);
  if (exactIdx >= 0) {
    pickedIndices.add(exactIdx);
    return { pickedIndices, customReplies: [] };
  }
  const candidates = [];
  opts.forEach((opt, idx) => {
    candidates.push({ idx, token: opt.raw });
    if (opt.label && opt.label !== opt.raw) candidates.push({ idx, token: opt.label });
  });
  candidates.sort((a, b) => b.token.length - a.token.length);
  let remaining = text;
  for (const cand of candidates) {
    if (!cand.token || pickedIndices.has(cand.idx)) continue;
    const escaped = cand.token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`(?:^|[,\\n])\\s*${escaped}\\s*(?=$|[,\\n])`);
    if (re.test(remaining)) {
      pickedIndices.add(cand.idx);
      remaining = remaining.replace(re, (m) => (m.startsWith(",") || m.startsWith("\n") ? "\n" : ""));
    }
  }
  const customReplies = remaining
    .split(/\n|,\s+/)
    .map((s) => s.replace(/^[,\s]+|[,\s]+$/g, "").trim())
    .filter(Boolean);
  return { pickedIndices, customReplies };
}

function renderAskStepHistoryMarkup({ step, inputText, outputText, copyIconSvg, sessCopy }) {
  const questions = parseAskHistoryInput(inputText);
  const parsedOut = parseAskHistoryOutput(outputText);
  const hasAnyAnswer = parsedOut.answersByIndex.size > 0 || Boolean(parsedOut.rawReply);
  const recBadge = sessCopy.askRecommended || "Recommended";
  const replyLabel = sessCopy.askUserAnswerLabel || "Your reply";
  const noReplyLabel = sessCopy.askNoAnswerRecorded || "Reply not recorded";
  const isWaiting = step?.status === "waiting" || step?.status === "running";

  const copyPayloadParts = [];
  questions.forEach((q, idx) => {
    copyPayloadParts.push(questions.length > 1 ? `${idx + 1}. ${q.question}` : q.question);
    const ans = parsedOut.answersByIndex.get(q.index) || (questions.length === 1 ? parsedOut.rawReply : "");
    if (ans) {
      const { pickedIndices, customReplies } = matchAskAnswerToOptions(ans, q.options);
      const cleanParts = [
        ...Array.from(pickedIndices)
          .sort((a, b) => a - b)
          .map((oIdx) => q.options[oIdx]?.label || "")
          .filter(Boolean),
        ...customReplies,
      ];
      copyPayloadParts.push(`${replyLabel}: ${cleanParts.join(", ") || ans}`);
    }
  });
  if (questions.length === 0 && parsedOut.rawReply) copyPayloadParts.push(parsedOut.rawReply);
  const copyPayload = copyPayloadParts.join("\n").trim();

  if (questions.length === 0) {
    if (!parsedOut.rawReply) return "";
    return `
      <div class="tool-details is-ask-history">
        <div class="ask-history-reply">
          <span class="ask-history-reply-label">${esc(replyLabel)}</span>
          <span class="ask-history-reply-text">${esc(parsedOut.rawReply)}</span>
        </div>
      </div>
    `;
  }

  const itemsHtml = questions
    .map((q, idx) => {
      const answerRaw =
        parsedOut.answersByIndex.get(q.index) ||
        (questions.length === 1 ? parsedOut.rawReply : "");
      const { pickedIndices, customReplies } = matchAskAnswerToOptions(answerRaw, q.options);
      const optsHtml = q.options.length
        ? `<div class="ask-history-opts">
            ${q.options
              .map((opt, oIdx) => {
                const picked = pickedIndices.has(oIdx);
                return `
                  <div class="ask-history-opt${picked ? " is-picked" : ""}">
                    <span class="ask-history-mark" aria-hidden="true">${picked ? "✓" : ""}</span>
                    <span class="ask-history-opt-text">${esc(opt.label)}${opt.recommended ? ` <span class="ask-opt-badge">${esc(recBadge)}</span>` : ""}</span>
                  </div>
                `;
              })
              .join("")}
          </div>`
        : "";
      const customHtml =
        customReplies.length > 0
          ? `<div class="ask-history-reply">
              <span class="ask-history-reply-label">${esc(replyLabel)}</span>
              <span class="ask-history-reply-text">${esc(customReplies.join(" · "))}</span>
            </div>`
          : "";
      const titleText = questions.length > 1 ? `${idx + 1}. ${q.question}` : q.question;
      return `
        <div class="ask-history-item">
          <div class="ask-history-q">${esc(titleText)}</div>
          ${optsHtml}
          ${customHtml}
        </div>
      `;
    })
    .join("");

  const copyBtn = copyPayload
    ? `<button type="button" class="md-copy-btn" data-action="copy-raw" data-copy="${esc(copyPayload)}" title="${esc(sessCopy.copyText)}" aria-label="${esc(sessCopy.copyText)}">${copyIconSvg}</button>`
    : "";
  const footNote =
    !hasAnyAnswer && !isWaiting
      ? `<div class="ask-history-empty">${esc(noReplyLabel)}</div>`
      : "";
  const headHtml = copyBtn
    ? `<div class="ask-history-head">${copyBtn}</div>`
    : "";

  return `<div class="tool-details is-ask-history">${headHtml}<div class="ask-history-list">${itemsHtml}</div>${footNote}</div>`;
}

function renderStepDetailDrawer({
  detailId,
  step,
  stepKey,
  detailEntry,
  expandedCodeBlocks,
  renderAnsiHtml,
  UI_COPY,
  localizeToolMeta,
}) {
  const sessCopy = UI_COPY?.session || {};
  if (detailEntry?.loading) {
    return `<div class="tool-details"><div class="tool-detail-loading"><span class="status-dot" style="background:var(--gold)"></span><span>${esc(sessCopy.loadingDetail || "Loading...")}</span></div></div>`;
  }
  if (detailEntry?.error) {
    return `<div class="tool-details"><div class="tool-detail-error"><span>${esc(sessCopy.detailLoadFailed || "Load failed")}: ${esc(detailEntry.error)}</span><button type="button" class="btn btn-ghost btn-compact" data-action="retry-step-detail" data-session-id="${esc(detailId)}" data-step-id="${esc(step.stepId || "")}" data-key="${esc(stepKey)}">${esc(sessCopy.retryDetail || "Retry")}</button></div></div>`;
  }

  const data = detailEntry?.data || step;
  const inputText = String(data?.inputPreview || "");
  const outputText = String(data?.outputPreview || "");
  const events = Array.isArray(data?.events)
    ? data.events
    : Array.isArray(data?.collab?.events)
    ? data.collab.events
    : [];

  const copyIconSvg = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>`;
  if (step.variant === "ask") {
    const askHtml = renderAskStepHistoryMarkup({ step, inputText, outputText, copyIconSvg, sessCopy });
    if (askHtml) return askHtml;
  }

  if (step.stepKind === "collab" && events.length > 0) {
    const itemsHtml = events
      .map((ev, i) => {
        const subKey = `${stepKey}:ev:${i}`;
        const outHtml = ev.outputPreview
          ? renderCollapsibleCodeHtml({
              blockKey: `${subKey}:out`,
              text: ev.outputPreview,
              expandedCodeBlocks,
              renderAnsiHtml,
              UI_COPY,
            })
          : "";
        return `
          <div class="collab-event-item">
            <div class="collab-event-head">
              <span class="collab-event-name">${esc(ev.name || ev.actionKind || "collab")}</span>
              <span class="collab-event-summary">${esc(ev.summary || "")}</span>
              <span class="collab-event-status is-${esc(ev.status || "ok")}">${esc(ev.status === "error" ? sessCopy.collab?.error || "Error" : ev.status === "running" ? sessCopy.collab?.running || "Running" : sessCopy.collab?.ok || "Done")}</span>
            </div>
            ${ev.inputPreview ? `<pre class="tool-detail-pre collab-ev-pre"><code>${esc(ev.inputPreview)}</code></pre>` : ""}
            ${outHtml}
          </div>
        `;
      })
      .join("");
    return `<div class="tool-details">${itemsHtml}</div>`;
  }

  const toolMeta = resolveStepToolMeta(step.name, UI_COPY, localizeToolMeta);
  const toolDisplay =
    toolMeta.known && toolMeta.name && toolMeta.name !== step.name
      ? `${toolMeta.name} (${step.name})`
      : step.name || "";
  const toolDescHtml = toolMeta.description
    ? `<div class="tool-detail-desc">${esc(toolMeta.description)}</div>`
    : "";

  const sections = [];
  if (inputText) {
    const headLabel = step.variant === "bash" ? "SHELL" : step.isDiff ? "DIFF" : sessCopy.toolInputLabel;
    sections.push(`
      <div class="tool-detail-section">
        <div class="tool-detail-head">
          <span>${esc(headLabel)}${toolDisplay ? ` · ${esc(toolDisplay)}` : ""}</span>
          <button type="button" class="md-copy-btn" data-action="copy-raw" data-copy="${esc(inputText)}" title="${esc(sessCopy.copyText)}" aria-label="${esc(sessCopy.copyText)}">${copyIconSvg}</button>
        </div>
        ${renderCollapsibleCodeHtml({
          blockKey: `${stepKey}:in`,
          text: inputText,
          isDiff: Boolean(step.isDiff),
          isBash: false,
          expandedCodeBlocks,
          renderAnsiHtml,
          UI_COPY,
        })}
      </div>
    `);
  }
  if (outputText) {
    const a2uiHtml = renderA2uiToolOutputHtml(outputText, {
      a2uiLabels: sessCopy.a2ui || null,
      surfaceKey: stepKey,
    });
    if (a2uiHtml) {
      sections.push(`
      <div class="tool-detail-section">
        <div class="tool-detail-head">
          <span>${esc(sessCopy.a2ui?.badge || "A2UI")}</span>
        </div>
        ${a2uiHtml}
      </div>
    `);
    }
    sections.push(`
      <div class="tool-detail-section">
        <div class="tool-detail-head">
          <span>${esc(a2uiHtml ? sessCopy.a2ui?.rawJsonLabel || sessCopy.toolOutputLabel : sessCopy.toolOutputLabel)}</span>
          <button type="button" class="md-copy-btn" data-action="copy-raw" data-copy="${esc(outputText)}" title="${esc(sessCopy.copyText)}" aria-label="${esc(sessCopy.copyText)}">${copyIconSvg}</button>
        </div>
        ${renderCollapsibleCodeHtml({
          blockKey: `${stepKey}:out`,
          text: outputText,
          isDiff: false,
          isBash: step.variant === "bash",
          expandedCodeBlocks,
          renderAnsiHtml,
          UI_COPY,
        })}
      </div>
    `);
  }
  if (sections.length === 0) {
    return `<div class="tool-details">${toolDescHtml}<div class="tool-detail-empty">${esc(sessCopy.toolNoDetail || "No output")}</div></div>`;
  }
  return `<div class="tool-details">${toolDescHtml}${sections.join("")}</div>`;
}

function formatCollabEngineLabel(engine, engineLabel) {
  const clean = String(engine || "").trim().toLowerCase();
  if (!clean) return "";
  if (clean === "bot") return "Bot";
  return typeof engineLabel === "function" ? engineLabel(clean) || clean : clean;
}

export function renderCollabNodeMarkup(detailId, step, stepKey, stateCtx) {
  const { UI_COPY, ICONS, engineLabel, formatDurationMs, expandedStepDetails, stepDetailCache, expandedCodeBlocks, renderAnsiHtml } = stateCtx;
  const sessCopy = UI_COPY?.session || {};
  const cCopy = sessCopy.collab || {};
  const c = step.collab || {};
  const stepId = step.stepId || step.id || "";
  const cacheKey = `${detailId}::${stepId}`;
  const detailEntry = stepId ? stepDetailCache?.get(cacheKey) : null;
  const hasInlineEvents = Array.isArray(c.events) && c.events.length > 0;
  const hasDetail = Boolean(step.hasDetail || detailEntry?.data || hasInlineEvents);
  const open = hasDetail && expandedStepDetails.has(stepKey);

  const localEngine = detailId ? detailId.split(":")[0] : "";
  const localEngineName = engineLabel(localEngine) || "AI";
  const inbound = c.direction === "inbound";
  const currentLabel = cCopy.currentSession || "Current session";
  const cleanCurrentTitle = normalizeCurrentSessionTitle(stateCtx.currentSessionTitle, detailId);
  const hasExplicitFrom = Boolean(!inbound && c.fromTitle);
  const local = inbound ? currentLabel : hasExplicitFrom ? String(c.fromTitle).trim() : localEngineName;
  const localTooltip = inbound
    ? cleanCurrentTitle
      ? `${currentLabel} — ${cleanCurrentTitle} (${localEngineName})`
      : `${currentLabel} (${localEngineName})`
    : hasExplicitFrom && c.fromRef && c.fromRef !== local
    ? `${local} (${c.fromRef})`
    : local;
  const localBotAttr = !inbound && c.fromBotId ? ` data-from-bot-id="${esc(c.fromBotId)}"` : "";
  const peer = c.peerTitle || step.target || step.summary || "Agent";
  const peerIconHtml = resolveCollabEngineIconMarkup(c.peerEngine, stateCtx.renderEngineIcon, "", 14);
  const renderBadge = typeof stateCtx.renderPlatformBadge === "function" ? stateCtx.renderPlatformBadge : null;
  const peerSourceBadge = renderBadge && c.peerSource ? renderBadge(c.peerSource) : "";
  const localSourceBadge = !inbound && renderBadge && c.fromSource ? renderBadge(c.fromSource) : "";
  const direction = inbound ? cCopy.inbound : cCopy.outbound;
  const rawStatusKey = c.status || step.status || "ok";
  const activeSubIds = stateCtx.activeSubagentIds;
  const peerSidLower = String(c.peerSessionId || "").trim().toLowerCase();
  const peerIdLower = String(c.peerId || "").trim().toLowerCase();
  const isSubagentLive = Boolean(
    activeSubIds &&
      activeSubIds.size > 0 &&
      ((peerSidLower && activeSubIds.has(peerSidLower)) || (peerIdLower && activeSubIds.has(peerIdLower)))
  );
  const statusKey = rawStatusKey === "error" || rawStatusKey === "waiting"
    ? rawStatusKey
    : c.taskCompleted ? "completed"
    : isSubagentLive || rawStatusKey === "running" ? "running"
    : c.replyPreview ? "replied"
    : inbound ? "inbound" : "sent";
  const statusText = cCopy[statusKey] || statusKey;
  const peerTitleHtml = peerSourceBadge
    ? `<span class="collab-peer-icon has-platform-badge" aria-hidden="true">${peerIconHtml || ""}${peerSourceBadge}</span>`
    : peerIconHtml
    ? `<span class="collab-peer-icon" aria-hidden="true">${peerIconHtml}</span>`
    : "";
  const localTitleHtml = localSourceBadge
    ? `<span class="collab-local-wrap">${localSourceBadge}<span class="collab-local" title="${esc(localTooltip)}"${localBotAttr}>${esc(local)}</span></span>`
    : `<span class="collab-local" title="${esc(localTooltip)}"${localBotAttr}>${esc(local)}</span>`;
  const route = `<span class="collab-route">
    ${localTitleHtml}
    <span class="collab-path" role="img" aria-label="${esc(direction || "")}"></span>
    ${peerTitleHtml}
    <span class="collab-peer-title" title="${esc(peer)}">${esc(peer)}</span>
  </span>`;
  const message = c.promptPreview || c.inboundPreview;
  const response = c.replyPreview || (c.promptPreview ? c.inboundPreview : "");
  const mergedBadge =
    Number(c.callCount || 0) > 1
      ? `<span class="collab-merged-badge">${esc(String(cCopy.mergedBadge || "{n} calls").replace("{n}", String(c.callCount)))}</span>`
      : "";
  const dur = formatDurationMs(step.durationMs);

  const fallbackPeerId =
    !c.peerId && c.peerEngine && c.peerSessionId
      ? `${String(c.peerEngine).trim()}:${String(c.peerSessionId).trim()}`
      : "";
  const targetSessionId = String(c.peerId || fallbackPeerId || "").trim();
  const canNavigate = Boolean(
    c.canNavigate !== false &&
      targetSessionId &&
      targetSessionId !== String(detailId || "")
  );

  const jumpBtn = canNavigate
    ? `<button type="button" class="collab-jump-btn" data-action="jump-session" data-session-id="${esc(targetSessionId)}" title="${esc(cCopy.openSession || "Open session")}" aria-label="${esc(cCopy.openSession || "Open session")}"><span class="collab-jump-label">${esc(cCopy.openSession || "Open")}</span><span class="collab-jump-arrow" aria-hidden="true">${ICONS.arrowUpRight || ICONS.chevronRight || ""}</span></button>`
    : "";

  const needsFetch = Boolean(hasDetail && !detailEntry?.data && !hasInlineEvents);
  const detailsHtml = open
    ? renderStepDetailDrawer({
        detailId,
        step,
        stepKey,
        detailEntry,
        expandedCodeBlocks,
        renderAnsiHtml,
        UI_COPY,
      })
    : "";

  const mainAttrs = canNavigate
    ? `class="collab-node-main is-navigable" data-action="jump-session" data-session-id="${esc(targetSessionId)}" title="${esc(cCopy.openSession || "Open session")}"`
    : hasDetail
    ? `class="collab-node-main is-expandable" data-action="toggle-step" data-key="${esc(stepKey)}" data-session-id="${esc(detailId)}" data-step-id="${esc(stepId)}" data-needs-fetch="${needsFetch ? "1" : "0"}"`
    : `class="collab-node-main" disabled`;

  return `
    <div class="collab-node-wrap${open ? " is-open" : ""}${statusKey === "running" ? " is-running" : ""}${statusKey === "error" ? " is-error" : ""}" data-step-key="${esc(stepKey)}">
      <div class="collab-node-row" data-flow="${inbound ? "in" : "out"}" data-state="${esc(statusKey)}">
        <button type="button" ${mainAttrs}>
          ${route}
          ${message ? `<span class="collab-message">${esc(message)}</span>` : ""}
          ${response ? `<span class="collab-message collab-reply"><span aria-hidden="true">&#8626;</span> ${esc(response)}</span>` : ""}
        </button>
        <div class="collab-node-actions">
          ${mergedBadge}
          ${dur ? `<span class="tool-suffix">${esc(dur)}</span>` : ""}
          <span class="collab-status-pill is-${esc(statusKey)}" role="status"><span class="status-dot"></span><span>${esc(statusText)}</span></span>
          ${jumpBtn}
          ${
            hasDetail
              ? `<button type="button" class="tool-expand-btn" data-action="toggle-step" data-key="${esc(stepKey)}" data-session-id="${esc(detailId)}" data-step-id="${esc(stepId)}" data-needs-fetch="${needsFetch ? "1" : "0"}" title="${esc(open ? sessCopy.collapseSteps : sessCopy.expandSteps)}" aria-label="${esc(open ? sessCopy.collapseSteps : sessCopy.expandSteps)}"><span class="chevron-glyph">${ICONS.chevronRight}</span></button>`
              : ""
          }
        </div>
      </div>
      ${detailsHtml}
    </div>
  `;
}

export function renderToolStepMarkup(detailId, step, stepKey, stateCtx) {
  if (step.stepKind === "collab") {
    return renderCollabNodeMarkup(detailId, step, stepKey, stateCtx);
  }
  const {
    UI_COPY,
    ICONS,
    toolVariantIcon,
    toolVerbLabel,
    localizeToolMeta,
    formatDurationMs,
    expandedStepDetails,
    stepDetailCache,
    expandedCodeBlocks,
    renderAnsiHtml,
  } = stateCtx;
  const sessCopy = UI_COPY?.session || {};
  const stepId = step.stepId || step.id || "";
  const cacheKey = `${detailId}::${stepId}`;
  const detailEntry = stepId ? stepDetailCache?.get(cacheKey) : null;
  const hasDetail = Boolean(step.hasDetail || step.inputPreview || step.outputPreview || detailEntry?.data);
  const open = hasDetail && expandedStepDetails.has(stepKey);

  const activeBgIds = stateCtx.activeBgTaskIds;
  const stepBgTaskId = String(step.bgTaskId || "").trim();
  let isBgTaskLive = Boolean(activeBgIds && activeBgIds.size > 0 && stepBgTaskId && activeBgIds.has(stepBgTaskId));
  if (!isBgTaskLive && activeBgIds && activeBgIds.size > 0 && step.outputPreview) {
    const bgMatch = String(step.outputPreview).match(/task id:\s*([^\s\r\n]+)/i);
    if (bgMatch && bgMatch[1] && activeBgIds.has(bgMatch[1].trim())) {
      isBgTaskLive = true;
    }
  }
  const effectiveStatus = isBgTaskLive ? "running" : step.status;
  const stateCls =
    effectiveStatus === "running"
      ? " state-running"
      : effectiveStatus === "error"
      ? ` state-error${step.recovered ? " is-recovered" : ""}`
      : "";
  const variantCls = step.variant === "todo" || step.variant === "ask" ? " is-compact-strip" : "";
  const dur = formatDurationMs(step.durationMs);

  const badges = [];
  if (effectiveStatus === "running") {
    badges.push(
      `<span class="tool-running-pill"><span class="status-dot"></span><span>${esc(sessCopy.bgTasks?.runningBadge || "Running")}</span></span>`
    );
  }
  if (step.suffix) {
    let suffixLabel = step.suffix;
    if (step.variant === "ask") {
      const qCountMatch = String(step.suffix).match(/^(\d+)\s*Q$/i);
      if (qCountMatch && sessCopy.askQuestionCount) {
        suffixLabel = String(sessCopy.askQuestionCount).replace("{n}", qCountMatch[1]);
      }
    }
    badges.push(`<span class="tool-suffix">${esc(suffixLabel)}</span>`);
  }
  if (step.diffAdded > 0 || step.diffRemoved > 0) {
    badges.push(
      `<span>${step.diffAdded > 0 ? `<span class="diff-stat-add">+${step.diffAdded}</span>` : ""}${
        step.diffAdded > 0 && step.diffRemoved > 0 ? " " : ""
      }${step.diffRemoved > 0 ? `<span class="diff-stat-del">-${step.diffRemoved}</span>` : ""}</span>`
    );
  }
  if (step.variant === "bash" && step.exitCode !== null && step.exitCode !== undefined) {
    if (step.exitCode !== 0) {
      badges.push(`<span class="exit-badge">${esc(sessCopy.toolExitPrefix)}${step.exitCode}</span>`);
    } else {
      badges.push(`<span class="exit-badge is-ok">${esc(sessCopy.exitOk || "exit 0")}</span>`);
    }
  } else if (step.exitCode !== null && step.exitCode !== undefined && step.exitCode !== 0) {
    badges.push(`<span class="exit-badge">${esc(sessCopy.toolExitPrefix)}${step.exitCode}</span>`);
  }
  if (dur) {
    badges.push(`<span class="tool-suffix">${esc(dur)}</span>`);
  }
  if (step.variant === "image" && step.openFilePath) {
    badges.push(
      `<button type="button" class="tool-preview-link" data-action="open-tool-file" data-path="${esc(step.openFilePath)}">${esc(sessCopy.previewImageBtn || "Preview")}</button>`
    );
  }

  const toolMeta = resolveStepToolMeta(step.name, UI_COPY, localizeToolMeta);
  const localizedToolTitle =
    step.variant === "ask"
      ? ""
      : toolMeta.description
      ? `${toolMeta.name}${step.name && toolMeta.name !== step.name ? ` (${step.name})` : ""} — ${toolMeta.description}`
      : toolMeta.name || step.name || "";
  const fallbackToolDisplay =
    toolMeta.known && toolMeta.name && toolMeta.name !== step.name
      ? `${toolMeta.name} (${step.name})`
      : step.name;
  const targetText = step.target || step.summary || fallbackToolDisplay;
  const canOpenFile = Boolean(step.openFilePath && (step.variant === "read" || step.variant === "image" || step.variant === "edit" || step.variant === "write"));

  const targetHtml = canOpenFile
    ? `<button type="button" class="tool-file-link" data-action="open-tool-file" data-path="${esc(step.openFilePath)}" title="${esc(step.stats?.compactPath || step.openFilePath)} · ${esc(sessCopy.openFileTitle || "")}">${esc(targetText)}</button>`
    : `<span class="tool-target">${esc(targetText)}</span>`;

  const needsFetch = Boolean(hasDetail && !step.inputPreview && !step.outputPreview && !detailEntry?.data);
  const expandBtnHtml = hasDetail
    ? `<button type="button" class="tool-expand-btn" data-action="toggle-step" data-key="${esc(stepKey)}" data-session-id="${esc(detailId)}" data-step-id="${esc(stepId)}" data-needs-fetch="${needsFetch ? "1" : "0"}" aria-label="${esc(open ? sessCopy.collapseSteps : sessCopy.expandSteps)}"><span class="chevron-glyph">${ICONS.chevronRight}</span></button>`
    : "";

  const detailsHtml = open
    ? renderStepDetailDrawer({
        detailId,
        step,
        stepKey,
        detailEntry,
        expandedCodeBlocks,
        renderAnsiHtml,
        UI_COPY,
        localizeToolMeta,
      })
    : "";

  const stepVerbLabel =
    step.variant === "ask" && effectiveStatus !== "running" && step.status !== "waiting"
      ? sessCopy.askAnsweredVerb || "Confirmed"
      : toolVerbLabel(step.variant);

  if (canOpenFile) {
    return `
      <div class="tool-row-wrap${open ? " is-open" : ""}" data-step-key="${esc(stepKey)}">
        <div class="tool-row${hasDetail ? " is-expandable" : ""}${stateCls}${variantCls}">
          <button
            type="button"
            class="tool-row-lead"
            ${localizedToolTitle ? `title="${esc(localizedToolTitle)}"` : ""}
            ${hasDetail ? `data-action="toggle-step" data-key="${esc(stepKey)}" data-session-id="${esc(detailId)}" data-step-id="${esc(stepId)}" data-needs-fetch="${needsFetch ? "1" : "0"}"` : "disabled"}
          >
            <span class="tool-icon">${toolVariantIcon(step.variant)}</span>
            <span class="tool-verb">${esc(stepVerbLabel)}</span>
            <span class="tool-sep" aria-hidden="true"></span>
          </button>
          ${targetHtml}
          <span class="tool-badges">${badges.join("")}${expandBtnHtml}</span>
        </div>
        ${detailsHtml}
      </div>
    `;
  }

  return `
    <div class="tool-row-wrap${open ? " is-open" : ""}" data-step-key="${esc(stepKey)}">
      <button
        type="button"
        class="tool-row${hasDetail ? " is-expandable" : ""}${stateCls}${variantCls}"
        ${localizedToolTitle ? `title="${esc(localizedToolTitle)}"` : ""}
        ${hasDetail ? `data-action="toggle-step" data-key="${esc(stepKey)}" data-session-id="${esc(detailId)}" data-step-id="${esc(stepId)}" data-needs-fetch="${needsFetch ? "1" : "0"}"` : "disabled"}
      >
        <span class="tool-icon">${toolVariantIcon(step.variant)}</span>
        <span class="tool-verb">${esc(stepVerbLabel)}</span>
        <span class="tool-sep" aria-hidden="true"></span>
        ${targetHtml}
        <span class="tool-badges">${badges.join("")}${hasDetail ? `<span class="chevron-glyph">${ICONS.chevronRight}</span>` : ""}</span>
      </button>
      ${detailsHtml}
    </div>
  `;
}

export function renderProcessGroupMarkup(detailId, group, idx, stateCtx) {
  const { UI_COPY, ICONS, formatDurationMs, userToggledGroups, expandedStepDetails, stepDetailCache, toolVerbLabel } = stateCtx;
  const sessCopy = UI_COPY?.session || {};
  const keyToken = group.seq !== undefined && group.seq !== null ? `s${group.seq}` : `i${idx}`;
  const gKey = `${detailId}:pg:${keyToken}`;

  const steps = Array.isArray(group.steps)
    ? group.steps
    : (group.tools || []).map((t) => ({
        stepKind: "tool",
        name: t.name || "tool",
        variant: "others",
        target: t.detail || t.name || "tool",
        summary: t.detail || t.name || "tool",
        status: "ok",
      }));

  const open = isProcessGroupOpen(gKey, group, userToggledGroups);
  const dur = !group.active ? formatDurationMs(group.durationMs) : "";
  const toggleWord = open ? sessCopy.capsuleCollapse || "Collapse" : sessCopy.capsuleExpand || "Expand";

  const collabEntries = [];
  const bodyEntries = [];
  for (let sIdx = 0; sIdx < steps.length; sIdx += 1) {
    const st = steps[sIdx];
    if (!st) continue;
    const stepKey = `${gKey}:s:${st.stepId || sIdx}`;
    if (st.stepKind === "collab") {
      collabEntries.push({ st, stepKey });
    } else {
      bodyEntries.push({ st, stepKey });
    }
  }

  const collabStripHtml =
    collabEntries.length > 0
      ? `<div class="process-collab-strip">${collabEntries
          .map(({ st, stepKey }) => renderCollabNodeMarkup(detailId, st, stepKey, stateCtx))
          .join("")}</div>`
      : "";

  return `
    <section class="process-group${open ? " is-open" : ""}${group.active ? " is-active" : ""}${group.unrecoveredError && !group.hasFinalOutput ? " has-error" : ""}" data-turn-seq="${esc(group.seq ?? "")}" data-group-key="${esc(gKey)}" data-settled="${group.settled ? "1" : "0"}">
      <button type="button" class="process-header" data-action="toggle-process" data-key="${esc(gKey)}" data-active="${group.active ? "1" : "0"}">
        <div class="process-header-left">
          <span class="process-icon">${group.active ? `<span class="status-dot" style="background:var(--gold);box-shadow:0 0 0 3px var(--gold-soft)"></span>` : ICONS.layers}</span>
          <span class="process-summary-text">${buildProcessSummaryHtml(group, { UI_COPY, toolVerbLabel })}</span>
        </div>
        <div class="process-header-right">
          ${dur ? `<span class="process-dur">${esc(dur)}</span>` : ""}
          <span class="process-toggle-word">${esc(toggleWord)}</span>
          <span class="chevron-glyph">${ICONS.chevronRight}</span>
        </div>
      </button>
      ${collabStripHtml}
      ${
        open && bodyEntries.length > 0
          ? `<div class="process-steps">
              ${
                (Number(group.omittedStepsCount) || Math.max(0, Number(group.stepCount || 0) - steps.length)) > 0
                  ? `<div class="tool-row-omitted" style="padding:4px 10px;font-size:12px;color:var(--muted);">+${esc(Number(group.omittedStepsCount) || Math.max(0, Number(group.stepCount || 0) - steps.length))} earlier step(s) omitted (${esc(steps.length)}/${esc(group.stepCount || steps.length)})</div>`
                  : ""
              }
              ${bodyEntries
                .map(({ st, stepKey }) => {
                  const stepId = st.stepId || st.id || "";
                  if (st.stepKind === "thinking") {
                    const cacheKey = `${detailId}::${stepId}`;
                    const detailEntry = stepId ? stepDetailCache?.get(cacheKey) : null;
                    const tOpen = expandedStepDetails.has(stepKey);
                    const fullThink = detailEntry?.data?.text || st.text || "";
                    const needsThinkFetch = Boolean(st.hasDetail && !st.text && !detailEntry?.data?.text);
                    return `
                      <div class="thinking-wrap${tOpen ? " is-open" : ""}" data-step-key="${esc(stepKey)}">
                        <button type="button" class="thinking-row" data-action="toggle-step" data-key="${esc(stepKey)}" data-session-id="${esc(detailId)}" data-step-id="${esc(stepId)}" data-needs-fetch="${needsThinkFetch ? "1" : "0"}">
                          <span class="tool-icon">${ICONS.think}</span>
                          <span class="tool-verb">${esc(sessCopy.thinkingTitle)}</span>
                          ${st.preview ? `<span class="tool-sep"></span><span class="thinking-preview">${esc(st.preview)}</span>` : ""}
                          <span class="chevron-glyph">${ICONS.chevronRight}</span>
                        </button>
                        ${
                          tOpen
                            ? detailEntry?.loading
                              ? `<div class="thinking-body">${esc(sessCopy.loadingDetail || "Loading...")}</div>`
                              : `<div class="thinking-body">${esc(fullThink || st.preview || "")}</div>`
                            : ""
                        }
                      </div>
                    `;
                  }
                  if (st.stepKind === "commentary") {
                    const cacheKey = `${detailId}::${stepId}`;
                    const detailEntry = stepId ? stepDetailCache?.get(cacheKey) : null;
                    const cOpen = expandedStepDetails.has(stepKey);
                    const hasFullText = Boolean(st.text || detailEntry?.data?.text);
                    const body = detailEntry?.data?.text || st.text || st.preview || "";
                    const needsFetch = Boolean(st.hasDetail && !hasFullText);
                    const shouldFoldCommentary = Boolean(st.hasDetail || measureVisibleMarkdownLength(body) > 520);
                    const isFolded = Boolean(shouldFoldCommentary && !cOpen);
                    const loadFailed = Boolean(cOpen && !hasFullText && detailEntry?.error && !detailEntry?.loading);
                    return `
                      <div class="stage-commentary-row${isFolded ? " is-folded" : ""}" data-step-key="${esc(stepKey)}">
                        <div class="stage-commentary-wrap${isFolded ? " is-folded" : ""}">
                          <div class="stage-commentary-body${isFolded ? " is-folded" : ""}">${renderCommentaryMarkdownCached(body, sessCopy.copyCode)}</div>
                          ${isFolded ? '<div class="stage-commentary-fade" aria-hidden="true"></div>' : ""}
                        </div>
                        ${
                          loadFailed
                            ? `<div class="tool-detail-error"><span>${esc(detailEntry.error)}</span><button type="button" class="btn btn-ghost btn-compact" data-action="retry-step-detail" data-session-id="${esc(detailId)}" data-step-id="${esc(stepId)}" data-key="${esc(stepKey)}">${esc(sessCopy.retryDetail || "Retry")}</button></div>`
                            : ""
                        }
                        ${
                          shouldFoldCommentary
                            ? `<button type="button" class="tool-code-fold-btn" data-action="toggle-step" data-key="${esc(stepKey)}" data-session-id="${esc(detailId)}" data-step-id="${esc(stepId)}" data-needs-fetch="${needsFetch ? "1" : "0"}">${
                                detailEntry?.loading
                                  ? esc(sessCopy.loadingDetail || "Loading...")
                                  : esc(cOpen ? sessCopy.collapseLines || "Collapse" : sessCopy.capsuleExpand || "Expand")
                              }</button>`
                            : ""
                        }
                      </div>
                    `;
                  }
                  return renderToolStepMarkup(detailId, st, stepKey, stateCtx);
                })
                .join("")}
            </div>`
          : ""
      }
    </section>
  `;
}

const COLLAB_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COLLAB_PREFIXED_UUID_RE = /^[a-z0-9_-]+:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COLLAB_GENERIC_ENGINES = new Set(["", "agent", "subagent", "assistant", "worker", "unknown", "custom", "auto"]);

function resolveCollabEngineIconMarkup(rawEngine, renderEngineIcon, fallbackIcon = "", size = 14) {
  const cleanEng = String(rawEngine || "").trim().toLowerCase();
  if (!COLLAB_GENERIC_ENGINES.has(cleanEng)) {
    const fn = typeof renderEngineIcon === "function" ? renderEngineIcon : globalThis?.__lmcpRenderEngineIcon;
    if (typeof fn === "function") {
      const html = fn(cleanEng, { size, className: "collab-engine-svg" });
      if (html) return html;
    }
  }
  return fallbackIcon || "";
}

function normalizeCurrentSessionTitle(rawTitle, detailId = "") {
  const clean = String(rawTitle || "").trim().replace(/\s+/g, " ");
  if (!clean) return "";
  const cleanId = String(detailId || "").trim();
  const sidPart = cleanId.includes(":") ? cleanId.slice(cleanId.indexOf(":") + 1).trim() : cleanId;
  if (cleanId && clean.toLowerCase() === cleanId.toLowerCase()) return "";
  if (sidPart && clean.toLowerCase() === sidPart.toLowerCase()) return "";
  if (COLLAB_UUID_RE.test(clean) || COLLAB_PREFIXED_UUID_RE.test(clean)) return "";
  return clean;
}

export function renderInboundCollabMarkup(
  inboundCollab,
  { UI_COPY, ICONS, engineLabel, detailId, currentSessionTitle = "", renderEngineIcon = null, renderPlatformBadge = null }
) {
  if (!inboundCollab) return "";
  const cCopy = UI_COPY?.session?.collab || {};
  const fromEng = String(inboundCollab.fromEngine || "").trim();
  const senderEngineIcon = resolveCollabEngineIconMarkup(fromEng, renderEngineIcon, "", 15);
  const iconHtml = senderEngineIcon || (fromEng.toLowerCase() === "bot" ? ICONS.bot || ICONS.agent : ICONS.agent) || "";
  const platformBadgeHtml = typeof renderPlatformBadge === "function" && inboundCollab.fromSource
    ? renderPlatformBadge(inboundCollab.fromSource)
    : "";
  const engLabel = formatCollabEngineLabel(fromEng, engineLabel);
  const eng = engLabel ? `<span class="collab-engine-badge">${esc(engLabel)}</span>` : "";
  const botAttr = inboundCollab.fromBotId ? ` data-from-bot-id="${esc(inboundCollab.fromBotId)}"` : "";
  const peerLabel = String(inboundCollab.fromTitle || inboundCollab.fromRef || "Agent");
  const rawRef = String(inboundCollab.fromRef || inboundCollab.fromId || "").trim();
  const peerTooltip = rawRef && rawRef !== peerLabel ? `${peerLabel} (${rawRef})` : peerLabel;
  const targetEngineName = detailId ? engineLabel(detailId.split(":")[0]) : "";
  const currentLabel = cCopy.currentSession || "Current session";
  const cleanCurTitle = normalizeCurrentSessionTitle(currentSessionTitle, detailId);
  const targetTooltip = cleanCurTitle
    ? `${currentLabel} — ${cleanCurTitle}${targetEngineName ? ` (${targetEngineName})` : ""}`
    : targetEngineName
    ? `${currentLabel} (${targetEngineName})`
    : currentLabel;
  const jumpBtn =
    inboundCollab.canNavigate && inboundCollab.fromId
      ? `<button type="button" class="collab-jump-btn" data-action="jump-session" data-session-id="${esc(inboundCollab.fromId)}"><span>${esc(cCopy.openSession || "Open")}</span><span aria-hidden="true">↗</span></button>`
      : "";
  return `
    <div class="inbound-collab-bar"${botAttr}>
      <span class="inbound-collab-icon${senderEngineIcon ? " is-engine-icon" : ""}${platformBadgeHtml ? " has-platform-badge" : ""}" aria-hidden="true">${iconHtml}${platformBadgeHtml}</span>
      <span class="collab-dir-label">${esc(cCopy.inbound || "From")}</span>
      <span class="collab-peer-title" title="${esc(peerTooltip)}">${esc(peerLabel)}</span>
      ${eng}
      ${detailId ? `<span class="inbound-collab-target" title="${esc(targetTooltip)}"><span class="collab-path" aria-hidden="true"></span><span class="inbound-collab-target-label">${esc(currentLabel)}</span>${cleanCurTitle ? `<span class="inbound-collab-target-sep" aria-hidden="true">—</span><span class="inbound-collab-target-title">${esc(cleanCurTitle)}</span>` : ""}</span>` : ""}
      ${jumpBtn}
    </div>
  `;
}

export function renderSessionCollabBadge(session, { UI_COPY }) {
  const sum = session?.collabSummary;
  if (!sum) return "";
  const running = Number(sum.runningSubagentCount ?? 0);
  if (running <= 0) return "";
  const cCopy = UI_COPY?.session?.collab || {};
  const sourcePeers = Array.isArray(sum.subagents) && sum.subagents.length > 0 ? sum.subagents : sum.peers || [];
  const runningPeers = sourcePeers.filter((p) => p?.status === "running" || p?.status === "waiting");
  const peerNames = (runningPeers.length > 0 ? runningPeers : sourcePeers)
    .map((p) => p?.title || p?.engine)
    .filter(Boolean)
    .join(", ");
  const label = String(cCopy.sidebarRunning || "{n} running").replace("{n}", String(running));
  return `<span class="collab-sidebar-badge is-running" title="${esc(peerNames || label)}">↳ ${esc(label)}</span>`;
}

function shortenRunningToolName(rawName) {
  const raw = String(rawName || "").trim();
  if (!raw) return "";
  let short = raw;
  if (short.includes("__")) short = short.split("__").pop() || short;
  else if (short.includes(":")) short = short.split(":").pop() || short;
  else if (short.includes(".") && !short.includes("/") && !short.includes("\\")) {
    short = short.split(".").pop() || short;
  } else {
    const mcpMatch = short.match(/^mcp_[^_]+_(.+)$/i);
    if (mcpMatch && mcpMatch[1]) short = mcpMatch[1];
  }
  short = short.trim();
  return short.length > 28 ? `${short.slice(0, 27)}…` : short;
}

function classifyRunningToolStep(step, sessCopy, { UI_COPY, localizeToolMeta } = {}) {
  const variant = String(step?.variant || step?.category || "").toLowerCase();
  const rawName = String(step?.name || "").trim();
  const lowName = rawName.toLowerCase();
  const shortTool = shortenRunningToolName(rawName);
  const toolMeta = shortTool ? resolveStepToolMeta(rawName, UI_COPY, localizeToolMeta) : null;
  const toolDisplayName =
    toolMeta?.known && toolMeta.name && toolMeta.name !== shortTool
      ? `${toolMeta.name} · ${shortTool}`
      : shortTool;
  const toolDescription = toolMeta?.description || "";

  if (variant === "bash" || /(?:shell|command|cmd|bash|pwsh|powershell|exec|terminal|run_checks|run_code)/i.test(lowName)) {
    return {
      phase: "command",
      label: sessCopy.runningCommand || "执行命令中…",
      toolName: shortTool,
      toolDisplayName,
      toolDescription,
    };
  }
  if (variant === "read" || variant === "image" || /(?:read|view|list|cat|head|tail|outline|slices|\bls\b)/i.test(lowName)) {
    return {
      phase: "read",
      label: sessCopy.runningRead || "读取文件中…",
      toolName: shortTool,
      toolDisplayName,
      toolDescription,
    };
  }
  if (variant === "edit" || variant === "write" || /(?:edit|write|patch|replace|delete_file|move_file|create_file)/i.test(lowName)) {
    return {
      phase: "edit",
      label: sessCopy.runningEdit || "编辑文件中…",
      toolName: shortTool,
      toolDisplayName,
      toolDescription,
    };
  }
  if (variant === "search" || (variant !== "web" && /(?:search|grep|glob|find|ripgrep|\brg\b)/i.test(lowName))) {
    return {
      phase: "search",
      label: sessCopy.runningSearch || "搜索代码中…",
      toolName: shortTool,
      toolDisplayName,
      toolDescription,
    };
  }
  return {
    phase: "tool",
    label: sessCopy.runningTool || "调用工具中…",
    toolName: shortTool,
    toolDisplayName,
    toolDescription,
  };
}

/**
 * Infer the current live running phase label from the last active timeline item.
 */
export const EXTERNAL_BOT_LONG_WAIT_MS = 20_000;

export function formatExternalBotWaitDuration(elapsedMs) {
  const totalSec = Math.max(1, Math.floor(Number(elapsedMs || 0) / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
}

export function resolveRunningPhaseInfo(detail, { UI_COPY, localizeToolMeta, now = Date.now() } = {}) {
  if (!detail || detail.status !== "running") return null;
  const sessCopy = UI_COPY?.session || {};
  const roomsCopy = UI_COPY?.workbench?.rooms || {};
  const optHandoff = detail._optimisticHandoff;
  if (optHandoff && typeof optHandoff === "object") {
    const targetLabel = String(optHandoff.targetLabel || optHandoff.targetEngine || "Next Agent").trim();
    const isStarting = optHandoff.stage === "starting_engine";
    const tpl = isStarting
      ? roomsCopy.handoffRunningStartingTpl || "Prior context attached, starting {target}…"
      : roomsCopy.handoffRunningPreparingTpl || "Packaging context & switching to {target}…";
    const shortId = String(optHandoff.shortId || "").trim();
    const badge = shortId ? `@handoff/${shortId}` : "";
    return {
      phase: "handoff",
      label: String(tpl).replace("{target}", targetLabel),
      toolName: badge,
      toolDisplayName: badge,
      toolDescription: "",
    };
  }
  const toolOpts = { UI_COPY, localizeToolMeta };
  const items = Array.isArray(detail.timeline) ? detail.timeline : [];
  const isExternalBot = Boolean(detail.isExternalBot || detail.runtimeKind === "external");
  if (isExternalBot) {
    const pendingStatuses = new Set(["queued", "waking", "claimed", "running"]);
    const pendingUserItem =
      [...items]
        .reverse()
        .find((it) => it && it.kind === "user" && (pendingStatuses.has(String(it.deliveryStatus || "").toLowerCase()) || it._optimistic)) ||
      null;
    const startedAt =
      Number(pendingUserItem?.createdAt || 0) ||
      (pendingUserItem?.time ? Date.parse(pendingUserItem.time) : 0) ||
      0;
    const elapsedMs = startedAt > 0 ? Math.max(0, Number(now) - startedAt) : 0;
    const isWaitingSignalPoll = pendingUserItem?._deliveryNotice === "waiting_signal_poll";
    if (elapsedMs >= EXTERNAL_BOT_LONG_WAIT_MS) {
      const elapsed = formatExternalBotWaitDuration(elapsedMs);
      const isQueuedNotWoken = pendingUserItem?._deliveryNotice === "queued_not_woken";
      const tpl = isWaitingSignalPoll
        ? roomsCopy.externalBotWaitingLongPoll ||
          "Sent, waiting for bot to claim ({elapsed} elapsed, usually seconds to 1 min). Reply will appear automatically"
        : isQueuedNotWoken
        ? roomsCopy.externalBotWaitingLongQueued ||
          "Message is queued while retrying wake ({elapsed} elapsed). The reply will appear automatically"
        : roomsCopy.externalBotWaitingLong ||
          "External Bot is still working ({elapsed} elapsed). The reply will appear automatically, no refresh needed";
      const rawBotId = String(
        detail.botId ||
          (String(detail.id || "").startsWith("__bot_draft__:") ? String(detail.id).slice("__bot_draft__:".length) : "")
      ).trim();
      const rawDeliveryId = String(pendingUserItem?.deliveryId || (!pendingUserItem?._optimistic ? "stale" : "")).trim();
      const canCancelWait = Boolean(rawBotId && rawDeliveryId);
      return {
        phase: "external_waiting_long",
        label: String(tpl).replace("{elapsed}", elapsed),
        toolName: "",
        toolDisplayName: "",
        toolDescription: "",
        ...(rawBotId ? { botId: rawBotId } : {}),
        ...(rawDeliveryId ? { deliveryId: rawDeliveryId } : {}),
        canCancelWait,
        cancelLabel: String(roomsCopy.externalBotCancelWaitBtn || "Cancel wait"),
      };
    }
    return {
      phase: "external_waiting",
      label: isWaitingSignalPoll
        ? roomsCopy.externalBotWaitingPollBadge || "Waiting for bot to claim (usually seconds to 1 min)"
        : roomsCopy.externalBotWaitingShort || sessCopy.runningWaiting || "Sent to external Bot, waiting for reply...",
      toolName: "",
      toolDisplayName: "",
      toolDescription: "",
    };
  }
  if (items.length === 0) {
    return {
      phase: "waiting",
      label: sessCopy.runningWaiting || "等待响应中…",
      toolName: "",
      toolDisplayName: "",
      toolDescription: "",
    };
  }
  let lastItem = items[items.length - 1];
  if (lastItem && lastItem.kind === "user" && lastItem._optimisticAnswered) {
    lastItem = [...items].reverse().find((it) => !(it && it.kind === "user" && it._optimisticAnswered)) || null;
  }
  if (!lastItem || lastItem.kind === "user") {
    return {
      phase: "waiting",
      label: sessCopy.runningWaiting || "等待响应中…",
      toolName: "",
      toolDisplayName: "",
      toolDescription: "",
    };
  }
  if (lastItem.kind === "assistant") {
    return {
      phase: "generating",
      label: sessCopy.runningGenerating || "生成中…",
      toolName: "",
      toolDisplayName: "",
      toolDescription: "",
    };
  }
  if (lastItem.kind === "thinking" || lastItem.kind === "thought") {
    return {
      phase: "thinking",
      label: sessCopy.runningThinking || "思考中…",
      toolName: "",
      toolDisplayName: "",
      toolDescription: "",
    };
  }
  if (lastItem.kind === "process_group" || lastItem.kind === "tool_group") {
    const steps = Array.isArray(lastItem.steps) ? lastItem.steps : [];
    const activeStep =
      steps.slice().reverse().find((s) => s?.status === "running") ||
      (steps.length > 0 ? steps[steps.length - 1] : null);
    if (activeStep) {
      const sk = String(activeStep.stepKind || "").toLowerCase();
      if (sk === "thinking" || sk === "thought") {
        return {
          phase: "thinking",
          label: sessCopy.runningThinking || "思考中…",
          toolName: "",
          toolDisplayName: "",
          toolDescription: "",
        };
      }
      if (sk === "commentary") {
        return {
          phase: "generating",
          label: sessCopy.runningGenerating || "生成中…",
          toolName: "",
          toolDisplayName: "",
          toolDescription: "",
        };
      }
      if (sk === "collab") {
        const peerShort = shortenRunningToolName(activeStep.collab?.peerTitle || activeStep.name || "");
        return {
          phase: "tool",
          label: sessCopy.runningTool || "调用工具中…",
          toolName: peerShort,
          toolDisplayName: peerShort,
          toolDescription: "",
        };
      }
      return classifyRunningToolStep(activeStep, sessCopy, toolOpts);
    }
    const legacyTools = Array.isArray(lastItem.tools) ? lastItem.tools : [];
    if (legacyTools.length > 0) {
      const lastTool = legacyTools[legacyTools.length - 1];
      return classifyRunningToolStep({ name: lastTool?.name || "" }, sessCopy, toolOpts);
    }
    const latestVar = String(lastItem.latestSummary?.variant || "").toLowerCase();
    if (latestVar === "thinking") {
      return {
        phase: "thinking",
        label: sessCopy.runningThinking || "思考中…",
        toolName: "",
        toolDisplayName: "",
        toolDescription: "",
      };
    }
    if (latestVar === "commentary") {
      return {
        phase: "generating",
        label: sessCopy.runningGenerating || "生成中…",
        toolName: "",
        toolDisplayName: "",
        toolDescription: "",
      };
    }
    if (latestVar) {
      return classifyRunningToolStep({ variant: latestVar, name: lastItem.latestSummary?.text || "" }, sessCopy, toolOpts);
    }
  }
  return {
    phase: "waiting",
    label: sessCopy.runningWaiting || "等待响应中…",
    toolName: "",
    toolDisplayName: "",
    toolDescription: "",
  };
}

export function parseAskOptionDisplay(rawLabel) {
  const text = String(rawLabel || "").trim();
  const prefixMatch = text.match(/^(?:\((?:Recommended|recommended|推奨)\)|（推荐）)\s*(.+)$/);
  if (prefixMatch && prefixMatch[1]) {
    return { label: prefixMatch[1].trim(), recommended: true, raw: text };
  }
  const suffixMatch = text.match(/^(.+?)\s*(?:\((?:Recommended|recommended|推奨)\)|（推荐）)$/);
  if (suffixMatch && suffixMatch[1]) {
    return { label: suffixMatch[1].trim(), recommended: true, raw: text };
  }
  return { label: text, recommended: false, raw: text };
}

export function formatAskReplyText(questions, selectedMap, customMap = null) {
  const list = Array.isArray(questions) ? questions : [];
  if (!list.length) return "";
  const hasSelMap = Boolean(selectedMap && typeof selectedMap.get === "function");
  const hasCustomMap = Boolean(customMap && typeof customMap.get === "function");
  if (!hasSelMap && !hasCustomMap) return "";
  const answered = [];
  for (let qIdx = 0; qIdx < list.length; qIdx += 1) {
    const q = list[qIdx];
    if (!q) continue;
    const picked = hasSelMap ? selectedMap.get(qIdx) : null;
    const opts = Array.isArray(q.options) ? q.options : [];
    const labels = [];
    if (picked && picked.size > 0) {
      Array.from(picked)
        .sort((a, b) => a - b)
        .forEach((oIdx) => {
          const opt = opts[oIdx];
          const raw = typeof opt === "string" ? opt : opt?.label || opt?.description || "";
          const cleaned = parseAskOptionDisplay(raw).label;
          if (cleaned) labels.push(cleaned);
        });
    }
    const customEntry = hasCustomMap ? customMap.get(qIdx) : null;
    const customText = customEntry ? String(customEntry.text || "").trim() : "";
    if (customText && (customEntry.enabled || opts.length === 0)) {
      labels.push(customText);
    }
    if (labels.length > 0) {
      answered.push({ qIdx, q, labels });
    }
  }
  if (answered.length === 0) return "";
  if (list.length === 1) {
    const first = answered[0].labels;
    return first.length === 1 ? first[0] : first.map((l) => `- ${l}`).join("\n");
  }
  return answered
    .map((entry, idx) => {
      const label = entry.q.header || String(entry.q.question || "").slice(0, 48) || `#${entry.qIdx + 1}`;
      return `${idx + 1}. ${label}: ${entry.labels.join(", ")}`;
    })
    .join("\n");
}

export function renderPendingAskCardMarkup(
  detail,
  {
    UI_COPY,
    ICONS,
    selectedAskOptions = null,
    customAskDrafts = null,
    canReply = Boolean(detail?.canReply),
    canStop = Boolean(detail?.canStop),
    sending = false,
    stopping = false,
  } = {}
) {
  if (!detail || detail.status !== "waiting") return "";
  const questions = Array.isArray(detail.pendingQuestion?.questions) ? detail.pendingQuestion.questions : [];
  if (questions.length === 0) return "";

  const verifyResult = Boolean(detail.pendingQuestion?.resultVerification);
  const sessCopy = UI_COPY?.session || {};
  const title = sessCopy.askCardTitle || "Awaiting Your Input";
  const singleHint = sessCopy.askSingleHint || "Single choice";
  const multiHint = sessCopy.askMultiHint || "Multi-select";
  const recBadge = sessCopy.askRecommended || "Recommended";
  const otherLabel = sessCopy.askOtherOption || "Other (custom reply)";
  const otherPlaceholder = sessCopy.askOtherPlaceholder || "Type a custom answer or note";
  const sendLabel = sessCopy.askSendReply || "Send Selected";
  const fillLabel = sessCopy.askFillInput || "Edit in Input";
  const hintText = verifyResult
    ? sessCopy.verifyResultQuestion || "Check the conversation and enter the result"
    : sessCopy.askReplyHint || "Pick an option, type a custom reply below, or stop this session";
  const stopLabel = stopping ? sessCopy.stopping || "Stopping..." : sessCopy.stopShort || sessCopy.stop || "Stop";
  const stopIcon = ICONS?.stop || "";

  let hasOptions = false;
  let hasSelection = false;
  const hasCustomMap = Boolean(customAskDrafts && typeof customAskDrafts.get === "function");

  const questionsHtml = questions
    .map((q, qIdx) => {
      const opts = Array.isArray(q?.options) ? q.options : [];
      if (opts.length > 0) hasOptions = true;
      const pickedSet = selectedAskOptions && typeof selectedAskOptions.get === "function" ? selectedAskOptions.get(qIdx) : null;
      if (pickedSet && pickedSet.size > 0) hasSelection = true;
      const customEntry = hasCustomMap ? customAskDrafts.get(qIdx) : null;
      const customText = customEntry ? String(customEntry.text || "") : "";
      const isCustomSelected = Boolean(
        customEntry && (customEntry.enabled || (opts.length === 0 && customText.trim()))
      );
      if (isCustomSelected && customText.trim()) hasSelection = true;

      const modeTag = opts.length > 0 ? (q.multiSelect ? multiHint : singleHint) : "";
      const qHeader = String(q?.header || "").trim();
      const qPrompt = String(verifyResult ? sessCopy.verifyResultQuestion || q?.question || "" : q?.question || "").trim();

      const customOptionHtml =
        canReply && !verifyResult
          ? opts.length > 0
            ? `<div class="ask-option-custom${isCustomSelected ? " is-selected" : ""}" data-q-idx="${qIdx}">
                <button
                  type="button"
                  class="ask-custom-toggle"
                  data-action="toggle-ask-custom"
                  data-session-id="${esc(detail.id || "")}"
                  data-q-idx="${qIdx}"
                  aria-pressed="${isCustomSelected ? "true" : "false"}"
                >
                  <span class="ask-opt-indicator${q.multiSelect ? " is-multi" : ""}" aria-hidden="true">${isCustomSelected ? (q.multiSelect ? "✓" : "●") : ""}</span>
                  <span class="ask-custom-toggle-label">${esc(otherLabel)}</span>
                </button>
                <input
                  type="text"
                  class="ask-custom-option-input"
                  data-ask-custom-session="${esc(detail.id || "")}"
                  data-q-idx="${qIdx}"
                  value="${esc(customText)}"
                  placeholder="${esc(otherPlaceholder)}"
                  autocomplete="off"
                />
              </div>`
            : `<div class="ask-option-custom is-freeonly${isCustomSelected ? " is-selected" : ""}" data-q-idx="${qIdx}">
                <input
                  type="text"
                  class="ask-custom-option-input"
                  data-ask-custom-session="${esc(detail.id || "")}"
                  data-q-idx="${qIdx}"
                  value="${esc(customText)}"
                  placeholder="${esc(otherPlaceholder)}"
                  autocomplete="off"
                />
              </div>`
          : "";

      const optsHtml =
        opts.length || customOptionHtml
          ? `<div class="ask-options-list" role="${q.multiSelect ? "group" : "radiogroup"}" aria-label="${esc(qPrompt || title)}">
              ${opts
                .map((opt, oIdx) => {
                  const rawLabel = typeof opt === "string" ? opt : opt?.label || "";
                  const optDesc = typeof opt === "object" && opt ? String(opt.description || "").trim() : "";
                  const parsed = parseAskOptionDisplay(rawLabel);
                  const isSelected = Boolean(pickedSet && pickedSet.has(oIdx));
                  const checkGlyph = isSelected ? (q.multiSelect ? "✓" : "●") : "";
                  const innerHtml = `
                    <span class="ask-opt-indicator${q.multiSelect ? " is-multi" : ""}" aria-hidden="true">${checkGlyph}</span>
                    <span class="ask-opt-content">
                      <span class="ask-opt-main">
                        <span class="ask-opt-index">${oIdx + 1}.</span>
                        <span class="ask-opt-label">${esc(parsed.label)}</span>
                        ${parsed.recommended ? `<span class="ask-opt-badge">${esc(recBadge)}</span>` : ""}
                      </span>
                      ${optDesc ? `<span class="ask-opt-desc">${esc(optDesc)}</span>` : ""}
                    </span>
                  `;
                  if (!canReply) {
                    return `<div class="ask-option-btn is-readonly">${innerHtml}</div>`;
                  }
                  return `
                    <button
                      type="button"
                      class="ask-option-btn${isSelected ? " is-selected" : ""}"
                      data-action="toggle-ask-option"
                      data-session-id="${esc(detail.id || "")}"
                      data-q-idx="${qIdx}"
                      data-opt-idx="${oIdx}"
                      aria-pressed="${isSelected ? "true" : "false"}"
                    >${innerHtml}</button>
                  `;
                })
                .join("")}
              ${customOptionHtml}
            </div>`
          : "";

      return `
        <div class="ask-question-item">
          ${
            qHeader || modeTag
              ? `<div class="ask-q-meta">
                  ${qHeader ? `<span class="ask-q-header">${esc(qHeader)}</span>` : ""}
                  ${modeTag ? `<span class="ask-q-mode">${esc(modeTag)}</span>` : ""}
                </div>`
              : ""
          }
          ${qPrompt ? `<div class="ask-q-prompt">${esc(qPrompt)}</div>` : ""}
          ${optsHtml}
        </div>
      `;
    })
    .join("");

  const showSendActions = canReply && (hasOptions || verifyResult || questions.length > 0);
  const showStopBtn = Boolean(canStop);
  const actionsHtml =
    showSendActions || showStopBtn
      ? `<div class="ask-card-actions">
          ${
            showSendActions
              ? `<button type="button" class="btn btn-gold btn-compact" data-action="send-ask-reply" data-session-id="${esc(detail.id || "")}" ${
                  (hasSelection || verifyResult) && !sending ? "" : "disabled"
                }>${esc(verifyResult ? sessCopy.verifyResultSend || sendLabel : sendLabel)}</button>
                ${verifyResult ? "" : `<button type="button" class="btn btn-ghost btn-compact" data-action="fill-ask-reply" data-session-id="${esc(detail.id || "")}" ${
                  hasSelection && !sending ? "" : "disabled"
                }>${esc(fillLabel)}</button>`}`
              : ""
          }
          ${
            showStopBtn
              ? `<button type="button" class="btn btn-danger btn-compact" data-action="stop-session" ${stopping ? "disabled" : ""}>${stopIcon}<span>${esc(
                  stopLabel
                )}</span></button>`
              : ""
          }
        </div>`
      : "";

  const verifyDraftText = hasCustomMap ? String(customAskDrafts.get(-1)?.text || "") : "";
  const customInputHtml =
    canReply && verifyResult
      ? `<input type="text" id="ask-custom-input" class="permission-deny-input" data-ask-custom-session="${esc(detail.id || "")}" value="${esc(verifyDraftText)}" placeholder="${esc(sessCopy.verifyResultRequired || "Enter the verified task result")}" autocomplete="off" />`
      : "";

  return `
    <section class="ask-question-card" data-ask-session="${esc(detail.id || "")}" role="region" aria-label="${esc(title)}">
      <div class="ask-card-head">
        <span class="ask-card-dot" aria-hidden="true"></span>
        <span class="ask-card-tag">${esc(title)}</span>
        ${questions.length > 1 ? `<span class="ask-card-count">${questions.length}</span>` : ""}
      </div>
      <div class="ask-card-questions">${questionsHtml}</div>
      ${customInputHtml}
      <div class="ask-card-foot">
        <span class="ask-card-hint">${esc(hintText)}</span>
        ${actionsHtml}
      </div>
    </section>
  `;
}

export function renderTimelineRunningBarMarkup(detail, { UI_COPY, localizeToolMeta, now } = {}) {
  const info = resolveRunningPhaseInfo(detail, { UI_COPY, localizeToolMeta, ...(now !== undefined ? { now } : {}) });
  if (!info) return "";
  if (info.phase === "generating") {
    const items = Array.isArray(detail?.timeline) ? detail.timeline : [];
    const tailItem = items.length > 0 ? items[items.length - 1] : null;
    if (
      tailItem &&
      tailItem.kind === "assistant" &&
      !tailItem.isStageReply &&
      String(tailItem.text || "").trim().length > 0
    ) {
      return "";
    }
  }
  const toolDisplay = info.toolDisplayName || info.toolName;
  const toolTitle = info.toolDescription || info.toolName;
  const toolHtml = toolDisplay
    ? `<span class="timeline-running-tool" title="${esc(toolTitle)}">${esc(toolDisplay)}</span>`
    : "";
  const isExternalWait = info.phase === "external_waiting" || info.phase === "external_waiting_long";
  const isLongWait = info.phase === "external_waiting_long";
  const extraClass = isExternalWait ? ` is-external-wait${isLongWait ? " is-long-wait" : ""}` : "";
  const cancelHtml =
    isLongWait && info.canCancelWait && info.botId && info.deliveryId
      ? `<button type="button" class="btn btn-compact btn-ghost timeline-running-cancel-btn" data-action="cancel-external-bot-wait" data-bot-id="${esc(info.botId)}" data-delivery-id="${esc(info.deliveryId)}">${esc(info.cancelLabel || "Cancel wait")}</button>`
      : "";
  const deliveryAttr = info.deliveryId ? ` data-delivery-id="${esc(info.deliveryId)}"` : "";
  return `<div class="timeline-running-bar${extraClass}" role="status" aria-live="polite" data-phase="${esc(info.phase)}" data-tool="${esc(info.toolName)}" data-tool-display="${esc(toolDisplay)}"${deliveryAttr}><span class="timeline-running-dot" aria-hidden="true"></span><span class="timeline-running-label">${esc(info.label)}</span>${toolHtml}${cancelHtml}</div>`;
}
