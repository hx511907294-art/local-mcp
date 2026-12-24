package net.localmcp.mobile.phone;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.ConnectivityManager;
import android.net.LinkProperties;
import android.net.Network;
import android.os.Build;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.security.SecureRandom;
import java.util.Collections;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

/**
 * Helper collecting Android DNS servers for Go sidecars and persisting
 * independent node identity (and_<base32>) and ephemeral bridge tokens.
 */
final class TunnelEnvHelper {
    private static final String PREFS = "localmcp_mobile_node";
    private static final String KEY_DEVICE_ID = "node_device_id";
    private static final String KEY_NODE_SECRET = "node_secret_key";
    private static final String KEY_NODE_ENABLED = "node_enabled";
    private static final String KEY_TUNNEL_MODE = "node_tunnel_mode";
    private static final String KEY_PERMISSION = "node_permission";
    private static final String BASE32_ALPHABET = "23456789abcdefghijkmnpqrstuvwxyz";
    private static final SecureRandom RNG = new SecureRandom();

    private TunnelEnvHelper() {}

    static String collectDnsServersCsv(Context ctx) {
        Set<String> servers = new LinkedHashSet<>();
        try {
            ConnectivityManager cm = (ConnectivityManager) ctx.getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm != null) {
                Network active = cm.getActiveNetwork();
                if (active != null) {
                    LinkProperties lp = cm.getLinkProperties(active);
                    if (lp != null) {
                        List<InetAddress> dnsList = lp.getDnsServers();
                        for (InetAddress addr : dnsList) {
                            String host = addr.getHostAddress();
                            if (host != null && !host.isEmpty()) {
                                servers.add(host);
                            }
                        }
                    }
                }
            }
        } catch (Exception ignored) {
        }
        return String.join(",", servers);
    }

    static String getOrCreateDeviceId(Context ctx) {
        SharedPreferences sp = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        String existing = sp.getString(KEY_DEVICE_ID, "");
        if (existing != null && existing.matches("^and_[23456789abcdefghijkmnpqrstuvwxyz]{12}$")) {
            return existing;
        }
        StringBuilder sb = new StringBuilder("and_");
        for (int i = 0; i < 12; i++) {
            sb.append(BASE32_ALPHABET.charAt(RNG.nextInt(BASE32_ALPHABET.length())));
        }
        String id = sb.toString();
        sp.edit().putString(KEY_DEVICE_ID, id).apply();
        return id;
    }

    static String getOrCreateNodeSecret(Context ctx) {
        SharedPreferences sp = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        String existing = sp.getString(KEY_NODE_SECRET, "");
        if (existing != null && existing.length() >= 32) {
            return existing;
        }
        byte[] bytes = new byte[24];
        RNG.nextBytes(bytes);
        StringBuilder hex = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) {
            hex.append(String.format("%02x", b));
        }
        String secret = hex.toString();
        sp.edit().putString(KEY_NODE_SECRET, secret).commit();
        return secret;
    }

    static String rotateNodeSecret(Context ctx) {
        SharedPreferences sp = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        byte[] bytes = new byte[24];
        RNG.nextBytes(bytes);
        StringBuilder hex = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) {
            hex.append(String.format("%02x", b));
        }
        String secret = hex.toString();
        sp.edit().putString(KEY_NODE_SECRET, secret).commit();
        return secret;
    }

    static String getLanIpv4() {
        String fallback = "";
        try {
            List<NetworkInterface> ifaces = Collections.list(NetworkInterface.getNetworkInterfaces());
            for (NetworkInterface nif : ifaces) {
                if (nif == null || nif.isLoopback() || !nif.isUp()) {
                    continue;
                }
                String name = nif.getName() == null ? "" : nif.getName().toLowerCase();
                if (name.startsWith("tun") || name.startsWith("ppp") || name.startsWith("rmnet") || name.startsWith("ccmni") || name.startsWith("dummy")) {
                    continue;
                }
                for (InetAddress addr : Collections.list(nif.getInetAddresses())) {
                    if (!(addr instanceof Inet4Address) || addr.isLoopbackAddress() || addr.isLinkLocalAddress()) {
                        continue;
                    }
                    String ip = addr.getHostAddress();
                    if (ip == null || ip.isEmpty() || ip.startsWith("0.") || ip.startsWith("127.") || ip.startsWith("169.254.")) {
                        continue;
                    }
                    if (addr.isSiteLocalAddress() && (name.startsWith("wlan") || name.startsWith("eth") || name.startsWith("ap"))) {
                        return ip;
                    }
                    if (fallback.isEmpty() && addr.isSiteLocalAddress()) {
                        fallback = ip;
                    }
                }
            }
        } catch (Exception ignored) {
        }
        return fallback;
    }

    static String newEphemeralToken() {
        byte[] bytes = new byte[18];
        RNG.nextBytes(bytes);
        StringBuilder hex = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) {
            hex.append(String.format("%02x", b));
        }
        return hex.toString();
    }

    static String defaultDeviceName() {
        String model = Build.MODEL == null ? "Android" : Build.MODEL.trim();
        return model.isEmpty() ? "LocalMCP (Android)" : "LocalMCP (" + model + ")";
    }

    static boolean isNodeEnabled(Context ctx) {
        return ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean(KEY_NODE_ENABLED, false);
    }

    static void setNodeEnabled(Context ctx, boolean enabled) {
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean(KEY_NODE_ENABLED, enabled).apply();
    }

    static String getTunnelMode(Context ctx) {
        String raw = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY_TUNNEL_MODE, "none");
        return raw == null || raw.isEmpty() ? "none" : raw;
    }

    static void setTunnelMode(Context ctx, String mode) {
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .edit()
            .putString(KEY_TUNNEL_MODE, mode == null ? "none" : mode.trim())
            .apply();
    }

    static String getPermission(Context ctx) {
        String raw = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY_PERMISSION, "readonly");
        return "readwrite".equalsIgnoreCase(raw) ? "readwrite" : "readonly";
    }

    static void setPermission(Context ctx, String permission) {
        String normalized = "readwrite".equalsIgnoreCase(permission == null ? "" : permission.trim())
            ? "readwrite"
            : "readonly";
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .edit()
            .putString(KEY_PERMISSION, normalized)
            .apply();
    }
}
