import { randomBytes } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { resolveBotDataDir } from "../bots/catalog.js";

export const TEMP_SESSION_PROJECT_KEY = "__temp_sessions__";
export const TEMP_SESSION_SENTINEL = "__temp_session__";

function stripVerbatimPrefix(inputPath) {
  const s = String(inputPath || "").trim();
  if (!s) return "";
  if (/^\\\\\?\\UNC\\/i.test(s)) return `\\\\${s.slice(8)}`;
  if (/^\\\\\?\\/.test(s)) return s.slice(4);
  return s;
}

function normalizeForCompare(targetPath) {
  const abs = stripVerbatimPrefix(path.resolve(String(targetPath || "").trim()));
  const clean = abs.replaceAll("\\", "/").replace(/\/+$/, "");
  if (!clean) return "/";
  return process.platform === "win32" ? clean.toLowerCase() : clean;
}

function isInsideNormalized(rootNorm, targetNorm) {
  if (!rootNorm || !targetNorm) return false;
  if (targetNorm === rootNorm) return true;
  const prefix = rootNorm.endsWith("/") ? rootNorm : `${rootNorm}/`;
  return targetNorm.startsWith(prefix);
}

function isOutsideRootsError(err) {
  const msg = String(err?.message || "");
  return /outside LOCAL_CONTROL_ROOTS/i.test(msg);
}

