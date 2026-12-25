import React from "react";
import { StyleSheet, Text, View } from "react-native";
import type { BotAvatarState, ThemePaletteTokens } from "@localmcp/client-core";

const AVATAR_SWATCHES = [
  "#dfb053",
  "#3fb984",
  "#5a9ee5",
  "#d97c4e",
  "#9b7ee0",
  "#4bb5a8",
];

function hashColor(seed: string): string {
  let h = 0;
  for (let i = 0; i < seed.length; i += 1) {
    h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return AVATAR_SWATCHES[h % AVATAR_SWATCHES.length] ?? AVATAR_SWATCHES[0]!;
}

export function BotAvatarCard({
  name,
  botId,
  state = "idle",
  size = 32,
  tokens,
}: {
  readonly name: string;
  readonly botId: string;
  readonly state?: BotAvatarState;
  readonly size?: number;
  readonly tokens: ThemePaletteTokens;
}) {
  const initial = (name.trim().charAt(0) || botId.charAt(0) || "B").toUpperCase();
  const accent = hashColor(botId || name);
  const dotColor =
    state === "working" || state === "thinking"
      ? tokens.statusRunning
      : state === "waiting"
        ? tokens.statusWaiting
        : state === "blocked"
          ? tokens.statusError
          : state === "done"
            ? tokens.accent
            : tokens.textSecondary;

  return (
    <View
      style={[
        styles.card,
        {
          width: size,
          height: size,
          backgroundColor: tokens.bgSecondary,
          borderColor: state === "working" || state === "thinking" ? tokens.accent : tokens.border,
        },
      ]}
    >
      <Text style={[styles.glyph, { color: accent, fontSize: Math.max(13, Math.round(size * 0.44)) }]}>
        {initial}
      </Text>
      <View
        style={[
          styles.dot,
          {
            backgroundColor: dotColor,
            borderColor: tokens.bgPanel,
          },
        ]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: 3,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    position: "relative",
  },
  glyph: {
    fontFamily: "ChakraPetch-Bold",
  },
  dot: {
    position: "absolute",
    right: -2,
    bottom: -2,
    width: 9,
    height: 9,
    borderRadius: 2,
    borderWidth: 1.5,
  },
});
