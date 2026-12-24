import 'dart:async';
import 'dart:convert';

import 'package:http/http.dart' as http;

import '../models/device_profile.dart';
import '../models/session_models.dart';

class ApiResult<T> {
  const ApiResult({
    required this.ok,
    required this.statusCode,
    this.data,
    this.error = '',
    this.notModified = false,
  });

  final bool ok;
  final int statusCode;
  final T? data;
  final String error;
  final bool notModified;
}

class LoginResponse {
  const LoginResponse({
    required this.token,
    required this.expiresAt,
    required this.serverName,
    required this.deviceId,
  });

  final String token;
  final int expiresAt;
  final String serverName;
  final String deviceId;
}

class LocalMcpApiClient {
  LocalMcpApiClient({
    http.Client? httpClient,
    this.onTokenRenewed,
  }) : _http = httpClient ?? http.Client();

  final http.Client _http;
  final void Function(String token, int expiresAt)? onTokenRenewed;

  String _baseUrl = '';
  String _token = '';
  String _targetDeviceId = '';
  String _bootstrapEtag = '';
  final Map<String, String> _detailEtags = <String, String>{};

  String get baseUrl => _baseUrl;
  String get token => _token;
  String get targetDeviceId => _targetDeviceId;

  void configure({
    required String baseUrl,
    String token = '',
    String targetDeviceId = '',
  }) {
    final cleanBase = baseUrl.trim().replaceAll(RegExp(r'/+$'), '');
    if (cleanBase != _baseUrl || targetDeviceId != _targetDeviceId) {
      _bootstrapEtag = '';
      _detailEtags.clear();
    }
    _baseUrl = cleanBase;
    _token = token.trim();
    _targetDeviceId = targetDeviceId.trim();
  }

  void updateToken(String token) {
    _token = token.trim();
  }

  Map<String, String> _headers({
    String? etag,
    bool jsonBody = false,
    String? idempotencyKey,
  }) {
    final h = <String, String>{
      'Accept': 'application/json',
      'X-LocalMCP-Client': 'android-flutter',
    };
    if (jsonBody) {
      h['Content-Type'] = 'application/json; charset=utf-8';
    }
    if (_token.isNotEmpty) {
      h['Authorization'] = 'Bearer $_token';
    }
    if (_targetDeviceId.isNotEmpty) {
      h['X-LocalMCP-Device'] = _targetDeviceId;
    }
    if (etag != null && etag.isNotEmpty) {
      h['If-None-Match'] = etag;
    }
    if (idempotencyKey != null && idempotencyKey.isNotEmpty) {
      h['X-Idempotency-Key'] = idempotencyKey;
    }
    return h;
  }

  void _captureTokenRenewal(http.Response res) {
    final renewed = res.headers['x-localmcp-renewed-token']?.trim() ?? '';
    if (renewed.isNotEmpty) {
      final exp = int.tryParse(res.headers['x-localmcp-token-expires-at'] ?? '') ?? 0;
      _token = renewed;
      onTokenRenewed?.call(renewed, exp);
    }
  }

  Uri _uri(String path, [Map<String, String>? query]) {
    final base = Uri.parse(_baseUrl);
    final mergedPath = path.startsWith('/') ? path : '/$path';
    return base.replace(
      path: mergedPath,
      queryParameters: (query != null && query.isNotEmpty) ? query : null,
    );
  }

  Future<ApiResult<Map<String, dynamic>>> sessionCheck(String origin, {String token = ''}) async {
    final norm = EndpointPolicy.normalizeOrigin(origin);
    if (norm == null) {
      return const ApiResult(ok: false, statusCode: 0, error: 'Invalid server URL');
    }
    try {
      final headers = <String, String>{
        'Accept': 'application/json',
        'X-LocalMCP-Client': 'android-flutter',
        if (token.trim().isNotEmpty) 'Authorization': 'Bearer ${token.trim()}',
      };
      final res = await _http
          .get(Uri.parse('$norm/api/ui/session-check'), headers: headers)
          .timeout(const Duration(seconds: 8));
      _captureTokenRenewal(res);
      final body = _decodeJsonMap(res.body);
      return ApiResult(
        ok: res.statusCode == 200 && body['ok'] == true,
        statusCode: res.statusCode,
        data: body,
        error: (body['error'] ?? '').toString(),
      );
    } catch (e) {
      return ApiResult(ok: false, statusCode: 0, error: e.toString());
    }
  }

