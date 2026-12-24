import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "../..");

function readRepo(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

test("1. Collapsible release notes are consistent across Desktop, Web, and Android", () => {
  const desktopApp = readRepo("desktop/renderer-src/App.jsx");
  assert.match(desktopApp, /useState\(false\).*releaseNotesExpanded|const \[releaseNotesExpanded, setReleaseNotesExpanded\] = useState\(false\)/);
  assert.match(desktopApp, /data-release-notes-toggle="true"/);
  assert.match(desktopApp, /data-release-notes-body="true"/);

  const webApp = readRepo("src/ui/public/app.js");
  assert.match(webApp, /meReleaseNotesExpanded:\s*false/);
  assert.match(webApp, /data-action="toggle-release-notes"/);
  assert.match(webApp, /data-release-notes-body="true"/);

  const mobileTabs = readRepo("src/ui/public/mobile-tabs-module.js");
  assert.match(mobileTabs, /releaseNotesExpanded\s*=\s*false/);
  assert.match(mobileTabs, /data-action="toggle-release-notes"/);
  assert.match(mobileTabs, /data-release-notes-body="true"/);
});

test("2. Desktop and Mobile/Web render unified Device Detail view on device click", () => {
  const desktopApp = readRepo("desktop/renderer-src/App.jsx");
  assert.match(desktopApp, /import\("\.\/DeviceDetailModal\.jsx"\)/);
  assert.match(desktopApp, /setDetailDeviceId\(devId\)/);
  assert.match(desktopApp, /<DeviceDetailModal/);

  const detailModal = readRepo("desktop/renderer-src/DeviceDetailModal.jsx");
  assert.match(detailModal, /data-device-detail-dialog="true"/);
  assert.match(detailModal, /data-device-detail-name-input="true"/);
  assert.match(detailModal, /data-device-detail-note-input="true"/);
  assert.match(detailModal, /data-device-detail-copy-url="true"/);
  assert.match(detailModal, /data-device-detail-copy-key="true"/);
  assert.match(detailModal, /data-device-detail-perm=\{val\}/);
  assert.match(detailModal, /data-device-detail-owner-access="true"/);
  assert.match(detailModal, /data-device-detail-owner-confirm="true"/);
  assert.doesNotMatch(detailModal, /\bwindow\.(?:confirm|alert|prompt)\b/);
  assert.match(detailModal, /data-device-detail-remove="true"/);

  const mobileTabs = readRepo("src/ui/public/mobile-tabs-module.js");
  assert.match(mobileTabs, /data-connect-subview="device"/);
  assert.match(mobileTabs, /data-action="connect-probe-device"/);
  assert.match(mobileTabs, /data-action="peer-toggle-permission"/);
});

test("2b. Desktop 02 // Devices row avoids clipping and DeviceDetailModal exposes real self/remote controls", () => {
  const desktopApp = readRepo("desktop/renderer-src/App.jsx");
  const rowStart = desktopApp.indexOf("data-devices-panel-row={devId}");
  assert.ok(rowStart > 0);
  const rowEnd = desktopApp.indexOf("</button>", rowStart);
  assert.ok(rowEnd > rowStart);
  const rowSlice = desktopApp.slice(rowStart, rowEnd);
  assert.match(rowSlice, /flex w-full shrink-0 cursor-pointer flex-col gap-1\.5 rounded-\[2px\] border border-border bg-card\/75 px-2\.5 py-2\.5/);
  assert.match(rowSlice, /pl-\[36px\] font-mono text-\[13px\] leading-\[1\.35\] tabular-nums/);
  assert.doesNotMatch(rowSlice, /pl-\[36px\] font-mono text-\[13px\] leading-none/);

  // Real App.jsx wiring into DeviceDetailModal
  const modalStart = desktopApp.indexOf("<DeviceDetailModal");
  assert.ok(modalStart > 0);
  const modalEnd = desktopApp.indexOf("/>", modalStart);
  assert.ok(modalEnd > modalStart);
  const modalSlice = desktopApp.slice(modalStart, modalEnd);
  assert.match(modalSlice, /selfPermissions=\{state\.permissions \|\| null\}/);
  assert.match(modalSlice, /permDefs=\{permDefs\}/);
  assert.match(modalSlice, /onSetPermissionTier=\{setPermissionTier\}/);
  assert.match(modalSlice, /onTogglePermission=\{toggleSinglePerm\}/);
  assert.match(modalSlice, /api\.invoke\("copyConnectorUrl"\)/);
  assert.match(modalSlice, /openWorkbench\(\)/);
  assert.match(modalSlice, /setView\("perms"\)/);
  assert.match(modalSlice, /setPeerModalOpen\(true\)/);
  assert.match(modalSlice, /api\.invoke\("openExternalUrl", \{ url: targetUrl \}\)/);

  const detailModal = readRepo("desktop/renderer-src/DeviceDetailModal.jsx");
  assert.match(detailModal, /data-device-detail-self-manage="true"/);
  assert.match(detailModal, /data-device-detail-self-perm="readonly"/);
  assert.match(detailModal, /data-device-detail-self-perm="full"/);
  assert.match(detailModal, /data-device-detail-perm-switch=\{item\.key\}/);
  assert.match(detailModal, /key:\s*"FS_READ"/);
  assert.match(detailModal, /key:\s*"SENSITIVE_PATH_GUARD"/);
  assert.match(detailModal, /data-device-detail-all-perms="true"/);
  assert.match(detailModal, /data-device-detail-open-workbench="true"/);
  assert.match(detailModal, /data-device-detail-peer-summary="true"/);
  assert.match(detailModal, /data-device-detail-open-remote-workbench="true"/);
  assert.match(detailModal, /data-device-detail-open-peer-manager="true"/);
  assert.doesNotMatch(detailModal, /\bwindow\.(?:confirm|alert|prompt)\b/);
});

test("3. resolveEffectiveDeviceLatency distinguishes client-direct vs via-master combined latency", async () => {
  const { resolveEffectiveDeviceLatency, probeOriginWithLatency, probeBestDeviceClientLatency } = await import(
    "../../src/ui/public/mobile-connect-helpers.js"
  );

  // Direct client probe overrides host->peer rtt
  const direct = resolveEffectiveDeviceLatency(
    { deviceId: "peer-1", online: true, rttMs: 95 },
    { clientProbe: { ok: true, rttMs: 6, kind: "lan" }, activeHostRttMs: 22, copy: { latencyClientDirect: "Direct", latencyViaMaster: "Via host" } }
  );
  assert.equal(direct.mode, "direct");
  assert.equal(direct.rttMs, 6);
  assert.equal(direct.label, "6 ms · Direct");

  // Without direct probe, combine viewer->host RTT + host->peer RTT
  const viaMaster = resolveEffectiveDeviceLatency(
    { deviceId: "peer-1", online: true, rttMs: 30 },
    { clientProbe: null, activeHostRttMs: 18, copy: { latencyClientDirect: "Direct", latencyViaMaster: "Via host" } }
  );
  assert.equal(viaMaster.mode, "via_master");
  assert.equal(viaMaster.rttMs, 48);
  assert.equal(viaMaster.label, "~48 ms · Via host");

  // probeOriginWithLatency rejects mismatched deviceId
  const fakeFetchMismatch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ ok: true, deviceId: "other-device" }),
  });
  const mismatchRes = await probeOriginWithLatency("https://a.example.com", "expected-dev", 1000, fakeFetchMismatch);
  assert.equal(mismatchRes.ok, false);
  assert.equal(mismatchRes.mismatch, true);

  // probeBestDeviceClientLatency picks fastest reachable candidate
  const fakeFetchRace = async (url) => {
    const isLan = url.startsWith("http://192.168.");
    await new Promise((r) => setTimeout(r, isLan ? 5 : 40));
    return {
      ok: true,
      status: 200,
      json: async () => ({ ok: true, deviceId: "dev-fast" }),
    };
  };
  const best = await probeBestDeviceClientLatency(
    ["https://slow.example.com", "http://192.168.1.10:3456"],
    "dev-fast",
    1500,
    fakeFetchRace
  );
  assert.equal(best.ok, true);
  assert.equal(best.origin, "http://192.168.1.10:3456");
  assert.equal(best.kind, "lan");
});

