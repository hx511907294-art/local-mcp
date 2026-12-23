// Shared Multipath Connection Engine (Path Engine) for Web & Android WebView.
// Event-driven only: NO background setInterval polling probes.
// Triggered strictly on cold start, network/VPN change, resume, manual retry, or >=2 consecutive WS failures.

const DEFAULT_STORAGE_KEY = "lmcp_path_engine_v1";
const DEFAULT_STAGGER_MS = 180;
const DEFAULT_LAN_GRACE_MS = 350;
const DEFAULT_PROBE_TIMEOUT_MS = 2200;
const DEFAULT_FAIL_STREAK_TO_RACE = 2;
const DEFAULT_CIRCUIT_THRESHOLD = 2;
const CIRCUIT_BACKOFF_STEPS_MS = [30_000, 60_000, 180_000];
const EWMA_ALPHA = 0.35;
const MAX_PROFILES = 8;
const MAX_ORIGINS_PER_PROFILE = 16;

function normalizeOrigin(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  try {
    const u = new URL(/^wss?:\/\//i.test(s) ? s.replace(/^ws/i, "http") : s);
    if (u.protocol !== "http:" && u.protocol !== "https:") return "";
    return u.origin;
  } catch {
    return "";
  }
}

export function buildNetworkProfileKey({
  transport = "unknown",
  hasVpn = false,
  hasGlobalIpv6 = false,
} = {}) {
  const raw = String(transport || "").trim().toLowerCase();
  const base =
    raw === "wifi" || raw === "cellular" || raw === "ethernet"
      ? raw
      : raw === "4g" || raw === "5g" || raw === "3g" || raw === "2g"
        ? "cellular"
        : "unknown";
  const parts = [base];
  if (hasVpn) parts.push("vpn");
  if (hasGlobalIpv6) parts.push("v6");
  return parts.join("+");
}

function isLocalOrLanKind(kind, origin = "") {
  if (kind === "local" || kind === "lan") return true;
  if (!origin) return false;
  try {
    const h = new URL(origin).hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (h === "localhost" || h === "::1" || h.startsWith("127.")) return true;
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(h)) {
      const [a, b] = h.split(".").map(Number);
      if (a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31)) return true;
    }
    return false;
  } catch {
    return false;
  }
}

function computeCandidateScore(candidate, stat, profileKey, now) {
  const kind = String(candidate.kind || "custom");
  const isLan = isLocalOrLanKind(kind, candidate.origin);
  const isV6 = kind === "ipv6";
  const onWifi = profileKey.startsWith("wifi");
  const hasV6Profile = profileKey.includes("+v6");
  const hasVpn = profileKey.includes("+vpn");

  let score = Number(candidate.priority || 50);
  if (isLan) {
    score += onWifi && !hasVpn ? 80 : -60;
  } else if (isV6) {
    score += hasV6Profile ? 40 : -50;
  }
  if (candidate.temporary) {
    score -= 25;
  }

  if (stat) {
    const open = Number(stat.circuitOpenUntil || 0) > now;
    if (open) {
      score -= 500;
    }
    if (stat.lastOkAt > 0 && stat.consecutiveFails === 0) {
      score += 45;
      // Recent success bonus decays over 1 hour
      const ageMs = Math.max(0, now - stat.lastOkAt);
      if (ageMs < 3_600_000) score += Math.round(15 * (1 - ageMs / 3_600_000));
    }
    if (typeof stat.ewmaRttMs === "number" && Number.isFinite(stat.ewmaRttMs) && stat.ewmaRttMs > 0) {
      // Lower RTT gets higher score (capped)
      score += Math.max(-40, Math.min(40, Math.round((250 - stat.ewmaRttMs) / 10)));
    }
    if (stat.consecutiveFails > 0) {
      score -= Math.min(120, stat.consecutiveFails * 35);
    }
  }
  return score;
}

