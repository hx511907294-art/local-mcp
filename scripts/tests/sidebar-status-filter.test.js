import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";

const APP_JS = path.resolve("src/ui/public/app.js");
const STYLES_CSS = path.resolve("src/ui/public/styles.css");

function extractFunction(src, name) {
  const marker = `function ${name}(`;
  const start = src.indexOf(marker);
  assert.notEqual(start, -1, `missing function ${name}`);
  const parenStart = src.indexOf("(", start);
  let pDepth = 0;
  let pEnd = -1;
  for (let i = parenStart; i < src.length; i += 1) {
    if (src[i] === "(") pDepth += 1;
    else if (src[i] === ")") {
      pDepth -= 1;
      if (pDepth === 0) {
        pEnd = i;
        break;
      }
    }
  }
  assert.notEqual(pEnd, -1, `unterminated params for ${name}`);
  const braceStart = src.indexOf("{", pEnd + 1);
  let depth = 0;
  let inStr = "";
  let escaped = false;
  for (let i = braceStart; i < src.length; i += 1) {
    const ch = src[i];
    if (inStr) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === inStr) {
        inStr = "";
      }
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      inStr = ch;
      continue;
    }
    if (ch === "{") depth += 1;
    if (ch === "}") {
      depth -= 1;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error(`unterminated function ${name}`);
}

function loadSidebarHarness(initialState = {}) {
  const src = readFileSync(APP_JS, "utf8");
  const fns = [
    "matchBotStatusFilter",
    "getFilteredSidebarBots",
    "renderPinnedBotsSectionMarkup",
    "renderSessionListMarkup",
  ].map((n) => extractFunction(src, n));

  const state = {
    mobileTab: "messages",
    listScope: "all",
    showArchived: false,
    sessionView: "recent",
    searchQuery: "",
    engineFilters: [],
    projectFilters: [],
    statusFilter: "",
    runningOnly: false,
    hiddenSessionIds: new Set(),
    deviceFilters: [],
    degradedDevices: new Map(),
    anchoredSessionOrder: [],
    botList: [],
    botFolders: [],
    rooms: [],
    sessions: [],
    stats: { totalCount: 0, projectGroups: [] },
    listLoading: false,
    expandedProjects: new Map(),
    projectsDefaultCollapsed: false,
    activeDeviceError: null,
    capabilities: {},
    ...initialState,
  };

  const sandbox = {
    state,
    UI_COPY: {
      session: {
        emptyTitle: "No Local Sessions",
        noMatchTitle: "No Matching Sessions",
        pinnedSection: "Global Pinned",
        archivedToggle: "Archived ({n})",
      },
      status: {
        waitingQuestion: "Needs Input",
        waiting: "Waiting",
        running: "Running",
      },
    },
    ICONS: {
      pin: "",
      folder: "",
      download: "",
      plus: "+",
      edit: "",
      moreHorizontal: "...",
      close: "x",
      chevronRight: ">",
      archive: "",
    },
    esc: (v) => String(v ?? ""),
    roomCopy: () => ({ pinnedBotsTag: "Pinned Bots" }),
    wbCopy: () => ({}),
    sortBotsByRecent: (list) => [...list],
    hostUiDeviceId: () => "local",
    isAllDevicesSelected: () => state.deviceFilters.length === 0,
    isRemoteDeviceSelected: () => false,
    isAllEnginesSelected: () => state.engineFilters.length === 0,
    isAllProjectsSelected: () => state.projectFilters.length === 0,
    getDeviceRecordById: () => null,
    formatCleanDeviceName: (name, id) => name || id || "",
    isListOrderAnchorActive: () => false,
    anchorOrderedSessionsForView: (list) => list,
    anchorProjectGroupOpenState: (_key, defaultOpen) => defaultOpen,
    commitVisibleSessionOrderAnchor: () => {},
    isMultiDeviceMode: () => false,
    getDeviceContext: () => null,
    renderDeviceTypeIconSvg: () => "",
    isPhoneViewport: () => false,
    normalizeWorkspacePathKey: (p) => String(p || "").trim().replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase(),
    resolveAvatarStateFromRuntime: ({ bot }) => String(bot?.avatarState || "idle"),
    renderBotSidebarRowMarkup: (bot) => `<div data-bot="${bot.botId}" data-state="${bot.avatarState}">${bot.name}</div>`,
    renderRoomsListSectionMarkup: () => "",
    renderSessionListSkeletonMarkup: () => "<div class='skel'></div>",
    renderSessionItemMarkup: (s) => `<div data-session="${s.id}">${s.id}</div>`,
    getArchivedSessionsCount: () => 0,
    getFilteredSessions: () => {
      if (state.statusFilter === "waiting") {
        return state.sessions.filter((s) => s.status === "waiting" && !state.hiddenSessionIds.has(s.id));
      }
      return state.sessions.filter((s) => !state.hiddenSessionIds.has(s.id));
    },
    getSessionPinScope: () => "",
    matchBotProjectGroupKey: () => "",
    botProjectLabel: (p) => p,
    sortSessionsByPinScope: (list) => list,
    anchorOrderedProjectGroups: (groups) => groups,
    formatCompactSidebarTime: () => "",
    shortPath: (p) => p,
  };

  vm.createContext(sandbox);
  vm.runInContext(
    `${fns.join("\n\n")}\nthis.__api = { getFilteredSidebarBots, renderPinnedBotsSectionMarkup, renderSessionListMarkup };`,
    sandbox
  );
  return { state, ...sandbox.__api };
}

