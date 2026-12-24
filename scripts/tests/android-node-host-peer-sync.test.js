import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { registerHooks } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { createAuditLogger } from "../../src/core/audit.js";
import { createAuthService } from "../../src/core/auth.js";
import { createRuntimeConfig } from "../../src/core/config.js";
import {
  createHttpPeerTransportAdapter,
  createPeerMcpGateway,
} from "../../src/peers/mcp-gateway.js";
import { createLanDiscovery } from "../../src/peers/lan-discovery.js";
import { createPeersRouter } from "../../src/peers/router.js";
import { createPeerStore } from "../../src/peers/store.js";
import { PeerTransportManager, isIdempotentPeerRpc } from "../../src/peers/transport.js";
import { createToolRegistry } from "../../src/tools/registry.js";
import { createUiRouter } from "../../src/ui/api.js";
import { getUiCopy } from "../../src/ui/copy.js";
import { resolveEffectiveDeviceLatency as resolveHelperLatency } from "../../src/ui/public/mobile-connect-helpers.js";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("/assets/")) {
      return {
        shortCircuit: true,
        url: new URL(`../../src/ui/public/${specifier.slice("/assets/".length)}`, import.meta.url).href,
      };
    }
    return nextResolve(specifier, context);
  },
});

const {
  renderMobileConnectTabMarkup,
  renderPairedDevicesSectionMarkup,
  resolveEffectiveDeviceLatency: resolveTabsLatency,
} = await import("../../src/ui/public/mobile-tabs-module.js");

const ANDROID_SHELL_ORIGIN = "https://appassets.androidplatform.net";

function createTestHubServer(tmpDir, { connectionMode = "tunnel" } = {}) {
  const secretKey = "hub_owner_secret_for_sync_test";
  const config = createRuntimeConfig({
    cwd: tmpDir,
    env: {
      SECRET_KEY: secretKey,
      CONNECTION_MODE: connectionMode,
      LOCAL_CONTROL_ROOTS: tmpDir,
      ALLOW_WRITES: "1",
      ALLOW_SHELL: "1",
      ALLOW_AGENTS: "1",
    },
  });
  config.state.secretKey = secretKey;
  config.state.connectionMode = connectionMode;
  const peerStore = createPeerStore({
    config,
    artifactDir: config.state.artifactDir,
    allowMemoryFallback: true,
  });
  const auth = createAuthService({ config, peerStore });
  const audit = createAuditLogger({ auditDir: config.state.auditDir });
  const lanDiscovery = createLanDiscovery({ config, peerStore });
  const pingedIds = [];
  const transportStub = {
    listPeerLinkStates: () => ({}),
    pingPeer: async (deviceId) => {
      pingedIds.push(deviceId);
      return { ok: false, connected: false, error: "stub" };
    },
  };
  const peerGateway = createPeerMcpGateway({
    config,
    auth,
    audit,
    peerStore,
    transportAdapter: transportStub,
  });
  const uiRouter = createUiRouter({
    config,
    auth,
    audit,
    agentHub: {
      listSessions: async () => [],
      listAgents: async () => [],
      getStatus: () => ({}),
      setRoomService: () => {},
    },
    peerStore,
    lanDiscovery,
    peerGateway,
    getPeerPresence: () => new Map(),
    pingPeer: transportStub.pingPeer,
  });
  const peersRouter = createPeersRouter({
    config,
    auth,
    audit,
    peerStore,
    lanDiscovery,
    isOwnerAuthenticated: (req, url) => uiRouter.isOwnerAuthenticated?.(req, url) ?? auth.hasValidSecretKey(req, url),
    pingPeer: transportStub.pingPeer,
  });
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);
    const handled = await uiRouter.handle(req, res, url);
    if (!handled) {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "Not found" }));
    }
  });
  return { server, config, auth, peerStore, lanDiscovery, uiRouter, peersRouter, secretKey, pingedIds };
}

async function listen(server) {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  return { port: addr.port, baseUrl: `http://127.0.0.1:${addr.port}` };
}

async function closeServer(server) {
  if (!server) return;
  await new Promise((resolve) => server.close(() => resolve()));
}

async function createMockMobileNodeServer({ deviceId = "and_loopback01", secret = "node_tok_abc123", deviceName = "Pixel Test" } = {}) {
  const calls = [];
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        ok: true,
        deviceId,
        deviceName,
        platform: "android",
        role: "mobile-node",
        version: "0.3.0",
      }));
      return;
    }
    if (req.method === "POST" && url.pathname === "/mcp") {
      const secretHeader = String(req.headers["x-secret-key"] || "");
      const authHeader = String(req.headers.authorization || "");
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
      calls.push({ path: url.pathname, secretHeader, authHeader, body });
      if (secretHeader !== secret || authHeader !== `Bearer ${secret}`) {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ jsonrpc: "2.0", id: body.id ?? null, error: { code: -32001, message: "Unauthorized" } }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        jsonrpc: "2.0",
        id: body.id ?? null,
        result: {
          content: [{ type: "text", text: JSON.stringify({ ok: true, tool: body?.params?.name, args: body?.params?.arguments }) }],
          structuredContent: { ok: true, tool: body?.params?.name, args: body?.params?.arguments },
        },
      }));
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: false, error: "Not found" }));
  });
  const addr = await listen(server);
  return { server, calls, ...addr };
}

