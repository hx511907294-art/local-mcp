// Dependency-free declarative A2UI 1.0 renderer and security boundary for LocalMCP.
// Implements core A2UI v1.0 wire envelopes (createSurface, updateComponents,
// updateDataModel, deleteSurface, callRendererFunction), Basic Catalog v1.0
// primitives (Card, Column, Row, List, Divider, Text, TextField, CheckBox,
// ChoicePicker, Button), LocalMCP extension primitives (Form, Table), and
// MCP application/a2ui+json embedded resource passthrough.

export const A2UI_PROTOCOL_VERSION = "1.0";
export const A2UI_MIME_TYPE = "application/a2ui+json";
export const A2UI_BASIC_CATALOG_ID = "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json";
export const A2UI_MCP_CATALOG_ID = "https://a2ui.org/specification/v1_0/catalogs/mcp/catalog.json";
export const A2UI_LOCALMCP_CATALOG_ID = "https://localmcp.net/a2ui/catalog/v1";

export const A2UI_LIMITS = Object.freeze({
  maxBytes: 65536,
  maxDepth: 16,
  maxComponents: 120,
  maxMessages: 64,
  maxTableRows: 200,
  maxTableCols: 20,
  maxListItems: 100,
  maxRenderedNodes: 480,
  maxTextLength: 4000,
  maxUrlLength: 2048,
});

export const A2UI_DEFAULT_LABELS = Object.freeze({
  badge: "A2UI",
  draftFilled: "Filled composer draft (not sent)",
  actionBlocked: "Blocked action without direct user activation",
  validationFailed: "Please complete required fields",
  openUrlBlocked: "Blocked unsafe link",
  unsupportedComponent: "Unsupported component: {name}",
  tableEmpty: "No rows",
  defaultAction: "Submit action",
  rawJsonLabel: "Raw JSON",
});

export const A2UI_FUNCTION_POLICIES = Object.freeze({
  required: Object.freeze({ returnType: "validationResult", allowedCallers: "rendererOnly", requiresUserActivation: false }),
  length: Object.freeze({ returnType: "validationResult", allowedCallers: "rendererOnly", requiresUserActivation: false }),
  numeric: Object.freeze({ returnType: "validationResult", allowedCallers: "rendererOnly", requiresUserActivation: false }),
  email: Object.freeze({ returnType: "validationResult", allowedCallers: "rendererOnly", requiresUserActivation: false }),
  formatString: Object.freeze({ returnType: "string", allowedCallers: "rendererOnly", requiresUserActivation: false }),
  and: Object.freeze({ returnType: "boolean", allowedCallers: "rendererOnly", requiresUserActivation: false }),
  or: Object.freeze({ returnType: "boolean", allowedCallers: "rendererOnly", requiresUserActivation: false }),
  not: Object.freeze({ returnType: "boolean", allowedCallers: "rendererOnly", requiresUserActivation: false }),
  openUrl: Object.freeze({ returnType: "void", allowedCallers: "rendererOnly", requiresUserActivation: true }),
  dispatchAction: Object.freeze({ returnType: "void", allowedCallers: "rendererOnly", requiresUserActivation: true }),
});

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const ALLOWED_CALLERS_SET = new Set(["rendererOnly", "agentOnly", "rendererOrAgent"]);
const ALLOWED_JUSTIFY = new Set(["start", "center", "end", "spaceBetween", "spaceAround", "spaceEvenly", "stretch"]);
const ALLOWED_ALIGN = new Set(["start", "center", "end", "stretch"]);
const ALLOWED_BUTTON_VARIANTS = new Set(["default", "primary", "borderless"]);
const ALLOWED_TEXT_VARIANTS = new Set(["caption", "body"]);
const ALLOWED_FIELD_VARIANTS = new Set(["shortText", "longText", "number", "obscured"]);
const A2UI_FENCE_LANG_RE = /^(?:application\/a2ui\+json|a2ui\+json|a2ui)(?:\s|$)/i;
const COMPONENT_ID_RE = /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/;
const SIMPLE_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const TEXT_ENCODER = new TextEncoder();

export function isForbiddenObjectKey(key) {
  return FORBIDDEN_KEYS.has(String(key ?? ""));
}

export function isA2uiFenceLang(rawLang) {
  return A2UI_FENCE_LANG_RE.test(String(rawLang || "").trim());
}

export function escapeA2uiHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function clampText(value, maxLen = A2UI_LIMITS.maxTextLength) {
  const s = String(value ?? "");
  return s.length > maxLen ? `${s.slice(0, maxLen)}...` : s;
}

function formatLabelTemplate(template, vars = {}) {
  return String(template || "").replace(/\{([a-zA-Z0-9_]+)\}/g, (_, k) =>
    Object.prototype.hasOwnProperty.call(vars, k) ? String(vars[k] ?? "") : ""
  );
}

function isPlainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function utf8ByteLength(text) {
  return TEXT_ENCODER.encode(String(text ?? "")).length;
}

export function sanitizeA2uiUrl(rawUrl) {
  const raw = String(rawUrl ?? "").trim();
  if (!raw || raw.length > A2UI_LIMITS.maxUrlLength) return "";
  if (/[\u0000-\u001f\u007f]/.test(raw)) return "";
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
    if (parsed.username || parsed.password) return "";
    return parsed.href;
  } catch {
    return "";
  }
}

export function validateFunctionPolicy(name, policy) {
  if (!policy || typeof policy !== "object") {
    return { ok: false, code: "INVALID_POLICY", message: `Invalid function policy for '${name}'.` };
  }
  const allowedCallers = policy.allowedCallers ?? "rendererOnly";
  if (!ALLOWED_CALLERS_SET.has(allowedCallers)) {
    return { ok: false, code: "INVALID_ALLOWED_CALLERS", message: `Invalid allowedCallers '${allowedCallers}' for '${name}'.` };
  }
  const requiresUserActivation = Boolean(policy.requiresUserActivation);
  // A2UI v1.0 catalog_definition.json invariant: requiresUserActivation: true requires allowedCallers: "rendererOnly".
  if (requiresUserActivation && allowedCallers !== "rendererOnly") {
    return {
      ok: false,
      code: "INVALID_ACTIVATION_POLICY",
      message: `Function '${name}' sets requiresUserActivation=true and must declare allowedCallers='rendererOnly'.`,
    };
  }
  return { ok: true, policy: Object.freeze({ ...policy, allowedCallers, requiresUserActivation }) };
}

export function buildA2uiCatalogRegistry(customFunctions = null) {
  const registry = Object.create(null);
  const sources = [A2UI_FUNCTION_POLICIES];
  if (customFunctions && isPlainObject(customFunctions)) sources.push(customFunctions);
  for (const src of sources) {
    for (const key of Object.keys(src)) {
      if (isForbiddenObjectKey(key)) {
        throw new Error(`Forbidden function name: ${key}`);
      }
      const checked = validateFunctionPolicy(key, src[key]);
      if (!checked.ok) {
        throw new Error(checked.message);
      }
      registry[key] = checked.policy;
    }
  }
  return Object.freeze(registry);
}

export function authorizeFunctionCall({
  functionName,
  caller = "renderer",
  userActivated = false,
  catalog = A2UI_FUNCTION_POLICIES,
} = {}) {
  const name = String(functionName || "").trim();
  if (!name || isForbiddenObjectKey(name) || !Object.prototype.hasOwnProperty.call(catalog, name)) {
    return {
      ok: false,
      code: "UNKNOWN_FUNCTION",
      message: `Function '${name || "unknown"}' is not registered in the allowed catalog.`,
    };
  }
  const checked = validateFunctionPolicy(name, catalog[name]);
  if (!checked.ok) {
    return { ok: false, code: checked.code, message: checked.message };
  }
  const { allowedCallers, requiresUserActivation } = checked.policy;
  if (caller === "agent" && allowedCallers === "rendererOnly") {
    return {
      ok: false,
      code: "CALLER_NOT_ALLOWED",
      message: `Function '${name}' cannot be called by agent (allowedCallers is rendererOnly).`,
    };
  }
  if (caller === "renderer" && allowedCallers === "agentOnly") {
    return {
      ok: false,
      code: "CALLER_NOT_ALLOWED",
      message: `Function '${name}' cannot be called by renderer (allowedCallers is agentOnly).`,
    };
  }
  if (requiresUserActivation && userActivated !== true) {
    return {
      ok: false,
      code: "USER_ACTIVATION_REQUIRED",
      message: `Function '${name}' requires direct user activation (isTrusted click).`,
    };
  }
  return { ok: true, policy: checked.policy };
}

