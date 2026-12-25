import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useColorScheme } from "react-native";
import {
  LmcpApiClient,
  LmcpLiveTransport,
  applySessionDeltaPure,
  createFrameCoalescer,
  getThemeTokens,
  getTypedUiCopy,
  mergeDualReadDeviceStores,
  normalizeEndpointOrigin,
  parsePairInput,
  reconcileOptimisticTimeline,
  type BotFolder,
  type BotRecord,
  type ClientCapabilities,
  type DeviceRecord,
  type EngineCatalogEntry,
  type EventSourceLike,
  type LocalSkillEntry,
  type MobileTabId,
  type NotificationMode,
  type OptimisticTurn,
  type PendingAskQuestion,
  type PermModeState,
  type QuotaTelemetry,
  type ResolvedThemeMode,
  type RoomSummary,
  type SessionAttachment,
  type SessionDeltaPayload,
  type SessionDetail,
  type SessionStats,
  type SessionSummary,
  type SessionViewMode,
  type SharedBotContact,
  type ThemePaletteTokens,
  type ThemePreference,
  type TimelineTurn,
  type UiCopy,
  type UiLocalePreference,
} from "@localmcp/client-core";
import {
  LmcpBridge,
  buildWorkspaceCopyDict,
  lmcpEventEmitter,
  type DisplayInfo,
  type SharedFileItem,
} from "../native/bridge";
import type { BotShareDeliveryRecord } from "../utils/botShare";

export const BOT_EXTERNAL_PREFIX = "__bot_external__:";
export const ROOM_SESSION_PREFIX = "__room__:";
export const SHARED_BOT_PREFIX = "__shared_bot__:";

export interface WorkspaceDrawerState {
  readonly open: boolean;
  readonly tab: "files" | "git" | "shell" | "subagents";
  readonly openFilePath?: string;
}

export interface PendingShareIntake {
  readonly text: string;
  readonly files: readonly SharedFileItem[];
}

export interface AppUpdateSnapshot {
  readonly status?: string;
  readonly latestVersion?: string;
  readonly progress?: number;
  readonly error?: string;
  readonly channel?: string;
  readonly [key: string]: unknown;
}

interface QuotaBucketRaw {
  readonly remainingFraction?: number | null;
  readonly remaining_fraction?: number | null;
  readonly remainingPercent?: number | null;
  readonly remainingPct?: number | null;
  readonly usedPercent?: number | null;
  readonly usedPct?: number | null;
}

interface QuotaEngineRaw {
  readonly engine?: string;
  readonly quotaPct?: number | null;
  readonly usedPct?: number | null;
  readonly remainingPct?: number | null;
  readonly statusText?: string;
  readonly quotaStatus?: string;
  readonly status?: string;
  readonly groups?: readonly { readonly buckets?: readonly QuotaBucketRaw[] }[];
  readonly buckets?: readonly QuotaBucketRaw[];
  readonly tiers?: readonly QuotaBucketRaw[];
  readonly providers?: readonly { readonly buckets?: readonly QuotaBucketRaw[]; readonly quotaText?: string; readonly name?: string; readonly id?: string }[];
  readonly windows?: readonly QuotaBucketRaw[];
}

interface QuotaApiPayload {
  readonly ok?: boolean;
  readonly engines?: readonly QuotaEngineRaw[];
}

export interface AppStoreValue {
  readonly ready: boolean;
  readonly copy: UiCopy;
  readonly themePref: ThemePreference;
  readonly resolvedTheme: ResolvedThemeMode;
  readonly tokens: ThemePaletteTokens;
  readonly localePref: UiLocalePreference;
  readonly sessionView: SessionViewMode;
  readonly notifMode: NotificationMode;
  readonly displayInfo: DisplayInfo;
  readonly devices: readonly DeviceRecord[];
  readonly activeDevice: DeviceRecord | null;
  readonly activeTab: MobileTabId;
  readonly loadingBoot: boolean;
  readonly authError: string;
  readonly connectionState: "idle" | "connecting" | "online" | "error";
  readonly liveMode: "ws" | "sse" | "closed";
  readonly lastRttMs: number | null;
  readonly sessions: readonly SessionSummary[];
  readonly bots: readonly BotRecord[];
  readonly botFolders: readonly BotFolder[];
  readonly sharedBotContacts: readonly SharedBotContact[];
  readonly rooms: readonly RoomSummary[];
  readonly pendingQuestions: readonly PendingAskQuestion[];
  readonly stats: SessionStats | null;
  readonly engines: readonly EngineCatalogEntry[];
  readonly skills: readonly LocalSkillEntry[];
  readonly capabilities: ClientCapabilities;
  readonly quotaTelemetry: QuotaTelemetry | null;
  readonly appUpdateState: AppUpdateSnapshot;
  readonly pinnedBotsCollapsed: boolean;
  readonly collapsedFolderIds: ReadonlySet<string>;
  readonly expandedProjects: ReadonlyMap<string, boolean>;
  readonly selectedSessionId: string;
  readonly activeDetail: SessionDetail | null;
  readonly loadingDetail: boolean;
  readonly loadingOlder: boolean;
  readonly sending: boolean;
  readonly stopping: boolean;
  readonly workspace: WorkspaceDrawerState;
  readonly pendingCitePath: string;
  readonly pendingShareIntake: PendingShareIntake | null;
  readonly pendingDeepLinkPair: string;
  readonly pendingDeepLinkBotShare: string;
  readonly botShareDeliveries: ReadonlyMap<string, ReadonlyMap<string, BotShareDeliveryRecord>>;
  readonly toastText: string;
  readonly setActiveTab: (tab: MobileTabId) => void;
  readonly setThemePref: (pref: ThemePreference) => void;
  readonly setLocalePref: (pref: UiLocalePreference) => void;
  readonly setSessionView: (view: SessionViewMode) => void;
  readonly setNotifMode: (mode: NotificationMode) => void;
  readonly togglePinnedBots: () => void;
  readonly toggleBotFolder: (folderId: string) => void;
  readonly toggleProjectGroup: (projectKey: string) => void;
  readonly refreshAll: (force?: boolean) => Promise<void>;
  readonly searchSessionsServer: (query: string) => Promise<readonly SessionSummary[] | null>;
  readonly openSession: (sessionId: string) => Promise<void>;
  readonly loadOlderTurns: () => Promise<void>;
  readonly closeActiveSession: () => void;
  readonly openBotChat: (bot: BotRecord) => Promise<void>;
  readonly openRoomChat: (room: RoomSummary) => Promise<void>;
  readonly openSharedBotChat: (contact: SharedBotContact) => Promise<void>;
  readonly sendMessage: (
    text: string,
    opts?: {
      model?: string;
      effort?: string;
      targetEngine?: string;
      skills?: readonly string[];
      attachments?: readonly SessionAttachment[];
    }
  ) => Promise<boolean>;
  readonly stopActiveSession: () => Promise<void>;
  readonly getPermissionMode: (sessionId: string, engine: string) => Promise<PermModeState | null>;
  readonly setPermissionMode: (sessionId: string, engine: string, mode: string) => Promise<boolean>;
  readonly renameSession: (sessionId: string, title: string) => Promise<boolean>;
  readonly pinSession: (sessionId: string, scope: "" | "global" | "project") => Promise<boolean>;
  readonly archiveSession: (sessionId: string, archived: boolean) => Promise<boolean>;
  readonly answerQuestion: (questionId: string, answer: string) => Promise<boolean>;
  readonly dismissQuestion: (questionId: string) => Promise<boolean>;
  readonly previewSharedBot: (input: string, origin?: string) => Promise<Record<string, unknown> | null>;
  readonly addSharedBot: (input: string, origin?: string, note?: string) => Promise<{ ok: boolean; error?: string }>;
  readonly pairDevice: (rawInput: string, rawSecret?: string) => Promise<{ ok: boolean; error?: string }>;
  readonly switchDevice: (deviceId: string) => Promise<void>;
  readonly removeDevice: (deviceId: string) => Promise<void>;
  readonly reconnectNow: () => void;
  readonly clearAuthError: () => void;
  readonly probeConnection: () => Promise<number | null>;
  readonly openWorkspace: (tab?: WorkspaceDrawerState["tab"], openFilePath?: string) => void;
  readonly closeWorkspace: () => void;
  readonly consumePendingCitePath: () => string;
  readonly consumePendingShareIntake: () => PendingShareIntake | null;
  readonly consumePendingDeepLinkPair: () => string;
  readonly consumePendingDeepLinkBotShare: () => string;
  readonly ensureBotShareDelivery: (botId: string, deliveryId?: string) => Promise<void>;
  readonly getDraft: (sessionKey: string) => string;
  readonly setDraft: (sessionKey: string, value: string) => void;
  readonly showToast: (text: string) => void;
  readonly getActiveApiClient: () => LmcpApiClient | null;
  readonly getActiveCredentials: () => { origin: string; bearer: string; peer: string; deviceId: string };
}

const AppStoreContext = createContext<AppStoreValue | null>(null);

const DEFAULT_CAPS: ClientCapabilities = {
  writes: true,
  agents: true,
  publicShare: true,
  shell: true,
};

function makeClientMsgId(prefix = "rn"): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function resolveQuotaBucketFraction(bucket: QuotaBucketRaw | null | undefined): number | null {
  if (!bucket || typeof bucket !== "object") return null;
  const rawFrac = bucket.remainingFraction ?? bucket.remaining_fraction;
  if (rawFrac !== undefined && rawFrac !== null && Number.isFinite(Number(rawFrac))) {
    return Math.max(0, Math.min(1, Number(rawFrac)));
  }
  const rawRemPct = bucket.remainingPercent ?? bucket.remainingPct;
  if (rawRemPct !== undefined && rawRemPct !== null && Number.isFinite(Number(rawRemPct))) {
    return Math.max(0, Math.min(1, Number(rawRemPct) / 100));
  }
  const rawUsedPct = bucket.usedPercent ?? bucket.usedPct;
  if (rawUsedPct !== undefined && rawUsedPct !== null && Number.isFinite(Number(rawUsedPct))) {
    return Math.max(0, Math.min(1, 1 - Number(rawUsedPct) / 100));
  }
  return null;
}

