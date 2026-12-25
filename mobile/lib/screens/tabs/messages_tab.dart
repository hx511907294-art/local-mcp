import 'dart:math' as math;

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:material_ui/material_ui.dart';

import '../../l10n/app_copy.dart';
import '../../models/session_models.dart';
import '../../state/app_controller.dart';
import '../../theme/lmcp_theme.dart';
import '../../widgets/lmcp_widgets.dart';
import '../../widgets/session_action_sheet.dart';
import '../../widgets/status_dot.dart';
import '../chat/session_detail_screen.dart';

/// Session List tab aligned 1:1 with Web `/remote/chat` screenshots:
/// - `01_messages_projects_default.png` (flat compact 2-line rows, collapsible project headers with `● running`, `📌 pinned`, count, `+`)
/// - `04_messages_filter_drawer.png` / `05` / `06` (filter drawer with Devices, Engine & Project multi-select combos, Running-only, Projects/Recent toggle, Collapse all)
/// - `07_messages_recent_view.png` (Recent flat list with project/worktree badges & `↳ 1 运行中` subagent pill)
/// - `08_messages_pane_more_menu.png` (Refresh / Pause refresh / Bot Templates / Batch Select)
/// - `09_messages_batch_mode.png` / `09b` (Checkboxes + bottom batch action bar)
/// - `10_messages_session_action_sheet.png` / `11` (Full row `···` action sheet)
class MessagesTab extends StatefulWidget {
  const MessagesTab({
    super.key,
    required this.controller,
    this.onNewDraftInProject,
    this.onOpenAddDevice,
  });

  final AppController controller;
  final void Function(String projectPath, String projectName)? onNewDraftInProject;
  final VoidCallback? onOpenAddDevice;

  @override
  State<MessagesTab> createState() => _MessagesTabState();
}

class _MessagesTabState extends State<MessagesTab> {
  final TextEditingController _searchCtrl = TextEditingController();
  final GlobalKey _moreBtnKey = GlobalKey();
  final Set<String> _collapsedGroups = <String>{};
  bool _filterDrawerOpen = false;
  bool _moreMenuOpen = false;
  bool _inboxExpanded = false;

  @override
  void initState() {
    super.initState();
    _filterDrawerOpen = widget.controller.messagesFilterDrawerOpen.value;
    widget.controller.messagesFilterDrawerOpen.addListener(_onFilterDrawerExternal);
  }

  void _onFilterDrawerExternal() {
    final ext = widget.controller.messagesFilterDrawerOpen.value;
    if (ext != _filterDrawerOpen && mounted) {
      setState(() => _filterDrawerOpen = ext);
    }
  }

  void _setFilterDrawer(bool open) {
    if (widget.controller.messagesFilterDrawerOpen.value != open) {
      widget.controller.messagesFilterDrawerOpen.value = open;
    }
    if (_filterDrawerOpen != open && mounted) {
      setState(() => _filterDrawerOpen = open);
    }
  }

  @override
  void dispose() {
    widget.controller.messagesFilterDrawerOpen.removeListener(_onFilterDrawerExternal);
    _searchCtrl.dispose();
    super.dispose();
  }

  void _openSession(SessionSummary s) {
    if (widget.controller.sessionsState.value.batchMode) {
      widget.controller.toggleBatchSelect(s.id);
      return;
    }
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

  List<SessionSummary> _applyFilters(SessionsViewState st, {bool archivedMode = false}) {
    return st.sessions.where((s) {
      if (archivedMode ? !s.archived : s.archived) return false;
      if (st.runningOnly && s.status != 'running' && s.status != 'waiting') return false;
      if (st.statusFilter == 'waiting' && s.status != 'waiting') return false;
      if (st.engineFilters.isNotEmpty && !st.engineFilters.contains(s.engine)) return false;
      if (st.projectFilters.isNotEmpty && !st.projectFilters.contains(s.projectKey)) return false;
      if (st.deviceFilters.isNotEmpty) {
        final effDevId = s.sourceDeviceId.isNotEmpty ? s.sourceDeviceId : st.deviceId;
        if (effDevId.isEmpty || !st.deviceFilters.contains(effDevId)) {
          return false;
        }
      }
      // Search queries are executed server-side (matching full message body as well
      // as title/preview); do not re-filter by title/preview alone on the client.
      return true;
    }).toList(growable: false);
  }

  Future<void> _showPaneMoreMenu(AppCopy copy, SessionsViewState st) async {
    final p = context.lmcp;
    final box = _moreBtnKey.currentContext?.findRenderObject() as RenderBox?;
    final overlay = Overlay.of(context).context.findRenderObject() as RenderBox;
    final pos = box != null
        ? RelativeRect.fromRect(
            Rect.fromPoints(
              box.localToGlobal(Offset(0, box.size.height + 6), ancestor: overlay),
              box.localToGlobal(Offset(box.size.width, box.size.height + 6), ancestor: overlay),
            ),
            Offset.zero & overlay.size,
          )
        : const RelativeRect.fromLTRB(160, 100, 12, 0);

    _setFilterDrawer(false);
    setState(() {
      _moreMenuOpen = true;
    });
    final pick = await showMenu<String>(
      context: context,
      position: pos,
      color: p.surface,
      elevation: 8,
      constraints: const BoxConstraints(minWidth: 196, maxWidth: 224),
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
        side: BorderSide(color: p.borderStrong),
      ),
      items: [
        PopupMenuItem<String>(
          value: 'refresh',
          height: 42,
          child: Row(
            children: [
              Icon(LucideIcons.refreshCw, size: 16, color: p.fg),
              const SizedBox(width: 10),
              Text(copy.refresh, style: TextStyle(fontSize: 14.5, color: p.fg)),
            ],
          ),
        ),
        PopupMenuItem<String>(
          value: 'pause',
          height: 42,
          child: Row(
            children: [
              Icon(st.listRefreshPaused ? LucideIcons.play : LucideIcons.pause, size: 16, color: p.fg),
              const SizedBox(width: 10),
              Text(
                st.listRefreshPaused
                    ? copy.text('session.resumeRefresh', '恢复刷新')
                    : copy.text('session.pauseRefresh', '暂停刷新'),
                style: TextStyle(fontSize: 14.5, color: p.fg),
              ),
            ],
          ),
        ),
        PopupMenuItem<String>(
          value: 'templates',
          height: 42,
          child: Row(
            children: [
              Icon(LucideIcons.slidersHorizontal, size: 16, color: p.fg),
              const SizedBox(width: 10),
              Text(copy.text('rooms.templatesTitle', 'Bot 模板管理'), style: TextStyle(fontSize: 14.5, color: p.fg)),
            ],
          ),
        ),
        PopupMenuItem<String>(
          value: 'batch',
          height: 42,
          child: Row(
            children: [
              Icon(st.batchMode ? LucideIcons.check : LucideIcons.squareCheck, size: 16, color: p.fg),
              const SizedBox(width: 10),
              Text(
                st.batchMode
                    ? copy.text('session.batchDone', '完成')
                    : copy.text('session.batchSelect', '批量选择'),
                style: TextStyle(fontSize: 14.5, color: p.fg),
              ),
            ],
          ),
        ),
      ],
    );
    if (mounted) setState(() => _moreMenuOpen = false);

    switch (pick) {
      case 'refresh':
        await widget.controller.refreshBootstrap(force: true);
        break;
      case 'pause':
        widget.controller.toggleListRefreshPaused();
        break;
      case 'templates':
        widget.controller.activeTabIndex.value = 1;
        break;
      case 'batch':
        widget.controller.setBatchMode(!st.batchMode);
        break;
    }
  }