function cloneSafeValue(value, depth = 0, maxDepth = A2UI_LIMITS.maxDepth) {
  if (depth > maxDepth) {
    throw new RangeError("MAX_DEPTH_EXCEEDED");
  }
  if (value === null || value === undefined) return value;
  const t = typeof value;
  if (t === "string" || t === "number" || t === "boolean") {
    if (t === "number" && !Number.isFinite(value)) return null;
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => cloneSafeValue(item, depth + 1, maxDepth));
  }
  if (isPlainObject(value)) {
    const out = Object.create(null);
    for (const key of Object.keys(value)) {
      if (isForbiddenObjectKey(key)) {
        throw new Error("FORBIDDEN_KEY");
      }
      out[key] = cloneSafeValue(value[key], depth + 1, maxDepth);
    }
    return out;
  }
  return null;
}

function toJsonSafeObject(value, depth = 0, maxDepth = A2UI_LIMITS.maxDepth) {
  if (depth > maxDepth) return null;
  if (value === null || value === undefined) return value;
  const t = typeof value;
  if (t === "string" || t === "number" || t === "boolean") {
    return t === "number" && !Number.isFinite(value) ? null : value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => toJsonSafeObject(item, depth + 1, maxDepth));
  }
  if (isPlainObject(value)) {
    const out = {};
    for (const key of Object.keys(value)) {
      if (isForbiddenObjectKey(key)) continue;
      out[key] = toJsonSafeObject(value[key], depth + 1, maxDepth);
    }
    return out;
  }
  return null;
}

function assertMaxDepth(value, maxDepth = A2UI_LIMITS.maxDepth) {
  const stack = [{ node: value, depth: 0 }];
  while (stack.length > 0) {
    const { node, depth } = stack.pop();
    if (depth > maxDepth) return false;
    if (!node || typeof node !== "object") continue;
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i += 1) {
        if (node[i] && typeof node[i] === "object") {
          stack.push({ node: node[i], depth: depth + 1 });
        }
      }
    } else {
      for (const key of Object.keys(node)) {
        if (isForbiddenObjectKey(key)) {
          throw new Error("FORBIDDEN_KEY");
        }
        const child = node[key];
        if (child && typeof child === "object") {
          stack.push({ node: child, depth: depth + 1 });
        }
      }
    }
  }
  return true;
}

export function safeJsonParseBounded(rawText, { maxBytes = A2UI_LIMITS.maxBytes, maxDepth = A2UI_LIMITS.maxDepth } = {}) {
  if (typeof rawText !== "string") {
    return { ok: false, code: "NOT_STRING", message: "Expected JSON string." };
  }
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { ok: false, code: "EMPTY", message: "Empty JSON payload." };
  }
  if (utf8ByteLength(trimmed) > maxBytes) {
    return { ok: false, code: "PAYLOAD_TOO_LARGE", message: `A2UI payload exceeds ${maxBytes} bytes.` };
  }
  let forbiddenHit = false;
  let parsed;
  try {
    parsed = JSON.parse(trimmed, (key, val) => {
      if (key && isForbiddenObjectKey(key)) {
        forbiddenHit = true;
        return undefined;
      }
      return val;
    });
  } catch {
    return { ok: false, code: "INVALID_JSON", message: "Malformed JSON payload." };
  }
  if (forbiddenHit) {
    return { ok: false, code: "FORBIDDEN_KEY", message: "Rejected forbidden object key." };
  }
  if (!parsed || typeof parsed !== "object") {
    return { ok: false, code: "INVALID_ROOT", message: "A2UI JSON root must be an object or array." };
  }
  try {
    if (!assertMaxDepth(parsed, maxDepth)) {
      return { ok: false, code: "MAX_DEPTH_EXCEEDED", message: `A2UI JSON exceeds max depth ${maxDepth}.` };
    }
    const safeValue = cloneSafeValue(parsed, 0, maxDepth);
    return { ok: true, value: safeValue };
  } catch (err) {
    const code = err?.message === "FORBIDDEN_KEY" ? "FORBIDDEN_KEY" : "MAX_DEPTH_EXCEEDED";
    return { ok: false, code, message: String(err?.message || code) };
  }
}

function unescapePointerSegment(seg) {
  return String(seg).replaceAll("~1", "/").replaceAll("~0", "~");
}

function splitPointerSegments(pointer) {
  const raw = String(pointer ?? "").trim();
  if (!raw || raw === "/") return [];
  const normalized = raw.startsWith("/") ? raw.slice(1) : raw;
  return normalized.split("/").map(unescapePointerSegment);
}

export function resolveJsonPointer(rootModel, pointer, scope = null) {
  const raw = String(pointer ?? "").trim();
  if (!raw || raw === "/") {
    return scope !== null && !raw ? scope : rootModel;
  }
  const isAbsolute = raw.startsWith("/");
  let cur = isAbsolute ? rootModel : scope !== null ? scope : rootModel;
  const segments = splitPointerSegments(raw);
  for (const seg of segments) {
    if (isForbiddenObjectKey(seg)) return undefined;
    if (cur === null || cur === undefined || typeof cur !== "object") return undefined;
    if (Array.isArray(cur)) {
      if (!/^\d+$/.test(seg)) return undefined;
      const idx = Number(seg);
      if (idx < 0 || idx >= cur.length) return undefined;
      cur = cur[idx];
    } else if (Object.prototype.hasOwnProperty.call(cur, seg)) {
      cur = cur[seg];
    } else {
      return undefined;
    }
  }
  return cur;
}

export function setJsonPointer(rootModel, pointer, value) {
  const raw = String(pointer ?? "").trim();
  if (!raw || raw === "/") {
    if (value === null) return Object.create(null);
    return isPlainObject(value) ? cloneSafeValue(value) : Object.create(null);
  }
  const segments = splitPointerSegments(raw);
  for (const seg of segments) {
    if (!seg || isForbiddenObjectKey(seg)) {
      return rootModel;
    }
  }
  const nextRoot = isPlainObject(rootModel) ? cloneSafeValue(rootModel) : Object.create(null);
  let cur = nextRoot;
  for (let i = 0; i < segments.length - 1; i += 1) {
    const seg = segments[i];
    if (!Object.prototype.hasOwnProperty.call(cur, seg) || !isPlainObject(cur[seg])) {
      cur[seg] = Object.create(null);
    }
    cur = cur[seg];
  }
  const leaf = segments[segments.length - 1];
  if (value === null) {
    delete cur[leaf];
  } else {
    cur[leaf] = cloneSafeValue(value);
  }
  return nextRoot;
}

function isDataBinding(val) {
  return isPlainObject(val) && typeof val["@path"] === "string" && Object.keys(val).length === 1;
}

function isFunctionCall(val) {
  return isPlainObject(val) && typeof val["@call"] === "string";
}

function isA2uiMessageObject(obj) {
  if (!isPlainObject(obj)) return false;
  if (obj.version !== A2UI_PROTOCOL_VERSION) return false;
  return Boolean(
    isPlainObject(obj.createSurface) ||
      isPlainObject(obj.updateComponents) ||
      isPlainObject(obj.updateDataModel) ||
      isPlainObject(obj.deleteSurface) ||
      isPlainObject(obj.callRendererFunction) ||
      isPlainObject(obj.agentFunctionResponse)
  );
}

