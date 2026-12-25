import { skipOrFailPlaywright } from "./helpers/playwright-gate.js";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { registerHooks } from "node:module";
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
  findEnclosingFunctionStart,
  matchDeclarationLabel,
  readWorkspaceTextWindow,
} from "../../src/ui/file-window.js";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "/assets/syntax-highlight.js") {
      return {
        shortCircuit: true,
        url: new URL("../../src/ui/public/syntax-highlight.js", import.meta.url).href,
      };
    }
    return nextResolve(specifier, context);
  },
});

const {
  annotateHighlightedLines,
  buildLineNumbersText,
  mergeFileWindowSlice,
  renderCodePreviewMarkup,
} = await import("../../src/ui/public/code-editor-helpers.js");

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

function resolvePythonPlaywrightBin() {
  const candidates = process.platform === "win32" ? ["python", "py"] : ["python3", "python"];
  for (const bin of candidates) {
    const probeArgs =
      bin === "py" ? ["-3", "-c", "import playwright; print('ok')"] : ["-c", "import playwright; print('ok')"];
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

function runPythonAsync(bin, args, timeoutMs = 120000) {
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
      try {
        child.kill();
      } catch {}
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

function build200kLinesJsFixture(filePath) {
  const lines = new Array(200000);
  for (let i = 1; i <= 200000; i += 1) {
    if (i % 100 === 1) {
      const fnIdx = Math.floor((i - 1) / 100);
      lines[i - 1] = `async function worker_${fnIdx}(ctx) {`;
    } else if (i % 100 === 0) {
      lines[i - 1] = `}`;
    } else {
      lines[i - 1] = `  const v_${i} = ctx.step(${i}); // row ${i}`;
    }
  }
  writeFileSync(filePath, `${lines.join("\n")}\n`, "utf8");
}

function buildMainCjsFixture(filePath) {
  const lines = [];
  for (let i = 1; i <= 2500; i += 1) {
    if (i === 2121) {
      lines.push("  async bootstrap() {");
    } else if (i === 2124) {
      lines.push('      const preferred = app.getLocale?.() || app.getPreferredSystemLanguages?.()?.[0] || "";');
    } else if (i % 60 === 1) {
      lines.push(`  async helper_${i}() {`);
    } else if (i % 60 === 0) {
      lines.push("  }");
    } else {
      lines.push(`    const lineVal_${i} = ${i};`);
    }
  }
  writeFileSync(filePath, `${lines.join("\n")}\n`, "utf8");
}

function buildReadmeZhFixture(filePath) {
  const lines = [];
  for (let i = 1; i <= 169; i += 1) {
    if (i === 1) lines.push("# LocalMCP Top Title");
    else if (i === 95) lines.push("<details>");
    else if (i === 96) lines.push("<summary>Details Block</summary>");
    else if (i === 97) lines.push("- **Connection key**: keep private");
    else if (i === 102) lines.push("</details>");
    else if (i === 104) lines.push("## 核心能力");
    else if (i === 105) lines.push("Target paragraph at line 105");
    else if (i === 147) lines.push("Target range end at line 147");
    else if (i === 169) lines.push("END_OF_README_169");
    else lines.push(`Readme line ${i}`);
  }
  writeFileSync(filePath, `${lines.join("\n")}\n`, "utf8");
}

function buildLargeMdFixture(filePath) {
  const lines = [];
  for (let i = 1; i <= 850; i += 1) {
    if (i === 1) lines.push("# Large Doc Top Title");
    else if (i === 595) lines.push("<details>");
    else if (i === 596) lines.push("<summary>Preceding Details</summary>");
    else if (i === 598) lines.push("</details>");
    else if (i === 600) lines.push("## Section 600");
    else if (i === 605) lines.push("```bash");
    else if (i === 606) lines.push("# shell comment should be ignored");
    else if (i === 607) lines.push("echo ok");
    else if (i === 608) lines.push("```");
    else if (i === 620) lines.push("Target line 620 inside Section 600");
    else if (i === 850) lines.push("END_OF_LARGE_850");
    else lines.push(`Doc row ${i}`);
  }
  writeFileSync(filePath, `${lines.join("\n")}\n`, "utf8");
}

function buildOversizedMdFixture(filePath) {
  const pad = "x".repeat(580);
  const lines = [];
  for (let i = 1; i <= 1000; i += 1) {
    if (i === 1) lines.push("# Oversized Doc Title");
    else if (i === 600) lines.push("## Oversized Section 600");
    else if (i === 620) lines.push(`Target oversized line 620 ${pad}`);
    else lines.push(`Oversized line ${i} ${pad}`);
  }
  writeFileSync(filePath, `${lines.join("\n")}\n`, "utf8");
}

test("readWorkspaceTextWindow streams 200,000-line files, aligns to function start, clamps EOF, and supports fast early stop", async (t) => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "lmcp-file-win-200k-"));
  t.after(() => rmSync(tmpDir, { recursive: true, force: true }));

  const hugePath = path.join(tmpDir, "huge-200k.js");
  build200kLinesJsFixture(hugePath);
  const { statSync } = await import("node:fs");
  const st = statSync(hugePath);
  assert.ok(st.size > 5 * 1024 * 1024, `Expected > 5MB fixture, got ${st.size}`);

  // 1. Default initial 500-line slice
  const first = await readWorkspaceTextWindow(hugePath, { fileSize: st.size, maxLines: 500 });
  assert.equal(first.startLine, 1);
  assert.equal(first.endLine, 500);
  assert.equal(first.lineCount, 500);
  assert.equal(first.totalLines, 200000);
  assert.equal(first.totalLinesExact, true);
  assert.equal(first.hasMoreAbove, false);
  assert.equal(first.hasMoreBelow, true);
  assert.equal(first.partial, true);
  assert.match(first.content.split("\n")[0], /^async function worker_0/);

  // 2. Anchor jump to line 150042 aligns upward to worker_1500 at line 150001 (+ lead context)
  const anchored = await readWorkspaceTextWindow(hugePath, {
    fileSize: st.size,
    line: 150042,
    maxLines: 500,
    alignFunction: true,
  });
  assert.equal(anchored.alignedToLine, 150001);
  assert.match(anchored.alignedSymbol, /async function worker_1500/);
  assert.equal(anchored.startLine, 149993);
  assert.equal(anchored.endLine, 150492);
  assert.equal(anchored.totalLines, 200000);
  assert.equal(anchored.hasMoreAbove, true);
  assert.equal(anchored.hasMoreBelow, true);
  const anchoredLines = anchored.content.split("\n");
  assert.equal(anchoredLines[150042 - anchored.startLine], "  const v_150042 = ctx.step(150042); // row 150042");

  // 3. Explicit upward expansion
  const upSlice = await readWorkspaceTextWindow(hugePath, {
    fileSize: st.size,
    startLine: 149493,
    endLine: 149992,
    maxLines: 500,
  });
  assert.equal(upSlice.startLine, 149493);
  assert.equal(upSlice.endLine, 149992);
  assert.equal(upSlice.lineCount, 500);

  // 4. Beyond-EOF line clamps gracefully to tail
  const clamped = await readWorkspaceTextWindow(hugePath, {
    fileSize: st.size,
    line: 999999,
    maxLines: 500,
  });
  assert.equal(clamped.clamped, true);
  assert.equal(clamped.startLine, 199501);
  assert.equal(clamped.endLine, 200000);
  assert.equal(clamped.hasMoreBelow, false);
  assert.equal(clamped.hasMoreAbove, true);

  // 5. Fast early stop when file exceeds exactCountMaxBytes threshold
  const earlyStop = await readWorkspaceTextWindow(hugePath, {
    fileSize: st.size,
    startLine: 1,
    maxLines: 200,
    exactCountMaxBytes: 1024,
  });
  assert.equal(earlyStop.startLine, 1);
  assert.equal(earlyStop.endLine, 200);
  assert.equal(earlyStop.totalLines, null);
  assert.equal(earlyStop.totalLinesExact, false);
  assert.equal(earlyStop.hasMoreBelow, true);
});

