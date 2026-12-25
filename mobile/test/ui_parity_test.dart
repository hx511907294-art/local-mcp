import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:localmcp_mobile/l10n/app_copy.dart';
import 'package:localmcp_mobile/models/device_profile.dart';
import 'package:localmcp_mobile/models/session_models.dart';
import 'package:localmcp_mobile/screens/connect_gate_screen.dart';
import 'package:localmcp_mobile/screens/home_shell_screen.dart';
import 'package:localmcp_mobile/screens/tabs/connect_tab.dart';
import 'package:localmcp_mobile/screens/tabs/device_detail_screen.dart';
import 'package:localmcp_mobile/screens/tabs/node_settings_screen.dart';
import 'package:localmcp_mobile/services/native_host.dart';
import 'package:localmcp_mobile/state/app_controller.dart';
import 'package:localmcp_mobile/theme/lmcp_theme.dart';
import 'package:localmcp_mobile/widgets/lmcp_widgets.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:material_ui/material_ui.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  final captureDir = Platform.environment['LMCP_CAPTURE_DIR'] ?? '';

  Future<void> loadRealFontsIfCapturing() async {
    if (captureDir.isEmpty) return;
    try {
      final cpMed = File('assets/fonts/ChakraPetch-Medium.ttf');
      final cpSemi = File('assets/fonts/ChakraPetch-SemiBold.ttf');
      final cpBold = File('assets/fonts/ChakraPetch-Bold.ttf');
      if (cpMed.existsSync() && cpSemi.existsSync() && cpBold.existsSync()) {
        final loader = FontLoader('ChakraPetch')
          ..addFont(Future.value(ByteData.sublistView(cpMed.readAsBytesSync())))
          ..addFont(Future.value(ByteData.sublistView(cpSemi.readAsBytesSync())))
          ..addFont(Future.value(ByteData.sublistView(cpBold.readAsBytesSync())));
        await loader.load();
      }
      final yahei = File('C:/Windows/Fonts/msyh.ttc');
      final segoe = File('C:/Windows/Fonts/segoeui.ttf');
      final fallbackFile = yahei.existsSync() ? yahei : (segoe.existsSync() ? segoe : null);
      if (fallbackFile != null) {
        final data = ByteData.sublistView(fallbackFile.readAsBytesSync());
        await (FontLoader('Roboto')..addFont(Future.value(data))).load();
        await (FontLoader('monospace')..addFont(Future.value(data))).load();
      }
    } catch (_) {}
  }

  Future<void> maybeSavePng(WidgetTester tester, GlobalKey key, String fileName) async {
    if (captureDir.isEmpty) return;
    await tester.runAsync(() async {
      await Future<void>.delayed(const Duration(milliseconds: 120));
    });
    await tester.pump();
    await tester.runAsync(() async {
      final ctx = key.currentContext;
      if (ctx != null) {
        void precacheAll(Element el) {
          final w = el.widget;
          if (w is Image) {
            precacheImage(w.image, ctx);
          }
          el.visitChildren(precacheAll);
        }
        ctx.visitChildElements(precacheAll);
      }
      await Future<void>.delayed(const Duration(milliseconds: 160));
    });
    await tester.pump();
    final boundary = key.currentContext?.findRenderObject() as RenderRepaintBoundary?;
    if (boundary == null) return;
    await tester.runAsync(() async {
      final img = await boundary.toImage(pixelRatio: 2.0);
      final bytes = await img.toByteData(format: ui.ImageByteFormat.png);
      if (bytes != null) {
        final out = File('$captureDir/$fileName');
        await out.parent.create(recursive: true);
        await out.writeAsBytes(bytes.buffer.asUint8List());
      }
      img.dispose();
    });
  }

  AppController buildSeededController({String locale = 'zh'}) {
    SharedPreferences.setMockInitialValues(<String, Object>{});
    final c = AppController();
    c.authenticated.value = true;
    c.initialized.value = true;
    c.localePref.value = locale;
    c.activeDevice.value = const DeviceProfile(
      id: 'win_4060',
      origin: 'http://192.168.1.10:35035',
      alias: 'WIN-4060',
      token: 'tok-test',
      tokenExpiresAt: 0,
      deviceId: 'win_4060',
    );
    c.savedDevices.value = const <DeviceProfile>[
      DeviceProfile(
        id: 'win_4060',
        origin: 'http://192.168.1.10:35035',
        alias: 'WIN-4060',
        token: 'tok-test',
        tokenExpiresAt: 0,
        deviceId: 'win_4060',
      ),
    ];
    c.standaloneNode.value = const PhoneNodeStatus(
      running: true,
      enabled: true,
      paused: false,
      deviceId: 'and_vivo',
      deviceName: 'vivo X100 Pro',
      lanUrl: 'http://192.168.1.42:35035/mcp',
      mcpUrl: 'https://vivo.trycloudflare.com/mcp',
      tunnelMode: 'cloudflare_quick',
      permission: 'readonly',
      accessibility: true,
      batteryIgnored: true,
      notificationsEnabled: false,
      storageGranted: true,
      shizukuInstalled: true,
      sensitiveGuardEnabled: true,
      showOverlayEnabled: true,
      passwordGuardEnabled: true,
    );
    c.sessionsState.value = SessionsViewState(
      serverName: 'WIN-4060',
      serverVersion: '0.3.0',
      pendingQuestionCount: 1,
      pendingQuestions: const <PendingQuestion>[
        PendingQuestion(
          id: 'q1',
          title: '是否立即合并 feat/bot-memory-lite？',
          contextSummary: '',
          callerAgent: 'claude',
          roomId: '',
          options: <String>['确认合并', '暂缓'],
          multiSelect: false,
          status: 'pending',
          createdAt: '',
        ),
      ],
      rooms: const <RoomSummary>[
        RoomSummary(
          id: 'r1',
          name: 'Release War Room',
          memberCount: 3,
          masterMemberId: 'm1',
          lastMessagePreview: 'codex: all 42 tests green',
          updatedAt: '',
        ),
      ],
      sessions: <SessionSummary>[
        SessionSummary(
          id: 'antigravity:s1',
          engine: 'antigravity',
          sessionId: 's1',
          title: 'Flutter 客户端 1:1 视觉对齐',
          status: 'running',
          preview: '已完成 73 款官方品牌图标提取',
          cwd: '/repo',
          projectKey: 'local-mcp',
          projectName: 'local-mcp',
          updatedAt: DateTime.now().subtract(const Duration(minutes: 2)).toIso8601String(),
          canReply: true,
          canStop: true,
          queuedCount: 0,
          pinned: true,
          archived: false,
          runningSubagentCount: 0,
        ),
        SessionSummary(
          id: 'claude:s2',
          engine: 'claude',
          sessionId: 's2',
          title: 'Review PR #82 guard switches',
          status: 'waiting',
          preview: 'All 3 Android safety guards default ON',
          cwd: '/repo',
          projectKey: 'local-mcp',
          projectName: 'local-mcp',
          updatedAt: DateTime.now().subtract(const Duration(minutes: 14)).toIso8601String(),
          canReply: true,
          canStop: false,
          queuedCount: 0,
          pinned: false,
          archived: false,
          runningSubagentCount: 0,
        ),
        SessionSummary(
          id: 'codex:s3',
          engine: 'codex',
          sessionId: 's3',
          title: 'Bot memory consolidation test',
          status: 'idle',
          preview: 'Pass: 42/42 tests green',
          cwd: '/repo',
          projectKey: 'local-mcp',
          projectName: 'local-mcp',
          updatedAt: DateTime.now().subtract(const Duration(hours: 1)).toIso8601String(),
          canReply: true,
          canStop: false,
          queuedCount: 0,
          pinned: false,
          archived: false,
          runningSubagentCount: 0,
        ),
        SessionSummary(
          id: 'gemini:s4',
          engine: 'gemini',
          sessionId: 's4',
          title: '翻译 9 语发布说明',
          status: 'idle',
          preview: 'Synced all 9 locales',
          cwd: '/docs',
          projectKey: 'docs',
          projectName: 'docs',
          updatedAt: DateTime.now().subtract(const Duration(hours: 3)).toIso8601String(),
          canReply: true,
          canStop: false,
          queuedCount: 0,
          pinned: false,
          archived: false,
          runningSubagentCount: 0,
        ),
      ],
    );
    c.contactsState.value = const ContactsViewState(
      bots: <BotInfo>[
        BotInfo(
          botId: 'b1',
          name: 'Release Copilot',
          description: 'claude · Ready',
          engine: 'claude',
          sessionId: '',
          runtimeKind: 'internal',
          defaultCwd: '',
        ),
      ],
      peers: <PeerDeviceInfo>[
        PeerDeviceInfo(
          deviceId: 'mac_m3',
          alias: 'MacBook Pro M3',
          online: true,
          isSelf: false,
          contactType: '',
          origin: 'https://mac.localmcp.net',
          platform: 'darwin',
          latencyMs: 28,
        ),
        PeerDeviceInfo(
          deviceId: 'lnx_vps',
          alias: 'ubuntu-prod-01',
          online: false,
          isSelf: false,
          contactType: '',
          origin: 'http://192.168.1.99:35035',
          platform: 'linux',
        ),
      ],
      engines: <EngineInfo>[
        EngineInfo(engine: 'antigravity', installed: true, available: true, running: true, canLaunch: false, issue: ''),
        EngineInfo(
          engine: 'claude',
          installed: true,
          available: true,
          running: true,
          canLaunch: false,
          issue: '',
          canStopDesktop: true,
        ),
        EngineInfo(engine: 'codex', installed: true, available: true, running: true, canLaunch: false, issue: ''),
        EngineInfo(engine: 'gemini', installed: true, available: false, running: false, canLaunch: true, issue: ''),
        EngineInfo(engine: 'cursor', installed: true, available: false, running: false, canLaunch: true, issue: ''),
        EngineInfo(
          engine: 'opencode',
          installed: false,
          available: false,
          running: false,
          canLaunch: false,
          issue: '',
          acpCapable: true,
          vendor: 'OpenCode',
        ),
        EngineInfo(
          engine: 'windsurf',
          installed: false,
          available: false,
          running: false,
          canLaunch: false,
          issue: '',
          vendor: 'Codeium',
        ),
      ],
    );
    return c;
  }

  Future<void> setPhoneViewport(WidgetTester tester) async {
    tester.view.physicalSize = const Size(780, 1688);
    tester.view.devicePixelRatio = 2.0;
    addTearDown(() {
      tester.view.resetPhysicalSize();
      tester.view.resetDevicePixelRatio();
    });
  }

  setUpAll(() async {
    await loadRealFontsIfCapturing();
  });

  test('SSOT engine icon resolver handles aliases and fallbacks cleanly', () {
    expect(resolveEngineIconId('antigravity'), 'antigravity');
    expect(resolveEngineIconId('ag'), 'antigravity');
    expect(resolveEngineIconId('claude-code'), 'claude');
    expect(resolveEngineIconId('gemini-cli'), 'gemini');
    expect(resolveEngineIconId('openai-codex'), 'codex');
    expect(resolveEngineIconId('deepseek'), 'dsh');
    expect(resolveEngineIconId('unknown-engine-xyz'), 'fallback');
  });

  test('OS resolver classifies windows, macos, linux, android, ios accurately', () {
    expect(resolveDeviceOsKey(platform: 'win32', alias: 'WIN-4060'), 'windows');
    expect(resolveDeviceOsKey(deviceId: 'win_4060', alias: 'WIN-4060'), 'windows');
    expect(resolveDeviceOsKey(platform: 'darwin', alias: 'MBP'), 'macos');
    expect(resolveDeviceOsKey(platform: 'linux', alias: 'ubuntu-01'), 'linux');
    expect(resolveDeviceOsKey(isLocalNode: true, alias: 'Phone'), 'android');
    expect(resolveDeviceOsKey(alias: 'vivo X100 Pro'), 'android');
    expect(resolveDeviceOsKey(alias: 'iPhone 16'), 'ios');
  });

  testWidgets('ConnectGate renders ECLIPSE grid, BrandLogo, and zero overflow', (tester) async {
    await setPhoneViewport(tester);
    final controller = buildSeededController();
    addTearDown(controller.dispose);
    controller.copy.value = await tester.runAsync(() => AppCopy.load('zh')) ?? AppCopy.empty('zh');

    final key = GlobalKey();
    await tester.pumpWidget(
      RepaintBoundary(
        key: key,
        child: MaterialApp(
          debugShowCheckedModeBanner: false,
          theme: LmcpTheme.build(LmcpPalette.eclipse),
          home: ConnectGateScreen(controller: controller),
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.byType(BrandLogo), findsOneWidget);
    expect(find.text('// ECLIPSE'), findsOneWidget);
    expect(find.textContaining('FLUTTER NATIVE'), findsNothing);
    expect(tester.takeException(), isNull);
    await maybeSavePng(tester, key, 'flutter-login-eclipse.png');
  });

  testWidgets('Messages, Contacts, Settings tabs render cleanly in ECLIPSE and ZENITH', (tester) async {
    await setPhoneViewport(tester);
    final controller = buildSeededController();
    addTearDown(controller.dispose);
    controller.copy.value = await tester.runAsync(() => AppCopy.load('zh')) ?? AppCopy.empty('zh');

    final key = GlobalKey();
    await tester.pumpWidget(
      RepaintBoundary(
        key: key,
        child: MaterialApp(
          debugShowCheckedModeBanner: false,
          theme: LmcpTheme.build(LmcpPalette.eclipse),
          home: HomeShellScreen(controller: controller),
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('Flutter 客户端 1:1 视觉对齐'), findsOneWidget);
    expect(find.byType(EngineBrandIcon), findsWidgets);
    expect(tester.takeException(), isNull);
    await maybeSavePng(tester, key, 'flutter-messages-eclipse.png');

    // Contacts tab
    controller.activeTabIndex.value = 1;
    await tester.pumpAndSettle();
    expect(find.text('Release Copilot'), findsOneWidget);
    expect(find.text('Antigravity'), findsOneWidget);
    expect(find.text('Gemini CLI'), findsOneWidget);
    expect(tester.takeException(), isNull);
    await maybeSavePng(tester, key, 'flutter-contacts-eclipse.png');

    // Settings tab
    controller.activeTabIndex.value = 3;
    await tester.pumpAndSettle();
    expect(find.textContaining('Flutter Impeller'), findsNothing);
    expect(find.textContaining('0.3.0'), findsOneWidget);
    expect(tester.takeException(), isNull);
    await maybeSavePng(tester, key, 'flutter-settings-eclipse.png');

    // Open Runtime subview and confirm Bot Memory toggle is present
    await tester.tap(find.text(controller.copy.value.text('rooms.mePolicyTag', 'Collab & Runtime')));
    await tester.pumpAndSettle();
    expect(find.text(controller.copy.value.text('rooms.meBotMemoryTag', 'Bot Memory')), findsOneWidget);
    expect(tester.takeException(), isNull);
    await maybeSavePng(tester, key, 'flutter-settings-runtime-eclipse.png');
    await tester.tap(find.byIcon(LucideIcons.chevronLeft));
    await tester.pumpAndSettle();

    // Re-render Messages in ZENITH light theme
    controller.activeTabIndex.value = 0;
    await tester.pumpWidget(
      RepaintBoundary(
        key: key,
        child: MaterialApp(
          debugShowCheckedModeBanner: false,
          theme: LmcpTheme.build(LmcpPalette.zenith),
          home: HomeShellScreen(controller: controller),
        ),
      ),
    );
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull);
    await maybeSavePng(tester, key, 'flutter-messages-zenith.png');
  });

  testWidgets('ConnectTab (Android node) + NodeSettingsScreen (3 guard switches) + DeviceDetailScreen',
      (tester) async {
    await setPhoneViewport(tester);
    final controller = buildSeededController();
    addTearDown(controller.dispose);
    controller.copy.value = await tester.runAsync(() => AppCopy.load('zh')) ?? AppCopy.empty('zh');

    final key = GlobalKey();
    await tester.pumpWidget(
      RepaintBoundary(
        key: key,
        child: MaterialApp(
          debugShowCheckedModeBanner: false,
          theme: LmcpTheme.build(LmcpPalette.eclipse),
          home: Scaffold(
            backgroundColor: LmcpPalette.eclipse.bg,
            body: SafeArea(
              child: ConnectTab(
                controller: controller,
                showAndroidNode: true,
                onAddComputer: () {},
              ),
            ),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text(controller.copy.value.text('rooms.nodeCardTitle', 'This Phone')), findsOneWidget);
    expect(find.text('WIN-4060'), findsOneWidget);
    expect(find.text('MacBook Pro M3'), findsOneWidget);
    // Offline LAN-only device must NEVER show "relay"
    expect(find.textContaining('relay'), findsNothing);
    expect(tester.takeException(), isNull);
    await maybeSavePng(tester, key, 'flutter-connect-eclipse.png');

    // Navigate to NodeSettingsScreen via Permissions & Status row
    await tester.tap(find.text(controller.copy.value.text('rooms.nodePermStatusRow', 'Permissions & Status')));
    await tester.pumpAndSettle();
    expect(find.byType(NodeSettingsScreen), findsOneWidget);
    expect(find.text(controller.copy.value.text('rooms.nodeSensitiveGuardLabel', 'Sensitive App Guard')), findsOneWidget);
    expect(find.text(controller.copy.value.text('rooms.nodeShowOverlayLabel', 'Visual Control Cursor')), findsOneWidget);
    expect(find.text(controller.copy.value.text('rooms.nodePasswordGuardLabel', 'Password Field Guard')), findsOneWidget);
    expect(tester.takeException(), isNull);
    await maybeSavePng(tester, key, 'flutter-node-settings-eclipse.png');

    // Back and open DeviceDetailScreen
    await tester.tap(find.byIcon(LucideIcons.chevronLeft));
    await tester.pumpAndSettle();
    await tester.tap(find.text('MacBook Pro M3'));
    await tester.pumpAndSettle();
    expect(find.byType(DeviceDetailScreen), findsOneWidget);
    expect(tester.takeException(), isNull);
  });
}
