import React, { useEffect, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { Copy, Link2, Plus, QrCode, Radar, RefreshCw, Trash2 } from "lucide-react-native";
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
    liveMode,
    lastRttMs,
    switchDevice,
    removeDevice,
    pairDevice,
    probeConnection,
    pendingDeepLinkPair,
    consumePendingDeepLinkPair,
    showToast,
  } = useAppStore();
  const rooms = copy.workbench.rooms;
  const [lanPeers, setLanPeers] = useState<readonly LanPeer[]>([]);
  const [nodeStatus, setNodeStatus] = useState<{ running?: boolean; port?: number }>({});
  const [manualOpen, setManualOpen] = useState(false);
  const [manualUrl, setManualUrl] = useState("");
  const [manualKey, setManualKey] = useState("");
  const [manualBusy, setManualBusy] = useState(false);
  const [probing, setProbing] = useState(false);

  useEffect(() => {
    if (!pendingDeepLinkPair) return;
    const raw = consumePendingDeepLinkPair();
    if (raw) {
      setManualUrl(raw);
      setManualOpen(true);
    }
  }, [pendingDeepLinkPair, consumePendingDeepLinkPair]);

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

  const handleManualPair = async () => {
    if (!manualUrl.trim()) {
      showToast(rooms.connectInvalidInput);
      return;
    }
    setManualBusy(true);
    const res = await pairDevice(manualUrl.trim(), manualKey.trim());
    setManualBusy(false);
    if (res.ok) {
      setManualUrl("");
      setManualKey("");
      setManualOpen(false);
    } else if (res.error) {
      showToast(res.error);
    }
  };

  const handleProbe = async () => {
    setProbing(true);
    await probeConnection();
    setProbing(false);
  };

  const statusText =
    connectionState === "online"
      ? copy.workbench.peers.statusOnline
      : connectionState === "connecting"
        ? copy.workbench.peers.statusReconnecting
        : copy.workbench.rttOffline;

  return (
    <ScrollView style={[styles.root, { backgroundColor: tokens.bgApp }]} contentContainerStyle={styles.content}>
      <View style={[styles.panel, { backgroundColor: tokens.bgPanel, borderColor: tokens.border }]}>
        <Text style={[styles.sectionTitle, { color: tokens.accentText }]}>{rooms.connectLinkTag}</Text>
        <View style={styles.statusRow}>
          <View
            style={[
              styles.statusDot,
              {
                backgroundColor:
                  connectionState === "online"
                    ? tokens.statusRunning
                    : connectionState === "error"
                      ? tokens.statusError
                      : tokens.statusWaiting,
              },
            ]}
          />
          <Text style={[styles.stateText, { color: tokens.textPrimary }]}>{statusText}</Text>
        </View>
        <View style={styles.diagRow}>
          <View style={[styles.diagChip, { borderColor: tokens.border, backgroundColor: tokens.bgApp }]}>
            <Text style={[styles.rowMeta, { color: tokens.textSecondary }]}>
              {`${copy.workbench.rttModeLabel}: ${
                liveMode === "ws" ? "WS" : liveMode === "sse" ? "SSE" : copy.workbench.rttOffline
              }`}
            </Text>
          </View>
          <View style={[styles.diagChip, { borderColor: tokens.border, backgroundColor: tokens.bgApp }]}>
            <Text style={[styles.rowMeta, { color: tokens.textSecondary }]}>
              {lastRttMs !== null
                ? copy.workbench.rttGood.replace("{ms}", String(lastRttMs))
                : copy.workbench.rttPending}
            </Text>
          </View>
          <Pressable
            onPress={() => void handleProbe()}
            style={[styles.diagBtn, { borderColor: tokens.accentBorder, backgroundColor: tokens.accentSoftBg }]}
          >
            {probing ? (
              <ActivityIndicator size="small" color={tokens.accentText} />
            ) : (
              <RefreshCw size={13} color={tokens.accentText} strokeWidth={1.75} />
            )}
            <Text style={[styles.diagBtnText, { color: tokens.accentText }]}>
              {copy.workbench.rttTestBtn}
            </Text>
          </Pressable>
        </View>
        <View style={styles.btnPair}>
          <Pressable onPress={handleScan} style={[styles.primaryBtn, { flex: 1, backgroundColor: tokens.accent }]}>
            <QrCode size={16} color={tokens.accentForeground} strokeWidth={1.75} />
            <Text style={[styles.primaryBtnText, { color: tokens.accentForeground }]}>
              {rooms.connectScanBtn}
            </Text>
          </Pressable>
          <Pressable
            onPress={() => setManualOpen((v) => !v)}
            style={[styles.secondaryBtn, { borderColor: tokens.accentBorder, backgroundColor: tokens.accentSoftBg }]}
          >
            <Plus size={16} color={tokens.accentText} strokeWidth={1.75} />
            <Text style={[styles.diagBtnText, { color: tokens.accentText }]}>
              {rooms.connectAddComputerBtn}
            </Text>
          </Pressable>
        </View>
        {manualOpen ? (
          <View style={[styles.manualForm, { borderTopColor: tokens.border }]}>
            <TextInput
              value={manualUrl}
              onChangeText={setManualUrl}
              placeholder={rooms.connectEndpointPlaceholder}
              placeholderTextColor={tokens.textSecondary}
              autoCapitalize="none"
              autoCorrect={false}
              style={[styles.input, { borderColor: tokens.border, backgroundColor: tokens.bgApp, color: tokens.textPrimary }]}
            />
            <TextInput
              value={manualKey}
              onChangeText={setManualKey}
              placeholder={rooms.connectKeyPlaceholder}
              placeholderTextColor={tokens.textSecondary}
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
              style={[styles.input, { borderColor: tokens.border, backgroundColor: tokens.bgApp, color: tokens.textPrimary }]}
            />
            <Pressable
              disabled={manualBusy}
              onPress={() => void handleManualPair()}
              style={[styles.primaryBtn, { backgroundColor: tokens.accent, opacity: manualBusy ? 0.6 : 1 }]}
            >
              <Link2 size={15} color={tokens.accentForeground} strokeWidth={1.75} />
              <Text style={[styles.primaryBtnText, { color: tokens.accentForeground }]}>
                {manualBusy ? rooms.connectConnectingBtn : rooms.connectSubmitBtn}
              </Text>
            </Pressable>
          </View>
        ) : null}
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
                  borderColor: isCurrent ? tokens.accentBorder : tokens.border,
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
          <Radar size={15} color={tokens.accentText} strokeWidth={1.75} />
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
  statusRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  statusDot: {
    width: 9,
    height: 9,
    borderRadius: 2,
  },
  stateText: {
    fontSize: 16,
    fontFamily: "ChakraPetch-Bold",
  },
  diagRow: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 6,
  },
  diagChip: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderWidth: 1,
    borderRadius: 3,
  },
  diagBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 9,
    height: 30,
    borderWidth: 1,
    borderRadius: 3,
  },
  diagBtnText: {
    fontSize: DESIGN_METRICS.minFontSizePx,
    fontFamily: "ChakraPetch-SemiBold",
  },
  btnPair: {
    flexDirection: "row",
    gap: 8,
  },
  primaryBtn: {
    height: 40,
    borderRadius: 3,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingHorizontal: 10,
  },
  primaryBtnText: {
    fontSize: 14,
    fontFamily: "ChakraPetch-Bold",
  },
  secondaryBtn: {
    height: 40,
    borderRadius: 3,
    borderWidth: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingHorizontal: 12,
  },
  manualForm: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 10,
    gap: 8,
  },
  input: {
    height: 40,
    borderWidth: 1,
    borderRadius: 3,
    paddingHorizontal: 10,
    fontSize: DESIGN_METRICS.minFontSizePx,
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
