import React, { useEffect } from "react";
import { BackHandler, Pressable, StatusBar, StyleSheet, Text, View } from "react-native";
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
  const {
    ready,
    tokens,
    copy,
    resolvedTheme,
    devices,
    selectedSessionId,
    activeTab,
    setActiveTab,
    closeActiveSession,
    authError,
    reconnectNow,
    toastText,
  } = useAppStore();

  const showGate = devices.length === 0;
  const inChat = !showGate && Boolean(selectedSessionId);

  useEffect(() => {
    if (!ready || showGate || inChat) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      if (activeTab !== "messages") {
        setActiveTab("messages");
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [ready, showGate, inChat, activeTab, setActiveTab]);

  if (!ready) {
    return <View style={[styles.flex, { backgroundColor: tokens.bgApp }]} />;
  }

  return (
    <SafeAreaView style={[styles.flex, { backgroundColor: tokens.bgApp }]} edges={["top", "bottom"]}>
      <StatusBar barStyle={resolvedTheme === "light" ? "dark-content" : "light-content"} />
      {authError && !showGate ? (
        <View style={[styles.authBanner, { backgroundColor: tokens.bgSecondary, borderBottomColor: tokens.statusError }]}>
          <Text style={[styles.authText, { color: tokens.statusError }]} numberOfLines={2}>
            {authError}
          </Text>
          <Pressable
            onPress={reconnectNow}
            style={[styles.authBtn, { borderColor: tokens.accentBorder, backgroundColor: tokens.accentSoftBg }]}
          >
            <Text style={[styles.authBtnText, { color: tokens.accentText }]}>
              {copy.workbench.retrySendBtn}
            </Text>
          </Pressable>
          <Pressable
            onPress={() => {
              closeActiveSession();
              setActiveTab("connect");
            }}
            style={[styles.authBtn, { borderColor: tokens.border, backgroundColor: tokens.bgPanel }]}
          >
            <Text style={[styles.authBtnText, { color: tokens.textPrimary }]}>
              {copy.workbench.rooms.tabConnect}
            </Text>
          </Pressable>
        </View>
      ) : null}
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
            { backgroundColor: tokens.bgOverlay, borderColor: tokens.accentBorder },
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
  authBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderBottomWidth: 1,
  },
  authText: {
    flex: 1,
    fontSize: DESIGN_METRICS.minFontSizePx,
    fontFamily: "ChakraPetch-SemiBold",
  },
  authBtn: {
    height: 30,
    paddingHorizontal: 8,
    borderWidth: 1,
    borderRadius: 3,
    justifyContent: "center",
  },
  authBtnText: {
    fontSize: DESIGN_METRICS.minFontSizePx,
    fontFamily: "ChakraPetch-SemiBold",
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