  void _openEngineFilterSheet(SessionsViewState st, AppCopy copy) {
    final counts = <String, int>{};
    for (final s in st.sessions.where((e) => !e.archived)) {
      counts[s.engine] = (counts[s.engine] ?? 0) + 1;
    }
    final items = counts.entries.toList()
      ..sort((a, b) => b.value.compareTo(a.value));
    _showMultiSelectSheet(
      title: copy.text('workbench.engineFilterLabel', '选择引擎'),
      searchHint: copy.text('workbench.engineSearchPlaceholder', '搜索引擎...'),
      allLabel: copy.text('engines.all', '全部'),
      allCount: st.totalMatching > 0 ? st.totalMatching : st.sessions.length,
      entries: [
        for (final e in items) _MultiOpt(e.key, EngineBadge.displayName(e.key), e.value, engineIcon: e.key),
      ],
      isEngineFilter: true,
      onToggle: widget.controller.toggleEngineFilter,
      onClear: widget.controller.clearEngineFilters,
    );
  }

  void _openProjectFilterSheet(SessionsViewState st, AppCopy copy) {
    final entries = <_MultiOpt>[];
    for (final g in st.projectGroups) {
      if (g.totalCount <= 0) continue;
      final name = g.name.isNotEmpty ? g.name : copy.text('workbench.ungroupedProject', '其他会话');
      entries.add(_MultiOpt(g.key, name, g.totalCount));
    }
    _showMultiSelectSheet(
      title: copy.text('session.projectFilterLabel', '选择项目'),
      searchHint: copy.text('workbench.projectSearchPlaceholder', '搜索项目或路径...'),
      allLabel: copy.text('session.allProjects', '全部项目'),
      allCount: st.totalMatching > 0 ? st.totalMatching : st.sessions.length,
      entries: entries,
      isEngineFilter: false,
      onToggle: widget.controller.toggleProjectFilter,
      onClear: widget.controller.clearProjectFilters,
    );
  }

