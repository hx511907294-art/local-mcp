import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:file_picker/file_picker.dart';
import 'package:flutter/services.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:material_ui/material_ui.dart';

import '../../l10n/app_copy.dart';
import '../../models/session_models.dart';
import '../../services/media_pipeline.dart';
import '../../state/app_controller.dart';
import '../../theme/lmcp_theme.dart';
import '../../widgets/industrial_markdown.dart';
import '../../widgets/lmcp_widgets.dart';
import '../../widgets/process_group_card.dart';
import '../../widgets/session_action_sheet.dart';
import '../../widgets/status_dot.dart';
import 'draft_session_screen.dart';
import 'workspace_webview_sheet.dart';

/// 120Hz/144Hz native chat detail screen aligned 1:1 with Web `/remote/chat`:
/// - `13_chat_detail_real_long.png` / `14_chat_detail_real_short.png` / `34_chat_detail_light_zenith.png`
/// - Normal top-anchored `CustomScrollView(reverse: false)` so short chats stay top-aligned.
/// - Minimal header: Back + Title + [14px engine icon + name (+ running dot)] | [Workspace] [+] [···/Pin]
/// - 2-row composer card: `[+] [DualRing] [ShieldPerm] [Model Dropdown] [Send ↑ / Stop ■]`
/// - Full localized popovers matching `18/19/20/21/22/23`.
class SessionDetailScreen extends StatefulWidget {
  const SessionDetailScreen({
    super.key,
    required this.controller,
    required this.initialSummary,
  });

  final AppController controller;
  final SessionSummary initialSummary;

  @override
  State<SessionDetailScreen> createState() => _SessionDetailScreenState();
}

class _SessionDetailScreenState extends State<SessionDetailScreen> {
  final TextEditingController _inputCtrl = TextEditingController();
  final ScrollController _scrollCtrl = ScrollController();
  bool _loadingOlder = false;
  bool _stickyBottom = true;
  bool _didInitialScroll = false;
  bool _bgTasksExpanded = false;
  bool _hasUnreadBelow = false;
  String _permMode = 'balanced';
  List<String> _pickedSkills = <String>[];

  String get _sid => widget.initialSummary.id;

  @override
  void initState() {
    super.initState();
    final draft = widget.controller.draftBySession[_sid] ?? '';
    if (draft.isNotEmpty) _inputCtrl.text = draft;
    _pickedSkills = List<String>.from(widget.controller.selectedSkillsBySession[_sid] ?? const <String>[]);
    _inputCtrl.addListener(_onInputChanged);
    _scrollCtrl.addListener(_onScroll);
    widget.controller.activeDetail.addListener(_onDetailUpdated);
    widget.controller.defaultModelByEngine.addListener(_onModelsChanged);
    widget.controller.ensureModelsLoaded();
    widget.controller.ensureQuotaLoaded();
    _loadPermMode();
  }

  Future<void> _loadPermMode() async {
    final pm = await widget.controller.ensurePermModeLoaded(widget.initialSummary.engine, sessionId: _sid);
    if (mounted && pm != null) setState(() => _permMode = pm.mode);
  }

  void _onInputChanged() {
    widget.controller.draftBySession[_sid] = _inputCtrl.text;
    if (mounted) setState(() {});
  }

  void _onModelsChanged() {
    if (mounted) setState(() {});
  }

  void _onDetailUpdated() {
    final d = widget.controller.activeDetail.value;
    if (d == null || d.id != _sid) return;
    if (d.timeline.isNotEmpty && !_didInitialScroll) {
      _didInitialScroll = true;
      WidgetsBinding.instance.addPostFrameCallback((_) => _jumpToBottom(animated: false));
    } else if (_stickyBottom && d.timeline.isNotEmpty) {
      WidgetsBinding.instance.addPostFrameCallback((_) => _jumpToBottom(animated: false));
    } else if (!_stickyBottom && mounted) {
      setState(() => _hasUnreadBelow = true);
    }
  }

  void _jumpToBottom({bool animated = true}) {
    if (!_scrollCtrl.hasClients) return;
    final target = _scrollCtrl.position.maxScrollExtent;
    if (target <= 0) return;
    if (animated) {
      _scrollCtrl.animateTo(
        target,
        duration: const Duration(milliseconds: 220),
        curve: Curves.easeOutCubic,
      );
    } else {
      _scrollCtrl.jumpTo(target);
    }
    if (mounted && (_hasUnreadBelow || !_stickyBottom)) {
      setState(() {
        _stickyBottom = true;
        _hasUnreadBelow = false;
      });
    }
  }

  void _onScroll() {
    if (!_scrollCtrl.hasClients) return;
    final pos = _scrollCtrl.position;
    final atBottom = (pos.maxScrollExtent - pos.pixels) <= 90;
    if (atBottom != _stickyBottom) {
      setState(() {
        _stickyBottom = atBottom;
        if (atBottom) _hasUnreadBelow = false;
      });
    }
    if (!_loadingOlder && pos.pixels <= 120) {
      final detail = widget.controller.activeDetail.value;
      if (detail != null && detail.hasOlder) {
        _triggerLoadOlder();
      }
    }
  }

