import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { escHtml, parseFileLink, renderMarkdown } from "../src/ui/public/markdown.js";
import { highlightCode } from "../src/ui/public/syntax-highlight.js";
import { splitAssistantMemoryCitation } from "../src/ui/public/assistant-citation.js";
import {
  extractNormalizedExtension,
  getDefaultPreviewMode,
  isDelimitedTableFileName,
  isHtmlFileName,
  isMarkdownFileName,
  isSvgFileName,
  isVisualPreviewRouteKind,
  parseDelimitedTable,
  resolveCsvDelimiter,
  resolvePreviewRouteKind,
  stripFileLocationAnchor,
  supportsSourceEditingToggle,
} from "../src/ui/public/preview-routing.js";

const root = fileURLToPath(new URL("../", import.meta.url));

test("assistant memory citation is separated only for a valid terminal metadata block", () => {
  const footer = [
    "<oai-mem-citation>",
    "<citation_entries>",
    "MEMORY.md:46-47|note=[preserve assertions]",
    "rollout_summaries/example.md:10-12|note=[history]",
    "</citation_entries>",
    "<rollout_ids>",
    "01a28e3d-1f8d-7e23-b722-eb303ccf0835",
    "</rollout_ids>",
    "</oai-mem-citation>",
  ].join("\n");
  const input = `正文内容。\n\n${footer}`;
  const parsed = splitAssistantMemoryCitation(input);
  assert.equal(parsed.text, "正文内容。");
  assert.deepEqual(parsed.citation.entries, ["MEMORY.md:46-47|note=[preserve assertions]", "rollout_summaries/example.md:10-12|note=[history]"]);
  assert.deepEqual(parsed.citation.rolloutIds, ["01a28e3d-1f8d-7e23-b722-eb303ccf0835"]);
  assert.equal(splitAssistantMemoryCitation(input.replaceAll("\n", "\r\n")).text, "正文内容。");
  for (let end = 1; end < footer.length; end += 1) {
    const partial = `正文内容。\n\n${footer.slice(0, end)}`;
    const result = splitAssistantMemoryCitation(partial, { isStreaming: true });
    assert.equal(result.text, "正文内容。", `partial footer at ${end}`);
    assert.equal(result.pending, true, `partial footer at ${end}`);
    assert.equal(splitAssistantMemoryCitation(partial).text, partial, "settled incomplete content remains visible");
  }
  for (const ordinary of [
    `说明：\n\`\`\`xml\n${footer}\n\`\`\``,
    `说明：\n~~~xml\n${footer}\n~~~`,
    `正文内提及 ${footer}`,
    `${input}\n后续正文`,
    input.replace("MEMORY.md:46-47", "ordinary text"),
    input.replace("01a28e3d-1f8d-7e23-b722-eb303ccf0835", "not-an-id"),
  ]) {
    assert.equal(splitAssistantMemoryCitation(ordinary).text, ordinary, "ordinary or fenced text must be preserved");
    assert.equal(splitAssistantMemoryCitation(ordinary).citation, null);
  }
});

test("parseFileLink handles Windows, macOS, localhost, encoded spaces, and line ranges while rejecting URLs", () => {
  assert.deepEqual(parseFileLink("file:///c:/Users/quietphoenix/repo/runtime-manager.cjs"), {
    path: "c:/Users/quietphoenix/repo/runtime-manager.cjs",
  });
  assert.deepEqual(parseFileLink("file:///C:/repo/.github/workflows/ci.yml#L10"), {
    path: "C:/repo/.github/workflows/ci.yml",
    line: 10,
  });
  assert.deepEqual(parseFileLink("file:///C:/repo/.github/workflows/ci.yml#L10-L20"), {
    path: "C:/repo/.github/workflows/ci.yml",
    line: 10,
    endLine: 20,
  });
  assert.deepEqual(parseFileLink("file:///Users/alice/workspace/app.py#L42"), {
    path: "/Users/alice/workspace/app.py",
    line: 42,
  });
  assert.deepEqual(parseFileLink("file://localhost/C:/my%20docs/readme%201.md#L3-L9"), {
    path: "C:/my docs/readme 1.md",
    line: 3,
    endLine: 9,
  });
  assert.deepEqual(parseFileLink("C:\\workspace\\SKILL.md"), {
    path: "C:\\workspace\\SKILL.md",
  });
  assert.deepEqual(parseFileLink("/C:/Users/quietphoenix/font-specimen.png"), {
    path: "C:/Users/quietphoenix/font-specimen.png",
  });
  assert.deepEqual(parseFileLink("./output/summary.csv"), {
    path: "./output/summary.csv",
  });
  assert.deepEqual(parseFileLink("src/ui/api.js:18:4"), {
    path: "src/ui/api.js",
    line: 18,
  });
  assert.equal(parseFileLink("https://example.com/docs/a.md"), undefined);
  assert.equal(parseFileLink("mailto:test@example.com"), undefined);
  assert.equal(parseFileLink("javascript:alert(1)"), undefined);
  assert.equal(parseFileLink("data:text/html,<script>alert(1)</script>"), undefined);
  assert.equal(parseFileLink("#only-fragment"), undefined);
  assert.equal(parseFileLink("file:///C:/bad%ZZpath.txt"), undefined);
  assert.equal(parseFileLink("file:///C:/a.txt?query=1"), undefined);
});

