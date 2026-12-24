import 'dart:convert';
import 'dart:ui';

import 'package:flutter/services.dart';

class AppCopy {
  AppCopy._(this.localeCode, this._data, this._fallback);

  final String localeCode;
  final Map<String, dynamic> _data;
  final Map<String, dynamic> _fallback;

  static const List<String> supportedLocales = <String>[
    'zh',
    'zh-Hant',
    'en',
    'ja',
    'es',
    'ko',
    'fr',
    'de',
    'pt',
  ];

  static const Map<String, String> nativeLocaleLabels = <String, String>{
    'auto': 'Auto',
    'zh': '简体中文',
    'zh-Hant': '繁體中文',
    'en': 'English',
    'ja': '日本語',
    'es': 'Español',
    'ko': '한국어',
    'fr': 'Français',
    'de': 'Deutsch',
    'pt': 'Português',
  };

  static final Map<String, Map<String, dynamic>> _cache = <String, Map<String, dynamic>>{};

  static String resolveLocaleCode(String pref, [Locale? systemLocale]) {
    final clean = pref.trim();
    if (clean.isNotEmpty && clean != 'auto' && supportedLocales.contains(clean)) {
      return clean;
    }
    final loc = systemLocale ?? PlatformDispatcher.instance.locale;
    final lang = loc.languageCode.toLowerCase();
    final script = (loc.scriptCode ?? '').toLowerCase();
    final country = (loc.countryCode ?? '').toUpperCase();
    if (lang == 'zh') {
      if (script == 'hant' || country == 'TW' || country == 'HK' || country == 'MO') {
        return 'zh-Hant';
      }
      return 'zh';
    }
    if (supportedLocales.contains(lang)) return lang;
    return 'en';
  }

  static Future<Map<String, dynamic>> _loadRaw(String code) async {
    final hit = _cache[code];
    if (hit != null) return hit;
    try {
      final raw = await rootBundle.loadString('assets/i18n/$code.json');
      final decoded = jsonDecode(raw);
      if (decoded is Map<String, dynamic>) {
        _cache[code] = decoded;
        return decoded;
      }
    } catch (_) {}
    return const <String, dynamic>{};
  }

  static Future<AppCopy> load(String pref, [Locale? systemLocale]) async {
    final resolved = resolveLocaleCode(pref, systemLocale);
    final fallbackCode = resolved == 'zh-Hant' ? 'zh' : 'en';
    final primary = await _loadRaw(resolved);
    final fallback = resolved == fallbackCode ? primary : await _loadRaw(fallbackCode);
    return AppCopy._(resolved, primary, fallback);
  }

  static AppCopy empty([String code = 'zh']) =>
      AppCopy._(code, const <String, dynamic>{}, const <String, dynamic>{});

  String text(String dotPath, [String defaultValue = '']) {
    final normalized = dotPath.startsWith('rooms.') ? 'workbench.$dotPath' : dotPath;
    final v = _lookup(_data, normalized) ??
        _lookup(_data, dotPath) ??
        _lookup(_fallback, normalized) ??
        _lookup(_fallback, dotPath);
    if (v is String && v.isNotEmpty) return v;
    return defaultValue;
  }

  String fmt(String dotPath, Map<String, Object> vars, [String defaultValue = '']) {
    var out = text(dotPath, defaultValue);
    vars.forEach((k, v) {
      out = out.replaceAll('{$k}', v.toString());
    });
    return out;
  }

  static dynamic _lookup(Map<String, dynamic> map, String dotPath) {
    dynamic cur = map;
    for (final part in dotPath.split('.')) {
      if (cur is Map<String, dynamic> && cur.containsKey(part)) {
        cur = cur[part];
      } else {
        return null;
      }
    }
    return cur;
  }

  // Convenience getters aligned with src/ui/copy.js
  String get tabMessages => text('rooms.tabMessages', '消息');
  String get tabContacts => text('rooms.tabContacts', '通讯录');
  String get tabConnect => text('rooms.tabConnect', '接入');
  String get tabMe => text('rooms.tabMe', '设置');

  String get searchPlaceholder => text('nav.searchPlaceholder', '搜索会话或文件夹...');
  String get newSession => text('nav.newSession', '新建会话');
  String get backToList => text('nav.backToList', '返回');
  String get refresh => text('nav.refresh', '刷新');
  String get logout => text('auth.logout', '退出登录');

  String get emptyTitle => text('session.emptyTitle', '暂无会话');
  String get untitled => text('session.untitled', '新会话');
  String get copyCode => text('session.copyCode', '复制代码');
  String get copyText => text('session.copyText', '复制');
  String get copied => text('session.copied', '已复制');
  String get sendPlaceholder => text('session.replyPlaceholder', text('session.sendPlaceholder', 'Message...'));
  String get stopBtn => text('session.stop', 'Stop');
  String get sendBtn => text('session.send', 'Send');
  String get thinkingTitle => text('session.thinkingTitle', '思考过程');
  String get processRunning => text('session.processRunning', '执行中');
  String get processCompleted => text('session.processCompleted', '已完成');
  String get processFailed => text('session.processFailed', '执行异常');
  String get loadOlder => text('session.loadOlder', '加载更早消息');

  String get workspaceBtn => text('workbench.toolsBtn', '工作区');
  String get connectCopyUrl => text('rooms.connectCopyUrlBtn', '复制地址');
  String get connectCopyKey => text('rooms.connectCopyKeyBtn', '复制访问密钥');
  String get connectAddComputer => text('rooms.connectAddComputerBtn', '添加电脑');
}
