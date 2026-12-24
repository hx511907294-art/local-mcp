package net.localmcp.mobile.phone;

import android.content.Context;
import android.os.SystemClock;
import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.EOFException;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import org.json.JSONObject;

/**
 * Loopback-only HTTP RPC bridge exposing DroidPod's RpcDispatcher to the Go mobile-node sidecar.
 * Always binds 127.0.0.1 ephemeral port and authenticates every call with X-Bridge-Token.
 */
final class PhoneLocalRpcServer {
    private static final int MAX_HEADER_BYTES = 32 * 1024;
    private static final int MAX_BODY_BYTES = 8 * 1024 * 1024;
    static final long DEFAULT_RPC_TTL_MS = 30_000L;
    static final long MAX_RPC_TTL_MS = 125_000L;

    private final Context ctx;
    private final String bridgeToken;
    private final RpcDispatcher dispatcher;
    private final AtomicBoolean running = new AtomicBoolean(false);
    private final ExecutorService pool = Executors.newCachedThreadPool();
    private ServerSocket serverSocket;

    PhoneLocalRpcServer(Context ctx, String bridgeToken) {
        this.ctx = ctx.getApplicationContext();
        this.bridgeToken = bridgeToken == null ? "" : bridgeToken;
        this.dispatcher = new RpcDispatcher(this.ctx);
    }

    int start() throws IOException {
        if (!running.compareAndSet(false, true)) {
            return serverSocket != null ? serverSocket.getLocalPort() : 0;
        }
        ServerSocket sock = new ServerSocket(0, 16, InetAddress.getByName("127.0.0.1"));
        serverSocket = sock;
        pool.execute(() -> {
            while (running.get() && !sock.isClosed()) {
                try {
                    Socket client = sock.accept();
                    pool.execute(() -> handleClient(client));
                } catch (IOException ignored) {
                    break;
                }
            }
        });
        return sock.getLocalPort();
    }

    void stop() {
        if (!running.compareAndSet(true, false)) {
            return;
        }
        try {
            if (serverSocket != null) {
                serverSocket.close();
            }
        } catch (IOException ignored) {
        }
        serverSocket = null;
        pool.shutdownNow();
    }

    private boolean isAuthorized(String token) {
        if (bridgeToken.isEmpty() || token == null) {
            return false;
        }
        return MessageDigest.isEqual(
            bridgeToken.getBytes(StandardCharsets.UTF_8),
            token.getBytes(StandardCharsets.UTF_8)
        );
    }

