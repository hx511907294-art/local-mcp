import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createRuntimeConfig } from "../../src/core/config.js";
import { createAuditLogger } from "../../src/core/audit.js";
import { createAuthService } from "../../src/core/auth.js";
import {
  BOT_MEMORY_INDEX_CHAR_CAP,
  BOT_MEMORY_INDEX_LINE_CAP,
  buildAllProjectsOverviewIndex,
  buildProjectActivityIndex,
  normalizeProjectPathKey,
  renderBotContext,
  resolveBotMemoryScope,
  sliceGlobalPreferences,
} from "../../src/bots/cli-inject.js";
import {
  createBotMemoryConsolidator,
  createOwnEngineMemoryExecutor,
  detectMemorySecret,
  evaluateMemoryConsolidationGate,
  isCwdInsideProject,
  validateConsolidatedMemoryOutput,
} from "../../src/bots/memory-consolidator.js";
import { createBotsHttpHandler, renderBotContext as routerRenderBotContext } from "../../src/bots/router.js";
import { BOT_MEMORY_LIMIT, MEMORY_CONSOLIDATE_AUTOMATION_ID, createBotStore } from "../../src/bots/store.js";
import { createAgentTools } from "../../src/tools/agents.js";
import { createRoomService } from "../../src/rooms/service.js";
import { createUiRouter } from "../../src/ui/api.js";

function withTempDir(prefix, fn) {
  const tmp = mkdtempSync(path.join(os.tmpdir(), prefix));
  const cleanup = () => rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  return Promise.resolve()
    .then(() => fn(tmp))
    .finally(cleanup);
}

