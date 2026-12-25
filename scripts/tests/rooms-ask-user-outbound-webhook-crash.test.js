import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createRoomService } from "../../src/rooms/service.js";
import { openUiDb } from "../../src/ui/ui-db.js";

test("createPendingQuestion delivers on_ask_user outbound webhooks via deliverOutboundWebhook without ReferenceError crash", async (t) => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "lmcp-room-ask-webhook-"));
  const prevRuntimeDir = process.env.LOCALMCP_RUNTIME_DIR;
  process.env.LOCALMCP_RUNTIME_DIR = path.join(tmp, "runtime");

  const uiDb = openUiDb(path.join(tmp, "ui.sqlite"));
  const delivered = [];
  const emittedEvents = [];

  const service = createRoomService({
    uiDb,
    config: { state: { deviceId: "home", serverName: "Home", allowAgents: true } },
    enableScheduleTimer: false,
    onEvent: (evt) => emittedEvents.push(evt),
    fetchFn: async (url, init = {}) => {
      const targetUrl = String(url);
      if (targetUrl.includes("failing-hook")) {
        throw new Error("simulated network failure");
      }
      delivered.push({
        url: targetUrl,
        method: init.method,
        body: init.body ? JSON.parse(String(init.body)) : null,
      });
      return new Response("ok", { status: 200 });
    },
  });

  t.after(() => {
    service.close();
    uiDb.close();
    if (prevRuntimeDir === undefined) delete process.env.LOCALMCP_RUNTIME_DIR;
    else process.env.LOCALMCP_RUNTIME_DIR = prevRuntimeDir;
    rmSync(tmp, { recursive: true, force: true });
  });

  const created = service.createRoom({
    title: "Ask User Webhook Room",
    members: [{ engine: "codex", alias: "dev" }],
  });
  const roomId = created.room.id;

  // 1. Failing outbound webhook (must not abort subsequent webhooks or crash createPendingQuestion)
  const failTrg = service.createTrigger(roomId, {
    triggerType: "webhook",
    name: "Failing Hook",
    enabled: true,
    config: { direction: "outbound", url: "https://failing-hook.example.invalid/notify", events: ["on_ask_user"] },
  });
  // 2. Matching outbound webhook (direction: outbound)
  const okTrg = service.createTrigger(roomId, {
    triggerType: "webhook",
    name: "Ask User Outbound",
    enabled: true,
    config: { direction: "outbound", url: "https://ok-outbound.example.invalid/notify", events: ["on_ask_user"] },
  });
  // 3. Matching bidirectional webhook (direction: both, wildcard event)
  const bothTrg = service.createTrigger(roomId, {
    triggerType: "webhook",
    name: "Bidirectional Wildcard",
    enabled: true,
    config: { direction: "both", url: "https://both-hook.example.invalid/notify", events: ["*"] },
  });
  // 4. Non-matching webhooks (inbound-only, directionless legacy inbound, or unrelated event) must NOT fire
  service.createTrigger(roomId, {
    triggerType: "webhook",
    name: "Inbound Only",
    enabled: true,
    config: { direction: "inbound", url: "https://inbound.example.invalid/notify", events: ["on_ask_user"] },
  });
  service.createTrigger(roomId, {
    triggerType: "webhook",
    name: "Directionless Legacy Trigger",
    enabled: true,
    config: { url: "https://directionless.example.invalid/notify", events: ["on_ask_user"] },
  });
  service.createTrigger(roomId, {
    triggerType: "webhook",
    name: "Other Event Only",
    enabled: true,
    config: { direction: "outbound", url: "https://other-event.example.invalid/notify", events: ["on_task_complete"] },
  });

  const res = await service.createPendingQuestion({
    roomId,
    title: "Approve production deployment?",
    contextSummary: "All staging tests passed.",
    options: ["Approve", "Reject"],
    callerAgent: "dev",
    sessionKey: "codex:sess-42",
  });

  assert.equal(res.ok, true);
  assert.ok(res.questionId);
  assert.ok(
    emittedEvents.some((e) => e.type === "question_created" && e.question?.id === res.questionId),
    "question_created event must be emitted"
  );

  // Wait briefly for async fireOutboundWebhooks loop to complete
  const deadline = Date.now() + 2000;
  while (delivered.length < 2 && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 20));
  }

  assert.equal(delivered.length, 2, `Expected 2 matching webhooks delivered, got ${delivered.length}`);
  const urls = delivered.map((d) => d.url).sort();
  assert.deepEqual(urls, [
    "https://both-hook.example.invalid/notify",
    "https://ok-outbound.example.invalid/notify",
  ]);
  for (const item of delivered) {
    assert.equal(item.method, "POST");
    assert.equal(item.body?.event, "on_ask_user");
    assert.equal(item.body?.roomId, roomId);
    assert.equal(item.body?.questionId, res.questionId);
    assert.equal(item.body?.title, "Approve production deployment?");
    assert.deepEqual(item.body?.options, ["Approve", "Reject"]);
    assert.equal(item.body?.callerAgent, "dev");
  }

  // Trigger telemetry is recorded accurately for both failing and succeeding triggers
  const triggersAfter = service.listTriggers(roomId);
  const byId = new Map(triggersAfter.map((x) => [x.id, x]));
  assert.equal(byId.get(failTrg.id)?.lastStatus, "error");
  assert.equal(byId.get(okTrg.id)?.lastStatus, "fired");
  assert.equal(byId.get(bothTrg.id)?.lastStatus, "fired");
});
