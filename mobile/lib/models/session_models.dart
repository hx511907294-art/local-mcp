/// Immutable models mirroring LocalMCP /api/ui/* JSON payloads.
/// Designed for zero-allocation diff checks and smooth 120fps SliverList rendering.
library;

const Object _lmcpUnset = Object();

class SessionSummary {
  const SessionSummary({
    required this.id,
    required this.engine,
    required this.sessionId,
    required this.title,
    required this.status,
    required this.preview,
    required this.cwd,
    required this.projectKey,
    required this.projectName,
    required this.updatedAt,
    required this.canReply,
    required this.canStop,
    required this.queuedCount,
    required this.pinned,
    required this.archived,
    required this.runningSubagentCount,
    this.pinScope = '',
    this.pinnedAt = 0,
    this.archivedAt = 0,
    this.worktreeName = '',
    this.hostLabel = '',
    this.sourceDeviceId = '',
    this.sourceDeviceName = '',
    this.sourceDeviceType = '',
    this.sourceDeviceIsSelf = true,
    this.botId = '',
  });

  final String id;
  final String engine;
  final String sessionId;
  final String title;
  final String status;
  final String preview;
  final String cwd;
  final String projectKey;
  final String projectName;
  final String updatedAt;
  final bool canReply;
  final bool canStop;
  final int queuedCount;
  final bool pinned;
  final bool archived;
  final int runningSubagentCount;
  final String pinScope; // '' | 'global' | 'project'
  final int pinnedAt;
  final int archivedAt;
  final String worktreeName;
  final String hostLabel;
  final String sourceDeviceId;
  final String sourceDeviceName;
  final String sourceDeviceType;
  final bool sourceDeviceIsSelf;
  final String botId;

  SessionSummary copyWith({
    String? title,
    String? status,
    String? preview,
    String? updatedAt,
    bool? canStop,
    int? queuedCount,
    bool? pinned,
    bool? archived,
    String? pinScope,
    int? pinnedAt,
    int? archivedAt,
  }) {
    return SessionSummary(
      id: id,
      engine: engine,
      sessionId: sessionId,
      title: title ?? this.title,
      status: status ?? this.status,
      preview: preview ?? this.preview,
      cwd: cwd,
      projectKey: projectKey,
      projectName: projectName,
      updatedAt: updatedAt ?? this.updatedAt,
      canReply: canReply,
      canStop: canStop ?? this.canStop,
      queuedCount: queuedCount ?? this.queuedCount,
      pinned: pinned ?? this.pinned,
      archived: archived ?? this.archived,
      runningSubagentCount: runningSubagentCount,
      pinScope: pinScope ?? this.pinScope,
      pinnedAt: pinnedAt ?? this.pinnedAt,
      archivedAt: archivedAt ?? this.archivedAt,
      worktreeName: worktreeName,
      hostLabel: hostLabel,
      sourceDeviceId: sourceDeviceId,
      sourceDeviceName: sourceDeviceName,
      sourceDeviceType: sourceDeviceType,
      sourceDeviceIsSelf: sourceDeviceIsSelf,
      botId: botId,
    );
  }

  static SessionSummary fromJson(Map<String, dynamic> j) {
    final collab = j['collabSummary'];
    final subCount = collab is Map
        ? ((collab['runningSubagentCount'] ?? collab['runningCount'] ?? 0) as num?)?.toInt() ?? 0
        : 0;
    final rawScope = (j['pinScope'] ?? '').toString().trim().toLowerCase();
    final isPinned = j['pinned'] == true || rawScope == 'global' || rawScope == 'project';
    final effectiveScope = isPinned
        ? (rawScope == 'project' ? 'project' : 'global')
        : '';
    return SessionSummary(
      id: (j['id'] ?? '').toString(),
      engine: (j['engine'] ?? '').toString(),
      sessionId: (j['sessionId'] ?? '').toString(),
      title: (j['title'] ?? '').toString(),
      status: (j['status'] ?? 'ready').toString(),
      preview: (j['preview'] ?? j['lastMessagePreview'] ?? j['snippet'] ?? '').toString(),
      cwd: (j['cwd'] ?? '').toString(),
      projectKey: (j['projectKey'] ?? '__ungrouped__').toString(),
      projectName: (j['projectName'] ?? j['project'] ?? '').toString(),
      updatedAt: (j['updatedAt'] ?? j['lastActiveAt'] ?? '').toString(),
      canReply: j['canReply'] != false,
      canStop: j['canStop'] == true,
      queuedCount: (j['queuedCount'] as num?)?.toInt() ?? 0,
      pinned: isPinned,
      archived: j['archived'] == true,
      runningSubagentCount: subCount,
      pinScope: effectiveScope,
      pinnedAt: (j['pinnedAt'] as num?)?.toInt() ?? 0,
      archivedAt: (j['archivedAt'] as num?)?.toInt() ?? 0,
      worktreeName: (j['worktreeName'] ?? '').toString(),
      hostLabel: (j['hostLabel'] ?? '').toString(),
      sourceDeviceId: (j['sourceDeviceId'] ?? '').toString(),
      sourceDeviceName: (j['sourceDeviceName'] ?? '').toString(),
      sourceDeviceType: (j['sourceDeviceType'] ?? '').toString(),
      sourceDeviceIsSelf: j['sourceDeviceIsSelf'] != false,
      botId: (j['botId'] ?? '').toString(),
    );
  }
}

