package net.localmcp.mobile

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Color
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.View
import android.view.ViewGroup
import android.webkit.ConsoleMessage
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.webkit.WebViewAssetLoader
import org.json.JSONObject
import java.io.BufferedOutputStream
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLDecoder
import java.nio.charset.StandardCharsets
import java.util.concurrent.Executors

/**
 * Singleton host keeping a prewarmed offline WebView backed by WebViewAssetLoader
 * so the right workspace drawer opens in <50ms with zero black flash and zero
 * credential exposure to JavaScript inside the WebView.
 */
object LmcpWorkspaceHost {
    private const val TAG = "LMCP_WORKSPACE"
    private const val WORKSPACE_URL = "https://${EndpointPolicy.EMBEDDED_ASSET_HOST}/assets/workspace/workspace-drawer.html"
    private const val MAX_RESPONSE_BYTES = 4 * 1024 * 1024

    private val ALLOWED_WORKSPACE_PATHS: Set<String> = setOf(
        "/api/ui/workspace/files",
        "/api/ui/workspace/file",
        "/api/ui/workspace/create",
        "/api/ui/workspace/delete",
        "/api/ui/workspace/diff",
        "/api/ui/workspace/commit",
        "/api/ui/shell/list",
        "/api/ui/shell/open",
        "/api/ui/shell/output",
        "/api/ui/shell/input",
        "/api/ui/shell/complete",
        "/api/ui/shell/interrupt",
        "/api/ui/shell/clear",
        "/api/ui/shell/close",
    )

    private val mainHandler = Handler(Looper.getMainLooper())
    private val ioExecutor = Executors.newFixedThreadPool(4)

    @Volatile
    private var webView: WebView? = null
    @Volatile
    private var isPageReady: Boolean = false
    @Volatile
    private var currentTheme: String = "dark"
    @Volatile
    private var pendingCopyJson: String = ""
    @Volatile
    private var pendingContextJson: String = ""

    @Volatile
    private var trustedOrigin: String = ""
    @Volatile
    private var bearerToken: String = ""
    @Volatile
    private var peerToken: String = ""
    @Volatile
    private var targetDeviceId: String = ""

    private var eventListener: ((eventName: String, payload: String) -> Unit)? = null

    fun setEventListener(listener: ((eventName: String, payload: String) -> Unit)?) {
        eventListener = listener
    }

    fun setActiveCredentials(origin: String, bearer: String, peer: String, deviceId: String) {
        trustedOrigin = EndpointPolicy.normalizeOrigin(origin).orEmpty()
        bearerToken = bearer.trim()
        peerToken = peer.trim()
        targetDeviceId = deviceId.trim()
    }

    fun clearCredentials() {
        trustedOrigin = ""
        bearerToken = ""
        peerToken = ""
        targetDeviceId = ""
    }

    private fun normalizeHostValue(rawHost: String?): String {
        return rawHost?.trim()?.lowercase(java.util.Locale.US)?.trim('[', ']').orEmpty()
    }

    private fun effectivePort(scheme: String, port: Int): Int {
        if (port > 0) return port
        return if (scheme == "https") 443 else 80
    }

    fun isSafeHttpUrlWithConsistentAuthority(rawUrl: String?): Boolean {
        if (rawUrl == null || rawUrl.isEmpty()) return false
        for (ch in rawUrl) {
            if (ch == '\\' || ch.code <= 0x20 || ch.code == 0x7F) return false
        }
        val uri = try {
            Uri.parse(rawUrl)
        } catch (_: Exception) {
            return false
        }
        val url = try {
            URL(rawUrl)
        } catch (_: Exception) {
            return false
        }
        if (!uri.userInfo.isNullOrEmpty() || !url.userInfo.isNullOrEmpty()) return false
        val uriScheme = uri.scheme?.lowercase(java.util.Locale.US).orEmpty()
        val urlScheme = url.protocol?.lowercase(java.util.Locale.US).orEmpty()
        if ((uriScheme != "http" && uriScheme != "https") || uriScheme != urlScheme) return false
        val uriHost = normalizeHostValue(uri.host)
        val urlHost = normalizeHostValue(url.host)
        if (uriHost.isEmpty() || urlHost.isEmpty() || uriHost != urlHost) return false
        if (effectivePort(uriScheme, uri.port) != effectivePort(urlScheme, url.port)) return false
        if (urlScheme == "http" && !EndpointPolicy.isPrivateOrLoopbackHost(urlHost)) return false
        return EndpointPolicy.isAllowedNetworkUrl(rawUrl)
    }

