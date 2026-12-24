import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createExternalBotAuthority } from "../../src/bots/external-authority.js";
import { openUiDb } from "../../src/ui/ui-db.js";
import { isSecureBotTransport } from "../../src/bots/auth.js";

test("bot credentials require an encrypted or loopback transport", () => {
  assert.equal(isSecureBotTransport({ socket: { remoteAddress: "198.51.100.9" } }), false);
  assert.equal(isSecureBotTransport({ socket: { remoteAddress: "198.51.100.9", encrypted: true } }), true);
  assert.equal(isSecureBotTransport({ socket: { remoteAddress: "::ffff:127.0.0.1" } }), true);
});

test("inbox claims protect content, serialize delivery and reject revoked membership", () => {
  const db = new DatabaseSync(":memory:");
  const store = { db, verify() {}, seal: (value) => `sealed:${Buffer.from(value).toString("base64")}`, unseal: (value) => Buffer.from(value.slice(7), "base64").toString() };
  try {
    const authority = createExternalBotAuthority(store);
    const credential = "a".repeat(43);
    authority.createIdentity({ botId: "bot", name: "Bot", ownerId: "owner", homeDeviceId: "device", type: "external_bot" });
    db.prepare("INSERT INTO ext_bot_binding (bot_id,state,callback_hash,updated_at) VALUES (?,?,?,?)").run("bot", "active", createHash("sha256").update(credential).digest("hex"), Date.now());
    authority.setMember({ roomId: "room", botId: "bot", memberId: "member", enabled: true });
    assert.throws(() => authority.validateWakeSettings([{ type: "webhook", url: "https://bot.example/wake", bearer: "secret\nheader" }]), /credential/);
    assert.throws(() => authority.validateWakeSettings([{ type: "webhook", url: "http://127.0.0.1/wake", bearer: "secret" }]), /public HTTPS/);
    const { signal } = authority.setWakeSettings("bot", [{ type: "webhook", url: "https://bot.example/wake", bearer: "private-bearer" }, { type: "signal_poll" }]);
    assert.equal(authority.countSignal(signal), 0);
    assert.equal(authority.countSignal("x".repeat(43)), null);
    const settingsRow = db.prepare("SELECT * FROM ext_bot_wake_settings").get();
    assert.equal(JSON.stringify(settingsRow).includes("private-bearer"), false);
    assert.equal(JSON.stringify(settingsRow).includes(signal), false);
    const message = { botId: "bot", deliveryId: "delivery", roomId: "room", memberId: "member", content: "private task" };
    assert.equal(authority.queueInbox(message).inserted, true);
    assert.equal(authority.queueInbox(message).inserted, false);
    assert.throws(() => authority.queueInbox({ ...message, content: "other" }), /conflict/);
    assert.equal(db.prepare("SELECT content_sealed FROM ext_bot_inbox").get().content_sealed.includes(message.content), false);
    assert.equal(authority.pendingInboxCount("bot"), 1);
    assert.equal(authority.countSignal(signal), 1);
    const attempt = authority.beginInboxWake("bot", "delivery", "webhook");
    assert.equal(authority.finishInboxWake("bot", "delivery", attempt, true), true);
    assert.throws(() => authority.claimInbox("bot", "wrong", "delivery"), /authorized/);
    assert.deepEqual(authority.claimInbox("bot", credential, "delivery"), { deliveryId: "delivery", roomId: "room", content: "private task" });
    assert.equal(authority.claimInbox("bot", credential, "delivery"), null);
    assert.equal(authority.advanceInbox("bot", credential, "delivery", "claimed", "running"), true);
    assert.equal(authority.advanceInbox("bot", credential, "delivery", "running", "done"), true);
    assert.equal(authority.pendingInboxCount("bot"), 0);
    authority.queueInbox({ ...message, deliveryId: "second" });
    authority.setMember({ roomId: "room", botId: "bot", memberId: "member", enabled: false });
    assert.throws(() => authority.claimInbox("bot", credential, "second"), /authorized/);
  } finally { db.close(); }
});

