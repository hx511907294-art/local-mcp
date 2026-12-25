import type {
  BotFolder,
  BotRecord,
  LiveServerEvent,
  OptimisticTurn,
  PendingAskQuestion,
  SessionDeltaPayload,
  SessionDetail,
  SessionSummary,
  SharedBotContact,
  TimelineTurn,
} from "../types/domain.js";
import { normalizeEndpointOrigin } from "../migration/device-store-migration.js";

export const RECONNECT_BACKOFF_STEPS_MS: readonly number[] = Object.freeze([
  500, 1_000, 2_000, 4_000, 8_000, 15_000, 30_000,
]);

export const DEFAULT_RN_COALESCE_INTERVAL_MS = 16;
export const DEFAULT_WEB_COALESCE_INTERVAL_MS = 48;

export function redactSecretsFromText(raw: string): string {
  return String(raw || "")
    .replace(/([?&#](?:secret-key|token|ticket|peerToken|k)=)[^&#\s"'<>]+/gi, "$1[REDACTED]")
    .replace(/((?:x-peer-token|x-localmcp-renewed-token)["']?\s*[:=]\s*["']?)[^\s"',;}\]]+/gi, "$1[REDACTED]")
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, "$1[REDACTED]")
    .replace(/(lmcp-bearer\.)[A-Za-z0-9._~+/=-]+/gi, "$1[REDACTED]");
}

function normalizeOptimisticText(text: string): string {
  return String(text || "").replace(/\s+/g, " ").trim();
}

export function collectDeltaClientMsgIds(delta: SessionDeltaPayload): string[] {
  const out: string[] = [];
  if (delta.clientMsgId) out.push(String(delta.clientMsgId));
  if (Array.isArray(delta.clientMsgIds)) {
    for (const id of delta.clientMsgIds) {
      if (id) out.push(String(id));
    }
  }
  if (Array.isArray(delta.tailItems)) {
    for (const item of delta.tailItems) {
      if (!item._optimistic && item.clientMsgId) out.push(String(item.clientMsgId));
    }
  }
  return out;
}

export function isOptimisticConfirmedByServer(
  opt: OptimisticTurn,
  serverTimeline: readonly TimelineTurn[],
  serverStatus: string,
  confirmedSet?: ReadonlySet<string> | null
): boolean {
  const optClientMsgId = String(opt.clientMsgId || "").trim();
  if (
    optClientMsgId &&
    ((confirmedSet && confirmedSet.has(optClientMsgId)) ||
      serverTimeline.some((t) => !t._optimistic && String(t.clientMsgId || "").trim() === optClientMsgId))
  ) {
    return true;
  }
  if (serverTimeline.length === 0) return false;

  const baseSeq = Number(opt.baseLastSeq ?? 0);
  const normOpt = opt.normText || normalizeOptimisticText(opt.text);
  const handoffShort = String(opt.handoff?.shortId || opt.handoffShortId || "").trim().toLowerCase();

  let lastDividerIdx = -1;
  let matchingDividerIdx = -1;
  let maxServerSeq = 0;
  for (let i = 0; i < serverTimeline.length; i += 1) {
    const turn = serverTimeline[i]!;
    if (turn._optimistic) continue;
    if (turn.kind === "handoff_divider") {
      lastDividerIdx = i;
      if (handoffShort && String(turn.shortId || "").trim().toLowerCase() === handoffShort) {
        matchingDividerIdx = i;
      }
      continue;
    }
    const seq = Number(turn.seq ?? 0);
    if (seq > maxServerSeq) maxServerSeq = seq;
  }

  const hasHandoffContext = Boolean(opt.handoff || opt.handoffShortId || opt.afterHandoffDivider);
  const dividerFloorIdx = matchingDividerIdx >= 0 ? matchingDividerIdx : hasHandoffContext ? lastDividerIdx : -1;
  const isResetLiveSeq = baseSeq > 0 && maxServerSeq > 0 && maxServerSeq < baseSeq;
  const startIdx =
    dividerFloorIdx >= 0
      ? Math.max(dividerFloorIdx + 1, Math.max(0, serverTimeline.length - 10))
      : Math.max(0, serverTimeline.length - 10);

  for (let idx = startIdx; idx < serverTimeline.length; idx += 1) {
    const turn = serverTimeline[idx]!;
    if (turn._optimistic || turn.kind === "handoff_divider") continue;
    const seqNum = Number(turn.seq ?? 0);
    const isAfterBase =
      dividerFloorIdx >= 0 ? true : baseSeq > 0 && !isResetLiveSeq ? seqNum > baseSeq : true;

    if (!isAfterBase) {
      const turnTs = Date.parse(turn.time || "") || 0;
      const turnClientMsgId = String(turn.clientMsgId || "").trim();
      const mixedSeqMatch =
        baseSeq >= 1_000_000_000 &&
        seqNum > 0 &&
        seqNum < 1_000_000_000 &&
        turn.kind === "user" &&
        opt.createdAtMs > 0 &&
        turnTs >= opt.createdAtMs - 1_000 &&
        (!optClientMsgId || !turnClientMsgId || turnClientMsgId === optClientMsgId) &&
        Boolean(normOpt) &&
        String(turn.text || "") === opt.text &&
        !opt.hasAttachments &&
        !(opt.attachments?.length ?? 0) &&
        !(turn.attachments?.length ?? 0);
      if (mixedSeqMatch) return true;
      continue;
    }

    if (turn.kind === "user") {
      const turnTs = Date.parse(turn.time || "") || 0;
      const withinResetWindow =
        dividerFloorIdx >= 0 || !isResetLiveSeq || !turnTs || !opt.createdAtMs || turnTs >= opt.createdAtMs - 30_000;
      const rawTurnText = String(turn.text || "");
      const shortcutMatch = rawTurnText.match(/^\s*(?:@handoff\/([a-zA-Z0-9_-]{6,32}))\s*(?:\r?\n|$)/i);
      const strippedTurnText = shortcutMatch ? rawTurnText.slice(shortcutMatch[0].length) : rawTurnText;
      const normTurn = normalizeOptimisticText(strippedTurnText || rawTurnText);
      const turnShort = String(turn.handoffShortId || shortcutMatch?.[1] || "").trim().toLowerCase();
      if (handoffShort && turnShort && turnShort === handoffShort) return true;
      if (
        withinResetWindow &&
        normOpt &&
        normTurn &&
        (normTurn === normOpt ||
          normTurn.includes(normOpt) ||
          (normOpt.length >= 16 && normOpt.includes(normTurn)))
      ) {
        return true;
      }
      if (turnTs > 0 && opt.createdAtMs > 0 && turnTs >= opt.createdAtMs - 15_000 && !handoffShort) {
        return true;
      }
    } else if (
      turn.kind === "assistant" &&
      serverStatus !== "error" &&
      ((dividerFloorIdx >= 0 && idx > dividerFloorIdx) || (baseSeq > 0 && !isResetLiveSeq && seqNum > baseSeq))
    ) {
      return true;
    }
  }
  return false;
}

export function reconcileOptimisticTimeline(
  detail: SessionDetail,
  optimisticTurns: readonly OptimisticTurn[],
  confirmedSet?: ReadonlySet<string> | null
): { readonly detail: SessionDetail; readonly remainingOptimistic: readonly OptimisticTurn[] } {
  const realTimeline = detail.timeline.filter((t) => !t._optimistic);
  if (optimisticTurns.length === 0) {
    return {
      detail: realTimeline.length === detail.timeline.length ? detail : { ...detail, timeline: realTimeline },
      remainingOptimistic: [],
    };
  }
  const serverStatus = String(detail.status || "ready").toLowerCase();
  const serverErr = String(detail.lastError || "").trim();
  const serverErrTaskId = String(detail.lastErrorTaskId || detail.activeTaskId || "").trim();
  const remaining: OptimisticTurn[] = [];
  const syntheticTurns: TimelineTurn[] = [];

  for (const opt of optimisticTurns) {
    if (isOptimisticConfirmedByServer(opt, realTimeline, serverStatus, confirmedSet)) {
      continue;
    }
    let nextOpt = opt;
    if (opt.status === "sending" && serverStatus === "error" && !(opt.handoff && !opt.handoff.dividerConfirmed)) {
      if (!opt.taskId || !serverErrTaskId || opt.taskId === serverErrTaskId) {
        nextOpt = { ...opt, status: "failed", errorMessage: serverErr };
      }
    }
    remaining.push(nextOpt);
    syntheticTurns.push({
      kind: "user",
      text: nextOpt.text,
      time: new Date(nextOpt.createdAtMs).toISOString(),
      ...(nextOpt.clientMsgId ? { clientMsgId: nextOpt.clientMsgId } : {}),
      _optimistic: true,
      _optimisticId: nextOpt.id,
      _optimisticStatus: nextOpt.status,
      ...(nextOpt.errorMessage ? { _optimisticError: nextOpt.errorMessage } : {}),
    });
  }

  return {
    detail: { ...detail, timeline: [...realTimeline, ...syntheticTurns] },
    remainingOptimistic: remaining,
  };
}

export interface DeltaApplyResult {
  readonly detail: SessionDetail;
  readonly needsFullCatchup: boolean;
  readonly statusChanged: boolean;
  readonly clearedPendingQuestion: boolean;
  readonly confirmedClientMsgIds: readonly string[];
  readonly remainingOptimistic: readonly OptimisticTurn[];
}

/**
 * Pure incremental session_delta merger mirroring src/ui/public/app.js.
 */
export function applySessionDeltaPure(
  current: SessionDetail,
  delta: SessionDeltaPayload,
  options: {
    readonly optimisticTurns?: readonly OptimisticTurn[];
    readonly confirmedClientMsgIds?: ReadonlySet<string> | null;
  } = {}
): DeltaApplyResult {
  const confirmedClientMsgIds = collectDeltaClientMsgIds(delta);
  const confirmedSet = new Set<string>(options.confirmedClientMsgIds ?? []);
  for (const cid of confirmedClientMsgIds) confirmedSet.add(cid);

  const prevTimeline = current.timeline.filter((t) => !t._optimistic);
  const tailItems = Array.isArray(delta.tailItems) ? delta.tailItems : [];
  let nextTimeline: TimelineTurn[] = [...prevTimeline];

  if (tailItems.length > 0) {
    const firstTailSeq = Number(tailItems[0]?.seq ?? 0);
    const prevLastSeq = Number(prevTimeline[prevTimeline.length - 1]?.seq ?? 0);
    if (firstTailSeq > 0 && prevLastSeq > 0 && firstTailSeq > prevLastSeq + 1) {
      return {
        detail: current,
        needsFullCatchup: true,
        statusChanged: false,
        clearedPendingQuestion: false,
        confirmedClientMsgIds,
        remainingOptimistic: options.optimisticTurns ?? [],
      };
    }
    if (firstTailSeq > 0) {
      nextTimeline = [...prevTimeline.filter((t) => Number(t.seq ?? 0) < firstTailSeq), ...tailItems];
    } else {
      nextTimeline = [...tailItems];
    }
  } else if (Number(delta.totalTurns ?? -1) === 0) {
    nextTimeline = [];
  }

  const prevStatus = String(current.status || "ready").toLowerCase();
  const nextStatus = String(delta.status || current.status || "ready").toLowerCase();
  const nextPendingQuestion =
    nextStatus === "waiting"
      ? delta.pendingQuestion !== undefined
        ? delta.pendingQuestion
        : current.pendingQuestion ?? null
      : null;
  const clearedPendingQuestion =
    Boolean(current.pendingQuestion) &&
    (!nextPendingQuestion || String(current.pendingQuestion?.stepId || "") !== String(nextPendingQuestion.stepId || ""));

  const effectiveOldest = Number(nextTimeline[0]?.seq ?? current.oldestSeq ?? delta.oldestSeq ?? 0);
  const rawUpdated: SessionDetail = {
    ...current,
    _coldDeepLinkPending: false,
    status: nextStatus,
    version: delta.version || current.version,
    lastError: nextStatus === "error" ? String(delta.lastError !== undefined ? delta.lastError : current.lastError || "") : "",
    lastErrorTaskId:
      nextStatus === "error"
        ? String(delta.lastErrorTaskId !== undefined ? delta.lastErrorTaskId : current.lastErrorTaskId || "")
        : "",
    ...(delta.activeTaskId ? { activeTaskId: delta.activeTaskId } : {}),
    canReply: delta.canReply !== undefined ? Boolean(delta.canReply) : current.canReply,
    canStop:
      delta.canStop !== undefined
        ? Boolean(delta.canStop)
        : nextStatus === "running" || (nextStatus === "waiting" && current.engine === "antigravity")
          ? Boolean(current.canStop)
          : false,
    ...(delta.stopMode ? { stopMode: delta.stopMode } : {}),
    ...(typeof delta.remoteStopSupported === "boolean"
      ? { remoteStopSupported: delta.remoteStopSupported }
      : {}),
    pendingPermission: delta.pendingPermission ?? null,
    pendingQuestion: nextPendingQuestion,
    activeBackgroundTasks: Array.isArray(delta.activeBackgroundTasks)
      ? delta.activeBackgroundTasks
      : current.activeBackgroundTasks ?? [],
    activeSubagents: Array.isArray(delta.activeSubagents) ? delta.activeSubagents : current.activeSubagents ?? [],
    queuedCount: Number(delta.queuedCount ?? current.queuedCount ?? 0),
    queuedItems: Array.isArray(delta.queuedItems) ? delta.queuedItems : current.queuedItems ?? [],
    totalTurns: Number(delta.totalTurns ?? nextTimeline.length),
    oldestSeq: effectiveOldest,
    newestSeq: Number(delta.newestSeq ?? nextTimeline[nextTimeline.length - 1]?.seq ?? 0),
    hasOlder: effectiveOldest > 1,
    olderCount: effectiveOldest > 1 ? Math.max(0, effectiveOldest - 1) : 0,
    timeline: nextTimeline,
  };

  const reconciled = reconcileOptimisticTimeline(rawUpdated, options.optimisticTurns ?? [], confirmedSet);
  return {
    detail: reconciled.detail,
    needsFullCatchup: false,
    statusChanged: prevStatus !== nextStatus,
    clearedPendingQuestion,
    confirmedClientMsgIds,
    remainingOptimistic: reconciled.remainingOptimistic,
  };
}

export interface FrameCoalescerOptions {
  readonly minIntervalMs?: number;
  readonly now?: () => number;
  readonly scheduleFrame?: (cb: () => void) => number;
  readonly cancelFrame?: (id: number) => void;
  readonly setTimer?: (cb: () => void, ms: number) => ReturnType<typeof setTimeout>;
  readonly clearTimer?: (id: ReturnType<typeof setTimeout>) => void;
}

export interface FrameCoalescer {
  schedule(opts?: { readonly immediate?: boolean }): void;
  flushNow(): void;
  dispose(): void;
  readonly pending: boolean;
}

/**
 * Coalesces bursty streaming deltas into one render commit per frame window
 * (16ms default for 120Hz React Native Fabric; configure 48ms for heavy Web DOM).
 * Status jumps pass `{ immediate: true }` to bypass waiting.
 */
export function createFrameCoalescer(
  onFlush: () => void,
  options: FrameCoalescerOptions = {}
): FrameCoalescer {
  const minIntervalMs = Math.max(0, options.minIntervalMs ?? DEFAULT_RN_COALESCE_INTERVAL_MS);
  const now = options.now ?? (() => Date.now());
  const setTimer = options.setTimer ?? setTimeout;
  const clearTimer = options.clearTimer ?? clearTimeout;
  const scheduleFrame = options.scheduleFrame ?? null;
  const cancelFrame = options.cancelFrame ?? null;

  let rafId: number | null = null;
  let timerId: ReturnType<typeof setTimeout> | null = null;
  let lastFlushAt = 0;

  const cancelPending = () => {
    if (timerId !== null) {
      clearTimer(timerId);
      timerId = null;
    }
    if (rafId !== null && cancelFrame) {
      cancelFrame(rafId);
      rafId = null;
    }
  };

  const flushNow = () => {
    cancelPending();
    lastFlushAt = now();
    onFlush();
  };

  const schedule = (opts?: { readonly immediate?: boolean }) => {
    if (opts?.immediate) {
      flushNow();
      return;
    }
    if (rafId !== null || timerId !== null) return;
    const elapsed = now() - lastFlushAt;
    if (elapsed >= minIntervalMs && scheduleFrame) {
      rafId = scheduleFrame(() => {
        rafId = null;
        lastFlushAt = now();
        onFlush();
      });
      return;
    }
    const waitMs = Math.max(1, Math.ceil(minIntervalMs - elapsed));
    timerId = setTimer(() => {
      timerId = null;
      if (scheduleFrame) {
        rafId = scheduleFrame(() => {
          rafId = null;
          lastFlushAt = now();
          onFlush();
        });
      } else {
        lastFlushAt = now();
        onFlush();
      }
    }, waitMs);
  };

  return {
    schedule,
    flushNow,
    dispose: cancelPending,
    get pending() {
      return rafId !== null || timerId !== null;
    },
  };
}

export interface ApiClientConfig {
  readonly baseOrigin: string;
  readonly bearerToken?: string;
  readonly peerToken?: string;
  readonly targetDeviceId?: string;
  readonly clientName?: string;
  readonly timeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
  readonly onTokenRenewed?: (token: string, expiresAt: number) => void;
}

export interface ApiResponse<T> {
  readonly ok: boolean;
  readonly status: number;
  readonly notModified: boolean;
  readonly etag: string;
  readonly data: T | null;
  readonly error: string;
}

export interface BootPayload {
  readonly sessions?: readonly SessionSummary[];
  readonly bots?: readonly BotRecord[];
  readonly botFolders?: readonly BotFolder[];
  readonly sharedBotContacts?: readonly SharedBotContact[];
  readonly pendingQuestions?: readonly PendingAskQuestion[];
  readonly [key: string]: unknown;
}

export interface FetchBootOptions {
  readonly view?: string;
  readonly limit?: number;
  readonly detailId?: string;
  readonly autoDetail?: boolean;
  readonly detailLimit?: number;
  readonly force?: boolean;
}

export interface FetchSessionDetailOptions {
  readonly limit?: number;
  readonly before?: number;
  readonly prefetch?: boolean;
  readonly version?: string;
  readonly force?: boolean;
}

export interface SendSessionMessageOptions {
  readonly idempotencyKey?: string;
}

export class LmcpApiClient {
  private baseOrigin: string;
  private bearerToken: string;
  private peerToken: string;
  private targetDeviceId: string;
  private readonly clientName: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly onTokenRenewed?: (token: string, expiresAt: number) => void;
  private readonly etagCache = new Map<string, { etag: string; data: unknown }>();

  constructor(config: ApiClientConfig) {
    const normalized = normalizeEndpointOrigin(config.baseOrigin);
    if (!normalized) {
      throw new Error(`Invalid endpoint origin: ${redactSecretsFromText(config.baseOrigin)}`);
    }
    this.baseOrigin = normalized;
    this.bearerToken = String(config.bearerToken || "").trim();
    this.peerToken = String(config.peerToken || "").trim();
    this.targetDeviceId = String(config.targetDeviceId || "").trim();
    this.clientName = String(config.clientName || "").trim();
    this.timeoutMs = config.timeoutMs ?? 15_000;
    this.fetchImpl = config.fetchImpl ?? fetch;
    this.onTokenRenewed = config.onTokenRenewed;
  }

  getOrigin(): string {
    return this.baseOrigin;
  }

  setOrigin(nextOrigin: string): void {
    const normalized = normalizeEndpointOrigin(nextOrigin);
    if (!normalized) {
      throw new Error(`Invalid endpoint origin: ${redactSecretsFromText(nextOrigin)}`);
    }
    if (normalized !== this.baseOrigin) {
      this.etagCache.clear();
    }
    this.baseOrigin = normalized;
  }

  getTargetDeviceId(): string {
    return this.targetDeviceId;
  }

  setTargetDeviceId(deviceId: string): void {
    const clean = String(deviceId || "").trim();
    if (clean !== this.targetDeviceId) {
      this.etagCache.clear();
    }
    this.targetDeviceId = clean;
  }

  setBearerToken(token: string): void {
    this.bearerToken = String(token || "").trim();
  }

  private captureTokenRenewal(headers: Headers | undefined): void {
    const renewed = String(headers?.get?.("x-localmcp-renewed-token") || "").trim();
    if (!renewed) return;
    const rawExp = Number(headers?.get?.("x-localmcp-token-expires-at") || 0);
    const expiresAt = Number.isFinite(rawExp) && rawExp > 0 ? rawExp : 0;
    this.bearerToken = renewed;
    this.onTokenRenewed?.(renewed, expiresAt);
  }

  buildHeaders(
    extra: Readonly<Record<string, string>> = {},
    includeJson = false,
    idempotencyKey = ""
  ): Record<string, string> {
    const headers: Record<string, string> = { ...extra };
    if (includeJson && !headers["Content-Type"]) {
      headers["Content-Type"] = "application/json";
    }
    if (this.clientName && !headers["X-LocalMCP-Client"]) {
      headers["X-LocalMCP-Client"] = this.clientName;
    }
    if (this.bearerToken) {
      headers.Authorization = `Bearer ${this.bearerToken}`;
    }
    if (this.peerToken) {
      headers["x-peer-token"] = this.peerToken;
    }
    if (this.targetDeviceId) {
      headers["X-LocalMCP-Device"] = this.targetDeviceId;
    }
    const cleanIdemp = String(idempotencyKey || "").trim();
    if (cleanIdemp && !headers["X-Idempotency-Key"]) {
      headers["X-Idempotency-Key"] = cleanIdemp;
    }
    return headers;
  }

  async requestJson<T>(
    pathname: string,
    init: RequestInit & { readonly useEtag?: boolean; readonly idempotencyKey?: string } = {}
  ): Promise<ApiResponse<T>> {
    const url = `${this.baseOrigin}${pathname.startsWith("/") ? pathname : `/${pathname}`}`;
    const method = (init.method || "GET").toUpperCase();
    const cacheKey = `${this.baseOrigin}|${this.targetDeviceId}|${pathname}`;
    const extraHeaders: Record<string, string> = {};
    if (init.headers && typeof init.headers === "object" && !(init.headers instanceof Headers) && !Array.isArray(init.headers)) {
      Object.assign(extraHeaders, init.headers);
    }
    if (method === "GET" && init.useEtag) {
      const cached = this.etagCache.get(cacheKey);
      if (cached?.etag) extraHeaders["If-None-Match"] = cached.etag;
    }

    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const timeoutId = controller ? setTimeout(() => controller.abort(), this.timeoutMs) : null;
    try {
      const res = await this.fetchImpl(url, {
        ...init,
        method,
        credentials: init.credentials ?? "include",
        headers: this.buildHeaders(
          extraHeaders,
          Boolean(init.body && typeof init.body === "string"),
          init.idempotencyKey
        ),
        ...(controller && !init.signal ? { signal: controller.signal } : {}),
      });
      this.captureTokenRenewal(res.headers);
      const etag = res.headers?.get?.("etag") ?? "";
      if (res.status === 304) {
        const cached = this.etagCache.get(cacheKey);
        return {
          ok: true,
          status: 304,
          notModified: true,
          etag: etag || cached?.etag || "",
          data: (cached?.data as T) ?? null,
          error: "",
        };
      }
      let data: T | null = null;
      const text = await res.text();
      if (text) {
        try {
          data = JSON.parse(text) as T;
        } catch {
          data = null;
        }
      }
      if (!res.ok) {
        return {
          ok: false,
          status: res.status,
          notModified: false,
          etag,
          data,
          error: redactSecretsFromText(`HTTP ${res.status} on ${pathname}`),
        };
      }
      if (
        method === "GET" &&
        init.useEtag &&
        data !== null &&
        typeof data === "object" &&
        (data as Record<string, unknown>).unchanged === true
      ) {
        const cached = this.etagCache.get(cacheKey);
        return {
          ok: true,
          status: 304,
          notModified: true,
          etag: etag || cached?.etag || "",
          data: (cached?.data as T) ?? data,
          error: "",
        };
      }
      if (method === "GET" && init.useEtag && etag && data !== null) {
        this.etagCache.set(cacheKey, { etag, data });
      }
      return { ok: true, status: res.status, notModified: false, etag, data, error: "" };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        status: 0,
        notModified: false,
        etag: "",
        data: null,
        error: redactSecretsFromText(msg),
      };
    } finally {
      if (timeoutId !== null) clearTimeout(timeoutId);
    }
  }

  fetchBoot(opts: FetchBootOptions = {}): Promise<ApiResponse<BootPayload>> {
    const qs = new URLSearchParams();
    if (opts.view) qs.set("view", opts.view);
    if (opts.limit !== undefined && opts.limit > 0) qs.set("limit", String(Math.floor(opts.limit)));
    if (opts.detailId) qs.set("detailId", opts.detailId);
    if (opts.autoDetail) qs.set("autoDetail", "1");
    if (opts.detailLimit !== undefined && opts.detailLimit > 0) {
      qs.set("detailLimit", String(Math.floor(opts.detailLimit)));
    }
    const suffix = qs.toString();
    return this.requestJson<BootPayload>(`/api/ui/bootstrap${suffix ? `?${suffix}` : ""}`, {
      useEtag: !opts.force,
    });
  }

  fetchSessions(query = ""): Promise<ApiResponse<{ readonly sessions: readonly SessionSummary[] }>> {
    const suffix = query ? (query.startsWith("?") ? query : `?${query}`) : "";
    return this.requestJson(`/api/ui/sessions${suffix}`, { useEtag: true });
  }

  /**
   * Matches real src/ui/api.js route: GET /api/ui/sessions?detail=<encoded>
   */
  fetchSessionDetail(
    sessionId: string,
    opts: FetchSessionDetailOptions = {}
  ): Promise<ApiResponse<{ readonly session: SessionDetail }>> {
    const qs = new URLSearchParams();
    qs.set("detail", sessionId);
    if (opts.limit !== undefined && opts.limit > 0) qs.set("limit", String(Math.floor(opts.limit)));
    if (opts.before !== undefined && opts.before > 0) qs.set("before", String(Math.floor(opts.before)));
    if (opts.prefetch) qs.set("prefetch", "1");
    if (opts.version) qs.set("version", opts.version);
    const useEtag = !opts.force && !(opts.before && opts.before > 0);
    return this.requestJson(`/api/ui/sessions?${qs.toString()}`, { useEtag });
  }

  /**
   * Matches real src/ui/api.js route: POST /api/ui/sessions/send with id inside JSON body.
   */
  sendSessionMessage(
    sessionId: string,
    payload: Readonly<Record<string, unknown>>,
    opts: SendSessionMessageOptions = {}
  ): Promise<ApiResponse<Record<string, unknown>>> {
    return this.requestJson("/api/ui/sessions/send", {
      method: "POST",
      body: JSON.stringify({ ...payload, id: sessionId }),
      idempotencyKey: opts.idempotencyKey,
    });
  }

  /**
   * Matches real src/ui/api.js route: POST /api/ui/sessions/stop with id inside JSON body.
   */
  stopSession(sessionId: string): Promise<ApiResponse<Record<string, unknown>>> {
    return this.requestJson("/api/ui/sessions/stop", {
      method: "POST",
      body: JSON.stringify({ id: sessionId }),
    });
  }

  fetchBots(): Promise<ApiResponse<{ readonly bots: readonly BotRecord[]; readonly folders?: readonly BotFolder[] }>> {
    return this.requestJson("/api/ui/bots");
  }

  fetchSharedBotContacts(): Promise<ApiResponse<{ readonly contacts: readonly SharedBotContact[] }>> {
    return this.requestJson("/api/ui/shared-bot-contacts");
  }

  fetchPendingQuestions(limit = 50): Promise<ApiResponse<{ readonly questions: readonly PendingAskQuestion[]; readonly pendingCount?: number }>> {
    return this.requestJson(`/api/ui/questions?limit=${Math.max(1, limit)}`);
  }

  issueWsTicket(): Promise<ApiResponse<{ readonly ticket?: string }>> {
    return this.requestJson("/api/ui/ws-ticket", { method: "POST" });
  }
}

