package net.localmcp.mobile

import android.Manifest
import android.app.Activity
import android.app.DownloadManager
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.provider.Settings
import android.util.Base64
import android.util.Log
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.core.content.pm.PackageInfoCompat
import com.facebook.react.bridge.ActivityEventListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.modules.core.DeviceEventManagerModule
import net.localmcp.mobile.phone.BridgeService
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedOutputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.nio.charset.StandardCharsets
import java.util.concurrent.Executors

class LmcpNativeModule(private val reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext), ActivityEventListener {

    private val deviceStore = SecureDeviceStore(reactContext.applicationContext)
    private val notificationHelper = NotificationHelper(reactContext.applicationContext).also { it.ensureChannels() }
    private val ioExecutor = Executors.newFixedThreadPool(3)
    private val lanDiscovery = LanDiscoveryManager(reactContext.applicationContext) { peersJson ->
        emitEvent("lmcpLanPeersChanged", peersJson)
    }
    private val appUpdater = AppUpdater(
        context = reactContext.applicationContext,
        deviceStore = deviceStore,
        onStateChanged = { stateJson -> emitEvent("lmcpAppUpdateState", stateJson) },
        onInstallIntentReady = { intent ->
            reactContext.currentActivity?.runOnUiThread {
                runCatching { reactContext.currentActivity?.startActivity(intent) }
            }
        },
        onPermissionSettingsNeeded = { intent ->
            reactContext.currentActivity?.runOnUiThread {
                runCatching { reactContext.currentActivity?.startActivity(intent) }
            }
        },
    )

    private var pendingQrPromise: Promise? = null
    private var pendingPickPromise: Promise? = null
    private var pendingCameraPromise: Promise? = null
    private var pendingCameraFile: File? = null

    init {
        reactContext.addActivityEventListener(this)
        activeModuleRef = this
        LmcpWorkspaceHost.setEventListener { name, payload ->
            emitEvent(name, payload)
        }
    }

    override fun getName(): String = "LmcpNative"

    override fun invalidate() {
        reactContext.removeActivityEventListener(this)
        if (activeModuleRef === this) activeModuleRef = null
        LmcpWorkspaceHost.setEventListener(null)
        lanDiscovery.stop()
        appUpdater.shutdown()
        ioExecutor.shutdownNow()
        super.invalidate()
    }

    private fun emitEvent(name: String, payload: String) {
        if (!reactContext.hasActiveReactInstance()) return
        runCatching {
            reactContext
                .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
                .emit(name, payload)
        }
    }

    @ReactMethod
    fun addListener(eventName: String) {
        // Required for React Native NativeEventEmitter compatibility.
    }

    @ReactMethod
    fun removeListeners(count: Int) {
        // Required for React Native NativeEventEmitter compatibility.
    }

    @ReactMethod
    fun logBenchmark(tag: String, message: String) {
        Log.i("LMCP_BENCH", "$tag: $message")
    }

