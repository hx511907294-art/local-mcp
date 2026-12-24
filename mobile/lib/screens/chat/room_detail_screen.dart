import 'package:material_ui/material_ui.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

import '../../models/session_models.dart';
import '../../state/app_controller.dart';
import '../../theme/lmcp_theme.dart';
import '../../widgets/industrial_markdown.dart';

class RoomDetailScreen extends StatefulWidget {
  const RoomDetailScreen({
    super.key,
    required this.controller,
    required this.room,
  });

  final AppController controller;
  final RoomSummary room;

  @override
  State<RoomDetailScreen> createState() => _RoomDetailScreenState();
}

class _RoomDetailScreenState extends State<RoomDetailScreen> {
  final TextEditingController _inputCtrl = TextEditingController();
  bool _loading = true;
  bool _sending = false;
  List<Map<String, dynamic>> _messages = const <Map<String, dynamic>>[];

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _inputCtrl.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    final res = await widget.controller.api.fetchRoomDetail(widget.room.id);
    if (!mounted) return;
    final raw = res.data?['messages'];
    setState(() {
      _loading = false;
      _messages = raw is List
          ? raw.whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList(growable: false)
          : const <Map<String, dynamic>>[];
    });
  }

  Future<void> _send() async {
    final text = _inputCtrl.text.trim();
    if (text.isEmpty) return;
    _inputCtrl.clear();
    setState(() => _sending = true);
    await widget.controller.api.sendRoomMessage(widget.room.id, text);
    await _load();
    if (mounted) setState(() => _sending = false);
  }

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    final c = widget.controller.copy.value;

    return Scaffold(
      backgroundColor: p.bg,
      appBar: AppBar(
        leading: IconButton(
          icon: Icon(LucideIcons.chevronLeft, size: 22, color: p.fg),
          onPressed: () => Navigator.of(context).maybePop(),
        ),
        titleSpacing: 0,
        title: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(widget.room.name, maxLines: 1, overflow: TextOverflow.ellipsis),
            Text(
              '${widget.room.memberCount} members',
              style: TextStyle(fontSize: 13, color: p.muted),
            ),
          ],
        ),
        bottom: PreferredSize(
          preferredSize: const Size.fromHeight(1),
          child: Container(height: 1, color: p.border),
        ),
      ),
      body: Column(
        children: [
          Expanded(
            child: _loading
                ? const Center(child: CircularProgressIndicator())
                : CustomScrollView(
                    reverse: true,
                    slivers: [
                      SliverPadding(
                        padding: const EdgeInsets.all(14),
                        sliver: SliverList.builder(
                          itemCount: _messages.length,
                          itemBuilder: (context, revIdx) {
                            final msg = _messages[_messages.length - 1 - revIdx];
                            final sender = (msg['senderAlias'] ?? msg['senderId'] ?? msg['role'] ?? 'Member').toString();
                            final text = (msg['text'] ?? msg['content'] ?? '').toString();
                            final isUser = msg['senderType'] == 'human' || msg['role'] == 'user';
                            return RepaintBoundary(
                              child: Padding(
                                padding: const EdgeInsets.only(bottom: 12),
                                child: Column(
                                  crossAxisAlignment: isUser ? CrossAxisAlignment.end : CrossAxisAlignment.start,
                                  children: [
                                    Text(
                                      sender,
                                      style: TextStyle(
                                        fontSize: 13,
                                        fontWeight: FontWeight.w600,
                                        color: isUser ? p.gold : p.muted,
                                      ),
                                    ),
                                    const SizedBox(height: 4),
                                    Container(
                                      padding: const EdgeInsets.all(10),
                                      decoration: BoxDecoration(
                                        color: isUser ? p.elevated : p.surface,
                                        border: Border.all(color: p.borderStrong, width: 1),
                                        borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
                                      ),
                                      child: IndustrialMarkdownView(
                                        data: text,
                                        copyCodeLabel: c.copyCode,
                                        copiedLabel: c.copied,
                                      ),
                                    ),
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
          Container(
            decoration: BoxDecoration(
              color: p.rail,
              border: Border(top: BorderSide(color: p.border, width: 1)),
            ),
            child: SafeArea(
              top: false,
              minimum: const EdgeInsets.fromLTRB(10, 8, 10, 8),
              child: Row(
                children: [
                  Expanded(
                    child: TextField(
                      controller: _inputCtrl,
                      minLines: 1,
                      maxLines: 4,
                      decoration: InputDecoration(hintText: c.sendPlaceholder),
                    ),
                  ),
                  const SizedBox(width: 8),
                  SizedBox(
                    height: 40,
                    width: 44,
                    child: ElevatedButton(
                      style: ElevatedButton.styleFrom(padding: EdgeInsets.zero),
                      onPressed: _sending ? null : _send,
                      child: Icon(LucideIcons.arrowUp, size: 18, color: p.goldFg),
                    ),
                  ),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }
}
