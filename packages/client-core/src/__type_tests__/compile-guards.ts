// Compile-time negative type tests verified by `tsc -p tsconfig.json --noEmit`.
// If any @ts-expect-error stops erroring, TypeScript fails the build (TS2578).
import { t } from "../i18n/runtime.js";

// Valid plain key (must compile cleanly)
export const validPlain: string = t("zh", "nav.newSession");

// Valid template key with exact params (must compile cleanly)
export const validTemplate: string = t("en", "session.selectedCount", { count: 3 });

// Valid multi-locale lookup across all 9 locales
export const validJa: string = t("ja", "brand.cockpitTitle");
export const validZhHant: string = t("zh-Hant", "brand.cockpitTitle");
export const validEs: string = t("es", "brand.cockpitTitle");
export const validKo: string = t("ko", "brand.cockpitTitle");
export const validFr: string = t("fr", "brand.cockpitTitle");
export const validDe: string = t("de", "brand.cockpitTitle");
export const validPt: string = t("pt", "brand.cockpitTitle");

// 1. Typo / unknown key must be rejected at compile time
// @ts-expect-error Unknown translation key must fail typecheck
export const badUnknownKey = t("zh", "nav.nonExistentKey");

// 2. Template key missing required params must be rejected at compile time
// @ts-expect-error Template key requires its placeholder parameter object
export const badMissingParams = t("en", "session.selectedCount");

// 3. Template key with wrong parameter name must be rejected at compile time
// @ts-expect-error Wrong placeholder parameter name must fail typecheck
export const badWrongParamName = t("en", "session.selectedCount", { total: 3 });

// 4. Plain key with unexpected params must be rejected at compile time
// @ts-expect-error Plain key must not accept template parameters
export const badUnexpectedParams = t("zh", "nav.newSession", { count: 1 });

// 5. Unsupported locale code must be rejected at compile time
// @ts-expect-error Non-standard locale code zh-TW must be rejected in favor of zh-Hant
export const badLocaleCode = t("zh-TW", "nav.newSession");