    @ReactMethod
    fun getDisplayInfo(promise: Promise) {
        runCatching {
            val activity = reactContext.currentActivity
            val disp = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                activity?.display
            } else {
                null
            }
            val map = Arguments.createMap()
            val mode = disp?.mode
            map.putDouble("refreshRate", mode?.refreshRate?.toDouble() ?: 60.0)
            map.putInt("width", mode?.physicalWidth ?: 0)
            map.putInt("height", mode?.physicalHeight ?: 0)
            val rates = Arguments.createArray()
            if (disp != null && mode != null) {
                disp.supportedModes
                    .filter { it.physicalWidth == mode.physicalWidth && it.physicalHeight == mode.physicalHeight }
                    .map { it.refreshRate.toDouble() }
                    .distinct()
                    .sorted()
                    .forEach { rates.pushDouble(it) }
            }
            map.putArray("supportedRates", rates)
            promise.resolve(map)
        }.onFailure { promise.reject("DISPLAY_ERR", it.message, it) }
    }

    @ReactMethod
    fun getInitialIntentPayload(promise: Promise) {
        val out = JSONObject().apply {
            put("deepLink", pendingDeepLink)
            put("sessionId", pendingSessionId)
            put("shareText", pendingShareText)
        }
        pendingDeepLink = ""
        pendingSessionId = ""
        pendingShareText = ""
        promise.resolve(out.toString())
    }

    @ReactMethod
    fun readDualStoreSnapshot(promise: Promise) {
        runCatching {
            val flutterPrefsObj = JSONObject()
            val flutterSp = reactContext.getSharedPreferences(FLUTTER_SHARED_PREFS_XML, Context.MODE_PRIVATE)
            for ((k, v) in flutterSp.all) {
                if (v != null) {
                    flutterPrefsObj.put(k, v.toString())
                }
            }
            val result = JSONObject().apply {
                put("nativeSecureDevicesJson", deviceStore.listDevicesJson())
                put("nativeActiveDeviceJson", deviceStore.getActiveDeviceJson())
                put("flutterPrefs", flutterPrefsObj)
            }
            promise.resolve(result.toString())
        }.onFailure { err ->
            promise.reject("STORE_READ_ERR", err.message, err)
        }
    }

    @ReactMethod
    fun upsertDevice(recordJson: String, setActive: Boolean, promise: Promise) {
        val ok = runCatching {
            val rec = DeviceRecord.fromJson(JSONObject(recordJson)) ?: return@runCatching false
            deviceStore.upsertDevice(
                rec,
                setActive = setActive,
                allowAutoActivate = setActive,
                preserveExistingMeta = false,
            )
            true
        }.getOrDefault(false)
        promise.resolve(ok)
    }

    @ReactMethod
    fun selectDevice(deviceId: String, preferredOrigin: String, promise: Promise) {
        val updated = deviceStore.selectDevice(deviceId, preferredOrigin)
        promise.resolve(updated != null)
    }

    @ReactMethod
    fun removeDevice(deviceId: String, promise: Promise) {
        promise.resolve(deviceStore.removeDevice(deviceId))
    }

    @ReactMethod
    fun updateRenewedToken(deviceId: String, renewedToken: String, promise: Promise) {
        promise.resolve(deviceStore.updateRenewedToken(deviceId, renewedToken))
    }

    @ReactMethod
    fun syncPreferencesMirror(
        theme: String,
        locale: String,
        sessionView: String,
        notifMode: String,
        devicesJson: String,
        activeDeviceId: String,
        promise: Promise,
    ) {
        runCatching {
            val flutterSp = reactContext.getSharedPreferences(FLUTTER_SHARED_PREFS_XML, Context.MODE_PRIVATE)
            flutterSp.edit().apply {
                putString("flutter.lmcp_flutter_theme_v1", theme)
                putString("flutter.lmcp_flutter_locale_v1", locale)
                putString("flutter.lmcp_flutter_session_view_v1", sessionView)
                putString("flutter.lmcp_flutter_notif_mode_v1", notifMode)
                if (devicesJson.isNotBlank()) {
                    putString("flutter.lmcp_flutter_devices_v1", devicesJson)
                }
                if (activeDeviceId.isNotBlank()) {
                    putString("flutter.lmcp_flutter_active_device_v1", activeDeviceId)
                }
                apply()
            }
            val cleanNotif = if (notifMode == "all" || notifMode == "off") notifMode else "action_only"
            reactContext.getSharedPreferences(LEGACY_NOTIF_PREFS, Context.MODE_PRIVATE)
                .edit()
                .putString(KEY_NOTIFICATION_MODE, cleanNotif)
                .apply()
            promise.resolve(true)
        }.onFailure { promise.resolve(false) }
    }

    @ReactMethod
    fun setActiveWorkspaceSession(origin: String, bearerToken: String, peerToken: String, deviceId: String) {
        LmcpWorkspaceHost.setActiveCredentials(origin, bearerToken, peerToken, deviceId)
    }

    @ReactMethod
    fun prewarmWorkspace(theme: String, copyJson: String) {
        LmcpWorkspaceHost.prewarm(reactContext.applicationContext, theme, copyJson)
    }

    @ReactMethod
    fun updateWorkspaceContext(contextJson: String) {
        LmcpWorkspaceHost.updateContext(reactContext.applicationContext, contextJson)
    }

    @ReactMethod
    fun startQrScan(promise: Promise) {
        val activity = reactContext.currentActivity
        if (activity == null || pendingQrPromise != null) {
            promise.resolve("")
            return
        }
        pendingQrPromise = promise
        runCatching {
            activity.startActivityForResult(Intent(activity, QrScannerActivity::class.java), REQ_QR_SCAN)
        }.onFailure {
            pendingQrPromise = null
            promise.resolve("")
        }
    }

    @ReactMethod
    fun startLanDiscovery(promise: Promise) {
        lanDiscovery.start()
        promise.resolve(true)
    }

    @ReactMethod
    fun stopLanDiscovery(promise: Promise) {
        lanDiscovery.stop()
        promise.resolve(true)
    }

    @ReactMethod
    fun getLanPeersJson(promise: Promise) {
        promise.resolve(lanDiscovery.getPeersJson())
    }

    @ReactMethod
    fun getStandaloneNodeStatusJson(promise: Promise) {
        val status = runCatching { BridgeService.getStandaloneNodeStatus(reactContext).toString() }.getOrDefault("{}")
        promise.resolve(status)
    }

    @ReactMethod
    fun getAccessibilityStatus(promise: Promise) {
        val raw = runCatching { BridgeService.getAccessibilityStatus(reactContext) }.getOrDefault("")
        promise.resolve(raw)
    }

    @ReactMethod
    fun setStandaloneNodeEnabled(enabled: Boolean, tunnelMode: String, promise: Promise) {
        val ok = runCatching {
            if (enabled) {
                BridgeService.setStandaloneNodePaused(reactContext, false)
                KeepAliveService.start(reactContext, "", startNode = true, tunnelMode = tunnelMode)
            } else {
                BridgeService.stopStandaloneNode(reactContext, true)
                KeepAliveService.stop(reactContext)
            }
            true
        }.getOrDefault(false)
        promise.resolve(ok)
    }

    @ReactMethod
    fun setStandaloneNodePaused(paused: Boolean, promise: Promise) {
        promise.resolve(runCatching { BridgeService.setStandaloneNodePaused(reactContext, paused) }.getOrDefault(false))
    }

    @ReactMethod
    fun setStandaloneNodeTunnelMode(mode: String, promise: Promise) {
        promise.resolve(runCatching { BridgeService.setStandaloneNodeTunnelMode(reactContext, mode) }.getOrDefault(false))
    }

    @ReactMethod
    fun setStandaloneNodePermission(perm: String, promise: Promise) {
        promise.resolve(runCatching { BridgeService.setStandaloneNodePermission(reactContext, perm) }.getOrDefault(false))
    }

    @ReactMethod
    fun openSystemSetting(target: String, promise: Promise) {
        val activity = reactContext.currentActivity ?: reactContext.applicationContext
        val key = target.trim().lowercase()
        val intent = when (key) {
            "accessibility" -> Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)
            "battery" -> Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
                data = Uri.parse("package:${reactContext.packageName}")
            }
            "notifications" -> Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)
            "storage" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION).apply {
                    data = Uri.parse("package:${reactContext.packageName}")
                }
            } else {
                Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                    data = Uri.parse("package:${reactContext.packageName}")
                }
            }
            else -> Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                data = Uri.parse("package:${reactContext.packageName}")
            }
        }
        val ok = runCatching {
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            activity.startActivity(intent)
            true
        }.getOrDefault(false)
        promise.resolve(ok)
    }

    @ReactMethod
    fun getAppVersionInfo(promise: Promise) {
        runCatching {
            val pi = reactContext.packageManager.getPackageInfo(reactContext.packageName, 0)
            val channel = runCatching {
                val resId = reactContext.resources.getIdentifier("app_update_channel", "string", reactContext.packageName)
                if (resId != 0) reactContext.getString(resId) else "preview"
            }.getOrDefault("preview")
            val obj = JSONObject().apply {
                put("versionName", pi.versionName ?: "")
                put("versionCode", PackageInfoCompat.getLongVersionCode(pi))
                put("channel", channel)
                put("packageName", reactContext.packageName)
            }
            promise.resolve(obj.toString())
        }.onFailure { promise.resolve("{}") }
    }

    @ReactMethod
    fun getAppUpdateStateJson(promise: Promise) {
        promise.resolve(appUpdater.getStateJson())
    }

    @ReactMethod
    fun setUpdateChannel(channel: String, promise: Promise) {
        promise.resolve(appUpdater.setChannel(channel))
    }

    @ReactMethod
    fun checkForAppUpdate(manual: Boolean, promise: Promise) {
        appUpdater.checkForUpdates(manual)
        promise.resolve(true)
    }

    @ReactMethod
    fun startAppUpdate(promise: Promise) {
        val activity = reactContext.currentActivity
        if (activity != null) {
            appUpdater.startUpdate(activity)
            promise.resolve(true)
        } else {
            promise.resolve(false)
        }
    }

    @ReactMethod
    fun dismissAppUpdate(promise: Promise) {
        appUpdater.dismissCurrentUpdate()
        promise.resolve(true)
    }

    @ReactMethod
    fun showTaskNotification(title: String, body: String, sessionId: String, kind: String) {
        if (isForeground) return
        val mode = reactContext.getSharedPreferences(LEGACY_NOTIF_PREFS, Context.MODE_PRIVATE)
            .getString(KEY_NOTIFICATION_MODE, "action_only")
            ?: "action_only"
        val cleanKind = kind.trim().lowercase()
        val allowed = when (mode) {
            "off" -> false
            "action_only" -> cleanKind in setOf("approval", "ask_user", "error", "permission")
            else -> true
        }
        if (allowed) {
            notificationHelper.showTaskNotification(title, body, sessionId, cleanKind)
        }
    }

    @ReactMethod
    fun copyToClipboard(text: String, promise: Promise) {
        runCatching {
            val cm = reactContext.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
            cm?.setPrimaryClip(ClipData.newPlainText("LocalMCP", text))
            promise.resolve(true)
        }.onFailure { promise.resolve(false) }
    }

    @ReactMethod
    fun openExternalUrl(rawUrl: String, promise: Promise) {
        val ok = runCatching {
            val parsed = Uri.parse(rawUrl.trim())
            val scheme = parsed.scheme?.lowercase().orEmpty()
            if (scheme != "http" && scheme != "https") return@runCatching false
            reactContext.startActivity(Intent(Intent.ACTION_VIEW, parsed).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            true
        }.getOrDefault(false)
        promise.resolve(ok)
    }

    @ReactMethod
    fun pickFile(promise: Promise) {
        val activity = reactContext.currentActivity
        if (activity == null || pendingPickPromise != null) {
            promise.resolve(JSONObject().put("ok", false).toString())
            return
        }
        pendingPickPromise = promise
        runCatching {
            val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE)
                type = "*/*"
            }
            activity.startActivityForResult(intent, REQ_PICK_FILE)
        }.onFailure {
            pendingPickPromise = null
            promise.resolve(JSONObject().put("ok", false).toString())
        }
    }

    @ReactMethod
    fun capturePhoto(promise: Promise) {
        val activity = reactContext.currentActivity
        if (activity == null || pendingCameraPromise != null) {
            promise.resolve(JSONObject().put("ok", false).toString())
            return
        }
        val granted = ContextCompat.checkSelfPermission(activity, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED
        if (!granted) {
            ActivityCompat.requestPermissions(activity, arrayOf(Manifest.permission.CAMERA), REQ_CAMERA_PERM)
            promise.resolve(JSONObject().put("ok", false).put("code", "PERMISSION_REQUIRED").toString())
            return
        }
        pendingCameraPromise = promise
        runCatching {
            val camDir = File(reactContext.cacheDir, "camera").apply { mkdirs() }
            val outFile = File(camDir, "photo_${System.currentTimeMillis()}.jpg")
            val uri = FileProvider.getUriForFile(reactContext, "${reactContext.packageName}.fileprovider", outFile)
            val intent = Intent(MediaStore.ACTION_IMAGE_CAPTURE).apply {
                putExtra(MediaStore.EXTRA_OUTPUT, uri)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
            }
            pendingCameraFile = outFile
            activity.startActivityForResult(intent, REQ_CAPTURE_PHOTO)
        }.onFailure {
            pendingCameraPromise = null
            pendingCameraFile = null
            promise.resolve(JSONObject().put("ok", false).toString())
        }
    }

    @ReactMethod
    fun uploadFileChunked(
        origin: String,
        bearerToken: String,
        peerToken: String,
        deviceId: String,
        filePath: String,
        fileName: String,
        mimeType: String,
        sessionId: String,
        promise: Promise,
    ) {
        val normOrigin = EndpointPolicy.normalizeOrigin(origin)
        if (normOrigin == null) {
            promise.resolve(JSONObject().put("ok", false).put("error", "Invalid origin").toString())
            return
        }
        ioExecutor.execute {
            runCatching {
                val file = File(filePath)
                if (!file.exists() || !file.isFile) {
                    promise.resolve(JSONObject().put("ok", false).put("error", "File not found").toString())
                    return@execute
                }
                val fileSize = file.length()
                val initRes = postJsonSameOrigin(
                    "$normOrigin/api/ui/attachments/upload/init",
                    normOrigin,
                    bearerToken,
                    peerToken,
                    deviceId,
                    JSONObject().apply {
                        put("name", fileName.ifBlank { file.name })
                        put("size", fileSize)
                        put("mime", mimeType.ifBlank { "application/octet-stream" })
                        if (sessionId.isNotBlank()) put("sessionId", sessionId)
                    }.toString(),
                )
                val initJson = JSONObject(initRes.second)
                val uploadId = initJson.optString("uploadId", "")
                val chunkSize = initJson.optInt("chunkSize", 512 * 1024).coerceIn(64 * 1024, 2 * 1024 * 1024)
                if (!initRes.first || uploadId.isEmpty()) {
                    promise.resolve(JSONObject().put("ok", false).put("error", initJson.optString("error", "Init failed")).toString())
                    return@execute
                }
                var index = 0
                var offset = 0L
                val buf = ByteArray(chunkSize)
                FileInputStream(file).use { fis ->
                    while (true) {
                        val read = fis.read(buf)
                        if (read <= 0) break
                        val slice = if (read == buf.size) buf else buf.copyOf(read)
                        val b64 = Base64.encodeToString(slice, Base64.NO_WRAP)
                        val chunkRes = postJsonSameOrigin(
                            "$normOrigin/api/ui/attachments/upload/chunk",
                            normOrigin,
                            bearerToken,
                            peerToken,
                            deviceId,
                            JSONObject().apply {
                                put("uploadId", uploadId)
                                put("index", index)
                                put("offset", offset)
                                put("dataBase64", b64)
                            }.toString(),
                        )
                        if (!chunkRes.first) {
                            promise.resolve(JSONObject().put("ok", false).put("error", "Chunk failed").toString())
                            return@execute
                        }
                        index += 1
                        offset += read
                    }
                }
                val doneRes = postJsonSameOrigin(
                    "$normOrigin/api/ui/attachments/upload/complete",
                    normOrigin,
                    bearerToken,
                    peerToken,
                    deviceId,
                    JSONObject().put("uploadId", uploadId).toString(),
                )
                promise.resolve(doneRes.second.ifBlank { JSONObject().put("ok", doneRes.first).toString() })
            }.onFailure { err ->
                promise.resolve(JSONObject().put("ok", false).put("error", err.message ?: "Upload failed").toString())
            }
        }
    }

    private fun postJsonSameOrigin(
        targetUrl: String,
        trustedOrigin: String,
        bearer: String,
        peer: String,
        devId: String,
        jsonBody: String,
    ): Pair<Boolean, String> {
        if (!LmcpWorkspaceHost.isSameOriginExact(targetUrl, trustedOrigin)) {
            return false to "{\"ok\":false,\"error\":\"Cross-origin blocked\"}"
        }
        var conn: HttpURLConnection? = null
        return try {
            conn = (URL(targetUrl).openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 10_000
                readTimeout = 20_000
                instanceFollowRedirects = false
                doOutput = true
                setRequestProperty("Content-Type", "application/json; charset=utf-8")
                setRequestProperty("X-LocalMCP-Client", "android-rn")
                if (bearer.isNotBlank()) setRequestProperty("Authorization", "Bearer $bearer")
                if (peer.isNotBlank()) setRequestProperty("x-peer-token", peer)
                if (devId.isNotBlank()) setRequestProperty("X-LocalMCP-Device", devId)
                BufferedOutputStream(outputStream).use { bos ->
                    bos.write(jsonBody.toByteArray(StandardCharsets.UTF_8))
                    bos.flush()
                }
            }
            val code = conn.responseCode
            val stream = if (code in 200..299) conn.inputStream else conn.errorStream
            val out = ByteArrayOutputStream()
            stream?.use { it.copyTo(out) }
            (code in 200..299) to String(out.toByteArray(), StandardCharsets.UTF_8)
        } finally {
            conn?.disconnect()
        }
    }

    @ReactMethod
    fun downloadToDownloads(
        url: String,
        rawName: String,
        token: String,
        deviceId: String,
        trustedOrigin: String,
        promise: Promise,
    ) {
        val ok = runCatching {
            val parsed = Uri.parse(url.trim())
            val scheme = parsed.scheme?.lowercase().orEmpty()
            if (scheme != "http" && scheme != "https") return@runCatching false
            val safeName = rawName.replace(Regex("[\\\\/:*?\"<>|]"), "_").trim()
                .ifEmpty { "localmcp_download_${System.currentTimeMillis()}" }
            val dm = reactContext.getSystemService(Context.DOWNLOAD_SERVICE) as? DownloadManager
                ?: return@runCatching false
            val allowAuth = LmcpWorkspaceHost.isSameOriginExact(url, trustedOrigin)
            val req = DownloadManager.Request(parsed).apply {
                setTitle(safeName)
                setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, safeName)
                if (allowAuth && token.isNotBlank()) addRequestHeader("Authorization", "Bearer $token")
                if (allowAuth && deviceId.isNotBlank()) addRequestHeader("X-LocalMCP-Device", deviceId)
            }
            dm.enqueue(req)
            true
        }.getOrDefault(false)
        promise.resolve(ok)
    }

    override fun onActivityResult(activity: Activity, requestCode: Int, resultCode: Int, data: Intent?) {
        when (requestCode) {
            REQ_QR_SCAN -> {
                val p = pendingQrPromise
                pendingQrPromise = null
                val raw = if (resultCode == Activity.RESULT_OK) {
                    data?.getStringExtra(QrScannerActivity.EXTRA_QR_RESULT)?.trim().orEmpty()
                } else {
                    ""
                }
                p?.resolve(raw)
            }
            REQ_CAPTURE_PHOTO -> {
                val p = pendingCameraPromise
                val f = pendingCameraFile
                pendingCameraPromise = null
                pendingCameraFile = null
                if (resultCode == Activity.RESULT_OK && f != null && f.exists() && f.length() > 0L) {
                    p?.resolve(
                        JSONObject()
                            .put("ok", true)
                            .put("path", f.absolutePath)
                            .put("name", f.name)
                            .put("mime", "image/jpeg")
                            .put("size", f.length())
                            .toString(),
                    )
                } else {
                    runCatching { f?.delete() }
                    p?.resolve(JSONObject().put("ok", false).toString())
                }
            }
            REQ_PICK_FILE -> {
                val p = pendingPickPromise
                pendingPickPromise = null
                val uri = if (resultCode == Activity.RESULT_OK) data?.data else null
                if (uri == null || p == null) {
                    p?.resolve(JSONObject().put("ok", false).toString())
                    return
                }
                ioExecutor.execute {
                    val res = copyUriToCache(uri)
                    p.resolve(res.toString())
                }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        captureLaunchIntent(intent, deliverLive = true)
    }

    private fun copyUriToCache(uri: Uri): JSONObject {
        return runCatching {
            val resolver = reactContext.contentResolver
            var name = "upload_${System.currentTimeMillis()}"
            var size = 0L
            resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
                if (c.moveToFirst()) {
                    val n = c.getString(0)
                    if (!n.isNullOrBlank()) name = n
                    size = c.getLong(1)
                }
            }
            val safeName = name.replace(Regex("[\\\\/:*?\"<>|]"), "_")
            val dir = File(reactContext.cacheDir, "picked").apply { mkdirs() }
            val dst = File(dir, "${System.currentTimeMillis()}_$safeName")
            resolver.openInputStream(uri)?.use { input ->
                FileOutputStream(dst).use { output ->
                    input.copyTo(output)
                }
            } ?: return JSONObject().put("ok", false)
            val mime = resolver.getType(uri) ?: "application/octet-stream"
            JSONObject()
                .put("ok", true)
                .put("path", dst.absolutePath)
                .put("name", safeName)
                .put("mime", mime)
                .put("size", if (size > 0L) size else dst.length())
        }.getOrElse {
            JSONObject().put("ok", false).put("error", it.message ?: "Read failed")
        }
    }

    companion object {
        private const val FLUTTER_SHARED_PREFS_XML = "FlutterSharedPreferences"
        private const val LEGACY_NOTIF_PREFS = "localmcp_flutter_prefs"
        private const val KEY_NOTIFICATION_MODE = "notification_mode"
        private const val REQ_QR_SCAN = 4201
        private const val REQ_CAPTURE_PHOTO = 4202
        private const val REQ_PICK_FILE = 4203
        private const val REQ_CAMERA_PERM = 4204

        @Volatile
        private var activeModuleRef: LmcpNativeModule? = null
        @Volatile
        private var isForeground: Boolean = true
        @Volatile
        private var pendingDeepLink: String = ""
        @Volatile
        private var pendingSessionId: String = ""
        @Volatile
        private var pendingShareText: String = ""

        fun captureLaunchIntent(intent: Intent?, deliverLive: Boolean) {
            if (intent == null) return
            val link = intent.dataString?.trim().orEmpty()
            val sid = intent.getStringExtra("localmcp.extra.session_id")?.trim().orEmpty()
            val shared = if (intent.action == Intent.ACTION_SEND) {
                intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()?.trim().orEmpty()
            } else {
                ""
            }
            val mod = activeModuleRef
            if (deliverLive && mod != null) {
                if (link.isNotEmpty()) mod.emitEvent("lmcpDeepLink", link)
                if (sid.isNotEmpty()) mod.emitEvent("lmcpNotificationSessionTap", sid)
                if (shared.isNotEmpty()) mod.emitEvent("lmcpShareText", shared)
            } else {
                if (link.isNotEmpty()) pendingDeepLink = link
                if (sid.isNotEmpty()) pendingSessionId = sid
                if (shared.isNotEmpty()) pendingShareText = shared
            }
        }

        fun onHostActivityResumed(activity: Activity) {
            isForeground = true
            activeModuleRef?.appUpdater?.onActivityResumed(activity)
        }

        fun onHostActivityPaused() {
            isForeground = false
        }

        fun onHostActivityDestroyed() {
            isForeground = false
        }
    }
}
