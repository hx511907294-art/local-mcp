import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { createExternalBotAuthority } from "../../src/bots/external-authority.js";
import { createPrivateExternalBotAdapter } from "../../src/bots/private-external-adapter.js";

test("failed and interrupted wakes recover after restart only while membership is valid", async () => {
  const db = new DatabaseSync(":memory:");
  const store = { db, verify() {}, seal: (value) => `sealed:${Buffer.from(value).toString("base64")}`, unseal: (value) => Buffer.from(value.slice(7), "base64").toString() };
  let time = 100000;
  let member = true;
  let calls = 0;
  const authority = createExternalBotAuthority(store, { now: () => time });
  const makeAdapter = (success) => createPrivateExternalBotAdapter({ authority, config: { state: { publicMcpUrl: "https://localmcp.example/mcp" } }, getOwnerId: () => "owner", getDeviceId: () => "device", isCurrentMember: () => member, projectMessage: async () => {}, post: async () => { calls += 1; return { ok: success }; } });
  let adapter = makeAdapter(false);
  try {
    authority.createIdentity({ botId: "bot", name: "External", ownerId: "owner", homeDeviceId: "device", type: "external_bot" });
    const issued = authority.issueEnrollment("bot", { actor: "owner" });
    await adapter.enroll({ botId: "bot", enrollToken: issued.token });
    authority.setMember({ botId: "bot", roomId: "room", memberId: "member", enabled: true });
    authority.setWakeSettings("bot", [{ type: "webhook", url: "https://bot.example/wake", bearer: "bearer-value" }]);
    const item = { botId: "bot", roomId: "room", memberId: "member", deliveryId: "failed", content: "private task" };
    assert.equal((await adapter.wakeInbox(item)).status, "queued");
    authority.queueInbox({ ...item, deliveryId: "interrupted" });
    authority.beginInboxWake("bot", "interrupted", "webhook");
    adapter.close();
    adapter = makeAdapter(true);
    time += 61000;
    member = false;
    await adapter.recoverInboxWakes();
    assert.equal(calls, 1);
    member = true;
    await adapter.recoverInboxWakes();
    assert.equal(calls, 3);
    assert.deepEqual(authority.inboxStatus("bot", "failed").attempts.map((entry) => entry.status), ["failed", "delivered"]);
    assert.deepEqual(authority.inboxStatus("bot", "interrupted").attempts.map((entry) => entry.status), ["started", "delivered"]);
    time += 61000;
    await adapter.recoverInboxWakes();
    assert.equal(calls, 3);
  } finally { adapter.close(); db.close(); }
});

