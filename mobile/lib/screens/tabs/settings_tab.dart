import 'dart:async';

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter/services.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:material_ui/material_ui.dart';

import '../../l10n/app_copy.dart';
import '../../services/native_host.dart';
import '../../state/app_controller.dart';
import '../../theme/lmcp_theme.dart';
import '../../widgets/lmcp_widgets.dart';
import 'node_settings_screen.dart';

/// Settings (`me`) tab aligned 1:1 with `renderMobileMeTabMarkup` in
/// src/ui/public/mobile-tabs-module.js (Telegram-style compact grouped list).
class SettingsTab extends StatelessWidget {
  const SettingsTab({super.key, required this.controller});

  final AppController controller;

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    return ValueListenableBuilder<AppCopy>(
      valueListenable: controller.copy,
      builder: (context, copy, _) {
        return ValueListenableBuilder<SessionsViewState>(
          valueListenable: controller.sessionsState,
          builder: (context, st, _) {
            return ValueListenableBuilder<AppUpdateState>(
              valueListenable: controller.appUpdateState,
              builder: (context, upd, _) {
                final versionLabel = st.serverVersion.isNotEmpty
                    ? 'v${st.serverVersion.replaceFirst(RegExp(r'^v'), '')}'
                    : (NativeHostBridge.isSupported ? controller.appVersionInfo.value.versionName : '');
                final hasUpdate = upd.hasUpdate;

                return ListView(
                  padding: const EdgeInsets.fromLTRB(12, 12, 12, 24),
                  children: [
                    LmcpCard(
                      child: Column(
                        children: [
                          _SettingsRow(
                            icon: LucideIcons.slidersHorizontal,
                            label: copy.text('rooms.mePolicyTag', '协作与运行'),
                            trailingText: copy.text('rooms.meFullCapabilityTag', '默认放行'),
                            onTap: () => Navigator.of(context).push(
                              CupertinoPageRoute<void>(
                                builder: (_) => _RuntimeSettingsScreen(controller: controller),
                              ),
                            ),
                          ),
                          Divider(color: p.border, height: 1),
                          _SettingsRow(
                            icon: LucideIcons.fileText,
                            label: copy.text('rooms.meTempFilesRow', '临时文件'),
                            onTap: () => Navigator.of(context).push(
                              CupertinoPageRoute<void>(
                                builder: (_) => _TempFilesScreen(controller: controller),
                              ),
                            ),
                          ),
                          if (NativeHostBridge.isSupported) ...[
                            Divider(color: p.border, height: 1),
                            _SettingsRow(
                              icon: LucideIcons.shield,
                              label: copy.text('rooms.mePermsRow', '权限与安全'),
                              onTap: () => Navigator.of(context).push(
                                CupertinoPageRoute<void>(
                                  builder: (_) => NodeSettingsScreen(controller: controller),
                                ),
                              ),
                            ),
                          ],
                        ],
                      ),
                    ),
                    const SizedBox(height: 12),
                    LmcpCard(
                      child: Column(
                        children: [
                          _SettingsRow(
                            icon: LucideIcons.globe,
                            label: copy.text('rooms.meGeneralTag', 'General'),
                            onTap: () => Navigator.of(context).push(
                              CupertinoPageRoute<void>(
                                builder: (_) => _GeneralSettingsScreen(controller: controller),
                              ),
                            ),
                          ),
                          Divider(color: p.border, height: 1),
                          _SettingsRow(
                            icon: LucideIcons.download,
                            label: copy.text('rooms.meAboutTag', 'About LocalMCP'),
                            trailingText: hasUpdate && upd.latestVersionName.isNotEmpty
                                ? '→ ${upd.latestVersionName}'
                                : versionLabel,
                            highlightTrailing: hasUpdate,
                            onTap: () => Navigator.of(context).push(
                              CupertinoPageRoute<void>(
                                builder: (_) => _AboutScreen(controller: controller),
                              ),
                            ),
                          ),
                        ],
                      ),
                    ),
                    const SizedBox(height: 12),
                    LmcpCard(
                      child: _SettingsRow(
                        icon: LucideIcons.logOut,
                        label: copy.logout,
                        isDanger: true,
                        showChevron: false,
                        onTap: () {
                          final isZh = copy.localeCode.startsWith('zh');
                          showDialog<void>(
                            context: context,
                            builder: (ctx) => AlertDialog(
                              title: Text(isZh ? '断开当前连接？' : 'Disconnect server?'),
                              content: Text(
                                isZh
                                    ? '可仅断开连接并保留已保存设备，或同时移除设备凭证。'
                                    : 'Disconnect while keeping saved device credentials, or remove it permanently.',
                              ),
                              actions: [
                                TextButton(
                                  onPressed: () => Navigator.of(ctx).pop(),
                                  child: Text(isZh ? '取消' : 'Cancel'),
                                ),
                                TextButton(
                                  onPressed: () {
                                    Navigator.of(ctx).pop();
                                    controller.disconnectCurrent(removeSaved: false);
                                  },
                                  child: Text(isZh ? '仅断开' : 'Disconnect'),
                                ),
                                TextButton(
                                  onPressed: () {
                                    Navigator.of(ctx).pop();
                                    controller.disconnectCurrent(removeSaved: true);
                                  },
                                  child: Text(isZh ? '断开并移除' : 'Remove', style: TextStyle(color: p.err)),
                                ),
                              ],
                            ),
                          );
                        },
                      ),
                    ),
                  ],
                );
              },
            );
          },
        );
      },
    );
  }
}

