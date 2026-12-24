package net.localmcp.mobile.phone;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.ConnectivityManager;
import android.net.LinkAddress;
import android.net.LinkProperties;
import android.net.Network;
import android.net.RouteInfo;
import android.os.Build;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InterfaceAddress;
import java.net.NetworkInterface;
import java.security.SecureRandom;
import java.util.Collections;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONObject;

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
    private static final String KEY_CF_HOSTNAME = "node_cf_hostname";
    private static final String KEY_CF_TOKEN = "node_cf_token";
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

    static String collectDefaultRouteInterface(Context ctx) {
        try {
            ConnectivityManager cm = (ConnectivityManager) ctx.getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm != null) {
                Network active = cm.getActiveNetwork();
                if (active != null) {
                    LinkProperties lp = cm.getLinkProperties(active);
                    if (lp != null && lp.getInterfaceName() != null) {
                        return lp.getInterfaceName().trim();
                    }
                }
            }
        } catch (Exception ignored) {
        }
        return "";
    }

    static String collectDefaultGateway(Context ctx) {
        try {
            ConnectivityManager cm = (ConnectivityManager) ctx.getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm != null) {
                Network active = cm.getActiveNetwork();
                if (active != null) {
                    LinkProperties lp = cm.getLinkProperties(active);
                    if (lp != null) {
                        for (RouteInfo route : lp.getRoutes()) {
                            if (route != null && route.isDefaultRoute() && route.hasGateway()) {
                                InetAddress gw = route.getGateway();
                                if (gw instanceof Inet4Address && gw.getHostAddress() != null) {
                                    return gw.getHostAddress().trim();
                                }
                            }
                        }
                    }
                }
            }
        } catch (Exception ignored) {
        }
        return "";
    }

    static String collectAndroidInterfacesJson(Context ctx) {
        JSONArray arr = new JSONArray();
        try {
            List<NetworkInterface> ifaces = Collections.list(NetworkInterface.getNetworkInterfaces());
            for (NetworkInterface nif : ifaces) {
                if (nif == null || nif.getName() == null || nif.getName().trim().isEmpty()) {
                    continue;
                }
                JSONArray addrs = new JSONArray();
                for (InterfaceAddress ia : nif.getInterfaceAddresses()) {
                    if (ia == null || ia.getAddress() == null) {
                        continue;
                    }
                    String host = ia.getAddress().getHostAddress();
                    if (host == null || host.isEmpty()) {
                        continue;
                    }
                    int zoneIdx = host.indexOf('%');
                    if (zoneIdx >= 0) {
                        host = host.substring(0, zoneIdx);
                    }
                    int prefixLen = ia.getNetworkPrefixLength();
                    addrs.put(prefixLen > 0 ? host + "/" + prefixLen : host);
                }
                JSONObject obj = new JSONObject();
                obj.put("name", nif.getName().trim());
                obj.put("index", nif.getIndex());
                obj.put("mtu", nif.getMTU());
                obj.put("up", nif.isUp());
                obj.put("loopback", nif.isLoopback());
                obj.put("broadcast", nif.supportsMulticast());
                obj.put("multicast", nif.supportsMulticast());
                obj.put("pointToPoint", nif.isPointToPoint());
                obj.put("addrs", addrs);
                arr.put(obj);
            }
        } catch (Exception ignored) {
        }
        if (arr.length() == 0) {
            try {
                ConnectivityManager cm = (ConnectivityManager) ctx.getSystemService(Context.CONNECTIVITY_SERVICE);
                if (cm != null) {
                    Network active = cm.getActiveNetwork();
                    if (active != null) {
                        LinkProperties lp = cm.getLinkProperties(active);
                        if (lp != null && lp.getInterfaceName() != null && !lp.getInterfaceName().trim().isEmpty()) {
                            JSONArray addrs = new JSONArray();
                            for (LinkAddress la : lp.getLinkAddresses()) {
                                if (la != null && la.getAddress() != null && la.getAddress().getHostAddress() != null) {
                                    String host = la.getAddress().getHostAddress();
                                    int zoneIdx = host.indexOf('%');
                                    if (zoneIdx >= 0) {
                                        host = host.substring(0, zoneIdx);
                                    }
                                    addrs.put(host + "/" + la.getPrefixLength());
                                }
                            }
                            JSONObject obj = new JSONObject();
                            obj.put("name", lp.getInterfaceName().trim());
                            obj.put("index", 2);
                            obj.put("mtu", Build.VERSION.SDK_INT >= Build.VERSION_CODES.R ? lp.getMtu() : 1500);
                            obj.put("up", true);
                            obj.put("loopback", false);
                            obj.put("broadcast", true);
                            obj.put("multicast", true);
                            obj.put("pointToPoint", false);
                            obj.put("addrs", addrs);
                            arr.put(obj);
                        }
                    }
                }
            } catch (Exception ignored) {
            }
        }
        return arr.length() > 0 ? arr.toString() : "";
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

    static String sanitizeCfHostname(String raw) {
        if (raw == null) {
            return "";
        }
        String clean = raw.trim().toLowerCase();
        if (clean.startsWith("https://")) {
            clean = clean.substring(8);
        } else if (clean.startsWith("http://")) {
            clean = clean.substring(7);
        }
        int slashIdx = clean.indexOf('/');
        if (slashIdx >= 0) {
            clean = clean.substring(0, slashIdx);
        }
        int qIdx = clean.indexOf('?');
        if (qIdx >= 0) {
            clean = clean.substring(0, qIdx);
        }
        int hIdx = clean.indexOf('#');
        if (hIdx >= 0) {
            clean = clean.substring(0, hIdx);
        }
        int colonIdx = clean.indexOf(':');
        if (colonIdx >= 0) {
            clean = clean.substring(0, colonIdx);
        }
        while (clean.startsWith(".")) clean = clean.substring(1);
        while (clean.endsWith(".")) clean = clean.substring(0, clean.length() - 1);
        if (clean.isEmpty() || clean.length() > 253 || clean.contains("..") || !clean.matches("^[a-z0-9.-]+$")) {
            return "";
        }
        return clean;
    }

    static String getCfHostname(Context ctx) {
        if (ctx == null) return "";
        String raw = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY_CF_HOSTNAME, "");
        return sanitizeCfHostname(raw);
    }

    static void setCfHostname(Context ctx, String hostname) {
        if (ctx == null) return;
        String clean = sanitizeCfHostname(hostname);
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .edit()
            .putString(KEY_CF_HOSTNAME, clean)
            .apply();
    }

    static String getCfToken(Context ctx) {
        if (ctx == null) return "";
        String raw = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY_CF_TOKEN, "");
        return raw == null ? "" : raw.trim();
    }

    static void setCfToken(Context ctx, String token) {
        if (ctx == null) return;
        String clean = token == null ? "" : token.trim();
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .edit()
            .putString(KEY_CF_TOKEN, clean)
            .apply();
    }

    static boolean hasCfToken(Context ctx) {
        return !getCfToken(ctx).isEmpty();
    }

    static boolean hasCfCert(Context ctx) {
        if (ctx == null) return false;
        java.io.File cert = new java.io.File(new java.io.File(ctx.getApplicationContext().getFilesDir(), "mobile-node"), ".cloudflared/cert.pem");
        return cert.isFile() && cert.length() > 0;
    }

    static boolean isCfAuthorized(Context ctx) {
        return hasCfCert(ctx) || hasCfToken(ctx);
    }

    static void clearCfAuth(Context ctx) {
        if (ctx == null) return;
        Context appCtx = ctx.getApplicationContext();
        appCtx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .edit()
            .remove(KEY_CF_TOKEN)
            .remove(KEY_CF_HOSTNAME)
            .apply();
        java.io.File artifactDir = new java.io.File(appCtx.getFilesDir(), "mobile-node");
        java.io.File cfg = new java.io.File(artifactDir, "cf-auth-config.yml");
        if (cfg.exists()) cfg.delete();
        java.io.File cache = new java.io.File(artifactDir, "cf-auth-tunnel.json");
        if (cache.exists()) cache.delete();
        java.io.File cfDir = new java.io.File(artifactDir, ".cloudflared");
        if (cfDir.isDirectory()) {
            java.io.File[] files = cfDir.listFiles();
            if (files != null) {
                for (java.io.File f : files) {
                    if (f != null && f.isFile()) {
                        String name = f.getName().toLowerCase();
                        if ("cert.pem".equals(name) || name.endsWith(".json")) {
                            f.delete();
                        }
                    }
                }
            }
        }
    }
}
