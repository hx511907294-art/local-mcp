package net.localmcp.mobile

import android.net.Uri
import android.view.ViewGroup
import androidx.annotation.OptIn
import androidx.media3.common.MediaItem
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.ui.PlayerView
import com.facebook.react.uimanager.SimpleViewManager
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.uimanager.annotations.ReactProp

class LmcpVideoContainer(context: ThemedReactContext) : PlayerView(context) {
    var sourceUri: String = ""
    var trustedOrigin: String = ""
    var bearerToken: String = ""
    var peerToken: String = ""
    var deviceId: String = ""
    var paused: Boolean = false
    var muted: Boolean = false
    private var loadedKey: String = ""

    @OptIn(UnstableApi::class)
    fun reloadIfNeeded() {
        val clean = sourceUri.trim()
        if (clean.isEmpty()) return
        val allowAuth = LmcpWorkspaceHost.isSameOriginExact(clean, trustedOrigin)
        val key = "$clean|$allowAuth|${if (allowAuth) bearerToken.hashCode() else 0}|$deviceId"
        if (key == loadedKey && player != null) {
            player?.playWhenReady = !paused
            player?.volume = if (muted) 0f else 1f
            return
        }
        releasePlayer()
        val headers = HashMap<String, String>()
        if (allowAuth) {
            if (bearerToken.isNotBlank()) headers["Authorization"] = "Bearer $bearerToken"
            if (peerToken.isNotBlank()) headers["x-peer-token"] = peerToken
            if (deviceId.isNotBlank()) headers["X-LocalMCP-Device"] = deviceId
        }
        val dataSourceFactory = DefaultHttpDataSource.Factory()
            .setAllowCrossProtocolRedirects(false)
            .setDefaultRequestProperties(headers)
        val exo = ExoPlayer.Builder(context)
            .setMediaSourceFactory(DefaultMediaSourceFactory(dataSourceFactory))
            .build()
            .apply {
                setMediaItem(MediaItem.fromUri(Uri.parse(clean)))
                volume = if (muted) 0f else 1f
                playWhenReady = !paused
                prepare()
            }
        player = exo
        loadedKey = key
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

    override fun onAfterUpdateTransaction(view: LmcpVideoContainer) {
        super.onAfterUpdateTransaction(view)
        view.reloadIfNeeded()
    }

    override fun onDropViewInstance(view: LmcpVideoContainer) {
        view.releasePlayer()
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
}