test("renderMarkdown renders file:/// links as clickable preview buttons without exposing raw file:/// URLs", () => {
  const md = [
    "- 排查入口：[runtime-manager.cjs](file:///c:/Users/quietphoenix/Documents/GitHub/local-mcp/desktop/runtime-manager.cjs#L10-L20)",
    "- CI 配置：[.github/workflows/ci.yml](file:///Users/alice/repo/.github/workflows/ci.yml#L42)",
    "- 外链：[LocalMCP](https://github.com/ssesweb/local-mcp)",
  ].join("\n");

  const html = renderMarkdown(md, { copyCodeLabel: "复制代码" });
  assert.ok(!html.includes("file:///"), "raw file:/// URI must never appear in rendered output");
  assert.ok(html.includes('data-action="open-file-link"'));
  assert.ok(html.includes('data-file-path="c:/Users/quietphoenix/Documents/GitHub/local-mcp/desktop/runtime-manager.cjs"'));
  assert.ok(html.includes('data-file-line="10"'));
  assert.ok(html.includes('data-file-end-line="20"'));
  assert.ok(html.includes(">L10-20<"));
  assert.ok(html.includes('data-file-path="/Users/alice/repo/.github/workflows/ci.yml"'));
  assert.ok(html.includes('data-file-line="42"'));
  assert.ok(html.includes('<a class="md-link" href="https://github.com/ssesweb/local-mcp" target="_blank" rel="noopener noreferrer">LocalMCP</a>'));
});

test("renderMarkdown supports CJK-friendly bold adjacent to Chinese punctuation", () => {
  const md = [
    "重点关注**亚马逊（Amazon US）**防水亲密毯市场。",
    "",
    "中文**「括号加粗」**与**（核心指标）**紧邻标点测试。",
  ].join("\n");

  const html = renderMarkdown(md);
  assert.ok(html.includes("<strong>亚马逊（Amazon US）</strong>"), html);
  assert.ok(html.includes("<strong>「括号加粗」</strong>"), html);
  assert.ok(html.includes("<strong>（核心指标）</strong>"), html);
});

test("renderMarkdown parses GFM tables directly after a paragraph without a blank line and handles alignments/wide tables", () => {
  const md = [
    "**核心竞品对比**",
    "| 品牌 | 价格 | 评分 | 月销量 |",
    "| :--- | :---: | ---: | ---: |",
    "| BrandA | $29.99 | 4.8 | 1200 |",
    "| BrandB | $34.99 | 4.6 | 980 |",
  ].join("\n");

  const html = renderMarkdown(md);
  assert.ok(html.includes('<p class="md-p"><strong>核心竞品对比</strong></p>'));
  assert.ok(html.includes("md-table-wide"));
  assert.ok(html.includes('<th style="text-align:center">价格</th>'));
  assert.ok(html.includes('<td style="text-align:right">1200</td>'));
});

test("renderMarkdown supports nested lists, task lists, blockquotes, hr, strikethrough, and Windows backslash links", () => {
  const md = [
    "> 引用内**加粗**与 `inline`",
    ">",
    "> - 引用列表项",
    "",
    "---",
    "",
    "- [x] 完成项目 A",
    "  - 嵌套子项 1",
    "  3. 从 3 开始的有序项",
    "- [ ] 待办项目 B",
    "",
    "区间 10~20 保留原样，~~已删除文本~~ 渲染删除线，路径 [ci](D:\\repo\\.github\\ci.yml)。",
  ].join("\n");

  const html = renderMarkdown(md);
  assert.ok(html.includes('<blockquote class="md-quote">'));
  assert.ok(html.includes('<hr class="md-hr" />'));
  assert.ok(html.includes("contains-task-list"));
  assert.ok(html.includes("md-task-box is-checked"));
  assert.ok(html.includes('<ol class="md-list" start="3">'));
  assert.ok(html.includes("10~20"));
  assert.ok(html.includes("<del>已删除文本</del>"));
  assert.ok(html.includes('data-file-path="D:\\repo\\.github\\ci.yml"'));
});

