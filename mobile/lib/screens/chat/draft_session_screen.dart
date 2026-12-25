import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:file_picker/file_picker.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:material_ui/material_ui.dart';

import '../../models/session_models.dart';
import '../../services/media_pipeline.dart';
import '../../services/native_host.dart';
import '../../state/app_controller.dart';
import '../../theme/lmcp_theme.dart';
import '../../widgets/lmcp_widgets.dart';
import '../../widgets/session_action_sheet.dart';
import '../../widgets/status_dot.dart';
import 'session_detail_screen.dart';
import 'workspace_webview_sheet.dart';

/// Full-screen Draft New Conversation screen matching `24_chat_new_draft_session.png`
/// and `24b_chat_draft_engine_popover.png` 1:1.
class DraftSessionScreen extends StatefulWidget {
  const DraftSessionScreen({
    super.key,
    required this.controller,
    this.initialEngine = '',
    this.initialProjectPath = '',
    this.initialProjectName = '',
  });

  final AppController controller;
  final String initialEngine;
  final String initialProjectPath;
  final String initialProjectName;

  @override
  State<DraftSessionScreen> createState() => _DraftSessionScreenState();
}

class _DraftSessionScreenState extends State<DraftSessionScreen> {
  final TextEditingController _inputCtrl = TextEditingController();
  late String _engine;
  late String _projectPath;
  late String _projectName;
  String _selectedModel = '';
  String _permMode = 'balanced';
  bool _creating = false;
  String _error = '';
  String _pendingClientMsgId = '';
  final List<String> _pickedSkills = <String>[];

  ValueNotifier<List<PendingAttachment>> get _draftAttNotifier =>
      widget.controller.attachmentsNotifierFor(AppController.draftSessionKey);

  @override
  void initState() {
    super.initState();
    final available = widget.controller.contactsState.value.engines
        .where((e) => e.available)
        .toList(growable: false);
    _engine = widget.initialEngine.isNotEmpty
        ? widget.initialEngine
        : (available.isNotEmpty ? available.first.engine : 'antigravity');
    _projectPath = widget.initialProjectPath;
    _projectName = widget.initialProjectName;
    widget.controller.ensureModelsLoaded();
    _syncPerm();
  }

  Future<void> _syncPerm() async {
    final pm = await widget.controller.ensurePermModeLoaded(_engine);
    if (mounted && pm != null) setState(() => _permMode = pm.mode);
  }

  @override
  void dispose() {
    _inputCtrl.dispose();
    super.dispose();
  }