test("matchDeclarationLabel, findEnclosingFunctionStart, ultra-long line cap, CRLF, and BOM work cleanly", async (t) => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "lmcp-file-win-edge-"));
  t.after(() => rmSync(tmpDir, { recursive: true, force: true }));

  assert.ok(matchDeclarationLabel("  async bootstrap() {", ".cjs"));
  assert.equal(matchDeclarationLabel("    if (preferred) {", ".cjs"), "");
  assert.equal(matchDeclarationLabel("    for (let i = 0; i < n; i++) {", ".js"), "");
  assert.ok(matchDeclarationLabel("def process_order(order_id):", ".py"));
  assert.ok(matchDeclarationLabel("func (s *Server) Start() error {", ".go"));
  assert.ok(matchDeclarationLabel("pub async fn handle_req() {", ".rs"));
  assert.ok(matchDeclarationLabel("## Section Title", ".md"));

  const found = findEnclosingFunctionStart(
    [
      { lineNo: 2120, text: "" },
      { lineNo: 2121, text: "  async bootstrap() {" },
      { lineNo: 2122, text: "    if (!ok) {" },
      { lineNo: 2123, text: "      try {" },
      { lineNo: 2124, text: "        const preferred = app.getLocale();" },
    ],
    2124,
    ".cjs"
  );
  assert.equal(found.line, 2121);

  // Single 40 KB minified line + CRLF + BOM
  const minifiedPath = path.join(tmpDir, "bundle.min.js");
  const bom = Buffer.from([0xef, 0xbb, 0xbf]);
  const longLine = Buffer.from(`${"x".repeat(40000)}\r\nconst second = 2;\r\n`, "utf8");
  writeFileSync(minifiedPath, Buffer.concat([bom, longLine]));
  const res = await readWorkspaceTextWindow(minifiedPath, {
    fileSize: bom.length + longLine.length,
    maxLines: 50,
    maxSingleLineBytes: 1024,
  });
  assert.equal(res.lineTruncated, true);
  assert.equal(res.partial, true);
  assert.equal(res.totalLines, 2);
  const outLines = res.content.split("\n");
  assert.ok(outLines[0].endsWith(" ..."));
  assert.ok(outLines[0].length <= 1030);
  assert.equal(outLines[1], "const second = 2;");

  // Markdown fenced code blocks must not masquerade as section headings
  const mdFound = findEnclosingFunctionStart(
    [
      { lineNo: 10, text: "## Real Heading" },
      { lineNo: 11, text: "```bash" },
      { lineNo: 12, text: "# shell comment" },
      { lineNo: 13, text: "echo hi" },
      { lineNo: 14, text: "```" },
      { lineNo: 15, text: "paragraph after fence" },
    ],
    15,
    ".md"
  );
  assert.equal(mdFound.line, 10);
  assert.equal(mdFound.symbol, "## Real Heading");

  // Large Markdown anchor starts directly at the matched heading (0 lead context)
  const largeMdPath = path.join(tmpDir, "large-align.md");
  buildLargeMdFixture(largeMdPath);
  const mdAnchored = await readWorkspaceTextWindow(largeMdPath, {
    fileExt: ".md",
    line: 620,
    maxLines: 500,
    alignFunction: true,
  });
  assert.equal(mdAnchored.alignedToLine, 600);
  assert.equal(mdAnchored.alignedSymbol, "## Section 600");
  assert.equal(mdAnchored.startLine, 600);
  assert.equal(mdAnchored.hasMoreAbove, true);
  assert.equal(mdAnchored.partial, true);
  assert.equal(mdAnchored.content.split("\n")[0], "## Section 600");
});