    private void handleClient(Socket sock) {
        try (Socket s = sock) {
            s.setSoTimeout(125_000);
            BufferedInputStream in = new BufferedInputStream(s.getInputStream());
            OutputStream out = s.getOutputStream();

            byte[] headerBytes = readHeaders(in);
            if (headerBytes == null) {
                return;
            }
            String headerText = new String(headerBytes, StandardCharsets.ISO_8859_1);
            String[] lines = headerText.split("\r\n");
            if (lines.length == 0) {
                return;
            }
            String[] reqLine = lines[0].split(" ");
            if (reqLine.length < 2) {
                writeJson(out, 400, "Bad Request", "{\"ok\":false,\"error\":\"malformed request\"}");
                return;
            }
            String method = reqLine[0].trim().toUpperCase();
            String path = reqLine[1].trim();
            int qIdx = path.indexOf('?');
            if (qIdx >= 0) {
                path = path.substring(0, qIdx);
            }

            Map<String, String> headers = new HashMap<>();
            for (int i = 1; i < lines.length; i++) {
                int colon = lines[i].indexOf(':');
                if (colon > 0) {
                    headers.put(
                        lines[i].substring(0, colon).trim().toLowerCase(),
                        lines[i].substring(colon + 1).trim()
                    );
                }
            }

            if (!isAuthorized(headers.get("x-bridge-token"))) {
                writeJson(out, 401, "Unauthorized", "{\"ok\":false,\"error\":\"unauthorized\"}");
                return;
            }

            if ("GET".equals(method) && "/health".equals(path)) {
                BridgeState st = BridgeState.get();
                JSONObject res = new JSONObject();
                res.put("ok", true);
                res.put("serviceRunning", st.serviceRunning);
                res.put("accessibility", PhoneAccessibilityService.instance != null);
                res.put("paused", st.paused || InputPauseGuard.blocked(ctx));
                res.put("powerSaveMode", st.powerSaveMode);
                res.put("backgroundDataRestricted", st.backgroundDataRestricted);
                writeJson(out, 200, "OK", res.toString());
                return;
            }

            if ("POST".equals(method) && "/rpc".equals(path)) {
                int contentLength = 0;
                try {
                    contentLength = Integer.parseInt(headers.getOrDefault("content-length", "0"));
                } catch (NumberFormatException ignored) {
                }
                if (contentLength < 0 || contentLength > MAX_BODY_BYTES) {
                    writeJson(out, 413, "Payload Too Large", "{\"ok\":false,\"error\":\"body too large\"}");
                    return;
                }
                byte[] bodyBytes = readExact(in, contentLength);
                JSONObject req = new JSONObject(new String(bodyBytes, StandardCharsets.UTF_8));
                String action = req.optString("action", "").trim();
                JSONObject params = req.optJSONObject("params");
                if (params == null) {
                    params = new JSONObject();
                }
                String caller = req.optString("caller", "mobile-node");
                long deadlineEpochMs = req.has("deadlineMs") ? req.optLong("deadlineMs", 0L) : 0L;
                long timeoutMs = req.has("timeoutMs") ? req.optLong("timeoutMs", 0L) : 0L;
                long deadlineMs = toUptimeDeadlineMs(
                    deadlineEpochMs,
                    timeoutMs,
                    System.currentTimeMillis(),
                    SystemClock.uptimeMillis(),
                    DEFAULT_RPC_TTL_MS,
                    MAX_RPC_TTL_MS
                );
                long leaseTtlMs = req.optLong("leaseTtlMs", 10_000L);
                JSONObject result = dispatcher.dispatch(action, params, deadlineMs, caller, leaseTtlMs);
                writeJson(out, 200, "OK", result != null ? result.toString() : "{\"ok\":false}");
                return;
            }

            writeJson(out, 404, "Not Found", "{\"ok\":false,\"error\":\"not found\"}");
        } catch (Exception e) {
            try {
                writeJson(
                    sock.getOutputStream(),
                    500,
                    "Internal Server Error",
                    new JSONObject().put("ok", false).put("error", String.valueOf(e.getMessage())).toString()
                );
            } catch (Exception ignored) {
            }
        }
    }

    private static byte[] readHeaders(BufferedInputStream in) throws IOException {
        ByteArrayOutputStream buf = new ByteArrayOutputStream(512);
        int matched = 0;
        byte[] sep = new byte[]{'\r', '\n', '\r', '\n'};
        while (buf.size() < MAX_HEADER_BYTES) {
            int b = in.read();
            if (b == -1) {
                return null;
            }
            buf.write(b);
            if (b == sep[matched]) {
                matched++;
                if (matched == sep.length) {
                    return buf.toByteArray();
                }
            } else {
                matched = (b == sep[0]) ? 1 : 0;
            }
        }
        return null;
    }

    static long toUptimeDeadlineMs(
            long reqDeadlineEpochMs,
            long reqTimeoutMs,
            long nowEpochMs,
            long nowUptimeMs,
            long defaultTtlMs,
            long maxTtlMs) {
        long ttlMs;
        if (reqTimeoutMs > 0L) {
            ttlMs = reqTimeoutMs;
        } else if (reqDeadlineEpochMs > 0L) {
            // Legacy callers send Unix epoch ms; compute relative TTL before anchoring to uptimeMillis.
            ttlMs = reqDeadlineEpochMs - nowEpochMs;
        } else {
            ttlMs = defaultTtlMs;
        }
        if (ttlMs <= 0L) {
            ttlMs = 0L;
        } else if (ttlMs > maxTtlMs) {
            ttlMs = maxTtlMs;
        }
        return nowUptimeMs + ttlMs;
    }

    private static byte[] readExact(BufferedInputStream in, int length) throws IOException {
        byte[] out = new byte[length];
        int offset = 0;
        while (offset < length) {
            int n = in.read(out, offset, length - offset);
            if (n < 0) {
                throw new EOFException("Unexpected EOF after " + offset + " of " + length + " bytes.");
            }
            offset += n;
        }
        return out;
    }

    private static void writeJson(OutputStream out, int code, String reason, String body) throws IOException {
        byte[] payload = body.getBytes(StandardCharsets.UTF_8);
        String header = "HTTP/1.1 " + code + " " + reason + "\r\n"
            + "Content-Type: application/json; charset=utf-8\r\n"
            + "Content-Length: " + payload.length + "\r\n"
            + "Connection: close\r\n\r\n";
        out.write(header.getBytes(StandardCharsets.ISO_8859_1));
        out.write(payload);
        out.flush();
    }
}
