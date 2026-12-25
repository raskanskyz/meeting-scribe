package app.meetingscribe.phone

import app.meetingscribe.phone.data.Recording
import app.meetingscribe.phone.data.State
import app.meetingscribe.phone.link.Pairing
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Test

/**
 * Intent: the phone speaks the protocol of the Mac's receiver (src/main/phone*.ts), not one of its own.
 * Both resources are copies of what the Mac makes: its pairing code from encodePairing, and the
 * description sample the Mac's own tests use (tests/fixtures/phone/meta.json).
 */
class MacProtocolTest {
    private fun resource(name: String) = javaClass.classLoader!!.getResource(name)!!.readText().trim()

    @Test fun readsTheMacsPairingCode() {
        val p = Pairing.parse(resource("mac-pairing-code.txt"))
        assertNotNull(p)
        assertEquals("Dana's MacBook", p!!.macName)
        assertEquals("danas-macbook.local", p.host)
        assertEquals(listOf("192.168.1.20"), p.addresses)
        assertEquals(47631, p.port)
        assertEquals("dev-test-1", p.deviceId)
    }

    @Test fun sendsTheDescriptionFieldsTheMacReads() {
        val mac = JSONObject(resource("mac-meta-fixture.json"))
        val phone = JSONObject(
            Recording("cap-7f3a9c2e41b8", 1_766_563_212_000, State.WAITING, 9_000).uploadMetaJson("Pixel 8", "0.1.0"),
        )
        // title is optional on the Mac and the phone never knows one
        val expected = mac.keys().asSequence().filter { it != "title" }.toSet()
        assertEquals(expected, phone.keys().asSequence().toSet())
        assertEquals(9.0, phone.getDouble("durationSec"), 0.0)
        assertEquals("Pixel 8", phone.getString("deviceModel"))
    }
}