  Future<ApiResult<LoginResponse>> login({
    required String origin,
    String key = '',
  }) async {
    final norm = EndpointPolicy.normalizeOrigin(origin);
    if (norm == null) {
      return const ApiResult(ok: false, statusCode: 0, error: 'Invalid server URL');
    }
    try {
      final res = await _http
          .post(
            Uri.parse('$norm/api/ui/login'),
            headers: const <String, String>{
              'Content-Type': 'application/json; charset=utf-8',
              'Accept': 'application/json',
              'X-LocalMCP-Client': 'android-flutter',
            },
            body: jsonEncode(<String, dynamic>{
              if (key.trim().isNotEmpty) 'key': key.trim(),
            }),
          )
          .timeout(const Duration(seconds: 10));
      final body = _decodeJsonMap(res.body);
      if (res.statusCode == 200 && body['ok'] == true) {
        final tok = (body['token'] ?? '').toString().trim();
        final exp = (body['expiresAt'] as num?)?.toInt() ?? 0;
        return ApiResult(
          ok: true,
          statusCode: 200,
          data: LoginResponse(
            token: tok,
            expiresAt: exp,
            serverName: (body['serverName'] ?? 'LocalMCP').toString(),
            deviceId: (body['deviceId'] ?? '').toString(),
          ),
        );
      }
      return ApiResult(
        ok: false,
        statusCode: res.statusCode,
        error: (body['error'] ?? 'Authentication failed (${res.statusCode})').toString(),
      );
    } catch (e) {
      return ApiResult(ok: false, statusCode: 0, error: e.toString());
    }
  }

  Future<ApiResult<BootstrapData>> bootstrap({
    String view = 'recent',
    int limit = 60,
    bool force = false,
  }) async {
    if (_baseUrl.isEmpty) {
      return const ApiResult(ok: false, statusCode: 0, error: 'Not configured');
    }
    try {
      final res = await _http
          .get(
            _uri('/api/ui/bootstrap', <String, String>{
              'view': view,
              'limit': '$limit',
            }),
            headers: _headers(etag: force ? null : _bootstrapEtag),
          )
          .timeout(const Duration(seconds: 12));
      _captureTokenRenewal(res);
      if (res.statusCode == 304) {
        return const ApiResult(ok: true, statusCode: 304, notModified: true);
      }
      final body = _decodeJsonMap(res.body);
      if (res.statusCode == 200 && body['ok'] == true) {
        final nextEtag = res.headers['etag']?.trim() ?? '';
        if (nextEtag.isNotEmpty) _bootstrapEtag = nextEtag;
        return ApiResult(
          ok: true,
          statusCode: 200,
          data: BootstrapData.fromJson(body),
        );
      }
      return ApiResult(
        ok: false,
        statusCode: res.statusCode,
        error: (body['error'] ?? 'HTTP ${res.statusCode}').toString(),
      );
    } catch (e) {
      return ApiResult(ok: false, statusCode: 0, error: e.toString());
    }
  }

