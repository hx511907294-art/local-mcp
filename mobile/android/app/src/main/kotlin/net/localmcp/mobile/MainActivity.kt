package net.localmcp.mobile

import android.content.Intent
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel

class MainActivity : FlutterActivity() {
    private var hostChannel: MethodChannel? = null
    private var initialDeepLink: String = ""

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        initialDeepLink = intent?.dataString?.trim().orEmpty()
        hostChannel = MethodChannel(flutterEngine.dartExecutor.binaryMessenger, CHANNEL_NAME)
        hostChannel?.setMethodCallHandler { call, result ->
            when (call.method) {
                "getInitialLink" -> {
                    val link = initialDeepLink
                    initialDeepLink = ""
                    result.success(link)
                }
                else -> result.notImplemented()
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

    companion object {
        private const val CHANNEL_NAME = "net.localmcp.mobile/host"
    }
}
