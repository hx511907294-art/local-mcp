import 'dart:async';
import 'dart:math';

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:material_ui/material_ui.dart';

import '../../l10n/app_copy.dart';
import '../../models/session_models.dart';
import '../../state/app_controller.dart';
import '../../theme/lmcp_theme.dart';
import '../../widgets/industrial_markdown.dart';
import '../../widgets/lmcp_widgets.dart';
import '../../widgets/status_dot.dart';
import 'session_detail_screen.dart';

/// Direct chat screen for external Bots (`GET/POST /api/ui/bots/:id/messages`)
/// and unbound local Bots (`POST /api/ui/bots/:id/session`).
/// Bound local Bots navigate directly to [SessionDetailScreen].
class BotChatScreen extends StatefulWidget {
  const BotChatScreen({
    super.key,
    required this.controller,
    required this.bot,
  });

  final AppController controller;
  final BotInfo bot;

  @override
  State<BotChatScreen> createState() => _BotChatScreenState();
}

class _BotChatScreenState extends State<BotChatScreen> {
  static const Set<String> _pendingStatuses = <String>{'queued', 'waking', 'claimed', 'running'};
  static const List<int> _pollBackoffMs = <int>[1500, 3000, 5000, 8000];
  static final Random _rng = Random();

  final TextEditingController _inputCtrl = TextEditingController();
  final ScrollController _scrollCtrl = ScrollController();
  bool _loading = false;
  bool _sending = false;
  bool _didInitialScroll = false;
  bool _stickyBottom = true;
  String _error = '';
  List<Map<String, dynamic>> _messages = const <Map<String, dynamic>>[];
  Timer? _pollTimer;
  int _pollAttempts = 0;

  @override
  void initState() {
    super.initState();
    _scrollCtrl.addListener(_onScroll);
    if (widget.bot.isExternal) {
      _loading = true;
      unawaited(_loadExternalMessages(schedulePoll: true));
    }
  }

  @override
  void dispose() {
    _pollTimer?.cancel();
    _scrollCtrl.removeListener(_onScroll);
    _scrollCtrl.dispose();
    _inputCtrl.dispose();
    super.dispose();
  }

  void _onScroll() {
    if (!_scrollCtrl.hasClients) return;
    final pos = _scrollCtrl.position;
    _stickyBottom = (pos.maxScrollExtent - pos.pixels) <= 90;
  }

  void _jumpToBottom({bool animated = true}) {
    if (!_scrollCtrl.hasClients) return;
    final target = _scrollCtrl.position.maxScrollExtent;
    if (target <= 0) return;
    if (animated) {
      _scrollCtrl.animateTo(
        target,
        duration: const Duration(milliseconds: 220),
        curve: Curves.easeOutCubic,
      );
    } else {
      _scrollCtrl.jumpTo(target);
    }
    _stickyBottom = true;
  }

  String _makeDeliveryId() {
    final ts = DateTime.now().microsecondsSinceEpoch.toRadixString(36);
    final rand = _rng.nextInt(1 << 20).toRadixString(36);
    return 'mob_${ts}_$rand';
  }

  void _schedulePoll() {
    _pollTimer?.cancel();
    if (!mounted || !widget.bot.isExternal) return;
    final idx = _pollAttempts.clamp(0, _pollBackoffMs.length - 1);
    final delay = Duration(milliseconds: _pollBackoffMs[idx]);
    _pollAttempts += 1;
    _pollTimer = Timer(delay, () {
      if (!mounted) return;
      unawaited(_loadExternalMessages(schedulePoll: true));
    });
  }

  Future<void> _loadExternalMessages({
    bool schedulePoll = false,
    bool forceScrollToBottom = false,
  }) async {
    final res = await widget.controller.api.fetchExternalBotMessages(widget.bot.botId);
    if (!mounted) return;
    if (res.ok) {
      final list = res.data ?? const <Map<String, dynamic>>[];
      final prevLen = _messages.length;
      final hasPending = list.any(
        (m) => _pendingStatuses.contains((m['status'] ?? m['deliveryStatus'] ?? '').toString().toLowerCase()),
      );
      setState(() {
        _loading = false;
        _error = '';
        _messages = list;
      });
      if (list.isNotEmpty && !_didInitialScroll) {
        _didInitialScroll = true;
        WidgetsBinding.instance.addPostFrameCallback((_) => _jumpToBottom(animated: false));
      } else if (forceScrollToBottom && list.isNotEmpty) {
        WidgetsBinding.instance.addPostFrameCallback((_) => _jumpToBottom(animated: true));
      } else if (_stickyBottom && prevLen > 0 && list.length > prevLen) {
        WidgetsBinding.instance.addPostFrameCallback((_) => _jumpToBottom(animated: true));
      }
      if (hasPending) {
        if (schedulePoll) _schedulePoll();
      } else {
        _pollTimer?.cancel();
        _pollAttempts = 0;
      }
    } else {
      setState(() {
        _loading = false;
        if (_messages.isEmpty) {
          _error = res.error;
        }
      });
      if (schedulePoll && _messages.any((m) => _pendingStatuses.contains((m['status'] ?? '').toString().toLowerCase()))) {
        _schedulePoll();
      }
    }
  }