  Future<ApiResult<SessionDetail>> fetchSessionDetail(
    String id, {
    int limit = 40,
    int before = 0,
    bool force = false,
  }) async {
    if (_baseUrl.isEmpty || id.isEmpty) {
      return const ApiResult(ok: false, statusCode: 0, error: 'Invalid session');
    }
    try {
      final query = <String, String>{
        'detail': id,
        'limit': '$limit',
        if (before > 0) 'before': '$before',
      };
      final etag = (!force && before == 0) ? _detailEtags[id] : null;
      final res = await _http
          .get(_uri('/api/ui/sessions', query), headers: _headers(etag: etag))
          .timeout(const Duration(seconds: 12));
      _captureTokenRenewal(res);
      if (res.statusCode == 304) {
        return const ApiResult(ok: true, statusCode: 304, notModified: true);
      }
      final body = _decodeJsonMap(res.body);
      if (res.statusCode == 200 && body['ok'] == true) {
        if (body['unchanged'] == true) {
          return const ApiResult(ok: true, statusCode: 304, notModified: true);
        }
        final nextEtag = res.headers['etag']?.trim() ?? '';
        if (before == 0 && nextEtag.isNotEmpty) {
          _detailEtags[id] = nextEtag;
        }
        final rawSess = body['session'];
        final map = rawSess is Map
            ? Map<String, dynamic>.from(rawSess)
            : body;
        return ApiResult(
          ok: true,
          statusCode: 200,
          data: SessionDetail.fromJson(map),
        );
      }
      return ApiResult(
        ok: false,
        statusCode: res.statusCode,
        error: (body['error'] ?? 'HTTP ${res.statusCode}').toString(),
      );
    } catch (e) {
      return ApiResult(ok: false, statusCode: 0, error: e.toString());
    }
  }

  Future<ApiResult<Map<String, dynamic>>> fetchStepDetail(String sessionId, String stepId) async {
    try {
      final res = await _http
          .get(
            _uri('/api/ui/sessions', <String, String>{
              'detail': sessionId,
              'step': stepId,
            }),
            headers: _headers(),
          )
          .timeout(const Duration(seconds: 10));
      _captureTokenRenewal(res);
      final body = _decodeJsonMap(res.body);
      return ApiResult(
        ok: res.statusCode == 200 && body['ok'] == true,
        statusCode: res.statusCode,
        data: body,
        error: (body['error'] ?? '').toString(),
      );
    } catch (e) {
      return ApiResult(ok: false, statusCode: 0, error: e.toString());
    }
  }

  Future<ApiResult<Map<String, dynamic>>> sendToSession({
    required String id,
    required String prompt,
    String clientMsgId = '',
    bool steer = false,
    bool interrupt = false,
    bool forceQueue = false,
  }) async {
    try {
      final res = await _http
          .post(
            _uri('/api/ui/sessions/send'),
            headers: _headers(jsonBody: true, idempotencyKey: clientMsgId),
            body: jsonEncode(<String, dynamic>{
              'id': id,
              'prompt': prompt,
              if (clientMsgId.isNotEmpty) 'clientMsgId': clientMsgId,
              if (steer) 'steer': true,
              if (interrupt) 'interrupt': true,
              if (forceQueue) 'queue': true,
            }),
          )
          .timeout(const Duration(seconds: 20));
      _captureTokenRenewal(res);
      final body = _decodeJsonMap(res.body);
      return ApiResult(
        ok: res.statusCode == 200 && body['ok'] != false,
        statusCode: res.statusCode,
        data: body,
        error: (body['error'] ?? '').toString(),
      );
    } catch (e) {
      return ApiResult(ok: false, statusCode: 0, error: e.toString());
    }
  }

  Future<ApiResult<void>> stopSession(String id) async {
    try {
      final res = await _http
          .post(
            _uri('/api/ui/sessions/stop'),
            headers: _headers(jsonBody: true),
            body: jsonEncode(<String, dynamic>{'id': id}),
          )
          .timeout(const Duration(seconds: 10));
      _captureTokenRenewal(res);
      final body = _decodeJsonMap(res.body);
      return ApiResult(
        ok: res.statusCode == 200 && body['ok'] != false,
        statusCode: res.statusCode,
        error: (body['error'] ?? '').toString(),
      );
    } catch (e) {
      return ApiResult(ok: false, statusCode: 0, error: e.toString());
    }
  }