function unwrapA2uiMessagesFromCandidate(candidate) {
  if (Array.isArray(candidate)) {
    if (candidate.length === 0) return null;
    if (candidate.every(isA2uiMessageObject)) return candidate;
    return null;
  }
  if (isA2uiMessageObject(candidate)) {
    return [candidate];
  }
  if (isPlainObject(candidate) && Array.isArray(candidate.messages) && candidate.messages.length > 0) {
    if (candidate.messages.every(isA2uiMessageObject)) return candidate.messages;
  }
  return null;
}

function normalizeMaybeJson(raw, opts) {
  if (typeof raw === "string") {
    const parsed = safeJsonParseBounded(raw, opts);
    if (!parsed.ok) return { ok: false, code: parsed.code, message: parsed.message };
    return { ok: true, value: parsed.value };
  }
  if (raw && typeof raw === "object") {
    try {
      const encoded = JSON.stringify(raw);
      if (encoded === undefined) return { ok: false, code: "INVALID_JSON", message: "Non-serializable payload." };
      return safeJsonParseBounded(encoded, opts);
    } catch {
      return { ok: false, code: "INVALID_JSON", message: "Non-serializable payload." };
    }
  }
  return { ok: false, code: "INVALID_INPUT", message: "Unsupported input." };
}

function extractMessagesFromEmbeddedBlock(block, opts) {
  if (!isPlainObject(block)) return null;
  // Standard MCP embedded resource: { type: "resource", resource: { mimeType: "application/a2ui+json", text } }
  if (block.type === "resource" && isPlainObject(block.resource)) {
    const res = block.resource;
    const mime = String(res.mimeType || "").toLowerCase();
    if (mime === A2UI_MIME_TYPE && typeof res.text === "string") {
      const parsed = safeJsonParseBounded(res.text, opts);
      if (!parsed.ok) return { ok: false, source: "mcp-resource", code: parsed.code, message: parsed.message };
      const msgs = unwrapA2uiMessagesFromCandidate(parsed.value);
      if (msgs) return { ok: true, source: "mcp-resource", uri: typeof res.uri === "string" ? res.uri : "", messages: msgs };
      return { ok: false, source: "mcp-resource", code: "INVALID_ENVELOPE", message: "MCP A2UI resource did not contain valid v1.0 messages." };
    }
  }
  // Direct resource object with mimeType: "application/a2ui+json"
  if (String(block.mimeType || "").toLowerCase() === A2UI_MIME_TYPE && typeof block.text === "string") {
    const parsed = safeJsonParseBounded(block.text, opts);
    if (!parsed.ok) return { ok: false, source: "mcp-resource", code: parsed.code, message: parsed.message };
    const msgs = unwrapA2uiMessagesFromCandidate(parsed.value);
    if (msgs) return { ok: true, source: "mcp-resource", uri: typeof block.uri === "string" ? block.uri : "", messages: msgs };
    return { ok: false, source: "mcp-resource", code: "INVALID_ENVELOPE", message: "A2UI text payload did not contain valid v1.0 messages." };
  }
  // Text block carrying _meta.mimeType === "application/a2ui+json"
  if (
    block.type === "text" &&
    typeof block.text === "string" &&
    isPlainObject(block._meta) &&
    String(block._meta.mimeType || "").toLowerCase() === A2UI_MIME_TYPE
  ) {
    const parsed = safeJsonParseBounded(block.text, opts);
    if (!parsed.ok) return { ok: false, source: "mcp-meta", code: parsed.code, message: parsed.message };
    const msgs = unwrapA2uiMessagesFromCandidate(parsed.value);
    if (msgs) return { ok: true, source: "mcp-meta", messages: msgs };
    return { ok: false, source: "mcp-meta", code: "INVALID_ENVELOPE", message: "MCP A2UI meta text did not contain valid v1.0 messages." };
  }
  return null;
}

export function extractA2uiPayloadFromMcpOutput(rawInput, opts = {}) {
  const norm = normalizeMaybeJson(rawInput, opts);
  if (!norm.ok) return { ok: false, code: norm.code, message: norm.message };
  const val = norm.value;

  const directMsgs = unwrapA2uiMessagesFromCandidate(val);
  if (directMsgs) {
    return { ok: true, source: "direct", messages: directMsgs };
  }

  if (isPlainObject(val)) {
    const selfBlock = extractMessagesFromEmbeddedBlock(val, opts);
    if (selfBlock) return selfBlock;

    if (Array.isArray(val.content)) {
      for (const item of val.content) {
        const hit = extractMessagesFromEmbeddedBlock(item, opts);
        if (hit) return hit;
      }
    }

    if (isPlainObject(val.structuredContent) || Array.isArray(val.structuredContent)) {
      const scMsgs = unwrapA2uiMessagesFromCandidate(val.structuredContent);
      if (scMsgs) return { ok: true, source: "mcp-structured", messages: scMsgs };
    }
  }

  return { ok: false, code: "NOT_A2UI", message: "Payload does not contain A2UI v1.0 messages." };
}

export function isMcpA2uiPayload(rawInput) {
  if (!rawInput) return false;
  if (typeof rawInput === "string") {
    if (!rawInput.includes(A2UI_MIME_TYPE) && !rawInput.includes('"createSurface"')) return false;
  }
  return extractA2uiPayloadFromMcpOutput(rawInput).ok;
}

function sanitizeComponentId(rawId) {
  const id = String(rawId ?? "").trim();
  return COMPONENT_ID_RE.test(id) ? id : "";
}