test("scope derivation, attribution consistency, and scoped packaging caps", async () => {
  await withTempDir("lmcp-bot-mem-pack-", async (tmp) => {
    const projectA = path.join(tmp, "proj-a");
    const nowMs = Date.UTC(2026, 11, 24, 12, 0, 0);
    let clock = nowMs;
    const store = createBotStore({ dataDir: path.join(tmp, "data"), deviceId: "dev-1", now: () => clock });
    try {
      assert.equal(routerRenderBotContext, renderBotContext);

      const globalPrefLines = [
        "# Global Memory",
        "## Preferences",
        ...Array.from({ length: 24 }, (_, i) => `- pref-${i + 1}`),
        "## Archive",
        "- old-section-must-not-leak-into-slice",
      ];
      store.compareAndSetGlobalMemory("", globalPrefLines.join("\n"));

      const projBot = store.create({
        botId: "proj-bot",
        name: "ProjBot",
        defaultEngine: "claude",
        defaultCwd: projectA,
      });
      const userBot = store.create({
        botId: "user-bot",
        name: "UserBot",
        defaultEngine: "codex",
        defaultCwd: "",
      });

      assert.equal(resolveBotMemoryScope(projBot).scope, "project");
      assert.equal(resolveBotMemoryScope(projBot).projectPath, projectA);
      assert.equal(resolveBotMemoryScope(userBot).scope, "user");

      const prefSlice = sliceGlobalPreferences(store.readGlobalMemory(), {
        pathHint: store.globalMemoryPath(),
      });
      assert.ok(prefSlice.includes("## Preferences"));
      assert.equal(prefSlice.includes("old-section-must-not-leak-into-slice"), false);
      assert.ok(prefSlice.includes("truncated, see"));

      const longProjectMem = Array.from({ length: 140 }, (_, i) => `- 2026-12-20 fact ${i + 1} ${"x".repeat(40)}`).join("\n");
      store.writeDocument(projBot.botId, "MEMORY.md", longProjectMem.slice(0, BOT_MEMORY_LIMIT));
      store.writeDocument(projBot.botId, "SOUL.md", "Project soul");
      store.writeDocument(projBot.botId, "AGENTS.md", "Project rules");
      store.writeMemoryTopic(projBot.botId, "architecture.md", "# Arch\n");

      const tasks = new Map();
      for (let i = 0; i < 12; i += 1) {
        clock = nowMs - i * 3600_000;
        const dId = `deliv-${i}`;
        const tId = `task-${i}`;
        store.beginDelivery(projBot.botId, { deliveryId: dId, contentHash: String(i).padStart(64, "0") });
        store.attachDeliveryTask(projBot.botId, dId, tId);
        store.completeDeliveryByTask(tId, "completed");
        tasks.set(tId, { taskId: tId, title: `Task summary ${i}` });
      }
      // Old delivery outside 3-day window must be excluded from activity index
      clock = nowMs - 5 * 86400_000;
      store.beginDelivery(projBot.botId, { deliveryId: "deliv-old", contentHash: "a".repeat(64) });
      store.attachDeliveryTask(projBot.botId, "deliv-old", "task-old");
      store.completeDeliveryByTask("task-old", "completed");
      tasks.set("task-old", { taskId: "task-old", title: "Ancient task" });
      clock = nowMs;

      const activity = buildProjectActivityIndex(store, projBot.botId, {
        getTask: (id) => tasks.get(id) || null,
        nowMs,
      });
      assert.equal(activity.length, 10);
      assert.ok(activity[0].endsWith("| Task summary 0"));
      assert.equal(activity.some((l) => l.includes("Ancient task")), false);

      const projCtx = renderBotContext(store, projBot.botId, {
        engine: "claude",
        getTask: (id) => tasks.get(id) || null,
        nowMs,
      });
      assert.ok(projCtx.includes(`[来自 LocalMCP 的记忆 | 作用域：项目级（${projectA}）| 文件：${path.join(store.botDir(projBot.botId), "MEMORY.md")} | 全局偏好：${store.globalMemoryPath()}]`));
      assert.ok(projCtx.includes("CLAUDE.md / AGENTS.md / Codex"));
      assert.ok(projCtx.includes("... (truncated, see"));
      assert.ok(projCtx.includes("Recent Project Activity (3d)"));
      assert.ok(projCtx.includes("[Bot Memory Topics]\n- memory/architecture.md"));
      assert.ok(projCtx.includes("```"));
      assert.ok(projCtx.length <= 13500);

      // Disabled toggle omits memory blocks and hygiene line while keeping SOUL/AGENTS/CONTEXT
      const disabledCtx = renderBotContext(store, projBot.botId, {
        engine: "claude",
        botMemoryEnabled: false,
        getTask: (id) => tasks.get(id) || null,
        nowMs,
      });
      assert.ok(disabledCtx.includes("[Bot CONTEXT]"));
      assert.ok(disabledCtx.includes("[Bot SOUL]\nProject soul"));
      assert.ok(disabledCtx.includes("[Bot AGENTS]\nProject rules"));
      assert.equal(disabledCtx.includes("[Bot MEMORY]"), false);
      assert.equal(disabledCtx.includes("[Bot Memory Topics]"), false);
      assert.equal(disabledCtx.includes("Memory hygiene:"), false);

      // Create 12 project bots including duplicate normalized path -> overview capped at 10 deduplicated projects
      for (let i = 0; i < 11; i += 1) {
        clock = nowMs + (i + 1) * 1000;
        const cwd = i === 0 ? projectA : path.join(tmp, `extra-proj-${i}`);
        store.create({ botId: `p-${i}`, name: `P${i}`, defaultEngine: "codex", defaultCwd: cwd });
      }
      if (process.platform === "win32") {
        assert.equal(normalizeProjectPathKey("C:\\Foo\\Bar\\", "win32"), normalizeProjectPathKey("c:/foo/bar", "win32"));
      }
      const overview = buildAllProjectsOverviewIndex(store, { getTask: (id) => tasks.get(id) || null });
      assert.equal(overview.length, 10);
      assert.equal(new Set(overview.map((p) => normalizeProjectPathKey(p.projectPath))).size, 10);

      const userCtx = renderBotContext(store, userBot.botId, {
        engine: "codex",
        getTask: (id) => tasks.get(id) || null,
        nowMs,
      });
      assert.ok(userCtx.includes(`[来自 LocalMCP 的记忆 | 作用域：用户级 | 文件：${store.globalMemoryPath()}]`));
      assert.ok(userCtx.includes("### Projects Overview"));
      assert.ok(userCtx.includes("read_file"));
      assert.ok(userCtx.includes("```"));
      assert.ok(BOT_MEMORY_INDEX_LINE_CAP === 120 && BOT_MEMORY_INDEX_CHAR_CAP === 6000);
    } finally {
      store.close();
    }
  });
});

