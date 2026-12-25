import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:material_ui/material_ui.dart';

import '../../l10n/app_copy.dart';
import '../../models/device_profile.dart';
import '../../models/session_models.dart';
import '../../services/live_transport.dart';
import '../../services/native_host.dart';
import '../../state/app_controller.dart';
import '../../theme/lmcp_theme.dart';
import '../../widgets/lmcp_widgets.dart';
import '../../widgets/status_dot.dart';
import 'chat/session_detail_screen.dart';
import 'tabs/connect_tab.dart';
import 'tabs/contacts_tab.dart';
import 'tabs/messages_tab.dart';
import 'tabs/settings_tab.dart';

/// Unified 4-Tab mobile shell aligned 1:1 with src/ui/public/mobile-tabs-module.js:
/// - Topbar: BrandLogo + LocalMCP wordmark / active device switcher + link dot + `+` quick-add menu
/// - IndexedStack with RepaintBoundary per tab -> 1-frame switching with zero state teardown
/// - Bottom 4-Tab bar (`messages`, `contacts`, `connect`, `me`) with warm-gold active top bar
class HomeShellScreen extends StatefulWidget {
  const HomeShellScreen({super.key, required this.controller});

  final AppController controller;

  @override
  State<HomeShellScreen> createState() => _HomeShellScreenState();
}

class _HomeShellScreenState extends State<HomeShellScreen> {
  @override
  void initState() {
    super.initState();
    widget.controller.pendingNavigationSession.addListener(_consumePendingNavigation);
    WidgetsBinding.instance.addPostFrameCallback((_) => _consumePendingNavigation());
  }

  @override
  void dispose() {
    widget.controller.pendingNavigationSession.removeListener(_consumePendingNavigation);
    super.dispose();
  }

  void _consumePendingNavigation() {
    final summary = widget.controller.pendingNavigationSession.value;
    if (summary == null || !mounted) return;
    widget.controller.pendingNavigationSession.value = null;
    final nav = Navigator.of(context);
    nav.popUntil((r) => r.isFirst);
    nav.push(
      CupertinoPageRoute<void>(
        builder: (_) => SessionDetailScreen(
          controller: widget.controller,
          initialSummary: summary,
        ),
      ),
    );
  }