  void _pickProject() {
    final p = context.lmcp;
    final c = widget.controller.copy.value;
    final st = widget.controller.sessionsState.value;
    final items = <(String, String)>[
      ('', c.text('workbench.tempSessionsProject', '临时会话')),
      for (final g in st.projectGroups.where((g) => !g.isUngrouped && !g.isTempSessions && g.rawPath.isNotEmpty))
        (g.rawPath, g.name.isNotEmpty ? g.name : g.rawPath),
      for (final r in st.allowedRoots)
        if (!st.projectGroups.any((g) => g.rawPath == r))
          (r, r.split(RegExp(r'[\\/]')).last),
    ];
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
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 12, 10, 10),
                child: Row(
                  children: [
                    Text(
                      c.text('session.projectFilterLabel', '选择项目'),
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
              Flexible(
                child: ListView.separated(
                  shrinkWrap: true,
                  itemCount: items.length,
                  separatorBuilder: (_, _) => Divider(color: p.border, height: 1),
                  itemBuilder: (context, i) {
                    final (path, label) = items[i];
                    final selected = _projectPath == path;
                    return ListTile(
                      dense: true,
                      leading: Icon(LucideIcons.folder, size: 16, color: selected ? p.gold : p.muted),
                      title: Text(label, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 14, color: p.fg)),
                      subtitle: path.isNotEmpty
                          ? Text(path, maxLines: 1, overflow: TextOverflow.ellipsis, style: LmcpTheme.monoStyle(fontSize: 13, color: p.muted))
                          : null,
                      trailing: selected ? Icon(LucideIcons.check, size: 16, color: p.gold) : null,
                      onTap: () {
                        setState(() {
                          _projectPath = path;
                          _projectName = path.isEmpty ? '' : label;
                        });
                        Navigator.of(ctx).pop();
                      },
                    );
                  },
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  void _pickEngine() {
    final p = context.lmcp;
    final c = widget.controller.copy.value;
    final engines = widget.controller.contactsState.value.engines
        .where((e) => e.available || e.running || e.installed)
        .toList(growable: false);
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
              ? engines
              : engines.where((e) => e.engine.toLowerCase().contains(q) || EngineBadge.displayName(e.engine).toLowerCase().contains(q)).toList(growable: false);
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
                                hintText: c.text('workbench.selectEnginePlaceholder', '搜索可用工具...'),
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
                    child: ListView.separated(
                      shrinkWrap: true,
                      itemCount: filtered.length,
                      separatorBuilder: (_, _) => Divider(color: p.border, height: 1),
                      itemBuilder: (context, i) {
                        final eng = filtered[i];
                        final active = eng.engine == _engine;
                        return InkWell(
                          onTap: () {
                            setState(() {
                              _engine = eng.engine;
                              _selectedModel = '';
                            });
                            _syncPerm();
                            Navigator.of(ctx).pop();
                          },
                          child: Container(
                            color: active ? p.goldSoft : Colors.transparent,
                            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
                            child: Row(
                              children: [
                                EngineBrandIcon(engine: eng.engine, size: 18),
                                const SizedBox(width: 10),
                                Expanded(
                                  child: Text(
                                    EngineBadge.displayName(eng.engine),
                                    style: TextStyle(
                                      fontSize: 14.5,
                                      fontWeight: active ? FontWeight.w600 : FontWeight.w500,
                                      color: p.fg,
                                    ),
                                  ),
                                ),
                                if (active) Icon(LucideIcons.check, size: 16, color: p.gold),
                              ],
                            ),
                          ),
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
    ).whenComplete(queryCtrl.dispose);
  }

  void _pickModel() {
    final p = context.lmcp;
    final c = widget.controller.copy.value;
    final models = widget.controller.modelsByEngine.value[_engine.toLowerCase()] ?? const <ModelOption>[];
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
              ? models
              : models.where((m) => m.id.toLowerCase().contains(q) || m.label.toLowerCase().contains(q)).toList(growable: false);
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
                    child: ListView(
                      shrinkWrap: true,
                      children: [
                        ListTile(
                          title: Text(
                            c.text('session.modelDefault', '默认模型'),
                            style: TextStyle(fontSize: 14.5, fontWeight: FontWeight.w600, color: p.fg),
                          ),
                          trailing: _selectedModel.isEmpty ? Icon(LucideIcons.check, size: 16, color: p.gold) : null,
                          onTap: () {
                            setState(() => _selectedModel = '');
                            Navigator.of(ctx).pop();
                          },
                        ),
                        for (final m in filtered) ...[
                          Divider(color: p.border, height: 1),
                          ListTile(
                            title: Text(m.label, style: TextStyle(fontSize: 14.5, color: p.fg)),
                            subtitle: Text(m.id, style: LmcpTheme.monoStyle(fontSize: 13, color: p.muted)),
                            trailing: _selectedModel == m.id ? Icon(LucideIcons.check, size: 16, color: p.gold) : null,
                            onTap: () {
                              setState(() => _selectedModel = m.id);
                              Navigator.of(ctx).pop();
                            },
                          ),
                        ],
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

  void _pickPerm() {
    final p = context.lmcp;
    final c = widget.controller.copy.value;
    final key = '${_engine.toLowerCase()}::';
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
                  await widget.controller.updatePermMode(_engine, opt.id);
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

  Future<void> _pickDraftFiles(FileType type, {List<String>? allowedExtensions, bool multi = true}) async {
    final res = await FilePicker.platform.pickFiles(
      type: type,
      allowedExtensions: allowedExtensions,
      allowMultiple: multi,
      withData: false,
    );
    if (res == null || res.files.isEmpty) return;
    final paths = res.files.map((f) => f.path).whereType<String>().where((p) => p.isNotEmpty).toList();
    if (paths.isEmpty) return;
    await widget.controller.enqueueFilesForUpload(
      paths,
      sessionId: AppController.draftSessionKey,
      cwd: _projectPath,
    );
  }

  Future<void> _captureDraftPhoto() async {
    final res = await NativeHostBridge.capturePhoto();
    if (!mounted) return;
    if (res.ok && res.path.isNotEmpty) {
      await widget.controller.enqueueFilesForUpload(
        <String>[res.path],
        sessionId: AppController.draftSessionKey,
        cwd: _projectPath,
      );
      return;
    }
    if (res.code != 'CANCELLED') {
      ScaffoldMessenger.of(context)
        ..hideCurrentSnackBar()
        ..showSnackBar(SnackBar(content: Text(res.error.isNotEmpty ? res.error : 'Camera unavailable')));
    }
  }

  void _showDraftPlusSheet() {
    final p = context.lmcp;
    final c = widget.controller.copy.value;
    final isZh = c.localeCode.startsWith('zh');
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
                    c.text('workbench.plusMenuTitle', isZh ? '添加上下文与文件' : 'Add Context & Files'),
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
                  _DraftPlusTile(
                    icon: LucideIcons.upload,
                    label: c.text('workbench.plusUploadFile', isZh ? '上传文件 / 图片' : 'Upload File'),
                    onTap: () {
                      Navigator.of(ctx).pop();
                      _pickDraftFiles(FileType.any, multi: true);
                    },
                  ),
                  _DraftPlusTile(
                    icon: LucideIcons.camera,
                    label: c.text('workbench.plusTakePhoto', isZh ? '拍照' : 'Take Photo'),
                    onTap: () {
                      Navigator.of(ctx).pop();
                      _captureDraftPhoto();
                    },
                  ),
                  _DraftPlusTile(
                    icon: LucideIcons.atSign,
                    label: c.text('workbench.plusMentionFile', isZh ? '@ 引用文件' : '@ Cite File'),
                    enabled: _projectPath.isNotEmpty,
                    onTap: () {
                      Navigator.of(ctx).pop();
                      _showDraftMentionSheet();
                    },
                  ),
                  _DraftPlusTile(
                    icon: LucideIcons.sparkles,
                    label: c.text('workbench.plusSkills', isZh ? '/ 技能' : '/ Skills'),
                    onTap: () {
                      Navigator.of(ctx).pop();
                      _showDraftSkillsSheet();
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

  void _showDraftSkillsSheet() {
    widget.controller.ensureSkillsLoaded();
    final p = context.lmcp;
    final c = widget.controller.copy.value;
    final isZh = c.localeCode.startsWith('zh');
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
          child: ValueListenableBuilder<List<SkillItem>>(
            valueListenable: widget.controller.skillsList,
            builder: (context, skills, _) => ListView(
              shrinkWrap: true,
              padding: const EdgeInsets.all(12),
              children: [
                Text(isZh ? '可用技能' : 'Skills', style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: p.fg)),
                const SizedBox(height: 6),
                for (final sk in skills)
                  ListTile(
                    dense: true,
                    leading: Icon(LucideIcons.sparkles, size: 15, color: p.gold),
                    title: Text('/${sk.name}', style: TextStyle(fontSize: 14, color: p.fg)),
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
            ),
          ),
        ),
      ),
    );
  }

  void _showDraftMentionSheet() {
    final p = context.lmcp;
    final isZh = widget.controller.copy.value.localeCode.startsWith('zh');
    showModalBottomSheet<void>(
      context: context,
      backgroundColor: p.surface,
      isScrollControlled: true,
      shape: RoundedRectangleBorder(
        borderRadius: const BorderRadius.vertical(top: Radius.circular(LmcpTheme.radiusMd)),
        side: BorderSide(color: p.borderStrong),
      ),
      builder: (ctx) => FutureBuilder(
        future: widget.controller.api.fetchWorkspaceFiles(cwd: _projectPath),
        builder: (context, snap) {
          final files = snap.data?.data ?? const <WorkspaceFileEntry>[];
          return SafeArea(
            child: ConstrainedBox(
              constraints: BoxConstraints(maxHeight: MediaQuery.sizeOf(ctx).height * 0.65),
              child: ListView(
                shrinkWrap: true,
                padding: const EdgeInsets.all(12),
                children: [
                  Text(isZh ? '@ 引用工作区文件' : '@ Cite Workspace File', style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: p.fg)),
                  const SizedBox(height: 6),
                  if (!snap.hasData)
                    const Center(child: Padding(padding: EdgeInsets.all(16), child: CircularProgressIndicator()))
                  else
                    for (final f in files)
                      ListTile(
                        dense: true,
                        leading: Icon(f.isDir ? LucideIcons.folder : LucideIcons.fileCode, size: 15, color: p.muted),
                        title: Text(f.relPath, maxLines: 1, overflow: TextOverflow.ellipsis, style: LmcpTheme.monoStyle(fontSize: 13, color: p.fg)),
                        onTap: () {
                          final cur = _inputCtrl.text;
                          final insert = cur.isEmpty || cur.endsWith(' ') ? '@${f.relPath} ' : ' @${f.relPath} ';
                          _inputCtrl.text = '$cur$insert';
                          Navigator.of(ctx).pop();
                        },
                      ),
                ],
              ),
            ),
          );
        },
      ),
    );
  }

  Future<void> _send() async {
    final prompt = _inputCtrl.text.trim();
    final readyAtts = _draftAttNotifier.value
        .where((a) => a.stage == AttachmentStage.ready && a.serverAttachment != null)
        .map((a) => a.serverAttachment!)
        .toList(growable: false);
    if ((prompt.isEmpty && readyAtts.isEmpty) || _creating) return;
    if (_pendingClientMsgId.isEmpty) {
      _pendingClientMsgId = 'fl_create_${DateTime.now().microsecondsSinceEpoch}';
    }
    setState(() {
      _creating = true;
      _error = '';
    });
    final res = await widget.controller.api.createSession(
      engine: _engine,
      prompt: prompt,
      cwd: _projectPath,
      model: _selectedModel,
      clientMsgId: _pendingClientMsgId,
      tempSession: _projectPath.isEmpty,
      skills: _pickedSkills.isNotEmpty ? List<String>.from(_pickedSkills) : null,
      attachments: readyAtts.isNotEmpty ? readyAtts : null,
    );
    if (!mounted) return;
    if (res.ok) {
      _pendingClientMsgId = '';
      widget.controller.clearReadyAttachmentsForSession(AppController.draftSessionKey);
      _pickedSkills.clear();
      final sid = res.data ?? '';
      await widget.controller.refreshBootstrap(force: true);
      if (!mounted) return;
      final matched = widget.controller.sessionsState.value.sessions.where((s) => s.id == sid).firstOrNull;
      final summary = matched ??
          SessionSummary(
            id: sid,
            engine: _engine,
            sessionId: sid.contains(':') ? sid.split(':').last : sid,
            title: prompt,
            status: 'running',
            preview: '',
            cwd: _projectPath,
            projectKey: _projectPath.isEmpty ? '__ungrouped__' : _projectPath,
            projectName: _projectName,
            updatedAt: DateTime.now().toIso8601String(),
            canReply: true,
            canStop: true,
            queuedCount: 0,
            pinned: false,
            archived: false,
            runningSubagentCount: 0,
          );
      widget.controller.openSession(summary);
      Navigator.of(context).pushReplacement(
        CupertinoPageRoute<void>(
          builder: (_) => SessionDetailScreen(
            controller: widget.controller,
            initialSummary: summary,
          ),
        ),
      );
    } else {
      setState(() {
        _creating = false;
        _error = res.error.isNotEmpty ? res.error : 'Failed to create session';
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    final c = widget.controller.copy.value;
    final projLabel = _projectName.isNotEmpty
        ? _projectName
        : (_projectPath.isNotEmpty
            ? _projectPath.split(RegExp(r'[\\/]')).last
            : c.text('workbench.tempSessionsProject', '临时会话'));
    final isFullAuto = const <String>{'turbo', 'bypassPermissions', 'never', 'yolo', 'danger-full-access', 'auto_approve', 'auto'}
        .contains(_permMode);

    return Scaffold(
      backgroundColor: p.bg,
      appBar: PreferredSize(
        preferredSize: const Size.fromHeight(54),
        child: Container(
          decoration: BoxDecoration(
            color: p.rail,
            border: Border(bottom: BorderSide(color: p.border, width: 1)),
          ),
          child: SafeArea(
            bottom: false,
            child: SizedBox(
              height: 54,
              child: Row(
                children: [
                  IconButton(
                    icon: Icon(LucideIcons.chevronLeft, size: 22, color: p.fg),
                    onPressed: () => Navigator.of(context).maybePop(),
                  ),
                  Expanded(
                    child: Column(
                      mainAxisAlignment: MainAxisAlignment.center,
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          c.text('workbench.draftSessionTitle', '新建会话'),
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: p.fg, height: 1.2),
                        ),
                        const SizedBox(height: 2),
                        InkWell(
                          onTap: _pickProject,
                          borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
                          child: Container(
                            padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                            decoration: BoxDecoration(
                              color: p.surface,
                              border: Border.all(color: p.borderStrong),
                              borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
                            ),
                            child: Row(
                              mainAxisSize: MainAxisSize.min,
                              children: [
                                Icon(LucideIcons.folder, size: 12, color: p.muted),
                                const SizedBox(width: 4),
                                ConstrainedBox(
                                  constraints: const BoxConstraints(maxWidth: 160),
                                  child: Text(
                                    projLabel,
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                    style: TextStyle(fontSize: 13, color: p.fg, height: 1.05),
                                  ),
                                ),
                                const SizedBox(width: 3),
                                Icon(LucideIcons.chevronDown, size: 12, color: p.muted),
                              ],
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                  IconButton(
                    icon: Icon(LucideIcons.panelRight, size: 18, color: p.muted),
                    onPressed: () {
                      final origin = widget.controller.api.baseUrl;
                      if (origin.isEmpty) return;
                      Navigator.of(context).push(
                        CupertinoPageRoute<void>(
                          builder: (_) => WorkspaceWebViewSheet(
                            title: c.workspaceBtn,
                            url: '$origin/remote/chat',
                            trustedOrigin: origin,
                            bearerToken: widget.controller.api.token,
                          ),
                        ),
                      );
                    },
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
            child: Center(
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 32),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    const BrandLogo(size: 40, radius: LmcpTheme.radiusMd),
                    const SizedBox(height: 14),
                    Text(
                      c.text('workbench.draftSessionTitle', '新建会话'),
                      style: TextStyle(fontSize: 17, fontWeight: FontWeight.w700, color: p.fg),
                    ),
                    const SizedBox(height: 8),
                    Text(
                      c.text('workbench.draftSessionHint', '下方选引擎与模型，支持直接传图或拖入文件，发送后创建会话'),
                      textAlign: TextAlign.center,
                      style: TextStyle(fontSize: 13.5, color: p.muted, height: 1.5),
                    ),
                    if (_error.isNotEmpty) ...[
                      const SizedBox(height: 12),
                      Text(_error, textAlign: TextAlign.center, style: TextStyle(fontSize: 13, color: p.err)),
                    ],
                  ],
                ),
              ),
            ),
          ),
          // 2-row gold-bordered composer card matching `24_chat_new_draft_session.png`
          Container(
            color: p.rail,
            child: SafeArea(
              top: false,
              minimum: const EdgeInsets.fromLTRB(10, 8, 10, 10),
              child: Container(
                padding: const EdgeInsets.fromLTRB(10, 8, 8, 8),
                decoration: BoxDecoration(
                  color: p.surface,
                  border: Border.all(color: p.gold.withValues(alpha: 0.72), width: 1),
                  borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
                ),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    ValueListenableBuilder<List<PendingAttachment>>(
                      valueListenable: _draftAttNotifier,
                      builder: (context, items, _) {
                        if (items.isEmpty && _pickedSkills.isEmpty) return const SizedBox.shrink();
                        final isZh = c.localeCode.startsWith('zh');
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
                                            ? (isZh ? '压缩中' : 'Compressing')
                                            : a.stage == AttachmentStage.uploading
                                                ? '${(a.progress * 100).round()}%'
                                                : a.stage == AttachmentStage.error
                                                    ? (isZh ? '失败' : 'Failed')
                                                    : a.ratioLabel,
                                        style: LmcpTheme.monoStyle(fontSize: 13, color: a.stage == AttachmentStage.error ? p.err : p.muted),
                                      ),
                                      const SizedBox(width: 4),
                                      InkWell(
                                        onTap: () => widget.controller.removeAttachment(a.id, sessionId: AppController.draftSessionKey),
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
                    TextField(
                      controller: _inputCtrl,
                      enabled: !_creating,
                      minLines: 2,
                      maxLines: 5,
                      style: TextStyle(fontSize: 15, color: p.fg),
                      decoration: InputDecoration(
                        border: InputBorder.none,
                        enabledBorder: InputBorder.none,
                        focusedBorder: InputBorder.none,
                        filled: false,
                        contentPadding: const EdgeInsets.symmetric(horizontal: 2, vertical: 2),
                        hintText: c.sendPlaceholder,
                      ),
                    ),
                    const SizedBox(height: 6),
                    Container(height: 1, color: p.border),
                    const SizedBox(height: 6),
                    Row(
                      children: [
                        _SquareToolBtn(
                          icon: LucideIcons.plus,
                          onTap: _showDraftPlusSheet,
                        ),
                        const SizedBox(width: 6),
                        InkWell(
                          onTap: _pickPerm,
                          borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
                          child: Container(
                            width: 32,
                            height: 32,
                            alignment: Alignment.center,
                            decoration: BoxDecoration(
                              color: (isFullAuto ? p.err : p.gold).withValues(alpha: 0.14),
                              border: Border.all(color: isFullAuto ? p.err : p.gold, width: 1),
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
                        InkWell(
                          onTap: _pickEngine,
                          borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
                          child: Container(
                            width: 32,
                            height: 32,
                            alignment: Alignment.center,
                            decoration: BoxDecoration(
                              color: p.bg,
                              border: Border.all(color: p.borderStrong, width: 1),
                              borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
                            ),
                            child: EngineBrandIcon(engine: _engine, size: 17),
                          ),
                        ),
                        const SizedBox(width: 6),
                        Expanded(
                          child: InkWell(
                            onTap: _pickModel,
                            borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
                            child: Container(
                              height: 32,
                              padding: const EdgeInsets.symmetric(horizontal: 8),
                              decoration: BoxDecoration(
                                color: p.bg,
                                border: Border.all(color: p.borderStrong, width: 1),
                                borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
                              ),
                              child: Row(
                                children: [
                                  Expanded(
                                    child: Text(
                                      _selectedModel.isNotEmpty
                                          ? shortModelLabel(_selectedModel)
                                          : c.text('session.modelDefault', '默认模型'),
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
                        SizedBox(
                          width: 32,
                          height: 32,
                          child: ElevatedButton(
                            style: ElevatedButton.styleFrom(
                              padding: EdgeInsets.zero,
                              minimumSize: const Size(32, 32),
                            ),
                            onPressed: _creating ? null : _send,
                            child: _creating
                                ? SizedBox(
                                    width: 14,
                                    height: 14,
                                    child: CircularProgressIndicator(strokeWidth: 2, color: p.goldFg),
                                  )
                                : Icon(LucideIcons.arrowUp, size: 16, color: p.goldFg),
                          ),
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
  }
}

class _SquareToolBtn extends StatelessWidget {
  const _SquareToolBtn({required this.icon, required this.onTap});

  final IconData icon;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
      child: Container(
        width: 38,
        height: 38,
        alignment: Alignment.center,
        decoration: BoxDecoration(
          color: p.bg,
          border: Border.all(color: p.borderStrong, width: 1),
          borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
        ),
        child: Icon(icon, size: 17, color: p.fg),
      ),
    );
  }
}

class _DraftPlusTile extends StatelessWidget {
  const _DraftPlusTile({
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
