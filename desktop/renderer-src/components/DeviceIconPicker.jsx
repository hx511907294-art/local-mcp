import React, { useEffect, useState } from "react";
import { Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const COPY = {
  zh: {
    label: "设备图标",
    hint: "区分多台设备，上传自动居中裁切压缩（128px PNG + 32/48px ICO）",
    customBtn: "自定义",
    presets: {
      default: "默认",
      windows: "Win",
      mac: "Mac",
      linux: "Linux",
      server: "服务器",
    },
    errPrefix: "图标更新失败：",
  },
  en: {
    label: "Device Icon",
    hint: "Distinguish devices; uploads auto center-crop & compress (128px PNG + 32/48px ICO)",
    customBtn: "Custom",
    presets: {
      default: "Default",
      windows: "Win",
      mac: "Mac",
      linux: "Linux",
      server: "Server",
    },
    errPrefix: "Icon update failed: ",
  },
  ja: {
    label: "デバイスアイコン",
    hint: "端末識別用。画像は自動で正方形トリミング・圧縮（128px PNG + 32/48px ICO）",
    customBtn: "カスタム",
    presets: {
      default: "既定",
      windows: "Win",
      mac: "Mac",
      linux: "Linux",
      server: "サーバー",
    },
    errPrefix: "アイコン更新失敗：",
  },
};

function resolveLang(langPref) {
  const raw = String(langPref || "auto").trim().toLowerCase();
  const check = raw === "auto" ? String(navigator?.language || "zh").toLowerCase() : raw;
  if (check.startsWith("ja")) return "ja";
  if (check.startsWith("en")) return "en";
  return "zh";
}

function formatKb(bytes) {
  const n = Number(bytes || 0);
  if (!n) return "";
  return `${(n / 1024).toFixed(1)} KB`;
}

export function DeviceIconPicker({ lang = "auto" }) {
  const t = COPY[resolveLang(lang)] || COPY.zh;
  const [iconState, setIconState] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => {
    let active = true;
    window.mcpDesktop
      ?.invoke?.("getDeviceIcon")
      .then((res) => {
        if (active && res) setIconState(res);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  async function handlePreset(presetId) {
    if (busy) return;
    setBusy(true);
    setErr("");
    try {
      const next = await window.mcpDesktop?.invoke?.("setDeviceIconPreset", { presetId });
      if (next) setIconState(next);
    } catch (e) {
      setErr(`${t.errPrefix}${e?.message || String(e)}`);
    } finally {
      setBusy(false);
    }
  }

  async function handleUpload() {
    if (busy) return;
    setBusy(true);
    setErr("");
    try {
      const res = await window.mcpDesktop?.invoke?.("pickCustomDeviceIcon");
      if (res && !res.canceled && res.icon) {
        setIconState(res.icon);
      }
    } catch (e) {
      setErr(`${t.errPrefix}${e?.message || String(e)}`);
    } finally {
      setBusy(false);
    }
  }

  const activeId = iconState?.presetId || "default";
  const presets = iconState?.presets || [];
  const sizeBadge = iconState?.pngBytes ? `128px · ${formatKb(iconState.pngBytes)}` : "";

  return (
    <div className="flex flex-col gap-2 py-2.5">
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2.5">
          {iconState?.previewDataUrl && (
            <img
              src={iconState.previewDataUrl}
              alt={t.label}
              className="h-7 w-7 shrink-0 rounded-[4px] border border-border object-cover"
            />
          )}
          <div className="flex min-w-0 flex-col">
            <div className="flex items-center gap-2">
              <span className="text-[14px] text-foreground">{t.label}</span>
              {sizeBadge && (
                <span className="font-mono text-[11px] text-muted-foreground">{sizeBadge}</span>
              )}
            </div>
            <span className="truncate text-[11.5px] text-muted-foreground">{t.hint}</span>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {presets.map((p) => {
            const selected = activeId === p.id;
            const title = t.presets[p.id] || p.id;
            return (
              <button
                key={p.id}
                type="button"
                disabled={busy}
                title={title}
                aria-label={title}
                onClick={() => handlePreset(p.id)}
                className={cn(
                  "flex h-7 w-7 items-center justify-center rounded-[3px] border p-0.5 transition-colors",
                  selected
                    ? "border-primary bg-primary/15 ring-1 ring-primary/50"
                    : "border-border bg-muted/30 hover:border-foreground/30"
                )}
              >
                <img
                  src={p.previewDataUrl}
                  alt={title}
                  className="h-5 w-5 rounded-[2px] object-cover"
                />
              </button>
            );
          })}
          <Button
            type="button"
            variant={activeId === "custom" ? "default" : "outline"}
            size="xs"
            disabled={busy}
            className="ml-0.5 h-7 gap-1 rounded-[3px] px-2 text-[12px]"
            onClick={handleUpload}
          >
            <Upload className="h-3 w-3" />
            <span>{t.customBtn}</span>
          </Button>
        </div>
      </div>
      {err && <div className="text-[11.5px] text-destructive">{err}</div>}
    </div>
  );
}
