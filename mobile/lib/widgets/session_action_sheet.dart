import 'dart:math' as math;

import 'package:flutter/services.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:material_ui/material_ui.dart';

import '../l10n/app_copy.dart';
import '../models/session_models.dart';
import '../state/app_controller.dart';
import '../theme/lmcp_theme.dart';
import 'lmcp_widgets.dart';

String formatCompactRelTime(String iso, {bool isZh = true}) {
  if (iso.isEmpty) return '';
  final dt = DateTime.tryParse(iso);
  if (dt == null) return '';
  final diff = DateTime.now().difference(dt.toLocal());
  if (diff.inSeconds < 60) return isZh ? '刚刚' : 'now';
  if (diff.inMinutes < 60) return '${diff.inMinutes}m';
  if (diff.inHours < 24) return '${diff.inHours}h';
  if (diff.inDays < 30) return '${diff.inDays}d';
  return '${dt.month}/${dt.day}';
}

String formatTokensCompact(int tokens) {
  if (tokens <= 0) return '—';
  if (tokens >= 1000000) return '${(tokens / 1000000).toStringAsFixed(1)}M';
  if (tokens >= 1000) return '${(tokens / 1000).round()}k';
  return '$tokens';
}

/// 1:1 mobile session action bottom sheet matching `syncSessionActionMenuPortal`
/// (`10_messages_session_action_sheet.png`, `11_messages_session_action_copy_sub.png`,
/// and `15_chat_detail_header_more.png`).
Future<void> showSessionActionSheet({
  required BuildContext context,
  required AppController controller,
  required SessionSummary session,
  bool canStopOverride = false,
  VoidCallback? onAfterArchive,
}) async {
  final p = context.lmcp;
  final copy = controller.copy.value;

  await showModalBottomSheet<void>(
    context: context,
    backgroundColor: p.surface,
    isScrollControlled: true,
    shape: RoundedRectangleBorder(
      borderRadius: const BorderRadius.vertical(top: Radius.circular(LmcpTheme.radiusMd)),
      side: BorderSide(color: p.borderStrong),
    ),
    builder: (ctx) => _SessionActionSheetBody(
      controller: controller,
      session: session,
      copy: copy,
      canStopOverride: canStopOverride,
      onAfterArchive: onAfterArchive,
    ),
  );
}

class _SessionActionSheetBody extends StatefulWidget {
  const _SessionActionSheetBody({
    required this.controller,
    required this.session,
    required this.copy,
    required this.canStopOverride,
    this.onAfterArchive,
  });

  final AppController controller;
  final SessionSummary session;
  final AppCopy copy;
  final bool canStopOverride;
  final VoidCallback? onAfterArchive;

  @override
  State<_SessionActionSheetBody> createState() => _SessionActionSheetBodyState();
}

class _SessionActionSheetBodyState extends State<_SessionActionSheetBody> {
  bool _copyExpanded = false;

