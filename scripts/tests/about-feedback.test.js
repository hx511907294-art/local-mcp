import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  DEFAULT_ISSUE_BASE_URL,
  buildComprehensiveDiagnostics,
  buildReportIssueUrl,
  buildSanitizedDiagnostics,
  resolveCommunityLink,
  sanitizeDiagnosticText,
  scrubSecretsFromText,
} from "../../src/ui/public/about-feedback.js";
import { createAgentHub } from "../../src/agents/hub.js";
import { createAuditLogger } from "../../src/core/audit.js";
import { createAuthService } from "../../src/core/auth.js";
import { createRuntimeConfig } from "../../src/core/config.js";
import { createPeerStore } from "../../src/peers/store.js";
import { createUiRouter } from "../../src/ui/api.js";
import { SUPPORTED_UI_LOCALES, UI_LOCALES } from "../../src/ui/copy.js";

const FEEDBACK_KEYS = [
  "meAboutFeedbackTitle",
  "meCopyDiagnosticsTitle",
  "meCopyDiagnosticsSub",
  "meCopiedDiagnosticsToast",
  "meCopyDiagnosticsFailedToast",
  "meReportIssueTitle",
  "meCommunityTitle",
];

test("sanitizeDiagnosticText strips secrets, tokens, cookies, full domains, emails, and user paths", () => {
  const fakeApiKey = ["sk", "1234567890abcdef"].join("-");
  const fakeGhpPrefix = ["ghp", "1234567890abcdef"].join("_");
  const fakeGhp = `${fakeGhpPrefix}1234567890abcdef`;
  const raw = [
    "ERR Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload.sig",
    "secret=my-super-secret-value token: abcdef1234567890",
    `cookie=lmcp_sid=99887766554433221100; api_key=${fakeApiKey}`,
    fakeGhp,
    "https://mcp-4060-29bh.localmcp.net/mcp?token=topsecret",
    "host mcp-4060-stable.localmcp.net user@example.com 192.168.1.42:8080",
    "C:\\Users\\quietphoenix\\Documents\\secret.txt /Users/alice/app.log /home/bob/config",
  ].join(" ");

  const clean = sanitizeDiagnosticText(raw, { maxLength: 500 });
  assert.doesNotMatch(clean, /eyJhbGciOi/);
  assert.doesNotMatch(clean, /my-super-secret-value/);
  assert.doesNotMatch(clean, /abcdef1234567890/);
  assert.doesNotMatch(clean, new RegExp(fakeApiKey));
  assert.doesNotMatch(clean, new RegExp(fakeGhpPrefix));
  assert.doesNotMatch(clean, /topsecret/);
  assert.doesNotMatch(clean, /mcp-4060-29bh\.localmcp\.net/i);
  assert.doesNotMatch(clean, /mcp-4060-stable\.localmcp\.net/i);
  assert.doesNotMatch(clean, /user@example\.com/i);
  assert.doesNotMatch(clean, /192\.168\.1\.42/);
  assert.doesNotMatch(clean, /quietphoenix/i);
  assert.doesNotMatch(clean, /\/Users\/alice/);
  assert.doesNotMatch(clean, /\/home\/bob/);
});

test("diagnostics never expose arbitrary error text, PIN, internal hosts, IPv6 or disguised metadata", () => {
  const out = buildSanitizedDiagnostics({
    version: "v1.2.3-secret-pin-123456",
    lang: "secret123456",
    errors: ["PIN: 123456 host intranet.corp IPv6 2001:db8::1234", "timeout password='hidden value'"],
  });
  for (const secret of ["123456", "intranet.corp", "2001:db8::1234", "hidden value", "secret"]) {
    assert.ok(!out.includes(secret));
  }
  assert.match(out, /- Errors: error \| timeout/);
  assert.match(out, /- Version: unknown/);
  assert.match(out, /- Lang: en/);
});