test("private authority checks every operation and rolls back if verification fails before commit", () => {
  const db = new DatabaseSync(":memory:");
  let calls = 0;
  let failAt = 0;
  const store = { db, verify() { calls += 1; if (calls === failAt) throw new Error("authority unavailable"); }, seal: (value) => value, unseal: (value) => value };
  try {
    const authority = createExternalBotAuthority(store);
    db.prepare("INSERT INTO ext_bot_identity (bot_id,profile_json) VALUES (?,?)").run("bot", "{}");
    db.prepare("INSERT INTO ext_bot_binding (bot_id,state,callback_hash,updated_at) VALUES (?,?,?,?)").run("bot", "active", "a".repeat(64), Date.now());
    authority.setMember({ roomId: "room", botId: "bot", memberId: "member", enabled: true });
    assert.equal(authority.member("room", "bot").member_id, "member");
    failAt = calls + 3;
    assert.throws(() => authority.setMember({ roomId: "room", botId: "bot", memberId: "changed", enabled: true }), /authority unavailable/);
    failAt = 0;
    assert.equal(authority.member("room", "bot").member_id, "member");
    failAt = calls + 1;
    assert.throws(() => authority.pendingEvents(), /authority unavailable/);
  } finally { db.close(); }
});

test("private event receipts bind membership and delivery and preserve an outbox", async () => {
  const db = new DatabaseSync(":memory:");
  let time = 120000;
  const store = { db, verify() {}, seal: (value) => value, unseal: (value) => value };
  try {
    const authority = createExternalBotAuthority(store, { now: () => time });
    db.prepare("INSERT INTO ext_bot_identity (bot_id,profile_json) VALUES (?,?)").run("bot", "{}");
    const credential = "a".repeat(43);
    db.prepare("INSERT INTO ext_bot_binding (bot_id,state,callback_hash,updated_at) VALUES (?,?,?,?)").run("bot", "active", createHash("sha256").update(credential).digest("hex"), time);
    const result = { botId: "bot", credential, eventId: "one", roomId: "room", deliveryId: "delivery", kind: "result", content: "done" };
    assert.throws(() => authority.recordEvent(result), /not authorized/);
    authority.setMember({ roomId: "room", botId: "bot", memberId: "member", enabled: true });
    const delivery = { botId: "bot", roomId: "room", deliveryId: "delivery", memberId: "member", contentHash: "a".repeat(64) };
    assert.equal(authority.reserveDelivery(delivery).inserted, true);
    assert.equal(authority.reserveDelivery(delivery).inserted, false);
    assert.throws(() => authority.reserveDelivery({ ...delivery, contentHash: "b".repeat(64) }), /conflict/);
    assert.equal(authority.transitionDelivery("bot", "delivery", "queued", "sending"), true);
    assert.equal(authority.reserveDelivery(delivery).state, "uncertain");
    assert.equal(authority.getDelivery("bot", "delivery").state, "uncertain");
    assert.throws(() => authority.recordEvent({ ...result, roomId: "other" }), /not authorized/);
    assert.equal(authority.recordEvent(result).deduplicated, false);
    assert.equal(authority.transitionDelivery("bot", "delivery", "sending", "accepted"), false, "a prompt terminal result cannot be overwritten");
    assert.equal(authority.recordEvent(result).deduplicated, true);
    assert.throws(() => authority.recordEvent({ ...result, content: "changed" }), /conflict/);
    assert.throws(() => authority.recordEvent({ ...result, eventId: "two" }), /already complete/);
    assert.equal(authority.pendingEvents().length, 1);
    time += 1;
    await assert.rejects(authority.projectEvent("bot", "one", async (input) => ({ ...input, content: "forged" })), /projection conflict/);
    assert.equal(authority.pendingEvents().length, 1);
    let projected;
    await assert.rejects(authority.projectEvent("bot", "one", async (input) => { projected = input; throw new Error("interrupted after public write"); }), /interrupted/);
    assert.equal(authority.pendingEvents().length, 1);
    assert.equal((await authority.projectEvent("bot", "one", async (input) => { assert.equal(input.clientMsgId, projected.clientMsgId); return projected; })).projected, true);
    assert.equal(authority.pendingEvents().length, 0);
    assert.equal((await authority.projectEvent("bot", "one", async (input) => input)).deduplicated, true);
    assert.equal(authority.eventsForReconcile().length, 1);
    const rotated = "y".repeat(43);
    db.prepare("UPDATE ext_bot_binding SET callback_hash=? WHERE bot_id=?").run(createHash("sha256").update(rotated).digest("hex"), "bot");
    assert.throws(() => authority.recordEvent({ ...result, credential: rotated, eventId: "rotated" }), /delivery is not authorized/);
    db.prepare("UPDATE ext_bot_binding SET callback_hash=? WHERE bot_id=?").run(createHash("sha256").update(credential).digest("hex"), "bot");
    authority.setEnabled("bot", false);
    authority.setEnabled("bot", true);
    assert.throws(() => authority.recordEvent(result), /delivery is not authorized/);
    authority.setMember({ roomId: "room", botId: "bot", memberId: "member", enabled: false });
    authority.setMember({ roomId: "room", botId: "bot", memberId: "member", enabled: true });
    assert.throws(() => authority.recordEvent(result), /delivery is not authorized/);
    authority.setMember({ roomId: "room", botId: "bot", memberId: "new-member", enabled: true });
    assert.throws(() => authority.recordEvent(result), /delivery is not authorized/);
    authority.revoke("bot");
    assert.throws(() => authority.recordEvent(result), /not authorized/);
  } finally { db.close(); }
});

