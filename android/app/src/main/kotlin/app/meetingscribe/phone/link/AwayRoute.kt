package app.meetingscribe.phone.link

import org.json.JSONObject
import java.net.URI

data class AwayRoute(
    val endpoint: String,
    val region: String,
    val bucket: String,
    val prefix: String,
    val pathStyle: Boolean,
    val accessKeyId: String,
    val secretAccessKey: String,
) {
    override fun toString(): String = "AwayRoute(endpoint=$endpoint, region=$region, bucket=$bucket, prefix=$prefix, pathStyle=$pathStyle, credentials=redacted)"

    fun toJson() = JSONObject().put("endpoint", endpoint).put("region", region).put("bucket", bucket)
        .put("prefix", prefix).put("pathStyle", pathStyle).put("accessKeyId", accessKeyId).put("secretAccessKey", secretAccessKey)

    companion object {
        fun parse(o: JSONObject): AwayRoute? = runCatching {
            val rawEndpoint = o.getString("endpoint").trimEnd('/')
            val endpoint = if (rawEndpoint.startsWith("http://") || rawEndpoint.startsWith("https://")) rawEndpoint else "https://$rawEndpoint"
            val uri = URI(endpoint)
            if (uri.host.isNullOrEmpty() || uri.userInfo != null || uri.rawQuery != null || uri.rawFragment != null ||
                (uri.scheme != "https" && !(uri.scheme == "http" && uri.host in setOf("localhost", "127.0.0.1", "::1")))) return null
            val route = AwayRoute(endpoint, o.getString("region"), o.getString("bucket"), o.optString("prefix"),
                o.getBoolean("pathStyle"), o.getString("accessKeyId"), o.getString("secretAccessKey"))
            if (route.region.isBlank() || !route.bucket.matches(Regex("[A-Za-z0-9][A-Za-z0-9._-]*")) ||
                route.accessKeyId.isBlank() || route.secretAccessKey.isBlank() || (uri.scheme == "http" && !route.pathStyle)) return null
            val parts = route.prefix.split('/').filter { it.isNotEmpty() }
            if (parts.any { it == "." || it == ".." || it.contains('\\') }) return null
            route
        }.getOrNull()
    }
}