test("4. Backend direct-session endpoint and Android/Web failover wiring exist", () => {
  const apiJs = readRepo("src/ui/api.js");
  assert.match(apiJs, /pathname === "\/api\/ui\/direct-session"/);
  assert.match(apiJs, /\/ui\\\/direct-session/);

  const bridgeKt = readRepo("android/app/src/main/java/net/localmcp/mobile/MobileBridge.kt");
  assert.match(bridgeKt, /fun upsertStandbyDevice\(recordJson: String\): Boolean/);
  assert.match(
    bridgeKt,
    /fun upsertStandbyDevice[\s\S]*?setActive\s*=\s*false[\s\S]*?allowAutoActivate\s*=\s*false[\s\S]*?preserveExistingMeta\s*=\s*true/
  );

  const deviceStoreKt = readRepo("android/app/src/main/java/net/localmcp/mobile/SecureDeviceStore.kt");
  assert.match(deviceStoreKt, /preserveExistingMeta:\s*Boolean\s*=\s*false/);
  assert.match(deviceStoreKt, /existing\?\.lastActiveAt\s*\?:\s*0L/);
  assert.match(deviceStoreKt, /existing\.alias\.isNotBlank\(\)\s*&&\s*existing\.alias\s*!=\s*existing\.deviceId/);

  const bridgeJs = readRepo("src/ui/public/mobile-bridge.js");
  assert.match(bridgeJs, /export function upsertStandbyMobileDevice/);

  const transportJs = readRepo("src/peers/transport.js");
  assert.match(transportJs, /directSessionReady:\s*Boolean\(peer\?\.config\?\.ownerAccessGranted\)/);

  const gatewayJs = readRepo("src/peers/mcp-gateway.js");
  assert.match(gatewayJs, /directSessionReady:\s*Boolean\(live\?\.directSessionReady\)/);

  const webApp = readRepo("src/ui/public/app.js");
  assert.match(webApp, /syncOwnPeersForFailover/);
  assert.match(webApp, /d\.directSessionReady === true/);
  const syncStart = webApp.indexOf("async function syncOwnPeersForFailover");
  const syncEnd = webApp.indexOf("async function tryFailoverToOnlineDevice", syncStart);
  assert.ok(syncStart >= 0 && syncEnd > syncStart);
  assert.doesNotMatch(webApp.slice(syncStart, syncEnd), /\/ui\/connection-info/);
  assert.match(webApp, /tryFailoverToOnlineDevice/);
});
