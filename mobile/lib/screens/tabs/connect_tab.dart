import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

import '../../l10n/app_copy.dart';
import '../../models/device_profile.dart';
import '../../services/live_transport.dart';
import '../../state/app_controller.dart';
import '../../theme/lmcp_theme.dart';
import '../../widgets/status_dot.dart';

/// Connect tab aligned with AGENTS.md §0:
/// Displays current link status, connection actions & add-computer pairing
/// WITHOUT duplicating the device list (device switching lives solely in top switcher).
class ConnectTab extends StatelessWidget {
  const ConnectTab({
    super.key,
    required this.controller,
    required this.onAddComputer,
  });

  final AppController controller;
  final VoidCallback onAddComputer;

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    return ValueListenableBuilder<AppCopy>(
      valueListenable: controller.copy,
      builder: (context, copy, _) {
        return ValueListenableBuilder<DeviceProfile?>(
          valueListenable: controller.activeDevice,
          builder: (context, dev, _) {
            return ValueListenableBuilder<LinkStatusSnapshot>(
              valueListenable: controller.linkStatus,
              builder: (context, link, _) {
                final origin = dev?.origin ?? '';
                final cleanHost = origin.replaceFirst(RegExp(r'^https?://'), '');
                final statusCode = link.state == LiveLinkState.open
                    ? 'ok'
                    : (link.state == LiveLinkState.connecting || link.state == LiveLinkState.reconnecting)
                        ? 'gold'
                        : 'err';
                final statusText = link.state == LiveLinkState.open
                    ? (link.rttMs > 0 ? '[ LINK ACTIVE · ${link.rttMs}ms ]' : '[ LINK ACTIVE ]')
                    : link.state == LiveLinkState.reconnecting
                        ? '[ RECONNECTING ]'
                        : '[ STANDBY ]';

                return ListView(
                  padding: const EdgeInsets.all(14),
                  children: [
                    Container(
                      padding: const EdgeInsets.all(14),
                      decoration: BoxDecoration(
                        color: p.surface,
                        border: Border.all(color: p.borderStrong, width: 1),
                        borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
                      ),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Row(
                            children: [
                              StatusDot(status: statusCode, size: 9),
                              const SizedBox(width: 8),
                              Expanded(
                                child: Text(
                                  copy.tabConnect,
                                  style: TextStyle(fontSize: 16, fontWeight: FontWeight.w700, color: p.fg),
                                ),
                              ),
                              Text(
                                statusText,
                                style: TextStyle(
                                  fontSize: 13,
                                  fontFamily: 'monospace',
                                  color: link.state == LiveLinkState.open ? p.ok : p.warn,
                                ),
                              ),
                            ],
                          ),
                          if (cleanHost.isNotEmpty) ...[
                            const SizedBox(height: 6),
                            SelectableText(
                              cleanHost,
                              style: TextStyle(fontSize: 13.5, fontFamily: 'monospace', color: p.muted),
                            ),
                          ],
                          const SizedBox(height: 14),
                          Row(
                            children: [
                              Expanded(
                                child: ElevatedButton.icon(
                                  onPressed: onAddComputer,
                                  icon: Icon(LucideIcons.plus, size: 15, color: p.goldFg),
                                  label: Text(copy.connectAddComputer),
                                ),
                              ),
                              const SizedBox(width: 8),
                              Expanded(
                                child: OutlinedButton.icon(
                                  onPressed: () => controller.refreshBootstrap(force: true),
                                  icon: Icon(LucideIcons.refreshCw, size: 15, color: p.fg),
                                  label: Text(copy.refresh),
                                ),
                              ),
                            ],
                          ),
                        ],
                      ),
                    ),
                    const SizedBox(height: 12),
                    Material(
                      color: p.surface,
                      shape: RoundedRectangleBorder(
                        side: BorderSide(color: p.borderStrong, width: 1),
                        borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
                      ),
                      clipBehavior: Clip.antiAlias,
                      child: Column(
                        children: [
                          ListTile(
                            dense: true,
                            leading: Icon(LucideIcons.link, size: 16, color: p.muted),
                            title: Text(copy.connectCopyUrl, style: TextStyle(fontSize: 14.5, color: p.fg)),
                            onTap: origin.isEmpty
                                ? null
                                : () {
                                    Clipboard.setData(ClipboardData(text: origin));
                                    ScaffoldMessenger.of(context)
                                      ..hideCurrentSnackBar()
                                      ..showSnackBar(SnackBar(content: Text(copy.copied)));
                                  },
                          ),
                        ],
                      ),
                    ),
                  ],
                );
              },
            );
          },
        );
      },
    );
  }
}