function mergeModelsByEngineIntoEngines(
  engines: readonly EngineCatalogEntry[],
  modelsByEngine: Readonly<Record<string, unknown>> | null
): readonly EngineCatalogEntry[] {
  if (!modelsByEngine || typeof modelsByEngine !== "object") return engines;
  return engines.map((entry) => {
    const rawCat = modelsByEngine[entry.engine] as Record<string, unknown> | undefined;
    if (!rawCat || typeof rawCat !== "object") return entry;
    const catModels = Array.isArray(rawCat.models) ? rawCat.models : null;
    const catEfforts = Array.isArray(rawCat.efforts)
      ? rawCat.efforts.map((e) => String(e)).filter(Boolean)
      : entry.efforts;
    const defaultModel = typeof rawCat.defaultModel === "string" && rawCat.defaultModel
      ? rawCat.defaultModel
      : entry.defaultModel;
    const defaultEffort = typeof rawCat.defaultEffort === "string" && rawCat.defaultEffort
      ? rawCat.defaultEffort
      : entry.defaultEffort;
    const models = catModels
      ? catModels
          .filter((m): m is Record<string, unknown> => Boolean(m && typeof m === "object" && (m as Record<string, unknown>).id))
          .map((m) => ({
            id: String(m.id),
            ...(m.label ? { label: String(m.label) } : {}),
            ...(m.description ? { description: String(m.description) } : {}),
            ...(m.tag ? { tag: String(m.tag) } : {}),
            ...(Array.isArray(m.efforts) ? { efforts: m.efforts.map((ef) => String(ef)).filter(Boolean) } : {}),
          }))
      : entry.models;
    return {
      ...entry,
      ...(defaultModel ? { defaultModel } : {}),
      ...(defaultEffort ? { defaultEffort } : {}),
      ...(models ? { models } : {}),
      ...(catEfforts ? { efforts: catEfforts } : {}),
    };
  });
}

function computeQuotaTelemetry(
  detail: SessionDetail | null,
  quotaPayload: QuotaApiPayload | null
): QuotaTelemetry | null {
  const usage = detail?.usage;
  const ctxTokens = Number(usage?.contextTokens ?? 0) || 0;
  const ctxWindow = Number(usage?.contextWindow ?? 0) || 0;
  const ctxPct = ctxWindow > 0 ? Math.min(100, Math.max(0, Math.round((ctxTokens / ctxWindow) * 100))) : null;

  let quotaPct: number | null = null;
  let quotaStatusText = "";
  const targetEng = String(detail?.engine || "").trim().toLowerCase();
  const item = (quotaPayload?.engines ?? []).find(
    (e) => String(e?.engine || "").trim().toLowerCase() === targetEng
  ) ?? null;

  if (item) {
    if (Array.isArray(item.groups) && item.groups.length > 0) {
      for (const grp of item.groups) {
        for (const b of grp?.buckets ?? []) {
          const frac = resolveQuotaBucketFraction(b);
          if (frac === null) continue;
          const pct = Math.round(frac * 100);
          if (quotaPct === null || pct < quotaPct) quotaPct = pct;
        }
      }
    } else if (Array.isArray(item.buckets) && item.buckets.length > 0) {
      for (const b of item.buckets) {
        const frac = resolveQuotaBucketFraction(b);
        if (frac === null) continue;
        quotaPct = Math.round(frac * 100);
        break;
      }
    } else if (Array.isArray(item.tiers) && item.tiers.length > 0) {
      for (const t of item.tiers) {
        const frac = resolveQuotaBucketFraction(t);
        if (frac === null) continue;
        const pct = Math.round(frac * 100);
        if (quotaPct === null || pct < quotaPct) quotaPct = pct;
      }
    } else if (Array.isArray(item.providers) && item.providers.length > 0) {
      const surfaced = item.providers.find((p) => Array.isArray(p?.buckets) && p.buckets.length > 0);
      if (surfaced?.buckets) {
        for (const b of surfaced.buckets) {
          const frac = resolveQuotaBucketFraction(b);
          if (frac === null) continue;
          quotaPct = Math.round(frac * 100);
          break;
        }
      } else if (item.providers[0]?.quotaText) {
        quotaStatusText = String(item.providers[0].quotaText);
      }
    }
    if (quotaPct === null) {
      if (typeof item.remainingPct === "number" && Number.isFinite(item.remainingPct)) {
        quotaPct = Math.min(100, Math.max(0, Math.round(item.remainingPct)));
      } else if (typeof item.usedPct === "number" && Number.isFinite(item.usedPct)) {
        quotaPct = Math.min(100, Math.max(0, Math.round(100 - item.usedPct)));
      } else if (typeof item.quotaPct === "number" && Number.isFinite(item.quotaPct)) {
        quotaPct = Math.min(100, Math.max(0, Math.round(item.quotaPct)));
      } else if (Array.isArray(item.windows) && item.windows.length > 0) {
        const frac = resolveQuotaBucketFraction(item.windows[0]);
        if (frac !== null) quotaPct = Math.round(frac * 100);
      }
    }
    if (!quotaStatusText) quotaStatusText = String(item.statusText || "");
  }

  if (quotaPct === null) {
    const directUsagePct = Number((usage as { quotaPct?: unknown } | undefined)?.quotaPct);
    if (Number.isFinite(directUsagePct) && directUsagePct >= 0) {
      quotaPct = Math.min(100, Math.max(0, Math.round(directUsagePct)));
    }
  }
  if (ctxPct === null && quotaPct === null && !quotaStatusText) return null;
  return { ctxTokens, ctxWindow, ctxPct, quotaPct, quotaStatusText };
}

function createRnEventSource(url: string, bearerToken: string, peerToken = ""): EventSourceLike {
  let closed = false;
  let lastOffset = 0;
  let remainder = "";
  const xhr = new XMLHttpRequest();

  const adapter: EventSourceLike = {
    readyState: 0,
    onopen: null,
    onmessage: null,
    onerror: null,
    close() {
      if (closed) return;
      closed = true;
      (adapter as { readyState: number }).readyState = 2;
      try {
        xhr.abort();
      } catch {}
    },
  };

  xhr.onreadystatechange = () => {
    if (closed) return;
    if (xhr.readyState === XMLHttpRequest.HEADERS_RECEIVED) {
      if (xhr.status >= 200 && xhr.status < 300) {
        (adapter as { readyState: number }).readyState = 1;
        adapter.onopen?.();
      } else {
        (adapter as { readyState: number }).readyState = 2;
        adapter.onerror?.({ status: xhr.status });
      }
    }
  };

  xhr.onprogress = () => {
    if (closed || xhr.status < 200 || xhr.status >= 300) return;
    const text = xhr.responseText || "";
    if (text.length <= lastOffset) return;
    const chunk = remainder + text.slice(lastOffset);
    lastOffset = text.length;
    const frames = chunk.split(/\r?\n\r?\n/);
    remainder = frames.pop() ?? "";
    for (const frame of frames) {
      const dataLines = frame
        .split(/\r?\n/)
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5).trimStart());
      if (dataLines.length > 0) {
        adapter.onmessage?.({ data: dataLines.join("\n") });
      }
    }
  };

  xhr.onerror = () => {
    if (closed) return;
    (adapter as { readyState: number }).readyState = 2;
    adapter.onerror?.({ status: xhr.status || 0 });
  };

  xhr.onloadend = () => {
    if (closed) return;
    (adapter as { readyState: number }).readyState = 2;
    adapter.onerror?.({ status: xhr.status || 0 });
  };

  xhr.open("GET", url, true);
  xhr.setRequestHeader("Accept", "text/event-stream");
  xhr.setRequestHeader("X-LocalMCP-Client", "mobile-rn");
  if (bearerToken) {
    xhr.setRequestHeader("Authorization", `Bearer ${bearerToken}`);
  }
  if (peerToken) {
    xhr.setRequestHeader("x-peer-token", peerToken);
  }
  xhr.send();
  return adapter;
}

function mapRawMessagesToTimeline(messages: readonly Record<string, unknown>[]): TimelineTurn[] {
  return messages.map((m, idx) => {
    const role = String(m.role || m.senderRole || m.senderType || m.direction || "").toLowerCase();
    const isUser =
      role === "user" ||
      role === "human" ||
      role === "outbound" ||
      role === "out" ||
      m.fromUser === true;
    const senderName = String(m.senderLabel || m.senderName || m.alias || m.botName || "").trim();
    const body = String(m.content ?? m.text ?? m.message ?? "");
    const text = !isUser && senderName && !body.startsWith(`**${senderName}**`) ? `**${senderName}**\n${body}` : body;
    return {
      seq: Number(m.seq ?? idx + 1) || idx + 1,
      kind: isUser ? "user" : "assistant",
      text,
      time: m.createdAt ? String(m.createdAt) : m.ts ? String(m.ts) : undefined,
      clientMsgId: m.clientMsgId ? String(m.clientMsgId) : m.deliveryId ? String(m.deliveryId) : undefined,
    };
  });
}

