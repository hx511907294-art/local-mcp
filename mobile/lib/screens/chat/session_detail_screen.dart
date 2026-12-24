import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

import '../../l10n/app_copy.dart';
import '../../models/session_models.dart';
import '../../state/app_controller.dart';
import '../../theme/lmcp_theme.dart';
import '../../widgets/industrial_markdown.dart';
import '../../widgets/process_group_card.dart';
import '../../widgets/status_dot.dart';
import 'workspace_webview_sheet.dart';

/// 120fps native chat detail screen:
/// - Bottom-anchored `CustomScrollView(reverse: true)` so Frame 1 ONLY lays out
///   the ~3-5 newest turns visible on screen (zero 40-turn synchronous DOM freeze!).
/// - Each timeline turn wrapped in `RepaintBoundary` + AST-cached Markdown.
/// - Pure GPU-composited CupertinoPageRoute slide & interactive edge swipe-back.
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
  void dispose() {
    widget.controller.closeSessionView();
    _inputCtrl.dispose();
    _scrollCtrl.dispose();
    super.dispose();
  }

  Future<void> _send() async {
    final text = _inputCtrl.text.trim();
    if (text.isEmpty) return;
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
                title: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      title,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: p.fg),
                    ),
                    Row(
                      children: [
                        StatusDot(status: detail.status, size: 7),
                        const SizedBox(width: 6),
                        Text(
                          EngineBadge.displayName(detail.engine),
                          style: TextStyle(fontSize: 13, color: p.muted),
                        ),
                      ],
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
                        return CustomScrollView(
                          controller: _scrollCtrl,
                          reverse: true,
                          scrollCacheExtent: const ScrollCacheExtent.pixels(700),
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
                                          onPressed: _loadingOlder
                                              ? null
                                              : () async {
                                                  setState(() => _loadingOlder = true);
                                                  await widget.controller.loadOlderMessages();
                                                  if (mounted) setState(() => _loadingOlder = false);
                                                },
                                          child: Text(_loadingOlder ? '...' : copy.loadOlder),
                                        ),
                                      ),
                                    );
                                  }
                                  // Map reverse index 0 -> newest item (items.length - 1)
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
                        );
                      },
                    ),
                  ),
                  _ComposerBar(
                    controller: _inputCtrl,
                    copy: copy,
                    canReply: detail.canReply,
                    sendingNotifier: widget.controller.sending,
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
              Container(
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
                  borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
                ),
                child: SelectionArea(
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

    // Assistant message: flat DSH editorial Markdown prose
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
    required this.sendingNotifier,
    required this.onSend,
  });

  final TextEditingController controller;
  final AppCopy copy;
  final bool canReply;
  final ValueNotifier<bool> sendingNotifier;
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
        minimum: const EdgeInsets.fromLTRB(10, 8, 10, 8),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.end,
          children: [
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
      ),
    );
  }
}
