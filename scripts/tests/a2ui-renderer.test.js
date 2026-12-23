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
import { createUiRouter } from "../../src/ui/api.js";
import { UI_STATIC_ASSET_DEFS } from "../../src/ui/static-assets.js";
import { detectMcpA2uiMime, enrichToolStepWithOutput } from "../../src/ui/tool-normalizer.js";
import { renderMarkdown } from "../../src/ui/public/markdown.js";
import {
  A2UI_BASIC_CATALOG_ID,
  A2UI_LIMITS,
  A2UI_LOCALMCP_CATALOG_ID,
  A2UI_MIME_TYPE,
  authorizeFunctionCall,
  buildA2uiCatalogRegistry,
  extractA2uiPayloadFromMcpOutput,
  handleA2uiButtonClick,
  isA2uiFenceLang,
  parseA2uiSurfaceStream,
  renderA2uiSurfaceHtml,
  renderA2uiToolOutputHtml,
  resolveJsonPointer,
  safeJsonParseBounded,
  sanitizeA2uiUrl,
  setJsonPointer,
} from "../../src/ui/public/a2ui-renderer.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

function buildSampleMessages() {
  return [
    {
      version: "1.0",
      createSurface: {
        surfaceId: "deploy_review",
        catalogId: A2UI_BASIC_CATALOG_ID,
        components: [
          { id: "root", component: "Card", child: "layout" },
          { id: "layout", component: "Column", children: ["heading", "summary_table", "div1", "review_form"] },
          {
            id: "heading",
            component: "Text",
            text: { "@call": "formatString", args: { value: "Release check for **${/service/name}** (`${/service/env}`)" } },
          },
          {
            id: "summary_table",
            component: "Table",
            "@catalogId": A2UI_LOCALMCP_CATALOG_ID,
            title: "Service Checks",
            columns: [
              { key: "check", label: "Check" },
              { key: "status", label: "Status" },
            ],
            rows: { "@path": "/checks" },
          },
          { id: "div1", component: "Divider" },
          {
            id: "review_form",
            component: "Form",
            "@catalogId": A2UI_LOCALMCP_CATALOG_ID,
            title: "Approval Draft",
            children: ["note_field", "notify_box", "env_picker", "actions_row"],
          },
          {
            id: "note_field",
            component: "TextField",
            label: "Operator Note",
            value: { "@path": "/form/note" },
            placeholder: "Enter approval note",
            "@checks": [
              {
                condition: { "@call": "required", args: { value: { "@path": "/form/note" } } },
                message: "Operator note is required",
              },
            ],
          },
          {
            id: "notify_box",
            component: "CheckBox",
            label: "Notify on-call channel",
            value: { "@path": "/form/notify" },
          },
          {
            id: "env_picker",
            component: "ChoicePicker",
            label: "Target Window",
            variant: "mutuallyExclusive",
            value: { "@path": "/form/window" },
            options: [
              { label: "Immediate", value: "now" },
              { label: "Maintenance", value: "maint" },
            ],
          },
          { id: "actions_row", component: "Row", justify: "end", children: ["docs_btn", "submit_btn"] },
          {
            id: "docs_btn",
            component: "Button",
            child: "docs_label",
            variant: "borderless",
            action: { functionCall: { "@call": "openUrl", args: { url: "https://a2ui.org/specification/v1.0-a2ui/" } } },
          },
          { id: "docs_label", component: "Text", text: "Spec Docs" },
          {
            id: "submit_btn",
            component: "Button",
            child: "submit_label",
            variant: "primary",
            action: {
              event: {
                name: "approve_release",
                userMessage: "Prepare release approval",
                context: { service: { "@path": "/service/name" } },
              },
            },
          },
          { id: "submit_label", component: "Text", text: "Fill Draft" },
        ],
        dataModel: {
          service: { name: "local-mcp", env: "staging" },
          checks: [
            { check: "Syntax", status: "PASS" },
            { check: "Layout Gate", status: "PASS" },
          ],
          form: { note: "Initial check passed", notify: true, window: ["maint"] },
        },
      },
    },
  ];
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

test("A2UI static asset is registered and CSS meets >=13px font and <=3px radius rules", () => {
  const asset = UI_STATIC_ASSET_DEFS.find((d) => d.routePath === "/assets/a2ui-renderer.js");
  assert.ok(asset, "/assets/a2ui-renderer.js must be registered in UI_STATIC_ASSET_DEFS");
  assert.equal(asset.relFile, "a2ui-renderer.js");

  const css = readFileSync(path.join(REPO_ROOT, "src", "ui", "public", "styles.css"), "utf8");
  const start = css.indexOf("/* A2UI v1.0 declarative surfaces */");
  assert.ok(start >= 0, "Expected A2UI style block in styles.css");
  const block = css.slice(start);
  assert.equal(/font-size:\s*(?:1[0-2]|[0-9])(?:\.\d+)?px/i.test(block), false);
  for (const m of block.matchAll(/border-radius:\s*([0-9]+(?:\.[0-9]+)?)px/gi)) {
    assert.ok(Number(m[1]) <= 3, `A2UI border-radius exceeds 3px: ${m[0]}`);
  }
});

test("A2UI v1.0 parser supports createSurface, updateComponents, updateDataModel, List templates, and deleteSurface", () => {
  const stream = [
    {
      version: "1.0",
      createSurface: {
        surfaceId: "tasks",
        components: [
          { id: "root", component: "Column", children: ["list"] },
          { id: "list", component: "List", children: { componentId: "item_tpl", path: "/items" } },
          {
            id: "item_tpl",
            component: "Text",
            text: { "@call": "formatString", args: { value: "${title} (#${id})" } },
          },
        ],
        dataModel: { items: [{ id: 1, title: "Alpha" }] },
      },
    },
    {
      version: "1.0",
      updateDataModel: {
        surfaceId: "tasks",
        path: "/items",
        value: [{ id: 1, title: "Alpha" }, { id: 2, title: "Beta" }],
      },
    },
    {
      version: "1.0",
      updateComponents: {
        surfaceId: "tasks",
        components: [
          { id: "note", component: "Text", text: "Updated note", variant: "caption" },
          { id: "root", component: "Column", children: ["list", "note"] },
        ],
      },
    },
    {
      version: "1.0",
      updateDataModel: {
        surfaceId: "tasks",
        path: "/temp",
        value: "remove-me",
      },
    },
    {
      version: "1.0",
      updateDataModel: {
        surfaceId: "tasks",
        path: "/temp",
        value: null,
      },
    },
  ];
  const parsed = parseA2uiSurfaceStream(stream);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.activeSurfaces.length, 1);
  assert.equal(parsed.activeSurfaces[0].dataModel.temp, undefined);
  assert.equal(parsed.activeSurfaces[0].dataModel.items.length, 2);

  const html = renderA2uiSurfaceHtml(stream);
  assert.ok(html.includes("Alpha (#1)"));
  assert.ok(html.includes("Beta (#2)"));
  assert.ok(html.includes("Updated note"));

  const deleted = parseA2uiSurfaceStream([
    ...stream,
    { version: "1.0", deleteSurface: { surfaceId: "tasks" } },
  ]);
  assert.equal(deleted.ok, false);
  assert.equal(deleted.activeSurfaces.length, 0);
});

