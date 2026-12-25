package net.localmcp.mobile

import android.Manifest
import android.app.DownloadManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.provider.MediaStore
import android.provider.Settings
import android.webkit.WebView
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.core.content.pm.PackageInfoCompat
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import net.localmcp.mobile.phone.BridgeService
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.net.Inet6Address
import java.net.NetworkInterface
import java.util.concurrent.Executors

class MainActivity : FlutterActivity() {
    private var hostChannel: MethodChannel? = null
    private var mediaChannel: MethodChannel? = null
    private var mediaCompressor: NativeMediaCompressor? = null

    private lateinit var deviceStore: SecureDeviceStore
    private lateinit var notificationHelper: NotificationHelper
    private lateinit var lanDiscovery: LanDiscoveryManager
    private lateinit var appUpdater: AppUpdater

    private val shareIntakeExecutor = Executors.newSingleThreadExecutor()
    private var initialDeepLink: String = ""
    private var initialNotificationSessionId: String = ""
    private var initialShareIntakeJson: String = ""
    private var pendingQrResult: MethodChannel.Result? = null
    private var pendingCameraResult: MethodChannel.Result? = null
    private var pendingCameraFile: File? = null
    private var isActivityForeground: Boolean = true

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        requestHighestRefreshRate()

        val savedCamPath = savedInstanceState?.getString(STATE_PENDING_CAMERA_PATH).orEmpty()
        if (savedCamPath.isNotEmpty()) {
            pendingCameraFile = File(savedCamPath)
        }

        deviceStore = SecureDeviceStore(applicationContext)
        notificationHelper = NotificationHelper(applicationContext).also { it.ensureChannels() }
        lanDiscovery = LanDiscoveryManager(applicationContext) { peersJson ->
            runOnUiThread {
                hostChannel?.invokeMethod("onLanPeersChanged", peersJson)
            }
        }
        appUpdater = AppUpdater(
            context = applicationContext,
            deviceStore = deviceStore,
            onStateChanged = { stateJson ->
                runOnUiThread {
                    hostChannel?.invokeMethod("onAppUpdateStateChanged", stateJson)
                }
            },
            onInstallIntentReady = { installIntent ->
                runOnUiThread {
                    runCatching { startActivity(installIntent) }
                }
            },
            onPermissionSettingsNeeded = { permIntent ->
                runOnUiThread {
                    runCatching { startActivity(permIntent) }
                }
            },
        )
        KeepAliveService.onExitRequestedListener = {
            runOnUiThread {
                runCatching { finishAndRemoveTask() }
            }
        }
        if (BridgeService.isStandaloneNodeEnabled(this)) {
            KeepAliveService.start(this, "", startNode = true)
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        val camPath = pendingCameraFile?.absolutePath.orEmpty()
        if (camPath.isNotEmpty()) {
            outState.putString(STATE_PENDING_CAMERA_PATH, camPath)
        }
        super.onSaveInstanceState(outState)
    }

    override fun onResume() {
        super.onResume()
        isActivityForeground = true
        if (::appUpdater.isInitialized) {
            appUpdater.onActivityResumed(this)
        }
    }

    override fun onPause() {
        isActivityForeground = false
        super.onPause()
    }

