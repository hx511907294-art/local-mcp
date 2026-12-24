import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const mobileDir = path.resolve(here, "..");
const repoRoot = path.resolve(mobileDir, "..");
const copyPath = path.join(repoRoot, "src", "ui", "copy.js");
const outDir = path.join(mobileDir, "assets", "i18n");

const mod = await import(`${pathToFileURL(copyPath).href}?t=${Date.now()}`);
const locales = mod.UI_LOCALES || {};
const supported = Object.keys(locales);
if (supported.length === 0) {
  throw new Error("No UI_LOCALES exported from src/ui/copy.js");
}

fs.mkdirSync(outDir, { recursive: true });
for (const code of supported) {
  const full = locales[code] || {};
  const trimmed = { ...full };
  if (trimmed.desktop && typeof trimmed.desktop === "object") {
    trimmed.desktop = {
      about: {
        stateLabels: trimmed.desktop.about?.stateLabels || {},
      },
    };
  }
  const dest = path.join(outDir, `${code}.json`);
  fs.writeFileSync(dest, JSON.stringify(trimmed, null, 2) + "\n", "utf8");
}

console.log(`Synced ${supported.length} locales from src/ui/copy.js -> ${path.relative(repoRoot, outDir)} (${supported.join(", ")})`);
