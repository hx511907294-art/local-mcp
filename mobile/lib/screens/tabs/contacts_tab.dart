import 'package:material_ui/material_ui.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

import '../../l10n/app_copy.dart';
import '../../state/app_controller.dart';
import '../../theme/lmcp_theme.dart';
import '../../widgets/status_dot.dart';

class ContactsTab extends StatelessWidget {
  const ContactsTab({super.key, required this.controller});

  final AppController controller;

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    return ValueListenableBuilder<AppCopy>(
      valueListenable: controller.copy,
      builder: (context, copy, _) {
        return ValueListenableBuilder<ContactsViewState>(
          valueListenable: controller.contactsState,
          builder: (context, st, _) {
            final externalPeers = st.peers.where((d) => d.contactType == 'contact').toList(growable: false);
            return RefreshIndicator(
              color: p.gold,
              onRefresh: () async {
                await controller.refreshBootstrap(force: true);
                await controller.refreshContacts();
              },
              child: CustomScrollView(
                physics: const AlwaysScrollableScrollPhysics(),
                slivers: [
                  if (st.bots.isNotEmpty) ...[
                    _SectionSliverHeader(title: copy.text('rooms.contactsBotsTag', 'Bots')),
                    SliverList.builder(
                      itemCount: st.bots.length,
                      itemBuilder: (context, i) {
                        final b = st.bots[i];
                        return RepaintBoundary(
                          child: _ContactRow(
                            icon: LucideIcons.bot,
                            title: b.name,
                            subtitle: b.description.isNotEmpty ? b.description : EngineBadge.displayName(b.engine),
                            status: 'online',
                          ),
                        );
                      },
                    ),
                  ],
                  if (externalPeers.isNotEmpty) ...[
                    _SectionSliverHeader(title: copy.text('rooms.contactsExternalTag', 'External Agents')),
                    SliverList.builder(
                      itemCount: externalPeers.length,
                      itemBuilder: (context, i) {
                        final peer = externalPeers[i];
                        return RepaintBoundary(
                          child: _ContactRow(
                            icon: LucideIcons.userCheck,
                            title: peer.alias,
                            subtitle: peer.deviceId,
                            status: peer.online ? 'online' : 'offline',
                          ),
                        );
                      },
                    ),
                  ],
                  _SectionSliverHeader(title: copy.text('rooms.contactsEnginesTag', 'AI Engines')),
                  if (st.engines.isEmpty)
                    SliverToBoxAdapter(
                      child: Padding(
                        padding: const EdgeInsets.all(20),
                        child: Text(
                          copy.text('rooms.noInstalledEnginesHint', 'No installed AI engines available'),
                          style: TextStyle(fontSize: 14, color: p.muted),
                        ),
                      ),
                    )
                  else
                    SliverList.builder(
                      itemCount: st.engines.length,
                      itemBuilder: (context, i) {
                        final e = st.engines[i];
                        final statusStr = e.available || e.running ? 'online' : (e.installed ? 'waiting' : 'offline');
                        return RepaintBoundary(
                          child: _ContactRow(
                            icon: LucideIcons.cpu,
                            title: EngineBadge.displayName(e.engine),
                            subtitle: e.available
                                ? copy.text('rooms.contactsOnlineTag', 'Ready')
                                : (e.issue.isNotEmpty ? e.issue : copy.text('rooms.contactsOfflineTag', 'Stopped')),
                            status: statusStr,
                            trailing: (!e.available && e.canLaunch)
                                ? OutlinedButton(
                                    style: OutlinedButton.styleFrom(
                                      minimumSize: const Size(0, 32),
                                      padding: const EdgeInsets.symmetric(horizontal: 10),
                                    ),
                                    onPressed: () async {
                                      await controller.api.launchEngine(e.engine);
                                      await controller.refreshBootstrap(force: true);
                                    },
                                    child: Text(copy.text('rooms.launchEngineBtn', 'Launch')),
                                  )
                                : null,
                          ),
                        );
                      },
                    ),
                  const SliverToBoxAdapter(child: SizedBox(height: 24)),
                ],
              ),
            );
          },
        );
      },
    );
  }
}

class _SectionSliverHeader extends StatelessWidget {
  const _SectionSliverHeader({required this.title});

  final String title;

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    return SliverToBoxAdapter(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(12, 14, 12, 6),
        child: Text(
          title.toUpperCase(),
          style: TextStyle(
            fontSize: 13,
            fontFamily: 'monospace',
            fontWeight: FontWeight.w600,
            color: p.muted,
          ),
        ),
      ),
    );
  }
}

class _ContactRow extends StatelessWidget {
  const _ContactRow({
    required this.icon,
    required this.title,
    required this.subtitle,
    required this.status,
    this.trailing,
  });

  final IconData icon;
  final String title;
  final String subtitle;
  final String status;
  final Widget? trailing;

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
      decoration: BoxDecoration(
        color: p.surface,
        border: Border(bottom: BorderSide(color: p.border, width: 0.7)),
      ),
      child: Row(
        children: [
          Container(
            width: 34,
            height: 34,
            alignment: Alignment.center,
            decoration: BoxDecoration(
              color: p.elevated,
              border: Border.all(color: p.borderStrong, width: 1),
              borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
            ),
            child: Icon(icon, size: 16, color: p.fg),
          ),
          const SizedBox(width: 10),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    StatusDot(status: status, size: 7),
                    const SizedBox(width: 6),
                    Expanded(
                      child: Text(
                        title,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(fontSize: 14.5, fontWeight: FontWeight.w600, color: p.fg),
                      ),
                    ),
                  ],
                ),
                if (subtitle.isNotEmpty)
                  Text(
                    subtitle,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(fontSize: 13, color: p.muted),
                  ),
              ],
            ),
          ),
          if (trailing != null) ...[
            const SizedBox(width: 8),
            trailing!,
          ],
        ],
      ),
    );
  }
}
