import { spawn } from "node:child_process";
import path from "node:path";
import { parentPort, workerData } from "node:worker_threads";

const { sab, systemRoot, scriptEncoded, diag = false } = workerData;
const ctrl = new Int32Array(sab, 0, 8);
const payload = new Uint8Array(sab, 32);

Atomics.store(ctrl, 2, 1); // worker booted
const executable = path.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
// Deliver the constant PowerShell program over stdin as a length-prefixed base64 payload
// so it never hits the Windows CreateProcess 32,767-character command line limit.
const BOOTSTRAP_SCRIPT = [
  "$ErrorActionPreference='Stop'",
  "$rawIn=[Console]::OpenStandardInput()",
  "$hdr=New-Object IO.MemoryStream",
  "while(($b=$rawIn.ReadByte()) -ge 0 -and $b -ne 10){if($b -ne 13){$hdr.WriteByte([byte]$b)}}",
  "$len=0",
  "if(-not [int]::TryParse([Text.Encoding]::ASCII.GetString($hdr.ToArray()),[ref]$len) -or $len -le 0 -or $len -gt 1048576){exit 2}",
  "$buf=New-Object byte[] $len",
  "$pos=0",
  "while($pos -lt $len){$n=$rawIn.Read($buf,$pos,$len-$pos);if($n -le 0){exit 2};$pos+=$n}",
  "$code=[Text.Encoding]::Unicode.GetString([Convert]::FromBase64String([Text.Encoding]::ASCII.GetString($buf)))",
  "$hdr.Dispose()",
  ". ([ScriptBlock]::Create($code))",
].join(";");
const BOOTSTRAP_ENCODED = Buffer.from(BOOTSTRAP_SCRIPT, "utf16le").toString("base64");
const child = spawn(executable, ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", BOOTSTRAP_ENCODED], {
  stdio: ["pipe", "pipe", "pipe"],
  windowsHide: true,
  env: { ...process.env, PSModulePath: path.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "Modules") },
});
if (child.pid > 0) Atomics.store(ctrl, 4, child.pid);
Atomics.store(ctrl, 2, 2); // ps spawned
child.stdin?.on("error", () => failPending(997));
const scriptBuf = Buffer.from(String(scriptEncoded || ""), "ascii");
if (scriptBuf.length === 0 || scriptBuf.length > 1048576) {
  try { child.kill(); } catch {}
} else {
  child.stdin.write(`${scriptBuf.length}\n`, "ascii", (err) => { if (err) failPending(997); });
  child.stdin.write(scriptBuf, (err) => { if (err) failPending(997); });
}
let stderrSaw = 0;
let stderrBuf = "";
child.stderr?.on("data", (chunk) => {
  if (!diag) {
    if (!stderrSaw) { stderrSaw = 1; Atomics.store(ctrl, 3, Atomics.load(ctrl, 3) | 0x10000); }
    return;
  }
  stderrBuf += chunk.toString("utf8");
  while (true) {
    const nl = stderrBuf.indexOf("\n");
    if (nl === -1) break;
    const line = stderrBuf.slice(0, nl).replace(/\r$/, "");
    stderrBuf = stderrBuf.slice(nl + 1);
    const match = /^DIAG:(\d+)$/.exec(line);
    if (match) {
      Atomics.store(ctrl, 2, Number(match[1]));
    } else if (line && !stderrSaw) {
      stderrSaw = 1;
      Atomics.store(ctrl, 3, Atomics.load(ctrl, 3) | 0x10000);
    }
  }
});

let buffer = "";
let ready = false;
let pendingMessage = null;
let pendingResolve = null;
let exited = false;

const writeMessage = (message) => {
  child.stdin.write(`${message}\n`, "utf8", (err) => {
    Atomics.store(ctrl, 2, err ? 8 : 4); // 4=stdin written, 8=stdin error
    if (err && pendingResolve) {
      const resolve = pendingResolve;
      pendingResolve = null;
      resolve(null);
    }
  });
};

const finish = (status, text = "") => {
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length > payload.byteLength) {
    Atomics.store(ctrl, 1, 0);
    Atomics.store(ctrl, 0, 3);
  } else {
    payload.set(bytes, 0);
    Atomics.store(ctrl, 1, bytes.length);
    Atomics.store(ctrl, 0, status);
  }
  Atomics.notify(ctrl, 0, 1);
};

child.stdout.on("data", (chunk) => {
  Atomics.store(ctrl, 2, 5); // stdout chunk
  buffer += chunk.toString("utf8");
  while (true) {
    const nl = buffer.indexOf("\n");
    if (nl === -1) return;
    const line = buffer.slice(0, nl).replace(/\r$/, "");
    buffer = buffer.slice(nl + 1);
    if (!ready) {
      if (exited) return;
      if (line === "READY") {
        ready = true;
        Atomics.store(ctrl, 2, 9); // ps ready handshake complete
        try { parentPort.postMessage({ type: "ready" }); } catch {}
        if (pendingMessage !== null) {
          const queued = pendingMessage;
          pendingMessage = null;
          writeMessage(queued);
        }
      }
      continue;
    }
    Atomics.store(ctrl, 2, 6); // stdout line
    if (pendingResolve) {
      const resolve = pendingResolve;
      pendingResolve = null;
      resolve(line);
    }
  }
});

const failPending = (code = 1) => {
  const firstExit = !exited;
  exited = true;
  pendingMessage = null;
  Atomics.store(ctrl, 3, (Atomics.load(ctrl, 3) & 0x10000) | (Number(code) & 0xffff));
  if (!ready && firstExit) {
    try { parentPort.postMessage({ type: "ready-failed" }); } catch {}
  }
  if (pendingResolve) {
    const resolve = pendingResolve;
    pendingResolve = null;
    resolve(null);
  }
};

child.on("error", () => failPending(999));
child.on("exit", (code) => failPending(code ?? 998));

parentPort.on("message", async (message) => {
  Atomics.store(ctrl, 2, 3); // message received
  if (message === null) {
    exited = true;
    pendingMessage = null;
    try { child.stdin.end(); } catch {}
    try { child.kill(); } catch {}
    parentPort.close();
    return;
  }
  if (exited || child.killed || child.exitCode !== null) {
    finish(3);
    return;
  }
  const line = await new Promise((resolve) => {
    pendingResolve = resolve;
    if (ready) {
      writeMessage(message);
    } else {
      pendingMessage = message;
    }
  });
  if (typeof line === "string" && line.startsWith("OK:")) {
    finish(2, line.slice(3));
  } else if (typeof line === "string" && line.startsWith("ERR:")) {
    const sanitized = line.slice(4, 516).replace(/[\x00-\x1f\x7f]/g, " ").trim();
    finish(3, sanitized);
  } else {
    finish(3);
  }
});
