import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import '../l10n/app_copy.dart';
import '../models/device_profile.dart';
import '../models/session_models.dart';
import '../services/api_client.dart';
import '../services/device_store.dart';
import '../services/live_transport.dart';
import '../services/media_pipeline.dart';
import '../services/native_host.dart';
import '../widgets/industrial_markdown.dart';

class _SessionSummaryNotifier extends ValueNotifier<SessionSummary> {
  _SessionSummaryNotifier(super.value);
  bool get isObserved => hasListeners;
}

class SessionsViewState {
  const SessionsViewState({
    this.loading = false,
    this.serverName = 'LocalMCP',
    this.deviceId = '',
    this.serverVersion = '',
    this.connectionMode = '',
    this.sessions = const <SessionSummary>[],
    this.projectGroups = const <ProjectGroup>[],
    this.rooms = const <RoomSummary>[],
    this.pendingQuestions = const <PendingQuestion>[],
    this.pendingQuestionCount = 0,
    this.canDispatchAgents = true,
    this.publicShareEnabled = true,
    this.tempSessionsRoot = '',
    this.allowedRoots = const <String>[],
    this.sessionView = 'projects',
    this.searchQuery = '',
    this.error = '',
    this.totalMatching = 0,
    this.waitingCount = 0,
    this.runningCount = 0,
    this.hasMoreSessions = false,
    this.nextOffset = 0,
    this.engineFilters = const <String>{},
    this.projectFilters = const <String>{},
    this.deviceFilters = const <String>{},
    this.runningOnly = false,
    this.statusFilter = '',
    this.showArchived = false,
    this.projectsDefaultCollapsed = false,
    this.listRefreshPaused = false,
    this.batchMode = false,
    this.selectedBatchIds = const <String>{},
    this.loadingMore = false,
  });

  final bool loading;
  final String serverName;
  final String deviceId;
  final String serverVersion;
  final String connectionMode;
  final List<SessionSummary> sessions;
  final List<ProjectGroup> projectGroups;
  final List<RoomSummary> rooms;
  final List<PendingQuestion> pendingQuestions;
  final int pendingQuestionCount;
  final bool canDispatchAgents;
  final bool publicShareEnabled;
  final String tempSessionsRoot;
  final List<String> allowedRoots;
  final String sessionView; // projects | recent
  final String searchQuery;
  final String error;
  final int totalMatching;
  final int waitingCount;
  final int runningCount;
  final bool hasMoreSessions;
  final int nextOffset;
  final Set<String> engineFilters;
  final Set<String> projectFilters;
  final Set<String> deviceFilters;
  final bool runningOnly;
  final String statusFilter; // '' | 'waiting'
  final bool showArchived;
  final bool projectsDefaultCollapsed;
  final bool listRefreshPaused;
  final bool batchMode;
  final Set<String> selectedBatchIds;
  final bool loadingMore;

  bool get hasActiveFilters =>
      engineFilters.isNotEmpty ||
      projectFilters.isNotEmpty ||
      deviceFilters.isNotEmpty ||
      runningOnly ||
      statusFilter.isNotEmpty ||
      sessionView != 'projects';

  SessionsViewState copyWith({
    bool? loading,
    String? serverName,
    String? deviceId,
    String? serverVersion,
    String? connectionMode,
    List<SessionSummary>? sessions,
    List<ProjectGroup>? projectGroups,
    List<RoomSummary>? rooms,
    List<PendingQuestion>? pendingQuestions,
    int? pendingQuestionCount,
    bool? canDispatchAgents,
    bool? publicShareEnabled,
    String? tempSessionsRoot,
    List<String>? allowedRoots,
    String? sessionView,
    String? searchQuery,
    String? error,
    int? totalMatching,
    int? waitingCount,
    int? runningCount,
    bool? hasMoreSessions,
    int? nextOffset,
    Set<String>? engineFilters,
    Set<String>? projectFilters,
    Set<String>? deviceFilters,
    bool? runningOnly,
    String? statusFilter,
    bool? showArchived,
    bool? projectsDefaultCollapsed,
    bool? listRefreshPaused,
    bool? batchMode,
    Set<String>? selectedBatchIds,
    bool? loadingMore,
  }) {
    return SessionsViewState(
      loading: loading ?? this.loading,
      serverName: serverName ?? this.serverName,
      deviceId: deviceId ?? this.deviceId,
      serverVersion: serverVersion ?? this.serverVersion,
      connectionMode: connectionMode ?? this.connectionMode,
      sessions: sessions ?? this.sessions,
      projectGroups: projectGroups ?? this.projectGroups,
      rooms: rooms ?? this.rooms,
      pendingQuestions: pendingQuestions ?? this.pendingQuestions,
      pendingQuestionCount: pendingQuestionCount ?? this.pendingQuestionCount,
      canDispatchAgents: canDispatchAgents ?? this.canDispatchAgents,
      publicShareEnabled: publicShareEnabled ?? this.publicShareEnabled,
      tempSessionsRoot: tempSessionsRoot ?? this.tempSessionsRoot,
      allowedRoots: allowedRoots ?? this.allowedRoots,
      sessionView: sessionView ?? this.sessionView,
      searchQuery: searchQuery ?? this.searchQuery,
      error: error ?? this.error,
      totalMatching: totalMatching ?? this.totalMatching,
      waitingCount: waitingCount ?? this.waitingCount,
      runningCount: runningCount ?? this.runningCount,
      hasMoreSessions: hasMoreSessions ?? this.hasMoreSessions,
      nextOffset: nextOffset ?? this.nextOffset,
      engineFilters: engineFilters ?? this.engineFilters,
      projectFilters: projectFilters ?? this.projectFilters,
      deviceFilters: deviceFilters ?? this.deviceFilters,
      runningOnly: runningOnly ?? this.runningOnly,
      statusFilter: statusFilter ?? this.statusFilter,
      showArchived: showArchived ?? this.showArchived,
      projectsDefaultCollapsed: projectsDefaultCollapsed ?? this.projectsDefaultCollapsed,
      listRefreshPaused: listRefreshPaused ?? this.listRefreshPaused,
      batchMode: batchMode ?? this.batchMode,
      selectedBatchIds: selectedBatchIds ?? this.selectedBatchIds,
      loadingMore: loadingMore ?? this.loadingMore,
    );
  }
}

class ContactsViewState {
  const ContactsViewState({
    this.bots = const <BotInfo>[],
    this.engines = const <EngineInfo>[],
    this.peers = const <PeerDeviceInfo>[],
    this.loading = false,
  });

  final List<BotInfo> bots;
  final List<EngineInfo> engines;
  final List<PeerDeviceInfo> peers;
  final bool loading;

  ContactsViewState copyWith({
    List<BotInfo>? bots,
    List<EngineInfo>? engines,
    List<PeerDeviceInfo>? peers,
    bool? loading,
  }) {
    return ContactsViewState(
      bots: bots ?? this.bots,
      engines: engines ?? this.engines,
      peers: peers ?? this.peers,
      loading: loading ?? this.loading,
    );
  }
}

class LinkStatusSnapshot {
  const LinkStatusSnapshot({
    this.state = LiveLinkState.disconnected,
    this.rttMs = 0,
  });

  final LiveLinkState state;
  final int rttMs;
}

/// Central controller using isolated ValueNotifiers per UI slice so updates in
/// a chat timeline or media pipeline NEVER rebuild the session list or bottom bar.
class AppController {
  AppController({
    DeviceStore? store,
    LocalMcpApiClient? api,
  }) : store = store ?? DeviceStore() {
    this.api = api ??
        LocalMcpApiClient(
          onTokenRenewed: _handleTokenRenewed,
        );
    live = LiveTransport(
      onMessage: _handleLiveMessage,
      onStateChanged: (st) {
        linkStatus.value = LinkStatusSnapshot(state: st, rttMs: linkStatus.value.rttMs);
      },
      onRttSample: (rtt) {
        linkStatus.value = LinkStatusSnapshot(state: linkStatus.value.state, rttMs: rtt);
      },
      ticketProvider: () => this.api.issueWsTicket(),
    );
  }

  static const MethodChannel _hostChannel = MethodChannel('net.localmcp.mobile/host');
  static const bool perfLogEnabled =
      String.fromEnvironment('LMCP_PERF_LOG', defaultValue: '') == 'true' ||
          String.fromEnvironment('LMCP_PERF_LOG', defaultValue: '') == '1';

  final DeviceStore store;
  late final LocalMcpApiClient api;
  late final LiveTransport live;

  // Granular ValueNotifiers (zero cross-tree rebuild bleed)
  final ValueNotifier<bool> initialized = ValueNotifier<bool>(false);
  final ValueNotifier<bool> authenticated = ValueNotifier<bool>(false);
  final ValueNotifier<ThemeMode> themeMode = ValueNotifier<ThemeMode>(ThemeMode.system);
  final ValueNotifier<String> themePref = ValueNotifier<String>('auto');
  final ValueNotifier<String> localePref = ValueNotifier<String>('auto');
  final ValueNotifier<AppCopy> copy = ValueNotifier<AppCopy>(AppCopy.empty());
  final ValueNotifier<int> activeTabIndex = ValueNotifier<int>(0);
  final ValueNotifier<DeviceProfile?> activeDevice = ValueNotifier<DeviceProfile?>(null);
  final ValueNotifier<String> activeRemotePeerId = ValueNotifier<String>('');
  final ValueNotifier<List<DeviceProfile>> savedDevices = ValueNotifier<List<DeviceProfile>>(const []);
  final ValueNotifier<LinkStatusSnapshot> linkStatus =
      ValueNotifier<LinkStatusSnapshot>(const LinkStatusSnapshot());
  final ValueNotifier<SessionsViewState> sessionsState =
      ValueNotifier<SessionsViewState>(const SessionsViewState());
  final ValueNotifier<ContactsViewState> contactsState =
      ValueNotifier<ContactsViewState>(const ContactsViewState());
  final ValueNotifier<SessionDetail?> activeDetail = ValueNotifier<SessionDetail?>(null);
  final ValueNotifier<bool> detailLoading = ValueNotifier<bool>(false);
  final ValueNotifier<bool> sending = ValueNotifier<bool>(false);
  final ValueNotifier<SessionSummary?> pendingNavigationSession =
      ValueNotifier<SessionSummary?>(null);
  final ValueNotifier<List<PendingAttachment>> composerAttachments =
      ValueNotifier<List<PendingAttachment>>(const <PendingAttachment>[]);
  final ValueNotifier<String> runningSendMode = ValueNotifier<String>('steer'); // steer | queue
  final ValueNotifier<int> agentIdleStopMinutes = ValueNotifier<int>(0);
  final ValueNotifier<bool> botMemoryEnabled = ValueNotifier<bool>(true);
  final ValueNotifier<String> notificationMode = ValueNotifier<String>('action_only'); // all | action_only | off
  final ValueNotifier<List<Map<String, dynamic>>> sharedBotContacts =
      ValueNotifier<List<Map<String, dynamic>>>(const <Map<String, dynamic>>[]);
  final ValueNotifier<({String text, List<String> paths})?> pendingShareIntake =
      ValueNotifier<({String text, List<String> paths})?>(null);
  final ValueNotifier<List<NearbyLanPeer>> nearbyLanPeers =
      ValueNotifier<List<NearbyLanPeer>>(const <NearbyLanPeer>[]);
  final ValueNotifier<PhoneNodeStatus> standaloneNode =
      ValueNotifier<PhoneNodeStatus>(const PhoneNodeStatus());
  final ValueNotifier<AppVersionInfo> appVersionInfo =
      ValueNotifier<AppVersionInfo>(const AppVersionInfo());
  final ValueNotifier<AppUpdateState> appUpdateState =
      ValueNotifier<AppUpdateState>(const AppUpdateState());
  final ValueNotifier<Map<String, List<ModelOption>>> modelsByEngine =
      ValueNotifier<Map<String, List<ModelOption>>>(const <String, List<ModelOption>>{});
  final ValueNotifier<Map<String, String>> defaultModelByEngine =
      ValueNotifier<Map<String, String>>(const <String, String>{});
  final ValueNotifier<Map<String, dynamic>> quotaSnapshot =
      ValueNotifier<Map<String, dynamic>>(const <String, dynamic>{});
  final ValueNotifier<List<SkillItem>> skillsList =
      ValueNotifier<List<SkillItem>>(const <SkillItem>[]);
  final ValueNotifier<Map<String, PermModeState>> permModesByKey =
      ValueNotifier<Map<String, PermModeState>>(const <String, PermModeState>{});
  final ValueNotifier<List<Map<String, dynamic>>> tempFiles =
      ValueNotifier<List<Map<String, dynamic>>>(const <Map<String, dynamic>>[]);
  final ValueNotifier<bool> messagesFilterDrawerOpen = ValueNotifier<bool>(false);

  // Per-session composer state & caches
  final Map<String, String> draftBySession = <String, String>{};
  final Map<String, String> selectedModelBySession = <String, String>{};
  final Map<String, String> selectedEffortBySession = <String, String>{};
  final Map<String, List<String>> selectedSkillsBySession = <String, List<String>>{};
  final Map<String, Map<String, dynamic>> stepDetailCache = <String, Map<String, dynamic>>{};
  final Map<String, List<PendingAttachment>> _attachmentsBySession = <String, List<PendingAttachment>>{};
  final Map<String, ValueNotifier<List<PendingAttachment>>> _attNotifiers =
      <String, ValueNotifier<List<PendingAttachment>>>{};