export function createMultipathEngine({
  getCandidates = () => [],
  probeFn = null,
  onSwitch = null,
  onStateChange = null,
  onPersist = null,
  storage = null,
  storageKey = DEFAULT_STORAGE_KEY,
  nowFn = () => Date.now(),
  staggerMs = DEFAULT_STAGGER_MS,
  lanGraceMs = DEFAULT_LAN_GRACE_MS,
  probeTimeoutMs = DEFAULT_PROBE_TIMEOUT_MS,
  failStreakToRace = DEFAULT_FAIL_STREAK_TO_RACE,
  circuitThreshold = DEFAULT_CIRCUIT_THRESHOLD,
} = {}) {
  let profile = {
    transport: "unknown",
    hasVpn: false,
    hasGlobalIpv6: false,
  };
  let profileKey = buildNetworkProfileKey(profile);
  let statsByProfile = {};
  let wsFailStreak = 0;
  let activeRacePromise = null;
  let lastRaceAt = 0;
  let lastRaceResult = null;
  let lastSelectedOrigin = "";
  let lastSelectedKind = "";

  function now() {
    return Number(nowFn()) || Date.now();
  }

  function trimStats() {
    const entries = Object.entries(statsByProfile);
    if (entries.length > MAX_PROFILES) {
      entries.sort((a, b) => {
        const aMax = Math.max(...Object.values(a[1] || {}).map((s) => Number(s?.lastOkAt || s?.lastFailAt || 0)), 0);
        const bMax = Math.max(...Object.values(b[1] || {}).map((s) => Number(s?.lastOkAt || s?.lastFailAt || 0)), 0);
        return bMax - aMax;
      });
      statsByProfile = Object.fromEntries(entries.slice(0, MAX_PROFILES));
    }
    for (const [pk, bucket] of Object.entries(statsByProfile)) {
      const originEntries = Object.entries(bucket || {});
      if (originEntries.length > MAX_ORIGINS_PER_PROFILE) {
        originEntries.sort(
          (a, b) =>
            Math.max(Number(b[1]?.lastOkAt || 0), Number(b[1]?.lastFailAt || 0)) -
            Math.max(Number(a[1]?.lastOkAt || 0), Number(a[1]?.lastFailAt || 0))
        );
        statsByProfile[pk] = Object.fromEntries(originEntries.slice(0, MAX_ORIGINS_PER_PROFILE));
      }
    }
  }

  function ensureBucket(pk = profileKey) {
    if (!statsByProfile[pk] || typeof statsByProfile[pk] !== "object") {
      statsByProfile[pk] = {};
    }
    return statsByProfile[pk];
  }

  function getStat(origin, pk = profileKey) {
    const clean = normalizeOrigin(origin);
    if (!clean) return null;
    return statsByProfile[pk]?.[clean] || null;
  }

  function persist() {
    trimStats();
    const payload = JSON.stringify({ v: 1, profileKey, statsByProfile });
    try {
      if (storage && typeof storage.setItem === "function") {
        storage.setItem(storageKey, payload);
      }
    } catch {}
    try {
      onPersist?.(payload);
    } catch {}
  }

  function hydrate(rawJson = null) {
    let text = rawJson;
    if (text === null || text === undefined) {
      try {
        if (storage && typeof storage.getItem === "function") {
          text = storage.getItem(storageKey);
        }
      } catch {
        text = null;
      }
    }
    if (!text) return false;
    try {
      const parsed = typeof text === "string" ? JSON.parse(text) : text;
      if (!parsed || typeof parsed !== "object") return false;
      const incoming = parsed.statsByProfile;
      if (!incoming || typeof incoming !== "object") return false;
      const sanitized = {};
      for (const [pk, bucket] of Object.entries(incoming)) {
        if (!/^[a-z0-9_+]+$/i.test(pk) || !bucket || typeof bucket !== "object") continue;
        const cleanBucket = {};
        for (const [orig, st] of Object.entries(bucket)) {
          const cleanOrigin = normalizeOrigin(orig);
          if (!cleanOrigin || !st || typeof st !== "object") continue;
          cleanBucket[cleanOrigin] = {
            kind: String(st.kind || "custom").slice(0, 16),
            ewmaRttMs:
              typeof st.ewmaRttMs === "number" && Number.isFinite(st.ewmaRttMs) && st.ewmaRttMs > 0
                ? Math.round(st.ewmaRttMs)
                : null,
            lastOkAt: Math.max(0, Number(st.lastOkAt || 0) || 0),
            lastFailAt: Math.max(0, Number(st.lastFailAt || 0) || 0),
            successCount: Math.max(0, Math.floor(Number(st.successCount || 0) || 0)),
            consecutiveFails: Math.max(0, Math.floor(Number(st.consecutiveFails || 0) || 0)),
            circuitOpenUntil: Math.max(0, Number(st.circuitOpenUntil || 0) || 0),
          };
        }
        if (Object.keys(cleanBucket).length > 0) {
          sanitized[pk] = cleanBucket;
        }
      }
      statsByProfile = sanitized;
      trimStats();
      return true;
    } catch {
      return false;
    }
  }

  function recordSuccess(origin, { rttMs = null, kind = "", pk = profileKey } = {}) {
    const clean = normalizeOrigin(origin);
    if (!clean) return;
    const bucket = ensureBucket(pk);
    const prev = bucket[clean] || {
      kind: kind || "custom",
      ewmaRttMs: null,
      lastOkAt: 0,
      lastFailAt: 0,
      successCount: 0,
      consecutiveFails: 0,
      circuitOpenUntil: 0,
    };
    const ts = now();
    const numericRtt = Number(rttMs);
    const validRtt = Number.isFinite(numericRtt) && numericRtt >= 0 ? Math.max(1, Math.round(numericRtt)) : null;
    const nextEwma =
      validRtt === null
        ? prev.ewmaRttMs
        : prev.ewmaRttMs === null
          ? validRtt
          : Math.round(EWMA_ALPHA * validRtt + (1 - EWMA_ALPHA) * prev.ewmaRttMs);
    bucket[clean] = {
      kind: kind || prev.kind || "custom",
      ewmaRttMs: nextEwma,
      lastOkAt: ts,
      lastFailAt: prev.lastFailAt || 0,
      successCount: (prev.successCount || 0) + 1,
      consecutiveFails: 0,
      circuitOpenUntil: 0,
    };
    wsFailStreak = 0;
    lastSelectedOrigin = clean;
    lastSelectedKind = bucket[clean].kind;
    persist();
  }

  function recordFailure(origin, { pk = profileKey, kind = "" } = {}) {
    const clean = normalizeOrigin(origin);
    if (!clean) return;
    const bucket = ensureBucket(pk);
    const prev = bucket[clean] || {
      kind: kind || "custom",
      ewmaRttMs: null,
      lastOkAt: 0,
      lastFailAt: 0,
      successCount: 0,
      consecutiveFails: 0,
      circuitOpenUntil: 0,
    };
    const ts = now();
    const consecutiveFails = (prev.consecutiveFails || 0) + 1;
    let circuitOpenUntil = prev.circuitOpenUntil || 0;
    if (consecutiveFails >= circuitThreshold) {
      const stepIdx = Math.min(
        CIRCUIT_BACKOFF_STEPS_MS.length - 1,
        Math.max(0, consecutiveFails - circuitThreshold)
      );
      circuitOpenUntil = ts + CIRCUIT_BACKOFF_STEPS_MS[stepIdx];
    }
    bucket[clean] = {
      ...prev,
      kind: kind || prev.kind || "custom",
      lastFailAt: ts,
      consecutiveFails,
      circuitOpenUntil,
    };
    persist();
  }

  function resetCircuits(pk = profileKey) {
    const bucket = statsByProfile[pk];
    if (!bucket) return;
    for (const st of Object.values(bucket)) {
      if (st) {
        st.circuitOpenUntil = 0;
        st.consecutiveFails = 0;
      }
    }
  }

  function getOrderedCandidates(pk = profileKey) {
    const raw = typeof getCandidates === "function" ? getCandidates() : [];
    const ts = now();
    const seen = new Set();
    const list = [];
    for (const item of Array.isArray(raw) ? raw : []) {
      const origin = normalizeOrigin(typeof item === "string" ? item : item?.origin || item?.url || "");
      if (!origin || seen.has(origin)) continue;
      seen.add(origin);
      const kind = typeof item === "object" && item?.kind ? String(item.kind) : "custom";
      const priority = typeof item === "object" && Number.isFinite(Number(item?.priority)) ? Number(item.priority) : 50;
      const temporary = Boolean(typeof item === "object" && item?.temporary);
      const stat = getStat(origin, pk);
      list.push({
        origin,
        kind,
        priority,
        temporary,
        isLocalOrLan: isLocalOrLanKind(kind, origin),
        stat,
        circuitOpen: Boolean(stat && Number(stat.circuitOpenUntil || 0) > ts),
        score: computeCandidateScore({ origin, kind, priority, temporary }, stat, pk, ts),
      });
    }
    list.sort((a, b) => b.score - a.score);
    return list;
  }

  function pickPreferredOrigin(pk = profileKey) {
    const ordered = getOrderedCandidates(pk);
    return ordered[0] || null;
  }

  async function race({ reason = "auto", currentOrigin = "", force = false } = {}) {
    const cleanCurrent = normalizeOrigin(currentOrigin || lastSelectedOrigin);
    const ordered = getOrderedCandidates(profileKey);
    if (ordered.length === 0) {
      return { ok: false, switched: false, origin: cleanCurrent, reason, profileKey, unreachable: true };
    }
    if (typeof probeFn !== "function") {
      return { ok: false, switched: false, origin: cleanCurrent, reason, profileKey, error: "no_probe_fn" };
    }

    const ts = now();
    if (!force && activeRacePromise) return activeRacePromise;
    if (!force && ts - lastRaceAt < 1200) {
      return { ...(lastRaceResult || { ok: false, switched: false, origin: cleanCurrent }), throttled: true };
    }
    if (activeRacePromise) return activeRacePromise;

    lastRaceAt = ts;
    const raceProfileKey = profileKey;
    // Try non-circuit-open candidates first; if all are open, probe all as last resort.
    const healthyPool = ordered.filter((c) => !c.circuitOpen);
    const probePool = healthyPool.length > 0 ? healthyPool : ordered;

    // Wave 0: top preferred + (when on Wi-Fi/non-VPN) best LAN candidate, or (when v6) best IPv6 candidate.
    const wave0 = [];
    const pushUnique = (arr, item) => {
      if (item && !arr.some((x) => x.origin === item.origin)) arr.push(item);
    };
    pushUnique(wave0, probePool[0]);
    if (raceProfileKey.startsWith("wifi") && !raceProfileKey.includes("+vpn")) {
      pushUnique(wave0, probePool.find((c) => c.isLocalOrLan));
    }
    if (raceProfileKey.includes("+v6")) {
      pushUnique(wave0, probePool.find((c) => c.kind === "ipv6"));
    }
    const waveRest = probePool.filter((c) => !wave0.some((w) => w.origin === c.origin));

    activeRacePromise = (async () => {
      try {
        const results = await new Promise((resolve) => {
          const collected = [];
          const launched = new Set();
          let settledCount = 0;
          let finished = false;
          let graceTimer = null;
          const staggerTimers = [];
          const totalPlanned = wave0.length + waveRest.length;

          const finishNow = () => {
            if (finished) return;
            finished = true;
            if (graceTimer) clearTimeout(graceTimer);
            for (const t of staggerTimers) clearTimeout(t);
            resolve(collected);
          };

          const launch = (cand) => {
            if (finished || launched.has(cand.origin)) return;
            launched.add(cand.origin);
            Promise.resolve()
              .then(() => probeFn(cand.origin, { timeoutMs: probeTimeoutMs, kind: cand.kind, profileKey: raceProfileKey }))
              .then(
                (res) => ({
                  origin: cand.origin,
                  kind: cand.kind,
                  isLocalOrLan: cand.isLocalOrLan,
                  ok: Boolean(res?.ok),
                  rttMs: Number.isFinite(Number(res?.rttMs)) ? Number(res.rttMs) : Infinity,
                  identityMismatch: Boolean(res?.identityMismatch),
                }),
                () => ({
                  origin: cand.origin,
                  kind: cand.kind,
                  isLocalOrLan: cand.isLocalOrLan,
                  ok: false,
                  rttMs: Infinity,
                  identityMismatch: false,
                })
              )
              .then((entry) => {
                if (finished) return;
                collected.push(entry);
                settledCount += 1;
                if (entry.ok) {
                  recordSuccess(entry.origin, { rttMs: entry.rttMs, kind: entry.kind, pk: raceProfileKey });
                } else {
                  recordFailure(entry.origin, { kind: entry.kind, pk: raceProfileKey });
                }
                if (settledCount >= totalPlanned) {
                  finishNow();
                  return;
                }
                if (entry.ok && !graceTimer) {
                  // Wait briefly for a potentially faster LAN/IPv6 candidate already in flight
                  const waitMore = probePool.some((c) => !collected.some((r) => r.origin === c.origin) && (c.isLocalOrLan || c.kind === "ipv6"));
                  graceTimer = setTimeout(finishNow, waitMore ? lanGraceMs : 80);
                } else if (!entry.ok && settledCount === wave0.length && waveRest.length > 0) {
                  // Wave 0 all failed immediately; launch remaining backup endpoints right away
                  for (const restCand of waveRest) launch(restCand);
                }
              });
          };

          for (const c of wave0) launch(c);
          waveRest.forEach((c, idx) => {
            const delay = Math.max(0, staggerMs * (idx + 1));
            const t = setTimeout(() => launch(c), delay);
            staggerTimers.push(t);
          });
        });

        const okList = results.filter((r) => r.ok && !r.identityMismatch);
        if (okList.length === 0) {
          const out = {
            ok: false,
            switched: false,
            origin: cleanCurrent,
            reason,
            profileKey: raceProfileKey,
            unreachable: true,
            results,
          };
          lastRaceResult = out;
          onStateChange?.(getSnapshot());
          return out;
        }

        okList.sort((a, b) => {
          const diff = a.rttMs - b.rttMs;
          if (Math.abs(diff) <= 15 && a.isLocalOrLan !== b.isLocalOrLan) {
            return a.isLocalOrLan ? -1 : 1;
          }
          if (Math.abs(diff) <= 15 && (a.kind === "ipv6") !== (b.kind === "ipv6")) {
            return a.kind === "ipv6" ? -1 : 1;
          }
          return diff;
        });

        const best = okList[0];
        const currentRes = okList.find((r) => r.origin === cleanCurrent) || null;
        const shouldSwitch = Boolean(
          best.origin &&
            best.origin !== cleanCurrent &&
            (!currentRes ||
              best.rttMs + 25 < currentRes.rttMs ||
              (best.isLocalOrLan && !currentRes.isLocalOrLan && best.rttMs <= currentRes.rttMs + 15) ||
              (best.kind === "ipv6" && !currentRes.isLocalOrLan && best.rttMs <= currentRes.rttMs + 10))
        );

        lastSelectedOrigin = shouldSwitch ? best.origin : cleanCurrent || best.origin;
        lastSelectedKind = shouldSwitch ? best.kind : (currentRes?.kind || best.kind);
        wsFailStreak = 0;

        const out = {
          ok: true,
          switched: shouldSwitch,
          origin: lastSelectedOrigin,
          kind: lastSelectedKind,
          previousOrigin: cleanCurrent,
          rttMs: Math.round((shouldSwitch ? best.rttMs : currentRes?.rttMs ?? best.rttMs) || 0),
          reason,
          profileKey: raceProfileKey,
          results,
        };
        lastRaceResult = out;
        if (shouldSwitch) {
          onSwitch?.(out);
        }
        onStateChange?.(getSnapshot());
        return out;
      } finally {
        activeRacePromise = null;
      }
    })();

    return activeRacePromise;
  }

  function recordWsFailure({ currentOrigin = "", reason = "ws_error" } = {}) {
    wsFailStreak += 1;
    if (currentOrigin) {
      recordFailure(currentOrigin, { pk: profileKey });
    }
    if (wsFailStreak >= failStreakToRace) {
      return race({ reason: `ws_fail_streak:${reason}`, currentOrigin, force: true });
    }
    return null;
  }

  function recordWsSuccess({ origin = "", rttMs = null, kind = "" } = {}) {
    wsFailStreak = 0;
    if (origin) {
      recordSuccess(origin, { rttMs, kind, pk: profileKey });
    }
  }

  function handleNetworkChange({
    transport = profile.transport,
    hasVpn = profile.hasVpn,
    hasGlobalIpv6 = profile.hasGlobalIpv6,
    online = true,
    reason = "network_changed",
    currentOrigin = "",
    autoRace = false,
  } = {}) {
    const nextProfile = {
      transport: transport || "unknown",
      hasVpn: Boolean(hasVpn),
      hasGlobalIpv6: Boolean(hasGlobalIpv6),
    };
    const nextKey = buildNetworkProfileKey(nextProfile);
    const changed = nextKey !== profileKey;
    profile = nextProfile;
    profileKey = nextKey;
    wsFailStreak = 0;
    if (changed) {
      resetCircuits(nextKey);
      onStateChange?.(getSnapshot());
    }
    if (online && autoRace) {
      return race({ reason: changed ? `profile_changed:${reason}` : reason, currentOrigin, force: true });
    }
    return null;
  }

  function getSnapshot() {
    const ordered = getOrderedCandidates(profileKey);
    return {
      profile: { ...profile },
      profileKey,
      wsFailStreak,
      selectedOrigin: lastSelectedOrigin,
      selectedKind: lastSelectedKind,
      candidateCount: ordered.length,
      candidates: ordered.map((c) => ({
        origin: c.origin,
        kind: c.kind,
        isLocalOrLan: c.isLocalOrLan,
        circuitOpen: c.circuitOpen,
        score: c.score,
        ewmaRttMs: c.stat?.ewmaRttMs ?? null,
        lastOkAt: c.stat?.lastOkAt ?? 0,
        lastFailAt: c.stat?.lastFailAt ?? 0,
        consecutiveFails: c.stat?.consecutiveFails ?? 0,
        circuitOpenUntil: c.stat?.circuitOpenUntil ?? 0,
      })),
    };
  }

  hydrate();

  return {
    hydrate,
    persist,
    race,
    recordSuccess,
    recordFailure,
    recordWsFailure,
    recordWsSuccess,
    handleNetworkChange,
    resetCircuits,
    getOrderedCandidates,
    pickPreferredOrigin,
    getSnapshot,
    getProfileKey: () => profileKey,
    getWsFailStreak: () => wsFailStreak,
    exportStatsJson: () => JSON.stringify({ v: 1, profileKey, statsByProfile }),
  };
}
