/// Immutable models mirroring LocalMCP /api/ui/* JSON payloads.
/// Designed for zero-allocation diff checks and smooth 120fps SliverList rendering.
library;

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

  SessionSummary copyWith({
    String? title,
    String? status,
    String? preview,
    String? updatedAt,
    bool? canStop,
    int? queuedCount,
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
      pinned: pinned,
      archived: archived,
      runningSubagentCount: runningSubagentCount,
    );
  }

  static SessionSummary fromJson(Map<String, dynamic> j) {
    final collab = j['collabSummary'];
    final subCount = collab is Map
        ? ((collab['runningSubagentCount'] ?? collab['runningCount'] ?? 0) as num?)?.toInt() ?? 0
        : 0;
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
      pinned: j['pinned'] == true || j['pinScope'] == 'global' || j['pinScope'] == 'project',
      archived: j['archived'] == true,
      runningSubagentCount: subCount,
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
  });

  final String key;
  final String name;
  final String path;
  final int totalCount;
  final int runningCount;
  final bool isUngrouped;

  static ProjectGroup fromJson(Map<String, dynamic> j) {
    return ProjectGroup(
      key: (j['key'] ?? '__ungrouped__').toString(),
      name: (j['name'] ?? '').toString(),
      path: (j['path'] ?? '').toString(),
      totalCount: (j['totalCount'] as num?)?.toInt() ?? 0,
      runningCount: (j['runningCount'] as num?)?.toInt() ?? 0,
      isUngrouped: j['isUngrouped'] == true,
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

  static TimelineItem fromJson(Map<String, dynamic> j) {
    final rawSteps = j['steps'];
    final steps = rawSteps is List
        ? rawSteps
            .whereType<Map>()
            .map((e) => ToolStep.fromJson(Map<String, dynamic>.from(e)))
            .toList(growable: false)
        : const <ToolStep>[];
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
      count: (j['count'] as num?)?.toInt() ?? steps.length,
      thinkingCount: (j['thinkingCount'] as num?)?.toInt() ?? 0,
      durationMs: (j['durationMs'] as num?)?.toInt() ?? 0,
      steps: steps,
      toEngine: (j['toEngine'] ?? j['nextEngine'] ?? '').toString(),
      toModel: (j['toModel'] ?? j['nextModel'] ?? '').toString(),
      optimistic: false,
      optimisticError: '',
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
      queuedCount: (j['queuedCount'] as num?)?.toInt() ?? 0,
      totalTurns: (j['totalTurns'] as num?)?.toInt() ?? items.length,
      oldestSeq: oldest,
      newestSeq: newest,
      hasOlder: j['hasOlder'] == true || oldest > 1,
      lastError: (j['lastError'] ?? '').toString(),
      timeline: items,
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
  });

  final String botId;
  final String name;
  final String description;
  final String engine;
  final String sessionId;
  final String runtimeKind;
  final String defaultCwd;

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

  static PendingQuestion fromJson(Map<String, dynamic> j) {
    final opts = j['options'] is List
        ? (j['options'] as List).map((e) => e.toString()).toList(growable: false)
        : const <String>[];
    return PendingQuestion(
      id: (j['id'] ?? '').toString(),
      title: (j['title'] ?? '').toString(),
      contextSummary: (j['contextSummary'] ?? '').toString(),
      callerAgent: (j['callerAgent'] ?? j['engine'] ?? 'agent').toString(),
      roomId: (j['roomId'] ?? '').toString(),
      options: opts,
      multiSelect: j['multiSelect'] == true,
      status: (j['status'] ?? 'pending').toString(),
      createdAt: (j['createdAt'] ?? '').toString(),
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

  static BootstrapData fromJson(Map<String, dynamic> j) {
    final sessions = (j['sessions'] is List ? j['sessions'] as List : const [])
        .whereType<Map>()
        .map((e) => SessionSummary.fromJson(Map<String, dynamic>.from(e)))
        .toList(growable: false);
    final stats = j['stats'] is Map ? Map<String, dynamic>.from(j['stats'] as Map) : const <String, dynamic>{};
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
      totalMatching: (j['totalMatching'] as num?)?.toInt() ?? sessions.length,
      canDispatchAgents: caps['agents'] != false,
      runningSendMode: rawSendMode == 'queue' ? 'queue' : 'steer',
      agentIdleStopMinutes: (j['agentIdleStopMinutes'] as num?)?.toInt() ?? 0,
      botMemoryEnabled: j['botMemoryEnabled'] != false,
    );
  }
}
