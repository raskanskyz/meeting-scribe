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
 * The description is compared with the Mac's own sample in the repository (tests/fixtures/phone/meta.json),
 * read in place so a field the Mac adds fails here. The pairing code is the Mac's encodePairing output.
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

    private fun phoneMeta(title: String?) = JSONObject(
        Recording("cap-7f3a9c2e41b8", 1_766_563_212_000, State.WAITING, 9_000, title = title).uploadMetaJson("Pixel 8", "0.1.0"),
    )

    private fun keys(o: JSONObject) = o.keys().asSequence().toSet()

    @Test fun sendsExactlyTheDescriptionFieldsTheMacReads() {
        val mac = JSONObject(java.io.File("../../tests/fixtures/phone/meta.json").readText())
        val phone = phoneMeta("Launch plan sync")
        assertEquals(keys(mac), keys(phone))
        assertEquals("Launch plan sync", phone.getString("title"))
        assertEquals(9.0, phone.getDouble("durationSec"), 0.0)
        assertEquals("Pixel 8", phone.getString("deviceModel"))
    }

    @Test fun leavesTheTitleOutWhenThePersonGaveNone() {
        assertEquals(false, phoneMeta(null).has("title"))
        assertEquals(false, phoneMeta("   ").has("title"))
    }
}