  void _showDeviceSwitcher() {
    final p = context.lmcp;
    showModalBottomSheet<void>(
      context: context,
      backgroundColor: p.surface,
      shape: RoundedRectangleBorder(
        borderRadius: const BorderRadius.vertical(top: Radius.circular(LmcpTheme.radiusMd)),
        side: BorderSide(color: p.borderStrong),
      ),
      builder: (ctx) {
        final c = widget.controller.copy.value;
        final saved = widget.controller.savedDevices.value;
        final activeId = widget.controller.activeDevice.value?.id ?? '';
        final activePeerId = widget.controller.activeRemotePeerId.value;
        final ownPeers = widget.controller.contactsState.value.peers
            .where((d) => d.contactType != 'contact')
            .toList(growable: false);
        return SafeArea(
          child: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                LmcpHatchHeader(
                  padding: const EdgeInsets.fromLTRB(16, 10, 10, 10),
                  child: Row(
                    children: [
                      LmcpKickerLabel('[ ${c.text('rooms.connectDevicesTag', 'DEVICES')} ]'),
                      const Spacer(),
                      TextButton.icon(
                        onPressed: () {
                          Navigator.of(ctx).pop();
                          _showAddComputerDialog();
                        },
                        icon: Icon(LucideIcons.plus, size: 15, color: p.gold),
                        label: Text(
                          c.connectAddComputer,
                          style: TextStyle(fontSize: 13.5, color: p.gold, fontWeight: FontWeight.w600),
                        ),
                      ),
                    ],
                  ),
                ),
                for (final d in saved)
                  ListTile(
                    leading: DeviceAvatarIcon(
                      osKey: resolveDeviceOsKey(deviceId: d.deviceId, alias: d.alias),
                      active: d.id == activeId && activePeerId.isEmpty,
                      size: 32,
                      iconSize: 15,
                    ),
                    title: Text(d.alias, style: TextStyle(fontSize: 14.5, fontWeight: FontWeight.w600, color: p.fg)),
                    subtitle: Text(
                      d.origin.replaceFirst(RegExp(r'^https?://'), ''),
                      style: LmcpTheme.monoStyle(fontSize: 13, color: p.muted),
                    ),
                    trailing: (d.id == activeId && activePeerId.isEmpty)
                        ? Icon(LucideIcons.check, size: 16, color: p.gold)
                        : null,
                    onTap: () {
                      Navigator.of(ctx).pop();
                      widget.controller.activateDevice(d);
                    },
                  ),
                if (ownPeers.length > 1) ...[
                  Divider(color: p.border, height: 1),
                  Padding(
                    padding: const EdgeInsets.fromLTRB(16, 10, 16, 4),
                    child: Align(
                      alignment: Alignment.centerLeft,
                      child: LmcpKickerLabel(c.text('rooms.connectDevicesTag', 'PAIRED PEERS')),
                    ),
                  ),
                  for (final peer in ownPeers.where((e) => !e.isSelf))
                    ListTile(
                      leading: DeviceAvatarIcon(
                        osKey: resolveDeviceOsKey(
                          deviceId: peer.deviceId,
                          alias: peer.alias,
                          platform: peer.platform,
                        ),
                        active: activePeerId == peer.deviceId,
                        size: 32,
                        iconSize: 15,
                      ),
                      title: Text(peer.alias, style: TextStyle(fontSize: 14.5, color: p.fg)),
                      subtitle: Text(
                        peer.online
                            ? (peer.latencyMs > 0 ? '${peer.latencyMs}ms' : c.text('rooms.contactsOnlineTag', 'Online'))
                            : c.text('rooms.contactsOfflineTag', 'Offline'),
                        style: LmcpTheme.monoStyle(fontSize: 13, color: p.muted),
                      ),
                      trailing: activePeerId == peer.deviceId
                          ? Icon(LucideIcons.check, size: 16, color: p.gold)
                          : StatusDot(status: peer.online ? 'ok' : 'muted', size: 8),
                      onTap: () {
                        Navigator.of(ctx).pop();
                        widget.controller.selectPeerDevice(peer);
                      },
                    ),
                ],
                const SizedBox(height: 8),
              ],
            ),
          ),
        );
      },
    );
  }

  void _showAddComputerDialog() {
    final urlCtrl = TextEditingController();
    final keyCtrl = TextEditingController();
    showDialog<void>(
      context: context,
      builder: (ctx) {
        String err = '';
        bool busy = false;
        return StatefulBuilder(
          builder: (ctx, setState) {
            final p = ctx.lmcp;
            final c = widget.controller.copy.value;
            return AlertDialog(
              backgroundColor: p.surface,
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
                side: BorderSide(color: p.borderStrong),
              ),
              title: Text(c.connectAddComputer, style: TextStyle(fontSize: 16, fontWeight: FontWeight.w600, color: p.fg)),
              content: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  TextField(
                    controller: urlCtrl,
                    enabled: !busy,
                    decoration: InputDecoration(
                      hintText: c.text('rooms.connectEndpointPlaceholder', 'Pairing URL or LAN address'),
                    ),
                  ),
                  const SizedBox(height: 10),
                  TextField(
                    controller: keyCtrl,
                    enabled: !busy,
                    obscureText: true,
                    decoration: InputDecoration(
                      hintText: c.text('rooms.connectKeyPlaceholder', 'Access key (optional)'),
                    ),
                  ),
                  if (err.isNotEmpty) ...[
                    const SizedBox(height: 8),
                    Text(err, style: TextStyle(fontSize: 13, color: p.err)),
                  ],
                ],
              ),
              actions: [
                TextButton(
                  onPressed: busy ? null : () => Navigator.of(ctx).pop(),
                  child: Text(c.text('rooms.cancelBtn', 'Cancel')),
                ),
                ElevatedButton(
                  onPressed: busy
                      ? null
                      : () async {
                          setState(() {
                            busy = true;
                            err = '';
                          });
                          final res = await widget.controller.connectToServer(
                            rawInput: urlCtrl.text.trim(),
                            manualKey: keyCtrl.text.trim(),
                          );
                          if (!ctx.mounted) return;
                          if (res == null) {
                            Navigator.of(ctx).pop();
                          } else {
                            setState(() {
                              busy = false;
                              err = res;
                            });
                          }
                        },
                  child: Text(c.text('rooms.connectSubmitBtn', 'Connect')),
                ),
              ],
            );
          },
        );
      },
    ).whenComplete(() {
      urlCtrl.dispose();
      keyCtrl.dispose();
    });
  }

  void showNewSessionDialog({String? initialEngine}) {
    final engines = widget.controller.contactsState.value.engines
        .where((e) => e.available)
        .toList(growable: false);
    String selectedEngine = (initialEngine != null && initialEngine.isNotEmpty)
        ? initialEngine
        : (engines.isNotEmpty ? engines.first.engine : 'antigravity');
    final promptCtrl = TextEditingController();
    showDialog<void>(
      context: context,
      builder: (ctx) {
        bool busy = false;
        String err = '';
        return StatefulBuilder(
          builder: (ctx, setState) {
            final p = ctx.lmcp;
            final c = widget.controller.copy.value;
            final engineIds = engines.map((e) => e.engine).toSet();
            final pickerOptions = <String>[
              ...engines.map((e) => e.engine),
              if (!engineIds.contains(selectedEngine)) selectedEngine,
            ];
            return AlertDialog(
              backgroundColor: p.surface,
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
                side: BorderSide(color: p.borderStrong),
              ),
              title: Text(c.newSession, style: TextStyle(fontSize: 16, fontWeight: FontWeight.w600, color: p.fg)),
              content: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  DropdownButtonFormField<String>(
                    initialValue: selectedEngine,
                    dropdownColor: p.surface,
                    decoration: const InputDecoration(
                      contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                    ),
                    items: [
                      for (final eng in pickerOptions)
                        DropdownMenuItem(
                          value: eng,
                          child: Row(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              EngineBrandIcon(engine: eng, size: 16),
                              const SizedBox(width: 8),
                              Text(EngineBadge.displayName(eng), style: TextStyle(fontSize: 14, color: p.fg)),
                            ],
                          ),
                        ),
                    ],
                    onChanged: busy
                        ? null
                        : (v) {
                            if (v != null) setState(() => selectedEngine = v);
                          },
                  ),
                  const SizedBox(height: 10),
                  TextField(
                    controller: promptCtrl,
                    enabled: !busy,
                    minLines: 2,
                    maxLines: 4,
                    style: TextStyle(fontSize: 14, color: p.fg),
                    decoration: InputDecoration(hintText: c.sendPlaceholder),
                  ),
                  if (err.isNotEmpty) ...[
                    const SizedBox(height: 8),
                    Text(err, style: TextStyle(fontSize: 13, color: p.err)),
                  ],
                ],
              ),
              actions: [
                TextButton(
                  onPressed: busy ? null : () => Navigator.of(ctx).pop(),
                  child: Text(c.text('rooms.cancelBtn', 'Cancel')),
                ),
                ElevatedButton(
                  onPressed: busy
                      ? null
                      : () async {
                          final prompt = promptCtrl.text.trim();
                          if (prompt.isEmpty) return;
                          setState(() {
                            busy = true;
                            err = '';
                          });
                          final res = await widget.controller.api.createSession(
                            engine: selectedEngine,
                            prompt: prompt,
                          );
                          if (!ctx.mounted) return;
                          if (res.ok) {
                            Navigator.of(ctx).pop();
                            await widget.controller.refreshBootstrap(force: true);
                            final sid = res.data ?? '';
                            if (sid.isNotEmpty && mounted) {
                              final matched = widget.controller.sessionsState.value.sessions
                                  .where((s) => s.id == sid)
                                  .firstOrNull;
                              final summary = matched ??
                                  SessionSummary(
                                    id: sid,
                                    engine: selectedEngine,
                                    sessionId: sid.contains(':') ? sid.split(':').last : sid,
                                    title: prompt,
                                    status: 'running',
                                    preview: '',
                                    cwd: '',
                                    projectKey: '__ungrouped__',
                                    projectName: '',
                                    updatedAt: DateTime.now().toIso8601String(),
                                    canReply: true,
                                    canStop: true,
                                    queuedCount: 0,
                                    pinned: false,
                                    archived: false,
                                    runningSubagentCount: 0,
                                  );
                              widget.controller.openSession(summary);
                              Navigator.of(context).push(
                                CupertinoPageRoute<void>(
                                  builder: (_) => SessionDetailScreen(
                                    controller: widget.controller,
                                    initialSummary: summary,
                                  ),
                                ),
                              );
                            }
                          } else {
                            setState(() {
                              busy = false;
                              err = res.error.isNotEmpty ? res.error : 'Failed to create session';
                            });
                          }
                        },
                  child: Text(c.sendBtn),
                ),
              ],
            );
          },
        );
      },
    ).whenComplete(promptCtrl.dispose);
  }

  void _showQuickAddSheet(AppCopy copy) {
    final p = context.lmcp;
    showModalBottomSheet<void>(
      context: context,
      backgroundColor: p.surface,
      shape: RoundedRectangleBorder(
        borderRadius: const BorderRadius.vertical(top: Radius.circular(LmcpTheme.radiusMd)),
        side: BorderSide(color: p.borderStrong),
      ),
      builder: (ctx) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            ListTile(
              leading: Icon(LucideIcons.messageSquarePlus, size: 17, color: p.gold),
              title: Text(
                copy.text('rooms.quickNewDirect', copy.newSession),
                style: TextStyle(fontSize: 14.5, color: p.fg),
              ),
              onTap: () {
                Navigator.of(ctx).pop();
                showNewSessionDialog();
              },
            ),
            if (NativeHostBridge.isSupported) ...[
              Divider(color: p.border, height: 1),
              ListTile(
                leading: Icon(LucideIcons.scanQrCode, size: 17, color: p.fg),
                title: Text(
                  copy.text('rooms.quickScanDevice', 'Scan to Connect PC'),
                  style: TextStyle(fontSize: 14.5, color: p.fg),
                ),
                onTap: () async {
                  Navigator.of(ctx).pop();
                  final err = await widget.controller.scanQrAndConnect();
                  if (err != null && mounted) {
                    ScaffoldMessenger.of(context)
                      ..hideCurrentSnackBar()
                      ..showSnackBar(SnackBar(content: Text(err)));
                  }
                },
              ),
            ],
            Divider(color: p.border, height: 1),
            ListTile(
              leading: Icon(LucideIcons.monitorSmartphone, size: 17, color: p.fg),
              title: Text(copy.connectAddComputer, style: TextStyle(fontSize: 14.5, color: p.fg)),
              onTap: () {
                Navigator.of(ctx).pop();
                _showAddComputerDialog();
              },
            ),
            const SizedBox(height: 6),
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    return ValueListenableBuilder<AppCopy>(
      valueListenable: widget.controller.copy,
      builder: (context, copy, _) {
        return ValueListenableBuilder<int>(
          valueListenable: widget.controller.activeTabIndex,
          builder: (context, tabIndex, _) {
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
                      child: Padding(
                        padding: const EdgeInsets.symmetric(horizontal: 12),
                        child: Row(
                          children: [
                            Expanded(
                              child: ValueListenableBuilder<DeviceProfile?>(
                                valueListenable: widget.controller.activeDevice,
                                builder: (context, dev, _) {
                                  final alias = widget.controller.sessionsState.value.serverName.isNotEmpty
                                      ? widget.controller.sessionsState.value.serverName
                                      : (dev?.alias ?? 'LocalMCP');
                                  return InkWell(
                                    onTap: _showDeviceSwitcher,
                                    borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
                                    child: Row(
                                      mainAxisSize: MainAxisSize.min,
                                      children: [
                                        const BrandLogo(size: 22, radius: LmcpTheme.radiusMd),
                                        const SizedBox(width: 8),
                                        Text(
                                          'LocalMCP',
                                          style: LmcpTheme.displayStyle(
                                            fontSize: 15,
                                            color: p.fg,
                                            letterSpacing: 0.35,
                                          ),
                                        ),
                                        const SizedBox(width: 6),
                                        Flexible(
                                          child: Text(
                                            '// $alias',
                                            maxLines: 1,
                                            overflow: TextOverflow.ellipsis,
                                            style: LmcpTheme.monoStyle(fontSize: 13, color: p.muted),
                                          ),
                                        ),
                                        const SizedBox(width: 2),
                                        Icon(LucideIcons.chevronDown, size: 13, color: p.muted),
                                      ],
                                    ),
                                  );
                                },
                              ),
                            ),
                            const SizedBox(width: 8),
                            ValueListenableBuilder<LinkStatusSnapshot>(
                              valueListenable: widget.controller.linkStatus,
                              builder: (context, link, _) {
                                final dot = link.state == LiveLinkState.open
                                    ? 'ok'
                                    : (link.state == LiveLinkState.reconnecting ||
                                            link.state == LiveLinkState.connecting)
                                        ? 'gold'
                                        : 'muted';
                                return StatusDot(status: dot, size: 7.5);
                              },
                            ),
                            const SizedBox(width: 8),
                            InkWell(
                              onTap: () => _showQuickAddSheet(copy),
                              borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
                              child: Container(
                                width: 32,
                                height: 32,
                                alignment: Alignment.center,
                                decoration: BoxDecoration(
                                  color: p.surface,
                                  border: Border.all(color: p.border, width: 1),
                                  borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
                                ),
                                child: Icon(LucideIcons.plus, size: 16, color: p.gold),
                              ),
                            ),
                          ],
                        ),
                      ),
                    ),
                  ),
                ),
              ),
              body: IndexedStack(
                index: tabIndex,
                children: [
                  RepaintBoundary(child: MessagesTab(controller: widget.controller)),
                  RepaintBoundary(
                    child: ContactsTab(
                      controller: widget.controller,
                      onStartEngineChat: (eng) => showNewSessionDialog(initialEngine: eng),
                    ),
                  ),
                  RepaintBoundary(
                    child: ConnectTab(
                      controller: widget.controller,
                      onAddComputer: _showAddComputerDialog,
                    ),
                  ),
                  RepaintBoundary(child: SettingsTab(controller: widget.controller)),
                ],
              ),
              bottomNavigationBar: _BottomNavBar(
                activeIndex: tabIndex,
                copy: copy,
                sessionsNotifier: widget.controller.sessionsState,
                updateNotifier: widget.controller.appUpdateState,
                onTap: (idx) => widget.controller.activeTabIndex.value = idx,
              ),
            );
          },
        );
      },
    );
  }
}

