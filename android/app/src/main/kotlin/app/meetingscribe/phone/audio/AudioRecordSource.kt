package app.meetingscribe.phone.audio

import android.annotation.SuppressLint
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioRecordingConfiguration
import android.media.MediaRecorder
import android.os.Handler
import android.os.Looper

/** The phone's microphone at 16 kHz mono; needs RECORD_AUDIO granted before [start]. */
class AudioRecordSource(private val audioManager: AudioManager) : PcmSource {
    override val sampleRate = 16_000

    @Volatile
    override var silenced = false
        private set

    private var record: AudioRecord? = null
    private var callback: AudioManager.AudioRecordingCallback? = null

    @SuppressLint("MissingPermission")
    override fun start() {
        val minBuffer = AudioRecord.getMinBufferSize(sampleRate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        // A second of headroom so a slow disk write never overruns the microphone's ring buffer.
        val r = AudioRecord(
            MediaRecorder.AudioSource.VOICE_RECOGNITION, sampleRate, AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT, maxOf(minBuffer, sampleRate * 2),
        )
        if (r.state != AudioRecord.STATE_INITIALIZED) {
            // CaptureRecorder retries start() while the microphone is lost; each failed attempt would leak a native recorder.
            r.release()
            error("microphone unavailable")
        }
        val cb = object : AudioManager.AudioRecordingCallback() {
            override fun onRecordingConfigChanged(configs: List<AudioRecordingConfiguration>) {
                val mine = configs.firstOrNull { it.clientAudioSessionId == r.audioSessionId }
                silenced = mine?.isClientSilenced == true
            }
        }
        audioManager.registerAudioRecordingCallback(cb, Handler(Looper.getMainLooper()))
        callback = cb
        record = r
        r.startRecording()
    }

    override fun read(buffer: ShortArray): Int {
        val r = record ?: return PcmSource.ERROR
        val n = r.read(buffer, 0, buffer.size)
        return if (n < 0) PcmSource.ERROR else n
    }

    override fun stop() {
        callback?.let { audioManager.unregisterAudioRecordingCallback(it) }
        callback = null
        record?.apply { runCatching { stop() }; release() }
        record = null
        silenced = false
    }
}
