import 'dart:async';
import 'dart:convert';

import 'package:web_socket_channel/web_socket_channel.dart';

enum LiveLinkState { disconnected, connecting, open, reconnecting }

class LiveTransport {
  LiveTransport({
    required this.onMessage,
    required this.onStateChanged,
    required this.onRttSample,
    this.ticketProvider,
  });

  final void Function(Map<String, dynamic> msg) onMessage;
  final void Function(LiveLinkState state) onStateChanged;
  final void Function(int rttMs) onRttSample;
  final Future<String> Function()? ticketProvider;

  WebSocketChannel? _channel;
  StreamSubscription<dynamic>? _sub;
  Timer? _reconnectTimer;
  Timer? _pingTimer;

  String _baseUrl = '';
  String _token = '';
  String _targetDeviceId = '';
  String _subscribedSessionId = '';
  bool _disposed = false;
  bool _shouldRun = false;
  int _reconnectAttempts = 0;
  int _lastPingSentMs = 0;
  int _connectEpoch = 0;

  void start({
    required String baseUrl,
    required String token,
    String targetDeviceId = '',
    String sessionId = '',
  }) {
    _baseUrl = baseUrl.trim().replaceAll(RegExp(r'/+$'), '');
    _token = token.trim();
    _targetDeviceId = targetDeviceId.trim();
    _subscribedSessionId = sessionId.trim();
    _shouldRun = _baseUrl.isNotEmpty;
    _reconnectAttempts = 0;
    _connect();
  }

  void stop() {
    _shouldRun = false;
    _connectEpoch += 1;
    _reconnectTimer?.cancel();
    _pingTimer?.cancel();
    _closeSocket();
    onStateChanged(LiveLinkState.disconnected);
  }

  void updateSubscription({String sessionId = ''}) {
    _subscribedSessionId = sessionId.trim();
    _sendJson(<String, dynamic>{
      'type': 'subscribe',
      'sessionId': _subscribedSessionId,
    });
  }

  Future<void> _connect() async {
    if (_disposed || !_shouldRun || _baseUrl.isEmpty) return;
    final epoch = ++_connectEpoch;
    _reconnectTimer?.cancel();
    _pingTimer?.cancel();
    _closeSocket();

    onStateChanged(_reconnectAttempts == 0 ? LiveLinkState.connecting : LiveLinkState.reconnecting);

    try {
      final httpUri = Uri.parse(_baseUrl);
      final wsScheme = httpUri.scheme == 'https' ? 'wss' : 'ws';
      final query = <String, String>{
        if (_subscribedSessionId.isNotEmpty) 'sessionId': _subscribedSessionId,
        if (_targetDeviceId.isNotEmpty) 'device': _targetDeviceId,
      };
      if (_token.isEmpty && ticketProvider != null) {
        final ticket = await ticketProvider!();
        if (epoch != _connectEpoch || _disposed || !_shouldRun) return;
        if (ticket.isNotEmpty) query['ticket'] = ticket;
      }

      final wsUri = httpUri.replace(
        scheme: wsScheme,
        path: '/api/ui/ws',
        queryParameters: query.isEmpty ? null : query,
      );

      final protocols = _token.isNotEmpty
          ? <String>['lmcp-ui-v1', 'lmcp-bearer.$_token']
          : null;
      final ch = WebSocketChannel.connect(wsUri, protocols: protocols);
      _channel = ch;

      await ch.ready.timeout(const Duration(seconds: 8));
      if (epoch != _connectEpoch || _disposed || !_shouldRun) {
        await ch.sink.close();
        return;
      }

      _reconnectAttempts = 0;
      onStateChanged(LiveLinkState.open);
      _startPingLoop();

      _sub = ch.stream.listen(
        (raw) {
          if (epoch != _connectEpoch) return;
          if (raw is! String) return;
          try {
            final decoded = jsonDecode(raw);
            if (decoded is Map<String, dynamic>) {
              if (decoded['type'] == 'pong' && _lastPingSentMs > 0) {
                final rtt = (DateTime.now().millisecondsSinceEpoch - _lastPingSentMs).clamp(1, 30000);
                onRttSample(rtt);
                return;
              }
              onMessage(decoded);
            }
          } catch (_) {}
        },
        onError: (_) => _scheduleReconnect(epoch),
        onDone: () => _scheduleReconnect(epoch),
        cancelOnError: true,
      );
    } catch (_) {
      _scheduleReconnect(epoch);
    }
  }

  void _startPingLoop() {
    _pingTimer?.cancel();
    _sendPing();
    _pingTimer = Timer.periodic(const Duration(seconds: 20), (_) => _sendPing());
  }

  void _sendPing() {
    _lastPingSentMs = DateTime.now().millisecondsSinceEpoch;
    _sendJson(<String, dynamic>{'type': 'ping', 'ts': _lastPingSentMs});
  }

  void _sendJson(Map<String, dynamic> payload) {
    final ch = _channel;
    if (ch == null) return;
    try {
      ch.sink.add(jsonEncode(payload));
    } catch (_) {}
  }

  void _scheduleReconnect(int epoch) {
    if (_disposed || !_shouldRun || epoch != _connectEpoch) return;
    _pingTimer?.cancel();
    _closeSocket();
    onStateChanged(LiveLinkState.reconnecting);
    _reconnectAttempts += 1;
    final delaySec = (_reconnectAttempts <= 1)
        ? 1
        : (_reconnectAttempts == 2)
            ? 2
            : (_reconnectAttempts == 3)
                ? 4
                : 8;
    _reconnectTimer?.cancel();
    _reconnectTimer = Timer(Duration(seconds: delaySec), _connect);
  }

  void _closeSocket() {
    final s = _sub;
    _sub = null;
    s?.cancel();
    final c = _channel;
    _channel = null;
    try {
      c?.sink.close();
    } catch (_) {}
  }

  void dispose() {
    _disposed = true;
    stop();
  }
}
