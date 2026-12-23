export const VALID_DEVICE_ICON_KINDS = new Set([
  "monitor",
  "laptop",
  "smartphone",
  "server",
  "user",
]);

export const DEVICE_TYPE_ORDER = ["monitor", "laptop", "server", "smartphone", "user"];

const MOBILE_NAME_RE =
  /android|iphone|ipad|smartphone|(?:^|[\s._\-/()[\]])(?:pixel|galaxy|oneplus|xiaomi|redmi|huawei|oppo|vivo|honor|mobile|phone)(?=$|[\s._\-/()[\]0-9])|手机|安卓/i;
const DESKTOP_MAC_NAME_RE =
  /(?:^|[\s._\-/()[\]])(?:imac|mac[\s._-]?mini|mac[\s._-]?studio|mac[\s._-]?pro)(?=$|[\s._\-/()[\]0-9])/i;
const LAPTOP_NAME_RE =
  /macbook|thinkpad|ideapad|matebook|zenbook|vivobook|chromebook|ultrabook|elitebook|probook|omnibook|zbook|(?:^|[\s._\-/()[\]])(?:mbp|mba|xps|latitude|inspiron|spectre|envy|surface|legion|rog|gram|yoga|laptop|notebook|mac|macos)(?=$|[\s._\-/()[\]0-9])|笔记本/i;
const SERVER_NAME_RE =
  /(?:^|[\s._\-/()[\]])(?:server|vps|nas|cloud|ecs|rack|docker|k8s|cluster|ubuntu|debian|centos|alpine|fedora|homelab)(?=$|[\s._\-/()[\]0-9])|服务器|云主机/i;
const DESKTOP_PC_NAME_RE =
  /(?:^|[\s._\-/()[\]])(?:desktop|workstation|tower|windows|win10|win11|win32|win|pc)(?=$|[\s._\-/()[\]0-9])|台式|工作站/i;

export function resolveDeviceIconKind(device, { fallback = "monitor" } = {}) {
  const safeFallback = VALID_DEVICE_ICON_KINDS.has(fallback) ? fallback : "monitor";
  if (!device) return safeFallback;
  const dev = typeof device === "string" ? { deviceId: device, alias: device } : device;
  if (typeof dev !== "object") return safeFallback;

  if (dev.isAccount || dev.isHuman || dev.isUser) return "user";

  const explicitKind = String(dev.iconKind || dev.deviceType || dev.kind || dev.type || dev.role || "")
    .trim()
    .toLowerCase();
  if (explicitKind) {
    if (/^(?:user|account|human|contact|member|person)$/.test(explicitKind)) return "user";
    if (/^(?:phone|mobile|smartphone|android|ios|iphone|ipad|tablet)$/.test(explicitKind)) return "smartphone";
    if (/^(?:laptop|notebook|macbook|portable)$/.test(explicitKind)) return "laptop";
    if (/^(?:desktop|monitor|pc|workstation|imac|windows|win|win32)$/.test(explicitKind)) return "monitor";
    if (/^(?:server|cloud|vps|nas|docker|container|rack|linux|node)$/.test(explicitKind)) return "server";
  }

  const deviceId = String(dev.deviceId || dev.hubId || dev.id || "").trim();
  if (/^(?:android|and|ios|mobile|phone)[_-]/i.test(deviceId)) return "smartphone";
  if (/^(?:user|usr|acct|account|human)[_-]/i.test(deviceId)) return "user";

  const labels = [dev.hostname, dev.alias, dev.name, dev.serverName, dev.displayName, dev.model]
    .map((v) => String(v || "").trim())
    .filter(Boolean);

  if (labels.length > 0) {
    if (labels.some((s) => MOBILE_NAME_RE.test(s))) return "smartphone";
    if (labels.some((s) => DESKTOP_MAC_NAME_RE.test(s))) return "monitor";
    if (labels.some((s) => LAPTOP_NAME_RE.test(s))) return "laptop";
    if (labels.some((s) => SERVER_NAME_RE.test(s))) return "server";
    if (labels.some((s) => DESKTOP_PC_NAME_RE.test(s))) return "monitor";
  }

  if (/^(?:mac|darwin|osx)[_-]/i.test(deviceId)) return "laptop";
  if (/^(?:win|windows|pc)[_-]/i.test(deviceId)) return "monitor";
  if (/^(?:lnx|linux|srv|server|vps|cloud)[_-]/i.test(deviceId)) return "server";

  const osFields = [dev.platform, dev.os, dev.osLabel]
    .map((v) => String(v || "").trim())
    .filter(Boolean);

  if (osFields.length > 0) {
    if (osFields.some((s) => /(?:^|[\s._\-/()])(?:android|ios|iphoneos|ipados)(?=$|[\s._\-/()0-9])/i.test(s))) return "smartphone";
    if (osFields.some((s) => /(?:^|[\s._\-/()])(?:darwin|macos|mac\s*os|osx)(?=$|[\s._\-/()0-9])/i.test(s))) return "laptop";
    if (osFields.some((s) => /(?:^|[\s._\-/()])(?:win32|win64|windows|win)(?=$|[\s._\-/()0-9])/i.test(s))) return "monitor";
    if (
      osFields.some((s) =>
        /(?:^|[\s._\-/()])(?:linux|freebsd|openbsd|netbsd|ubuntu|debian|centos|alpine|arch|fedora|unix)(?=$|[\s._\-/()0-9])/i.test(s)
      )
    ) {
      return "server";
    }
  }

  const hasHostSignal = Boolean(
    deviceId || dev.origin || dev.publicUrl || dev.host || dev.port || dev.hostname || dev.serverName || dev.isSelf
  );
  if (!hasHostSignal && (dev.email || dev.username || dev.accountId || dev.name || dev.alias || dev.displayName)) {
    return "user";
  }

  return safeFallback;
}

export function getDeviceTypeLabel(deviceOrKind, peersCopy = {}) {
  const kind =
    typeof deviceOrKind === "string" && VALID_DEVICE_ICON_KINDS.has(deviceOrKind)
      ? deviceOrKind
      : resolveDeviceIconKind(deviceOrKind);
  const p = peersCopy && typeof peersCopy === "object" ? peersCopy : {};
  if (kind === "laptop") return p.typeLaptop || "Laptop";
  if (kind === "server") return p.typeServer || "Server";
  if (kind === "smartphone") return p.typeSmartphone || "Phone";
  if (kind === "user") return p.typeUser || "Contact";
  return p.typeMonitor || "Desktop";
}

export function groupDevicesByType(devices = []) {
  const list = Array.isArray(devices) ? devices.filter(Boolean) : [];
  const buckets = new Map();
  for (const kind of DEVICE_TYPE_ORDER) buckets.set(kind, []);
  for (const dev of list) {
    const kind = resolveDeviceIconKind(dev);
    const key = buckets.has(kind) ? kind : "monitor";
    buckets.get(key).push(dev);
  }
  const groups = [];
  for (const kind of DEVICE_TYPE_ORDER) {
    const items = buckets.get(kind);
    if (items && items.length > 0) groups.push({ kind, items });
  }
  return groups;
}

export function sortDevicesByType(devices = []) {
  return groupDevicesByType(devices).flatMap((g) => g.items);
}
