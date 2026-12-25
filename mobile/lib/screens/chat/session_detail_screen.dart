import 'dart:async';

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:file_picker/file_picker.dart';
import 'package:flutter/services.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:material_ui/material_ui.dart';

import '../../l10n/app_copy.dart';
import '../../models/bot_share_envelope.dart';
import '../../models/device_profile.dart';
import '../../models/session_models.dart';
import '../../services/media_pipeline.dart';
import '../../services/native_host.dart';
import '../../state/app_controller.dart';
import '../../theme/lmcp_theme.dart';
import '../../widgets/industrial_markdown.dart';
import '../../widgets/lmcp_widgets.dart';
import '../../widgets/process_group_card.dart';
import '../../widgets/session_action_sheet.dart';
import '../../widgets/status_dot.dart';
import 'draft_session_screen.dart';
import 'native_file_preview_sheet.dart';
import 'native_video_player_sheet.dart';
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
  final ValueNotifier<bool> _hasInputText = ValueNotifier<bool>(false);
  String _lastSelectedText = '';
  bool _loadingOlder = false;
  bool _stickyBottom = true;
  bool _didInitialScroll = false;
  bool _bgTasksExpanded = false;
  bool _queueExpanded = false;
  bool _hasUnreadBelow = false;
  bool _permBusy = false;
  int _lastNewestSeq = 0;
  String _permMode = 'balanced';
  List<String> _pickedSkills = <String>[];
  final Map<String, ({bool loading, String text, String error})> _bgLogState =
      <String, ({bool loading, String text, String error})>{};
  final Set<String> _bgLogOpen = <String>{};
  final TextEditingController _permDenyCtrl = TextEditingController();

  String get _sid => widget.initialSummary.id;

  ValueNotifier<List<PendingAttachment>> get _sessionAttNotifier =>
      widget.controller.attachmentsNotifierFor(_sid);

  @override
  void initState() {
    super.initState();
    final draft = widget.controller.draftForSession(_sid);
    if (draft.isNotEmpty) _inputCtrl.text = draft;
    _hasInputText.value = _inputCtrl.text.trim().isNotEmpty;
    _pickedSkills = widget.controller.selectedSkillsForSession(_sid);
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
    widget.controller.setDraftForSession(_sid, _inputCtrl.text);
    final hasText = _inputCtrl.text.trim().isNotEmpty;
    // Only notify the tiny Send/Stop slot when emptiness flips — ZERO timeline rebuilds while typing!
    if (_hasInputText.value != hasText) {
      _hasInputText.value = hasText;
    }
  }

  void _onModelsChanged() {
    if (mounted) setState(() {});
  }

  void _onDetailUpdated() {
    final d = widget.controller.activeDetail.value;
    if (d == null || d.id != _sid) return;
    final hasNewer = d.newestSeq > _lastNewestSeq;
    if (d.newestSeq > _lastNewestSeq) _lastNewestSeq = d.newestSeq;
    if (d.timeline.isNotEmpty && !_didInitialScroll) {
      _didInitialScroll = true;
      WidgetsBinding.instance.addPostFrameCallback((_) => _jumpToBottom(animated: false));
    } else if (_stickyBottom && d.timeline.isNotEmpty) {
      WidgetsBinding.instance.addPostFrameCallback((_) => _jumpToBottom(animated: false));
    } else if (!_stickyBottom && hasNewer && mounted) {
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
    _hasInputText.dispose();
    _permDenyCtrl.dispose();
    _inputCtrl.dispose();
    _scrollCtrl.dispose();
    super.dispose();
  }

  Future<void> _send() async {
    final sentText = _inputCtrl.text.trim();
    final hasReady = _sessionAttNotifier.value
        .any((a) => a.stage == AttachmentStage.ready);
    if (sentText.isEmpty && !hasReady) return;
    final sentSkills = List<String>.from(_pickedSkills);
    widget.controller.setSelectedSkillsForSession(_sid, sentSkills);
    if (mounted) setState(() => _stickyBottom = true);
    final err = await widget.controller.sendPrompt(sentText, skillsOverride: sentSkills);
    WidgetsBinding.instance.addPostFrameCallback((_) => _jumpToBottom(animated: true));
    if (!mounted) return;
    if (err == null) {
      // Clear only the exact text/skills that were sent; keep anything added mid-flight.
      if (_inputCtrl.text.trim() == sentText) {
        _inputCtrl.clear();
      }
      if (sentSkills.isNotEmpty) {
        final sentSkillSet = sentSkills.toSet();
        setState(() => _pickedSkills.removeWhere((s) => sentSkillSet.contains(s)));
      }
      return;
    }
    ScaffoldMessenger.of(context)
      ..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(content: Text(err)));
  }

  Future<void> _capturePhoto() async {
    final res = await NativeHostBridge.capturePhoto();
    if (!mounted) return;
    if (res.ok && res.path.isNotEmpty) {
      await widget.controller.enqueueFilesForUpload(
        <String>[res.path],
        sessionId: _sid,
      );
      return;
    }
    if (res.code != 'CANCELLED') {
      final isZh = widget.controller.copy.value.localeCode.startsWith('zh');
      ScaffoldMessenger.of(context)
        ..hideCurrentSnackBar()
        ..showSnackBar(
          SnackBar(
            content: Text(
              res.error.isNotEmpty
                  ? res.error
                  : (isZh ? '当前设备无法打开相机' : 'Camera unavailable on this device'),
            ),
          ),
        );
    }
  }

  Future<void> _openMarkdownLink(String rawUrl) async {
    final origin = widget.controller.api.baseUrl;
    final detail = widget.controller.activeDetail.value;
    final fileCit = parseFileCitationUrl(rawUrl, trustedOrigin: origin);
    if (fileCit != null && origin.isNotEmpty) {
      Navigator.of(context).push(
        CupertinoPageRoute<void>(
          builder: (_) => NativeFilePreviewSheet(
            api: widget.controller.api,
            copy: widget.controller.copy.value,
            filePath: fileCit.path,
            cwd: detail?.cwd ?? widget.initialSummary.cwd,
            startLine: fileCit.startLine,
            endLine: fileCit.endLine,
            perfLog: AppController.perfLogEnabled,
            onOpenImage: _openImageViewer,
            onOpenLink: _openMarkdownLink,
          ),
        ),
      );
      return;
    }
    final resolved = EndpointPolicy.resolveSafeHttpUrl(rawUrl, origin);
    if (resolved == null) return;
    final parsed = Uri.parse(resolved);
    final sameOrigin = origin.isNotEmpty && EndpointPolicy.isSameOrigin(resolved, origin);
    final isVideoPath = RegExp(r'\.(mp4|mov|webm|mkv|m4v)$', caseSensitive: false).hasMatch(parsed.path);
    if (sameOrigin && isVideoPath) {
      Navigator.of(context).push(
        CupertinoPageRoute<void>(
          builder: (_) => NativeVideoPlayerSheet(
            url: resolved,
            downloadUrl: resolved,
            title: parsed.pathSegments.isNotEmpty ? parsed.pathSegments.last : 'video.mp4',
            api: widget.controller.api,
            copy: widget.controller.copy.value,
          ),
        ),
      );
      return;
    }
    final isInAppPath = parsed.path == '/remote/chat' ||
        parsed.path.startsWith('/remote/chat/') ||
        parsed.path == '/api/ui/attachments/file' ||
        parsed.path == '/api/ui/workspace/file-raw';
    if (sameOrigin && isInAppPath) {
      Navigator.of(context).push(
        CupertinoPageRoute<void>(
          builder: (_) => WorkspaceWebViewSheet(
            title: widget.controller.copy.value.workspaceBtn,
            url: resolved,
            trustedOrigin: origin,
            bearerToken: widget.controller.api.token,
            targetDeviceId: widget.controller.activeRemotePeerId.value,
          ),
        ),
      );
      return;
    }
    final ok = await NativeHostBridge.openExternalUrl(resolved);
    if (!ok && mounted) {
      ScaffoldMessenger.of(context)
        ..hideCurrentSnackBar()
        ..showSnackBar(SnackBar(content: Text(resolved)));
    }
  }

  Future<void> _openImageViewer(String url, String title) async {
    final safeHeaders = widget.controller.api.mediaHeadersForUrl(url);
    final sameOrigin = widget.controller.api.isSameOriginUrl(url);
    final isZh = widget.controller.copy.value.localeCode.startsWith('zh');
    final dpr = MediaQuery.devicePixelRatioOf(context);
    final maxDecodeW = (MediaQuery.sizeOf(context).width * dpr * 1.5).round().clamp(720, 2160);
    await showDialog<void>(
      context: context,
      builder: (ctx) => Dialog.fullscreen(
        backgroundColor: Colors.black,
        child: Stack(
          children: [
            Center(
              child: InteractiveViewer(
                minScale: 0.8,
                maxScale: 4.0,
                child: Image.network(
                  url,
                  headers: safeHeaders.isNotEmpty ? safeHeaders : null,
                  cacheWidth: maxDecodeW,
                  gaplessPlayback: true,
                  fit: BoxFit.contain,
                  errorBuilder: (_, _, _) => Text(title, style: const TextStyle(color: Colors.white70)),
                ),
              ),
            ),
            SafeArea(
              child: Row(
                children: [
                  IconButton(
                    icon: const Icon(LucideIcons.x, color: Colors.white),
                    onPressed: () => Navigator.of(ctx).pop(),
                  ),
                  Expanded(
                    child: Text(
                      title,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(color: Colors.white, fontSize: 14),
                    ),
                  ),
                  IconButton(
                    tooltip: isZh ? '下载' : 'Download',
                    icon: const Icon(LucideIcons.download, color: Colors.white),
                    onPressed: () async {
                      final r = await NativeHostBridge.downloadToDownloads(
                        url: url,
                        fileName: title.isNotEmpty ? title : 'image.jpg',
                        token: sameOrigin ? widget.controller.api.token : '',
                        deviceId: sameOrigin ? widget.controller.activeRemotePeerId.value : '',
                        trustedOrigin: widget.controller.api.baseUrl,
                      );
                      if (!mounted) return;
                      ScaffoldMessenger.of(context)
                        ..hideCurrentSnackBar()
                        ..showSnackBar(
                          SnackBar(
                            content: Text(
                              r.ok
                                  ? (isZh ? '已开始下载：${r.fileName}' : 'Downloading: ${r.fileName}')
                                  : (r.error.isNotEmpty ? r.error : (isZh ? '下载失败' : 'Download failed')),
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
    );
  }

  Future<void> _toggleBgTaskLog(String sessionId, String taskId, {bool forceRefresh = false}) async {
    if (!forceRefresh && _bgLogOpen.contains(taskId)) {
      setState(() => _bgLogOpen.remove(taskId));
      return;
    }
    setState(() {
      _bgLogOpen.add(taskId);
      _bgLogState[taskId] = (loading: true, text: _bgLogState[taskId]?.text ?? '', error: '');
    });
    final res = await widget.controller.api.fetchBgTaskLog(sessionId, taskId, lines: 80);
    if (!mounted) return;
    setState(() {
      if (res.ok && res.data != null) {
        final txt = (res.data!['text'] ?? res.data!['log'] ?? res.data!['tail'] ?? '').toString();
        _bgLogState[taskId] = (loading: false, text: txt, error: '');
      } else {
        _bgLogState[taskId] = (loading: false, text: '', error: res.error.isNotEmpty ? res.error : 'Failed to load log');
      }
    });
  }

  Future<void> _confirmClearQueue(SessionDetail detail, bool isZh) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(isZh ? '清空排队消息？' : 'Clear queued messages?'),
        content: Text(
          isZh
              ? '将移除当前 ${detail.queuedCount} 条等待发送的排队消息。'
              : 'This removes ${detail.queuedCount} queued message(s).',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(false),
            child: Text(isZh ? '取消' : 'Cancel'),
          ),
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(true),
            child: Text(isZh ? '清空' : 'Clear', style: TextStyle(color: context.lmcp.err)),
          ),
        ],
      ),
    );
    if (ok != true || !mounted) return;
    final err = await widget.controller.clearSessionQueue(detail.id);
    if (!mounted || err == null) return;
    ScaffoldMessenger.of(context)
      ..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(content: Text(err)));
  }

  String _activeGeneratingLabel(SessionDetail detail, AppCopy copy) {
    final isZh = copy.localeCode.startsWith('zh');
    for (final it in detail.timeline.reversed) {
      if (it.kind == 'process_group' || it.kind == 'tool_group') {
        for (final st in it.steps.reversed) {
          if (st.status == 'running') {
            final tName = st.toolName.isNotEmpty ? st.toolName : st.variant;
            final summary = st.target.isNotEmpty ? ' · ${st.target}' : '';
            if (tName.isNotEmpty) {
              return isZh ? '调用工具中… $tName$summary' : 'Running tool… $tName$summary';
            }
          }
        }
        break;
      }
    }
    return copy.text('session.runningGenerating', isZh ? '生成中...' : 'Generating...');
  }

  Widget _buildPermissionCard(SessionDetail detail, LmcpPalette p, AppCopy copy) {
    final perm = detail.pendingPermission;
    if (perm == null) return const SizedBox.shrink();
    final isZh = copy.localeCode.startsWith('zh');
    final opts = perm['options'] is List
        ? (perm['options'] as List).whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList(growable: false)
        : const <Map<String, dynamic>>[];
    final isAg = (perm['engine'] ?? detail.engine).toString() == 'antigravity';
    final locText = (perm['command'] ?? '').toString().isNotEmpty
        ? (perm['command'] ?? '').toString()
        : (perm['locations'] is List ? (perm['locations'] as List).join(', ') : '');
    final allowDeny = perm['allowDenyInstruction'] == true;

    return Container(
      margin: const EdgeInsets.fromLTRB(10, 0, 10, 6),
      padding: const EdgeInsets.all(10),
      decoration: BoxDecoration(
        color: p.surface,
        border: Border.all(color: p.gold),
        borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        mainAxisSize: MainAxisSize.min,
        children: [
          Row(
            children: [
              Icon(LucideIcons.shieldAlert, size: 15, color: p.gold),
              const SizedBox(width: 6),
              Text(
                copy.text('session.permissionTitle', isZh ? '权限审批请求' : 'Permission Request'),
                style: TextStyle(fontSize: 13.5, fontWeight: FontWeight.w600, color: p.gold),
              ),
              if ((perm['kind'] ?? '').toString().isNotEmpty) ...[
                const SizedBox(width: 6),
                Text(
                  perm['kind'].toString(),
                  style: LmcpTheme.monoStyle(fontSize: 13, color: p.muted),
                ),
              ],
            ],
          ),
          if ((perm['title'] ?? '').toString().isNotEmpty) ...[
            const SizedBox(height: 5),
            Text(perm['title'].toString(), style: TextStyle(fontSize: 13.5, color: p.fg)),
          ],
          if (locText.isNotEmpty) ...[
            const SizedBox(height: 5),
            Container(
              padding: const EdgeInsets.all(7),
              decoration: BoxDecoration(color: p.codeBg, borderRadius: BorderRadius.circular(LmcpTheme.radiusSm)),
              child: Text(locText, maxLines: 4, overflow: TextOverflow.ellipsis, style: LmcpTheme.monoStyle(fontSize: 13, color: p.fg)),
            ),
          ],
          if (allowDeny) ...[
            const SizedBox(height: 6),
            SizedBox(
              height: 36,
              child: TextField(
                controller: _permDenyCtrl,
                enabled: !_permBusy,
                style: TextStyle(fontSize: 13, color: p.fg),
                decoration: InputDecoration(
                  hintText: isZh ? '可选：告诉智能体改做什么' : 'Optional: tell agent what to do instead',
                  contentPadding: const EdgeInsets.symmetric(horizontal: 10),
                ),
              ),
            ),
          ],
          const SizedBox(height: 8),
          Wrap(
            spacing: 8,
            runSpacing: 6,
            children: [
              for (final opt in opts)
                Builder(
                  builder: (context) {
                    final kind = (opt['kind'] ?? '').toString();
                    final optId = (opt['optionId'] ?? '').toString();
                    final isAllow = kind.startsWith('allow');
                    final isReject = kind.startsWith('reject');
                    final label = (opt['name'] ?? optId).toString();
                    final bool? allowFlag = opt['allow'] is bool ? opt['allow'] as bool : null;
                    final scope = (opt['scope'] ?? '').toString();
                    Future<void> onPress() async {
                      final messenger = ScaffoldMessenger.maybeOf(context);
                      setState(() => _permBusy = true);
                      final err = await widget.controller.respondToSessionPermission(
                        detail: detail,
                        perm: perm,
                        optionId: optId,
                        allow: allowFlag ?? (isAllow ? true : (isReject ? false : null)),
                        scope: scope,
                        userDenyInstruction: _permDenyCtrl.text.trim(),
                      );
                      if (!mounted) return;
                      setState(() => _permBusy = false);
                      if (err == null) {
                        _permDenyCtrl.clear();
                      } else {
                        messenger
                          ?..hideCurrentSnackBar()
                          ..showSnackBar(SnackBar(content: Text(err)));
                      }
                    }

                    if (isReject) {
                      return OutlinedButton(
                        style: OutlinedButton.styleFrom(
                          foregroundColor: p.err,
                          side: BorderSide(color: p.err),
                          minimumSize: const Size(0, 36),
                        ),
                        onPressed: _permBusy ? null : onPress,
                        child: Text(label, style: const TextStyle(fontSize: 13)),
                      );
                    }
                    if (optId == 'allow_once' || (!isAg && isAllow)) {
                      return ElevatedButton(
                        style: ElevatedButton.styleFrom(minimumSize: const Size(0, 36)),
                        onPressed: _permBusy ? null : onPress,
                        child: Text(label, style: const TextStyle(fontSize: 13)),
                      );
                    }
                    return OutlinedButton(
                      style: OutlinedButton.styleFrom(minimumSize: const Size(0, 36)),
                      onPressed: _permBusy ? null : onPress,
                      child: Text(label, style: const TextStyle(fontSize: 13)),
                    );
                  },
                ),
              if (!isAg && perm['remoteReplySupported'] != false)
                OutlinedButton(
                  style: OutlinedButton.styleFrom(minimumSize: const Size(0, 36)),
                  onPressed: _permBusy
                      ? null
                      : () async {
                          setState(() => _permBusy = true);
                          final err = await widget.controller.respondToSessionPermission(
                            detail: detail,
                            perm: perm,
                            cancelled: true,
                          );
                          if (!mounted) return;
                          setState(() => _permBusy = false);
                          if (err != null) {
                            ScaffoldMessenger.of(context)
                              ..hideCurrentSnackBar()
                              ..showSnackBar(SnackBar(content: Text(err)));
                          }
                        },
                  child: Text(isZh ? '取消' : 'Cancel', style: const TextStyle(fontSize: 13)),
                ),
            ],
          ),
        ],
      ),
    );
  }

  Widget _buildInSessionAskCards(SessionDetail detail, LmcpPalette p, AppCopy copy) {
    final isZh = copy.localeCode.startsWith('zh');
    final matchingDurable = widget.controller.sessionsState.value.pendingQuestions
        .where((q) => q.status == 'pending' && q.sessionKey == detail.id)
        .toList(growable: false);
    final livePq = detail.pendingQuestion;
    if (matchingDurable.isEmpty && livePq == null) return const SizedBox.shrink();

    return Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        if (livePq != null)
          _LiveAskCard(
            detail: detail,
            pq: livePq,
            controller: widget.controller,
            isZh: isZh,
          ),
        for (final q in matchingDurable)
          _DurableAskCard(
            question: q,
            controller: widget.controller,
            isZh: isZh,
          ),
      ],
    );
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
    await widget.controller.enqueueFilesForUpload(paths, sessionId: _sid);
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
                      _capturePhoto();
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
    final selectedModel = widget.controller.selectedModelForSession(detail.id);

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
                                  widget.controller.setSelectedModelForSession(detail.id, '');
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
                                    widget.controller.setSelectedModelForSession(detail.id, m.id);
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
          targetDeviceId: widget.controller.activeRemotePeerId.value,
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
            final isFullAuto = const <String>{'turbo', 'bypassPermissions', 'never', 'yolo', 'danger-full-access', 'auto_approve', 'auto'}
                .contains(_permMode);
            final scopedModel = widget.controller.selectedModelForSession(detail.id);
            final activeModel = scopedModel.isNotEmpty
                ? scopedModel
                : (detail.model.isNotEmpty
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
                              onSelectionChanged: (sel) {
                                _lastSelectedText = sel?.plainText.trim() ?? '';
                              },
                              contextMenuBuilder: (ctx, selectableRegionState) {
                                final isZh = copy.localeCode.startsWith('zh');
                                final items = List<ContextMenuButtonItem>.from(
                                  selectableRegionState.contextMenuButtonItems,
                                );
                                if (_lastSelectedText.isNotEmpty && detail.canReply) {
                                  items.add(
                                    ContextMenuButtonItem(
                                      label: isZh ? '引用追问' : 'Quote',
                                      onPressed: () {
                                        final quoted = _lastSelectedText
                                            .split('\n')
                                            .map((l) => '> $l')
                                            .join('\n');
                                        final cur = _inputCtrl.text.trim();
                                        _inputCtrl.text = cur.isEmpty ? '$quoted\n\n' : '$cur\n\n$quoted\n\n';
                                        selectableRegionState.hideToolbar();
                                      },
                                    ),
                                  );
                                }
                                return AdaptiveTextSelectionToolbar.buttonItems(
                                  anchors: selectableRegionState.contextMenuAnchors,
                                  buttonItems: items,
                                );
                              },
                              child: CustomScrollView(
                                controller: _scrollCtrl,
                                reverse: false,
                                scrollCacheExtent: const ScrollCacheExtent.pixels(900),
                                physics: const BouncingScrollPhysics(parent: AlwaysScrollableScrollPhysics()),
                                slivers: [
                                  SliverPadding(
                                    padding: const EdgeInsets.fromLTRB(14, 14, 14, 24),
                                    sliver: SliverList.builder(
                                      addAutomaticKeepAlives: false,
                                      addRepaintBoundaries: false,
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
                                                Expanded(
                                                  child: Text(
                                                    _activeGeneratingLabel(detail, copy),
                                                    maxLines: 1,
                                                    overflow: TextOverflow.ellipsis,
                                                    style: TextStyle(fontSize: 13.5, color: p.muted),
                                                  ),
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
                                              key: ValueKey<String>(item.stableKey),
                                              item: item,
                                              copy: copy,
                                              sessionId: detail.id,
                                              cwd: detail.cwd,
                                              controller: widget.controller,
                                              onOpenLink: _openMarkdownLink,
                                              onOpenImage: _openImageViewer,
                                              onRestoreFailed: (failed) {
                                                _inputCtrl.text = failed.text;
                                                setState(() {
                                                  for (final sk in failed.retrySkills) {
                                                    if (!_pickedSkills.contains(sk)) _pickedSkills.add(sk);
                                                  }
                                                });
                                                widget.controller.dismissFailedMessage(detail.id, failed.clientMsgId);
                                              },
                                              onRetryFailed: (failed) async {
                                                final messenger = ScaffoldMessenger.maybeOf(context);
                                                final err = await widget.controller.sendPrompt(
                                                  failed.text,
                                                  reuseClientMsgId: failed.clientMsgId,
                                                  skillsOverride: failed.retrySkills,
                                                  attachmentsOverride: failed.attachments,
                                                );
                                                if (!mounted || err != null) {
                                                  if (err != null) {
                                                    messenger
                                                      ?..hideCurrentSnackBar()
                                                      ..showSnackBar(SnackBar(content: Text(err)));
                                                  }
                                                  return;
                                                }
                                                // Clear composer if it still holds the retried message text.
                                                if (_inputCtrl.text.trim() == failed.text.trim()) {
                                                  _inputCtrl.clear();
                                                  widget.controller.clearDraftForSession(detail.id);
                                                }
                                              },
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
                  // Pending permission & ask_user inline interactive banners
                  _buildPermissionCard(detail, p, copy),
                  _buildInSessionAskCards(detail, p, copy),
                  // Background running tasks bar (`web_13_chat.png`) with live summary + log tail viewer
                  if (detail.activeBackgroundTasks.isNotEmpty)
                    Builder(
                      builder: (context) {
                        final isZh = copy.localeCode.startsWith('zh');
                        final firstTask = detail.activeBackgroundTasks.first;
                        final firstSummary = (firstTask['summary'] ?? firstTask['command'] ?? firstTask['taskId'] ?? '').toString().trim();
                        return Container(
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
                                    Text(
                                      isZh
                                          ? '后台运行中 · ${detail.activeBackgroundTasks.length}'
                                          : 'Background · ${detail.activeBackgroundTasks.length}',
                                      style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: p.gold),
                                    ),
                                    if (firstSummary.isNotEmpty) ...[
                                      const SizedBox(width: 6),
                                      Expanded(
                                        child: Text(
                                          firstSummary,
                                          maxLines: 1,
                                          overflow: TextOverflow.ellipsis,
                                          style: TextStyle(fontSize: 13, color: p.muted),
                                        ),
                                      ),
                                    ] else
                                      const Spacer(),
                                    Icon(_bgTasksExpanded ? LucideIcons.chevronDown : LucideIcons.chevronUp, size: 15, color: p.muted),
                                  ],
                                ),
                              ),
                              if (_bgTasksExpanded) ...[
                                const SizedBox(height: 6),
                                for (final t in detail.activeBackgroundTasks)
                                  Builder(
                                    builder: (context) {
                                      final tid = (t['taskId'] ?? t['id'] ?? '').toString();
                                      final label = (t['summary'] ?? t['command'] ?? tid).toString();
                                      final logOpen = _bgLogOpen.contains(tid);
                                      final logSt = _bgLogState[tid];
                                      return Column(
                                        crossAxisAlignment: CrossAxisAlignment.stretch,
                                        children: [
                                          Row(
                                            children: [
                                              Expanded(
                                                child: Text(
                                                  label,
                                                  maxLines: 1,
                                                  overflow: TextOverflow.ellipsis,
                                                  style: LmcpTheme.monoStyle(fontSize: 13, color: p.fg),
                                                ),
                                              ),
                                              if (tid.isNotEmpty)
                                                TextButton(
                                                  style: TextButton.styleFrom(
                                                    minimumSize: const Size(0, 30),
                                                    padding: const EdgeInsets.symmetric(horizontal: 8),
                                                  ),
                                                  onPressed: () => _toggleBgTaskLog(detail.id, tid),
                                                  child: Text(
                                                    logOpen ? (isZh ? '收起' : 'Hide') : (isZh ? '查看日志' : 'Log'),
                                                    style: TextStyle(fontSize: 13, color: p.gold),
                                                  ),
                                                ),
                                            ],
                                          ),
                                          if (logOpen)
                                            Container(
                                              margin: const EdgeInsets.only(bottom: 6),
                                              padding: const EdgeInsets.all(8),
                                              constraints: const BoxConstraints(maxHeight: 160),
                                              decoration: BoxDecoration(
                                                color: p.codeBg,
                                                border: Border.all(color: p.borderStrong),
                                                borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
                                              ),
                                              child: Column(
                                                crossAxisAlignment: CrossAxisAlignment.stretch,
                                                mainAxisSize: MainAxisSize.min,
                                                children: [
                                                  Row(
                                                    children: [
                                                      Expanded(
                                                        child: Text(tid, maxLines: 1, overflow: TextOverflow.ellipsis, style: LmcpTheme.monoStyle(fontSize: 13, color: p.muted)),
                                                      ),
                                                      InkWell(
                                                        onTap: () => _toggleBgTaskLog(detail.id, tid, forceRefresh: true),
                                                        child: Icon(LucideIcons.refreshCw, size: 13, color: p.muted),
                                                      ),
                                                    ],
                                                  ),
                                                  const SizedBox(height: 4),
                                                  Flexible(
                                                    child: SingleChildScrollView(
                                                      child: Text(
                                                        logSt == null || logSt.loading
                                                            ? (isZh ? '加载日志中...' : 'Loading log...')
                                                            : (logSt.error.isNotEmpty
                                                                ? logSt.error
                                                                : (logSt.text.isNotEmpty ? logSt.text : (isZh ? '暂无日志输出' : 'No log output yet'))),
                                                        style: LmcpTheme.monoStyle(
                                                          fontSize: 13,
                                                          color: logSt?.error.isNotEmpty == true ? p.err : p.fg,
                                                        ),
                                                      ),
                                                    ),
                                                  ),
                                                ],
                                              ),
                                            ),
                                        ],
                                      );
                                    },
                                  ),
                              ],
                            ],
                          ),
                        );
                      },
                    ),
                  // Queued messages expandable banner with per-item steer / edit / confirmed clear
                  if (detail.queuedCount > 0)
                    Builder(
                      builder: (context) {
                        final isZh = copy.localeCode.startsWith('zh');
                        final qItems = detail.queuedMessages;
                        return Container(
                          margin: const EdgeInsets.fromLTRB(10, 0, 10, 6),
                          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                          decoration: BoxDecoration(
                            color: p.surface,
                            border: Border.all(color: p.borderStrong),
                            borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
                          ),
                          child: Column(
                            mainAxisSize: MainAxisSize.min,
                            crossAxisAlignment: CrossAxisAlignment.stretch,
                            children: [
                              InkWell(
                                onTap: () => setState(() => _queueExpanded = !_queueExpanded),
                                child: Row(
                                  children: [
                                    Icon(
                                      _queueExpanded ? LucideIcons.chevronDown : LucideIcons.chevronUp,
                                      size: 14,
                                      color: p.muted,
                                    ),
                                    const SizedBox(width: 6),
                                    Text(
                                      isZh ? '队列中 · ${detail.queuedCount} 条' : 'Queued · ${detail.queuedCount}',
                                      style: TextStyle(fontSize: 13, fontWeight: FontWeight.w500, color: p.fg),
                                    ),
                                    const Spacer(),
                                    InkWell(
                                      onTap: () => _confirmClearQueue(detail, isZh),
                                      child: Padding(
                                        padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                                        child: Text(isZh ? '清空' : 'Clear', style: TextStyle(fontSize: 13, color: p.err)),
                                      ),
                                    ),
                                  ],
                                ),
                              ),
                              if (_queueExpanded && qItems.isNotEmpty) ...[
                                const SizedBox(height: 6),
                                for (final qi in qItems)
                                  Builder(
                                    builder: (context) {
                                      final eid = (qi['id'] ?? '').toString();
                                      final qText = (qi['prompt'] ?? qi['text'] ?? '').toString();
                                      return Padding(
                                        padding: const EdgeInsets.symmetric(vertical: 3),
                                        child: Row(
                                          children: [
                                            Expanded(
                                              child: Text(
                                                qText,
                                                maxLines: 2,
                                                overflow: TextOverflow.ellipsis,
                                                style: TextStyle(fontSize: 13, color: p.fg),
                                              ),
                                            ),
                                            TextButton(
                                              style: TextButton.styleFrom(
                                                minimumSize: const Size(0, 30),
                                                padding: const EdgeInsets.symmetric(horizontal: 6),
                                              ),
                                              onPressed: () async {
                                                final messenger = ScaffoldMessenger.maybeOf(context);
                                                final r = await widget.controller.steerQueuedMessage(detail.id, eid);
                                                if (!mounted) return;
                                                if (!r.ok) {
                                                  messenger
                                                    ?..hideCurrentSnackBar()
                                                    ..showSnackBar(SnackBar(content: Text(r.error)));
                                                }
                                              },
                                              child: Text(isZh ? '引导' : 'Steer', style: TextStyle(fontSize: 13, color: p.gold)),
                                            ),
                                            TextButton(
                                              style: TextButton.styleFrom(
                                                minimumSize: const Size(0, 30),
                                                padding: const EdgeInsets.symmetric(horizontal: 6),
                                              ),
                                              onPressed: () async {
                                                final messenger = ScaffoldMessenger.maybeOf(context);
                                                final r = await widget.controller.removeQueuedMessage(detail.id, eid);
                                                if (!mounted) return;
                                                if (r.ok) {
                                                  final restored = r.prompt.isNotEmpty ? r.prompt : qText;
                                                  if (restored.isNotEmpty) {
                                                    final curTxt = _inputCtrl.text.trim();
                                                    _inputCtrl.text = curTxt.isEmpty ? restored : '$curTxt\n\n$restored';
                                                  }
                                                } else {
                                                  messenger
                                                    ?..hideCurrentSnackBar()
                                                    ..showSnackBar(SnackBar(content: Text(r.error)));
                                                }
                                              },
                                              child: Text(isZh ? '撤回' : 'Edit', style: TextStyle(fontSize: 13, color: p.muted)),
                                            ),
                                          ],
                                        ),
                                      );
                                    },
                                  ),
                              ],
                            ],
                          ),
                        );
                      },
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
                            // Attachment & Skill chips tray (per-session isolated)
                            ValueListenableBuilder<List<PendingAttachment>>(
                              valueListenable: _sessionAttNotifier,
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
                                                onTap: () => widget.controller.removeAttachment(a.id, sessionId: _sid),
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
                                    quotaFraction: computeEngineQuotaFraction(qMap, detail.engine),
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
                                    final showStop = (isRunning || detail.status == 'waiting') && detail.canStop;
                                    final stopBtn = showStop
                                        ? InkWell(
                                            onTap: () async {
                                              final messenger = ScaffoldMessenger.maybeOf(context);
                                              final err = await widget.controller.stopActiveSession();
                                              if (!mounted || err == null) return;
                                              messenger
                                                ?..hideCurrentSnackBar()
                                                ..showSnackBar(SnackBar(content: Text(err)));
                                            },
                                            borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
                                            child: Container(
                                              width: 36,
                                              height: 36,
                                              alignment: Alignment.center,
                                              decoration: BoxDecoration(
                                                color: p.err,
                                                borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
                                              ),
                                              child: Container(
                                                width: 11,
                                                height: 11,
                                                decoration: BoxDecoration(
                                                  color: Colors.white,
                                                  borderRadius: BorderRadius.circular(1.5),
                                                ),
                                              ),
                                            ),
                                          )
                                        : null;
                                    if (isSending) {
                                      return Row(
                                        mainAxisSize: MainAxisSize.min,
                                        children: [
                                          if (stopBtn != null) ...[stopBtn, const SizedBox(width: 6)],
                                          Container(
                                            width: 36,
                                            height: 36,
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
                                          ),
                                        ],
                                      );
                                    }
                                    return ValueListenableBuilder<bool>(
                                      valueListenable: _hasInputText,
                                      builder: (context, hasText, _) {
                                        final hasReadyAtt = _sessionAttNotifier.value
                                            .any((a) => a.stage == AttachmentStage.ready);
                                        if (showStop && !hasText && !hasReadyAtt) {
                                          return stopBtn!;
                                        }
                                        return Row(
                                          mainAxisSize: MainAxisSize.min,
                                          children: [
                                            if (stopBtn != null) ...[stopBtn, const SizedBox(width: 6)],
                                            SizedBox(
                                              width: 36,
                                              height: 36,
                                              child: ElevatedButton(
                                                style: ElevatedButton.styleFrom(
                                                  padding: EdgeInsets.zero,
                                                  minimumSize: const Size(36, 36),
                                                ),
                                                onPressed: detail.canReply ? _send : null,
                                                child: Icon(LucideIcons.arrowUp, size: 16, color: p.goldFg),
                                              ),
                                            ),
                                          ],
                                        );
                                      },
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

class _LiveAskCard extends StatefulWidget {
  const _LiveAskCard({
    required this.detail,
    required this.pq,
    required this.controller,
    required this.isZh,
  });

  final SessionDetail detail;
  final Map<String, dynamic> pq;
  final AppController controller;
  final bool isZh;

  @override
  State<_LiveAskCard> createState() => _LiveAskCardState();
}

class _LiveAskCardState extends State<_LiveAskCard> {
  final TextEditingController _customCtrl = TextEditingController();
  final Map<int, Set<int>> _selected = <int, Set<int>>{};
  bool _busy = false;

  @override
  void dispose() {
    _customCtrl.dispose();
    super.dispose();
  }

  List<Map<String, dynamic>> get _questions {
    final raw = widget.pq['questions'];
    if (raw is List && raw.isNotEmpty) {
      return raw.whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList(growable: false);
    }
    return <Map<String, dynamic>>[widget.pq];
  }

  Future<void> _submit() async {
    final qs = _questions;
    final responses = <Map<String, dynamic>>[];
    for (var qi = 0; qi < qs.length; qi++) {
      final q = qs[qi];
      final rawOpts = q['options'] is List ? q['options'] as List : const [];
      final picked = _selected[qi] ?? const <int>{};
      final selIds = <String>[];
      final mappedOpts = <Map<String, dynamic>>[];
      for (var oi = 0; oi < rawOpts.length; oi++) {
        final o = rawOpts[oi];
        final optId = o is Map && o['id'] != null ? o['id'].toString() : '$oi';
        final optText = o is String ? o : (o is Map ? (o['label'] ?? o['text'] ?? optId).toString() : '$o');
        mappedOpts.add(<String, dynamic>{'id': optId, 'text': optText});
        if (picked.contains(oi)) selIds.add(optId);
      }
      final writeIn = qi == 0 ? _customCtrl.text.trim() : '';
      responses.add(<String, dynamic>{
        'id': (q['id'] ?? 'q_$qi').toString(),
        'question': (q['question'] ?? q['title'] ?? '').toString(),
        'options': mappedOpts,
        'isMultiSelect': q['multiSelect'] == true,
        'selectedOptionIds': selIds,
        'writeInResponse': writeIn,
        'skipped': selIds.isEmpty && writeIn.isEmpty,
      });
    }
    setState(() => _busy = true);
    final err = await widget.controller.respondToSessionPermission(
      detail: widget.detail,
      perm: widget.pq,
      allow: true,
      interactionType: 'ask_question',
      responses: responses,
    );
    if (!mounted) return;
    setState(() => _busy = false);
    if (err != null) {
      ScaffoldMessenger.of(context)
        ..hideCurrentSnackBar()
        ..showSnackBar(SnackBar(content: Text(err)));
    }
  }

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    final qs = _questions;
    return Container(
      margin: const EdgeInsets.fromLTRB(10, 0, 10, 6),
      padding: const EdgeInsets.all(10),
      decoration: BoxDecoration(
        color: p.surface,
        border: Border.all(color: p.gold),
        borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        mainAxisSize: MainAxisSize.min,
        children: [
          Text(
            widget.isZh ? '智能体提问' : 'Agent Question',
            style: TextStyle(fontSize: 13.5, fontWeight: FontWeight.w600, color: p.gold),
          ),
          for (var qi = 0; qi < qs.length; qi++) ...[
            const SizedBox(height: 6),
            Text(
              (qs[qi]['question'] ?? qs[qi]['title'] ?? '').toString(),
              style: TextStyle(fontSize: 13.5, color: p.fg),
            ),
            if (qs[qi]['options'] is List && (qs[qi]['options'] as List).isNotEmpty) ...[
              const SizedBox(height: 6),
              Wrap(
                spacing: 6,
                runSpacing: 6,
                children: [
                  for (var oi = 0; oi < (qs[qi]['options'] as List).length; oi++)
                    Builder(
                      builder: (context) {
                        final rawOpt = (qs[qi]['options'] as List)[oi];
                        final label = rawOpt is String
                            ? rawOpt
                            : (rawOpt is Map ? (rawOpt['label'] ?? rawOpt['text'] ?? '$oi').toString() : '$rawOpt');
                        final active = _selected[qi]?.contains(oi) == true;
                        final multi = qs[qi]['multiSelect'] == true;
                        return InkWell(
                          onTap: _busy
                              ? null
                              : () => setState(() {
                                    final set = _selected.putIfAbsent(qi, () => <int>{});
                                    if (multi) {
                                      if (!set.add(oi)) set.remove(oi);
                                    } else {
                                      set
                                        ..clear()
                                        ..add(oi);
                                    }
                                  }),
                          borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
                          child: Container(
                            padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 6),
                            decoration: BoxDecoration(
                              color: active ? p.goldSoft : p.bg,
                              border: Border.all(color: active ? p.gold : p.borderStrong),
                              borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
                            ),
                            child: Text(label, style: TextStyle(fontSize: 13, color: p.fg)),
                          ),
                        );
                      },
                    ),
                ],
              ),
            ],
          ],
          const SizedBox(height: 6),
          SizedBox(
            height: 36,
            child: TextField(
              controller: _customCtrl,
              enabled: !_busy,
              style: TextStyle(fontSize: 13.5, color: p.fg),
              decoration: InputDecoration(
                hintText: widget.isZh ? '输入自定义回答...' : 'Type custom answer...',
                contentPadding: const EdgeInsets.symmetric(horizontal: 10),
              ),
            ),
          ),
          const SizedBox(height: 8),
          Align(
            alignment: Alignment.centerLeft,
            child: ElevatedButton(
              style: ElevatedButton.styleFrom(minimumSize: const Size(0, 34)),
              onPressed: _busy ? null : _submit,
              child: Text(widget.isZh ? '提交回答' : 'Submit', style: const TextStyle(fontSize: 13)),
            ),
          ),
        ],
      ),
    );
  }
}

class _DurableAskCard extends StatefulWidget {
  const _DurableAskCard({
    required this.question,
    required this.controller,
    required this.isZh,
  });

  final PendingQuestion question;
  final AppController controller;
  final bool isZh;

  @override
  State<_DurableAskCard> createState() => _DurableAskCardState();
}

class _DurableAskCardState extends State<_DurableAskCard> {
  final TextEditingController _textCtrl = TextEditingController();
  final Set<String> _picked = <String>{};
  bool _busy = false;

  @override
  void dispose() {
    _textCtrl.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    final q = widget.question;
    return Container(
      margin: const EdgeInsets.fromLTRB(10, 0, 10, 6),
      padding: const EdgeInsets.all(10),
      decoration: BoxDecoration(
        color: p.surface,
        border: Border.all(color: p.gold),
        borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        mainAxisSize: MainAxisSize.min,
        children: [
          Text(
            q.questionText.isNotEmpty ? q.questionText : q.title,
            style: TextStyle(fontSize: 13.5, fontWeight: FontWeight.w600, color: p.fg),
          ),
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
                                if (!_picked.add(opt)) _picked.remove(opt);
                              } else {
                                _picked
                                  ..clear()
                                  ..add(opt);
                              }
                            }),
                    borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
                    child: Container(
                      padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 6),
                      decoration: BoxDecoration(
                        color: _picked.contains(opt) ? p.goldSoft : p.bg,
                        border: Border.all(color: _picked.contains(opt) ? p.gold : p.borderStrong),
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
                style: ElevatedButton.styleFrom(minimumSize: const Size(0, 34)),
                onPressed: _busy
                    ? null
                    : () async {
                        final messenger = ScaffoldMessenger.maybeOf(context);
                        setState(() => _busy = true);
                        final err = await widget.controller.submitPendingQuestionAnswer(
                          q.id,
                          selectedOptions: _picked.toList(growable: false),
                          freeText: _textCtrl.text.trim(),
                        );
                        if (!mounted) return;
                        setState(() => _busy = false);
                        if (err != null) {
                          messenger
                            ?..hideCurrentSnackBar()
                            ..showSnackBar(SnackBar(content: Text(err)));
                        }
                      },
                child: Text(widget.isZh ? '提交回答' : 'Submit', style: const TextStyle(fontSize: 13)),
              ),
              const SizedBox(width: 8),
              OutlinedButton(
                style: OutlinedButton.styleFrom(minimumSize: const Size(0, 34)),
                onPressed: _busy
                    ? null
                    : () async {
                        setState(() => _busy = true);
                        await widget.controller.dismissPendingQuestion(q.id);
                        if (mounted) setState(() => _busy = false);
                      },
                child: Text(widget.isZh ? '忽略' : 'Dismiss', style: TextStyle(fontSize: 13, color: p.muted)),
              ),
            ],
          ),
        ],
      ),
    );
  }
}

