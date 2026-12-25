import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:material_ui/material_ui.dart';

import '../../l10n/app_copy.dart';
import '../../models/session_models.dart';
import '../../state/app_controller.dart';
import '../../theme/lmcp_theme.dart';
import '../../widgets/lmcp_widgets.dart';
import '../../widgets/status_dot.dart';

/// Contacts tab aligned 1:1 with `renderMobileContactsTabMarkup` in
/// src/ui/public/mobile-tabs-module.js:
/// - `[ My Bots · N ]`
/// - `[ External Agents · N ]`
/// - `[ Agent Engines · active / total ]` (Ready -> Stopped dashed -> collapsible Not installed)
/// Uses real official pre-rasterized `EngineBrandIcon` for every engine!
class ContactsTab extends StatefulWidget {
  const ContactsTab({
    super.key,
    required this.controller,
    this.onStartEngineChat,
    this.onOpenBotChat,
  });

  final AppController controller;
  final ValueChanged<String>? onStartEngineChat;
  final ValueChanged<BotInfo>? onOpenBotChat;

  @override
  State<ContactsTab> createState() => _ContactsTabState();
}

class _ContactsTabState extends State<ContactsTab> {
  bool _uninstalledOpen = false;
  final Set<String> _launching = <String>{};
  final Set<String> _stopping = <String>{};

  Future<void> _launchEngine(String eng) async {
    if (_launching.contains(eng)) return;
    setState(() => _launching.add(eng));
    await widget.controller.api.launchEngine(eng);
    await widget.controller.refreshBootstrap(force: true);
    if (mounted) setState(() => _launching.remove(eng));
  }

