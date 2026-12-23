import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const PINNED_SIDECAR_ASSETS = Object.freeze({
  cloudflared: Object.freeze({
    version: "2026.11.2",
    arch: "arm64",
    url: "https://github.com/cloudflare/cloudflared/releases/download/2026.11.2/cloudflared-linux-arm64",
    sha256: "04a7b7f08bce85d56b26ffe1fdbfbb21a074495a363d16f0783c40e25b5c5281",
    soName: "libcloudflared.so",
  }),
  frpc: Object.freeze({
    version: "0.72.0",
    arch: "arm64",
    url: "https://github.com/fatedier/frp/releases/download/v0.72.0/frp_0.72.0_linux_arm64.tar.gz",
    sha256: "02180b857480302fd934e9ddbd50fe2f73229f99062f88756abc6de9df5e95cf",
    archiveMember: "frp_0.72.0_linux_arm64/frpc",
    soName: "libfrpc.so",
  }),
});

export function computeSha256Hex(filePath) {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex").toLowerCase();
}

export function verifySha256OrThrow(filePath, expectedHex, label) {
  const actual = computeSha256Hex(filePath);
  const expected = String(expectedHex || "").trim().toLowerCase();
  if (!expected || actual !== expected) {
    throw new Error(`SHA-256 mismatch for ${label}: expected ${expected || "(empty)"}, got ${actual}`);
  }
  return actual;
}

async function downloadFile(url, outFile) {
  const res = await fetch(url, { redirect: "follow" });
  if (!res.ok) {
    throw new Error(`Download failed (${res.status}) for ${url}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  writeFileSync(outFile, buf);
}

function buildGoAndroidBinary({ srcDir, outFile, goarch = "arm64" }) {
  execFileSync(
    "go",
    ["build", "-trimpath", "-ldflags=-s -w", "-o", outFile, "."],
    {
      cwd: srcDir,
      stdio: "inherit",
      env: {
        ...process.env,
        CGO_ENABLED: "0",
        GOOS: "android",
        GOARCH: goarch,
      },
    }
  );
  chmodSync(outFile, 0o755);
}

export async function buildAndroidNodeSidecars({
  rootDir = REPO_ROOT,
  goarch = "arm64",
  abi = "arm64-v8a",
  includeTsfunnel = true,
  includeCloudflared = true,
  includeFrpc = true,
} = {}) {
  const cacheDir = path.join(rootDir, "dist-android-sidecars");
  const jniDir = path.join(rootDir, "android", "app", "src", "main", "jniLibs", abi);
  mkdirSync(cacheDir, { recursive: true });
  mkdirSync(jniDir, { recursive: true });

  const built = [];

  const nodeOut = path.join(jniDir, "liblocalmcp-node.so");
  buildGoAndroidBinary({
    srcDir: path.join(rootDir, "tools", "mobile-node"),
    outFile: nodeOut,
    goarch,
  });
  built.push({ name: "liblocalmcp-node.so", sha256: computeSha256Hex(nodeOut) });

  if (includeTsfunnel) {
    const tsOut = path.join(jniDir, "libtsfunnel.so");
    buildGoAndroidBinary({
      srcDir: path.join(rootDir, "tools", "tsfunnel"),
      outFile: tsOut,
      goarch,
    });
    built.push({ name: "libtsfunnel.so", sha256: computeSha256Hex(tsOut) });
  }

  if (includeCloudflared) {
    const cf = PINNED_SIDECAR_ASSETS.cloudflared;
    const cfCache = path.join(cacheDir, `cloudflared-${cf.version}-linux-${cf.arch}`);
    if (!existsSync(cfCache) || computeSha256Hex(cfCache) !== cf.sha256) {
      await downloadFile(cf.url, cfCache);
    }
    const sha = verifySha256OrThrow(cfCache, cf.sha256, `cloudflared ${cf.version}`);
    const cfOut = path.join(jniDir, cf.soName);
    copyFileSync(cfCache, cfOut);
    chmodSync(cfOut, 0o755);
    built.push({ name: cf.soName, version: cf.version, sha256: sha });
  }

  if (includeFrpc) {
    const frp = PINNED_SIDECAR_ASSETS.frpc;
    const tgzCache = path.join(cacheDir, `frp_${frp.version}_linux_${frp.arch}.tar.gz`);
    if (!existsSync(tgzCache) || computeSha256Hex(tgzCache) !== frp.sha256) {
      await downloadFile(frp.url, tgzCache);
    }
    const sha = verifySha256OrThrow(tgzCache, frp.sha256, `frp ${frp.version}`);
    const tmpDir = path.join(cacheDir, "frp-extract-tmp");
    rmSync(tmpDir, { recursive: true, force: true });
    mkdirSync(tmpDir, { recursive: true });
    execFileSync("tar", ["-xzf", tgzCache, "-C", tmpDir, frp.archiveMember], { stdio: "inherit" });
    const frpOut = path.join(jniDir, frp.soName);
    copyFileSync(path.join(tmpDir, frp.archiveMember), frpOut);
    chmodSync(frpOut, 0o755);
    rmSync(tmpDir, { recursive: true, force: true });
    built.push({ name: frp.soName, version: frp.version, sha256: sha });
  }

  const manifestPath = path.join(cacheDir, `sidecars-${abi}.json`);
  writeFileSync(manifestPath, `${JSON.stringify({ abi, goarch, built }, null, 2)}\n`, "utf8");
  return { jniDir, manifestPath, built };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = new Set(process.argv.slice(2));
  buildAndroidNodeSidecars({
    includeTsfunnel: !args.has("--no-tsfunnel"),
    includeCloudflared: !args.has("--no-cloudflared"),
    includeFrpc: !args.has("--no-frpc"),
  })
    .then((res) => {
      console.log(`[android-sidecars] Ready in ${res.jniDir}:`);
      for (const item of res.built) {
        console.log(`  - ${item.name} sha256=${item.sha256}`);
      }
    })
    .catch((err) => {
      console.error(`[android-sidecars] Failed: ${err.message}`);
      process.exit(1);
    });
}