test("inbox wake sends only a delivery reference and falls back in configured order", async () => {
  const db = new DatabaseSync(":memory:");
  const store = { db, verify() {}, seal: (value) => `sealed:${Buffer.from(value).toString("base64")}`, unseal: (value) => Buffer.from(value.slice(7), "base64").toString() };
  const authority = createExternalBotAuthority(store);
  const calls = [];
  let emailOk = true;
  const adapter = createPrivateExternalBotAdapter({ authority, config: { state: { publicMcpUrl: "https://localmcp.example/mcp" } }, getOwnerId: () => "owner", getDeviceId: () => "device", projectMessage: async (input) => input,
    post: async (item) => {
      if (item.payload.type === "ping") return { ok: true, json: { type: "pong", deliveryId: item.payload.deliveryId, challenge: item.payload.challenge } };
      calls.push(item);
      return { ok: false, status: 503 };
    },
    sendMail: async (mail) => { calls.push(mail); return { ok: emailOk }; } });
  try {
    const botId = "bot";
    authority.createIdentity({ botId, name: "External", ownerId: "owner", homeDeviceId: "device", type: "external_bot" });
    const issued = authority.issueEnrollment(botId, { actor: "owner" });
    const enrolled = await adapter.enroll({ botId, enrollToken: issued.token });
    const botContext = authority.resolveBotToken(enrolled.callbackToken);
    assert.equal(botContext.botId, botId);
    assert.equal(JSON.stringify(botContext).includes(enrolled.callbackToken), false);
    assert.equal(authority.heartbeatBot(botId, botContext.credentialHash).ok, true);
    authority.setMember({ botId, roomId: "room", memberId: "member", enabled: true });
    const { signal } = authority.setWakeSettings(botId, [{ type: "webhook", url: "https://bot.example/wake", bearer: "bearer-value" }, { type: "email", address: "bot@example.com" }, { type: "signal_poll" }]);
    const sent = await adapter.wakeInbox({ botId, roomId: "room", memberId: "member", deliveryId: "reference", content: "private message" });
    assert.equal(sent.transport, "email");
    assert.deepEqual(calls[0].payload, { deliveryId: "reference" });
    assert.equal(calls[0].bearer, "bearer-value");
    assert.equal(calls[1].text, "reference");
    assert.equal(JSON.stringify(calls).includes("private message"), false);
    assert.equal(authority.countSignal(signal), 1);
    assert.equal(authority.claimInbox(botId, enrolled.callbackToken, "reference").content, "private message");
    assert.equal(authority.countSignal(signal), 0);
    authority.setBotScopes(botId, ["bot_inbox_claim", "bot_heartbeat"]);
    assert.throws(() => authority.prepareInboxReply(botId, botContext.credentialHash, "reference", "reply", "done"), /authorized/);
    authority.setBotScopes(botId, ["bot_inbox_claim", "bot_heartbeat", "bot_reply"]);
    assert.equal(authority.prepareInboxReply(botId, botContext.credentialHash, "reference", "reply", "done").projected, false);
    assert.equal(authority.finishInboxReply(botId, botContext.credentialHash, "reference"), true);
    assert.equal(authority.prepareInboxReply(botId, botContext.credentialHash, "reference", "reply", "done").projected, true);
    assert.throws(() => authority.prepareInboxReply(botId, botContext.credentialHash, "reference", "other", "done"), /conflict/);
    authority.setWakeSettings(botId, [{ type: "webhook", url: "https://bot.example/wake", bearer: "bearer-value" }]);
    const failedWake = await adapter.wakeInbox({ botId, roomId: "room", memberId: "member", deliveryId: "retry-reference", content: "retry task" });
    assert.equal(failedWake.ok, false);
    assert.equal(failedWake.status, "queued");
    assert.equal(authority.inboxStatus(botId, "retry-reference").attempts[0].status, "failed");
    emailOk = false;
    const fallbackSignal = authority.setWakeSettings(botId, [{ type: "webhook", url: "https://bot.example/wake", bearer: "bearer-value" }, { type: "email", address: "bot@example.com" }, { type: "signal_poll" }]).signal;
    const fallback = await adapter.wakeInbox({ botId, roomId: "room", memberId: "member", deliveryId: "fallback-reference", content: "fallback task" });
    assert.equal(fallback.transport, "signal_poll");
    assert.equal(authority.countSignal(fallbackSignal), 2);
    assert.deepEqual(authority.inboxStatus(botId, "fallback-reference").attempts.map((item) => [item.transport, item.status]), [["webhook", "failed"], ["email", "failed"], ["signal_poll", "available"]]);
    assert.deepEqual(db.prepare("SELECT transport,status FROM ext_bot_wake_attempts WHERE delivery_id='reference' ORDER BY id").all().map((row) => [row.transport, row.status]), [["webhook", "failed"], ["email", "delivered"]]);
  } finally { adapter.close(); db.close(); }
});

