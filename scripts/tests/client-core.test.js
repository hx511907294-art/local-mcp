import test, { before } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const REPO_ROOT = path.resolve(import.meta.dirname, "..", "..");
const CLIENT_CORE_DIR = path.join(REPO_ROOT, "packages", "client-core");
const CLIENT_CORE_DIST = path.join(CLIENT_CORE_DIR, "dist", "index.js");

function latestMtimeMs(dirPath) {
  if (!existsSync(dirPath)) return 0;
  let maxMs = 0;
  for (const entry of readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      maxMs = Math.max(maxMs, latestMtimeMs(full));
    } else {
      maxMs = Math.max(maxMs, statSync(full).mtimeMs);
    }
  }
  return maxMs;
}

function ensureClientCoreBuilt() {
  const needsBuild =
    !existsSync(CLIENT_CORE_DIST) ||
    statSync(CLIENT_CORE_DIST).mtimeMs <
      Math.max(
        latestMtimeMs(path.join(CLIENT_CORE_DIR, "src")),
        statSync(path.join(REPO_ROOT, "src", "ui", "copy.js")).mtimeMs
      );
  if (!needsBuild) return;
  execFileSync(process.execPath, ["packages/client-core/scripts/build.mjs"], {
    cwd: REPO_ROOT,
    stdio: "pipe",
  });
}

before(() => {
  ensureClientCoreBuilt();
});

async function loadClientCore() {
  return import(pathToFileURL(CLIENT_CORE_DIST).href);
}

