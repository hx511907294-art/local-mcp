import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, "../ui/public");
const MAX_CUSTOM_ICON_BYTES = 2 * 1024 * 1024;

export const FAVICON_ROUTE_PATHS = new Set([
  "/favicon.ico",
  "/favicon.png",
  "/apple-touch-icon.png",
  "/apple-touch-icon-precomposed.png",
  "/favicon.svg",
]);

let defaultAssetsCache = null;

function loadDefaultAssets() {
  if (defaultAssetsCache) return defaultAssetsCache;
  defaultAssetsCache = {
    ico: readFileSync(path.join(PUBLIC_DIR, "favicon.ico")),
    png: readFileSync(path.join(PUBLIC_DIR, "favicon.png")),
    svg: readFileSync(path.join(PUBLIC_DIR, "icon.svg")),
  };
  return defaultAssetsCache;
}

function wrapPngAsIco(pngBuf) {
  const header = Buffer.alloc(22);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(1, 4);
  // Width/height 0 means 256 (standard PNG-in-ICO convention)
  header[6] = 0;
  header[7] = 0;
  header[8] = 0;
  header[9] = 0;
  header.writeUInt16LE(1, 10);
  header.writeUInt16LE(32, 12);
  header.writeUInt32LE(pngBuf.length, 14);
  header.writeUInt32LE(22, 18);
  return Buffer.concat([header, pngBuf]);
}

function detectMimeByExtOrMagic(filePath, buf) {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return "image/png";
  }
  if (buf.length >= 4 && buf[0] === 0x00 && buf[1] === 0x00 && buf[2] === 0x01 && buf[3] === 0x00) {
    return "image/x-icon";
  }
  const ext = path.extname(String(filePath || "")).toLowerCase();
  if (ext === ".svg") return "image/svg+xml; charset=utf-8";
  if (ext === ".webp") return "image/webp";
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  if (ext === ".ico") return "image/x-icon";
  return "image/png";
}

function resolveCustomIcon(state = {}, pathname = "/favicon.png") {
  const candidates = [];
  const configured = String(state?.customIconPath || process.env.LOCAL_MCP_CUSTOM_ICON || "").trim();
  if (configured) candidates.push(configured);
  const homeDir = os.homedir();
  if (homeDir) {
    const iconDir = path.join(homeDir, ".local-mcp");
    if (pathname === "/favicon.ico") {
      candidates.push(
        path.join(iconDir, "custom-icon.ico"),
        path.join(iconDir, "custom-icon.png"),
        path.join(iconDir, "custom-icon.svg")
      );
    } else if (pathname === "/favicon.svg") {
      candidates.push(
        path.join(iconDir, "custom-icon.svg"),
        path.join(iconDir, "custom-icon.png"),
        path.join(iconDir, "custom-icon.ico")
      );
    } else {
      candidates.push(
        path.join(iconDir, "custom-icon.png"),
        path.join(iconDir, "custom-icon.ico"),
        path.join(iconDir, "custom-icon.svg")
      );
    }
  }
  for (const filePath of candidates) {
    try {
      if (!existsSync(filePath)) continue;
      const st = statSync(filePath);
      if (!st.isFile() || st.size === 0 || st.size > MAX_CUSTOM_ICON_BYTES) continue;
      const buf = readFileSync(filePath);
      return { buf, mime: detectMimeByExtOrMagic(filePath, buf) };
    } catch {
      continue;
    }
  }
  return null;
}

export function resolveFaviconPayload(pathname, state = {}) {
  const custom = resolveCustomIcon(state, pathname);
  const defaults = loadDefaultAssets();

  if (pathname === "/favicon.svg") {
    if (custom && custom.mime.startsWith("image/svg+xml")) {
      return { body: custom.buf, contentType: "image/svg+xml; charset=utf-8" };
    }
    return { body: defaults.svg, contentType: "image/svg+xml; charset=utf-8" };
  }

  if (pathname === "/favicon.ico") {
    if (custom) {
      if (custom.mime === "image/x-icon") return { body: custom.buf, contentType: "image/x-icon" };
      if (custom.mime === "image/png") return { body: wrapPngAsIco(custom.buf), contentType: "image/x-icon" };
    }
    return { body: defaults.ico, contentType: "image/x-icon" };
  }

  // /favicon.png, /apple-touch-icon.png, /apple-touch-icon-precomposed.png
  if (custom && !custom.mime.startsWith("image/svg+xml") && custom.mime !== "image/x-icon") {
    return { body: custom.buf, contentType: custom.mime };
  }
  return { body: defaults.png, contentType: "image/png" };
}

export function handleFaviconRequest(req, res, url, state = {}) {
  if ((req.method !== "GET" && req.method !== "HEAD") || !FAVICON_ROUTE_PATHS.has(url.pathname)) {
    return false;
  }
  const { body, contentType } = resolveFaviconPayload(url.pathname, state);
  const etag = `"${createHash("sha256").update(body).digest("hex").slice(0, 16)}"`;
  const headers = {
    "content-type": contentType,
    "content-length": String(body.length),
    etag,
    "cache-control": "public, max-age=300, must-revalidate",
    "access-control-allow-origin": "*",
    "x-content-type-options": "nosniff",
  };
  if (String(req.headers["if-none-match"] || "").trim() === etag) {
    res.writeHead(304, headers).end();
    return true;
  }
  res.writeHead(200, headers);
  if (req.method === "HEAD") {
    res.end();
  } else {
    res.end(body);
  }
  return true;
}

export function buildServerIcons(state = {}) {
  let origin = "";
  const rawPublic = String(state?.publicMcpUrl || "").trim();
  if (rawPublic) {
    try {
      origin = new URL(rawPublic).origin;
    } catch {
      origin = "";
    }
  }
  return [
    { src: `${origin}/favicon.png`, mimeType: "image/png", sizes: ["192x192"] },
    { src: `${origin}/favicon.svg`, mimeType: "image/svg+xml", sizes: ["any"] },
  ];
}
