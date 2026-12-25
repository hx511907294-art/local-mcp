import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:path_provider/path_provider.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../models/device_profile.dart';
import 'native_host.dart';

/// Persists device connections, UI preferences, and instant-boot disk snapshots
/// (bootstrap list + top 5 session details) for zero-blank-frame cold starts.
/// On Android, seamlessly hydrates and mirrors with legacy encrypted
/// `SecureDeviceStore` (`localmcp_devices_v1.enc`) so upgrades never lose devices.
class DeviceStore {
  static const String _kDevices = 'lmcp_flutter_devices_v1';
  static const String _kActiveId = 'lmcp_flutter_active_device_v1';
  static const String _kTheme = 'lmcp_flutter_theme_v1';
  static const String _kLocale = 'lmcp_flutter_locale_v1';
  static const String _kSessionView = 'lmcp_flutter_session_view_v1';
  static const String _kNotifMode = 'lmcp_flutter_notif_mode_v1';
  static const int _maxDiskDetails = 12;

  SharedPreferences? _prefs;
  Directory? _cacheDir;

  Future<void> init() async {
    _prefs ??= await SharedPreferences.getInstance();
    try {
      final support = await getApplicationSupportDirectory();
      final dir = Directory('${support.path}/lmcp_cache');
      if (!await dir.exists()) await dir.create(recursive: true);
      _cacheDir = dir;
    } catch (_) {}
    await _hydrateFromNativeStore();
  }

  Future<void> _hydrateFromNativeStore() async {
    if (!NativeHostBridge.isSupported) return;
    try {
      final rawList = await NativeHostBridge.listNativeDevicesJson();
      final nativeDevices = parseNativeDevicesJson(rawList);
      if (nativeDevices.isEmpty) return;

      final merged = List<DeviceProfile>.from(listDevices());
      var changed = false;
      for (final nd in nativeDevices) {
        final idx = merged.indexWhere(
          (d) =>
              (nd.deviceId.isNotEmpty && d.deviceId == nd.deviceId) ||
              d.id == nd.id ||
              d.origin == nd.origin,
        );
        if (idx < 0) {
          merged.add(nd);
          changed = true;
        } else {
          final existing = merged[idx];
          if ((existing.token.isEmpty && nd.token.isNotEmpty) ||
              (existing.peerToken.isEmpty && nd.peerToken.isNotEmpty) ||
              (existing.publicUrl.isEmpty && nd.publicUrl.isNotEmpty)) {
            merged[idx] = existing.copyWith(
              token: existing.token.isNotEmpty ? existing.token : nd.token,
              peerToken: existing.peerToken.isNotEmpty ? existing.peerToken : nd.peerToken,
              publicUrl: existing.publicUrl.isNotEmpty ? existing.publicUrl : nd.publicUrl,
              lanCandidates: existing.lanCandidates.isNotEmpty ? existing.lanCandidates : nd.lanCandidates,
            );
            changed = true;
          }
        }
      }
      if (changed) {
        merged.sort((a, b) => b.lastActiveAt.compareTo(a.lastActiveAt));
        await _prefs?.setString(_kDevices, jsonEncode(merged.map((e) => e.toJson()).toList()));
      }
      if (activeDeviceId.isEmpty) {
        final rawActive = await NativeHostBridge.getActiveNativeDeviceJson();
        if (rawActive.trim().isNotEmpty) {
          final decoded = jsonDecode(rawActive);
          if (decoded is Map) {
            final active = DeviceProfile.fromJson(Map<String, dynamic>.from(decoded));
            if (active.id.isNotEmpty) {
              await _prefs?.setString(_kActiveId, active.id);
            }
          }
        }
      }
    } catch (_) {}
  }

  static List<DeviceProfile> parseNativeDevicesJson(String rawJson) {
    if (rawJson.trim().isEmpty) return const <DeviceProfile>[];
    try {
      final decoded = jsonDecode(rawJson);
      if (decoded is List) {
        return decoded
            .whereType<Map>()
            .map((e) => DeviceProfile.fromJson(Map<String, dynamic>.from(e)))
            .where((d) => d.origin.isNotEmpty)
            .toList(growable: false);
      }
    } catch (_) {}
    return const <DeviceProfile>[];
  }

  List<DeviceProfile> listDevices() {
    final raw = _prefs?.getString(_kDevices) ?? '';
    if (raw.isEmpty) return const <DeviceProfile>[];
    try {
      final decoded = jsonDecode(raw);
      if (decoded is List) {
        return decoded
            .whereType<Map>()
            .map((e) => DeviceProfile.fromJson(Map<String, dynamic>.from(e)))
            .where((d) => d.origin.isNotEmpty)
            .toList(growable: false);
      }
    } catch (_) {}
    return const <DeviceProfile>[];
  }

  String get activeDeviceId => _prefs?.getString(_kActiveId) ?? '';

  DeviceProfile? getActiveDevice() {
    final list = listDevices();
    if (list.isEmpty) return null;
    final id = activeDeviceId;
    if (id.isNotEmpty) {
      for (final d in list) {
        if (d.id == id || d.deviceId == id) return d;
      }
    }
    return list.first;
  }

