import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:material_ui/material_ui.dart';

import '../../l10n/app_copy.dart';
import '../../services/native_host.dart';
import '../../state/app_controller.dart';
import '../../theme/lmcp_theme.dart';
import '../../widgets/lmcp_widgets.dart';
import '../../widgets/status_dot.dart';

/// Subview matching `nodeSubView` in src/ui/public/mobile-tabs-module.js:
/// - Control status (Pause / Resume)
/// - Access segmented control (Read-only / Full control)
/// - Safety & Visuals (3 default-ON guard switches with 9-locale copy)
/// - System Permissions (Accessibility, Battery, Notifications, All Files)
/// - ADB & Virtual Display (Optional: Shizuku, Wireless Debugging)
class NodeSettingsScreen extends StatelessWidget {
  const NodeSettingsScreen({super.key, required this.controller});

  final AppController controller;

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    return ValueListenableBuilder<AppCopy>(
      valueListenable: controller.copy,
      builder: (context, copy, _) {
        final parentLabel = copy.tabConnect;
        final subTitle = copy.text('rooms.nodePermStatusRow', 'Permissions & Status');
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
                              Text(
                                parentLabel,
                                style: TextStyle(fontSize: 13.5, fontWeight: FontWeight.w500, color: p.muted),
                              ),
                              Padding(
                                padding: const EdgeInsets.symmetric(horizontal: 6),
                                child: Text('/', style: TextStyle(fontSize: 13.5, color: p.muted)),
                              ),
                              Text(
                                subTitle,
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
          body: ValueListenableBuilder<PhoneNodeStatus>(
            valueListenable: controller.standaloneNode,
            builder: (context, node, _) {
              final isOnline = node.running && node.enabled && !node.paused;
              final controlDot = node.paused ? 'gold' : (isOnline ? 'ok' : 'muted');
              final controlText = node.paused
                  ? copy.text('rooms.nodeStatePaused', 'Paused')
                  : (node.enabled
                      ? copy.text('rooms.nodeControlActive', 'Active')
                      : copy.text('rooms.nodeStateOff', 'Off'));
              final a11yOffText = node.accessibilityConfigured
                  ? copy.text('rooms.nodeStatusUnbound', 'Enabled (unbound)')
                  : copy.text('rooms.nodeStatusNeedSetup', 'Enable');
              final needSetup = copy.text('rooms.nodeStatusNeedSetup', 'Enable');
              final statusOn = copy.text('rooms.nodeStatusOn', 'On');

              return ListView(
                padding: const EdgeInsets.fromLTRB(12, 14, 12, 24),
                children: [
                  LmcpKickerLabel(copy.text('rooms.nodeControlStateLabel', 'Control status'), mono: false),
                  const SizedBox(height: 6),
                  LmcpCard(
                    padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        Row(
                          children: [
                            StatusDot(status: controlDot, size: 8),
                            const SizedBox(width: 8),
                            Expanded(
                              child: Text(
                                controlText,
                                style: TextStyle(
                                  fontSize: 14.5,
                                  fontWeight: FontWeight.w600,
                                  color: node.paused ? p.warn : p.fg,
                                ),
                              ),
                            ),
                            if (node.paused)
                              ElevatedButton(
                                style: ElevatedButton.styleFrom(
                                  minimumSize: const Size(0, 32),
                                  padding: const EdgeInsets.symmetric(horizontal: 12),
                                ),
                                onPressed: () => controller.setStandaloneNodePaused(false),
                                child: Text(copy.text('rooms.nodeResumeBtn', 'Resume')),
                              )
                            else if (node.enabled)
                              OutlinedButton(
                                style: OutlinedButton.styleFrom(
                                  minimumSize: const Size(0, 32),
                                  padding: const EdgeInsets.symmetric(horizontal: 12),
                                ),
                                onPressed: () => controller.setStandaloneNodePaused(true),
                                child: Text(copy.text('rooms.nodePauseBtn', 'Pause')),
                              ),
                          ],
                        ),
                        if (node.paused) ...[
                          const SizedBox(height: 8),
                          Text(
                            copy.text(
                              'rooms.nodePausedBanner',
                              'Screen control is paused. Remote actions are blocked.',
                            ),
                            style: TextStyle(fontSize: 13, color: p.warn),
                          ),
                        ],
                      ],
                    ),
                  ),
                  const SizedBox(height: 16),
                  LmcpKickerLabel(copy.text('rooms.nodePermLabel', 'Access'), mono: false),
                  const SizedBox(height: 6),
                  LmcpCard(
                    padding: const EdgeInsets.all(10),
                    child: Container(
                      decoration: BoxDecoration(
                        color: p.bg,
                        border: Border.all(color: p.border, width: 1),
                        borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
                      ),
                      child: Row(
                        children: [
                          Expanded(
                            child: _SegOption(
                              label: copy.text('rooms.nodePermReadonly', 'Read-only'),
                              active: node.permission != 'readwrite',
                              onTap: () => controller.setStandaloneNodePermission('readonly'),
                            ),
                          ),
                          Container(width: 1, height: 32, color: p.border),
                          Expanded(
                            child: _SegOption(
                              label: copy.text('rooms.nodePermReadwrite', 'Full control'),
                              active: node.permission == 'readwrite',
                              onTap: () => controller.setStandaloneNodePermission('readwrite'),
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),
                  const SizedBox(height: 16),
                  LmcpKickerLabel(copy.text('rooms.nodeGuardSectionLabel', 'Safety & Visuals'), mono: false),
                  const SizedBox(height: 6),
                  LmcpCard(
                    child: Column(
                      children: [
                        _GuardSwitchRow(
                          label: copy.text('rooms.nodeSensitiveGuardLabel', 'Sensitive App Guard'),
                          desc: copy.text(
                            'rooms.nodeSensitiveGuardDesc',
                            'Block banking, payment, and password manager apps',
                          ),
                          value: node.sensitiveGuardEnabled,
                          onChanged: (v) => controller.setStandaloneNodeSensitiveGuard(v),
                        ),
                        Divider(color: p.border, height: 1),
                        _GuardSwitchRow(
                          label: copy.text('rooms.nodeShowOverlayLabel', 'Visual Control Cursor'),
                          desc: copy.text(
                            'rooms.nodeShowOverlayDesc',
                            'Show cursor, tap ripples, and drag trails',
                          ),
                          value: node.showOverlayEnabled,
                          onChanged: (v) => controller.setStandaloneNodeShowOverlay(v),
                        ),
                        Divider(color: p.border, height: 1),
                        _GuardSwitchRow(
                          label: copy.text('rooms.nodePasswordGuardLabel', 'Password Field Guard'),
                          desc: copy.text(
                            'rooms.nodePasswordGuardDesc',
                            'Block typing in password fields. Turning off allows masked entry.',
                          ),
                          value: node.passwordGuardEnabled,
                          onChanged: (v) => controller.setStandaloneNodePasswordGuard(v),
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(height: 16),
                  LmcpKickerLabel(copy.text('rooms.nodeSysPermsTag', 'System Permissions'), mono: false),
                  const SizedBox(height: 6),
                  LmcpCard(
                    child: Column(
                      children: [
                        _SysPermRow(
                          label: copy.text('rooms.nodeA11yLabel', 'Accessibility'),
                          ok: node.accessibility,
                          okText: statusOn,
                          offText: a11yOffText,
                          onTap: () => controller.openSystemSetting('accessibility'),
                        ),
                        Divider(color: p.border, height: 1),
                        _SysPermRow(
                          label: copy.text('rooms.nodeBatteryLabel', 'Battery Keep-Alive'),
                          ok: node.batteryIgnored,
                          okText: statusOn,
                          offText: needSetup,
                          onTap: () => controller.openSystemSetting('battery'),
                        ),
                        Divider(color: p.border, height: 1),
                        _SysPermRow(
                          label: copy.text('rooms.nodeNotifLabel', 'Notification Access'),
                          ok: node.notificationsEnabled,
                          okText: statusOn,
                          offText: needSetup,
                          onTap: () => controller.openSystemSetting('notifications'),
                        ),
                        Divider(color: p.border, height: 1),
                        _SysPermRow(
                          label: copy.text('rooms.nodeStorageLabel', 'All Files Access'),
                          ok: node.storageGranted,
                          okText: statusOn,
                          offText: needSetup,
                          onTap: () => controller.openSystemSetting('storage'),
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(height: 16),
                  LmcpKickerLabel(
                    copy.text('rooms.nodeAdbTag', 'ADB & Virtual Display (Optional)'),
                    mono: false,
                  ),
                  const SizedBox(height: 6),
                  LmcpCard(
                    child: Column(
                      children: [
                        _SysPermRow(
                          label: copy.text('rooms.nodeShizukuLabel', 'Shizuku'),
                          ok: node.shizukuInstalled,
                          okText: copy.text('rooms.nodeInstalled', 'Installed'),
                          offText: copy.text('rooms.nodeNotInstalled', 'Not installed'),
                          onTap: () => controller.openSystemSetting('shizuku'),
                        ),
                        Divider(color: p.border, height: 1),
                        _SysPermRow(
                          label: copy.text('rooms.nodeWirelessAdbLabel', 'Wireless Debugging'),
                          ok: false,
                          showDot: false,
                          okText: statusOn,
                          offText: needSetup,
                          onTap: () => controller.openSystemSetting('wireless_adb'),
                        ),
                      ],
                    ),
                  ),
                ],
              );
            },
          ),
        );
      },
    );
  }
}

class _SegOption extends StatelessWidget {
  const _SegOption({required this.label, required this.active, required this.onTap});

  final String label;
  final bool active;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    return InkWell(
      onTap: onTap,
      child: Container(
        height: 32,
        alignment: Alignment.center,
        color: active ? p.gold : Colors.transparent,
        child: Text(
          label,
          maxLines: 1,
          overflow: TextOverflow.ellipsis,
          style: TextStyle(
            fontSize: 13.5,
            fontWeight: active ? FontWeight.w700 : FontWeight.w500,
            color: active ? p.goldFg : p.muted,
          ),
        ),
      ),
    );
  }
}

class _GuardSwitchRow extends StatelessWidget {
  const _GuardSwitchRow({
    required this.label,
    required this.desc,
    required this.value,
    required this.onChanged,
  });

  final String label;
  final String desc;
  final bool value;
  final ValueChanged<bool> onChanged;

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 11),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.center,
        children: [
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  label,
                  style: TextStyle(fontSize: 14.5, fontWeight: FontWeight.w600, color: p.fg),
                ),
                const SizedBox(height: 2),
                Text(
                  desc,
                  style: TextStyle(fontSize: 13, color: p.muted, height: 1.35),
                ),
              ],
            ),
          ),
          const SizedBox(width: 12),
          LmcpSwitch(
            value: value,
            semanticLabel: label,
            onChanged: onChanged,
          ),
        ],
      ),
    );
  }
}

class _SysPermRow extends StatelessWidget {
  const _SysPermRow({
    required this.label,
    required this.ok,
    required this.okText,
    required this.offText,
    required this.onTap,
    this.showDot = true,
  });

  final String label;
  final bool ok;
  final String okText;
  final String offText;
  final VoidCallback onTap;
  final bool showDot;

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    return InkWell(
      onTap: onTap,
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 12),
        child: Row(
          children: [
            Expanded(
              child: Text(
                label,
                style: TextStyle(fontSize: 14.5, fontWeight: FontWeight.w500, color: p.fg),
              ),
            ),
            if (showDot) ...[
              StatusDot(status: ok ? 'ok' : 'gold', size: 7),
              const SizedBox(width: 6),
            ],
            Text(
              ok ? okText : offText,
              style: TextStyle(
                fontSize: 13,
                fontWeight: FontWeight.w500,
                color: ok ? p.ok : (showDot ? p.warn : p.muted),
              ),
            ),
            const SizedBox(width: 4),
            Icon(LucideIcons.chevronRight, size: 14, color: p.muted),
          ],
        ),
      ),
    );
  }
}