test("code-editor-helpers supports offset line numbers, baseLine highlight, and sliding mergeFileWindowSlice", () => {
  assert.equal(buildLineNumbersText(4, 2109), "2109\n2110\n2111\n2112");

  const annotated = annotateHighlightedLines("lineA\nlineB\nlineC", 2110, 2110, 2109);
  assert.ok(annotated.includes('class="wb-code-line" data-line="2109"'));
  assert.ok(annotated.includes('class="wb-code-line is-target" data-line="2110"'));
  assert.ok(annotated.includes('class="wb-code-line" data-line="2111"'));

  const preview = renderCodePreviewMarkup("const a = 1;\nconst b = 2;", {
    filePath: "huge.js",
    startLine: 199999,
    highlightLine: 200000,
    highlightEndLine: 200000,
    topEdgeHtml: '<div class="wb-window-edge is-top">TOP</div>',
    bottomEdgeHtml: '<div class="wb-window-edge is-bottom">BOT</div>',
  });
  assert.equal(preview.startLine, 199999);
  assert.equal(preview.endLine, 200000);
  assert.equal(preview.digitWidth, 6);
  assert.ok(preview.markup.includes("--wb-gutter-digits:6;"));
  assert.ok(preview.markup.includes(">199999\n200000<"));
  assert.ok(preview.markup.includes('data-line="200000"'));
  assert.ok(preview.markup.includes("wb-window-edge is-top"));
  assert.ok(preview.markup.includes("wb-window-edge is-bottom"));

  // Merge upward with sliding trim cap
  const cur = {
    content: "L11\nL12\nL13\nL14\nL15",
    startLine: 11,
    endLine: 15,
    totalLines: 30,
    totalLinesExact: true,
    hasMoreAbove: true,
    hasMoreBelow: true,
  };
  const up = {
    content: "L6\nL7\nL8\nL9\nL10",
    startLine: 6,
    endLine: 10,
    totalLines: 30,
    totalLinesExact: true,
    hasMoreAbove: true,
    hasMoreBelow: true,
  };
  const mergedUp = mergeFileWindowSlice(cur, up, "up", { maxLines: 8 });
  assert.equal(mergedUp.startLine, 6);
  assert.equal(mergedUp.endLine, 13);
  assert.equal(mergedUp.trimmedOpposite, true);
  assert.equal(mergedUp.hasMoreBelow, true);
  assert.equal(mergedUp.content, "L6\nL7\nL8\nL9\nL10\nL11\nL12\nL13");

  // Merge downward with sliding trim cap
  const down = {
    content: "L14\nL15\nL16\nL17\nL18",
    startLine: 14,
    endLine: 18,
    totalLines: 30,
    totalLinesExact: true,
    hasMoreAbove: true,
    hasMoreBelow: true,
  };
  const mergedDown = mergeFileWindowSlice(mergedUp, down, "down", { maxLines: 8 });
  assert.equal(mergedDown.startLine, 11);
  assert.equal(mergedDown.endLine, 18);
  assert.equal(mergedDown.trimmedOpposite, true);
  assert.equal(mergedDown.hasMoreAbove, true);
  assert.equal(mergedDown.content, "L11\nL12\nL13\nL14\nL15\nL16\nL17\nL18");
});

