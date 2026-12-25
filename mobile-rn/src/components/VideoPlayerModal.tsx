import React from "react";
import { Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { X } from "lucide-react-native";
import { DESIGN_METRICS } from "@localmcp/client-core";
import { VideoNativeView } from "../native/VideoNativeView";
import { useAppStore } from "../state/AppStore";

export function VideoPlayerModal({
  visible,
  sourceUri,
  title,
  onClose,
}: {
  readonly visible: boolean;
  readonly sourceUri: string;
  readonly title: string;
  readonly onClose: () => void;
}) {
  const { tokens, copy, getActiveCredentials } = useAppStore();
  const creds = getActiveCredentials();

  return (
    <Modal visible={visible} animationType="fade" transparent onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={[styles.card, { backgroundColor: tokens.bgPanel, borderColor: tokens.border }]}>
          <View style={[styles.header, { borderBottomColor: tokens.border }]}>
            <Text style={[styles.title, { color: tokens.textPrimary }]} numberOfLines={1}>
              {title || copy.workbench.attachmentKindVideo}
            </Text>
            <Pressable
              onPress={onClose}
              accessibilityLabel={copy.workbench.closePopover}
              style={[styles.closeBtn, { borderColor: tokens.border, backgroundColor: tokens.bgSecondary }]}
            >
              <X size={16} color={tokens.textPrimary} strokeWidth={1.75} />
            </Pressable>
          </View>
          <View style={styles.playerWrap}>
            {visible && sourceUri ? (
              <VideoNativeView
                sourceUri={sourceUri}
                trustedOrigin={creds.origin}
                bearerToken={creds.bearer}
                peerToken={creds.peer}
                deviceId={creds.deviceId}
                style={styles.player}
              />
            ) : null}
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.82)",
    justifyContent: "center",
    padding: 12,
  },
  card: {
    borderWidth: 1,
    borderRadius: 3,
    overflow: "hidden",
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  title: {
    flex: 1,
    fontSize: DESIGN_METRICS.minFontSizePx,
    fontFamily: "ChakraPetch-SemiBold",
    marginRight: 8,
  },
  closeBtn: {
    width: 32,
    height: 32,
    borderRadius: 3,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  playerWrap: {
    height: 280,
    backgroundColor: "#000000",
  },
  player: {
    flex: 1,
  },
});
