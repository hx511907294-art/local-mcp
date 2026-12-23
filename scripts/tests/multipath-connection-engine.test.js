import assert from "node:assert/strict";
import test from "node:test";
import {
  buildBrowserIceServers,
  classifyNatMapping,
  inferEndpointKindFromUrl,
  isGlobalUnicastIpv6,
  isVirtualTunIpv4,
  mergePublicEndpoints,
  normalizePunchHints,
  normalizeTurnConfig,
  sanitizeTurnConfigForDisplay,
} from "../../src/core/endpoints.js";
import { normalizeEndpoints } from "../../src/peers/store.js";
import { buildSanitizedDiagnostics } from "../../src/ui/public/about-feedback.js";
import { renderMultipathPanelHtml } from "../../src/ui/public/multipath-panel.js";
import { buildNetworkProfileKey, createMultipathEngine } from "../../src/ui/public/path-engine.js";
import { createBrowserWebRtcP2pClient } from "../../src/ui/public/webrtc-p2p.js";
import { WebRtcPeerManager } from "../../src/ui/webrtc/peer-session.js";
import { isBenchmarkTunIp } from "../../src/ui/webrtc/stun-ice.js";

test("endpoints: virtual TUN filtering and global IPv6 detection", () => {
  assert.equal(isVirtualTunIpv4("198.18.0.1"), true);
  assert.equal(isVirtualTunIpv4("198.19.12.34"), true);
  assert.equal(isVirtualTunIpv4("172.19.0.1"), true);
  assert.equal(isVirtualTunIpv4("100.64.10.2"), true);
  assert.equal(isVirtualTunIpv4("192.168.18.7"), false);
  assert.equal(isVirtualTunIpv4("10.0.0.5"), false);
  assert.equal(isBenchmarkTunIp("172.19.0.1"), true);
  assert.equal(isBenchmarkTunIp("192.168.1.1"), false);

  assert.equal(isGlobalUnicastIpv6("2408:8456:3240:29e0:1:1:d78b:6a01"), true);
  assert.equal(isGlobalUnicastIpv6("fe80::1:1:d78b:6a01"), false);
  assert.equal(isGlobalUnicastIpv6("fd00::1"), false);
  assert.equal(isGlobalUnicastIpv6("::1"), false);
});

test("endpoints: mergePublicEndpoints deduplicates, preserves specific kind, and orders non-temporary first", () => {
  const merged = mergePublicEndpoints(
    [
      { url: "https://tmp.trycloudflare.com", kind: "cf_temp" },
      { url: "https://home.example.org", kind: "cf_fixed", priority: 60 },
    ],
    [
      { url: "https://home.example.org", kind: "custom", updatedAt: 100 },
      { url: "https://pc.tail123.ts.net", updatedAt: 200 },
      { url: "https://frp.example.org:8443", kind: "frp", priority: 70 },
    ]
  );
  assert.equal(merged.length, 4);
  assert.equal(merged[0].url, "https://frp.example.org:8443");
  assert.equal(merged[0].kind, "frp");
  assert.equal(merged[1].url, "https://pc.tail123.ts.net");
  assert.equal(merged[1].kind, "ts");
  const cf = merged.find((x) => x.url === "https://home.example.org");
  assert.equal(cf.kind, "cf_fixed");
  assert.equal(cf.temporary, false);
  assert.equal(merged[merged.length - 1].temporary, true);
  assert.equal(inferEndpointKindFromUrl("https://abc.trycloudflare.com"), "cf_temp");
});