class _SettingsSubScaffold extends StatelessWidget {
  const _SettingsSubScaffold({
    required this.parentLabel,
    required this.title,
    required this.body,
  });

  final String parentLabel;
  final String title;
  final Widget body;

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    return Scaffold(
      backgroundColor: p.bg,
      appBar: PreferredSize(
        preferredSize: const Size.fromHeight(48),
        child: Container(
          decoration: BoxDecoration(
            color: p.rail,
            border: Border(bottom: BorderSide(color: p.border, width: 1)),
          ),
          child: SafeArea(
            bottom: false,
            child: SizedBox(
              height: 48,
              child: Row(
                children: [
                  const SizedBox(width: 6),
                  InkWell(
                    onTap: () => Navigator.of(context).maybePop(),
                    borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
                    child: Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 8),
                      child: Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Icon(LucideIcons.chevronLeft, size: 18, color: p.fg),
                          const SizedBox(width: 4),
                          Text(parentLabel, style: TextStyle(fontSize: 13.5, color: p.muted)),
                          Padding(
                            padding: const EdgeInsets.symmetric(horizontal: 6),
                            child: Text('/', style: TextStyle(fontSize: 13.5, color: p.muted)),
                          ),
                          Text(
                            title,
                            style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: p.fg),
                          ),
                        ],
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
      body: body,
    );
  }
}

class _RuntimeSettingsScreen extends StatelessWidget {
  const _RuntimeSettingsScreen({required this.controller});

  final AppController controller;

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    return ValueListenableBuilder<AppCopy>(
      valueListenable: controller.copy,
      builder: (context, copy, _) {
        return _SettingsSubScaffold(
          parentLabel: copy.tabMe,
          title: copy.text('rooms.mePolicyTag', 'Collab & Runtime'),
          body: ListView(
            padding: const EdgeInsets.fromLTRB(12, 14, 12, 24),
            children: [
              LmcpCard(
                child: Column(
                  children: [
                    _SettingsRow(
                      icon: LucideIcons.monitor,
                      label: copy.text('workbench.peers.pairedDevicesSettingsRow', '已配对设备'),
                      trailingText: '${controller.savedDevices.value.isNotEmpty ? controller.savedDevices.value.length : 1}',
                      onTap: () {
                        Navigator.of(context).popUntil((r) => r.isFirst);
                        controller.activeTabIndex.value = 2;
                      },
                    ),
                    Divider(color: p.border, height: 1),
                    _SettingsRow(
                      icon: LucideIcons.zap,
                      label: copy.text('rooms.meAutomationRow', '自动化与待办'),
                      trailingText: controller.sessionsState.value.pendingQuestionCount > 0
                          ? '${controller.sessionsState.value.pendingQuestionCount}'
                          : '',
                      highlightTrailing: controller.sessionsState.value.pendingQuestionCount > 0,
                      onTap: () {
                        Navigator.of(context).popUntil((r) => r.isFirst);
                        controller.activeTabIndex.value = 0;
                        unawaited(controller.refreshPendingQuestions());
                      },
                    ),
                    Divider(color: p.border, height: 1),
                    _SettingsRow(
                      icon: LucideIcons.gauge,
                      label: copy.text('session.quotaBtn', '额度'),
                      onTap: () => controller.ensureQuotaLoaded(refresh: true),
                    ),
                  ],
                ),
              ),
              const SizedBox(height: 14),
              LmcpKickerLabel(copy.text('rooms.mePolicyRuntimeTitle', 'Session Runtime'), mono: false),
              const SizedBox(height: 8),
              LmcpCard(
                padding: const EdgeInsets.all(12),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    // Running Send Mode
                    Text(
                      copy.text('rooms.meRunningSendTag', 'Send While Replying'),
                      style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: p.fg),
                    ),
                    const SizedBox(height: 2),
                    Text(
                      copy.text('rooms.meRunningSendHint', 'Steer live or queue next'),
                      style: TextStyle(fontSize: 13, color: p.muted),
                    ),
                    const SizedBox(height: 8),
                    ValueListenableBuilder<String>(
                      valueListenable: controller.runningSendMode,
                      builder: (context, mode, _) => _SegmentedBar<String>(
                        value: mode,
                        options: <(String, String)>[
                          ('steer', copy.text('rooms.meRunningSendSteer', 'Steer Now')),
                          ('queue', copy.text('rooms.meRunningSendQueue', 'Queue')),
                        ],
                        onChanged: (v) => controller.setRunningSendMode(v),
                      ),
                    ),
                    const SizedBox(height: 16),
                    // Auto-Exit Idle Engine
                    Text(
                      copy.text('rooms.meIdleStopTag', 'Auto-Exit Idle Engine'),
                      style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: p.fg),
                    ),
                    const SizedBox(height: 2),
                    Text(
                      copy.text('rooms.meIdleStopHint', 'Frees RAM when idle'),
                      style: TextStyle(fontSize: 13, color: p.muted),
                    ),
                    const SizedBox(height: 8),
                    ValueListenableBuilder<int>(
                      valueListenable: controller.agentIdleStopMinutes,
                      builder: (context, mins, _) => _SegmentedBar<int>(
                        value: mins,
                        options: <(int, String)>[
                          (0, copy.text('rooms.meIdleStopOff', 'Off')),
                          (30, copy.text('rooms.meIdleStop30m', '30m')),
                          (60, copy.text('rooms.meIdleStop60m', '1h')),
                          (120, copy.text('rooms.meIdleStop120m', '2h')),
                        ],
                        onChanged: (v) => controller.setAgentIdleStopMinutes(v),
                      ),
                    ),
                    const SizedBox(height: 16),
                    // Bot Memory (botMemoryEnabled)
                    Text(
                      copy.text('rooms.meBotMemoryTag', 'Bot Memory'),
                      style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: p.fg),
                    ),
                    const SizedBox(height: 2),
                    Text(
                      copy.text('rooms.meBotMemoryHint', 'Injection & periodic consolidation'),
                      style: TextStyle(fontSize: 13, color: p.muted),
                    ),
                    const SizedBox(height: 8),
                    ValueListenableBuilder<bool>(
                      valueListenable: controller.botMemoryEnabled,
                      builder: (context, enabled, _) => _SegmentedBar<bool>(
                        value: enabled,
                        options: <(bool, String)>[
                          (true, copy.text('rooms.meBotMemoryOn', 'On')),
                          (false, copy.text('rooms.meBotMemoryOff', 'Off')),
                        ],
                        onChanged: (v) => controller.setBotMemoryEnabled(v),
                      ),
                    ),
                  ],
                ),
              ),
            ],
          ),
        );
      },
    );
  }
}

