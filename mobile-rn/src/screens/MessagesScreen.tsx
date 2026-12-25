import React, { useMemo, useState } from "react";
import { Pressable, RefreshControl, StyleSheet, Text, TextInput, View } from "react-native";
import { FlashList } from "@shopify/flash-list";
import {
  ChevronDown,
  ChevronRight,
  Folder,
  MessageSquare,
  Pin,
  Search,
  Sparkles,
  X,
} from "lucide-react-native";
import {
  DESIGN_METRICS,
  orchestrateHomeSessionList,
  type OrchestratedSessionRow,
  type RoomSummary,
  type SharedBotContact,
  type SidebarBotFolderSection,
  type SidebarBotRow,
} from "@localmcp/client-core";
import { BotAvatarCard } from "../components/BotAvatarCard";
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
    sessionView,
    setSessionView,
    loadingBoot,
    refreshAll,
    pinnedBotsCollapsed,
    togglePinnedBots,
    collapsedFolderIds,
    toggleBotFolder,
    expandedProjects,
    toggleProjectGroup,
    openSession,
    openBotChat,
    selectedSessionId,
    activeDevice,
    connectionState,
  } = useAppStore();

  const [searchQuery, setSearchQuery] = useState("");
  const [runningOnly, setRunningOnly] = useState(false);

  const effectiveFolders = useMemo(
    () =>
      botFolders.map((f) => ({
        ...f,
        collapsed: collapsedFolderIds.has(f.id),
      })),
    [botFolders, collapsedFolderIds]
  );

  const model = useMemo(
    () =>
      orchestrateHomeSessionList({
        sessions,
        bots,
        botFolders: effectiveFolders,
        pinnedBotsCollapsed,
        sharedBotContacts,
        rooms,
        roomsEnabled: true,
        pendingQuestions,
        stats,
        searchQuery,
        runningOnly,
        sessionView,
        selectedSessionId,
        expandedProjects,
        projectsDefaultCollapsed: false,
        visibleProjectGroupLimit: 60,
        visibleRecentLimit: 250,
        isPhoneViewport: true,
      }),
    [
      sessions,
      bots,
      effectiveFolders,
      pinnedBotsCollapsed,
      sharedBotContacts,
      rooms,
      pendingQuestions,
      stats,
      searchQuery,
      runningOnly,
      sessionView,
      selectedSessionId,
      expandedProjects,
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

    if (sessionView === "projects") {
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
  }, [model, sessionView, copy.session, copy.workbench.rooms, searchQuery]);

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
            { backgroundColor: tokens.bgPanel, borderColor: tokens.accent },
          ]}
        >
          {item.collapsed ? (
            <ChevronRight size={15} color={tokens.accent} strokeWidth={2} />
          ) : (
            <ChevronDown size={15} color={tokens.accent} strokeWidth={2} />
          )}
          <Sparkles size={14} color={tokens.accent} strokeWidth={1.75} />
          <Text style={[styles.orcaHeaderTitle, { color: tokens.textPrimary }]} numberOfLines={1}>
            {copy.workbench.rooms.pinnedBotsTag}
          </Text>
          <View style={[styles.badge, { backgroundColor: tokens.accentSoftBg, borderColor: tokens.accent }]}>
            <Text style={[styles.badgeText, { color: tokens.accent }]}>{String(item.total)}</Text>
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
          <Folder size={14} color={tokens.accent} strokeWidth={1.75} />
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
              borderColor: botRow.selected ? tokens.accent : tokens.border,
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
        <View style={[styles.sessionRow, { backgroundColor: tokens.bgPanel, borderColor: tokens.border }]}>
          <BotAvatarCard name={name} botId={item.contact.contactId || name} size={30} tokens={tokens} />
          <View style={styles.rowBody}>
            <Text style={[styles.rowTitle, { color: tokens.textPrimary }]} numberOfLines={1}>
              {name}
            </Text>
            <Text style={[styles.metaText, { color: tokens.textSecondary }]} numberOfLines={1}>
              {copy.workbench.rooms.sharedBotBadge}
            </Text>
          </View>
        </View>
      );
    }

    if (item.kind === "room") {
      return (
        <View style={[styles.sessionRow, { backgroundColor: tokens.bgPanel, borderColor: tokens.border }]}>
          <MessageSquare size={16} color={tokens.accent} strokeWidth={1.75} />
          <View style={styles.rowBody}>
            <Text style={[styles.rowTitle, { color: tokens.textPrimary }]} numberOfLines={1}>
              {item.room.title || item.room.id}
            </Text>
          </View>
        </View>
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
            <Pin size={13} color={tokens.accent} strokeWidth={1.75} />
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
    return (
      <Pressable
        onPress={() => void openSession(item.row.id)}
        style={[
          styles.sessionRow,
          {
            backgroundColor: item.row.selected ? tokens.accentSoftBg : tokens.bgPanel,
            borderColor: item.row.selected ? tokens.accent : tokens.border,
          },
        ]}
      >
        <View style={[styles.statusBar, { backgroundColor: statusColor(s.status) }]} />
        <View style={styles.rowBody}>
          <View style={styles.rowTitleLine}>
            <Text style={[styles.rowTitle, { color: tokens.textPrimary }]} numberOfLines={1}>
              {s.title || copy.session.untitled}
            </Text>
            {item.row.pinScope ? <Pin size={12} color={tokens.accent} strokeWidth={2} /> : null}
          </View>
          <Text style={[styles.metaText, { color: tokens.textSecondary }]} numberOfLines={1}>
            {`${s.engine || ""} · ${s.preview || s.matchSnippet || ""}`}
          </Text>
        </View>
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
            onPress={() => setRunningOnly((v) => !v)}
            style={[
              styles.chipBtn,
              {
                borderColor: runningOnly ? tokens.accent : tokens.border,
                backgroundColor: runningOnly ? tokens.accentSoftBg : tokens.bgSecondary,
              },
            ]}
          >
            <Text style={[styles.chipText, { color: runningOnly ? tokens.accent : tokens.textSecondary }]}>
              {copy.nav.runningOnly}
            </Text>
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

      {model.waitingBanner.visible ? (
        <View style={[styles.waitingBanner, { backgroundColor: tokens.accentSoftBg, borderBottomColor: tokens.accent }]}>
          <Text style={[styles.waitingText, { color: tokens.accent }]}>
            {`${copy.status.waiting}: ${model.waitingBanner.count}`}
          </Text>
        </View>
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
            tintColor={tokens.accent}
            colors={[tokens.accent]}
          />
        }
      />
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
    maxWidth: 180,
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
  chipBtn: {
    height: 34,
    paddingHorizontal: 8,
    borderWidth: 1,
    borderRadius: 3,
    justifyContent: "center",
  },
  chipText: {
    fontSize: DESIGN_METRICS.minFontSizePx,
    fontFamily: "ChakraPetch-Medium",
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
  emptyBox: {
    paddingVertical: 36,
    alignItems: "center",
  },
});
