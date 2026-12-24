import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';

import '../l10n/app_copy.dart';
import '../models/device_profile.dart';
import '../models/session_models.dart';
import '../services/api_client.dart';
import '../services/device_store.dart';
import '../services/live_transport.dart';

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
    this.sessionView = 'recent',
    this.searchQuery = '',
    this.error = '',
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
  final String sessionView; // recent | projects
  final String searchQuery;
  final String error;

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
    String? sessionView,
    String? searchQuery,
    String? error,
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
      sessionView: sessionView ?? this.sessionView,
      searchQuery: searchQuery ?? this.searchQuery,
      error: error ?? this.error,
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
/// a chat timeline NEVER trigger rebuilds of the session list or bottom navigation bar.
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

  // Bounded LRU in-memory detail cache for instant 1-frame cached session open.
  final Map<String, SessionDetail> _detailCache = <String, SessionDetail>{};
  static const int _maxDetailCacheEntries = 24;
  String _subscribedSessionId = '';
  int _detailRequestSeq = 0;

  Future<void> init() async {
    await store.init();
    themePref.value = store.themeModePref;
    themeMode.value = _parseThemeMode(store.themeModePref);
    localePref.value = store.localePref;
    copy.value = await AppCopy.load(store.localePref);
    sessionsState.value = sessionsState.value.copyWith(sessionView: store.sessionViewPref);
    savedDevices.value = store.listDevices();

    _bindHostChannel();

    // Support --dart-define=LMCP_BENCH_URL=... or initial deep link for zero-friction emulator verification.
    const benchUrl = String.fromEnvironment('LMCP_BENCH_URL', defaultValue: '');
    String initialLink = '';
    try {
      initialLink = (await _hostChannel.invokeMethod<String>('getInitialLink')) ?? '';
    } catch (_) {}

    if (initialLink.isNotEmpty) {
      await handleDeepLink(initialLink);
    } else if (benchUrl.isNotEmpty) {
      await connectToServer(rawInput: benchUrl);
    } else {
      final active = store.getActiveDevice();
      if (active != null) {
        await activateDevice(active);
      }
    }
    initialized.value = true;
  }

  void _bindHostChannel() {
    _hostChannel.setMethodCallHandler((call) async {
      if (call.method == 'onDeepLink' && call.arguments is String) {
        await handleDeepLink(call.arguments as String);
      }
    });
  }

  Future<void> handleDeepLink(String rawUri) async {
    final parsed = EndpointPolicy.parsePairInput(rawUri);
    if (parsed.origin != null && parsed.origin!.isNotEmpty) {
      await connectToServer(
        rawInput: parsed.origin!,
        manualKey: parsed.secretOrToken,
      );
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

    // 1. Fast session check (loopback local mode or already-valid bearer token)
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

    // 2. Explicit login with secret key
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
    _detailCache.clear();
    activeDetail.value = null;
    _subscribedSessionId = '';

    await store.selectDevice(device.id);
    activeDevice.value = device;
    api.configure(
      baseUrl: device.origin,
      token: device.token,
      targetDeviceId: remotePeerDeviceId,
    );
    authenticated.value = true;

    sessionsState.value = sessionsState.value.copyWith(
      loading: true,
      serverName: device.alias,
      deviceId: device.deviceId,
      error: '',
    );

    await refreshBootstrap(force: true);
    live.start(
      baseUrl: device.origin,
      token: api.token,
      targetDeviceId: remotePeerDeviceId,
      sessionId: _subscribedSessionId,
    );
    unawaited(refreshContacts());
  }

  Future<void> disconnectCurrent() async {
    live.stop();
    final cur = activeDevice.value;
    if (cur != null) {
      await store.removeDevice(cur.id);
    }
    savedDevices.value = store.listDevices();
    final next = store.getActiveDevice();
    if (next != null) {
      await activateDevice(next);
    } else {
      activeDevice.value = null;
      authenticated.value = false;
      activeDetail.value = null;
      sessionsState.value = const SessionsViewState();
    }
  }

  Future<void> refreshBootstrap({bool force = false}) async {
    final view = sessionsState.value.sessionView;
    final res = await api.bootstrap(view: view, limit: 80, force: force);
    if (res.statusCode == 401) {
      authenticated.value = false;
      live.stop();
      return;
    }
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
        error: '',
      );
      contactsState.value = contactsState.value.copyWith(engines: b.engines);
    } else {
      sessionsState.value = sessionsState.value.copyWith(
        loading: false,
        error: res.error,
      );
    }
  }

  Future<void> refreshContacts() async {
    contactsState.value = contactsState.value.copyWith(loading: true);
    final results = await Future.wait<dynamic>([
      api.fetchBots(),
      api.fetchPeers(),
    ]);
    final botsRes = results[0] as ApiResult<List<BotInfo>>;
    final peersRes = results[1] as ApiResult<List<PeerDeviceInfo>>;
    contactsState.value = contactsState.value.copyWith(
      loading: false,
      bots: botsRes.ok && botsRes.data != null ? botsRes.data! : contactsState.value.bots,
      peers: peersRes.ok && peersRes.data != null ? peersRes.data! : contactsState.value.peers,
    );
  }

  void setSearchQuery(String q) {
    if (sessionsState.value.searchQuery == q) return;
    sessionsState.value = sessionsState.value.copyWith(searchQuery: q);
  }

  Future<void> setSessionView(String view) async {
    if (view != 'recent' && view != 'projects') return;
    if (sessionsState.value.sessionView == view) return;
    sessionsState.value = sessionsState.value.copyWith(sessionView: view);
    await store.setSessionViewPref(view);
    await refreshBootstrap(force: true);
  }

  /// Opens a session with instant Frame-1 cached display + background SWR refresh.
  Future<void> openSession(SessionSummary summary) async {
    final reqSeq = ++_detailRequestSeq;
    _subscribedSessionId = summary.id;
    live.updateSubscription(sessionId: summary.id);

    final cached = _detailCache[summary.id];
    if (cached != null) {
      // LRU touch
      _detailCache.remove(summary.id);
      _detailCache[summary.id] = cached;
      activeDetail.value = cached;
      detailLoading.value = false;
    } else {
      activeDetail.value = SessionDetail.fromSummary(summary);
      detailLoading.value = true;
    }

    final res = await api.fetchSessionDetail(summary.id, limit: 60);
    if (reqSeq != _detailRequestSeq) return;
    detailLoading.value = false;
    if (res.ok && res.data != null) {
      _putDetailCache(res.data!);
      activeDetail.value = res.data!;
    }
  }

  void closeSessionView() {
    _subscribedSessionId = '';
    live.updateSubscription(sessionId: '');
  }

  Future<void> loadOlderMessages() async {
    final cur = activeDetail.value;
    if (cur == null || !cur.hasOlder || cur.oldestSeq <= 1) return;
    final res = await api.fetchSessionDetail(cur.id, limit: 40, before: cur.oldestSeq, force: true);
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
  }

  Future<String?> sendPrompt(String rawPrompt) async {
    final cur = activeDetail.value;
    final text = rawPrompt.trim();
    if (cur == null || text.isEmpty) return null;

    final clientMsgId = 'fl_${DateTime.now().millisecondsSinceEpoch}';
    final optimistic = TimelineItem(
      kind: 'user',
      seq: cur.newestSeq + 1,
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
    );
    activeDetail.value = cur.copyWith(
      timeline: <TimelineItem>[...cur.timeline, optimistic],
    );
    sending.value = true;

    final res = await api.sendToSession(
      id: cur.id,
      prompt: text,
      clientMsgId: clientMsgId,
    );
    sending.value = false;
    if (!res.ok) {
      final latest = activeDetail.value;
      if (latest != null && latest.id == cur.id) {
        final failedList = latest.timeline
            .map((t) => t.optimistic && t.text == text
                ? TimelineItem(
                    kind: t.kind,
                    seq: t.seq,
                    text: t.text,
                    time: t.time,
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
                    optimisticError: res.error.isNotEmpty ? res.error : 'Send failed',
                  )
                : t)
            .toList(growable: false);
        activeDetail.value = latest.copyWith(timeline: failedList);
      }
      return res.error.isNotEmpty ? res.error : 'Send failed';
    }
    unawaited(
      api.fetchSessionDetail(cur.id, limit: 60, force: true).then((detailRes) {
        if (detailRes.ok && detailRes.data != null && activeDetail.value?.id == cur.id) {
          _putDetailCache(detailRes.data!);
          activeDetail.value = detailRes.data!;
        }
      }),
    );
    return null;
  }

  Future<void> stopActiveSession() async {
    final cur = activeDetail.value;
    if (cur == null) return;
    await api.stopSession(cur.id);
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
    final cur = activeDevice.value;
    if (cur == null) return;
    final next = cur.copyWith(token: token, tokenExpiresAt: expiresAt);
    activeDevice.value = next;
    unawaited(store.upsertDevice(next, setActive: false));
  }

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
      _applySessionDelta(msg);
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

  void _applySessionDelta(Map<String, dynamic> delta) {
    final sid = (delta['sessionId'] ?? '').toString().trim();
    if (sid.isEmpty) return;

    // 1. Patch matching session summary in place (without rebuilding detail if unselected)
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
        final nextList = List<SessionSummary>.from(st.sessions);
        nextList[idx] = existing.copyWith(
          status: nextStatus,
          queuedCount: nextQueued,
          canStop: nextCanStop,
          updatedAt: nextUpdatedAt,
        );
        sessionsState.value = st.copyWith(sessions: nextList);
      }
    }

    // 2. Patch active detail timeline incrementally
    final cur = activeDetail.value;
    if (cur == null || cur.id != sid) return;
    final rawTail = delta['tailItems'];
    final tail = rawTail is List
        ? rawTail
            .whereType<Map>()
            .map((e) => TimelineItem.fromJson(Map<String, dynamic>.from(e)))
            .toList(growable: false)
        : const <TimelineItem>[];

    var nextTimeline = cur.timeline.where((t) => !t.optimistic).toList(growable: false);
    if (tail.isNotEmpty) {
      final firstSeq = tail.first.seq;
      final prevLastSeq = nextTimeline.isNotEmpty ? nextTimeline.last.seq : 0;
      if (firstSeq > 0 && prevLastSeq > 0 && firstSeq > prevLastSeq + 1) {
        // Gap detected -> silent full refresh
        unawaited(
          api.fetchSessionDetail(sid, limit: 60, force: true).then((r) {
            if (r.ok && r.data != null && activeDetail.value?.id == sid) {
              _putDetailCache(r.data!);
              activeDetail.value = r.data!;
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

    final updated = cur.copyWith(
      status: (delta['status'] ?? cur.status).toString(),
      version: (delta['version'] ?? cur.version).toString(),
      canReply: delta['canReply'] != null ? delta['canReply'] == true : cur.canReply,
      canStop: delta['canStop'] != null ? delta['canStop'] == true : cur.canStop,
      queuedCount: (delta['queuedCount'] as num?)?.toInt() ?? cur.queuedCount,
      totalTurns: (delta['totalTurns'] as num?)?.toInt() ?? nextTimeline.length,
      newestSeq: (delta['newestSeq'] as num?)?.toInt() ??
          (nextTimeline.isNotEmpty ? nextTimeline.last.seq : cur.newestSeq),
      lastError: (delta['status'] == 'error') ? (delta['lastError'] ?? cur.lastError).toString() : '',
      timeline: nextTimeline,
    );
    _putDetailCache(updated);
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
    savedDevices.dispose();
    linkStatus.dispose();
    sessionsState.dispose();
    contactsState.dispose();
    activeDetail.dispose();
    detailLoading.dispose();
    sending.dispose();
  }
}