    fun isSameOriginExact(rawUrl: String, baseOrigin: String): Boolean {
        if (!isSafeHttpUrlWithConsistentAuthority(rawUrl) || !isSafeHttpUrlWithConsistentAuthority(baseOrigin)) {
            return false
        }
        val target = try { URL(rawUrl) } catch (_: Exception) { return false }
        val base = try { URL(baseOrigin) } catch (_: Exception) { return false }
        val tScheme = target.protocol.lowercase(java.util.Locale.US)
        val bScheme = base.protocol.lowercase(java.util.Locale.US)
        if (tScheme != bScheme) return false
        if (normalizeHostValue(target.host) != normalizeHostValue(base.host)) return false
        return effectivePort(tScheme, target.port) == effectivePort(bScheme, base.port)
    }

    private fun isAllowedWorkspaceApiPath(rawPath: String): Boolean {
        if (rawPath.isEmpty()) return false
        if (rawPath.contains('\r') || rawPath.contains('\n') || rawPath.contains('\u0000') || rawPath.contains('\\')) {
            return false
        }
        val clean = rawPath.trim()
        if (clean.isEmpty() || !clean.startsWith("/")) return false
        if (clean.startsWith("//") || clean.contains("://")) return false
        val rawPathname = clean.substringBefore('?').substringBefore('#')
        if (rawPathname.contains("..") || rawPathname.contains('\\') || rawPathname.contains('\u0000') || rawPathname.contains("//") || rawPathname.contains("://")) {
            return false
        }
        val decodedPath = try {
            URLDecoder.decode(rawPathname, StandardCharsets.UTF_8.name())
        } catch (_: Exception) {
            return false
        }
        if (decodedPath.contains("..") || decodedPath.contains('\\') || decodedPath.contains('\u0000') || decodedPath.contains("//") || decodedPath.contains("://")) {
            return false
        }
        if (rawPathname != decodedPath) return false
        return ALLOWED_WORKSPACE_PATHS.contains(decodedPath)
    }

    fun prewarm(context: Context, theme: String, copyJson: String) {
        val appCtx = context.applicationContext
        currentTheme = if (theme.equals("light", ignoreCase = true)) "light" else "dark"
        if (copyJson.isNotBlank()) pendingCopyJson = copyJson
        mainHandler.post {
            val existing = ensureWebViewOnUiThread(appCtx)
            existing.setBackgroundColor(themeBgColor(currentTheme))
            if (isPageReady) {
                flushCopyAndContextOnUiThread()
            }
        }
    }

    fun updateContext(context: Context, contextJson: String) {
        val appCtx = context.applicationContext
        val validated = try {
            val obj = JSONObject(contextJson)
            if (obj.has("theme")) {
                currentTheme = if (obj.optString("theme").equals("light", ignoreCase = true)) "light" else "dark"
            }
            obj.toString()
        } catch (_: Exception) {
            return
        }
        pendingContextJson = validated
        mainHandler.post {
            val wv = ensureWebViewOnUiThread(appCtx)
            wv.setBackgroundColor(themeBgColor(currentTheme))
            if (isPageReady) {
                val quoted = JSONObject.quote(validated)
                wv.evaluateJavascript("window.__LMCP_APPLY_CONTEXT__ && window.__LMCP_APPLY_CONTEXT__(JSON.parse($quoted));", null)
            }
        }
    }

    fun layoutAttachedChild(container: ViewGroup) {
        val w = container.width
        val h = container.height
        if (w <= 0 || h <= 0) return
        val wSpec = View.MeasureSpec.makeMeasureSpec(w, View.MeasureSpec.EXACTLY)
        val hSpec = View.MeasureSpec.makeMeasureSpec(h, View.MeasureSpec.EXACTLY)
        for (i in 0 until container.childCount) {
            val child = container.getChildAt(i)
            child.measure(wSpec, hSpec)
            child.layout(0, 0, w, h)
        }
    }

