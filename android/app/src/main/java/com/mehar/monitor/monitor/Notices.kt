package com.mehar.monitor.monitor

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.mehar.monitor.MainActivity
import com.mehar.monitor.R
import com.mehar.monitor.data.Notice

/** Every notification the app shows, on both roles. */
class Notices(private val c: Context) {
    private val nm = c.getSystemService(NotificationManager::class.java)

    init {
        nm.createNotificationChannels(listOf(
            NotificationChannel(LINK, "Monitoring is on", NotificationManager.IMPORTANCE_LOW).apply { description = "Always visible while this phone is linked and monitoring is on." },
            NotificationChannel(LIVE, "Camera or microphone is live", NotificationManager.IMPORTANCE_HIGH).apply { description = "Shown the moment a parent opens the camera or microphone." },
            NotificationChannel(SESSIONS, "Sessions", NotificationManager.IMPORTANCE_DEFAULT), NotificationChannel(PRESENCE, "Online and offline", NotificationManager.IMPORTANCE_LOW),
            NotificationChannel(BATTERY, "Battery", NotificationManager.IMPORTANCE_DEFAULT), NotificationChannel(SECURITY, "Linking and security", NotificationManager.IMPORTANCE_HIGH),
        ))
    }

    private fun open(tab: String? = null): PendingIntent = PendingIntent.getActivity(c, tab.hashCode(), Intent(c, MainActivity::class.java).putExtra("tab", tab).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    private fun action(what: String): PendingIntent = PendingIntent.getService(c, what.hashCode(), Intent(c, MonitorService::class.java).setAction(what), PendingIntent.FLAG_IMMUTABLE)
    private fun base(channel: String) = NotificationCompat.Builder(c, channel).setSmallIcon(R.drawable.ic_notice).setColor(0xFF0B7F62.toInt())

    fun link(ready: Boolean, connected: Boolean): Notification = base(LINK).setOngoing(true).setOnlyAlertOnce(true).setContentIntent(open())
        .setContentTitle(if (ready) "Monitoring is on" else "Tap to finish turning on monitoring")
        .setContentText(when { !ready -> "Android needs this tap before the camera or microphone can be used."; !connected -> "Waiting for the internet."; else -> "Your parent can see what you allowed." })
        .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE).addAction(0, "Turn off", action(MonitorService.OFF)).build()

    fun live(kind: String, parent: String) = show(ID_LIVE, base(LIVE).setOngoing(true).setContentIntent(open()).setCategory(NotificationCompat.CATEGORY_CALL).setPriority(NotificationCompat.PRIORITY_HIGH)
        .setContentTitle(if (kind == "camera") "Your camera is live" else "Your microphone is live").setContentText("$parent is ${if (kind == "camera") "watching" else "listening"} now.")
        .setUsesChronometer(true).setWhen(System.currentTimeMillis()).addAction(0, "Stop now", action(MonitorService.STOP_SESSION)).build())
    fun liveOver() = nm.cancel(ID_LIVE)

    fun wanted(kind: String) = show(ID_WANTED, base(LIVE).setAutoCancel(true).setContentIntent(open()).setPriority(NotificationCompat.PRIORITY_HIGH)
        .setContentTitle("Your parent wants to open the ${if (kind == "camera") "camera" else "microphone"}").setContentText("Tap to allow it. If you do nothing, it stays off.").build())
    fun info(title: String, text: String) = show(ID_INFO, base(SECURITY).setAutoCancel(true).setContentIntent(open()).setContentTitle(title).setContentText(text).build())

    fun alert(n: Notice) = show(1000 + (n.id % 100_000).toInt(), base(when (n.type) {
        "online", "offline" -> PRESENCE; "low_battery" -> BATTERY; "paired", "unlinked", "security", "location_sharing" -> SECURITY; else -> SESSIONS
    }).setAutoCancel(true).setContentIntent(open("alerts")).setContentTitle(n.title).setContentText(n.body).build())

    val enabled get() = NotificationManagerCompat.from(c).areNotificationsEnabled()
    fun clearAll() = nm.cancelAll()
    private fun show(id: Int, n: Notification) {
        if (Build.VERSION.SDK_INT >= 33 && ContextCompat.checkSelfPermission(c, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return
        nm.notify(id, n)
    }

    companion object {
        const val LINK = "link"; const val LIVE = "live"; const val SESSIONS = "sessions"; const val PRESENCE = "presence"; const val BATTERY = "battery"; const val SECURITY = "security"
        const val ID_LINK = 1; const val ID_LIVE = 2; const val ID_WANTED = 3; const val ID_INFO = 4
    }
}
