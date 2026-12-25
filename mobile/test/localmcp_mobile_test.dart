import 'dart:convert';

import 'package:localmcp_mobile/l10n/app_copy.dart';
import 'package:localmcp_mobile/models/device_profile.dart';
import 'package:localmcp_mobile/models/session_models.dart';
import 'package:localmcp_mobile/screens/chat/bot_chat_screen.dart';
import 'package:localmcp_mobile/screens/chat/session_detail_screen.dart';
import 'package:localmcp_mobile/screens/home_shell_screen.dart';
import 'package:localmcp_mobile/screens/tabs/contacts_tab.dart';
import 'package:localmcp_mobile/services/api_client.dart';
import 'package:localmcp_mobile/services/device_store.dart';
import 'package:localmcp_mobile/services/media_pipeline.dart';
import 'package:localmcp_mobile/services/native_host.dart';
import 'package:localmcp_mobile/state/app_controller.dart';
import 'package:localmcp_mobile/theme/lmcp_theme.dart';
import 'package:localmcp_mobile/widgets/process_group_card.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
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

  group('MediaPipeline & Isolate decode', () {
    test('selects adaptive weak-net chunk size and concurrency', () {
      expect(MediaPipeline.pickChunkSize(weakNet: false), 2 * 1024 * 1024);
      expect(MediaPipeline.pickChunkSize(weakNet: true), 512 * 1024);
      expect(MediaPipeline.pickChunkConcurrency(weakNet: false), 2);
      expect(MediaPipeline.pickChunkConcurrency(weakNet: true), 1);
    });

    test('formats compression ratio accurately and classifies file types', () {
      const att = PendingAttachment(
        id: '1',
        name: 'photo.png',
        kind: AttachmentKind.image,
        localPath: '/tmp/photo.webp',
        originalBytes: 5 * 1024 * 1024,
        finalBytes: 512 * 1024,
        compressed: true,
      );
      expect(att.ratioLabel, '5.0MB → 512KB (-90%)');
      expect(MediaPipeline.classifyPath('/a/b/clip.mp4'), AttachmentKind.video);
      expect(MediaPipeline.classifyPath('/a/b/report.PDF'), AttachmentKind.pdf);
      expect(MediaPipeline.classifyPath('/a/b/img.webp'), AttachmentKind.image);
    });

    test('decodes large (> 16 KB) session detail JSON cleanly off-thread via Isolate', () async {
      final timeline = List<Map<String, dynamic>>.generate(
        20,
        (i) => <String, dynamic>{
          'kind': 'assistant',
          'seq': i + 1,
          'text': 'Line $i ' * 180,
          'time': DateTime.now().toIso8601String(),
        },
      );
      final raw = jsonEncode(<String, dynamic>{
        'session': <String, dynamic>{
          'id': 'antigravity:big',
          'engine': 'antigravity',
          'sessionId': 'big',
          'title': 'Big Session',
          'status': 'ready',
          'timeline': timeline,
        },
      });
      expect(raw.length > LocalMcpApiClient.isolateDecodeThresholdBytes, isTrue);
      final detail = await LocalMcpApiClient.decodeSessionDetailOffThread(raw);
      expect(detail.timeline.length, 20);
      expect(detail.title, 'Big Session');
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

  testWidgets('ProcessGroupCard caps giant tool groups at 20 steps until expanded', (tester) async {
    final steps = List<ToolStep>.generate(
      45,
      (i) => ToolStep(
        stepId: 's$i',
        stepKind: 'tool',
        variant: 'read',
        toolName: 'read_file',
        target: 'file_$i.js',
        preview: '',
        text: '',
        status: 'done',
        hasDetail: false,
        addedLines: null,
        removedLines: null,
        exitCode: null,
      ),
    );
    final item = TimelineItem(
      kind: 'process_group',
      seq: 1,
      text: '',
      time: '',
      isStageReply: false,
      active: true,
      settled: false,
      hasFinalOutput: false,
      unrecoveredError: false,
      count: steps.length,
      thinkingCount: 0,
      durationMs: 1200,
      steps: steps,
      toEngine: '',
      toModel: '',
      optimistic: false,
      optimisticError: '',
    );

    await tester.pumpWidget(
      MaterialApp(
        theme: LmcpTheme.build(LmcpPalette.zenith),
        home: Scaffold(body: SingleChildScrollView(child: ProcessGroupCard(item: item, copy: AppCopy.empty()))),
      ),
    );
    expect(find.text('+25 项更早操作（点击展开）'), findsOneWidget);
    await tester.tap(find.text('+25 项更早操作（点击展开）'));
    await tester.pump();
    expect(find.text('+25 项更早操作（点击展开）'), findsNothing);
    expect(find.textContaining('file_0.js'), findsOneWidget);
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

    await tester.tap(find.text('Task #1 Mobile Fluency Bench'));
    await tester.pumpAndSettle();
    expect(find.byType(SessionDetailScreen), findsOneWidget);

    await tester.tap(find.byTooltip('返回'));
    await tester.pumpAndSettle();
    expect(find.byType(SessionDetailScreen), findsNothing);
    expect(find.text('Task #1 Mobile Fluency Bench'), findsOneWidget);

    controller.activeTabIndex.value = 1;
    await tester.pump();
    controller.activeTabIndex.value = 2;
    await tester.pump();
    controller.activeTabIndex.value = 3;
    await tester.pump();
    controller.activeTabIndex.value = 0;
    await tester.pump();
  });

  testWidgets('pendingNavigationSession pushes SessionDetailScreen automatically', (tester) async {
    SharedPreferences.setMockInitialValues(<String, Object>{});
    final controller = AppController();
    addTearDown(controller.dispose);

    controller.authenticated.value = true;
    controller.initialized.value = true;
    controller.sessionsState.value = const SessionsViewState(serverName: 'DeepLinkHost');

    await tester.pumpWidget(
      MaterialApp(
        theme: LmcpTheme.build(LmcpPalette.zenith),
        home: HomeShellScreen(controller: controller),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.byType(SessionDetailScreen), findsNothing);

    controller.pendingNavigationSession.value = const SessionSummary(
      id: 'antigravity:dl-1',
      engine: 'antigravity',
      sessionId: 'dl-1',
      title: 'Deep Link Target',
      status: 'idle',
      preview: '',
      cwd: '',
      projectKey: '__ungrouped__',
      projectName: '',
      updatedAt: '',
      canReply: true,
      canStop: false,
      queuedCount: 0,
      pinned: false,
      archived: false,
      runningSubagentCount: 0,
    );
    await tester.pumpAndSettle();

    expect(find.byType(SessionDetailScreen), findsOneWidget);
    expect(controller.pendingNavigationSession.value, isNull);
    expect(find.text('Deep Link Target'), findsOneWidget);

    await tester.tap(find.byTooltip('返回'));
    await tester.pumpAndSettle();
    expect(find.byType(SessionDetailScreen), findsNothing);
  });

  group('Milestone 2 native host models & SecureDeviceStore migration', () {
    test('parses PhoneNodeStatus, NearbyLanPeer, and AppUpdateState safely', () {
      final node = PhoneNodeStatus.parseJson(jsonEncode(<String, dynamic>{
        'running': true,
        'enabled': true,
        'paused': false,
        'tunnelMode': 'cloudflare_auth',
        'permission': 'readwrite',
        'cfAuthorized': true,
        'cfHostname': 'pad.localmcp.net',
        'accessibility': true,
        'storageGranted': true,
      }));
      expect(node.running, isTrue);
      expect(node.tunnelMode, 'cloudflare_auth');
      expect(node.permission, 'readwrite');
      expect(node.cfHostname, 'pad.localmcp.net');
      expect(node.accessibility, isTrue);
      expect(node.sensitiveGuardEnabled, isTrue);
      expect(node.showOverlayEnabled, isTrue);
      expect(node.passwordGuardEnabled, isTrue);

      final nodeOff = PhoneNodeStatus.parseJson(jsonEncode(<String, dynamic>{
        'sensitiveGuardEnabled': false,
        'showOverlayEnabled': false,
        'passwordGuardEnabled': false,
      }));
      expect(nodeOff.sensitiveGuardEnabled, isFalse);
      expect(nodeOff.showOverlayEnabled, isFalse);
      expect(nodeOff.passwordGuardEnabled, isFalse);

      final peers = NearbyLanPeer.parseList(jsonEncode(<Map<String, dynamic>>[
        <String, dynamic>{
          'deviceId': 'win_abc',
          'displayName': 'Tong Workstation',
          'address': '192.168.1.20',
          'httpPort': 24892,
          'lanUrl': 'http://192.168.1.20:24892',
        },
      ]));
      expect(peers.length, 1);
      expect(peers.first.preferredEndpoint, 'http://192.168.1.20:24892');

      final upd = AppUpdateState.parseJson(jsonEncode(<String, dynamic>{
        'status': 'available',
        'latestVersionName': '0.3.2-preview',
        'progress': 0,
      }));
      expect(upd.hasUpdate, isTrue);
      expect(upd.latestVersionName, '0.3.2-preview');
    });

    test('parses legacy SecureDeviceStore records and preserves peerToken on round-trip', () {
      final raw = jsonEncode(<Map<String, dynamic>>[
        <String, dynamic>{
          'deviceId': 'win_legacy_01',
          'alias': 'Office PC',
          'origin': 'https://office.localmcp.net',
          'publicUrl': 'https://office.localmcp.net',
          'lanCandidates': <String>['http://192.168.1.9:24892'],
          'token': 'tok-123',
          'peerToken': 'ptok-456',
          'lastActiveAt': 1700000000000,
        },
      ]);
      final list = DeviceStore.parseNativeDevicesJson(raw);
      expect(list.length, 1);
      final rec = list.first;
      expect(rec.deviceId, 'win_legacy_01');
      expect(rec.peerToken, 'ptok-456');
      expect(rec.lanCandidates, <String>['http://192.168.1.9:24892']);
      final back = rec.toNativeRecordJson();
      expect(back['deviceId'], 'win_legacy_01');
      expect(back['peerToken'], 'ptok-456');
      expect(back['publicUrl'], 'https://office.localmcp.net');
    });
  });

  group('Bot chat entry & external Bot model', () {
    test('BotInfo.fromJson parses external and bound/unbound local bots', () {
      final ext = BotInfo.fromJson(<String, dynamic>{
        'botId': 'ext-1',
        'name': 'Remote Helper',
        'runtimeKind': 'external',
        'source': 'Webhook Bot',
        'avatarState': 'waiting',
        'enabled': true,
      });
      expect(ext.isExternal, isTrue);
      expect(ext.hasBoundSession, isFalse);
      expect(ext.source, 'Webhook Bot');
      expect(ext.dotStatus, 'waiting');

      final localBound = BotInfo.fromJson(<String, dynamic>{
        'botId': 'loc-1',
        'name': 'Coder Bot',
        'defaultEngine': 'codex',
        'avatarState': 'idle',
        'runtime': <String, dynamic>{'engine': 'codex', 'sessionId': 'sess-9'},
      });
      expect(localBound.isExternal, isFalse);
      expect(localBound.hasBoundSession, isTrue);
      expect(localBound.effectiveEngine, 'codex');
      expect(localBound.dotStatus, 'online');

      final disabled = BotInfo.fromJson(<String, dynamic>{
        'botId': 'loc-2',
        'name': 'Off Bot',
        'defaultEngine': 'claude',
        'enabled': false,
      });
      expect(disabled.dotStatus, 'offline');
    });

    testWidgets('ContactsTab Bot card and Chat button invoke onOpenBotChat', (tester) async {
      SharedPreferences.setMockInitialValues(<String, Object>{});
      final controller = AppController();
      addTearDown(controller.dispose);
      final opened = <BotInfo>[];
      const extBot = BotInfo(
        botId: 'ext-1',
        name: 'External Demo',
        description: '',
        engine: '',
        sessionId: '',
        runtimeKind: 'external',
        defaultCwd: '',
        source: 'Demo Cloud',
        avatarState: 'waiting',
      );
      controller.contactsState.value = const ContactsViewState(bots: <BotInfo>[extBot]);

      await tester.pumpWidget(
        MaterialApp(
          theme: LmcpTheme.build(LmcpPalette.zenith),
          home: Scaffold(
            body: ContactsTab(
              controller: controller,
              onOpenBotChat: opened.add,
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();

      await tester.tap(find.text('External Demo'));
      await tester.pump();
      expect(opened.length, 1);
      expect(opened.first.botId, 'ext-1');

      await tester.tap(find.text('Chat'));
      await tester.pump();
      expect(opened.length, 2);
    });

    testWidgets('BotChatScreen renders unbound local Bot and disables input when bot disabled', (tester) async {
      SharedPreferences.setMockInitialValues(<String, Object>{});
      final controller = AppController();
      addTearDown(controller.dispose);
      const localBot = BotInfo(
        botId: 'loc-disabled',
        name: 'Paused Bot',
        description: 'Ready when enabled',
        engine: '',
        defaultEngine: 'codex',
        sessionId: '',
        runtimeKind: 'local',
        defaultCwd: '',
        enabled: false,
      );

      await tester.pumpWidget(
        MaterialApp(
          theme: LmcpTheme.build(LmcpPalette.zenith),
          home: BotChatScreen(controller: controller, bot: localBot),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('Paused Bot'), findsWidgets);
      expect(find.text('Ready when enabled'), findsOneWidget);
      final field = tester.widget<TextField>(find.byType(TextField));
      expect(field.enabled, isFalse);
    });
  });
}