class ProjectGroup {
  const ProjectGroup({
    required this.key,
    required this.name,
    required this.path,
    required this.totalCount,
    required this.runningCount,
    required this.isUngrouped,
    this.waitingCount = 0,
    this.activeCount = 0,
    this.rawPath = '',
    this.isTempSessions = false,
    this.sourceDeviceId = '',
    this.sourceDeviceName = '',
    this.sourceDeviceType = '',
    this.sourceDeviceIsSelf = true,
  });

  final String key;
  final String name;
  final String path;
  final int totalCount;
  final int runningCount;
  final bool isUngrouped;
  final int waitingCount;
  final int activeCount;
  final String rawPath;
  final bool isTempSessions;
  final String sourceDeviceId;
  final String sourceDeviceName;
  final String sourceDeviceType;
  final bool sourceDeviceIsSelf;

  static ProjectGroup fromJson(Map<String, dynamic> j) {
    final running = (j['runningCount'] as num?)?.toInt() ?? 0;
    final waiting = (j['waitingCount'] as num?)?.toInt() ?? 0;
    return ProjectGroup(
      key: (j['key'] ?? '__ungrouped__').toString(),
      name: (j['name'] ?? '').toString(),
      path: (j['path'] ?? '').toString(),
      totalCount: (j['totalCount'] as num?)?.toInt() ?? 0,
      runningCount: running,
      isUngrouped: j['isUngrouped'] == true,
      waitingCount: waiting,
      activeCount: (j['activeCount'] as num?)?.toInt() ?? (running + waiting),
      rawPath: (j['rawPath'] ?? j['path'] ?? '').toString(),
      isTempSessions: j['isTempSessions'] == true || (j['key'] ?? '').toString() == '__temp_sessions__',
      sourceDeviceId: (j['sourceDeviceId'] ?? '').toString(),
      sourceDeviceName: (j['sourceDeviceName'] ?? '').toString(),
      sourceDeviceType: (j['sourceDeviceType'] ?? '').toString(),
      sourceDeviceIsSelf: j['sourceDeviceIsSelf'] != false,
    );
  }
}

class ToolStep {
  const ToolStep({
    required this.stepId,
    required this.stepKind,
    required this.variant,
    required this.toolName,
    required this.target,
    required this.preview,
    required this.text,
    required this.status,
    required this.hasDetail,
    required this.addedLines,
    required this.removedLines,
    required this.exitCode,
  });

  final String stepId;
  final String stepKind; // thinking | commentary | tool
  final String variant;
  final String toolName;
  final String target;
  final String preview;
  final String text;
  final String status;
  final bool hasDetail;
  final int? addedLines;
  final int? removedLines;
  final int? exitCode;

  static ToolStep fromJson(Map<String, dynamic> j) {
    return ToolStep(
      stepId: (j['stepId'] ?? j['id'] ?? '').toString(),
      stepKind: (j['stepKind'] ?? 'tool').toString(),
      variant: (j['variant'] ?? j['category'] ?? '').toString(),
      toolName: (j['toolName'] ?? j['name'] ?? j['verb'] ?? '').toString(),
      target: (j['target'] ?? j['path'] ?? j['command'] ?? '').toString(),
      preview: (j['preview'] ?? j['summary'] ?? j['outputPreview'] ?? '').toString(),
      text: (j['text'] ?? '').toString(),
      status: (j['status'] ?? 'done').toString(),
      hasDetail: j['hasDetail'] == true,
      addedLines: (j['addedLines'] as num?)?.toInt(),
      removedLines: (j['removedLines'] as num?)?.toInt(),
      exitCode: (j['exitCode'] as num?)?.toInt(),
    );
  }
}

class TimelineItem {
  const TimelineItem({
    required this.kind,
    required this.seq,
    required this.text,
    required this.time,
    required this.isStageReply,
    required this.active,
    required this.settled,
    required this.hasFinalOutput,
    required this.unrecoveredError,
    required this.count,
    required this.thinkingCount,
    required this.durationMs,
    required this.steps,
    required this.toEngine,
    required this.toModel,
    required this.optimistic,
    required this.optimisticError,
    this.attachments = const <Map<String, dynamic>>[],
    this.skills = const <Map<String, dynamic>>[],
    this.omittedStepsCount = 0,
    this.stepCount = 0,
    this.counts = const <String, int>{},
    this.clientMsgId = '',
    this.retrySkills = const <String>[],
  });

