package com.openagents.psioniccode

import android.Manifest
import android.app.ActivityManager
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.MediaRecorder
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import androidx.core.content.ContextCompat
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileInputStream
import java.io.RandomAccessFile
import java.security.MessageDigest
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

/**
 * Native main-app coordinator for Coalesce Native Voice on Android (`OpenAgentsInc/openagents#15073`).
 *
 * - Zero OS cloud-speech / Zero GMS dependency: runs 100% self-contained on
 *   GrapheneOS, AOSP, and Airplane-mode Android via `@psionic/whisper` (`pmc_voice_*`).
 * - Stores verified `ggml` `q5_1` / `.en` packs under `context.noBackupFilesDir/psionic-models/voice`
 *   with resumable OkHttp `Range` downloads + streaming `SHA-256` + `#authority` `voiceAdmitModelPin`.
 * - Captures `VOICE_RECOGNITION` mono PCM16 (`16 kHz`, falling back cleanly to `48 kHz` / `44.1 kHz`
 *   Bluetooth HFP / BLE Audio resampled via Kaiser-windowed sinc in `pmc_voice_push_pcm_i16`),
 *   supports `PSIONIC_AUDIO_FIXTURE` deterministic WAV ingestion, holds `FLAG_KEEP_SCREEN_ON`
 *   strictly during `{opening, listening, transcribing}`, finishes-and-transcribes on transient/permanent
 *   `AudioFocus` loss, and coalesces `__psionicMobileVoiceEvent` telemetry to `<= 20 Hz` (`50 ms`).
 */
