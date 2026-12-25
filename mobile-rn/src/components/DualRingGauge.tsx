import React from "react";
import { Pressable, StyleSheet, View } from "react-native";
import Svg, { Circle } from "react-native-svg";
import type { QuotaTelemetry, ThemePaletteTokens } from "@localmcp/client-core";

export function DualRingGauge({
  quota,
  tokens,
  onPress,
}: {
  readonly quota: QuotaTelemetry | null;
  readonly tokens: ThemePaletteTokens;
  readonly onPress?: () => void;
}) {
  const ctxPct = quota?.ctxPct;
  const quotaPct = quota?.quotaPct;
  const outerRatio = typeof ctxPct === "number" && Number.isFinite(ctxPct) ? Math.max(0, Math.min(1, ctxPct / 100)) : 0;
  const innerRatio = typeof quotaPct === "number" && Number.isFinite(quotaPct) ? Math.max(0, Math.min(1, quotaPct / 100)) : 0;
  const size = 26;
  const cx = size / 2;
  const rOuter = 10.5;
  const rInner = 6.5;
  const cOuter = 2 * Math.PI * rOuter;
  const cInner = 2 * Math.PI * rInner;

  return (
    <Pressable onPress={onPress} style={[styles.wrap, { borderColor: tokens.border, backgroundColor: tokens.bgSecondary }]}>
      <View style={styles.svgBox}>
        <Svg width={size} height={size}>
          <Circle cx={cx} cy={cx} r={rOuter} stroke={tokens.border} strokeWidth={2} fill="none" />
          <Circle
            cx={cx}
            cy={cx}
            r={rOuter}
            stroke={tokens.accentBorder}
            strokeWidth={2}
            fill="none"
            strokeDasharray={`${cOuter} ${cOuter}`}
            strokeDashoffset={cOuter * (1 - outerRatio)}
            rotation={-90}
            origin={`${cx},${cx}`}
          />
          <Circle cx={cx} cy={cx} r={rInner} stroke={tokens.border} strokeWidth={2} fill="none" />
          <Circle
            cx={cx}
            cy={cx}
            r={rInner}
            stroke={tokens.statusRunning}
            strokeWidth={2}
            fill="none"
            strokeDasharray={`${cInner} ${cInner}`}
            strokeDashoffset={cInner * (1 - innerRatio)}
            rotation={-90}
            origin={`${cx},${cx}`}
          />
        </Svg>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  wrap: {
    width: 32,
    height: 32,
    borderRadius: 3,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  svgBox: {
    width: 26,
    height: 26,
  },
});
