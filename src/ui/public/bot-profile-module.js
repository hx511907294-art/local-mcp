// Bot profile sheet modeled after the mobile-first Bot detail flow:
// clickable avatar header -> profile home (Library / Computer / Connectors /
// Automations / Skills / Notifications) + top-right overflow menu (Copy ID / Delete Bot).

function defaultEsc(v) {
  return String(v ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function safeExternalUrl(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  try {
    const parsed = new URL(s);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") return parsed.href;
  } catch {}
  return "";
}

function safeImageSrc(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  if (s.startsWith("/api/ui/")) return s;
  return safeExternalUrl(s);
}

const URL_EXTRACT_RE = /https?:\/\/[^\s<>()[\]"'`]+/gi;

function trimTrailingPunct(url) {
  return String(url || "").replace(/[.,;:!?)\]}'"`。，；：！？）]+$/g, "");
}

function formatHostAndPath(href) {
  try {
    const u = new URL(href);
    const p = u.pathname && u.pathname !== "/" ? u.pathname : "";
    const out = `${u.hostname}${p}`;
    return out.length > 64 ? `${out.slice(0, 61)}...` : out;
  } catch {
    return href.slice(0, 64);
  }
}

export function extractBotLibraryItems({ sessionDetail = null, memoryTopics = [], soul = "", memory = "" } = {}) {
  const media = [];
  const links = [];
  const files = [];
  const seenUrls = new Set();
  const seenMedia = new Set();

  const timeline = Array.isArray(sessionDetail?.timeline) ? sessionDetail.timeline : [];
  for (let i = timeline.length - 1; i >= 0; i -= 1) {
    const item = timeline[i];
    if (!item || typeof item !== "object") continue;
    const when = String(item.timestamp || item.createdAt || "").trim();
    const atts = Array.isArray(item.attachments) ? item.attachments : [];
    for (const att of atts) {
      if (!att || typeof att !== "object") continue;
      const name = String(att.name || att.fileName || att.id || "File").trim();
      const rawUrl = att.url || (att.id ? `/api/ui/attachments/file?id=${encodeURIComponent(att.id)}` : "");
      const mime = String(att.mime || att.contentType || "").toLowerCase();
      const isImg = att.kind === "image" || mime.startsWith("image/");
      if (isImg) {
        const src = safeImageSrc(rawUrl);
        if (src && !seenMedia.has(src)) {
          seenMedia.add(src);
          media.push({ kind: "media", id: `m:${src}`, title: name, src, subtitle: mime || "image", when });
        }
      } else if (rawUrl) {
        const href = rawUrl.startsWith("/api/ui/") ? rawUrl : safeExternalUrl(rawUrl);
        if (href && !seenUrls.has(href)) {
          seenUrls.add(href);
          files.push({ kind: "file", id: `f:${href}`, title: name, href, subtitle: mime || "file", when });
        }
      }
    }
    const text = String(item.text || item.content || item.prompt || "");
    if (text) {
      const mdImgRe = /!\[([^\]]*)\]\(([^)\s]+)\)/g;
      let im;
      while ((im = mdImgRe.exec(text)) !== null) {
        const src = safeImageSrc(im[2]);
        if (src && !seenMedia.has(src)) {
          seenMedia.add(src);
          media.push({ kind: "media", id: `m:${src}`, title: im[1] || formatHostAndPath(src), src, subtitle: "image", when });
        }
      }
      const matches = text.match(URL_EXTRACT_RE) || [];
      for (const rawMatch of matches) {
        const href = safeExternalUrl(trimTrailingPunct(rawMatch));
        if (!href || seenUrls.has(href) || seenMedia.has(href)) continue;
        seenUrls.add(href);
        links.push({ kind: "link", id: `l:${href}`, title: formatHostAndPath(href), href, subtitle: href, when });
      }
    }
  }

  for (const docText of [soul, memory]) {
    if (!docText) continue;
    const matches = String(docText).match(URL_EXTRACT_RE) || [];
    for (const rawMatch of matches) {
      const href = safeExternalUrl(trimTrailingPunct(rawMatch));
      if (!href || seenUrls.has(href)) continue;
      seenUrls.add(href);
      links.push({ kind: "link", id: `l:${href}`, title: formatHostAndPath(href), href, subtitle: href, when: "" });
    }
  }

  const topics = Array.isArray(memoryTopics)
    ? memoryTopics.filter((name) => typeof name === "string" && name.trim()).map((name) => ({
        kind: "file",
        id: `t:${name}`,
        title: name,
        href: "",
        subtitle: "memory/" + name,
        when: "",
      }))
    : [];

  return {
    all: [...media, ...links, ...files, ...topics],
    media,
    links,
    files: [...files, ...topics],
    counts: {
      all: media.length + links.length + files.length + topics.length,
      media: media.length,
      links: links.length,
    },
  };
}