  Future<void> _stopEngine(String eng) async {
    if (_stopping.contains(eng)) return;
    setState(() => _stopping.add(eng));
    await widget.controller.api.stopEngine(eng);
    await widget.controller.refreshBootstrap(force: true);
    if (mounted) setState(() => _stopping.remove(eng));
  }

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    return ValueListenableBuilder<AppCopy>(
      valueListenable: widget.controller.copy,
      builder: (context, copy, _) {
        return ValueListenableBuilder<ContactsViewState>(
          valueListenable: widget.controller.contactsState,
          builder: (context, st, _) {
            final externalPeers =
                st.peers.where((d) => d.contactType == 'contact').toList(growable: false);
            final readyEngines = st.engines.where((e) => e.available || e.running).toList(growable: false);
            final stoppedEngines =
                st.engines.where((e) => !e.available && !e.running && e.installed).toList(growable: false);
            final uninstalledEngines =
                st.engines.where((e) => !e.available && !e.running && !e.installed).toList(growable: false);
            final activeCount = readyEngines.length + stoppedEngines.length;
            final totalCount = st.engines.length;
            final countLabel = totalCount > activeCount ? '$activeCount / $totalCount' : '$activeCount';

            return RefreshIndicator(
              color: p.gold,
              backgroundColor: p.surface,
              onRefresh: () async {
                await widget.controller.refreshBootstrap(force: true);
                await widget.controller.refreshContacts();
              },
              child: ListView(
                physics: const AlwaysScrollableScrollPhysics(),
                padding: const EdgeInsets.fromLTRB(12, 12, 12, 24),
                children: [
                  Row(
                    children: [
                      LmcpKickerLabel(
                        '[ ${copy.text('rooms.contactsMyBotsTag', '我的 Bot')} · ${st.bots.length} ]',
                      ),
                      const Spacer(),
                      InkWell(
                        onTap: () => widget.controller.refreshContacts(),
                        borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
                        child: Container(
                          width: 30,
                          height: 30,
                          alignment: Alignment.center,
                          decoration: BoxDecoration(
                            color: p.surface,
                            border: Border.all(color: p.borderStrong),
                            borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
                          ),
                          child: Icon(LucideIcons.slidersHorizontal, size: 14, color: p.muted),
                        ),
                      ),
                      const SizedBox(width: 6),
                      SizedBox(
                        height: 30,
                        child: ElevatedButton.icon(
                          style: ElevatedButton.styleFrom(
                            padding: const EdgeInsets.symmetric(horizontal: 10),
                            minimumSize: const Size(0, 30),
                          ),
                          onPressed: () => widget.onStartEngineChat?.call('antigravity'),
                          icon: Icon(LucideIcons.plus, size: 13, color: p.goldFg),
                          label: Text(
                            copy.text('rooms.botCreate', '创建 Bot'),
                            style: const TextStyle(fontSize: 13),
                          ),
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 8),
                  if (st.bots.isEmpty)
                    LmcpDashedCard(
                      padding: const EdgeInsets.all(14),
                      child: Center(
                        child: Text(
                          copy.text('rooms.botsTitle', '我的 Bot'),
                          style: TextStyle(fontSize: 13.5, color: p.muted),
                        ),
                      ),
                    )
                  else
                    for (final b in st.bots) ...[
                      _BotCard(
                        bot: b,
                        copy: copy,
                        onChat: b.enabled ? () => widget.onOpenBotChat?.call(b) : null,
                      ),
                      const SizedBox(height: 8),
                    ],
                  const SizedBox(height: 14),
                  Row(
                    children: [
                      LmcpKickerLabel(
                        '[ ${copy.text('rooms.contactsExternalTag', '外部联系人 Agent')} · ${externalPeers.length} ]',
                      ),
                      const Spacer(),
                      SizedBox(
                        height: 30,
                        child: ElevatedButton.icon(
                          style: ElevatedButton.styleFrom(
                            padding: const EdgeInsets.symmetric(horizontal: 10),
                            minimumSize: const Size(0, 30),
                          ),
                          onPressed: () => widget.controller.activeTabIndex.value = 2,
                          icon: Icon(LucideIcons.plus, size: 13, color: p.goldFg),
                          label: Text(
                            copy.text('rooms.addExternalContactBtn', '添加'),
                            style: const TextStyle(fontSize: 13),
                          ),
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 8),
                  SizedBox(
                    height: 38,
                    child: ElevatedButton.icon(
                      onPressed: () {
                        ScaffoldMessenger.maybeOf(context)
                          ?..hideCurrentSnackBar()
                          ..showSnackBar(
                            SnackBar(content: Text(copy.text('rooms.externalContactShareInviteBtn', '分享邀请链接'))),
                          );
                      },
                      icon: Icon(LucideIcons.share, size: 15, color: p.goldFg),
                      label: Text(
                        copy.text('rooms.externalContactShareInviteBtn', '分享邀请链接'),
                        style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w600),
                      ),
                    ),
                  ),
                  const SizedBox(height: 8),
                  if (externalPeers.isEmpty)
                    LmcpDashedCard(
                      padding: const EdgeInsets.all(14),
                      child: Center(
                        child: Text(
                          copy.text('rooms.emptyExternalContacts', '暂无外部联系人 Agent'),
                          style: TextStyle(fontSize: 13.5, color: p.muted),
                        ),
                      ),
                    )
                  else
                    for (final peer in externalPeers) ...[
                      LmcpCard(
                        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 9),
                        child: Row(
                          children: [
                            Container(
                              width: 34,
                              height: 34,
                              alignment: Alignment.center,
                              decoration: BoxDecoration(
                                color: p.elevated,
                                border: Border.all(color: p.borderStrong),
                                borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
                              ),
                              child: Text(
                                peer.alias.characters.take(2).toString().toUpperCase(),
                                style: LmcpTheme.monoStyle(fontSize: 13, fontWeight: FontWeight.w700, color: p.fg),
                              ),
                            ),
                            const SizedBox(width: 10),
                            Expanded(
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Text(
                                    peer.alias,
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                    style: TextStyle(fontSize: 14.5, fontWeight: FontWeight.w600, color: p.fg),
                                  ),
                                  const SizedBox(height: 2),
                                  Row(
                                    children: [
                                      StatusDot(status: peer.online ? 'online' : 'offline', size: 6.5),
                                      const SizedBox(width: 5),
                                      Text(
                                        peer.online
                                            ? copy.text('rooms.contactsOnlineTag', 'Online')
                                            : copy.text('rooms.contactsOfflineTag', 'Offline'),
                                        style: TextStyle(fontSize: 13, color: p.muted),
                                      ),
                                    ],
                                  ),
                                ],
                              ),
                            ),
                          ],
                        ),
                      ),
                      const SizedBox(height: 8),
                    ],
                  const SizedBox(height: 12),
                  LmcpKickerLabel(
                    '[ ${copy.text('rooms.contactsBotsTag', 'Agent Engines')} · $countLabel ]',
                  ),
                  const SizedBox(height: 8),
                  if (activeCount == 0 && uninstalledEngines.isEmpty)
                    LmcpDashedCard(
                      padding: const EdgeInsets.all(14),
                      child: Center(
                        child: Text(
                          copy.text('rooms.noInstalledEnginesHint', 'No installed AI engines available'),
                          style: TextStyle(fontSize: 13.5, color: p.muted),
                        ),
                      ),
                    )
                  else ...[
                    for (final e in readyEngines) ...[
                      _ReadyEngineRow(
                        engine: e,
                        copy: copy,
                        stopping: _stopping.contains(e.engine),
                        onChat: () => widget.onStartEngineChat?.call(e.engine),
                        onStop: (e.canStopDesktop || e.remoteLaunched) ? () => _stopEngine(e.engine) : null,
                      ),
                      const SizedBox(height: 8),
                    ],
                    for (final e in stoppedEngines) ...[
                      _StoppedEngineRow(
                        engine: e,
                        copy: copy,
                        launching: _launching.contains(e.engine),
                        onLaunch: e.canLaunch ? () => _launchEngine(e.engine) : null,
                      ),
                      const SizedBox(height: 8),
                    ],
                    if (uninstalledEngines.isNotEmpty) ...[
                      LmcpCard(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.stretch,
                          children: [
                            InkWell(
                              onTap: () => setState(() => _uninstalledOpen = !_uninstalledOpen),
                              child: Padding(
                                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
                                child: Row(
                                  children: [
                                    Icon(
                                      _uninstalledOpen ? LucideIcons.chevronDown : LucideIcons.chevronRight,
                                      size: 14,
                                      color: p.muted,
                                    ),
                                    const SizedBox(width: 6),
                                    Text(
                                      copy.fmt(
                                        'rooms.uninstalledEnginesLabel',
                                        <String, Object>{'n': uninstalledEngines.length},
                                        'Not installed (${uninstalledEngines.length})',
                                      ),
                                      style: TextStyle(fontSize: 13.5, fontWeight: FontWeight.w500, color: p.muted),
                                    ),
                                  ],
                                ),
                              ),
                            ),
                            if (_uninstalledOpen) ...[
                              for (final e in uninstalledEngines) ...[
                                Divider(color: p.border, height: 1),
                                Padding(
                                  padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 9),
                                  child: Opacity(
                                    opacity: 0.72,
                                    child: Row(
                                      children: [
                                        EngineBrandIcon(
                                          engine: e.engine,
                                          size: 18,
                                          framed: true,
                                          frameSize: 34,
                                        ),
                                        const SizedBox(width: 10),
                                        Expanded(
                                          child: Column(
                                            crossAxisAlignment: CrossAxisAlignment.start,
                                            children: [
                                              Text(
                                                EngineBadge.displayName(e.engine),
                                                style: TextStyle(
                                                  fontSize: 14,
                                                  fontWeight: FontWeight.w600,
                                                  color: p.fg,
                                                ),
                                              ),
                                              const SizedBox(height: 2),
                                              Text(
                                                [
                                                  copy.text('rooms.engineNotInstalledTag', 'Not installed'),
                                                  if (e.vendor.isNotEmpty) e.vendor,
                                                ].join(' · '),
                                                maxLines: 1,
                                                overflow: TextOverflow.ellipsis,
                                                style: TextStyle(fontSize: 13, color: p.muted),
                                              ),
                                            ],
                                          ),
                                        ),
                                        if (e.acpCapable)
                                          Container(
                                            padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                                            decoration: BoxDecoration(
                                              color: p.elevated,
                                              border: Border.all(color: p.border),
                                              borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
                                            ),
                                            child: Text(
                                              'ACP',
                                              style: LmcpTheme.monoStyle(fontSize: 13, color: p.muted),
                                            ),
                                          ),
                                      ],
                                    ),
                                  ),
                                ),
                              ],
                            ],
                          ],
                        ),
                      ),
                    ],
                  ],
                ],
              ),
            );
          },
        );
      },
    );
  }
}

