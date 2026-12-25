import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter/services.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:material_ui/material_ui.dart';

import '../../l10n/app_copy.dart';
import '../../services/api_client.dart';
import '../../services/native_host.dart';
import '../../theme/lmcp_theme.dart';
import '../../widgets/industrial_markdown.dart';
import 'native_video_player_sheet.dart';
import 'workspace_webview_sheet.dart';

class ParsedFileCitation {
  const ParsedFileCitation({
    required this.path,
    this.startLine = 0,
    this.endLine = 0,
  });

  final String path;
  final int startLine;
  final int endLine;
}

/// Parses `file:///path#L10-L20`, `/api/ui/workspace/file-raw?path=...`, or
/// relative workspace file paths with optional `#L12` / `:12` anchors.
ParsedFileCitation? parseFileCitationUrl(String rawUrl, {String trustedOrigin = ''}) {
  final raw = rawUrl.trim();
  if (raw.isEmpty) return null;

  final lower = raw.toLowerCase();
  if (lower.startsWith('javascript:') ||
      lower.startsWith('data:') ||
      lower.startsWith('intent:') ||
      lower.startsWith('vbscript:') ||
      raw.startsWith('//')) {
    return null;
  }

  // Case 1: file:///... or file://localhost/...
  if (lower.startsWith('file://')) {
    final uri = Uri.tryParse(raw);
    if (uri == null) return null;
    var p = Uri.decodeComponent(uri.path);
    // Strip leading slash on Windows drive paths like /C:/repo/file.dart
    if (RegExp(r'^/[A-Za-z]:/').hasMatch(p)) {
      p = p.substring(1);
    }
    if (p.trim().isEmpty) return null;
    final range = _parseLineAnchor(uri.fragment);
    return ParsedFileCitation(path: p, startLine: range.$1, endLine: range.$2);
  }

  // Case 2: same-origin /api/ui/workspace/file-raw?path=... or relative /api/ui/workspace/file-raw
  if (raw.contains('/api/ui/workspace/file-raw')) {
    final uri = Uri.tryParse(raw);
    if (uri != null) {
      final isSame = !uri.hasScheme ||
          (trustedOrigin.isNotEmpty &&
              uri.scheme == Uri.tryParse(trustedOrigin)?.scheme &&
              uri.host.toLowerCase() == Uri.tryParse(trustedOrigin)?.host.toLowerCase() &&
              uri.port == Uri.tryParse(trustedOrigin)?.port);
      if (isSame && uri.path == '/api/ui/workspace/file-raw') {
        final fp = (uri.queryParameters['path'] ?? '').trim();
        if (fp.isNotEmpty) {
          final range = _parseLineAnchor(uri.fragment);
          return ParsedFileCitation(path: fp, startLine: range.$1, endLine: range.$2);
        }
      }
    }
  }

  // Reject any other explicit URI scheme (http, https, mailto, etc.)
  if (RegExp(r'^[a-zA-Z][a-zA-Z0-9+.-]*:').hasMatch(raw) &&
      !RegExp(r'^[A-Za-z]:[\\/]').hasMatch(raw)) {
    return null;
  }

  // Case 3: relative/absolute local code/text/markdown path (skip /remote/chat and /api/ routes)
  if (raw.startsWith('/remote/') || raw.startsWith('/api/') || raw.startsWith('/s/')) {
    return null;
  }
  var clean = raw;
  String frag = '';
  final hashIdx = clean.indexOf('#');
  if (hashIdx >= 0) {
    frag = clean.substring(hashIdx + 1);
    clean = clean.substring(0, hashIdx);
  }
  var range = _parseLineAnchor(frag);
  if (range.$1 == 0) {
    final colonMatch = RegExp(r'^(.+?):(\d+)(?:-(\d+))?$').firstMatch(clean);
    if (colonMatch != null && !RegExp(r'^[A-Za-z]:$').hasMatch(colonMatch.group(1)!)) {
      clean = colonMatch.group(1)!;
      range = (
        int.tryParse(colonMatch.group(2) ?? '') ?? 0,
        int.tryParse(colonMatch.group(3) ?? '') ?? 0,
      );
    }
  }
  final decoded = Uri.decodeComponent(clean).trim();
  if (decoded.isEmpty) return null;
  final looksLikeFile = RegExp(
    r'\.(dart|js|mjs|cjs|ts|tsx|jsx|json|jsonc|yaml|yml|toml|md|txt|log|py|go|rs|kt|java|swift|c|cpp|h|hpp|css|scss|html|xml|svg|sh|ps1|bat|sql|env|ini|conf|gradle|properties|lock|csv)$',
    caseSensitive: false,
  ).hasMatch(decoded);
  if (!looksLikeFile) return null;
  return ParsedFileCitation(path: decoded, startLine: range.$1, endLine: range.$2);
}

