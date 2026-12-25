import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  BackHandler,
  Image,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from "react-native";
import { FlashList, type FlashListRef } from "@shopify/flash-list";
import {
  AlertTriangle,
  ArrowUp,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  MoreHorizontal,
  PanelRight,
  Paperclip,
  Pin,
  Plus,
  RotateCcw,
  Settings,
  Share2,
  ShieldCheck,
  Square,
  Users,
  X,
} from "lucide-react-native";
import {
  DESIGN_METRICS,
  matchInlineSlashTrigger,
  rankLocalSkills,
  resolveChatComposerState,
  resolveChatTopbarState,
  type ChatTopbarActionId,
  type ComposerRightControlId,
  type PermModeState,
  type SessionAttachment,
  type TimelineTurn,
} from "@localmcp/client-core";
import { BotAvatarCard } from "../components/BotAvatarCard";
import { DualRingGauge } from "../components/DualRingGauge";
import { MarkdownView } from "../components/MarkdownView";
import { VideoPlayerModal } from "../components/VideoPlayerModal";
import { WorkspaceDrawer } from "../components/WorkspaceDrawer";
import { LmcpBridge, type PickedFileResult } from "../native/bridge";
import { useAppStore } from "../state/AppStore";
import { parseExternalBotShareEnvelope, peekExternalBotShareDeliveryId } from "../utils/botShare";

interface PendingUploadItem {
  readonly localId: string;
  readonly localPath: string;
  readonly name: string;
  readonly mime: string;
  readonly size: number;
  readonly status: "uploading" | "done" | "error";
  readonly uploadedAttachment?: SessionAttachment;
}