  final String kind; // user | assistant | process_group | tool_group | handoff_divider
  final int seq;
  final String text;
  final String time;
  final bool isStageReply;
  final bool active;
  final bool settled;
  final bool hasFinalOutput;
  final bool unrecoveredError;
  final int count;
  final int thinkingCount;
  final int durationMs;
  final List<ToolStep> steps;
  final String toEngine;
  final String toModel;
  final bool optimistic;
  final String optimisticError;
  final List<Map<String, dynamic>> attachments;
  final List<Map<String, dynamic>> skills;
  final int omittedStepsCount;
  final int stepCount;
  final Map<String, int> counts;
  final String clientMsgId;
  final List<String> retrySkills;

  String get stableKey =>
      optimistic && clientMsgId.isNotEmpty ? 'opt_$clientMsgId' : '${kind}_$seq';

  TimelineItem copyWith({
    String? kind,
    int? seq,
    String? text,
    String? time,
    bool? isStageReply,
    bool? active,
    bool? settled,
    bool? hasFinalOutput,
    bool? unrecoveredError,
    int? count,
    int? thinkingCount,
    int? durationMs,
    List<ToolStep>? steps,
    String? toEngine,
    String? toModel,
    bool? optimistic,
    String? optimisticError,
    List<Map<String, dynamic>>? attachments,
    List<Map<String, dynamic>>? skills,
    int? omittedStepsCount,
    int? stepCount,
    Map<String, int>? counts,
    String? clientMsgId,
    List<String>? retrySkills,
  }) {
    return TimelineItem(
      kind: kind ?? this.kind,
      seq: seq ?? this.seq,
      text: text ?? this.text,
      time: time ?? this.time,
      isStageReply: isStageReply ?? this.isStageReply,
      active: active ?? this.active,
      settled: settled ?? this.settled,
      hasFinalOutput: hasFinalOutput ?? this.hasFinalOutput,
      unrecoveredError: unrecoveredError ?? this.unrecoveredError,
      count: count ?? this.count,
      thinkingCount: thinkingCount ?? this.thinkingCount,
      durationMs: durationMs ?? this.durationMs,
      steps: steps ?? this.steps,
      toEngine: toEngine ?? this.toEngine,
      toModel: toModel ?? this.toModel,
      optimistic: optimistic ?? this.optimistic,
      optimisticError: optimisticError ?? this.optimisticError,
      attachments: attachments ?? this.attachments,
      skills: skills ?? this.skills,
      omittedStepsCount: omittedStepsCount ?? this.omittedStepsCount,
      stepCount: stepCount ?? this.stepCount,
      counts: counts ?? this.counts,
      clientMsgId: clientMsgId ?? this.clientMsgId,
      retrySkills: retrySkills ?? this.retrySkills,
    );
  }

  static TimelineItem fromJson(Map<String, dynamic> j) {
    final rawSteps = j['steps'];
    final steps = rawSteps is List
        ? rawSteps
            .whereType<Map>()
            .map((e) => ToolStep.fromJson(Map<String, dynamic>.from(e)))
            .toList(growable: false)
        : const <ToolStep>[];
    final rawAtt = j['attachments'];
    final attachments = rawAtt is List
        ? rawAtt.whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList(growable: false)
        : const <Map<String, dynamic>>[];
    final rawSkills = j['skills'];
    final skills = rawSkills is List
        ? rawSkills.whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList(growable: false)
        : const <Map<String, dynamic>>[];
    final rawCounts = j['counts'];
    final counts = <String, int>{};
    if (rawCounts is Map) {
      rawCounts.forEach((k, v) {
        final n = (v as num?)?.toInt() ?? 0;
        if (n > 0) counts[k.toString()] = n;
      });
    }
    final stepCnt = (j['stepCount'] as num?)?.toInt() ?? steps.length;
    return TimelineItem(
      kind: (j['kind'] ?? 'assistant').toString(),
      seq: (j['seq'] as num?)?.toInt() ?? 0,
      text: (j['text'] ?? '').toString(),
      time: (j['time'] ?? '').toString(),
      isStageReply: j['isStageReply'] == true,
      active: j['active'] == true,
      settled: j['settled'] == true,
      hasFinalOutput: j['hasFinalOutput'] == true,
      unrecoveredError: j['unrecoveredError'] == true,
      count: (j['count'] as num?)?.toInt() ?? stepCnt,
      thinkingCount: (j['thinkingCount'] as num?)?.toInt() ?? 0,
      durationMs: (j['durationMs'] as num?)?.toInt() ?? 0,
      steps: steps,
      toEngine: (j['toEngine'] ?? j['nextEngine'] ?? '').toString(),
      toModel: (j['toModel'] ?? j['nextModel'] ?? '').toString(),
      optimistic: false,
      optimisticError: '',
      attachments: attachments,
      skills: skills,
      omittedStepsCount: (j['omittedStepsCount'] as num?)?.toInt() ?? 0,
      stepCount: stepCnt,
      counts: counts,
      clientMsgId: (j['clientMsgId'] ?? '').toString(),
    );
  }
}

