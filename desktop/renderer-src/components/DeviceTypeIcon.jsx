import React from "react";
import { Laptop, Monitor, Server, Smartphone, User } from "lucide-react";
import { ICON_STROKE } from "@/lib/icons";
import { resolveDeviceIconKind } from "../../../src/ui/public/device-types.js";

const ICON_MAP = {
  monitor: Monitor,
  laptop: Laptop,
  server: Server,
  smartphone: Smartphone,
  user: User,
};

export function DeviceTypeIcon({
  device = null,
  kind = "",
  size = 14,
  strokeWidth = ICON_STROKE,
  className = "",
}) {
  const resolved = kind || resolveDeviceIconKind(device);
  const Icon = ICON_MAP[resolved] || Monitor;
  return (
    <Icon
      size={size}
      strokeWidth={strokeWidth}
      data-device-icon-kind={resolved}
      aria-hidden="true"
      className={className ? `shrink-0 ${className}` : "shrink-0"}
    />
  );
}
