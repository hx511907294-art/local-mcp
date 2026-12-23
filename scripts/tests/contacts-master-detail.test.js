import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("/assets/")) {
      return {
        shortCircuit: true,
        url: new URL(`../../src/ui/public/${specifier.slice(8)}`, import.meta.url).href,
      };
    }
    return nextResolve(specifier, context);
  },
});

const {
  aggregateEngineViews,
  getFullKnownEngineCatalog,
  sanitizeInstallLink,
} = await import("../../src/agents/catalog.js");
const {
  renderDesktopContactDetailMarkup,
  renderMobileContactsTabMarkup,
  resolveSelectedContactKey,
} = await import("../../src/ui/public/mobile-tabs-module.js");

const SAMPLE_PROPS = {
  devices: [
    { deviceId: "self_1", alias: "My PC", isSelf: true, online: true },
    {
      deviceId: "ext_1",
      alias: "Carol Agent",
      online: true,
      contactType: "contact",
      contactProfile: { ownerLabel: "Carol", defaultEngine: "claude", note: "Design review" },
    },
  ],
  rooms: [{ id: "room_1", title: "测试1", memberCount: 3, cwd: "C:/repo" }],
  bots: [
    { botId: "bot_local", name: "Helper", defaultEngine: "codex", enabled: true },
    {
      botId: "bot_ext",
      name: "Outside",
      runtimeKind: "external",
      description: "Remote bot",
      source: "Grok Bot",
      avatar: "https://example.test/atagrok.png",
      contactTransports: [{ type: "webhook", address: "https://bot.example/wake" }],
    },
  ],
  engines: [
    { engine: "antigravity", available: true },
    { engine: "gemini", available: true, canStopDesktop: true },
    { engine: "cursor", available: false, installed: true, canLaunch: true },
  ],
  templates: [{ id: "tpl_1", name: "Reviewer", engine: "codex", restrictedSandbox: true }],
  activeDeviceId: "self_1",
  engineLabel: (e) => ({ antigravity: "Antigravity", gemini: "Gemini CLI", cursor: "Cursor", codex: "Codex", claude: "Claude" }[e] || e),
};

test("resolveSelectedContactKey falls back to first visible contact entry", () => {
  assert.equal(resolveSelectedContactKey(SAMPLE_PROPS, ""), "bot:bot_local");
  assert.equal(resolveSelectedContactKey(SAMPLE_PROPS, "missing:id"), "bot:bot_local");
  assert.equal(resolveSelectedContactKey(SAMPLE_PROPS, "engine:gemini"), "engine:gemini");
  assert.equal(resolveSelectedContactKey({ devices: [], engines: [], bots: [], rooms: [], templates: [] }, ""), "");
});

test("renderMobileContactsTabMarkup tags rows with data-contact-key and is-selected and hides rooms", () => {
  const html = renderMobileContactsTabMarkup({
    ...SAMPLE_PROPS,
    selectedContactKey: "engine:antigravity",
  });
  assert.match(html, /data-contact-key="ext:ext_1"/);
  assert.doesNotMatch(html, /data-contact-key="room:room_1"/);
  assert.doesNotMatch(html, /data-action="room-open-create-modal"/);
  assert.doesNotMatch(html, /data-action="contact-add-to-room"/);
  assert.match(html, /data-contact-key="bot:bot_local"/);
  assert.match(html, /data-contact-key="engine:antigravity"/);
  assert.match(html, /class="mobile-contact-row is-selected" data-contact-key="engine:antigravity"/);
  assert.ok(html.indexOf('data-contact-key="bot:bot_local"') < html.indexOf('data-contact-key="engine:antigravity"'));
});