function resolveAbsoluteMediaUrl(rawUrl: string, origin: string): string {
  const clean = String(rawUrl || "").trim();
  if (!clean) return "";
  if (/^https?:\/\//i.test(clean)) return clean;
  if (clean.startsWith("/") && origin) {
    return `${origin.replace(/\/+$/, "")}${clean}`;
  }
  return clean;
}

function buildSameOriginImageSource(
  absUrl: string,
  creds: { origin: string; bearer: string; peer: string; deviceId: string }
): { uri: string; headers?: Record<string, string> } {
  const cleanUrl = String(absUrl || "").trim();
  const cleanOrigin = String(creds.origin || "").trim().replace(/\/+$/, "");
  const isSameOrigin = Boolean(
    cleanOrigin && (cleanUrl === cleanOrigin || cleanUrl.startsWith(`${cleanOrigin}/`))
  );
  if (!isSameOrigin) return { uri: cleanUrl };
  const headers: Record<string, string> = {
    "X-LocalMCP-Client": "mobile-rn",
  };
  if (creds.bearer) headers.Authorization = `Bearer ${creds.bearer}`;
  if (creds.peer) headers["x-peer-token"] = creds.peer;
  if (creds.deviceId) headers["X-LocalMCP-Device"] = creds.deviceId;
  return { uri: cleanUrl, headers };
}

export function ChatScreen() {
  const {
    copy,
    tokens,
    activeDetail,
    bots,
    engines,
    skills,
    capabilities,
    quotaTelemetry,
    botShareDeliveries,
    ensureBotShareDelivery,
    loadingOlder,
    sending,
    stopping,
    workspace,
    openWorkspace,
    closeActiveSession,
    loadOlderTurns,
    sendMessage,
    stopActiveSession,
    getPermissionMode,
    setPermissionMode,
    pinSession,
    pendingCitePath,
    consumePendingCitePath,
    pendingShareIntake,
    consumePendingShareIntake,
    getDraft,
    setDraft: persistDraft,
    getActiveCredentials,
    showToast,
  } = useAppStore();

  const { width: screenWidth } = useWindowDimensions();
  const isNarrowPhone = screenWidth < 430;
  const sessionKey = activeDetail?.id || "";

  const [draft, setDraftState] = useState(() => (sessionKey ? getDraft(sessionKey) : ""));
  const [plusOpen, setPlusOpen] = useState(false);
  const [selectedSkills, setSelectedSkills] = useState<string[]>([]);
  const [selectedModel, setSelectedModel] = useState("");
  const [selectedEffort, setSelectedEffort] = useState("");
  const [selectedEngineOverride, setSelectedEngineOverride] = useState("");
  const [pendingUploads, setPendingUploads] = useState<PendingUploadItem[]>([]);
  const [expandedSteps, setExpandedSteps] = useState<Set<string>>(() => new Set());
  const [moreOpen, setMoreOpen] = useState(false);
  const [permOpen, setPermOpen] = useState(false);
  const [permState, setPermState] = useState<PermModeState | null>(null);
  const [modelOpen, setModelOpen] = useState(false);
  const [previewImgUrl, setPreviewImgUrl] = useState("");
  const [videoModal, setVideoModal] = useState<{ open: boolean; url: string; title: string }>({
    open: false,
    url: "",
    title: "",
  });

  const listRef = useRef<FlashListRef<TimelineTurn> | null>(null);
  const scrolledSessionRef = useRef("");
  const draftRef = useRef(draft);
  draftRef.current = draft;

  const setDraft = (next: string) => {
    setDraftState(next);
    if (sessionKey) persistDraft(sessionKey, next);
  };

  useEffect(() => {
    if (!sessionKey) return;
    setDraftState(getDraft(sessionKey));
    setSelectedModel("");
    setSelectedEffort("");
    setSelectedEngineOverride("");
  }, [sessionKey, getDraft]);

  useEffect(() => {
    if (pendingCitePath) {
      const p = consumePendingCitePath();
      if (p) setDraft(draftRef.current ? `${draftRef.current} @${p} ` : `@${p} `);
    }
  }, [pendingCitePath, consumePendingCitePath]); // eslint-disable-line react-hooks/exhaustive-deps

  const startChunkUpload = async (picked: PickedFileResult) => {
    if (!picked.ok || !picked.path) return;
    const creds = getActiveCredentials();
    const localId = `up_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const item: PendingUploadItem = {
      localId,
      localPath: picked.path,
      name: picked.name || "file",
      mime: picked.mime || "application/octet-stream",
      size: Number(picked.size || 0),
      status: "uploading",
    };
    setPendingUploads((prev) => [...prev, item]);
    const res = await LmcpBridge.uploadFileChunked({
      origin: creds.origin,
      bearerToken: creds.bearer,
      peerToken: creds.peer,
      deviceId: creds.deviceId,
      filePath: picked.path,
      fileName: item.name,
      mimeType: item.mime,
      sessionId: activeDetail?.id || "",
      cwd: activeDetail?.cwd || "",
    });
    if (res.ok) {
      const saved = (res.attachment ?? res) as Record<string, unknown>;
      const att: SessionAttachment = {
        id: saved.id ? String(saved.id) : undefined,
        name: String(saved.name || item.name),
        path: saved.path ? String(saved.path) : undefined,
        url: saved.url ? String(saved.url) : undefined,
        mime: String(saved.mime || saved.mimeType || item.mime),
        size: Number(saved.size || item.size),
        kind: String(saved.kind || (item.mime.startsWith("image/") ? "image" : item.mime.startsWith("video/") ? "video" : "file")),
      };
      setPendingUploads((prev) =>
        prev.map((x) => (x.localId === localId ? { ...x, status: "done", uploadedAttachment: att } : x))
      );
      showToast(copy.workbench.fileUploaded);
    } else {
      setPendingUploads((prev) => prev.map((x) => (x.localId === localId ? { ...x, status: "error" } : x)));
      showToast(copy.workbench.uploadFailed);
    }
  };

  useEffect(() => {
    if (!pendingShareIntake) return;
    const shared = consumePendingShareIntake();
    if (!shared) return;
    if (shared.text) {
      setDraft(draftRef.current ? `${draftRef.current}\n${shared.text}` : shared.text);
    }
    if (Array.isArray(shared.files)) {
      for (const f of shared.files) {
        if (f.ok && f.path) {
          void startChunkUpload(f);
        }
      }
    }
  }, [pendingShareIntake, consumePendingShareIntake]); // eslint-disable-line react-hooks/exhaustive-deps

  // Tiered Android Back key handling inside ChatScreen.
  useEffect(() => {
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      if (videoModal.open) {
        setVideoModal({ open: false, url: "", title: "" });
        return true;
      }
      if (previewImgUrl) {
        setPreviewImgUrl("");
        return true;
      }
      if (modelOpen) {
        setModelOpen(false);
        return true;
      }
      if (permOpen) {
        setPermOpen(false);
        return true;
      }
      if (moreOpen) {
        setMoreOpen(false);
        return true;
      }
      if (plusOpen) {
        setPlusOpen(false);
        return true;
      }
      if (workspace.open) {
        return false;
      }
      closeActiveSession();
      return true;
    });
    return () => sub.remove();
  }, [videoModal.open, previewImgUrl, modelOpen, permOpen, moreOpen, plusOpen, workspace.open, closeActiveSession]);

  const linkedBot = useMemo(
    () =>
      bots.find((b) => {
        if (b.botId === activeDetail?.botId) return true;
        const rtSid = String(b.runtime?.sessionId || "").trim();
        const rtEng = String(b.runtime?.engine || "").trim();
        if (!rtSid || !activeDetail?.id) return false;
        return rtSid === activeDetail.id || (Boolean(rtEng) && `${rtEng}:${rtSid}` === activeDetail.id);
      }) ?? null,
    [bots, activeDetail?.botId, activeDetail?.id]
  );

  useEffect(() => {
    if (!activeDetail?.id) {
      setPermState(null);
      return;
    }
    let cancelled = false;
    void getPermissionMode(activeDetail.id, activeDetail.engine || "").then((st) => {
      if (!cancelled) setPermState(st);
    });
    return () => {
      cancelled = true;
    };
  }, [activeDetail?.id, activeDetail?.engine, getPermissionMode]);

  const readyUploadedAttachments = useMemo(
    () =>
      pendingUploads
        .filter((u) => u.status === "done" && u.uploadedAttachment)
        .map((u) => u.uploadedAttachment!),
    [pendingUploads]
  );

  const handoffCandidates = useMemo(
    () =>
      engines
        .filter((e) => e.available !== false && e.engine !== activeDetail?.engine)
        .slice(0, 12)
        .map((e) => ({
          engine: e.engine,
          label: e.label || e.engine,
          ...(e.defaultModel ? { defaultModel: e.defaultModel } : {}),
        })),
    [engines, activeDetail?.engine]
  );

  const engineCatalog = useMemo(
    () => engines.find((e) => e.engine === (selectedEngineOverride || activeDetail?.engine)) ?? null,
    [engines, selectedEngineOverride, activeDetail?.engine]
  );

  const topbar = useMemo(
    () =>
      resolveChatTopbarState({
        detail: activeDetail,
        linkedBot,
        isPhoneViewport: true,
        rightPanelOpen: workspace.open,
        rightTab: workspace.tab,
        stopping,
        capabilities,
        subagents: activeDetail?.activeSubagents ?? [],
      }),
    [activeDetail, linkedBot, workspace.open, workspace.tab, stopping, capabilities]
  );

  const composer = useMemo(
    () =>
      resolveChatComposerState({
        detail: activeDetail,
        draft,
        capabilities,
        engines,
        openCombo: plusOpen ? "plus" : "",
        selectedSkills,
        attachments: readyUploadedAttachments,
        sending,
        stopping,
        hasActiveWorkspaceCwd: Boolean(activeDetail?.cwd),
        permMode: permState,
        selectedModel,
        selectedEffort,
        engineCatalog,
        handoffCandidates,
        quotaTelemetry,
      }),
    [
      activeDetail,
      draft,
      capabilities,
      engines,
      plusOpen,
      selectedSkills,
      readyUploadedAttachments,
      sending,
      stopping,
      permState,
      selectedModel,
      selectedEffort,
      engineCatalog,
      handoffCandidates,
      quotaTelemetry,
    ]
  );

  const inputDisabled =
    composer.mode === "readonly" ||
    composer.mode === "readonly-launchable" ||
    composer.mode === "agents-disabled";
  const slashMatch = useMemo(() => matchInlineSlashTrigger(draft), [draft]);
  const slashMatches = useMemo(
    () => (slashMatch?.triggerChar === "/" ? rankLocalSkills(skills, slashMatch.query).slice(0, 6) : []),
    [skills, slashMatch]
  );

  const turns = useMemo<readonly TimelineTurn[]>(() => activeDetail?.timeline ?? [], [activeDetail?.timeline]);

  useEffect(() => {
    if (!sessionKey || turns.length === 0) return;
    if (scrolledSessionRef.current === sessionKey) return;
    scrolledSessionRef.current = sessionKey;
    const timer = setTimeout(() => {
      try {
        listRef.current?.scrollToEnd({ animated: false });
      } catch {}
    }, 60);
    return () => clearTimeout(timer);
  }, [sessionKey, turns.length]);

  const handleTopbarAction = (id: ChatTopbarActionId) => {
    switch (id) {
      case "workspace":
        openWorkspace("files");
        break;
      case "subagents":
        openWorkspace("subagents");
        break;
      case "stop":
        void stopActiveSession();
        break;
      case "share":
        void LmcpBridge.copyToClipboard(activeDetail?.id || "");
        showToast(copy.session.sessionIdCopied);
        break;
      case "more-or-pin":
        setMoreOpen(true);
        break;
      default:
        setMoreOpen(true);
        break;
    }
  };

  const renderTopbarIcon = (actionId: ChatTopbarActionId) => {
    const desc = topbar.rightActions.find((a) => a.id === actionId);
    const color = desc?.active ? tokens.accentText : tokens.textPrimary;
    const size = 16;
    switch (actionId) {
      case "net-alert":
        return <AlertTriangle size={size} color={tokens.statusWaiting} strokeWidth={1.75} />;
      case "subagents":
        return <Users size={size} color={color} strokeWidth={1.75} />;
      case "share":
        return <Share2 size={size} color={color} strokeWidth={1.75} />;
      case "stop":
        return <Square size={14} color={tokens.statusError} strokeWidth={2} />;
      case "workspace":
        return <PanelRight size={size} color={color} strokeWidth={1.75} />;
      case "new-session":
        return <Plus size={size} color={color} strokeWidth={1.75} />;
      case "bot-edit":
        return <Settings size={size} color={color} strokeWidth={1.75} />;
      case "more-or-pin":
        return desc?.icon === "pin" ? (
          <Pin size={size} color={color} strokeWidth={1.75} />
        ) : (
          <MoreHorizontal size={size} color={color} strokeWidth={1.75} />
        );
    }
  };

  // On narrow phone widths (<430px), tuck secondary actions into the overflow menu so the title remains legible.
  const displayedRightActionIds = useMemo(() => {
    if (!isNarrowPhone) return topbar.visibleRightActionIds;
    const primary = topbar.visibleRightActionIds.filter(
      (id) => id === "net-alert" || id === "subagents" || id === "stop" || id === "workspace" || id === "more-or-pin"
    );
    return primary;
  }, [isNarrowPhone, topbar.visibleRightActionIds]);

  const handlePrimaryAction = async () => {
    if (inputDisabled) return;
    if (composer.primaryActionKind === "stop-hard" || composer.primaryActionKind === "stop-queue") {
      await stopActiveSession();
      return;
    }
    const readyAtts = pendingUploads
      .filter((u) => u.status === "done" && u.uploadedAttachment)
      .map((u) => u.uploadedAttachment!);
    const stillUploading = pendingUploads.some((u) => u.status === "uploading");
    if (stillUploading) {
      showToast(copy.workbench.fileUploading);
      return;
    }
    const sentDraft = draftRef.current;
    if (!sentDraft.trim() && readyAtts.length === 0) return;
    const ok = await sendMessage(sentDraft, {
      ...(selectedModel ? { model: selectedModel } : {}),
      ...(selectedEffort ? { effort: selectedEffort } : {}),
      ...(selectedEngineOverride ? { targetEngine: selectedEngineOverride } : {}),
      ...(selectedSkills.length ? { skills: selectedSkills } : {}),
      ...(readyAtts.length ? { attachments: readyAtts } : {}),
    });
    if (ok) {
      if (draftRef.current === sentDraft) setDraft("");
      setSelectedSkills([]);
      setPendingUploads([]);
      setPlusOpen(false);
    }
  };

  const openPermissionPicker = async () => {
    if (!activeDetail) return;
    setPermOpen(true);
    const st = await getPermissionMode(activeDetail.id, activeDetail.engine || "");
    setPermState(st);
  };

  const renderComposerRightControl = (id: ComposerRightControlId) => {
    switch (id) {
      case "dual-ring-quota":
        return (
          <DualRingGauge
            key={id}
            quota={quotaTelemetry}
            tokens={tokens}
            onPress={() => {
              const ctxText = quotaTelemetry?.ctxPct !== null && quotaTelemetry?.ctxPct !== undefined ? `${quotaTelemetry.ctxPct}%` : "--";
              const qText = quotaTelemetry?.quotaPct !== null && quotaTelemetry?.quotaPct !== undefined ? `${quotaTelemetry.quotaPct}%` : "--";
              showToast(`${copy.workbench.ringContextLabel}: ${ctxText} · ${copy.workbench.ringQuotaLabel}: ${qText}`);
            }}
          />
        );
      case "perm-shield":
        return (
          <Pressable
            key={id}
            style={[styles.ctrlBtn, { borderColor: tokens.border, backgroundColor: tokens.bgSecondary }]}
            onPress={() => void openPermissionPicker()}
          >
            <ShieldCheck size={15} color={tokens.accentText} strokeWidth={1.75} />
          </Pressable>
        );
      case "draft-engine":
        return null;
      case "model-pill":
        return (
          <Pressable
            key={id}
            onPress={() => setModelOpen(true)}
            style={[styles.modelPill, { borderColor: tokens.border, backgroundColor: tokens.bgSecondary }]}
          >
            <Text style={[styles.modelText, { color: tokens.textPrimary }]} numberOfLines={1}>
              {selectedModel || composer.modelDisplayText || selectedEngineOverride || activeDetail?.engine || ""}
            </Text>
          </Pressable>
        );
      case "primary-action": {
        const isStop = composer.primaryActionKind === "stop-hard" || composer.primaryActionKind === "stop-queue";
        return (
          <Pressable
            key={id}
            disabled={!isStop && inputDisabled}
            accessibilityLabel={isStop ? copy.session.stop : copy.session.send}
            onPress={() => void handlePrimaryAction()}
            style={[
              styles.sendBtn,
              {
                backgroundColor: isStop ? tokens.statusError : tokens.accent,
                opacity: !isStop && inputDisabled ? 0.45 : 1,
              },
            ]}
          >
            {isStop ? (
              <Square size={14} color={tokens.accentForeground} strokeWidth={2} />
            ) : (
              <ArrowUp size={17} color={tokens.accentForeground} strokeWidth={2.2} />
            )}
          </Pressable>
        );
      }
    }
  };

  const renderTurn = ({ item, index }: { item: TimelineTurn; index: number }) => {
    const isUser = item.kind === "user";
    if (item.kind === "process_group" || item.kind === "tool_group") {
      const key = `${item.seq ?? index}`;
      const expanded = expandedSteps.has(key);
      const rawSteps = Array.isArray(item.steps)
        ? (item.steps as readonly Record<string, unknown>[])
        : Array.isArray(item.tools)
          ? (item.tools as readonly Record<string, unknown>[])
          : [];
      const latestSum = item.latestSummary as { text?: string } | undefined;
      const summaryLine = String(latestSum?.text || item.text || "").trim();
      const stepCount = Number(item.stepCount ?? item.count ?? rawSteps.length) || 0;
      const durationMs = Number(item.durationMs ?? 0) || 0;
      const isRunningGroup = Boolean(item.active);
      const isFailedGroup = Boolean(item.unrecoveredError);
      const stateLabel = isRunningGroup
        ? copy.session.processRunning
        : isFailedGroup
          ? copy.session.processFailed
          : copy.session.processCompleted;
      const durationText =
        durationMs >= 1000 ? `${copy.session.processTookPrefix}${(durationMs / 1000).toFixed(1)}s` : "";
      const metaSummary = [
        stateLabel,
        stepCount > 0 ? `${stepCount} ${copy.session.processStepUnit}` : "",
        durationText,
      ]
        .filter(Boolean)
        .join(" · ");
      return (
        <Pressable
          onPress={() =>
            setExpandedSteps((prev) => {
              const next = new Set(prev);
              if (next.has(key)) next.delete(key);
              else next.add(key);
              return next;
            })
          }
          style={[styles.toolCard, { backgroundColor: tokens.bgSecondary, borderColor: tokens.border }]}
        >
          <View style={styles.toolHeader}>
            {expanded ? (
              <ChevronDown size={13} color={tokens.textSecondary} />
            ) : (
              <ChevronRight size={13} color={tokens.textSecondary} />
            )}
            <Text style={[styles.toolText, { color: tokens.textSecondary }]} numberOfLines={1}>
              {`${expanded ? copy.session.collapseSteps : copy.session.expandSteps} · ${metaSummary}`}
            </Text>
          </View>
          {expanded && rawSteps.length > 0 ? (
            <View style={{ gap: 4, paddingTop: 2 }}>
              {rawSteps.slice(0, 32).map((step, sIdx) => {
                const title = String(step.headline || step.title || step.toolName || step.name || step.stepKind || "");
                const detailLine = String(step.preview || step.outputPreview || step.text || "").trim();
                const stColor = step.status === "error" ? tokens.statusError : step.status === "running" ? tokens.statusRunning : tokens.textSecondary;
                return (
                  <View key={`st_${sIdx}`} style={{ flexDirection: "row", alignItems: "flex-start", gap: 6 }}>
                    <View style={{ width: 5, height: 5, borderRadius: 2, marginTop: 6, backgroundColor: stColor }} />
                    <View style={{ flex: 1, minWidth: 0 }}>
                      {title ? (
                        <Text style={[styles.toolText, { color: tokens.textPrimary }]} numberOfLines={1}>
                          {title}
                        </Text>
                      ) : null}
                      {detailLine ? (
                        <Text style={[styles.toolText, { color: tokens.textSecondary }]} numberOfLines={3}>
                          {detailLine}
                        </Text>
                      ) : null}
                    </View>
                  </View>
                );
              })}
            </View>
          ) : (
            <Text style={[styles.toolText, { color: tokens.textPrimary }]} numberOfLines={expanded ? 40 : 2}>
              {summaryLine || stateLabel}
            </Text>
          )}
        </Pressable>
      );
    }

    const creds = getActiveCredentials();
    const rawText = String(item.text || "");
    const shareLinkedBotId = String(linkedBot?.botId || activeDetail?.botId || "").trim();
    const shareMap = shareLinkedBotId ? botShareDeliveries.get(shareLinkedBotId) ?? null : null;
    const peekedDeliveryId = isUser && rawText.startsWith("[EXTERNAL_BOT_SHARE ")
      ? peekExternalBotShareDeliveryId(rawText)
      : "";
    if (isUser && shareLinkedBotId && peekedDeliveryId && (!shareMap || !shareMap.has(peekedDeliveryId))) {
      void ensureBotShareDelivery(shareLinkedBotId, peekedDeliveryId);
    }
    const botShareParsed = isUser && rawText.startsWith("[EXTERNAL_BOT_SHARE ")
      ? parseExternalBotShareEnvelope(rawText, shareMap)
      : { matched: false, verified: false, text: rawText };
    const displayText = botShareParsed.matched ? botShareParsed.text : rawText;
    const shareChannelLabel =
      botShareParsed.channel === "mcp"
        ? copy.workbench.rooms.botShareChannelMcp
        : botShareParsed.channel === "contact"
          ? copy.workbench.rooms.botShareChannelContact
          : copy.workbench.rooms.botShareChannelHttps;
    return (
      <View
        style={[
          styles.bubble,
          isUser
            ? [styles.userBubble, { backgroundColor: tokens.accentSoftBg, borderColor: tokens.accentBorder }]
            : [styles.assistantBubble, { backgroundColor: tokens.bgPanel, borderColor: tokens.border }],
        ]}
      >
        {botShareParsed.matched && botShareParsed.verified ? (
          <View style={[styles.shareRouteBar, { borderColor: tokens.accentBorder, backgroundColor: tokens.bgSecondary }]}>
            <Text style={[styles.shareRouteBadge, { color: tokens.accentText }]}>
              {copy.workbench.rooms.botShareExternalInbound}
            </Text>
            <Text style={[styles.toolText, { color: tokens.textPrimary, flex: 1 }]} numberOfLines={1}>
              {`${botShareParsed.senderLabel || copy.workbench.rooms.sharedBotBadge} -> ${linkedBot?.name || activeDetail?.title || copy.workbench.rooms.sharedBotBadge}`}
            </Text>
            <Text style={[styles.toolText, { color: tokens.textSecondary }]}>
              {botShareParsed.shareRevoked
                ? copy.workbench.rooms.botShareRevoked
                : botShareParsed.shareExpired
                  ? copy.workbench.rooms.botShareExpired
                  : shareChannelLabel}
            </Text>
          </View>
        ) : null}
        <MarkdownView
          text={displayText}
          tokens={tokens}
          copyLabel={copy.session.copyCode}
          codeLabel={copy.workbench.attachmentKindCode}
          untrustedExternal={activeDetail?.runtimeKind === "external" && !isUser}
          untrustedNoticeText={copy.workbench.rooms.sharedBotLocalOnlyHint}
          onCopied={() => showToast(copy.session.titleCopied)}
          onOpenFileRef={(filePath) => openWorkspace("files", filePath)}
        />
        {item._optimisticStatus === "failed" ? (
          <Text style={[styles.optErrText, { color: tokens.statusError }]}>
            {item._optimisticError || copy.session.sendFailed}
          </Text>
        ) : null}
        {Array.isArray(item.attachments) && item.attachments.length > 0 ? (
          <View style={styles.attRow}>
            {item.attachments.map((att, i) => {
              const absUrl = resolveAbsoluteMediaUrl(att.url || att.previewUrl || "", creds.origin);
              const isVid = Boolean(att.isVideo || att.kind === "video");
              const isImg = att.kind === "image" || String(att.mime || "").startsWith("image/");
              return (
                <Pressable
                  key={att.id || `${i}`}
                  onPress={() => {
                    if (!absUrl) return;
                    if (isVid) {
                      setVideoModal({ open: true, url: absUrl, title: att.name });
                    } else if (isImg) {
                      setPreviewImgUrl(absUrl);
                    } else {
                      void LmcpBridge.downloadToDownloads(absUrl, att.name, creds.bearer, creds.peer, creds.deviceId, creds.origin).then((ok) => {
                        showToast(ok ? copy.workbench.filesDownload : copy.workbench.errorGeneric);
                      });
                    }
                  }}
                  style={[styles.attChip, { borderColor: tokens.border, backgroundColor: tokens.bgApp }]}
                >
                  {isImg && absUrl ? (
                    <Image source={buildSameOriginImageSource(absUrl, creds)} style={styles.attThumb} />
                  ) : (
                    <Download size={12} color={tokens.textSecondary} />
                  )}
                  <Text style={[styles.attText, { color: tokens.textPrimary }]} numberOfLines={1}>
                    {att.name}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        ) : null}
      </View>
    );
  };

  const statusColor =
    topbar.leftSlots.statusPillKind === "running"
      ? tokens.statusRunning
      : topbar.leftSlots.statusPillKind === "waiting"
        ? tokens.statusWaiting
        : topbar.leftSlots.statusPillKind === "error"
          ? tokens.statusError
          : tokens.textSecondary;

  return (
    <View style={[styles.root, { backgroundColor: tokens.bgApp }]}>
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        {/* 1:1 contract topbar matching chat-chrome.ts */}
        <View style={[styles.topbar, { backgroundColor: tokens.bgPanel, borderBottomColor: tokens.border }]}>
          <Pressable
            onPress={closeActiveSession}
            accessibilityLabel={copy.nav.backToList}
            style={[styles.iconBtn, { borderColor: tokens.border, backgroundColor: tokens.bgSecondary }]}
          >
            <ChevronLeft size={18} color={tokens.textPrimary} strokeWidth={2} />
          </Pressable>
          {topbar.leftSlots.showBotAvatar ? (
            <BotAvatarCard
              name={topbar.leftSlots.title}
              botId={topbar.leftSlots.botId}
              size={28}
              tokens={tokens}
            />
          ) : null}
          <View style={styles.titleBlock}>
            <Text style={[styles.titleText, { color: tokens.textPrimary }]} numberOfLines={1}>
              {topbar.leftSlots.title || copy.session.untitled}
            </Text>
            <View style={styles.subtitleRow}>
              <Text style={[styles.subtitleText, { color: tokens.textSecondary }]} numberOfLines={1}>
                {topbar.leftSlots.engine}
              </Text>
              {topbar.leftSlots.showStatusPill ? (
                <View style={[styles.statusDot, { backgroundColor: statusColor }]} />
              ) : null}
              {topbar.leftSlots.shortCwd ? (
                <Text style={[styles.subtitleText, { color: tokens.textSecondary }]} numberOfLines={1}>
                  {topbar.leftSlots.shortCwd}
                </Text>
              ) : null}
            </View>
          </View>
          <View style={styles.topbarActions}>
            {displayedRightActionIds.map((id) => {
              const desc = topbar.rightActions.find((a) => a.id === id);
              const showBadge = Boolean(desc?.badgeText);
              return (
                <Pressable
                  key={id}
                  onPress={() => handleTopbarAction(id)}
                  style={[
                    showBadge ? styles.iconBadgeBtn : styles.iconBtn,
                    {
                      borderColor: desc?.active ? tokens.accentBorder : tokens.border,
                      backgroundColor: desc?.active ? tokens.accentSoftBg : tokens.bgSecondary,
                    },
                  ]}
                >
                  {renderTopbarIcon(id)}
                  {showBadge ? (
                    <Text style={[styles.badgeInline, { color: tokens.accentText }]}>{desc?.badgeText}</Text>
                  ) : null}
                </Pressable>
              );
            })}
          </View>
        </View>

        <FlashList
          ref={listRef}
          data={turns}
          keyExtractor={(item, idx) => `${item.seq ?? idx}_${item.clientMsgId ?? item.kind}`}
          renderItem={renderTurn}
          getItemType={(item) => item.kind}
          contentContainerStyle={styles.timeline}
          ListHeaderComponent={
            activeDetail?.hasOlder ? (
              <Pressable
                onPress={() => void loadOlderTurns()}
                disabled={loadingOlder}
                style={[styles.olderBtn, { borderColor: tokens.border, backgroundColor: tokens.bgSecondary }]}
              >
                {loadingOlder ? (
                  <ActivityIndicator size="small" color={tokens.accentText} />
                ) : (
                  <Text style={[styles.toolText, { color: tokens.accentText }]}>
                    {copy.session.loadOlderTurns.replace("{count}", String(activeDetail.olderCount ?? 0))}
                  </Text>
                )}
              </Pressable>
            ) : null
          }
        />

        {slashMatches.length > 0 ? (
          <ScrollView
            style={[styles.slashMenu, { backgroundColor: tokens.bgOverlay, borderColor: tokens.border }]}
            keyboardShouldPersistTaps="handled"
          >
            {slashMatches.map((sk) => (
              <Pressable
                key={sk.name}
                onPress={() => {
                  setSelectedSkills((prev) => (prev.includes(sk.name) ? prev : [...prev, sk.name]));
                  if (slashMatch) {
                    setDraft(draft.slice(0, slashMatch.triggerIndex).trimEnd());
                  }
                }}
                style={[styles.slashItem, { borderBottomColor: tokens.border }]}
              >
                <Text style={[styles.slashName, { color: tokens.accentText }]}>{`/${sk.name}`}</Text>
                <Text style={[styles.slashDesc, { color: tokens.textSecondary }]} numberOfLines={1}>
                  {sk.description || ""}
                </Text>
              </Pressable>
            ))}
          </ScrollView>
        ) : null}

        {plusOpen ? (
          <View style={[styles.plusMenu, { backgroundColor: tokens.bgOverlay, borderColor: tokens.border }]}>
            {composer.plusButton.menuOrder.map((menuId) => {
              const label =
                menuId === "upload-file"
                  ? copy.workbench.plusUploadFile
                  : menuId === "take-photo"
                    ? copy.workbench.plusTakePhoto
                    : menuId === "mention-file"
                      ? copy.workbench.plusMentionFile
                      : menuId === "skills"
                        ? copy.workbench.plusSkills
                        : copy.workbench.plusSaveEnvSecret;
              return (
                <Pressable
                  key={menuId}
                  onPress={() => {
                    setPlusOpen(false);
                    if (menuId === "mention-file") openWorkspace("files");
                    else if (menuId === "skills") setDraft(draft ? `${draft} /` : "/");
                    else if (menuId === "upload-file") {
                      void LmcpBridge.pickFile().then((res) => void startChunkUpload(res));
                    } else if (menuId === "take-photo") {
                      void LmcpBridge.capturePhoto().then((res) => void startChunkUpload(res));
                    } else showToast(label);
                  }}
                  style={[styles.plusMenuItem, { borderBottomColor: tokens.border }]}
                >
                  <Text style={[styles.plusMenuText, { color: tokens.textPrimary }]}>{label}</Text>
                </Pressable>
              );
            })}
          </View>
        ) : null}

        {/* Attached skill chips & pending binary chunk uploads tray */}
        {selectedSkills.length > 0 || pendingUploads.length > 0 ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={[styles.tray, { backgroundColor: tokens.bgPanel, borderTopColor: tokens.border }]} contentContainerStyle={styles.trayContent}>
            {selectedSkills.map((sk) => (
              <Pressable
                key={`sk_${sk}`}
                onPress={() => setSelectedSkills((prev) => prev.filter((x) => x !== sk))}
                style={[styles.trayChip, { borderColor: tokens.accentBorder, backgroundColor: tokens.accentSoftBg }]}
              >
                <Text style={[styles.attText, { color: tokens.accentText }]}>{`/${sk}`}</Text>
                <X size={12} color={tokens.accentText} />
              </Pressable>
            ))}
            {pendingUploads.map((up) => (
              <View key={up.localId} style={[styles.trayChip, { borderColor: up.status === "error" ? tokens.statusError : tokens.border, backgroundColor: tokens.bgApp }]}>
                <Paperclip size={12} color={tokens.textSecondary} />
                <Text style={[styles.attText, { color: tokens.textPrimary }]} numberOfLines={1}>
                  {up.name}
                </Text>
                {up.status === "uploading" ? <ActivityIndicator size="small" color={tokens.accentText} /> : null}
                {up.status === "error" ? (
                  <Pressable onPress={() => {
                    setPendingUploads((prev) => prev.filter((x) => x.localId !== up.localId));
                    void startChunkUpload({ ok: true, path: up.localPath, name: up.name, mime: up.mime, size: up.size });
                  }}>
                    <RotateCcw size={13} color={tokens.accentText} />
                  </Pressable>
                ) : null}
                <Pressable onPress={() => setPendingUploads((prev) => prev.filter((x) => x.localId !== up.localId))}>
                  <X size={12} color={tokens.textSecondary} />
                </Pressable>
              </View>
            ))}
          </ScrollView>
        ) : null}

        {/* Two-row composer matching chat-chrome.ts contract */}
        <View style={[styles.composer, { backgroundColor: tokens.bgPanel, borderTopColor: tokens.border }]}>
          <TextInput
            value={draft}
            editable={!inputDisabled}
            onChangeText={setDraft}
            multiline
            placeholder={
              composer.mode === "readonly" || composer.mode === "readonly-launchable"
                ? copy.session.readOnlyHint
                : composer.mode === "agents-disabled"
                  ? copy.session.agentsDisabledHint
                  : copy.session.inputPlaceholder
            }
            placeholderTextColor={tokens.textSecondary}
            style={[styles.input, { color: tokens.textPrimary, opacity: inputDisabled ? 0.6 : 1 }]}
          />
          <View style={styles.composerRow2}>
            <Pressable
              disabled={inputDisabled}
              onPress={() => setPlusOpen((v) => !v)}
              style={[
                styles.ctrlBtn,
                {
                  borderColor: composer.plusButton.isOpen ? tokens.accentBorder : tokens.border,
                  backgroundColor: composer.plusButton.isOpen ? tokens.accentSoftBg : tokens.bgSecondary,
                },
              ]}
            >
              {composer.plusButton.icon === "close" ? (
                <X size={16} color={tokens.accentText} strokeWidth={2} />
              ) : (
                <Plus size={16} color={tokens.textPrimary} strokeWidth={2} />
              )}
              {composer.plusButton.hasGoldDot || pendingUploads.length > 0 ? (
                <View style={[styles.goldDot, { backgroundColor: tokens.accentBorder }]} />
              ) : null}
            </Pressable>
            <View style={styles.flex} />
            <View style={styles.rightControls}>
              {composer.visibleRightControlIds.map((id) => renderComposerRightControl(id))}
            </View>
          </View>
        </View>
      </KeyboardAvoidingView>

      {/* Overflow menu (tucked actions on narrow phones + pin) */}
      <Modal visible={moreOpen} animationType="fade" transparent onRequestClose={() => setMoreOpen(false)}>
        <Pressable style={styles.modalBackdrop} onPress={() => setMoreOpen(false)}>
          <View style={[styles.modalCard, { backgroundColor: tokens.bgPanel, borderColor: tokens.border }]}>
            <Pressable
              onPress={() => {
                setMoreOpen(false);
                void LmcpBridge.copyToClipboard(activeDetail?.id || "");
                showToast(copy.session.sessionIdCopied);
              }}
              style={[styles.menuRow, { borderColor: tokens.border }]}
            >
              <Share2 size={15} color={tokens.textPrimary} />
              <Text style={[styles.menuText, { color: tokens.textPrimary }]}>{copy.session.copySessionId}</Text>
            </Pressable>
            {activeDetail ? (
              <Pressable
                onPress={() => {
                  setMoreOpen(false);
                  void pinSession(activeDetail.id, activeDetail.pinScope ? "" : "global");
                }}
                style={[styles.menuRow, { borderColor: tokens.border }]}
              >
                <Pin size={15} color={tokens.accentText} />
                <Text style={[styles.menuText, { color: tokens.textPrimary }]}>
                  {activeDetail.pinScope ? copy.session.unpin : copy.session.pinGlobal}
                </Text>
              </Pressable>
            ) : null}
            <Pressable
              onPress={() => {
                setMoreOpen(false);
                openWorkspace("git");
              }}
              style={[styles.menuRow, { borderColor: tokens.border }]}
            >
              <PanelRight size={15} color={tokens.textPrimary} />
              <Text style={[styles.menuText, { color: tokens.textPrimary }]}>{copy.workbench.tabDiff}</Text>
            </Pressable>
          </View>
        </Pressable>
      </Modal>

      {/* Permission mode picker */}
      <Modal visible={permOpen} animationType="fade" transparent onRequestClose={() => setPermOpen(false)}>
        <Pressable style={styles.modalBackdrop} onPress={() => setPermOpen(false)}>
          <View style={[styles.modalCard, { backgroundColor: tokens.bgPanel, borderColor: tokens.border }]}>
            <Text style={[styles.modalTitle, { color: tokens.textPrimary }]}>{copy.session.permissionTitle}</Text>
            {permState && permState.options.length > 0 ? (
              permState.options.map((opt) => {
                const active = opt.id === permState.mode;
                return (
                  <Pressable
                    key={opt.id}
                    onPress={() => {
                      if (!activeDetail) return;
                      void setPermissionMode(activeDetail.id, activeDetail.engine || "", opt.id).then((ok) => {
                        if (ok) {
                          setPermState({ ...permState, mode: opt.id });
                          setPermOpen(false);
                        }
                      });
                    }}
                    style={[styles.menuRow, { borderColor: active ? tokens.accentBorder : tokens.border }]}
                  >
                    <Text style={[styles.menuText, { color: active ? tokens.accentText : tokens.textPrimary }]}>
                      {opt.label || opt.id}
                    </Text>
                  </Pressable>
                );
              })
            ) : (
              <Text style={[styles.toolText, { color: tokens.textSecondary }]}>
                {copy.workbench.rooms.botPermissionsUnavailable}
              </Text>
            )}
          </View>
        </Pressable>
      </Modal>

      {/* Model / Effort / Engine picker */}
      <Modal visible={modelOpen} animationType="fade" transparent onRequestClose={() => setModelOpen(false)}>
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { backgroundColor: tokens.bgPanel, borderColor: tokens.border, maxHeight: "75%" }]}>
            <View style={styles.modalHeader}>
              <Text style={[styles.modalTitle, { color: tokens.textPrimary }]}>{copy.session.modelLabel}</Text>
              <Pressable onPress={() => setModelOpen(false)}><X size={18} color={tokens.textPrimary} /></Pressable>
            </View>
            <ScrollView contentContainerStyle={{ gap: 8 }}>
              <View style={styles.chipWrap}>
                {composer.modelFamilies.map((fam) => {
                  const active = selectedModel ? selectedModel === fam.id : fam.isActive;
                  return (
                    <Pressable
                      key={fam.id}
                      onPress={() => setSelectedModel(fam.id)}
                      style={[styles.filterChip, { borderColor: active ? tokens.accentBorder : tokens.border, backgroundColor: active ? tokens.accentSoftBg : tokens.bgApp }]}
                    >
                      <Text style={[styles.toolText, { color: active ? tokens.accentText : tokens.textPrimary }]}>{fam.label}</Text>
                    </Pressable>
                  );
                })}
              </View>
              {engineCatalog?.efforts && engineCatalog.efforts.length > 0 ? (
                <>
                  <Text style={[styles.toolText, { color: tokens.textSecondary }]}>{copy.session.effortLabel}</Text>
                  <View style={styles.chipWrap}>
                    {engineCatalog.efforts.map((eff) => {
                      const active = selectedEffort === eff;
                      const label = (copy.session.effortLabels as Record<string, string>)[eff] || eff;
                      return (
                        <Pressable
                          key={eff}
                          onPress={() => setSelectedEffort(eff)}
                          style={[styles.filterChip, { borderColor: active ? tokens.accentBorder : tokens.border, backgroundColor: active ? tokens.accentSoftBg : tokens.bgApp }]}
                        >
                          <Text style={[styles.toolText, { color: active ? tokens.accentText : tokens.textPrimary }]}>{label}</Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </>
              ) : null}
              <Text style={[styles.toolText, { color: tokens.textSecondary }]}>{copy.workbench.rooms.botSwitchEngineBtn}</Text>
              <View style={styles.chipWrap}>
                {engines.filter((e) => e.available !== false).slice(0, 12).map((eng) => {
                  const active = (selectedEngineOverride || activeDetail?.engine) === eng.engine;
                  return (
                    <Pressable
                      key={eng.engine}
                      onPress={() => {
                        setSelectedEngineOverride(eng.engine);
                        setSelectedModel("");
                      }}
                      style={[styles.filterChip, { borderColor: active ? tokens.accentBorder : tokens.border, backgroundColor: active ? tokens.accentSoftBg : tokens.bgApp }]}
                    >
                      <Text style={[styles.toolText, { color: active ? tokens.accentText : tokens.textPrimary }]}>{eng.label || eng.engine}</Text>
                    </Pressable>
                  );
                })}
              </View>
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* Inline image preview modal */}
      <Modal visible={Boolean(previewImgUrl)} animationType="fade" transparent onRequestClose={() => setPreviewImgUrl("")}>
        <Pressable style={styles.modalBackdrop} onPress={() => setPreviewImgUrl("")}>
          {previewImgUrl ? (
            <Image
              source={buildSameOriginImageSource(previewImgUrl, getActiveCredentials())}
              style={styles.fullImage}
              resizeMode="contain"
            />
          ) : null}
        </Pressable>
      </Modal>

      {/* Prewarmed offline right workspace drawer */}
      <WorkspaceDrawer mounted />

      <VideoPlayerModal
        visible={videoModal.open}
        sourceUri={videoModal.url}
        title={videoModal.title}
        onClose={() => setVideoModal({ open: false, url: "", title: "" })}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  flex: {
    flex: 1,
  },
  topbar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 7,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  iconBtn: {
    width: 30,
    height: 30,
    borderRadius: 3,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  iconBadgeBtn: {
    height: 30,
    paddingHorizontal: 6,
    borderRadius: 3,
    borderWidth: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 3,
  },
  badgeInline: {
    fontSize: 13,
    fontFamily: "ChakraPetch-Bold",
  },
  titleBlock: {
    flex: 1,
    minWidth: 92,
  },
  titleText: {
    fontSize: 14,
    fontFamily: "ChakraPetch-Bold",
  },
  subtitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  subtitleText: {
    fontSize: DESIGN_METRICS.minFontSizePx,
    flexShrink: 1,
  },
  statusDot: {
    width: 7,
    height: 7,
    borderRadius: 2,
  },
  topbarActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
  },
  timeline: {
    paddingHorizontal: 10,
    paddingVertical: 10,
  },
  olderBtn: {
    alignSelf: "center",
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderWidth: 1,
    borderRadius: 3,
    marginBottom: 8,
  },
  bubble: {
    borderWidth: 1,
    borderRadius: 3,
    padding: 10,
    marginBottom: 8,
  },
  userBubble: {
    marginLeft: 28,
  },
  assistantBubble: {
    marginRight: 16,
  },
  optErrText: {
    fontSize: DESIGN_METRICS.minFontSizePx,
    marginTop: 4,
  },
  toolCard: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 3,
    paddingHorizontal: 10,
    paddingVertical: 7,
    marginBottom: 6,
    gap: 3,
  },
  toolHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  toolText: {
    fontSize: DESIGN_METRICS.minFontSizePx,
  },
  attRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
    marginTop: 6,
  },
  attChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderWidth: 1,
    borderRadius: 3,
  },
  attThumb: {
    width: 24,
    height: 24,
    borderRadius: 2,
  },
  attText: {
    fontSize: DESIGN_METRICS.minFontSizePx,
    maxWidth: 140,
  },
  slashMenu: {
    maxHeight: 200,
    borderTopWidth: 1,
    borderBottomWidth: 1,
  },
  slashItem: {
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  slashName: {
    fontSize: DESIGN_METRICS.minFontSizePx,
    fontFamily: "ChakraPetch-Bold",
  },
  slashDesc: {
    fontSize: DESIGN_METRICS.minFontSizePx,
  },
  plusMenu: {
    borderTopWidth: 1,
  },
  plusMenuItem: {
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  plusMenuText: {
    fontSize: 14,
    fontFamily: "ChakraPetch-Medium",
  },
  tray: {
    maxHeight: 44,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  trayContent: {
    alignItems: "center",
    paddingHorizontal: 10,
    gap: 6,
  },
  trayChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 8,
    height: 28,
    borderWidth: 1,
    borderRadius: 3,
  },
  composer: {
    paddingHorizontal: 10,
    paddingTop: 8,
    paddingBottom: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  input: {
    minHeight: 38,
    maxHeight: 110,
    fontSize: 14,
    padding: 0,
  },
  composerRow2: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  ctrlBtn: {
    width: 32,
    height: 32,
    borderRadius: 3,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    position: "relative",
  },
  goldDot: {
    position: "absolute",
    top: 3,
    right: 3,
    width: 6,
    height: 6,
    borderRadius: 2,
  },
  rightControls: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  modelPill: {
    height: 32,
    maxWidth: 128,
    paddingHorizontal: 8,
    borderRadius: 3,
    borderWidth: 1,
    justifyContent: "center",
  },
  modelText: {
    fontSize: DESIGN_METRICS.minFontSizePx,
    fontFamily: "ChakraPetch-SemiBold",
  },
  sendBtn: {
    width: 32,
    height: 32,
    borderRadius: 3,
    alignItems: "center",
    justifyContent: "center",
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.7)",
    justifyContent: "center",
    padding: 16,
  },
  modalCard: {
    borderWidth: 1,
    borderRadius: 3,
    padding: 14,
    gap: 10,
  },
  modalHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  modalTitle: {
    fontSize: 15,
    fontFamily: "ChakraPetch-Bold",
  },
  chipWrap: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
  },
  filterChip: {
    paddingHorizontal: 9,
    paddingVertical: 6,
    borderWidth: 1,
    borderRadius: 3,
  },
  menuRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  menuText: {
    fontSize: 14,
    fontFamily: "ChakraPetch-Medium",
  },
  fullImage: {
    width: "100%",
    height: "80%",
  },
  shareRouteBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 8,
    paddingVertical: 4,
    marginBottom: 6,
    borderWidth: 1,
    borderRadius: 3,
  },
  shareRouteBadge: {
    fontSize: DESIGN_METRICS.minFontSizePx,
    fontFamily: "ChakraPetch-Bold",
  },
});
