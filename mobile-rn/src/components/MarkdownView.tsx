import React, { useMemo } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Copy } from "lucide-react-native";
import { DESIGN_METRICS, type ThemePaletteTokens } from "@localmcp/client-core";
import { LmcpBridge } from "../native/bridge";

interface Block {
  readonly kind: "code" | "heading" | "text";
  readonly content: string;
  readonly lang?: string;
}

function parseBlocks(raw: string): Block[] {
  const lines = String(raw || "").split(/\r?\n/);
  const blocks: Block[] = [];
  let inCode = false;
  let codeLang = "";
  let buf: string[] = [];

  const flushText = () => {
    if (buf.length > 0) {
      blocks.push({ kind: "text", content: buf.join("\n") });
      buf = [];
    }
  };

  for (const line of lines) {
    if (line.trim().startsWith("```")) {
      if (inCode) {
        blocks.push({ kind: "code", content: buf.join("\n"), lang: codeLang });
        buf = [];
        inCode = false;
        codeLang = "";
      } else {
        flushText();
        inCode = true;
        codeLang = line.trim().slice(3).trim();
      }
      continue;
    }
    if (inCode) {
      buf.push(line);
      continue;
    }
    if (/^#{1,3}\s+/.test(line)) {
      flushText();
      blocks.push({ kind: "heading", content: line.replace(/^#{1,3}\s+/, "") });
      continue;
    }
    buf.push(line);
  }
  if (buf.length > 0) {
    blocks.push({ kind: inCode ? "code" : "text", content: buf.join("\n"), lang: codeLang });
  }
  return blocks;
}

function renderInlineSegments(text: string, tokens: ThemePaletteTokens, keyPrefix: string) {
  const parts = String(text || "").split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.map((part, idx) => {
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return (
        <Text key={`${keyPrefix}_b_${idx}`} style={[styles.bold, { color: tokens.textPrimary }]}>
          {part.slice(2, -2)}
        </Text>
      );
    }
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
      return (
        <Text
          key={`${keyPrefix}_i_${idx}`}
          style={[styles.inlineCode, { backgroundColor: tokens.bgSecondary, color: tokens.accent }]}
        >
          {part.slice(1, -1)}
        </Text>
      );
    }
    return part;
  });
}

export function MarkdownView({
  text,
  tokens,
  copyLabel,
  onCopied,
}: {
  readonly text: string;
  readonly tokens: ThemePaletteTokens;
  readonly copyLabel: string;
  readonly onCopied?: () => void;
}) {
  const blocks = useMemo(() => parseBlocks(text), [text]);

  return (
    <View style={styles.root}>
      {blocks.map((block, idx) => {
        if (block.kind === "code") {
          return (
            <View
              key={`c_${idx}`}
              style={[styles.codeCard, { backgroundColor: tokens.bgApp, borderColor: tokens.border }]}
            >
              <View style={[styles.codeHeader, { borderBottomColor: tokens.border }]}>
                <Text style={[styles.codeLang, { color: tokens.textSecondary }]}>
                  {block.lang || "code"}
                </Text>
                <Pressable
                  onPress={() => {
                    void LmcpBridge.copyToClipboard(block.content);
                    onCopied?.();
                  }}
                  style={styles.copyBtn}
                >
                  <Copy size={13} color={tokens.textSecondary} strokeWidth={1.75} />
                  <Text style={[styles.copyText, { color: tokens.textSecondary }]}>{copyLabel}</Text>
                </Pressable>
              </View>
              <Text style={[styles.codeBody, { color: tokens.textPrimary }]} selectable>
                {block.content}
              </Text>
            </View>
          );
        }
        if (block.kind === "heading") {
          return (
            <Text key={`h_${idx}`} style={[styles.heading, { color: tokens.textPrimary }]} selectable>
              {block.content}
            </Text>
          );
        }
        return (
          <Text key={`t_${idx}`} style={[styles.body, { color: tokens.textPrimary }]} selectable>
            {renderInlineSegments(block.content, tokens, `t_${idx}`)}
          </Text>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    gap: 6,
  },
  heading: {
    fontSize: 15,
    fontFamily: "ChakraPetch-Bold",
    lineHeight: 22,
  },
  body: {
    fontSize: 14,
    lineHeight: 21,
  },
  bold: {
    fontWeight: "700",
  },
  inlineCode: {
    fontFamily: "monospace",
    fontSize: DESIGN_METRICS.minFontSizePx,
  },
  codeCard: {
    borderWidth: 1,
    borderRadius: 3,
    overflow: "hidden",
  },
  codeHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  codeLang: {
    fontSize: DESIGN_METRICS.minFontSizePx,
    fontFamily: "ChakraPetch-Medium",
  },
  copyBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  copyText: {
    fontSize: DESIGN_METRICS.minFontSizePx,
  },
  codeBody: {
    padding: 8,
    fontSize: DESIGN_METRICS.minFontSizePx,
    fontFamily: "monospace",
    lineHeight: 19,
  },
});
