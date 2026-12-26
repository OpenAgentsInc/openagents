package com.openagents.psioniccode

import android.app.ActivityManager
import android.content.Context
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import java.io.File
import java.io.FileInputStream
import java.io.RandomAccessFile
import java.security.MessageDigest
import java.util.concurrent.TimeUnit

/**
 * Native main-app coordinator for On-Device Zealot Gym on Android (`OpenAgentsInc/openagents#15059`).
 * Stores weights on demand under `context.noBackupFilesDir/psionic-models/zealot-gate-96m-q8-v1`,
 * streams resumable HTTP `Range` downloads with `MessageDigest("SHA-256")` + `#authority` pin
 * verification, checks `ActivityManager.MemoryInfo` LMK headroom before read-only `mmap`,
 * and dispatches `FeZealotQ8` ARM64 NEON (`zealot-q8-simd-v1`) inference on `Dispatchers.Default`.
 */
class ZealotGymHost(
    private var appContext: Context? = null,
    private val explicitStorageRoot: File? = null,
    private val isDebugBuild: Boolean = true
) {
    companion object {
        const val MODEL_ID = "zealot-gate-96m-q8-v1"
        const val HF_REVISION = "0b4c4cc7e6cb688a3055836390137ed3709bea98"
        const val DEFAULT_BASE_URL =
            "https://huggingface.co/OpenAgents/zealot-gate-96m-q8-v1/resolve/$HF_REVISION/"

        const val ZQ8_EXPECTED_BYTES = 95_171_520L
        const val CONFIG_EXPECTED_BYTES = 604L
        const val ZBPE_EXPECTED_BYTES = 129_944L
        const val TOTAL_EXPECTED_BYTES =
            ZQ8_EXPECTED_BYTES + CONFIG_EXPECTED_BYTES + ZBPE_EXPECTED_BYTES

        data class CartridgeSpec(
            val id: String,
            val fileName: String,
            val expectedBytes: Long,
            val expectedSha256: String
        )

        val CARTRIDGE_SPECS: List<CartridgeSpec> = listOf(
            CartridgeSpec(
                id = "oa.zealot.redact.v2",
                fileName = "oa.zealot.redact.v2.zct1",
                expectedBytes = 1_751_832L,
                expectedSha256 = "f3478863f57bc14fb306458732a7d9d4347a939e48a349228cb6f45e1326c8df"
            ),
            CartridgeSpec(
                id = "oa.zealot.verify.v2",
                fileName = "oa.zealot.verify.v2.zct1",
                expectedBytes = 1_750_264L,
                expectedSha256 = "882ffcf4e7ebdeb7d48606ce4097d4066211a5c8972fa8fcf24b690c8850f778"
            ),
            CartridgeSpec(
                id = "oa.zealot.evidence.v2",
                fileName = "oa.zealot.evidence.v2.zct1",
                expectedBytes = 1_748_712L,
                expectedSha256 = "12972374829d45a8fa39938bb10df2506c22363c1ffe897bd4a2ce9d6ffbf0b2"
            ),
            CartridgeSpec(
                id = "oa.zealot.dictation-clean.v1",
                fileName = "oa.zealot.dictation-clean.v1.zct1",
                expectedBytes = 1_766_560L,
                expectedSha256 = "04daed9f31b28f22c8545120b5c0ab76d208e077e25f084757e28a470345baad"
            )
        )
    }

    private data class ArtifactSpec(
        val fileName: String,
        val expectedBytes: Long,
        val expectedSha256: String
    )

    private data class DiskCheck(
        val verified: Boolean,
        val zq8Sha: String,
        val cfgSha: String,
        val zbpeSha: String,
        val presentBytes: Long
    )

    private val lock = Any()
    private var lifecycleState: String = "not_downloaded"
    private var downloadedBytes: Long = 0L
    private var speedMbps: Double = 0.0
    private var sha256Verified: Boolean = false
    private var loadMs: Double = 0.0
    private var lastError: String? = null

    var onProgress: ((JSONObject) -> Unit)? = null

    private val httpClient: OkHttpClient by lazy {
        OkHttpClient.Builder()
            .connectTimeout(30, TimeUnit.SECONDS)
            .readTimeout(120, TimeUnit.SECONDS)
            .build()
    }

    fun updateContext(context: Context?) {
        this.appContext = context?.applicationContext
    }

    fun modelDirectory(createIfNeeded: Boolean): File {
        val base = explicitStorageRoot
            ?: appContext?.noBackupFilesDir
            ?: File(System.getProperty("java.io.tmpdir", "/tmp"), "psionic-nobackup-test")
        val dir = File(File(base, "psionic-models"), MODEL_ID)
        if (createIfNeeded && !dir.exists()) {
            dir.mkdirs()
        }
        return dir
    }

    private fun artifactSpecs(): List<ArtifactSpec> = listOf(
        ArtifactSpec("config.json", CONFIG_EXPECTED_BYTES, PmcNativeBridge.zealotExpectedConfigSha256()),
        ArtifactSpec("zealot-bpe-32k.zbpe", ZBPE_EXPECTED_BYTES, PmcNativeBridge.zealotExpectedZbpeSha256()),
        ArtifactSpec("zealot-gate-96m-q8-v1.zq8", ZQ8_EXPECTED_BYTES, PmcNativeBridge.zealotExpectedZq8Sha256())
    )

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

    private fun verifyBundleOnDisk(): DiskCheck {
        val zq8Pin = PmcNativeBridge.zealotExpectedZq8Sha256()
        val cfgPin = PmcNativeBridge.zealotExpectedConfigSha256()
        val zbpePin = PmcNativeBridge.zealotExpectedZbpeSha256()
        val dir = modelDirectory(createIfNeeded = false)
        if (!dir.isDirectory) {
            return DiskCheck(false, zq8Pin, cfgPin, zbpePin, 0L)
        }
        val cfgFile = File(dir, "config.json")
        val zbpeFile = File(dir, "zealot-bpe-32k.zbpe")
        val zq8File = File(dir, "zealot-gate-96m-q8-v1.zq8")

        var present = 0L
        for (f in listOf(cfgFile, zbpeFile, zq8File)) {
            val pf = File(f.absolutePath + ".part")
            if (f.isFile) present += f.length()
            else if (pf.isFile) present += pf.length()
        }

        if (!cfgFile.isFile || !zbpeFile.isFile || !zq8File.isFile) {
            return DiskCheck(false, zq8Pin, cfgPin, zbpePin, present)
        }
        return try {
            val (cfgSha, cfgLen) = sha256Hex(cfgFile)
            val (zbpeSha, zbpeLen) = sha256Hex(zbpeFile)
            val (zq8Sha, zq8Len) = sha256Hex(zq8File)
            val admitted = PmcNativeBridge.zealotAdmitBundlePins(
                zq8Sha = zq8Sha,
                zq8Bytes = zq8Len,
                cfgSha = cfgSha,
                cfgBytes = cfgLen,
                zbpeSha = zbpeSha,
                zbpeBytes = zbpeLen
            )
            DiskCheck(admitted, zq8Sha, cfgSha, zbpeSha, present)
        } catch (_: Exception) {
            DiskCheck(false, zq8Pin, cfgPin, zbpePin, present)
        }
    }

    private fun sampleAvailableHeadroomBytes(): Long {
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
                // Fall back to native /proc/meminfo sampler in unit tests
            }
        }
        return PmcNativeBridge.zealotSampleAvailHeadroomBytes()
    }

    private fun seedFromLocalDirectoryIfNeeded(seedPath: String) {
        val srcDir = File(seedPath)
        if (!srcDir.isDirectory) return
        val dstDir = modelDirectory(createIfNeeded = true)
        for (spec in artifactSpecs()) {
            val src = File(srcDir, spec.fileName)
            val dst = File(dstDir, spec.fileName)
            if (!src.isFile) continue
            if (dst.isFile && dst.length() == spec.expectedBytes) continue
            src.copyTo(dst, overwrite = true)
        }
    }

    private fun backendCode(raw: String?): Int? = when (raw?.lowercase()) {
        "auto" -> 0
        "metal" -> 1
        "neon" -> 2
        else -> null
    }

    private fun backendName(code: Int): String = when (code) {
        1 -> "metal"
        2 -> "neon"
        else -> "auto"
    }

    private fun thermalName(code: Int): String = when (code) {
        1 -> "fair"
        2 -> "serious"
        3 -> "critical"
        else -> "nominal"
    }

    fun getStatus(preferredBackend: String? = null): JSONObject {
        backendCode(preferredBackend)?.let { PmcNativeBridge.zealotSetPreferredBackend(it) }
        val loaded = PmcNativeBridge.zealotIsLoaded()
        val dir = modelDirectory(createIfNeeded = false)

        var st: String
        var dlBytes: Long
        var spd: Double
        var verified: Boolean
        var lms: Double
        var err: String?
        synchronized(lock) {
            if (loaded) {
                lifecycleState = "loaded"
            } else if (sha256Verified && lifecycleState == "loaded") {
                lifecycleState = "downloaded"
            }
            st = lifecycleState
            dlBytes = downloadedBytes
            spd = speedMbps
            verified = sha256Verified
            lms = loadMs
            err = lastError
        }

        val out = JSONObject()
            .put("modelId", MODEL_ID)
            .put("state", st)
            .put("downloadedBytes", dlBytes)
            .put("totalBytes", TOTAL_EXPECTED_BYTES)
            .put("speedMbps", spd)
            .put("sha256Verified", verified)
            .put("zq8Sha256", PmcNativeBridge.zealotExpectedZq8Sha256())
            .put("zbpeSha256", PmcNativeBridge.zealotExpectedZbpeSha256())
            .put("configSha256", PmcNativeBridge.zealotExpectedConfigSha256())
            .put("storagePath", dir.absolutePath)
            .put("excludedFromBackup", true)
            .put("loaded", loaded)
            .put("loadMs", lms)
            .put("preferredBackend", backendName(PmcNativeBridge.zealotGetPreferredBackend()))
            .put("activeBackend", PmcNativeBridge.zealotActiveBackendId())
            .put("device", PmcNativeBridge.zealotDeviceName())
            .put("metalAvailable", PmcNativeBridge.zealotMetalAvailable())
            .put("cleanMmapBytes", PmcNativeBridge.zealotCleanMmapBytes())
            .put("dirtyRssBytes", PmcNativeBridge.zealotSampleDirtyRssBytes())
            .put("gpuScratchBytes", PmcNativeBridge.zealotGpuScratchBytes())
            .put("availHeadroomBytes", sampleAvailableHeadroomBytes())
            .put("thermalState", thermalName(PmcNativeBridge.zealotGetThermalState()))
            .put("bgDrainCount", PmcNativeBridge.zealotBgDrainCount())
            .put("gpuGateOpen", PmcNativeBridge.zealotGpuGateOpen())
            .put("tCalComplete", PmcNativeBridge.zealotTCalComplete().toDouble())
            .put("tCalDestructive", PmcNativeBridge.zealotTCalDestructive().toDouble())
            .put("tCalGate", PmcNativeBridge.zealotTCalGate().toDouble())
        if (!err.isNullOrEmpty()) {
            out.put("lastError", err)
        }
        return out
    }

    suspend fun downloadBundle(
        seedLocalPath: String?,
        baseUrlOverride: String?
    ): JSONObject = withContext(Dispatchers.IO) {
        val modelDir = modelDirectory(createIfNeeded = true)
        if (!seedLocalPath.isNullOrBlank()) {
            seedFromLocalDirectoryIfNeeded(seedLocalPath.trim())
        }
        val pre = verifyBundleOnDisk()
        if (pre.verified) {
            synchronized(lock) {
                sha256Verified = true
                downloadedBytes = TOTAL_EXPECTED_BYTES
                if (!PmcNativeBridge.zealotIsLoaded()) lifecycleState = "downloaded"
                lastError = null
            }
            onProgress?.invoke(
                JSONObject()
                    .put("phase", "ready")
                    .put("downloadedBytes", TOTAL_EXPECTED_BYTES)
                    .put("totalBytes", TOTAL_EXPECTED_BYTES)
                    .put("speedMbps", 0.0)
                    .put("resumedFromByte", 0L)
                    .put("currentFile", "zealot-gate-96m-q8-v1.zq8")
                    .put("sha256Verified", true)
            )
            return@withContext getStatus()
        }

        val rawBase = baseUrlOverride?.trim()?.takeIf { it.isNotEmpty() } ?: DEFAULT_BASE_URL
        val basePrefix = if (rawBase.endsWith("/")) rawBase else "$rawBase/"

        synchronized(lock) {
            lifecycleState = "downloading"
            lastError = null
        }

        var cumulativeDone = 0L
        var totalResumedFrom = 0L
        var sessionTransferred = 0L
        val startedNs = System.nanoTime()
        var lastEmitNs = 0L

        try {
            for (spec in artifactSpecs()) {
                val finalFile = File(modelDir, spec.fileName)
                if (finalFile.isFile && finalFile.length() == spec.expectedBytes) {
                    val (hex, _) = sha256Hex(finalFile)
                    if (hex == spec.expectedSha256) {
                        cumulativeDone += spec.expectedBytes
                        continue
                    }
                }

                val fullUrl = basePrefix + spec.fileName
                if (!PmcNativeBridge.zealotAdmitDownloadUrl(isDebugBuild, fullUrl)) {
                    throw IllegalArgumentException("#authority rejected download URL: $fullUrl")
                }

                val partFile = File(modelDir, spec.fileName + ".part")
                var existing = if (partFile.isFile) partFile.length() else 0L
                if (existing > spec.expectedBytes) {
                    partFile.delete()
                    existing = 0L
                }

                val reqBuilder = Request.Builder().url(fullUrl)
                if (existing in 1 until spec.expectedBytes) {
                    reqBuilder.header("Range", "bytes=$existing-")
                    totalResumedFrom += existing
                }

                httpClient.newCall(reqBuilder.build()).execute().use { resp ->
                    val code = resp.code
                    if (code != 200 && code != 206 && !(code == 416 && existing == spec.expectedBytes)) {
                        throw IllegalStateException("Download HTTP $code on ${spec.fileName}")
                    }
                    if (code == 200 || code == 206) {
                        if (code == 200) existing = 0L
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
                                if (nowNs - lastEmitNs >= 120_000_000L) {
                                    lastEmitNs = nowNs
                                    val dtSec = ((nowNs - startedNs).toDouble() / 1e9).coerceAtLeast(0.05)
                                    val mbps = (sessionTransferred.toDouble() / (1024.0 * 1024.0)) / dtSec
                                    val curTot = cumulativeDone + fileRecv
                                    synchronized(lock) {
                                        downloadedBytes = curTot
                                        speedMbps = mbps
                                    }
                                    onProgress?.invoke(
                                        JSONObject()
                                            .put("phase", "downloading")
                                            .put("downloadedBytes", curTot)
                                            .put("totalBytes", TOTAL_EXPECTED_BYTES)
                                            .put("speedMbps", mbps)
                                            .put("resumedFromByte", totalResumedFrom)
                                            .put("currentFile", spec.fileName)
                                            .put("sha256Verified", false)
                                    )
                                }
                            }
                        }
                    }
                }

                val (partHex, partBytes) = sha256Hex(partFile)
                if (partBytes != spec.expectedBytes || partHex != spec.expectedSha256) {
                    partFile.delete()
                    throw IllegalStateException("SHA-256 mismatch on ${spec.fileName}")
                }
                if (finalFile.exists()) finalFile.delete()
                if (!partFile.renameTo(finalFile)) {
                    partFile.copyTo(finalFile, overwrite = true)
                    partFile.delete()
                }
                cumulativeDone += spec.expectedBytes
            }

            val check = verifyBundleOnDisk()
            if (!check.verified) {
                throw IllegalStateException("#authority bundle pin check failed after download")
            }
            val totalSec = ((System.nanoTime() - startedNs).toDouble() / 1e9).coerceAtLeast(0.05)
            val finalMbps = if (sessionTransferred > 0L) {
                (sessionTransferred.toDouble() / (1024.0 * 1024.0)) / totalSec
            } else {
                speedMbps
            }
            synchronized(lock) {
                sha256Verified = true
                downloadedBytes = TOTAL_EXPECTED_BYTES
                speedMbps = finalMbps
                lifecycleState = if (PmcNativeBridge.zealotIsLoaded()) "loaded" else "downloaded"
                lastError = null
            }
            onProgress?.invoke(
                JSONObject()
                    .put("phase", "ready")
                    .put("downloadedBytes", TOTAL_EXPECTED_BYTES)
                    .put("totalBytes", TOTAL_EXPECTED_BYTES)
                    .put("speedMbps", finalMbps)
                    .put("resumedFromByte", totalResumedFrom)
                    .put("currentFile", "zealot-gate-96m-q8-v1.zq8")
                    .put("sha256Verified", true)
            )
            getStatus()
        } catch (e: Exception) {
            synchronized(lock) {
                lifecycleState = "error"
                lastError = e.message ?: "Download failed"
            }
            onProgress?.invoke(
                JSONObject()
                    .put("phase", "error")
                    .put("downloadedBytes", downloadedBytes)
                    .put("totalBytes", TOTAL_EXPECTED_BYTES)
                    .put("speedMbps", 0.0)
                    .put("resumedFromByte", totalResumedFrom)
                    .put("currentFile", "")
                    .put("sha256Verified", false)
                    .put("error", e.message ?: "Download failed")
            )
            throw e
        }
    }

    suspend fun load(
        preferredBackend: String?,
        seedLocalPath: String?
    ): JSONObject = withContext(Dispatchers.Default) {
        if (!seedLocalPath.isNullOrBlank()) {
            seedFromLocalDirectoryIfNeeded(seedLocalPath.trim())
        }
        val modelDir = modelDirectory(createIfNeeded = true)
        val check = verifyBundleOnDisk()
        if (!check.verified) {
            synchronized(lock) {
                lifecycleState = "error"
                lastError = "Download and verify zealot-gate-96m-q8-v1 before loading"
            }
            throw IllegalStateException("Download and verify zealot-gate-96m-q8-v1 before loading")
        }
        synchronized(lock) {
            sha256Verified = true
            downloadedBytes = TOTAL_EXPECTED_BYTES
            lifecycleState = "loading"
            lastError = null
        }

        val prefCode = backendCode(preferredBackend) ?: PmcNativeBridge.zealotGetPreferredBackend()
        val avail = sampleAvailableHeadroomBytes()
        val elapsedMs = PmcNativeBridge.zealotLoad(
            modelDir = modelDir.absolutePath,
            zq8Sha = check.zq8Sha,
            zq8Bytes = ZQ8_EXPECTED_BYTES,
            cfgSha = check.cfgSha,
            cfgBytes = CONFIG_EXPECTED_BYTES,
            zbpeSha = check.zbpeSha,
            zbpeBytes = ZBPE_EXPECTED_BYTES,
            availJetsamBytes = avail,
            preferredBackend = prefCode
        )
        for (spec in CARTRIDGE_SPECS) {
            val zctFile = File(modelDir, spec.fileName)
            if (zctFile.isFile && zctFile.length() == spec.expectedBytes) {
                val (sha, len) = sha256Hex(zctFile)
                if (len == spec.expectedBytes && sha.equals(spec.expectedSha256, ignoreCase = true)) {
                    runCatching { PmcNativeBridge.zealotMountCartridgeFile(zctFile.absolutePath) }
                }
            }
        }
        synchronized(lock) {
            loadMs = elapsedMs
            lifecycleState = "loaded"
            lastError = null
        }
        getStatus()
    }

    suspend fun unload(): JSONObject = withContext(Dispatchers.Default) {
        PmcNativeBridge.zealotUnload()
        synchronized(lock) {
            loadMs = 0.0
            lifecycleState = if (sha256Verified) "downloaded" else "not_downloaded"
        }
        getStatus()
    }

    suspend fun deleteModel(): JSONObject = withContext(Dispatchers.IO) {
        PmcNativeBridge.zealotUnload()
        val dir = modelDirectory(createIfNeeded = false)
        if (dir.exists()) {
            dir.deleteRecursively()
        }
        synchronized(lock) {
            sha256Verified = false
            downloadedBytes = 0L
            speedMbps = 0.0
            loadMs = 0.0
            lifecycleState = "not_downloaded"
            lastError = null
        }
        getStatus()
    }

    suspend fun probe(params: JSONObject): JSONObject = withContext(Dispatchers.Default) {
        val outJson = PmcNativeBridge.zealotProbeJson(params.toString())
        JSONObject(outJson)
    }

    suspend fun runBench(runLeakDrill: Boolean, leakDrillOnly: Boolean): Pair<JSONObject, JSONObject> =
        withContext(Dispatchers.Default) {
            val modelDir = modelDirectory(createIfNeeded = true)
            val check = verifyBundleOnDisk()
            if (!check.verified) {
                throw IllegalStateException("Download and verify zealot-gate-96m-q8-v1 before running benchmark")
            }
            val avail = sampleAvailableHeadroomBytes()
            val outJson = PmcNativeBridge.zealotRunBenchJson(
                modelDir = modelDir.absolutePath,
                zq8Sha = check.zq8Sha,
                zq8Bytes = ZQ8_EXPECTED_BYTES,
                cfgSha = check.cfgSha,
                cfgBytes = CONFIG_EXPECTED_BYTES,
                zbpeSha = check.zbpeSha,
                zbpeBytes = ZBPE_EXPECTED_BYTES,
                availJetsamBytes = avail,
                runLeakDrill = runLeakDrill,
                leakDrillOnly = leakDrillOnly
            )
            synchronized(lock) {
                sha256Verified = true
                downloadedBytes = TOTAL_EXPECTED_BYTES
                lifecycleState = if (PmcNativeBridge.zealotIsLoaded()) "loaded" else "downloaded"
            }
            JSONObject(outJson) to getStatus()
        }

    fun admitModelLoad(
        availJetsamBytes: Long,
        workingSetBytes: Long,
        baseDirtyBytes: Long,
        kvBytesPerToken: Long,
        requestedCtxTokens: Long,
        reserveBytes: Long = 0L,
        thermalState: Int = 0
    ): JSONObject {
        val req = JSONObject()
            .put("hwPolicyOp", "mhp_admit_model_load")
            .put("availJetsamBytes", availJetsamBytes)
            .put("workingSetBytes", workingSetBytes)
            .put("baseDirtyBytes", baseDirtyBytes)
            .put("kvBytesPerToken", kvBytesPerToken)
            .put("requestedCtxTokens", requestedCtxTokens)
            .put("reserveBytes", reserveBytes)
            .put("thermalState", thermalState)
        return JSONObject(PmcNativeBridge.zealotProbeJson(req.toString()))
    }

    fun admitAppleFmRecap(op: String, promptBytes: Long, thermalState: Int = 0): JSONObject {
        val req = JSONObject()
            .put("hwPolicyOp", "afmi_check")
            .put("op", op)
            .put("promptBytes", promptBytes)
            .put("thermalState", thermalState)
        return JSONObject(PmcNativeBridge.zealotProbeJson(req.toString()))
    }

    fun admitCloudBaseUrl(url: String, isDebug: Boolean = false): Boolean {
        val req = JSONObject()
            .put("hwPolicyOp", "cloud_url_check")
            .put("url", url)
            .put("isDebug", isDebug)
        return JSONObject(PmcNativeBridge.zealotProbeJson(req.toString())).optBoolean("admitted", false)
    }

    fun runBgFgDrainStress(cycles: Int = 100): JSONObject {
        val req = JSONObject()
            .put("hwPolicyOp", "bg_fg_stress")
            .put("cycles", cycles)
        return JSONObject(PmcNativeBridge.zealotProbeJson(req.toString()))
    }
}
