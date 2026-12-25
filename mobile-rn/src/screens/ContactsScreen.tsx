import React, { useMemo } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { FlashList } from "@shopify/flash-list";
import { DESIGN_METRICS, resolveBotAvatarState, sortBotsByRecent, type BotRecord, type SharedBotContact } from "@localmcp/client-core";
import { BotAvatarCard } from "../components/BotAvatarCard";
import { useAppStore } from "../state/AppStore";

type ContactItem =
  | { readonly key: string; readonly kind: "header"; readonly label: string; readonly count: number }
  | { readonly key: string; readonly kind: "bot"; readonly bot: BotRecord }
  | { readonly key: string; readonly kind: "shared"; readonly contact: SharedBotContact }
  | { readonly key: string; readonly kind: "empty"; readonly label: string };

export function ContactsScreen() {
  const { copy, tokens, bots, sharedBotContacts, openBotChat } = useAppStore();
  const rooms = copy.workbench.rooms;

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

  return (
    <View style={[styles.root, { backgroundColor: tokens.bgApp }]}>
      <View style={[styles.topBar, { backgroundColor: tokens.bgPanel, borderBottomColor: tokens.border }]}>
        <Text style={[styles.title, { color: tokens.textPrimary }]}>{rooms.tabContacts}</Text>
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
              <View style={[styles.card, { backgroundColor: tokens.bgPanel, borderColor: tokens.border }]}>
                <BotAvatarCard name={name} botId={item.contact.contactId || name} size={36} tokens={tokens} />
                <View style={styles.body}>
                  <Text style={[styles.name, { color: tokens.textPrimary }]} numberOfLines={1}>
                    {name}
                  </Text>
                  <Text style={[styles.meta, { color: tokens.textSecondary }]} numberOfLines={1}>
                    {rooms.sharedBotBadge}
                  </Text>
                </View>
              </View>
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
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  topBar: {
    paddingHorizontal: 12,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  title: {
    fontSize: 18,
    fontFamily: "ChakraPetch-Bold",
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
});
