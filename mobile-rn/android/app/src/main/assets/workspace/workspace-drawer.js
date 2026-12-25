(function () {
  "use strict";

  var ICON_SVG = {
    refresh: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 0 1-15.4 6.4L3 16"/><path d="M3 21v-5h5"/><path d="M3 12a9 9 0 0 1 15.4-6.4L21 8"/><path d="M21 3v5h-5"/></svg>',
    close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>',
    folder: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>',
    file: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/></svg>',
    trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/></svg>',
    plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14"/><path d="M5 12h14"/></svg>',
    at: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8"/></svg>',
  };

  var state = {
    theme: "dark",
    visible: false,
    activeTab: "files",
    cwd: "",
    sub: "",
    manualPathDraft: "",
    writable: false,
    entries: [],
    openFilePath: "",
    openFileName: "",
    openFileContent: "",
    openFileOriginal: "",
    openFileEditable: false,
    openFileError: "",
    createOpen: false,
    createKind: "file",
    createName: "",
    confirmDeletePath: "",
    gitData: null,
    gitCommitDetail: null,
    loadingCommit: false,
    shells: [],
    activeShellId: "",
    shellOutput: "",
    shellSeq: 0,
    shellCommandDraft: "",
    shellTimer: null,
    subagents: [],
    copy: {},
    pendingRequests: {},
    reqSeq: 0,
    bannerText: "",
    bannerKind: "",
    loadingFiles: false,
    loadingGit: false,
    loadingShell: false,
  };

  function tr(key) {
    var val = state.copy && state.copy[key];
    return typeof val === "string" && val.length > 0 ? val : key;
  }

  function resolveErrorText(res, fallbackKey) {
    var code = res && typeof res.error === "string" ? res.error : "";
    if (code === "ERR_NO_DEVICE") return tr("errNoDevice");
    if (code === "ERR_BLOCKED_PATH") return tr("errBlockedPath");
    if (code === "ERR_CROSS_ORIGIN") return tr("errCrossOrigin");
    if (code === "ERR_NETWORK") return tr("errNetwork");
    if (code === "ERR_HTTP") {
      return res && res.data && typeof res.data.error === "string" && res.data.error
        ? res.data.error
        : tr("errHttp");
    }
    if (code) return code;
    return tr(fallbackKey || "loadFailed");
  }

  function statusLabel(rawStatus) {
    var s = String(rawStatus || "").trim().toLowerCase();
    if (!s) return "-";
    if (s === "running" || s === "active") return tr("status_running");
    if (s === "waiting" || s === "queued" || s === "pending") return tr("status_waiting");
    if (s === "ready" || s === "idle") return tr("status_ready");
    if (s === "completed" || s === "done" || s === "finished") return tr("status_completed");
    if (s === "stopped" || s === "cancelled" || s === "canceled" || s === "interrupted") return tr("status_stopped");
    if (s === "error" || s === "failed") return tr("status_error");
    return s;
  }

  function joinWorkspacePath(root, rel) {
    var cleanRoot = String(root || "").replace(/[\\/]+$/, "");
    var cleanRel = String(rel || "").replace(/^[\\/]+/, "");
    if (!cleanRoot) return cleanRel;
    if (!cleanRel) return cleanRoot;
    var sep = cleanRoot.indexOf("\\") >= 0 && cleanRoot.indexOf("/") < 0 ? "\\" : "/";
    return cleanRoot + sep + cleanRel.replace(/\//g, sep);
  }

  function esc(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function bridge() {
    return window.LmcpWorkspaceBridge || null;
  }

  function apiRequest(method, pathWithQuery, bodyObj) {
    return new Promise(function (resolve) {
      var b = bridge();
      if (!b || typeof b.request !== "function") {
        resolve({ ok: false, status: 0, error: tr("noBridge") });
        return;
      }
      state.reqSeq += 1;
      var reqId = "req_" + state.reqSeq;
      state.pendingRequests[reqId] = resolve;
      var bodyJson = bodyObj !== undefined && bodyObj !== null ? JSON.stringify(bodyObj) : "";
      b.request(reqId, method, pathWithQuery, bodyJson);
    });
  }

  window.__LMCP_BRIDGE_RESPONSE__ = function (reqId, ok, status, bodyText, errorText) {
    var resolver = state.pendingRequests[reqId];
    if (!resolver) return;
    delete state.pendingRequests[reqId];
    var data = null;
    if (bodyText) {
      try {
        data = JSON.parse(bodyText);
      } catch (_e) {
        data = null;
      }
    }
    resolver({
      ok: Boolean(ok),
      status: Number(status || 0),
      data: data,
      error: errorText || (data && data.error) || "",
    });
  };

  function showBanner(text, kind) {
    state.bannerText = text || "";
    state.bannerKind = kind || "";
    var el = document.getElementById("ws-banner");
    if (!el) return;
    if (!state.bannerText) {
      el.className = "ws-banner is-hidden";
      el.textContent = "";
      return;
    }
    el.className = "ws-banner" + (kind === "error" ? " is-error" : kind === "ok" ? " is-ok" : "");
    el.textContent = state.bannerText;
  }

  function syncShellPolling() {
    if (state.shellTimer) {
      clearInterval(state.shellTimer);
      state.shellTimer = null;
    }
    if (state.visible && state.activeTab === "shell" && state.activeShellId) {
      state.shellTimer = setInterval(function () {
        if (!state.visible || state.activeTab !== "shell" || !state.activeShellId) return;
        pollShellOutput();
      }, 900);
    }
  }

  function applyStaticChrome() {
    document.documentElement.setAttribute("data-theme", state.theme === "light" ? "light" : "dark");
    var tabs = ["files", "git", "shell", "subagents"];
    for (var i = 0; i < tabs.length; i += 1) {
      var id = tabs[i];
      var btn = document.getElementById("tab-" + id);
      if (btn) {
        btn.textContent = tr("tab_" + id);
        btn.className = "ws-tab" + (state.activeTab === id ? " is-active" : "");
      }
      var pane = document.getElementById("pane-" + id);
      if (pane) {
        pane.className = "ws-pane" + (state.activeTab === id ? " is-active" : "");
      }
    }
    var refreshBtn = document.getElementById("btn-refresh");
    if (refreshBtn) {
      refreshBtn.innerHTML = ICON_SVG.refresh;
      refreshBtn.setAttribute("aria-label", tr("refresh"));
    }
    var closeBtn = document.getElementById("btn-close");
    if (closeBtn) {
      closeBtn.innerHTML = ICON_SVG.close;
      closeBtn.setAttribute("aria-label", tr("close"));
    }
  }

  function formatBytes(bytes) {
    var n = Number(bytes || 0);
    if (!n || n < 0) return "0 B";
    if (n < 1024) return n + " B";
    if (n < 1048576) return (n / 1024).toFixed(1) + " KB";
    return (n / 1048576).toFixed(1) + " MB";
  }

  function parentRel(rel) {
    var clean = String(rel || "").replace(/^\/+|\/+$/g, "");
    if (!clean) return "";
    var idx = clean.lastIndexOf("/");
    return idx >= 0 ? clean.slice(0, idx) : "";
  }

  async function loadFiles(cwdOverride, subOverride) {
    var targetCwd = cwdOverride !== undefined ? String(cwdOverride).trim() : state.cwd;
    var targetSub = subOverride !== undefined ? String(subOverride).trim() : state.sub;
    if (!targetCwd) {
      state.entries = [];
      renderFilesPane();
      return;
    }
    state.loadingFiles = true;
    renderFilesPane();
    var qs = "cwd=" + encodeURIComponent(targetCwd);
    if (targetSub) qs += "&sub=" + encodeURIComponent(targetSub);
    var res = await apiRequest("GET", "/api/ui/workspace/files?" + qs, null);
    state.loadingFiles = false;
    if (!res.ok || !res.data || res.data.ok === false) {
      showBanner(resolveErrorText(res, "loadFailed"), "error");
      renderFilesPane();
      return;
    }
    showBanner("", "");
    if (res.data.isFile && res.data.filePath) {
      state.cwd = res.data.cwd || targetCwd;
      state.sub = "";
      state.manualPathDraft = state.cwd;
      await openFile(res.data.filePath);
      return;
    }
    state.cwd = res.data.cwd || targetCwd;
    state.sub = res.data.relPath || "";
    state.manualPathDraft = state.sub ? state.cwd + "/" + state.sub : state.cwd;
    state.writable = Boolean(res.data.writable);
    state.entries = Array.isArray(res.data.entries) ? res.data.entries : [];
    renderFilesPane();
  }

  async function openFile(filePath) {
    state.openFileError = "";
    var qs = "path=" + encodeURIComponent(filePath) + "&cwd=" + encodeURIComponent(state.cwd);
    var res = await apiRequest("GET", "/api/ui/workspace/file?" + qs, null);
    if (!res.ok || !res.data || res.data.ok === false) {
      showBanner(resolveErrorText(res, "loadFailed"), "error");
      return;
    }
    showBanner("", "");
    state.openFilePath = res.data.path || filePath;
    state.openFileName = res.data.name || filePath.split(/[\\/]/).pop() || filePath;
    state.openFileEditable = Boolean(res.data.editable && typeof res.data.content === "string");
    state.openFileContent = typeof res.data.content === "string" ? res.data.content : "";
    state.openFileOriginal = state.openFileContent;
    if (typeof res.data.content !== "string") {
      state.openFileError = res.data.notice || tr("binaryPreview");
    }
    renderFilesPane();
  }

  async function saveOpenFile() {
    if (!state.openFilePath || !state.openFileEditable) return;
    var res = await apiRequest("POST", "/api/ui/workspace/file", {
      path: state.openFilePath,
      content: state.openFileContent,
    });
    if (!res.ok || !res.data || res.data.ok === false) {
      showBanner(resolveErrorText(res, "saveFailed"), "error");
      return;
    }
    state.openFileOriginal = state.openFileContent;
    showBanner(tr("saved"), "ok");
    renderFilesPane();
  }

  async function createEntry() {
    var name = state.createName.trim();
    if (!name || !state.cwd) return;
    var res = await apiRequest("POST", "/api/ui/workspace/create", {
      cwd: state.cwd,
      sub: state.sub,
      kind: state.createKind,
      name: name,
      content: "",
    });
    if (!res.ok || !res.data || res.data.ok === false) {
      showBanner(resolveErrorText(res, "createFailed"), "error");
      return;
    }
    var createdKind = state.createKind;
    state.createOpen = false;
    state.createName = "";
    var createdMsg = tr(createdKind === "dir" ? "createdFolder" : "createdFile").replace("{name}", name);
    showBanner(createdMsg, "ok");
    await loadFiles(state.cwd, state.sub);
  }

  async function deleteEntry(targetPath) {
    if (!state.cwd || !targetPath) return;
    var res = await apiRequest("POST", "/api/ui/workspace/delete", {
      cwd: state.cwd,
      paths: [targetPath],
    });
    state.confirmDeletePath = "";
    if (!res.ok || !res.data || res.data.ok === false) {
      showBanner(resolveErrorText(res, "deleteFailed"), "error");
      renderFilesPane();
      return;
    }
    showBanner(tr("deleted").replace("{count}", "1"), "ok");
    await loadFiles(state.cwd, state.sub);
  }

  function renderFilesPane() {
    var pane = document.getElementById("pane-files");
    if (!pane) return;

    if (state.openFilePath) {
      var dirty = state.openFileContent !== state.openFileOriginal;
      pane.innerHTML =
        '<div class="ws-toolbar">' +
        '  <button type="button" class="ws-btn" id="btn-file-back">' + esc(tr("back")) + "</button>" +
        '  <span class="ws-row-title" style="flex:1">' + esc(state.openFileName) + (dirty ? " *" : "") + "</span>" +
        '  <button type="button" class="ws-btn" id="btn-file-cite">' + ICON_SVG.at + " " + esc(tr("cite")) + "</button>" +
        (state.openFileEditable
          ? '  <button type="button" class="ws-btn ws-btn-accent" id="btn-file-save"' + (dirty ? "" : " disabled") + ">" + esc(tr("save")) + "</button>"
          : "") +
        "</div>" +
        (state.openFileError
          ? '<div class="ws-empty">' + esc(state.openFileError) + "</div>"
          : '<textarea class="ws-editor" id="ws-file-editor"' + (state.openFileEditable ? "" : " readonly") + "></textarea>");

      var backBtn = document.getElementById("btn-file-back");
      if (backBtn) backBtn.onclick = function () { state.openFilePath = ""; renderFilesPane(); };
      var citeBtn = document.getElementById("btn-file-cite");
      if (citeBtn) citeBtn.onclick = function () {
        var b = bridge();
        if (b && typeof b.citeFile === "function") b.citeFile(state.openFilePath);
      };
      var saveBtn = document.getElementById("btn-file-save");
      if (saveBtn) saveBtn.onclick = saveOpenFile;
      var editor = document.getElementById("ws-file-editor");
      if (editor) {
        editor.value = state.openFileContent;
        editor.oninput = function (e) {
          state.openFileContent = e.target.value;
          var sb = document.getElementById("btn-file-save");
          if (sb) sb.disabled = state.openFileContent === state.openFileOriginal;
        };
      }
      return;
    }

    var parts = state.sub ? state.sub.split("/").filter(Boolean) : [];
    var crumbsHtml = '<button type="button" class="ws-crumb' + (parts.length === 0 ? " is-current" : "") + '" data-sub="">/</button>';
    var acc = "";
    for (var i = 0; i < parts.length; i += 1) {
      acc = acc ? acc + "/" + parts[i] : parts[i];
      crumbsHtml += '<button type="button" class="ws-crumb' + (i === parts.length - 1 ? " is-current" : "") + '" data-sub="' + esc(acc) + '">' + esc(parts[i]) + "</button>";
    }

    var createBarHtml = "";
    if (state.createOpen) {
      createBarHtml =
        '<div class="ws-create-bar">' +
        '  <div class="ws-create-row">' +
        '    <button type="button" class="ws-chip' + (state.createKind === "file" ? " is-active" : "") + '" id="btn-kind-file">' + esc(tr("newFile")) + "</button>" +
        '    <button type="button" class="ws-chip' + (state.createKind === "dir" ? " is-active" : "") + '" id="btn-kind-dir">' + esc(tr("newFolder")) + "</button>" +
        "  </div>" +
        '  <div class="ws-create-row">' +
        '    <input type="text" class="ws-input" id="input-create-name" value="' + esc(state.createName) + '" placeholder="' + esc(tr("namePlaceholder")) + '" />' +
        '    <button type="button" class="ws-btn ws-btn-accent" id="btn-create-confirm">' + esc(tr("confirm")) + "</button>" +
        '    <button type="button" class="ws-btn" id="btn-create-cancel">' + esc(tr("cancel")) + "</button>" +
        "  </div>" +
        "</div>";
    }

    var listHtml = "";
    if (!state.cwd) {
      listHtml = '<div class="ws-empty">' + esc(tr("noWorkspace")) + "</div>";
    } else if (state.loadingFiles) {
      listHtml = '<div class="ws-empty">' + esc(tr("loading")) + "</div>";
    } else if (state.entries.length === 0) {
      listHtml = '<div class="ws-empty">' + esc(tr("emptyDir")) + "</div>";
    } else {
      if (state.sub) {
        listHtml +=
          '<div class="ws-row">' +
          '  <div class="ws-row-main" data-nav-parent="1">' +
          '    <div class="ws-row-title">..</div>' +
          '    <div class="ws-row-meta">' + esc(tr("parentDir")) + "</div>" +
          "  </div>" +
          "</div>";
      }
      for (var j = 0; j < state.entries.length; j += 1) {
        var ent = state.entries[j];
        var isDir = ent.kind === "dir";
        var isConfirming = state.confirmDeletePath === ent.path;
        listHtml +=
          '<div class="ws-row">' +
          '  <span style="display:inline-flex;color:' + (isDir ? "var(--accent)" : "var(--text-secondary)") + '">' + (isDir ? ICON_SVG.folder : ICON_SVG.file) + "</span>" +
          '  <div class="ws-row-main" data-kind="' + esc(ent.kind) + '" data-path="' + esc(ent.path) + '" data-rel="' + esc(ent.relPath || "") + '">' +
          '    <div class="ws-row-title">' + esc(ent.name) + "</div>" +
          '    <div class="ws-row-meta">' + (isDir ? esc(tr("folder")) : esc(formatBytes(ent.size))) + "</div>" +
          "  </div>" +
          '  <div class="ws-row-actions">' +
          '    <button type="button" class="ws-icon-btn" data-cite="' + esc(ent.path) + '" aria-label="' + esc(tr("cite")) + '">' + ICON_SVG.at + "</button>" +
          (state.writable
            ? isConfirming
              ? '<button type="button" class="ws-btn ws-btn-danger" data-del-confirm="' + esc(ent.path) + '">' + esc(tr("confirm")) + "</button>"
              : '<button type="button" class="ws-icon-btn" data-del-ask="' + esc(ent.path) + '" aria-label="' + esc(tr("delete")) + '">' + ICON_SVG.trash + "</button>"
            : "") +
          "  </div>" +
          "</div>";
      }
    }

    pane.innerHTML =
      '<div class="ws-toolbar">' +
      '  <input type="text" class="ws-input" id="input-manual-path" value="' + esc(state.manualPathDraft || state.cwd) + '" placeholder="' + esc(tr("pathPlaceholder")) + '" />' +
      '  <button type="button" class="ws-btn" id="btn-path-go">' + esc(tr("go")) + "</button>" +
      (state.writable ? '  <button type="button" class="ws-icon-btn" id="btn-toggle-create" aria-label="' + esc(tr("newFile")) + '">' + ICON_SVG.plus + "</button>" : "") +
      "</div>" +
      '<div class="ws-crumbs" id="ws-crumbs">' + crumbsHtml + "</div>" +
      createBarHtml +
      '<div class="ws-scroll">' + listHtml + "</div>";

    var pathInput = document.getElementById("input-manual-path");
    var goBtn = document.getElementById("btn-path-go");
    var triggerJump = function () {
      var val = pathInput ? pathInput.value.trim() : "";
      if (val) loadFiles(val, "");
    };
    if (pathInput) {
      pathInput.oninput = function (e) { state.manualPathDraft = e.target.value; };
      pathInput.onkeydown = function (e) { if (e.key === "Enter") triggerJump(); };
    }
    if (goBtn) goBtn.onclick = triggerJump;

    var toggleCreateBtn = document.getElementById("btn-toggle-create");
    if (toggleCreateBtn) {
      toggleCreateBtn.onclick = function () {
        state.createOpen = !state.createOpen;
        renderFilesPane();
      };
    }
    var kindFile = document.getElementById("btn-kind-file");
    if (kindFile) kindFile.onclick = function () { state.createKind = "file"; renderFilesPane(); };
    var kindDir = document.getElementById("btn-kind-dir");
    if (kindDir) kindDir.onclick = function () { state.createKind = "dir"; renderFilesPane(); };
    var createInput = document.getElementById("input-create-name");
    if (createInput) {
      createInput.oninput = function (e) { state.createName = e.target.value; };
      createInput.onkeydown = function (e) { if (e.key === "Enter") createEntry(); };
    }
    var createConfirm = document.getElementById("btn-create-confirm");
    if (createConfirm) createConfirm.onclick = createEntry;
    var createCancel = document.getElementById("btn-create-cancel");
    if (createCancel) createCancel.onclick = function () { state.createOpen = false; state.createName = ""; renderFilesPane(); };

    var crumbs = pane.querySelectorAll(".ws-crumb");
    for (var c = 0; c < crumbs.length; c += 1) {
      crumbs[c].onclick = function () {
        loadFiles(state.cwd, this.getAttribute("data-sub") || "");
      };
    }
    var parentEl = pane.querySelector("[data-nav-parent]");
    if (parentEl) {
      parentEl.onclick = function () { loadFiles(state.cwd, parentRel(state.sub)); };
    }
    var rowMains = pane.querySelectorAll(".ws-row-main[data-path]");
    for (var r = 0; r < rowMains.length; r += 1) {
      rowMains[r].onclick = function () {
        var kind = this.getAttribute("data-kind");
        if (kind === "dir") loadFiles(state.cwd, this.getAttribute("data-rel") || "");
        else openFile(this.getAttribute("data-path") || "");
      };
    }
    var citeBtns = pane.querySelectorAll("[data-cite]");
    for (var a = 0; a < citeBtns.length; a += 1) {
      citeBtns[a].onclick = function (e) {
        e.stopPropagation();
        var b = bridge();
        if (b && typeof b.citeFile === "function") b.citeFile(this.getAttribute("data-cite") || "");
      };
    }
    var delAskBtns = pane.querySelectorAll("[data-del-ask]");
    for (var d = 0; d < delAskBtns.length; d += 1) {
      delAskBtns[d].onclick = function (e) {
        e.stopPropagation();
        state.confirmDeletePath = this.getAttribute("data-del-ask") || "";
        renderFilesPane();
      };
    }
    var delConfBtns = pane.querySelectorAll("[data-del-confirm]");
    for (var dc = 0; dc < delConfBtns.length; dc += 1) {
      delConfBtns[dc].onclick = function (e) {
        e.stopPropagation();
        deleteEntry(this.getAttribute("data-del-confirm") || "");
      };
    }
  }

  async function loadGitDiff() {
    if (!state.cwd) {
      state.gitData = null;
      renderGitPane();
      return;
    }
    state.loadingGit = true;
    renderGitPane();
    var res = await apiRequest("GET", "/api/ui/workspace/diff?cwd=" + encodeURIComponent(state.cwd), null);
    state.loadingGit = false;
    if (!res.ok || !res.data || res.data.ok === false) {
      showBanner(resolveErrorText(res, "loadFailed"), "error");
      renderGitPane();
      return;
    }
    showBanner("", "");
    state.gitData = res.data;
    state.gitCommitDetail = null;
    renderGitPane();
  }

  async function loadCommitDetail(hash) {
    if (!state.cwd || !hash) return;
    state.loadingCommit = true;
    renderGitPane();
    var res = await apiRequest("GET", "/api/ui/workspace/commit?cwd=" + encodeURIComponent(state.cwd) + "&hash=" + encodeURIComponent(hash), null);
    state.loadingCommit = false;
    if (!res.ok || !res.data || res.data.ok === false) {
      showBanner(resolveErrorText(res, "loadFailed"), "error");
      renderGitPane();
      return;
    }
    var commit = res.data.commit && typeof res.data.commit === "object" ? res.data.commit : res.data;
    state.gitCommitDetail = commit;
    showBanner("", "");
    renderGitPane();
  }

  function renderDiffHtml(diffText) {
    if (!diffText) return "";
    var lines = String(diffText).split(/\r?\n/).slice(0, 600);
    var html = '<div class="ws-diff-block">';
    for (var i = 0; i < lines.length; i += 1) {
      var line = lines[i];
      var cls = "ws-diff-line";
      if (line.indexOf("+") === 0 && line.indexOf("+++") !== 0) cls += " is-add";
      else if (line.indexOf("-") === 0 && line.indexOf("---") !== 0) cls += " is-del";
      else if (line.indexOf("@@") === 0 || line.indexOf("diff --git") === 0) cls += " is-hunk";
      html += '<div class="' + cls + '">' + esc(line || " ") + "</div>";
    }
    html += "</div>";
    return html;
  }

  function renderGitPane() {
    var pane = document.getElementById("pane-git");
    if (!pane) return;
    if (!state.cwd) {
      pane.innerHTML = '<div class="ws-empty">' + esc(tr("noWorkspace")) + "</div>";
      return;
    }
    if (state.loadingGit) {
      pane.innerHTML = '<div class="ws-empty">' + esc(tr("loading")) + "</div>";
      return;
    }
    var g = state.gitData;
    if (!g || !g.isGit) {
      pane.innerHTML = '<div class="ws-empty">' + esc(tr("notGitRepo")) + "</div>";
      return;
    }
    var sc = g.statusCounts || { staged: 0, unstaged: 0, untracked: 0 };
    var nStaged = Number(sc.staged) || 0;
    var nUnstaged = Number(sc.unstaged) || 0;
    var nUntracked = Number(sc.untracked) || 0;
    var nAhead = Number(g.ahead) || 0;
    var nBehind = Number(g.behind) || 0;
    var metaHtml =
      '<div class="ws-meta-bar">' +
      '  <span class="ws-badge is-ok">' + esc(g.branch || "HEAD") + (g.headHash ? " · " + esc(g.headHash) : "") + "</span>" +
      '  <span class="ws-badge">' + esc(tr("staged")) + " " + nStaged + "</span>" +
      '  <span class="ws-badge is-warn">' + esc(tr("unstaged")) + " " + nUnstaged + "</span>" +
      '  <span class="ws-badge">' + esc(tr("untracked")) + " " + nUntracked + "</span>" +
      (nAhead || nBehind ? '  <span class="ws-badge">' + ("+" + nAhead + "/-" + nBehind) + "</span>" : "") +
      "</div>";

    var body = '<div class="ws-scroll">';
    if (state.loadingCommit) {
      body += '<div class="ws-empty">' + esc(tr("commitLoading")) + "</div>";
    } else if (state.gitCommitDetail) {
      var cd = state.gitCommitDetail;
      body +=
        '<div class="ws-row">' +
        '  <div class="ws-row-main">' +
        '    <div class="ws-row-title">' + esc(cd.shortHash || "") + " " + esc(cd.subject || "") + "</div>" +
        '    <div class="ws-row-meta">' + esc(cd.author || "") + (cd.email ? " &lt;" + esc(cd.email) + "&gt;" : "") + "</div>" +
        "  </div>" +
        '  <button type="button" class="ws-btn" id="btn-commit-close">' + esc(tr("close")) + "</button>" +
        "</div>";
      if (cd.body) {
        body += '<div class="ws-commit-body">' + esc(cd.body) + "</div>";
      }
      if (Array.isArray(cd.files) && cd.files.length > 0) {
        for (var cf = 0; cf < cd.files.length; cf += 1) {
          var cfile = cd.files[cf];
          var ins = cfile.insertions === null || cfile.insertions === undefined ? null : (Number(cfile.insertions) || 0);
          var del = cfile.deletions === null || cfile.deletions === undefined ? null : (Number(cfile.deletions) || 0);
          var statText = ins !== null && del !== null ? " · +" + ins + "/-" + del : "";
          body +=
            '<div class="ws-row" data-commit-file="' + esc(cfile.path || "") + '">' +
            '  <span class="ws-badge">' + esc(cfile.status || "M") + "</span>" +
            '  <div class="ws-row-main">' +
            '    <div class="ws-row-title">' + esc(cfile.path || "") + "</div>" +
            (statText ? '    <div class="ws-row-meta">' + esc(statText.slice(3)) + "</div>" : "") +
            "  </div>" +
            "</div>";
        }
      } else if (cd.diff) {
        body += renderDiffHtml(cd.diff);
      } else {
        body += '<div class="ws-empty">' + esc(tr("commitEmpty")) + "</div>";
      }
    }
    if (Array.isArray(g.files) && g.files.length > 0) {
      body += '<div class="ws-section-title">' + esc(tr("changes")) + " (" + g.files.length + ")</div>";
      for (var i = 0; i < g.files.length; i += 1) {
        var f = g.files[i];
        body +=
          '<div class="ws-row" data-open-git-file="' + esc(f.path || "") + '">' +
          '  <span class="ws-badge">' + esc(f.code) + "</span>" +
          '  <div class="ws-row-main"><div class="ws-row-title">' + esc(f.path) + "</div></div>" +
          "</div>";
      }
    }
    if (g.staged) {
      body += '<div class="ws-section-title">' + esc(tr("staged")) + "</div>" + renderDiffHtml(g.staged);
    }
    if (g.unstaged) {
      body += '<div class="ws-section-title">' + esc(tr("unstaged")) + "</div>" + renderDiffHtml(g.unstaged);
    }
    if (Array.isArray(g.commits) && g.commits.length > 0) {
      body += '<div class="ws-section-title">' + esc(tr("commits")) + "</div>";
      for (var c = 0; c < g.commits.length; c += 1) {
        var cm = g.commits[c];
        var cmIns = Number(cm.insertions) || 0;
        var cmDel = Number(cm.deletions) || 0;
        body +=
          '<div class="ws-row" data-commit-hash="' + esc(cm.hash) + '">' +
          '  <span class="ws-badge">' + esc(cm.shortHash) + "</span>" +
          '  <div class="ws-row-main">' +
          '    <div class="ws-row-title">' + esc(cm.subject) + "</div>" +
          '    <div class="ws-row-meta">' + esc(cm.author) + " · +" + cmIns + "/-" + cmDel + "</div>" +
          "  </div>" +
          "</div>";
      }
    }
    body += "</div>";
    pane.innerHTML = metaHtml + body;

    var closeCommit = document.getElementById("btn-commit-close");
    if (closeCommit) closeCommit.onclick = function () { state.gitCommitDetail = null; renderGitPane(); };
    var commitRows = pane.querySelectorAll("[data-commit-hash]");
    for (var k = 0; k < commitRows.length; k += 1) {
      commitRows[k].onclick = function () { loadCommitDetail(this.getAttribute("data-commit-hash") || ""); };
    }
    var fileJumpRows = pane.querySelectorAll("[data-commit-file],[data-open-git-file]");
    for (var jf = 0; jf < fileJumpRows.length; jf += 1) {
      fileJumpRows[jf].onclick = function () {
        var rel = this.getAttribute("data-commit-file") || this.getAttribute("data-open-git-file") || "";
        if (!rel || !state.cwd) return;
        state.activeTab = "files";
        applyStaticChrome();
        syncShellPolling();
        openFile(joinWorkspacePath(state.cwd, rel));
      };
    }
  }

  async function loadShellList() {
    state.loadingShell = true;
    var res = await apiRequest("GET", "/api/ui/shell/list", null);
    state.loadingShell = false;
    if (!res.ok || !res.data) {
      showBanner(resolveErrorText(res, "loadFailed"), "error");
      renderShellPane();
      return;
    }
    state.shells = Array.isArray(res.data.shells) ? res.data.shells : [];
    if (state.shells.length > 0 && !state.shells.some(function (s) { return s.id === state.activeShellId; })) {
      state.activeShellId = state.shells[0].id;
      state.shellSeq = 0;
      state.shellOutput = "";
    }
    if (state.shells.length === 0) {
      state.activeShellId = "";
      state.shellOutput = "";
      state.shellSeq = 0;
    }
    renderShellPane();
    if (state.activeShellId) await pollShellOutput();
    syncShellPolling();
  }

  async function openNewShell() {
    var res = await apiRequest("POST", "/api/ui/shell/open", { cwd: state.cwd || "" });
    if (!res.ok || !res.data || !res.data.shell) {
      showBanner(resolveErrorText(res, "shellFailed"), "error");
      return;
    }
    state.activeShellId = res.data.shell.id;
    state.shellSeq = 0;
    state.shellOutput = "";
    await loadShellList();
  }

  async function pollShellOutput() {
    if (!state.activeShellId) return;
    var reqShellId = state.activeShellId;
    var res = await apiRequest(
      "GET",
      "/api/ui/shell/output?id=" + encodeURIComponent(reqShellId) + "&since=" + state.shellSeq,
      null
    );
    if (!res.ok || !res.data || reqShellId !== state.activeShellId) return;
    var appended = "";
    var maxSeq = state.shellSeq;
    if (Array.isArray(res.data.chunks)) {
      for (var i = 0; i < res.data.chunks.length; i += 1) {
        var ch = res.data.chunks[i];
        if (!ch || typeof ch.data !== "string") continue;
        var seq = Number(ch.seq);
        if (Number.isFinite(seq) && seq <= state.shellSeq) continue;
        appended += ch.data;
        if (Number.isFinite(seq) && seq > maxSeq) maxSeq = seq;
      }
    } else if (typeof res.data.output === "string" && res.data.output.length > 0) {
      appended = res.data.output;
    }
    if (appended.length > 0) {
      state.shellOutput += appended;
      if (state.shellOutput.length > 120000) state.shellOutput = state.shellOutput.slice(-120000);
      var pre = document.getElementById("ws-term-output");
      if (pre) {
        pre.textContent = state.shellOutput;
        pre.scrollTop = pre.scrollHeight;
      }
    }
    if (typeof res.data.latestSeq === "number" && res.data.latestSeq > maxSeq) {
      maxSeq = res.data.latestSeq;
    } else if (typeof res.data.nextSince === "number" && res.data.nextSince > maxSeq) {
      maxSeq = res.data.nextSince;
    }
    state.shellSeq = maxSeq;
  }

  async function sendShellInput() {
    if (!state.activeShellId) return;
    var cmd = state.shellCommandDraft;
    state.shellCommandDraft = "";
    var inp = document.getElementById("input-shell-cmd");
    if (inp) inp.value = "";
    await apiRequest("POST", "/api/ui/shell/input", {
      id: state.activeShellId,
      data: cmd + "\n",
      echo: true,
    });
    await pollShellOutput();
  }

  async function interruptShell() {
    if (!state.activeShellId) return;
    await apiRequest("POST", "/api/ui/shell/interrupt", { id: state.activeShellId });
    await pollShellOutput();
  }

  async function clearShell() {
    if (!state.activeShellId) return;
    await apiRequest("POST", "/api/ui/shell/clear", { id: state.activeShellId });
    state.shellOutput = "";
    state.shellSeq = 0;
    renderShellPane();
  }

  async function closeShell(id) {
    if (!id) return;
    await apiRequest("POST", "/api/ui/shell/close", { id: id });
    if (state.activeShellId === id) {
      state.activeShellId = "";
      state.shellOutput = "";
      state.shellSeq = 0;
    }
    await loadShellList();
  }

  function renderShellPane() {
    var pane = document.getElementById("pane-shell");
    if (!pane) return;
    var chips = '<button type="button" class="ws-chip" id="btn-shell-new">' + ICON_SVG.plus + " " + esc(tr("newShell")) + "</button>";
    for (var i = 0; i < state.shells.length; i += 1) {
      var s = state.shells[i];
      chips +=
        '<button type="button" class="ws-chip' + (s.id === state.activeShellId ? " is-active" : "") + '" data-shell-id="' + esc(s.id) + '">' +
        esc(s.title || s.id.slice(0, 8)) +
        "</button>";
    }
    if (!state.activeShellId) {
      pane.innerHTML =
        '<div class="ws-chip-row">' + chips + "</div>" +
        '<div class="ws-empty">' + esc(tr("noShell")) + "</div>";
    } else {
      pane.innerHTML =
        '<div class="ws-chip-row">' + chips + "</div>" +
        '<pre class="ws-term" id="ws-term-output">' + esc(state.shellOutput) + "</pre>" +
        '<div class="ws-shell-actions">' +
        '  <button type="button" class="ws-btn" id="btn-shell-ctrlc">^C</button>' +
        '  <button type="button" class="ws-btn" id="btn-shell-clear">' + esc(tr("clear")) + "</button>" +
        '  <span style="flex:1"></span>' +
        '  <button type="button" class="ws-icon-btn" id="btn-shell-close" aria-label="' + esc(tr("close")) + '">' + ICON_SVG.trash + "</button>" +
        "</div>" +
        '<div class="ws-toolbar">' +
        '  <input type="text" class="ws-input" id="input-shell-cmd" value="' + esc(state.shellCommandDraft) + '" placeholder="' + esc(tr("shellPlaceholder")) + '" />' +
        '  <button type="button" class="ws-btn ws-btn-accent" id="btn-shell-send">' + esc(tr("run")) + "</button>" +
        "</div>";
    }
    var newBtn = document.getElementById("btn-shell-new");
    if (newBtn) newBtn.onclick = openNewShell;
    var tabBtns = pane.querySelectorAll("[data-shell-id]");
    for (var t = 0; t < tabBtns.length; t += 1) {
      tabBtns[t].onclick = function () {
        state.activeShellId = this.getAttribute("data-shell-id") || "";
        state.shellSeq = 0;
        state.shellOutput = "";
        renderShellPane();
        pollShellOutput();
        syncShellPolling();
      };
    }
    var cmdInput = document.getElementById("input-shell-cmd");
    if (cmdInput) {
      cmdInput.oninput = function (e) { state.shellCommandDraft = e.target.value; };
      cmdInput.onkeydown = function (e) { if (e.key === "Enter") sendShellInput(); };
    }
    var sendBtn = document.getElementById("btn-shell-send");
    if (sendBtn) sendBtn.onclick = sendShellInput;
    var ctrlcBtn = document.getElementById("btn-shell-ctrlc");
    if (ctrlcBtn) ctrlcBtn.onclick = interruptShell;
    var clearBtn = document.getElementById("btn-shell-clear");
    if (clearBtn) clearBtn.onclick = clearShell;
    var closeBtn = document.getElementById("btn-shell-close");
    if (closeBtn) closeBtn.onclick = function () { closeShell(state.activeShellId); };
    var pre = document.getElementById("ws-term-output");
    if (pre) pre.scrollTop = pre.scrollHeight;
  }

  function renderSubagentsPane() {
    var pane = document.getElementById("pane-subagents");
    if (!pane) return;
    if (!Array.isArray(state.subagents) || state.subagents.length === 0) {
      pane.innerHTML = '<div class="ws-empty">' + esc(tr("noSubagents")) + "</div>";
      return;
    }
    var html = '<div class="ws-scroll">';
    for (var i = 0; i < state.subagents.length; i += 1) {
      var sa = state.subagents[i];
      var sid = sa.conversationId || sa.id || "";
      var st = sa.status || "";
      var badgeCls = st === "running" ? "is-ok" : st === "waiting" ? "is-warn" : st === "error" || st === "failed" ? "is-err" : "";
      html +=
        '<div class="ws-row">' +
        '  <div class="ws-row-main" data-open-sub="' + esc(sid) + '">' +
        '    <div class="ws-row-title">' + esc(sa.title || sa.role || sid) + "</div>" +
        '    <div class="ws-row-meta">' + esc(sa.role || "") + "</div>" +
        "  </div>" +
        '  <span class="ws-badge ' + badgeCls + '">' + esc(statusLabel(st)) + "</span>" +
        '  <button type="button" class="ws-btn ws-btn-accent" data-followup-sub="' + esc(sid) + '">' + esc(tr("open")) + "</button>" +
        "</div>";
    }
    html += "</div>";
    pane.innerHTML = html;
    var openBtns = pane.querySelectorAll("[data-open-sub],[data-followup-sub]");
    for (var j = 0; j < openBtns.length; j += 1) {
      openBtns[j].onclick = function () {
        var targetId = this.getAttribute("data-open-sub") || this.getAttribute("data-followup-sub") || "";
        var b = bridge();
        if (b && typeof b.openSubagent === "function" && targetId) b.openSubagent(targetId);
      };
    }
  }

  function refreshActiveTab() {
    if (state.activeTab === "files") loadFiles(state.cwd, state.sub);
    else if (state.activeTab === "git") loadGitDiff();
    else if (state.activeTab === "shell") loadShellList();
    else renderSubagentsPane();
  }

  function switchTab(tab) {
    if (tab !== "files" && tab !== "git" && tab !== "shell" && tab !== "subagents") return;
    state.activeTab = tab;
    applyStaticChrome();
    syncShellPolling();
    refreshActiveTab();
  }

  window.__LMCP_APPLY_COPY__ = function (copyDict) {
    if (copyDict && typeof copyDict === "object") {
      state.copy = copyDict;
    }
    applyStaticChrome();
    renderFilesPane();
    renderGitPane();
    renderShellPane();
    renderSubagentsPane();
  };

  window.__LMCP_APPLY_CONTEXT__ = function (ctx) {
    if (!ctx || typeof ctx !== "object") return;
    if (ctx.reset === true) {
      state.cwd = "";
      state.sub = "";
      state.manualPathDraft = "";
      state.entries = [];
      state.openFilePath = "";
      state.openFileName = "";
      state.openFileContent = "";
      state.openFileOriginal = "";
      state.gitData = null;
      state.gitCommitDetail = null;
      state.loadingCommit = false;
      state.shells = [];
      state.activeShellId = "";
      state.shellOutput = "";
      state.shellSeq = 0;
      state.subagents = [];
      showBanner("", "");
    }
    var cwdChanged = typeof ctx.cwd === "string" && ctx.cwd !== state.cwd;
    if (typeof ctx.theme === "string") state.theme = ctx.theme === "light" ? "light" : "dark";
    if (typeof ctx.visible === "boolean") state.visible = ctx.visible;
    if (typeof ctx.cwd === "string") {
      state.cwd = ctx.cwd;
      if (cwdChanged) {
        state.sub = "";
        state.openFilePath = "";
        state.manualPathDraft = ctx.cwd;
        state.gitData = null;
        state.gitCommitDetail = null;
        state.loadingCommit = false;
      }
    }
    if (Array.isArray(ctx.subagents)) state.subagents = ctx.subagents;
    if (ctx.copy && typeof ctx.copy === "object") state.copy = ctx.copy;
    if (typeof ctx.activeTab === "string" && (ctx.activeTab === "files" || ctx.activeTab === "git" || ctx.activeTab === "shell" || ctx.activeTab === "subagents")) {
      state.activeTab = ctx.activeTab;
    }
    applyStaticChrome();
    syncShellPolling();
    if (state.visible && typeof ctx.openFilePath === "string" && ctx.openFilePath) {
      state.activeTab = "files";
      applyStaticChrome();
      openFile(ctx.openFilePath);
    } else if (state.visible && (cwdChanged || state.entries.length === 0)) {
      refreshActiveTab();
    } else {
      renderFilesPane();
      renderGitPane();
      renderShellPane();
      renderSubagentsPane();
    }
  };

  function init() {
    applyStaticChrome();
    var tabBtns = document.querySelectorAll(".ws-tab");
    for (var i = 0; i < tabBtns.length; i += 1) {
      tabBtns[i].onclick = function () {
        switchTab(this.getAttribute("data-tab") || "files");
      };
    }
    var refreshBtn = document.getElementById("btn-refresh");
    if (refreshBtn) refreshBtn.onclick = refreshActiveTab;
    var closeBtn = document.getElementById("btn-close");
    if (closeBtn) closeBtn.onclick = function () {
      var b = bridge();
      if (b && typeof b.closeDrawer === "function") b.closeDrawer();
    };
    renderFilesPane();
    renderGitPane();
    renderShellPane();
    renderSubagentsPane();
    var b = bridge();
    if (b && typeof b.notifyReady === "function") b.notifyReady();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
