import { skipOrFailPlaywright } from "./helpers/playwright-gate.js";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createAgentHub } from "../../src/agents/hub.js";
import { createAuditLogger } from "../../src/core/audit.js";
import { createAuthService } from "../../src/core/auth.js";
import { createRuntimeConfig } from "../../src/core/config.js";
import { renderNotFoundPageHtml } from "../../src/core/not-found-page.js";
import { renderPortalPageHtml } from "../../src/core/portal-page.js";
import { renderJoinPageHtml } from "../../src/core/join-page.js";
import { createUiRouter } from "../../src/ui/api.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function resolvePythonPlaywrightBin() {
  const candidates = process.platform === "win32" ? ["python", "py"] : ["python3", "python"];
  for (const bin of candidates) {
    const probeArgs = bin === "py" ? ["-3", "-c", "import playwright; print('ok')"] : ["-c", "import playwright; print('ok')"];
    const probe = spawnSync(bin, probeArgs, {
      encoding: "utf8",
      windowsHide: true,
      timeout: 15000,
    });
    if (probe.status === 0 && String(probe.stdout || "").includes("ok")) {
      return bin;
    }
  }
  return "";
}

function runPythonAsync(bin, args, timeoutMs = 90000) {
  return new Promise((resolve) => {
    const finalArgs = bin === "py" ? ["-3", ...args] : args;
    const child = spawn(bin, finalArgs, {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const out = [];
    const err = [];
    let killed = false;
    const timer = setTimeout(() => {
      killed = true;
      try { child.kill(); } catch {}
    }, timeoutMs);
    child.stdout?.on("data", (d) => out.push(d));
    child.stderr?.on("data", (d) => err.push(d));
    child.once("error", (e) => {
      clearTimeout(timer);
      resolve({ status: 1, stdout: "", stderr: String(e?.message || e) });
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      resolve({
        status: killed ? 124 : Number(code ?? 1),
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
      });
    });
  });
}

test("Static user-select contract covers workbench, desktop, Android connect, SSR pages, and offline share", () => {
  const webCss = readFileSync(path.join(REPO_ROOT, "src/ui/public/styles.css"), "utf8");
  assert.match(webCss, /html,\s*\nbody,\s*\n#app\s*\{[\s\S]*?user-select:\s*none;/);
  assert.match(webCss, /Text Selectability Contract/);
  for (const selector of [
    ".turn-user-bubble",
    ".md-prose",
    ".md-body",
    ".stage-commentary-body",
    ".thinking-body",
    ".tool-details",
    ".permission-meta",
    ".wb-file-preview-pre",
    ".wb-md-preview",
    ".wb-csv-wrap",
    ".shell-viewport",
    ".subagent-drawer-turn-body",
    ".connect-node-meta-text",
    ".contact-detail-value",
    ".me-policy-token-val",
    ".file-share-sha-val",
    ".md-code-bar",
    ".turn-foot",
    ".share-code-num",
  ]) {
    assert.ok(webCss.includes(selector), `Missing ${selector} in src/ui/public/styles.css`);
  }

  const desktopCss = readFileSync(path.join(REPO_ROOT, "desktop/renderer-src/styles.css"), "utf8");
  assert.match(desktopCss, /user-select:\s*none;\s*\n\s*-webkit-user-select:\s*none;/);
  assert.match(desktopCss, /textarea,\s*\n\s*\[contenteditable="true"\]/);

  const groupModal = readFileSync(path.join(REPO_ROOT, "desktop/renderer-src/GroupMeshModal.jsx"), "utf8");
  assert.match(groupModal, /policy\?\.policyAckToken/);
  assert.match(groupModal, /select-all/);

  const appJsx = readFileSync(path.join(REPO_ROOT, "desktop/renderer-src/App.jsx"), "utf8");
  assert.match(appJsx, /select-text"\s*\n\s*data-release-notes-scroll="true"/);

  const connectHtml = readFileSync(path.join(REPO_ROOT, "android/shell-src/connect.html"), "utf8");
  assert.match(connectHtml, /html,\s*body\s*\{[\s\S]*?user-select:\s*none;/);
  assert.match(connectHtml, /\.status-bar\.is-error\s*\{[\s\S]*?user-select:\s*text;/);

  const authPage = readFileSync(path.join(REPO_ROOT, "src/core/auth-page.js"), "utf8");
  assert.match(authPage, /html,\s*body\s*\{[\s\S]*?user-select:\s*none;/);
  assert.match(authPage, /\.host-val,\s*\n\s*\.req-val,\s*\n\s*\.err-box\s*\{[\s\S]*?user-select:\s*text;/);

  const joinPage = readFileSync(path.join(REPO_ROOT, "src/core/join-page.js"), "utf8");
  assert.match(joinPage, /html,\s*body\s*\{[\s\S]*?user-select:\s*none;/);
  assert.match(joinPage, /\.meta-val\s*\{[\s\S]*?user-select:\s*all;/);

  const portalPage = readFileSync(path.join(REPO_ROOT, "src/core/portal-page.js"), "utf8");
  assert.match(portalPage, /html,\s*body\s*\{[\s\S]*?user-select:\s*none;/);
  assert.match(portalPage, /\.id-code\s*\{[\s\S]*?user-select:\s*all;/);
  assert.match(portalPage, /\.copy-mini\s*\{[\s\S]*?user-select:\s*none;/);

  const notFoundPage = readFileSync(path.join(REPO_ROOT, "src/core/not-found-page.js"), "utf8");
  assert.match(notFoundPage, /html,\s*body\s*\{[\s\S]*?user-select:\s*none;/);
  assert.match(notFoundPage, /\.path-value\s*\{[\s\S]*?user-select:\s*text;/);

  const shareStore = readFileSync(path.join(REPO_ROOT, "src/core/share-store.js"), "utf8");
  assert.match(shareStore, /body\{[^}]*user-select:none/);
  assert.match(shareStore, /\.msg-bubble,\.md-body,\.drawer-body pre,\.drawer-body \.md-body\{user-select:text/);

  const mainCjs = readFileSync(path.join(REPO_ROOT, "desktop/main.cjs"), "utf8");
  assert.match(mainCjs, /textarea,\s*\.path-chip,\s*#statusMsg\s*\{[\s\S]*?user-select:\s*text;/);
});

test("Real browser verifies chrome is non-selectable while messages, code, inputs, and copyable metadata remain selectable", async (t) => {
  const pyBin = resolvePythonPlaywrightBin();
  if (!pyBin) {
    skipOrFailPlaywright(t, "Python Playwright is unavailable");
    return;
  }

  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "lmcp-ui-user-select-"));
  const home = path.join(tmpRoot, "home");
  const repo = path.join(tmpRoot, "repo");
  const agSid = "aaaa1111-2222-4333-8444-bbbbbbbbbbbb";
  const agLogs = path.join(home, ".gemini", "antigravity", "brain", agSid, ".system_generated", "logs");
  mkdirSync(agLogs, { recursive: true });
  mkdirSync(repo, { recursive: true });
  writeFileSync(path.join(repo, "demo.js"), "export function greet(name) {\n  return `hello ${name}`;\n}\n", "utf8");
  writeFileSync(
    path.join(agLogs, "transcript.jsonl"),
    [
      JSON.stringify({
        type: "USER_INPUT",
        source: "USER",
        status: "DONE",
        content: "Please inspect demo.js and return a code snippet",
      }),
      JSON.stringify({
        type: "PLANNER_RESPONSE",
        status: "DONE",
        content:
          "Selectable assistant prose referencing `demo.js`.\n\n```js\nconst answer = 42;\n```\n",
      }),
    ].join("\n") + "\n",
    "utf8"
  );

  const secret = "ui-user-select-secret-55555";
  const config = createRuntimeConfig({
    cwd: repo,
    env: {
      SECRET_KEY: secret,
      CONNECTION_MODE: "tunnel",
      LOCAL_CONTROL_ROOTS: repo,
      ALLOW_AGENTS: "1",
      ALLOW_WRITES: "1",
      ALLOW_SHELL: "1",
      MCP_SERVER_NAME: "SelectGateHost",
    },
  });
  const auth = createAuthService({ config });
  const audit = createAuditLogger({ auditDir: config.state.auditDir });
  const hub = createAgentHub({
    baseDir: config.state.artifactDir,
    homeDir: home,
    defaultCwd: repo,
    getAllowedRoots: () => [repo],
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
    if (u.pathname === "/__test/portal") {
      const html = renderPortalPageHtml({
        serverName: "SelectGateHost",
        deviceId: config.state.deviceId,
        publicUrl: "https://example.localmcp.net",
      });
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(html);
      return;
    }
    if (u.pathname === "/__test/404") {
      const html = renderNotFoundPageHtml({
        serverName: "SelectGateHost",
        requestPath: "/missing/copyable/path",
      });
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(html);
      return;
    }
    if (u.pathname === "/__test/join") {
      const out = renderJoinPageHtml({
        requestOrigin: "https://example.localmcp.net",
        pathname: "/join",
        searchParams: new URLSearchParams("host=example.localmcp.net&code=ABCD1234"),
        serverName: "SelectGateHost",
      });
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(out.html || String(out));
      return;
    }
    if (u.pathname === "/__test/connect") {
      const html = readFileSync(path.join(REPO_ROOT, "android/shell-src/connect.html"), "utf8");
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(html);
      return;
    }
    void router.handle(req, res, u);
  });
  srv.on("upgrade", (req, socket, head) => {
    router.handleUpgrade(req, socket, head);
  });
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
  assert.ok(cookiePair.includes("="));

  const pyScript = `
import json, sys
from playwright.sync_api import sync_playwright

origin = sys.argv[1]
session_url = sys.argv[2]
cookie_pair = sys.argv[3]
cookie_name, cookie_val = cookie_pair.split("=", 1)

with sync_playwright() as p:
    browser = None
    for channel in ("msedge", "chrome", None):
        try:
            browser = p.chromium.launch(channel=channel, headless=True) if channel else p.chromium.launch(headless=True)
            break
        except Exception:
            pass
    if not browser:
        print("NO_BROWSER")
        sys.exit(0)

    # 1. Unauthenticated auth gate page
    auth_page = browser.new_page(viewport={"width": 1280, "height": 800})
    auth_page.goto(origin + "/remote/chat", wait_until="domcontentloaded")
    auth_page.wait_for_selector("#js-pin-input", timeout=8000)
    auth_styles = auth_page.evaluate("""() => {
        const u = (sel) => {
            const el = document.querySelector(sel);
            return el ? getComputedStyle(el).userSelect : "MISSING";
        };
        return {
            body: u("body"),
            heading: u("h1"),
            submit: u("#js-submit-btn"),
            input: u("#js-pin-input"),
            hostVal: u(".host-val"),
        };
    }""")
    assert auth_styles["body"] == "none", auth_styles
    assert auth_styles["heading"] == "none", auth_styles
    assert auth_styles["submit"] == "none", auth_styles
    assert auth_styles["input"] == "text", auth_styles
    if auth_styles["hostVal"] != "MISSING":
        assert auth_styles["hostVal"] == "text", auth_styles

    # 2. Portal & 404 & Join pages
    portal_page = browser.new_page(viewport={"width": 1280, "height": 800})
    portal_page.goto(origin + "/__test/portal", wait_until="domcontentloaded")
    portal_styles = portal_page.evaluate("""() => ({
        body: getComputedStyle(document.body).userSelect,
        card: getComputedStyle(document.querySelector(".portal-card")).userSelect,
        idCode: getComputedStyle(document.querySelector(".id-code")).userSelect,
        copyMini: getComputedStyle(document.querySelector(".copy-mini")).userSelect,
    })""")
    assert portal_styles == {"body": "none", "card": "none", "idCode": "all", "copyMini": "none"}, portal_styles

    nf_page = browser.new_page(viewport={"width": 1280, "height": 800})
    nf_page.goto(origin + "/__test/404", wait_until="domcontentloaded")
    nf_styles = nf_page.evaluate("""() => ({
        body: getComputedStyle(document.body).userSelect,
        heading: getComputedStyle(document.querySelector(".error-heading")).userSelect,
        cta: getComputedStyle(document.querySelector(".cta-btn")).userSelect,
        pathVal: getComputedStyle(document.querySelector(".path-value")).userSelect,
    })""")
    assert nf_styles == {"body": "none", "heading": "none", "cta": "none", "pathVal": "text"}, nf_styles

    join_page = browser.new_page(viewport={"width": 1280, "height": 800})
    join_page.goto(origin + "/__test/join", wait_until="domcontentloaded")
    join_styles = join_page.evaluate("""() => {
        const u = (sel) => {
            const el = document.querySelector(sel);
            return el ? getComputedStyle(el).userSelect : "MISSING";
        };
        return {
            body: u("body"),
            heading: u(".join-heading"),
            metaVal: u(".meta-val"),
            manualInput: u(".manual-input"),
        };
    }""")
    assert join_styles["body"] == "none", join_styles
    assert join_styles["heading"] == "none", join_styles
    if join_styles["metaVal"] != "MISSING":
        assert join_styles["metaVal"] == "all", join_styles
    if join_styles["manualInput"] != "MISSING":
        assert join_styles["manualInput"] == "text", join_styles

    conn_page = browser.new_page(viewport={"width": 390, "height": 844})
    conn_page.goto(origin + "/__test/connect", wait_until="domcontentloaded")
    conn_styles = conn_page.evaluate("""() => {
        const sb = document.getElementById("status-bar");
        sb.classList.add("is-visible", "is-error");
        return {
            body: getComputedStyle(document.body).userSelect,
            hero: getComputedStyle(document.getElementById("txt-connect-hero")).userSelect,
            scanBtn: getComputedStyle(document.getElementById("btn-scan")).userSelect,
            endpointInput: getComputedStyle(document.getElementById("input-endpoint")).userSelect,
            errBar: getComputedStyle(sb).userSelect,
        };
    }""")
    assert conn_styles == {
        "body": "none",
        "hero": "none",
        "scanBtn": "none",
        "endpointInput": "text",
        "errBar": "text",
    }, conn_styles

    # 3. Authenticated Remote Workbench (/remote/chat)
    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    ctx.add_cookies([{"name": cookie_name, "value": cookie_val, "url": origin}])
    page = ctx.new_page()
    page.goto(session_url, wait_until="domcontentloaded")
    page.wait_for_selector("#timeline-region .turn-assistant .md-prose", timeout=12000)

    wb_styles = page.evaluate("""() => {
        const u = (sel) => {
            const el = document.querySelector(sel);
            return el ? getComputedStyle(el).userSelect : "MISSING";
        };
        return {
            body: u("body"),
            rail: u(".desktop-left-rail"),
            sessionItem: u(".session-item"),
            detailTitle: u(".detail-title"),
            userBubble: u(".turn-user-bubble"),
            assistantProse: u(".turn-assistant .md-prose"),
            codeBar: u(".md-code-bar"),
            codeCopyBtn: u(".md-code-bar .md-copy-btn"),
            codePre: u(".md-pre"),
            codeInner: u(".md-pre code"),
            turnFoot: u(".turn-foot"),
            composer: u("#composer-input"),
        };
    }""")
    assert wb_styles["body"] == "none", wb_styles
    if wb_styles["rail"] != "MISSING":
        assert wb_styles["rail"] == "none", wb_styles
    assert wb_styles["sessionItem"] == "none", wb_styles
    assert wb_styles["detailTitle"] == "none", wb_styles
    assert wb_styles["userBubble"] == "text", wb_styles
    assert wb_styles["assistantProse"] == "text", wb_styles
    assert wb_styles["codeBar"] == "none", wb_styles
    assert wb_styles["codeCopyBtn"] == "none", wb_styles
    assert wb_styles["codePre"] == "text", wb_styles
    assert wb_styles["codeInner"] == "text", wb_styles
    assert wb_styles["turnFoot"] == "none", wb_styles
    assert wb_styles["composer"] == "text", wb_styles

    # Real mouse drag across sidebar .session-item must NOT select text
    s_box = page.locator(".session-item").first.bounding_box()
    page.mouse.move(s_box["x"] + 8, s_box["y"] + s_box["height"] / 2)
    page.mouse.down()
    page.mouse.move(s_box["x"] + s_box["width"] - 8, s_box["y"] + s_box["height"] / 2, steps=6)
    page.mouse.up()
    sidebar_sel = page.evaluate("() => String(window.getSelection()?.toString() || '').trim()")
    assert sidebar_sel == "", f"Sidebar chrome should not be mouse-selectable, got: {sidebar_sel!r}"

    # Real mouse drag across assistant paragraph MUST select text cleanly
    p_box = page.locator("#timeline-region .turn-assistant .md-prose p").first.bounding_box()
    page.mouse.move(p_box["x"] + 4, p_box["y"] + p_box["height"] / 2)
    page.mouse.down()
    page.mouse.move(p_box["x"] + 160, p_box["y"] + p_box["height"] / 2, steps=8)
    page.mouse.up()
    prose_sel = page.evaluate("() => String(window.getSelection()?.toString() || '').trim()")
    assert len(prose_sel) >= 6, f"Assistant prose must be mouse-selectable, got: {prose_sel!r}"

    # Open right pane Files -> demo.js -> verify gutter is none & code preview is text
    page.evaluate("() => window.getSelection()?.removeAllRanges()")
    if not page.locator('#right-pane-region .wb-file-row[data-name="demo.js"]').count():
        if not page.locator('#wb-launcher-list [data-action="set-right-tab"][data-tab="files"]').count():
            page.locator('.detail-header-actions [data-action="toggle-right-panel"]').first.click()
        if page.locator('#wb-launcher-list [data-action="set-right-tab"][data-tab="files"]').count():
            page.locator('#wb-launcher-list [data-action="set-right-tab"][data-tab="files"]').first.click()
        elif page.locator('#right-pane-region [data-action="set-right-tab"][data-tab="files"]').count():
            page.locator('#right-pane-region [data-action="set-right-tab"][data-tab="files"]').first.click()
        page.wait_for_selector('#right-pane-region .wb-file-row[data-name="demo.js"]', timeout=8000)
    page.locator('#right-pane-region .wb-file-row[data-name="demo.js"]').first.click()
    page.wait_for_selector("#right-pane-region .wb-file-preview-pre", timeout=8000)
    rp_styles = page.evaluate("""() => ({
        gutter: getComputedStyle(document.querySelector("#right-pane-region .wb-file-gutter")).userSelect,
        pre: getComputedStyle(document.querySelector("#right-pane-region .wb-file-preview-pre")).userSelect,
        codeInner: getComputedStyle(document.querySelector("#right-pane-region .wb-file-preview-pre code")).userSelect,
    })""")
    assert rp_styles == {"gutter": "none", "pre": "text", "codeInner": "text"}, rp_styles

    browser.close()
    print("OK")
`;

  const res = await runPythonAsync(pyBin, [
    "-c",
    pyScript,
    origin,
    `${origin}/remote/chat/${encodeURIComponent(config.state.deviceId)}/antigravity/session/${agSid}`,
    cookiePair,
  ]);
  if (res.stdout.includes("NO_BROWSER")) {
    skipOrFailPlaywright(t, "No Chromium/Edge/Chrome browser binary available");
    return;
  }
  assert.equal(res.status, 0, `Playwright user-select verification failed:\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`);
  assert.match(res.stdout, /OK/);
});