class _BottomNavBar extends StatelessWidget {
  const _BottomNavBar({
    required this.activeIndex,
    required this.copy,
    required this.sessionsNotifier,
    required this.updateNotifier,
    required this.onTap,
  });

  final int activeIndex;
  final AppCopy copy;
  final ValueNotifier<SessionsViewState> sessionsNotifier;
  final ValueNotifier<AppUpdateState> updateNotifier;
  final ValueChanged<int> onTap;

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    final items = <(IconData, String)>[
      (LucideIcons.messageSquare, copy.tabMessages),
      (LucideIcons.users, copy.tabContacts),
      (LucideIcons.power, copy.tabConnect),
      (LucideIcons.slidersHorizontal, copy.tabMe),
    ];

    return Container(
      decoration: BoxDecoration(
        color: p.rail,
        border: Border(top: BorderSide(color: p.border, width: 1)),
      ),
      child: SafeArea(
        top: false,
        child: SizedBox(
          height: 58,
          child: ValueListenableBuilder<SessionsViewState>(
            valueListenable: sessionsNotifier,
            builder: (context, st, _) {
              return ValueListenableBuilder<AppUpdateState>(
                valueListenable: updateNotifier,
                builder: (context, upd, _) {
                  final badge = st.pendingQuestionCount;
                  final hasUpdate = upd.hasUpdate;
                  return Row(
                    children: [
                      for (var i = 0; i < items.length; i++)
                        Expanded(
                          child: InkWell(
                            onTap: () => onTap(i),
                            child: Stack(
                              alignment: Alignment.center,
                              children: [
                                if (activeIndex == i)
                                  Positioned(
                                    top: 0,
                                    left: 16,
                                    right: 16,
                                    child: Container(height: 2, color: p.gold),
                                  ),
                                Padding(
                                  padding: const EdgeInsets.symmetric(horizontal: 2),
                                  child: Column(
                                    mainAxisAlignment: MainAxisAlignment.center,
                                    children: [
                                      Stack(
                                        clipBehavior: Clip.none,
                                        children: [
                                          Icon(
                                            items[i].$1,
                                            size: 18,
                                            color: activeIndex == i ? p.gold : p.muted,
                                          ),
                                          if (i == 0 && badge > 0)
                                            Positioned(
                                              right: -11,
                                              top: -5,
                                              child: Container(
                                                padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 1),
                                                decoration: BoxDecoration(
                                                  color: p.err,
                                                  borderRadius: BorderRadius.circular(2),
                                                ),
                                                child: Text(
                                                  badge > 99 ? '99+' : '$badge',
                                                  style: LmcpTheme.monoStyle(
                                                    fontSize: 10.5,
                                                    fontWeight: FontWeight.w700,
                                                    color: Colors.white,
                                                    height: 1.05,
                                                  ),
                                                ),
                                              ),
                                            ),
                                          if (i == 3 && hasUpdate)
                                            Positioned(
                                              right: -5,
                                              top: -3,
                                              child: Container(
                                                width: 7,
                                                height: 7,
                                                decoration: BoxDecoration(
                                                  color: p.gold,
                                                  shape: BoxShape.circle,
                                                ),
                                              ),
                                            ),
                                        ],
                                      ),
                                      const SizedBox(height: 4),
                                      Text(
                                        items[i].$2,
                                        maxLines: 1,
                                        overflow: TextOverflow.ellipsis,
                                        style: TextStyle(
                                          fontSize: 13,
                                          fontWeight: activeIndex == i ? FontWeight.w600 : FontWeight.w500,
                                          color: activeIndex == i ? p.gold : p.muted,
                                          height: 1.1,
                                        ),
                                      ),
                                    ],
                                  ),
                                ),
                              ],
                            ),
                          ),
                        ),
                    ],
                  );
                },
              );
            },
          ),
        ),
      ),
    );
  }
}