    /**
     * Request the highest supported display refresh rate (120Hz / 144Hz) matching
     * current physical resolution so Impeller delivers true high-Hz smoothness.
     */
    private fun requestHighestRefreshRate() {
        runCatching {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                val activeDisplay = display ?: return@runCatching
                val currentMode = activeDisplay.mode ?: return@runCatching
                val bestMode = activeDisplay.supportedModes
                    .filter {
                        it.physicalWidth == currentMode.physicalWidth &&
                            it.physicalHeight == currentMode.physicalHeight
                    }
                    .maxByOrNull { it.refreshRate }
                    ?: return@runCatching
                if (bestMode.refreshRate > currentMode.refreshRate) {
                    val attrs = window.attributes
                    attrs.preferredDisplayModeId = bestMode.modeId
                    window.attributes = attrs
                }
            }
        }
    }

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        initialDeepLink = intent?.dataString?.trim().orEmpty()
        initialNotificationSessionId = intent?.getStringExtra(EXTRA_SESSION_ID)?.trim().orEmpty()
        extractShareIntakeAsync(intent, deliverLive = false)

        hostChannel = MethodChannel(flutterEngine.dartExecutor.binaryMessenger, HOST_CHANNEL_NAME).also { ch ->
            ch.setMethodCallHandler { call, result ->
                when (call.method) {
                    "getInitialLink" -> {
                        val link = initialDeepLink
                        initialDeepLink = ""
                        result.success(link)
                    }
                    "getInitialSessionId" -> {
                        val sid = initialNotificationSessionId
                        initialNotificationSessionId = ""
                        result.success(sid)
                    }
                    "getInitialShareIntake" -> {
                        val raw = initialShareIntakeJson
                        initialShareIntakeJson = ""
                        result.success(raw)
                    }
                    "getDisplayInfo" -> result.success(readDisplayInfo())
                    // Encrypted SecureDeviceStore (seamless upgrade from legacy WebView shell)
                    "listNativeDevicesJson" -> result.success(deviceStore.listDevicesJson())
                    "getActiveNativeDeviceJson" -> result.success(deviceStore.getActiveDeviceJson())
                    "upsertNativeDevice" -> {
                        val raw = call.argument<String>("recordJson") ?: ""
                        val setActive = call.argument<Boolean>("setActive") ?: false
                        val ok = runCatching {
                            val rec = DeviceRecord.fromJson(JSONObject(raw)) ?: return@runCatching false
                            deviceStore.upsertDevice(
                                rec,
                                setActive = setActive,
                                allowAutoActivate = setActive,
                                preserveExistingMeta = true,
                            )
                            true
                        }.getOrDefault(false)
                        result.success(ok)
                    }
                    "selectNativeDevice" -> {
                        val deviceId = call.argument<String>("deviceId") ?: ""
                        val preferredOrigin = call.argument<String>("preferredOrigin") ?: ""
                        result.success(deviceStore.selectDevice(deviceId, preferredOrigin) != null)
                    }
                    "removeNativeDevice" -> {
                        val deviceId = call.argument<String>("deviceId") ?: ""
                        result.success(deviceStore.removeDevice(deviceId))
                    }
                    // QR Scanner & LAN Discovery
                    "startQrScan" -> {
                        if (pendingQrResult != null) {
                            result.success("")
                            return@setMethodCallHandler
                        }
                        pendingQrResult = result
                        runCatching {
                            @Suppress("DEPRECATION")
                            startActivityForResult(Intent(this, QrScannerActivity::class.java), REQ_QR_SCAN)
                        }.onFailure {
                            val pending = pendingQrResult
                            pendingQrResult = null
                            pending?.success("")
                        }
                    }
                    "startLanDiscovery" -> {
                        lanDiscovery.start()
                        result.success(true)
                    }
                    "stopLanDiscovery" -> {
                        lanDiscovery.stop()
                        result.success(true)
                    }
                    "getLanPeersJson" -> result.success(lanDiscovery.getPeersJson())
                    // Standalone Mobile Node & Diagnostics
                    "getStandaloneNodeStatusJson" -> {
                        result.success(BridgeService.getStandaloneNodeStatus(this).toString())
                    }
                    "getDiagnosticsJson" -> result.success(buildSanitizedDiagnosticsJson())
                    "getAccessibilityStatus" -> {
                        result.success(BridgeService.getAccessibilityStatus(this))
                    }
                    "getStandaloneNodeSecret" -> {
                        result.success(BridgeService.getStandaloneNodeSecret(this))
                    }
                    "rotateStandaloneNodeSecret" -> {
                        result.success(BridgeService.rotateStandaloneNodeSecret(this))
                    }
                    "setStandaloneNodeEnabled" -> {
                        val enabled = call.argument<Boolean>("enabled") ?: false
                        val tunnelMode = call.argument<String>("tunnelMode") ?: ""
                        val ok = runCatching {
                            if (enabled) {
                                BridgeService.setStandaloneNodePaused(this, false)
                                KeepAliveService.start(this, "", startNode = true, tunnelMode = tunnelMode)
                            } else {
                                BridgeService.stopStandaloneNode(this, true)
                                KeepAliveService.stop(this)
                            }
                            true
                        }.getOrDefault(false)
                        result.success(ok)
                    }
                    "setStandaloneNodePaused" -> {
                        val paused = call.argument<Boolean>("paused") ?: false
                        result.success(BridgeService.setStandaloneNodePaused(this, paused))
                    }
                    "setStandaloneNodeSensitiveGuard" -> {
                        val enabled = call.argument<Boolean>("enabled") ?: true
                        result.success(BridgeService.setStandaloneNodeSensitiveGuard(this, enabled))
                    }
                    "setStandaloneNodeShowOverlay" -> {
                        val enabled = call.argument<Boolean>("enabled") ?: true
                        result.success(BridgeService.setStandaloneNodeShowOverlay(this, enabled))
                    }
                    "setStandaloneNodePasswordGuard" -> {
                        val enabled = call.argument<Boolean>("enabled") ?: true
                        result.success(BridgeService.setStandaloneNodePasswordGuard(this, enabled))
                    }
                    "setStandaloneNodeTunnelMode" -> {
                        val mode = call.argument<String>("tunnelMode") ?: "none"
                        result.success(BridgeService.setStandaloneNodeTunnelMode(this, mode))
                    }
                    "setStandaloneNodePermission" -> {
                        val perm = call.argument<String>("permission") ?: "readonly"
                        result.success(BridgeService.setStandaloneNodePermission(this, perm))
                    }
                    "setStandaloneNodeCfConfig" -> {
                        val hostname = call.argument<String>("hostname") ?: ""
                        val token = call.argument<String>("token") ?: ""
                        result.success(BridgeService.setStandaloneNodeCfConfig(this, hostname, token))
                    }
                    "resetStandaloneNodeCfAuth" -> {
                        result.success(BridgeService.resetStandaloneNodeCfAuth(this))
                    }
                    "openSystemSetting" -> {
                        val target = call.argument<String>("target") ?: ""
                        result.success(openSystemSetting(target))
                    }
                    "capturePhoto" -> {
                        handleCapturePhoto(result)
                    }
                    "openExternalUrl" -> {
                        val url = call.argument<String>("url")?.trim().orEmpty()
                        val ok = runCatching {
                            val parsed = Uri.parse(url)
                            val scheme = parsed.scheme?.lowercase().orEmpty()
                            if (scheme != "http" && scheme != "https") return@runCatching false
                            startActivity(
                                Intent(Intent.ACTION_VIEW, parsed).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                            )
                            true
                        }.getOrDefault(false)
                        result.success(ok)
                    }
                    "downloadToDownloads" -> {
                        val url = call.argument<String>("url")?.trim().orEmpty()
                        val rawName = call.argument<String>("fileName")?.trim().orEmpty()
                        val token = call.argument<String>("token")?.trim().orEmpty()
                        val deviceId = call.argument<String>("deviceId")?.trim().orEmpty()
                        val trustedOrigin = call.argument<String>("trustedOrigin")?.trim().orEmpty()
                        result.success(enqueueDownloadToDownloads(url, rawName, token, deviceId, trustedOrigin))
                    }
                    // App Updater & Notifications
                    "getAppVersionInfo" -> result.success(readAppVersionInfo())
                    "getAppUpdateStateJson" -> result.success(appUpdater.getStateJson())
                    "setUpdateChannel" -> {
                        val channel = call.argument<String>("channel") ?: "preview"
                        result.success(appUpdater.setChannel(channel))
                    }
                    "checkForAppUpdate" -> {
                        val manual = call.argument<Boolean>("manual") ?: true
                        appUpdater.checkForUpdates(manual)
                        result.success(true)
                    }
                    "startAppUpdate" -> {
                        appUpdater.startUpdate(this)
                        result.success(true)
                    }
                    "dismissAppUpdate" -> {
                        appUpdater.dismissCurrentUpdate()
                        result.success(true)
                    }
                    "setNotificationMode" -> {
                        val raw = call.argument<String>("mode")?.trim()?.lowercase().orEmpty()
                        val mode = if (raw == "all" || raw == "off") raw else "action_only"
                        getSharedPreferences(FLUTTER_PREFS_NAME, Context.MODE_PRIVATE)
                            .edit()
                            .putString(KEY_NOTIFICATION_MODE, mode)
                            .apply()
                        result.success(true)
                    }
                    "showTaskNotification" -> {
                        if (!isActivityForeground) {
                            val mode = getSharedPreferences(FLUTTER_PREFS_NAME, Context.MODE_PRIVATE)
                                .getString(KEY_NOTIFICATION_MODE, "action_only")
                                ?: "action_only"
                            val kind = (call.argument<String>("kind") ?: "info").trim().lowercase()
                            val allowed = when (mode) {
                                "off" -> false
                                "action_only" -> kind in setOf("approval", "ask_user", "error", "permission")
                                else -> true
                            }
                            if (allowed) {
                                val title = call.argument<String>("title") ?: ""
                                val body = call.argument<String>("body") ?: ""
                                val sessionId = call.argument<String>("sessionId") ?: ""
                                notificationHelper.showTaskNotification(title, body, sessionId, kind)
                            }
                        }
                        result.success(true)
                    }
                    else -> result.notImplemented()
                }
            }
        }

        val compressor = NativeMediaCompressor(applicationContext).also { mediaCompressor = it }
        mediaChannel = MethodChannel(flutterEngine.dartExecutor.binaryMessenger, MEDIA_CHANNEL_NAME).also { ch ->
            ch.setMethodCallHandler { call, result ->
                when (call.method) {
                    "getExternalCacheDir" -> result.success(compressor.getExternalCachePath())
                    "compressImage" -> {
                        val inputPath = call.argument<String>("inputPath") ?: ""
                        val outputPath = call.argument<String>("outputPath") ?: ""
                        val maxLongEdge = call.argument<Int>("maxLongEdge") ?: 1920
                        val quality = call.argument<Int>("quality") ?: 82
                        compressor.compressImage(inputPath, outputPath, maxLongEdge, quality) { res ->
                            result.success(res)
                        }
                    }
                    "compressVideo" -> {
                        val inputPath = call.argument<String>("inputPath") ?: ""
                        val outputPath = call.argument<String>("outputPath") ?: ""
                        val maxHeight = call.argument<Int>("maxHeight") ?: 720
                        compressor.compressVideo(inputPath, outputPath, maxHeight) { res ->
                            result.success(res)
                        }
                    }
                    "cancelVideoCompression" -> {
                        compressor.cancelVideoCompression()
                        result.success(true)
                    }
                    "compressPdf" -> {
                        val inputPath = call.argument<String>("inputPath") ?: ""
                        val outputPath = call.argument<String>("outputPath") ?: ""
                        val dpi = call.argument<Int>("dpi") ?: 144
                        val jpegQuality = call.argument<Int>("jpegQuality") ?: 72
                        val maxLongEdge = call.argument<Int>("maxLongEdge") ?: 1600
                        val force = call.argument<Boolean>("force") ?: false
                        compressor.compressPdf(inputPath, outputPath, dpi, jpegQuality, maxLongEdge, force) { res ->
                            result.success(res)
                        }
                    }
                    else -> result.notImplemented()
                }
            }
        }
    }

    @Suppress("DEPRECATION")
    private fun handleCapturePhoto(result: MethodChannel.Result) {
        if (pendingCameraResult != null) {
            result.success(mapOf("ok" to false, "code" to "BUSY", "error" to "Camera already open"))
            return
        }
        val probeIntent = Intent(MediaStore.ACTION_IMAGE_CAPTURE)
        if (probeIntent.resolveActivity(packageManager) == null) {
            result.success(mapOf("ok" to false, "code" to "NO_CAMERA_APP", "error" to "No camera app available on this device"))
            return
        }
        val granted = ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED
        if (!granted) {
            pendingCameraResult = result
            ActivityCompat.requestPermissions(this, arrayOf(Manifest.permission.CAMERA), REQ_CAMERA_PERM)
            return
        }
        launchCameraCapture(result)
    }

    @Suppress("DEPRECATION")
    private fun launchCameraCapture(result: MethodChannel.Result) {
        runCatching {
            val camDir = File(cacheDir, "camera").apply { mkdirs() }
            pruneOldCameraFiles(camDir)
            val outFile = File(camDir, "photo_${System.currentTimeMillis()}.jpg")
            val photoUri = FileProvider.getUriForFile(this, "$packageName.fileprovider", outFile)
            val intent = Intent(MediaStore.ACTION_IMAGE_CAPTURE).apply {
                putExtra(MediaStore.EXTRA_OUTPUT, photoUri)
                addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            pendingCameraFile = outFile
            pendingCameraResult = result
            startActivityForResult(intent, REQ_CAPTURE_PHOTO)
        }.onFailure { err ->
            pendingCameraFile = null
            pendingCameraResult = null
            result.success(mapOf("ok" to false, "code" to "LAUNCH_FAILED", "error" to (err.message ?: "Failed to launch camera")))
        }
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        if (requestCode == REQ_CAMERA_PERM) {
            val pending = pendingCameraResult
            pendingCameraResult = null
            if (pending != null) {
                val ok = grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED
                if (ok) {
                    launchCameraCapture(pending)
                } else {
                    pending.success(mapOf("ok" to false, "code" to "PERMISSION_DENIED", "error" to "Camera permission denied"))
                }
            }
            return
        }
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
    }

    private fun pruneOldCameraFiles(camDir: File) {
        runCatching {
            val cutoff = System.currentTimeMillis() - 24L * 60L * 60L * 1000L
            val files = camDir.listFiles()?.filter { it.isFile }?.sortedByDescending { it.lastModified() }
                ?: return@runCatching
            files.forEachIndexed { idx, file ->
                if (idx >= 20 || file.lastModified() < cutoff) {
                    runCatching { file.delete() }
                }
            }
        }
    }

    private fun isSameOriginUrl(rawUrl: String, trustedOrigin: String): Boolean {
        if (rawUrl.isBlank() || trustedOrigin.isBlank()) return false
        val target = runCatching { Uri.parse(rawUrl.trim()) }.getOrNull() ?: return false
        val trusted = runCatching { Uri.parse(trustedOrigin.trim()) }.getOrNull() ?: return false
        val targetScheme = target.scheme?.lowercase().orEmpty()
        val trustedScheme = trusted.scheme?.lowercase().orEmpty()
        if ((targetScheme != "http" && targetScheme != "https") ||
            (trustedScheme != "http" && trustedScheme != "https")
        ) {
            return false
        }
        val targetHost = target.host?.lowercase().orEmpty()
        val trustedHost = trusted.host?.lowercase().orEmpty()
        if (targetHost.isEmpty() || trustedHost.isEmpty()) return false
        val targetPort = if (target.port != -1) target.port else if (targetScheme == "https") 443 else 80
        val trustedPort = if (trusted.port != -1) trusted.port else if (trustedScheme == "https") 443 else 80
        return targetScheme == trustedScheme && targetHost == trustedHost && targetPort == trustedPort
    }

    private fun enqueueDownloadToDownloads(
        url: String,
        rawName: String,
        token: String,
        deviceId: String,
        trustedOrigin: String,
    ): Map<String, Any> {
        return runCatching {
            val parsed = Uri.parse(url)
            val scheme = parsed.scheme?.lowercase().orEmpty()
            if (scheme != "http" && scheme != "https") {
                return@runCatching mapOf("ok" to false, "error" to "Unsupported URL scheme")
            }
            val safeName = rawName
                .replace(Regex("[\\\\/:*?\"<>|]"), "_")
                .trim()
                .ifEmpty { "localmcp_download_${System.currentTimeMillis()}" }
            val dm = getSystemService(Context.DOWNLOAD_SERVICE) as? DownloadManager
                ?: return@runCatching mapOf("ok" to false, "error" to "DownloadManager unavailable")
            val allowAuth = isSameOriginUrl(url, trustedOrigin)
            val req = DownloadManager.Request(parsed).apply {
                setTitle(safeName)
                setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, safeName)
                if (allowAuth && token.isNotEmpty()) addRequestHeader("Authorization", "Bearer $token")
                if (allowAuth && deviceId.isNotEmpty()) addRequestHeader("X-LocalMCP-Device", deviceId)
            }
            dm.enqueue(req)
            mapOf("ok" to true, "fileName" to safeName)
        }.getOrElse { err ->
            mapOf("ok" to false, "error" to (err.message ?: "Download failed"))
        }
    }

    @Suppress("DEPRECATION")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        if (requestCode == REQ_QR_SCAN) {
            val pending = pendingQrResult
            pendingQrResult = null
            val raw = if (resultCode == RESULT_OK) {
                data?.getStringExtra(QrScannerActivity.EXTRA_QR_RESULT)?.trim().orEmpty()
            } else {
                ""
            }
            pending?.success(raw)
            return
        }
        if (requestCode == REQ_CAPTURE_PHOTO) {
            val pending = pendingCameraResult
            val outFile = pendingCameraFile
            pendingCameraResult = null
            pendingCameraFile = null
            if (resultCode == RESULT_OK && outFile != null && outFile.exists() && outFile.length() > 0L) {
                pending?.success(mapOf("ok" to true, "path" to outFile.absolutePath))
            } else {
                runCatching { outFile?.delete() }
                pending?.success(mapOf("ok" to false, "code" to "CANCELLED"))
            }
            return
        }
        super.onActivityResult(requestCode, resultCode, data)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        val incoming = intent.dataString?.trim().orEmpty()
        if (incoming.isNotEmpty()) {
            if (hostChannel != null) {
                hostChannel?.invokeMethod("onDeepLink", incoming)
            } else {
                initialDeepLink = incoming
            }
        }
        val sessionId = intent.getStringExtra(EXTRA_SESSION_ID)?.trim().orEmpty()
        if (sessionId.isNotEmpty()) {
            if (hostChannel != null) {
                hostChannel?.invokeMethod("onNotificationSessionTap", sessionId)
            } else {
                initialNotificationSessionId = sessionId
            }
        }
        extractShareIntakeAsync(intent, deliverLive = true)
    }

    private fun pruneOldSharedIntakeFiles(dir: File) {
        runCatching {
            val cutoff = System.currentTimeMillis() - 24L * 60L * 60L * 1000L
            val files = dir.listFiles()?.filter { it.isFile }?.sortedByDescending { it.lastModified() }
                ?: return@runCatching
            files.forEachIndexed { idx, f ->
                if (idx >= 20 || f.lastModified() < cutoff) {
                    runCatching { f.delete() }
                }
            }
        }
    }

    private fun extractShareIntakeAsync(intent: Intent?, deliverLive: Boolean) {
        if (intent == null) return
        val action = intent.action ?: return
        if (action != Intent.ACTION_SEND && action != Intent.ACTION_SEND_MULTIPLE) return
        val sharedText = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()?.trim().orEmpty()
        val uris = mutableListOf<Uri>()
        @Suppress("DEPRECATION")
        if (action == Intent.ACTION_SEND) {
            val single = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
            } else {
                intent.getParcelableExtra(Intent.EXTRA_STREAM)
            }
            if (single != null) uris.add(single)
        } else {
            val list = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java)
            } else {
                intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM)
            }
            if (list != null) uris.addAll(list.take(MAX_SHARE_FILES))
        }
        if (sharedText.isEmpty() && uris.isEmpty()) return

        if (uris.isEmpty()) {
            val json = JSONObject().apply {
                put("text", sharedText)
                put("paths", JSONArray())
            }.toString()
            if (deliverLive && hostChannel != null) {
                hostChannel?.invokeMethod("onSharedIntake", json)
            } else {
                initialShareIntakeJson = json
            }
            return
        }

        val appCtx = applicationContext
        runCatching {
            shareIntakeExecutor.execute {
                val dir = File(appCtx.cacheDir, "shared_intake").apply { mkdirs() }
                pruneOldSharedIntakeFiles(dir)
                val paths = mutableListOf<String>()
                var totalBytes = 0L
                val buf = ByteArray(32 * 1024)
                for ((idx, uri) in uris.withIndex()) {
                    if (totalBytes >= MAX_SHARE_TOTAL_BYTES) break
                    runCatching {
                        val mime = appCtx.contentResolver.getType(uri).orEmpty()
                        val ext = when {
                            mime.startsWith("image/webp") -> ".webp"
                            mime.startsWith("image/png") -> ".png"
                            mime.startsWith("image/") -> ".jpg"
                            mime.startsWith("video/") -> ".mp4"
                            mime == "application/pdf" -> ".pdf"
                            else -> ".bin"
                        }
                        val dest = File(dir, "share_${System.currentTimeMillis()}_$idx$ext")
                        var fileBytes = 0L
                        var exceeded = false
                        appCtx.contentResolver.openInputStream(uri)?.use { inp ->
                            dest.outputStream().use { out ->
                                while (true) {
                                    val n = inp.read(buf)
                                    if (n <= 0) break
                                    fileBytes += n
                                    totalBytes += n
                                    if (fileBytes > MAX_SHARE_FILE_BYTES || totalBytes > MAX_SHARE_TOTAL_BYTES) {
                                        exceeded = true
                                        break
                                    }
                                    out.write(buf, 0, n)
                                }
                            }
                        }
                        if (exceeded) {
                            runCatching { dest.delete() }
                        } else if (dest.exists() && dest.length() > 0L) {
                            paths.add(dest.absolutePath)
                        }
                    }
                }
                if (sharedText.isEmpty() && paths.isEmpty()) return@execute
                val json = JSONObject().apply {
                    put("text", sharedText)
                    put("paths", JSONArray(paths))
                }.toString()
                runOnUiThread {
                    if (isDestroyed || isFinishing) return@runOnUiThread
                    if (deliverLive && hostChannel != null) {
                        hostChannel?.invokeMethod("onSharedIntake", json)
                    } else {
                        initialShareIntakeJson = json
                    }
                }
            }
        }
    }

    private fun readDisplayInfo(): Map<String, Any> = runCatching {
        val d = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) display else null
        val active = d?.mode
        val maxHz = d?.supportedModes?.maxOfOrNull { it.refreshRate } ?: active?.refreshRate ?: 60f
        mapOf<String, Any>(
            "activeRefreshRate" to (active?.refreshRate ?: 60f).toDouble(),
            "maxRefreshRate" to maxHz.toDouble(),
            "width" to (active?.physicalWidth ?: 0),
            "height" to (active?.physicalHeight ?: 0),
        )
    }.getOrDefault(emptyMap())

    private fun readAppVersionInfo(): Map<String, Any> {
        val pkgInfo = runCatching { packageManager.getPackageInfo(packageName, 0) }.getOrNull()
        val versionCode = if (pkgInfo != null) PackageInfoCompat.getLongVersionCode(pkgInfo) else 30000L
        val versionName = pkgInfo?.versionName?.takeIf { it.isNotBlank() } ?: "0.3.1-flutter"
        val channel = if (::appUpdater.isInitialized) appUpdater.getChannel() else "preview"
        return mapOf(
            "versionName" to versionName,
            "versionCode" to versionCode,
            "channel" to channel,
            "packageName" to packageName,
        )
    }

    private fun buildSanitizedDiagnosticsJson(): String {
        val out = JSONObject()
        runCatching {
            val ver = readAppVersionInfo()
            out.put("appVersionName", ver["versionName"])
            out.put("appVersionCode", ver["versionCode"])
            out.put("packageName", packageName)
            out.put("engine", "flutter-impeller")
            out.put("manufacturer", Build.MANUFACTURER ?: "")
            out.put("brand", Build.BRAND ?: "")
            out.put("model", Build.MODEL ?: "")
            out.put("device", Build.DEVICE ?: "")
            out.put("androidRelease", Build.VERSION.RELEASE ?: "")
            out.put("sdkInt", Build.VERSION.SDK_INT)
            out.put("securityPatch", Build.VERSION.SECURITY_PATCH ?: "")
            val abis = JSONArray()
            for (abi in Build.SUPPORTED_ABIS ?: emptyArray()) {
                if (!abi.isNullOrBlank()) abis.put(abi)
            }
            out.put("supportedAbis", abis)

            val propKernel = runCatching { System.getProperty("os.version").orEmpty() }.getOrDefault("")
            val procKernel = runCatching {
                File("/proc/version").bufferedReader().use { it.readLine().orEmpty().trim() }
            }.getOrDefault("")
            val kernelCombined = when {
                procKernel.isNotEmpty() && propKernel.isNotEmpty() && !procKernel.contains(propKernel) ->
                    "$propKernel ($procKernel)"
                procKernel.isNotEmpty() -> procKernel
                else -> propKernel
            }
            out.put("kernelVersion", kernelCombined)
            out.put("webViewVersion", runCatching {
                WebView.getCurrentWebViewPackage()?.versionName.orEmpty()
            }.getOrDefault(""))

            val ifaceArr = JSONArray()
            runCatching {
                val ifaces = NetworkInterface.getNetworkInterfaces()
                while (ifaces != null && ifaces.hasMoreElements()) {
                    val nif = ifaces.nextElement()
                    val name = nif.name.orEmpty()
                    if (name.isBlank()) continue
                    val addrs = JSONArray()
                    val inetEnum = nif.inetAddresses
                    while (inetEnum != null && inetEnum.hasMoreElements()) {
                        val addr = inetEnum.nextElement()
                        val hostAddr = addr.hostAddress.orEmpty().substringBefore('%')
                        if (hostAddr.isBlank()) continue
                        addrs.put(JSONObject().apply {
                            put("address", hostAddr)
                            put("family", if (addr is Inet6Address) "IPv6" else "IPv4")
                        })
                    }
                    ifaceArr.put(JSONObject().apply {
                        put("name", name)
                        put("isUp", runCatching { nif.isUp }.getOrDefault(false))
                        put("addresses", addrs)
                    })
                    if (ifaceArr.length() >= 40) break
                }
            }
            out.put("interfaces", ifaceArr)

            val activeNetObj = JSONObject()
            runCatching {
                val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
                val activeNet = cm?.activeNetwork
                val caps = if (activeNet != null) cm.getNetworkCapabilities(activeNet) else null
                val lp = if (activeNet != null) cm.getLinkProperties(activeNet) else null
                val transports = JSONArray()
                if (caps != null) {
                    if (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) transports.put("wifi")
                    if (caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)) transports.put("cellular")
                    if (caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)) transports.put("ethernet")
                    if (caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) transports.put("vpn")
                    activeNetObj.put("validated", caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED))
                    activeNetObj.put("hasInternet", caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET))
                    activeNetObj.put("hasVpn", caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN))
                }
                activeNetObj.put("transports", transports)
                val dnsArr = JSONArray()
                if (lp != null) {
                    for (dns in lp.dnsServers) {
                        val addr = dns.hostAddress.orEmpty()
                        if (addr.isNotBlank()) dnsArr.put(addr)
                    }
                    val proxyInfo = lp.httpProxy
                    val proxyHost = proxyInfo?.host.orEmpty().trim()
                    val proxyPort = proxyInfo?.port ?: -1
                    if (proxyHost.isNotEmpty() && proxyPort > 0) {
                        activeNetObj.put("httpProxy", "http://$proxyHost:$proxyPort")
                    }
                }
                activeNetObj.put("dnsServers", dnsArr)
            }
            out.put("activeNetwork", activeNetObj)

            val rawNodeStatus = runCatching { BridgeService.getStandaloneNodeStatus(this) }.getOrDefault(JSONObject())
            val a11yRaw = runCatching { BridgeService.getAccessibilityStatus(this) }.getOrDefault("")
            val permsObj = JSONObject().apply {
                put("accessibility", rawNodeStatus.optBoolean("accessibility", false))
                put("accessibilityConfigured", rawNodeStatus.optBoolean("accessibilityConfigured", false))
                put("storageGranted", rawNodeStatus.optBoolean("storageGranted", false))
                put("batteryExempt", rawNodeStatus.optBoolean("batteryIgnored", false))
                put("notifications", rawNodeStatus.optBoolean("notificationsEnabled", false))
                put("shizukuInstalled", rawNodeStatus.optBoolean("shizukuInstalled", false))
                put("paused", rawNodeStatus.optBoolean("paused", false))
                if (a11yRaw.startsWith("{")) {
                    runCatching {
                        put("accessibilityState", JSONObject(a11yRaw).optString("status", ""))
                    }
                }
            }
            out.put("permissions", permsObj)

            fun stripUrlQuerySafe(rawUrl: String): String {
                val trimmed = rawUrl.trim()
                if (trimmed.isEmpty()) return ""
                return runCatching {
                    val parsed = Uri.parse(trimmed)
                    val scheme = parsed.scheme.orEmpty()
                    val host = parsed.host.orEmpty()
                    if (scheme.isEmpty() || host.isEmpty()) return@runCatching trimmed.substringBefore('?').substringBefore('#')
                    val portPart = if (parsed.port > 0) ":${parsed.port}" else ""
                    "$scheme://$host$portPart${parsed.path.orEmpty()}"
                }.getOrDefault(trimmed.substringBefore('?').substringBefore('#'))
            }

            out.put("standaloneNode", JSONObject().apply {
                put("running", rawNodeStatus.optBoolean("running", false))
                put("enabled", rawNodeStatus.optBoolean("enabled", false))
                put("deviceId", rawNodeStatus.optString("deviceId", ""))
                put("deviceName", rawNodeStatus.optString("deviceName", ""))
                put("port", rawNodeStatus.optInt("port", 0))
                put("bindHost", rawNodeStatus.optString("bindHost", ""))
                put("lanIp", rawNodeStatus.optString("lanIp", ""))
                put("lanUrl", stripUrlQuerySafe(rawNodeStatus.optString("lanUrl", "")))
                put("tunnelMode", rawNodeStatus.optString("tunnelMode", "none"))
                put("permission", rawNodeStatus.optString("permission", "readonly"))
                put("mcpUrl", stripUrlQuerySafe(rawNodeStatus.optString("mcpUrl", "")))
                put("authUrl", stripUrlQuerySafe(rawNodeStatus.optString("authUrl", "")))
                put("funnelReady", rawNodeStatus.optBoolean("funnelReady", false))
                put("tsOnline", rawNodeStatus.optBoolean("tsOnline", false))
                put("cfAuthorized", rawNodeStatus.optBoolean("cfAuthorized", false))
                put("cfHostname", rawNodeStatus.optString("cfHostname", ""))
                put("cfTokenSet", rawNodeStatus.optBoolean("cfTokenSet", false))
                put("secretSet", rawNodeStatus.optBoolean("secretSet", false))
                put("paused", rawNodeStatus.optBoolean("paused", false))
                put("lastError", rawNodeStatus.optString("lastError", ""))
            })
            out.put("events", runCatching { BridgeService.getDiagnosticsEventsJson() }.getOrDefault(JSONArray()))
        }
        return out.toString()
    }

    private fun tryLaunchSettingsFallback(vararg intents: Intent): Boolean {
        for (intent in intents) {
            val ok = runCatching {
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                startActivity(intent)
                true
            }.getOrDefault(false)
            if (ok) return true
        }
        return false
    }

    private fun openSystemSetting(target: String): Boolean {
        val key = target.trim().lowercase()
        if (key == "storage") {
            return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                tryLaunchSettingsFallback(
                    Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION).apply {
                        data = Uri.parse("package:$packageName")
                    },
                    Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION),
                    Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                        data = Uri.parse("package:$packageName")
                    },
                )
            } else {
                val perms = if (Build.VERSION.SDK_INT <= Build.VERSION_CODES.Q) {
                    arrayOf(Manifest.permission.READ_EXTERNAL_STORAGE, Manifest.permission.WRITE_EXTERNAL_STORAGE)
                } else {
                    arrayOf(Manifest.permission.READ_EXTERNAL_STORAGE)
                }
                ActivityCompat.requestPermissions(this, perms, REQ_STORAGE_PERM)
                true
            }
        }
        val intent = when (key) {
            "accessibility" -> Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)
            "battery" -> Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
                data = Uri.parse("package:$packageName")
            }
            "notifications" -> Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)
            "shizuku" -> packageManager.getLaunchIntentForPackage("moe.shizuku.privileged.api")
                ?: Intent(Settings.ACTION_APPLICATION_DEVELOPMENT_SETTINGS)
            "wireless_adb", "developer" -> Intent(Settings.ACTION_APPLICATION_DEVELOPMENT_SETTINGS)
            else -> Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                data = Uri.parse("package:$packageName")
            }
        }
        val launched = runCatching {
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            startActivity(intent)
            true
        }.getOrDefault(false)
        if (!launched && key == "battery") {
            return runCatching {
                startActivity(
                    Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                )
                true
            }.getOrDefault(false)
        }
        return launched
    }

    override fun onDestroy() {
        val pending = pendingQrResult
        pendingQrResult = null
        pending?.success("")
        val camPending = pendingCameraResult
        pendingCameraResult = null
        pendingCameraFile = null
        camPending?.success(mapOf("ok" to false, "code" to "CANCELLED"))
        KeepAliveService.onExitRequestedListener = null
        if (::lanDiscovery.isInitialized) {
            lanDiscovery.stop()
        }
        if (::appUpdater.isInitialized) {
            appUpdater.shutdown()
        }
        mediaCompressor?.dispose()
        mediaCompressor = null
        shareIntakeExecutor.shutdownNow()
        mediaChannel?.setMethodCallHandler(null)
        hostChannel?.setMethodCallHandler(null)
        super.onDestroy()
    }

    companion object {
        const val EXTRA_SESSION_ID = "localmcp.extra.session_id"
        private const val HOST_CHANNEL_NAME = "net.localmcp.mobile/host"
        private const val MEDIA_CHANNEL_NAME = "net.localmcp.mobile/media"
        private const val REQ_QR_SCAN = 4101
        private const val REQ_STORAGE_PERM = 4102
        private const val REQ_CAPTURE_PHOTO = 4103
        private const val REQ_CAMERA_PERM = 4104
        private const val STATE_PENDING_CAMERA_PATH = "lmcp_pending_camera_path"
        private const val FLUTTER_PREFS_NAME = "localmcp_flutter_prefs"
        private const val KEY_NOTIFICATION_MODE = "notification_mode"
        private const val MAX_SHARE_FILES = 10
        private const val MAX_SHARE_FILE_BYTES = 50L * 1024L * 1024L
        private const val MAX_SHARE_TOTAL_BYTES = 120L * 1024L * 1024L
    }
}
