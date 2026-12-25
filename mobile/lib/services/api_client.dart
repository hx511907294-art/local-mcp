import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:isolate';

import 'package:http/http.dart' as http;

import '../models/device_profile.dart';
import '../models/session_models.dart';
import 'media_pipeline.dart';

class ApiResult<T> {
  const ApiResult({
    required this.ok,
    required this.statusCode,
    this.data,
    this.rawJson = '',
    this.error = '',
    this.notModified = false,
    this.networkMs = 0,
    this.decodeMs = 0,
    this.bytes = 0,
  });

  final bool ok;
  final int statusCode;
  final T? data;
  final String rawJson;
  final String error;
  final bool notModified;
  final int networkMs;
  final int decodeMs;
  final int bytes;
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

BootstrapData _parseBootstrapIsolate(String raw) {
  final map = jsonDecode(raw) as Map<String, dynamic>;
  return BootstrapData.fromJson(map);
}

SessionDetail _parseSessionDetailIsolate(String raw) {
  final map = jsonDecode(raw) as Map<String, dynamic>;
  final rawSess = map['session'];
  final target = rawSess is Map ? Map<String, dynamic>.from(rawSess) : map;
  return SessionDetail.fromJson(target);
}

class UploadCancelToken {
  bool cancelled = false;
  void cancel() => cancelled = true;
}

class LocalMcpApiClient {
  LocalMcpApiClient({
    http.Client? httpClient,
    this.onTokenRenewed,
  }) : _http = httpClient ?? http.Client();

  static const int isolateDecodeThresholdBytes = 16 * 1024;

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

  /// Exposed for unit tests to verify background Isolate decoding path.
  static Future<SessionDetail> decodeSessionDetailOffThread(String raw) {
    if (raw.length >= isolateDecodeThresholdBytes) {
      return Isolate.run(() => _parseSessionDetailIsolate(raw));
    }
    return Future<SessionDetail>.value(_parseSessionDetailIsolate(raw));
  }

  static Future<BootstrapData> decodeBootstrapOffThread(String raw) {
    if (raw.length >= isolateDecodeThresholdBytes) {
      return Isolate.run(() => _parseBootstrapIsolate(raw));
    }
    return Future<BootstrapData>.value(_parseBootstrapIsolate(raw));
  }

