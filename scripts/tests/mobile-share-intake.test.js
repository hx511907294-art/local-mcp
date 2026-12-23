import { skipOrFailPlaywright } from "./helpers/playwright-gate.js";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createAgentHub } from "../../src/agents/hub.js";
import { createAuditLogger } from "../../src/core/audit.js";
import { createAuthService } from "../../src/core/auth.js";
import { createRuntimeConfig } from "../../src/core/config.js";
import { createUiRouter } from "../../src/ui/api.js";
import {
  buildDropIntakePreview,
  consumeWebShareTarget,
  extractNativeSharePayload,
  renderDropTargetModalMarkup,
} from "../../src/ui/public/drop-intake.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=";

function readRepoFile(relPath) {
  return readFileSync(path.join(REPO_ROOT, relPath), "utf8");
}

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

function runPythonAsync(bin, args, timeoutMs = 110000) {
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

test("AndroidManifest and Kotlin native layer safely receive ACTION_SEND and ACTION_SEND_MULTIPLE shares", () => {
  const manifest = readRepoFile("android/app/src/main/AndroidManifest.xml");
  assert.match(manifest, /android\.intent\.action\.SEND/);
  assert.match(manifest, /android\.intent\.action\.SEND_MULTIPLE/);
  assert.match(manifest, /android:mimeType="text\/plain"/);
  assert.match(manifest, /android:mimeType="image\/\*"/);
  assert.match(manifest, /android:mimeType="video\/\*"/);
  assert.match(manifest, /android:mimeType="\*\/\*"/);

  // autoVerify isolation remains intact (only official domains)
  const autoVerifyFilters = manifest.match(/<intent-filter\s+android:autoVerify="true">[\s\S]*?<\/intent-filter>/g) || [];
  assert.equal(autoVerifyFilters.length, 1);

  const mainKt = readRepoFile("android/app/src/main/java/net/localmcp/mobile/MainActivity.kt");
  assert.match(mainKt, /FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY/);
  assert.match(mainKt, /ACTION_SEND_MULTIPLE/);
  assert.match(mainKt, /EXTRA_HTML_TEXT/);
  assert.match(mainKt, /EXTRA_STREAM/);
  assert.match(mainKt, /isPrivateAppFileUri/);
  assert.match(mainKt, /SHARE_ROUTE_PREFIX = "__lmcp_share"/);
  assert.match(mainKt, /SHARE_BATCH_ID_RE/);
  assert.match(mainKt, /__lmcpOnNativeShareReady/);
  assert.match(mainKt, /consumePendingNativeShareJson/);
  assert.match(mainKt, /releaseNativeShareBatch/);

  const bridgeKt = readRepoFile("android/app/src/main/java/net/localmcp/mobile/MobileBridge.kt");
  assert.match(bridgeKt, /fun\s+consumePendingNativeShareJson\s*\(/);
  assert.match(bridgeKt, /fun\s+releaseNativeShareBatch\s*\(/);
});

test("PWA manifest.json and sw.js declare and handle POST Web Share Target", () => {
  const manifest = JSON.parse(readRepoFile("src/ui/public/manifest.json"));
  assert.equal(manifest.share_target?.action, "/remote/chat/share-target");
  assert.equal(manifest.share_target?.method, "POST");
  assert.equal(manifest.share_target?.enctype, "multipart/form-data");
  assert.equal(manifest.share_target?.params?.title, "title");
  assert.equal(manifest.share_target?.params?.text, "text");
  assert.equal(manifest.share_target?.params?.url, "url");
  assert.ok(Array.isArray(manifest.share_target?.params?.files));

  const sw = readRepoFile("src/ui/public/sw.js");
  assert.match(sw, /SHARE_CACHE_NAME\s*=\s*"lmcp-share-intake-v1"/);
  assert.match(sw, /k !== CACHE_NAME && k !== MEDIA_CACHE_NAME && k !== SHARE_CACHE_NAME/);
  assert.match(sw, /\/remote\/chat\/share-target/);
  assert.match(sw, /Response\.redirect\("\/remote\/chat\?lmcp_share=1",\s*303\)/);
});

test("extractNativeSharePayload, consumeWebShareTarget, and renderDropTargetModalMarkup handle share mode cleanly", async () => {
  const pngBytes = Buffer.from(PNG_B64, "base64");
  const fetchedUrls = [];
  const extracted = await extractNativeSharePayload(
    {
      batchId: "0123456789abcdef01234567",
      files: [
        {
          name: "shared.png",
          mimeType: "image/png",
          size: pngBytes.length,
          shareUrl: "https://appassets.androidplatform.net/__lmcp_share/0123456789abcdef01234567/0_shared.png",
        },
        {
          name: "evil.txt",
          mimeType: "text/plain",
          size: 4,
          shareUrl: "https://evil.example/secret.txt",
        },
        {
          name: "inline.txt",
          mimeType: "text/plain",
          base64: Buffer.from("hi").toString("base64"),
        },
      ],
      texts: ["  https://localmcp.net  "],
      skippedLarge: 1,
      skippedCount: 2,
    },
    {
      fetchImpl: async (url) => {
        fetchedUrls.push(url);
        return new Response(pngBytes, { headers: { "content-type": "image/png" } });
      },
    }
  );
  assert.equal(fetchedUrls.length, 1, "Must only fetch from appassets __lmcp_share origin");
  assert.equal(extracted.batchId, "0123456789abcdef01234567");
  assert.equal(extracted.files.length, 2);
  assert.equal(extracted.files[0].name, "shared.png");
  assert.equal(extracted.files[1].name, "inline.txt");
  assert.deepEqual(extracted.texts, ["https://localmcp.net"]);
  assert.equal(extracted.skippedLarge, 2);
  assert.equal(extracted.skippedCount, 2);

  // Mock Cache API for consumeWebShareTarget
  const store = new Map([
    [
      "/__lmcp_sw_share/meta",
      new Response(
        JSON.stringify({
          texts: ["Shared Note\nhttps://example.com"],
          files: [{ key: "/__lmcp_sw_share/file/0", name: "note.txt", mimeType: "text/plain", size: 5 }],
          skippedCount: 0,
        }),
        { headers: { "content-type": "application/json" } }
      ),
    ],
    ["/__lmcp_sw_share/file/0", new Response("hello", { headers: { "content-type": "text/plain" } })],
  ]);
  const deletedCaches = [];
  let replacedUrl = "";
  const webShare = await consumeWebShareTarget({
    locationHref: "https://box.localmcp.net/remote/chat?lmcp_share=1&foo=bar#sec",
    cachesImpl: {
      open: async () => ({ match: async (key) => store.get(key) || null }),
      delete: async (name) => { deletedCaches.push(name); return true; },
    },
    historyImpl: {
      state: null,
      replaceState: (_s, _t, u) => { replacedUrl = u; },
    },
  });
  assert.equal(replacedUrl, "/remote/chat?foo=bar#sec");
  assert.deepEqual(deletedCaches, ["lmcp-share-intake-v1"]);
  assert.equal(webShare.files.length, 1);
  assert.equal(webShare.files[0].name, "note.txt");
  assert.deepEqual(webShare.texts, ["Shared Note\nhttps://example.com"]);

  // Share target modal pins current target, renders rooms + sessions, and filters via searchQuery
  const intake = buildDropIntakePreview([extracted.files[0]], ["Shared link https://example.com"]);
  const html = renderDropTargetModalMarkup({
    intake,
    mode: "share",
    activeTarget: { kind: "session", id: "codex:s2" },
    sessions: [
      { id: "codex:s1", engine: "codex", title: "Alpha Chat", cwd: "/repo/a", canReply: true },
      { id: "codex:s2", engine: "codex", title: "Beta Chat", cwd: "/repo/b", canReply: true },
      { id: "codex:ro", engine: "codex", title: "Readonly", cwd: "/repo/c", canReply: false },
    ],
    rooms: [{ id: "room_1", title: "Design Room" }],
    copy: {
      sharePickerTag: "SHARE // ROUTE",
      sharePickerTitle: "Share to Conversation",
      sharePickerNewSession: "New Chat with Content",
      sharePickerCurrentBadge: "Current",
      sharePickerRoomsTitle: "Group Rooms",
      sharePickerRoomMeta: "Group",
      dropPickerRecentTitle: "Existing Conversations",
    },
    esc: (v) => String(v ?? ""),
  });
  assert.match(html, /SHARE \/\/ ROUTE/);
  assert.match(html, /data-action="drop-pick-room" data-id="room_1"/);
  assert.match(html, /is-current" data-action="drop-pick-session" data-id="codex:s2"/);
  assert.match(html, /<span class="drop-target-badge">Current<\/span>/);
  assert.ok(html.indexOf('data-id="codex:s2"') < html.indexOf('data-id="room_1"'), "Current target must pin first");
  assert.doesNotMatch(html, /codex:ro/);

  const filtered = renderDropTargetModalMarkup({
    intake,
    mode: "share",
    sessions: [{ id: "codex:s1", engine: "codex", title: "Alpha Chat", cwd: "/repo/a", canReply: true }],
    rooms: [{ id: "room_1", title: "Design Room" }],
    searchQuery: "design",
    esc: (v) => String(v ?? ""),
  });
  assert.match(filtered, /room_1/);
  assert.doesNotMatch(filtered, /codex:s1/);
});

test("Playwright E2E: native mobile share opens target picker across 7 viewports and auto-fills session, room, or new draft without sending", async (t) => {
  const pyBin = resolvePythonPlaywrightBin();
  if (!pyBin) {
    skipOrFailPlaywright(t, "Python Playwright is unavailable");
    return;
  }

  const tmpRoot = realpathSync(mkdtempSync(path.join(os.tmpdir(), "lmcp-mobile-share-")));
  const home = path.join(tmpRoot, "home");
  const workspace = path.join(tmpRoot, "workspace");
  mkdirSync(home, { recursive: true });
  mkdirSync(workspace, { recursive: true });

  const secret = "mobile-share-secret-2026";
  const config = createRuntimeConfig({
    cwd: workspace,
    env: {
      SECRET_KEY: secret,
      CONNECTION_MODE: "local",
      MCP_SERVER_NAME: "ShareHost",
      LOCAL_CONTROL_ROOTS: workspace,
      ALLOW_AGENTS: "1",
      ALLOW_WRITES: "1",
      ALLOW_SHELL: "1",
    },
  });
  const auth = createAuthService({ config });
  const audit = createAuditLogger({ auditDir: config.state.auditDir });

  const existingSid = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  const existingSessionKey = `codex:${existingSid}`;
  const codexRoot = path.join(home, ".codex");
  const codexSessDir = path.join(codexRoot, "sessions", "2026", "12", "20");
  mkdirSync(codexSessDir, { recursive: true });
  writeFileSync(
    path.join(codexRoot, "models_cache.json"),
    JSON.stringify({
      models: [{ slug: "gpt-5.4", display_name: "GPT-5.4", visibility: "list", supported_reasoning_levels: ["medium"], default_reasoning_level: "medium" }],
    }),
    "utf8"
  );
  const ts1 = "2026-12-20T09:00:00.000Z";
  writeFileSync(
    path.join(codexSessDir, `rollout-2026-12-20T17-00-00-${existingSid}.jsonl`),
    [
      JSON.stringify({ timestamp: ts1, type: "session_meta", payload: { id: existingSid, timestamp: ts1, cwd: workspace } }),
      JSON.stringify({ timestamp: ts1, type: "event_msg", payload: { type: "user_message", message: "Share target session" } }),
      JSON.stringify({ timestamp: ts1, type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "Share target session" }] } }),
      JSON.stringify({ timestamp: ts1, type: "event_msg", payload: { type: "task_complete", last_agent_message: "Ready." } }),
    ].join("\n") + "\n",
    "utf8"
  );

  const mockProvider = {
    probe: () => ({ engine: "codex", installed: true, available: true, running: true, supportsPush: true, foregroundPush: false, transport: "codex_cli" }),
    async getModelCatalog() {
      return { defaultModel: "gpt-5.4", defaultEffort: "medium", models: [{ id: "gpt-5.4", label: "GPT-5.4", efforts: ["medium"] }] };
    },
    async dispatch() {
      throw new Error("Share auto-fill must not auto-send");
    },
    async pushMessage() {
      throw new Error("Share auto-fill must not auto-send");
    },
  };

  const hub = createAgentHub({
    baseDir: config.state.artifactDir,
    homeDir: home,
    defaultCwd: workspace,
    getAllowedRoots: () => config.state.allowedRoots,
    resolveAllowedCwd: async (c, opts = {}) => config.resolveAllowedPath(c || workspace, { mustExist: opts.mustExist !== false }),
    audit: (entry) => audit.record(entry),
    providers: new Map([["codex", mockProvider]]),
  });
  const uiRouter = createUiRouter({
    config,
    auth,
    audit,
    agentHub: hub,
    homeDir: home,
    dbPath: path.join(tmpRoot, "ui.db"),
    imgCacheDir: path.join(tmpRoot, "img-cache"),
    attachmentsDir: path.join(tmpRoot, "attachments"),
  });

  const srv = http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (url.pathname === "/favicon.ico") {
      res.writeHead(204).end();
      return;
    }
    const handled = await uiRouter.handle(req, res, url);
    if (!handled) res.writeHead(404).end("Not Found");
  });
  srv.on("upgrade", (req, socket, head) => {
    uiRouter.handleUpgrade(req, socket, head);
  });
  await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    try { uiRouter.close(); } catch {}
    try { await hub.close(); } catch {}
    srv.closeAllConnections?.();
    await new Promise((resolve) => srv.close(() => resolve()));
    try { rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 6, retryDelay: 80 }); } catch {}
  });

  const origin = `http://127.0.0.1:${srv.address().port}`;
  const loginRes = await fetch(`${origin}/api/ui/login`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://appassets.androidplatform.net" },
    body: JSON.stringify({ key: secret }),
  });
  const loginBody = await loginRes.json();
  const bearerToken = String(loginBody?.token || "");
  assert.ok(bearerToken, "Expected Bearer token from login");

  // Seed a real room when rooms feature is enabled (preview hides /api/ui/rooms with 404)
  const roomRes = await fetch(`${origin}/api/ui/rooms`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: "https://appassets.androidplatform.net",
      authorization: `Bearer ${bearerToken}`,
    },
    body: JSON.stringify({ title: "Share Room" }),
  });
  let roomId = "";
  if (roomRes.status === 200) {
    const roomBody = await roomRes.json();
    roomId = roomBody?.room?.id || "";
    assert.ok(roomId, `Expected room creation to succeed, got ${JSON.stringify(roomBody)}`);
  } else {
    assert.equal(roomRes.status, 404, `Unexpected /api/ui/rooms status: ${roomRes.status}`);
  }

  const pyScript = `
import base64, json, sys
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright

origin, bearer_token, existing_key, room_id, png_b64 = sys.argv[1:6]
png_bytes = base64.b64decode(png_b64)
batch_id = "0123456789abcdef01234567"
share_path = f"/__lmcp_share/{batch_id}/0_share-shot.png"
share_url = f"https://appassets.androidplatform.net{share_path}"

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

    ctx = browser.new_context(viewport={"width": 375, "height": 812}, has_touch=True, is_mobile=True)
    page = ctx.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
    page.on(
        "console",
        lambda m: errors.append(f"console: {m.text}")
        if m.type == "error"
        and "WebSocket connection to 'wss://appassets.androidplatform.net" not in m.text
        and "net::ERR_FAILED" not in m.text
        else None,
    )

    def serve_embedded(route):
        parsed = urlparse(route.request.url)
        req_path = parsed.path or "/"
        if req_path == share_path:
            route.fulfill(status=200, content_type="image/png", headers={"cache-control": "no-store"}, body=png_bytes)
            return
        if req_path.startswith("/api/ui/events") or req_path.startswith("/api/ui/stream"):
            route.abort()
            return
        suffix = req_path + (("?" + parsed.query) if parsed.query else "")
        headers = dict(route.request.headers)
        headers["origin"] = "https://appassets.androidplatform.net"
        if not headers.get("authorization") and (req_path.startswith("/remote/chat") or req_path.startswith("/api/")):
            headers["authorization"] = "Bearer " + bearer_token
        resp = route.fetch(url=origin + suffix, headers=headers)
        route.fulfill(response=resp)

    ctx.route("https://appassets.androidplatform.net/**", serve_embedded)

    page.add_init_script(f"""(() => {{
        window.__mockShare = '';
        window.__releasedBatches = [];
        window.mcpMobile = {{
            getPlatform: () => 'android',
            getApiBaseUrl: () => 'https://appassets.androidplatform.net',
            getAuthToken: () => {json.dumps(bearer_token)},
            listDevicesJson: () => JSON.stringify([{{
                deviceId: 'share-dev-1',
                alias: 'ShareHost',
                origin: 'https://appassets.androidplatform.net',
                publicUrl: 'https://appassets.androidplatform.net',
                lanCandidates: [],
                token: {json.dumps(bearer_token)},
                lastActiveAt: Date.now()
            }}]),
            getActiveDeviceJson: () => JSON.stringify({{
                deviceId: 'share-dev-1',
                alias: 'ShareHost',
                origin: 'https://appassets.androidplatform.net',
                publicUrl: 'https://appassets.androidplatform.net',
                lanCandidates: [],
                token: {json.dumps(bearer_token)},
                lastActiveAt: Date.now()
            }}),
            consumePendingNativeShareJson: () => {{
                const cur = window.__mockShare;
                window.__mockShare = '';
                return cur;
            }},
            releaseNativeShareBatch: (id) => {{
                window.__releasedBatches.push(String(id || ''));
            }},
            consumePendingNativeDropJson: () => '',
            hapticTick: () => {{}},
            syncTheme: () => {{}},
            getSafeInsetsJson: () => '{{"top":0,"bottom":0,"left":0,"right":0,"imeBottom":0}}'
        }};
    }})();""")

    page.goto("https://appassets.androidplatform.net/remote/chat", wait_until="networkidle")
    page.evaluate("() => { localStorage.setItem('lmcp_ui_lang', 'zh'); }")
    page.reload(wait_until="networkidle")
    page.wait_for_selector(f'.session-item[data-id="{existing_key}"]', timeout=8000)

    # 1. Trigger native share while on mobile session list -> MUST pop up target picker modal!
    page.evaluate(f"""() => {{
        window.__mockShare = JSON.stringify({{
            batchId: {json.dumps(batch_id)},
            source: "android_share",
            files: [{{ name: "share-shot.png", mimeType: "image/png", size: {len(png_bytes)}, shareUrl: {json.dumps(share_url)} }}],
            texts: ["Article Title\\\\nhttps://example.com/shared"],
            skippedLarge: 0,
            skippedCount: 0,
        }});
        window.__lmcpOnNativeShareReady();
    }}""")
    page.wait_for_selector(".drop-target-modal", timeout=6000)
    modal_html = page.locator(".drop-target-modal").inner_html()
    modal_text = page.locator(".drop-target-modal").inner_text()
    assert "SHARE // ROUTE" in modal_text, f"Missing SHARE // ROUTE in {modal_text}"
    assert page.locator(".drop-target-modal .drop-preview-thumb").count() == 1, f"Missing thumb in {modal_html}"
    if room_id:
        assert page.locator(f'.drop-target-modal [data-action="drop-pick-room"][data-id="{room_id}"]').count() == 1, f"Missing room {room_id} in {modal_html}"
    assert page.locator(f'.drop-target-modal [data-action="drop-pick-session"][data-id="{existing_key}"]').count() == 1, f"Missing session {existing_key} in {modal_html}"
    assert page.evaluate("() => window.__releasedBatches") == [batch_id], "Must release native share cache after fetch"

    # 2. Verify all 7 responsive viewports: zero horizontal overflow & modal inside viewport & font-size >= 13px
    for w, h in [(375, 812), (768, 1024), (1024, 768), (1180, 820), (1440, 900), (2560, 1080), (812, 375)]:
        page.set_viewport_size({"width": w, "height": h})
        page.wait_for_timeout(80)
        metrics = page.evaluate("""() => {
            const modal = document.querySelector('.drop-target-modal');
            const rect = modal.getBoundingClientRect();
            const badFonts = [];
            for (const el of modal.querySelectorAll('span, h3, button, input, div')) {
                const text = (el.textContent || '').trim();
                if (!text && el.tagName !== 'INPUT') continue;
                const fs = parseFloat(getComputedStyle(el).fontSize || '0');
                if (fs > 0 && fs < 12.9) badFonts.push([el.className, fs]);
            }
            return {
                overflowX: document.documentElement.scrollWidth - window.innerWidth,
                rect: { x: rect.x, y: rect.y, right: rect.right, bottom: rect.bottom },
                badFonts,
            };
        }""")
        assert metrics["overflowX"] <= 1, f"Overflow at {w}x{h}: {metrics}"
        assert metrics["rect"]["x"] >= -1 and metrics["rect"]["right"] <= w + 1, f"X out of bounds at {w}x{h}: {metrics}"
        assert metrics["rect"]["y"] >= -1 and metrics["rect"]["bottom"] <= h + 1, f"Y out of bounds at {w}x{h}: {metrics}"
        assert not metrics["badFonts"], f"Font < 13px at {w}x{h}: {metrics['badFonts']}"

    page.set_viewport_size({"width": 375, "height": 812})
    page.wait_for_timeout(80)

    # 3. Search filters rooms vs sessions cleanly
    if room_id:
        page.fill("#drop-target-search", "Share Room")
        page.wait_for_timeout(80)
        assert page.locator(f'.drop-target-modal [data-action="drop-pick-room"][data-id="{room_id}"]').count() == 1
        assert page.locator(f'.drop-target-modal [data-action="drop-pick-session"][data-id="{existing_key}"]').count() == 0
    else:
        page.fill("#drop-target-search", "no-match-xyz")
        page.wait_for_timeout(80)
        assert page.locator(f'.drop-target-modal [data-action="drop-pick-session"][data-id="{existing_key}"]').count() == 0
        page.fill("#drop-target-search", "Share target")
        page.wait_for_timeout(80)
        assert page.locator(f'.drop-target-modal [data-action="drop-pick-session"][data-id="{existing_key}"]').count() == 1
    page.fill("#drop-target-search", "")
    page.wait_for_timeout(80)

    # 4. Pick existing session -> switches to session, fills text + uploads image, does NOT auto-send!
    page.click(f'.drop-target-modal [data-action="drop-pick-session"][data-id="{existing_key}"]')
    page.wait_for_selector("#composer-input", timeout=6000)
    page.wait_for_selector(".composer-att-chip:not(.is-uploading)", timeout=8000)
    composer_val = page.input_value("#composer-input")
    assert "https://example.com/shared" in composer_val, f"Session composer got: {composer_val!r}, errors={errors}"
    assert page.locator(".modal-backdrop .drop-target-modal").count() == 0, "Modal must close after picking session"
    page.wait_for_function("() => document.querySelectorAll('.drop-target-modal').length === 0", timeout=3000)

    # 5. Trigger second share while inside that session -> pins it as Current, then pick Group Room!
    page.evaluate(f"""() => {{
        window.__mockShare = JSON.stringify({{
            batchId: "",
            source: "android_share",
            files: [],
            texts: ["For room draft"],
            skippedLarge: 0,
            skippedCount: 0,
        }});
        window.__lmcpOnNativeShareReady();
    }}""")
    page.wait_for_selector(".drop-target-modal .drop-target-badge", timeout=5000)
    assert page.locator(f'.drop-target-modal .drop-target-session-row.is-current[data-id="{existing_key}"]').count() == 1
    if room_id:
        page.click(f'.drop-target-modal [data-action="drop-pick-room"][data-id="{room_id}"]')
        page.wait_for_selector("#room-composer-input", timeout=6000)
        page.wait_for_function("() => (document.getElementById('room-composer-input')?.value || '').includes('For room draft')", timeout=6000)
        assert "For room draft" in page.input_value("#room-composer-input"), f"Room draft got: {page.input_value('#room-composer-input')!r}"
    else:
        page.click(f'.drop-target-modal [data-action="drop-pick-session"][data-id="{existing_key}"]')
        page.wait_for_function("() => (document.getElementById('composer-input')?.value || '').includes('For room draft')", timeout=6000)
        assert "https://example.com/shared" in page.input_value("#composer-input")
        assert "For room draft" in page.input_value("#composer-input")

    # 6. Trigger third share -> pick New Chat -> lands in inline Draft Session with content pre-filled
    page.evaluate(f"""() => {{
        window.__mockShare = JSON.stringify({{
            batchId: {json.dumps(batch_id)},
            source: "android_share",
            files: [{{ name: "share-shot.png", mimeType: "image/png", size: {len(png_bytes)}, shareUrl: {json.dumps(share_url)} }}],
            texts: ["New chat from share"],
            skippedLarge: 0,
            skippedCount: 0,
        }});
        window.__lmcpOnNativeShareReady();
    }}""")
    page.wait_for_selector('.drop-target-modal [data-action="drop-pick-new-session"]', timeout=5000)
    page.click('.drop-target-modal [data-action="drop-pick-new-session"]')
    page.wait_for_selector(".draft-session-stage", timeout=6000)
    page.wait_for_selector(".composer-att-chip:not(.is-uploading)", timeout=8000)
    assert "New chat from share" in page.input_value("#composer-input"), f"Draft input got: {page.input_value('#composer-input')!r}"

    assert not errors, f"Unexpected page/console errors: {errors}"
    print("MOBILE_SHARE_E2E_OK")
    browser.close()
`;

  const res = await runPythonAsync(pyBin, ["-c", pyScript, origin, bearerToken, existingSessionKey, roomId, PNG_B64]);
  assert.equal(res.status, 0, `Mobile share E2E failed:\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`);
  if (res.stdout.includes("NO_BROWSER")) {
    skipOrFailPlaywright(t, "No browser available");
    return;
  }
  assert.match(res.stdout, /MOBILE_SHARE_E2E_OK/);
});
