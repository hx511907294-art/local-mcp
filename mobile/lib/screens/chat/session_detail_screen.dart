import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:file_picker/file_picker.dart';
import 'package:flutter/services.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:material_ui/material_ui.dart';

import '../../l10n/app_copy.dart';
import '../../models/session_models.dart';
import '../../services/media_pipeline.dart';
import '../../state/app_controller.dart';
import '../../theme/lmcp_theme.dart';
import '../../widgets/industrial_markdown.dart';
import '../../widgets/lmcp_widgets.dart';
import '../../widgets/process_group_card.dart';
import '../../widgets/status_dot.dart';
import 'workspace_webview_sheet.dart';

/// 120Hz/144Hz native chat detail screen:
/// - Bottom-anchored `CustomScrollView(reverse: true)` wrapped ONCE in a single `SelectionArea`.
/// - Automatic infinite scroll-up pagination (`limit=25`) with zero jank.
/// - Integrated native attachment compression/upload queue (multi-image WebP, Media3 720p video,
///   streaming page-by-page PDF) and remote Steer/Queue controls.
class SessionDetailScreen extends StatefulWidget {
  const SessionDetailScreen({
    super.key,
    required this.controller,
    required this.initialSummary,
  });

  final AppController controller;
  final SessionSummary initialSummary;

  @override
  State<SessionDetailScreen> createState() => _SessionDetailScreenState();
}

class _SessionDetailScreenState extends State<SessionDetailScreen> {
  final TextEditingController _inputCtrl = TextEditingController();
  final ScrollController _scrollCtrl = ScrollController();
  bool _loadingOlder = false;

  @override
  void initState() {
    super.initState();
    _scrollCtrl.addListener(_onScroll);
  }

  void _onScroll() {
    if (_loadingOlder || !_scrollCtrl.hasClients) return;
    final detail = widget.controller.activeDetail.value;
    if (detail == null || !detail.hasOlder) return;
    if (_scrollCtrl.position.pixels >= _scrollCtrl.position.maxScrollExtent - 600) {
      _triggerLoadOlder();
    }
  }

  Future<void> _triggerLoadOlder() async {
    if (_loadingOlder) return;
    setState(() => _loadingOlder = true);
    await widget.controller.loadOlderMessages();
    if (mounted) setState(() => _loadingOlder = false);
  }

  @override
  void dispose() {
    _scrollCtrl.removeListener(_onScroll);
    widget.controller.closeSessionView();
    _inputCtrl.dispose();
    _scrollCtrl.dispose();
    super.dispose();
  }