  void _showMultiSelectSheet({
    required String title,
    required String searchHint,
    required String allLabel,
    required int allCount,
    required List<_MultiOpt> entries,
    required bool isEngineFilter,
    required ValueChanged<String> onToggle,
    required VoidCallback onClear,
  }) {
    final p = context.lmcp;
    final queryCtrl = TextEditingController();
    showModalBottomSheet<void>(
      context: context,
      backgroundColor: p.surface,
      isScrollControlled: true,
      shape: RoundedRectangleBorder(
        borderRadius: const BorderRadius.vertical(top: Radius.circular(LmcpTheme.radiusMd)),
        side: BorderSide(color: p.borderStrong),
      ),
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setSheetState) {
          final q = queryCtrl.text.trim().toLowerCase();
          final filtered = q.isEmpty
              ? entries
              : entries.where((e) => e.label.toLowerCase().contains(q) || e.id.toLowerCase().contains(q)).toList(growable: false);
          final localSel = widget.controller.sessionsState.value;
          final activeSel = isEngineFilter ? localSel.engineFilters : localSel.projectFilters;
          return SafeArea(
            child: ConstrainedBox(
              constraints: BoxConstraints(maxHeight: MediaQuery.sizeOf(ctx).height * 0.65),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Padding(
                    padding: const EdgeInsets.fromLTRB(12, 12, 8, 8),
                    child: Row(
                      children: [
                        Expanded(
                          child: SizedBox(
                            height: 36,
                            child: TextField(
                              controller: queryCtrl,
                              onChanged: (_) => setSheetState(() {}),
                              style: TextStyle(fontSize: 14, color: p.fg),
                              decoration: InputDecoration(
                                hintText: searchHint,
                                contentPadding: const EdgeInsets.symmetric(horizontal: 10),
                              ),
                            ),
                          ),
                        ),
                        IconButton(
                          icon: Icon(LucideIcons.x, size: 18, color: p.muted),
                          onPressed: () => Navigator.of(ctx).pop(),
                        ),
                      ],
                    ),
                  ),
                  Divider(color: p.border, height: 1),
                  Flexible(
                    child: ListView(
                      shrinkWrap: true,
                      children: [
                        _ComboCheckRow(
                          label: allLabel,
                          count: allCount,
                          checked: activeSel.isEmpty,
                          onTap: () {
                            onClear();
                            setSheetState(() {});
                          },
                        ),
                        for (final e in filtered)
                          _ComboCheckRow(
                            label: e.label,
                            count: e.count,
                            checked: activeSel.contains(e.id),
                            engineIcon: e.engineIcon,
                            onTap: () {
                              onToggle(e.id);
                              setSheetState(() {});
                            },
                          ),
                      ],
                    ),
                  ),
                ],
              ),
            ),
          );
        },
      ),
    ).whenComplete(queryCtrl.dispose);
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
            final filtered = _applyFilters(st, archivedMode: st.showArchived);
            final archivedCount = st.sessions.where((s) => s.archived).length;
            final hasFilterDot = st.hasActiveFilters;
            final waitingTotal = st.waitingCount > 0
                ? st.waitingCount
                : st.sessions.where((s) => !s.archived && s.status == 'waiting').length;
            final showWaitingBar = waitingTotal > 0 || st.statusFilter == 'waiting';

            final rows = _buildRows(st, filtered, copy, archivedCount);

            return Column(
              children: [
                // Search + Filter + More bar matching `01_messages_projects_default.png`
                Container(
                  padding: const EdgeInsets.fromLTRB(12, 10, 12, 8),
                  decoration: BoxDecoration(
                    color: p.bg,
                    border: Border(bottom: BorderSide(color: p.border, width: 1)),
                  ),
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      SizedBox(
                        height: 36,
                        child: Row(
                          children: [
                            Expanded(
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
                            const SizedBox(width: 6),
                            // Filter Funnel button
                            Stack(
                              clipBehavior: Clip.none,
                              children: [
                                InkWell(
                                  onTap: () => _setFilterDrawer(!_filterDrawerOpen),
                                  borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
                                  child: Container(
                                    width: 36,
                                    height: 36,
                                    alignment: Alignment.center,
                                    decoration: BoxDecoration(
                                      color: (_filterDrawerOpen || hasFilterDot) ? p.goldSoft : p.surface,
                                      border: Border.all(
                                        color: (_filterDrawerOpen || hasFilterDot) ? p.gold : p.borderStrong,
                                        width: 1,
                                      ),
                                      borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
                                    ),
                                    child: Icon(
                                      LucideIcons.filter,
                                      size: 16,
                                      color: (_filterDrawerOpen || hasFilterDot) ? p.gold : p.muted,
                                    ),
                                  ),
                                ),
                                if (hasFilterDot && st.deviceFilters.isEmpty)
                                  Positioned(
                                    top: 5,
                                    right: 5,
                                    child: Container(
                                      width: 6,
                                      height: 6,
                                      decoration: BoxDecoration(color: p.gold, shape: BoxShape.circle),
                                    ),
                                  ),
                                if (st.deviceFilters.isNotEmpty)
                                  Positioned(
                                    top: -3,
                                    right: -3,
                                    child: Container(
                                      padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 1),
                                      decoration: BoxDecoration(
                                        color: p.gold,
                                        borderRadius: BorderRadius.circular(2),
                                      ),
                                      child: Text(
                                        '${st.deviceFilters.length}',
                                        style: LmcpTheme.monoStyle(fontSize: 10.5, fontWeight: FontWeight.w700, color: p.goldFg, height: 1.0),
                                      ),
                                    ),
                                  ),
                              ],
                            ),
                            const SizedBox(width: 6),
                            // Pane More (...) button
                            Stack(
                              clipBehavior: Clip.none,
                              children: [
                                InkWell(
                                  key: _moreBtnKey,
                                  onTap: () => _showPaneMoreMenu(copy, st),
                                  borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
                                  child: Container(
                                    width: 36,
                                    height: 36,
                                    alignment: Alignment.center,
                                    decoration: BoxDecoration(
                                      color: (_moreMenuOpen || st.batchMode || st.listRefreshPaused) ? p.elevated : p.surface,
                                      border: Border.all(
                                        color: (_moreMenuOpen || st.batchMode || st.listRefreshPaused) ? p.borderStrong : p.borderStrong,
                                        width: 1,
                                      ),
                                      borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
                                    ),
                                    child: Icon(LucideIcons.ellipsis, size: 17, color: p.muted),
                                  ),
                                ),
                                if (st.batchMode || st.listRefreshPaused)
                                  Positioned(
                                    top: 5,
                                    right: 5,
                                    child: Container(
                                      width: 6,
                                      height: 6,
                                      decoration: BoxDecoration(color: p.gold, shape: BoxShape.circle),
                                    ),
                                  ),
                              ],
                            ),
                          ],
                        ),
                      ),
                      // Conditional pending ask_user questions inbox banner
                      if (!st.showArchived)
                        Builder(
                          builder: (context) {
                            final pendingQs = st.pendingQuestions
                                .where((q) => q.status == 'pending')
                                .toList(growable: false);
                            if (pendingQs.isEmpty) return const SizedBox.shrink();
                            final isZh = copy.localeCode.startsWith('zh');
                            return Padding(
                              padding: const EdgeInsets.only(top: 8),
                              child: Container(
                                decoration: BoxDecoration(
                                  color: p.surface,
                                  border: Border.all(color: p.gold.withValues(alpha: 0.75)),
                                  borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
                                ),
                                child: Column(
                                  mainAxisSize: MainAxisSize.min,
                                  crossAxisAlignment: CrossAxisAlignment.stretch,
                                  children: [
                                    InkWell(
                                      onTap: () => setState(() => _inboxExpanded = !_inboxExpanded),
                                      child: Padding(
                                        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                                        child: Row(
                                          children: [
                                            const StatusDot(status: 'waiting', size: 7),
                                            const SizedBox(width: 8),
                                            Text(
                                              isZh ? '待处理提问' : 'Pending Questions',
                                              style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: p.gold),
                                            ),
                                            const SizedBox(width: 6),
                                            Text(
                                              '${pendingQs.length}',
                                              style: LmcpTheme.monoStyle(fontSize: 13, fontWeight: FontWeight.w700, color: p.gold),
                                            ),
                                            const Spacer(),
                                            Icon(
                                              _inboxExpanded ? LucideIcons.chevronUp : LucideIcons.chevronDown,
                                              size: 14,
                                              color: p.gold,
                                            ),
                                          ],
                                        ),
                                      ),
                                    ),
                                    if (_inboxExpanded)
                                      for (final pq in pendingQs)
                                        _PendingQuestionInboxCard(
                                          question: pq,
                                          controller: widget.controller,
                                          isZh: isZh,
                                          onJumpToSession: pq.sessionKey.isNotEmpty
                                              ? () {
                                                  final matched = st.sessions
                                                      .where((s) => s.id == pq.sessionKey)
                                                      .firstOrNull;
                                                  if (matched != null) _openSession(matched);
                                                }
                                              : null,
                                        ),
                                  ],
                                ),
                              ),
                            );
                          },
                        ),
                      // Conditional waiting banner (`.status-summary-bar`)
                      if (showWaitingBar && !st.showArchived) ...[
                        const SizedBox(height: 8),
                        InkWell(
                          onTap: () => widget.controller.toggleStatusFilter('waiting'),
                          borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
                          child: Container(
                            width: double.infinity,
                            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 7),
                            decoration: BoxDecoration(
                              color: st.statusFilter == 'waiting' ? p.warn.withValues(alpha: 0.2) : p.surface,
                              border: Border.all(color: p.warn.withValues(alpha: 0.65)),
                              borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
                            ),
                            child: Row(
                              children: [
                                const StatusDot(status: 'waiting', size: 7),
                                const SizedBox(width: 8),
                                Text(
                                  copy.text('status.waitingQuestion', '等待确认'),
                                  style: TextStyle(fontSize: 13, fontWeight: FontWeight.w500, color: p.warn),
                                ),
                                const SizedBox(width: 6),
                                Text(
                                  '$waitingTotal',
                                  style: LmcpTheme.monoStyle(fontSize: 13, fontWeight: FontWeight.w700, color: p.warn),
                                ),
                                const Spacer(),
                                Icon(
                                  st.statusFilter == 'waiting' ? LucideIcons.x : LucideIcons.chevronRight,
                                  size: 14,
                                  color: p.warn,
                                ),
                              ],
                            ),
                          ),
                        ),
                      ],
                    ],
                  ),
                ),
                // Expanded Filter Drawer matching `04_messages_filter_drawer.png`
                if (_filterDrawerOpen)
                  _FilterDrawerPanel(
                    controller: widget.controller,
                    st: st,
                    copy: copy,
                    onPickEngine: () => _openEngineFilterSheet(st, copy),
                    onPickProject: () => _openProjectFilterSheet(st, copy),
                    onAddDevice: () {
                      _setFilterDrawer(false);
                      widget.onOpenAddDevice?.call();
                    },
                    onToggleAllCollapse: () {
                      setState(() {
                        final allKeys = st.projectGroups.map((g) => g.key).toList();
                        if (_collapsedGroups.length < allKeys.length) {
                          _collapsedGroups.addAll(allKeys);
                          _collapsedGroups.add('__pinned__');
                        } else {
                          _collapsedGroups.clear();
                        }
                      });
                    },
                    hasExpandedProjects: st.projectGroups.any((g) => !_collapsedGroups.contains(g.key)),
                  ),
                // Archived header bar when viewing archived
                if (st.showArchived)
                  Container(
                    padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                    decoration: BoxDecoration(
                      color: p.surface,
                      border: Border(bottom: BorderSide(color: p.border)),
                    ),
                    child: Row(
                      children: [
                        Icon(LucideIcons.archive, size: 15, color: p.muted),
                        const SizedBox(width: 8),
                        Text(
                          copy.fmt('session.archivedHeader', <String, Object>{'n': filtered.length}, '已归档 (${filtered.length})'),
                          style: TextStyle(fontSize: 13.5, fontWeight: FontWeight.w600, color: p.fg),
                        ),
                        const Spacer(),
                        OutlinedButton(
                          style: OutlinedButton.styleFrom(
                            minimumSize: const Size(0, 30),
                            padding: const EdgeInsets.symmetric(horizontal: 10),
                          ),
                          onPressed: () => widget.controller.setShowArchived(false),
                          child: Text(copy.text('session.archivedBack', '返回'), style: const TextStyle(fontSize: 13)),
                        ),
                      ],
                    ),
                  ),
                if (st.error.isNotEmpty)
                  Container(
                    width: double.infinity,
                    padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                    color: p.err.withValues(alpha: 0.14),
                    child: Text(st.error, style: TextStyle(fontSize: 13, color: p.err), maxLines: 2),
                  ),
                Expanded(
                  child: RefreshIndicator(
                    color: p.gold,
                    backgroundColor: p.surface,
                    onRefresh: () async {
                      await widget.controller.refreshBootstrap(force: true);
                      await widget.controller.refreshPendingQuestions();
                    },
                    child: st.loading && st.sessions.isEmpty
                        ? ListView(
                            physics: const AlwaysScrollableScrollPhysics(),
                            children: const [SizedBox(height: 120), Center(child: CircularProgressIndicator())],
                          )
                        : rows.isEmpty
                            ? ListView(
                                physics: const AlwaysScrollableScrollPhysics(),
                                children: [
                                  const SizedBox(height: 120),
                                  Center(
                                    child: Text(
                                      st.hasActiveFilters || st.searchQuery.isNotEmpty
                                          ? copy.text('session.noMatchTitle', '没有匹配的会话')
                                          : copy.emptyTitle,
                                      style: TextStyle(fontSize: 14.5, color: p.muted),
                                    ),
                                  ),
                                ],
                              )
                            : CustomScrollView(
                                key: PageStorageKey<String>('lmcp_msg_scroll_${st.sessionView}_${st.showArchived}'),
                                physics: const AlwaysScrollableScrollPhysics(),
                                scrollCacheExtent: const ScrollCacheExtent.pixels(600),
                                slivers: [
                                  SliverPadding(
                                    padding: const EdgeInsets.fromLTRB(0, 4, 0, 20),
                                    sliver: SliverList.builder(
                                      addAutomaticKeepAlives: false,
                                      addRepaintBoundaries: false,
                                      itemCount: rows.length,
                                      itemBuilder: (context, idx) {
                                        final row = rows[idx];
                                        if (row.section != null) {
                                          final g = row.section!;
                                          final collapsed = _collapsedGroups.contains(g.key);
                                          return RepaintBoundary(
                                            child: _ProjectSectionHeader(
                                              group: g,
                                              collapsed: collapsed,
                                              canAdd: widget.controller.sessionsState.value.canDispatchAgents &&
                                                  !g.isUngrouped &&
                                                  !g.isPinnedSection &&
                                                  (g.rawPath.isNotEmpty || g.isTempSessions),
                                              onToggle: () {
                                                setState(() {
                                                  if (collapsed) {
                                                    _collapsedGroups.remove(g.key);
                                                  } else {
                                                    _collapsedGroups.add(g.key);
                                                  }
                                                });
                                              },
                                              onAdd: () => widget.onNewDraftInProject?.call(
                                                g.isTempSessions ? '' : g.rawPath,
                                                g.isTempSessions ? '' : g.label,
                                              ),
                                            ),
                                          );
                                        }
                                        if (row.isArchivedToggle) {
                                          return Padding(
                                            padding: const EdgeInsets.fromLTRB(12, 10, 12, 4),
                                            child: InkWell(
                                              onTap: () => widget.controller.setShowArchived(true),
                                              child: LmcpDashedCard(
                                                padding: const EdgeInsets.symmetric(vertical: 8),
                                                child: Row(
                                                  mainAxisAlignment: MainAxisAlignment.center,
                                                  children: [
                                                    Icon(LucideIcons.archive, size: 14, color: p.muted),
                                                    const SizedBox(width: 6),
                                                    Text(
                                                      copy.fmt('session.archivedToggle', <String, Object>{'n': archivedCount}, '已归档 ($archivedCount)'),
                                                      style: TextStyle(fontSize: 13, color: p.muted),
                                                    ),
                                                  ],
                                                ),
                                              ),
                                            ),
                                          );
                                        }
                                        if (row.isProjectLoadMore) {
                                          final isZh = copy.localeCode.startsWith('zh');
                                          return Padding(
                                            padding: const EdgeInsets.fromLTRB(16, 2, 12, 8),
                                            child: InkWell(
                                              onTap: st.loadingMore
                                                  ? null
                                                  : () => widget.controller.loadMoreProjectSessions(row.projectKey),
                                              borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
                                              child: Container(
                                                padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                                                decoration: BoxDecoration(
                                                  color: p.surface,
                                                  border: Border.all(color: p.border),
                                                  borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
                                                ),
                                                child: Text(
                                                  st.loadingMore
                                                      ? copy.text('workbench.loadingMore', isZh ? '加载中...' : 'Loading...')
                                                      : (isZh
                                                          ? '显示更多（剩余 ${row.remainingCount} 条）'
                                                          : 'Show more (${row.remainingCount} left)'),
                                                  textAlign: TextAlign.center,
                                                  style: TextStyle(fontSize: 13, color: p.gold, fontWeight: FontWeight.w500),
                                                ),
                                              ),
                                            ),
                                          );
                                        }
                                        if (row.isLoadMore) {
                                          return Padding(
                                            padding: const EdgeInsets.fromLTRB(12, 6, 12, 6),
                                            child: OutlinedButton(
                                              onPressed: st.loadingMore ? null : () => widget.controller.loadMoreSessions(archived: st.showArchived),
                                              child: Text(
                                                st.loadingMore
                                                    ? copy.text('workbench.loadingMore', '加载中...')
                                                    : copy.text('workbench.loadMore', '显示更多'),
                                                style: const TextStyle(fontSize: 13),
                                              ),
                                            ),
                                          );
                                        }
                                        final s = row.session!;
                                        return RepaintBoundary(
                                          key: ValueKey<String>('row_${s.id}'),
                                          child: ValueListenableBuilder<SessionSummary>(
                                            valueListenable: widget.controller.summaryNotifierFor(s),
                                            builder: (context, liveS, _) => _FlatSessionRow(
                                              session: liveS,
                                              inProjectGroup: row.inProjectGroup,
                                              batchMode: st.batchMode,
                                              checked: st.selectedBatchIds.contains(liveS.id),
                                              untitledLabel: copy.untitled,
                                              searchQuery: st.searchQuery,
                                              isZh: copy.localeCode.startsWith('zh'),
                                              onTap: () => _openSession(liveS),
                                              onMore: () => showSessionActionSheet(
                                                context: context,
                                                controller: widget.controller,
                                                session: liveS,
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
                ),
                // Batch mode sticky bottom bar (`09b_messages_batch_selected.png`)
                if (st.batchMode)
                  Container(
                    padding: const EdgeInsets.fromLTRB(12, 8, 12, 8),
                    decoration: BoxDecoration(
                      color: p.rail,
                      border: Border(top: BorderSide(color: p.gold, width: 1.5)),
                    ),
                    child: Row(
                      children: [
                        Text(
                          copy.localeCode.startsWith('zh')
                              ? '已选 ${st.selectedBatchIds.length} 项'
                              : '${st.selectedBatchIds.length} selected',
                          style: LmcpTheme.monoStyle(fontSize: 13.5, fontWeight: FontWeight.w600, color: p.fg),
                        ),
                        const Spacer(),
                        TextButton(
                          onPressed: () => widget.controller.selectAllBatch(filtered.map((e) => e.id)),
                          child: Text(copy.localeCode.startsWith('zh') ? '全选' : 'Select all', style: const TextStyle(fontSize: 13)),
                        ),
                        const SizedBox(width: 4),
                        ElevatedButton(
                          style: ElevatedButton.styleFrom(
                            minimumSize: const Size(0, 32),
                            padding: const EdgeInsets.symmetric(horizontal: 12),
                          ),
                          onPressed: st.selectedBatchIds.isEmpty ? null : widget.controller.batchArchiveSelected,
                          child: Text(copy.text('session.archive', '归档'), style: const TextStyle(fontSize: 13)),
                        ),
                        const SizedBox(width: 6),
                        OutlinedButton(
                          style: OutlinedButton.styleFrom(
                            minimumSize: const Size(0, 32),
                            padding: const EdgeInsets.symmetric(horizontal: 10),
                          ),
                          onPressed: () => widget.controller.setBatchMode(false),
                          child: Text(copy.text('session.batchDone', '完成'), style: const TextStyle(fontSize: 13)),
                        ),
                      ],
                    ),
                  ),
              ],
            );
          },
        );
      },
    );
  }

  List<_RowItem> _buildRows(
    SessionsViewState st,
    List<SessionSummary> filtered,
    AppCopy copy,
    int archivedCount,
  ) {
    final rows = <_RowItem>[];
    final canUseProjects = st.sessionView == 'projects' &&
        st.projectFilters.isEmpty &&
        st.searchQuery.trim().isEmpty &&
        !st.showArchived &&
        st.projectGroups.isNotEmpty;

    if (canUseProjects) {
      final globalPinned = filtered.where((s) => s.pinned && s.pinScope == 'global').toList(growable: false);
      if (globalPinned.isNotEmpty) {
        rows.add(
          _RowItem.section(
            _SectionVm(
              key: '__pinned__',
              label: copy.text('session.pinnedSection', '全局置顶'),
              totalCount: globalPinned.length,
              runningCount: globalPinned.where((e) => e.status == 'running').length,
              pinCount: globalPinned.length,
              isPinnedSection: true,
              isUngrouped: true,
              rawPath: '',
              isTempSessions: false,
            ),
          ),
        );
        if (!_collapsedGroups.contains('__pinned__')) {
          for (final s in globalPinned) {
            rows.add(_RowItem.session(s, inProjectGroup: false));
          }
        }
      }

      final byGroup = <String, List<SessionSummary>>{};
      for (final s in filtered) {
        if (s.pinned && s.pinScope == 'global') continue;
        (byGroup[s.projectKey] ??= <SessionSummary>[]).add(s);
      }

      for (final g in st.projectGroups) {
        final items = byGroup[g.key] ?? const <SessionSummary>[];
        if (items.isEmpty && (st.engineFilters.isNotEmpty || st.runningOnly || st.statusFilter.isNotEmpty)) {
          continue;
        }
        if (g.totalCount <= 0 && items.isEmpty) continue;
        final label = g.isTempSessions
            ? copy.text('workbench.tempSessionsProject', '临时会话')
            : (g.name.isNotEmpty ? g.name : copy.text('workbench.ungroupedProject', '其他会话'));
        final runningCnt = g.runningCount > 0 ? g.runningCount : items.where((e) => e.status == 'running').length;
        final pinCnt = items.where((e) => e.pinScope == 'project').length;
        rows.add(
          _RowItem.section(
            _SectionVm(
              key: g.key,
              label: label,
              totalCount: math.max(items.length, g.totalCount),
              runningCount: runningCnt,
              pinCount: pinCnt,
              isPinnedSection: false,
              isUngrouped: g.isUngrouped,
              rawPath: g.rawPath,
              isTempSessions: g.isTempSessions,
            ),
          ),
        );
        if (!_collapsedGroups.contains(g.key)) {
          for (final s in items) {
            rows.add(_RowItem.session(s, inProjectGroup: !g.isUngrouped));
          }
          if (g.totalCount > items.length &&
              st.engineFilters.isEmpty &&
              !st.runningOnly &&
              st.statusFilter.isEmpty) {
            rows.add(_RowItem.projectLoadMore(g.key, g.totalCount - items.length));
          }
        }
      }
    } else {
      for (final s in filtered) {
        rows.add(_RowItem.session(s, inProjectGroup: false));
      }
      if (st.hasMoreSessions) rows.add(const _RowItem.loadMore());
    }

    if (!st.showArchived && archivedCount > 0) {
      rows.add(const _RowItem.archivedToggle());
    }
    return rows;
  }
}

class _SectionVm {
  const _SectionVm({
    required this.key,
    required this.label,
    required this.totalCount,
    required this.runningCount,
    required this.pinCount,
    required this.isPinnedSection,
    required this.isUngrouped,
    required this.rawPath,
    required this.isTempSessions,
  });

  final String key;
  final String label;
  final int totalCount;
  final int runningCount;
  final int pinCount;
  final bool isPinnedSection;
  final bool isUngrouped;
  final String rawPath;
  final bool isTempSessions;
}

class _RowItem {
  const _RowItem._({
    this.session,
    this.section,
    this.inProjectGroup = false,
    this.isArchivedToggle = false,
    this.isLoadMore = false,
    this.isProjectLoadMore = false,
    this.projectKey = '',
    this.remainingCount = 0,
  });

  final SessionSummary? session;
  final _SectionVm? section;
  final bool inProjectGroup;
  final bool isArchivedToggle;
  final bool isLoadMore;
  final bool isProjectLoadMore;
  final String projectKey;
  final int remainingCount;

  factory _RowItem.session(SessionSummary s, {required bool inProjectGroup}) =>
      _RowItem._(session: s, inProjectGroup: inProjectGroup);
  factory _RowItem.section(_SectionVm vm) => _RowItem._(section: vm);
  factory _RowItem.projectLoadMore(String key, int remaining) =>
      _RowItem._(isProjectLoadMore: true, projectKey: key, remainingCount: remaining);
  const _RowItem.archivedToggle() : this._(isArchivedToggle: true);
  const _RowItem.loadMore() : this._(isLoadMore: true);
}

class _PendingQuestionInboxCard extends StatefulWidget {
  const _PendingQuestionInboxCard({
    required this.question,
    required this.controller,
    required this.isZh,
    this.onJumpToSession,
  });

  final PendingQuestion question;
  final AppController controller;
  final bool isZh;
  final VoidCallback? onJumpToSession;

  @override
  State<_PendingQuestionInboxCard> createState() => _PendingQuestionInboxCardState();
}

class _PendingQuestionInboxCardState extends State<_PendingQuestionInboxCard> {
  final TextEditingController _textCtrl = TextEditingController();
  final Set<String> _selected = <String>{};
  bool _busy = false;

  @override
  void dispose() {
    _textCtrl.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    final text = _textCtrl.text.trim();
    if (_selected.isEmpty && text.isEmpty) {
      ScaffoldMessenger.maybeOf(context)
        ?..hideCurrentSnackBar()
        ..showSnackBar(
          SnackBar(
            content: Text(widget.isZh ? '请选择选项或输入回复内容' : 'Select an option or enter a reply'),
          ),
        );
      return;
    }
    setState(() => _busy = true);
    final err = await widget.controller.submitPendingQuestionAnswer(
      widget.question.id,
      selectedOptions: _selected.toList(growable: false),
      freeText: text,
    );
    if (!mounted) return;
    setState(() => _busy = false);
    if (err != null) {
      ScaffoldMessenger.maybeOf(context)
        ?..hideCurrentSnackBar()
        ..showSnackBar(SnackBar(content: Text(err)));
    }
  }

  Future<void> _dismiss() async {
    setState(() => _busy = true);
    final err = await widget.controller.dismissPendingQuestion(widget.question.id);
    if (!mounted) return;
    setState(() => _busy = false);
    if (err != null) {
      ScaffoldMessenger.maybeOf(context)
        ?..hideCurrentSnackBar()
        ..showSnackBar(SnackBar(content: Text(err)));
    }
  }

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    final q = widget.question;
    return Container(
      decoration: BoxDecoration(border: Border(top: BorderSide(color: p.border))),
      padding: const EdgeInsets.all(10),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(
                  q.questionText.isNotEmpty ? q.questionText : q.title,
                  style: TextStyle(fontSize: 13.5, fontWeight: FontWeight.w600, color: p.fg),
                ),
              ),
              if (widget.onJumpToSession != null)
                IconButton(
                  tooltip: widget.isZh ? '打开会话' : 'Open chat',
                  icon: Icon(LucideIcons.arrowUpRight, size: 15, color: p.gold),
                  onPressed: widget.onJumpToSession,
                ),
            ],
          ),
          if (q.contextSummary.isNotEmpty) ...[
            const SizedBox(height: 3),
            Text(q.contextSummary, style: TextStyle(fontSize: 13, color: p.muted)),
          ],
          if (q.options.isNotEmpty) ...[
            const SizedBox(height: 6),
            Wrap(
              spacing: 6,
              runSpacing: 6,
              children: [
                for (final opt in q.options)
                  InkWell(
                    onTap: _busy
                        ? null
                        : () => setState(() {
                              if (q.multiSelect) {
                                if (!_selected.add(opt)) _selected.remove(opt);
                              } else {
                                _selected
                                  ..clear()
                                  ..add(opt);
                              }
                            }),
                    borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
                    child: Container(
                      padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 6),
                      decoration: BoxDecoration(
                        color: _selected.contains(opt) ? p.goldSoft : p.bg,
                        border: Border.all(
                          color: _selected.contains(opt) ? p.gold : p.borderStrong,
                        ),
                        borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
                      ),
                      child: Text(opt, style: TextStyle(fontSize: 13, color: p.fg)),
                    ),
                  ),
              ],
            ),
          ],
          const SizedBox(height: 6),
          SizedBox(
            height: 36,
            child: TextField(
              controller: _textCtrl,
              enabled: !_busy,
              style: TextStyle(fontSize: 13.5, color: p.fg),
              decoration: InputDecoration(
                hintText: widget.isZh ? '可选补充说明...' : 'Optional reply...',
                contentPadding: const EdgeInsets.symmetric(horizontal: 10),
              ),
            ),
          ),
          const SizedBox(height: 8),
          Row(
            children: [
              ElevatedButton(
                style: ElevatedButton.styleFrom(
                  minimumSize: const Size(0, 34),
                  padding: const EdgeInsets.symmetric(horizontal: 12),
                ),
                onPressed: _busy ? null : _submit,
                child: Text(widget.isZh ? '提交回答' : 'Submit', style: const TextStyle(fontSize: 13)),
              ),
              const SizedBox(width: 8),
              OutlinedButton(
                style: OutlinedButton.styleFrom(
                  minimumSize: const Size(0, 34),
                  padding: const EdgeInsets.symmetric(horizontal: 10),
                ),
                onPressed: _busy ? null : _dismiss,
                child: Text(widget.isZh ? '忽略' : 'Dismiss', style: TextStyle(fontSize: 13, color: p.muted)),
              ),
            ],
          ),
        ],
      ),
    );
  }
}