function renderProfileHeader({ title = "", showBack = true, backAction = "bot-profile-back", showMenu = false, menuOpen = false, showSearch = false, searchOpen = false, copy = {}, icons = {}, esc = defaultEsc } = {}) {
  return `
    <div class="bp-head">
      <div class="bp-head-left">
        ${
          showBack
            ? `<button type="button" class="bp-circle-btn" data-action="${esc(backAction)}" aria-label="${esc(copy.botProfileBack || "Back")}">${icons.back || "&lt;"}</button>`
            : ""
        }
      </div>
      ${title ? `<h3 class="bp-head-title">${esc(title)}</h3>` : `<span class="bp-head-spacer"></span>`}
      <div class="bp-head-right">
        ${
          showSearch
            ? `<button type="button" class="bp-circle-btn${searchOpen ? " is-active" : ""}" data-action="bot-profile-lib-toggle-search" aria-label="${esc(copy.botProfileLibSearchPlaceholder || "Search")}">${icons.search || "Q"}</button>`
            : ""
        }
        ${
          showMenu
            ? `
              <div class="bp-menu-wrap">
                <button type="button" class="bp-circle-btn${menuOpen ? " is-active" : ""}" data-action="bot-profile-menu-toggle" aria-haspopup="menu" aria-expanded="${menuOpen ? "true" : "false"}" aria-label="${esc(copy.botProfileMoreActions || "More options")}">${icons.moreHorizontal || "..."}</button>
                ${
                  menuOpen
                    ? `
                      <div class="bp-overflow-menu" role="menu">
                        <button type="button" class="bp-overflow-item" role="menuitem" data-action="bot-profile-copy-id">
                          ${icons.copy || ""}<span>${esc(copy.botProfileCopyId || "Copy ID")}</span>
                        </button>
                        <div class="bp-overflow-sep" role="separator"></div>
                        <button type="button" class="bp-overflow-item is-danger" role="menuitem" data-action="bot-delete-prompt">
                          ${icons.trash || ""}<span>${esc(copy.botDelete || "Delete Bot")}</span>
                        </button>
                      </div>
                    `
                    : ""
                }
              </div>
            `
            : ""
        }
      </div>
    </div>
  `;
}

