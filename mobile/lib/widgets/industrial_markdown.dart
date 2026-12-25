import 'dart:collection';

import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:markdown/markdown.dart' as md;

import '../models/device_profile.dart';
import '../theme/lmcp_theme.dart';

class _MdCacheEntry {
  const _MdCacheEntry({required this.raw, required this.nodes});
  final String raw;
  final List<md.Node> nodes;
}

/// High-FPS cached Markdown renderer tailored to docs/DESIGN.md industrial prose:
/// - Parses GFM Markdown AST once per text string into a bounded true-LRU cache.
/// - Renders native Flutter widgets (selectable prose, sharp 3px code cards with copy,
///   horizontally-scrollable GFM tables, warm gold blockquotes).
class IndustrialMarkdownView extends StatelessWidget {
  const IndustrialMarkdownView({
    super.key,
    required this.data,
    this.copyCodeLabel = 'Copy',
    this.copiedLabel = 'Copied',
    this.baseUrl = '',
    this.imageHeaders = const <String, String>{},
    this.untrustedExternal = false,
    this.onOpenLink,
    this.onOpenImage,
  });

  final String data;
  final String copyCodeLabel;
  final String copiedLabel;
  final String baseUrl;
  final Map<String, String> imageHeaders;
  final bool untrustedExternal;
  final void Function(String url)? onOpenLink;
  final void Function(String src, String alt)? onOpenImage;

  static final LinkedHashMap<String, _MdCacheEntry> _astCache =
      LinkedHashMap<String, _MdCacheEntry>();
  static const int maxAstCache = 400;

  @visibleForTesting
  static int get debugCacheLength => _astCache.length;

  @visibleForTesting
  static int debugCacheHits = 0;

  @visibleForTesting
  static int debugCacheMisses = 0;

  @visibleForTesting
  static void debugResetCacheStats() {
    _astCache.clear();
    debugCacheHits = 0;
    debugCacheMisses = 0;
  }

  static List<md.Node> _parseCached(
    String text, {
    bool isDark = false,
    bool untrustedExternal = false,
  }) {
    final key = '${isDark ? 1 : 0}:${untrustedExternal ? 1 : 0}:${text.length}:${text.hashCode}';
    final hit = _astCache.remove(key);
    if (hit != null && hit.raw == text) {
      // Promote to MRU tail in O(1).
      _astCache[key] = hit;
      debugCacheHits += 1;
      return hit.nodes;
    }
    debugCacheMisses += 1;
    final doc = md.Document(
      extensionSet: md.ExtensionSet.gitHubFlavored,
      encodeHtml: untrustedExternal,
    );
    final nodes = doc.parseLines(text.replaceAll('\r\n', '\n').split('\n'));
    _astCache[key] = _MdCacheEntry(raw: text, nodes: nodes);
    while (_astCache.length > maxAstCache) {
      _astCache.remove(_astCache.keys.first);
    }
    return nodes;
  }

  @visibleForTesting
  static List<md.Node> parseForTest(
    String text, {
    bool isDark = false,
    bool untrustedExternal = false,
  }) =>
      _parseCached(text, isDark: isDark, untrustedExternal: untrustedExternal);

  /// Incrementally pre-parses prefetched assistant Markdown strings across microtasks
  /// so opening a heavy conversation never parses AST on the tap frame.
  static void prewarmBatch(List<String> texts, {bool isDark = true}) {
    var i = 0;
    void step() {
      if (i >= texts.length) return;
      final t = texts[i++];
      if (t.trim().isNotEmpty) {
        _parseCached(t, isDark: isDark);
      }
      Future<void>.delayed(Duration.zero, step);
    }
    Future<void>.delayed(Duration.zero, step);
  }

