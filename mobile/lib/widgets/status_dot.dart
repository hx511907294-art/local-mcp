import 'package:material_ui/material_ui.dart';

import '../theme/lmcp_theme.dart';

/// Zero-animation-overhead semantic status indicator dot.
class StatusDot extends StatelessWidget {
  const StatusDot({
    super.key,
    required this.status,
    this.size = 8.0,
  });

  final String status;
  final double size;

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    final Color color;
    switch (status.toLowerCase()) {
      case 'running':
      case 'online':
      case 'open':
      case 'ok':
        color = p.ok;
        break;
      case 'waiting':
      case 'reconnecting':
      case 'connecting':
      case 'gold':
        color = p.warn;
        break;
      case 'error':
      case 'failed':
      case 'err':
        color = p.err;
        break;
      default:
        color = p.muted.withValues(alpha: 0.55);
    }

    return Container(
      width: size,
      height: size,
      decoration: BoxDecoration(
        color: color,
        shape: BoxShape.circle,
      ),
    );
  }
}

class EngineBadge extends StatelessWidget {
  const EngineBadge({super.key, required this.engine});

  final String engine;

  static String displayName(String raw) {
    switch (raw.trim().toLowerCase()) {
      case 'antigravity':
        return 'Antigravity';
      case 'claude':
        return 'Claude Code';
      case 'codex':
        return 'Codex';
      case 'gemini':
        return 'Gemini CLI';
      case 'cursor':
        return 'Cursor';
      case 'opencode':
        return 'OpenCode';
      case 'zcode':
        return 'ZCode';
      default:
        final s = raw.trim();
        if (s.isEmpty) return 'Agent';
        return s[0].toUpperCase() + s.substring(1);
    }
  }

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
      decoration: BoxDecoration(
        color: p.elevated,
        border: Border.all(color: p.border, width: 1),
        borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
      ),
      child: Text(
        displayName(engine),
        style: TextStyle(
          fontSize: 13,
          fontWeight: FontWeight.w500,
          color: p.muted,
          height: 1.2,
        ),
      ),
    );
  }
}