export interface LiveSubscription {
  readonly sessionId?: string;
  readonly sinceVersion?: string;
  readonly terminalId?: string;
  readonly workspaceCwd?: string;
}

export interface WebSocketCloseEventLike {
  readonly code?: number;
  readonly reason?: string;
}

export interface EventSourceErrorEventLike {
  readonly status?: number;
  readonly statusCode?: number;
}

export interface WebSocketLike {
  readonly readyState: number;
  onopen: (() => void) | null;
  onmessage: ((ev: { readonly data: unknown }) => void) | null;
  onerror: (() => void) | null;
  onclose: ((ev?: WebSocketCloseEventLike) => void) | null;
  send(data: string): void;
  close(code?: number): void;
}

export interface EventSourceLike {
  readonly readyState: number;
  onopen: (() => void) | null;
  onmessage: ((ev: { readonly data: unknown }) => void) | null;
  onerror: ((ev?: EventSourceErrorEventLike) => void) | null;
  close(): void;
}

export interface AuthRevokedInfo {
  readonly reason: string;
  readonly code?: number;
  readonly transport: "ws" | "sse";
}

export interface LiveTransportConfig {
  readonly origin: string;
  readonly bearerToken?: string;
  readonly targetDeviceId?: string;
  readonly ticketProvider?: () => Promise<string | null | undefined>;
  readonly wsFactory: (url: string, protocols?: string[]) => WebSocketLike;
  readonly sseFactory?: (url: string) => EventSourceLike;
  readonly subscribeSsePost?: (clientId: string, sub: LiveSubscription) => Promise<void>;
  readonly onEvent: (event: LiveServerEvent) => void;
  readonly onModeChange?: (mode: "ws" | "sse" | "closed") => void;
  readonly onRttMs?: (rttMs: number) => void;
  readonly onAuthRevoked?: (info: AuthRevokedInfo) => void;
  readonly onTokenRenewed?: (token: string, expiresAt: number) => void;
  readonly onIdleTimeout?: (transport: "ws" | "sse") => void;
  readonly pingIntervalMs?: number;
  readonly idleTimeoutMs?: number;
  readonly reconnectRandom?: () => number;
  readonly now?: () => number;
  readonly isBackground?: () => boolean;
  readonly hasKeepAlive?: () => boolean;
}

