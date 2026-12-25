import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createBotsHttpHandler } from "../../src/bots/router.js";
import { createBotStore } from "../../src/bots/store.js";

function setupImportHarness(t) {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "lmcp-bot-import-boundary-"));
  const prevOpenClawDir = process.env.OPENCLAW_STATE_DIR;
  const prevRuntimeDir = process.env.LOCALMCP_RUNTIME_DIR;

  const fakeOpenClaw = path.join(tmp, "fake-openclaw");
  const discoveredWorkspace = path.join(fakeOpenClaw, "workspace");
  mkdirSync(discoveredWorkspace, { recursive: true });
  writeFileSync(path.join(discoveredWorkspace, "IDENTITY.md"), "name: Scout\n");
  writeFileSync(path.join(discoveredWorkspace, "SOUL.md"), "# Scout Soul\nBe concise and accurate.\n");

  const allowedRoot = path.join(tmp, "allowed-root");
  const allowedExportDir = path.join(allowedRoot, "manual-export");
  mkdirSync(allowedExportDir, { recursive: true });
  writeFileSync(path.join(allowedExportDir, "SOUL.md"), "# Manual Export Soul\n");

  const outsideSiblingDir = path.join(fakeOpenClaw, "not-discovered");
  mkdirSync(outsideSiblingDir, { recursive: true });
  writeFileSync(path.join(outsideSiblingDir, "SOUL.md"), "# Secret Sibling\n");

  process.env.OPENCLAW_STATE_DIR = fakeOpenClaw;
  process.env.LOCALMCP_RUNTIME_DIR = path.join(tmp, "runtime");

  const store = createBotStore({ dataDir: path.join(tmp, "bots"), deviceId: "dev-import-test" });
  t.after(() => {
    store.close?.();
    if (prevOpenClawDir === undefined) delete process.env.OPENCLAW_STATE_DIR;
    else process.env.OPENCLAW_STATE_DIR = prevOpenClawDir;
    if (prevRuntimeDir === undefined) delete process.env.LOCALMCP_RUNTIME_DIR;
    else process.env.LOCALMCP_RUNTIME_DIR = prevRuntimeDir;
    rmSync(tmp, { recursive: true, force: true });
  });

  const normPrefix = (p) => {
    const resolved = path.resolve(p);
    return process.platform === "win32" ? resolved.toLowerCase() : resolved;
  };
  const allowedPrefix = normPrefix(allowedRoot);

  let statusCode = 0;
  let payload = null;
  const handler = createBotsHttpHandler({
    getStore: () => store,
    getOwnerId: () => "owner",
    sessionCtl: {},
    resolveAllowedPath: async (raw) => {
      const abs = path.resolve(raw);
      const cmp = normPrefix(abs);
      if (cmp !== allowedPrefix && !cmp.startsWith(`${allowedPrefix}${path.sep}`)) {
        throw new Error(`Path outside allowedRoots: ${abs}`);
      }
      return abs;
    },
    readJsonBody: async (req) => req._body,
    sendJson: (_res, code, body) => {
      statusCode = code;
      payload = body;
    },
  });

  const callJson = async (method, routePath, body = null) => {
    statusCode = 0;
    payload = null;
    await handler(
      { method, _body: body },
      {},
      new URL(`http://127.0.0.1${routePath}`),
      { isOwner: true }
    );
    return { statusCode, payload };
  };

  return { callJson, discoveredWorkspace, allowedExportDir, outsideSiblingDir, fakeOpenClaw };
}

test("Bot import endpoints block process.cwd() / '.' allowedRoots bypass and accept real discovered absolutePath", async (t) => {
  const { callJson, discoveredWorkspace, allowedExportDir, outsideSiblingDir, fakeOpenClaw } = setupImportHarness(t);

  // Sanity check: OpenClaw source is indeed discovered with absolutePath (no folderPath field)
  const sourcesRes = await callJson("GET", "/api/ui/bots/import/sources");
  assert.equal(sourcesRes.statusCode, 200);
  const openClaw = sourcesRes.payload.sources.find((s) => s.app === "openclaw");
  assert.ok(openClaw && openClaw.bots.length >= 1, "Expected discovered OpenClaw bot");
  assert.equal(path.resolve(openClaw.bots[0].absolutePath), path.resolve(discoveredWorkspace));

  // 1. process.cwd() and '.' MUST be rejected by resolveAllowedPath when outside allowedRoots
  for (const bypassCandidate of [process.cwd(), "."]) {
    const planBypass = await callJson("POST", "/api/ui/bots/import/plan", {
      app: "export",
      folderPath: bypassCandidate,
    });
    assert.equal(planBypass.statusCode, 400, `Expected 400 for plan bypass candidate '${bypassCandidate}'`);
    assert.equal(planBypass.payload?.ok, false);
    assert.match(String(planBypass.payload?.error || ""), /outside allowedRoots/i);

    const applyBypass = await callJson("POST", "/api/ui/bots/import/apply", {
      app: "export",
      folderPath: bypassCandidate,
      confirmed: true,
    });
    assert.equal(applyBypass.statusCode, 400, `Expected 400 for apply bypass candidate '${bypassCandidate}'`);
    assert.equal(applyBypass.payload?.ok, false);
  }

  // 2. Undiscovered parent/sibling directories outside allowedRoots MUST also be rejected
  for (const unauthorizedDir of [fakeOpenClaw, outsideSiblingDir]) {
    const res = await callJson("POST", "/api/ui/bots/import/plan", {
      app: "openclaw",
      folderPath: unauthorizedDir,
    });
    assert.equal(res.statusCode, 400);
    assert.equal(res.payload?.ok, false);
    assert.match(String(res.payload?.error || ""), /outside allowedRoots/i);
  }

  // 3. The actual discovered OpenClaw workspace (absolutePath) MUST succeed for both /plan and /apply
  const discoveredPlan = await callJson("POST", "/api/ui/bots/import/plan", {
    app: "openclaw",
    folderPath: discoveredWorkspace,
  });
  assert.equal(discoveredPlan.statusCode, 200, `Expected discovered source plan to succeed, got ${JSON.stringify(discoveredPlan.payload)}`);
  assert.equal(discoveredPlan.payload?.ok, true);
  assert.equal(discoveredPlan.payload?.plan?.name, "Scout");

  const discoveredApply = await callJson("POST", "/api/ui/bots/import/apply", {
    app: "openclaw",
    folderPath: discoveredWorkspace,
    botName: "Scout",
    confirmed: true,
  });
  assert.equal(discoveredApply.statusCode, 201, `Expected discovered source apply to succeed, got ${JSON.stringify(discoveredApply.payload)}`);
  assert.equal(discoveredApply.payload?.ok, true);
  assert.equal(discoveredApply.payload?.bot?.name, "Scout");

  // Re-listing sources must recognize the imported bot via importedFrom.path === absolutePath
  const sourcesAfter = await callJson("GET", "/api/ui/bots/import/sources");
  const openClawAfter = sourcesAfter.payload.sources.find((s) => s.app === "openclaw");
  assert.equal(openClawAfter?.bots?.[0]?.importedAs?.botId, discoveredApply.payload?.bot?.botId);

  // 4. Manual export folder inside allowedRoots continues to work normally
  const manualPlan = await callJson("POST", "/api/ui/bots/import/plan", {
    app: "export",
    folderPath: allowedExportDir,
  });
  assert.equal(manualPlan.statusCode, 200);
  assert.equal(manualPlan.payload?.ok, true);
});