test("renderDesktopContactDetailMarkup renders clean profile cards for each contact kind", () => {
  const extHtml = renderDesktopContactDetailMarkup({ ...SAMPLE_PROPS, selectedContactKey: "ext:ext_1" });
  assert.match(extHtml, /Carol Agent/);
  assert.match(extHtml, /Carol/);
  assert.match(extHtml, /Design review/);
  assert.match(extHtml, /data-action="contact-direct-chat" data-device-id="ext_1"/);
  assert.doesNotMatch(extHtml, /data-action="contact-add-to-room"/);
  assert.match(extHtml, /data-action="edit-external-contact" data-device-id="ext_1"/);
  assert.match(extHtml, /data-action="remove-external-contact" data-device-id="ext_1"/);

  assert.equal(resolveSelectedContactKey(SAMPLE_PROPS, "room:room_1"), "bot:bot_local");

  const localBotHtml = renderDesktopContactDetailMarkup({ ...SAMPLE_PROPS, selectedContactKey: "bot:bot_local" });
  assert.match(localBotHtml, /data-action="chat-bot" data-bot-id="bot_local"/);
  assert.match(localBotHtml, /data-action="edit-bot" data-bot-id="bot_local"/);

  const extBotHtml = renderDesktopContactDetailMarkup({ ...SAMPLE_PROPS, selectedContactKey: "bot:bot_ext" });
  assert.match(extBotHtml, /Outside/);
  assert.match(extBotHtml, /https:\/\/example\.test\/atagrok\.png/);
  assert.match(extBotHtml, /Grok Bot · Webhook/);
  assert.match(extBotHtml, /https:\/\/bot\.example\/wake/);
  assert.match(extBotHtml, /Remote bot/);
  assert.match(extBotHtml, /data-action="chat-bot" data-bot-id="bot_ext"/);
  assert.match(extBotHtml, /data-action="open-external-bot-details" data-bot-id="bot_ext"/);
  assert.doesNotMatch(extBotHtml, /data-action="edit-bot"/);
  assert.doesNotMatch(extBotHtml, /receiver-bearer|signingSecret|Bearer /);

  const readyEngineHtml = renderDesktopContactDetailMarkup({ ...SAMPLE_PROPS, selectedContactKey: "engine:gemini" });
  assert.match(readyEngineHtml, /Gemini CLI/);
  assert.match(readyEngineHtml, /data-action="contacts-start-engine" data-engine="gemini"/);
  assert.match(readyEngineHtml, /data-action="stop-engine" data-engine="gemini"/);

  const stoppedEngineHtml = renderDesktopContactDetailMarkup({ ...SAMPLE_PROPS, selectedContactKey: "engine:cursor" });
  assert.match(stoppedEngineHtml, /Cursor/);
  assert.match(stoppedEngineHtml, /data-action="launch-engine"\s+data-engine="cursor"/);

  const tplHtml = renderDesktopContactDetailMarkup({ ...SAMPLE_PROPS, selectedContactKey: "tpl:tpl_1" });
  assert.match(tplHtml, /Reviewer/);
  assert.match(tplHtml, /data-action="room-open-templates-modal"/);

  const emptyHtml = renderDesktopContactDetailMarkup({
    devices: [],
    engines: [],
    bots: [],
    rooms: [],
    templates: [],
    pcSidebarCollapsed: true,
  });
  assert.match(emptyHtml, /is-empty/);
  assert.match(emptyHtml, /data-action="external-contact-share-invite"/);
  assert.match(emptyHtml, /data-action="toggle-pc-sidebar"/);

  const mobileBackHtml = renderDesktopContactDetailMarkup({
    ...SAMPLE_PROPS,
    selectedContactKey: "bot:bot_local",
    showBackButton: true,
  });
  assert.match(mobileBackHtml, /contact-detail-back-btn/);
  assert.match(mobileBackHtml, /data-action="back-list"/);
});

test("renderMobileContactsTabMarkup keeps disabled bot and external bot rows selectable and removes bottom template list", () => {
  const html = renderMobileContactsTabMarkup({
    ...SAMPLE_PROPS,
    bots: [
      { botId: "bot_off", name: "OfflineBot", defaultEngine: "codex", enabled: false },
      {
        botId: "bot_ext",
        name: "AtaGrok",
        runtimeKind: "external",
        description: "Remote bot",
        source: "Grok Bot",
        avatar: "https://example.test/atagrok.png",
        contactTransports: [
          { type: "email", address: "ata@example.test" },
          { type: "signal_poll", address: "/api/external-bots/signal" },
        ],
      },
    ],
  });
  assert.match(html, /data-contact-key="bot:bot_off"><button type="button" class="mobile-contact-main-btn" data-action="select-contact" data-bot-id="bot_off">/);
  assert.match(html, /data-contact-key="bot:bot_ext"/);
  assert.match(html, /AtaGrok/);
  assert.match(html, /https:\/\/example\.test\/atagrok\.png/);
  assert.match(html, /Grok Bot · Email · Signal polling|Grok Bot · Email · Signal Poll/);
  assert.match(html, /ata@example\.test/);
  assert.match(html, /\/api\/external-bots\/signal/);
  assert.match(html, /data-action="chat-bot" data-bot-id="bot_ext"/);
  assert.doesNotMatch(html, /data-contact-key="tpl:tpl_1"/);
  assert.match(html, /data-contacts-bottom-create="1"[\s\S]*data-action="create-bot"/);
});