(int, int) _parseLineAnchor(String rawFrag) {
  final f = rawFrag.trim();
  if (f.isEmpty) return (0, 0);
  final m = RegExp(r'^L?(\d+)(?:-L?(\d+))?$', caseSensitive: false).firstMatch(f);
  if (m == null) return (0, 0);
  final start = int.tryParse(m.group(1) ?? '') ?? 0;
  final end = int.tryParse(m.group(2) ?? '') ?? start;
  return (start, end >= start ? end : start);
}

/// Removes the `download` query parameter cleanly via `Uri` without leaving a dangling `?` or `&`.
@visibleForTesting
String stripDownloadQueryParam(String rawUrl) {
  final trimmed = rawUrl.trim();
  if (trimmed.isEmpty) return '';
  final uri = Uri.tryParse(trimmed);
  if (uri == null || !uri.hasQuery || !uri.queryParametersAll.containsKey('download')) {
    return trimmed;
  }
  final nextParams = Map<String, List<String>>.from(uri.queryParametersAll)..remove('download');
  if (nextParams.isEmpty) {
    return Uri(
      scheme: uri.hasScheme ? uri.scheme : null,
      userInfo: uri.userInfo.isNotEmpty ? uri.userInfo : null,
      host: uri.hasAuthority ? uri.host : null,
      port: uri.hasPort ? uri.port : null,
      path: uri.path,
      fragment: uri.hasFragment ? uri.fragment : null,
    ).toString();
  }
  final flatParams = <String, dynamic>{
    for (final entry in nextParams.entries)
      entry.key: entry.value.length == 1 ? entry.value.first : entry.value,
  };
  return uri.replace(queryParameters: flatParams).toString();
}

/// Lightweight, instant Flutter native file viewer replacing slow WebView cold opens
/// for code/text/Markdown citations. Keeps a "Full Workspace" escape hatch for Git diff/edit.
class NativeFilePreviewSheet extends StatefulWidget {
  const NativeFilePreviewSheet({
    super.key,
    required this.api,
    required this.copy,
    required this.filePath,
    this.cwd = '',
    this.startLine = 0,
    this.endLine = 0,
    this.perfLog = false,
    this.onOpenImage,
    this.onOpenLink,
  });

  final LocalMcpApiClient api;
  final AppCopy copy;
  final String filePath;
  final String cwd;
  final int startLine;
  final int endLine;
  final bool perfLog;
  final void Function(String url, String title)? onOpenImage;
  final void Function(String url)? onOpenLink;

  @override
  State<NativeFilePreviewSheet> createState() => _NativeFilePreviewSheetState();
}

class _NativeFilePreviewSheetState extends State<NativeFilePreviewSheet> {
  final ScrollController _scrollCtrl = ScrollController();
  bool _loading = true;
  bool _renderMarkdown = false;
  String _error = '';
  String _kind = 'text';
  String _fileName = '';
  String _realPath = '';
  String _downloadUrl = '';
  int _sizeBytes = 0;
  int _windowStartLine = 1;
  int _totalLines = 0;
  bool _hasMoreAbove = false;
  bool _hasMoreBelow = false;
  List<String> _lines = const <String>[];
  String _rawContent = '';
  bool _loadingWindow = false;
  int _openStartMs = 0;

  @override
  void initState() {
    super.initState();
    _openStartMs = DateTime.now().millisecondsSinceEpoch;
    _fileName = widget.filePath.split(RegExp(r'[/\\]')).last;
    _renderMarkdown = _fileName.toLowerCase().endsWith('.md');
    _load(
      startLine: widget.startLine > 0 ? (widget.startLine - 40).clamp(1, widget.startLine) : 0,
      line: widget.startLine,
      endLine: widget.endLine > 0 ? widget.endLine : 0,
      maxLines: 320,
    );
  }

  @override
  void dispose() {
    _scrollCtrl.dispose();
    super.dispose();
  }

