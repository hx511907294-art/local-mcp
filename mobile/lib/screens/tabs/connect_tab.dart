import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter/services.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:material_ui/material_ui.dart';

import '../../l10n/app_copy.dart';
import '../../models/device_profile.dart';
import '../../models/session_models.dart';
import '../../services/native_host.dart';
import '../../state/app_controller.dart';
import '../../theme/lmcp_theme.dart';
import '../../widgets/lmcp_widgets.dart';
import '../../widgets/status_dot.dart';
import 'device_detail_screen.dart';
import 'node_settings_screen.dart';

/// Connect tab aligned 1:1 with `renderMobileConnectTabMarkup` in
/// src/ui/public/mobile-tabs-module.js:
/// - `This Phone` hero card (Android node toggle, paused banner, grouped tunnel selector,
///   CF Auth domain + collapsible token, safe auth URL, copy MCP URL, Permissions & Status row)
/// - Grouped Paired / Saved Devices list (OS-grouped when >=2 OS types) -> DeviceDetailScreen
/// - Collapsible Add Computer panel (QR scan, Nearby LAN list, Manual Pair form)
class ConnectTab extends StatefulWidget {
  const ConnectTab({
    super.key,
    required this.controller,
    required this.onAddComputer,
    this.showAndroidNode,
  });

  final AppController controller;
  final VoidCallback onAddComputer;
  final bool? showAndroidNode;

  @override
  State<ConnectTab> createState() => _ConnectTabState();
}

class _ConnectTabState extends State<ConnectTab> {
  bool _addExpanded = false;
  bool _cfTokenOpen = false;
  bool _manualOpen = false;
  bool _manualBusy = false;
  String _manualError = '';
  bool _obscureManualKey = true;
  final TextEditingController _endpointCtrl = TextEditingController();
  final TextEditingController _manualKeyCtrl = TextEditingController();
  final TextEditingController _cfHostCtrl = TextEditingController();
  final TextEditingController _cfTokenCtrl = TextEditingController();

  bool get _isAndroid => widget.showAndroidNode ?? NativeHostBridge.isSupported;

  @override
  void initState() {
    super.initState();
    widget.controller.refreshStandaloneNodeStatus();
    _cfHostCtrl.text = widget.controller.standaloneNode.value.cfHostname;
  }

  @override
  void dispose() {
    if (_addExpanded) {
      widget.controller.stopLanDiscovery();
    }
    _endpointCtrl.dispose();
    _manualKeyCtrl.dispose();
    _cfHostCtrl.dispose();
    _cfTokenCtrl.dispose();
    super.dispose();
  }

  void _setAddExpanded(bool next) {
    if (_addExpanded == next) return;
    setState(() => _addExpanded = next);
    if (next) {
      widget.controller.startLanDiscovery();
    } else {
      widget.controller.stopLanDiscovery();
    }
  }