test("isolated private adapter reserves, registers, projects and revokes", async () => {
  const db = new DatabaseSync(":memory:");
  const store = { db, verify() {}, seal: (value) => `sealed:${Buffer.from(value).toString("base64")}`, unseal: (value) => Buffer.from(value.slice(7), "base64").toString() };
  const calls = [];
  const projected = new Map();
  const authority = createExternalBotAuthority(store);
  const adapter = createPrivateExternalBotAdapter({ enableLegacy: true, authority, config: { state: { publicMcpUrl: "https://localmcp.example/mcp" } }, getOwnerId: () => "owner", getDeviceId: () => "device",
    projectMessage: async (input) => { if (!projected.has(input.clientMsgId)) projected.set(input.clientMsgId, input); return projected.get(input.clientMsgId); },
    post: async (item) => { calls.push(item); return item.payload.type === "ping" ? { ok: true, json: { type: "pong", deliveryId: item.payload.deliveryId, challenge: item.payload.challenge } } : { ok: true, status: 200 }; } });
  try {
    const issued = await adapter.createEnrollment("External", "request");
    const repeated = await adapter.createEnrollment("External", "request");
    assert.equal(repeated.bot.botId, issued.bot.botId);
    assert.equal(repeated.enrollToken, undefined);
    const enrolled = await adapter.enroll({ botId: issued.bot.botId, enrollToken: issued.enrollToken, agentId: "11111111-1111-4111-8111-111111111111", webhookUrl: "https://bot.example/hook", signingSecret: "s".repeat(40) });
    assert.equal(enrolled.bot.status, "active");
    authority.setMember({ botId: issued.bot.botId, roomId: "room", memberId: "member", alias: "alpha", enabled: true });
    const sent = { botId: issued.bot.botId, roomId: "room", memberId: "member", deliveryId: "delivery", content: "hello" };
    assert.equal((await adapter.deliver(sent)).status, "accepted");
    assert.equal((await adapter.deliver(sent)).status, "accepted");
    assert.equal(calls.filter((item) => item.payload.type === "message").length, 1);
    await assert.rejects(adapter.deliver({ ...sent, content: "different" }), /conflict/);
    const event = { roomId: "room", eventId: "event", deliveryId: "delivery", eventType: "result", content: "done" };
    assert.equal((await adapter.acceptEvent(issued.bot.botId, enrolled.callbackToken, event)).ok, true);
    assert.equal((await adapter.acceptEvent(issued.bot.botId, enrolled.callbackToken, event)).deduplicated, true);
    assert.equal(projected.size, 1);
    const betaIssued = await adapter.createEnrollment("Beta", "beta-request");
    const beta = await adapter.enroll({ botId: betaIssued.bot.botId, enrollToken: betaIssued.enrollToken, agentId: "22222222-2222-4222-8222-222222222222", webhookUrl: "https://bot.example/other", signingSecret: "z".repeat(40) });
    authority.setMember({ botId: betaIssued.bot.botId, roomId: "room", memberId: "beta-member", alias: "beta", enabled: true });
    authority.setRatePolicy({ botChainsPer10Minutes: 1 });
    const relay = { roomId: "room", eventId: "relay", eventType: "message", content: "@beta hello" };
    const routed = await adapter.acceptEvent(issued.bot.botId, enrolled.callbackToken, relay);
    assert.equal(routed.routes.length, 1);
    assert.equal(routed.routes[0].state, "accepted");
    assert.equal(calls.filter((item) => item.payload.type === "message" && item.payload.botId === betaIssued.bot.botId).length, 1);
    assert.equal((await adapter.acceptEvent(issued.bot.botId, enrolled.callbackToken, relay)).deduplicated, true);
    assert.equal(calls.filter((item) => item.payload.type === "message" && item.payload.botId === betaIssued.bot.botId).length, 1);
    const betaDelivery = routed.routes[0].delivery_id;
    const returned = await adapter.acceptEvent(betaIssued.bot.botId, beta.callbackToken, { roomId: "room", eventId: "beta-result", eventType: "result", deliveryId: betaDelivery, content: "@alpha reply" });
    assert.equal(returned.routes[0].state, "accepted");
    const alphaDelivery = returned.routes[0].delivery_id;
    const stopped = await adapter.acceptEvent(issued.bot.botId, enrolled.callbackToken, { roomId: "room", eventId: "loop", eventType: "result", deliveryId: alphaDelivery, content: "@beta hello" });
    assert.equal(stopped.code, "EXTERNAL_BOT_CHAIN_STOPPED");
    const limited = await adapter.acceptEvent(issued.bot.botId, enrolled.callbackToken, { ...relay, eventId: "new-chain" });
    assert.equal(limited.code, "EXTERNAL_BOT_ROUTE_RATE_LIMITED");
    assert.ok(limited.retryAt > Date.now());
    assert.equal((await adapter.acceptEvent(issued.bot.botId, enrolled.callbackToken, { ...relay, eventId: "all", content: "@all hello" })).code, "EXTERNAL_BOT_BROADCAST_UNAVAILABLE");
    const self = await adapter.acceptEvent(issued.bot.botId, enrolled.callbackToken, { ...relay, eventId: "self", content: "@alpha hello" });
    assert.equal(self.routes.length, 0);
    await adapter.revoke(issued.bot.botId);
    await assert.rejects(adapter.acceptEvent(issued.bot.botId, enrolled.callbackToken, event), /credential/);
  } finally { adapter.close(); db.close(); }
});