  Future<DeviceProfile> upsertDevice(DeviceProfile profile, {bool setActive = true}) async {
    final list = List<DeviceProfile>.from(listDevices());
    final idx = list.indexWhere(
      (d) =>
          (profile.deviceId.isNotEmpty && d.deviceId == profile.deviceId) ||
          d.id == profile.id ||
          d.origin == profile.origin,
    );
    final updated = profile.copyWith(lastActiveAt: DateTime.now().millisecondsSinceEpoch);
    if (idx >= 0) {
      list[idx] = updated;
    } else {
      list.insert(0, updated);
    }
    await _prefs?.setString(_kDevices, jsonEncode(list.map((e) => e.toJson()).toList()));
    if (setActive) {
      await _prefs?.setString(_kActiveId, updated.id);
    }
    unawaited(
      NativeHostBridge.upsertNativeDevice(
        jsonEncode(updated.toNativeRecordJson()),
        setActive: setActive,
      ),
    );
    return updated;
  }

  Future<void> selectDevice(String id) async {
    await _prefs?.setString(_kActiveId, id);
    final target = listDevices().where((d) => d.id == id || d.deviceId == id).firstOrNull;
    unawaited(
      NativeHostBridge.selectNativeDevice(
        target?.deviceId.isNotEmpty == true ? target!.deviceId : id,
        preferredOrigin: target?.origin ?? '',
      ),
    );
  }

  Future<void> removeDevice(String id) async {
    final target = listDevices().where((d) => d.id == id).firstOrNull;
    final list = listDevices().where((d) => d.id != id).toList(growable: false);
    await _prefs?.setString(_kDevices, jsonEncode(list.map((e) => e.toJson()).toList()));
    if (activeDeviceId == id) {
      await _prefs?.setString(_kActiveId, list.isNotEmpty ? list.first.id : '');
    }
    unawaited(
      NativeHostBridge.removeNativeDevice(
        target?.deviceId.isNotEmpty == true ? target!.deviceId : id,
      ),
    );
  }

  String _safeKey(String raw) => raw.replaceAll(RegExp(r'[^a-zA-Z0-9_-]'), '_');

  Future<void> saveBootstrapSnapshot(String deviceId, String rawJson) async {
    final dir = _cacheDir;
    if (dir == null || rawJson.isEmpty) return;
    try {
      final f = File('${dir.path}/boot_${_safeKey(deviceId)}.json');
      final tmp = File('${f.path}.tmp');
      await tmp.writeAsString(rawJson, flush: true);
      await tmp.rename(f.path);
    } catch (_) {}
  }

  Future<String?> loadBootstrapSnapshot(String deviceId) async {
    final dir = _cacheDir;
    if (dir == null) return null;
    try {
      final f = File('${dir.path}/boot_${_safeKey(deviceId)}.json');
      if (await f.exists()) return await f.readAsString();
    } catch (_) {}
    return null;
  }

  Future<void> saveDetailSnapshot(String deviceId, String sessionId, String rawJson) async {
    final dir = _cacheDir;
    if (dir == null || rawJson.isEmpty) return;
    try {
      final f = File('${dir.path}/det_${_safeKey(deviceId)}_${_safeKey(sessionId)}.json');
      final tmp = File('${f.path}.tmp');
      await tmp.writeAsString(rawJson, flush: true);
      await tmp.rename(f.path);
      // Evict oldest details beyond cap
      final prefix = 'det_${_safeKey(deviceId)}_';
      final files = await dir
          .list()
          .where((e) => e is File && e.path.split(Platform.pathSeparator).last.startsWith(prefix))
          .cast<File>()
          .toList();
      if (files.length > _maxDiskDetails) {
        files.sort((a, b) => a.lastModifiedSync().compareTo(b.lastModifiedSync()));
        for (var i = 0; i < files.length - _maxDiskDetails; i++) {
          await files[i].delete();
        }
      }
    } catch (_) {}
  }

  Future<String?> loadDetailSnapshot(String deviceId, String sessionId) async {
    final dir = _cacheDir;
    if (dir == null) return null;
    try {
      final f = File('${dir.path}/det_${_safeKey(deviceId)}_${_safeKey(sessionId)}.json');
      if (await f.exists()) return await f.readAsString();
    } catch (_) {}
    return null;
  }

  String get themeModePref => _prefs?.getString(_kTheme) ?? 'auto';
  Future<void> setThemeModePref(String mode) async {
    await _prefs?.setString(_kTheme, mode);
  }

  String get localePref => _prefs?.getString(_kLocale) ?? 'auto';
  Future<void> setLocalePref(String code) async {
    await _prefs?.setString(_kLocale, code);
  }

  String get sessionViewPref => _prefs?.getString(_kSessionView) ?? 'projects';
  Future<void> setSessionViewPref(String view) async {
    await _prefs?.setString(_kSessionView, view);
  }

  String get notificationModePref => _prefs?.getString(_kNotifMode) ?? 'action_only';
  Future<void> setNotificationModePref(String mode) async {
    final clean = (mode == 'all' || mode == 'off') ? mode : 'action_only';
    await _prefs?.setString(_kNotifMode, clean);
  }
}