export const DEFAULT_WS_PING_INTERVAL_MS = 20_000;
export const DEFAULT_LIVE_IDLE_TIMEOUT_MS = 45_000;

export function buildWsProtocols(bearerToken?: string): string[] | undefined {
  const token = String(bearerToken || "").trim();
  if (!token) return undefined;
  return ["lmcp-ui-v1", `lmcp-bearer.${token}`];
}

export function buildStreamUrl(
  origin: string,
  mode: "ws" | "sse",
  sub: LiveSubscription,
  extras: { readonly clientId?: string; readonly ticket?: string; readonly deviceId?: string } = {}
): string {
  const normalized = normalizeEndpointOrigin(origin);
  if (!normalized) {
    throw new Error(`Invalid stream origin: ${redactSecretsFromText(origin)}`);
  }
  const parsed = new URL(normalized);
  const scheme = mode === "ws" ? (parsed.protocol === "https:" ? "wss:" : "ws:") : parsed.protocol;
  const pathname = mode === "ws" ? "/api/ui/ws" : "/api/ui/stream";
  const params = new URLSearchParams();
  if (extras.clientId) params.set("clientId", extras.clientId);
  if (extras.ticket) params.set("ticket", extras.ticket);
  if (extras.deviceId) params.set("device", extras.deviceId);
  if (sub.sessionId) params.set("sessionId", sub.sessionId);
  if (sub.sinceVersion) params.set("version", sub.sinceVersion);
  if (sub.terminalId) params.set("terminalId", sub.terminalId);
  if (sub.workspaceCwd) params.set("workspaceCwd", sub.workspaceCwd);
  const qs = params.toString();
  return `${scheme}//${parsed.host}${pathname}${qs ? `?${qs}` : ""}`;
}