test("HTTP /api/ui/workspace/file supports windowed 200k-line reads, function align, full expand, and legacy compatibility", async (t) => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "lmcp-file-win-api-"));
  const allowedRoot = path.join(tmpDir, "repo");
  const homeDir = path.join(tmpDir, "home");
  mkdirSync(allowedRoot, { recursive: true });
  mkdirSync(homeDir, { recursive: true });

  const mainCjs = path.join(allowedRoot, "main.cjs");
  const hugeJs = path.join(allowedRoot, "huge-200k.js");
  const smallJs = path.join(allowedRoot, "small.js");
  const docMd = path.join(allowedRoot, "README.md");
  const readmeZhMd = path.join(allowedRoot, "README_ZH.md");
  const largeMd = path.join(allowedRoot, "LARGE_DOC.md");
  const oversizedMd = path.join(allowedRoot, "oversized.md");
  buildMainCjsFixture(mainCjs);
  build200kLinesJsFixture(hugeJs);
  writeFileSync(smallJs, "function hi() {\n  return 42;\n}\n", "utf8");
  writeFileSync(docMd, `${Array.from({ length: 650 }, (_, i) => `line ${i + 1}`).join("\n")}\n`, "utf8");
  buildReadmeZhFixture(readmeZhMd);
  buildLargeMdFixture(largeMd);
  buildOversizedMdFixture(oversizedMd);

  const config = createRuntimeConfig({
    cwd: allowedRoot,
    env: {
      LOCAL_CONTROL_ROOTS: allowedRoot,
      ALLOW_WRITES: "1",
      ALLOW_AGENTS: "1",
      SECRET_KEY: "win-preview-secret-key-1",
    },
  });
  const auth = createAuthService({ config });
  const audit = createAuditLogger({ auditDir: config.state.auditDir });
  const hub = createAgentHub({
    baseDir: config.state.artifactDir,
    homeDir,
    defaultCwd: allowedRoot,
    getAllowedRoots: () => config.state.allowedRoots,
    resolveAllowedCwd: async (c, opts = {}) =>
      config.resolveAllowedPath(c || allowedRoot, { mustExist: opts.mustExist !== false }),
    audit: (entry) => audit.record(entry),
    providers: new Map(),
  });
  const uiRouter = createUiRouter({ config, auth, audit, agentHub: hub, homeDir, dbPath: "" });

  const srv = http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    const handled = await uiRouter.handle(req, res, url);
    if (!handled) res.writeHead(404).end("not found");
  });
  srv.on("upgrade", (req, socket, head) => {
    uiRouter.handleUpgrade(req, socket, head);
  });
  await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    try { srv.closeAllConnections?.(); } catch {}
    await new Promise((resolve) => srv.close(resolve));
    try { uiRouter.close(); } catch {}
    try { await hub.close(); } catch {}
    rmSync(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  const origin = `http://127.0.0.1:${srv.address().port}`;

  const loginRes = await fetch(`${origin}/api/ui/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ key: "win-preview-secret-key-1" }),
  });
  assert.equal(loginRes.status, 200);
  const cookie = (loginRes.headers.get("set-cookie") || "").split(";")[0];

  // 1. Legacy bare request on >512 KB file preserves kind: download, reason: too_large
  const legacyRes = await fetch(`${origin}/api/ui/workspace/file?path=${encodeURIComponent(hugeJs)}`, {
    headers: { Cookie: cookie },
  });
  const legacyJson = await legacyRes.json();
  assert.equal(legacyJson.kind, "download");
  assert.equal(legacyJson.reason, "too_large");

  // 2. Windowed request on 200k-line >512 KB file returns concise text slice + downloadUrl
  const hugeWinRes = await fetch(
    `${origin}/api/ui/workspace/file?path=${encodeURIComponent(hugeJs)}&windowed=1&line=150042&align=function&maxLines=500`,
    { headers: { Cookie: cookie } }
  );
  const hugeWinJson = await hugeWinRes.json();
  assert.equal(hugeWinJson.kind, "text");
  assert.equal(hugeWinJson.partial, true);
  assert.equal(hugeWinJson.totalLines, 200000);
  assert.equal(hugeWinJson.alignedToLine, 150001);
  assert.equal(hugeWinJson.fullPreviewAllowed, false);
  assert.equal(hugeWinJson.editable, false);
  assert.equal(hugeWinJson.canEditFull, false);
  assert.ok(hugeWinJson.downloadUrl);

  // Full download still works for 200k-line file
  const dlRes = await fetch(`${origin}${hugeWinJson.downloadUrl}`, { headers: { Cookie: cookie } });
  assert.equal(dlRes.status, 200);
  assert.match(dlRes.headers.get("content-disposition") || "", /attachment/);

  // 3. Windowed line-jump on 2500-line main.cjs aligns to async bootstrap() at L2121
  const mainWinRes = await fetch(
    `${origin}/api/ui/workspace/file?path=${encodeURIComponent(mainCjs)}&windowed=1&line=2124&align=function&maxLines=500`,
    { headers: { Cookie: cookie } }
  );
  const mainWinJson = await mainWinRes.json();
  assert.equal(mainWinJson.kind, "text");
  assert.equal(mainWinJson.partial, true);
  assert.equal(mainWinJson.alignedToLine, 2121);
  assert.equal(mainWinJson.startLine, 2113);
  assert.equal(mainWinJson.endLine, 2500);
  assert.equal(mainWinJson.hasMoreAbove, true);
  assert.equal(mainWinJson.hasMoreBelow, false);
  assert.equal(mainWinJson.fullPreviewAllowed, true);
  assert.equal(mainWinJson.canEditFull, true);
  assert.equal(mainWinJson.editable, false);

  // 4. Explicit full=1 returns full editable main.cjs
  const mainFullRes = await fetch(`${origin}/api/ui/workspace/file?path=${encodeURIComponent(mainCjs)}&full=1`, {
    headers: { Cookie: cookie },
  });
  const mainFullJson = await mainFullRes.json();
  assert.equal(mainFullJson.kind, "text");
  assert.equal(mainFullJson.partial, false);
  assert.equal(mainFullJson.editable, true);
  assert.ok(mainFullJson.content.includes("const lineVal_2 = 2;"));
  assert.ok(mainFullJson.content.includes("async bootstrap() {"));

  // 5. Small file (<=500 lines) with windowed=1&line=2 returns full file directly without fold bars
  const smallWinRes = await fetch(
    `${origin}/api/ui/workspace/file?path=${encodeURIComponent(smallJs)}&windowed=1&line=2&maxLines=500`,
    { headers: { Cookie: cookie } }
  );
  const smallWinJson = await smallWinRes.json();
  assert.equal(smallWinJson.kind, "text");
  assert.equal(smallWinJson.partial, false);
  assert.equal(smallWinJson.editable, true);

  // 6. Visual .md file <=512KB with preferFullVisual=1 (no line jump) stays full for Markdown preview
  const mdFullRes = await fetch(
    `${origin}/api/ui/workspace/file?path=${encodeURIComponent(docMd)}&windowed=1&preferFullVisual=1&maxLines=500`,
    { headers: { Cookie: cookie } }
  );
  const mdFullJson = await mdFullRes.json();
  assert.equal(mdFullJson.kind, "text");
  assert.equal(mdFullJson.partial, false);

  // 7. Medium .md (169 lines <= 500) opened with line/endLine returns full file (never truncated or falsely editable)
  const zhWinRes = await fetch(
    `${origin}/api/ui/workspace/file?path=${encodeURIComponent(readmeZhMd)}&windowed=1&line=105&endLine=147&align=function&maxLines=500`,
    { headers: { Cookie: cookie } }
  );
  const zhWinJson = await zhWinRes.json();
  assert.equal(zhWinJson.kind, "text");
  assert.equal(zhWinJson.partial, false);
  assert.equal(zhWinJson.startLine, 1);
  assert.equal(zhWinJson.endLine, 169);
  assert.equal(zhWinJson.totalLines, 169);
  assert.equal(zhWinJson.hasMoreAbove, false);
  assert.equal(zhWinJson.hasMoreBelow, false);
  assert.equal(zhWinJson.editable, true);
  assert.ok(zhWinJson.content.startsWith("# LocalMCP Top Title\n"));
  assert.ok(zhWinJson.content.includes("END_OF_README_169"));
  const normalEtag = zhWinRes.headers.get("etag");

  // 7b. Stale / overlapping EOF range (L168-176) and beyond-EOF (L200) still return full 1..169 file
  const zhTailRes = await fetch(
    `${origin}/api/ui/workspace/file?path=${encodeURIComponent(readmeZhMd)}&windowed=1&line=168&endLine=176&maxLines=500`,
    { headers: { Cookie: cookie } }
  );
  const zhTailJson = await zhTailRes.json();
  assert.equal(zhTailJson.partial, false);
  assert.equal(zhTailJson.startLine, 1);
  assert.equal(zhTailJson.endLine, 169);
  assert.equal(zhTailJson.editable, true);
  assert.ok(zhTailJson.content.startsWith("# LocalMCP Top Title\n"));

  const zhClampRes = await fetch(
    `${origin}/api/ui/workspace/file?path=${encodeURIComponent(readmeZhMd)}&windowed=1&line=200&maxLines=500`,
    { headers: { Cookie: cookie, ...(normalEtag ? { "If-None-Match": normalEtag } : {}) } }
  );
  assert.equal(zhClampRes.status, 200);
  const zhClampJson = await zhClampRes.json();
  assert.equal(zhClampJson.partial, false);
  assert.equal(zhClampJson.clamped, true);
  assert.equal(zhClampJson.startLine, 1);
  assert.equal(zhClampJson.endLine, 169);
  assert.notEqual(zhClampRes.headers.get("etag"), normalEtag);

  // 8. Large .md (850 lines, <=512KB) anchored at L620-645 stays strictly partial/read-only and aligns to ## Section 600
  const largeMdRes = await fetch(
    `${origin}/api/ui/workspace/file?path=${encodeURIComponent(largeMd)}&windowed=1&line=620&endLine=645&align=function&maxLines=500`,
    { headers: { Cookie: cookie } }
  );
  const largeMdJson = await largeMdRes.json();
  assert.equal(largeMdJson.kind, "text");
  assert.equal(largeMdJson.partial, true);
  assert.equal(largeMdJson.startLine, 600);
  assert.equal(largeMdJson.hasMoreAbove, true);
  assert.equal(largeMdJson.editable, false);
  assert.equal(largeMdJson.canEditFull, true);
  assert.equal(largeMdJson.fullPreviewAllowed, true);

  const largeMdFullRes = await fetch(
    `${origin}/api/ui/workspace/file?path=${encodeURIComponent(largeMd)}&full=1`,
    { headers: { Cookie: cookie } }
  );
  const largeMdFullJson = await largeMdFullRes.json();
  assert.equal(largeMdFullJson.partial, false);
  assert.equal(largeMdFullJson.editable, true);
  assert.ok(largeMdFullJson.content.startsWith("# Large Doc Top Title\n"));
  assert.ok(largeMdFullJson.content.includes("END_OF_LARGE_850"));

  // 9. Oversized .md (>512KB) anchored at L620 blocks full preview and editing
  const oversizedMdRes = await fetch(
    `${origin}/api/ui/workspace/file?path=${encodeURIComponent(oversizedMd)}&windowed=1&line=620&maxLines=500`,
    { headers: { Cookie: cookie } }
  );
  const oversizedMdJson = await oversizedMdRes.json();
  assert.equal(oversizedMdJson.kind, "text");
  assert.equal(oversizedMdJson.partial, true);
  assert.equal(oversizedMdJson.fullPreviewAllowed, false);
  assert.equal(oversizedMdJson.editable, false);
  assert.equal(oversizedMdJson.canEditFull, false);
});

test("Playwright 7-viewport E2E verifies line-link concise preview, upward expand anchor, 200k jump, and zero overflow", async (t) => {
  const pyBin = resolvePythonPlaywrightBin();
  if (!pyBin) {
    skipOrFailPlaywright(t, "Python playwright not installed in this environment");
    return;
  }

  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "lmcp-file-win-e2e-"));
  const allowedRoot = path.join(tmpDir, "repo");
  const homeDir = path.join(tmpDir, "home");
  mkdirSync(allowedRoot, { recursive: true });
  mkdirSync(homeDir, { recursive: true });

  const mainCjs = path.join(allowedRoot, "main.cjs");
  const hugeJs = path.join(allowedRoot, "huge-200k.js");
  const readmeZhMd = path.join(allowedRoot, "README_ZH.md");
  const largeMd = path.join(allowedRoot, "LARGE_DOC.md");
  const oversizedMd = path.join(allowedRoot, "oversized.md");
  buildMainCjsFixture(mainCjs);
  build200kLinesJsFixture(hugeJs);
  buildReadmeZhFixture(readmeZhMd);
  buildLargeMdFixture(largeMd);
  buildOversizedMdFixture(oversizedMd);

  const config = createRuntimeConfig({
    cwd: allowedRoot,
    env: {
      LOCAL_CONTROL_ROOTS: allowedRoot,
      ALLOW_WRITES: "1",
      ALLOW_AGENTS: "1",
      SECRET_KEY: "win-e2e-secret-key-1",
    },
  });
  const auth = createAuthService({ config });
  const audit = createAuditLogger({ auditDir: config.state.auditDir });
  const hub = createAgentHub({
    baseDir: config.state.artifactDir,
    homeDir,
    defaultCwd: allowedRoot,
    getAllowedRoots: () => config.state.allowedRoots,
    resolveAllowedCwd: async (c, opts = {}) =>
      config.resolveAllowedPath(c || allowedRoot, { mustExist: opts.mustExist !== false }),
    audit: (entry) => audit.record(entry),
    providers: new Map(),
  });
  const uiRouter = createUiRouter({ config, auth, audit, agentHub: hub, homeDir, dbPath: "" });

  const srv = http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    const handled = await uiRouter.handle(req, res, url);
    if (!handled) res.writeHead(404).end("not found");
  });
  srv.on("upgrade", (req, socket, head) => {
    uiRouter.handleUpgrade(req, socket, head);
  });
  await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    try { srv.closeAllConnections?.(); } catch {}
    await new Promise((resolve) => srv.close(resolve));
    try { uiRouter.close(); } catch {}
    try { await hub.close(); } catch {}
    rmSync(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  const origin = `http://127.0.0.1:${srv.address().port}`;
  const loginRes = await fetch(`${origin}/api/ui/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ key: "win-e2e-secret-key-1" }),
  });
  assert.equal(loginRes.status, 200);
  const cookiePair = (loginRes.headers.get("set-cookie") || "").split(";", 1)[0];

  const pyScript = `
import json, sys
from playwright.sync_api import sync_playwright

origin = sys.argv[1]
main_cjs = sys.argv[2]
huge_js = sys.argv[3]
allowed_root = sys.argv[4]
ck_name, ck_val = sys.argv[5].split("=", 1)
readme_zh_md = sys.argv[6]
large_md = sys.argv[7]
oversized_md = sys.argv[8]

viewports = [
    (375, 812),
    (768, 1024),
    (1024, 768),
    (1180, 820),
    (1440, 900),
    (2560, 1080),
    (812, 375),
]

with sync_playwright() as p:
    browser = p.chromium.launch(headless=True)
    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    ctx.add_cookies([{"name": ck_name, "value": ck_val, "url": origin}])
    page = ctx.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
    page.on("console", lambda m: errors.append(f"console.error: {m.text}") if m.type == "error" else None)

    page.goto(f"{origin}/remote/chat", wait_until="domcontentloaded")
    page.wait_for_selector("#cockpit-shell", timeout=15000)
    page.wait_for_selector("#right-pane-region", state="attached", timeout=15000)

    # Inject a synthetic file link button like rendered markdown citations and click it
    page.evaluate("""({ mainPath }) => {
      const btn = document.createElement('button');
      btn.id = 'test-jump-main';
      btn.dataset.action = 'open-file-link';
      btn.dataset.filePath = mainPath;
      btn.dataset.fileLine = '2124';
      btn.textContent = 'main.cjs L2124';
      document.body.appendChild(btn);
    }""", {"mainPath": main_cjs})
    page.click("#test-jump-main")
    page.wait_for_selector('.wb-slice-bar', timeout=10000)
    page.wait_for_selector('.wb-code-line.is-target[data-line="2124"]', timeout=10000)

    # Verify concise slice range and top expand bar
    meta_text = page.locator('.wb-slice-meta').inner_text()
    assert '2,113' in meta_text or '2113' in meta_text, f"Expected aligned start 2113 in meta: {meta_text}"
    assert page.locator('[data-action="file-expand-full"]').count() == 1
    assert page.locator('[data-action="file-load-more"][data-dir="up"]').count() == 1

    # Scroll near top, click upward expand, verify scroll anchor preserves position (no snap to 0)
    page.evaluate("() => { const el = document.querySelector('.wb-file-preview'); el.scrollTop = 120; }")
    before_h = page.evaluate("() => document.querySelector('.wb-file-preview').scrollHeight")
    page.click('[data-action="file-load-more"][data-dir="up"]')
    page.wait_for_function("() => { const t = document.querySelector('.wb-slice-meta')?.innerText || ''; return t.includes('1,613') || t.includes('1613'); }", timeout=10000)
    after_top = page.evaluate("() => document.querySelector('.wb-file-preview').scrollTop")
    after_h = page.evaluate("() => document.querySelector('.wb-file-preview').scrollHeight")
    assert after_h > before_h + 5000, f"Expected expanded height, got {before_h} -> {after_h}"
    assert after_top > 5000, f"Expected upward scroll compensation, got scrollTop={after_top}"

    # Expand full file -> wait for full preview rendered (slice bar gone & preview visible), Edit available
    page.click('[data-action="file-expand-full"]')
    page.wait_for_function("() => Boolean(document.querySelector('.wb-file-preview')) && !document.querySelector('.wb-slice-bar')", timeout=10000)
    assert page.locator('[data-action="file-start-edit"]').count() == 1
    assert 'lineVal_2' in page.locator('.wb-file-preview-pre').inner_text()

    # Open 200,000-line (>10MB) file at L150042
    page.evaluate("""({ hugePath }) => {
      const btn = document.createElement('button');
      btn.id = 'test-jump-huge';
      btn.dataset.action = 'open-file-link';
      btn.dataset.filePath = hugePath;
      btn.dataset.fileLine = '150042';
      btn.textContent = 'huge-200k.js L150042';
      document.body.appendChild(btn);
    }""", {"hugePath": huge_js})
    page.click("#test-jump-huge")
    page.wait_for_selector('.wb-code-line.is-target[data-line="150042"]', timeout=15000)
    huge_meta = page.locator('.wb-slice-meta').inner_text()
    assert '200,000' in huge_meta or '200000' in huge_meta, f"Expected 200k total in meta: {huge_meta}"
    assert page.locator('[data-action="file-expand-full"]').count() == 0
    assert page.locator('[data-action="file-start-edit"]').count() == 0
    assert page.locator('.wb-slice-actions a[download]').count() == 1

    # Jump to line 180000 via jump input
    page.fill('#wb-file-jump-input', '180000')
    page.click('[data-action="file-jump-line"]')
    page.wait_for_selector('.wb-code-line.is-target[data-line="180000"]', timeout=15000)

    # Check 7 viewports for zero page horizontal overflow and >=13px slice controls
    for w, h in viewports:
        page.set_viewport_size({"width": w, "height": h})
        page.wait_for_timeout(120)
        metrics = page.evaluate("""() => {
          const doc = document.documentElement;
          const bar = document.querySelector('.wb-slice-bar');
          const jump = document.getElementById('wb-file-jump-input');
          const edgeBtn = document.querySelector('.wb-window-edge-btn');
          return {
            overflowX: Math.max(0, doc.scrollWidth - window.innerWidth),
            barFont: bar ? parseFloat(getComputedStyle(bar).fontSize) : 13,
            jumpFont: jump ? parseFloat(getComputedStyle(jump).fontSize) : 13,
            edgeFont: edgeBtn ? parseFloat(getComputedStyle(edgeBtn).fontSize) : 13,
          };
        }""")
        assert metrics["overflowX"] <= 1, f"Viewport {w}x{h} horizontal overflow: {metrics}"
        assert metrics["jumpFont"] >= 13, f"Viewport {w}x{h} jump font < 13px: {metrics}"
        assert metrics["edgeFont"] >= 13, f"Viewport {w}x{h} edge font < 13px: {metrics}"

    page.set_viewport_size({"width": 1440, "height": 900})

    # Medium README_ZH.md (169 lines) opened at L105-147 loads full file, scrolls to top, and previews from top
    page.evaluate("""({ readmePath }) => {
      const btn = document.createElement('button');
      btn.id = 'test-jump-readme-zh';
      btn.dataset.action = 'open-file-link';
      btn.dataset.filePath = readmePath;
      btn.dataset.fileLine = '105';
      btn.dataset.fileEndLine = '147';
      btn.textContent = 'README_ZH.md L105-147';
      document.body.appendChild(btn);
    }""", {"readmePath": readme_zh_md})
    page.click("#test-jump-readme-zh")
    page.wait_for_selector('.wb-code-line.is-target[data-line="105"]', timeout=10000)
    assert page.locator('.wb-slice-bar').count() == 0, "169-line README_ZH.md must not be sliced"
    readme_pre = page.locator('.wb-file-preview-pre').inner_text()
    assert '# LocalMCP Top Title' in readme_pre, "Line 1 missing from README_ZH.md source"
    assert 'END_OF_README_169' in readme_pre, "Line 169 missing from README_ZH.md source"
    assert page.locator('[data-action="file-start-edit"]').count() == 1
    page.evaluate("() => { const el = document.querySelector('.wb-file-preview'); if (el) el.scrollTop = 400; }")
    page.click('[data-action="file-set-mode"][data-mode="preview"]')
    page.wait_for_selector('.wb-md-preview', timeout=10000)
    md_preview_text = page.locator('.wb-md-preview').inner_text()
    assert 'LocalMCP Top Title' in md_preview_text
    assert '核心能力' in md_preview_text
    md_scroll_top = page.evaluate("() => document.querySelector('.wb-md-preview').scrollTop")
    assert md_scroll_top == 0, f"Expected markdown preview scrollTop=0 after switching from source, got {md_scroll_top}"
    page.evaluate("() => { const el = document.querySelector('.wb-file-preview'); if (el) el.scrollTop = 0; }")

    # Large Markdown (850 lines, <=512KB) opened at L620-645 stays sliced, loads upward, and expands on Preview click
    page.evaluate("""({ largePath }) => {
      const btn = document.createElement('button');
      btn.id = 'test-jump-large-md';
      btn.dataset.action = 'open-file-link';
      btn.dataset.filePath = largePath;
      btn.dataset.fileLine = '620';
      btn.dataset.fileEndLine = '645';
      btn.textContent = 'LARGE_DOC.md L620-645';
      document.body.appendChild(btn);
    }""", {"largePath": large_md})
    page.click("#test-jump-large-md")
    page.wait_for_selector('.wb-slice-bar', timeout=10000)
    page.wait_for_selector('.wb-code-line.is-target[data-line="620"]', timeout=10000)
    assert page.locator('[data-action="file-load-more"][data-dir="up"]').count() == 1
    assert page.locator('[data-action="file-expand-full"]').count() == 1
    page.click('[data-action="file-load-more"][data-dir="up"]')
    page.wait_for_function("() => { const t = document.querySelector('.wb-slice-meta')?.innerText || ''; return t.includes('100'); }", timeout=10000)
    page.click('[data-action="file-set-mode"][data-mode="preview"]')
    page.wait_for_function("() => Boolean(document.querySelector('.wb-md-preview')) && !document.querySelector('.wb-slice-bar')", timeout=10000)
    assert 'Large Doc Top Title' in page.locator('.wb-md-preview').inner_text()

    # Oversized Markdown (>512KB) hides Preview, Expand Full, and Edit
    page.evaluate("""({ oversizedPath }) => {
      const btn = document.createElement('button');
      btn.id = 'test-jump-oversized-md';
      btn.dataset.action = 'open-file-link';
      btn.dataset.filePath = oversizedPath;
      btn.dataset.fileLine = '620';
      btn.textContent = 'oversized.md L620';
      document.body.appendChild(btn);
    }""", {"oversizedPath": oversized_md})
    page.click("#test-jump-oversized-md")
    page.wait_for_selector('.wb-slice-bar', timeout=10000)
    page.wait_for_selector('.wb-code-line.is-target[data-line="620"]', timeout=10000)
    assert page.locator('[data-action="file-set-mode"][data-mode="preview"]').count() == 0
    assert page.locator('[data-action="file-expand-full"]').count() == 0
    assert page.locator('[data-action="file-start-edit"]').count() == 0
    assert page.locator('.wb-slice-actions a[download]').count() == 1

    assert len(errors) == 0, f"Console/page errors: {errors}"
    browser.close()
print("ALL_7_VIEWPORTS_OK")
`;

  const scriptFile = path.join(tmpDir, "run_e2e.py");
  writeFileSync(scriptFile, pyScript, "utf8");
  const result = await runPythonAsync(
    pyBin,
    [scriptFile, origin, mainCjs, hugeJs, allowedRoot, cookiePair, readmeZhMd, largeMd, oversizedMd],
    120000
  );
  assert.equal(
    result.status,
    0,
    `Playwright E2E failed (exit ${result.status}):\nSTDOUT:\n${result.stdout}\nSTDERR:\n${result.stderr}`
  );
  assert.match(result.stdout, /ALL_7_VIEWPORTS_OK/);
});
