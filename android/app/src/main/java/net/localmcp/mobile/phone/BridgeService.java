package net.localmcp.mobile.phone;

import android.content.Context;
import java.util.concurrent.CopyOnWriteArrayList;
import org.json.JSONArray;
import org.json.JSONObject;

/** LocalMCP bridge lifecycle coordinating DroidPod phone core and optional Go mobile-node sidecar. */
public final class BridgeService {
    public interface PauseListener {
        void onPausedChanged(boolean paused);
    }

    static volatile String PACKAGE = "net.localmcp.mobile";
    private static final CopyOnWriteArrayList<PauseListener> PAUSE_LISTENERS = new CopyOnWriteArrayList<>();

    private BridgeService() {}

    static void ensureStarted(Context ctx) {
        if (ctx != null) {
            PACKAGE = ctx.getPackageName();
            BridgeState.get().paused = Prefs.isPaused(ctx);
        }
        BridgeState.get().serviceRunning = true;
    }

    public static boolean startStandaloneNode(Context ctx, String tunnelMode) {
        if (ctx != null) {
            PACKAGE = ctx.getPackageName();
            BridgeState.get().paused = Prefs.isPaused(ctx);
        }
        return MobileNodeManager.get().start(ctx, tunnelMode);
    }

    public static void stopStandaloneNode(Context ctx, boolean clearEnabledFlag) {
        MobileNodeManager.get().stop(ctx, clearEnabledFlag);
    }

    public static boolean isStandaloneNodeEnabled(Context ctx) {
        return ctx != null && TunnelEnvHelper.isNodeEnabled(ctx);
    }

    public static boolean isStandaloneNodeRunning() {
        return MobileNodeManager.get().isRunning();
    }

    public static JSONObject getStandaloneNodeStatus(Context ctx) {
        return MobileNodeManager.get().getStatusJson(ctx);
    }

    public static JSONArray getDiagnosticsEventsJson() {
        return Diagnostics.snapshot();
    }

    public static String getAccessibilityStatus(Context ctx) {
        return MobileNodeManager.get().getAccessibilityStatus(ctx);
    }

    public static String getStandaloneNodeSecret(Context ctx) {
        return MobileNodeManager.get().getNodeSecret(ctx);
    }

    public static boolean rotateStandaloneNodeSecret(Context ctx) {
        return MobileNodeManager.get().rotateNodeSecret(ctx);
    }

    public static boolean setStandaloneNodeTunnelMode(Context ctx, String tunnelMode) {
        if (ctx == null) {
            return false;
        }
        Context appCtx = ctx.getApplicationContext();
        String mode = tunnelMode == null ? "none" : tunnelMode.trim();
        TunnelEnvHelper.setTunnelMode(appCtx, mode);
        if (MobileNodeManager.get().isRunning()) {
            MobileNodeManager.get().stop(appCtx, false);
            return MobileNodeManager.get().start(appCtx, mode);
        }
        return true;
    }

    public static boolean setStandaloneNodePermission(Context ctx, String permission) {
        if (ctx == null) {
            return false;
        }
        Context appCtx = ctx.getApplicationContext();
        TunnelEnvHelper.setPermission(appCtx, permission);
        if (MobileNodeManager.get().isRunning()) {
            String mode = TunnelEnvHelper.getTunnelMode(appCtx);
            MobileNodeManager.get().stop(appCtx, false);
            return MobileNodeManager.get().start(appCtx, mode);
        }
        return true;
    }

    public static boolean setStandaloneNodeCfConfig(Context ctx, String hostname, String token) {
        if (ctx == null) {
            return false;
        }
        return MobileNodeManager.get().setCfConfig(ctx, hostname, token);
    }

    public static boolean resetStandaloneNodeCfAuth(Context ctx) {
        if (ctx == null) {
            return false;
        }
        return MobileNodeManager.get().resetCfAuth(ctx);
    }

    static void accessibilityChanged() {
        BridgeState.get().accessibilityConnected = PhoneAccessibilityService.instance != null;
        if (BridgeState.get().accessibilityConnected) {
            BridgeState.get().serviceRunning = true;
        }
    }

    static void accessibilityChanged(Context ctx, boolean connected) {
        if (ctx != null) {
            PACKAGE = ctx.getPackageName();
        }
        BridgeState.get().accessibilityConnected = connected;
        if (connected) {
            BridgeState.get().serviceRunning = true;
        }
    }

    static void refreshPowerAndDataState(Context ctx) {
        // Updated on demand by TunnelEnvHelper / MobileNodeManager when standalone node runs.
    }

    public static boolean isStandaloneNodePaused(Context ctx) {
        return ctx != null && Prefs.isPaused(ctx);
    }

    public static boolean isStandaloneNodeSensitiveGuardEnabled(Context ctx) {
        return ctx == null || Prefs.sensitiveGuardEnabled(ctx);
    }

    public static boolean setStandaloneNodeSensitiveGuard(Context ctx, boolean enabled) {
        if (ctx == null) {
            return false;
        }
        Prefs.setSensitiveGuardEnabled(ctx.getApplicationContext(), enabled);
        return true;
    }

    public static boolean isStandaloneNodeShowOverlayEnabled(Context ctx) {
        return ctx == null || Prefs.showOverlayEnabled(ctx);
    }

    public static boolean setStandaloneNodeShowOverlay(Context ctx, boolean enabled) {
        if (ctx == null) {
            return false;
        }
        Context appCtx = ctx.getApplicationContext();
        Prefs.setShowOverlayEnabled(appCtx, enabled);
        if (!enabled) {
            PhoneAccessibilityService.hideOverlayIfRunning();
        }
        return true;
    }

    public static boolean isStandaloneNodePasswordGuardEnabled(Context ctx) {
        return ctx == null || Prefs.passwordGuardEnabled(ctx);
    }

    public static boolean setStandaloneNodePasswordGuard(Context ctx, boolean enabled) {
        if (ctx == null) {
            return false;
        }
        Prefs.setPasswordGuardEnabled(ctx.getApplicationContext(), enabled);
        return true;
    }

    public static void addPauseListener(PauseListener listener) {
        if (listener != null) {
            PAUSE_LISTENERS.addIfAbsent(listener);
        }
    }

    public static void removePauseListener(PauseListener listener) {
        if (listener != null) {
            PAUSE_LISTENERS.remove(listener);
        }
    }

    public static boolean setStandaloneNodePaused(Context ctx, boolean paused) {
        if (ctx == null) {
            return false;
        }
        Context appCtx = ctx.getApplicationContext();
        setPaused(appCtx, paused);
        Diagnostics.record(appCtx, paused ? Diagnostics.Event.NODE_PAUSED : Diagnostics.Event.NODE_RESUMED);
        return true;
    }

    static void setPaused(Context ctx, boolean paused) {
        InputPauseGuard.setPaused(ctx, paused);
        BridgeState.get().paused = paused;
        if (paused) {
            PhoneAccessibilityService.clearScreenshotsNow();
            FileTransferStore.shared().clear();
        }
        for (PauseListener listener : PAUSE_LISTENERS) {
            try {
                listener.onPausedChanged(paused);
            } catch (Throwable ignored) {
            }
        }
    }
}
