package com.mehar.monitor

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.mehar.monitor.data.Role
import com.mehar.monitor.device.DeviceApp
import com.mehar.monitor.monitor.MonitorService
import com.mehar.monitor.parent.ParentApp
import com.mehar.monitor.ui.MonitorTheme
import com.mehar.monitor.ui.Welcome
import kotlinx.coroutines.flow.MutableStateFlow

class MainActivity : ComponentActivity() {
    /** The tab a tapped notification asks for. */
    private val tab = MutableStateFlow<String?>(null)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState); enableEdgeToEdge(); if (savedInstanceState == null) tab.value = intent.getStringExtra("tab")
        setContent {
            val role by app.store.role.collectAsStateWithLifecycle(); val theme by app.store.theme.collectAsStateWithLifecycle()
            MonitorTheme(theme) { Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) { when (role) { Role.NONE -> Welcome(); Role.PARENT -> ParentApp(tab); Role.DEVICE -> DeviceApp() } } }
        }
    }
    override fun onNewIntent(intent: Intent) { super.onNewIntent(intent); tab.value = intent.getStringExtra("tab") }
    /** The app is on screen now, which is when Android accepts camera and microphone for the monitoring service. */
    override fun onResume() { super.onResume(); if (app.store.role.value == Role.DEVICE && app.store.monitoringOn) MonitorService.start(this, visible = true) }
}
