import 'dart:convert';
import 'dart:io';

import 'package:flutter/services.dart';

class NearbyLanPeer {
  const NearbyLanPeer({
    required this.deviceId,
    required this.displayName,
    required this.hostname,
    required this.platform,
    required this.address,
    required this.httpPort,
    required this.lanUrl,
    required this.publicUrl,
    required this.lastSeenAt,
  });

  final String deviceId;
  final String displayName;
  final String hostname;
  final String platform;
  final String address;
  final int httpPort;
  final String lanUrl;
  final String publicUrl;
  final int lastSeenAt;

  String get preferredEndpoint => lanUrl.isNotEmpty ? lanUrl : publicUrl;

  static NearbyLanPeer fromJson(Map<String, dynamic> json) {
    return NearbyLanPeer(
      deviceId: (json['deviceId'] ?? '').toString(),
      displayName: (json['displayName'] ?? json['hostname'] ?? 'LocalMCP').toString(),
      hostname: (json['hostname'] ?? '').toString(),
      platform: (json['platform'] ?? '').toString(),
      address: (json['address'] ?? '').toString(),
      httpPort: (json['httpPort'] as num?)?.toInt() ?? 0,
      lanUrl: (json['lanUrl'] ?? '').toString(),
      publicUrl: (json['publicUrl'] ?? '').toString(),
      lastSeenAt: (json['lastSeenAt'] as num?)?.toInt() ?? 0,
    );
  }

  static List<NearbyLanPeer> parseList(String rawJson) {
    if (rawJson.trim().isEmpty) return const <NearbyLanPeer>[];
    try {
      final decoded = jsonDecode(rawJson);
      if (decoded is List) {
        return decoded
            .whereType<Map>()
            .map((e) => NearbyLanPeer.fromJson(Map<String, dynamic>.from(e)))
            .where((p) => p.preferredEndpoint.isNotEmpty)
            .toList(growable: false);
      }
    } catch (_) {}
    return const <NearbyLanPeer>[];
  }
}

class PhoneNodeStatus {
  const PhoneNodeStatus({
    this.running = false,
    this.enabled = false,
    this.paused = false,
    this.deviceId = '',
    this.deviceName = '',
    this.port = 0,
    this.lanIp = '',
    this.lanUrl = '',
    this.tunnelMode = 'none',
    this.permission = 'readonly',
    this.mcpUrl = '',
    this.authUrl = '',
    this.funnelReady = false,
    this.tsOnline = false,
    this.cfAuthorized = false,
    this.cfHostname = '',
    this.cfTokenSet = false,
    this.secretSet = false,
    this.accessibility = false,
    this.accessibilityConfigured = false,
    this.storageGranted = false,
    this.batteryIgnored = false,
    this.notificationsEnabled = false,
    this.shizukuInstalled = false,
    this.sensitiveGuardEnabled = true,
    this.showOverlayEnabled = true,
    this.passwordGuardEnabled = true,
    this.lastError = '',
  });

  final bool running;
  final bool enabled;
  final bool paused;
  final String deviceId;
  final String deviceName;
  final int port;
  final String lanIp;
  final String lanUrl;
  final String tunnelMode;
  final String permission;
  final String mcpUrl;
  final String authUrl;
  final bool funnelReady;
  final bool tsOnline;
  final bool cfAuthorized;
  final String cfHostname;
  final bool cfTokenSet;
  final bool secretSet;
  final bool accessibility;
  final bool accessibilityConfigured;
  final bool storageGranted;
  final bool batteryIgnored;
  final bool notificationsEnabled;
  final bool shizukuInstalled;
  final bool sensitiveGuardEnabled;
  final bool showOverlayEnabled;
  final bool passwordGuardEnabled;
  final String lastError;