export class LmcpLiveTransport {
  private readonly cfg: LiveTransportConfig;
  private bearerToken: string;
  private mode: "ws" | "sse" | "closed" = "closed";
  private ws: WebSocketLike | null = null;
  private sse: EventSourceLike | null = null;
  private clientId = "";
  private sub: LiveSubscription = {};
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private connectEpoch = 0;
  private wsEverOpened = false;
  private stopped = false;

  constructor(config: LiveTransportConfig) {
    this.cfg = config;
    this.bearerToken = String(config.bearerToken || "").trim();
  }

  private now(): number {
    return this.cfg.now ? this.cfg.now() : Date.now();
  }

  getMode(): "ws" | "sse" | "closed" {
    return this.mode;
  }

  getClientId(): string {
    return this.clientId;
  }

  setBearerToken(token: string): void {
    this.bearerToken = String(token || "").trim();
  }

  start(initialSub: LiveSubscription = {}): void {
    this.stopped = false;
    this.sub = { ...initialSub };
    this.connectEpoch += 1;
    void this.openWebSocket(this.connectEpoch);
  }

  stop(): void {
    this.stopped = true;
    this.connectEpoch += 1;
    this.clearTimers();
    this.closeSockets();
    this.setMode("closed");
  }

  updateSubscription(nextSub: LiveSubscription, force = false): void {
    const changed =
      force ||
      (nextSub.sessionId || "") !== (this.sub.sessionId || "") ||
      (nextSub.terminalId || "") !== (this.sub.terminalId || "") ||
      (nextSub.workspaceCwd || "") !== (this.sub.workspaceCwd || "");
    if (!changed) return;
    this.sub = { ...nextSub };
    if (this.mode === "ws" && this.ws && this.ws.readyState === 1) {
      this.ws.send(JSON.stringify({ type: "subscribe", ...this.sub }));
      return;
    }
    if (this.mode === "sse" && this.clientId && this.cfg.subscribeSsePost) {
      void this.cfg.subscribeSsePost(this.clientId, this.sub);
    }
  }

