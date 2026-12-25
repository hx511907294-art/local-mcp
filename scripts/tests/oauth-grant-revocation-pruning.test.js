import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";

import { createAuthService } from "../../src/core/auth.js";
import { createRuntimeConfig } from "../../src/core/config.js";

function makeReq(body, { method = "POST", contentType = "application/x-www-form-urlencoded", headers = {} } = {}) {
  const req = new PassThrough();
  req.method = method;
  req.headers = {
    host: "127.0.0.1:4190",
    "content-type": contentType,
    ...headers,
  };
  req.socket = { remoteAddress: "127.0.0.1" };
  req.end(body || "");
  return req;
}

function makeRes() {
  const res = {
    statusCode: 200,
    headers: {},
    body: "",
    writeHead(code, headers = {}) {
      res.statusCode = code;
      res.headers = headers;
      return res;
    },
    end(chunk = "") {
      res.body += String(chunk || "");
    },
  };
  return res;
}

async function registerClient(auth, clientName) {
  const req = makeReq(
    JSON.stringify({ client_name: clientName, redirect_uris: ["http://127.0.0.1:9999/cb"] }),
    { contentType: "application/json" }
  );
  const res = makeRes();
  await auth.handleRegister(req, res);
  assert.equal(res.statusCode, 201);
  return JSON.parse(res.body).client_id;
}

async function authorizeGrant(auth, { clientId, secret, scope = "local.read local.control", exchange = false }) {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const authReq = makeReq(
    new URLSearchParams({
      client_id: clientId,
      redirect_uri: "http://127.0.0.1:9999/cb",
      response_type: "code",
      code_challenge: challenge,
      code_challenge_method: "S256",
      scope,
      approve: "1",
      pin: secret,
    }).toString()
  );
  const authRes = makeRes();
  await auth.handleAuthorize(authReq, authRes, new URL("http://127.0.0.1:4190/authorize"));
  assert.equal(authRes.statusCode, 302);
  const location = authRes.headers.Location || authRes.headers.location || "";
  const code = new URL(location).searchParams.get("code");
  assert.ok(code);
  if (!exchange) return { code, verifier };

  const tokReq = makeReq(
    new URLSearchParams({
      grant_type: "authorization_code",
      client_id: clientId,
      redirect_uri: "http://127.0.0.1:9999/cb",
      code,
      code_verifier: verifier,
    }).toString()
  );
  const tokRes = makeRes();
  await auth.handleToken(tokReq, tokRes);
  assert.equal(tokRes.statusCode, 200);
  return { code, verifier, ...JSON.parse(tokRes.body) };
}

function checkBearer(auth, token) {
  return auth.authenticateRequest(
    {
      headers: { host: "example.test", authorization: `Bearer ${token}` },
      socket: { remoteAddress: "198.51.100.10" },
    },
    new URL("https://example.test/mcp")
  );
}