test("sidebar pinned bots respect statusFilter and runningOnly", () => {
  const bots = [
    { botId: "b-wait", name: "AtaGrok", runtimeKind: "external", avatarState: "waiting" },
    { botId: "b-idle", name: "Initial", defaultEngine: "antigravity", avatarState: "idle" },
    { botId: "b-work", name: "Worker", defaultEngine: "codex", avatarState: "working" },
    { botId: "b-think", name: "Thinker", defaultEngine: "codex", avatarState: "thinking" },
    { botId: "b-block", name: "Blocked", defaultEngine: "codex", avatarState: "blocked" },
    { botId: "b-done", name: "Done", defaultEngine: "codex", avatarState: "done" },
  ];
  const h = loadSidebarHarness({ botList: bots });

  assert.equal(h.getFilteredSidebarBots().length, 6);

  h.state.statusFilter = "waiting";
  assert.deepEqual(h.getFilteredSidebarBots().map((b) => b.botId), ["b-wait"]);

  h.state.statusFilter = "running";
  assert.deepEqual(h.getFilteredSidebarBots().map((b) => b.botId), ["b-work", "b-think"]);

  h.state.statusFilter = "active";
  assert.deepEqual(h.getFilteredSidebarBots().map((b) => b.botId), ["b-wait", "b-work", "b-think"]);

  h.state.statusFilter = "error";
  assert.deepEqual(h.getFilteredSidebarBots().map((b) => b.botId), ["b-block"]);

  h.state.statusFilter = "ready";
  assert.deepEqual(h.getFilteredSidebarBots().map((b) => b.botId), ["b-idle", "b-done"]);

  h.state.statusFilter = "";
  h.state.runningOnly = true;
  assert.deepEqual(h.getFilteredSidebarBots().map((b) => b.botId), ["b-wait", "b-work", "b-think"]);
});

test("pinned bot folders hide empty folders and auto-expand matches during status filter", () => {
  const h = loadSidebarHarness({
    botFolders: [
      { id: "f-idle", name: "Idle Folder", collapsed: false },
      { id: "f-wait", name: "Wait Folder", collapsed: true },
    ],
    botList: [
      { botId: "b-idle", name: "IdleBot", folderId: "f-idle", avatarState: "idle" },
      { botId: "b-wait", name: "WaitBot", folderId: "f-wait", avatarState: "waiting" },
    ],
    statusFilter: "waiting",
  });

  const html = h.renderPinnedBotsSectionMarkup();
  assert.equal(html.includes("Idle Folder"), false);
  assert.equal(html.includes("Wait Folder"), true);
  assert.equal(html.includes('aria-expanded="true"'), true);
  assert.equal(html.includes("IdleBot"), false);
  assert.equal(html.includes("WaitBot"), true);

  h.state.statusFilter = "error";
  assert.equal(h.renderPinnedBotsSectionMarkup(), "");
});

