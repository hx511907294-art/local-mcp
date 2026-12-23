import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { SUPPORTED_UI_LOCALES, UI_LOCALES } from "../../src/ui/copy.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const appSource = readFileSync(path.join(ROOT, "src/ui/public/app.js"), "utf8");
const stylesSource = readFileSync(path.join(ROOT, "src/ui/public/styles.css"), "utf8");

test("copy.js exposes all 9-locale bot import/register keys with consistent {device} placeholders", () => {
  const requiredKeys = [
    "botImportBtn",
    "botImportTitle",
    "botImportExportHint",
    "botImportPlanBtn",
    "botImportRegenerateBtn",
    "botImportApplyBtn",
    "botImportCopyPrompt",
    "botImportFolderLabel",
    "botImportModeAgent",
    "botImportModeFolder",
    "botImportRegScopeBot",
    "botImportRegScopeSession",
    "botImportRegScopeExternal",
    "botImportRegHintBot",
    "botImportRegHintSession",
    "botImportRegHintExternal",
    "botImportRegHintExternalUnavailable",
    "botImportRegCopyBtn",
    "botImportRegExternalBtn",
    "botImportRegPromptBot",
    "botImportRegPromptSession",
    "botImportExportPrompt",
    "botImportCopiedToast",
  ];

  for (const locale of SUPPORTED_UI_LOCALES) {
    const room = UI_LOCALES[locale]?.workbench?.rooms;
    assert.ok(room, `missing workbench.rooms copy for locale ${locale}`);
    for (const key of requiredKeys) {
      assert.equal(typeof room[key], "string", `missing ${locale}.workbench.rooms.${key}`);
      assert.ok(room[key].trim().length > 0, `empty ${locale}.workbench.rooms.${key}`);
    }
    assert.ok(room.botImportRegPromptBot.includes("{device}"), `${locale} bot prompt missing {device}`);
    assert.ok(room.botImportRegPromptSession.includes("{device}"), `${locale} session prompt missing {device}`);
  }

  assert.equal(UI_LOCALES.zh.workbench.rooms.botImportRegHintBot, "发给已接入此设备 LocalMCP 网络的 Agent");
  assert.equal(UI_LOCALES.zh.workbench.rooms.botImportRegHintSession, "发给已接入此设备 LocalMCP 网络的会话");
});

test("bot import modal uses minimal agent-first segmented UI and preserves folder import hooks", () => {
  const start = appSource.indexOf('if (isCreating && createView === "import")');
  const end = appSource.indexOf('if (isCreating && createView === "templates")', start);
  assert.ok(start > 0 && end > start, "import modal branch not found");
  const branch = appSource.slice(start, end);

  assert.match(branch, /const sourceTab = imp\.sourceTab === "folder" \? "folder" : "agent"/);
  assert.match(branch, /data-action="bot-import-source-tab"/);
  assert.match(branch, /data-action="bot-import-register-mode"/);
  assert.match(branch, /data-action="bot-import-copy-register"/);
  assert.match(branch, /data-action="bot-import-open-external"/);
  assert.match(branch, /data-action="bot-import-copy-prompt"/);
  assert.match(branch, /data-action="bot-import-plan"/);
  assert.match(branch, /data-action="bot-import-apply"/);
  assert.match(branch, /id="bot-import-folder"/);
  assert.match(branch, /id="bot-import-name"/);
  assert.doesNotMatch(branch, /botImportScanEmpty/, "empty scan hint should stay hidden");
  assert.doesNotMatch(branch, /<span class="field-label">\$\{esc\(c\.botImportTitle/, "duplicate title inside body should be removed");
  assert.match(stylesSource, /\.modal-card\.is-bot-import-modal/);
  assert.match(stylesSource, /\.bot-import-seg\.is-2col/);
  assert.match(stylesSource, /\.bot-import-seg\.is-3col/);
  assert.match(stylesSource, /\.bot-import-seg-btn\.is-active/);
  assert.match(stylesSource, /\.bot-import-body > \.bot-create-tabs/);
  assert.match(appSource, /is-bot-import-modal/);
});