class _ProjectSectionHeader extends StatelessWidget {
  const _ProjectSectionHeader({
    required this.group,
    required this.collapsed,
    required this.canAdd,
    required this.onToggle,
    required this.onAdd,
  });

  final _SectionVm group;
  final bool collapsed;
  final bool canAdd;
  final VoidCallback onToggle;
  final VoidCallback onAdd;

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    return Padding(
      padding: const EdgeInsets.fromLTRB(8, 8, 6, 4),
      child: Row(
        children: [
          Expanded(
            child: InkWell(
              onTap: onToggle,
              borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 4),
                child: Row(
                  children: [
                    Icon(
                      collapsed ? LucideIcons.chevronRight : LucideIcons.chevronDown,
                      size: 14,
                      color: p.muted,
                    ),
                    const SizedBox(width: 5),
                    Icon(
                      group.isPinnedSection ? LucideIcons.pin : LucideIcons.folder,
                      size: 14,
                      color: group.isPinnedSection ? p.gold : p.muted,
                    ),
                    const SizedBox(width: 6),
                    Flexible(
                      child: Text(
                        group.label,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(fontSize: 13.5, fontWeight: FontWeight.w600, color: p.fg),
                      ),
                    ),
                    if (group.runningCount > 0) ...[
                      const SizedBox(width: 6),
                      Container(width: 6, height: 6, decoration: BoxDecoration(color: p.gold, shape: BoxShape.circle)),
                      const SizedBox(width: 4),
                      Text(
                        '${group.runningCount}',
                        style: LmcpTheme.monoStyle(fontSize: 13, fontWeight: FontWeight.w700, color: p.gold),
                      ),
                    ],
                    if (group.pinCount > 0 && !group.isPinnedSection) ...[
                      const SizedBox(width: 6),
                      Icon(LucideIcons.pin, size: 12, color: p.gold),
                      const SizedBox(width: 3),
                      Text(
                        '${group.pinCount}',
                        style: LmcpTheme.monoStyle(fontSize: 13, fontWeight: FontWeight.w700, color: p.gold),
                      ),
                    ],
                  ],
                ),
              ),
            ),
          ),
          Text(
            '${group.totalCount}',
            style: LmcpTheme.monoStyle(fontSize: 13, color: p.muted),
          ),
          if (canAdd) ...[
            const SizedBox(width: 6),
            InkWell(
              onTap: onAdd,
              borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
              child: Padding(
                padding: const EdgeInsets.all(4),
                child: Icon(LucideIcons.plus, size: 15, color: p.muted),
              ),
            ),
          ],
        ],
      ),
    );
  }
}

