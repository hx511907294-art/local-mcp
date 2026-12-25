import React, { useEffect, useRef } from "react";
import { Animated, Dimensions, Pressable, StyleSheet, View } from "react-native";
import { WorkspaceNativeView } from "../native/WorkspaceNativeView";
import { LmcpBridge } from "../native/bridge";
import { useAppStore } from "../state/AppStore";

const SCREEN_W = Dimensions.get("window").width;
const DRAWER_W = Math.min(SCREEN_W * 0.92, 460);

export function WorkspaceDrawer({ mounted }: { readonly mounted: boolean }) {
  const { workspace, closeWorkspace, tokens } = useAppStore();
  const translateX = useRef(new Animated.Value(DRAWER_W)).current;
  const openStartRef = useRef(0);

  useEffect(() => {
    if (workspace.open) {
      openStartRef.current = Date.now();
      requestAnimationFrame(() => {
        LmcpBridge.logBenchmark("WORKSPACE_FIRST_FRAME", `ms=${Date.now() - openStartRef.current}`);
      });
    }
    Animated.timing(translateX, {
      toValue: workspace.open ? 0 : DRAWER_W,
      duration: workspace.open ? 160 : 140,
      useNativeDriver: true,
    }).start();
  }, [workspace.open, translateX]);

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
            width: DRAWER_W,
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
