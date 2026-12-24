import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { createExternalBotAuthority } from "../../src/bots/external-authority.js";
import { createPrivateExternalBotAdapter } from "../../src/bots/private-external-adapter.js";
import { buildDirectBotContext, formatDirectDispatchResult, sendExternalDirectMessage, stripDirectBotContext } from "../../src/bots/direct-inbox.js";
import { UI_LOCALES, getUiCopy } from "../../src/ui/copy.js";

const EXPECTED_LOCALES = ["zh", "zh-Hant", "en", "ja", "es", "ko", "fr", "de", "pt"];

function extractFunction(source, name) {
  const re = new RegExp(`(?:^|\\r?\\n)((?:async\\s+)?function\\s+${name}\\s*\\([\\s\\S]*?\\r?\\n\\})`);
  const match = source.match(re);
  assert.ok(match, `Could not find function ${name} in app.js`);
  return match[1];
}

function createInMemoryAuthority() {
  const db = new DatabaseSync(":memory:");
  const privateStore = {
    db,
    verify() {},
    seal: (value) => `sealed:${Buffer.from(value).toString("base64")}`,
    unseal: (value) => Buffer.from(value.slice(7), "base64").toString(),
  };
  return { db, authority: createExternalBotAuthority(privateStore) };
}

test("sendExternalDirectMessage marks failed webhook wake as persisted queued and listDirectInbox surfaces wakeStatus", async () => {
  const { db, authority } = createInMemoryAuthority();
  const adapter = createPrivateExternalBotAdapter({
    authority,
    config: { state: { publicMcpUrl: "https://localmcp.example/mcp" } },
    getOwnerId: () => "owner",
    getDeviceId: () => "device",
    projectMessage: async (input) => input,
    post: async () => ({ ok: false, status: 502, error: "Bad Gateway Bearer super-secret" }),
  });
  const botStore = {
    get: (id) => (id === "ext-fail" ? { botId: id, name: "AtaGrok", runtimeKind: "external", enabled: true, defaultCwd: "" } : null),
    readDocument: () => "",
  };
  try {
    authority.createIdentity({ botId: "ext-fail", name: "AtaGrok", ownerId: "owner", homeDeviceId: "device", type: "external_bot" });
    const issued = authority.issueEnrollment("ext-fail", { actor: "owner" });
    await adapter.enroll({ botId: "ext-fail", enrollToken: issued.token });
    authority.setWakeSettings("ext-fail", [{ type: "webhook", url: "https://bot.example/wake", bearer: "super-secret" }]);

    const dispatched = await sendExternalDirectMessage({
      adapter,
      store: botStore,
      botId: "ext-fail",
      content: "ping without wake",
      deliveryId: "dm_wake_fail_1",
      waitSeconds: 0,
    });
    assert.equal(dispatched.ok, false);
    assert.equal(dispatched.persisted, true);
    assert.equal(dispatched.wakeOk, false);
    assert.equal(dispatched.engine, "external");
    assert.equal(dispatched.inboxStatus, "queued");
    assert.equal(dispatched.status, "running");

    const listed = adapter.listDirectInbox("ext-fail");
    assert.equal(listed.length, 1);
    assert.equal(listed[0].deliveryId, "dm_wake_fail_1");
    assert.equal(listed[0].status, "queued");
    assert.equal(listed[0].wakeStatus, "failed");
    assert.equal(JSON.stringify(listed).includes("super-secret"), false);
    assert.equal(JSON.stringify(listed).includes("Bad Gateway"), false);

    // Direct queued inbox item with no wake attempt yet: listDirectInbox omits wakeStatus
    authority.queueInbox({
      botId: "ext-fail",
      roomId: "direct_ext-fail",
      memberId: "direct",
      deliveryId: "dm_wake_none_1",
      content: "ping no attempt yet",
    });
    const noWakeItem = adapter.listDirectInbox("ext-fail").find((m) => m.deliveryId === "dm_wake_none_1");
    assert.equal(noWakeItem?.status, "queued");
    assert.equal(noWakeItem?.wakeStatus, undefined);

    // Signal poll transport: wakes as available and ok is true
    authority.setWakeSettings("ext-fail", [{ type: "signal_poll" }]);
    const polled = await sendExternalDirectMessage({
      adapter,
      store: botStore,
      botId: "ext-fail",
      content: "ping signal poll",
      deliveryId: "dm_wake_poll_1",
      waitSeconds: 0,
    });
    assert.equal(polled.ok, true);
    assert.equal(polled.persisted, true);
    assert.equal(polled.wakeOk, true);
    assert.equal(polled.transport, "signal_poll");
    const polledItem = adapter.listDirectInbox("ext-fail").find((m) => m.deliveryId === "dm_wake_poll_1");
    assert.equal(polledItem?.wakeStatus, "available");
    assert.equal(polledItem?.wakeTransport, "signal_poll");

    const failedSnap = formatDirectDispatchResult({
      botId: "ext-fail",
      deliveryId: "dm_failed",
      snapshot: { status: "failed" },
      wake: { ok: false, status: "failed" },
    });
    assert.equal(failedSnap.ok, false);
    assert.equal(failedSnap.persisted, false);
    assert.equal(failedSnap.wakeOk, false);

    const missingSnap = formatDirectDispatchResult({
      botId: "ext-fail",
      deliveryId: "dm_missing",
      snapshot: null,
      wake: { ok: false, status: "queued" },
    });
    assert.equal(missingSnap.ok, false);
    assert.equal(missingSnap.persisted, undefined);
    assert.equal(missingSnap.wakeOk, false);
  } finally {
    adapter.close();
    db.close();
  }
});

