import type { MobileTabId, ResolvedThemeMode } from "../types/domain.js";

export interface ThemePaletteTokens {
  readonly code: "ZENITH" | "ECLIPSE";
  readonly mode: ResolvedThemeMode;
  readonly bgApp: string;
  readonly bgRail: string;
  readonly bgStage: string;
  readonly bgPanel: string;
  readonly bgOverlay: string;
  readonly bgSecondary: string;
  readonly textPrimary: string;
  readonly textSecondary: string;
  readonly border: string;
  readonly accent: string;
  readonly accentText: string;
  readonly accentBorder: string;
  readonly accentForeground: string;
  readonly accentSoftBg: string;
  readonly statusRunning: string;
  readonly statusWaiting: string;
  readonly statusError: string;
}

export const ZENITH_LIGHT_TOKENS: ThemePaletteTokens = Object.freeze({
  code: "ZENITH",
  mode: "light",
  bgApp: "#f5f4f1",
  bgRail: "#ffffff",
  bgStage: "#f5f4f1",
  bgPanel: "#ffffff",
  bgOverlay: "#ffffff",
  bgSecondary: "#eeece6",
  textPrimary: "#161513",
  textSecondary: "#666159",
  border: "rgba(22, 21, 19, 0.13)",
  accent: "#e0ac42",
  accentText: "#8a5a00",
  accentBorder: "#b0780c",
  accentForeground: "#16130d",
  accentSoftBg: "rgba(224, 172, 66, 0.14)",
  statusRunning: "#3fb984",
  statusWaiting: "#e59934",
  statusError: "#e55353",
});

export const ECLIPSE_DARK_TOKENS: ThemePaletteTokens = Object.freeze({
  code: "ECLIPSE",
  mode: "dark",
  bgApp: "#111110",
  bgRail: "#151412",
  bgStage: "#121110",
  bgPanel: "#191815",
  bgOverlay: "#1d1b18",
  bgSecondary: "#22201c",
  textPrimary: "#f2efe9",
  textSecondary: "#9e988e",
  border: "rgba(242, 239, 233, 0.10)",
  accent: "#dfb053",
  accentText: "#dfb053",
  accentBorder: "#dfb053",
  accentForeground: "#16130d",
  accentSoftBg: "rgba(223, 176, 83, 0.14)",
  statusRunning: "#3fb984",
  statusWaiting: "#e59934",
  statusError: "#e55353",
});

export const THEME_TOKENS_BY_MODE: Readonly<Record<ResolvedThemeMode, ThemePaletteTokens>> = Object.freeze({
  light: ZENITH_LIGHT_TOKENS,
  dark: ECLIPSE_DARK_TOKENS,
});

export const FONT_FAMILIES = Object.freeze({
  display: "Chakra Petch",
  sansWeb: '"Noto Sans", "Noto Sans SC", "Segoe UI Variable", "Segoe UI", "PingFang SC", "Microsoft YaHei UI", system-ui, sans-serif',
  monoWeb: '"Cascadia Mono", "Cascadia Code", "SFMono-Regular", ui-monospace, "JetBrains Mono", "Menlo", "Monaco", "Consolas", monospace',
});

export const DESIGN_METRICS = Object.freeze({
  minFontSizePx: 13,
  maxCornerRadiusPx: 3,
  gridUnitPx: 64,
  controlHeightPx: 32,
  iconSizeXs: 13,
  iconSizeSm: 14,
  iconSizeMd: 15,
  iconSizeHero: 24,
  iconStroke: 1.75,
  iconStrokeCheck: 2,
  alignedRightDefaultPx: 416,
  phoneBreakpointPx: 639,
  tabletBreakpointPx: 959,
  narrowDesktopBreakpointPx: 1279,
  wideDesktopBreakpointPx: 1919,
  referencePhoneWidthPx: 390,
  referencePhoneHeightPx: 844,
});

export const MOBILE_TAB_ORDER: readonly MobileTabId[] = Object.freeze([
  "messages",
  "contacts",
  "connect",
  "me",
]);

export function getThemeTokens(mode: ResolvedThemeMode): ThemePaletteTokens {
  return mode === "light" ? ZENITH_LIGHT_TOKENS : ECLIPSE_DARK_TOKENS;
}
