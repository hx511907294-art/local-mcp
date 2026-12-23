package net.localmcp.mobile.phone;

import android.content.Context;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;
import java.io.BufferedReader;
import java.io.File;
import java.io.InputStreamReader;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicBoolean;
import org.json.JSONObject;

/**
 * Supervises the optional Go mobile-node sidecar (liblocalmcp-node.so) and its
 * loopback PhoneLocalRpcServer. Consumes zero RAM and spawns zero processes when stopped.
 */
final class MobileNodeManager {
    private static final int DEFAULT_NODE_PORT = 8790;
    private static final MobileNodeManager INSTANCE = new MobileNodeManager();

    private final AtomicBoolean running = new AtomicBoolean(false);
    private volatile Process nodeProcess;
    private volatile PhoneLocalRpcServer rpcServer;
    private volatile String lastError = "";
    private volatile int activePort = 0;

    private MobileNodeManager() {}

    static MobileNodeManager get() {
        return INSTANCE;
    }

    boolean isRunning() {
        return running.get();
    }

    String getLastError() {
        return lastError;
    }

    synchronized boolean start(Context ctx, String tunnelMode) {
        Context appCtx = ctx.getApplicationContext();
        String mode = (tunnelMode == null || tunnelMode.trim().isEmpty())
            ? TunnelEnvHelper.getTunnelMode(appCtx)
            : tunnelMode.trim();
        TunnelEnvHelper.setTunnelMode(appCtx, mode);
        TunnelEnvHelper.setNodeEnabled(appCtx, true);

        if (running.get() && nodeProcess != null && nodeProcess.isAlive()) {
            return true;
        }

        File nativeDir = new File(appCtx.getApplicationInfo().nativeLibraryDir);
        File nodeBin = new File(nativeDir, "liblocalmcp-node.so");
        if (!nodeBin.exists()) {
            lastError = "liblocalmcp-node.so not bundled in nativeLibraryDir";
            return false;
        }

        try {
            String bridgeToken = TunnelEnvHelper.newEphemeralToken();
            PhoneLocalRpcServer bridge = new PhoneLocalRpcServer(appCtx, bridgeToken);
            int bridgePort = bridge.start();
            rpcServer = bridge;

            File artifactDir = new File(appCtx.getFilesDir(), "mobile-node");
            if (!artifactDir.exists()) {
                artifactDir.mkdirs();
            }

            String deviceId = TunnelEnvHelper.getOrCreateDeviceId(appCtx);
            String nodeSecret = TunnelEnvHelper.getOrCreateNodeSecret(appCtx);

            List<String> cmd = new ArrayList<>();
            cmd.add(nodeBin.getAbsolutePath());
            cmd.add("--port=" + DEFAULT_NODE_PORT);
            cmd.add("--host=127.0.0.1");
            cmd.add("--device-id=" + deviceId);
            cmd.add("--device-name=" + TunnelEnvHelper.defaultDeviceName());
            cmd.add("--bridge-url=http://127.0.0.1:" + bridgePort);
            cmd.add("--artifact-dir=" + artifactDir.getAbsolutePath());
            cmd.add("--native-lib-dir=" + nativeDir.getAbsolutePath());
            cmd.add("--tunnel-mode=" + mode);
            cmd.add("--permission=" + TunnelEnvHelper.getPermission(appCtx));

            ProcessBuilder pb = new ProcessBuilder(cmd);
            pb.directory(artifactDir);
            pb.redirectErrorStream(true);
            Map<String, String> env = pb.environment();
            env.put("HOME", artifactDir.getAbsolutePath());
            env.put("GOGC", "20");
            env.put("GOMEMLIMIT", "4MiB");
            env.put("LOCALMCP_NATIVE_LIB_DIR", nativeDir.getAbsolutePath());
            env.put("LOCALMCP_BRIDGE_TOKEN", bridgeToken);
            env.put("LOCALMCP_SECRET_KEY", nodeSecret);
            String dnsCsv = TunnelEnvHelper.collectDnsServersCsv(appCtx);
            if (!dnsCsv.isEmpty()) {
                env.put("LOCALMCP_DNS_SERVERS", dnsCsv);
            }

            Process proc = pb.start();
            nodeProcess = proc;
            running.set(true);
            lastError = "";

            BridgeState st = BridgeState.get();
            st.serviceRunning = true;
            st.deviceId = deviceId;
            st.tunnelMode = mode;

            Thread reader = new Thread(() -> readEvents(proc), "lmcp-mobile-node-events");
            reader.setDaemon(true);
            reader.start();
            return true;
        } catch (Exception e) {
            lastError = String.valueOf(e.getMessage());
            stop(appCtx, false);
            return false;
        }
    }