class SessionDetail {
  const SessionDetail({
    required this.id,
    required this.engine,
    required this.sessionId,
    required this.title,
    required this.status,
    required this.cwd,
    required this.version,
    required this.canReply,
    required this.canStop,
    required this.queuedCount,
    required this.totalTurns,
    required this.oldestSeq,
    required this.newestSeq,
    required this.hasOlder,
    required this.lastError,
    required this.timeline,
    this.pinScope = '',
    this.pinned = false,
    this.archived = false,
    this.stopMode = '',
    this.model = '',
    this.effort = '',
    this.contextTokens = 0,
    this.contextWindow = 0,
    this.queuedMessages = const <Map<String, dynamic>>[],
    this.activeBackgroundTasks = const <Map<String, dynamic>>[],
    this.activeSubagents = const <Map<String, dynamic>>[],
    this.pendingPermission,
    this.pendingQuestion,
    this.activeTaskId = '',
    this.botId = '',
  });

  final String id;
  final String engine;
  final String sessionId;
  final String title;
  final String status;
  final String cwd;
  final String version;
  final bool canReply;
  final bool canStop;
  final int queuedCount;
  final int totalTurns;
  final int oldestSeq;
  final int newestSeq;
  final bool hasOlder;
  final String lastError;
  final List<TimelineItem> timeline;
  final String pinScope;
  final bool pinned;
  final bool archived;
  final String stopMode;
  final String model;
  final String effort;
  final int contextTokens;
  final int contextWindow;
  final List<Map<String, dynamic>> queuedMessages;
  final List<Map<String, dynamic>> activeBackgroundTasks;
  final List<Map<String, dynamic>> activeSubagents;
  final Map<String, dynamic>? pendingPermission;
  final Map<String, dynamic>? pendingQuestion;
  final String activeTaskId;
  final String botId;

  SessionDetail copyWith({
    String? title,
    String? status,
    String? version,
    bool? canReply,
    bool? canStop,
    int? queuedCount,
    int? totalTurns,
    int? oldestSeq,
    int? newestSeq,
    bool? hasOlder,
    String? lastError,
    List<TimelineItem>? timeline,
    String? pinScope,
    bool? pinned,
    bool? archived,
    String? stopMode,
    String? model,
    String? effort,
    int? contextTokens,
    int? contextWindow,
    List<Map<String, dynamic>>? queuedMessages,
    List<Map<String, dynamic>>? activeBackgroundTasks,
    List<Map<String, dynamic>>? activeSubagents,
    Object? pendingPermission = _lmcpUnset,
    Object? pendingQuestion = _lmcpUnset,
    String? activeTaskId,
  }) {
    return SessionDetail(
      id: id,
      engine: engine,
      sessionId: sessionId,
      title: title ?? this.title,
      status: status ?? this.status,
      cwd: cwd,
      version: version ?? this.version,
      canReply: canReply ?? this.canReply,
      canStop: canStop ?? this.canStop,
      queuedCount: queuedCount ?? this.queuedCount,
      totalTurns: totalTurns ?? this.totalTurns,
      oldestSeq: oldestSeq ?? this.oldestSeq,
      newestSeq: newestSeq ?? this.newestSeq,
      hasOlder: hasOlder ?? this.hasOlder,
      lastError: lastError ?? this.lastError,
      timeline: timeline ?? this.timeline,
      pinScope: pinScope ?? this.pinScope,
      pinned: pinned ?? this.pinned,
      archived: archived ?? this.archived,
      stopMode: stopMode ?? this.stopMode,
      model: model ?? this.model,
      effort: effort ?? this.effort,
      contextTokens: contextTokens ?? this.contextTokens,
      contextWindow: contextWindow ?? this.contextWindow,
      queuedMessages: queuedMessages ?? this.queuedMessages,
      activeBackgroundTasks: activeBackgroundTasks ?? this.activeBackgroundTasks,
      activeSubagents: activeSubagents ?? this.activeSubagents,
      pendingPermission: identical(pendingPermission, _lmcpUnset)
          ? this.pendingPermission
          : pendingPermission as Map<String, dynamic>?,
      pendingQuestion: identical(pendingQuestion, _lmcpUnset)
          ? this.pendingQuestion
          : pendingQuestion as Map<String, dynamic>?,
      activeTaskId: activeTaskId ?? this.activeTaskId,
      botId: botId,
    );
  }

  static SessionDetail fromSummary(SessionSummary s) {
    return SessionDetail(
      id: s.id,
      engine: s.engine,
      sessionId: s.sessionId,
      title: s.title,
      status: s.status,
      cwd: s.cwd,
      version: '',
      canReply: s.canReply,
      canStop: s.canStop,
      queuedCount: s.queuedCount,
      totalTurns: 0,
      oldestSeq: 0,
      newestSeq: 0,
      hasOlder: false,
      lastError: '',
      timeline: const <TimelineItem>[],
      pinScope: s.pinScope,
      pinned: s.pinned,
      archived: s.archived,
      botId: s.botId,
    );
  }

