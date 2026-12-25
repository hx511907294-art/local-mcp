import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createBotMemoryDistiller } from "../../src/bots/distill.js";
import { createBotMemoryConsolidator } from "../../src/bots/memory-consolidator.js";
import { BOT_MEMORY_LIMIT, createBotStore } from "../../src/bots/store.js";

test("Bot memory consolidation & distillation succeed without CAS deadlock when MEMORY.md exceeds BOT_MEMORY_LIMIT while still detecting concurrent tail edits", async (t) => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "lmcp-mem-cas-"));
  const prevRuntimeDir = process.env.LOCALMCP_RUNTIME_DIR;
  process.env.LOCALMCP_RUNTIME_DIR = path.join(tmp, "runtime");

  const store = createBotStore({ dataDir: path.join(tmp, "data"), deviceId: "dev-mem-cas" });
  t.after(() => {
    store.close();
    if (prevRuntimeDir === undefined) delete process.env.LOCALMCP_RUNTIME_DIR;
    else process.env.LOCALMCP_RUNTIME_DIR = prevRuntimeDir;
    rmSync(tmp, { recursive: true, force: true });
  });

  const projectBot = store.create({
    name: "ProjectBot",
    defaultCwd: tmp,
    defaultDistillEngine: "codex",
    guardrails: { autoMemoryEnabled: true },
  });
  const globalBot = store.create({
    name: "GlobalBot",
    defaultCwd: "",
  });
  store.recordUserInteraction(projectBot.botId, { cwd: tmp });
  store.recordUserInteraction(globalBot.botId, { cwd: "" });

  const oversized = `# Oversized Memory\n${"a".repeat(BOT_MEMORY_LIMIT + 600)}\n`;
  const projectMemFile = path.join(store.botDir(projectBot.botId), "MEMORY.md");
  writeFileSync(projectMemFile, oversized, "utf8");
  mkdirSync(path.dirname(store.globalMemoryPath()), { recursive: true });
  writeFileSync(store.globalMemoryPath(), oversized, "utf8");

  // Default readDocument / readGlobalMemory keep their BOT_MEMORY_LIMIT truncation contract
  assert.equal(store.readDocument(projectBot.botId, "MEMORY.md").length, BOT_MEMORY_LIMIT);
  assert.equal(store.readGlobalMemory().length, BOT_MEMORY_LIMIT);
  assert.equal(store.readDocument(projectBot.botId, "MEMORY.md", { raw: true }).length, oversized.length);
  assert.equal(store.readGlobalMemory({ raw: true }).length, oversized.length);

  // 1. Project-scoped memory consolidation succeeds on oversized MEMORY.md and compacts it
  let seenExecutorPrevLen = 0;
  const consolidator = createBotMemoryConsolidator({
    getBotStore: () => store,
    executor: async ({ previousMemory }) => {
      seenExecutorPrevLen = previousMemory.length;
      return "# Consolidated Project Memory\n- compacted fact\n";
    },
  });
  const projRes = await consolidator.runForBot(projectBot.botId);
  assert.equal(projRes.ok, true, `Project consolidation deadlocked: ${JSON.stringify(projRes)}`);
  assert.equal(projRes.status, "completed");
  assert.equal(seenExecutorPrevLen, BOT_MEMORY_LIMIT, "Prompt/executor input must remain bounded to BOT_MEMORY_LIMIT");
  assert.match(store.readDocument(projectBot.botId, "MEMORY.md"), /compacted fact/);

  // 2. Global-scoped memory consolidation succeeds on oversized global MEMORY.md
  const globRes = await consolidator.runForBot(globalBot.botId);
  assert.equal(globRes.ok, true, `Global consolidation deadlocked: ${JSON.stringify(globRes)}`);
  assert.equal(globRes.status, "completed");
  assert.match(store.readGlobalMemory(), /compacted fact/);

  // 3. Concurrent tail edit BEYOND byte 8000 MUST still be detected by CAS (no silent overwrite)
  writeFileSync(projectMemFile, oversized, "utf8");
  store.recordUserInteraction(projectBot.botId, { cwd: tmp });
  const raceConsolidator = createBotMemoryConsolidator({
    getBotStore: () => store,
    executor: async () => {
      // Simulate user appending to the tail past BOT_MEMORY_LIMIT while consolidation is running
      writeFileSync(projectMemFile, `${oversized}- concurrent tail edit\n`, "utf8");
      return "# Stale Consolidated Output\n";
    },
  });
  const raceRes = await raceConsolidator.runForBot(projectBot.botId);
  assert.equal(raceRes.ok, false);
  assert.equal(raceRes.status, "memory_changed", "Concurrent tail edit past BOT_MEMORY_LIMIT must fail CAS");
  assert.match(store.readDocument(projectBot.botId, "MEMORY.md", { raw: true }), /concurrent tail edit/);

  // 4. Auto-memory distiller (distill.js) also succeeds on oversized MEMORY.md
  writeFileSync(projectMemFile, oversized, "utf8");
  const distiller = createBotMemoryDistiller({
    store,
    summarize: async ({ previousMemory }) => {
      assert.equal(previousMemory.length, BOT_MEMORY_LIMIT);
      return "# Distilled Memory\n- distilled fact\n";
    },
  });
  const distillRes = await distiller.schedule({ botId: projectBot.botId, sessionKey: "codex:sess-1" });
  assert.equal(distillRes.ok, true, `Distiller deadlocked on oversized MEMORY.md: ${JSON.stringify(distillRes)}`);
  assert.match(store.readDocument(projectBot.botId, "MEMORY.md"), /distilled fact/);
});
