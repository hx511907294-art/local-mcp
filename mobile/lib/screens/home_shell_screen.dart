import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter/services.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:material_ui/material_ui.dart';

import '../../l10n/app_copy.dart';
import '../../models/session_models.dart';
import '../../services/native_host.dart';
import '../../state/app_controller.dart';
import '../../theme/lmcp_theme.dart';
import '../../widgets/session_action_sheet.dart';
import 'chat/bot_chat_screen.dart';
import 'chat/draft_session_screen.dart';
import 'chat/session_detail_screen.dart';
import 'tabs/connect_tab.dart';
import 'tabs/contacts_tab.dart';
import 'tabs/messages_tab.dart';
import 'tabs/settings_tab.dart';

/// Unified 4-Tab mobile shell aligned 1:1 with Web `/remote/chat` screenshots
/// (`01_messages_projects_default.png`, `02_topbar_quick_add.png`,
/// `27_connect_tab.png`, `29_settings_root.png`):
/// - Minimal topbar: BrandLogo + LocalMCP wordmark; bare gold `+` quick-add ONLY on Messages tab.
/// - Bottom 4-Tab bar (`messages`, `contacts`, `connect`, `me`) with warm-gold active top bar.
class HomeShellScreen extends StatefulWidget {
  const HomeShellScreen({super.key, required this.controller});

  final AppController controller;

  @override
  State<HomeShellScreen> createState() => _HomeShellScreenState();
}

class _HomeShellScreenState extends State<HomeShellScreen> {
  final GlobalKey _quickAddKey = GlobalKey();
  bool _quickAddOpen = false;