  void _copy(String value) {
    if (value.isEmpty) return;
    Clipboard.setData(ClipboardData(text: value));
    if (!mounted) return;
    ScaffoldMessenger.of(context)
      ..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(content: Text(widget.controller.copy.value.copied)));
  }

  void _openNodeSettings() {
    Navigator.of(context).push(
      CupertinoPageRoute<void>(
        builder: (_) => NodeSettingsScreen(controller: widget.controller),
      ),
    );
  }

  Future<void> _submitManualPair() async {
    final raw = _endpointCtrl.text.trim();
    if (raw.isEmpty) return;
    setState(() {
      _manualBusy = true;
      _manualError = '';
    });
    final err = await widget.controller.connectToServer(
      rawInput: raw,
      manualKey: _manualKeyCtrl.text.trim(),
    );
    if (!mounted) return;
    setState(() {
      _manualBusy = false;
      if (err == null) {
        _endpointCtrl.clear();
        _manualKeyCtrl.clear();
        _manualError = '';
        _setAddExpanded(false);
      } else {
        _manualError = err;
      }
    });
  }

  List<_DisplayDeviceItem> _collectDevices(
    List<DeviceProfile> saved,
    List<PeerDeviceInfo> peers,
    DeviceProfile? activeDev,
    String activePeerId,
  ) {
    final items = <_DisplayDeviceItem>[];
    final seenIds = <String>{};
    for (final d in saved) {
      seenIds.add(d.id);
      if (d.deviceId.isNotEmpty) seenIds.add(d.deviceId);
      final matchedPeer = peers.where((pe) =>
          (d.deviceId.isNotEmpty && pe.deviceId == d.deviceId) ||
          (d.origin.isNotEmpty && pe.origin == d.origin)).firstOrNull;
      final isActive = d.id == activeDev?.id && activePeerId.isEmpty;
      items.add(
        _DisplayDeviceItem(
          id: d.id,
          alias: d.alias,
          origin: d.origin,
          osKey: resolveDeviceOsKey(deviceId: d.deviceId, alias: d.alias),
          online: isActive || (matchedPeer?.online == true),
          active: isActive,
          latencyMs: matchedPeer?.latencyMs ?? 0,
          savedProfile: d,
          peerInfo: matchedPeer,
        ),
      );
    }
    for (final peer in peers.where((e) => e.contactType != 'contact' && !e.isSelf)) {
      if (seenIds.contains(peer.deviceId)) continue;
      seenIds.add(peer.deviceId);
      items.add(
        _DisplayDeviceItem(
          id: peer.deviceId,
          alias: peer.alias,
          origin: peer.origin,
          osKey: resolveDeviceOsKey(
            deviceId: peer.deviceId,
            alias: peer.alias,
            platform: peer.platform,
          ),
          online: peer.online,
          active: activePeerId == peer.deviceId,
          latencyMs: peer.latencyMs,
          peerInfo: peer,
        ),
      );
    }
    return items;
  }

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    return ValueListenableBuilder<AppCopy>(
      valueListenable: widget.controller.copy,
      builder: (context, copy, _) {
        return ValueListenableBuilder<DeviceProfile?>(
          valueListenable: widget.controller.activeDevice,
          builder: (context, activeDev, _) {
            return ValueListenableBuilder<List<DeviceProfile>>(
              valueListenable: widget.controller.savedDevices,
              builder: (context, savedDevices, _) {
                return ValueListenableBuilder<ContactsViewState>(
                  valueListenable: widget.controller.contactsState,
                  builder: (context, contacts, _) {
                    return ValueListenableBuilder<String>(
                      valueListenable: widget.controller.activeRemotePeerId,
                      builder: (context, activePeerId, _) {
                        final devices = _collectDevices(
                          savedDevices,
                          contacts.peers,
                          activeDev,
                          activePeerId,
                        );
                        final grouped = <String, List<_DisplayDeviceItem>>{};
                        for (final dev in devices) {
                          (grouped[dev.osKey] ??= <_DisplayDeviceItem>[]).add(dev);
                        }
                        final showTypeHeaders = grouped.length >= 2;
                        const osOrder = <String>['windows', 'macos', 'linux', 'android', 'ios', 'other'];

                        return RefreshIndicator(
                          color: p.gold,
                          backgroundColor: p.surface,
                          onRefresh: () async {
                            await widget.controller.refreshStandaloneNodeStatus();
                            await widget.controller.refreshContacts();
                          },
                          child: ListView(
                            physics: const AlwaysScrollableScrollPhysics(),
                            padding: const EdgeInsets.fromLTRB(12, 12, 12, 24),
                            children: [
                              if (_isAndroid)
                                _buildStandaloneNodeCard(copy, p)
                              else
                                _buildDesktopHeroCard(copy, p, activeDev),
                              const SizedBox(height: 16),
                              Row(
                                children: [
                                  Expanded(
                                    child: LmcpKickerLabel(
                                      '${copy.text('rooms.connectDevicesTag', 'Devices')} · ${devices.length}',
                                      mono: false,
                                    ),
                                  ),
                                  InkWell(
                                    onTap: () => widget.controller.refreshContacts(),
                                    borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
                                    child: Container(
                                      width: 30,
                                      height: 30,
                                      alignment: Alignment.center,
                                      decoration: BoxDecoration(
                                        color: p.surface,
                                        border: Border.all(color: p.border),
                                        borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
                                      ),
                                      child: Icon(LucideIcons.activity, size: 14, color: p.muted),
                                    ),
                                  ),
                                  const SizedBox(width: 6),
                                  InkWell(
                                    onTap: () {
                                      if (_isAndroid) {
                                        _setAddExpanded(!_addExpanded);
                                      } else {
                                        widget.onAddComputer();
                                      }
                                    },
                                    borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
                                    child: Container(
                                      width: 30,
                                      height: 30,
                                      alignment: Alignment.center,
                                      decoration: BoxDecoration(
                                        color: _addExpanded ? p.goldSoft : p.surface,
                                        border: Border.all(color: _addExpanded ? p.gold : p.gold.withValues(alpha: 0.6)),
                                        borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
                                      ),
                                      child: Icon(
                                        _addExpanded ? LucideIcons.x : LucideIcons.plus,
                                        size: 15,
                                        color: p.gold,
                                      ),
                                    ),
                                  ),
                                ],
                              ),
                              const SizedBox(height: 8),
                              LmcpCard(
                                child: devices.isEmpty
                                    ? Padding(
                                        padding: const EdgeInsets.all(16),
                                        child: Text(
                                          copy.text('rooms.connectLanEmpty', 'Open LocalMCP on a PC on the same Wi-Fi'),
                                          style: TextStyle(fontSize: 13.5, color: p.muted),
                                        ),
                                      )
                                    : Column(
                                        crossAxisAlignment: CrossAxisAlignment.stretch,
                                        children: [
                                          if (!showTypeHeaders)
                                            for (var i = 0; i < devices.length; i++) ...[
                                              if (i > 0) Divider(color: p.border, height: 1),
                                              _buildDeviceRow(devices[i], copy, p, showTypeInSub: true),
                                            ]
                                          else
                                            for (final osKey in osOrder)
                                              if (grouped.containsKey(osKey)) ...[
                                                Container(
                                                  padding: const EdgeInsets.fromLTRB(12, 7, 12, 7),
                                                  decoration: BoxDecoration(
                                                    color: p.elevated.withValues(alpha: 0.55),
                                                    border: Border(
                                                      bottom: BorderSide(color: p.border, width: 1),
                                                    ),
                                                  ),
                                                  child: Row(
                                                    children: [
                                                      DeviceAvatarIcon(
                                                        osKey: osKey,
                                                        framed: false,
                                                        iconSize: 13,
                                                      ),
                                                      const SizedBox(width: 6),
                                                      Text(
                                                        deviceOsLabel(osKey),
                                                        style: TextStyle(
                                                          fontSize: 13,
                                                          fontWeight: FontWeight.w600,
                                                          color: p.muted,
                                                        ),
                                                      ),
                                                      const Spacer(),
                                                      Text(
                                                        '${grouped[osKey]!.length}',
                                                        style: LmcpTheme.monoStyle(fontSize: 13, color: p.muted),
                                                      ),
                                                    ],
                                                  ),
                                                ),
                                                for (var i = 0; i < grouped[osKey]!.length; i++) ...[
                                                  if (i > 0) Divider(color: p.border, height: 1),
                                                  _buildDeviceRow(grouped[osKey]![i], copy, p, showTypeInSub: false),
                                                ],
                                              ],
                                        ],
                                      ),
                              ),
                              if (_isAndroid && _addExpanded) ...[
                                const SizedBox(height: 14),
                                _buildAddComputerPanel(copy, p),
                              ],
                            ],
                          ),
                        );
                      },
                    );
                  },
                );
              },
            );
          },
        );
      },
    );
  }

  Widget _buildDesktopHeroCard(AppCopy copy, LmcpPalette p, DeviceProfile? dev) {
    final origin = dev?.origin ?? '';
    final hostText = origin.replaceFirst(RegExp(r'^https?://'), '');
    final name = widget.controller.sessionsState.value.serverName.isNotEmpty
        ? widget.controller.sessionsState.value.serverName
        : (dev?.alias ?? copy.tabConnect);

    return LmcpCard(
      borderColor: p.borderStrong,
      padding: const EdgeInsets.all(12),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              const StatusDot(status: 'ok', size: 7.5),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  name,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: p.fg),
                ),
              ),
            ],
          ),
          if (hostText.isNotEmpty) ...[
            const SizedBox(height: 4),
            Padding(
              padding: const EdgeInsets.only(left: 15.5),
              child: Text(
                hostText,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: LmcpTheme.monoStyle(fontSize: 13, color: p.muted),
              ),
            ),
          ],
          const SizedBox(height: 12),
          Row(
            children: [
              Expanded(
                child: ElevatedButton.icon(
                  onPressed: origin.isEmpty ? null : () => _copy(origin),
                  icon: Icon(LucideIcons.copy, size: 14, color: p.goldFg),
                  label: Text(copy.text('rooms.nodeCopyMcpUrlBtn', copy.connectCopyUrl)),
                ),
              ),
              const SizedBox(width: 8),
              OutlinedButton.icon(
                onPressed: widget.onAddComputer,
                icon: Icon(LucideIcons.plus, size: 14, color: p.fg),
                label: Text(copy.text('rooms.nodeAddShortBtn', 'Add')),
              ),
            ],
          ),
        ],
      ),
    );
  }

  Widget _buildStandaloneNodeCard(AppCopy copy, LmcpPalette p) {
    return ValueListenableBuilder<PhoneNodeStatus>(
      valueListenable: widget.controller.standaloneNode,
      builder: (context, node, _) {
        final isOnline = node.running && node.enabled && !node.paused;
        final needsAttention = node.enabled &&
            (node.paused || !node.accessibility || !node.batteryIgnored || !node.storageGranted);
        final rawErr = node.lastError.trim();
        final dot = rawErr.isNotEmpty
            ? 'err'
            : (node.enabled && node.paused)
                ? 'gold'
                : (isOnline ? 'ok' : (node.enabled ? 'gold' : 'muted'));
        final stateText = rawErr.isNotEmpty
            ? copy.text('rooms.nodeStateError', 'Error')
            : !node.enabled
                ? copy.text('rooms.nodeStateOff', 'Off')
                : node.paused
                    ? copy.text('rooms.nodeStatePaused', 'Paused')
                    : isOnline
                        ? copy.text('rooms.nodeStateOnline', 'Online')
                        : copy.text('rooms.nodeStateStarting', 'Starting');
        final permSummary = node.enabled && node.paused
            ? copy.text('rooms.nodeStatePaused', 'Paused')
            : (node.permission == 'readwrite'
                ? copy.text('rooms.nodePermReadwrite', 'Full control')
                : copy.text('rooms.nodePermReadonly', 'Read-only'));

        final normalizedMode = switch (node.tunnelMode) {
          'cloudflare' => 'cloudflare_quick',
          'tailscale' => 'tailscale_funnel',
          '' => 'none',
          _ => node.tunnelMode,
        };
        final displayUrl = node.mcpUrl.isNotEmpty ? node.mcpUrl : node.lanUrl;
        final hasSafeAuth = node.authUrl.startsWith('https://');

        if (_cfHostCtrl.text.isEmpty && node.cfHostname.isNotEmpty) {
          _cfHostCtrl.text = node.cfHostname;
        }

        return LmcpCard(
          borderColor: node.enabled ? p.gold.withValues(alpha: 0.45) : p.border,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(12, 12, 12, 10),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Row(
                      children: [
                        StatusDot(status: dot, size: 7.5),
                        const SizedBox(width: 8),
                        Text(
                          copy.text('rooms.nodeCardTitle', 'This Phone'),
                          style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: p.fg),
                        ),
                        const SizedBox(width: 8),
                        Expanded(
                          child: Text(
                            stateText,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(
                              fontSize: 13,
                              fontWeight: (node.enabled && node.paused) ? FontWeight.w600 : FontWeight.w400,
                              color: rawErr.isNotEmpty
                                  ? p.err
                                  : (node.enabled && node.paused ? p.warn : p.muted),
                            ),
                          ),
                        ),
                        LmcpSwitch(
                          value: node.enabled,
                          semanticLabel: copy.text('rooms.nodeCardTitle', 'This Phone'),
                          onChanged: (v) => widget.controller.setStandaloneNodeEnabled(v),
                        ),
                      ],
                    ),
                    const SizedBox(height: 10),
                    Divider(color: p.border, height: 1),
                    const SizedBox(height: 10),
                    if (node.enabled && node.paused) ...[
                      Container(
                        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                        margin: const EdgeInsets.only(bottom: 10),
                        decoration: BoxDecoration(
                          color: p.warn.withValues(alpha: 0.12),
                          border: Border.all(color: p.warn.withValues(alpha: 0.5)),
                          borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
                        ),
                        child: Row(
                          children: [
                            Expanded(
                              child: Text(
                                copy.text(
                                  'rooms.nodePausedBanner',
                                  'Screen control is paused. Remote actions are blocked.',
                                ),
                                style: TextStyle(fontSize: 13, color: p.warn),
                              ),
                            ),
                            const SizedBox(width: 8),
                            ElevatedButton(
                              style: ElevatedButton.styleFrom(
                                minimumSize: const Size(0, 30),
                                padding: const EdgeInsets.symmetric(horizontal: 10),
                              ),
                              onPressed: () => widget.controller.setStandaloneNodePaused(false),
                              child: Text(copy.text('rooms.nodeResumeBtn', 'Resume')),
                            ),
                          ],
                        ),
                      ),
                    ],
                    Row(
                      children: [
                        Text(
                          copy.text('rooms.nodeTunnelLabel', 'Tunnel'),
                          style: TextStyle(fontSize: 13.5, color: p.muted),
                        ),
                        const Spacer(),
                        ConstrainedBox(
                          constraints: const BoxConstraints(maxWidth: 220),
                          child: Container(
                            height: 34,
                            padding: const EdgeInsets.symmetric(horizontal: 10),
                            decoration: BoxDecoration(
                              color: p.bg,
                              border: Border.all(color: p.borderStrong),
                              borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
                            ),
                            child: DropdownButtonHideUnderline(
                              child: DropdownButton<String>(
                                value: _knownTunnelModes.contains(normalizedMode) ? normalizedMode : 'none',
                                isExpanded: true,
                                isDense: true,
                                dropdownColor: p.surface,
                                icon: Icon(LucideIcons.chevronDown, size: 14, color: p.muted),
                                style: TextStyle(fontSize: 13.5, color: p.fg),
                                items: [
                                  _tunnelHeader(copy.text('rooms.nodeTunnelGroupTemp', 'Temporary'), p),
                                  DropdownMenuItem(value: 'auto', child: Text(copy.text('rooms.nodeTunnelAuto', 'Auto'))),
                                  DropdownMenuItem(
                                    value: 'cloudflare_quick',
                                    child: Text(copy.text('rooms.nodeTunnelCf', 'Cloudflare Quick')),
                                  ),
                                  const DropdownMenuItem(value: 'tunnl_gg', child: Text('Tunnl.gg (SSH)')),
                                  const DropdownMenuItem(value: 'localhost_run', child: Text('localhost.run (SSH)')),
                                  _tunnelHeader(copy.text('rooms.nodeTunnelGroupFixed', 'Fixed Domain'), p),
                                  DropdownMenuItem(
                                    value: 'cloudflare_auth',
                                    child: Text(copy.text('rooms.nodeTunnelCfAuth', 'Cloudflare Domain')),
                                  ),
                                  DropdownMenuItem(
                                    value: 'tailscale_funnel',
                                    child: Text(copy.text('rooms.nodeTunnelFunnel', 'Tailscale Funnel')),
                                  ),
                                  DropdownMenuItem(
                                    value: 'frp_custom',
                                    child: Text(copy.text('rooms.nodeTunnelFrp', 'Custom FRP')),
                                  ),
                                  _tunnelHeader(copy.text('rooms.nodeTunnelGroupLocal', 'Local'), p),
                                  DropdownMenuItem(
                                    value: 'none',
                                    child: Text(copy.text('rooms.nodeTunnelLocal', 'LAN Only')),
                                  ),
                                ],
                                onChanged: (v) {
                                  if (v != null && !v.startsWith('__grp_')) {
                                    widget.controller.setStandaloneNodeTunnelMode(v);
                                  }
                                },
                              ),
                            ),
                          ),
                        ),
                      ],
                    ),
                    if (hasSafeAuth) ...[
                      const SizedBox(height: 10),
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
                                copy.text('rooms.nodeLoginBtn', 'Authorization required'),
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: LmcpTheme.monoStyle(fontSize: 13, color: p.gold),
                              ),
                            ),
                            ElevatedButton(
                              style: ElevatedButton.styleFrom(
                                minimumSize: const Size(0, 28),
                                padding: const EdgeInsets.symmetric(horizontal: 10),
                              ),
                              onPressed: () => _copy(node.authUrl),
                              child: Text(copy.text('rooms.nodeLoginBtn', 'Copy Link')),
                            ),
                          ],
                        ),
                      ),
                    ] else if (node.enabled && displayUrl.isNotEmpty) ...[
                      const SizedBox(height: 10),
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
                                displayUrl.replaceFirst(RegExp(r'^https?://'), ''),
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: LmcpTheme.monoStyle(fontSize: 13, color: p.fg),
                              ),
                            ),
                            const SizedBox(width: 8),
                            InkWell(
                              onTap: () async {
                                final sec = await widget.controller.getStandaloneNodeSecret();
                                if (sec.isNotEmpty) _copy(sec);
                              },
                              child: Icon(LucideIcons.keyRound, size: 15, color: p.muted),
                            ),
                            const SizedBox(width: 10),
                            InkWell(
                              onTap: () => widget.controller.rotateStandaloneNodeSecret(),
                              child: Icon(LucideIcons.rotateCw, size: 15, color: p.muted),
                            ),
                          ],
                        ),
                      ),
                      const SizedBox(height: 8),
                      ElevatedButton.icon(
                        onPressed: () => _copy(displayUrl),
                        style: ElevatedButton.styleFrom(
                          minimumSize: const Size.fromHeight(36),
                        ),
                        icon: Icon(LucideIcons.copy, size: 14, color: p.goldFg),
                        label: Text(copy.text('rooms.nodeCopyMcpUrlBtn', 'Copy Connection URL')),
                      ),
                    ],
                    if (normalizedMode == 'cloudflare_auth') ...[
                      const SizedBox(height: 10),
                      _buildCfConfigForm(copy, p, node),
                    ],
                    if (rawErr.isNotEmpty) ...[
                      const SizedBox(height: 10),
                      Container(
                        padding: const EdgeInsets.all(8),
                        decoration: BoxDecoration(
                          color: p.err.withValues(alpha: 0.12),
                          border: Border.all(color: p.err),
                          borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
                        ),
                        child: Text(rawErr, style: TextStyle(fontSize: 13, color: p.err)),
                      ),
                    ],
                  ],
                ),
              ),
              Divider(color: p.border, height: 1),
              InkWell(
                onTap: _openNodeSettings,
                child: Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 11),
                  child: Row(
                    children: [
                      Expanded(
                        child: Text(
                          copy.text('rooms.nodePermStatusRow', 'Permissions & Status'),
                          style: TextStyle(fontSize: 14, fontWeight: FontWeight.w500, color: p.fg),
                        ),
                      ),
                      if (needsAttention) ...[
                        const StatusDot(status: 'gold', size: 7),
                        const SizedBox(width: 6),
                      ],
                      Text(
                        permSummary,
                        style: TextStyle(fontSize: 13, color: p.muted),
                      ),
                      const SizedBox(width: 4),
                      Icon(LucideIcons.chevronRight, size: 14, color: p.muted),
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

  static const Set<String> _knownTunnelModes = <String>{
    'auto',
    'cloudflare_quick',
    'tunnl_gg',
    'localhost_run',
    'cloudflare_auth',
    'tailscale_funnel',
    'frp_custom',
    'none',
  };

  DropdownMenuItem<String> _tunnelHeader(String title, LmcpPalette p) {
    return DropdownMenuItem<String>(
      value: '__grp_$title',
      enabled: false,
      child: Text(
        title.toUpperCase(),
        style: LmcpTheme.monoStyle(fontSize: 13, fontWeight: FontWeight.w700, color: p.muted),
      ),
    );
  }

  Widget _buildCfConfigForm(AppCopy copy, LmcpPalette p, PhoneNodeStatus node) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Row(
          children: [
            Expanded(
              child: TextField(
                controller: _cfHostCtrl,
                style: TextStyle(fontSize: 13.5, color: p.fg),
                decoration: InputDecoration(
                  hintText: copy.text('rooms.nodeCfHostnamePlaceholder', 'Domain (e.g. phone.example.com)'),
                ),
              ),
            ),
            const SizedBox(width: 8),
            OutlinedButton(
              onPressed: () => widget.controller.setStandaloneNodeCfConfig(
                _cfHostCtrl.text.trim(),
                _cfTokenCtrl.text.trim(),
              ),
              child: Text(copy.text('rooms.nodeCfSaveBtn', 'Save')),
            ),
          ],
        ),
        const SizedBox(height: 6),
        Row(
          children: [
            Expanded(
              child: InkWell(
                onTap: () => setState(() => _cfTokenOpen = !_cfTokenOpen),
                child: Text(
                  copy.text('rooms.nodeCfTokenToggle', 'Use Tunnel Token (optional)') +
                      (node.cfTokenSet ? ' · ${copy.text('rooms.nodeCfTokenSavedTag', 'Saved')}' : ''),
                  style: TextStyle(fontSize: 13, color: p.gold),
                ),
              ),
            ),
            if (node.cfAuthorized || node.cfTokenSet)
              TextButton(
                onPressed: () => widget.controller.resetStandaloneNodeCfAuth(),
                child: Text(
                  copy.text('rooms.nodeCfResetBtn', 'Clear'),
                  style: TextStyle(fontSize: 13, color: p.err),
                ),
              ),
          ],
        ),
        if (_cfTokenOpen) ...[
          const SizedBox(height: 6),
          Row(
            children: [
              Expanded(
                child: TextField(
                  controller: _cfTokenCtrl,
                  obscureText: true,
                  style: TextStyle(fontSize: 13.5, color: p.fg),
                  decoration: InputDecoration(
                    hintText: copy.text('rooms.nodeCfTokenPlaceholder', 'Paste Cloudflare Tunnel Token'),
                  ),
                ),
              ),
              const SizedBox(width: 8),
              OutlinedButton(
                onPressed: () => widget.controller.setStandaloneNodeCfConfig(
                  _cfHostCtrl.text.trim(),
                  _cfTokenCtrl.text.trim(),
                ),
                child: Text(copy.text('rooms.nodeCfSaveBtn', 'Save')),
              ),
            ],
          ),
        ],
      ],
    );
  }

  Widget _buildDeviceRow(
    _DisplayDeviceItem dev,
    AppCopy copy,
    LmcpPalette p, {
    required bool showTypeInSub,
  }) {
    final hostText = dev.origin.replaceFirst(RegExp(r'^https?://'), '');
    final isLanOnly = dev.origin.contains('192.168.') ||
        dev.origin.contains('10.') ||
        dev.origin.contains('127.0.0.1');
    final statusText = dev.online
        ? (dev.latencyMs > 0
            ? '${dev.latencyMs}ms'
            : copy.text('rooms.contactsOnlineTag', 'Online'))
        : (isLanOnly
            ? copy.text('rooms.connectLanUnreachable', 'LAN unreachable')
            : copy.text('rooms.contactsOfflineTag', 'Offline'));
    final subParts = <String>[
      statusText,
      if (showTypeInSub) deviceOsLabel(dev.osKey),
      if (hostText.isNotEmpty) hostText,
    ];

    return InkWell(
      onTap: () {
        Navigator.of(context).push(
          CupertinoPageRoute<void>(
            builder: (_) => DeviceDetailScreen(
              controller: widget.controller,
              deviceId: dev.id,
              alias: dev.alias,
              origin: dev.origin,
              savedProfile: dev.savedProfile,
              peerInfo: dev.peerInfo,
              isActive: dev.active,
            ),
          ),
        );
      },
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
        decoration: BoxDecoration(
          color: dev.active ? p.gold.withValues(alpha: 0.08) : Colors.transparent,
          border: dev.active ? Border(left: BorderSide(color: p.gold, width: 3)) : null,
        ),
        child: Row(
          children: [
            DeviceAvatarIcon(osKey: dev.osKey, active: dev.active, size: 34, iconSize: 16),
            const SizedBox(width: 10),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    dev.alias,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(fontSize: 14.5, fontWeight: FontWeight.w600, color: p.fg),
                  ),
                  const SizedBox(height: 2),
                  Text(
                    subParts.join(' · '),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(fontSize: 13, color: p.muted),
                  ),
                ],
              ),
            ),
            const SizedBox(width: 8),
            if (dev.active)
              Text(
                copy.text('rooms.connectActiveBadge', 'Active'),
                style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: p.gold),
              )
            else
              StatusDot(status: dev.online ? 'ok' : 'muted', size: 7.5),
            const SizedBox(width: 6),
            Icon(LucideIcons.chevronRight, size: 14, color: p.muted),
          ],
        ),
      ),
    );
  }

  Widget _buildAddComputerPanel(AppCopy copy, LmcpPalette p) {
    return LmcpCard(
      borderColor: p.borderStrong,
      padding: const EdgeInsets.all(12),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          ElevatedButton.icon(
            onPressed: () async {
              final err = await widget.controller.scanQrAndConnect();
              if (err != null && mounted) {
                ScaffoldMessenger.of(context)
                  ..hideCurrentSnackBar()
                  ..showSnackBar(SnackBar(content: Text(err)));
              }
            },
            style: ElevatedButton.styleFrom(minimumSize: const Size.fromHeight(38)),
            icon: Icon(LucideIcons.scanQrCode, size: 15, color: p.goldFg),
            label: Text(copy.text('rooms.connectScanBtn', 'Scan QR')),
          ),
          const SizedBox(height: 12),
          Row(
            children: [
              Expanded(
                child: LmcpKickerLabel(copy.text('rooms.connectNearbyTag', 'Nearby Computers'), mono: false),
              ),
              const StatusDot(status: 'ok', size: 7),
              const SizedBox(width: 6),
              Text(
                copy.text('rooms.connectLanScanning', 'Scanning'),
                style: TextStyle(fontSize: 13, color: p.muted),
              ),
            ],
          ),
          const SizedBox(height: 8),
          ValueListenableBuilder<List<NearbyLanPeer>>(
            valueListenable: widget.controller.nearbyLanPeers,
            builder: (context, peers, _) {
              if (peers.isEmpty) {
                return LmcpDashedCard(
                  padding: const EdgeInsets.all(12),
                  child: Text(
                    copy.text('rooms.connectLanEmpty', 'Open LocalMCP on a PC on the same Wi-Fi'),
                    textAlign: TextAlign.center,
                    style: TextStyle(fontSize: 13, color: p.muted),
                  ),
                );
              }
              return LmcpCard(
                child: Column(
                  children: [
                    for (var i = 0; i < peers.length; i++) ...[
                      if (i > 0) Divider(color: p.border, height: 1),
                      ListTile(
                        dense: true,
                        leading: DeviceAvatarIcon(
                          osKey: resolveDeviceOsKey(
                            deviceId: peers[i].deviceId,
                            alias: peers[i].displayName,
                            platform: peers[i].platform,
                          ),
                          size: 32,
                          iconSize: 15,
                        ),
                        title: Text(peers[i].displayName, style: TextStyle(fontSize: 14, color: p.fg)),
                        subtitle: Text(
                          peers[i].preferredEndpoint.replaceFirst(RegExp(r'^https?://'), ''),
                          style: LmcpTheme.monoStyle(fontSize: 13, color: p.muted),
                        ),
                        trailing: Icon(LucideIcons.chevronRight, size: 14, color: p.muted),
                        onTap: () => widget.controller.connectToServer(rawInput: peers[i].preferredEndpoint),
                      ),
                    ],
                  ],
                ),
              );
            },
          ),
          const SizedBox(height: 12),
          InkWell(
            onTap: () => setState(() => _manualOpen = !_manualOpen),
            child: Padding(
              padding: const EdgeInsets.symmetric(vertical: 4),
              child: Row(
                children: [
                  Icon(
                    _manualOpen ? LucideIcons.chevronDown : LucideIcons.chevronRight,
                    size: 14,
                    color: p.muted,
                  ),
                  const SizedBox(width: 6),
                  Text(
                    copy.text('rooms.connectManualSummary', 'Manual Pair / Paste Link'),
                    style: TextStyle(fontSize: 13.5, fontWeight: FontWeight.w600, color: p.fg),
                  ),
                ],
              ),
            ),
          ),
          if (_manualOpen || _manualError.isNotEmpty) ...[
            const SizedBox(height: 8),
            if (_manualError.isNotEmpty) ...[
              Container(
                padding: const EdgeInsets.all(8),
                margin: const EdgeInsets.only(bottom: 8),
                decoration: BoxDecoration(
                  color: p.err.withValues(alpha: 0.12),
                  border: Border.all(color: p.err),
                  borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
                ),
                child: Text(_manualError, style: TextStyle(fontSize: 13, color: p.err)),
              ),
            ],
            TextField(
              controller: _endpointCtrl,
              enabled: !_manualBusy,
              style: TextStyle(fontSize: 13.5, color: p.fg),
              decoration: InputDecoration(
                hintText: copy.text('rooms.connectEndpointPlaceholder', 'Paste pairing link, URL, or LAN address'),
              ),
            ),
            const SizedBox(height: 8),
            Row(
              children: [
                Expanded(
                  child: TextField(
                    controller: _manualKeyCtrl,
                    enabled: !_manualBusy,
                    obscureText: _obscureManualKey,
                    style: TextStyle(fontSize: 13.5, color: p.fg),
                    decoration: InputDecoration(
                      hintText: copy.text('rooms.connectKeyPlaceholder', 'Access key (optional)'),
                      suffixIcon: IconButton(
                        onPressed: () => setState(() => _obscureManualKey = !_obscureManualKey),
                        icon: Icon(
                          _obscureManualKey ? LucideIcons.eye : LucideIcons.eyeOff,
                          size: 15,
                          color: p.muted,
                        ),
                      ),
                    ),
                  ),
                ),
                const SizedBox(width: 8),
                ElevatedButton(
                  onPressed: _manualBusy ? null : _submitManualPair,
                  child: Text(
                    _manualBusy
                        ? copy.text('rooms.connectConnectingBtn', 'Connecting...')
                        : copy.text('rooms.connectSubmitBtn', 'Connect'),
                  ),
                ),
              ],
            ),
          ],
        ],
      ),
    );
  }
}

class _DisplayDeviceItem {
  const _DisplayDeviceItem({
    required this.id,
    required this.alias,
    required this.origin,
    required this.osKey,
    required this.online,
    required this.active,
    required this.latencyMs,
    this.savedProfile,
    this.peerInfo,
  });

  final String id;
  final String alias;
  final String origin;
  final String osKey;
  final bool online;
  final bool active;
  final int latencyMs;
  final DeviceProfile? savedProfile;
  final PeerDeviceInfo? peerInfo;
}