  void _toast(String text) {
    final messenger = ScaffoldMessenger.maybeOf(context);
    if (messenger == null) return;
    messenger
      ..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(content: Text(text), duration: const Duration(milliseconds: 1600)));
  }

  Future<void> _copyAndClose(String value) async {
    await Clipboard.setData(ClipboardData(text: value));
    if (!mounted) return;
    Navigator.of(context).pop();
    _toast(widget.copy.copied);
  }

  Future<void> _openRenameDialog() async {
    final s = widget.session;
    final c = widget.copy;
    Navigator.of(context).pop();
    final textCtrl = TextEditingController(text: s.title);
    final result = await showDialog<String>(
      context: context,
      builder: (ctx) {
        final p = ctx.lmcp;
        return AlertDialog(
          backgroundColor: p.surface,
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
            side: BorderSide(color: p.borderStrong),
          ),
          title: Text(c.text('session.rename', '重命名会话'), style: TextStyle(fontSize: 15.5, fontWeight: FontWeight.w600, color: p.fg)),
          content: TextField(
            controller: textCtrl,
            autofocus: true,
            style: TextStyle(fontSize: 14, color: p.fg),
            decoration: InputDecoration(
              hintText: c.text('session.renamePlaceholder', '输入会话标题'),
            ),
            onSubmitted: (v) => Navigator.of(ctx).pop(v.trim()),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(ctx).pop(),
              child: Text(c.text('session.renameCancel', '取消')),
            ),
            ElevatedButton(
              onPressed: () => Navigator.of(ctx).pop(textCtrl.text.trim()),
              child: Text(c.text('session.renameSave', '保存')),
            ),
          ],
        );
      },
    );
    textCtrl.dispose();
    if (result != null && result.isNotEmpty && result != s.title) {
      await widget.controller.renameSession(s.id, result);
    }
  }

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    final s = widget.session;
    final c = widget.copy;
    final pinScope = s.pinScope.isNotEmpty ? s.pinScope : (s.pinned ? 'global' : '');
    final isRunning = s.status == 'running';
    final showStop = isRunning || (s.status == 'waiting' && (s.canStop || widget.canStopOverride));
    final canPinProject = s.projectKey.isNotEmpty && s.projectKey != '__ungrouped__';
    final title = s.title.trim().isNotEmpty ? s.title.trim() : c.untitled;
    final pinBadgeText = pinScope == 'project'
        ? c.text('session.pinnedProjectBadge', '项目内置顶')
        : c.text('session.pinnedGlobalBadge', '全局置顶');

    return SafeArea(
      child: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            // Sheet head: Title + optional pin pill + Close X
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 12, 10, 10),
              child: Row(
                children: [
                  Expanded(
                    child: Text(
                      title,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: p.fg),
                    ),
                  ),
                  if (pinScope.isNotEmpty) ...[
                    const SizedBox(width: 8),
                    Container(
                      padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
                      decoration: BoxDecoration(
                        color: p.elevated,
                        border: Border.all(color: p.borderStrong),
                        borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
                      ),
                      child: Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Icon(LucideIcons.pin, size: 12, color: pinScope == 'global' ? p.gold : p.muted),
                          const SizedBox(width: 4),
                          Text(
                            pinBadgeText,
                            style: TextStyle(fontSize: 13, color: p.muted, height: 1.0),
                          ),
                        ],
                      ),
                    ),
                  ],
                  const SizedBox(width: 4),
                  IconButton(
                    icon: Icon(LucideIcons.x, size: 18, color: p.muted),
                    onPressed: () => Navigator.of(context).pop(),
                  ),
                ],
              ),
            ),
            Divider(color: p.border, height: 1),
            // Pin scope actions
            if (pinScope == 'global') ...[
              _SheetMenuItem(
                icon: LucideIcons.pinOff,
                label: c.text('session.unpinGlobal', '取消全局置顶'),
                onTap: () async {
                  Navigator.of(context).pop();
                  await widget.controller.pinSession(s.id, pinned: false);
                },
              ),
              if (canPinProject)
                _SheetMenuItem(
                  icon: LucideIcons.folder,
                  label: c.text('session.switchToProjectPin', '改为项目内置顶'),
                  onTap: () async {
                    Navigator.of(context).pop();
                    await widget.controller.pinSession(s.id, pinned: true, scope: 'project');
                  },
                ),
            ] else if (pinScope == 'project') ...[
              _SheetMenuItem(
                icon: LucideIcons.pin,
                iconColor: p.gold,
                label: c.text('session.switchToGlobalPin', '改为全局置顶'),
                onTap: () async {
                  Navigator.of(context).pop();
                  await widget.controller.pinSession(s.id, pinned: true, scope: 'global');
                },
              ),
              _SheetMenuItem(
                icon: LucideIcons.pinOff,
                label: c.text('session.unpinProject', '取消项目内置顶'),
                onTap: () async {
                  Navigator.of(context).pop();
                  await widget.controller.pinSession(s.id, pinned: false);
                },
              ),
            ] else ...[
              _SheetMenuItem(
                icon: LucideIcons.pin,
                iconColor: p.gold,
                label: c.text('session.pinGlobal', '全局置顶'),
                onTap: () async {
                  Navigator.of(context).pop();
                  await widget.controller.pinSession(s.id, pinned: true, scope: 'global');
                },
              ),
              if (canPinProject)
                _SheetMenuItem(
                  icon: LucideIcons.folder,
                  label: c.text('session.pinProject', '项目内置顶'),
                  onTap: () async {
                    Navigator.of(context).pop();
                    await widget.controller.pinSession(s.id, pinned: true, scope: 'project');
                  },
                ),
            ],
            Divider(color: p.border, height: 1),
            _SheetMenuItem(
              icon: LucideIcons.filePen,
              label: c.text('session.rename', '重命名会话'),
              onTap: _openRenameDialog,
            ),
            if (widget.controller.sessionsState.value.publicShareEnabled)
              _SheetMenuItem(
                icon: LucideIcons.share,
                label: c.text('share.btn', '分享'),
                onTap: () async {
                  Navigator.of(context).pop();
                  final res = await widget.controller.shareSessionWithError(s.id);
                  if (res.url != null && res.url!.isNotEmpty) {
                    await Clipboard.setData(ClipboardData(text: res.url!));
                    _toast(c.text('share.copiedLink', '已复制分享链接'));
                  } else {
                    _toast(res.error.isNotEmpty ? res.error : c.text('share.failed', '生成分享链接失败'));
                  }
                },
              ),
            if (showStop)
              _SheetMenuItem(
                icon: LucideIcons.square,
                iconColor: p.err,
                labelColor: p.err,
                label: c.text('session.stop', '停止运行'),
                onTap: () async {
                  Navigator.of(context).pop();
                  await widget.controller.api.stopSession(s.id);
                },
              ),
            _SheetMenuItem(
              icon: LucideIcons.copy,
              label: c.text('session.copyMenu', '复制'),
              trailing: Icon(
                _copyExpanded ? LucideIcons.chevronDown : LucideIcons.chevronRight,
                size: 16,
                color: p.muted,
              ),
              onTap: () => setState(() => _copyExpanded = !_copyExpanded),
            ),
            if (_copyExpanded) ...[
              _SheetMenuItem(
                icon: LucideIcons.fileText,
                label: c.text('session.copyTitle', '复制完整标题'),
                indent: 22,
                onTap: () => _copyAndClose(title),
              ),
              _SheetMenuItem(
                icon: LucideIcons.hash,
                label: c.text('session.copySessionId', '复制会话 ID'),
                indent: 22,
                onTap: () => _copyAndClose(s.id),
              ),
              _SheetMenuItem(
                icon: LucideIcons.link,
                label: c.text('session.copyWebLink', '复制网页链接'),
                indent: 22,
                onTap: () => _copyAndClose(widget.controller.buildSessionWebLink(s)),
              ),
              _SheetMenuItem(
                icon: LucideIcons.smartphone,
                label: c.text('session.copyDeepLink', '复制深度链接'),
                indent: 22,
                onTap: () => _copyAndClose(widget.controller.buildSessionDeepLink(s.id)),
              ),
            ],
            Divider(color: p.border, height: 1),
            _SheetMenuItem(
              icon: s.archived ? LucideIcons.archiveRestore : LucideIcons.archive,
              label: s.archived
                  ? c.text('session.unarchive', '取消归档')
                  : c.text('session.archive', '归档会话'),
              onTap: () async {
                Navigator.of(context).pop();
                await widget.controller.archiveSession(s.id, !s.archived);
                widget.onAfterArchive?.call();
              },
            ),
            const SizedBox(height: 8),
          ],
        ),
      ),
    );
  }
}

