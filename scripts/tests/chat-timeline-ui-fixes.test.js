import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import path from "node:path";
import test from "node:test";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "/assets/markdown.js") {
      return {
        shortCircuit: true,
        url: new URL("../../src/ui/public/markdown.js", import.meta.url).href,
      };
    }
    if (specifier === "/assets/a2ui-renderer.js") {
      return {
        shortCircuit: true,
        url: new URL("../../src/ui/public/a2ui-renderer.js", import.meta.url).href,
      };
    }
    return nextResolve(specifier, context);
  },
});

import { renderUserBubbleInlineCodeHtml } from "../../src/ui/public/user-message-collapse.js";
import { foldTimelineItems } from "../../src/ui/turn-folding.js";
import { stripTimelineStepPayloads } from "../../src/ui/step-details.js";

const { renderProcessGroupMarkup, resolveRunningPhaseInfo } = await import("../../src/ui/public/turn-timeline.js");

function escHtml(val) {
  return String(val ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

test("renderUserBubbleInlineCodeHtml converts inline backticks safely while preserving fences and plain text", () => {
  const input = [
    "1. 变量名校验：`A-Za-z_][A-Za-z0-9_]*`，备注写入 `# 注释`",
    "2. 支持粘贴 `KEY=VALUE` 到 `.env`",
    "```js",
    "const x = `keep_raw`;",
    "```",
    "XSS <script>alert(1)</script> and `<b>code</b>`",
  ].join("\n");

  const html = renderUserBubbleInlineCodeHtml(input, escHtml);
  assert.match(html, /<code class="turn-user-code">A-Za-z_\]\[A-Za-z0-9_\]\*<\/code>/);
  assert.match(html, /<code class="turn-user-code"># 注释<\/code>/);
  assert.match(html, /<code class="turn-user-code">KEY=VALUE<\/code>/);
  assert.match(html, /<code class="turn-user-code">\.env<\/code>/);
  assert.ok(!html.includes("<script>"), "must escape raw script tags");
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /<code class="turn-user-code">&lt;b&gt;code&lt;\/b&gt;<\/code>/);
  assert.match(html, /const x = `keep_raw`;/);
});

test("short commentary with long file:// markdown links does not trigger spurious collapse controls", () => {
  const shortCommentary =
    "我开始在独立工作树 `local-mcp-wt-env-secret-batch` 中修改 " +
    "[secret-env-helpers.js](file:///C:/Users/quietphoenix/Documents/GitHub/local-mcp-wt-env-secret-batch/src/ui/public/secret-env-helpers.js)、" +
    "[api.js](file:///C:/Users/quietphoenix/Documents/GitHub/local-mcp-wt-env-secret-batch/src/ui/api.js)、" +
    "[styles.css](file:///C:/Users/quietphoenix/Documents/GitHub/local-mcp-wt-env-secret-batch/src/ui/public/styles.css) 和 " +
    "[app.js](file:///C:/Users/quietphoenix/Documents/GitHub/local-mcp-wt-env-secret-batch/src/ui/public/app.js)，补齐批量保存和只读已有变量名列表。";
  assert.ok(shortCommentary.length > 520, "raw markdown string exceeds 520 chars");

  const folded = foldTimelineItems(
    [
      { kind: "user", text: "开始修改", time: "2026-12-23T06:45:00Z" },
      { kind: "assistant", text: shortCommentary, isStageReply: true, time: "2026-12-23T06:47:39Z" },
      { kind: "tool", id: "t1", name: "edit_file", arguments: "{}", time: "2026-12-23T06:48:41Z" },
    ],
    { sessionStatus: "running", cwd: "C:\\repo" }
  );
  const { timeline: slimTimeline } = stripTimelineStepPayloads(Array.isArray(folded) ? folded : folded.timeline);
  const pg = slimTimeline.find((item) => item.kind === "process_group");
  assert.ok(pg, "expected process_group");
  const noteStep = pg.steps.find((s) => s.stepKind === "commentary");
  assert.ok(noteStep, "expected commentary step");
  assert.equal(noteStep.hasDetail, false, "short visible commentary must not set hasDetail");
  assert.equal(noteStep.text, shortCommentary, "short visible commentary stays inline");

  const html = renderProcessGroupMarkup("s1", pg, 0, {
    UI_COPY: { session: { capsuleCollapse: "收起", capsuleExpand: "展开", collapseLines: "收起", copyCode: "复制" } },
    ICONS: { layers: "", chevronRight: "", think: "" },
    formatDurationMs: () => "",
    userToggledGroups: new Map([["s1:pg:s" + (pg.seq ?? ""), true]]),
    expandedStepDetails: new Set(),
    stepDetailCache: new Map(),
    toolVerbLabel: (v) => v,
    toolVariantIcon: () => "",
    toolTargetText: (st) => st.target || st.name || "",
  });
  assert.ok(!html.includes("tool-code-fold-btn"), "must not render fold/collapse button for 2-line commentary");
});

test("answeredQuestion optimistic reply expires cleanly and does not force running footer into waiting", async () => {
  const appCode = await readFile(path.resolve("src/ui/public/app.js"), "utf8");
  const normMatch = appCode.match(/function normalizeOptimisticCompareText\([\s\S]*?\n\}/);
  const isConfMatch = appCode.match(/function isOptimisticConfirmedByServer\([\s\S]*?\n\}/);
  const recMatch = appCode.match(/function reconcileOptimisticWithServer\([\s\S]*?\n\}/);
  assert.ok(normMatch && isConfMatch && recMatch);
  const run = new Function(`
    const state = {
      confirmedClientMsgIdsBySession: new Map(),
      pendingClientMsgBySession: new Map(),
      optMap: new Map(),
    };
    const HTTP_HANDOFF_TIMEOUT_MS = 45000;
    const wbCopy = () => ({ taskInterruptedFallback: "interrupted" });
    const engineLabel = (e) => e;
    const getSessionOptimisticMessages = (sid) => state.optMap.get(sid) || [];
    const setSessionOptimisticMessages = (sid, list) => {
      if (list.length) state.optMap.set(sid, list);
      else state.optMap.delete(sid);
    };
    ${normMatch[0]}
    ${isConfMatch[0]}
    ${recMatch[0]}
    return { state, reconcileOptimisticWithServer };
  `);
  const { state, reconcileOptimisticWithServer } = run();
  const sid = "antigravity:test-ask";
  const recentMs = Date.now() - 1000;
  state.optMap.set(sid, [
    {
      id: "opt_ask_recent",
      text: "刚提交的提问答复",
      normText: "刚提交的提问答复",
      baseLastSeq: 2,
      createdAtMs: recentMs,
      createdAtIso: new Date(recentMs).toISOString(),
      status: "sending",
      answeredQuestion: true,
    },
  ]);
  const liveRes = reconcileOptimisticWithServer(sid, {
    id: sid,
    status: "running",
    timeline: [
      { seq: 1, kind: "user", text: "hi" },
      { seq: 3, kind: "process_group", active: true, steps: [{ stepKind: "tool", name: "run_command", status: "running" }] },
    ],
  });
  const liveTail = liveRes.timeline[liveRes.timeline.length - 1];
  assert.equal(liveTail._optimisticAnswered, true);
  const phase = resolveRunningPhaseInfo(liveRes, {
    UI_COPY: { session: { runningWaiting: "等待响应中…", runningCommand: "运行命令中…" } },
  });
  assert.notEqual(phase.phase, "waiting", "running footer must ignore _optimisticAnswered placeholder");

  const oldMs = Date.now() - 180_000;
  state.optMap.set(sid, [
    {
      id: "opt_ask_old",
      text: "旧提问答复",
      normText: "旧提问答复",
      baseLastSeq: 2,
      createdAtMs: oldMs,
      createdAtIso: new Date(oldMs).toISOString(),
      status: "sending",
      answeredQuestion: true,
    },
  ]);
  const expiredRes = reconcileOptimisticWithServer(sid, {
    id: sid,
    status: "running",
    timeline: [
      { seq: 1, kind: "user", text: "hi" },
      { seq: 3, kind: "process_group", active: true, steps: [] },
    ],
  });
  assert.equal(state.optMap.has(sid), false, "answeredQuestion optimistic bubble must expire after grace window");
  assert.equal(expiredRes.timeline.some((t) => t._optimistic), false);
});