export function renderBotProfileModalMarkup({
  profile,
  bot = null,
  copy = {},
  icons = {},
  esc = defaultEsc,
  engineLabel = (e) => e,
  renderBotAvatar = () => "",
  avatarState = "idle",
  stateLabel = "",
  followPointer = true,
  saving = false,
} = {}) {
  if (!profile) return "";
  const activeBot = bot || profile.bot || { botId: profile.botId, name: profile.name || profile.botId };
  const isExternal = activeBot.runtimeKind === "external";
  const view = profile.view || "home";
  const name = activeBot.name || profile.botId;
  const botId = activeBot.botId || profile.botId;
  const automations = Array.isArray(profile.automations) ? profile.automations : [];
  const enabledAutos = automations.filter((a) => a && a.enabled).length;
  const connectors = Array.isArray(profile.connectors) ? profile.connectors : [];
  const enabledConns = connectors.filter((cItem) => cItem && cItem.enabled).length;
  const assignedSkills = Array.isArray(activeBot.skills) ? activeBot.skills.filter(Boolean) : [];
  const localSkills = Array.isArray(profile.localSkills) ? profile.localSkills : [];
  const totalSkillCount = Number.isFinite(profile.localSkillsCount) && profile.localSkillsCount > 0
    ? profile.localSkillsCount
    : assignedSkills.length;
  const notifyEnabled = activeBot.guardrails?.notificationsEnabled !== false;
  const lib = extractBotLibraryItems({
    sessionDetail: profile.sessionDetail,
    memoryTopics: profile.memoryTopics,
    soul: profile.soul,
    memory: profile.memory,
  });

  if (view === "confirm-delete") {
    const bodyTemplate = isExternal
      ? (copy.botDeleteExternalConfirmBody || 'Delete external bot "{name}"? Its pairing credentials will be revoked and it will be removed from rooms. This cannot be undone.')
      : (copy.botDeleteConfirmBody || 'Delete "{name}"? Its config, memory, and schedules will be removed. The bound engine chat history will be kept.');
    const bodyText = bodyTemplate.replace("{name}", name);
    return `
      <div class="modal-backdrop bp-backdrop" data-action="close-modals">
        <div class="modal-card bp-sheet" id="bot-profile-modal" data-stop-prop="1" data-bp-view="confirm-delete" role="dialog" aria-modal="true" aria-label="${esc(copy.botDeleteConfirmTitle || "Delete Bot")}">
          ${renderProfileHeader({
            title: copy.botDeleteConfirmTitle || "Delete Bot",
            backAction: profile.confirmFrom ? "bot-profile-close" : "bot-profile-back",
            copy,
            icons,
            esc,
          })}
          <div class="bp-body bp-confirm-body">
            <div class="bp-confirm-card">
              <div class="bp-confirm-icon" aria-hidden="true">${icons.trash || ""}</div>
              <p class="bp-confirm-text">${esc(bodyText)}</p>
              <div class="bp-confirm-id">${esc(botId)}</div>
              ${profile.error ? `<div class="bp-error" role="alert">${esc(profile.error)}</div>` : ""}
              <div class="bp-confirm-actions">
                <button type="button" class="btn" data-action="${profile.confirmFrom ? "bot-profile-close" : "bot-profile-back"}" ${saving ? "disabled" : ""}>${esc(copy.cancelBtn || "Cancel")}</button>
                <button type="button" class="btn bp-danger-btn" data-action="bot-delete-confirm" data-bot-id="${esc(botId)}" ${saving ? "disabled" : ""}>${esc(saving ? (copy.botDeleting || "Deleting...") : (copy.botDeleteConfirmBtn || "Delete"))}</button>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  if (view === "library") {
    const tab = ["all", "media", "links"].includes(profile.libTab) ? profile.libTab : "all";
    const query = String(profile.libQuery || "").trim().toLowerCase();
    const rawList = tab === "media" ? lib.media : tab === "links" ? lib.links : lib.all;
    const items = query
      ? rawList.filter((it) => `${it.title} ${it.subtitle}`.toLowerCase().includes(query))
      : rawList;
    const rowsHtml = items.length
      ? items.map((it) => {
          if (it.kind === "media") {
            return `
              <button type="button" class="bp-lib-row" data-action="bot-profile-preview-media" data-src="${esc(it.src)}" data-alt="${esc(it.title)}">
                <span class="bp-lib-thumb"><img src="${esc(it.src)}" alt="${esc(it.title)}" loading="lazy" /></span>
                <span class="bp-lib-meta">
                  <strong class="bp-lib-title">${esc(it.title)}</strong>
                  <span class="bp-lib-sub">${esc(it.when || it.subtitle)}</span>
                </span>
                <span class="bp-row-chev">${icons.chevronRight || ""}</span>
              </button>
            `;
          }
          if (it.href) {
            return `
              <a class="bp-lib-row" href="${esc(it.href)}" target="_blank" rel="noopener noreferrer">
                <span class="bp-lib-thumb is-glyph">${it.kind === "link" ? (icons.globe || "") : (icons.fileText || icons.fileRead || "")}</span>
                <span class="bp-lib-meta">
                  <strong class="bp-lib-title">${esc(it.title)}</strong>
                  <span class="bp-lib-sub">${esc(it.subtitle)}</span>
                </span>
                <span class="bp-row-chev">${icons.arrowUpRight || icons.chevronRight || ""}</span>
              </a>
            `;
          }
          return `
            <div class="bp-lib-row is-static">
              <span class="bp-lib-thumb is-glyph">${icons.fileText || icons.fileRead || ""}</span>
              <span class="bp-lib-meta">
                <strong class="bp-lib-title">${esc(it.title)}</strong>
                <span class="bp-lib-sub">${esc(it.subtitle)}</span>
              </span>
            </div>
          `;
        }).join("")
      : `<div class="bp-empty">${esc(copy.botProfileLibEmpty || "Nothing here yet")}</div>`;
    return `
      <div class="modal-backdrop bp-backdrop" data-action="close-modals">
        <div class="modal-card bp-sheet" id="bot-profile-modal" data-stop-prop="1" data-bp-view="library" role="dialog" aria-modal="true" aria-label="${esc(copy.botProfileLibrary || "Library")}">
          ${renderProfileHeader({
            title: copy.botProfileLibrary || "Library",
            showSearch: true,
            searchOpen: Boolean(profile.libSearchOpen),
            copy,
            icons,
            esc,
          })}
          <div class="bp-body">
            ${
              profile.libSearchOpen
                ? `<div class="bp-search-wrap"><input type="search" class="field-input bp-search-input" id="bp-library-search" value="${esc(profile.libQuery || "")}" placeholder="${esc(copy.botProfileLibSearchPlaceholder || "Search library...")}" /></div>`
                : ""
            }
            <div class="bp-tabs" role="tablist">
              <button type="button" role="tab" aria-selected="${tab === "all" ? "true" : "false"}" class="bp-tab${tab === "all" ? " is-active" : ""}" data-action="bot-profile-lib-tab" data-tab="all">${esc(copy.botProfileLibAll || "All")}</button>
              <button type="button" role="tab" aria-selected="${tab === "media" ? "true" : "false"}" class="bp-tab${tab === "media" ? " is-active" : ""}" data-action="bot-profile-lib-tab" data-tab="media">${esc(copy.botProfileLibMedia || "Media")}</button>
              <button type="button" role="tab" aria-selected="${tab === "links" ? "true" : "false"}" class="bp-tab${tab === "links" ? " is-active" : ""}" data-action="bot-profile-lib-tab" data-tab="links">${esc(copy.botProfileLibLinks || "Links")}</button>
            </div>
            <div class="bp-group">${rowsHtml}</div>
          </div>
        </div>
      </div>
    `;
  }

  if (view === "automations") {
    const bodyHtml = automations.length
      ? automations.map((a) => `
          <div class="bp-row is-static">
            <span class="bp-row-main">
              <strong class="bp-row-label">${esc(a.name || a.id)}</strong>
              ${a.when || a.source ? `<span class="bp-row-sub">${esc(a.when || a.source)}</span>` : ""}
            </span>
            <button type="button" role="switch" aria-checked="${a.enabled ? "true" : "false"}" class="bp-switch${a.enabled ? " is-on" : ""}" data-action="bot-profile-automation-toggle" data-automation-id="${esc(a.id)}" ${saving ? "disabled" : ""} aria-label="${esc(a.name || a.id)}"><span class="bp-switch-knob"></span></button>
          </div>
        `).join("")
      : `<div class="bp-empty">${esc(copy.botProfileAutomationsEmpty || "No automations yet")}</div>`;
    return `
      <div class="modal-backdrop bp-backdrop" data-action="close-modals">
        <div class="modal-card bp-sheet" id="bot-profile-modal" data-stop-prop="1" data-bp-view="automations" role="dialog" aria-modal="true" aria-label="${esc(copy.botAutomationsTitle || "Automations")}">
          ${renderProfileHeader({ title: copy.botAutomationsTitle || "Automations", copy, icons, esc })}
          <div class="bp-body"><div class="bp-group">${bodyHtml}</div></div>
        </div>
      </div>
    `;
  }

  if (view === "connectors") {
    const bodyHtml = connectors.length
      ? connectors.map((conn) => `
          <div class="bp-row is-static">
            <span class="bp-row-main">
              <strong class="bp-row-label">${esc(conn.label || conn.kind)}</strong>
              <span class="bp-row-sub">${esc(conn.status || "")}</span>
            </span>
            <button type="button" role="switch" aria-checked="${conn.enabled ? "true" : "false"}" class="bp-switch${conn.enabled ? " is-on" : ""}" data-action="bot-profile-connector-toggle" data-connector-kind="${esc(conn.kind)}" data-next-enabled="${conn.enabled ? "0" : "1"}" ${saving ? "disabled" : ""} aria-label="${esc(conn.label || conn.kind)}"><span class="bp-switch-knob"></span></button>
          </div>
        `).join("")
      : `<div class="bp-empty">${esc(copy.botProfileConnectorsEmpty || "No connectors yet")}</div>`;
    return `
      <div class="modal-backdrop bp-backdrop" data-action="close-modals">
        <div class="modal-card bp-sheet" id="bot-profile-modal" data-stop-prop="1" data-bp-view="connectors" role="dialog" aria-modal="true" aria-label="${esc(copy.botConnectorsTitle || "Connectors")}">
          ${renderProfileHeader({ title: copy.botConnectorsTitle || "Connectors", copy, icons, esc })}
          <div class="bp-body"><div class="bp-group">${bodyHtml}</div></div>
        </div>
      </div>
    `;
  }

  if (view === "skills") {
    const query = String(profile.skillQuery || "").trim().toLowerCase();
    const filteredAssigned = query ? assignedSkills.filter((s) => String(s).toLowerCase().includes(query)) : assignedSkills;
    const filteredLocal = query ? localSkills.filter((s) => `${s.name} ${s.description}`.toLowerCase().includes(query)) : localSkills;
    return `
      <div class="modal-backdrop bp-backdrop" data-action="close-modals">
        <div class="modal-card bp-sheet" id="bot-profile-modal" data-stop-prop="1" data-bp-view="skills" role="dialog" aria-modal="true" aria-label="${esc(copy.botProfileSkills || "Skills")}">
          ${renderProfileHeader({ title: copy.botProfileSkills || "Skills", copy, icons, esc })}
          <div class="bp-body">
            <div class="bp-search-wrap"><input type="search" class="field-input bp-search-input" id="bp-skills-search" value="${esc(profile.skillQuery || "")}" placeholder="${esc(copy.botProfileLibSearchPlaceholder || "Search skills...")}" /></div>
            ${
              filteredAssigned.length
                ? `<div class="bp-section-label">${esc(copy.botProfileSkillsAssigned || "Assigned skills")}</div>
                   <div class="bp-group">${filteredAssigned.map((s) => `<div class="bp-row is-static"><span class="bp-row-main"><strong class="bp-row-label">${esc(s)}</strong></span></div>`).join("")}</div>`
                : ""
            }
            <div class="bp-section-label">${esc(copy.botProfileSkillsLocal || "Local skills")}</div>
            <div class="bp-group">
              ${
                filteredLocal.length
                  ? filteredLocal.map((s) => `<div class="bp-row is-static"><span class="bp-row-main"><strong class="bp-row-label">${esc(s.name)}</strong>${s.description ? `<span class="bp-row-sub">${esc(s.description)}</span>` : ""}</span></div>`).join("")
                  : `<div class="bp-empty">${esc(copy.botProfileSkillsEmpty || "No skills available")}</div>`
              }
            </div>
          </div>
        </div>
      </div>
    `;
  }

  const runtimeEngine = profile.runtime?.engine || activeBot.defaultEngine || "";
  const hasSession = Boolean(profile.runtime?.sessionId);
  const computerSummary = isExternal
    ? (stateLabel || copy.externalBotExternal || "External Bot")
    : hasSession
      ? `${runtimeEngine ? `${engineLabel(runtimeEngine)} · ` : ""}${stateLabel || ""}`
      : (copy.botProfileUnbound || "No session");
  const connectorSummary = enabledConns > 0
    ? String(copy.botProfileEnabledCount || "{n} enabled").replace("{n}", String(enabledConns))
    : (copy.botProfileNotConfigured || "Not set");
  const autoSummary = String(copy.botProfileEnabledCount || "{n} enabled").replace("{n}", String(enabledAutos));
  const skillSummary = String(copy.botProfileSkillsCount || "{n} skills").replace("{n}", String(totalSkillCount));
  const avatarHtml = renderBotAvatar({
    avatar: activeBot.avatar || "",
    seedName: name,
    state: avatarState,
    size: 76,
    followPointer: Boolean(followPointer),
    showStateDot: true,
    source: isExternal ? activeBot.source || "" : "",
    copy,
  });

  return `
    <div class="modal-backdrop bp-backdrop" data-action="close-modals">
      <div class="modal-card bp-sheet" id="bot-profile-modal" data-stop-prop="1" data-bp-view="home" role="dialog" aria-modal="true" aria-label="${esc(name)}">
        ${renderProfileHeader({
          showBack: true,
          backAction: "bot-profile-close",
          showMenu: true,
          menuOpen: Boolean(profile.menuOpen),
          copy,
          icons,
          esc,
        })}
        <div class="bp-body">
          ${profile.loading ? `<div class="bp-loading-bar" aria-live="polite"></div>` : ""}
          <div class="bp-hero">
            <div class="bp-hero-avatar is-oba">${avatarHtml}</div>
            <h2 class="bp-hero-name">${esc(name)}</h2>
            ${isExternal && activeBot.source ? `<p class="bp-hero-source">${esc(activeBot.source)}</p>` : ""}
            ${activeBot.purpose || activeBot.description ? `<p class="bp-hero-purpose">${esc(activeBot.purpose || activeBot.description)}</p>` : ""}
            ${activeBot.note ? `<p class="bp-hero-note">${esc(activeBot.note)}</p>` : ""}
            ${
              !isExternal
                ? `<div class="bp-hero-actions"><button type="button" class="bp-edit-pill" data-action="bot-profile-edit" data-bot-id="${esc(botId)}">${esc(copy.botProfileEditBtn || "Edit")}</button><button type="button" class="bp-edit-pill bp-share-pill" data-action="open-bot-share-modal" data-bot-id="${esc(botId)}">${icons.share || icons.link || ""}<span>${esc(copy.botShareBtn || "Share Bot")}</span></button></div>`
                : `<button type="button" class="bp-edit-pill" data-action="bot-profile-edit" data-bot-id="${esc(botId)}">${esc(copy.botProfileEditBtn || "Edit")}</button>`
            }
          </div>

          <div class="bp-group">
            <button type="button" class="bp-row" data-action="bot-profile-open-view" data-view="library">
              <span class="bp-row-icon">${icons.folder || icons.layers || ""}</span>
              <span class="bp-row-label">${esc(copy.botProfileLibrary || "Library")}</span>
              ${lib.counts.all > 0 ? `<span class="bp-row-val">${esc(String(lib.counts.all))}</span>` : ""}
              <span class="bp-row-chev">${icons.chevronRight || ""}</span>
            </button>
            <button type="button" class="bp-row" data-action="${hasSession ? "bot-profile-open-session" : (!isExternal ? "bot-profile-edit" : "bot-profile-noop")}" data-bot-id="${esc(botId)}">
              <span class="bp-row-icon">${icons.monitor || icons.cpu || ""}</span>
              <span class="bp-row-label">${esc(copy.botProfileComputer || "Computer")}</span>
              <span class="bp-row-val">${esc(computerSummary)}</span>
              ${!isExternal ? `<span class="bp-row-chev">${icons.chevronRight || ""}</span>` : ""}
            </button>
          </div>

          ${
            !isExternal
              ? `
                <div class="bp-section-label">${esc(copy.botProfileConfigSection || "Configure Bot")}</div>
                <div class="bp-group">
                  <button type="button" class="bp-row" data-action="bot-profile-open-view" data-view="connectors">
                    <span class="bp-row-icon">${icons.globe || icons.radio || ""}</span>
                    <span class="bp-row-label">${esc(copy.botConnectorsTitle || "Connectors")}</span>
                    <span class="bp-row-val">${esc(connectorSummary)}</span>
                    <span class="bp-row-chev">${icons.chevronRight || ""}</span>
                  </button>
                  <button type="button" class="bp-row" data-action="bot-profile-open-view" data-view="automations">
                    <span class="bp-row-icon">${icons.think || icons.refresh || ""}</span>
                    <span class="bp-row-label">${esc(copy.botAutomationsTitle || "Automations")}</span>
                    <span class="bp-row-val">${esc(autoSummary)}</span>
                    <span class="bp-row-chev">${icons.chevronRight || ""}</span>
                  </button>
                  <button type="button" class="bp-row" data-action="bot-profile-open-view" data-view="skills">
                    <span class="bp-row-icon">${icons.sparkles || icons.layers || ""}</span>
                    <span class="bp-row-label">${esc(copy.botProfileSkills || "Skills")}</span>
                    <span class="bp-row-val">${esc(skillSummary)}</span>
                    <span class="bp-row-chev">${icons.chevronRight || ""}</span>
                  </button>
                </div>

                <div class="bp-group bp-notify-card">
                  <div class="bp-row is-static">
                    <span class="bp-row-label">${esc(copy.botProfileNotifyTitle || "Notifications")}</span>
                    <button type="button" role="switch" aria-checked="${notifyEnabled ? "true" : "false"}" class="bp-switch${notifyEnabled ? " is-on" : ""}" data-action="bot-profile-notify-toggle" data-bot-id="${esc(botId)}" ${saving ? "disabled" : ""} aria-label="${esc(copy.botProfileNotifyTitle || "Notifications")}"><span class="bp-switch-knob"></span></button>
                  </div>
                </div>
                <p class="bp-notify-hint">${esc(copy.botProfileNotifyHint || "Get notified when this Bot finishes or needs you")}</p>
              `
              : ""
          }
        </div>
      </div>
    </div>
  `;
}