  String _deliveryStatusLabel(Map<String, dynamic> msg, AppCopy copy) {
    final st = (msg['status'] ?? msg['deliveryStatus'] ?? '').toString().toLowerCase();
    final wakeTransport = (msg['wakeTransport'] ?? '').toString().toLowerCase();
    final wakeStatus = (msg['wakeStatus'] ?? '').toString().toLowerCase();
    switch (st) {
      case 'queued':
      case 'waking':
        if (wakeTransport == 'signal_poll' && wakeStatus != 'failed') {
          return copy.text('rooms.externalBotWaitingPollBadge', 'Waiting for Bot to claim');
        }
        return copy.text('rooms.externalBotWaitingShort', 'Queued');
      case 'claimed':
      case 'running':
        return copy.text('status.running', 'Running');
      case 'timed_out':
        return copy.text('rooms.externalBotTimedOutBadge', 'Timed out');
      case 'cancelled':
        return copy.text('rooms.externalBotCancelledBadge', 'Cancelled');
      case 'failed':
        return copy.text('rooms.externalBotFailedBadge', 'Failed');
      default:
        return '';
    }
  }

  Future<void> _send() async {
    final text = _inputCtrl.text.trim();
    if (text.isEmpty || _sending || !widget.bot.enabled) return;
    _inputCtrl.clear();
    final deliveryId = _makeDeliveryId();
    setState(() {
      _sending = true;
      _error = '';
    });

    if (widget.bot.isExternal) {
      final res = await widget.controller.api.sendExternalBotMessage(
        botId: widget.bot.botId,
        content: text,
        deliveryId: deliveryId,
        cwd: widget.bot.defaultCwd,
      );
      if (!mounted) return;
      if (!res.ok) {
        if (_inputCtrl.text.trim().isEmpty) {
          _inputCtrl.text = text;
          _inputCtrl.selection = TextSelection.collapsed(offset: text.length);
        }
        setState(() {
          _sending = false;
          _error = res.error.isNotEmpty
              ? res.error
              : widget.controller.copy.value.text('rooms.botChatFailed', 'Message failed');
        });
        return;
      }
      _pollAttempts = 0;
      await _loadExternalMessages(schedulePoll: true, forceScrollToBottom: true);
      if (res.data?['wakeOk'] == false && mounted) {
        final copy = widget.controller.copy.value;
        ScaffoldMessenger.maybeOf(context)
          ?..hideCurrentSnackBar()
          ..showSnackBar(
            SnackBar(
              content: Text(
                copy.text(
                  'rooms.externalBotQueuedNotWokenToast',
                  'Message queued; Bot has not been woken yet',
                ),
              ),
            ),
          );
      }
      unawaited(widget.controller.refreshContacts());
      if (mounted) setState(() => _sending = false);
      return;
    }

    // Unbound local Bot: create bound session on first message, then jump to SessionDetailScreen.
    final res = await widget.controller.api.createBotSession(
      botId: widget.bot.botId,
      content: text,
      deliveryId: deliveryId,
      cwd: widget.bot.defaultCwd,
    );
    if (!mounted) return;
    if (!res.ok) {
      if (_inputCtrl.text.trim().isEmpty) {
        _inputCtrl.text = text;
        _inputCtrl.selection = TextSelection.collapsed(offset: text.length);
      }
      setState(() {
        _sending = false;
        _error = res.error.isNotEmpty
            ? res.error
            : widget.controller.copy.value.text('rooms.botChatFailed', 'Message failed');
      });
      return;
    }
    final rt = res.data?['runtime'] is Map
        ? Map<String, dynamic>.from(res.data!['runtime'] as Map)
        : const <String, dynamic>{};
    final engine = (rt['engine'] ?? widget.bot.effectiveEngine).toString();
    final sessionId = (rt['sessionId'] ?? '').toString();
    unawaited(widget.controller.refreshContacts());
    if (engine.isNotEmpty && sessionId.isNotEmpty) {
      final fullId = '$engine:$sessionId';
      final summary = SessionSummary(
        id: fullId,
        engine: engine,
        sessionId: sessionId,
        title: widget.bot.name,
        status: 'running',
        preview: text,
        cwd: widget.bot.defaultCwd,
        projectKey: widget.bot.defaultCwd.isEmpty ? '__ungrouped__' : widget.bot.defaultCwd,
        projectName: widget.bot.defaultCwd.isEmpty
            ? ''
            : widget.bot.defaultCwd.split(RegExp(r'[\\/]')).last,
        updatedAt: DateTime.now().toIso8601String(),
        canReply: true,
        canStop: true,
        queuedCount: 0,
        pinned: false,
        archived: false,
        runningSubagentCount: 0,
        botId: widget.bot.botId,
      );
      unawaited(widget.controller.openSession(summary));
      Navigator.of(context).pushReplacement(
        CupertinoPageRoute<void>(
          builder: (_) => SessionDetailScreen(
            controller: widget.controller,
            initialSummary: summary,
          ),
        ),
      );
      return;
    }
    setState(() {
      _sending = false;
      _error = widget.controller.copy.value.text(
        'rooms.botChatUncertain',
        'Result unconfirmed; refresh the status first',
      );
    });
  }