test("endpoints: classifyNatMapping distinguishes cone, symmetric, multi_ip, and unknown", () => {
  assert.equal(classifyNatMapping([]), "unknown");
  assert.equal(classifyNatMapping([{ ip: "116.30.14.128", port: 61636 }]), "unknown");
  assert.equal(
    classifyNatMapping([
      { ip: "116.30.14.128", port: 61636 },
      { ip: "116.30.14.128", port: 61636 },
    ]),
    "cone"
  );
  assert.equal(
    classifyNatMapping([
      { ip: "112.97.50.167", port: 61925 },
      { ip: "112.97.50.167", port: 32440 },
    ]),
    "symmetric"
  );
  assert.equal(
    classifyNatMapping([
      { ip: "112.97.54.167", port: 27069 },
      { ip: "112.97.50.167", port: 61925 },
    ]),
    "multi_ip"
  );
  const hints = normalizePunchHints({
    directPort: 45123,
    srflx: [
      { ip: "112.97.54.167", port: 27069, server: "stun.l.google.com:19302" },
      { ip: "112.97.50.167", port: 61925, server: "stun.cloudflare.com:3478" },
    ],
  });
  assert.equal(hints.natHint, "multi_ip");
  assert.equal(hints.directPort, 45123);
  assert.equal(hints.srflx.length, 2);
});

test("endpoints: TURN config defaults empty, builds iceServers, and never leaks credentials in display", () => {
  assert.deepEqual(normalizeTurnConfig(null), { urls: [], username: "", credential: "" });
  assert.deepEqual(sanitizeTurnConfigForDisplay(null), {
    configured: false,
    urls: [],
    hasUsername: false,
    hasCredential: false,
  });

  const secretCred = "super-secret-turn-password-999";
  const mgr = new WebRtcPeerManager({
    turnConfig: {
      urls: "turn:turn.example.org:3478, turns:turn.example.org:5349, http://invalid.example.org",
      username: "lmcp-user",
      credential: secretCred,
    },
  });
  const ice = mgr.getBrowserIceServers();
  const turnEntry = ice.find((s) => Array.isArray(s.urls) && s.urls.some((u) => u.startsWith("turn")));
  assert.ok(turnEntry);
  assert.deepEqual(turnEntry.urls, ["turn:turn.example.org:3478", "turns:turn.example.org:5349"]);
  assert.equal(turnEntry.username, "lmcp-user");
  assert.equal(turnEntry.credential, secretCred);

  const diag = mgr.getDiagnostics();
  const diagJson = JSON.stringify(diag);
  assert.equal(diag.turn.configured, true);
  assert.equal(diag.turn.hasUsername, true);
  assert.equal(diag.turn.hasCredential, true);
  assert.equal(diagJson.includes(secretCred), false);
  assert.equal(diagJson.includes("lmcp-user"), false);

  // Hot-clear TURN config
  mgr.updateIceConfig({ turnConfig: { urls: "", username: "", credential: "" } });
  assert.equal(mgr.getDiagnostics().turn.configured, false);
  assert.equal(
    mgr.getBrowserIceServers().some((s) => Array.isArray(s.urls) && s.urls.some((u) => u.startsWith("turn"))),
    false
  );

  const built = buildBrowserIceServers({ enableStun: true, turnConfig: null });
  assert.equal(built.length, 1);
  assert.equal(built[0].urls.every((u) => u.startsWith("stun:")), true);
});

test("store normalizeEndpoints synthesizes publicEndpoints and preserves legacy backup urls", () => {
  const normalized = normalizeEndpoints({
    publicHttpUrl: "https://cf.example.org",
    backupHttpUrls: ["https://ts.tail123.ts.net", "https://frp.example.org:9443"],
    lanAddresses: ["192.168.18.7:8787"],
    directPort: 50123,
    punchHints: {
      srflx: [
        { ip: "116.30.14.128", port: 61636 },
        { ip: "116.30.14.128", port: 61636 },
      ],
    },
  });
  assert.equal(normalized.publicHttpUrl, "https://cf.example.org");
  assert.deepEqual(normalized.backupHttpUrls, ["https://ts.tail123.ts.net", "https://frp.example.org:9443"]);
  assert.equal(normalized.publicEndpoints.length, 3);
  assert.equal(normalized.publicEndpoints.some((e) => e.kind === "ts"), true);
  assert.equal(normalized.punchHints.directPort, 50123);
  assert.equal(normalized.punchHints.srflx.length, 1);
});