class _SheetMenuItem extends StatelessWidget {
  const _SheetMenuItem({
    required this.icon,
    required this.label,
    required this.onTap,
    this.iconColor,
    this.labelColor,
    this.trailing,
    this.indent = 0,
  });

  final IconData icon;
  final String label;
  final VoidCallback onTap;
  final Color? iconColor;
  final Color? labelColor;
  final Widget? trailing;
  final double indent;

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    return InkWell(
      onTap: onTap,
      child: Padding(
        padding: EdgeInsets.fromLTRB(16 + indent, 13, 16, 13),
        child: Row(
          children: [
            Icon(icon, size: 17, color: iconColor ?? p.muted),
            const SizedBox(width: 12),
            Expanded(
              child: Text(
                label,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(fontSize: 15, fontWeight: FontWeight.w500, color: labelColor ?? p.fg),
              ),
            ),
            ?trailing,
          ],
        ),
      ),
    );
  }
}

/// Dual concentric Context / Quota ring (`renderMiniStatusRingSvg` in `23_chat_composer_ring_popover.png`).
class ContextQuotaRingButton extends StatelessWidget {
  const ContextQuotaRingButton({
    super.key,
    required this.ctxFraction,
    required this.quotaFraction,
    required this.onTap,
    this.active = false,
  });