/// Computes a safe UTF-16 highlight slice on the original string to avoid range drift
/// caused by Unicode case-folding characters such as `İ` or `ß`.
@visibleForTesting
({String snippet, int matchStart, int matchEnd})? computeSearchHighlightWindow(
  String text,
  String query, {
  bool centerSnippet = false,
}) {
  final q = query.trim();
  if (text.isEmpty || q.isEmpty) return null;
  final match = RegExp(RegExp.escape(q), caseSensitive: false).firstMatch(text);
  if (match == null) return null;
  if (!centerSnippet) {
    final s = match.start.clamp(0, text.length);
    final e = match.end.clamp(s, text.length);
    return (snippet: text, matchStart: s, matchEnd: e);
  }
  final start = math.max(0, match.start - 14).clamp(0, text.length);
  final prefix = start > 0 ? '…' : '';
  final snippet = prefix + text.substring(start);
  final localHit = (prefix.length + (match.start - start)).clamp(0, snippet.length);
  final localEnd = (prefix.length + (match.end - start)).clamp(localHit, snippet.length);
  return (snippet: snippet, matchStart: localHit, matchEnd: localEnd);
}

/// Flat 2-line `.session-item` row matching `01_messages_projects_default.png`
/// and `07_messages_recent_view.png` 1:1 (NO heavy bordered card, NO 34px icon box!).
class _FlatSessionRow extends StatelessWidget {
  const _FlatSessionRow({
    required this.session,
    required this.inProjectGroup,
    required this.batchMode,
    required this.checked,
    required this.untitledLabel,
    required this.isZh,
    required this.onTap,
    required this.onMore,
    this.searchQuery = '',
  });

