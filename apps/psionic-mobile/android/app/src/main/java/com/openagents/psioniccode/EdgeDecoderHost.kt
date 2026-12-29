package com.openagents.psioniccode

import android.app.ActivityManager
import android.content.Context
import android.os.Build
import android.os.PowerManager
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.util.concurrent.TimeUnit

data class EdgeDecoderStatsModel(
    val schema: String,
    val loaded: Boolean,
    val containerKind: Int,
    val quantFormat: Int,
    val packBytes: Long,
    val dirtyGpuBytes: Long,
    val wiredGpuPleBytes: Long,
    val cpuLazyPleMmapBytes: Long,
    val safeBudgetBytes: Long,
    val maxSafeCtxTokens: Int,
    val bgFgCycles: Long,
    val gpuKillCount: Long,
    val lastDrainMs: Long,
    val maxDrainMs: Long,
    val parameterCount: Long,
    val arch: String,
    val storedInNoBackupDir: Boolean
)

data class EdgeDiffSummaryModel(
    val summary: String,
    val stats: EdgeDecoderStatsModel
)

/**
 * Native Android host for compact `0.6B`–`4B` offline `PQ4A`/`IQ4_NL`/`Q8_0` edge decoders
 * (`#15081`), storing packs in `Context.noBackupFilesDir`, verifying `#authority` Ed25519
 * manifest signatures + streaming SHA-256 before `mmap(..., PROT_READ, MAP_PRIVATE)`,
 * keeping `ple_mmap_bytes` CPU-lazy-`mmap`ed (`wiredGpuPleBytes == 0`), and draining
 * within `<= 150 ms` across background/foreground transitions (`0` GPU kills).
 */