  final double? ctxFraction;
  final double? quotaFraction;
  final VoidCallback onTap;
  final bool active;

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
      child: Container(
        width: 32,
        height: 32,
        alignment: Alignment.center,
        decoration: BoxDecoration(
          color: active ? p.elevated : p.bg,
          border: Border.all(color: active ? p.gold : p.borderStrong, width: 1),
          borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
        ),
        child: CustomPaint(
          size: const Size(18, 18),
          painter: _DualRingPainter(
            trackColor: p.borderStrong,
            outerColor: (ctxFraction ?? 0) >= 0.85
                ? p.err
                : (ctxFraction ?? 0) >= 0.65
                    ? p.warn
                    : p.gold,
            innerColor: p.ok,
            ctxFraction: ctxFraction,
            quotaFraction: quotaFraction,
          ),
        ),
      ),
    );
  }
}

class _DualRingPainter extends CustomPainter {
  _DualRingPainter({
    required this.trackColor,
    required this.outerColor,
    required this.innerColor,
    required this.ctxFraction,
    required this.quotaFraction,
  });

  final Color trackColor;
  final Color outerColor;
  final Color innerColor;
  final double? ctxFraction;
  final double? quotaFraction;

  @override
  void paint(Canvas canvas, Size size) {
    final center = Offset(size.width / 2, size.height / 2);
    final outerRect = Rect.fromCircle(center: center, radius: size.width / 2 - 1.5);
    final innerRect = Rect.fromCircle(center: center, radius: size.width / 2 - 5);

    final trackPaint = Paint()
      ..color = trackColor
      ..style = PaintingStyle.stroke
      ..strokeWidth = 1.8;
    canvas.drawOval(outerRect, trackPaint);

    if (ctxFraction != null && ctxFraction! > 0) {
      final p = Paint()
        ..color = outerColor
        ..style = PaintingStyle.stroke
        ..strokeWidth = 2.0
        ..strokeCap = StrokeCap.round;
      canvas.drawArc(outerRect, -math.pi / 2, 2 * math.pi * ctxFraction!.clamp(0.05, 1.0), false, p);
    }

    if (quotaFraction != null && quotaFraction! > 0) {
      final p = Paint()
        ..color = innerColor
        ..style = PaintingStyle.stroke
        ..strokeWidth = 1.6
        ..strokeCap = StrokeCap.round;
      canvas.drawArc(innerRect, -math.pi / 2, 2 * math.pi * quotaFraction!.clamp(0.05, 1.0), false, p);
    }
  }

  @override
  bool shouldRepaint(covariant _DualRingPainter oldDelegate) =>
      oldDelegate.ctxFraction != ctxFraction ||
      oldDelegate.quotaFraction != quotaFraction ||
      oldDelegate.trackColor != trackColor ||
      oldDelegate.outerColor != outerColor;
}

