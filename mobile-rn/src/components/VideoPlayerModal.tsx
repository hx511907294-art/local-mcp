import React, { useEffect, useState } from "react";
import { Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { Download, RotateCcw, Volume2, VolumeX, X } from "lucide-react-native";
import { DESIGN_METRICS } from "@localmcp/client-core";
import { VideoNativeView } from "../native/VideoNativeView";
import { LmcpBridge } from "../native/bridge";
import { useAppStore } from "../state/AppStore";

const SPEEDS = [1, 1.5, 2] as const;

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
  const { tokens, copy, getActiveCredentials, showToast } = useAppStore();
  const creds = getActiveCredentials();
  const [muted, setMuted] = useState(false);
  const [speedIdx, setSpeedIdx] = useState(0);
  const [reloadSeq, setReloadSeq] = useState(0);
  const [errorMsg, setErrorMsg] = useState("");

  useEffect(() => {
    if (visible) {
      setErrorMsg("");
      setReloadSeq((n) => n + 1);
    }
  }, [visible, sourceUri]);

  const speed = SPEEDS[speedIdx] ?? 1;

  const handleDownload = async () => {
    if (!sourceUri) return;
    const ok = await LmcpBridge.downloadToDownloads(
      sourceUri,
      title || "video.mp4",
      creds.bearer,
      creds.peer,
      creds.deviceId,
      creds.origin
    );
    showToast(ok ? copy.workbench.filesDownload : copy.workbench.errorGeneric);
  };

  return (
    <Modal visible={visible} animationType="fade" transparent onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={[styles.card, { backgroundColor: tokens.bgPanel, borderColor: tokens.border }]}>
          <View style={[styles.header, { borderBottomColor: tokens.border }]}>
            <Text style={[styles.title, { color: tokens.textPrimary }]} numberOfLines={1}>
              {title || copy.workbench.attachmentKindVideo}
            </Text>
            <Pressable
              onPress={() => setMuted((v) => !v)}
              accessibilityLabel={copy.workbench.rooms.muteChatLabel}
              style={[styles.ctrlBtn, { borderColor: tokens.border, backgroundColor: tokens.bgSecondary }]}
            >
              {muted ? (
                <VolumeX size={15} color={tokens.textSecondary} strokeWidth={1.75} />
              ) : (
                <Volume2 size={15} color={tokens.accentText} strokeWidth={1.75} />
              )}
            </Pressable>
            <Pressable
              onPress={() => setSpeedIdx((i) => (i + 1) % SPEEDS.length)}
              style={[styles.speedBtn, { borderColor: tokens.border, backgroundColor: tokens.bgSecondary }]}
            >
              <Text style={[styles.speedText, { color: tokens.textPrimary }]}>{`${speed}x`}</Text>
            </Pressable>
            <Pressable
              onPress={() => void handleDownload()}
              accessibilityLabel={copy.workbench.filesDownload}
              style={[styles.ctrlBtn, { borderColor: tokens.border, backgroundColor: tokens.bgSecondary }]}
            >
              <Download size={15} color={tokens.textPrimary} strokeWidth={1.75} />
            </Pressable>
            <Pressable
              onPress={onClose}
              accessibilityLabel={copy.workbench.closePopover}
              style={[styles.ctrlBtn, { borderColor: tokens.border, backgroundColor: tokens.bgSecondary }]}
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
                muted={muted}
                playbackRate={speed}
                reloadSeq={reloadSeq}
                onVideoError={(ev) => {
                  setErrorMsg(ev.nativeEvent.message || copy.workbench.errorNetwork);
                }}
                style={styles.player}
              />
            ) : null}
          </View>
          {errorMsg ? (
            <View style={[styles.errorBar, { borderTopColor: tokens.border, backgroundColor: tokens.bgSecondary }]}>
              <Text style={[styles.errorText, { color: tokens.statusError }]} numberOfLines={2}>
                {errorMsg}
              </Text>
              <Pressable
                onPress={() => {
                  setErrorMsg("");
                  setReloadSeq((n) => n + 1);
                }}
                style={[styles.retryBtn, { borderColor: tokens.accentBorder, backgroundColor: tokens.accentSoftBg }]}
              >
                <RotateCcw size={13} color={tokens.accentText} strokeWidth={1.75} />
                <Text style={[styles.speedText, { color: tokens.accentText }]}>
                  {copy.workbench.retrySendBtn}
                </Text>
              </Pressable>
            </View>
          ) : null}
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
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 9,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  title: {
    flex: 1,
    fontSize: DESIGN_METRICS.minFontSizePx,
    fontFamily: "ChakraPetch-SemiBold",
  },
  ctrlBtn: {
    width: 32,
    height: 32,
    borderRadius: 3,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  speedBtn: {
    height: 32,
    paddingHorizontal: 8,
    borderRadius: 3,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  speedText: {
    fontSize: DESIGN_METRICS.minFontSizePx,
    fontFamily: "ChakraPetch-Bold",
  },
  playerWrap: {
    height: 280,
    backgroundColor: "#000000",
  },
  player: {
    flex: 1,
  },
  errorBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  errorText: {
    flex: 1,
    fontSize: DESIGN_METRICS.minFontSizePx,
  },
  retryBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    height: 30,
    borderWidth: 1,
    borderRadius: 3,
  },
});
