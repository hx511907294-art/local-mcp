package net.localmcp.mobile

import android.app.AlarmManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import net.localmcp.mobile.phone.BridgeService

class KeepAliveService : Service() {
    private lateinit var notificationHelper: NotificationHelper
    private var wakeLock: PowerManager.WakeLock? = null
    private var wifiLock: WifiManager.WifiLock? = null
    private var lastStatusText: String = ""
    private val mainHandler = Handler(Looper.getMainLooper())
    private val pauseListener = BridgeService.PauseListener { paused ->
        if (isRunning) {
            mainHandler.post {
                if (isRunning) {
                    refreshNotification(paused)
                }
            }
        }
    }
    @Volatile
    private var explicitStop: Boolean = false

    override fun onCreate() {
        super.onCreate()
        notificationHelper = NotificationHelper(this).also { it.ensureChannels() }
        BridgeService.addPauseListener(pauseListener)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_TOGGLE_PAUSE -> {
                val nextPaused = !BridgeService.isStandaloneNodePaused(this)
                BridgeService.setStandaloneNodePaused(this, nextPaused)
                refreshNotification(nextPaused)
                return if (BridgeService.isStandaloneNodeEnabled(this)) START_STICKY else START_NOT_STICKY
            }
            ACTION_STOP -> {
                explicitStop = true
                BridgeService.stopStandaloneNode(this, true)
                releaseLocks()
                stopForegroundCompat()
                stopSelf()
                return START_NOT_STICKY
            }
            ACTION_EXIT -> {
                explicitStop = true
                isRunning = false
                BridgeService.stopStandaloneNode(this, true)
                releaseLocks()
                stopForegroundCompat()
                onExitRequestedListener?.invoke()
                stopSelf()
                return START_NOT_STICKY
            }
        }

        explicitStop = false
        val statusText = intent?.getStringExtra(EXTRA_STATUS_TEXT)?.trim().orEmpty()
        lastStatusText = statusText
        val nodeMode = intent?.getStringExtra(EXTRA_NODE_TUNNEL_MODE)?.trim().orEmpty()
        val startNode = intent?.getBooleanExtra(EXTRA_START_NODE, false) == true ||
            BridgeService.isStandaloneNodeEnabled(this)

