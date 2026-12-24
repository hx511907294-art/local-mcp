import 'package:material_ui/material_ui.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:localmcp_mobile/l10n/app_copy.dart';
import 'package:localmcp_mobile/models/device_profile.dart';
import 'package:localmcp_mobile/models/session_models.dart';
import 'package:localmcp_mobile/screens/chat/session_detail_screen.dart';
import 'package:localmcp_mobile/screens/home_shell_screen.dart';
import 'package:localmcp_mobile/state/app_controller.dart';
import 'package:localmcp_mobile/theme/lmcp_theme.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  group('EndpointPolicy security allowlist & parsing', () {
    test('rejects cleartext HTTP for public domains, allows loopback & RFC1918 LAN', () {
      expect(EndpointPolicy.normalizeOrigin('http://example.com'), isNull);
      expect(EndpointPolicy.normalizeOrigin('https://demo.localmcp.net/remote/chat'), 'https://demo.localmcp.net');
      expect(EndpointPolicy.normalizeOrigin('http://127.0.0.1:24892'), 'http://127.0.0.1:24892');
      expect(EndpointPolicy.normalizeOrigin('http://10.0.2.2:18488'), 'http://10.0.2.2:18488');
      expect(EndpointPolicy.normalizeOrigin('http://192.168.1.50:24892'), 'http://192.168.1.50:24892');
    });

    test('enforces WebView allowlist strictly (trusted origin + tailscale/cloudflare)', () {
      const trusted = 'https://mcp.localmcp.net';
      expect(EndpointPolicy.isAllowedWorkspaceWebViewUrl('https://mcp.localmcp.net/remote/chat', trusted), isTrue);
      expect(EndpointPolicy.isAllowedWorkspaceWebViewUrl('https://dash.cloudflare.com/login', trusted), isTrue);
      expect(EndpointPolicy.isAllowedWorkspaceWebViewUrl('https://login.tailscale.com/admin', trusted), isTrue);
      expect(EndpointPolicy.isAllowedWorkspaceWebViewUrl('https://evil.example.com/', trusted), isFalse);
      expect(EndpointPolicy.isAllowedWorkspaceWebViewUrl('http://dash.cloudflare.com/', trusted), isFalse);
    });

    test('parses localmcp:// deep link and URL fragment keys cleanly', () {
      final deep = EndpointPolicy.parsePairInput(
        'localmcp://connect?origin=http://127.0.0.1:24892&key=abc123&deviceId=dev1',
      );
      expect(deep.origin, 'http://127.0.0.1:24892');
      expect(deep.secretOrToken, 'abc123');
      expect(deep.deviceId, 'dev1');

      final frag = EndpointPolicy.parsePairInput('https://demo.localmcp.net/remote/chat#k=xyz987');
      expect(frag.origin, 'https://demo.localmcp.net');
      expect(frag.secretOrToken, 'xyz987');
    });
  });

  group('AppCopy 9-locale resolution', () {
    test('resolves all 9 locales and Traditional Chinese fallback correctly', () {
      expect(AppCopy.supportedLocales.length, 9);
      expect(AppCopy.resolveLocaleCode('zh-Hant'), 'zh-Hant');
      expect(AppCopy.resolveLocaleCode('auto', const Locale('zh', 'TW')), 'zh-Hant');
      expect(AppCopy.resolveLocaleCode('auto', const Locale('ja')), 'ja');
      expect(AppCopy.resolveLocaleCode('auto', const Locale('de')), 'de');
      expect(AppCopy.resolveLocaleCode('auto', const Locale('sv')), 'en');
    });
  });

  testWidgets('60-session list -> 40-turn detail -> back navigation & 4-tab switch renders cleanly', (tester) async {
    SharedPreferences.setMockInitialValues(<String, Object>{});
    final controller = AppController();
    addTearDown(controller.dispose);

    final sessions = List<SessionSummary>.generate(
      60,
      (i) => SessionSummary(
        id: 'antigravity:sess-$i',
        engine: 'antigravity',
        sessionId: 'sess-$i',
        title: 'Task #${i + 1} Mobile Fluency Bench',
        status: i == 0 ? 'running' : 'ready',
        preview: 'Summary preview for task #${i + 1}',
        cwd: '/repo',
        projectKey: 'proj-${i % 4}',
        projectName: 'Project ${(i % 4) + 1}',
        updatedAt: DateTime.now().toIso8601String(),
        canReply: true,
        canStop: i == 0,
        queuedCount: 0,
        pinned: false,
        archived: false,
        runningSubagentCount: 0,
      ),
    );

    final turns = List<TimelineItem>.generate(
      80,
      (i) => TimelineItem(
        kind: i.isEven ? 'user' : 'assistant',
        seq: i + 1,
        text: i.isEven
            ? 'Turn ${i ~/ 2 + 1}: Check transition latency'
            : '### Turn ${i ~/ 2 + 1}\n\n```dart\nfinal fps = 120;\n```\n\n| Metric | Value |\n| --- | --- |\n| P50 | 6ms |',
        time: DateTime.now().toIso8601String(),
        isStageReply: false,
        active: false,
        settled: true,
        hasFinalOutput: true,
        unrecoveredError: false,
        count: 0,
        thinkingCount: 0,
        durationMs: 0,
        steps: const <ToolStep>[],
        toEngine: '',
        toModel: '',
        optimistic: false,
        optimisticError: '',
      ),
    );

    controller.authenticated.value = true;
    controller.initialized.value = true;
    controller.sessionsState.value = SessionsViewState(
      serverName: 'BenchHost',
      sessions: sessions,
    );
    controller.activeDetail.value = SessionDetail(
      id: 'antigravity:sess-0',
      engine: 'antigravity',
      sessionId: 'sess-0',
      title: 'Task #1 Mobile Fluency Bench',
      status: 'ready',
      cwd: '/repo',
      version: 'v1',
      canReply: true,
      canStop: false,
      queuedCount: 0,
      totalTurns: turns.length,
      oldestSeq: 1,
      newestSeq: turns.length,
      hasOlder: false,
      lastError: '',
      timeline: turns,
    );

    await tester.pumpWidget(
      MaterialApp(
        theme: LmcpTheme.build(LmcpPalette.zenith),
        home: HomeShellScreen(controller: controller),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('Task #1 Mobile Fluency Bench'), findsOneWidget);

    // Open heavy 40-turn session detail
    await tester.tap(find.text('Task #1 Mobile Fluency Bench'));
    await tester.pumpAndSettle();
    expect(find.byType(SessionDetailScreen), findsOneWidget);

    // Navigate back to list
    await tester.tap(find.byTooltip('返回'));
    await tester.pumpAndSettle();
    expect(find.byType(SessionDetailScreen), findsNothing);
    expect(find.text('Task #1 Mobile Fluency Bench'), findsOneWidget);

    // Switch through all 4 tabs cleanly
    controller.activeTabIndex.value = 1;
    await tester.pump();
    controller.activeTabIndex.value = 2;
    await tester.pump();
    controller.activeTabIndex.value = 3;
    await tester.pump();
    controller.activeTabIndex.value = 0;
    await tester.pump();
  });
}