test("private binding records only sealed values and consumes enrollment once", () => {
  const db = new DatabaseSync(":memory:");
  const store = { db, verify() {}, seal: (value) => `sealed:${Buffer.from(value).toString("base64")}`, unseal: (value) => Buffer.from(value.slice(7), "base64").toString() };
  try {
    const authority = createExternalBotAuthority(store);
    authority.createIdentity({ botId: "bot", name: "Bot", ownerId: "owner", homeDeviceId: "device" });
    assert.throws(() => authority.issueEnrollment("bot"), /actor/);
    const issued = authority.issueEnrollment("bot", { actor: "owner" });
    assert.equal(authority.canEnroll("bot", issued.token), true);
    const body = { botId: "bot", token: issued.token, agentId: "11111111-1111-4111-8111-111111111111", webhookUrl: "https://bot.example/secret-url", signingSecret: "canary-secret-".repeat(4) };
    const bound = authority.bindEnrollment(body);
    assert.equal(authority.canEnroll("bot", issued.token), false);
    const row = db.prepare("SELECT * FROM ext_bot_binding WHERE bot_id=?").get("bot");
    assert.equal(row.state, "pending_challenge");
    assert.doesNotMatch(JSON.stringify(row), /canary-secret-|secret-url/);
    assert.notEqual(row.callback_hash, bound.callbackToken);
    assert.equal(authority.privateBinding("bot").webhookUrl, body.webhookUrl);
    assert.equal(authority.privateBinding("bot").signingSecret, body.signingSecret);
    assert.equal(authority.authenticate("bot", bound.callbackToken), false);
    assert.throws(() => authority.bindEnrollment(body), /invalid or expired/);
    db.prepare("INSERT INTO ext_bot_grants (client_id,enabled,updated_at) VALUES (?,?,?)").run("client", 1, Date.now());
    db.prepare("INSERT INTO ext_bot_requests (principal,request_id,bot_id,name,created_at) VALUES (?,?,?,?,?)").run("oauth:client", "request", "bot", "Bot", Date.now());
    assert.throws(() => authority.issueEnrollment("bot", { actor: "agent", agentClientId: "client", agentRequestId: "request" }), /cannot be reset/);
    const challenge = authority.startChallenge("bot");
    assert.equal(authority.startChallenge("bot"), null, "a second process must not start the same challenge lease");
    assert.equal(authority.completeChallenge("bot", challenge.challenge, "wrong"), false);
    assert.equal(authority.completeChallenge("bot", challenge.challenge, challenge.deliveryId), true);
    assert.equal(authority.authenticate("bot", bound.callbackToken), true);
    authority.setEnabled("bot", false);
    assert.equal(authority.publicStatus("bot").status, "disabled");
    assert.equal(authority.authenticate("bot", bound.callbackToken), false);
    authority.setEnabled("bot", true);
    assert.equal(authority.publicStatus("bot").status, "active");
    assert.equal(authority.authenticate("bot", bound.callbackToken), true);
    assert.equal(authority.completeChallenge("bot", challenge.challenge, challenge.deliveryId), false);
    assert.throws(() => authority.issueEnrollment("bot", { actor: "agent", agentClientId: "client", agentRequestId: "request" }), /cannot be reset/);
    assert.equal(authority.revoke("bot"), true);
    assert.equal(authority.authenticate("bot", bound.callbackToken), false);
    assert.equal(db.prepare("SELECT secret_sealed FROM ext_bot_binding WHERE bot_id=?").get("bot").secret_sealed, "");
  } finally { db.close(); }
});

