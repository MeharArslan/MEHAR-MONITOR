@file:OptIn(ExperimentalMaterial3Api::class)
package com.mehar.monitor.device

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.LifecycleResumeEffect
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions
import com.mehar.monitor.monitor.MonitorService
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.*
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.mehar.monitor.app
import com.mehar.monitor.data.*
import com.mehar.monitor.ui.*
import kotlinx.coroutines.launch

private class Feature(val key: String, val title: String, val why: String, val icon: androidx.compose.ui.graphics.vector.ImageVector, val permissions: Array<String>)
private val features = listOf(
    Feature("camera", "Camera", "Your parent can open the front or back camera. A notification appears each time.", Icons.Rounded.Videocam, arrayOf(Manifest.permission.CAMERA)),
    Feature("microphone", "Microphone", "Your parent can listen live. A notification appears each time.", Icons.Rounded.Mic, arrayOf(Manifest.permission.RECORD_AUDIO)),
    Feature("location", "Location", "Your parent can see where this phone is and where it was.", Icons.Rounded.LocationOn, arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION)),
)
private fun Context.has(p: String) = ContextCompat.checkSelfPermission(this, p) == PackageManager.PERMISSION_GRANTED
private fun Context.granted(f: Feature) = f.permissions.any { has(it) }
private fun Context.openSettings() = startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", packageName, null)))

/** Linking: scan or type the code, see who is asking, agree. */
@Composable fun Join(back: () -> Unit) {
    val app = LocalContext.current.app; val scope = rememberCoroutineScope()
    var server by rememberSaveable { mutableStateOf(app.store.server.removePrefix("https://")) }; var code by rememberSaveable { mutableStateOf("") }; var name by rememberSaveable { mutableStateOf(Build.MODEL) }; var agree by rememberSaveable { mutableStateOf(false) }
    var who by remember { mutableStateOf<PairPreview?>(null) }; var busy by remember { mutableStateOf(false) }; var error by remember { mutableStateOf<String?>(null) }
    fun look() { val s = cleanServer(server); if (s == null) { error = "The server address is not right."; return }; app.store.server = s; busy = true; error = null; scope.launch { attempt { app.net.api.pairPreview(CodeBody(code)) }.onSuccess { who = it }.onFailure { error = it.message }; busy = false } }
    val scan = rememberLauncherForActivityResult(ScanContract()) { r -> val u = r.contents?.let(Uri::parse) ?: return@rememberLauncherForActivityResult
        if (u.scheme == "meharmonitor") { server = u.getQueryParameter("s").orEmpty(); code = u.getQueryParameter("c").orEmpty(); look() } else error = "This is not a Mehar Monitor code." }
    val parent = who
    BackHandler(parent != null) { who = null; agree = false }
    if (parent == null) Form("Link this phone", back) {
        Text("On the parent's phone open Devices, tap Add, and scan the code shown there.", color = MaterialTheme.colorScheme.onSurfaceVariant)
        BigButton("Scan the code") { scan.launch(ScanOptions().setDesiredBarcodeFormats(ScanOptions.QR_CODE).setPrompt("Point at the code on the parent's phone").setBeepEnabled(false)) }
        Text("Or type it", Modifier.padding(top = 10.dp), style = MaterialTheme.typography.titleMedium)
        Field(server, { server = it }, "Server address", KeyboardType.Uri); Field(code, { code = it.uppercase() }, "Code", help = "8 letters, valid for 10 minutes", ime = ImeAction.Done); error?.let { ErrorNote(it) }
        OutlinedButton({ look() }, Modifier.fillMaxWidth().height(50.dp), enabled = !busy && code.isNotBlank()) { Text("Continue") }
    } else Form("Do you agree?", { who = null; agree = false }) {
        Panel { Line(Icons.Rounded.SupervisorAccount, parent.parentName, parent.parentEmail) }
        Text("wants to link this phone. If you agree, this person can see:")
        Panel { Text("•  Battery and whether this phone is online\n•  Location, camera and microphone, but only the ones you switch on in the next step") }
        Text("After you allow them, camera and microphone can be opened at any time without asking you again. You always see a notification while monitoring is on. Android's green camera and microphone dot stays visible. You can stop a session, switch monitoring off, or remove the link at any time.")
        Field(name, { name = it }, "Name for this phone", ime = ImeAction.Done)
        Row(Modifier.fillMaxWidth().clip(MaterialTheme.shapes.small).clickable { agree = !agree }.padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) { Checkbox(agree, { agree = it }); Text("I use this phone, I know this person, and I agree.") }
        error?.let { ErrorNote(it) }
        BigButton("Link this phone", busy, agree && name.isNotBlank()) { busy = true; error = null; scope.launch { attempt { app.net.api.pairClaim(ClaimBody(code, name.trim().take(60), "${Build.MANUFACTURER} ${Build.MODEL}".take(80), "Android ${Build.VERSION.RELEASE}", app.store.installId)) }.onSuccess { app.store.signIn(Role.DEVICE, it.access, it.refresh, it.parentName) }.onFailure { error = it.message }; busy = false } }
        TextButton(back, Modifier.fillMaxWidth()) { Text("No, do not link") }
    }
}