/// Live Status & Quota sheet (`23_chat_composer_ring_popover.png`).
Future<void> showLiveStatusQuotaSheet({
  required BuildContext context,
  required AppController controller,
  required SessionDetail detail,
}) async {
  controller.ensureQuotaLoaded();
  final p = context.lmcp;
  await showModalBottomSheet<void>(
    context: context,
    backgroundColor: p.surface,
    isScrollControlled: true,
    shape: RoundedRectangleBorder(
      borderRadius: const BorderRadius.vertical(top: Radius.circular(LmcpTheme.radiusMd)),
      side: BorderSide(color: p.borderStrong),
    ),
    builder: (ctx) {
      final c = controller.copy.value;
      return SafeArea(
        child: Padding(
          padding: const EdgeInsets.fromLTRB(16, 12, 16, 16),
          child: ValueListenableBuilder<Map<String, dynamic>>(
            valueListenable: controller.quotaSnapshot,
            builder: (context, quotaMap, _) {
              final buckets = _extractQuotaBuckets(quotaMap, detail.engine);
              return SingleChildScrollView(
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Row(
                      children: [
                        Text(
                          c.text('workbench.ringStatusTitle', '实时状态'),
                          style: TextStyle(fontSize: 15.5, fontWeight: FontWeight.w600, color: p.fg),
                        ),
                        const Spacer(),
                        OutlinedButton(
                          style: OutlinedButton.styleFrom(
                            minimumSize: const Size(0, 32),
                            padding: const EdgeInsets.symmetric(horizontal: 10),
                          ),
                          onPressed: () => controller.ensureQuotaLoaded(refresh: true),
                          child: Text(
                            c.text('workbench.ringOpenQuotaBtn', c.localeCode.startsWith('zh') ? '刷新额度' : 'Refresh'),
                            style: TextStyle(fontSize: 13, color: p.fg),
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 12),
                    Divider(color: p.border, height: 1),
                    const SizedBox(height: 12),
                    Row(
                      children: [
                        Text(
                          c.text('workbench.ringContextLabel', '当前上下文'),
                          style: TextStyle(fontSize: 14, color: p.muted),
                        ),
                        const Spacer(),
                        Text(
                          detail.contextWindow > 0
                              ? '${formatTokensCompact(detail.contextTokens)} / ${formatTokensCompact(detail.contextWindow)}'
                              : formatTokensCompact(detail.contextTokens),
                          style: LmcpTheme.monoStyle(fontSize: 14, fontWeight: FontWeight.w700, color: p.fg),
                        ),
                      ],
                    ),
                    const SizedBox(height: 12),
                    Text(
                      '${c.text('workbench.ringQuotaLabel', '引擎额度')} · ${detail.engine}',
                      style: TextStyle(fontSize: 13.5, color: p.muted),
                    ),
                    const SizedBox(height: 8),
                    if (buckets.isEmpty)
                      Padding(
                        padding: const EdgeInsets.symmetric(vertical: 10),
                        child: Text(
                          quotaMap.isEmpty
                              ? c.text('session.loadingDetail', c.localeCode.startsWith('zh') ? '加载中...' : 'Loading...')
                              : c.text('workbench.ringQuotaUnavailable', c.localeCode.startsWith('zh') ? '暂无额度数据' : 'No quota data'),
                          style: TextStyle(fontSize: 13.5, color: p.muted),
                        ),
                      )
                    else
                      for (final b in buckets) ...[
                        Row(
                          children: [
                            Expanded(
                              child: Text(
                                b.label,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: TextStyle(fontSize: 13.5, color: p.fg),
                              ),
                            ),
                            Text(
                              '${b.remainingPct}% ${c.text('workbench.ringRemaining', c.localeCode.startsWith('zh') ? '剩余' : 'left')}',
                              style: LmcpTheme.monoStyle(fontSize: 13, fontWeight: FontWeight.w600, color: p.fg),
                            ),
                          ],
                        ),
                        const SizedBox(height: 5),
                        ClipRRect(
                          borderRadius: BorderRadius.circular(1),
                          child: LinearProgressIndicator(
                            value: (b.remainingPct / 100.0).clamp(0.0, 1.0),
                            minHeight: 3,
                            backgroundColor: p.borderStrong,
                            valueColor: AlwaysStoppedAnimation<Color>(
                              b.remainingPct <= 15
                                  ? p.err
                                  : b.remainingPct <= 35
                                      ? p.warn
                                      : p.gold,
                            ),
                          ),
                        ),
                        const SizedBox(height: 10),
                      ],
                  ],
                ),
              );
            },
          ),
        ),
      );
    },
  );
}

class _QuotaBucket {
  const _QuotaBucket(this.label, this.remainingPct);
  final String label;
  final int remainingPct;
}

/// Computes real remaining engine quota ratio (0.0..1.0) from `/api/ui/quota`,
/// or `null` when no quota bucket exists for [engine].
double? computeEngineQuotaFraction(Map<String, dynamic> quotaMap, String engine) {
  final buckets = _extractQuotaBuckets(quotaMap, engine);
  if (buckets.isEmpty) return null;
  var minPct = buckets.first.remainingPct;
  for (final b in buckets) {
    if (b.remainingPct < minPct) minPct = b.remainingPct;
  }
  return (minPct / 100.0).clamp(0.0, 1.0);
}

List<_QuotaBucket> _extractQuotaBuckets(Map<String, dynamic> quotaMap, String engine) {
  final out = <_QuotaBucket>[];
  final engKey = engine.toLowerCase();
  dynamic target;
  final enginesVal = quotaMap['engines'];
  if (enginesVal is List) {
    for (final entry in enginesVal.whereType<Map>()) {
      if ((entry['engine'] ?? '').toString().toLowerCase() == engKey) {
        target = entry;
        break;
      }
    }
  } else if (enginesVal is Map) {
    target = enginesVal[engKey];
  }
  target ??= quotaMap[engKey];
  target ??= quotaMap['providers'] is Map ? (quotaMap['providers'] as Map)[engKey] : null;
  if (target is Map) {
    final groups = target['groups'];
    if (groups is List) {
      for (final g in groups.whereType<Map>()) {
        final gName = (g['name'] ?? '').toString().replaceAll(' Models', '').replaceAll(' models', '').trim();
        final buckets = g['buckets'];
        if (buckets is List) {
          for (final item in buckets.whereType<Map>()) {
            final win = (item['window'] ?? item['name'] ?? item['id'] ?? '').toString();
            final rem = item['remainingPercent'] ?? item['remainingPct'] ?? item['pct'];
            if (rem is num) {
              out.add(_QuotaBucket(gName.isNotEmpty ? '$gName · $win' : win, rem.round().clamp(0, 100)));
            }
          }
        }
      }
      if (out.isNotEmpty) return out;
    }
    final buckets = target['buckets'] ?? target['windows'] ?? target['quotas'] ?? target['models'];
    if (buckets is List) {
      for (final item in buckets.whereType<Map>()) {
        final label = (item['label'] ?? item['name'] ?? item['window'] ?? item['id'] ?? '').toString();
        final rem = (item['remainingPercent'] ?? item['remainingPct'] ?? item['pct']);
        if (label.isNotEmpty && rem is num) {
          out.add(_QuotaBucket(label, rem.round().clamp(0, 100)));
        }
      }
    }
  }
  return out;
}

/// Shared OS icon helper matching `27_connect_tab.png` and filter drawer.
IconData deviceTypeIcon(String osKey) {
  switch (osKey.toLowerCase()) {
    case 'android':
    case 'ios':
      return LucideIcons.smartphone;
    case 'macos':
      return LucideIcons.laptop;
    case 'server':
    case 'linux':
      return LucideIcons.server;
    default:
      return LucideIcons.monitor;
  }
}

/// Helper to build quick model display label from raw id.
String shortModelLabel(String raw, {String fallback = ''}) {
  final clean = raw.trim();
  if (clean.isEmpty) return fallback;
  if (clean == 'gemini-pro-orchestrator-neon') return 'Orchestrator (Neon)';
  if (clean == 'gemini-pro-orchestrator-carbon') return 'Orchestrator (Carbon)';
  return clean.replaceFirst(RegExp(r'^gemini-\d+(\.\d+)?-'), 'Gemini ').replaceAll('-', ' ');
}

/// Shared brand header chip for mobile topbar.
Widget buildMobileBrandTitle(LmcpPalette p) {
  return Row(
    mainAxisSize: MainAxisSize.min,
    children: [
      const BrandLogo(size: 24, radius: LmcpTheme.radiusMd),
      const SizedBox(width: 8),
      Text(
        'LocalMCP',
        style: LmcpTheme.displayStyle(
          fontSize: 16,
          color: p.fg,
          letterSpacing: 0.35,
        ),
      ),
    ],
  );
}