class _BotCard extends StatelessWidget {
  const _BotCard({
    required this.bot,
    required this.copy,
    this.onChat,
  });

  final BotInfo bot;
  final AppCopy copy;
  final VoidCallback? onChat;

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    final subtitle = bot.description.isNotEmpty
        ? bot.description
        : (bot.isExternal
            ? (bot.source.isNotEmpty
                ? bot.source
                : copy.text('rooms.externalBotExternal', 'External Bot'))
            : EngineBadge.displayName(bot.effectiveEngine));
    return LmcpCard(
      child: InkWell(
        onTap: onChat,
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 9),
          child: Row(
            children: [
              Stack(
                clipBehavior: Clip.none,
                children: [
                  if (bot.isExternal)
                    Container(
                      width: 34,
                      height: 34,
                      alignment: Alignment.center,
                      decoration: BoxDecoration(
                        color: p.elevated,
                        border: Border.all(color: p.borderStrong),
                        borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
                      ),
                      child: Icon(LucideIcons.globe, size: 17, color: p.gold),
                    )
                  else
                    EngineBrandIcon(
                      engine: bot.effectiveEngine,
                      size: 18,
                      framed: true,
                      frameSize: 34,
                    ),
                  Positioned(
                    right: -2,
                    bottom: -2,
                    child: StatusDot(status: bot.dotStatus, size: 8.5),
                  ),
                ],
              ),
              const SizedBox(width: 10),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      bot.name,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(fontSize: 14.5, fontWeight: FontWeight.w600, color: p.fg),
                    ),
                    const SizedBox(height: 2),
                    Text(
                      subtitle,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(fontSize: 13, color: p.muted),
                    ),
                  ],
                ),
              ),
              const SizedBox(width: 8),
              ElevatedButton(
                style: ElevatedButton.styleFrom(
                  minimumSize: const Size(72, 32),
                  padding: const EdgeInsets.symmetric(horizontal: 10),
                ),
                onPressed: onChat,
                child: Text(copy.text('rooms.botChat', 'Chat')),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _ReadyEngineRow extends StatelessWidget {
  const _ReadyEngineRow({
    required this.engine,
    required this.copy,
    required this.stopping,
    required this.onChat,
    this.onStop,
  });

  final EngineInfo engine;
  final AppCopy copy;
  final bool stopping;
  final VoidCallback onChat;
  final VoidCallback? onStop;

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    final meta = engine.remoteLaunched
        ? copy.text('rooms.remoteLaunchedMeta', 'Remotely started')
        : copy.text('rooms.contactsReadyTag', 'Ready');

    return LmcpCard(
      child: InkWell(
        onTap: onChat,
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 9),
          child: Row(
            children: [
              EngineBrandIcon(
                engine: engine.engine,
                size: 18,
                framed: true,
                frameSize: 34,
              ),
              const SizedBox(width: 10),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      EngineBadge.displayName(engine.engine),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(fontSize: 14.5, fontWeight: FontWeight.w600, color: p.fg),
                    ),
                    const SizedBox(height: 2),
                    Text(
                      meta,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(fontSize: 13, color: p.muted),
                    ),
                  ],
                ),
              ),
              if (onStop != null) ...[
                const SizedBox(width: 6),
                OutlinedButton(
                  style: OutlinedButton.styleFrom(
                    minimumSize: const Size(56, 32),
                    padding: const EdgeInsets.symmetric(horizontal: 8),
                  ),
                  onPressed: stopping ? null : onStop,
                  child: Text(
                    stopping
                        ? copy.text('rooms.stoppingEngineBtn', '...')
                        : copy.text('rooms.stopEngineBtn', 'Stop'),
                    style: TextStyle(fontSize: 13, color: p.muted),
                  ),
                ),
              ],
              const SizedBox(width: 8),
              ElevatedButton(
                style: ElevatedButton.styleFrom(
                  minimumSize: const Size(72, 32),
                  padding: const EdgeInsets.symmetric(horizontal: 10),
                ),
                onPressed: onChat,
                child: Text(copy.text('rooms.startDirectBtn', 'Chat')),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _StoppedEngineRow extends StatelessWidget {
  const _StoppedEngineRow({
    required this.engine,
    required this.copy,
    required this.launching,
    this.onLaunch,
  });

  final EngineInfo engine;
  final AppCopy copy;
  final bool launching;
  final VoidCallback? onLaunch;

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    final meta = launching
        ? copy.text('rooms.launchingEngineBtn', 'Starting...')
        : (engine.issue.isNotEmpty
            ? engine.issue
            : copy.text('rooms.installedNotRunningTag', 'Installed · Stopped'));

    return LmcpDashedCard(
      color: launching ? p.goldSoft : p.surface,
      borderColor: launching ? p.gold : p.borderStrong,
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 9),
      child: Row(
        children: [
          EngineBrandIcon(
            engine: engine.engine,
            size: 18,
            framed: true,
            frameSize: 34,
          ),
          const SizedBox(width: 10),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  EngineBadge.displayName(engine.engine),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(fontSize: 14.5, fontWeight: FontWeight.w600, color: p.fg),
                ),
                const SizedBox(height: 2),
                Row(
                  children: [
                    StatusDot(status: launching ? 'running' : 'waiting', size: 6.5),
                    const SizedBox(width: 5),
                    Flexible(
                      child: Text(
                        meta,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(fontSize: 13, color: p.muted),
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),
          if (onLaunch != null) ...[
            const SizedBox(width: 8),
            ElevatedButton.icon(
              style: ElevatedButton.styleFrom(
                minimumSize: const Size(76, 32),
                padding: const EdgeInsets.symmetric(horizontal: 10),
              ),
              onPressed: launching ? null : onLaunch,
              icon: Icon(LucideIcons.play, size: 12, color: p.goldFg),
              label: Text(
                launching
                    ? copy.text('rooms.launchingEngineBtn', '...')
                    : copy.text('rooms.launchEngineBtn', 'Launch'),
              ),
            ),
          ],
        ],
      ),
    );
  }
}
