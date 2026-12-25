import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:http/http.dart' as http;
import 'package:web_socket_channel/web_socket_channel.dart';

enum LiveLinkState { disconnected, connecting, open, reconnecting }

class LiveTransport {
  LiveTransport({
    required this.onMessage,
    required this.onStateChanged,
    required this.onRttSample,
    this.ticketProvider,
    this.httpClientFactory,
    this.sseIdleTimeout = const Duration(seconds: 45),
  });

  final void Function(Map<String, dynamic> msg) onMessage;
  final void Function(LiveLinkState state) onStateChanged;
  final void Function(int rttMs) onRttSample;
  final Future<String> Function()? ticketProvider;
  final http.Client Function()? httpClientFactory;
  final Duration sseIdleTimeout;

  final Random _rng = Random();
  WebSocketChannel? _channel;
  StreamSubscription<dynamic>? _sub;
  http.Client? _sseHttpClient;
  StreamSubscription<String>? _sseSub;
  Timer? _reconnectTimer;
  Timer? _pingTimer;
  Timer? _sseIdleTimer;

  String _baseUrl = '';
  String _token = '';
  String _targetDeviceId = '';
  String _subscribedSessionId = '';
  String _sseClientId = '';
  bool _disposed = false;
  bool _shouldRun = false;
  bool _wsReady = false;
  bool _usingSse = false;
  int _reconnectAttempts = 0;
  int _wsConsecutiveFailures = 0;
  int _sseConsecutiveFailures = 0;
  int _lastPingSentMs = 0;
  int _connectEpoch = 0;

  void start({
    required String baseUrl,
    required String token,
    String targetDeviceId = '',
    String sessionId = '',
    bool forceSse = false,
  }) {
    _baseUrl = baseUrl.trim().replaceAll(RegExp(r'/+$'), '');
    _token = token.trim();
    _targetDeviceId = targetDeviceId.trim();
    _subscribedSessionId = sessionId.trim();
    _shouldRun = _baseUrl.isNotEmpty;
    _reconnectAttempts = 0;
    _wsConsecutiveFailures = forceSse ? 1 : 0;
    _sseConsecutiveFailures = 0;
    _connect();
  }

  void updateToken(String token) {
    _token = token.trim();
  }

  void stop() {
    _shouldRun = false;
    _connectEpoch += 1;
    _reconnectTimer?.cancel();
    _pingTimer?.cancel();
    _sseIdleTimer?.cancel();
    _closeSocket();
    onStateChanged(LiveLinkState.disconnected);
  }

  void updateSubscription({String sessionId = ''}) {
    _subscribedSessionId = sessionId.trim();
    if (_usingSse && _sseClientId.isNotEmpty) {
      unawaited(_postSseSubscribe(_sseClientId, _subscribedSessionId));
      return;
    }
    if (_wsReady) {
      _sendJson(<String, dynamic>{
        'type': 'subscribe',
        'sessionId': _subscribedSessionId,
      });
    }
  }

  Future<void> _postSseSubscribe(String clientId, String sessionId) async {
    if (_baseUrl.isEmpty || clientId.isEmpty) return;
    final c = httpClientFactory?.call() ?? http.Client();
    try {
      final base = Uri.parse(_baseUrl);
      final headers = <String, String>{
        'Content-Type': 'application/json; charset=utf-8',
        'Accept': 'application/json',
        'X-LocalMCP-Client': 'android-flutter',
        if (_token.isNotEmpty) 'Authorization': 'Bearer $_token',
        if (_targetDeviceId.isNotEmpty) 'X-LocalMCP-Device': _targetDeviceId,
      };
      await c
          .post(
            base.replace(path: '/api/ui/stream/subscribe'),
            headers: headers,
            body: jsonEncode(<String, dynamic>{
              'clientId': clientId,
              'sessionId': sessionId,
            }),
          )
          .timeout(const Duration(seconds: 6));
    } catch (_) {
    } finally {
      c.close();
    }
  }