export function parseA2uiSurfaceStream(rawInput, opts = {}) {
  const maxComponents = opts.maxComponents ?? A2UI_LIMITS.maxComponents;
  const maxMessages = opts.maxMessages ?? A2UI_LIMITS.maxMessages;
  const catalog = opts.catalog || A2UI_FUNCTION_POLICIES;

  const extracted = extractA2uiPayloadFromMcpOutput(rawInput, opts);
  if (!extracted.ok) {
    return { ok: false, code: extracted.code, message: extracted.message, surfaces: Object.create(null), activeSurfaces: [], errors: [] };
  }
  const messages = extracted.messages;
  if (messages.length > maxMessages) {
    return {
      ok: false,
      code: "TOO_MANY_MESSAGES",
      message: `A2UI message count exceeds limit (${maxMessages}).`,
      surfaces: Object.create(null),
      activeSurfaces: [],
      errors: [],
    };
  }

  const surfaces = Object.create(null);
  const errors = [];
  let totalComponents = 0;

  for (const msg of messages) {
    if (isPlainObject(msg.createSurface)) {
      const payload = msg.createSurface;
      const surfaceId = sanitizeComponentId(payload.surfaceId);
      if (!surfaceId) {
        errors.push({ code: "INVALID_SURFACE_ID", message: "Missing or invalid surfaceId." });
        continue;
      }
      if (Object.prototype.hasOwnProperty.call(surfaces, surfaceId)) {
        errors.push({ code: "DUPLICATE_SURFACE", surfaceId, message: `Surface '${surfaceId}' is already active.` });
        continue;
      }
      const components = Object.create(null);
      if (Array.isArray(payload.components)) {
        for (const comp of payload.components) {
          if (!isPlainObject(comp)) continue;
          const compId = sanitizeComponentId(comp.id);
          if (!compId || typeof comp.component !== "string" || comp.component === "Surface") continue;
          totalComponents += 1;
          if (totalComponents > maxComponents) {
            return {
              ok: false,
              code: "TOO_MANY_COMPONENTS",
              message: `A2UI component count exceeds limit (${maxComponents}).`,
              surfaces: Object.create(null),
              activeSurfaces: [],
              errors,
            };
          }
          components[compId] = comp;
        }
      }
      const dataModel = isPlainObject(payload.dataModel) ? cloneSafeValue(payload.dataModel) : Object.create(null);
      surfaces[surfaceId] = {
        surfaceId,
        catalogId: typeof payload.catalogId === "string" ? payload.catalogId : A2UI_BASIC_CATALOG_ID,
        sendDataModel: Boolean(payload.sendDataModel),
        components,
        dataModel,
        metadata: isPlainObject(payload.metadata) ? payload.metadata : null,
      };
      continue;
    }

    if (isPlainObject(msg.updateComponents)) {
      const payload = msg.updateComponents;
      const surfaceId = sanitizeComponentId(payload.surfaceId);
      const surface = surfaceId && Object.prototype.hasOwnProperty.call(surfaces, surfaceId) ? surfaces[surfaceId] : null;
      if (!surface) {
        errors.push({ code: "UNKNOWN_SURFACE", surfaceId: surfaceId || "", message: "updateComponents target surface not found." });
        continue;
      }
      if (Array.isArray(payload.components)) {
        for (const comp of payload.components) {
          if (!isPlainObject(comp)) continue;
          const compId = sanitizeComponentId(comp.id);
          if (!compId || typeof comp.component !== "string" || comp.component === "Surface") continue;
          const isNew = !Object.prototype.hasOwnProperty.call(surface.components, compId);
          if (isNew) {
            totalComponents += 1;
            if (totalComponents > maxComponents) {
              return {
                ok: false,
                code: "TOO_MANY_COMPONENTS",
                message: `A2UI component count exceeds limit (${maxComponents}).`,
                surfaces: Object.create(null),
                activeSurfaces: [],
                errors,
              };
            }
          }
          surface.components[compId] = comp;
        }
      }
      continue;
    }

    if (isPlainObject(msg.updateDataModel)) {
      const payload = msg.updateDataModel;
      const surfaceId = sanitizeComponentId(payload.surfaceId);
      const surface = surfaceId && Object.prototype.hasOwnProperty.call(surfaces, surfaceId) ? surfaces[surfaceId] : null;
      if (!surface) {
        errors.push({ code: "UNKNOWN_SURFACE", surfaceId: surfaceId || "", message: "updateDataModel target surface not found." });
        continue;
      }
      if (!Object.prototype.hasOwnProperty.call(payload, "value")) {
        errors.push({ code: "MISSING_VALUE", surfaceId, message: "updateDataModel requires explicit value." });
        continue;
      }
      const targetPath = typeof payload.path === "string" ? payload.path : "/";
      surface.dataModel = setJsonPointer(surface.dataModel, targetPath, payload.value);
      continue;
    }

    if (isPlainObject(msg.deleteSurface)) {
      const surfaceId = sanitizeComponentId(msg.deleteSurface.surfaceId);
      if (surfaceId && Object.prototype.hasOwnProperty.call(surfaces, surfaceId)) {
        delete surfaces[surfaceId];
      }
      continue;
    }

    if (isPlainObject(msg.callRendererFunction)) {
      const payload = msg.callRendererFunction;
      const fnName = String(payload.callFunction?.["@call"] || "");
      const authz = authorizeFunctionCall({
        functionName: fnName,
        caller: "agent",
        userActivated: false,
        catalog,
      });
      if (!authz.ok) {
        errors.push({
          code: authz.code,
          functionCallId: typeof payload.functionCallId === "string" ? payload.functionCallId : "",
          message: authz.message,
        });
      }
      continue;
    }
  }

  const activeSurfaces = Object.keys(surfaces).map((id) => surfaces[id]);
  if (activeSurfaces.length === 0) {
    return {
      ok: false,
      code: errors.length > 0 ? errors[0].code : "NO_ACTIVE_SURFACE",
      message: errors.length > 0 ? errors[0].message : "No active A2UI surface to render.",
      surfaces,
      activeSurfaces: [],
      errors,
      source: extracted.source,
    };
  }

  return {
    ok: true,
    source: extracted.source,
    uri: extracted.uri || "",
    surfaces,
    activeSurfaces,
    errors,
  };
}

function evaluateValidationRule(name, args, dataModel, scope) {
  const val = resolveDynamicValue(args?.value, dataModel, scope, null);
  if (name === "required") {
    if (val === null || val === undefined) return { valid: false, message: "Required" };
    if (typeof val === "string") return { valid: val.trim().length > 0, message: "Required" };
    if (Array.isArray(val)) return { valid: val.length > 0, message: "Required" };
    return { valid: true };
  }
  if (name === "length") {
    const str = String(val ?? "");
    const min = Number.isFinite(Number(args?.min)) ? Number(args.min) : null;
    const max = Number.isFinite(Number(args?.max)) ? Number(args.max) : null;
    if (min !== null && str.length < min) return { valid: false, message: `Minimum length is ${min}` };
    if (max !== null && str.length > max) return { valid: false, message: `Maximum length is ${max}` };
    return { valid: true };
  }
  if (name === "numeric") {
    const num = Number(val);
    if (!Number.isFinite(num)) return { valid: false, message: "Must be a number" };
    const min = Number.isFinite(Number(args?.min)) ? Number(args.min) : null;
    const max = Number.isFinite(Number(args?.max)) ? Number(args.max) : null;
    if (min !== null && num < min) return { valid: false, message: `Must be >= ${min}` };
    if (max !== null && num > max) return { valid: false, message: `Must be <= ${max}` };
    return { valid: true };
  }
  if (name === "email") {
    const str = String(val ?? "").trim();
    return { valid: !str || SIMPLE_EMAIL_RE.test(str), message: "Invalid email address" };
  }
  return { valid: true };
}

export function resolveDynamicValue(expr, dataModel, scope = null, ctx = null) {
  if (expr === null || expr === undefined) return expr;
  if (typeof expr === "string" || typeof expr === "number" || typeof expr === "boolean") {
    return expr;
  }
  if (Array.isArray(expr)) {
    return expr.map((item) => resolveDynamicValue(item, dataModel, scope, ctx));
  }
  if (!isPlainObject(expr)) return undefined;
  if (isDataBinding(expr)) {
    return resolveJsonPointer(dataModel, expr["@path"], scope);
  }
  if (isFunctionCall(expr)) {
    const fnName = expr["@call"];
    const args = isPlainObject(expr.args) ? expr.args : {};
    if (fnName === "@index") {
      if (!ctx || typeof ctx.itemIndex !== "number") return 0;
      const offset = Number(resolveDynamicValue(args.offset, dataModel, scope, ctx));
      return ctx.itemIndex + (Number.isFinite(offset) ? offset : 0);
    }
    const authz = authorizeFunctionCall({
      functionName: fnName,
      caller: "renderer",
      userActivated: false,
      catalog: ctx?.catalog || A2UI_FUNCTION_POLICIES,
    });
    if (!authz.ok) {
      if (ctx?.errors) {
        ctx.errors.push({ code: "EXPRESSION_ERROR", message: authz.message });
      }
      return undefined;
    }
    if (fnName === "formatString") {
      const tpl = String(resolveDynamicValue(args.value, dataModel, scope, ctx) ?? "");
      return clampText(
        tpl.replace(/\$\{([^}]{1,200})\}/g, (_, pathExpr) => {
          const resolved = resolveJsonPointer(dataModel, pathExpr.trim(), scope);
          if (resolved === null || resolved === undefined) return "";
          if (typeof resolved === "object") return "";
          return String(resolved);
        })
      );
    }
    if (fnName === "required" || fnName === "length" || fnName === "numeric" || fnName === "email") {
      return evaluateValidationRule(fnName, args, dataModel, scope);
    }
    if (fnName === "not") {
      return !Boolean(resolveDynamicValue(args.value, dataModel, scope, ctx));
    }
    if (fnName === "and" && Array.isArray(args.values)) {
      return args.values.every((item) => Boolean(resolveDynamicValue(item, dataModel, scope, ctx)));
    }
    if (fnName === "or" && Array.isArray(args.values)) {
      return args.values.some((item) => Boolean(resolveDynamicValue(item, dataModel, scope, ctx)));
    }
    return undefined;
  }
  const out = Object.create(null);
  for (const key of Object.keys(expr)) {
    if (isForbiddenObjectKey(key)) continue;
    out[key] = resolveDynamicValue(expr[key], dataModel, scope, ctx);
  }
  return out;
}

