package app.meetingscribe.phone.ui

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.Switch
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import app.meetingscribe.phone.Graph
import app.meetingscribe.phone.link.Pairing
import app.meetingscribe.phone.work.SendScheduler
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions

@Composable
fun PairScreen(graph: Graph, onPaired: () -> Unit) {
    val paper = LocalPaper.current
    val context = LocalContext.current
    var pairing by remember { mutableStateOf(graph.pairingStore.load()) }
    var pasted by remember { mutableStateOf("") }
    var error by remember { mutableStateOf<String?>(null) }
    var useMobileData by remember { mutableStateOf(graph.pairingStore.useMobileData) }

    // Android 17 apps that target it must be granted ACCESS_LOCAL_NETWORK to reach the Mac; ask once, right after pairing.
    val localNetwork = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { onPaired() }
    fun accept(text: String) {
        val p = Pairing.parse(text)
        if (p == null) { error = "That is not a Meeting Scribe code. Scan the code in Settings, Phone on your Mac."; return }
        error = null
        graph.pairingStore.save(p)
        pairing = p
        SendScheduler.enqueue(context)
        if (LocalNetworkPermission.shouldAsk(context)) {
            LocalNetworkPermission.markAsked(context)
            localNetwork.launch(LocalNetworkPermission.NAME)
        } else onPaired()
    }

    val scan = rememberLauncherForActivityResult(ScanContract()) { result -> result.contents?.let(::accept) }
    val camera = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) scan.launch(ScanOptions().setDesiredBarcodeFormats(ScanOptions.QR_CODE).setBeepEnabled(false).setPrompt("Point at the code on your Mac").setOrientationLocked(false))
        else error = "The camera is needed to scan. You can also paste the code text below."
    }

    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(24.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Text("Pair with your Mac", style = MaterialTheme.typography.headlineMedium)
        val p = pairing
        if (p != null) {
            Text("Paired with ${p.macName}", modifier = Modifier.testTag("paired-name"), style = MaterialTheme.typography.titleMedium)
            Text("Recordings go straight to it over your Wi-Fi once you press Stop. An optional away route can be set on your Mac.", color = paper.dim, style = MaterialTheme.typography.bodyMedium)
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Text("Use mobile data", modifier = Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
                Switch(checked = useMobileData, onCheckedChange = { useMobileData = it; graph.pairingStore.useMobileData = it }, modifier = Modifier.testTag("mobile-data"))
            }
            OutlinedButton(
                onClick = { graph.pairingStore.clear(); pairing = null }, shape = RoundedCornerShape(5.dp),
                modifier = Modifier.testTag("unpair"),
            ) { Text("Unpair") }
        } else {
            Text("On your Mac open Meeting Scribe, Settings, Phone, Pair a phone. Then scan its code here.", color = paper.dim, style = MaterialTheme.typography.bodyMedium)
            Button(
                onClick = {
                    if (context.checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                        scan.launch(ScanOptions().setDesiredBarcodeFormats(ScanOptions.QR_CODE).setBeepEnabled(false).setPrompt("Point at the code on your Mac").setOrientationLocked(false))
                    } else camera.launch(Manifest.permission.CAMERA)
                },
                shape = RoundedCornerShape(5.dp), modifier = Modifier.testTag("scan"),
                colors = ButtonDefaults.buttonColors(containerColor = paper.accent, contentColor = paper.onAccent),
            ) { Text("Scan code", color = paper.onAccent) }
            Spacer(Modifier.height(8.dp))
            Text("No camera? Paste the code text instead.", color = paper.dim, style = MaterialTheme.typography.bodyMedium)
            OutlinedTextField(
                value = pasted, onValueChange = { pasted = it }, singleLine = true,
                modifier = Modifier.fillMaxWidth().testTag("paste"), placeholder = { Text("msp1:…") },
            )
            OutlinedButton(onClick = { accept(pasted) }, shape = RoundedCornerShape(5.dp), modifier = Modifier.testTag("pair-pasted")) { Text("Pair") }
        }
        error?.let { Text(it, color = paper.accent, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.testTag("pair-error")) }
    }
}

object LocalNetworkPermission {
    const val NAME = "android.permission.ACCESS_LOCAL_NETWORK"

    /** Only a build that targets Android 17 (API 37) running on it needs the grant; asked once. */
    fun shouldAsk(context: android.content.Context): Boolean =
        Build.VERSION.SDK_INT >= 37 && context.applicationInfo.targetSdkVersion >= 37 &&
            context.checkSelfPermission(NAME) != PackageManager.PERMISSION_GRANTED &&
            !context.getSharedPreferences("prompts", android.content.Context.MODE_PRIVATE).getBoolean("local-network-asked", false)

    fun markAsked(context: android.content.Context) {
        context.getSharedPreferences("prompts", android.content.Context.MODE_PRIVATE).edit().putBoolean("local-network-asked", true).apply()
    }
}