test("private request reservations deduplicate and grant revocation invalidates pending tokens", () => {
  const db = new DatabaseSync(":memory:");
  const store = { db, verify() {}, seal: (value) => `sealed:${Buffer.from(value).toString("base64")}`, unseal: (value) => Buffer.from(value.slice(7), "base64").toString() };
  try {
    const authority = createExternalBotAuthority(store);
    assert.throws(() => authority.reserveRequest({ actor: "agent", requestId: "request", name: "Bot", agentClientId: "client" }), /authorization/);
    authority.setAgentGrant("client", true);
    const first = authority.reserveRequest({ actor: "agent", requestId: "request", name: "Bot", agentClientId: "client" });
    assert.equal(authority.reserveRequest({ actor: "agent", requestId: "request", name: "Bot", agentClientId: "client" }).botId, first.botId);
    assert.throws(() => authority.reserveRequest({ actor: "agent", requestId: "request", name: "Other", agentClientId: "client" }), /conflict/);
    authority.createIdentity({ botId: first.botId, name: "Bot", ownerId: "owner", homeDeviceId: "device" });
    const issued = authority.issueEnrollment(first.botId, { actor: "agent", agentClientId: "client", agentRequestId: "request" });
    authority.setAgentGrant("client", false);
    assert.throws(() => authority.bindEnrollment({ botId: first.botId, token: issued.token, agentId: "11111111-1111-4111-8111-111111111111", webhookUrl: "https://bot.example/hook", signingSecret: "s".repeat(40) }), /invalid or expired/);
    assert.throws(() => authority.issueEnrollment(first.botId, { actor: "agent", agentClientId: "client", agentRequestId: "request" }), /cannot be reset/);
    authority.setAgentGrant("client", true);
    const second = authority.reserveRequest({ actor: "agent", requestId: "second", name: "Second", agentClientId: "client" });
    authority.createIdentity({ botId: second.botId, name: "Second", ownerId: "owner", homeDeviceId: "device" });
    const next = authority.issueEnrollment(second.botId, { actor: "agent", agentClientId: "client", agentRequestId: "second" });
    const bound = authority.bindEnrollment({ botId: second.botId, token: next.token, agentId: "22222222-2222-4222-8222-222222222222", webhookUrl: "https://bot.example/other", signingSecret: "s".repeat(40) });
    const challenge = authority.startChallenge(second.botId);
    authority.setAgentGrant("client", false);
    assert.equal(authority.completeChallenge(second.botId, challenge.challenge, challenge.deliveryId), false);
    assert.equal(authority.authenticate(second.botId, bound.callbackToken), false);
    authority.setAgentGrant("client", true);
    const third = authority.reserveRequest({ actor: "agent", requestId: "third", name: "Third", agentClientId: "client" });
    authority.createIdentity({ botId: third.botId, name: "Third", ownerId: "owner", homeDeviceId: "device" });
    authority.issueEnrollment(third.botId, { actor: "agent", agentClientId: "client", agentRequestId: "third" });
    const owner = authority.issueEnrollment(third.botId, { actor: "owner" });
    assert.throws(() => authority.issueEnrollment(third.botId, { actor: "agent", agentClientId: "client", agentRequestId: "third" }), /cannot be reset/);
    authority.setAgentGrant("client", false);
    assert.equal(authority.bindEnrollment({ botId: third.botId, token: owner.token, agentId: "33333333-3333-4333-8333-333333333333", webhookUrl: "https://bot.example/third", signingSecret: "s".repeat(40) }).callbackToken.length > 0, true);
  } finally { db.close(); }
});

