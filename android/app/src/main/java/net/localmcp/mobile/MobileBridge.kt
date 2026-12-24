package net.localmcp.mobile

import android.webkit.JavascriptInterface
import org.json.JSONObject

class MobileBridge(
    private val deviceStore: SecureDeviceStore,
    private val lanDiscovery: LanDiscoveryManager,
    private val host: HostActions
) {
    interface HostActions {
        fun onSyncTheme(mode: String, isDark: Boolean, bgHex: String)
        fun onHapticTick()
        fun onOpenConnectScreen(reason: String)
        fun onStartQrScan()
        fun onNotify(title: String, body: String, sessionId: String, kind: String)
        fun consumePendingDeepLink(): String
        fun consumePendingRouteJson(): String
        fun peekPendingRouteJson(): String
        fun setPendingRouteJson(routeJson: String)
        fun onWriteClipboardText(text: String): Boolean
        fun onHasClipboardText(): Boolean
        fun onReadClipboardText(): String
        fun consumePendingNativeDropJson(): String
        fun consumePendingNativeShareJson(): String
        fun releaseNativeShareBatch(batchId: String)
        fun getSafeInsetsJson(): String
        fun onSaveBase64Download(base64Data: String, fileName: String, mimeType: String): Boolean
        fun onDownloadUrl(url: String, fileName: String, mimeType: String): Boolean
        fun getAppVersionName(): String
        fun getAppVersionCode(): Int
        fun getUpdateChannel(): String
        fun setUpdateChannel(channel: String): String
        fun getAppUpdateStateJson(): String
        fun checkForAppUpdate(manual: Boolean)
        fun startAppUpdate()
        fun dismissAppUpdate()
        fun onActiveDeviceChanged()
        fun getNetworkProfileJson(): String
        fun getStandaloneNodeStatusJson(): String
        fun getDiagnosticsJson(): String
        fun getAccessibilityStatus(): String
        fun getStandaloneNodeSecret(): String
        fun rotateStandaloneNodeSecret(): Boolean
        fun upsertLocalNodeDevice(recordJson: String): Boolean
        fun setStandaloneNodeEnabled(enabled: Boolean, tunnelMode: String): Boolean
        fun setStandaloneNodePaused(paused: Boolean): Boolean
        fun setStandaloneNodeSensitiveGuard(enabled: Boolean): Boolean
        fun setStandaloneNodeShowOverlay(enabled: Boolean): Boolean
        fun setStandaloneNodePasswordGuard(enabled: Boolean): Boolean
        fun setStandaloneNodeTunnelMode(tunnelMode: String): Boolean
        fun setStandaloneNodePermission(permission: String): Boolean
        fun setStandaloneNodeCfConfig(hostname: String, token: String): Boolean
        fun resetStandaloneNodeCfAuth(): Boolean
        fun openSystemSetting(target: String): Boolean
    }

    @JavascriptInterface
    fun getPlatform(): String = "android"

    @JavascriptInterface
    fun getAppVersion(): String = host.getAppVersionName()

    @JavascriptInterface
    fun getAppVersionCode(): Int = host.getAppVersionCode()

    @JavascriptInterface
    fun getUpdateChannel(): String = host.getUpdateChannel()

    @JavascriptInterface
    fun setUpdateChannel(channel: String): String = host.setUpdateChannel(channel)

    @JavascriptInterface
    fun getAppUpdateStateJson(): String = host.getAppUpdateStateJson()

    @JavascriptInterface
    fun checkForAppUpdate(manual: Boolean) {
        host.checkForAppUpdate(manual)
    }

    @JavascriptInterface
    fun startAppUpdate() {
        host.startAppUpdate()
    }

    @JavascriptInterface
    fun dismissAppUpdate() {
        host.dismissAppUpdate()
    }

    @JavascriptInterface
    fun getApiBaseUrl(): String = deviceStore.getActiveDevice()?.origin ?: ""

    @JavascriptInterface
    fun getAuthToken(): String {
        val active = deviceStore.getActiveDevice() ?: return ""
        return active.token.ifBlank { active.peerToken }
    }

    @JavascriptInterface
    fun listDevicesJson(): String = deviceStore.listDevicesJson()

    @JavascriptInterface
    fun getActiveDeviceJson(): String = deviceStore.getActiveDeviceJson()

    @JavascriptInterface
    fun saveAndConnectDevice(recordJson: String): Boolean {
        return try {
            val obj = JSONObject(recordJson)
            val record = DeviceRecord.fromJson(obj) ?: return false
            deviceStore.upsertDevice(record, setActive = true)
            host.onActiveDeviceChanged()
            true
        } catch (_: Exception) {
            false
        }
    }

    @JavascriptInterface
    fun upsertStandbyDevice(recordJson: String): Boolean {
        return try {
            val obj = JSONObject(recordJson)
            val record = DeviceRecord.fromJson(obj) ?: return false
            deviceStore.upsertDevice(
                record,
                setActive = false,
                allowAutoActivate = false,
                preserveExistingMeta = true
            )
            true
        } catch (_: Exception) {
            false
        }
    }

    @JavascriptInterface
    fun selectDevice(deviceId: String, preferredOrigin: String): Boolean {
        val ok = deviceStore.selectDevice(deviceId, preferredOrigin) != null
        if (ok) host.onActiveDeviceChanged()
        return ok
    }

    @JavascriptInterface
    fun removeDevice(deviceId: String): Boolean {
        val ok = deviceStore.removeDevice(deviceId)
        if (ok) host.onActiveDeviceChanged()
        return ok
    }

    @JavascriptInterface
    fun onTokenRenewed(renewedToken: String, expiresAt: Long): Boolean {
        val activeId = deviceStore.getActiveDevice()?.deviceId ?: ""
        return deviceStore.updateRenewedToken(activeId, renewedToken)
    }

    @JavascriptInterface
    fun onTokenRenewedForDevice(deviceId: String, renewedToken: String, expiresAt: Long): Boolean {
        return deviceStore.updateRenewedToken(deviceId, renewedToken)
    }

    @JavascriptInterface
    fun getNetworkProfileJson(): String = host.getNetworkProfileJson()

    @JavascriptInterface
    fun updateDeviceEndpoints(deviceId: String, publicEndpointsJson: String, lanCandidatesJson: String, lastWorkingOrigin: String): Boolean {
        return deviceStore.updateDeviceEndpoints(deviceId, publicEndpointsJson, lanCandidatesJson, lastWorkingOrigin)
    }

    @JavascriptInterface
    fun saveDevicePathStats(deviceId: String, pathStatsJson: String): Boolean {
        return deviceStore.updateDevicePathStats(deviceId, pathStatsJson)
    }

    @JavascriptInterface
    fun saveDevicePunchHints(deviceId: String, punchHintsJson: String): Boolean {
        return deviceStore.updateDevicePunchHints(deviceId, punchHintsJson)
    }

    @JavascriptInterface
    fun onAuthExpired(deviceId: String) {
        host.onOpenConnectScreen("auth_expired")
    }

    @JavascriptInterface
    fun openConnectScreen(reason: String) {
        host.onOpenConnectScreen(reason)
    }

    @JavascriptInterface
    fun startQrScan() {
        host.onStartQrScan()
    }

    @JavascriptInterface
    fun startLanDiscovery() {
        lanDiscovery.start()
    }

    @JavascriptInterface
    fun stopLanDiscovery() {
        lanDiscovery.stop()
    }

    @JavascriptInterface
    fun getLanPeersJson(): String = lanDiscovery.getPeersJson()

    @JavascriptInterface
    fun consumePendingDeepLink(): String = host.consumePendingDeepLink()

    @JavascriptInterface
    fun consumePendingRouteJson(): String = host.consumePendingRouteJson()

    @JavascriptInterface
    fun peekPendingRouteJson(): String = host.peekPendingRouteJson()

    @JavascriptInterface
    fun setPendingRouteJson(routeJson: String) {
        host.setPendingRouteJson(routeJson)
    }

    @JavascriptInterface
    fun getSafeInsetsJson(): String = host.getSafeInsetsJson()

    @JavascriptInterface
    fun saveBase64Download(base64Data: String, fileName: String, mimeType: String): Boolean {
        return host.onSaveBase64Download(base64Data, fileName, mimeType)
    }

    @JavascriptInterface
    fun downloadUrl(url: String, fileName: String, mimeType: String): Boolean {
        return host.onDownloadUrl(url, fileName, mimeType)
    }

    @JavascriptInterface
    fun syncTheme(mode: String, isDark: Boolean, bgHex: String) {
        host.onSyncTheme(mode, isDark, bgHex)
    }

    @JavascriptInterface
    fun hapticTick() {
        host.onHapticTick()
    }

    @JavascriptInterface
    fun writeClipboardText(text: String): Boolean {
        return host.onWriteClipboardText(text)
    }

    @JavascriptInterface
    fun hasClipboardText(): Boolean {
        return host.onHasClipboardText()
    }

    @JavascriptInterface
    fun readClipboardText(): String {
        return host.onReadClipboardText()
    }

    @JavascriptInterface
    fun consumePendingNativeDropJson(): String {
        return host.consumePendingNativeDropJson()
    }

    @JavascriptInterface
    fun consumePendingNativeShareJson(): String {
        return host.consumePendingNativeShareJson()
    }

    @JavascriptInterface
    fun releaseNativeShareBatch(batchId: String) {
        host.releaseNativeShareBatch(batchId)
    }

    @JavascriptInterface
    fun notify(title: String, body: String, sessionId: String, kind: String) {
        host.onNotify(title, body, sessionId, kind)
    }

    @JavascriptInterface
    fun getStandaloneNodeStatusJson(): String = host.getStandaloneNodeStatusJson()

    @JavascriptInterface
    fun getDiagnosticsJson(): String = host.getDiagnosticsJson()

    @JavascriptInterface
    fun getAccessibilityStatus(): String = host.getAccessibilityStatus()

    @JavascriptInterface
    fun getStandaloneNodeSecret(): String = host.getStandaloneNodeSecret()

    @JavascriptInterface
    fun rotateStandaloneNodeSecret(): Boolean = host.rotateStandaloneNodeSecret()

    @JavascriptInterface
    fun upsertLocalNodeDevice(recordJson: String): Boolean = host.upsertLocalNodeDevice(recordJson)

    @JavascriptInterface
    fun setStandaloneNodeEnabled(enabled: Boolean, tunnelMode: String): Boolean =
        host.setStandaloneNodeEnabled(enabled, tunnelMode)

    @JavascriptInterface
    fun setStandaloneNodePaused(paused: Boolean): Boolean =
        host.setStandaloneNodePaused(paused)

    @JavascriptInterface
    fun setStandaloneNodeSensitiveGuard(enabled: Boolean): Boolean =
        host.setStandaloneNodeSensitiveGuard(enabled)

    @JavascriptInterface
    fun setStandaloneNodeShowOverlay(enabled: Boolean): Boolean =
        host.setStandaloneNodeShowOverlay(enabled)

    @JavascriptInterface
    fun setStandaloneNodePasswordGuard(enabled: Boolean): Boolean =
        host.setStandaloneNodePasswordGuard(enabled)

    @JavascriptInterface
    fun setStandaloneNodeTunnelMode(tunnelMode: String): Boolean =
        host.setStandaloneNodeTunnelMode(tunnelMode)

    @JavascriptInterface
    fun setStandaloneNodePermission(permission: String): Boolean =
        host.setStandaloneNodePermission(permission)

    @JavascriptInterface
    fun setStandaloneNodeCfConfig(hostname: String, token: String): Boolean =
        host.setStandaloneNodeCfConfig(hostname, token)

    @JavascriptInterface
    fun resetStandaloneNodeCfAuth(): Boolean =
        host.resetStandaloneNodeCfAuth()

    @JavascriptInterface
    fun openSystemSetting(target: String): Boolean =
        host.openSystemSetting(target)
}