        val notification = notificationHelper.buildKeepAliveNotification(
            statusText,
            BridgeService.isStandaloneNodePaused(this)
        )
        try {
            // Use SPECIAL_USE on Android 14+ to avoid the 6-hour DATA_SYNC FGS timeout on Android 15.
            val serviceType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
            } else {
                0
            }
            ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, serviceType)
            isRunning = true
        } catch (_: Exception) {
            try {
                val fallbackType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING
                } else {
                    0
                }
                ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, fallbackType)
                isRunning = true
            } catch (_: Exception) {
                isRunning = false
                stopSelf()
                return START_NOT_STICKY
            }
        }

        if (startNode) {
            acquireLocks()
            BridgeService.startStandaloneNode(this, nodeMode)
            return START_STICKY
        }

        releaseLocks()
        return START_NOT_STICKY
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        if (!explicitStop && BridgeService.isStandaloneNodeEnabled(this)) {
            scheduleRestartNudge()
            super.onTaskRemoved(rootIntent)
            return
        }
        isRunning = false
        releaseLocks()
        stopForegroundCompat()
        stopSelf()
        super.onTaskRemoved(rootIntent)
    }

    override fun onDestroy() {
        isRunning = false
        BridgeService.removePauseListener(pauseListener)
        mainHandler.removeCallbacksAndMessages(null)
        if (explicitStop) {
            BridgeService.stopStandaloneNode(this, false)
        }
        releaseLocks()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun acquireLocks() {
        try {
            if (wakeLock == null) {
                val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager
                wakeLock = pm?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "LocalMCP:NodeKeepAlive")?.apply {
                    setReferenceCounted(false)
                }
            }
            if (wakeLock?.isHeld == false) {
                wakeLock?.acquire()
            }
        } catch (_: Exception) {
        }

        try {
            if (wifiLock == null) {
                val wm = applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
                val mode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    WifiManager.WIFI_MODE_FULL_LOW_LATENCY
                } else {
                    @Suppress("DEPRECATION")
                    WifiManager.WIFI_MODE_FULL_HIGH_PERF
                }
                wifiLock = wm?.createWifiLock(mode, "LocalMCP:NodeWifiKeepAlive")?.apply {
                    setReferenceCounted(false)
                }
            }
            if (wifiLock?.isHeld == false) {
                wifiLock?.acquire()
            }
        } catch (_: Exception) {
        }
    }

    private fun releaseLocks() {
        try {
            if (wakeLock?.isHeld == true) {
                wakeLock?.release()
            }
        } catch (_: Exception) {
        }
        try {
            if (wifiLock?.isHeld == true) {
                wifiLock?.release()
            }
        } catch (_: Exception) {
        }
    }

    private fun scheduleRestartNudge() {
        try {
            val restartIntent = Intent(applicationContext, KeepAliveService::class.java).apply {
                action = ACTION_START
                putExtra(EXTRA_START_NODE, true)
            }
            val flags = PendingIntent.FLAG_ONE_SHOT or PendingIntent.FLAG_IMMUTABLE
            val pi = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                PendingIntent.getForegroundService(applicationContext, 9003, restartIntent, flags)
            } else {
                PendingIntent.getService(applicationContext, 9003, restartIntent, flags)
            }
            val am = getSystemService(Context.ALARM_SERVICE) as? AlarmManager
            am?.set(AlarmManager.ELAPSED_REALTIME, SystemClock.elapsedRealtime() + 1500L, pi)
        } catch (_: Exception) {
        }
    }

    private fun refreshNotification(paused: Boolean) {
        if (!::notificationHelper.isInitialized) return
        try {
            val notification = notificationHelper.buildKeepAliveNotification(lastStatusText, paused)
            NotificationManagerCompat.from(this).notify(NOTIFICATION_ID, notification)
        } catch (_: SecurityException) {
        } catch (_: IllegalStateException) {
        }
    }

    private fun stopForegroundCompat() {
        isRunning = false
        try {
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        } catch (_: Exception) {
        }
    }

    companion object {
        const val ACTION_START = "net.localmcp.mobile.action.KEEP_ALIVE_START"
        const val ACTION_TOGGLE_PAUSE = "net.localmcp.mobile.action.KEEP_ALIVE_TOGGLE_PAUSE"
        const val ACTION_STOP = "net.localmcp.mobile.action.KEEP_ALIVE_STOP"
        const val ACTION_EXIT = "net.localmcp.mobile.action.KEEP_ALIVE_EXIT"
        const val EXTRA_STATUS_TEXT = "status_text"
        const val EXTRA_START_NODE = "start_node"
        const val EXTRA_NODE_TUNNEL_MODE = "node_tunnel_mode"
        const val NOTIFICATION_ID = 9001

        @Volatile
        var isRunning: Boolean = false
            private set

        @Volatile
        var onExitRequestedListener: (() -> Unit)? = null

        fun start(context: Context, statusText: String = "", startNode: Boolean = false, tunnelMode: String = "") {
            val appCtx = context.applicationContext
            val intent = Intent(appCtx, KeepAliveService::class.java).apply {
                action = ACTION_START
                if (statusText.isNotBlank()) {
                    putExtra(EXTRA_STATUS_TEXT, statusText)
                }
                if (startNode) {
                    putExtra(EXTRA_START_NODE, true)
                }
                if (tunnelMode.isNotBlank()) {
                    putExtra(EXTRA_NODE_TUNNEL_MODE, tunnelMode)
                }
            }
            try {
                ContextCompat.startForegroundService(appCtx, intent)
            } catch (_: Exception) {
            }
        }

        fun stop(context: Context) {
            val appCtx = context.applicationContext
            if (!isRunning) return
            val intent = Intent(appCtx, KeepAliveService::class.java).apply {
                action = ACTION_STOP
            }
            try {
                appCtx.startService(intent)
            } catch (_: Exception) {
                try {
                    appCtx.stopService(Intent(appCtx, KeepAliveService::class.java))
                } catch (_: Exception) {
                }
            }
        }
    }
}
