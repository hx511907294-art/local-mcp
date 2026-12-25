import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createAuthService } from "../../src/core/auth.js";
import { createRuntimeConfig } from "../../src/core/config.js";
import { createFilesystemTools } from "../../src/tools/filesystem.js";

test("assertPublicPath enforces sensitivePathGuard against canonicalized symlink and directory junction targets", (t) => {
  const base = mkdtempSync(path.join(os.tmpdir(), "lmcp-assert-pub-sym-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));

  const workspace = path.join(base, "workspace");
  const sshDir = path.join(workspace, ".ssh");
  mkdirSync(sshDir, { recursive: true });
  writeFileSync(path.join(sshDir, "notes.txt"), "SENSITIVE_SSH_DIR_CONTENT\n", "utf8");
  writeFileSync(path.join(sshDir, "id_rsa"), "PRIVATE_KEY_CONTENT\n", "utf8");
  writeFileSync(path.join(workspace, "safe.txt"), "SAFE_CONTENT\n", "utf8");

  // Directory junction / symlink with an innocent alias pointing to .ssh
  const dirLink = path.join(workspace, "docs-alias");
  symlinkSync(sshDir, dirLink, process.platform === "win32" ? "junction" : "dir");

  const config = createRuntimeConfig({
    cwd: workspace,
    env: {
      LOCALMCP_RUNTIME_DIR: path.join(base, "runtime"),
      LOCAL_CONTROL_ROOTS: workspace,
      ALLOW_WRITES: "0",
      ALLOW_SHELL: "0",
      ALLOW_UNSAFE_SHELL: "0",
      SENSITIVE_PATH_GUARD: "1",
    },
  });

  // Safe file inside workspace passes
  assert.doesNotThrow(() => config.assertPublicPath(path.join(workspace, "safe.txt")));

  // Innocent filename inside directory link pointing to .ssh must be blocked via canonicalized path
  assert.throws(
    () => config.assertPublicPath(path.join(dirLink, "notes.txt")),
    /Sensitive path blocked/
  );
  assert.throws(
    () => config.assertPublicPath(dirLink),
    /Sensitive path blocked/
  );

  // File symlink with innocent name pointing to .ssh/id_rsa (when platform permits file symlinks)
  const fileLink = path.join(workspace, "readme-alias.txt");
  let fileSymlinkCreated = false;
  try {
    symlinkSync(path.join(sshDir, "id_rsa"), fileLink);
    fileSymlinkCreated = true;
  } catch {
    fileSymlinkCreated = false;
  }
  if (fileSymlinkCreated) {
    assert.throws(
      () => config.assertPublicPath(fileLink),
      /Sensitive path blocked/
    );
  }
});

test("search_files blocks symlink escapes outside allowedRoots and sensitive targets while preserving in-root links", async (t) => {
  const base = mkdtempSync(path.join(os.tmpdir(), "lmcp-search-sym-guard-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));

  const workspace = path.join(base, "workspace");
  const subDir = path.join(workspace, "sub");
  const outside = path.join(base, "outside");
  const outsideSsh = path.join(outside, ".ssh");
  mkdirSync(subDir, { recursive: true });
  mkdirSync(outsideSsh, { recursive: true });

  writeFileSync(path.join(workspace, "normal.txt"), "NORMAL_WORKSPACE_TOKEN_111\n", "utf8");
  writeFileSync(path.join(subDir, "in-root.txt"), "IN_ROOT_TARGET_TOKEN_222\n", "utf8");
  writeFileSync(path.join(outside, "secret-outside.txt"), "LEAKED_OUTSIDE_ROOT_TOKEN_333\n", "utf8");
  writeFileSync(path.join(outsideSsh, "id_rsa"), "LEAKED_SSH_KEY_TOKEN_444\n", "utf8");

  // Directory junction / symlink targeting sensitive .ssh directory outside allowedRoots
  const sensitiveDirLink = path.join(workspace, "docs-ssh-link");
  symlinkSync(outsideSsh, sensitiveDirLink, process.platform === "win32" ? "junction" : "dir");
  // Directory junction / symlink escaping outside allowedRoots (must never be traversed for content/files)
  const outsideDirLink = path.join(workspace, "outside-dir-link");
  symlinkSync(outside, outsideDirLink, process.platform === "win32" ? "junction" : "dir");

  // File symlinks (skip gracefully only if unprivileged Windows refuses file symlinks)
  const outsideFileLink = path.join(workspace, "escape-file.txt");
  const sensitiveFileLink = path.join(workspace, "innocent-key.txt");
  const inRootFileLink = path.join(workspace, "in-root-link.txt");
  let fileSymlinksCreated = false;
  try {
    symlinkSync(path.join(outside, "secret-outside.txt"), outsideFileLink);
    symlinkSync(path.join(outsideSsh, "id_rsa"), sensitiveFileLink);
    symlinkSync(path.join(subDir, "in-root.txt"), inRootFileLink);
    fileSymlinksCreated = true;
  } catch {
    fileSymlinksCreated = false;
  }

  const config = createRuntimeConfig({
    cwd: workspace,
    env: {
      LOCALMCP_RUNTIME_DIR: path.join(base, "runtime"),
      LOCAL_CONTROL_ROOTS: workspace,
      ALLOW_WRITES: "0",
      ALLOW_SHELL: "0",
      ALLOW_UNSAFE_SHELL: "0",
      SENSITIVE_PATH_GUARD: "1",
    },
  });
  const auth = createAuthService({ config });
  const tools = createFilesystemTools({ config, auth });
  const searchTool = tools.find((tool) => tool.name === "search_files");
  const listTool = tools.find((tool) => tool.name === "list_directory");
  const authContext = { kind: "local", scope: "local.control" };

  // 1. Filename search (walk path via sortBy: "mtime") must not expose sensitive directory junctions,
  //    files inside escaping directory junctions, or escaping/sensitive file symlinks
  const nameRes = await searchTool.handler(
    { path: workspace, pattern: "*", sortBy: "mtime" },
    { authContext }
  );
  const matchedPaths = (nameRes.structuredContent?.matches || []).map((m) => m.path);
  assert.ok(matchedPaths.includes("normal.txt"), "normal file inside root must be returned");
  assert.equal(
    matchedPaths.includes("docs-ssh-link"),
    false,
    "directory symlink/junction targeting sensitive .ssh must not appear in search_files"
  );
  assert.equal(
    matchedPaths.some((p) => p.includes("secret-outside.txt") || p.includes("id_rsa")),
    false,
    "search_files must never traverse into escaping directory symlinks"
  );
  if (fileSymlinksCreated) {
    assert.equal(
      matchedPaths.includes("escape-file.txt"),
      false,
      "file symlink escaping allowedRoots must not appear in search_files"
    );
    assert.equal(
      matchedPaths.includes("innocent-key.txt"),
      false,
      "file symlink targeting .ssh/id_rsa must not appear in search_files"
    );
    assert.ok(
      matchedPaths.includes("in-root-link.txt"),
      "safe symlink targeting a file inside allowedRoots should still be searchable"
    );
  }

  // 2. Content search (walk path via sortBy: "mtime") must NEVER leak outside-root or sensitive file contents
  const outsideContentRes = await searchTool.handler(
    { path: workspace, content: "LEAKED_OUTSIDE_ROOT_TOKEN_333", sortBy: "mtime" },
    { authContext }
  );
  assert.equal((outsideContentRes.structuredContent?.matches || []).length, 0);

  const sensitiveContentRes = await searchTool.handler(
    { path: workspace, content: "LEAKED_SSH_KEY_TOKEN_444", sortBy: "mtime" },
    { authContext }
  );
  assert.equal((sensitiveContentRes.structuredContent?.matches || []).length, 0);

  // 3. Normal in-root content search continues to work
  const normalContentRes = await searchTool.handler(
    { path: workspace, content: "NORMAL_WORKSPACE_TOKEN_111", sortBy: "mtime" },
    { authContext }
  );
  assert.equal((normalContentRes.structuredContent?.matches || []).length, 1);
  assert.equal(normalContentRes.structuredContent.matches[0].path, "normal.txt");

  // 4. list_directory hides sensitive symlink targets via canonicalized assertPublicPath
  const listRes = await listTool.handler({ path: workspace, depth: 1 }, { authContext });
  const listedNames = (listRes.structuredContent?.entries || []).map((e) => e.name);
  assert.ok(listedNames.includes("normal.txt"));
  if (fileSymlinksCreated) {
    assert.equal(
      listedNames.includes("innocent-key.txt"),
      false,
      "list_directory must hide symlink targeting sensitive .ssh/id_rsa"
    );
  }
});