  Future<void> _send() async {
    final text = _inputCtrl.text.trim();
    final hasReady = widget.controller.composerAttachments.value
        .any((a) => a.stage == AttachmentStage.ready);
    if (text.isEmpty && !hasReady) return;
    _inputCtrl.clear();
    if (_scrollCtrl.hasClients) {
      _scrollCtrl.animateTo(
        0,
        duration: const Duration(milliseconds: 160),
        curve: Curves.easeOutCubic,
      );
    }
    final err = await widget.controller.sendPrompt(text);
    if (!mounted || err == null) return;
    ScaffoldMessenger.of(context)
      ..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(content: Text(err)));
  }

  Future<void> _pickAttachments(FileType type, {List<String>? allowedExtensions, bool multi = true}) async {
    final res = await FilePicker.platform.pickFiles(
      type: type,
      allowedExtensions: allowedExtensions,
      allowMultiple: multi,
      withData: false, // Streaming from path -> never load giant video/PDF into RAM!
    );
    if (res == null || res.files.isEmpty) return;
    final paths = res.files.map((f) => f.path).whereType<String>().where((p) => p.isNotEmpty).toList();
    if (paths.isEmpty) return;
    await widget.controller.enqueueFilesForUpload(paths);
  }

  void _showAttachmentPickerSheet() {
    final p = context.lmcp;
    showModalBottomSheet<void>(
      context: context,
      backgroundColor: p.surface,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(LmcpTheme.radiusMd)),
      ),
      builder: (ctx) {
        return SafeArea(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              ListTile(
                leading: Icon(LucideIcons.images, size: 18, color: p.gold),
                title: Text('Photos (Batch Compress)', style: TextStyle(fontSize: 14.5, color: p.fg)),
                onTap: () {
                  Navigator.of(ctx).pop();
                  _pickAttachments(FileType.image, multi: true);
                },
              ),
              Divider(color: p.border, height: 1),
              ListTile(
                leading: Icon(LucideIcons.video, size: 18, color: p.gold),
                title: Text('Video (720p Hardware Compress)', style: TextStyle(fontSize: 14.5, color: p.fg)),
                onTap: () {
                  Navigator.of(ctx).pop();
                  _pickAttachments(FileType.video, multi: false);
                },
              ),
              Divider(color: p.border, height: 1),
              ListTile(
                leading: Icon(LucideIcons.fileText, size: 18, color: p.gold),
                title: Text('PDF / Large File (Smart Compress)', style: TextStyle(fontSize: 14.5, color: p.fg)),
                onTap: () {
                  Navigator.of(ctx).pop();
                  _pickAttachments(
                    FileType.custom,
                    allowedExtensions: const <String>['pdf', 'txt', 'md', 'json', 'zip', 'csv'],
                    multi: true,
                  );
                },
              ),
            ],
          ),
        );
      },
    );
  }

  void _openWorkspaceFallback(SessionDetail detail) {
    final origin = widget.controller.api.baseUrl;
    if (origin.isEmpty) return;
    final url = '$origin/remote/chat/${Uri.encodeComponent(detail.engine)}/session/${Uri.encodeComponent(detail.sessionId)}';
    Navigator.of(context).push(
      CupertinoPageRoute<void>(
        builder: (_) => WorkspaceWebViewSheet(
          title: widget.controller.copy.value.workspaceBtn,
          url: url,
          trustedOrigin: origin,
          bearerToken: widget.controller.api.token,
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    return ValueListenableBuilder<AppCopy>(
      valueListenable: widget.controller.copy,
      builder: (context, copy, _) {
        return ValueListenableBuilder<SessionDetail?>(
          valueListenable: widget.controller.activeDetail,
          builder: (context, liveDetail, _) {
            final detail = (liveDetail != null && liveDetail.id == widget.initialSummary.id)
                ? liveDetail
                : SessionDetail.fromSummary(widget.initialSummary);
            final title = detail.title.trim().isNotEmpty ? detail.title.trim() : copy.untitled;
            final items = detail.timeline;
            final isRunning = detail.status == 'running';

            return Scaffold(
              backgroundColor: p.bg,
              appBar: AppBar(
                leading: IconButton(
                  tooltip: copy.backToList,
                  icon: Icon(LucideIcons.chevronLeft, size: 22, color: p.fg),
                  onPressed: () => Navigator.of(context).maybePop(),
                ),
                titleSpacing: 0,
                title: Row(
                  children: [
                    EngineBrandIcon(
                      engine: detail.engine,
                      size: 16,
                      framed: true,
                      frameSize: 28,
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            title,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(fontSize: 14.5, fontWeight: FontWeight.w600, color: p.fg),
                          ),
                          ValueListenableBuilder<LinkStatusSnapshot>(
                            valueListenable: widget.controller.linkStatus,
                            builder: (context, link, _) {
                              final rttPart = link.rttMs > 0 ? ' · ${link.rttMs}ms' : '';
                              return Row(
                                children: [
                                  StatusDot(status: detail.status, size: 6.5),
                                  const SizedBox(width: 5),
                                  Flexible(
                                    child: Text(
                                      '${EngineBadge.displayName(detail.engine)}$rttPart',
                                      maxLines: 1,
                                      overflow: TextOverflow.ellipsis,
                                      style: LmcpTheme.monoStyle(fontSize: 13, color: p.muted),
                                    ),
                                  ),
                                ],
                              );
                            },
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
                actions: [
                  if (isRunning && detail.canStop)
                    IconButton(
                      tooltip: copy.stopBtn,
                      onPressed: widget.controller.stopActiveSession,
                      icon: Icon(LucideIcons.square, size: 16, color: p.err),
                    ),
                  IconButton(
                    tooltip: copy.workspaceBtn,
                    onPressed: () => _openWorkspaceFallback(detail),
                    icon: Icon(LucideIcons.panelRight, size: 18, color: p.muted),
                  ),
                ],
                bottom: PreferredSize(
                  preferredSize: const Size.fromHeight(1),
                  child: Container(height: 1, color: p.border),
                ),
              ),
              body: Column(
                children: [
                  Expanded(
                    child: ValueListenableBuilder<bool>(
                      valueListenable: widget.controller.detailLoading,
                      builder: (context, loading, _) {
                        if (loading && items.isEmpty) {
                          return const Center(child: CircularProgressIndicator());
                        }
                        if (items.isEmpty) {
                          return Center(
                            child: Text(
                              copy.sendPlaceholder,
                              style: TextStyle(fontSize: 14, color: p.muted),
                            ),
                          );
                        }
                        final totalCount = items.length + (detail.hasOlder ? 1 : 0);
                        return SelectionArea(
                          child: CustomScrollView(
                            controller: _scrollCtrl,
                            reverse: true,
                            scrollCacheExtent: const ScrollCacheExtent.pixels(900),
                            physics: const BouncingScrollPhysics(
                              parent: AlwaysScrollableScrollPhysics(),
                            ),
                            slivers: [
                              SliverPadding(
                                padding: const EdgeInsets.fromLTRB(14, 14, 14, 18),
                                sliver: SliverList.builder(
                                  itemCount: totalCount,
                                  itemBuilder: (context, revIdx) {
                                    if (detail.hasOlder && revIdx == totalCount - 1) {
                                      return Center(
                                        child: Padding(
                                          padding: const EdgeInsets.only(bottom: 12),
                                          child: OutlinedButton(
                                            onPressed: _loadingOlder ? null : _triggerLoadOlder,
                                            child: Text(_loadingOlder ? '...' : copy.loadOlder),
                                          ),
                                        ),
                                      );
                                    }
                                    final item = items[items.length - 1 - revIdx];
                                    return RepaintBoundary(
                                      child: Padding(
                                        padding: const EdgeInsets.only(bottom: 14),
                                        child: _TimelineTurnTile(item: item, copy: copy),
                                      ),
                                    );
                                  },
                                ),
                              ),
                            ],
                          ),
                        );
                      },
                    ),
                  ),
                  _ComposerBar(
                    controller: _inputCtrl,
                    copy: copy,
                    canReply: detail.canReply,
                    isRunning: isRunning,
                    attachmentsNotifier: widget.controller.composerAttachments,
                    runningModeNotifier: widget.controller.runningSendMode,
                    sendingNotifier: widget.controller.sending,
                    onPickAttachments: _showAttachmentPickerSheet,
                    onRemoveAttachment: widget.controller.removeAttachment,
                    onToggleRunningMode: () {
                      widget.controller.runningSendMode.value =
                          widget.controller.runningSendMode.value == 'steer' ? 'queue' : 'steer';
                    },
                    onSend: _send,
                  ),
                ],
              ),
            );
          },
        );
      },
    );
  }
}

class _TimelineTurnTile extends StatelessWidget {
  const _TimelineTurnTile({required this.item, required this.copy});

  final TimelineItem item;
  final AppCopy copy;

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;

    if (item.kind == 'handoff_divider') {
      final target = item.toModel.isNotEmpty
          ? '${EngineBadge.displayName(item.toEngine)} · ${item.toModel}'
          : EngineBadge.displayName(item.toEngine);
      return Row(
        children: [
          Expanded(child: Divider(color: p.borderStrong)),
          Container(
            margin: const EdgeInsets.symmetric(horizontal: 8),
            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
            decoration: BoxDecoration(
              color: p.surface,
              border: Border.all(color: p.borderStrong, width: 1),
              borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
            ),
            child: Text(
              '↪ $target',
              style: TextStyle(fontSize: 13, color: p.muted, fontFamily: 'monospace'),
            ),
          ),
          Expanded(child: Divider(color: p.borderStrong)),
        ],
      );
    }

    if (item.kind == 'process_group' || item.kind == 'tool_group') {
      return ProcessGroupCard(item: item, copy: copy);
    }

    if (item.kind == 'user') {
      return Align(
        alignment: Alignment.centerRight,
        child: ConstrainedBox(
          constraints: BoxConstraints(
            maxWidth: MediaQuery.sizeOf(context).width * 0.86,
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.end,
            children: [
              ClipRRect(
                borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
                child: Container(
                  padding: const EdgeInsets.symmetric(horizontal: 13, vertical: 10),
                  decoration: BoxDecoration(
                    color: p.elevated,
                    border: Border(
                      top: BorderSide(color: p.borderStrong, width: 1),
                      bottom: BorderSide(color: p.borderStrong, width: 1),
                      left: BorderSide(color: p.borderStrong, width: 1),
                      right: BorderSide(
                        color: item.optimisticError.isNotEmpty ? p.err : p.gold,
                        width: 3,
                      ),
                    ),
                  ),
                  child: Text(
                    item.text,
                    style: TextStyle(fontSize: 15, height: 1.58, color: p.fg),
                  ),
                ),
              ),
              if (item.optimisticError.isNotEmpty)
                Padding(
                  padding: const EdgeInsets.only(top: 4),
                  child: Text(
                    item.optimisticError,
                    style: TextStyle(fontSize: 13, color: p.err),
                  ),
                ),
            ],
          ),
        ),
      );
    }

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        IndustrialMarkdownView(
          data: item.text,
          copyCodeLabel: copy.copyCode,
          copiedLabel: copy.copied,
        ),
        const SizedBox(height: 6),
        Row(
          children: [
            InkWell(
              onTap: () {
                Clipboard.setData(ClipboardData(text: item.text));
                ScaffoldMessenger.of(context)
                  ..hideCurrentSnackBar()
                  ..showSnackBar(
                    SnackBar(
                      content: Text(copy.copied),
                      duration: const Duration(milliseconds: 1400),
                    ),
                  );
              },
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 4),
                child: Icon(LucideIcons.copy, size: 14, color: p.muted),
              ),
            ),
          ],
        ),
      ],
    );
  }
}