test("agents.js and rooms/service.js reuse renderBotContext and do not bump user interaction", async () => {
  await withTempDir("lmcp-bot-mem-reuse-", async (tmp) => {
    const projDir = path.join(tmp, "repo");
    const store = createBotStore({ dataDir: path.join(tmp, "data"), deviceId: "dev-1" });
    try {
      store.compareAndSetGlobalMemory("", "# Global\n## Preferences\n- concise replies\n");
      const localBot = store.create({
        botId: "local-helper",
        name: "LocalHelper",
        defaultEngine: "codex",
        defaultCwd: projDir,
      });
      store.writeDocument(localBot.botId, "MEMORY.md", "- 2026-12-24 local note");

      const dispatchedPrompts = [];
      const fakeHub = {
        homeDir: tmp,
        env: process.env,
        store: { getTask: () => null },
        async dispatchTask(args) {
          dispatchedPrompts.push(args.prompt);
          return { task: { taskId: "mcp-t-1", engine: "codex", sessionId: "s-1", status: "completed" } };
        },
      };
      const tools = createAgentTools({
        config: { state: { allowAgents: true, deviceId: "dev-1", botMemoryEnabled: true } },
        auth: { requireCapability() {}, requireWriteAuth() {}, requireReadAuth() {} },
        audit: { record: async () => {} },
        agentHub: fakeHub,
        getBotStore: async () => store,
      });
      const dispatchTool = tools.find((t) => t.name === "agent_dispatch");
      await dispatchTool.handler({ target: localBot.botId, prompt: "ping from mcp" }, { authContext: { kind: "owner" } });
      assert.equal(dispatchedPrompts.length, 1);
      assert.ok(dispatchedPrompts[0].includes("[来自 LocalMCP 的记忆 | 作用域：项目级"));
      assert.ok(dispatchedPrompts[0].includes("local note"));
      assert.equal(store.readMemoryState(localBot.botId).lastUserInteractionAt, 0);

      // External Bot room dispatch also uses unified renderBotContext and does not bump user interaction
      const extBot = store.create({
        botId: "ext-helper",
        name: "ExtHelper",
        runtimeKind: "external",
        defaultCwd: "",
      });
      store.writeDocument(extBot.botId, "SOUL.md", "External soul");
      const woken = [];
      const members = new Map();
      const roomService = createRoomService({
        config: { state: { allowAgents: true, deviceId: "dev-1", botMemoryEnabled: true } },
        agentHub: fakeHub,
        getBotStore: async () => store,
        getExternalBotAdapter: async () => ({
          getBot: async (id) => ({ botId: id, enabled: true, status: "active" }),
          setMember: (entry) => { members.set(`${entry.roomId}:${entry.botId}`, entry); },
          isCurrentMember: ({ roomId, botId, memberId }) => members.get(`${roomId}:${botId}`)?.memberId === memberId,
          async wakeInbox(payload) {
            woken.push(payload);
            return { ok: true, status: "queued" };
          },
        }),
        getExternalAuthority: () => ({
          isMember: () => true,
        }),
        enableScheduleTimer: false,
      });
      const roomDetail = roomService.createRoom({ title: "Test Room" });
      const roomId = roomDetail.room?.id || roomDetail.id;
      const member = await roomService.bindBotMember(roomId, {
        botId: extBot.botId,
        alias: "ext",
        displayName: "ExtHelper",
        engine: "external",
      });
      await roomService.dispatchRoomFromMcp({ roomId, target: member.alias, prompt: "room ping" });
      assert.equal(woken.length, 1);
      assert.ok(woken[0].content.includes("[来自 LocalMCP 的记忆 | 作用域：用户级"));
      assert.ok(woken[0].content.includes("concise replies"));
      assert.equal(woken[0].content.includes("[Bot CONTEXT]"), false);
      assert.equal(store.readMemoryState(extBot.botId).lastUserInteractionAt, 0);
      roomService.close();
    } finally {
      store.close();
    }
  });
});