  private setMode(next: "ws" | "sse" | "closed"): void {
    if (this.mode === next) return;
    this.mode = next;
    this.cfg.onModeChange?.(next);
  }

  private clearReconnect(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private clearPingTimer(): void {
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private clearIdleTimer(): void {
    if (this.idleTimer !== null) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private clearTimers(): void {
    this.clearReconnect();
    this.clearPingTimer();
    this.clearIdleTimer();
  }

  private startPingLoop(socket: WebSocketLike): void {
    this.clearPingTimer();
    const intervalMs = Math.max(50, this.cfg.pingIntervalMs ?? DEFAULT_WS_PING_INTERVAL_MS);
    const sendPing = () => {
      if (this.stopped || this.ws !== socket || socket.readyState !== 1) return;
      try {
        socket.send(JSON.stringify({ type: "ping", ts: this.now() }));
      } catch {
        // Handled by socket close / idle watchdog.
      }
    };
    this.pingTimer = setInterval(sendPing, intervalMs);
  }

  private resetIdleWatchdog(transport: "ws" | "sse", epoch: number): void {
    this.clearIdleTimer();
    const timeoutMs = Math.max(50, this.cfg.idleTimeoutMs ?? DEFAULT_LIVE_IDLE_TIMEOUT_MS);
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this.stopped || epoch !== this.connectEpoch) return;
      this.cfg.onIdleTimeout?.(transport);
      this.clearPingTimer();
      this.closeSockets();
      this.setMode("closed");
      this.scheduleReconnect();
    }, timeoutMs);
  }

