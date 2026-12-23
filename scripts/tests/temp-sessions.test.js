import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createRuntimeConfig } from "../../src/core/config.js";
import { createSessionController } from "../../src/ui/sessions/controller.js";
import { resolveWorkspaceOrSessionMediaPath } from "../../src/ui/media-preview.js";
import {
  createTempSessionDir,
  isTempSessionsRootOrChild,
  resolveAllowedTempSessionPath,
  resolveAllowedWorkspaceOrTempPath,
  resolveTempSessionsRoot,
  TEMP_SESSION_PROJECT_KEY,
  TEMP_SESSION_SENTINEL,
} from "../../src/core/temp-sessions.js";
import { isNoiseProjectPath, resolveSessionProjectMeta } from "../../src/agents/project-grouping.js";
import { annotateSessionsWithProjects, paginateSessionsIndex } from "../../src/ui/session-index.js";
import { UI_LOCALES } from "../../src/ui/copy.js";
import { openUiDb } from "../../src/ui/ui-db.js";

async function withTempWorkspace(fn) {
  const base = mkdtempSync(path.join(os.tmpdir(), "lmcp-temp-sess-"));
  try {
    return await fn(base);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

test("resolveTempSessionsRoot reuses resolveBotDataDir precedence", () => {
  const homeDir = path.join(os.tmpdir(), "fake-home-lmcp");
  assert.equal(
    resolveTempSessionsRoot({ homeDir, env: {} }),
    path.resolve(homeDir, ".local-mcp", "sessions")
  );
  const customDir = path.join(os.tmpdir(), "custom-lmcp-data");
  assert.equal(
    resolveTempSessionsRoot({ homeDir, env: { LOCAL_MCP_DATA_DIR: customDir } }),
    path.resolve(customDir, "sessions")
  );
  const configDir = path.join(os.tmpdir(), "desktop-lmcp-data");
  const mockConfig = {
    state: {
      envFilePath: path.join(configDir, ".mcp-artifacts", "quick-session.env"),
    },
  };
  assert.equal(
    resolveTempSessionsRoot({ homeDir, env: {}, config: mockConfig }),
    path.resolve(configDir, "sessions")
  );
});

test("temp sessions security boundary allows only non-symlink children inside <dataDir>/sessions", async () => {
  await withTempWorkspace(async (base) => {
    const allowedRoot = path.join(base, "allowed-projects");
    const dataDir = path.join(base, "data");
    const outsideDir = path.join(base, "outside");
    mkdirSync(allowedRoot, { recursive: true });
    mkdirSync(dataDir, { recursive: true });
    mkdirSync(outsideDir, { recursive: true });
    mkdirSync(path.join(dataDir, "bots"), { recursive: true });
    mkdirSync(path.join(dataDir, "profiles"), { recursive: true });
    mkdirSync(path.join(dataDir, "logs"), { recursive: true });
    writeFileSync(path.join(dataDir, "ui-cache.sqlite"), "secret-db");
    writeFileSync(path.join(dataDir, "bots", "token.json"), "{}");
    writeFileSync(path.join(outsideDir, "secret.txt"), "top-secret");

    const env = {
      LOCAL_MCP_DATA_DIR: dataDir,
      LOCAL_CONTROL_ROOTS: allowedRoot,
      ALLOW_WRITES: "true",
    };
    const config = createRuntimeConfig({ cwd: allowedRoot, env });

    const createdDir = createTempSessionDir({ config, env, now: new Date(2026, 11, 24) });
    assert.match(path.basename(createdDir), /^tmp-20261224-[0-9a-f]{8}$/);
    assert.ok(existsSync(createdDir));
    const sessionFile = path.join(createdDir, "note.txt");
    writeFileSync(sessionFile, "hello temp");

    // Controlled built-in root allows temp session subdir & files even though outside LOCAL_CONTROL_ROOTS
    const resolvedDir = await resolveAllowedWorkspaceOrTempPath(config, createdDir, {
      mustExist: true,
      accessMode: "write",
      env,
    });
    assert.equal(resolvedDir, createdDir);
    const resolvedFile = await resolveAllowedWorkspaceOrTempPath(config, sessionFile, {
      mustExist: true,
      accessMode: "read",
      env,
    });
    assert.equal(resolvedFile, sessionFile);

    // Media preview helper also reuses the controlled temp sessions root
    const previewFile = await resolveWorkspaceOrSessionMediaPath(config, "note.txt", {
      cwd: createdDir,
      homeDir: base,
    });
    assert.equal(previewFile, sessionFile);

    // Root itself is rejected by default
    const tempRoot = resolveTempSessionsRoot({ config, env });
    await assert.rejects(
      () => resolveAllowedWorkspaceOrTempPath(config, tempRoot, { mustExist: true, accessMode: "write", env }),
      /root directory itself is not permitted/i
    );

    // Outside path preserves original outside LOCAL_CONTROL_ROOTS error for OUTSIDE_ROOTS mapping
    await assert.rejects(
      () =>
        resolveAllowedWorkspaceOrTempPath(config, path.join(outsideDir, "secret.txt"), {
          mustExist: true,
          accessMode: "read",
          env,
        }),
      /outside LOCAL_CONTROL_ROOTS/i
    );

    // Sibling private dirs and db files remain strictly blocked
    for (const forbidden of [
      dataDir,
      path.join(dataDir, "bots"),
      path.join(dataDir, "bots", "token.json"),
      path.join(dataDir, "profiles"),
      path.join(dataDir, "logs"),
      path.join(dataDir, "ui-cache.sqlite"),
      path.join(outsideDir, "secret.txt"),
    ]) {
      await assert.rejects(() =>
        resolveAllowedWorkspaceOrTempPath(config, forbidden, { mustExist: true, accessMode: "read", env })
      );
    }

    // Traversal escaping sessions root is blocked
    const traversal = path.join(createdDir, "..", "..", "bots", "token.json");
    await assert.rejects(() =>
      resolveAllowedWorkspaceOrTempPath(config, traversal, { mustExist: true, accessMode: "read", env })
    );

    // .env inside temp session is still blocked by assertPublicPath
    const envFile = path.join(createdDir, ".env");
    writeFileSync(envFile, "SECRET=1");
    await assert.rejects(
      () => resolveAllowedWorkspaceOrTempPath(config, envFile, { mustExist: true, accessMode: "read", env }),
      /Private runtime path/i
    );

    // Symlink/junction escaping temp sessions dir is rejected
    const escapeLink = path.join(createdDir, "escape");
    const linkType = process.platform === "win32" ? "junction" : "dir";
    symlinkSync(outsideDir, escapeLink, linkType);
    assert.throws(
      () => resolveAllowedTempSessionPath(path.join(escapeLink, "secret.txt"), { mustExist: true, config, env }),
      /symlink/i
    );
  });
});

test("temp sessions merge into one unified project group in memory index and ui-db", async () => {
  await withTempWorkspace((base) => {
    const dataDir = path.join(base, "data");
    const prevEnv = process.env.LOCAL_MCP_DATA_DIR;
    process.env.LOCAL_MCP_DATA_DIR = dataDir;
    try {
      const s1Dir = createTempSessionDir({ env: process.env, now: new Date(2026, 11, 24) });
      const s2Dir = createTempSessionDir({ env: process.env, now: new Date(2026, 11, 24) });
      const repoDir = path.join(base, "my-repo");
      mkdirSync(repoDir, { recursive: true });

      assert.equal(isTempSessionsRootOrChild(s1Dir), true);
      assert.equal(isNoiseProjectPath(s1Dir), true);
      assert.equal(isNoiseProjectPath(repoDir), false);

      const m1 = resolveSessionProjectMeta(s1Dir);
      assert.equal(m1.projectKey, TEMP_SESSION_PROJECT_KEY);
      assert.equal(m1.isTempSessions, true);
      assert.equal(m1.isNoise, false);

      const sessions = [
        { id: "codex:1", engine: "codex", cwd: s1Dir, title: "Temp One", status: "ready", mtimeMs: Date.now() },
        { id: "codex:2", engine: "codex", cwd: s2Dir, title: "Temp Two", status: "ready", mtimeMs: Date.now() - 1000 },
        { id: "codex:3", engine: "codex", cwd: repoDir, title: "Repo Chat", status: "ready", mtimeMs: Date.now() - 2000 },
      ];
      const projects = [{ id: "repo", name: "my-repo", path: repoDir, inAllowedRoots: true }];

      const paged = paginateSessionsIndex(sessions, projects, { view: "projects" });
      const tempGroups = paged.stats.projectGroups.filter((g) => g.key === TEMP_SESSION_PROJECT_KEY);
      assert.equal(tempGroups.length, 1);
      assert.equal(tempGroups[0].isTempSessions, true);
      assert.equal(tempGroups[0].totalCount, 2);

      const onlyTemp = paginateSessionsIndex(sessions, projects, { projectFilter: TEMP_SESSION_PROJECT_KEY });
      assert.equal(onlyTemp.sessions.length, 2);
      assert.deepEqual(onlyTemp.sessions.map((s) => s.id).sort(), ["codex:1", "codex:2"]);

      const dbPath = path.join(base, "ui-cache.sqlite");
      const db = openUiDb(dbPath);
      try {
        const annotated = annotateSessionsWithProjects(sessions, projects);
        db.upsertSessions(annotated);
        const dbPaged = db.querySessions(projects, { view: "projects" });
        const dbTempGroups = dbPaged.stats.projectGroups.filter((g) => g.key === TEMP_SESSION_PROJECT_KEY);
        assert.equal(dbTempGroups.length, 1);
        assert.equal(dbTempGroups[0].isTempSessions, true);
        assert.equal(dbTempGroups[0].totalCount, 2);

        const dbOnlyTemp = db.querySessions(projects, { projectFilter: TEMP_SESSION_PROJECT_KEY });
        assert.equal(dbOnlyTemp.sessions.length, 2);
      } finally {
        db.close();
      }
    } finally {
      if (prevEnv === undefined) delete process.env.LOCAL_MCP_DATA_DIR;
      else process.env.LOCAL_MCP_DATA_DIR = prevEnv;
    }
  });
});

test("createNewSession creates tmp-YYYYMMDD-<hex> only on submit when tempSession=true or sentinel cwd", async () => {
  await withTempWorkspace(async (base) => {
    const allowedRoot = path.join(base, "allowed");
    const dataDir = path.join(base, "data");
    mkdirSync(allowedRoot, { recursive: true });
    mkdirSync(dataDir, { recursive: true });
    const env = { LOCAL_MCP_DATA_DIR: dataDir, LOCAL_CONTROL_ROOTS: allowedRoot, ALLOW_AGENTS: "true" };
    const config = createRuntimeConfig({ cwd: allowedRoot, env });
    config.state.allowAgents = true;
    const dispatched = [];
    const ctl = createSessionController({
      config,
      homeDir: base,
      env,
      agentHub: {
        probeEngines: () => [{ engine: "codex", available: true }],
        listRegistered: () => [],
        dispatchTask: async (args) => {
          dispatched.push(args);
          return { task: { taskId: "t1", engine: args.engine, sessionId: "s1", cwd: args.cwd, status: "running" } };
        },
      },
      uiDbPath: path.join(base, "ui.sqlite"),
    });
    const sessionsRoot = resolveTempSessionsRoot({ config, env });
    assert.equal(existsSync(sessionsRoot), false);

    try {
      const res1 = await ctl.createNewSession({ engine: "codex", prompt: "hello temp", tempSession: true });
      assert.equal(res1.ok, true);
      assert.match(path.basename(dispatched[0].cwd), /^tmp-\d{8}-[0-9a-f]{8}$/);
      assert.equal(path.dirname(dispatched[0].cwd), realpathSync.native?.(sessionsRoot) || realpathSync(sessionsRoot));
      assert.ok(existsSync(dispatched[0].cwd));

      const res2 = await ctl.createNewSession({ engine: "codex", prompt: "hello sentinel", cwd: TEMP_SESSION_SENTINEL });
      assert.equal(res2.ok, true);
      assert.match(path.basename(dispatched[1].cwd), /^tmp-\d{8}-[0-9a-f]{8}$/);
      assert.notEqual(dispatched[1].cwd, dispatched[0].cwd);
    } finally {
      ctl.close?.();
    }
  });
});

test("frontend resolveCreateModalDefaults and getCreateProjectOptions default to temp session and filter drive roots", () => {
  const appSource = readFileSync(path.resolve("src/ui/public/app.js"), "utf8");
  const extractFn = (name) => {
    const start = appSource.indexOf(`function ${name}(`);
    assert.ok(start >= 0, `Missing function ${name}`);
    let parenDepth = 0;
    let i = appSource.indexOf("(", start);
    for (; i < appSource.length; i += 1) {
      if (appSource[i] === "(") parenDepth += 1;
      else if (appSource[i] === ")") {
        parenDepth -= 1;
        if (parenDepth === 0) break;
      }
    }
    let depth = 0;
    i = appSource.indexOf("{", i);
    for (; i < appSource.length; i += 1) {
      if (appSource[i] === "{") depth += 1;
      else if (appSource[i] === "}") {
        depth -= 1;
        if (depth === 0) return appSource.slice(start, i + 1);
      }
    }
    throw new Error(`Unclosed function ${name}`);
  };

  const snippet = [
    `const TEMP_SESSION_SENTINEL = ${JSON.stringify(TEMP_SESSION_SENTINEL)};`,
    `const TEMP_SESSION_PROJECT_KEY = ${JSON.stringify(TEMP_SESSION_PROJECT_KEY)};`,
    extractFn("isBareDriveRootPath"),
    extractFn("isTempSessionSentinelPath"),
    extractFn("resolveCreateModalDefaults"),
    extractFn("getCreateProjectOptions"),
  ].join("\n\n");

  const state = {
    createDeviceId: "dev_self",
    createEngine: "",
    createCwd: "C:\\stale-project",
    createTempSession: false,
    engines: [{ engine: "codex", available: true }],
    projects: [
      { projectKey: "root", name: "C:\\", rawPath: "C:\\", path: "C:\\", inAllowedRoots: true },
      { projectKey: "proj1", name: "local-mcp", rawPath: "C:\\Users\\demo\\local-mcp", path: "C:\\Users\\demo\\local-mcp", inAllowedRoots: true },
    ],
    allowedRoots: ["C:\\", "D:\\"],
    tempSessionsRoot: "C:\\Users\\demo\\.local-mcp\\sessions",
    engineFilters: ["all"],
    projectFilters: ["all"],
    activeDetail: { engine: "codex", cwd: "C:\\" },
  };

  const load = new Function(
    "state",
    "hostUiDeviceId",
    "getDeviceContext",
    "isRemoteDeviceId",
    "isAllEnginesSelected",
    "isAllProjectsSelected",
    "parseDeviceProjectKey",
    "syncCreateModelSelection",
    "wbCopy",
    "shortPath",
    `${snippet}; return { resolveCreateModalDefaults, getCreateProjectOptions };`
  );

  const ui = load(
    state,
    () => "dev_self",
    () => null,
    () => false,
    () => state.engineFilters[0] === "all",
    () => state.projectFilters[0] === "all",
    (k) => ({ deviceId: "", rawKey: k }),
    () => {},
    () => ({ tempSessionsProject: "临时会话" }),
    (p) => p
  );

  // 1. Global new session with no explicit project and no project filter -> ALWAYS temp session
  ui.resolveCreateModalDefaults("");
  assert.equal(state.createTempSession, true);
  assert.equal(state.createCwd, "");

  // 2. Explicit project '+' button -> uses that project
  ui.resolveCreateModalDefaults("C:\\Users\\demo\\local-mcp");
  assert.equal(state.createTempSession, false);
  assert.equal(state.createCwd, "C:\\Users\\demo\\local-mcp");

  // 3. Explicit sidebar project filter -> uses filtered project
  state.projectFilters = ["proj1"];
  ui.resolveCreateModalDefaults("");
  assert.equal(state.createTempSession, false);
  assert.equal(state.createCwd, "C:\\Users\\demo\\local-mcp");

  // 4. Explicit sidebar filter pointing to bare drive root -> falls back to temp session
  state.projectFilters = ["C:\\"];
  ui.resolveCreateModalDefaults("");
  assert.equal(state.createTempSession, true);
  assert.equal(state.createCwd, "");

  // 5. getCreateProjectOptions prepends Temp Sessions and strips bare drive roots
  const opts = ui.getCreateProjectOptions();
  assert.equal(opts[0].isTemp, true);
  assert.equal(opts[0].path, TEMP_SESSION_SENTINEL);
  assert.equal(opts[0].name, "临时会话");
  assert.ok(opts.every((o) => o.path !== "C:\\" && o.path !== "D:\\" && o.path !== "/"));
  assert.equal(opts.filter((o) => o.path === "C:\\Users\\demo\\local-mcp").length, 1);
});

test("sensitivePathGuard allows clean files in ~/.local-mcp/sessions/* and desktop AppData sessions while blocking secrets and sibling dirs", async () => {
  await withTempWorkspace(async (base) => {
    const fakeHome = path.join(base, "home");
    const allowedRoot = path.join(base, "repo");
    const cliDataDir = path.join(fakeHome, ".local-mcp");
    const winDesktopDataDir = path.join(fakeHome, "AppData", "Roaming", "local-mcp");
    mkdirSync(allowedRoot, { recursive: true });
    mkdirSync(path.join(cliDataDir, "bots"), { recursive: true });
    mkdirSync(winDesktopDataDir, { recursive: true });
    writeFileSync(path.join(cliDataDir, "cli.json"), "{}");
    writeFileSync(path.join(cliDataDir, "bots", "secret.json"), "{}");
    writeFileSync(path.join(winDesktopDataDir, "desktop-settings.json"), "{}");

    // 1. CLI ~/.local-mcp/sessions/*
    const cliEnv = { LOCAL_MCP_DATA_DIR: cliDataDir, LOCAL_CONTROL_ROOTS: allowedRoot, ALLOW_WRITES: "true" };
    const cliConfig = createRuntimeConfig({ cwd: allowedRoot, env: cliEnv });
    cliConfig.state.sensitivePathGuard = true;
    const cliTempDir = createTempSessionDir({ config: cliConfig, env: cliEnv, now: new Date(2026, 11, 24) });
    const cliNormalFile = path.join(cliTempDir, "note.md");
    writeFileSync(cliNormalFile, "# ok");

    assert.equal(
      await resolveAllowedWorkspaceOrTempPath(cliConfig, cliTempDir, { mustExist: true, accessMode: "write", env: cliEnv }),
      cliTempDir
    );
    assert.equal(
      await resolveAllowedWorkspaceOrTempPath(cliConfig, cliNormalFile, { mustExist: true, accessMode: "read", env: cliEnv }),
      cliNormalFile
    );

    // Nested secrets inside temp session remain blocked
    const sshDir = path.join(cliTempDir, ".ssh");
    mkdirSync(sshDir, { recursive: true });
    writeFileSync(path.join(sshDir, "config"), "Host *");
    writeFileSync(path.join(cliTempDir, "id_rsa"), "PRIVATE");
    writeFileSync(path.join(cliTempDir, "cert.pem"), "PEM");
    writeFileSync(path.join(cliTempDir, ".env"), "KEY=1");
    for (const bad of [
      path.join(sshDir, "config"),
      path.join(cliTempDir, "id_rsa"),
      path.join(cliTempDir, "cert.pem"),
      path.join(cliTempDir, ".env"),
      path.join(cliDataDir, "cli.json"),
      path.join(cliDataDir, "bots", "secret.json"),
    ]) {
      await assert.rejects(() =>
        resolveAllowedWorkspaceOrTempPath(cliConfig, bad, { mustExist: true, accessMode: "read", env: cliEnv })
      );
    }

    // 2. Desktop AppData/Roaming/local-mcp/sessions/*
    const deskEnv = { LOCAL_MCP_DATA_DIR: winDesktopDataDir, LOCAL_CONTROL_ROOTS: allowedRoot, ALLOW_WRITES: "true" };
    const deskConfig = createRuntimeConfig({ cwd: allowedRoot, env: deskEnv });
    deskConfig.state.sensitivePathGuard = true;
    const deskTempDir = createTempSessionDir({ config: deskConfig, env: deskEnv, now: new Date(2026, 11, 24) });
    assert.equal(
      await resolveAllowedWorkspaceOrTempPath(deskConfig, deskTempDir, { mustExist: true, accessMode: "write", env: deskEnv }),
      deskTempDir
    );
    await assert.rejects(() =>
      resolveAllowedWorkspaceOrTempPath(deskConfig, path.join(winDesktopDataDir, "desktop-settings.json"), {
        mustExist: true,
        accessMode: "read",
        env: deskEnv,
      })
    );
  });
});

test("tempSessionsProject copy key exists across all 9 locales", () => {
  for (const [locale, bundle] of Object.entries(UI_LOCALES)) {
    const val = bundle?.workbench?.tempSessionsProject;
    assert.equal(typeof val, "string", `Missing workbench.tempSessionsProject in ${locale}`);
    assert.ok(val.trim().length > 0, `Empty workbench.tempSessionsProject in ${locale}`);
  }
});
