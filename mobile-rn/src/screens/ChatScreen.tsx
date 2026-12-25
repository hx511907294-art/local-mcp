import React, { useEffect, useMemo, useState } from "react";
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { FlashList } from "@shopify/flash-list";
import {
  AlertTriangle,
  ArrowUp,
  ChevronLeft,
  MoreHorizontal,
  PanelRight,
  Pin,
  Plus,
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
  type TimelineTurn,
} from "@localmcp/client-core";
import { BotAvatarCard } from "../components/BotAvatarCard";
import { DualRingGauge } from "../components/DualRingGauge";
import { MarkdownView } from "../components/MarkdownView";
import { VideoPlayerModal } from "../components/VideoPlayerModal";
import { WorkspaceDrawer } from "../components/WorkspaceDrawer";
import { LmcpBridge } from "../native/bridge";
import { useAppStore } from "../state/AppStore";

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
    sending,
    stopping,
    workspace,
    openWorkspace,
    closeActiveSession,
    sendMessage,
    stopActiveSession,
    pendingCitePath,
    consumePendingCitePath,
    showToast,
  } = useAppStore();

  const [draft, setDraft] = useState("");
  const [plusOpen, setPlusOpen] = useState(false);
  const [selectedSkills, setSelectedSkills] = useState<string[]>([]);
  const [selectedModel, setSelectedModel] = useState("");
  const [videoModal, setVideoModal] = useState<{ open: boolean; url: string; title: string }>({
    open: false,
    url: "",
    title: "",
  });

  useEffect(() => {
    if (pendingCitePath) {
      const p = consumePendingCitePath();
      if (p) setDraft((prev) => (prev ? `${prev} @${p} ` : `@${p} `));
    }
  }, [pendingCitePath, consumePendingCitePath]);

  const linkedBot = useMemo(
    () =>
      bots.find(
        (b) => b.botId === activeDetail?.botId || b.runtime?.sessionId === activeDetail?.id
      ) ?? null,
    [bots, activeDetail?.botId, activeDetail?.id]
  );

  const engineCatalog = useMemo(
    () => engines.find((e) => e.engine === activeDetail?.engine) ?? null,
    [engines, activeDetail?.engine]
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
        sending,
        stopping,
        hasActiveWorkspaceCwd: Boolean(activeDetail?.cwd),
        selectedModel,
        engineCatalog,
        quotaTelemetry,
      }),
    [
      activeDetail,
      draft,
      capabilities,
      engines,
      plusOpen,
      selectedSkills,
      sending,
      stopping,
      selectedModel,
      engineCatalog,
      quotaTelemetry,
    ]
  );

  const slashMatch = useMemo(() => matchInlineSlashTrigger(draft), [draft]);
  const slashMatches = useMemo(
    () => (slashMatch ? rankLocalSkills(skills, slashMatch.query).slice(0, 6) : []),
    [skills, slashMatch]
  );

  const turns = useMemo<readonly TimelineTurn[]>(() => activeDetail?.timeline ?? [], [activeDetail?.timeline]);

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
      default:
        showToast(copy.workbench.rooms.connectCopied);
        break;
    }
  };

  const renderTopbarIcon = (actionId: ChatTopbarActionId) => {
    const desc = topbar.rightActions.find((a) => a.id === actionId);
    const color = desc?.active ? tokens.accent : tokens.textPrimary;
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

  const handlePrimaryAction = async () => {
    if (composer.primaryActionKind === "stop-hard" || composer.primaryActionKind === "stop-queue") {
      await stopActiveSession();
      return;
    }
    if (!draft.trim()) return;
    const ok = await sendMessage(draft, {
      ...(selectedModel ? { model: selectedModel } : {}),
      ...(selectedSkills.length ? { skills: selectedSkills } : {}),
    });
    if (ok) {
      setDraft("");
      setSelectedSkills([]);
      setPlusOpen(false);
    }
  };

  const renderComposerRightControl = (id: ComposerRightControlId) => {
    switch (id) {
      case "dual-ring-quota":
        return <DualRingGauge key={id} quota={quotaTelemetry} tokens={tokens} onPress={() => showToast(copy.workbench.quotaLabel)} />;
      case "perm-shield":
        return (
          <Pressable
            key={id}
            style={[styles.ctrlBtn, { borderColor: tokens.border, backgroundColor: tokens.bgSecondary }]}
            onPress={() => showToast(copy.session.permissionTitle)}
          >
            <ShieldCheck size={15} color={tokens.accent} strokeWidth={1.75} />
          </Pressable>
        );
      case "draft-engine":
        return null;
      case "model-pill":
        return (
          <Pressable
            key={id}
            onPress={() => {
              const families = composer.modelFamilies;
              if (families.length === 0) return;
              const curIdx = families.findIndex((f) => f.isActive || f.id === selectedModel);
              const next = families[(curIdx + 1) % families.length];
              if (next) setSelectedModel(next.id);
            }}
            style={[styles.modelPill, { borderColor: tokens.border, backgroundColor: tokens.bgSecondary }]}
          >
            <Text style={[styles.modelText, { color: tokens.textPrimary }]} numberOfLines={1}>
              {composer.modelDisplayText || activeDetail?.engine || ""}
            </Text>
          </Pressable>
        );
      case "primary-action": {
        const isStop = composer.primaryActionKind === "stop-hard" || composer.primaryActionKind === "stop-queue";
        return (
          <Pressable
            key={id}
            accessibilityLabel={isStop ? copy.session.stop : copy.session.send}
            onPress={() => void handlePrimaryAction()}
            style={[
              styles.sendBtn,
              {
                backgroundColor: isStop ? tokens.statusError : tokens.accent,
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

  const renderTurn = ({ item }: { item: TimelineTurn }) => {
    const isUser = item.kind === "user";
    if (item.kind === "process_group" || item.kind === "tool_group") {
      return (
        <View style={[styles.toolCard, { backgroundColor: tokens.bgSecondary, borderColor: tokens.border }]}>
          <Text style={[styles.toolText, { color: tokens.textSecondary }]} numberOfLines={2}>
            {item.text || copy.session.processCompleted}
          </Text>
        </View>
      );
    }
    return (
      <View
        style={[
          styles.bubble,
          isUser
            ? [styles.userBubble, { backgroundColor: tokens.accentSoftBg, borderColor: tokens.accent }]
            : [styles.assistantBubble, { backgroundColor: tokens.bgPanel, borderColor: tokens.border }],
        ]}
      >
        <MarkdownView
          text={String(item.text || "")}
          tokens={tokens}
          copyLabel={copy.session.copyCode}
          onCopied={() => showToast(copy.session.titleCopied)}
        />
        {Array.isArray(item.attachments) && item.attachments.length > 0 ? (
          <View style={styles.attRow}>
            {item.attachments.map((att, i) => (
              <Pressable
                key={att.id || `${i}`}
                onPress={() => {
                  if (att.isVideo || att.kind === "video") {
                    if (att.url) setVideoModal({ open: true, url: att.url, title: att.name });
                  }
                }}
                style={[styles.attChip, { borderColor: tokens.border, backgroundColor: tokens.bgApp }]}
              >
                <Text style={[styles.attText, { color: tokens.textPrimary }]} numberOfLines={1}>
                  {att.name}
                </Text>
              </Pressable>
            ))}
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
              size={30}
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
            {topbar.visibleRightActionIds.map((id) => {
              const desc = topbar.rightActions.find((a) => a.id === id);
              const showBadge = Boolean(desc?.badgeText);
              return (
                <Pressable
                  key={id}
                  onPress={() => handleTopbarAction(id)}
                  style={[
                    showBadge ? styles.iconBadgeBtn : styles.iconBtn,
                    {
                      borderColor: desc?.active ? tokens.accent : tokens.border,
                      backgroundColor: desc?.active ? tokens.accentSoftBg : tokens.bgSecondary,
                    },
                  ]}
                >
                  {renderTopbarIcon(id)}
                  {showBadge ? (
                    <Text style={[styles.badgeInline, { color: tokens.accent }]}>{desc?.badgeText}</Text>
                  ) : null}
                </Pressable>
              );
            })}
          </View>
        </View>

        <FlashList
          data={turns}
          keyExtractor={(item, idx) => `${item.seq ?? idx}_${item.clientMsgId ?? item.kind}`}
          renderItem={renderTurn}
          getItemType={(item) => item.kind}
          contentContainerStyle={styles.timeline}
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
                  setDraft("");
                }}
                style={[styles.slashItem, { borderBottomColor: tokens.border }]}
              >
                <Text style={[styles.slashName, { color: tokens.accent }]}>{`/${sk.name}`}</Text>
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
                    else if (menuId === "skills") setDraft("/");
                    else if (menuId === "upload-file") void LmcpBridge.pickFile();
                    else if (menuId === "take-photo") void LmcpBridge.capturePhoto();
                    else showToast(label);
                  }}
                  style={[styles.plusMenuItem, { borderBottomColor: tokens.border }]}
                >
                  <Text style={[styles.plusMenuText, { color: tokens.textPrimary }]}>{label}</Text>
                </Pressable>
              );
            })}
          </View>
        ) : null}

        {/* Two-row composer matching chat-chrome.ts contract */}
        <View style={[styles.composer, { backgroundColor: tokens.bgPanel, borderTopColor: tokens.border }]}>
          <TextInput
            value={draft}
            onChangeText={setDraft}
            multiline
            placeholder={copy.session.inputPlaceholder}
            placeholderTextColor={tokens.textSecondary}
            style={[styles.input, { color: tokens.textPrimary }]}
          />
          <View style={styles.composerRow2}>
            <Pressable
              onPress={() => setPlusOpen((v) => !v)}
              style={[
                styles.ctrlBtn,
                {
                  borderColor: composer.plusButton.isOpen ? tokens.accent : tokens.border,
                  backgroundColor: composer.plusButton.isOpen ? tokens.accentSoftBg : tokens.bgSecondary,
                },
              ]}
            >
              {composer.plusButton.icon === "close" ? (
                <X size={16} color={tokens.accent} strokeWidth={2} />
              ) : (
                <Plus size={16} color={tokens.textPrimary} strokeWidth={2} />
              )}
              {composer.plusButton.hasGoldDot ? (
                <View style={[styles.goldDot, { backgroundColor: tokens.accent }]} />
              ) : null}
            </Pressable>
            <View style={styles.flex} />
            <View style={styles.rightControls}>
              {composer.visibleRightControlIds.map((id) => renderComposerRightControl(id))}
            </View>
          </View>
        </View>
      </KeyboardAvoidingView>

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
    gap: 6,
    paddingHorizontal: 8,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  iconBtn: {
    width: 28,
    height: 30,
    borderRadius: 3,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  iconBadgeBtn: {
    height: 30,
    paddingHorizontal: 5,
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
    minWidth: 0,
  },
  titleText: {
    fontSize: 14,
    fontFamily: "ChakraPetch-Bold",
  },
  subtitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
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
  toolCard: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 3,
    paddingHorizontal: 10,
    paddingVertical: 7,
    marginBottom: 6,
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
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderWidth: 1,
    borderRadius: 3,
  },
  attText: {
    fontSize: DESIGN_METRICS.minFontSizePx,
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
});