  Future<void> _triggerLoadOlder() async {
    if (_loadingOlder || !_scrollCtrl.hasClients) return;
    final prevMax = _scrollCtrl.position.maxScrollExtent;
    final prevPx = _scrollCtrl.position.pixels;
    setState(() => _loadingOlder = true);
    await widget.controller.loadOlderMessages();
    if (!mounted) return;
    setState(() => _loadingOlder = false);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (_scrollCtrl.hasClients) {
        final delta = _scrollCtrl.position.maxScrollExtent - prevMax;
        if (delta > 0) _scrollCtrl.jumpTo(prevPx + delta);
      }
    });
  }

  @override
  void dispose() {
    widget.controller.activeDetail.removeListener(_onDetailUpdated);
    widget.controller.defaultModelByEngine.removeListener(_onModelsChanged);
    _inputCtrl.removeListener(_onInputChanged);
    _scrollCtrl.removeListener(_onScroll);
    widget.controller.closeSessionView();
    _inputCtrl.dispose();
    _scrollCtrl.dispose();
    super.dispose();
  }

  Future<void> _send() async {
    final text = _inputCtrl.text.trim();
    final hasReady = widget.controller.composerAttachments.value
        .any((a) => a.stage == AttachmentStage.ready);
    if (text.isEmpty && !hasReady) return;
    widget.controller.selectedSkillsBySession[_sid] = List<String>.from(_pickedSkills);
    _inputCtrl.clear();
    setState(() {
      _pickedSkills.clear();
      _stickyBottom = true;
    });
    final err = await widget.controller.sendPrompt(text);
    WidgetsBinding.instance.addPostFrameCallback((_) => _jumpToBottom(animated: true));
    if (!mounted || err == null) return;
    ScaffoldMessenger.of(context)
      ..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(content: Text(err)));
  }

  Future<void> _pickAttachments(FileType type, {List<String>? allowedExtensions, bool multi = true}) async {
    final res = await FilePicker.platform.pickFiles(
      type: type,
      allowedExtensions: allowedExtensions,
      allowMultiple: multi,
      withData: false,
    );
    if (res == null || res.files.isEmpty) return;
    final paths = res.files.map((f) => f.path).whereType<String>().where((p) => p.isNotEmpty).toList();
    if (paths.isEmpty) return;
    await widget.controller.enqueueFilesForUpload(paths);
  }

  /// Localized 3-column grid `+` popover matching `18_chat_composer_plus_menu.png`.
  void _showPlusGridSheet(SessionDetail detail) {
    final p = context.lmcp;
    final c = widget.controller.copy.value;
    showModalBottomSheet<void>(
      context: context,
      backgroundColor: p.surface,
      shape: RoundedRectangleBorder(
        borderRadius: const BorderRadius.vertical(top: Radius.circular(LmcpTheme.radiusMd)),
        side: BorderSide(color: p.borderStrong),
      ),
      builder: (ctx) => SafeArea(
        child: Padding(
          padding: const EdgeInsets.fromLTRB(14, 10, 14, 16),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(
                children: [
                  Text(
                    c.text('workbench.plusMenuTitle', '添加上下文与文件'),
                    style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: p.fg),
                  ),
                  const Spacer(),
                  IconButton(
                    icon: Icon(LucideIcons.x, size: 18, color: p.muted),
                    onPressed: () => Navigator.of(ctx).pop(),
                  ),
                ],
              ),
              const SizedBox(height: 8),
              GridView.count(
                crossAxisCount: 3,
                shrinkWrap: true,
                physics: const NeverScrollableScrollPhysics(),
                crossAxisSpacing: 8,
                mainAxisSpacing: 8,
                childAspectRatio: 1.08,
                children: [
                  _PlusTile(
                    icon: LucideIcons.upload,
                    label: c.text('workbench.plusUploadFile', '上传文件 / 图片'),
                    onTap: () {
                      Navigator.of(ctx).pop();
                      _showUploadMediaChoiceSheet();
                    },
                  ),
                  _PlusTile(
                    icon: LucideIcons.camera,
                    label: c.text('workbench.plusTakePhoto', '拍照'),
                    onTap: () {
                      Navigator.of(ctx).pop();
                      _pickAttachments(FileType.image, multi: false);
                    },
                  ),
                  _PlusTile(
                    icon: LucideIcons.atSign,
                    label: c.text('workbench.plusMentionFile', '@ 引用工作区文件'),
                    enabled: detail.cwd.isNotEmpty,
                    onTap: () {
                      Navigator.of(ctx).pop();
                      _showMentionFileSheet(detail);
                    },
                  ),
                  _PlusTile(
                    icon: LucideIcons.sparkles,
                    label: c.text('workbench.plusSkills', '/ 技能与快捷能力'),
                    onTap: () {
                      Navigator.of(ctx).pop();
                      _showSkillsSheet();
                    },
                  ),
                  _PlusTile(
                    icon: LucideIcons.keyRound,
                    label: c.text('workbench.plusSaveEnvSecret', '存入密钥 (.env)'),
                    enabled: detail.cwd.isNotEmpty,
                    onTap: () {
                      Navigator.of(ctx).pop();
                      _openWorkspaceFallback(detail);
                    },
                  ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }

  void _showUploadMediaChoiceSheet() {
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
              leading: Icon(LucideIcons.images, size: 18, color: p.gold),
              title: Text(
                widget.controller.copy.value.localeCode.startsWith('zh') ? '批量图片（智能压缩）' : 'Batch Images (Smart Compress)',
                style: TextStyle(fontSize: 14.5, color: p.fg),
              ),
              onTap: () {
                Navigator.of(ctx).pop();
                _pickAttachments(FileType.image, multi: true);
              },
            ),
            Divider(color: p.border, height: 1),
            ListTile(
              leading: Icon(LucideIcons.video, size: 18, color: p.gold),
              title: Text(
                widget.controller.copy.value.localeCode.startsWith('zh') ? '视频（720p 硬件压缩）' : 'Video (720p HW Compress)',
                style: TextStyle(fontSize: 14.5, color: p.fg),
              ),
              onTap: () {
                Navigator.of(ctx).pop();
                _pickAttachments(FileType.video, multi: false);
              },
            ),
            Divider(color: p.border, height: 1),
            ListTile(
              leading: Icon(LucideIcons.fileText, size: 18, color: p.gold),
              title: Text(
                widget.controller.copy.value.localeCode.startsWith('zh') ? 'PDF / 文档（智能压缩）' : 'PDF / Docs (Smart Compress)',
                style: TextStyle(fontSize: 14.5, color: p.fg),
              ),
              onTap: () {
                Navigator.of(ctx).pop();
                _pickAttachments(
                  FileType.custom,
                  allowedExtensions: const <String>['pdf', 'txt', 'md', 'json', 'zip', 'csv'],
                  multi: true,
                );
              },
            ),
          ],
        ),
      ),
    );
  }

  /// Localized Skills & Presets sheet matching `19_chat_composer_skills_popover.png`.
  void _showSkillsSheet() {
    widget.controller.ensureSkillsLoaded();
    final p = context.lmcp;
    final c = widget.controller.copy.value;
    final qCtrl = TextEditingController();
    final isZh = c.localeCode.startsWith('zh');
    final presets = <(String, String, IconData)>[
      (
        'handoff',
        isZh ? '整理当前进度与关键文件，无缝交接给另一模型或新会话' : 'Summarize progress & key files for seamless handoff to another model or session',
        LucideIcons.arrowUpRight,
      ),
      (
        'advisor',
        isZh ? '基于真实代码库给出只读架构复核与风险建议' : 'Read-only architecture review and risk guidance from the real codebase',
        LucideIcons.search,
      ),
      (
        'committee',
        isZh ? '多视角深挖根因并综合反方意见形成只读共识方案' : 'Multi-perspective root-cause analysis and consensus plan',
        LucideIcons.layers,
      ),
    ];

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
          final q = qCtrl.text.trim().toLowerCase();
          return SafeArea(
            child: ConstrainedBox(
              constraints: BoxConstraints(maxHeight: MediaQuery.sizeOf(ctx).height * 0.72),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Padding(
                    padding: const EdgeInsets.fromLTRB(10, 10, 8, 8),
                    child: Row(
                      children: [
                        IconButton(
                          icon: Icon(LucideIcons.chevronLeft, size: 18, color: p.muted),
                          onPressed: () => Navigator.of(ctx).pop(),
                        ),
                        Expanded(
                          child: SizedBox(
                            height: 36,
                            child: TextField(
                              controller: qCtrl,
                              onChanged: (_) => setSheetState(() {}),
                              style: TextStyle(fontSize: 14, color: p.fg),
                              decoration: InputDecoration(
                                hintText: c.text('workbench.skillSearchPlaceholder', '搜索快捷能力或技能...'),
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
                    child: ValueListenableBuilder<List<SkillItem>>(
                      valueListenable: widget.controller.skillsList,
                      builder: (context, skills, _) {
                        final filtSkills = q.isEmpty
                            ? skills
                            : skills.where((s) => s.name.toLowerCase().contains(q) || s.description.toLowerCase().contains(q)).toList(growable: false);
                        return ListView(
                          shrinkWrap: true,
                          padding: const EdgeInsets.fromLTRB(12, 10, 12, 16),
                          children: [
                            Text(isZh ? '协作预设' : 'Presets', style: TextStyle(fontSize: 13, color: p.muted, fontWeight: FontWeight.w600)),
                            const SizedBox(height: 6),
                            for (final (id, desc, icon) in presets)
                              if (q.isEmpty || id.contains(q) || desc.contains(q))
                                ListTile(
                                  dense: true,
                                  contentPadding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                                  leading: Icon(icon, size: 16, color: p.gold),
                                  title: Text('/$id', style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: p.fg)),
                                  subtitle: Text(desc, maxLines: 2, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 13, color: p.muted)),
                                  onTap: () {
                                    setState(() {
                                      if (!_pickedSkills.contains(id)) _pickedSkills.add(id);
                                    });
                                    Navigator.of(ctx).pop();
                                  },
                                ),
                            if (filtSkills.isNotEmpty) ...[
                              const SizedBox(height: 10),
                              Text(isZh ? '可用技能' : 'Skills', style: TextStyle(fontSize: 13, color: p.muted, fontWeight: FontWeight.w600)),
                              const SizedBox(height: 6),
                              for (final sk in filtSkills)
                                ListTile(
                                  dense: true,
                                  contentPadding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                                  leading: Icon(LucideIcons.sparkles, size: 15, color: p.muted),
                                  title: Text('/${sk.name}', style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: p.fg)),
                                  subtitle: sk.description.isNotEmpty
                                      ? Text(sk.description, maxLines: 2, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 13, color: p.muted))
                                      : null,
                                  onTap: () {
                                    setState(() {
                                      if (!_pickedSkills.contains(sk.name)) _pickedSkills.add(sk.name);
                                    });
                                    Navigator.of(ctx).pop();
                                  },
                                ),
                            ],
                          ],
                        );
                      },
                    ),
                  ),
                ],
              ),
            ),
          );
        },
      ),
    ).whenComplete(qCtrl.dispose);
  }

  /// Workspace file citation picker matching `20_chat_composer_mention_popover.png`.
  void _showMentionFileSheet(SessionDetail detail) {
    final p = context.lmcp;
    final c = widget.controller.copy.value;
    final qCtrl = TextEditingController();
    List<WorkspaceFileEntry> files = const <WorkspaceFileEntry>[];
    String err = '';
    bool loading = true;
    bool requested = false;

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
          Future<void> search(String q) async {
            setSheetState(() {
              loading = true;
              err = '';
            });
            final res = await widget.controller.api.fetchWorkspaceFiles(cwd: detail.cwd, query: q);
            if (!ctx.mounted) return;
            setSheetState(() {
              loading = false;
              files = res.data ?? const <WorkspaceFileEntry>[];
              err = res.ok
                  ? ''
                  : (res.error.isNotEmpty
                      ? res.error
                      : (c.localeCode.startsWith('zh') ? '无法读取目录' : 'Unable to read directory'));
            });
          }

          if (!requested) {
            requested = true;
            Future.microtask(() => search(''));
          }

          return SafeArea(
            child: ConstrainedBox(
              constraints: BoxConstraints(maxHeight: MediaQuery.sizeOf(ctx).height * 0.65),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Padding(
                    padding: const EdgeInsets.fromLTRB(10, 10, 8, 8),
                    child: Row(
                      children: [
                        IconButton(
                          icon: Icon(LucideIcons.chevronLeft, size: 18, color: p.muted),
                          onPressed: () => Navigator.of(ctx).pop(),
                        ),
                        Expanded(
                          child: SizedBox(
                            height: 36,
                            child: TextField(
                              controller: qCtrl,
                              onChanged: (v) => search(v),
                              style: TextStyle(fontSize: 14, color: p.fg),
                              decoration: InputDecoration(
                                hintText: c.text('workbench.mentionSearchPlaceholder', '搜索工作区文件...'),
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
                  if (loading)
                    const Padding(padding: EdgeInsets.all(24), child: CircularProgressIndicator())
                  else if (err.isNotEmpty)
                    Padding(
                      padding: const EdgeInsets.all(20),
                      child: Text(err, textAlign: TextAlign.center, style: TextStyle(fontSize: 13.5, color: p.muted)),
                    )
                  else
                    Flexible(
                      child: ListView.separated(
                        shrinkWrap: true,
                        itemCount: files.length,
                        separatorBuilder: (_, _) => Divider(color: p.border, height: 1),
                        itemBuilder: (context, i) {
                          final f = files[i];
                          return ListTile(
                            dense: true,
                            leading: Icon(f.isDir ? LucideIcons.folder : LucideIcons.fileText, size: 15, color: p.muted),
                            title: Text(f.relPath, maxLines: 1, overflow: TextOverflow.ellipsis, style: LmcpTheme.monoStyle(fontSize: 13, color: p.fg)),
                            onTap: () {
                              final cur = _inputCtrl.text;
                              _inputCtrl.text = '$cur@${f.relPath} ';
                              _inputCtrl.selection = TextSelection.collapsed(offset: _inputCtrl.text.length);
                              Navigator.of(ctx).pop();
                            },
                          );
                        },
                      ),
                    ),
                ],
              ),
            ),
          );
        },
      ),
    ).whenComplete(qCtrl.dispose);
  }

  /// Permission mode sheet matching `22_chat_composer_perm_popover.png`.
  void _showPermModeSheet(SessionDetail detail) {
    final p = context.lmcp;
    final c = widget.controller.copy.value;
    final key = '${detail.engine.toLowerCase()}::${detail.id}';
    final pm = widget.controller.permModesByKey.value[key];
    final options = pm?.options ?? PermModeState.defaultOptions;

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
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 12, 10, 10),
              child: Row(
                children: [
                  Text(c.text('session.agPermTitle', '本地权限'), style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: p.fg)),
                  const Spacer(),
                  IconButton(
                    icon: Icon(LucideIcons.x, size: 18, color: p.muted),
                    onPressed: () => Navigator.of(ctx).pop(),
                  ),
                ],
              ),
            ),
            Divider(color: p.border, height: 1),
            for (final opt in options)
              InkWell(
                onTap: () async {
                  setState(() => _permMode = opt.id);
                  Navigator.of(ctx).pop();
                  await widget.controller.updatePermMode(detail.engine, opt.id, sessionId: detail.id);
                },
                child: Container(
                  color: _permMode == opt.id ? p.goldSoft : Colors.transparent,
                  padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 13),
                  child: Row(
                    children: [
                      Expanded(child: Text(opt.label, style: TextStyle(fontSize: 14.5, color: p.fg))),
                      if (_permMode == opt.id) Icon(LucideIcons.check, size: 16, color: p.gold),
                    ],
                  ),
                ),
              ),
            const SizedBox(height: 8),
          ],
        ),
      ),
    );
  }

  /// Model + Reasoning Effort + Cross-engine Handoff sheet matching `21_chat_composer_model_popover.png`.
  void _showModelPickerSheet(SessionDetail detail) {
    widget.controller.ensureModelsLoaded();
    final p = context.lmcp;
    final c = widget.controller.copy.value;
    final qCtrl = TextEditingController();
    final selectedModel = widget.controller.selectedModelBySession[detail.id] ?? '';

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
          final q = qCtrl.text.trim().toLowerCase();
          return SafeArea(
            child: ConstrainedBox(
              constraints: BoxConstraints(maxHeight: MediaQuery.sizeOf(ctx).height * 0.7),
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
                              controller: qCtrl,
                              onChanged: (_) => setSheetState(() {}),
                              style: TextStyle(fontSize: 14, color: p.fg),
                              decoration: InputDecoration(
                                hintText: c.text('session.modelSearchPlaceholder', '搜索或输入模型 ID...'),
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
                    child: ValueListenableBuilder<Map<String, List<ModelOption>>>(
                      valueListenable: widget.controller.modelsByEngine,
                      builder: (context, map, _) {
                        final list = map[detail.engine.toLowerCase()] ?? const <ModelOption>[];
                        final filtered = q.isEmpty
                            ? list
                            : list.where((m) => m.id.toLowerCase().contains(q) || m.label.toLowerCase().contains(q)).toList(growable: false);
                        return ListView(
                          shrinkWrap: true,
                          children: [
                            InkWell(
                              onTap: () {
                                setState(() {
                                  widget.controller.selectedModelBySession.remove(detail.id);
                                });
                                Navigator.of(ctx).pop();
                              },
                              child: Container(
                                color: selectedModel.isEmpty ? p.goldSoft : Colors.transparent,
                                padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
                                child: Row(
                                  children: [
                                    Expanded(
                                      child: Column(
                                        crossAxisAlignment: CrossAxisAlignment.start,
                                        children: [
                                          Text(
                                            detail.model.isNotEmpty
                                                ? '${c.text('session.modelDefault', '默认模型')} · ${shortModelLabel(detail.model)}'
                                                : c.text('session.modelDefault', '默认模型'),
                                            style: TextStyle(fontSize: 14.5, fontWeight: FontWeight.w600, color: p.fg),
                                          ),
                                          if (detail.model.isNotEmpty)
                                            Text(detail.model, style: LmcpTheme.monoStyle(fontSize: 13, color: p.muted)),
                                        ],
                                      ),
                                    ),
                                    if (selectedModel.isEmpty) Icon(LucideIcons.check, size: 16, color: p.gold),
                                  ],
                                ),
                              ),
                            ),
                            for (final m in filtered) ...[
                              Divider(color: p.border, height: 1),
                              InkWell(
                                onTap: () {
                                  setState(() {
                                    widget.controller.selectedModelBySession[detail.id] = m.id;
                                  });
                                  Navigator.of(ctx).pop();
                                },
                                child: Container(
                                  color: selectedModel == m.id ? p.goldSoft : Colors.transparent,
                                  padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
                                  child: Row(
                                    children: [
                                      Expanded(
                                        child: Column(
                                          crossAxisAlignment: CrossAxisAlignment.start,
                                          children: [
                                            Text(m.label, style: TextStyle(fontSize: 14.5, fontWeight: FontWeight.w500, color: p.fg)),
                                            Text(m.id, style: LmcpTheme.monoStyle(fontSize: 13, color: p.muted)),
                                          ],
                                        ),
                                      ),
                                      if (selectedModel == m.id) Icon(LucideIcons.check, size: 16, color: p.gold),
                                    ],
                                  ),
                                ),
                              ),
                            ],
                          ],
                        );
                      },
                    ),
                  ),
                ],
              ),
            ),
          );
        },
      ),
    ).whenComplete(qCtrl.dispose);
  }

  String _resolveModelDisplayLabel(String id, String engine) {
    final list = widget.controller.modelsByEngine.value[engine.toLowerCase()];
    if (list != null) {
      for (final m in list) {
        if (m.id == id && m.label.isNotEmpty) return m.label;
      }
    }
    return shortModelLabel(id);
  }

  void _openWorkspaceFallback(SessionDetail detail) {
    final origin = widget.controller.api.baseUrl;
    if (origin.isEmpty) return;
    final url = '$origin/remote/chat/${Uri.encodeComponent(detail.engine)}/session/${Uri.encodeComponent(detail.sessionId)}';
    Navigator.of(context).push(
      CupertinoPageRoute<void>(
        builder: (_) => WorkspaceWebViewSheet(
          title: widget.controller.copy.value.workspaceBtn,
          url: url,
          trustedOrigin: origin,
          bearerToken: widget.controller.api.token,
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
        return ValueListenableBuilder<SessionDetail?>(
          valueListenable: widget.controller.activeDetail,
          builder: (context, liveDetail, _) {
            final detail = (liveDetail != null && liveDetail.id == _sid)
                ? liveDetail
                : SessionDetail.fromSummary(widget.initialSummary);
            final title = detail.title.trim().isNotEmpty ? detail.title.trim() : copy.untitled;
            final items = detail.timeline;
            final isRunning = detail.status == 'running';
            final hasPayload = _inputCtrl.text.trim().isNotEmpty ||
                widget.controller.composerAttachments.value.any((a) => a.stage == AttachmentStage.ready);
            final isFullAuto = const <String>{'turbo', 'bypassPermissions', 'never', 'yolo', 'danger-full-access', 'auto_approve', 'auto'}
                .contains(_permMode);
            final activeModel = widget.controller.selectedModelBySession[detail.id] ??
                (detail.model.isNotEmpty
                    ? detail.model
                    : (widget.controller.defaultModelByEngine.value[detail.engine.toLowerCase()] ?? ''));
            final modelLabel = activeModel.isNotEmpty
                ? _resolveModelDisplayLabel(activeModel, detail.engine)
                : copy.text('session.modelDefault', '默认模型');
            final ctxFrac = detail.contextWindow > 0 ? (detail.contextTokens / detail.contextWindow).clamp(0.0, 1.0) : null;

            return Scaffold(
              backgroundColor: p.bg,
              // Header matching `13_chat_detail_real_long.png` & `34_chat_detail_light_zenith.png`
              appBar: PreferredSize(
                preferredSize: const Size.fromHeight(52),
                child: Container(
                  decoration: BoxDecoration(
                    color: p.rail,
                    border: Border(bottom: BorderSide(color: p.border, width: 1)),
                  ),
                  child: SafeArea(
                    bottom: false,
                    child: SizedBox(
                      height: 52,
                      child: Row(
                        children: [
                          IconButton(
                            tooltip: copy.backToList,
                            icon: Icon(LucideIcons.chevronLeft, size: 22, color: p.fg),
                            onPressed: () => Navigator.of(context).maybePop(),
                          ),
                          Expanded(
                            child: Column(
                              mainAxisAlignment: MainAxisAlignment.center,
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(
                                  title,
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                  style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: p.fg, height: 1.25),
                                ),
                                const SizedBox(height: 1),
                                Row(
                                  children: [
                                    EngineBrandIcon(engine: detail.engine, size: 14),
                                    const SizedBox(width: 5),
                                    Flexible(
                                      child: Text(
                                        EngineBadge.displayName(detail.engine),
                                        maxLines: 1,
                                        overflow: TextOverflow.ellipsis,
                                        style: TextStyle(fontSize: 13, color: p.muted, height: 1.1),
                                      ),
                                    ),
                                    if (isRunning || detail.status == 'waiting' || detail.status == 'error') ...[
                                      const SizedBox(width: 6),
                                      StatusDot(
                                        status: detail.status == 'error' ? 'error' : (isRunning ? 'gold' : 'waiting'),
                                        size: 6.5,
                                      ),
                                    ],
                                  ],
                                ),
                              ],
                            ),
                          ),
                          if (detail.activeSubagents.isNotEmpty)
                            IconButton(
                              tooltip: 'Subagents (${detail.activeSubagents.length})',
                              onPressed: () => _openWorkspaceFallback(detail),
                              icon: Icon(LucideIcons.users, size: 17, color: p.gold),
                            ),
                          IconButton(
                            tooltip: copy.workspaceBtn,
                            onPressed: () => _openWorkspaceFallback(detail),
                            icon: Icon(LucideIcons.panelRight, size: 18, color: p.muted),
                          ),
                          if (widget.controller.sessionsState.value.canDispatchAgents)
                            IconButton(
                              tooltip: copy.newSession,
                              onPressed: () => Navigator.of(context).push(
                                CupertinoPageRoute<void>(
                                  builder: (_) => DraftSessionScreen(
                                    controller: widget.controller,
                                    initialEngine: detail.engine,
                                    initialProjectPath: detail.cwd,
                                  ),
                                ),
                              ),
                              icon: Icon(LucideIcons.plus, size: 19, color: p.muted),
                            ),
                          IconButton(
                            tooltip: copy.text('session.moreActions', '更多操作'),
                            onPressed: () => showSessionActionSheet(
                              context: context,
                              controller: widget.controller,
                              session: widget.initialSummary.copyWith(
                                title: detail.title,
                                status: detail.status,
                                canStop: detail.canStop,
                                pinned: detail.pinned,
                                pinScope: detail.pinScope,
                                archived: detail.archived,
                              ),
                              canStopOverride: detail.canStop,
                              onAfterArchive: () => Navigator.of(context).maybePop(),
                            ),
                            icon: Icon(
                              detail.pinned ? LucideIcons.pin : LucideIcons.ellipsis,
                              size: 18,
                              color: detail.pinned ? p.gold : p.muted,
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),
                ),
              ),
              body: Column(
                children: [
                  Expanded(
                    child: Stack(
                      children: [
                        ValueListenableBuilder<bool>(
                          valueListenable: widget.controller.detailLoading,
                          builder: (context, loading, _) {
                            if (loading && items.isEmpty) {
                              return const Center(child: CircularProgressIndicator());
                            }
                            if (items.isEmpty) {
                              return Center(
                                child: Text(copy.sendPlaceholder, style: TextStyle(fontSize: 14, color: p.muted)),
                              );
                            }
                            final totalCount = items.length + (detail.hasOlder ? 1 : 0) + (isRunning ? 1 : 0);
                            return SelectionArea(
                              child: CustomScrollView(
                                controller: _scrollCtrl,
                                reverse: false,
                                scrollCacheExtent: const ScrollCacheExtent.pixels(900),
                                physics: const BouncingScrollPhysics(parent: AlwaysScrollableScrollPhysics()),
                                slivers: [
                                  SliverPadding(
                                    padding: const EdgeInsets.fromLTRB(14, 14, 14, 24),
                                    sliver: SliverList.builder(
                                      itemCount: totalCount,
                                      itemBuilder: (context, idx) {
                                        if (detail.hasOlder && idx == 0) {
                                          return Center(
                                            child: Padding(
                                              padding: const EdgeInsets.only(bottom: 12),
                                              child: OutlinedButton(
                                                style: OutlinedButton.styleFrom(
                                                  minimumSize: const Size(0, 32),
                                                  padding: const EdgeInsets.symmetric(horizontal: 14),
                                                ),
                                                onPressed: _loadingOlder ? null : _triggerLoadOlder,
                                                child: Text(
                                                  _loadingOlder ? copy.text('workbench.loadingMore', '加载中...') : copy.loadOlder,
                                                  style: const TextStyle(fontSize: 13),
                                                ),
                                              ),
                                            ),
                                          );
                                        }
                                        final adj = idx - (detail.hasOlder ? 1 : 0);
                                        if (adj == items.length && isRunning) {
                                          return Padding(
                                            padding: const EdgeInsets.only(top: 4),
                                            child: Row(
                                              children: [
                                                const StatusDot(status: 'gold', size: 7),
                                                const SizedBox(width: 8),
                                                Text(
                                                  copy.text('session.runningGenerating', '生成中...'),
                                                  style: TextStyle(fontSize: 13.5, color: p.muted),
                                                ),
                                              ],
                                            ),
                                          );
                                        }
                                        final item = items[adj];
                                        return RepaintBoundary(
                                          child: Padding(
                                            padding: const EdgeInsets.only(bottom: 14),
                                            child: _TimelineTurnTile(
                                              item: item,
                                              copy: copy,
                                              sessionId: detail.id,
                                              controller: widget.controller,
                                            ),
                                          ),
                                        );
                                      },
                                    ),
                                  ),
                                ],
                              ),
                            );
                          },
                        ),
                        // Floating scroll-to-bottom pill matching `17_chat_detail_scroll_bottom_pill.png`
                        if (!_stickyBottom)
                          Positioned(
                            right: 12,
                            bottom: 12,
                            child: InkWell(
                              onTap: () => _jumpToBottom(animated: true),
                              borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
                              child: Container(
                                padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 7),
                                decoration: BoxDecoration(
                                  color: p.surface,
                                  border: Border.all(color: _hasUnreadBelow ? p.gold : p.borderStrong),
                                  borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
                                ),
                                child: Row(
                                  mainAxisSize: MainAxisSize.min,
                                  children: [
                                    if (_hasUnreadBelow) ...[
                                      Container(width: 6, height: 6, decoration: BoxDecoration(color: p.gold, shape: BoxShape.circle)),
                                      const SizedBox(width: 6),
                                    ],
                                    Icon(LucideIcons.arrowDown, size: 14, color: p.fg),
                                    const SizedBox(width: 5),
                                    Text(
                                      copy.text('nav.scrollToBottom', '回到底部'),
                                      style: TextStyle(fontSize: 13, color: p.fg),
                                    ),
                                  ],
                                ),
                              ),
                            ),
                          ),
                      ],
                    ),
                  ),
                  // Background running tasks bar (`13_chat_detail_real_long.png`)
                  if (detail.activeBackgroundTasks.isNotEmpty)
                    Container(
                      margin: const EdgeInsets.fromLTRB(10, 0, 10, 6),
                      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 7),
                      decoration: BoxDecoration(
                        color: p.surface,
                        border: Border.all(color: p.gold.withValues(alpha: 0.7)),
                        borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
                      ),
                      child: Column(
                        mainAxisSize: MainAxisSize.min,
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          InkWell(
                            onTap: () => setState(() => _bgTasksExpanded = !_bgTasksExpanded),
                            child: Row(
                              children: [
                                Container(width: 6, height: 6, decoration: BoxDecoration(color: p.gold, shape: BoxShape.circle)),
                                const SizedBox(width: 7),
                                Expanded(
                                  child: Text(
                                    copy.localeCode.startsWith('zh')
                                        ? '后台运行中 · ${detail.activeBackgroundTasks.length} 个任务'
                                        : 'Background · ${detail.activeBackgroundTasks.length} running',
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                    style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: p.gold),
                                  ),
                                ),
                                Icon(_bgTasksExpanded ? LucideIcons.chevronDown : LucideIcons.chevronUp, size: 15, color: p.muted),
                              ],
                            ),
                          ),
                          if (_bgTasksExpanded) ...[
                            const SizedBox(height: 6),
                            for (final t in detail.activeBackgroundTasks)
                              Padding(
                                padding: const EdgeInsets.symmetric(vertical: 2),
                                child: Text(
                                  (t['summary'] ?? t['command'] ?? t['taskId'] ?? '').toString(),
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                  style: LmcpTheme.monoStyle(fontSize: 13, color: p.muted),
                                ),
                              ),
                          ],
                        ],
                      ),
                    ),
                  // Queued messages banner
                  if (detail.queuedCount > 0)
                    Container(
                      margin: const EdgeInsets.fromLTRB(10, 0, 10, 6),
                      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                      decoration: BoxDecoration(
                        color: p.surface,
                        border: Border.all(color: p.borderStrong),
                        borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
                      ),
                      child: Row(
                        children: [
                          Text(
                            copy.localeCode.startsWith('zh') ? '队列中 · ${detail.queuedCount} 条' : 'Queued · ${detail.queuedCount}',
                            style: TextStyle(fontSize: 13, color: p.muted),
                          ),
                          const Spacer(),
                          InkWell(
                            onTap: () => widget.controller.api.clearQueue(detail.id),
                            child: Text(copy.localeCode.startsWith('zh') ? '清空' : 'Clear', style: TextStyle(fontSize: 13, color: p.err)),
                          ),
                        ],
                      ),
                    ),
                  // 2-Row Industrial Composer Card (`13_chat_detail_real_long.png` / `34_chat_detail_light_zenith.png`)
                  Container(
                    color: p.rail,
                    child: SafeArea(
                      top: false,
                      minimum: const EdgeInsets.fromLTRB(10, 6, 10, 10),
                      child: Container(
                        padding: const EdgeInsets.fromLTRB(10, 8, 8, 8),
                        decoration: BoxDecoration(
                          color: p.surface,
                          border: Border.all(color: p.borderStrong, width: 1),
                          borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
                        ),
                        child: Column(
                          mainAxisSize: MainAxisSize.min,
                          crossAxisAlignment: CrossAxisAlignment.stretch,
                          children: [
                            // Attachment & Skill chips tray
                            ValueListenableBuilder<List<PendingAttachment>>(
                              valueListenable: widget.controller.composerAttachments,
                              builder: (context, items, _) {
                                if (items.isEmpty && _pickedSkills.isEmpty) return const SizedBox.shrink();
                                return Padding(
                                  padding: const EdgeInsets.only(bottom: 6),
                                  child: Wrap(
                                    spacing: 6,
                                    runSpacing: 6,
                                    children: [
                                      for (final sk in _pickedSkills)
                                        Container(
                                          padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
                                          decoration: BoxDecoration(
                                            color: p.goldSoft,
                                            border: Border.all(color: p.gold),
                                            borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
                                          ),
                                          child: Row(
                                            mainAxisSize: MainAxisSize.min,
                                            children: [
                                              Text('/$sk', style: LmcpTheme.monoStyle(fontSize: 13, color: p.fg)),
                                              const SizedBox(width: 4),
                                              InkWell(
                                                onTap: () => setState(() => _pickedSkills.remove(sk)),
                                                child: Icon(LucideIcons.x, size: 12, color: p.muted),
                                              ),
                                            ],
                                          ),
                                        ),
                                      for (final a in items)
                                        Container(
                                          padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
                                          decoration: BoxDecoration(
                                            color: p.bg,
                                            border: Border.all(
                                              color: a.stage == AttachmentStage.error
                                                  ? p.err
                                                  : (a.stage == AttachmentStage.ready ? p.gold : p.borderStrong),
                                            ),
                                            borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
                                          ),
                                          child: Row(
                                            mainAxisSize: MainAxisSize.min,
                                            children: [
                                              Text(a.name, style: TextStyle(fontSize: 13, color: p.fg)),
                                              const SizedBox(width: 5),
                                              Text(
                                                a.stage == AttachmentStage.compressing
                                                    ? (copy.localeCode.startsWith('zh') ? '压缩中' : 'Compressing')
                                                    : a.stage == AttachmentStage.uploading
                                                        ? '${(a.progress * 100).round()}%'
                                                        : a.stage == AttachmentStage.error
                                                            ? (copy.localeCode.startsWith('zh') ? '失败' : 'Failed')
                                                            : a.ratioLabel,
                                                style: LmcpTheme.monoStyle(fontSize: 13, color: a.stage == AttachmentStage.error ? p.err : p.muted),
                                              ),
                                              const SizedBox(width: 4),
                                              InkWell(
                                                onTap: () => widget.controller.removeAttachment(a.id),
                                                child: Icon(LucideIcons.x, size: 12, color: p.muted),
                                              ),
                                            ],
                                          ),
                                        ),
                                    ],
                                  ),
                                );
                              },
                            ),
                            // Row 1: Textarea
                            TextField(
                              controller: _inputCtrl,
                              enabled: detail.canReply,
                              minLines: 2,
                              maxLines: 6,
                              style: TextStyle(fontSize: 15, color: p.fg, height: 1.45),
                              textInputAction: TextInputAction.newline,
                              decoration: InputDecoration(
                                border: InputBorder.none,
                                enabledBorder: InputBorder.none,
                                focusedBorder: InputBorder.none,
                                filled: false,
                                contentPadding: const EdgeInsets.symmetric(horizontal: 2, vertical: 2),
                                hintText: isRunning
                                    ? (widget.controller.runningSendMode.value == 'steer'
                                        ? copy.text('session.steerPlaceholder', '当前正在运行，输入内容将实时追加引导...')
                                        : copy.text('session.queuePlaceholder', '当前正在运行，发送将排入队列...'))
                                    : copy.sendPlaceholder,
                              ),
                            ),
                            const SizedBox(height: 6),
                            Container(height: 1, color: p.border),
                            const SizedBox(height: 6),
                            // Row 2: [+] [DualRing] [Shield] [Model v] [Send/Stop]
                            Row(
                              children: [
                                InkWell(
                                  onTap: detail.canReply ? () => _showPlusGridSheet(detail) : null,
                                  borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
                                  child: Container(
                                    width: 32,
                                    height: 32,
                                    alignment: Alignment.center,
                                    decoration: BoxDecoration(
                                      color: p.bg,
                                      border: Border.all(color: p.borderStrong),
                                      borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
                                    ),
                                    child: Icon(LucideIcons.plus, size: 16, color: p.fg),
                                  ),
                                ),
                                const SizedBox(width: 6),
                                ValueListenableBuilder<Map<String, dynamic>>(
                                  valueListenable: widget.controller.quotaSnapshot,
                                  builder: (context, qMap, _) => ContextQuotaRingButton(
                                    ctxFraction: ctxFrac ?? (detail.contextTokens > 0 ? (detail.contextTokens / 1000000.0).clamp(0.08, 1.0) : null),
                                    quotaFraction: qMap.isNotEmpty ? 0.85 : null,
                                    onTap: () => showLiveStatusQuotaSheet(
                                      context: context,
                                      controller: widget.controller,
                                      detail: detail,
                                    ),
                                  ),
                                ),
                                const SizedBox(width: 6),
                                InkWell(
                                  onTap: () => _showPermModeSheet(detail),
                                  borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
                                  child: Container(
                                    width: 32,
                                    height: 32,
                                    alignment: Alignment.center,
                                    decoration: BoxDecoration(
                                      color: (isFullAuto ? p.err : p.gold).withValues(alpha: 0.14),
                                      border: Border.all(color: isFullAuto ? p.err : p.gold),
                                      borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
                                    ),
                                    child: Icon(
                                      isFullAuto ? LucideIcons.shieldCheck : LucideIcons.shield,
                                      size: 16,
                                      color: isFullAuto ? p.err : p.gold,
                                    ),
                                  ),
                                ),
                                const SizedBox(width: 6),
                                Expanded(
                                  child: InkWell(
                                    onTap: () => _showModelPickerSheet(detail),
                                    borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
                                    child: Container(
                                      height: 32,
                                      padding: const EdgeInsets.symmetric(horizontal: 8),
                                      decoration: BoxDecoration(
                                        color: p.bg,
                                        border: Border.all(color: p.borderStrong),
                                        borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
                                      ),
                                      child: Row(
                                        children: [
                                          Expanded(
                                            child: Text(
                                              modelLabel,
                                              maxLines: 1,
                                              overflow: TextOverflow.ellipsis,
                                              style: TextStyle(fontSize: 13, fontWeight: FontWeight.w500, color: p.fg),
                                            ),
                                          ),
                                          Icon(LucideIcons.chevronDown, size: 14, color: p.muted),
                                        ],
                                      ),
                                    ),
                                  ),
                                ),
                                const SizedBox(width: 6),
                                ValueListenableBuilder<bool>(
                                  valueListenable: widget.controller.sending,
                                  builder: (context, isSending, _) {
                                    if (isSending) {
                                      return Container(
                                        width: 32,
                                        height: 32,
                                        alignment: Alignment.center,
                                        decoration: BoxDecoration(
                                          color: p.gold,
                                          borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
                                        ),
                                        child: SizedBox(
                                          width: 14,
                                          height: 14,
                                          child: CircularProgressIndicator(strokeWidth: 2, color: p.goldFg),
                                        ),
                                      );
                                    }
                                    if ((isRunning || detail.status == 'waiting') && detail.canStop && !hasPayload) {
                                      return InkWell(
                                        onTap: widget.controller.stopActiveSession,
                                        borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
                                        child: Container(
                                          width: 32,
                                          height: 32,
                                          alignment: Alignment.center,
                                          decoration: BoxDecoration(
                                            color: p.err.withValues(alpha: 0.16),
                                            border: Border.all(color: p.err),
                                            borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
                                          ),
                                          child: Icon(LucideIcons.square, size: 12, color: p.err),
                                        ),
                                      );
                                    }
                                    return SizedBox(
                                      width: 32,
                                      height: 32,
                                      child: ElevatedButton(
                                        style: ElevatedButton.styleFrom(
                                          padding: EdgeInsets.zero,
                                          minimumSize: const Size(32, 32),
                                        ),
                                        onPressed: detail.canReply ? _send : null,
                                        child: Icon(LucideIcons.arrowUp, size: 16, color: p.goldFg),
                                      ),
                                    );
                                  },
                                ),
                              ],
                            ),
                          ],
                        ),
                      ),
                    ),
                  ),
                ],
              ),
            );
          },
        );
      },
    );
  }
}

