import { ACP_AGENT_CATALOG, resolveAcpAgentDefinition } from "./acp-registry.js";
import { AGENT_ECOSYSTEM_CATALOG, resolveEcosystemDescriptor } from "./ecosystem-discovery.js";

const CORE_EXTRA_ENGINES = Object.freeze([
  Object.freeze({
    engine: "dsh",
    label: "DSH",
    coreEngine: true,
    catalogSource: "core",
  }),
  Object.freeze({
    engine: "mimo",
    label: "MiMo",
    coreEngine: true,
    catalogSource: "core",
    installLink: "https://mimo.xiaomi.com/",
  }),
  Object.freeze({
    engine: "windsurf",
    label: "Windsurf",
    coreEngine: true,
    catalogSource: "core",
    installLink: "https://windsurf.com",
  }),
  Object.freeze({
    engine: "zcode",
    label: "ZCode",
    coreEngine: true,
    catalogSource: "core",
    installLink: "https://zcode.bigmodel.cn",
  }),
]);

export function sanitizeInstallLink(rawUrl) {
  const clean = String(rawUrl || "").trim();
  if (!clean) return "";
  try {
    const parsed = new URL(clean);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return "";
    return parsed.href;
  } catch {
    return "";
  }
}

export function resolveCanonicalEngineId(rawEngine) {
  const clean = String(rawEngine || "").trim().toLowerCase();
  if (!clean) return "";
  const acpDef = resolveAcpAgentDefinition(clean);
  if (acpDef?.engine) return String(acpDef.engine).trim().toLowerCase();
  const ecoDef = resolveEcosystemDescriptor(clean);
  if (ecoDef?.engine) return String(ecoDef.engine).trim().toLowerCase();
  return clean;
}

function mergeUniqueStrings(...lists) {
  const seen = new Set();
  const out = [];
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      const val = String(item || "").trim();
      if (!val) continue;
      const key = val.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(val);
    }
  }
  return out;
}

function mergeEmbeddedHosts(...lists) {
  const byKey = new Map();
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const host of list) {
      if (!host) continue;
      if (typeof host === "string") {
        const label = host.trim();
        if (!label) continue;
        const key = label.toLowerCase();
        if (!byKey.has(key)) byKey.set(key, { hostId: key, hostLabel: label });
        continue;
      }
      const hostId = String(host.hostId || host.id || "").trim();
      const hostLabel = String(host.hostLabel || host.label || hostId).trim();
      const key = (hostId || hostLabel).toLowerCase();
      if (!key) continue;
      const prev = byKey.get(key) || {};
      byKey.set(key, {
        ...prev,
        ...host,
        hostId: hostId || prev.hostId || key,
        hostLabel: hostLabel || prev.hostLabel || hostId || key,
      });
    }
  }
  return Array.from(byKey.values());
}

function getEngineStateRank(item) {
  if (!item || typeof item !== "object") return 0;
  if (item.available || item.cliReady || item.running) return 4;
  if (item.canLaunch || item.desktopInstalled) return 3;
  if (item.installed || item.cliInstalled) return 2;
  return 1;
}

let cachedCatalog = null;

/**
 * Build the deduplicated union catalog of core engines, standard ACP agents,
 * and desktop/Claw ecosystem agents. Single source of truth for dynamic UI aggregation.
 */