  List<_BotBubble> _buildBubbles(AppCopy copy) {
    final out = <_BotBubble>[];
    for (final item in _messages) {
      final content = (item['content'] ?? item['text'] ?? '').toString();
      if (content.isNotEmpty) {
        final st = (item['status'] ?? item['deliveryStatus'] ?? '').toString().toLowerCase();
        out.add(
          _BotBubble(
            isUser: true,
            text: content,
            sender: (item['fromDisplayName'] ?? '').toString(),
            statusLabel: _deliveryStatusLabel(item, copy),
            isError: st == 'failed' || st == 'timed_out',
          ),
        );
      }
      final reply = (item['reply'] ?? '').toString();
      if (reply.isNotEmpty) {
        out.add(
          _BotBubble(
            isUser: false,
            text: reply,
            sender: widget.bot.name,
            statusLabel: '',
            isError: false,
          ),
        );
      }
    }
    return out;
  }

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    return ValueListenableBuilder<AppCopy>(
      valueListenable: widget.controller.copy,
      builder: (context, copy, _) {
        final subtitle = widget.bot.isExternal
            ? (widget.bot.source.isNotEmpty
                ? widget.bot.source
                : copy.text('rooms.externalBotExternal', 'External Bot'))
            : (widget.bot.effectiveEngine.isNotEmpty
                ? EngineBadge.displayName(widget.bot.effectiveEngine)
                : 'Bot');
        final bubbles = _buildBubbles(copy);
        final canSend = widget.bot.enabled && !_sending;

        return Scaffold(
          backgroundColor: p.bg,
          appBar: AppBar(
            leading: IconButton(
              icon: Icon(LucideIcons.chevronLeft, size: 22, color: p.fg),
              onPressed: () => Navigator.of(context).maybePop(),
            ),
            titleSpacing: 0,
            title: Row(
              children: [
                if (widget.bot.isExternal)
                  Container(
                    width: 28,
                    height: 28,
                    alignment: Alignment.center,
                    decoration: BoxDecoration(
                      color: p.elevated,
                      border: Border.all(color: p.borderStrong),
                      borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
                    ),
                    child: Icon(LucideIcons.globe, size: 15, color: p.gold),
                  )
                else
                  EngineBrandIcon(
                    engine: widget.bot.effectiveEngine,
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
                        widget.bot.name,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: p.fg),
                      ),
                      Row(
                        children: [
                          StatusDot(status: widget.bot.dotStatus, size: 6.5),
                          const SizedBox(width: 5),
                          Flexible(
                            child: Text(
                              subtitle,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(fontSize: 12.5, color: p.muted),
                            ),
                          ),
                        ],
                      ),
                    ],
                  ),
                ),
              ],
            ),
            actions: [
              if (widget.bot.isExternal)
                IconButton(
                  tooltip: copy.text('rooms.botChatRefresh', 'Refresh'),
                  icon: Icon(LucideIcons.refreshCw, size: 17, color: p.muted),
                  onPressed: () => _loadExternalMessages(schedulePoll: true),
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
                child: _loading
                    ? const Center(child: CircularProgressIndicator())
                    : bubbles.isEmpty
                        ? Center(
                            child: Padding(
                              padding: const EdgeInsets.symmetric(horizontal: 28),
                              child: Column(
                                mainAxisSize: MainAxisSize.min,
                                children: [
                                  Icon(
                                    widget.bot.isExternal ? LucideIcons.globe : LucideIcons.messageSquare,
                                    size: 32,
                                    color: p.muted,
                                  ),
                                  const SizedBox(height: 10),
                                  Text(
                                    widget.bot.name,
                                    style: TextStyle(fontSize: 16, fontWeight: FontWeight.w600, color: p.fg),
                                  ),
                                  if (widget.bot.description.isNotEmpty) ...[
                                    const SizedBox(height: 6),
                                    Text(
                                      widget.bot.description,
                                      textAlign: TextAlign.center,
                                      style: TextStyle(fontSize: 13.5, color: p.muted, height: 1.45),
                                    ),
                                  ],
                                  if (!widget.bot.enabled) ...[
                                    const SizedBox(height: 10),
                                    Text(
                                      copy.text('rooms.botUnavailable', 'Bot is not ready'),
                                      style: TextStyle(fontSize: 13, color: p.warn),
                                    ),
                                  ],
                                ],
                              ),
                            ),
                          )
                        : RefreshIndicator(
                            color: p.gold,
                            backgroundColor: p.surface,
                            onRefresh: () => _loadExternalMessages(schedulePoll: true),
                            child: CustomScrollView(
                              controller: _scrollCtrl,
                              physics: const AlwaysScrollableScrollPhysics(),
                              slivers: [
                                SliverPadding(
                                  padding: const EdgeInsets.all(14),
                                  sliver: SliverList.builder(
                                    itemCount: bubbles.length,
                                    itemBuilder: (context, idx) {
                                      final b = bubbles[idx];
                                      return RepaintBoundary(
                                        child: Padding(
                                          padding: const EdgeInsets.only(bottom: 12),
                                          child: Column(
                                            crossAxisAlignment:
                                                b.isUser ? CrossAxisAlignment.end : CrossAxisAlignment.start,
                                            children: [
                                              if (b.sender.isNotEmpty) ...[
                                                Text(
                                                  b.sender,
                                                  style: TextStyle(
                                                    fontSize: 12.5,
                                                    fontWeight: FontWeight.w600,
                                                    color: b.isUser ? p.gold : p.muted,
                                                  ),
                                                ),
                                                const SizedBox(height: 3),
                                              ],
                                              Container(
                                                padding: const EdgeInsets.all(10),
                                                decoration: BoxDecoration(
                                                  color: b.isUser ? p.elevated : p.surface,
                                                  border: Border.all(
                                                    color: b.isError ? p.err : p.borderStrong,
                                                    width: 1,
                                                  ),
                                                  borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
                                                ),
                                                child: IndustrialMarkdownView(
                                                  data: b.text,
                                                  copyCodeLabel: copy.copyCode,
                                                  copiedLabel: copy.copied,
                                                  untrustedExternal: widget.bot.isExternal,
                                                ),
                                              ),
                                              if (b.statusLabel.isNotEmpty) ...[
                                                const SizedBox(height: 4),
                                                Text(
                                                  b.statusLabel,
                                                  style: TextStyle(
                                                    fontSize: 12,
                                                    color: b.isError ? p.err : p.muted,
                                                  ),
                                                ),
                                              ],
                                            ],
                                          ),
                                        ),
                                      );
                                    },
                                  ),
                                ),
                              ],
                            ),
                          ),
              ),
              if (_error.isNotEmpty)
                Container(
                  width: double.infinity,
                  padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
                  color: p.err.withValues(alpha: 0.12),
                  child: Text(
                    _error,
                    style: TextStyle(fontSize: 12.5, color: p.err),
                  ),
                ),
              Container(
                decoration: BoxDecoration(
                  color: p.rail,
                  border: Border(top: BorderSide(color: p.border, width: 1)),
                ),
                child: SafeArea(
                  top: false,
                  minimum: const EdgeInsets.fromLTRB(10, 8, 10, 8),
                  child: Row(
                    children: [
                      Expanded(
                        child: TextField(
                          controller: _inputCtrl,
                          enabled: canSend,
                          minLines: 1,
                          maxLines: 4,
                          textInputAction: TextInputAction.send,
                          onSubmitted: (_) => _send(),
                          decoration: InputDecoration(
                            hintText: widget.bot.enabled
                                ? copy.sendPlaceholder
                                : copy.text('rooms.botUnavailable', 'Bot is not ready'),
                          ),
                        ),
                      ),
                      const SizedBox(width: 8),
                      SizedBox(
                        height: 40,
                        width: 44,
                        child: ElevatedButton(
                          style: ElevatedButton.styleFrom(padding: EdgeInsets.zero),
                          onPressed: canSend ? _send : null,
                          child: _sending
                              ? SizedBox(
                                  width: 16,
                                  height: 16,
                                  child: CircularProgressIndicator(strokeWidth: 2, color: p.goldFg),
                                )
                              : Icon(LucideIcons.arrowUp, size: 18, color: p.goldFg),
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            ],
          ),
        );
      },
    );
  }
}

class _BotBubble {
  const _BotBubble({
    required this.isUser,
    required this.text,
    required this.sender,
    required this.statusLabel,
    required this.isError,
  });

  final bool isUser;
  final String text;
  final String sender;
  final String statusLabel;
  final bool isError;
}