  Future<void> _load({
    int startLine = 0,
    int line = 0,
    int endLine = 0,
    int maxLines = 320,
    bool appendBelow = false,
    bool prependAbove = false,
  }) async {
    if (!appendBelow && !prependAbove) {
      setState(() {
        _loading = true;
        _error = '';
      });
    } else {
      setState(() => _loadingWindow = true);
    }

    final res = await widget.api.fetchWorkspaceFile(
      widget.filePath,
      cwd: widget.cwd,
      line: line,
      startLine: startLine,
      endLine: endLine,
      maxLines: maxLines,
    );
    if (!mounted) return;

    if (!res.ok || res.data == null) {
      setState(() {
        _loading = false;
        _loadingWindow = false;
        _error = res.error.isNotEmpty ? res.error : 'HTTP ${res.statusCode}';
      });
      return;
    }

    final d = res.data!;
    final kind = (d['kind'] ?? 'text').toString();
    final content = (d['content'] ?? '').toString().replaceAll('\r\n', '\n');
    final newLines = content.isEmpty ? const <String>[] : content.split('\n');
    final apiStart = (d['startLine'] as num?)?.toInt() ?? 1;
    final rawDl = (d['downloadUrl'] ?? '').toString();
    final resolvedDl = rawDl.startsWith('/') && widget.api.baseUrl.isNotEmpty
        ? '${widget.api.baseUrl}$rawDl'
        : rawDl;

    setState(() {
      _loading = false;
      _loadingWindow = false;
      _kind = kind;
      _fileName = (d['name'] ?? _fileName).toString();
      _realPath = (d['path'] ?? widget.filePath).toString();
      _sizeBytes = (d['size'] as num?)?.toInt() ?? 0;
      _downloadUrl = resolvedDl;
      _totalLines = (d['totalLines'] as num?)?.toInt() ?? newLines.length;
      if (appendBelow) {
        _lines = <String>[..._lines, ...newLines];
        _rawContent = _lines.join('\n');
        _hasMoreBelow = d['hasMoreBelow'] == true;
      } else if (prependAbove) {
        _windowStartLine = apiStart;
        _lines = <String>[...newLines, ..._lines];
        _rawContent = _lines.join('\n');
        _hasMoreAbove = d['hasMoreAbove'] == true;
      } else {
        _windowStartLine = apiStart;
        _lines = newLines;
        _rawContent = content;
        _hasMoreAbove = d['hasMoreAbove'] == true;
        _hasMoreBelow = d['hasMoreBelow'] == true;
      }
    });

    if (widget.perfLog && !appendBelow && !prependAbove) {
      final totalMs = DateTime.now().millisecondsSinceEpoch - _openStartMs;
      // ignore: avoid_print
      print(
        'LMCP_LATENCY event=native_file_preview path=${widget.filePath} '
        'kind=$kind netMs=${res.networkMs} totalMs=$totalMs lines=${newLines.length}',
      );
    }

    if (!appendBelow && !prependAbove && widget.startLine > 0 && !_renderMarkdown) {
      final relIdx = (widget.startLine - _windowStartLine).clamp(0, (_lines.length - 1).clamp(0, 100000));
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (_scrollCtrl.hasClients) {
          final targetOffset = (relIdx * 20.5 - 80).clamp(0.0, _scrollCtrl.position.maxScrollExtent);
          _scrollCtrl.jumpTo(targetOffset);
        }
      });
    }
  }

  void _openFullWorkspace() {
    final origin = widget.api.baseUrl;
    if (origin.isEmpty) return;
    final targetPath = _realPath.isNotEmpty ? _realPath : widget.filePath;
    final url = '$origin/remote/chat?file=${Uri.encodeQueryComponent(targetPath)}';
    Navigator.of(context).push(
      CupertinoPageRoute<void>(
        builder: (_) => WorkspaceWebViewSheet(
          title: _fileName.isNotEmpty ? _fileName : widget.copy.workspaceBtn,
          url: url,
          trustedOrigin: origin,
          bearerToken: widget.api.token,
          targetDeviceId: widget.api.targetDeviceId,
        ),
      ),
    );
  }

  void _openVideo() {
    final rawUrl = _downloadUrl.isNotEmpty
        ? stripDownloadQueryParam(_downloadUrl)
        : widget.api.buildWorkspaceRawUrl(_realPath.isNotEmpty ? _realPath : widget.filePath);
    if (rawUrl.isEmpty) return;
    Navigator.of(context).push(
      CupertinoPageRoute<void>(
        builder: (_) => NativeVideoPlayerSheet(
          url: rawUrl,
          downloadUrl: _downloadUrl.isNotEmpty ? _downloadUrl : rawUrl,
          title: _fileName,
          api: widget.api,
          copy: widget.copy,
        ),
      ),
    );
  }

  String _formatBytes(int b) {
    if (b < 1024) return '$b B';
    if (b < 1024 * 1024) return '${(b / 1024).toStringAsFixed(1)} KB';
    return '${(b / (1024 * 1024)).toStringAsFixed(1)} MB';
  }

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    final isZh = widget.copy.localeCode.startsWith('zh');
    final isMd = _fileName.toLowerCase().endsWith('.md');

    return Scaffold(
      backgroundColor: p.bg,
      appBar: AppBar(
        backgroundColor: p.rail,
        leading: IconButton(
          icon: Icon(LucideIcons.x, size: 18, color: p.fg),
          onPressed: () => Navigator.of(context).maybePop(),
        ),
        title: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              _fileName.isNotEmpty ? _fileName : widget.filePath,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(fontSize: 14.5, fontWeight: FontWeight.w600, color: p.fg),
            ),
            Text(
              widget.startLine > 0
                  ? (widget.endLine > widget.startLine
                      ? 'L${widget.startLine}-${widget.endLine} · ${_totalLines > 0 ? "$_totalLines lines" : widget.filePath}'
                      : 'L${widget.startLine} · ${_totalLines > 0 ? "$_totalLines lines" : widget.filePath}')
                  : (_sizeBytes > 0 ? _formatBytes(_sizeBytes) : widget.filePath),
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: LmcpTheme.monoStyle(fontSize: 12, color: p.muted),
            ),
          ],
        ),
        actions: [
          if (isMd && _kind == 'text' && !_loading)
            IconButton(
              tooltip: _renderMarkdown ? (isZh ? '源码' : 'Source') : (isZh ? '预览' : 'Preview'),
              icon: Icon(_renderMarkdown ? LucideIcons.code : LucideIcons.eye, size: 17, color: p.gold),
              onPressed: () => setState(() => _renderMarkdown = !_renderMarkdown),
            ),
          if (_kind == 'text' && _rawContent.isNotEmpty)
            IconButton(
              tooltip: widget.copy.copyCode,
              icon: Icon(LucideIcons.copy, size: 17, color: p.muted),
              onPressed: () {
                Clipboard.setData(ClipboardData(text: _rawContent));
                ScaffoldMessenger.maybeOf(context)
                  ?..hideCurrentSnackBar()
                  ..showSnackBar(SnackBar(content: Text(widget.copy.copied)));
              },
            ),
          IconButton(
            tooltip: isZh ? '在完整工作台打开' : 'Full Workspace',
            icon: Icon(LucideIcons.externalLink, size: 17, color: p.muted),
            onPressed: _openFullWorkspace,
          ),
        ],
        bottom: PreferredSize(
          preferredSize: const Size.fromHeight(1),
          child: Container(height: 1, color: p.border),
        ),
      ),
      body: _buildBody(p, isZh),
    );
  }

  Widget _buildBody(LmcpPalette p, bool isZh) {
    if (_loading) {
      return const Center(child: CircularProgressIndicator());
    }
    if (_error.isNotEmpty) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(LucideIcons.circleAlert, size: 28, color: p.err),
              const SizedBox(height: 10),
              Text(_error, textAlign: TextAlign.center, style: TextStyle(color: p.muted, fontSize: 13.5)),
              const SizedBox(height: 14),
              OutlinedButton.icon(
                onPressed: _openFullWorkspace,
                icon: const Icon(LucideIcons.externalLink, size: 14),
                label: Text(isZh ? '在完整工作台打开' : 'Open in Full Workspace'),
              ),
            ],
          ),
        ),
      );
    }

    if (_kind == 'video') {
      return Center(
        child: ElevatedButton.icon(
          onPressed: _openVideo,
          icon: const Icon(LucideIcons.play, size: 16),
          label: Text(isZh ? '使用原生播放器播放' : 'Play with Native Player'),
        ),
      );
    }

    if (_kind == 'image') {
      final rawUrl = _downloadUrl.isNotEmpty
          ? stripDownloadQueryParam(_downloadUrl)
          : widget.api.buildWorkspaceRawUrl(_realPath.isNotEmpty ? _realPath : widget.filePath);
      final headers = widget.api.mediaHeadersForUrl(rawUrl);
      return Center(
        child: InteractiveViewer(
          minScale: 0.8,
          maxScale: 4.0,
          child: Image.network(
            rawUrl,
            headers: headers.isNotEmpty ? headers : null,
            fit: BoxFit.contain,
            cacheWidth: (MediaQuery.sizeOf(context).width * MediaQuery.devicePixelRatioOf(context) * 1.5)
                .round()
                .clamp(720, 2160),
          ),
        ),
      );
    }

    if (_kind == 'download') {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(LucideIcons.file, size: 32, color: p.muted),
              const SizedBox(height: 10),
              Text(_fileName, style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: p.fg)),
              const SizedBox(height: 4),
              Text(_formatBytes(_sizeBytes), style: LmcpTheme.monoStyle(fontSize: 13, color: p.muted)),
              const SizedBox(height: 14),
              ElevatedButton.icon(
                onPressed: _downloadUrl.isEmpty
                    ? null
                    : () async {
                        final same = widget.api.isSameOriginUrl(_downloadUrl);
                        final r = await NativeHostBridge.downloadToDownloads(
                          url: _downloadUrl,
                          fileName: _fileName.isNotEmpty ? _fileName : 'file.bin',
                          token: same ? widget.api.token : '',
                          deviceId: same ? widget.api.targetDeviceId : '',
                          trustedOrigin: widget.api.baseUrl,
                        );
                        if (!mounted) return;
                        ScaffoldMessenger.maybeOf(context)
                          ?..hideCurrentSnackBar()
                          ..showSnackBar(SnackBar(content: Text(r.ok ? r.fileName : r.error)));
                      },
                icon: const Icon(LucideIcons.download, size: 15),
                label: Text(isZh ? '下载文件' : 'Download File'),
              ),
            ],
          ),
        ),
      );
    }

    if (_renderMarkdown) {
      return SelectionArea(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(14),
          child: IndustrialMarkdownView(
            data: _rawContent,
            copyCodeLabel: widget.copy.copyCode,
            copiedLabel: widget.copy.copied,
            baseUrl: widget.api.baseUrl,
            imageHeaders: widget.api.mediaHeaders(),
            onOpenImage: widget.onOpenImage,
            onOpenLink: widget.onOpenLink,
          ),
        ),
      );
    }

    final hiStart = widget.startLine;
    final hiEnd = widget.endLine > 0 ? widget.endLine : widget.startLine;

    return Column(
      children: [
        if (_hasMoreAbove)
          InkWell(
            onTap: _loadingWindow
                ? null
                : () => _load(
                      startLine: (_windowStartLine - 200).clamp(1, _windowStartLine),
                      endLine: (_windowStartLine - 1).clamp(1, _windowStartLine),
                      maxLines: 200,
                      prependAbove: true,
                    ),
            child: Container(
              width: double.infinity,
              padding: const EdgeInsets.symmetric(vertical: 7),
              color: p.surface,
              alignment: Alignment.center,
              child: Text(
                isZh ? '向上加载更多行...' : 'Load earlier lines...',
                style: TextStyle(fontSize: 13, color: p.gold),
              ),
            ),
          ),
        Expanded(
          child: Scrollbar(
            controller: _scrollCtrl,
            child: ListView.builder(
              controller: _scrollCtrl,
              itemExtent: 20.5,
              padding: const EdgeInsets.symmetric(vertical: 8),
              itemCount: _lines.length,
              itemBuilder: (context, idx) {
                final lineNo = _windowStartLine + idx;
                final highlighted = hiStart > 0 && lineNo >= hiStart && lineNo <= hiEnd;
                return Container(
                  color: highlighted ? p.goldSoft : Colors.transparent,
                  padding: const EdgeInsets.symmetric(horizontal: 10),
                  child: Row(
                    crossAxisAlignment: CrossAxisAlignment.center,
                    children: [
                      SizedBox(
                        width: 44,
                        child: Text(
                          '$lineNo',
                          textAlign: TextAlign.right,
                          style: LmcpTheme.monoStyle(
                            fontSize: 12,
                            color: highlighted ? p.gold : p.muted.withValues(alpha: 0.72),
                          ),
                        ),
                      ),
                      const SizedBox(width: 10),
                      Expanded(
                        child: SingleChildScrollView(
                          scrollDirection: Axis.horizontal,
                          physics: const ClampingScrollPhysics(),
                          child: Text(
                            _lines[idx],
                            maxLines: 1,
                            style: LmcpTheme.monoStyle(
                              fontSize: 12.5,
                              color: p.fg,
                            ),
                          ),
                        ),
                      ),
                    ],
                  ),
                );
              },
            ),
          ),
        ),
        if (_hasMoreBelow)
          InkWell(
            onTap: _loadingWindow
                ? null
                : () {
                    final nextStart = _windowStartLine + _lines.length;
                    _load(
                      startLine: nextStart,
                      endLine: nextStart + 199,
                      maxLines: 200,
                      appendBelow: true,
                    );
                  },
            child: Container(
              width: double.infinity,
              padding: const EdgeInsets.symmetric(vertical: 7),
              color: p.surface,
              alignment: Alignment.center,
              child: Text(
                isZh ? '向下加载更多行...' : 'Load more lines...',
                style: TextStyle(fontSize: 13, color: p.gold),
              ),
            ),
          ),
      ],
    );
  }
}
