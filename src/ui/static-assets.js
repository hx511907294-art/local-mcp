import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import path from "node:path";

const DEFAULT_CSP =
  "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-src 'self'";

export const UI_STATIC_ASSET_DEFS = Object.freeze([
  { routePath: "/remote/chat", relFile: "index.html", root: "public", contentType: "text/html; charset=utf-8", kind: "html" },
  { routePath: "/assets/styles.css", relFile: "styles.css", root: "public", contentType: "text/css; charset=utf-8", kind: "css" },
  { routePath: "/assets/theme-init.js", relFile: "theme-init.js", root: "public", contentType: "application/javascript; charset=utf-8", kind: "js" },
  { routePath: "/assets/app.js", relFile: "app.js", root: "public", contentType: "application/javascript; charset=utf-8", kind: "js" },
  { routePath: "/assets/markdown.js", relFile: "markdown.js", root: "public", contentType: "application/javascript; charset=utf-8", kind: "js" },
  { routePath: "/assets/media-preview.js", relFile: "media-preview.js", root: "public", contentType: "application/javascript; charset=utf-8", kind: "js" },
  { routePath: "/assets/markdown-parser.js", relFile: "markdown-parser.js", root: "public", contentType: "application/javascript; charset=utf-8", kind: "js" },
  { routePath: "/assets/preview-routing.js", relFile: "preview-routing.js", root: "public", contentType: "application/javascript; charset=utf-8", kind: "js" },
  { routePath: "/assets/syntax-highlight.js", relFile: "syntax-highlight.js", root: "public", contentType: "application/javascript; charset=utf-8", kind: "js" },
  { routePath: "/assets/code-editor-helpers.js", relFile: "code-editor-helpers.js", root: "public", contentType: "application/javascript; charset=utf-8", kind: "js" },
  { routePath: "/assets/secret-env-helpers.js", relFile: "secret-env-helpers.js", root: "public", contentType: "application/javascript; charset=utf-8", kind: "js" },
  { routePath: "/assets/turn-timeline.js", relFile: "turn-timeline.js", root: "public", contentType: "application/javascript; charset=utf-8", kind: "js" },
  { routePath: "/assets/session-context-helpers.js", relFile: "session-context-helpers.js", root: "public", contentType: "application/javascript; charset=utf-8", kind: "js" },
  { routePath: "/assets/composer-attachments.js", relFile: "composer-attachments.js", root: "public", contentType: "application/javascript; charset=utf-8", kind: "js" },
  { routePath: "/assets/toast-queue.js", relFile: "toast-queue.js", root: "public", contentType: "application/javascript; charset=utf-8", kind: "js" },
  { routePath: "/assets/copy.js", relFile: "copy.js", root: "ui", contentType: "application/javascript; charset=utf-8", kind: "js" },
  { routePath: "/assets/manifest.json", relFile: "manifest.json", root: "public", contentType: "application/manifest+json; charset=utf-8", kind: "manifest" },
  { routePath: "/assets/icon.svg", relFile: "icon.svg", root: "public", contentType: "image/svg+xml; charset=utf-8", kind: "binary" },
  { routePath: "/assets/favicon.png", relFile: "favicon.png", root: "public", contentType: "image/png", kind: "binary" },
  { routePath: "/assets/favicon.ico", relFile: "favicon.ico", root: "public", contentType: "image/x-icon", kind: "binary" },
  { routePath: "/assets/fonts/chakra-petch-500.woff2", relFile: "fonts/chakra-petch-500.woff2", root: "public", contentType: "font/woff2", kind: "binary" },
  { routePath: "/assets/fonts/chakra-petch-600.woff2", relFile: "fonts/chakra-petch-600.woff2", root: "public", contentType: "font/woff2", kind: "binary" },
  { routePath: "/assets/fonts/chakra-petch-700.woff2", relFile: "fonts/chakra-petch-700.woff2", root: "public", contentType: "font/woff2", kind: "binary" },
]);

function computeStrongEtag(buf) {
  return `"${createHash("sha256").update(buf).digest("hex").slice(0, 16)}"`;
}