class _TimelineTurnTile extends StatefulWidget {
  const _TimelineTurnTile({
    super.key,
    required this.item,
    required this.copy,
    required this.sessionId,
    required this.cwd,
    required this.controller,
    required this.onOpenLink,
    required this.onOpenImage,
    this.onRetryFailed,
    this.onRestoreFailed,
  });

  final TimelineItem item;
  final AppCopy copy;
  final String sessionId;
  final String cwd;
  final AppController controller;
  final void Function(String url) onOpenLink;
  final void Function(String src, String alt) onOpenImage;
  final void Function(TimelineItem item)? onRetryFailed;
  final void Function(TimelineItem item)? onRestoreFailed;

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
      final linkedBot = widget.controller.contactsState.value.bots
          .where((b) => b.sessionId.isNotEmpty && widget.sessionId.endsWith(b.sessionId))
          .firstOrNull;
      final peekDid = peekExternalBotShareDeliveryId(item.text);
      final shouldWatchShare = peekDid.isNotEmpty && linkedBot != null;
      if (shouldWatchShare) {
        unawaited(
          widget.controller.loadBotShareDeliveries(
            linkedBot.botId,
            expectedDeliveryId: peekDid,
          ),
        );
      }

      Widget buildUserBubble() {
        final shareEnv = parseExternalBotShareEnvelope(
          item.text,
          linkedBot != null ? widget.controller.botShareDeliveriesByBot[linkedBot.botId] : null,
        );
        final displayUserText = shareEnv.matched ? shareEnv.text : item.text;
        final isLong = displayUserText.length > 260 || displayUserText.split('\n').length > 6;
        return Align(
          alignment: Alignment.centerRight,
          child: ConstrainedBox(
            constraints: BoxConstraints(maxWidth: MediaQuery.sizeOf(context).width * 0.86),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.end,
              children: [
                if (shareEnv.matched && shareEnv.verified)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 5),
                    child: Container(
                      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                      decoration: BoxDecoration(
                        color: p.surface,
                        border: Border.all(color: p.gold.withValues(alpha: 0.7)),
                        borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
                      ),
                      child: Wrap(
                        spacing: 6,
                        runSpacing: 2,
                        crossAxisAlignment: WrapCrossAlignment.center,
                        children: [
                          Icon(LucideIcons.globe, size: 12.5, color: p.gold),
                          Text(
                            copy.text('botShare.botShareExternalInbound', 'External'),
                            style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: p.gold),
                          ),
                          Text(
                            '${shareEnv.senderLabel} -> ${linkedBot?.name ?? shareEnv.botId}',
                            style: TextStyle(fontSize: 12, color: p.fg),
                          ),
                          Text(
                            shareEnv.channel.toUpperCase(),
                            style: LmcpTheme.monoStyle(fontSize: 11.5, color: p.muted),
                          ),
                        ],
                      ),
                    ),
                  ),
              if (item.attachments.isNotEmpty)
                Padding(
                  padding: const EdgeInsets.only(bottom: 5),
                  child: Wrap(
                    spacing: 6,
                    runSpacing: 6,
                    alignment: WrapAlignment.end,
                    children: [
                      for (final att in item.attachments)
                        Builder(
                          builder: (context) {
                            final attId = (att['id'] ?? '').toString();
                            final attName = (att['name'] ?? 'attachment').toString();
                            final mime = (att['mimeType'] ?? att['mime'] ?? '').toString().toLowerCase();
                            final isImg = mime.startsWith('image/') ||
                                RegExp(r'\.(png|jpe?g|webp|gif|bmp)$', caseSensitive: false).hasMatch(attName);
                            final isVideo = mime.startsWith('video/') ||
                                RegExp(r'\.(mp4|mov|webm|mkv|m4v)$', caseSensitive: false).hasMatch(attName);
                            final attUrl = attId.isNotEmpty
                                ? widget.controller.api.buildAttachmentUrl(attId, cwd: widget.cwd)
                                : '';
                            final dlUrl = attId.isNotEmpty
                                ? widget.controller.api.buildAttachmentUrl(attId, cwd: widget.cwd, download: true)
                                : '';
                            final headers = widget.controller.api.mediaHeadersForUrl(attUrl);
                            final dlSameOrigin = widget.controller.api.isSameOriginUrl(dlUrl);
                            if (isVideo && attUrl.isNotEmpty) {
                              return InkWell(
                                onTap: () {
                                  Navigator.of(context).push(
                                    CupertinoPageRoute<void>(
                                      builder: (_) => NativeVideoPlayerSheet(
                                        url: attUrl,
                                        downloadUrl: dlUrl.isNotEmpty ? dlUrl : attUrl,
                                        title: attName,
                                        api: widget.controller.api,
                                        copy: copy,
                                      ),
                                    ),
                                  );
                                },
                                borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
                                child: Container(
                                  padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 6),
                                  decoration: BoxDecoration(
                                    color: p.surface,
                                    border: Border.all(color: p.gold.withValues(alpha: 0.7)),
                                    borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
                                  ),
                                  child: Row(
                                    mainAxisSize: MainAxisSize.min,
                                    children: [
                                      Icon(LucideIcons.play, size: 13.5, color: p.gold),
                                      const SizedBox(width: 5),
                                      Text(attName, style: TextStyle(fontSize: 13, color: p.fg)),
                                      const SizedBox(width: 6),
                                      InkWell(
                                        onTap: () async {
                                          final messenger = ScaffoldMessenger.maybeOf(context);
                                          final r = await NativeHostBridge.downloadToDownloads(
                                            url: dlUrl,
                                            fileName: attName,
                                            token: dlSameOrigin ? widget.controller.api.token : '',
                                            deviceId: dlSameOrigin ? widget.controller.activeRemotePeerId.value : '',
                                            trustedOrigin: widget.controller.api.baseUrl,
                                          );
                                          messenger
                                            ?..hideCurrentSnackBar()
                                            ..showSnackBar(SnackBar(content: Text(r.ok ? r.fileName : (r.error.isNotEmpty ? r.error : 'Download failed'))));
                                        },
                                        child: Icon(LucideIcons.download, size: 13.5, color: p.muted),
                                      ),
                                    ],
                                  ),
                                ),
                              );
                            }
                            if (isImg && attUrl.isNotEmpty) {
                              return InkWell(
                                onTap: () => widget.onOpenImage(attUrl, attName),
                                borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
                                child: ClipRRect(
                                  borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
                                  child: Image.network(
                                    attUrl,
                                    headers: headers.isNotEmpty ? headers : null,
                                    width: 72,
                                    height: 72,
                                    cacheWidth: (72 * MediaQuery.devicePixelRatioOf(context)).round().clamp(120, 320),
                                    cacheHeight: (72 * MediaQuery.devicePixelRatioOf(context)).round().clamp(120, 320),
                                    gaplessPlayback: true,
                                    fit: BoxFit.cover,
                                    errorBuilder: (_, _, _) => Container(
                                      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 6),
                                      color: p.surface,
                                      child: Text(attName, style: TextStyle(fontSize: 13, color: p.fg)),
                                    ),
                                  ),
                                ),
                              );
                            }
                            return InkWell(
                              onTap: dlUrl.isNotEmpty
                                  ? () async {
                                      final messenger = ScaffoldMessenger.maybeOf(context);
                                      final r = await NativeHostBridge.downloadToDownloads(
                                        url: dlUrl,
                                        fileName: attName,
                                        token: dlSameOrigin ? widget.controller.api.token : '',
                                        deviceId: dlSameOrigin ? widget.controller.activeRemotePeerId.value : '',
                                        trustedOrigin: widget.controller.api.baseUrl,
                                      );
                                      messenger
                                        ?..hideCurrentSnackBar()
                                        ..showSnackBar(
                                          SnackBar(
                                            content: Text(
                                              r.ok ? r.fileName : (r.error.isNotEmpty ? r.error : 'Download failed'),
                                            ),
                                          ),
                                        );
                                    }
                                  : null,
                              borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
                              child: Container(
                                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 5),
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
                                    Text(attName, style: TextStyle(fontSize: 13, color: p.fg)),
                                  ],
                                ),
                              ),
                            );
                          },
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
                        displayUserText,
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
                  padding: const EdgeInsets.only(top: 5),
                  child: Wrap(
                    spacing: 8,
                    runSpacing: 4,
                    crossAxisAlignment: WrapCrossAlignment.center,
                    alignment: WrapAlignment.end,
                    children: [
                      Text(item.optimisticError, style: TextStyle(fontSize: 13, color: p.err)),
                      if (widget.onRetryFailed != null)
                        InkWell(
                          onTap: () => widget.onRetryFailed!(item),
                          child: Padding(
                            padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 2),
                            child: Text(
                              copy.localeCode.startsWith('zh') ? '重试' : 'Retry',
                              style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: p.gold),
                            ),
                          ),
                        ),
                      if (widget.onRestoreFailed != null)
                        InkWell(
                          onTap: () => widget.onRestoreFailed!(item),
                          child: Padding(
                            padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 2),
                            child: Text(
                              copy.localeCode.startsWith('zh') ? '放回输入框' : 'Restore',
                              style: TextStyle(fontSize: 13, color: p.muted),
                            ),
                          ),
                        ),
                    ],
                  ),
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

      if (shouldWatchShare) {
        return ValueListenableBuilder<int>(
          valueListenable: widget.controller.botShareDeliveriesVersion,
          builder: (_, _, _) => buildUserBubble(),
        );
      }
      return buildUserBubble();
    }

    final rel = formatCompactRelTime(item.time, isZh: copy.localeCode.startsWith('zh'));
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
            baseUrl: widget.controller.api.baseUrl,
            imageHeaders: widget.controller.api.mediaHeaders(),
            onOpenLink: widget.onOpenLink,
            onOpenImage: widget.onOpenImage,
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