  static SessionDetail fromJson(Map<String, dynamic> j) {
    final rawTl = j['timeline'];
    final items = rawTl is List
        ? rawTl
            .whereType<Map>()
            .map((e) => TimelineItem.fromJson(Map<String, dynamic>.from(e)))
            .toList(growable: false)
        : const <TimelineItem>[];
    final oldest = (j['oldestSeq'] as num?)?.toInt() ?? (items.isNotEmpty ? items.first.seq : 0);
    final newest = (j['newestSeq'] as num?)?.toInt() ?? (items.isNotEmpty ? items.last.seq : 0);
    final rawScope = (j['pinScope'] ?? '').toString().trim().toLowerCase();
    final isPinned = j['pinned'] == true || rawScope == 'global' || rawScope == 'project';
    final usage = j['contextUsage'] is Map
        ? Map<String, dynamic>.from(j['contextUsage'] as Map)
        : (j['usage'] is Map ? Map<String, dynamic>.from(j['usage'] as Map) : const <String, dynamic>{});
    final ctxTokens = (j['contextTokens'] ?? usage['contextTokens'] ?? usage['tokens'] ?? usage['used'] ?? usage['inputTokens'] ?? 0) as num?;
    final ctxWindow = (j['contextWindow'] ?? usage['contextWindow'] ?? usage['window'] ?? usage['limit'] ?? usage['maxTokens'] ?? 0) as num?;
    final usageModel = (j['model'] ?? j['activeModel'] ?? usage['model'] ?? '').toString();
    final rawQ = j['queuedItems'] ?? j['queuedMessages'] ?? j['queue'];
    final qList = rawQ is List
        ? rawQ.whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList(growable: false)
        : const <Map<String, dynamic>>[];
    final rawBg = j['activeBackgroundTasks'];
    final bgList = rawBg is List
        ? rawBg.whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList(growable: false)
        : const <Map<String, dynamic>>[];
    final rawSub = j['activeSubagents'];
    final subList = rawSub is List
        ? rawSub.whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList(growable: false)
        : const <Map<String, dynamic>>[];
    return SessionDetail(
      id: (j['id'] ?? '').toString(),
      engine: (j['engine'] ?? '').toString(),
      sessionId: (j['sessionId'] ?? '').toString(),
      title: (j['title'] ?? '').toString(),
      status: (j['status'] ?? 'ready').toString(),
      cwd: (j['cwd'] ?? '').toString(),
      version: (j['version'] ?? '').toString(),
      canReply: j['canReply'] != false,
      canStop: j['canStop'] == true,
      queuedCount: (j['queuedCount'] as num?)?.toInt() ?? qList.length,
      totalTurns: (j['totalTurns'] as num?)?.toInt() ?? items.length,
      oldestSeq: oldest,
      newestSeq: newest,
      hasOlder: j['hasOlder'] == true || oldest > 1,
      lastError: (j['lastError'] ?? '').toString(),
      timeline: items,
      pinScope: isPinned ? (rawScope == 'project' ? 'project' : 'global') : '',
      pinned: isPinned,
      archived: j['archived'] == true,
      stopMode: (j['stopMode'] ?? '').toString(),
      model: usageModel,
      effort: (j['effort'] ?? j['reasoningEffort'] ?? '').toString(),
      contextTokens: ctxTokens?.toInt() ?? 0,
      contextWindow: ctxWindow?.toInt() ?? 0,
      queuedMessages: qList,
      activeBackgroundTasks: bgList,
      activeSubagents: subList,
      pendingPermission: j['pendingPermission'] is Map ? Map<String, dynamic>.from(j['pendingPermission'] as Map) : null,
      pendingQuestion: j['pendingQuestion'] is Map ? Map<String, dynamic>.from(j['pendingQuestion'] as Map) : null,
      activeTaskId: (j['activeTaskId'] ?? '').toString(),
      botId: (j['botId'] ?? '').toString(),
    );
  }
}

class RoomSummary {
  const RoomSummary({
    required this.id,
    required this.name,
    required this.memberCount,
    required this.updatedAt,
    required this.lastMessagePreview,
    required this.masterMemberId,
  });

  final String id;
  final String name;
  final int memberCount;
  final String updatedAt;
  final String lastMessagePreview;
  final String masterMemberId;

  static RoomSummary fromJson(Map<String, dynamic> j) {
    final lm = j['lastMessage'];
    final preview = lm is Map ? (lm['text'] ?? lm['content'] ?? '').toString() : '';
    return RoomSummary(
      id: (j['id'] ?? '').toString(),
      name: (j['name'] ?? j['title'] ?? 'Group Room').toString(),
      memberCount: (j['memberCount'] as num?)?.toInt() ??
          (j['members'] is List ? (j['members'] as List).length : 0),
      updatedAt: (j['updatedAt'] ?? '').toString(),
      lastMessagePreview: preview,
      masterMemberId: (j['masterMemberId'] ?? '').toString(),
    );
  }
}