test("unexpired revoked OAuth grants are never evicted past MAX_OAUTH_GRANTS and cannot resurrect access/refresh tokens", async (t) => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "lmcp-oauth-revoke-prune-"));
  t.after(() => rmSync(tmpDir, { recursive: true, force: true }));

  const secret = "owner-secret-oauth-prune-2026";
  const config = createRuntimeConfig({
    cwd: tmpDir,
    env: {
      LOCALMCP_RUNTIME_DIR: tmpDir,
      SECRET_KEY: secret,
      CONNECTION_MODE: "tunnel",
      LOCAL_CONTROL_ROOTS: tmpDir,
    },
  });
  config.state.secretKey = secret;
  config.state.connectionMode = "tunnel";

  const auth = createAuthService({ config });
  const victimClientId = await registerClient(auth, "Compromised Client");
  const fillerClientId = await registerClient(auth, "Active Client");

  // 1. Mint stateless access + refresh tokens for victim grant, then revoke it
  const victim = await authorizeGrant(auth, { clientId: victimClientId, secret, exchange: true });
  assert.equal(checkBearer(auth, victim.access_token).kind, "oauth");
  const victimGrantId = auth.listOAuthGrants()[0].grantId;
  const revokeRes = auth.revokeOAuthGrant(victimGrantId);
  assert.equal(revokeRes.revoked, true);
  assert.equal(checkBearer(auth, victim.access_token).kind, "anonymous");

  // 2. Create 260 new active grants (> MAX_OAUTH_GRANTS=256) to force grant pruning
  for (let i = 0; i < 260; i += 1) {
    await authorizeGrant(auth, { clientId: fillerClientId, secret, exchange: false });
  }

  // 3. Revoked grant tombstone must survive pruning; access token and refresh token must stay rejected
  assert.equal(
    checkBearer(auth, victim.access_token).kind,
    "anonymous",
    "Revoked stateless access_token must not resurrect after MAX_OAUTH_GRANTS overflow"
  );

  const refReq = makeReq(
    new URLSearchParams({
      grant_type: "refresh_token",
      client_id: victimClientId,
      refresh_token: victim.refresh_token,
    }).toString()
  );
  const refRes = makeRes();
  await auth.handleToken(refReq, refRes);
  assert.equal(refRes.statusCode, 400, "Revoked refresh_token must remain invalid_grant after pruning");
  assert.equal(JSON.parse(refRes.body).error, "invalid_grant");

  // Active non-revoked grants remain capped at MAX_OAUTH_GRANTS (256), while revoked tombstone is preserved
  const allGrants = auth.listOAuthGrants();
  const activeGrants = allGrants.filter((g) => g.status === "active");
  const revokedVictim = allGrants.find((g) => g.grantId === victimGrantId);
  assert.equal(activeGrants.length, 256);
  assert.equal(revokedVictim?.status, "revoked");

  // 4. Restarted auth service loading oauth-grants.json from disk also keeps the revoked grant rejected
  const restartedAuth = createAuthService({ config });
  assert.equal(checkBearer(restartedAuth, victim.access_token).kind, "anonymous");
  const refReq2 = makeReq(
    new URLSearchParams({
      grant_type: "refresh_token",
      client_id: victimClientId,
      refresh_token: victim.refresh_token,
    }).toString()
  );
  const refRes2 = makeRes();
  await restartedAuth.handleToken(refReq2, refRes2);
  assert.equal(refRes2.statusCode, 400);
});

test("expired revoked OAuth grants are still garbage-collected during pruning", async (t) => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "lmcp-oauth-revoke-gc-"));
  t.after(() => rmSync(tmpDir, { recursive: true, force: true }));

  const secret = "owner-secret-oauth-gc-2026";
  const config = createRuntimeConfig({
    cwd: tmpDir,
    env: {
      LOCALMCP_RUNTIME_DIR: tmpDir,
      SECRET_KEY: secret,
      CONNECTION_MODE: "tunnel",
      LOCAL_CONTROL_ROOTS: tmpDir,
    },
  });
  config.state.secretKey = secret;
  config.state.connectionMode = "tunnel";

  const auth = createAuthService({ config });
  const clientId = await registerClient(auth, "GC Client");
  await authorizeGrant(auth, { clientId, secret, exchange: false });
  const expiredGrantId = auth.listOAuthGrants()[0].grantId;
  auth.revokeOAuthGrant(expiredGrantId);

  // Rewrite persisted grant expiresAt to the past so it is both revoked and cryptographically expired
  const grantsPath = path.join(config.state.artifactDir, "oauth-grants.json");
  const persisted = JSON.parse(readFileSync(grantsPath, "utf8"));
  persisted.grants[0].expiresAt = Date.now() - 60_000;
  writeFileSync(grantsPath, JSON.stringify(persisted, null, 2), "utf8");

  // Creating a new grant triggers savePersistedGrants() -> pruneGrantMap()
  const auth2 = createAuthService({ config });
  await authorizeGrant(auth2, { clientId, secret, exchange: false });
  const remaining = auth2.listOAuthGrants();
  assert.equal(
    remaining.some((g) => g.grantId === expiredGrantId),
    false,
    "Expired revoked grant should be pruned once past its cryptographic expiry"
  );
  assert.equal(remaining.length, 1);
});

