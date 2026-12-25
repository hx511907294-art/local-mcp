import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const rnRoot = path.resolve(import.meta.dirname, "..");
const repoRoot = path.resolve(rnRoot, "..");
const srcDir = path.join(rnRoot, "src");
const wsAssetsDir = path.join(rnRoot, "android", "app", "src", "main", "assets", "workspace");
const clientCoreDist = path.join(repoRoot, "packages", "client-core", "dist", "index.js");

if (!fs.existsSync(clientCoreDist)) {
  execFileSync(process.execPath, [path.join(repoRoot, "packages", "client-core", "scripts", "build.mjs")], {
    cwd: repoRoot,
    stdio: "inherit",
  });
}

const { scanUiSourceForI18nViolations } = await import(pathToFileURL(clientCoreDist).href);

function walkFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      walkFiles(full, out);
    } else if (/\.(ts|tsx)$/i.test(ent.name) && !ent.name.endsWith(".d.ts")) {
      out.push(full);
    }
  }
  return out;
}

const files = walkFiles(srcDir);
for (const name of ["workspace-drawer.html", "workspace-drawer.js"]) {
  const full = path.join(wsAssetsDir, name);
  if (fs.existsSync(full)) files.push(full);
}

const violations = [];
for (const file of files) {
  const text = fs.readFileSync(file, "utf8");
  const rel = path.relative(repoRoot, file).replace(/\\/g, "/");
  violations.push(...scanUiSourceForI18nViolations(text, rel));
}

if (violations.length > 0) {
  console.error(`[rn-i18n-gate] Found ${violations.length} violation(s):`);
  for (const v of violations) {
    console.error(`  ${v.file}:${v.line} [${v.kind}] ${v.excerpt}`);
  }
  process.exit(1);
}

console.log(`[rn-i18n-gate] PASS (${files.length} files scanned, 0 violations)`);
