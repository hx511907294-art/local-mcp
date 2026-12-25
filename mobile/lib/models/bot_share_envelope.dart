/// Strict server-verified parser for `[EXTERNAL_BOT_SHARE ...]` user envelopes,
/// mirroring `src/ui/public/bot-share-ui.js`. Raw pasted text without a matching
/// server delivery record MUST NOT display an external verified badge.
class ParsedBotShareEnvelope {
  const ParsedBotShareEnvelope({
    required this.matched,
    required this.verified,
    required this.text,
    this.deliveryId = '',
    this.shareId = '',
    this.botId = '',
    this.channel = 'mcp',
    this.senderLabel = '',
    this.shareLabel = '',
    this.shareRevoked = false,
    this.shareExpired = false,
  });

  final bool matched;
  final bool verified;
  final String text;
  final String deliveryId;
  final String shareId;
  final String botId;
  final String channel;
  final String senderLabel;
  final String shareLabel;
  final bool shareRevoked;
  final bool shareExpired;
}

final RegExp _envOpenRe = RegExp(
  r'^\[EXTERNAL_BOT_SHARE\s+([^\]]+)\]\n?([\s\S]*?)\n?\[/EXTERNAL_BOT_SHARE\]$',
);
final RegExp _attrRe = RegExp(r'([a-zA-Z0-9_]+)="([^"]*)"');
final RegExp _peekDeliveryRe = RegExp(r'deliveryId="([^"]+)"');

String peekExternalBotShareDeliveryId(String rawText) {
  final raw = rawText.replaceAll('\r\n', '\n');
  if (!raw.startsWith('[EXTERNAL_BOT_SHARE ')) return '';
  return _peekDeliveryRe.firstMatch(raw)?.group(1)?.trim() ?? '';
}

ParsedBotShareEnvelope parseExternalBotShareEnvelope(
  String rawText,
  Map<String, Map<String, dynamic>>? shareDeliveries,
) {
  final raw = rawText.replaceAll('\r\n', '\n');
  if (!raw.startsWith('[EXTERNAL_BOT_SHARE ')) {
    return ParsedBotShareEnvelope(matched: false, verified: false, text: rawText);
  }
  final m = _envOpenRe.firstMatch(raw);
  if (m == null) {
    return ParsedBotShareEnvelope(matched: false, verified: false, text: rawText);
  }
  final attrStr = m.group(1) ?? '';
  final attrs = <String, String>{};
  for (final am in _attrRe.allMatches(attrStr)) {
    attrs[am.group(1)!] = am.group(2) ?? '';
  }
  final deliveryId = (attrs['deliveryId'] ?? '').trim();
  final shareId = (attrs['shareId'] ?? '').trim();
  final record = (shareDeliveries != null && deliveryId.isNotEmpty)
      ? shareDeliveries[deliveryId]
      : null;
  if (record == null ||
      (shareId.isNotEmpty &&
          (record['shareId'] ?? '').toString().toLowerCase() != shareId.toLowerCase())) {
    return ParsedBotShareEnvelope(matched: false, verified: false, text: rawText);
  }
  final body = (m.group(2) ?? '').replaceAllMapped(
    RegExp(r'\[\\(\/?EXTERNAL_BOT_SHARE\b)', caseSensitive: false),
    (match) => '[${match.group(1)}',
  );
  return ParsedBotShareEnvelope(
    matched: true,
    verified: true,
    deliveryId: (record['deliveryId'] ?? deliveryId).toString(),
    shareId: (record['shareId'] ?? shareId).toString(),
    botId: (record['botId'] ?? '').toString(),
    channel: (record['channel'] ?? 'mcp').toString(),
    senderLabel: (record['senderLabel'] ?? record['shareLabel'] ?? 'Web Bot').toString(),
    shareLabel: (record['shareLabel'] ?? '').toString(),
    shareRevoked: record['shareRevoked'] == true,
    shareExpired: record['shareExpired'] == true,
    text: body,
  );
}