class _PlusTile extends StatelessWidget {
  const _PlusTile({
    required this.icon,
    required this.label,
    required this.onTap,
    this.enabled = true,
  });

  final IconData icon;
  final String label;
  final VoidCallback onTap;
  final bool enabled;

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    return Opacity(
      opacity: enabled ? 1.0 : 0.45,
      child: InkWell(
        onTap: enabled ? onTap : null,
        borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 10),
          decoration: BoxDecoration(
            color: p.bg,
            border: Border.all(color: p.borderStrong),
            borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
          ),
          child: Column(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              Icon(icon, size: 20, color: p.gold),
              const SizedBox(height: 8),
              Text(
                label,
                textAlign: TextAlign.center,
                maxLines: 2,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(fontSize: 13, fontWeight: FontWeight.w500, color: p.fg, height: 1.25),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _TimelineTurnTile extends StatefulWidget {
  const _TimelineTurnTile({
    required this.item,
    required this.copy,
    required this.sessionId,
    required this.controller,
  });

  final TimelineItem item;
  final AppCopy copy;
  final String sessionId;
  final AppController controller;

  @override
  State<_TimelineTurnTile> createState() => _TimelineTurnTileState();
}

class _TimelineTurnTileState extends State<_TimelineTurnTile> {
  bool _userExpanded = false;

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    final item = widget.item;
    final copy = widget.copy;

    if (item.kind == 'handoff_divider') {
      final target = item.toModel.isNotEmpty
          ? '${EngineBadge.displayName(item.toEngine)} · ${item.toModel}'
          : EngineBadge.displayName(item.toEngine);
      return Row(
        children: [
          Expanded(child: Divider(color: p.borderStrong)),
          Container(
            margin: const EdgeInsets.symmetric(horizontal: 8),
            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
            decoration: BoxDecoration(
              color: p.surface,
              border: Border.all(color: p.borderStrong),
              borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
            ),
            child: Text('↪ $target', style: LmcpTheme.monoStyle(fontSize: 13, color: p.muted)),
          ),
          Expanded(child: Divider(color: p.borderStrong)),
        ],
      );
    }

    if (item.kind == 'process_group' || item.kind == 'tool_group') {
      return ProcessGroupCard(
        item: item,
        copy: copy,
        sessionId: widget.sessionId,
        controller: widget.controller,
      );
    }

    if (item.kind == 'user') {
      final rel = formatCompactRelTime(item.time, isZh: copy.localeCode.startsWith('zh'));
      final isLong = item.text.length > 260 || item.text.split('\n').length > 6;
      return Align(
        alignment: Alignment.centerRight,
        child: ConstrainedBox(
          constraints: BoxConstraints(maxWidth: MediaQuery.sizeOf(context).width * 0.86),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.end,
            children: [
              if (item.attachments.isNotEmpty)
                Padding(
                  padding: const EdgeInsets.only(bottom: 5),
                  child: Wrap(
                    spacing: 6,
                    runSpacing: 6,
                    alignment: WrapAlignment.end,
                    children: [
                      for (final att in item.attachments)
                        Container(
                          padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                          decoration: BoxDecoration(
                            color: p.surface,
                            border: Border.all(color: p.borderStrong),
                            borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
                          ),
                          child: Row(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              Icon(LucideIcons.paperclip, size: 12.5, color: p.muted),
                              const SizedBox(width: 4),
                              Text(
                                (att['name'] ?? 'attachment').toString(),
                                style: TextStyle(fontSize: 13, color: p.fg),
                              ),
                            ],
                          ),
                        ),
                    ],
                  ),
                ),
              ClipRRect(
                borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
                child: Container(
                  padding: const EdgeInsets.symmetric(horizontal: 13, vertical: 10),
                  decoration: BoxDecoration(
                    color: p.elevated,
                    border: Border(
                      top: BorderSide(color: p.borderStrong),
                      bottom: BorderSide(color: p.borderStrong),
                      left: BorderSide(color: p.borderStrong),
                      right: BorderSide(
                        color: item.optimisticError.isNotEmpty ? p.err : p.gold,
                        width: 3,
                      ),
                    ),
                  ),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        item.text,
                        maxLines: (isLong && !_userExpanded) ? 6 : null,
                        overflow: (isLong && !_userExpanded) ? TextOverflow.fade : null,
                        style: TextStyle(fontSize: 15, height: 1.56, color: p.fg),
                      ),
                      if (isLong) ...[
                        const SizedBox(height: 6),
                        InkWell(
                          onTap: () => setState(() => _userExpanded = !_userExpanded),
                          child: Text(
                            _userExpanded
                                ? copy.text('session.collapseUserMessage', '收起')
                                : copy.text('session.expandUserMessage', '展开'),
                            style: TextStyle(fontSize: 13, fontWeight: FontWeight.w500, color: p.gold),
                          ),
                        ),
                      ],
                    ],
                  ),
                ),
              ),
              if (item.optimisticError.isNotEmpty)
                Padding(
                  padding: const EdgeInsets.only(top: 4),
                  child: Text(item.optimisticError, style: TextStyle(fontSize: 13, color: p.err)),
                ),
              const SizedBox(height: 4),
              Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  if (rel.isNotEmpty)
                    Text(rel, style: LmcpTheme.monoStyle(fontSize: 13, color: p.muted)),
                  const SizedBox(width: 6),
                  InkWell(
                    onTap: () {
                      Clipboard.setData(ClipboardData(text: item.text));
                      ScaffoldMessenger.maybeOf(context)
                        ?..hideCurrentSnackBar()
                        ..showSnackBar(SnackBar(content: Text(copy.copied), duration: const Duration(milliseconds: 1200)));
                    },
                    child: Padding(
                      padding: const EdgeInsets.all(2),
                      child: Icon(LucideIcons.copy, size: 13.5, color: p.muted),
                    ),
                  ),
                ],
              ),
            ],
          ),
        ),
      );
    }

    final rel = formatCompactRelTime(item.time);
    return Container(
      padding: item.isStageReply ? const EdgeInsets.only(left: 12) : EdgeInsets.zero,
      decoration: item.isStageReply
          ? BoxDecoration(border: Border(left: BorderSide(color: p.borderStrong, width: 2)))
          : null,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          IndustrialMarkdownView(
            data: item.text,
            copyCodeLabel: copy.copyCode,
            copiedLabel: copy.copied,
          ),
          const SizedBox(height: 6),
          Row(
            children: [
              if (rel.isNotEmpty) ...[
                Text(rel, style: LmcpTheme.monoStyle(fontSize: 13, color: p.muted)),
                const SizedBox(width: 8),
              ],
              InkWell(
                onTap: () {
                  Clipboard.setData(ClipboardData(text: item.text));
                  ScaffoldMessenger.maybeOf(context)
                    ?..hideCurrentSnackBar()
                    ..showSnackBar(SnackBar(content: Text(copy.copied), duration: const Duration(milliseconds: 1400)));
                },
                child: Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 4),
                  child: Icon(LucideIcons.copy, size: 14, color: p.muted),
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }
}