  static PhoneNodeStatus fromJson(Map<String, dynamic> json) {
    return PhoneNodeStatus(
      running: json['running'] == true,
      enabled: json['enabled'] == true,
      paused: json['paused'] == true,
      deviceId: (json['deviceId'] ?? '').toString(),
      deviceName: (json['deviceName'] ?? '').toString(),
      port: (json['port'] as num?)?.toInt() ?? 0,
      lanIp: (json['lanIp'] ?? '').toString(),
      lanUrl: (json['lanUrl'] ?? '').toString(),
      tunnelMode: (json['tunnelMode'] ?? 'none').toString(),
      permission: (json['permission'] ?? 'readonly').toString(),
      mcpUrl: (json['mcpUrl'] ?? '').toString(),
      authUrl: (json['authUrl'] ?? '').toString(),
      funnelReady: json['funnelReady'] == true,
      tsOnline: json['tsOnline'] == true,
      cfAuthorized: json['cfAuthorized'] == true,
      cfHostname: (json['cfHostname'] ?? '').toString(),
      cfTokenSet: json['cfTokenSet'] == true,
      secretSet: json['secretSet'] == true,
      accessibility: json['accessibility'] == true,
      accessibilityConfigured: json['accessibilityConfigured'] == true,
      storageGranted: json['storageGranted'] == true,
      batteryIgnored: json['batteryIgnored'] == true,
      notificationsEnabled: json['notificationsEnabled'] == true,
      shizukuInstalled: json['shizukuInstalled'] == true,
      sensitiveGuardEnabled: json['sensitiveGuardEnabled'] != false,
      showOverlayEnabled: json['showOverlayEnabled'] != false,
      passwordGuardEnabled: json['passwordGuardEnabled'] != false,
      lastError: (json['lastError'] ?? '').toString(),
    );
  }

  static PhoneNodeStatus parseJson(String raw) {
    if (raw.trim().isEmpty) return const PhoneNodeStatus();
    try {
      final decoded = jsonDecode(raw);
      if (decoded is Map) {
        return PhoneNodeStatus.fromJson(Map<String, dynamic>.from(decoded));
      }
    } catch (_) {}
    return const PhoneNodeStatus();
  }
}

class AppVersionInfo {
  const AppVersionInfo({
    this.versionName = '0.3.1-flutter',
    this.versionCode = 30000,
    this.channel = 'preview',
    this.packageName = 'net.localmcp.mobile',
  });

  final String versionName;
  final int versionCode;
  final String channel;
  final String packageName;
}

class AppUpdateState {
  const AppUpdateState({
    this.status = 'idle',
    this.channel = 'preview',
    this.currentVersionName = '',
    this.latestVersionName = '',
    this.progress = 0,
    this.errorMessage = '',
    this.releasePage = '',
    this.summary = '',
  });

  final String status;
  final String channel;
  final String currentVersionName;
  final String latestVersionName;
  final int progress;
  final String errorMessage;
  final String releasePage;
  final String summary;

  bool get hasUpdate => status == 'available' || status == 'ready_to_install' || status == 'downloading';

  static AppUpdateState fromJson(Map<String, dynamic> json) {
    return AppUpdateState(
      status: (json['status'] ?? 'idle').toString(),
      channel: (json['channel'] ?? 'preview').toString(),
      currentVersionName: (json['currentVersionName'] ?? '').toString(),
      latestVersionName: (json['latestVersionName'] ?? '').toString(),
      progress: (json['progress'] as num?)?.toInt() ?? 0,
      errorMessage: (json['errorMessage'] ?? '').toString(),
      releasePage: (json['releasePage'] ?? '').toString(),
      summary: (json['summary'] ?? '').toString(),
    );
  }

  static AppUpdateState parseJson(String raw) {
    if (raw.trim().isEmpty) return const AppUpdateState();
    try {
      final decoded = jsonDecode(raw);
      if (decoded is Map) {
        return AppUpdateState.fromJson(Map<String, dynamic>.from(decoded));
      }
    } catch (_) {}
    return const AppUpdateState();
  }
}

