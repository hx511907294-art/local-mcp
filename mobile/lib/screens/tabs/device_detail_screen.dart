import 'package:flutter/services.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:material_ui/material_ui.dart';

import '../../l10n/app_copy.dart';
import '../../models/device_profile.dart';
import '../../models/session_models.dart';
import '../../state/app_controller.dart';
import '../../theme/lmcp_theme.dart';
import '../../widgets/lmcp_widgets.dart';
import '../../widgets/status_dot.dart';

/// Detail subview for a saved or paired remote device.
/// Supports switching active device, probing real HTTP latency, copying URL/key,
/// and removing saved devices.
class DeviceDetailScreen extends StatefulWidget {
  const DeviceDetailScreen({
    super.key,
    required this.controller,
    required this.deviceId,
    required this.alias,
    required this.origin,
    this.savedProfile,
    this.peerInfo,
    this.isActive = false,
  });

  final AppController controller;
  final String deviceId;
  final String alias;
  final String origin;
  final DeviceProfile? savedProfile;
  final PeerDeviceInfo? peerInfo;
  final bool isActive;

  @override
  State<DeviceDetailScreen> createState() => _DeviceDetailScreenState();
}

class _DeviceDetailScreenState extends State<DeviceDetailScreen> {
  bool _probing = false;
  String _probeResult = '';
  bool _probeOk = false;

