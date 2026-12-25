package net.localmcp.mobile

import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.view.WindowManager
import androidx.core.view.WindowCompat
import com.facebook.react.ReactActivity
import com.facebook.react.ReactActivityDelegate
import com.facebook.react.defaults.DefaultReactActivityDelegate
import net.localmcp.mobile.phone.BridgeService

class MainActivity : ReactActivity() {

    override fun getMainComponentName(): String = "LocalMCP"

    override fun createReactActivityDelegate(): ReactActivityDelegate =
        DefaultReactActivityDelegate(this, mainComponentName)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        WindowCompat.setDecorFitsSystemWindows(window, false)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            val lp = window.attributes
            lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
            window.attributes = lp
        }
        requestHighestRefreshRate()
        val savedCamPath = savedInstanceState?.getString(STATE_PENDING_CAMERA_PATH).orEmpty()
        if (savedCamPath.isNotEmpty()) {
            LmcpNativeModule.restorePendingCameraPath(savedCamPath)
        }
        LmcpNativeModule.captureLaunchIntent(applicationContext, intent, deliverLive = false)
        NotificationHelper(applicationContext).ensureChannels()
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
        val camPath = LmcpNativeModule.getPendingCameraPath()
        if (camPath.isNotEmpty()) {
            outState.putString(STATE_PENDING_CAMERA_PATH, camPath)
        }
        super.onSaveInstanceState(outState)
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<String>, grantResults: IntArray) {
        if (LmcpNativeModule.handlePermissionResult(requestCode, grantResults)) {
            return
        }
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
    }

    override fun onResume() {
        super.onResume()
        requestHighestRefreshRate()
        LmcpNativeModule.onHostActivityResumed(this)
    }

    override fun onPause() {
        LmcpNativeModule.onHostActivityPaused()
        super.onPause()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        LmcpNativeModule.captureLaunchIntent(applicationContext, intent, deliverLive = true)
    }

    override fun onDestroy() {
        KeepAliveService.onExitRequestedListener = null
        LmcpNativeModule.onHostActivityDestroyed()
        super.onDestroy()
    }

    /**
     * Request the highest supported physical display refresh rate (90/120/144Hz)
     * so Fabric renders smoothly on high-refresh panels.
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

    companion object {
        const val EXTRA_SESSION_ID = "localmcp.extra.session_id"
        private const val STATE_PENDING_CAMERA_PATH = "lmcp_rn_pending_camera_path"
    }
}
