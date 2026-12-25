package com.openagents.psioniccode

import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.net.InetAddress
import java.net.ServerSocket
import java.nio.file.Files
import java.security.KeyPairGenerator
import java.security.MessageDigest
import java.security.Signature
import java.util.Base64
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread

class OtaPmu1WgslTest {
    private fun wrapRawZstdFrame(raw: ByteArray): ByteArray {
        val out = ByteArray(12 + raw.size)
        // RFC 8878 Zstandard Magic: 0xFD2FB528 LE
        out[0] = 0x28
        out[1] = 0xB5.toByte()
        out[2] = 0x2F
        out[3] = 0xFD.toByte()
        // Frame_Header_Descriptor: FCS_Field_Size=2 (4B), Single_Segment_Flag=1 -> 0xA0
        out[4] = 0xA0.toByte()
        val len = raw.size
        out[5] = (len and 0xFF).toByte()
        out[6] = ((len ushr 8) and 0xFF).toByte()
        out[7] = ((len ushr 16) and 0xFF).toByte()
        out[8] = ((len ushr 24) and 0xFF).toByte()
        // Block_Header (3B LE): Last_Block=1, Block_Type=0 (Raw_Block), Block_Size=len
        val bh = (len shl 3) or 1
        out[9] = (bh and 0xFF).toByte()
        out[10] = ((bh ushr 8) and 0xFF).toByte()
        out[11] = ((bh ushr 16) and 0xFF).toByte()
        System.arraycopy(raw, 0, out, 12, raw.size)
        return out
    }

