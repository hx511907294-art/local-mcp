import 'package:flutter/services.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:material_ui/material_ui.dart';

import '../l10n/app_copy.dart';
import '../models/session_models.dart';
import '../state/app_controller.dart';
import '../theme/lmcp_theme.dart';
import 'industrial_markdown.dart';
import 'status_dot.dart';

/// Process Group Card matching `16_chat_detail_process_expanded.png`,
/// `16b_chat_detail_step_detail_open.png`, and `web_13_chat.png`:
/// - Renders `commentary` steps as formatted, foldable Markdown prose blocks.
/// - Caps active groups to latest 6 steps and settled groups to 20 steps until expanded.
/// - Uses subtle border + left gold accent on active groups instead of a heavy yellow box.
class ProcessGroupCard extends StatefulWidget {
  const ProcessGroupCard({
    super.key,
    required this.item,
    required this.copy,
    this.sessionId = '',
    this.controller,
  });

  static const int maxInitialSteps = 20;
  static const int maxActiveSteps = 6;

  final TimelineItem item;
  final AppCopy copy;
  final String sessionId;
  final AppController? controller;

  @override
  State<ProcessGroupCard> createState() => _ProcessGroupCardState();
}

class _ProcessGroupCardState extends State<ProcessGroupCard> {
  late bool _expanded;
  bool _showAllSteps = false;

  @override
  void initState() {
    super.initState();
    _expanded = widget.item.active || !widget.item.settled;
  }

  @override
  void didUpdateWidget(covariant ProcessGroupCard oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (!oldWidget.item.settled && widget.item.settled && !widget.item.active) {
      _expanded = false;
    }
  }

  String _formatDuration(int ms) {
    if (ms <= 0) return '';
    if (ms < 1000) return '${ms}ms';
    final sec = ms / 1000.0;
    return sec < 60 ? '${sec.toStringAsFixed(0)}s' : '${(sec / 60).floor()}m ${(sec % 60).round()}s';
  }

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    final it = widget.item;
    final dur = _formatDuration(it.durationMs);
    final totalCount = it.stepCount > 0 ? it.stepCount : it.count;
    final isZh = widget.copy.localeCode.startsWith('zh');
    final headline = it.active
        ? widget.copy.processRunning
        : (it.unrecoveredError && !it.hasFinalOutput)
            ? widget.copy.processFailed
            : (isZh
                ? (it.thinkingCount > 0 ? '已思考并执行 $totalCount 项操作' : '已执行 $totalCount 项操作')
                : '${widget.copy.processCompleted} · $totalCount');

    final allSteps = it.steps;
    final cap = it.active ? ProcessGroupCard.maxActiveSteps : ProcessGroupCard.maxInitialSteps;
    final omittedCount = (!_showAllSteps && allSteps.length > cap)
        ? allSteps.length - cap
        : 0;
    final serverOmitted = it.omittedStepsCount;
    final visibleSteps = omittedCount > 0 ? allSteps.sublist(omittedCount) : allSteps;