test("memory-consolidate creation, legacy single backfill, and preservation of user disable/delete", async () => {
  await withTempDir("lmcp-bot-mem-auto-", async (tmp) => {
    const store = createBotStore({ dataDir: path.join(tmp, "data"), deviceId: "dev-1" });
    try {
      const bot = store.create({
        botId: "tpl-bot",
        name: "TplBot",
        templateId: "pr-review",
        defaultEngine: "codex",
      });
      const autos = store.readAutomations(bot.botId);
      assert.ok(autos.filter((a) => !a.system).every((a) => a.enabled === false));
      const sys = autos.find((a) => a.id === MEMORY_CONSOLIDATE_AUTOMATION_ID);
      assert.deepEqual(
        { id: sys.id, kind: sys.kind, cron: sys.cron, enabled: sys.enabled, system: sys.system },
        { id: "memory-consolidate", kind: "schedule", cron: "0 4 * * *", enabled: true, system: true }
      );

      // Simulate legacy bot missing both memory-consolidate and .state.json bootstrap flag
      const legacy = store.create({ botId: "legacy-bot", name: "LegacyBot", defaultEngine: "codex" });
      const legacyDir = store.botDir(legacy.botId);
      writeFileSync(path.join(legacyDir, "automations.json"), JSON.stringify([{ id: "u1", kind: "schedule", name: "User job", cron: "0 9 * * *", enabled: false }]), "utf8");
      rmSync(path.join(legacyDir, "memory", ".state.json"), { force: true });

      const backfilled = store.readAutomations(legacy.botId);
      assert.equal(backfilled.length, 2);
      assert.equal(backfilled.find((a) => a.id === "u1").enabled, false);
      assert.equal(backfilled.find((a) => a.id === "memory-consolidate").enabled, true);
      assert.equal(backfilled.find((a) => a.id === "memory-consolidate").system, true);

      // User disables memory-consolidate -> must stay disabled on subsequent reads
      store.writeAutomations(
        legacy.botId,
        backfilled.map((a) => (a.id === "memory-consolidate" ? { ...a, enabled: false } : a))
      );
      assert.equal(store.readAutomations(legacy.botId).find((a) => a.id === "memory-consolidate").enabled, false);

      // User deletes memory-consolidate -> must NOT be re-added on subsequent reads
      store.writeAutomations(legacy.botId, backfilled.filter((a) => a.id !== "memory-consolidate"));
      assert.equal(store.readAutomations(legacy.botId).some((a) => a.id === "memory-consolidate"), false);

      // .state.json must never leak into listMemoryTopics
      assert.equal(store.listMemoryTopics(legacy.botId).includes(".state.json"), false);
    } finally {
      store.close();
    }
  });
});

