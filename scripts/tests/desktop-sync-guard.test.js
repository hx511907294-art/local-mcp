import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { BOOT_RECOVERY_GUARD_MARKER } from "../desktop-integrity.mjs";
import {
  ALLOW_STALE_DESKTOP_SYNC_ENV,
  SYNC_META_FILENAME,
  evaluateDesktopSyncGuard,
  readSyncMetadata,
  syncInstalledDesktopApp,
} from "../sync-installed-desktop.mjs";

const SYNC_SCRIPT = fileURLToPath(new URL("../sync-installed-desktop.mjs", import.meta.url));

function makeTempDir(t, prefix) {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        rmSync(dir, { recursive: true, force: true });
        return;
      } catch {
        // Windows handle release grace retry
      }
    }
  });
  return dir;
}

function runGit(cwd, args, { allowFail = false } = {}) {
  const res = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    windowsHide: true,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test User",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test User",
      GIT_COMMITTER_EMAIL: "test@example.com",
    },
  });
  if (!allowFail && res.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed (exit ${res.status}): ${res.stderr || res.stdout}`);
  }
  return res;
}

function runSyncCli(args, { extraEnv = {} } = {}) {
  const env = { ...process.env };
  delete env[ALLOW_STALE_DESKTOP_SYNC_ENV];
  Object.assign(env, extraEnv);
  return spawnSync(process.execPath, [SYNC_SCRIPT, ...args], {
    encoding: "utf8",
    windowsHide: true,
    env,
  });
}

function writeMinimalDesktopSource(dir, { version = "0.3.0", marker = "v1" } = {}) {
  mkdirSync(path.join(dir, "desktop", "renderer-dist", "assets"), { recursive: true });
  mkdirSync(path.join(dir, "src"), { recursive: true });
  writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "local-mcp", version }, null, 2), "utf8");
  writeFileSync(
    path.join(dir, "desktop", "main.cjs"),
    `// ${BOOT_RECOVERY_GUARD_MARKER}\n// marker:${marker}\n`,
    "utf8"
  );
  writeFileSync(
    path.join(dir, "desktop", "renderer-dist", "index.html"),
    `<script src="./assets/index-abc.js"></script><link href="./assets/index-abc.css">`,
    "utf8"
  );
  writeFileSync(path.join(dir, "desktop", "renderer-dist", "assets", "index-abc.js"), "1;", "utf8");
  writeFileSync(path.join(dir, "desktop", "renderer-dist", "assets", "index-abc.css"), "a{}", "utf8");
  writeFileSync(path.join(dir, "src", "server.js"), `export const MARKER = "${marker}";\n`, "utf8");
}

function createTargetApp(dir, { version = "0.3.0", marker = "installed-init", syncMeta = null } = {}) {
  const appDir = path.join(dir, "LocalMCP", "resources", "app");
  mkdirSync(path.join(appDir, "desktop"), { recursive: true });
  mkdirSync(path.join(appDir, "src"), { recursive: true });
  writeFileSync(path.join(appDir, "package.json"), JSON.stringify({ name: "local-mcp", version }, null, 2), "utf8");
  writeFileSync(path.join(appDir, "src", "server.js"), `export const MARKER = "${marker}";\n`, "utf8");
  if (syncMeta !== null) {
    writeFileSync(
      path.join(appDir, SYNC_META_FILENAME),
      typeof syncMeta === "string" ? syncMeta : `${JSON.stringify(syncMeta, null, 2)}\n`,
      "utf8"
    );
  }
  return appDir;
}

function commitAll(dir, msg) {
  runGit(dir, ["add", "-A"]);
  runGit(dir, ["commit", "-m", msg]);
  return runGit(dir, ["rev-parse", "HEAD"]).stdout.trim();
}

function setupRepoFixture(t) {
  const root = makeTempDir(t, "lmcp-sync-guard-");
  const remoteDir = path.join(root, "origin.git");
  const repoDir = path.join(root, "repo");
  mkdirSync(remoteDir, { recursive: true });
  runGit(remoteDir, ["init", "--bare", "-b", "main"]);
  runGit(root, ["clone", remoteDir, repoDir]);
  runGit(repoDir, ["checkout", "-B", "main"]);

  writeMinimalDesktopSource(repoDir, { version: "0.3.0", marker: "c1-base" });
  const c1 = commitAll(repoDir, "init base");
  runGit(repoDir, ["push", "-u", "origin", "main"]);

  writeMinimalDesktopSource(repoDir, { version: "0.3.0", marker: "c2-origin-main" });
  const c2 = commitAll(repoDir, "advance main");
  runGit(repoDir, ["push", "origin", "main"]);

  const c1Worktree = path.join(root, "wt-stale");
  runGit(repoDir, ["worktree", "add", "--detach", c1Worktree, c1]);

  const targetApp = createTargetApp(root, { version: "0.3.0", marker: "initial" });
  return { root, remoteDir, repoDir, c1Worktree, targetApp, c1, c2 };
}

