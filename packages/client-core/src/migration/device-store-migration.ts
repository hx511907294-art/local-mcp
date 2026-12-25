import type {
  DeviceRecord,
  MigratedPreferences,
  NotificationMode,
  SessionViewMode,
  ThemePreference,
} from "../types/domain.js";
import type { UiLocalePreference } from "../i18n/generated.js";
import { normalizeUiLocale } from "../i18n/copy-bridge.js";

export const ALLOWED_EXTERNAL_AUTH_HOSTS: readonly string[] = Object.freeze([
  "tailscale.com",
  "login.tailscale.com",
  "dash.cloudflare.com",
]);

export const FLUTTER_PREF_KEYS = Object.freeze({
  devices: "lmcp_flutter_devices_v1",
  activeDeviceId: "lmcp_flutter_active_device_v1",
  theme: "lmcp_flutter_theme_v1",
  locale: "lmcp_flutter_locale_v1",
  sessionView: "lmcp_flutter_session_view_v1",
  notifMode: "lmcp_flutter_notif_mode_v1",
});

export interface ParsedPairInput {
  readonly origin: string | null;
  readonly secretOrToken: string;
  readonly deviceId: string;
  readonly engine: string;
  readonly sessionId: string;
}

export interface DualReadMigrationInput {
  readonly nativeSecureDevicesJson?: string | null;
  readonly nativeActiveDeviceJson?: string | null;
  readonly flutterPrefs?: Readonly<Record<string, unknown>> | null;
}

export interface DualReadMigrationResult {
  readonly devices: readonly DeviceRecord[];
  readonly activeDeviceId: string;
  readonly activeDevice: DeviceRecord | null;
  readonly preferences: MigratedPreferences;
  readonly sources: {
    readonly nativeCount: number;
    readonly flutterCount: number;
    readonly mergedCount: number;
  };
}

function stripBrackets(rawHost: string): string {
  return rawHost.trim().toLowerCase().replace(/^\[|\]$/g, "");
}

export function isLoopbackHost(rawHost: string): boolean {
  const host = stripBrackets(rawHost);
  if (!host) return false;
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (host === "::1" || host === "0:0:0:0:0:0:0:1") return true;
  if (host === "10.0.2.2") return true;
  return /^127(?:\.\d{1,3}){3}$/.test(host);
}

export function isPrivateLanHost(rawHost: string): boolean {
  const host = stripBrackets(rawHost);
  if (!host || isLoopbackHost(host)) return false;
  if (host.endsWith(".local") || host.endsWith(".lan")) return true;
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const a = Number(m[1]);
  const b = Number(m[2]);
  const c = Number(m[3]);
  const d = Number(m[4]);
  if (
    !Number.isInteger(a) || a < 0 || a > 255 ||
    !Number.isInteger(b) || b < 0 || b > 255 ||
    !Number.isInteger(c) || c < 0 || c > 255 ||
    !Number.isInteger(d) || d < 0 || d > 255
  ) {
    return false;
  }
  if (a === 10) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 169 && b === 254) return true;
  return false;
}

export function normalizeEndpointOrigin(raw: string): string | null {
  let trimmed = String(raw || "").trim();
  if (!trimmed) return null;
  if (!/^https?:\/\//i.test(trimmed)) {
    const authority = trimmed.split("/")[0] ?? "";
    const hostCandidate = authority.startsWith("[")
      ? authority.slice(0, authority.indexOf("]") + 1)
      : (authority.split(":")[0] ?? "");
    const scheme = isLoopbackHost(hostCandidate) || isPrivateLanHost(hostCandidate) ? "http" : "https";
    trimmed = `${scheme}://${trimmed}`;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  const scheme = parsed.protocol.replace(/:$/, "").toLowerCase();
  if (scheme !== "https" && scheme !== "http") return null;
  if (!parsed.hostname) return null;
  if (scheme === "http" && !isLoopbackHost(parsed.hostname) && !isPrivateLanHost(parsed.hostname)) {
    return null;
  }
  const defaultPort = scheme === "https" ? "443" : "80";
  const portPart = parsed.port && parsed.port !== defaultPort ? `:${parsed.port}` : "";
  return `${scheme}://${parsed.hostname.toLowerCase()}${portPart}`;
}

export function isSameEndpointOrigin(rawUrl: string, trustedOrigin: string): boolean {
  try {
    const url = new URL(String(rawUrl || "").trim());
    const trusted = new URL(String(trustedOrigin || "").trim());
    const s1 = url.protocol.toLowerCase();
    const s2 = trusted.protocol.toLowerCase();
    if ((s1 !== "http:" && s1 !== "https:") || (s2 !== "http:" && s2 !== "https:")) return false;
    return s1 === s2 && url.hostname.toLowerCase() === trusted.hostname.toLowerCase() && url.port === trusted.port;
  } catch {
    return false;
  }
}

export function resolveSafeHttpUrl(rawUrl: string, baseOrigin: string): string | null {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed || trimmed.startsWith("//")) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      const scheme = parsed.protocol.toLowerCase();
      if ((scheme !== "http:" && scheme !== "https:") || !parsed.hostname) return null;
      return parsed.toString();
    } catch {
      return null;
    }
  }
  try {
    const base = new URL(String(baseOrigin || "").trim());
    const baseScheme = base.protocol.toLowerCase();
    if ((baseScheme !== "http:" && baseScheme !== "https:") || !base.hostname) return null;
    const resolved = new URL(trimmed, base);
    const resScheme = resolved.protocol.toLowerCase();
    if ((resScheme !== "http:" && resScheme !== "https:") || !resolved.hostname) return null;
    return resolved.toString();
  } catch {
    return null;
  }
}

