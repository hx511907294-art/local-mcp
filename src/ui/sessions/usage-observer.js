import { Worker } from "node:worker_threads";

const DEFAULT_IDLE_WORKER_TTL_MS = 120_000;

export function createUsageObserver({
  workerUrl,
  workerData,
  onUpdate = () => {},
  refreshIntervalMs = 60_000,
  retryIntervalMs = 5_000,
  maxAutoRetries = 4,
  idleTerminateMs = DEFAULT_IDLE_WORKER_TTL_MS,
  isResultValid = (result) => Boolean(result?.available && result.complete),
  shouldRetry = (result) => Boolean(result?.available && (result.incompleteFiles > 0 || (result.files > 0 && result.hasUsage !== false))),
} = {}) {
  let worker = null;
  let snapshot = null;
  let pending = false;
  let closed = false;
  let lastRequested = 0;
  let retryTimer = null;
  let idleTimer = null;
  let failures = 0;
  let autoRetryScan = false;
  const maxRetries = Math.max(0, Number.isFinite(Number(maxAutoRetries)) ? Math.floor(Number(maxAutoRetries)) : 4);
  const idleTtlMs = Math.max(0, Number.isFinite(Number(idleTerminateMs)) ? Math.floor(Number(idleTerminateMs)) : DEFAULT_IDLE_WORKER_TTL_MS);

  function clearIdleTimer() {
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  }

  function terminateIdleWorker() {
    if (closed || !worker || pending || retryTimer) return;
    const idleWorker = worker;
    worker = null;
    try {
      const terminating = idleWorker.terminate();
      terminating?.catch?.(() => {});
    } catch {}
  }

  function scheduleIdleTerminate() {
    clearIdleTimer();
    if (closed || !worker || pending || retryTimer || !(idleTtlMs > 0)) return;
    idleTimer = setTimeout(() => {
      idleTimer = null;
      terminateIdleWorker();
    }, idleTtlMs);
    idleTimer.unref?.();
  }

  function retry() {
    if (closed || retryTimer || failures >= maxRetries) return;
    clearIdleTimer();
    const delay = Math.min(60_000, Math.max(1, Number(retryIntervalMs) || 5000) * (2 ** Math.min(failures, 4)));
    failures += 1;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      lastRequested = 0;
      requestScan(true);
    }, delay);
    retryTimer.unref();
  }

  function requestScan(fromRetry = false) {
    if (closed) return null;
    if (!pending && Date.now() - lastRequested >= refreshIntervalMs) {
      clearIdleTimer();
      lastRequested = Date.now();
      autoRetryScan = fromRetry;
      try {
        if (!worker) {
          const spawned = new Worker(workerUrl, { workerData });
          worker = spawned;
          spawned.unref();
          spawned.on("message", (result) => {
            if (closed || worker !== spawned) return;
            pending = false;
            const wasAutoRetry = autoRetryScan;
            autoRetryScan = false;
            snapshot = isResultValid(result) ? result : null;
            if (snapshot) {
              failures = 0;
            } else if (shouldRetry(result)) {
              const noFilesChanged = wasAutoRetry && Number(result?.scannedFiles) === 0;
              if (!wasAutoRetry && Number(result?.scannedFiles) > 0) failures = 0;
              if (!noFilesChanged) retry();
            }
            onUpdate(snapshot);
            if (!closed && worker === spawned && !pending && !retryTimer) {
              scheduleIdleTerminate();
            }
          });
          spawned.on("error", () => {
            if (worker !== spawned) return;
            clearIdleTimer();
            pending = false;
            autoRetryScan = false;
            snapshot = null;
            worker = null;
            if (!closed) {
              retry();
              onUpdate(null);
            }
          });
          spawned.on("exit", () => {
            if (worker !== spawned) return;
            clearIdleTimer();
            pending = false;
            autoRetryScan = false;
            worker = null;
            if (!closed && !retryTimer) {
              snapshot = null;
              retry();
              onUpdate(null);
            }
          });
        }
        pending = true;
        worker.postMessage("scan");
      } catch {
        pending = false;
        autoRetryScan = false;
        snapshot = null;
        retry();
      }
    }
    return snapshot;
  }

  function getSnapshot() {
    return requestScan(false);
  }

  function close() {
    closed = true;
    clearIdleTimer();
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    const activeWorker = worker;
    worker = null;
    snapshot = null;
    const terminating = activeWorker?.terminate();
    terminating?.catch?.(() => {});
    return terminating;
  }

  return { getSnapshot, close };
}

export function mergeObservedUsageSummary(engine, base, usage, { allowPartialZero = false } = {}) {
  const isComplete = Boolean(usage?.complete);
  const summary = {
    ...(base || { engine, sessionCount: 0, sessionsWithUsage: 0 }),
    totalTokensObserved: isComplete ? Number(usage.totalTokens || 0) : (allowPartialZero ? 0 : null),
    usageCoverage: "retained_local_logs",
  };
  for (const field of ["inputTokens", "outputTokens", "cacheReadTokens", "cacheCreationTokens", "cacheHitRate", "inputTokenSemantics", "requestCount"]) {
    if (isComplete && usage[field] !== undefined) summary[field] = usage[field];
    else delete summary[field];
  }
  if (isComplete && !summary.latestModel && usage.latestModel) summary.latestModel = usage.latestModel;
  if (isComplete && !summary.latestContextTokens && usage.latestContextTokens > 0) summary.latestContextTokens = usage.latestContextTokens;
  if (isComplete && !summary.latestUpdatedAt && usage.latestUpdatedAt) summary.latestUpdatedAt = usage.latestUpdatedAt;
  return summary;
}
