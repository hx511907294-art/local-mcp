import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import test from "node:test";
import { UI_LOCALES, SUPPORTED_UI_LOCALES } from "../../src/ui/copy.js";
import { externalBotAvatarUrl, externalBotCapabilities, externalBotCreateOutcome, externalBotCreatePayload, formatExternalBotUnavailableHint, renderExternalBotCreate } from "../../src/ui/public/external-bot-create.js";

registerHooks({ resolve(specifier, context, nextResolve) {
  if (specifier.startsWith("/assets/")) return { shortCircuit: true, url: new URL(`../../src/ui/public/${specifier.slice(8)}`, import.meta.url).href };
  return nextResolve(specifier, context);
} });
const { renderMobileContactsTabMarkup } = await import("../../src/ui/public/mobile-tabs-module.js");

const capabilities = {
  ok: true, enabled: true,
  transports: [{ type: "webhook", available: true }, { type: "email", available: false }, { type: "signal_poll", available: true }],
  tools: [{ name: "bot_inbox_claim", defaultEnabled: true }, { name: "bot_reply", defaultEnabled: true }],
  avatar: { maxLength: 500, schemes: ["https"] },
};

test("external Bot creation only offers enabled server capabilities", () => {
  assert.equal(externalBotCapabilities({ ...capabilities, enabled: false }), null);
  const caps = externalBotCapabilities(capabilities);
  assert.deepEqual(caps.transports.map((item) => item.type), ["webhook", "signal_poll"]);
  const copy = Object.fromEntries(["botName", "externalBotAvatar", "externalBotDescription", "externalBotRuntime", "externalBotExternal", "externalBotAdapters", "externalBotWebhook", "externalBotWebhookUrl", "externalBotBearer", "externalBotBearerHint", "externalBotEmail", "externalBotEmailAddress", "externalBotSignal", "externalBotTools", "externalBotCreate", "externalBotPriority", "cancelBtn"].map((key) => [key, key]));
  const html = renderExternalBotCreate({ copy, capabilities: caps, escape: (value) => String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;") });
  assert.match(html, /name="name"[^>]*value="externalBotExternal"/);
  assert.match(html, /value="webhook"/);
  assert.match(html, /value="signal_poll"/);
  assert.doesNotMatch(html, /value="email"/);
  assert.match(html, /type="password"/);
  assert.equal(externalBotAvatarUrl("https://example.test/image.png"), "https://example.test/image.png");
  assert.equal(externalBotAvatarUrl("data:image/png;base64,abc"), "");
  assert.equal(externalBotAvatarUrl("https://user:pass@example.test/image.png"), "");
});

test("external Bot payload preserves selected delivery order and drops unadvertised tools", () => {
  const caps = externalBotCapabilities(capabilities);
  const oldFormData = globalThis.FormData;
  globalThis.FormData = class {
    constructor(values) { this.values = values; }
    get(name) { const value = this.values[name]; return Array.isArray(value) ? value[0] : value ?? null; }
    getAll(name) { const value = this.values[name]; return value === undefined ? [] : Array.isArray(value) ? value : [value]; }
  };
  try {
    const form = { name: "Bot", avatar: "", description: "Example", transport: ["webhook", "signal_poll"], "priority:webhook": "2", "priority:signal_poll": "1", webhookUrl: "https://example.test/hook", bearer: "private-value", tool: ["bot_reply", "unadvertised_tool"] };
    const result = externalBotCreatePayload(form, caps, "request-1");
    assert.deepEqual(result.transports.map((item) => item.type), ["signal_poll", "webhook"]);
    assert.deepEqual(result.permissions.tools, ["bot_reply"]);
    assert.throws(() => externalBotCreatePayload({ ...form, "priority:webhook": "1" }, caps, "request-1"), /priority/);
    assert.throws(() => externalBotCreatePayload({ ...form, bearer: "" }, caps, "request-1"), /transport/);
    assert.throws(() => externalBotCreatePayload({ ...form, bearer: "line\nbreak" }, caps, "request-1"), /transport/);
    assert.throws(() => externalBotCreatePayload({ ...form, avatar: "data:image/png;base64,abc" }, caps, "request-1"), /avatar/);
  } finally { globalThis.FormData = oldFormData; }
});

test("external Bot contacts do not expose local session or edit actions", () => {
  const markup = renderMobileContactsTabMarkup({
    bots: [{
      botId: "remote-1",
      name: "Outside",
      runtimeKind: "external",
      avatar: "https://example.test/avatar.png",
      description: "Remote agent",
      source: "Grok Bot",
      contactTransports: [{ type: "webhook", address: "https://example.test/hook" }],
    }],
  });
  assert.match(markup, /Outside/);
  assert.match(markup, /https:\/\/example\.test\/avatar\.png/);
  assert.match(markup, /Grok Bot · Webhook/);
  assert.match(markup, /https:\/\/example\.test\/hook/);
  assert.match(markup, /data-action="chat-bot" data-bot-id="remote-1"/);
  assert.doesNotMatch(markup, /data-action="edit-bot"/);
  assert.doesNotMatch(markup, /private-bearer|signingSecret/);
});

test("external Bot creation keeps source optional and exposes platform preset selector", () => {
  const caps = externalBotCapabilities(capabilities);
  const copy = Object.fromEntries(["botName", "externalBotAvatar", "externalBotDescription", "externalBotNote", "externalBotRuntime", "externalBotExternal", "externalBotAdapters", "externalBotWebhook", "externalBotWebhookUrl", "externalBotBearer", "externalBotBearerHint", "externalBotEmail", "externalBotEmailAddress", "externalBotSignal", "externalBotTools", "externalBotCreate", "externalBotPriority", "cancelBtn", "externalBotSource", "externalBotSourceCustom"].map((key) => [key, key]));
  const html = renderExternalBotCreate({ copy, capabilities: caps, escape: (value) => String(value) });
  assert.match(html, /name="source"/);
  assert.doesNotMatch(html, /<input[^>]*name="source"[^>]*\brequired\b/);
  for (const preset of ["Muse", "Grok Bot", "Doubao", "Gemini Agent", "Claude", "ChatGPT", "OpenClaw"]) {
    assert.ok(html.includes(`data-source-value="${preset}"`), `missing source preset ${preset}`);
  }
  assert.ok(html.includes('data-source-value="__custom__"'));

  const oldFormData = globalThis.FormData;
  globalThis.FormData = class {
    constructor(values) { this.values = values; }
    get(name) { const value = this.values[name]; return Array.isArray(value) ? value[0] : value ?? null; }
    getAll(name) { const value = this.values[name]; return value === undefined ? [] : Array.isArray(value) ? value : [value]; }
  };
  try {
    const payload = externalBotCreatePayload({
      name: "Preset Bot",
      source: "Grok Bot",
      note: "Team helper",
      avatar: "",
      description: "Desc",
      transport: "signal_poll",
      "priority:signal_poll": "1",
      tool: ["bot_reply"],
    }, caps, "req-src");
    assert.equal(payload.source, "Grok Bot");
    assert.equal(payload.note, "Team helper");
    const omitted = externalBotCreatePayload({
      name: "Plain Bot",
      source: "",
      note: "",
      avatar: "",
      description: "",
      transport: "signal_poll",
      "priority:signal_poll": "1",
      tool: ["bot_reply"],
    }, caps, "req-plain");
    assert.equal(omitted.source, undefined);
    assert.equal(omitted.note, undefined);
  } finally { globalThis.FormData = oldFormData; }
});

test("external Bot creation does not expose failed or expired one-time guides", () => {
  const secret = "private-guide-marker";
  const now = 100000;
  assert.deepEqual(externalBotCreateOutcome(null, now), { kind: "uncertain" });
  assert.deepEqual(externalBotCreateOutcome({ ok: false, status: 400, data: { guide: secret, error: secret } }, now), { kind: "uncertain" });
  assert.deepEqual(externalBotCreateOutcome({ ok: true, data: { ok: true, bot: { botId: "bot-1" }, guide: secret, expiresAt: now - 1 } }, now), { kind: "uncertain" });
  assert.deepEqual(externalBotCreateOutcome({ ok: true, data: { ok: true, guide: secret, expiresAt: now + 1000 } }, now), { kind: "uncertain" });
  assert.deepEqual(externalBotCreateOutcome({ ok: true, data: { ok: true, bot: { botId: "bot-1" }, guide: secret, expiresAt: now + 1000 } }, now), { kind: "created", guide: secret, expiresAt: now + 1000 });
});

test("external Bot unavailable hint distinguishes init/ACL failure from disabled feature across all 9 locales", () => {
  for (const locale of SUPPORTED_UI_LOCALES) {
    const rooms = UI_LOCALES[locale]?.workbench?.rooms;
    assert.ok(rooms, `missing rooms copy for ${locale}`);
    assert.equal(typeof rooms.botImportRegHintExternalInitFailed, "string");
    assert.ok(rooms.botImportRegHintExternalInitFailed.includes("{detail}"), `${locale} init failed hint missing {detail}`);
    assert.equal(typeof rooms.botImportRegHintExternalInitFailedGeneric, "string");
    assert.ok(rooms.botImportRegHintExternalInitFailedGeneric.trim().length > 0);
  }
  const zhCopy = UI_LOCALES.zh.workbench.rooms;
  const aclDetail = "path=AppData\\Local|sid=S-1-5-21-1-2-3-9|mask=0x001301BF";
  const aclMsg = formatExternalBotUnavailableHint(zhCopy, { reason: "unsafe_parent_permissions", detail: aclDetail });
  assert.ok(aclMsg.includes(aclDetail));
  assert.equal(aclMsg.includes(zhCopy.botImportRegHintExternalUnavailable), false);
  const reasonOnlyMsg = formatExternalBotUnavailableHint(zhCopy, { reason: "authority_init_failed", detail: "" });
  assert.ok(reasonOnlyMsg.includes("authority_init_failed"));
  assert.equal(reasonOnlyMsg.includes(zhCopy.botImportRegHintExternalUnavailable), false);
  assert.equal(formatExternalBotUnavailableHint(zhCopy, { reason: "not_enabled" }), zhCopy.botImportRegHintExternalUnavailable);
  assert.equal(formatExternalBotUnavailableHint(zhCopy, null), zhCopy.botImportRegHintExternalUnavailable);

  const appSource = readFileSync(path.resolve("src/ui/public/app.js"), "utf8");
  assert.match(appSource, /externalBotCapsError:\s*null/);
  assert.match(appSource, /function applyExternalBotCapsResponse\(capRes\)/);
  assert.match(appSource, /formatExternalBotUnavailableHint\(c,\s*state\.externalBotCapsError\)/);
  assert.match(appSource, /formatExternalBotUnavailableHint\(roomCopy\(\),\s*state\.externalBotCapsError\)/);
  const matchCalls = appSource.match(/applyExternalBotCapsResponse\(/g) || [];
  assert.ok(matchCalls.length >= 5, `expected all 5 capabilities fetch sites to call applyExternalBotCapsResponse, got ${matchCalls.length}`);
});