export function isAllowedWorkspaceWebViewUrl(rawUrl: string, trustedOrigin: string): boolean {
  if (isSameEndpointOrigin(rawUrl, trustedOrigin)) return true;
  try {
    const parsed = new URL(String(rawUrl || "").trim());
    if (parsed.protocol.toLowerCase() !== "https:") return false;
    const host = parsed.hostname.toLowerCase();
    return ALLOWED_EXTERNAL_AUTH_HOSTS.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
  } catch {
    return false;
  }
}

export function parsePairInput(rawInput: string, manualKey = ""): ParsedPairInput {
  const clean = String(rawInput || "").trim();
  let origin: string | null = null;
  let key = String(manualKey || "").trim();
  let deviceId = "";
  let engine = "";
  let sessionId = "";

  if (!clean) {
    return { origin: null, secretOrToken: key, deviceId, engine, sessionId };
  }

  let uri: URL | null = null;
  try {
    uri = new URL(clean);
  } catch {
    uri = null;
  }

  if (uri && uri.protocol.toLowerCase() === "localmcp:") {
    const q = uri.searchParams;
    origin = normalizeEndpointOrigin(q.get("origin") ?? q.get("url") ?? q.get("endpoint") ?? "");
    if (!key) {
      key = (q.get("key") ?? q.get("k") ?? q.get("secret-key") ?? q.get("token") ?? "").trim();
    }
    deviceId = (q.get("deviceId") ?? q.get("device") ?? "").trim();
    sessionId = (q.get("sessionId") ?? q.get("session") ?? "").trim();
    engine = (q.get("engine") ?? "").trim();
    return { origin, secretOrToken: key, deviceId, engine, sessionId };
  }

  if (uri && (uri.protocol === "http:" || uri.protocol === "https:") && uri.hostname) {
    origin = normalizeEndpointOrigin(clean);
    if (!key) {
      key = (
        uri.searchParams.get("secret-key") ??
        uri.searchParams.get("key") ??
        uri.searchParams.get("k") ??
        ""
      ).trim();
    }
    if (!key && uri.hash) {
      const frag = uri.hash.replace(/^#/, "");
      const fragParams = new URLSearchParams(frag);
      key = (fragParams.get("k") ?? fragParams.get("key") ?? fragParams.get("secret-key") ?? "").trim();
    }
    deviceId = (uri.searchParams.get("deviceId") ?? "").trim();
    sessionId = (uri.searchParams.get("sessionId") ?? "").trim();
    engine = (uri.searchParams.get("engine") ?? "").trim();
    return { origin, secretOrToken: key, deviceId, engine, sessionId };
  }

  return {
    origin: normalizeEndpointOrigin(clean),
    secretOrToken: key,
    deviceId,
    engine,
    sessionId,
  };
}

function readPrefString(prefs: Readonly<Record<string, unknown>> | null | undefined, bareKey: string): string {
  if (!prefs) return "";
  const flutterPrefixed = prefs[`flutter.${bareKey}`];
  const raw = flutterPrefixed !== undefined && flutterPrefixed !== null ? flutterPrefixed : prefs[bareKey];
  return typeof raw === "string" ? raw : raw !== undefined && raw !== null ? String(raw) : "";
}

function normalizeDeviceRecord(raw: unknown): DeviceRecord | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const rawOrigin = typeof obj.origin === "string" ? obj.origin : "";
  const origin = normalizeEndpointOrigin(rawOrigin);
  if (!origin) return null;
  const deviceId = String(obj.deviceId ?? obj.id ?? "").trim();
  const id = String(obj.id ?? obj.deviceId ?? origin).trim();
  const effectiveDeviceId = deviceId || id;
  if (!effectiveDeviceId) return null;
  const rawPublic = typeof obj.publicUrl === "string" ? obj.publicUrl.trim() : "";
  const publicUrl = rawPublic ? normalizeEndpointOrigin(rawPublic) ?? "" : "";
  const rawLastWorking = typeof obj.lastWorkingOrigin === "string" ? obj.lastWorkingOrigin.trim() : "";
  const lastWorkingOrigin = rawLastWorking ? normalizeEndpointOrigin(rawLastWorking) ?? "" : "";
  const lanSet = new Set<string>();
  const rawLan = Array.isArray(obj.lanCandidates) ? obj.lanCandidates : [];
  for (const item of rawLan) {
    if (typeof item !== "string") continue;
    const norm = normalizeEndpointOrigin(item);
    if (norm) lanSet.add(norm);
  }
  const alias = String(obj.alias ?? obj.name ?? effectiveDeviceId).trim() || effectiveDeviceId;
  const lastActiveAtNum = Number(obj.lastActiveAt ?? 0);
  const lastActiveAt = Number.isFinite(lastActiveAtNum) && lastActiveAtNum > 0 ? lastActiveAtNum : 0;
  return {
    deviceId: effectiveDeviceId,
    id,
    alias,
    origin,
    publicUrl,
    lanCandidates: [...lanSet],
    token: String(obj.token ?? "").trim(),
    peerToken: String(obj.peerToken ?? "").trim(),
    lastActiveAt,
    ...(lastWorkingOrigin ? { lastWorkingOrigin } : {}),
    ...(typeof obj.publicEndpointsJson === "string" && obj.publicEndpointsJson.trim()
      ? { publicEndpointsJson: obj.publicEndpointsJson.trim() }
      : {}),
    ...(typeof obj.pathStatsJson === "string" && obj.pathStatsJson.trim()
      ? { pathStatsJson: obj.pathStatsJson.trim() }
      : {}),
    ...(typeof obj.punchHintsJson === "string" && obj.punchHintsJson.trim()
      ? { punchHintsJson: obj.punchHintsJson.trim() }
      : {}),
  };
}

