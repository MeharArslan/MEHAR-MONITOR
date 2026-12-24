package com.mehar.monitor

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.unit.dp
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
            MonitorTheme(theme) { Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
                when (role) { Role.NONE -> Welcome(); Role.PARENT -> ParentApp(tab); Role.DEVICE -> DeviceApp() }
                val crashFile = remember { filesDir.resolve("last_crash.txt") }
                var crash by remember { mutableStateOf(if (crashFile.exists()) crashFile.readText() else null) }
                crash?.let { text ->
                    AlertDialog(onDismissRequest = {},
                        confirmButton = { TextButton(onClick = { val cb = getSystemService(android.content.ClipboardManager::class.java); cb.setPrimaryClip(android.content.ClipData.newPlainText("crash", text)) }) { Text("Copy") } },
                        dismissButton = { TextButton(onClick = { crashFile.delete(); crash = null }) { Text("Dismiss") } },
                        title = { Text("Last crash report") },
                        text = { Text(text, Modifier.heightIn(max = 420.dp).verticalScroll(rememberScrollState()).padding(top = 4.dp), style = MaterialTheme.typography.bodySmall) })
                }
            } }
        }
    }
    override fun onNewIntent(intent: Intent) { super.onNewIntent(intent); tab.value = intent.getStringExtra("tab") }
    /** The app is on screen now, which is when Android accepts camera and microphone for the monitoring service. */
    override fun onResume() { super.onResume(); if (app.store.role.value == Role.DEVICE && app.store.monitoringOn) MonitorService.start(this, visible = true) }
}
