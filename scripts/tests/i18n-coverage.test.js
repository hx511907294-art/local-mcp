import { runI18nDomAudit } from "./helpers/i18n-dom-audit-helpers.mjs";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { getAcpInstallHint } from "../../src/agents/acp-registry.js";
import { detectAuthPageLanguage, normalizeSsrLang, renderAuthPageHtml } from "../../src/core/auth-page.js";
import { buildDefaultHints } from "../../src/core/context-discovery.js";
import { renderJoinPageHtml } from "../../src/core/join-page.js";
import { buildMeshSkillFiles } from "../../src/core/mesh.js";
import { renderNotFoundPageHtml } from "../../src/core/not-found-page.js";
import { renderPortalPageHtml } from "../../src/core/portal-page.js";
import { BUILTIN_SKILL_PACKS, listSkillPacks } from "../../src/core/skill-packs.js";
import { helpText as renderCliHelpText, options as parseCliOptions, translate as cliTranslate } from "../../src/cli/options.js";
import {
  COMMAND_I18N_CATALOG,
  PERM_I18N_DESCRIPTIONS,
  SUPPORTED_UI_LOCALES,
  TOOL_I18N_CATALOG,
  UI_LOCALES,
  getUiCopy,
  localizeCommandOrSkillMeta,
  localizePermDescription,
  localizeToolMeta,
  normalizeUiLocale,
  pickLocalizedNotes,
  pickLocalizedSummary,
  resolveUiLocale,
} from "../../src/ui/copy.js";
import { renderShareShellHtml, renderShareUnavailableHtml } from "../../src/ui/share-page.js";

const require = createRequire(import.meta.url);
const { extractReleaseDigest } = require("../../src/core/update-state.cjs");
const mainRecovery = require("../../desktop/main.cjs");

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const EXPECTED_LOCALES = ["zh", "zh-Hant", "en", "ja", "es", "ko", "fr", "de", "pt"];
const LONG_TEST_LOCALES = ["de", "es", "fr", "pt", "ko", "zh-Hant", "zh", "en", "ja"];

const NATIVE_LANG_NAMES = {
  zh: "简体中文",
  "zh-Hant": "繁體中文",
  en: "English",
  ja: "日本語",
  es: "Español",
  ko: "한국어",
  fr: "Français",
  de: "Deutsch",
  pt: "Português",
};

const FLAG_OR_REGION_RE = /[\uD83C][\uDDE6-\uDDFF][\uD83C][\uDDE6-\uDDFF]|[（(](?:Taiwan|Hong Kong|Macao|China|Brazil|Portugal|Spain|Mexico|France|Germany|Korea|Japan|US|UK|台灣|臺灣|香港|澳門|中國|巴西|葡萄牙|西班牙|法國|德國|韓國|日本|美國|英國)[）)]/i;

function extractPlaceholders(str) {
  const hits = String(str || "").match(/\{[a-zA-Z0-9_]+\}/g) || [];
  return [...new Set(hits)].sort();
}

function walkLeafStrings(node, prefix = "", out = new Map()) {
  if (typeof node === "string") {
    out.set(prefix, node);
    return out;
  }
  if (Array.isArray(node)) {
    out.set(`${prefix}.__length`, String(node.length));
    node.forEach((item, idx) => walkLeafStrings(item, `${prefix}[${idx}]`, out));
    return out;
  }
  if (node && typeof node === "object") {
    for (const [k, v] of Object.entries(node)) {
      walkLeafStrings(v, prefix ? `${prefix}.${k}` : k, out);
    }
  }
  return out;
}

function assertDictParity(dictsByLocale, label, { skipKeys = new Set() } = {}) {
  for (const loc of EXPECTED_LOCALES) {
    assert.ok(dictsByLocale[loc], `${label} missing locale ${loc}`);
  }
  const refKeys = Object.keys(dictsByLocale.zh).sort();
  for (const loc of EXPECTED_LOCALES) {
    const locKeys = Object.keys(dictsByLocale[loc]).sort();
    assert.deepEqual(locKeys, refKeys, `${label}[${loc}] keys diverge from zh`);
    for (const key of refKeys) {
      if (skipKeys.has(key)) continue;
      const refVal = String(dictsByLocale.zh[key] ?? "");
      const val = String(dictsByLocale[loc][key] ?? "");
      assert.ok(val.trim().length > 0, `${label}[${loc}].${key} must not be empty`);
      assert.deepEqual(
        extractPlaceholders(val),
        extractPlaceholders(refVal),
        `${label}[${loc}].${key} placeholder mismatch vs zh (${refVal} vs ${val})`
      );
    }
  }
}



