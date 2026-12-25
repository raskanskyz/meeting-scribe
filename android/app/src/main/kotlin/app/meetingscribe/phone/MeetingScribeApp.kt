package app.meetingscribe.phone

import android.app.Application
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import app.meetingscribe.phone.service.RecorderService
import app.meetingscribe.phone.work.SendScheduler

class MeetingScribeApp : Application() {
    override fun onCreate() {
        super.onCreate()
        // The debug build's probe service runs in a second process that has no WorkManager and needs none.
        if (getProcessName() != packageName) return
        val graph = Graph.of(this)
        // A capture the app never closed (killed, crashed, battery pulled) becomes sendable now.
        graph.repo.finaliseUnfinished(RecorderService.activeId)
        graph.refresh()
        val cm = getSystemService(ConnectivityManager::class.java)
        cm.registerNetworkCallback(
            NetworkRequest.Builder().addTransportType(NetworkCapabilities.TRANSPORT_WIFI).build(),
            object : ConnectivityManager.NetworkCallback() {
                // Joining Wi-Fi is when the Mac becomes reachable again.
                override fun onAvailable(network: Network) { SendScheduler.enqueue(this@MeetingScribeApp) }
            },
        )
    }
}
