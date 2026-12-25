import {
  COMMAND_I18N_CATALOG,
  PERM_I18N_DESCRIPTIONS,
  SUPPORTED_UI_LOCALES,
  TOOL_I18N_CATALOG,
  UI_LOCALES,
  detectSystemLocale,
  formatCreditsBalance,
  formatQuotaResetLocalized,
  getUiCopy,
  isPlaceholderModelName,
  localizeCommandOrSkillMeta,
  localizePermDescription,
  localizePlanType,
  localizeQuotaBucketLabel,
  localizeQuotaGroupName,
  localizeQuotaWindowLabel,
  localizeRuntimeStatusText,
  localizeToolMeta,
  normalizeToolLookupId,
  normalizeUiLocale,
  pickLocalizedHighlights,
  pickLocalizedNotes,
  pickLocalizedSummary,
  resolveAgentAvailabilityHint,
  resolveRuntimeLocale,
  resolveTimelineEmptyHint,
  resolveUiLocale,
} from "./copy-bridge.js";
import type {
  UiCopy,
  UiCopyArrayKey,
  UiCopyPlainKey,
  UiCopyTemplateKey,
  UiCopyTemplateParams,
  UiLocalePreference,
  UiLocalesMap,
} from "./generated.js";

export {
  COMMAND_I18N_CATALOG,
  PERM_I18N_DESCRIPTIONS,
  SUPPORTED_UI_LOCALES,
  TOOL_I18N_CATALOG,
  UI_LOCALES,
  detectSystemLocale,
  formatCreditsBalance,
  formatQuotaResetLocalized,
  isPlaceholderModelName,
  localizeCommandOrSkillMeta,
  localizePermDescription,
  localizePlanType,
  localizeQuotaBucketLabel,
  localizeQuotaGroupName,
  localizeQuotaWindowLabel,
  localizeRuntimeStatusText,
  localizeToolMeta,
  normalizeToolLookupId,
  normalizeUiLocale,
  pickLocalizedHighlights,
  pickLocalizedNotes,
  pickLocalizedSummary,
  resolveAgentAvailabilityHint,
  resolveRuntimeLocale,
  resolveTimelineEmptyHint,
  resolveUiLocale,
};

export type {
  AgentAvailabilityHintInput,
  CommandCatalogKey,
  LocalizedCommandMeta,
  LocalizedToolMeta,
  LocalizedUpdatePayload,
  PermCatalogKey,
  ToolCatalogKey,
  UiCopy,
  UiCopyArrayKey,
  UiCopyKey,
  UiCopyPlainKey,
  UiCopyTemplateKey,
  UiCopyTemplateParams,
  UiLocaleCode,
  UiLocalePreference,
  UiLocalesMap,
} from "./generated.js";

export {
  COPY_SOURCE_SHA256,
  SUPPORTED_LOCALE_CODES,
  UI_COPY_LEAF_COUNT,
  UI_COPY_PLAIN_KEY_COUNT,
  UI_COPY_TEMPLATE_KEY_COUNT,
} from "./generated.js";

export function getTypedUiCopy(
  pref: UiLocalePreference | string = "auto",
  systemLocale = ""
): UiCopy {
  return getUiCopy(pref, systemLocale);
}

export function getAllUiLocales(): UiLocalesMap {
  return UI_LOCALES;
}

function resolveCopyObject(localeOrCopy: UiLocalePreference | UiCopy | string): UiCopy {
  if (typeof localeOrCopy === "string") {
    return getUiCopy(localeOrCopy);
  }
  return localeOrCopy;
}

function lookupCopyNode(copy: UiCopy, dotPath: string): unknown {
  const parts = dotPath.split(".");
  let current: unknown = copy;
  for (const part of parts) {
    if (!current || typeof current !== "object") {
      throw new Error(`Missing i18n key '${dotPath}' for locale '${copy.langCode}'`);
    }
    const record = current as Record<string, unknown>;
    if (!Object.prototype.hasOwnProperty.call(record, part)) {
      throw new Error(`Missing i18n key '${dotPath}' for locale '${copy.langCode}'`);
    }
    current = record[part];
  }
  return current;
}

function interpolateTemplate(
  template: string,
  params: Readonly<Record<string, string | number>>
): string {
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, name: string) => {
    if (Object.prototype.hasOwnProperty.call(params, name)) {
      const val = params[name];
      if (val !== undefined && val !== null) return String(val);
    }
    return match;
  });
}