export function parseDevicesJsonArray(rawJson: string | null | undefined): readonly DeviceRecord[] {
  const clean = String(rawJson || "").trim();
  if (!clean) return [];
  try {
    const parsed: unknown = JSON.parse(clean);
    if (!Array.isArray(parsed)) return [];
    const out: DeviceRecord[] = [];
    for (const item of parsed) {
      const rec = normalizeDeviceRecord(item);
      if (rec) out.push(rec);
    }
    return out;
  } catch {
    return [];
  }
}

function mergeTwoDeviceRecords(base: DeviceRecord, incoming: DeviceRecord): DeviceRecord {
  const lanSet = new Set<string>([
    ...(base.lanCandidates ?? []),
    ...(incoming.lanCandidates ?? []),
  ]);
  const baseTs = base.lastActiveAt ?? 0;
  const incomingTs = incoming.lastActiveAt ?? 0;
  const newer = incomingTs > baseTs ? incoming : base;
  const older = incomingTs > baseTs ? base : incoming;
  const preferNonEmpty = (a: string | undefined, b: string | undefined): string => {
    const ca = String(a ?? "").trim();
    return ca || String(b ?? "").trim();
  };
  return {
    deviceId: preferNonEmpty(newer.deviceId, older.deviceId),
    id: preferNonEmpty(newer.id, older.id),
    alias:
      newer.alias && newer.alias !== newer.deviceId
        ? newer.alias
        : older.alias && older.alias !== older.deviceId
          ? older.alias
          : newer.alias,
    origin: preferNonEmpty(newer.origin, older.origin),
    publicUrl: preferNonEmpty(newer.publicUrl, older.publicUrl),
    lanCandidates: [...lanSet],
    token: preferNonEmpty(newer.token, older.token),
    peerToken: preferNonEmpty(newer.peerToken, older.peerToken),
    lastActiveAt: Math.max(baseTs, incomingTs),
    ...(preferNonEmpty(newer.lastWorkingOrigin, older.lastWorkingOrigin)
      ? { lastWorkingOrigin: preferNonEmpty(newer.lastWorkingOrigin, older.lastWorkingOrigin) }
      : {}),
    ...(preferNonEmpty(newer.publicEndpointsJson, older.publicEndpointsJson)
      ? { publicEndpointsJson: preferNonEmpty(newer.publicEndpointsJson, older.publicEndpointsJson) }
      : {}),
    ...(preferNonEmpty(newer.pathStatsJson, older.pathStatsJson)
      ? { pathStatsJson: preferNonEmpty(newer.pathStatsJson, older.pathStatsJson) }
      : {}),
    ...(preferNonEmpty(newer.punchHintsJson, older.punchHintsJson)
      ? { punchHintsJson: preferNonEmpty(newer.punchHintsJson, older.punchHintsJson) }
      : {}),
  };
}