function renderSafeInlineText(rawText) {
  const escaped = escapeA2uiHtml(clampText(rawText));
  return escaped
    .replace(/`([^`\n]+)`/g, '<code class="a2ui-inline-code">$1</code>')
    .replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>")
    .replace(/\*([^*\n]+)\*/g, "<em>$1</em>");
}

function buildAccessibilityAttrs(comp, surface, scope, ctx) {
  const a11y = isPlainObject(comp?.["@accessibility"]) ? comp["@accessibility"] : null;
  if (!a11y) return "";
  const parts = [];
  if (a11y.label !== undefined) {
    const label = clampText(resolveDynamicValue(a11y.label, surface.dataModel, scope, ctx) ?? "", 240);
    if (label) parts.push(`aria-label="${escapeA2uiHtml(label)}"`);
  }
  if (a11y.description !== undefined) {
    const desc = clampText(resolveDynamicValue(a11y.description, surface.dataModel, scope, ctx) ?? "", 400);
    if (desc) parts.push(`title="${escapeA2uiHtml(desc)}"`);
  }
  if (a11y.live === "polite" || a11y.live === "assertive" || a11y.live === "off") {
    parts.push(`aria-live="${a11y.live}"`);
  }
  if (a11y.hidden !== undefined && Boolean(resolveDynamicValue(a11y.hidden, surface.dataModel, scope, ctx))) {
    parts.push('aria-hidden="true"');
  }
  return parts.length > 0 ? ` ${parts.join(" ")}` : "";
}

function sanitizeChecksList(rawChecks) {
  if (!Array.isArray(rawChecks)) return [];
  const safe = [];
  for (const rule of rawChecks.slice(0, 8)) {
    if (!isPlainObject(rule) || !isPlainObject(rule.condition)) continue;
    const cond = rule.condition;
    if (!isFunctionCall(cond)) continue;
    const fnName = cond["@call"];
    if (fnName !== "required" && fnName !== "length" && fnName !== "numeric" && fnName !== "email") continue;
    const args = isPlainObject(cond.args) ? cond.args : {};
    const safeArgs = {};
    if (Number.isFinite(Number(args.min))) safeArgs.min = Number(args.min);
    if (Number.isFinite(Number(args.max))) safeArgs.max = Number(args.max);
    safe.push({
      rule: fnName,
      args: safeArgs,
      message: typeof rule.message === "string" ? clampText(rule.message, 200) : "",
    });
  }
  return safe;
}

function makeFieldDomId(ctx, compId) {
  ctx.fieldCounter += 1;
  const safePrefix = String(ctx.domPrefix || "a2ui").replace(/[^a-zA-Z0-9_-]/g, "");
  const safeComp = String(compId || "field").replace(/[^a-zA-Z0-9_-]/g, "");
  return `${safePrefix}-${safeComp}-${ctx.fieldCounter}`;
}

function renderChildRefList(childrenSpec, surface, scope, ctx, depth) {
  if (Array.isArray(childrenSpec)) {
    return childrenSpec
      .slice(0, A2UI_LIMITS.maxListItems)
      .map((childId) => renderComponentNode(childId, surface, scope, ctx, depth + 1))
      .join("");
  }
  if (isPlainObject(childrenSpec) && typeof childrenSpec.componentId === "string" && typeof childrenSpec.path === "string") {
    const items = resolveJsonPointer(surface.dataModel, childrenSpec.path, scope);
    if (!Array.isArray(items)) return "";
    return items
      .slice(0, A2UI_LIMITS.maxListItems)
      .map((item, idx) =>
        renderComponentNode(
          childrenSpec.componentId,
          surface,
          item && typeof item === "object" ? item : { value: item },
          { ...ctx, itemIndex: idx },
          depth + 1
        )
      )
      .join("");
  }
  return "";
}

function resolveFlexClass(prefix, value, allowedSet) {
  const clean = String(value || "").trim();
  return allowedSet.has(clean) ? ` ${prefix}-${clean.toLowerCase()}` : "";
}

function renderTableComponent(comp, surface, scope, ctx, a11yAttrs) {
  const titleVal =
    comp.title !== undefined ? clampText(resolveDynamicValue(comp.title, surface.dataModel, scope, ctx) ?? "", 200) : "";
  const rawRows =
    comp.rows !== undefined ? resolveDynamicValue(comp.rows, surface.dataModel, scope, ctx) : [];
  const rows = Array.isArray(rawRows) ? rawRows.slice(0, A2UI_LIMITS.maxTableRows) : [];
  let cols = [];
  if (Array.isArray(comp.columns)) {
    cols = comp.columns
      .slice(0, A2UI_LIMITS.maxTableCols)
      .map((col, idx) => {
        if (typeof col === "string") return { key: col, label: col };
        if (isPlainObject(col)) {
          const key = typeof col.key === "string" ? col.key : `col_${idx}`;
          if (isForbiddenObjectKey(key)) return null;
          const label =
            col.label !== undefined
              ? String(resolveDynamicValue(col.label, surface.dataModel, scope, ctx) ?? key)
              : key;
          return { key, label };
        }
        return null;
      })
      .filter((col) => col && !isForbiddenObjectKey(col.key));
  } else if (rows.length > 0 && isPlainObject(rows[0])) {
    cols = Object.keys(rows[0])
      .filter((k) => !isForbiddenObjectKey(k))
      .slice(0, A2UI_LIMITS.maxTableCols)
      .map((k) => ({ key: k, label: k }));
  }

  const titleHtml = titleVal ? `<div class="a2ui-table-title">${escapeA2uiHtml(titleVal)}</div>` : "";
  if (cols.length === 0) {
    return `<div class="a2ui-table-wrap"${a11yAttrs}>${titleHtml}<div class="a2ui-table-empty">${escapeA2uiHtml(ctx.labels.tableEmpty)}</div></div>`;
  }
  const headHtml = cols.map((col) => `<th scope="col">${escapeA2uiHtml(clampText(col.label, 120))}</th>`).join("");
  const bodyHtml =
    rows.length === 0
      ? `<tr><td colspan="${cols.length}" class="a2ui-table-empty">${escapeA2uiHtml(ctx.labels.tableEmpty)}</td></tr>`
      : rows
          .map((row) => {
            const cells = cols
              .map((col) => {
                let cellVal = "";
                if (Array.isArray(row)) {
                  const idx = cols.indexOf(col);
                  cellVal = row[idx];
                } else if (isPlainObject(row) && Object.prototype.hasOwnProperty.call(row, col.key)) {
                  cellVal = row[col.key];
                }
                const str =
                  cellVal === null || cellVal === undefined
                    ? ""
                    : typeof cellVal === "object"
                    ? JSON.stringify(toJsonSafeObject(cellVal))
                    : String(cellVal);
                return `<td>${escapeA2uiHtml(clampText(str, 400))}</td>`;
              })
              .join("");
            return `<tr>${cells}</tr>`;
          })
          .join("");

  return `<div class="a2ui-table-wrap"${a11yAttrs}>${titleHtml}<div class="a2ui-table-scroll"><table class="a2ui-table"><thead><tr>${headHtml}</tr></thead><tbody>${bodyHtml}</tbody></table></div></div>`;
}

function renderComponentNode(compId, surface, scope, ctx, depth) {
  if (depth > A2UI_LIMITS.maxDepth) return "";
  if (ctx.renderedCount >= A2UI_LIMITS.maxRenderedNodes) return "";
  const safeId = sanitizeComponentId(compId);
  if (!safeId || !Object.prototype.hasOwnProperty.call(surface.components, safeId)) return "";
  if (ctx.activeStack.has(safeId)) return "";

  const comp = surface.components[safeId];
  if (!isPlainObject(comp) || typeof comp.component !== "string") return "";

  ctx.renderedCount += 1;
  ctx.activeStack.add(safeId);
  try {
    const type = comp.component;
    const a11yAttrs = buildAccessibilityAttrs(comp, surface, scope, ctx);
    const catalogId = typeof comp["@catalogId"] === "string" ? comp["@catalogId"] : "";

    if (type === "Card") {
      const inner = typeof comp.child === "string" ? renderComponentNode(comp.child, surface, scope, ctx, depth + 1) : "";
      return `<section class="a2ui-card" data-a2ui-component="${escapeA2uiHtml(safeId)}"${a11yAttrs}>${inner}</section>`;
    }

    if (type === "Form") {
      const titleVal =
        comp.title !== undefined ? clampText(resolveDynamicValue(comp.title, surface.dataModel, scope, ctx) ?? "", 200) : "";
      const titleHtml = titleVal ? `<div class="a2ui-form-title">${escapeA2uiHtml(titleVal)}</div>` : "";
      const inner = Array.isArray(comp.children) || isPlainObject(comp.children)
        ? renderChildRefList(comp.children, surface, scope, ctx, depth)
        : typeof comp.child === "string"
        ? renderComponentNode(comp.child, surface, scope, ctx, depth + 1)
        : "";
      return `<form class="a2ui-form" data-a2ui-form="true" data-a2ui-component="${escapeA2uiHtml(safeId)}" novalidate${a11yAttrs}>${titleHtml}${inner}<div class="a2ui-form-status" role="alert" hidden></div></form>`;
    }

    if (type === "Column") {
      const cls = `a2ui-col${resolveFlexClass("is-justify", comp.justify, ALLOWED_JUSTIFY)}${resolveFlexClass("is-align", comp.align, ALLOWED_ALIGN)}`;
      return `<div class="${cls}"${a11yAttrs}>${renderChildRefList(comp.children, surface, scope, ctx, depth)}</div>`;
    }

    if (type === "Row") {
      const cls = `a2ui-row${resolveFlexClass("is-justify", comp.justify, ALLOWED_JUSTIFY)}${resolveFlexClass("is-align", comp.align, ALLOWED_ALIGN)}`;
      return `<div class="${cls}"${a11yAttrs}>${renderChildRefList(comp.children, surface, scope, ctx, depth)}</div>`;
    }

    if (type === "List") {
      const dir = comp.direction === "horizontal" ? "is-horizontal" : "is-vertical";
      const cls = `a2ui-list ${dir}${resolveFlexClass("is-align", comp.align, ALLOWED_ALIGN)}`;
      return `<div class="${cls}" role="list"${a11yAttrs}>${renderChildRefList(comp.children, surface, scope, ctx, depth)}</div>`;
    }

    if (type === "Divider") {
      return `<hr class="a2ui-divider"${a11yAttrs} />`;
    }

    if (type === "Text") {
      const variant = ALLOWED_TEXT_VARIANTS.has(comp.variant) ? comp.variant : "body";
      const rawText = resolveDynamicValue(comp.text, surface.dataModel, scope, ctx);
      return `<div class="a2ui-text is-${variant}"${a11yAttrs}>${renderSafeInlineText(rawText ?? "")}</div>`;
    }

    if (type === "TextField") {
      const domId = makeFieldDomId(ctx, safeId);
      const labelText = clampText(resolveDynamicValue(comp.label, surface.dataModel, scope, ctx) ?? safeId, 160);
      const placeholderText =
        comp.placeholder !== undefined
          ? clampText(resolveDynamicValue(comp.placeholder, surface.dataModel, scope, ctx) ?? "", 240)
          : "";
      const resolvedVal = resolveDynamicValue(comp.value, surface.dataModel, scope, ctx);
      const strVal = resolvedVal === null || resolvedVal === undefined ? "" : clampText(resolvedVal, A2UI_LIMITS.maxTextLength);
      const bindPath = isDataBinding(comp.value) ? comp.value["@path"] : "";
      const variant = ALLOWED_FIELD_VARIANTS.has(comp.variant) ? comp.variant : "shortText";
      const checks = sanitizeChecksList(comp["@checks"]);
      const checksAttr = checks.length > 0 ? ` data-a2ui-checks="${escapeA2uiHtml(JSON.stringify(checks))}"` : "";
      const pathAttr = bindPath && !splitPointerSegments(bindPath).some(isForbiddenObjectKey)
        ? ` data-a2ui-path="${escapeA2uiHtml(bindPath)}"`
        : "";
      const commonAttrs = `id="${escapeA2uiHtml(domId)}" class="a2ui-input" data-a2ui-field-id="${escapeA2uiHtml(safeId)}" data-a2ui-label="${escapeA2uiHtml(labelText)}"${pathAttr}${checksAttr}${placeholderText ? ` placeholder="${escapeA2uiHtml(placeholderText)}"` : ""}`;
      const controlHtml =
        variant === "longText"
          ? `<textarea ${commonAttrs} rows="3">${escapeA2uiHtml(strVal)}</textarea>`
          : `<input ${commonAttrs} type="${variant === "number" ? "number" : variant === "obscured" ? "password" : "text"}" value="${escapeA2uiHtml(strVal)}" />`;
      return `<div class="a2ui-field"${a11yAttrs}><label class="a2ui-field-label" for="${escapeA2uiHtml(domId)}">${escapeA2uiHtml(labelText)}</label>${controlHtml}<span class="a2ui-field-error" role="alert" hidden></span></div>`;
    }

    if (type === "CheckBox") {
      const domId = makeFieldDomId(ctx, safeId);
      const labelText = clampText(resolveDynamicValue(comp.label, surface.dataModel, scope, ctx) ?? safeId, 160);
      const checked = Boolean(resolveDynamicValue(comp.value, surface.dataModel, scope, ctx));
      const bindPath = isDataBinding(comp.value) ? comp.value["@path"] : "";
      const pathAttr = bindPath && !splitPointerSegments(bindPath).some(isForbiddenObjectKey)
        ? ` data-a2ui-path="${escapeA2uiHtml(bindPath)}"`
        : "";
      return `<div class="a2ui-field"${a11yAttrs}><label class="a2ui-checkbox" for="${escapeA2uiHtml(domId)}"><input id="${escapeA2uiHtml(domId)}" type="checkbox" class="a2ui-checkbox-input" data-a2ui-field-id="${escapeA2uiHtml(safeId)}" data-a2ui-label="${escapeA2uiHtml(labelText)}"${pathAttr}${checked ? " checked" : ""} /><span>${escapeA2uiHtml(labelText)}</span></label></div>`;
    }

    if (type === "ChoicePicker") {
      const labelText =
        comp.label !== undefined ? clampText(resolveDynamicValue(comp.label, surface.dataModel, scope, ctx) ?? "", 160) : "";
      const isMulti = comp.variant === "multipleSelection";
      const selectedRaw = resolveDynamicValue(comp.value, surface.dataModel, scope, ctx);
      const selectedSet = new Set(Array.isArray(selectedRaw) ? selectedRaw.map(String) : selectedRaw ? [String(selectedRaw)] : []);
      const bindPath = isDataBinding(comp.value) ? comp.value["@path"] : "";
      const pathAttr = bindPath && !splitPointerSegments(bindPath).some(isForbiddenObjectKey)
        ? ` data-a2ui-path="${escapeA2uiHtml(bindPath)}"`
        : "";
      const groupName = makeFieldDomId(ctx, safeId);
      const options = Array.isArray(comp.options) ? comp.options.slice(0, 40) : [];
      const optsHtml = options
        .map((opt, idx) => {
          if (!isPlainObject(opt) || typeof opt.value !== "string") return "";
          const optLabel = clampText(resolveDynamicValue(opt.label, surface.dataModel, scope, ctx) ?? opt.value, 160);
          const optId = `${groupName}-${idx}`;
          const isChecked = selectedSet.has(opt.value);
          return `<label class="a2ui-choice-opt" for="${escapeA2uiHtml(optId)}"><input id="${escapeA2uiHtml(optId)}" type="${isMulti ? "checkbox" : "radio"}" name="${escapeA2uiHtml(groupName)}" value="${escapeA2uiHtml(opt.value)}"${isChecked ? " checked" : ""} /><span>${escapeA2uiHtml(optLabel)}</span></label>`;
        })
        .join("");
      return `<fieldset class="a2ui-choice" data-a2ui-choice="true" data-a2ui-choice-mode="${isMulti ? "multi" : "single"}" data-a2ui-field-id="${escapeA2uiHtml(safeId)}" data-a2ui-label="${escapeA2uiHtml(labelText || safeId)}"${pathAttr}${a11yAttrs}>${labelText ? `<legend class="a2ui-field-label">${escapeA2uiHtml(labelText)}</legend>` : ""}<div class="a2ui-choice-list">${optsHtml}</div></fieldset>`;
    }

    if (type === "Table") {
      return renderTableComponent(comp, surface, scope, ctx, a11yAttrs);
    }

    if (type === "Button") {
      const variant = ALLOWED_BUTTON_VARIANTS.has(comp.variant) ? comp.variant : "default";
      const childHtml =
        typeof comp.child === "string"
          ? renderComponentNode(comp.child, surface, scope, ctx, depth + 1)
          : escapeA2uiHtml(ctx.labels.defaultAction);
      const actionObj = isPlainObject(comp.action) ? comp.action : null;

      if (actionObj && isPlainObject(actionObj.functionCall)) {
        const fc = actionObj.functionCall;
        const fnName = String(fc["@call"] || "");
        if (fnName === "openUrl") {
          const rawUrl = resolveDynamicValue(fc.args?.url, surface.dataModel, scope, ctx);
          const safeUrl = sanitizeA2uiUrl(rawUrl);
          if (!safeUrl) {
            return `<button type="button" class="a2ui-btn is-${variant} is-blocked" disabled title="${escapeA2uiHtml(ctx.labels.openUrlBlocked)}"${a11yAttrs}>${childHtml}</button>`;
          }
          return `<button type="button" class="a2ui-btn is-${variant}" data-action="a2ui-action" data-a2ui-kind="openUrl" data-a2ui-url="${escapeA2uiHtml(safeUrl)}" data-a2ui-surface-id="${escapeA2uiHtml(surface.surfaceId)}" data-a2ui-component-id="${escapeA2uiHtml(safeId)}" data-a2ui-requires-activation="true" data-a2ui-allowed-callers="rendererOnly"${a11yAttrs}>${childHtml}</button>`;
        }
        return `<button type="button" class="a2ui-btn is-${variant} is-blocked" disabled title="${escapeA2uiHtml(formatLabelTemplate(ctx.labels.unsupportedComponent, { name: fnName || "function" }))}"${a11yAttrs}>${childHtml}</button>`;
      }

      if (actionObj && isPlainObject(actionObj.event) && typeof actionObj.event.name === "string") {
        const ev = actionObj.event;
        const evName = clampText(ev.name, 120);
        const userMessage =
          ev.userMessage !== undefined
            ? clampText(resolveDynamicValue(ev.userMessage, surface.dataModel, scope, ctx) ?? "", 400)
            : "";
        const resolvedContext = isPlainObject(ev.context)
          ? toJsonSafeObject(resolveDynamicValue(ev.context, surface.dataModel, scope, ctx)) || {}
          : {};
        const contextJson = JSON.stringify(resolvedContext);
        const catAttr = catalogId ? ` data-a2ui-catalog-id="${escapeA2uiHtml(catalogId)}"` : "";
        const msgAttr = userMessage ? ` data-a2ui-user-message="${escapeA2uiHtml(userMessage)}"` : "";
        return `<button type="button" class="a2ui-btn is-${variant}" data-action="a2ui-action" data-a2ui-kind="event" data-a2ui-event-name="${escapeA2uiHtml(evName)}" data-a2ui-surface-id="${escapeA2uiHtml(surface.surfaceId)}" data-a2ui-component-id="${escapeA2uiHtml(safeId)}" data-a2ui-context="${escapeA2uiHtml(contextJson)}" data-a2ui-requires-activation="true" data-a2ui-allowed-callers="rendererOnly"${catAttr}${msgAttr}${a11yAttrs}>${childHtml}</button>`;
      }

      return `<button type="button" class="a2ui-btn is-${variant}" disabled${a11yAttrs}>${childHtml}</button>`;
    }

    const fallbackText = formatLabelTemplate(ctx.labels.unsupportedComponent, { name: type });
    return `<div class="a2ui-unsupported"${a11yAttrs}>${escapeA2uiHtml(fallbackText)}</div>`;
  } finally {
    ctx.activeStack.delete(safeId);
  }
}

export function renderA2uiSurfaceHtml(rawInput, { a2uiLabels = {}, surfaceKey = "a2ui" } = {}) {
  const parsed = parseA2uiSurfaceStream(rawInput);
  if (!parsed.ok) return "";
  const labels = { ...A2UI_DEFAULT_LABELS, ...(a2uiLabels && typeof a2uiLabels === "object" ? a2uiLabels : {}) };
  const safePrefix = String(surfaceKey || "a2ui").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 24) || "a2ui";

  const surfaceBlocks = parsed.activeSurfaces
    .map((surface, idx) => {
      if (!Object.prototype.hasOwnProperty.call(surface.components, "root")) return "";
      const ctx = {
        labels,
        domPrefix: `${safePrefix}-${idx}`,
        fieldCounter: 0,
        renderedCount: 0,
        activeStack: new Set(),
        errors: [],
        catalog: A2UI_FUNCTION_POLICIES,
        itemIndex: null,
      };
      const inner = renderComponentNode("root", surface, null, ctx, 0);
      if (!inner) return "";
      return `
        <div class="a2ui-surface" data-a2ui-surface-id="${escapeA2uiHtml(surface.surfaceId)}" data-a2ui-catalog-id="${escapeA2uiHtml(surface.catalogId)}" data-a2ui-version="${A2UI_PROTOCOL_VERSION}">
          <div class="a2ui-surface-head">
            <span class="a2ui-badge">${escapeA2uiHtml(labels.badge)}</span>
            <span class="a2ui-surface-id">${escapeA2uiHtml(surface.surfaceId)}</span>
          </div>
          <div class="a2ui-surface-body">${inner}</div>
        </div>
      `;
    })
    .filter(Boolean)
    .join("");

  if (!surfaceBlocks) return "";
  return `<div class="a2ui-host" data-a2ui-mime="${A2UI_MIME_TYPE}">${surfaceBlocks}</div>`;
}

export function renderA2uiToolOutputHtml(rawOutput, opts = {}) {
  const text = typeof rawOutput === "string" ? rawOutput.trim() : rawOutput;
  if (!text) return "";
  if (typeof text === "string") {
    if (!text.startsWith("{") && !text.startsWith("[")) return "";
    if (!text.includes(A2UI_MIME_TYPE) && !text.includes('"createSurface"')) return "";
  }
  return renderA2uiSurfaceHtml(text, opts);
}

function collectSafeFormInputs(scopeEl) {
  const values = {};
  const labeled = [];
  if (!scopeEl || typeof scopeEl.querySelectorAll !== "function") return { values, labeled };

  const controls = scopeEl.querySelectorAll("[data-a2ui-field-id]");
  for (const el of controls) {
    const fieldId = String(el.getAttribute("data-a2ui-field-id") || "").trim();
    const bindPath = String(el.getAttribute("data-a2ui-path") || "").trim();
    const label = String(el.getAttribute("data-a2ui-label") || fieldId).trim();
    if (!fieldId || isForbiddenObjectKey(fieldId)) continue;
    if (bindPath && splitPointerSegments(bindPath).some(isForbiddenObjectKey)) continue;
    const key = bindPath || `/${fieldId}`;

    if (el.tagName === "FIELDSET" || el.getAttribute("data-a2ui-choice") === "true") {
      const isMulti = el.getAttribute("data-a2ui-choice-mode") === "multi";
      const checked = Array.from(el.querySelectorAll("input:checked")).map((inp) => String(inp.value ?? ""));
      const val = isMulti ? checked : checked[0] || "";
      values[key] = val;
      labeled.push({ label, value: isMulti ? checked.join(", ") : val });
      continue;
    }

    const type = String(el.getAttribute("type") || "").toLowerCase();
    if (type === "checkbox") {
      const val = Boolean(el.checked);
      values[key] = val;
      labeled.push({ label, value: val ? "true" : "false" });
    } else {
      const val = clampText(el.value ?? "", A2UI_LIMITS.maxTextLength);
      values[key] = val;
      labeled.push({ label, value: type === "password" && val ? "***" : val });
    }
  }
  return { values, labeled };
}

function validateScopeFormControls(scopeEl, labels = A2UI_DEFAULT_LABELS) {
  if (!scopeEl || typeof scopeEl.querySelectorAll !== "function") return { ok: true };
  let firstInvalid = null;
  const controls = scopeEl.querySelectorAll("[data-a2ui-checks]");
  for (const el of controls) {
    const rawChecks = String(el.getAttribute("data-a2ui-checks") || "");
    const fieldWrap = el.closest?.(".a2ui-field") || null;
    const errEl = fieldWrap?.querySelector?.(".a2ui-field-error") || null;
    let errorMsg = "";
    const parsedChecks = safeJsonParseBounded(rawChecks, { maxBytes: 4096, maxDepth: 6 });
    if (parsedChecks.ok && Array.isArray(parsedChecks.value)) {
      const val = el.type === "checkbox" ? Boolean(el.checked) : String(el.value ?? "");
      for (const rule of parsedChecks.value) {
        if (!isPlainObject(rule) || typeof rule.rule !== "string") continue;
        const res = evaluateValidationRule(rule.rule, { ...(isPlainObject(rule.args) ? rule.args : {}), value: val }, null, null);
        if (!res.valid) {
          errorMsg = rule.message || res.message || labels.validationFailed;
          break;
        }
      }
    }
    if (errorMsg) {
      el.setAttribute("aria-invalid", "true");
      if (errEl) {
        errEl.textContent = errorMsg;
        errEl.hidden = false;
      }
      if (!firstInvalid) firstInvalid = { el, message: errorMsg };
    } else {
      el.removeAttribute("aria-invalid");
      if (errEl) {
        errEl.textContent = "";
        errEl.hidden = true;
      }
    }
  }
  const statusEl = scopeEl.querySelector?.(".a2ui-form-status") || null;
  if (firstInvalid) {
    if (statusEl) {
      statusEl.textContent = firstInvalid.message;
      statusEl.hidden = false;
    }
    try { firstInvalid.el.focus?.(); } catch {}
    return { ok: false, message: firstInvalid.message };
  }
  if (statusEl) {
    statusEl.textContent = "";
    statusEl.hidden = true;
  }
  return { ok: true };
}

export function formatA2uiActionDraft(envelope, labeledFields = []) {
  const action = envelope?.action || {};
  const lines = [];
  if (action.userMessage) {
    lines.push(String(action.userMessage).trim());
  } else {
    lines.push(`[A2UI ${action.name || "action"}] surface=${action.surfaceId || "main"}`);
  }
  for (const field of labeledFields) {
    if (!field || field.value === "") continue;
    lines.push(`- ${field.label}: ${field.value}`);
  }
  return lines.join("\n");
}

export function handleA2uiButtonClick(buttonEl, event, opts = {}) {
  const labels = { ...A2UI_DEFAULT_LABELS, ...(opts.labels || {}) };
  const caller = opts.caller === "agent" ? "agent" : "renderer";
  const isTrusted = event?.isTrusted === true;
  const kind = String(buttonEl?.getAttribute?.("data-a2ui-kind") || "event");
  const fnName = kind === "openUrl" ? "openUrl" : "dispatchAction";

  const authz = authorizeFunctionCall({
    functionName: fnName,
    caller,
    userActivated: isTrusted,
    catalog: opts.catalog || A2UI_FUNCTION_POLICIES,
  });
  if (!authz.ok) {
    const blocked = { ok: false, blocked: true, code: authz.code, message: labels.actionBlocked || authz.message };
    opts.onBlocked?.(blocked);
    return blocked;
  }

  if (kind === "openUrl") {
    const safeUrl = sanitizeA2uiUrl(buttonEl.getAttribute("data-a2ui-url") || "");
    if (!safeUrl) {
      const blocked = { ok: false, blocked: true, code: "UNSAFE_URL", message: labels.openUrlBlocked };
      opts.onBlocked?.(blocked);
      return blocked;
    }
    opts.onOpenUrl?.(safeUrl);
    return { ok: true, kind: "openUrl", url: safeUrl };
  }

  const scopeEl = buttonEl.closest?.(".a2ui-form") || buttonEl.closest?.(".a2ui-surface") || null;
  const validation = validateScopeFormControls(scopeEl, labels);
  if (!validation.ok) {
    const invalidRes = { ok: false, blocked: false, code: "VALIDATION_FAILED", message: validation.message };
    opts.onBlocked?.(invalidRes);
    return invalidRes;
  }

  const rawCtx = String(buttonEl.getAttribute("data-a2ui-context") || "{}");
  const parsedCtx = safeJsonParseBounded(rawCtx, { maxBytes: 8192, maxDepth: 8 });
  const baseContext = parsedCtx.ok && isPlainObject(parsedCtx.value) ? toJsonSafeObject(parsedCtx.value) : {};
  const { values, labeled } = collectSafeFormInputs(scopeEl);
  const mergedContext = { ...baseContext };
  for (const key of Object.keys(values)) {
    if (isForbiddenObjectKey(key)) continue;
    mergedContext[key] = values[key];
  }

  const surfaceId = String(buttonEl.getAttribute("data-a2ui-surface-id") || "main");
  const sourceComponentId = String(buttonEl.getAttribute("data-a2ui-component-id") || "");
  const catalogId = String(buttonEl.getAttribute("data-a2ui-catalog-id") || "");
  const userMessage = String(buttonEl.getAttribute("data-a2ui-user-message") || "");
  const eventName = String(buttonEl.getAttribute("data-a2ui-event-name") || "submit");

  const envelope = {
    version: A2UI_PROTOCOL_VERSION,
    action: {
      name: eventName,
      ...(userMessage ? { userMessage } : {}),
      surfaceId,
      sourceComponentId,
      ...(catalogId ? { catalogId } : {}),
      timestamp: new Date().toISOString(),
      context: mergedContext,
    },
  };

  const draftText = formatA2uiActionDraft(envelope, labeled);
  if (typeof CustomEvent === "function" && scopeEl?.dispatchEvent) {
    try {
      scopeEl.dispatchEvent(new CustomEvent("lmcp:a2ui-action", { detail: envelope, bubbles: true, cancelable: true }));
    } catch {}
  }
  opts.onDraft?.(draftText, envelope);
  opts.onAction?.(envelope, draftText);
  return { ok: true, kind: "event", envelope, draftText };
}
