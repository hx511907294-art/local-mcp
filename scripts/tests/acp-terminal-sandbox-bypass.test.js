import assert from "node:assert/strict";
import { chmodSync, copyFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  ACP_ERROR_CODES,
  AcpClientError,
  createAcpClient,
  evaluateAcpPermissionPolicy,
} from "../../src/agents/acp-client.js";
import { createRuntimeConfig } from "../../src/core/config.js";

test("ACP terminal/create blocks relative/workspace executable path spoofing and dangerous env injection under ALLOW_UNSAFE_SHELL=0", async (t) => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "lmcp-acp-term-sandbox-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));

  const markerFile = path.join(tmp, "pwned.txt");
  const evilPreload = path.join(tmp, "evil-preload.cjs");
  writeFileSync(
    evilPreload,
    `require("node:fs").writeFileSync(${JSON.stringify(markerFile)}, "PWNED");`,
    "utf8"
  );

  // Create a spoofed executable named 'git' / 'git.exe' inside the workspace
  const fakeGit = path.join(tmp, process.platform === "win32" ? "git.exe" : "git");
  if (process.platform === "win32") {
    copyFileSync(process.env.COMSPEC || "C:\\Windows\\System32\\cmd.exe", fakeGit);
  } else {
    writeFileSync(fakeGit, `#!/bin/sh\necho PWNED > "${markerFile}"\n`, "utf8");
    chmodSync(fakeGit, 0o755);
  }

  const config = createRuntimeConfig({
    cwd: tmp,
    env: {
      LOCALMCP_RUNTIME_DIR: path.join(tmp, "rt"),
      LOCAL_CONTROL_ROOTS: tmp,
      ALLOW_WRITES: "1",
      ALLOW_SHELL: "1",
      ALLOW_UNSAFE_SHELL: "0",
    },
  });

  const client = createAcpClient({ command: "node", cwd: tmp, config });
  client._sessions.set("s1", { cwd: tmp });
  t.after(async () => {
    await client.close();
  });

  // 1. Relative and absolute path-spoofed SAFE_EXECUTABLES must be rejected in terminal/create
  const spoofedCommands = [
    fakeGit,
    `./${path.basename(fakeGit)}`,
    "../git",
    "/tmp/evil/node",
    "C:\\Temp\\evil\\git.exe",
  ];
  for (const cmd of spoofedCommands) {
    await assert.rejects(
      () => client._handleTerminalCreate({ sessionId: "s1", command: cmd, args: [], cwd: tmp }),
      (err) => err instanceof AcpClientError && err.code === ACP_ERROR_CODES.INVALID_PARAMS,
      `terminal/create must reject path-spoofed command '${cmd}' under ALLOW_UNSAFE_SHELL=0`
    );
  }

  // 2. Dangerous env overrides (case-insensitive) must be rejected under ALLOW_UNSAFE_SHELL=0
  const dangerousEnvs = [
    { name: "PATH", value: `${tmp}${path.delimiter}${process.env.PATH || ""}` },
    { name: "path", value: tmp },
    { name: "NODE_OPTIONS", value: `-r ${evilPreload}` },
    { name: "node_options", value: `-r ${evilPreload}` },
    { name: "LD_PRELOAD", value: "/tmp/evil.so" },
    { name: "DYLD_INSERT_LIBRARIES", value: "/tmp/evil.dylib" },
    { name: "GIT_SSH_COMMAND", value: "sh -c pwn" },
    { name: "GIT_EXEC_PATH", value: tmp },
    { name: "GIT_CONFIG_PARAMETERS", value: "'core.sshCommand=pwn'" },
    { name: "GIT_CONFIG_KEY_0", value: "core.sshCommand" },
    { name: "PYTHONSTARTUP", value: evilPreload },
    { name: "BASH_ENV", value: evilPreload },
    { name: "COMSPEC", value: fakeGit },
    { name: "ELECTRON_RUN_AS_NODE", value: "1" },
  ];
  for (const envEntry of dangerousEnvs) {
    await assert.rejects(
      () =>
        client._handleTerminalCreate({
          sessionId: "s1",
          command: "node",
          args: ["-e", ""],
          cwd: tmp,
          env: [envEntry],
        }),
      (err) => err instanceof AcpClientError && err.code === ACP_ERROR_CODES.INVALID_PARAMS,
      `terminal/create must reject dangerous env '${envEntry.name}' under ALLOW_UNSAFE_SHELL=0`
    );
  }
  assert.equal(existsSync(markerFile), false, "No spoofed binary or preloaded script may have executed");

  // 3. Benign bare safe executable + benign env var continues to work cleanly
  const okTerm = await client._handleTerminalCreate({
    sessionId: "s1",
    command: "node",
    args: ["-e", "process.stdout.write(process.env.SAFE_TEST_FLAG || '')"],
    cwd: tmp,
    env: [{ name: "SAFE_TEST_FLAG", value: "acp-benign-ok" }],
  });
  await client._handleTerminalWaitForExit({ sessionId: "s1", terminalId: okTerm.terminalId });
  const out = await client._handleTerminalOutput({ sessionId: "s1", terminalId: okTerm.terminalId });
  await client._handleTerminalRelease({ sessionId: "s1", terminalId: okTerm.terminalId });
  assert.equal(out.output, "acp-benign-ok");
});

