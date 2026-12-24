import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:material_ui/material_ui.dart';

import '../l10n/app_copy.dart';
import '../models/session_models.dart';
import '../theme/lmcp_theme.dart';
import 'status_dot.dart';

class ProcessGroupCard extends StatefulWidget {
  const ProcessGroupCard({
    super.key,
    required this.item,
    required this.copy,
  });

  static const int maxInitialSteps = 20;

  final TimelineItem item;
  final AppCopy copy;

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
    return sec < 60 ? '${sec.toStringAsFixed(1)}s' : '${(sec / 60).floor()}m ${(sec % 60).round()}s';
  }

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    final it = widget.item;
    final dur = _formatDuration(it.durationMs);
    final headline = it.active
        ? widget.copy.processRunning
        : (it.unrecoveredError && !it.hasFinalOutput)
            ? widget.copy.processFailed
            : '${widget.copy.processCompleted} · ${it.count}';

    final allSteps = it.steps;
    final omittedCount = (!_showAllSteps && allSteps.length > ProcessGroupCard.maxInitialSteps)
        ? allSteps.length - ProcessGroupCard.maxInitialSteps
        : 0;
    final visibleSteps = omittedCount > 0 ? allSteps.sublist(omittedCount) : allSteps;

    return Container(
      decoration: BoxDecoration(
        color: p.surface,
        border: Border.all(
          color: it.active
              ? p.gold
              : (it.unrecoveredError && !it.hasFinalOutput ? p.err : p.border),
          width: 1,
        ),
        borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
      ),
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
                      style: TextStyle(
                        fontSize: 13,
                        fontFamily: 'monospace',
                        color: p.muted,
                      ),
                    ),
                    const SizedBox(width: 6),
                  ],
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
                  if (omittedCount > 0)
                    Padding(
                      padding: const EdgeInsets.only(bottom: 4),
                      child: InkWell(
                        onTap: () => setState(() => _showAllSteps = true),
                        child: Text(
                          '+$omittedCount earlier steps',
                          style: TextStyle(
                            fontSize: 13,
                            fontWeight: FontWeight.w600,
                            color: p.gold,
                          ),
                        ),
                      ),
                    ),
                  for (final step in visibleSteps) _ToolStepRow(step: step, copy: widget.copy),
                ],
              ),
            ),
        ],
      ),
    );
  }
}

class _ToolStepRow extends StatelessWidget {
  const _ToolStepRow({required this.step, required this.copy});

  final ToolStep step;
  final AppCopy copy;

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    final isThink = step.stepKind == 'thinking';
    final label = isThink
        ? copy.thinkingTitle
        : (step.toolName.isNotEmpty ? step.toolName : step.variant);
    final detail = step.target.isNotEmpty ? step.target : step.preview;

    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 4),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Padding(
            padding: const EdgeInsets.only(top: 2),
            child: Icon(
              isThink ? LucideIcons.brain : LucideIcons.terminal,
              size: 13,
              color: step.status == 'running' ? p.gold : p.muted,
            ),
          ),
          const SizedBox(width: 8),
          Expanded(
            child: Text.rich(
              TextSpan(
                children: [
                  TextSpan(
                    text: label,
                    style: TextStyle(
                      fontSize: 13.5,
                      fontWeight: FontWeight.w600,
                      color: p.fg,
                    ),
                  ),
                  if (detail.isNotEmpty)
                    TextSpan(
                      text: '  $detail',
                      style: TextStyle(
                        fontSize: 13,
                        fontFamily: isThink ? null : 'monospace',
                        color: p.muted,
                      ),
                    ),
                ],
              ),
              maxLines: 3,
              overflow: TextOverflow.ellipsis,
            ),
          ),
        ],
      ),
    );
  }
}
