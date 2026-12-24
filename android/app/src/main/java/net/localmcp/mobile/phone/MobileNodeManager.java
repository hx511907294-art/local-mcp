package net.localmcp.mobile.phone;

import android.Manifest;
import android.content.Context;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Environment;
import android.os.PowerManager;
import android.provider.Settings;
import androidx.core.content.ContextCompat;
import java.io.BufferedReader;
import java.io.File;
import java.io.InputStreamReader;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.List;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.regex.Pattern;
import org.json.JSONObject;

/**
 * Supervises the optional Go mobile-node sidecar (liblocalmcp-node.so) and its
 * loopback PhoneLocalRpcServer. Consumes zero RAM and spawns zero processes when stopped.
 */
final class MobileNodeManager {
    private static final int DEFAULT_NODE_PORT = 8790;
    private static final int MAX_CRASH_TAIL_LINES = 6;
    private static final int MAX_CRASH_TAIL_CHARS = 360;
    private static final Pattern BEARER_REDACT_RE = Pattern.compile("(?i)(bearer\\s+|secret[_-]?key[\"']?\\s*[:=]\\s*[\"']?|token[\"']?\\s*[:=]\\s*[\"']?)[A-Za-z0-9._~+/=-]{8,}");
    private static final MobileNodeManager INSTANCE = new MobileNodeManager();

    private final AtomicBoolean running = new AtomicBoolean(false);
    private volatile Process nodeProcess;
    private volatile PhoneLocalRpcServer rpcServer;
    private volatile String lastError = "";
    private volatile int activePort = 0;
    private volatile String activeHost = "127.0.0.1";
    private volatile String activeBridgeToken = "";
    private volatile String activeNodeSecret = "";
    private volatile String activeCfToken = "";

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
            String cfToken = TunnelEnvHelper.getCfToken(appCtx);
            String cfHostname = TunnelEnvHelper.getCfHostname(appCtx);
            boolean lanMode = isLanOnlyMode(mode);
            if (lanMode && (nodeSecret == null || nodeSecret.trim().isEmpty())) {
                lastError = "Cannot expose LAN node without a secret key";
                stop(appCtx, false);
                return false;
            }
            String bindHost = lanMode ? "0.0.0.0" : "127.0.0.1";
            activeHost = bindHost;
            activeBridgeToken = bridgeToken;
            activeNodeSecret = nodeSecret;
            activeCfToken = cfToken;

            List<String> cmd = new ArrayList<>();
            cmd.add(nodeBin.getAbsolutePath());
            cmd.add("--port=" + DEFAULT_NODE_PORT);
            cmd.add("--host=" + bindHost);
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
            if (!cfToken.isEmpty()) {
                env.put("LOCALMCP_CF_TOKEN", cfToken);
                env.put("LOCALMCP_CF_TUNNEL_TOKEN", cfToken);
            }
            if (!cfHostname.isEmpty()) {
                env.put("LOCALMCP_CF_HOSTNAME", cfHostname);
            }
            String dnsCsv = TunnelEnvHelper.collectDnsServersCsv(appCtx);
            if (!dnsCsv.isEmpty()) {
                env.put("LOCALMCP_DNS_SERVERS", dnsCsv);
            }
            String ifacesJson = TunnelEnvHelper.collectAndroidInterfacesJson(appCtx);
            if (!ifacesJson.isEmpty()) {
                env.put("LOCALMCP_ANDROID_INTERFACES_JSON", ifacesJson);
            }
            String defaultIf = TunnelEnvHelper.collectDefaultRouteInterface(appCtx);
            if (!defaultIf.isEmpty()) {
                env.put("LOCALMCP_ANDROID_DEFAULT_ROUTE_IF", defaultIf);
            }
            String defaultGw = TunnelEnvHelper.collectDefaultGateway(appCtx);
            if (!defaultGw.isEmpty()) {
                env.put("LOCALMCP_ANDROID_DEFAULT_GATEWAY", defaultGw);
            }