test("buildSanitizedDiagnostics formats compact metadata with at most 2 sanitized errors", () => {
  const out = buildSanitizedDiagnostics({
    version: "v0.3.1-beta.5",
    platform: "android",
    channel: "preview",
    transport: "p2p_udp",
    latencyMs: "42 ms",
    lang: "zh",
    errors: [
      "Failed calling https://mcp-4060-29bh.localmcp.net with token=lmcp_secret123456",
      "Timeout reading C:\\Users\\alice\\config.json",
      "Third error should be truncated out",
    ],
  });

  assert.match(out, /- Version: v0\.3\.1-beta\.5/);
  assert.match(out, /- Platform: android/);
  assert.match(out, /- Channel: preview/);
  assert.match(out, /- Transport: p2p/);
  assert.match(out, /- Latency: 42ms/);
  assert.match(out, /- Lang: zh/);
  assert.doesNotMatch(out, /mcp-4060-29bh\.localmcp\.net/);
  assert.doesNotMatch(out, /lmcp_secret123456/);
  assert.doesNotMatch(out, /alice/);
  assert.doesNotMatch(out, /Third error/);
});

test("buildReportIssueUrl pre-fills GitHub issue body safely", () => {
  const diag = buildSanitizedDiagnostics({ version: "0.3.0", platform: "desktop", lang: "en" });
  const url = buildReportIssueUrl(diag);
  assert.ok(url.startsWith(`${DEFAULT_ISSUE_BASE_URL}?body=`));
  const parsed = new URL(url);
  assert.equal(parsed.searchParams.get("body"), diag);
});

test("issue body and copied diagnostics share only sanitized fields", () => {
  const secret = "token=private-value@example.invalid";
  const diagnostics = buildSanitizedDiagnostics({
    platform: "android",
    channel: "preview",
    version: "0.3.1-beta.5",
    errors: [secret],
  });
  const issueBody = new URL(buildReportIssueUrl(diagnostics)).searchParams.get("body");
  assert.equal(issueBody, diagnostics);
  assert.doesNotMatch(diagnostics, /private-value|example\.invalid/);
  assert.match(diagnostics, /- Errors: error/);
});

test("diagnostics do not infer an update channel from version or unknown values", () => {
  for (const version of ["", "0.3.1", "0.3.1-beta.5"]) {
    for (const channel of ["", "unrecognized"]) {
      assert.match(buildSanitizedDiagnostics({ version, channel }), /- Channel: unknown/);
    }
  }
  assert.match(buildSanitizedDiagnostics({ channel: "stable" }), /- Channel: stable/);
  assert.match(buildSanitizedDiagnostics({ channel: "preview" }), /- Channel: preview/);
});

test("latency rejects arbitrary text containing a numeric suffix", () => {
  const diagnostics = buildSanitizedDiagnostics({ latencyMs: "token=12345ms" });
  assert.match(diagnostics, /- Latency: --/);
  assert.doesNotMatch(diagnostics, /12345/);
  assert.match(buildSanitizedDiagnostics({ latencyMs: "42 ms" }), /- Latency: 42ms/);
});

test("diagnostics use route identifiers instead of translated display labels", () => {
  for (const route of ["local", "lan", "p2p", "relay"]) {
    assert.match(buildSanitizedDiagnostics({ transport: route }), new RegExp(`- Transport: ${route}`));
  }
  for (const label of ["Local Direct", "云端中转", "LAN Direct"]) {
    assert.match(buildSanitizedDiagnostics({ transport: label }), /- Transport: unknown/);
  }
});

test("resolveCommunityLink hides empty, hash, javascript, and placeholder links", () => {
  assert.equal(resolveCommunityLink(""), "");
  assert.equal(resolveCommunityLink("   "), "");
  assert.equal(resolveCommunityLink("#"), "");
  assert.equal(resolveCommunityLink("javascript:alert(1)"), "");
  assert.equal(resolveCommunityLink("http://example.com/group"), "");
  assert.equal(resolveCommunityLink("https://example.com/group"), "");
  assert.equal(resolveCommunityLink("https://placeholder.local/chat"), "");
  assert.equal(resolveCommunityLink("https://discord.gg/localmcp"), "https://discord.gg/localmcp");
});