export function getFullKnownEngineCatalog() {
  if (cachedCatalog) return cachedCatalog;
  const byEngine = new Map();

  const upsert = (entry) => {
    const engine = resolveCanonicalEngineId(entry?.engine);
    if (!engine) return;
    const prev = byEngine.get(engine) || {
      engine,
      label: engine,
      aliases: [],
      coreEngine: false,
      acpCapable: false,
      acpRegistryId: "",
      vendor: "",
      category: "",
      installLink: "",
      catalogSource: "catalog",
    };
    const aliases = mergeUniqueStrings(prev.aliases, entry.aliases || [])
      .map((a) => a.toLowerCase())
      .filter((a) => a !== engine);
    const nextSource =
      prev.catalogSource === "core" || entry.catalogSource === "core"
        ? "core"
        : prev.catalogSource === "acp+ecosystem" ||
            (prev.catalogSource === "acp" && entry.catalogSource === "ecosystem") ||
            (prev.catalogSource === "ecosystem" && entry.catalogSource === "acp")
          ? "acp+ecosystem"
          : entry.catalogSource || prev.catalogSource;
    byEngine.set(engine, {
      engine,
      label: prev.label !== engine ? prev.label : String(entry.label || prev.label || engine).trim(),
      aliases,
      coreEngine: Boolean(prev.coreEngine || entry.coreEngine),
      acpCapable: Boolean(prev.acpCapable || entry.acpCapable),
      acpRegistryId: prev.acpRegistryId || String(entry.acpRegistryId || "").trim(),
      vendor: prev.vendor || String(entry.vendor || "").trim(),
      category: prev.category || String(entry.category || "").trim(),
      installLink: prev.installLink || sanitizeInstallLink(entry.installLink),
      catalogSource: nextSource,
    });
  };

  for (const core of CORE_EXTRA_ENGINES) {
    upsert(core);
  }
  for (const def of ACP_AGENT_CATALOG) {
    upsert({
      engine: def.engine,
      label: def.label,
      aliases: [...(def.aliases || []), ...(def.registryId ? [def.registryId] : [])],
      coreEngine: Boolean(def.coreEngine),
      acpCapable: true,
      acpRegistryId: def.registryId || def.engine,
      installLink: def.installLink || "",
      catalogSource: def.coreEngine ? "core" : "acp",
    });
  }
  for (const eco of AGENT_ECOSYSTEM_CATALOG) {
    upsert({
      engine: eco.engine,
      label: eco.label,
      aliases: eco.aliases || [],
      acpCapable: Boolean(eco.capabilities?.acp),
      vendor: eco.vendor || "",
      category: eco.category || "",
      installLink: eco.installLink || "",
      catalogSource: "ecosystem",
    });
  }

  cachedCatalog = Object.freeze(Array.from(byEngine.values()).map((item) => Object.freeze(item)));
  return cachedCatalog;
}

function buildUninstalledCatalogView(meta) {
  return {
    engine: meta.engine,
    label: meta.label || meta.engine,
    installed: false,
    available: false,
    running: false,
    cliInstalled: false,
    cliReady: false,
    desktopInstalled: false,
    desktopRunning: false,
    desktopLaunchable: false,
    remoteLaunched: false,
    canStopDesktop: false,
    canLaunch: false,
    activationMode: "not_installed",
    supportsPush: false,
    foregroundPush: false,
    queueSupported: false,
    steerSupported: false,
    steerStrategy: "none",
    interruptSupported: false,
    bundledBin: false,
    windowDetected: false,
    transport: "none",
    acpSupported: false,
    acpCapable: Boolean(meta.acpCapable || meta.acpRegistryId),
    acpCommand: "",
    protocolVersion: null,
    ...(meta.acpRegistryId ? { acpRegistryId: meta.acpRegistryId } : {}),
    ...(meta.vendor ? { vendor: meta.vendor } : {}),
    ...(meta.category ? { category: meta.category } : {}),
    ...(meta.installLink ? { installLink: meta.installLink } : {}),
    ...(meta.aliases?.length ? { aliases: meta.aliases } : {}),
    ...(meta.coreEngine ? { coreEngine: true } : {}),
    ...(meta.catalogSource ? { catalogSource: meta.catalogSource } : {}),
    inCatalog: true,
    stopMode: "none",
    remoteStopSupported: false,
    issue: "not_installed",
    nextStep: "",
  };
}