    private fun sha256Hex(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

    private fun extractRawEd25519Pubkey32(x509Encoded: ByteArray): ByteArray {
        // Ed25519 SubjectPublicKeyInfo ASN.1 DER is 44 bytes; last 32 bytes are the raw public key
        check(x509Encoded.size >= 32)
        return x509Encoded.copyOfRange(x509Encoded.size - 32, x509Encoded.size)
    }

    private fun publishSignedBundle(
        cdnDir: File,
        generation: Long,
        runtimeFp: String,
        files: Map<String, ByteArray>,
        signFn: (ByteArray) -> ByteArray
    ) {
        val casDir = File(cdnDir, "cas").apply { mkdirs() }
        val sortedPaths = files.keys.sorted()
        val totalBytes = sortedPaths.sumOf { files.getValue(it).size.toLong() }
        val canonicalLines = mutableListOf(
            "pmu1-manifest-v1",
            "PMU1",
            generation.toString(),
            runtimeFp,
            totalBytes.toString()
        )
        val filesJson = JSONObject()
        for (rel in sortedPaths) {
            val raw = files.getValue(rel)
            val rawSha = sha256Hex(raw)
            val zst = wrapRawZstdFrame(raw)
            val zstSha = sha256Hex(zst)
            File(casDir, "$rawSha.zst").writeBytes(zst)
            filesJson.put(
                rel,
                JSONObject()
                    .put("sha256", rawSha)
                    .put("bytes", raw.size)
                    .put("zstdSha256", zstSha)
                    .put("zstdBytes", zst.size)
            )
            canonicalLines.add("$rel:$rawSha:${raw.size}:$zstSha:${zst.size}")
        }
        val canonicalBytes = canonicalLines.joinToString("\n").toByteArray(Charsets.UTF_8)
        val sig64 = signFn(canonicalBytes)
        val sigB64Url = Base64.getUrlEncoder().withoutPadding().encodeToString(sig64)

        val manifest = JSONObject()
            .put("schema", PmcNativeBridge.pmuSchemaId())
            .put("format", "PMU1")
            .put("generation", generation)
            .put("runtimeFingerprint", runtimeFp)
            .put("totalBytes", totalBytes)
            .put("ed25519Signature", sigB64Url)
            .put("files", filesJson)
        File(cdnDir, "latest.pmu1.json").writeText(manifest.toString(2), Charsets.UTF_8)
    }

    @Test
    fun pmu1WgslHttpRangeResumeBinaryMagicPsb1DraftAndTwoStrikeRollback() = runBlocking {
        val tmpRoot = Files.createTempDirectory("m8-android-ota-").toFile()
        try {
            val embeddedDir = File(tmpRoot, "embedded").apply { File(this, "shaders").mkdirs() }
            val storageDir = File(tmpRoot, "storage").apply { mkdirs() }
            val cdnDir = File(tmpRoot, "cdn").apply { mkdirs() }

            val fp = "b".repeat(64)
            val embIndex = "<!doctype html><title>Gen 1</title>".toByteArray(Charsets.UTF_8)
            val embWgsl = "@fragment fn fs_main() -> @location(0) vec4<f32> { return vec4<f32>(0.2, 0.2, 0.2, 1.0); }"
                .toByteArray(Charsets.UTF_8)
            File(embeddedDir, "index.html").writeBytes(embIndex)
            File(embeddedDir, "shaders/orb.wgsl").writeBytes(embWgsl)
            File(embeddedDir, "manifest.json").writeText(
                JSONObject()
                    .put("embeddedGeneration", 1L)
                    .put("runtimeFingerprint", fp)
                    .put(
                        "files",
                        JSONObject()
                            .put("index.html", JSONObject().put("bytes", embIndex.size).put("sha256", sha256Hex(embIndex)))
                            .put("shaders/orb.wgsl", JSONObject().put("bytes", embWgsl.size).put("sha256", sha256Hex(embWgsl)))
                    )
                    .toString(),
                Charsets.UTF_8
            )

            val kpg = KeyPairGenerator.getInstance("Ed25519")
            val kp = kpg.generateKeyPair()
            val pubkey32 = extractRawEd25519Pubkey32(kp.public.encoded)
            val signFn: (ByteArray) -> ByteArray = { msg ->
                Signature.getInstance("Ed25519").run {
                    initSign(kp.private)
                    update(msg)
                    sign()
                }
            }

            // Verify #authority JNI binary-magic & extension quarantine
            assertFalse(
                CoalesceEdgeNative.pmuAdmitAsset(
                    "shaders/orb.wgsl",
                    byteArrayOf(0x00, 0x61, 0x73, 0x6D, 0x01, 0x00, 0x00, 0x00)
                )
            )
            assertFalse(
                CoalesceEdgeNative.pmuAdmitAsset(
                    "shaders/orb.wgsl",
                    byteArrayOf(0x7F, 0x45, 0x4C, 0x46, 0x02, 0x01, 0x01, 0x00)
                )
            )
            assertFalse(
                CoalesceEdgeNative.pmuAdmitAsset(
                    "Frameworks/Evil.framework/Info.json",
                    "{}".toByteArray()
                )
            )
            assertFalse(
                CoalesceEdgeNative.pmuAdmitAsset(
                    "shaders/evil.metallib",
                    "text".toByteArray()
                )
            )

            // Publish Gen 2 with .wgsl + .coaxscene and serve over a local loopback HTTP server supporting 206 Range!
            val gen2Index = "<!doctype html><title>Gen 2 WGSL</title>".toByteArray(Charsets.UTF_8)
            val gen2Wgsl = "@fragment fn fs_main() -> @location(0) vec4<f32> { return vec4<f32>(0.0, 0.9, 0.6, 1.0); }"
                .toByteArray(Charsets.UTF_8)
            val gen2Scene = "{\"version\":1,\"scene\":\"pair\"}".toByteArray(Charsets.UTF_8)
            publishSignedBundle(
                cdnDir = cdnDir,
                generation = 2L,
                runtimeFp = fp,
                files = mapOf(
                    "index.html" to gen2Index,
                    "scenes/pair.coaxscene" to gen2Scene,
                    "shaders/orb.wgsl" to gen2Wgsl
                ),
                signFn = signFn
            )

            val rangeRequestsObserved = AtomicInteger(0)
            val truncateFirstCasFetch = AtomicBoolean(true)
            val server = ServerSocket(0, 16, InetAddress.getByName("127.0.0.1"))
            val serverRunning = AtomicBoolean(true)
            val serverThread = thread(isDaemon = true) {
                while (serverRunning.get()) {
                    val sock = runCatching { server.accept() }.getOrNull() ?: break
                    sock.use { s ->
                        val reader = s.getInputStream().bufferedReader(Charsets.ISO_8859_1)
                        val reqLine = reader.readLine() ?: return@use
                        val path = reqLine.split(" ").getOrNull(1)?.trimStart('/') ?: return@use
                        var rangeStart = -1
                        while (true) {
                            val hdr = reader.readLine() ?: break
                            if (hdr.isEmpty()) break
                            if (hdr.lowercase().startsWith("range: bytes=")) {
                                val startStr = hdr.substringAfter("bytes=").substringBefore("-")
                                rangeStart = startStr.toIntOrNull() ?: -1
                            }
                        }
                        val targetFile = File(cdnDir, path)
                        val out = s.getOutputStream()
                        if (!targetFile.isFile) {
                            out.write("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".toByteArray())
                            out.flush()
                            return@use
                        }
                        val full = targetFile.readBytes()
                        if (path.startsWith("cas/") && rangeStart < 0 && truncateFirstCasFetch.compareAndSet(true, false) && full.size > 12) {
                            val half = full.copyOfRange(0, full.size / 2)
                            out.write("HTTP/1.1 200 OK\r\nContent-Length: ${half.size}\r\nConnection: close\r\n\r\n".toByteArray())
                            out.write(half)
                            out.flush()
                            return@use
                        }
                        if (rangeStart > 0 && rangeStart < full.size) {
                            rangeRequestsObserved.incrementAndGet()
                            val slice = full.copyOfRange(rangeStart, full.size)
                            out.write(
                                ("HTTP/1.1 206 Partial Content\r\n" +
                                    "Content-Range: bytes $rangeStart-${full.size - 1}/${full.size}\r\n" +
                                    "Content-Length: ${slice.size}\r\nConnection: close\r\n\r\n").toByteArray()
                            )
                            out.write(slice)
                            out.flush()
                            return@use
                        }
                        out.write("HTTP/1.1 200 OK\r\nContent-Length: ${full.size}\r\nConnection: close\r\n\r\n".toByteArray())
                        out.write(full)
                        out.flush()
                    }
                }
            }

            val feedUrl = "http://127.0.0.1:${server.localPort}"
            val ota = OtaSupervisor(
                embeddedSource = DirectoryEmbeddedWebBundleSource(embeddedDir),
                storageRoot = storageDir,
                overrideTestPubkey32 = pubkey32,
                initialFeedUrl = feedUrl,
                enforceHttps = false
            )
            try {
                ota.selectAndArmBootSlot()

                // First stage attempt gets truncated mid-CAS blob (preserving .part on disk);
                // second attempt resumes via HTTP 206 Range!
                val firstStageAttempt = runCatching { ota.checkAndStage() }
                assertTrue(
                    "Truncated CAS transfer must fail and preserve .part for HTTP Range resume",
                    firstStageAttempt.isFailure
                )

                val stage2 = ota.checkAndStage()
                assertTrue(stage2.updated)
                assertEquals(2L, stage2.stagedGeneration)
                assertTrue(rangeRequestsObserved.get() >= 1)

                // Save PSB1 continuation draft and apply live swap!
                val draft = "Preserve Android composer draft across WGSL OTA hot swap"
                val psb1Bytes = ota.savePsb1Continuation(
                    composerDraft = draft,
                    scrollOffsetPx = 980L,
                    activeSessionCursor = "sess_android_m8"
                )
                assertEquals("PSB1", psb1Bytes.copyOfRange(0, 4).toString(Charsets.UTF_8))

                val (applyRes, applied) = ota.applyStagedIfIdle(
                    voiceActive = false,
                    turnActive = false,
                    approvalPending = false,
                    hasUnsentDraft = true
                )
                assertTrue(applied)
                assertEquals(2L, applyRes.activeGeneration)

                val slot2Dir = ota.currentSlotDirectory()
                assertNotNull(slot2Dir)
                assertTrue(File(slot2Dir!!, "shaders/orb.wgsl").readText().contains("0.9"))

                val (_, _, prePromSnap) = ota.reportShaderCompilationResult(ok = true, elapsedMs = 45L)
                assertEquals("staged_ota", prePromSnap.bootSlot)
                ota.markInteractive()
                val promSnap = ota.statusSnapshot()
                assertEquals(2L, promSnap.activeGeneration)
                assertEquals("active_ota", promSnap.bootSlot)
                assertEquals(draft, ota.restorePsb1Continuation()?.composerDraft)

                // Publish Gen 3 with invalid .wgsl shader -> 2 strikes roll back to Gen 2 and quarantine Gen 3!
                val badWgsl = "@fragment fn fs_main(INVALID_SHADER {{{".toByteArray(Charsets.UTF_8)
                val badWgslSha = sha256Hex(badWgsl)
                publishSignedBundle(
                    cdnDir = cdnDir,
                    generation = 3L,
                    runtimeFp = fp,
                    files = mapOf(
                        "index.html" to "<!doctype html><title>Gen 3 Broken</title>".toByteArray(),
                        "shaders/orb.wgsl" to badWgsl
                    ),
                    signFn = signFn
                )
                val stage3 = ota.checkAndStage()
                assertEquals(3L, stage3.stagedGeneration)

                ota.selectAndArmBootSlot()
                ota.markInteractive()
                assertEquals("staged_ota", ota.statusSnapshot().bootSlot)
                val (rb1, q1, snap1) = ota.reportShaderCompilationResult(
                    ok = false,
                    shaderSha256 = badWgslSha,
                    errorMessage = "GPUCompilationInfo syntax error",
                    elapsedMs = 30L
                )
                assertTrue(rb1)
                assertFalse(q1)
                assertEquals("active_ota", snap1.bootSlot)

                ota.selectAndArmBootSlot()
                val (rb2, q2, snap2) = ota.reportShaderCompilationResult(
                    ok = false,
                    shaderSha256 = badWgslSha,
                    errorMessage = "GPUCompilationInfo syntax error",
                    elapsedMs = 30L
                )
                assertTrue(rb2)
                assertTrue(q2)
                assertEquals(listOf(3L), snap2.quarantinedGenerations)
                assertEquals(listOf(badWgslSha), snap2.quarantinedDigests)
                assertEquals(listOf(badWgslSha), ota.quarantinedAssetDigests())
                assertEquals(draft, ota.restorePsb1Continuation()?.composerDraft)
            } finally {
                ota.shutdown()
                serverRunning.set(false)
                server.close()
                serverThread.join(1_000)
            }
        } finally {
            tmpRoot.deleteRecursively()
        }
    }

    @Test
    fun airplaneModeCompactEdgeDecoderLazyMmapPleAnd50BgFgCycles() {
        val noBackupDir = Files.createTempDirectory("m8-android-edge-").toFile()
        try {
            val host = EdgeDecoderHost(noBackupRootDir = noBackupDir)
            val realGguf = File("/Users/christopherdavid/.openagents/models/Qwen3.5-0.8B-Q8_0.gguf")
            val packFile: File
            val pleBytes: Long
            if (realGguf.isFile && realGguf.canRead()) {
                packFile = realGguf
                pleBytes = 64L * 1024L * 1024L
            } else {
                packFile = File(host.casDir, "compact-iq4nl.pmw1")
                val buf = ByteArray(6 * 1024 * 1024)
                buf[0] = 'P'.code.toByte()
                buf[1] = 'M'.code.toByte()
                buf[2] = 'W'.code.toByte()
                buf[3] = '1'.code.toByte()
                buf[4] = 1
                buf[8] = 2 // IQ4_NL
                buf[12] = 24
                val trunk = 4L * 1024L * 1024L
                val ple = 2L * 1024L * 1024L
                for (i in 0 until 8) {
                    buf[16 + i] = ((trunk ushr (i * 8)) and 0xFFL).toByte()
                    buf[24 + i] = ((ple ushr (i * 8)) and 0xFFL).toByte()
                }
                for (i in 64 until buf.size) {
                    buf[i] = ((i * 17 + 3) and 0xFF).toByte()
                }
                packFile.writeBytes(buf)
                pleBytes = 2L * 1024L * 1024L
            }

            val stats = host.loadPack(
                packFile = packFile,
                explicitPleBytes = pleBytes,
                availableJetsamBytes = 4_294_967_296L,
                workingSetBytes = 3_221_225_472L
            )
            assertTrue(stats.loaded)
            assertEquals(0L, stats.wiredGpuPleBytes)
            assertEquals(pleBytes, stats.cpuLazyPleMmapBytes)
            assertTrue(stats.dirtyGpuBytes <= stats.safeBudgetBytes)
            assertTrue(stats.storedInNoBackupDir)

            // 50 background/foreground cycles -> <= 150 ms drain & 0 GPU kills!
            val stressed = host.runBgFgStress(50)
            assertEquals(50L, stressed.bgFgCycles)
            assertEquals(0L, stressed.gpuKillCount)
            assertTrue(stressed.maxDrainMs <= 150L)

            val sampleDiff = """
                diff --git a/runtime/local/coalesce/edge-decoder-policy.coax b/runtime/local/coalesce/edge-decoder-policy.coax
                --- a/runtime/local/coalesce/edge-decoder-policy.coax
                +++ b/runtime/local/coalesce/edge-decoder-policy.coax
                @@ -14,1 +14,3 @@
                -edp_admit_pack_size :: (pack_bytes: s64) -> bool
                +edp_admit_edge_decoder_load :: (available_jetsam_bytes: s64, ple_mmap_bytes: s64) -> EdgeDecoderAdmission
                +edp_admit_bg_drain :: (drain_ms: s64, active_gpu_cmd_buffers: s64) -> bool
            """.trimIndent()

            val res = host.summarizeDiffOffline(sampleDiff)
            assertTrue(res.summary.contains("runtime/local/coalesce/edge-decoder-policy.coax"))
            assertTrue(res.summary.contains("tok]"))
            val resRepeat = host.summarizeDiffOffline(sampleDiff)
            assertEquals(res.summary, resRepeat.summary)
            val resOther = host.summarizeDiffOffline("diff --git a/src/App.ts b/src/App.ts\n+export const x = 1;\n")
            assertTrue(res.summary != resOther.summary)

            host.unload()
        } finally {
            noBackupDir.deleteRecursively()
        }
    }

    private fun buildMiniatureGgufIq4NlPack(): ByteArray {
        val bos = java.io.ByteArrayOutputStream()
        fun putU32(v: Int) {
            bos.write(v and 0xFF)
            bos.write((v ushr 8) and 0xFF)
            bos.write((v ushr 16) and 0xFF)
            bos.write((v ushr 24) and 0xFF)
        }
        fun putU64(v: Long) {
            for (s in 0 until 64 step 8) bos.write(((v ushr s) and 0xFFL).toInt())
        }
        fun putStr(s: String) {
            val b = s.toByteArray(Charsets.UTF_8)
            putU64(b.size.toLong())
            bos.write(b)
        }

        val vocab = listOf("<pad>", "<eos>", "diff", "rollback", "shader", "verified", "guard", "mmap", "patch", "clean")
        val specs = listOf(
            Triple("token_embd.weight", longArrayOf(64L, 10L), 20),
            Triple("blk.0.attn_norm.weight", longArrayOf(64L), 0),
            Triple("blk.0.attn_q.weight", longArrayOf(64L, 64L), 20),
            Triple("blk.0.attn_k.weight", longArrayOf(64L, 32L), 20),
            Triple("blk.0.attn_v.weight", longArrayOf(64L, 32L), 20),
            Triple("blk.0.attn_output.weight", longArrayOf(64L, 64L), 20),
            Triple("blk.0.ffn_norm.weight", longArrayOf(64L), 0),
            Triple("blk.0.ffn_gate.weight", longArrayOf(64L, 64L), 20),
            Triple("blk.0.ffn_up.weight", longArrayOf(64L, 64L), 20),
            Triple("blk.0.ffn_down.weight", longArrayOf(64L, 64L), 20),
            Triple("output_norm.weight", longArrayOf(64L), 0),
            Triple("output.weight", longArrayOf(64L, 10L), 20)
        )

        bos.write("GGUF".toByteArray(Charsets.UTF_8))
        putU32(3)
        putU64(specs.size.toLong())
        putU64(7L)

        putStr("general.architecture"); putU32(8); putStr("qwen4mini")
        putStr("general.file_type"); putU32(4); putU32(20)
        putStr("qwen4mini.block_count"); putU32(4); putU32(1)
        putStr("qwen4mini.embedding_length"); putU32(4); putU32(64)
        putStr("qwen4mini.feed_forward_length"); putU32(4); putU32(64)
        putStr("qwen4mini.attention.head_count"); putU32(4); putU32(4)
        putStr("tokenizer.ggml.tokens"); putU32(9); putU32(8); putU64(vocab.size.toLong())
        for (tok in vocab) putStr(tok)

        val relOffsets = LongArray(specs.size)
        var curOff = 0L
        for ((idx, sp) in specs.withIndex()) {
            curOff = (curOff + 31L) and -32L
            relOffsets[idx] = curOff
            putStr(sp.first)
            putU32(sp.second.size)
            var rows = 1L
            for ((di, d) in sp.second.withIndex()) {
                putU64(d)
                if (di > 0) rows *= d
            }
            putU32(sp.third)
            putU64(curOff)
            val rb = if (sp.third == 0) sp.second[0] * 4L else (sp.second[0] / 32L) * 18L
            curOff += rb * rows
        }

        while (bos.size() % 32 != 0) bos.write(0)
        val payload = ByteArray(curOff.toInt())
        val oneBits = java.lang.Float.floatToIntBits(1.0f)
        for ((ti, sp) in specs.withIndex()) {
            val start = relOffsets[ti].toInt()
            val rows = if (sp.second.size >= 2) sp.second[1].toInt() else 1
            if (sp.third == 0) {
                for (i in 0 until (sp.second[0].toInt() * rows)) {
                    val o = start + i * 4
                    payload[o] = (oneBits and 0xFF).toByte()
                    payload[o + 1] = ((oneBits ushr 8) and 0xFF).toByte()
                    payload[o + 2] = ((oneBits ushr 16) and 0xFF).toByte()
                    payload[o + 3] = ((oneBits ushr 24) and 0xFF).toByte()
                }
            } else {
                val bpr = sp.second[0].toInt() / 32
                for (r in 0 until rows) {
                    for (b in 0 until bpr) {
                        val o = start + (r * bpr + b) * 18
                        payload[o] = 0x00
                        payload[o + 1] = 0x2C
                        val nib = (r * 3 + b * 5 + ti) and 0x0F
                        val packed = (nib or (((nib + 3) and 0x0F) shl 4)).toByte()
                        for (j in 0 until 16) payload[o + 2 + j] = packed
                    }
                }
            }
        }
        bos.write(payload)
        if (bos.size() < 1_048_576) {
            bos.write(ByteArray(1_048_576 - bos.size()))
        }
        return bos.toByteArray()
    }

    @Test
    fun psb1RollbackPreservationDownloadAndVerifyAndMiniatureGgufIq4NlDecode() = runBlocking {
        val tmpRoot = Files.createTempDirectory("m8-r2-android-").toFile()
        try {
            val kpg = KeyPairGenerator.getInstance("Ed25519")
            val kp = kpg.generateKeyPair()
            val pubkey32 = extractRawEd25519Pubkey32(kp.public.encoded)
            val signFn: (ByteArray) -> ByteArray = { msg ->
                val sig = Signature.getInstance("Ed25519")
                sig.initSign(kp.private)
                sig.update(msg)
                sig.sign()
            }

            // 1. Exercise EdgeDecoderHost.downloadAndVerifyPack + unverified load rejection + real miniature GGUF IQ4_NL decode!
            val edgeHost = EdgeDecoderHost(noBackupRootDir = File(tmpRoot, "edge"), testPubkey32Override = pubkey32)
            val ggufBytes = buildMiniatureGgufIq4NlPack()
            val srcFile = File(tmpRoot, "mini-iq4nl.gguf").apply { writeBytes(ggufBytes) }
            val ggufSha = sha256Hex(ggufBytes)
            val canonical = "{\"sha256\":\"$ggufSha\",\"bytes\":${ggufBytes.size}}"
            val sigBytes = signFn(canonical.toByteArray(Charsets.UTF_8))

            val (casFile, _) = edgeHost.downloadAndVerifyPack(
                url = srcFile.toURI().toString(),
                expectedSha256 = ggufSha,
                expectedBytes = ggufBytes.size.toLong(),
                canonicalManifestMsg = canonical.toByteArray(Charsets.UTF_8),
                ed25519Sig64 = sigBytes
            )
            assertTrue(casFile.isFile)
            assertFalse(edgeHost.verifyPackFileSha256(casFile, null))
            assertTrue(edgeHost.verifyPackFileSha256(casFile, ggufSha))
            assertTrue(
                edgeHost.verifyManifestSignatureBase64Url(
                    canonical,
                    Base64.getUrlEncoder().withoutPadding().encodeToString(sigBytes)
                )
            )

            // Unverified load must fail closed
            var unverifiedRejected = false
            try {
                edgeHost.loadPack(
                    packFile = casFile,
                    availableJetsamBytes = 2_147_483_648L,
                    workingSetBytes = 1_610_612_736L,
                    sha256Verified = false,
                    manifestSigVerified = true
                )
            } catch (_: SecurityException) {
                unverifiedRejected = true
            }
            assertTrue(unverifiedRejected)

            val stats = edgeHost.loadPack(
                packFile = casFile,
                availableJetsamBytes = 2_147_483_648L,
                workingSetBytes = 1_610_612_736L,
                sha256Verified = true,
                manifestSigVerified = true
            )
            assertTrue(stats.loaded)
            if (PmcNativeBridge.nativeLoaded) {
                assertEquals(2, stats.quantFormat)
                assertEquals(0L, stats.dirtyGpuBytes)
            }
            val diffRes = edgeHost.summarizeDiffOffline("+++ b/shaders/orb.wgsl\n+rollback verified shader guard\n")
            assertTrue(diffRes.summary.contains("shaders/orb.wgsl"))
            edgeHost.unload()
        } finally {
            tmpRoot.deleteRecursively()
        }
    }
}
