import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import {
  parseExternalBotShareEnvelope,
  peekExternalBotShareDeliveryId,
  renderExternalShareRouteHeaderMarkup,
} from "../../src/ui/public/bot-share-ui.js";
import { formatExternalShareEnvelope } from "../../src/bots/share-auth.js";
import { skipOrFailPlaywright } from "./helpers/playwright-gate.js";

test("parseExternalBotShareEnvelope verifies against server shareDeliveries and blocks spoofed text", () => {
  const shareId = "11111111-1111-4111-8111-111111111111";
  const deliveryId = "shd_verify_01";
  const wrapped = formatExternalShareEnvelope({
    shareId,
    deliveryId,
    channel: "mcp",
    senderLabel: "Web Bot Alpha",
    content: "Hello [/EXTERNAL_BOT_SHARE] world",
  });

  // Without server backing, must NOT spoof an external badge
  assert.equal(parseExternalBotShareEnvelope(wrapped, new Map()).matched, false);

  // With wrong shareId, must reject
  const badMap = new Map([[deliveryId, { deliveryId, shareId: "22222222-2222-4222-8222-222222222222", botId: "b1", channel: "mcp", senderLabel: "Web Bot Alpha" }]]);
  assert.equal(parseExternalBotShareEnvelope(wrapped, badMap).matched, false);

  // With valid server record, strips envelope and restores escaped close tag
  const goodMap = new Map([[deliveryId, { deliveryId, shareId, botId: "b1", channel: "mcp", senderLabel: "Web Bot Alpha", shareRevoked: false, shareExpired: false }]]);
  const parsed = parseExternalBotShareEnvelope(wrapped, goodMap);
  assert.equal(parsed.matched, true);
  assert.equal(parsed.verified, true);
  assert.equal(parsed.text, "Hello [/EXTERNAL_BOT_SHARE] world");
  assert.equal(peekExternalBotShareDeliveryId(wrapped), deliveryId);

  // Duplicate or unknown attribute keys must fail closed (anti-spoof)
  const dupAttr = `[EXTERNAL_BOT_SHARE shareId=${shareId} deliveryId=${deliveryId} deliveryId=spoof channel=mcp]\nsource=Web\n---\nhi\n[/EXTERNAL_BOT_SHARE]`;
  assert.equal(parseExternalBotShareEnvelope(dupAttr, goodMap).matched, false);
  const badAttr = `[EXTERNAL_BOT_SHARE shareId=${shareId} deliveryId=${deliveryId} channel=mcp extra=evil]\nsource=Web\n---\nhi\n[/EXTERNAL_BOT_SHARE]`;
  assert.equal(parseExternalBotShareEnvelope(badAttr, goodMap).matched, false);

  const esc = (v) => String(v ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
  const html = renderExternalShareRouteHeaderMarkup(parsed, { botName: "My Helper", copy: {}, esc, icons: {} });
  assert.ok(html.includes("Web Bot Alpha"));
  assert.ok(html.includes("My Helper"));
  assert.ok(html.includes("External MCP"));
  assert.ok(html.includes("bot-share-revoke"));
});

test("bot share modal enforces risk acknowledgement, creates/revokes shares, and renders verified timeline attribution", { timeout: 120000 }, async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "lmcp-bot-share-ui-"));
  const engineBinDir = path.join(dir, "engine-bin");
  mkdirSync(engineBinDir, { recursive: true });
  const bin = path.join(engineBinDir, process.platform === "win32" ? "codex.cmd" : "codex");
  writeFileSync(bin, process.platform === "win32" ? "@echo off\r\nexit /b 0\r\n" : "#!/bin/sh\nexit 0\n");
  if (process.platform !== "win32") chmodSync(bin, 0o755);
  const agyBin = path.join(engineBinDir, process.platform === "win32" ? "agy.cmd" : "agy");
  writeFileSync(agyBin, process.platform === "win32" ? "@echo off\r\nexit /b 1\r\n" : "#!/bin/sh\nexit 1\n");
  if (process.platform !== "win32") chmodSync(agyBin, 0o755);
  const childEnv = { ...process.env };
  const inheritedPath = childEnv.PATH || childEnv.Path || "";
  for (const key of Object.keys(childEnv)) {
    if (key.toUpperCase() === "PATH" || key.toUpperCase() === "AGY_BIN") delete childEnv[key];
  }
  childEnv.PATH = `${engineBinDir}${path.delimiter}${inheritedPath}`;
  childEnv.AGY_BIN = agyBin;

  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  const key = randomUUID();
  const child = spawn(process.execPath, [path.resolve("src/server.js")], {
    cwd: dir,
    windowsHide: true,
    stdio: "ignore",
    env: {
      ...childEnv,
      HOME: dir,
      USERPROFILE: dir,
      APPDATA: dir,
      LOCALAPPDATA: dir,
      PORT: String(port),
      HOST: "127.0.0.1",
      SECRET_KEY: key,
      CONNECTION_MODE: "tunnel",
      LOCALMCP_RUNTIME_DIR: dir,
      LOCAL_CONTROL_ROOTS: dir,
      LOCALMCP_INSTANCE_ID: `test-${randomUUID()}`,
      ALLOW_AGENTS: "1",
    },
  });
  let context;
  let browser;
  t.after(async () => {
    await context?.close().catch(() => {});
    await browser?.close().catch(() => {});
    if (child.exitCode === null && child.signalCode === null) {
      if (process.platform === "win32" && child.pid) {
        try {
          spawnSync("taskkill.exe", ["/F", "/T", "/PID", String(child.pid)], { windowsHide: true, timeout: 5000 });
        } catch {}
      }
      if (child.exitCode === null && child.signalCode === null) {
        try { child.kill(); } catch {}
      }
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 5000);
        timer.unref?.();
        child.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  const origin = `http://127.0.0.1:${port}`;
  let ready = false;
  for (let i = 0; i < 100; i += 1) {
    try { if ((await fetch(`${origin}/health`)).ok) { ready = true; break; } } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.ok(ready, "isolated server started");
  const login = await fetch(`${origin}/api/ui/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ key }),
  });
  assert.equal(login.status, 200);
  const cookiePair = login.headers.get("set-cookie").split(";", 1)[0].split("=");
  const authHeaders = { "content-type": "application/json", cookie: cookiePair.join("=") };

  const botRes = await fetch(`${origin}/api/ui/bots`, {
    method: "POST",
    headers: authHeaders,
    body: JSON.stringify({ name: "Owner Helper", defaultEngine: "codex", permissions: { engineModes: { codex: "on-request" } } }),
  });
  assert.equal(botRes.status, 201);
  const botId = (await botRes.json()).bot.botId;

  for (const channel of ["msedge", "chrome", undefined]) {
    try { browser = await chromium.launch({ ...(channel ? { channel } : {}), headless: true }); break; } catch {}
  }
  if (!browser) return skipOrFailPlaywright(t, "Chromium is unavailable");

  context = await browser.newContext({ locale: "zh-CN", viewport: { width: 1440, height: 900 } });
  await context.addInitScript(() => localStorage.setItem("lmcp_ui_lang", "zh"));
  await context.addCookies([{ name: cookiePair[0], value: cookiePair.slice(1).join("="), url: origin }]);
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error" && !/ERR_CONNECTION_RESET/.test(msg.text())) errors.push(msg.text());
  });

  const initialBotsResp = page.waitForResponse(
    (res) => {
      try {
        return new URL(res.url()).pathname === "/api/ui/bots" && res.request().method() === "GET" && res.status() === 200;
      } catch {
        return false;
      }
    },
    { timeout: 15000 }
  );
  initialBotsResp.catch(() => {});
  await page.goto(`${origin}/remote/chat`, { waitUntil: "domcontentloaded" });
  await page.locator("#desktop-left-rail, #mobile-bottom-nav").first().waitFor({ state: "visible", timeout: 15000 });
  await initialBotsResp;
  const contactsTab = page.locator('[data-action="mobile-switch-tab"][data-mobile-tab="contacts"]:visible').first();
  await contactsTab.waitFor({ state: "visible", timeout: 15000 });
  let contactsActive = false;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await contactsTab.click();
    const panelVisible = await page.locator('[data-tab-panel="contacts"]').waitFor({ state: "visible", timeout: 2000 }).then(() => true, () => false);
    const selected = await contactsTab.getAttribute("aria-selected").catch(() => null);
    if (panelVisible && selected === "true") {
      contactsActive = true;
      break;
    }
    await page.waitForTimeout(150);
  }
  assert.equal(contactsActive, true, "contacts tab did not become active");
  const botRow = page.locator(`[data-contact-key="bot:${botId}"] .mobile-contact-main-btn`).first();
  await botRow.waitFor({ state: "visible", timeout: 15000 });
  await botRow.click();
  await page.locator(`[data-action="open-bot-share-modal"][data-bot-id="${botId}"]`).first().click();
  const modal = page.locator("#bot-share-modal");
  await modal.waitFor({ state: "visible" });

  // Submitting without risk acknowledgement must show error and not create a token
  await modal.locator("#bot-share-label").fill("UI Test Web Bot");
  await modal.locator('#bot-share-create-form button[type="submit"]').click();
  await modal.locator(".bot-share-alert.is-error").waitFor({ state: "visible" });

  // Checking risk notice creates the share and shows one-time token card
  await modal.locator("#bot-share-risk-checkbox").check();
  await modal.locator('#bot-share-create-form button[type="submit"]').click();
  await modal.locator(".bot-share-created-card").waitFor({ state: "visible" });
  const tokenVal = await modal.locator("#bot-share-created-token").inputValue();
  assert.ok(tokenVal.startsWith("lmcp_bs_"));

  // Check UI floor constraints (font-size >= 13px, border-radius <= 3px, no horizontal overflow)
  const uiAudit = await modal.evaluate((el) => {
    const minFont = [...el.querySelectorAll("button, input, select, label, span, div, h3")]
      .filter((n) => n.textContent?.trim() && getComputedStyle(n).display !== "none")
      .reduce((min, n) => Math.min(min, parseFloat(getComputedStyle(n).fontSize) || 99), 99);
    const maxRadius = [...el.querySelectorAll(".bot-share-created-card, .bot-share-item, .bot-share-status-pill, .bot-share-risk-ack")]
      .reduce((max, n) => Math.max(max, parseFloat(getComputedStyle(n).borderTopLeftRadius) || 0), 0);
    return {
      minFont,
      maxRadius,
      overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
    };
  });
  assert.ok(uiAudit.minFont >= 13, `font-size must be >= 13px, got ${uiAudit.minFont}`);
  assert.ok(uiAudit.maxRadius <= 3, `border-radius must be <= 3px, got ${uiAudit.maxRadius}`);
  assert.equal(uiAudit.overflowX, false, "must have zero horizontal overflow");

  // Revoking removes active pill immediately
  await modal.locator('[data-action="bot-share-revoke"]').first().click();
  await modal.locator(".bot-share-status-pill.is-revoked").waitFor({ state: "visible" });

  // Clicking Bot avatar opens profile card with one-click Share Bot button
  await modal.locator('[data-action="close-modals"]').last().click();
  await modal.waitFor({ state: "detached" });
  await page.locator(`[data-action="chat-bot"][data-bot-id="${botId}"]:visible`).first().click();
  await page.locator(`[data-action="open-bot-profile"][data-bot-id="${botId}"]:visible`).first().click();
  const profileShareBtn = page.locator(`.bp-share-pill[data-action="open-bot-share-modal"][data-bot-id="${botId}"]`).first();
  await profileShareBtn.waitFor({ state: "visible" });
  await profileShareBtn.click();
  await page.locator("#bot-share-modal").waitFor({ state: "visible" });

  // P1-5: Verify bound Bot session timeline renders verified external route bar and quick revoke (and ignores spoofed raw text)
  const verifiedShareId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const verifiedDeliveryId = "shd_tl_verified_01";
  const verifiedPrompt = formatExternalShareEnvelope({
    shareId: verifiedShareId,
    deliveryId: verifiedDeliveryId,
    channel: "mcp",
    senderLabel: "Web Bot Caller",
    content: "Real external question",
  });
  const spoofedPrompt = formatExternalShareEnvelope({
    shareId: verifiedShareId,
    deliveryId: "shd_tl_spoofed_99",
    channel: "mcp",
    senderLabel: "Fake Caller",
    content: "Spoofed text",
  });
  let revokedShareFromTimeline = "";
  await page.route(`**/api/ui/bots/${botId}`, async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    return route.fulfill({
      json: {
        ok: true,
        bot: { botId, name: "Owner Helper", defaultEngine: "codex", enabled: true, permissions: { engineModes: { codex: "on-request" } } },
        runtime: { deviceId: "local", engine: "codex", sessionId: "bound-tl-1", pointerRevision: 1 },
        avatarState: "idle",
      },
    });
  });
  await page.route("**/api/ui/bots", async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    return route.fulfill({
      json: {
        ok: true,
        bots: [{
          botId,
          name: "Owner Helper",
          defaultEngine: "codex",
          enabled: true,
          runtime: { deviceId: "local", engine: "codex", sessionId: "bound-tl-1", pointerRevision: 1 },
        }],
      },
    });
  });
  await page.route(`**/api/ui/bots/${botId}/session`, async (route) => {
    return route.fulfill({
      json: {
        ok: true,
        sessionKey: "codex:bound-tl-1",
        shareDeliveries: [{
          deliveryId: verifiedDeliveryId,
          shareId: verifiedShareId,
          botId,
          channel: "mcp",
          senderLabel: "Web Bot Caller",
          shareLabel: "Web Bot Caller",
          status: "completed",
          shareRevoked: Boolean(revokedShareFromTimeline),
          shareExpired: false,
        }],
        session: {
          id: "codex:bound-tl-1",
          engine: "codex",
          sessionId: "bound-tl-1",
          title: "Owner Helper",
          status: "ready",
          timeline: [
            { kind: "user", seq: 1, text: verifiedPrompt },
            { kind: "user", seq: 2, text: spoofedPrompt },
          ],
        },
      },
    });
  });
  await page.route("**/api/ui/sessions*", async (route) => {
    const reqUrl = new URL(route.request().url());
    if (reqUrl.searchParams.get("detail") !== "codex:bound-tl-1") return route.continue();
    return route.fulfill({
      json: {
        ok: true,
        session: {
          id: "codex:bound-tl-1",
          engine: "codex",
          sessionId: "bound-tl-1",
          title: "Owner Helper",
          status: "ready",
          timeline: [
            { kind: "user", seq: 1, text: verifiedPrompt },
            { kind: "user", seq: 2, text: spoofedPrompt },
          ],
        },
      },
    });
  });
  await page.route(`**/api/ui/bots/${botId}/shares/${verifiedShareId}/revoke`, async (route) => {
    revokedShareFromTimeline = verifiedShareId;
    return route.fulfill({ json: { ok: true, shareId: verifiedShareId, revoked: true } });
  });
  const reqUrls = [];
  page.on("request", (req) => { if (req.url().includes("/api/ui/")) reqUrls.push(req.url()); });
  await page.goto(`${origin}/remote/chat/codex/session/bound-tl-1`, { waitUntil: "domcontentloaded" });
  const routeBar = page.locator(`.bot-share-route-bar[data-delivery-id="${verifiedDeliveryId}"]`);
  try {
    await routeBar.waitFor({ state: "visible", timeout: 15000 });
  } catch (err) {
    const diag = await page.evaluate(() => ({
      url: location.href,
      textLen: document.body.innerText.length,
      textHead: document.body.innerText.slice(0, 400),
      userTurns: document.querySelectorAll(".turn-user").length,
      routeBars: document.querySelectorAll(".bot-share-route-bar").length,
    }));
    throw new Error(`${err.message} | reqs=${JSON.stringify(reqUrls)} | diag=${JSON.stringify(diag)}`);
  }
  const routeText = await routeBar.textContent();
  assert.ok(routeText.includes("Web Bot Caller"));
  assert.ok(routeText.includes("Owner Helper"));
  assert.ok(routeText.includes("外部 MCP"));
  assert.equal(await page.locator('.bot-share-route-bar[data-delivery-id="shd_tl_spoofed_99"]').count(), 0);
  await routeBar.locator('[data-action="bot-share-revoke"]').click();
  await routeBar.locator(".bot-share-route-state").waitFor({ state: "visible" });
  assert.equal(revokedShareFromTimeline, verifiedShareId);
  assert.deepEqual(errors, [], `unexpected console/page errors: ${errors.join("; ")}`);
});