test("revoking a source bot aborts its in-flight relay without claiming delivery", async () => {
  const db = new DatabaseSync(":memory:");
  const store = { db, verify() {}, seal: (value) => `sealed:${Buffer.from(value).toString("base64")}`, unseal: (value) => Buffer.from(value.slice(7), "base64").toString() };
  const authority = createExternalBotAuthority(store);
  let entered;
  let observedSignal;
  const started = new Promise((resolve) => { entered = resolve; });
  const adapter = createPrivateExternalBotAdapter({ enableLegacy: true, authority, config: { state: { publicMcpUrl: "https://localmcp.example/mcp" } }, getOwnerId: () => "owner", getDeviceId: () => "device", projectMessage: async (input) => input,
    post: async ({ payload, signal }) => {
      if (payload.type === "ping") return { ok: true, json: { type: "pong", deliveryId: payload.deliveryId, challenge: payload.challenge } };
      observedSignal = signal; entered();
      return new Promise((resolve, reject) => signal.addEventListener("abort", () => reject(new Error("cancelled")), { once: true }));
    } });
  try {
    const alpha = await adapter.createEnrollment("Alpha", "alpha");
    const alphaBound = await adapter.enroll({ botId: alpha.bot.botId, enrollToken: alpha.enrollToken, agentId: "33333333-3333-4333-8333-333333333333", webhookUrl: "https://bot.example/alpha", signingSecret: "s".repeat(40) });
    const beta = await adapter.createEnrollment("Beta", "beta");
    await adapter.enroll({ botId: beta.bot.botId, enrollToken: beta.enrollToken, agentId: "44444444-4444-4444-8444-444444444444", webhookUrl: "https://bot.example/beta", signingSecret: "z".repeat(40) });
    authority.setMember({ botId: alpha.bot.botId, roomId: "room", memberId: "alpha", alias: "alpha", enabled: true });
    authority.setMember({ botId: beta.bot.botId, roomId: "room", memberId: "beta", alias: "beta", enabled: true });
    const sending = adapter.acceptEvent(alpha.bot.botId, alphaBound.callbackToken, { roomId: "room", eventId: "event", eventType: "message", content: "@beta hello" });
    await started;
    await adapter.revoke(alpha.bot.botId);
    assert.equal(observedSignal.aborted, true);
    const result = await sending;
    assert.equal(result.code, "EXTERNAL_BOT_DELIVERY_UNCONFIRMED");
    assert.equal(result.routes[0].state, "uncertain");
  } finally { adapter.close(); db.close(); }
});

test("email wake format validates, preserves default id compatibility, and sends minimal json pointer without secrets", async () => {
  const db = new DatabaseSync(":memory:");
  const store = { db, verify() {}, seal: (value) => `sealed:${Buffer.from(value).toString("base64")}`, unseal: (value) => Buffer.from(value.slice(7), "base64").toString() };
  const authority = createExternalBotAuthority(store);
  const mails = [];
  const adapter = createPrivateExternalBotAdapter({
    authority,
    config: { state: { publicMcpUrl: "https://localmcp.example/mcp" } },
    getOwnerId: () => "owner",
    getDeviceId: () => "device",
    projectMessage: async (input) => input,
    sendMail: async (mail) => { mails.push(mail); return { ok: true }; },
  });
  try {
    const botId = "mail-bot";
    authority.createIdentity({ botId, name: "Mail Bot", ownerId: "owner", homeDeviceId: "device", type: "external_bot" });
    const issued = authority.issueEnrollment(botId, { actor: "owner" });
    await adapter.enroll({ botId, enrollToken: issued.token });
    authority.setMember({ botId, roomId: "secret-room", memberId: "member", enabled: true });

    // Omitted format and explicit "id" both normalize to legacy { type, address }
    assert.deepEqual(authority.validateWakeSettings([{ type: "email", address: "bot@example.com" }]), [{ type: "email", address: "bot@example.com" }]);
    assert.deepEqual(authority.validateWakeSettings([{ type: "email", address: "bot@example.com", format: "id" }]), [{ type: "email", address: "bot@example.com" }]);
    assert.deepEqual(authority.validateWakeSettings([{ type: "email", address: "bot@example.com", format: "json" }]), [{ type: "email", address: "bot@example.com", format: "json" }]);
    assert.throws(() => authority.validateWakeSettings([{ type: "email", address: "bot@example.com", format: "html" }]), /Invalid wake email format/);
    assert.throws(() => authority.validateWakeSettings([{ type: "email", address: "bot@example.com", format: "template" }]), /Invalid wake email format/);

    // Default / explicit "id" sends legacy subject and bare deliveryId
    authority.setWakeSettings(botId, [{ type: "email", address: "bot@example.com", format: "id" }]);
    const idWake = await adapter.wakeInbox({ botId, roomId: "secret-room", memberId: "member", deliveryId: "deliv-id-1", content: "top-secret-body" });
    assert.equal(idWake.transport, "email");
    assert.equal(mails[0].subject, "LocalMCP delivery");
    assert.equal(mails[0].text, "deliv-id-1");
    assert.equal(JSON.stringify(mails[0]).includes("top-secret-body"), false);

    // "json" sends fixed subject and minimal pointer JSON without body, roomId, expiresAt, or tokens
    authority.setWakeSettings(botId, [{ type: "email", address: "bot@example.com", format: "json" }]);
    const jsonWake = await adapter.wakeInbox({ botId, roomId: "secret-room", memberId: "member", deliveryId: "deliv-json-1", content: "top-secret-body-2" });
    assert.equal(jsonWake.transport, "email");
    assert.equal(mails[1].subject, `[LocalMCP:wake] ${botId} deliv-json-1`);
    const parsed = JSON.parse(mails[1].text);
    assert.deepEqual(parsed, { botId, deliveryId: "deliv-json-1", mcpUrl: "https://localmcp.example/mcp" });
    assert.equal(Object.hasOwn(parsed, "roomId"), false);
    assert.equal(Object.hasOwn(parsed, "expiresAt"), false);
    assert.equal(mails[1].text.includes("top-secret-body-2"), false);
    assert.equal(mails[1].text.includes(issued.token), false);
  } finally { adapter.close(); db.close(); }
});

