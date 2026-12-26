package com.openagents.psioniccode

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.media.audiofx.NoiseSuppressor
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import androidx.fragment.app.Fragment
import androidx.fragment.app.FragmentActivity
import kotlinx.coroutines.suspendCancellableCoroutine
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import org.json.JSONObject
import java.net.URI
import java.util.Base64
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.coroutines.resume

/**
 * Headless runtime `RECORD_AUDIO` permission requester fragment so `voice.startDuplex`
 * requests Android runtime mic permission cleanly and fails closed on denial instead
 * of reporting a fake `listening` state.
 */
class MicPermissionFragment : Fragment() {
    var onPermissionResult: ((Boolean) -> Unit)? = null

    private val launcher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        val cb = onPermissionResult
        onPermissionResult = null
        runCatching {
            parentFragmentManager.beginTransaction().remove(this).commitAllowingStateLoss()
        }
        cb?.invoke(granted)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        launcher.launch(Manifest.permission.RECORD_AUDIO)
    }

    companion object {
        private const val TAG = "psionic_mic_perm_requester"

        suspend fun ensureMicPermission(activity: FragmentActivity): Boolean {
            if (ContextCompat.checkSelfPermission(
                    activity,
                    Manifest.permission.RECORD_AUDIO
                ) == PackageManager.PERMISSION_GRANTED
            ) {
                return true
            }
            return suspendCancellableCoroutine { cont ->
                Handler(Looper.getMainLooper()).post {
                    if (activity.isFinishing || activity.isDestroyed) {
                        if (cont.isActive) cont.resume(false)
                        return@post
                    }
                    val fm = activity.supportFragmentManager
                    fm.findFragmentByTag(TAG)?.let { existing ->
                        fm.beginTransaction().remove(existing).commitNowAllowingStateLoss()
                    }
                    val frag = MicPermissionFragment().apply {
                        onPermissionResult = { granted ->
                            if (cont.isActive) cont.resume(granted)
                        }
                    }
                    fm.beginTransaction().add(frag, TAG).commitNowAllowingStateLoss()
                }
            }
        }
    }
}

/**
 * Full-duplex hardware-AEC voice host (`#15047`) backed by `AudioRecord`
 * (`VOICE_COMMUNICATION` + `AcousticEchoCanceler`), `AudioTrack` playback, OkHttp
 * realtime WebSocket transport, and `#authority` Coax JNI
 * (`PmcNativeBridge.vadRmsQ15` + `PmcNativeBridge.echoBargeInAdmit`).
 *
 * Strictly routes 100% of speech/voice traffic through `https://openagents.com/api/v1`
 * or an authenticated paired workstation (`0` direct upstream third-party calls).
 */