test("path-engine: profile keys, Happy Eyeballs failover, identity guard, circuit breaker, and VPN reset", async () => {
  assert.equal(buildNetworkProfileKey({ transport: "cellular", hasVpn: true, hasGlobalIpv6: true }), "cellular+vpn+v6");
  assert.equal(buildNetworkProfileKey({ transport: "wifi", hasVpn: false }), "wifi");

  let fakeNow = 1_000_000;
  const mem = new Map();
  const storage = {
    getItem: (k) => mem.get(k) || null,
    setItem: (k, v) => mem.set(k, v),
  };
  const candidates = [
    { origin: "https://cf.example.org", kind: "cf_fixed", priority: 60 },
    { origin: "https://spoof.example.org", kind: "custom", priority: 55 },
    { origin: "https://frp.example.org", kind: "frp", priority: 70 },
    { origin: "http://192.168.18.7:8787", kind: "lan", priority: 90 },
  ];
  const probeCalls = [];
  const switched = [];

  const engine = createMultipathEngine({
    getCandidates: () => candidates,
    nowFn: () => fakeNow,
    storage,
    staggerMs: 10,
    lanGraceMs: 25,
    onSwitch: (ev) => switched.push(ev),
    probeFn: async (origin) => {
      probeCalls.push(origin);
      if (origin === "https://cf.example.org") return { ok: false, rttMs: Infinity };
      if (origin === "https://spoof.example.org") return { ok: true, rttMs: 5, identityMismatch: true };
      if (origin === "https://frp.example.org") return { ok: true, rttMs: 42 };
      return { ok: false, rttMs: Infinity };
    },
  });

  engine.handleNetworkChange({ transport: "cellular", hasVpn: false, hasGlobalIpv6: true, online: true });
  const r1 = await engine.race({ reason: "cold_start", currentOrigin: "https://cf.example.org", force: true });
  assert.equal(r1.ok, true);
  assert.equal(r1.switched, true);
  assert.equal(r1.origin, "https://frp.example.org");
  assert.equal(switched.length, 1);

  // Trigger circuit breaker on cf.example.org after 2 consecutive failures
  engine.recordFailure("https://cf.example.org", { kind: "cf_fixed" });
  engine.recordFailure("https://cf.example.org", { kind: "cf_fixed" });
  const snapOpen = engine.getSnapshot();
  assert.equal(snapOpen.candidates.find((c) => c.origin === "https://cf.example.org").circuitOpen, true);

  // WS fail streak >= 2 triggers automatic race
  const p1 = engine.recordWsFailure({ currentOrigin: "https://cf.example.org", reason: "close" });
  assert.equal(p1, null);
  const p2 = engine.recordWsFailure({ currentOrigin: "https://cf.example.org", reason: "close" });
  assert.ok(p2);
  const r2 = await p2;
  assert.equal(r2.ok, true);
  assert.equal(r2.origin, "https://frp.example.org");

  // Switching VPN state resets circuits for the new profile
  engine.handleNetworkChange({ transport: "cellular", hasVpn: true, hasGlobalIpv6: true, online: true });
  assert.equal(engine.getProfileKey(), "cellular+vpn+v6");
  assert.equal(engine.getSnapshot().candidates.find((c) => c.origin === "https://cf.example.org").circuitOpen, false);

  // Hydration preserves stats across reloads
  const engine2 = createMultipathEngine({ getCandidates: () => candidates, storage, nowFn: () => fakeNow });
  engine2.handleNetworkChange({ transport: "cellular", hasVpn: false, hasGlobalIpv6: true, online: true });
  assert.equal(engine2.getSnapshot().candidates.find((c) => c.origin === "https://frp.example.org").ewmaRttMs, 42);
});