test("blocks stale worktree missing origin/main commits without mutating target", (t) => {
  const { c1Worktree, targetApp, c1, c2 } = setupRepoFixture(t);
  writeFileSync(
    path.join(targetApp, SYNC_META_FILENAME),
    JSON.stringify({ commitSha: c2, version: "0.3.0", syncedAt: "2026-01-01T00:00:00.000Z", dirty: false }),
    "utf8"
  );

  const res = runSyncCli(["--source", c1Worktree, "--target", targetApp]);
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /origin\/main/);
  assert.match(res.stderr, /1 commit\(s\)/);
  assert.match(res.stderr, /--force/);
  assert.match(res.stderr, new RegExp(ALLOW_STALE_DESKTOP_SYNC_ENV));
  assert.match(res.stderr, new RegExp(c1.slice(0, 7)));
  assert.match(res.stderr, new RegExp(c2.slice(0, 7)));

  assert.match(readFileSync(path.join(targetApp, "src", "server.js"), "utf8"), /initial/);
  const meta = readSyncMetadata(targetApp);
  assert.equal(meta.meta.commitSha, c2);
});

test("blocks downgrade when HEAD contains origin/main but drops installed commitSha", (t) => {
  const { root, repoDir, targetApp, c2 } = setupRepoFixture(t);

  const hotfixWt = path.join(root, "wt-hotfix");
  runGit(repoDir, ["worktree", "add", "-b", "hotfix/installed", hotfixWt, c2]);
  writeMinimalDesktopSource(hotfixWt, { version: "0.3.0", marker: "c3-hotfix" });
  const c3 = commitAll(hotfixWt, "hotfix ahead of origin/main");

  const okRes = syncInstalledDesktopApp({ sourceRoot: hotfixWt, targetAppDir: targetApp, env: {} });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.syncMeta.commitSha, c3);

  // repoDir is at c2 (contains origin/main) but does NOT contain installed c3
  const cliRes = runSyncCli(["--source", repoDir, "--target", targetApp]);
  assert.notEqual(cliRes.status, 0);
  assert.match(cliRes.stderr, new RegExp(c3.slice(0, 7)));
  assert.match(cliRes.stderr, /1 commit\(s\) would be dropped/);
  assert.match(cliRes.stderr, /Refusing to downgrade/);
  assert.match(cliRes.stderr, /--force/);

  assert.match(readFileSync(path.join(targetApp, "src", "server.js"), "utf8"), /c3-hotfix/);
  assert.equal(readSyncMetadata(targetApp).meta.commitSha, c3);
});

test("explicit --force and env var override anti-downgrade guard and update metadata", (t) => {
  const { c1Worktree, repoDir, targetApp, c1, c2 } = setupRepoFixture(t);
  writeFileSync(
    path.join(targetApp, SYNC_META_FILENAME),
    JSON.stringify({ commitSha: c2, version: "0.3.0", syncedAt: "2026-01-01T00:00:00.000Z", dirty: false }),
    "utf8"
  );

  const forceRes = runSyncCli(["--source", c1Worktree, "--target", targetApp, "--force"]);
  assert.equal(forceRes.status, 0, forceRes.stderr);
  assert.match(forceRes.stderr, /Overriding anti-downgrade guard/);
  assert.match(readFileSync(path.join(targetApp, "src", "server.js"), "utf8"), /c1-base/);

  const metaAfterForce = readSyncMetadata(targetApp);
  assert.equal(metaAfterForce.ok, undefined);
  assert.equal(metaAfterForce.valid, true);
  assert.equal(metaAfterForce.meta.commitSha, c1);
  assert.equal(metaAfterForce.meta.version, "0.3.0");
  assert.equal(metaAfterForce.meta.dirty, false);
  assert.ok(Number.isFinite(Date.parse(metaAfterForce.meta.syncedAt)));

  // Reset installed meta to c2 and verify env override works on stale worktree too
  writeFileSync(
    path.join(targetApp, SYNC_META_FILENAME),
    JSON.stringify({ commitSha: c2, version: "0.3.0", syncedAt: "2026-01-01T00:00:00.000Z", dirty: false }),
    "utf8"
  );
  const envRes = runSyncCli(["--source", c1Worktree, "--target", targetApp], {
    extraEnv: { [ALLOW_STALE_DESKTOP_SYNC_ENV]: "1" },
  });
  assert.equal(envRes.status, 0, envRes.stderr);
  assert.match(envRes.stderr, /Overriding anti-downgrade guard/);
  assert.equal(readSyncMetadata(targetApp).meta.commitSha, c1);

  // verify-only must succeed on stale worktree without touching metadata
  const verifyRes = runSyncCli(["--source", repoDir, "--target", targetApp, "--verify-only"]);
  assert.equal(verifyRes.status, 0, verifyRes.stderr);
  assert.equal(readSyncMetadata(targetApp).meta.commitSha, c1);
});

