import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:material_ui/material_ui.dart';

import '../services/native_host.dart';
import '../state/app_controller.dart';
import '../theme/lmcp_theme.dart';
import '../widgets/lmcp_widgets.dart';
import '../widgets/status_dot.dart';

class ConnectGateScreen extends StatefulWidget {
  const ConnectGateScreen({super.key, required this.controller});

  final AppController controller;

  @override
  State<ConnectGateScreen> createState() => _ConnectGateScreenState();
}

class _ConnectGateScreenState extends State<ConnectGateScreen> {
  final TextEditingController _urlCtrl = TextEditingController();
  final TextEditingController _keyCtrl = TextEditingController();
  bool _busy = false;
  bool _obscureKey = true;
  String _error = '';

  @override
  void initState() {
    super.initState();
    widget.controller.startLanDiscovery();
  }

  @override
  void dispose() {
    widget.controller.stopLanDiscovery();
    _urlCtrl.dispose();
    _keyCtrl.dispose();
    super.dispose();
  }

  Future<void> _submit([String? overrideUrl]) async {
    final c = widget.controller.copy.value;
    final raw = (overrideUrl ?? _urlCtrl.text).trim();
    if (raw.isEmpty) {
      setState(
        () => _error = c.text(
          'rooms.connectEndpointPlaceholder',
          'Please enter a LocalMCP URL or LAN address',
        ),
      );
      return;
    }
    setState(() {
      _busy = true;
      _error = '';
    });
    final err = await widget.controller.connectToServer(
      rawInput: raw,
      manualKey: _keyCtrl.text.trim(),
    );
    if (!mounted) return;
    setState(() {
      _busy = false;
      _error = err ?? '';
    });
  }

  Future<void> _scanQr() async {
    setState(() {
      _busy = true;
      _error = '';
    });
    final err = await widget.controller.scanQrAndConnect();
    if (!mounted) return;
    setState(() {
      _busy = false;
      _error = err ?? '';
    });
  }

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    final c = widget.controller.copy.value;

