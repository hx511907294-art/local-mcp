package net.localmcp.mobile.phone;

/** LocalMCP bridge state shared between DroidPod phone core and mobile-node sidecar. */
final class BridgeState {
    private static final BridgeState INSTANCE = new BridgeState();

    volatile boolean serviceRunning = true;
    volatile boolean accessibilityConnected = false;
    volatile boolean paused = false;
    volatile boolean funnelReady = false;
    volatile boolean tsOnline = false;
    volatile boolean tsKeyExpired = false;
    volatile long tsKeyExpiryAt = 0L;
    volatile boolean tsKeyExpiringSoon = false;
    volatile String mcpUrl = "";
    volatile String authUrl = "";
    volatile String deviceId = "";
    volatile String tunnelMode = "none";
    volatile boolean powerSaveMode = false;
    volatile boolean backgroundDataRestricted = false;

    private BridgeState() {}

    static BridgeState get() {
        return INSTANCE;
    }
}