    return Container(
      decoration: BoxDecoration(
        color: p.surface,
        border: Border.all(
          color: (it.unrecoveredError && !it.hasFinalOutput) ? p.err : p.border,
          width: 1,
        ),
        borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
      ),
      child: ClipRRect(
        borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
        child: Container(
          decoration: it.active
              ? BoxDecoration(border: Border(left: BorderSide(color: p.gold, width: 2.5)))
              : null,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
          InkWell(
            onTap: () => setState(() => _expanded = !_expanded),
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 9),
              child: Row(
                children: [
                  if (it.active)
                    const StatusDot(status: 'running', size: 8)
                  else
                    Icon(LucideIcons.layers, size: 14, color: p.muted),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      headline,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(
                        fontSize: 13.5,
                        fontWeight: FontWeight.w500,
                        color: it.active ? p.gold : p.fg,
                      ),
                    ),
                  ),
                  if (dur.isNotEmpty) ...[
                    Text(
                      dur,
                      style: LmcpTheme.monoStyle(fontSize: 13, color: p.muted),
                    ),
                    const SizedBox(width: 6),
                  ],
                  Text(
                    _expanded
                        ? widget.copy.text('session.capsuleCollapse', '收起')
                        : widget.copy.text('session.capsuleExpand', '展开'),
                    style: TextStyle(fontSize: 13, color: p.muted),
                  ),
                  const SizedBox(width: 2),
                  Icon(
                    _expanded ? LucideIcons.chevronDown : LucideIcons.chevronRight,
                    size: 14,
                    color: p.muted,
                  ),
                ],
              ),
            ),
          ),
          if (_expanded && allSteps.isNotEmpty)
            Container(
              decoration: BoxDecoration(
                border: Border(top: BorderSide(color: p.border, width: 1)),
              ),
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  if (serverOmitted > 0)
                    Padding(
                      padding: const EdgeInsets.only(bottom: 4),
                      child: Text(
                        '+$serverOmitted earlier step(s) omitted (${allSteps.length}/$totalCount)',
                        style: LmcpTheme.monoStyle(fontSize: 13, color: p.muted),
                      ),
                    ),
                  if (omittedCount > 0)
                    Padding(
                      padding: const EdgeInsets.only(bottom: 4),
                      child: InkWell(
                        onTap: () => setState(() => _showAllSteps = true),
                        child: Text(
                          isZh ? '+$omittedCount 项更早操作（点击展开）' : '+$omittedCount earlier steps',
                          style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: p.gold),
                        ),
                      ),
                    ),
                  for (final step in visibleSteps)
                    step.stepKind == 'commentary'
                        ? _StageCommentaryBlock(
                            step: step,
                            copy: widget.copy,
                            sessionId: widget.sessionId,
                            controller: widget.controller,
                          )
                        : _InteractiveToolStepRow(
                            step: step,
                            copy: widget.copy,
                            sessionId: widget.sessionId,
                            controller: widget.controller,
                          ),
                ],
              ),
            ),
        ],
      ),
        ),
      ),
    );
  }
}

class _StageCommentaryBlock extends StatefulWidget {
  const _StageCommentaryBlock({
    required this.step,
    required this.copy,
    required this.sessionId,
    this.controller,
  });

  final ToolStep step;
  final AppCopy copy;
  final String sessionId;
  final AppController? controller;

  @override
  State<_StageCommentaryBlock> createState() => _StageCommentaryBlockState();
}

class _StageCommentaryBlockState extends State<_StageCommentaryBlock> {
  bool _expanded = false;
  bool _loading = false;
  String? _loadedText;

