import 'package:flutter/services.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:material_ui/material_ui.dart';

import '../../l10n/app_copy.dart';
import '../../models/device_profile.dart';
import '../../services/live_transport.dart';
import '../../services/native_host.dart';
import '../../state/app_controller.dart';
import '../../theme/lmcp_theme.dart';
import '../../widgets/status_dot.dart';

/// Connect tab aligned with AGENTS.md §0:
/// - Displays current link status, QR pairing, Nearby LAN discovery, and the
///   Android Standalone Mobile Node control card WITHOUT duplicating the device list.
class ConnectTab extends StatefulWidget {
  const ConnectTab({
    super.key,
    required this.controller,
    required this.onAddComputer,
  });

  final AppController controller;
  final VoidCallback onAddComputer;

  @override
  State<ConnectTab> createState() => _ConnectTabState();
}

class _ConnectTabState extends State<ConnectTab> {
  @override
  void initState() {
    super.initState();
    widget.controller.startLanDiscovery();
    widget.controller.refreshStandaloneNodeStatus();
  }

  @override
  void dispose() {
    widget.controller.stopLanDiscovery();
    super.dispose();
  }

  void _copy(String value) {
    if (value.isEmpty) return;
    Clipboard.setData(ClipboardData(text: value));
    if (!mounted) return;
    ScaffoldMessenger.of(context)
      ..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(content: Text(widget.controller.copy.value.copied)));
  }

  Future<void> _showCfConfigDialog(PhoneNodeStatus node) async {
    final hostCtrl = TextEditingController(text: node.cfHostname);
    final tokenCtrl = TextEditingController();
    await showDialog<void>(
      context: context,
      builder: (ctx) {
        final p = ctx.lmcp;
        return AlertDialog(
          backgroundColor: p.surface,
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
            side: BorderSide(color: p.borderStrong),
          ),
          title: Text('Cloudflare Tunnel', style: TextStyle(fontSize: 16, color: p.fg)),
          content: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              TextField(
                controller: hostCtrl,
                decoration: const InputDecoration(hintText: 'phone.example.com'),
              ),
              const SizedBox(height: 10),
              TextField(
                controller: tokenCtrl,
                obscureText: true,
                decoration: InputDecoration(
                  hintText: node.cfTokenSet ? 'Token configured (leave empty to keep)' : 'Cloudflare API Token (optional)',
                ),
              ),
            ],
          ),
          actions: [
            if (node.cfAuthorized)
              TextButton(
                onPressed: () async {
                  await widget.controller.resetStandaloneNodeCfAuth();
                  if (ctx.mounted) Navigator.of(ctx).pop();
                },
                child: Text('Reset Auth', style: TextStyle(color: p.err)),
              ),
            TextButton(
              onPressed: () => Navigator.of(ctx).pop(),
              child: Text(widget.controller.copy.value.text('rooms.cancelBtn', 'Cancel')),
            ),
            ElevatedButton(
              onPressed: () async {
                await widget.controller.setStandaloneNodeCfConfig(
                  hostCtrl.text.trim(),
                  tokenCtrl.text.trim(),
                );
                if (ctx.mounted) Navigator.of(ctx).pop();
              },
              child: const Text('Save'),
            ),
          ],
        );
      },
    );
    hostCtrl.dispose();
    tokenCtrl.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    return ValueListenableBuilder<AppCopy>(
      valueListenable: widget.controller.copy,
      builder: (context, copy, _) {
        return ValueListenableBuilder<DeviceProfile?>(
          valueListenable: widget.controller.activeDevice,
          builder: (context, dev, _) {
            return ValueListenableBuilder<LinkStatusSnapshot>(
              valueListenable: widget.controller.linkStatus,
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
                              if (NativeHostBridge.isSupported) ...[
                                Expanded(
                                  child: ElevatedButton.icon(
                                    onPressed: () async {
                                      final err = await widget.controller.scanQrAndConnect();
                                      if (err != null && context.mounted) {
                                        ScaffoldMessenger.of(context)
                                          ..hideCurrentSnackBar()
                                          ..showSnackBar(SnackBar(content: Text(err)));
                                      }
                                    },
                                    icon: Icon(LucideIcons.scanQrCode, size: 15, color: p.goldFg),
                                    label: Text(copy.text('rooms.connectScanBtn', '扫码连接')),
                                  ),
                                ),
                                const SizedBox(width: 8),
                              ],
                              Expanded(
                                child: OutlinedButton.icon(
                                  onPressed: widget.onAddComputer,
                                  icon: Icon(LucideIcons.plus, size: 15, color: p.fg),
                                  label: Text(copy.connectAddComputer),
                                ),
                              ),
                            ],
                          ),
                          const SizedBox(height: 8),
                          Row(
                            children: [
                              Expanded(
                                child: OutlinedButton.icon(
                                  onPressed: origin.isEmpty ? null : () => _copy(origin),
                                  icon: Icon(LucideIcons.link, size: 15, color: p.muted),
                                  label: Text(copy.connectCopyUrl),
                                ),
                              ),
                              const SizedBox(width: 8),
                              Expanded(
                                child: OutlinedButton.icon(
                                  onPressed: () async {
                                    await widget.controller.refreshBootstrap(force: true);
                                    await widget.controller.refreshStandaloneNodeStatus();
                                  },
                                  icon: Icon(LucideIcons.refreshCw, size: 15, color: p.fg),
                                  label: Text(copy.refresh),
                                ),
                              ),
                            ],
                          ),
                        ],
                      ),
                    ),
                    if (NativeHostBridge.isSupported) ...[
                      const SizedBox(height: 14),
                      _StandaloneNodeCard(
                        controller: widget.controller,
                        onCopy: _copy,
                        onConfigureCf: _showCfConfigDialog,
                      ),
                      ValueListenableBuilder<List<NearbyLanPeer>>(
                        valueListenable: widget.controller.nearbyLanPeers,
                        builder: (context, peers, _) {
                          if (peers.isEmpty) return const SizedBox.shrink();
                          return Padding(
                            padding: const EdgeInsets.only(top: 14),
                            child: Material(
                              color: p.surface,
                              shape: RoundedRectangleBorder(
                                side: BorderSide(color: p.borderStrong, width: 1),
                                borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
                              ),
                              clipBehavior: Clip.antiAlias,
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.stretch,
                                children: [
                                  Padding(
                                    padding: const EdgeInsets.fromLTRB(12, 10, 12, 6),
                                    child: Text(
                                      'NEARBY LAN',
                                      style: TextStyle(
                                        fontSize: 13,
                                        fontFamily: 'monospace',
                                        fontWeight: FontWeight.w600,
                                        color: p.muted,
                                      ),
                                    ),
                                  ),
                                  Divider(color: p.border, height: 1),
                                  for (final peer in peers)
                                    ListTile(
                                      dense: true,
                                      leading: const StatusDot(status: 'ok', size: 8),
                                      title: Text(peer.displayName, style: TextStyle(fontSize: 14, color: p.fg)),
                                      subtitle: Text(
                                        peer.preferredEndpoint.replaceFirst(RegExp(r'^https?://'), ''),
                                        style: TextStyle(fontSize: 13, fontFamily: 'monospace', color: p.muted),
                                      ),
                                      trailing: Icon(LucideIcons.chevronRight, size: 15, color: p.muted),
                                      onTap: () => widget.controller.connectToServer(rawInput: peer.preferredEndpoint),
                                    ),
                                ],
                              ),
                            ),
                          );
                        },
                      ),
                    ],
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

