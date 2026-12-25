import React, { useMemo } from "react";
import { Image, Pressable, StyleSheet, Text, View } from "react-native";
import { AlertTriangle, Copy, ExternalLink } from "lucide-react-native";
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

function isSafeHttpUrl(raw: string): boolean {
  return /^https?:\/\/[^\s"'<>]+$/i.test(String(raw || "").trim());
}

const INLINE_TOKEN_RE = /(!\[[^\]]*\]\(https?:\/\/[^)\s]+\)|\[[^\]]+\]\(https?:\/\/[^)\s]+\)|\*\*[^*]+\*\*|`[^`]+`)/g;
const FILE_REF_RE = /^(?:[a-zA-Z]:[\\/]|[./])?[A-Za-z0-9_.\-/\\]+\.[A-Za-z0-9]{1,10}(?::(\d+))?$/;

function renderInlineSegments(
  text: string,
  tokens: ThemePaletteTokens,
  keyPrefix: string,
  onOpenUrl?: (url: string) => void,
  onOpenFileRef?: (filePath: string) => void
) {
  const parts = String(text || "").split(INLINE_TOKEN_RE);
  return parts.map((part, idx) => {
    if (!part) return null;
    if (part.startsWith("![") && part.includes("](") && part.endsWith(")")) {
      const m = part.match(/^!\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)$/);
      if (m && isSafeHttpUrl(m[2])) {
        return (
          <Text
            key={`${keyPrefix}_img_${idx}`}
            style={[styles.linkText, { color: tokens.accentText }]}
            onPress={() => onOpenUrl?.(m[2])}
          >
            {m[1] || m[2]}
          </Text>
        );
      }
    }
    if (part.startsWith("[") && part.includes("](") && part.endsWith(")")) {
      const m = part.match(/^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/);
      if (m && isSafeHttpUrl(m[2])) {
        return (
          <Text
            key={`${keyPrefix}_lnk_${idx}`}
            style={[styles.linkText, { color: tokens.accentText }]}
            onPress={() => onOpenUrl?.(m[2])}
          >
            {m[1]}
          </Text>
        );
      }
    }
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return (
        <Text key={`${keyPrefix}_b_${idx}`} style={[styles.bold, { color: tokens.textPrimary }]}>
          {part.slice(2, -2)}
        </Text>
      );
    }
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
      const inner = part.slice(1, -1);
      const isFileRef = Boolean(onOpenFileRef && FILE_REF_RE.test(inner.trim()) && !inner.includes(" "));
      if (isFileRef) {
        const cleanPath = inner.trim().replace(/:\d+$/, "");
        return (
          <Text
            key={`${keyPrefix}_f_${idx}`}
            onPress={() => onOpenFileRef?.(cleanPath)}
            style={[styles.inlineCode, styles.linkText, { backgroundColor: tokens.bgSecondary, color: tokens.accentText }]}
          >
            {inner}
          </Text>
        );
      }
      return (
        <Text
          key={`${keyPrefix}_i_${idx}`}
          style={[styles.inlineCode, { backgroundColor: tokens.bgSecondary, color: tokens.accentText }]}
        >
          {inner}
        </Text>
      );
    }
    return part;
  });
}

function extractImageUrls(raw: string): readonly { alt: string; url: string }[] {
  const out: { alt: string; url: string }[] = [];
  const re = /!\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(String(raw || ""))) !== null && out.length < 4) {
    if (isSafeHttpUrl(match[2])) {
      out.push({ alt: match[1] || "", url: match[2] });
    }
  }
  return out;
}

export function MarkdownView({
  text,
  tokens,
  copyLabel,
  codeLabel,
  untrustedExternal = false,
  untrustedNoticeText = "",
  onCopied,
  onOpenFileRef,
}: {
  readonly text: string;
  readonly tokens: ThemePaletteTokens;
  readonly copyLabel: string;
  readonly codeLabel: string;
  readonly untrustedExternal?: boolean;
  readonly untrustedNoticeText?: string;
  readonly onCopied?: () => void;
  readonly onOpenFileRef?: (filePath: string) => void;
}) {
  const blocks = useMemo(() => parseBlocks(text), [text]);
  const images = useMemo(() => (untrustedExternal ? [] : extractImageUrls(text)), [text, untrustedExternal]);

  const handleOpenUrl = (url: string) => {
    if (!isSafeHttpUrl(url)) return;
    void LmcpBridge.openExternalUrl(url);
  };

  return (
    <View style={styles.root}>
      {untrustedExternal && untrustedNoticeText ? (
        <View style={[styles.warnStrip, { borderColor: tokens.statusWaiting, backgroundColor: tokens.bgSecondary }]}>
          <AlertTriangle size={13} color={tokens.statusWaiting} strokeWidth={1.75} />
          <Text style={[styles.warnText, { color: tokens.textSecondary }]} numberOfLines={2}>
            {untrustedNoticeText}
          </Text>
        </View>
      ) : null}
      {blocks.map((block, idx) => {
        if (block.kind === "code") {
          return (
            <View
              key={`c_${idx}`}
              style={[styles.codeCard, { backgroundColor: tokens.bgApp, borderColor: tokens.border }]}
            >
              <View style={[styles.codeHeader, { borderBottomColor: tokens.border }]}>
                <Text style={[styles.codeLang, { color: tokens.textSecondary }]}>
                  {block.lang || codeLabel}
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
            {renderInlineSegments(block.content, tokens, `t_${idx}`, handleOpenUrl, untrustedExternal ? undefined : onOpenFileRef)}
          </Text>
        );
      })}
      {images.length > 0 ? (
        <View style={styles.imgRow}>
          {images.map((img, i) => (
            <Pressable
              key={`img_${i}`}
              onPress={() => handleOpenUrl(img.url)}
              style={[styles.imgCard, { borderColor: tokens.border, backgroundColor: tokens.bgApp }]}
            >
              <Image source={{ uri: img.url }} style={styles.imgThumb} resizeMode="cover" />
              <ExternalLink size={12} color={tokens.accentText} strokeWidth={1.75} />
            </Pressable>
          ))}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    gap: 6,
  },
  warnStrip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderWidth: 1,
    borderRadius: 3,
  },
  warnText: {
    flex: 1,
    fontSize: DESIGN_METRICS.minFontSizePx,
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
  linkText: {
    textDecorationLine: "underline",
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
  imgRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
    marginTop: 4,
  },
  imgCard: {
    borderWidth: 1,
    borderRadius: 3,
    overflow: "hidden",
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingRight: 6,
  },
  imgThumb: {
    width: 72,
    height: 54,
  },
});