test("projection recovers after public write without duplicating a message", async () => {
  const db = new DatabaseSync(":memory:");
  const publicDb = openUiDb(":memory:");
  const store = { db, verify() {}, seal: (value) => value, unseal: (value) => value };
  try {
    const authority = createExternalBotAuthority(store);
    const rooms = publicDb.rooms;
    const room = rooms.createRoom({ title: "Projection", mode: "open_mention" });
    const credential = "x".repeat(43);
    db.prepare("INSERT INTO ext_bot_identity (bot_id,profile_json) VALUES (?,?)").run("bot", "{}");
    db.prepare("INSERT INTO ext_bot_binding (bot_id,state,callback_hash,updated_at) VALUES (?,?,?,?)").run("bot", "active", createHash("sha256").update(credential).digest("hex"), Date.now());
    authority.setMember({ botId: "bot", roomId: room.id, memberId: "member", alias: "Bot", enabled: true });
    authority.recordEvent({ botId: "bot", credential, roomId: room.id, eventId: "event", kind: "message", content: "hello" });
    await assert.rejects(authority.projectEvent("bot", "event", async (input) => { rooms.appendMessage(input); throw new Error("crash after write"); }), /crash after write/);
    assert.equal(authority.pendingEvents().length, 1);
    assert.equal((await authority.projectEvent("bot", "event", async (input) => rooms.appendMessage(input))).projected, true);
    assert.equal(rooms.listMessages(room.id).filter((message) => message.content === "hello").length, 1);
    assert.equal(authority.pendingEvents().length, 0);
    rooms.clearRoomMessages(room.id);
    assert.equal((await authority.projectEvent("bot", "event", async (input) => rooms.appendMessage(input))).deduplicated, true);
    assert.equal(rooms.listMessages(room.id).filter((message) => message.content === "hello").length, 1);
  } finally { publicDb.close(); db.close(); }
});

test("private route cannot change its source content or destination", async () => {
  const db = new DatabaseSync(":memory:");
  const store = { db, verify() {}, seal: (value) => value, unseal: (value) => value };
  try {
    const authority = createExternalBotAuthority(store);
    const credential = "x".repeat(43);
    for (const [bot, hash] of [["alpha", createHash("sha256").update(credential).digest("hex")], ["beta", "b".repeat(64)]]) {
      db.prepare("INSERT INTO ext_bot_identity (bot_id,profile_json) VALUES (?,?)").run(bot, "{}");
      db.prepare("INSERT INTO ext_bot_binding (bot_id,state,callback_hash,updated_at) VALUES (?,?,?,?)").run(bot, "active", hash, Date.now());
      authority.setMember({ botId: bot, roomId: "room", memberId: `${bot}-member`, alias: bot, enabled: true });
    }
    authority.recordEvent({ botId: "alpha", credential, roomId: "room", eventId: "event", kind: "message", content: "@beta original" });
    await authority.projectEvent("alpha", "event", async (input) => input);
    const route = authority.pendingRoutes()[0];
    assert.ok(route);
    assert.equal(authority.claimRoute(route.delivery_id), true);
    const candidate = { botId: "beta", roomId: "room", memberId: "beta-member", deliveryId: route.delivery_id, chainId: route.chain_id, chainStep: route.chain_step, contentHash: "0".repeat(64) };
    assert.throws(() => authority.reserveDelivery(candidate), /payload does not match/);
    assert.throws(() => authority.reserveDelivery({ ...candidate, botId: "alpha", memberId: "alpha-member" }), /chain is not authorized/);
  } finally { db.close(); }
});

