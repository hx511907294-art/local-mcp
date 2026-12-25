/// Strict endpoint policy & multi-device profile matching android/EndpointPolicy.kt.
/// Enforces HTTPS on all public origins; allows HTTP only for loopback & RFC1918 LAN.
class EndpointPolicy {
  static const List<String> allowedExternalAuthHosts = <String>[
    'tailscale.com',
    'login.tailscale.com',
    'dash.cloudflare.com',
  ];

  static bool isLoopbackHost(String rawHost) {
    final host = rawHost.trim().toLowerCase().replaceAll(RegExp(r'^\[|\]$'), '');
    if (host.isEmpty) return false;
    if (host == 'localhost' || host.endsWith('.localhost')) return true;
    if (host == '::1' || host == '0:0:0:0:0:0:0:1') return true;
    if (host == '10.0.2.2') return true; // Android emulator host loopback alias
    return RegExp(r'^127(?:\.\d{1,3}){3}$').hasMatch(host);
  }

  static bool isPrivateLanHost(String rawHost) {
    final host = rawHost.trim().toLowerCase().replaceAll(RegExp(r'^\[|\]$'), '');
    if (host.isEmpty || isLoopbackHost(host)) return false;
    if (host.endsWith('.local') || host.endsWith('.lan')) return true;
    final m = RegExp(r'^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$').firstMatch(host);
    if (m == null) return false;
    final a = int.tryParse(m.group(1)!) ?? -1;
    final b = int.tryParse(m.group(2)!) ?? -1;
    final c = int.tryParse(m.group(3)!) ?? -1;
    final d = int.tryParse(m.group(4)!) ?? -1;
    if (a < 0 || a > 255 || b < 0 || b > 255 || c < 0 || c > 255 || d < 0 || d > 255) {
      return false;
    }
    if (a == 10) return true;
    if (a == 192 && b == 168) return true;
    if (a == 172 && b >= 16 && b <= 31) return true;
    if (a == 169 && b == 254) return true;
    return false;
  }

  static String? normalizeOrigin(String raw) {
    var trimmed = raw.trim();
    if (trimmed.isEmpty) return null;
    if (!RegExp(r'^https?://', caseSensitive: false).hasMatch(trimmed)) {
      final hostCandidate = trimmed.split('/').first.split(':').first;
      final scheme = (isLoopbackHost(hostCandidate) || isPrivateLanHost(hostCandidate))
          ? 'http'
          : 'https';
      trimmed = '$scheme://$trimmed';
    }
    final uri = Uri.tryParse(trimmed);
    if (uri == null || !uri.hasAuthority || uri.host.isEmpty) return null;
    final scheme = uri.scheme.toLowerCase();
    if (scheme != 'https' && scheme != 'http') return null;
    if (scheme == 'http' && !isLoopbackHost(uri.host) && !isPrivateLanHost(uri.host)) {
      return null; // Reject cleartext HTTP for public domains/IPs.
    }
    final portPart = uri.hasPort &&
            !((scheme == 'https' && uri.port == 443) || (scheme == 'http' && uri.port == 80))
        ? ':${uri.port}'
        : '';
    return '$scheme://${uri.host}$portPart';
  }

  static bool isSameOrigin(String rawUrl, String trustedOrigin) {
    final uri = Uri.tryParse(rawUrl.trim());
    final trusted = Uri.tryParse(trustedOrigin.trim());
    if (uri == null || trusted == null) return false;
    if (!uri.hasAuthority || uri.host.isEmpty || !trusted.hasAuthority || trusted.host.isEmpty) {
      return false;
    }
    final scheme = uri.scheme.toLowerCase();
    final trustedScheme = trusted.scheme.toLowerCase();
    if ((scheme != 'http' && scheme != 'https') ||
        (trustedScheme != 'http' && trustedScheme != 'https')) {
      return false;
    }
    return scheme == trustedScheme &&
        uri.host.toLowerCase() == trusted.host.toLowerCase() &&
        uri.port == trusted.port;
  }