function mergeEngineViewRecord(prev, next, catalogMeta) {
  const prevRank = getEngineStateRank(prev);
  const nextRank = getEngineStateRank(next);
  const primary = nextRank > prevRank ? next : prev;
  const secondary = nextRank > prevRank ? prev : next;
  const canonicalId = catalogMeta?.engine || resolveCanonicalEngineId(primary.engine);
  const aliases = mergeUniqueStrings(prev.aliases, next.aliases, catalogMeta?.aliases || [])
    .map((a) => a.toLowerCase())
    .filter((a) => a !== canonicalId);
  const embeddedHosts = mergeEmbeddedHosts(primary.embeddedHosts, secondary.embeddedHosts);
  const embeddedKernels = mergeUniqueStrings(primary.embeddedKernels, secondary.embeddedKernels);
  const dataDirs = mergeUniqueStrings(primary.dataDirs, secondary.dataDirs);
  const label =
    String(primary.label || "").trim() ||
    String(secondary.label || "").trim() ||
    catalogMeta?.label ||
    canonicalId;
  const acpRegistryId =
    String(primary.acpRegistryId || "").trim() ||
    String(secondary.acpRegistryId || "").trim() ||
    catalogMeta?.acpRegistryId ||
    "";
  const installLink =
    sanitizeInstallLink(primary.installLink) ||
    sanitizeInstallLink(secondary.installLink) ||
    catalogMeta?.installLink ||
    "";
  const vendor = String(primary.vendor || secondary.vendor || catalogMeta?.vendor || "").trim();
  const category = String(primary.category || secondary.category || catalogMeta?.category || "").trim();
  const hostId = String(primary.hostId || secondary.hostId || "").trim();
  const hostLabel = String(primary.hostLabel || secondary.hostLabel || "").trim();
  const acpSupported = Boolean(primary.acpSupported || secondary.acpSupported);
  const acpCapable = Boolean(
    primary.acpCapable || secondary.acpCapable || acpSupported || acpRegistryId || catalogMeta?.acpCapable
  );
  const merged = {
    ...secondary,
    ...primary,
    engine: canonicalId,
    label,
    acpSupported,
    acpCapable,
  };
  delete merged.installLink;
  if (acpRegistryId) merged.acpRegistryId = acpRegistryId;
  else delete merged.acpRegistryId;
  if (vendor) merged.vendor = vendor;
  else delete merged.vendor;
  if (category) merged.category = category;
  else delete merged.category;
  if (installLink) merged.installLink = installLink;
  if (aliases.length > 0) merged.aliases = aliases;
  else delete merged.aliases;
  if (embeddedHosts.length > 0) merged.embeddedHosts = embeddedHosts;
  else delete merged.embeddedHosts;
  if (embeddedKernels.length > 0) merged.embeddedKernels = embeddedKernels;
  else delete merged.embeddedKernels;
  if (dataDirs.length > 0) merged.dataDirs = dataDirs;
  else delete merged.dataDirs;
  if (hostId) merged.hostId = hostId;
  else delete merged.hostId;
  if (hostLabel) merged.hostLabel = hostLabel;
  else delete merged.hostLabel;
  if (catalogMeta?.coreEngine || primary.coreEngine) merged.coreEngine = true;
  if (catalogMeta?.catalogSource || primary.catalogSource) {
    merged.catalogSource = primary.catalogSource || catalogMeta.catalogSource;
  }
  return merged;
}

function attachSharedProtocolAndKernelLinks(items) {
  const byEngine = new Map(items.map((item) => [item.engine, item]));
  const sharedAppsByKernel = new Map();
  const enginesByAcpRegistry = new Map();

  for (const item of items) {
    const isDiscovered = Boolean(item.available || item.installed || item.cliInstalled || item.desktopInstalled);
    if (isDiscovered && Array.isArray(item.embeddedKernels)) {
      for (const rawKernel of item.embeddedKernels) {
        const kernelId = resolveCanonicalEngineId(rawKernel);
        if (!kernelId || kernelId === item.engine) continue;
        if (!sharedAppsByKernel.has(kernelId)) sharedAppsByKernel.set(kernelId, new Map());
        sharedAppsByKernel.get(kernelId).set(item.engine, {
          engine: item.engine,
          label: item.label || item.engine,
        });
      }
    }
    const regId = String(item.acpRegistryId || "").trim().toLowerCase();
    if (regId) {
      if (!enginesByAcpRegistry.has(regId)) enginesByAcpRegistry.set(regId, []);
      enginesByAcpRegistry.get(regId).push(item.engine);
    }
  }

  for (const [kernelId, appMap] of sharedAppsByKernel.entries()) {
    const target = byEngine.get(kernelId);
    if (!target) continue;
    target.sharedByApps = Array.from(appMap.values());
  }

  for (const [regId, ids] of enginesByAcpRegistry.entries()) {
    if (ids.length <= 1) continue;
    for (const id of ids) {
      const target = byEngine.get(id);
      if (!target) continue;
      target.sharedAcpWith = ids.filter((other) => other !== id && other !== regId);
    }
  }

  return items;
}

