import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter/services.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:material_ui/material_ui.dart';

import '../../l10n/app_copy.dart';
import '../../models/session_models.dart';
import '../../state/app_controller.dart';
import '../../theme/lmcp_theme.dart';
import '../../widgets/lmcp_widgets.dart';
import '../../widgets/status_dot.dart';
import '../chat/room_detail_screen.dart';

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

  void _toast(String msg) {
    if (!mounted || msg.isEmpty) return;
    ScaffoldMessenger.maybeOf(context)
      ?..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(content: Text(msg)));
  }

  void _openCreateBotSheet(AppCopy copy, List<EngineInfo> engines) {
    final p = context.lmcp;
    final isZh = copy.localeCode.startsWith('zh');
    final nameCtrl = TextEditingController();
    final descCtrl = TextEditingController();
    final ready = engines.where((e) => e.available || e.running).toList(growable: false);
    var selectedEng = ready.isNotEmpty ? ready.first.engine : 'antigravity';
    var busy = false;
    var errText = '';

    showModalBottomSheet<void>(
      context: context,
      backgroundColor: p.surface,
      isScrollControlled: true,
      shape: RoundedRectangleBorder(
        borderRadius: const BorderRadius.vertical(top: Radius.circular(LmcpTheme.radiusMd)),
        side: BorderSide(color: p.borderStrong),
      ),
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setSheetState) => SafeArea(
          child: Padding(
            padding: EdgeInsets.fromLTRB(16, 14, 16, MediaQuery.viewInsetsOf(ctx).bottom + 16),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text(
                  copy.text('rooms.botCreate', isZh ? '创建 Bot' : 'Create Bot'),
                  style: TextStyle(fontSize: 15.5, fontWeight: FontWeight.w600, color: p.fg),
                ),
                const SizedBox(height: 10),
                TextField(
                  controller: nameCtrl,
                  decoration: InputDecoration(
                    hintText: isZh ? 'Bot 名称' : 'Bot name',
                  ),
                ),
                const SizedBox(height: 8),
                TextField(
                  controller: descCtrl,
                  decoration: InputDecoration(
                    hintText: isZh ? '职责简介（可选）' : 'Description (optional)',
                  ),
                ),
                const SizedBox(height: 10),
                DropdownButtonFormField<String>(
                  initialValue: selectedEng,
                  decoration: InputDecoration(labelText: isZh ? '默认引擎' : 'Engine'),
                  items: [
                    for (final e in (ready.isNotEmpty ? ready : engines))
                      DropdownMenuItem(value: e.engine, child: Text(EngineBadge.displayName(e.engine))),
                  ],
                  onChanged: (v) {
                    if (v != null) setSheetState(() => selectedEng = v);
                  },
                ),
                if (errText.isNotEmpty) ...[
                  const SizedBox(height: 8),
                  Text(errText, style: TextStyle(fontSize: 13, color: p.err)),
                ],
                const SizedBox(height: 12),
                ElevatedButton(
                  onPressed: busy
                      ? null
                      : () async {
                          final name = nameCtrl.text.trim();
                          if (name.isEmpty) {
                            setSheetState(() => errText = isZh ? '请输入 Bot 名称' : 'Enter a Bot name');
                            return;
                          }
                          setSheetState(() {
                            busy = true;
                            errText = '';
                          });
                          final res = await widget.controller.api.createBot(
                            name: name,
                            defaultEngine: selectedEng,
                            description: descCtrl.text.trim(),
                          );
                          if (!ctx.mounted) return;
                          if (res.ok) {
                            Navigator.of(ctx).pop();
                            await widget.controller.refreshContacts();
                            _toast(isZh ? '已创建 Bot：$name' : 'Created Bot: $name');
                          } else {
                            setSheetState(() {
                              busy = false;
                              errText = res.error.isNotEmpty ? res.error : 'Create failed';
                            });
                          }
                        },
                  child: Text(isZh ? '创建' : 'Create'),
                ),
              ],
            ),
          ),
        ),
      ),
    ).whenComplete(() {
      nameCtrl.dispose();
      descCtrl.dispose();
    });
  }

  void _openBotShareSheet(BotInfo bot, AppCopy copy) {
    final p = context.lmcp;
    final isZh = copy.localeCode.startsWith('zh');
    var riskAck = false;
    var busy = false;
    var loading = true;
    var errText = '';
    var shares = <Map<String, dynamic>>[];

    Future<void> reload(StateSetter setSheetState, BuildContext sheetCtx) async {
      final res = await widget.controller.api.listBotShares(bot.botId);
      if (!sheetCtx.mounted) return;
      setSheetState(() {
        loading = false;
        shares = res.data ?? const <Map<String, dynamic>>[];
        if (!res.ok && res.error.isNotEmpty) errText = res.error;
      });
    }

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
          if (loading) {
            loading = false;
            reload(setSheetState, ctx);
          }
          return SafeArea(
            child: Padding(
              padding: const EdgeInsets.fromLTRB(16, 14, 16, 16),
              child: ConstrainedBox(
                constraints: BoxConstraints(maxHeight: MediaQuery.sizeOf(ctx).height * 0.72),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Text(
                      isZh ? '分享 Bot · ${bot.name}' : 'Share Bot · ${bot.name}',
                      style: TextStyle(fontSize: 15.5, fontWeight: FontWeight.w600, color: p.fg),
                    ),
                    const SizedBox(height: 8),
                    CheckboxListTile(
                      dense: true,
                      contentPadding: EdgeInsets.zero,
                      value: riskAck,
                      onChanged: (v) => setSheetState(() => riskAck = v == true),
                      title: Text(
                        isZh
                            ? '我确认外部访客可向此 Bot 发消息（受限隔离作用域）'
                            : 'I acknowledge external users can message this Bot (isolated scope)',
                        style: TextStyle(fontSize: 13, color: p.fg),
                      ),
                    ),
                    ElevatedButton(
                      onPressed: (!riskAck || busy)
                          ? null
                          : () async {
                              setSheetState(() {
                                busy = true;
                                errText = '';
                              });
                              final res = await widget.controller.api.createBotShare(
                                bot.botId,
                                riskAccepted: true,
                                label: '${bot.name} share',
                              );
                              if (!ctx.mounted) return;
                              if (res.ok && res.data?['share'] is Map) {
                                final sMap = Map<String, dynamic>.from(res.data!['share'] as Map);
                                final uri = (sMap['shareUri'] ?? sMap['previewUrl'] ?? '').toString();
                                if (uri.isNotEmpty) {
                                  await Clipboard.setData(ClipboardData(text: uri));
                                  _toast(isZh ? '已生成并复制 Bot 分享链接' : 'Bot share link copied');
                                }
                                if (!ctx.mounted) return;
                                await reload(setSheetState, ctx);
                              } else {
                                setSheetState(() => errText = res.error.isNotEmpty ? res.error : 'Share failed');
                              }
                              if (!ctx.mounted) return;
                              setSheetState(() => busy = false);
                            },
                      child: Text(isZh ? '生成分享链接' : 'Create Share Link'),
                    ),
                    if (errText.isNotEmpty) ...[
                      const SizedBox(height: 6),
                      Text(errText, style: TextStyle(fontSize: 13, color: p.err)),
                    ],
                    if (shares.isNotEmpty) ...[
                      const SizedBox(height: 12),
                      Divider(color: p.border, height: 1),
                      const SizedBox(height: 8),
                      Flexible(
                        child: ListView(
                          shrinkWrap: true,
                          children: [
                            for (final sh in shares)
                              ListTile(
                                dense: true,
                                contentPadding: EdgeInsets.zero,
                                title: Text(
                                  (sh['label'] ?? sh['shareId'] ?? 'share').toString(),
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                  style: TextStyle(fontSize: 13.5, color: p.fg),
                                ),
                                subtitle: Text(
                                  (sh['status'] ?? 'active').toString(),
                                  style: TextStyle(fontSize: 13, color: p.muted),
                                ),
                                trailing: TextButton(
                                  onPressed: () async {
                                    final sid = (sh['shareId'] ?? '').toString();
                                    if (sid.isEmpty) return;
                                    await widget.controller.api.revokeBotShare(bot.botId, sid);
                                    if (!ctx.mounted) return;
                                    await reload(setSheetState, ctx);
                                  },
                                  child: Text(isZh ? '吊销' : 'Revoke', style: TextStyle(color: p.err, fontSize: 13)),
                                ),
                              ),
                          ],
                        ),
                      ),
                    ],
                  ],
                ),
              ),
            ),
          );
        },
      ),
    );
  }

  void _openAddSharedBotSheet(AppCopy copy) {
    final p = context.lmcp;
    final isZh = copy.localeCode.startsWith('zh');
    final linkCtrl = TextEditingController();
    final noteCtrl = TextEditingController();
    var busy = false;
    var errText = '';
    Map<String, dynamic>? previewCard;
    var previewInput = '';

    showModalBottomSheet<void>(
      context: context,
      backgroundColor: p.surface,
      isScrollControlled: true,
      shape: RoundedRectangleBorder(
        borderRadius: const BorderRadius.vertical(top: Radius.circular(LmcpTheme.radiusMd)),
        side: BorderSide(color: p.borderStrong),
      ),
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setSheetState) => SafeArea(
          child: Padding(
            padding: EdgeInsets.fromLTRB(16, 14, 16, MediaQuery.viewInsetsOf(ctx).bottom + 16),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text(
                  isZh ? '添加外部共享 Bot' : 'Add Shared Bot',
                  style: TextStyle(fontSize: 15.5, fontWeight: FontWeight.w600, color: p.fg),
                ),
                const SizedBox(height: 10),
                TextField(
                  controller: linkCtrl,
                  onChanged: (_) {
                    if (previewCard != null) {
                      setSheetState(() => previewCard = null);
                    }
                  },
                  decoration: InputDecoration(
                    hintText: isZh ? '粘贴 localmcp://bot-share 或分享链接' : 'Paste Bot share URI or link',
                  ),
                ),
                const SizedBox(height: 8),
                TextField(
                  controller: noteCtrl,
                  decoration: InputDecoration(
                    hintText: isZh ? '备注（可选）' : 'Note (optional)',
                  ),
                ),
                if (previewCard != null) ...[
                  const SizedBox(height: 10),
                  Container(
                    padding: const EdgeInsets.all(10),
                    decoration: BoxDecoration(
                      color: p.bg,
                      border: Border.all(color: p.gold),
                      borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
                    ),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Row(
                          children: [
                            Icon(LucideIcons.bot, size: 15, color: p.gold),
                            const SizedBox(width: 6),
                            Expanded(
                              child: Text(
                                (previewCard!['name'] ?? previewCard!['botName'] ?? 'Shared Bot').toString(),
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: p.fg),
                              ),
                            ),
                            if ((previewCard!['engine'] ?? '').toString().isNotEmpty)
                              Text(
                                (previewCard!['engine']).toString(),
                                style: LmcpTheme.monoStyle(fontSize: 12, color: p.muted),
                              ),
                          ],
                        ),
                        if ((previewCard!['description'] ?? '').toString().trim().isNotEmpty) ...[
                          const SizedBox(height: 4),
                          Text(
                            (previewCard!['description']).toString().trim(),
                            maxLines: 2,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(fontSize: 13, color: p.muted),
                          ),
                        ],
                        Builder(
                          builder: (_) {
                            final cardStatus = (previewCard!['status'] ?? previewCard!['shareStatus'] ?? '')
                                .toString()
                                .trim();
                            final cardExpiry = (previewCard!['expiresAt'] ?? previewCard!['expiry'] ?? '')
                                .toString()
                                .trim();
                            if (cardStatus.isEmpty && cardExpiry.isEmpty) {
                              return const SizedBox.shrink();
                            }
                            final statusLower = cardStatus.toLowerCase();
                            final statusBlocked = statusLower == 'revoked' ||
                                statusLower == 'expired' ||
                                statusLower == 'blocked';
                            final expiryLabel = cardExpiry.length > 16
                                ? cardExpiry.substring(0, 16).replaceFirst('T', ' ')
                                : cardExpiry;
                            return Padding(
                              padding: const EdgeInsets.only(top: 6),
                              child: Wrap(
                                spacing: 8,
                                runSpacing: 4,
                                crossAxisAlignment: WrapCrossAlignment.center,
                                children: [
                                  if (cardStatus.isNotEmpty)
                                    Container(
                                      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                                      decoration: BoxDecoration(
                                        color: p.surface,
                                        border: Border.all(color: statusBlocked ? p.err : p.ok),
                                        borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
                                      ),
                                      child: Text(
                                        cardStatus,
                                        style: LmcpTheme.monoStyle(
                                          fontSize: 12,
                                          color: statusBlocked ? p.err : p.ok,
                                        ),
                                      ),
                                    ),
                                  if (expiryLabel.isNotEmpty)
                                    Text(
                                      isZh ? '有效期: $expiryLabel' : 'Expires: $expiryLabel',
                                      style: LmcpTheme.monoStyle(fontSize: 12, color: p.muted),
                                    ),
                                ],
                              ),
                            );
                          },
                        ),
                        const SizedBox(height: 6),
                        Text(
                          isZh
                              ? '提示：添加后仅在对方授权的隔离作用域内收发消息，请核实来源可信。'
                              : 'Note: Messages stay within the sender\'s isolated share scope. Verify source trust.',
                          style: TextStyle(fontSize: 12.5, color: p.warn),
                        ),
                      ],
                    ),
                  ),
                ],
                if (errText.isNotEmpty) ...[
                  const SizedBox(height: 8),
                  Text(errText, style: TextStyle(fontSize: 13, color: p.err)),
                ],
                const SizedBox(height: 12),
                if (previewCard == null)
                  ElevatedButton(
                    onPressed: busy
                        ? null
                        : () async {
                            final raw = linkCtrl.text.trim();
                            if (raw.isEmpty) return;
                            setSheetState(() {
                              busy = true;
                              errText = '';
                            });
                            final prevRes = await widget.controller.api.previewSharedBotContact(raw);
                            if (!ctx.mounted) return;
                            if (prevRes.ok && prevRes.data != null) {
                              final card = prevRes.data!['preview'] is Map
                                  ? Map<String, dynamic>.from(prevRes.data!['preview'] as Map)
                                  : prevRes.data!;
                              setSheetState(() {
                                busy = false;
                                previewCard = card;
                                previewInput = raw;
                              });
                            } else {
                              setSheetState(() {
                                busy = false;
                                errText = prevRes.error.isNotEmpty
                                    ? prevRes.error
                                    : (isZh ? '名片预览失败' : 'Preview failed');
                              });
                            }
                          },
                    child: Text(copy.text('botShare.sharedBotPreviewBtn', isZh ? '预览名片' : 'Preview Card')),
                  )
                else
                  ElevatedButton(
                    onPressed: busy
                        ? null
                        : () async {
                            setSheetState(() {
                              busy = true;
                              errText = '';
                            });
                            final res = await widget.controller.api.addSharedBotContact(
                              previewInput,
                              note: noteCtrl.text.trim(),
                            );
                            if (!ctx.mounted) return;
                            if (res.ok) {
                              Navigator.of(ctx).pop();
                              await widget.controller.refreshContacts();
                              _toast(isZh ? '已添加外部共享 Bot' : 'Shared Bot added');
                            } else {
                              setSheetState(() {
                                busy = false;
                                errText = res.error.isNotEmpty ? res.error : 'Failed to add';
                              });
                            }
                          },
                    child: Text(copy.text('botShare.sharedBotConfirmAddBtn', isZh ? '确认添加' : 'Confirm Add')),
                  ),
              ],
            ),
          ),
        ),
      ),
    ).whenComplete(() {
      linkCtrl.dispose();
      noteCtrl.dispose();
    });
  }

  void _openSharedBotChatSheet(Map<String, dynamic> contact, AppCopy copy) {
    final p = context.lmcp;
    final isZh = copy.localeCode.startsWith('zh');
    final cid = (contact['id'] ?? contact['contactId'] ?? '').toString();
    final name = (contact['name'] ?? contact['botName'] ?? contact['alias'] ?? 'Shared Bot').toString();
    var status = (contact['status'] ?? contact['shareStatus'] ?? 'active').toString().toLowerCase();
    final msgCtrl = TextEditingController();
    var msgs = <Map<String, dynamic>>[];
    var initLoad = true;
    var sending = false;

    bool isInactiveStatus(String s) => s == 'revoked' || s == 'expired' || s == 'blocked';

    Future<void> reload(StateSetter setSheetState, BuildContext sheetCtx) async {
      final res = await widget.controller.api.fetchSharedBotMessages(cid);
      if (!sheetCtx.mounted) return;
      final errLow = res.error.toLowerCase();
      setSheetState(() {
        if (res.ok) {
          msgs = res.data ?? const <Map<String, dynamic>>[];
        } else if (errLow.contains('revoked')) {
          status = 'revoked';
        } else if (errLow.contains('expired')) {
          status = 'expired';
        } else if (errLow.contains('blocked')) {
          status = 'blocked';
        }
      });
    }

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
          if (initLoad) {
            initLoad = false;
            reload(setSheetState, ctx);
          }
          final inactive = isInactiveStatus(status);
          final bannerText = status == 'revoked'
              ? (isZh ? '此外部共享 Bot 凭证已被吊销，无法继续发送消息。' : 'This shared Bot link was revoked. Sending is disabled.')
              : status == 'expired'
                  ? (isZh ? '此外部共享 Bot 凭证已过期，请让对方重新分享。' : 'This shared Bot link has expired. Sending is disabled.')
                  : (isZh ? '此外部共享 Bot 已被拦截或暂停。' : 'This shared Bot is blocked. Sending is disabled.');
          return SafeArea(
            child: Padding(
              padding: EdgeInsets.fromLTRB(12, 12, 12, MediaQuery.viewInsetsOf(ctx).bottom + 12),
              child: ConstrainedBox(
                constraints: BoxConstraints(maxHeight: MediaQuery.sizeOf(ctx).height * 0.72),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Row(
                      children: [
                        Expanded(
                          child: Text(name, style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: p.fg)),
                        ),
                        IconButton(
                          icon: Icon(LucideIcons.refreshCw, size: 16, color: p.muted),
                          onPressed: () => reload(setSheetState, ctx),
                        ),
                        IconButton(
                          icon: Icon(LucideIcons.x, size: 18, color: p.muted),
                          onPressed: () => Navigator.of(ctx).pop(),
                        ),
                      ],
                    ),
                    if (inactive)
                      Container(
                        margin: const EdgeInsets.only(bottom: 8),
                        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 7),
                        decoration: BoxDecoration(
                          color: p.err.withValues(alpha: 0.14),
                          border: Border.all(color: p.err),
                          borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
                        ),
                        child: Text(bannerText, style: TextStyle(fontSize: 13, color: p.err)),
                      ),
                    Divider(color: p.border, height: 1),
                    Flexible(
                      child: msgs.isEmpty
                          ? Padding(
                              padding: const EdgeInsets.all(20),
                              child: Text(isZh ? '暂无消息' : 'No messages yet', textAlign: TextAlign.center, style: TextStyle(color: p.muted)),
                            )
                          : ListView.builder(
                              shrinkWrap: true,
                              padding: const EdgeInsets.symmetric(vertical: 8),
                              itemCount: msgs.length,
                              itemBuilder: (_, i) {
                                final m = msgs[i];
                                final role = (m['role'] ?? m['direction'] ?? '').toString();
                                final isOut = role == 'user' || role == 'outbound';
                                return Align(
                                  alignment: isOut ? Alignment.centerRight : Alignment.centerLeft,
                                  child: Container(
                                    margin: const EdgeInsets.symmetric(vertical: 3),
                                    padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 7),
                                    decoration: BoxDecoration(
                                      color: isOut ? p.elevated : p.bg,
                                      border: Border.all(color: isOut ? p.gold : p.border),
                                      borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
                                    ),
                                    child: Text((m['content'] ?? m['text'] ?? '').toString(), style: TextStyle(fontSize: 13.5, color: p.fg)),
                                  ),
                                );
                              },
                            ),
                    ),
                    const SizedBox(height: 8),
                    Row(
                      children: [
                        Expanded(
                          child: TextField(
                            controller: msgCtrl,
                            enabled: !inactive && !sending,
                            decoration: InputDecoration(
                              hintText: inactive
                                  ? (isZh ? '当前不可发送' : 'Unavailable')
                                  : copy.sendPlaceholder,
                            ),
                          ),
                        ),
                        const SizedBox(width: 8),
                        ElevatedButton(
                          onPressed: (sending || inactive)
                              ? null
                              : () async {
                                  final txt = msgCtrl.text.trim();
                                  if (txt.isEmpty) return;
                                  setSheetState(() => sending = true);
                                  final res = await widget.controller.api.sendSharedBotMessage(cid, txt);
                                  if (!ctx.mounted) return;
                                  if (res.ok) {
                                    msgCtrl.clear();
                                    await reload(setSheetState, ctx);
                                  } else {
                                    final errLow = res.error.toLowerCase();
                                    if (errLow.contains('revoked')) status = 'revoked';
                                    if (errLow.contains('expired')) status = 'expired';
                                    if (errLow.contains('blocked')) status = 'blocked';
                                    _toast(res.error.isNotEmpty ? res.error : 'Send failed');
                                  }
                                  if (!ctx.mounted) return;
                                  setSheetState(() => sending = false);
                                },
                          child: Text(isZh ? '发送' : 'Send'),
                        ),
                      ],
                    ),
                  ],
                ),
              ),
            ),
          );
        },
      ),
    ).whenComplete(msgCtrl.dispose);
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
                          onPressed: () => _openCreateBotSheet(copy, st.engines),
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
                        onChat: (b.enabled || b.isExternal) ? () => widget.onOpenBotChat?.call(b) : null,
                        onShare: () => _openBotShareSheet(b, copy),
                      ),
                      const SizedBox(height: 8),
                    ],
                  const SizedBox(height: 14),
                  // Group Chats section opening real RoomDetailScreen
                  ValueListenableBuilder<SessionsViewState>(
                    valueListenable: widget.controller.sessionsState,
                    builder: (context, sessSt, _) {
                      if (sessSt.rooms.isEmpty) return const SizedBox.shrink();
                      final isZh = copy.localeCode.startsWith('zh');
                      return Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          LmcpKickerLabel('[ ${isZh ? '协作群聊' : 'Group Chats'} · ${sessSt.rooms.length} ]'),
                          const SizedBox(height: 8),
                          for (final rm in sessSt.rooms) ...[
                            LmcpCard(
                              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 9),
                              child: InkWell(
                                onTap: () => Navigator.of(context).push(
                                  CupertinoPageRoute<void>(
                                    builder: (_) => RoomDetailScreen(
                                      controller: widget.controller,
                                      room: rm,
                                    ),
                                  ),
                                ),
                                child: Row(
                                  children: [
                                    Icon(LucideIcons.users, size: 17, color: p.gold),
                                    const SizedBox(width: 10),
                                    Expanded(
                                      child: Column(
                                        crossAxisAlignment: CrossAxisAlignment.start,
                                        children: [
                                          Text(rm.name, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 14.5, fontWeight: FontWeight.w600, color: p.fg)),
                                          Text(
                                            rm.lastMessagePreview.isNotEmpty ? rm.lastMessagePreview : '${rm.memberCount} members',
                                            maxLines: 1,
                                            overflow: TextOverflow.ellipsis,
                                            style: TextStyle(fontSize: 13, color: p.muted),
                                          ),
                                        ],
                                      ),
                                    ),
                                    Icon(LucideIcons.chevronRight, size: 16, color: p.muted),
                                  ],
                                ),
                              ),
                            ),
                            const SizedBox(height: 8),
                          ],
                          const SizedBox(height: 6),
                        ],
                      );
                    },
                  ),
                  ValueListenableBuilder<List<Map<String, dynamic>>>(
                    valueListenable: widget.controller.sharedBotContacts,
                    builder: (context, sharedBots, _) {
                      final isZh = copy.localeCode.startsWith('zh');
                      return Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          Row(
                            children: [
                              LmcpKickerLabel('[ ${isZh ? '外部共享 Bot' : 'Shared Bots'} · ${sharedBots.length} ]'),
                              const Spacer(),
                              TextButton.icon(
                                onPressed: () => _openAddSharedBotSheet(copy),
                                icon: Icon(LucideIcons.plus, size: 13, color: p.gold),
                                label: Text(isZh ? '添加' : 'Add', style: TextStyle(fontSize: 13, color: p.gold)),
                              ),
                            ],
                          ),
                          for (final sb in sharedBots) ...[
                            LmcpCard(
                              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 9),
                              child: InkWell(
                                onTap: () => _openSharedBotChatSheet(sb, copy),
                                child: Row(
                                  children: [
                                    Icon(LucideIcons.bot, size: 17, color: p.gold),
                                    const SizedBox(width: 10),
                                    Expanded(
                                      child: Text(
                                        (sb['name'] ?? sb['botName'] ?? sb['alias'] ?? 'Shared Bot').toString(),
                                        maxLines: 1,
                                        overflow: TextOverflow.ellipsis,
                                        style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: p.fg),
                                      ),
                                    ),
                                    IconButton(
                                      icon: Icon(LucideIcons.trash2, size: 15, color: p.err),
                                      onPressed: () async {
                                        final cid = (sb['id'] ?? sb['contactId'] ?? '').toString();
                                        if (cid.isEmpty) return;
                                        await widget.controller.api.removeSharedBotContact(cid);
                                        await widget.controller.refreshContacts();
                                      },
                                    ),
                                  ],
                                ),
                              ),
                            ),
                            const SizedBox(height: 8),
                          ],
                          const SizedBox(height: 8),
                        ],
                      );
                    },
                  ),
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
                        final origin = widget.controller.api.baseUrl;
                        final link = origin.isNotEmpty
                            ? 'localmcp://connect?origin=${Uri.encodeQueryComponent(origin)}'
                            : '';
                        if (link.isEmpty) {
                          _toast(copy.localeCode.startsWith('zh') ? '请先连接设备' : 'Connect to a server first');
                          return;
                        }
                        Clipboard.setData(ClipboardData(text: link));
                        _toast(copy.copied);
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
    this.onShare,
  });

  final BotInfo bot;
  final AppCopy copy;
  final VoidCallback? onChat;
  final VoidCallback? onShare;

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    final isZh = copy.localeCode.startsWith('zh');
    final isReadOnlyExternal = !bot.enabled && bot.isExternal;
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
              Opacity(
                opacity: bot.enabled ? 1.0 : (isReadOnlyExternal ? 0.85 : 0.65),
                child: Stack(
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
              ),
              const SizedBox(width: 10),
              Expanded(
                child: Opacity(
                  opacity: bot.enabled ? 1.0 : (isReadOnlyExternal ? 0.85 : 0.65),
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
              ),
              if (onShare != null) ...[
                const SizedBox(width: 4),
                IconButton(
                  tooltip: isZh ? '分享 Bot' : 'Share Bot',
                  constraints: const BoxConstraints(minWidth: 34, minHeight: 34),
                  padding: const EdgeInsets.all(6),
                  icon: Icon(LucideIcons.share2, size: 16, color: p.gold),
                  onPressed: onShare,
                ),
              ],
              const SizedBox(width: 6),
              if (isReadOnlyExternal)
                OutlinedButton(
                  style: OutlinedButton.styleFrom(
                    minimumSize: const Size(64, 32),
                    padding: const EdgeInsets.symmetric(horizontal: 10),
                  ),
                  onPressed: onChat,
                  child: Text(isZh ? '查看记录' : 'History'),
                )
              else
                ElevatedButton(
                  style: ElevatedButton.styleFrom(
                    minimumSize: const Size(64, 32),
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
