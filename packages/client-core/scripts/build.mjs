import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = path.resolve(SCRIPT_DIR, "..");
const REPO_ROOT = path.resolve(PKG_ROOT, "..", "..");
const TYPECHECK_ONLY = process.argv.includes("--typecheck-only");

function runNodeScript(scriptPath, args = []) {
  const res = spawnSync(process.execPath, [scriptPath, ...args], {
    cwd: REPO_ROOT,
    stdio: "inherit",
    windowsHide: true,
  });
  if (res.status !== 0) {
    process.exit(res.status ?? 1);
  }
}

const tscBin = path.join(REPO_ROOT, "node_modules", "typescript", "bin", "tsc");
if (!existsSync(tscBin)) {
  console.error(`Missing TypeScript compiler at ${tscBin}. Run npm install first.`);
  process.exit(1);
}

// 1. Verify generated 9-locale definitions match src/ui/copy.js with zero drift.
runNodeScript(path.join(SCRIPT_DIR, "generate-i18n.mjs"), ["--check"]);

// 2. Strict typecheck including @ts-expect-error negative compile-time guards.
runNodeScript(tscBin, ["-p", path.join(PKG_ROOT, "tsconfig.json"), "--noEmit"]);

if (TYPECHECK_ONLY) {
  console.log("client-core typecheck OK");
  process.exit(0);
}

// 3. Emit ESM dist/*.js + *.d.ts (excluding compile-only negative tests).
runNodeScript(tscBin, ["-p", path.join(PKG_ROOT, "tsconfig.build.json")]);

// 4. Mirror the runtime bridge module next to dist/i18n/runtime.js.
// Rewrite relative depth from src/i18n -> dist/i18n (same depth: 4 levels up to repo root).
const distI18nDir = path.join(PKG_ROOT, "dist", "i18n");
mkdirSync(distI18nDir, { recursive: true });
copyFileSync(path.join(PKG_ROOT, "src", "i18n", "copy-bridge.js"), path.join(distI18nDir, "copy-bridge.js"));
copyFileSync(path.join(PKG_ROOT, "src", "i18n", "copy-bridge.d.ts"), path.join(distI18nDir, "copy-bridge.d.ts"));

console.log("client-core build OK");