  /// Resolves relative paths against [baseOrigin] while strictly rejecting
  /// unsafe schemes (`javascript:`, `file:`, `data:`, `intent:`) and
  /// protocol-relative (`//evil.com`) bypasses.
  static String? resolveSafeHttpUrl(String rawUrl, String baseOrigin) {
    final trimmed = rawUrl.trim();
    if (trimmed.isEmpty || trimmed.startsWith('//')) return null;
    final parsed = Uri.tryParse(trimmed);
    if (parsed == null) return null;
    if (parsed.hasScheme) {
      final scheme = parsed.scheme.toLowerCase();
      if ((scheme != 'http' && scheme != 'https') ||
          !parsed.hasAuthority ||
          parsed.host.isEmpty) {
        return null;
      }
      return parsed.toString();
    }
    final base = Uri.tryParse(baseOrigin.trim());
    if (base == null || !base.hasAuthority || base.host.isEmpty) return null;
    final baseScheme = base.scheme.toLowerCase();
    if (baseScheme != 'http' && baseScheme != 'https') return null;
    final resolved = base.resolveUri(parsed);
    final resScheme = resolved.scheme.toLowerCase();
    if ((resScheme != 'http' && resScheme != 'https') ||
        !resolved.hasAuthority ||
        resolved.host.isEmpty) {
      return null;
    }
    return resolved.toString();
  }

  static bool isAllowedWorkspaceWebViewUrl(String rawUrl, String trustedOrigin) {
    if (isSameOrigin(rawUrl, trustedOrigin)) return true;
    final uri = Uri.tryParse(rawUrl.trim());
    if (uri == null) return false;
    final host = uri.host.toLowerCase();
    for (final allowed in allowedExternalAuthHosts) {
      if (host == allowed || host.endsWith('.$allowed')) return uri.scheme.toLowerCase() == 'https';
    }
    return false;
  }

  static ParsedPairInput parsePairInput(String rawInput, {String manualKey = ''}) {
    final clean = rawInput.trim();
    String? origin;
    String key = manualKey.trim();
    String deviceId = '';
    String sessionId = '';
    String engine = '';

    final uri = Uri.tryParse(clean);
    if (uri != null && uri.scheme.toLowerCase() == 'localmcp') {
      final q = uri.queryParameters;
      final rawOrigin = q['origin'] ?? q['url'] ?? q['endpoint'] ?? '';
      origin = normalizeOrigin(rawOrigin);
      if (key.isEmpty) {
        key = (q['key'] ?? q['k'] ?? q['secret-key'] ?? q['token'] ?? '').trim();
      }
      deviceId = (q['deviceId'] ?? q['device'] ?? '').trim();
      sessionId = (q['sessionId'] ?? q['session'] ?? '').trim();
      engine = (q['engine'] ?? '').trim();
      return ParsedPairInput(
        origin: origin,
        secretOrToken: key,
        deviceId: deviceId,
        engine: engine,
        sessionId: sessionId,
      );
    }

    if (uri != null && (uri.scheme == 'http' || uri.scheme == 'https') && uri.host.isNotEmpty) {
      origin = normalizeOrigin(clean);
      if (key.isEmpty) {
        key = (uri.queryParameters['secret-key'] ??
                uri.queryParameters['key'] ??
                uri.queryParameters['k'] ??
                '')
            .trim();
      }
      if (key.isEmpty && uri.fragment.isNotEmpty) {
        final frag = uri.fragment;
        final m = RegExp(r'(?:^|&)(?:k|key|secret-key)=([^&]+)').firstMatch(frag);
        if (m != null) {
          key = Uri.decodeComponent(m.group(1)!).trim();
        }
      }
    } else {
      origin = normalizeOrigin(clean);
    }

    return ParsedPairInput(
      origin: origin,
      secretOrToken: key,
      deviceId: deviceId,
      engine: engine,
      sessionId: sessionId,
    );
  }
}