  Future<ApiResult<String>> createSession({
    required String engine,
    required String prompt,
    String cwd = '',
  }) async {
    try {
      final res = await _http
          .post(
            _uri('/api/ui/sessions/create'),
            headers: _headers(jsonBody: true),
            body: jsonEncode(<String, dynamic>{
              'engine': engine,
              'prompt': prompt,
              if (cwd.trim().isNotEmpty) 'cwd': cwd.trim(),
            }),
          )
          .timeout(const Duration(seconds: 20));
      _captureTokenRenewal(res);
      final body = _decodeJsonMap(res.body);
      final sess = body['session'] is Map ? Map<String, dynamic>.from(body['session'] as Map) : const <String, dynamic>{};
      final sid = (sess['id'] ?? body['sessionId'] ?? body['id'] ?? '').toString();
      return ApiResult(
        ok: res.statusCode == 200 && body['ok'] != false,
        statusCode: res.statusCode,
        data: sid,
        error: (body['error'] ?? '').toString(),
      );
    } catch (e) {
      return ApiResult(ok: false, statusCode: 0, error: e.toString());
    }
  }

  Future<ApiResult<List<PeerDeviceInfo>>> fetchPeers() async {
    try {
      final res = await _http
          .get(_uri('/api/ui/peers'), headers: _headers())
          .timeout(const Duration(seconds: 8));
      _captureTokenRenewal(res);
      final body = _decodeJsonMap(res.body);
      if (res.statusCode == 200 && body['ok'] == true) {
        final out = <PeerDeviceInfo>[];
        if (body['self'] is Map) {
          out.add(PeerDeviceInfo.fromJson(Map<String, dynamic>.from(body['self'] as Map)));
        }
        final devs = body['devices'];
        if (devs is List) {
          for (final d in devs.whereType<Map>()) {
            out.add(PeerDeviceInfo.fromJson(Map<String, dynamic>.from(d)));
          }
        }
        return ApiResult(ok: true, statusCode: 200, data: out);
      }
      return ApiResult(ok: false, statusCode: res.statusCode, error: (body['error'] ?? '').toString());
    } catch (e) {
      return ApiResult(ok: false, statusCode: 0, error: e.toString());
    }
  }

  Future<ApiResult<List<BotInfo>>> fetchBots() async {
    try {
      final res = await _http
          .get(_uri('/api/ui/bots'), headers: _headers())
          .timeout(const Duration(seconds: 8));
      _captureTokenRenewal(res);
      final body = _decodeJsonMap(res.body);
      if (res.statusCode == 200 && body['ok'] == true) {
        final raw = body['bots'];
        final bots = raw is List
            ? raw.whereType<Map>().map((e) => BotInfo.fromJson(Map<String, dynamic>.from(e))).toList(growable: false)
            : const <BotInfo>[];
        return ApiResult(ok: true, statusCode: 200, data: bots);
      }
      return ApiResult(ok: false, statusCode: res.statusCode, error: (body['error'] ?? '').toString());
    } catch (e) {
      return ApiResult(ok: false, statusCode: 0, error: e.toString());
    }
  }

  Future<ApiResult<Map<String, dynamic>>> fetchRoomDetail(String roomId) async {
    try {
      final res = await _http
          .get(_uri('/api/ui/rooms/${Uri.encodeComponent(roomId)}'), headers: _headers())
          .timeout(const Duration(seconds: 10));
      _captureTokenRenewal(res);
      final body = _decodeJsonMap(res.body);
      return ApiResult(
        ok: res.statusCode == 200 && body['ok'] == true,
        statusCode: res.statusCode,
        data: body,
        error: (body['error'] ?? '').toString(),
      );
    } catch (e) {
      return ApiResult(ok: false, statusCode: 0, error: e.toString());
    }
  }