export function AppStoreProvider({ children }: { readonly children: React.ReactNode }) {
  const systemScheme = useColorScheme();
  const [ready, setReady] = useState(false);
  const [themePref, setThemePrefState] = useState<ThemePreference>("dark");
  const [localePref, setLocalePrefState] = useState<UiLocalePreference>("auto");
  const [sessionView, setSessionViewState] = useState<SessionViewMode>("projects");
  const [notifMode, setNotifModeState] = useState<NotificationMode>("action_only");
  const [displayInfo, setDisplayInfo] = useState<DisplayInfo>({ refreshRate: 60, width: 0, height: 0, supportedRates: [60] });
  const [devices, setDevices] = useState<readonly DeviceRecord[]>([]);
  const [activeDeviceId, setActiveDeviceId] = useState("");
  const [activeTab, setActiveTab] = useState<MobileTabId>("messages");
  const [reconnectEpoch, setReconnectEpoch] = useState(0);

  const [loadingBoot, setLoadingBoot] = useState(false);
  const [authError, setAuthError] = useState("");
  const [connectionState, setConnectionState] = useState<"idle" | "connecting" | "online" | "error">("idle");
  const [liveMode, setLiveMode] = useState<"ws" | "sse" | "closed">("closed");
  const [lastRttMs, setLastRttMs] = useState<number | null>(null);
  const [sessions, setSessions] = useState<readonly SessionSummary[]>([]);
  const [bots, setBots] = useState<readonly BotRecord[]>([]);
  const [botFolders, setBotFolders] = useState<readonly BotFolder[]>([]);
  const [sharedBotContacts, setSharedBotContacts] = useState<readonly SharedBotContact[]>([]);
  const [rooms, setRooms] = useState<readonly RoomSummary[]>([]);
  const [pendingQuestions, setPendingQuestions] = useState<readonly PendingAskQuestion[]>([]);
  const [stats, setStats] = useState<SessionStats | null>(null);
  const [engines, setEngines] = useState<readonly EngineCatalogEntry[]>([]);
  const [modelsByEngine, setModelsByEngine] = useState<Readonly<Record<string, unknown>> | null>(null);
  const [skills, setSkills] = useState<readonly LocalSkillEntry[]>([]);
  const [capabilities, setCapabilities] = useState<ClientCapabilities>(DEFAULT_CAPS);
  const [quotaApiData, setQuotaApiData] = useState<QuotaApiPayload | null>(null);
  const [appUpdateState, setAppUpdateState] = useState<AppUpdateSnapshot>({});
  const [botShareDeliveries, setBotShareDeliveries] = useState<
    ReadonlyMap<string, ReadonlyMap<string, BotShareDeliveryRecord>>
  >(() => new Map());

  const [pinnedBotsCollapsed, setPinnedBotsCollapsed] = useState(false);
  const [collapsedFolderIds, setCollapsedFolderIds] = useState<ReadonlySet<string>>(() => new Set());
  const [expandedProjects, setExpandedProjects] = useState<ReadonlyMap<string, boolean>>(() => new Map());

  const [selectedSessionId, setSelectedSessionId] = useState("");
  const [activeDetail, setActiveDetail] = useState<SessionDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [workspace, setWorkspace] = useState<WorkspaceDrawerState>({ open: false, tab: "files" });
  const [pendingCitePath, setPendingCitePath] = useState("");
  const [pendingShareIntake, setPendingShareIntake] = useState<PendingShareIntake | null>(null);
  const [pendingDeepLinkPair, setPendingDeepLinkPair] = useState("");
  const [pendingDeepLinkBotShare, setPendingDeepLinkBotShare] = useState("");
  const [toastText, setToastText] = useState("");

  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const apiRef = useRef<LmcpApiClient | null>(null);
  const liveRef = useRef<LmcpLiveTransport | null>(null);
  const activeDeviceRef = useRef<DeviceRecord | null>(null);
  const selectedSessionRef = useRef("");
  const activeDetailRef = useRef<SessionDetail | null>(null);
  const detailReqSeqRef = useRef(0);
  const botShareInflightRef = useRef<Set<string>>(new Set());
  const botShareProbedRef = useRef<Set<string>>(new Set());
  const optimisticMapRef = useRef<Map<string, OptimisticTurn[]>>(new Map());
  const draftsMapRef = useRef<Map<string, string>>(new Map());
  const pendingJobsRef = useRef<Array<() => void>>([]);
  const coalescerRef = useRef(
    createFrameCoalescer(
      () => {
        const jobs = pendingJobsRef.current.splice(0, pendingJobsRef.current.length);
        for (const fn of jobs) fn();
      },
      { minIntervalMs: 16 }
    )
  );

  const activeDevice = useMemo(
    () => devices.find((d) => d.deviceId === activeDeviceId) ?? devices[0] ?? null,
    [devices, activeDeviceId]
  );

  const resolvedTheme: ResolvedThemeMode = useMemo(() => {
    if (themePref === "light" || themePref === "dark") return themePref;
    return systemScheme === "light" ? "light" : "dark";
  }, [themePref, systemScheme]);

  const tokens = useMemo(() => getThemeTokens(resolvedTheme), [resolvedTheme]);
  const copy = useMemo(() => getTypedUiCopy(localePref), [localePref]);

  const quotaTelemetry = useMemo(
    () => computeQuotaTelemetry(activeDetail, quotaApiData),
    [activeDetail, quotaApiData]
  );

  const mergedEngines = useMemo(
    () => mergeModelsByEngineIntoEngines(engines, modelsByEngine),
    [engines, modelsByEngine]
  );

  activeDeviceRef.current = activeDevice;
  selectedSessionRef.current = selectedSessionId;
  activeDetailRef.current = activeDetail;

  useEffect(() => {
    const coalescer = coalescerRef.current;
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      coalescer.dispose();
    };
  }, []);

  const showToast = useCallback((text: string) => {
    setToastText(text);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToastText(""), 2600);
  }, []);

  const syncMirror = useCallback(
    (
      nextTheme: ThemePreference,
      nextLocale: UiLocalePreference,
      nextView: SessionViewMode,
      nextNotif: NotificationMode,
      nextDevices: readonly DeviceRecord[],
      nextActiveId: string
    ) => {
      void LmcpBridge.syncPreferencesMirror(
        nextTheme,
        nextLocale,
        nextView,
        nextNotif,
        JSON.stringify(nextDevices),
        nextActiveId
      );
    },
    []
  );

  const applyBootData = useCallback((payload: Readonly<Record<string, unknown>>) => {
    if (Array.isArray(payload.sessions)) setSessions(payload.sessions as SessionSummary[]);
    if (Array.isArray(payload.bots)) setBots(payload.bots as BotRecord[]);
    if (Array.isArray(payload.botFolders)) setBotFolders(payload.botFolders as BotFolder[]);
    if (Array.isArray(payload.rooms)) setRooms(payload.rooms as RoomSummary[]);
    if (Array.isArray(payload.engines)) setEngines(payload.engines as EngineCatalogEntry[]);
    if (payload.modelsByEngine && typeof payload.modelsByEngine === "object") {
      setModelsByEngine(payload.modelsByEngine as Readonly<Record<string, unknown>>);
    }
    if (Array.isArray(payload.pendingQuestions)) {
      setPendingQuestions(payload.pendingQuestions as PendingAskQuestion[]);
    }
    if (payload.stats && typeof payload.stats === "object") {
      setStats(payload.stats as SessionStats);
    }
    if (payload.capabilities && typeof payload.capabilities === "object") {
      setCapabilities(payload.capabilities as ClientCapabilities);
    }
    if (payload.quota && typeof payload.quota === "object") {
      setQuotaApiData(payload.quota as QuotaApiPayload);
    }
    const initDetail = (payload.initialDetail ?? payload.detail) as SessionDetail | undefined;
    if (initDetail && typeof initDetail === "object" && !selectedSessionRef.current) {
      if (!activeDetailRef.current) {
        activeDetailRef.current = initDetail;
        setActiveDetail(initDetail);
      }
    }
  }, []);

  const cacheBotShareDeliveriesList = useCallback((botId: string, list: unknown) => {
    const id = String(botId || "").trim();
    if (!id || !Array.isArray(list)) return;
    const inner = new Map<string, BotShareDeliveryRecord>();
    for (const raw of list) {
      if (!raw || typeof raw !== "object") continue;
      const item = raw as BotShareDeliveryRecord;
      if (item.deliveryId) inner.set(String(item.deliveryId), item);
    }
    setBotShareDeliveries((prev) => {
      const next = new Map(prev);
      next.set(id, inner);
      return next;
    });
  }, []);

  const ensureBotShareDelivery = useCallback(
    async (botId: string, deliveryId = "") => {
      const client = apiRef.current;
      const id = String(botId || "").trim();
      if (!client || !id || botShareInflightRef.current.has(id)) return;
      const probeKey = deliveryId ? `${id}:${deliveryId}` : `${id}:*`;
      if (botShareProbedRef.current.has(probeKey)) return;
      botShareProbedRef.current.add(probeKey);
      if (botShareProbedRef.current.size > 1024) botShareProbedRef.current.clear();
      botShareInflightRef.current.add(id);
      try {
        const res = await client.requestJson<Record<string, unknown>>(
          `/api/ui/bots/${encodeURIComponent(id)}/session`
        );
        if (res.ok && Array.isArray(res.data?.shareDeliveries)) {
          cacheBotShareDeliveriesList(id, res.data.shareDeliveries);
        }
      } finally {
        botShareInflightRef.current.delete(id);
      }
    },
    [cacheBotShareDeliveriesList]
  );

  const resetSessionData = useCallback(() => {
    detailReqSeqRef.current += 1;
    optimisticMapRef.current.clear();
    botShareInflightRef.current.clear();
    botShareProbedRef.current.clear();
    activeDetailRef.current = null;
    setSessions([]);
    setBots([]);
    setBotFolders([]);
    setSharedBotContacts([]);
    setRooms([]);
    setPendingQuestions([]);
    setStats(null);
    setEngines([]);
    setModelsByEngine(null);
    setBotShareDeliveries(new Map());
    setSkills([]);
    setQuotaApiData(null);
    setSelectedSessionId("");
    setActiveDetail(null);
    setLoadingDetail(false);
    setLoadingOlder(false);
    setAuthError("");
    setPendingCitePath("");
    setWorkspace({ open: false, tab: "files" });
    LmcpBridge.clearWorkspaceSession();
    LmcpBridge.updateWorkspaceContext({
      reset: true,
      visible: false,
      cwd: "",
      subagents: [],
    });
  }, []);

  const openSessionInternal = useCallback(
    async (sessionId: string, opts?: { silent?: boolean }) => {
      const client = apiRef.current;
      if (!client || !sessionId) return;
      const reqSeq = ++detailReqSeqRef.current;
      setSelectedSessionId(sessionId);
      if (!opts?.silent) setLoadingDetail(true);
      liveRef.current?.updateSubscription({ sessionId });
      const res = await client.fetchSessionDetail(sessionId, { limit: 120, force: true });
      if (reqSeq !== detailReqSeqRef.current) return;
      if (res.ok && res.data) {
        const raw = (res.data.session ?? res.data) as SessionDetail;
        const optsList = optimisticMapRef.current.get(sessionId) ?? [];
        const nextDetail =
          optsList.length > 0
            ? reconcileOptimisticTimeline(raw, optsList).detail
            : raw;
        if (nextDetail.botId && Array.isArray((res.data as Record<string, unknown>).shareDeliveries)) {
          cacheBotShareDeliveriesList(nextDetail.botId, (res.data as Record<string, unknown>).shareDeliveries);
        }
        activeDetailRef.current = nextDetail;
        setActiveDetail(nextDetail);
      } else if (res.status === 401 || res.status === 403) {
        setAuthError(copy.auth.sessionExpired);
      }
      if (!opts?.silent) setLoadingDetail(false);
    },
    [cacheBotShareDeliveriesList, copy.auth.sessionExpired]
  );

  const openBotChat = useCallback(
    async (bot: BotRecord) => {
      const client = apiRef.current;
      if (bot.runtimeKind === "external") {
        const extKey = `${BOT_EXTERNAL_PREFIX}${bot.botId}`;
        const reqSeq = ++detailReqSeqRef.current;
        setSelectedSessionId(extKey);
        setLoadingDetail(true);
        const placeholder: SessionDetail = {
          id: extKey,
          engine: "external",
          title: bot.name || bot.botId,
          botId: bot.botId,
          cwd: "",
          runtimeKind: "external",
          status: "ready",
          timeline: [],
        };
        setActiveDetail(placeholder);
        if (client) {
          const res = await client.requestJson<{ readonly messages?: readonly Record<string, unknown>[] }>(
            `/api/ui/bots/${encodeURIComponent(bot.botId)}/messages`
          );
          if (reqSeq !== detailReqSeqRef.current) return;
          if (res.ok && Array.isArray(res.data?.messages)) {
            setActiveDetail({
              ...placeholder,
              timeline: mapRawMessagesToTimeline(res.data.messages),
            });
          }
        }
        setLoadingDetail(false);
        return;
      }

      const boundSid = String(bot.runtime?.sessionId || "").trim();
      const boundEng = String(bot.runtime?.engine || bot.defaultEngine || "").trim();
      if (boundSid && boundEng) {
        const compositeKey = boundSid.includes(":") ? boundSid : `${boundEng}:${boundSid}`;
        await openSessionInternal(compositeKey);
        return;
      }
      if (client) {
        const reqSeq = ++detailReqSeqRef.current;
        const botSesRes = await client.requestJson<Record<string, unknown>>(
          `/api/ui/bots/${encodeURIComponent(bot.botId)}/session`
        );
        if (reqSeq !== detailReqSeqRef.current) return;
        if (botSesRes.ok && Array.isArray(botSesRes.data?.shareDeliveries)) {
          cacheBotShareDeliveriesList(bot.botId, botSesRes.data.shareDeliveries);
        }
        const sk = String(botSesRes.data?.sessionKey || "");
        if (botSesRes.ok && sk) {
          await openSessionInternal(sk);
          return;
        }
      }
      const draftId = `__bot_draft__:${bot.botId}`;
      setSelectedSessionId(draftId);
      const draftDetail: SessionDetail = {
        id: draftId,
        engine: bot.defaultEngine || bot.runtime?.engine || "codex",
        title: bot.name || bot.botId,
        botId: bot.botId,
        cwd: bot.defaultCwd || "",
        runtimeKind: bot.runtimeKind || "local",
        status: "ready",
        timeline: [],
      };
      activeDetailRef.current = draftDetail;
      setActiveDetail(draftDetail);
    },
    [cacheBotShareDeliveriesList, openSessionInternal]
  );

  const openRoomChat = useCallback(async (room: RoomSummary) => {
    const client = apiRef.current;
    if (!client) return;
    const roomKey = `${ROOM_SESSION_PREFIX}${room.id}`;
    const reqSeq = ++detailReqSeqRef.current;
    setSelectedSessionId(roomKey);
    setLoadingDetail(true);
    const baseDetail: SessionDetail = {
      id: roomKey,
      engine: "room",
      title: room.title || room.id,
      status: room.status || "ready",
      timeline: [],
    };
    setActiveDetail(baseDetail);
    const res = await client.requestJson<{ readonly messages?: readonly Record<string, unknown>[]; readonly room?: RoomSummary }>(
      `/api/ui/rooms/${encodeURIComponent(room.id)}?limit=120`
    );
    if (reqSeq !== detailReqSeqRef.current) return;
    if (res.ok && res.data) {
      const msgs = Array.isArray(res.data.messages) ? mapRawMessagesToTimeline(res.data.messages) : [];
      setActiveDetail({
        ...baseDetail,
        title: res.data.room?.title || baseDetail.title,
        timeline: msgs,
      });
    }
    setLoadingDetail(false);
  }, []);

  const openSharedBotChat = useCallback(async (contact: SharedBotContact) => {
    const client = apiRef.current;
    if (!client || !contact.contactId) return;
    const key = `${SHARED_BOT_PREFIX}${contact.contactId}`;
    const reqSeq = ++detailReqSeqRef.current;
    setSelectedSessionId(key);
    setLoadingDetail(true);
    const baseDetail: SessionDetail = {
      id: key,
      engine: "shared-bot",
      title: contact.name || contact.remoteBotId || contact.contactId,
      runtimeKind: "external",
      status: contact.status || "ready",
      timeline: [],
    };
    setActiveDetail(baseDetail);
    const res = await client.requestJson<{ readonly messages?: readonly Record<string, unknown>[] }>(
      `/api/ui/shared-bot-contacts/${encodeURIComponent(contact.contactId)}/messages?limit=100`
    );
    if (reqSeq !== detailReqSeqRef.current) return;
    if (res.ok && Array.isArray(res.data?.messages)) {
      setActiveDetail({
        ...baseDetail,
        timeline: mapRawMessagesToTimeline(res.data.messages),
      });
    }
    setLoadingDetail(false);
  }, []);

  const refreshAll = useCallback(
    async (force = false) => {
      const client = apiRef.current;
      if (!client) return;
      setLoadingBoot(true);
      setConnectionState("connecting");
      const [bootRes, botsRes, sharedRes, qRes] = await Promise.all([
        client.fetchBoot({ limit: 2000, force }),
        client.fetchBots(),
        client.fetchSharedBotContacts(),
        client.fetchPendingQuestions(50),
      ]);
      if (bootRes.ok && bootRes.data) {
        applyBootData(bootRes.data as unknown as Record<string, unknown>);
        setAuthError("");
        setConnectionState("online");
      } else if (bootRes.status === 401 || bootRes.status === 403) {
        setAuthError(copy.auth.sessionExpired);
        setConnectionState("error");
      } else if (!bootRes.ok) {
        setConnectionState("error");
      }
      if (botsRes.ok && botsRes.data) {
        if (Array.isArray(botsRes.data.bots)) setBots(botsRes.data.bots);
        if (Array.isArray(botsRes.data.folders)) setBotFolders(botsRes.data.folders);
      }
      if (sharedRes.ok && sharedRes.data && Array.isArray(sharedRes.data.contacts)) {
        setSharedBotContacts(sharedRes.data.contacts);
      }
      if (qRes.ok && qRes.data && Array.isArray(qRes.data.questions)) {
        setPendingQuestions(qRes.data.questions);
      }
      void client.requestJson<{ readonly skills?: readonly LocalSkillEntry[] }>("/api/ui/skills").then((res) => {
        if (res.ok && res.data && Array.isArray(res.data.skills)) setSkills(res.data.skills);
      });
      void client.requestJson<QuotaApiPayload>("/api/ui/quota").then((res) => {
        if (res.ok && res.data) setQuotaApiData(res.data);
      });
      setLoadingBoot(false);
    },
    [applyBootData, copy.auth.sessionExpired]
  );

  const searchSessionsServer = useCallback(async (query: string): Promise<readonly SessionSummary[] | null> => {
    const client = apiRef.current;
    const clean = query.trim();
    if (!client || !clean) return null;
    const res = await client.fetchSessions(`q=${encodeURIComponent(clean)}&limit=200`);
    if (res.ok && Array.isArray(res.data?.sessions)) {
      return res.data.sessions;
    }
    return null;
  }, []);

  const wireDeviceClient = useCallback(
    (device: DeviceRecord | null) => {
      liveRef.current?.stop();
      liveRef.current = null;
      apiRef.current = null;
      setLiveMode("closed");
      if (!device) {
        setConnectionState("idle");
        LmcpBridge.clearWorkspaceSession();
        return;
      }
      const origin = device.lastWorkingOrigin || device.origin;
      // Direct single-device connections must never send origin/host as X-LocalMCP-Device.
      const forwardDeviceId = "";
      const client = new LmcpApiClient({
        baseOrigin: origin,
        bearerToken: device.token || "",
        peerToken: device.peerToken || "",
        targetDeviceId: forwardDeviceId,
        clientName: "mobile-rn",
        onTokenRenewed: (newTok) => {
          if (activeDeviceRef.current?.deviceId === device.deviceId) {
            activeDeviceRef.current = { ...activeDeviceRef.current, token: newTok };
          }
          liveRef.current?.setBearerToken(newTok);
          void LmcpBridge.updateRenewedToken(device.deviceId, newTok);
          LmcpBridge.setActiveWorkspaceSession(origin, newTok, device.peerToken || "", forwardDeviceId);
          setDevices((prev) =>
            prev.map((d) => (d.deviceId === device.deviceId ? { ...d, token: newTok } : d))
          );
        },
      });
      apiRef.current = client;
      LmcpBridge.setActiveWorkspaceSession(origin, device.token || "", device.peerToken || "", forwardDeviceId);

      const live = new LmcpLiveTransport({
        origin,
        bearerToken: device.token || "",
        wsFactory: (url, protocols) => new WebSocket(url, protocols) as unknown as never,
        sseFactory: (url) =>
          createRnEventSource(
            url,
            activeDeviceRef.current?.token || "",
            activeDeviceRef.current?.peerToken || ""
          ),
        subscribeSsePost: async (clientId, sub) => {
          await client.requestJson("/api/ui/stream/subscribe", {
            method: "POST",
            body: JSON.stringify({ clientId, ...sub }),
          });
        },
        ticketProvider: async () => {
          const res = await client.issueWsTicket();
          return res.ok && res.data?.ticket ? res.data.ticket : "";
        },
        onRttMs: (ms) => {
          setLastRttMs(ms);
        },
        onTokenRenewed: (newTok) => {
          if (activeDeviceRef.current?.deviceId === device.deviceId) {
            activeDeviceRef.current = { ...activeDeviceRef.current, token: newTok };
          }
          client.setBearerToken(newTok);
          void LmcpBridge.updateRenewedToken(device.deviceId, newTok);
          LmcpBridge.setActiveWorkspaceSession(origin, newTok, device.peerToken || "", forwardDeviceId);
          setDevices((prev) =>
            prev.map((d) => (d.deviceId === device.deviceId ? { ...d, token: newTok } : d))
          );
        },
        onAuthRevoked: () => {
          setAuthError(copy.auth.sessionExpired);
          setConnectionState("error");
        },
        onModeChange: (mode) => {
          setLiveMode(mode);
          if (mode === "ws" || mode === "sse") setConnectionState("online");
        },
        onEvent: (evt) => {
          pendingJobsRef.current.push(() => {
            if (!evt || typeof evt !== "object") return;
            const kind = String(evt.type || "");
            if (kind === "sessions_updated" || kind === "bots_updated" || kind === "rooms_updated") {
              void refreshAll(false);
              return;
            }
            const curSid = selectedSessionRef.current;
            if (kind === "session_delta" && evt.sessionId === curSid) {
              const prev = activeDetailRef.current;
              if (!prev || prev.id !== curSid) return;
              const applied = applySessionDeltaPure(
                prev,
                evt as unknown as SessionDeltaPayload,
                { optimisticTurns: optimisticMapRef.current.get(curSid) ?? [] }
              );
              if (applied.remainingOptimistic.length > 0) {
                optimisticMapRef.current.set(curSid, [...applied.remainingOptimistic]);
              } else {
                optimisticMapRef.current.delete(curSid);
              }
              if (applied.needsFullCatchup) {
                void openSessionInternal(curSid, { silent: true });
                return;
              }
              activeDetailRef.current = applied.detail;
              setActiveDetail(applied.detail);
            }
          });
          coalescerRef.current.schedule();
        },
      });
      liveRef.current = live;
      live.start(selectedSessionRef.current ? { sessionId: selectedSessionRef.current } : {});
    },
    [copy.auth.sessionExpired, openSessionInternal, refreshAll]
  );

  // Dual-read lossless OTA migration at cold launch
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [snapshot, disp, updateRaw] = await Promise.all([
          LmcpBridge.readDualStoreSnapshot(),
          LmcpBridge.getDisplayInfo(),
          LmcpBridge.getAppUpdateStateJson(),
        ]);
        if (cancelled) return;
        setDisplayInfo(disp);
        try {
          const parsedUpd = JSON.parse(updateRaw) as AppUpdateSnapshot;
          if (parsedUpd && typeof parsedUpd === "object") setAppUpdateState(parsedUpd);
        } catch {}
        const migrated = mergeDualReadDeviceStores({
          nativeSecureDevicesJson: snapshot.nativeSecureDevicesJson,
          nativeActiveDeviceJson: snapshot.nativeActiveDeviceJson,
          flutterPrefs: snapshot.flutterPrefs,
        });
        setDevices(migrated.devices);
        setActiveDeviceId(migrated.activeDeviceId);
        setThemePrefState(migrated.preferences.theme);
        setLocalePrefState(migrated.preferences.locale);
        setSessionViewState(migrated.preferences.sessionView);
        setNotifModeState(migrated.preferences.notificationMode);
        LmcpBridge.logBenchmark(
          "OTA_MIGRATION_OK",
          `native=${migrated.sources.nativeCount} flutter=${migrated.sources.flutterCount} merged=${migrated.sources.mergedCount} theme=${migrated.preferences.theme} locale=${migrated.preferences.locale} notif=${migrated.preferences.notificationMode}`
        );
        if (migrated.sources.flutterCount > 0) {
          for (const dev of migrated.devices) {
            await LmcpBridge.upsertDevice(JSON.stringify(dev), dev.deviceId === migrated.activeDeviceId, true);
          }
        }
        syncMirror(
          migrated.preferences.theme,
          migrated.preferences.locale,
          migrated.preferences.sessionView,
          migrated.preferences.notificationMode,
          migrated.devices,
          migrated.activeDeviceId
        );
      } catch {
        // Keep safe defaults if native storage is temporarily unavailable.
      } finally {
        if (!cancelled) setReady(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [syncMirror]);

  const closeActiveSession = useCallback(() => {
    detailReqSeqRef.current += 1;
    activeDetailRef.current = null;
    setSelectedSessionId("");
    setActiveDetail(null);
    setWorkspace((prev) => ({ ...prev, open: false, openFilePath: undefined }));
    liveRef.current?.updateSubscription({ sessionId: "" });
  }, []);

  const handleDeepLink = useCallback(
    async (rawLink: string) => {
      const clean = String(rawLink || "").trim();
      if (!clean) return;
      if (clean.startsWith("localmcp://bot-share")) {
        closeActiveSession();
        setPendingDeepLinkBotShare(clean);
        setActiveTab("contacts");
        showToast(copy.workbench.rooms.sharedBotAddTitle);
        return;
      }
      if (clean.startsWith("localmcp://pair") || clean.includes("origin=")) {
        closeActiveSession();
        setPendingDeepLinkPair(clean);
        setActiveTab("connect");
        showToast(copy.workbench.rooms.connectScanBtn);
        return;
      }
      const m = clean.match(/sessionId=([^&]+)/);
      if (m && m[1]) {
        await openSessionInternal(decodeURIComponent(m[1]));
      }
    },
    [
      closeActiveSession,
      copy.workbench.rooms.connectScanBtn,
      copy.workbench.rooms.sharedBotAddTitle,
      openSessionInternal,
      showToast,
    ]
  );

  // Consume initial Android intent payload (deepLink, notification tap, ACTION_SEND share intake)
  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    void LmcpBridge.getInitialIntentPayload().then((payload) => {
      if (cancelled) return;
      if (payload.deepLink) void handleDeepLink(payload.deepLink);
      if (payload.sessionId) void openSessionInternal(payload.sessionId);
      if (payload.shareText || (Array.isArray(payload.shareFiles) && payload.shareFiles.length > 0)) {
        setPendingShareIntake({
          text: payload.shareText || "",
          files: Array.isArray(payload.shareFiles) ? payload.shareFiles : [],
        });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [ready, handleDeepLink, openSessionInternal]);

  // Prewarm offline workspace WebView immediately once ready or theme/locale/context updates
  useEffect(() => {
    if (!ready) return;
    LmcpBridge.prewarmWorkspace(resolvedTheme, copy);
    LmcpBridge.updateWorkspaceContext({
      theme: resolvedTheme,
      visible: workspace.open,
      activeTab: workspace.tab,
      cwd: activeDetail?.cwd || "",
      subagents: activeDetail?.activeSubagents || [],
      copy: buildWorkspaceCopyDict(copy),
      ...(workspace.openFilePath ? { openFilePath: workspace.openFilePath } : {}),
    });
  }, [
    ready,
    resolvedTheme,
    copy,
    workspace.open,
    workspace.tab,
    workspace.openFilePath,
    activeDetail?.cwd,
    activeDetail?.activeSubagents,
  ]);

  // Connect active device once ready or switched
  useEffect(() => {
    if (!ready) return;
    wireDeviceClient(activeDevice);
    if (activeDevice) {
      void refreshAll(true);
    }
    return () => {
      liveRef.current?.stop();
    };
  }, [
    ready,
    activeDevice?.deviceId,
    activeDevice?.origin,
    activeDevice?.lastWorkingOrigin,
    reconnectEpoch,
  ]); // eslint-disable-line react-hooks/exhaustive-deps

  // Subscribe to native workspace, deep-link, notification, share-intake, and update events
  useEffect(() => {
    if (!lmcpEventEmitter) return;
    const subs = [
      lmcpEventEmitter.addListener("lmcpWorkspaceClose", () => {
        setWorkspace((prev) => ({ ...prev, open: false, openFilePath: undefined }));
      }),
      lmcpEventEmitter.addListener("lmcpWorkspaceCiteFile", (filePath: unknown) => {
        setPendingCitePath(String(filePath || ""));
        setWorkspace((prev) => ({ ...prev, open: false, openFilePath: undefined }));
      }),
      lmcpEventEmitter.addListener("lmcpWorkspaceOpenSubagent", (sid: unknown) => {
        const cleanSid = String(sid || "");
        if (cleanSid) {
          setWorkspace((prev) => ({ ...prev, open: false, openFilePath: undefined }));
          void openSessionInternal(cleanSid);
        }
      }),
      lmcpEventEmitter.addListener("lmcpDeepLink", (link: unknown) => {
        void handleDeepLink(String(link || ""));
      }),
      lmcpEventEmitter.addListener("lmcpNotificationSessionTap", (sid: unknown) => {
        const cleanSid = String(sid || "");
        if (cleanSid) void openSessionInternal(cleanSid);
      }),
      lmcpEventEmitter.addListener("lmcpShareIntake", (raw: unknown) => {
        try {
          const parsed = JSON.parse(String(raw ?? "{}")) as { text?: string; files?: SharedFileItem[] };
          if (parsed.text || (Array.isArray(parsed.files) && parsed.files.length > 0)) {
            setPendingShareIntake({
              text: String(parsed.text || ""),
              files: Array.isArray(parsed.files) ? parsed.files : [],
            });
          }
        } catch {}
      }),
      lmcpEventEmitter.addListener("lmcpAppUpdateState", (raw: unknown) => {
        try {
          const parsed = JSON.parse(String(raw ?? "{}")) as AppUpdateSnapshot;
          if (parsed && typeof parsed === "object") setAppUpdateState(parsed);
        } catch {}
      }),
    ];
    return () => {
      subs.forEach((s) => s.remove());
    };
  }, [handleDeepLink, openSessionInternal]);

  const loadOlderTurns = useCallback(async () => {
    const client = apiRef.current;
    const detail = activeDetail;
    if (!client || !detail || loadingOlder || !detail.hasOlder || !detail.oldestSeq) return;
    if (
      detail.id.startsWith("__bot_draft__:") ||
      detail.id.startsWith(BOT_EXTERNAL_PREFIX) ||
      detail.id.startsWith(ROOM_SESSION_PREFIX) ||
      detail.id.startsWith(SHARED_BOT_PREFIX)
    ) {
      return;
    }
    setLoadingOlder(true);
    const reqSeq = detailReqSeqRef.current;
    const res = await client.fetchSessionDetail(detail.id, {
      limit: 80,
      before: detail.oldestSeq,
      force: true,
    });
    if (reqSeq !== detailReqSeqRef.current) {
      setLoadingOlder(false);
      return;
    }
    if (res.ok && res.data) {
      const older = (res.data.session ?? res.data) as SessionDetail;
      setActiveDetail((prev) => {
        if (!prev || prev.id !== detail.id) return prev;
        const merged = [...(older.timeline ?? []), ...(prev.timeline ?? [])];
        return {
          ...prev,
          timeline: merged,
          oldestSeq: older.oldestSeq ?? prev.oldestSeq,
          hasOlder: Boolean(older.hasOlder),
          olderCount: older.olderCount ?? 0,
        };
      });
    } else {
      showToast(copy.session.retryOlderTurns);
    }
    setLoadingOlder(false);
  }, [activeDetail, copy.session.retryOlderTurns, loadingOlder, showToast]);

  const sendMessage = useCallback(
    async (
      text: string,
      opts?: {
        model?: string;
        effort?: string;
        targetEngine?: string;
        skills?: readonly string[];
        attachments?: readonly SessionAttachment[];
      }
    ) => {
      const client = apiRef.current;
      const detail = activeDetail;
      const clean = text.trim();
      const hasAtt = Boolean(opts?.attachments && opts.attachments.length > 0);
      if (!client || !detail || (!clean && !hasAtt)) return false;

      const clientMsgId = makeClientMsgId("rn");
      const optTurn: OptimisticTurn = {
        id: clientMsgId,
        clientMsgId,
        text: clean,
        createdAtMs: Date.now(),
        status: "sending",
        hasAttachments: hasAtt,
        attachments: opts?.attachments,
      };
      const prevOpts = optimisticMapRef.current.get(detail.id) ?? [];
      optimisticMapRef.current.set(detail.id, [...prevOpts, optTurn]);
      setActiveDetail((prev) => {
        if (!prev || prev.id !== detail.id) return prev;
        return reconcileOptimisticTimeline(prev, optimisticMapRef.current.get(detail.id) ?? []).detail;
      });

      setSending(true);
      let ok = false;
      let botSessionPending = false;
      let nextTargetSession = "";

      if (detail.id.startsWith("__bot_draft__:")) {
        const botId = detail.id.slice("__bot_draft__:".length);
        const res = await client.requestJson<Record<string, unknown>>(
          `/api/ui/bots/${encodeURIComponent(botId)}/session`,
          {
            method: "POST",
            body: JSON.stringify({
              content: clean,
              deliveryId: clientMsgId,
              cwd: detail.cwd || "",
            }),
          }
        );
        const isUncertain = res.status === 202 || res.data?.status === "uncertain";
        const bodyOk = res.ok && res.data?.ok !== false;
        const isPending = isUncertain || (bodyOk && res.data?.sessionPending === true);
        ok = bodyOk || isUncertain;
        botSessionPending = isPending;
        const rt = res.data?.runtime as { engine?: string; sessionId?: string } | undefined;
        nextTargetSession = String(
          res.data?.nextSessionKey ||
            res.data?.sessionKey ||
            (rt?.engine && rt?.sessionId ? `${rt.engine}:${rt.sessionId}` : "")
        );
        if (isPending) {
          void refreshAll(false);
        }
      } else if (detail.id.startsWith(BOT_EXTERNAL_PREFIX)) {
        const botId = detail.id.slice(BOT_EXTERNAL_PREFIX.length);
        const res = await client.requestJson<Record<string, unknown>>(
          `/api/ui/bots/${encodeURIComponent(botId)}/messages`,
          {
            method: "POST",
            body: JSON.stringify({ content: clean, deliveryId: clientMsgId }),
          }
        );
        ok = res.ok;
        if (ok) {
          const botRec = bots.find((b) => b.botId === botId);
          if (botRec) {
            setSending(false);
            optimisticMapRef.current.delete(detail.id);
            await openBotChat(botRec);
            return true;
          }
        }
      } else if (detail.id.startsWith(ROOM_SESSION_PREFIX)) {
        const roomId = detail.id.slice(ROOM_SESSION_PREFIX.length);
        const res = await client.requestJson<{ readonly detail?: { readonly messages?: readonly Record<string, unknown>[] } }>(
          `/api/ui/rooms/${encodeURIComponent(roomId)}/messages`,
          {
            method: "POST",
            body: JSON.stringify({ content: clean, text: clean, clientMsgId }),
          }
        );
        ok = res.ok;
        if (ok && Array.isArray(res.data?.detail?.messages)) {
          optimisticMapRef.current.delete(detail.id);
          setActiveDetail((prev) =>
            prev && prev.id === detail.id
              ? { ...prev, timeline: mapRawMessagesToTimeline(res.data!.detail!.messages!) }
              : prev
          );
          setSending(false);
          return true;
        }
      } else if (detail.id.startsWith(SHARED_BOT_PREFIX)) {
        const contactId = detail.id.slice(SHARED_BOT_PREFIX.length);
        const res = await client.requestJson<Record<string, unknown>>(
          `/api/ui/shared-bot-contacts/${encodeURIComponent(contactId)}/messages`,
          {
            method: "POST",
            body: JSON.stringify({ content: clean, waitMs: 25000 }),
          }
        );
        ok = res.ok;
        if (ok) {
          const c = sharedBotContacts.find((x) => x.contactId === contactId);
          if (c) {
            optimisticMapRef.current.delete(detail.id);
            setSending(false);
            await openSharedBotChat(c);
            return true;
          }
        }
      } else {
        const res = await client.sendSessionMessage(
          detail.id,
          {
            prompt: clean,
            clientMsgId,
            ...(opts?.model ? { model: opts.model } : {}),
            ...(opts?.effort ? { effort: opts.effort } : {}),
            ...(opts?.targetEngine ? { targetEngine: opts.targetEngine } : {}),
            ...(opts?.skills?.length ? { skills: opts.skills } : {}),
            ...(opts?.attachments?.length ? { attachments: opts.attachments } : {}),
          },
          { idempotencyKey: clientMsgId }
        );
        ok = res.ok;
        nextTargetSession = String(res.data?.nextSessionKey || res.data?.sessionKey || res.data?.sessionId || detail.id);
      }

      setSending(false);
      if (!ok) {
        const failed = (optimisticMapRef.current.get(detail.id) ?? []).map((t) =>
          t.id === clientMsgId ? { ...t, status: "failed" as const, errorMessage: copy.session.sendFailed } : t
        );
        optimisticMapRef.current.set(detail.id, failed);
        setActiveDetail((prev) =>
          prev && prev.id === detail.id
            ? reconcileOptimisticTimeline(prev, failed).detail
            : prev
        );
        showToast(copy.session.sendFailed);
        return false;
      }

      if (!botSessionPending) {
        optimisticMapRef.current.delete(detail.id);
      }
      if (nextTargetSession && !nextTargetSession.startsWith("__bot_draft__:")) {
        optimisticMapRef.current.delete(detail.id);
        await openSessionInternal(nextTargetSession, { silent: true });
      }
      return true;
    },
    [
      activeDetail,
      bots,
      copy.session.sendFailed,
      openBotChat,
      openSessionInternal,
      openSharedBotChat,
      refreshAll,
      sharedBotContacts,
      showToast,
    ]
  );

  const stopActiveSession = useCallback(async () => {
    const client = apiRef.current;
    const detail = activeDetail;
    if (!client || !detail) return;
    setStopping(true);
    const res = await client.stopSession(detail.id);
    setStopping(false);
    if (!res.ok) showToast(copy.session.stopFailed);
    else showToast(copy.session.stoppedToast);
  }, [activeDetail, copy.session.stopFailed, copy.session.stoppedToast, showToast]);

  const getPermissionMode = useCallback(async (sessionId: string, engine: string): Promise<PermModeState | null> => {
    const client = apiRef.current;
    if (!client || !sessionId) return null;
    const res = await client.requestJson<Record<string, unknown>>(
      `/api/ui/sessions/permission-mode?id=${encodeURIComponent(sessionId)}&engine=${encodeURIComponent(engine)}`
    );
    if (!res.ok || !res.data) return null;
    const d = res.data;
    return {
      mode: String(d.mode || ""),
      options: Array.isArray(d.options) ? (d.options as PermModeState["options"]) : [],
      supported: Boolean(d.available ?? d.supported),
      ...(typeof d.loadedAt === "number" ? { loadedAt: d.loadedAt } : {}),
    };
  }, []);

  const setPermissionMode = useCallback(
    async (sessionId: string, engine: string, mode: string): Promise<boolean> => {
      const client = apiRef.current;
      if (!client || !sessionId || !mode) return false;
      const res = await client.requestJson<PermModeState>("/api/ui/sessions/permission-mode", {
        method: "POST",
        body: JSON.stringify({ id: sessionId, engine, mode }),
      });
      if (!res.ok) showToast(copy.workbench.errorGeneric);
      return res.ok;
    },
    [copy.workbench.errorGeneric, showToast]
  );

  const renameSession = useCallback(
    async (sessionId: string, title: string): Promise<boolean> => {
      const client = apiRef.current;
      if (!client || !sessionId || !title.trim()) return false;
      const res = await client.requestJson("/api/ui/sessions/rename", {
        method: "POST",
        body: JSON.stringify({ id: sessionId, title: title.trim() }),
      });
      if (res.ok) void refreshAll(false);
      else showToast(copy.workbench.errorGeneric);
      return res.ok;
    },
    [copy.workbench.errorGeneric, refreshAll, showToast]
  );

  const pinSession = useCallback(
    async (sessionId: string, scope: "" | "global" | "project"): Promise<boolean> => {
      const client = apiRef.current;
      if (!client || !sessionId) return false;
      const res = await client.requestJson("/api/ui/sessions/pin", {
        method: "POST",
        body: JSON.stringify({ id: sessionId, pinned: Boolean(scope), scope }),
      });
      if (res.ok) {
        showToast(scope ? copy.session.pinnedGlobalToast : copy.session.unpinnedToast);
        void refreshAll(false);
      } else {
        showToast(copy.workbench.errorGeneric);
      }
      return res.ok;
    },
    [copy.session.pinnedGlobalToast, copy.session.unpinnedToast, copy.workbench.errorGeneric, refreshAll, showToast]
  );

  const archiveSession = useCallback(
    async (sessionId: string, archived: boolean): Promise<boolean> => {
      const client = apiRef.current;
      if (!client || !sessionId) return false;
      const res = await client.requestJson("/api/ui/sessions/archive", {
        method: "POST",
        body: JSON.stringify({ id: sessionId, archived }),
      });
      if (res.ok) void refreshAll(false);
      else showToast(copy.workbench.errorGeneric);
      return res.ok;
    },
    [copy.workbench.errorGeneric, refreshAll, showToast]
  );

  const answerQuestion = useCallback(
    async (questionId: string, answer: string): Promise<boolean> => {
      const client = apiRef.current;
      if (!client || !questionId) return false;
      const res = await client.requestJson(`/api/ui/questions/${encodeURIComponent(questionId)}/answer`, {
        method: "POST",
        body: JSON.stringify({ answer }),
      });
      if (res.ok) void refreshAll(false);
      else showToast(copy.workbench.errorGeneric);
      return res.ok;
    },
    [copy.workbench.errorGeneric, refreshAll, showToast]
  );

  const dismissQuestion = useCallback(
    async (questionId: string): Promise<boolean> => {
      const client = apiRef.current;
      if (!client || !questionId) return false;
      const res = await client.requestJson(`/api/ui/questions/${encodeURIComponent(questionId)}/dismiss`, {
        method: "POST",
        body: JSON.stringify({}),
      });
      if (res.ok) void refreshAll(false);
      else showToast(copy.workbench.errorGeneric);
      return res.ok;
    },
    [copy.workbench.errorGeneric, refreshAll, showToast]
  );

  const previewSharedBot = useCallback(async (input: string, origin = "") => {
    const client = apiRef.current;
    if (!client || !input.trim()) return null;
    const res = await client.requestJson<Record<string, unknown>>("/api/ui/shared-bot-contacts/preview", {
      method: "POST",
      body: JSON.stringify({ input: input.trim(), endpointOrigin: origin.trim() }),
    });
    return res.ok && res.data ? res.data : null;
  }, []);

  const addSharedBot = useCallback(
    async (input: string, origin = "", note = ""): Promise<{ ok: boolean; error?: string }> => {
      const client = apiRef.current;
      if (!client || !input.trim()) return { ok: false, error: copy.workbench.errorGeneric };
      const res = await client.requestJson<Record<string, unknown>>("/api/ui/shared-bot-contacts", {
        method: "POST",
        body: JSON.stringify({ input: input.trim(), endpointOrigin: origin.trim(), note: note.trim() }),
      });
      if (res.ok) {
        void refreshAll(false);
        return { ok: true };
      }
      return { ok: false, error: String(res.data?.error || copy.workbench.errorGeneric) };
    },
    [copy.workbench.errorGeneric, refreshAll]
  );

  const pairDevice = useCallback(
    async (rawInput: string, rawSecret = ""): Promise<{ ok: boolean; error?: string }> => {
      const parsed = parsePairInput(rawInput);
      const origin = parsed.origin || normalizeEndpointOrigin(rawInput);
      const token = (rawSecret || parsed.secretOrToken || "").trim();
      if (!origin) return { ok: false, error: copy.workbench.rooms.connectInvalidInput };
      const tempClient = new LmcpApiClient({
        baseOrigin: origin,
        bearerToken: token,
        clientName: "mobile-rn",
      });
      if (token) {
        const loginRes = await tempClient.requestJson<{
          readonly token?: string;
          readonly deviceId?: string;
          readonly serverName?: string;
          readonly name?: string;
        }>("/api/ui/login", {
          method: "POST",
          body: JSON.stringify({ key: token }),
        });
        if (!loginRes.ok) {
          if (loginRes.status === 401) {
            const bootCheck = await tempClient.fetchBoot({ limit: 5, force: true });
            if (!bootCheck.ok) {
              return { ok: false, error: copy.auth.invalidKey };
            }
          } else {
            const errMsg = String((loginRes.data as { error?: string } | null)?.error || copy.auth.invalidKey);
            return { ok: false, error: errMsg };
          }
        }
        const effectiveToken = (loginRes.ok && loginRes.data?.token) || token;
        const deviceId = parsed.deviceId || (loginRes.ok && loginRes.data?.deviceId) || origin;
        const alias =
          (loginRes.ok && (loginRes.data?.serverName || loginRes.data?.name)) || deviceId;
        const rec: DeviceRecord = {
          deviceId,
          id: deviceId,
          alias,
          origin,
          token: effectiveToken,
          lastActiveAt: Date.now(),
        };
        await LmcpBridge.upsertDevice(JSON.stringify(rec), true, false);
        resetSessionData();
        const nextDevices = [rec, ...devices.filter((d) => d.deviceId !== rec.deviceId)];
        setDevices(nextDevices);
        setActiveDeviceId(rec.deviceId);
        setAuthError("");
        setReconnectEpoch((n) => n + 1);
        syncMirror(themePref, localePref, sessionView, notifMode, nextDevices, rec.deviceId);
        showToast(copy.workbench.rooms.connectPairSuccess);
        return { ok: true };
      }
      const bootRes = await tempClient.fetchBoot({ limit: 5, force: true });
      if (!bootRes.ok) return { ok: false, error: copy.workbench.rooms.connectNeedKeyHint };
      const serverName = String((bootRes.data as { serverName?: string } | null)?.serverName || "");
      const deviceId = parsed.deviceId || String((bootRes.data as { deviceId?: string } | null)?.deviceId || origin);
      const rec: DeviceRecord = {
        deviceId,
        id: deviceId,
        alias: serverName || deviceId,
        origin,
        token: "",
        lastActiveAt: Date.now(),
      };
      await LmcpBridge.upsertDevice(JSON.stringify(rec), true, false);
      resetSessionData();
      const nextDevices = [rec, ...devices.filter((d) => d.deviceId !== rec.deviceId)];
      setDevices(nextDevices);
      setActiveDeviceId(rec.deviceId);
      setAuthError("");
      setReconnectEpoch((n) => n + 1);
      syncMirror(themePref, localePref, sessionView, notifMode, nextDevices, rec.deviceId);
      return { ok: true };
    },
    [
      copy.auth.invalidKey,
      copy.workbench.rooms,
      devices,
      localePref,
      notifMode,
      resetSessionData,
      sessionView,
      showToast,
      syncMirror,
      themePref,
    ]
  );

  const switchDevice = useCallback(
    async (deviceId: string) => {
      await LmcpBridge.selectDevice(deviceId);
      resetSessionData();
      setLastRttMs(null);
      setActiveDeviceId(deviceId);
      syncMirror(themePref, localePref, sessionView, notifMode, devices, deviceId);
    },
    [devices, localePref, notifMode, resetSessionData, sessionView, syncMirror, themePref]
  );

  const removeDevice = useCallback(
    async (deviceId: string) => {
      await LmcpBridge.removeDevice(deviceId);
      const nextDevices = devices.filter((d) => d.deviceId !== deviceId);
      const nextActive = activeDeviceId === deviceId ? nextDevices[0]?.deviceId || "" : activeDeviceId;
      if (activeDeviceId === deviceId) {
        resetSessionData();
      }
      setDevices(nextDevices);
      setActiveDeviceId(nextActive);
      syncMirror(themePref, localePref, sessionView, notifMode, nextDevices, nextActive);
      showToast(copy.workbench.rooms.connectDeviceRemoved);
    },
    [
      activeDeviceId,
      copy.workbench.rooms.connectDeviceRemoved,
      devices,
      localePref,
      notifMode,
      resetSessionData,
      sessionView,
      showToast,
      syncMirror,
      themePref,
    ]
  );

  const reconnectNow = useCallback(() => {
    setAuthError("");
    setReconnectEpoch((n) => n + 1);
  }, []);

  const probeConnection = useCallback(async (): Promise<number | null> => {
    const client = apiRef.current;
    if (!client) return null;
    const t0 = Date.now();
    const res = await client.fetchPendingQuestions(1);
    if (res.ok) {
      const rtt = Math.max(1, Date.now() - t0);
      setLastRttMs(rtt);
      return rtt;
    }
    return null;
  }, []);

  const setThemePref = useCallback(
    (next: ThemePreference) => {
      setThemePrefState(next);
      syncMirror(next, localePref, sessionView, notifMode, devices, activeDeviceId);
    },
    [activeDeviceId, devices, localePref, notifMode, sessionView, syncMirror]
  );

  const setLocalePref = useCallback(
    (next: UiLocalePreference) => {
      setLocalePrefState(next);
      syncMirror(themePref, next, sessionView, notifMode, devices, activeDeviceId);
    },
    [activeDeviceId, devices, notifMode, sessionView, syncMirror, themePref]
  );

  const setSessionView = useCallback(
    (next: SessionViewMode) => {
      setSessionViewState(next);
      syncMirror(themePref, localePref, next, notifMode, devices, activeDeviceId);
    },
    [activeDeviceId, devices, localePref, notifMode, syncMirror, themePref]
  );

  const setNotifMode = useCallback(
    (next: NotificationMode) => {
      setNotifModeState(next);
      syncMirror(themePref, localePref, sessionView, next, devices, activeDeviceId);
    },
    [activeDeviceId, devices, localePref, sessionView, syncMirror, themePref]
  );

  const togglePinnedBots = useCallback(() => setPinnedBotsCollapsed((v) => !v), []);

  const toggleBotFolder = useCallback((folderId: string) => {
    setCollapsedFolderIds((prev) => {
      const next = new Set(prev);
      if (next.has(folderId)) next.delete(folderId);
      else next.add(folderId);
      return next;
    });
  }, []);

  const toggleProjectGroup = useCallback((projectKey: string) => {
    setExpandedProjects((prev) => {
      const next = new Map(prev);
      const cur = next.has(projectKey) ? Boolean(next.get(projectKey)) : true;
      next.set(projectKey, !cur);
      return next;
    });
  }, []);

  const openWorkspace = useCallback((tab: WorkspaceDrawerState["tab"] = "files", openFilePath?: string) => {
    const startMs = Date.now();
    setWorkspace({ open: true, tab, ...(openFilePath ? { openFilePath } : {}) });
    LmcpBridge.logBenchmark("WORKSPACE_OPEN_REQ", `tab=${tab} t=${startMs}`);
  }, []);

  const closeWorkspace = useCallback(() => {
    setWorkspace((prev) => ({ ...prev, open: false, openFilePath: undefined }));
  }, []);

  const consumePendingCitePath = useCallback(() => {
    const val = pendingCitePath;
    if (val) setPendingCitePath("");
    return val;
  }, [pendingCitePath]);

  const consumePendingShareIntake = useCallback(() => {
    const val = pendingShareIntake;
    if (val) setPendingShareIntake(null);
    return val;
  }, [pendingShareIntake]);

  const consumePendingDeepLinkPair = useCallback(() => {
    const val = pendingDeepLinkPair;
    if (val) setPendingDeepLinkPair("");
    return val;
  }, [pendingDeepLinkPair]);

  const consumePendingDeepLinkBotShare = useCallback(() => {
    const val = pendingDeepLinkBotShare;
    if (val) setPendingDeepLinkBotShare("");
    return val;
  }, [pendingDeepLinkBotShare]);

  const getDraft = useCallback((sessionKey: string) => draftsMapRef.current.get(sessionKey) ?? "", []);
  const setDraft = useCallback((sessionKey: string, value: string) => {
    if (!sessionKey) return;
    if (value) draftsMapRef.current.set(sessionKey, value);
    else draftsMapRef.current.delete(sessionKey);
  }, []);

  const value: AppStoreValue = useMemo(
    () => ({
      ready,
      copy,
      themePref,
      resolvedTheme,
      tokens,
      localePref,
      sessionView,
      notifMode,
      displayInfo,
      devices,
      activeDevice,
      activeTab,
      loadingBoot,
      authError,
      connectionState,
      liveMode,
      lastRttMs,
      sessions,
      bots,
      botFolders,
      sharedBotContacts,
      rooms,
      pendingQuestions,
      stats,
      engines: mergedEngines,
      skills,
      capabilities,
      quotaTelemetry,
      appUpdateState,
      pinnedBotsCollapsed,
      collapsedFolderIds,
      expandedProjects,
      selectedSessionId,
      activeDetail,
      loadingDetail,
      loadingOlder,
      sending,
      stopping,
      workspace,
      pendingCitePath,
      pendingShareIntake,
      pendingDeepLinkPair,
      pendingDeepLinkBotShare,
      botShareDeliveries,
      toastText,
      setActiveTab,
      setThemePref,
      setLocalePref,
      setSessionView,
      setNotifMode,
      togglePinnedBots,
      toggleBotFolder,
      toggleProjectGroup,
      refreshAll,
      searchSessionsServer,
      openSession: openSessionInternal,
      loadOlderTurns,
      closeActiveSession,
      openBotChat,
      openRoomChat,
      openSharedBotChat,
      sendMessage,
      stopActiveSession,
      getPermissionMode,
      setPermissionMode,
      renameSession,
      pinSession,
      archiveSession,
      answerQuestion,
      dismissQuestion,
      previewSharedBot,
      addSharedBot,
      pairDevice,
      switchDevice,
      removeDevice,
      reconnectNow,
      clearAuthError: () => setAuthError(""),
      probeConnection,
      openWorkspace,
      closeWorkspace,
      consumePendingCitePath,
      consumePendingShareIntake,
      consumePendingDeepLinkPair,
      consumePendingDeepLinkBotShare,
      ensureBotShareDelivery,
      getDraft,
      setDraft,
      showToast,
      getActiveApiClient: () => apiRef.current,
      getActiveCredentials: () => ({
        origin: activeDeviceRef.current?.lastWorkingOrigin || activeDeviceRef.current?.origin || "",
        bearer: activeDeviceRef.current?.token || "",
        peer: activeDeviceRef.current?.peerToken || "",
        deviceId: "",
      }),
    }),
    [
      ready,
      copy,
      themePref,
      resolvedTheme,
      tokens,
      localePref,
      sessionView,
      notifMode,
      displayInfo,
      devices,
      activeDevice,
      activeTab,
      loadingBoot,
      authError,
      connectionState,
      liveMode,
      lastRttMs,
      sessions,
      bots,
      botFolders,
      sharedBotContacts,
      rooms,
      pendingQuestions,
      stats,
      mergedEngines,
      skills,
      capabilities,
      quotaTelemetry,
      appUpdateState,
      pinnedBotsCollapsed,
      collapsedFolderIds,
      expandedProjects,
      selectedSessionId,
      activeDetail,
      loadingDetail,
      loadingOlder,
      sending,
      stopping,
      workspace,
      pendingCitePath,
      pendingShareIntake,
      pendingDeepLinkPair,
      pendingDeepLinkBotShare,
      botShareDeliveries,
      toastText,
      setThemePref,
      setLocalePref,
      setSessionView,
      setNotifMode,
      togglePinnedBots,
      toggleBotFolder,
      toggleProjectGroup,
      refreshAll,
      searchSessionsServer,
      openSessionInternal,
      loadOlderTurns,
      closeActiveSession,
      openBotChat,
      openRoomChat,
      openSharedBotChat,
      sendMessage,
      stopActiveSession,
      getPermissionMode,
      setPermissionMode,
      renameSession,
      pinSession,
      archiveSession,
      answerQuestion,
      dismissQuestion,
      previewSharedBot,
      addSharedBot,
      pairDevice,
      switchDevice,
      removeDevice,
      reconnectNow,
      probeConnection,
      openWorkspace,
      closeWorkspace,
      consumePendingCitePath,
      consumePendingShareIntake,
      consumePendingDeepLinkPair,
      consumePendingDeepLinkBotShare,
      ensureBotShareDelivery,
      getDraft,
      setDraft,
      showToast,
    ]
  );

  return <AppStoreContext.Provider value={value}>{children}</AppStoreContext.Provider>;
}

export function useAppStore(): AppStoreValue {
  const ctx = useContext(AppStoreContext);
  if (!ctx) throw new Error("AppStoreProvider missing");
  return ctx;
}