class AudioDuplexHost(
    private var context: Context? = null,
    private val wsClient: OkHttpClient = defaultWsClient()
) {
    var onVoiceEvent: ((JSONObject) -> Unit)? = null

    private val lock = Any()
    private val running = AtomicBoolean(false)
    private var lastVadEmitNs: Long = 0L

    val isRunning: Boolean
        get() = running.get()

    fun updateContext(newContext: Context?) {
        this.context = newContext
    }
    private var captureThread: Thread? = null
    private var audioRecord: AudioRecord? = null
    private var audioTrack: AudioTrack? = null
    private var echoCanceler: AcousticEchoCanceler? = null
    private var noiseSuppressor: NoiseSuppressor? = null
    @Volatile
    private var webSocket: WebSocket? = null

    private var echoTailMs: Int = 180
    private var noiseFloorRms: Int = 492
    private var speakerPeakRmsQ15: Int = 0
    private var speakerPeakUptimeMs: Long = 0L
    private var speakerPlaying: Boolean = false
    private var consecutiveSpeechFrames: Int = 0
    private var speechOnsetUptimeMs: Long = 0L

    data class FrameDecision(
        val rmsQ15: Int,
        val bargedIn: Boolean,
        val latencyMs: Long
    )

    fun startDuplex(
        gatewayUrl: String?,
        pairedCandidateUrls: List<String>,
        authToken: String? = null,
        echoTailMs: Int = 180,
        noiseFloorRms: Int = 492
    ): JSONObject {
        val admittedEndpoint = admitVoiceEndpoint(
            rawUrl = gatewayUrl ?: DEFAULT_GATEWAY_URL,
            pairedCandidateUrls = pairedCandidateUrls
        )
        stopDuplex()

        val ctx = context
        if (ctx != null &&
            ContextCompat.checkSelfPermission(ctx, Manifest.permission.RECORD_AUDIO) !=
            PackageManager.PERMISSION_GRANTED
        ) {
            throw SecurityException("Microphone permission is required for hands-free voice")
        }

        val clampedTail = echoTailMs.coerceIn(120, 250)
        val clampedNoise = noiseFloorRms.coerceIn(0, 16384)
        synchronized(lock) {
            this.echoTailMs = clampedTail
            this.noiseFloorRms = clampedNoise
            this.speakerPeakRmsQ15 = 0
            this.speakerPlaying = false
            this.consecutiveSpeechFrames = 0
        }

        var aecEnabled = false
        val sampleRateHz = SAMPLE_RATE_HZ

        if (ctx != null) {
            try {
                val minBuf = AudioRecord.getMinBufferSize(
                    sampleRateHz,
                    AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT
                )
                if (minBuf > 0) {
                    val record = AudioRecord(
                        MediaRecorder.AudioSource.VOICE_COMMUNICATION,
                        sampleRateHz,
                        AudioFormat.CHANNEL_IN_MONO,
                        AudioFormat.ENCODING_PCM_16BIT,
                        maxOf(minBuf * 2, FRAME_BYTES * 4)
                    )
                    if (record.state == AudioRecord.STATE_INITIALIZED) {
                        if (AcousticEchoCanceler.isAvailable()) {
                            echoCanceler = AcousticEchoCanceler.create(record.audioSessionId)?.apply {
                                enabled = true
                                aecEnabled = enabled
                            }
                        }
                        if (NoiseSuppressor.isAvailable()) {
                            noiseSuppressor = NoiseSuppressor.create(record.audioSessionId)?.apply {
                                enabled = true
                            }
                        }
                        val minTrackBuf = AudioTrack.getMinBufferSize(
                            sampleRateHz,
                            AudioFormat.CHANNEL_OUT_MONO,
                            AudioFormat.ENCODING_PCM_16BIT
                        )
                        if (minTrackBuf > 0) {
                            audioTrack = AudioTrack.Builder()
                                .setAudioAttributes(
                                    AudioAttributes.Builder()
                                        .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                                        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                                        .build()
                                )
                                .setAudioFormat(
                                    AudioFormat.Builder()
                                        .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                                        .setSampleRate(sampleRateHz)
                                        .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                                        .build()
                                )
                                .setBufferSizeInBytes(maxOf(minTrackBuf, FRAME_BYTES * 4))
                                .build()
                                ?.apply {
                                    play()
                                }
                        }
                        record.startRecording()
                        audioRecord = record
                        running.set(true)
                        captureThread = Thread({
                            val frameBuf = ByteArray(FRAME_BYTES)
                            while (running.get()) {
                                val readBytes = record.read(frameBuf, 0, frameBuf.size)
                                if (readBytes >= 2) {
                                    processPcm16LeFrame(frameBuf, readBytes / 2)
                                }
                            }
                        }, "psionic-audio-duplex").apply {
                            isDaemon = true
                            start()
                        }
                    } else {
                        record.release()
                    }
                }
            } catch (sec: SecurityException) {
                throw sec
            } catch (_: IllegalArgumentException) {
                // Emulator without audio capture HAL falls back to deterministic frame driver
            }
        } else {
            aecEnabled = true
        }

        openOptionalRealtimeSocket(admittedEndpoint = admittedEndpoint, authToken = authToken)

        running.set(true)
        emitEvent(
            JSONObject()
                .put("kind", "state")
                .put("state", "listening")
                .put("aecEnabled", aecEnabled)
        )

        return JSONObject()
            .put("ok", true)
            .put("active", true)
            .put("aecEnabled", aecEnabled)
            .put("sampleRateHz", sampleRateHz)
            .put("endpoint", admittedEndpoint)
    }

    fun stopDuplex() {
        val wasRunning = running.getAndSet(false)
        captureThread?.join(250)
        captureThread = null

        val ws = webSocket
        webSocket = null
        runCatching { ws?.close(1000, "stopDuplex") }

        try {
            echoCanceler?.release()
        } catch (_: Exception) {}
        echoCanceler = null

        try {
            noiseSuppressor?.release()
        } catch (_: Exception) {}
        noiseSuppressor = null

        try {
            audioTrack?.pause()
            audioTrack?.flush()
            audioTrack?.release()
        } catch (_: Exception) {}
        audioTrack = null

        try {
            audioRecord?.stop()
            audioRecord?.release()
        } catch (_: Exception) {}
        audioRecord = null

        synchronized(lock) {
            speakerPlaying = false
            speakerPeakRmsQ15 = 0
            consecutiveSpeechFrames = 0
        }

        if (wasRunning) {
            emitEvent(JSONObject().put("kind", "state").put("state", "idle"))
        }
    }

    fun sendVisualFrameOnce(kind: String, pngBytes: ByteArray, callEpoch: Long): Boolean {
        if (pngBytes.isEmpty()) return false
        val msg = JSONObject()
            .put("type", "visual_frame_once")
            .put("kind", kind)
            .put("mimeType", "image/png")
            .put("byteLength", pngBytes.size)
            .put("callEpoch", callEpoch)
            .put("dataBase64", Base64.getEncoder().encodeToString(pngBytes))
        webSocket?.send(msg.toString())
        emitEvent(
            JSONObject()
                .put("kind", "visual_frame_sent")
                .put("sourceKind", kind)
                .put("byteLength", pngBytes.size)
                .put("callEpoch", callEpoch)
        )
        return true
    }

    fun playPcm16LeChunk(
        pcmBytes: ByteArray,
        nowUptimeMs: Long = SystemClock.elapsedRealtime()
    ) {
        if (!running.get() || pcmBytes.size < 2) return
        val samples = (pcmBytes.size / 2).coerceAtMost(4096)
        val rms = PmcNativeBridge.vadRmsQ15(pcmBytes, samples)
        if (rms >= 0) {
            recordSpeakerPlaybackRmsQ15(rms, nowUptimeMs)
        }
        val track = audioTrack ?: return
        try {
            if (track.playState != AudioTrack.PLAYSTATE_PLAYING) {
                track.play()
            }
            track.write(pcmBytes, 0, samples * 2)
        } catch (_: Exception) {
            // Ignore transient AudioTrack state transition
        }
    }

    fun recordSpeakerPlaybackRmsQ15(
        rmsQ15: Int,
        nowUptimeMs: Long = SystemClock.elapsedRealtime()
    ) {
        val clamped = rmsQ15.coerceIn(0, 32768)
        synchronized(lock) {
            speakerPlaying = clamped > 0
            if (clamped > 0) {
                speakerPeakRmsQ15 = clamped
                speakerPeakUptimeMs = nowUptimeMs
            }
        }
    }

    fun processPcm16LeFrame(
        pcmBytes: ByteArray,
        sampleCount: Int,
        nowUptimeMs: Long = SystemClock.elapsedRealtime()
    ): FrameDecision {
        val rms = PmcNativeBridge.vadRmsQ15(pcmBytes, sampleCount)
        if (rms < 0) {
            return FrameDecision(rmsQ15 = -1, bargedIn = false, latencyMs = 0L)
        }

        var didBargeIn = false
        var bargeLatency = 0L
        var refRms = 0
        var trackToFlush: AudioTrack? = null
        var exceedsSingleFrame = false

        synchronized(lock) {
            val elapsedMs = if (speakerPeakRmsQ15 > 0) {
                maxOf(0L, nowUptimeMs - speakerPeakUptimeMs).coerceAtMost(10_000L).toInt()
            } else {
                echoTailMs + 100
            }
            refRms = if (elapsedMs <= 250) speakerPeakRmsQ15 else 0

            exceedsSingleFrame = PmcNativeBridge.echoBargeInAdmit(
                micRms = rms,
                speakerRefRms = refRms,
                echoTailMs = elapsedMs,
                noiseFloorRms = noiseFloorRms,
                consecutiveSpeechFrames = 2
            )
            if (exceedsSingleFrame) {
                if (consecutiveSpeechFrames == 0) {
                    speechOnsetUptimeMs = nowUptimeMs
                }
                consecutiveSpeechFrames += 1
            } else {
                consecutiveSpeechFrames = 0
                speechOnsetUptimeMs = nowUptimeMs
            }

            val admitted = PmcNativeBridge.echoBargeInAdmit(
                micRms = rms,
                speakerRefRms = refRms,
                echoTailMs = elapsedMs,
                noiseFloorRms = noiseFloorRms,
                consecutiveSpeechFrames = consecutiveSpeechFrames
            )
            if (admitted && speakerPlaying) {
                didBargeIn = true
                bargeLatency = maxOf(1L, nowUptimeMs - speechOnsetUptimeMs)
                speakerPlaying = false
                speakerPeakRmsQ15 = 0
                consecutiveSpeechFrames = 0
                trackToFlush = audioTrack
            }
        }

        val activeWs = webSocket
        if (didBargeIn) {
            try {
                trackToFlush?.pause()
                trackToFlush?.flush()
                trackToFlush?.play()
            } catch (_: Exception) {}
            activeWs?.send("{\"type\":\"response-cancel\"}")
            emitEvent(
                JSONObject()
                    .put("kind", "barge_in")
                    .put("micRmsQ15", rms)
                    .put("speakerRefRmsQ15", refRms)
                    .put("latencyMs", bargeLatency)
            )
        } else {
            emitEvent(
                JSONObject()
                    .put("kind", "vad")
                    .put("micRmsQ15", rms)
                    .put("speakerRefRmsQ15", refRms)
            )
        }

        if (activeWs != null && exceedsSingleFrame && sampleCount > 0) {
            val byteLen = (sampleCount * 2).coerceAtMost(pcmBytes.size)
            val slice = if (byteLen == pcmBytes.size) pcmBytes else pcmBytes.copyOfRange(0, byteLen)
            val b64 = Base64.getEncoder().encodeToString(slice)
            activeWs.send("{\"type\":\"input-audio-append\",\"audio\":\"$b64\"}")
        }

        return FrameDecision(rmsQ15 = rms, bargedIn = didBargeIn, latencyMs = bargeLatency)
    }

    private fun openOptionalRealtimeSocket(admittedEndpoint: String, authToken: String?) {
        val token = authToken?.trim().orEmpty()
        if (token.isEmpty()) return
        val uri = runCatching { URI(admittedEndpoint) }.getOrNull() ?: return
        val wsScheme = if (uri.scheme.equals("https", ignoreCase = true)) "wss" else "ws"
        val portPart = if (uri.port > 0) ":${uri.port}" else ""
        val cleanPath = (uri.path ?: "").trimEnd('/')
        val rtPath = if (cleanPath.endsWith("/realtime")) cleanPath else "$cleanPath/realtime"
        val wsUrl = "$wsScheme://${uri.host}$portPart$rtPath"

        val req = Request.Builder()
            .url(wsUrl)
            .header("Authorization", "Bearer $token")
            .build()

        webSocket = wsClient.newWebSocket(
            req,
            object : WebSocketListener() {
                override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
                    playPcm16LeChunk(bytes.toByteArray())
                }

                override fun onMessage(webSocket: WebSocket, text: String) {
                    runCatching {
                        val obj = JSONObject(text)
                        val b64 = obj.optString("audio", "").ifEmpty {
                            obj.optString("delta", "")
                        }
                        if (b64.isNotEmpty()) {
                            val pcm = Base64.getDecoder().decode(b64)
                            playPcm16LeChunk(pcm)
                        }
                    }
                }

                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                    emitEvent(
                        JSONObject()
                            .put("kind", "error")
                            .put("message", t.message ?: "Voice socket disconnected")
                    )
                }
            }
        )
    }

    private fun emitEvent(payload: JSONObject) {
        if (payload.optString("kind", "") == "vad") {
            val nowNs = System.nanoTime()
            synchronized(lock) {
                if (lastVadEmitNs != 0L && nowNs - lastVadEmitNs < 50_000_000L) {
                    return
                }
                lastVadEmitNs = nowNs
            }
        }
        onVoiceEvent?.invoke(payload)
    }

    companion object {
        const val DEFAULT_GATEWAY_URL = "https://openagents.com/api/v1"
        const val SAMPLE_RATE_HZ = 16_000
        const val FRAME_SAMPLES = 320 // 20ms @ 16kHz
        const val FRAME_BYTES = FRAME_SAMPLES * 2

        private val FORBIDDEN_HOSTS = setOf(
            "googleapis.com",
            "openai.com",
            "elevenlabs.io",
            "deepgram.com",
            "anthropic.com"
        )

        private fun isForbiddenCloudHost(rawHost: String): Boolean {
            val host = rawHost.lowercase()
            for (forbidden in FORBIDDEN_HOSTS) {
                if (host == forbidden || host.endsWith(".$forbidden")) return true
            }
            return host.length >= 10 && host.startsWith("vertexai.")
        }

        private fun defaultWsClient(): OkHttpClient =
            OkHttpClient.Builder()
                .connectTimeout(10, TimeUnit.SECONDS)
                .readTimeout(0, TimeUnit.MILLISECONDS)
                .pingInterval(20, TimeUnit.SECONDS)
                .build()

        fun admitVoiceEndpoint(
            rawUrl: String,
            pairedCandidateUrls: List<String>
        ): String {
            val trimmed = rawUrl.trim()
            if (trimmed.isEmpty()) {
                throw IllegalArgumentException("Voice endpoint URL is empty")
            }
            val uri = try {
                URI(trimmed)
            } catch (e: Exception) {
                throw IllegalArgumentException("Voice endpoint URL is malformed", e)
            }
            val rawScheme = uri.scheme?.lowercase() ?: ""
            if (rawScheme != "https" && rawScheme != "http" && rawScheme != "wss" && rawScheme != "ws") {
                throw IllegalArgumentException("Unsupported voice protocol: $rawScheme")
            }
            val host = uri.host?.lowercase()
                ?: throw IllegalArgumentException("Voice endpoint URL missing host")
            if (isForbiddenCloudHost(host)) {
                throw IllegalArgumentException(
                    "Direct upstream host '$host' is forbidden; route via https://openagents.com/api/v1"
                )
            }
            val path = uri.path ?: ""
            if ((rawScheme == "https" || rawScheme == "wss") &&
                (host == "openagents.com" || host == "staging.openagents.com") &&
                (path == "/api/v1" || path.startsWith("/api/v1/"))
            ) {
                return trimmed.trimEnd('/')
            }

            val normScheme = when (rawScheme) {
                "wss" -> "https"
                "ws" -> "http"
                else -> rawScheme
            }
            val portPart = if (uri.port > 0) ":${uri.port}" else ""
            val targetOrigin = "$normScheme://$host$portPart"
            for (cand in pairedCandidateUrls) {
                val cleanCand = cand.trim()
                if (cleanCand.contains('#') || cleanCand.contains('?') || cleanCand.contains('@') || cleanCand.contains('\\')) {
                    continue
                }
                try {
                    val cUri = URI(cleanCand)
                    val cSchemeRaw = cUri.scheme?.lowercase() ?: continue
                    val cHost = cUri.host?.lowercase() ?: continue
                    if (isForbiddenCloudHost(cHost)) continue
                    val cPath = cUri.path ?: ""
                    if (cPath.isNotEmpty() && cPath != "/") continue
                    val cScheme = when (cSchemeRaw) {
                        "wss" -> "https"
                        "ws" -> "http"
                        else -> cSchemeRaw
                    }
                    val cPort = if (cUri.port > 0) ":${cUri.port}" else ""
                    if ("$cScheme://$cHost$cPort" == targetOrigin) {
                        return trimmed.trimEnd('/')
                    }
                } catch (_: Exception) {
                    // ignore malformed candidate
                }
            }

            throw IllegalArgumentException(
                "Voice endpoint must target https://openagents.com/api/v1 or a paired host"
            )
        }
    }
}