class PsionicVoiceHost(
    private var appContext: Context? = null,
    private val explicitStorageRoot: File? = null,
    private val isDebugBuild: Boolean = true,
    val audioDuplex: AudioDuplexHost = AudioDuplexHost(appContext),
    private val httpClient: OkHttpClient = defaultDownloadClient()
) {
    data class VoiceModelSpec(
        val modelId: String,
        val label: String,
        val family: String,
        val fileName: String,
        val expectedBytes: Long,
        val expectedSha256: String,
        val multilingual: Boolean,
        val minHeadroomBytes: Long
    )

    companion object {
        const val DEFAULT_MODEL_ID = "psionic-whisper-tiny-q5_1"
        const val RECOMMENDED_PARAKEET_MODEL_ID = "psionic-parakeet-tdt-110m-q8"
        const val PRO_PARAKEET_MODEL_ID = "psionic-parakeet-tdt-0.6b-v3-q8"
        const val NEMOTRON_STREAMING_MODEL_ID = "psionic-nemotron-streaming-en-q8"
        const val MIN_TELEMETRY_INTERVAL_NS = 50_000_000L // 50 ms => <= 20 Hz max WebView telemetry rate
        const val PARTIAL_POLL_INTERVAL_NS = 650_000_000L // 650 ms live partial window poll
        const val MAX_VOCABULARY_ENTRIES = 64
        const val MAX_VOCABULARY_TERM_CHARS = 64
        const val MAX_VOCABULARY_SOUNDS_CHARS = 192
        const val MAX_VOCABULARY_TSV_BYTES = 65_536

        internal fun sanitizeVocabularyField(raw: String, maxChars: Int): String {
            val sb = StringBuilder(minOf(raw.length, maxChars))
            for (ch in raw) {
                if (ch == '\r' || ch == '\n' || ch == '\u0000') continue
                sb.append(ch)
            }
            val trimmed = sb.toString().trim()
            return if (trimmed.length <= maxChars) trimmed else trimmed.substring(0, maxChars).trim()
        }

        internal fun buildSanitizedVocabularyTsv(
            customLines: List<String>,
            repoTerms: List<String>
        ): String {
            val lines = ArrayList<String>(MAX_VOCABULARY_ENTRIES)
            val seen = HashSet<String>()
            var totalBytes = 0
            for (raw in customLines + repoTerms) {
                if (lines.size >= MAX_VOCABULARY_ENTRIES) break
                val tabIdx = raw.indexOf('\t')
                val rawTerm = if (tabIdx >= 0) raw.substring(0, tabIdx) else raw
                val rawSounds = if (tabIdx >= 0) raw.substring(tabIdx + 1) else ""
                val term = sanitizeVocabularyField(rawTerm, MAX_VOCABULARY_TERM_CHARS)
                if (term.isEmpty() || term.startsWith("#")) continue
                val key = term.lowercase()
                if (seen.contains(key)) continue
                val sounds = sanitizeVocabularyField(rawSounds, MAX_VOCABULARY_SOUNDS_CHARS)
                val line = if (sounds.isEmpty()) term else "$term\t$sounds"
                val lineBytes = line.toByteArray(Charsets.UTF_8).size + if (lines.isEmpty()) 0 else 1
                if (totalBytes + lineBytes > MAX_VOCABULARY_TSV_BYTES) continue
                seen.add(key)
                lines.add(line)
                totalBytes += lineBytes
            }
            return lines.joinToString("\n")
        }

        /** Process-wide monotonic utterance epoch matching `pmc_voice.c`'s static cancel fence. */
        private val processEpochCounter = AtomicLong(0L)

        private val CANDIDATE_DEFAULT_BASE_URLS = listOf(
            "https://huggingface.co/OpenAgents/psionic-voice/resolve/main/",
            "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/",
            "https://huggingface.co/OpenAgents/psionic-whisper/resolve/main/",
            "https://downloads.openagents.com/voice/"
        )

        private val CAPTURE_RATES_HZ = intArrayOf(16_000, 48_000, 44_100, 24_000, 8_000)

        val MODEL_CATALOG: List<VoiceModelSpec> = listOf(
            VoiceModelSpec(
                modelId = "psionic-parakeet-tdt-110m-q8",
                label = "Parakeet 110M Q8",
                family = "psionic_parakeet",
                fileName = "psionic-parakeet-tdt-110m-q8.pq8",
                expectedBytes = 122_847_232L,
                expectedSha256 = "6f85c0e80b10be76b7762e4bc5a670cf6ff17f0b3281c2db298129ed11bb3b66",
                multilingual = false,
                minHeadroomBytes = 350_000_000L
            ),
            VoiceModelSpec(
                modelId = "psionic-parakeet-tdt-0.6b-v3-q8",
                label = "Parakeet 0.6B v3 Q8",
                family = "psionic_parakeet",
                fileName = "psionic-parakeet-tdt-0.6b-v3-q8.pq8",
                expectedBytes = 670_416_896L,
                expectedSha256 = "69f988655dcbe6e20f69754d3b0b4b83ac1980478669fdac303ca14bcc135cc1",
                multilingual = true,
                minHeadroomBytes = 1_200_000_000L
            ),
            VoiceModelSpec(
                modelId = "psionic-nemotron-streaming-en-q8",
                label = "Nemotron Stream Q8",
                family = "psionic_nemotron",
                fileName = "psionic-nemotron-streaming-en-q8.pq8",
                expectedBytes = 658_898_944L,
                expectedSha256 = "65c7bcc5bfebb7a48161fd6c5cbedc1eb70d5d47f0658f8c136c78d2f6b598b9",
                multilingual = false,
                minHeadroomBytes = 1_200_000_000L
            ),
            VoiceModelSpec(
                modelId = "psionic-whisper-tiny-q5_1",
                label = "Whisper Tiny Q5_1",
                family = "psionic_whisper",
                fileName = "ggml-tiny-q5_1.bin",
                expectedBytes = 32_152_673L,
                expectedSha256 = "818710568da3ca15689e31a743197b520007872ff9576237bda97bd1b469c3d7",
                multilingual = true,
                minHeadroomBytes = 67_108_864L
            ),
            VoiceModelSpec(
                modelId = "psionic-whisper-tiny-en",
                label = "Whisper Tiny English",
                family = "psionic_whisper",
                fileName = "ggml-tiny.en.bin",
                expectedBytes = 77_704_715L,
                expectedSha256 = "921e4cf8686fdd993dcd081a5da5b6c365bfde1162e72b08d75ac75289920b1f",
                multilingual = false,
                minHeadroomBytes = 67_108_864L
            ),
            VoiceModelSpec(
                modelId = "psionic-whisper-base-q5_1",
                label = "Whisper Base Q5_1",
                family = "psionic_whisper",
                fileName = "ggml-base-q5_1.bin",
                expectedBytes = 59_707_625L,
                expectedSha256 = "422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898",
                multilingual = true,
                minHeadroomBytes = 67_108_864L
            ),
            VoiceModelSpec(
                modelId = "psionic-whisper-small-q5_1",
                label = "Whisper Small Q5_1",
                family = "psionic_whisper",
                fileName = "ggml-small-q5_1.bin",
                expectedBytes = 190_085_487L,
                expectedSha256 = "ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb",
                multilingual = true,
                minHeadroomBytes = 350_000_000L
            )
        )

        fun findModelSpec(modelId: String?): VoiceModelSpec? {
            val target = modelId?.trim()?.takeIf { it.isNotEmpty() } ?: return null
            return MODEL_CATALOG.firstOrNull { it.modelId == target }
        }

        private fun defaultDownloadClient(): OkHttpClient =
            OkHttpClient.Builder()
                .connectTimeout(30, TimeUnit.SECONDS)
                .readTimeout(120, TimeUnit.SECONDS)
                .build()
    }

    private data class PackRuntimeState(
        var state: String = "not_downloaded",
        var downloadedBytes: Long = 0L,
        var sha256Verified: Boolean = false,
        var error: String? = null
    )

    var onVoiceEvent: ((JSONObject) -> Unit)? = null
    var onKeepScreenOnChanged: ((Boolean) -> Unit)? = null

    /** Optional test hooks for deterministic unit testing without physical mic hardware or models. */
    var audioFixturePathOverride: String? = null
    var externalTranscriptOverrideForTests: String? = null
    var decodeDelayHookForTests: (suspend (Long) -> Unit)? = null

    private val lock = Any()
    private val workerScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val captureRunning = AtomicBoolean(false)
    private val partialPollInFlight = AtomicBoolean(false)

    private val packStates = LinkedHashMap<String, PackRuntimeState>().apply {
        for (spec in MODEL_CATALOG) {
            put(spec.modelId, PackRuntimeState())
        }
    }

    private var activeModelId: String = DEFAULT_MODEL_ID
    private var preferredBackendCode: Int = PmcNativeBridge.VOICE_BACKEND_AUTO
    private var dictationState: String = "idle"
    private var dictationMode: String = "hold"
    private var activeStyleMode: Int = PmcNativeBridge.VOICE_STYLE_CODE
    private var activeNoiseFloorQ15: Long = 492L
    private var activeEpoch: Long = 0L
    private var cancelledEpoch: Long = 0L
    private var micPermissionDenied: Boolean = false
    private var keepScreenOnActive: Boolean = false
    private var lastDecodeMs: Double? = null
    private var lastRtf: Double? = null
    private val recentRtfPermille = ArrayList<Int>(5)
    private var lastError: String? = null
    private var lastStablePartial: String = ""
    private var lastTentativePartial: String = ""
    private var lastTelemetryEmitNs: Long = 0L
    private var lastPartialPollNs: Long = 0L
    private var vocabularyEntries: List<String> = emptyList()
    var availHeadroomOverrideForTests: Long? = null
    var meteredCellularOverrideForTests: Boolean? = null

    private var captureThread: Thread? = null
    private var audioRecord: AudioRecord? = null
    private var audioFocusRequest: AudioFocusRequest? = null

    private val audioFocusListener = AudioManager.OnAudioFocusChangeListener { focusChange ->
        if (focusChange == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT ||
            focusChange == AudioManager.AUDIOFOCUS_LOSS
        ) {
            onAudioFocusInterrupted(focusChange)
        }
    }

    init {
        audioDuplex.onVoiceEvent = { ev ->
            val kind = ev.optString("kind", "")
            emitVoiceEvent(ev, coalesceTelemetry = kind == "vad")
        }
        loadPersistedVocabulary()
        refreshVerifiedPacksOnDisk()
    }

    val isVoiceBusy: Boolean
        get() = synchronized(lock) {
            dictationState in setOf("opening", "listening", "transcribing") || audioDuplex.isRunning
        }

    fun updateContext(context: Context?) {
        val appCtx = context?.applicationContext
        this.appContext = appCtx
        this.audioDuplex.updateContext(appCtx)
        loadPersistedVocabulary()
        refreshVerifiedPacksOnDisk()
    }

    fun voiceModelsDirectory(createIfNeeded: Boolean): File {
        val base = explicitStorageRoot
            ?: appContext?.noBackupFilesDir
            ?: File(System.getProperty("java.io.tmpdir", "/tmp"), "psionic-nobackup-voice-test")
        val dir = File(File(base, "psionic-models"), "voice")
        if (createIfNeeded && !dir.exists()) {
            dir.mkdirs()
        }
        return dir
    }

    fun noteMicPermissionDenied() {
        synchronized(lock) {
            micPermissionDenied = true
        }
    }

    /**
     * Triggered from `MainActivity.onAudioFocusInterrupted` or `AudioManager.OnAudioFocusChangeListener`:
     * finishes and transcribes speech captured up to the interruption rather than discarding it.
     */
    fun onAudioFocusInterrupted(focusChange: Int) {
        val _ignore = focusChange
        val epochToFinish = synchronized(lock) {
            if (dictationState == "listening" && activeEpoch > 0L) activeEpoch else 0L
        }
        if (epochToFinish > 0L) {
            workerScope.launch {
                runCatching { finishDictation(epoch = epochToFinish, heldMs = null) }
            }
        }
    }

    /**
     * Triggered from `MainActivity.onStop()`: releases `FLAG_KEEP_SCREEN_ON` unconditionally,
     * aborts active mic capture & zeroizes native PCM scratch (`pmc_voice_clear`), and drains GPU.
     */
    fun handleAppBackgrounded() {
        val epochToCancel = synchronized(lock) {
            if (dictationState in setOf("opening", "listening")) activeEpoch else 0L
        }
        if (epochToCancel > 0L) {
            cancelDictation(epochToCancel, reason = "backgrounded")
        } else {
            updateKeepScreenOnLocked(false)
            PmcNativeBridge.voiceClear()
        }
        PmcNativeBridge.voiceNotifyBackgroundDrain(150.0)
    }

    fun handleAppForegrounded() {
        PmcNativeBridge.voiceNotifyForegroundResume()
    }

    private fun updateDictationStateLocked(newState: String) {
        dictationState = newState
        val keepOn = newState in setOf("opening", "listening", "transcribing")
        updateKeepScreenOnLocked(keepOn)
    }

    private fun updateKeepScreenOnLocked(keepOn: Boolean) {
        if (keepScreenOnActive != keepOn || !keepOn) {
            keepScreenOnActive = keepOn
            onKeepScreenOnChanged?.invoke(keepOn)
        }
    }

    private fun resolveMicPermission(): String {
        val ctx = appContext ?: return "authorized"
        if (!resolveAudioFixturePath().isNullOrEmpty()) return "authorized"
        return if (ContextCompat.checkSelfPermission(
                ctx,
                Manifest.permission.RECORD_AUDIO
            ) == PackageManager.PERMISSION_GRANTED
        ) {
            synchronized(lock) { micPermissionDenied = false }
            "authorized"
        } else {
            val denied = synchronized(lock) { micPermissionDenied }
            if (denied) "denied" else "prompt"
        }
    }

    private fun resolveAudioFixturePath(): String? {
        audioFixturePathOverride?.trim()?.takeIf { it.isNotEmpty() }?.let { return it }
        System.getProperty("PSIONIC_AUDIO_FIXTURE")?.trim()?.takeIf { it.isNotEmpty() }?.let { return it }
        System.getenv("PSIONIC_AUDIO_FIXTURE")?.trim()?.takeIf { it.isNotEmpty() }?.let { return it }
        return null
    }

    private fun backendCode(raw: String?): Int? = when (raw?.lowercase()) {
        "auto" -> PmcNativeBridge.VOICE_BACKEND_AUTO
        "metal" -> PmcNativeBridge.VOICE_BACKEND_METAL
        "neon" -> PmcNativeBridge.VOICE_BACKEND_NEON
        else -> null
    }

    private fun backendName(code: Int): String = when (code) {
        PmcNativeBridge.VOICE_BACKEND_METAL -> "metal"
        PmcNativeBridge.VOICE_BACKEND_NEON -> "neon"
        else -> "auto"
    }

    private fun styleCode(raw: String?): Int = when (raw?.lowercase()) {
        "prose" -> PmcNativeBridge.VOICE_STYLE_PROSE
        "verbatim" -> PmcNativeBridge.VOICE_STYLE_VERBATIM
        else -> PmcNativeBridge.VOICE_STYLE_CODE
    }

    private fun styleName(code: Int): String = when (code) {
        PmcNativeBridge.VOICE_STYLE_PROSE -> "prose"
        PmcNativeBridge.VOICE_STYLE_VERBATIM -> "verbatim"
        else -> "code"
    }

    private fun sampleAvailableHeadroomBytes(): Long {
        availHeadroomOverrideForTests?.let { return it }
        val ctx = appContext
        if (ctx != null) {
            try {
                val am = ctx.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
                if (am != null) {
                    val info = ActivityManager.MemoryInfo()
                    am.getMemoryInfo(info)
                    if (info.availMem > 0L) {
                        return info.availMem.coerceAtMost(16L * 1024L * 1024L * 1024L)
                    }
                }
            } catch (_: Exception) {
                // Fall back to native /proc/meminfo sampler
            }
        }
        return PmcNativeBridge.voiceSampleAvailHeadroomBytes()
    }

    private fun isMeteredCellularOnly(): Boolean {
        meteredCellularOverrideForTests?.let { return it }
        val ctx = appContext ?: return false
        return try {
            val cm = ctx.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return false
            val net = cm.activeNetwork ?: return false
            val caps = cm.getNetworkCapabilities(net) ?: return false
            val hasUnmeteredTransport = caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) ||
                caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)
            caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) &&
                !hasUnmeteredTransport &&
                !caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED)
        } catch (_: Exception) {
            false
        }
    }

    private fun sha256Hex(file: File): Pair<String, Long> {
        val md = MessageDigest.getInstance("SHA-256")
        var total = 0L
        val buf = ByteArray(1024 * 1024)
        FileInputStream(file).use { fis ->
            while (true) {
                val n = fis.read(buf)
                if (n <= 0) break
                md.update(buf, 0, n)
                total += n.toLong()
            }
        }
        val hex = md.digest().joinToString("") { "%02x".format(it) }
        return hex to total
    }

    private fun verifyChunks64mIfPinned(modelId: String, file: File): Boolean {
        val chunkCount = PmcNativeBridge.voiceChunk64mCount(modelId)
        if (chunkCount <= 0) return true
        val sliceCap = 67_108_864
        val buf = ByteArray(1024 * 1024)
        FileInputStream(file).use { fis ->
            for (idx in 0 until chunkCount) {
                val md = MessageDigest.getInstance("SHA-256")
                var rem = sliceCap
                while (rem > 0) {
                    val n = fis.read(buf, 0, minOf(rem, buf.size))
                    if (n <= 0) break
                    md.update(buf, 0, n)
                    rem -= n
                }
                val chunkHex = md.digest().joinToString("") { "%02x".format(it) }
                if (!PmcNativeBridge.voiceAdmitChunk64m(modelId, idx, chunkHex)) {
                    return false
                }
            }
        }
        return true
    }

    private fun refreshVerifiedPacksOnDisk() {
        val dir = voiceModelsDirectory(createIfNeeded = false)
        for (spec in MODEL_CATALOG) {
            val finalFile = File(dir, spec.fileName)
            val partFile = File(dir, spec.fileName + ".part")
            synchronized(lock) {
                val st = packStates.getOrPut(spec.modelId) { PackRuntimeState() }
                if (st.state == "downloading" || st.state == "verifying" || st.state == "loading") {
                    return@synchronized
                }
                when {
                    finalFile.isFile && finalFile.length() == spec.expectedBytes -> {
                        st.downloadedBytes = spec.expectedBytes
                        st.sha256Verified = true
                        st.state = "ready"
                        st.error = null
                    }
                    partFile.isFile -> {
                        st.downloadedBytes = partFile.length().coerceAtMost(spec.expectedBytes)
                        st.sha256Verified = false
                        if (st.state != "error") st.state = "not_downloaded"
                    }
                    else -> {
                        st.downloadedBytes = 0L
                        st.sha256Verified = false
                        if (st.state != "error") st.state = "not_downloaded"
                    }
                }
            }
        }
    }

    fun getStatus(preferredBackend: String? = null): JSONObject {
        synchronized(lock) {
            backendCode(preferredBackend)?.let { preferredBackendCode = it }
        }
        refreshVerifiedPacksOnDisk()

        val loaded = PmcNativeBridge.voiceIsModelLoaded()
        val nativeLoadedId = PmcNativeBridge.voiceLoadedModelId()
        val nativeBackend = PmcNativeBridge.voiceActiveBackendId().ifEmpty { "none" }
        val storageDir = voiceModelsDirectory(createIfNeeded = false)
        val micPerm = resolveMicPermission()

        var actId: String
        var prefMode: String
        var dictState: String
        var curEpoch: Long
        var vocabSize: Int
        var decMs: Double?
        var rtf: Double?
        var rtfSnap: IntArray
        var err: String?
        val modelsArr = JSONArray()

        synchronized(lock) {
            if (loaded && nativeLoadedId.isNotEmpty()) {
                activeModelId = nativeLoadedId
            }
            actId = activeModelId
            prefMode = backendName(preferredBackendCode)
            dictState = dictationState
            curEpoch = activeEpoch
            vocabSize = vocabularyEntries.size
            decMs = lastDecodeMs
            rtf = lastRtf
            rtfSnap = recentRtfPermille.toIntArray()
            err = lastError

            for (spec in MODEL_CATALOG) {
                val st = packStates[spec.modelId] ?: PackRuntimeState()
                val chunkCnt = PmcNativeBridge.voiceChunk64mCount(spec.modelId)
                val summary = JSONObject()
                    .put("modelId", spec.modelId)
                    .put("label", spec.label)
                    .put("family", spec.family)
                    .put("sizeBytes", spec.expectedBytes)
                    .put("downloadedBytes", st.downloadedBytes)
                    .put("state", st.state)
                    .put("sha256Verified", st.sha256Verified)
                    .put("sha256", spec.expectedSha256)
                    .put("chunkCount", chunkCnt)
                    .put("minHeadroomBytes", spec.minHeadroomBytes)
                    .put("multilingual", spec.multilingual)
                    .put("builtInZeroDownload", false)
                    .put("active", spec.modelId == actId)
                if (!st.error.isNullOrEmpty()) {
                    summary.put("error", st.error)
                }
                modelsArr.put(summary)
            }
        }

        var medianRtf5: Double? = null
        var downgradeRec = false
        if (rtfSnap.size >= 5) {
            val tail = rtfSnap.takeLast(5)
            val sorted = tail.sorted()
            medianRtf5 = sorted[2].toDouble() / 1000.0
            downgradeRec = PmcNativeBridge.voiceRecommendDowngrade110m(
                actId, tail[0], tail[1], tail[2], tail[3], tail[4]
            )
        }

        val out = JSONObject()
            .put("activeModelId", actId)
            .put("recommendedModelId", RECOMMENDED_PARAKEET_MODEL_ID)
            .put("preferredBackend", prefMode)
            .put("activeBackend", nativeBackend)
            .put("detectedLanguage", PmcNativeBridge.voiceLastDetectedLanguage())
            .put("micPermission", micPerm)
            .put("dictationState", dictState)
            .put("activeEpoch", curEpoch)
            .put("duplexActive", audioDuplex.isRunning)
            .put("appleSpeechOnDeviceAvailable", false)
            .put("storagePath", storageDir.absolutePath)
            .put("excludedFromBackup", true)
            .put("cleanMmapBytes", PmcNativeBridge.voiceCleanMmapBytes())
            .put("dirtyRssBytes", PmcNativeBridge.voiceSampleDirtyRssBytes())
            .put("availHeadroomBytes", sampleAvailableHeadroomBytes())
            .put("bgDrainCount", PmcNativeBridge.voiceBgDrainCount())
            .put("meteredNetwork", isMeteredCellularOnly())
            .put("modelChoiceDowngradeRecommended", downgradeRec)
            .put("vocabularyCount", vocabSize)
            .put("models", modelsArr)
        if (medianRtf5 != null) out.put("medianRtf5", medianRtf5)
        if (rtf != null) out.put("lastRtf", rtf)
        if (decMs != null) out.put("lastDecodeMs", decMs)
        if (!err.isNullOrEmpty()) out.put("lastError", err)
        return out
    }

    private fun seedModelIfPresent(spec: VoiceModelSpec, seedLocalPath: String) {
        val src = File(seedLocalPath.trim())
        if (!src.exists()) return
        val srcFile = when {
            src.isFile -> src
            src.isDirectory -> File(src, spec.fileName)
            else -> return
        }
        if (!srcFile.isFile) return
        val dstDir = voiceModelsDirectory(createIfNeeded = true)
        val dstFile = File(dstDir, spec.fileName)
        if (dstFile.isFile && dstFile.length() == spec.expectedBytes) {
            val (hex, len) = sha256Hex(dstFile)
            if (PmcNativeBridge.voiceAdmitModelPin(spec.modelId, hex, len)) return
        }
        srcFile.copyTo(dstFile, overwrite = true)
    }

    private fun resolveDownloadUrl(spec: VoiceModelSpec, baseUrlOverride: String?): String {
        val explicit = baseUrlOverride?.trim()?.takeIf { it.isNotEmpty() }
        if (explicit != null) {
            val fullUrl = if (explicit.endsWith(".bin") || explicit.endsWith(".pq8")) {
                explicit
            } else if (explicit.endsWith("/")) {
                explicit + spec.fileName
            } else {
                "$explicit/${spec.fileName}"
            }
            if (!PmcNativeBridge.voiceAdmitDownloadUrl(isDebugBuild, fullUrl)) {
                throw SecurityException("#authority rejected voice download URL: $fullUrl")
            }
            return fullUrl
        }
        val preferredBases = if (spec.family == "psionic_whisper") {
            listOf(
                "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/",
                "https://huggingface.co/OpenAgents/psionic-whisper/resolve/main/",
                "https://downloads.openagents.com/voice/"
            )
        } else {
            CANDIDATE_DEFAULT_BASE_URLS
        }
        for (base in preferredBases) {
            val candidate = base + spec.fileName
            if (PmcNativeBridge.voiceAdmitDownloadUrl(isDebugBuild, candidate)) {
                return candidate
            }
        }
        val fallback = CANDIDATE_DEFAULT_BASE_URLS.first() + spec.fileName
        if (!PmcNativeBridge.voiceAdmitDownloadUrl(isDebugBuild, fallback)) {
            throw SecurityException("#authority rejected voice download URL: $fallback")
        }
        return fallback
    }

    suspend fun prepareModel(
        modelId: String?,
        allowCellular: Boolean = false,
        preferredBackend: String? = null,
        seedLocalPath: String? = null,
        baseUrlOverride: String? = null
    ): JSONObject = withContext(Dispatchers.IO) {
        val resolvedId = modelId?.trim()?.takeIf { it.isNotEmpty() } ?: synchronized(lock) { activeModelId }
        val spec = findModelSpec(resolvedId)
            ?: throw IllegalArgumentException("Unknown voice model pack: $resolvedId")

        synchronized(lock) {
            backendCode(preferredBackend)?.let { preferredBackendCode = it }
        }

        val dir = voiceModelsDirectory(createIfNeeded = true)
        if (!seedLocalPath.isNullOrBlank()) {
            seedModelIfPresent(spec, seedLocalPath)
        }

        val finalFile = File(dir, spec.fileName)
        var verifiedOnDisk = false
        if (finalFile.isFile && finalFile.length() == spec.expectedBytes) {
            val (existingHex, existingLen) = sha256Hex(finalFile)
            if (PmcNativeBridge.voiceAdmitModelPin(spec.modelId, existingHex, existingLen)) {
                verifiedOnDisk = true
            } else {
                finalFile.delete()
            }
        }

        if (!verifiedOnDisk) {
            val hasLocalSeed = !seedLocalPath.isNullOrBlank() ||
                (baseUrlOverride?.startsWith("http://127.0.0.1:") == true) ||
                (baseUrlOverride?.startsWith("http://localhost:") == true) ||
                (baseUrlOverride?.startsWith("http://10.0.2.2:") == true)
            if (!PmcNativeBridge.voiceAdmitNetworkDownload(isMeteredCellularOnly(), allowCellular, hasLocalSeed)) {
                throw IllegalStateException("Connect to Wi-Fi or choose Use mobile data to download ${spec.label}")
            }
            val avail = sampleAvailableHeadroomBytes()
            val plannedDirty = if (spec.minHeadroomBytes >= 1_200_000_000L) 72L * 1024L * 1024L else 48L * 1024L * 1024L
            if (!PmcNativeBridge.voiceAdmitPackHeadroom(spec.modelId, avail, plannedDirty, 67_108_864L)) {
                throw IllegalStateException("Insufficient headroom to download or load ${spec.label}")
            }

            val fullUrl = resolveDownloadUrl(spec, baseUrlOverride)
            val partFile = File(dir, spec.fileName + ".part")
            var existing = if (partFile.isFile) partFile.length() else 0L
            if (existing > spec.expectedBytes) {
                partFile.delete()
                existing = 0L
            }

            synchronized(lock) {
                val st = packStates.getOrPut(spec.modelId) { PackRuntimeState() }
                st.state = "downloading"
                st.downloadedBytes = existing
                st.sha256Verified = false
                st.error = null
                lastError = null
            }

            val startedNs = System.nanoTime()
            var sessionTransferred = 0L

            try {
                val reqBuilder = Request.Builder().url(fullUrl)
                if (existing in 1 until spec.expectedBytes) {
                    reqBuilder.header("Range", "bytes=$existing-")
                }

                httpClient.newCall(reqBuilder.build()).execute().use { resp ->
                    val code = resp.code
                    val resolvedOffset = PmcNativeBridge.voiceResolveRangeOffset(existing, spec.expectedBytes, code)
                    if (resolvedOffset < 0L) {
                        throw IllegalStateException("Voice pack download HTTP $code on ${spec.fileName}")
                    }
                    if (code == 200 || code == 206) {
                        existing = resolvedOffset
                        RandomAccessFile(partFile, "rw").use { raf ->
                            if (code == 206) {
                                raf.seek(existing)
                            } else {
                                raf.setLength(0L)
                            }
                            val bodyStream = resp.body?.byteStream()
                                ?: throw IllegalStateException("Empty HTTP body on ${spec.fileName}")
                            val buf = ByteArray(262_144)
                            var fileRecv = existing
                            while (true) {
                                val n = bodyStream.read(buf)
                                if (n <= 0) break
                                raf.write(buf, 0, n)
                                fileRecv += n.toLong()
                                sessionTransferred += n.toLong()

                                val nowNs = System.nanoTime()
                                val dtSec = ((nowNs - startedNs).toDouble() / 1e9).coerceAtLeast(0.05)
                                val mbps = (sessionTransferred.toDouble() / (1024.0 * 1024.0)) / dtSec
                                synchronized(lock) {
                                    packStates[spec.modelId]?.let {
                                        it.downloadedBytes = fileRecv
                                    }
                                }
                                emitVoiceEvent(
                                    JSONObject()
                                        .put("kind", "model_progress")
                                        .put("modelId", spec.modelId)
                                        .put("downloadedBytes", fileRecv)
                                        .put("totalBytes", spec.expectedBytes)
                                        .put("speedMbps", mbps)
                                        .put("sha256Verified", false),
                                    coalesceTelemetry = true
                                )
                            }
                        }
                    }
                }

                synchronized(lock) {
                    packStates[spec.modelId]?.state = "verifying"
                }
                val chunksOk = verifyChunks64mIfPinned(spec.modelId, partFile)
                val (partHex, partLen) = sha256Hex(partFile)
                if (!chunksOk ||
                    partLen != spec.expectedBytes ||
                    partHex != spec.expectedSha256 ||
                    !PmcNativeBridge.voiceAdmitModelPin(spec.modelId, partHex, partLen)
                ) {
                    partFile.delete()
                    throw SecurityException("SHA-256 #authority pin mismatch on ${spec.fileName}")
                }
                if (finalFile.exists()) finalFile.delete()
                if (!partFile.renameTo(finalFile)) {
                    partFile.copyTo(finalFile, overwrite = true)
                    partFile.delete()
                }
            } catch (e: Exception) {
                synchronized(lock) {
                    packStates[spec.modelId]?.let {
                        it.state = "error"
                        it.sha256Verified = false
                        it.error = e.message ?: "Download failed"
                    }
                    lastError = e.message ?: "Download failed"
                }
                emitVoiceEvent(
                    JSONObject()
                        .put("kind", "model_progress")
                        .put("modelId", spec.modelId)
                        .put("totalBytes", spec.expectedBytes)
                        .put("sha256Verified", false)
                        .put("error", e.message ?: "Download failed"),
                    coalesceTelemetry = false
                )
                throw e
            }
        }

        synchronized(lock) {
            packStates[spec.modelId]?.let {
                it.state = "loading"
                it.downloadedBytes = spec.expectedBytes
                it.sha256Verified = true
                it.error = null
            }
        }

        val prefCode = synchronized(lock) { preferredBackendCode }
        val avail = sampleAvailableHeadroomBytes()
        try {
            withContext(Dispatchers.Default) {
                PmcNativeBridge.voiceLoadModel(
                    modelId = spec.modelId,
                    modelFilePath = finalFile.absolutePath,
                    sha256Hex = spec.expectedSha256,
                    byteLen = spec.expectedBytes,
                    preferredBackend = prefCode,
                    availHeadroomBytes = avail
                )
            }
            synchronized(lock) {
                activeModelId = spec.modelId
                packStates[spec.modelId]?.let {
                    it.state = "ready"
                    it.downloadedBytes = spec.expectedBytes
                    it.sha256Verified = true
                    it.error = null
                }
                lastError = null
            }
            emitVoiceEvent(
                JSONObject()
                    .put("kind", "model_progress")
                    .put("modelId", spec.modelId)
                    .put("downloadedBytes", spec.expectedBytes)
                    .put("totalBytes", spec.expectedBytes)
                    .put("speedMbps", 0.0)
                    .put("sha256Verified", true),
                coalesceTelemetry = false
            )
            getStatus()
        } catch (e: Exception) {
            synchronized(lock) {
                packStates[spec.modelId]?.let {
                    it.state = "error"
                    it.error = e.message ?: "Model load failed"
                }
                lastError = e.message ?: "Model load failed"
            }
            throw e
        }
    }

    suspend fun deleteModel(modelId: String?): JSONObject = withContext(Dispatchers.IO) {
        val resolvedId = modelId?.trim()?.takeIf { it.isNotEmpty() } ?: synchronized(lock) { activeModelId }
        val spec = findModelSpec(resolvedId)
            ?: throw IllegalArgumentException("Unknown voice model pack: $resolvedId")

        if (PmcNativeBridge.voiceIsModelLoaded() && PmcNativeBridge.voiceLoadedModelId() == spec.modelId) {
            PmcNativeBridge.voiceUnloadModel()
        }
        val dir = voiceModelsDirectory(createIfNeeded = false)
        File(dir, spec.fileName).takeIf { it.exists() }?.delete()
        File(dir, spec.fileName + ".part").takeIf { it.exists() }?.delete()

        synchronized(lock) {
            packStates[spec.modelId]?.let {
                it.state = "not_downloaded"
                it.downloadedBytes = 0L
                it.sha256Verified = false
                it.error = null
            }
            if (activeModelId == spec.modelId && resolvedId != DEFAULT_MODEL_ID) {
                activeModelId = DEFAULT_MODEL_ID
            }
        }
        getStatus()
    }

    fun setVocabulary(vocabularyTsv: String?): JSONObject {
        val entries = (vocabularyTsv ?: "")
            .lineSequence()
            .map { it.trim() }
            .filter { it.isNotEmpty() && !it.startsWith("#") }
            .take(MAX_VOCABULARY_ENTRIES)
            .toList()

        synchronized(lock) {
            vocabularyEntries = entries
        }
        val joined = entries.joinToString("\n")
        PmcNativeBridge.voiceSetVocabularyTsv(joined)
        runCatching {
            val dir = voiceModelsDirectory(createIfNeeded = true)
            File(dir, "vocabulary.tsv").writeText(joined, Charsets.UTF_8)
        }
        return getStatus()
    }

    private fun loadPersistedVocabulary() {
        runCatching {
            val f = File(voiceModelsDirectory(createIfNeeded = false), "vocabulary.tsv")
            if (f.isFile) {
                val entries = f.readLines(Charsets.UTF_8)
                    .map { it.trim() }
                    .filter { it.isNotEmpty() && !it.startsWith("#") }
                    .take(MAX_VOCABULARY_ENTRIES)
                synchronized(lock) {
                    vocabularyEntries = entries
                }
                PmcNativeBridge.voiceSetVocabularyTsv(entries.joinToString("\n"))
            }
        }
    }

    private fun buildMergedVocabTsv(repoTerms: List<String>): String {
        val customLines = synchronized(lock) { vocabularyEntries.toList() }
        return buildSanitizedVocabularyTsv(customLines = customLines, repoTerms = repoTerms)
    }

    private fun buildVocabWordsCsv(repoTerms: List<String>): String {
        val customTerms = synchronized(lock) {
            vocabularyEntries.map { line -> line.substringBefore('\t').trim() }.filter { it.isNotEmpty() }
        }
        val merged = LinkedHashSet<String>()
        for (term in customTerms) {
            if (merged.size >= 64) break
            merged.add(term.replace(',', ' ').trim())
        }
        for (term in repoTerms) {
            if (merged.size >= 64) break
            val clean = term.trim().replace(',', ' ')
            if (clean.isNotEmpty()) merged.add(clean)
        }
        return merged.joinToString(",")
    }

    private fun ensureActiveModelLoadedIfPresentOnDisk() {
        if (PmcNativeBridge.voiceIsModelLoaded()) return
        val spec = synchronized(lock) { findModelSpec(activeModelId) } ?: return
        val file = File(voiceModelsDirectory(createIfNeeded = false), spec.fileName)
        if (!file.isFile || file.length() != spec.expectedBytes) return
        runCatching {
            val (hex, len) = sha256Hex(file)
            if (PmcNativeBridge.voiceAdmitModelPin(spec.modelId, hex, len)) {
                val pref = synchronized(lock) { preferredBackendCode }
                PmcNativeBridge.voiceLoadModel(
                    modelId = spec.modelId,
                    modelFilePath = file.absolutePath,
                    sha256Hex = hex,
                    byteLen = len,
                    preferredBackend = pref,
                    availHeadroomBytes = sampleAvailableHeadroomBytes()
                )
            }
        }
    }

    private fun requestTransientAudioFocus() {
        val ctx = appContext ?: return
        try {
            val am = ctx.getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return
            val req = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_EXCLUSIVE)
                .setAudioAttributes(
                    AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                        .build()
                )
                .setOnAudioFocusChangeListener(audioFocusListener)
                .build()
            audioFocusRequest = req
            am.requestAudioFocus(req)
        } catch (_: Exception) {
            // Headless unit test or custom ROM AudioManager stub
        }
    }

    private fun abandonAudioFocus() {
        val ctx = appContext ?: return
        val req = audioFocusRequest ?: return
        audioFocusRequest = null
        runCatching {
            val am = ctx.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
            am?.abandonAudioFocusRequest(req)
        }
    }

    private fun stopHardwareCaptureOnly() {
        val wasRunning = captureRunning.getAndSet(false)
        val thread = captureThread
        captureThread = null
        if (wasRunning && thread != null && thread !== Thread.currentThread()) {
            runCatching { thread.join(250) }
        }
        val rec = audioRecord
        audioRecord = null
        if (rec != null) {
            runCatching { rec.stop() }
            runCatching { rec.release() }
        }
        abandonAudioFocus()
    }

    private fun openBestAudioRecord(): Pair<AudioRecord, Int>? {
        val ctx = appContext ?: return null
        if (ContextCompat.checkSelfPermission(ctx, Manifest.permission.RECORD_AUDIO) !=
            PackageManager.PERMISSION_GRANTED
        ) {
            noteMicPermissionDenied()
            throw SecurityException("Microphone permission is required for dictation")
        }
        for (rateHz in CAPTURE_RATES_HZ) {
            try {
                val minBuf = AudioRecord.getMinBufferSize(
                    rateHz,
                    AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT
                )
                if (minBuf <= 0) continue
                val frameBytes = (rateHz / 50) * 2
                val record = AudioRecord(
                    MediaRecorder.AudioSource.VOICE_RECOGNITION,
                    rateHz,
                    AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT,
                    maxOf(minBuf * 2, frameBytes * 8)
                )
                if (record.state == AudioRecord.STATE_INITIALIZED) {
                    return record to rateHz
                }
                record.release()
            } catch (sec: SecurityException) {
                noteMicPermissionDenied()
                throw sec
            } catch (_: IllegalArgumentException) {
                // Try next fallback sample rate (e.g. 48 kHz BLE Audio or 8 kHz BT HFP)
            }
        }
        return null
    }

    suspend fun startDictation(
        gesture: String = "press",
        language: String = "auto",
        voiceStyle: String = "code",
        audioCues: Boolean = false,
        repoTerms: List<String> = emptyList(),
        workspacePaths: List<String> = emptyList(),
        noiseFloorRms: Int = 492
    ): JSONObject = withContext(Dispatchers.IO) {
        audioDuplex.stopDuplex()
        stopHardwareCaptureOnly()

        val fixturePath = resolveAudioFixturePath()
        if (fixturePath == null && appContext != null &&
            ContextCompat.checkSelfPermission(appContext!!, Manifest.permission.RECORD_AUDIO) !=
            PackageManager.PERMISSION_GRANTED
        ) {
            noteMicPermissionDenied()
            throw SecurityException("Microphone permission is required for dictation")
        }

        ensureActiveModelLoadedIfPresentOnDisk()

        val epoch = processEpochCounter.incrementAndGet()
        val mode = if (gesture.equals("tap", ignoreCase = true)) "tap" else "hold"
        val resolvedStyle = styleCode(voiceStyle)
        val clampedNoise = noiseFloorRms.coerceIn(0, 16_384).toLong()
        val vocabCsv = buildVocabWordsCsv(repoTerms)
        val mergedVocabTsv = buildMergedVocabTsv(repoTerms)
        PmcNativeBridge.voiceSetVocabularyTsv(mergedVocabTsv)
        val pathsNl = workspacePaths.map { it.trim() }.filter { it.isNotEmpty() }.take(128).joinToString("\n")

        synchronized(lock) {
            activeEpoch = epoch
            dictationMode = mode
            activeStyleMode = resolvedStyle
            activeNoiseFloorQ15 = clampedNoise
            lastStablePartial = ""
            lastTentativePartial = ""
            lastTelemetryEmitNs = 0L
            lastError = null
            updateDictationStateLocked("opening")
        }

        emitVoiceEvent(
            JSONObject()
                .put("kind", "dictation_state")
                .put("state", "opening")
                .put("epoch", epoch)
                .put("dictationMode", mode)
                .put("elapsedMs", 0L),
            coalesceTelemetry = false
        )

        try {
            if (!fixturePath.isNullOrEmpty()) {
                val beginRc = PmcNativeBridge.voiceBeginUtterance(
                    epoch = epoch,
                    inputRateHz = 16_000,
                    audioCues = audioCues,
                    chimeEndMs = if (audioCues) 80L else 0L,
                    languageCode = language.ifBlank { "auto" },
                    vocabWordsCsv = vocabCsv,
                    workspacePathsNl = pathsNl
                )
                if (beginRc != 0) {
                    throw IllegalStateException("Failed to initialize utterance ring buffer (rc=$beginRc)")
                }
                val bars16 = ByteArray(16)
                val rmsOut = LongArray(1)
                val durMs = PmcNativeBridge.voiceLoadWavFixture(epoch, fixturePath, bars16, rmsOut)
                synchronized(lock) {
                    if (activeEpoch == epoch && epoch > cancelledEpoch) {
                        updateDictationStateLocked("listening")
                    }
                }
                emitVoiceEvent(
                    JSONObject()
                        .put("kind", "dictation_state")
                        .put("state", "listening")
                        .put("epoch", epoch)
                        .put("dictationMode", mode)
                        .put("elapsedMs", durMs)
                        .put("barsQ8", barsToJsonArray(bars16))
                        .put("micRmsQ15", rmsOut[0]),
                    coalesceTelemetry = false
                )
                if (durMs >= 900L) {
                    workerScope.launch {
                        runCatching {
                            val partialRaw = PmcNativeBridge.voicePollPartialJson(epoch)
                            if (!partialRaw.isNullOrEmpty()) {
                                val pObj = JSONObject(partialRaw)
                                val stable = pObj.optString("stable", "")
                                val tentative = pObj.optString("tentative", "")
                                if (stable.isNotEmpty() || tentative.isNotEmpty()) {
                                    var shouldEmit = false
                                    synchronized(lock) {
                                        if (epoch == activeEpoch && epoch > cancelledEpoch && dictationState == "listening") {
                                            lastStablePartial = stable
                                            lastTentativePartial = tentative
                                            shouldEmit = true
                                        }
                                    }
                                    if (shouldEmit) {
                                        emitVoiceEvent(
                                            JSONObject()
                                                .put("kind", "dictation_partial")
                                                .put("epoch", epoch)
                                                .put("stable", stable)
                                                .put("tentative", tentative),
                                            coalesceTelemetry = false
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            } else {
                val opened = openBestAudioRecord()
                val inputRateHz = opened?.second ?: 16_000
                val beginRc = PmcNativeBridge.voiceBeginUtterance(
                    epoch = epoch,
                    inputRateHz = inputRateHz,
                    audioCues = audioCues,
                    chimeEndMs = if (audioCues) 80L else 0L,
                    languageCode = language.ifBlank { "auto" },
                    vocabWordsCsv = vocabCsv,
                    workspacePathsNl = pathsNl
                )
                if (beginRc != 0) {
                    opened?.first?.release()
                    throw IllegalStateException("Failed to initialize utterance ring buffer (rc=$beginRc)")
                }

                if (opened != null) {
                    val (record, rateHz) = opened
                    requestTransientAudioFocus()
                    record.startRecording()
                    audioRecord = record
                    captureRunning.set(true)
                    lastPartialPollNs = System.nanoTime()

                    captureThread = Thread({
                        runCaptureLoop(epoch = epoch, record = record, inputRateHz = rateHz)
                    }, "psionic-voice-capture-$epoch").apply {
                        isDaemon = true
                        start()
                    }
                }

                synchronized(lock) {
                    if (activeEpoch == epoch && epoch > cancelledEpoch) {
                        updateDictationStateLocked("listening")
                    }
                }
                emitVoiceEvent(
                    JSONObject()
                        .put("kind", "dictation_state")
                        .put("state", "listening")
                        .put("epoch", epoch)
                        .put("dictationMode", mode)
                        .put("elapsedMs", 0L)
                        .put("barsQ8", barsToJsonArray(ByteArray(16))),
                    coalesceTelemetry = false
                )
            }

            JSONObject()
                .put("ok", true)
                .put("epoch", epoch)
                .put("dictationMode", mode)
                .put("voiceStatus", getStatus())
        } catch (e: Exception) {
            stopHardwareCaptureOnly()
            PmcNativeBridge.voiceClear()
            synchronized(lock) {
                lastError = e.message ?: "Unable to start dictation"
                updateDictationStateLocked("error")
                updateKeepScreenOnLocked(false)
            }
            emitVoiceEvent(
                JSONObject()
                    .put("kind", "dictation_state")
                    .put("state", "error")
                    .put("epoch", epoch)
                    .put("error", e.message ?: "Unable to start dictation"),
                coalesceTelemetry = false
            )
            throw e
        }
    }

    private fun runCaptureLoop(epoch: Long, record: AudioRecord, inputRateHz: Int) {
        val chunkShorts = ShortArray(maxOf(160, inputRateHz / 50)) // 20 ms frame
        val bars16 = ByteArray(16)
        val rmsOut = LongArray(1)

        while (captureRunning.get()) {
            val readCount = try {
                record.read(chunkShorts, 0, chunkShorts.size)
            } catch (_: Exception) {
                break
            }
            if (readCount <= 0) continue

            val totalSamples16k = PmcNativeBridge.voicePushPcmI16(
                epoch = epoch,
                samples = chunkShorts,
                count = readCount,
                inputRateHz = inputRateHz,
                barsOut = bars16,
                rmsOut = rmsOut
            )
            if (totalSamples16k < 0L) {
                break
            }

            val elapsedMs = (totalSamples16k * 1000L) / 16_000L
            val curMode = synchronized(lock) { dictationMode }
            emitVoiceEvent(
                JSONObject()
                    .put("kind", "dictation_state")
                    .put("state", "listening")
                    .put("epoch", epoch)
                    .put("dictationMode", curMode)
                    .put("elapsedMs", elapsedMs)
                    .put("barsQ8", barsToJsonArray(bars16))
                    .put("micRmsQ15", rmsOut[0]),
                coalesceTelemetry = true
            )

            val nowNs = System.nanoTime()
            if (totalSamples16k >= 14_400L &&
                nowNs - lastPartialPollNs >= PARTIAL_POLL_INTERVAL_NS &&
                partialPollInFlight.compareAndSet(false, true)
            ) {
                lastPartialPollNs = nowNs
                workerScope.launch {
                    try {
                        val partialRaw = PmcNativeBridge.voicePollPartialJson(epoch)
                        if (!partialRaw.isNullOrEmpty()) {
                            val pObj = JSONObject(partialRaw)
                            val stable = pObj.optString("stable", "")
                            val tentative = pObj.optString("tentative", "")
                            var shouldEmit = false
                            synchronized(lock) {
                                if (epoch == activeEpoch &&
                                    epoch > cancelledEpoch &&
                                    dictationState == "listening" &&
                                    (stable != lastStablePartial || tentative != lastTentativePartial)
                                ) {
                                    lastStablePartial = stable
                                    lastTentativePartial = tentative
                                    shouldEmit = true
                                }
                            }
                            if (shouldEmit) {
                                emitVoiceEvent(
                                    JSONObject()
                                        .put("kind", "dictation_partial")
                                        .put("epoch", epoch)
                                        .put("stable", stable)
                                        .put("tentative", tentative),
                                    coalesceTelemetry = false
                                )
                            }
                        }
                    } catch (_: Exception) {
                        // Partial preview is strictly best-effort
                    } finally {
                        partialPollInFlight.set(false)
                    }
                }
            }

            if (totalSamples16k >= 960_000L || PmcNativeBridge.voiceIsCappedAt60s(elapsedMs)) {
                captureRunning.set(false)
                workerScope.launch {
                    runCatching { finishDictation(epoch = epoch, heldMs = null) }
                }
                break
            }
        }
    }

    /**
     * Feeds raw PCM16 samples directly in deterministic JVM tests and updates the 16-bar envelope.
     */
    fun pushTestPcmI16(epoch: Long, samples: ShortArray, inputRateHz: Int = 16_000): Pair<Long, ByteArray> {
        val bars16 = ByteArray(16)
        val rmsOut = LongArray(1)
        val total = PmcNativeBridge.voicePushPcmI16(epoch, samples, samples.size, inputRateHz, bars16, rmsOut)
        if (total >= 0L) {
            val elapsedMs = (total * 1000L) / 16_000L
            val curMode = synchronized(lock) { dictationMode }
            emitVoiceEvent(
                JSONObject()
                    .put("kind", "dictation_state")
                    .put("state", "listening")
                    .put("epoch", epoch)
                    .put("dictationMode", curMode)
                    .put("elapsedMs", elapsedMs)
                    .put("barsQ8", barsToJsonArray(bars16))
                    .put("micRmsQ15", rmsOut[0]),
                coalesceTelemetry = true
            )
        }
        return total to bars16
    }

    suspend fun finishDictation(
        epoch: Long? = null,
        heldMs: Long? = null,
        voiceStyleOverride: String? = null,
        noiseFloorOverride: Int? = null
    ): JSONObject = withContext(Dispatchers.Default) {
        val resolvedEpoch: Long
        val currentMode: String
        val styleMode: Int
        val noiseFloor: Long

        synchronized(lock) {
            resolvedEpoch = epoch?.takeIf { it > 0L } ?: activeEpoch
            currentMode = dictationMode
            styleMode = if (!voiceStyleOverride.isNullOrBlank()) styleCode(voiceStyleOverride) else activeStyleMode
            noiseFloor = noiseFloorOverride?.coerceIn(0, 16_384)?.toLong() ?: activeNoiseFloorQ15
        }

        // Hold (< 300ms) vs Tap-to-Toggle disambiguation via #authority voiceClassifyRelease:
        if (heldMs != null && currentMode == "hold") {
            when (PmcNativeBridge.voiceClassifyRelease(heldMs)) {
                PmcNativeBridge.VOICE_RELEASE_INVALID -> {
                    throw IllegalArgumentException("Invalid negative heldMs: $heldMs")
                }
                PmcNativeBridge.VOICE_RELEASE_TAP -> {
                    synchronized(lock) {
                        if (resolvedEpoch == activeEpoch && resolvedEpoch > cancelledEpoch) {
                            dictationMode = "tap"
                        }
                    }
                    emitVoiceEvent(
                        JSONObject()
                            .put("kind", "dictation_state")
                            .put("state", "listening")
                            .put("epoch", resolvedEpoch)
                            .put("dictationMode", "tap"),
                        coalesceTelemetry = false
                    )
                    return@withContext JSONObject()
                        .put("ok", true)
                        .put("epoch", resolvedEpoch)
                        .put("dictationMode", "tap")
                        .put("voiceStatus", getStatus())
                }
                PmcNativeBridge.VOICE_RELEASE_HOLD -> {
                    // Capture 200 ms release tail when live AudioRecord is actively streaming
                    if (captureRunning.get()) {
                        val tailMs = (PmcNativeBridge.voiceReleaseTailSamples(16_000) * 1000L) / 16_000L
                        delay(tailMs.coerceIn(0L, 250L))
                    }
                }
            }
        }

        stopHardwareCaptureOnly()

        val alreadyCancelled = synchronized(lock) {
            if (!PmcNativeBridge.voiceEpochAdmit(resolvedEpoch, activeEpoch, cancelledEpoch)) {
                true
            } else {
                updateDictationStateLocked("transcribing")
                false
            }
        }

        if (alreadyCancelled) {
            val cancelledDto = makeCancelledResultJson(resolvedEpoch, styleName(styleMode))
            return@withContext JSONObject()
                .put("ok", true)
                .put("epoch", resolvedEpoch)
                .put("dictationMode", currentMode)
                .put("dictation", cancelledDto)
                .put("voiceStatus", getStatus())
        }

        emitVoiceEvent(
            JSONObject()
                .put("kind", "dictation_state")
                .put("state", "transcribing")
                .put("epoch", resolvedEpoch)
                .put("dictationMode", currentMode),
            coalesceTelemetry = false
        )

        decodeDelayHookForTests?.invoke(resolvedEpoch)

        val extRaw = externalTranscriptOverrideForTests
        val rawResultJson = try {
            PmcNativeBridge.voiceFinishJson(
                epoch = resolvedEpoch,
                styleMode = styleMode,
                noiseFloorQ15 = noiseFloor,
                externalRawTranscript = extRaw,
                externalModelId = null,
                externalBackend = null
            )
        } catch (e: Exception) {
            PmcNativeBridge.voiceClear()
            synchronized(lock) {
                if (resolvedEpoch == activeEpoch) {
                    lastError = e.message ?: "Transcription failed"
                    updateDictationStateLocked("error")
                    updateKeepScreenOnLocked(false)
                }
            }
            emitVoiceEvent(
                JSONObject()
                    .put("kind", "dictation_state")
                    .put("state", "error")
                    .put("epoch", resolvedEpoch)
                    .put("error", e.message ?: "Transcription failed"),
                coalesceTelemetry = false
            )
            throw e
        }

        val parsed = JSONObject(rawResultJson)
        val styleStr = styleName(styleMode)
        parsed.put("style", styleStr)

        // Strict post-decode #authority epoch fencing: if `✕` cancelled mid-decode or a newer
        // utterance began, drop the stale decode ticket so it never publishes into `<textarea>`.
        var epochStillValid = false
        synchronized(lock) {
            val nativeCancelled = parsed.optBoolean("cancelled", false)
            epochStillValid = !nativeCancelled &&
                PmcNativeBridge.voiceEpochAdmit(resolvedEpoch, activeEpoch, cancelledEpoch)
            if (epochStillValid) {
                val durMs = parsed.optDouble("durationMs", 0.0)
                val decMs = parsed.optDouble("decodeMs", 0.0)
                lastDecodeMs = decMs
                if (durMs > 0.0) {
                    val rtfVal = decMs / durMs
                    lastRtf = rtfVal
                    val permille = (rtfVal * 1000.0).toInt().coerceIn(1, 10_000)
                    recentRtfPermille.add(permille)
                    while (recentRtfPermille.size > 5) {
                        recentRtfPermille.removeAt(0)
                    }
                }
                updateDictationStateLocked("idle")
            } else if (resolvedEpoch == activeEpoch) {
                updateDictationStateLocked("idle")
            }
        }

        if (!epochStillValid) {
            val fenced = makeCancelledResultJson(resolvedEpoch, styleStr)
            return@withContext JSONObject()
                .put("ok", true)
                .put("epoch", resolvedEpoch)
                .put("dictationMode", currentMode)
                .put("dictation", fenced)
                .put("voiceStatus", getStatus())
        }

        emitVoiceEvent(
            JSONObject()
                .put("kind", "dictation_result")
                .put("epoch", resolvedEpoch)
                .put("rawText", parsed.optString("rawText", ""))
                .put("text", parsed.optString("text", ""))
                .put("durationMs", parsed.optLong("durationMs", 0L))
                .put("decodeMs", parsed.optDouble("decodeMs", 0.0))
                .put("modelId", parsed.optString("modelId", DEFAULT_MODEL_ID))
                .put("backend", parsed.optString("backend", "whisper-neon"))
                .put("detectedLanguage", parsed.optString("detectedLanguage", ""))
                .put("vocabReplacedCount", parsed.optInt("vocabReplacedCount", 0))
                .put("silentSkipped", parsed.optBoolean("silentSkipped", false))
                .put("cappedAt60s", parsed.optBoolean("cappedAt60s", false)),
            coalesceTelemetry = false
        )

        emitVoiceEvent(
            JSONObject()
                .put("kind", "dictation_state")
                .put("state", "idle")
                .put("epoch", resolvedEpoch)
                .put("dictationMode", currentMode),
            coalesceTelemetry = false
        )

        JSONObject()
            .put("ok", true)
            .put("epoch", resolvedEpoch)
            .put("dictationMode", currentMode)
            .put("dictation", parsed)
            .put("voiceStatus", getStatus())
    }

    fun cancelDictation(epoch: Long? = null, reason: String = "cancelled"): JSONObject {
        val targetEpoch: Long
        synchronized(lock) {
            targetEpoch = epoch?.takeIf { it > 0L } ?: activeEpoch
            if (targetEpoch > cancelledEpoch) {
                cancelledEpoch = targetEpoch
            }
            if (targetEpoch == activeEpoch || activeEpoch == 0L) {
                updateDictationStateLocked("idle")
            }
        }
        stopHardwareCaptureOnly()
        if (targetEpoch > 0L) {
            PmcNativeBridge.voiceCancel(targetEpoch)
        }
        PmcNativeBridge.voiceClear()

        emitVoiceEvent(
            JSONObject()
                .put("kind", "dictation_state")
                .put("state", "idle")
                .put("epoch", targetEpoch)
                .put("reason", reason),
            coalesceTelemetry = false
        )

        return JSONObject()
            .put("ok", true)
            .put("epoch", targetEpoch)
            .put("voiceStatus", getStatus())
    }

    fun shutdown() {
        val curEpoch = synchronized(lock) { activeEpoch }
        if (curEpoch > 0L) {
            PmcNativeBridge.voiceCancel(curEpoch)
        }
        stopHardwareCaptureOnly()
        audioDuplex.stopDuplex()
        PmcNativeBridge.voiceClear()
        synchronized(lock) {
            updateDictationStateLocked("idle")
            updateKeepScreenOnLocked(false)
        }
    }

    private fun makeCancelledResultJson(epoch: Long, styleStr: String): JSONObject {
        val modId = synchronized(lock) { activeModelId }
        return JSONObject()
            .put("epoch", epoch)
            .put("rawText", "")
            .put("cleanedText", "")
            .put("text", "")
            .put("style", styleStr)
            .put("durationMs", 0L)
            .put("decodeMs", 0.0)
            .put("modelId", modId)
            .put("backend", PmcNativeBridge.voiceActiveBackendId().ifEmpty { "none" })
            .put("silentSkipped", false)
            .put("cappedAt60s", false)
            .put("cancelled", true)
    }

    private fun barsToJsonArray(bars16: ByteArray): JSONArray {
        val arr = JSONArray()
        for (i in 0 until 16) {
            val v = if (i < bars16.size) (bars16[i].toInt() and 0xFF) else 0
            arr.put(v)
        }
        return arr
    }

    private fun emitVoiceEvent(payload: JSONObject, coalesceTelemetry: Boolean) {
        if (coalesceTelemetry) {
            val nowNs = System.nanoTime()
            synchronized(lock) {
                if (lastTelemetryEmitNs != 0L && nowNs - lastTelemetryEmitNs < MIN_TELEMETRY_INTERVAL_NS) {
                    return
                }
                lastTelemetryEmitNs = nowNs
            }
        }
        onVoiceEvent?.invoke(payload)
    }
}
