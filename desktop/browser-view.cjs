"use strict";

const BROWSER_VIEW_PARTITION = "persist:localmcp-browser";
const MAX_BROWSER_VIEWS = 6;
const MAX_PICK_STR = 400;
const MAX_PICK_HTML = 1200;
const MAX_SCREENSHOT_PNG_BYTES = 1800000;

function isAllowedBrowserNavigationUrl(raw) {
  const s = String(raw || "").trim();
  if (!s) return false;
  try {
    const u = new URL(s);
    return (u.protocol === "http:" || u.protocol === "https:") && Boolean(u.hostname);
  } catch {
    return false;
  }
}

function sanitizeBounds(rect) {
  if (!rect || typeof rect !== "object") return null;
  const x = Math.round(Number(rect.x));
  const y = Math.round(Number(rect.y));
  const width = Math.round(Number(rect.width));
  const height = Math.round(Number(rect.height));
  if (![x, y, width, height].every(Number.isFinite)) return null;
  if (width < 20 || height < 20) return null;
  return { x: Math.max(0, x), y: Math.max(0, y), width, height };
}

function clampStr(raw, maxLen = MAX_PICK_STR) {
  const s = String(raw ?? "").replace(/\s+/g, " ").trim();
  return s.length > maxLen ? `${s.slice(0, maxLen - 1)}...` : s;
}

function sanitizePickedElement(raw, fallbackUrl = "", fallbackTitle = "") {
  if (!raw || typeof raw !== "object" || raw.cancelled) return null;
  const rawUrl = String(raw.url || fallbackUrl || "").trim();
  const url = isAllowedBrowserNavigationUrl(rawUrl) ? rawUrl : (isAllowedBrowserNavigationUrl(fallbackUrl) ? fallbackUrl : "");
  const r = raw.rect && typeof raw.rect === "object" ? raw.rect : {};
  return {
    url,
    pageTitle: clampStr(raw.pageTitle || fallbackTitle || "", 120),
    tag: clampStr(raw.tag || "", 32).toLowerCase(),
    id: clampStr(raw.id || "", 80),
    classes: clampStr(raw.classes || "", 160),
    selector: clampStr(raw.selector || "", 300),
    text: clampStr(raw.text || "", MAX_PICK_STR),
    comment: clampStr(raw.comment || "", 600),
    outerHtml: String(raw.outerHtml || "").trim().slice(0, MAX_PICK_HTML),
    rect: {
      x: Number.isFinite(Number(r.x)) ? Math.round(Number(r.x)) : 0,
      y: Number.isFinite(Number(r.y)) ? Math.round(Number(r.y)) : 0,
      width: Number.isFinite(Number(r.width)) ? Math.round(Number(r.width)) : 0,
      height: Number.isFinite(Number(r.height)) ? Math.round(Number(r.height)) : 0,
    },
  };
}

const PICKER_STOP_SCRIPT = `(() => {
  try {
    if (typeof window.__lmcpPickerCleanup === "function") {
      window.__lmcpPickerCleanup(true);
    }
  } catch {}
  return true;
})();`;