  @override
  Widget build(BuildContext context) {
    if (data.trim().isEmpty) return const SizedBox.shrink();
    final palette = context.lmcp;
    final dpr = MediaQuery.devicePixelRatioOf(context);
    final nodes = _parseCached(
      data,
      isDark: palette.isDark,
      untrustedExternal: untrustedExternal,
    );
    final blocks = <Widget>[];
    for (final node in nodes) {
      final w = _buildBlock(context, palette, node, dpr);
      if (w != null) {
        if (blocks.isNotEmpty) blocks.add(const SizedBox(height: 8));
        blocks.add(w);
      }
    }
    // Note: SelectionArea is mounted ONCE around the outer CustomScrollView in SessionDetailScreen.
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      mainAxisSize: MainAxisSize.min,
      children: blocks,
    );
  }

  Widget? _buildBlock(BuildContext context, LmcpPalette p, md.Node node, [double dpr = 2.0]) {
    if (node is md.Text) {
      final txt = node.text.trim();
      if (txt.isEmpty) return null;
      return Text(txt, style: TextStyle(fontSize: 15, height: 1.6, color: p.fg));
    }
    if (node is! md.Element) return null;

    switch (node.tag) {
      case 'h1':
      case 'h2':
      case 'h3':
      case 'h4':
      case 'h5':
      case 'h6':
        final size = node.tag == 'h1'
            ? 18.0
            : node.tag == 'h2'
                ? 16.5
                : 15.0;
        return Padding(
          padding: const EdgeInsets.only(top: 4, bottom: 2),
          child: Text.rich(
            TextSpan(children: _buildInlines(p, node.children)),
            style: TextStyle(
              fontSize: size,
              fontWeight: FontWeight.w700,
              height: 1.35,
              color: p.fg,
            ),
          ),
        );

      case 'p':
        return Text.rich(
          TextSpan(children: _buildInlines(p, node.children)),
          style: TextStyle(fontSize: 15, height: 1.62, color: p.fg),
        );

      case 'pre':
        return _buildCodeBlock(context, p, node);

      case 'blockquote':
        final inner = <Widget>[];
        for (final child in node.children ?? const <md.Node>[]) {
          final w = _buildBlock(context, p, child);
          if (w != null) inner.add(w);
        }
        return Container(
          width: double.infinity,
          padding: const EdgeInsets.fromLTRB(12, 8, 10, 8),
          decoration: BoxDecoration(
            color: p.elevated,
            border: Border(left: BorderSide(color: p.gold, width: 3)),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: inner,
          ),
        );

      case 'ul':
      case 'ol':
        final isOrdered = node.tag == 'ol';
        final items = (node.children ?? const <md.Node>[])
            .whereType<md.Element>()
            .where((e) => e.tag == 'li')
            .toList(growable: false);
        return Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            for (var i = 0; i < items.length; i++)
              Padding(
                padding: EdgeInsets.only(bottom: i == items.length - 1 ? 0 : 4),
                child: Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    SizedBox(
                      width: 22,
                      child: Text(
                        isOrdered ? '${i + 1}.' : '•',
                        style: TextStyle(
                          fontSize: 14,
                          fontWeight: FontWeight.w600,
                          color: p.gold,
                          height: 1.55,
                        ),
                      ),
                    ),
                    Expanded(
                      child: Text.rich(
                        TextSpan(children: _buildInlines(p, items[i].children)),
                        style: TextStyle(fontSize: 15, height: 1.55, color: p.fg),
                      ),
                    ),
                  ],
                ),
              ),
          ],
        );

      case 'table':
        return _buildTable(p, node);

      case 'hr':
        return Divider(color: p.borderStrong, height: 14, thickness: 1);

      default:
        final text = node.textContent.trim();
        if (text.isEmpty) return null;
        return Text(text, style: TextStyle(fontSize: 15, height: 1.55, color: p.fg));
    }
  }

  Widget _buildCodeBlock(BuildContext context, LmcpPalette p, md.Element preEl) {
    String lang = '';
    String code = preEl.textContent;
    if (preEl.children != null && preEl.children!.isNotEmpty) {
      final first = preEl.children!.first;
      if (first is md.Element && first.tag == 'code') {
        code = first.textContent;
        final cls = first.attributes['class'] ?? '';
        if (cls.startsWith('language-')) {
          lang = cls.substring('language-'.length);
        }
      }
    }
    code = code.replaceFirst(RegExp(r'\n$'), '');

    return Container(
      width: double.infinity,
      decoration: BoxDecoration(
        color: p.codeBg,
        border: Border.all(color: p.borderStrong, width: 1),
        borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Container(
            height: 32,
            padding: const EdgeInsets.symmetric(horizontal: 10),
            decoration: BoxDecoration(
              color: p.elevated,
              border: Border(bottom: BorderSide(color: p.border, width: 1)),
            ),
            child: Row(
              children: [
                Text(
                  lang.isEmpty ? 'code' : lang,
                  style: TextStyle(
                    fontSize: 13,
                    fontFamily: 'monospace',
                    color: p.muted,
                    fontWeight: FontWeight.w500,
                  ),
                ),
                const Spacer(),
                InkWell(
                  onTap: () {
                    Clipboard.setData(ClipboardData(text: code));
                    ScaffoldMessenger.of(context)
                      ..hideCurrentSnackBar()
                      ..showSnackBar(
                        SnackBar(
                          content: Text(copiedLabel),
                          duration: const Duration(milliseconds: 1400),
                        ),
                      );
                  },
                  child: Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 4),
                    child: Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Icon(LucideIcons.copy, size: 13, color: p.muted),
                        const SizedBox(width: 4),
                        Text(copyCodeLabel, style: TextStyle(fontSize: 13, color: p.muted)),
                      ],
                    ),
                  ),
                ),
              ],
            ),
          ),
          SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            padding: const EdgeInsets.all(10),
            child: Text(
              code,
              style: TextStyle(
                fontFamily: 'monospace',
                fontSize: 13.5,
                height: 1.5,
                color: p.fg,
              ),
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildTable(LmcpPalette p, md.Element tableEl) {
    final rows = <List<md.Element>>[];
    bool hasHeader = false;

    for (final section in (tableEl.children ?? const <md.Node>[]).whereType<md.Element>()) {
      if (section.tag == 'thead') hasHeader = true;
      for (final tr in (section.children ?? const <md.Node>[]).whereType<md.Element>()) {
        if (tr.tag != 'tr') continue;
        final cells = (tr.children ?? const <md.Node>[])
            .whereType<md.Element>()
            .where((c) => c.tag == 'th' || c.tag == 'td')
            .toList(growable: false);
        if (cells.isNotEmpty) rows.add(cells);
      }
    }
    if (rows.isEmpty) return const SizedBox.shrink();

    final colCount = rows.fold<int>(0, (m, r) => r.length > m ? r.length : m);
    if (colCount == 0) return const SizedBox.shrink();

    return Container(
      decoration: BoxDecoration(
        border: Border.all(color: p.borderStrong, width: 1),
        borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
      ),
      child: SingleChildScrollView(
        scrollDirection: Axis.horizontal,
        child: Table(
          defaultColumnWidth: const IntrinsicColumnWidth(),
          border: TableBorder.symmetric(
            inside: BorderSide(color: p.border, width: 1),
          ),
          children: [
            for (var rIdx = 0; rIdx < rows.length; rIdx++)
              TableRow(
                decoration: BoxDecoration(
                  color: (hasHeader && rIdx == 0)
                      ? p.elevated
                      : (rIdx.isEven ? p.surface : p.bg),
                ),
                children: [
                  for (var cIdx = 0; cIdx < colCount; cIdx++)
                    ConstrainedBox(
                      constraints: const BoxConstraints(minWidth: 76, maxWidth: 220),
                      child: Padding(
                        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 7),
                        child: Text.rich(
                          TextSpan(
                            children: cIdx < rows[rIdx].length
                                ? _buildInlines(p, rows[rIdx][cIdx].children)
                                : const <InlineSpan>[],
                          ),
                          style: TextStyle(
                            fontSize: 13.5,
                            height: 1.45,
                            fontWeight: (hasHeader && rIdx == 0) ? FontWeight.w600 : FontWeight.w400,
                            color: p.fg,
                          ),
                        ),
                      ),
                    ),
                ],
              ),
          ],
        ),
      ),
    );
  }

  List<InlineSpan> _buildInlines(LmcpPalette p, List<md.Node>? nodes) {
    if (nodes == null || nodes.isEmpty) return const <InlineSpan>[];
    final spans = <InlineSpan>[];
    for (final n in nodes) {
      if (n is md.Text) {
        spans.add(TextSpan(text: n.text));
      } else if (n is md.Element) {
        switch (n.tag) {
          case 'strong':
          case 'b':
            spans.add(TextSpan(
              children: _buildInlines(p, n.children),
              style: const TextStyle(fontWeight: FontWeight.w700),
            ));
            break;
          case 'em':
          case 'i':
            spans.add(TextSpan(
              children: _buildInlines(p, n.children),
              style: const TextStyle(fontStyle: FontStyle.italic),
            ));
            break;
          case 'del':
            spans.add(TextSpan(
              children: _buildInlines(p, n.children),
              style: const TextStyle(decoration: TextDecoration.lineThrough),
            ));
            break;
          case 'code':
            spans.add(
              TextSpan(
                text: ' ${n.textContent} ',
                style: TextStyle(
                  fontFamily: 'monospace',
                  fontSize: 13.5,
                  backgroundColor: p.elevated,
                  color: p.isDark ? p.gold : const Color(0xFF7D5408),
                ),
              ),
            );
            break;
          case 'a':
            final href = (n.attributes['href'] ?? '').trim();
            final linkColor = p.isDark ? p.gold : const Color(0xFF7D5408);
            final linkLabel = n.textContent;
            if (href.isNotEmpty && onOpenLink != null) {
              spans.add(
                WidgetSpan(
                  alignment: PlaceholderAlignment.baseline,
                  baseline: TextBaseline.alphabetic,
                  child: InkWell(
                    onTap: () => onOpenLink!(href),
                    child: Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 1.5),
                      child: Text(
                        linkLabel,
                        style: TextStyle(
                          fontSize: 15,
                          color: linkColor,
                          decoration: TextDecoration.underline,
                          decorationColor: linkColor,
                        ),
                      ),
                    ),
                  ),
                ),
              );
            } else {
              spans.add(
                TextSpan(
                  children: _buildInlines(p, n.children),
                  style: TextStyle(
                    color: linkColor,
                    decoration: TextDecoration.underline,
                    decorationColor: linkColor,
                  ),
                ),
              );
            }
            break;
          case 'img':
            final rawSrc = (n.attributes['src'] ?? '').trim();
            final alt = (n.attributes['alt'] ?? 'image').trim();
            if (rawSrc.isNotEmpty) {
              final resolved = EndpointPolicy.resolveSafeHttpUrl(rawSrc, baseUrl);
              if (resolved == null) {
                spans.add(
                  WidgetSpan(
                    child: Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 4),
                      child: Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Icon(LucideIcons.image, size: 14, color: p.muted),
                          const SizedBox(width: 6),
                          Flexible(
                            child: Text(alt, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 13, color: p.muted)),
                          ),
                        ],
                      ),
                    ),
                  ),
                );
                break;
              }
              final safeHeaders = (baseUrl.isNotEmpty &&
                      imageHeaders.isNotEmpty &&
                      EndpointPolicy.isSameOrigin(resolved, baseUrl))
                  ? imageHeaders
                  : null;
              spans.add(
                WidgetSpan(
                  child: Padding(
                    padding: const EdgeInsets.symmetric(vertical: 6),
                    child: InkWell(
                      onTap: onOpenImage != null ? () => onOpenImage!(resolved, alt) : null,
                      borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
                      child: ClipRRect(
                        borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
                        child: Container(
                          constraints: const BoxConstraints(maxWidth: 280, maxHeight: 200),
                          decoration: BoxDecoration(
                            color: p.elevated,
                            border: Border.all(color: p.borderStrong),
                            borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
                          ),
                          child: Image.network(
                            resolved,
                            headers: safeHeaders,
                            cacheWidth: 720,
                            gaplessPlayback: true,
                            fit: BoxFit.cover,
                            errorBuilder: (_, _, _) => Padding(
                              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                              child: Row(
                                mainAxisSize: MainAxisSize.min,
                                children: [
                                  Icon(LucideIcons.image, size: 14, color: p.muted),
                                  const SizedBox(width: 6),
                                  Flexible(
                                    child: Text(alt, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 13, color: p.muted)),
                                  ),
                                ],
                              ),
                            ),
                          ),
                        ),
                      ),
                    ),
                  ),
                ),
              );
            }
            break;
          case 'br':
            spans.add(const TextSpan(text: '\n'));
            break;
          default:
            spans.addAll(_buildInlines(p, n.children));
        }
      }
    }
    return spans;
  }
}
