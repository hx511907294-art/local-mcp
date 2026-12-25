import React, { useEffect, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import {
  DESIGN_METRICS,
  SUPPORTED_LOCALE_CODES,
  type NotificationMode,
  type ThemePreference,
  type UiLocalePreference,
} from "@localmcp/client-core";
import { LmcpBridge, type AppVersionInfo } from "../native/bridge";
import { useAppStore } from "../state/AppStore";

export function SettingsScreen() {
  const {
    copy,
    tokens,
    devices,
    themePref,
    setThemePref,
    localePref,
    setLocalePref,
    notifMode,
    setNotifMode,
    displayInfo,
    appUpdateState,
    setActiveTab,
    showToast,
  } = useAppStore();
  const rooms = copy.workbench.rooms;
  const [ver, setVer] = useState<AppVersionInfo>({
    versionName: "0.3.1-beta.34",
    versionCode: 605034,
    channel: "preview",
    packageName: "net.localmcp.mobile",
  });
  const [channel, setChannel] = useState<"preview" | "stable">("preview");

  useEffect(() => {
    void LmcpBridge.getAppVersionInfo().then((info) => {
      setVer(info);
      setChannel(info.channel === "stable" ? "stable" : "preview");
    });
  }, []);

  const themeOptions: readonly { id: ThemePreference; label: string }[] = [
    { id: "auto", label: copy.theme.auto },
    { id: "light", label: copy.theme.light },
    { id: "dark", label: copy.theme.dark },
  ];

  const notifOptions: readonly { id: NotificationMode; label: string }[] = [
    { id: "all", label: rooms.meNotifAllShort },
    { id: "action_only", label: rooms.meNotifActionShort },
    { id: "off", label: rooms.meNotifOffShort },
  ];

  const localeOptions: readonly UiLocalePreference[] = ["auto", ...SUPPORTED_LOCALE_CODES];

  const switchChannel = async (next: "preview" | "stable") => {
    setChannel(next);
    await LmcpBridge.setUpdateChannel(next);
    showToast(
      `${copy.workbench.appUpdateChannelSwitched}${
        next === "preview" ? copy.workbench.appUpdateChannelPreview : copy.workbench.appUpdateChannelStable
      }`
    );
  };

  const updateStatusLabel = (() => {
    const st = String(appUpdateState.status || "").toLowerCase();
    if (st === "checking") return copy.workbench.appUpdateChecking;
    if (st === "downloading") return `${copy.workbench.appUpdateDownloading} ${Math.round(Number(appUpdateState.progress || 0))}%`;
    if (st === "verifying") return copy.workbench.appUpdateVerifying;
    if (st === "installing") return copy.workbench.appUpdateInstalling;
    if (st === "available" && appUpdateState.latestVersion) {
      return `${copy.workbench.appUpdateAvailable}: ${appUpdateState.latestVersion}`;
    }
    if (st === "up_to_date") return copy.workbench.appUpdateUpToDate;
    if (st === "error") return appUpdateState.error || copy.workbench.appUpdateFailed;
    return "";
  })();

  return (
    <ScrollView style={[styles.root, { backgroundColor: tokens.bgApp }]} contentContainerStyle={styles.content}>
      <Text style={[styles.header, { color: tokens.textPrimary }]}>{rooms.meSettingsTitle}</Text>

      <View style={[styles.panel, { backgroundColor: tokens.bgPanel, borderColor: tokens.border }]}>
        <Text style={[styles.groupTitle, { color: tokens.accentText }]}>{rooms.meAppearanceTag}</Text>
        <View style={styles.chipGrid}>
          {themeOptions.map((opt) => {
            const active = themePref === opt.id;
            return (
              <Pressable
                key={opt.id}
                onPress={() => setThemePref(opt.id)}
                style={[
                  styles.chip,
                  {
                    borderColor: active ? tokens.accentBorder : tokens.border,
                    backgroundColor: active ? tokens.accentSoftBg : tokens.bgApp,
                  },
                ]}
              >
                <Text style={[styles.chipText, { color: active ? tokens.accentText : tokens.textPrimary }]}>
                  {opt.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      <View style={[styles.panel, { backgroundColor: tokens.bgPanel, borderColor: tokens.border }]}>
        <Text style={[styles.groupTitle, { color: tokens.accentText }]}>{rooms.meLanguageTag}</Text>
        <View style={styles.chipGrid}>
          {localeOptions.map((code) => {
            const active = localePref === code;
            return (
              <Pressable
                key={code}
                onPress={() => setLocalePref(code)}
                style={[
                  styles.chip,
                  {
                    borderColor: active ? tokens.accentBorder : tokens.border,
                    backgroundColor: active ? tokens.accentSoftBg : tokens.bgApp,
                  },
                ]}
              >
                <Text style={[styles.chipText, { color: active ? tokens.accentText : tokens.textPrimary }]}>
                  {copy.lang[code]}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      <View style={[styles.panel, { backgroundColor: tokens.bgPanel, borderColor: tokens.border }]}>
        <Text style={[styles.groupTitle, { color: tokens.accentText }]}>{rooms.meNotifTag}</Text>
        <View style={styles.chipGrid}>
          {notifOptions.map((opt) => {
            const active = notifMode === opt.id;
            return (
              <Pressable
                key={opt.id}
                onPress={() => setNotifMode(opt.id)}
                style={[
                  styles.chip,
                  {
                    borderColor: active ? tokens.accentBorder : tokens.border,
                    backgroundColor: active ? tokens.accentSoftBg : tokens.bgApp,
                  },
                ]}
              >
                <Text style={[styles.chipText, { color: active ? tokens.accentText : tokens.textPrimary }]}>
                  {opt.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      <View style={[styles.panel, { backgroundColor: tokens.bgPanel, borderColor: tokens.border }]}>
        <Text style={[styles.groupTitle, { color: tokens.accentText }]}>
          {copy.workbench.peers.pairedDevicesSettingsRow}
        </Text>
        <Pressable
          onPress={() => setActiveTab("connect")}
          style={[styles.actionBtn, { borderColor: tokens.border, backgroundColor: tokens.bgApp }]}
        >
          <Text style={[styles.chipText, { color: tokens.textPrimary }]}>
            {`${rooms.connectDevicesTag} (${devices.length})`}
          </Text>
        </Pressable>
      </View>

      <View style={[styles.panel, { backgroundColor: tokens.bgPanel, borderColor: tokens.border }]}>
        <Text style={[styles.groupTitle, { color: tokens.textSecondary }]}>{rooms.meVersionRow}</Text>
        <Text style={[styles.valueText, { color: tokens.textPrimary }]}>
          {`${ver.versionName} (${ver.versionCode}) · ${Math.round(displayInfo.refreshRate)} Hz`}
        </Text>
        <Text style={[styles.metaText, { color: tokens.textSecondary }]}>
          {copy.workbench.appUpdateChannelLabel}
        </Text>
        <View style={styles.chipGrid}>
          {(["preview", "stable"] as const).map((ch) => {
            const active = channel === ch;
            return (
              <Pressable
                key={ch}
                onPress={() => void switchChannel(ch)}
                style={[
                  styles.chip,
                  {
                    borderColor: active ? tokens.accentBorder : tokens.border,
                    backgroundColor: active ? tokens.accentSoftBg : tokens.bgApp,
                  },
                ]}
              >
                <Text style={[styles.chipText, { color: active ? tokens.accentText : tokens.textPrimary }]}>
                  {ch === "preview"
                    ? copy.workbench.appUpdateChannelPreview
                    : copy.workbench.appUpdateChannelStable}
                </Text>
              </Pressable>
            );
          })}
        </View>
        {updateStatusLabel ? (
          <Text style={[styles.metaText, { color: tokens.accentText }]}>{updateStatusLabel}</Text>
        ) : null}
        <Pressable
          onPress={() => {
            if (appUpdateState.status === "available") {
              void LmcpBridge.startAppUpdate();
            } else {
              void LmcpBridge.checkForAppUpdate(true);
              showToast(copy.workbench.appUpdateChecking);
            }
          }}
          style={[styles.actionBtn, { borderColor: tokens.accentBorder, backgroundColor: tokens.accentSoftBg }]}
        >
          <Text style={[styles.chipText, { color: tokens.accentText }]}>
            {appUpdateState.status === "available"
              ? copy.workbench.appUpdateNow
              : copy.workbench.appUpdateCheck}
          </Text>
        </Pressable>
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
  header: {
    fontSize: 18,
    fontFamily: "ChakraPetch-Bold",
    paddingBottom: 2,
  },
  panel: {
    borderWidth: 1,
    borderRadius: 3,
    padding: 12,
    gap: 8,
  },
  groupTitle: {
    fontSize: DESIGN_METRICS.minFontSizePx,
    fontFamily: "ChakraPetch-Bold",
  },
  chipGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
  },
  chip: {
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderWidth: 1,
    borderRadius: 3,
  },
  chipText: {
    fontSize: DESIGN_METRICS.minFontSizePx,
    fontFamily: "ChakraPetch-SemiBold",
  },
  valueText: {
    fontSize: 14,
    fontFamily: "ChakraPetch-Medium",
  },
  metaText: {
    fontSize: DESIGN_METRICS.minFontSizePx,
  },
  actionBtn: {
    height: 36,
    borderWidth: 1,
    borderRadius: 3,
    alignItems: "center",
    justifyContent: "center",
  },
});
