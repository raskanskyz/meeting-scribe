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
    val stoppedAtMs: Long? = null,
    val gaps: List<Gap> = emptyList(),
    val rejectedReason: String? = null,
    /** Finished by the next launch after the app was killed, not by Stop. */
    val interrupted: Boolean = false,
    /** The optional name the person gave it; the Mac shows it in place of a date. */
    val title: String? = null,
) {
    fun toJson(): JSONObject = JSONObject()
        .put("id", id)
        .put("startedAtMs", startedAtMs)
        .put("state", state.name)
        .put("durationMs", durationMs)
        .apply { stoppedAtMs?.let { put("stoppedAtMs", it) } }
        .put("gaps", JSONArray(gaps.map { JSONObject().put("atMs", it.atMs).put("lengthMs", it.lengthMs).put("reason", it.reason) }))
        .put("interrupted", interrupted)
        .apply { rejectedReason?.let { put("rejectedReason", it) }; title?.let { put("title", it) } }

    /** The description the Mac reads next to the audio; field names are the Mac receiver's. It carries the title when there is one, and no location or account. */
    fun uploadMetaJson(deviceModel: String, appVersion: String): String = JSONObject()
        .put("v", 1)
        .put("captureId", id)
        .put("startedAt", java.time.Instant.ofEpochMilli(startedAtMs).toString())
        .put("durationSec", durationMs / 1000.0)
        .put("deviceModel", deviceModel)
        .put("appVersion", appVersion)
        .put("sampleRate", 16000)
        .put("codec", "opus")
        .put("container", "ogg")
        .put("bitrate", 32000)
        .put("gaps", toJson().getJSONArray("gaps"))
        .put("interrupted", interrupted)
        .apply { title?.takeIf { it.isNotBlank() }?.let { put("title", it.trim()) } }
        .toString()

    companion object {
        fun fromJson(o: JSONObject) = Recording(
            id = o.getString("id"),
            startedAtMs = o.getLong("startedAtMs"),
            state = State.valueOf(o.getString("state")),
            durationMs = o.optLong("durationMs"),
            stoppedAtMs = if (o.has("stoppedAtMs")) o.optLong("stoppedAtMs") else null,
            gaps = o.optJSONArray("gaps")?.let { a ->
                (0 until a.length()).map { i -> a.getJSONObject(i).let { Gap(it.getLong("atMs"), it.getLong("lengthMs"), it.getString("reason")) } }
            } ?: emptyList(),
            rejectedReason = o.optString("rejectedReason").ifEmpty { null },
            interrupted = o.optBoolean("interrupted"),
            title = o.optString("title").ifEmpty { null },
        )
    }
}