test("private bot and room chain budgets persist across restart and recover", async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "lmcp-private-chain-"));
  const file = path.join(directory, "authority.sqlite");
  let db = new DatabaseSync(file);
  let clock = 1_800_000;
  const open = () => createExternalBotAuthority({ db, verify() {}, seal: (value) => value, unseal: (value) => value }, { now: () => clock });
  let authority = open();
  const credential = "x".repeat(43);
  try {
    for (const bot of ["alpha", "beta", "gamma"]) {
      db.prepare("INSERT INTO ext_bot_identity (bot_id,profile_json) VALUES (?,?)").run(bot, "{}");
      db.prepare("INSERT INTO ext_bot_binding (bot_id,state,callback_hash,updated_at) VALUES (?,?,?,?)").run(bot, "active", createHash("sha256").update(credential).digest("hex"), clock);
      authority.setMember({ botId: bot, roomId: "room", memberId: `${bot}-member`, alias: bot, enabled: true });
    }
    authority.setRatePolicy({ botChainsPer10Minutes: 1, roomChainsPer10Minutes: 2 });
    const emit = (botId, eventId, content) => authority.recordEvent({ botId, credential, roomId: "room", eventId, kind: "message", content });
    emit("alpha", "one", "@beta hello");
    await authority.projectEvent("alpha", "one", async (input) => input);
    emit("alpha", "two", "@beta again");
    assert.ok(authority.eventStatus("alpha", "two").routingRateLimitedUntil > clock);
    emit("beta", "three", "@alpha hello");
    emit("gamma", "four", "@alpha hello");
    assert.ok(authority.eventStatus("gamma", "four").routingRateLimitedUntil > clock);
    db.close();
    db = new DatabaseSync(file);
    authority = open();
    assert.equal(authority.pendingRoutes().length, 1);
    emit("alpha", "five", "@beta again");
    assert.ok(authority.eventStatus("alpha", "five").routingRateLimitedUntil > clock);
    clock += 600000;
    emit("alpha", "six", "@beta resumed");
    assert.equal(authority.eventStatus("alpha", "six").routingRateLimitedUntil, 0);
  } finally { db.close(); rmSync(directory, { recursive: true, force: true }); }
});

test("private queued routes fail after a source or destination membership changes", async () => {
  const db = new DatabaseSync(":memory:");
  const store = { db, verify() {}, seal: (value) => value, unseal: (value) => value };
  try {
    const authority = createExternalBotAuthority(store);
    const credential = "x".repeat(43);
    for (const bot of ["alpha", "beta"]) {
      db.prepare("INSERT INTO ext_bot_identity (bot_id,profile_json) VALUES (?,?)").run(bot, "{}");
      db.prepare("INSERT INTO ext_bot_binding (bot_id,state,callback_hash,updated_at) VALUES (?,?,?,?)").run(bot, "active", createHash("sha256").update(credential).digest("hex"), Date.now());
      authority.setMember({ botId: bot, roomId: "room", memberId: `${bot}-member`, alias: bot, enabled: true });
    }
    authority.recordEvent({ botId: "alpha", credential, roomId: "room", eventId: "first", kind: "message", content: "@beta one" });
    await authority.projectEvent("alpha", "first", async (input) => input);
    const first = authority.pendingRoutes()[0];
    authority.setMember({ botId: "beta", roomId: "room", memberId: "beta-member", alias: "beta", enabled: false });
    authority.setMember({ botId: "beta", roomId: "room", memberId: "beta-member", alias: "beta", enabled: true });
    assert.equal(authority.claimRoute(first.delivery_id), false);
    assert.equal(authority.eventStatus("alpha", "first").routes[0].state, "failed");
    authority.recordEvent({ botId: "alpha", credential, roomId: "room", eventId: "second", kind: "message", content: "@beta two" });
    await authority.projectEvent("alpha", "second", async (input) => input);
    const second = authority.pendingRoutes()[0];
    assert.equal(authority.claimRoute(second.delivery_id), true);
    authority.setEnabled("alpha", false);
    assert.equal(authority.routeAuthorityState(second.delivery_id), false);
    assert.throws(() => authority.reserveDelivery({ botId: "beta", roomId: "room", memberId: "beta-member", deliveryId: second.delivery_id, chainId: second.chain_id, chainStep: second.chain_step, contentHash: "a".repeat(64) }), /chain is not authorized/);
  } finally { db.close(); }
});