test("copy.js exposes about-feedback keys across all 9 locales", () => {
  for (const loc of SUPPORTED_UI_LOCALES) {
    const rooms = UI_LOCALES[loc]?.workbench?.rooms;
    assert.ok(rooms, `Missing workbench.rooms copy for locale ${loc}`);
    for (const key of FEEDBACK_KEYS) {
      assert.equal(typeof rooms[key], "string", `Missing workbench.rooms.${key} for locale ${loc}`);
      assert.ok(rooms[key].trim().length > 0, `Empty workbench.rooms.${key} for locale ${loc}`);
    }
    const about = UI_LOCALES[loc]?.desktop?.about;
    assert.ok(about, `Missing desktop.about copy for locale ${loc}`);
    for (const key of ["copyDiagnosticsBtn", "copiedDiagnosticsToast"]) {
      assert.equal(typeof about[key], "string", `Missing desktop.about.${key} for locale ${loc}`);
      assert.ok(about[key].trim().length > 0, `Empty desktop.about.${key} for locale ${loc}`);
    }
  }
});

test("scrubSecretsFromText preserves technical details while scrubbing all auth secrets", () => {
  const fakeGhpPrefix = ["ghp", "1234567890abcdef"].join("_");
  const fakeGhp = `${fakeGhpPrefix}1234567890abcdef`;
  const fakeGhoPrefix = ["gho", "abcdef1234567890"].join("_");
  const fakeGho = `${fakeGhoPrefix}abcdef1234567890`;
  const fakeGithubPatPrefix = ["github", "pat", "11ABCDEFG"].join("_");
  const fakeGithubPat = `${fakeGithubPatPrefix}_1234567890abcdefghijklmnop`;
  const fakeSkProjPrefix = ["sk", "proj", "1234567890"].join("-");
  const fakeSkProj = `${fakeSkProjPrefix}abcdef1234567890`;
  const fakeTskeyPrefix = ["tskey", "auth", "k1234567890"].join("-");
  const fakeTskey = `${fakeTskeyPrefix}-abcdef`;
  const raw = [
    "ERR connect ECONNREFUSED 192.168.18.4:20549 on host pc.localmcp.net kernel 6.1.0-android14-11",
    "path=/data/user/0/net.localmcp.mobile/files/node.log errno=-111 SSL_ERROR_SYSCALL",
    "Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl",
    "Basic dXNlcjpzdXBlcnNlY3JldHBhc3N3b3Jk",
    "https://node.localmcp.net/mcp?secret-key=sec_alpha&k=shortk&token=tok_beta&access_token=acc_gamma&key=key_delta&code=code_eps",
    "secret=s1 secretKey=s2 token=t1 peerToken=pt1 outboundToken=ot1 bridgeToken=bt1 cfToken=cft1",
    '{"api_key":"ak1","apiKey":"ak2","password":"pw1","passwd":"pw2","pin":"123456"}',
    "Cookie: lmcp_sid=sid_99887766; other=val",
    "Set-Cookie: lmcp_sid=sid_11223344; Path=/; HttpOnly",
    `${fakeGhp} ${fakeGho}`,
    fakeGithubPat,
    `${fakeSkProj} ${fakeTskey}`,
    "auth header raw blob ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789+/==",
    "proxy=http://alice:hunter2@127.0.0.1:7890",
  ].join("\n");

  const scrubbed = scrubSecretsFromText(raw, { maxLength: 4000 });

  // Preserved technical details
  assert.match(scrubbed, /ECONNREFUSED/);
  assert.match(scrubbed, /192\.168\.18\.4:20549/);
  assert.match(scrubbed, /pc\.localmcp\.net/);
  assert.match(scrubbed, /6\.1\.0-android14-11/);
  assert.match(scrubbed, /\/data\/user\/0\/net\.localmcp\.mobile\/files\/node\.log/);
  assert.match(scrubbed, /errno=-111/);
  assert.match(scrubbed, /SSL_ERROR_SYSCALL/);
  assert.match(scrubbed, /127\.0\.0\.1:7890/);

  // Scrubbed secrets
  for (const leaked of [
    "eyJhbGciOi",
    "c2lnbmF0dXJl",
    "dXNlcjpzdXBlcnNlY3JldHBhc3N3b3Jk",
    "sec_alpha",
    "shortk",
    "tok_beta",
    "acc_gamma",
    "key_delta",
    "code_eps",
    "s1",
    "s2",
    "pt1",
    "ot1",
    "bt1",
    "cft1",
    "ak1",
    "ak2",
    "pw1",
    "pw2",
    "123456",
    "sid_99887766",
    "sid_11223344",
    fakeGhpPrefix,
    fakeGhoPrefix,
    fakeGithubPatPrefix,
    fakeSkProjPrefix,
    fakeTskeyPrefix,
    "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789",
    "hunter2",
  ]) {
    assert.equal(scrubbed.includes(leaked), false, `Expected secret to be scrubbed: ${leaked}`);
  }
  assert.match(scrubbed, /\[REDACTED\]/);
});

