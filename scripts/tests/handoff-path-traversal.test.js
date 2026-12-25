import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { readHandoffSnapshot } from "../../src/ui/handoff.js";
import { createUiRouter } from "../../src/ui/api.js";

async function makeTempDir(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "lmcp-hof-trav-"));
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  return dir;
}

function createMockRes() {
  const res = {
    statusCode: 0,
    headers: {},
    body: "",
    writeHead(code, headers = {}) {
      this.statusCode = code;
      this.headers = headers;
    },
    end(chunk = "") {
      this.body += String(chunk || "");
    },
  };
  return res;
}

test("readHandoffSnapshot blocks path traversal, absolute paths, and symlink escapes while reading valid snapshots", async (t) => {
  const root = await makeTempDir(t);
  const handoffDir = path.join(root, "handoffs");
  await mkdir(handoffDir, { recursive: true });

  const outsideSecret = path.join(root, "secret.json");
  await writeFile(outsideSecret, JSON.stringify({ secret: "top-secret-token" }), "utf8");

  const validSnap = { schemaVersion: 1, handoffId: "hof_abc12345", shortId: "abc12345", messages: [] };
  await writeFile(path.join(handoffDir, "hof_abc12345.json"), JSON.stringify(validSnap), "utf8");

  // Valid lookups still work across all supported ref formats
  assert.equal(readHandoffSnapshot("hof_abc12345", { handoffDir })?.handoffId, "hof_abc12345");
  assert.equal(readHandoffSnapshot("abc12345", { handoffDir })?.handoffId, "hof_abc12345");
  assert.equal(readHandoffSnapshot("@handoff/abc12345", { handoffDir })?.handoffId, "hof_abc12345");
  assert.equal(readHandoffSnapshot("handoff://abc12345", { handoffDir })?.handoffId, "hof_abc12345");

  // Traversal and non-token inputs must be blocked
  for (const malicious of [
    "../secret",
    "..\\secret",
    "@handoff/../secret",
    "handoff://../secret",
    "../../package",
    outsideSecret.replace(/\.json$/i, ""),
    "hof_abc12345\0",
    "../handoffs/hof_abc12345",
  ]) {
    assert.equal(
      readHandoffSnapshot(malicious, { handoffDir }),
      null,
      `must reject malicious handoff ref: ${JSON.stringify(malicious)}`
    );
  }

  // Symlink escape inside handoffDir pointing to outside JSON must also be rejected
  const symlinkPath = path.join(handoffDir, "hof_link1234.json");
  let symlinkCreated = false;
  try {
    await symlink(outsideSecret, symlinkPath);
    symlinkCreated = true;
  } catch {
    // Windows without Developer Mode / SeCreateSymbolicLinkPrivilege may refuse file symlinks.
  }
  if (symlinkCreated) {
    assert.equal(
      readHandoffSnapshot("hof_link1234", { handoffDir }),
      null,
      "must reject symlink pointing outside handoffDir"
    );
  }
});

test("GET /api/ui/handoffs/:ref blocks percent-encoded traversal and returns 400 on malformed URI encoding", async (t) => {
  const root = await makeTempDir(t);
  const localMcpDir = path.join(root, ".local-mcp");
  const handoffDir = path.join(localMcpDir, "handoffs");
  await mkdir(handoffDir, { recursive: true });
  await writeFile(path.join(localMcpDir, "secret.json"), JSON.stringify({ secret: "leaked" }), "utf8");
  await writeFile(
    path.join(handoffDir, "hof_good1234.json"),
    JSON.stringify({ schemaVersion: 1, handoffId: "hof_good1234", shortId: "good1234", messages: [] }),
    "utf8"
  );

  const router = createUiRouter({
    homeDir: root,
    dbPath: path.join(root, "ui.db"),
    config: {
      state: { allowedRoots: [root], connectionMode: "local" },
      getCapabilities: () => ({ shell: false, writes: false }),
      getPublicState: () => ({}),
    },
    auth: {
      isDirectLoopback: () => true,
      hasValidSecretKey: () => false,
    },
  });
  try {
    const makeReq = (urlStr) => {
      const req = new EventEmitter();
      req.method = "GET";
      req.url = urlStr;
      req.headers = { host: "127.0.0.1:4190" };
      req.socket = { remoteAddress: "127.0.0.1", encrypted: false };
      return req;
    };

    // Valid handoff snapshot works
    const resOk = createMockRes();
    const urlOk = new URL("http://127.0.0.1:4190/api/ui/handoffs/good1234");
    await router.handle(makeReq(urlOk.pathname), resOk, urlOk);
    assert.equal(resOk.statusCode, 200);
    assert.ok(resOk.body.includes("hof_good1234"));

    // Percent-encoded traversal must return 404 and never leak parent secret.json
    const resTrav = createMockRes();
    const urlTrav = new URL("http://127.0.0.1:4190/api/ui/handoffs/..%2Fsecret");
    await router.handle(makeReq(urlTrav.pathname), resTrav, urlTrav);
    assert.equal(resTrav.statusCode, 404);
    assert.ok(!resTrav.body.includes("leaked"));

    // Malformed percent-encoding must return 400 instead of throwing URIError
    const resBad = createMockRes();
    const urlBad = new URL("http://127.0.0.1:4190/api/ui/handoffs/%E0%A4%A");
    await router.handle(makeReq(urlBad.pathname), resBad, urlBad);
    assert.equal(resBad.statusCode, 400);
  } finally {
    await router.close?.();
  }
});
