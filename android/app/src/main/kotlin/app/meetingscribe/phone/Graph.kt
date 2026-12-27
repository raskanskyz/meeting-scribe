package app.meetingscribe.phone

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import app.meetingscribe.phone.data.CaptureSender
import app.meetingscribe.phone.data.KeystorePairingStore
import app.meetingscribe.phone.data.PairingStore
import app.meetingscribe.phone.data.Recording
import app.meetingscribe.phone.data.RecordingRepository
import app.meetingscribe.phone.data.SendNetwork
import app.meetingscribe.phone.link.MacClient
import app.meetingscribe.phone.link.MacLocator
import app.meetingscribe.phone.link.Pairing
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import java.net.Inet4Address
import java.net.InetAddress

/** The app's few shared objects, created once per process. */
class Graph(context: Context) {
    private val app = context.applicationContext
    val repo = RecordingRepository(app.filesDir.resolve("recordings"))
    private val keystoreStore = KeystorePairingStore(app)

    /** Whether a pairing exists; screens read this because unsealing the pairing is a Keystore call. */
    private val _paired = MutableStateFlow(keystoreStore.load() != null)
    val paired: StateFlow<Boolean> = _paired

    val pairingStore: PairingStore = object : PairingStore by keystoreStore {
        override fun save(pairing: Pairing) { keystoreStore.save(pairing); _paired.value = true }
        override fun clear() { keystoreStore.clear(); _paired.value = false }
    }

    private val _recordings = MutableStateFlow<List<Recording>>(emptyList())
    val recordings: StateFlow<List<Recording>> = _recordings

    /** The title typed before a recording starts; the service moves it onto the new recording. */
    @Volatile var nextTitle: String = ""

    fun setTitle(recordingId: String, title: String) { repo.update(recordingId) { it.copy(title = title) } }

    fun refresh() { _recordings.value = repo.list() }

    fun sender(): CaptureSender = CaptureSender(
        repo = repo,
        store = pairingStore,
        scratch = app.cacheDir.resolve("send"),
        appVersion = BuildConfig.VERSION_NAME,
        locatorFor = { pairing, client -> locator(pairing, client) },
        clientFor = { pairing -> MacClient(pairing, onAwayRoute = { route -> pairingStore.awayRoute = route }) },
        onChange = ::refresh,
        network = {
            val cm = app.getSystemService(ConnectivityManager::class.java)
            val active = cm.activeNetwork
            val cap = cm.getNetworkCapabilities(active)
            val wifi = cap?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) == true
            SendNetwork(wifi = wifi, mobile = cap?.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) == true,
                wifiSocketFactory = if (wifi) active?.socketFactory else null)
        },
    )

    private fun locator(pairing: Pairing, client: MacClient) = MacLocator(
        pairing = pairing,
        lastAddress = { pairingStore.lastAddress },
        resolve = { name -> InetAddress.getAllByName(name).filterIsInstance<Inet4Address>().mapNotNull { it.hostAddress } },
        ownNetworks = { ownIpv4Networks() },
        answers = { client.hello(it, timeoutMs = 400) },
    )

    private fun ownIpv4Networks(): List<Pair<String, Int>> {
        val cm = app.getSystemService(ConnectivityManager::class.java)
        return cm.allNetworks
            .filter { cm.getNetworkCapabilities(it)?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) == true }
            .flatMap { cm.getLinkProperties(it)?.linkAddresses.orEmpty() }
            .filter { it.address is Inet4Address }
            .mapNotNull { a -> a.address.hostAddress?.let { it to a.prefixLength } }
    }

    companion object {
        @Volatile private var instance: Graph? = null
        fun of(context: Context): Graph = instance ?: synchronized(this) { instance ?: Graph(context).also { instance = it } }
    }
}
