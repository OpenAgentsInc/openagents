package com.openagents.psioniccode

import android.content.res.AssetManager
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.security.MessageDigest
import java.time.Instant
import java.util.Base64
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit

interface EmbeddedWebBundleSource {
    fun readManifestJson(): String?
    fun readAssetBytes(relPath: String): ByteArray?
}

class AssetManagerEmbeddedWebBundleSource(
    private val assets: AssetManager,
    private val assetPrefix: String = "WebUI"
) : EmbeddedWebBundleSource {
    override fun readManifestJson(): String? =
        try {
            assets.open("$assetPrefix/manifest.json").use { it.readBytes().toString(Charsets.UTF_8) }
        } catch (_: Exception) {
            null
        }

    override fun readAssetBytes(relPath: String): ByteArray? =
        try {
            assets.open("$assetPrefix/$relPath").use { it.readBytes() }
        } catch (_: Exception) {
            null
        }
}

class DirectoryEmbeddedWebBundleSource(private val rootDir: File) : EmbeddedWebBundleSource {
    override fun readManifestJson(): String? {
        val f = File(rootDir, "manifest.json")
        return if (f.isFile) runCatching { f.readText(Charsets.UTF_8) }.getOrNull() else null
    }

    override fun readAssetBytes(relPath: String): ByteArray? {
        val f = File(rootDir, relPath)
        return if (f.isFile) runCatching { f.readBytes() }.getOrNull() else null
    }
}

data class OtaStatusModel(
    val schema: String,
    val bootSlot: String,
    val embeddedGeneration: Long,
    val activeGeneration: Long,
    val stagedGeneration: Long,
    val stagedStrikes: Long,
    val quarantinedGenerations: List<Long>,
    val runtimeFingerprint: String,
    val feedUrl: String?,
    val lastCheckedAt: String?,
    val lastError: String?
) {
    fun toJson(): JSONObject {
        val qArr = JSONArray()
        for (g in quarantinedGenerations) qArr.put(g)
        val obj = JSONObject()
            .put("schema", schema)
            .put("bootSlot", bootSlot)
            .put("embeddedGeneration", embeddedGeneration)
            .put("activeGeneration", activeGeneration)
            .put("stagedGeneration", stagedGeneration)
            .put("stagedStrikes", stagedStrikes)
            .put("quarantinedGenerations", qArr)
            .put("runtimeFingerprint", runtimeFingerprint)
        if (!feedUrl.isNullOrEmpty()) obj.put("feedUrl", feedUrl)
        if (!lastCheckedAt.isNullOrEmpty()) obj.put("lastCheckedAt", lastCheckedAt)
        if (!lastError.isNullOrEmpty()) obj.put("lastError", lastError)
        return obj
    }
}

data class OtaStageModel(
    val updated: Boolean,
    val stagedGeneration: Long,
    val downloadedBlobs: Int,
    val reusedCachedBlobs: Int,
    val downloadedBytes: Long,
    val status: OtaStatusModel
) {
    fun toJson(): JSONObject =
        JSONObject()
            .put("updated", updated)
            .put("stagedGeneration", stagedGeneration)
            .put("downloadedBlobs", downloadedBlobs)
            .put("reusedCachedBlobs", reusedCachedBlobs)
            .put("downloadedBytes", downloadedBytes)
            .put("status", status.toJson())
}

data class OtaApplyModel(
    val applied: Boolean,
    val activeGeneration: Long,
    val deferredReason: String?,
    val status: OtaStatusModel
) {
    fun toJson(): JSONObject {
        val obj = JSONObject()
            .put("applied", applied)
            .put("activeGeneration", activeGeneration)
            .put("status", status.toJson())
        if (!deferredReason.isNullOrEmpty()) obj.put("deferredReason", deferredReason)
        return obj
    }
}

/**
 * Native Android PMU1 (`oa.psionic.mobile.pmu1.v1`) content-addressed `zstd` WebUI OTA supervisor
 * (`#15041`), enforcing `#authority` Coax JNI Ed25519 signature verification, `runtimeFingerprint`
 * equality, `<sha256>.zst` CAS delta deduplication, a `30 s` `boot.markInteractive` watchdog,
 * and automatic 2-strike rollback quarantine.
 */
