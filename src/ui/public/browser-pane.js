const EXT_RE = /^(?:[mc]?js|tsx?|jsx|json|mdx?|s?css|less|html?|xml|svg|ya?ml|toml|ini|env|txt|log|lock|py|rb|go|rs|java|kts?|[ch](?:pp)?|cs|php|sh|ps1|bat|cmd|sql|[ct]sv|pdf|docx?|xlsx?|pptx?|png|jpe?g|webp|gif|ico|bmp|mp[34]|webm|mov|wav|zip|tar|gz|7z|rar|exe|msi|dmg|apk|wasm|map|bak|tmp|vue)$/;
const e = (v) => String(v ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

export function isAllowedBrowserUrl(raw) {
  try {
    const u = new URL(String(raw || "").trim());
    return (u.protocol === "http:" || u.protocol === "https:") && Boolean(u.hostname);
  } catch { return false; }
}

export function parseBrowserUrlInput(raw, { requireScheme = false } = {}) {
  const s = String(raw || "").trim();
  if (!s || /\s/.test(s) || /^[a-zA-Z]:[\\/]/.test(s)) return "";
  if (/^https?:\/\//i.test(s)) return isAllowedBrowserUrl(s) ? new URL(s).href : "";
  if (!requireScheme && /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?(?:[/?#].*)?$/i.test(s)) {
    return isAllowedBrowserUrl(`http://${s}`) ? new URL(`http://${s}`).href : "";
  }
  if (requireScheme || /^[a-zA-Z][a-zA-Z0-9+.-]*:(?!\d{1,5}(?:$|[/?#]))/.test(s)) return "";
  const ip = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?::\d{1,5})?(?:[/?#].*)?$/.exec(s);
  if (ip) return [ip[1], ip[2], ip[3], ip[4]].some((n) => +n > 255) || !isAllowedBrowserUrl(`http://${s}`) ? "" : new URL(`http://${s}`).href;
  const d = /^([a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+)(?::(\d{1,5}))?([/?#].*)?$/.exec(s);
  if (!d) return "";
  const ls = d[1].toLowerCase().split("."), tld = ls[ls.length - 1];
  if (!/^(?:[a-z]{2,24}|xn--[a-z0-9-]{2,})$/.test(tld) || (!d[2] && !d[3] && ls.length === 2 && EXT_RE.test(tld))) return "";
  return isAllowedBrowserUrl(`https://${s}`) ? new URL(`https://${s}`).href : "";
}

export function formatBrowserTabTitle(url, customTitle = "") {
  const t = String(customTitle || "").trim();
  if (t) return t.length > 40 ? `${t.slice(0, 39)}…` : t;
  try { const u = new URL(url), h = u.hostname.replace(/^www\./i, ""); return u.port ? `${h}:${u.port}` : h || url; } catch { return String(url || "").slice(0, 40) || "Web"; }
}

export function buildBrowserIframeSandbox(url, locOrigin) {
  try { const u = new URL(url); if (locOrigin && u.origin === locOrigin && !u.pathname.startsWith("/p/")) return "allow-scripts allow-forms allow-popups"; } catch {}
  return "allow-scripts allow-forms allow-same-origin allow-popups allow-popups-to-escape-sandbox";
}

export function loadSavedBrowserTabs(saved) {
  return Array.isArray(saved) ? saved.filter((t) => t && isAllowedBrowserUrl(t.url)).slice(0, 6).map((t, i) => {
    const u = new URL(t.url).href;
    return {
      id: String(t.id || `b:${i}`),
      kind: "browser",
      url: u,
      title: formatBrowserTabTitle(u, t.title),
      ownerKey: typeof t.ownerKey === "string" ? t.ownerKey : "",
      h: [u],
      hi: 0,
      bk: false,
      fw: false,
      err: "",
      n: 0,
    };
  }) : [];
}

export function formatPickedElementSnippet(el, { isLocalFile = false, fileLabel = "" } = {}) {
  if (!el || typeof el !== "object") return "";
  const sel = String(el.selector || el.tag || "element").trim();
  const src = isLocalFile
    ? String(fileLabel || el.pageTitle || "HTML")
    : String(el.url || el.pageTitle || "Web");
  const lines = [`\`[${isLocalFile ? "HTML" : "Web"}] ${src}\` > \`${sel}\``];
  const txt = String(el.text || "").replace(/\s+/g, " ").trim().slice(0, 280);
  if (txt) lines.push(`> ${txt}`);
  const comment = String(el.comment || "").trim();
  if (comment) lines.push(`Comment: ${comment}`);
  const html = String(el.outerHtml || "").trim().slice(0, 600);
  if (html && !txt) {
    lines.push("```html", html, "```");
  }
  return `${lines.join("\n")}\n\n`;
}

export function buildHtmlPreviewPickerScript(token, labels = {}) {
  const safeTok = /^[a-f0-9]{16,64}$/.test(String(token || "")) ? String(token) : "";
  if (!safeTok) return "";
  const safeLabels = {
    comment: String(labels.comment || "Comment").slice(0, 40),
    addToChat: String(labels.addToChat || "Add to Chat").slice(0, 40),
    placeholder: String(labels.placeholder || "Add a comment, Enter to attach").slice(0, 80),
    send: String(labels.send || "Add").slice(0, 24),
    cancel: String(labels.cancel || "Cancel").slice(0, 24),
  };
  return `<script data-lmcp-picker="1">(() => {
  const TOK = ${JSON.stringify(safeTok)};
  const DEF_L = ${JSON.stringify(safeLabels)};
  let cleanupFn = null;
  const stop = (notify) => {
    if (cleanupFn) { const fn = cleanupFn; cleanupFn = null; fn(Boolean(notify)); }
  };
  const start = (labels) => {
    stop(false);
    const L = Object.assign({}, DEF_L, labels && typeof labels === "object" ? labels : {});
    const root = document.createElement("div");
    root.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483646;font-family:system-ui,-apple-system,sans-serif;";
    const box = document.createElement("div");
    box.style.cssText = "position:fixed;pointer-events:none;border:2px solid #2f81f7;background:rgba(47,129,247,0.16);border-radius:2px;box-sizing:border-box;display:none;";
    const tip = document.createElement("div");
    tip.style.cssText = "position:fixed;pointer-events:none;background:#161b22;color:#e6edf3;font-size:12px;line-height:1.2;padding:3px 6px;border-radius:3px;border:1px solid #30363d;white-space:nowrap;max-width:260px;overflow:hidden;text-overflow:ellipsis;display:none;";
    const bar = document.createElement("div");
    bar.style.cssText = "position:fixed;pointer-events:auto;background:#111318;color:#f4f4f5;border:1px solid #2f333c;border-radius:999px;padding:4px 6px;display:none;align-items:center;gap:4px;box-shadow:0 8px 24px rgba(0,0,0,0.45);font-size:13px;";
    const mkBtn = (text, accent) => {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = text;
      b.style.cssText = "border:0;border-radius:999px;padding:5px 10px;font-size:13px;line-height:1;cursor:pointer;white-space:nowrap;" + (accent ? "background:#dfb053;color:#16130d;font-weight:600;" : "background:transparent;color:#f4f4f5;");
      return b;
    };
    const btnComment = mkBtn(L.comment, false);
    const btnAdd = mkBtn(L.addToChat, true);
    const btnCancel = mkBtn("x", false);
    btnCancel.style.padding = "5px 8px";
    bar.append(btnComment, btnAdd, btnCancel);
    const cWrap = document.createElement("div");
    cWrap.style.cssText = "position:fixed;pointer-events:auto;background:#111318;color:#f4f4f5;border:1px solid #2f333c;border-radius:6px;padding:6px;display:none;align-items:center;gap:6px;box-shadow:0 8px 24px rgba(0,0,0,0.45);";
    const cInp = document.createElement("input");
    cInp.type = "text";
    cInp.placeholder = L.placeholder;
    cInp.style.cssText = "width:200px;max-width:58vw;background:#1c1f26;color:#f4f4f5;border:1px solid #353b45;border-radius:3px;padding:5px 8px;font-size:13px;outline:none;";
    const cSend = mkBtn(L.send, true);
    cSend.style.borderRadius = "3px";
    cWrap.append(cInp, cSend);
    root.append(box, tip, bar, cWrap);
    (document.documentElement || document.body).appendChild(root);
    let locked = null;
    const isOwn = (el) => el && (el === root || root.contains(el));
    const buildSel = (el) => {
      if (!el || el.nodeType !== 1) return "";
      if (el.id) return "#" + el.id.replace(/[^a-zA-Z0-9_-]/g, "\\\\$&");
      const parts = []; let cur = el; let d = 0;
      while (cur && cur.nodeType === 1 && d < 4) {
        let seg = cur.tagName.toLowerCase();
        if (cur.id) { seg += "#" + cur.id.replace(/[^a-zA-Z0-9_-]/g, "\\\\$&"); parts.unshift(seg); break; }
        const cls = typeof cur.className === "string" ? cur.className.trim().split(/\\s+/).filter(Boolean).slice(0, 2) : [];
        if (cls.length) seg += "." + cls.map((c) => c.replace(/[^a-zA-Z0-9_-]/g, "\\\\$&")).join(".");
        const p = cur.parentElement;
        if (p) { const same = Array.from(p.children).filter((c) => c.tagName === cur.tagName); if (same.length > 1) seg += ":nth-of-type(" + (same.indexOf(cur) + 1) + ")"; }
        parts.unshift(seg); cur = p; d += 1;
      }
      return parts.join(" > ");
    };
    const showBox = (el) => {
      const r = el.getBoundingClientRect();
      box.style.display = "block";
      box.style.left = Math.max(0, r.left) + "px";
      box.style.top = Math.max(0, r.top) + "px";
      box.style.width = Math.max(2, r.width) + "px";
      box.style.height = Math.max(2, r.height) + "px";
      tip.textContent = el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") + "  " + Math.round(r.width) + "x" + Math.round(r.height);
      tip.style.display = "block";
      tip.style.left = Math.max(4, Math.min(window.innerWidth - 200, r.left)) + "px";
      tip.style.top = Math.max(4, r.top >= 26 ? r.top - 24 : r.bottom + 4) + "px";
    };
    const place = (node, r) => {
      node.style.display = "flex";
      const nh = node.offsetHeight || 36; const nw = node.offsetWidth || 200;
      node.style.top = Math.round(r.bottom + nh + 10 <= window.innerHeight ? r.bottom + 8 : Math.max(6, r.top - nh - 8)) + "px";
      node.style.left = Math.round(Math.max(6, Math.min(window.innerWidth - nw - 6, r.left))) + "px";
    };
    const send = (el, comment) => {
      const r = el.getBoundingClientRect();
      const rawHtml = String(el.outerHTML || "");
      parent.postMessage({ type: "lmcp-html-element-picked", token: TOK, element: {
        pageTitle: document.title || "", tag: el.tagName.toLowerCase(), id: el.id || "",
        classes: typeof el.className === "string" ? el.className.trim().slice(0, 160) : "",
        selector: buildSel(el),
        text: String(el.innerText || el.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 400),
        comment: String(comment || "").trim().slice(0, 600),
        outerHtml: rawHtml.length > 1200 ? rawHtml.slice(0, 1197) + "..." : rawHtml,
        rect: { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) },
      }}, "*");
      stop(false);
    };
    const onMove = (ev) => { if (!locked && !isOwn(ev.target) && ev.target?.nodeType === 1) showBox(ev.target); };
    const onClick = (ev) => { if (isOwn(ev.target)) return; ev.preventDefault(); ev.stopPropagation(); if (ev.target?.nodeType === 1) { locked = ev.target; showBox(locked); cWrap.style.display = "none"; place(bar, locked.getBoundingClientRect()); } };
    const onScroll = () => { if (!locked) return; const r = locked.getBoundingClientRect(); showBox(locked); if (bar.style.display !== "none") place(bar, r); if (cWrap.style.display !== "none") place(cWrap, r); };
    const onKey = (ev) => { if (ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); stop(true); } };
    btnAdd.addEventListener("click", (ev) => { ev.preventDefault(); ev.stopPropagation(); if (locked) send(locked, ""); });
    btnComment.addEventListener("click", (ev) => { ev.preventDefault(); ev.stopPropagation(); if (locked) { bar.style.display = "none"; place(cWrap, locked.getBoundingClientRect()); cInp.focus(); } });
    btnCancel.addEventListener("click", (ev) => { ev.preventDefault(); ev.stopPropagation(); stop(true); });
    cSend.addEventListener("click", (ev) => { ev.preventDefault(); ev.stopPropagation(); if (locked) send(locked, cInp.value); });
    cInp.addEventListener("keydown", (ev) => { ev.stopPropagation(); if (ev.key === "Enter") { ev.preventDefault(); if (locked) send(locked, cInp.value); } else if (ev.key === "Escape") { ev.preventDefault(); stop(true); } });
    document.addEventListener("mousemove", onMove, true);
    document.addEventListener("click", onClick, true);
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("scroll", onScroll, true);
    cleanupFn = (notify) => {
      document.removeEventListener("mousemove", onMove, true);
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("scroll", onScroll, true);
      root.remove();
      if (notify) parent.postMessage({ type: "lmcp-html-picker-cancelled", token: TOK }, "*");
    };
  };
  window.addEventListener("message", (ev) => {
    const d = ev.data;
    if (!d || typeof d !== "object" || d.token !== TOK) return;
    if (d.type === "lmcp-picker-start") start(d.labels);
    else if (d.type === "lmcp-picker-stop") stop(false);
  });
})();</script>`;
}

export function renderRightBrowserMarkup({ tab, isDesktopNative, locOrigin, wb, icons, picking = false, shotBusy = false, expanded = false, canReply = false, quickAskDraft = "" }) {
  if (!tab) return "";
  const u = String(tab.url || ""), ext = wb.bExt || "External";
  const pickTip = isDesktopNative ? (picking ? (wb.bPickStop || "Cancel selection") : (wb.bPick || "Select element")) : (wb.bPickDesktopOnly || "Element picker requires desktop app");
  const shotTip = wb.bShot || "Capture screenshot";
  const bt = (a, ic, dis, ex = "") => `<button type="button" class="btn btn-icon btn-compact" data-action="${a}"${dis ? " disabled" : ""}${ex}>${ic}</button>`;
  const bk = Boolean(tab.bk || tab.canGoBack || (tab.hi ?? tab.historyIdx) > 0);
  const fw = Boolean(tab.fw || tab.canGoForward || ((tab.h || tab.history) && (tab.hi ?? tab.historyIdx) < (tab.h || tab.history).length - 1));
  let same = false;
  try { same = Boolean(locOrigin) && new URL(u).origin === locOrigin; } catch {}
  const pickIcon = icons.inspect || icons.target || icons.globe;
  const shotIcon = icons.camera || icons.image || icons.globe;
  const pickCls = picking ? " is-active-tool" : "";
  const pickBtn = isDesktopNative
    ? `<button type="button" class="btn btn-icon btn-compact${pickCls}" data-action="b-pick" title="${e(pickTip)}" aria-label="${e(pickTip)}" aria-pressed="${picking ? "true" : "false"}">${pickIcon}</button>`
    : `<button type="button" class="btn btn-icon btn-compact" data-action="b-pick" disabled title="${e(pickTip)}" aria-label="${e(pickTip)}">${pickIcon}</button>`;
  const shotBtn = isDesktopNative
    ? `<button type="button" class="btn btn-icon btn-compact" data-action="b-shot"${shotBusy ? " disabled" : ""} title="${e(shotTip)}" aria-label="${e(shotTip)}">${shotIcon}</button>`
    : "";
  const bar = `<div class="wb-b-bar">${bt("b-bk", icons.back, !bk)}${bt("b-fw", icons.chevronRight, !fw)}${bt("b-rl", icons.refresh)}<input id="wb-b-url" class="wb-b-url" type="text" value="${e(u)}" autocomplete="off" spellcheck="false"/>${pickBtn}${shotBtn}${bt("b-ext", icons.externalLink, 0, ` data-url="${e(u)}" title="${e(ext)}" aria-label="${e(ext)}"`)}</div>`;
  const quickBar = canReply
    ? `<form id="wb-b-quick-form" class="wb-b-quick"${expanded ? "" : " hidden"}><input id="wb-b-quick-input" class="wb-b-quick-input" type="text" value="${e(quickAskDraft)}" placeholder="${e(wb.bQuickAsk || "Ask anything about this page...")}" autocomplete="off" /><button type="submit" class="btn btn-gold btn-compact" aria-label="${e(wb.bPickSend || "Add")}">${icons.arrowUp || icons.chevronRight}</button></form>`
    : "";
  const err = tab.err || tab.error;
  if (err) return `${bar}<div class="wb-b-st is-fb" data-bt="${e(tab.id)}"><div class="wb-b-c"><div class="wb-b-u">${e(u)}</div><div>${e(err)}</div><button type="button" class="btn btn-gold btn-compact" data-action="b-ext" data-url="${e(u)}">${icons.externalLink}<span>${e(ext)}</span></button></div></div>${quickBar}`;
  if (isDesktopNative) return `${bar}<div class="wb-b-st is-fb" id="wb-b-st" data-bt="${e(tab.id)}" data-bu="${e(u)}"><div class="wb-b-c">${icons.globe}<span>${e(formatBrowserTabTitle(u, tab.title))}</span></div></div>${quickBar}`;
  const hint = same ? "" : `<div class="wb-b-bar is-h"><span>${e(formatBrowserTabTitle(u))}</span><button type="button" class="btn btn-compact" data-action="b-ext" data-url="${e(u)}">${icons.externalLink}<span>${e(ext)}</span></button></div>`;
  return `${bar}${hint}<div class="wb-b-st" id="wb-b-st" data-bt="${e(tab.id)}"><iframe class="wb-b-fr" data-bf="${e(tab.id)}" data-n="${e(tab.n || 0)}" src="${e(u)}" sandbox="${e(buildBrowserIframeSandbox(u, locOrigin))}" referrerpolicy="no-referrer"></iframe></div>${quickBar}`;
}