test("9-locale copy, catalogs, skill packs, SSR pages, Android resources, and normalization maintain 100% key parity", async () => {
  // 1. Canonical 9-locale contract (BCP 47 zh-Hant, zero zh-TW key, zero flags/region suffixes)
  assert.deepEqual([...SUPPORTED_UI_LOCALES], EXPECTED_LOCALES);
  assert.deepEqual(Object.keys(UI_LOCALES), EXPECTED_LOCALES);
  assert.equal(Object.hasOwn(UI_LOCALES, "zh-TW"), false, "zh-TW must not be a UI_LOCALES primary key");

  // 2. Normalization checks (including zh-TW/zh-HK/zh-MO/zh-Hant -> zh-Hant)
  const normCases = [
    ["zh-Hant", "zh-Hant"],
    ["zh-Hant-TW", "zh-Hant"],
    ["zh-TW", "zh-Hant"],
    ["zh_HK", "zh-Hant"],
    ["zh-MO", "zh-Hant"],
    ["zh-CN", "zh"],
    ["zh-SG", "zh"],
    ["en-GB", "en"],
    ["ja-JP", "ja"],
    ["es-419", "es"],
    ["ko-KR", "ko"],
    ["fr-FR", "fr"],
    ["de-AT", "de"],
    ["pt-BR", "pt"],
  ];
  for (const [input, expected] of normCases) {
    assert.equal(normalizeUiLocale(input), expected, `normalizeUiLocale(${input})`);
    assert.equal(resolveUiLocale("auto", input), expected, `resolveUiLocale(auto, ${input})`);
    assert.equal(normalizeSsrLang(input), expected, `normalizeSsrLang(${input})`);
    assert.equal(detectAuthPageLanguage({ headers: { "accept-language": `${input},en;q=0.7` } }, "", "auto").lang, expected);
    assert.equal(
      extractReleaseDigest({ notesI18n: { [expected]: [`Note-${expected}`] }, uiLanguage: input }).notes[0],
      `Note-${expected}`,
      `extractReleaseDigest(${input})`
    );
  }
  assert.equal(resolveUiLocale("auto", "ru-RU"), "en");

  // 3. UI_LOCALES deep leaf key + placeholder + pure language label parity
  const zhLeaves = walkLeafStrings(UI_LOCALES.zh);
  assert.ok(zhLeaves.size >= 1500, `Expected full UI_LOCALES leaf coverage, got ${zhLeaves.size}`);
  for (const loc of EXPECTED_LOCALES) {
    const locObj = UI_LOCALES[loc];
    assert.equal(locObj.langCode, loc);
    for (const [langId, expectedName] of Object.entries(NATIVE_LANG_NAMES)) {
      const renderedName = locObj.lang?.[langId];
      assert.equal(renderedName, expectedName, `UI_LOCALES.${loc}.lang[${langId}] mismatch`);
      assert.equal(FLAG_OR_REGION_RE.test(renderedName), false, `Forbidden flag/region in ${renderedName}`);
    }
    const leaves = walkLeafStrings(locObj);
    assert.deepEqual([...leaves.keys()].sort(), [...zhLeaves.keys()].sort(), `UI_LOCALES.${loc} key mismatch vs zh`);
    for (const [k, zhVal] of zhLeaves.entries()) {
      const locVal = leaves.get(k);
      assert.equal(typeof locVal, "string", `UI_LOCALES.${loc}.${k} must be string`);
      if (k !== "session.foldedToolsPrefix") {
        assert.ok(locVal.trim().length > 0, `UI_LOCALES.${loc}.${k} must not be empty`);
      }
      if (k === "langCode") continue;
      if (!k.endsWith(".__length")) {
        assert.deepEqual(
          extractPlaceholders(locVal),
          extractPlaceholders(zhVal),
          `Placeholder mismatch at UI_LOCALES.${loc}.${k}: zh=${zhVal} ${loc}=${locVal}`
        );
      }
    }
  }

  // 4. TOOL_I18N_CATALOG, COMMAND_I18N_CATALOG, PERM_I18N_DESCRIPTIONS parity
  for (const [toolId, entry] of Object.entries(TOOL_I18N_CATALOG)) {
    assert.equal(Object.hasOwn(entry, "zh-TW"), false, `Tool ${toolId} must use zh-Hant, not zh-TW`);
    for (const loc of EXPECTED_LOCALES) {
      assert.ok(Array.isArray(entry[loc]) && entry[loc].length === 2, `Tool ${toolId} missing ${loc}`);
      assert.ok(entry[loc][0].trim() && entry[loc][1].trim(), `Tool ${toolId}[${loc}] has empty title/desc`);
      const meta = localizeToolMeta(toolId, loc);
      assert.equal(meta.known, true);
      assert.equal(meta.name, entry[loc][0]);
    }
  }
  for (const [cmdId, entry] of Object.entries(COMMAND_I18N_CATALOG)) {
    assert.equal(Object.hasOwn(entry, "zh-TW"), false, `Command ${cmdId} must use zh-Hant, not zh-TW`);
    for (const loc of EXPECTED_LOCALES) {
      assert.ok(Array.isArray(entry[loc]) && entry[loc].length === 2, `Command ${cmdId} missing ${loc}`);
      assert.ok(entry[loc][0].trim() && entry[loc][1].trim(), `Command ${cmdId}[${loc}] has empty label/desc`);
      const meta = localizeCommandOrSkillMeta(cmdId, "", loc);
      assert.equal(meta.localized, true);
      assert.equal(meta.label, entry[loc][0]);
    }
  }
  for (const [permKey, entry] of Object.entries(PERM_I18N_DESCRIPTIONS)) {
    assert.equal(Object.hasOwn(entry, "zh-TW"), false, `Perm ${permKey} must use zh-Hant, not zh-TW`);
    for (const loc of EXPECTED_LOCALES) {
      assert.ok(String(entry[loc] || "").trim().length > 0, `Perm ${permKey} missing ${loc}`);
      assert.equal(localizePermDescription(permKey, loc), entry[loc]);
    }
  }

  // 5. Skill packs & fallback guarantees
  const calPack = BUILTIN_SKILL_PACKS.find((p) => p.id === "calendar");
  assert.ok(calPack);
  for (const loc of EXPECTED_LOCALES) {
    assert.ok(calPack.i18n[loc]?.title && calPack.i18n[loc]?.summary && calPack.i18n[loc]?.skillMd, `calendar missing ${loc}`);
    assert.match(calPack.i18n[loc].skillMd, /node calendar\.mjs/);
  }
  assert.equal(listSkillPacks({ locale: "de" })[0].title, calPack.i18n.de.title);
  assert.match(buildMeshSkillFiles("fr")["SKILL.md"], /Connecteur MCP local: outils, schéma, appel & secours/);
  assert.match(buildMeshSkillFiles("fr")["SKILL.md"], /# LocalMCP Slim Host & Universal Connector/);
  assert.match(buildMeshSkillFiles("zh-Hant")["SKILL.md"], /本機 MCP 通用連接器：查工具\/Schema\/呼叫/);
  assert.match(buildMeshSkillFiles("zh-Hant")["SKILL.md"], /多智能体协同/);
  assert.match(buildMeshSkillFiles("ko")["SKILL.md"], /로컬 MCP 범용 커넥터: 실시간 도구\/스키마\/호출 및 폴백/);
  assert.match(buildMeshSkillFiles("de")["SKILL.md"], /Lokaler MCP-Connector: Tools, Schema, Aufruf & Fallback/);
  assert.match(buildMeshSkillFiles("es")["SKILL.md"], /Conector MCP local: herramientas, esquema y respaldo/);
  assert.match(buildMeshSkillFiles("pt")["SKILL.md"], /Conector MCP local: ferramentas, esquema e fallback/);
  assert.match(getAcpInstallHint("omp", "de"), /^Install /);
  assert.match(getAcpInstallHint("omp", "zh-Hant"), /^請先安裝/);
  assert.match(buildDefaultHints("win32", "es").join(" "), /Prefer edit_file/);
  assert.equal(parseCliOptions(["--lang", "zh-Hant"]).lang, "zh");
  assert.equal(parseCliOptions(["--lang", "es"]).lang, "en");
  assert.equal(parseCliOptions([], { LANG: "de_DE.UTF-8" }).lang, "en");
  assert.throws(() => parseCliOptions(["--lang", "invalid_lang"]));
  assert.match(renderCliHelpText(cliTranslate("en")), /--lang zh\|zh-Hant\|en\|ja\|es\|ko\|fr\|de\|pt/);

  // 6. SSR & Share pages 9-locale embedded dict + HTML rendering
  const ssrChecks = [
    ["auth-ui", renderAuthPageHtml({ mode: "ui", lang: "zh", langPref: "auto" })],
    ["auth-oauth", renderAuthPageHtml({ mode: "oauth", lang: "zh" })],
    ["join", renderJoinPageHtml({ lang: "zh", langPref: "auto" }).html],
    ["not-found", renderNotFoundPageHtml({ lang: "zh", langPref: "auto" })],
    ["portal", renderPortalPageHtml({ lang: "zh", langPref: "auto" })],
  ];
  for (const [name, html] of ssrChecks) {
    const m = html.match(/var I18N = (\{[\s\S]*?\});\s*\r?\n\s*var META =/);
    assert.ok(m, `Could not extract embedded I18N from ${name}`);
    const parsedDict = JSON.parse(m[1].replaceAll("<\\/", "</"));
    assertDictParity(parsedDict, `SSR.${name}`);
    assert.match(html, /id="js-lang-select"/);
    for (const [code, label] of Object.entries(NATIVE_LANG_NAMES)) {
      assert.ok(html.includes(`value="${code}"`) && html.includes(label), `${name} select missing option ${code}`);
    }
    assert.equal(html.includes('value="zh-TW"'), false, `${name} select must not use zh-TW`);
  }
  for (const loc of EXPECTED_LOCALES) {
    const shareShell = renderShareShellHtml({ token: "tok_test", lang: loc });
    const shareDis = renderShareUnavailableHtml({ reason: "disabled", lang: loc });
    const shareNf = renderShareUnavailableHtml({ reason: "not_found", lang: loc });
    assert.ok(shareShell.includes(`lang="${loc === "zh" ? "zh" : loc}"`) || shareShell.includes(`lang="${loc === "zh" ? "zh-CN" : loc}"`));
    assert.ok(shareDis.length > 200 && !shareDis.includes("undefined"));
    assert.ok(shareNf.length > 200 && !shareNf.includes("undefined"));
  }

  // 7. Update digest & Desktop main zero-dep recovery 9-locale coverage
  for (const loc of EXPECTED_LOCALES) {
    const digest = extractReleaseDigest({
      summary: "较 v0.3.0 共 5 项更新（abc1234）",
      notesI18n: { [loc]: [`Fix (${loc})`] },
      uiLanguage: loc,
    });
    assert.ok(digest.summary.length > 5 && digest.summary.includes("5"), `extractReleaseDigest summary failed for ${loc}: ${digest.summary}`);
    assert.equal(digest.notes[0], `Fix (${loc})`);
    const bootHtml = mainRecovery.buildZeroDepBootRecoveryHtml({
      locale: loc,
      version: "0.2.11",
      classified: mainRecovery.classifyBootFatalError(Object.assign(new Error("Cannot find module './x.cjs'"), { code: "MODULE_NOT_FOUND" }), loc),
      detail: "stack",
      platform: "win32",
    });
    assert.ok(!bootHtml.includes("undefined"), `Boot recovery HTML undefined for ${loc}`);
  }
  assert.equal(mainRecovery.detectBootRecoveryLocale(""), mainRecovery.detectBootRecoveryLocale(undefined));

  // 8. DeviceIconPicker.jsx 9-locale COPY parity
  const pickerSrc = readFileSync(path.join(REPO_ROOT, "desktop", "renderer-src", "components", "DeviceIconPicker.jsx"), "utf8");
  const pickerCopyMatch = pickerSrc.match(/const COPY = (\{[\s\S]*?\n\});/);
  assert.ok(pickerCopyMatch, "DeviceIconPicker.jsx COPY block missing");
  const pickerCopy = new Function(`return ${pickerCopyMatch[1]}`)();
  for (const loc of EXPECTED_LOCALES) {
    assert.ok(pickerCopy[loc]?.label && pickerCopy[loc]?.customBtn && pickerCopy[loc]?.presets, `DeviceIconPicker missing ${loc}`);
    assert.deepEqual(Object.keys(pickerCopy[loc].presets).sort(), Object.keys(pickerCopy.zh.presets).sort());
  }

  // 9. Android res strings.xml, build.gradle.kts resourceConfigurations & shell-src/connect.html 9-locale parity
  assert.equal(existsSync(path.join(REPO_ROOT, "android", "app", "src", "main", "res", "values-zh-rTW")), false, "Must use values-b+zh+Hant, not values-zh-rTW");
  const androidGradle = readFileSync(path.join(REPO_ROOT, "android", "app", "build.gradle.kts"), "utf8");
  const resCfgMatch = androidGradle.match(/(?:resourceConfigurations|localeFilters)\s*(?:\+=|\.addAll\()\s*listOf\(([^)]+)\)/);
  assert.ok(resCfgMatch, "android/app/build.gradle.kts missing resourceConfigurations/localeFilters listOf(...)");
  const configuredAndroidLocales = Array.from(resCfgMatch[1].matchAll(/"([^"]+)"/g), (m) => m[1]);
  assert.equal(configuredAndroidLocales.includes("zh-rTW"), false, "android/app/build.gradle.kts must use b+zh+Hant, not zh-rTW");
  assert.deepEqual(
    [...configuredAndroidLocales].sort(),
    ["en", "zh", "b+zh+Hant", "ja", "es", "ko", "fr", "de", "pt"].sort(),
    "android/app/build.gradle.kts resourceConfigurations must include all 9 locales so AAPT2 does not strip them"
  );
  const androidFiles = [
    ["en", "values"],
    ["zh", "values-zh"],
    ["zh-Hant", "values-b+zh+Hant"],
    ["ja", "values-ja"],
    ["es", "values-es"],
    ["ko", "values-ko"],
    ["fr", "values-fr"],
    ["de", "values-de"],
    ["pt", "values-pt"],
  ];
  const parseStringsXml = (xml) => {
    const map = {};
    for (const m of xml.matchAll(/<string\s+name="([^"]+)">([\s\S]*?)<\/string>/g)) {
      map[m[1]] = m[2];
    }
    return map;
  };
  const androidDicts = {};
  for (const [loc, folder] of androidFiles) {
    const full = path.join(REPO_ROOT, "android", "app", "src", "main", "res", folder, "strings.xml");
    assert.equal(existsSync(full), true, `Missing Android strings.xml: ${folder}`);
    androidDicts[loc] = parseStringsXml(readFileSync(full, "utf8"));
  }
  const androidRefKeys = Object.keys(androidDicts.en).sort();
  assert.ok(androidRefKeys.length >= 11);
  for (const [loc] of androidFiles) {
    assert.deepEqual(Object.keys(androidDicts[loc]).sort(), androidRefKeys, `Android strings.xml[${loc}] key mismatch`);
    for (const k of androidRefKeys) {
      assert.ok(androidDicts[loc][k].trim().length > 0, `Android strings.xml[${loc}].${k} empty`);
      const refFmt = (androidDicts.en[k].match(/%\d+\$[sd]/g) || []).sort();
      const locFmt = (androidDicts[loc][k].match(/%\d+\$[sd]/g) || []).sort();
      assert.deepEqual(locFmt, refFmt, `Android strings.xml[${loc}].${k} format arg mismatch`);
    }
  }
  const connectHtml = readFileSync(path.join(REPO_ROOT, "android", "shell-src", "connect.html"), "utf8");
  const connectMapMatch = connectHtml.match(/var T_MAP = (\{[\s\S]*?\n\s*\});/);
  assert.ok(connectMapMatch, "connect.html T_MAP block missing");
  const connectDict = new Function(`return ${connectMapMatch[1]}`)();
  assertDictParity(connectDict, "android/shell-src/connect.html");
});

test("Playwright DOM overflow and font/control clipping audit across all 9 languages on Desktop and SSR", async (t) => {
  await runI18nDomAudit(t, { mode: "desktop_ssr" });
});