  final SessionSummary session;
  final bool inProjectGroup;
  final bool batchMode;
  final bool checked;
  final String untitledLabel;
  final String searchQuery;
  final bool isZh;
  final VoidCallback onTap;
  final VoidCallback onMore;

  Widget _buildHighlightedText(
    LmcpPalette p,
    String text,
    TextStyle baseStyle, {
    bool centerSnippet = false,
  }) {
    final win = computeSearchHighlightWindow(text, searchQuery, centerSnippet: centerSnippet);
    if (win == null) {
      return Text(
        text,
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
        style: baseStyle,
      );
    }
    return Text.rich(
      TextSpan(
        style: baseStyle,
        children: [
          if (win.matchStart > 0) TextSpan(text: win.snippet.substring(0, win.matchStart)),
          TextSpan(
            text: win.snippet.substring(win.matchStart, win.matchEnd),
            style: baseStyle.copyWith(color: p.gold, fontWeight: FontWeight.w600),
          ),
          if (win.matchEnd < win.snippet.length) TextSpan(text: win.snippet.substring(win.matchEnd)),
        ],
      ),
      maxLines: 1,
      overflow: TextOverflow.ellipsis,
    );
  }

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    final title = session.title.trim().isNotEmpty ? session.title.trim() : untitledLabel;
    final rel = formatCompactRelTime(session.updatedAt, isZh: isZh);
    final preview = session.preview.trim().replaceAll('\n', ' ');
    final isRunning = session.status == 'running';
    final isWaiting = session.status == 'waiting';
    final isError = session.status == 'error';
    final metaRight = !inProjectGroup
        ? (session.worktreeName.isNotEmpty
            ? session.worktreeName
            : session.projectName)
        : '';

