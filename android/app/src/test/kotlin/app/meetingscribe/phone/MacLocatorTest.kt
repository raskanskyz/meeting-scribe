package app.meetingscribe.phone

import app.meetingscribe.phone.link.MacLocator
import app.meetingscribe.phone.link.Pairing
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** Intent: "finding it by .local name, last address, then a short network scan" (brief). */
class MacLocatorTest {
    private val pairing = Pairing("Mac", "mac.local", listOf("10.0.0.9"), 1234, "ab".repeat(32), "t", "d", "age1x")

    private fun locator(
        last: String? = null,
        resolve: (String) -> List<String> = { emptyList() },
        networks: List<Pair<String, Int>> = emptyList(),
        probes: MutableList<String> = mutableListOf(),
        alive: Set<String>,
    ) = MacLocator(pairing, { last }, resolve, { networks }, { probes += it; it in alive }, scanThreads = 4)

    @Test fun `the local name is tried first`() {
        val probes = mutableListOf<String>()
        val found = locator(last = "10.0.0.5", resolve = { listOf("10.0.0.7") }, probes = probes, alive = setOf("10.0.0.7", "10.0.0.5")).find()
        assertEquals("10.0.0.7", found)
        assertEquals(listOf("10.0.0.7"), probes)
    }

    @Test fun `when the name does not resolve the last address then the QR addresses are tried`() {
        val probes = mutableListOf<String>()
        val found = locator(last = "10.0.0.5", resolve = { throw java.net.UnknownHostException() }, probes = probes, alive = setOf("10.0.0.9")).find()
        assertEquals("10.0.0.9", found)
        assertEquals(listOf("10.0.0.5", "10.0.0.9"), probes)
    }

    @Test fun `when every known address is dead the phone's own network is scanned`() {
        val found = locator(networks = listOf("192.168.1.30" to 24), alive = setOf("192.168.1.77")).find()
        assertEquals("192.168.1.77", found)
    }

    @Test fun `nothing answering gives null`() {
        assertNull(locator(networks = listOf("192.168.1.30" to 24), alive = emptySet()).find())
    }

    @Test fun `a scan covers the other 253 hosts of a slash 24 and caps wider networks at the slash 24`() {
        val hosts = MacLocator.subnetHosts("192.168.1.30", 24)
        assertEquals(253, hosts.size)
        assertEquals(false, "192.168.1.30" in hosts)
        assertEquals("192.168.1.1", hosts.first())
        assertEquals("192.168.1.254", hosts.last())
        assertEquals(hosts, MacLocator.subnetHosts("192.168.1.30", 16))
    }
}