test("A2UI v1.0 renders Card, Form, Table, TextField, CheckBox, ChoicePicker, Button in Markdown fences and falls back cleanly on malformed/oversized JSON", () => {
  assert.equal(isA2uiFenceLang("application/a2ui+json"), true);
  assert.equal(isA2uiFenceLang("a2ui"), true);
  assert.equal(isA2uiFenceLang("json"), false);

  const validMd = `Here is a card:\n\n\`\`\`application/a2ui+json\n${JSON.stringify(buildSampleMessages(), null, 2)}\n\`\`\``;
  const html = renderMarkdown(validMd);
  assert.ok(html.includes('class="a2ui-host"'));
  assert.ok(html.includes('class="a2ui-card"'));
  assert.ok(html.includes('class="a2ui-table"'));
  assert.ok(html.includes('class="a2ui-form"'));
  assert.ok(html.includes("Release check for <strong>local-mcp</strong>"));
  assert.ok(html.includes("Layout Gate"));
  assert.ok(html.includes('value="Initial check passed"'));
  assert.ok(html.includes('data-a2ui-event-name="approve_release"'));
  assert.ok(html.includes('data-a2ui-url="https://a2ui.org/specification/v1.0-a2ui/"'));
  assert.ok(!html.includes("<script"), "Rendered A2UI must never emit inline script tags");
  assert.ok(!/\son[a-z]+=/i.test(html), "Rendered A2UI must never emit inline on* event handlers");

  const truncatedMd = '```application/a2ui+json\n{"version":"1.0","createSurface":{"surfaceId":"broken"';
  const fallbackHtml = renderMarkdown(truncatedMd);
  assert.ok(!fallbackHtml.includes('class="a2ui-host"'));
  assert.ok(fallbackHtml.includes("md-code-card"));

  const huge = JSON.stringify({
    version: "1.0",
    createSurface: {
      surfaceId: "huge",
      components: [{ id: "root", component: "Text", text: "x".repeat(A2UI_LIMITS.maxBytes + 512) }],
    },
  });
  assert.equal(safeJsonParseBounded(huge).code, "PAYLOAD_TOO_LARGE");
  assert.equal(renderA2uiSurfaceHtml(huge), "");

  let nested = { id: "leaf", component: "Text", text: "ok" };
  for (let i = 0; i < A2UI_LIMITS.maxDepth + 4; i += 1) {
    nested = { wrap: nested };
  }
  assert.equal(safeJsonParseBounded(JSON.stringify(nested)).code, "MAX_DEPTH_EXCEEDED");

  const tooMany = Array.from({ length: A2UI_LIMITS.maxComponents + 5 }, (_, i) => ({
    id: i === 0 ? "root" : `c_${i}`,
    component: "Text",
    text: "hi",
  }));
  const tooManyRes = parseA2uiSurfaceStream({
    version: "1.0",
    createSurface: { surfaceId: "many", components: tooMany },
  });
  assert.equal(tooManyRes.ok, false);
  assert.equal(tooManyRes.code, "TOO_MANY_COMPONENTS");
});