function formatLocalYyyyMmDd(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  const y = String(d.getFullYear());
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}${m}${day}`;
}

function resolveRealPathBestEffort(targetPath) {
  const abs = stripVerbatimPrefix(path.resolve(String(targetPath || "").trim()));
  try {
    if (existsSync(abs)) {
      return stripVerbatimPrefix(realpathSync.native?.(abs) || realpathSync(abs));
    }
    let probe = abs;
    while (!existsSync(probe)) {
      const parent = path.dirname(probe);
      if (parent === probe) break;
      probe = parent;
    }
    const realBase = stripVerbatimPrefix(realpathSync.native?.(probe) || realpathSync(probe));
    return stripVerbatimPrefix(path.join(realBase, path.relative(probe, abs)));
  } catch {
    return abs;
  }
}

export function resolveTempSessionsRoot({
  botDataDir = "",
  config = null,
  homeDir = "",
  env = process.env,
} = {}) {
  const dataDir = resolveBotDataDir({ botDataDir, config, homeDir, env });
  return stripVerbatimPrefix(path.resolve(dataDir, "sessions"));
}

function resolveTempRootCandidates(opts = {}) {
  const rawRoot = resolveTempSessionsRoot(opts);
  const dataDir = path.dirname(rawRoot);
  const realDataDir = resolveRealPathBestEffort(dataDir);
  const realRootFromDataDir = stripVerbatimPrefix(path.join(realDataDir, path.basename(rawRoot)));
  const norms = new Set([normalizeForCompare(rawRoot), normalizeForCompare(realRootFromDataDir)]);
  return { rawRoot, dataDir, realDataDir, realRootFromDataDir, norms };
}

export function isTempSessionsRootOrChild(candidatePath, opts = {}) {
  const raw = stripVerbatimPrefix(candidatePath);
  if (!raw || raw.includes("\0")) return false;
  const { norms } = resolveTempRootCandidates(opts);
  const candNorm = normalizeForCompare(raw);
  for (const rootNorm of norms) {
    if (isInsideNormalized(rootNorm, candNorm)) return true;
  }
  if (existsSync(raw)) {
    const realCandNorm = normalizeForCompare(resolveRealPathBestEffort(raw));
    for (const rootNorm of norms) {
      if (isInsideNormalized(rootNorm, realCandNorm)) return true;
    }
  }
  return false;
}

export function isTempSessionSentinel(value) {
  const clean = String(value || "").trim();
  return clean === TEMP_SESSION_SENTINEL || clean === TEMP_SESSION_PROJECT_KEY;
}

function assertNoSymlinkBetween(rootPath, absTarget) {
  const rel = path.relative(rootPath, absTarget);
  if (rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new Error("Temp session path escapes sessions root.");
  }
  if (existsSync(rootPath)) {
    const rootStat = lstatSync(rootPath);
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
      throw new Error("Temp sessions root cannot be a symlink or non-directory.");
    }
  }
  if (!rel) return;
  const segments = rel.split(path.sep).filter(Boolean);
  let cur = rootPath;
  for (const seg of segments) {
    if (seg === "..") {
      throw new Error("Temp session path traversal is not allowed.");
    }
    cur = path.join(cur, seg);
    if (!existsSync(cur)) break;
    const st = lstatSync(cur);
    if (st.isSymbolicLink()) {
      throw new Error("Symlinks inside temp sessions directory are not allowed.");
    }
  }
}

export function resolveAllowedTempSessionPath(
  candidatePath,
  {
    mustExist = true,
    allowRoot = false,
    botDataDir = "",
    config = null,
    homeDir = "",
    env = process.env,
  } = {}
) {
  const raw = String(candidatePath || "").trim();
  if (!raw || raw.includes("\0")) {
    throw new Error("Invalid temp session path.");
  }
  const clean = stripVerbatimPrefix(raw);
  const { rawRoot, realDataDir, realRootFromDataDir, norms } = resolveTempRootCandidates({
    botDataDir,
    config,
    homeDir,
    env,
  });

  if (existsSync(rawRoot)) {
    const rootLstat = lstatSync(rawRoot);
    if (rootLstat.isSymbolicLink() || !rootLstat.isDirectory()) {
      throw new Error("Temp sessions root cannot be a symlink or non-directory.");
    }
  }

  const absCandidate = stripVerbatimPrefix(path.resolve(clean));
  const candNorm = normalizeForCompare(absCandidate);
  let matchedRoot = "";
  for (const rootNorm of norms) {
    if (isInsideNormalized(rootNorm, candNorm)) {
      matchedRoot = rootNorm === normalizeForCompare(rawRoot) ? rawRoot : realRootFromDataDir;
      break;
    }
  }
  if (!matchedRoot) {
    throw new Error("Path is outside temp sessions root.");
  }

  assertNoSymlinkBetween(matchedRoot, absCandidate);

  const realRootNorm = normalizeForCompare(realRootFromDataDir);
  if (existsSync(rawRoot)) {
    const actualRealRoot = stripVerbatimPrefix(realpathSync.native?.(rawRoot) || realpathSync(rawRoot));
    if (normalizeForCompare(path.dirname(actualRealRoot)) !== normalizeForCompare(realDataDir)) {
      throw new Error("Temp sessions root escapes data directory.");
    }
    if (normalizeForCompare(actualRealRoot) !== realRootNorm) {
      throw new Error("Temp sessions root canonical path mismatch.");
    }
  }

  let finalReal = "";
  if (mustExist) {
    if (!existsSync(absCandidate)) {
      throw new Error("Temp session path does not exist.");
    }
    finalReal = stripVerbatimPrefix(realpathSync.native?.(absCandidate) || realpathSync(absCandidate));
  } else {
    finalReal = resolveRealPathBestEffort(absCandidate);
  }

  const finalNorm = normalizeForCompare(finalReal);
  if (!isInsideNormalized(realRootNorm, finalNorm)) {
    throw new Error("Temp session path escapes sessions root.");
  }
  if (!allowRoot && finalNorm === realRootNorm) {
    throw new Error("Temp sessions root directory itself is not permitted.");
  }
  return finalReal;
}

export function tryResolveTempSessionRelativePath(
  candidatePath,
  {
    botDataDir = "",
    config = null,
    homeDir = "",
    env = process.env,
  } = {}
) {
  try {
    const verified = resolveAllowedTempSessionPath(candidatePath, {
      mustExist: false,
      allowRoot: false,
      botDataDir,
      config,
      homeDir,
      env,
    });
    const { realRootFromDataDir } = resolveTempRootCandidates({
      botDataDir,
      config,
      homeDir,
      env,
    });
    const rel = path.relative(realRootFromDataDir, verified);
    if (!rel || rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
      return "";
    }
    return rel;
  } catch {
    return "";
  }
}

export async function resolveAllowedWorkspaceOrTempPath(
  config,
  inputPath,
  {
    mustExist = true,
    accessMode = "write",
    allowTempRoot = false,
    botDataDir = "",
    homeDir = "",
    env = process.env,
  } = {}
) {
  try {
    return await config.resolveAllowedPath(inputPath, { mustExist, accessMode, homeDir });
  } catch (err) {
    if (!isOutsideRootsError(err)) {
      throw err;
    }
    let verified;
    try {
      verified = resolveAllowedTempSessionPath(inputPath, {
        mustExist,
        allowRoot: allowTempRoot,
        botDataDir,
        config,
        homeDir,
        env,
      });
    } catch (tempErr) {
      if (/outside temp sessions root/i.test(String(tempErr?.message || ""))) {
        throw err;
      }
      throw tempErr;
    }
    if (typeof config?.assertPublicPath === "function") {
      config.assertPublicPath(verified, { homeDir });
    }
    return verified;
  }
}

export function createTempSessionDir({
  now = new Date(),
  botDataDir = "",
  config = null,
  homeDir = "",
  env = process.env,
} = {}) {
  const tempRoot = resolveTempSessionsRoot({ botDataDir, config, homeDir, env });
  mkdirSync(tempRoot, { recursive: true });
  const rootLstat = lstatSync(tempRoot);
  if (rootLstat.isSymbolicLink() || !rootLstat.isDirectory()) {
    throw new Error("Temp sessions root cannot be a symlink or non-directory.");
  }
  const dateStamp = formatLocalYyyyMmDd(now);
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const shortId = randomBytes(4).toString("hex");
    const dirName = `tmp-${dateStamp}-${shortId}`;
    const candidate = path.join(tempRoot, dirName);
    try {
      mkdirSync(candidate, { recursive: false });
      const verified = resolveAllowedTempSessionPath(candidate, {
        mustExist: true,
        allowRoot: false,
        botDataDir,
        config,
        homeDir,
        env,
      });
      if (typeof config?.assertPublicPath === "function") {
        config.assertPublicPath(verified, { homeDir });
      }
      return verified;
    } catch (err) {
      if (err?.code === "EEXIST") continue;
      throw err;
    }
  }
  throw new Error("Failed to allocate unique temp session directory.");
}