/// Safe typed wrapper around Android `MethodChannel("net.localmcp.mobile/host")`.
/// Gracefully returns no-op defaults on non-Android hosts and widget tests.
class NativeHostBridge {
  static const MethodChannel channel = MethodChannel('net.localmcp.mobile/host');

  static bool get isSupported {
    try {
      return Platform.isAndroid;
    } catch (_) {
      return false;
    }
  }

  static Future<String> listNativeDevicesJson() async {
    if (!isSupported) return '[]';
    try {
      return (await channel.invokeMethod<String>('listNativeDevicesJson')) ?? '[]';
    } catch (_) {
      return '[]';
    }
  }

  static Future<String> getActiveNativeDeviceJson() async {
    if (!isSupported) return '';
    try {
      return (await channel.invokeMethod<String>('getActiveNativeDeviceJson')) ?? '';
    } catch (_) {
      return '';
    }
  }

  static Future<bool> upsertNativeDevice(String recordJson, {bool setActive = false}) async {
    if (!isSupported) return false;
    try {
      return (await channel.invokeMethod<bool>('upsertNativeDevice', <String, dynamic>{
            'recordJson': recordJson,
            'setActive': setActive,
          })) ??
          false;
    } catch (_) {
      return false;
    }
  }

  static Future<bool> selectNativeDevice(String deviceId, {String preferredOrigin = ''}) async {
    if (!isSupported) return false;
    try {
      return (await channel.invokeMethod<bool>('selectNativeDevice', <String, dynamic>{
            'deviceId': deviceId,
            'preferredOrigin': preferredOrigin,
          })) ??
          false;
    } catch (_) {
      return false;
    }
  }

  static Future<bool> removeNativeDevice(String deviceId) async {
    if (!isSupported) return false;
    try {
      return (await channel.invokeMethod<bool>('removeNativeDevice', <String, dynamic>{
            'deviceId': deviceId,
          })) ??
          false;
    } catch (_) {
      return false;
    }
  }

  static Future<String> startQrScan() async {
    if (!isSupported) return '';
    try {
      return (await channel.invokeMethod<String>('startQrScan')) ?? '';
    } catch (_) {
      return '';
    }
  }

  static Future<void> startLanDiscovery() async {
    if (!isSupported) return;
    try {
      await channel.invokeMethod<bool>('startLanDiscovery');
    } catch (_) {}
  }

  static Future<void> stopLanDiscovery() async {
    if (!isSupported) return;
    try {
      await channel.invokeMethod<bool>('stopLanDiscovery');
    } catch (_) {}
  }

  static Future<List<NearbyLanPeer>> getLanPeers() async {
    if (!isSupported) return const <NearbyLanPeer>[];
    try {
      final raw = (await channel.invokeMethod<String>('getLanPeersJson')) ?? '[]';
      return NearbyLanPeer.parseList(raw);
    } catch (_) {
      return const <NearbyLanPeer>[];
    }
  }

  static Future<PhoneNodeStatus> getStandaloneNodeStatus() async {
    if (!isSupported) return const PhoneNodeStatus();
    try {
      final raw = (await channel.invokeMethod<String>('getStandaloneNodeStatusJson')) ?? '';
      return PhoneNodeStatus.parseJson(raw);
    } catch (_) {
      return const PhoneNodeStatus();
    }
  }

  static Future<String> getDiagnosticsJson() async {
    if (!isSupported) return '{}';
    try {
      return (await channel.invokeMethod<String>('getDiagnosticsJson')) ?? '{}';
    } catch (_) {
      return '{}';
    }
  }

  static Future<String> getStandaloneNodeSecret() async {
    if (!isSupported) return '';
    try {
      return (await channel.invokeMethod<String>('getStandaloneNodeSecret')) ?? '';
    } catch (_) {
      return '';
    }
  }

  static Future<bool> rotateStandaloneNodeSecret() async {
    if (!isSupported) return false;
    try {
      return (await channel.invokeMethod<bool>('rotateStandaloneNodeSecret')) ?? false;
    } catch (_) {
      return false;
    }
  }

