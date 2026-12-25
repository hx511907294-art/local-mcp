import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import test from "node:test";

const repoRoot = path.resolve(import.meta.dirname, "../..");
const rnRoot = path.join(repoRoot, "mobile-rn");
const clientCoreDist = path.join(repoRoot, "packages", "client-core", "dist", "index.js");

function ensureClientCoreBuilt() {
  if (!fs.existsSync(clientCoreDist)) {
    execFileSync(process.execPath, [path.join(repoRoot, "packages", "client-core", "scripts", "build.mjs")], {
      cwd: repoRoot,
      stdio: "inherit",
    });
  }
}

test("mobile-rn passes check-rn-i18n.mjs across RN source and offline workspace assets", () => {
  ensureClientCoreBuilt();
  const output = execFileSync(process.execPath, [path.join(rnRoot, "scripts", "check-rn-i18n.mjs")], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  assert.match(output, /\[rn-i18n-gate\] PASS/);
});

test("mobile-rn Gradle config preserves OTA identity, arm64 default, fail-closed signing, and unconditional jniLibs", () => {
  const appGradle = fs.readFileSync(path.join(rnRoot, "android", "app", "build.gradle"), "utf8");
  const gradleProps = fs.readFileSync(path.join(rnRoot, "android", "gradle.properties"), "utf8");
  const manifest = fs.readFileSync(path.join(rnRoot, "android", "app", "src", "main", "AndroidManifest.xml"), "utf8");

  assert.match(appGradle, /applicationId\s+"net\.localmcp\.mobile"/);
  assert.match(appGradle, /605034/);
  assert.match(appGradle, /ANDROID_KEYSTORE_PATH/);
  assert.match(appGradle, /verifyReleaseSigningConfig/);
  assert.match(appGradle, /lmcpAllowDebugReleaseSigning/);
  assert.match(appGradle, /syncSharedAndroidNative/);
  assert.match(appGradle, /\.\.\/\.\.\/\.\.\/android\/app\/src\/main\/java/);
  assert.match(appGradle, /useLegacyPackaging\s*=\s*true/);
  assert.doesNotMatch(appGradle, /if\s*\(sharedJniLibsDir\.exists\(\)\)/);
  assert.match(gradleProps, /^newArchEnabled=true$/m);
  assert.match(gradleProps, /^hermesEnabled=true$/m);
  assert.match(gradleProps, /^reactNativeArchitectures=arm64-v8a$/m);
  assert.doesNotMatch(manifest, /io\.flutter\.embedding/);
  assert.match(manifest, /android:name="\.MainApplication"/);
  assert.match(manifest, /REQUEST_IGNORE_BATTERY_OPTIMIZATIONS/);
});

test("mobile-rn enforces real backend protocol and native security invariants (P0-1..P0-8, P1)", () => {
  const javaDir = path.join(rnRoot, "android", "app", "src", "main", "java", "net", "localmcp", "mobile");
  const wsHost = fs.readFileSync(path.join(javaDir, "LmcpWorkspaceHost.kt"), "utf8");
  const nativeMod = fs.readFileSync(path.join(javaDir, "LmcpNativeModule.kt"), "utf8");
  const videoMgr = fs.readFileSync(path.join(javaDir, "LmcpVideoViewManager.kt"), "utf8");
  const wsJs = fs.readFileSync(path.join(rnRoot, "android", "app", "src", "main", "assets", "workspace", "workspace-drawer.js"), "utf8");
  const wsHtml = fs.readFileSync(path.join(rnRoot, "android", "app", "src", "main", "assets", "workspace", "workspace-drawer.html"), "utf8");
  const appStore = fs.readFileSync(path.join(rnRoot, "src", "state", "AppStore.tsx"), "utf8");
  const messages = fs.readFileSync(path.join(rnRoot, "src", "screens", "MessagesScreen.tsx"), "utf8");
  const chat = fs.readFileSync(path.join(rnRoot, "src", "screens", "ChatScreen.tsx"), "utf8");
  const drawer = fs.readFileSync(path.join(rnRoot, "src", "components", "WorkspaceDrawer.tsx"), "utf8");
  const connect = fs.readFileSync(path.join(rnRoot, "src", "screens", "ConnectScreen.tsx"), "utf8");
  const rootApp = fs.readFileSync(path.join(rnRoot, "src", "App.tsx"), "utf8");

  // P0-1: Real client header, prompt field, login key/serverName, bot composite routing
  assert.match(appStore, /clientName:\s*"mobile-rn"/);
  assert.doesNotMatch(appStore, /android-rn/);
  assert.match(appStore, /\bprompt:\s*clean/);
  assert.match(appStore, /body:\s*JSON\.stringify\(\{\s*key:\s*token\s*\}\)/);
  assert.match(appStore, /serverName/);
  assert.match(appStore, /\/api\/ui\/bots\/\$\{encodeURIComponent\(botId\)\}\/session/);
  assert.match(wsHost, /"X-LocalMCP-Client",\s*"mobile-rn"/);
  assert.match(nativeMod, /"X-LocalMCP-Client",\s*"mobile-rn"/);

  // P0-2: Upload sandbox, binary chunk protocol, frontend upload wiring
  assert.match(nativeMod, /canonicalFile/);
  assert.match(nativeMod, /ERR_FORBIDDEN_PATH/);
  assert.match(nativeMod, /put\("mimeType",/);
  assert.match(nativeMod, /put\("totalSize",/);
  assert.match(nativeMod, /application\/octet-stream/);
  assert.match(nativeMod, /x-upload-id/);
  assert.match(nativeMod, /x-chunk-index/);
  assert.match(chat, /uploadFileChunked/);

  // P0-3: Real shell chunks & commit detail envelope
  assert.match(wsJs, /res\.data\.chunks/);
  assert.match(wsJs, /latestSeq/);
  assert.match(wsJs, /res\.data\.commit/);

  // P0-4: ExoPlayer no-redirect data source & lifecycle cleanup
  assert.match(videoMgr, /SameOriginNoRedirectDataSource/);
  assert.match(videoMgr, /instanceFollowRedirects\s*=\s*false/);
  assert.match(videoMgr, /LifecycleEventListener/);
  assert.match(videoMgr, /onDetachedFromWindow/);
  assert.match(videoMgr, /peerToken\.hashCode\(\)/);

  // P0-5: Offline WebView strict asset intercept, exact allowlist, JSONObject.quote
  assert.match(wsHost, /ALLOWED_WORKSPACE_PATHS/);
  assert.doesNotMatch(wsHost, /env-secret/);
  assert.doesNotMatch(wsHost, /html-preview/);
  assert.match(wsHost, /uri\.scheme\.equals\("https"/);
  assert.match(wsHost, /JSONObject\.quote/);
  assert.match(wsHost, /403,\s*"Forbidden"/);
  assert.match(wsHtml, /Content-Security-Policy/);
  assert.match(wsHtml, /connect-src 'none'/);

  // P0-6: Home projects mode, globalPinnedSection, server ?q= search
  assert.match(messages, /model\.mode === "projects"/);
  assert.match(messages, /model\.globalPinnedSection/);
  assert.match(messages, /serverSearchActive/);

  // P0-7: Needs full catchup, clearWorkspaceSession, non-empty deps on event listener effect
  assert.match(appStore, /needsFullCatchup/);
  assert.match(appStore, /clearWorkspaceSession/);
  assert.match(appStore, /coalescer\.dispose\(\)/);

  // P0-8: Tiered hardware BackHandler
  assert.match(drawer, /BackHandler/);
  assert.match(chat, /BackHandler/);
  assert.match(rootApp, /BackHandler/);

  // P1: No plaintext token mirror & no LINK ACTIVE in ConnectScreen
  assert.match(nativeMod, /stripSecretsFromDevicesJson/);
  assert.match(nativeMod, /preserveExistingMeta/);
  assert.doesNotMatch(connect, /copy\.connection\.connected/);
});

test("root 0.3.0 lock, 9 runtime deps, and Flutter mobile/ remain intact during Phase 2", () => {
  const rootPkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"));
  const rootVer = JSON.parse(fs.readFileSync(path.join(repoRoot, "version.json"), "utf8"));
  assert.equal(rootPkg.version, "0.3.0");
  assert.equal(rootVer.version, "0.3.0");
  assert.equal(Object.keys(rootPkg.dependencies || {}).length, 9);
  assert.ok(!rootPkg.workspaces.includes("mobile-rn"), "mobile-rn must stay outside root workspaces");
  assert.ok(fs.existsSync(path.join(repoRoot, "mobile", "pubspec.yaml")), "Flutter mobile/ must stay intact until Phase 4");
});