test("active gate, validation, secret rejection, CAS conflict, startedAt watermark, and scheduler filtering", async () => {
  await withTempDir("lmcp-bot-mem-cons-", async (tmp) => {
    const projA = path.join(tmp, "proj-a");
    const projB = path.join(tmp, "proj-a2"); // prefix trap test
    let clock = 1_000_000;
    const store = createBotStore({ dataDir: path.join(tmp, "data"), deviceId: "dev-1", now: () => clock });
    try {
      assert.equal(isCwdInsideProject(projB, projA), false);
      assert.equal(isCwdInsideProject(path.join(projA, "src"), projA), true);

      assert.equal(detectMemorySecret("sk-proj-1234567890abcdef").matched, true);
      assert.equal(detectMemorySecret("ghp_12345678901234567890").matched, true);
      assert.equal(detectMemorySecret("tskey-auth-123456789").matched, true);
      assert.equal(detectMemorySecret("xoxb-1234567890-abcdef").matched, true);
      assert.equal(detectMemorySecret("AKIAIOSFODNN7EXAMPLE").matched, true);
      assert.equal(detectMemorySecret("-----BEGIN RSA PRIVATE KEY-----").matched, true);
      assert.equal(detectMemorySecret("https://host/?secret-key=abcdef123456").matched, true);
      assert.equal(detectMemorySecret("- 2026-12-24 prefers terse diffs").matched, false);

      assert.equal(validateConsolidatedMemoryOutput("").status, "rejected_invalid");
      assert.equal(validateConsolidatedMemoryOutput("a".repeat(BOT_MEMORY_LIMIT + 1)).status, "rejected_invalid");
      assert.equal(validateConsolidatedMemoryOutput("token=ghp_12345678901234567890").status, "rejected_secret");
      assert.equal(validateConsolidatedMemoryOutput("- valid note").ok, true);

      const bot = store.create({ botId: "b-proj", name: "ProjBot", defaultEngine: "claude", defaultCwd: projA });
      store.writeDocument(bot.botId, "MEMORY.md", "- initial");
      store.writeAutomations(bot.botId, [
        ...store.readAutomations(bot.botId),
        { id: "user-cron", kind: "schedule", name: "User cron", cron: "0 4 * * *", enabled: true, prompt: "ignore me" },
      ]);

      let calls = 0;
      let enabledFlag = true;
      let nextOutput = "- 2026-12-24 consolidated";
      let duringRunHook = null;
      const consolidator = createBotMemoryConsolidator({
        getBotStore: async () => store,
        isEnabled: () => enabledFlag,
        now: () => clock,
        executor: async () => {
          calls += 1;
          if (duringRunHook) duringRunHook();
          return nextOutput;
        },
      });

      // 1. Idle bot skipped with zero executor calls
      const idleRes = await consolidator.runForBot(bot.botId);
      assert.equal(idleRes.status, "skipped_idle");
      assert.equal(calls, 0);

      // 2. Project-scoped bot with interaction in different project (including prefix trap) skipped
      clock = 2_000_000;
      store.recordUserInteraction(bot.botId, { cwd: projB });
      const wrongProjRes = await consolidator.runForBot(bot.botId);
      assert.equal(wrongProjRes.status, "skipped_idle");
      assert.equal(calls, 0);

      // 3. Global toggle OFF skips with skipped_disabled and zero executor calls
      store.recordUserInteraction(bot.botId, { cwd: path.join(projA, "sub") });
      enabledFlag = false;
      const disRes = await consolidator.runForBot(bot.botId);
      assert.equal(disRes.status, "skipped_disabled");
      assert.equal(calls, 0);

      // 4. Secret output rejected without overwriting MEMORY.md or advancing lastConsolidatedAt
      enabledFlag = true;
      nextOutput = "apiKey: sk-proj-1234567890abcdef";
      const secretRes = await consolidator.runForBot(bot.botId);
      assert.equal(secretRes.status, "rejected_secret");
      assert.equal(store.readDocument(bot.botId, "MEMORY.md"), "- initial");
      assert.equal(store.readMemoryState(bot.botId).lastConsolidatedAt, 0);

      // 5. Concurrent user edit triggers CAS conflict (memory_changed) without overwriting user edit
      nextOutput = "- model overwrite";
      duringRunHook = () => store.writeDocument(bot.botId, "MEMORY.md", "- user manual edit");
      const conflictRes = await consolidator.runForBot(bot.botId);
      assert.equal(conflictRes.status, "memory_changed");
      assert.equal(store.readDocument(bot.botId, "MEMORY.md"), "- user manual edit");
      duringRunHook = null;

      // 6. Success sets lastConsolidatedAt = startedAt so message arriving mid-run stays eligible next cycle
      clock = 3_000_000;
      nextOutput = "- 2026-12-24 clean summary";
      duringRunHook = () => {
        clock = 3_005_000;
        store.recordUserInteraction(bot.botId, { cwd: projA });
        clock = 3_010_000;
      };
      const okRes = await consolidator.runForBot(bot.botId);
      assert.equal(okRes.ok, true);
      assert.equal(okRes.lastConsolidatedAt, 3_000_000);
      assert.equal(store.readDocument(bot.botId, "MEMORY.md"), "- 2026-12-24 clean summary");
      assert.equal(evaluateMemoryConsolidationGate({ bot, memState: store.readMemoryState(bot.botId), botMemoryEnabled: true }).allowed, true);
      duringRunHook = null;

      // 7. Scheduler runs strictly system memory-consolidate and deduplicates same cron minute
      const callsBeforeCron = calls;
      const cronDate = new Date(2026, 11, 24, 4, 0, 10);
      const run1 = await consolidator.runDueNow(cronDate);
      assert.equal(run1.length, 1);
      assert.equal(run1[0].ok, true);
      assert.equal(calls, callsBeforeCron + 1);
      const run2 = await consolidator.runDueNow(new Date(2026, 11, 24, 4, 0, 45));
      assert.equal(run2.length, 0);
      assert.equal(calls, callsBeforeCron + 1);
      assert.equal(store.readAutomations(bot.botId).find((a) => a.id === "user-cron").lastRunAt, undefined);

      // 8. Own-engine executor dispatches using bot.defaultEngine with read-only flags
      const dispatched = [];
      const ownExec = createOwnEngineMemoryExecutor({
        agentHub: {
          store: {
            getTask: (id) => dispatched.find((t) => t.taskId === id) || null,
            onTaskUpdate: () => () => {},
          },
          async dispatchTask(args) {
            const task = { taskId: `exec-${dispatched.length + 1}`, status: "completed", result: { summary: "- ok" }, args };
            dispatched.push(task);
            return { task };
          },
        },
      });
      await ownExec({ bot, runtime: null, prompt: "consolidate" });
      assert.equal(dispatched[0].args.engine, "claude");
      assert.equal(dispatched[0].args.mode, "plan");
      assert.equal(dispatched[0].args.new_session, true);
      assert.equal(dispatched[0].args.headless, true);

      consolidator.stop();
    } finally {
      store.close();
    }
  });
});