/**
 * Strongly typed 9-locale translator:
 * - Plain keys reject unknown names and forbid unexpected params at compile time.
 * - Template keys enforce exact placeholder names at compile time.
 * - Runtime never falls back silently to English for missing keys.
 */
export function t(
  localeOrCopy: UiLocalePreference | UiCopy,
  key: UiCopyPlainKey
): string;
export function t<K extends UiCopyTemplateKey>(
  localeOrCopy: UiLocalePreference | UiCopy,
  key: K,
  params: UiCopyTemplateParams[K]
): string;
export function t(
  localeOrCopy: UiLocalePreference | UiCopy,
  key: string,
  params?: Readonly<Record<string, string | number>>
): string {
  const copy = resolveCopyObject(localeOrCopy);
  const raw = lookupCopyNode(copy, key);
  if (typeof raw !== "string") {
    throw new Error(`i18n key '${key}' in locale '${copy.langCode}' is not a string`);
  }
  return params ? interpolateTemplate(raw, params) : raw;
}

export function tArray(
  localeOrCopy: UiLocalePreference | UiCopy,
  key: UiCopyArrayKey
): readonly string[] {
  const copy = resolveCopyObject(localeOrCopy);
  const raw = lookupCopyNode(copy, key);
  if (!Array.isArray(raw)) {
    throw new Error(`i18n array key '${key}' in locale '${copy.langCode}' is not an array`);
  }
  return raw as readonly string[];
}

export type I18nViolationKind =
  | "binary-locale-ternary"
  | "english-fallback-literal"
  | "bare-cjk-ui-literal"
  | "bare-english-jsx-text"
  | "bare-english-ui-prop";

export interface I18nViolation {
  readonly file: string;
  readonly line: number;
  readonly kind: I18nViolationKind;
  readonly excerpt: string;
}