class EngineInfo {
  const EngineInfo({
    required this.engine,
    required this.installed,
    required this.available,
    required this.running,
    required this.canLaunch,
    required this.issue,
    this.canStopDesktop = false,
    this.remoteLaunched = false,
    this.vendor = '',
    this.acpCapable = false,
  });

  final String engine;
  final bool installed;
  final bool available;
  final bool running;
  final bool canLaunch;
  final String issue;
  final bool canStopDesktop;
  final bool remoteLaunched;
  final String vendor;
  final bool acpCapable;

  static EngineInfo fromJson(Map<String, dynamic> j) {
    return EngineInfo(
      engine: (j['engine'] ?? '').toString(),
      installed: j['installed'] == true,
      available: j['available'] == true || j['cliReady'] == true,
      running: j['running'] == true,
      canLaunch: j['canLaunch'] == true,
      issue: (j['issue'] ?? '').toString(),
      canStopDesktop: j['canStopDesktop'] == true,
      remoteLaunched: j['remoteLaunched'] == true,
      vendor: (j['vendor'] ?? '').toString(),
      acpCapable: j['acpCapable'] == true || (j['acpRegistryId'] ?? '').toString().isNotEmpty,
    );
  }
}

class BotInfo {
  const BotInfo({
    required this.botId,
    required this.name,
    required this.description,
    required this.engine,
    required this.sessionId,
    required this.runtimeKind,
    required this.defaultCwd,
    this.defaultEngine = '',
    this.enabled = true,
    this.source = '',
    this.avatarState = '',
    this.note = '',
    this.deviceId = '',
  });

  final String botId;
  final String name;
  final String description;
  final String engine;
  final String sessionId;
  final String runtimeKind;
  final String defaultCwd;
  final String defaultEngine;
  final bool enabled;
  final String source;
  final String avatarState;
  final String note;
  final String deviceId;

  bool get isExternal => runtimeKind.trim().toLowerCase() == 'external';
  String get effectiveEngine => engine.isNotEmpty ? engine : defaultEngine;
  bool get hasBoundSession => !isExternal && engine.isNotEmpty && sessionId.isNotEmpty;

  String get dotStatus {
    if (!enabled) return 'offline';
    switch (avatarState.trim().toLowerCase()) {
      case 'working':
      case 'thinking':
      case 'running':
        return 'running';
      case 'waiting':
        return 'waiting';
      case 'blocked':
      case 'error':
      case 'failed':
        return 'error';
      case 'idle':
      case 'online':
      case 'ready':
        return 'online';
      default:
        return isExternal ? 'waiting' : 'online';
    }
  }

  static BotInfo fromJson(Map<String, dynamic> j) {
    final rt = j['runtime'] is Map ? Map<String, dynamic>.from(j['runtime'] as Map) : const <String, dynamic>{};
    return BotInfo(
      botId: (j['botId'] ?? j['id'] ?? '').toString(),
      name: (j['name'] ?? j['botId'] ?? 'Bot').toString(),
      description: (j['description'] ?? '').toString(),
      engine: (rt['engine'] ?? j['engine'] ?? '').toString(),
      sessionId: (rt['sessionId'] ?? '').toString(),
      runtimeKind: (j['runtimeKind'] ?? '').toString(),
      defaultCwd: (j['defaultCwd'] ?? '').toString(),
      defaultEngine: (j['defaultEngine'] ?? '').toString(),
      enabled: j['enabled'] != false,
      source: (j['source'] ?? '').toString(),
      avatarState: (j['avatarState'] ?? '').toString(),
      note: (j['note'] ?? '').toString(),
      deviceId: (rt['deviceId'] ?? '').toString(),
    );
  }
}

class PendingQuestion {
  const PendingQuestion({
    required this.id,
    required this.title,
    required this.contextSummary,
    required this.callerAgent,
    required this.roomId,
    required this.options,
    required this.multiSelect,
    required this.status,
    required this.createdAt,
    this.sessionKey = '',
    this.questionText = '',
  });

  final String id;
  final String title;
  final String contextSummary;
  final String callerAgent;
  final String roomId;
  final List<String> options;
  final bool multiSelect;
  final String status;
  final String createdAt;
  final String sessionKey;
  final String questionText;

  static PendingQuestion fromJson(Map<String, dynamic> j) {
    final opts = j['options'] is List
        ? (j['options'] as List)
            .map((e) {
              if (e is Map) {
                return (e['label'] ?? e['text'] ?? e['id'] ?? '').toString();
              }
              return e.toString();
            })
            .where((s) => s.trim().isNotEmpty)
            .toList(growable: false)
        : const <String>[];
    final qText = (j['question'] ?? j['prompt'] ?? j['title'] ?? '').toString();
    return PendingQuestion(
      id: (j['id'] ?? '').toString(),
      title: (j['title'] ?? qText).toString(),
      contextSummary: (j['contextSummary'] ?? j['context'] ?? '').toString(),
      callerAgent: (j['callerAgent'] ?? j['agentName'] ?? j['engine'] ?? 'agent').toString(),
      roomId: (j['roomId'] ?? '').toString(),
      options: opts,
      multiSelect: j['multiSelect'] == true,
      status: (j['status'] ?? 'pending').toString(),
      createdAt: (j['createdAt'] ?? '').toString(),
      sessionKey: (j['sessionKey'] ?? j['sessionId'] ?? '').toString(),
      questionText: qText,
    );
  }
}