function buildElementPickerScript(labels = {}) {
  const safeLabels = {
    comment: clampStr(labels.comment || "Comment", 40) || "Comment",
    addToChat: clampStr(labels.addToChat || "Add to Chat", 40) || "Add to Chat",
    placeholder: clampStr(labels.placeholder || "Add a comment, Enter to attach", 80) || "Add a comment, Enter to attach",
    send: clampStr(labels.send || "Add", 24) || "Add",
    cancel: clampStr(labels.cancel || "Cancel", 24) || "Cancel",
  };
  return `(() => new Promise((resolve) => {
    try {
      if (typeof window.__lmcpPickerCleanup === "function") {
        window.__lmcpPickerCleanup(true);
      }
    } catch {}
    const L = ${JSON.stringify(safeLabels)};
    const ROOT_ID = "__lmcp_el_picker_root__";
    const oldRoot = document.getElementById(ROOT_ID);
    if (oldRoot) oldRoot.remove();
    const root = document.createElement("div");
    root.id = ROOT_ID;
    root.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483646;font-family:system-ui,-apple-system,sans-serif;";
    const box = document.createElement("div");
    box.style.cssText = "position:fixed;pointer-events:none;border:2px solid #2f81f7;background:rgba(47,129,247,0.16);border-radius:2px;box-sizing:border-box;display:none;";
    const tip = document.createElement("div");
    tip.style.cssText = "position:fixed;pointer-events:none;background:#161b22;color:#e6edf3;font-size:12px;line-height:1.2;padding:3px 6px;border-radius:3px;border:1px solid #30363d;white-space:nowrap;max-width:280px;overflow:hidden;text-overflow:ellipsis;display:none;";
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
    btnCancel.title = L.cancel;
    btnCancel.style.padding = "5px 8px";
    bar.appendChild(btnComment);
    bar.appendChild(btnAdd);
    bar.appendChild(btnCancel);

    const commentWrap = document.createElement("div");
    commentWrap.style.cssText = "position:fixed;pointer-events:auto;background:#111318;color:#f4f4f5;border:1px solid #2f333c;border-radius:6px;padding:6px;display:none;align-items:center;gap:6px;box-shadow:0 8px 24px rgba(0,0,0,0.45);";
    const commentInp = document.createElement("input");
    commentInp.type = "text";
    commentInp.placeholder = L.placeholder;
    commentInp.style.cssText = "width:220px;max-width:60vw;background:#1c1f26;color:#f4f4f5;border:1px solid #353b45;border-radius:3px;padding:5px 8px;font-size:13px;outline:none;";
    const commentSend = mkBtn(L.send, true);
    commentSend.style.borderRadius = "3px";
    commentWrap.appendChild(commentInp);
    commentWrap.appendChild(commentSend);

    root.appendChild(box);
    root.appendChild(tip);
    root.appendChild(bar);
    root.appendChild(commentWrap);
    (document.documentElement || document.body).appendChild(root);

    let locked = null;
    let done = false;
    const isOwn = (el) => el && (el === root || root.contains(el));
    const buildSel = (el) => {
      if (!el || el.nodeType !== 1) return "";
      if (el.id) return "#" + el.id.replace(/[^a-zA-Z0-9_-]/g, "\\\\$&");
      const parts = [];
      let cur = el;
      let depth = 0;
      while (cur && cur.nodeType === 1 && depth < 4) {
        let seg = cur.tagName.toLowerCase();
        if (cur.id) { seg += "#" + cur.id.replace(/[^a-zA-Z0-9_-]/g, "\\\\$&"); parts.unshift(seg); break; }
        const cls = typeof cur.className === "string" ? cur.className.trim().split(/\\s+/).filter(Boolean).slice(0, 2) : [];
        if (cls.length) seg += "." + cls.map((c) => c.replace(/[^a-zA-Z0-9_-]/g, "\\\\$&")).join(".");
        const parent = cur.parentElement;
        if (parent) {
          const same = Array.from(parent.children).filter((ch) => ch.tagName === cur.tagName);
          if (same.length > 1) seg += ":nth-of-type(" + (same.indexOf(cur) + 1) + ")";
        }
        parts.unshift(seg);
        cur = parent;
        depth += 1;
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
      const cls = typeof el.className === "string" ? el.className.trim().split(/\\s+/).filter(Boolean).slice(0, 2).join(".") : "";
      tip.textContent = el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") + (cls ? "." + cls : "") + "  " + Math.round(r.width) + "x" + Math.round(r.height);
      tip.style.display = "block";
      const tipTop = r.top >= 26 ? r.top - 24 : Math.min(window.innerHeight - 24, r.bottom + 4);
      tip.style.left = Math.max(4, Math.min(window.innerWidth - 220, r.left)) + "px";
      tip.style.top = Math.max(4, tipTop) + "px";
    };
    const placeFloating = (node, r) => {
      node.style.display = "flex";
      const nh = node.offsetHeight || 36;
      const nw = node.offsetWidth || 220;
      const top = r.bottom + nh + 10 <= window.innerHeight ? r.bottom + 8 : Math.max(6, r.top - nh - 8);
      const left = Math.max(6, Math.min(window.innerWidth - nw - 6, r.left));
      node.style.top = Math.round(top) + "px";
      node.style.left = Math.round(left) + "px";
    };
    const serialize = (el, commentText) => {
      const r = el.getBoundingClientRect();
      const rawHtml = String(el.outerHTML || "");
      return {
        url: location.href,
        pageTitle: document.title || "",
        tag: el.tagName.toLowerCase(),
        id: el.id || "",
        classes: typeof el.className === "string" ? el.className.trim().slice(0, 160) : "",
        selector: buildSel(el),
        text: String(el.innerText || el.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 400),
        comment: String(commentText || "").trim().slice(0, 600),
        outerHtml: rawHtml.length > 1200 ? rawHtml.slice(0, 1197) + "..." : rawHtml,
        rect: { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) },
      };
    };
    const finish = (payload) => {
      if (done) return;
      done = true;
      document.removeEventListener("mousemove", onMove, true);
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("scroll", onScroll, true);
      if (window.__lmcpPickerCleanup === cleanup) delete window.__lmcpPickerCleanup;
      root.remove();
      resolve(payload);
    };
    const cleanup = (cancelled) => finish(cancelled ? { cancelled: true } : null);
    window.__lmcpPickerCleanup = cleanup;
    const onMove = (ev) => {
      if (locked || isOwn(ev.target)) return;
      if (ev.target && ev.target.nodeType === 1) showBox(ev.target);
    };
    const onClick = (ev) => {
      if (isOwn(ev.target)) return;
      ev.preventDefault();
      ev.stopPropagation();
      if (ev.target && ev.target.nodeType === 1) {
        locked = ev.target;
        const r = locked.getBoundingClientRect();
        showBox(locked);
        commentWrap.style.display = "none";
        placeFloating(bar, r);
      }
    };
    const onScroll = () => {
      if (!locked) return;
      const r = locked.getBoundingClientRect();
      showBox(locked);
      if (bar.style.display !== "none") placeFloating(bar, r);
      if (commentWrap.style.display !== "none") placeFloating(commentWrap, r);
    };
    const onKey = (ev) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        finish({ cancelled: true });
      }
    };
    btnAdd.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      if (locked) finish(serialize(locked, ""));
    });
    btnComment.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      if (!locked) return;
      bar.style.display = "none";
      placeFloating(commentWrap, locked.getBoundingClientRect());
      commentInp.focus();
    });
    btnCancel.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      finish({ cancelled: true });
    });
    commentSend.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      if (locked) finish(serialize(locked, commentInp.value));
    });
    commentInp.addEventListener("keydown", (ev) => {
      ev.stopPropagation();
      if (ev.key === "Enter") {
        ev.preventDefault();
        if (locked) finish(serialize(locked, commentInp.value));
      } else if (ev.key === "Escape") {
        ev.preventDefault();
        finish({ cancelled: true });
      }
    });
    document.addEventListener("mousemove", onMove, true);
    document.addEventListener("click", onClick, true);
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("scroll", onScroll, true);
  }))();`;
}