    fun attachToContainer(container: ViewGroup) {
        mainHandler.post {
            val wv = ensureWebViewOnUiThread(container.context.applicationContext)
            wv.setBackgroundColor(themeBgColor(currentTheme))
            val currentParent = wv.parent
            if (currentParent === container) {
                layoutAttachedChild(container)
                flushCopyAndContextOnUiThread()
                return@post
            }
            if (currentParent is ViewGroup) {
                currentParent.removeView(wv)
            }
            container.removeAllViews()
            container.addView(
                wv,
                ViewGroup.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT,
                ),
            )
            layoutAttachedChild(container)
            container.requestLayout()
            flushCopyAndContextOnUiThread()
        }
    }

    fun detachFromContainer(container: ViewGroup) {
        mainHandler.post {
            val wv = webView ?: return@post
            if (wv.parent === container) {
                container.removeView(wv)
            }
        }
    }

    private fun themeBgColor(theme: String): Int {
        return if (theme == "light") Color.parseColor("#F5F4F1") else Color.parseColor("#111110")
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun ensureWebViewOnUiThread(appContext: Context): WebView {
        webView?.let { return it }
        isPageReady = false
        val assetLoader = WebViewAssetLoader.Builder()
            .setDomain(EndpointPolicy.EMBEDDED_ASSET_HOST)
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(appContext))
            .build()

        val wv = WebView(appContext).apply {
            setBackgroundColor(themeBgColor(currentTheme))
            overScrollMode = WebView.OVER_SCROLL_NEVER
            isVerticalScrollBarEnabled = false
            isHorizontalScrollBarEnabled = false
            settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = false
                allowFileAccess = false
                allowContentAccess = false
                cacheMode = WebSettings.LOAD_NO_CACHE
                mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
                setSupportMultipleWindows(false)
                javaScriptCanOpenWindowsAutomatically = false
            }
            webChromeClient = object : WebChromeClient() {
                override fun onConsoleMessage(consoleMessage: ConsoleMessage?): Boolean {
                    if (consoleMessage != null) {
                        Log.i(TAG, "JS[${consoleMessage.messageLevel()}] ${consoleMessage.message()} (${consoleMessage.lineNumber()})")
                    }
                    return true
                }
            }
            addJavascriptInterface(WorkspaceBridge(), "LmcpWorkspaceBridge")
            webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(view: WebView?, request: WebResourceRequest?): WebResourceResponse {
                    val uri = request?.url
                    val isEmbeddedHttps = uri != null &&
                        uri.scheme.equals("https", ignoreCase = true) &&
                        uri.host.equals(EndpointPolicy.EMBEDDED_ASSET_HOST, ignoreCase = true)
                    if (isEmbeddedHttps && uri != null) {
                        val assetResp = assetLoader.shouldInterceptRequest(uri)
                        if (assetResp != null) return assetResp
                    }
                    // Strictly block external requests and missing asset fallbacks inside offline WebView.
                    return WebResourceResponse("text/plain", "utf-8", 403, "Forbidden", emptyMap(), null)
                }

                override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                    val uri = request?.url ?: return true
                    val isEmbedded = uri.scheme.equals("https", ignoreCase = true) &&
                        uri.host.equals(EndpointPolicy.EMBEDDED_ASSET_HOST, ignoreCase = true)
                    return !isEmbedded
                }
            }
            loadUrl(WORKSPACE_URL)
        }
        webView = wv
        return wv
    }

    private fun flushCopyAndContextOnUiThread() {
        val wv = webView ?: return
        if (!isPageReady) return
        val copy = pendingCopyJson
        if (copy.isNotBlank()) {
            val quotedCopy = JSONObject.quote(copy)
            wv.evaluateJavascript("window.__LMCP_APPLY_COPY__ && window.__LMCP_APPLY_COPY__(JSON.parse($quotedCopy));", null)
        }
        val ctx = pendingContextJson
        if (ctx.isNotBlank()) {
            val quotedCtx = JSONObject.quote(ctx)
            wv.evaluateJavascript("window.__LMCP_APPLY_CONTEXT__ && window.__LMCP_APPLY_CONTEXT__(JSON.parse($quotedCtx));", null)
        }
    }

    private fun replyBridge(reqId: String, ok: Boolean, status: Int, bodyText: String, errorCode: String) {
        val idJson = JSONObject.quote(reqId)
        val bodyJson = JSONObject.quote(bodyText)
        val errJson = JSONObject.quote(errorCode)
        mainHandler.post {
            val wv = webView ?: return@post
            wv.evaluateJavascript(
                "window.__LMCP_BRIDGE_RESPONSE__ && window.__LMCP_BRIDGE_RESPONSE__($idJson, $ok, $status, $bodyJson, $errJson);",
                null,
            )
        }
    }

    private class WorkspaceBridge {
        @JavascriptInterface
        fun notifyReady() {
            mainHandler.post {
                isPageReady = true
                flushCopyAndContextOnUiThread()
                Log.i(TAG, "PREWARM_READY")
            }
        }

        @JavascriptInterface
        fun closeDrawer() {
            eventListener?.invoke("lmcpWorkspaceClose", "")
        }

        @JavascriptInterface
        fun citeFile(filePath: String) {
            if (filePath.isNotBlank()) {
                eventListener?.invoke("lmcpWorkspaceCiteFile", filePath)
            }
        }

        @JavascriptInterface
        fun openSubagent(sessionId: String) {
            if (sessionId.isNotBlank()) {
                eventListener?.invoke("lmcpWorkspaceOpenSubagent", sessionId)
            }
        }

        @JavascriptInterface
        fun request(reqId: String, method: String, pathWithQuery: String, bodyJson: String) {
            if (reqId.isBlank()) return
            val origin = trustedOrigin
            if (origin.isBlank()) {
                replyBridge(reqId, false, 0, "", "ERR_NO_DEVICE")
                return
            }
            if (!isAllowedWorkspaceApiPath(pathWithQuery)) {
                replyBridge(reqId, false, 403, "", "ERR_BLOCKED_PATH")
                return
            }
            val fullUrl = "$origin$pathWithQuery"
            if (!isSameOriginExact(fullUrl, origin)) {
                replyBridge(reqId, false, 403, "", "ERR_CROSS_ORIGIN")
                return
            }
            val cleanMethod = method.trim().uppercase().let { if (it == "POST") "POST" else "GET" }
            val tok = bearerToken
            val peerTok = peerToken
            val devId = targetDeviceId

            ioExecutor.execute {
                var conn: HttpURLConnection? = null
                try {
                    val uri = Uri.parse(fullUrl)
                    conn = (URL(uri.toString()).openConnection() as HttpURLConnection).apply {
                        requestMethod = cleanMethod
                        connectTimeout = 10_000
                        readTimeout = 20_000
                        instanceFollowRedirects = false
                        setRequestProperty("X-LocalMCP-Client", "mobile-rn")
                        if (tok.isNotEmpty()) setRequestProperty("Authorization", "Bearer $tok")
                        if (peerTok.isNotEmpty()) setRequestProperty("x-peer-token", peerTok)
                        if (devId.isNotEmpty()) setRequestProperty("X-LocalMCP-Device", devId)
                        if (cleanMethod == "POST") {
                            doOutput = true
                            setRequestProperty("Content-Type", "application/json; charset=utf-8")
                            val payloadBytes = bodyJson.ifEmpty { "{}" }.toByteArray(StandardCharsets.UTF_8)
                            BufferedOutputStream(outputStream).use { bos ->
                                bos.write(payloadBytes)
                                bos.flush()
                            }
                        }
                    }
                    val status = conn.responseCode
                    val stream = if (status in 200..299) conn.inputStream else conn.errorStream
                    val text = if (stream != null) {
                        val buf = ByteArray(8192)
                        val out = ByteArrayOutputStream()
                        var total = 0
                        while (true) {
                            val n = stream.read(buf)
                            if (n <= 0) break
                            total += n
                            if (total > MAX_RESPONSE_BYTES) break
                            out.write(buf, 0, n)
                        }
                        stream.close()
                        String(out.toByteArray(), StandardCharsets.UTF_8)
                    } else {
                        ""
                    }
                    val ok = status in 200..299
                    replyBridge(reqId, ok, status, text, if (ok) "" else "ERR_HTTP")
                } catch (_: Exception) {
                    replyBridge(reqId, false, 0, "", "ERR_NETWORK")
                } finally {
                    conn?.disconnect()
                }
            }
        }
    }
}