test("expireStaleRunningDeliveries and cancelInboxDelivery safely recover stuck deliveries without touching done or other bots", async () => {
  const db = new DatabaseSync(":memory:");
  let clock = 5_000_000;
  const events = [];
  const store = { db, verify() {}, seal: (value) => `sealed:${Buffer.from(value).toString("base64")}`, unseal: (value) => Buffer.from(value.slice(7), "base64").toString() };
  const authority = createExternalBotAuthority(store, {
    now: () => clock,
    env: { LOCALMCP_BOT_CLAIM_TIMEOUT_MS: "5000", LOCALMCP_BOT_EXECUTION_TTL_MS: "12000" },
  });
  const unsub = authority.onInboxEvent((ev) => events.push(ev));
  try {
    assert.equal(authority.inboxPolicy.claimTimeoutMs, 5000);
    assert.equal(authority.inboxPolicy.executionTtlMs, 12000);

    const credA = "a".repeat(43);
    const credB = "b".repeat(43);
    const hashA = createHash("sha256").update(credA).digest("hex");
    const hashB = createHash("sha256").update(credB).digest("hex");
    authority.createIdentity({ botId: "bot-a", name: "Bot A", ownerId: "owner", homeDeviceId: "device", type: "external_bot" });
    authority.createIdentity({ botId: "bot-b", name: "Bot B", ownerId: "owner", homeDeviceId: "device", type: "external_bot" });
    db.prepare("INSERT INTO ext_bot_binding (bot_id,state,callback_hash,updated_at) VALUES (?,?,?,?)").run("bot-a", "active", hashA, clock);
    db.prepare("INSERT INTO ext_bot_binding (bot_id,state,callback_hash,updated_at) VALUES (?,?,?,?)").run("bot-b", "active", hashB, clock);
    authority.ensureDirectMember("bot-a");
    authority.ensureDirectMember("bot-b");

    // Seed bot-a: stale running, done, fresh running, queued; bot-b: stale running
    authority.queueInbox({ botId: "bot-a", roomId: "direct_bot-a", memberId: "direct", deliveryId: "a_stale", content: "stuck" });
    authority.claimInbox("bot-a", credA, "a_stale");
    authority.advanceInbox("bot-a", credA, "a_stale", "claimed", "running");

    authority.queueInbox({ botId: "bot-a", roomId: "direct_bot-a", memberId: "direct", deliveryId: "a_done", content: "done msg" });
    authority.claimInbox("bot-a", credA, "a_done");
    authority.advanceInbox("bot-a", credA, "a_done", "claimed", "running");
    authority.advanceInbox("bot-a", credA, "a_done", "running", "done");

    authority.queueInbox({ botId: "bot-b", roomId: "direct_bot-b", memberId: "direct", deliveryId: "b_stale", content: "other bot stuck" });
    authority.claimInbox("bot-b", credB, "b_stale");
    authority.advanceInbox("bot-b", credB, "b_stale", "claimed", "running");

    clock += 4_000;
    authority.queueInbox({ botId: "bot-a", roomId: "direct_bot-a", memberId: "direct", deliveryId: "a_fresh", content: "fresh running" });
    authority.claimInbox("bot-a", credA, "a_fresh");
    authority.advanceInbox("bot-a", credA, "a_fresh", "claimed", "running");

    authority.queueInbox({ botId: "bot-a", roomId: "direct_bot-a", memberId: "direct", deliveryId: "a_queued", content: "queued msg" });

    // Advance 2s: a_stale and b_stale are 6s old (>= 5s TTL); a_fresh is 2s old (< 5s TTL)
    clock += 2_000;
    const expired = authority.expireStaleRunningDeliveries({ botId: "bot-a" });
    assert.deepEqual(expired.map((item) => item.deliveryId), ["a_stale"]);
    assert.equal(expired[0].status, "timed_out");
    assert.equal(expired[0].reason, "claim_timeout");
    assert.equal(db.prepare("SELECT state,failure_reason FROM ext_bot_inbox WHERE bot_id='bot-a' AND delivery_id='a_stale'").get().failure_reason, "claim_timeout");
    assert.equal(db.prepare("SELECT state FROM ext_bot_inbox WHERE bot_id='bot-a' AND delivery_id='a_done'").get().state, "done");
    assert.equal(db.prepare("SELECT state FROM ext_bot_inbox WHERE bot_id='bot-a' AND delivery_id='a_fresh'").get().state, "running");
    assert.equal(db.prepare("SELECT state FROM ext_bot_inbox WHERE bot_id='bot-a' AND delivery_id='a_queued'").get().state, "queued");
    assert.equal(db.prepare("SELECT state FROM ext_bot_inbox WHERE bot_id='bot-b' AND delivery_id='b_stale'").get().state, "running");

    // checkInboxByHash lazily expires bot-b's stale running row while preserving 4-field authority summary
    const checkB = authority.checkInboxByHash("bot-b", hashB);
    assert.deepEqual(Object.keys(checkB).sort(), ["count", "cursor", "hasNew", "nextPollMs"]);
    assert.equal(db.prepare("SELECT state FROM ext_bot_inbox WHERE bot_id='bot-b' AND delivery_id='b_stale'").get().state, "timed_out");

    // Cancel cross-bot mismatch fails closed (notFound)
    assert.equal(authority.cancelInboxDelivery("bot-b", "a_fresh").notFound, true);
    assert.equal(db.prepare("SELECT state FROM ext_bot_inbox WHERE bot_id='bot-a' AND delivery_id='a_fresh'").get().state, "running");

    // Cancel specific running delivery -> cancelled + owner_cancelled; done stays untouched
    const cancelledFresh = authority.cancelInboxDelivery("bot-a", "a_fresh");
    assert.equal(cancelledFresh.ok, true);
    assert.equal(cancelledFresh.status, "cancelled");
    assert.equal(cancelledFresh.count, 1);
    assert.equal(db.prepare("SELECT state,failure_reason FROM ext_bot_inbox WHERE bot_id='bot-a' AND delivery_id='a_fresh'").get().failure_reason, "owner_cancelled");
    assert.ok(events.some((ev) => ev.botId === "bot-a" && ev.deliveryId === "a_fresh" && ev.status === "cancelled" && ev.reason === "owner_cancelled"));

    // Cancelling done row is an idempotent no-op that never overwrites done
    const doneNoop = authority.cancelInboxDelivery("bot-a", "a_done");
    assert.equal(doneNoop.ok, true);
    assert.equal(doneNoop.alreadyTerminal, true);
    assert.equal(doneNoop.status, "done");
    assert.equal(doneNoop.count, 0);
    assert.equal(db.prepare("SELECT state FROM ext_bot_inbox WHERE bot_id='bot-a' AND delivery_id='a_done'").get().state, "done");

    // Late reply and heartbeat on cancelled delivery fail cleanly without reopening running
    assert.throws(
      () => authority.prepareInboxReply("bot-a", hashA, "a_fresh", "late answer", "done"),
      (err) => err?.code === "INBOX_DELIVERY_CANCELLED"
    );
    const lateHb = authority.heartbeatBot("bot-a", hashA, "a_fresh");
    assert.equal(lateHb.ok, false);
    assert.equal(lateHb.status, "cancelled");
    assert.equal(lateHb.code, "INBOX_DELIVERY_CANCELLED");
    assert.equal(db.prepare("SELECT state FROM ext_bot_inbox WHERE bot_id='bot-a' AND delivery_id='a_fresh'").get().state, "cancelled");

    // Cancel 'stale' with empty options clears remaining queued delivery for bot-a only
    const cancelledStale = authority.cancelInboxDelivery("bot-a", "stale");
    assert.equal(cancelledStale.ok, true);
    assert.deepEqual(cancelledStale.cancelled, ["a_queued"]);
    assert.equal(db.prepare("SELECT state FROM ext_bot_inbox WHERE bot_id='bot-a' AND delivery_id='a_queued'").get().state, "cancelled");
    assert.equal(db.prepare("SELECT state FROM ext_bot_inbox WHERE bot_id='bot-a' AND delivery_id='a_done'").get().state, "done");
  } finally {
    unsub();
    db.close();
  }
});
