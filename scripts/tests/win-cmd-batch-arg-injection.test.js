import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { resolveCliInvocation } from "../../src/agents/process-utils.js";
import { buildWindowsCmdCommandLine, resolveRunCommandInvocation } from "../../src/tools/system.js";

test("buildWindowsCmdCommandLine and resolveRunCommandInvocation block BatBadBut quote breakout and env expansion", () => {
  // 1. BatBadBut double-quote breakout payloads must be rejected
  assert.throws(
    () => buildWindowsCmdCommandLine("npm.cmd", ['x"&echo PWNED>pwn.txt&rem ']),
    /double quotes/i
  );
  assert.throws(
    () => resolveRunCommandInvocation("npm.cmd", ['arg" & calc'], { platform: "win32" }),
    /double quotes/i
  );

  // 2. Percent and delayed-expansion env variable injection must be rejected
  assert.throws(
    () => buildWindowsCmdCommandLine("npm.cmd", ["%SECRET_KEY%"]),
    /percent|expansion/i
  );
  assert.throws(
    () => buildWindowsCmdCommandLine("npm.cmd", ["!SECRET_KEY!"]),
    /percent|expansion/i
  );

  // 3. Newlines / NUL bytes and unsafe executable metacharacters must be rejected
  assert.throws(
    () => buildWindowsCmdCommandLine("npm.cmd", ["ok\ncalc"]),
    /newlines or NUL/i
  );
  assert.throws(
    () => buildWindowsCmdCommandLine("C:\\evil&calc\\tool.cmd", ["--version"]),
    /metacharacters/i
  );

  // 4. Safe arguments (including spaces, parentheses in Program Files, and quoted & without ") remain valid
  const cmdLine = buildWindowsCmdCommandLine("C:\\Program Files (x86)\\Tool\\tool.cmd", [
    "--version",
    "hello world",
    "a&b",
  ]);
  assert.equal(cmdLine, '""C:\\Program Files (x86)\\Tool\\tool.cmd" --version "hello world" "a&b""');
});

test("resolveCliInvocation blocks BatBadBut and unquoted metacharacter injection on Windows .cmd/.bat fallback", () => {
  const genericCmd = "C:\\Tools\\generic.cmd";
  const injectionPayloads = [
    ['x"&echo PWNED>pwn.txt&rem '],
    ["foo&echo>pwn.txt"],
    ["foo|calc"],
    ["foo>pwn.txt"],
    ["%SECRET_KEY%"],
    ["!SECRET_KEY!"],
    ["ok\r\ncalc"],
    ["(calc)"],
    ["a^&b"],
  ];

  for (const args of injectionPayloads) {
    assert.throws(
      () => resolveCliInvocation(genericCmd, args, { ComSpec: "C:\\Windows\\System32\\cmd.exe" }, { platform: "win32" }),
      /Windows batch execution/i,
      `resolveCliInvocation must reject Windows batch injection payload: ${JSON.stringify(args)}`
    );
  }

  assert.throws(
    () => resolveCliInvocation("C:\\bad&dir\\tool.cmd", ["--version"], {}, { platform: "win32" }),
    /unsafe cmd\.exe metacharacters/i
  );

  // Safe CLI arguments still work cleanly on Windows .cmd fallback
  const safeInv = resolveCliInvocation(
    genericCmd,
    ["model", "list", "--json", "hello world"],
    { ComSpec: "C:\\Windows\\System32\\cmd.exe" },
    { platform: "win32" }
  );
  assert.equal(safeInv.bin, "C:\\Windows\\System32\\cmd.exe");
  assert.deepEqual(safeInv.args, ["/d", "/c", genericCmd, "model", "list", "--json", "hello world"]);
});

test("live Windows cmd.exe execution via resolveRunCommandInvocation passes quoted metacharacters safely without command execution", { skip: process.platform !== "win32" }, (t) => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "lmcp-win-cmd-safe-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));

  const batch = path.join(tmp, "echo-ok.cmd");
  const marker = path.join(tmp, "should-not-exist.txt");
  writeFileSync(batch, "@echo off\r\necho SAFE_BATCH_OK\r\n", "utf8");

  const spec = resolveRunCommandInvocation(batch, ["hello world", "a&echo PWN>should-not-exist.txt"], {
    platform: "win32",
  });
  const res = spawnSync(spec.bin, spec.args, {
    cwd: tmp,
    env: spec.env,
    encoding: "utf8",
    windowsVerbatimArguments: spec.windowsVerbatimArguments,
    windowsHide: true,
  });
  assert.equal(res.status, 0);
  assert.match(String(res.stdout || ""), /SAFE_BATCH_OK/);
  assert.equal(existsSync(marker), false, "Quoted & inside safe batch command line must not execute secondary command");
});
