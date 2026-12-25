import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:material_ui/material_ui.dart';

import '../../l10n/app_copy.dart';
import '../../models/session_models.dart';
import '../../state/app_controller.dart';
import '../../theme/lmcp_theme.dart';
import '../../widgets/lmcp_widgets.dart';
import '../../widgets/status_dot.dart';
import '../chat/room_detail_screen.dart';
import '../chat/session_detail_screen.dart';

class MessagesTab extends StatefulWidget {
  const MessagesTab({super.key, required this.controller});

  final AppController controller;

  @override
  State<MessagesTab> createState() => _MessagesTabState();
}

class _MessagesTabState extends State<MessagesTab> {
  final TextEditingController _searchCtrl = TextEditingController();
  final Set<String> _collapsedGroups = <String>{};
  String _statusFilter = 'all'; // all | active | waiting | pinned

  @override
  void dispose() {
    _searchCtrl.dispose();
    super.dispose();
  }

  void _openSession(SessionSummary s) {
    widget.controller.openSession(s);
    Navigator.of(context).push(
      CupertinoPageRoute<void>(
        builder: (_) => SessionDetailScreen(
          controller: widget.controller,
          initialSummary: s,
        ),
      ),
    );
  }

  void _openRoom(RoomSummary r) {
    Navigator.of(context).push(
      CupertinoPageRoute<void>(
        builder: (_) => RoomDetailScreen(
          controller: widget.controller,
          room: r,
        ),
      ),
    );
  }

  bool _matchesFilter(SessionSummary s) {
    switch (_statusFilter) {
      case 'active':
        return s.status == 'running';
      case 'waiting':
        return s.status == 'waiting';
      case 'pinned':
        return s.pinned;
      default:
        return true;
    }
  }