  Future<void> _toggle() async {
    final next = !_expanded;
    setState(() => _expanded = next);
    if (!next) return;
    final st = widget.step;
    if (_loadedText == null &&
        st.hasDetail &&
        st.text.isEmpty &&
        widget.controller != null &&
        widget.sessionId.isNotEmpty &&
        st.stepId.isNotEmpty) {
      setState(() => _loading = true);
      final res = await widget.controller!.fetchStepDetailCached(widget.sessionId, st.stepId);
      if (mounted) {
        final d = res?['step'] is Map ? Map<String, dynamic>.from(res!['step'] as Map) : res;
        setState(() {
          _loading = false;
          _loadedText = (d?['text'] ?? '').toString();
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    final st = widget.step;
    final body = (_loadedText?.isNotEmpty == true)
        ? _loadedText!
        : (st.text.isNotEmpty ? st.text : st.preview);
    if (body.trim().isEmpty) return const SizedBox.shrink();
    final isZh = widget.copy.localeCode.startsWith('zh');
    final foldable = st.hasDetail || body.length > 420 || body.split('\n').length > 6;

    return Container(
      margin: const EdgeInsets.symmetric(vertical: 5),
      padding: const EdgeInsets.fromLTRB(10, 6, 8, 6),
      decoration: BoxDecoration(
        color: p.bg.withValues(alpha: 0.45),
        border: Border(left: BorderSide(color: p.borderStrong, width: 2)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (foldable && !_expanded)
            Text(
              body,
              maxLines: 4,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(fontSize: 13.5, height: 1.5, color: p.fg),
            )
          else
            IndustrialMarkdownView(
              data: body,
              copyCodeLabel: widget.copy.copyCode,
              copiedLabel: widget.copy.copied,
            ),
          if (foldable)
            InkWell(
              onTap: _toggle,
              child: Padding(
                padding: const EdgeInsets.only(top: 4),
                child: Text(
                  _loading
                      ? widget.copy.text('session.loadingDetail', isZh ? '加载中...' : 'Loading...')
                      : (_expanded
                          ? widget.copy.text('session.collapseLines', isZh ? '收起' : 'Collapse')
                          : widget.copy.text('session.capsuleExpand', isZh ? '展开' : 'Expand')),
                  style: TextStyle(fontSize: 13, fontWeight: FontWeight.w500, color: p.gold),
                ),
              ),
            ),
        ],
      ),
    );
  }
}

class _InteractiveToolStepRow extends StatefulWidget {
  const _InteractiveToolStepRow({
    required this.step,
    required this.copy,
    required this.sessionId,
    this.controller,
  });

  final ToolStep step;
  final AppCopy copy;
  final String sessionId;
  final AppController? controller;

  @override
  State<_InteractiveToolStepRow> createState() => _InteractiveToolStepRowState();
}

class _InteractiveToolStepRowState extends State<_InteractiveToolStepRow> {
  bool _open = false;
  bool _loading = false;
  Map<String, dynamic>? _detail;

  Future<void> _toggle() async {
    final next = !_open;
    setState(() => _open = next);
    if (!next) return;
    final st = widget.step;
    if (_detail == null && widget.controller != null && widget.sessionId.isNotEmpty && st.stepId.isNotEmpty && (st.hasDetail || st.text.isEmpty)) {
      setState(() => _loading = true);
      final res = await widget.controller!.fetchStepDetailCached(widget.sessionId, st.stepId);
      if (mounted) {
        setState(() {
          _loading = false;
          _detail = res;
        });
      }
    }
  }

  String _stepVerbLabel(ToolStep st) {
    final isZh = widget.copy.localeCode.startsWith('zh');
    if (st.stepKind == 'thinking') return widget.copy.thinkingTitle;
    if (st.stepKind == 'commentary') return isZh ? '说明' : 'Note';
    final name = st.toolName.isNotEmpty ? st.toolName : st.variant;
    switch (name.toLowerCase()) {
      case 'run_command':
      case 'shell':
      case 'bash':
        return isZh ? '命令' : 'Run';
      case 'read_file':
      case 'read':
        return isZh ? '读取' : 'Read';
      case 'edit_file':
      case 'write_file':
      case 'apply_patch':
        return isZh ? '编辑' : 'Edit';
      case 'search':
      case 'grep':
        return isZh ? '搜索' : 'Search';
      default:
        return name.isNotEmpty ? name : (isZh ? '调用' : 'Tool');
    }
  }

  IconData _stepIcon(ToolStep st) {
    if (st.stepKind == 'thinking') return LucideIcons.brain;
    if (st.stepKind == 'commentary') return LucideIcons.messageSquareText;
    final v = '${st.toolName} ${st.variant}'.toLowerCase();
    if (v.contains('read')) return LucideIcons.fileText;
    if (v.contains('edit') || v.contains('write') || v.contains('patch')) return LucideIcons.filePen;
    if (v.contains('search') || v.contains('grep')) return LucideIcons.search;
    if (v.contains('image')) return LucideIcons.image;
    return LucideIcons.terminal;
  }

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    final st = widget.step;
    final label = _stepVerbLabel(st);
    final summary = st.target.isNotEmpty ? st.target : st.preview;
    final isRunning = st.status == 'running';

    final detailData = _detail?['step'] is Map ? Map<String, dynamic>.from(_detail!['step'] as Map) : _detail;
    final fullText = (detailData?['text'] ?? detailData?['command'] ?? detailData?['input'] ?? st.text).toString();
    final output = (detailData?['output'] ?? detailData?['stdout'] ?? detailData?['result'] ?? st.preview).toString();

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        InkWell(
          onTap: _toggle,
          borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
          child: Padding(
            padding: const EdgeInsets.symmetric(vertical: 5, horizontal: 2),
            child: Row(
              children: [
                Icon(
                  _stepIcon(st),
                  size: 13.5,
                  color: isRunning ? p.gold : p.muted,
                ),
                const SizedBox(width: 7),
                Text(
                  label,
                  style: TextStyle(fontSize: 13.5, fontWeight: FontWeight.w600, color: isRunning ? p.gold : p.fg),
                ),
                if (summary.isNotEmpty) ...[
                  Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 5),
                    child: Text('·', style: TextStyle(fontSize: 13, color: p.muted)),
                  ),
                  Expanded(
                    child: Text(
                      summary.replaceAll('\n', ' '),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: LmcpTheme.monoStyle(fontSize: 13, color: p.muted),
                    ),
                  ),
                ] else
                  const Spacer(),
                if (isRunning) ...[
                  const SizedBox(width: 6),
                  Container(
                    padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 1),
                    decoration: BoxDecoration(
                      color: p.goldSoft,
                      border: Border.all(color: p.gold.withValues(alpha: 0.7)),
                      borderRadius: BorderRadius.circular(2),
                    ),
                    child: Text(
                      widget.copy.localeCode.startsWith('zh') ? '运行中' : 'Running',
                      style: TextStyle(fontSize: 13, color: p.gold, height: 1.1),
                    ),
                  ),
                ],
                const SizedBox(width: 4),
                Icon(
                  _open ? LucideIcons.chevronDown : LucideIcons.chevronRight,
                  size: 13,
                  color: p.muted,
                ),
              ],
            ),
          ),
        ),
        if (_open)
          Container(
            margin: const EdgeInsets.only(bottom: 6, left: 2),
            padding: const EdgeInsets.all(9),
            decoration: BoxDecoration(
              color: p.codeBg,
              border: Border.all(color: p.borderStrong),
              borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
            ),
            child: _loading
                ? Text(widget.copy.text('session.loadingDetail', '加载中...'), style: TextStyle(fontSize: 13, color: p.muted))
                : Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      Row(
                        children: [
                          Expanded(
                            child: Text(
                              '${st.variant.isNotEmpty ? st.variant.toUpperCase() : "STEP"} · ${st.toolName.isNotEmpty ? st.toolName : label}',
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: LmcpTheme.monoStyle(fontSize: 13, fontWeight: FontWeight.w600, color: p.muted),
                            ),
                          ),
                          InkWell(
                            onTap: () {
                              final txt = fullText.isNotEmpty ? fullText : output;
                              if (txt.isEmpty) return;
                              Clipboard.setData(ClipboardData(text: txt));
                              ScaffoldMessenger.maybeOf(context)
                                ?..hideCurrentSnackBar()
                                ..showSnackBar(SnackBar(content: Text(widget.copy.copied), duration: const Duration(milliseconds: 1200)));
                            },
                            child: Padding(
                              padding: const EdgeInsets.all(2),
                              child: Icon(LucideIcons.copy, size: 13.5, color: p.muted),
                            ),
                          ),
                        ],
                      ),
                      if (fullText.isNotEmpty) ...[
                        const SizedBox(height: 6),
                        Text(
                          fullText,
                          style: LmcpTheme.monoStyle(fontSize: 13, color: p.fg, height: 1.45),
                        ),
                      ],
                      if (output.isNotEmpty && output != fullText) ...[
                        const SizedBox(height: 6),
                        Divider(color: p.border, height: 1),
                        const SizedBox(height: 6),
                        Text(
                          output.length > 1600 ? '${output.substring(0, 1600)}\n...' : output,
                          style: LmcpTheme.monoStyle(fontSize: 13, color: p.muted, height: 1.45),
                        ),
                      ],
                    ],
                  ),
          ),
      ],
    );
  }
}