class OtaSupervisor(
    private val embeddedSource: EmbeddedWebBundleSource,
    private val storageRoot: File,
    private val httpClient: OkHttpClient = defaultHttpClient(),
    private val watchdogMs: Long = DEFAULT_WATCHDOG_MS,
    private val overrideTestPubkey32: ByteArray? = null,
    clearOnBoot: Boolean = false,
    initialFeedUrl: String? = null,
    channel: String = DEFAULT_CHANNEL,
    defaultFeedUrl: String? = DEFAULT_PRODUCTION_FEED_URL,
    private val enforceHttps: Boolean = !BuildConfig.DEBUG
) {
    private class OtaHttpStatusException(val statusCode: Int, val url: String) :
        IllegalStateException("OTA HTTP $statusCode fetching $url")

    private val lock = Any()
    private val slotsDir = File(storageRoot, "slots")
    private val casDir = File(storageRoot, "cas")
    private val stateFile = File(storageRoot, "state.json")
    private val scheduler: ScheduledExecutorService = Executors.newSingleThreadScheduledExecutor { r ->
        Thread(r, "psionic-ota-watchdog").apply { isDaemon = true }
    }

    val channel: String = sanitizeChannel(channel)
    val embeddedGeneration: Long
    val runtimeFingerprint: String
    private val embeddedShaToRelPath: Map<String, String>

    private var activeGeneration: Long = 0L
    private var stagedGeneration: Long = 0L
    private var stagedStrikes: Long = 0L
    private var inFlightBootGeneration: Long = 0L
    private val quarantinedGenerations = LinkedHashSet<Long>()
    private var feedUrl: String? = null
    private var lastCheckedAt: String? = null
    private var lastError: String? = null

    private var currentSlotKind: String = "embedded"
    private var currentServingGen: Long = 0L
    private var currentServingDir: File? = null
    private var watchdogFuture: ScheduledFuture<*>? = null

    @Volatile
    var onReloadFallbackRequired: (() -> Unit)? = null

    @Volatile
    var onBootInteractiveConfirmed: (() -> Unit)? = null

    init {
        if (clearOnBoot && storageRoot.exists()) {
            storageRoot.deleteRecursively()
        }
        slotsDir.mkdirs()
        casDir.mkdirs()

        var embGen = 1L
        var embFp = "0".repeat(64)
        val embMap = LinkedHashMap<String, String>()
        val manifestRaw = embeddedSource.readManifestJson()
        if (!manifestRaw.isNullOrEmpty()) {
            runCatching {
                val obj = JSONObject(manifestRaw)
                if (obj.has("embeddedGeneration")) {
                    val g = obj.optLong("embeddedGeneration", 1L)
                    if (g >= 0L) embGen = g
                }
                val fp = obj.optString("runtimeFingerprint", "")
                if (fp.length == 64) embFp = fp
                val filesObj = obj.optJSONObject("files")
                if (filesObj != null) {
                    val keys = filesObj.keys()
                    while (keys.hasNext()) {
                        val rel = keys.next()
                        val sha = filesObj.optJSONObject(rel)?.optString("sha256", "")?.lowercase().orEmpty()
                        if (sha.length == 64) {
                            embMap[sha] = rel
                        }
                    }
                }
            }
        }
        embeddedGeneration = embGen
        runtimeFingerprint = embFp
        embeddedShaToRelPath = embMap
        currentServingGen = embGen

        loadStateLocked()
        val trimmedInitial = initialFeedUrl?.trim().orEmpty()
        if (trimmedInitial.isNotEmpty() && isAllowedFeedUrl(trimmedInitial, enforceHttps)) {
            feedUrl = trimmedInitial
            persistStateLocked()
        } else if (feedUrl.isNullOrBlank()) {
            val allowDefault = enforceHttps || overrideTestPubkey32 == null
            val fallback = defaultFeedUrl?.trim()?.takeIf { it.isNotEmpty() }
            if (allowDefault && fallback != null && isAllowedFeedUrl(fallback, enforceHttps)) {
                feedUrl = fallback
            }
        }
        if (enforceHttps && (feedUrl.isNullOrBlank() || !isAllowedFeedUrl(feedUrl!!, true))) {
            feedUrl = DEFAULT_PRODUCTION_FEED_URL
            persistStateLocked()
        }
    }

    /** Returns `null` when serving `embedded` (`assets/WebUI/`), or the unpacked slot `File` directory. */
    fun currentSlotDirectory(): File? = synchronized(lock) { currentServingDir }

    fun statusSnapshot(): OtaStatusModel = synchronized(lock) { buildStatusLocked() }

    fun selectAndArmBootSlot(): File? = synchronized(lock) {
        if (inFlightBootGeneration > 0L && inFlightBootGeneration == stagedGeneration) {
            inFlightBootGeneration = 0L
            recordStagedStrikeLocked()
        } else if (inFlightBootGeneration > 0L) {
            inFlightBootGeneration = 0L
            persistStateLocked()
        }
        activateSelectedSlotLocked()
    }

    fun markInteractive() {
        val cb: (() -> Unit)?
        synchronized(lock) {
            cancelWatchdogLocked()
            if (currentSlotKind == "staged_ota" && stagedGeneration > 0L && currentServingGen == stagedGeneration) {
                val prevActive = activeGeneration
                activeGeneration = stagedGeneration
                stagedGeneration = 0L
                stagedStrikes = 0L
                inFlightBootGeneration = 0L
                currentSlotKind = "active_ota"
                persistStateLocked()
                if (prevActive > 0L && prevActive != activeGeneration) {
                    slotDirectory(prevActive).deleteRecursively()
                }
            } else if (inFlightBootGeneration != 0L) {
                inFlightBootGeneration = 0L
                persistStateLocked()
            }
            cb = onBootInteractiveConfirmed
        }
        cb?.invoke()
    }

    fun applyStagedIfIdle(
        voiceActive: Boolean,
        turnActive: Boolean,
        approvalPending: Boolean,
        hasUnsentDraft: Boolean
    ): Pair<OtaApplyModel, Boolean> = synchronized(lock) {
        val canReload = PmcNativeBridge.pmuCanApplyLiveReload(
            voiceActive = voiceActive,
            turnActive = turnActive,
            approvalPending = approvalPending,
            hasUnsentDraft = hasUnsentDraft
        )
        if (!canReload) {
            return OtaApplyModel(
                applied = false,
                activeGeneration = if (currentServingGen > 0L) currentServingGen else embeddedGeneration,
                deferredReason = "session_busy_or_draft_unsent",
                status = buildStatusLocked()
            ) to false
        }
        if (stagedGeneration <= embeddedGeneration || stagedGeneration <= activeGeneration) {
            return OtaApplyModel(
                applied = false,
                activeGeneration = if (currentServingGen > 0L) currentServingGen else embeddedGeneration,
                deferredReason = "no_staged_update",
                status = buildStatusLocked()
            ) to false
        }
        activateSelectedSlotLocked()
        val applied = (currentSlotKind == "staged_ota")
        return OtaApplyModel(
            applied = applied,
            activeGeneration = if (currentServingGen > 0L) currentServingGen else embeddedGeneration,
            deferredReason = if (applied) null else "staged_slot_unavailable",
            status = buildStatusLocked()
        ) to applied
    }

    suspend fun checkAndStage(overrideFeedUrl: String? = null): OtaStageModel =
        withContext(Dispatchers.IO) {
            val effectiveFeed = synchronized(lock) {
                val clean = overrideFeedUrl?.trim().orEmpty()
                if (clean.isNotEmpty()) {
                    if (!isAllowedFeedUrl(clean, enforceHttps)) {
                        throw IllegalArgumentException("Invalid PMU1 OTA feed URL: $clean")
                    }
                    feedUrl = clean
                    persistStateLocked()
                    clean
                } else {
                    val saved = feedUrl?.trim().orEmpty()
                    if (saved.isEmpty()) {
                        throw IllegalStateException("Missing PMU1 OTA feed URL")
                    }
                    if (!isAllowedFeedUrl(saved, enforceHttps)) {
                        throw IllegalArgumentException("Invalid PMU1 OTA feed URL: $saved")
                    }
                    saved
                }
            }
            try {
                performCheckAndStage(effectiveFeed)
            } catch (e: Exception) {
                synchronized(lock) {
                    lastCheckedAt = Instant.now().toString()
                    lastError = e.message ?: "OTA check failed"
                    persistStateLocked()
                }
                throw e
            }
        }

    fun shutdown() {
        synchronized(lock) {
            cancelWatchdogLocked()
        }
        scheduler.shutdownNow()
    }

    private fun performCheckAndStage(feedUrlStr: String): OtaStageModel {
        val resolved = resolveFeedUrls(
            raw = feedUrlStr,
            channel = channel,
            runtimeFingerprint = runtimeFingerprint,
            enforceHttps = enforceHttps
        ) ?: throw IllegalArgumentException("Invalid PMU1 OTA feed URL: $feedUrlStr")
        val casBaseUrl = resolved.casBaseUrl.trimEnd('/')

        val manifestRaw = fetchManifestBytes(
            primaryUrl = resolved.primaryManifestUrl,
            fallbackFlatUrl = resolved.fallbackFlatManifestUrl
        ).toString(Charsets.UTF_8)
        val manifestObj = JSONObject(manifestRaw)
        val schema = manifestObj.optString("schema", "")
        val format = manifestObj.optString("format", "")
        val expectedSchema = PmcNativeBridge.pmuSchemaId()
        if (schema != expectedSchema || format != "PMU1") {
            throw IllegalArgumentException("Unexpected PMU1 manifest schema=$schema format=$format")
        }

        val generation = manifestObj.optLong("generation", -1L)
        if (generation <= 0L) {
            throw IllegalArgumentException("Invalid PMU1 manifest generation=$generation")
        }
        val manifestFp = manifestObj.optString("runtimeFingerprint", "")
        if (manifestFp.length != 64 || manifestFp != runtimeFingerprint) {
            throw SecurityException("PMU1 manifest runtimeFingerprint mismatch")
        }
        val totalBytes = manifestObj.optLong("totalBytes", -1L)
        val sigB64Url = manifestObj.optString("ed25519Signature", "")
        val filesObj = manifestObj.optJSONObject("files")
            ?: throw IllegalArgumentException("Missing files map in PMU1 manifest")

        val (activeGen, curStagedGen, qSnapshot) = synchronized(lock) {
            Triple(activeGeneration, stagedGeneration, quarantinedGenerations.toSet())
        }

        // Already up-to-date (embedded or active generation >= manifest generation) -> clean no-op
        if (generation <= embeddedGeneration || generation <= activeGen) {
            val snap = synchronized(lock) {
                lastCheckedAt = Instant.now().toString()
                lastError = null
                persistStateLocked()
                buildStatusLocked()
            }
            return OtaStageModel(
                updated = false,
                stagedGeneration = curStagedGen,
                downloadedBlobs = 0,
                reusedCachedBlobs = 0,
                downloadedBytes = 0L,
                status = snap
            )
        }

        if (generation == curStagedGen && generation > activeGen && generation > embeddedGeneration) {
            val snap = synchronized(lock) {
                lastCheckedAt = Instant.now().toString()
                lastError = null
                persistStateLocked()
                buildStatusLocked()
            }
            return OtaStageModel(
                updated = false,
                stagedGeneration = curStagedGen,
                downloadedBlobs = 0,
                reusedCachedBlobs = filesObj.length(),
                downloadedBytes = 0L,
                status = snap
            )
        }

        val sortedPaths = ArrayList<String>(filesObj.length())
        val keysIter = filesObj.keys()
        while (keysIter.hasNext()) {
            sortedPaths.add(keysIter.next())
        }
        sortedPaths.sort()

        val canonicalLines = ArrayList<String>(5 + sortedPaths.size)
        canonicalLines.add("pmu1-manifest-v1")
        canonicalLines.add(format)
        canonicalLines.add(generation.toString())
        canonicalLines.add(manifestFp)
        canonicalLines.add(totalBytes.toString())
        for (rel in sortedPaths) {
            val f = filesObj.getJSONObject(rel)
            val sha = f.getString("sha256")
            val bytes = f.getLong("bytes")
            val zSha = f.getString("zstdSha256")
            val zBytes = f.getLong("zstdBytes")
            canonicalLines.add("$rel:$sha:$bytes:$zSha:$zBytes")
        }
        val canonicalPayload = canonicalLines.joinToString("\n").toByteArray(Charsets.UTF_8)
        val sigBytes = decodeBase64Url(sigB64Url)
        if (sigBytes == null || sigBytes.size != 64) {
            throw SecurityException("Invalid 64-byte Ed25519 signature in PMU1 manifest")
        }

        val effectiveQuarantined = if (qSnapshot.contains(generation)) {
            generation
        } else {
            qSnapshot.maxOrNull() ?: -1L
        }
        val pathsNewlineSep = sortedPaths.joinToString("\n")

        val admitted = if (overrideTestPubkey32 != null) {
            PmcNativeBridge.pmuVerifyAndAdmitManifestWithKey(
                pubkey32 = overrideTestPubkey32,
                canonicalMsg = canonicalPayload,
                sig64 = sigBytes,
                manifestFp = manifestFp,
                hostFp = runtimeFingerprint,
                generation = generation,
                embeddedGen = embeddedGeneration,
                activeGen = activeGen,
                quarantinedGen = effectiveQuarantined,
                pathsNewlineSep = pathsNewlineSep
            )
        } else {
            PmcNativeBridge.pmuVerifyAndAdmitManifest(
                canonicalMsg = canonicalPayload,
                sig64 = sigBytes,
                manifestFp = manifestFp,
                hostFp = runtimeFingerprint,
                generation = generation,
                embeddedGen = embeddedGeneration,
                activeGen = activeGen,
                quarantinedGen = effectiveQuarantined,
                pathsNewlineSep = pathsNewlineSep
            )
        }
        if (!admitted) {
            throw SecurityException("PMU1 manifest rejected by #authority Coax policy (gen=$generation)")
        }

        val tmpSlot = File(slotsDir, "tmp-$generation-${UUID.randomUUID()}")
        tmpSlot.mkdirs()
        val tmpCanonicalPrefix = tmpSlot.canonicalPath + File.separator

        var downloadedBlobs = 0
        var reusedCachedBlobs = 0
        var downloadedBytes = 0L
        var computedTotalBytes = 0L

        try {
            for (rel in sortedPaths) {
                if (!PmcNativeBridge.pmuAdmitAssetPath(rel)) {
                    throw SecurityException("Forbidden asset path in PMU1 manifest: $rel")
                }
                val entry = filesObj.getJSONObject(rel)
                val expectedSha = entry.getString("sha256").lowercase()
                val expectedBytes = entry.getLong("bytes")
                val expectedZstdSha = entry.getString("zstdSha256").lowercase()
                val expectedZstdBytes = entry.getLong("zstdBytes")

                val targetFile = File(tmpSlot, rel)
                if (!targetFile.canonicalPath.startsWith(tmpCanonicalPrefix)) {
                    throw SecurityException("Path traversal in PMU1 asset: $rel")
                }
                targetFile.parentFile?.mkdirs()

                val casFile = File(casDir, expectedSha)
                val rawBytes: ByteArray
                val cached = readVerifiedFile(casFile, expectedSha, expectedBytes)
                if (cached != null) {
                    rawBytes = cached
                    reusedCachedBlobs += 1
                } else {
                    val embRel = embeddedShaToRelPath[expectedSha]
                    val embBytes = if (embRel != null) embeddedSource.readAssetBytes(embRel) else null
                    if (embBytes != null && embBytes.size.toLong() == expectedBytes && sha256Hex(embBytes) == expectedSha) {
                        casFile.writeBytes(embBytes)
                        rawBytes = embBytes
                        reusedCachedBlobs += 1
                    } else {
                        val zstBytes = fetchBytes("$casBaseUrl/cas/$expectedSha.zst")
                        if (zstBytes.size.toLong() != expectedZstdBytes || sha256Hex(zstBytes) != expectedZstdSha) {
                            throw SecurityException("CAS zstd integrity mismatch for $rel")
                        }
                        val decompressed = PmcNativeBridge.zstdDecompress(zstBytes, MAX_BLOB_BYTES)
                            ?: throw SecurityException("Native zstd frame decompression failed for $rel")
                        if (decompressed.size.toLong() != expectedBytes || sha256Hex(decompressed) != expectedSha) {
                            throw SecurityException("Decompressed asset SHA-256 mismatch for $rel")
                        }
                        casFile.writeBytes(decompressed)
                        rawBytes = decompressed
                        downloadedBlobs += 1
                        downloadedBytes += zstBytes.size.toLong()
                    }
                }

                computedTotalBytes += rawBytes.size.toLong()
                targetFile.writeBytes(rawBytes)
            }

            if (computedTotalBytes != totalBytes) {
                throw SecurityException("Unpacked totalBytes $computedTotalBytes != $totalBytes")
            }

            val finalSlot = slotDirectory(generation)
            if (finalSlot.exists()) {
                finalSlot.deleteRecursively()
            }
            check(tmpSlot.renameTo(finalSlot)) {
                "Failed to atomically move staged OTA slot into ${finalSlot.absolutePath}"
            }
        } finally {
            if (tmpSlot.exists()) {
                tmpSlot.deleteRecursively()
            }
        }

        val (oldStaged, servingGen, snap) = synchronized(lock) {
            val prev = stagedGeneration
            val serving = currentServingGen
            stagedGeneration = generation
            stagedStrikes = 0L
            lastCheckedAt = Instant.now().toString()
            lastError = null
            persistStateLocked()
            Triple(prev, serving, buildStatusLocked())
        }

        if (oldStaged > 0L && oldStaged != generation && oldStaged != activeGen && oldStaged != servingGen) {
            slotDirectory(oldStaged).deleteRecursively()
        }

        return OtaStageModel(
            updated = true,
            stagedGeneration = generation,
            downloadedBlobs = downloadedBlobs,
            reusedCachedBlobs = reusedCachedBlobs,
            downloadedBytes = downloadedBytes,
            status = snap
        )
    }

    private fun fetchManifestBytes(primaryUrl: String, fallbackFlatUrl: String?): ByteArray {
        return try {
            fetchBytes(primaryUrl, noCache = true)
        } catch (e: OtaHttpStatusException) {
            if (e.statusCode == 404 && fallbackFlatUrl != null) {
                fetchBytes(fallbackFlatUrl, noCache = true)
            } else {
                throw e
            }
        } catch (e: IllegalArgumentException) {
            if (primaryUrl.startsWith("file://") && fallbackFlatUrl != null) {
                fetchBytes(fallbackFlatUrl, noCache = true)
            } else {
                throw e
            }
        }
    }

    private fun fetchBytes(urlOrFile: String, noCache: Boolean = false): ByteArray {
        if (urlOrFile.startsWith("file://")) {
            val f = File(java.net.URI(urlOrFile))
            if (!f.isFile) throw IllegalArgumentException("Missing file URL: $urlOrFile")
            return f.readBytes()
        }
        val builder = Request.Builder().url(urlOrFile).get()
        if (noCache) {
            builder.header("Cache-Control", "no-cache")
        }
        httpClient.newCall(builder.build()).execute().use { resp ->
            if (!resp.isSuccessful) {
                throw OtaHttpStatusException(resp.code, urlOrFile)
            }
            return resp.body?.bytes() ?: ByteArray(0)
        }
    }

    private fun activateSelectedSlotLocked(): File? {
        cancelWatchdogLocked()

        if (stagedGeneration > 0L && !File(slotDirectory(stagedGeneration), "index.html").isFile) {
            stagedGeneration = 0L
            stagedStrikes = 0L
        }
        if (activeGeneration > 0L && !File(slotDirectory(activeGeneration), "index.html").isFile) {
            activeGeneration = 0L
        }

        val effectiveQuarantined = when {
            stagedGeneration > 0L && quarantinedGenerations.contains(stagedGeneration) -> stagedGeneration
            activeGeneration > 0L && quarantinedGenerations.contains(activeGeneration) -> activeGeneration
            else -> quarantinedGenerations.maxOrNull() ?: -1L
        }

        val slotCode = PmcNativeBridge.pmuSelectBootSlot(
            embeddedGen = embeddedGeneration,
            activeGen = activeGeneration,
            stagedGen = stagedGeneration,
            stagedStrikes = stagedStrikes,
            quarantinedGen = effectiveQuarantined
        )

        if (slotCode == 2 && stagedGeneration > 0L) {
            val dir = slotDirectory(stagedGeneration)
            currentSlotKind = "staged_ota"
            currentServingGen = stagedGeneration
            currentServingDir = dir
            inFlightBootGeneration = stagedGeneration
            persistStateLocked()
            armWatchdogLocked(stagedGeneration)
            return dir
        }

        if (slotCode == 1 && activeGeneration > 0L) {
            val dir = slotDirectory(activeGeneration)
            currentSlotKind = "active_ota"
            currentServingGen = activeGeneration
            currentServingDir = dir
            inFlightBootGeneration = 0L
            persistStateLocked()
            return dir
        }

        currentSlotKind = "embedded"
        currentServingGen = embeddedGeneration
        currentServingDir = null
        inFlightBootGeneration = 0L
        persistStateLocked()
        return null
    }

    private fun armWatchdogLocked(expectedGen: Long) {
        watchdogFuture = scheduler.schedule(
            { handleWatchdogExpired(expectedGen) },
            watchdogMs,
            TimeUnit.MILLISECONDS
        )
    }

    private fun cancelWatchdogLocked() {
        watchdogFuture?.cancel(false)
        watchdogFuture = null
    }

    private fun handleWatchdogExpired(expectedGen: Long) {
        val cb: (() -> Unit)?
        synchronized(lock) {
            if (currentSlotKind != "staged_ota" || stagedGeneration != expectedGen || expectedGen <= 0L) {
                return
            }
            watchdogFuture = null
            inFlightBootGeneration = 0L
            recordStagedStrikeLocked()

            if (activeGeneration > embeddedGeneration && !quarantinedGenerations.contains(activeGeneration)) {
                val aDir = slotDirectory(activeGeneration)
                if (File(aDir, "index.html").isFile) {
                    currentSlotKind = "active_ota"
                    currentServingGen = activeGeneration
                    currentServingDir = aDir
                } else {
                    currentSlotKind = "embedded"
                    currentServingGen = embeddedGeneration
                    currentServingDir = null
                }
            } else {
                currentSlotKind = "embedded"
                currentServingGen = embeddedGeneration
                currentServingDir = null
            }
            persistStateLocked()
            cb = onReloadFallbackRequired
        }
        cb?.invoke()
    }

    private fun recordStagedStrikeLocked() {
        if (stagedGeneration <= 0L) return
        stagedStrikes += 1L
        lastError = "Staged generation $stagedGeneration failed boot.markInteractive health window (strike $stagedStrikes)"
        if (PmcNativeBridge.pmuShouldQuarantineStrikes(stagedStrikes)) {
            val badGen = stagedGeneration
            quarantinedGenerations.add(badGen)
            stagedGeneration = 0L
            stagedStrikes = 0L
            slotDirectory(badGen).deleteRecursively()
        }
        persistStateLocked()
    }

    private fun slotDirectory(generation: Long): File = File(slotsDir, generation.toString())

    private fun buildStatusLocked(): OtaStatusModel =
        OtaStatusModel(
            schema = PMU1_SCHEMA_ID,
            bootSlot = currentSlotKind,
            embeddedGeneration = embeddedGeneration,
            activeGeneration = activeGeneration,
            stagedGeneration = stagedGeneration,
            stagedStrikes = stagedStrikes,
            quarantinedGenerations = quarantinedGenerations.sorted(),
            runtimeFingerprint = runtimeFingerprint,
            feedUrl = feedUrl,
            lastCheckedAt = lastCheckedAt,
            lastError = lastError
        )

    private fun loadStateLocked() {
        if (!stateFile.isFile) return
        runCatching {
            val obj = JSONObject(stateFile.readText(Charsets.UTF_8))
            activeGeneration = obj.optLong("activeGeneration", 0L)
            stagedGeneration = obj.optLong("stagedGeneration", 0L)
            stagedStrikes = obj.optLong("stagedStrikes", 0L)
            inFlightBootGeneration = obj.optLong("inFlightBootGeneration", 0L)
            val qArr = obj.optJSONArray("quarantinedGenerations")
            if (qArr != null) {
                for (i in 0 until qArr.length()) {
                    quarantinedGenerations.add(qArr.optLong(i))
                }
            }
            feedUrl = obj.optString("feedUrl", "").takeIf { it.isNotEmpty() }
            lastCheckedAt = obj.optString("lastCheckedAt", "").takeIf { it.isNotEmpty() }
            lastError = obj.optString("lastError", "").takeIf { it.isNotEmpty() }
        }
    }

    private fun persistStateLocked() {
        val qArr = JSONArray()
        for (g in quarantinedGenerations.sorted()) qArr.put(g)
        val obj = JSONObject()
            .put("activeGeneration", activeGeneration)
            .put("stagedGeneration", stagedGeneration)
            .put("stagedStrikes", stagedStrikes)
            .put("inFlightBootGeneration", inFlightBootGeneration)
            .put("quarantinedGenerations", qArr)
        if (!feedUrl.isNullOrEmpty()) obj.put("feedUrl", feedUrl)
        if (!lastCheckedAt.isNullOrEmpty()) obj.put("lastCheckedAt", lastCheckedAt)
        if (!lastError.isNullOrEmpty()) obj.put("lastError", lastError)

        val tmp = File(storageRoot, "state.json.tmp")
        tmp.writeText(obj.toString(), Charsets.UTF_8)
        tmp.renameTo(stateFile)
    }

    data class ResolvedFeedUrls(
        val primaryManifestUrl: String,
        val fallbackFlatManifestUrl: String?,
        val casBaseUrl: String
    )

    companion object {
        val PMU1_SCHEMA_ID: String
            get() = PmcNativeBridge.pmuSchemaId()
        const val DEFAULT_PRODUCTION_FEED_URL = "https://releases.openagents.com/psionic-mobile/ota"
        const val DEFAULT_CHANNEL = "prod"
        const val DEFAULT_WATCHDOG_MS = 30_000L
        private const val MAX_BLOB_BYTES = 32L * 1024L * 1024L

        fun sanitizeChannel(raw: String): String {
            val trimmed = raw.trim()
            if (trimmed.isEmpty() || trimmed.contains("..")) return DEFAULT_CHANNEL
            val valid = trimmed.all { ch ->
                ch in 'a'..'z' || ch in 'A'..'Z' || ch in '0'..'9' || ch == '-' || ch == '_' || ch == '.'
            }
            return if (valid) trimmed else DEFAULT_CHANNEL
        }

        fun isLoopbackUrl(raw: String): Boolean {
            val trimmed = raw.trim()
            if (trimmed.startsWith("file://")) return true
            val host = runCatching { java.net.URI(trimmed).host?.lowercase() }.getOrNull() ?: return false
            return host == "127.0.0.1" || host == "localhost" || host == "::1" || host == "10.0.2.2"
        }

        fun isAllowedFeedUrl(raw: String, enforceHttps: Boolean = !BuildConfig.DEBUG): Boolean {
            val trimmed = raw.trim()
            val uri = runCatching { java.net.URI(trimmed) }.getOrNull() ?: return false
            val scheme = uri.scheme?.lowercase() ?: return false
            if (enforceHttps) {
                return scheme == "https" && !uri.host.isNullOrEmpty()
            }
            if (scheme == "https" || scheme == "http") {
                return !uri.host.isNullOrEmpty()
            }
            return scheme == "file"
        }

        fun resolveFeedUrls(
            raw: String,
            channel: String,
            runtimeFingerprint: String,
            enforceHttps: Boolean = !BuildConfig.DEBUG
        ): ResolvedFeedUrls? {
            val trimmed = raw.trim()
            if (!isAllowedFeedUrl(trimmed, enforceHttps)) return null
            if (trimmed.endsWith(".json")) {
                val parent = trimmed.substringBeforeLast('/')
                val parentSeg = parent.substringAfterLast('/')
                val isFpSeg = parentSeg.length == 64 && parentSeg.all {
                    it in '0'..'9' || it in 'a'..'f' || it in 'A'..'F'
                }
                val casBase = if (isFpSeg) {
                    parent.substringBeforeLast('/').substringBeforeLast('/')
                } else {
                    parent
                }
                return ResolvedFeedUrls(
                    primaryManifestUrl = trimmed,
                    fallbackFlatManifestUrl = null,
                    casBaseUrl = casBase
                )
            }
            val base = trimmed.trimEnd('/')
            val cleanChannel = sanitizeChannel(channel)
            val primary = "$base/$cleanChannel/$runtimeFingerprint/latest.pmu1.json"
            val allowFlatFallback = !enforceHttps || isLoopbackUrl(trimmed)
            val fallback = if (allowFlatFallback) "$base/latest.pmu1.json" else null
            return ResolvedFeedUrls(
                primaryManifestUrl = primary,
                fallbackFlatManifestUrl = fallback,
                casBaseUrl = base
            )
        }

        private fun defaultHttpClient(): OkHttpClient =
            OkHttpClient.Builder()
                .connectTimeout(10, TimeUnit.SECONDS)
                .readTimeout(20, TimeUnit.SECONDS)
                .build()

        private fun readVerifiedFile(file: File, expectedSha: String, expectedBytes: Long): ByteArray? {
            if (!file.isFile || file.length() != expectedBytes) return null
            val bytes = runCatching { file.readBytes() }.getOrNull() ?: return null
            return if (sha256Hex(bytes) == expectedSha) bytes else null
        }

        fun sha256Hex(bytes: ByteArray): String {
            val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
            val sb = StringBuilder(64)
            for (b in digest) {
                sb.append(String.format("%02x", b))
            }
            return sb.toString()
        }

        fun decodeBase64Url(raw: String): ByteArray? =
            runCatching {
                val trimmed = raw.trim()
                if (trimmed.isEmpty()) return null
                Base64.getUrlDecoder().decode(trimmed)
            }.getOrNull()

        fun decodeHex(hex: String): ByteArray? {
            val clean = hex.trim()
            if (clean.length % 2 != 0) return null
            val out = ByteArray(clean.length / 2)
            for (i in out.indices) {
                val hi = Character.digit(clean[i * 2], 16)
                val lo = Character.digit(clean[i * 2 + 1], 16)
                if (hi < 0 || lo < 0) return null
                out[i] = ((hi shl 4) or lo).toByte()
            }
            return out
        }
    }
}