/** The monitored phone's own screen: what is on, who can see it, and how to stop it. */
@SuppressLint("BatteryLife")
@Composable fun DeviceApp() {
    val c = LocalContext.current; val app = c.app; val scope = rememberCoroutineScope(); val state by MonitorService.state.collectAsStateWithLifecycle(); val connected by app.live.connected.collectAsStateWithLifecycle(); val signals = LocalSignals.current
    var tick by remember { mutableIntStateOf(0) }; var on by remember { mutableStateOf(app.store.monitoringOn) }; var asking by remember { mutableStateOf<Feature?>(null) }; var unlink by remember { mutableStateOf(false) }; var help by remember { mutableStateOf<Feature?>(null) }; var self by remember { mutableStateOf<SelfInfo?>(null) }; val snack = remember { SnackbarHostState() }
    fun again() { tick++; if (app.store.monitoringOn) MonitorService.start(c, visible = true) }
    LifecycleResumeEffect(Unit) { tick++; on = app.store.monitoringOn; onPauseOrDispose { } }
    LaunchedEffect(state.session, connected, tick) { on = app.store.monitoringOn; attempt { app.net.api.self() }.onSuccess { self = it } }
    val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { asked ->
        val f = features.firstOrNull { f -> f.permissions.any { it in asked } }
        if (f != null) { if (c.granted(f)) app.store.allow(f.key, true) else if (!ActivityCompat.shouldShowRequestPermissionRationale(c as Activity, f.permissions[0])) help = f }
        again()
    }
    fun turn(f: Feature, want: Boolean) { if (!want) { app.store.allow(f.key, false); again() } else if (c.granted(f)) { app.store.allow(f.key, true); again() } else asking = f }
    fun setOn(want: Boolean) {
        app.store.monitoringOn = want; on = want
        if (want) { MonitorService.start(c, visible = true); if (Build.VERSION.SDK_INT >= 33 && !c.has(Manifest.permission.POST_NOTIFICATIONS)) ask.launch(arrayOf(Manifest.permission.POST_NOTIFICATIONS)) }
        else c.startService(Intent(c, MonitorService::class.java).setAction(MonitorService.OFF))
    }
    val quiet = remember(tick) { c.getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(c.packageName) }
    val setup = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        features.forEach { f -> if (c.granted(f)) app.store.allow(f.key, true) }
        app.store.monitoringOn = true; on = true; again()
        if (features.any { !c.granted(it) }) scope.launch { snack.showSnackbar("Some permissions were not allowed. You can switch them on below.") }
    }
    val untouched = remember(tick) { !app.store.monitoringOn && features.none { app.store.allowed(it.key) } }
    ListPage("This phone", snack = snack) {
        if (untouched) item("setup") { Panel(color = MaterialTheme.colorScheme.primaryContainer) {
            Text("Finish setup", style = MaterialTheme.typography.titleLarge); Spacer(Modifier.height(6.dp))
            Text("Allow camera, microphone and location once. After that ${app.store.name} can open them without asking again. You see a notification and Android's green dot each time, and you can stop it."); Spacer(Modifier.height(14.dp))
            BigButton("Allow all and turn on") { setup.launch((features.flatMap { it.permissions.toList() } + if (Build.VERSION.SDK_INT >= 33) listOf(Manifest.permission.POST_NOTIFICATIONS) else emptyList()).toTypedArray()) }
        } }
        state.session?.let { kind -> item("live") {
            Panel(color = signals.live) {
                Row(verticalAlignment = Alignment.CenterVertically) { Icon(if (kind == "camera") Icons.Rounded.Videocam else Icons.Rounded.Mic, null, tint = Color.White); Spacer(Modifier.width(12.dp)); Column(Modifier.weight(1f)) { Text(if (kind == "camera") "Your camera is live" else "Your microphone is live", color = Color.White, style = MaterialTheme.typography.titleLarge); Text("${app.store.name}  ·  ${clock(now() - state.since)}", color = Color.White) } }
                Spacer(Modifier.height(12.dp)); Button({ MonitorService.stopSession(c) }, Modifier.fillMaxWidth().height(50.dp), colors = ButtonDefaults.buttonColors(Color.White, Color(0xFF8E1B1B))) { Text("Stop now") }
            }
        } }
        item("main") { Panel {
            Line(Icons.Rounded.Shield, if (on) "Monitoring is on" else "Monitoring is off", "Linked to ${app.store.name}${self?.parentEmail?.let { "\n$it" } ?: ""}", if (on) signals.good else MaterialTheme.colorScheme.outline) { Switch(on, { setOn(it) }) }
            if (on) { Spacer(Modifier.height(12.dp)); Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) { if (connected) Pill("Connected", signals.good) else Pill("No connection", signals.warn); if (state.running && !state.ready) Pill("Needs a tap", signals.warn) } }
        } }
        item("h1") { Heading("What your parent can use") }
        items(features, { it.key }) { f ->
            val granted = remember(tick) { c.granted(f) }; val allowed = remember(tick) { app.store.allowed(f.key) }
            Panel {
                Line(f.icon, f.title, f.why, if (granted && allowed) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outline) { Switch(granted && allowed, { turn(f, it) }) }
                if (allowed && !granted) TextButton({ c.openSettings() }) { Text("Android has blocked this. Open settings") }
                if (f.key == "location" && allowed && granted && Build.VERSION.SDK_INT >= 29 && !remember(tick) { c.has(Manifest.permission.ACCESS_BACKGROUND_LOCATION) }) TextButton({ ask.launch(arrayOf(Manifest.permission.ACCESS_BACKGROUND_LOCATION)) }) { Text("Also after a restart: choose \"Allow all the time\"") }
            }
        }
        if (on && !quiet) item("batt") { Panel(onClick = { try { c.startActivity(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.fromParts("package", c.packageName, null))) } catch (_: Exception) { c.openSettings() } }) { Line(Icons.Rounded.BatterySaver, "Keep the link running", "Android may pause the app to save battery. Tap to allow it to stay connected.", signals.warn) } }
        self?.history?.takeIf { it.isNotEmpty() }?.let { list ->
            item("h2") { Heading("When it was used") }
            item("hist") { Panel { list.take(15).forEach { s -> Line(if (s.kind == "camera") Icons.Rounded.Videocam else Icons.Rounded.Mic, if (s.kind == "camera") "Camera" else "Microphone", stamp(s.requestedAt), MaterialTheme.colorScheme.outline) { Text(if (s.state == "failed") "Did not start" else clock(s.seconds * 1000), style = MaterialTheme.typography.bodyMedium) } } } }
        }
        item("unlink") { Spacer(Modifier.height(8.dp)); OutlinedButton({ unlink = true }, Modifier.fillMaxWidth().height(50.dp), colors = ButtonDefaults.outlinedButtonColors(contentColor = MaterialTheme.colorScheme.error)) { Text("Remove the link") } }
    }
    asking?.let { f -> Ask("Allow ${f.title.lowercase()}?", "${f.why} Android will ask you next.", "Continue", onNo = { asking = null }) { ask.launch(f.permissions) } }
    help?.let { f -> Ask("${f.title} is blocked", "Android does not ask again. Open the app settings, tap Permissions, and allow ${f.title.lowercase()}.", "Open settings", onNo = { help = null }) { c.openSettings() } }
    if (unlink) Ask("Remove the link?", "${app.store.name} will no longer see this phone and is told that the link was removed.", "Remove", true, { unlink = false }) { scope.launch { attempt { app.net.api.unlinkSelf() }.onSuccess { app.scope.launch { app.signedOut() } }.onFailure { if ((it as? Problem)?.code == "unauthorized") app.signedOut() else snack.showSnackbar(it.message ?: "It did not work. Try again.") } } }
}