    return InkWell(
      onTap: onTap,
      onLongPress: onMore,
      child: Container(
        margin: const EdgeInsets.symmetric(horizontal: 6, vertical: 1),
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
        decoration: BoxDecoration(
          color: checked ? p.goldSoft : Colors.transparent,
          borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            // Row 1: [batch box] [pin] title ... [...] [status ring/warn] [time]
            Row(
              children: [
                if (batchMode) ...[
                  Container(
                    width: 16,
                    height: 16,
                    margin: const EdgeInsets.only(right: 8),
                    alignment: Alignment.center,
                    decoration: BoxDecoration(
                      color: checked ? p.gold : Colors.transparent,
                      border: Border.all(color: checked ? p.gold : p.borderStrong, width: 1.2),
                      borderRadius: BorderRadius.circular(2),
                    ),
                    child: checked ? Icon(LucideIcons.check, size: 12, color: p.goldFg) : null,
                  ),
                ],
                if (session.pinned) ...[
                  Icon(
                    LucideIcons.pin,
                    size: 13,
                    color: session.pinScope == 'global' ? p.gold : p.muted,
                  ),
                  const SizedBox(width: 5),
                ],
                Expanded(
                  child: _buildHighlightedText(
                    p,
                    title,
                    TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: p.fg, height: 1.3),
                    centerSnippet: false,
                  ),
                ),
                if (!batchMode) ...[
                  InkWell(
                    onTap: onMore,
                    borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
                    child: Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 2),
                      child: Icon(LucideIcons.ellipsis, size: 15, color: p.muted.withValues(alpha: 0.65)),
                    ),
                  ),
                ],
                if (isRunning) ...[
                  const SizedBox(width: 4),
                  SizedBox(
                    width: 13,
                    height: 13,
                    child: CustomPaint(
                      painter: _RunningArcPainter(color: p.gold, trackColor: p.gold.withValues(alpha: 0.24)),
                    ),
                  ),
                ] else if (isWaiting || isError) ...[
                  const SizedBox(width: 4),
                  Icon(
                    LucideIcons.circleAlert,
                    size: 14,
                    color: isError ? p.err : p.warn,
                  ),
                ],
                if (session.queuedCount > 0) ...[
                  const SizedBox(width: 3),
                  Text(
                    '+${session.queuedCount}',
                    style: LmcpTheme.monoStyle(fontSize: 12.5, fontWeight: FontWeight.w600, color: p.gold),
                  ),
                ],
                if (rel.isNotEmpty) ...[
                  const SizedBox(width: 6),
                  SizedBox(
                    width: 34,
                    child: Text(
                      rel,
                      textAlign: TextAlign.right,
                      maxLines: 1,
                      style: LmcpTheme.monoStyle(fontSize: 13, color: p.muted.withValues(alpha: 0.8)),
                    ),
                  ),
                ],
              ],
            ),
            const SizedBox(height: 3),
            // Row 2: [14px engine icon + name] · preview ... [project / worktree / subagent pill]
            Row(
              children: [
                EngineBrandIcon(engine: session.engine, size: 14),
                const SizedBox(width: 5),
                Text(
                  EngineBadge.displayName(session.engine),
                  style: TextStyle(fontSize: 13, color: p.muted),
                ),
                if (preview.isNotEmpty) ...[
                  Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 5),
                    child: Text('·', style: TextStyle(fontSize: 13, color: p.muted.withValues(alpha: 0.6))),
                  ),
                  Expanded(
                    child: _buildHighlightedText(
                      p,
                      preview,
                      TextStyle(fontSize: 13, color: p.muted.withValues(alpha: 0.88)),
                      centerSnippet: true,
                    ),
                  ),
                ] else
                  const Spacer(),
                if (metaRight.isNotEmpty) ...[
                  const SizedBox(width: 6),
                  ConstrainedBox(
                    constraints: const BoxConstraints(maxWidth: 92),
                    child: Text(
                      metaRight,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: LmcpTheme.monoStyle(fontSize: 13, color: p.muted.withValues(alpha: 0.8)),
                    ),
                  ),
                ],
                if (session.runningSubagentCount > 0) ...[
                  const SizedBox(width: 6),
                  Container(
                    padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 1),
                    decoration: BoxDecoration(
                      color: p.goldSoft,
                      border: Border.all(color: p.gold.withValues(alpha: 0.7)),
                      borderRadius: BorderRadius.circular(2),
                    ),
                    child: Text(
                      isZh ? '↳ ${session.runningSubagentCount} 运行中' : '↳ ${session.runningSubagentCount} running',
                      style: TextStyle(fontSize: 13, fontWeight: FontWeight.w500, color: p.gold, height: 1.15),
                    ),
                  ),
                ],
              ],
            ),
          ],
        ),
      ),
    );
  }
}

/// Expanded Filter Drawer matching `04_messages_filter_drawer.png`.
class _FilterDrawerPanel extends StatelessWidget {
  const _FilterDrawerPanel({
    required this.controller,
    required this.st,
    required this.copy,
    required this.onPickEngine,
    required this.onPickProject,
    required this.onAddDevice,
    required this.onToggleAllCollapse,
    required this.hasExpandedProjects,
  });

  final AppController controller;
  final SessionsViewState st;
  final AppCopy copy;
  final VoidCallback onPickEngine;
  final VoidCallback onPickProject;
  final VoidCallback onAddDevice;
  final VoidCallback onToggleAllCollapse;
  final bool hasExpandedProjects;

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    final devices = controller.contactsState.value.peers.where((d) => d.contactType != 'contact').toList();
    final hostCount = devices.isNotEmpty ? devices.length : 1;
    final engSummary = st.engineFilters.isEmpty
        ? copy.text('engines.all', '全部')
        : (copy.localeCode.startsWith('zh') ? '${st.engineFilters.length} 项' : '${st.engineFilters.length} selected');
    final projSummary = st.projectFilters.isEmpty
        ? copy.text('session.allProjects', '全部项目')
        : (copy.localeCode.startsWith('zh') ? '${st.projectFilters.length} 项' : '${st.projectFilters.length} selected');

