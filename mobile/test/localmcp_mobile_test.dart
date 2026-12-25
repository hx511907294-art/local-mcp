import 'dart:async';
import 'dart:convert';

import 'package:localmcp_mobile/l10n/app_copy.dart';
import 'package:localmcp_mobile/models/bot_share_envelope.dart';
import 'package:localmcp_mobile/models/device_profile.dart';
import 'package:localmcp_mobile/models/session_models.dart';
import 'package:localmcp_mobile/screens/chat/native_file_preview_sheet.dart';
import 'package:localmcp_mobile/screens/chat/session_detail_screen.dart';
import 'package:localmcp_mobile/screens/home_shell_screen.dart';
import 'package:localmcp_mobile/services/api_client.dart';
import 'package:localmcp_mobile/services/device_store.dart';
import 'package:localmcp_mobile/services/live_transport.dart';
import 'package:localmcp_mobile/services/media_pipeline.dart';
import 'package:localmcp_mobile/services/native_host.dart';
import 'package:localmcp_mobile/state/app_controller.dart';
import 'package:localmcp_mobile/theme/lmcp_theme.dart';
import 'package:localmcp_mobile/widgets/industrial_markdown.dart';
import 'package:localmcp_mobile/widgets/process_group_card.dart';
import 'package:localmcp_mobile/widgets/session_action_sheet.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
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
      active: false,
      settled: true,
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
    await tester.tap(find.text('展开'));
    await tester.pump();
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

  group('Batch 1 backend contract, send resilience & multi-device isolation', () {
    test('createPublicShare hits POST /api/ui/shares (never /public-shares)', () async {
      Uri? hitUri;
      Map<String, dynamic>? hitBody;
      final client = LocalMcpApiClient(
        httpClient: MockClient((req) async {
          hitUri = req.url;
          hitBody = jsonDecode(req.body) as Map<String, dynamic>;
          return http.Response(
            jsonEncode(<String, dynamic>{
              'ok': true,
              'share': <String, dynamic>{'shareId': 'sh1', 'url': 'https://demo.localmcp.net/s/sh1'},
            }),
            200,
            headers: const <String, String>{'content-type': 'application/json'},
          );
        }),
      );
      client.configure(baseUrl: 'https://demo.localmcp.net', token: 'tok');
      final res = await client.createPublicShare('antigravity:abc');
      expect(res.ok, isTrue);
      expect(hitUri?.path, '/api/ui/shares');
      expect(hitBody?['sessionId'], 'antigravity:abc');
      expect(hitBody?['mode'], 'snapshot');
      expect(hitBody?['ttlKey'], '7d');
    });

    test('queue steer & remove send entryId (never itemId) and answerQuestion sends freeText', () async {
      final calls = <(String, Map<String, dynamic>)>[];
      final client = LocalMcpApiClient(
        httpClient: MockClient((req) async {
          calls.add((req.url.path, jsonDecode(req.body) as Map<String, dynamic>));
          return http.Response(
            jsonEncode(<String, dynamic>{'ok': true, 'queuedCount': 0, 'queuedItems': <dynamic>[]}),
            200,
            headers: const <String, String>{'content-type': 'application/json'},
          );
        }),
      );
      client.configure(baseUrl: 'http://127.0.0.1:35195', token: 'tok');
      await client.steerQueuedMessage('antigravity:s1', 'entry-42');
      await client.removeQueuedMessage('antigravity:s1', 'entry-43');
      await client.answerQuestion('q-9', selectedOptions: const <String>['optA'], freeText: 'go ahead');

      expect(calls[0].$1, '/api/ui/sessions/queue/steer');
      expect(calls[0].$2['entryId'], 'entry-42');
      expect(calls[0].$2.containsKey('itemId'), isFalse);

      expect(calls[1].$1, '/api/ui/sessions/queue/remove');
      expect(calls[1].$2['entryId'], 'entry-43');
      expect(calls[1].$2.containsKey('itemId'), isFalse);

      expect(calls[2].$1, '/api/ui/questions/q-9/answer');
      expect(calls[2].$2['freeText'], 'go ahead');
      expect(calls[2].$2.containsKey('answerText'), isFalse);
    });

    test('fetchSessions uses repeated project query params (splitComma: false) and omits archived/device', () async {
      Uri? hitUri;
      final client = LocalMcpApiClient(
        httpClient: MockClient((req) async {
          hitUri = req.url;
          return http.Response(
            jsonEncode(<String, dynamic>{'ok': true, 'sessions': <dynamic>[]}),
            200,
            headers: const <String, String>{'content-type': 'application/json'},
          );
        }),
      );
      client.configure(baseUrl: 'http://127.0.0.1:35195', token: 'tok');
      await client.fetchSessions(
        view: 'recent',
        search: 'flutter',
        projects: const <String>['C:\\proj,a', 'C:\\proj b'],
      );
      expect(hitUri?.queryParametersAll['project'], const <String>['C:\\proj,a', 'C:\\proj b']);
      expect(hitUri?.queryParameters.containsKey('device'), isFalse);
      expect(hitUri?.queryParameters.containsKey('archived'), isFalse);
    });

    test('SessionDetail.copyWith clears nullable pendingPermission and pendingQuestion explicitly', () {
      const detail = SessionDetail(
        id: 'antigravity:1',
        engine: 'antigravity',
        sessionId: '1',
        title: 'Test',
        status: 'waiting',
        cwd: '/repo',
        version: 'v1',
        canReply: true,
        canStop: true,
        queuedCount: 0,
        totalTurns: 1,
        oldestSeq: 1,
        newestSeq: 1,
        hasOlder: false,
        lastError: '',
        timeline: <TimelineItem>[],
        pendingPermission: <String, dynamic>{'requestId': 'r1'},
        pendingQuestion: <String, dynamic>{'id': 'q1'},
      );
      final kept = detail.copyWith(title: 'Renamed');
      expect(kept.pendingPermission?['requestId'], 'r1');
      expect(kept.pendingQuestion?['id'], 'q1');

      final cleared = detail.copyWith(pendingPermission: null, pendingQuestion: null);
      expect(cleared.pendingPermission, isNull);
      expect(cleared.pendingQuestion, isNull);
    });

    test('send failure keeps draft, preserves failed bubble across deltas, and retries with same clientMsgId', () async {
      final seenIds = <String>[];
      var failFirst = true;
      final api = LocalMcpApiClient(
        httpClient: MockClient((req) async {
          if (req.url.path == '/api/ui/sessions/send') {
            final body = jsonDecode(req.body) as Map<String, dynamic>;
            seenIds.add((body['clientMsgId'] ?? '').toString());
            if (failFirst) {
              failFirst = false;
              return http.Response(jsonEncode(<String, dynamic>{'ok': false, 'error': 'offline'}), 503);
            }
            return http.Response(jsonEncode(<String, dynamic>{'ok': true}), 200);
          }
          return http.Response(
            jsonEncode(<String, dynamic>{
              'ok': true,
              'session': <String, dynamic>{
                'id': 'antigravity:s1',
                'engine': 'antigravity',
                'sessionId': 's1',
                'title': 'Live',
                'status': 'ready',
                'timeline': <dynamic>[],
              },
            }),
            200,
          );
        }),
      );
      api.configure(baseUrl: 'http://127.0.0.1:35195', token: 'tok');
      final controller = AppController(api: api);
      addTearDown(controller.dispose);
      controller.setDraftForSession('antigravity:s1', 'Keep this draft');
      controller.activeDetail.value = const SessionDetail(
        id: 'antigravity:s1',
        engine: 'antigravity',
        sessionId: 's1',
        title: 'Live',
        status: 'ready',
        cwd: '/repo',
        version: 'v1',
        canReply: true,
        canStop: false,
        queuedCount: 0,
        totalTurns: 0,
        oldestSeq: 0,
        newestSeq: 0,
        hasOlder: false,
        lastError: '',
        timeline: <TimelineItem>[],
      );

      final err = await controller.sendPrompt('Keep this draft');
      expect(err, 'offline');
      expect(controller.draftForSession('antigravity:s1'), 'Keep this draft');
      final failedBubble = controller.activeDetail.value!.timeline.single;
      expect(failedBubble.optimistic, isTrue);
      expect(failedBubble.optimisticError, 'offline');
      expect(failedBubble.clientMsgId.isNotEmpty, isTrue);

      final retryErr = await controller.sendPrompt(
        failedBubble.text,
        reuseClientMsgId: failedBubble.clientMsgId,
      );
      expect(retryErr, isNull);
      expect(seenIds.length, 2);
      expect(seenIds[1], seenIds[0]);
    });

    test('activateDevice clears previous device models, quota, skills, tempFiles, and bots', () async {
      SharedPreferences.setMockInitialValues(<String, Object>{});
      final api = LocalMcpApiClient(
        httpClient: MockClient((req) async => http.Response(jsonEncode(<String, dynamic>{'ok': true}), 200)),
      );
      final controller = AppController(api: api);
      addTearDown(controller.dispose);
      await controller.store.init();

      controller.modelsByEngine.value = const <String, List<ModelOption>>{
        'antigravity': <ModelOption>[ModelOption(id: 'm1', label: 'M1')],
      };
      controller.quotaSnapshot.value = const <String, dynamic>{'engines': <dynamic>[]};
      controller.skillsList.value = const <SkillItem>[SkillItem(name: 'sk1', description: 'd')];
      controller.tempFiles.value = const <Map<String, dynamic>>[<String, dynamic>{'id': 'f1'}];
      controller.contactsState.value = const ContactsViewState(
        bots: <BotInfo>[
          BotInfo(botId: 'b1', name: 'Bot1', description: '', engine: 'codex', sessionId: '', runtimeKind: '', defaultCwd: ''),
        ],
      );

      await controller.activateDevice(
        const DeviceProfile(id: 'devB', origin: 'http://127.0.0.1:35199', alias: 'PC-B', token: 'tok-b'),
      );
      expect(controller.modelsByEngine.value, isEmpty);
      expect(controller.quotaSnapshot.value, isEmpty);
      expect(controller.skillsList.value, isEmpty);
      expect(controller.tempFiles.value, isEmpty);
      expect(controller.contactsState.value.bots, isEmpty);
    });

    test('computeEngineQuotaFraction uses real backend bucket percentages', () {
      expect(computeEngineQuotaFraction(const <String, dynamic>{}, 'antigravity'), isNull);
      final frac = computeEngineQuotaFraction(<String, dynamic>{
        'engines': <Map<String, dynamic>>[
          <String, dynamic>{
            'engine': 'antigravity',
            'groups': <Map<String, dynamic>>[
              <String, dynamic>{
                'name': 'Gemini Models',
                'buckets': <Map<String, dynamic>>[
                  <String, dynamic>{'window': 'weekly', 'remainingPercent': 41},
                  <String, dynamic>{'window': '5h', 'remainingPercent': 95},
                ],
              },
            ],
          },
        ],
      }, 'antigravity');
      expect(frac, closeTo(0.41, 0.001));
    });

    testWidgets('ProcessGroupCard caps active groups at latest 6 steps until expanded', (tester) async {
      final steps = List<ToolStep>.generate(
        10,
        (i) => ToolStep(
          stepId: 'a$i',
          stepKind: 'tool',
          variant: 'run',
          toolName: 'run_command',
          target: 'cmd_$i',
          preview: '',
          text: '',
          status: i == 9 ? 'running' : 'done',
          hasDetail: false,
          addedLines: null,
          removedLines: null,
          exitCode: null,
        ),
      );
      final item = TimelineItem(
        kind: 'process_group',
        seq: 2,
        text: '',
        time: '',
        isStageReply: false,
        active: true,
        settled: false,
        hasFinalOutput: false,
        unrecoveredError: false,
        count: 10,
        thinkingCount: 0,
        durationMs: 500,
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
      expect(find.text('+4 项更早操作（点击展开）'), findsOneWidget);
    });

    test('normal send 200 removes optimistic bubble with zero duplicate when server omits clientMsgId', () async {
      final api = LocalMcpApiClient(
        httpClient: MockClient((req) async {
          if (req.url.path == '/api/ui/sessions/send') {
            return http.Response(jsonEncode(<String, dynamic>{'ok': true}), 200);
          }
          return http.Response(
            jsonEncode(<String, dynamic>{
              'ok': true,
              'session': <String, dynamic>{
                'id': 'antigravity:s1',
                'engine': 'antigravity',
                'sessionId': 's1',
                'title': 'Live',
                'status': 'ready',
                'newestSeq': 1,
                'timeline': <Map<String, dynamic>>[
                  <String, dynamic>{'kind': 'user', 'seq': 1, 'text': 'Hello parity'},
                ],
              },
            }),
            200,
          );
        }),
      );
      api.configure(baseUrl: 'http://127.0.0.1:35197', token: 'tok');
      final controller = AppController(api: api);
      addTearDown(controller.dispose);
      controller.activeDetail.value = const SessionDetail(
        id: 'antigravity:s1',
        engine: 'antigravity',
        sessionId: 's1',
        title: 'Live',
        status: 'ready',
        cwd: '/repo',
        version: 'v1',
        canReply: true,
        canStop: false,
        queuedCount: 0,
        totalTurns: 0,
        oldestSeq: 0,
        newestSeq: 0,
        hasOlder: false,
        lastError: '',
        timeline: <TimelineItem>[],
      );
      controller.setDraftForSession('antigravity:s1', 'Hello parity');
      final err = await controller.sendPrompt('Hello parity');
      expect(err, isNull);
      await Future<void>.delayed(const Duration(milliseconds: 20));
      final userItems = controller.activeDetail.value!.timeline.where((t) => t.kind == 'user').toList();
      expect(userItems.length, 1);
      expect(userItems.single.optimistic, isFalse);
      expect(userItems.single.text, 'Hello parity');
    });

    test('in-flight draft text and newly ready attachments survive prior sendPrompt 200 OK', () async {
      final sendGate = Completer<void>();
      final api = LocalMcpApiClient(
        httpClient: MockClient((req) async {
          if (req.url.path == '/api/ui/sessions/send') {
            await sendGate.future;
            return http.Response(jsonEncode(<String, dynamic>{'ok': true}), 200);
          }
          return http.Response(
            jsonEncode(<String, dynamic>{
              'ok': true,
              'session': <String, dynamic>{
                'id': 'antigravity:s2',
                'engine': 'antigravity',
                'sessionId': 's2',
                'title': 'Live',
                'status': 'ready',
                'timeline': <dynamic>[],
              },
            }),
            200,
          );
        }),
      );
      api.configure(baseUrl: 'http://127.0.0.1:35197', token: 'tok');
      final controller = AppController(api: api);
      addTearDown(controller.dispose);
      controller.activeDetail.value = const SessionDetail(
        id: 'antigravity:s2',
        engine: 'antigravity',
        sessionId: 's2',
        title: 'Live',
        status: 'ready',
        cwd: '/repo',
        version: 'v1',
        canReply: true,
        canStop: false,
        queuedCount: 0,
        totalTurns: 0,
        oldestSeq: 0,
        newestSeq: 0,
        hasOlder: false,
        lastError: '',
        timeline: <TimelineItem>[],
      );
      controller.setDraftForSession('antigravity:s2', 'First msg');
      final attNotifier = controller.attachmentsNotifierFor('antigravity:s2');
      controller.setAttachmentsForSession('antigravity:s2', const <PendingAttachment>[
        PendingAttachment(
          id: 'att1',
          name: 'first.png',
          kind: AttachmentKind.image,
          localPath: '/tmp/first.png',
          originalBytes: 100,
          stage: AttachmentStage.ready,
          serverAttachment: <String, dynamic>{'id': 'srv1', 'name': 'first.png'},
        ),
      ]);
      final fut = controller.sendPrompt('First msg');
      // User starts typing next message and adds another ready attachment while first send is in flight.
      controller.setDraftForSession('antigravity:s2', 'Second draft in flight');
      controller.setAttachmentsForSession('antigravity:s2', <PendingAttachment>[
        ...attNotifier.value,
        const PendingAttachment(
          id: 'att2',
          name: 'second.png',
          kind: AttachmentKind.image,
          localPath: '/tmp/second.png',
          originalBytes: 120,
          stage: AttachmentStage.ready,
          serverAttachment: <String, dynamic>{'id': 'srv2', 'name': 'second.png'},
        ),
      ]);
      sendGate.complete();
      final err = await fut;
      expect(err, isNull);
      expect(controller.draftForSession('antigravity:s2'), 'Second draft in flight');
      expect(attNotifier.value.length, 1);
      expect(attNotifier.value.single.id, 'att2');
    });

    test('EndpointPolicy same-origin and safe URL resolution block prefix bypass and pseudo-schemes', () {
      const origin = 'http://127.0.0.1:35197';
      expect(EndpointPolicy.isSameOrigin('http://127.0.0.1:35197/remote/chat', origin), isTrue);
      expect(EndpointPolicy.isSameOrigin('https://127.0.0.1.evil.com/remote/chat', origin), isFalse);
      expect(EndpointPolicy.isSameOrigin('http://127.0.0.1:35198/remote/chat', origin), isFalse);
      expect(EndpointPolicy.resolveSafeHttpUrl('javascript:alert(1)', origin), isNull);
      expect(EndpointPolicy.resolveSafeHttpUrl('file:///etc/passwd', origin), isNull);
      expect(EndpointPolicy.resolveSafeHttpUrl('//evil.com/x.png', origin), isNull);
      expect(
        EndpointPolicy.resolveSafeHttpUrl('/api/ui/attachments/file?id=1', origin),
        'http://127.0.0.1:35197/api/ui/attachments/file?id=1',
      );

      final api = LocalMcpApiClient();
      api.configure(baseUrl: origin, token: 'secret-tok', targetDeviceId: 'peer1');
      expect(api.mediaHeadersForUrl('http://127.0.0.1:35197/api/ui/attachments/file?id=1')['Authorization'], 'Bearer secret-tok');
      expect(api.mediaHeadersForUrl('https://cdn.evil.com/image.png'), isEmpty);
    });

    test('LiveTransport SSE 401 emits auth_revoked and stops immediately', () async {
      final events = <Map<String, dynamic>>[];
      final states = <LiveLinkState>[];
      var sseHits = 0;
      final transport = LiveTransport(
        onMessage: events.add,
        onStateChanged: states.add,
        onRttSample: (_) {},
        httpClientFactory: () => MockClient.streaming((req, _) async {
          sseHits += 1;
          return http.StreamedResponse(const Stream<List<int>>.empty(), 401);
        }),
      );
      addTearDown(transport.dispose);
      transport.start(baseUrl: 'http://127.0.0.1:1', token: 'expired', forceSse: true);
      await Future<void>.delayed(const Duration(milliseconds: 200));
      expect(events.any((e) => e['type'] == 'auth_revoked'), isTrue);
      expect(states.last, LiveLinkState.disconnected);
      final hitsAfterStop = sseHits;
      await Future<void>.delayed(const Duration(milliseconds: 800));
      expect(sseHits, hitsAfterStop);
    });

    test('handleLiveMessage top-level clientMsgIds clears matching optimistic bubble and pinSession rolls back activeDetail', () async {
      SharedPreferences.setMockInitialValues(<String, Object>{});
      final api = LocalMcpApiClient(
        httpClient: MockClient((req) async {
          if (req.url.path == '/api/ui/sessions/pin') {
            return http.Response(jsonEncode(<String, dynamic>{'ok': false, 'error': 'boom'}), 500);
          }
          return http.Response(jsonEncode(<String, dynamic>{'ok': true}), 200);
        }),
      );
      api.configure(baseUrl: 'http://127.0.0.1:35197', token: 'tok');
      final controller = AppController(api: api);
      addTearDown(controller.dispose);
      await controller.store.init();

      const dev = DeviceProfile(id: 'devA', origin: 'http://127.0.0.1:35197', alias: 'PC-A', token: 'tok');
      await controller.store.upsertDevice(dev, setActive: true);
      controller.activeDevice.value = dev;

      controller.activeDetail.value = const SessionDetail(
        id: 'antigravity:p1',
        engine: 'antigravity',
        sessionId: 'p1',
        title: 'Pin test',
        status: 'ready',
        cwd: '/repo',
        version: 'v1',
        canReply: true,
        canStop: false,
        queuedCount: 0,
        totalTurns: 1,
        oldestSeq: 1,
        newestSeq: 1,
        hasOlder: false,
        lastError: '',
        pinned: false,
        timeline: <TimelineItem>[
          TimelineItem(
            kind: 'user',
            seq: 2,
            text: 'pending',
            time: '',
            isStageReply: false,
            active: false,
            settled: true,
            hasFinalOutput: false,
            unrecoveredError: false,
            count: 0,
            thinkingCount: 0,
            durationMs: 0,
            steps: <ToolStep>[],
            toEngine: '',
            toModel: '',
            optimistic: true,
            optimisticError: 'net err',
            clientMsgId: 'cm_999',
          ),
        ],
      );

      controller.handleLiveMessage(<String, dynamic>{
        'type': 'session_delta',
        'sessionId': 'antigravity:p1',
        'clientMsgIds': <String>['cm_999'],
        'tailItems': <Map<String, dynamic>>[
          <String, dynamic>{'kind': 'user', 'seq': 2, 'text': 'pending'},
        ],
      });
      controller.flushPendingDeltas();
      expect(controller.activeDetail.value!.timeline.where((t) => t.optimistic), isEmpty);

      final pinOk = await controller.pinSession('antigravity:p1', pinned: true);
      expect(pinOk, isFalse);
      expect(controller.activeDetail.value!.pinned, isFalse);

      await controller.disconnectCurrent(removeSaved: false);
      expect(controller.store.listDevices().any((d) => d.id == 'devA'), isTrue);
    });
  });

  group('Batch 3 performance & polish regressions', () {
    test('IndustrialMarkdownView true-LRU cache isolates keys and bounds size', () {
      IndustrialMarkdownView.debugResetCacheStats();
      final a = IndustrialMarkdownView.parseForTest('# Hello', isDark: true, untrustedExternal: false);
      final b = IndustrialMarkdownView.parseForTest('# Hello', isDark: true, untrustedExternal: false);
      expect(identical(a, b), isTrue);
      expect(IndustrialMarkdownView.debugCacheHits, 1);

      IndustrialMarkdownView.parseForTest('# Hello', isDark: false, untrustedExternal: false);
      IndustrialMarkdownView.parseForTest('# Hello', isDark: true, untrustedExternal: true);
      expect(IndustrialMarkdownView.debugCacheMisses, 3);

      for (var i = 0; i < IndustrialMarkdownView.maxAstCache + 25; i++) {
        IndustrialMarkdownView.parseForTest('item $i', isDark: true);
      }
      expect(IndustrialMarkdownView.debugCacheLength, IndustrialMarkdownView.maxAstCache);
    });

    test('AppController coalesces 20 rapid session_delta frames into 1 timeline rebuild and 0 full-list rebuilds', () {
      final api = LocalMcpApiClient();
      final controller = AppController(api: api);
      addTearDown(controller.dispose);
      const summary = SessionSummary(
        id: 'antigravity:burst1',
        engine: 'antigravity',
        sessionId: 'burst1',
        title: 'Burst',
        status: 'ready',
        cwd: '/repo',
        projectKey: 'p',
        projectName: 'p',
        updatedAt: '2026-12-25T00:00:00Z',
        preview: 'init',
        queuedCount: 0,
        canReply: true,
        canStop: false,
        pinned: false,
        archived: false,
        runningSubagentCount: 0,
      );
      controller.sessionsState.value = const SessionsViewState(sessions: <SessionSummary>[summary]);
      final rowNotifier = controller.summaryNotifierFor(summary);
      var listNotifyCount = 0;
      controller.sessionsState.addListener(() => listNotifyCount += 1);

      controller.activeDetail.value = SessionDetail.fromSummary(summary);
      var detailNotifyCount = 0;
      controller.activeDetail.addListener(() => detailNotifyCount += 1);

      for (var i = 1; i <= 20; i++) {
        controller.handleLiveMessage(<String, dynamic>{
          'type': 'session_delta',
          'sessionId': 'antigravity:burst1',
          'status': 'running',
          'canStop': true,
          'queuedCount': i % 3,
          'tailItems': <Map<String, dynamic>>[
            <String, dynamic>{'kind': 'assistant', 'seq': 1, 'text': 'chunk $i'},
          ],
        });
      }
      expect(detailNotifyCount, 0);
      controller.flushPendingDeltas();
      expect(detailNotifyCount, 1);
      expect(listNotifyCount, 0);
      expect(rowNotifier.value.status, 'running');
      expect(controller.activeDetail.value!.timeline.single.text, 'chunk 20');
    });

    test('parseFileCitationUrl parses file:// and relative line ranges while blocking unsafe schemes', () {
      final c1 = parseFileCitationUrl('file:///C:/repo/src/server.js#L12-L24');
      expect(c1?.path, 'C:/repo/src/server.js');
      expect(c1?.startLine, 12);
      expect(c1?.endLine, 24);

      final c2 = parseFileCitationUrl('README_ZH.md#L105-L147');
      expect(c2?.path, 'README_ZH.md');
      expect(c2?.startLine, 105);
      expect(c2?.endLine, 147);

      final c3 = parseFileCitationUrl(
        'http://127.0.0.1:35197/api/ui/workspace/file-raw?path=src/app.js#L5',
        trustedOrigin: 'http://127.0.0.1:35197',
      );
      expect(c3?.path, 'src/app.js');
      expect(c3?.startLine, 5);

      expect(parseFileCitationUrl('javascript:alert(1)'), isNull);
      expect(parseFileCitationUrl('data:text/html,<script>'), isNull);
      expect(parseFileCitationUrl('//evil.com/foo.js'), isNull);
      expect(parseFileCitationUrl('https://example.com/page.md'), isNull);
    });

    test('DeviceStore notificationModePref defaults to action_only', () async {
      SharedPreferences.setMockInitialValues(<String, Object>{});
      final store = DeviceStore();
      await store.init();
      expect(store.notificationModePref, 'action_only');
      await store.setNotificationModePref('invalid');
      expect(store.notificationModePref, 'action_only');
      await store.setNotificationModePref('off');
      expect(store.notificationModePref, 'off');
    });

    test('parseExternalBotShareEnvelope requires matching server delivery and strips header', () {
      const raw = '[EXTERNAL_BOT_SHARE shareId="sh_1" deliveryId="dl_1"]\nHello from partner\n[/EXTERNAL_BOT_SHARE]';
      final spoofed = parseExternalBotShareEnvelope(raw, null);
      expect(spoofed.matched, isFalse);
      expect(spoofed.verified, isFalse);

      final mismatched = parseExternalBotShareEnvelope(raw, <String, Map<String, dynamic>>{
        'dl_1': <String, dynamic>{'deliveryId': 'dl_1', 'shareId': 'sh_OTHER', 'botId': 'b1'},
      });
      expect(mismatched.verified, isFalse);

      final ok = parseExternalBotShareEnvelope(raw, <String, Map<String, dynamic>>{
        'dl_1': <String, dynamic>{
          'deliveryId': 'dl_1',
          'shareId': 'sh_1',
          'botId': 'b1',
          'senderLabel': 'Partner Bot',
          'channel': 'mcp',
        },
      });
      expect(ok.matched, isTrue);
      expect(ok.verified, isTrue);
      expect(ok.senderLabel, 'Partner Bot');
      expect(ok.text, 'Hello from partner');
    });

    testWidgets('NativeFilePreviewSheet renders line numbers and gold highlight', (tester) async {
      final api = LocalMcpApiClient(
        httpClient: MockClient((req) async {
          expect(req.url.path, '/api/ui/workspace/file');
          return http.Response(
            jsonEncode(<String, dynamic>{
              'ok': true,
              'kind': 'text',
              'name': 'demo.dart',
              'path': 'mobile/lib/demo.dart',
              'size': 42,
              'startLine': 1,
              'totalLines': 3,
              'content': 'void a() {}\nfinal x = 42;\nvoid b() {}',
            }),
            200,
          );
        }),
      );
      api.configure(baseUrl: 'http://127.0.0.1:35197', token: 'tok');
      await tester.pumpWidget(
        MaterialApp(
          theme: LmcpTheme.build(LmcpPalette.eclipse),
          home: NativeFilePreviewSheet(
            api: api,
            copy: AppCopy.empty(),
            filePath: 'mobile/lib/demo.dart',
            startLine: 2,
            endLine: 2,
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text('demo.dart'), findsOneWidget);
      expect(find.text('final x = 42;'), findsOneWidget);
      expect(find.text('2'), findsOneWidget);
    });
  });
}