class EdgeDecoderHost(
    noBackupRootDir: File,
    private val httpClient: OkHttpClient = defaultClient(),
    private val appContext: Context? = null,
    private val testPubkey32Override: ByteArray? = null
) {
    private val lock = Any()
    val casDir: File = File(noBackupRootDir, "PsionicEdgeModels/cas").apply { mkdirs() }
    private var activeHandle: Long = 0L

    fun verifyPackFileSha256(file: File, expectedSha256: String?): Boolean {
        val expected = expectedSha256?.trim()?.lowercase() ?: return false
        if (expected.length != 64 || !file.isFile) return false
        return CoalesceEdgeNative.sha256File(file.absolutePath) == expected
    }

    fun verifyManifestSignatureBase64Url(canonicalManifest: String?, signatureBase64Url: String?): Boolean {
        if (canonicalManifest.isNullOrEmpty() || signatureBase64Url.isNullOrBlank()) return false
        val sigBytes = runCatching {
            java.util.Base64.getUrlDecoder().decode(signatureBase64Url.trim())
        }.getOrElse {
            runCatching { java.util.Base64.getDecoder().decode(signatureBase64Url.trim()) }.getOrNull()
        } ?: return false
        if (sigBytes.size != 64) return false
        val msgBytes = canonicalManifest.toByteArray(Charsets.UTF_8)
        val effectiveKey = testPubkey32Override
        return if (effectiveKey != null) {
            CoalesceEdgeNative.ed25519Verify(effectiveKey, msgBytes, sigBytes)
        } else {
            CoalesceEdgeNative.verifyReleaseEd25519(msgBytes, sigBytes)
        }
    }

    suspend fun downloadAndVerifyPack(
        url: String,
        expectedSha256: String,
        expectedBytes: Long,
        canonicalManifestMsg: ByteArray,
        ed25519Sig64: ByteArray,
        pubkey32: ByteArray? = null,
        wifiAvailable: Boolean = true
    ): Pair<File, Long> = withContext(Dispatchers.IO) {
        val effectiveKey: ByteArray? = testPubkey32Override ?: if (BuildConfig.DEBUG) pubkey32 else null
        val verifiedSig = if (effectiveKey != null) {
            CoalesceEdgeNative.ed25519Verify(effectiveKey, canonicalManifestMsg, ed25519Sig64)
        } else {
            CoalesceEdgeNative.verifyReleaseEd25519(canonicalManifestMsg, ed25519Sig64)
        }
        if (!verifiedSig) {
            throw SecurityException("PMW1 edge decoder manifest Ed25519 signature rejected by #authority policy")
        }

        val lowerSha = expectedSha256.lowercase()
        val finalFile = File(casDir, "$lowerSha.pmw1")
        if (finalFile.isFile && finalFile.length() == expectedBytes && CoalesceEdgeNative.sha256File(finalFile.absolutePath) == lowerSha) {
            return@withContext finalFile to expectedBytes
        }

        if (!wifiAvailable) {
            throw IllegalStateException("Compact edge decoder download requires Wi-Fi when uncached")
        }

        val partFile = File(casDir, "$lowerSha.pmw1.part")
        val resumeOffset = if (partFile.isFile) partFile.length() else 0L

        if (url.startsWith("file:")) {
            val src = File(java.net.URI(url))
            src.inputStream().use { inp ->
                FileOutputStream(partFile, false).use { out ->
                    inp.copyTo(out, bufferSize = 32 * 1024)
                }
            }
        } else {
            val reqBuilder = Request.Builder().url(url).get()
            if (resumeOffset in 1 until expectedBytes) {
                reqBuilder.header("Range", "bytes=$resumeOffset-")
            }
            httpClient.newCall(reqBuilder.build()).execute().use { resp ->
                val isResume = (resp.code == 206 && resumeOffset > 0L)
                if (!isResume && !resp.isSuccessful) {
                    throw IllegalStateException("Edge decoder HTTP ${resp.code}")
                }
                val stream = resp.body?.byteStream()
                if (stream != null) {
                    FileOutputStream(partFile, isResume).use { out ->
                        val buf = ByteArray(16 * 1024)
                        while (true) {
                            val n = stream.read(buf)
                            if (n <= 0) break
                            out.write(buf, 0, n)
                        }
                        out.flush()
                    }
                } else if (!isResume) {
                    partFile.writeBytes(ByteArray(0))
                }
            }
        }

        if (partFile.length() < expectedBytes) {
            throw java.io.IOException("Incomplete PMW1 edge decoder download (${partFile.length()}/$expectedBytes bytes)")
        }

        val actualSha = CoalesceEdgeNative.sha256File(partFile.absolutePath)
        if (partFile.length() != expectedBytes || actualSha != lowerSha) {
            partFile.delete()
            throw SecurityException("PMW1 edge decoder SHA-256 mismatch ($actualSha != $lowerSha)")
        }

        if (finalFile.exists()) finalFile.delete()
        check(partFile.renameTo(finalFile)) { "Failed moving verified edge pack into non-backed-up CAS" }
        finalFile to resumeOffset
    }

    private fun sampleAvailableMemoryBytes(): Long {
        val ctx = appContext
        if (ctx != null) {
            val am = ctx.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
            if (am != null) {
                val info = ActivityManager.MemoryInfo()
                am.getMemoryInfo(info)
                if (info.availMem > 0L) return info.availMem
            }
        }
        val rt = Runtime.getRuntime()
        val jvmFree = rt.maxMemory() - (rt.totalMemory() - rt.freeMemory())
        return jvmFree.coerceAtLeast(1_610_612_736L)
    }

    private fun sampleThermalStateCode(): Long {
        val ctx = appContext ?: return 0L
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val pm = ctx.getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return 0L
            return when (pm.currentThermalStatus) {
                PowerManager.THERMAL_STATUS_NONE -> 0L
                PowerManager.THERMAL_STATUS_LIGHT, PowerManager.THERMAL_STATUS_MODERATE -> 1L
                PowerManager.THERMAL_STATUS_SEVERE -> 2L
                else -> 3L
            }
        }
        return 0L
    }

    fun loadPack(
        packFile: File,
        optionalPleFile: File? = null,
        explicitPleBytes: Long = 0L,
        availableJetsamBytes: Long? = null,
        workingSetBytes: Long? = null,
        reserveBytes: Long = 268_435_456L,
        kvBytesPerToken: Long = 32_768L,
        requestedCtxTokens: Long = 2048L,
        thermalState: Long? = null,
        sha256Verified: Boolean = true,
        manifestSigVerified: Boolean = true
    ): EdgeDecoderStatsModel = synchronized(lock) {
        val resolvedAvail = availableJetsamBytes ?: sampleAvailableMemoryBytes()
        val resolvedWorkingSet = workingSetBytes ?: resolvedAvail
        val resolvedThermal = thermalState ?: sampleThermalStateCode()
        if (activeHandle > 0L) {
            CoalesceEdgeNative.closeDecoder(activeHandle)
            activeHandle = 0L
        }
        val handle = CoalesceEdgeNative.openDecoder(
            packPath = packFile.absolutePath,
            optionalPlePath = optionalPleFile?.absolutePath,
            explicitPleBytes = explicitPleBytes,
            availableJetsamBytes = resolvedAvail,
            workingSetBytes = resolvedWorkingSet,
            reserveBytes = reserveBytes,
            kvBytesPerToken = kvBytesPerToken,
            requestedCtxTokens = requestedCtxTokens,
            thermalState = resolvedThermal,
            sha256Verified = sha256Verified,
            manifestSigVerified = manifestSigVerified
        )
        if (handle <= 0L) {
            throw SecurityException("Edge decoder rejected by #authority <= 45% Jetsam - 256 MiB policy")
        }
        activeHandle = handle
        readStatsLocked()!!
    }

    fun unload() = synchronized(lock) {
        if (activeHandle > 0L) {
            CoalesceEdgeNative.closeDecoder(activeHandle)
            activeHandle = 0L
        }
    }

    fun drainForBackground(): Long = synchronized(lock) {
        if (activeHandle <= 0L) return 0L
        val ms = CoalesceEdgeNative.drainBackground(activeHandle)
        check(ms in 0L..150L) { "Edge decoder background drain exceeded 150 ms ($ms ms)" }
        ms
    }

    fun resumeForeground(): Boolean = synchronized(lock) {
        if (activeHandle <= 0L) return false
        CoalesceEdgeNative.resumeForeground(activeHandle)
    }

    fun runBgFgStress(cycles: Int): EdgeDecoderStatsModel {
        repeat(cycles.coerceAtLeast(0)) {
            drainForBackground()
            resumeForeground()
        }
        return synchronized(lock) {
            readStatsLocked() ?: throw IllegalStateException("Compact edge decoder not loaded")
        }
    }

    fun summarizeDiffOffline(diffText: String): EdgeDiffSummaryModel = synchronized(lock) {
        check(activeHandle > 0L) { "Compact edge decoder not loaded" }
        val summary = CoalesceEdgeNative.summarizeDiff(activeHandle, diffText)
            ?: throw IllegalStateException("Offline diff summarization failed")
        val stats = readStatsLocked() ?: throw IllegalStateException("Missing edge decoder stats")
        EdgeDiffSummaryModel(summary = summary, stats = stats)
    }

    fun statsSnapshot(): EdgeDecoderStatsModel? = synchronized(lock) { readStatsLocked() }

    /**
     * Opens a thin `#authority` `zeratul-local-loop.coax` C11 session sharing bit-identical
     * S1-first round planning, External Working Memory, Evidence Ring eviction, and
     * `<= 4,096`-token micro-context compilation with iOS (`#15167`).
     */
    fun openZeratulLocalLoopSession(): ZeratulLocalLoopSession = ZeratulLocalLoopSession()

    class ZeratulLocalLoopSession : AutoCloseable {
        private var handle: Long = PmcNativeBridge.zllCreateState()

        fun setGoal(goal: String, repoCtx: String, roundIdx: Int, maxRounds: Int): Int =
            PmcNativeBridge.zllWmSetGoal(handle, goal, repoCtx, roundIdx, maxRounds)

        fun upsertFileSlot(path: String, startLine: Int, endLine: Int, relevanceQ15: Int, excerpt: String): Int =
            PmcNativeBridge.zllWmUpsertFileSlot(handle, path, startLine, endLine, relevanceQ15, excerpt)

        fun recordToolDigest(toolId: Int, roundIdx: Int, ok: Boolean, label: String, digest: String): Int =
            PmcNativeBridge.zllWmRecordToolDigest(handle, toolId, roundIdx, ok, label, digest)

        fun planRound(
            roundIdx: Int,
            maxRounds: Int,
            maxCtx: Int,
            promptEstTokens: Int,
            hasRepoPack: Boolean,
            s1RouteClass: Int = 0,
            s1ActionId: Int = PmcNativeBridge.ZLL_TOOL_ANSWER,
            s1ActionConfQ15: Int = 0
        ): PmcNativeBridge.ZllRoundPlan = PmcNativeBridge.zllPlanRound(
            handle, roundIdx, maxRounds, maxCtx, promptEstTokens, hasRepoPack, s1RouteClass, s1ActionId, s1ActionConfQ15
        )

        fun admitToolCall(toolId: Int, argsJson: String, allowedMask: Int): Int =
            PmcNativeBridge.zllAdmitToolCall(handle, toolId, argsJson, allowedMask)

        fun recordToolOutcome(toolId: Int, ok: Boolean): Boolean =
            PmcNativeBridge.zllRecordToolOutcome(handle, toolId, ok)

        fun compilePrompt(
            stage: Int,
            allowedMask: Int = 0,
            targetToolId: Int = 0,
            extraNote: String = "",
            maxPromptBytes: Int = PmcNativeBridge.ZLL_WM_MAX_PROMPT_BYTES
        ): String = PmcNativeBridge.zllWmCompilePrompt(handle, stage, allowedMask, targetToolId, extraNote, maxPromptBytes)

        fun stats(): PmcNativeBridge.ZllWmStats = PmcNativeBridge.zllWmStats(handle)

        override fun close() {
            if (handle != 0L) {
                PmcNativeBridge.zllDestroyState(handle)
                handle = 0L
            }
        }
    }

    private fun readStatsLocked(): EdgeDecoderStatsModel? {
        if (activeHandle <= 0L) return null
        val raw = CoalesceEdgeNative.getDecoderStatsJson(activeHandle) ?: return null
        val obj = JSONObject(raw)
        return EdgeDecoderStatsModel(
            schema = CoalesceEdgeNative.schemaId(),
            loaded = obj.getBoolean("loaded"),
            containerKind = obj.getInt("containerKind"),
            quantFormat = obj.getInt("quantFormat"),
            packBytes = obj.getLong("packBytes"),
            dirtyGpuBytes = obj.getLong("dirtyGpuBytes"),
            wiredGpuPleBytes = obj.getLong("wiredGpuPleBytes"),
            cpuLazyPleMmapBytes = obj.getLong("cpuLazyPleMmapBytes"),
            safeBudgetBytes = obj.getLong("safeBudgetBytes"),
            maxSafeCtxTokens = obj.getInt("maxSafeCtxTokens"),
            bgFgCycles = obj.getLong("bgFgCycles"),
            gpuKillCount = obj.getLong("gpuKillCount"),
            lastDrainMs = obj.getLong("lastDrainMs"),
            maxDrainMs = obj.getLong("maxDrainMs"),
            parameterCount = obj.getLong("parameterCount"),
            arch = obj.getString("arch"),
            storedInNoBackupDir = true
        )
    }

    companion object {
        private fun defaultClient(): OkHttpClient =
            OkHttpClient.Builder()
                .connectTimeout(15, TimeUnit.SECONDS)
                .readTimeout(30, TimeUnit.SECONDS)
                .build()
    }
}