class ParsedPairInput {
  const ParsedPairInput({
    required this.origin,
    required this.secretOrToken,
    this.deviceId = '',
    this.engine = '',
    this.sessionId = '',
  });

  final String? origin;
  final String secretOrToken;
  final String deviceId;
  final String engine;
  final String sessionId;
}

class DeviceProfile {
  const DeviceProfile({
    required this.id,
    required this.origin,
    required this.alias,
    this.token = '',
    this.peerToken = '',
    this.publicUrl = '',
    this.lanCandidates = const <String>[],
    this.tokenExpiresAt = 0,
    this.deviceId = '',
    this.lastActiveAt = 0,
  });

  final String id;
  final String origin;
  final String alias;
  final String token;
  final String peerToken;
  final String publicUrl;
  final List<String> lanCandidates;
  final int tokenExpiresAt;
  final String deviceId;
  final int lastActiveAt;

  DeviceProfile copyWith({
    String? id,
    String? origin,
    String? alias,
    String? token,
    String? peerToken,
    String? publicUrl,
    List<String>? lanCandidates,
    int? tokenExpiresAt,
    String? deviceId,
    int? lastActiveAt,
  }) {
    return DeviceProfile(
      id: id ?? this.id,
      origin: origin ?? this.origin,
      alias: alias ?? this.alias,
      token: token ?? this.token,
      peerToken: peerToken ?? this.peerToken,
      publicUrl: publicUrl ?? this.publicUrl,
      lanCandidates: lanCandidates ?? this.lanCandidates,
      tokenExpiresAt: tokenExpiresAt ?? this.tokenExpiresAt,
      deviceId: deviceId ?? this.deviceId,
      lastActiveAt: lastActiveAt ?? this.lastActiveAt,
    );
  }

  Map<String, dynamic> toJson() => <String, dynamic>{
        'id': id,
        'origin': origin,
        'alias': alias,
        'token': token,
        'peerToken': peerToken,
        'publicUrl': publicUrl,
        'lanCandidates': lanCandidates,
        'tokenExpiresAt': tokenExpiresAt,
        'deviceId': deviceId,
        'lastActiveAt': lastActiveAt,
      };

  /// Format compatible with legacy Android `SecureDeviceStore.DeviceRecord`.
  Map<String, dynamic> toNativeRecordJson() => <String, dynamic>{
        'deviceId': deviceId.isNotEmpty ? deviceId : id,
        'alias': alias,
        'origin': origin,
        'publicUrl': publicUrl,
        'lanCandidates': lanCandidates,
        'token': token,
        'peerToken': peerToken,
        'lastActiveAt': lastActiveAt > 0 ? lastActiveAt : DateTime.now().millisecondsSinceEpoch,
      };

  static DeviceProfile fromJson(Map<String, dynamic> json) {
    final devId = (json['deviceId'] ?? json['id'] ?? '').toString();
    final id = (json['id'] ?? devId).toString();
    final rawLan = json['lanCandidates'];
    final lan = rawLan is List
        ? rawLan.map((e) => e.toString()).where((e) => e.isNotEmpty).toList(growable: false)
        : const <String>[];
    return DeviceProfile(
      id: id.isNotEmpty ? id : devId,
      origin: (json['origin'] ?? '').toString(),
      alias: (json['alias'] ?? 'LocalMCP').toString(),
      token: (json['token'] ?? '').toString(),
      peerToken: (json['peerToken'] ?? '').toString(),
      publicUrl: (json['publicUrl'] ?? '').toString(),
      lanCandidates: lan,
      tokenExpiresAt: (json['tokenExpiresAt'] as num?)?.toInt() ?? 0,
      deviceId: devId,
      lastActiveAt: (json['lastActiveAt'] as num?)?.toInt() ?? 0,
    );
  }
}