const BINARY_LOCALE_TERNARY_RE =
  /\b(?:isZh|isChinese|isZhCn)\s*\?|\b(?:lang|locale|langCode|resolvedLang)\s*(?:===|!==|==|!=)\s*["']zh(?:-CN|-Hans|-TW|-Hant)?["']\s*\?|\b(?:lang|locale|langCode|resolvedLang)\.startsWith\(\s*["']zh["']\s*\)\s*\?/;

const ENGLISH_FALLBACK_LITERAL_RE =
  /(?:\bcopy|\bc|\bwb|\brc|\bUI_COPY)(?:\?\.)?(?:\.[a-zA-Z0-9_]+){1,4}\s*(?:\|\||\?\?)\s*["'][A-Za-z][^"']{2,}["']/;
const JSX_BRACE_FALLBACK_RE =
  /\{[^}\r\n]*(?:\|\||\?\?)\s*(["'])([A-Za-z][^"'\r\n]{2,})\1\s*\}/g;

const CJK_CHAR_RE = /[\u3400-\u4dbf\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/;
const STRING_LITERAL_RE = /(["'`])((?:\\.|(?!\1)[^\\\r\n])*)\1/g;
const JSX_TEXT_NODE_RE = />\s*([^<>{}\r\n]+?)\s*</g;
const UI_PROP_LITERAL_RE =
  /\b(?:placeholder|title|accessibilityLabel|aria-label|label|headerTitle|confirmText|cancelText|emptyText)\s*=\s*(["'])([^"'\r\n]+)\1/g;

const ALLOWED_BRAND_AND_TECH_TOKENS: ReadonlySet<string> = new Set([
  "localmcp",
  "zenith",
  "eclipse",
  "codex",
  "claude",
  "antigravity",
  "dsh",
  "opencode",
  "mimo",
  "gemini",
  "kimi",
  "cursor",
  "windsurf",
  "git",
  "mcp",
  "api",
  "ssh",
  "frp",
  "ws",
  "sse",
  "url",
  "json",
  "ok",
  "android",
  "ios",
  "windows",
  "macos",
  "linux",
  "cloudflare",
  "tailscale",
  "orca",
]);

function isAllowedBrandOrNonProseEnglish(raw: string): boolean {
  const clean = raw.trim();
  if (!clean) return true;
  if (!/[A-Za-z]{2,}/.test(clean)) return true;
  if (/^https?:\/\//i.test(clean) || /^[a-z0-9._-]+@[a-z0-9.-]+$/i.test(clean)) return true;
  const words = clean.split(/[\s/·|:,\-–—()[\]]+/).filter(Boolean);
  if (words.length === 0) return true;
  return words.every((w) => {
    const low = w.toLowerCase();
    return ALLOWED_BRAND_AND_TECH_TOKENS.has(low) || !/[a-z]{2,}/i.test(w);
  });
}

function stripLineComment(line: string): string {
  const trimmed = line.trim();
  if (trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*")) {
    return "";
  }
  let inQuote = "";
  let escaped = false;
  for (let i = 0; i < line.length - 1; i += 1) {
    const ch = line[i] ?? "";
    const next = line[i + 1] ?? "";
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      continue;
    }
    if (inQuote) {
      if (ch === inQuote) inQuote = "";
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      inQuote = ch;
      continue;
    }
    if (ch === "/" && next === "/") {
      return line.slice(0, i);
    }
  }
  return line;
}

/**
 * Reusable static guard for Phase 1 tests and Phase 3 CI enforcement.
 * Flags binary `isZh ?` shortcuts, `copy.foo || "English"` fallbacks, and bare CJK literals in UI source.
 */
export function scanUiSourceForI18nViolations(
  sourceText: string,
  file = "<memory>"
): readonly I18nViolation[] {
  const violations: I18nViolation[] = [];
  const lines = String(sourceText || "").split(/\r?\n/);

  for (let idx = 0; idx < lines.length; idx += 1) {
    const rawLine = lines[idx] ?? "";
    if (rawLine.includes("i18n-ignore-line")) continue;
    const line = stripLineComment(rawLine);
    if (!line.trim()) continue;
    const lineNo = idx + 1;

    if (BINARY_LOCALE_TERNARY_RE.test(line)) {
      violations.push({
        file,
        line: lineNo,
        kind: "binary-locale-ternary",
        excerpt: rawLine.trim().slice(0, 140),
      });
    }
    if (ENGLISH_FALLBACK_LITERAL_RE.test(line)) {
      violations.push({
        file,
        line: lineNo,
        kind: "english-fallback-literal",
        excerpt: rawLine.trim().slice(0, 140),
      });
    } else {
      for (const match of line.matchAll(JSX_BRACE_FALLBACK_RE)) {
        const text = (match[2] ?? "").trim();
        if (!text || CJK_CHAR_RE.test(text)) continue;
        if (!isAllowedBrandOrNonProseEnglish(text)) {
          violations.push({
            file,
            line: lineNo,
            kind: "english-fallback-literal",
            excerpt: rawLine.trim().slice(0, 140),
          });
          break;
        }
      }
    }
    for (const match of line.matchAll(STRING_LITERAL_RE)) {
      const content = match[2] ?? "";
      if (CJK_CHAR_RE.test(content)) {
        violations.push({
          file,
          line: lineNo,
          kind: "bare-cjk-ui-literal",
          excerpt: rawLine.trim().slice(0, 140),
        });
        break;
      }
    }
    for (const match of line.matchAll(JSX_TEXT_NODE_RE)) {
      const text = (match[1] ?? "").trim();
      if (!text || CJK_CHAR_RE.test(text)) continue;
      // Avoid flagging TypeScript arrow return generics like `=> Promise<void>`
      if (match.index !== undefined && match.index > 0 && line[match.index - 1] === "=") continue;
      // Avoid flagging JS comparisons like `a > b && c < d`
      if (/[=&|;()]/.test(text)) continue;
      // Avoid flagging JS string-concat HTML expressions like `<div>' + expr + '</div>`
      if (/^["']\s*\+.*\+\s*["']$/.test(text)) continue;
      if (!isAllowedBrandOrNonProseEnglish(text)) {
        violations.push({
          file,
          line: lineNo,
          kind: "bare-english-jsx-text",
          excerpt: rawLine.trim().slice(0, 140),
        });
        break;
      }
    }
    for (const match of line.matchAll(UI_PROP_LITERAL_RE)) {
      const text = (match[2] ?? "").trim();
      if (!text || CJK_CHAR_RE.test(text)) continue;
      if (!isAllowedBrandOrNonProseEnglish(text)) {
        violations.push({
          file,
          line: lineNo,
          kind: "bare-english-ui-prop",
          excerpt: rawLine.trim().slice(0, 140),
        });
        break;
      }
    }
  }

  return violations;
}
