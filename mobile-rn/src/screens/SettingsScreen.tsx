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
    themePref,
    setThemePref,
    localePref,
    setLocalePref,
    notifMode,
    setNotifMode,
    displayInfo,
    showToast,
  } = useAppStore();
  const rooms = copy.workbench.rooms;
  const [ver, setVer] = useState<AppVersionInfo>({
    versionName: "0.3.1-beta.34",
    versionCode: 605034,
    channel: "preview",
    packageName: "net.localmcp.mobile",
  });

  useEffect(() => {
    void LmcpBridge.getAppVersionInfo().then(setVer);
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

  return (
    <ScrollView style={[styles.root, { backgroundColor: tokens.bgApp }]} contentContainerStyle={styles.content}>
      <Text style={[styles.header, { color: tokens.textPrimary }]}>{rooms.meSettingsTitle}</Text>

      <View style={[styles.panel, { backgroundColor: tokens.bgPanel, borderColor: tokens.border }]}>
        <Text style={[styles.groupTitle, { color: tokens.accent }]}>{rooms.meAppearanceTag}</Text>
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
                    borderColor: active ? tokens.accent : tokens.border,
                    backgroundColor: active ? tokens.accentSoftBg : tokens.bgApp,
                  },
                ]}
              >
                <Text style={[styles.chipText, { color: active ? tokens.accent : tokens.textPrimary }]}>
                  {opt.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      <View style={[styles.panel, { backgroundColor: tokens.bgPanel, borderColor: tokens.border }]}>
        <Text style={[styles.groupTitle, { color: tokens.accent }]}>{rooms.meLanguageTag}</Text>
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
                    borderColor: active ? tokens.accent : tokens.border,
                    backgroundColor: active ? tokens.accentSoftBg : tokens.bgApp,
                  },
                ]}
              >
                <Text style={[styles.chipText, { color: active ? tokens.accent : tokens.textPrimary }]}>
                  {copy.lang[code]}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      <View style={[styles.panel, { backgroundColor: tokens.bgPanel, borderColor: tokens.border }]}>
        <Text style={[styles.groupTitle, { color: tokens.accent }]}>{rooms.meNotifTag}</Text>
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
                    borderColor: active ? tokens.accent : tokens.border,
                    backgroundColor: active ? tokens.accentSoftBg : tokens.bgApp,
                  },
                ]}
              >
                <Text style={[styles.chipText, { color: active ? tokens.accent : tokens.textPrimary }]}>
                  {opt.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      <View style={[styles.panel, { backgroundColor: tokens.bgPanel, borderColor: tokens.border }]}>
        <Text style={[styles.groupTitle, { color: tokens.textSecondary }]}>{rooms.meVersionRow}</Text>
        <Text style={[styles.valueText, { color: tokens.textPrimary }]}>
          {`${ver.versionName} (${ver.versionCode}) · ${Math.round(displayInfo.refreshRate)} Hz`}
        </Text>
        <Pressable
          onPress={() => {
            void LmcpBridge.checkForAppUpdate(true);
            showToast(copy.workbench.appUpdateChecking);
          }}
          style={[styles.actionBtn, { borderColor: tokens.accent, backgroundColor: tokens.accentSoftBg }]}
        >
          <Text style={[styles.chipText, { color: tokens.accent }]}>
            {copy.workbench.appUpdateCheck}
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
  actionBtn: {
    height: 36,
    borderWidth: 1,
    borderRadius: 3,
    alignItems: "center",
    justifyContent: "center",
  },
});
