import { skipOrFailPlaywright } from "./helpers/playwright-gate.js";
import { resolvePythonPlaywrightBin, runPythonAsync } from "./helpers/multidevice-ui-helpers.mjs";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createAgentHub } from "../../src/agents/hub.js";
import { createAuditLogger } from "../../src/core/audit.js";
import { createAuthService } from "../../src/core/auth.js";
import { createRuntimeConfig } from "../../src/core/config.js";
import { createUiRouter } from "../../src/ui/api.js";

test("Web /remote/chat Device Selector progressive disclosure, remote device switching, and UI layout gate (zh/en/ja)", async (t) => {
  const pyBin = resolvePythonPlaywrightBin();
  if (!pyBin) {
    skipOrFailPlaywright(t, "Python playwright package is unavailable in this environment");
    return;
  }

  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "lmcp-p5-web-"));
  const hostHome = path.join(tmpRoot, "host-home");
  const macHome = path.join(tmpRoot, "mac-home");
  const hostRepo = path.join(tmpRoot, "host-repo");
  const macRepo = path.join(tmpRoot, "mac-repo");
  mkdirSync(hostRepo, { recursive: true });
  mkdirSync(macRepo, { recursive: true });
  writeFileSync(path.join(hostRepo, "host_readme.md"), "# Host Repo\n", "utf8");
  writeFileSync(path.join(macRepo, "mac_only_file.ts"), "export const remoteMac = true;\n", "utf8");
  writeFileSync(path.join(macRepo, "preview_demo.html"), "<!doctype html><html><body><h1>MAC_HTML_PREVIEW</h1></body></html>", "utf8");

  const hostSessId = "11111111-1111-4111-8111-aaaaaaaaaaaa";
  const macSessId = "22222222-2222-4222-8222-bbbbbbbbbbbb";
  const alternateSessId = "33333333-3333-4333-8333-cccccccccccc";
  mkdirSync(path.join(hostHome, ".gemini", "antigravity", "brain", hostSessId, ".system_generated", "logs"), { recursive: true });
  writeFileSync(
    path.join(hostHome, ".gemini", "antigravity", "brain", hostSessId, ".system_generated", "logs", "transcript.jsonl"),
    [
      JSON.stringify({ type: "USER_INPUT", source: "USER", status: "DONE", content: "Host Windows session prompt" }),
      JSON.stringify({ type: "PLANNER_RESPONSE", status: "DONE", content: "Host Windows session reply" }),
    ].join("\n") + "\n",
    "utf8"
  );
  mkdirSync(path.join(hostHome, ".gemini", "antigravity", "brain", alternateSessId, ".system_generated", "logs"), { recursive: true });
  writeFileSync(
    path.join(hostHome, ".gemini", "antigravity", "brain", alternateSessId, ".system_generated", "logs", "transcript.jsonl"),
    JSON.stringify({ type: "USER_INPUT", source: "USER", status: "DONE", content: "Alternate host session" }) + "\n",
    "utf8"
  );
  // Same session identifier on remote Mac must not inherit Host draft/attachments/prefetch.
  mkdirSync(path.join(macHome, ".gemini", "antigravity", "brain", hostSessId, ".system_generated", "logs"), { recursive: true });
  writeFileSync(
    path.join(macHome, ".gemini", "antigravity", "brain", hostSessId, ".system_generated", "logs", "transcript.jsonl"),
    JSON.stringify({ type: "USER_INPUT", source: "USER", status: "DONE", content: "Mac same-id session" }) + "\n",
    "utf8"
  );
  mkdirSync(path.join(macHome, ".gemini", "antigravity", "brain", macSessId, ".system_generated", "logs"), { recursive: true });
  writeFileSync(
    path.join(macHome, ".gemini", "antigravity", "brain", macSessId, ".system_generated", "logs", "transcript.jsonl"),
    [
      JSON.stringify({ type: "USER_INPUT", source: "USER", status: "DONE", content: "Remote Mac session prompt" }),
      JSON.stringify({ type: "PLANNER_RESPONSE", status: "DONE", content: "Remote Mac session reply" }),
    ].join("\n") + "\n",
    "utf8"
  );

  const secret = "multidevice-web-secret-123";
  const createNodeRouter = (name, devId, homeDir, repoDir) => {
    const config = createRuntimeConfig({
      cwd: repoDir,
      env: {
        SECRET_KEY: secret,
        CONNECTION_MODE: "tunnel",
        LOCAL_CONTROL_ROOTS: repoDir,
        ALLOW_AGENTS: "1",
        ALLOW_WRITES: "1",
        ALLOW_SHELL: "1",
        MCP_SERVER_NAME: name,
        DEVICE_ID: devId,
      },
    });
    const auth = createAuthService({ config });
    const audit = createAuditLogger({ auditDir: config.state.auditDir });
    const hub = createAgentHub({
      baseDir: config.state.artifactDir,
      homeDir,
      defaultCwd: repoDir,
      getAllowedRoots: () => [repoDir],
      resolveAllowedCwd: async (p) => p || repoDir,
      audit: async () => {},
      providers: new Map(),
    });
    const router = createUiRouter({ config, auth, audit, agentHub: hub, homeDir, dbPath: "" });
    return { router, hub };
  };

  const hostNode = createNodeRouter("Office-Win", "win_host_1", hostHome, hostRepo);
  const macNode = createNodeRouter("Studio-Mac", "mac_peer_2", macHome, macRepo);

  let modeMulti = false;
  let webCalls = { lease: 0, stop: 0, macUiHits: [], chunkStarts: 0, delayedPrefetches: 0 };
  let delayHostPrefetch = false;
  const selfInfo = {
    deviceId: "win_host_1",
    alias: "Office-Win",
    name: "Office-Win",
    hostname: "office-win",
    platform: "win32",
    online: true,
    status: "online",
    transportMode: "local",
    permission: "full",
    isSelf: true,
  };
  let remoteDevices = [
    {
      deviceId: "mac_peer_2",
      alias: "Studio-Mac",
      name: "Studio-Mac",
      hostname: "studio-mac",
      platform: "darwin",
      online: true,
      status: "online",
      transportMode: "direct",
      directLan: true,
      permission: "full",
    },
    {
      deviceId: "linux_wait_3",
      alias: "Lab-Server",
      name: "Lab-Server",
      hostname: "lab-server",
      platform: "linux",
      online: false,
      status: "reconnecting",
      transportMode: "relay",
      permission: "readonly",
    },
  ];
  let discoveryState = {
    active: false,
    nearby: [],
    pendingRequests: [],
  };

  const srv = http.createServer(async (req, res) => {
    const u = new URL(req.url || "/", "http://127.0.0.1");
    if (u.pathname === "/__test/set-mode") {
      modeMulti = u.searchParams.get("multi") === "1";
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, modeMulti }));
      return;
    }
    if (u.pathname === "/__test/prefetch-delay") {
      delayHostPrefetch = u.searchParams.get("enabled") === "1";
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true }));
      return;
    }
    if (
      delayHostPrefetch &&
      u.pathname === "/api/ui/sessions" &&
      u.searchParams.get("prefetch") === "1" &&
      u.searchParams.get("detail") === `antigravity:${hostSessId}`
    ) {
      webCalls.delayedPrefetches += 1;
      await new Promise((resolve) => setTimeout(resolve, 3000));
      if (res.destroyed) return;
    }
    if (u.pathname === "/__test/calls") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(webCalls));
      return;
    }
    if (u.pathname === "/api/ui/attachments/upload/init") {
      req.resume();
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, uploadId: "switch-test", chunkSize: 1024 * 1024, totalChunks: 5 }));
      return;
    }
    if (u.pathname === "/api/ui/attachments/upload/chunk") {
      webCalls.chunkStarts += 1;
      req.resume();
      setTimeout(() => {
        if (!res.destroyed) res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true }));
      }, 3000);
      return;
    }
    if (u.pathname === "/api/ui/peers") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          ok: true,
          self: selfInfo,
          count: modeMulti ? remoteDevices.length : 0,
          devices: modeMulti ? remoteDevices : [],
          isTemporaryTunnel: true,
        })
      );
      return;
    }
    if (u.pathname === "/api/peers") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          ok: true,
          self: { ...selfInfo, isTemporaryTunnel: true },
          isTemporaryTunnel: true,
          tunnelKind: "temporary",
          peers: modeMulti ? remoteDevices : [],
          discovery: discoveryState,
        })
      );
      return;
    }
    if (u.pathname === "/api/peers/discovery/lease" && req.method === "POST") {
      webCalls.lease += 1;
      discoveryState = { ...discoveryState, active: true };
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, ...discoveryState }));
      return;
    }
    if (u.pathname === "/api/peers/discovery/stop" && req.method === "POST") {
      webCalls.stop += 1;
      discoveryState = { active: false, nearby: [], pendingRequests: [] };
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, ...discoveryState }));
      return;
    }
    if (u.pathname.startsWith("/api/peers/mac_peer_2/ui")) {
      const subPath = u.pathname.slice("/api/peers/mac_peer_2/ui".length) || "/";
      const rewritten = `${subPath === "/" ? "/api/ui" : `/api/ui${subPath}`}${u.search}`;
      webCalls.macUiHits.push(subPath);
      const macUrl = new URL(rewritten, "http://127.0.0.1");
      if (subPath === "/shell/list") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            ok: true,
            shells: [{ id: "shell_mac_1", title: "zsh (Studio-Mac)", cwd: macRepo, running: true }],
          })
        );
        return;
      }
      if (subPath === "/shell/output") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true, chunks: [{ seq: 1, data: "mac-studio% uname\nDarwin\n" }], seq: 1 }));
        return;
      }
      await macNode.router.handle(req, res, macUrl);
      return;
    }
    if (u.pathname.startsWith("/api/peers/linux_wait_3/ui")) {
      res.writeHead(503, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "Device waiting to reconnect" }));
      return;
    }
      const handled = await hostNode.router.handle(req, res, u);
      if (!handled && !res.writableEnded) {
        res.writeHead(204).end();
      }
  });

  const trackedSockets = new Set();
  srv.on("connection", (sock) => {
    trackedSockets.add(sock);
    sock.once("close", () => trackedSockets.delete(sock));
  });
  srv.on("upgrade", (req, socket, head) => {
    trackedSockets.add(socket);
    socket.once("close", () => trackedSockets.delete(socket));
    const u = new URL(req.url || "/", "http://127.0.0.1");
    if (u.pathname === "/api/peers/mac_peer_2/ui/ws") {
      const macUrl = new URL(`/api/ui/ws${u.search}`, "http://127.0.0.1");
      macNode.router.handleUpgrade(req, socket, head, macUrl);
      return;
    }
    hostNode.router.handleUpgrade(req, socket, head, u);
  });

  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  t.after(async () => {
    hostNode.router.close();
    macNode.router.close();
    await hostNode.hub.close();
    await macNode.hub.close();
    for (const sock of trackedSockets) {
      try {
        sock.destroy();
      } catch {}
    }
    srv.closeAllConnections?.();
    await Promise.race([
      new Promise((r) => srv.close(r)),
      new Promise((r) => setTimeout(r, 800)),
    ]);
    rmSync(tmpRoot, { recursive: true, force: true });
  });

  const origin = `http://127.0.0.1:${srv.address().port}`;
  const loginRes = await fetch(`${origin}/api/ui/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ key: secret }),
  });
  assert.equal(loginRes.status, 200, "login must succeed");
  const cookiePair = (loginRes.headers.get("set-cookie") || "").split(";", 1)[0];
  assert.ok(cookiePair.includes("="), "login must return session cookie");

  const pyScript = `
import json
import sys
import urllib.request
from playwright.sync_api import sync_playwright

origin = sys.argv[1]
cookie_pair = sys.argv[2]
ck_name, ck_val = cookie_pair.split("=", 1)

def set_mode(multi):
    urllib.request.urlopen(f"{origin}/__test/set-mode?multi={'1' if multi else '0'}", timeout=5).read()

def get_calls():
    return json.loads(urllib.request.urlopen(f"{origin}/__test/calls", timeout=5).read().decode())

with sync_playwright() as p:
    browser = None
    for ch in ("msedge", "chrome", None):
        try:
            browser = p.chromium.launch(channel=ch, headless=True) if ch else p.chromium.launch(headless=True)
            break
        except Exception:
            continue
    if browser is None:
        print("NO_BROWSER")
        sys.exit(0)

    def check_page_gate(page, label):
        rep = page.evaluate("""
        () => {
            const overflow = document.documentElement.scrollWidth - window.innerWidth;
            const badFonts = [];
            const badRadii = [];
            const badWords = ["stun", "hole-punch", "打洞"];
            const jargon = badWords.filter((w) => (document.body.innerText || "").toLowerCase().includes(w));
            for (const el of document.querySelectorAll("body *")) {
                const st = getComputedStyle(el);
                if (st.display === "none" || st.visibility === "hidden" || parseFloat(st.opacity) === 0) continue;
                const rect = el.getBoundingClientRect();
                if (rect.width === 0 || rect.height === 0) continue;
                const hasText = Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.textContent.trim().length > 0);
                if (hasText && parseFloat(st.fontSize) < 12.9) {
                    badFonts.push({ tag: el.tagName, cls: String(el.className), size: st.fontSize });
                }
                const isDot = el.classList.contains("status-dot") || el.classList.contains("toast-dot");
                if (!isDot && rect.width > 12 && rect.height > 12) {
                    for (const k of ["borderTopLeftRadius", "borderTopRightRadius"]) {
                        if (parseFloat(st[k]) > 3.2) {
                            badRadii.push({ cls: String(el.className), val: st[k] });
                        }
                    }
                }
            }
            return { overflow, badFonts, badRadii, jargon };
        }
        """)
        assert rep["overflow"] <= 1, f"{label}: horizontal overflow={rep['overflow']}"
        assert rep["badFonts"] == [], f"{label}: font < 13px={rep['badFonts']}"
        assert rep["badRadii"] == [], f"{label}: radius > 3px={rep['badRadii']}"
        assert rep["jargon"] == [], f"{label}: jargon={rep['jargon']}"

    # 1. Single-device mode: top switcher is removed, zero device badges, zero draft target-device selector
    set_mode(False)
    ctx_single = browser.new_context(viewport={"width": 1440, "height": 900})
    ctx_single.add_cookies([{"name": ck_name, "value": ck_val, "url": origin + "/"}])
    p1 = ctx_single.new_page()
    errs1 = []
    p1.on("pageerror", lambda e: errs1.append(str(e)))
    p1.goto(f"{origin}/remote/chat", wait_until="domcontentloaded")
    p1.wait_for_selector(".session-pane", timeout=10000)
    p1.wait_for_selector('.mobile-filter-toggle-btn', timeout=10000)
    assert p1.locator("#device-switcher-trigger").count() == 0, "Top device switcher must be removed"
    assert p1.locator(".project-device-badge, .device-source-badge").count() == 0, "Single device must show zero source badges"
    p1.click(".mobile-filter-toggle-btn")
    p1.wait_for_selector("#filter-devices-region", timeout=5000)
    assert p1.locator('#filter-device-list .filter-device-option:not(.is-all)').count() == 1
    p1.click(".mobile-filter-toggle-btn")
    p1.click('.desktop-only-create-btn[data-action="open-create"]')
    p1.wait_for_selector('.draft-session-stage', timeout=5000)
    assert p1.locator('[data-draft-device-selector="true"]').count() == 0, "Single device must hide draft target device selector"
    check_page_gate(p1, "single-1440")
    assert errs1 == [], f"single-mode errors: {errs1}"
    ctx_single.close()

    # 2. Multi-device mode across locales and viewports
    set_mode(True)
    for lang_code in ("zh", "en", "ja"):
        for vw, vh, label in ((1440, 900, "desktop"), (1180, 820, "narrow"), (768, 1024, "tablet"), (375, 812, "phone")):
            ctx = browser.new_context(viewport={"width": vw, "height": vh})
            ctx.add_cookies([{"name": ck_name, "value": ck_val, "url": origin + "/"}])
            ctx.add_init_script(f"try{{localStorage.setItem('lmcp_ui_lang','{lang_code}');}}catch{{}}")
            page = ctx.new_page()
            errs = []
            page.on("pageerror", lambda e: errs.append(str(e)))
            page.goto(f"{origin}/remote/chat", wait_until="domcontentloaded")
            page.wait_for_selector(".cockpit-shell", timeout=15000)
            if label == "tablet":
                # Open left drawer on tablet so session-pane & filter toggle are visible and measurable
                page.wait_for_selector('[data-action="toggle-tablet-drawer"]', timeout=10000)
                page.click('[data-action="toggle-tablet-drawer"]')
            page.wait_for_selector(".mobile-filter-toggle-btn", timeout=10000)
            assert page.locator("#device-switcher-trigger").count() == 0, "Top device switcher must be removed in multi-device mode"
            check_page_gate(page, f"{lang_code}-{label}")

            if lang_code == "zh" and label in ("desktop", "phone"):
                # Default All Devices aggregates both Host and online Studio-Mac concurrently
                page.wait_for_function("() => document.body.innerText.includes('Remote Mac session prompt')", timeout=10000)
                assert "/sessions" in get_calls()["macUiHits"]
                assert page.locator(".project-device-badge, .device-source-badge").count() >= 1, "Multi-device must show restrained source badges"

                if label == "desktop":
                    # Open draft new session -> target device selector visible in multi-device mode
                    page.click('.desktop-only-create-btn[data-action="open-create"]')
                    page.wait_for_selector('[data-draft-device-selector="true"]', timeout=5000)
                    assert page.locator('[data-draft-device-selector="true"] [data-action="pick-create-device"]').count() >= 2

                    # Select Host same-id session -> enter draft + start slow uploads
                    host_item = page.locator('.session-item[data-id="antigravity:11111111-1111-4111-8111-aaaaaaaaaaaa"][data-device-id="win_host_1"]').first
                    host_item.wait_for(state="visible", timeout=10000)
                    host_item.click()
                    page.wait_for_selector('#composer-input', timeout=10000)
                    page.locator('#composer-input').fill('host-only-draft-identity-test')
                    uploads = []
                    page.on('request', lambda req: uploads.append(req.url) if '/attachments/upload' in req.url else None)
                    page.evaluate("""() => {
                        const decode = window.createImageBitmap;
                        window.createImageBitmap = async (...args) => {
                            window.__uploadDecodeStarted = true;
                            await new Promise(resolve => { window.__releaseUploadDecode = resolve; });
                            return decode(...args);
                        };
                    }""")
                    page.locator('#composer-file-input').set_input_files({
                        'name': 'slow-image.png', 'mimeType': 'image/png', 'buffer': bytes(300 * 1024)
                    })
                    page.wait_for_function('() => window.__uploadDecodeStarted === true', timeout=10000)
                    page.locator('#composer-file-input').set_input_files({
                        'name': 'chunked.bin', 'mimeType': 'application/octet-stream', 'buffer': bytes(5 * 1024 * 1024)
                    })
                    page.wait_for_function("async () => (await (await fetch('/__test/calls')).json()).chunkStarts >= 1", timeout=10000)

                # Open funnel filter drawer -> verify online direct badge and offline row omits relay badge
                page.click(".mobile-filter-toggle-btn", timeout=5000)
                page.wait_for_selector("#filter-devices-region", timeout=5000)
                pop_txt = page.locator("#filter-devices-region").inner_text()
                assert "Studio-Mac" in pop_txt and "直连" in pop_txt and "在线" in pop_txt, f"Unexpected filter device text: {pop_txt}"
                assert "Lab-Server" in pop_txt and "等待重连" in pop_txt and "只读" in pop_txt and "中转" not in pop_txt, f"Unexpected offline row: {pop_txt}"
                check_page_gate(page, f"{lang_code}-{label}-filter-open")

                # Filter to remote Studio-Mac -> active filter count badge shows 1
                page.click('#filter-device-list .filter-device-option[data-device-id="mac_peer_2"]', timeout=5000)
                page.wait_for_selector('.mobile-filter-toggle-btn [data-filter-device-badge="1"]', timeout=5000)
                assert page.locator('.mobile-filter-toggle-btn [data-filter-device-badge="1"]').inner_text().strip() == "1"
                page.click(".mobile-filter-toggle-btn", timeout=5000)
                page.wait_for_function("() => document.body.innerText.includes('Remote Mac session prompt')", timeout=10000)

                if label == "desktop":
                    mac_item = page.locator('.session-item[data-id="antigravity:11111111-1111-4111-8111-aaaaaaaaaaaa"][data-device-id="mac_peer_2"]').first
                    mac_item.wait_for(state="visible", timeout=10000)
                    mac_item.click()
                    page.wait_for_function("() => window.location.pathname.includes('/remote/chat/mac_peer_2')", timeout=10000)
                    page.wait_for_function("() => document.querySelector('#timeline-region')?.textContent.includes('Mac same-id session')", timeout=10000)
                    assert 'Host Windows session prompt' not in page.locator('#timeline-region').inner_text(), "Another device's conversation text leaked"
                    assert 'host-only-draft-identity-test' not in page.locator('#composer-input').input_value(), "Host draft leaked to a session with the same id on another device"
                    chunks_at_switch = get_calls()['chunkStarts']
                    page.evaluate('() => window.__releaseUploadDecode()')
                    page.wait_for_timeout(3500)
                    assert get_calls()['chunkStarts'] == chunks_at_switch, "Chunk upload continued after switching device"
                    assert not any('/api/peers/mac_peer_2/ui/attachments/upload' in url for url in uploads), f"Host attachment uploaded to Mac: {uploads}"
                    # Open right panel -> default blank launcher -> click Files -> loads Mac repo file + HTML preview URL prefixed with /api/peers/mac_peer_2/ui/
                    if page.locator(".right-pane .right-tabs").count() == 0:
                        page.click('[data-action="toggle-right-panel"]', timeout=5000)
                    if page.locator('#wb-launcher-list [data-action="set-right-tab"][data-tab="files"]').count() > 0:
                        page.click('#wb-launcher-list [data-action="set-right-tab"][data-tab="files"]', timeout=5000)
                    page.wait_for_function("() => document.body.innerText.includes('mac_only_file.ts')", timeout=10000)
                    assert "/workspace/files" in get_calls()["macUiHits"]

                    # Open Shell tab via + Launcher -> should query Mac shell list
                    page.click('#right-pane-region [data-action="open-right-launcher"]', timeout=5000)
                    page.wait_for_selector('#wb-launcher-list [data-action="set-right-tab"][data-tab="shell"]', timeout=5000)
                    page.click('#wb-launcher-list [data-action="set-right-tab"][data-tab="shell"]', timeout=5000)
                    page.wait_for_function("() => document.body.innerText.includes('mac-studio% uname')", timeout=10000)
                    assert "/shell/list" in get_calls()["macUiHits"]

                    # Open + Add Device modal from filter drawer -> verify AirDrop lease + stop
                    page.click(".mobile-filter-toggle-btn", timeout=5000)
                    page.click("#filter-add-device-btn", timeout=5000)
                    page.wait_for_selector("#web-peer-modal", timeout=5000)
                    page.wait_for_selector("#web-peer-temp-hint", timeout=5000)
                    c_open = page.evaluate('''async () => await (await fetch("/__test/calls")).json()''')
                    assert c_open["lease"] >= 1, f"expected lease>=1, got {c_open}"
                    page.click('#web-peer-modal [data-action="close-modals"]', timeout=5000)
                    page.wait_for_function("() => !document.querySelector('#web-peer-modal')", timeout=5000)
                    c_close = page.evaluate('''async () => await (await fetch("/__test/calls")).json()''')
                    assert c_close["stop"] >= 1, f"expected stop>=1, got {c_close}"

                    # Filter to waiting-to-reconnect Lab-Server -> gentle banner, zero crash
                    page.click(".mobile-filter-toggle-btn", timeout=5000)
                    page.click('#filter-device-list .filter-device-option[data-device-id="linux_wait_3"]', timeout=5000)
                    page.wait_for_selector(".peer-status-banner.is-reconnecting", timeout=10000)

            assert errs == [], f"{lang_code}-{label} page errors: {errs}"
            ctx.close()

    # Hold a real host prefetch open while clicking the same session id on Mac.
    race_ctx = browser.new_context(viewport={'width': 1440, 'height': 900})
    race_ctx.add_cookies([{'name': ck_name, 'value': ck_val, 'url': origin + '/'}])
    race_ctx.add_init_script("try { Object.defineProperty(navigator.connection, 'saveData', {value:true, configurable:true}); } catch {}")
    race_page = race_ctx.new_page()
    race_page.goto(f'{origin}/remote/chat', wait_until='domcontentloaded')
    race_page.wait_for_selector('.mobile-filter-toggle-btn', timeout=10000)
    assert race_page.evaluate('() => navigator.connection?.saveData === true'), 'Test must disable automatic prefetch'
    race_page.wait_for_selector('.session-item[data-id="antigravity:11111111-1111-4111-8111-aaaaaaaaaaaa"][data-device-id="mac_peer_2"]', timeout=10000)
    race_page.wait_for_selector('.session-item[data-id="antigravity:33333333-3333-4333-8333-cccccccccccc"][data-device-id="win_host_1"]', timeout=10000)
    race_page.locator('.session-item[data-id="antigravity:33333333-3333-4333-8333-cccccccccccc"][data-device-id="win_host_1"]').first.click()
    race_page.wait_for_function("() => document.body.innerText.includes('Alternate host session')", timeout=10000)
    race_page.evaluate("() => fetch('/__test/prefetch-delay?enabled=1')")
    target = race_page.locator('.session-item[data-id="antigravity:11111111-1111-4111-8111-aaaaaaaaaaaa"][data-device-id="win_host_1"]').first
    target.hover()
    race_page.mouse.down()
    race_page.wait_for_function("async () => (await (await fetch('/__test/calls')).json()).delayedPrefetches >= 1", timeout=10000)
    race_page.mouse.move(1, 1)
    race_page.mouse.up()
    race_page.locator('.session-item[data-id="antigravity:11111111-1111-4111-8111-aaaaaaaaaaaa"][data-device-id="mac_peer_2"]').first.click()
    race_page.wait_for_function("() => document.querySelector('#timeline-region')?.textContent.includes('Mac same-id session')", timeout=10000)
    race_page.wait_for_timeout(3500)
    assert 'Host Windows session prompt' not in race_page.locator('#timeline-region').inner_text(), 'Delayed host prefetch leaked into Mac session'
    race_ctx.close()
    browser.close()
print("WEB_OK")
`;

  const pyFile = path.join(os.tmpdir(), `lmcp-p5-web-${Date.now()}.py`);
  writeFileSync(pyFile, pyScript, "utf8");
  t.after(() => rmSync(pyFile, { force: true }));
  const res = await runPythonAsync(pyBin, [pyFile, origin, cookiePair], 120000);
  assert.equal(res.status, 0, `Web Playwright failed: ${res.stderr}\n${res.stdout}`);
  if (String(res.stdout).includes("NO_BROWSER")) {
    skipOrFailPlaywright(t, "No Chromium/Edge/Chrome browser available for Playwright");
    return;
  }
  assert.match(res.stdout, /WEB_OK/);
});