  Future<void> _connect() async {
    if (_disposed || !_shouldRun || _baseUrl.isEmpty) return;
    final epoch = ++_connectEpoch;
    _reconnectTimer?.cancel();
    _pingTimer?.cancel();
    _closeSocket();

    onStateChanged(_reconnectAttempts == 0 ? LiveLinkState.connecting : LiveLinkState.reconnecting);

    // Fall back to HTTP SSE after WS failure, retrying WS periodically once SSE stabilizes/fails.
    final preferSse = _wsConsecutiveFailures >= 1 && _sseConsecutiveFailures < 2;
    if (preferSse) {
      await _connectSse(epoch);
      return;
    }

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

      await ch.ready.timeout(const Duration(milliseconds: 5500));
      if (epoch != _connectEpoch || _disposed || !_shouldRun) {
        await ch.sink.close();
        return;
      }

      _wsReady = true;
      _usingSse = false;
      _wsConsecutiveFailures = 0;
      _sseConsecutiveFailures = 0;
      _reconnectAttempts = 0;
      onStateChanged(LiveLinkState.open);

      if (_subscribedSessionId.isNotEmpty) {
        _sendJson(<String, dynamic>{
          'type': 'subscribe',
          'sessionId': _subscribedSessionId,
        });
      }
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
        onError: (_) {
          _wsConsecutiveFailures += 1;
          _scheduleReconnect(epoch);
        },
        onDone: () {
          _wsConsecutiveFailures += 1;
          _scheduleReconnect(epoch);
        },
        cancelOnError: true,
      );
    } catch (_) {
      _wsConsecutiveFailures += 1;
      if (epoch == _connectEpoch && !_disposed && _shouldRun) {
        await _connectSse(epoch);
      }
    }
  }

  Future<void> _connectSse(int epoch) async {
    if (_disposed || !_shouldRun || epoch != _connectEpoch) return;
    _closeSocket();
    final suffix = _rng.nextInt(0xFFFFFF).toRadixString(16).padLeft(6, '0');
    final clientId = 'fl_${DateTime.now().millisecondsSinceEpoch}_$suffix';
    _sseClientId = clientId;
    _usingSse = true;

    final httpClient = httpClientFactory?.call() ?? http.Client();
    _sseHttpClient = httpClient;

    try {
      final base = Uri.parse(_baseUrl);
      final query = <String, String>{
        'clientId': clientId,
        if (_subscribedSessionId.isNotEmpty) 'sessionId': _subscribedSessionId,
        if (_targetDeviceId.isNotEmpty) 'device': _targetDeviceId,
      };
      final uri = base.replace(path: '/api/ui/stream', queryParameters: query);
      final req = http.Request('GET', uri);
      req.headers.addAll(<String, String>{
        'Accept': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'X-LocalMCP-Client': 'android-flutter',
        if (_token.isNotEmpty) 'Authorization': 'Bearer $_token',
        if (_targetDeviceId.isNotEmpty) 'X-LocalMCP-Device': _targetDeviceId,
      });

      final res = await httpClient.send(req).timeout(const Duration(seconds: 8));
      if (epoch != _connectEpoch || _disposed || !_shouldRun) {
        httpClient.close();
        return;
      }
      if (res.statusCode == 401) {
        httpClient.close();
        _sseHttpClient = null;
        onMessage(<String, dynamic>{'type': 'auth_revoked'});
        stop();
        return;
      }
      if (res.statusCode != 200) {
        _sseConsecutiveFailures += 1;
        if (_sseConsecutiveFailures >= 2) _wsConsecutiveFailures = 0;
        _scheduleReconnect(epoch);
        return;
      }

      _reconnectAttempts = 0;
      _sseConsecutiveFailures = 0;
      onStateChanged(LiveLinkState.open);
      _resetSseIdleWatchdog(epoch);

      final dataLines = <String>[];
      void flushEvent() {
        if (dataLines.isEmpty) return;
        final payload = dataLines.join('\n').trim();
        dataLines.clear();
        if (payload.isEmpty || payload == '[DONE]') return;
        try {
          final decoded = jsonDecode(payload);
          if (decoded is Map<String, dynamic>) {
            final t = (decoded['type'] ?? '').toString();
            if (t == 'connected') {
              final cid = (decoded['clientId'] ?? '').toString().trim();
              if (cid.isNotEmpty) _sseClientId = cid;
            }
            onMessage(decoded);
          }
        } catch (_) {}
      }

      _sseSub = utf8.decoder.bind(res.stream).transform(const LineSplitter()).listen(
        (line) {
          if (epoch != _connectEpoch) return;
          _resetSseIdleWatchdog(epoch);
          if (line.isEmpty) {
            flushEvent();
            return;
          }
          if (line.startsWith(':')) return;
          if (line.startsWith('data:')) {
            dataLines.add(line.substring(5).trimLeft());
          }
        },
        onError: (_) {
          _sseConsecutiveFailures += 1;
          if (_sseConsecutiveFailures >= 2) _wsConsecutiveFailures = 0;
          _scheduleReconnect(epoch);
        },
        onDone: () {
          flushEvent();
          _sseConsecutiveFailures += 1;
          if (_sseConsecutiveFailures >= 2) _wsConsecutiveFailures = 0;
          _scheduleReconnect(epoch);
        },
        cancelOnError: true,
      );
    } catch (_) {
      _sseConsecutiveFailures += 1;
      if (_sseConsecutiveFailures >= 2) _wsConsecutiveFailures = 0;
      _scheduleReconnect(epoch);
    }
  }

  void _startPingLoop() {
    _pingTimer?.cancel();
    _sendPing();
    _pingTimer = Timer.periodic(const Duration(seconds: 20), (_) => _sendPing());
  }

  void _sendPing() {
    if (!_wsReady) return;
    _lastPingSentMs = DateTime.now().millisecondsSinceEpoch;
    _sendJson(<String, dynamic>{'type': 'ping', 'ts': _lastPingSentMs});
  }

  void _sendJson(Map<String, dynamic> payload) {
    final ch = _channel;
    if (ch == null || !_wsReady) return;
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

  void _resetSseIdleWatchdog(int epoch) {
    _sseIdleTimer?.cancel();
    _sseIdleTimer = Timer(sseIdleTimeout, () {
      if (_disposed || !_shouldRun || !_usingSse || epoch != _connectEpoch) return;
      _sseConsecutiveFailures += 1;
      if (_sseConsecutiveFailures >= 2) _wsConsecutiveFailures = 0;
      _scheduleReconnect(epoch);
    });
  }

  void _closeSocket() {
    _wsReady = false;
    _usingSse = false;
    _sseClientId = '';
    _sseIdleTimer?.cancel();
    _sseIdleTimer = null;
    final s = _sub;
    _sub = null;
    s?.cancel();
    final c = _channel;
    _channel = null;
    try {
      c?.sink.close();
    } catch (_) {}
    final sseS = _sseSub;
    _sseSub = null;
    sseS?.cancel();
    final sseC = _sseHttpClient;
    _sseHttpClient = null;
    try {
      sseC?.close();
    } catch (_) {}
  }

  void dispose() {
    _disposed = true;
    stop();
  }
}