test("submitBotDraftChat keeps bubble and clears draft when external message is persisted with failed wake, and rolls back on real failure", async () => {
  const appCode = await readFile(path.resolve("src/ui/public/app.js"), "utf8");
  const isPersistedSrc = extractFunction(appCode, "isExternalBotMessagePersisted");
  const mapTimelineSrc = extractFunction(appCode, "externalBotTimelineFromMessages");
  const refreshSrc = extractFunction(appCode, "refreshExternalBotChatTimeline");
  const submitSrc = extractFunction(appCode, "submitBotDraftChat");

  const makeHarness = (apiImpl) => {
    const inp = { value: "hello AtaGrok" };
    const toasts = [];
    const patches = [];
    const polls = [];
    const bot = { botId: "ext-1", name: "AtaGrok", runtimeKind: "external", enabled: true, defaultEngine: "", defaultCwd: "" };
    const state = {
      selectedId: "bot-draft:ext-1",
      sending: false,
      sendingSessionId: "",
      stickyBottom: false,
      botList: [bot],
      draftBySession: new Map([["bot-draft:ext-1", "hello AtaGrok"]]),
      activeDetail: {
        id: "bot-draft:ext-1",
        botId: "ext-1",
        runtimeKind: "external",
        isExternalBot: true,
        isBotDraft: true,
        engine: "",
        status: "ready",
        timeline: [],
      },
    };
    const fn = new Function(
      "deps",
      `
      const { state, inp, toasts, patches, polls, apiImpl } = deps;
      const BOT_DRAFT_SESSION_PREFIX = "bot-draft:";
      const HTTP_WRITE_TIMEOUT_MS = 10000;
      const document = { getElementById: (id) => (id === "composer-input" ? inp : null) };
      const UI_COPY = { workbench: { rooms: {
        botUnavailable: "Bot unavailable",
        botChatFailed: "Message failed",
        externalBotQueuedNotWokenToast: "Sent and queued, not woken yet",
      }}};
      const roomCopy = () => UI_COPY.workbench.rooms;
      const findBotById = (id) => state.botList.find((b) => b.botId === id) || null;
      const createClientMsgId = () => "dm_client_1";
      const autoResizeComposer = () => {};
      const patchLiveRegions = (opts) => patches.push(opts);
      const patchComposerSendButton = () => {};
      const pushToast = (msg, isError) => toasts.push({ msg, isError: Boolean(isError) });
      const scheduleExternalBotChatPoll = (...args) => polls.push(args);
      const scheduleBotDraftSessionBindPoll = () => {};
      const refreshBotList = async () => {};
      const focusComposerInputSoon = () => {};
      const apiFetch = apiImpl;
      ${isPersistedSrc}
      ${mapTimelineSrc}
      ${refreshSrc}
      ${submitSrc}
      return { submitBotDraftChat, externalBotTimelineFromMessages, isExternalBotMessagePersisted };
      `
    );
    const api = fn({ state, inp, toasts, patches, polls, apiImpl });
    return { state, inp, toasts, patches, polls, ...api };
  };

  // Case 1: persisted queued with wakeOk: false (GET messages returns wakeStatus: failed)
  {
    const h = makeHarness(async (url, opts) => {
      if (opts?.method === "POST") {
        return {
          ok: true,
          data: { ok: false, persisted: true, wakeOk: false, engine: "external", status: "running", inboxStatus: "queued", deliveryId: "dm_client_1" },
        };
      }
      return {
        ok: true,
        data: { ok: true, messages: [{ deliveryId: "dm_client_1", status: "queued", wakeStatus: "failed", content: "hello AtaGrok", createdAt: 1700000000000 }] },
      };
    });
    const ok = await h.submitBotDraftChat("ext-1", "hello AtaGrok");
    assert.equal(ok, true);
    assert.equal(h.inp.value, "");
    assert.equal(h.state.draftBySession.get("bot-draft:ext-1"), "");
    assert.equal(h.state.activeDetail.timeline.length, 1);
    assert.equal(h.state.activeDetail.timeline[0].text, "hello AtaGrok");
    assert.equal(h.state.activeDetail.timeline[0]._deliveryNotice, "queued_not_woken");
    assert.equal(h.toasts.length, 1);
    assert.equal(h.toasts[0].isError, false);
    assert.equal(h.toasts[0].msg, "Sent and queued, not woken yet");
    assert.equal(h.polls.length, 1);
    assert.equal(h.state.sending, false);
  }

  // Case 2: persisted queued with wakeOk: false AND follow-up GET fails -> bubble still stays
  {
    const h = makeHarness(async (_url, opts) => {
      if (opts?.method === "POST") {
        return {
          ok: true,
          data: { ok: false, persisted: true, wakeOk: false, engine: "external", status: "running", inboxStatus: "queued", deliveryId: "dm_client_1" },
        };
      }
      return { ok: false, data: { error: "temporary get failure" } };
    });
    const ok = await h.submitBotDraftChat("ext-1", "hello AtaGrok");
    assert.equal(ok, true);
    assert.equal(h.inp.value, "");
    assert.equal(h.state.draftBySession.get("bot-draft:ext-1"), "");
    assert.equal(h.state.activeDetail.timeline.length, 1);
    assert.equal(h.state.activeDetail.timeline[0]._deliveryNotice, "queued_not_woken");
    assert.equal(h.toasts[0].isError, false);
  }

  // Case 3: real HTTP failure -> restores draft and rolls back timeline
  {
    const h = makeHarness(async () => ({ ok: false, data: { ok: false, error: "server exploded" } }));
    const ok = await h.submitBotDraftChat("ext-1", "hello AtaGrok");
    assert.equal(ok, false);
    assert.equal(h.inp.value, "hello AtaGrok");
    assert.equal(h.state.draftBySession.get("bot-draft:ext-1"), "hello AtaGrok");
    assert.equal(h.state.activeDetail.timeline.length, 0);
    assert.equal(h.state.activeDetail.status, "ready");
    assert.equal(h.toasts.length, 1);
    assert.equal(h.toasts[0].isError, true);
    assert.equal(h.toasts[0].msg, "server exploded");
    assert.equal(h.polls.length, 0);
  }

  // Case 4: HTTP 200 but persisted: false / status failed -> restores draft and rolls back timeline
  {
    const h = makeHarness(async () => ({ ok: true, data: { ok: false, persisted: false, inboxStatus: "failed", error: "delivery rejected" } }));
    const ok = await h.submitBotDraftChat("ext-1", "hello AtaGrok");
    assert.equal(ok, false);
    assert.equal(h.inp.value, "hello AtaGrok");
    assert.equal(h.state.draftBySession.get("bot-draft:ext-1"), "hello AtaGrok");
    assert.equal(h.state.activeDetail.timeline.length, 0);
    assert.equal(h.toasts[0].isError, true);
  }

  // Case 5: externalBotTimelineFromMessages notice mapping
  {
    const h = makeHarness(async () => ({ ok: true, data: {} }));
    const timeline = h.externalBotTimelineFromMessages(
      [
        { deliveryId: "d1", status: "queued", wakeStatus: "failed", content: "m1", createdAt: 1000 },
        { deliveryId: "d2", status: "queued", content: "m2", createdAt: 2000 },
        { deliveryId: "d3", status: "queued", wakeStatus: "available", content: "m3", createdAt: 3000 },
        { deliveryId: "d4", status: "done", wakeStatus: "failed", content: "m4", reply: "r4", createdAt: 4000, updatedAt: 5000 },
        { deliveryId: "d5", status: "queued", wakeTransport: "signal_poll", content: "m5", createdAt: 6000 },
      ],
      "AtaGrok"
    );
    assert.equal(timeline[0]._deliveryNotice, "queued_not_woken");
    assert.equal(timeline[1]._deliveryNotice, "queued_not_woken");
    assert.equal(timeline[2]._deliveryNotice, "waiting_signal_poll");
    assert.equal(timeline[3]._deliveryNotice, undefined);
    assert.equal(timeline[4].kind, "assistant");
    assert.equal(timeline[4].text, "r4");
    assert.equal(timeline[5]._deliveryNotice, "waiting_signal_poll");
    const fallbackTl = h.externalBotTimelineFromMessages(
      [{ deliveryId: "d6", status: "queued", content: "m6", createdAt: 7000 }],
      "Muse",
      { contactTransports: [{ type: "signal_poll", address: "/api/external-bots/signal" }] }
    );
    assert.equal(fallbackTl[0]._deliveryNotice, "waiting_signal_poll");
  }
});