test("1. 9-locale typed dictionary codegen, strict compile guards, and anti-lazy-i18n scanner", async () => {
  // Codegen check must confirm zero drift against src/ui/copy.js
  execFileSync(process.execPath, ["packages/client-core/scripts/generate-i18n.mjs", "--check"], {
    cwd: REPO_ROOT,
    stdio: "pipe",
  });

  // Strict tsc check enforces @ts-expect-error negative guards in src/__type_tests__/compile-guards.ts
  execFileSync(process.execPath, ["packages/client-core/scripts/build.mjs", "--typecheck-only"], {
    cwd: REPO_ROOT,
    stdio: "pipe",
  });

  const core = await loadClientCore();
  assert.deepEqual(
    [...core.SUPPORTED_LOCALE_CODES],
    ["zh", "zh-Hant", "en", "ja", "es", "ko", "fr", "de", "pt"]
  );
  assert.ok(core.UI_COPY_LEAF_COUNT >= 1500, `Expected >= 1500 leaves, got ${core.UI_COPY_LEAF_COUNT}`);

  // Runtime lookup across all 9 locales returns each locale's own non-empty value without English fallback.
  const seen = new Map();
  for (const loc of core.SUPPORTED_LOCALE_CODES) {
    const val = core.t(loc, "nav.newSession");
    assert.equal(typeof val, "string");
    assert.ok(val.trim().length > 0, `Empty nav.newSession for ${loc}`);
    seen.set(loc, val);
    const tpl = core.t(loc, "session.selectedCount", { count: 7 });
    assert.ok(tpl.includes("7"), `Template param missing in ${loc}: ${tpl}`);
  }
  assert.notEqual(seen.get("zh"), seen.get("en"));
  assert.notEqual(seen.get("ja"), seen.get("en"));
  assert.notEqual(seen.get("ko"), seen.get("en"));

  // Unknown key throws explicitly instead of silently falling back to English
  assert.throws(() => core.t("ja", "nav.doesNotExist"), /Missing i18n key/);

  // Static scanner detects binary locale ternaries, English fallback literals, bare CJK, and bare English JSX/UI props
  const badSample = [
    'const label = isZh ? "确定" : "OK";',
    'const title = copy.roomTitle || "Fallback Title";',
    'const safe = t("en", "nav.newSession"); // clean',
    'const ignored = isZh ? "忽略" : "skip"; // i18n-ignore-line',
    '<Text>No sessions found</Text>',
    '<TextInput placeholder="Type a message..." accessibilityLabel="Close drawer" />',
    '<Text>LocalMCP</Text>',
  ].join("\n");
  const violations = core.scanUiSourceForI18nViolations(badSample, "sample.tsx");
  assert.ok(violations.some((v) => v.line === 1 && v.kind === "binary-locale-ternary"));
  assert.ok(violations.some((v) => v.line === 1 && v.kind === "bare-cjk-ui-literal"));
  assert.ok(violations.some((v) => v.line === 2 && v.kind === "english-fallback-literal"));
  assert.equal(violations.some((v) => v.line === 3), false);
  assert.equal(violations.some((v) => v.line === 4), false);
  assert.ok(violations.some((v) => v.line === 5 && v.kind === "bare-english-jsx-text"));
  assert.ok(violations.some((v) => v.line === 6 && v.kind === "bare-english-ui-prop"));
  assert.equal(violations.some((v) => v.line === 7), false);

  // Verify src/ui/copy.js has zero node:* / import / require runtime dependencies for Phase 2 Metro bundling
  const copySource = readFileSync(path.join(REPO_ROOT, "src", "ui", "copy.js"), "utf8");
  assert.equal(/(?:^|\n)\s*import\s+[^;]*from\s+["']node:/m.test(copySource), false);
  assert.equal(/\brequire\s*\(\s*["']node:/.test(copySource), false);
  assert.equal(/(?:^|\n)\s*import\s+/m.test(copySource), false);

  // Verify client-core own TypeScript source has zero lazy i18n violations
  const runtimeSrc = readFileSync(path.join(REPO_ROOT, "packages/client-core/src/orchestration/home-list.ts"), "utf8");
  assert.equal(core.scanUiSourceForI18nViolations(runtimeSrc, "home-list.ts").length, 0);
});

test("2. Home list Orca-style orchestration: collapsible Pinned Bots, folders, dedup, filters, and 1500+ perf", async () => {
  const core = await loadClientCore();
  const bots = Array.from({ length: 14 }, (_, i) => ({
    botId: `bot-${i + 1}`,
    name: `Bot ${i + 1}`,
    runtimeKind: i === 13 ? "external" : "local",
    source: i === 13 ? "webhook" : "",
    defaultEngine: i % 2 === 0 ? "codex" : "antigravity",
    defaultCwd: "C:/work/repo-a",
    folderId: i < 5 ? "folder-core" : i < 9 ? "folder-ops" : "",
    sortOrder: i,
    lastActiveAt: 1_700_000_000_000 + i * 1000,
    runtime: {
      engine: "codex",
      sessionId: `bound-${i + 1}`,
      status: i === 0 || i === 1 ? "waiting" : i === 2 ? "working" : "idle",
    },
  }));
  const botFolders = [
    { id: "folder-core", name: "Core", collapsed: true },
    { id: "folder-ops", name: "Ops", collapsed: false },
  ];
  const sharedBotContacts = [
    { contactId: "ext-1", name: "Partner Alpha", sourceHost: "peer.example.com", status: "active" },
  ];
  const rooms = [
    { id: "room-1", title: "Release Squad", memberCount: 4, runningCount: 1, updatedAt: Date.now() },
  ];

  // 1,500 sessions including 2 sessions bound to bot-1 & bot-2 (must be deduplicated)
  const sessions = [];
  for (let i = 0; i < 1500; i += 1) {
    const id = i === 0 ? "codex:bound-1" : i === 1 ? "codex:bound-2" : `codex:sess-${i}`;
    sessions.push({
      id,
      engine: i % 3 === 0 ? "codex" : i % 3 === 1 ? "claude" : "antigravity",
      title: `Session ${i}`,
      status: i === 5 ? "waiting" : i === 6 ? "running" : "ready",
      cwd: i % 2 === 0 ? "C:/work/repo-a" : "C:/work/repo-b",
      projectKey: i % 2 === 0 ? "repo-a" : "repo-b",
      pinned: i === 0 || i === 10,
      pinScope: i === 0 || i === 10 ? "global" : "",
      pinnedAt: i === 10 ? 500 : 100,
      updatedAt: 1_700_000_000_000 + i,
    });
  }
  const stats = {
    totalCount: 1500,
    projectGroups: [
      { key: "repo-a", name: "repo-a", path: "C:/work/repo-a", totalCount: 750, runningCount: 1, waitingCount: 0 },
      { key: "repo-b", name: "repo-b", path: "C:/work/repo-b", totalCount: 750, runningCount: 0, waitingCount: 1 },
    ],
  };

  const t0 = performance.now();
  const model = core.orchestrateHomeSessionList({
    sessions,
    bots,
    botFolders,
    pinnedBotsCollapsed: true,
    sharedBotContacts,
    rooms,
    roomsEnabled: true,
    pendingQuestions: [{ id: "q-1", sessionKey: "codex:sess-5", status: "pending" }],
    stats,
    sessionView: "projects",
    isPhoneViewport: true,
    batchMode: true,
    selectedBatchIds: ["codex:sess-5", "codex:sess-6"],
  });
  const elapsedMs = performance.now() - t0;
  assert.ok(elapsedMs < 150, `Expected orchestration under 150ms for 1500 sessions, got ${elapsedMs.toFixed(2)}ms`);

  // Pinned Bots collapsed state + pending badge rollup
  assert.equal(model.pinnedBotsSection.visible, true);
  assert.equal(model.pinnedBotsSection.collapsed, true);
  assert.equal(model.pinnedBotsSection.totalBotCount, 14);
  assert.equal(model.pinnedBotsSection.pendingCount, 3);
  const coreFolder = model.pinnedBotsSection.folders.find((f) => f.id === "folder-core");
  assert.equal(coreFolder.collapsed, true);
  assert.equal(coreFolder.collapsedPendingCount, 3);
  assert.equal(model.pinnedBotsSection.unfiledBots.length, 5);

  // Shared external bot & rooms
  assert.equal(model.sharedBotsSection.visible, true);
  assert.equal(model.sharedBotsSection.contacts.length, 1);
  assert.equal(model.roomsSection.visible, true);
  assert.equal(model.roomsSection.rooms.length, 1);

  // Strict Bot-bound session deduplication out of Global Pinned & Project group counts
  assert.equal(model.globalPinnedSection.items.some((r) => r.id === "codex:bound-1"), false);
  assert.equal(model.globalPinnedSection.items.some((r) => r.id === "codex:sess-10"), true);
  const repoA = model.projectSections.find((g) => g.key === "repo-a");
  assert.equal(repoA.dedupedBotSessionCount, 1); // codex:bound-2 (odd index is repo-b, bound-1 was pinned)
  assert.equal(repoA.items.some((r) => r.id === "codex:bound-1"), false);

  // Waiting banner & batch multi-select
  assert.equal(model.waitingBanner.visible, true);
  assert.equal(model.waitingBanner.pendingQuestionCount, 1);
  assert.equal(model.selectedBatchCount, 2);

  // Search filter auto-expands collapsed Pinned Bots and collapsed folders
  const filteredModel = core.orchestrateHomeSessionList({
    sessions,
    bots,
    botFolders,
    pinnedBotsCollapsed: true,
    searchQuery: "Bot 1",
    stats,
  });
  assert.equal(filteredModel.pinnedBotsSection.collapsed, false);
  assert.equal(filteredModel.pinnedBotsSection.autoExpandedByFilter, true);
  assert.equal(filteredModel.pinnedBotsSection.folders[0].collapsed, false);

  // Recent view also deduplicates Bot-bound sessions when not searching
  const recentModel = core.orchestrateHomeSessionList({
    sessions: sessions.slice(0, 20),
    bots,
    botFolders,
    sessionView: "recent",
  });
  assert.equal(recentModel.mode, "recent");
  assert.equal(recentModel.recentItems.some((r) => r.id === "codex:bound-1"), false);
  assert.equal(recentModel.recentItems.some((r) => r.id === "codex:bound-2"), false);

  // Server-side FTS search bypasses client substring filtering so body matches are never dropped
  const serverSearchModel = core.orchestrateHomeSessionList({
    sessions: [
      { id: "codex:body-hit", engine: "codex", title: "Generic title", status: "ready", updatedAt: 1 },
    ],
    searchQuery: "keyword-only-in-body",
    serverSearchActive: true,
    sessionView: "recent",
  });
  assert.equal(serverSearchModel.recentItems.length, 1);
  assert.equal(serverSearchModel.recentItems[0].id, "codex:body-hit");
});

test("3. Chat topbar and two-row composer state machine order contracts (390x844 phone & desktop)", async () => {
  const core = await loadClientCore();
  const detail = {
    id: "antigravity:s-100",
    engine: "antigravity",
    title: "Refactor Route B",
    cwd: "C:/Users/dev/projects/local-mcp",
    status: "running",
    canReply: true,
    canStop: true,
    stopMode: "hard",
    pinned: true,
    pinScope: "global",
    timeline: [],
    activeSubagents: [
      { conversationId: "sub-1", status: "running" },
      { conversationId: "sub-2", status: "done" },
    ],
  };

  // Phone 390x844 topbar locked action ordering
  const phoneTop = core.resolveChatTopbarState({
    detail,
    isPhoneViewport: true,
    rightPanelOpen: true,
    rightTab: "subagents",
    hasNetAlert: true,
    capabilities: { agents: true, publicShare: true },
  });
  assert.equal(phoneTop.leftSlots.showBack, true);
  assert.equal(phoneTop.leftSlots.shortCwd, "projects/local-mcp");
  assert.deepEqual([...phoneTop.visibleRightActionIds], [
    "net-alert",
    "subagents",
    "share",
    "stop",
    "workspace",
    "new-session",
    "more-or-pin",
  ]);
  const subAct = phoneTop.rightActions.find((a) => a.id === "subagents");
  assert.equal(subAct.badgeText, "1/2");
  assert.equal(subAct.active, true);
  assert.equal(phoneTop.rightActions.find((a) => a.id === "more-or-pin").icon, "pin");

  // Desktop hides mobile-only new-session icon
  const deskTop = core.resolveChatTopbarState({
    detail,
    isPhoneViewport: false,
    capabilities: { agents: true, publicShare: true },
  });
  assert.equal(deskTop.leftSlots.showBack, false);
  assert.equal(deskTop.visibleRightActionIds.includes("new-session"), false);

  // Bot-draft, new-draft, and room modes
  const botTop = core.resolveChatTopbarState({
    detail: { id: "__bot_draft__:b1", botId: "b1", engine: "codex", title: "Helper", timeline: [] },
    isPhoneViewport: true,
    capabilities: { agents: true },
  });
  assert.equal(botTop.kind, "bot-draft");
  assert.equal(botTop.leftSlots.showBotAvatar, true);
  assert.deepEqual([...botTop.visibleRightActionIds], ["share", "bot-edit", "workspace"]);

  const draftTop = core.resolveChatTopbarState({
    detail: { id: "__draft__", engine: "codex", title: "New Chat", timeline: [] },
    isPhoneViewport: true,
    draftProjectLabel: "Temp",
  });
  assert.equal(draftTop.kind, "new-draft");
  assert.equal(draftTop.leftSlots.shortCwd, "Temp");

  const roomTop = core.resolveChatTopbarState({
    kind: "room",
    roomId: "r-1",
    roomTitle: "Team",
    isPhoneViewport: true,
  });
  assert.equal(roomTop.kind, "room");
  assert.deepEqual([...roomTop.visibleRightActionIds], ["workspace"]);

  // Two-row composer: left '+' morphs to 'x' + gold dot, elastic spacer, right 4 compact controls
  const comp = core.resolveChatComposerState({
    detail,
    draft: "",
    capabilities: { agents: true },
    openCombo: "skills",
    selectedSkills: ["ui-frontend"],
    permMode: { mode: "turbo", options: [{ id: "turbo" }], supported: true },
    engineCatalog: {
      engine: "antigravity",
      defaultModel: "gemini-pro-medium",
      models: [
        { id: "gemini-pro-low", label: "Gemini Pro (low)" },
        { id: "gemini-pro-medium", label: "Gemini Pro (medium)" },
        { id: "gemini-pro-high", label: "Gemini Pro (high)" },
      ],
    },
    quotaTelemetry: { ctxTokens: 4000, ctxWindow: 100000, ctxPct: 4, quotaPct: 82, quotaStatusText: "OK" },
  });
  assert.equal(comp.mode, "editable");
  assert.equal(comp.plusButton.isOpen, true);
  assert.equal(comp.plusButton.icon, "close");
  assert.equal(comp.plusButton.hasGoldDot, true);
  assert.equal(comp.hasElasticSpacer, true);
  assert.deepEqual([...comp.plusButton.menuOrder], [
    "upload-file",
    "take-photo",
    "mention-file",
    "skills",
    "save-env-secret",
  ]);
  assert.deepEqual([...comp.visibleRightControlIds], [
    "dual-ring-quota",
    "perm-shield",
    "model-pill",
    "primary-action",
  ]);
  assert.equal(comp.primaryActionKind, "stop-hard");
  assert.equal(comp.modelFamilies.length, 1); // Antigravity tier collapse
  assert.equal(comp.rightControls.find((c) => c.id === "perm-shield").isFullAutoPerm, true);

  // Typing while running in queue mode switches primary action to queue-send
  const queueComp = core.resolveChatComposerState({
    detail,
    draft: "next step",
    capabilities: { agents: true },
    runningSendMode: "queue",
  });
  assert.equal(queueComp.primaryActionKind, "queue-send");

  // Inline /skill trigger + ranking
  assert.deepEqual(core.matchInlineSlashTrigger("please run /ui-f"), {
    triggerChar: "/",
    triggerIndex: 11,
    query: "ui-f",
  });
  const ranked = core.rankLocalSkills(
    [
      { name: "alpha", description: "ui helper" },
      { name: "ui-frontend", description: "UI kit", pinned: true },
    ],
    "ui"
  );
  assert.equal(ranked[0].name, "ui-frontend");
});

test("4. API ETag 304 + redaction, WS->SSE fallback, delta reconciliation, and 120Hz frame coalescer", async () => {
  const core = await loadClientCore();

  // Redaction strictly hides tokens & secret-keys
  const redacted = core.redactSecretsFromText(
    "https://example.com/api?secret-key=supersecret123&k=abc#token=xyz Bearer my-raw-token lmcp-bearer.tok999"
  );
  assert.equal(redacted.includes("supersecret123"), false);
  assert.equal(redacted.includes("my-raw-token"), false);
  assert.equal(redacted.includes("tok999"), false);
  assert.match(redacted, /\[REDACTED\]/);

  // API real route parity, x-peer-token, X-LocalMCP-Device, X-Idempotency-Key, ETag 304, and token renewal callback
  const recorded = [];
  const renewals = [];
  let calls = 0;
  const client = new core.LmcpApiClient({
    baseOrigin: "http://127.0.0.1:24892",
    bearerToken: "tok-test-placeholder",
    peerToken: "peer-tok-placeholder",
    targetDeviceId: "dev-remote-42",
    clientName: "android-rn",
    onTokenRenewed: (tok, exp) => renewals.push({ tok, exp }),
    fetchImpl: async (url, init) => {
      recorded.push({ url, method: init.method, headers: init.headers, body: init.body });
      calls += 1;
      if (url.includes("/api/ui/bootstrap")) {
        return new Response(JSON.stringify({ ok: true, sessions: [] }), {
          status: 200,
          headers: {
            "x-localmcp-renewed-token": "renewed-tok-placeholder",
            "x-localmcp-token-expires-at": "1893456000000",
          },
        });
      }
      if (url.includes("/api/ui/sessions?detail=")) {
        return new Response(JSON.stringify({ ok: true, session: { id: "codex:s1", engine: "codex", timeline: [] } }), {
          status: 200,
        });
      }
      if (url.endsWith("/api/ui/sessions/send") || url.endsWith("/api/ui/sessions/stop")) {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (calls === 1 || url.endsWith("/api/ui/sessions")) {
        if (!init.headers["If-None-Match"]) {
          return new Response(JSON.stringify({ sessions: [{ id: "s1", engine: "codex" }] }), {
            status: 200,
            headers: { etag: '"v1"' },
          });
        }
        assert.equal(init.headers["If-None-Match"], '"v1"');
        return {
          status: 304,
          ok: false,
          headers: new Headers({ etag: '"v1"' }),
          text: async () => "",
        };
      }
      return new Response("{}", { status: 404 });
    },
  });
  const r1 = await client.fetchSessions();
  const r2 = await client.fetchSessions();
  assert.equal(r1.ok, true);
  assert.equal(r2.notModified, true);
  assert.equal(r2.data.sessions[0].id, "s1");

  const bootRes = await client.fetchBoot({ view: "recent", limit: 60 });
  assert.equal(bootRes.ok, true);
  assert.equal(renewals.length, 1);
  assert.equal(renewals[0].tok, "renewed-tok-placeholder");
  assert.equal(renewals[0].exp, 1893456000000);

  const detailRes = await client.fetchSessionDetail("codex:s1", { limit: 20 });
  assert.equal(detailRes.ok, true);
  const sendRes = await client.sendSessionMessage("codex:s1", { text: "hello" }, { idempotencyKey: "idemp-1" });
  assert.equal(sendRes.ok, true);
  const stopRes = await client.stopSession("codex:s1");
  assert.equal(stopRes.ok, true);

  const bootReq = recorded.find((r) => r.url.includes("/api/ui/bootstrap"));
  assert.ok(bootReq);
  assert.equal(bootReq.headers["x-peer-token"], "peer-tok-placeholder");
  assert.equal("X-LocalMCP-Peer-Token" in bootReq.headers, false);
  assert.equal(bootReq.headers["X-LocalMCP-Device"], "dev-remote-42");
  assert.equal(bootReq.headers["X-LocalMCP-Client"], "android-rn");

  const detailReq = recorded.find((r) => r.url.includes("/api/ui/sessions?detail=codex%3As1"));
  assert.ok(detailReq);
  assert.equal(detailReq.headers.Authorization, "Bearer renewed-tok-placeholder");

  const sendReq = recorded.find((r) => r.url.endsWith("/api/ui/sessions/send"));
  assert.ok(sendReq);
  assert.equal(sendReq.method, "POST");
  assert.equal(sendReq.headers["X-Idempotency-Key"], "idemp-1");
  assert.deepEqual(JSON.parse(sendReq.body), { text: "hello", id: "codex:s1" });

  const stopReq = recorded.find((r) => r.url.endsWith("/api/ui/sessions/stop"));
  assert.ok(stopReq);
  assert.equal(stopReq.method, "POST");
  assert.deepEqual(JSON.parse(stopReq.body), { id: "codex:s1" });

  // session_delta append, gap detection, and optimistic reconciliation
  const baseDetail = {
    id: "codex:s1",
    engine: "codex",
    status: "running",
    pendingQuestion: { id: "q1", stepId: "step-1" },
    timeline: [{ seq: 1, kind: "user", text: "hi" }],
  };
  const opt = {
    id: "opt-1",
    clientMsgId: "cm-42",
    text: "follow up",
    baseLastSeq: 1,
    createdAtMs: Date.now(),
    status: "sending",
  };
  const gapRes = core.applySessionDeltaPure(baseDetail, {
    sessionId: "codex:s1",
    tailItems: [{ seq: 5, kind: "assistant", text: "gap" }],
  });
  assert.equal(gapRes.needsFullCatchup, true);

  const okRes = core.applySessionDeltaPure(
    baseDetail,
    {
      sessionId: "codex:s1",
      status: "ready",
      clientMsgIds: ["cm-42"],
      tailItems: [{ seq: 2, kind: "user", text: "follow up", clientMsgId: "cm-42" }],
    },
    { optimisticTurns: [opt] }
  );
  assert.equal(okRes.needsFullCatchup, false);
  assert.equal(okRes.statusChanged, true);
  assert.equal(okRes.clearedPendingQuestion, true);
  assert.equal(okRes.detail.pendingQuestion, null);
  assert.equal(okRes.remainingOptimistic.length, 0);

  // WS handshake failure falls back seamlessly to SSE with async ticketProvider
  const modes = [];
  let wsInstance = null;
  let sseInstance = null;
  let wsSeenUrl = "";
  let sseSeenUrl = "";
  const transport = new core.LmcpLiveTransport({
    origin: "http://127.0.0.1:24892",
    bearerToken: "tok-test-placeholder",
    targetDeviceId: "dev-remote-42",
    ticketProvider: async () => "tk-once-123",
    wsFactory: (url, protocols) => {
      wsSeenUrl = url;
      assert.deepEqual(protocols, ["lmcp-ui-v1", "lmcp-bearer.tok-test-placeholder"]);
      wsInstance = { readyState: 0, onopen: null, onmessage: null, onerror: null, onclose: null, send() {}, close() {} };
      return wsInstance;
    },
    sseFactory: (url) => {
      sseSeenUrl = url;
      assert.match(url, /\/api\/ui\/stream/);
      sseInstance = { readyState: 1, onopen: null, onmessage: null, onerror: null, close() {} };
      return sseInstance;
    },
    onEvent() {},
    onModeChange: (m) => modes.push(m),
  });
  transport.start({ sessionId: "codex:s1" });
  await new Promise((r) => setTimeout(r, 15));
  assert.match(wsSeenUrl, /ticket=tk-once-123/);
  assert.match(wsSeenUrl, /device=dev-remote-42/);
  wsInstance.onerror(); // fails before onopen -> switches to SSE
  await new Promise((r) => setTimeout(r, 15));
  assert.ok(sseInstance);
  assert.match(sseSeenUrl, /ticket=tk-once-123/);
  sseInstance.onopen();
  assert.equal(transport.getMode(), "sse");
  assert.deepEqual(modes, ["sse"]);
  transport.stop();

  // WS close 4401 stops immediately and fires onAuthRevoked without reconnecting
  let wsCreates4401 = 0;
  let authRevokedInfo = null;
  let ws4401 = null;
  const authTransport = new core.LmcpLiveTransport({
    origin: "http://127.0.0.1:24892",
    wsFactory: () => {
      wsCreates4401 += 1;
      ws4401 = { readyState: 1, onopen: null, onmessage: null, onerror: null, onclose: null, send() {}, close() {} };
      return ws4401;
    },
    onEvent() {},
    onAuthRevoked: (info) => {
      authRevokedInfo = info;
    },
  });
  authTransport.start({ sessionId: "codex:s1" });
  await new Promise((r) => setTimeout(r, 15));
  ws4401.onopen();
  ws4401.onclose({ code: 4401, reason: "unauthorized" });
  assert.equal(authRevokedInfo?.code, 4401);
  assert.equal(authTransport.getMode(), "closed");
  assert.equal(wsCreates4401, 1);

  // SSE HTTP 401 stops immediately and fires onAuthRevoked
  let sseAuthRevoked = null;
  let sse401 = null;
  let wsFail = null;
  const sseAuthTransport = new core.LmcpLiveTransport({
    origin: "http://127.0.0.1:24892",
    wsFactory: () => {
      wsFail = { readyState: 0, onopen: null, onmessage: null, onerror: null, onclose: null, send() {}, close() {} };
      return wsFail;
    },
    sseFactory: () => {
      sse401 = { readyState: 0, onopen: null, onmessage: null, onerror: null, close() {} };
      return sse401;
    },
    onEvent() {},
    onAuthRevoked: (info) => {
      sseAuthRevoked = info;
    },
  });
  sseAuthTransport.start({ sessionId: "codex:s1" });
  await new Promise((r) => setTimeout(r, 15));
  wsFail.onerror();
  await new Promise((r) => setTimeout(r, 15));
  sse401.onerror({ status: 401 });
  assert.equal(sseAuthRevoked?.code, 401);
  assert.equal(sseAuthTransport.getMode(), "closed");

  // Periodic ping & idle watchdog reconnect
  const sentPayloads = [];
  const rtts = [];
  let idleFired = 0;
  let pingWs = null;
  let fakeClock = 10_000;
  const pingTransport = new core.LmcpLiveTransport({
    origin: "http://127.0.0.1:24892",
    pingIntervalMs: 50,
    idleTimeoutMs: 120,
    now: () => fakeClock,
    wsFactory: () => {
      pingWs = {
        readyState: 1,
        onopen: null,
        onmessage: null,
        onerror: null,
        onclose: null,
        send: (data) => sentPayloads.push(JSON.parse(data)),
        close() {},
      };
      return pingWs;
    },
    onEvent() {},
    onRttMs: (rtt) => rtts.push(rtt),
    onIdleTimeout: () => {
      idleFired += 1;
    },
  });
  pingTransport.start({ sessionId: "codex:s1" });
  await new Promise((r) => setTimeout(r, 15));
  pingWs.onopen();
  await new Promise((r) => setTimeout(r, 70));
  assert.ok(sentPayloads.some((p) => p.type === "ping"));
  fakeClock = 10_042;
  pingWs.onmessage({ data: JSON.stringify({ type: "pong", ts: 10_000 }) });
  assert.deepEqual(rtts, [42]);
  await new Promise((r) => setTimeout(r, 160));
  assert.ok(idleFired >= 1);
  pingTransport.stop();

  // 120Hz frame coalescer merges bursty updates and allows immediate flush on status jump
  let flushes = 0;
  let fakeNow = 1000;
  let timerCb = null;
  const coalescer = core.createFrameCoalescer(
    () => {
      flushes += 1;
    },
    {
      minIntervalMs: 16,
      now: () => fakeNow,
      setTimer: (cb) => {
        timerCb = cb;
        return 1;
      },
      clearTimer: () => {
        timerCb = null;
      },
    }
  );
  coalescer.schedule();
  coalescer.schedule();
  coalescer.schedule();
  assert.equal(flushes, 0);
  fakeNow = 1016;
  timerCb();
  assert.equal(flushes, 1);
  coalescer.schedule({ immediate: true });
  assert.equal(flushes, 2);
  coalescer.dispose();
});

test("5. OTA lossless dual-read device migration, EndpointPolicy, and 0.3.0 lock invariants", async () => {
  const core = await loadClientCore();

  // EndpointPolicy enforces HTTPS on public hosts and allows HTTP only on loopback / RFC1918 LAN
  assert.equal(core.normalizeEndpointOrigin("http://evil.example.com"), null);
  assert.equal(core.normalizeEndpointOrigin("https://my.localmcp.net:443"), "https://my.localmcp.net");
  assert.equal(core.normalizeEndpointOrigin("http://127.0.0.1:24892"), "http://127.0.0.1:24892");
  assert.equal(core.normalizeEndpointOrigin("http://192.168.1.5:24892"), "http://192.168.1.5:24892");
  assert.equal(core.normalizeEndpointOrigin("http://10.0.2.2:24892"), "http://10.0.2.2:24892");
  assert.equal(core.resolveSafeHttpUrl("javascript:alert(1)", "https://a.example"), null);
  assert.equal(core.resolveSafeHttpUrl("//evil.example/x", "https://a.example"), null);

  const pair = core.parsePairInput("localmcp://pair?origin=https%3A%2F%2Fnode.localmcp.net&key=k-demo&deviceId=dev-1&engine=codex&sessionId=s9");
  assert.equal(pair.origin, "https://node.localmcp.net");
  assert.equal(pair.deviceId, "dev-1");
  assert.equal(pair.secretOrToken, "k-demo");

  // Dual-read merge across native SecureDeviceStore JSON + FlutterSharedPreferences flutter.* keys
  const merged = core.mergeDualReadDeviceStores({
    nativeSecureDevicesJson: JSON.stringify([
      {
        deviceId: "pc-office",
        alias: "Office PC",
        origin: "https://office.localmcp.net",
        publicUrl: "https://office.localmcp.net",
        lanCandidates: ["http://192.168.10.20:24892"],
        token: "native-tok-placeholder",
        peerToken: "native-peer-placeholder",
        lastActiveAt: 1000,
      },
      {
        deviceId: "pc-lab",
        alias: "Lab PC",
        origin: "http://192.168.10.99:24892",
        lastActiveAt: 500,
      },
    ]),
    nativeActiveDeviceJson: JSON.stringify({
      deviceId: "pc-office",
      origin: "https://office.localmcp.net",
    }),
    flutterPrefs: {
      "flutter.lmcp_flutter_devices_v1": JSON.stringify([
        {
          deviceId: "pc-office",
          alias: "Office Workstation",
          origin: "https://office.localmcp.net",
          lanCandidates: ["http://10.0.0.8:24892"],
          token: "",
          lastActiveAt: 2000,
        },
        {
          deviceId: "pc-home",
          alias: "Home Mac",
          origin: "https://home.localmcp.net",
          token: "flutter-tok-placeholder",
          lastActiveAt: 3000,
        },
      ]),
      "flutter.lmcp_flutter_theme_v1": "dark",
      "flutter.lmcp_flutter_locale_v1": "ja",
      "flutter.lmcp_flutter_session_view_v1": "recent",
      "flutter.lmcp_flutter_notif_mode_v1": "action_only",
    },
  });

  assert.equal(merged.sources.nativeCount, 2);
  assert.equal(merged.sources.flutterCount, 2);
  assert.equal(merged.sources.mergedCount, 3);
  assert.equal(merged.devices[0].deviceId, "pc-home");
  const office = merged.devices.find((d) => d.deviceId === "pc-office");
  assert.equal(office.alias, "Office Workstation");
  assert.equal(office.token, "native-tok-placeholder"); // preserved from SecureDeviceStore
  assert.equal(office.peerToken, "native-peer-placeholder");
  assert.deepEqual([...office.lanCandidates].sort(), [
    "http://10.0.0.8:24892",
    "http://192.168.10.20:24892",
  ]);
  assert.equal(merged.activeDeviceId, "pc-office");
  assert.deepEqual(merged.preferences, {
    theme: "dark",
    locale: "ja",
    sessionView: "recent",
    notificationMode: "action_only",
  });

  // Legacy 'questions' and missing notification preference both normalize to 'action_only'
  const legacyNotif = core.mergeDualReadDeviceStores({
    flutterPrefs: { "flutter.lmcp_flutter_notif_mode_v1": "questions" },
  });
  assert.equal(legacyNotif.preferences.notificationMode, "action_only");
  const defaultNotif = core.mergeDualReadDeviceStores({});
  assert.equal(defaultNotif.preferences.notificationMode, "action_only");

  // Guard root version lock & 9 production dependencies invariant
  const rootPkg = JSON.parse(readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"));
  const verJson = JSON.parse(readFileSync(path.join(REPO_ROOT, "version.json"), "utf8"));
  assert.equal(rootPkg.version, "0.3.0");
  assert.equal(verJson.version, "0.3.0");
  assert.equal(Object.keys(rootPkg.dependencies).length, 9);
});