test("buildComprehensiveDiagnostics emits structured AI-ready Markdown without leaking secrets", () => {
  const md = buildComprehensiveDiagnostics({
    generatedAt: "2026-12-24T10:00:00.000Z",
    app: {
      version: "0.3.0",
      rootVersion: "0.3.0",
      channel: "preview",
      platform: "android",
      role: "mobile-client",
      deviceId: "and_test_01",
      locale: "zh",
    },
    runtime: {
      node: "24.0.0",
      electron: "45.5.0",
      chrome: "136.0.0",
      v8: "13.6",
      webview: "136.0.7103.60",
      uptimeSec: 120,
      memory: { rssBytes: 100 * 1024 * 1024, heapUsedBytes: 30 * 1024 * 1024 },
    },
    system: {
      osType: "Linux",
      osPlatform: "android",
      osRelease: "15",
      kernelVersion: "6.1.75-android14-11",
      arch: "arm64",
      supportedAbis: ["arm64-v8a"],
      manufacturer: "Google",
      model: "Pixel 9",
      sdkInt: 35,
      securityPatch: "2026-12-01",
      hostname: "pixel-9",
    },
    network: {
      transport: "p2p",
      latencyMs: 38,
      tunDetected: true,
      tunAdapter: "tun0",
      tunFakeIp: true,
      lanAddresses: ["192.168.18.4"],
      publicOrigin: "https://my-box.localmcp.net/mcp?secret-key=ULTRA_SECRET_URL_KEY",
      systemProxy: "http://bob:proxy_pass_99@127.0.0.1:7890",
      interfaces: [
        { name: "wlan0", isUp: true, isLoopback: false, addresses: [{ family: "IPv4", address: "192.168.18.4" }] },
        { name: "tun0", isUp: true, isLoopback: false, addresses: [{ family: "IPv4", address: "198.18.0.1" }] },
      ],
      activeNetwork: {
        transports: ["wifi", "vpn"],
        hasVpn: true,
        validated: true,
        dnsServers: ["198.18.0.2"],
      },
    },
    tunnels: {
      mode: "cloudflare_auth",
      provider: "cloudflare_auth",
      state: "online",
      certReady: true,
      cfAuthorized: true,
      cfHostname: "my-box.localmcp.net",
      cfTokenSet: true,
      publicUrl: "https://my-box.localmcp.net/mcp?token=SHOULD_STRIP",
      lanUrl: "http://192.168.18.4:20549?k=SHOULD_STRIP_2",
    },
    permissions: { FS_READ: true, ALLOW_WRITES: true, ALLOW_SHELL: false },
    androidPermissions: { accessibility: true, storageGranted: true, batteryExempt: true, notifications: true },
    peers: [
      {
        deviceId: "win_host_01",
        alias: "Desk-PC",
        role: "host",
        platform: "win32",
        online: true,
        rttMs: 18,
        transportMode: "p2p",
        permission: "full",
        endpointCounts: { lan: 2, ipv6: 1 },
        outboundToken: "LEAK_OUTBOUND_TOKEN",
        peerToken: "LEAK_PEER_TOKEN",
      },
    ],
    engines: [
      { engine: "codex", installed: true, available: true, transport: "cli", version: "0.40.0", modelCount: 4 },
    ],
    logs: {
      lastError: "dial tcp 192.168.18.4:20549 failed with Authorization: Bearer BEARER_SECRET_XYZ",
      stderrTail: [
        "line 1 ok",
        "line 2 cfToken=CF_SECRET_TOKEN_123456 timeout",
      ],
      androidEvents: [{ ts: 1735034400000, event: "ACCESS_CONNECTED" }],
    },
  });

  assert.match(md, /# LocalMCP Diagnostics \(AI Troubleshooting Bundle\)/);
  assert.match(md, /## App & Runtime/);
  assert.match(md, /v0\.3\.0/);
  assert.match(md, /## System & Kernel/);
  assert.match(md, /6\.1\.75-android14-11/);
  assert.match(md, /arm64-v8a/);
  assert.match(md, /## Network & IPs/);
  assert.match(md, /tun0/);
  assert.match(md, /198\.18\.0\.1/);
  assert.match(md, /192\.168\.18\.4/);
  assert.match(md, /http:\/\/127\.0\.0\.1:7890/);
  assert.match(md, /## Tunnels & Remote Access/);
  assert.match(md, /cfAuthorized: true/);
  assert.match(md, /cfTokenSet: true/);
  assert.match(md, /## Permissions & Capabilities/);
  assert.match(md, /ALLOW_WRITES=true/);
  assert.match(md, /accessibility=true/);
  assert.match(md, /## Connected Devices \/ Peers/);
  assert.match(md, /win_host_01/);
  assert.match(md, /## Engines \/ Providers/);
  assert.match(md, /codex/);
  assert.match(md, /## Recent Errors & Logs/);
  assert.match(md, /ACCESS_CONNECTED/);
  assert.match(md, /```text/);

  for (const secret of [
    "ULTRA_SECRET_URL_KEY",
    "proxy_pass_99",
    "SHOULD_STRIP",
    "SHOULD_STRIP_2",
    "LEAK_OUTBOUND_TOKEN",
    "LEAK_PEER_TOKEN",
    "BEARER_SECRET_XYZ",
    "CF_SECRET_TOKEN_123456",
  ]) {
    assert.equal(md.includes(secret), false, `Diagnostics leaked secret: ${secret}`);
  }
});

test("GET /api/ui/diagnostics is strictly owner-only and scrubs all secrets and tokens", async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "lmcp-diag-api-"));
  const home = path.join(dir, "home");
  const workspace = path.join(dir, "workspace");
  mkdirSync(home, { recursive: true });
  mkdirSync(workspace, { recursive: true });
  const ownerSecret = "owner-diag-secret-2026-xyz";
  const peerToken = "lmcp_pt_peer-diag-token-2026-abc";
  const prevProxy = process.env.HTTPS_PROXY;
  process.env.HTTPS_PROXY = "http://user1:proxy_secret_pw@127.0.0.1:7897";

  const config = createRuntimeConfig({
    cwd: workspace,
    env: {
      SECRET_KEY: ownerSecret,
      CONNECTION_MODE: "tunnel",
      PUBLIC_MCP_URL: "https://diag-test.localmcp.net/mcp?secret-key=should-not-appear",
      MCP_SERVER_NAME: "Diag-Host",
      LOCAL_CONTROL_ROOTS: workspace,
    },
  });
  config.state.deviceId = "dev-diag-host-1";
  config.state.publicMcpUrl = "https://diag-test.localmcp.net/mcp?secret-key=should-not-appear";
  const peerStore = createPeerStore({
    stateDir: path.join(dir, "peers"),
    config,
  });
  const auth = createAuthService({ config, peerStore });
  const audit = createAuditLogger({ auditDir: config.state.auditDir });
  peerStore.upsertPeer({
    deviceId: "peer-diag-2",
    alias: "Laptop-Peer",
    platform: "darwin",
    role: "peer",
    permission: "readonly",
    outboundToken: "TOP_SECRET_OUTBOUND_TOKEN",
    peerToken,
    endpoints: {
      lanAddresses: ["192.168.1.99"],
      publicHttpUrl: "https://peer.localmcp.net",
    },
  });
  const hub = createAgentHub({
    baseDir: config.state.artifactDir,
    homeDir: home,
    defaultCwd: workspace,
    getAllowedRoots: () => config.state.allowedRoots,
    resolveAllowedCwd: async (c, opts = {}) =>
      config.resolveAllowedPath(c || workspace, { mustExist: opts.mustExist !== false }),
    audit: (entry) => audit.record(entry),
    providers: new Map(),
  });
  const uiRouter = createUiRouter({
    config,
    auth,
    audit,
    agentHub: hub,
    peerStore,
    homeDir: home,
    dbPath: path.join(dir, "ui.db"),
    imgCacheDir: path.join(dir, "img-cache"),
    attachmentsDir: path.join(dir, "attachments"),
  });

  const srv = http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    const peerContext = req.headers["x-test-peer-context"] ? { deviceId: "peer-diag-2", permission: "full" } : null;
    const handled = await uiRouter.handle(req, res, url, { peerContext });
    if (!handled) res.writeHead(404).end("Not Found");
  });
  await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    if (prevProxy === undefined) delete process.env.HTTPS_PROXY;
    else process.env.HTTPS_PROXY = prevProxy;
    try { uiRouter.close(); } catch {}
    srv.closeAllConnections?.();
    await new Promise((resolve) => srv.close(() => resolve()));
    try { rmSync(dir, { recursive: true, force: true }); } catch {}
  });
  const origin = `http://127.0.0.1:${srv.address().port}`;

  // 1. Unauthenticated -> 401
  const unauthRes = await fetch(`${origin}/api/ui/diagnostics`);
  assert.equal(unauthRes.status, 401);

  // 2. Peer token via x-peer-token -> 403
  const peerRes = await fetch(`${origin}/api/ui/diagnostics`, {
    headers: { "x-peer-token": peerToken },
  });
  assert.equal(peerRes.status, 403);

  // 2b. Peer context (even with full permission) -> 403
  const peerCtxRes = await fetch(`${origin}/api/ui/diagnostics`, {
    headers: { "x-test-peer-context": "1" },
  });
  assert.equal(peerCtxRes.status, 403);

  // 3. Owner login -> 200 with Cache-Control: no-store
  const loginRes = await fetch(`${origin}/api/ui/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ key: ownerSecret }),
  });
  assert.equal(loginRes.status, 200);
  const { token: ownerToken } = await loginRes.json();

  const ownerRes = await fetch(`${origin}/api/ui/diagnostics`, {
    headers: { authorization: `Bearer ${ownerToken}` },
  });
  assert.equal(ownerRes.status, 200);
  assert.equal(ownerRes.headers.get("cache-control"), "no-store");
  const rawBody = await ownerRes.text();
  const data = JSON.parse(rawBody);
  assert.equal(data.ok, true);
  assert.ok(data.system?.kernelVersion !== undefined);
  assert.ok(Array.isArray(data.network?.interfaces));
  assert.equal(data.network?.systemProxy, "http://127.0.0.1:7897");
  assert.equal(data.app?.publicMcpUrl, "https://diag-test.localmcp.net/mcp");
  assert.equal(data.permissions?.FS_READ, true);
  assert.ok(Array.isArray(data.peers));
  assert.equal(data.peers.length, 1);
  assert.equal(data.peers[0].deviceId, "peer-diag-2");
  assert.equal(data.peers[0].endpointCounts.lan, 1);

  for (const secret of [
    ownerSecret,
    peerToken,
    "TOP_SECRET_OUTBOUND_TOKEN",
    "proxy_secret_pw",
    "should-not-appear",
    "peerTokenHash",
    "outboundToken",
  ]) {
    assert.equal(rawBody.includes(secret), false, `Diagnostics API leaked: ${secret}`);
  }
});
