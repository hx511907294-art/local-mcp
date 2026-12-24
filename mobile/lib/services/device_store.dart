import 'dart:convert';

import 'package:shared_preferences/shared_preferences.dart';

import '../models/device_profile.dart';

/// Persists device connections & UI preferences.
/// Milestone 2 will back sensitive tokens with native SecureDeviceStore via MethodChannel
/// while preserving seamless migration from existing Android installs.
class DeviceStore {
  static const String _kDevices = 'lmcp_flutter_devices_v1';
  static const String _kActiveId = 'lmcp_flutter_active_device_v1';
  static const String _kTheme = 'lmcp_flutter_theme_v1';
  static const String _kLocale = 'lmcp_flutter_locale_v1';
  static const String _kSessionView = 'lmcp_flutter_session_view_v1';

  SharedPreferences? _prefs;

  Future<void> init() async {
    _prefs ??= await SharedPreferences.getInstance();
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
    return updated;
  }

  Future<void> selectDevice(String id) async {
    await _prefs?.setString(_kActiveId, id);
  }

  Future<void> removeDevice(String id) async {
    final list = listDevices().where((d) => d.id != id).toList(growable: false);
    await _prefs?.setString(_kDevices, jsonEncode(list.map((e) => e.toJson()).toList()));
    if (activeDeviceId == id) {
      await _prefs?.setString(_kActiveId, list.isNotEmpty ? list.first.id : '');
    }
  }

  String get themeModePref => _prefs?.getString(_kTheme) ?? 'auto';
  Future<void> setThemeModePref(String mode) async {
    await _prefs?.setString(_kTheme, mode);
  }

  String get localePref => _prefs?.getString(_kLocale) ?? 'auto';
  Future<void> setLocalePref(String code) async {
    await _prefs?.setString(_kLocale, code);
  }

  String get sessionViewPref => _prefs?.getString(_kSessionView) ?? 'recent';
  Future<void> setSessionViewPref(String view) async {
    await _prefs?.setString(_kSessionView, view);
  }
}
