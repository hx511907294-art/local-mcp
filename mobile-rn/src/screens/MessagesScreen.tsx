import React, { useEffect, useMemo, useState } from "react";
import {
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { FlashList } from "@shopify/flash-list";
import {
  Archive,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Edit3,
  Folder,
  MessageSquare,
  MoreHorizontal,
  Pin,
  Search,
  SlidersHorizontal,
  Sparkles,
  X,
} from "lucide-react-native";
import {
  DESIGN_METRICS,
  orchestrateHomeSessionList,
  type OrchestratedSessionRow,
  type RoomSummary,
  type SessionSummary,
  type SharedBotContact,
  type SidebarBotFolderSection,
  type SidebarBotRow,
  type StatusFilter,
} from "@localmcp/client-core";
import { BotAvatarCard } from "../components/BotAvatarCard";
import { LmcpBridge } from "../native/bridge";
import { useAppStore } from "../state/AppStore";

type FeedItem =
  | { readonly key: string; readonly kind: "pinned_header"; readonly total: number; readonly pending: number; readonly collapsed: boolean }
  | { readonly key: string; readonly kind: "bot_folder"; readonly folder: SidebarBotFolderSection }
  | { readonly key: string; readonly kind: "bot_row"; readonly botRow: SidebarBotRow; readonly indented: boolean }
  | { readonly key: string; readonly kind: "section_header"; readonly label: string; readonly count: number }
  | { readonly key: string; readonly kind: "shared_bot"; readonly contact: SharedBotContact }
  | { readonly key: string; readonly kind: "room"; readonly room: RoomSummary }
  | { readonly key: string; readonly kind: "project_header"; readonly groupKey: string; readonly title: string; readonly total: number; readonly isOpen: boolean; readonly isPinned: boolean }
  | { readonly key: string; readonly kind: "session"; readonly row: OrchestratedSessionRow }
  | { readonly key: string; readonly kind: "empty"; readonly label: string };

export function MessagesScreen() {
  const {
    copy,
    tokens,
    sessions,
    bots,
    botFolders,
    sharedBotContacts,
    rooms,
    pendingQuestions,
    stats,
    engines,
    sessionView,
    setSessionView,
    loadingBoot,
    refreshAll,
    searchSessionsServer,
    pinnedBotsCollapsed,
    togglePinnedBots,
    collapsedFolderIds,
    toggleBotFolder,
    expandedProjects,
    toggleProjectGroup,
    openSession,
    openBotChat,
    openRoomChat,
    openSharedBotChat,
    renameSession,
    pinSession,
    archiveSession,
    answerQuestion,
    dismissQuestion,
    selectedSessionId,
    activeDevice,
    connectionState,
    showToast,
  } = useAppStore();

  const [searchQuery, setSearchQuery] = useState("");
  const [serverSearchQuery, setServerSearchQuery] = useState("");
  const [serverSearchResults, setServerSearchResults] = useState<readonly SessionSummary[] | null>(null);
  const [runningOnly, setRunningOnly] = useState(false);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("");
  const [engineFilters, setEngineFilters] = useState<string[]>([]);
  const [showArchived, setShowArchived] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const [questionsOpen, setQuestionsOpen] = useState(false);
  const [answerDrafts, setAnswerDrafts] = useState<Record<string, string>>({});

  const [batchMode, setBatchMode] = useState(false);
  const [selectedBatchIds, setSelectedBatchIds] = useState<Set<string>>(() => new Set());
  const [hiddenIds, setHiddenIds] = useState<Set<string>>(() => new Set());

  const [menuSession, setMenuSession] = useState<SessionSummary | null>(null);
  const [renameTarget, setRenameTarget] = useState<SessionSummary | null>(null);
  const [renameText, setRenameText] = useState("");

  // Debounced server-side ?q= search so message body FTS matches are never dropped locally.
  useEffect(() => {
    const clean = searchQuery.trim();
    if (!clean) {
      setServerSearchQuery("");
      setServerSearchResults(null);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      void searchSessionsServer(clean).then((res) => {
        if (!cancelled) {
          setServerSearchQuery(clean);
          setServerSearchResults(res);
        }
      });
    }, 260);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [searchQuery, searchSessionsServer]);

  const effectiveFolders = useMemo(
    () =>
      botFolders.map((f) => ({
        ...f,
        collapsed: collapsedFolderIds.has(f.id),
      })),
    [botFolders, collapsedFolderIds]
  );

  const serverSearchActive = Boolean(
    searchQuery.trim() && serverSearchResults !== null && serverSearchQuery === searchQuery.trim()
  );
  const effectiveSessions = serverSearchActive && serverSearchResults ? serverSearchResults : sessions;

  const model = useMemo(
    () =>
      orchestrateHomeSessionList({
        sessions: effectiveSessions,
        bots,
        botFolders: effectiveFolders,
        pinnedBotsCollapsed,
        sharedBotContacts,
        rooms,
        roomsEnabled: true,
        pendingQuestions,
        stats,
        searchQuery,
        serverSearchActive,
        runningOnly,
        statusFilter,
        engineFilters,
        showArchived,
        hiddenSessionIds: hiddenIds,
        sessionView,
        selectedSessionId,
        expandedProjects,
        projectsDefaultCollapsed: false,
        visibleProjectGroupLimit: 60,
        visibleRecentLimit: 250,
        isPhoneViewport: true,
        batchMode,
        selectedBatchIds,
      }),
    [
      effectiveSessions,
      bots,
      effectiveFolders,
      pinnedBotsCollapsed,
      sharedBotContacts,
      rooms,
      pendingQuestions,
      stats,
      searchQuery,
      serverSearchActive,
      runningOnly,
      statusFilter,
      engineFilters,
      showArchived,
      hiddenIds,
      sessionView,
      selectedSessionId,
      expandedProjects,
      batchMode,
      selectedBatchIds,
    ]
  );

  const feedItems = useMemo<FeedItem[]>(() => {
    const out: FeedItem[] = [];
    // Orca-style collapsible Pinned Bots section pinned to the very top of Messages home.
    if (model.pinnedBotsSection.visible) {
      out.push({
        key: "pinned_bots_header",
        kind: "pinned_header",
        total: model.pinnedBotsSection.totalBotCount,
        pending: model.pinnedBotsSection.pendingCount,
        collapsed: model.pinnedBotsSection.collapsed,
      });
      if (!model.pinnedBotsSection.collapsed) {
        for (const folder of model.pinnedBotsSection.folders) {
          out.push({
            key: `bfolder_${folder.id}`,
            kind: "bot_folder",
            folder,
          });
          if (!folder.collapsed) {
            for (const botRow of folder.bots) {
              out.push({
                key: `bot_${botRow.botId}`,
                kind: "bot_row",
                botRow,
                indented: true,
              });
            }
          }
        }
        for (const botRow of model.pinnedBotsSection.unfiledBots) {
          out.push({
            key: `bot_unfiled_${botRow.botId}`,
            kind: "bot_row",
            botRow,
            indented: false,
          });
        }
      }
    }

    if (model.sharedBotsSection.visible && model.sharedBotsSection.contacts.length > 0) {
      out.push({
        key: "shared_bots_header",
        kind: "section_header",
        label: copy.workbench.rooms.contactsSharedBotsTag,
        count: model.sharedBotsSection.contacts.length,
      });
      for (const contact of model.sharedBotsSection.contacts) {
        out.push({
          key: `sbot_${contact.contactId || contact.remoteBotId || contact.name || ""}`,
          kind: "shared_bot",
          contact,
        });
      }
    }

    if (model.roomsSection.visible && model.roomsSection.rooms.length > 0) {
      out.push({
        key: "rooms_header",
        kind: "section_header",
        label: copy.workbench.rooms.roomsSectionTag,
        count: model.roomsSection.rooms.length,
      });
      for (const room of model.roomsSection.rooms) {
        out.push({ key: `room_${room.id}`, kind: "room", room });
      }
    }

    if (model.globalPinnedSection) {
      const gp = model.globalPinnedSection;
      out.push({
        key: `proj_${gp.key}`,
        kind: "project_header",
        groupKey: gp.key,
        title: copy.session.pinnedSection,
        total: gp.effectiveTotal,
        isOpen: gp.isOpen,
        isPinned: true,
      });
      if (gp.isOpen) {
        for (const row of gp.items) {
          out.push({ key: `gp_${row.id}`, kind: "session", row });
        }
      }
    }

    if (model.mode === "archived") {
      for (const row of model.archivedItems) {
        out.push({ key: `arch_${row.id}`, kind: "session", row });
      }
    } else if (model.mode === "projects") {
      for (const section of model.projectSections) {
        const title = section.isPinnedSection
          ? copy.session.pinnedSection
          : section.group.name || section.key;
        out.push({
          key: `proj_${section.key}`,
          kind: "project_header",
          groupKey: section.key,
          title,
          total: section.effectiveTotal,
          isOpen: section.isOpen,
          isPinned: section.isPinnedSection,
        });
        if (section.isOpen) {
          for (const row of section.items) {
            out.push({ key: `ses_${row.id}`, kind: "session", row });
          }
        }
      }
    } else {
      for (const row of model.recentItems) {
        out.push({ key: `rec_${row.id}`, kind: "session", row });
      }
    }

    if (out.length === 0) {
      out.push({
        key: "empty",
        kind: "empty",
        label: searchQuery ? copy.session.noMatchTitle : copy.session.emptyTitle,
      });
    }
    return out;
  }, [model, copy.session, copy.workbench.rooms, searchQuery]);

  const visibleSessionIds = useMemo(
    () => feedItems.filter((i): i is Extract<FeedItem, { kind: "session" }> => i.kind === "session").map((i) => i.row.id),
    [feedItems]
  );

  const toggleBatchItem = (id: string) => {
    setSelectedBatchIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const statusColor = (st?: string) => {
    if (st === "running") return tokens.statusRunning;
    if (st === "waiting") return tokens.statusWaiting;
    if (st === "error") return tokens.statusError;
    return tokens.textSecondary;
  };

  const renderItem = ({ item }: { item: FeedItem }) => {
    if (item.kind === "pinned_header") {
      return (
        <Pressable
          onPress={togglePinnedBots}
          style={[
            styles.orcaHeader,
            { backgroundColor: tokens.bgPanel, borderColor: tokens.accentBorder },
          ]}
        >
          {item.collapsed ? (
            <ChevronRight size={15} color={tokens.accentText} strokeWidth={2} />
          ) : (
            <ChevronDown size={15} color={tokens.accentText} strokeWidth={2} />
          )}
          <Sparkles size={14} color={tokens.accentText} strokeWidth={1.75} />
          <Text style={[styles.orcaHeaderTitle, { color: tokens.textPrimary }]} numberOfLines={1}>
            {copy.workbench.rooms.pinnedBotsTag}
          </Text>
          <View style={[styles.badge, { backgroundColor: tokens.accentSoftBg, borderColor: tokens.accentBorder }]}>
            <Text style={[styles.badgeText, { color: tokens.accentText }]}>{String(item.total)}</Text>
          </View>
          {item.pending > 0 ? (
            <View style={[styles.badge, { backgroundColor: tokens.statusWaiting, borderColor: tokens.statusWaiting }]}>
              <Text style={[styles.badgeText, { color: tokens.accentForeground }]}>{String(item.pending)}</Text>
            </View>
          ) : null}
        </Pressable>
      );
    }

    if (item.kind === "bot_folder") {
      return (
        <Pressable
          onPress={() => toggleBotFolder(item.folder.id)}
          style={[styles.folderRow, { borderColor: tokens.border, backgroundColor: tokens.bgSecondary }]}
        >
          {item.folder.collapsed ? (
            <ChevronRight size={14} color={tokens.textSecondary} strokeWidth={1.75} />
          ) : (
            <ChevronDown size={14} color={tokens.textSecondary} strokeWidth={1.75} />
          )}
          <Folder size={14} color={tokens.accentText} strokeWidth={1.75} />
          <Text style={[styles.folderName, { color: tokens.textPrimary }]} numberOfLines={1}>
            {item.folder.name}
          </Text>
          <Text style={[styles.metaText, { color: tokens.textSecondary }]}>
            {String(item.folder.totalCount)}
          </Text>
          {item.folder.collapsedPendingCount > 0 ? (
            <View style={[styles.pendingDot, { backgroundColor: tokens.statusWaiting }]} />
          ) : null}
        </Pressable>
      );
    }

    if (item.kind === "bot_row") {
      const { botRow } = item;
      return (
        <Pressable
          onPress={() => void openBotChat(botRow.bot)}
          style={[
            styles.botRow,
            {
              marginLeft: item.indented ? 14 : 0,
              backgroundColor: botRow.selected ? tokens.accentSoftBg : tokens.bgPanel,
              borderColor: botRow.selected ? tokens.accentBorder : tokens.border,
            },
          ]}
        >
          <BotAvatarCard name={botRow.name} botId={botRow.botId} state={botRow.state} size={32} tokens={tokens} />
          <View style={styles.rowBody}>
            <Text style={[styles.rowTitle, { color: tokens.textPrimary }]} numberOfLines={1}>
              {botRow.name}
            </Text>
            <Text style={[styles.metaText, { color: tokens.textSecondary }]} numberOfLines={1}>
              {botRow.engine}
            </Text>
          </View>
          {botRow.isPending ? (
            <View style={[styles.pendingDot, { backgroundColor: tokens.statusWaiting }]} />
          ) : null}
        </Pressable>
      );
    }

    if (item.kind === "section_header") {
      return (
        <View style={styles.sectionHeader}>
          <Text style={[styles.sectionLabel, { color: tokens.textSecondary }]} numberOfLines={1}>
            {item.label}
          </Text>
          <Text style={[styles.metaText, { color: tokens.textSecondary }]}>{String(item.count)}</Text>
        </View>
      );
    }

    if (item.kind === "shared_bot") {
      const name = item.contact.name || item.contact.remoteBotId || item.contact.contactId || "";
      return (
        <Pressable
          onPress={() => void openSharedBotChat(item.contact)}
          style={[styles.sessionRow, { backgroundColor: tokens.bgPanel, borderColor: tokens.border }]}
        >
          <BotAvatarCard name={name} botId={item.contact.contactId || name} size={30} tokens={tokens} />
          <View style={styles.rowBody}>
            <Text style={[styles.rowTitle, { color: tokens.textPrimary }]} numberOfLines={1}>
              {name}
            </Text>
            <Text style={[styles.metaText, { color: tokens.textSecondary }]} numberOfLines={1}>
              {copy.workbench.rooms.sharedBotBadge}
            </Text>
          </View>
        </Pressable>
      );
    }

    if (item.kind === "room") {
      return (
        <Pressable
          onPress={() => void openRoomChat(item.room)}
          style={[styles.sessionRow, { backgroundColor: tokens.bgPanel, borderColor: tokens.border }]}
        >
          <MessageSquare size={16} color={tokens.accentText} strokeWidth={1.75} />
          <View style={styles.rowBody}>
            <Text style={[styles.rowTitle, { color: tokens.textPrimary }]} numberOfLines={1}>
              {item.room.title || item.room.id}
            </Text>
            {item.room.lastMessage?.summary ? (
              <Text style={[styles.metaText, { color: tokens.textSecondary }]} numberOfLines={1}>
                {item.room.lastMessage.summary}
              </Text>
            ) : null}
          </View>
        </Pressable>
      );
    }

    if (item.kind === "project_header") {
      return (
        <Pressable
          onPress={() => toggleProjectGroup(item.groupKey)}
          style={[styles.projectHeader, { backgroundColor: tokens.bgSecondary, borderColor: tokens.border }]}
        >
          {item.isOpen ? (
            <ChevronDown size={14} color={tokens.textSecondary} strokeWidth={1.75} />
          ) : (
            <ChevronRight size={14} color={tokens.textSecondary} strokeWidth={1.75} />
          )}
          {item.isPinned ? (
            <Pin size={13} color={tokens.accentText} strokeWidth={1.75} />
          ) : (
            <Folder size={13} color={tokens.textSecondary} strokeWidth={1.75} />
          )}
          <Text style={[styles.projectTitle, { color: tokens.textPrimary }]} numberOfLines={1}>
            {item.title}
          </Text>
          <Text style={[styles.metaText, { color: tokens.textSecondary }]}>{String(item.total)}</Text>
        </Pressable>
      );
    }

    if (item.kind === "empty") {
      return (
        <View style={styles.emptyBox}>
          <Text style={[styles.metaText, { color: tokens.textSecondary }]}>{item.label}</Text>
        </View>
      );
    }

    const s = item.row.session;
    const isChecked = selectedBatchIds.has(item.row.id);
    return (
      <Pressable
        onPress={() => (batchMode ? toggleBatchItem(item.row.id) : void openSession(item.row.id))}
        onLongPress={() => {
          if (!batchMode) setMenuSession(s);
        }}
        style={[
          styles.sessionRow,
          {
            backgroundColor: item.row.selected || isChecked ? tokens.accentSoftBg : tokens.bgPanel,
            borderColor: item.row.selected || isChecked ? tokens.accentBorder : tokens.border,
          },
        ]}
      >
        {batchMode ? (
          <View
            style={[
              styles.checkBox,
              {
                borderColor: isChecked ? tokens.accentBorder : tokens.border,
                backgroundColor: isChecked ? tokens.accent : tokens.bgApp,
              },
            ]}
          >
            {isChecked ? <Check size={12} color={tokens.accentForeground} strokeWidth={2.5} /> : null}
          </View>
        ) : (
          <View style={[styles.statusBar, { backgroundColor: statusColor(s.status) }]} />
        )}
        <View style={styles.rowBody}>
          <View style={styles.rowTitleLine}>
            <Text style={[styles.rowTitle, { color: tokens.textPrimary }]} numberOfLines={1}>
              {s.title || copy.session.untitled}
            </Text>
            {item.row.pinScope ? <Pin size={12} color={tokens.accentText} strokeWidth={2} /> : null}
          </View>
          <Text style={[styles.metaText, { color: tokens.textSecondary }]} numberOfLines={1}>
            {`${s.engine || ""} · ${s.matchSnippet || s.preview || ""}`}
          </Text>
        </View>
        {!batchMode ? (
          <Pressable
            onPress={() => setMenuSession(s)}
            style={styles.moreBtn}
            accessibilityLabel={copy.workbench.closePopover}
          >
            <MoreHorizontal size={16} color={tokens.textSecondary} strokeWidth={1.75} />
          </Pressable>
        ) : null}
      </Pressable>
    );
  };

  return (
    <View style={[styles.root, { backgroundColor: tokens.bgApp }]}>
      <View style={[styles.topHeader, { backgroundColor: tokens.bgPanel, borderBottomColor: tokens.border }]}>
        <View style={styles.headerTitleRow}>
          <Text style={[styles.headerTitle, { color: tokens.textPrimary }]} numberOfLines={1}>
            {copy.workbench.rooms.tabMessages}
          </Text>
          <View style={styles.headerRight}>
            <Pressable
              onPress={() => {
                if (batchMode) {
                  setBatchMode(false);
                  setSelectedBatchIds(new Set());
                } else {
                  setBatchMode(true);
                }
              }}
              style={[styles.smallBtn, { borderColor: batchMode ? tokens.accentBorder : tokens.border, backgroundColor: tokens.bgSecondary }]}
            >
              <Text style={[styles.chipText, { color: batchMode ? tokens.accentText : tokens.textSecondary }]}>
                {batchMode ? copy.session.batchDone : copy.session.batchSelect}
              </Text>
            </Pressable>
            <View style={[styles.connPill, { borderColor: tokens.border, backgroundColor: tokens.bgSecondary }]}>
              <View
                style={[
                  styles.connDot,
                  {
                    backgroundColor:
                      connectionState === "online"
                        ? tokens.statusRunning
                        : connectionState === "error"
                          ? tokens.statusError
                          : tokens.statusWaiting,
                  },
                ]}
              />
              <Text style={[styles.connText, { color: tokens.textSecondary }]} numberOfLines={1}>
                {activeDevice?.alias || copy.connection.idle}
              </Text>
            </View>
          </View>
        </View>
        <View style={styles.searchRow}>
          <View style={[styles.searchBox, { backgroundColor: tokens.bgApp, borderColor: tokens.border }]}>
            <Search size={14} color={tokens.textSecondary} strokeWidth={1.75} />
            <TextInput
              value={searchQuery}
              onChangeText={setSearchQuery}
              placeholder={copy.nav.searchPlaceholder}
              placeholderTextColor={tokens.textSecondary}
              style={[styles.searchInput, { color: tokens.textPrimary }]}
            />
            {searchQuery ? (
              <Pressable onPress={() => setSearchQuery("")}>
                <X size={14} color={tokens.textSecondary} strokeWidth={1.75} />
              </Pressable>
            ) : null}
          </View>
          <Pressable
            onPress={() => setFilterOpen(true)}
            style={[
              styles.iconChipBtn,
              {
                borderColor: model.hasActiveFilter || showArchived ? tokens.accentBorder : tokens.border,
                backgroundColor: model.hasActiveFilter || showArchived ? tokens.accentSoftBg : tokens.bgSecondary,
              },
            ]}
          >
            <SlidersHorizontal
              size={15}
              color={model.hasActiveFilter || showArchived ? tokens.accentText : tokens.textSecondary}
              strokeWidth={1.75}
            />
          </Pressable>
          <Pressable
            onPress={() => setSessionView(sessionView === "projects" ? "recent" : "projects")}
            style={[styles.chipBtn, { borderColor: tokens.border, backgroundColor: tokens.bgSecondary }]}
          >
            <Text style={[styles.chipText, { color: tokens.textPrimary }]}>
              {sessionView === "projects" ? copy.workbench.viewByProject : copy.workbench.viewByRecent}
            </Text>
          </Pressable>
        </View>
      </View>

      {batchMode ? (
        <View style={[styles.batchBar, { backgroundColor: tokens.bgSecondary, borderBottomColor: tokens.border }]}>
          <Text style={[styles.chipText, { color: tokens.textPrimary }]}>
            {copy.session.batchSelectedCount.replace("{count}", String(selectedBatchIds.size))}
          </Text>
          <Pressable
            onPress={() => setSelectedBatchIds(new Set(visibleSessionIds))}
            style={[styles.smallBtn, { borderColor: tokens.border, backgroundColor: tokens.bgPanel }]}
          >
            <Text style={[styles.chipText, { color: tokens.textPrimary }]}>{copy.session.batchSelectAll}</Text>
          </Pressable>
          <Pressable
            onPress={() => {
              const ids = [...selectedBatchIds];
              if (ids.length === 0) return;
              void LmcpBridge.copyToClipboard(ids.join("\n"));
              showToast(copy.session.batchCopiedToast.replace("{count}", String(ids.length)));
            }}
            style={[styles.smallBtn, { borderColor: tokens.border, backgroundColor: tokens.bgPanel }]}
          >
            <Text style={[styles.chipText, { color: tokens.textPrimary }]}>{copy.session.batchCopyLinks}</Text>
          </Pressable>
          <Pressable
            onPress={() => {
              const next = new Set(hiddenIds);
              selectedBatchIds.forEach((id) => next.add(id));
              setHiddenIds(next);
              setSelectedBatchIds(new Set());
              showToast(copy.session.batchHiddenToast.replace("{count}", String(selectedBatchIds.size)));
            }}
            style={[styles.smallBtn, { borderColor: tokens.border, backgroundColor: tokens.bgPanel }]}
          >
            <Text style={[styles.chipText, { color: tokens.statusError }]}>{copy.session.batchHide}</Text>
          </Pressable>
        </View>
      ) : null}

      {hiddenIds.size > 0 && !batchMode ? (
        <Pressable
          onPress={() => {
            setHiddenIds(new Set());
            showToast(copy.session.batchRestoredToast);
          }}
          style={[styles.waitingBanner, { backgroundColor: tokens.bgSecondary, borderBottomColor: tokens.border }]}
        >
          <Text style={[styles.waitingText, { color: tokens.accentText }]}>
            {copy.session.batchUnhideAll.replace("{count}", String(hiddenIds.size))}
          </Text>
        </Pressable>
      ) : null}

      {model.waitingBanner.visible ? (
        <Pressable
          onPress={() => setQuestionsOpen(true)}
          style={[styles.waitingBanner, { backgroundColor: tokens.accentSoftBg, borderBottomColor: tokens.accentBorder }]}
        >
          <Text style={[styles.waitingText, { color: tokens.accentText }]}>
            {`${copy.status.waiting}: ${model.waitingBanner.count}`}
          </Text>
        </Pressable>
      ) : null}

      <FlashList
        data={feedItems}
        keyExtractor={(it) => it.key}
        renderItem={renderItem}
        getItemType={(it) => it.kind}
        contentContainerStyle={styles.listContent}
        refreshControl={
          <RefreshControl
            refreshing={loadingBoot}
            onRefresh={() => void refreshAll(true)}
            tintColor={tokens.accentBorder}
            colors={[tokens.accentBorder]}
          />
        }
      />

      {/* Filter drawer modal */}
      <Modal visible={filterOpen} animationType="fade" transparent onRequestClose={() => setFilterOpen(false)}>
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { backgroundColor: tokens.bgPanel, borderColor: tokens.border }]}>
            <View style={styles.modalHeader}>
              <Text style={[styles.modalTitle, { color: tokens.textPrimary }]}>{copy.workbench.engineFilterLabel}</Text>
              <Pressable onPress={() => setFilterOpen(false)}><X size={18} color={tokens.textPrimary} /></Pressable>
            </View>
            <View style={styles.chipWrap}>
              <Pressable
                onPress={() => setRunningOnly((v) => !v)}
                style={[styles.filterChip, { borderColor: runningOnly ? tokens.accentBorder : tokens.border, backgroundColor: runningOnly ? tokens.accentSoftBg : tokens.bgApp }]}
              >
                <Text style={[styles.chipText, { color: runningOnly ? tokens.accentText : tokens.textPrimary }]}>
                  {copy.nav.runningOnly}
                </Text>
              </Pressable>
              {(["", "waiting", "running", "error"] as const).map((st) => {
                const active = statusFilter === st;
                const label = st === "" ? copy.workbench.rooms.botTemplateAll : st === "waiting" ? copy.status.waiting : st === "running" ? copy.status.running : copy.status.error;
                return (
                  <Pressable
                    key={st === "" ? "all" : st}
                    onPress={() => setStatusFilter(st)}
                    style={[styles.filterChip, { borderColor: active ? tokens.accentBorder : tokens.border, backgroundColor: active ? tokens.accentSoftBg : tokens.bgApp }]}
                  >
                    <Text style={[styles.chipText, { color: active ? tokens.accentText : tokens.textPrimary }]}>{label}</Text>
                  </Pressable>
                );
              })}
              <Pressable
                onPress={() => setShowArchived((v) => !v)}
                style={[styles.filterChip, { borderColor: showArchived ? tokens.accentBorder : tokens.border, backgroundColor: showArchived ? tokens.accentSoftBg : tokens.bgApp }]}
              >
                <Text style={[styles.chipText, { color: showArchived ? tokens.accentText : tokens.textPrimary }]}>
                  {copy.session.archive}
                </Text>
              </Pressable>
            </View>
            {engines.length > 0 ? (
              <View style={styles.chipWrap}>
                {engines.slice(0, 12).map((eng) => {
                  const active = engineFilters.includes(eng.engine);
                  return (
                    <Pressable
                      key={eng.engine}
                      onPress={() =>
                        setEngineFilters((prev) =>
                          prev.includes(eng.engine) ? prev.filter((x) => x !== eng.engine) : [...prev, eng.engine]
                        )
                      }
                      style={[styles.filterChip, { borderColor: active ? tokens.accentBorder : tokens.border, backgroundColor: active ? tokens.accentSoftBg : tokens.bgApp }]}
                    >
                      <Text style={[styles.chipText, { color: active ? tokens.accentText : tokens.textPrimary }]}>
                        {eng.label || eng.engine}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            ) : null}
            <View style={styles.modalActions}>
              <Pressable
                onPress={() => {
                  setRunningOnly(false);
                  setStatusFilter("");
                  setEngineFilters([]);
                  setShowArchived(false);
                }}
                style={[styles.actionBtn, { borderColor: tokens.border, backgroundColor: tokens.bgSecondary }]}
              >
                <Text style={[styles.chipText, { color: tokens.textPrimary }]}>{copy.session.clearFilter}</Text>
              </Pressable>
              <Pressable
                onPress={() => setFilterOpen(false)}
                style={[styles.actionBtn, { borderColor: tokens.accent, backgroundColor: tokens.accent }]}
              >
                <Text style={[styles.chipText, { color: tokens.accentForeground }]}>{copy.session.batchDone}</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      {/* Pending Questions approval modal */}
      <Modal visible={questionsOpen} animationType="fade" transparent onRequestClose={() => setQuestionsOpen(false)}>
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { backgroundColor: tokens.bgPanel, borderColor: tokens.border, maxHeight: "75%" }]}>
            <View style={styles.modalHeader}>
              <Text style={[styles.modalTitle, { color: tokens.textPrimary }]}>
                {`${copy.status.waiting} (${pendingQuestions.length})`}
              </Text>
              <Pressable onPress={() => setQuestionsOpen(false)}><X size={18} color={tokens.textPrimary} /></Pressable>
            </View>
            <ScrollView contentContainerStyle={{ gap: 8 }}>
              {pendingQuestions.length === 0 ? (
                <Text style={[styles.metaText, { color: tokens.textSecondary }]}>{copy.session.emptyTitle}</Text>
              ) : (
                pendingQuestions.map((q, idx) => {
                  const qid = String(q.id || idx);
                  return (
                    <View key={qid} style={[styles.qCard, { borderColor: tokens.border, backgroundColor: tokens.bgApp }]}>
                      <Text style={[styles.rowTitle, { color: tokens.textPrimary }]}>
                        {String(q.question || q.sessionKey || "")}
                      </Text>
                      <TextInput
                        value={answerDrafts[qid] || ""}
                        onChangeText={(v) => setAnswerDrafts((prev) => ({ ...prev, [qid]: v }))}
                        placeholder={copy.session.waitingUserInput}
                        placeholderTextColor={tokens.textSecondary}
                        style={[styles.modalInput, { borderColor: tokens.border, backgroundColor: tokens.bgPanel, color: tokens.textPrimary }]}
                      />
                      <View style={styles.modalActions}>
                        {q.sessionKey ? (
                          <Pressable
                            onPress={() => {
                              setQuestionsOpen(false);
                              void openSession(String(q.sessionKey));
                            }}
                            style={[styles.actionBtn, { borderColor: tokens.border, backgroundColor: tokens.bgSecondary }]}
                          >
                            <Text style={[styles.chipText, { color: tokens.textPrimary }]}>
                              {copy.session.bgTasks.openSubagent}
                            </Text>
                          </Pressable>
                        ) : null}
                        <Pressable
                          onPress={() => void dismissQuestion(qid)}
                          style={[styles.actionBtn, { borderColor: tokens.border, backgroundColor: tokens.bgSecondary }]}
                        >
                          <Text style={[styles.chipText, { color: tokens.statusError }]}>
                            {copy.workbench.dismissFailedBtn}
                          </Text>
                        </Pressable>
                        <Pressable
                          onPress={() => {
                            const ans = (answerDrafts[qid] || "").trim();
                            if (!ans) return;
                            void answerQuestion(qid, ans).then((ok) => {
                              if (ok) setAnswerDrafts((prev) => ({ ...prev, [qid]: "" }));
                            });
                          }}
                          style={[styles.actionBtn, { borderColor: tokens.accent, backgroundColor: tokens.accent }]}
                        >
                          <Text style={[styles.chipText, { color: tokens.accentForeground }]}>
                            {copy.session.send}
                          </Text>
                        </Pressable>
                      </View>
                    </View>
                  );
                })
              )}
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* Session row overflow menu */}
      <Modal visible={Boolean(menuSession)} animationType="fade" transparent onRequestClose={() => setMenuSession(null)}>
        <Pressable style={styles.modalBackdrop} onPress={() => setMenuSession(null)}>
          <View style={[styles.modalCard, { backgroundColor: tokens.bgPanel, borderColor: tokens.border }]}>
            <Text style={[styles.modalTitle, { color: tokens.textPrimary }]} numberOfLines={1}>
              {menuSession?.title || copy.session.untitled}
            </Text>
            <Pressable
              onPress={() => {
                if (!menuSession) return;
                setRenameTarget(menuSession);
                setRenameText(menuSession.title || "");
                setMenuSession(null);
              }}
              style={[styles.menuRow, { borderColor: tokens.border }]}
            >
              <Edit3 size={15} color={tokens.textPrimary} />
              <Text style={[styles.menuText, { color: tokens.textPrimary }]}>{copy.session.rename}</Text>
            </Pressable>
            <Pressable
              onPress={() => {
                if (!menuSession) return;
                void pinSession(menuSession.id, menuSession.pinScope ? "" : "global");
                setMenuSession(null);
              }}
              style={[styles.menuRow, { borderColor: tokens.border }]}
            >
              <Pin size={15} color={tokens.accentText} />
              <Text style={[styles.menuText, { color: tokens.textPrimary }]}>
                {menuSession?.pinScope ? copy.session.unpin : copy.session.pinGlobal}
              </Text>
            </Pressable>
            <Pressable
              onPress={() => {
                if (!menuSession) return;
                void archiveSession(menuSession.id, !menuSession.archived);
                setMenuSession(null);
              }}
              style={[styles.menuRow, { borderColor: tokens.border }]}
            >
              <Archive size={15} color={tokens.textPrimary} />
              <Text style={[styles.menuText, { color: tokens.textPrimary }]}>
                {menuSession?.archived ? copy.session.unarchive : copy.session.archive}
              </Text>
            </Pressable>
            <Pressable
              onPress={() => {
                if (!menuSession) return;
                void LmcpBridge.copyToClipboard(menuSession.id);
                showToast(copy.session.sessionIdCopied);
                setMenuSession(null);
              }}
              style={[styles.menuRow, { borderColor: tokens.border }]}
            >
              <Copy size={15} color={tokens.textPrimary} />
              <Text style={[styles.menuText, { color: tokens.textPrimary }]}>{copy.session.copySessionId}</Text>
            </Pressable>
          </View>
        </Pressable>
      </Modal>

      {/* Rename session modal */}
      <Modal visible={Boolean(renameTarget)} animationType="fade" transparent onRequestClose={() => setRenameTarget(null)}>
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { backgroundColor: tokens.bgPanel, borderColor: tokens.border }]}>
            <Text style={[styles.modalTitle, { color: tokens.textPrimary }]}>{copy.session.rename}</Text>
            <TextInput
              value={renameText}
              onChangeText={setRenameText}
              style={[styles.modalInput, { borderColor: tokens.border, backgroundColor: tokens.bgApp, color: tokens.textPrimary }]}
            />
            <View style={styles.modalActions}>
              <Pressable
                onPress={() => setRenameTarget(null)}
                style={[styles.actionBtn, { borderColor: tokens.border, backgroundColor: tokens.bgSecondary }]}
              >
                <Text style={[styles.chipText, { color: tokens.textPrimary }]}>{copy.workbench.filesCancel}</Text>
              </Pressable>
              <Pressable
                onPress={() => {
                  if (!renameTarget) return;
                  void renameSession(renameTarget.id, renameText).then(() => setRenameTarget(null));
                }}
                style={[styles.actionBtn, { borderColor: tokens.accent, backgroundColor: tokens.accent }]}
              >
                <Text style={[styles.chipText, { color: tokens.accentForeground }]}>{copy.workbench.filesSave}</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  topHeader: {
    paddingHorizontal: 10,
    paddingTop: 10,
    paddingBottom: 8,
    gap: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  headerRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  headerTitle: {
    fontSize: 18,
    fontFamily: "ChakraPetch-Bold",
  },
  connPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 8,
    height: 26,
    borderRadius: 3,
    borderWidth: 1,
    maxWidth: 150,
  },
  connDot: {
    width: 7,
    height: 7,
    borderRadius: 2,
  },
  connText: {
    fontSize: DESIGN_METRICS.minFontSizePx,
    fontFamily: "ChakraPetch-Medium",
  },
  searchRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  searchBox: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    height: 34,
    paddingHorizontal: 8,
    borderWidth: 1,
    borderRadius: 3,
  },
  searchInput: {
    flex: 1,
    padding: 0,
    fontSize: DESIGN_METRICS.minFontSizePx,
  },
  iconChipBtn: {
    width: 34,
    height: 34,
    borderWidth: 1,
    borderRadius: 3,
    alignItems: "center",
    justifyContent: "center",
  },
  chipBtn: {
    height: 34,
    paddingHorizontal: 8,
    borderWidth: 1,
    borderRadius: 3,
    justifyContent: "center",
  },
  smallBtn: {
    height: 26,
    paddingHorizontal: 7,
    borderWidth: 1,
    borderRadius: 3,
    justifyContent: "center",
  },
  chipText: {
    fontSize: DESIGN_METRICS.minFontSizePx,
    fontFamily: "ChakraPetch-Medium",
  },
  batchBar: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  waitingBanner: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderBottomWidth: 1,
  },
  waitingText: {
    fontSize: DESIGN_METRICS.minFontSizePx,
    fontFamily: "ChakraPetch-SemiBold",
  },
  listContent: {
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  orcaHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    minHeight: 38,
    borderWidth: 1,
    borderRadius: 3,
    marginBottom: 4,
  },
  orcaHeaderTitle: {
    flex: 1,
    fontSize: DESIGN_METRICS.minFontSizePx,
    fontFamily: "ChakraPetch-Bold",
  },
  badge: {
    paddingHorizontal: 6,
    height: 20,
    borderRadius: 3,
    borderWidth: 1,
    justifyContent: "center",
  },
  badgeText: {
    fontSize: DESIGN_METRICS.minFontSizePx,
    fontFamily: "ChakraPetch-Bold",
    lineHeight: 16,
  },
  folderRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    minHeight: 36,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 3,
    marginBottom: 4,
  },
  folderName: {
    flex: 1,
    fontSize: DESIGN_METRICS.minFontSizePx,
    fontFamily: "ChakraPetch-SemiBold",
  },
  botRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderWidth: 1,
    borderRadius: 3,
    marginBottom: 4,
  },
  pendingDot: {
    width: 8,
    height: 8,
    borderRadius: 2,
  },
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 2,
    paddingTop: 10,
    paddingBottom: 4,
  },
  sectionLabel: {
    fontSize: DESIGN_METRICS.minFontSizePx,
    fontFamily: "ChakraPetch-Bold",
  },
  projectHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    minHeight: 36,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 3,
    marginTop: 6,
    marginBottom: 4,
  },
  projectTitle: {
    flex: 1,
    fontSize: DESIGN_METRICS.minFontSizePx,
    fontFamily: "ChakraPetch-SemiBold",
  },
  sessionRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 9,
    borderWidth: 1,
    borderRadius: 3,
    marginBottom: 4,
  },
  statusBar: {
    width: 3,
    height: 28,
    borderRadius: 1,
  },
  checkBox: {
    width: 18,
    height: 18,
    borderRadius: 3,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  rowBody: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  rowTitleLine: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  rowTitle: {
    flex: 1,
    fontSize: 14,
    fontFamily: "ChakraPetch-SemiBold",
  },
  metaText: {
    fontSize: DESIGN_METRICS.minFontSizePx,
  },
  moreBtn: {
    width: 28,
    height: 28,
    alignItems: "center",
    justifyContent: "center",
  },
  emptyBox: {
    paddingVertical: 36,
    alignItems: "center",
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.65)",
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
  modalActions: {
    flexDirection: "row",
    gap: 8,
  },
  actionBtn: {
    flex: 1,
    height: 36,
    borderWidth: 1,
    borderRadius: 3,
    alignItems: "center",
    justifyContent: "center",
  },
  qCard: {
    borderWidth: 1,
    borderRadius: 3,
    padding: 10,
    gap: 8,
  },
  modalInput: {
    height: 38,
    borderWidth: 1,
    borderRadius: 3,
    paddingHorizontal: 10,
    fontSize: DESIGN_METRICS.minFontSizePx,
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
});
