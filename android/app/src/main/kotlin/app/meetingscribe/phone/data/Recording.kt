package app.meetingscribe.phone.data

import org.json.JSONArray
import org.json.JSONObject

/** A stretch of the timeline with no real audio, in milliseconds from the start of the recording. */
data class Gap(val atMs: Long, val lengthMs: Long, val reason: String)

enum class State {
    /** Being captured, or the app died before it finished. */
    RECORDING,
    /** Finished and not yet on the Mac. */
    WAITING,
    SENDING,
    INGESTED,
    REJECTED,
}

data class Recording(
    val id: String,
    val startedAtMs: Long,
    val state: State,
    val durationMs: Long = 0,
    val gaps: List<Gap> = emptyList(),
    val rejectedReason: String? = null,
) {
    fun toJson(): JSONObject = JSONObject()
        .put("id", id)
        .put("startedAtMs", startedAtMs)
        .put("state", state.name)
        .put("durationMs", durationMs)
        .put("gaps", JSONArray(gaps.map { JSONObject().put("atMs", it.atMs).put("lengthMs", it.lengthMs).put("reason", it.reason) }))
        .apply { rejectedReason?.let { put("rejectedReason", it) } }

    /** The text the Mac gets, encrypted; it carries no title, location or account. */
    fun uploadMetaJson(deviceId: String, appVersion: String): String = JSONObject()
        .put("captureId", id)
        .put("deviceId", deviceId)
        .put("source", "phone")
        .put("startedAt", java.time.Instant.ofEpochMilli(startedAtMs).toString())
        .put("durationMs", durationMs)
        .put("sampleRate", 16000)
        .put("channels", 1)
        .put("codec", "opus")
        .put("container", "ogg")
        .put("gaps", toJson().getJSONArray("gaps"))
        .put("appVersion", appVersion)
        .toString()

    companion object {
        fun fromJson(o: JSONObject) = Recording(
            id = o.getString("id"),
            startedAtMs = o.getLong("startedAtMs"),
            state = State.valueOf(o.getString("state")),
            durationMs = o.optLong("durationMs"),
            gaps = o.optJSONArray("gaps")?.let { a ->
                (0 until a.length()).map { i -> a.getJSONObject(i).let { Gap(it.getLong("atMs"), it.getLong("lengthMs"), it.getString("reason")) } }
            } ?: emptyList(),
            rejectedReason = o.optString("rejectedReason").ifEmpty { null },
        )
    }
}
