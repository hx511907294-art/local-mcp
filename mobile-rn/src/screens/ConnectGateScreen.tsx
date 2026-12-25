import React, { useEffect, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { QrCode, Link2 } from "lucide-react-native";
import { DESIGN_METRICS } from "@localmcp/client-core";
import { LmcpBridge } from "../native/bridge";
import { useAppStore } from "../state/AppStore";

export function ConnectGateScreen() {
  const { tokens, copy, pairDevice, pendingDeepLinkPair, consumePendingDeepLinkPair } = useAppStore();
  const [endpoint, setEndpoint] = useState("");
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const rooms = copy.workbench.rooms;

  useEffect(() => {
    if (!pendingDeepLinkPair) return;
    const raw = consumePendingDeepLinkPair();
    if (raw) {
      setEndpoint(raw);
    }
  }, [pendingDeepLinkPair, consumePendingDeepLinkPair]);

  const submit = async (overrideInput?: string) => {
    const target = (overrideInput ?? endpoint).trim();
    if (!target) {
      setErr(rooms.connectInvalidInput);
      return;
    }
    setBusy(true);
    setErr("");
    const res = await pairDevice(target, secret.trim());
    setBusy(false);
    if (!res.ok) setErr(res.error || rooms.connectInvalidInput);
  };

  const handleScan = async () => {
    const scanned = await LmcpBridge.startQrScan();
    if (scanned) {
      setEndpoint(scanned);
      await submit(scanned);
    }
  };

  return (
    <ScrollView
      contentContainerStyle={[styles.container, { backgroundColor: tokens.bgApp }]}
      keyboardShouldPersistTaps="handled"
    >
      <View style={[styles.card, { backgroundColor: tokens.bgPanel, borderColor: tokens.border }]}>
        <Text style={[styles.brandTag, { color: tokens.accentText }]}>
          {copy.brand.name}
        </Text>
        <Text style={[styles.title, { color: tokens.textPrimary }]}>
          {rooms.connectAddComputerBtn}
        </Text>

        <Pressable
          onPress={handleScan}
          style={[styles.scanBtn, { backgroundColor: tokens.accent }]}
        >
          <QrCode size={18} color={tokens.accentForeground} strokeWidth={1.75} />
          <Text style={[styles.scanBtnText, { color: tokens.accentForeground }]}>
            {rooms.connectScanBtn}
          </Text>
        </Pressable>

        <View style={[styles.divider, { backgroundColor: tokens.border }]} />

        <Text style={[styles.fieldLabel, { color: tokens.textSecondary }]}>
          {rooms.connectManualSummary}
        </Text>
        <TextInput
          value={endpoint}
          onChangeText={setEndpoint}
          placeholder={rooms.connectEndpointPlaceholder}
          placeholderTextColor={tokens.textSecondary}
          autoCapitalize="none"
          autoCorrect={false}
          style={[
            styles.input,
            { backgroundColor: tokens.bgApp, borderColor: tokens.border, color: tokens.textPrimary },
          ]}
        />
        <TextInput
          value={secret}
          onChangeText={setSecret}
          placeholder={rooms.connectKeyPlaceholder}
          placeholderTextColor={tokens.textSecondary}
          secureTextEntry
          autoCapitalize="none"
          autoCorrect={false}
          style={[
            styles.input,
            { backgroundColor: tokens.bgApp, borderColor: tokens.border, color: tokens.textPrimary },
          ]}
        />

        {err ? <Text style={[styles.errText, { color: tokens.statusError }]}>{err}</Text> : null}

        <Pressable
          disabled={busy}
          onPress={() => void submit()}
          style={[
            styles.submitBtn,
            { borderColor: tokens.accentBorder, backgroundColor: tokens.accentSoftBg, opacity: busy ? 0.6 : 1 },
          ]}
        >
          {busy ? (
            <ActivityIndicator size="small" color={tokens.accentText} />
          ) : (
            <Link2 size={16} color={tokens.accentText} strokeWidth={1.75} />
          )}
          <Text style={[styles.submitText, { color: tokens.textPrimary }]}>
            {busy ? rooms.connectConnectingBtn : rooms.connectSubmitBtn}
          </Text>
        </Pressable>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: {
    flexGrow: 1,
    justifyContent: "center",
    padding: 18,
  },
  card: {
    borderWidth: 1,
    borderRadius: 3,
    padding: 18,
    gap: 12,
  },
  brandTag: {
    fontSize: DESIGN_METRICS.minFontSizePx,
    fontFamily: "ChakraPetch-Bold",
    letterSpacing: 1,
  },
  title: {
    fontSize: 20,
    fontFamily: "ChakraPetch-Bold",
  },
  scanBtn: {
    height: 44,
    borderRadius: 3,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  scanBtnText: {
    fontSize: 14,
    fontFamily: "ChakraPetch-Bold",
  },
  divider: {
    height: StyleSheet.hairlineWidth,
    marginVertical: 4,
  },
  fieldLabel: {
    fontSize: DESIGN_METRICS.minFontSizePx,
    fontFamily: "ChakraPetch-Medium",
  },
  input: {
    height: 42,
    borderWidth: 1,
    borderRadius: 3,
    paddingHorizontal: 10,
    fontSize: DESIGN_METRICS.minFontSizePx,
  },
  errText: {
    fontSize: DESIGN_METRICS.minFontSizePx,
  },
  submitBtn: {
    height: 42,
    borderWidth: 1,
    borderRadius: 3,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  submitText: {
    fontSize: 14,
    fontFamily: "ChakraPetch-SemiBold",
  },
});