  // Bounded LRU in-memory detail cache for instant 1-frame cached session open.
  final Map<String, SessionDetail> _detailCache = <String, SessionDetail>{};
  final Map<String, UploadCancelToken> _uploadTokens = <String, UploadCancelToken>{};
  final Map<String, _SessionSummaryNotifier> _summaryNotifiers =
      <String, _SessionSummaryNotifier>{};
  final Map<String, SessionSummary> _deltaSummaryOverrides = <String, SessionSummary>{};
  List<SessionSummary>? _lastSyncedSessionsList;
  final Map<String, Map<String, dynamic>> _pendingDeltas = <String, Map<String, dynamic>>{};
  Timer? _deltaFlushTimer;
  static const Duration deltaCoalesceWindow = Duration(milliseconds: 24);
  static const Duration _botShareDeliveryCooldown = Duration(seconds: 15);
  static const int _maxDetailCacheEntries = 36;
  static const String draftSessionKey = '__draft__';
  final Map<String, Map<String, Map<String, dynamic>>> botShareDeliveriesByBot =
      <String, Map<String, Map<String, dynamic>>>{};
  final Set<String> _botShareDeliveryLoading = <String>{};
  final Map<String, int> _botShareDeliveryFetchedAtMs = <String, int>{};
  final Set<String> _botShareProbedKeys = <String>{};
  final ValueNotifier<int> botShareDeliveriesVersion = ValueNotifier<int>(0);
  int _timelineRebuildCount = 0;
  int _listRebuildCount = 0;
  String _subscribedSessionId = '';
  int _detailRequestSeq = 0;
  int _listQuerySeq = 0;
  int _prefetchEpoch = 0;
  int _appStartMs = 0;
  Timer? _searchDebounce;
  bool _disposed = false;

  String get _deviceScopeKey {
    final baseId = activeDevice.value?.id ?? 'local';
    final peer = activeRemotePeerId.value.trim();
    return peer.isEmpty ? baseId : '${baseId}__$peer';
  }

  ValueNotifier<SessionSummary> summaryNotifierFor(SessionSummary initial) {
    final existing = _summaryNotifiers[initial.id];
    if (existing != null) {
      return existing;
    }
    final n = _SessionSummaryNotifier(initial);
    _summaryNotifiers[initial.id] = n;
    return n;
  }

  void _onSessionsStateChanged() {
    _syncSummaryNotifiers(sessionsState.value.sessions);
  }

  void _syncSummaryNotifiers(List<SessionSummary> list) {
    final sameListRef = identical(list, _lastSyncedSessionsList);
    _lastSyncedSessionsList = list;
    if (!sameListRef) {
      _deltaSummaryOverrides.clear();
    }
    for (final raw in list) {
      final s = sameListRef ? (_deltaSummaryOverrides[raw.id] ?? raw) : raw;
      final n = _summaryNotifiers[s.id];
      if (n != null &&
          (n.value.status != s.status ||
              n.value.queuedCount != s.queuedCount ||
              n.value.canStop != s.canStop ||
              n.value.updatedAt != s.updatedAt ||
              n.value.title != s.title ||
              n.value.preview != s.preview ||
              n.value.pinned != s.pinned ||
              n.value.archived != s.archived)) {
        n.value = s;
      }
    }
  }