test("external bot chat header, empty stage, and composer never fall back to local Antigravity engine or model selector", async () => {
  const appCode = await readFile(path.resolve("src/ui/public/app.js"), "utf8");
  const isExtSrc = extractFunction(appCode, "isExternalBotDetail");
  const buildDraftSrc = extractFunction(appCode, "buildBotDraftSessionDetail");
  const modelPopoverSrc = extractFunction(appCode, "renderComposerModelPopoverMarkup");
  const modelSelectorSrc = extractFunction(appCode, "renderComposerModelSelectorsMarkup");
  const timelineSrc = extractFunction(appCode, "renderTimelineMarkup");
  const headerSrc = extractFunction(appCode, "renderDetailHeaderInnerMarkup");
  const isDraftIdSrc = extractFunction(appCode, "isBotDraftSessionId");
  const botIdFromDraftSrc = extractFunction(appCode, "botIdFromDraftSessionId");
  const isDraftDetailSrc = extractFunction(appCode, "isBotDraftSessionDetail");

  const zhCopy = getUiCopy("zh");
  const fn = new Function(
    "zhCopy",
    `
    const BOT_DRAFT_SESSION_PREFIX = "bot-draft:";
    const state = {
      createEngine: "antigravity",
      capabilities: { agents: true },
      botList: [
        { botId: "ext-1", name: "AtaGrok", runtimeKind: "external", defaultEngine: "", defaultCwd: "", enabled: true, avatarState: "idle" },
        { botId: "loc-1", name: "LocalCodex", runtimeKind: "local", defaultEngine: "codex", defaultCwd: "C:/repo", enabled: true, avatarState: "idle" },
        { botId: "loc-empty", name: "LocalDefault", runtimeKind: "local", defaultEngine: "", defaultCwd: "C:/repo", enabled: true, avatarState: "idle" },
      ],
      openCombo: "composer-model",
      pcSidebarCollapsed: false,
      rightPanelOpen: false,
      externalBotCaps: { enabled: true },
      rawSegmentViewBySession: new Map(),
      showDetailSkeleton: "",
    };
    const UI_COPY = zhCopy;
    const roomCopy = () => UI_COPY.workbench.rooms;
    const wbCopy = () => UI_COPY.workbench;
    const esc = (v) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    const ICONS = { back: "", sidebar: "", settings: "", moreHorizontal: "", panelRight: "", chevronDown: "" };
    const findBotById = (id) => state.botList.find((b) => b.botId === id) || null;
    const botProjectLabel = (p) => String(p || "").split(/[\\\\/]/).filter(Boolean).pop() || "";
    const shortPath = (p) => String(p || "");
    const engineLabel = (eng) => ({ antigravity: "Antigravity", codex: "Codex" }[eng] || eng);
    const renderEngineIconMarkup = (eng) => \`<i data-engine="\${eng}"></i>\`;
    const resolveAvatarStateFromRuntime = ({ bot }) => bot?.avatarState || "idle";
    const resolveBotStateLabel = (st) => (st === "idle" ? "空闲" : st);
    const avatarCalls = [];
    const renderBotAvatarMarkup = (opts) => { avatarCalls.push(opts); return "<span class='av'></span>"; };
    const isRemoteDeviceSelected = () => false;
    const isPhoneViewport = () => Boolean(state.phoneViewport);
    const isDraftSessionDetail = () => false;
    const resolveComposerModelState = () => ({ hasModels: true, showEffort: true, triggerText: "Gemini Helium (XHigh)", activeModelLabel: "Gemini Helium", effectiveEffort: "XHigh" });
    const effortDisplayLabel = (v) => String(v || "");
    const modelDisplayLabel = (_e, m) => String(m || "");
    const getCrossEngineHandoffCandidates = () => [{ engine: "codex" }];
    const getPendingHandoffTarget = () => null;
    const renderComposerEffortSegmentedMarkup = () => "";
    const renderComboListMarkup = () => "";
    const buildAskCardMarkupForDetail = () => "";
    const renderTimelineErrorBarMarkup = () => "";
    const renderTimelineHistoryBarContent = () => "";
    const renderTimelineRunningBarMarkup = () => "";
    const localizeToolMeta = () => null;
    const renderSingleTimelineItemMarkup = (_id, item) => \`<article class="turn-user\${item._deliveryNotice === "queued_not_woken" ? " is-queued-not-woken" : ""}" data-delivery-notice="\${item._deliveryNotice || ""}"><div class="turn-user-bubble">\${esc(item.text)}</div><span class="turn-optimistic-badge is-queued-warn">\${item._deliveryNotice === "queued_not_woken" ? esc(roomCopy().externalBotQueuedNotWoken) : ""}</span></article>\`;
    ${isDraftIdSrc}
    ${botIdFromDraftSrc}
    ${isDraftDetailSrc}
    ${isExtSrc}
    ${buildDraftSrc}
    ${modelPopoverSrc}
    ${modelSelectorSrc}
    ${timelineSrc}
    ${headerSrc}
    return { state, avatarCalls, isExternalBotDetail, buildBotDraftSessionDetail, renderComposerModelPopoverMarkup, renderComposerModelSelectorsMarkup, renderTimelineMarkup, renderDetailHeaderInnerMarkup };
    `
  );

  const ui = fn(zhCopy);
  const extDetail = ui.buildBotDraftSessionDetail(ui.state.botList[0]);
  assert.equal(extDetail.engine, "");
  assert.equal(extDetail.runtimeKind, "external");
  assert.equal(extDetail.isExternalBot, true);

  const localDetail = ui.buildBotDraftSessionDetail(ui.state.botList[1]);
  assert.equal(localDetail.engine, "codex");
  assert.equal(localDetail.isExternalBot, false);

  const localFallbackDetail = ui.buildBotDraftSessionDetail(ui.state.botList[2]);
  assert.equal(localFallbackDetail.engine, "antigravity");

  // Even if engine is polluted, external bot never renders model selector or popover
  const pollutedExt = { ...extDetail, engine: "antigravity" };
  assert.equal(ui.isExternalBotDetail(pollutedExt), true);
  assert.equal(ui.renderComposerModelSelectorsMarkup(extDetail), "");
  assert.equal(ui.renderComposerModelSelectorsMarkup(pollutedExt), "");
  assert.equal(ui.renderComposerModelPopoverMarkup(pollutedExt), "");
  assert.match(ui.renderComposerModelSelectorsMarkup(localDetail), /composer-model/);

  // Header shows clean external bot subtitle and details action, never Antigravity
  const extHeader = ui.renderDetailHeaderInnerMarkup(extDetail);
  assert.doesNotMatch(extHeader, /Antigravity/i);
  assert.doesNotMatch(extHeader, /Gemini Helium/i);
  assert.doesNotMatch(extHeader, /data-action="edit-bot"/);
  assert.match(extHeader, /data-action="open-external-bot-details"/);
  assert.match(extHeader, /外部 Bot/);
  assert.match(extHeader, /空闲/);

  const localHeader = ui.renderDetailHeaderInnerMarkup(localDetail);
  assert.match(localHeader, /Codex/);
  assert.match(localHeader, /data-action="edit-bot"/);

  // Empty external bot stage shows External Bot subtitle, never Antigravity
  ui.avatarCalls.length = 0;
  ui.state.phoneViewport = false;
  const extEmpty = ui.renderTimelineMarkup(extDetail);
  assert.doesNotMatch(extEmpty, /Antigravity/i);
  assert.match(extEmpty, /外部 Bot/);
  assert.match(extEmpty, /draft-bot-stage/);
  assert.equal(ui.avatarCalls.at(-1)?.followPointer, true);
  ui.state.phoneViewport = true;
  ui.renderTimelineMarkup(extDetail);
  assert.equal(ui.avatarCalls.at(-1)?.followPointer, false);
  ui.state.phoneViewport = false;

  // Non-empty external bot timeline renders actual messages instead of empty draft stage
  const extWithMsg = {
    ...extDetail,
    timeline: [{ kind: "user", seq: 1, text: "hello", _deliveryNotice: "queued_not_woken" }],
  };
  const extTimeline = ui.renderTimelineMarkup(extWithMsg);
  assert.doesNotMatch(extTimeline, /draft-bot-stage/);
  assert.match(extTimeline, /is-queued-not-woken/);
  assert.match(extTimeline, /已发送, 排队中 \(暂未唤醒\)/);

  // Source guards for patchTimelineIncremental transitions
  assert.match(appCode, /inner\.classList\.contains\("draft-session-stage"\)/);
  assert.match(appCode, /existingEl\.dataset\.deliveryNotice/);
  // Mobile perf guards: skip auto-opening keyboard on phone, disable pointer tracking, prune detached bot avatars
  assert.match(appCode, /function focusComposerInputSoon\(\{\s*allowPhone\s*=\s*false\s*\}\s*=\s*\{\}\)\s*\{\s*if\s*\(!allowPhone\s*&&\s*isPhoneViewport\(\)\)\s*return;/);
  assert.match(appCode, /focusComposerInputSoon\(\{\s*allowPhone:\s*true\s*\}\);/);
  assert.match(appCode, /followPointer:\s*!isPhoneViewport\(\)/);
  assert.match(appCode, /timelineEl\.innerHTML\s*=\s*renderTimelineMarkup\(detail\);\s*syncBotAvatarHosts\(timelineEl\);/);
  assert.match(appCode, /detailPane\.dataset\.roomId\s*=\s*state\.activeRoomId\s*\|\|\s*"";\s*syncBotAvatarHosts\(detailPane\);/);
});

test("external bot live waiting, timeout, and queued copy has 9-locale parity with no emoji or full-width punctuation", () => {
  const fullWidthRe = /[\uFF01-\uFF5E\u3001\u3002\u300A-\u3011\u201C\u201D\u2018\u2019]/;
  const emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;
  const keys = [
    "externalBotQueuedNotWoken",
    "externalBotQueuedNotWokenToast",
    "externalBotWaitingShort",
    "externalBotWaitingLong",
    "externalBotWaitingLongQueued",
    "externalBotWaitingPollBadge",
    "externalBotWaitingLongPoll",
    "externalBotTimedOutBadge",
    "externalBotFailedBadge",
    "externalBotReasonWakeExhausted",
    "externalBotReasonQueueTimeout",
    "externalBotReasonReplyTimeout",
    "externalBotReasonFailed",
    "externalBotRetryBtn",
    "externalBotRestoreBtn",
    "externalBotCancelWaitBtn",
    "externalBotCancelledBadge",
    "externalBotReasonCancelled",
    "externalBotCancelledToast",
  ];
  for (const loc of EXPECTED_LOCALES) {
    const rooms = UI_LOCALES[loc]?.workbench?.rooms;
    assert.ok(rooms, `missing workbench.rooms for ${loc}`);
    for (const key of keys) {
      const val = rooms[key];
      assert.equal(typeof val, "string", `missing ${key} in ${loc}`);
      assert.ok(val.trim().length > 0, `empty ${key} in ${loc}`);
      assert.equal(fullWidthRe.test(val), false, `full-width punctuation found in ${loc}.${key}: ${val}`);
      assert.equal(emojiRe.test(val), false, `emoji found in ${loc}.${key}: ${val}`);
      if (key === "externalBotWaitingLong" || key === "externalBotWaitingLongQueued" || key === "externalBotWaitingLongPoll") {
        assert.equal(val.includes("{elapsed}"), true, `missing {elapsed} placeholder in ${loc}.${key}`);
      }
    }
  }
});

test("external bot direct inbox keeps bot context for delivery while hiding it from chat history", async () => {
  const { db, authority } = createInMemoryAuthority();
  const adapter = createPrivateExternalBotAdapter({
    authority,
    config: { state: { publicMcpUrl: "https://localmcp.example/mcp" } },
    getOwnerId: () => "owner",
    getDeviceId: () => "device",
    projectMessage: async (input) => input,
    post: async () => ({ ok: true, status: 204 }),
  });
  const docs = {
    "SOUL.md": "# AtaGrok\n\nAtaGrok (Grok Bot) external bot\n",
    "MEMORY.md": "- prefers concise Chinese replies\n",
    "AGENTS.md": "Always cite sources.\n",
  };
  const bot = {
    botId: "ext-ctx",
    name: "AtaGrok",
    runtimeKind: "external",
    enabled: true,
    defaultCwd: "C:/Users/demo/project",
  };
  const botStore = {
    get: (id) => (id === "ext-ctx" ? bot : null),
    readDocument: (id, name) => (id === "ext-ctx" ? docs[name] || "" : ""),
  };
  try {
    authority.createIdentity({ botId: "ext-ctx", name: "AtaGrok", ownerId: "owner", homeDeviceId: "device", type: "external_bot" });
    const issued = authority.issueEnrollment("ext-ctx", { actor: "owner" });
    const enrolled = await adapter.enroll({ botId: "ext-ctx", enrollToken: issued.token });
    authority.setWakeSettings("ext-ctx", [{ type: "signal_poll" }]);

    // 1) New direct message keeps full preamble for bot_inbox_claim, clean text for chat history.
    const sent = await sendExternalDirectMessage({
      adapter,
      store: botStore,
      botId: "ext-ctx",
      content: "你好啊",
      deliveryId: "dm_clean_1",
      waitSeconds: 0,
    });
    assert.equal(sent.ok, true);
    const storedRow = db.prepare("SELECT content_sealed, display_content_sealed FROM ext_bot_inbox WHERE delivery_id='dm_clean_1'").get();
    assert.equal(storedRow.content_sealed.includes("你好啊"), false);
    assert.equal(storedRow.display_content_sealed.includes("你好啊"), false);
    assert.ok(storedRow.display_content_sealed.length > 0);

    const claimed = authority.claimInbox("ext-ctx", enrolled.callbackToken, "dm_clean_1");
    assert.match(claimed.content, /\[Bot SOUL\]\n# AtaGrok/);
    assert.match(claimed.content, /\[Bot MEMORY\]/);
    assert.match(claimed.content, /\[Bot AGENTS\]/);
    assert.match(claimed.content, /\[Bot CWD\]\nC:\/Users\/demo\/project/);
    assert.match(claimed.content, /\n\n你好啊$/);

    // 2) Literal user text starting with [Bot SOUL] is preserved when displayContent is stored.
    await sendExternalDirectMessage({
      adapter,
      store: botStore,
      botId: "ext-ctx",
      content: "[Bot SOUL]\nliteral user message",
      deliveryId: "dm_literal_1",
      waitSeconds: 0,
    });

    // 3) Legacy row (no display_content_sealed) strips exact multi-paragraph SOUL/MEMORY/AGENTS/CWD prefix.
    const legacyPayload = [buildDirectBotContext(botStore, "ext-ctx", bot), "legacy hello"].join("\n\n");
    authority.queueInbox({
      botId: "ext-ctx",
      roomId: "direct_ext-ctx",
      memberId: "direct",
      deliveryId: "dm_legacy_1",
      content: legacyPayload,
    });

    const messages = adapter.listDirectInbox("ext-ctx", {
      stripContext: (raw) => stripDirectBotContext(raw, { store: botStore, botId: "ext-ctx", bot }),
    });
    assert.equal(messages.find((m) => m.deliveryId === "dm_clean_1")?.content, "你好啊");
    assert.equal(messages.find((m) => m.deliveryId === "dm_literal_1")?.content, "[Bot SOUL]\nliteral user message");
    assert.equal(messages.find((m) => m.deliveryId === "dm_legacy_1")?.content, "legacy hello");

    // 4) Helper edge cases: CRLF, edited SOUL followed by [Bot CWD], mid-text marker kept intact.
    assert.equal(
      stripDirectBotContext("[Bot SOUL]\r\n# AtaGrok\r\n\r\nAtaGrok (Grok Bot) external bot\r\n\r\n\r\nhello", {
        store: botStore,
        botId: "ext-ctx",
        bot,
      }),
      "hello"
    );
    assert.equal(
      stripDirectBotContext("[Bot SOUL]\n# Edited\n\nold desc\n\n[Bot CWD]\nC:/old\n\ncheck status", {
        store: botStore,
        botId: "ext-ctx",
        bot,
      }),
      "check status"
    );
    assert.equal(
      stripDirectBotContext("[Bot Memory Topics]\n- memory/prefs.md\n\nhello", {
        store: botStore,
        botId: "ext-ctx",
        bot,
      }),
      "hello"
    );
    assert.equal(
      stripDirectBotContext("please explain [Bot SOUL]\n# sample", {
        store: botStore,
        botId: "ext-ctx",
        bot,
      }),
      "please explain [Bot SOUL]\n# sample"
    );

    // 5) Tampered display_content_sealed fails closed on integrity check.
    db.prepare("UPDATE ext_bot_inbox SET display_content_sealed=? WHERE delivery_id='dm_clean_1'").run(
      `sealed:${Buffer.from("tampered").toString("base64")}`
    );
    assert.throws(() => adapter.listDirectInbox("ext-ctx"), /integrity failure/);
  } finally {
    adapter.close();
    db.close();
  }
});

test("external bot waiting bar shows calm short wait (<20s) and reassuring long wait (>=20s)", async () => {
  const tlCode = await readFile(path.resolve("src/ui/public/turn-timeline.js"), "utf8");
  const extractExportedFn = (name) => {
    const re = new RegExp(`(?:^|\\r?\\n)export\\s+(function\\s+${name}\\s*\\([\\s\\S]*?\\r?\\n\\})`);
    const match = tlCode.match(re);
    assert.ok(match, `Could not find exported function ${name} in turn-timeline.js`);
    return match[1];
  };
  const fn = new Function(
    `
    const EXTERNAL_BOT_LONG_WAIT_MS = 20_000;
    const esc = (v) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    const extractToolDisplayInfo = () => ({ toolName: "", toolDisplayName: "", toolDescription: "" });
    ${extractExportedFn("formatExternalBotWaitDuration")}
    ${extractExportedFn("resolveRunningPhaseInfo")}
    ${extractExportedFn("renderTimelineRunningBarMarkup")}
    return { EXTERNAL_BOT_LONG_WAIT_MS, formatExternalBotWaitDuration, resolveRunningPhaseInfo, renderTimelineRunningBarMarkup };
    `
  );
  const {
    EXTERNAL_BOT_LONG_WAIT_MS,
    formatExternalBotWaitDuration,
    resolveRunningPhaseInfo,
    renderTimelineRunningBarMarkup,
  } = fn();

  const zhCopy = getUiCopy("zh");
  const baseCreated = 1_700_000_000_000;
  const detail = {
    id: "__bot_draft__:ext-1",
    isExternalBot: true,
    runtimeKind: "external",
    status: "running",
    timeline: [
      { kind: "user", seq: 1, deliveryId: "d1", text: "deep search", deliveryStatus: "running", createdAt: baseCreated },
    ],
  };

  assert.equal(formatExternalBotWaitDuration(5_000), "5s");
  assert.equal(formatExternalBotWaitDuration(150_000), "2m 30s");

  const shortInfo = resolveRunningPhaseInfo(detail, { UI_COPY: zhCopy, now: baseCreated + 8_000 });
  assert.equal(shortInfo?.phase, "external_waiting");
  assert.match(shortInfo?.label || "", /等待回复/);
  const shortMarkup = renderTimelineRunningBarMarkup(detail, { UI_COPY: zhCopy, now: baseCreated + 8_000 });
  assert.match(shortMarkup, /is-external-wait/);
  assert.doesNotMatch(shortMarkup, /is-long-wait/);
  assert.doesNotMatch(shortMarkup, /cancel-external-bot-wait/);

  const longInfo = resolveRunningPhaseInfo(detail, { UI_COPY: zhCopy, now: baseCreated + EXTERNAL_BOT_LONG_WAIT_MS + 130_000 });
  assert.equal(longInfo?.phase, "external_waiting_long");
  assert.match(longInfo?.label || "", /2m 30s/);
  assert.match(longInfo?.label || "", /自动显示/);
  assert.equal(longInfo?.canCancelWait, true);
  assert.equal(longInfo?.botId, "ext-1");
  assert.equal(longInfo?.deliveryId, "d1");
  const longMarkup = renderTimelineRunningBarMarkup(detail, { UI_COPY: zhCopy, now: baseCreated + EXTERNAL_BOT_LONG_WAIT_MS + 130_000 });
  assert.match(longMarkup, /is-external-wait is-long-wait/);
  assert.match(longMarkup, /data-action="cancel-external-bot-wait"/);
  assert.match(longMarkup, /data-bot-id="ext-1"/);
  assert.match(longMarkup, /data-delivery-id="d1"/);
  assert.match(longMarkup, /取消等待/);

  // queued_not_woken long wait uses dedicated reassuring queued message and still exposes cancel button
  const queuedDetail = {
    ...detail,
    timeline: [
      { kind: "user", seq: 1, deliveryId: "d2", text: "queued msg", deliveryStatus: "queued", _deliveryNotice: "queued_not_woken", createdAt: baseCreated },
    ],
  };
  const queuedLongInfo = resolveRunningPhaseInfo(queuedDetail, { UI_COPY: zhCopy, now: baseCreated + 45_000 });
  assert.equal(queuedLongInfo?.phase, "external_waiting_long");
  assert.match(queuedLongInfo?.label || "", /45s/);
  assert.match(queuedLongInfo?.label || "", /重试唤醒/);
  assert.equal(queuedLongInfo?.canCancelWait, true);
  assert.equal(queuedLongInfo?.deliveryId, "d2");
});

test("external bot adaptive polling never stops at 40s, backs off smoothly, and stops once terminal", async () => {
  const appCode = await readFile(path.resolve("src/ui/public/app.js"), "utf8");
  const delaySrc = extractFunction(appCode, "getExternalBotPollDelayMs");
  const pendingSrc = extractFunction(appCode, "hasPendingExternalBotDeliveries");
  const mapTimelineSrc = extractFunction(appCode, "externalBotTimelineFromMessages");
  const reasonSrc = extractFunction(appCode, "resolveExternalBotFailureReasonText");
  const pollSrc = extractFunction(appCode, "scheduleExternalBotChatPoll");

  const scheduled = [];
  const state = {
    selectedId: "__bot_draft__:ext-1",
    activeDetail: {
      id: "__bot_draft__:ext-1",
      status: "running",
      timeline: [{ kind: "user", seq: 1, deliveryId: "d1", deliveryStatus: "running", text: "search" }],
    },
  };
  let refreshCount = 0;
  let botListRefreshes = 0;
  const fn = new Function(
    "deps",
    `
    const { state, scheduled, onRefresh, onBotList } = deps;
    const EXTERNAL_BOT_PENDING_STATUSES = new Set(["queued", "waking", "claimed", "running"]);
    const EXTERNAL_BOT_POLL_BACKOFF_MS = [1500, 3000, 5000, 8000];
    let botDraftPollTimer = null;
    const document = { hidden: false };
    const setTimeout = (cb, ms) => { const entry = { cb, ms, cleared: false }; scheduled.push(entry); return entry; };
    const clearTimeout = (entry) => { if (entry) entry.cleared = true; };
    const syncExternalBotWaitTicker = () => {};
    const refreshExternalBotChatTimeline = async () => { onRefresh(); };
    const refreshBotList = async () => { onBotList(); };
    const roomCopy = () => ({});
    ${pendingSrc}
    ${delaySrc}
    ${mapTimelineSrc}
    ${reasonSrc}
    ${pollSrc}
    return { getExternalBotPollDelayMs, hasPendingExternalBotDeliveries, externalBotTimelineFromMessages, resolveExternalBotFailureReasonText, scheduleExternalBotChatPoll };
    `
  );
  const api = fn({
    state,
    scheduled,
    onRefresh: () => { refreshCount += 1; },
    onBotList: () => { botListRefreshes += 1; },
  });

  // Adaptive backoff schedule: 1.5s -> 3s -> 5s -> 8s -> 8s even past attempt 40 & 100
  assert.equal(api.getExternalBotPollDelayMs(0), 1500);
  assert.equal(api.getExternalBotPollDelayMs(1), 3000);
  assert.equal(api.getExternalBotPollDelayMs(2), 5000);
  assert.equal(api.getExternalBotPollDelayMs(3), 8000);
  assert.equal(api.getExternalBotPollDelayMs(45), 8000);
  assert.equal(api.getExternalBotPollDelayMs(120), 8000);

  // Starting at attempt 45 STILL schedules poll (no 40-attempt cutoff)
  api.scheduleExternalBotChatPoll("ext-1", "d1", "__bot_draft__:ext-1", 45);
  assert.equal(scheduled.length, 1);
  assert.equal(scheduled[0].ms, 8000);
  await scheduled[0].cb();
  assert.equal(refreshCount, 1);
  assert.equal(scheduled.length, 2);

  // Once delivery reaches terminal timed_out, polling stops cleanly
  state.activeDetail.status = "ready";
  state.activeDetail.timeline = [{ kind: "user", seq: 1, deliveryId: "d1", deliveryStatus: "timed_out", _deliveryNotice: "timed_out", text: "search" }];
  await scheduled[1].cb();
  assert.equal(refreshCount, 2);
  assert.equal(scheduled.length, 2);
  assert.equal(botListRefreshes, 1);

  // Timeline mapping & failure reason mapping for timed_out, cancelled, and wake_exhausted
  const zhRooms = getUiCopy("zh").workbench.rooms;
  const tl = api.externalBotTimelineFromMessages(
    [
      { deliveryId: "t1", status: "timed_out", failureReason: "claim_timeout", content: "q1", createdAt: 1000 },
      { deliveryId: "f1", status: "failed", failureReason: "wake_exhausted", content: "q2", createdAt: 2000 },
      { deliveryId: "c1", status: "cancelled", failureReason: "owner_cancelled", content: "q3", createdAt: 3000 },
    ],
    "AtaGrok"
  );
  assert.equal(tl[0]._deliveryNotice, "timed_out");
  assert.equal(tl[0].failureReason, "claim_timeout");
  assert.equal(tl[1]._deliveryNotice, "delivery_failed");
  assert.equal(tl[1].failureReason, "wake_exhausted");
  assert.equal(tl[2]._deliveryNotice, "cancelled");
  assert.equal(tl[2].failureReason, "owner_cancelled");
  assert.equal(api.hasPendingExternalBotDeliveries(tl), false);
  assert.match(api.resolveExternalBotFailureReasonText(tl[0], zhRooms), /长时间未返回结果/);
  assert.match(api.resolveExternalBotFailureReasonText(tl[1], zhRooms), /多次尝试唤醒/);
  assert.match(api.resolveExternalBotFailureReasonText(tl[2], zhRooms), /取消等待/);

  // Source guards for SSE live push, cockpit/focus/visibility/reconnect sync, cancel wait, and retry/restore buttons
  assert.match(appCode, /msg\.type === "external_bot_inbox_updated"/);
  assert.match(appCode, /"cancelled"\]\.includes\(String\(msg\.status \|\| ""\)\)/);
  assert.match(appCode, /const activeExtBotId = getActiveExternalBotId\(\);/);
  assert.match(appCode, /data-action="retry-external-bot-msg"/);
  assert.match(appCode, /data-action="restore-external-bot-draft"/);
  assert.match(appCode, /if \(action === "retry-external-bot-msg"/);
  assert.match(appCode, /if \(action === "restore-external-bot-draft"/);
  assert.match(appCode, /if \(action === "cancel-external-bot-wait"/);
  assert.match(appCode, /\/external\/deliveries\/\$\{encodeURIComponent\(deliveryId\)\}\/cancel/);
  assert.match(appCode, /timeline-running-cancel-btn/);
});