test("copied enrollment guide enables single-use self-registration without master secret", async () => {
  const db = new DatabaseSync(":memory:");
  const store = { db, verify() {}, seal: (value) => `sealed:${Buffer.from(value).toString("base64")}`, unseal: (value) => Buffer.from(value.slice(7), "base64").toString() };
  let time = 1_000_000;
  const authority = createExternalBotAuthority(store, { now: () => time });
  const bots = new Map();
  const botStore = {
    get: (id) => bots.get(id) || null,
    create: (data) => { bots.set(data.botId, data); return data; },
  };
  const masterSecret = "MASTER_SECRET_KEY_MUST_NEVER_LEAK";
  const adapter = createPrivateExternalBotAdapter({
    authority,
    config: { state: { publicMcpUrl: "https://localmcp.example/mcp", secretKey: masterSecret } },
    getOwnerId: () => "owner",
    getDeviceId: () => "device",
    getBotStore: async () => botStore,
    projectMessage: async (input) => input,
  });
  try {
    const created = await adapter.createReferenceEnrollment({
      requestId: "self-enroll-1",
      name: "Self Bot",
      transports: [{ type: "signal_poll" }],
    });
    assert.equal(created.ok, true);
    assert.equal(created.guide.includes(masterSecret), false);
    assert.equal(created.guide.includes("callbackToken"), true);
    assert.equal(created.guide.includes("claimId"), true);
    assert.equal(created.guide.includes("reset pairing"), true);
    assert.equal(created.guide.includes("GET https://localmcp.example/bot/check"), true);
    assert.equal(created.guide.includes("signal_poll"), true);
    assert.equal(created.guide.includes("nextPollMs"), true);
    assert.equal(created.guide.includes("hasNew"), true);
    assert.equal(created.guide.includes("Muse Mail"), true);
    assert.equal(created.guide.includes("In-place self-profile updates"), true);
    assert.equal(created.guide.includes("avatar: \"random\""), true);
    const { BOT_AVATAR_GALLERY, BOT_AVATAR_PALETTE } = await import("../../src/ui/public/bot-avatar-gallery.js");
    for (const shape of BOT_AVATAR_GALLERY) {
      assert.ok(created.guide.includes(shape.id), `guide missing avatar shape ${shape.id}`);
    }
    for (const swatch of BOT_AVATAR_PALETTE) {
      assert.ok(created.guide.includes(swatch.value), `guide missing palette color ${swatch.value}`);
    }
    const jsonLine = created.guide.split("\n").find((line) => line.startsWith("{"));
    assert.ok(jsonLine, "guide should include JSON enrollment body");
    const enrollPayload = JSON.parse(jsonLine);
    assert.equal(enrollPayload.botId, created.bot.botId);
    assert.equal(typeof enrollPayload.enrollToken, "string");

    // First redemption succeeds and returns exclusive bot credential + mcpUrl
    assert.equal(await adapter.authenticatesEnrollment(enrollPayload), true);
    const enrolled = await adapter.enroll(enrollPayload);
    assert.equal(enrolled.ok, true);
    assert.equal(typeof enrolled.callbackToken, "string");
    assert.equal(enrolled.mcpUrl, "https://localmcp.example/mcp");
    assert.equal(enrolled.callbackToken === masterSecret, false);

    // Duplicate redemption is rejected
    assert.equal(await adapter.authenticatesEnrollment(enrollPayload), false);

    // Repeating createReferenceEnrollment with same requestId recovers without leaking credentials
    const repeated = await adapter.createReferenceEnrollment({
      requestId: "self-enroll-1",
      name: "Self Bot",
      transports: [{ type: "signal_poll" }],
    });
    assert.equal(repeated.ok, true);
    assert.equal(repeated.recovered, true);
    assert.equal(repeated.guide, undefined);

    // Expired token is rejected
    const expiring = await adapter.createReferenceEnrollment({
      requestId: "self-enroll-expire",
      name: "Expiring Bot",
      transports: [{ type: "signal_poll" }],
    });
    const expiringPayload = JSON.parse(expiring.guide.split("\n").find((line) => line.startsWith("{")));
    time += 15 * 60 * 1000 + 1;
    assert.equal(await adapter.authenticatesEnrollment(expiringPayload), false);
  } finally { adapter.close(); db.close(); }
});

