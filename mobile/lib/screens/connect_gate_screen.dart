import 'package:material_ui/material_ui.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

import '../state/app_controller.dart';
import '../theme/lmcp_theme.dart';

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
  void dispose() {
    _urlCtrl.dispose();
    _keyCtrl.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    final raw = _urlCtrl.text.trim();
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
              child: Container(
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
                    Text(
                      c.text('rooms.connectManualSummary', 'Connect to Computer'),
                      style: TextStyle(
                        fontSize: 15,
                        fontWeight: FontWeight.w600,
                        color: p.fg,
                      ),
                    ),
                    const SizedBox(height: 12),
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
                      onPressed: _busy ? null : _submit,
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
            ),
          ),
        ),
      ),
    );
  }
}