class _GeneralSettingsScreen extends StatelessWidget {
  const _GeneralSettingsScreen({required this.controller});

  final AppController controller;

  void _showLanguageSheet(BuildContext context, String current) {
    final p = context.lmcp;
    showModalBottomSheet<void>(
      context: context,
      backgroundColor: p.surface,
      shape: RoundedRectangleBorder(
        borderRadius: const BorderRadius.vertical(top: Radius.circular(LmcpTheme.radiusMd)),
        side: BorderSide(color: p.borderStrong),
      ),
      builder: (ctx) => SafeArea(
        child: ListView(
          shrinkWrap: true,
          children: [
            for (final entry in AppCopy.nativeLocaleLabels.entries)
              ListTile(
                title: Text(entry.value, style: TextStyle(fontSize: 14.5, color: p.fg)),
                trailing: current == entry.key ? Icon(LucideIcons.check, size: 16, color: p.gold) : null,
                onTap: () {
                  controller.setLocalePref(entry.key);
                  Navigator.of(ctx).pop();
                },
              ),
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    return ValueListenableBuilder<AppCopy>(
      valueListenable: controller.copy,
      builder: (context, copy, _) {
        return ValueListenableBuilder<String>(
          valueListenable: controller.themePref,
          builder: (context, themePref, _) {
            return ValueListenableBuilder<String>(
              valueListenable: controller.localePref,
              builder: (context, localePref, _) {
                return _SettingsSubScaffold(
                  parentLabel: copy.tabMe,
                  title: copy.text('rooms.meGeneralTag', 'General'),
                  body: ListView(
                    padding: const EdgeInsets.fromLTRB(12, 14, 12, 24),
                    children: [
                      LmcpCard(
                        child: Column(
                          children: [
                            Padding(
                              padding: const EdgeInsets.fromLTRB(12, 12, 12, 12),
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.stretch,
                                children: [
                                  Row(
                                    children: [
                                      Icon(
                                        themePref == 'light' ? LucideIcons.sun : LucideIcons.moon,
                                        size: 16,
                                        color: p.muted,
                                      ),
                                      const SizedBox(width: 10),
                                      Text(
                                        copy.text('rooms.meAppearanceTag', 'Appearance'),
                                        style: TextStyle(fontSize: 14.5, color: p.fg),
                                      ),
                                    ],
                                  ),
                                  const SizedBox(height: 10),
                                  _SegmentedBar<String>(
                                    value: themePref,
                                    options: <(String, String)>[
                                      ('auto', copy.text('rooms.meRouteAutoShort', 'Auto')),
                                      ('light', copy.localeCode.startsWith('zh') ? '极昼' : 'Light'),
                                      ('dark', copy.localeCode.startsWith('zh') ? '曜黑' : 'Dark'),
                                    ],
                                    onChanged: controller.setThemeModePref,
                                  ),
                                ],
                              ),
                            ),
                            Divider(color: p.border, height: 1),
                            _SettingsRow(
                              icon: LucideIcons.languages,
                              label: copy.text('rooms.meLanguageTag', '界面语言'),
                              trailingText: AppCopy.nativeLocaleLabels[localePref] ?? localePref,
                              onTap: () => _showLanguageSheet(context, localePref),
                            ),
                            Divider(color: p.border, height: 1),
                            Padding(
                              padding: const EdgeInsets.fromLTRB(12, 12, 12, 12),
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.stretch,
                                children: [
                                  Row(
                                    children: [
                                      Icon(LucideIcons.bell, size: 16, color: p.muted),
                                      const SizedBox(width: 10),
                                      Text(
                                        copy.localeCode.startsWith('zh') ? '通知提醒' : 'Notifications',
                                        style: TextStyle(fontSize: 14.5, color: p.fg),
                                      ),
                                    ],
                                  ),
                                  const SizedBox(height: 10),
                                  ValueListenableBuilder<String>(
                                    valueListenable: controller.notificationMode,
                                    builder: (context, nMode, _) => _SegmentedBar<String>(
                                      value: nMode,
                                      options: <(String, String)>[
                                        ('all', copy.localeCode.startsWith('zh') ? '全部' : 'All'),
                                        ('action_only', copy.localeCode.startsWith('zh') ? '仅待办' : 'Action'),
                                        ('off', copy.localeCode.startsWith('zh') ? '关闭' : 'Off'),
                                      ],
                                      onChanged: controller.setNotificationMode,
                                    ),
                                  ),
                                ],
                              ),
                            ),
                            Divider(color: p.border, height: 1),
                            ValueListenableBuilder<LinkStatusSnapshot>(
                              valueListenable: controller.linkStatus,
                              builder: (context, link, _) => _SettingsRow(
                                icon: LucideIcons.radio,
                                label: copy.text('rooms.meNetworkRow', '连接与网络'),
                                trailingText: link.rttMs > 0
                                    ? '${link.rttMs}ms'
                                    : (copy.localeCode.startsWith('zh') ? '测速' : 'Probe'),
                                onTap: () async {
                                  final rtt = await controller.probeLinkRtt();
                                  if (context.mounted && rtt != null) {
                                    ScaffoldMessenger.maybeOf(context)
                                      ?..hideCurrentSnackBar()
                                      ..showSnackBar(SnackBar(content: Text('RTT: ${rtt}ms')));
                                  }
                                },
                              ),
                            ),
                          ],
                        ),
                      ),
                    ],
                  ),
                );
              },
            );
          },
        );
      },
    );
  }
}

class _TempFilesScreen extends StatefulWidget {
  const _TempFilesScreen({required this.controller});

  final AppController controller;

  @override
  State<_TempFilesScreen> createState() => _TempFilesScreenState();
}

class _TempFilesScreenState extends State<_TempFilesScreen> {
  @override
  void initState() {
    super.initState();
    widget.controller.refreshTempFiles();
  }

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    final copy = widget.controller.copy.value;
    return _SettingsSubScaffold(
      parentLabel: copy.tabMe,
      title: copy.text('rooms.meTempFilesRow', '临时文件'),
      body: ValueListenableBuilder<List<Map<String, dynamic>>>(
        valueListenable: widget.controller.tempFiles,
        builder: (context, items, _) {
          return RefreshIndicator(
            color: p.gold,
            backgroundColor: p.surface,
            onRefresh: widget.controller.refreshTempFiles,
            child: ListView(
              physics: const AlwaysScrollableScrollPhysics(),
              padding: const EdgeInsets.fromLTRB(12, 14, 12, 24),
              children: [
                if (items.isEmpty)
                  LmcpDashedCard(
                    padding: const EdgeInsets.all(20),
                    child: Center(
                      child: Text(
                        copy.text('rooms.tempFilesEmpty', '暂无临时文件链接'),
                        style: TextStyle(fontSize: 13.5, color: p.muted),
                      ),
                    ),
                  )
                else
                  for (final it in items) ...[
                    LmcpCard(
                      padding: const EdgeInsets.all(12),
                      child: Row(
                        children: [
                          Icon(LucideIcons.fileText, size: 16, color: p.gold),
                          const SizedBox(width: 10),
                          Expanded(
                            child: Text(
                              (it['fileName'] ?? it['name'] ?? it['path'] ?? 'file').toString(),
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(fontSize: 14, color: p.fg),
                            ),
                          ),
                          TextButton(
                            onPressed: () async {
                              final sid = (it['shareId'] ?? it['id'] ?? '').toString();
                              if (sid.isNotEmpty) {
                                await widget.controller.api.revokeTempFile(sid);
                                await widget.controller.refreshTempFiles();
                              }
                            },
                            child: Text(
                              copy.localeCode.startsWith('zh') ? '撤销' : 'Revoke',
                              style: TextStyle(fontSize: 13, color: p.err),
                            ),
                          ),
                        ],
                      ),
                    ),
                    const SizedBox(height: 8),
                  ],
              ],
            ),
          );
        },
      ),
    );
  }
}

class _AboutScreen extends StatelessWidget {
  const _AboutScreen({required this.controller});

