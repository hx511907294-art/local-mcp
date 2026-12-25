import React, { useEffect, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { Copy, QrCode, Radar, Trash2 } from "lucide-react-native";
import { DESIGN_METRICS } from "@localmcp/client-core";
import { LmcpBridge, lmcpEventEmitter } from "../native/bridge";
import { useAppStore } from "../state/AppStore";

interface LanPeer {
  readonly deviceId?: string;
  readonly name?: string;
  readonly origin?: string;
}

export function ConnectScreen() {
  const {
    copy,
    tokens,
    devices,
    activeDevice,
    connectionState,
    switchDevice,
    removeDevice,
    pairDevice,
    showToast,
  } = useAppStore();
  const rooms = copy.workbench.rooms;
  const [lanPeers, setLanPeers] = useState<readonly LanPeer[]>([]);
  const [nodeStatus, setNodeStatus] = useState<{ running?: boolean; port?: number }>({});

  useEffect(() => {
    void LmcpBridge.startLanDiscovery();
    void LmcpBridge.getStandaloneNodeStatusJson().then((raw) => {
      try {
        setNodeStatus(JSON.parse(raw) as { running?: boolean; port?: number });
      } catch {}
    });
    const sub = lmcpEventEmitter?.addListener("lmcpLanPeersChanged", (raw: unknown) => {
      try {
        const list = JSON.parse(String(raw ?? ""));
        if (Array.isArray(list)) setLanPeers(list as LanPeer[]);
      } catch {}
    });
    return () => {
      sub?.remove();
      void LmcpBridge.stopLanDiscovery();
    };
  }, []);

  const handleScan = async () => {
    const res = await LmcpBridge.startQrScan();
    if (res) {
      const paired = await pairDevice(res);
      if (!paired.ok && paired.error) showToast(paired.error);
    }
  };

  return (
    <ScrollView style={[styles.root, { backgroundColor: tokens.bgApp }]} contentContainerStyle={styles.content}>
      <View style={[styles.panel, { backgroundColor: tokens.bgPanel, borderColor: tokens.border }]}>
        <Text style={[styles.sectionTitle, { color: tokens.accent }]}>{rooms.connectLinkTag}</Text>
        <Text style={[styles.stateText, { color: tokens.textPrimary }]}>
          {connectionState === "online" ? copy.connection.connected : copy.connection.idle}
        </Text>
        <Pressable onPress={handleScan} style={[styles.primaryBtn, { backgroundColor: tokens.accent }]}>
          <QrCode size={16} color={tokens.accentForeground} strokeWidth={1.75} />
          <Text style={[styles.primaryBtnText, { color: tokens.accentForeground }]}>
            {rooms.connectScanBtn}
          </Text>
        </Pressable>
      </View>

      <View style={[styles.panel, { backgroundColor: tokens.bgPanel, borderColor: tokens.border }]}>
        <Text style={[styles.sectionTitle, { color: tokens.textSecondary }]}>
          {rooms.connectDevicesTag}
        </Text>
        {devices.map((dev) => {
          const isCurrent = dev.deviceId === activeDevice?.deviceId;
          return (
            <Pressable
              key={dev.deviceId}
              onPress={() => void switchDevice(dev.deviceId)}
              style={[
                styles.deviceRow,
                {
                  borderColor: isCurrent ? tokens.accent : tokens.border,
                  backgroundColor: isCurrent ? tokens.accentSoftBg : tokens.bgApp,
                },
              ]}
            >
              <View style={styles.flex}>
                <Text style={[styles.rowTitle, { color: tokens.textPrimary }]} numberOfLines={1}>
                  {dev.alias || dev.deviceId}
                </Text>
                <Text style={[styles.rowMeta, { color: tokens.textSecondary }]} numberOfLines={1}>
                  {dev.origin}
                </Text>
              </View>
              <Pressable
                onPress={() => {
                  void LmcpBridge.copyToClipboard(dev.origin);
                  showToast(rooms.connectCopied);
                }}
                style={[styles.iconBtn, { borderColor: tokens.border, backgroundColor: tokens.bgSecondary }]}
              >
                <Copy size={14} color={tokens.textPrimary} strokeWidth={1.75} />
              </Pressable>
              {devices.length > 1 ? (
                <Pressable
                  onPress={() => void removeDevice(dev.deviceId)}
                  style={[styles.iconBtn, { borderColor: tokens.border, backgroundColor: tokens.bgSecondary }]}
                >
                  <Trash2 size={14} color={tokens.statusError} strokeWidth={1.75} />
                </Pressable>
              ) : null}
            </Pressable>
          );
        })}
      </View>

      <View style={[styles.panel, { backgroundColor: tokens.bgPanel, borderColor: tokens.border }]}>
        <View style={styles.rowHeader}>
          <Radar size={15} color={tokens.accent} strokeWidth={1.75} />
          <Text style={[styles.sectionTitle, { color: tokens.textSecondary }]}>
            {rooms.connectNearbyTag}
          </Text>
        </View>
        {lanPeers.length === 0 ? (
          <Text style={[styles.rowMeta, { color: tokens.textSecondary }]}>{rooms.connectLanEmpty}</Text>
        ) : (
          lanPeers.map((peer, i) => (
            <Pressable
              key={peer.deviceId || `${i}`}
              onPress={() => peer.origin && void pairDevice(peer.origin)}
              style={[styles.deviceRow, { borderColor: tokens.border, backgroundColor: tokens.bgApp }]}
            >
              <View style={styles.flex}>
                <Text style={[styles.rowTitle, { color: tokens.textPrimary }]}>
                  {peer.name || peer.deviceId || peer.origin}
                </Text>
                <Text style={[styles.rowMeta, { color: tokens.textSecondary }]}>{peer.origin || ""}</Text>
              </View>
            </Pressable>
          ))
        )}
      </View>

      <View style={[styles.panel, { backgroundColor: tokens.bgPanel, borderColor: tokens.border }]}>
        <Text style={[styles.sectionTitle, { color: tokens.textSecondary }]}>
          {rooms.connectNodeTag}
        </Text>
        <Text style={[styles.rowMeta, { color: tokens.textPrimary }]}>
          {nodeStatus.running ? rooms.nodeStateOnline : rooms.nodeStateOff}
        </Text>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  content: {
    padding: 12,
    gap: 10,
  },
  panel: {
    borderWidth: 1,
    borderRadius: 3,
    padding: 12,
    gap: 8,
  },
  rowHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  sectionTitle: {
    fontSize: DESIGN_METRICS.minFontSizePx,
    fontFamily: "ChakraPetch-Bold",
  },
  stateText: {
    fontSize: 16,
    fontFamily: "ChakraPetch-Bold",
  },
  primaryBtn: {
    height: 40,
    borderRadius: 3,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  primaryBtnText: {
    fontSize: 14,
    fontFamily: "ChakraPetch-Bold",
  },
  deviceRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    padding: 10,
    borderWidth: 1,
    borderRadius: 3,
  },
  flex: {
    flex: 1,
    minWidth: 0,
  },
  rowTitle: {
    fontSize: 14,
    fontFamily: "ChakraPetch-SemiBold",
  },
  rowMeta: {
    fontSize: DESIGN_METRICS.minFontSizePx,
  },
  iconBtn: {
    width: 32,
    height: 32,
    borderRadius: 3,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
});
