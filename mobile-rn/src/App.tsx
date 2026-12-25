import React from "react";
import { StatusBar, StyleSheet, Text, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { DESIGN_METRICS } from "@localmcp/client-core";
import { BottomTabBar } from "./components/BottomTabBar";
import { ChatScreen } from "./screens/ChatScreen";
import { ConnectGateScreen } from "./screens/ConnectGateScreen";
import { ConnectScreen } from "./screens/ConnectScreen";
import { ContactsScreen } from "./screens/ContactsScreen";
import { MessagesScreen } from "./screens/MessagesScreen";
import { SettingsScreen } from "./screens/SettingsScreen";
import { AppStoreProvider, useAppStore } from "./state/AppStore";

function RootShell() {
  const { ready, tokens, resolvedTheme, devices, selectedSessionId, activeTab, toastText } = useAppStore();

  if (!ready) {
    return <View style={[styles.flex, { backgroundColor: tokens.bgApp }]} />;
  }

  const showGate = devices.length === 0;
  const inChat = !showGate && Boolean(selectedSessionId);

  return (
    <SafeAreaView style={[styles.flex, { backgroundColor: tokens.bgApp }]} edges={["top", "bottom"]}>
      <StatusBar
        barStyle={resolvedTheme === "light" ? "dark-content" : "light-content"}
      />
      <View style={styles.flex}>
        {showGate ? (
          <ConnectGateScreen />
        ) : inChat ? (
          <ChatScreen />
        ) : activeTab === "messages" ? (
          <MessagesScreen />
        ) : activeTab === "contacts" ? (
          <ContactsScreen />
        ) : activeTab === "connect" ? (
          <ConnectScreen />
        ) : (
          <SettingsScreen />
        )}
      </View>
      {!showGate && !inChat ? <BottomTabBar /> : null}
      {toastText ? (
        <View
          pointerEvents="none"
          style={[
            styles.toast,
            { backgroundColor: tokens.bgOverlay, borderColor: tokens.accent },
          ]}
        >
          <Text style={[styles.toastText, { color: tokens.textPrimary }]}>{toastText}</Text>
        </View>
      ) : null}
    </SafeAreaView>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <AppStoreProvider>
        <RootShell />
      </AppStoreProvider>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  toast: {
    position: "absolute",
    left: 16,
    right: 16,
    bottom: 72,
    borderWidth: 1,
    borderRadius: 3,
    paddingHorizontal: 12,
    paddingVertical: 9,
    alignItems: "center",
  },
  toastText: {
    fontSize: DESIGN_METRICS.minFontSizePx,
    fontFamily: "ChakraPetch-SemiBold",
  },
});