export function matchesIfNoneMatch(headerVal, etag) {
  if (!headerVal || !etag) return false;
  const raw = String(headerVal).trim();
  if (!raw) return false;
  if (raw === "*") return true;
  const normalizedTarget = String(etag).replace(/^W\//i, "");
  for (const part of raw.split(",")) {
    const candidate = part.trim().replace(/^W\//i, "");
    if (candidate && candidate === normalizedTarget) return true;
  }
  return false;
}

export function rewriteHtmlWithVersion(html, version) {
  let out = String(html || "").replace(
    /\b(src|href)=(["'])(\/assets\/[^"'?#]+)\2/g,
    (_, attr, quote, assetPath) => `${attr}=${quote}${assetPath}?v=${version}${quote}`
  );
  const metaTag = `<meta name="lmcp-ui-version" content="${version}" />`;
  if (/<meta\s+name=["']lmcp-ui-version["'][^>]*>/i.test(out)) {
    out = out.replace(/<meta\s+name=["']lmcp-ui-version["'][^>]*>/i, metaTag);
  } else if (/<\/head>/i.test(out)) {
    out = out.replace(/<\/head>/i, `  ${metaTag}\n</head>`);
  }
  return out;
}

export function rewriteJsImportsWithVersion(source, version) {
  let out = String(source || "");
  out = out.replace(
    /(\bfrom\s*["'])((?:\/assets\/|\.\/)[A-Za-z0-9_.-]+\.js)(["'])/g,
    (_, prefix, spec, quote) => `${prefix}${spec}?v=${version}${quote}`
  );
  out = out.replace(
    /((?:^|[;\r\n])\s*import\s*["'])((?:\/assets\/|\.\/)[A-Za-z0-9_.-]+\.js)(["'])/g,
    (_, prefix, spec, quote) => `${prefix}${spec}?v=${version}${quote}`
  );
  out = out.replace(
    /(\bimport\s*\(\s*["'])((?:\/assets\/|\.\/)[A-Za-z0-9_.-]+\.js)(["']\s*\))/g,
    (_, prefix, spec, suffix) => `${prefix}${spec}?v=${version}${suffix}`
  );
  return out;
}

export function rewriteCssUrlsWithVersion(css, version) {
  return String(css || "").replace(
    /\burl\(\s*(["']?)(\/assets\/[^"')?#]+)\1\s*\)/g,
    (_, quote, assetPath) => {
      const q = quote || '"';
      return `url(${q}${assetPath}?v=${version}${q})`;
    }
  );
}

export function rewriteManifestWithVersion(rawJson, version) {
  return String(rawJson || "").replace(
    /"(\/assets\/icon\.svg)"/g,
    `"/assets/icon.svg?v=${version}"`
  );
}

function buildRewrittenContent(def, rawBuf, version) {
  if (def.kind === "html") {
    return Buffer.from(rewriteHtmlWithVersion(rawBuf.toString("utf8"), version), "utf8");
  }
  if (def.kind === "js") {
    return Buffer.from(rewriteJsImportsWithVersion(rawBuf.toString("utf8"), version), "utf8");
  }
  if (def.kind === "css") {
    return Buffer.from(rewriteCssUrlsWithVersion(rawBuf.toString("utf8"), version), "utf8");
  }
  if (def.kind === "manifest") {
    return Buffer.from(rewriteManifestWithVersion(rawBuf.toString("utf8"), version), "utf8");
  }
  return rawBuf;
}

export function createUiStaticAssets({ publicDir, uiDir }) {
  const trackedAssets = UI_STATIC_ASSET_DEFS.map((def) => ({
    ...def,
    fullPath: path.join(def.root === "ui" ? uiDir : publicDir, def.relFile),
  }));
  const byRelFile = new Map(trackedAssets.map((def) => [def.relFile, def]));

  let cachedSnapshot = null;

  function computeSnapshot() {
    const statSigParts = [];
    const available = [];

    for (const def of trackedAssets) {
      try {
        const st = statSync(def.fullPath, { bigint: true });
        if (!st.isFile()) {
          statSigParts.push(`${def.relFile}:missing`);
          continue;
        }
        statSigParts.push(`${def.relFile}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`);
        available.push(def);
      } catch {
        statSigParts.push(`${def.relFile}:missing`);
      }
    }

    const signature = statSigParts.join("|");
    if (cachedSnapshot && cachedSnapshot.signature === signature) {
      return cachedSnapshot;
    }

    const globalHasher = createHash("sha256");
    const rawEntries = [];

    for (const def of available) {
      try {
        const rawBuf = readFileSync(def.fullPath);
        globalHasher.update(def.relFile);
        globalHasher.update("\0");
        globalHasher.update(rawBuf);
        globalHasher.update("\0");
        rawEntries.push({ def, rawBuf });
      } catch {
        // Ignore transient read race; next request will re-stat cleanly.
      }
    }

    const version = globalHasher.digest("hex").slice(0, 10);
    const entries = new Map();

    for (const { def, rawBuf } of rawEntries) {
      const content = buildRewrittenContent(def, rawBuf, version);
      entries.set(def.relFile, {
        content,
        contentType: def.contentType,
        etag: computeStrongEtag(content),
      });
    }

    const versionJson = Buffer.from(JSON.stringify({ version }), "utf8");
    const versionEntry = {
      content: versionJson,
      contentType: "application/json; charset=utf-8",
      etag: computeStrongEtag(versionJson),
    };

    cachedSnapshot = {
      signature,
      version,
      entries,
      versionEntry,
    };
    return cachedSnapshot;
  }

  function buildCacheHeaders({ tier, etag }) {
    if (tier === "immutable") {
      return {
        "Cache-Control": "public, max-age=31536000, immutable",
        "CDN-Cache-Control": "public, max-age=31536000, immutable",
        "Cloudflare-CDN-Cache-Control": "public, max-age=31536000, immutable",
        ETag: etag,
      };
    }
    return {
      "Cache-Control": "no-cache, must-revalidate",
      Pragma: "no-cache",
      "CDN-Cache-Control": "no-store",
      "Cloudflare-CDN-Cache-Control": "no-store",
      ETag: etag,
    };
  }

  function sendEntry(req, res, entry, { tier, securityHeaders, includeCsp }) {
    const cacheHeaders = buildCacheHeaders({ tier, etag: entry.etag });
    const baseHeaders = {
      ...securityHeaders,
      ...cacheHeaders,
      ...(includeCsp ? { "Content-Security-Policy": DEFAULT_CSP } : {}),
    };

    if (matchesIfNoneMatch(req.headers?.["if-none-match"], entry.etag)) {
      res.writeHead(304, baseHeaders);
      res.end();
      return;
    }

    res.writeHead(200, {
      ...baseHeaders,
      "Content-Type": entry.contentType,
      "Content-Length": String(entry.content.length),
    });
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    res.end(entry.content);
  }

  function serveAsset(req, res, url, relFile, { securityHeaders }) {
    const snapshot = computeSnapshot();
    const entry = snapshot.entries.get(relFile);
    if (!entry) {
      res.writeHead(404, securityHeaders).end("Not Found");
      return;
    }
    const def = byRelFile.get(relFile);
    const reqVersion = url?.searchParams?.get("v") || "";
    const isHtmlEntry = def?.kind === "html";
    const tier = !isHtmlEntry && reqVersion && reqVersion === snapshot.version ? "immutable" : "revalidate";
    sendEntry(req, res, entry, { tier, securityHeaders, includeCsp: true });
  }

  function serveVersionManifest(req, res, { securityHeaders }) {
    const snapshot = computeSnapshot();
    sendEntry(req, res, snapshot.versionEntry, {
      tier: "revalidate",
      securityHeaders,
      includeCsp: false,
    });
  }

  function getVersion() {
    return computeSnapshot().version;
  }

  return {
    getVersion,
    serveAsset,
    serveVersionManifest,
  };
}
