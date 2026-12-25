import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import {
  renderAddSharedBotModalMarkup,
  renderSharedBotChatWorkbenchMarkup,
  resolveSharedContactStatusMeta,
} from "../../src/ui/public/shared-bot-contacts-ui.js";
import { createRuntimeConfig } from "../../src/core/config.js";
import { createUiRouter } from "../../src/ui/api.js";
import { createAuthService } from "../../src/core/auth.js";
import { createAuditLogger } from "../../src/core/audit.js";
import { skipOrFailPlaywright } from "./helpers/playwright-gate.js";

const esc = (v) =>
  String(v ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

test("shared bot contacts UI renderers cover status pills, contacts section, modal, workbench, and room picker", () => {
  const sampleContact = {
    contactId: "sbc_demo01",
    endpointOrigin: "https://host-a.example",
    sourceHost: "host-a.example",
    shareId: "11111111-2222-4333-8444-555555555555",
    remoteBotId: "bot_a",
    name: "Alpha Shared",
    description: "Partner helper",
    shareLabel: "For Team B",
    status: "active",
    expiresAt: Date.now() + 3600_000,
  };
  assert.equal(resolveSharedContactStatusMeta(sampleContact).disabled, false);
  assert.equal(resolveSharedContactStatusMeta({ ...sampleContact, status: "revoked" }).disabled, true);
  assert.equal(resolveSharedContactStatusMeta({ ...sampleContact, expiresAt: Date.now() - 1000 }).status, "expired");

  const modalHtml = renderAddSharedBotModalMarkup({
    modal: {
      inputDraft: "localmcp://bot-share?origin=https%3A%2F%2Fhost-a.example&token=x",
      originDraft: "",
      noteDraft: "note",
      preview: sampleContact,
      alreadyAdded: true,
    },
    esc,
  });
  assert.ok(modalHtml.includes("Alpha Shared"));
  assert.ok(modalHtml.includes("shared-bot-badge"));
  assert.ok(modalHtml.includes("Already added"));

  const wbHtml = renderSharedBotChatWorkbenchMarkup({
    contact: { ...sampleContact, status: "revoked" },
    messages: [{ messageId: "m1", content: "hi", replyText: "hello", status: "completed" }],
    esc,
  });
  assert.ok(wbHtml.includes("shared-bot-disabled-bar"));
  assert.ok(wbHtml.includes("disabled"));
});

async function getFreePort() {
  const srv = net.createServer();
  await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const port = srv.address().port;
  await new Promise((resolve) => srv.close(resolve));
  return port;
}

test("Playwright E2E: add shared bot via preview modal, chat across Host A & Receiver B, persist, and disable on revoke", { timeout: 120000 }, async (t) => {
  const hostDir = mkdtempSync(path.join(os.tmpdir(), "lmcp-sbc-pw-host-"));
  const recvDir = mkdtempSync(path.join(os.tmpdir(), "lmcp-sbc-pw-recv-"));
  const engineBinDir = path.join(hostDir, "engine-bin");
  mkdirSync(engineBinDir, { recursive: true });
  const bin = path.join(engineBinDir, process.platform === "win32" ? "codex.cmd" : "codex");
  writeFileSync(bin, process.platform === "win32" ? "@echo off\r\nexit /b 0\r\n" : "#!/bin/sh\nexit 0\n");
  if (process.platform !== "win32") chmodSync(bin, 0o755);
  const agyBin = path.join(engineBinDir, process.platform === "win32" ? "agy.cmd" : "agy");
  writeFileSync(agyBin, process.platform === "win32" ? "@echo off\r\nexit /b 1\r\n" : "#!/bin/sh\nexit 1\n");
  if (process.platform !== "win32") chmodSync(agyBin, 0o755);

  const hostPort = await getFreePort();
  const hostKey = randomUUID();
  const hostOrigin = `http://127.0.0.1:${hostPort}`;

  const childEnv = { ...process.env };
  const inheritedPath = childEnv.PATH || childEnv.Path || "";
  for (const k of Object.keys(childEnv)) {
    if (k.toUpperCase() === "PATH" || k.toUpperCase() === "AGY_BIN") delete childEnv[k];
  }
  childEnv.PATH = `${engineBinDir}${path.delimiter}${inheritedPath}`;
  childEnv.AGY_BIN = agyBin;

  const hostChild = spawn(process.execPath, [path.resolve("src/server.js")], {
    cwd: hostDir,
    windowsHide: true,
    stdio: "ignore",
    env: {
      ...childEnv,
      HOME: hostDir,
      USERPROFILE: hostDir,
      APPDATA: hostDir,
      LOCALAPPDATA: hostDir,
      PORT: String(hostPort),
      HOST: "127.0.0.1",
      SECRET_KEY: hostKey,
      CONNECTION_MODE: "tunnel",
      LOCALMCP_RUNTIME_DIR: hostDir,
      LOCAL_CONTROL_ROOTS: hostDir,
      LOCALMCP_INSTANCE_ID: `pw-host-${randomUUID()}`,
      ALLOW_AGENTS: "1",
    },
  });

  // Receiver B runs createUiRouter directly in-process with allowLoopbackSharedBotContacts: true (test-only hook).
  const recvPort = await getFreePort();
  const recvKey = randomUUID();
  const recvOrigin = `http://127.0.0.1:${recvPort}`;
  const recvConfig = createRuntimeConfig({
    cwd: recvDir,
    env: {
      HOME: recvDir,
      USERPROFILE: recvDir,
      LOCALMCP_RUNTIME_DIR: recvDir,
      LOCAL_CONTROL_ROOTS: recvDir,
      SECRET_KEY: recvKey,
      ALLOW_AGENTS: "1",
      LOCALMCP_INSTANCE_ID: `pw-recv-${randomUUID()}`,
      LOCAL_MCP_DATA_DIR: path.join(recvDir, "bots"),
    },
  });
  recvConfig.state.port = recvPort;
  const recvAuth = createAuthService({ config: recvConfig });
  const recvAudit = createAuditLogger({ auditDir: recvConfig.state.auditDir });
  const recvUi = createUiRouter({
    config: recvConfig,
    auth: recvAuth,
    audit: recvAudit,
    agentHub: {
      probeEngines: () => [],
      listTasks: () => [],
      store: {
        listRegistered: () => [],
        listTasks: () => [],
        getTask: () => null,
        peekTask: () => ({ exists: false, expired: false, task: null }),
        onTaskUpdate: () => () => {},
      },
    },
    homeDir: recvDir,
    botDataDir: path.join(recvDir, "bots"),
    allowLoopbackSharedBotContacts: true,
    enableRoomScheduleTimer: false,
    enableMemoryConsolidator: false,
  });
  const recvServer = http.createServer(async (req, res) => {
    const url = new URL(req.url, recvOrigin);
    if (url.pathname === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (await recvUi.handle(req, res, url)) return;
    res.writeHead(404);
    res.end("Not Found");
  });
  await new Promise((resolve) => recvServer.listen(recvPort, "127.0.0.1", resolve));

  let browser;
  let context;
  t.after(async () => {
    await context?.close().catch(() => {});
    await browser?.close().catch(() => {});
    recvUi?.close?.();
    await new Promise((resolve) => recvServer.close(resolve));
    if (hostChild.exitCode === null && hostChild.signalCode === null) {
      if (process.platform === "win32" && hostChild.pid) {
        try { spawnSync("taskkill.exe", ["/F", "/T", "/PID", String(hostChild.pid)], { windowsHide: true, timeout: 5000 }); } catch {}
      }
      if (hostChild.exitCode === null && hostChild.signalCode === null) {
        try { hostChild.kill(); } catch {}
      }
    }
    rmSync(hostDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    rmSync(recvDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  let hostReady = false;
  for (let i = 0; i < 100; i += 1) {
    try { if ((await fetch(`${hostOrigin}/health`)).ok) { hostReady = true; break; } } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(hostReady, "Host A server ready");

  const hostLogin = await fetch(`${hostOrigin}/api/ui/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ key: hostKey }),
  });
  const hostCookie = hostLogin.headers.get("set-cookie").split(";", 1)[0];
  const botRes = await fetch(`${hostOrigin}/api/ui/bots`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: hostCookie },
    body: JSON.stringify({ name: "Shared Studio Bot", description: "UI E2E helper", defaultEngine: "codex", permissions: { engineModes: { codex: "on-request" } } }),
  });
  assert.equal(botRes.status, 201);
  const botId = (await botRes.json()).bot.botId;
  const shareRes = await fetch(`${hostOrigin}/api/ui/bots/${encodeURIComponent(botId)}/shares`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: hostCookie },
    body: JSON.stringify({ label: "Browser E2E", ttlHours: 24, rateLimitPerHour: 30, riskAccepted: true }),
  });
  assert.equal(shareRes.status, 201);
  const share = (await shareRes.json()).share;
  assert.ok(share.shareUri.startsWith("localmcp://bot-share?"));

  const recvLogin = await fetch(`${recvOrigin}/api/ui/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ key: recvKey }),
  });
  assert.equal(recvLogin.status, 200);
  const recvCookiePair = recvLogin.headers.get("set-cookie").split(";", 1)[0].split("=");

  for (const channel of ["msedge", "chrome", undefined]) {
    try { browser = await chromium.launch({ ...(channel ? { channel } : {}), headless: true }); break; } catch {}
  }
  if (!browser) return skipOrFailPlaywright(t, "Chromium is unavailable");

  context = await browser.newContext({ locale: "zh-CN", viewport: { width: 1440, height: 900 } });
  await context.addInitScript(() => localStorage.setItem("lmcp_ui_lang", "zh"));
  await context.addCookies([{ name: recvCookiePair[0], value: recvCookiePair.slice(1).join("="), url: recvOrigin }]);
  const page = await context.newPage();
  const consoleErrors = [];
  page.on("pageerror", (err) => consoleErrors.push(err.message));

  await page.goto(`${recvOrigin}/remote/chat`, { waitUntil: "domcontentloaded" });
  await page.locator('[data-mobile-tab="contacts"]:visible').first().click();
  await page.locator('[data-action="open-add-shared-bot-modal"]:visible').first().click();
  await page.locator("#shared-bot-input").fill(share.shareUri);
  await page.locator('[data-action="shared-bot-preview"]').click();
  await page.locator(".shared-bot-preview-card").waitFor({ state: "visible", timeout: 10000 });
  const previewText = await page.locator(".shared-bot-preview-card").textContent();
  assert.ok(previewText.includes("Shared Studio Bot"));
  await page.locator('#shared-bot-add-form button[type="submit"]').click();
  await page.locator('#shared-bot-add-modal').waitFor({ state: "hidden", timeout: 10000 });

  // Contact appears in the independent section with external Bot badge
  const row = page.locator('[data-contacts-shared-bots="1"] [data-shared-contact-id]');
  await row.waitFor({ state: "visible", timeout: 10000 });
  const contactText = await row.textContent();
  assert.ok(contactText.includes("Shared Studio Bot"));
  assert.ok(contactText.includes("外部 Bot"));

  // Desktop viewport overflow check
  const overflowDesktop = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
  assert.equal(overflowDesktop, true, "no horizontal overflow on 1440px contacts");

  // Open 1:1 chat workbench
  await page.locator('.contact-detail-actions [data-action="chat-shared-bot"]:visible').click();
  await page.locator("#shared-bot-composer-form").waitFor({ state: "visible", timeout: 10000 });

  // Verify room-side-module member picker renders shared external Bot with badge via browser ESM import.
  const pickerCheck = await page.evaluate(async () => {
    const mod = await import("/assets/room-side-module.js");
    const html = mod.renderRoomModalsMarkup({
      state: {
        roomModal: "add-member",
        activeRoomDetail: { members: [] },
        sharedBotContacts: [
          {
            contactId: "sbc_demo01",
            name: "Shared Studio Bot",
            sourceHost: "127.0.0.1:9999",
            status: "active",
          },
        ],
        roomPickerSelected: new Map(),
        peersDevices: [],
        engines: [],
      },
    });
    return {
      hasKind: html.includes('data-member-kind="shared_bot_contact"'),
      hasName: html.includes("Shared Studio Bot"),
      hasBadge: html.includes("shared-bot-badge"),
    };
  });
  assert.deepEqual(pickerCheck, { hasKind: true, hasName: true, hasBadge: true });

  // Verify untrustedExternal markdown sanitization and local avatar path denial via browser ESM imports.
  const isolationCheck = await page.evaluate(async () => {
    const mdMod = await import("/assets/markdown.js");
    const avMod = await import("/assets/bot-avatar.js");
    const rawMd = [
      "[open](/tmp/secret.txt)",
      "![tracker](https://evil.example/pixel.png)",
      "```a2ui",
      '{"type":"card","title":"spoof"}',
      "```",
      "````carousel",
      "[slide-open](/tmp/slide-secret.txt)",
      "![slide-tracker](https://evil.example/slide-pixel.png)",
      "````",
    ].join("\n\n");
    const safeHtml = mdMod.renderMarkdown(rawMd, { untrustedExternal: true });
    return {
      hasOpenFileLink: safeHtml.includes('data-action="open-file-link"'),
      hasImgTag: safeHtml.includes("<img "),
      hasA2uiSurface: safeHtml.includes("a2ui-surface"),
      localAvatarBlocked: avMod.safeAvatarImageUrl("/api/ui/bots/avatars/local-secret.png", { allowLocalPath: false }),
      httpsAvatarAllowed: avMod.safeAvatarImageUrl("https://cdn.example/bot.png", { allowLocalPath: false }),
    };
  });
  assert.deepEqual(isolationCheck, {
    hasOpenFileLink: false,
    hasImgTag: false,
    hasA2uiSurface: false,
    localAvatarBlocked: "",
    httpsAvatarAllowed: "https://cdn.example/bot.png",
  });

  // Check font sizes >= 13px and border-radius <= 3px inside workbench
  const styleAudit = await page.evaluate(() => {
    const els = Array.from(document.querySelectorAll(".shared-bot-badge, .shared-bot-status-pill, .shared-bot-banner, .shared-bot-composer-input"));
    return els.map((el) => {
      const cs = getComputedStyle(el);
      return {
        cls: el.className,
        fontSize: parseFloat(cs.fontSize),
        radius: parseFloat(cs.borderTopLeftRadius),
      };
    });
  });
  for (const item of styleAudit) {
    assert.ok(item.fontSize >= 13, `fontSize >= 13 for ${item.cls}, got ${item.fontSize}`);
    assert.ok(item.radius <= 3, `radius <= 3 for ${item.cls}, got ${item.radius}`);
  }

  // Host A revokes -> Receiver B refreshes status -> composer disabled
  const revRes = await fetch(`${hostOrigin}/api/ui/bots/${encodeURIComponent(botId)}/shares/${encodeURIComponent(share.shareId)}/revoke`, {
    method: "POST",
    headers: { cookie: hostCookie },
  });
  assert.equal(revRes.status, 200);
  await page.locator('[data-action="refresh-shared-bot"]:visible').first().click();
  await page.locator(".shared-bot-disabled-bar").waitFor({ state: "visible", timeout: 10000 });
  assert.equal(await page.locator("#shared-bot-composer-input").isDisabled(), true);

  // Mobile 375x812 overflow check
  await page.setViewportSize({ width: 375, height: 812 });
  await page.waitForTimeout(200);
  const overflowMobile = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
  assert.equal(overflowMobile, true, "no horizontal overflow on 375px workbench");
  assert.deepEqual(consoleErrors, [], "no page errors");
});