/**
 * Aggregate live probe views with the full known ACP/ecosystem catalog:
 * - Deduplicates aliases into canonical engine entries
 * - Keeps unknown/custom live ACP or ecosystem probes dynamically
 * - Appends uninstalled catalog entries marked with installed=false, acpSupported=false
 * - Cross-references shared embedded kernels and shared ACP registry IDs
 */
export function aggregateEngineViews(formattedViews = [], { includeCatalog = true } = {}) {
  const catalog = getFullKnownEngineCatalog();
  const catalogMap = new Map(catalog.map((item) => [item.engine, item]));
  const merged = new Map();
  const liveOrder = [];

  for (const raw of Array.isArray(formattedViews) ? formattedViews : []) {
    if (!raw || !raw.engine) continue;
    const canonicalId = resolveCanonicalEngineId(raw.engine);
    if (!canonicalId) continue;
    const catalogMeta = catalogMap.get(canonicalId) || null;
    const normalized = {
      ...raw,
      engine: canonicalId,
      label: String(raw.label || catalogMeta?.label || canonicalId).trim(),
      acpCapable: Boolean(raw.acpCapable || raw.acpSupported || raw.acpRegistryId || catalogMeta?.acpCapable),
      ...(raw.acpRegistryId || catalogMeta?.acpRegistryId
        ? { acpRegistryId: String(raw.acpRegistryId || catalogMeta?.acpRegistryId).trim() }
        : {}),
      ...(raw.vendor || catalogMeta?.vendor ? { vendor: String(raw.vendor || catalogMeta?.vendor).trim() } : {}),
      ...(raw.category || catalogMeta?.category
        ? { category: String(raw.category || catalogMeta?.category).trim() }
        : {}),
      ...(sanitizeInstallLink(raw.installLink) || catalogMeta?.installLink
        ? { installLink: sanitizeInstallLink(raw.installLink) || catalogMeta?.installLink }
        : {}),
      ...(catalogMeta?.coreEngine ? { coreEngine: true } : {}),
      ...(catalogMeta?.catalogSource ? { catalogSource: catalogMeta.catalogSource } : {}),
    };
    const prev = merged.get(canonicalId);
    if (!prev) {
      merged.set(canonicalId, mergeEngineViewRecord(normalized, normalized, catalogMeta));
      liveOrder.push(canonicalId);
    } else {
      merged.set(canonicalId, mergeEngineViewRecord(prev, normalized, catalogMeta));
    }
  }

  const tailIds = [];
  if (includeCatalog) {
    const missing = catalog.filter((item) => !merged.has(item.engine));
    missing.sort((a, b) => {
      const rank = (x) => (x.coreEngine ? 0 : x.acpCapable ? 1 : 2);
      const dr = rank(a) - rank(b);
      if (dr !== 0) return dr;
      return String(a.label || a.engine).localeCompare(String(b.label || b.engine));
    });
    for (const meta of missing) {
      merged.set(meta.engine, buildUninstalledCatalogView(meta));
      tailIds.push(meta.engine);
    }
  }

  const ordered = [...liveOrder, ...tailIds].map((id) => merged.get(id)).filter(Boolean);
  return attachSharedProtocolAndKernelLinks(ordered);
}