            Process proc = pb.start();
            nodeProcess = proc;
            running.set(true);
            lastError = "";

            BridgeState st = BridgeState.get();
            st.serviceRunning = true;
            st.deviceId = deviceId;
            st.tunnelMode = mode;
            st.authUrl = "";
            if (lanMode) {
                st.mcpUrl = "";
                st.funnelReady = false;
                st.tsOnline = false;
            }

            Thread reader = new Thread(() -> readEvents(appCtx, proc, bridgeToken, nodeSecret, cfToken), "lmcp-mobile-node-events");
            reader.setDaemon(true);
            reader.start();
            return true;
        } catch (Exception e) {
            lastError = redactTail(String.valueOf(e.getMessage()), activeBridgeToken, activeNodeSecret, activeCfToken);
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
                if (!p.waitFor(1500, TimeUnit.MILLISECONDS)) {
                    p.destroyForcibly();
                    p.waitFor(500, TimeUnit.MILLISECONDS);
                }
            } catch (InterruptedException ie) {
                Thread.currentThread().interrupt();
                try {
                    p.destroyForcibly();
                } catch (Exception ignored) {
                }
            } catch (Exception ignored) {
            }
        }
        PhoneLocalRpcServer b = rpcServer;
        rpcServer = null;
        if (b != null) {
            b.stop();
        }
        activeBridgeToken = "";
        activeNodeSecret = "";
        activeCfToken = "";
        activeHost = "127.0.0.1";
        BridgeState st = BridgeState.get();
        st.funnelReady = false;
        st.tsOnline = false;
        st.mcpUrl = "";
        st.authUrl = "";
        st.tunnelMode = "none";
    }

    private void readEvents(Context appCtx, Process proc, String bridgeToken, String nodeSecret, String cfToken) {
        Deque<String> crashTail = new ArrayDeque<>();
        boolean sawStructuredError = false;
        try (BufferedReader br = new BufferedReader(new InputStreamReader(proc.getInputStream()))) {
            String line;
            while ((line = br.readLine()) != null) {
                String trimmed = line.trim();
                if (trimmed.isEmpty()) {
                    continue;
                }
                if (!trimmed.startsWith("{")) {
                    String safeLine = redactTail(trimmed, bridgeToken, nodeSecret, cfToken);
                    if (crashTail.size() >= MAX_CRASH_TAIL_LINES) {
                        crashTail.removeFirst();
                    }
                    crashTail.addLast(safeLine);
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
                            lastError = "";
                            break;
                        case "cf_authorized":
                            st.authUrl = "";
                            lastError = "";
                            break;
                        case "cf_hostname":
                            String fqdn = ev.optString("fqdn", "");
                            if (!fqdn.isEmpty() && TunnelEnvHelper.getCfHostname(appCtx).isEmpty()) {
                                TunnelEnvHelper.setCfHostname(appCtx, fqdn);
                            }
                            break;
                        case "tunnel_ready":
                            String readyUrl = ev.optString("url", "");
                            if (!readyUrl.isEmpty()) {
                                st.mcpUrl = readyUrl;
                                st.authUrl = "";
                                lastError = "";
                            }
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
                            sawStructuredError = true;
                            lastError = formatFriendlyError(
                                redactTail(ev.optString("message", ""), bridgeToken, nodeSecret, cfToken),
                                ev.optString("code", "")
                            );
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
                if (!sawStructuredError) {
                    int exitCode = -1;
                    try {
                        exitCode = proc.waitFor();
                    } catch (InterruptedException ie) {
                        Thread.currentThread().interrupt();
                    } catch (Exception ignored) {
                    }
                    if (exitCode != 0 && lastError.isEmpty()) {
                        String tail = joinTail(crashTail);
                        lastError = tail.isEmpty()
                            ? "node exited (" + exitCode + ")"
                            : "node exited (" + exitCode + "): " + tail;
                    }
                }
            }
        }
    }

    String getNodeSecret(Context ctx) {
        return TunnelEnvHelper.getOrCreateNodeSecret(ctx.getApplicationContext());
    }

    synchronized boolean rotateNodeSecret(Context ctx) {
        Context appCtx = ctx.getApplicationContext();
        TunnelEnvHelper.rotateNodeSecret(appCtx);
        if (running.get() || TunnelEnvHelper.isNodeEnabled(appCtx)) {
            String mode = TunnelEnvHelper.getTunnelMode(appCtx);
            stop(appCtx, false);
            return start(appCtx, mode);
        }
        return true;
    }

    synchronized boolean setCfConfig(Context ctx, String hostname, String token) {
        if (ctx == null) {
            return false;
        }
        Context appCtx = ctx.getApplicationContext();
        TunnelEnvHelper.setCfHostname(appCtx, hostname);
        if (token != null && !token.trim().isEmpty()) {
            TunnelEnvHelper.setCfToken(appCtx, token);
        }
        String mode = TunnelEnvHelper.getTunnelMode(appCtx);
        if (running.get() && ("cloudflare_auth".equalsIgnoreCase(mode) || "cloudflare_token".equalsIgnoreCase(mode))) {
            stop(appCtx, false);
            return start(appCtx, mode);
        }
        return true;
    }

    synchronized boolean resetCfAuth(Context ctx) {
        if (ctx == null) {
            return false;
        }
        Context appCtx = ctx.getApplicationContext();
        TunnelEnvHelper.clearCfAuth(appCtx);
        String mode = TunnelEnvHelper.getTunnelMode(appCtx);
        if (running.get() && ("cloudflare_auth".equalsIgnoreCase(mode) || "cloudflare_token".equalsIgnoreCase(mode))) {
            stop(appCtx, false);
            return start(appCtx, mode);
        }
        return true;
    }

    static boolean isStoragePermissionGranted(Context ctx) {
        if (ctx == null) {
            return false;
        }
        try {
            return Build.VERSION.SDK_INT >= 30
                ? Environment.isExternalStorageManager()
                : ContextCompat.checkSelfPermission(ctx, Manifest.permission.READ_EXTERNAL_STORAGE)
                    == PackageManager.PERMISSION_GRANTED;
        } catch (Exception ignored) {
            return false;
        }
    }

    String getAccessibilityStatus(Context ctx) {
        String state;
        if (PhoneAccessibilityService.instance != null) {
            state = "ready";
        } else if (AccessibilityMonitor.configured(ctx)) {
            state = "unbound";
        } else {
            state = "disabled";
        }
        try {
            JSONObject out = new JSONObject();
            out.put("status", state);
            out.put("accessibility", state);
            out.put("storageGranted", isStoragePermissionGranted(ctx));
            return out.toString();
        } catch (Exception ignored) {
            return state;
        }
    }

    JSONObject getStatusJson(Context ctx) {
        BridgeState st = BridgeState.get();
        JSONObject out = new JSONObject();
        try {
            boolean isRunning = running.get();
            String mode = isRunning ? st.tunnelMode : TunnelEnvHelper.getTunnelMode(ctx);
            int port = activePort;
            String lanIp = TunnelEnvHelper.getLanIpv4();
            String lanUrl = (isRunning && isLanOnlyMode(mode) && port > 0 && !lanIp.isEmpty())
                ? "http://" + lanIp + ":" + port
                : "";
            String secret = TunnelEnvHelper.getOrCreateNodeSecret(ctx);
            out.put("running", isRunning);
            out.put("enabled", TunnelEnvHelper.isNodeEnabled(ctx));
            out.put("deviceId", TunnelEnvHelper.getOrCreateDeviceId(ctx));
            out.put("deviceName", TunnelEnvHelper.defaultDeviceName());
            out.put("port", port);
            out.put("bindHost", activeHost);
            out.put("lanIp", lanIp);
            out.put("lanUrl", lanUrl);
            out.put("tunnelMode", mode);
            out.put("permission", TunnelEnvHelper.getPermission(ctx));
            out.put("mcpUrl", st.mcpUrl);
            out.put("authUrl", st.authUrl);
            out.put("funnelReady", st.funnelReady);
            out.put("tsOnline", st.tsOnline);
            out.put("cfAuthorized", TunnelEnvHelper.isCfAuthorized(ctx));
            out.put("cfHostname", TunnelEnvHelper.getCfHostname(ctx));
            out.put("cfTokenSet", TunnelEnvHelper.hasCfToken(ctx));
            out.put("secretSet", secret != null && secret.length() >= 32);
            out.put("accessibility", PhoneAccessibilityService.instance != null);
            out.put("accessibilityConfigured", AccessibilityMonitor.configured(ctx));
            out.put("batteryIgnored", isBatteryOptimizationIgnored(ctx));
            out.put("notificationsEnabled", isNotificationListenerEnabled(ctx));
            out.put("storageGranted", isStoragePermissionGranted(ctx));
            out.put("shizukuInstalled", isPackageInstalled(ctx, "moe.shizuku.privileged.api"));
            boolean paused = ctx != null ? Prefs.isPaused(ctx) : st.paused;
            st.paused = paused;
            out.put("paused", paused);
            out.put("sensitiveGuardEnabled", ctx == null || Prefs.sensitiveGuardEnabled(ctx));
            out.put("showOverlayEnabled", ctx == null || Prefs.showOverlayEnabled(ctx));
            out.put("passwordGuardEnabled", ctx == null || Prefs.passwordGuardEnabled(ctx));
            out.put("lastError", lastError);
        } catch (Exception ignored) {
        }
        return out;
    }

    private static boolean isLanOnlyMode(String mode) {
        if (mode == null) return true;
        String clean = mode.trim().toLowerCase();
        return clean.isEmpty() || "none".equals(clean) || "local".equals(clean) || "off".equals(clean);
    }

    private static String redactTail(String raw, String bridgeToken, String nodeSecret, String cfToken) {
        if (raw == null) return "";
        String clean = raw.replace('\r', ' ').replace('\n', ' ').trim();
        if (bridgeToken != null && !bridgeToken.isEmpty()) {
            clean = clean.replace(bridgeToken, "[REDACTED]");
        }
        if (nodeSecret != null && !nodeSecret.isEmpty()) {
            clean = clean.replace(nodeSecret, "[REDACTED]");
        }
        if (cfToken != null && !cfToken.isEmpty()) {
            clean = clean.replace(cfToken, "[REDACTED]");
        }
        clean = BEARER_REDACT_RE.matcher(clean).replaceAll("$1[REDACTED]");
        if (clean.length() > MAX_CRASH_TAIL_CHARS) {
            clean = clean.substring(clean.length() - MAX_CRASH_TAIL_CHARS);
        }
        return clean;
    }

    private static String formatFriendlyError(String redacted, String code) {
        String lower = redacted == null ? "" : redacted.toLowerCase();
        if (lower.contains("netlinkrib") || (lower.contains("route ip+net") && lower.contains("permission denied"))) {
            return "Android blocked network interface lookup (netlink). Update the app to the latest build or switch tunnel mode.";
        }
        if ("https_disabled".equals(code) || lower.contains("https must be enabled") || lower.contains("magicdns")) {
            return "Enable MagicDNS and HTTPS certificates in Tailscale admin DNS settings, then retry.";
        }
        if ("funnel_disabled".equals(code) || lower.contains("funnel") && lower.contains("not available")) {
            return "Enable Funnel in your Tailscale ACL node attributes, then retry.";
        }
        return redacted == null ? "" : redacted;
    }

    private static String joinTail(Deque<String> lines) {
        StringBuilder sb = new StringBuilder();
        for (String s : lines) {
            if (sb.length() > 0) sb.append(" | ");
            sb.append(s);
        }
        if (sb.length() > MAX_CRASH_TAIL_CHARS) {
            return sb.substring(sb.length() - MAX_CRASH_TAIL_CHARS);
        }
        return sb.toString();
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