  static Future<bool> setStandaloneNodeEnabled(bool enabled, {String tunnelMode = ''}) async {
    if (!isSupported) return false;
    try {
      return (await channel.invokeMethod<bool>('setStandaloneNodeEnabled', <String, dynamic>{
            'enabled': enabled,
            'tunnelMode': tunnelMode,
          })) ??
          false;
    } catch (_) {
      return false;
    }
  }

  static Future<bool> setStandaloneNodePaused(bool paused) async {
    if (!isSupported) return false;
    try {
      return (await channel.invokeMethod<bool>('setStandaloneNodePaused', <String, dynamic>{
            'paused': paused,
          })) ??
          false;
    } catch (_) {
      return false;
    }
  }

  static Future<bool> setStandaloneNodeSensitiveGuard(bool enabled) async {
    if (!isSupported) return false;
    try {
      return (await channel.invokeMethod<bool>('setStandaloneNodeSensitiveGuard', <String, dynamic>{
            'enabled': enabled,
          })) ??
          false;
    } catch (_) {
      return false;
    }
  }

  static Future<bool> setStandaloneNodeShowOverlay(bool enabled) async {
    if (!isSupported) return false;
    try {
      return (await channel.invokeMethod<bool>('setStandaloneNodeShowOverlay', <String, dynamic>{
            'enabled': enabled,
          })) ??
          false;
    } catch (_) {
      return false;
    }
  }

  static Future<bool> setStandaloneNodePasswordGuard(bool enabled) async {
    if (!isSupported) return false;
    try {
      return (await channel.invokeMethod<bool>('setStandaloneNodePasswordGuard', <String, dynamic>{
            'enabled': enabled,
          })) ??
          false;
    } catch (_) {
      return false;
    }
  }

  static Future<bool> setStandaloneNodeTunnelMode(String tunnelMode) async {
    if (!isSupported) return false;
    try {
      return (await channel.invokeMethod<bool>('setStandaloneNodeTunnelMode', <String, dynamic>{
            'tunnelMode': tunnelMode,
          })) ??
          false;
    } catch (_) {
      return false;
    }
  }

  static Future<bool> setStandaloneNodePermission(String permission) async {
    if (!isSupported) return false;
    try {
      return (await channel.invokeMethod<bool>('setStandaloneNodePermission', <String, dynamic>{
            'permission': permission,
          })) ??
          false;
    } catch (_) {
      return false;
    }
  }

  static Future<bool> setStandaloneNodeCfConfig(String hostname, String token) async {
    if (!isSupported) return false;
    try {
      return (await channel.invokeMethod<bool>('setStandaloneNodeCfConfig', <String, dynamic>{
            'hostname': hostname,
            'token': token,
          })) ??
          false;
    } catch (_) {
      return false;
    }
  }

  static Future<bool> resetStandaloneNodeCfAuth() async {
    if (!isSupported) return false;
    try {
      return (await channel.invokeMethod<bool>('resetStandaloneNodeCfAuth')) ?? false;
    } catch (_) {
      return false;
    }
  }

  static Future<bool> openSystemSetting(String target) async {
    if (!isSupported) return false;
    try {
      return (await channel.invokeMethod<bool>('openSystemSetting', <String, dynamic>{
            'target': target,
          })) ??
          false;
    } catch (_) {
      return false;
    }
  }

  static Future<AppVersionInfo> getAppVersionInfo() async {
    if (!isSupported) return const AppVersionInfo();
    try {
      final raw = await channel.invokeMapMethod<String, dynamic>('getAppVersionInfo');
      if (raw == null) return const AppVersionInfo();
      return AppVersionInfo(
        versionName: (raw['versionName'] ?? '0.3.1-flutter').toString(),
        versionCode: (raw['versionCode'] as num?)?.toInt() ?? 30000,
        channel: (raw['channel'] ?? 'preview').toString(),
        packageName: (raw['packageName'] ?? 'net.localmcp.mobile').toString(),
      );
    } catch (_) {
      return const AppVersionInfo();
    }
  }

