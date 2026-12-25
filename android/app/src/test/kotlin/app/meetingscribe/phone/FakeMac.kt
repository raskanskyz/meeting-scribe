package app.meetingscribe.phone

import app.meetingscribe.phone.link.Pairing
import kage.crypto.x25519.X25519Identity
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.net.InetAddress
import java.security.KeyStore
import java.security.MessageDigest
import java.security.cert.X509Certificate
import javax.net.ssl.KeyManagerFactory
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLServerSocket

/** A stand-in for the Mac's phone-link listener, over a real TLS stack with a real age identity. */
class FakeMac(keystoreResource: String = "mac-test.p12", private val token: String = "tok-123", @Volatile var verdict: String = """{"status":"ingested"}""") {
    val identity: X25519Identity = X25519Identity.new()
    /** Every PUT path in arrival order; [received] keeps only the last body per path. */
    val puts: MutableList<String> = java.util.Collections.synchronizedList(mutableListOf())
    /** When set, the audio PUT is refused with this status and JSON body, as the Mac does for a file that is too large. */
    @Volatile var audioRefusal: Pair<Int, String>? = null
    /** Time the Mac takes to answer a meta PUT, so a second sender can start while the first is mid-send. */
    @Volatile var metaDelayMs: Long = 0
    val received: MutableMap<String, ByteArray> = java.util.Collections.synchronizedMap(linkedMapOf())
    private val server: SSLServerSocket
    val certSha256: String

    init {
        val ks = KeyStore.getInstance("PKCS12")
        javaClass.classLoader.getResourceAsStream(keystoreResource)!!.use { ks.load(it, "changeit".toCharArray()) }
        val cert = ks.getCertificate(ks.aliases().nextElement()) as X509Certificate
        certSha256 = MessageDigest.getInstance("SHA-256").digest(cert.encoded).joinToString("") { "%02x".format(it) }
        val kmf = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm()).apply { init(ks, "changeit".toCharArray()) }
        val ctx = SSLContext.getInstance("TLS").apply { init(kmf.keyManagers, null, null) }
        server = ctx.serverSocketFactory.createServerSocket(0, 20, InetAddress.getLoopbackAddress()) as SSLServerSocket
        Thread { while (!server.isClosed) runCatching { handle(server.accept()) } }.apply { isDaemon = true }.start()
    }

    val port: Int get() = server.localPort

    private fun readLine(i: InputStream): String? {
        val b = StringBuilder()
        while (true) {
            val c = i.read()
            if (c < 0) return if (b.isEmpty()) null else b.toString()
            if (c == '\n'.code) return b.toString().trimEnd('\r')
            b.append(c.toChar())
        }
    }

    private fun handle(socket: java.net.Socket) = Thread {
        socket.use { s ->
            runCatching {
                val i = s.getInputStream()
                val request = readLine(i) ?: return@runCatching
                val (method, path) = request.split(' ')
                val headers = HashMap<String, String>()
                while (true) { val l = readLine(i); if (l.isNullOrEmpty()) break; headers[l.substringBefore(':').lowercase()] = l.substringAfter(':').trim() }
                val len = headers["content-length"]?.toInt() ?: 0
                val body = ByteArrayOutputStream().also { o -> var left = len; val buf = ByteArray(8192); while (left > 0) { val n = i.read(buf, 0, minOf(buf.size, left)); if (n < 0) break; o.write(buf, 0, n); left -= n } }.toByteArray()
                val code: Int
                val reply: String
                if (headers["authorization"] != "Bearer $token") { code = 401; reply = "" }
                else if (method == "GET" && path == "/v1/hello") { code = 200; reply = """{"v":1,"name":"Test Mac","addrs":["127.0.0.1"],"device":"phone-1"}""" }
                else if (path.endsWith("/audio")) {
                    puts += path
                    val refusal = audioRefusal
                    if (refusal != null) { code = refusal.first; reply = refusal.second }
                    else { received[path] = body; code = 200; reply = """{"status":"received"}""" }
                }
                else { puts += path; Thread.sleep(metaDelayMs); received[path] = body; reply = verdict; code = if (verdict.contains("\"rejected\"")) 422 else 200 }
                val out = s.getOutputStream()
                out.write("HTTP/1.1 $code X\r\nContent-Length: ${reply.length}\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n$reply".toByteArray())
                out.flush()
            }
        }
    }.start()

    fun pairing(token: String = this.token, certSha256: String = this.certSha256) = Pairing(
        macName = "Test Mac", host = "test-mac.local", addresses = listOf("127.0.0.1"), port = port,
        certSha256 = certSha256, token = token, deviceId = "phone-1", recipient = identity.recipient().encodeToString(),
    )

    fun stop() = server.close()
}
