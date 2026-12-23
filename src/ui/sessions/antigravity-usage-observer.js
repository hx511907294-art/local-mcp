import { Worker } from "node:worker_threads";

const REFRESH_INTERVAL_MS = 60_000;
const DEFAULT_IDLE_WORKER_TTL_MS = 120_000;

export function createAntigravityUsageObserver({
  homeDir,
  env = process.env,
  onUpdate = () => {},
  retryIntervalMs = 5000,
  maxAutoRetries = 4,
  refreshIntervalMs = REFRESH_INTERVAL_MS,
  idleTerminateMs = DEFAULT_IDLE_WORKER_TTL_MS,
} = {}) {
  let worker = null;
  let snapshot = null;
  let pending = false;
  let lastRequested = 0;
  let closed = false;
  let retryTimer = null;
  let idleTimer = null;
  let failures = 0;
  let autoRetryScan = false;
  const maxRetries = Math.max(0, Number.isFinite(Number(maxAutoRetries)) ? Math.floor(Number(maxAutoRetries)) : 4);
  const scanIntervalMs = Math.max(0, Number.isFinite(Number(refreshIntervalMs)) ? Math.floor(Number(refreshIntervalMs)) : REFRESH_INTERVAL_MS);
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

  function retryLater() {
    if (closed || retryTimer || failures >= maxRetries) return;
    clearIdleTimer();
    const delay = Math.min(60_000, Math.max(1, retryIntervalMs) * (2 ** Math.min(failures, 4)));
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
    if (!pending && Date.now() - lastRequested >= scanIntervalMs) {
      clearIdleTimer();
      lastRequested = Date.now();
      autoRetryScan = fromRetry;
      try {
        if (!worker) {
          const spawned = new Worker(new URL("./antigravity-usage-worker.js", import.meta.url), {
            workerData: { homeDir, env: { T3CODE_HOME: env?.T3CODE_HOME || "" } },
          });
          worker = spawned;
          spawned.unref();
          spawned.on("message", (result) => {
            if (closed || worker !== spawned) return;
            pending = false;
            const wasAutoRetry = autoRetryScan;
            autoRetryScan = false;
            snapshot = result?.complete ? result : null;
            if (snapshot) {
              failures = 0;
            } else {
              const noFilesChanged = wasAutoRetry && Number(result?.scannedFiles) === 0;
              if (!wasAutoRetry && Number(result?.scannedFiles) > 0) failures = 0;
              if (!noFilesChanged) retryLater();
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
              retryLater();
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
              retryLater();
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
        retryLater();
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
