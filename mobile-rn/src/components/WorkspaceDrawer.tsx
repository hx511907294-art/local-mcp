import React, { useEffect, useRef } from "react";
import { Animated, BackHandler, Pressable, StyleSheet, View, useWindowDimensions } from "react-native";
import { WorkspaceNativeView } from "../native/WorkspaceNativeView";
import { LmcpBridge } from "../native/bridge";
import { useAppStore } from "../state/AppStore";

export function WorkspaceDrawer({ mounted }: { readonly mounted: boolean }) {
  const { workspace, closeWorkspace, tokens } = useAppStore();
  const { width: screenWidth } = useWindowDimensions();
  const drawerW = Math.min(Math.max(screenWidth, 280) * 0.92, 460);
  const translateX = useRef(new Animated.Value(drawerW)).current;
  const openStartRef = useRef(0);

  useEffect(() => {
    if (workspace.open) {
      openStartRef.current = Date.now();
      requestAnimationFrame(() => {
        LmcpBridge.logBenchmark("WORKSPACE_FIRST_FRAME", `ms=${Date.now() - openStartRef.current}`);
      });
    }
    Animated.timing(translateX, {
      toValue: workspace.open ? 0 : drawerW,
      duration: workspace.open ? 160 : 140,
      useNativeDriver: true,
    }).start();
  }, [workspace.open, drawerW, translateX]);

  useEffect(() => {
    if (!workspace.open) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      closeWorkspace();
      return true;
    });
    return () => sub.remove();
  }, [workspace.open, closeWorkspace]);

  if (!mounted) return null;

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents={workspace.open ? "auto" : "none"}>
      {workspace.open ? (
        <Pressable
          style={[styles.backdrop, { backgroundColor: "rgba(0,0,0,0.48)" }]}
          onPress={closeWorkspace}
        />
      ) : null}
      <Animated.View
        style={[
          styles.panel,
          {
            width: drawerW,
            backgroundColor: tokens.bgApp,
            borderLeftColor: tokens.border,
            transform: [{ translateX }],
          },
        ]}
      >
        <WorkspaceNativeView active={workspace.open} style={styles.webView} />
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  },
  panel: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    borderLeftWidth: 1,
  },
  webView: {
    flex: 1,
  },
});