class PeerDeviceInfo {
  const PeerDeviceInfo({
    required this.deviceId,
    required this.alias,
    required this.online,
    required this.isSelf,
    required this.contactType,
    required this.origin,
    this.platform = '',
    this.latencyMs = 0,
  });

  final String deviceId;
  final String alias;
  final bool online;
  final bool isSelf;
  final String contactType;
  final String origin;
  final String platform;
  final int latencyMs;

  static PeerDeviceInfo fromJson(Map<String, dynamic> j) {
    return PeerDeviceInfo(
      deviceId: (j['deviceId'] ?? '').toString(),
      alias: (j['alias'] ?? j['name'] ?? j['hostname'] ?? j['deviceId'] ?? 'Device').toString(),
      online: j['online'] == true || j['status'] == 'online',
      isSelf: j['isSelf'] == true,
      contactType: (j['contactType'] ?? '').toString(),
      origin: (j['origin'] ?? j['publicUrl'] ?? j['tunnelUrl'] ?? '').toString(),
      platform: (j['platform'] ?? j['os'] ?? j['osLabel'] ?? '').toString(),
      latencyMs: (j['latencyMs'] as num?)?.toInt() ?? 0,
    );
  }
}

class BootstrapData {
  const BootstrapData({
    required this.serverName,
    required this.deviceId,
    required this.version,
    required this.connectionMode,
    required this.isLoopback,
    required this.sessions,
    required this.projectGroups,
    required this.rooms,
    required this.engines,
    required this.pendingQuestions,
    required this.pendingQuestionCount,
    required this.hasMoreSessions,
    required this.nextOffset,
    required this.totalMatching,
    required this.canDispatchAgents,
    this.runningSendMode = 'steer',
    this.agentIdleStopMinutes = 0,
    this.botMemoryEnabled = true,
    this.tempSessionsRoot = '',
    this.allowedRoots = const <String>[],
    this.waitingCount = 0,
    this.runningCount = 0,
    this.publicShareEnabled = true,
  });

  final String serverName;
  final String deviceId;
  final String version;
  final String connectionMode;
  final bool isLoopback;
  final List<SessionSummary> sessions;
  final List<ProjectGroup> projectGroups;
  final List<RoomSummary> rooms;
  final List<EngineInfo> engines;
  final List<PendingQuestion> pendingQuestions;
  final int pendingQuestionCount;
  final bool hasMoreSessions;
  final int nextOffset;
  final int totalMatching;
  final bool canDispatchAgents;
  final String runningSendMode;
  final int agentIdleStopMinutes;
  final bool botMemoryEnabled;
  final String tempSessionsRoot;
  final List<String> allowedRoots;
  final int waitingCount;
  final int runningCount;
  final bool publicShareEnabled;