test("session list shows empty notice below pinned bots when filtered to zero matches across all branches", () => {
  // Branch A: totalCount === 0 && sessions.length === 0 && filter active + matching bot
  const branchAWithBot = loadSidebarHarness({
    botList: [{ botId: "b-wait", name: "AtaGrok", runtimeKind: "external", avatarState: "waiting" }],
    statusFilter: "waiting",
    stats: { totalCount: 0, projectGroups: [] },
    sessions: [],
  });
  const htmlA1 = branchAWithBot.renderSessionListMarkup();
  assert.match(htmlA1, /data-pinned-bots="1"/);
  assert.match(htmlA1, /empty-state is-compact/);
  assert.match(htmlA1, /No Matching Sessions/);

  // Branch A: totalCount === 0 && filter active + no matching bot -> noMatchTitle, not emptyTitle
  const branchANoBot = loadSidebarHarness({
    botList: [{ botId: "b-idle", name: "Initial", avatarState: "idle" }],
    statusFilter: "waiting",
    stats: { totalCount: 0, projectGroups: [] },
    sessions: [],
  });
  const htmlA2 = branchANoBot.renderSessionListMarkup();
  assert.equal(htmlA2.includes("data-pinned-bots"), false);
  assert.match(htmlA2, /No Matching Sessions/);
  assert.equal(htmlA2.includes("No Local Sessions"), false);

  // Branch A: no filter + pinned bot -> no empty notice
  const branchAUnfiltered = loadSidebarHarness({
    botList: [{ botId: "b-idle", name: "Initial", avatarState: "idle" }],
    statusFilter: "",
    stats: { totalCount: 0, projectGroups: [] },
    sessions: [],
  });
  const htmlA3 = branchAUnfiltered.renderSessionListMarkup();
  assert.match(htmlA3, /data-pinned-bots="1"/);
  assert.equal(htmlA3.includes("No Matching Sessions"), false);
  assert.equal(htmlA3.includes("No Local Sessions"), false);

  // Branch B: useProjectSections with 0 matching groups + matching pinned bot
  const branchB = loadSidebarHarness({
    sessionView: "projects",
    botList: [{ botId: "b-wait", name: "AtaGrok", runtimeKind: "external", avatarState: "waiting" }],
    statusFilter: "waiting",
    stats: { totalCount: 1, projectGroups: [{ key: "proj-a", path: "/a", name: "a", totalCount: 1 }] },
    sessions: [{ id: "codex:1", status: "ready", projectKey: "proj-a" }],
  });
  const htmlB = branchB.renderSessionListMarkup();
  assert.match(htmlB, /data-pinned-bots="1"/);
  assert.match(htmlB, /empty-state is-compact/);
  assert.match(htmlB, /No Matching Sessions/);

  // Branch C: recent view with sessions present but filtered to 0 + matching pinned bot
  const branchC = loadSidebarHarness({
    sessionView: "recent",
    botList: [{ botId: "b-wait", name: "AtaGrok", runtimeKind: "external", avatarState: "waiting" }],
    statusFilter: "waiting",
    stats: { totalCount: 1, projectGroups: [] },
    sessions: [{ id: "codex:1", status: "ready" }],
  });
  const htmlC = branchC.renderSessionListMarkup();
  assert.match(htmlC, /data-pinned-bots="1"/);
  assert.match(htmlC, /empty-state is-compact/);
  assert.match(htmlC, /No Matching Sessions/);
});

test("styles remove dangling divider on last-child pinned bots section and compact empty state", () => {
  const css = readFileSync(STYLES_CSS, "utf8");
  assert.match(css, /\.pinned-bots-section:last-child\s*\{[^}]*border-bottom:\s*none/s);
  assert.match(css, /\.empty-state\.is-compact\s*\{[^}]*flex:\s*0 0 auto/s);
});
