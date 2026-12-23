import test from "node:test";
import { runI18nDomAudit } from "./helpers/i18n-dom-audit-helpers.mjs";

test("Playwright DOM overflow and font/control clipping audit across all 9 languages on Web Cockpit and Android", async (t) => {
  await runI18nDomAudit(t, { mode: "cockpit_android" });
});
