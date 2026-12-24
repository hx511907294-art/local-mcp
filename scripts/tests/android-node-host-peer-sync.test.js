import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import { registerHooks } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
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
import { PeerTransportManager } from "../../src/peers/transport.js";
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