test("webhook wake retries enforce exponential backoff and maxWakeAttempts without harming pure signal_poll", async () => {
  const db = new DatabaseSync(":memory:");
  const store = { db, verify() {}, seal: (value) => `sealed:${Buffer.from(value).toString("base64")}`, unseal: (value) => Buffer.from(value.slice(7), "base64").toString() };
  let time = 1_000_000;
  let webhookCalls = 0;
  const events = [];
  const authority = createExternalBotAuthority(store, {
    now: () => time,
    maxWakeAttempts: 3,
    wakeRetryBaseMs: 100,
    wakeRetryMaxMs: 500,
    unclaimedTtlMs: 5_000,
    claimTimeoutMs: 2_000,
    executionTtlMs: 4_500,
  });
  const unsub = authority.onInboxEvent((ev) => events.push(ev));
  const adapter = createPrivateExternalBotAdapter({
    authority,
    config: { state: { publicMcpUrl: "https://localmcp.example/mcp" } },
    getOwnerId: () => "owner",
    getDeviceId: () => "device",
    projectMessage: async () => {},
    post: async () => { webhookCalls += 1; return { ok: false, status: 502, error: "Bad Gateway" }; },
  });
  try {
    // 1) Webhook-only bot hits maxWakeAttempts = 3 with exponential backoff (100ms, 200ms)
    authority.createIdentity({ botId: "wh-bot", name: "WH", ownerId: "owner", homeDeviceId: "device", type: "external_bot" });
    const whIssued = authority.issueEnrollment("wh-bot", { actor: "owner" });
    await adapter.enroll({ botId: "wh-bot", enrollToken: whIssued.token });
    authority.ensureDirectMember("wh-bot");
    authority.setWakeSettings("wh-bot", [{ type: "webhook", url: "https://bot.example/wake", bearer: "tok" }]);

    const first = await adapter.wakeInbox({ botId: "wh-bot", roomId: "direct_wh-bot", memberId: "direct", deliveryId: "wh_1", content: "hi webhook" });
    assert.equal(first.status, "queued");
    assert.equal(webhookCalls, 1);
    assert.equal(authority.inboxStatus("wh-bot", "wh_1").wakeAttempts, 1);

    // Before 100ms backoff -> not due yet
    time += 80;
    await adapter.recoverInboxWakes();
    assert.equal(webhookCalls, 1);

    // Past 100ms -> attempt 2 fails -> wakeAttempts = 2, next backoff = 200ms
    time += 30;
    await adapter.recoverInboxWakes();
    assert.equal(webhookCalls, 2);
    assert.equal(authority.inboxStatus("wh-bot", "wh_1").status, "queued");
    assert.equal(authority.inboxStatus("wh-bot", "wh_1").wakeAttempts, 2);

    // 150ms < 200ms -> still backed off
    time += 150;
    await adapter.recoverInboxWakes();
    assert.equal(webhookCalls, 2);

    // Past 200ms -> attempt 3 fails -> converges to terminal failed / wake_exhausted
    time += 60;
    await adapter.recoverInboxWakes();
    assert.equal(webhookCalls, 3);
    const exhausted = authority.inboxStatus("wh-bot", "wh_1");
    assert.equal(exhausted.status, "failed");
    assert.equal(exhausted.failureReason, "wake_exhausted");
    assert.equal(exhausted.wakeAttempts, 3);
    assert.ok(events.some((ev) => ev.botId === "wh-bot" && ev.deliveryId === "wh_1" && ev.status === "failed" && ev.reason === "wake_exhausted"));

    // No further retries after exhaustion
    time += 1000;
    await adapter.recoverInboxWakes();
    assert.equal(webhookCalls, 3);

    // 2) Pure signal_poll bot is NOT killed by maxWakeAttempts; converges via unclaimedTtlMs
    authority.createIdentity({ botId: "poll-bot", name: "Poll", ownerId: "owner", homeDeviceId: "device", type: "external_bot" });
    const pollIssued = authority.issueEnrollment("poll-bot", { actor: "owner" });
    await adapter.enroll({ botId: "poll-bot", enrollToken: pollIssued.token });
    authority.ensureDirectMember("poll-bot");
    authority.setWakeSettings("poll-bot", [{ type: "signal_poll" }]);

    const pollWake = await adapter.wakeInbox({ botId: "poll-bot", roomId: "direct_poll-bot", memberId: "direct", deliveryId: "poll_1", content: "hi poll" });
    assert.equal(pollWake.ok, true);
    assert.equal(pollWake.transport, "signal_poll");

    // Several recovery sweeps well before unclaimedTtlMs (5000ms) leave it alive
    for (let i = 0; i < 4; i += 1) {
      time += 800;
      await adapter.recoverInboxWakes();
      assert.equal(authority.inboxStatus("poll-bot", "poll_1").status, "waking");
    }

    // Passing unclaimedTtlMs converges to timed_out / queue_timeout
    time += 2_000;
    const pollSnap = authority.inboxStatus("poll-bot", "poll_1");
    assert.equal(pollSnap.status, "timed_out");
    assert.equal(pollSnap.failureReason, "queue_timeout");
    assert.ok(events.some((ev) => ev.botId === "poll-bot" && ev.deliveryId === "poll_1" && ev.status === "timed_out" && ev.reason === "queue_timeout"));
  } finally {
    unsub();
    adapter.close();
    db.close();
  }
});