  final AppController controller;

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    return ValueListenableBuilder<AppCopy>(
      valueListenable: controller.copy,
      builder: (context, copy, _) {
        final srvVer = controller.sessionsState.value.serverVersion;
        return _SettingsSubScaffold(
          parentLabel: copy.tabMe,
          title: copy.text('rooms.meAboutTag', 'About LocalMCP'),
          body: ValueListenableBuilder<AppVersionInfo>(
            valueListenable: controller.appVersionInfo,
            builder: (context, ver, _) {
              return ValueListenableBuilder<AppUpdateState>(
                valueListenable: controller.appUpdateState,
                builder: (context, upd, _) {
                  final canInstall = upd.status == 'available' || upd.status == 'ready_to_install';
                  final displayVer = srvVer.isNotEmpty
                      ? 'v${srvVer.replaceFirst(RegExp(r'^v'), '')}'
                      : (ver.versionName.isNotEmpty ? ver.versionName : 'v0.3.0');
                  final statusText = upd.status == 'downloading'
                      ? '${upd.progress}%'
                      : (canInstall && upd.latestVersionName.isNotEmpty)
                          ? '→ ${upd.latestVersionName}'
                          : (upd.status == 'up_to_date'
                              ? copy.text('rooms.meUpToDate', 'Up to date')
                              : '');

                  return ListView(
                    padding: const EdgeInsets.fromLTRB(12, 14, 12, 24),
                    children: [
                      LmcpCard(
                        padding: const EdgeInsets.all(16),
                        child: Row(
                          children: [
                            const BrandLogo(size: 48, radius: LmcpTheme.radiusMd),
                            const SizedBox(width: 14),
                            Expanded(
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Text(
                                    'LocalMCP',
                                    style: LmcpTheme.displayStyle(fontSize: 18, color: p.fg),
                                  ),
                                  const SizedBox(height: 3),
                                  Text(
                                    '$displayVer · ${ver.channel.toUpperCase()}',
                                    style: LmcpTheme.monoStyle(fontSize: 13, color: p.muted),
                                  ),
                                ],
                              ),
                            ),
                          ],
                        ),
                      ),
                      const SizedBox(height: 12),
                      if (NativeHostBridge.isSupported) ...[
                        LmcpCard(
                          child: Column(
                            children: [
                              Padding(
                                padding: const EdgeInsets.fromLTRB(12, 10, 12, 10),
                                child: Row(
                                  children: [
                                    Icon(LucideIcons.gitBranch, size: 16, color: p.muted),
                                    const SizedBox(width: 10),
                                    Expanded(
                                      child: Text(
                                        copy.text('rooms.meChannelLabel', 'Channel'),
                                        style: TextStyle(fontSize: 14.5, color: p.fg),
                                      ),
                                    ),
                                    SizedBox(
                                      width: 156,
                                      child: _SegmentedBar<String>(
                                        value: ver.channel,
                                        options: const <(String, String)>[
                                          ('preview', 'Preview'),
                                          ('stable', 'Stable'),
                                        ],
                                        onChanged: controller.setUpdateChannel,
                                      ),
                                    ),
                                  ],
                                ),
                              ),
                              Divider(color: p.border, height: 1),
                              _SettingsRow(
                                icon: LucideIcons.download,
                                label: canInstall
                                    ? copy.text('rooms.meUpdateAvailable', 'Update Available')
                                    : copy.text('rooms.meCheckUpdate', 'Check for Updates'),
                                trailingText: statusText,
                                highlightTrailing: canInstall,
                                showChevron: false,
                                onTap: () {
                                  if (canInstall) {
                                    controller.startAppUpdate();
                                  } else {
                                    controller.checkForAppUpdate(manual: true);
                                  }
                                },
                              ),
                            ],
                          ),
                        ),
                        const SizedBox(height: 12),
                      ],
                      LmcpCard(
                        child: _SettingsRow(
                          icon: LucideIcons.copy,
                          label: copy.text('rooms.meCopyDiagnosticsTitle', 'Copy Diagnostics'),
                          showChevron: true,
                          onTap: () async {
                            final raw = NativeHostBridge.isSupported
                                ? await controller.getSanitizedDiagnosticsJson()
                                : '{"app":"LocalMCP","version":"$displayVer","theme":"${p.codeName}"}';
                            await Clipboard.setData(ClipboardData(text: raw));
                            if (context.mounted) {
                              ScaffoldMessenger.of(context)
                                ..hideCurrentSnackBar()
                                ..showSnackBar(SnackBar(content: Text(copy.copied)));
                            }
                          },
                        ),
                      ),
                    ],
                  );
                },
              );
            },
          ),
        );
      },
    );
  }
}

