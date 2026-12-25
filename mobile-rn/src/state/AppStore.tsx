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
  type BotFolder,
  type BotRecord,
  type ClientCapabilities,
  type DeviceRecord,
  type EngineCatalogEntry,
  type LocalSkillEntry,
  type MobileTabId,
  type NotificationMode,
  type PendingAskQuestion,
  type QuotaTelemetry,
  type ResolvedThemeMode,
  type RoomSummary,
  type SessionDeltaPayload,
  type SessionDetail,
  type SessionStats,
  type SessionSummary,
  type SessionViewMode,
  type SharedBotContact,
  type ThemePaletteTokens,
  type ThemePreference,
  type UiCopy,
  type UiLocalePreference,
} from "@localmcp/client-core";
import { LmcpBridge, buildWorkspaceCopyDict, lmcpEventEmitter, type DisplayInfo } from "../native/bridge";

export interface WorkspaceDrawerState {
  readonly open: boolean;
  readonly tab: "files" | "git" | "shell" | "subagents";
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
  readonly pinnedBotsCollapsed: boolean;
  readonly collapsedFolderIds: ReadonlySet<string>;
  readonly expandedProjects: ReadonlyMap<string, boolean>;
  readonly selectedSessionId: string;
  readonly activeDetail: SessionDetail | null;
  readonly loadingDetail: boolean;
  readonly sending: boolean;
  readonly stopping: boolean;
  readonly workspace: WorkspaceDrawerState;
  readonly pendingCitePath: string;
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
  readonly openSession: (sessionId: string) => Promise<void>;
  readonly closeActiveSession: () => void;
  readonly openBotChat: (bot: BotRecord) => Promise<void>;
  readonly sendMessage: (text: string, opts?: { model?: string; effort?: string; skills?: readonly string[] }) => Promise<boolean>;
  readonly stopActiveSession: () => Promise<void>;
  readonly pairDevice: (rawInput: string, rawSecret?: string) => Promise<{ ok: boolean; error?: string }>;
  readonly switchDevice: (deviceId: string) => Promise<void>;
  readonly removeDevice: (deviceId: string) => Promise<void>;
  readonly openWorkspace: (tab?: WorkspaceDrawerState["tab"]) => void;
  readonly closeWorkspace: () => void;
  readonly consumePendingCitePath: () => string;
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

  const [loadingBoot, setLoadingBoot] = useState(false);
  const [authError, setAuthError] = useState("");
  const [connectionState, setConnectionState] = useState<"idle" | "connecting" | "online" | "error">("idle");
  const [sessions, setSessions] = useState<readonly SessionSummary[]>([]);
  const [bots, setBots] = useState<readonly BotRecord[]>([]);
  const [botFolders, setBotFolders] = useState<readonly BotFolder[]>([]);
  const [sharedBotContacts, setSharedBotContacts] = useState<readonly SharedBotContact[]>([]);
  const [rooms, setRooms] = useState<readonly RoomSummary[]>([]);
  const [pendingQuestions, setPendingQuestions] = useState<readonly PendingAskQuestion[]>([]);
  const [stats, setStats] = useState<SessionStats | null>(null);
  const [engines, setEngines] = useState<readonly EngineCatalogEntry[]>([]);
  const [skills, setSkills] = useState<readonly LocalSkillEntry[]>([]);
  const [capabilities, setCapabilities] = useState<ClientCapabilities>(DEFAULT_CAPS);
  const [quotaTelemetry, setQuotaTelemetry] = useState<QuotaTelemetry | null>(null);

  const [pinnedBotsCollapsed, setPinnedBotsCollapsed] = useState(false);
  const [collapsedFolderIds, setCollapsedFolderIds] = useState<ReadonlySet<string>>(() => new Set());
  const [expandedProjects, setExpandedProjects] = useState<ReadonlyMap<string, boolean>>(() => new Map());