    return Container(
      margin: const EdgeInsets.fromLTRB(12, 0, 12, 6),
      decoration: BoxDecoration(
        color: p.surface,
        border: Border.all(color: p.borderStrong, width: 1),
        borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Container(height: 2, color: p.gold),
          Padding(
            padding: const EdgeInsets.all(10),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
          // Devices section
          Row(
            children: [
              Text(copy.text('workbench.peers.deviceFilterLabel', '设备'), style: TextStyle(fontSize: 13.5, fontWeight: FontWeight.w600, color: p.fg)),
              const Spacer(),
              Text(
                st.deviceFilters.isEmpty
                    ? copy.text('workbench.peers.allDevicesLabel', '全部设备')
                    : (copy.localeCode.startsWith('zh') ? '已选 ${st.deviceFilters.length} 台' : '${st.deviceFilters.length} selected'),
                style: TextStyle(fontSize: 13, color: p.muted),
              ),
            ],
          ),
          const SizedBox(height: 8),
          _FilterDeviceRow(
            label: copy.text('workbench.peers.allDevicesLabel', '全部设备'),
            checked: st.deviceFilters.isEmpty,
            count: hostCount,
            highlight: st.deviceFilters.isEmpty,
            onTap: () => controller.toggleDeviceFilter('all'),
          ),
          for (final dev in devices) ...[
            const SizedBox(height: 4),
            _FilterDeviceRow(
              label: dev.alias,
              checked: st.deviceFilters.contains(dev.deviceId),
              online: dev.isSelf || dev.online,
              tag: dev.isSelf
                  ? (copy.localeCode.startsWith('zh') ? '本机' : 'This PC')
                  : (dev.online ? (copy.localeCode.startsWith('zh') ? '在线' : 'Online') : (copy.localeCode.startsWith('zh') ? '离线' : 'Offline')),
              icon: deviceTypeIcon(dev.platform),
              onTap: () => controller.toggleDeviceFilter(dev.deviceId),
            ),
          ],
          const SizedBox(height: 8),
          InkWell(
            onTap: onAddDevice,
            child: LmcpDashedCard(
              padding: const EdgeInsets.symmetric(vertical: 8),
              child: Row(
                mainAxisAlignment: MainAxisAlignment.center,
                children: [
                  Icon(LucideIcons.plus, size: 14, color: p.fg),
                  const SizedBox(width: 6),
                  Text(copy.text('workbench.peers.addDeviceBtn', '添加设备'), style: TextStyle(fontSize: 13.5, color: p.fg)),
                ],
              ),
            ),
          ),
          const SizedBox(height: 10),
          // Side-by-side Engine & Project dropdown buttons
          Row(
            children: [
              Expanded(
                child: _ComboBtn(
                  label: engSummary,
                  active: st.engineFilters.isNotEmpty,
                  onTap: onPickEngine,
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: _ComboBtn(
                  label: projSummary,
                  active: st.projectFilters.isNotEmpty,
                  onTap: onPickProject,
                ),
              ),
            ],
          ),
          const SizedBox(height: 10),
          // Running-only checkbox + Projects/Recent segmented toggle
          Row(
            children: [
              InkWell(
                onTap: () => controller.setRunningOnly(!st.runningOnly),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Container(
                      width: 16,
                      height: 16,
                      alignment: Alignment.center,
                      decoration: BoxDecoration(
                        color: st.runningOnly ? p.gold : Colors.transparent,
                        border: Border.all(color: st.runningOnly ? p.gold : p.borderStrong),
                        borderRadius: BorderRadius.circular(2),
                      ),
                      child: st.runningOnly ? Icon(LucideIcons.check, size: 12, color: p.goldFg) : null,
                    ),
                    const SizedBox(width: 7),
                    Text(copy.text('nav.runningOnly', '仅看运行中'), style: TextStyle(fontSize: 13.5, color: p.fg)),
                  ],
                ),
              ),
              const Spacer(),
              Container(
                decoration: BoxDecoration(
                  color: p.bg,
                  border: Border.all(color: p.borderStrong),
                  borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
                ),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    _MiniSegBtn(
                      label: copy.text('workbench.viewByProject', '按项目'),
                      active: st.sessionView == 'projects',
                      onTap: () => controller.setSessionView('projects'),
                    ),
                    Container(width: 1, height: 28, color: p.border),
                    _MiniSegBtn(
                      label: copy.text('workbench.viewByRecent', '按时间'),
                      active: st.sessionView == 'recent',
                      onTap: () => controller.setSessionView('recent'),
                    ),
                  ],
                ),
              ),
            ],
          ),
          if (st.sessionView == 'projects') ...[
            const SizedBox(height: 10),
            Divider(color: p.border, height: 1),
            const SizedBox(height: 6),
            InkWell(
              onTap: onToggleAllCollapse,
              child: Padding(
                padding: const EdgeInsets.symmetric(vertical: 6),
                child: Row(
                  mainAxisAlignment: MainAxisAlignment.center,
                  children: [
                    Icon(
                      hasExpandedProjects ? LucideIcons.foldVertical : LucideIcons.unfoldVertical,
                      size: 14,
                      color: p.muted,
                    ),
                    const SizedBox(width: 6),
                    Text(
                      hasExpandedProjects
                          ? copy.text('workbench.collapseAllProjects', '一键折叠')
                          : copy.text('workbench.expandAllProjects', '一键展开'),
                      style: TextStyle(fontSize: 13.5, color: p.muted),
                    ),
                  ],
                ),
              ),
            ),
          ],
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _FilterDeviceRow extends StatelessWidget {
  const _FilterDeviceRow({
    required this.label,
    required this.checked,
    required this.onTap,
    this.count,
    this.online,
    this.tag = '',
    this.icon,
    this.highlight = false,
  });

  final String label;
  final bool checked;
  final VoidCallback onTap;
  final int? count;
  final bool? online;
  final String tag;
  final IconData? icon;
  final bool highlight;

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 8),
        decoration: BoxDecoration(
          color: highlight ? p.goldSoft : p.bg,
          border: Border.all(color: highlight ? p.gold : p.border),
          borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
        ),
        child: Row(
          children: [
            Container(
              width: 16,
              height: 16,
              alignment: Alignment.center,
              decoration: BoxDecoration(
                color: checked ? p.gold : Colors.transparent,
                border: Border.all(color: checked ? p.gold : p.borderStrong),
                borderRadius: BorderRadius.circular(2),
              ),
              child: checked ? Icon(LucideIcons.check, size: 12, color: p.goldFg) : null,
            ),
            if (online != null) ...[
              const SizedBox(width: 7),
              StatusDot(status: online! ? 'ok' : 'muted', size: 6.5),
            ],
            if (icon != null) ...[
              const SizedBox(width: 6),
              Icon(icon, size: 14, color: p.muted),
            ],
            const SizedBox(width: 8),
            Expanded(
              child: Text(label, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 13.5, fontWeight: FontWeight.w500, color: p.fg)),
            ),
            if (tag.isNotEmpty)
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                decoration: BoxDecoration(
                  color: p.surface,
                  border: Border.all(color: p.border),
                  borderRadius: BorderRadius.circular(2),
                ),
                child: Text(tag, style: TextStyle(fontSize: 13, color: p.muted, height: 1.0)),
              ),
            if (count != null)
              Text('$count', style: LmcpTheme.monoStyle(fontSize: 13, color: p.muted)),
          ],
        ),
      ),
    );
  }
}

class _ComboBtn extends StatelessWidget {
  const _ComboBtn({required this.label, required this.active, required this.onTap});

  final String label;
  final bool active;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
      child: Container(
        height: 34,
        padding: const EdgeInsets.symmetric(horizontal: 10),
        decoration: BoxDecoration(
          color: active ? p.goldSoft : p.bg,
          border: Border.all(color: active ? p.gold : p.borderStrong),
          borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
        ),
        child: Row(
          children: [
            Expanded(
              child: Text(label, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 13.5, color: p.fg)),
            ),
            Icon(LucideIcons.chevronDown, size: 14, color: p.muted),
          ],
        ),
      ),
    );
  }
}

class _MiniSegBtn extends StatelessWidget {
  const _MiniSegBtn({required this.label, required this.active, required this.onTap});

  final String label;
  final bool active;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    return InkWell(
      onTap: onTap,
      child: Container(
        height: 28,
        padding: const EdgeInsets.symmetric(horizontal: 10),
        alignment: Alignment.center,
        color: active ? p.elevated : Colors.transparent,
        child: Text(
          label,
          style: TextStyle(
            fontSize: 13,
            fontWeight: active ? FontWeight.w600 : FontWeight.w500,
            color: active ? p.fg : p.muted,
          ),
        ),
      ),
    );
  }
}

class _MultiOpt {
  const _MultiOpt(this.id, this.label, this.count, {this.engineIcon = ''});
  final String id;
  final String label;
  final int count;
  final String engineIcon;
}

class _RunningArcPainter extends CustomPainter {
  const _RunningArcPainter({required this.color, required this.trackColor});
  final Color color;
  final Color trackColor;

  @override
  void paint(Canvas canvas, Size size) {
    final rect = Offset.zero & size;
    final deflated = rect.deflate(1.2);
    final track = Paint()
      ..color = trackColor
      ..style = PaintingStyle.stroke
      ..strokeWidth = 1.6;
    final arc = Paint()
      ..color = color
      ..style = PaintingStyle.stroke
      ..strokeWidth = 1.7
      ..strokeCap = StrokeCap.round;
    canvas.drawOval(deflated, track);
    canvas.drawArc(deflated, -math.pi / 2, math.pi * 1.45, false, arc);
  }

  @override
  bool shouldRepaint(covariant _RunningArcPainter oldDelegate) =>
      oldDelegate.color != color || oldDelegate.trackColor != trackColor;
}

class _ComboCheckRow extends StatelessWidget {
  const _ComboCheckRow({
    required this.label,
    required this.count,
    required this.checked,
    required this.onTap,
    this.engineIcon = '',
  });

  final String label;
  final int count;
  final bool checked;
  final VoidCallback onTap;
  final String engineIcon;

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    return InkWell(
      onTap: onTap,
      child: Container(
        color: checked ? p.goldSoft : Colors.transparent,
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 11),
        child: Row(
          children: [
            Container(
              width: 16,
              height: 16,
              alignment: Alignment.center,
              decoration: BoxDecoration(
                color: checked ? p.gold : Colors.transparent,
                border: Border.all(color: checked ? p.gold : p.borderStrong),
                borderRadius: BorderRadius.circular(2),
              ),
              child: checked ? Icon(LucideIcons.check, size: 12, color: p.goldFg) : null,
            ),
            if (engineIcon.isNotEmpty) ...[
              const SizedBox(width: 8),
              EngineBrandIcon(engine: engineIcon, size: 15),
            ],
            const SizedBox(width: 10),
            Expanded(
              child: Text(label, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 14, color: p.fg)),
            ),
            Text('$count', style: LmcpTheme.monoStyle(fontSize: 13, color: p.muted)),
          ],
        ),
      ),
    );
  }
}