    return Scaffold(
      backgroundColor: p.bg,
      body: LmcpGridBackdrop(
        child: SafeArea(
          child: Center(
            child: SingleChildScrollView(
              padding: const EdgeInsets.all(20),
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 400),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    LmcpCard(
                      color: p.surface,
                      borderColor: p.borderStrong,
                      padding: const EdgeInsets.all(18),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Row(
                            children: [
                              const BrandLogo(size: 36, radius: LmcpTheme.radiusMd),
                              const SizedBox(width: 10),
                              Expanded(
                                child: Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    Text(
                                      'LocalMCP',
                                      style: LmcpTheme.displayStyle(
                                        fontSize: 17,
                                        color: p.fg,
                                        letterSpacing: 0.4,
                                        height: 1.15,
                                      ),
                                    ),
                                    const SizedBox(height: 2),
                                    Text(
                                      '// ${p.codeName}',
                                      style: LmcpTheme.monoStyle(
                                        fontSize: 13,
                                        color: p.muted,
                                        height: 1.15,
                                      ),
                                    ),
                                  ],
                                ),
                              ),
                            ],
                          ),
                          const SizedBox(height: 18),
                          if (NativeHostBridge.isSupported) ...[
                            ElevatedButton.icon(
                              onPressed: _busy ? null : _scanQr,
                              style: ElevatedButton.styleFrom(
                                minimumSize: const Size.fromHeight(38),
                              ),
                              icon: Icon(LucideIcons.scanQrCode, size: 16, color: p.goldFg),
                              label: Text(c.text('rooms.connectScanBtn', 'Scan QR')),
                            ),
                            const SizedBox(height: 14),
                          ],
                          Text(
                            c.text('rooms.connectManualSummary', 'Manual Pair / Paste Link'),
                            style: TextStyle(
                              fontSize: 14,
                              fontWeight: FontWeight.w600,
                              color: p.fg,
                            ),
                          ),
                          const SizedBox(height: 10),
                          TextField(
                            controller: _urlCtrl,
                            enabled: !_busy,
                            keyboardType: TextInputType.url,
                            textInputAction: TextInputAction.next,
                            style: TextStyle(fontSize: 14, color: p.fg),
                            decoration: InputDecoration(
                              hintText: c.text(
                                'rooms.connectEndpointPlaceholder',
                                'Paste pairing link, URL, or LAN address',
                              ),
                            ),
                          ),
                          const SizedBox(height: 10),
                          TextField(
                            controller: _keyCtrl,
                            enabled: !_busy,
                            obscureText: _obscureKey,
                            textInputAction: TextInputAction.done,
                            onSubmitted: (_) => _submit(),
                            style: TextStyle(fontSize: 14, color: p.fg),
                            decoration: InputDecoration(
                              hintText: c.text(
                                'rooms.connectKeyPlaceholder',
                                'Access key (optional if included)',
                              ),
                              suffixIcon: IconButton(
                                onPressed: () => setState(() => _obscureKey = !_obscureKey),
                                icon: Icon(
                                  _obscureKey ? LucideIcons.eye : LucideIcons.eyeOff,
                                  size: 16,
                                  color: p.muted,
                                ),
                              ),
                            ),
                          ),
                          if (_error.isNotEmpty) ...[
                            const SizedBox(height: 10),
                            Container(
                              padding: const EdgeInsets.all(10),
                              decoration: BoxDecoration(
                                color: p.err.withValues(alpha: 0.12),
                                border: Border.all(color: p.err, width: 1),
                                borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
                              ),
                              child: Text(
                                _error,
                                style: TextStyle(fontSize: 13.5, color: p.err),
                              ),
                            ),
                          ],
                          const SizedBox(height: 14),
                          ElevatedButton(
                            onPressed: _busy ? null : () => _submit(),
                            style: ElevatedButton.styleFrom(
                              minimumSize: const Size.fromHeight(38),
                            ),
                            child: _busy
                                ? SizedBox(
                                    width: 18,
                                    height: 18,
                                    child: CircularProgressIndicator(
                                      strokeWidth: 2,
                                      color: p.goldFg,
                                    ),
                                  )
                                : Text(
                                    c.text('rooms.connectSubmitBtn', 'Connect'),
                                  ),
                          ),
                        ],
                      ),
                    ),
                    if (NativeHostBridge.isSupported)
                      ValueListenableBuilder<List<NearbyLanPeer>>(
                        valueListenable: widget.controller.nearbyLanPeers,
                        builder: (context, peers, _) {
                          if (peers.isEmpty) return const SizedBox.shrink();
                          return Padding(
                            padding: const EdgeInsets.only(top: 12),
                            child: LmcpCard(
                              color: p.surface,
                              borderColor: p.borderStrong,
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.stretch,
                                children: [
                                  LmcpHatchHeader(
                                    padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                                    child: Row(
                                      children: [
                                        LmcpKickerLabel(c.text('rooms.connectNearbyTag', 'Nearby Computers')),
                                        const Spacer(),
                                        const StatusDot(status: 'ok', size: 7),
                                        const SizedBox(width: 6),
                                        Text(
                                          c.text('rooms.connectLanScanning', 'Scanning'),
                                          style: TextStyle(fontSize: 13, color: p.muted),
                                        ),
                                      ],
                                    ),
                                  ),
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
                                      title: Text(
                                        peers[i].displayName,
                                        style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: p.fg),
                                      ),
                                      subtitle: Text(
                                        peers[i].preferredEndpoint.replaceFirst(RegExp(r'^https?://'), ''),
                                        style: LmcpTheme.monoStyle(fontSize: 13, color: p.muted),
                                      ),
                                      trailing: Icon(LucideIcons.chevronRight, size: 15, color: p.muted),
                                      onTap: _busy
                                          ? null
                                          : () {
                                              _urlCtrl.text = peers[i].preferredEndpoint;
                                              _submit(peers[i].preferredEndpoint);
                                            },
                                    ),
                                  ],
                                ],
                              ),
                            ),
                          );
                        },
                      ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
