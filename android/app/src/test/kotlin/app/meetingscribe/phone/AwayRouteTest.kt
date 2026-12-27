package app.meetingscribe.phone

import app.meetingscribe.phone.link.AwayRoute
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Intent: MES-51: the phone receives a scoped store route over its trusted Mac link. */
class AwayRouteTest {
    private fun route(endpoint: String, pathStyle: Boolean = true) = JSONObject()
        .put("endpoint", endpoint).put("region", "us-east-1").put("bucket", "meeting-inbox")
        .put("prefix", "family").put("pathStyle", pathStyle).put("accessKeyId", "PHONEKEY123").put("secretAccessKey", "phone-example-secret")

    @Test fun https_routes_keep_the_selected_store_and_hide_credentials_when_described() {
        val route = AwayRoute.parse(route("s3.example.test"))!!
        assertEquals("https://s3.example.test", route.endpoint)
        assertEquals("family", route.prefix)
        assertTrue(!route.toString().contains("phone-example-secret"))
    }

    @Test fun cleartext_is_limited_to_a_loopback_path_style_test_server() {
        assertNull(AwayRoute.parse(route("http://s3.example.test")))
        assertNull(AwayRoute.parse(route("http://127.0.0.1:9000", pathStyle = false)))
        assertEquals("http://127.0.0.1:9000", AwayRoute.parse(route("http://127.0.0.1:9000"))!!.endpoint)
    }
}