test("claimed and running deliveries respect lease timeout, heartbeat renewal, hard execution TTL, and reject late replies cleanly", async () => {
  const db = new DatabaseSync(":memory:");
  const store = { db, verify() {}, seal: (value) => `sealed:${Buffer.from(value).toString("base64")}`, unseal: (value) => Buffer.from(value.slice(7), "base64").toString() };
  let time = 2_000_000;
  const events = [];
  const authority = createExternalBotAuthority(store, {
    now: () => time,
    claimTimeoutMs: 2_000,
    executionTtlMs: 5_000,
    unclaimedTtlMs: 10_000,
  });
  const unsub = authority.onInboxEvent((ev) => events.push(ev));
  const adapter = createPrivateExternalBotAdapter({
    authority,
    config: { state: { publicMcpUrl: "https://localmcp.example/mcp" } },
    getOwnerId: () => "owner",
    getDeviceId: () => "device",
    projectMessage: async () => {},
  });
  try {
    authority.createIdentity({ botId: "lease-bot", name: "Lease", ownerId: "owner", homeDeviceId: "device", type: "external_bot" });
    const issued = authority.issueEnrollment("lease-bot", { actor: "owner" });
    const enrolled = await adapter.enroll({ botId: "lease-bot", enrollToken: issued.token });
    const botCtx = authority.resolveBotToken(enrolled.callbackToken);
    authority.ensureDirectMember("lease-bot");
    authority.setWakeSettings("lease-bot", [{ type: "signal_poll" }]);

    // Case A: claimed -> heartbeat renews lease -> silent past claimTimeoutMs -> timed_out (claim_timeout)
    await adapter.wakeInbox({ botId: "lease-bot", roomId: "direct_lease-bot", memberId: "direct", deliveryId: "d_lease", content: "long search" });
    const claimed = authority.claimInboxHash("lease-bot", botCtx.credentialHash, "d_lease");
    assert.equal(claimed?.deliveryId, "d_lease");

    time += 1_500;
    const hb1 = authority.heartbeatBot("lease-bot", botCtx.credentialHash, "d_lease");
    assert.equal(hb1.ok, true);
    assert.equal(authority.inboxStatus("lease-bot", "d_lease").status, "running");

    // 1500ms after heartbeat (< 2000ms claimTimeoutMs): still running
    time += 1_500;
    assert.equal(authority.inboxStatus("lease-bot", "d_lease").status, "running");

    // 600ms more (2100ms since last heartbeat >= 2000ms): listDirectInbox converges to timed_out
    time += 600;
    const listed = adapter.listDirectInbox("lease-bot");
    const row = listed.find((m) => m.deliveryId === "d_lease");
    assert.equal(row?.status, "timed_out");
    assert.equal(row?.failureReason, "claim_timeout");
    assert.ok(events.some((ev) => ev.deliveryId === "d_lease" && ev.status === "timed_out" && ev.reason === "claim_timeout"));

    // Late unauthorized reply still fails closed with auth error
    assert.throws(() => authority.prepareInboxReply("lease-bot", "0".repeat(64), "d_lease", "forged", "done"), /not authorized/);
    // Late authorized reply gets explicit INBOX_DELIVERY_TIMED_OUT and keeps state timed_out
    assert.throws(
      () => authority.prepareInboxReply("lease-bot", botCtx.credentialHash, "d_lease", "late answer", "done"),
      (err) => err?.code === "INBOX_DELIVERY_TIMED_OUT"
    );
    assert.equal(authority.inboxStatus("lease-bot", "d_lease").status, "timed_out");
    assert.equal(authority.inboxStatus("lease-bot", "d_lease").reply, undefined);
    // Late heartbeat returns graceful expired result without throwing
    const lateHb = authority.heartbeatBot("lease-bot", botCtx.credentialHash, "d_lease");
    assert.equal(lateHb.ok, false);
    assert.equal(lateHb.code, "INBOX_DELIVERY_TIMED_OUT");
    assert.equal(lateHb.status, "timed_out");

    // Case B: continuous heartbeats still hit hard executionTtlMs (5000ms)
    await adapter.wakeInbox({ botId: "lease-bot", roomId: "direct_lease-bot", memberId: "direct", deliveryId: "d_hard_ttl", content: "infinite loop" });
    authority.claimInboxHash("lease-bot", botCtx.credentialHash, "d_hard_ttl");
    for (let step = 0; step < 4; step += 1) {
      time += 1_200;
      const hb = authority.heartbeatBot("lease-bot", botCtx.credentialHash, "d_hard_ttl");
      assert.equal(hb.ok, true);
    }
    time += 300; // total 5100ms >= 5000ms executionTtlMs
    const hardSnap = authority.inboxStatus("lease-bot", "d_hard_ttl");
    assert.equal(hardSnap.status, "timed_out");
    assert.equal(hardSnap.failureReason, "execution_timeout");
  } finally {
    unsub();
    adapter.close();
    db.close();
  }
});

