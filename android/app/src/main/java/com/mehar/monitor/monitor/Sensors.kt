package com.mehar.monitor.monitor

import android.annotation.SuppressLint
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.BatteryManager
import android.os.Build
import android.os.Looper
import androidx.core.content.ContextCompat

data class BatteryNow(val level: Int, val charging: Boolean, val temp: Double?, val health: String?)

/** Reports the battery only when the percentage or the charger changes. */
class BatteryWatch(private val c: Context, private val onChange: (BatteryNow) -> Unit) {
    var last: BatteryNow? = null; private set
    private val r = object : BroadcastReceiver() { override fun onReceive(context: Context, i: Intent) { val n = read(i) ?: return; val o = last; last = n; if (o?.level != n.level || o.charging != n.charging) onChange(n) } }
    fun start() { ContextCompat.registerReceiver(c, r, IntentFilter(Intent.ACTION_BATTERY_CHANGED), ContextCompat.RECEIVER_NOT_EXPORTED)?.let { last = read(it) } }
    fun stop() = c.unregisterReceiver(r)
    private fun read(i: Intent): BatteryNow? {
        val level = i.getIntExtra(BatteryManager.EXTRA_LEVEL, -1); val scale = i.getIntExtra(BatteryManager.EXTRA_SCALE, -1); if (level < 0 || scale <= 0) return null
        val temp = i.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, Int.MIN_VALUE)
        return BatteryNow(level * 100 / scale, i.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) != 0, if (temp == Int.MIN_VALUE || temp == 0) null else temp / 10.0, when (i.getIntExtra(BatteryManager.EXTRA_HEALTH, 0)) {
            BatteryManager.BATTERY_HEALTH_GOOD -> "Good"; BatteryManager.BATTERY_HEALTH_OVERHEAT -> "Too hot"; BatteryManager.BATTERY_HEALTH_DEAD -> "Dead"
            BatteryManager.BATTERY_HEALTH_OVER_VOLTAGE -> "Over voltage"; BatteryManager.BATTERY_HEALTH_COLD -> "Cold"; BatteryManager.BATTERY_HEALTH_UNSPECIFIED_FAILURE -> "Failure"; else -> null
        })
    }
}

fun networkName(c: Context): String {
    val cm = c.getSystemService(ConnectivityManager::class.java); val n = cm.getNetworkCapabilities(cm.activeNetwork) ?: return "none"
    return when { n.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "wifi"; n.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "mobile"; n.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> "ethernet"; else -> "other" }
}

/** Uses Android's own location service, so Google Play services are not needed. The caller checks the permission. */
@SuppressLint("MissingPermission")
class LocationWatch(c: Context, private val onPlace: (Location) -> Unit) {
    private val lm = c.getSystemService(LocationManager::class.java)
    private var every = 0; private var best: Location? = null
    private val listener = object : LocationListener {
        override fun onLocationChanged(l: Location) {
            val b = best
            // Ignore a much rougher fix that arrives right after a good one.
            if (b != null && l.time - b.time < every * 500L && l.accuracy > b.accuracy * 2) return
            best = l; onPlace(l)
        }
        override fun onProviderEnabled(provider: String) {}
        override fun onProviderDisabled(provider: String) {}
        @Deprecated("Needed below Android 10") override fun onStatusChanged(provider: String?, status: Int, extras: android.os.Bundle?) {}
    }
    private fun providers(): List<String> {
        val all = lm.allProviders
        if (Build.VERSION.SDK_INT >= 31 && LocationManager.FUSED_PROVIDER in all) return listOf(LocationManager.FUSED_PROVIDER)
        return listOf(LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER).filter { it in all }
    }
    fun start(seconds: Int) { if (every == seconds) return; stop(); every = seconds; try { providers().forEach { lm.requestLocationUpdates(it, seconds * 1000L, 0f, listener, Looper.getMainLooper()) } } catch (_: SecurityException) { every = 0 } }
    fun once() { try { providers().forEach { @Suppress("DEPRECATION") lm.requestSingleUpdate(it, listener, Looper.getMainLooper()) } } catch (_: Exception) {} }
    fun stop() { every = 0; lm.removeUpdates(listener) }
}
