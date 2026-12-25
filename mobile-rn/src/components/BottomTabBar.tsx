import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Link2, MessageSquare, Settings, Users } from "lucide-react-native";
import { DESIGN_METRICS, MOBILE_TAB_ORDER, type MobileTabId } from "@localmcp/client-core";
import { useAppStore } from "../state/AppStore";

export function BottomTabBar() {
  const { activeTab, setActiveTab, tokens, copy } = useAppStore();

  const labelFor = (tab: MobileTabId): string => {
    const rooms = copy.workbench.rooms;
    switch (tab) {
      case "messages":
        return rooms.tabMessages;
      case "contacts":
        return rooms.tabContacts;
      case "connect":
        return rooms.tabConnect;
      case "me":
        return rooms.tabMe;
    }
  };

  const renderIcon = (tab: MobileTabId, color: string) => {
    const size = 18;
    const stroke = DESIGN_METRICS.iconStroke;
    switch (tab) {
      case "messages":
        return <MessageSquare size={size} color={color} strokeWidth={stroke} />;
      case "contacts":
        return <Users size={size} color={color} strokeWidth={stroke} />;
      case "connect":
        return <Link2 size={size} color={color} strokeWidth={stroke} />;
      case "me":
        return <Settings size={size} color={color} strokeWidth={stroke} />;
    }
  };

  return (
    <View style={[styles.bar, { backgroundColor: tokens.bgRail, borderTopColor: tokens.border }]}>
      {MOBILE_TAB_ORDER.map((tab) => {
        const active = activeTab === tab;
        const color = active ? tokens.accentText : tokens.textSecondary;
        return (
          <Pressable
            key={tab}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            onPress={() => setActiveTab(tab)}
            style={styles.tabItem}
          >
            <View
              style={[
                styles.activeTopLine,
                { backgroundColor: active ? tokens.accentBorder : "transparent" },
              ]}
            />
            {renderIcon(tab, color)}
            <Text style={[styles.label, { color, fontWeight: active ? "700" : "500" }]} numberOfLines={1}>
              {labelFor(tab)}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: "row",
    height: 60,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  tabItem: {
    flex: 1,
    alignItems: "center",
    justifyContent: "flex-start",
    paddingBottom: 6,
    gap: 4,
  },
  activeTopLine: {
    width: 32,
    height: 3,
    marginBottom: 6,
    borderBottomLeftRadius: 2,
    borderBottomRightRadius: 2,
  },
  label: {
    fontSize: DESIGN_METRICS.minFontSizePx,
    fontFamily: "ChakraPetch-Medium",
  },
});