test("renderMarkdown highlights fenced code blocks and diff blocks safely", () => {
  const md = [
    "```ts",
    'const msg = "<script>alert(1)</script>";',
    "```",
    "",
    "```diff",
    "@@ -1,2 +1,2 @@",
    "-const a = 1;",
    "+const a = 2;",
    "```",
  ].join("\n");

  const html = renderMarkdown(md, { copyCodeLabel: "复制代码" });
  assert.ok(html.includes('<span class="sh-kw">const</span>'));
  assert.ok(html.includes("diff-hunk"));
  assert.ok(html.includes("diff-del"));
  assert.ok(html.includes("diff-add"));
  assert.ok(!html.includes("<script>alert(1)</script>"));
});

test("renderMarkdown blocks XSS vectors across HTML tags, URL schemes, and images", () => {
  const vectors = [
    '<script>alert("xss")</script>',
    '<img src=x onerror=alert(1)>',
    '<svg onload=alert(1)>',
    '<iframe src="javascript:alert(1)"></iframe>',
    "[click](javascript:alert(1))",
    "[vb](vbscript:msgbox(1))",
    "[data](data:text/html,<script>alert(1)</script>)",
    "[blob](blob:https://evil.test/123)",
    "![evil](javascript:alert(1))",
    "![local](file:///C:/secret.png)",
    "![dataimg](data:image/svg+xml,<svg onload=alert(1)>)",
  ].join("\n\n");

  const html = renderMarkdown(vectors);
  assert.ok(!/<script\b/i.test(html), "must never emit <script>");
  assert.ok(!/<img\b/i.test(html), "must never emit unsafe <img>");
  assert.ok(!/<iframe\b/i.test(html), "must never emit <iframe>");
  assert.ok(!/<svg\b[^>]*onload/i.test(html), "must never emit <svg onload>");
  assert.ok(!/href\s*=\s*["']\s*(?:javascript|vbscript|data|blob):/i.test(html), "must never emit unsafe href");
});

test("preview-routing aligns with JListFlow 462f13b for .md/.csv/.svg/.html and delimited CSV/TSV parsing", () => {
  assert.equal(resolvePreviewRouteKind("README.md"), "markdown");
  assert.equal(resolvePreviewRouteKind("guide.mdx"), "markdown");
  assert.equal(resolvePreviewRouteKind("data.csv"), "csv");
  assert.equal(resolvePreviewRouteKind("metrics.tsv"), "csv");
  assert.equal(resolvePreviewRouteKind("logo.svg"), "svg");
  assert.equal(resolvePreviewRouteKind("report.html"), "html");
  assert.equal(resolvePreviewRouteKind("report.htm"), "html");
  assert.equal(resolvePreviewRouteKind("server.js"), "text");
  assert.equal(resolvePreviewRouteKind("fake.mp4", { kind: "text" }), "text");
  assert.equal(resolvePreviewRouteKind("fake.pdf", { kind: "text" }), "text");
  assert.equal(resolvePreviewRouteKind("app.ts", { kind: "text", routeKind: "text" }), "text");
  assert.equal(resolvePreviewRouteKind("clip.ts", { kind: "video", mime: "video/mp2t" }), "video");
  assert.equal(resolvePreviewRouteKind("blob.bin", { kind: "text" }), "text");

  assert.equal(getDefaultPreviewMode("markdown"), "visual");
  assert.equal(getDefaultPreviewMode("svg"), "visual");
  assert.equal(getDefaultPreviewMode("html"), "visual");
  assert.equal(getDefaultPreviewMode("csv"), "table");
  assert.equal(getDefaultPreviewMode("text"), "source");

  assert.equal(isVisualPreviewRouteKind("markdown"), true);
  assert.equal(isVisualPreviewRouteKind("csv"), true);
  assert.equal(isVisualPreviewRouteKind("svg"), true);
  assert.equal(isVisualPreviewRouteKind("html"), true);
  assert.equal(isVisualPreviewRouteKind("text"), false);

  assert.equal(supportsSourceEditingToggle("markdown"), true);
  assert.equal(supportsSourceEditingToggle("csv"), true);
  assert.equal(supportsSourceEditingToggle("svg"), true);
  assert.equal(supportsSourceEditingToggle("html"), true);
  assert.equal(supportsSourceEditingToggle("text"), false);

  assert.equal(isHtmlFileName("report.html"), true);
  assert.equal(isSvgFileName("icon.svg"), true);
  assert.equal(isMarkdownFileName("notes.mdx"), true);
  assert.equal(isDelimitedTableFileName("sheet.tsv"), true);
  assert.equal(resolveCsvDelimiter("sheet.tsv"), "\t");
  assert.equal(resolveCsvDelimiter("sheet.csv"), ",");

  assert.equal(stripFileLocationAnchor("file:///C:/repo/a.md#L10-L20"), "C:/repo/a.md");
  assert.equal(extractNormalizedExtension("file:///Users/demo/report.HTML#L5"), ".html");

  const csvRaw = '\uFEFFName,"Price, USD",Units\r\n"Blanket ""Pro""",29.99,1200\r\n"Multi\nLine",19.50,450';
  const parsedCsv = parseDelimitedTable(csvRaw, ",");
  assert.equal(parsedCsv.totalRows, 3);
  assert.equal(parsedCsv.colCount, 3);
  assert.deepEqual(parsedCsv.rows[0], ["Name", "Price, USD", "Units"]);
  assert.deepEqual(parsedCsv.rows[1], ['Blanket "Pro"', "29.99", "1200"]);
  assert.deepEqual(parsedCsv.rows[2], ["Multi\nLine", "19.50", "450"]);
  assert.deepEqual(parsedCsv.numericCols, [false, true, true]);
});

test("security & UI contracts: HTML preview iframe forbids allow-same-origin and styles enforce DSH link blue & containment", () => {
  const appSrc = readFileSync(path.join(root, "src", "ui", "public", "app.js"), "utf8");
  assert.ok(appSrc.includes('sandbox="allow-scripts"'));
  assert.ok(!appSrc.includes("allow-same-origin"), "sandboxed HTML preview iframe must NEVER allow-same-origin");
  assert.ok(appSrc.includes('data-action="open-file-link"') || appSrc.includes('action === "open-file-link"'));

  const cssSrc = readFileSync(path.join(root, "src", "ui", "public", "styles.css"), "utf8");
  assert.ok(cssSrc.includes("--md-link: #366ec7;"));
  assert.ok(cssSrc.includes("--md-link: #6ea8fe;"));
  assert.ok(cssSrc.includes("grid-template-rows: minmax(0, 1fr);"));
  assert.ok(escHtml('<"ok">') === "&lt;&quot;ok&quot;&gt;");
});

test("highlightCode handles CRLF Windows newlines cleanly in markdown, yaml, and toml", () => {
  const crlfMd = "# Title\r\n\r\n- [x] **Done**\r\n1. Next step\r\n";
  const mdHtml = highlightCode(crlfMd, { filePath: "notes.md" });
  assert.ok(mdHtml.includes('<span class="sh-head"># Title</span>'));
  assert.ok(mdHtml.includes('<span class="sh-op">- </span>'));
  assert.ok(mdHtml.includes('<span class="sh-op">1. </span>'));
  assert.ok(!mdHtml.includes("\r"));

  const crlfYaml = "name: local-mcp\r\nport: 3000\r\n";
  const yamlHtml = highlightCode(crlfYaml, { filePath: "config.yml" });
  assert.ok(yamlHtml.includes('<span class="sh-prop">name</span>'));
  assert.ok(!yamlHtml.includes("\r"));
});

test("renderMarkdown resolves local image paths safely when resolveLocalImageUrl is provided", () => {
  const seen = [];
  const resolver = (filePath) => {
    seen.push(filePath);
    return {
      src: `/api/ui/workspace/file-raw?path=${encodeURIComponent(filePath)}&mode=preview&w=1600`,
      rawSrc: `/api/ui/workspace/file-raw?path=${encodeURIComponent(filePath)}&mode=raw`,
      deferSrc: false,
    };
  };

  const md = [
    "![LocalMCP 字体实机对比样张](C:/Users/quietphoenix/.gemini/antigravity/brain/4fa31529/font-specimen.png)",
    "",
    "![WinBackslash](C:\\Users\\quietphoenix\\shot.webp)",
    "",
    "![LeadingSlashWin](/C:/Users/quietphoenix/leading.jpg)",
    "",
    "![FileScheme](file:///C:/Users/quietphoenix/scheme%20shot.png)",
    "",
    "![RelativeImg](./images/demo.svg)",
    "",
    "![RefImg][fig1]",
    "",
    "行内图标 [![InlineBadge](badge.png)](https://localmcp.net) 测试。",
    "",
    "![NotAnImage](C:/Users/quietphoenix/.env)",
    "",
    "![TextFile](C:/Users/quietphoenix/notes.txt)",
    "",
    "[fig1]: /Users/alice/docs/arch.png",
  ].join("\n");

  const html = renderMarkdown(md, { resolveLocalImageUrl: resolver });
  assert.ok(!html.includes("file:///"), "must never emit raw file:/// URLs");
  assert.ok(html.includes('<figure class="md-figure">'));
  assert.ok(html.includes('<figcaption class="md-figcaption">LocalMCP 字体实机对比样张</figcaption>'));
  assert.ok(html.includes('data-local-image="1"'));
  assert.ok(html.includes('data-local-path="C:/Users/quietphoenix/.gemini/antigravity/brain/4fa31529/font-specimen.png"'));
  assert.ok(html.includes('data-local-path="C:\\Users\\quietphoenix\\shot.webp"'));
  assert.ok(html.includes('data-local-path="C:/Users/quietphoenix/leading.jpg"'));
  assert.ok(html.includes('data-local-path="C:/Users/quietphoenix/scheme shot.png"'));
  assert.ok(html.includes('data-local-path="./images/demo.svg"'));
  assert.ok(html.includes('data-local-path="/Users/alice/docs/arch.png"'));
  assert.ok(html.includes('class="md-img md-img-inline"'));
  assert.ok(!html.includes(".env&amp;mode="), "non-image local files must never resolve to <img>");
  assert.ok(!html.includes("notes.txt&amp;mode="), "non-image local files must never resolve to <img>");
  assert.ok(html.includes('<span class="md-img-alt">NotAnImage</span>'));
  assert.equal(seen.length, 7);

  const mobileHtml = renderMarkdown("![MobileShot](C:/tmp/a.png)", {
    resolveLocalImageUrl: (p) => ({
      src: `/api/ui/workspace/file-raw?path=${encodeURIComponent(p)}&mode=preview`,
      deferSrc: true,
    }),
  });
  assert.ok(mobileHtml.includes('data-local-src="/api/ui/workspace/file-raw?'));
  assert.ok(!/\ssrc="/.test(mobileHtml), "deferred mobile image must not emit eager src attribute");

  const hostileHtml = renderMarkdown("![Bad](C:/tmp/a.png)\n\n![Bad2](C:/tmp/b.png)", {
    resolveLocalImageUrl: (p) => (p.endsWith("a.png") ? "javascript:alert(1)" : "//evil.test/x.png"),
  });
  assert.ok(!/<img\b/i.test(hostileHtml), "unsafe resolver URLs must be rejected");
});

test("renderMarkdown renders GitHub-style Alerts and Antigravity carousel blocks", () => {
  const md = [
    "> [!NOTE]",
    "> 上图仅为字形样张。若选 **方案 1** 或 `public/fonts/`。",
    "",
    "> [!TIP]  ",
    "> 使用双空格硬换行也能正确识别。",
    "",
    "> [!IMPORTANT]",
    ">",
    "> 独立分段提示内容。",
    "",
    "> [!WARNING] 单行警告说明",
    "",
    "> [!CAUTION]",
    "> 高风险操作提示。",
    "",
    "> [!UNKNOWN]",
    "> 未知标识保留普通引用。",
    "",
    "````carousel",
    "![Slide1](C:/tmp/slide1.png)",
    "<!-- slide -->",
    "```js",
    "const x = 1;",
    "```",
    "````",
  ].join("\n");

  const html = renderMarkdown(md, {
    resolveLocalImageUrl: (p) => `/api/ui/workspace/file-raw?path=${encodeURIComponent(p)}&mode=preview`,
  });
  assert.ok(html.includes('class="md-alert md-alert-note" data-alert-type="note"'));
  assert.ok(html.includes('class="md-alert md-alert-tip" data-alert-type="tip"'));
  assert.ok(html.includes('class="md-alert md-alert-important" data-alert-type="important"'));
  assert.ok(html.includes('class="md-alert md-alert-warning" data-alert-type="warning"'));
  assert.ok(html.includes('class="md-alert md-alert-caution" data-alert-type="caution"'));
  assert.ok(!html.includes("[!NOTE]"), "raw [!NOTE] marker must be stripped");
  assert.ok(!html.includes("[!TIP]"), "raw [!TIP] marker must be stripped");
  assert.ok(html.includes("<strong>方案 1</strong>"));
  assert.ok(html.includes('<blockquote class="md-quote">'));
  assert.ok(html.includes("[!UNKNOWN]"));
  assert.ok(html.includes('class="md-carousel" data-slide-count="2"'));
  assert.ok(html.includes("SLIDE 01 / 02"));
  assert.ok(html.includes("SLIDE 02 / 02"));
  assert.ok(html.includes('data-local-path="C:/tmp/slide1.png"'));
});

test("renderMarkdown supports GitHub README HTML constructs (details, align, picture, badges, br in tables, kbd, anchors) safely", () => {
  const md = [
    "<!-- hidden github comment -->",
    '<div align="center">',
    '<picture><source media="(prefers-color-scheme: dark)" srcset="https://example.com/dark.png" /><img src="https://example.com/light.png" width="320" alt="Hero" /></picture>',
    '<p align="center"><a href="https://github.com/ssesweb/local-mcp"><img src="https://img.shields.io/badge/test-pass-green" alt="Badge" /></a></p>',
    "</div>",
    "",
    "# Quick Start",
    "",
    "Jump to [Quick Start](#quick-start). Press <kbd>Ctrl</kbd>+<kbd>K</kbd>, H<sub>2</sub>O, 2<sup>8</sup>, <mark>focus</mark>.",
    "",
    "| Feature | Notes |",
    "| --- | --- |",
    "| Mobile | Line 1<br>Line 2 |",
    "",
    "<details open>",
    "<summary>More Details</summary>",
    "",
    "- Item A",
    "- Item B",
    "",
    "</details>",
  ].join("\n");

  const html = renderMarkdown(md);
  assert.ok(!html.includes("hidden github comment"), "HTML comments must be stripped");
  assert.ok(html.includes('<div class="md-html-div" data-align="center">'));
  assert.ok(html.includes('<picture class="md-picture">'));
  assert.ok(html.includes('<source media="(prefers-color-scheme: dark)" srcset="https://example.com/dark.png" />'));
  assert.ok(html.includes('src="https://example.com/light.png"'));
  assert.ok(html.includes('width="320"'));
  assert.ok(html.includes('<p class="md-p" data-align="center">'));
  assert.ok(html.includes('id="md-h-quick-start"'));
  assert.ok(html.includes('href="#md-h-quick-start"'));
  assert.ok(html.includes('<kbd class="md-kbd">Ctrl</kbd>'));
  assert.ok(html.includes("<sub>2</sub>"));
  assert.ok(html.includes("<sup>8</sup>"));
  assert.ok(html.includes('<mark class="md-mark">focus</mark>'));
  assert.ok(html.includes("Line 1<br />Line 2"));
  assert.ok(html.includes('<details class="md-details" open>'));
  assert.ok(html.includes('<summary class="md-summary">More Details</summary>'));
});

test("renderMarkdown renders YAML frontmatter as metadata card instead of Setext H2 heading", () => {
  const skillMd = [
    "---",
    "name: agent-history-miner",
    "description: 挖掘 Codex/Claude/Cursor/Pi 的 JSONL 对话历史，提炼高频工作流并做 Skill 沉淀决策。",
    "tags:",
    "  - workflow",
    "  - skill",
    "note: |-",
    "  第一行",
    "  第二行",
    "---",
    "",
    "# Agent 对话历史工作流挖掘（总路由）",
  ].join("\n");

  const html = renderMarkdown(skillMd);
  assert.ok(html.includes('class="md-frontmatter" data-frontmatter="yaml"'), html);
  assert.ok(!/<h2\b[^>]*>[^<]*agent-history-miner/i.test(html), "frontmatter must not render as Setext H2");
  assert.ok(html.includes('<dt class="md-fm-key">name</dt>'));
  assert.ok(html.includes('<dd class="md-fm-val">agent-history-miner</dd>'));
  assert.ok(html.includes('<span class="md-fm-tag">workflow</span>'));
  assert.ok(html.includes("第一行<br />第二行"));
  assert.ok(html.includes('<h1 id="md-h-'));

  const nestedYaml = [
    "---",
    "name: demo",
    "meta:",
    "  nested: value",
    "---",
    "",
    "Body",
  ].join("\n");
  const fallbackHtml = renderMarkdown(nestedYaml);
  assert.ok(fallbackHtml.includes("md-frontmatter-fallback"));
  assert.ok(fallbackHtml.includes('<pre class="md-frontmatter-raw">'));
  assert.ok(!/<h2\b/i.test(fallbackHtml));

  const xssYaml = [
    "---",
    'name: "<script>alert(1)</script>"',
    "---",
    "Safe",
  ].join("\n");
  const xssHtml = renderMarkdown(xssYaml);
  assert.ok(!xssHtml.includes("<script>"));
  assert.ok(xssHtml.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));

  const plainRules = "---\n普通段落没有冒号\n---\n\n正文";
  const plainHtml = renderMarkdown(plainRules);
  assert.ok(!plainHtml.includes("md-frontmatter"));
});

test("renderMarkdown renders Mermaid flowcharts (including screenshot <br/>, diamond, quoted edge labels), sequence, state, and pie safely", () => {
  const md = [
    "```mermaid",
    "flowchart TD",
    '    A["1. 粘贴店铺 / 榜单链接"] --> B["2. 全量采集并留存 (如 980 条)"]',
    '    B --> C["3. screen-source 一次硬筛<br/>父体去重 + 仅 FBA + 售价 + 重量 + 上架天数 + 自身月销 >= 30 + 双语排除词/IP"]',
    '    C --> D["4. AI 语义复核<br/>补踢成人 / 儿童 / 敏感 / 大牌 IP 等"]',
    '    D --> F["6. 费率与三渠道核价<br/>海运 / 卡航 / 空派 (DE 为 UPS)"]',
    '    F --> G{"7. 海运净利率 >= 15% ?"}',
    '    G -- "否 (10%~15% 待定 / <10% 淘汰)" --> H["8. 写入任务待审核 (人工可放行)"]',
    '    G -- "是" --> I["9. 市场 5 竞品真实核验<br/>minSales=30 / maxPrice=12 / 三层递补"]',
    '    I --> J["10. 人工确认入主选品池"]',
    "```",
    "",
    "```mermaid",
    "flowchart LR",
    "    subgraph Core [核心流程]",
    '        S1([开始]) --> S2{{"判断"}}',
    '        S2 -->|重试| S1',
    '        S2 ==> S3[(数据库)]',
    "    end",
    '    style S1 fill:#123456,stroke:url(javascript:alert(1))',
    '    S4["<script>alert(1)</script>"] --> S3',
    "```",
    "",
    "```mermaid",
    "sequenceDiagram",
    "    autonumber",
    "    actor U as 用户",
    "    participant S as 服务端",
    "    U->>S: 提交任务",
    "    alt 校验通过",
    "        S-->>U: 返回结果",
    "    else 校验失败",
    "        S--xU: 报错提示",
    "    end",
    "    Note over U,S: 结束说明",
    "```",
    "",
    "```mermaid",
    "stateDiagram-v2",
    "    [*] --> Idle",
    "    Idle --> Running : start",
    "    Running --> [*]",
    "```",
    "",
    "```mermaid",
    "pie showData",
    "    title 渠道占比",
    '    "海运" : 65',
    '    "卡航" : 25',
    '    "空派" : 10',
    "```",
    "",
    "```mermaid",
    "gantt",
    "    title unsupported falls back",
    "```",
  ].join("\n");

  const html = renderMarkdown(md, { copyCodeLabel: "复制代码", diagramViewLabel: "图形", sourceViewLabel: "源码" });
  assert.equal((html.match(/class="md-code-card md-mermaid-card"/g) || []).length, 5, "all 5 supported mermaid blocks render");
  assert.ok(html.includes('data-mermaid-type="flowchart"'));
  assert.ok(html.includes('data-mermaid-type="sequence"'));
  assert.ok(html.includes('data-mermaid-type="pie"'));
  assert.ok(html.includes('data-action="toggle-mermaid-view"'));
  assert.ok(html.includes("否 (10%~15% 待定 / &lt;10% 淘汰)"), "angle bracket inside quoted edge label must be escaped and preserved");
  assert.ok(html.includes("md-mermaid-source"), "source view must remain toggleable");
  const svgBlocks = [...html.matchAll(/<svg class="mmd-svg"[\s\S]*?<\/svg>/g)].map((m) => m[0]);
  assert.equal(svgBlocks.length, 5, "should emit exactly 5 mermaid SVGs");
  const allSvg = svgBlocks.join("\n");
  assert.ok(allSvg.includes("核心流程"), "subgraph title should render");
  assert.ok(allSvg.includes('fill="#123456"'), "safe fill style should apply");
  assert.ok(!allSvg.includes("javascript:alert(1)"), "unsafe style url must be stripped from SVG");
  assert.ok(!allSvg.includes("<script>alert(1)</script>"), "XSS node label must be escaped in SVG");
  assert.ok(allSvg.includes("alt · 校验通过"), "sequence alt frame should render");
  assert.ok(!allSvg.includes(">S-<"), "S--xU must not greedily create participant S-");
  assert.ok(allSvg.includes("海运 (65, 65.0%)"), "pie showData legend should render");
  assert.ok(allSvg.includes("mmd-arr-"), "marker definitions should render");
  assert.ok(html.includes('class="md-code-card"'), "unsupported gantt block should fall back to code card");
  const markerIds = [...allSvg.matchAll(/<marker id="(mmd-arr-[0-9a-f]+)"/g)].map((m) => m[1]);
  assert.equal(markerIds.length, new Set(markerIds).size, "marker IDs must be unique per diagram");
  assert.ok(!/font-size="(?:[0-9]|1[0-2])(?:\.\d+)?"/.test(allSvg), "SVG font-size must stay >= 13");
});

test("renderMarkdown supports LaTeX math (display, inline, currency-safe), ==highlight==, and scoped footnote jump links", () => {
  const md = [
    "价格区间 $29.99 与 $34.99，范围 $10-$20，转义 \\$50，代码 `$x_1 + x_2$` 均保持原样。",
    "",
    "行内公式 $O(n \\log n)$ 以及 \\(E = mc^2\\)，重点 ==核心结论==，比较式 a == b 保留原样。[^n1]",
    "",
    "$$",
    "\\text{净利润} = \\frac{R - C}{R} \\times \\sqrt{x_1^2 + x_2^2}",
    "$$",
    "",
    "\\[",
    "\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}",
    "\\]",
    "",
    "[^n1]: 脚注说明内容。",
  ].join("\n");

  const html = renderMarkdown(md);
  assert.ok(html.includes("$29.99"), html);
  assert.ok(html.includes("$34.99"), html);
  assert.ok(html.includes("$10-$20"), html);
  assert.ok(html.includes("$50"), html);
  assert.ok(html.includes('<code class="md-inline-code">$x_1 + x_2$</code>'));
  assert.ok(!html.includes("<em>1 + x</em>"), "underscores inside math must not turn into <em>");
  assert.ok(html.includes('<span class="md-math-inline"'), "inline math should render");
  assert.ok(html.includes('<div class="md-math-block"'), "display math should render");
  assert.ok(html.includes("<mfrac>"), "fraction should convert to MathML <mfrac>");
  assert.ok(html.includes("<msqrt>"), "sqrt should convert to MathML <msqrt>");
  assert.ok(html.includes("<munderover>"), "sum limits should convert to MathML <munderover>");
  assert.ok(html.includes('<mark class="md-mark">核心结论</mark>'));
  assert.ok(html.includes("a == b"));
  assert.ok(html.includes('class="md-fn-link"'));
  assert.ok(html.includes('class="md-fn-back"'));

  const mathXss = renderMarkdown("$$\\text{<script>alert(1)</script>}$$");
  assert.ok(!mathXss.includes("<script>alert(1)</script>"));
  assert.ok(mathXss.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
});

test("renderMarkdown closes unclosed raw HTML tags so formatting cannot leak into later blocks or turns", () => {
  const unclosedCode = renderMarkdown("前面讨论过 <code> 标签\n\n我建议不要抄的：\n\n1. 第一条\n\n裁决回复后继续。");
  assert.equal(
    unclosedCode,
    '<div class="md-prose"><p class="md-p">前面讨论过 <code class="md-inline-code"> 标签</code></p><p class="md-p">我建议不要抄的：</p><ol class="md-list"><li>第一条</li></ol><p class="md-p">裁决回复后继续。</p></div>'
  );

  const selfClosedNonVoid = renderMarkdown("不要用 <code/> 占位\n\n下一段正常");
  assert.equal(
    selfClosedNonVoid,
    '<div class="md-prose"><p class="md-p">不要用 <code class="md-inline-code"></code> 占位</p><p class="md-p">下一段正常</p></div>'
  );

  const nestedUnclosed = renderMarkdown("<div>\n\n<b><i>交叉\n\n下一段\n\n</div></b></code>");
  assert.ok(nestedUnclosed.includes('<p class="md-p"><b><i>交叉</i></b></p>'), nestedUnclosed);
  assert.ok(nestedUnclosed.includes('<p class="md-p">下一段</p>'), nestedUnclosed);
  assert.ok(nestedUnclosed.endsWith("</div></div>"), nestedUnclosed);
  assert.ok(!nestedUnclosed.includes("</b></div>"), nestedUnclosed);
  assert.ok(!nestedUnclosed.includes("</code>"), nestedUnclosed);

  const strayClose = renderMarkdown("普通文本 </div></article></code> 结尾");
  assert.equal(strayClose, '<div class="md-prose"><p class="md-p">普通文本 &lt;/article&gt; 结尾</p></div>');

  const unclosedContainer = renderMarkdown('<details open><summary>标题</summary>\n\n正文');
  assert.ok(unclosedContainer.endsWith("</details></div>"), unclosedContainer);

  const bodyBeforeFootnote = renderMarkdown("<div>\n\n正文引用[^fn1] 与 <code> 未闭合\n\n[^fn1]: 脚注里 <code> 未闭合");
  assert.ok(bodyBeforeFootnote.includes('</code></p></div><section class="md-footnotes"'), bodyBeforeFootnote);
  assert.ok(bodyBeforeFootnote.includes('<code class="md-inline-code"> 未闭合</code><a class="md-fn-back"'), bodyBeforeFootnote);

  const containerInFootnote = renderMarkdown("引用[^fn2]\n\n[^fn2]: <div>脚注容器");
  const fnSection = containerInFootnote.slice(containerInFootnote.indexOf('<section class="md-footnotes"'));
  assert.ok(fnSection.includes('</div><a class="md-fn-back"'), fnSection);
  assert.ok(fnSection.endsWith('</li></ol></section></div>'), fnSection);
});