  void _clearSummaryNotifiers() {
    _deltaSummaryOverrides.clear();
    _lastSyncedSessionsList = null;
    if (_summaryNotifiers.isEmpty) return;
    final old = List<_SessionSummaryNotifier>.from(_summaryNotifiers.values);
    _summaryNotifiers.clear();
    for (final n in old) {
      if (!n.isObserved) {
        n.dispose();
      } else {
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (!n.isObserved) {
            try {
              n.dispose();
            } catch (_) {}
          }
        });
      }
    }
  }

  @visibleForTesting
  int get debugTimelineRebuildCount => _timelineRebuildCount;

  @visibleForTesting
  int get debugListRebuildCount => _listRebuildCount;

  @visibleForTesting
  int get debugSummaryNotifierCount => _summaryNotifiers.length;

  @visibleForTesting
  int get debugPendingDeltaCount => _pendingDeltas.length;

  @visibleForTesting
  void flushPendingDeltas() => _flushPendingDeltas();

  Future<void> loadBotShareDeliveries(
    String botId, {
    String expectedDeliveryId = '',
    bool force = false,
  }) async {
    final id = botId.trim();
    if (id.isEmpty || _botShareDeliveryLoading.contains(id)) return;
    final did = expectedDeliveryId.trim();
    final probeKey = did.isNotEmpty ? '$id::$did' : '';
    if (!force) {
      final existing = botShareDeliveriesByBot[id];
      if (did.isNotEmpty && existing != null && existing.containsKey(did)) {
        return;
      }
      if (probeKey.isNotEmpty && _botShareProbedKeys.contains(probeKey)) {
        return;
      }
      final lastMs = _botShareDeliveryFetchedAtMs[id] ?? 0;
      final nowMs = DateTime.now().millisecondsSinceEpoch;
      if (lastMs > 0 && nowMs - lastMs < _botShareDeliveryCooldown.inMilliseconds) {
        return;
      }
    }
    if (probeKey.isNotEmpty) {
      _botShareProbedKeys.add(probeKey);
    }
    _botShareDeliveryLoading.add(id);
    try {
      final res = await api.fetchBotShareDeliveries(id);
      if (_disposed) return;
      _botShareDeliveryFetchedAtMs[id] = DateTime.now().millisecondsSinceEpoch;
      if (res.ok && res.data != null) {
        final map = <String, Map<String, dynamic>>{};
        for (final rec in res.data!) {
          final recDid = (rec['deliveryId'] ?? '').toString().trim();
          if (recDid.isNotEmpty) map[recDid] = rec;
        }
        botShareDeliveriesByBot[id] = map;
        botShareDeliveriesVersion.value += 1;
      }
    } finally {
      _botShareDeliveryLoading.remove(id);
    }
  }

  String _sessionMapKey(String sessionId) => '$_deviceScopeKey::${sessionId.trim()}';

  String draftForSession(String sessionId) => draftBySession[_sessionMapKey(sessionId)] ?? '';

  void setDraftForSession(String sessionId, String text) {
    draftBySession[_sessionMapKey(sessionId)] = text;
  }

  void clearDraftForSession(String sessionId) {
    draftBySession.remove(_sessionMapKey(sessionId));
  }

  String selectedModelForSession(String sessionId) =>
      selectedModelBySession[_sessionMapKey(sessionId)] ?? '';

  void setSelectedModelForSession(String sessionId, String modelId) {
    final key = _sessionMapKey(sessionId);
    if (modelId.trim().isEmpty) {
      selectedModelBySession.remove(key);
    } else {
      selectedModelBySession[key] = modelId.trim();
    }
  }

  String selectedEffortForSession(String sessionId) =>
      selectedEffortBySession[_sessionMapKey(sessionId)] ?? '';

  void setSelectedEffortForSession(String sessionId, String effort) {
    final key = _sessionMapKey(sessionId);
    if (effort.trim().isEmpty) {
      selectedEffortBySession.remove(key);
    } else {
      selectedEffortBySession[key] = effort.trim();
    }
  }

  List<String> selectedSkillsForSession(String sessionId) =>
      List<String>.from(selectedSkillsBySession[_sessionMapKey(sessionId)] ?? const <String>[]);

  void setSelectedSkillsForSession(String sessionId, List<String> skills) {
    final key = _sessionMapKey(sessionId);
    if (skills.isEmpty) {
      selectedSkillsBySession.remove(key);
    } else {
      selectedSkillsBySession[key] = List<String>.from(skills);
    }
  }

  String _attachmentScopeKey(String? sessionId) {
    final raw = (sessionId ?? _subscribedSessionId).trim();
    final sid = raw.isEmpty ? draftSessionKey : raw;
    return '$_deviceScopeKey::$sid';
  }

  ValueNotifier<List<PendingAttachment>> attachmentsNotifierFor(String sessionId) {
    final key = _attachmentScopeKey(sessionId);
    return _attNotifiers.putIfAbsent(
      key,
      () => ValueNotifier<List<PendingAttachment>>(
        List<PendingAttachment>.from(_attachmentsBySession[key] ?? const <PendingAttachment>[]),
      ),
    );
  }

  void _setAttachmentsForKey(String scopeKey, List<PendingAttachment> next) {
    _attachmentsBySession[scopeKey] = next;
    final n = _attNotifiers[scopeKey];
    if (n != null) n.value = next;
    if (scopeKey == _attachmentScopeKey(_subscribedSessionId)) {
      composerAttachments.value = next;
    }
  }

  void _syncActiveComposerAttachments(String sessionId) {
    final key = _attachmentScopeKey(sessionId);
    composerAttachments.value = List<PendingAttachment>.from(
      _attachmentsBySession[key] ?? const <PendingAttachment>[],
    );
  }

  bool get isWeakNetwork =>
      linkStatus.value.rttMs >= 280 || linkStatus.value.state == LiveLinkState.reconnecting;

  void _logPerf(String msg) {
    if (perfLogEnabled) {
      // ignore: avoid_print
      print(msg);
    }
  }

  Future<void> init() async {
    _appStartMs = DateTime.now().millisecondsSinceEpoch;
    await store.init();
    themePref.value = store.themeModePref;
    themeMode.value = _parseThemeMode(store.themeModePref);
    localePref.value = store.localePref;
    notificationMode.value = store.notificationModePref;
    unawaited(NativeHostBridge.setNotificationMode(notificationMode.value));
    sessionsState.addListener(_onSessionsStateChanged);
    copy.value = await AppCopy.load(store.localePref);
    sessionsState.value = sessionsState.value.copyWith(sessionView: store.sessionViewPref);
    savedDevices.value = store.listDevices();

    _bindHostChannel();

    try {
      final disp = await _hostChannel.invokeMapMethod<String, dynamic>('getDisplayInfo');
      if (disp != null) {
        _logPerf(
          'LMCP_DISPLAY activeHz=${disp['activeRefreshRate']} maxHz=${disp['maxRefreshRate']} '
          'size=${disp['width']}x${disp['height']}',
        );
      }
    } catch (_) {}

    const benchUrl = String.fromEnvironment('LMCP_BENCH_URL', defaultValue: '');
    String initialLink = '';
    String initialSessionId = '';
    String initialShareJson = '';
    try {
      initialLink = (await _hostChannel.invokeMethod<String>('getInitialLink')) ?? '';
      initialSessionId = (await _hostChannel.invokeMethod<String>('getInitialSessionId')) ?? '';
      initialShareJson = (await _hostChannel.invokeMethod<String>('getInitialShareIntake')) ?? '';
    } catch (_) {}
    if (initialShareJson.isNotEmpty) _ingestShareIntakeJson(initialShareJson);

    if (NativeHostBridge.isSupported) {
      unawaited(_hydrateNativeState());
    }

    if (initialLink.isNotEmpty) {
      await handleDeepLink(initialLink);
    } else if (benchUrl.isNotEmpty) {
      final err = await connectToServer(rawInput: benchUrl);
      if (err != null) {
        final active = store.getActiveDevice();
        if (active != null) {
          await activateDevice(active);
        }
      }
    } else {
      final active = store.getActiveDevice();
      if (active != null) {
        await activateDevice(active);
      }
      if (initialSessionId.isNotEmpty) {
        _openSessionByRawId(initialSessionId);
      }
    }
    initialized.value = true;
  }

  Future<void> _hydrateNativeState() async {
    appVersionInfo.value = await NativeHostBridge.getAppVersionInfo();
    appUpdateState.value = await NativeHostBridge.getAppUpdateState();
    standaloneNode.value = await NativeHostBridge.getStandaloneNodeStatus();
    nearbyLanPeers.value = await NativeHostBridge.getLanPeers();
  }

  void _openSessionByRawId(String rawId) {
    final targetId = rawId.trim();
    if (targetId.isEmpty) return;
    final matched = sessionsState.value.sessions.where((s) => s.id == targetId).firstOrNull;
    final eng = targetId.contains(':') ? targetId.split(':').first : 'antigravity';
    final sid = targetId.contains(':') ? targetId.substring(targetId.indexOf(':') + 1) : targetId;
    final summary = matched ??
        SessionSummary(
          id: targetId,
          engine: eng,
          sessionId: sid,
          title: '',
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
    unawaited(openSession(summary));
    pendingNavigationSession.value = summary;
  }

  void _bindHostChannel() {
    _hostChannel.setMethodCallHandler((call) async {
      switch (call.method) {
        case 'onDeepLink':
          if (call.arguments is String) {
            await handleDeepLink(call.arguments as String);
          }
          break;
        case 'onNotificationSessionTap':
          if (call.arguments is String) {
            _openSessionByRawId(call.arguments as String);
          }
          break;
        case 'onLanPeersChanged':
          if (call.arguments is String) {
            nearbyLanPeers.value = NearbyLanPeer.parseList(call.arguments as String);
          }
          break;
        case 'onAppUpdateStateChanged':
          if (call.arguments is String) {
            appUpdateState.value = AppUpdateState.parseJson(call.arguments as String);
          }
          break;
        case 'onSharedIntake':
          if (call.arguments is String) {
            _ingestShareIntakeJson(call.arguments as String);
          }
          break;
      }
    });
  }

  void _ingestShareIntakeJson(String raw) {
    try {
      final decoded = jsonDecode(raw);
      if (decoded is Map) {
        final txt = (decoded['text'] ?? '').toString().trim();
        final paths = decoded['paths'] is List
            ? (decoded['paths'] as List).map((e) => e.toString()).where((p) => p.isNotEmpty).toList(growable: false)
            : const <String>[];
        if (txt.isNotEmpty || paths.isNotEmpty) {
          pendingShareIntake.value = (text: txt, paths: paths);
        }
      }
    } catch (_) {}
  }

  Future<void> setNotificationMode(String mode) async {
    final clean = (mode == 'all' || mode == 'off') ? mode : 'action_only';
    notificationMode.value = clean;
    await store.setNotificationModePref(clean);
    await NativeHostBridge.setNotificationMode(clean);
  }

  // ---- Native Host Controls (QR / LAN / Standalone Mobile Node / Updates / Diagnostics) ----

  Future<String?> scanQrAndConnect() async {
    final scanned = (await NativeHostBridge.startQrScan()).trim();
    if (scanned.isEmpty) return null;
    if (scanned.toLowerCase().startsWith('localmcp://')) {
      await handleDeepLink(scanned);
      return null;
    }
    return connectToServer(rawInput: scanned);
  }

  Future<void> startLanDiscovery() async {
    await NativeHostBridge.startLanDiscovery();
    nearbyLanPeers.value = await NativeHostBridge.getLanPeers();
  }

  Future<void> stopLanDiscovery() async {
    await NativeHostBridge.stopLanDiscovery();
  }

  Future<void> refreshStandaloneNodeStatus() async {
    if (!NativeHostBridge.isSupported) return;
    standaloneNode.value = await NativeHostBridge.getStandaloneNodeStatus();
  }

  Future<bool> setStandaloneNodeEnabled(bool enabled, {String? tunnelMode}) async {
    final mode = tunnelMode ?? standaloneNode.value.tunnelMode;
    final ok = await NativeHostBridge.setStandaloneNodeEnabled(enabled, tunnelMode: mode);
    await refreshStandaloneNodeStatus();
    return ok;
  }

  Future<bool> setStandaloneNodePaused(bool paused) async {
    final ok = await NativeHostBridge.setStandaloneNodePaused(paused);
    await refreshStandaloneNodeStatus();
    return ok;
  }

  Future<bool> setStandaloneNodeSensitiveGuard(bool enabled) async {
    final ok = await NativeHostBridge.setStandaloneNodeSensitiveGuard(enabled);
    await refreshStandaloneNodeStatus();
    return ok;
  }

  Future<bool> setStandaloneNodeShowOverlay(bool enabled) async {
    final ok = await NativeHostBridge.setStandaloneNodeShowOverlay(enabled);
    await refreshStandaloneNodeStatus();
    return ok;
  }

  Future<bool> setStandaloneNodePasswordGuard(bool enabled) async {
    final ok = await NativeHostBridge.setStandaloneNodePasswordGuard(enabled);
    await refreshStandaloneNodeStatus();
    return ok;
  }

  Future<bool> setStandaloneNodeTunnelMode(String mode) async {
    final ok = await NativeHostBridge.setStandaloneNodeTunnelMode(mode);
    await refreshStandaloneNodeStatus();
    return ok;
  }

  Future<bool> setStandaloneNodePermission(String perm) async {
    final ok = await NativeHostBridge.setStandaloneNodePermission(perm);
    await refreshStandaloneNodeStatus();
    return ok;
  }

  Future<bool> setStandaloneNodeCfConfig(String hostname, String token) async {
    final ok = await NativeHostBridge.setStandaloneNodeCfConfig(hostname, token);
    await refreshStandaloneNodeStatus();
    return ok;
  }

  Future<bool> resetStandaloneNodeCfAuth() async {
    final ok = await NativeHostBridge.resetStandaloneNodeCfAuth();
    await refreshStandaloneNodeStatus();
    return ok;
  }

  Future<String> getStandaloneNodeSecret() => NativeHostBridge.getStandaloneNodeSecret();

  Future<bool> rotateStandaloneNodeSecret() async {
    final ok = await NativeHostBridge.rotateStandaloneNodeSecret();
    await refreshStandaloneNodeStatus();
    return ok;
  }

  Future<String> getSanitizedDiagnosticsJson() => NativeHostBridge.getDiagnosticsJson();

  Future<bool> openSystemSetting(String target) => NativeHostBridge.openSystemSetting(target);

  Future<bool> setRunningSendMode(String mode) async {
    final next = mode == 'queue' ? 'queue' : 'steer';
    final prev = runningSendMode.value;
    if (next == prev) return true;
    runningSendMode.value = next;
    final res = await api.saveUiPreferences(<String, dynamic>{'runningSendMode': next});
    if (!res.ok) {
      runningSendMode.value = prev;
      return false;
    }
    return true;
  }

  Future<bool> setAgentIdleStopMinutes(int minutes) async {
    final allowed = const <int>[0, 30, 60, 120];
    final next = allowed.contains(minutes) ? minutes : 0;
    final prev = agentIdleStopMinutes.value;
    if (next == prev) return true;
    agentIdleStopMinutes.value = next;
    final res = await api.saveUiPreferences(<String, dynamic>{'agentIdleStopMinutes': next});
    if (!res.ok) {
      agentIdleStopMinutes.value = prev;
      return false;
    }
    return true;
  }

  Future<bool> setBotMemoryEnabled(bool enabled) async {
    final prev = botMemoryEnabled.value;
    if (enabled == prev) return true;
    botMemoryEnabled.value = enabled;
    final res = await api.saveUiPreferences(<String, dynamic>{'botMemoryEnabled': enabled});
    if (!res.ok) {
      botMemoryEnabled.value = prev;
      return false;
    }
    return true;
  }

  Future<void> setUpdateChannel(String channel) async {
    final next = await NativeHostBridge.setUpdateChannel(channel);
    appVersionInfo.value = AppVersionInfo(
      versionName: appVersionInfo.value.versionName,
      versionCode: appVersionInfo.value.versionCode,
      channel: next,
      packageName: appVersionInfo.value.packageName,
    );
    appUpdateState.value = await NativeHostBridge.getAppUpdateState();
  }

  Future<void> checkForAppUpdate({bool manual = true}) async {
    await NativeHostBridge.checkForAppUpdate(manual: manual);
    appUpdateState.value = await NativeHostBridge.getAppUpdateState();
  }

  Future<void> startAppUpdate() => NativeHostBridge.startAppUpdate();

  Future<void> handleDeepLink(String rawUri) async {
    final uri = Uri.tryParse(rawUri.trim());
    if (uri != null &&
        perfLogEnabled &&
        uri.scheme.toLowerCase() == 'localmcp' &&
        uri.host.toLowerCase() == 'bench-media') {
      final rawOrigin = uri.queryParameters['origin'] ?? '';
      final norm = EndpointPolicy.normalizeOrigin(rawOrigin);
      if (norm != null && EndpointPolicy.isLoopbackHost(Uri.parse(norm).host)) {
        await connectToServer(rawInput: norm);
        final weak = uri.queryParameters['weakNet'] == '1';
        unawaited(runAutomatedMediaBench(weakNet: weak));
        return;
      }
    }
    final parsed = EndpointPolicy.parsePairInput(rawUri);
    if (parsed.origin != null && parsed.origin!.isNotEmpty) {
      final alreadySameOrigin = authenticated.value &&
          activeDevice.value?.origin == parsed.origin &&
          activeRemotePeerId.value.isEmpty &&
          (parsed.secretOrToken.isEmpty || parsed.secretOrToken == activeDevice.value?.token);
      if (!alreadySameOrigin) {
        await connectToServer(
          rawInput: parsed.origin!,
          manualKey: parsed.secretOrToken,
        );
      }
      final targetSid = parsed.sessionId.trim();
      if (targetSid.isNotEmpty) {
        final targetId = targetSid.contains(':')
            ? targetSid
            : (parsed.engine.isNotEmpty ? '${parsed.engine}:$targetSid' : targetSid);
        final matched = sessionsState.value.sessions.where((s) => s.id == targetId).firstOrNull;
        final eng = parsed.engine.isNotEmpty
            ? parsed.engine
            : (targetId.contains(':') ? targetId.split(':').first : 'antigravity');
        final rawId = targetId.contains(':')
            ? targetId.substring(targetId.indexOf(':') + 1)
            : targetId;
        final summary = matched ??
            SessionSummary(
              id: targetId,
              engine: eng,
              sessionId: rawId,
              title: '',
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
        unawaited(openSession(summary));
        pendingNavigationSession.value = summary;
      }
    }
  }

  Future<String?> connectToServer({
    required String rawInput,
    String manualKey = '',
  }) async {
    final parsed = EndpointPolicy.parsePairInput(rawInput, manualKey: manualKey);
    final origin = parsed.origin;
    if (origin == null || origin.isEmpty) {
      return 'Invalid URL (public hosts require HTTPS; LAN/localhost allows HTTP)';
    }

    final check = await api.sessionCheck(origin, token: parsed.secretOrToken);
    if (check.ok && check.data?['authenticated'] == true) {
      final tok = (check.data?['token'] ?? parsed.secretOrToken).toString();
      final exp = (check.data?['expiresAt'] as num?)?.toInt() ?? 0;
      final serverName = (check.data?['serverName'] ?? Uri.parse(origin).host).toString();
      final devId = (check.data?['deviceId'] ?? '').toString();
      final profile = await store.upsertDevice(
        DeviceProfile(
          id: devId.isNotEmpty ? devId : origin,
          origin: origin,
          alias: serverName,
          token: tok,
          tokenExpiresAt: exp,
          deviceId: devId,
        ),
        setActive: true,
      );
      savedDevices.value = store.listDevices();
      await activateDevice(profile);
      return null;
    }

    final loginRes = await api.login(origin: origin, key: parsed.secretOrToken);
    if (!loginRes.ok || loginRes.data == null) {
      return loginRes.error.isNotEmpty ? loginRes.error : 'Connection failed';
    }
    final data = loginRes.data!;
    final profile = await store.upsertDevice(
      DeviceProfile(
        id: data.deviceId.isNotEmpty ? data.deviceId : origin,
        origin: origin,
        alias: data.serverName.isNotEmpty ? data.serverName : Uri.parse(origin).host,
        token: data.token,
        tokenExpiresAt: data.expiresAt,
        deviceId: data.deviceId,
      ),
      setActive: true,
    );
    savedDevices.value = store.listDevices();
    await activateDevice(profile);
    return null;
  }

  Future<void> activateDevice(DeviceProfile device, {String remotePeerDeviceId = ''}) async {
    live.stop();
    _searchDebounce?.cancel();
    _prefetchEpoch += 1;
    _detailRequestSeq += 1;
    _listQuerySeq += 1;
    for (final tok in _uploadTokens.values) {
      tok.cancel();
    }
    _uploadTokens.clear();
    _attachmentsBySession.clear();
    for (final n in _attNotifiers.values) {
      n.value = const <PendingAttachment>[];
    }
    composerAttachments.value = const <PendingAttachment>[];
    _detailCache.clear();
    stepDetailCache.clear();
    botShareDeliveriesByBot.clear();
    _botShareDeliveryLoading.clear();
    _botShareDeliveryFetchedAtMs.clear();
    _botShareProbedKeys.clear();
    botShareDeliveriesVersion.value += 1;
    _pendingDeltas.clear();
    _deltaFlushTimer?.cancel();
    _deltaFlushTimer = null;
    modelsByEngine.value = const <String, List<ModelOption>>{};
    defaultModelByEngine.value = const <String, String>{};
    quotaSnapshot.value = const <String, dynamic>{};
    skillsList.value = const <SkillItem>[];
    permModesByKey.value = const <String, PermModeState>{};
    tempFiles.value = const <Map<String, dynamic>>[];
    sharedBotContacts.value = const <Map<String, dynamic>>[];
    contactsState.value = const ContactsViewState();
    messagesFilterDrawerOpen.value = false;
    activeDetail.value = null;
    _subscribedSessionId = '';
    activeRemotePeerId.value = remotePeerDeviceId.trim();
    sessionsState.value = sessionsState.value.copyWith(
      sessions: const <SessionSummary>[],
      projectGroups: const <ProjectGroup>[],
      rooms: const <RoomSummary>[],
      showArchived: false,
      batchMode: false,
      selectedBatchIds: const <String>{},
      engineFilters: const <String>{},
      projectFilters: const <String>{},
      deviceFilters: const <String>{},
      runningOnly: false,
      statusFilter: '',
      searchQuery: '',
      loadingMore: false,
    );
    _clearSummaryNotifiers();

    await store.selectDevice(device.id);
    activeDevice.value = device;
    api.configure(
      baseUrl: device.origin,
      token: device.token,
      targetDeviceId: remotePeerDeviceId,
    );
    authenticated.value = true;

    // 1. Instant Cold Paint from disk snapshot BEFORE network round-trip
    final snapKey = _deviceScopeKey;
    final cachedBootRaw = await store.loadBootstrapSnapshot(snapKey);
    if (cachedBootRaw != null && cachedBootRaw.isNotEmpty) {
      try {
        final cached = await LocalMcpApiClient.decodeBootstrapOffThread(cachedBootRaw);
        sessionsState.value = sessionsState.value.copyWith(
          loading: false,
          serverName: cached.serverName,
          deviceId: cached.deviceId,
          serverVersion: cached.version,
          connectionMode: cached.connectionMode,
          sessions: cached.sessions,
          projectGroups: cached.projectGroups,
          rooms: cached.rooms,
          pendingQuestions: cached.pendingQuestions,
          pendingQuestionCount: cached.pendingQuestionCount,
          canDispatchAgents: cached.canDispatchAgents,
          publicShareEnabled: cached.publicShareEnabled,
          tempSessionsRoot: cached.tempSessionsRoot,
          allowedRoots: cached.allowedRoots,
          waitingCount: cached.waitingCount,
          runningCount: cached.runningCount,
          hasMoreSessions: cached.hasMoreSessions,
          nextOffset: cached.nextOffset,
          totalMatching: cached.totalMatching,
          error: '',
        );
        contactsState.value = contactsState.value.copyWith(engines: cached.engines);
        runningSendMode.value = cached.runningSendMode;
        agentIdleStopMinutes.value = cached.agentIdleStopMinutes;
        botMemoryEnabled.value = cached.botMemoryEnabled;
        _logPerf(
          'LMCP_LATENCY event=bootstrap_first_paint source=cache '
          'ms=${DateTime.now().millisecondsSinceEpoch - _appStartMs} '
          'sessions=${cached.sessions.length} totalMatching=${cached.totalMatching}',
        );
      } catch (_) {}
    } else {
      sessionsState.value = sessionsState.value.copyWith(
        loading: true,
        serverName: device.alias,
        deviceId: device.deviceId,
        error: '',
      );
    }

    // 2. SWR live refresh in background if cached, awaited if cold
    final refreshFuture = refreshBootstrap(force: true, snapshotKey: snapKey);
    if (cachedBootRaw == null) {
      await refreshFuture;
    } else {
      unawaited(refreshFuture);
    }

    live.start(
      baseUrl: device.origin,
      token: api.token,
      targetDeviceId: remotePeerDeviceId,
      sessionId: _subscribedSessionId,
    );
    unawaited(refreshContacts());
  }

  Future<void> selectPeerDevice(PeerDeviceInfo peer) async {
    final cur = activeDevice.value;
    if (cur == null) return;
    final target = peer.isSelf ? '' : peer.deviceId;
    await activateDevice(cur, remotePeerDeviceId: target);
  }

  Future<void> disconnectCurrent({bool removeSaved = false}) async {
    live.stop();
    _searchDebounce?.cancel();
    _deltaFlushTimer?.cancel();
    _deltaFlushTimer = null;
    _pendingDeltas.clear();
    botShareDeliveriesByBot.clear();
    _botShareDeliveryLoading.clear();
    _botShareDeliveryFetchedAtMs.clear();
    _botShareProbedKeys.clear();
    botShareDeliveriesVersion.value += 1;
    _detailCache.clear();
    stepDetailCache.clear();
    _attachmentsBySession.clear();
    composerAttachments.value = const <PendingAttachment>[];
    _subscribedSessionId = '';
    final cur = activeDevice.value;
    if (removeSaved && cur != null) {
      await store.removeDevice(cur.id);
    }
    savedDevices.value = store.listDevices();
    activeDevice.value = null;
    activeRemotePeerId.value = '';
    authenticated.value = false;
    activeDetail.value = null;
    sessionsState.value = const SessionsViewState();
    _clearSummaryNotifiers();
    sharedBotContacts.value = const <Map<String, dynamic>>[];
    contactsState.value = const ContactsViewState();
  }

  Future<void> removeSavedDevice(String id) async {
    await store.removeDevice(id);
    savedDevices.value = store.listDevices();
    if (activeDevice.value?.id == id) {
      final next = store.getActiveDevice();
      if (next != null) {
        await activateDevice(next);
      } else {
        await disconnectCurrent(removeSaved: false);
      }
    }
  }

  Future<void> refreshBootstrap({bool force = false, String snapshotKey = ''}) async {
    final view = sessionsState.value.sessionView;
    final res = await api.bootstrap(view: view, limit: 60, force: force);
    if (res.statusCode == 401) {
      if (_disposed) return;
      authenticated.value = false;
      live.stop();
      return;
    }
    if (_disposed) return;
    if (res.notModified) {
      if (sessionsState.value.loading) {
        sessionsState.value = sessionsState.value.copyWith(loading: false);
      }
      return;
    }
    if (res.ok && res.data != null) {
      final b = res.data!;
      sessionsState.value = sessionsState.value.copyWith(
        loading: false,
        serverName: b.serverName,
        deviceId: b.deviceId,
        serverVersion: b.version,
        connectionMode: b.connectionMode,
        sessions: b.sessions,
        projectGroups: b.projectGroups,
        rooms: b.rooms,
        pendingQuestions: b.pendingQuestions,
        pendingQuestionCount: b.pendingQuestionCount,
        canDispatchAgents: b.canDispatchAgents,
        publicShareEnabled: b.publicShareEnabled,
        tempSessionsRoot: b.tempSessionsRoot,
        allowedRoots: b.allowedRoots,
        waitingCount: b.waitingCount,
        runningCount: b.runningCount,
        hasMoreSessions: b.hasMoreSessions,
        nextOffset: b.nextOffset,
        totalMatching: b.totalMatching,
        error: '',
      );
      contactsState.value = contactsState.value.copyWith(engines: b.engines);
      runningSendMode.value = b.runningSendMode;
      agentIdleStopMinutes.value = b.agentIdleStopMinutes;
      botMemoryEnabled.value = b.botMemoryEnabled;
      _logPerf(
        'LMCP_LATENCY event=bootstrap_first_paint source=network '
        'ms=${DateTime.now().millisecondsSinceEpoch - _appStartMs} '
        'netMs=${res.networkMs} decodeMs=${res.decodeMs} '
        'kb=${(res.bytes / 1024).toStringAsFixed(1)} '
        'sessions=${b.sessions.length} totalMatching=${b.totalMatching}',
      );
      final curDev = activeDevice.value;
      if (curDev != null && res.rawJson.isNotEmpty) {
        final key = snapshotKey.isNotEmpty
            ? snapshotKey
            : (activeRemotePeerId.value.isEmpty ? curDev.id : '${curDev.id}__${activeRemotePeerId.value}');
        unawaited(store.saveBootstrapSnapshot(key, res.rawJson));
      }
      _scheduleTopSessionPrefetch(b.sessions);
    } else {
      sessionsState.value = sessionsState.value.copyWith(
        loading: false,
        error: res.error,
      );
    }
  }

  /// Silently prefetches the newest 4 sessions (`limit=15&prefetch=1`) after bootstrap
  /// and pre-warms their Markdown ASTs so tapping them paints on Frame 1 (< 16ms).
  void _scheduleTopSessionPrefetch(List<SessionSummary> sessions) {
    final epoch = ++_prefetchEpoch;
    final candidates = sessions.where((s) => !s.archived).take(4).toList(growable: false);
    if (candidates.isEmpty) return;
    unawaited(() async {
      await Future<void>.delayed(const Duration(milliseconds: 220));
      for (final s in candidates) {
        if (epoch != _prefetchEpoch || !authenticated.value) return;
        if (_detailCache.containsKey(s.id)) continue;
        final res = await api.fetchSessionDetail(s.id, limit: 15, prefetch: true);
        if (epoch != _prefetchEpoch) return;
        if (res.ok && res.data != null) {
          _putDetailCache(res.data!);
          IndustrialMarkdownView.prewarmBatch(
            res.data!.timeline.where((t) => t.kind == 'assistant').map((t) => t.text).toList(growable: false),
          );
          final dev = activeDevice.value;
          if (dev != null && res.rawJson.isNotEmpty) {
            unawaited(store.saveDetailSnapshot(_deviceScopeKey, s.id, res.rawJson));
          }
          _logPerf(
            'LMCP_LATENCY event=prefetch_ready sid=${s.id} '
            'netMs=${res.networkMs} decodeMs=${res.decodeMs} '
            'kb=${(res.bytes / 1024).toStringAsFixed(1)} items=${res.data!.timeline.length}',
          );
        }
      }
    }());
  }

  Future<void> refreshContacts() async {
    if (_disposed) return;
    contactsState.value = contactsState.value.copyWith(loading: true);
    final results = await Future.wait<dynamic>([
      api.fetchBots(),
      api.fetchPeers(),
      api.fetchSharedBotContacts(),
    ]);
    if (_disposed) return;
    final botsRes = results[0] as ApiResult<List<BotInfo>>;
    final peersRes = results[1] as ApiResult<List<PeerDeviceInfo>>;
    final sharedRes = results[2] as ApiResult<List<Map<String, dynamic>>>;
    contactsState.value = contactsState.value.copyWith(
      loading: false,
      bots: botsRes.ok && botsRes.data != null ? botsRes.data! : contactsState.value.bots,
      peers: peersRes.ok && peersRes.data != null ? peersRes.data! : contactsState.value.peers,
    );
    if (sharedRes.ok && sharedRes.data != null) {
      sharedBotContacts.value = sharedRes.data!;
    }
  }

  void setSearchQuery(String q) {
    if (sessionsState.value.searchQuery == q) return;
    sessionsState.value = sessionsState.value.copyWith(searchQuery: q);
    _searchDebounce?.cancel();
    _searchDebounce = Timer(const Duration(milliseconds: 260), () {
      if (authenticated.value) {
        unawaited(querySessionsFromBackend(reset: true));
      }
    });
  }

  Future<void> setSessionView(String view) async {
    if (view != 'recent' && view != 'projects') return;
    if (sessionsState.value.sessionView == view) return;
    sessionsState.value = sessionsState.value.copyWith(sessionView: view);
    await store.setSessionViewPref(view);
    await querySessionsFromBackend(reset: true);
  }

  void toggleEngineFilter(String engine) {
    final cur = Set<String>.from(sessionsState.value.engineFilters);
    if (engine == 'all') {
      cur.clear();
    } else if (!cur.add(engine)) {
      cur.remove(engine);
    }
    sessionsState.value = sessionsState.value.copyWith(engineFilters: cur);
    unawaited(querySessionsFromBackend(reset: true));
  }

  void clearEngineFilters() {
    sessionsState.value = sessionsState.value.copyWith(engineFilters: const <String>{});
    unawaited(querySessionsFromBackend(reset: true));
  }

  void toggleProjectFilter(String projectKey) {
    final cur = Set<String>.from(sessionsState.value.projectFilters);
    if (projectKey == 'all') {
      cur.clear();
    } else if (!cur.add(projectKey)) {
      cur.remove(projectKey);
    }
    sessionsState.value = sessionsState.value.copyWith(projectFilters: cur);
    unawaited(querySessionsFromBackend(reset: true));
  }

  void clearProjectFilters() {
    sessionsState.value = sessionsState.value.copyWith(projectFilters: const <String>{});
    unawaited(querySessionsFromBackend(reset: true));
  }

  void toggleDeviceFilter(String deviceId) {
    final cur = Set<String>.from(sessionsState.value.deviceFilters);
    if (deviceId == 'all') {
      cur.clear();
    } else if (!cur.add(deviceId)) {
      cur.remove(deviceId);
    }
    sessionsState.value = sessionsState.value.copyWith(deviceFilters: cur);
  }

  void setRunningOnly(bool v) {
    sessionsState.value = sessionsState.value.copyWith(runningOnly: v);
    unawaited(querySessionsFromBackend(reset: true));
  }

  void toggleStatusFilter(String status) {
    final next = sessionsState.value.statusFilter == status ? '' : status;
    sessionsState.value = sessionsState.value.copyWith(statusFilter: next);
    unawaited(querySessionsFromBackend(reset: true));
  }

  void setShowArchived(bool v) {
    sessionsState.value = sessionsState.value.copyWith(showArchived: v);
    if (v) {
      unawaited(querySessionsFromBackend(reset: true, archivedMode: true));
    } else {
      unawaited(querySessionsFromBackend(reset: true));
    }
  }

  Future<void> querySessionsFromBackend({bool reset = true, bool archivedMode = false}) async {
    final seq = ++_listQuerySeq;
    final st = sessionsState.value;
    final wantArchived = archivedMode || st.showArchived;
    final effView = (st.sessionView == 'projects' &&
            st.projectFilters.isEmpty &&
            st.searchQuery.trim().isEmpty &&
            !wantArchived)
        ? 'projects'
        : 'recent';
    final rawProjects = <String>[];
    for (final key in st.projectFilters) {
      if (key.isEmpty || key == 'all') continue;
      final matched = st.projectGroups.where((g) => g.key == key).firstOrNull;
      rawProjects.add(matched?.rawPath.isNotEmpty == true ? matched!.rawPath : key);
    }
    sessionsState.value = st.copyWith(loadingMore: !reset, loading: reset && st.sessions.isEmpty);
    final res = await api.fetchSessions(
      view: effView,
      search: st.searchQuery,
      engines: st.engineFilters.toList(growable: false),
      projects: rawProjects,
      runningOnly: st.runningOnly,
      status: st.statusFilter,
      limit: wantArchived ? 200 : (effView == 'recent' ? 60 : 0),
      offset: reset ? 0 : st.nextOffset,
      perProject: 5,
    );
    if (_disposed || seq != _listQuerySeq) return;
    final latest = sessionsState.value;
    if (res.ok && res.data != null) {
      final incoming = res.data!.sessions;
      final existingIds = latest.sessions.map((e) => e.id).toSet();
      final List<SessionSummary> nextList;
      if (wantArchived && reset) {
        final incIds = incoming.map((e) => e.id).toSet();
        nextList = <SessionSummary>[
          ...incoming,
          ...latest.sessions.where((e) => e.archived && !incIds.contains(e.id)),
        ];
      } else if (reset) {
        nextList = incoming;
      } else {
        nextList = <SessionSummary>[
          ...latest.sessions,
          ...incoming.where((e) => !existingIds.contains(e.id)),
        ];
      }
      final keepGroups = (st.projectFilters.isNotEmpty || st.searchQuery.trim().isNotEmpty || wantArchived) &&
          latest.projectGroups.isNotEmpty;
      sessionsState.value = latest.copyWith(
        loading: false,
        loadingMore: false,
        sessions: nextList,
        projectGroups: keepGroups
            ? latest.projectGroups
            : (res.data!.projectGroups.isNotEmpty ? res.data!.projectGroups : latest.projectGroups),
        hasMoreSessions: res.data!.hasMoreSessions,
        nextOffset: reset ? incoming.length : latest.nextOffset + incoming.length,
        totalMatching: res.data!.totalMatching,
        error: '',
      );
    } else {
      sessionsState.value = latest.copyWith(
        loading: false,
        loadingMore: false,
        error: res.ok ? latest.error : res.error,
      );
    }
  }

  Future<void> loadMoreProjectSessions(String projectKey, {int pageSize = 25}) async {
    final st = sessionsState.value;
    if (st.loadingMore) return;
    final grp = st.projectGroups.where((g) => g.key == projectKey).firstOrNull;
    final rawOverride = (grp?.rawPath.isNotEmpty == true ? grp!.rawPath : projectKey).trim();
    final loadedInProj = st.sessions.where((s) => s.projectKey == projectKey).length;
    sessionsState.value = st.copyWith(loadingMore: true);
    final res = await api.fetchSessions(
      view: 'projects',
      projectOverride: rawOverride,
      engines: st.engineFilters.toList(growable: false),
      runningOnly: st.runningOnly,
      status: st.statusFilter,
      offset: 0,
      limit: loadedInProj + pageSize,
    );
    final latest = sessionsState.value;
    if (res.ok && res.data != null) {
      final byId = <String, SessionSummary>{for (final s in latest.sessions) s.id: s};
      for (final s in res.data!.sessions) {
        byId[s.id] = s;
      }
      sessionsState.value = latest.copyWith(
        loadingMore: false,
        sessions: byId.values.toList(growable: false),
      );
    } else {
      sessionsState.value = latest.copyWith(loadingMore: false);
    }
  }

  Future<void> refreshPendingQuestions() async {
    final res = await api.fetchPendingQuestions(limit: 50);
    if (res.ok && res.data != null) {
      final list = res.data!;
      final pendingCount = list.where((q) => q.status == 'pending').length;
      sessionsState.value = sessionsState.value.copyWith(
        pendingQuestions: list,
        pendingQuestionCount: pendingCount,
      );
    }
  }

  Future<String?> submitPendingQuestionAnswer(
    String questionId, {
    List<String> selectedOptions = const <String>[],
    String freeText = '',
  }) async {
    final res = await api.answerQuestion(
      questionId,
      selectedOptions: selectedOptions,
      freeText: freeText,
    );
    if (!res.ok) {
      return res.error.isNotEmpty ? res.error : 'Failed to submit answer';
    }
    await refreshPendingQuestions();
    return null;
  }

  Future<String?> dismissPendingQuestion(String questionId) async {
    final res = await api.dismissQuestion(questionId);
    if (!res.ok) {
      return res.error.isNotEmpty ? res.error : 'Failed to dismiss question';
    }
    await refreshPendingQuestions();
    return null;
  }

  Future<String?> respondToSessionPermission({
    required SessionDetail detail,
    required Map<String, dynamic> perm,
    String optionId = '',
    bool? allow,
    bool cancelled = false,
    String scope = '',
    String userDenyInstruction = '',
    String interactionType = '',
    List<Map<String, dynamic>>? responses,
  }) async {
    final clientMsgId = 'fl_perm_${DateTime.now().microsecondsSinceEpoch}';
    final effType = interactionType.isNotEmpty
        ? interactionType
        : (perm['interactionType'] ?? '').toString();
    final stepIdxRaw = perm['stepIndex'];
    final stepIdx = stepIdxRaw is num ? stepIdxRaw.toInt() : int.tryParse('$stepIdxRaw');
    final res = await api.respondToPermission(
      sessionId: detail.id,
      clientMsgId: clientMsgId,
      taskId: (perm['taskId'] ?? detail.activeTaskId).toString(),
      requestId: (perm['requestId'] ?? '').toString(),
      optionId: optionId,
      allow: allow,
      cancelled: cancelled,
      interactionType: effType,
      trajectoryId: (perm['trajectoryId'] ?? '').toString(),
      stepIndex: stepIdx,
      scope: scope,
      userDenyInstruction: userDenyInstruction,
      absolutePathUri: (perm['absolutePathUri'] ?? '').toString(),
      proposedCommandLine: (perm['proposedCommandLine'] ?? '').toString(),
      responses: responses,
    );
    if (!res.ok) {
      return res.error.isNotEmpty ? res.error : 'Permission response failed';
    }
    final cur = activeDetail.value;
    if (cur != null && cur.id == detail.id) {
      final updated = effType == 'ask_question'
          ? cur.copyWith(pendingQuestion: null)
          : cur.copyWith(pendingPermission: null);
      _putDetailCache(updated);
      activeDetail.value = updated;
    }
    unawaited(refreshPendingQuestions());
    unawaited(refreshBootstrap(force: true));
    unawaited(
      api.fetchSessionDetail(detail.id, limit: 15, force: true).then((r) {
        if (!_disposed && r.ok && r.data != null && activeDetail.value?.id == detail.id) {
          final merged = _mergePreservingFailedOptimistic(activeDetail.value!, r.data!);
          _putDetailCache(merged);
          activeDetail.value = merged;
        }
      }),
    );
    return null;
  }

  void toggleListRefreshPaused() {
    sessionsState.value = sessionsState.value.copyWith(
      listRefreshPaused: !sessionsState.value.listRefreshPaused,
    );
  }

  void setBatchMode(bool enabled) {
    sessionsState.value = sessionsState.value.copyWith(
      batchMode: enabled,
      selectedBatchIds: enabled ? sessionsState.value.selectedBatchIds : const <String>{},
    );
  }

  void toggleBatchSelect(String sessionId) {
    final next = Set<String>.from(sessionsState.value.selectedBatchIds);
    if (!next.add(sessionId)) next.remove(sessionId);
    sessionsState.value = sessionsState.value.copyWith(selectedBatchIds: next);
  }

  void selectAllBatch(Iterable<String> ids) {
    sessionsState.value = sessionsState.value.copyWith(
      selectedBatchIds: Set<String>.from(ids),
    );
  }

  Future<void> batchArchiveSelected() async {
    final ids = sessionsState.value.selectedBatchIds.toList(growable: false);
    if (ids.isEmpty) return;
    for (final id in ids) {
      await archiveSession(id, true);
    }
    setBatchMode(false);
  }

  Future<void> loadMoreSessions({bool archived = false, bool reset = false}) async {
    await querySessionsFromBackend(reset: reset, archivedMode: archived);
  }

  Future<bool> pinSession(String id, {required bool pinned, String scope = ''}) async {
    final effScope = pinned ? (scope == 'project' ? 'project' : 'global') : '';
    final st = sessionsState.value;
    final prevList = st.sessions;
    final prevDetail = activeDetail.value;
    final updatedList = st.sessions
        .map((s) => s.id == id ? s.copyWith(pinned: pinned, pinScope: effScope, pinnedAt: pinned ? DateTime.now().millisecondsSinceEpoch : 0) : s)
        .toList(growable: false);
    sessionsState.value = st.copyWith(sessions: updatedList);
    if (activeDetail.value?.id == id) {
      activeDetail.value = activeDetail.value!.copyWith(pinned: pinned, pinScope: effScope);
    }
    final res = await api.pinSession(id: id, pinned: pinned, scope: effScope);
    if (!res.ok) {
      sessionsState.value = sessionsState.value.copyWith(sessions: prevList);
      if (prevDetail != null && prevDetail.id == id && activeDetail.value?.id == id) {
        activeDetail.value = prevDetail;
      }
      return false;
    }
    return true;
  }

  Future<bool> renameSession(String id, String title) async {
    final clean = title.trim();
    if (clean.isEmpty) return false;
    final res = await api.renameSession(id: id, title: clean);
    if (!res.ok) return false;
    final st = sessionsState.value;
    sessionsState.value = st.copyWith(
      sessions: st.sessions.map((s) => s.id == id ? s.copyWith(title: clean) : s).toList(growable: false),
    );
    if (activeDetail.value?.id == id) {
      activeDetail.value = activeDetail.value!.copyWith(title: clean);
    }
    return true;
  }

  Future<bool> archiveSession(String id, bool archived) async {
    final res = await api.archiveSession(id: id, archived: archived);
    if (!res.ok) return false;
    final st = sessionsState.value;
    sessionsState.value = st.copyWith(
      sessions: st.sessions.map((s) => s.id == id ? s.copyWith(archived: archived) : s).toList(growable: false),
    );
    if (activeDetail.value?.id == id) {
      activeDetail.value = activeDetail.value!.copyWith(archived: archived);
    }
    return true;
  }

  Future<({String? url, String error})> shareSessionWithError(String id) async {
    final res = await api.createPublicShare(id);
    if (!res.ok || res.data == null) {
      return (url: null, error: res.error.isNotEmpty ? res.error : 'HTTP ${res.statusCode}');
    }
    final d = res.data!;
    final rawUrl = (d['url'] ?? d['shareUrl'] ?? d['publicUrl'] ?? '').toString().trim();
    if (rawUrl.isNotEmpty) return (url: rawUrl, error: '');
    final share = d['share'];
    if (share is Map) {
      final nested = (share['url'] ?? share['shareUrl'] ?? '').toString().trim();
      if (nested.isNotEmpty) return (url: nested, error: '');
    }
    return (url: null, error: (d['error'] ?? 'Empty share URL').toString());
  }

  Future<String?> shareSession(String id) async {
    final r = await shareSessionWithError(id);
    return r.url;
  }

  Future<void> ensureModelsLoaded({bool refresh = false}) async {
    if (!refresh && modelsByEngine.value.isNotEmpty) return;
    final res = await api.fetchModels(refresh: refresh);
    if (!res.ok || res.data == null) return;
    final out = <String, List<ModelOption>>{};
    final defaults = <String, String>{};
    final rawEngines = res.data!['engines'] ?? res.data!['modelsByEngine'] ?? res.data!['catalog'];
    if (rawEngines is Map) {
      rawEngines.forEach((eng, val) {
        final engKey = eng.toString().toLowerCase();
        if (val is Map) {
          final dm = (val['defaultModel'] ?? '').toString().trim();
          if (dm.isNotEmpty) defaults[engKey] = dm;
        }
        final listRaw = val is Map ? (val['models'] ?? val['items'] ?? const []) : val;
        if (listRaw is List) {
          out[engKey] = listRaw
              .whereType<Map>()
              .map((e) => ModelOption.fromJson(Map<String, dynamic>.from(e)))
              .where((m) => m.id.isNotEmpty)
              .toList(growable: false);
        }
      });
    } else if (res.data!['models'] is Map) {
      (res.data!['models'] as Map).forEach((eng, val) {
        if (val is List) {
          out[eng.toString().toLowerCase()] = val
              .whereType<Map>()
              .map((e) => ModelOption.fromJson(Map<String, dynamic>.from(e)))
              .where((m) => m.id.isNotEmpty)
              .toList(growable: false);
        }
      });
    }
    modelsByEngine.value = out;
    if (defaults.isNotEmpty) defaultModelByEngine.value = defaults;
  }

  Future<void> ensureQuotaLoaded({bool refresh = false}) async {
    if (!refresh && quotaSnapshot.value.isNotEmpty) return;
    final res = await api.fetchQuota(refresh: refresh);
    if (res.ok && res.data != null) {
      quotaSnapshot.value = res.data!;
    }
  }

  Future<void> ensureSkillsLoaded() async {
    if (skillsList.value.isNotEmpty) return;
    final res = await api.fetchSkills();
    if (res.ok && res.data != null) {
      skillsList.value = res.data!;
    }
  }

  Future<PermModeState?> ensurePermModeLoaded(String engine, {String sessionId = ''}) async {
    final key = '${engine.toLowerCase()}::$sessionId';
    final hit = permModesByKey.value[key];
    if (hit != null) return hit;
    final res = await api.fetchPermissionMode(engine: engine, sessionId: sessionId);
    if (!res.ok || res.data == null) return null;
    final data = res.data!;
    final mode = (data['mode'] ?? data['preset'] ?? data['currentMode'] ?? 'balanced').toString();
    final rawOpts = data['options'] ?? data['presets'];
    final opts = rawOpts is List
        ? rawOpts
            .whereType<Map>()
            .map((e) => PermModeOption.fromJson(Map<String, dynamic>.from(e)))
            .where((o) => o.id.isNotEmpty)
            .toList(growable: false)
        : PermModeState.defaultOptions;
    final state = PermModeState(mode: mode, options: opts.isNotEmpty ? opts : PermModeState.defaultOptions);
    permModesByKey.value = <String, PermModeState>{...permModesByKey.value, key: state};
    return state;
  }

  Future<bool> updatePermMode(String engine, String mode, {String sessionId = ''}) async {
    final res = await api.setPermissionMode(engine: engine, mode: mode, sessionId: sessionId);
    if (!res.ok) return false;
    final key = '${engine.toLowerCase()}::$sessionId';
    final prev = permModesByKey.value[key];
    permModesByKey.value = <String, PermModeState>{
      ...permModesByKey.value,
      key: PermModeState(mode: mode, options: prev?.options ?? PermModeState.defaultOptions),
    };
    return true;
  }

  Future<Map<String, dynamic>?> fetchStepDetailCached(String sessionId, String stepId) async {
    final cacheKey = '$sessionId::$stepId';
    final hit = stepDetailCache[cacheKey];
    if (hit != null) return hit;
    final res = await api.fetchStepDetail(sessionId, stepId);
    if (res.ok && res.data != null) {
      stepDetailCache[cacheKey] = res.data!;
      return res.data!;
    }
    return null;
  }

  Future<void> refreshTempFiles() async {
    final res = await api.fetchTempFiles();
    if (res.ok && res.data != null) {
      tempFiles.value = res.data!;
    }
  }

  Future<int?> probeLinkRtt() async {
    final res = await api.pingRtt();
    if (res.ok && res.data != null) {
      linkStatus.value = LinkStatusSnapshot(state: linkStatus.value.state, rttMs: res.data!);
      return res.data!;
    }
    return null;
  }

  String buildSessionDeepLink(String sessionId) {
    final orig = Uri.encodeQueryComponent(api.baseUrl);
    final sid = Uri.encodeQueryComponent(sessionId);
    return 'localmcp://session?origin=$orig&sessionId=$sid';
  }

  String buildSessionWebLink(SessionSummary s) {
    return '${api.baseUrl}/remote/chat/${Uri.encodeComponent(s.engine)}/session/${Uri.encodeComponent(s.sessionId)}';
  }

  /// Opens a session with instant Frame-1 cached display + two-stage `limit=15` fetch.
  Future<void> openSession(SessionSummary summary) async {
    final t0 = DateTime.now().millisecondsSinceEpoch;
    final reqSeq = ++_detailRequestSeq;
    _subscribedSessionId = summary.id;
    _syncActiveComposerAttachments(summary.id);
    live.updateSubscription(sessionId: summary.id);

    final cached = _detailCache[summary.id];
    if (cached != null) {
      _detailCache.remove(summary.id);
      _detailCache[summary.id] = cached;
      activeDetail.value = cached;
      detailLoading.value = false;
      _logPerf(
        'LMCP_LATENCY event=session_open sid=${summary.id} cacheHit=true '
        'totalMs=${DateTime.now().millisecondsSinceEpoch - t0} items=${cached.timeline.length}',
      );
    } else {
      activeDetail.value = SessionDetail.fromSummary(summary);
      detailLoading.value = true;
      // Check disk snapshot for instant fallback before network finishes
      final dev = activeDevice.value;
      if (dev != null) {
        final rawSnap = await store.loadDetailSnapshot(_deviceScopeKey, summary.id);
        if (rawSnap != null && reqSeq == _detailRequestSeq && activeDetail.value?.timeline.isEmpty == true) {
          try {
            final snapDetail = await LocalMcpApiClient.decodeSessionDetailOffThread(rawSnap);
            _putDetailCache(snapDetail);
            activeDetail.value = snapDetail;
            detailLoading.value = false;
            _logPerf(
              'LMCP_LATENCY event=session_open sid=${summary.id} cacheHit=disk '
              'totalMs=${DateTime.now().millisecondsSinceEpoch - t0} items=${snapDetail.timeline.length}',
            );
          } catch (_) {}
        }
      }
    }

    final res = await api.fetchSessionDetail(summary.id, limit: 15);
    if (reqSeq != _detailRequestSeq) return;
    detailLoading.value = false;
    if (res.ok && res.data != null) {
      final prev = activeDetail.value;
      final merged = (prev != null && prev.id == summary.id)
          ? _mergePreservingFailedOptimistic(prev, res.data!)
          : res.data!;
      final unchangedFromCache = prev != null &&
          prev.id == merged.id &&
          prev.version == merged.version &&
          prev.newestSeq == merged.newestSeq &&
          prev.status == merged.status &&
          prev.queuedCount == merged.queuedCount &&
          prev.timeline.length == merged.timeline.length &&
          prev.activeBackgroundTasks.length == merged.activeBackgroundTasks.length &&
          prev.pendingPermission == merged.pendingPermission &&
          prev.pendingQuestion == merged.pendingQuestion &&
          prev.lastError == merged.lastError;
      _putDetailCache(merged);
      if (!unchangedFromCache) {
        activeDetail.value = merged;
      }
      final dev = activeDevice.value;
      if (dev != null && res.rawJson.isNotEmpty) {
        unawaited(store.saveDetailSnapshot(_deviceScopeKey, summary.id, res.rawJson));
      }
      final stepCount = merged.timeline.fold<int>(0, (s, it) => s + it.steps.length);
      _logPerf(
        'LMCP_LATENCY event=session_open sid=${summary.id} cacheHit=${cached != null ? "swr" : "false"} '
        'netMs=${res.networkMs} decodeMs=${res.decodeMs} '
        'totalMs=${DateTime.now().millisecondsSinceEpoch - t0} '
        'kb=${(res.bytes / 1024).toStringAsFixed(1)} items=${merged.timeline.length} steps=$stepCount',
      );
    }
  }

  void closeSessionView() {
    _subscribedSessionId = '';
    live.updateSubscription(sessionId: '');
  }

  Future<void> loadOlderMessages() async {
    final cur = activeDetail.value;
    if (cur == null || !cur.hasOlder || cur.oldestSeq <= 1) return;
    final t0 = DateTime.now().millisecondsSinceEpoch;
    final res = await api.fetchSessionDetail(cur.id, limit: 25, before: cur.oldestSeq, force: true);
    if (!res.ok || res.data == null) return;
    final currentNow = activeDetail.value;
    if (currentNow == null || currentNow.id != cur.id) return;
    final older = res.data!.timeline;
    if (older.isEmpty) {
      final updated = currentNow.copyWith(hasOlder: false);
      _putDetailCache(updated);
      activeDetail.value = updated;
      return;
    }
    final existingSeqs = currentNow.timeline.map((e) => e.seq).toSet();
    final merged = <TimelineItem>[
      ...older.where((e) => !existingSeqs.contains(e.seq)),
      ...currentNow.timeline,
    ];
    final nextOldest = merged.isNotEmpty ? merged.first.seq : currentNow.oldestSeq;
    final updated = currentNow.copyWith(
      timeline: merged,
      oldestSeq: nextOldest,
      hasOlder: nextOldest > 1 && res.data!.hasOlder,
    );
    _putDetailCache(updated);
    activeDetail.value = updated;
    _logPerf(
      'LMCP_LATENCY event=load_older sid=${cur.id} netMs=${res.networkMs} '
      'decodeMs=${res.decodeMs} totalMs=${DateTime.now().millisecondsSinceEpoch - t0} '
      'added=${older.length} totalItems=${merged.length}',
    );
  }

  // ---- Media Compression & Streaming Chunked Upload Queue ----

  Future<void> enqueueFilesForUpload(
    List<String> paths, {
    String? sessionId,
    String? cwd,
    bool forcePdfCompress = false,
  }) async {
    final curDetail = activeDetail.value;
    final targetSid = (sessionId ?? curDetail?.id ?? draftSessionKey).trim();
    final scopeKey = _attachmentScopeKey(targetSid);
    final effServerSid = targetSid == draftSessionKey ? '' : targetSid;
    final effCwd = cwd ?? (targetSid == draftSessionKey ? '' : (curDetail?.cwd ?? ''));
    final newItems = <PendingAttachment>[];
    for (final rawPath in paths) {
      final f = File(rawPath);
      if (!await f.exists()) continue;
      final size = await f.length();
      final name = rawPath.split(RegExp(r'[/\\]')).last;
      final id = 'att_${DateTime.now().microsecondsSinceEpoch}_${newItems.length}';
      newItems.add(
        PendingAttachment(
          id: id,
          name: name,
          kind: MediaPipeline.classifyPath(rawPath),
          localPath: rawPath,
          originalBytes: size,
          finalBytes: size,
          stage: AttachmentStage.queued,
        ),
      );
    }
    if (newItems.isEmpty) return;
    final curList = _attachmentsBySession[scopeKey] ?? const <PendingAttachment>[];
    _setAttachmentsForKey(scopeKey, <PendingAttachment>[...curList, ...newItems]);

    // Images compress concurrently (max 3 workers); video & PDF run sequentially to keep memory tight.
    final images = newItems.where((e) => e.kind == AttachmentKind.image).toList(growable: false);
    final others = newItems.where((e) => e.kind != AttachmentKind.image).toList(growable: false);

    if (images.isNotEmpty) {
      await MediaPipeline.runWithConcurrency<PendingAttachment, void>(images, 3, (item, _) async {
        await _processAndUploadSingleAttachment(
          item,
          scopeKey: scopeKey,
          sid: effServerSid,
          cwd: effCwd,
          forcePdf: false,
        );
      });
    }
    for (final item in others) {
      await _processAndUploadSingleAttachment(
        item,
        scopeKey: scopeKey,
        sid: effServerSid,
        cwd: effCwd,
        forcePdf: forcePdfCompress,
      );
    }
  }

  Future<void> _processAndUploadSingleAttachment(
    PendingAttachment item, {
    required String scopeKey,
    required String sid,
    required String cwd,
    required bool forcePdf,
  }) async {
    void updateItem(PendingAttachment Function(PendingAttachment cur) fn) {
      final list = _attachmentsBySession[scopeKey] ?? const <PendingAttachment>[];
      final idx = list.indexWhere((e) => e.id == item.id);
      if (idx < 0) return;
      final next = List<PendingAttachment>.from(list);
      next[idx] = fn(list[idx]);
      _setAttachmentsForKey(scopeKey, next);
    }

    final token = UploadCancelToken();
    _uploadTokens[item.id] = token;

    try {
      String uploadPath = item.localPath;
      String mime = 'application/octet-stream';
      int finalBytes = item.originalBytes;
      bool compressed = false;
      int compressMs = 0;

      if (item.kind == AttachmentKind.image ||
          item.kind == AttachmentKind.video ||
          item.kind == AttachmentKind.pdf) {
        updateItem((c) => c.copyWith(stage: AttachmentStage.compressing, progress: 0.0));
        final MediaCompressResult cRes;
        if (item.kind == AttachmentKind.image) {
          cRes = await MediaPipeline.compressImage(item.localPath);
        } else if (item.kind == AttachmentKind.video) {
          cRes = await MediaPipeline.compressVideo(item.localPath, maxHeight: 720);
        } else {
          cRes = await MediaPipeline.compressPdf(item.localPath, force: forcePdf);
        }
        uploadPath = cRes.outputPath;
        mime = cRes.mimeType;
        finalBytes = cRes.finalBytes;
        compressed = cRes.compressed;
        compressMs = cRes.durationMs;
      }

      if (token.cancelled) return;
      updateItem(
        (c) => c.copyWith(
          localPath: uploadPath,
          finalBytes: finalBytes,
          compressed: compressed,
          durationMs: compressMs,
          stage: AttachmentStage.uploading,
          progress: 0.0,
        ),
      );

      final swUp = Stopwatch()..start();
      final upRes = await api.uploadAttachmentChunked(
        file: File(uploadPath),
        fileName: item.name,
        mimeType: mime,
        sessionId: sid,
        cwd: cwd,
        weakNet: isWeakNetwork,
        cancelToken: token,
        onProgress: (p, _, _) {
          updateItem((c) => c.copyWith(progress: p));
        },
      );
      swUp.stop();
      if (upRes.ok && upRes.data != null) {
        updateItem(
          (c) => c.copyWith(
            stage: AttachmentStage.ready,
            progress: 1.0,
            serverAttachment: upRes.data,
          ),
        );
        _logPerf(
          'LMCP_MEDIA kind=${item.kind.name} name=${item.name} '
          'origBytes=${item.originalBytes} finalBytes=$finalBytes '
          'compressed=$compressed compressMs=$compressMs uploadMs=${swUp.elapsedMilliseconds}',
        );
      } else {
        updateItem(
          (c) => c.copyWith(
            stage: AttachmentStage.error,
            error: upRes.error.isNotEmpty ? upRes.error : 'Upload failed',
          ),
        );
      }
    } catch (e) {
      updateItem((c) => c.copyWith(stage: AttachmentStage.error, error: e.toString()));
    } finally {
      _uploadTokens.remove(item.id);
    }
  }

  void removeAttachment(String id, {String? sessionId}) {
    final tok = _uploadTokens.remove(id);
    tok?.cancel();
    final scopeKey = _attachmentScopeKey(sessionId);
    final cur = _attachmentsBySession[scopeKey] ?? const <PendingAttachment>[];
    _setAttachmentsForKey(scopeKey, cur.where((e) => e.id != id).toList(growable: false));
  }

  void setAttachmentsForSession(String sessionId, List<PendingAttachment> next) {
    _setAttachmentsForKey(_attachmentScopeKey(sessionId), List<PendingAttachment>.from(next));
  }

  void removeAttachmentsByIds(String sessionId, Set<String> ids) {
    if (ids.isEmpty) return;
    final scopeKey = _attachmentScopeKey(sessionId);
    final cur = _attachmentsBySession[scopeKey] ?? const <PendingAttachment>[];
    _setAttachmentsForKey(
      scopeKey,
      cur.where((e) => !ids.contains(e.id)).toList(growable: false),
    );
  }

  void clearReadyAttachmentsForSession(String sessionId) {
    final scopeKey = _attachmentScopeKey(sessionId);
    final cur = _attachmentsBySession[scopeKey] ?? const <PendingAttachment>[];
    _setAttachmentsForKey(scopeKey, cur.where((e) => e.stage != AttachmentStage.ready).toList(growable: false));
  }

  /// Loopback-only automated benchmark runner invoked via `localmcp://bench-media`
  /// when built with `LMCP_PERF_LOG=true`. Runs real NativeMediaCompressor + real
  /// chunked uploads directly from the app's external cache directory.
  Future<void> runAutomatedMediaBench({bool weakNet = false}) async {
    if (!perfLogEnabled) return;
    final extDir = await MediaPipeline.getWorkTempDir();
    final benchRoot = Directory('${Directory(extDir).parent.path}/lmcp_bench');
    if (!await benchRoot.exists()) {
      _logPerf('LMCP_BENCH_RESULT ok=false error=missing_bench_dir path=${benchRoot.path}');
      return;
    }

    final report = <String, dynamic>{'weakNet': weakNet};

    // 1. Multi-Image batch compression (all *.png/*.jpg in bench/images)
    final imgDir = Directory('${benchRoot.path}/images');
    if (await imgDir.exists()) {
      final imgFiles = await imgDir
          .list()
          .where((e) => e is File && MediaPipeline.classifyPath(e.path) == AttachmentKind.image)
          .cast<File>()
          .toList();
      imgFiles.sort((a, b) => a.path.compareTo(b.path));
      final sw = Stopwatch()..start();
      var origTotal = 0;
      var finalTotal = 0;
      var compressedCount = 0;
      final outPaths = <String>[];
      await MediaPipeline.runWithConcurrency<File, void>(imgFiles, 3, (f, _) async {
        final r = await MediaPipeline.compressImage(f.path);
        origTotal += r.originalBytes;
        finalTotal += r.finalBytes;
        if (r.compressed) compressedCount += 1;
        outPaths.add(r.outputPath);
      });
      sw.stop();
      final swUp = Stopwatch()..start();
      var uploadOkCount = 0;
      var imageUploadErr = '';
      for (final p in outPaths.take(4)) {
        final upRes = await api.uploadAttachmentChunked(
          file: File(p),
          fileName: p.split(Platform.pathSeparator).last,
          mimeType: 'image/webp',
          weakNet: weakNet,
        );
        if (upRes.ok) {
          uploadOkCount += 1;
        } else if (imageUploadErr.isEmpty) {
          imageUploadErr = upRes.error;
        }
      }
      swUp.stop();
      report['images'] = <String, dynamic>{
        'count': imgFiles.length,
        'compressedCount': compressedCount,
        'origMb': (origTotal / 1048576).toStringAsFixed(2),
        'finalMb': (finalTotal / 1048576).toStringAsFixed(2),
        'savedPct': origTotal > 0 ? (((origTotal - finalTotal) / origTotal) * 100).round() : 0,
        'compressTotalMs': sw.elapsedMilliseconds,
        'sampleUpload4Ms': swUp.elapsedMilliseconds,
        'uploadOkCount': uploadOkCount,
        'uploadErr': imageUploadErr,
        'chunkSizeKb': MediaPipeline.pickChunkSize(weakNet: weakNet) ~/ 1024,
        'chunkConcurrency': MediaPipeline.pickChunkConcurrency(weakNet: weakNet),
      };
      _logPerf('LMCP_BENCH_PART part=images data=${report['images']}');
    }

    // 2. Real 1080p MP4 hardware video compression + chunked upload
    final vidFile = File('${benchRoot.path}/test_1080p.mp4');
    if (await vidFile.exists()) {
      final vRes = await MediaPipeline.compressVideo(vidFile.path, maxHeight: 720);
      final swUp = Stopwatch()..start();
      final upRes = await api.uploadAttachmentChunked(
        file: File(vRes.outputPath),
        fileName: 'bench_720p.mp4',
        mimeType: 'video/mp4',
        weakNet: weakNet,
      );
      swUp.stop();
      report['video'] = <String, dynamic>{
        'compressed': vRes.compressed,
        'origMb': (vRes.originalBytes / 1048576).toStringAsFixed(2),
        'finalMb': (vRes.finalBytes / 1048576).toStringAsFixed(2),
        'savedPct': vRes.originalBytes > 0
            ? (((vRes.originalBytes - vRes.finalBytes) / vRes.originalBytes) * 100).round()
            : 0,
        'compressMs': vRes.durationMs,
        'uploadOk': upRes.ok,
        'uploadMs': swUp.elapsedMilliseconds,
        'uploadErr': upRes.error,
        'compressErr': vRes.error,
        'chunkSizeKb': MediaPipeline.pickChunkSize(weakNet: weakNet) ~/ 1024,
        'chunkConcurrency': MediaPipeline.pickChunkConcurrency(weakNet: weakNet),
      };
      _logPerf('LMCP_BENCH_PART part=video data=${report['video']}');
    }

    // 3. Large scanned PDF streaming compression + chunked upload
    final pdfFile = File('${benchRoot.path}/test_large.pdf');
    if (await pdfFile.exists()) {
      final pRes = await MediaPipeline.compressPdf(pdfFile.path, force: true);
      final swUp = Stopwatch()..start();
      final upRes = await api.uploadAttachmentChunked(
        file: File(pRes.outputPath),
        fileName: 'bench_compressed.pdf',
        mimeType: 'application/pdf',
        weakNet: weakNet,
      );
      swUp.stop();
      report['pdf'] = <String, dynamic>{
        'compressed': pRes.compressed,
        'pageCount': pRes.pageCount,
        'origMb': (pRes.originalBytes / 1048576).toStringAsFixed(2),
        'finalMb': (pRes.finalBytes / 1048576).toStringAsFixed(2),
        'savedPct': pRes.originalBytes > 0
            ? (((pRes.originalBytes - pRes.finalBytes) / pRes.originalBytes) * 100).round()
            : 0,
        'compressMs': pRes.durationMs,
        'uploadOk': upRes.ok,
        'uploadMs': swUp.elapsedMilliseconds,
        'uploadErr': upRes.error,
        'skippedReason': pRes.skippedReason,
        'chunkSizeKb': MediaPipeline.pickChunkSize(weakNet: weakNet) ~/ 1024,
        'chunkConcurrency': MediaPipeline.pickChunkConcurrency(weakNet: weakNet),
      };
      _logPerf('LMCP_BENCH_PART part=pdf data=${report['pdf']}');
    }

    _logPerf('LMCP_BENCH_DONE ok=true');
  }

  SessionDetail _mergePreservingFailedOptimistic(SessionDetail local, SessionDetail incoming) {
    final serverClientIds = incoming.timeline
        .map((t) => t.clientMsgId)
        .where((id) => id.isNotEmpty)
        .toSet();
    final keptLocal = local.timeline
        .where(
          (t) =>
              t.optimistic &&
              t.optimisticError.isNotEmpty &&
              (t.clientMsgId.isEmpty || !serverClientIds.contains(t.clientMsgId)),
        )
        .toList(growable: false);
    if (keptLocal.isEmpty) return incoming;
    return incoming.copyWith(
      timeline: <TimelineItem>[...incoming.timeline, ...keptLocal],
    );
  }

  Future<String?> sendPrompt(
    String rawPrompt, {
    String? reuseClientMsgId,
    List<String>? skillsOverride,
    List<Map<String, dynamic>>? attachmentsOverride,
  }) async {
    final cur = activeDetail.value;
    final text = rawPrompt.trim();
    final scopeKey = cur != null ? _attachmentScopeKey(cur.id) : '';
    final sessionAtts = cur != null
        ? (_attachmentsBySession[scopeKey] ?? const <PendingAttachment>[])
        : const <PendingAttachment>[];
    final sentAttachmentIds = <String>{};
    final readyAtts = attachmentsOverride ??
        () {
          final out = <Map<String, dynamic>>[];
          for (final a in sessionAtts) {
            if (a.stage == AttachmentStage.ready && a.serverAttachment != null) {
              sentAttachmentIds.add(a.id);
              out.add(a.serverAttachment!);
            }
          }
          return out;
        }();
    final effSkills = List<String>.from(
      skillsOverride ?? (cur != null ? selectedSkillsForSession(cur.id) : const <String>[]),
    );
    if (cur == null || (text.isEmpty && readyAtts.isEmpty)) return null;

    final clientMsgId = (reuseClientMsgId != null && reuseClientMsgId.isNotEmpty)
        ? reuseClientMsgId
        : 'fl_${DateTime.now().microsecondsSinceEpoch}';
    final existingIdx = cur.timeline.indexWhere(
      (t) => t.optimistic && t.clientMsgId == clientMsgId,
    );
    final optimistic = TimelineItem(
      kind: 'user',
      seq: existingIdx >= 0 ? cur.timeline[existingIdx].seq : cur.newestSeq + 1,
      text: text,
      time: DateTime.now().toIso8601String(),
      isStageReply: false,
      active: false,
      settled: true,
      hasFinalOutput: false,
      unrecoveredError: false,
      count: 0,
      thinkingCount: 0,
      durationMs: 0,
      steps: const <ToolStep>[],
      toEngine: '',
      toModel: '',
      optimistic: true,
      optimisticError: '',
      attachments: readyAtts,
      clientMsgId: clientMsgId,
      retrySkills: effSkills,
    );
    final nextTl = List<TimelineItem>.from(cur.timeline);
    if (existingIdx >= 0) {
      nextTl[existingIdx] = optimistic;
    } else {
      nextTl.add(optimistic);
    }
    activeDetail.value = cur.copyWith(timeline: nextTl);
    sending.value = true;

    final isSteer = cur.status == 'running' && runningSendMode.value == 'steer';
    final isQueue = cur.status == 'running' && runningSendMode.value == 'queue';

    final res = await api.sendToSession(
      id: cur.id,
      prompt: text,
      clientMsgId: clientMsgId,
      steer: isSteer,
      forceQueue: isQueue,
      model: selectedModelForSession(cur.id),
      effort: selectedEffortForSession(cur.id),
      skills: effSkills.isNotEmpty ? effSkills : null,
      attachments: readyAtts.isNotEmpty ? readyAtts : null,
    );
    if (_disposed) return null;
    sending.value = false;
    if (!res.ok) {
      final errMsg = res.error.isNotEmpty ? res.error : 'Send failed';
      final latest = activeDetail.value;
      if (latest != null && latest.id == cur.id) {
        final failedList = latest.timeline
            .map((t) => (t.optimistic && t.clientMsgId == clientMsgId)
                ? t.copyWith(optimisticError: errMsg)
                : t)
            .toList(growable: false);
        activeDetail.value = latest.copyWith(timeline: failedList);
      }
      return errMsg;
    }

    // Remove only the exact attachments, draft text, and skills belonging to this confirmed send.
    if (attachmentsOverride == null) {
      removeAttachmentsByIds(cur.id, sentAttachmentIds);
    }
    if (reuseClientMsgId == null || reuseClientMsgId.isEmpty) {
      if (draftForSession(cur.id).trim() == text) {
        clearDraftForSession(cur.id);
      }
      if (effSkills.isNotEmpty) {
        final sentSkillSet = effSkills.toSet();
        final remaining = selectedSkillsForSession(cur.id)
            .where((s) => !sentSkillSet.contains(s))
            .toList(growable: false);
        setSelectedSkillsForSession(cur.id, remaining);
      }
    }
    // Always remove the confirmed optimistic bubble so server detail/delta never leaves a duplicate
    // even when the backend user item omits clientMsgId.
    final latest = activeDetail.value;
    if (latest != null && latest.id == cur.id) {
      activeDetail.value = latest.copyWith(
        timeline: latest.timeline
            .where((t) => !(t.optimistic && t.clientMsgId == clientMsgId))
            .toList(growable: false),
      );
    }
    unawaited(
      api.fetchSessionDetail(cur.id, limit: 15, force: true).then((detailRes) {
        if (!_disposed && detailRes.ok && detailRes.data != null && activeDetail.value?.id == cur.id) {
          final merged = _mergePreservingFailedOptimistic(activeDetail.value!, detailRes.data!);
          _putDetailCache(merged);
          activeDetail.value = merged;
        }
      }),
    );
    return null;
  }

  void dismissFailedMessage(String sessionId, String clientMsgId) {
    final cur = activeDetail.value;
    if (cur == null || cur.id != sessionId) return;
    activeDetail.value = cur.copyWith(
      timeline: cur.timeline
          .where((t) => !(t.optimistic && t.clientMsgId == clientMsgId))
          .toList(growable: false),
    );
  }

  Future<({bool ok, String prompt, String error})> steerQueuedMessage(
    String sessionId,
    String entryId,
  ) async {
    final res = await api.steerQueuedMessage(sessionId, entryId);
    final data = res.data ?? const <String, dynamic>{};
    final restored = data['restored'] == true;
    if (res.ok && !restored) {
      final cur = activeDetail.value;
      if (cur != null && cur.id == sessionId) {
        final rawQ = data['queuedItems'];
        final nextQ = rawQ is List
            ? rawQ.whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList(growable: false)
            : cur.queuedMessages.where((e) => (e['id'] ?? '').toString() != entryId).toList(growable: false);
        activeDetail.value = cur.copyWith(
          queuedMessages: nextQ,
          queuedCount: (data['queuedCount'] as num?)?.toInt() ?? nextQ.length,
        );
      }
      unawaited(
        api.fetchSessionDetail(sessionId, limit: 15, force: true).then((r) {
          if (!_disposed && r.ok && r.data != null && activeDetail.value?.id == sessionId) {
            final merged = _mergePreservingFailedOptimistic(activeDetail.value!, r.data!);
            _putDetailCache(merged);
            activeDetail.value = merged;
          }
        }),
      );
      return (ok: true, prompt: (data['prompt'] ?? '').toString(), error: '');
    }
    return (ok: false, prompt: '', error: res.error.isNotEmpty ? res.error : 'Live steer unavailable');
  }

  Future<({bool ok, String prompt, String error})> removeQueuedMessage(
    String sessionId,
    String entryId,
  ) async {
    final res = await api.removeQueuedMessage(sessionId, entryId);
    final data = res.data ?? const <String, dynamic>{};
    if (res.ok) {
      final cur = activeDetail.value;
      if (cur != null && cur.id == sessionId) {
        final rawQ = data['queuedItems'];
        final nextQ = rawQ is List
            ? rawQ.whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList(growable: false)
            : cur.queuedMessages.where((e) => (e['id'] ?? '').toString() != entryId).toList(growable: false);
        activeDetail.value = cur.copyWith(
          queuedMessages: nextQ,
          queuedCount: (data['queuedCount'] as num?)?.toInt() ?? nextQ.length,
        );
      }
      return (ok: true, prompt: (data['prompt'] ?? '').toString(), error: '');
    }
    return (ok: false, prompt: '', error: res.error.isNotEmpty ? res.error : 'Remove failed');
  }

  Future<String?> clearSessionQueue(String sessionId) async {
    final res = await api.clearQueue(sessionId);
    if (!res.ok) return res.error.isNotEmpty ? res.error : 'Failed to clear queue';
    final cur = activeDetail.value;
    if (cur != null && cur.id == sessionId) {
      activeDetail.value = cur.copyWith(queuedMessages: const <Map<String, dynamic>>[], queuedCount: 0);
    }
    return null;
  }

  Future<String?> stopActiveSession() async {
    final cur = activeDetail.value;
    if (cur == null) return null;
    final res = await api.stopSession(cur.id);
    if (!res.ok) {
      return res.error.isNotEmpty ? res.error : 'Stop failed (${res.statusCode})';
    }
    return null;
  }

  Future<void> setThemeModePref(String pref) async {
    themePref.value = pref;
    themeMode.value = _parseThemeMode(pref);
    await store.setThemeModePref(pref);
  }

  Future<void> setLocalePref(String pref) async {
    localePref.value = pref;
    copy.value = await AppCopy.load(pref);
    await store.setLocalePref(pref);
  }

  void _handleTokenRenewed(String token, int expiresAt) {
    live.updateToken(token);
    final cur = activeDevice.value;
    if (cur == null) return;
    final next = cur.copyWith(token: token, tokenExpiresAt: expiresAt);
    activeDevice.value = next;
    unawaited(store.upsertDevice(next, setActive: false));
  }

  void handleLiveMessage(Map<String, dynamic> msg) => _handleLiveMessage(msg);

  void _handleLiveMessage(Map<String, dynamic> msg) {
    final type = (msg['type'] ?? '').toString();
    if (type == 'connected') {
      final renewed = (msg['renewedToken'] ?? '').toString().trim();
      if (renewed.isNotEmpty) {
        final exp = (msg['expiresAt'] as num?)?.toInt() ?? 0;
        api.updateToken(renewed);
        _handleTokenRenewed(renewed, exp);
      }
      return;
    }
    if (type == 'auth_revoked') {
      authenticated.value = false;
      live.stop();
      return;
    }
    if (type == 'session_delta') {
      _enqueueSessionDelta(msg);
      return;
    }
    if (type == 'bots_updated' || type.startsWith('peer_')) {
      unawaited(refreshContacts());
      return;
    }
    if (type.startsWith('room_') || type.startsWith('question_')) {
      unawaited(refreshBootstrap(force: true));
    }
  }

  void _enqueueSessionDelta(Map<String, dynamic> delta) {
    final sid = (delta['sessionId'] ?? '').toString().trim();
    if (sid.isEmpty || _disposed) return;
    final prev = _pendingDeltas[sid];
    if (prev == null) {
      _pendingDeltas[sid] = Map<String, dynamic>.from(delta);
    } else {
      final merged = Map<String, dynamic>.from(prev);
      final ids = <String>{};
      void collectIds(Map<String, dynamic> m) {
        final single = (m['clientMsgId'] ?? '').toString().trim();
        if (single.isNotEmpty) ids.add(single);
        final list = m['clientMsgIds'];
        if (list is List) {
          for (final item in list) {
            final c = item.toString().trim();
            if (c.isNotEmpty) ids.add(c);
          }
        }
      }
      collectIds(prev);
      collectIds(delta);
      merged.addAll(delta);
      if (ids.isNotEmpty) {
        merged['clientMsgIds'] = ids.toList(growable: false);
      }
      _pendingDeltas[sid] = merged;
    }
    _deltaFlushTimer ??= Timer(deltaCoalesceWindow, _flushPendingDeltas);
  }

  void _flushPendingDeltas() {
    _deltaFlushTimer?.cancel();
    _deltaFlushTimer = null;
    if (_disposed || _pendingDeltas.isEmpty) return;
    final batch = List<Map<String, dynamic>>.from(_pendingDeltas.values);
    _pendingDeltas.clear();
    for (final delta in batch) {
      _applySessionDelta(delta);
    }
  }

  void _applySessionDelta(Map<String, dynamic> delta) {
    final sid = (delta['sessionId'] ?? '').toString().trim();
    if (sid.isEmpty) return;

    final st = sessionsState.value;
    final idx = st.sessions.indexWhere((s) => s.id == sid);
    if (idx >= 0) {
      final existing = st.sessions[idx];
      final nextStatus = (delta['status'] ?? existing.status).toString();
      final nextQueued = (delta['queuedCount'] as num?)?.toInt() ?? existing.queuedCount;
      final nextCanStop = delta['canStop'] != null ? delta['canStop'] == true : existing.canStop;
      final nextUpdatedAt = (delta['updatedAt'] ?? existing.updatedAt).toString();
      if (existing.status != nextStatus ||
          existing.queuedCount != nextQueued ||
          existing.canStop != nextCanStop ||
          existing.updatedAt != nextUpdatedAt) {
        final updatedRow = existing.copyWith(
          status: nextStatus,
          queuedCount: nextQueued,
          canStop: nextCanStop,
          updatedAt: nextUpdatedAt,
        );
        // Update row notifier and backing list in-place without replacing sessionsState.value
        // so streaming updates repaint only this single row and never revert on UI-only state edits.
        final rowNotifier = _summaryNotifiers[sid];
        if (rowNotifier != null) {
          rowNotifier.value = updatedRow;
          _deltaSummaryOverrides[sid] = updatedRow;
          try {
            st.sessions[idx] = updatedRow;
          } on UnsupportedError {
            // Unmodifiable const list in tests: _deltaSummaryOverrides guards _syncSummaryNotifiers.
          }
        } else {
          final nextList = List<SessionSummary>.from(st.sessions);
          nextList[idx] = updatedRow;
          _listRebuildCount += 1;
          _logPerf('LMCP_REBUILD target=list count=$_listRebuildCount sid=$sid');
          sessionsState.value = st.copyWith(sessions: nextList);
        }
      }
    }

    final cur = activeDetail.value;
    if (cur == null || cur.id != sid) return;
    final rawTail = delta['tailItems'];
    final tail = rawTail is List
        ? rawTail
            .whereType<Map>()
            .map((e) => TimelineItem.fromJson(Map<String, dynamic>.from(e)))
            .toList(growable: false)
        : const <TimelineItem>[];

    final ackedClientIds = tail.map((t) => t.clientMsgId).where((id) => id.isNotEmpty).toSet();
    final topClientId = (delta['clientMsgId'] ?? '').toString().trim();
    if (topClientId.isNotEmpty) ackedClientIds.add(topClientId);
    final topClientIds = delta['clientMsgIds'];
    if (topClientIds is List) {
      for (final rawId in topClientIds) {
        final cid = rawId.toString().trim();
        if (cid.isNotEmpty) ackedClientIds.add(cid);
      }
    }
    final preservedOptimistic = cur.timeline
        .where(
          (t) =>
              t.optimistic &&
              (t.optimisticError.isNotEmpty || sending.value) &&
              (t.clientMsgId.isEmpty || !ackedClientIds.contains(t.clientMsgId)),
        )
        .toList(growable: false);
    var nextTimeline = cur.timeline.where((t) => !t.optimistic).toList(growable: false);
    if (tail.isNotEmpty) {
      final firstSeq = tail.first.seq;
      final prevLastSeq = nextTimeline.isNotEmpty ? nextTimeline.last.seq : 0;
      if (firstSeq > 0 && prevLastSeq > 0 && firstSeq > prevLastSeq + 1) {
        unawaited(
          api.fetchSessionDetail(sid, limit: 15, force: true).then((r) {
            if (!_disposed && r.ok && r.data != null && activeDetail.value?.id == sid) {
              final merged = _mergePreservingFailedOptimistic(activeDetail.value!, r.data!);
              _putDetailCache(merged);
              activeDetail.value = merged;
            }
          }),
        );
        return;
      }
      if (firstSeq > 0) {
        nextTimeline = <TimelineItem>[
          ...nextTimeline.where((t) => t.seq < firstSeq),
          ...tail,
        ];
      } else {
        nextTimeline = tail;
      }
    }
    if (preservedOptimistic.isNotEmpty) {
      nextTimeline = <TimelineItem>[...nextTimeline, ...preservedOptimistic];
    }

    final nextStatus = (delta['status'] ?? cur.status).toString();
    final nextPerm = nextStatus != 'waiting'
        ? null
        : (delta.containsKey('pendingPermission')
            ? (delta['pendingPermission'] is Map
                ? Map<String, dynamic>.from(delta['pendingPermission'] as Map)
                : null)
            : cur.pendingPermission);
    final nextQuestion = nextStatus != 'waiting'
        ? null
        : (delta.containsKey('pendingQuestion')
            ? (delta['pendingQuestion'] is Map
                ? Map<String, dynamic>.from(delta['pendingQuestion'] as Map)
                : null)
            : cur.pendingQuestion);
    final nextBg = delta['activeBackgroundTasks'] is List
        ? (delta['activeBackgroundTasks'] as List)
            .whereType<Map>()
            .map((e) => Map<String, dynamic>.from(e))
            .toList(growable: false)
        : cur.activeBackgroundTasks;
    final rawQ = delta['queuedItems'] ?? delta['queuedMessages'];
    final nextQ = rawQ is List
        ? rawQ.whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList(growable: false)
        : cur.queuedMessages;

    final updated = cur.copyWith(
      status: nextStatus,
      version: (delta['version'] ?? cur.version).toString(),
      canReply: delta['canReply'] != null ? delta['canReply'] == true : cur.canReply,
      canStop: delta['canStop'] != null ? delta['canStop'] == true : cur.canStop,
      queuedCount: (delta['queuedCount'] as num?)?.toInt() ??
          (rawQ is List ? nextQ.length : cur.queuedCount),
      queuedMessages: nextQ,
      activeBackgroundTasks: nextBg,
      activeTaskId: delta.containsKey('activeTaskId')
          ? (delta['activeTaskId'] ?? '').toString()
          : cur.activeTaskId,
      pendingPermission: nextPerm,
      pendingQuestion: nextQuestion,
      totalTurns: (delta['totalTurns'] as num?)?.toInt() ?? nextTimeline.length,
      newestSeq: (delta['newestSeq'] as num?)?.toInt() ??
          (tail.isNotEmpty ? tail.last.seq : cur.newestSeq),
      lastError: (nextStatus == 'error') ? (delta['lastError'] ?? cur.lastError).toString() : '',
      timeline: nextTimeline,
    );
    _putDetailCache(updated);
    _timelineRebuildCount += 1;
    _logPerf('LMCP_REBUILD target=timeline count=$_timelineRebuildCount sid=$sid');
    activeDetail.value = updated;
  }

  void _putDetailCache(SessionDetail detail) {
    _detailCache.remove(detail.id);
    _detailCache[detail.id] = detail;
    while (_detailCache.length > _maxDetailCacheEntries) {
      _detailCache.remove(_detailCache.keys.first);
    }
  }

  static ThemeMode _parseThemeMode(String pref) {
    switch (pref) {
      case 'light':
        return ThemeMode.light;
      case 'dark':
        return ThemeMode.dark;
      default:
        return ThemeMode.system;
    }
  }

  void dispose() {
    _disposed = true;
    sessionsState.removeListener(_onSessionsStateChanged);
    _searchDebounce?.cancel();
    _deltaFlushTimer?.cancel();
    _pendingDeltas.clear();
    for (final n in _summaryNotifiers.values) {
      n.dispose();
    }
    _summaryNotifiers.clear();
    botShareDeliveriesVersion.dispose();
    for (final tok in _uploadTokens.values) {
      tok.cancel();
    }
    _uploadTokens.clear();
    for (final n in _attNotifiers.values) {
      n.dispose();
    }
    _attNotifiers.clear();
    live.dispose();
    api.dispose();
    initialized.dispose();
    authenticated.dispose();
    themeMode.dispose();
    themePref.dispose();
    localePref.dispose();
    copy.dispose();
    activeTabIndex.dispose();
    activeDevice.dispose();
    activeRemotePeerId.dispose();
    savedDevices.dispose();
    linkStatus.dispose();
    sessionsState.dispose();
    contactsState.dispose();
    activeDetail.dispose();
    detailLoading.dispose();
    sending.dispose();
    pendingNavigationSession.dispose();
    composerAttachments.dispose();
    runningSendMode.dispose();
    agentIdleStopMinutes.dispose();
    botMemoryEnabled.dispose();
    notificationMode.dispose();
    sharedBotContacts.dispose();
    pendingShareIntake.dispose();
    nearbyLanPeers.dispose();
    standaloneNode.dispose();
    appVersionInfo.dispose();
    appUpdateState.dispose();
    modelsByEngine.dispose();
    defaultModelByEngine.dispose();
    quotaSnapshot.dispose();
    skillsList.dispose();
    permModesByKey.dispose();
    tempFiles.dispose();
    messagesFilterDrawerOpen.dispose();
  }
}