function createDesktopBrowserViewHost({
  WebContentsView,
  session = null,
  getWindow = () => null,
  onState = () => {},
  maxViews = MAX_BROWSER_VIEWS,
} = {}) {
  const views = new Map();
  let activeTabId = "";
  let attachedTabId = "";
  let pickingTabId = "";
  let pickSeq = 0;
  let sessionConfigured = false;

  function stopPickerForTab(tabId) {
    const targetId = tabId || pickingTabId;
    if (!targetId) return;
    if (pickingTabId === targetId) pickingTabId = "";
    const rec = views.get(targetId);
    const wc = rec?.view?.webContents;
    if (wc && !wc.isDestroyed?.() && typeof wc.executeJavaScript === "function") {
      try {
        void Promise.resolve(wc.executeJavaScript(PICKER_STOP_SCRIPT, true)).catch(() => {});
      } catch {}
    }
    if (rec) emitState(targetId, rec, { picking: false });
  }

  function ensureIsolatedSession() {
    if (sessionConfigured || !session || typeof session.fromPartition !== "function") return;
    sessionConfigured = true;
    try {
      const iso = session.fromPartition(BROWSER_VIEW_PARTITION);
      if (iso && typeof iso.setPermissionRequestHandler === "function") {
        iso.setPermissionRequestHandler((_wc, _permission, callback) => {
          callback(false);
        });
      }
      if (iso && typeof iso.setPermissionCheckHandler === "function") {
        iso.setPermissionCheckHandler(() => false);
      }
    } catch {}
  }

  function detachActive() {
    if (pickingTabId) stopPickerForTab(pickingTabId);
    if (!attachedTabId) return;
    const win = getWindow();
    const rec = views.get(attachedTabId);
    attachedTabId = "";
    if (!win || win.isDestroyed?.() || !rec?.view) return;
    try {
      win.contentView?.removeChildView?.(rec.view);
    } catch {}
  }

  function emitState(tabId, rec, extra = {}) {
    if (!rec?.view?.webContents || rec.view.webContents.isDestroyed?.()) return;
    const wc = rec.view.webContents;
    let url = rec.lastUrl || "";
    let title = rec.lastTitle || "";
    let canGoBack = false;
    let canGoForward = false;
    try {
      const liveUrl = typeof wc.getURL === "function" ? wc.getURL() : "";
      if (isAllowedBrowserNavigationUrl(liveUrl)) url = liveUrl;
      if (typeof wc.getTitle === "function") title = wc.getTitle() || title;
      canGoBack = Boolean(wc.navigationHistory?.canGoBack?.() ?? wc.canGoBack?.());
      canGoForward = Boolean(wc.navigationHistory?.canGoForward?.() ?? wc.canGoForward?.());
    } catch {}
    rec.lastUrl = url;
    rec.lastTitle = title;
    onState({
      tabId,
      url,
      title,
      canGoBack,
      canGoForward,
      ...extra,
    });
  }

  function destroyTab(tabId) {
    const rec = views.get(tabId);
    if (!rec) return false;
    if (pickingTabId === tabId) pickingTabId = "";
    if (attachedTabId === tabId) detachActive();
    if (activeTabId === tabId) activeTabId = "";
    views.delete(tabId);
    try {
      const wc = rec.view?.webContents;
      if (wc && !wc.isDestroyed?.()) {
        if (typeof wc.destroy === "function") wc.destroy();
        else if (typeof wc.close === "function") wc.close({ waitForBeforeUnload: false });
      }
    } catch {}
    return true;
  }

  function ensureView(tabId) {
    const existing = views.get(tabId);
    if (existing && !existing.view?.webContents?.isDestroyed?.()) return existing;
    if (existing) views.delete(tabId);
    if (typeof WebContentsView !== "function") return null;

    ensureIsolatedSession();
    if (views.size >= maxViews) {
      const victim = Array.from(views.keys()).find((k) => k !== activeTabId && k !== tabId);
      if (victim) destroyTab(victim);
    }

    const view = new WebContentsView({
      webPreferences: {
        partition: BROWSER_VIEW_PARTITION,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false,
        safeDialogs: true,
        webviewTag: false,
      },
    });
    const rec = { view, lastUrl: "", lastTitle: "" };
    views.set(tabId, rec);

    const wc = view.webContents;
    if (wc && typeof wc.on === "function") {
      wc.on("will-navigate", (event, targetUrl) => {
        if (!isAllowedBrowserNavigationUrl(targetUrl)) {
          event?.preventDefault?.();
          emitState(tabId, rec, { error: "Blocked non-http(s) navigation" });
        }
      });
      wc.on("will-redirect", (event, targetUrl) => {
        if (!isAllowedBrowserNavigationUrl(targetUrl)) {
          event?.preventDefault?.();
          emitState(tabId, rec, { error: "Blocked non-http(s) redirect" });
        }
      });
      wc.on("did-navigate", (_event, navUrl) => {
        if (pickingTabId === tabId) pickingTabId = "";
        if (isAllowedBrowserNavigationUrl(navUrl)) {
          rec.lastUrl = navUrl;
          emitState(tabId, rec, { error: "", picking: false });
        }
      });
      wc.on("did-navigate-in-page", (_event, navUrl) => {
        if (isAllowedBrowserNavigationUrl(navUrl)) {
          rec.lastUrl = navUrl;
          emitState(tabId, rec, { error: "" });
        }
      });
      wc.on("page-title-updated", (_event, title) => {
        rec.lastTitle = String(title || "").trim();
        emitState(tabId, rec);
      });
      wc.on("did-fail-load", (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
        if (!isMainFrame || errorCode === -3) return;
        emitState(tabId, rec, {
          url: isAllowedBrowserNavigationUrl(validatedURL) ? validatedURL : rec.lastUrl,
          error: String(errorDescription || `Load failed (${errorCode})`),
        });
      });
    }
    if (wc && typeof wc.setWindowOpenHandler === "function") {
      wc.setWindowOpenHandler(({ url }) => {
        if (isAllowedBrowserNavigationUrl(url)) {
          void wc.loadURL?.(url)?.catch?.(() => {});
        }
        return { action: "deny" };
      });
    }
    return rec;
  }

  function handleAction(payload = {}) {
    const action = String(payload?.action || "").trim().toLowerCase();
    const tabId = String(payload?.tabId || "").trim();

    if (action === "hide") {
      detachActive();
      return { ok: true, visible: false };
    }
    if (action === "dispose") {
      dispose();
      return { ok: true, disposed: true };
    }
    if (action === "close") {
      return { ok: true, closed: Boolean(tabId && destroyTab(tabId)) };
    }
    if (action === "navigate") {
      const targetUrl = String(payload?.url || "").trim();
      if (!tabId || !isAllowedBrowserNavigationUrl(targetUrl)) {
        return { ok: false, error: "Only http/https URLs are allowed" };
      }
      const rec = ensureView(tabId);
      if (!rec) return { ok: false, error: "WebContentsView unavailable" };
      activeTabId = tabId;
      rec.lastUrl = targetUrl;
      void rec.view.webContents.loadURL?.(targetUrl)?.catch?.((err) => {
        emitState(tabId, rec, { error: String(err?.message || "Load failed") });
      });
      return { ok: true, tabId, url: targetUrl };
    }
    if (action === "sync") {
      const visible = Boolean(payload?.visible);
      if (!visible || !tabId) {
        detachActive();
        return { ok: true, visible: false };
      }
      const bounds = sanitizeBounds(payload?.rect);
      if (!bounds) {
        detachActive();
        return { ok: true, visible: false };
      }
      const win = getWindow();
      if (!win || win.isDestroyed?.() || (win.isMinimized?.() || win.isVisible?.() === false)) {
        detachActive();
        return { ok: true, visible: false };
      }
      const rec = ensureView(tabId);
      if (!rec) return { ok: false, error: "WebContentsView unavailable" };
      const targetUrl = String(payload?.url || "").trim();
      if (!rec.lastUrl && isAllowedBrowserNavigationUrl(targetUrl)) {
        rec.lastUrl = targetUrl;
        void rec.view.webContents.loadURL?.(targetUrl)?.catch?.((err) => {
          emitState(tabId, rec, { error: String(err?.message || "Load failed") });
        });
      }
      if (attachedTabId !== tabId) {
        detachActive();
        try {
          win.contentView?.addChildView?.(rec.view);
          attachedTabId = tabId;
        } catch {}
      }
      activeTabId = tabId;
      try {
        rec.view.setBounds?.(bounds);
      } catch {}
      return { ok: true, visible: true, tabId, bounds };
    }
    if (action === "back" || action === "forward" || action === "reload") {
      const rec = views.get(tabId || activeTabId);
      const wc = rec?.view?.webContents;
      if (!rec || !wc || wc.isDestroyed?.()) return { ok: false, error: "Tab not found" };
      if (pickingTabId === (tabId || activeTabId)) stopPickerForTab(tabId || activeTabId);
      if (action === "back") {
        if (wc.navigationHistory?.canGoBack?.()) wc.navigationHistory.goBack();
        else if (wc.canGoBack?.()) wc.goBack();
      } else if (action === "forward") {
        if (wc.navigationHistory?.canGoForward?.()) wc.navigationHistory.goForward();
        else if (wc.canGoForward?.()) wc.goForward();
      } else {
        wc.reload?.();
      }
      return { ok: true, action, tabId: tabId || activeTabId };
    }
    if (action === "pick-stop") {
      stopPickerForTab(tabId || activeTabId);
      return { ok: true, picking: false, tabId: tabId || activeTabId };
    }
    if (action === "pick-start") {
      const targetId = tabId || activeTabId;
      const rec = views.get(targetId);
      const wc = rec?.view?.webContents;
      if (!rec || !wc || wc.isDestroyed?.() || typeof wc.executeJavaScript !== "function") {
        return { ok: false, error: "Picker unavailable" };
      }
      if (pickingTabId && pickingTabId !== targetId) stopPickerForTab(pickingTabId);
      const seq = ++pickSeq;
      pickingTabId = targetId;
      emitState(targetId, rec, { picking: true });
      const script = buildElementPickerScript(payload?.labels || {});
      return Promise.resolve(wc.executeJavaScript(script, true))
        .then((raw) => {
          if (seq === pickSeq && pickingTabId === targetId) pickingTabId = "";
          const element = sanitizePickedElement(raw, rec.lastUrl, rec.lastTitle);
          emitState(targetId, rec, { picking: false });
          return { ok: true, tabId: targetId, element };
        })
        .catch((err) => {
          if (seq === pickSeq && pickingTabId === targetId) pickingTabId = "";
          emitState(targetId, rec, { picking: false });
          return { ok: false, tabId: targetId, error: String(err?.message || "Picker failed") };
        });
    }
    if (action === "screenshot") {
      const targetId = tabId || activeTabId;
      const rec = views.get(targetId);
      const wc = rec?.view?.webContents;
      if (!rec || !wc || wc.isDestroyed?.() || typeof wc.capturePage !== "function") {
        return { ok: false, error: "Screenshot unavailable" };
      }
      return Promise.resolve(wc.capturePage())
        .then((img) => {
          if (!img) return { ok: false, error: "Empty capture" };
          const size = typeof img.getSize === "function" ? img.getSize() : { width: 0, height: 0 };
          let dataUrl = "";
          if (typeof img.toPNG === "function") {
            const png = img.toPNG();
            if (png && png.length > 0 && png.length <= MAX_SCREENSHOT_PNG_BYTES) {
              dataUrl = `data:image/png;base64,${png.toString("base64")}`;
            }
          }
          if (!dataUrl && typeof img.toJPEG === "function") {
            const jpg = img.toJPEG(88);
            if (jpg && jpg.length > 0) dataUrl = `data:image/jpeg;base64,${jpg.toString("base64")}`;
          }
          if (!dataUrl && typeof img.toDataURL === "function") {
            dataUrl = img.toDataURL();
          }
          if (!dataUrl) return { ok: false, error: "Encode failed" };
          return {
            ok: true,
            tabId: targetId,
            dataUrl,
            width: Number(size?.width || 0),
            height: Number(size?.height || 0),
            url: rec.lastUrl || "",
            title: rec.lastTitle || "",
          };
        })
        .catch((err) => ({ ok: false, tabId: targetId, error: String(err?.message || "Screenshot failed") }));
    }
    return { ok: false, error: `Unsupported browserView action: ${action}` };
  }

  function hide() {
    detachActive();
  }

  function dispose() {
    detachActive();
    for (const tabId of Array.from(views.keys())) {
      destroyTab(tabId);
    }
  }

  return {
    handleAction,
    hide,
    dispose,
    getViewCount: () => views.size,
    getAttachedTabId: () => attachedTabId,
    getPickingTabId: () => pickingTabId,
  };
}

module.exports = {
  BROWSER_VIEW_PARTITION,
  MAX_BROWSER_VIEWS,
  PICKER_STOP_SCRIPT,
  isAllowedBrowserNavigationUrl,
  sanitizeBounds,
  sanitizePickedElement,
  buildElementPickerScript,
  createDesktopBrowserViewHost,
};