  Future<ApiResult<Map<String, dynamic>>> sendRoomMessage(String roomId, String text) async {
    try {
      final res = await _http
          .post(
            _uri('/api/ui/rooms/${Uri.encodeComponent(roomId)}/messages'),
            headers: _headers(jsonBody: true),
            body: jsonEncode(<String, dynamic>{'text': text}),
          )
          .timeout(const Duration(seconds: 15));
      _captureTokenRenewal(res);
      final body = _decodeJsonMap(res.body);
      return ApiResult(
        ok: (res.statusCode == 200 || res.statusCode == 201) && body['ok'] != false,
        statusCode: res.statusCode,
        data: body,
        error: (body['error'] ?? '').toString(),
      );
    } catch (e) {
      return ApiResult(ok: false, statusCode: 0, error: e.toString());
    }
  }

  Future<ApiResult<void>> answerQuestion(String questionId, {List<String>? selectedOptions, String? answerText}) async {
    try {
      final res = await _http
          .post(
            _uri('/api/ui/questions/${Uri.encodeComponent(questionId)}/answer'),
            headers: _headers(jsonBody: true),
            body: jsonEncode(<String, dynamic>{
              'selectedOptions': ?selectedOptions,
              if (answerText != null && answerText.trim().isNotEmpty) 'answerText': answerText.trim(),
            }),
          )
          .timeout(const Duration(seconds: 10));
      _captureTokenRenewal(res);
      return ApiResult(ok: res.statusCode == 200, statusCode: res.statusCode);
    } catch (e) {
      return ApiResult(ok: false, statusCode: 0, error: e.toString());
    }
  }

  Future<ApiResult<void>> dismissQuestion(String questionId) async {
    try {
      final res = await _http
          .post(
            _uri('/api/ui/questions/${Uri.encodeComponent(questionId)}/dismiss'),
            headers: _headers(jsonBody: true),
            body: '{}',
          )
          .timeout(const Duration(seconds: 8));
      _captureTokenRenewal(res);
      return ApiResult(ok: res.statusCode == 200, statusCode: res.statusCode);
    } catch (e) {
      return ApiResult(ok: false, statusCode: 0, error: e.toString());
    }
  }

  Future<ApiResult<void>> launchEngine(String engine) async {
    try {
      final res = await _http
          .post(
            _uri('/api/ui/engines/launch'),
            headers: _headers(jsonBody: true),
            body: jsonEncode(<String, dynamic>{'engine': engine}),
          )
          .timeout(const Duration(seconds: 12));
      _captureTokenRenewal(res);
      return ApiResult(ok: res.statusCode == 200, statusCode: res.statusCode);
    } catch (e) {
      return ApiResult(ok: false, statusCode: 0, error: e.toString());
    }
  }

  Future<ApiResult<void>> stopEngine(String engine) async {
    try {
      final res = await _http
          .post(
            _uri('/api/ui/engines/stop'),
            headers: _headers(jsonBody: true),
            body: jsonEncode(<String, dynamic>{'engine': engine}),
          )
          .timeout(const Duration(seconds: 12));
      _captureTokenRenewal(res);
      return ApiResult(ok: res.statusCode == 200, statusCode: res.statusCode);
    } catch (e) {
      return ApiResult(ok: false, statusCode: 0, error: e.toString());
    }
  }

  Future<String> issueWsTicket() async {
    try {
      final res = await _http
          .post(_uri('/api/ui/ws-ticket'), headers: _headers(jsonBody: true), body: '{}')
          .timeout(const Duration(seconds: 6));
      _captureTokenRenewal(res);
      if (res.statusCode == 200) {
        final body = _decodeJsonMap(res.body);
        return (body['ticket'] ?? '').toString().trim();
      }
    } catch (_) {}
    return '';
  }

  Map<String, dynamic> _decodeJsonMap(String raw) {
    if (raw.trim().isEmpty) return const <String, dynamic>{};
    try {
      final decoded = jsonDecode(raw);
      if (decoded is Map<String, dynamic>) return decoded;
    } catch (_) {}
    return const <String, dynamic>{};
  }

  void dispose() {
    _http.close();
  }
}
