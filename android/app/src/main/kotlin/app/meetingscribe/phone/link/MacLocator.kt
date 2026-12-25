package app.meetingscribe.phone.link

import java.util.concurrent.Callable
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * Finds the Mac: its .local name, then the address that worked last time and the addresses
 * from the QR code, then every host on the phone's own /24 networks. Nothing is advertised
 * or browsed, so the Mac needs no Bonjour and macOS shows no Local Network prompt.
 */
class MacLocator(
    private val pairing: Pairing,
    private val lastAddress: () -> String?,
    private val resolve: (String) -> List<String>,
    /** The phone's own IPv4 addresses with their prefix lengths, for the network scan. */
    private val ownNetworks: () -> List<Pair<String, Int>>,
    private val answers: (String) -> Boolean,
    private val scanThreads: Int = 48,
) {
    /** Direct routes in order, without the scan. */
    fun direct(): List<String> {
        val named = runCatching { resolve(pairing.host) }.getOrDefault(emptyList())
        return (named + listOfNotNull(lastAddress()) + pairing.addresses).distinct()
    }

    /** The first address that answers as the paired Mac, or null. */
    fun find(): String? {
        val tried = HashSet<String>()
        for (a in direct()) {
            tried += a
            if (answers(a)) return a
        }
        return scan(tried)
    }

    internal fun scan(skip: Set<String>): String? {
        val hosts = ownNetworks().flatMap { (ip, prefix) -> subnetHosts(ip, prefix) }.distinct().filter { it !in skip }
        if (hosts.isEmpty()) return null
        val pool = Executors.newFixedThreadPool(scanThreads)
        try {
            val results = hosts.map { h -> pool.submit(Callable { if (answers(h)) h else null }) }
            for (r in results) {
                val hit = try { r.get() } catch (e: java.util.concurrent.ExecutionException) { throw e.cause ?: e }
                if (hit != null) return hit
            }
            return null
        } finally {
            pool.shutdownNow()
            pool.awaitTermination(1, TimeUnit.SECONDS)
        }
    }

    companion object {
        /** Hosts of the network around [ip]; anything wider than a /24 is scanned only as the /24 holding [ip]. */
        fun subnetHosts(ip: String, prefix: Int): List<String> {
            val parts = ip.split('.').mapNotNull { it.toIntOrNull() }
            if (parts.size != 4) return emptyList()
            val effective = maxOf(prefix, 24)
            if (effective > 30) return emptyList()
            val own = parts.fold(0L) { acc, p -> (acc shl 8) or p.toLong() }
            val mask = (0xFFFFFFFFL shl (32 - effective)) and 0xFFFFFFFFL
            val network = own and mask
            val count = 1L shl (32 - effective)
            return (1 until count - 1).map { network + it }.filter { it != own }
                .map { "${it shr 24 and 255}.${it shr 16 and 255}.${it shr 8 and 255}.${it and 255}" }
        }
    }
}
