import React, { useEffect, useState } from "react";
import {
  Activity,
  ChevronRight,
  Copy,
  ExternalLink,
  KeyRound,
  Link2,
  QrCode,
  Shield,
  SlidersHorizontal,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { ICON_CLS, ICON_SIZE, ICON_STROKE } from "@/lib/icons";
import { cn } from "@/lib/utils";
import {
  PeerSignalBars,
  formatPeerChannel,
  formatPeerSystemLabel,
} from "./PeerTelemetryPopover.jsx";
import { DeviceTypeIcon } from "./components/DeviceTypeIcon.jsx";
import { formatCleanDeviceName, getDeviceOsLabel } from "../../src/ui/public/device-types.js";

export function DeviceDetailModal({
  open,
  device,
  selfEndpoints = null,
  selfConnectionInfo = null,
  selfConnected = false,
  selfPermissions = null,
  permDefs = [],
  isReadOnlyTier = false,
  isFullControlTier = false,
  canOpenSelfWorkbench = false,
  dCopy = {},
  pushToast,
  onClose,
  onSaveSelfMeta,
  onCopySelfConnectorUrl,
  onOpenSelfWorkbench,
  onSetPermissionTier,
  onTogglePermission,
  onOpenAllPerms,
  onUpdatePeer,
  onRemovePeer,
  onPingPeer,
  onCopyText,
  onFetchPeerConnectionInfo,
  onOpenPeerWorkbench,
  onOpenPeerManager,
}) {
  const copy = dCopy?.peers || {};
  const permsCopy = dCopy?.perms || {};
  const connectCopy = dCopy?.connect || {};
  const isSelf = Boolean(device?.isSelf);
  const devId = String(device?.deviceId || "local").trim() || "local";
  const initialName = formatCleanDeviceName(
    device?.alias || device?.displayName || device?.hostname || devId,
    devId
  );
  const initialNote = String(device?.contactProfile?.note || device?.note || "").trim();

  const [nameDraft, setNameDraft] = useState(initialName);
  const [noteDraft, setNoteDraft] = useState(initialNote);
  const [savingMeta, setSavingMeta] = useState(false);
  const [probing, setProbing] = useState(false);
  const [busyAction, setBusyAction] = useState("");
  const [confirmOwnerAccess, setConfirmOwnerAccess] = useState(false);

  useEffect(() => {
    if (!open || !device) return;
    setNameDraft(
      formatCleanDeviceName(
        device?.alias || device?.displayName || device?.hostname || devId,
        devId
      )
    );
    setNoteDraft(String(device?.contactProfile?.note || device?.note || "").trim());
    setConfirmOwnerAccess(false);
  }, [open, devId, device?.alias, device?.displayName, device?.hostname, device?.contactProfile?.note, device?.note]);

  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (e) => {
      if (e.key === "Escape") onClose?.();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open || !device) return null;

  const isOnline = Boolean(isSelf || device.online || device.status === "online");
  const rttMs =
    !isSelf && typeof device.rttMs === "number" && Number.isFinite(device.rttMs)
      ? device.rttMs
      : null;
  const isDirect =
    device.transportMode === "direct" ||
    (device.transportMode !== "relay" && Boolean(device.directLan));
  const perm = device.permission === "readonly" ? "readonly" : "full";
  const canManageTrust =
    !isSelf && device.contactType !== "contact" && perm !== "readonly";

  const statusParts = [];
  if (isSelf) statusParts.push(copy.thisDeviceTag || "Local");
  statusParts.push(
    isOnline ? copy.statusOnline || "Online" : copy.statusReconnecting || "Waiting"
  );
  if (!isSelf && isOnline) {
    if (rttMs !== null) statusParts.push(`${rttMs} ms`);
    statusParts.push(isDirect ? copy.linkDirect || "Direct" : copy.linkRelay || "Relay");
  }

  const hostRaw = String(
    device.publicUrl ||
      device.tunnelUrl ||
      device.endpoints?.publicHttpUrl ||
      selfEndpoints?.publicHttpUrl ||
      device.remoteAddress ||
      ""
  )
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/+$/, "");

  const metaParts = [];
  const osLabel = getDeviceOsLabel(device);
  if (osLabel) metaParts.push(osLabel);
  if (hostRaw) metaParts.push(hostRaw);
  const sysLabel = formatPeerSystemLabel(device);
  if (sysLabel && sysLabel !== "--") metaParts.push(sysLabel);

  const tierCode = isReadOnlyTier
    ? "READ-ONLY"
    : isFullControlTier
      ? "FULL CONTROL"
      : permsCopy.modeCustom || "CUSTOM";
  const tierDesc = isReadOnlyTier
    ? permsCopy.modeReadOnlyDesc || ""
    : isFullControlTier
      ? permsCopy.modeFullDesc || ""
      : permsCopy.modeCustomDesc || "";

  const selfPermItems =
    isSelf && selfPermissions
      ? [
          {
            key: "FS_READ",
            code: "FS.READ",
            title: permsCopy.readSearch || "Search & read files",
            enabled: true,
            toggleable: false,
          },
          {
            key: "SENSITIVE_PATH_GUARD",
            code: "SEC.GUARD",
            title: permsCopy.sensitiveGuard || "Sensitive path guard",
            enabled: isReadOnlyTier ? true : selfPermissions.SENSITIVE_PATH_GUARD !== false,
            toggleable: !isReadOnlyTier,
          },
          ...(Array.isArray(permDefs) ? permDefs : []).map((d) => ({
            key: d.key,
            code: d.code,
            title: d.title,
            enabled: Boolean(selfPermissions[d.key]),
            toggleable: !isReadOnlyTier,
          })),
        ]
      : [];

  const peerTransportSummary = [
    formatPeerChannel(device, copy),
    osLabel || (sysLabel && sysLabel !== "--" ? sysLabel : ""),
  ]
    .filter(Boolean)
    .join(" · ");

  const peerCapabilitySummary = [
    perm === "readonly" ? copy.permReadonly || "Read-only" : copy.permFull || "Full control",
    device.ownerAccess ? copy.ownerAllowBtn || "Key access ON" : "",
  ]
    .filter(Boolean)
    .join(" · ");

  const selfCopyUrlDisabled = Boolean(busyAction) || (Boolean(onCopySelfConnectorUrl) && !selfConnected);

  const handleSaveMeta = async (e) => {
    e.preventDefault();
    if (savingMeta) return;
    const cleanName = nameDraft.trim();
    const cleanNote = noteDraft.trim();
    if (!cleanName) return;
    setSavingMeta(true);
    try {
      if (isSelf) {
        const res = await onSaveSelfMeta?.({ alias: cleanName, note: cleanNote });
        if (res?.ok !== false) {
          pushToast?.((copy.updatedToast || "Updated {name}").replace("{name}", cleanName));
        } else {
          pushToast?.(res?.error || "Failed", true);
        }
      } else {
        const res = await onUpdatePeer?.(devId, { alias: cleanName, note: cleanNote });
        if (res?.ok) {
          pushToast?.((copy.updatedToast || "Updated {name}").replace("{name}", cleanName));
        } else {
          pushToast?.(res?.error || "Failed", true);
        }
      }
    } finally {
      setSavingMeta(false);
    }
  };

  const handleCopyConnectionValue = async (kind) => {
    if (busyAction) return;
    setBusyAction(kind);
    try {
      if (isSelf && kind === "url" && onCopySelfConnectorUrl) {
        await onCopySelfConnectorUrl();
        return;
      }
      let value = "";
      if (isSelf) {
        value =
          kind === "key"
            ? String(selfConnectionInfo?.secretKey || "").trim()
            : String(selfConnectionInfo?.url || "").trim();
      } else {
        const res = await onFetchPeerConnectionInfo?.(devId);
        if (!res?.ok) {
          pushToast?.(res?.error || copy.infoUnavailableToast || "Unavailable", true);
          return;
        }
        value =
          kind === "key"
            ? String(res.secretKey || "").trim()
            : String(res.url || "").trim();
      }
      if (!value) {
        pushToast?.(copy.infoUnavailableToast || "Unavailable", true);
        return;
      }
      await onCopyText?.(value);
      pushToast?.(copy.copiedBtn || "Copied");
    } catch (err) {
      pushToast?.(err?.message || copy.infoUnavailableToast || "Failed", true);
    } finally {
      setBusyAction("");
    }
  };

  const handleSelfTierChange = async (tier) => {
    if (!isSelf || !onSetPermissionTier || busyAction) return;
    if ((tier === "readonly" && isReadOnlyTier) || (tier === "full" && isFullControlTier)) return;
    setBusyAction(`selfTier:${tier}`);
    try {
      await onSetPermissionTier(tier);
    } finally {
      setBusyAction("");
    }
  };

  const handleSelfPermToggle = async (key, checked) => {
    if (!isSelf || !onTogglePermission || busyAction) return;
    setBusyAction(`selfPerm:${key}`);
    try {
      await onTogglePermission(key, checked);
    } finally {
      setBusyAction("");
    }
  };

  const handleOpenPeerWorkbench = async () => {
    if (isSelf || !isOnline || !onOpenPeerWorkbench || busyAction) return;
    setBusyAction("remoteWorkbench");
    try {
      await onOpenPeerWorkbench(devId, device);
    } catch (err) {
      pushToast?.(err?.message || copy.infoUnavailableToast || "Unavailable", true);
    } finally {
      setBusyAction("");
    }
  };

  const handleProbe = async () => {
    if (isSelf || probing || !onPingPeer) return;
    setProbing(true);
    try {
      await onPingPeer(devId);
    } finally {
      setProbing(false);
    }
  };

  const handlePermissionChange = async (nextPerm) => {
    if (isSelf || perm === nextPerm || busyAction) return;
    setBusyAction(`perm:${nextPerm}`);
    try {
      const res = await onUpdatePeer?.(devId, { permission: nextPerm });
      if (res?.ok) {
        pushToast?.((copy.updatedToast || "Updated {name}").replace("{name}", initialName));
      } else if (res?.error) {
        pushToast?.(res.error, true);
      }
    } finally {
      setBusyAction("");
    }
  };

  const handleToggleOwnerAccess = async (confirmed = false) => {
    if (isSelf || busyAction) return;
    const nextEnabled = !Boolean(device.ownerAccess);
    if (nextEnabled && !confirmed) {
      setConfirmOwnerAccess(true);
      return;
    }
    setConfirmOwnerAccess(false);
    setBusyAction("ownerAccess");
    try {
      const res = await onUpdatePeer?.(devId, { ownerAccess: nextEnabled });
      if (res?.ok) {
        pushToast?.((copy.updatedToast || "Updated {name}").replace("{name}", initialName));
      } else if (res?.error) {
        pushToast?.(res.error, true);
      }
    } finally {
      setBusyAction("");
    }
  };

  const handleRemove = async () => {
    if (isSelf || busyAction) return;
    setBusyAction("remove");
    try {
      const res = await onRemovePeer?.(devId);
      if (res?.ok) {
        pushToast?.((copy.removedToast || "Removed {name}").replace("{name}", initialName));
        onClose?.();
      } else if (res?.error) {
        pushToast?.(res.error, true);
      }
    } finally {
      setBusyAction("");
    }
  };

  return (
    <div
      className="fixed inset-0 z-[82] flex items-center justify-center bg-black/55 p-4 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose?.();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={copy.detailTitle || initialName}
        data-device-detail-dialog="true"
        data-device-id={devId}
        className="hg-modal-card flex max-h-[calc(100vh-32px)] w-full max-w-[540px] flex-col overflow-hidden rounded-[3px] border border-border bg-popover text-popover-foreground shadow-[0_18px_40px_-14px_rgba(0,0,0,0.62)]"
      >
        <span className="block h-[2px] w-full shrink-0 bg-[var(--hg-accent)]" />
        <div className="hg-hatch flex shrink-0 items-center justify-between gap-3 border-b border-border px-5 py-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="shrink-0 font-mono text-[13px] font-semibold text-muted-foreground">
              [ {copy.detailTag || "02 // DEVICE"} ]
            </span>
            <span className="truncate text-[15px] font-semibold text-foreground">
              {initialName}
            </span>
          </div>
          <button
            type="button"
            data-device-detail-close="true"
            aria-label={copy.closeBtn || "Close"}
            title={copy.closeBtn || "Close"}
            className="inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-[2px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            onClick={() => onClose?.()}
          >
            <X size={ICON_SIZE.sm} strokeWidth={ICON_STROKE} />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {/* Hero Summary Card (aligned with Mobile/Web Device Detail) */}
          <section className="rounded-[3px] border border-border bg-card/85 p-3.5">
            <div className="flex items-start justify-between gap-3">
              <div className="flex min-w-0 flex-1 items-center gap-3">
                <span className="flex size-10 shrink-0 items-center justify-center rounded-[3px] border border-border bg-muted/40">
                  <DeviceTypeIcon device={device} size={18} className="text-foreground" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span
                      className={`size-2 shrink-0 rounded-full ${
                        isOnline ? "bg-emerald-500" : "bg-amber-500"
                      }`}
                      aria-hidden="true"
                    />
                    <span className="truncate text-[15px] font-semibold text-foreground">
                      {initialName}
                    </span>
                  </div>
                  {metaParts.length > 0 && (
                    <div className="mt-0.5 truncate font-mono text-[13px] text-muted-foreground select-text">
                      {metaParts.join(" · ")}
                    </div>
                  )}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {!isSelf && <PeerSignalBars online={isOnline} rttMs={rttMs} />}
                <span className="font-mono text-[13px] text-muted-foreground tabular-nums">
                  {statusParts.join(" · ")}
                </span>
              </div>
            </div>

            {isSelf ? (
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border/80 pt-2.5 text-[13px]">
                <span className="font-mono text-[13px] text-muted-foreground">
                  {tierCode}
                </span>
                {onOpenSelfWorkbench && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    data-device-detail-open-workbench="true"
                    disabled={!canOpenSelfWorkbench}
                    onClick={() => onOpenSelfWorkbench()}
                    className="h-7 shrink-0 gap-1.5 rounded-[2px] px-2.5 text-[13px]"
                  >
                    <QrCode size={13} strokeWidth={ICON_STROKE} />
                    <span>{copy.mobileConnectBtn || "Mobile QR"}</span>
                  </Button>
                )}
              </div>
            ) : (
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border/80 pt-2.5 text-[13px]">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[13px] text-muted-foreground">
                  <span>{formatPeerChannel(device, copy)}</span>
                  {device.remoteAddress && <span className="select-text">{device.remoteAddress}</span>}
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={!isOnline || probing}
                  onClick={() => void handleProbe()}
                  className="h-7 shrink-0 gap-1.5 rounded-[2px] px-2.5 text-[13px]"
                >
                  <Activity size={13} strokeWidth={ICON_STROKE} />
                  <span>
                    {probing ? copy.telemetryPingingBtn || "Probing..." : copy.telemetryPingBtn || "Ping"}
                  </span>
                </Button>
              </div>
            )}
          </section>

          {/* Section 1: Device Info */}
          <section className="space-y-2">
            <div className="font-mono text-[13px] font-semibold text-muted-foreground">
              {copy.deviceInfoTag || "Device info"}
            </div>
            <form
              onSubmit={handleSaveMeta}
              className="space-y-2.5 rounded-[3px] border border-border bg-card/60 p-3.5"
            >
              <label className="block space-y-1">
                <span className="text-[13px] font-medium text-muted-foreground">
                  {copy.deviceNameLabel || "Device name"}
                </span>
                <Input
                  type="text"
                  maxLength={64}
                  value={nameDraft}
                  onChange={(e) => setNameDraft(e.target.value)}
                  disabled={savingMeta}
                  data-device-detail-name-input="true"
                  className="h-9 rounded-[2px] text-[13px]"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-[13px] font-medium text-muted-foreground">
                  {copy.deviceNoteLabel || "Note"}
                </span>
                <Input
                  type="text"
                  maxLength={240}
                  value={noteDraft}
                  onChange={(e) => setNoteDraft(e.target.value)}
                  placeholder={copy.deviceNotePlaceholder || "Add a note"}
                  disabled={savingMeta}
                  data-device-detail-note-input="true"
                  className="h-9 rounded-[2px] text-[13px]"
                />
              </label>
              <div className="flex justify-end pt-1">
                <Button
                  type="submit"
                  size="sm"
                  disabled={savingMeta || !nameDraft.trim()}
                  data-device-detail-save="true"
                  className="hg-accent-btn h-8 rounded-[2px] border border-foreground/15 px-3 text-[13px] font-semibold"
                >
                  {copy.saveBtn || "Save"}
                </Button>
              </div>
            </form>
          </section>

          {/* Section 2: Connection & Key */}
          <section className="space-y-2">
            <div className="font-mono text-[13px] font-semibold text-muted-foreground">
              {copy.connectKeysSectionTag || "Connection & Key"}
            </div>
            <div className="divide-y divide-border overflow-hidden rounded-[3px] border border-border bg-card/60">
              <button
                type="button"
                data-device-detail-copy-url="true"
                disabled={isSelf ? selfCopyUrlDisabled : Boolean(busyAction)}
                onClick={() => void handleCopyConnectionValue("url")}
                className={cn(
                  "flex h-11 w-full cursor-pointer items-center justify-between gap-3 px-3.5 text-left text-[13px] transition-colors disabled:opacity-50",
                  isSelf
                    ? "bg-[var(--hg-accent)]/10 font-semibold text-foreground hover:bg-[var(--hg-accent)]/18"
                    : "font-medium text-foreground hover:bg-muted/50"
                )}
              >
                <span className="flex min-w-0 items-center gap-2.5">
                  <Link2
                    size={ICON_SIZE.sm}
                    strokeWidth={ICON_STROKE}
                    className={isSelf ? "shrink-0 text-[var(--hg-accent-text)]" : "shrink-0 text-muted-foreground"}
                  />
                  <span className="truncate">
                    {isSelf
                      ? copy.copyConnectorUrlBtn || connectCopy.copyUrl || copy.copyUrlBtn || "Copy URL"
                      : copy.copyUrlBtn || "Copy URL"}
                  </span>
                </span>
                <Copy size={ICON_SIZE.sm} strokeWidth={ICON_STROKE} className="shrink-0 text-muted-foreground" />
              </button>
              <button
                type="button"
                data-device-detail-copy-key="true"
                disabled={Boolean(busyAction)}
                onClick={() => void handleCopyConnectionValue("key")}
                className="flex h-11 w-full cursor-pointer items-center justify-between gap-3 px-3.5 text-left text-[13px] font-medium text-foreground transition-colors hover:bg-muted/50 disabled:opacity-50"
              >
                <span className="flex min-w-0 items-center gap-2.5">
                  <KeyRound size={ICON_SIZE.sm} strokeWidth={ICON_STROKE} className="shrink-0 text-muted-foreground" />
                  <span className="truncate">{copy.copyKeyBtn || "Copy access key"}</span>
                </span>
                <Copy size={ICON_SIZE.sm} strokeWidth={ICON_STROKE} className="shrink-0 text-muted-foreground" />
              </button>
            </div>
          </section>

          {/* Section 3: Manage & Permissions */}
          {isSelf ? (
            <section className="space-y-2" data-device-detail-self-manage="true">
              <div className="font-mono text-[13px] font-semibold text-muted-foreground">
                {copy.managePermsTag || "Manage & Permissions"}
              </div>
              <div className="divide-y divide-border overflow-hidden rounded-[3px] border border-border bg-card/60">
                <div className="flex min-h-[44px] flex-wrap items-center justify-between gap-2.5 px-3.5 py-2">
                  <span className="text-[13px] font-medium text-foreground">
                    {dCopy?.nav?.perms || copy.permLabel || "Permissions"}
                  </span>
                  <div
                    role="group"
                    aria-label={dCopy?.nav?.perms || "Permissions"}
                    className="inline-grid h-8 shrink-0 grid-cols-2 items-center rounded-[2px] border border-border bg-muted/40 p-0.5"
                  >
                    <button
                      type="button"
                      data-device-detail-self-perm="readonly"
                      disabled={Boolean(busyAction) || !onSetPermissionTier}
                      onClick={() => void handleSelfTierChange("readonly")}
                      className={cn(
                        "h-full cursor-pointer whitespace-nowrap rounded-[2px] px-2.5 text-[13px] font-medium transition-colors disabled:opacity-50",
                        isReadOnlyTier
                          ? "bg-primary text-primary-foreground"
                          : "text-muted-foreground hover:text-foreground"
                      )}
                    >
                      {permsCopy.modeReadOnly || copy.permReadonly || "Read-Only"}
                    </button>
                    <button
                      type="button"
                      data-device-detail-self-perm="full"
                      disabled={Boolean(busyAction) || !onSetPermissionTier}
                      onClick={() => void handleSelfTierChange("full")}
                      className={cn(
                        "h-full cursor-pointer whitespace-nowrap rounded-[2px] px-2.5 text-[13px] font-medium transition-colors disabled:opacity-50",
                        isFullControlTier
                          ? "bg-primary text-primary-foreground"
                          : "text-muted-foreground hover:text-foreground"
                      )}
                    >
                      {permsCopy.modeFull || copy.permFull || "Full Control"}
                    </button>
                  </div>
                </div>
                {tierDesc && (
                  <div className="flex min-h-[38px] items-center justify-between gap-3 px-3.5 py-2 text-[13px]">
                    <span className="shrink-0 font-mono text-[13px] text-muted-foreground">
                      {tierCode}
                    </span>
                    <span className="min-w-0 truncate text-right text-muted-foreground">
                      {tierDesc}
                    </span>
                  </div>
                )}
                {selfPermItems.map((item) => (
                  <div
                    key={item.code}
                    className="flex min-h-[42px] items-center justify-between gap-3 px-3.5 py-1.5"
                  >
                    <div className="flex min-w-0 flex-1 items-baseline gap-2.5">
                      <span className="w-[78px] shrink-0 font-mono text-[13px] text-muted-foreground">
                        {item.code}
                      </span>
                      <span
                        className={cn(
                          "min-w-0 truncate text-[13px]",
                          item.enabled ? "text-foreground" : "text-muted-foreground"
                        )}
                        title={item.title}
                      >
                        {item.title}
                      </span>
                    </div>
                    <Switch
                      checked={item.enabled}
                      disabled={!item.toggleable || Boolean(busyAction) || !onTogglePermission}
                      data-device-detail-perm-switch={item.key}
                      aria-label={item.title}
                      onCheckedChange={(checked) => {
                        if (item.toggleable) void handleSelfPermToggle(item.key, checked);
                      }}
                    />
                  </div>
                ))}
                {onOpenAllPerms && (
                  <button
                    type="button"
                    data-device-detail-all-perms="true"
                    disabled={Boolean(busyAction)}
                    onClick={() => onOpenAllPerms()}
                    className="flex h-11 w-full cursor-pointer items-center justify-between gap-3 px-3.5 text-left text-[13px] font-medium text-foreground transition-colors hover:bg-muted/50 disabled:opacity-50"
                  >
                    <span className="flex min-w-0 items-center gap-2.5">
                      <SlidersHorizontal
                        size={ICON_SIZE.sm}
                        strokeWidth={ICON_STROKE}
                        className="shrink-0 text-muted-foreground"
                      />
                      <span className="truncate">{copy.allPermsBtn || dCopy?.nav?.perms || "All permissions"}</span>
                    </span>
                    <ChevronRight
                      size={ICON_SIZE.sm}
                      strokeWidth={ICON_STROKE}
                      className="shrink-0 text-muted-foreground"
                    />
                  </button>
                )}
              </div>
            </section>
          ) : (
            <section className="space-y-2">
              <div className="font-mono text-[13px] font-semibold text-muted-foreground">
                {copy.telemetryManageBtn || "Manage"}
              </div>
              <div className="divide-y divide-border overflow-hidden rounded-[3px] border border-border bg-card/60">
                <div
                  data-device-detail-peer-summary="true"
                  className="grid grid-cols-1 gap-1.5 bg-muted/25 px-3.5 py-2.5 text-[13px]"
                >
                  <div className="flex items-center justify-between gap-3">
                    <span className="shrink-0 text-muted-foreground">
                      {copy.summaryCapabilityLabel || "Effective access"}
                    </span>
                    <span className="min-w-0 truncate font-mono text-[13px] text-foreground">
                      {peerCapabilitySummary}
                    </span>
                  </div>
                  {peerTransportSummary && (
                    <div className="flex items-center justify-between gap-3">
                      <span className="shrink-0 text-muted-foreground">
                        {copy.summaryTransportLabel || "Link & platform"}
                      </span>
                      <span className="min-w-0 truncate font-mono text-[13px] text-foreground">
                        {peerTransportSummary}
                      </span>
                    </div>
                  )}
                </div>
                <div className="flex min-h-[44px] items-center justify-between gap-3 px-3.5 py-2">
                  <span className="text-[13px] font-medium text-foreground">
                    {copy.permLabel || "Device permission"}
                  </span>
                  <div
                    role="group"
                    aria-label={copy.permLabel || "Device permission"}
                    className="inline-flex h-8 items-center rounded-[2px] border border-border bg-muted/40 p-0.5"
                  >
                    {[
                      ["full", copy.permFull || "Full control"],
                      ["readonly", copy.permReadonly || "Read-only"],
                    ].map(([val, label]) => (
                      <button
                        key={val}
                        type="button"
                        data-device-detail-perm={val}
                        disabled={Boolean(busyAction)}
                        onClick={() => void handlePermissionChange(val)}
                        className={`h-full cursor-pointer rounded-[2px] px-2.5 text-[13px] font-medium transition-colors ${
                          perm === val
                            ? "bg-primary text-primary-foreground"
                            : "text-muted-foreground hover:text-foreground"
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
                {canManageTrust && (
                  <>
                    <button
                      type="button"
                      data-device-detail-owner-access="true"
                      disabled={Boolean(busyAction)}
                      onClick={() => void handleToggleOwnerAccess(false)}
                      className="flex h-11 w-full cursor-pointer items-center justify-between gap-3 px-3.5 text-left text-[13px] font-medium text-foreground transition-colors hover:bg-muted/50 disabled:opacity-50"
                    >
                      <span className="flex min-w-0 items-center gap-2.5">
                        <Shield size={ICON_SIZE.sm} strokeWidth={ICON_STROKE} className="shrink-0 text-muted-foreground" />
                        <span className="truncate">
                          {device.ownerAccess
                            ? copy.ownerRevokeBtn || "Revoke key access"
                            : copy.ownerAllowBtn || "Allow key access"}
                        </span>
                      </span>
                      <span className="shrink-0 font-mono text-[13px] text-muted-foreground">
                        {device.ownerAccess ? "ON" : "OFF"}
                      </span>
                    </button>
                    {confirmOwnerAccess && !device.ownerAccess && (
                      <div
                        data-device-detail-owner-confirm="true"
                        className="flex flex-wrap items-center justify-between gap-2.5 border-t border-border bg-muted/40 px-3.5 py-2.5"
                      >
                        <span className="min-w-0 flex-1 text-[13px] text-foreground">
                          {copy.ownerConfirmText || "Allow this device to copy this host access key?"}
                        </span>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={Boolean(busyAction)}
                            onClick={() => setConfirmOwnerAccess(false)}
                            className="h-8 rounded-[2px] px-2.5 text-[13px]"
                          >
                            {copy.cancelBtn || "Cancel"}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            disabled={Boolean(busyAction)}
                            onClick={() => void handleToggleOwnerAccess(true)}
                            className="hg-accent-btn h-8 rounded-[2px] border border-foreground/15 px-3 text-[13px] font-semibold"
                          >
                            {copy.allowBtn || "Allow"}
                          </Button>
                        </div>
                      </div>
                    )}
                  </>
                )}
                {onOpenPeerWorkbench && (
                  <button
                    type="button"
                    data-device-detail-open-remote-workbench="true"
                    disabled={!isOnline || Boolean(busyAction)}
                    onClick={() => void handleOpenPeerWorkbench()}
                    className="flex h-11 w-full cursor-pointer items-center justify-between gap-3 px-3.5 text-left text-[13px] font-medium text-foreground transition-colors hover:bg-muted/50 disabled:opacity-50"
                  >
                    <span className="flex min-w-0 items-center gap-2.5">
                      <ExternalLink
                        size={ICON_SIZE.sm}
                        strokeWidth={ICON_STROKE}
                        className="shrink-0 text-muted-foreground"
                      />
                      <span className="truncate">
                        {copy.openRemoteWorkbenchBtn || "Open remote workbench"}
                      </span>
                    </span>
                    <ChevronRight
                      size={ICON_SIZE.sm}
                      strokeWidth={ICON_STROKE}
                      className="shrink-0 text-muted-foreground"
                    />
                  </button>
                )}
                {onOpenPeerManager && (
                  <button
                    type="button"
                    data-device-detail-open-peer-manager="true"
                    disabled={Boolean(busyAction)}
                    onClick={() => onOpenPeerManager()}
                    className="flex h-11 w-full cursor-pointer items-center justify-between gap-3 px-3.5 text-left text-[13px] font-medium text-foreground transition-colors hover:bg-muted/50 disabled:opacity-50"
                  >
                    <span className="flex min-w-0 items-center gap-2.5">
                      <Users
                        size={ICON_SIZE.sm}
                        strokeWidth={ICON_STROKE}
                        className="shrink-0 text-muted-foreground"
                      />
                      <span className="truncate">
                        {copy.peerOverviewBtn || "Device collaboration"}
                      </span>
                    </span>
                    <ChevronRight
                      size={ICON_SIZE.sm}
                      strokeWidth={ICON_STROKE}
                      className="shrink-0 text-muted-foreground"
                    />
                  </button>
                )}
                <button
                  type="button"
                  data-device-detail-remove="true"
                  disabled={Boolean(busyAction)}
                  onClick={() => void handleRemove()}
                  className="flex h-11 w-full cursor-pointer items-center gap-2.5 px-3.5 text-left text-[13px] font-medium text-destructive transition-colors hover:bg-destructive/10 disabled:opacity-50"
                >
                  <Trash2 size={ICON_SIZE.sm} strokeWidth={ICON_STROKE} />
                  <span>{copy.removeDeviceBtn || "Remove device"}</span>
                </button>
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
