package app.meetingscribe.phone.data

import app.meetingscribe.phone.ogg.OggScan
import org.json.JSONObject
import java.io.File
import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.security.SecureRandom

/**
 * One folder per recording under [root]: audio.ogg while the phone holds it, and state.json.
 * Every state change rewrites state.json by renaming a complete temporary file into place,
 * so a kill never leaves a half-written record.
 */
class RecordingRepository(private val root: File) {
    init { root.mkdirs() }

    fun dir(id: String) = File(root, id)
    fun audio(id: String) = File(dir(id), AUDIO)

    fun create(startedAtMs: Long): Recording {
        val stamp = DateTimeFormatter.ofPattern("yyyyMMdd'T'HHmmss'Z'").withZone(ZoneOffset.UTC).format(Instant.ofEpochMilli(startedAtMs))
        val suffix = ByteArray(2).also { SecureRandom().nextBytes(it) }.joinToString("") { "%02x".format(it) }
        val recording = Recording("$stamp-$suffix", startedAtMs, State.RECORDING)
        dir(recording.id).mkdirs()
        save(recording)
        return recording
    }

    fun get(id: String): Recording? = File(dir(id), STATE).takeIf { it.isFile }?.let {
        runCatching { Recording.fromJson(JSONObject(it.readText())) }.getOrNull()
    }

    fun list(): List<Recording> =
        (root.listFiles() ?: emptyArray()).filter { it.isDirectory }.mapNotNull { get(it.name) }.sortedByDescending { it.startedAtMs }

    fun save(recording: Recording) {
        val target = File(dir(recording.id), STATE)
        val tmp = File(dir(recording.id), "$STATE.tmp")
        tmp.writeText(recording.toJson().toString())
        check(tmp.renameTo(target)) { "could not save ${recording.id}" }
    }

    /** Serialised: the recorder thread finishing and a title edit both rewrite state.json. */
    @Synchronized
    fun update(id: String, change: (Recording) -> Recording): Recording? = get(id)?.let { change(it).also(::save) }

    fun finish(id: String, durationMs: Long, gaps: List<Gap>, interrupted: Boolean = false) =
        update(id) { it.copy(state = State.WAITING, durationMs = durationMs, stoppedAtMs = System.currentTimeMillis(), gaps = gaps, interrupted = interrupted) }

    fun delete(id: String) { dir(id).deleteRecursively() }

    fun deleteAudio(id: String) { audio(id).delete() }

    /**
     * Captures left in RECORDING by a killed app become sendable: the duration is read back
     * from the Ogg file, which is readable up to its last complete page.
     */
    fun finaliseUnfinished(activeId: String?): List<Recording> = list()
        .filter { it.state == State.RECORDING && it.id != activeId }
        .mapNotNull { r ->
            val file = audio(r.id)
            val info = if (file.isFile) OggScan.read(file) else null
            if (info == null || info.pages < 3) {
                delete(r.id)
                null
            } else {
                finish(r.id, info.durationMs, r.gaps, interrupted = true)
            }
        }

    companion object {
        const val AUDIO = "audio.ogg"
        private const val STATE = "state.json"
    }
}