test("aggregateEngineViews unifies ACP/ecosystem catalog, deduplicates aliases, and cross-references shared kernels", () => {
  const catalog = getFullKnownEngineCatalog();
  assert.ok(catalog.length >= 60, `Expected >= 60 unique catalog engines, got ${catalog.length}`);
  assert.equal(new Set(catalog.map((c) => c.engine)).size, catalog.length, "Catalog engine IDs must be unique");
  assert.equal(sanitizeInstallLink("javascript:alert(1)"), "");
  assert.equal(sanitizeInstallLink("https://example.com/install"), "https://example.com/install");

  const aggregated = aggregateEngineViews([
    { engine: "codebuddy", available: false, installed: false },
    { engine: "workbuddy", available: true, installed: true, running: true, acpSupported: true, acpRegistryId: "codebuddy-code" },
    {
      engine: "opencode",
      available: true,
      installed: true,
      embeddedHosts: [{ hostId: "minimax-design", hostLabel: "MiniMax Design" }],
    },
    {
      engine: "custom-claw",
      label: "Custom Claw",
      available: true,
      installed: true,
      embeddedKernels: ["opencode"],
      acpSupported: true,
      acpRegistryId: "custom-claw-acp",
      installLink: "javascript:alert(1)",
    },
    {
      engine: "custom-claw-lite",
      label: "Custom Claw Lite",
      available: false,
      installed: true,
      acpSupported: false,
      acpRegistryId: "custom-claw-acp",
    },
  ]);

  // Alias codebuddy collapses into canonical workbuddy
  assert.equal(aggregated.filter((e) => e.engine === "codebuddy").length, 0);
  const workbuddy = aggregated.find((e) => e.engine === "workbuddy");
  assert.ok(workbuddy && workbuddy.available);

  // Unknown custom ACP agents appear dynamically
  const customClaw = aggregated.find((e) => e.engine === "custom-claw");
  assert.ok(customClaw);
  assert.equal(customClaw.installLink, undefined, "Unsafe installLink must be stripped");
  assert.deepEqual(customClaw.sharedAcpWith, ["custom-claw-lite"]);

  // Shared embedded kernel is cross-referenced onto opencode
  const opencode = aggregated.find((e) => e.engine === "opencode");
  assert.ok(opencode);
  assert.equal(opencode.embeddedHosts[0].hostLabel, "MiniMax Design");
  assert.ok(opencode.sharedByApps.some((a) => a.engine === "custom-claw"));

  // Uninstalled catalog entries stay non-runnable (acpSupported=false) with acpCapable=true
  const goose = aggregated.find((e) => e.engine === "goose");
  assert.ok(goose);
  assert.equal(goose.installed, false);
  assert.equal(goose.available, false);
  assert.equal(goose.acpSupported, false);
  assert.equal(goose.acpCapable, true);
  assert.ok(String(goose.installLink || "").startsWith("https://"));
});

test("renderMobileContactsTabMarkup and detail card show dynamic counts, collapsed grey uninstalled ACP entries, and safe links", () => {
  const dynamicEngines = [
    {
      engine: "opencode",
      label: "OpenCode",
      available: true,
      installed: true,
      embeddedHosts: [{ hostId: "minimax-design", hostLabel: "MiniMax Design" }],
      sharedByApps: [{ engine: "autoclaw", label: "AutoClaw" }],
    },
    {
      engine: "goose",
      label: "Goose",
      installed: false,
      available: false,
      acpSupported: false,
      acpCapable: true,
      acpRegistryId: "goose",
      vendor: "Block",
      installLink: "https://block.github.io/goose/",
    },
    {
      engine: "evil-agent",
      label: "Evil Agent",
      installed: false,
      available: false,
      acpCapable: true,
      installLink: "javascript:alert(1)",
    },
  ];
  const html = renderMobileContactsTabMarkup({
    ...SAMPLE_PROPS,
    engines: dynamicEngines,
    engineLabel: (e) => e,
  });
  assert.match(html, /· 1 \/ 3 \]/);
  assert.match(html, /Embedded in MiniMax Design/);
  assert.match(html, /Shared by AutoClaw/);
  assert.match(html, /<details class="contacts-uninstalled-details">/);
  assert.doesNotMatch(html, /<details class="contacts-uninstalled-details" open>/);
  assert.match(html, /Not installed \(2\)/);
  assert.match(html, /class="mobile-contact-row is-uninstalled"[^>]*data-contact-key="engine:goose"[^>]*data-engine="goose"/);
  assert.match(html, /class="contact-engine-tag">ACP<\/span>/);
  assert.doesNotMatch(html, /data-action="launch-engine" data-engine="goose"/);

  const gooseDetail = renderDesktopContactDetailMarkup({
    ...SAMPLE_PROPS,
    engines: dynamicEngines,
    engineLabel: (e) => e,
    selectedContactKey: "engine:goose",
  });
  assert.match(gooseDetail, /contact-detail-avatar is-engine-avatar is-uninstalled/);
  assert.match(gooseDetail, /ACP · goose/);
  assert.match(gooseDetail, /data-action="open-engine-install" data-url="https:\/\/block\.github\.io\/goose\/"/);

  const evilDetail = renderDesktopContactDetailMarkup({
    ...SAMPLE_PROPS,
    engines: dynamicEngines,
    engineLabel: (e) => e,
    selectedContactKey: "engine:evil-agent",
  });
  assert.doesNotMatch(evilDetail, /javascript:/);
  assert.doesNotMatch(evilDetail, /data-action="open-engine-install"/);
});
