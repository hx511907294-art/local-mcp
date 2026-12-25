package net.localmcp.mobile

import android.net.Uri
import android.view.ViewGroup
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.BaseDataSource
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSpec
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.ui.PlayerView
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.LifecycleEventListener
import com.facebook.react.bridge.ReactContext
import com.facebook.react.uimanager.SimpleViewManager
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.uimanager.annotations.ReactProp
import com.facebook.react.uimanager.events.RCTEventEmitter
import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL

/**
 * Strict HTTP data source disabling all 3xx redirects (including https -> https)
 * so Authorization / x-peer-token / X-LocalMCP-Device headers can never leak cross-origin.
 */
@OptIn(UnstableApi::class)
private class SameOriginNoRedirectDataSource(
    private val trustedOrigin: String,
    private val bearerToken: String,
    private val peerToken: String,
    private val deviceId: String,
) : BaseDataSource(true) {
    private var connection: HttpURLConnection? = null
    private var inputStream: InputStream? = null
    private var dataSpec: DataSpec? = null
    private var bytesRemaining: Long = C.LENGTH_UNSET.toLong()
    private var opened = false

    override fun open(dataSpec: DataSpec): Long {
        this.dataSpec = dataSpec
        val uri = dataSpec.uri
        val scheme = uri.scheme?.lowercase().orEmpty()
        if (scheme != "http" && scheme != "https") {
            throw IOException("Unsupported video URL scheme")
        }
        val rawUrl = uri.toString()
        if (!LmcpWorkspaceHost.isSafeHttpUrlWithConsistentAuthority(rawUrl)) {
            throw IOException("Blocked video URL")
        }
        val allowAuth = LmcpWorkspaceHost.isSameOriginExact(rawUrl, trustedOrigin)
        transferInitializing(dataSpec)
        val conn = (URL(rawUrl).openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            connectTimeout = 10_000
            readTimeout = 20_000
            instanceFollowRedirects = false
            setRequestProperty("X-LocalMCP-Client", "mobile-rn")
            if (allowAuth) {
                if (bearerToken.isNotBlank()) setRequestProperty("Authorization", "Bearer $bearerToken")
                if (peerToken.isNotBlank()) setRequestProperty("x-peer-token", peerToken)
                if (deviceId.isNotBlank()) setRequestProperty("X-LocalMCP-Device", deviceId)
            }
            if (dataSpec.position > 0) {
                val endPart = if (dataSpec.length != C.LENGTH_UNSET.toLong()) {
                    (dataSpec.position + dataSpec.length - 1).toString()
                } else {
                    ""
                }
                setRequestProperty("Range", "bytes=${dataSpec.position}-$endPart")
            }
        }
        connection = conn
        val code = conn.responseCode
        if (code in 300..399) {
            closeConnection()
            throw IOException("Video redirect blocked")
        }
        if (code !in 200..299) {
            closeConnection()
            throw IOException("HTTP $code")
        }
        inputStream = conn.inputStream
        val contentLength = conn.contentLengthLong
        bytesRemaining = if (dataSpec.length != C.LENGTH_UNSET.toLong()) {
            dataSpec.length
        } else if (contentLength >= 0) {
            contentLength
        } else {
            C.LENGTH_UNSET.toLong()
        }
        opened = true
        transferStarted(dataSpec)
        return bytesRemaining
    }

    override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
        if (length == 0) return 0
        if (bytesRemaining == 0L) return C.RESULT_END_OF_INPUT
        val readLen = if (bytesRemaining != C.LENGTH_UNSET.toLong()) {
            minOf(bytesRemaining, length.toLong()).toInt()
        } else {
            length
        }
        val stream = inputStream ?: return C.RESULT_END_OF_INPUT
        val bytesRead = stream.read(buffer, offset, readLen)
        if (bytesRead == -1) return C.RESULT_END_OF_INPUT
        if (bytesRemaining != C.LENGTH_UNSET.toLong()) {
            bytesRemaining -= bytesRead
        }
        bytesTransferred(bytesRead)
        return bytesRead
    }

    override fun getUri(): Uri? = dataSpec?.uri

    override fun close() {
        try {
            inputStream?.close()
        } catch (_: IOException) {
        } finally {
            inputStream = null
            closeConnection()
            if (opened) {
                opened = false
                transferEnded()
            }
        }
    }

    private fun closeConnection() {
        connection?.disconnect()
        connection = null
    }
}

class LmcpVideoContainer(private val themedContext: ThemedReactContext) : PlayerView(themedContext), LifecycleEventListener {
    var sourceUri: String = ""
    var trustedOrigin: String = ""
    var bearerToken: String = ""
    var peerToken: String = ""
    var deviceId: String = ""
    var paused: Boolean = false
    var muted: Boolean = false
    var playbackRate: Float = 1f
    var reloadSeq: Int = 0
    private var loadedKey: String = ""
    private var listenerAttached = false

    init {
        themedContext.addLifecycleEventListener(this)
        listenerAttached = true
    }