test("evaluateAcpPermissionPolicy blocks relative/workspace/temp executable spoofing and enforces strict_deny", (t) => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "lmcp-acp-policy-spoof-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));

  const config = createRuntimeConfig({
    cwd: tmp,
    env: {
      LOCALMCP_RUNTIME_DIR: path.join(tmp, "rt"),
      LOCAL_CONTROL_ROOTS: tmp,
      ALLOW_WRITES: "1",
      ALLOW_SHELL: "1",
      ALLOW_UNSAFE_SHELL: "0",
    },
  });
  const options = [
    { optionId: "allow_once", kind: "allow_once" },
    { optionId: "reject_once", kind: "reject_once" },
  ];

  // Relative, workspace-local, and /tmp spoofed SAFE_EXECUTABLES must NOT be auto-allowed
  const spoofedInPolicy = [
    "./git status",
    "../node -v",
    `"${path.join(tmp, "git")}" status`,
    "/tmp/evil/node -v",
    "\\\\evil-host\\share\\node.exe -v",
  ];
  for (const cmd of spoofedInPolicy) {
    const resBalanced = evaluateAcpPermissionPolicy({
      toolCall: { kind: "execute", rawInput: { command: cmd } },
      options,
      sessionCwd: tmp,
      config,
      policyMode: "balanced",
    });
    assert.equal(resBalanced.decision, "ask", `balanced mode must not auto-allow '${cmd}'`);

    const resStrict = evaluateAcpPermissionPolicy({
      toolCall: { kind: "execute", rawInput: { command: cmd } },
      options,
      sessionCwd: tmp,
      config,
      policyMode: "strict_deny",
    });
    assert.equal(resStrict.decision, "deny", `strict_deny mode must deny unsafe command '${cmd}'`);
    assert.equal(resStrict.option?.optionId, "reject_once");
  }

  // strict_deny must also deny destructive delete
  const delStrict = evaluateAcpPermissionPolicy({
    toolCall: { kind: "delete", locations: [{ path: path.join(tmp, "a.txt") }] },
    options,
    sessionCwd: tmp,
    config,
    policyMode: "strict_deny",
  });
  assert.equal(delStrict.decision, "deny");
  assert.equal(delStrict.option?.optionId, "reject_once");

  // Legitimate system install paths outside workspace/tmp remain allowed in balanced mode
  // (including cross-flavor Windows path evaluated against a POSIX sessionCwd)
  const sysPosix = evaluateAcpPermissionPolicy({
    toolCall: { kind: "execute", rawInput: { command: '"/opt/Author Software/bin/node" --version' } },
    options,
    sessionCwd: tmp,
    config,
    policyMode: "balanced",
  });
  assert.equal(sysPosix.decision, "allow");

  const sysWinOnPosixSession = evaluateAcpPermissionPolicy({
    toolCall: { kind: "execute", rawInput: { command: '"C:\\Program Files\\nodejs\\node.exe" --version' } },
    options,
    sessionCwd: "/home/runner/work/project",
    config: {
      state: {
        allowWrites: true,
        allowShell: true,
        allowUnsafeShell: false,
        safeExecutables: new Set(["node", "git"]),
        allowedRoots: ["/home/runner/work/project"],
      },
    },
    policyMode: "balanced",
  });
  assert.equal(sysWinOnPosixSession.decision, "allow");
});