  Map<String, String> _headers({
    String? etag,
    bool jsonBody = false,
    String? idempotencyKey,
    String? contentType,
  }) {
    final h = <String, String>{
      'Accept': 'application/json',
      'X-LocalMCP-Client': 'android-flutter',
    };
    if (contentType != null && contentType.isNotEmpty) {
      h['Content-Type'] = contentType;
    } else if (jsonBody) {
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

  Uri _uri(String path, [Map<String, dynamic>? query]) {
    final base = Uri.parse(_baseUrl);
    final mergedPath = path.startsWith('/') ? path : '/$path';
    return base.replace(
      path: mergedPath,
      queryParameters: (query != null && query.isNotEmpty) ? query : null,
    );
  }

  Map<String, String> mediaHeaders() {
    final h = <String, String>{
      'X-LocalMCP-Client': 'android-flutter',
    };
    if (_token.isNotEmpty) {
      h['Authorization'] = 'Bearer $_token';
    }
    if (_targetDeviceId.isNotEmpty) {
      h['X-LocalMCP-Device'] = _targetDeviceId;
    }
    return h;
  }

  bool isSameOriginUrl(String rawUrl) {
    if (_baseUrl.isEmpty) return false;
    return EndpointPolicy.isSameOrigin(rawUrl, _baseUrl);
  }

  Map<String, String> mediaHeadersForUrl(String rawUrl) {
    return isSameOriginUrl(rawUrl) ? mediaHeaders() : const <String, String>{};
  }

  String buildAttachmentUrl(String id, {String cwd = '', bool download = false}) {
    if (_baseUrl.isEmpty || id.trim().isEmpty) return '';
    return _uri('/api/ui/attachments/file', <String, String>{
      'id': id.trim(),
      if (cwd.trim().isNotEmpty) 'cwd': cwd.trim(),
      if (download) 'download': '1',
    }).toString();
  }

  String buildWorkspaceRawUrl(String rawPath) {
    if (_baseUrl.isEmpty || rawPath.trim().isEmpty) return '';
    return _uri('/api/ui/workspace/file-raw', <String, String>{
      'path': rawPath.trim(),
    }).toString();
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
    final swNet = Stopwatch()..start();
    try {
      final res = await _http
          .get(
            _uri('/api/ui/bootstrap', <String, String>{
              'view': view,
              'limit': '$limit',
            }),
            headers: _headers(etag: force ? null : _bootstrapEtag),
          )
          .timeout(const Duration(seconds: 18));
      swNet.stop();
      _captureTokenRenewal(res);
      if (res.statusCode == 304) {
        return ApiResult(ok: true, statusCode: 304, notModified: true, networkMs: swNet.elapsedMilliseconds);
      }
      if (res.statusCode == 200) {
        final swDec = Stopwatch()..start();
        final parsed = await decodeBootstrapOffThread(res.body);
        swDec.stop();
        final nextEtag = res.headers['etag']?.trim() ?? '';
        if (nextEtag.isNotEmpty) _bootstrapEtag = nextEtag;
        return ApiResult(
          ok: true,
          statusCode: 200,
          data: parsed,
          rawJson: res.body,
          networkMs: swNet.elapsedMilliseconds,
          decodeMs: swDec.elapsedMilliseconds,
          bytes: res.bodyBytes.length,
        );
      }
      final body = _decodeJsonMap(res.body);
      return ApiResult(
        ok: false,
        statusCode: res.statusCode,
        error: (body['error'] ?? 'HTTP ${res.statusCode}').toString(),
        networkMs: swNet.elapsedMilliseconds,
      );
    } catch (e) {
      return ApiResult(ok: false, statusCode: 0, error: e.toString(), networkMs: swNet.elapsedMilliseconds);
    }
  }

  Future<ApiResult<SessionDetail>> fetchSessionDetail(
    String id, {
    int limit = 15,
    int before = 0,
    bool force = false,
    bool prefetch = false,
  }) async {
    if (_baseUrl.isEmpty || id.isEmpty) {
      return const ApiResult(ok: false, statusCode: 0, error: 'Invalid session');
    }
    final swNet = Stopwatch()..start();
    try {
      final query = <String, String>{
        'detail': id,
        'limit': '$limit',
        if (before > 0) 'before': '$before',
        if (prefetch) 'prefetch': '1',
      };
      final etag = (!force && before == 0) ? _detailEtags[id] : null;
      final res = await _http
          .get(_uri('/api/ui/sessions', query), headers: _headers(etag: etag))
          .timeout(const Duration(seconds: 15));
      swNet.stop();
      _captureTokenRenewal(res);
      if (res.statusCode == 304) {
        return ApiResult(ok: true, statusCode: 304, notModified: true, networkMs: swNet.elapsedMilliseconds);
      }
      if (res.statusCode == 200) {
        if (res.body.length < 256 && res.body.contains('"unchanged":true')) {
          return ApiResult(ok: true, statusCode: 304, notModified: true, networkMs: swNet.elapsedMilliseconds);
        }
        final swDec = Stopwatch()..start();
        final detail = await decodeSessionDetailOffThread(res.body);
        swDec.stop();
        final nextEtag = res.headers['etag']?.trim() ?? '';
        if (before == 0 && nextEtag.isNotEmpty) {
          _detailEtags[id] = nextEtag;
        }
        return ApiResult(
          ok: true,
          statusCode: 200,
          data: detail,
          rawJson: before == 0 ? res.body : '',
          networkMs: swNet.elapsedMilliseconds,
          decodeMs: swDec.elapsedMilliseconds,
          bytes: res.bodyBytes.length,
        );
      }
      final body = _decodeJsonMap(res.body);
      return ApiResult(
        ok: false,
        statusCode: res.statusCode,
        error: (body['error'] ?? 'HTTP ${res.statusCode}').toString(),
        networkMs: swNet.elapsedMilliseconds,
      );
    } catch (e) {
      return ApiResult(ok: false, statusCode: 0, error: e.toString(), networkMs: swNet.elapsedMilliseconds);
    }
  }

  /// Streams a file from disk in fixed-size chunks to /api/ui/attachments/upload/{init,chunk,complete}
  /// WITHOUT loading the entire file into memory. Supports resumability & weak-net throttling.
  Future<ApiResult<Map<String, dynamic>>> uploadAttachmentChunked({
    required File file,
    required String fileName,
    required String mimeType,
    String sessionId = '',
    String cwd = '',
    bool weakNet = false,
    void Function(double progress, int uploadedBytes, int totalBytes)? onProgress,
    UploadCancelToken? cancelToken,
  }) async {
    if (_baseUrl.isEmpty) {
      return const ApiResult(ok: false, statusCode: 0, error: 'Not configured');
    }
    final totalSize = await file.length();
    final stat = await file.stat();
    final chunkSize = MediaPipeline.pickChunkSize(weakNet: weakNet);
    final concurrency = MediaPipeline.pickChunkConcurrency(weakNet: weakNet);
    final fingerprint = '$fileName:$totalSize:${stat.modified.millisecondsSinceEpoch}:$mimeType';

    try {
      final initRes = await _http
          .post(
            _uri('/api/ui/attachments/upload/init'),
            headers: _headers(jsonBody: true),
            body: jsonEncode(<String, dynamic>{
              'sessionId': sessionId,
              'cwd': cwd,
              'name': fileName,
              'mimeType': mimeType,
              'totalSize': totalSize,
              'chunkSize': chunkSize,
              'fingerprint': fingerprint,
            }),
          )
          .timeout(const Duration(seconds: 15));
      _captureTokenRenewal(initRes);
      final initBody = _decodeJsonMap(initRes.body);
      if (initRes.statusCode != 200 || initBody['ok'] != true || (initBody['uploadId'] ?? '').toString().isEmpty) {
        return ApiResult(
          ok: false,
          statusCode: initRes.statusCode,
          error: (initBody['error'] ?? 'Chunk init failed').toString(),
        );
      }

      final uploadId = initBody['uploadId'].toString();
      final effectiveChunkSize = (initBody['chunkSize'] as num?)?.toInt() ?? chunkSize;
      final totalChunks = (initBody['totalChunks'] as num?)?.toInt() ??
          (totalSize == 0 ? 1 : (totalSize / effectiveChunkSize).ceil());
      final received = <int>{
        if (initBody['receivedChunks'] is List)
          ...(initBody['receivedChunks'] as List).whereType<num>().map((e) => e.toInt()),
      };

      var uploadedBytes = 0;
      final missing = <int>[];
      for (var i = 0; i < totalChunks; i++) {
        final start = i * effectiveChunkSize;
        final len = ((start + effectiveChunkSize) > totalSize ? totalSize - start : effectiveChunkSize).clamp(0, effectiveChunkSize);
        if (received.contains(i)) {
          uploadedBytes += len;
        } else {
          missing.add(i);
        }
      }
      onProgress?.call(totalSize > 0 ? (uploadedBytes / totalSize).clamp(0, 0.99) : 0, uploadedBytes, totalSize);

      String? chunkErr;
      final raf = await file.open(mode: FileMode.read);
      var readChain = Future<void>.value();
      Future<List<int>> readSlice(int start, int len) {
        final c = Completer<List<int>>();
        readChain = readChain.then((_) async {
          try {
            await raf.setPosition(start);
            c.complete(await raf.read(len));
          } catch (e, st) {
            c.completeError(e, st);
          }
        });
        return c.future;
      }

      try {
        // Serialized async slice reads prevent concurrent setPosition/read races.
        await MediaPipeline.runWithConcurrency<int, void>(missing, concurrency, (idx, _) async {
          if (chunkErr != null || (cancelToken?.cancelled ?? false)) return;
          final start = idx * effectiveChunkSize;
          final end = (start + effectiveChunkSize) > totalSize ? totalSize : (start + effectiveChunkSize);
          final len = end - start;
          final bytes = await readSlice(start, len);

          for (var attempt = 0; attempt < 3; attempt++) {
            if (cancelToken?.cancelled ?? false) {
              chunkErr = 'Upload cancelled';
              return;
            }
            try {
              final chunkRes = await _http
                  .post(
                    _uri('/api/ui/attachments/upload/chunk', <String, String>{
                      'uploadId': uploadId,
                      'chunkIndex': '$idx',
                    }),
                    headers: _headers(contentType: 'application/octet-stream'),
                    body: bytes,
                  )
                  .timeout(const Duration(seconds: 30));
              _captureTokenRenewal(chunkRes);
              if (chunkRes.statusCode == 200) {
                uploadedBytes += len;
                onProgress?.call(
                  totalSize > 0 ? (uploadedBytes / totalSize).clamp(0, 0.99) : 0.99,
                  uploadedBytes,
                  totalSize,
                );
                return;
              }
              final cb = _decodeJsonMap(chunkRes.body);
              if (chunkRes.statusCode == 400 || chunkRes.statusCode == 401 || chunkRes.statusCode == 403 || chunkRes.statusCode == 413) {
                chunkErr = (cb['error'] ?? 'HTTP ${chunkRes.statusCode}').toString();
                return;
              }
            } catch (e) {
              if (attempt == 2) {
                chunkErr = e.toString();
                return;
              }
            }
            await Future<void>.delayed(Duration(milliseconds: 350 * (1 << attempt)));
          }
        });
      } finally {
        await raf.close();
      }

      if (chunkErr != null) {
        return ApiResult(ok: false, statusCode: 0, error: chunkErr!);
      }

      final completeRes = await _http
          .post(
            _uri('/api/ui/attachments/upload/complete'),
            headers: _headers(jsonBody: true),
            body: jsonEncode(<String, dynamic>{
              'uploadId': uploadId,
              'sessionId': sessionId,
              'cwd': cwd,
            }),
          )
          .timeout(const Duration(seconds: 25));
      _captureTokenRenewal(completeRes);
      final compBody = _decodeJsonMap(completeRes.body);
      if (completeRes.statusCode == 200 && compBody['ok'] == true && compBody['attachment'] is Map) {
        onProgress?.call(1.0, totalSize, totalSize);
        return ApiResult(
          ok: true,
          statusCode: 200,
          data: Map<String, dynamic>.from(compBody['attachment'] as Map),
        );
      }
      return ApiResult(
        ok: false,
        statusCode: completeRes.statusCode,
        error: (compBody['error'] ?? 'Chunk complete failed').toString(),
      );
    } catch (e) {
      return ApiResult(ok: false, statusCode: 0, error: e.toString());
    }
  }

  Future<ApiResult<BootstrapData>> fetchSessions({
    String view = 'projects',
    String search = '',
    List<String> engines = const <String>[],
    List<String> projects = const <String>[],
    bool runningOnly = false,
    String status = '',
    int limit = 60,
    int offset = 0,
    int perProject = 5,
    int recentDays = 7,
    int ungroupedLimit = 20,
    String projectOverride = '',
  }) async {
    if (_baseUrl.isEmpty) {
      return const ApiResult(ok: false, statusCode: 0, error: 'Not configured');
    }
    try {
      final effView = projectOverride.isNotEmpty ? 'projects' : view;
      final q = <String, dynamic>{
        'view': effView,
        if (offset > 0) 'offset': '$offset',
        if (limit > 0) 'limit': '$limit',
        if (search.trim().isNotEmpty) 'q': search.trim(),
        if (engines.isNotEmpty) 'engine': engines,
        if (projectOverride.isNotEmpty)
          'project': projectOverride
        else if (projects.isNotEmpty)
          'project': projects,
        if (status.trim().isNotEmpty)
          'status': status.trim()
        else if (runningOnly)
          'running': '1',
        if (effView == 'projects' && projectOverride.isEmpty) ...<String, String>{
          'perProject': '$perProject',
          'recentDays': '$recentDays',
          'ungroupedLimit': '$ungroupedLimit',
        },
      };
      final res = await _http
          .get(_uri('/api/ui/sessions', q), headers: _headers())
          .timeout(const Duration(seconds: 15));
      _captureTokenRenewal(res);
      if (res.statusCode == 200) {
        final parsed = await decodeBootstrapOffThread(res.body);
        return ApiResult(ok: true, statusCode: 200, data: parsed, rawJson: res.body);
      }
      final body = _decodeJsonMap(res.body);
      return ApiResult(ok: false, statusCode: res.statusCode, error: (body['error'] ?? 'HTTP ${res.statusCode}').toString());
    } catch (e) {
      return ApiResult(ok: false, statusCode: 0, error: e.toString());
    }
  }

  Future<ApiResult<Map<String, dynamic>>> fetchModels({bool refresh = false}) async {
    try {
      final res = await _http
          .get(
            _uri('/api/ui/models', refresh ? const <String, String>{'refresh': '1'} : null),
            headers: _headers(),
          )
          .timeout(const Duration(seconds: 12));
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

  Future<ApiResult<Map<String, dynamic>>> fetchQuota({bool refresh = false}) async {
    try {
      final res = await _http
          .get(
            _uri('/api/ui/quota', refresh ? const <String, String>{'refresh': '1'} : null),
            headers: _headers(),
          )
          .timeout(const Duration(seconds: 12));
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

  Future<ApiResult<List<SkillItem>>> fetchSkills() async {
    try {
      final res = await _http
          .get(_uri('/api/ui/skills'), headers: _headers())
          .timeout(const Duration(seconds: 10));
      _captureTokenRenewal(res);
      final body = _decodeJsonMap(res.body);
      final raw = body['skills'];
      final list = raw is List
          ? raw.whereType<Map>().map((e) => SkillItem.fromJson(Map<String, dynamic>.from(e))).toList(growable: false)
          : const <SkillItem>[];
      return ApiResult(ok: res.statusCode == 200, statusCode: res.statusCode, data: list, error: (body['error'] ?? '').toString());
    } catch (e) {
      return ApiResult(ok: false, statusCode: 0, error: e.toString());
    }
  }

  Future<ApiResult<List<WorkspaceFileEntry>>> fetchWorkspaceFiles({
    required String cwd,
    String query = '',
  }) async {
    try {
      final q = <String, String>{
        'cwd': cwd,
        if (query.trim().isNotEmpty) 'q': query.trim(),
      };
      final res = await _http
          .get(_uri('/api/ui/workspace/files', q), headers: _headers())
          .timeout(const Duration(seconds: 10));
      _captureTokenRenewal(res);
      final body = _decodeJsonMap(res.body);
      final raw = body['files'] ?? body['entries'] ?? body['items'];
      final list = raw is List
          ? raw.whereType<Map>().map((e) => WorkspaceFileEntry.fromJson(Map<String, dynamic>.from(e))).toList(growable: false)
          : const <WorkspaceFileEntry>[];
      return ApiResult(
        ok: res.statusCode == 200 && body['ok'] != false,
        statusCode: res.statusCode,
        data: list,
        error: (body['error'] ?? body['message'] ?? '').toString(),
      );
    } catch (e) {
      return ApiResult(ok: false, statusCode: 0, error: e.toString());
    }
  }

  Future<ApiResult<Map<String, dynamic>>> fetchPermissionMode({
    required String engine,
    String sessionId = '',
  }) async {
    try {
      final q = <String, String>{
        'engine': engine,
        if (sessionId.isNotEmpty) 'id': sessionId,
      };
      final res = await _http
          .get(_uri('/api/ui/sessions/permission-mode', q), headers: _headers())
          .timeout(const Duration(seconds: 8));
      _captureTokenRenewal(res);
      final body = _decodeJsonMap(res.body);
      return ApiResult(ok: res.statusCode == 200 && body['ok'] != false, statusCode: res.statusCode, data: body, error: (body['error'] ?? '').toString());
    } catch (e) {
      return ApiResult(ok: false, statusCode: 0, error: e.toString());
    }
  }

  Future<ApiResult<Map<String, dynamic>>> setPermissionMode({
    required String engine,
    required String mode,
    String sessionId = '',
  }) async {
    try {
      final res = await _http
          .post(
            _uri('/api/ui/sessions/permission-mode'),
            headers: _headers(jsonBody: true),
            body: jsonEncode(<String, dynamic>{
              'engine': engine,
              'mode': mode,
              'preset': mode,
              if (sessionId.isNotEmpty) 'id': sessionId,
            }),
          )
          .timeout(const Duration(seconds: 10));
      _captureTokenRenewal(res);
      final body = _decodeJsonMap(res.body);
      return ApiResult(ok: res.statusCode == 200 && body['ok'] != false, statusCode: res.statusCode, data: body, error: (body['error'] ?? '').toString());
    } catch (e) {
      return ApiResult(ok: false, statusCode: 0, error: e.toString());
    }
  }

  Future<ApiResult<void>> pinSession({
    required String id,
    required bool pinned,
    String scope = '',
  }) async {
    try {
      final res = await _http
          .post(
            _uri('/api/ui/sessions/pin'),
            headers: _headers(jsonBody: true),
            body: jsonEncode(<String, dynamic>{
              'id': id,
              'pinned': pinned,
              if (scope.isNotEmpty) 'pinScope': scope,
              if (scope.isNotEmpty) 'scope': scope,
            }),
          )
          .timeout(const Duration(seconds: 8));
      _captureTokenRenewal(res);
      final body = _decodeJsonMap(res.body);
      return ApiResult(ok: res.statusCode == 200 && body['ok'] != false, statusCode: res.statusCode, error: (body['error'] ?? '').toString());
    } catch (e) {
      return ApiResult(ok: false, statusCode: 0, error: e.toString());
    }
  }

  Future<ApiResult<void>> renameSession({required String id, required String title}) async {
    try {
      final res = await _http
          .post(
            _uri('/api/ui/sessions/rename'),
            headers: _headers(jsonBody: true),
            body: jsonEncode(<String, dynamic>{'id': id, 'title': title}),
          )
          .timeout(const Duration(seconds: 8));
      _captureTokenRenewal(res);
      final body = _decodeJsonMap(res.body);
      return ApiResult(ok: res.statusCode == 200 && body['ok'] != false, statusCode: res.statusCode, error: (body['error'] ?? '').toString());
    } catch (e) {
      return ApiResult(ok: false, statusCode: 0, error: e.toString());
    }
  }

  Future<ApiResult<void>> archiveSession({required String id, required bool archived}) async {
    try {
      final res = await _http
          .post(
            _uri('/api/ui/sessions/archive'),
            headers: _headers(jsonBody: true),
            body: jsonEncode(<String, dynamic>{'id': id, 'archived': archived}),
          )
          .timeout(const Duration(seconds: 8));
      _captureTokenRenewal(res);
      final body = _decodeJsonMap(res.body);
      return ApiResult(ok: res.statusCode == 200 && body['ok'] != false, statusCode: res.statusCode, error: (body['error'] ?? '').toString());
    } catch (e) {
      return ApiResult(ok: false, statusCode: 0, error: e.toString());
    }
  }

  Future<ApiResult<Map<String, dynamic>>> createPublicShare(
    String sessionId, {
    String mode = 'snapshot',
    String ttlKey = '7d',
    bool allowDownload = true,
  }) async {
    try {
      final res = await _http
          .post(
            _uri('/api/ui/shares'),
            headers: _headers(jsonBody: true),
            body: jsonEncode(<String, dynamic>{
              'sessionId': sessionId,
              'mode': mode,
              'ttlKey': ttlKey,
              'allowDownload': allowDownload,
            }),
          )
          .timeout(const Duration(seconds: 12));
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

  Future<ApiResult<Map<String, dynamic>>> fetchBgTaskLog(
    String sessionId,
    String taskId, {
    int lines = 80,
  }) async {
    try {
      final res = await _http
          .get(
            _uri('/api/ui/sessions/bg-task-log', <String, String>{
              'sessionId': sessionId,
              'taskId': taskId,
              'lines': '$lines',
            }),
            headers: _headers(),
          )
          .timeout(const Duration(seconds: 10));
      _captureTokenRenewal(res);
      final body = _decodeJsonMap(res.body);
      return ApiResult(
        ok: res.statusCode == 200 && body['ok'] != false,
        statusCode: res.statusCode,
        data: body,
        error: (body['error'] ?? 'HTTP ${res.statusCode}').toString(),
      );
    } catch (e) {
      return ApiResult(ok: false, statusCode: 0, error: e.toString());
    }
  }

  Future<ApiResult<Map<String, dynamic>>> respondToPermission({
    required String sessionId,
    String clientMsgId = '',
    String taskId = '',
    String requestId = '',
    String optionId = '',
    bool? allow,
    bool cancelled = false,
    String interactionType = '',
    String trajectoryId = '',
    int? stepIndex,
    String scope = '',
    String userDenyInstruction = '',
    String absolutePathUri = '',
    String proposedCommandLine = '',
    List<Map<String, dynamic>>? responses,
  }) async {
    try {
      final res = await _http
          .post(
            _uri('/api/ui/sessions/permission'),
            headers: _headers(jsonBody: true, idempotencyKey: clientMsgId),
            body: jsonEncode(<String, dynamic>{
              'id': sessionId,
              if (clientMsgId.isNotEmpty) 'clientMsgId': clientMsgId,
              if (taskId.isNotEmpty) 'taskId': taskId,
              if (requestId.isNotEmpty) 'requestId': requestId,
              if (optionId.isNotEmpty) 'optionId': optionId,
              'allow': ?allow,
              if (cancelled) 'cancelled': true,
              if (interactionType.isNotEmpty) 'interactionType': interactionType,
              if (trajectoryId.isNotEmpty) 'trajectoryId': trajectoryId,
              'stepIndex': ?stepIndex,
              if (scope.isNotEmpty) 'scope': scope,
              if (userDenyInstruction.isNotEmpty) 'userDenyInstruction': userDenyInstruction,
              if (absolutePathUri.isNotEmpty) 'absolutePathUri': absolutePathUri,
              if (proposedCommandLine.isNotEmpty) 'proposedCommandLine': proposedCommandLine,
              'responses': ?responses,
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

  Future<ApiResult<Map<String, dynamic>>> handoffSession({
    required String id,
    required String targetEngine,
    String model = '',
    String prompt = '',
  }) async {
    try {
      final res = await _http
          .post(
            _uri('/api/ui/sessions/handoff'),
            headers: _headers(jsonBody: true),
            body: jsonEncode(<String, dynamic>{
              'id': id,
              'targetEngine': targetEngine,
              if (model.isNotEmpty) 'model': model,
              if (prompt.isNotEmpty) 'prompt': prompt,
            }),
          )
          .timeout(const Duration(seconds: 20));
      _captureTokenRenewal(res);
      final body = _decodeJsonMap(res.body);
      return ApiResult(ok: res.statusCode == 200 && body['ok'] != false, statusCode: res.statusCode, data: body, error: (body['error'] ?? '').toString());
    } catch (e) {
      return ApiResult(ok: false, statusCode: 0, error: e.toString());
    }
  }

  Future<ApiResult<void>> clearQueue(String id) async {
    try {
      final res = await _http
          .post(
            _uri('/api/ui/sessions/clear-queue'),
            headers: _headers(jsonBody: true),
            body: jsonEncode(<String, dynamic>{'id': id}),
          )
          .timeout(const Duration(seconds: 8));
      _captureTokenRenewal(res);
      return ApiResult(ok: res.statusCode == 200, statusCode: res.statusCode);
    } catch (e) {
      return ApiResult(ok: false, statusCode: 0, error: e.toString());
    }
  }

  Future<ApiResult<Map<String, dynamic>>> steerQueuedMessage(String id, String entryId) async {
    try {
      final res = await _http
          .post(
            _uri('/api/ui/sessions/queue/steer'),
            headers: _headers(jsonBody: true),
            body: jsonEncode(<String, dynamic>{
              'id': id,
              if (entryId.isNotEmpty) 'entryId': entryId,
            }),
          )
          .timeout(const Duration(seconds: 15));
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

  Future<ApiResult<Map<String, dynamic>>> removeQueuedMessage(String id, String entryId) async {
    try {
      final res = await _http
          .post(
            _uri('/api/ui/sessions/queue/remove'),
            headers: _headers(jsonBody: true),
            body: jsonEncode(<String, dynamic>{
              'id': id,
              if (entryId.isNotEmpty) 'entryId': entryId,
            }),
          )
          .timeout(const Duration(seconds: 12));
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

  Future<ApiResult<List<Map<String, dynamic>>>> fetchTempFiles() async {
    try {
      final res = await _http
          .get(_uri('/api/ui/file-shares'), headers: _headers())
          .timeout(const Duration(seconds: 8));
      _captureTokenRenewal(res);
      final body = _decodeJsonMap(res.body);
      final raw = body['shares'] ?? body['items'] ?? body['files'];
      final list = raw is List
          ? raw.whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList(growable: false)
          : const <Map<String, dynamic>>[];
      return ApiResult(ok: res.statusCode == 200, statusCode: res.statusCode, data: list, error: (body['error'] ?? '').toString());
    } catch (e) {
      return ApiResult(ok: false, statusCode: 0, error: e.toString());
    }
  }

  Future<ApiResult<void>> revokeTempFile(String shareId) async {
    try {
      final res = await _http
          .post(
            _uri('/api/ui/file-shares/revoke'),
            headers: _headers(jsonBody: true),
            body: jsonEncode(<String, dynamic>{'shareId': shareId}),
          )
          .timeout(const Duration(seconds: 8));
      _captureTokenRenewal(res);
      return ApiResult(ok: res.statusCode == 200, statusCode: res.statusCode);
    } catch (e) {
      return ApiResult(ok: false, statusCode: 0, error: e.toString());
    }
  }

  Future<ApiResult<int>> pingRtt() async {
    final sw = Stopwatch()..start();
    try {
      final res = await _http
          .get(_uri('/api/ui/ping', <String, String>{'t': '${DateTime.now().millisecondsSinceEpoch}'}), headers: _headers())
          .timeout(const Duration(seconds: 6));
      sw.stop();
      _captureTokenRenewal(res);
      return ApiResult(ok: res.statusCode == 200, statusCode: res.statusCode, data: sw.elapsedMilliseconds);
    } catch (e) {
      return ApiResult(ok: false, statusCode: 0, error: e.toString());
    }
  }

  Future<ApiResult<Map<String, dynamic>>> fetchPolicy() async {
    try {
      final res = await _http.get(_uri('/api/ui/policy'), headers: _headers()).timeout(const Duration(seconds: 8));
      _captureTokenRenewal(res);
      final body = _decodeJsonMap(res.body);
      return ApiResult(ok: res.statusCode == 200, statusCode: res.statusCode, data: body);
    } catch (e) {
      return ApiResult(ok: false, statusCode: 0, error: e.toString());
    }
  }

  Future<ApiResult<void>> savePolicy(Map<String, dynamic> patch) async {
    try {
      final res = await _http
          .post(_uri('/api/ui/policy'), headers: _headers(jsonBody: true), body: jsonEncode(patch))
          .timeout(const Duration(seconds: 8));
      _captureTokenRenewal(res);
      return ApiResult(ok: res.statusCode == 200, statusCode: res.statusCode);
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
    String model = '',
    String effort = '',
    List<String>? skills,
    List<Map<String, dynamic>>? attachments,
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
              if (model.isNotEmpty) 'model': model,
              if (effort.isNotEmpty) 'effort': effort,
              if (skills != null && skills.isNotEmpty) 'skills': skills,
              if (attachments != null && attachments.isNotEmpty) 'attachments': attachments,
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
    String model = '',
    String effort = '',
    String clientMsgId = '',
    bool tempSession = false,
    List<String>? skills,
    List<Map<String, dynamic>>? attachments,
  }) async {
    try {
      final res = await _http
          .post(
            _uri('/api/ui/sessions/create'),
            headers: _headers(jsonBody: true, idempotencyKey: clientMsgId),
            body: jsonEncode(<String, dynamic>{
              'engine': engine,
              'prompt': prompt,
              if (clientMsgId.isNotEmpty) 'clientMsgId': clientMsgId,
              if (cwd.trim().isNotEmpty) 'cwd': cwd.trim(),
              if (model.isNotEmpty) 'model': model,
              if (effort.isNotEmpty) 'effort': effort,
              if (tempSession) 'tempSession': true,
              if (skills != null && skills.isNotEmpty) 'skills': skills,
              if (attachments != null && attachments.isNotEmpty) 'attachments': attachments,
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

  Future<ApiResult<BotInfo>> createBot({
    required String name,
    required String defaultEngine,
    String description = '',
    String defaultCwd = '',
  }) async {
    try {
      final res = await _http
          .post(
            _uri('/api/ui/bots'),
            headers: _headers(jsonBody: true),
            body: jsonEncode(<String, dynamic>{
              'name': name.trim(),
              'defaultEngine': defaultEngine.trim(),
              if (description.trim().isNotEmpty) 'description': description.trim(),
              if (defaultCwd.trim().isNotEmpty) 'defaultCwd': defaultCwd.trim(),
            }),
          )
          .timeout(const Duration(seconds: 12));
      _captureTokenRenewal(res);
      final body = _decodeJsonMap(res.body);
      if ((res.statusCode == 200 || res.statusCode == 201) && body['ok'] != false && body['bot'] is Map) {
        return ApiResult(
          ok: true,
          statusCode: res.statusCode,
          data: BotInfo.fromJson(Map<String, dynamic>.from(body['bot'] as Map)),
        );
      }
      return ApiResult(ok: false, statusCode: res.statusCode, error: (body['error'] ?? 'HTTP ${res.statusCode}').toString());
    } catch (e) {
      return ApiResult(ok: false, statusCode: 0, error: e.toString());
    }
  }

  Future<ApiResult<List<Map<String, dynamic>>>> listBotShares(String botId) async {
    try {
      final res = await _http
          .get(_uri('/api/ui/bots/${Uri.encodeComponent(botId)}/shares'), headers: _headers())
          .timeout(const Duration(seconds: 10));
      _captureTokenRenewal(res);
      final body = _decodeJsonMap(res.body);
      if (res.statusCode == 200 && body['ok'] != false) {
        final raw = body['shares'];
        final list = raw is List
            ? raw.whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList(growable: false)
            : const <Map<String, dynamic>>[];
        return ApiResult(ok: true, statusCode: 200, data: list);
      }
      return ApiResult(ok: false, statusCode: res.statusCode, error: (body['error'] ?? '').toString());
    } catch (e) {
      return ApiResult(ok: false, statusCode: 0, error: e.toString());
    }
  }

  Future<ApiResult<Map<String, dynamic>>> createBotShare(
    String botId, {
    bool riskAccepted = true,
    String label = '',
    int ttlHours = 168,
  }) async {
    try {
      final res = await _http
          .post(
            _uri('/api/ui/bots/${Uri.encodeComponent(botId)}/shares'),
            headers: _headers(jsonBody: true),
            body: jsonEncode(<String, dynamic>{
              'riskAccepted': riskAccepted,
              'ttlHours': ttlHours,
              if (label.trim().isNotEmpty) 'label': label.trim(),
            }),
          )
          .timeout(const Duration(seconds: 12));
      _captureTokenRenewal(res);
      final body = _decodeJsonMap(res.body);
      return ApiResult(
        ok: (res.statusCode == 200 || res.statusCode == 201) && body['ok'] != false,
        statusCode: res.statusCode,
        data: body,
        error: (body['error'] ?? 'HTTP ${res.statusCode}').toString(),
      );
    } catch (e) {
      return ApiResult(ok: false, statusCode: 0, error: e.toString());
    }
  }

  Future<ApiResult<void>> revokeBotShare(String botId, String shareId) async {
    try {
      final res = await _http
          .post(
            _uri('/api/ui/bots/${Uri.encodeComponent(botId)}/shares/${Uri.encodeComponent(shareId)}/revoke'),
            headers: _headers(jsonBody: true),
            body: '{}',
          )
          .timeout(const Duration(seconds: 10));
      _captureTokenRenewal(res);
      final body = _decodeJsonMap(res.body);
      return ApiResult(ok: res.statusCode == 200 && body['ok'] != false, statusCode: res.statusCode, error: (body['error'] ?? '').toString());
    } catch (e) {
      return ApiResult(ok: false, statusCode: 0, error: e.toString());
    }
  }

  Future<ApiResult<List<Map<String, dynamic>>>> fetchSharedBotContacts() async {
    try {
      final res = await _http
          .get(_uri('/api/ui/shared-bot-contacts'), headers: _headers())
          .timeout(const Duration(seconds: 10));
      _captureTokenRenewal(res);
      final body = _decodeJsonMap(res.body);
      if (res.statusCode == 200 && body['ok'] != false) {
        final raw = body['contacts'];
        final list = raw is List
            ? raw.whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList(growable: false)
            : const <Map<String, dynamic>>[];
        return ApiResult(ok: true, statusCode: 200, data: list);
      }
      return ApiResult(ok: false, statusCode: res.statusCode, error: (body['error'] ?? '').toString());
    } catch (e) {
      return ApiResult(ok: false, statusCode: 0, error: e.toString());
    }
  }

  Future<ApiResult<Map<String, dynamic>>> previewSharedBotContact(String input) async {
    try {
      final res = await _http
          .post(
            _uri('/api/ui/shared-bot-contacts/preview'),
            headers: _headers(jsonBody: true),
            body: jsonEncode(<String, dynamic>{'input': input.trim()}),
          )
          .timeout(const Duration(seconds: 12));
      _captureTokenRenewal(res);
      final body = _decodeJsonMap(res.body);
      return ApiResult(ok: res.statusCode == 200 && body['ok'] != false, statusCode: res.statusCode, data: body, error: (body['error'] ?? '').toString());
    } catch (e) {
      return ApiResult(ok: false, statusCode: 0, error: e.toString());
    }
  }

  Future<ApiResult<Map<String, dynamic>>> addSharedBotContact(String input, {String note = ''}) async {
    try {
      final res = await _http
          .post(
            _uri('/api/ui/shared-bot-contacts'),
            headers: _headers(jsonBody: true),
            body: jsonEncode(<String, dynamic>{
              'input': input.trim(),
              if (note.trim().isNotEmpty) 'note': note.trim(),
            }),
          )
          .timeout(const Duration(seconds: 12));
      _captureTokenRenewal(res);
      final body = _decodeJsonMap(res.body);
      return ApiResult(ok: (res.statusCode == 200 || res.statusCode == 201) && body['ok'] != false, statusCode: res.statusCode, data: body, error: (body['error'] ?? '').toString());
    } catch (e) {
      return ApiResult(ok: false, statusCode: 0, error: e.toString());
    }
  }

  Future<ApiResult<void>> removeSharedBotContact(String id) async {
    try {
      final res = await _http
          .delete(_uri('/api/ui/shared-bot-contacts/${Uri.encodeComponent(id)}'), headers: _headers())
          .timeout(const Duration(seconds: 10));
      _captureTokenRenewal(res);
      final body = _decodeJsonMap(res.body);
      return ApiResult(ok: res.statusCode == 200 && body['ok'] != false, statusCode: res.statusCode, error: (body['error'] ?? '').toString());
    } catch (e) {
      return ApiResult(ok: false, statusCode: 0, error: e.toString());
    }
  }

  Future<ApiResult<List<Map<String, dynamic>>>> fetchSharedBotMessages(String contactId) async {
    try {
      final res = await _http
          .get(_uri('/api/ui/shared-bot-contacts/${Uri.encodeComponent(contactId)}/messages'), headers: _headers())
          .timeout(const Duration(seconds: 10));
      _captureTokenRenewal(res);
      final body = _decodeJsonMap(res.body);
      if (res.statusCode == 200 && body['ok'] != false) {
        final raw = body['messages'];
        final list = raw is List
            ? raw.whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList(growable: false)
            : const <Map<String, dynamic>>[];
        return ApiResult(ok: true, statusCode: 200, data: list);
      }
      return ApiResult(ok: false, statusCode: res.statusCode, error: (body['error'] ?? '').toString());
    } catch (e) {
      return ApiResult(ok: false, statusCode: 0, error: e.toString());
    }
  }

  Future<ApiResult<Map<String, dynamic>>> sendSharedBotMessage(String contactId, String content) async {
    try {
      final res = await _http
          .post(
            _uri('/api/ui/shared-bot-contacts/${Uri.encodeComponent(contactId)}/messages'),
            headers: _headers(jsonBody: true),
            body: jsonEncode(<String, dynamic>{'content': content.trim()}),
          )
          .timeout(const Duration(seconds: 30));
      _captureTokenRenewal(res);
      final body = _decodeJsonMap(res.body);
      return ApiResult(ok: (res.statusCode == 200 || res.statusCode == 202) && body['ok'] != false, statusCode: res.statusCode, data: body, error: (body['error'] ?? '').toString());
    } catch (e) {
      return ApiResult(ok: false, statusCode: 0, error: e.toString());
    }
  }

  Future<ApiResult<List<Map<String, dynamic>>>> fetchExternalBotMessages(String botId) async {
    final cleanId = botId.trim();
    if (_baseUrl.isEmpty || cleanId.isEmpty) {
      return const ApiResult(ok: false, statusCode: 0, error: 'Invalid bot');
    }
    try {
      final res = await _http
          .get(
            _uri('/api/ui/bots/${Uri.encodeComponent(cleanId)}/messages'),
            headers: _headers(),
          )
          .timeout(const Duration(seconds: 12));
      _captureTokenRenewal(res);
      final body = _decodeJsonMap(res.body);
      if (res.statusCode == 200 && body['ok'] != false) {
        final raw = body['messages'];
        final list = raw is List
            ? raw.whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList(growable: false)
            : const <Map<String, dynamic>>[];
        return ApiResult(ok: true, statusCode: 200, data: list);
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

  Future<ApiResult<Map<String, dynamic>>> sendExternalBotMessage({
    required String botId,
    required String content,
    required String deliveryId,
    String cwd = '',
  }) async {
    final cleanId = botId.trim();
    if (_baseUrl.isEmpty || cleanId.isEmpty) {
      return const ApiResult(ok: false, statusCode: 0, error: 'Invalid bot');
    }
    try {
      final res = await _http
          .post(
            _uri('/api/ui/bots/${Uri.encodeComponent(cleanId)}/messages'),
            headers: _headers(jsonBody: true),
            body: jsonEncode(<String, dynamic>{
              'content': content,
              'deliveryId': deliveryId,
              if (cwd.trim().isNotEmpty) 'cwd': cwd.trim(),
            }),
          )
          .timeout(const Duration(seconds: 25));
      _captureTokenRenewal(res);
      final body = _decodeJsonMap(res.body);
      final inboxStatus = (body['inboxStatus'] ?? '').toString().toLowerCase();
      final persisted = res.statusCode == 200 &&
          (body['ok'] != false ||
              body['persisted'] == true ||
              ((body['deliveryId'] ?? '').toString().isNotEmpty &&
                  body['engine'] == 'external' &&
                  body['wakeOk'] == false &&
                  const <String>{'queued', 'waking', 'claimed', 'running', 'done'}.contains(inboxStatus)));
      return ApiResult(
        ok: persisted,
        statusCode: res.statusCode,
        data: body,
        error: persisted ? '' : (body['error'] ?? 'HTTP ${res.statusCode}').toString(),
      );
    } catch (e) {
      return ApiResult(ok: false, statusCode: 0, error: e.toString());
    }
  }

  Future<ApiResult<Map<String, dynamic>>> createBotSession({
    required String botId,
    required String content,
    required String deliveryId,
    String cwd = '',
  }) async {
    final cleanId = botId.trim();
    if (_baseUrl.isEmpty || cleanId.isEmpty) {
      return const ApiResult(ok: false, statusCode: 0, error: 'Invalid bot');
    }
    try {
      final res = await _http
          .post(
            _uri('/api/ui/bots/${Uri.encodeComponent(cleanId)}/session'),
            headers: _headers(jsonBody: true),
            body: jsonEncode(<String, dynamic>{
              'content': content,
              'deliveryId': deliveryId,
              if (cwd.trim().isNotEmpty) 'cwd': cwd.trim(),
            }),
          )
          .timeout(const Duration(seconds: 25));
      _captureTokenRenewal(res);
      final body = _decodeJsonMap(res.body);
      return ApiResult(
        ok: (res.statusCode == 200 || res.statusCode == 202) && body['ok'] != false,
        statusCode: res.statusCode,
        data: body,
        error: (body['error'] ?? 'HTTP ${res.statusCode}').toString(),
      );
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

  Future<ApiResult<List<PendingQuestion>>> fetchPendingQuestions({int limit = 50}) async {
    try {
      final res = await _http
          .get(_uri('/api/ui/questions', <String, String>{'limit': '$limit'}), headers: _headers())
          .timeout(const Duration(seconds: 10));
      _captureTokenRenewal(res);
      final body = _decodeJsonMap(res.body);
      if (res.statusCode == 200 && body['ok'] != false) {
        final raw = body['questions'];
        final list = raw is List
            ? raw
                .whereType<Map>()
                .map((e) => PendingQuestion.fromJson(Map<String, dynamic>.from(e)))
                .toList(growable: false)
            : const <PendingQuestion>[];
        return ApiResult(ok: true, statusCode: 200, data: list);
      }
      return ApiResult(ok: false, statusCode: res.statusCode, error: (body['error'] ?? '').toString());
    } catch (e) {
      return ApiResult(ok: false, statusCode: 0, error: e.toString());
    }
  }

  Future<ApiResult<void>> answerQuestion(String questionId, {List<String>? selectedOptions, String? freeText}) async {
    try {
      final res = await _http
          .post(
            _uri('/api/ui/questions/${Uri.encodeComponent(questionId)}/answer'),
            headers: _headers(jsonBody: true),
            body: jsonEncode(<String, dynamic>{
              'selectedOptions': ?selectedOptions,
              if (freeText != null && freeText.trim().isNotEmpty) 'freeText': freeText.trim(),
            }),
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

  Future<ApiResult<Map<String, dynamic>>> fetchWorkspaceFile(
    String path, {
    String cwd = '',
    int line = 0,
    int startLine = 0,
    int endLine = 0,
    int maxLines = 320,
    bool full = false,
  }) async {
    if (_baseUrl.isEmpty || path.trim().isEmpty) {
      return const ApiResult(ok: false, statusCode: 0, error: 'Invalid path');
    }
    final sw = Stopwatch()..start();
    try {
      final q = <String, String>{
        'path': path.trim(),
        if (cwd.trim().isNotEmpty) 'cwd': cwd.trim(),
        if (line > 0) 'line': '$line',
        if (startLine > 0) 'startLine': '$startLine',
        if (endLine > 0) 'endLine': '$endLine',
        if (maxLines > 0) 'maxLines': '$maxLines',
        if (full) 'full': '1',
      };
      final res = await _http
          .get(_uri('/api/ui/workspace/file', q), headers: _headers())
          .timeout(const Duration(seconds: 15));
      sw.stop();
      _captureTokenRenewal(res);
      final body = _decodeJsonMap(res.body);
      return ApiResult(
        ok: res.statusCode == 200 && body['ok'] != false,
        statusCode: res.statusCode,
        data: body,
        rawJson: res.body,
        error: (body['error'] ?? '').toString(),
        networkMs: sw.elapsedMilliseconds,
        bytes: res.bodyBytes.length,
      );
    } catch (e) {
      sw.stop();
      return ApiResult(ok: false, statusCode: 0, error: e.toString(), networkMs: sw.elapsedMilliseconds);
    }
  }

  Future<ApiResult<List<Map<String, dynamic>>>> fetchBotShareDeliveries(String botId) async {
    if (_baseUrl.isEmpty || botId.trim().isEmpty) {
      return const ApiResult(ok: false, statusCode: 0, error: 'Invalid bot');
    }
    try {
      final res = await _http
          .get(_uri('/api/ui/bots/${Uri.encodeComponent(botId.trim())}/session'), headers: _headers())
          .timeout(const Duration(seconds: 10));
      _captureTokenRenewal(res);
      final body = _decodeJsonMap(res.body);
      if (res.statusCode == 200) {
        final raw = body['shareDeliveries'];
        final list = raw is List
            ? raw.whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList(growable: false)
            : const <Map<String, dynamic>>[];
        return ApiResult(ok: true, statusCode: 200, data: list);
      }
      return ApiResult(ok: false, statusCode: res.statusCode, error: (body['error'] ?? '').toString());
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

  Future<ApiResult<void>> saveUiPreferences(Map<String, dynamic> patch) async {
    try {
      final res = await _http
          .post(
            _uri('/api/ui/preferences'),
            headers: _headers(jsonBody: true),
            body: jsonEncode(patch),
          )
          .timeout(const Duration(seconds: 8));
      _captureTokenRenewal(res);
      if (res.statusCode == 200) {
        return ApiResult(ok: true, statusCode: res.statusCode);
      }
      final body = _decodeJsonMap(res.body);
      return ApiResult(
        ok: false,
        statusCode: res.statusCode,
        error: (body['error'] ?? 'HTTP ${res.statusCode}').toString(),
      );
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
