import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { verifyDesktopModuleGraph } from "./desktop-integrity.mjs";

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function resolveDefaultInstalledAppDir({ platform = process.platform, env = process.env } = {}) {
  if (platform === "win32") {
    const localAppData = env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    return path.join(localAppData, "Programs", "LocalMCP", "resources", "app");
  }
  if (platform === "darwin") {
    return "/Applications/LocalMCP.app/Contents/Resources/app";
  }
  return "";
}

export const SYNC_META_FILENAME = ".lmcp-sync-meta.json";
export const ALLOW_STALE_DESKTOP_SYNC_ENV = "LOCALMCP_ALLOW_STALE_DESKTOP_SYNC";

const GIT_SHA_RE = /^[0-9a-f]{7,40}$/i;

function isEnvFlagEnabled(value) {
  return String(value ?? "").trim() === "1";
}

function resolveComparablePath(targetPath) {
  const resolved = path.resolve(targetPath);
  let normalized = resolved;
  try {
    normalized = (fs.realpathSync.native || fs.realpathSync)(resolved);
  } catch {
    try {
      normalized = fs.realpathSync(resolved);
    } catch {}
  }
  return process.platform === "win32" ? path.resolve(normalized).toLowerCase() : path.resolve(normalized);
}

function runGit(cwd, args, { env = process.env } = {}) {
  try {
    const stdout = execFileSync("git", args, {
      cwd,
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    return { ok: true, status: 0, stdout: String(stdout || "").trim(), stderr: "" };
  } catch (err) {
    return {
      ok: false,
      status: typeof err?.status === "number" ? err.status : null,
      code: err?.code || null,
      stdout: String(err?.stdout || "").trim(),
      stderr: String(err?.stderr || "").trim(),
    };
  }
}

function readPackageVersion(dirPath) {
  const pkgPath = path.join(dirPath, "package.json");
  if (!fs.existsSync(pkgPath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
    const ver = String(parsed?.version || "").trim();
    return ver || null;
  } catch {
    return null;
  }
}

export function readSyncMetadata(targetAppDir) {
  const metaPath = path.join(path.resolve(String(targetAppDir || "")), SYNC_META_FILENAME);
  if (!fs.existsSync(metaPath)) return { exists: false, valid: true, meta: null, error: null };
  try {
    const parsed = JSON.parse(fs.readFileSync(metaPath, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { exists: true, valid: false, meta: null, error: `${SYNC_META_FILENAME} is not a JSON object` };
    }
    return { exists: true, valid: true, meta: parsed, error: null };
  } catch (err) {
    return {
      exists: true,
      valid: false,
      meta: null,
      error: `Failed to parse ${SYNC_META_FILENAME}: ${err?.message || err}`,
    };
  }
}

function writeSyncMetadata(targetAppDir, meta) {
  const metaPath = path.join(targetAppDir, SYNC_META_FILENAME);
  const tmpPath = path.join(targetAppDir, `${SYNC_META_FILENAME}.tmp-${process.pid}-${Date.now()}`);
  fs.writeFileSync(tmpPath, `${JSON.stringify(meta, null, 2)}\n`, "utf8");
  try {
    fs.renameSync(tmpPath, metaPath);
  } catch (err) {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {}
    throw err;
  }
  return metaPath;
}

function countMissingCommits(cwd, baseSha, targetSha, env) {
  const res = runGit(cwd, ["rev-list", "--count", `${baseSha}..${targetSha}`], { env });
  if (!res.ok) return null;
  const n = Number.parseInt(res.stdout, 10);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function formatCommitWithCount(count) {
  return count === null ? "commits" : `${count} commit(s)`;
}

/**
 * Check whether sourceRoot is safe to sync into targetAppDir without losing
 * merged origin/main commits or downgrading an already-installed commit.
 */
export function evaluateDesktopSyncGuard({
  sourceRoot = ROOT_DIR,
  targetAppDir,
  force = false,
  env = process.env,
} = {}) {
  const srcRoot = path.resolve(String(sourceRoot || ROOT_DIR));
  const dstApp = path.resolve(String(targetAppDir || ""));
  const allowStale = Boolean(force) || isEnvFlagEnabled(env?.[ALLOW_STALE_DESKTOP_SYNC_ENV]);
  const sourceVersion = readPackageVersion(srcRoot);
  const warnings = [];
  const blockers = [];

  const metaState = readSyncMetadata(dstApp);
  if (metaState.exists && !metaState.valid) {
    warnings.push(`${metaState.error}; skipping installed-commit ancestry check.`);
  }
  const installedMeta = metaState.valid ? metaState.meta : null;

  const topLevelRes = runGit(srcRoot, ["rev-parse", "--show-toplevel"], { env });
  const insideRepoRoot =
    topLevelRes.ok &&
    topLevelRes.stdout &&
    resolveComparablePath(topLevelRes.stdout) === resolveComparablePath(srcRoot);
  const headRes = insideRepoRoot ? runGit(srcRoot, ["rev-parse", "--verify", "HEAD^{commit}"], { env }) : { ok: false };

  if (!insideRepoRoot || !headRes.ok || !headRes.stdout) {
    warnings.push(`Source directory is not a git worktree with a readable HEAD (${srcRoot}); skipping git ancestry guard.`);
    return {
      ok: true,
      blocked: false,
      overridden: false,
      inGitRepo: false,
      allowStale,
      commitSha: null,
      dirty: null,
      dirtyCount: 0,
      sourceVersion,
      installedMeta,
      blockers,
      warnings,
    };
  }

  const headSha = headRes.stdout;
  const headShort = headSha.slice(0, 7);

  const statusRes = runGit(srcRoot, ["status", "--porcelain"], { env });
  const dirtyLines = statusRes.ok && statusRes.stdout ? statusRes.stdout.split(/\r?\n/).filter(Boolean) : [];
  const dirty = statusRes.ok ? dirtyLines.length > 0 : null;
  const dirtyCount = dirtyLines.length;

  const originMainRes = runGit(srcRoot, ["rev-parse", "--verify", "refs/remotes/origin/main^{commit}"], { env });
  if (originMainRes.ok && originMainRes.stdout) {
    const originMainSha = originMainRes.stdout;
    const originMainShort = originMainSha.slice(0, 7);
    const ancRes = runGit(srcRoot, ["merge-base", "--is-ancestor", originMainSha, headSha], { env });
    if (!ancRes.ok) {
      const behindCount = countMissingCommits(srcRoot, headSha, originMainSha, env);
      blockers.push(
        `Source HEAD (${headShort}) is missing ${formatCommitWithCount(behindCount)} from origin/main (${originMainShort}). Refusing to overwrite ${dstApp} from a stale worktree. Rebase/merge origin/main first (run git fetch origin main if outdated), or override with --force / ${ALLOW_STALE_DESKTOP_SYNC_ENV}=1.`
      );
    }
  }

  const rawInstalledSha =
    typeof installedMeta?.commitSha === "string" ? installedMeta.commitSha.trim() : "";
  if (rawInstalledSha) {
    if (!GIT_SHA_RE.test(rawInstalledSha)) {
      warnings.push(
        `Installed ${SYNC_META_FILENAME} contains invalid commitSha "${rawInstalledSha}"; skipping installed-commit ancestry check.`
      );
    } else {
      const installedRes = runGit(srcRoot, ["rev-parse", "--verify", `${rawInstalledSha}^{commit}`], { env });
      if (!installedRes.ok || !installedRes.stdout) {
        warnings.push(
          `Installed commit ${rawInstalledSha.slice(0, 7)} is not resolvable in this git repository; unable to verify ancestry against installed build.`
        );
      } else {
        const installedSha = installedRes.stdout;
        const installedShort = installedSha.slice(0, 7);
        const ancRes = runGit(srcRoot, ["merge-base", "--is-ancestor", installedSha, headSha], { env });
        if (!ancRes.ok) {
          const dropCount = countMissingCommits(srcRoot, headSha, installedSha, env);
          const instVer =
            typeof installedMeta?.version === "string" && installedMeta.version.trim()
              ? ` v${installedMeta.version.trim()}`
              : "";
          const srcVer = sourceVersion ? ` v${sourceVersion}` : "";
          blockers.push(
            `Source HEAD (${headShort}${srcVer}) does not contain currently installed commit ${installedShort}${instVer} (${formatCommitWithCount(dropCount)} would be dropped). Refusing to downgrade ${dstApp}. Update your branch first, or override with --force / ${ALLOW_STALE_DESKTOP_SYNC_ENV}=1.`
          );
        }
      }
    }
  }

  if (dirty) {
    warnings.push(
      `Source worktree has uncommitted changes (${dirtyCount} path(s)); proceeding and recording dirty=true in ${SYNC_META_FILENAME}.`
    );
  }

  const overridden = blockers.length > 0 && allowStale;
  if (overridden) {
    for (const reason of blockers) {
      warnings.push(`Overriding anti-downgrade guard (--force / ${ALLOW_STALE_DESKTOP_SYNC_ENV}=1): ${reason}`);
    }
  }

  return {
    ok: blockers.length === 0 || allowStale,
    blocked: blockers.length > 0 && !allowStale,
    overridden,
    inGitRepo: true,
    allowStale,
    commitSha: headSha,
    dirty,
    dirtyCount,
    sourceVersion,
    installedMeta,
    blockers,
    warnings,
  };
}

function assertSafeTargetDir(targetAppDir) {
  const resolved = path.resolve(String(targetAppDir || ""));
  if (!resolved) {
    throw new Error("Target installed app directory could not be resolved.");
  }
  if (/\.local-mcp-stable/i.test(resolved)) {
    throw new Error(`Refusing to touch protected stable escape-hatch instance: ${resolved}`);
  }
  if (/\.local-mcp-cli-latest/i.test(resolved)) {
    throw new Error(`Refusing to touch protected CLI-latest instance: ${resolved}`);
  }
  if (!fs.existsSync(resolved)) {
    throw new Error(`Installed desktop app directory does not exist: ${resolved}`);
  }
  if (!fs.existsSync(path.join(resolved, "package.json"))) {
    throw new Error(`Target directory does not look like a LocalMCP resources/app folder: ${resolved}`);
  }
  return resolved;
}

function copyDirectoryClean(srcDir, dstDir) {
  fs.rmSync(dstDir, { recursive: true, force: true });
  fs.cpSync(srcDir, dstDir, { recursive: true });
}

/**
 * Synchronize all runtime code from a repo/worktree into an installed desktop resources/app
 * directory, then run full module-graph & renderer-dist integrity verification on the target.
 */
export function syncInstalledDesktopApp({
  sourceRoot = ROOT_DIR,
  targetAppDir = resolveDefaultInstalledAppDir(),
  verifyOnly = false,
  skipSourceVerify = false,
  force = false,
  env = process.env,
  warn = (msg) => console.warn(msg),
} = {}) {
  const srcRoot = path.resolve(sourceRoot);
  const dstApp = assertSafeTargetDir(targetAppDir);

  if (verifyOnly) {
    const targetCheck = verifyDesktopModuleGraph(dstApp, {
      checkBootGuard: true,
      checkReleaseBuilders: false,
      checkRendererDist: true,
      throwOnError: true,
      label: "installed-desktop",
    });
    return {
      ok: true,
      mode: "verify-only",
      targetAppDir: dstApp,
      checkedFiles: targetCheck.checkedFiles.length,
    };
  }

  const guard = evaluateDesktopSyncGuard({
    sourceRoot: srcRoot,
    targetAppDir: dstApp,
    force,
    env,
  });
  for (const w of guard.warnings) {
    if (typeof warn === "function") warn(`[desktop:sync] WARNING: ${w}`);
  }
  if (!guard.ok) {
    const details = guard.blockers.map((msg) => `  - ${msg}`).join("\n");
    throw new Error(`Anti-downgrade guard blocked sync:\n${details}`);
  }

  if (!skipSourceVerify) {
    verifyDesktopModuleGraph(srcRoot, {
      checkBootGuard: true,
      checkReleaseBuilders: false,
      checkRendererDist: true,
      throwOnError: true,
      label: "source-repo",
    });
  }

  const srcDesktopDir = path.join(srcRoot, "desktop");
  const dstDesktopDir = path.join(dstApp, "desktop");
  fs.mkdirSync(dstDesktopDir, { recursive: true });

  const syncedDesktopFiles = [];
  const srcDesktopFileNames = new Set();
  for (const ent of fs.readdirSync(srcDesktopDir, { withFileTypes: true })) {
    if (!ent.isFile()) continue;
    if (!ent.name.endsWith(".cjs") && ent.name !== "win-uninstall-cleanup.ps1") continue;
    srcDesktopFileNames.add(ent.name);
    fs.copyFileSync(path.join(srcDesktopDir, ent.name), path.join(dstDesktopDir, ent.name));
    syncedDesktopFiles.push(`desktop/${ent.name}`);
  }

  const removedStaleDesktopFiles = [];
  for (const ent of fs.readdirSync(dstDesktopDir, { withFileTypes: true })) {
    if (!ent.isFile()) continue;
    if (!ent.name.endsWith(".cjs")) continue;
    if (!srcDesktopFileNames.has(ent.name)) {
      fs.rmSync(path.join(dstDesktopDir, ent.name), { force: true });
      removedStaleDesktopFiles.push(`desktop/${ent.name}`);
    }
  }

  const srcRendererDist = path.join(srcDesktopDir, "renderer-dist");
  const dstRendererDist = path.join(dstDesktopDir, "renderer-dist");
  if (fs.existsSync(srcRendererDist)) {
    copyDirectoryClean(srcRendererDist, dstRendererDist);
  }

  const srcBackendDir = path.join(srcRoot, "src");
  const dstBackendDir = path.join(dstApp, "src");
  copyDirectoryClean(srcBackendDir, dstBackendDir);

  const srcSkillFile = path.join(srcRoot, "skills", "localmcp", "SKILL.md");
  const dstSkillFile = path.join(dstApp, "skills", "localmcp", "SKILL.md");
  if (fs.existsSync(srcSkillFile) && fs.existsSync(path.dirname(dstSkillFile))) {
    fs.copyFileSync(srcSkillFile, dstSkillFile);
  }

  const targetCheck = verifyDesktopModuleGraph(dstApp, {
    checkBootGuard: true,
    checkReleaseBuilders: false,
    checkRendererDist: true,
    throwOnError: true,
    label: "installed-desktop-post-sync",
  });

  const syncMeta = {
    commitSha: guard.commitSha,
    version: guard.sourceVersion,
    syncedAt: new Date().toISOString(),
    dirty: guard.dirty,
  };
  writeSyncMetadata(dstApp, syncMeta);

  return {
    ok: true,
    mode: "sync",
    sourceRoot: srcRoot,
    targetAppDir: dstApp,
    syncedDesktopFiles,
    removedStaleDesktopFiles,
    checkedFiles: targetCheck.checkedFiles.length,
    syncMeta,
    guardWarnings: guard.warnings,
    guardOverridden: guard.overridden,
  };
}

function restartInstalledDesktopApp(targetAppDir) {
  if (process.platform === "win32") {
    const exePath = path.resolve(targetAppDir, "..", "..", "LocalMCP.exe");
    if (!fs.existsSync(exePath)) {
      throw new Error(`LocalMCP.exe not found next to ${targetAppDir}`);
    }
    const taskName = `LocalMCP-SyncRelaunch-${Date.now()}`;
    const exeEscaped = exePath.replace(/'/g, "''");
    const psStop = [
      `$exe = '${exeEscaped}'`,
      `Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -ieq $exe } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`,
      `Start-Sleep -Milliseconds 1200`,
    ].join("; ");
    execFileSync(
      "powershell.exe",
      ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", psStop],
      { stdio: "inherit", windowsHide: true }
    );
    const xmlEscape = (s) =>
      String(s || "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
    const userDomain = process.env.USERDOMAIN ? `${process.env.USERDOMAIN}\\` : "";
    const currentUser = `${userDomain}${process.env.USERNAME || os.userInfo().username}`;
    const taskXml = [
      '<?xml version="1.0" encoding="UTF-16"?>',
      '<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">',
      "  <Principals>",
      '    <Principal id="Author">',
      `      <UserId>${xmlEscape(currentUser)}</UserId>`,
      "      <LogonType>InteractiveToken</LogonType>",
      "      <RunLevel>LeastPrivilege</RunLevel>",
      "    </Principal>",
      "  </Principals>",
      "  <Settings>",
      "    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>",
      "    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>",
      "    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>",
      "    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>",
      "    <Priority>5</Priority>",
      "  </Settings>",
      '  <Actions Context="Author">',
      "    <Exec>",
      `      <Command>${xmlEscape(exePath)}</Command>`,
      "      <Arguments>--show-window --reconnect-once</Arguments>",
      `      <WorkingDirectory>${xmlEscape(path.dirname(exePath))}</WorkingDirectory>`,
      "    </Exec>",
      "  </Actions>",
      "</Task>",
    ].join("\r\n");
    const xmlPath = path.join(os.tmpdir(), `${taskName}.xml`);
    fs.writeFileSync(xmlPath, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(taskXml, "utf16le")]));
    try {
      execFileSync("schtasks.exe", ["/Create", "/TN", taskName, "/XML", xmlPath, "/F"], {
        stdio: "ignore",
        windowsHide: true,
      });
      execFileSync("schtasks.exe", ["/Run", "/TN", taskName], { stdio: "ignore", windowsHide: true });
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2000);
    } finally {
      try {
        fs.rmSync(xmlPath, { force: true });
      } catch {}
      try {
        execFileSync("schtasks.exe", ["/Delete", "/TN", taskName, "/F"], { stdio: "ignore", windowsHide: true });
      } catch {}
    }
    return exePath;
  }
  if (process.platform === "darwin") {
    const appBundle = path.resolve(targetAppDir, "..", "..", "..");
    const procPattern = `${appBundle}/Contents/MacOS/LocalMCP`;
    try {
      execFileSync("pkill", ["-TERM", "-f", procPattern], { stdio: "ignore" });
    } catch {}
    const waitBuf = new Int32Array(new SharedArrayBuffer(4));
    for (let i = 0; i < 20; i += 1) {
      let alive = false;
      try {
        execFileSync("pgrep", ["-f", procPattern], { stdio: "ignore" });
        alive = true;
      } catch {}
      if (!alive) break;
      Atomics.wait(waitBuf, 0, 0, 400);
    }
    try {
      execFileSync("pgrep", ["-f", procPattern], { stdio: "ignore" });
      execFileSync("pkill", ["-KILL", "-f", procPattern], { stdio: "ignore" });
      Atomics.wait(waitBuf, 0, 0, 600);
    } catch {}
    execFileSync("open", ["-a", appBundle, "--args", "--show-window", "--reconnect-once"], { stdio: "ignore" });
    return appBundle;
  }
  throw new Error(`Unsupported restart platform: ${process.platform}`);
}

function parseCliArgs(argv, env = process.env) {
  const opts = {
    sourceRoot: ROOT_DIR,
    targetAppDir: resolveDefaultInstalledAppDir({ env }),
    verifyOnly: false,
    restart: false,
    force: isEnvFlagEnabled(env?.[ALLOW_STALE_DESKTOP_SYNC_ENV]),
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--verify-only") opts.verifyOnly = true;
    else if (arg === "--restart") opts.restart = true;
    else if (arg === "--force") opts.force = true;
    else if (arg === "--source" && argv[i + 1]) opts.sourceRoot = path.resolve(argv[++i]);
    else if (arg === "--target" && argv[i + 1]) opts.targetAppDir = path.resolve(argv[++i]);
  }
  return opts;
}

const isDirectCliEntry = (() => {
  if (!process.argv[1]) return false;
  const selfPath = fileURLToPath(import.meta.url);
  if (path.resolve(process.argv[1]) === selfPath) return true;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(selfPath);
  } catch {
    return false;
  }
})();

if (isDirectCliEntry) {
  try {
    const opts = parseCliArgs(process.argv.slice(2), process.env);
    const res = syncInstalledDesktopApp({
      sourceRoot: opts.sourceRoot,
      targetAppDir: opts.targetAppDir,
      verifyOnly: opts.verifyOnly,
      force: opts.force,
      env: process.env,
    });
    if (opts.verifyOnly) {
      console.log(`[desktop:sync] VERIFIED OK (${res.checkedFiles} modules) at ${res.targetAppDir}`);
    } else {
      console.log(
        `[desktop:sync] SYNCED & VERIFIED OK (${res.syncedDesktopFiles.length} desktop files, ${res.checkedFiles} graph modules) -> ${res.targetAppDir}`
      );
      if (opts.restart) {
        const target = restartInstalledDesktopApp(res.targetAppDir);
        console.log(`[desktop:sync] Relaunched desktop app: ${target}`);
      }
    }
  } catch (err) {
    console.error(`[desktop:sync] FAILED: ${err?.message || err}`);
    process.exit(1);
  }
}