  void _copy(String value) {
    if (value.isEmpty) return;
    Clipboard.setData(ClipboardData(text: value));
    if (!mounted) return;
    ScaffoldMessenger.of(context)
      ..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(content: Text(widget.controller.copy.value.copied)));
  }

  Future<void> _probeLatency() async {
    if (widget.origin.isEmpty || _probing) return;
    setState(() {
      _probing = true;
      _probeResult = '';
    });
    final sw = Stopwatch()..start();
    final res = await widget.controller.api.sessionCheck(
      widget.origin,
      token: widget.savedProfile?.token ?? '',
    );
    sw.stop();
    if (!mounted) return;
    final c = widget.controller.copy.value;
    setState(() {
      _probing = false;
      _probeOk = res.ok;
      _probeResult = res.ok
          ? '${sw.elapsedMilliseconds}ms'
          : (res.error.isNotEmpty ? res.error : c.text('rooms.contactsOfflineTag', 'Offline'));
    });
  }

  Future<void> _removeSaved() async {
    final saved = widget.savedProfile;
    if (saved == null) return;
    await widget.controller.store.removeDevice(saved.id);
    widget.controller.savedDevices.value = widget.controller.store.listDevices();
    if (mounted) Navigator.of(context).maybePop();
  }

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    final osKey = resolveDeviceOsKey(
      deviceId: widget.deviceId,
      alias: widget.alias,
      platform: widget.peerInfo?.platform ?? '',
    );
    final hostLabel = widget.origin.replaceFirst(RegExp(r'^https?://'), '');
    final online = widget.peerInfo?.online ?? widget.isActive;
    final isLanOnly = widget.origin.contains('192.168.') ||
        widget.origin.contains('10.') ||
        widget.origin.contains('127.0.0.1') ||
        widget.origin.contains('localhost');

    return ValueListenableBuilder<AppCopy>(
      valueListenable: widget.controller.copy,
      builder: (context, copy, _) {
        final statusLabel = _probeResult.isNotEmpty
            ? _probeResult
            : online
                ? ((widget.peerInfo?.latencyMs ?? 0) > 0
                    ? '${widget.peerInfo!.latencyMs}ms'
                    : copy.text('rooms.contactsOnlineTag', 'Online'))
                : (isLanOnly
                    ? copy.text('rooms.connectLanUnreachable', 'LAN unreachable')
                    : copy.text('rooms.contactsOfflineTag', 'Offline'));

        return Scaffold(
          backgroundColor: p.bg,
          appBar: PreferredSize(
            preferredSize: const Size.fromHeight(48),
            child: Container(
              decoration: BoxDecoration(
                color: p.rail,
                border: Border(bottom: BorderSide(color: p.border, width: 1)),
              ),
              child: SafeArea(
                bottom: false,
                child: SizedBox(
                  height: 48,
                  child: Row(
                    children: [
                      const SizedBox(width: 6),
                      InkWell(
                        onTap: () => Navigator.of(context).maybePop(),
                        borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
                        child: Padding(
                          padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 8),
                          child: Row(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              Icon(LucideIcons.chevronLeft, size: 18, color: p.fg),
                              const SizedBox(width: 4),
                              Text(
                                copy.tabConnect,
                                style: TextStyle(fontSize: 13.5, color: p.muted),
                              ),
                              Padding(
                                padding: const EdgeInsets.symmetric(horizontal: 6),
                                child: Text('/', style: TextStyle(fontSize: 13.5, color: p.muted)),
                              ),
                              ConstrainedBox(
                                constraints: const BoxConstraints(maxWidth: 180),
                                child: Text(
                                  widget.alias,
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                  style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: p.fg),
                                ),
                              ),
                            ],
                          ),
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ),
          body: ListView(
            padding: const EdgeInsets.fromLTRB(12, 14, 12, 24),
            children: [
              LmcpCard(
                borderColor: widget.isActive ? p.gold.withValues(alpha: 0.45) : p.borderStrong,
                padding: const EdgeInsets.all(14),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Row(
                      children: [
                        DeviceAvatarIcon(osKey: osKey, active: widget.isActive, size: 40, iconSize: 18),
                        const SizedBox(width: 12),
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(
                                widget.alias,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: TextStyle(fontSize: 15.5, fontWeight: FontWeight.w600, color: p.fg),
                              ),
                              const SizedBox(height: 2),
                              Row(
                                children: [
                                  StatusDot(
                                    status: (_probeResult.isNotEmpty ? _probeOk : online) ? 'ok' : 'muted',
                                    size: 7,
                                  ),
                                  const SizedBox(width: 6),
                                  Flexible(
                                    child: Text(
                                      '$statusLabel · ${deviceOsLabel(osKey)}',
                                      maxLines: 1,
                                      overflow: TextOverflow.ellipsis,
                                      style: LmcpTheme.monoStyle(fontSize: 13, color: p.muted),
                                    ),
                                  ),
                                ],
                              ),
                            ],
                          ),
                        ),
                        if (widget.isActive)
                          Container(
                            padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 2),
                            decoration: BoxDecoration(
                              color: p.goldSoft,
                              border: Border.all(color: p.gold.withValues(alpha: 0.5)),
                              borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
                            ),
                            child: Text(
                              copy.text('rooms.connectActiveBadge', 'Active'),
                              style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: p.gold),
                            ),
                          ),
                      ],
                    ),
                    if (hostLabel.isNotEmpty) ...[
                      const SizedBox(height: 12),
                      Container(
                        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                        decoration: BoxDecoration(
                          color: p.bg,
                          border: Border.all(color: p.border),
                          borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
                        ),
                        child: Row(
                          children: [
                            Expanded(
                              child: Text(
                                hostLabel,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: LmcpTheme.monoStyle(fontSize: 13, color: p.fg),
                              ),
                            ),
                            const SizedBox(width: 8),
                            InkWell(
                              onTap: () => _copy(widget.origin),
                              child: Icon(LucideIcons.copy, size: 15, color: p.muted),
                            ),
                          ],
                        ),
                      ),
                    ],
                    const SizedBox(height: 12),
                    Row(
                      children: [
                        if (!widget.isActive) ...[
                          Expanded(
                            child: ElevatedButton(
                              onPressed: () async {
                                if (widget.savedProfile != null) {
                                  await widget.controller.activateDevice(widget.savedProfile!);
                                } else if (widget.peerInfo != null) {
                                  await widget.controller.selectPeerDevice(widget.peerInfo!);
                                }
                                if (context.mounted) Navigator.of(context).maybePop();
                              },
                              child: Text(copy.text('rooms.connectSwitchBtn', 'Switch')),
                            ),
                          ),
                          const SizedBox(width: 8),
                        ],
                        Expanded(
                          child: OutlinedButton.icon(
                            onPressed: (widget.origin.isEmpty || _probing) ? null : _probeLatency,
                            icon: Icon(LucideIcons.activity, size: 15, color: p.fg),
                            label: Text(
                              _probing
                                  ? copy.text('workbench.rttProbing', 'Probing...')
                                  : copy.text('workbench.netProbeNowBtn', 'Probe'),
                            ),
                          ),
                        ),
                      ],
                    ),
                  ],
                ),
              ),
              const SizedBox(height: 14),
              LmcpCard(
                child: Column(
                  children: [
                    ListTile(
                      dense: true,
                      leading: Icon(LucideIcons.link, size: 16, color: p.muted),
                      title: Text(copy.connectCopyUrl, style: TextStyle(fontSize: 14.5, color: p.fg)),
                      trailing: Icon(LucideIcons.copy, size: 14, color: p.muted),
                      onTap: widget.origin.isEmpty ? null : () => _copy(widget.origin),
                    ),
                    if (widget.savedProfile != null && widget.savedProfile!.token.isNotEmpty) ...[
                      Divider(color: p.border, height: 1),
                      ListTile(
                        dense: true,
                        leading: Icon(LucideIcons.keyRound, size: 16, color: p.muted),
                        title: Text(copy.connectCopyKey, style: TextStyle(fontSize: 14.5, color: p.fg)),
                        trailing: Icon(LucideIcons.copy, size: 14, color: p.muted),
                        onTap: () => _copy(widget.savedProfile!.token),
                      ),
                    ],
                    if (widget.savedProfile != null && !widget.isActive) ...[
                      Divider(color: p.border, height: 1),
                      ListTile(
                        dense: true,
                        leading: Icon(LucideIcons.trash2, size: 16, color: p.err),
                        title: Text(
                          copy.text('rooms.deleteBtn', 'Remove'),
                          style: TextStyle(fontSize: 14.5, color: p.err),
                        ),
                        onTap: _removeSaved,
                      ),
                    ],
                  ],
                ),
              ),
            ],
          ),
        );
      },
    );
  }
}
