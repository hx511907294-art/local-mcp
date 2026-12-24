import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:material_ui/material_ui.dart';

import '../services/native_host.dart';
import '../state/app_controller.dart';
import '../theme/lmcp_theme.dart';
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
    final raw = (overrideUrl ?? _urlCtrl.text).trim();
    if (raw.isEmpty) {
      setState(() => _error = 'Please enter a LocalMCP URL or LAN address');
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
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(20),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 420),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                mainAxisSize: MainAxisSize.min,
                children: [
                  Container(
                    padding: const EdgeInsets.all(18),
                    decoration: BoxDecoration(
                      color: p.surface,
                      border: Border.all(color: p.borderStrong, width: 1),
                      borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
                    ),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Row(
                          children: [
                            Container(
                              width: 34,
                              height: 34,
                              decoration: BoxDecoration(
                                color: p.gold,
                                borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
                              ),
                              child: Icon(LucideIcons.terminal, size: 18, color: p.goldFg),
                            ),
                            const SizedBox(width: 10),
                            Expanded(
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Text(
                                    'LocalMCP',
                                    style: TextStyle(
                                      fontSize: 16,
                                      fontWeight: FontWeight.w700,
                                      color: p.fg,
                                    ),
                                  ),
                                  Text(
                                    '// ${p.codeName} · FLUTTER NATIVE',
                                    style: TextStyle(
                                      fontSize: 13,
                                      fontFamily: 'monospace',
                                      color: p.muted,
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
                            icon: Icon(LucideIcons.scanQrCode, size: 17, color: p.goldFg),
                            label: Text(c.text('rooms.connectScanBtn', '扫码连接')),
                          ),
                          const SizedBox(height: 12),
                        ],
                        Text(
                          c.text('rooms.connectManualSummary', 'Connect to Computer'),
                          style: TextStyle(
                            fontSize: 14.5,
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
                          child: _busy
                              ? SizedBox(
                                  width: 18,
                                  height: 18,
                                  child: CircularProgressIndicator(
                                    strokeWidth: 2,
                                    color: p.goldFg,
                                  ),
                                )
                              : Text(c.text('rooms.connectSubmitBtn', 'Connect')),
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
                                    title: Text(
                                      peer.displayName,
                                      style: TextStyle(fontSize: 14, color: p.fg),
                                    ),
                                    subtitle: Text(
                                      peer.preferredEndpoint.replaceFirst(RegExp(r'^https?://'), ''),
                                      style: TextStyle(fontSize: 13, fontFamily: 'monospace', color: p.muted),
                                    ),
                                    trailing: Icon(LucideIcons.chevronRight, size: 15, color: p.muted),
                                    onTap: _busy
                                        ? null
                                        : () {
                                            _urlCtrl.text = peer.preferredEndpoint;
                                            _submit(peer.preferredEndpoint);
                                          },
                                  ),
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
    );
  }
}
