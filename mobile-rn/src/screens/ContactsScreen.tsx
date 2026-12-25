import React, { useEffect, useMemo, useState } from "react";
import { Modal, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { FlashList } from "@shopify/flash-list";
import { Plus, X } from "lucide-react-native";
import {
  DESIGN_METRICS,
  resolveBotAvatarState,
  sortBotsByRecent,
  type BotRecord,
  type SharedBotContact,
} from "@localmcp/client-core";
import { BotAvatarCard } from "../components/BotAvatarCard";
import { useAppStore } from "../state/AppStore";

type ContactItem =
  | { readonly key: string; readonly kind: "header"; readonly label: string; readonly count: number }
  | { readonly key: string; readonly kind: "bot"; readonly bot: BotRecord }
  | { readonly key: string; readonly kind: "shared"; readonly contact: SharedBotContact }
  | { readonly key: string; readonly kind: "empty"; readonly label: string };

export function ContactsScreen() {
  const {
    copy,
    tokens,
    bots,
    sharedBotContacts,
    openBotChat,
    openSharedBotChat,
    previewSharedBot,
    addSharedBot,
    pendingDeepLinkBotShare,
    consumePendingDeepLinkBotShare,
    showToast,
  } = useAppStore();
  const rooms = copy.workbench.rooms;
  const [addOpen, setAddOpen] = useState(false);
  const [shareInput, setShareInput] = useState("");
  const [originInput, setOriginInput] = useState("");
  const [noteInput, setNoteInput] = useState("");
  const [previewInfo, setPreviewInfo] = useState<string>("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!pendingDeepLinkBotShare) return;
    const raw = consumePendingDeepLinkBotShare();
    if (raw) {
      setShareInput(raw);
      setAddOpen(true);
    }
  }, [pendingDeepLinkBotShare, consumePendingDeepLinkBotShare]);

  const items = useMemo<ContactItem[]>(() => {
    const out: ContactItem[] = [];
    const sorted = sortBotsByRecent(bots);
    out.push({ key: "h_bots", kind: "header", label: rooms.contactsMyBotsTag, count: sorted.length });
    if (sorted.length === 0) {
      out.push({ key: "e_bots", kind: "empty", label: copy.session.emptyTitle });
    } else {
      for (const bot of sorted) out.push({ key: `b_${bot.botId}`, kind: "bot", bot });
    }
    out.push({
      key: "h_shared",
      kind: "header",
      label: rooms.contactsSharedBotsTag,
      count: sharedBotContacts.length,
    });
    if (sharedBotContacts.length === 0) {
      out.push({ key: "e_shared", kind: "empty", label: rooms.sharedBotEmptyList });
    } else {
      for (const c of sharedBotContacts) {
        out.push({ key: `s_${c.contactId || c.remoteBotId || c.name || ""}`, kind: "shared", contact: c });
      }
    }
    return out;
  }, [bots, sharedBotContacts, rooms, copy.session.emptyTitle]);

  const handlePreview = async () => {
    if (!shareInput.trim()) return;
    setBusy(true);
    const res = await previewSharedBot(shareInput, originInput);
    setBusy(false);
    if (res && (res.name || res.botName || (res.preview as { name?: string } | undefined)?.name)) {
      const pName = String(res.name || res.botName || (res.preview as { name?: string } | undefined)?.name || "");
      setPreviewInfo(pName);
    } else {
      setPreviewInfo(String(res?.error || copy.workbench.errorGeneric));
    }
  };

  const handleConfirmAdd = async () => {
    if (!shareInput.trim()) return;
    setBusy(true);
    const res = await addSharedBot(shareInput, originInput, noteInput);
    setBusy(false);
    if (res.ok) {
      setAddOpen(false);
      setShareInput("");
      setOriginInput("");
      setNoteInput("");
      setPreviewInfo("");
      showToast(rooms.botSaved);
    } else if (res.error) {
      showToast(res.error);
    }
  };

  return (
    <View style={[styles.root, { backgroundColor: tokens.bgApp }]}>
      <View style={[styles.topBar, { backgroundColor: tokens.bgPanel, borderBottomColor: tokens.border }]}>
        <Text style={[styles.title, { color: tokens.textPrimary }]}>{rooms.tabContacts}</Text>
        <Pressable
          onPress={() => setAddOpen(true)}
          style={[styles.addBtn, { borderColor: tokens.accentBorder, backgroundColor: tokens.accentSoftBg }]}
        >
          <Plus size={15} color={tokens.accentText} strokeWidth={2} />
          <Text style={[styles.addBtnText, { color: tokens.accentText }]}>{rooms.sharedBotAddBtn}</Text>
        </Pressable>
      </View>
      <FlashList
        data={items}
        keyExtractor={(it) => it.key}
        getItemType={(it) => it.kind}
        contentContainerStyle={styles.list}
        renderItem={({ item }) => {
          if (item.kind === "header") {
            return (
              <View style={styles.sectionHeader}>
                <Text style={[styles.sectionLabel, { color: tokens.textSecondary }]}>{item.label}</Text>
                <Text style={[styles.meta, { color: tokens.textSecondary }]}>{String(item.count)}</Text>
              </View>
            );
          }
          if (item.kind === "empty") {
            return (
              <View style={styles.empty}>
                <Text style={[styles.meta, { color: tokens.textSecondary }]}>{item.label}</Text>
              </View>
            );
          }
          if (item.kind === "shared") {
            const name = item.contact.name || item.contact.remoteBotId || item.contact.contactId || "";
            return (
              <Pressable
                onPress={() => void openSharedBotChat(item.contact)}
                style={[styles.card, { backgroundColor: tokens.bgPanel, borderColor: tokens.border }]}
              >
                <BotAvatarCard name={name} botId={item.contact.contactId || name} size={36} tokens={tokens} />
                <View style={styles.body}>
                  <Text style={[styles.name, { color: tokens.textPrimary }]} numberOfLines={1}>
                    {name}
                  </Text>
                  <Text style={[styles.meta, { color: tokens.textSecondary }]} numberOfLines={1}>
                    {rooms.sharedBotBadge}
                  </Text>
                </View>
              </Pressable>
            );
          }
          return (
            <Pressable
              onPress={() => void openBotChat(item.bot)}
              style={[styles.card, { backgroundColor: tokens.bgPanel, borderColor: tokens.border }]}
            >
              <BotAvatarCard
                name={item.bot.name || item.bot.botId}
                botId={item.bot.botId}
                state={resolveBotAvatarState(item.bot)}
                size={36}
                tokens={tokens}
              />
              <View style={styles.body}>
                <Text style={[styles.name, { color: tokens.textPrimary }]} numberOfLines={1}>
                  {item.bot.name || item.bot.botId}
                </Text>
                <Text style={[styles.meta, { color: tokens.textSecondary }]} numberOfLines={1}>
                  {item.bot.defaultEngine || item.bot.runtime?.engine || ""}
                </Text>
              </View>
            </Pressable>
          );
        }}
      />

      <Modal visible={addOpen} animationType="fade" transparent onRequestClose={() => setAddOpen(false)}>
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { backgroundColor: tokens.bgPanel, borderColor: tokens.border }]}>
            <View style={styles.modalHeader}>
              <Text style={[styles.modalTitle, { color: tokens.textPrimary }]}>{rooms.sharedBotAddTitle}</Text>
              <Pressable onPress={() => setAddOpen(false)} style={styles.iconBtn}>
                <X size={18} color={tokens.textPrimary} strokeWidth={1.75} />
              </Pressable>
            </View>
            <TextInput
              value={shareInput}
              onChangeText={setShareInput}
              placeholder={rooms.sharedBotInputPlaceholder}
              placeholderTextColor={tokens.textSecondary}
              autoCapitalize="none"
              autoCorrect={false}
              style={[styles.input, { borderColor: tokens.border, backgroundColor: tokens.bgApp, color: tokens.textPrimary }]}
            />
            <TextInput
              value={originInput}
              onChangeText={setOriginInput}
              placeholder={rooms.sharedBotOriginOptionalLabel}
              placeholderTextColor={tokens.textSecondary}
              autoCapitalize="none"
              autoCorrect={false}
              style={[styles.input, { borderColor: tokens.border, backgroundColor: tokens.bgApp, color: tokens.textPrimary }]}
            />
            <TextInput
              value={noteInput}
              onChangeText={setNoteInput}
              placeholder={rooms.sharedBotNoteLabel}
              placeholderTextColor={tokens.textSecondary}
              style={[styles.input, { borderColor: tokens.border, backgroundColor: tokens.bgApp, color: tokens.textPrimary }]}
            />
            {previewInfo ? (
              <Text style={[styles.meta, { color: tokens.accentText }]}>{previewInfo}</Text>
            ) : null}
            <View style={styles.modalActions}>
              <Pressable
                disabled={busy}
                onPress={() => void handlePreview()}
                style={[styles.modalBtn, { borderColor: tokens.border, backgroundColor: tokens.bgSecondary }]}
              >
                <Text style={[styles.addBtnText, { color: tokens.textPrimary }]}>{rooms.sharedBotPreviewBtn}</Text>
              </Pressable>
              <Pressable
                disabled={busy}
                onPress={() => void handleConfirmAdd()}
                style={[styles.modalBtn, { borderColor: tokens.accent, backgroundColor: tokens.accent }]}
              >
                <Text style={[styles.addBtnText, { color: tokens.accentForeground }]}>
                  {rooms.sharedBotConfirmAddBtn}
                </Text>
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
  topBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  title: {
    fontSize: 18,
    fontFamily: "ChakraPetch-Bold",
  },
  addBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 10,
    height: 32,
    borderWidth: 1,
    borderRadius: 3,
  },
  addBtnText: {
    fontSize: DESIGN_METRICS.minFontSizePx,
    fontFamily: "ChakraPetch-SemiBold",
  },
  list: {
    paddingHorizontal: 10,
    paddingBottom: 14,
  },
  sectionHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    paddingTop: 12,
    paddingBottom: 6,
    paddingHorizontal: 2,
  },
  sectionLabel: {
    fontSize: DESIGN_METRICS.minFontSizePx,
    fontFamily: "ChakraPetch-Bold",
  },
  card: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    padding: 10,
    borderWidth: 1,
    borderRadius: 3,
    marginBottom: 6,
  },
  body: {
    flex: 1,
    gap: 2,
  },
  name: {
    fontSize: 14,
    fontFamily: "ChakraPetch-SemiBold",
  },
  meta: {
    fontSize: DESIGN_METRICS.minFontSizePx,
  },
  empty: {
    paddingVertical: 18,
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
  iconBtn: {
    width: 30,
    height: 30,
    alignItems: "center",
    justifyContent: "center",
  },
  input: {
    height: 40,
    borderWidth: 1,
    borderRadius: 3,
    paddingHorizontal: 10,
    fontSize: DESIGN_METRICS.minFontSizePx,
  },
  modalActions: {
    flexDirection: "row",
    gap: 8,
  },
  modalBtn: {
    flex: 1,
    height: 38,
    borderWidth: 1,
    borderRadius: 3,
    alignItems: "center",
    justifyContent: "center",
  },
});