function sameDeviceIdentity(a: DeviceRecord, b: DeviceRecord): boolean {
  if (a.deviceId && b.deviceId && a.deviceId === b.deviceId) return true;
  if (a.id && b.id && a.id === b.id) return true;
  return a.origin === b.origin;
}

function normalizeThemePref(raw: string): ThemePreference {
  const clean = raw.trim().toLowerCase();
  if (clean === "light" || clean === "dark") return clean;
  return "auto";
}

function normalizeLocalePref(raw: string): UiLocalePreference {
  const clean = raw.trim();
  if (!clean || clean.toLowerCase() === "auto") return "auto";
  const norm = normalizeUiLocale(clean, "");
  return norm || "auto";
}

function normalizeSessionViewPref(raw: string): SessionViewMode {
  return raw.trim().toLowerCase() === "recent" ? "recent" : "projects";
}

function normalizeNotifPref(raw: string): NotificationMode {
  const clean = raw.trim().toLowerCase();
  if (clean === "all") return "all";
  if (clean === "off") return "off";
  if (clean === "action_only" || clean === "questions") return "action_only";
  return "action_only";
}

/**
 * Losslessly merges legacy Android SecureDeviceStore (localmcp_devices_v1.enc JSON)
 * with FlutterSharedPreferences entries during OTA preview upgrades.
 */
export function mergeDualReadDeviceStores(input: DualReadMigrationInput): DualReadMigrationResult {
  const nativeList = parseDevicesJsonArray(input.nativeSecureDevicesJson);
  const flutterList = parseDevicesJsonArray(readPrefString(input.flutterPrefs, FLUTTER_PREF_KEYS.devices));
  const merged: DeviceRecord[] = [];

  for (const rec of [...flutterList, ...nativeList]) {
    const idx = merged.findIndex((existing) => sameDeviceIdentity(existing, rec));
    if (idx < 0) {
      merged.push(rec);
    } else {
      const existing = merged[idx]!;
      merged[idx] = mergeTwoDeviceRecords(existing, rec);
    }
  }

  merged.sort((a, b) => (b.lastActiveAt ?? 0) - (a.lastActiveAt ?? 0));

  let activeDeviceId = readPrefString(input.flutterPrefs, FLUTTER_PREF_KEYS.activeDeviceId).trim();
  if (!activeDeviceId && input.nativeActiveDeviceJson) {
    try {
      const parsedActive = normalizeDeviceRecord(JSON.parse(input.nativeActiveDeviceJson));
      if (parsedActive) activeDeviceId = parsedActive.deviceId;
    } catch {
      // Ignore malformed native active JSON and fall back to newest merged device.
    }
  }

  const activeDevice =
    (activeDeviceId
      ? merged.find((d) => d.deviceId === activeDeviceId || d.id === activeDeviceId)
      : undefined) ??
    merged[0] ??
    null;

  const preferences: MigratedPreferences = {
    theme: normalizeThemePref(readPrefString(input.flutterPrefs, FLUTTER_PREF_KEYS.theme)),
    locale: normalizeLocalePref(readPrefString(input.flutterPrefs, FLUTTER_PREF_KEYS.locale)),
    sessionView: normalizeSessionViewPref(readPrefString(input.flutterPrefs, FLUTTER_PREF_KEYS.sessionView)),
    notificationMode: normalizeNotifPref(readPrefString(input.flutterPrefs, FLUTTER_PREF_KEYS.notifMode)),
  };

  return {
    devices: merged,
    activeDeviceId: activeDevice?.deviceId ?? "",
    activeDevice,
    preferences,
    sources: {
      nativeCount: nativeList.length,
      flutterCount: flutterList.length,
      mergedCount: merged.length,
    },
  };
}
