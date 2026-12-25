import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { pathToFileURL } from "node:url";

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

test("mobile-rn consumes @localmcp/client-core with zero i18n violations", async () => {
  ensureClientCoreBuilt();
  const { scanUiSourceForI18nViolations } = await import(pathToFileURL(clientCoreDist).href);

  const srcDir = path.join(rnRoot, "src");
  const files = [];
  const walk = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (/\.(ts|tsx)$/i.test(ent.name) && !ent.name.endsWith(".d.ts")) files.push(full);
    }
  };
  walk(srcDir);
  assert.ok(files.length >= 10, `Expected >= 10 RN source files, got ${files.length}`);

  const violations = [];
  for (const file of files) {
    const text = fs.readFileSync(file, "utf8");
    const rel = path.relative(repoRoot, file).replace(/\\/g, "/");
    violations.push(...scanUiSourceForI18nViolations(text, rel));
  }
  assert.deepEqual(violations, [], `RN i18n violations found:\n${JSON.stringify(violations, null, 2)}`);
});

test("mobile-rn Gradle config preserves OTA identity, shared native reuse, NewArch, and sidecar packaging", () => {
  const appGradle = fs.readFileSync(path.join(rnRoot, "android", "app", "build.gradle"), "utf8");
  const gradleProps = fs.readFileSync(path.join(rnRoot, "android", "gradle.properties"), "utf8");
  const manifest = fs.readFileSync(path.join(rnRoot, "android", "app", "src", "main", "AndroidManifest.xml"), "utf8");

  assert.match(appGradle, /applicationId\s+"net\.localmcp\.mobile"/);
  assert.match(appGradle, /605034/);
  assert.match(appGradle, /ANDROID_KEYSTORE_PATH/);
  assert.match(appGradle, /syncSharedAndroidNative/);
  assert.match(appGradle, /\.\.\/\.\.\/\.\.\/android\/app\/src\/main\/java/);
  assert.match(appGradle, /useLegacyPackaging\s*=\s*true/);
  assert.match(gradleProps, /^newArchEnabled=true$/m);
  assert.match(gradleProps, /^hermesEnabled=true$/m);
  assert.doesNotMatch(manifest, /io\.flutter\.embedding/);
  assert.match(manifest, /android:name="\.MainApplication"/);
});

test("mobile-rn bundles offline workspace drawer assets with strict same-origin bridge guard", () => {
  const wsDir = path.join(rnRoot, "android", "app", "src", "main", "assets", "workspace");
  assert.ok(fs.existsSync(path.join(wsDir, "workspace-drawer.html")));
  assert.ok(fs.existsSync(path.join(wsDir, "workspace-drawer.css")));
  assert.ok(fs.existsSync(path.join(wsDir, "workspace-drawer.js")));

  const wsHost = fs.readFileSync(
    path.join(rnRoot, "android", "app", "src", "main", "java", "net", "localmcp", "mobile", "LmcpWorkspaceHost.kt"),
    "utf8"
  );
  assert.match(wsHost, /WebViewAssetLoader/);
  assert.match(wsHost, /isSameOriginExact/);
  assert.match(wsHost, /isAllowedWorkspaceApiPath/);
  assert.match(wsHost, /connect-src|shouldInterceptRequest/);
  assert.match(wsHost, /x-peer-token/);
  assert.match(wsHost, /X-LocalMCP-Device/);

  const html = fs.readFileSync(path.join(wsDir, "workspace-drawer.html"), "utf8");
  assert.match(html, /Content-Security-Policy/);
  assert.match(html, /connect-src 'none'/);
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