  List<_ListEntry> _buildEntries(SessionsViewState st, AppCopy copy) {
    final q = st.searchQuery.trim().toLowerCase();
    final entries = <_ListEntry>[];

    // 1. Pending async ask_user questions banner
    if (st.pendingQuestions.isNotEmpty && _statusFilter == 'all') {
      entries.add(_ListEntry.questionBanner(st.pendingQuestions.first));
    }

    // 2. Group Rooms
    if (_statusFilter == 'all') {
      final rooms = q.isEmpty
          ? st.rooms
          : st.rooms.where((r) => r.name.toLowerCase().contains(q)).toList(growable: false);
      if (rooms.isNotEmpty) {
        entries.add(_ListEntry.sectionHeader(copy.text('rooms.roomsTag', 'ROOMS'), rooms.length, '__rooms__'));
        if (!_collapsedGroups.contains('__rooms__')) {
          for (final r in rooms) {
            entries.add(_ListEntry.room(r));
          }
        }
      }
    }

    // 3. Sessions (Recent or By-Project)
    final filtered = st.sessions.where((s) {
      if (s.archived) return false;
      if (!_matchesFilter(s)) return false;
      if (q.isEmpty) return true;
      return s.title.toLowerCase().contains(q) ||
          s.preview.toLowerCase().contains(q) ||
          s.projectName.toLowerCase().contains(q) ||
          s.engine.toLowerCase().contains(q);
    }).toList(growable: false);

    if (st.sessionView == 'projects' && q.isEmpty && st.projectGroups.isNotEmpty) {
      final byGroup = <String, List<SessionSummary>>{};
      for (final s in filtered) {
        (byGroup[s.projectKey] ??= <SessionSummary>[]).add(s);
      }
      for (final g in st.projectGroups) {
        final list = byGroup[g.key] ?? const <SessionSummary>[];
        if (list.isEmpty) continue;
        final label = g.name.isNotEmpty ? g.name : copy.text('nav.otherSessions', 'Other Sessions');
        entries.add(_ListEntry.sectionHeader(label, list.length, g.key));
        if (!_collapsedGroups.contains(g.key)) {
          for (final s in list) {
            entries.add(_ListEntry.session(s));
          }
        }
      }
      final knownKeys = st.projectGroups.map((e) => e.key).toSet();
      final extras = filtered.where((s) => !knownKeys.contains(s.projectKey)).toList(growable: false);
      if (extras.isNotEmpty) {
        entries.add(_ListEntry.sectionHeader(copy.text('nav.otherSessions', 'Other Sessions'), extras.length, '__extra__'));
        if (!_collapsedGroups.contains('__extra__')) {
          for (final s in extras) {
            entries.add(_ListEntry.session(s));
          }
        }
      }
    } else {
      final pinned = filtered.where((s) => s.pinned).toList(growable: false);
      final rest = filtered.where((s) => !s.pinned).toList(growable: false);
      if (pinned.isNotEmpty && _statusFilter == 'all' && q.isEmpty) {
        entries.add(_ListEntry.sectionHeader(copy.text('session.pinnedSection', 'Pinned'), pinned.length, '__pinned__'));
        if (!_collapsedGroups.contains('__pinned__')) {
          for (final s in pinned) {
            entries.add(_ListEntry.session(s));
          }
        }
      }
      for (final s in (pinned.isNotEmpty && _statusFilter == 'all' && q.isEmpty ? rest : filtered)) {
        entries.add(_ListEntry.session(s));
      }
    }
    return entries;
  }

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    return ValueListenableBuilder<AppCopy>(
      valueListenable: widget.controller.copy,
      builder: (context, copy, _) {
        return ValueListenableBuilder<SessionsViewState>(
          valueListenable: widget.controller.sessionsState,
          builder: (context, st, _) {
            final entries = _buildEntries(st, copy);
            final filters = <(String, String)>[
              ('all', copy.text('engines.all', 'All')),
              ('active', copy.text('status.running', 'Running')),
              ('waiting', copy.text('status.waiting', 'Waiting')),
              ('pinned', copy.text('session.pinnedSection', 'Pinned')),
            ];
            return Column(
              children: [
                // Compact single-row search + view toggle + status chips
                Container(
                  padding: const EdgeInsets.fromLTRB(12, 10, 12, 8),
                  decoration: BoxDecoration(
                    color: p.bg,
                    border: Border(bottom: BorderSide(color: p.border, width: 1)),
                  ),
                  child: Column(
                    children: [
                      Row(
                        children: [
                          Expanded(
                            child: SizedBox(
                              height: 36,
                              child: TextField(
                                controller: _searchCtrl,
                                onChanged: widget.controller.setSearchQuery,
                                style: TextStyle(fontSize: 14, color: p.fg),
                                decoration: InputDecoration(
                                  filled: true,
                                  fillColor: p.surface,
                                  hintText: copy.searchPlaceholder,
                                  prefixIcon: Icon(LucideIcons.search, size: 15, color: p.muted),
                                  prefixIconConstraints: const BoxConstraints(minWidth: 34, minHeight: 34),
                                  suffixIcon: st.searchQuery.isNotEmpty
                                      ? IconButton(
                                          padding: EdgeInsets.zero,
                                          onPressed: () {
                                            _searchCtrl.clear();
                                            widget.controller.setSearchQuery('');
                                          },
                                          icon: Icon(LucideIcons.x, size: 14, color: p.muted),
                                        )
                                      : null,
                                  contentPadding: const EdgeInsets.symmetric(horizontal: 10, vertical: 0),
                                ),
                              ),
                            ),
                          ),
                          const SizedBox(width: 8),
                          _ViewToggleButton(
                            isProjects: st.sessionView == 'projects',
                            onTap: () => widget.controller.setSessionView(
                              st.sessionView == 'projects' ? 'recent' : 'projects',
                            ),
                          ),
                        ],
                      ),
                      const SizedBox(height: 8),
                      SizedBox(
                        height: 28,
                        child: ListView.separated(
                          scrollDirection: Axis.horizontal,
                          itemCount: filters.length,
                          separatorBuilder: (_, _) => const SizedBox(width: 6),
                          itemBuilder: (context, i) {
                            final (id, label) = filters[i];
                            final active = _statusFilter == id;
                            return InkWell(
                              onTap: () => setState(() => _statusFilter = id),
                              borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
                              child: Container(
                                padding: const EdgeInsets.symmetric(horizontal: 10),
                                alignment: Alignment.center,
                                decoration: BoxDecoration(
                                  color: active ? p.goldSoft : p.surface,
                                  border: Border.all(
                                    color: active ? p.gold : p.border,
                                    width: 1,
                                  ),
                                  borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
                                ),
                                child: Text(
                                  label,
                                  style: TextStyle(
                                    fontSize: 13,
                                    fontWeight: active ? FontWeight.w600 : FontWeight.w500,
                                    color: active ? p.gold : p.muted,
                                    height: 1.0,
                                  ),
                                ),
                              ),
                            );
                          },
                        ),
                      ),
                    ],
                  ),
                ),
                if (st.error.isNotEmpty)
                  Container(
                    width: double.infinity,
                    padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                    color: p.err.withValues(alpha: 0.14),
                    child: Text(
                      st.error,
                      style: TextStyle(fontSize: 13, color: p.err),
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                    ),
                  ),
                Expanded(
                  child: RefreshIndicator(
                    color: p.gold,
                    backgroundColor: p.surface,
                    onRefresh: () => widget.controller.refreshBootstrap(force: true),
                    child: st.loading && entries.isEmpty
                        ? ListView(
                            physics: const AlwaysScrollableScrollPhysics(),
                            children: const [
                              SizedBox(height: 120),
                              Center(child: CircularProgressIndicator()),
                            ],
                          )
                        : entries.isEmpty
                            ? ListView(
                                physics: const AlwaysScrollableScrollPhysics(),
                                children: [
                                  const SizedBox(height: 120),
                                  Center(
                                    child: Text(
                                      copy.emptyTitle,
                                      style: TextStyle(fontSize: 14.5, color: p.muted),
                                    ),
                                  ),
                                ],
                              )
                            : CustomScrollView(
                                physics: const AlwaysScrollableScrollPhysics(),
                                scrollCacheExtent: const ScrollCacheExtent.pixels(600),
                                slivers: [
                                  SliverPadding(
                                    padding: const EdgeInsets.fromLTRB(12, 8, 12, 20),
                                    sliver: SliverList.builder(
                                      itemCount: entries.length,
                                      itemBuilder: (context, index) {
                                        final e = entries[index];
                                        if (e.question != null) {
                                          return RepaintBoundary(
                                            child: Padding(
                                              padding: const EdgeInsets.only(bottom: 8),
                                              child: _PendingQuestionCard(
                                                question: e.question!,
                                                controller: widget.controller,
                                              ),
                                            ),
                                          );
                                        }
                                        if (e.sectionTitle != null) {
                                          final collapsed = _collapsedGroups.contains(e.sectionKey);
                                          return RepaintBoundary(
                                            child: _GroupHeaderRow(
                                              title: e.sectionTitle!,
                                              count: e.sectionCount,
                                              collapsed: collapsed,
                                              onTap: () {
                                                setState(() {
                                                  if (collapsed) {
                                                    _collapsedGroups.remove(e.sectionKey);
                                                  } else {
                                                    _collapsedGroups.add(e.sectionKey!);
                                                  }
                                                });
                                              },
                                            ),
                                          );
                                        }
                                        if (e.room != null) {
                                          return RepaintBoundary(
                                            child: Padding(
                                              padding: const EdgeInsets.only(bottom: 8),
                                              child: _RoomListTile(
                                                room: e.room!,
                                                onTap: () => _openRoom(e.room!),
                                              ),
                                            ),
                                          );
                                        }
                                        final s = e.session!;
                                        return RepaintBoundary(
                                          child: Padding(
                                            padding: const EdgeInsets.only(bottom: 8),
                                            child: _SessionListTile(
                                              session: s,
                                              untitledLabel: copy.untitled,
                                              onTap: () => _openSession(s),
                                            ),
                                          ),
                                        );
                                      },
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
    );
  }
}

class _ListEntry {
  const _ListEntry._({
    this.session,
    this.room,
    this.question,
    this.sectionTitle,
    this.sectionKey,
    this.sectionCount = 0,
  });

  final SessionSummary? session;
  final RoomSummary? room;
  final PendingQuestion? question;
  final String? sectionTitle;
  final String? sectionKey;
  final int sectionCount;

  factory _ListEntry.session(SessionSummary s) => _ListEntry._(session: s);
  factory _ListEntry.room(RoomSummary r) => _ListEntry._(room: r);
  factory _ListEntry.questionBanner(PendingQuestion q) => _ListEntry._(question: q);
  factory _ListEntry.sectionHeader(String title, int count, String key) =>
      _ListEntry._(sectionTitle: title, sectionCount: count, sectionKey: key);
}

class _ViewToggleButton extends StatelessWidget {
  const _ViewToggleButton({required this.isProjects, required this.onTap});

  final bool isProjects;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
      child: Container(
        height: 36,
        width: 36,
        alignment: Alignment.center,
        decoration: BoxDecoration(
          color: isProjects ? p.goldSoft : p.surface,
          border: Border.all(color: isProjects ? p.gold : p.borderStrong, width: 1),
          borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
        ),
        child: Icon(
          isProjects ? LucideIcons.folderTree : LucideIcons.clock,
          size: 15,
          color: isProjects ? p.gold : p.muted,
        ),
      ),
    );
  }
}

class _GroupHeaderRow extends StatelessWidget {
  const _GroupHeaderRow({
    required this.title,
    required this.count,
    required this.collapsed,
    required this.onTap,
  });

  final String title;
  final int count;
  final bool collapsed;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    return InkWell(
      onTap: onTap,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(2, 6, 2, 6),
        child: Row(
          children: [
            Icon(
              collapsed ? LucideIcons.chevronRight : LucideIcons.chevronDown,
              size: 14,
              color: p.muted,
            ),
            const SizedBox(width: 5),
            Expanded(
              child: Text(
                '[ $title · $count ]',
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: LmcpTheme.monoStyle(
                  fontSize: 13,
                  fontWeight: FontWeight.w600,
                  color: p.muted,
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _SessionListTile extends StatelessWidget {
  const _SessionListTile({
    required this.session,
    required this.untitledLabel,
    required this.onTap,
  });

  final SessionSummary session;
  final String untitledLabel;
  final VoidCallback onTap;

  static String _formatRelTime(String iso) {
    if (iso.isEmpty) return '';
    final dt = DateTime.tryParse(iso);
    if (dt == null) return '';
    final diff = DateTime.now().difference(dt.toLocal());
    if (diff.inSeconds < 60) return 'now';
    if (diff.inMinutes < 60) return '${diff.inMinutes}m';
    if (diff.inHours < 24) return '${diff.inHours}h';
    return '${diff.inDays}d';
  }

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    final title = session.title.trim().isNotEmpty ? session.title.trim() : untitledLabel;
    final rel = _formatRelTime(session.updatedAt);
    final subParts = <String>[
      if (session.projectName.trim().isNotEmpty) session.projectName.trim(),
      if (session.preview.trim().isNotEmpty) session.preview.trim().replaceAll('\n', ' '),
    ];
    final subLine = subParts.join(' · ');

    return LmcpCard(
      borderColor: session.status == 'running'
          ? p.gold.withValues(alpha: 0.45)
          : p.border,
      child: InkWell(
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.all(10),
          child: Row(
            children: [
              EngineBrandIcon(
                engine: session.engine,
                size: 18,
                framed: true,
                frameSize: 34,
              ),
              const SizedBox(width: 10),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        StatusDot(status: session.status, size: 7),
                        const SizedBox(width: 6),
                        Expanded(
                          child: Text(
                            title,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(
                              fontSize: 14.5,
                              fontWeight: FontWeight.w600,
                              color: p.fg,
                            ),
                          ),
                        ),
                        if (session.pinned) ...[
                          const SizedBox(width: 4),
                          Icon(LucideIcons.pin, size: 12.5, color: p.gold),
                        ],
                        if (rel.isNotEmpty) ...[
                          const SizedBox(width: 8),
                          Text(
                            rel,
                            style: LmcpTheme.monoStyle(fontSize: 13, color: p.muted),
                          ),
                        ],
                      ],
                    ),
                    const SizedBox(height: 3),
                    Text(
                      subLine.isNotEmpty ? subLine : EngineBadge.displayName(session.engine),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(fontSize: 13, color: p.muted),
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _RoomListTile extends StatelessWidget {
  const _RoomListTile({required this.room, required this.onTap});

  final RoomSummary room;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    return LmcpCard(
      child: InkWell(
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.all(10),
          child: Row(
            children: [
              const RoomAvatarGrid(size: 34),
              const SizedBox(width: 10),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      room.name,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(fontSize: 14.5, fontWeight: FontWeight.w600, color: p.fg),
                    ),
                    if (room.lastMessagePreview.isNotEmpty) ...[
                      const SizedBox(height: 2),
                      Text(
                        room.lastMessagePreview,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(fontSize: 13, color: p.muted),
                      ),
                    ],
                  ],
                ),
              ),
              const SizedBox(width: 8),
              Text(
                '${room.memberCount}',
                style: LmcpTheme.monoStyle(fontSize: 13, color: p.muted),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _PendingQuestionCard extends StatelessWidget {
  const _PendingQuestionCard({
    required this.question,
    required this.controller,
  });

  final PendingQuestion question;
  final AppController controller;

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    return LmcpCard(
      color: p.surface,
      borderColor: p.borderStrong,
      child: Container(
        padding: const EdgeInsets.fromLTRB(10, 10, 10, 10),
        decoration: BoxDecoration(
          border: Border(left: BorderSide(color: p.gold, width: 3)),
        ),
        child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              const StatusDot(status: 'waiting', size: 7),
              const SizedBox(width: 6),
              Text(
                '@${question.callerAgent}',
                style: LmcpTheme.monoStyle(
                  fontSize: 13,
                  color: p.gold,
                  fontWeight: FontWeight.w600,
                ),
              ),
              const Spacer(),
              InkWell(
                onTap: () => controller.api
                    .dismissQuestion(question.id)
                    .then((_) => controller.refreshBootstrap(force: true)),
                child: Icon(LucideIcons.x, size: 15, color: p.muted),
              ),
            ],
          ),
          const SizedBox(height: 6),
          Text(
            question.title,
            style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: p.fg),
          ),
          if (question.options.isNotEmpty) ...[
            const SizedBox(height: 8),
            Wrap(
              spacing: 6,
              runSpacing: 6,
              children: [
                for (final opt in question.options)
                  OutlinedButton(
                    style: OutlinedButton.styleFrom(
                      minimumSize: const Size(0, 32),
                      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
                    ),
                    onPressed: () async {
                      await controller.api.answerQuestion(question.id, selectedOptions: <String>[opt]);
                      await controller.refreshBootstrap(force: true);
                    },
                    child: Text(opt, style: const TextStyle(fontSize: 13)),
                  ),
              ],
            ),
          ],
        ],
      ),
      ),
    );
  }
}