  static BootstrapData fromJson(Map<String, dynamic> j) {
    final sessions = (j['sessions'] is List ? j['sessions'] as List : const [])
        .whereType<Map>()
        .map((e) => SessionSummary.fromJson(Map<String, dynamic>.from(e)))
        .toList(growable: false);
    final stats = j['stats'] is Map ? Map<String, dynamic>.from(j['stats'] as Map) : const <String, dynamic>{};
    final sc = stats['statusCounts'] is Map ? Map<String, dynamic>.from(stats['statusCounts'] as Map) : const <String, dynamic>{};
    final groups = (stats['projectGroups'] is List ? stats['projectGroups'] as List : const [])
        .whereType<Map>()
        .map((e) => ProjectGroup.fromJson(Map<String, dynamic>.from(e)))
        .toList(growable: false);
    final rooms = (j['rooms'] is List ? j['rooms'] as List : const [])
        .whereType<Map>()
        .map((e) => RoomSummary.fromJson(Map<String, dynamic>.from(e)))
        .toList(growable: false);
    final engines = (j['engines'] is List ? j['engines'] as List : const [])
        .whereType<Map>()
        .map((e) => EngineInfo.fromJson(Map<String, dynamic>.from(e)))
        .toList(growable: false);
    final questions = (j['pendingQuestions'] is List ? j['pendingQuestions'] as List : const [])
        .whereType<Map>()
        .map((e) => PendingQuestion.fromJson(Map<String, dynamic>.from(e)))
        .toList(growable: false);
    final caps = j['capabilities'] is Map ? Map<String, dynamic>.from(j['capabilities'] as Map) : const <String, dynamic>{};
    final rawSendMode = (j['runningSendMode'] ?? '').toString().trim().toLowerCase();
    final roots = j['allowedRoots'] is List
        ? (j['allowedRoots'] as List).map((e) => e.toString()).toList(growable: false)
        : const <String>[];
    return BootstrapData(
      serverName: (j['serverName'] ?? 'LocalMCP').toString(),
      deviceId: (j['deviceId'] ?? '').toString(),
      version: (j['version'] ?? '').toString(),
      connectionMode: (j['connectionMode'] ?? '').toString(),
      isLoopback: j['isLoopback'] == true,
      sessions: sessions,
      projectGroups: groups,
      rooms: rooms,
      engines: engines,
      pendingQuestions: questions,
      pendingQuestionCount: (j['pendingQuestionCount'] as num?)?.toInt() ?? questions.length,
      hasMoreSessions: j['hasMore'] == true,
      nextOffset: (j['nextOffset'] as num?)?.toInt() ?? sessions.length,
      totalMatching: (j['totalMatching'] as num?)?.toInt() ?? (stats['totalCount'] as num?)?.toInt() ?? sessions.length,
      canDispatchAgents: caps['agents'] != false,
      runningSendMode: rawSendMode == 'queue' ? 'queue' : 'steer',
      agentIdleStopMinutes: (j['agentIdleStopMinutes'] as num?)?.toInt() ?? 0,
      botMemoryEnabled: j['botMemoryEnabled'] != false,
      tempSessionsRoot: (j['tempSessionsRoot'] ?? '').toString(),
      allowedRoots: roots,
      waitingCount: (sc['waiting'] as num?)?.toInt() ?? 0,
      runningCount: (sc['running'] as num?)?.toInt() ?? 0,
      publicShareEnabled: caps['publicShare'] != false,
    );
  }
}

class ModelOption {
  const ModelOption({
    required this.id,
    required this.label,
    this.efforts = const <String>[],
    this.defaultEffort = '',
    this.description = '',
  });

  final String id;
  final String label;
  final List<String> efforts;
  final String defaultEffort;
  final String description;

  static ModelOption fromJson(Map<String, dynamic> j) {
    final effRaw = j['efforts'] ?? j['reasoningEfforts'] ?? j['thinkingLevels'];
    final effList = effRaw is List
        ? effRaw.map((e) => e is Map ? (e['id'] ?? e['value'] ?? '').toString() : e.toString()).where((s) => s.isNotEmpty).toList(growable: false)
        : const <String>[];
    final id = (j['id'] ?? j['model'] ?? j['name'] ?? '').toString();
    return ModelOption(
      id: id,
      label: (j['label'] ?? j['displayName'] ?? j['name'] ?? id).toString(),
      efforts: effList,
      defaultEffort: (j['defaultEffort'] ?? j['defaultReasoningEffort'] ?? '').toString(),
      description: (j['description'] ?? '').toString(),
    );
  }
}

class SkillItem {
  const SkillItem({
    required this.name,
    required this.description,
    this.path = '',
  });

  final String name;
  final String description;
  final String path;

  static SkillItem fromJson(Map<String, dynamic> j) {
    return SkillItem(
      name: (j['name'] ?? '').toString(),
      description: (j['description'] ?? '').toString(),
      path: (j['path'] ?? '').toString(),
    );
  }
}

class WorkspaceFileEntry {
  const WorkspaceFileEntry({
    required this.name,
    required this.relPath,
    required this.path,
    this.isDir = false,
  });

  final String name;
  final String relPath;
  final String path;
  final bool isDir;

  static WorkspaceFileEntry fromJson(Map<String, dynamic> j) {
    final rel = (j['relPath'] ?? j['relativePath'] ?? j['path'] ?? j['name'] ?? '').toString();
    return WorkspaceFileEntry(
      name: (j['name'] ?? rel.split(RegExp(r'[\\/]')).last).toString(),
      relPath: rel,
      path: (j['path'] ?? rel).toString(),
      isDir: j['isDir'] == true || j['type'] == 'dir' || j['type'] == 'directory',
    );
  }
}

class PermModeOption {
  const PermModeOption({required this.id, required this.label});

  final String id;
  final String label;

  static PermModeOption fromJson(Map<String, dynamic> j) {
    final id = (j['id'] ?? j['value'] ?? '').toString();
    return PermModeOption(
      id: id,
      label: (j['label'] ?? id).toString(),
    );
  }
}

class PermModeState {
  const PermModeState({
    required this.mode,
    required this.options,
  });

  final String mode;
  final List<PermModeOption> options;

  static const List<PermModeOption> defaultOptions = <PermModeOption>[
    PermModeOption(id: 'prompt_all', label: 'Request Review'),
    PermModeOption(id: 'balanced', label: 'Default'),
    PermModeOption(id: 'auto_approve', label: 'Full Auto'),
    PermModeOption(id: 'strict_deny', label: 'Strict'),
  ];
}
