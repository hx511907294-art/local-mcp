import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createAgentHub } from "../../src/agents/hub.js";
import { createAuditLogger } from "../../src/core/audit.js";
import { createAuthService } from "../../src/core/auth.js";
import { createRuntimeConfig } from "../../src/core/config.js";
import { createUiRouter } from "../../src/ui/api.js";
import { launchRequiredChromium } from "./playwright-test-helpers.mjs";

const require = createRequire(import.meta.url);

function runGit(cwd, args) {
  const res = spawnSync("git", args, { cwd, encoding: "utf8", windowsHide: true });
  assert.equal(res.status, 0, `git ${args.join(" ")} failed: ${res.stderr}`);
  return String(res.stdout || "").trim();
}

function loadPlaywright() {
  const candidates = [];
  if (process.env.PLAYWRIGHT_MODULE) candidates.push(process.env.PLAYWRIGHT_MODULE);
  candidates.push("playwright");
  for (const mod of candidates) {
    try {
      const pw = require(mod);
      if (pw?.chromium) return pw;
    } catch {}
  }
  return null;
}

async function setupGitUiServer(t) {
  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "lmcp-files-git-"));
  const home = path.join(tmpRoot, "home");
  const repo = path.join(tmpRoot, "repo");
  const deepDir = path.join(repo, "alpha", "beta", "gamma", "delta");
  const runtimeMeta = path.join(tmpRoot, "runtime-meta");
  const agSid = "cccc1111-2222-4333-8444-dddddddddddd";
  const agLogs = path.join(home, ".gemini", "antigravity", "brain", agSid, ".system_generated", "logs");
  mkdirSync(agLogs, { recursive: true });
  mkdirSync(deepDir, { recursive: true });
  mkdirSync(runtimeMeta, { recursive: true });

  writeFileSync(path.join(repo, "README.md"), "# Demo Repo\nline 2\n", "utf8");
  writeFileSync(path.join(deepDir, "hello.txt"), "hello deep world\n", "utf8");
  writeFileSync(
    path.join(agLogs, "transcript.jsonl"),
    [
      JSON.stringify({ type: "USER_INPUT", source: "USER", status: "DONE", cwd: repo, content: "Test files and git" }),
      JSON.stringify({ type: "PLANNER_RESPONSE", status: "DONE", content: "Ready." }),
    ].join("\n") + "\n",
    "utf8"
  );

  runGit(repo, ["init", "-b", "main"]);
  runGit(repo, ["config", "user.name", "Alice Dev"]);
  runGit(repo, ["config", "user.email", "alice@example.com"]);
  runGit(repo, ["add", "."]);
  runGit(repo, ["commit", "-m", "feat: initial repo commit"]);
  const mainCommitHash = runGit(repo, ["rev-parse", "HEAD"]);

  runGit(repo, ["checkout", "-b", "feat/preview-branch"]);
  runGit(repo, ["config", "user.name", "Bob Reviewer"]);
  runGit(repo, ["config", "user.email", "bob@example.com"]);
  writeFileSync(path.join(repo, "feature.js"), "export const ok = true;\n", "utf8");
  writeFileSync(path.join(repo, "README.md"), "# Demo Repo\nline 2\nfeature line\n", "utf8");
  runGit(repo, ["add", "."]);
  runGit(repo, ["commit", "-m", "feat: add preview feature"]);
  const featCommitHash = runGit(repo, ["rev-parse", "HEAD"]);

  runGit(repo, ["checkout", "main"]);
  writeFileSync(path.join(repo, "README.md"), "# Demo Repo\nline 2\ndirty local edit\n", "utf8");

  const secret = "files-git-preview-secret";
  const config = createRuntimeConfig({
    cwd: runtimeMeta,
    env: {
      SECRET_KEY: secret,
      CONNECTION_MODE: "tunnel",
      LOCAL_CONTROL_ROOTS: `${repo}${path.delimiter}${tmpRoot}`,
      ALLOW_AGENTS: "1",
      ALLOW_WRITES: "1",
      ALLOW_SHELL: "1",
      MCP_SERVER_NAME: "FilesGitHost",
    },
  });
  const auth = createAuthService({ config });
  const audit = createAuditLogger({ auditDir: config.state.auditDir });
  const hub = createAgentHub({
    baseDir: config.state.artifactDir,
    homeDir: home,
    defaultCwd: repo,
    getAllowedRoots: () => [tmpRoot],
    resolveAllowedCwd: async (p) => p || repo,
    audit: async () => {},
    providers: new Map([
      [
        "antigravity",
        {
          probe: () => ({
            engine: "antigravity",
            installed: true,
            available: true,
            running: true,
            supportsPush: true,
            foregroundPush: true,
          }),
        },
      ],
    ]),
  });
  const router = createUiRouter({ config, auth, audit, agentHub: hub, homeDir: home, dbPath: "" });
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url || "/", "http://127.0.0.1");
    void router.handle(req, res, u);
  });
  srv.on("upgrade", (req, socket, head) => router.handleUpgrade(req, socket, head));
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  t.after(async () => {
    router.close();
    await hub.close();
    srv.closeAllConnections?.();
    await new Promise((r) => srv.close(r));
    rmSync(tmpRoot, { recursive: true, force: true });
  });

  const origin = `http://127.0.0.1:${srv.address().port}`;
  const loginRes = await fetch(`${origin}/api/ui/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ key: secret }),
  });
  assert.equal(loginRes.status, 200);
  const cookiePair = (loginRes.headers.get("set-cookie") || "").split(";", 1)[0];
  const api = async (urlPath) => {
    const res = await fetch(`${origin}${urlPath}`, { headers: { cookie: cookiePair } });
    return { status: res.status, data: await res.json() };
  };
  const sessionUrl = `${origin}/remote/chat/${encodeURIComponent(config.state.deviceId)}/antigravity/session/${agSid}`;
  return { origin, cookiePair, sessionUrl, repo, deepDir, mainCommitHash, featCommitHash, api, tmpRoot };
}

test("Workspace files & read-only Git preview APIs return full metadata and preserve HEAD", async (t) => {
  const { repo, deepDir, mainCommitHash, featCommitHash, api } = await setupGitUiServer(t);

  // 1. Pasting a file path into /api/ui/workspace/files detects isFile cleanly
  const filePath = path.join(deepDir, "hello.txt");
  const fileRes = await api(`/api/ui/workspace/files?cwd=${encodeURIComponent(filePath)}`);
  assert.equal(fileRes.status, 200);
  assert.equal(fileRes.data.ok, true);
  assert.equal(fileRes.data.isFile, true);
  assert.equal(fileRes.data.name, "hello.txt");

  // 2. /api/ui/workspace/diff returns branch, branches, commits, statusCounts
  const diffRes = await api(`/api/ui/workspace/diff?cwd=${encodeURIComponent(repo)}`);
  assert.equal(diffRes.status, 200);
  assert.equal(diffRes.data.isGit, true);
  assert.equal(diffRes.data.branch, "main");
  assert.ok(diffRes.data.branches.local.some((b) => b.name === "main" && b.isCurrent));
  assert.ok(diffRes.data.branches.local.some((b) => b.name === "feat/preview-branch" && !b.isCurrent));
  assert.equal(diffRes.data.commits.length, 1);
  assert.equal(diffRes.data.commits[0].hash, mainCommitHash);
  assert.equal(diffRes.data.commits[0].author, "Alice Dev");
  assert.equal(diffRes.data.commits[0].filesChanged, 2);
  assert.equal(diffRes.data.statusCounts.unstaged, 1);

  // 3. Previewing another branch ref does NOT switch HEAD
  const refRes = await api(`/api/ui/workspace/diff?cwd=${encodeURIComponent(repo)}&ref=${encodeURIComponent("feat/preview-branch")}`);
  assert.equal(refRes.status, 200);
  assert.equal(refRes.data.selectedRef, "feat/preview-branch");
  assert.equal(refRes.data.commits.length, 2);
  assert.equal(refRes.data.commits[0].hash, featCommitHash);
  assert.equal(refRes.data.commits[0].author, "Bob Reviewer");
  assert.equal(refRes.data.commits[0].filesChanged, 2);
  assert.equal(runGit(repo, ["rev-parse", "--abbrev-ref", "HEAD"]), "main");

  // 4. Commit detail endpoint returns changed files & rejects invalid hashes
  const commitRes = await api(`/api/ui/workspace/commit?cwd=${encodeURIComponent(repo)}&hash=${featCommitHash}`);
  assert.equal(commitRes.status, 200);
  assert.equal(commitRes.data.commit.hash, featCommitHash);
  assert.equal(commitRes.data.commit.files.length, 2);
  assert.ok(commitRes.data.commit.files.some((f) => f.path === "feature.js" && f.status === "A"));
  assert.ok(commitRes.data.commit.files.some((f) => f.path === "README.md" && f.status === "M"));

  const badRes = await api(`/api/ui/workspace/commit?cwd=${encodeURIComponent(repo)}&hash=--stat`);
  assert.equal(badRes.status, 400);
});

test("UI: breadcrumb path bar, manual open, multi-files tabs, and read-only Git preview", async (t) => {
  const pw = loadPlaywright();
  if (!pw) {
    t.skip("Playwright not installed");
    return;
  }
  const { origin, cookiePair, sessionUrl, repo, deepDir, featCommitHash } = await setupGitUiServer(t);
  const browser = await launchRequiredChromium(t, pw);
  t.after(async () => {
    await browser.close().catch(() => {});
  });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const eqIdx = cookiePair.indexOf("=");
  await ctx.addCookies([{ name: cookiePair.slice(0, eqIdx), value: cookiePair.slice(eqIdx + 1), url: `${origin}/` }]);
  const page = await ctx.newPage();
  const consoleErrors = [];
  page.on("pageerror", (err) => consoleErrors.push(String(err)));
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });

  await page.goto(sessionUrl, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#detail-header-region", { timeout: 10000 });
  await page.evaluate(() => {
    localStorage.setItem("lmcp_ui_lang", "zh");
    localStorage.setItem("lmcp_ui_right_open", "1");
    localStorage.setItem("lmcp_ui_right_tab", "files");
  });
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForSelector(".wb-files-toolbar", { timeout: 10000 });

  // 1. Breadcrumb bar renders clickable segments & stays single-row
  await page.waitForSelector(".wb-path-seg", { timeout: 10000 });
  const barBox = await page.locator(".wb-files-toolbar").boundingBox();
  assert.ok(barBox && barBox.height <= 46, `Expected single-row toolbar <= 46px, got ${JSON.stringify(barBox)}`);
  assert.ok((await page.locator(".wb-path-seg").count()) >= 2, "Expected breadcrumb segments");

  // 2. Manual path input opens a deep directory
  await page.locator('[data-action="files-path-edit"]').click();
  await page.waitForSelector("#wb-path-input");
  await page.fill("#wb-path-input", deepDir);
  await page.press("#wb-path-input", "Enter");
  await page.waitForSelector('.wb-file-name:has-text("hello.txt")', { timeout: 10000 });
  assert.equal(await page.locator(".wb-path-more-btn").count(), 1, "Expected collapsed ... breadcrumb menu button for deep path");

  // Check ... parent dropdown opens
  await page.locator(".wb-path-more-btn").click();
  await page.waitForSelector(".wb-path-menu");
  const menuItems = await page.locator(".wb-path-menu-item").count();
  assert.ok(menuItems >= 1, "Expected parent items in ... dropdown");
  await page.locator(".wb-path-more-btn").click();

  // 3. Multi-instance files tab: clicking + -> 文件管理 opens a NEW tab at workspace root!
  await page.locator('[data-action="open-right-launcher"]').click();
  await page.waitForSelector('#wb-launcher-list [data-tab="files"]');
  await page.locator('#wb-launcher-list [data-tab="files"]').click();
  await page.waitForSelector('.wb-file-name:has-text("README.md")', { timeout: 10000 });
  const filesTabItems = await page.locator('#right-pane-region [data-action="set-right-tab"][data-tab="files"]').count();
  assert.equal(filesTabItems, 2, `Expected 2 independent files tabs, got ${filesTabItems}`);

  // Switching back to the first files tab preserves the deep directory (hello.txt)
  await page.locator('#right-pane-region [data-action="set-right-tab"][data-tab="files"]').first().click();
  await page.waitForSelector('.wb-file-name:has-text("hello.txt")', { timeout: 10000 });

  // 4. Open read-only Git panel via launcher
  await page.locator('[data-action="open-right-launcher"]').click();
  await page.waitForSelector('#wb-launcher-list [data-tab="diff"]');
  await page.locator('#wb-launcher-list [data-tab="diff"]').click();
  await page.waitForSelector(".wb-git-subtabs", { timeout: 10000 });
  assert.ok((await page.locator(".wb-git-head-branch").textContent())?.includes("main"));

  // Switch to Branches -> preview feat/preview-branch -> see commits -> expand commit detail
  await page.locator('[data-action="diff-set-section"][data-section="branches"]').click();
  await page.waitForSelector('.wb-git-branch-row[data-ref="feat/preview-branch"]');
  await page.locator('.wb-git-branch-row[data-ref="feat/preview-branch"]').click();
  await page.waitForSelector(".wb-git-preview-banner", { timeout: 10000 });
  await page.waitForSelector(`.wb-git-commit-row[data-hash="${featCommitHash}"]`, { timeout: 10000 });
  await page.locator(`.wb-git-commit-row[data-hash="${featCommitHash}"]`).click();
  await page.waitForSelector('.wb-git-commit-file-row[data-rel="feature.js"]', { timeout: 10000 });

  // Clear preview returns to current HEAD commits
  await page.locator('[data-action="diff-clear-ref"]').click();
  await page.waitForSelector('.wb-git-commit-subject:has-text("initial repo commit")', { timeout: 10000 });
  assert.equal(await page.locator(".wb-git-preview-banner").count(), 0);

  // Confirm HEAD was never changed
  assert.equal(runGit(repo, ["rev-parse", "--abbrev-ref", "HEAD"]), "main");
  assert.deepEqual(consoleErrors, [], `Unexpected console errors: ${consoleErrors.join(" | ")}`);
});

test("UI: complete per-session right sidebar isolation and no phantom files tab on direct preview", async (t) => {
  const pw = loadPlaywright();
  if (!pw) {
    t.skip("Playwright not installed");
    return;
  }
  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "lmcp-right-iso-"));
  const home = path.join(tmpRoot, "home");
  const repoA = path.join(tmpRoot, "repo-a");
  const runtimeMeta = path.join(tmpRoot, "runtime-meta");
  const sidA = "aaaa1111-2222-4333-8444-111111111111";
  const sidA2 = "aaaa1111-2222-4333-8444-222222222222";
  const agLogsA = path.join(home, ".gemini", "antigravity", "brain", sidA, ".system_generated", "logs");
  const agLogsA2 = path.join(home, ".gemini", "antigravity", "brain", sidA2, ".system_generated", "logs");
  mkdirSync(agLogsA, { recursive: true });
  mkdirSync(agLogsA2, { recursive: true });
  mkdirSync(repoA, { recursive: true });
  mkdirSync(runtimeMeta, { recursive: true });

  // 1x1 valid PNG
  const pngPath = path.join(repoA, "shot.png");
  const pngBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  writeFileSync(pngPath, Buffer.from(pngBase64, "base64"));
  writeFileSync(path.join(repoA, "note-a.md"), "# Note A\nalpha content\n", "utf8");
  writeFileSync(path.join(repoA, "note-b.md"), "# Note B\nbeta content\n", "utf8");

  runGit(repoA, ["init", "-b", "main"]);
  runGit(repoA, ["config", "user.name", "Alice"]);
  runGit(repoA, ["config", "user.email", "alice@example.com"]);
  runGit(repoA, ["add", "."]);
  runGit(repoA, ["commit", "-m", "feat: initial"]);
  runGit(repoA, ["checkout", "-b", "feat/iso-branch"]);
  writeFileSync(path.join(repoA, "branch.txt"), "branch only\n", "utf8");
  runGit(repoA, ["add", "."]);
  runGit(repoA, ["commit", "-m", "feat: branch commit"]);
  runGit(repoA, ["checkout", "main"]);

  const writeSession = (dir, title, content) => {
    writeFileSync(
      path.join(dir, "transcript.jsonl"),
      [
        JSON.stringify({ type: "USER_INPUT", source: "USER", status: "DONE", cwd: repoA, content: title }),
        JSON.stringify({ type: "PLANNER_RESPONSE", status: "DONE", content }),
      ].join("\n") + "\n",
      "utf8"
    );
  };
  writeSession(agLogsA, "Session A", `Check image [shot.png](${pngPath.replace(/\\/g, "/")}) and [note-a.md](${path.join(repoA, "note-a.md").replace(/\\/g, "/")}).`);
  writeSession(agLogsA2, "Session A2", `Same repo session [note-b.md](${path.join(repoA, "note-b.md").replace(/\\/g, "/")}).`);

  const secret = "right-iso-secret";
  const config = createRuntimeConfig({
    cwd: runtimeMeta,
    env: {
      SECRET_KEY: secret,
      CONNECTION_MODE: "tunnel",
      LOCAL_CONTROL_ROOTS: `${repoA}${path.delimiter}${tmpRoot}`,
      ALLOW_AGENTS: "1",
      ALLOW_WRITES: "1",
      ALLOW_SHELL: "1",
      MCP_SERVER_NAME: "RightIsoHost",
    },
  });
  const auth = createAuthService({ config });
  const audit = createAuditLogger({ auditDir: config.state.auditDir });
  const hub = createAgentHub({
    baseDir: config.state.artifactDir,
    homeDir: home,
    defaultCwd: repoA,
    getAllowedRoots: () => [tmpRoot],
    resolveAllowedCwd: async (p) => p || repoA,
    audit: async () => {},
    providers: new Map([
      ["antigravity", { probe: () => ({ engine: "antigravity", installed: true, available: true, running: true, supportsPush: true, foregroundPush: true }) }],
    ]),
  });
  const router = createUiRouter({ config, auth, audit, agentHub: hub, homeDir: home, dbPath: "" });
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url || "/", "http://127.0.0.1");
    void router.handle(req, res, u);
  });
  srv.on("upgrade", (req, socket, head) => router.handleUpgrade(req, socket, head));
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const browser = await launchRequiredChromium(t, pw);
  t.after(async () => {
    await browser.close().catch(() => {});
    router.close();
    await hub.close();
    srv.closeAllConnections?.();
    await new Promise((r) => srv.close(r));
    rmSync(tmpRoot, { recursive: true, force: true });
  });

  const origin = `http://127.0.0.1:${srv.address().port}`;
  const loginRes = await fetch(`${origin}/api/ui/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ key: secret }),
  });
  assert.equal(loginRes.status, 200);
  const cookiePair = (loginRes.headers.get("set-cookie") || "").split(";", 1)[0];
  const eqIdx = cookiePair.indexOf("=");
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.addCookies([{ name: cookiePair.slice(0, eqIdx), value: cookiePair.slice(eqIdx + 1), url: `${origin}/` }]);
  const page = await ctx.newPage();
  const consoleErrors = [];
  page.on("pageerror", (err) => consoleErrors.push(String(err)));
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });

  const urlA = `${origin}/remote/chat/${encodeURIComponent(config.state.deviceId)}/antigravity/session/${sidA}`;
  await page.goto(urlA, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#detail-header-region", { timeout: 10000 });
  await page.evaluate(() => {
    localStorage.setItem("lmcp_ui_lang", "zh");
    localStorage.setItem("lmcp_ui_right_open", "0");
    localStorage.setItem("lmcp_ui_right_tab", "files");
  });
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForSelector(`[data-action="open-file-link"]`, { timeout: 10000 });

  // 1. Direct preview of shot.png from Session A (even though lmcp_ui_right_tab was "files")
  // MUST NOT spawn a phantom panel:files tab on the left!
  await page.locator(`[data-action="open-file-link"]`).first().click();
  await page.waitForSelector('#cockpit-body.right-panel-open', { timeout: 10000 });
  await page.waitForSelector('#right-pane-region .right-tab-item.is-file-tab', { timeout: 10000 });
  const tabsAfterDirectImg = await page.evaluate(() =>
    Array.from(document.querySelectorAll("#right-pane-region .right-tab-item")).map((el) => el.dataset.tabId || "")
  );
  assert.equal(
    tabsAfterDirectImg.some((id) => id === "panel:files" || id.startsWith("files:")),
    false,
    `Direct image preview must NOT create a files list tab on the left, got: ${JSON.stringify(tabsAfterDirectImg)}`
  );
  assert.equal(tabsAfterDirectImg.length, 1, `Expected exactly 1 tab (shot.png), got: ${JSON.stringify(tabsAfterDirectImg)}`);

  // 2. Also open Git panel in Session A and preview feat/iso-branch
  await page.locator('[data-action="open-right-launcher"]').click();
  await page.waitForSelector('#wb-launcher-list [data-tab="diff"]', { timeout: 10000 });
  await page.locator('#wb-launcher-list [data-tab="diff"]').click();
  await page.waitForSelector(".wb-git-subtabs", { timeout: 10000 });
  await page.locator('[data-action="diff-set-section"][data-section="branches"]').click();
  await page.waitForSelector('.wb-git-branch-row[data-ref="feat/iso-branch"]', { timeout: 10000 });
  await page.locator('.wb-git-branch-row[data-ref="feat/iso-branch"]').click();
  await page.waitForSelector(".wb-git-preview-banner", { timeout: 10000 });

  // 3. Switch to Session A2 (SAME repo!) -> right panel MUST be closed & completely isolated
  await page.locator(`.session-item[data-id="antigravity:${sidA2}"]`).click();
  await page.waitForFunction(
    () => !document.getElementById("cockpit-body")?.classList.contains("right-panel-open"),
    { timeout: 10000 }
  );

  // Open right panel in Session A2 -> must be a completely fresh launcher, NOT Session A's tabs!
  await page.locator('.detail-header-actions [data-action="toggle-right-panel"]').click();
  await page.waitForSelector("#right-pane-region .wb-launcher", { timeout: 10000 });
  const tabsInA2 = await page.evaluate(() =>
    Array.from(document.querySelectorAll("#right-pane-region .right-tab-item")).map((el) => el.dataset.tabId || "")
  );
  assert.deepEqual(tabsInA2, [], `Session A2 must start with zero inherited right tabs, got: ${JSON.stringify(tabsInA2)}`);

  // Open Diff in Session A2 -> must be on clean HEAD (main), NOT Session A's feat/iso-branch preview!
  await page.locator('#wb-launcher-list [data-tab="diff"]').click();
  await page.waitForSelector(".wb-git-subtabs", { timeout: 10000 });
  assert.equal(
    await page.locator(".wb-git-preview-banner").count(),
    0,
    "Session A2 diff panel must NOT inherit Session A's branch preview"
  );

  // 4. Switch back to Session A -> MUST restore Session A's exact right panel (open, shot.png tab + diff feat/iso-branch preview)
  await page.locator(`.session-item[data-id="antigravity:${sidA}"]`).click();
  await page.waitForSelector("#cockpit-body.right-panel-open", { timeout: 10000 });
  await page.waitForSelector(".wb-git-preview-banner", { timeout: 10000 });
  const tabsBackInA = await page.evaluate(() =>
    Array.from(document.querySelectorAll("#right-pane-region .right-tab-item")).map((el) => el.dataset.tabId || "")
  );
  assert.ok(
    tabsBackInA.some((id) => id.includes("shot.png")),
    `Switching back to Session A must restore shot.png tab, got: ${JSON.stringify(tabsBackInA)}`
  );
  assert.ok(
    tabsBackInA.includes("panel:diff"),
    `Switching back to Session A must restore panel:diff tab, got: ${JSON.stringify(tabsBackInA)}`
  );
  assert.equal(
    tabsBackInA.some((id) => id === "panel:files" || id.startsWith("files:")),
    false,
    `Session A must still have no phantom files list tab, got: ${JSON.stringify(tabsBackInA)}`
  );

  assert.deepEqual(consoleErrors, [], `Unexpected console errors: ${consoleErrors.join(" | ")}`);
});