  @override
  void initState() {
    super.initState();
    widget.controller.pendingNavigationSession.addListener(_consumePendingNavigation);
    widget.controller.pendingShareIntake.addListener(_consumeShareIntake);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      _consumePendingNavigation();
      _consumeShareIntake();
    });
  }

  @override
  void dispose() {
    widget.controller.pendingNavigationSession.removeListener(_consumePendingNavigation);
    widget.controller.pendingShareIntake.removeListener(_consumeShareIntake);
    super.dispose();
  }

  void _consumeShareIntake() {
    final payload = widget.controller.pendingShareIntake.value;
    if (payload == null || !mounted) return;
    widget.controller.pendingShareIntake.value = null;
    final p = context.lmcp;
    final isZh = widget.controller.copy.value.localeCode.startsWith('zh');
    final recent = widget.controller.sessionsState.value.sessions.where((s) => !s.archived).take(12).toList(growable: false);

    showModalBottomSheet<void>(
      context: context,
      backgroundColor: p.surface,
      isScrollControlled: true,
      shape: RoundedRectangleBorder(
        borderRadius: const BorderRadius.vertical(top: Radius.circular(LmcpTheme.radiusMd)),
        side: BorderSide(color: p.borderStrong),
      ),
      builder: (ctx) => SafeArea(
        child: ConstrainedBox(
          constraints: BoxConstraints(maxHeight: MediaQuery.sizeOf(ctx).height * 0.65),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 12, 10, 8),
                child: Row(
                  children: [
                    Text(
                      isZh ? '发送到会话' : 'Share to Session',
                      style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: p.fg),
                    ),
                    const Spacer(),
                    IconButton(
                      icon: Icon(LucideIcons.x, size: 18, color: p.muted),
                      onPressed: () => Navigator.of(ctx).pop(),
                    ),
                  ],
                ),
              ),
              Divider(color: p.border, height: 1),
              ListTile(
                leading: Icon(LucideIcons.plus, color: p.gold),
                title: Text(isZh ? '新建会话' : 'New Conversation', style: TextStyle(color: p.fg)),
                onTap: () {
                  Navigator.of(ctx).pop();
                  if (payload.paths.isNotEmpty) {
                    widget.controller.enqueueFilesForUpload(
                      payload.paths,
                      sessionId: AppController.draftSessionKey,
                    );
                  }
                  Navigator.of(context).push(
                    CupertinoPageRoute<void>(
                      builder: (_) => DraftSessionScreen(controller: widget.controller),
                    ),
                  );
                },
              ),
              Divider(color: p.border, height: 1),
              Flexible(
                child: ListView(
                  shrinkWrap: true,
                  children: [
                    for (final s in recent)
                      ListTile(
                        dense: true,
                        leading: Icon(LucideIcons.messageSquare, size: 16, color: p.muted),
                        title: Text(
                          s.title.isNotEmpty ? s.title : widget.controller.copy.value.untitled,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(color: p.fg, fontSize: 14),
                        ),
                        onTap: () {
                          Navigator.of(ctx).pop();
                          if (payload.text.isNotEmpty) {
                            final curDraft = widget.controller.draftForSession(s.id);
                            widget.controller.setDraftForSession(
                              s.id,
                              curDraft.isEmpty ? payload.text : '$curDraft\n\n${payload.text}',
                            );
                          }
                          if (payload.paths.isNotEmpty) {
                            widget.controller.enqueueFilesForUpload(
                              payload.paths,
                              sessionId: s.id,
                              cwd: s.cwd,
                            );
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
                        },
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

  void _openDraftSession({String initialEngine = '', String projectPath = '', String projectName = ''}) {
    Navigator.of(context).push(
      CupertinoPageRoute<void>(
        builder: (_) => DraftSessionScreen(
          controller: widget.controller,
          initialEngine: initialEngine,
          initialProjectPath: projectPath,
          initialProjectName: projectName,
        ),
      ),
    );
  }

  void _openBotChat(BotInfo bot) {
    if (!bot.enabled && !bot.isExternal) return;
    if (bot.hasBoundSession) {
      final fullId = '${bot.engine}:${bot.sessionId}';
      final matched = widget.controller.sessionsState.value.sessions.where((s) => s.id == fullId).firstOrNull;
      final summary = matched ??
          SessionSummary(
            id: fullId,
            engine: bot.engine,
            sessionId: bot.sessionId,
            title: bot.name,
            status: 'ready',
            preview: bot.description,
            cwd: bot.defaultCwd,
            projectKey: bot.defaultCwd.isEmpty ? '__ungrouped__' : bot.defaultCwd,
            projectName: bot.defaultCwd.isEmpty ? '' : bot.defaultCwd.split(RegExp(r'[\\/]')).last,
            updatedAt: DateTime.now().toIso8601String(),
            canReply: true,
            canStop: false,
            queuedCount: 0,
            pinned: false,
            archived: false,
            runningSubagentCount: 0,
            botId: bot.botId,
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
      return;
    }
    Navigator.of(context).push(
      CupertinoPageRoute<void>(
        builder: (_) => BotChatScreen(
          controller: widget.controller,
          bot: bot,
        ),
      ),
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
                      hintText: c.text('rooms.connectEndpointPlaceholder', '粘贴配对链接或局域网地址'),
                    ),
                  ),
                  const SizedBox(height: 10),
                  TextField(
                    controller: keyCtrl,
                    enabled: !busy,
                    obscureText: true,
                    decoration: InputDecoration(
                      hintText: c.text('rooms.connectKeyPlaceholder', '访问密钥（如链接未含）'),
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
                  child: Text(c.text('rooms.cancelBtn', '取消')),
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
                  child: Text(c.text('rooms.connectSubmitBtn', '连接')),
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

  Future<void> _showQuickAddPopover(AppCopy copy) async {
    final p = context.lmcp;
    final st = widget.controller.sessionsState.value;
    final box = _quickAddKey.currentContext?.findRenderObject() as RenderBox?;
    final overlay = Overlay.of(context).context.findRenderObject() as RenderBox;
    final pos = box != null
        ? RelativeRect.fromRect(
            Rect.fromPoints(
              box.localToGlobal(Offset(0, box.size.height + 6), ancestor: overlay),
              box.localToGlobal(Offset(box.size.width, box.size.height + 6), ancestor: overlay),
            ),
            Offset.zero & overlay.size,
          )
        : const RelativeRect.fromLTRB(160, 56, 12, 0);

    setState(() => _quickAddOpen = true);
    final selected = await showMenu<String>(
      context: context,
      position: pos,
      color: p.surface,
      elevation: 8,
      constraints: const BoxConstraints(minWidth: 204, maxWidth: 236),
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
        side: BorderSide(color: p.borderStrong),
      ),
      items: [
        PopupMenuItem<String>(
          value: 'new_chat',
          height: 44,
          child: Row(
            children: [
              Icon(LucideIcons.plus, size: 16, color: p.fg),
              const SizedBox(width: 10),
              Text(copy.text('rooms.quickNewDirect', '新建单聊'), style: TextStyle(fontSize: 14.5, color: p.fg)),
            ],
          ),
        ),
        if (NativeHostBridge.isSupported)
          PopupMenuItem<String>(
            value: 'scan_qr',
            height: 44,
            child: Row(
              children: [
                Icon(LucideIcons.scanQrCode, size: 16, color: p.fg),
                const SizedBox(width: 10),
                Text(copy.text('rooms.quickScanDevice', '扫码连接电脑'), style: TextStyle(fontSize: 14.5, color: p.fg)),
              ],
            ),
          ),
        const PopupMenuDivider(height: 1),
        PopupMenuItem<String>(
          value: 'templates',
          height: 44,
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
          height: 44,
          child: Row(
            children: [
              Icon(LucideIcons.check, size: 16, color: p.fg),
              const SizedBox(width: 10),
              Text(
                st.batchMode
                    ? copy.text('rooms.cancelBtn', '完成')
                    : copy.text('rooms.quickBatchManage', '批量管理'),
                style: TextStyle(fontSize: 14.5, color: p.fg),
              ),
            ],
          ),
        ),
      ],
    );
    if (mounted) setState(() => _quickAddOpen = false);

    switch (selected) {
      case 'new_chat':
        _openDraftSession();
        break;
      case 'scan_qr':
        final err = await widget.controller.scanQrAndConnect();
        if (err != null && mounted) {
          ScaffoldMessenger.of(context)
            ..hideCurrentSnackBar()
            ..showSnackBar(SnackBar(content: Text(err)));
        }
        break;
      case 'templates':
        widget.controller.activeTabIndex.value = 1;
        break;
      case 'batch':
        widget.controller.activeTabIndex.value = 0;
        widget.controller.setBatchMode(!st.batchMode);
        break;
    }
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
            final showQuickAdd = tabIndex == 0 || tabIndex == 1;
            return PopScope(
              canPop: false,
              onPopInvokedWithResult: (didPop, _) {
                if (didPop) return;
                if (widget.controller.messagesFilterDrawerOpen.value) {
                  widget.controller.messagesFilterDrawerOpen.value = false;
                  return;
                }
                if (widget.controller.sessionsState.value.batchMode) {
                  widget.controller.setBatchMode(false);
                  return;
                }
                if (widget.controller.sessionsState.value.showArchived) {
                  widget.controller.setShowArchived(false);
                  return;
                }
                if (widget.controller.activeTabIndex.value != 0) {
                  widget.controller.activeTabIndex.value = 0;
                  return;
                }
                SystemNavigator.pop();
              },
              child: Scaffold(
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
                            buildMobileBrandTitle(p),
                            const Spacer(),
                            if (showQuickAdd)
                              InkWell(
                                key: _quickAddKey,
                                onTap: () => _showQuickAddPopover(copy),
                                borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
                                child: Container(
                                  width: 34,
                                  height: 34,
                                  alignment: Alignment.center,
                                  decoration: BoxDecoration(
                                    color: _quickAddOpen ? p.goldSoft : Colors.transparent,
                                    border: _quickAddOpen
                                        ? Border.all(color: p.gold, width: 1)
                                        : null,
                                    borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
                                  ),
                                  child: Icon(LucideIcons.plus, size: 19, color: p.gold),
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
                  RepaintBoundary(
                    child: MessagesTab(
                      controller: widget.controller,
                      onNewDraftInProject: (path, name) => _openDraftSession(
                        projectPath: path,
                        projectName: name,
                      ),
                      onOpenAddDevice: _showAddComputerDialog,
                    ),
                  ),
                  RepaintBoundary(
                    child: ContactsTab(
                      controller: widget.controller,
                      onStartEngineChat: (eng) => _openDraftSession(initialEngine: eng),
                      onOpenBotChat: _openBotChat,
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
                                            size: 19,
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