test("revoked tombstone storage stays bounded via persisted revokedBeforeMs watermark without resurrecting evicted tombstones or breaking active grants", async (t) => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "lmcp-oauth-revoke-bound-"));
  t.after(() => rmSync(tmpDir, { recursive: true, force: true }));

  const secret = "owner-secret-oauth-bound-2026";
  const config = createRuntimeConfig({
    cwd: tmpDir,
    env: {
      LOCALMCP_RUNTIME_DIR: tmpDir,
      SECRET_KEY: secret,
      CONNECTION_MODE: "tunnel",
      LOCAL_CONTROL_ROOTS: tmpDir,
    },
  });
  config.state.secretKey = secret;
  config.state.connectionMode = "tunnel";

  const auth = createAuthService({ config });
  const victimClientId = await registerClient(auth, "Evicted Revoked Client");
  const activeClientId = await registerClient(auth, "Still Active Client");

  // Mint one active grant and one victim grant, then revoke only the victim grant
  const active = await authorizeGrant(auth, { clientId: activeClientId, secret, exchange: true });
  const victim = await authorizeGrant(auth, { clientId: victimClientId, secret, exchange: true });
  const victimGrantId = auth.listOAuthGrants().find((g) => g.clientId === victimClientId).grantId;
  assert.equal(auth.revokeOAuthGrant(victimGrantId).revoked, true);

  // Seed 1,030 newer unexpired revoked tombstones directly into oauth-grants.json so total revoked > 1024
  const grantsPath = path.join(config.state.artifactDir, "oauth-grants.json");
  const persisted = JSON.parse(readFileSync(grantsPath, "utf8"));
  const futureExp = Date.now() + 30 * 86400 * 1000;
  const baseTs = Date.now() + 10;
  for (let i = 0; i < 1030; i += 1) {
    persisted.grants.push({
      grantId: `gr_revoked_seed_${i}`,
      clientId: victimClientId,
      clientName: "Seeded Revoked",
      redirectUri: "http://127.0.0.1:9999/cb",
      scope: "local.read",
      authMethod: "key",
      createdAt: baseTs + i,
      lastUsedAt: baseTs + i,
      expiresAt: futureExp,
      revokedAt: baseTs + i,
    });
  }
  writeFileSync(grantsPath, JSON.stringify(persisted, null, 2), "utf8");

  // Trigger a savePersistedGrants() prune pass on a restarted instance
  const auth2 = createAuthService({ config });
  await authorizeGrant(auth2, { clientId: activeClientId, secret, exchange: false });

  const afterDisk = JSON.parse(readFileSync(grantsPath, "utf8"));
  const persistedRevokedCount = afterDisk.grants.filter((g) => Number.isFinite(g.revokedAt) && g.revokedAt > 0).length;
  assert.equal(persistedRevokedCount, 1024, "Unexpired revoked tombstones must be capped at MAX_REVOKED_OAUTH_GRANTS");
  assert.ok(afterDisk.revokedBeforeMs > 0, "Persisted revokedBeforeMs watermark must advance when tombstones are compacted");
  assert.equal(
    afterDisk.grants.some((g) => g.grantId === victimGrantId),
    false,
    "Oldest revoked tombstone should have been compacted into watermark"
  );

  // Evicted victim grant's access & refresh tokens MUST stay rejected (both in-memory and after fresh restart)
  const auth3 = createAuthService({ config });
  assert.equal(checkBearer(auth3, victim.access_token).kind, "anonymous");
  const refReq = makeReq(
    new URLSearchParams({
      grant_type: "refresh_token",
      client_id: victimClientId,
      refresh_token: victim.refresh_token,
    }).toString()
  );
  const refRes = makeRes();
  await auth3.handleToken(refReq, refRes);
  assert.equal(refRes.statusCode, 400);
  assert.equal(JSON.parse(refRes.body).error, "invalid_grant");

  // Older active grant (still present in oauthGrants) MUST remain valid!
  assert.equal(checkBearer(auth3, active.access_token).kind, "oauth");
});
