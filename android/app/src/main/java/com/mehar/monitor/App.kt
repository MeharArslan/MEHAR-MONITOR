package com.mehar.monitor

import android.app.Application
import android.content.Context
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import com.mehar.monitor.data.Live
import com.mehar.monitor.data.MonitorDb
import com.mehar.monitor.data.Net
import com.mehar.monitor.data.Role
import com.mehar.monitor.data.Store
import com.mehar.monitor.monitor.MonitorService
import com.mehar.monitor.monitor.Notices
import com.mehar.monitor.parent.AlertWorker
import com.mehar.monitor.parent.ParentRepo
import com.mehar.monitor.rtc.Rtc
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.collect
import kotlinx.coroutines.launch

/** Everything the app shares. Built once, by hand: small enough not to need a DI library. */
class App : Application() {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    lateinit var store: Store; private set
    lateinit var db: MonitorDb; private set
    lateinit var net: Net; private set
    lateinit var live: Live; private set
    lateinit var notices: Notices; private set
    lateinit var repo: ParentRepo; private set
    val rtc by lazy { Rtc(this) }

    override fun onCreate() {
        super.onCreate()
        val prev = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { t, e ->
            try { val sw = java.io.StringWriter(); e.printStackTrace(java.io.PrintWriter(sw)); filesDir.resolve("last_crash.txt").writeText("${java.util.Date()}\nrole=${store.role.value} v1\n\n$sw") } catch (_: Throwable) {}
            prev?.uncaughtException(t, e)
        }
        store = Store(this); db = MonitorDb.open(this); notices = Notices(this)
        net = Net(store) { scope.launch { signedOut() } }
        live = Live(this, net, store, scope); repo = ParentRepo(this)
        org.osmdroid.config.Configuration.getInstance().apply { userAgentValue = packageName; osmdroidBasePath = filesDir.resolve("osm"); osmdroidTileCache = cacheDir.resolve("tiles") }
        scope.launch { store.role.collect { if (it == Role.PARENT) AlertWorker.start(this@App) else AlertWorker.stop(this@App); if (it == Role.DEVICE) com.mehar.monitor.monitor.KeepAliveWorker.start(this@App) else com.mehar.monitor.monitor.KeepAliveWorker.stop(this@App) } }
        // The parent's connection lives only while the app is on screen.
        ProcessLifecycleOwner.get().lifecycle.addObserver(object : DefaultLifecycleObserver {
            override fun onStart(owner: LifecycleOwner) { if (store.role.value == Role.PARENT) repo.open() }
            override fun onStop(owner: LifecycleOwner) { repo.close() }
        })
    }

    /** Called after logout, unlink, or when the server no longer accepts this phone. */
    suspend fun signedOut() {
        val was = store.role.value; if (was == Role.NONE) return
        store.signOut(); repo.close(); MonitorService.stop(this); notices.clearAll()
        db.dao().clearDevices(); db.dao().clearPlaces()
    }
}
val Context.app: App get() = applicationContext as App
