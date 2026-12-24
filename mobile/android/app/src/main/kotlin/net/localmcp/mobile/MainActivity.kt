package net.localmcp.mobile

import android.content.Intent
import android.os.Build
import android.os.Bundle
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel

class MainActivity : FlutterActivity() {
    private var hostChannel: MethodChannel? = null
    private var mediaChannel: MethodChannel? = null
    private var mediaCompressor: NativeMediaCompressor? = null
    private var initialDeepLink: String = ""

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        requestHighestRefreshRate()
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

        hostChannel = MethodChannel(flutterEngine.dartExecutor.binaryMessenger, HOST_CHANNEL_NAME).also { ch ->
            ch.setMethodCallHandler { call, result ->
                when (call.method) {
                    "getInitialLink" -> {
                        val link = initialDeepLink
                        initialDeepLink = ""
                        result.success(link)
                    }
                    "getDisplayInfo" -> {
                        val info = runCatching {
                            val d = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) display else null
                            val active = d?.mode
                            val maxHz = d?.supportedModes?.maxOfOrNull { it.refreshRate } ?: active?.refreshRate ?: 60f
                            mapOf(
                                "activeRefreshRate" to (active?.refreshRate ?: 60f).toDouble(),
                                "maxRefreshRate" to maxHz.toDouble(),
                                "width" to (active?.physicalWidth ?: 0),
                                "height" to (active?.physicalHeight ?: 0),
                            )
                        }.getOrDefault(emptyMap<String, Any>())
                        result.success(info)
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
    }

    override fun onDestroy() {
        mediaCompressor?.dispose()
        mediaCompressor = null
        mediaChannel?.setMethodCallHandler(null)
        hostChannel?.setMethodCallHandler(null)
        super.onDestroy()
    }

    companion object {
        private const val HOST_CHANNEL_NAME = "net.localmcp.mobile/host"
        private const val MEDIA_CHANNEL_NAME = "net.localmcp.mobile/media"
    }
}