test("webrtc-p2p: initial handshake failure invokes onAttemptFailed and records lastFailReason", async () => {
  const prevRtc = globalThis.RTCPeerConnection;
  globalThis.RTCPeerConnection = class MockPc {
    createDataChannel() {
      return { readyState: "connecting", close() {}, send() {} };
    }
    async createOffer() {
      return { type: "offer", sdp: "v=0" };
    }
    async setLocalDescription() {}
    close() {}
  };
  try {
    const failedEvents = [];
    const downgradedEvents = [];
    const client = createBrowserWebRtcP2pClient({
      sendSignal: () => true,
      handshakeTimeoutMs: 40,
      onAttemptFailed: (ev) => failedEvents.push(ev),
      onDowngraded: (ev) => downgradedEvents.push(ev),
    });
    const started = await client.startUpgrade({ iceServers: [] });
    assert.equal(started, true);
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(downgradedEvents.length, 0);
    assert.equal(failedEvents.length, 1);
    assert.equal(failedEvents[0].reason, "handshake_timeout");
    assert.equal(client.getStatus().lastFailReason, "handshake_timeout");
    assert.equal(client.getStatus().state, "failed");
    client.destroy();
  } finally {
    globalThis.RTCPeerConnection = prevRtc;
  }
});

test("about-feedback: optional diagnostics fields are sanitized and omitted when absent", () => {
  const basic = buildSanitizedDiagnostics({
    version: "0.3.1-beta.15",
    platform: "android",
    channel: "preview",
    transport: "relay",
    latencyMs: 381,
    lang: "zh",
  });
  assert.equal(basic.includes("- Endpoint:"), false);
  assert.equal(basic.includes("- NAT:"), false);

  const extended = buildSanitizedDiagnostics({
    version: "0.3.1-beta.15",
    platform: "android",
    channel: "preview",
    transport: "relay",
    latencyMs: 381,
    lang: "zh",
    endpointKind: "cf_fixed",
    netProfile: "cellular+vpn+v6",
    natHint: "multi_ip",
    p2pState: "failed",
    lastFailReason: "handshake_timeout",
    candidateCount: 4,
  });
  assert.match(extended, /- Endpoint: cf_fixed/);
  assert.match(extended, /- NetProfile: cellular\+vpn\+v6/);
  assert.match(extended, /- NAT: multi_ip/);
  assert.match(extended, /- P2PState: failed/);
  assert.match(extended, /- LastFail: handshake_timeout/);
  assert.match(extended, /- Candidates: 4/);

  const leaked = buildSanitizedDiagnostics({
    version: "0.3.0",
    platform: "web",
    lastFailReason: "token=secret123&credential=xyz",
    netProfile: "evil+injection",
  });
  assert.match(leaked, /- LastFail: other/);
  assert.equal(leaked.includes("secret123"), false);
  assert.equal(leaked.includes("NetProfile:"), false);
});

test("multipath-panel escapes untrusted values and never renders TURN credentials", () => {
  const secretCred = "turn-cred-never-render-888";
  const html = renderMultipathPanelHtml({
    activeOrigin: "https://frp.example.org",
    natHint: "symmetric",
    turnStatus: { configured: true, hasCredential: true, credential: secretCred },
    snapshot: {
      profileKey: 'cellular+vpn<script>alert(1)</script>',
      candidates: [
        { origin: "https://frp.example.org", kind: "frp", ewmaRttMs: 42, circuitOpen: false },
        { origin: 'https://cf.example.org"><img src=x onerror=alert(1)>', kind: "cf_fixed", ewmaRttMs: null, circuitOpen: true },
      ],
    },
  });
  assert.equal(html.includes("<script>"), false);
  assert.equal(html.includes("<img"), false);
  assert.equal(html.includes("&lt;script&gt;"), true);
  assert.equal(html.includes(secretCred), false);
  assert.equal(html.includes("FRP"), true);
  assert.equal(html.includes("42ms"), true);
  assert.equal(html.includes("symmetric"), true);
});