class _SettingsRow extends StatelessWidget {
  const _SettingsRow({
    required this.icon,
    required this.label,
    required this.onTap,
    this.trailingText = '',
    this.highlightTrailing = false,
    this.isDanger = false,
    this.showChevron = true,
  });

  final IconData icon;
  final String label;
  final VoidCallback onTap;
  final String trailingText;
  final bool highlightTrailing;
  final bool isDanger;
  final bool showChevron;

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    final fg = isDanger ? p.err : p.fg;
    final iconColor = isDanger ? p.err : p.muted;
    return InkWell(
      onTap: onTap,
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 13),
        child: Row(
          children: [
            Icon(icon, size: 16, color: iconColor),
            const SizedBox(width: 12),
            Expanded(
              child: Text(
                label,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(fontSize: 14.5, fontWeight: FontWeight.w500, color: fg),
              ),
            ),
            if (trailingText.isNotEmpty) ...[
              const SizedBox(width: 8),
              Text(
                trailingText,
                style: TextStyle(
                  fontSize: 13,
                  fontFamily: highlightTrailing ? LmcpTheme.monoFont : null,
                  fontWeight: highlightTrailing ? FontWeight.w600 : FontWeight.w400,
                  color: highlightTrailing ? p.gold : p.muted,
                ),
              ),
            ],
            if (showChevron) ...[
              const SizedBox(width: 4),
              Icon(LucideIcons.chevronRight, size: 15, color: p.muted),
            ],
          ],
        ),
      ),
    );
  }
}

class _SegmentedBar<T> extends StatelessWidget {
  const _SegmentedBar({
    required this.value,
    required this.options,
    required this.onChanged,
  });

  final T value;
  final List<(T, String)> options;
  final ValueChanged<T> onChanged;

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    return Container(
      decoration: BoxDecoration(
        color: p.bg,
        border: Border.all(color: p.borderStrong, width: 1),
        borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
      ),
      child: Row(
        children: [
          for (var i = 0; i < options.length; i++) ...[
            if (i > 0) Container(width: 1, height: 30, color: p.border),
            Expanded(
              child: InkWell(
                onTap: () => onChanged(options[i].$1),
                child: Container(
                  height: 30,
                  alignment: Alignment.center,
                  color: value == options[i].$1 ? p.gold : Colors.transparent,
                  padding: const EdgeInsets.symmetric(horizontal: 6),
                  child: Text(
                    options[i].$2,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(
                      fontSize: 13,
                      fontWeight: value == options[i].$1 ? FontWeight.w700 : FontWeight.w500,
                      color: value == options[i].$1 ? p.goldFg : p.muted,
                    ),
                  ),
                ),
              ),
            ),
          ],
        ],
      ),
    );
  }
}
