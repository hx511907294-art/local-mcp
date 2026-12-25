package net.localmcp.mobile

import android.content.Context
import android.widget.FrameLayout
import com.facebook.react.uimanager.SimpleViewManager
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.uimanager.annotations.ReactProp

/**
 * Custom container forcing Fabric/Yoga to measure and lay out the dynamically
 * re-parented prewarmed WebView (otherwise Fabric leaves asynchronously added
 * Android child views at 0x0).
 */
class WorkspaceHostContainer(context: Context) : FrameLayout(context) {
    private val measureAndLayout = Runnable {
        if (width > 0 && height > 0) {
            LmcpWorkspaceHost.layoutAttachedChild(this)
        }
    }

    override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
        super.onLayout(changed, left, top, right, bottom)
        LmcpWorkspaceHost.layoutAttachedChild(this)
    }

    override fun requestLayout() {
        super.requestLayout()
        removeCallbacks(measureAndLayout)
        post(measureAndLayout)
    }
}

class LmcpWorkspaceViewManager : SimpleViewManager<WorkspaceHostContainer>() {
    override fun getName(): String = "LmcpWorkspaceNativeView"

    override fun createViewInstance(reactContext: ThemedReactContext): WorkspaceHostContainer {
        return WorkspaceHostContainer(reactContext).apply {
            LmcpWorkspaceHost.attachToContainer(this)
        }
    }

    override fun onDropViewInstance(view: WorkspaceHostContainer) {
        LmcpWorkspaceHost.detachFromContainer(view)
        super.onDropViewInstance(view)
    }

    @ReactProp(name = "active")
    fun setActive(view: WorkspaceHostContainer, active: Boolean) {
        if (active) {
            LmcpWorkspaceHost.attachToContainer(view)
        }
    }
}