test("POST /api/peers/register-node enforces owner auth, validates SSRF-safe fields, preserves token, and never leaks secrets", async () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "lmcp-node-reg-"));
  const hub = createTestHubServer(tmpDir, { connectionMode: "tunnel" });
  const { baseUrl } = await listen(hub.server);
  try {
    // Prepare a paired desktop peer token to verify peer auth is strictly rejected with 403
    const peerToken = "lmcp_pt_desktop_peer_token_123456";
    hub.peerStore.upsertPeer({
      deviceId: "peer_desktop_01",
      alias: "Desktop Peer",
      platform: "win32",
      role: "peer",
      permission: "full",
      peerToken,
      endpoints: { lanAddresses: ["192.168.18.10:35039"] },
    });

    // Also mint a valid owner UI session token via login
    const loginRes = await fetch(`${baseUrl}/api/ui/login`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: ANDROID_SHELL_ORIGIN,
        "x-localmcp-client": "mobile-app",
      },
      body: JSON.stringify({ key: hub.secretKey }),
    });
    assert.equal(loginRes.status, 200);
    const loginData = await loginRes.json();
    const ownerBearer = loginData.token;
    assert.ok(ownerBearer);

    // Mint a peer-scoped UI session token via login
    const peerLoginRes = await fetch(`${baseUrl}/api/ui/login`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: ANDROID_SHELL_ORIGIN,
        "x-localmcp-client": "mobile-app",
      },
      body: JSON.stringify({ key: peerToken }),
    });
    const peerLoginData = peerLoginRes.ok ? await peerLoginRes.json() : null;

    // 1. OPTIONS preflight succeeds for Android shell CORS
    const optRes = await fetch(`${baseUrl}/api/peers/register-node`, {
      method: "OPTIONS",
      headers: {
        origin: ANDROID_SHELL_ORIGIN,
        "access-control-request-method": "POST",
        "access-control-request-headers": "authorization, content-type",
      },
    });
    assert.equal(optRes.status, 204);

    const validPayload = {
      deviceId: "and_syncnode01",
      role: "mobile-node",
      platform: "android",
      alias: "Phone Sync Test",
      hostname: "pixel-9",
      permission: "readonly",
      enabled: true,
      outboundToken: "mobile_secret_xyz_987654",
      endpoints: {
        publicHttpUrl: "https://phone-sync.example.com/mcp",
        lanAddresses: ["192.168.18.42:8790"],
      },
    };

    // 2. Unauthenticated -> 403
    const unauthRes = await fetch(`${baseUrl}/api/peers/register-node`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(validPayload),
    });
    assert.equal(unauthRes.status, 403);

    // 3. Peer Bearer token -> 403
    const peerRes = await fetch(`${baseUrl}/api/peers/register-node`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${peerToken}`,
        origin: ANDROID_SHELL_ORIGIN,
      },
      body: JSON.stringify(validPayload),
    });
    assert.equal(peerRes.status, 403);

    // 4. Peer UI session cookie/token -> 403 (if peer login is supported)
    if (peerLoginData?.token) {
      const peerSessRes = await fetch(`${baseUrl}/api/peers/register-node`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${peerLoginData.token}`,
          origin: ANDROID_SHELL_ORIGIN,
        },
        body: JSON.stringify(validPayload),
      });
      assert.equal(peerSessRes.status, 403);
    }

    // 5. Peer proxy context directly into uiRouter.handle -> 403
    let proxyStatus = 0;
    const mockRes = {
      writeHead(code) { proxyStatus = code; },
      end() {},
    };
    await hub.uiRouter.handle(
      { method: "POST", headers: { host: "127.0.0.1", "content-type": "application/json" }, socket: { remoteAddress: "127.0.0.1" } },
      mockRes,
      new URL("http://127.0.0.1/api/peers/register-node"),
      { peerContext: { deviceId: "peer_desktop_01", permission: "full" } }
    );
    assert.equal(proxyStatus, 403);

    // 6. Direct peersRouter rejects peer-auth request with 403
    let routerStatus = 0;
    await hub.peersRouter.handle(
      {
        method: "POST",
        headers: { host: "127.0.0.1", authorization: `Bearer ${peerToken}`, "content-type": "application/json" },
        socket: { remoteAddress: "127.0.0.1" },
      },
      { writeHead(code) { routerStatus = code; }, end() {} },
      new URL("http://127.0.0.1/api/peers/register-node")
    );
    assert.equal(routerStatus, 403);

    // 7. Reject invalid payloads and SSRF endpoints with 400
    const badPayloads = [
      { ...validPayload, deviceId: "pc_notandroid" },
      { ...validPayload, deviceId: hub.peerStore.getSelfInfo().hubId },
      { ...validPayload, role: "peer" },
      { ...validPayload, platform: "ios" },
      { ...validPayload, permission: "admin" },
      { ...validPayload, outboundToken: "" },
      { ...validPayload, endpoints: { publicHttpUrl: "http://phone-sync.example.com" } },
      { ...validPayload, endpoints: { publicHttpUrl: "https://user:pass@phone-sync.example.com" } },
      { ...validPayload, endpoints: { publicHttpUrl: "https://127.0.0.1:8790" } },
      { ...validPayload, endpoints: { publicHttpUrl: "https://192.168.18.42:8790" } },
      { ...validPayload, endpoints: { publicHttpUrl: "https://[::ffff:127.0.0.1]:8790" } },
      { ...validPayload, endpoints: { lanAddresses: ["8.8.8.8:8790"] } },
      { ...validPayload, endpoints: { lanAddresses: ["169.254.169.254:80"] } },
      { ...validPayload, endpoints: { lanAddresses: ["evil.example.com:8790"] } },
      { ...validPayload, endpoints: {} },
    ];
    for (const bad of badPayloads) {
      const r = await fetch(`${baseUrl}/api/peers/register-node`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${ownerBearer}`,
          origin: ANDROID_SHELL_ORIGIN,
        },
        body: JSON.stringify(bad),
      });
      assert.equal(r.status, 400, `Expected 400 for payload ${JSON.stringify(bad)}`);
    }

    // 8. Valid first registration succeeds and does not leak outboundToken
    const okRes = await fetch(`${baseUrl}/api/peers/register-node`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${ownerBearer}`,
        origin: ANDROID_SHELL_ORIGIN,
      },
      body: JSON.stringify(validPayload),
    });
    assert.equal(okRes.status, 200);
    const okText = await okRes.text();
    assert.equal(okText.includes("mobile_secret_xyz_987654"), false);
    const okData = JSON.parse(okText);
    assert.equal(okData.ok, true);
    assert.equal(okData.updated, false);
    assert.equal(okData.peer.deviceId, "and_syncnode01");
    assert.equal(okData.peer.role, "mobile-node");
    assert.equal(okData.peer.platform, "android");
    assert.equal(okData.peer.permission, "readonly");
    assert.equal(okData.peer.hasOutboundToken, true);
    assert.equal(okData.peer.endpoints.publicHttpUrl, "https://phone-sync.example.com");
    assert.deepEqual(okData.peer.endpoints.lanAddresses, ["192.168.18.42:8790"]);
    assert.equal(hub.pingedIds.includes("and_syncnode01"), true);

    // 9. Update omitting outboundToken preserves stored secret
    const updRes = await fetch(`${baseUrl}/api/peers/register-node`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${ownerBearer}`,
        origin: ANDROID_SHELL_ORIGIN,
      },
      body: JSON.stringify({
        deviceId: "and_syncnode01",
        role: "mobile-node",
        platform: "android",
        alias: "Phone Updated",
        permission: "full",
        enabled: true,
        endpoints: {
          lanAddresses: ["192.168.18.99:8790"],
        },
      }),
    });
    assert.equal(updRes.status, 200);
    const updData = await updRes.json();
    assert.equal(updData.updated, true);
    assert.equal(updData.peer.alias, "Phone Updated");
    assert.equal(updData.peer.permission, "full");
    assert.equal(updData.peer.endpoints.publicHttpUrl, undefined);
    assert.deepEqual(updData.peer.endpoints.lanAddresses, ["192.168.18.99:8790"]);
    const storedCred = hub.peerStore.getPeerCredentials("and_syncnode01");
    assert.equal(storedCred.outboundToken, "mobile_secret_xyz_987654");
    assert.equal(storedCred.role, "mobile-node");

    // 10. Disabling keeps record intact
    const disRes = await fetch(`${baseUrl}/api/peers/register-node`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${ownerBearer}`,
        origin: ANDROID_SHELL_ORIGIN,
      },
      body: JSON.stringify({
        deviceId: "and_syncnode01",
        role: "mobile-node",
        platform: "android",
        enabled: false,
      }),
    });
    assert.equal(disRes.status, 200);
    assert.ok(hub.peerStore.getPeer("and_syncnode01"));

    // 11. GET /api/peers and GET /api/ui/peers never leak outboundToken
    for (const ep of ["/api/peers", "/api/ui/peers"]) {
      const listRes = await fetch(`${baseUrl}${ep}`, {
        headers: { authorization: `Bearer ${ownerBearer}` },
      });
      assert.equal(listRes.status, 200);
      const listText = await listRes.text();
      assert.equal(listText.includes("mobile_secret_xyz_987654"), false, `${ep} leaked outboundToken`);
      assert.equal(listText.includes("and_syncnode01"), true);
    }

    // 12. Existing peer with different role returns 409
    hub.peerStore.upsertPeer({
      deviceId: "and_conflict01",
      alias: "Conflict",
      platform: "linux",
      role: "peer",
      permission: "full",
      peerToken: "lmcp_pt_conflict_token",
    });
    const conflictRes = await fetch(`${baseUrl}/api/peers/register-node`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${ownerBearer}`,
        origin: ANDROID_SHELL_ORIGIN,
      },
      body: JSON.stringify({
        deviceId: "and_conflict01",
        role: "mobile-node",
        platform: "android",
        outboundToken: "tok_new_conflict",
        endpoints: { lanAddresses: ["192.168.18.42:8790"] },
      }),
    });
    assert.equal(conflictRes.status, 409);
  } finally {
    hub.lanDiscovery.close?.();
    await closeServer(hub.server);
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("PeerTransportManager and mcp-gateway support role mobile-node /health and /mcp with readonly enforcement", async () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "lmcp-node-gw-"));
  const nodeSecret = "mobile_mock_secret_777";
  const mockNode = await createMockMobileNodeServer({ deviceId: "and_loopback01", secret: nodeSecret });
  const mismatchNode = await createMockMobileNodeServer({ deviceId: "and_other_device", secret: nodeSecret });
  const transport = new PeerTransportManager({
    localDeviceId: "hub_desktop_01",
    enableDirectListener: false,
    enableLanDiscovery: false,
    enableIpv6: false,
    enableUdpPunch: false,
    lanProbeTimeoutMs: 600,
  });

  try {
    // Explicit role mobile-node probes /health and reports direct online + rttMs
    transport.upsertPeer(
      {
        deviceId: "and_loopback01",
        role: "mobile-node",
        outboundToken: nodeSecret,
        lanCandidates: [`127.0.0.1:${mockNode.port}`],
      },
      { autoConnect: false }
    );
    const probeOk = await transport.pingPeer("and_loopback01", { timeoutMs: 1500 });
    assert.equal(probeOk.ok, true);
    assert.equal(probeOk.connected, true);
    assert.equal(typeof probeOk.rttMs, "number");
    assert.ok(probeOk.rttMs >= 1);
    const liveState = transport.getPeerLinkState("and_loopback01");
    assert.equal(liveState.connected, true);
    assert.equal(liveState.status, "online");
    assert.equal(liveState.routeMode, "direct");
    assert.equal(liveState.tier, "lan");
    assert.equal(liveState.hostname, "Pixel Test");

    // Fallback when role is omitted (matching src/server.js buildTransportPeerConfig)
    transport.upsertPeer(
      {
        deviceId: "and_omitted01",
        outboundToken: nodeSecret,
        lanCandidates: [`127.0.0.1:${mismatchNode.port}`],
      },
      { autoConnect: false }
    );
    const probeMismatch = await transport.pingPeer("and_omitted01", { timeoutMs: 1000 });
    assert.equal(probeMismatch.ok, false);
    assert.equal(probeMismatch.connected, false);
    assert.equal(transport.getPeerLinkState("and_omitted01").status, "offline");

    // Gateway forwards to /mcp with x-secret-key and Bearer, skips sendRpc, enforces readonly allowlist
    const config = createRuntimeConfig({
      cwd: tmpDir,
      env: {
        SECRET_KEY: "gw_owner_secret",
        CONNECTION_MODE: "tunnel",
        LOCAL_CONTROL_ROOTS: tmpDir,
      },
    });
    const peerStore = createPeerStore({
      config,
      artifactDir: config.state.artifactDir,
      allowMemoryFallback: true,
    });
    peerStore.upsertPeer({
      deviceId: "and_loopback01",
      alias: "Pixel Test",
      platform: "android",
      role: "mobile-node",
      permission: "readonly",
      outboundToken: nodeSecret,
      endpoints: { lanAddresses: [`127.0.0.1:${mockNode.port}`] },
    });

    let sendRpcCalled = false;
    const hybridTransport = {
      listPeerLinkStates: () => transport.listPeerLinkStates(),
      sendRpc: async () => {
        sendRpcCalled = true;
        throw new Error("sendRpc must not be called for mobile-node");
      },
    };
    const gateway = createPeerMcpGateway({
      config,
      auth: createAuthService({ config, peerStore }),
      audit: createAuditLogger({ auditDir: config.state.auditDir }),
      peerStore,
      transportAdapter: hybridTransport,
    });

    // Readonly allows phone_files action=list
    const listRes = await gateway.callTool(
      "phone_files",
      { device: "and_loopback01", action: "list", location: "storage" },
      { kind: "owner" },
      async () => {
        throw new Error("should not call local");
      }
    );
    assert.equal(listRes.isError, undefined);
    assert.equal(sendRpcCalled, false);
    assert.equal(mockNode.calls.length, 1);
    assert.equal(mockNode.calls[0].path, "/mcp");
    assert.equal(mockNode.calls[0].secretHeader, nodeSecret);
    assert.equal(mockNode.calls[0].authHeader, `Bearer ${nodeSecret}`);

    // Readonly blocks mutating phone_files action=write and phone_click without hitting /mcp
    const writeDenied = await gateway.callTool(
      "phone_files",
      { device: "and_loopback01", action: "write", path: "x.txt", content: "hi" },
      { kind: "owner" },
      async () => {
        throw new Error("should not call local");
      }
    );
    assert.equal(writeDenied.isError, true);
    assert.equal(writeDenied.structuredContent?.code, "PEER_PERMISSION_DENIED");
    const clickDenied = await gateway.callTool(
      "phone_click",
      { device: "and_loopback01", x: 10, y: 20 },
      { kind: "owner" },
      async () => {
        throw new Error("should not call local");
      }
    );
    assert.equal(clickDenied.isError, true);
    assert.equal(clickDenied.structuredContent?.code, "PEER_PERMISSION_DENIED");
    assert.equal(mockNode.calls.length, 1);

    // Direct adapter also enforces readonly for mobile-node
    const adapter = createHttpPeerTransportAdapter({ selfDeviceId: "hub_desktop_01" });
    await assert.rejects(
      () =>
        adapter.callTool(
          {
            deviceId: "and_loopback01",
            role: "mobile-node",
            permission: "readonly",
            outboundToken: nodeSecret,
            endpoints: { lanAddresses: [`127.0.0.1:${mockNode.port}`] },
          },
          { name: "phone_click", arguments: { x: 1, y: 2 } }
        ),
      (err) => err?.code === "PEER_PERMISSION_DENIED"
    );

    // Full permission allows phone_click and phone_files write
    peerStore.updatePeer("and_loopback01", { permission: "full" });
    const clickOk = await gateway.callTool(
      "phone_click",
      { device: "and_loopback01", x: 10, y: 20 },
      { kind: "owner" },
      async () => {
        throw new Error("should not call local");
      }
    );
    assert.equal(clickOk.isError, undefined);
    assert.equal(mockNode.calls.length, 2);
    assert.equal(mockNode.calls[1].body?.params?.name, "phone_click");

    // Closing mock server transitions health probe cleanly to offline
    await closeServer(mockNode.server);
    mockNode.server = null;
    const probeDown = await transport.pingPeer("and_loopback01", { timeoutMs: 800 });
    assert.equal(probeDown.ok, false);
    assert.equal(probeDown.connected, false);
    const offlineState = transport.getPeerLinkState("and_loopback01");
    assert.equal(offlineState.connected, false);
    assert.equal(offlineState.status, "offline");
    assert.equal(offlineState.routeMode, "offline");
  } finally {
    await transport.close();
    await closeServer(mockNode.server);
    await closeServer(mismatchNode.server);
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("resolveEffectiveDeviceLatency and connect-device-list never show Via host for unmerged local Android node", () => {
  const enRoom = getUiCopy("en").workbench.rooms;
  const zhRoom = getUiCopy("zh").workbench.rooms;

  for (const [label, fn] of [
    ["mobile-connect-helpers", resolveHelperLatency],
    ["mobile-tabs-module", resolveTabsLatency],
  ]) {
    const onlineUnmerged = fn(
      { deviceId: "and_local01", platform: "android", savedMobile: true, peerMerged: false, online: true },
      { activeHostRttMs: 22, copy: enRoom }
    );
    assert.equal(onlineUnmerged.mode, "local_lan", `${label} mode`);
    assert.equal(onlineUnmerged.label, enRoom.latencyLocalLan, `${label} en label`);
    assert.equal(onlineUnmerged.label.includes("Via host"), false, `${label} must not say Via host`);

    const onlineUnmergedZh = fn(
      { deviceId: "and_local01", platform: "android", savedMobile: true, peerMerged: false, online: true },
      { activeHostRttMs: 22, copy: zhRoom }
    );
    assert.equal(onlineUnmergedZh.label, zhRoom.latencyLocalLan);
    assert.equal(onlineUnmergedZh.label.includes("经主控"), false);

    const offlineUnmerged = fn(
      { deviceId: "and_local01", platform: "android", savedMobile: true, peerMerged: false, online: false },
      { activeHostRttMs: 22, copy: enRoom }
    );
    assert.equal(offlineUnmerged.mode, "offline");
    assert.equal(offlineUnmerged.label, "");

    const mergedPeer = fn(
      { deviceId: "and_merged01", platform: "android", role: "mobile-node", savedMobile: true, peerMerged: true, online: true, rttMs: 15 },
      { activeHostRttMs: 20, copy: zhRoom }
    );
    assert.equal(mergedPeer.mode, "via_master");
    assert.equal(mergedPeer.rttMs, 35);
    assert.equal(mergedPeer.label, `~35 ms · ${zhRoom.latencyViaMaster}`);
  }

  for (const [locale, copy] of [["en", enRoom], ["zh", zhRoom]]) {
    const htmlOnline = renderMobileConnectTabMarkup({
      isAndroid: true,
      serverName: "Host PC",
      deviceId: "host_pc_01",
      activeDeviceId: "host_pc_01",
      activeOrigin: "https://host.example.com",
      activeHostRttMs: 18,
      savedDevices: [
        { deviceId: "and_local01", alias: "My Phone", origin: "http://192.168.18.42:8790", platform: "android", online: true },
      ],
      peerDevices: [
        { deviceId: "host_pc_01", alias: "Host PC", platform: "win32", isSelf: true, online: true },
      ],
      standaloneNode: {
        deviceId: "and_local01",
        deviceName: "My Phone",
        enabled: true,
        running: true,
        tunnelMode: "none",
        lanUrl: "http://192.168.18.42:8790",
      },
      copy,
      icons: {},
    });
    const listMatch = htmlOnline.match(/class="tg-settings-list connect-device-list">([\s\S]*?)<\/div>\s*<\/section>/);
    assert.ok(listMatch, `${locale} connect-device-list missing`);
    const listHtml = listMatch[1];
    assert.equal(listHtml.includes("Via host"), false, `${locale} online unmerged list must not contain Via host`);
    assert.equal(listHtml.includes("经主控"), false, `${locale} online unmerged list must not contain 经主控`);
    assert.equal(listHtml.includes(copy.latencyLocalLan), true, `${locale} online unmerged list should show ${copy.latencyLocalLan}`);

    const htmlOffline = renderMobileConnectTabMarkup({
      isAndroid: true,
      serverName: "Host PC",
      deviceId: "host_pc_01",
      activeDeviceId: "host_pc_01",
      activeOrigin: "https://host.example.com",
      activeHostRttMs: 18,
      savedDevices: [
        { deviceId: "and_local01", alias: "My Phone", origin: "http://192.168.18.42:8790", platform: "android", online: false },
      ],
      peerDevices: [
        { deviceId: "host_pc_01", alias: "Host PC", platform: "win32", isSelf: true, online: true },
      ],
      standaloneNode: {
        deviceId: "and_local01",
        deviceName: "My Phone",
        enabled: false,
        running: false,
        tunnelMode: "none",
        lanUrl: "",
      },
      copy,
      icons: {},
    });
    const offListMatch = htmlOffline.match(/class="tg-settings-list connect-device-list">([\s\S]*?)<\/div>\s*<\/section>/);
    assert.ok(offListMatch, `${locale} offline connect-device-list missing`);
    assert.equal(offListMatch[1].includes("Via host"), false, `${locale} offline unmerged list must not contain Via host`);
    assert.equal(offListMatch[1].includes("经主控"), false, `${locale} offline unmerged list must not contain 经主控`);
    assert.equal(offListMatch[1].includes(copy.contactsOfflineTag), true, `${locale} offline unmerged list should show offline label`);
  }
});

test("Issue #115: offline LAN-only mobile-node never reports relay across transport, router/store, gateway, and UI helpers", async () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "localmcp-issue-115-"));
  const transport = new PeerTransportManager({
    localDeviceId: "hub_desktop_01",
    enableDirectListener: false,
    enableLanDiscovery: false,
    enableIpv6: false,
    enableUdpPunch: false,
  });

  try {
    // Unknown peer returns offline routeMode and empty tier
    const unknownState = transport.getPeerLinkState("does_not_exist");
    assert.equal(unknownState.connected, false);
    assert.equal(unknownState.routeMode, "offline");
    assert.equal(unknownState.tier, "");

    // Offline LAN-only mobile-node
    transport.upsertPeer(
      {
        deviceId: "and_lan_only01",
        role: "mobile-node",
        outboundToken: "tok_test_115",
        publicUrl: "",
        relayUrl: "",
        lanCandidates: ["10.0.0.2:8790"],
      },
      { autoConnect: false }
    );
    const lanOnlyState = transport.getPeerLinkState("and_lan_only01");
    assert.equal(lanOnlyState.connected, false);
    assert.equal(lanOnlyState.status, "offline");
    assert.equal(lanOnlyState.routeMode, "offline");
    assert.equal(lanOnlyState.tier, "lan");

    // Offline IPv6-only mobile-node
    transport.upsertPeer(
      {
        deviceId: "and_v6_only01",
        role: "mobile-node",
        outboundToken: "tok_test_115",
        publicUrl: "",
        relayUrl: "",
        lanCandidates: [],
        ipv6Candidates: ["[fd00::2]:8790"],
      },
      { autoConnect: false }
    );
    const v6OnlyState = transport.getPeerLinkState("and_v6_only01");
    assert.equal(v6OnlyState.connected, false);
    assert.equal(v6OnlyState.status, "offline");
    assert.equal(v6OnlyState.routeMode, "offline");
    assert.equal(v6OnlyState.tier, "ipv6");

    // Offline mobile-node WITH publicUrl gets tier "relay" while routeMode stays "offline"
    transport.upsertPeer(
      {
        deviceId: "and_public01",
        role: "mobile-node",
        outboundToken: "tok_test_115",
        publicUrl: "https://phone.example.com",
        lanCandidates: ["10.0.0.3:8790"],
      },
      { autoConnect: false }
    );
    const pubState = transport.getPeerLinkState("and_public01");
    assert.equal(pubState.connected, false);
    assert.equal(pubState.status, "offline");
    assert.equal(pubState.routeMode, "offline");
    assert.equal(pubState.tier, "relay");

    // Clearing publicUrl on mobile-node must not stay stuck at tier "relay"
    transport.peers.get("and_public01").lastTier = "relay";
    transport.upsertPeer(
      {
        deviceId: "and_public01",
        role: "mobile-node",
        outboundToken: "tok_test_115",
        publicUrl: "",
        relayUrl: "",
        lanCandidates: ["10.0.0.3:8790"],
      },
      { autoConnect: false }
    );
    const clearedState = transport.getPeerLinkState("and_public01");
    assert.equal(clearedState.connected, false);
    assert.equal(clearedState.status, "offline");
    assert.equal(clearedState.routeMode, "offline");
    assert.equal(clearedState.tier, "lan");

    // Offline normal peer with LAN-only candidates never defaults to relay
    transport.upsertPeer(
      {
        deviceId: "win_lan_only01",
        peerToken: "tok_test_115",
        publicUrl: "",
        relayUrl: "",
        lanCandidates: ["10.0.0.4:8790"],
      },
      { autoConnect: false }
    );
    const winOfflineState = transport.getPeerLinkState("win_lan_only01");
    assert.equal(winOfflineState.connected, false);
    assert.equal(winOfflineState.routeMode, "offline");
    assert.equal(winOfflineState.tier, "lan");

    // router.js + store.js preserve offline metadata AND do not clobber mDNS online: true
    const config = createRuntimeConfig({
      cwd: tmpDir,
      env: {
        SECRET_KEY: "gw_owner_secret_115",
        CONNECTION_MODE: "tunnel",
        LOCAL_CONTROL_ROOTS: tmpDir,
      },
    });
    const peerStore = createPeerStore({
      config,
      artifactDir: config.state.artifactDir,
      allowMemoryFallback: true,
    });
    peerStore.upsertPeer({
      deviceId: "and_lan_only01",
      alias: "LAN Phone",
      platform: "android",
      role: "mobile-node",
      permission: "full",
      endpoints: { publicWsUrl: "", lanAddresses: ["10.0.0.2:8790"] },
    });
    peerStore.upsertPeer({
      deviceId: "and_mdns_live01",
      alias: "mDNS Phone",
      platform: "android",
      role: "mobile-node",
      permission: "full",
      endpoints: { publicWsUrl: "", lanAddresses: ["10.0.0.5:8790"] },
    });

    const auth = createAuthService({ config, peerStore });
    const audit = createAuditLogger({ auditDir: config.state.auditDir });
    const fakeLanDiscovery = {
      getNearbyPeers: () => [{ deviceId: "and_mdns_live01", online: true, directLan: true }],
      getPendingRequests: () => [],
      getStatus: () => ({ active: false }),
      setOnChange: () => {},
    };
    const router = createPeersRouter({
      config,
      auth,
      audit,
      peerStore,
      lanDiscovery: fakeLanDiscovery,
      getPeerPresence: () =>
        new Map([
          [
            "and_lan_only01",
            { online: false, status: "offline", directLan: false, transportMode: "offline", tier: "lan" },
          ],
          [
            "and_mdns_live01",
            { online: false, status: "offline", directLan: false, transportMode: "offline", tier: "relay" },
          ],
        ]),
    });

    let statusCode = 0;
    let bodyText = "";
    const mockReq = {
      method: "GET",
      headers: { host: "127.0.0.1:8790", "x-secret-key": "gw_owner_secret_115" },
      socket: { remoteAddress: "127.0.0.1" },
    };
    const mockRes = {
      writeHead(code) {
        statusCode = code;
      },
      end(chunk) {
        bodyText = String(chunk || "");
      },
    };
    const handled = await router.handle(mockReq, mockRes, new URL("http://127.0.0.1:8790/api/peers"));
    assert.equal(handled, true);
    assert.equal(statusCode, 200);
    const payload = JSON.parse(bodyText);
    const lanPeer = payload.peers.find((p) => p.deviceId === "and_lan_only01");
    assert.equal(lanPeer.online, false);
    assert.equal(lanPeer.status, "offline");
    assert.equal(lanPeer.transportMode, "offline");
    assert.equal(lanPeer.tier, "lan");
    const mdnsPeer = payload.peers.find((p) => p.deviceId === "and_mdns_live01");
    assert.equal(mdnsPeer.online, true);
    assert.equal(mdnsPeer.status, "online");
    assert.equal(mdnsPeer.directLan, true);
    assert.notEqual(mdnsPeer.transportMode, "offline");
    assert.notEqual(mdnsPeer.tier, "relay");

    // mcp-gateway.normalizePeerRecord preserves offline + tier and never coerces to relay
    const gw = createPeerMcpGateway({
      config,
      auth,
      audit,
      peerStore,
      transportAdapter: transport,
      getPeerPresence: () =>
        new Map([
          [
            "and_lan_only01",
            { online: false, status: "offline", directLan: false, transportMode: "offline", tier: "lan" },
          ],
        ]),
    });
    const gwPeer = gw.listPeers().find((p) => p.deviceId === "and_lan_only01");
    assert.equal(gwPeer.online, false);
    assert.equal(gwPeer.status, "offline");
    assert.equal(gwPeer.transportMode, "offline");
    assert.equal(gwPeer.tier, "lan");
    assert.notEqual(gwPeer.transportMode, "relay");
  } finally {
    await transport.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Issue #115: PeerTelemetryPopover, web app.js, mobile-tabs, and 9-locale copy handle offline LAN-only peers", () => {
  // All 9 locales have the new offline telemetry channel keys
  for (const locale of ["zh", "zh-TW", "en", "ja", "es", "ko", "fr", "de", "pt"]) {
    const pCopy = getUiCopy(locale).desktop.peers;
    assert.ok(String(pCopy.telemetryChannelOffline || "").trim(), `${locale} missing telemetryChannelOffline`);
    assert.ok(String(pCopy.telemetryChannelLanUnreachable || "").trim(), `${locale} missing telemetryChannelLanUnreachable`);
  }

  // Test real exported helper functions from PeerTelemetryPopover.jsx
  const popoverSrc = readFileSync(path.resolve("desktop/renderer-src/PeerTelemetryPopover.jsx"), "utf8");
  const startIdx = popoverSrc.indexOf("export function hasPeerPublicEndpoint(");
  const endIdx = popoverSrc.indexOf("export function formatPeerBandwidth(");
  assert.ok(startIdx >= 0 && endIdx > startIdx, "Missing channel helpers in PeerTelemetryPopover.jsx");
  const helperCode = popoverSrc.slice(startIdx, endIdx).replaceAll("export function ", "function ");
  const popoverBox = {};
  runInNewContext(`${helperCode}\nthis.formatPeerChannel = formatPeerChannel;\nthis.hasPeerPublicEndpoint = hasPeerPublicEndpoint;\nthis.hasPeerLanEndpoint = hasPeerLanEndpoint;`, popoverBox);

  const zhCopy = getUiCopy("zh").desktop.peers;
  const enCopy = getUiCopy("en").desktop.peers;

  const offlineLanMobile = {
    deviceId: "and_lan_only01",
    role: "mobile-node",
    online: false,
    status: "offline",
    transportMode: "offline",
    tier: "lan",
    endpoints: { publicWsUrl: "", lanAddresses: ["10.0.0.2:8790"] },
  };
  assert.equal(popoverBox.hasPeerPublicEndpoint(offlineLanMobile), false);
  assert.equal(popoverBox.hasPeerLanEndpoint(offlineLanMobile), true);
  assert.equal(popoverBox.formatPeerChannel(offlineLanMobile, zhCopy), zhCopy.telemetryChannelLanUnreachable);
  assert.equal(popoverBox.formatPeerChannel(offlineLanMobile, enCopy), enCopy.telemetryChannelLanUnreachable);
  assert.notEqual(popoverBox.formatPeerChannel(offlineLanMobile, zhCopy), zhCopy.telemetryChannelRelay);

  const offlineWithPublic = {
    deviceId: "win_pub01",
    online: false,
    status: "offline",
    transportMode: "offline",
    tier: "relay",
    endpoints: { publicWsUrl: "wss://hub.example.com/ws", lanAddresses: ["10.0.0.4:8790"] },
  };
  assert.equal(popoverBox.hasPeerPublicEndpoint(offlineWithPublic), true);
  assert.equal(popoverBox.formatPeerChannel(offlineWithPublic, zhCopy), zhCopy.telemetryChannelOffline);
  assert.equal(popoverBox.formatPeerChannel(offlineWithPublic, enCopy), enCopy.telemetryChannelOffline);
  assert.notEqual(popoverBox.formatPeerChannel(offlineWithPublic, zhCopy), zhCopy.telemetryChannelRelay);

  // Online channels remain unchanged
  assert.equal(popoverBox.formatPeerChannel({ online: true, tier: "lan" }, zhCopy), zhCopy.telemetryChannelLan);
  assert.equal(popoverBox.formatPeerChannel({ online: true, tier: "ipv6" }, zhCopy), zhCopy.telemetryChannelIpv6);
  assert.equal(popoverBox.formatPeerChannel({ online: true, tier: "p2p_udp" }, zhCopy), zhCopy.telemetryChannelP2p);
  assert.equal(popoverBox.formatPeerChannel({ online: true, tier: "relay" }, zhCopy), zhCopy.telemetryChannelRelay);
  assert.equal(
    popoverBox.formatPeerChannel({ online: true, endpoints: { publicWsUrl: "", lanAddresses: ["10.0.0.2:8790"] } }, zhCopy),
    zhCopy.telemetryChannelLan
  );
  assert.equal(
    popoverBox.formatPeerChannel({ online: true, endpoints: { publicWsUrl: "wss://hub.example.com/ws" } }, zhCopy),
    zhCopy.telemetryChannelRelay
  );

  // Test real normalizePeerDevicesPayload and getPeerLinkLabel from src/ui/public/app.js
  const appSrc = readFileSync(path.resolve("src/ui/public/app.js"), "utf8");
  const normStart = appSrc.indexOf("function normalizePeerDevicesPayload(data) {");
  const normEnd = appSrc.indexOf("async function refreshWebPeers(", normStart);
  const lblStart = appSrc.indexOf("function getPeerLinkLabel(dev, pCopy) {");
  const lblEnd = appSrc.indexOf("function renderFilterDevicesSectionMarkup()", lblStart);
  assert.ok(normStart >= 0 && normEnd > normStart && lblStart >= 0 && lblEnd > lblStart);
  const webBox = {
    state: { hostDeviceId: "host_01", deviceId: "host_01", serverName: "Host" },
    isEmbeddedAndroidShell: () => false,
  };
  runInNewContext(
    `${appSrc.slice(normStart, normEnd)}\n${appSrc.slice(lblStart, lblEnd)}\nthis.normalize = normalizePeerDevicesPayload;\nthis.linkLabel = getPeerLinkLabel;`,
    webBox
  );

  const normalized = webBox.normalize({
    ok: true,
    self: { deviceId: "host_01", name: "Host" },
    devices: [
      {
        deviceId: "and_lan_only01",
        alias: "LAN Phone",
        online: false,
        status: "offline",
        transportMode: "relay",
        tier: "lan",
        endpoints: { publicWsUrl: "", lanAddresses: ["10.0.0.2:8790"] },
      },
      {
        deviceId: "mac_direct01",
        alias: "Mac Direct",
        online: true,
        status: "online",
        directLan: true,
        transportMode: "direct",
        tier: "lan",
      },
      {
        deviceId: "lnx_relay01",
        alias: "Linux Relay",
        online: true,
        status: "online",
        transportMode: "relay",
        tier: "relay",
      },
    ],
  });
  const normOffline = normalized.devices.find((d) => d.deviceId === "and_lan_only01");
  assert.equal(normOffline.online, false);
  assert.equal(normOffline.transportMode, "offline");
  assert.equal(normOffline.tier, "lan");
  assert.equal(webBox.linkLabel(normOffline, zhCopy), "");
  assert.equal(webBox.linkLabel(normalized.devices.find((d) => d.deviceId === "mac_direct01"), zhCopy), zhCopy.linkDirect);
  assert.equal(webBox.linkLabel(normalized.devices.find((d) => d.deviceId === "lnx_relay01"), zhCopy), zhCopy.linkRelay);

  // Mobile paired devices section hides Relay and empty device-link-tag when offline
  const pairedHtml = renderPairedDevicesSectionMarkup({
    isAndroid: true,
    activeDeviceId: "host_01",
    devices: [normOffline],
    peersCopy: zhCopy,
  });
  assert.equal(pairedHtml.includes(zhCopy.linkRelay), false);
  assert.equal(pairedHtml.includes('<span class="device-link-tag"></span>'), false);
  assert.equal(pairedHtml.includes(zhCopy.statusReconnecting), true);
});

test("gateway aggregates 6 phone_* descriptors only when mobile-node paired, routes safely, and keeps external-bot fail-closed", async () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "lmcp-gw-phone-"));
  const serverCalls = [];
  const phoneServer = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    serverCalls.push(body);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { content: [{ type: "text", text: '{"ok":true}' }], structuredContent: { ok: true } } }));
  });
  await new Promise((resolve) => phoneServer.listen(0, "127.0.0.1", resolve));
  const phonePort = phoneServer.address().port;

  try {
    const config = createRuntimeConfig({
      cwd: tmpDir,
      env: {
        LOCALMCP_RUNTIME_DIR: tmpDir,
        LOCALMCP_SECRET_KEY: "desktop-secret",
        SECRET_KEY: "desktop-secret",
        CONNECTION_MODE: "tunnel",
        LOCAL_CONTROL_ROOTS: tmpDir,
      },
    });
    config.state.platform = "win32";
    const peerStore = createPeerStore({ config, artifactDir: config.state.artifactDir, allowMemoryFallback: true });
    const auth = createAuthService({ config, peerStore });
    const audit = createAuditLogger({ auditDir: config.state.auditDir });
    const gateway = createPeerMcpGateway({ config, auth, audit, peerStore });
    const registry = createToolRegistry({ config, auth, audit, agentHub: {}, peerGateway: gateway });

    // No peers -> zero bytes added to tools/list
    const baseList = registry.descriptorsFor({ kind: "secret-key" });
    const injectedEmpty = gateway.getInjectedDescriptors(baseList);
    assert.equal(Buffer.byteLength(JSON.stringify(injectedEmpty), "utf8"), Buffer.byteLength(JSON.stringify(baseList), "utf8"));
    assert.equal(baseList.some((d) => d.name.startsWith("phone_")), false);

    // Non-mobile peer only -> no phone_* tools injected; NO_MOBILE_PEER error on direct call
    peerStore.upsertPeer({
      deviceId: "mac_peer01",
      alias: "Mac Peer",
      platform: "darwin",
      role: "peer",
      permission: "full",
      outboundToken: "mac-tok",
      endpoints: { lanAddresses: ["127.0.0.1:65530"] },
    });
    const listWithMac = registry.descriptorsFor({ kind: "secret-key" });
    assert.equal(listWithMac.some((d) => d.name.startsWith("phone_")), false);
    const noMobile = await registry.callTool({ params: { name: "phone_status", arguments: {} } }, { kind: "secret-key" });
    assert.equal(noMobile.isError, true);
    assert.equal(noMobile.structuredContent?.code, "NO_MOBILE_PEER");
    const macSchemaVer = gateway.getSchemaVersion();

    // Adding 1 mobile-node changes schemaVersion and appends exactly the 6 converged phone_* tools
    peerStore.upsertPeer({
      deviceId: "and_phone01",
      alias: "Phone One",
      platform: "android",
      role: "mobile-node",
      permission: "full",
      outboundToken: "phone-tok",
      endpoints: { lanAddresses: [`127.0.0.1:${phonePort}`] },
    });
    assert.notEqual(gateway.getSchemaVersion(), macSchemaVer);
    const listWithPhone = registry.descriptorsFor({ kind: "secret-key" });
    const phoneNames = listWithPhone.filter((d) => d.name.startsWith("phone_")).map((d) => d.name).sort();
    assert.deepEqual(phoneNames, [
      "phone_act",
      "phone_files",
      "phone_inspect",
      "phone_notifications",
      "phone_screenshot",
      "phone_status",
    ]);

    // Single mobile-node auto-routes phone_act and legacy phone_click without explicit device
    const actRes = await registry.callTool(
      { params: { name: "phone_act", arguments: { steps: [{ action: "status" }, { action: "find", text: "OK" }] } } },
      { kind: "secret-key" }
    );
    assert.equal(actRes.isError, undefined);
    assert.equal(serverCalls.length, 1);
    assert.equal(serverCalls[0].params.name, "phone_act");

    const legacyRes = await registry.callTool(
      { params: { name: "phone_click", arguments: { x: 1, y: 2 } } },
      { kind: "secret-key" }
    );
    assert.equal(legacyRes.isError, undefined);
    assert.equal(serverCalls.length, 2);

    // Targeting a desktop peer with phone_* fails with UNSUPPORTED_ON_TARGET_DEVICE
    const wrongTarget = await registry.callTool(
      { params: { name: "phone_status", arguments: { device: "mac_peer01" } } },
      { kind: "secret-key" }
    );
    assert.equal(wrongTarget.isError, true);
    assert.equal(wrongTarget.structuredContent?.code, "UNSUPPORTED_ON_TARGET_DEVICE");

    // external-bot remains strictly fail-closed (no descriptors, call denied)
    const botList = registry.descriptorsFor({ kind: "external-bot", botId: "b1", scopes: ["full_access"] });
    assert.equal(botList.some((d) => d.name.startsWith("phone_")), false);
    const botCall = await registry.callTool(
      { params: { name: "phone_status", arguments: {} } },
      { kind: "external-bot", botId: "b1", credentialHash: "h1", scopes: ["full_access"] }
    );
    assert.equal(botCall.isError, true);

    // Adding a 2nd mobile-node requires explicit device (AMBIGUOUS_DEVICE)
    peerStore.upsertPeer({
      deviceId: "and_phone02",
      alias: "Phone Two",
      platform: "android",
      role: "mobile-node",
      permission: "full",
      outboundToken: "phone-tok-2",
      endpoints: { lanAddresses: [`127.0.0.1:${phonePort}`] },
    });
    const ambiguous = await registry.callTool({ params: { name: "phone_status", arguments: {} } }, { kind: "secret-key" });
    assert.equal(ambiguous.isError, true);
    assert.equal(ambiguous.structuredContent?.code, "AMBIGUOUS_DEVICE");

    // Idempotency agrees with readonly gating for phone_act and phone_clipboard
    assert.equal(isIdempotentPeerRpc({ method: "tools/call", params: { name: "phone_clipboard", arguments: { action: "read" } } }), true);
    assert.equal(isIdempotentPeerRpc({ method: "tools/call", params: { name: "phone_clipboard", arguments: { action: "write", text: "x" } } }), false);
    assert.equal(isIdempotentPeerRpc({ method: "tools/call", params: { name: "phone_act", arguments: { steps: [{ action: "status" }] } } }), true);
    assert.equal(isIdempotentPeerRpc({ method: "tools/call", params: { name: "phone_act", arguments: { steps: [{ action: "click", x: 1, y: 2 }] } } }), false);
  } finally {
    await new Promise((resolve) => phoneServer.close(resolve));
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Stage 2: transfer_file <-> phone_files 512KB chunked bridge covers all topologies, sha256 verification, cleanup, and guards", async () => {
  const sha = (buf) => createHash("sha256").update(buf).digest("hex");
  const createMockPhoneFilesServer = async (label) => {
    const store = new Map();
    const calls = [];
    const faults = { corruptChunkOnWrite: -1, corruptReadSha: false, stallReadOnOffset: -1 };
    const server = http.createServer(async (req, res) => {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
      const name = body?.params?.name;
      const a = body?.params?.arguments || {};
      calls.push({ label, name, action: a.action, path: a.path, location: a.location, offset: a.offset, max_bytes: a.max_bytes, append: a.append, overwrite: a.overwrite });
      const sendResult = (payload, isError = false) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: {
              content: [{ type: "text", text: JSON.stringify(payload) }],
              structuredContent: payload,
              ...(isError ? { isError: true } : {}),
            },
          })
        );
      };
      if (name !== "phone_files") {
        sendResult({ ok: false, error_code: "unknown_tool", error: `unexpected tool ${name}` }, true);
        return;
      }
      const loc = a.location || "inbox";
      const key = `${loc}:${a.path}`;
      if (a.action === "stat") {
        const buf = store.get(key);
        if (!buf) {
          sendResult({ ok: true, location: loc, path: a.path, exists: false, is_dir: false, is_file: false, size: 0 });
          return;
        }
        sendResult({
          ok: true,
          location: loc,
          path: a.path,
          exists: true,
          is_dir: false,
          is_file: true,
          size: buf.length,
          ...(buf.length <= 4 * 1024 * 1024 ? { sha256: faults.corruptReadSha ? "0".repeat(64) : sha(buf) } : {}),
        });
        return;
      }
      if (a.action === "read") {
        const buf = store.get(key);
        if (!buf) {
          sendResult({ ok: false, error_code: "not_found", error: "not found" }, true);
          return;
        }
        const offset = Math.max(0, Number(a.offset || 0));
        if (faults.stallReadOnOffset === offset) {
          sendResult({ ok: true, location: loc, path: a.path, size: buf.length, offset, bytes_read: 0, truncated: true, next_offset: offset, encoding: "base64", content: "" });
          return;
        }
        const maxBytes = Math.max(1, Number(a.max_bytes || 524288));
        const slice = buf.subarray(offset, Math.min(buf.length, offset + maxBytes));
        const nextOffset = offset + slice.length;
        sendResult({
          ok: true,
          location: loc,
          path: a.path,
          size: buf.length,
          offset,
          bytes_read: slice.length,
          truncated: nextOffset < buf.length,
          ...(nextOffset < buf.length ? { next_offset: nextOffset } : {}),
          encoding: "base64",
          content: slice.toString("base64"),
        });
        return;
      }
      if (a.action === "write") {
        const append = Boolean(a.append);
        const overwrite = a.overwrite !== false;
        if (!append && !overwrite && store.has(key)) {
          sendResult({ ok: false, error_code: "already_exists", error: "Target already exists." }, true);
          return;
        }
        const chunk = Buffer.from(String(a.content || ""), "base64");
        const prev = append ? store.get(key) || Buffer.alloc(0) : Buffer.alloc(0);
        const next = Buffer.concat([prev, chunk]);
        store.set(key, next);
        const writeCount = calls.filter((c) => c.action === "write" && c.path === a.path).length - 1;
        const reportedChunkSha = faults.corruptChunkOnWrite === writeCount ? "f".repeat(64) : sha(chunk);
        sendResult({
          ok: true,
          outcome: "sent",
          location: loc,
          path: a.path,
          bytes_written: chunk.length,
          size: next.length,
          chunk_sha256: reportedChunkSha,
          ...(next.length <= 4 * 1024 * 1024 ? { sha256: sha(next) } : {}),
        });
        return;
      }
      if (a.action === "copy") {
        const buf = store.get(key);
        if (!buf) {
          sendResult({ ok: false, error_code: "not_found", error: "source not found" }, true);
          return;
        }
        const dstKey = `${loc}:${a.destination}`;
        if (!a.overwrite && store.has(dstKey)) {
          sendResult({ ok: false, error_code: "already_exists", error: "dest exists" }, true);
          return;
        }
        store.set(dstKey, Buffer.from(buf));
        sendResult({ ok: true, outcome: "sent", location: loc, path: a.destination, bytes_copied: buf.length, size: buf.length });
        return;
      }
      sendResult({ ok: false, error_code: "invalid_args", error: `unsupported ${a.action}` }, true);
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    return { server, port: server.address().port, store, calls, faults };
  };

  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "lmcp-stage2-bridge-"));
  const phoneA = await createMockPhoneFilesServer("A");
  const phoneB = await createMockPhoneFilesServer("B");

  try {
    const config = createRuntimeConfig({
      cwd: tmpDir,
      env: {
        LOCALMCP_RUNTIME_DIR: tmpDir,
        LOCALMCP_SECRET_KEY: "bridge-secret",
        SECRET_KEY: "bridge-secret",
        CONNECTION_MODE: "tunnel",
        ALLOW_WRITES: "1",
        LOCAL_CONTROL_ROOTS: tmpDir,
      },
    });
    config.state.platform = "win32";
    const peerStore = createPeerStore({ config, artifactDir: config.state.artifactDir, allowMemoryFallback: true });
    const auth = createAuthService({ config, peerStore });
    const audit = createAuditLogger({ auditDir: config.state.auditDir });
    const gateway = createPeerMcpGateway({ config, auth, audit, peerStore });
    const registry = createToolRegistry({ config, auth, audit, agentHub: {}, peerGateway: gateway });

    // 1. No mobile-node -> transfer_file has zero extra cross-device props (0-byte overhead)
    const tfBase = registry.descriptorsFor({ kind: "secret-key" }).find((d) => d.name === "transfer_file");
    assert.equal(tfBase.inputSchema.properties.source_device, undefined);
    assert.equal(tfBase.inputSchema.properties.target_device, undefined);
    assert.equal(tfBase.inputSchema.properties.phone_location, undefined);

    peerStore.upsertPeer({
      deviceId: "mac_desk01",
      alias: "MacDesk",
      platform: "darwin",
      role: "peer",
      permission: "full",
      outboundToken: "mac-tok",
      endpoints: { lanAddresses: ["127.0.0.1:65531"] },
    });
    const tfDeskOnly = registry.descriptorsFor({ kind: "secret-key" }).find((d) => d.name === "transfer_file");
    assert.equal(tfDeskOnly.inputSchema.properties.source_device, undefined);

    // Add Phone A (full) and Phone B (readonly initially)
    peerStore.upsertPeer({
      deviceId: "and_phonea1",
      alias: "PhoneA",
      platform: "android",
      role: "mobile-node",
      permission: "full",
      outboundToken: "tok-a",
      endpoints: { lanAddresses: [`127.0.0.1:${phoneA.port}`] },
    });
    peerStore.upsertPeer({
      deviceId: "and_phoneb1",
      alias: "PhoneB",
      platform: "android",
      role: "mobile-node",
      permission: "readonly",
      outboundToken: "tok-b",
      endpoints: { lanAddresses: [`127.0.0.1:${phoneB.port}`] },
    });

    const tfWithPhone = registry.descriptorsFor({ kind: "secret-key" }).find((d) => d.name === "transfer_file");
    for (const k of ["source_device", "target_device", "phone_location"]) {
      const prop = tfWithPhone.inputSchema.properties[k];
      assert.ok(prop, `expected injected prop ${k}`);
      assert.ok(prop.description.endsWith("."));
      assert.equal(prop.description.slice(0, -1).includes("."), false);
    }

    // external-bot cannot see or invoke cross-device transfer_file props
    const botList = registry.descriptorsFor({ kind: "external-bot", botId: "b1", scopes: ["full_access"] });
    const botTf = botList.find((d) => d.name === "transfer_file");
    if (botTf) {
      assert.equal(botTf.inputSchema.properties.source_device, undefined);
      assert.equal(botTf.inputSchema.properties.target_device, undefined);
    }
    const botDenied = await registry.callTool(
      {
        params: {
          name: "transfer_file",
          arguments: { action: "copy", path: "a.bin", destination: "b.bin", target_device: "and_phonea1" },
        },
      },
      { kind: "external-bot", botId: "b1", credentialHash: "h1", scopes: ["full_access"] }
    );
    assert.equal(botDenied.isError, true);

    // 2. Desktop -> Phone: 1.2 MB (3 chunks of 512KB), 0-byte file, overwrite guard, readonly guard, expectedFileSha256 precheck
    const bigBuf = randomBytes(1200 * 1024);
    const bigSha = sha(bigBuf);
    const srcBig = path.join(tmpDir, "big.bin");
    const srcEmpty = path.join(tmpDir, "empty.bin");
    writeFileSync(srcBig, bigBuf);
    writeFileSync(srcEmpty, Buffer.alloc(0));

    const pushOk = await registry.callTool(
      {
        params: {
          name: "transfer_file",
          arguments: { action: "copy", path: srcBig, destination: "Downloads/big.bin", target_device: "and_phonea1" },
        },
      },
      { kind: "secret-key" }
    );
    assert.equal(pushOk.isError, undefined);
    assert.equal(pushOk.structuredContent.bridge, "desktop_to_phone");
    assert.equal(pushOk.structuredContent.chunks, 3);
    assert.equal(pushOk.structuredContent.sha256, bigSha);
    assert.equal(pushOk.structuredContent.sha256Verified, true);
    assert.equal(pushOk.structuredContent.phoneLocation, "storage");
    assert.equal(JSON.stringify(pushOk).includes(bigBuf.subarray(0, 64).toString("base64")), false);
    assert.deepEqual(phoneA.store.get("storage:Downloads/big.bin"), bigBuf);

    // overwrite=false rejects existing file on phone
    const pushNoOverwrite = await registry.callTool(
      {
        params: {
          name: "transfer_file",
          arguments: { action: "copy", path: srcBig, destination: "Downloads/big.bin", target_device: "and_phonea1", overwrite: false },
        },
      },
      { kind: "secret-key" }
    );
    assert.equal(pushNoOverwrite.isError, true);
    assert.equal(pushNoOverwrite.structuredContent.code, "already_exists");

    // overwrite=true replaces file; 0-byte file works cleanly in 1 chunk
    const pushEmpty = await registry.callTool(
      {
        params: {
          name: "transfer_file",
          arguments: { action: "copy", path: srcEmpty, destination: "Downloads/empty.bin", target_device: "and_phonea1", phone_location: "inbox" },
        },
      },
      { kind: "secret-key" }
    );
    assert.equal(pushEmpty.isError, undefined);
    assert.equal(pushEmpty.structuredContent.size, 0);
    assert.equal(pushEmpty.structuredContent.chunks, 1);
    assert.equal(phoneA.store.get("inbox:Downloads/empty.bin").length, 0);

    // Readonly phone target blocked before hitting /mcp
    const callsBeforeRo = phoneB.calls.length;
    const pushToRo = await registry.callTool(
      {
        params: {
          name: "transfer_file",
          arguments: { action: "copy", path: srcEmpty, destination: "ro.bin", target_device: "and_phoneb1" },
        },
      },
      { kind: "secret-key" }
    );
    assert.equal(pushToRo.isError, true);
    assert.equal(pushToRo.structuredContent.code, "PEER_PERMISSION_DENIED");
    assert.equal(phoneB.calls.length, callsBeforeRo);

    // expectedFileSha256 mismatch aborts before writing phone
    const callsBeforeBadSha = phoneA.calls.length;
    const pushBadSha = await registry.callTool(
      {
        params: {
          name: "transfer_file",
          arguments: {
            action: "copy",
            path: srcBig,
            destination: "Downloads/never.bin",
            target_device: "and_phonea1",
            expectedFileSha256: "a".repeat(64),
          },
        },
      },
      { kind: "secret-key" }
    );
    assert.equal(pushBadSha.isError, true);
    assert.equal(pushBadSha.structuredContent.code, "SHA256_MISMATCH");
    assert.equal(phoneA.calls.length, callsBeforeBadSha);

    // 3. Phone -> Desktop (including pulling from readonly phone B), tmp cleanup on mismatch/stall, overwrite & ALLOW_WRITES guards
    phoneB.store.set("storage:from-ro.bin", bigBuf);
    const destPulled = path.join(tmpDir, "pulled-from-ro.bin");
    const pullOk = await registry.callTool(
      {
        params: {
          name: "transfer_file",
          arguments: { action: "copy", source_device: "and_phoneb1", path: "from-ro.bin", destination: destPulled },
        },
      },
      { kind: "secret-key" }
    );
    assert.equal(pullOk.isError, undefined);
    assert.equal(pullOk.structuredContent.bridge, "phone_to_desktop");
    assert.equal(pullOk.structuredContent.chunks, 3);
    assert.equal(pullOk.structuredContent.sha256, bigSha);
    assert.equal(pullOk.structuredContent.sha256Verified, true);
    assert.deepEqual(readFileSync(destPulled), bigBuf);

    // overwrite=false rejects existing desktop destination
    const pullNoOverwrite = await registry.callTool(
      {
        params: {
          name: "transfer_file",
          arguments: { action: "copy", source_device: "and_phoneb1", path: "from-ro.bin", destination: destPulled, overwrite: false },
        },
      },
      { kind: "secret-key" }
    );
    assert.equal(pullNoOverwrite.isError, true);
    assert.equal(pullNoOverwrite.structuredContent.code, "DESTINATION_EXISTS");

    // Stalled read cleans up .lmcp.tmp and leaves no leftover temp files
    const destStall = path.join(tmpDir, "stalled.bin");
    phoneB.faults.stallReadOnOffset = 512 * 1024;
    const pullStall = await registry.callTool(
      {
        params: {
          name: "transfer_file",
          arguments: { action: "copy", source_device: "and_phoneb1", path: "from-ro.bin", destination: destStall },
        },
      },
      { kind: "secret-key" }
    );
    phoneB.faults.stallReadOnOffset = -1;
    assert.equal(pullStall.isError, true);
    assert.equal(pullStall.structuredContent.code, "REMOTE_READ_STALLED");
    assert.equal(existsSync(destStall), false);
    assert.equal(readdirSync(tmpDir).some((f) => f.endsWith(".lmcp.tmp")), false);

    // Hash mismatch cleans up .lmcp.tmp
    const destCorrupt = path.join(tmpDir, "corrupt.bin");
    phoneB.faults.corruptReadSha = true;
    const pullCorrupt = await registry.callTool(
      {
        params: {
          name: "transfer_file",
          arguments: { action: "copy", source_device: "and_phoneb1", path: "from-ro.bin", destination: destCorrupt },
        },
      },
      { kind: "secret-key" }
    );
    phoneB.faults.corruptReadSha = false;
    assert.equal(pullCorrupt.isError, true);
    assert.equal(pullCorrupt.structuredContent.code, "SHA256_MISMATCH");
    assert.equal(existsSync(destCorrupt), false);
    assert.equal(readdirSync(tmpDir).some((f) => f.endsWith(".lmcp.tmp")), false);

    // ALLOW_WRITES=false rejects Phone -> Desktop
    config.state.allowWrites = false;
    const pullReadOnlyHost = await registry.callTool(
      {
        params: {
          name: "transfer_file",
          arguments: { action: "copy", source_device: "and_phoneb1", path: "from-ro.bin", destination: path.join(tmpDir, "blocked.bin") },
        },
      },
      { kind: "secret-key" }
    );
    config.state.allowWrites = true;
    assert.equal(pullReadOnlyHost.isError, true);

    // 4. Phone -> Phone: same device uses single copy RPC; different phones stream in-memory 512KB chunks
    const sameCopy = await registry.callTool(
      {
        params: {
          name: "transfer_file",
          arguments: {
            action: "copy",
            source_device: "and_phonea1",
            target_device: "and_phonea1",
            path: "Downloads/big.bin",
            destination: "Downloads/big-dup.bin",
          },
        },
      },
      { kind: "secret-key" }
    );
    assert.equal(sameCopy.isError, undefined);
    assert.equal(sameCopy.structuredContent.sameDevice, true);
    assert.deepEqual(phoneA.store.get("storage:Downloads/big-dup.bin"), bigBuf);

    peerStore.upsertPeer({
      deviceId: "and_phoneb1",
      alias: "PhoneB",
      platform: "android",
      role: "mobile-node",
      permission: "full",
      outboundToken: "tok-b",
      endpoints: { lanAddresses: [`127.0.0.1:${phoneB.port}`] },
    });
    const p2pCopy = await registry.callTool(
      {
        params: {
          name: "transfer_file",
          arguments: {
            action: "copy",
            source_device: "and_phonea1",
            target_device: "and_phoneb1",
            path: "Downloads/big.bin",
            destination: "Mirror/big.bin",
          },
        },
      },
      { kind: "secret-key" }
    );
    assert.equal(p2pCopy.isError, undefined);
    assert.equal(p2pCopy.structuredContent.bridge, "phone_to_phone");
    assert.equal(p2pCopy.structuredContent.chunks, 3);
    assert.equal(p2pCopy.structuredContent.sha256, bigSha);
    assert.equal(p2pCopy.structuredContent.sha256Verified, true);
    assert.deepEqual(phoneB.store.get("storage:Mirror/big.bin"), bigBuf);

    // 5. Validation & security guards
    const conflictDev = await registry.callTool(
      {
        params: {
          name: "transfer_file",
          arguments: { action: "copy", device: "and_phonea1", target_device: "and_phonea1", path: srcEmpty, destination: "x.bin" },
        },
      },
      { kind: "secret-key" }
    );
    assert.equal(conflictDev.structuredContent.code, "CONFLICTING_DEVICE");

    const nonCopy = await registry.callTool(
      {
        params: {
          name: "transfer_file",
          arguments: { action: "move", target_device: "and_phonea1", path: srcEmpty, destination: "x.bin" },
        },
      },
      { kind: "secret-key" }
    );
    assert.equal(nonCopy.structuredContent.code, "INVALID_ARGUMENTS");

    const deskPair = await registry.callTool(
      {
        params: {
          name: "transfer_file",
          arguments: { action: "copy", source_device: "mac_desk01", path: "a.txt", destination: path.join(tmpDir, "out.txt") },
        },
      },
      { kind: "secret-key" }
    );
    assert.equal(deskPair.structuredContent.code, "UNSUPPORTED_CROSS_DEVICE_PAIR");

    const peerHop = await registry.callTool(
      {
        params: {
          name: "transfer_file",
          arguments: { action: "copy", target_device: "and_phonea1", path: srcEmpty, destination: "hop.bin" },
        },
      },
      { kind: "peer", peerId: "mac_desk01", permission: "readwrite", forwarded: true }
    );
    assert.equal(peerHop.isError, true);
    assert.equal(peerHop.structuredContent.code, "CROSS_DEVICE_HOP_DENIED");

    for (const badPath of ["../escape.bin", "C:\\win.bin", "/abs.bin"]) {
      const badRes = await registry.callTool(
        {
          params: {
            name: "transfer_file",
            arguments: { action: "copy", path: srcEmpty, destination: badPath, target_device: "and_phonea1" },
          },
        },
        { kind: "secret-key" }
      );
      assert.equal(badRes.structuredContent.code, "INVALID_PHONE_PATH", `expected rejection for ${badPath}`);
    }

    // Both local falls back cleanly to normal local copy
    const localDst = path.join(tmpDir, "local-copy.bin");
    const localOk = await registry.callTool(
      {
        params: {
          name: "transfer_file",
          arguments: { action: "copy", source_device: "local", target_device: "local", path: srcEmpty, destination: localDst },
        },
      },
      { kind: "secret-key" }
    );
    assert.equal(localOk.isError, undefined);
    assert.equal(existsSync(localDst), true);
  } finally {
    await new Promise((resolve) => phoneA.server.close(resolve));
    await new Promise((resolve) => phoneB.server.close(resolve));
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