  private handleAuthRevoked(info: AuthRevokedInfo): void {
    if (this.stopped) return;
    this.stop();
    this.cfg.onAuthRevoked?.(info);
  }

  private async resolveTicket(): Promise<string> {
    if (!this.cfg.ticketProvider) return "";
    try {
      const raw = await this.cfg.ticketProvider();
      return String(raw || "").trim();
    } catch {
      return "";
    }
  }

  private closeSockets(): void {
    if (this.ws) {
      const old = this.ws;
      this.ws = null;
      old.onopen = null;
      old.onmessage = null;
      old.onerror = null;
      old.onclose = null;
      try {
        old.close(1000);
      } catch {
        // Ignore close error on already-closed socket.
      }
    }
    if (this.sse) {
      const old = this.sse;
      this.sse = null;
      old.onopen = null;
      old.onmessage = null;
      old.onerror = null;
      try {
        old.close();
      } catch {
        // Ignore close error on already-closed stream.
      }
    }
  }

  private handleIncomingRaw(rawData: unknown, transport: "ws" | "sse", epoch: number): void {
    if (this.stopped || epoch !== this.connectEpoch) return;
    this.resetIdleWatchdog(transport, epoch);
    let msg: LiveServerEvent | null = null;
    try {
      msg = JSON.parse(String(rawData || "")) as LiveServerEvent;
    } catch {
      return;
    }
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "auth_revoked") {
      this.handleAuthRevoked({ reason: "server_auth_revoked", transport });
      return;
    }
    if (msg.type === "connected") {
      this.reconnectAttempt = 0;
      if (msg.clientId) this.clientId = String(msg.clientId);
      if (typeof msg.renewedToken === "string" && msg.renewedToken.trim()) {
        const nextTok = msg.renewedToken.trim();
        this.bearerToken = nextTok;
        this.cfg.onTokenRenewed?.(nextTok, Number(msg.expiresAt ?? 0) || 0);
      }
      if (msg.transport === "ws" || msg.transport === "sse") {
        this.setMode(msg.transport);
      }
    }
    if (msg.type === "pong" && typeof msg.ts === "number") {
      this.cfg.onRttMs?.(Math.max(1, Math.round(this.now() - msg.ts)));
      return;
    }
    this.cfg.onEvent(msg);
  }

  private async openWebSocket(epoch: number): Promise<void> {
    this.clearTimers();
    this.closeSockets();
    this.wsEverOpened = false;
    const ticket = await this.resolveTicket();
    if (this.stopped || epoch !== this.connectEpoch) return;
    const url = buildStreamUrl(this.cfg.origin, "ws", this.sub, {
      ticket,
      deviceId: this.cfg.targetDeviceId,
    });
    const protocols = buildWsProtocols(this.bearerToken);
    let socket: WebSocketLike;
    try {
      socket = this.cfg.wsFactory(url, protocols);
    } catch {
      if (this.cfg.sseFactory) {
        void this.openSseFallback(epoch);
      } else {
        this.scheduleReconnect();
      }
      return;
    }
    this.ws = socket;
    socket.onopen = () => {
      if (this.ws !== socket || this.stopped || epoch !== this.connectEpoch) return;
      this.wsEverOpened = true;
      this.reconnectAttempt = 0;
      this.setMode("ws");
      socket.send(JSON.stringify({ type: "subscribe", ...this.sub }));
      this.startPingLoop(socket);
      this.resetIdleWatchdog("ws", epoch);
    };
    socket.onmessage = (ev) => {
      if (this.ws !== socket) return;
      this.handleIncomingRaw(ev.data, "ws", epoch);
    };
    const onDown = (closeEv?: WebSocketCloseEventLike) => {
      if (this.ws !== socket) return;
      this.ws = null;
      this.clearPingTimer();
      this.clearIdleTimer();
      if (this.stopped || epoch !== this.connectEpoch) return;
      if (closeEv?.code === 4401 || closeEv?.code === 4403) {
        this.handleAuthRevoked({
          reason: closeEv.reason || `ws_close_${closeEv.code}`,
          code: closeEv.code,
          transport: "ws",
        });
        return;
      }
      // If WS failed before handshake completed and SSE fallback is configured, switch cleanly to SSE.
      if (!this.wsEverOpened && this.cfg.sseFactory) {
        void this.openSseFallback(epoch);
        return;
      }
      this.setMode("closed");
      this.scheduleReconnect();
    };
    socket.onerror = () => onDown();
    socket.onclose = (ev) => onDown(ev);
  }

  private async openSseFallback(epoch: number): Promise<void> {
    if (!this.cfg.sseFactory) return;
    this.clearTimers();
    this.closeSockets();
    const ticket = await this.resolveTicket();
    if (this.stopped || epoch !== this.connectEpoch) return;
    const url = buildStreamUrl(this.cfg.origin, "sse", this.sub, {
      clientId: this.clientId,
      ticket,
      deviceId: this.cfg.targetDeviceId,
    });
    const stream = this.cfg.sseFactory(url);
    this.sse = stream;
    stream.onopen = () => {
      if (this.sse !== stream || this.stopped || epoch !== this.connectEpoch) return;
      this.reconnectAttempt = 0;
      this.setMode("sse");
      this.resetIdleWatchdog("sse", epoch);
    };
    stream.onmessage = (ev) => {
      if (this.sse !== stream) return;
      this.handleIncomingRaw(ev.data, "sse", epoch);
    };
    stream.onerror = (ev) => {
      if (this.sse !== stream) return;
      this.sse = null;
      this.clearIdleTimer();
      if (this.stopped || epoch !== this.connectEpoch) return;
      const errStatus = Number(ev?.status ?? ev?.statusCode ?? 0);
      if (errStatus === 401 || errStatus === 403) {
        this.handleAuthRevoked({
          reason: `sse_http_${errStatus}`,
          code: errStatus,
          transport: "sse",
        });
        return;
      }
      this.setMode("closed");
      this.scheduleReconnect();
    };
  }

  private scheduleReconnect(): void {
    if (this.stopped) return;
    this.clearReconnect();
    const stepIdx = Math.min(this.reconnectAttempt, RECONNECT_BACKOFF_STEPS_MS.length - 1);
    const baseDelay = RECONNECT_BACKOFF_STEPS_MS[stepIdx] ?? 30_000;
    const rand = this.cfg.reconnectRandom ? this.cfg.reconnectRandom() : Math.random();
    let delay = Math.max(200, Math.round(baseDelay * (0.75 + rand * 0.5)));
    if (this.cfg.isBackground?.()) {
      delay = Math.max(delay, this.cfg.hasKeepAlive?.() ? 3_000 : 30_000);
    }
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.stopped) return;
      this.connectEpoch += 1;
      void this.openWebSocket(this.connectEpoch);
    }, delay);
  }
}