  static Future<AppUpdateState> getAppUpdateState() async {
    if (!isSupported) return const AppUpdateState();
    try {
      final raw = (await channel.invokeMethod<String>('getAppUpdateStateJson')) ?? '';
      return AppUpdateState.parseJson(raw);
    } catch (_) {
      return const AppUpdateState();
    }
  }

  static Future<String> setUpdateChannel(String updateChannel) async {
    if (!isSupported) return updateChannel;
    try {
      return (await channel.invokeMethod<String>('setUpdateChannel', <String, dynamic>{
            'channel': updateChannel,
          })) ??
          updateChannel;
    } catch (_) {
      return updateChannel;
    }
  }

  static Future<void> checkForAppUpdate({bool manual = true}) async {
    if (!isSupported) return;
    try {
      await channel.invokeMethod<bool>('checkForAppUpdate', <String, dynamic>{'manual': manual});
    } catch (_) {}
  }

  static Future<void> startAppUpdate() async {
    if (!isSupported) return;
    try {
      await channel.invokeMethod<bool>('startAppUpdate');
    } catch (_) {}
  }

  static Future<void> dismissAppUpdate() async {
    if (!isSupported) return;
    try {
      await channel.invokeMethod<bool>('dismissAppUpdate');
    } catch (_) {}
  }

  static Future<void> setNotificationMode(String mode) async {
    if (!isSupported) return;
    try {
      await channel.invokeMethod<bool>('setNotificationMode', <String, dynamic>{
        'mode': mode,
      });
    } catch (_) {}
  }

  static Future<void> showTaskNotification({
    required String title,
    required String body,
    String sessionId = '',
    String kind = 'info',
  }) async {
    if (!isSupported) return;
    try {
      await channel.invokeMethod<bool>('showTaskNotification', <String, dynamic>{
        'title': title,
        'body': body,
        'sessionId': sessionId,
        'kind': kind,
      });
    } catch (_) {}
  }

  static Future<({bool ok, String path, String code, String error})> capturePhoto() async {
    if (!isSupported) {
      return (ok: false, path: '', code: 'UNSUPPORTED', error: 'Camera is only supported on mobile devices');
    }
    try {
      final raw = await channel.invokeMapMethod<String, dynamic>('capturePhoto');
      if (raw == null) {
        return (ok: false, path: '', code: 'EMPTY', error: 'Camera unavailable');
      }
      return (
        ok: raw['ok'] == true,
        path: (raw['path'] ?? '').toString(),
        code: (raw['code'] ?? '').toString(),
        error: (raw['error'] ?? '').toString(),
      );
    } catch (e) {
      return (ok: false, path: '', code: 'ERROR', error: e.toString());
    }
  }

  static Future<bool> openExternalUrl(String url) async {
    if (!isSupported) return false;
    try {
      return (await channel.invokeMethod<bool>('openExternalUrl', <String, dynamic>{
            'url': url,
          })) ??
          false;
    } catch (_) {
      return false;
    }
  }

  static Future<({bool ok, String fileName, String error})> downloadToDownloads({
    required String url,
    required String fileName,
    String token = '',
    String deviceId = '',
    String trustedOrigin = '',
  }) async {
    if (!isSupported) {
      return (ok: false, fileName: '', error: 'Download is only supported on Android');
    }
    try {
      final raw = await channel.invokeMapMethod<String, dynamic>('downloadToDownloads', <String, dynamic>{
        'url': url,
        'fileName': fileName,
        'token': token,
        'deviceId': deviceId,
        'trustedOrigin': trustedOrigin,
      });
      if (raw == null) {
        return (ok: false, fileName: '', error: 'Download failed');
      }
      return (
        ok: raw['ok'] == true,
        fileName: (raw['fileName'] ?? fileName).toString(),
        error: (raw['error'] ?? '').toString(),
      );
    } catch (e) {
      return (ok: false, fileName: '', error: e.toString());
    }
  }
}