test("allows up-to-date commit containing both origin/main and installed SHA and stamps metadata", (t) => {
  const { repoDir, targetApp, c2 } = setupRepoFixture(t);

  const first = syncInstalledDesktopApp({ sourceRoot: repoDir, targetAppDir: targetApp, env: {} });
  assert.equal(first.ok, true);
  assert.equal(first.syncMeta.commitSha, c2);
  assert.equal(first.syncMeta.dirty, false);
  assert.equal(existsSync(path.join(targetApp, SYNC_META_FILENAME)), true);

  writeMinimalDesktopSource(repoDir, { version: "0.3.0", marker: "c3-ahead" });
  const c3 = commitAll(repoDir, "forward commit");

  const warnings = [];
  const second = syncInstalledDesktopApp({
    sourceRoot: repoDir,
    targetAppDir: targetApp,
    env: {},
    warn: (m) => warnings.push(m),
  });
  assert.equal(second.ok, true);
  assert.equal(warnings.length, 0);
  assert.equal(second.syncMeta.commitSha, c3);
  assert.equal(second.syncMeta.version, "0.3.0");
  assert.equal(second.syncMeta.dirty, false);
  assert.match(readFileSync(path.join(targetApp, "src", "server.js"), "utf8"), /c3-ahead/);

  const saved = readSyncMetadata(targetApp).meta;
  assert.equal(saved.commitSha, c3);
  assert.equal(saved.dirty, false);
});

test("warns on dirty up-to-date worktree, still blocks dirty stale worktree, and protects special dirs & non-git sources", (t) => {
  const { root, repoDir, c1Worktree, targetApp, c2 } = setupRepoFixture(t);

  // Dirty up-to-date worktree warns and stamps dirty: true
  writeFileSync(path.join(repoDir, "src", "extra.js"), "export const x = 1;\n", "utf8");
  const dirtyWarnings = [];
  const dirtyRes = syncInstalledDesktopApp({
    sourceRoot: repoDir,
    targetAppDir: targetApp,
    env: {},
    warn: (m) => dirtyWarnings.push(m),
  });
  assert.equal(dirtyRes.ok, true);
  assert.equal(dirtyRes.syncMeta.dirty, true);
  assert.ok(dirtyWarnings.some((m) => /uncommitted changes/i.test(m)));

  // Dirty stale worktree is still blocked
  writeFileSync(path.join(c1Worktree, "src", "extra-stale.js"), "export const y = 2;\n", "utf8");
  const staleDirtyGuard = evaluateDesktopSyncGuard({
    sourceRoot: c1Worktree,
    targetAppDir: targetApp,
    env: {},
  });
  assert.equal(staleDirtyGuard.blocked, true);

  // Protected dirs refused even with force
  for (const name of [".local-mcp-stable", ".local-mcp-cli-latest"]) {
    const protectedDir = path.join(root, name, "resources", "app");
    mkdirSync(protectedDir, { recursive: true });
    writeFileSync(path.join(protectedDir, "package.json"), JSON.stringify({ version: "0.3.0" }), "utf8");
    assert.throws(
      () => syncInstalledDesktopApp({ sourceRoot: repoDir, targetAppDir: protectedDir, force: true, env: {} }),
      /protected/i
    );
  }

  // Malformed metadata and unresolvable SHA warn gracefully without crashing
  const nonGitDir = path.join(root, "plain-source");
  writeMinimalDesktopSource(nonGitDir, { version: "0.3.0", marker: "non-git" });
  const nonGitTarget = createTargetApp(root, { version: "0.3.0", syncMeta: "{broken json" });
  const nonGitWarnings = [];
  const nonGitRes = syncInstalledDesktopApp({
    sourceRoot: nonGitDir,
    targetAppDir: nonGitTarget,
    env: {},
    warn: (m) => nonGitWarnings.push(m),
  });
  assert.equal(nonGitRes.ok, true);
  assert.equal(nonGitRes.syncMeta.commitSha, null);
  assert.equal(nonGitRes.syncMeta.dirty, null);
  assert.ok(nonGitWarnings.some((m) => /Failed to parse/i.test(m)));
  assert.ok(nonGitWarnings.some((m) => /not a git worktree/i.test(m)));

  // Unresolvable installed SHA warns without blocking valid repo
  const unresTarget = path.join(root, "unres-app");
  mkdirSync(path.join(unresTarget, "desktop"), { recursive: true });
  writeFileSync(path.join(unresTarget, "package.json"), JSON.stringify({ version: "0.3.0" }), "utf8");
  writeFileSync(
    path.join(unresTarget, SYNC_META_FILENAME),
    JSON.stringify({ commitSha: "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef", version: "0.3.1-beta.14" }),
    "utf8"
  );
  const unresGuard = evaluateDesktopSyncGuard({ sourceRoot: repoDir, targetAppDir: unresTarget, env: {} });
  assert.equal(unresGuard.ok, true);
  assert.ok(unresGuard.warnings.some((m) => /not resolvable/i.test(m)));
  assert.equal(c2.length, 40);
});