    @OptIn(UnstableApi::class)
    fun reloadIfNeeded() {
        val clean = sourceUri.trim()
        if (clean.isEmpty()) return
        val allowAuth = LmcpWorkspaceHost.isSameOriginExact(clean, trustedOrigin)
        val key = "$clean|$allowAuth|${if (allowAuth) bearerToken.hashCode() else 0}|${if (allowAuth) peerToken.hashCode() else 0}|$deviceId|$reloadSeq"
        if (key == loadedKey && player != null) {
            player?.playWhenReady = !paused
            player?.volume = if (muted) 0f else 1f
            player?.playbackParameters = PlaybackParameters(playbackRate.coerceIn(0.5f, 3f))
            return
        }
        releasePlayer()
        val factory = DataSource.Factory {
            SameOriginNoRedirectDataSource(
                trustedOrigin = trustedOrigin,
                bearerToken = if (allowAuth) bearerToken else "",
                peerToken = if (allowAuth) peerToken else "",
                deviceId = if (allowAuth) deviceId else "",
            )
        }
        val exo = ExoPlayer.Builder(context)
            .setMediaSourceFactory(DefaultMediaSourceFactory(factory))
            .build()
            .apply {
                addListener(object : Player.Listener {
                    override fun onPlayerError(error: PlaybackException) {
                        emitError(error.message ?: "ERR_PLAYBACK")
                    }
                })
                setMediaItem(MediaItem.fromUri(Uri.parse(clean)))
                volume = if (muted) 0f else 1f
                playbackParameters = PlaybackParameters(playbackRate.coerceIn(0.5f, 3f))
                playWhenReady = !paused
                prepare()
            }
        player = exo
        loadedKey = key
    }

    private fun emitError(message: String) {
        val reactCtx = themedContext as? ReactContext ?: return
        val map = Arguments.createMap().apply {
            putString("message", message)
        }
        runCatching {
            reactCtx.getJSModule(RCTEventEmitter::class.java)
                .receiveEvent(id, "topVideoError", map)
        }
    }

    override fun onDetachedFromWindow() {
        releasePlayer()
        super.onDetachedFromWindow()
    }

    override fun onHostResume() {
        if (!paused) player?.playWhenReady = true
    }

    override fun onHostPause() {
        player?.playWhenReady = false
    }

    override fun onHostDestroy() {
        releasePlayer()
    }

    fun cleanup() {
        if (listenerAttached) {
            themedContext.removeLifecycleEventListener(this)
            listenerAttached = false
        }
        releasePlayer()
    }

    fun releasePlayer() {
        player?.release()
        player = null
        loadedKey = ""
    }
}

class LmcpVideoViewManager : SimpleViewManager<LmcpVideoContainer>() {
    override fun getName(): String = "LmcpVideoNativeView"

    override fun createViewInstance(reactContext: ThemedReactContext): LmcpVideoContainer {
        return LmcpVideoContainer(reactContext).apply {
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            )
            useController = true
        }
    }

    override fun getExportedCustomDirectEventTypeConstants(): Map<String, Any> {
        return mapOf(
            "topVideoError" to mapOf("registrationName" to "onVideoError"),
        )
    }

    override fun onAfterUpdateTransaction(view: LmcpVideoContainer) {
        super.onAfterUpdateTransaction(view)
        view.reloadIfNeeded()
    }

    override fun onDropViewInstance(view: LmcpVideoContainer) {
        view.cleanup()
        super.onDropViewInstance(view)
    }

    @ReactProp(name = "sourceUri")
    fun setSourceUri(view: LmcpVideoContainer, value: String?) {
        view.sourceUri = value.orEmpty()
    }

    @ReactProp(name = "trustedOrigin")
    fun setTrustedOrigin(view: LmcpVideoContainer, value: String?) {
        view.trustedOrigin = value.orEmpty()
    }

    @ReactProp(name = "bearerToken")
    fun setBearerToken(view: LmcpVideoContainer, value: String?) {
        view.bearerToken = value.orEmpty()
    }

    @ReactProp(name = "peerToken")
    fun setPeerToken(view: LmcpVideoContainer, value: String?) {
        view.peerToken = value.orEmpty()
    }

    @ReactProp(name = "deviceId")
    fun setDeviceId(view: LmcpVideoContainer, value: String?) {
        view.deviceId = value.orEmpty()
    }

    @ReactProp(name = "paused")
    fun setPaused(view: LmcpVideoContainer, value: Boolean) {
        view.paused = value
    }

    @ReactProp(name = "muted")
    fun setMuted(view: LmcpVideoContainer, value: Boolean) {
        view.muted = value
    }

    @ReactProp(name = "playbackRate")
    fun setPlaybackRate(view: LmcpVideoContainer, value: Float) {
        view.playbackRate = value
    }

    @ReactProp(name = "reloadSeq")
    fun setReloadSeq(view: LmcpVideoContainer, value: Int) {
        view.reloadSeq = value
    }
}