    synchronized void stop(Context ctx, boolean clearEnabledFlag) {
        if (clearEnabledFlag && ctx != null) {
            TunnelEnvHelper.setNodeEnabled(ctx.getApplicationContext(), false);
        }
        running.set(false);
        activePort = 0;
        Process p = nodeProcess;
        nodeProcess = null;
        if (p != null) {
            try {
                p.destroy();
            } catch (Exception ignored) {
            }
        }
        PhoneLocalRpcServer b = rpcServer;
        rpcServer = null;
        if (b != null) {
            b.stop();
        }
        BridgeState st = BridgeState.get();
        st.funnelReady = false;
        st.tsOnline = false;
        st.mcpUrl = "";
        st.tunnelMode = "none";
    }

    private void readEvents(Process proc) {
        try (BufferedReader br = new BufferedReader(new InputStreamReader(proc.getInputStream()))) {
            String line;
            while ((line = br.readLine()) != null) {
                String trimmed = line.trim();
                if (!trimmed.startsWith("{")) {
                    continue;
                }
                try {
                    JSONObject ev = new JSONObject(trimmed);
                    String type = ev.optString("event", "");
                    BridgeState st = BridgeState.get();
                    switch (type) {
                        case "ready":
                            activePort = ev.optInt("port", DEFAULT_NODE_PORT);
                            st.serviceRunning = true;
                            break;
                        case "tunnel_auth_url":
                            st.authUrl = ev.optString("authUrl", "");
                            break;
                        case "tunnel_ready":
                            st.mcpUrl = ev.optString("url", "");
                            st.authUrl = "";
                            st.funnelReady = !st.mcpUrl.isEmpty();
                            if ("tailscale_funnel".equals(ev.optString("mode", ""))) {
                                st.tsOnline = true;
                            }
                            break;
                        case "tunnel_stopped":
                            st.funnelReady = false;
                            st.tsOnline = false;
                            st.mcpUrl = "";
                            st.authUrl = "";
                            break;
                        case "tunnel_error":
                        case "error":
                            lastError = ev.optString("message", "");
                            break;
                        default:
                            break;
                    }
                } catch (Exception ignored) {
                }
            }
        } catch (Exception ignored) {
        } finally {
            if (nodeProcess == proc) {
                running.set(false);
                activePort = 0;
            }
        }
    }

    JSONObject getStatusJson(Context ctx) {
        BridgeState st = BridgeState.get();
        JSONObject out = new JSONObject();
        try {
            out.put("running", running.get());
            out.put("enabled", TunnelEnvHelper.isNodeEnabled(ctx));
            out.put("deviceId", TunnelEnvHelper.getOrCreateDeviceId(ctx));
            out.put("port", activePort);
            out.put("tunnelMode", running.get() ? st.tunnelMode : TunnelEnvHelper.getTunnelMode(ctx));
            out.put("permission", TunnelEnvHelper.getPermission(ctx));
            out.put("mcpUrl", st.mcpUrl);
            out.put("authUrl", st.authUrl);
            out.put("funnelReady", st.funnelReady);
            out.put("tsOnline", st.tsOnline);
            out.put("accessibility", PhoneAccessibilityService.instance != null);
            out.put("batteryIgnored", isBatteryOptimizationIgnored(ctx));
            out.put("notificationsEnabled", isNotificationListenerEnabled(ctx));
            out.put("shizukuInstalled", isPackageInstalled(ctx, "moe.shizuku.privileged.api"));
            out.put("paused", st.paused);
            out.put("lastError", lastError);
        } catch (Exception ignored) {
        }
        return out;
    }

    private static boolean isBatteryOptimizationIgnored(Context ctx) {
        try {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) {
                return true;
            }
            PowerManager pm = (PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
            return pm != null && pm.isIgnoringBatteryOptimizations(ctx.getPackageName());
        } catch (Exception ignored) {
            return false;
        }
    }

    private static boolean isNotificationListenerEnabled(Context ctx) {
        try {
            String flat = Settings.Secure.getString(ctx.getContentResolver(), "enabled_notification_listeners");
            return flat != null && flat.contains(ctx.getPackageName());
        } catch (Exception ignored) {
            return false;
        }
    }

    private static boolean isPackageInstalled(Context ctx, String pkg) {
        try {
            ctx.getPackageManager().getPackageInfo(pkg, 0);
            return true;
        } catch (PackageManager.NameNotFoundException ignored) {
            return false;
        } catch (Exception ignored) {
            return false;
        }
    }
}
