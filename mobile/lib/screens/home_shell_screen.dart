import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:material_ui/material_ui.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

import '../../l10n/app_copy.dart';
import '../../models/device_profile.dart';
import '../../models/session_models.dart';
import '../../services/live_transport.dart';
import '../../state/app_controller.dart';
import '../../theme/lmcp_theme.dart';
import '../../widgets/status_dot.dart';
import 'chat/session_detail_screen.dart';
import 'tabs/connect_tab.dart';
import 'tabs/contacts_tab.dart';
import 'tabs/messages_tab.dart';
import 'tabs/settings_tab.dart';

/// Unified 4-Tab mobile shell aligned 1:1 with AGENTS.md §0:
/// - IndexedStack with RepaintBoundary per tab -> 1-frame (< 4ms) tab switching
///   with ZERO widget teardown or scroll-position loss.
/// - Single top Device Switcher consolidating saved & peer computers.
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
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(LmcpTheme.radiusMd)),
      ),
      builder: (ctx) {
        final saved = widget.controller.savedDevices.value;
        final activeId = widget.controller.activeDevice.value?.id ?? '';
        final activePeerId = widget.controller.activeRemotePeerId.value;
        final ownPeers = widget.controller.contactsState.value.peers
            .where((d) => d.contactType != 'contact')
            .toList(growable: false);
        return SafeArea(
          child: Padding(
            padding: const EdgeInsets.symmetric(vertical: 8),
            child: SingleChildScrollView(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Padding(
                    padding: const EdgeInsets.fromLTRB(16, 6, 16, 8),
                    child: Row(
                      children: [
                        Text(
                          'DEVICES',
                          style: TextStyle(
                            fontSize: 13,
                            fontFamily: 'monospace',
                            fontWeight: FontWeight.w600,
                            color: p.muted,
                          ),
                        ),
                        const Spacer(),
                        TextButton.icon(
                          onPressed: () {
                            Navigator.of(ctx).pop();
                            _showAddComputerDialog();
                          },
                          icon: Icon(LucideIcons.plus, size: 15, color: p.gold),
                          label: Text(
                            widget.controller.copy.value.connectAddComputer,
                            style: TextStyle(color: p.gold),
                          ),
                        ),
                      ],
                    ),
                  ),
                  Divider(color: p.border, height: 1),
                  for (final d in saved)
                    ListTile(
                      leading: StatusDot(status: d.id == activeId && activePeerId.isEmpty ? 'ok' : 'muted', size: 8),
                      title: Text(d.alias, style: TextStyle(fontSize: 14.5, color: p.fg)),
                      subtitle: Text(
                        d.origin.replaceFirst(RegExp(r'^https?://'), ''),
                        style: TextStyle(fontSize: 13, fontFamily: 'monospace', color: p.muted),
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
                        child: Text(
                          'PAIRED REMOTE PEERS',
                          style: TextStyle(fontSize: 13, fontFamily: 'monospace', color: p.muted),
                        ),
                      ),
                    ),
                    for (final peer in ownPeers.where((p) => !p.isSelf))
                      ListTile(
                        leading: StatusDot(status: peer.online ? 'ok' : 'muted', size: 8),
                        title: Text(peer.alias, style: TextStyle(fontSize: 14.5, color: p.fg)),
                        subtitle: Text(
                          peer.deviceId,
                          style: TextStyle(fontSize: 13, fontFamily: 'monospace', color: p.muted),
                        ),
                        trailing: activePeerId == peer.deviceId
                            ? Icon(LucideIcons.check, size: 16, color: p.gold)
                            : null,
                        onTap: () {
                          Navigator.of(ctx).pop();
                          widget.controller.selectPeerDevice(peer);
                        },
                      ),
                  ],
                ],
              ),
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
              title: Text(c.connectAddComputer, style: TextStyle(fontSize: 16, color: p.fg)),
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

  void _showNewSessionDialog() {
    final engines = widget.controller.contactsState.value.engines
        .where((e) => e.available)
        .toList(growable: false);
    String selectedEngine = engines.isNotEmpty ? engines.first.engine : 'antigravity';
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
            return AlertDialog(
              backgroundColor: p.surface,
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
                side: BorderSide(color: p.borderStrong),
              ),
              title: Text(c.newSession, style: TextStyle(fontSize: 16, color: p.fg)),
              content: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  if (engines.isNotEmpty)
                    DropdownButtonFormField<String>(
                      initialValue: selectedEngine,
                      dropdownColor: p.surface,
                      items: [
                        for (final e in engines)
                          DropdownMenuItem(
                            value: e.engine,
                            child: Text(EngineBadge.displayName(e.engine)),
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
              appBar: AppBar(
                titleSpacing: 12,
                title: ValueListenableBuilder<DeviceProfile?>(
                  valueListenable: widget.controller.activeDevice,
                  builder: (context, dev, _) {
                    return ValueListenableBuilder<LinkStatusSnapshot>(
                      valueListenable: widget.controller.linkStatus,
                      builder: (context, link, _) {
                        final label = widget.controller.sessionsState.value.serverName.isNotEmpty
                            ? widget.controller.sessionsState.value.serverName
                            : (dev?.alias ?? 'LocalMCP');
                        final dot = link.state == LiveLinkState.open
                            ? 'ok'
                            : (link.state == LiveLinkState.reconnecting || link.state == LiveLinkState.connecting)
                                ? 'gold'
                                : 'muted';
                        return InkWell(
                          onTap: _showDeviceSwitcher,
                          borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
                          child: Container(
                            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                            decoration: BoxDecoration(
                              color: p.bg,
                              border: Border.all(color: p.borderStrong, width: 1),
                              borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
                            ),
                            child: Row(
                              mainAxisSize: MainAxisSize.min,
                              children: [
                                StatusDot(status: dot, size: 7.5),
                                const SizedBox(width: 8),
                                ConstrainedBox(
                                  constraints: const BoxConstraints(maxWidth: 190),
                                  child: Text(
                                    label,
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                    style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: p.fg),
                                  ),
                                ),
                                const SizedBox(width: 6),
                                Icon(LucideIcons.chevronDown, size: 14, color: p.muted),
                              ],
                            ),
                          ),
                        );
                      },
                    );
                  },
                ),
                actions: [
                  IconButton(
                    tooltip: copy.newSession,
                    onPressed: _showNewSessionDialog,
                    icon: Icon(LucideIcons.plus, size: 19, color: p.gold),
                  ),
                ],
                bottom: PreferredSize(
                  preferredSize: const Size.fromHeight(1),
                  child: Container(height: 1, color: p.border),
                ),
              ),
              body: IndexedStack(
                index: tabIndex,
                children: [
                  RepaintBoundary(child: MessagesTab(controller: widget.controller)),
                  RepaintBoundary(child: ContactsTab(controller: widget.controller)),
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
    required this.onTap,
  });

  final int activeIndex;
  final AppCopy copy;
  final ValueNotifier<SessionsViewState> sessionsNotifier;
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
          height: 56,
          child: ValueListenableBuilder<SessionsViewState>(
            valueListenable: sessionsNotifier,
            builder: (context, st, _) {
              final badge = st.pendingQuestionCount;
              return Row(
                children: [
                  for (var i = 0; i < items.length; i++)
                    Expanded(
                      child: InkWell(
                        onTap: () => onTap(i),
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
                                    right: -10,
                                    top: -5,
                                    child: Container(
                                      padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 1),
                                      decoration: BoxDecoration(
                                        color: p.gold,
                                        borderRadius: BorderRadius.circular(2),
                                      ),
                                      child: Text(
                                        badge > 99 ? '99+' : '$badge',
                                        style: TextStyle(
                                          fontSize: 10,
                                          fontWeight: FontWeight.w700,
                                          color: p.goldFg,
                                          height: 1.1,
                                        ),
                                      ),
                                    ),
                                  ),
                              ],
                            ),
                            const SizedBox(height: 3),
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
                    ),
                ],
              );
            },
          ),
        ),
      ),
    );
  }
}