class _StandaloneNodeCard extends StatelessWidget {
  const _StandaloneNodeCard({
    required this.controller,
    required this.onCopy,
    required this.onConfigureCf,
  });

  final AppController controller;
  final ValueChanged<String> onCopy;
  final Future<void> Function(PhoneNodeStatus node) onConfigureCf;

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    final copy = controller.copy.value;
    return ValueListenableBuilder<PhoneNodeStatus>(
      valueListenable: controller.standaloneNode,
      builder: (context, node, _) {
        final dot = node.paused
            ? 'gold'
            : (node.running ? 'ok' : 'muted');
        final statusLabel = node.paused
            ? 'PAUSED'
            : (node.running ? 'ONLINE' : 'OFFLINE');
        final tunnelModes = const <(String, String)>[
          ('none', 'LAN'),
          ('cloudflare', 'CF Quick'),
          ('cloudflare_auth', 'CF Auth'),
          ('tailscale', 'Tailscale'),
        ];

        return Material(
          color: p.surface,
          shape: RoundedRectangleBorder(
            side: BorderSide(color: p.borderStrong, width: 1),
            borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
          ),
          clipBehavior: Clip.antiAlias,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(12, 10, 10, 10),
                child: Row(
                  children: [
                    StatusDot(status: dot, size: 8),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Text(
                        '本机受控节点 · $statusLabel',
                        style: TextStyle(fontSize: 14.5, fontWeight: FontWeight.w600, color: p.fg),
                      ),
                    ),
                    if (node.paused)
                      TextButton(
                        onPressed: () => controller.setStandaloneNodePaused(false),
                        child: Text('恢复', style: TextStyle(fontSize: 13, color: p.gold)),
                      ),
                    Switch(
                      value: node.enabled,
                      activeThumbColor: p.gold,
                      onChanged: (v) => controller.setStandaloneNodeEnabled(v),
                    ),
                  ],
                ),
              ),
              if (node.mcpUrl.isNotEmpty || node.lanUrl.isNotEmpty) ...[
                Divider(color: p.border, height: 1),
                ListTile(
                  dense: true,
                  leading: Icon(LucideIcons.globe, size: 15, color: p.muted),
                  title: Text(
                    node.mcpUrl.isNotEmpty ? node.mcpUrl : node.lanUrl,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(fontSize: 13, fontFamily: 'monospace', color: p.fg),
                  ),
                  trailing: Icon(LucideIcons.copy, size: 14, color: p.muted),
                  onTap: () => onCopy(node.mcpUrl.isNotEmpty ? node.mcpUrl : node.lanUrl),
                ),
              ],
              if (node.lastError.isNotEmpty)
                Padding(
                  padding: const EdgeInsets.fromLTRB(12, 0, 12, 8),
                  child: Text(node.lastError, style: TextStyle(fontSize: 13, color: p.err)),
                ),
              Divider(color: p.border, height: 1),
              Padding(
                padding: const EdgeInsets.fromLTRB(12, 10, 12, 10),
                child: Wrap(
                  spacing: 6,
                  runSpacing: 6,
                  children: [
                    for (final (id, label) in tunnelModes)
                      InkWell(
                        onTap: () => controller.setStandaloneNodeTunnelMode(id),
                        child: Container(
                          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                          decoration: BoxDecoration(
                            color: node.tunnelMode == id ? p.gold : p.bg,
                            border: Border.all(
                              color: node.tunnelMode == id ? p.gold : p.borderStrong,
                              width: 1,
                            ),
                            borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
                          ),
                          child: Text(
                            label,
                            style: TextStyle(
                              fontSize: 13,
                              fontWeight: FontWeight.w600,
                              color: node.tunnelMode == id ? p.goldFg : p.muted,
                            ),
                          ),
                        ),
                      ),
                  ],
                ),
              ),
              if (node.tunnelMode == 'cloudflare_auth') ...[
                Divider(color: p.border, height: 1),
                ListTile(
                  dense: true,
                  leading: Icon(LucideIcons.cloud, size: 15, color: node.cfAuthorized ? p.ok : p.warn),
                  title: Text(
                    node.cfHostname.isNotEmpty ? node.cfHostname : 'Configure CF Domain & Token',
                    style: TextStyle(fontSize: 13.5, color: p.fg),
                  ),
                  trailing: Icon(LucideIcons.chevronRight, size: 15, color: p.muted),
                  onTap: () => onConfigureCf(node),
                ),
              ],
              Divider(color: p.border, height: 1),
              ListTile(
                dense: true,
                leading: Icon(LucideIcons.shieldCheck, size: 15, color: p.muted),
                title: Text('Node Permission', style: TextStyle(fontSize: 14, color: p.fg)),
                trailing: Text(
                  node.permission == 'readwrite' ? 'Read-Write' : 'Read-Only',
                  style: TextStyle(
                    fontSize: 13,
                    fontFamily: 'monospace',
                    color: node.permission == 'readwrite' ? p.warn : p.ok,
                  ),
                ),
                onTap: () => controller.setStandaloneNodePermission(
                  node.permission == 'readwrite' ? 'readonly' : 'readwrite',
                ),
              ),
              Divider(color: p.border, height: 1),
              Row(
                children: [
                  Expanded(
                    child: TextButton.icon(
                      onPressed: () async {
                        final secret = await controller.getStandaloneNodeSecret();
                        if (secret.isNotEmpty) onCopy(secret);
                      },
                      icon: Icon(LucideIcons.keyRound, size: 14, color: p.muted),
                      label: Text('Copy Key', style: TextStyle(fontSize: 13, color: p.fg)),
                    ),
                  ),
                  Container(width: 1, height: 24, color: p.border),
                  Expanded(
                    child: TextButton.icon(
                      onPressed: () => controller.rotateStandaloneNodeSecret(),
                      icon: Icon(LucideIcons.rotateCw, size: 14, color: p.muted),
                      label: Text('Rotate Key', style: TextStyle(fontSize: 13, color: p.fg)),
                    ),
                  ),
                ],
              ),
              Divider(color: p.border, height: 1),
              SwitchListTile(
                dense: true,
                activeThumbColor: p.gold,
                title: Text(
                  copy.text('rooms.nodeSensitiveGuardLabel', 'Sensitive App Guard'),
                  style: TextStyle(fontSize: 13.5, color: p.fg),
                ),
                subtitle: Text(
                  copy.text('rooms.nodeSensitiveGuardDesc', 'Block banking, payment, and password manager apps'),
                  style: TextStyle(fontSize: 13, color: p.muted),
                ),
                value: node.sensitiveGuardEnabled,
                onChanged: (v) => controller.setStandaloneNodeSensitiveGuard(v),
              ),
              Divider(color: p.border, height: 1),
              SwitchListTile(
                dense: true,
                activeThumbColor: p.gold,
                title: Text(
                  copy.text('rooms.nodeShowOverlayLabel', 'Visual Control Cursor'),
                  style: TextStyle(fontSize: 13.5, color: p.fg),
                ),
                subtitle: Text(
                  copy.text('rooms.nodeShowOverlayDesc', 'Show cursor, tap ripples, and drag trails'),
                  style: TextStyle(fontSize: 13, color: p.muted),
                ),
                value: node.showOverlayEnabled,
                onChanged: (v) => controller.setStandaloneNodeShowOverlay(v),
              ),
              Divider(color: p.border, height: 1),
              SwitchListTile(
                dense: true,
                activeThumbColor: p.gold,
                title: Text(
                  copy.text('rooms.nodePasswordGuardLabel', 'Password Field Guard'),
                  style: TextStyle(fontSize: 13.5, color: p.fg),
                ),
                subtitle: Text(
                  copy.text('rooms.nodePasswordGuardDesc', 'Block typing in password fields. Turning off allows masked entry.'),
                  style: TextStyle(fontSize: 13, color: p.muted),
                ),
                value: node.passwordGuardEnabled,
                onChanged: (v) => controller.setStandaloneNodePasswordGuard(v),
              ),
              Divider(color: p.border, height: 1),
              _PermRow(
                label: 'Accessibility Control',
                granted: node.accessibility,
                onTap: () => controller.openSystemSetting('accessibility'),
              ),
              Divider(color: p.border, height: 1),
              _PermRow(
                label: 'All-Files Storage',
                granted: node.storageGranted,
                onTap: () => controller.openSystemSetting('storage'),
              ),
              Divider(color: p.border, height: 1),
              _PermRow(
                label: 'Battery Unrestricted',
                granted: node.batteryIgnored,
                onTap: () => controller.openSystemSetting('battery'),
              ),
              Divider(color: p.border, height: 1),
              _PermRow(
                label: 'Notification Listener',
                granted: node.notificationsEnabled,
                onTap: () => controller.openSystemSetting('notifications'),
              ),
            ],
          ),
        );
      },
    );
  }
}

class _PermRow extends StatelessWidget {
  const _PermRow({
    required this.label,
    required this.granted,
    required this.onTap,
  });

  final String label;
  final bool granted;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    return ListTile(
      dense: true,
      leading: StatusDot(status: granted ? 'ok' : 'muted', size: 7.5),
      title: Text(label, style: TextStyle(fontSize: 13.5, color: p.fg)),
      trailing: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Text(
            granted ? 'ON' : 'OFF',
            style: TextStyle(
              fontSize: 13,
              fontFamily: 'monospace',
              color: granted ? p.ok : p.muted,
            ),
          ),
          const SizedBox(width: 4),
          Icon(LucideIcons.chevronRight, size: 14, color: p.muted),
        ],
      ),
      onTap: onTap,
    );
  }
}