test("listIdentitiesWithInbox and adapter.listBotsWithInbox run verify once and return latest inbox state and public transports per bot", async () => {
  const db = new DatabaseSync(":memory:");
  let verifyCalls = 0;
  let nowMs = 1000;
  const store = {
    db,
    verify() { verifyCalls += 1; },
    seal: (value) => `sealed:${Buffer.from(value).toString("base64")}`,
    unseal: (value) => Buffer.from(value.slice(7), "base64").toString(),
  };
  const authority = createExternalBotAuthority(store, { now: () => nowMs });
  const adapter = createPrivateExternalBotAdapter({
    authority,
    config: { state: { publicMcpUrl: "https://localmcp.example/mcp" } },
    getOwnerId: () => "owner",
    getDeviceId: () => "device",
    projectMessage: async (input) => input,
  });
  try {
    authority.createIdentity({ botId: "ext-a", name: "Alpha", ownerId: "owner", homeDeviceId: "device", type: "external_bot" });
    authority.createIdentity({ botId: "ext-b", name: "Beta", ownerId: "owner", homeDeviceId: "device", type: "external_bot" });
    const issuedA = authority.issueEnrollment("ext-a", { actor: "owner" });
    const enrolledA = await adapter.enroll({ botId: "ext-a", enrollToken: issuedA.token });
    const issuedB = authority.issueEnrollment("ext-b", { actor: "owner" });
    await adapter.enroll({ botId: "ext-b", enrollToken: issuedB.token });
    authority.setMember({ botId: "ext-a", roomId: "room-1", memberId: "m-a", enabled: true });
    authority.setMember({ botId: "ext-b", roomId: "room-1", memberId: "m-b", enabled: true });
    authority.setWakeSettings("ext-a", [{ type: "signal_poll" }]);
    authority.queueInbox({ botId: "ext-a", roomId: "room-1", memberId: "m-a", deliveryId: "d-old", content: "old" });
    nowMs = 2000;
    authority.queueInbox({ botId: "ext-a", roomId: "room-1", memberId: "m-a", deliveryId: "d-new", content: "new" });
    authority.claimInbox("ext-a", enrolledA.callbackToken, "d-new");
    nowMs = 3000;
    authority.queueInbox({ botId: "ext-b", roomId: "room-1", memberId: "m-b", deliveryId: "d-b1", content: "hello" });

    verifyCalls = 0;
    const snap = await adapter.listBotsWithInbox();
    assert.equal(verifyCalls, 1, "listBotsWithInbox should run verify once in a single query");
    assert.equal(snap.identities.length, 2);
    assert.equal(snap.inboxStates.get("ext-a")?.state, "claimed");
    assert.equal(snap.inboxStates.get("ext-a")?.updatedAt, 2000);
    assert.equal(snap.inboxStates.get("ext-b")?.state, "queued");
    assert.equal(snap.inboxStates.get("ext-b")?.updatedAt, 3000);
    assert.deepEqual(snap.contactTransportsByBot.get("ext-a"), [{ type: "signal_poll", address: "/api/external-bots/signal" }]);
    assert.equal(snap.contactTransportsByBot.has("ext-b"), false);

    const legacyInbox = authority.latestInboxStates();
    assert.equal(legacyInbox.get("ext-a")?.state, "claimed");
    assert.equal(legacyInbox.get("ext-b")?.state, "queued");
  } finally {
    adapter.close();
    db.close();
  }
});