test("A2UI security enforces XSS escaping, URL allowlist, prototype pollution guards, allowedCallers, and requiresUserActivation", () => {
  const badSurfaceIdPayload = {
    version: "1.0",
    createSurface: {
      surfaceId: 's" onclick="alert(1)',
      components: [{ id: "root", component: "Text", text: "nope" }],
    },
  };
  assert.equal(renderA2uiSurfaceHtml(badSurfaceIdPayload), "", "Invalid surfaceId with attribute breakout chars must be rejected");

  const xssPayload = {
    version: "1.0",
    createSurface: {
      surfaceId: "xss_check",
      components: [
        { id: "root", component: "Column", children: ["t", "tbl", "bad_url", "bad_fn"] },
        { id: "t", component: "Text", text: '<script>alert(1)</script><img src=x onerror="evil()">' },
        {
          id: "tbl",
          component: "Table",
          columns: [{ key: "val", label: "<b>Header</b>" }],
          rows: [{ val: '<svg onload="bad()">' }],
        },
        {
          id: "bad_url",
          component: "Button",
          child: "bad_url_txt",
          action: { functionCall: { "@call": "openUrl", args: { url: "javascript:alert(1)" } } },
        },
        { id: "bad_url_txt", component: "Text", text: "Bad JS Link" },
        {
          id: "bad_fn",
          component: "Button",
          child: "bad_fn_txt",
          action: { functionCall: { "@call": "execShell", args: { cmd: "id" } } },
        },
        { id: "bad_fn_txt", component: "Text", text: "Forbidden Fn" },
      ],
    },
  };
  const xssHtml = renderA2uiSurfaceHtml(xssPayload);
  assert.ok(!xssHtml.includes("<script>"));
  assert.ok(!xssHtml.includes("<img "));
  assert.ok(!xssHtml.includes("<svg "));
  assert.ok(!xssHtml.includes("javascript:"));
  assert.ok(xssHtml.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
  assert.ok(xssHtml.includes("is-blocked"), "Unsafe openUrl and unknown function buttons must render disabled/blocked");

  assert.equal(sanitizeA2uiUrl("https://example.com/ok"), "https://example.com/ok");
  assert.equal(sanitizeA2uiUrl("http://127.0.0.1:8080/x"), "http://127.0.0.1:8080/x");
  assert.equal(sanitizeA2uiUrl("javascript:alert(1)"), "");
  assert.equal(sanitizeA2uiUrl("data:text/html,<script>1</script>"), "");
  assert.equal(sanitizeA2uiUrl("https://user:pass@example.com/"), "");

  // Prototype pollution blocked in JSON parse, JSON pointer get/set, and surface stream
  const protoJson = '{"version":"1.0","__proto__":{"polluted":true},"createSurface":{"surfaceId":"p","components":[{"id":"root","component":"Text","text":"ok"}]}}';
  assert.equal(safeJsonParseBounded(protoJson).code, "FORBIDDEN_KEY");
  assert.equal(({}).polluted, undefined);
  assert.equal(resolveJsonPointer({ a: 1 }, "/__proto__/toString"), undefined);
  const untouched = setJsonPointer({ safe: 1 }, "/constructor/prototype/evil", true);
  assert.equal(untouched.safe, 1);
  assert.equal(({}).evil, undefined);

  // Catalog invariant: requiresUserActivation: true MUST have allowedCallers: "rendererOnly"
  assert.throws(
    () =>
      buildA2uiCatalogRegistry({
        dangerous: { returnType: "void", allowedCallers: "rendererOrAgent", requiresUserActivation: true },
      }),
    /allowedCallers='rendererOnly'/
  );

  // Caller and activation policy enforcement
  assert.equal(authorizeFunctionCall({ functionName: "openUrl", caller: "agent", userActivated: true }).ok, false);
  assert.equal(authorizeFunctionCall({ functionName: "openUrl", caller: "renderer", userActivated: false }).code, "USER_ACTIVATION_REQUIRED");
  assert.equal(authorizeFunctionCall({ functionName: "openUrl", caller: "renderer", userActivated: true }).ok, true);

  const agentCallAttempt = parseA2uiSurfaceStream([
    {
      version: "1.0",
      createSurface: { surfaceId: "s1", components: [{ id: "root", component: "Text", text: "hi" }] },
    },
    {
      version: "1.0",
      callRendererFunction: {
        functionCallId: "fc_1",
        callFunction: { "@call": "openUrl", catalogId: A2UI_BASIC_CATALOG_ID, args: { url: "https://example.com" } },
      },
    },
  ]);
  assert.equal(agentCallAttempt.ok, true);
  assert.equal(agentCallAttempt.errors.length, 1);
  assert.equal(agentCallAttempt.errors[0].code, "CALLER_NOT_ALLOWED");

  // Direct handler blocks untrusted synthetic clicks
  const mockBtn = {
    getAttribute(name) {
      if (name === "data-a2ui-kind") return "event";
      if (name === "data-a2ui-event-name") return "approve";
      if (name === "data-a2ui-surface-id") return "s1";
      if (name === "data-a2ui-component-id") return "b1";
      if (name === "data-a2ui-context") return "{}";
      return "";
    },
    closest() {
      return null;
    },
  };
  let draftCalled = false;
  const blockedRes = handleA2uiButtonClick(mockBtn, { isTrusted: false }, { onDraft: () => { draftCalled = true; } });
  assert.equal(blockedRes.ok, false);
  assert.equal(blockedRes.blocked, true);
  assert.equal(blockedRes.code, "USER_ACTIVATION_REQUIRED");
  assert.equal(draftCalled, false);

  let capturedEnvelope = null;
  const allowedRes = handleA2uiButtonClick(
    mockBtn,
    { isTrusted: true },
    { caller: "renderer", onDraft: (_text, env) => { capturedEnvelope = env; } }
  );
  assert.equal(allowedRes.ok, true);
  assert.equal(capturedEnvelope.version, "1.0");
  assert.equal(capturedEnvelope.action.name, "approve");
  assert.equal(capturedEnvelope.action.surfaceId, "s1");

  const agentCallerRes = handleA2uiButtonClick(
    mockBtn,
    { isTrusted: true },
    { caller: "agent", onDraft: () => { draftCalled = true; } }
  );
  assert.equal(agentCallerRes.ok, false);
  assert.equal(agentCallerRes.code, "CALLER_NOT_ALLOWED");
  assert.equal(draftCalled, false);
});

test("MCP application/a2ui+json embedded resource passthrough works without breaking normal tool outputs", () => {
  const mcpToolResult = {
    content: [
      { type: "text", text: "Interactive status card attached." },
      {
        type: "resource",
        resource: {
          uri: "a2ui://localmcp/deploy-review",
          mimeType: A2UI_MIME_TYPE,
          text: JSON.stringify({ messages: buildSampleMessages() }),
        },
      },
    ],
  };

  const extracted = extractA2uiPayloadFromMcpOutput(mcpToolResult);
  assert.equal(extracted.ok, true);
  assert.equal(extracted.source, "mcp-resource");
  assert.equal(extracted.uri, "a2ui://localmcp/deploy-review");

  assert.equal(detectMcpA2uiMime(mcpToolResult), A2UI_MIME_TYPE);
  const step = enrichToolStepWithOutput({ id: "t1", name: "mcp_render_card", variant: "tool" }, mcpToolResult);
  assert.equal(step.a2uiMimeType, A2UI_MIME_TYPE);
  assert.equal(step.hasDetail, true);

  const rendered = renderA2uiToolOutputHtml(step.outputPreview);
  assert.ok(rendered.includes('class="a2ui-host"'));
  assert.ok(rendered.includes("Approval Draft"));

  // Normal plain tool output and prose merely mentioning the MIME type stay untouched
  assert.equal(detectMcpA2uiMime({ output: "plain stdout" }, "plain stdout"), "");
  assert.equal(detectMcpA2uiMime(null, "log line mentioning application/a2ui+json in prose"), "");
  assert.equal(renderA2uiToolOutputHtml("plain stdout"), "");
});

test("Playwright E2E verifies live A2UI rendering, draft-only button action, blocked synthetic click, light/dark themes, and mobile/desktop layouts", async (t) => {
  const pyBin = resolvePythonPlaywrightBin();
  if (!pyBin) {
    skipOrFailPlaywright(t, "Python playwright package is unavailable in this environment");
    return;
  }

  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "lmcp-a2ui-e2e-"));
  const home = path.join(tmpRoot, "home");
  const repo = path.join(tmpRoot, "repo");
  const agSid = "aaaa1111-2222-4333-8444-bbbbbbbbbbbb";
  const agLogs = path.join(home, ".gemini", "antigravity", "brain", agSid, ".system_generated", "logs");
  mkdirSync(agLogs, { recursive: true });
  mkdirSync(repo, { recursive: true });

  const assistantMarkdown = [
    "Review the deployment card below:",
    "",
    "```application/a2ui+json",
    JSON.stringify(buildSampleMessages(), null, 2),
    "```",
  ].join("\n");

  writeFileSync(
    path.join(agLogs, "transcript.jsonl"),
    [
      JSON.stringify({ type: "USER_INPUT", source: "USER", status: "DONE", content: "Show deployment card" }),
      JSON.stringify({ type: "PLANNER_RESPONSE", status: "DONE", content: assistantMarkdown }),
    ].join("\n") + "\n",
    "utf8"
  );

  const secret = "a2ui-e2e-secret-98765";
  const config = createRuntimeConfig({
    cwd: repo,
    env: {
      SECRET_KEY: secret,
      CONNECTION_MODE: "tunnel",
      LOCAL_CONTROL_ROOTS: repo,
      ALLOW_AGENTS: "1",
      ALLOW_WRITES: "1",
      ALLOW_SHELL: "1",
      MCP_SERVER_NAME: "A2uiE2eHost",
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
          probe: () => ({ engine: "antigravity", installed: true, available: true, running: true, supportsPush: true, foregroundPush: true }),
        },
      ],
    ]),
  });
  const router = createUiRouter({ config, auth, audit, agentHub: hub, homeDir: home, dbPath: "" });
  const sendPosts = [];
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url || "/", "http://127.0.0.1");
    if (req.method === "POST" && /\/send\b/.test(u.pathname)) {
      sendPosts.push(u.pathname);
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
  const sessionUrl = `${origin}/remote/chat/${encodeURIComponent(config.state.deviceId)}/antigravity/session/${agSid}`;
  const loginRes = await fetch(`${origin}/api/ui/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ key: secret }),
  });
  assert.equal(loginRes.status, 200);
  const cookiePair = (loginRes.headers.get("set-cookie") || "").split(";", 1)[0];

  const pyScript = `
import asyncio
import json
import sys
from playwright.async_api import async_playwright

origin = sys.argv[1]
session_url = sys.argv[2]
ck_name, ck_val = sys.argv[3].split("=", 1)

async def main():
    async with async_playwright() as p:
        browser = await p.chromium.launch()
        results = {}
        try:
            for label, vp, dark in [
                ("desktop_light", {"width": 1280, "height": 800}, False),
                ("desktop_dark", {"width": 1280, "height": 800}, True),
                ("mobile_light", {"width": 390, "height": 844}, False),
                ("mobile_dark", {"width": 390, "height": 844}, True),
            ]:
                ctx = await browser.new_context(viewport=vp, color_scheme="dark" if dark else "light")
                await ctx.add_cookies([{"name": ck_name, "value": ck_val, "url": origin}])
                page = await ctx.new_page()
                page_errors = []
                page.on("pageerror", lambda err: page_errors.append(str(err)))
                await page.goto(session_url, wait_until="networkidle")
                await page.wait_for_selector(".a2ui-surface", timeout=15000)
                if dark:
                    await page.evaluate("() => document.documentElement.classList.add('dark')")
                else:
                    await page.evaluate("() => document.documentElement.classList.remove('dark')")
                await page.wait_for_timeout(120)

                metrics = await page.evaluate("""() => {
                    const surf = document.querySelector('.a2ui-surface');
                    const overflow = document.documentElement.scrollWidth - window.innerWidth;
                    const smallFonts = [];
                    const badRadii = [];
                    for (const el of surf.querySelectorAll('*')) {
                        const st = getComputedStyle(el);
                        if (st.display === 'none' || st.visibility === 'hidden') continue;
                        const r = el.getBoundingClientRect();
                        if (r.width <= 0 || r.height <= 0) continue;
                        const hasText = Array.from(el.childNodes).some(n => n.nodeType === 3 && n.textContent.trim().length > 0);
                        if (hasText && parseFloat(st.fontSize) < 12.9) {
                            smallFonts.push([el.tagName, el.className, st.fontSize]);
                        }
                        const isNativeRadio = el.tagName === 'INPUT' && el.type === 'radio' && st.appearance !== 'none';
                        for (const prop of ['borderTopLeftRadius','borderTopRightRadius','borderBottomLeftRadius','borderBottomRightRadius']) {
                            const val = String(st[prop] || '');
                            // Newer Chromium UA stylesheets compute 50% on native circular radios; keep <= 3px strict for all other elements.
                            if (isNativeRadio && val === '50%') continue;
                            if (parseFloat(val) > 3.1) badRadii.push([el.tagName, el.className, val]);
                        }
                    }
                    return {
                        overflow,
                        surfaceBg: getComputedStyle(surf).backgroundColor,
                        smallFonts,
                        badRadii,
                        hasTable: Boolean(surf.querySelector('.a2ui-table')),
                        hasForm: Boolean(surf.querySelector('.a2ui-form')),
                    };
                }""")

                if label == "desktop_light":
                    # 1. Untrusted synthetic click MUST be blocked and leave composer empty
                    await page.evaluate("""() => {
                        const inp = document.querySelector('#composer-input');
                        if (inp) inp.value = '';
                        const btn = document.querySelector('.a2ui-btn[data-a2ui-event-name="approve_release"]');
                        btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
                    }""")
                    after_synth = await page.evaluate("() => document.querySelector('#composer-input')?.value || ''")

                    # 2. Fill form input and perform real trusted click
                    await page.fill('.a2ui-input[data-a2ui-field-id="note_field"]', 'Ready for canary')
                    await page.click('.a2ui-btn[data-a2ui-event-name="approve_release"]')
                    await page.wait_for_timeout(120)
                    after_real = await page.evaluate("() => document.querySelector('#composer-input')?.value || ''")

                    metrics["afterSynth"] = after_synth
                    metrics["afterReal"] = after_real

                metrics["pageErrors"] = page_errors
                results[label] = metrics
                await ctx.close()
        finally:
            await browser.close()
        print(json.dumps(results))

asyncio.run(main())
`;
  const scriptPath = path.join(tmpRoot, "verify_a2ui.py");
  writeFileSync(scriptPath, pyScript, "utf8");
  const run = await runPythonAsync(pyBin, [scriptPath, origin, sessionUrl, cookiePair], 90000);
  assert.equal(run.status, 0, `Playwright script failed: ${run.stderr}\n${run.stdout}`);

  const results = JSON.parse(run.stdout.trim().split("\n").pop());
  for (const [label, res] of Object.entries(results)) {
    assert.deepEqual(res.pageErrors, [], `${label} page errors`);
    assert.equal(res.hasTable, true, `${label} missing A2UI table`);
    assert.equal(res.hasForm, true, `${label} missing A2UI form`);
    assert.ok(res.overflow <= 1, `${label} horizontal overflow=${res.overflow}`);
    assert.deepEqual(res.smallFonts, [], `${label} sub-13px fonts: ${JSON.stringify(res.smallFonts)}`);
    assert.deepEqual(res.badRadii, [], `${label} radius > 3px: ${JSON.stringify(res.badRadii)}`);
  }
  assert.notEqual(results.desktop_light.surfaceBg, results.desktop_dark.surfaceBg, "Light and dark theme surface background must differ");
  assert.equal(results.desktop_light.afterSynth, "", "Synthetic untrusted click must NOT fill composer draft");
  assert.ok(results.desktop_light.afterReal.includes("Prepare release approval"), "Trusted click must populate composer draft");
  assert.ok(results.desktop_light.afterReal.includes("Ready for canary"), "Trusted click must collect live form input value");
  assert.deepEqual(sendPosts, [], "A2UI button click must NEVER auto-send a message");
});
