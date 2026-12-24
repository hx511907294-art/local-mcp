import 'package:material_ui/material_ui.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

import '../../l10n/app_copy.dart';
import '../../state/app_controller.dart';
import '../../theme/lmcp_theme.dart';

class SettingsTab extends StatelessWidget {
  const SettingsTab({super.key, required this.controller});

  final AppController controller;

  void _showLanguageSheet(BuildContext context, String current) {
    final p = context.lmcp;
    showModalBottomSheet<void>(
      context: context,
      backgroundColor: p.surface,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(LmcpTheme.radiusMd)),
      ),
      builder: (ctx) {
        return SafeArea(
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
        );
      },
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
                final srvVer = controller.sessionsState.value.serverVersion;
                return ListView(
                  padding: const EdgeInsets.all(14),
                  children: [
                    _GroupLabel(text: '01 // DISPLAY'),
                    _SettingsPanel(
                      children: [
                        Padding(
                          padding: const EdgeInsets.fromLTRB(12, 10, 12, 10),
                          child: Row(
                            children: [
                              Icon(LucideIcons.sunMoon, size: 16, color: p.muted),
                              const SizedBox(width: 10),
                              Expanded(
                                child: Text(
                                  copy.text('rooms.meThemeRow', 'Theme'),
                                  style: TextStyle(fontSize: 14.5, color: p.fg),
                                ),
                              ),
                              _ThemeSegmented(
                                value: themePref,
                                onChanged: controller.setThemeModePref,
                              ),
                            ],
                          ),
                        ),
                        Divider(color: p.border, height: 1),
                        ListTile(
                          dense: true,
                          leading: Icon(LucideIcons.languages, size: 16, color: p.muted),
                          title: Text(
                            copy.text('rooms.meLanguageRow', 'Language'),
                            style: TextStyle(fontSize: 14.5, color: p.fg),
                          ),
                          trailing: Row(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              Text(
                                AppCopy.nativeLocaleLabels[localePref] ?? localePref,
                                style: TextStyle(fontSize: 13.5, color: p.muted),
                              ),
                              const SizedBox(width: 4),
                              Icon(LucideIcons.chevronRight, size: 15, color: p.muted),
                            ],
                          ),
                          onTap: () => _showLanguageSheet(context, localePref),
                        ),
                      ],
                    ),
                    const SizedBox(height: 16),
                    _GroupLabel(text: '02 // SYSTEM'),
                    _SettingsPanel(
                      children: [
                        ListTile(
                          dense: true,
                          leading: Icon(LucideIcons.cpu, size: 16, color: p.muted),
                          title: Text('Engine', style: TextStyle(fontSize: 14.5, color: p.fg)),
                          trailing: Text(
                            'Flutter Impeller',
                            style: TextStyle(fontSize: 13.5, fontFamily: 'monospace', color: p.gold),
                          ),
                        ),
                        Divider(color: p.border, height: 1),
                        ListTile(
                          dense: true,
                          leading: Icon(LucideIcons.info, size: 16, color: p.muted),
                          title: Text(
                            copy.text('rooms.meAboutRow', 'Version'),
                            style: TextStyle(fontSize: 14.5, color: p.fg),
                          ),
                          trailing: Text(
                            srvVer.isNotEmpty ? 'v$srvVer' : 'v0.3.1',
                            style: TextStyle(fontSize: 13.5, fontFamily: 'monospace', color: p.muted),
                          ),
                        ),
                        Divider(color: p.border, height: 1),
                        ListTile(
                          dense: true,
                          leading: Icon(LucideIcons.logOut, size: 16, color: p.err),
                          title: Text(copy.logout, style: TextStyle(fontSize: 14.5, color: p.err)),
                          onTap: controller.disconnectCurrent,
                        ),
                      ],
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

class _GroupLabel extends StatelessWidget {
  const _GroupLabel({required this.text});

  final String text;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(left: 2, bottom: 6),
      child: Text(
        text,
        style: TextStyle(
          fontSize: 13,
          fontFamily: 'monospace',
          fontWeight: FontWeight.w600,
          color: context.lmcp.muted,
        ),
      ),
    );
  }
}

class _SettingsPanel extends StatelessWidget {
  const _SettingsPanel({required this.children});

  final List<Widget> children;

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    return Material(
      color: p.surface,
      shape: RoundedRectangleBorder(
        side: BorderSide(color: p.borderStrong, width: 1),
        borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
      ),
      clipBehavior: Clip.antiAlias,
      child: Column(children: children),
    );
  }
}

class _ThemeSegmented extends StatelessWidget {
  const _ThemeSegmented({required this.value, required this.onChanged});

  final String value;
  final ValueChanged<String> onChanged;

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    final options = <(String, String)>[
      ('auto', 'Auto'),
      ('light', 'ZENITH'),
      ('dark', 'ECLIPSE'),
    ];
    return Container(
      decoration: BoxDecoration(
        color: p.bg,
        border: Border.all(color: p.borderStrong, width: 1),
        borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          for (final (id, label) in options)
            InkWell(
              onTap: () => onChanged(id),
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 5),
                color: value == id ? p.gold : Colors.transparent,
                child: Text(
                  label,
                  style: TextStyle(
                    fontSize: 13,
                    fontWeight: FontWeight.w600,
                    color: value == id ? p.goldFg : p.muted,
                  ),
                ),
              ),
            ),
        ],
      ),
    );
  }
}