test("UI router tracks user interaction on session/messages/handoff and /api/ui/preferences roundtrips botMemoryEnabled", async () => {
  await withTempDir("lmcp-bot-mem-http-", async (tmp) => {
    const projDir = path.join(tmp, "proj");
    let clock = 5_000_000;
    const store = createBotStore({ dataDir: path.join(tmp, "bots"), deviceId: "dev-local", now: () => clock });
    const bot = store.create({
      botId: "ui-bot",
      name: "UiBot",
      defaultEngine: "codex",
      defaultCwd: projDir,
      permissions: { engineModes: { codex: "on-request", gemini: "on-request" } },
    });
    store.writeDocument(bot.botId, "SOUL.md", "Keep replies crisp");
    store.writeDocument(bot.botId, "MEMORY.md", "- 2026-12-24 remembers port 3000");

    const calls = [];
    const botHandler = createBotsHttpHandler({
      getStore: () => store,
      getOwnerId: () => "owner-1",
      sessionCtl: {
        getPermissionMode: async ({ engine }) => ({ available: true, live: true, mode: "on-request", options: [{ id: "on-request" }] }),
        resolveSessionTarget: (key) => ({ session: { engine: "codex", sessionId: key.split(":")[1] || "s1", status: "idle", cwd: projDir } }),
        createNewSession: async (args) => {
          calls.push({ kind: "create", args });
          return { ok: true, task: { taskId: "t-create", engine: "codex", sessionId: "s1", status: "completed" } };
        },
        sendToSession: async (args) => {
          calls.push({ kind: "send", args });
          return { ok: true, taskId: "t-send" };
        },
        handoffSession: async (args) => {
          calls.push({ kind: "handoff", args });
          return { ok: true, task: { taskId: "t-handoff", engine: "gemini", sessionId: "s2", status: "completed" } };
        },
      },
      getTask: (id) => ({ taskId: id, engine: id === "t-handoff" ? "gemini" : "codex", sessionId: id === "t-handoff" ? "s2" : "s1", status: "completed" }),
      readJsonBody: async (req) => req._body || {},
      sendJson: (res, status, data) => { res.status = status; res.data = data; },
    });

    try {
      const r1 = {};
      await botHandler({ method: "POST", _body: { content: "hi", deliveryId: "d1" } }, r1, new URL("http://127.0.0.1/api/ui/bots/ui-bot/session"), { isOwner: true });
      assert.equal(r1.status, 200);
      assert.equal(store.readMemoryState("ui-bot").lastUserInteractionAt, 5_000_000);
      assert.equal(store.readMemoryState("ui-bot").lastUserInteractionCwd, projDir);

      clock = 6_000_000;
      const r2 = {};
      await botHandler({ method: "POST", _body: { content: "next", deliveryId: "d2" } }, r2, new URL("http://127.0.0.1/api/ui/bots/ui-bot/messages"), { isOwner: true });
      assert.equal(r2.status, 200);
      assert.equal(store.readMemoryState("ui-bot").lastUserInteractionAt, 6_000_000);

      clock = 7_000_000;
      const r3 = {};
      await botHandler({ method: "POST", _body: { content: "move", deliveryId: "d3", targetEngine: "gemini", pointerRevision: 1 } }, r3, new URL("http://127.0.0.1/api/ui/bots/ui-bot/handoff"), { isOwner: true });
      assert.equal(r3.status, 200);
      assert.equal(store.readMemoryState("ui-bot").lastUserInteractionAt, 7_000_000);

      // Verify /api/ui/preferences roundtrip via createUiRouter
      const config = createRuntimeConfig({
        cwd: tmp,
        env: { LOCALMCP_RUNTIME_DIR: tmp, SECRET_KEY: "test-secret-key-for-bot-memory-lite", LOCAL_CONTROL_ROOTS: tmp, ALLOW_AGENTS: "1" },
      });
      config.state.deviceId = "dev-local";
      const auth = createAuthService({ config });
      const audit = createAuditLogger({ auditDir: path.join(tmp, "audit") });
      const uiRouter = createUiRouter({
        config,
        auth,
        audit,
        agentHub: { store: { onTaskUpdate: () => () => {}, getTask: () => null, listTasks: () => [] }, listSessions: () => [], getAgentsOverview: () => ({ agents: [] }) },
        homeDir: tmp,
        dbPath: path.join(tmp, "ui.sqlite"),
        botDataDir: path.join(tmp, "bots"),
        enableRoomScheduleTimer: false,
        enableMemoryConsolidator: false,
      });
      try {
        const invoke = async (method, urlPath, body = null) => {
          const headers = { host: "127.0.0.1:20549", authorization: `Bearer ${config.state.secretKey}` };
          if (body !== null) headers["content-type"] = "application/json";
          const payloadBuf = body !== null ? Buffer.from(JSON.stringify(body), "utf8") : null;
          let status = 200;
          let raw = "";
          const req = {
            method,
            url: urlPath,
            headers,
            socket: { remoteAddress: "127.0.0.1" },
            async *[Symbol.asyncIterator]() {
              if (payloadBuf) yield payloadBuf;
            },
          };
          const res = {
            headersSent: false,
            writableEnded: false,
            setHeader() {},
            writeHead(code) { status = code; this.headersSent = true; },
            end(chunk) { if (chunk) raw += String(chunk); this.writableEnded = true; },
          };
          await uiRouter.handle(req, res, new URL(`http://127.0.0.1:20549${urlPath}`));
          return { status, json: raw ? JSON.parse(raw) : null };
        };

        const g1 = await invoke("GET", "/api/ui/preferences");
        assert.equal(g1.status, 200);
        assert.equal(g1.json.botMemoryEnabled, true);

        const p1 = await invoke("POST", "/api/ui/preferences", { botMemoryEnabled: false });
        assert.equal(p1.status, 200);
        assert.equal(p1.json.botMemoryEnabled, false);
        assert.equal(config.state.botMemoryEnabled, false);

        const g2 = await invoke("GET", "/api/ui/preferences");
        assert.equal(g2.json.botMemoryEnabled, false);

        // Existing memory file preserved while disabled; injection & consolidation both pause
        assert.equal(store.readDocument("ui-bot", "MEMORY.md"), "- 2026-12-24 remembers port 3000");
        const offCtx = renderBotContext(store, "ui-bot", { engine: "gemini", config });
        assert.ok(offCtx.includes("[Bot SOUL]\nKeep replies crisp"));
        assert.equal(offCtx.includes("[Bot MEMORY]"), false);
        const offConsolidate = await uiRouter.botMemoryConsolidator.runForBot("ui-bot");
        assert.equal(offConsolidate.status, "skipped_disabled");

        const p2 = await invoke("PUT", "/api/ui/preferences", { botMemoryEnabled: true });
        assert.equal(p2.status, 200);
        assert.equal(p2.json.botMemoryEnabled, true);
        assert.equal(config.state.botMemoryEnabled, true);
        const onCtx = renderBotContext(store, "ui-bot", { engine: "gemini", config });
        assert.ok(onCtx.includes("[Bot MEMORY]"));
        assert.ok(onCtx.includes("remembers port 3000"));

        // Sanity check synced mobile i18n file has new key
        const enCopy = JSON.parse(readFileSync(path.join(process.cwd(), "mobile", "assets", "i18n", "en.json"), "utf8"));
        assert.ok(enCopy.me?.meBotMemoryTag || enCopy.mobile?.meBotMemoryTag || JSON.stringify(enCopy).includes("meBotMemoryTag"));
      } finally {
        uiRouter.close();
      }
    } finally {
      store.close();
    }
  });
});