class _ComposerBar extends StatelessWidget {
  const _ComposerBar({
    required this.controller,
    required this.copy,
    required this.canReply,
    required this.isRunning,
    required this.attachmentsNotifier,
    required this.runningModeNotifier,
    required this.sendingNotifier,
    required this.onPickAttachments,
    required this.onRemoveAttachment,
    required this.onToggleRunningMode,
    required this.onSend,
  });

  final TextEditingController controller;
  final AppCopy copy;
  final bool canReply;
  final bool isRunning;
  final ValueNotifier<List<PendingAttachment>> attachmentsNotifier;
  final ValueNotifier<String> runningModeNotifier;
  final ValueNotifier<bool> sendingNotifier;
  final VoidCallback onPickAttachments;
  final ValueChanged<String> onRemoveAttachment;
  final VoidCallback onToggleRunningMode;
  final VoidCallback onSend;

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    return Container(
      decoration: BoxDecoration(
        color: p.rail,
        border: Border(top: BorderSide(color: p.border, width: 1)),
      ),
      child: SafeArea(
        top: false,
        minimum: const EdgeInsets.fromLTRB(10, 6, 10, 8),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            ValueListenableBuilder<List<PendingAttachment>>(
              valueListenable: attachmentsNotifier,
              builder: (context, items, _) {
                if (items.isEmpty) return const SizedBox.shrink();
                return SizedBox(
                  height: 44,
                  child: ListView.separated(
                    scrollDirection: Axis.horizontal,
                    padding: const EdgeInsets.only(bottom: 6),
                    itemCount: items.length,
                    separatorBuilder: (_, _) => const SizedBox(width: 6),
                    itemBuilder: (context, i) {
                      final a = items[i];
                      final stageText = a.stage == AttachmentStage.compressing
                          ? 'Compressing...'
                          : a.stage == AttachmentStage.uploading
                              ? '${(a.progress * 100).round()}%'
                              : a.stage == AttachmentStage.error
                                  ? a.error
                                  : a.ratioLabel;
                      return Container(
                        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                        decoration: BoxDecoration(
                          color: p.surface,
                          border: Border.all(
                            color: a.stage == AttachmentStage.error
                                ? p.err
                                : (a.stage == AttachmentStage.ready ? p.gold : p.borderStrong),
                          ),
                          borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
                        ),
                        child: Row(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Text(
                              a.name,
                              style: TextStyle(fontSize: 13, fontWeight: FontWeight.w500, color: p.fg),
                            ),
                            const SizedBox(width: 6),
                            Text(
                              stageText,
                              style: TextStyle(
                                fontSize: 13,
                                fontFamily: 'monospace',
                                color: a.stage == AttachmentStage.error ? p.err : p.muted,
                              ),
                            ),
                            const SizedBox(width: 6),
                            InkWell(
                              onTap: () => onRemoveAttachment(a.id),
                              child: Icon(LucideIcons.x, size: 13, color: p.muted),
                            ),
                          ],
                        ),
                      );
                    },
                  ),
                );
              },
            ),
            Row(
              crossAxisAlignment: CrossAxisAlignment.end,
              children: [
                SizedBox(
                  height: 40,
                  width: 38,
                  child: IconButton(
                    padding: EdgeInsets.zero,
                    tooltip: 'Attach',
                    onPressed: canReply ? onPickAttachments : null,
                    icon: Icon(LucideIcons.plus, size: 19, color: p.muted),
                  ),
                ),
                if (isRunning)
                  ValueListenableBuilder<String>(
                    valueListenable: runningModeNotifier,
                    builder: (context, mode, _) {
                      return Padding(
                        padding: const EdgeInsets.only(right: 6, bottom: 2),
                        child: OutlinedButton(
                          style: OutlinedButton.styleFrom(
                            minimumSize: const Size(0, 36),
                            padding: const EdgeInsets.symmetric(horizontal: 8),
                            side: BorderSide(color: mode == 'steer' ? p.gold : p.borderStrong),
                          ),
                          onPressed: onToggleRunningMode,
                          child: Text(
                            mode == 'steer' ? 'Steer' : 'Queue',
                            style: TextStyle(
                              fontSize: 13,
                              color: mode == 'steer' ? p.gold : p.muted,
                            ),
                          ),
                        ),
                      );
                    },
                  ),
                Expanded(
                  child: TextField(
                    controller: controller,
                    enabled: canReply,
                    minLines: 1,
                    maxLines: 5,
                    style: TextStyle(fontSize: 15, color: p.fg),
                    textInputAction: TextInputAction.newline,
                    decoration: InputDecoration(
                      hintText: copy.sendPlaceholder,
                      contentPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
                    ),
                  ),
                ),
                const SizedBox(width: 8),
                ValueListenableBuilder<bool>(
                  valueListenable: sendingNotifier,
                  builder: (context, isSending, _) {
                    return SizedBox(
                      height: 40,
                      width: 44,
                      child: ElevatedButton(
                        style: ElevatedButton.styleFrom(
                          padding: EdgeInsets.zero,
                          minimumSize: const Size(44, 40),
                        ),
                        onPressed: (canReply && !isSending) ? onSend : null,
                        child: isSending
                            ? SizedBox(
                                width: 16,
                                height: 16,
                                child: CircularProgressIndicator(strokeWidth: 2, color: p.goldFg),
                              )
                            : Icon(LucideIcons.arrowUp, size: 18, color: p.goldFg),
                      ),
                    );
                  },
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}