  const [selectedSessionId, setSelectedSessionId] = useState("");
  const [activeDetail, setActiveDetail] = useState<SessionDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [workspace, setWorkspace] = useState<WorkspaceDrawerState>({ open: false, tab: "files" });
  const [pendingCitePath, setPendingCitePath] = useState("");
  const [toastText, setToastText] = useState("");

  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const apiRef = useRef<LmcpApiClient | null>(null);
  const liveRef = useRef<LmcpLiveTransport | null>(null);
  const activeDeviceRef = useRef<DeviceRecord | null>(null);
  const selectedSessionRef = useRef("");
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

  activeDeviceRef.current = activeDevice;
  selectedSessionRef.current = selectedSessionId;

  const showToast = useCallback((text: string) => {
    setToastText(text);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToastText(""), 2400);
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
    if (Array.isArray(payload.sessions)) {
      setSessions(payload.sessions as SessionSummary[]);
    }
    if (Array.isArray(payload.bots)) {
      setBots(payload.bots as BotRecord[]);
    }
    if (Array.isArray(payload.botFolders)) {
      setBotFolders(payload.botFolders as BotFolder[]);
    }
    if (Array.isArray(payload.rooms)) {
      setRooms(payload.rooms as RoomSummary[]);
    }
    if (Array.isArray(payload.engines)) {
      setEngines(payload.engines as EngineCatalogEntry[]);
    }
    if (payload.stats && typeof payload.stats === "object") {
      setStats(payload.stats as SessionStats);
    }
    if (payload.capabilities && typeof payload.capabilities === "object") {
      setCapabilities(payload.capabilities as ClientCapabilities);
    }
    if (payload.detail && typeof payload.detail === "object") {
      setActiveDetail(payload.detail as SessionDetail);
    }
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
      void client.requestJson<QuotaTelemetry>("/api/ui/quota").then((res) => {
        if (res.ok && res.data) setQuotaTelemetry(res.data);
      });
      setLoadingBoot(false);
    },
    [applyBootData, copy.auth.sessionExpired]
  );

  const wireDeviceClient = useCallback(
    (device: DeviceRecord | null) => {
      liveRef.current?.stop();
      liveRef.current = null;
      apiRef.current = null;
      if (!device) {
        setConnectionState("idle");
        LmcpBridge.setActiveWorkspaceSession("", "", "", "");
        return;
      }
      const origin = device.lastWorkingOrigin || device.origin;
      const client = new LmcpApiClient({
        baseOrigin: origin,
        bearerToken: device.token || "",
        peerToken: device.peerToken || "",
        targetDeviceId: "",
        clientName: "android-rn",
        onTokenRenewed: (newTok) => {
          void LmcpBridge.updateRenewedToken(device.deviceId, newTok);
          LmcpBridge.setActiveWorkspaceSession(origin, newTok, device.peerToken || "", device.deviceId);
          setDevices((prev) =>
            prev.map((d) => (d.deviceId === device.deviceId ? { ...d, token: newTok } : d))
          );
        },
      });
      apiRef.current = client;
      LmcpBridge.setActiveWorkspaceSession(origin, device.token || "", device.peerToken || "", "");

      const live = new LmcpLiveTransport({
        origin,
        bearerToken: device.token || "",
        wsFactory: (url, protocols) => new WebSocket(url, protocols) as unknown as never,
        ticketProvider: async () => {
          const res = await client.issueWsTicket();
          return res.ok && res.data?.ticket ? res.data.ticket : "";
        },
        onAuthRevoked: () => {
          setAuthError(copy.auth.sessionExpired);
          setConnectionState("error");
        },
        onModeChange: (mode) => {
          if (mode === "ws" || mode === "sse") setConnectionState("online");
        },
        onEvent: (evt) => {
          pendingJobsRef.current.push(() => {
            if (!evt || typeof evt !== "object") return;
            const kind = String(evt.type || "");
            if (kind === "sessions_updated" || kind === "bots_updated") {
              void refreshAll(false);
              return;
            }
            if (kind === "session_delta" && evt.sessionId === selectedSessionRef.current) {
              setActiveDetail((prev) => {
                if (!prev) return prev;
                const applied = applySessionDeltaPure(
                  prev,
                  evt as unknown as SessionDeltaPayload
                );
                return applied.detail;
              });
            }
          });
          coalescerRef.current.schedule();
        },
      });
      liveRef.current = live;
      live.start();
    },
    [copy.auth.sessionExpired, refreshAll]
  );

  // Dual-read lossless OTA migration at cold launch
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [snapshot, disp] = await Promise.all([
        LmcpBridge.readDualStoreSnapshot(),
        LmcpBridge.getDisplayInfo(),
      ]);
      if (cancelled) return;
      setDisplayInfo(disp);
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
      for (const dev of migrated.devices) {
        void LmcpBridge.upsertDevice(JSON.stringify(dev), dev.deviceId === migrated.activeDeviceId);
      }
      setReady(true);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Prewarm offline workspace WebView immediately once ready or theme/locale updates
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
    });
  }, [ready, resolvedTheme, copy, workspace.open, workspace.tab, activeDetail?.cwd, activeDetail?.activeSubagents]);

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
  }, [ready, activeDevice?.deviceId, activeDevice?.origin]); // eslint-disable-line react-hooks/exhaustive-deps

  // Subscribe to native workspace drawer events
  useEffect(() => {
    if (!lmcpEventEmitter) return;
    const subs = [
      lmcpEventEmitter.addListener("lmcpWorkspaceClose", () => {
        setWorkspace((prev) => ({ ...prev, open: false }));
      }),
      lmcpEventEmitter.addListener("lmcpWorkspaceCiteFile", (filePath: unknown) => {
        setPendingCitePath(String(filePath || ""));
        setWorkspace((prev) => ({ ...prev, open: false }));
      }),
      lmcpEventEmitter.addListener("lmcpWorkspaceOpenSubagent", (sid: unknown) => {
        const cleanSid = String(sid || "");
        if (cleanSid) {
          setWorkspace((prev) => ({ ...prev, open: false }));
          void openSessionInternal(cleanSid);
        }
      }),
    ];
    return () => {
      subs.forEach((s) => s.remove());
    };
  });

  const openSessionInternal = useCallback(async (sessionId: string) => {
    const client = apiRef.current;
    if (!client || !sessionId) return;
    setSelectedSessionId(sessionId);
    setLoadingDetail(true);
    liveRef.current?.updateSubscription({ sessionId });
    const res = await client.fetchSessionDetail(sessionId, { limit: 120, force: true });
    if (res.ok && res.data?.session) {
      setActiveDetail(res.data.session);
    } else if (res.ok && res.data) {
      setActiveDetail(res.data as unknown as SessionDetail);
    }
    setLoadingDetail(false);
  }, []);

  const openBotChat = useCallback(
    async (bot: BotRecord) => {
      const boundSessionId = bot.runtime?.sessionId;
      if (boundSessionId) {
        await openSessionInternal(boundSessionId);
        return;
      }
      const draftId = `__bot_draft__:${bot.botId}`;
      setSelectedSessionId(draftId);
      setActiveDetail({
        id: draftId,
        engine: bot.defaultEngine || bot.runtime?.engine || "codex",
        title: bot.name || bot.botId,
        botId: bot.botId,
        cwd: bot.defaultCwd || "",
        runtimeKind: bot.runtimeKind,
        status: "ready",
        timeline: [],
      });
    },
    [openSessionInternal]
  );

  const closeActiveSession = useCallback(() => {
    setSelectedSessionId("");
    setActiveDetail(null);
    setWorkspace((prev) => ({ ...prev, open: false }));
    liveRef.current?.updateSubscription({ sessionId: "" });
  }, []);

  const sendMessage = useCallback(
    async (text: string, opts?: { model?: string; effort?: string; skills?: readonly string[] }) => {
      const client = apiRef.current;
      const detail = activeDetail;
      const clean = text.trim();
      if (!client || !detail || !clean) return false;
      setSending(true);
      const clientMsgId = `rn_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
      const res = await client.sendSessionMessage(
        detail.id,
        {
          text: clean,
          clientMsgId,
          ...(opts?.model ? { model: opts.model } : {}),
          ...(opts?.effort ? { effort: opts.effort } : {}),
          ...(opts?.skills?.length ? { skills: opts.skills } : {}),
        },
        { idempotencyKey: clientMsgId }
      );
      setSending(false);
      if (!res.ok) {
        showToast(copy.session.sendFailed);
        return false;
      }
      await openSessionInternal(String((res.data?.sessionId as string) || detail.id));
      return true;
    },
    [activeDetail, copy.session.sendFailed, openSessionInternal, showToast]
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

  const pairDevice = useCallback(
    async (rawInput: string, rawSecret = ""): Promise<{ ok: boolean; error?: string }> => {
      const parsed = parsePairInput(rawInput);
      const origin = parsed.origin || normalizeEndpointOrigin(rawInput);
      const token = (rawSecret || parsed.secretOrToken || "").trim();
      if (!origin) return { ok: false, error: copy.workbench.rooms.connectInvalidInput };
      const tempClient = new LmcpApiClient({
        baseOrigin: origin,
        bearerToken: token,
        clientName: "android-rn",
      });
      if (token) {
        const loginRes = await tempClient.requestJson<{ readonly token?: string; readonly deviceId?: string; readonly name?: string }>(
          "/api/ui/login",
          { method: "POST", body: JSON.stringify({ secret: token }) }
        );
        if (!loginRes.ok && loginRes.status === 401) {
          // Allow direct bearer token fallback if server uses session bearer directly
          const bootCheck = await tempClient.fetchBoot({ limit: 5, force: true });
          if (!bootCheck.ok) {
            return { ok: false, error: copy.auth.invalidKey };
          }
        }
        const effectiveToken = (loginRes.ok && loginRes.data?.token) || token;
        const deviceId = parsed.deviceId || (loginRes.ok && loginRes.data?.deviceId) || origin;
        const rec: DeviceRecord = {
          deviceId,
          id: deviceId,
          alias: (loginRes.ok && loginRes.data?.name) || deviceId,
          origin,
          token: effectiveToken,
          lastActiveAt: Date.now(),
        };
        await LmcpBridge.upsertDevice(JSON.stringify(rec), true);
        setDevices((prev) => {
          const next = [rec, ...prev.filter((d) => d.deviceId !== rec.deviceId)];
          syncMirror(themePref, localePref, sessionView, notifMode, next, rec.deviceId);
          return next;
        });
        setActiveDeviceId(rec.deviceId);
        showToast(copy.workbench.rooms.connectPairSuccess);
        return { ok: true };
      }
      const bootRes = await tempClient.fetchBoot({ limit: 5, force: true });
      if (!bootRes.ok) return { ok: false, error: copy.workbench.rooms.connectNeedKeyHint };
      const deviceId = parsed.deviceId || origin;
      const rec: DeviceRecord = {
        deviceId,
        id: deviceId,
        alias: deviceId,
        origin,
        token: "",
        lastActiveAt: Date.now(),
      };
      await LmcpBridge.upsertDevice(JSON.stringify(rec), true);
      setDevices((prev) => {
        const next = [rec, ...prev.filter((d) => d.deviceId !== rec.deviceId)];
        syncMirror(themePref, localePref, sessionView, notifMode, next, rec.deviceId);
        return next;
      });
      setActiveDeviceId(rec.deviceId);
      return { ok: true };
    },
    [copy.auth.invalidKey, copy.workbench.rooms, localePref, notifMode, sessionView, showToast, syncMirror, themePref]
  );

  const switchDevice = useCallback(
    async (deviceId: string) => {
      await LmcpBridge.selectDevice(deviceId);
      setActiveDeviceId(deviceId);
      setSelectedSessionId("");
      setActiveDetail(null);
      syncMirror(themePref, localePref, sessionView, notifMode, devices, deviceId);
    },
    [devices, localePref, notifMode, sessionView, syncMirror, themePref]
  );

  const removeDevice = useCallback(
    async (deviceId: string) => {
      await LmcpBridge.removeDevice(deviceId);
      setDevices((prev) => {
        const next = prev.filter((d) => d.deviceId !== deviceId);
        const nextActive = activeDeviceId === deviceId ? next[0]?.deviceId || "" : activeDeviceId;
        setActiveDeviceId(nextActive);
        syncMirror(themePref, localePref, sessionView, notifMode, next, nextActive);
        return next;
      });
      showToast(copy.workbench.rooms.connectDeviceRemoved);
    },
    [activeDeviceId, copy.workbench.rooms.connectDeviceRemoved, localePref, notifMode, sessionView, showToast, syncMirror, themePref]
  );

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

  const openWorkspace = useCallback((tab: WorkspaceDrawerState["tab"] = "files") => {
    const startMs = Date.now();
    setWorkspace({ open: true, tab });
    LmcpBridge.logBenchmark("WORKSPACE_OPEN_REQ", `tab=${tab} t=${startMs}`);
  }, []);

  const closeWorkspace = useCallback(() => {
    setWorkspace((prev) => ({ ...prev, open: false }));
  }, []);

  const consumePendingCitePath = useCallback(() => {
    const val = pendingCitePath;
    if (val) setPendingCitePath("");
    return val;
  }, [pendingCitePath]);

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
      sessions,
      bots,
      botFolders,
      sharedBotContacts,
      rooms,
      pendingQuestions,
      stats,
      engines,
      skills,
      capabilities,
      quotaTelemetry,
      pinnedBotsCollapsed,
      collapsedFolderIds,
      expandedProjects,
      selectedSessionId,
      activeDetail,
      loadingDetail,
      sending,
      stopping,
      workspace,
      pendingCitePath,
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
      openSession: openSessionInternal,
      closeActiveSession,
      openBotChat,
      sendMessage,
      stopActiveSession,
      pairDevice,
      switchDevice,
      removeDevice,
      openWorkspace,
      closeWorkspace,
      consumePendingCitePath,
      showToast,
      getActiveApiClient: () => apiRef.current,
      getActiveCredentials: () => ({
        origin: activeDeviceRef.current?.lastWorkingOrigin || activeDeviceRef.current?.origin || "",
        bearer: activeDeviceRef.current?.token || "",
        peer: activeDeviceRef.current?.peerToken || "",
        deviceId: activeDeviceRef.current?.deviceId || "",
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
      sessions,
      bots,
      botFolders,
      sharedBotContacts,
      rooms,
      pendingQuestions,
      stats,
      engines,
      skills,
      capabilities,
      quotaTelemetry,
      pinnedBotsCollapsed,
      collapsedFolderIds,
      expandedProjects,
      selectedSessionId,
      activeDetail,
      loadingDetail,
      sending,
      stopping,
      workspace,
      pendingCitePath,
      toastText,
      setThemePref,
      setLocalePref,
      setSessionView,
      setNotifMode,
      togglePinnedBots,
      toggleBotFolder,
      toggleProjectGroup,
      refreshAll,
      openSessionInternal,
      closeActiveSession,
      openBotChat,
      sendMessage,
      stopActiveSession,
      pairDevice,
      switchDevice,
      removeDevice,
      openWorkspace,
      closeWorkspace,
      consumePendingCitePath,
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
