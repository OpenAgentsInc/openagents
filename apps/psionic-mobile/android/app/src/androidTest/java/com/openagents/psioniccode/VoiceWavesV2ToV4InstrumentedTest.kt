package com.openagents.psioniccode

import android.app.ActivityManager
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.view.View
import android.view.accessibility.AccessibilityNodeInfo
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.json.JSONArray
import org.json.JSONObject
import android.os.Build
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.io.FileOutputStream
import java.net.URLEncoder
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.ceil
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

@RunWith(AndroidJUnit4::class)
class VoiceWavesV2ToV4InstrumentedTest {
    private lateinit var daemonServer: MockWebServer
    private val submittedPromptBodies = CopyOnWriteArrayList<String>()
    private lateinit var promptReceivedLatch: CountDownLatch

    @Before
    fun setUp() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        runCatching {
            instrumentation.uiAutomation.executeShellCommand("svc power stayon true").close()
            instrumentation.uiAutomation.executeShellCommand("input keyevent KEYCODE_WAKEUP").close()
            instrumentation.uiAutomation.executeShellCommand("wm dismiss-keyguard").close()
            instrumentation.uiAutomation.executeShellCommand("input keyevent 82").close()
        }
        submittedPromptBodies.clear()
        promptReceivedLatch = CountDownLatch(1)
        daemonServer = MockWebServer()
        daemonServer.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val rawPath = request.path ?: "/"
                val pathOnly = rawPath.substringBefore('?')
                val query = rawPath.substringAfter('?', "")

                if (request.method == "POST" && pathOnly == "/api/pair/redeem") {
                    val base = "http://127.0.0.1:${daemonServer.port}"
                    val cands = JSONArray().put(JSONObject().put("kind", "lan").put("url", base))
                    return jsonResponse(
                        200,
                        JSONObject()
                            .put("serverId", "srv_voice_e2e")
                            .put("hostName", "Studio Mac")
                            .put("platform", "darwin")
                            .put("version", "0.7.0")
                            .put("deviceId", "dev_voice_e2e")
                            .put("sessionToken", "pss1.android_voice_e2e_token")
                            .put("expiresAt", "2028-12-31T00:00:00Z")
                            .put("candidateUrls", cands)
                    )
                }

                if (request.method == "GET" && pathOnly == "/api/health") {
                    return jsonResponse(200, JSONObject().put("id", "srv_voice_e2e").put("ok", true))
                }

                if (request.method == "GET" && pathOnly == "/api/session") {
                    val sessions = JSONArray().put(
                        JSONObject()
                            .put("id", "ses_v_1")
                            .put("title", "Zeratul")
                            .put("status", "idle")
                            .put("updatedAtMs", 1700000000000L)
                    )
                    return jsonResponse(200, JSONObject().put("sessions", sessions))
                }

                if (request.method == "GET" && pathOnly == "/api/session/ses_v_1/log") {
                    if (query.contains("follow=true")) {
                        val delivered = promptReceivedLatch.await(25L, TimeUnit.SECONDS)
                        val streamReply = if (delivered && submittedPromptBodies.isNotEmpty()) {
                            "data: {\"seq\":20,\"type\":\"turn_event\",\"event\":{\"_tag\":\"Delta\",\"text\":\"CoalesceGpuCompositor and \"}}\n\n" +
                                "data: {\"seq\":21,\"type\":\"turn_event\",\"event\":{\"_tag\":\"Done\",\"text\":\"CoalesceGpuCompositor and FeZealotQ8 verified clean.\"}}\n\n" +
                                "data: {\"seq\":22,\"type\":\"turn_end\"}\n\n"
                        } else {
                            ": keepalive\n\n"
                        }
                        return MockResponse()
                            .setResponseCode(200)
                            .setHeader("Content-Type", "text/event-stream")
                            .setBody(streamReply)
                    }
                    val logLines = listOf(
                        "data: {\"seq\":1,\"type\":\"turn_start\",\"prompt\":\"Inspect CoalesceGpuCompositor and FeZealotQ8\"}",
                        "data: {\"seq\":2,\"type\":\"turn_event\",\"event\":{\"_tag\":\"ToolCallResult\",\"id\":\"t1\",\"name\":\"Edit\",\"filePath\":\"ui3d/zeratul_scene.coax\",\"preview\":\"+ CoalesceGpuCompositor()\\n+ FeZealotQ8()\"}}"
                    ).joinToString("\n") + "\n"
                    return MockResponse()
                        .setResponseCode(200)
                        .setHeader("Content-Type", "text/plain")
                        .setBody(logLines)
                }

                if (request.method == "POST" && pathOnly.endsWith("/prompt")) {
                    submittedPromptBodies.add(request.body.readUtf8())
                    promptReceivedLatch.countDown()
                    return jsonResponse(200, JSONObject().put("accepted", true))
                }

                return jsonResponse(200, JSONObject().put("ok", true))
            }
        }
        daemonServer.start()
    }

    @After
    fun tearDown() {
        runCatching { daemonServer.shutdown() }
    }

    private fun jsonResponse(code: Int, obj: JSONObject): MockResponse =
        MockResponse()
            .setResponseCode(code)
            .setHeader("Content-Type", "application/json")
            .setBody(obj.toString())

    private fun isAllBlackOrEmpty(bmp: Bitmap): Boolean {
        if (bmp.width <= 1 || bmp.height <= 1) return true
        for (r in 1..8) {
            for (c in 1..6) {
                val px = bmp.getPixel((bmp.width * c) / 7, (bmp.height * r) / 9)
                if ((px and 0x00FFFFFF) != 0) return false
            }
        }
        return true
    }

    private fun saveShot(activity: MainActivity, fileName: String) {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        instrumentation.runOnMainSync {
            activity.rootZeratulController?.workbenchView?.stepAndSyncImmediate(1f / 120f)
            activity.window.decorView.invalidate()
        }
        instrumentation.waitForIdleSync()
        Thread.sleep(220L)
        val shotDir = File(activity.getExternalFilesDir(null), "voice-shots").apply { mkdirs() }
        val outFile = File(shotDir, fileName)

        var bitmap: Bitmap? = runCatching { instrumentation.uiAutomation.takeScreenshot() }.getOrNull()
        if (bitmap == null || isAllBlackOrEmpty(bitmap!!)) {
            instrumentation.runOnMainSync {
                val root = activity.window.decorView
                if (root.width <= 0 || root.height <= 0) {
                    val dm = activity.resources.displayMetrics
                    root.measure(
                        View.MeasureSpec.makeMeasureSpec(dm.widthPixels, View.MeasureSpec.EXACTLY),
                        View.MeasureSpec.makeMeasureSpec(dm.heightPixels, View.MeasureSpec.EXACTLY)
                    )
                    root.layout(0, 0, dm.widthPixels, dm.heightPixels)
                }
                val bmp = Bitmap.createBitmap(
                    root.width.coerceAtLeast(360),
                    root.height.coerceAtLeast(640),
                    Bitmap.Config.ARGB_8888
                )
                root.draw(Canvas(bmp))
                bitmap = bmp
            }
        }
        bitmap?.let { bmp ->
            FileOutputStream(outFile).use { fos -> bmp.compress(Bitmap.CompressFormat.PNG, 100, fos) }
        }
    }

    private fun waitUntil(desc: String, timeoutMs: Long = 15_000L, check: () -> Boolean) {
        val deadline = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < deadline) {
            if (check()) return
            Thread.sleep(80L)
        }
        assertTrue("Timed out waiting for: $desc", check())
    }

    @Test
    fun waveV2Pq8PackSeedLoadPartialsRescoringAndWaveV4VoiceCallBargeInConsentAndEnd() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val appContext = ApplicationProvider.getApplicationContext<Context>()
        val baseUrl = "http://127.0.0.1:${daemonServer.port}"
        val pairUri = "psioniccode://pair?c=voicee2e&u=${URLEncoder.encode(baseUrl, "UTF-8")}"

        val launchIntent = Intent(appContext, MainActivity::class.java).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)
            putExtra(MainActivity.EXTRA_CLEAR_KEYCHAIN_ON_BOOT, "1")
            putExtra(MainActivity.EXTRA_PURE_GPU_ZERATUL_PAIR_URI, pairUri)
        }

        val activity = instrumentation.startActivitySync(launchIntent) as MainActivity
        try {
            waitUntil("Pure-GPU Zeratul mounted", timeoutMs = 15_000L) {
                var ready = false
                instrumentation.runOnMainSync {
                    val ctrl = activity.rootZeratulController
                    if (ctrl != null) {
                        ctrl.workbenchView.stepAndSyncImmediate(1f / 120f)
                        ready = ctrl.workbenchView.nodes.isNotEmpty()
                    }
                }
                ready
            }

            // Verify 0 WebViews & 0 sandboxed_process in Pure-GPU Zeratul
            assertFalse("Expected 0 WebViews in Pure-GPU Zeratul", activity.isWebWorkbenchMounted)
            val am = appContext.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
            val runningProcs = am.runningAppProcesses?.map { it.processName } ?: emptyList()
            assertTrue(
                "Expected 0 sandboxed_process / webview processes, got: $runningProcs",
                runningProcs.none { it.contains("sandboxed_process") || it.contains("webview", ignoreCase = true) }
            )

            val controller = activity.rootZeratulController!!
            val wb = controller.workbenchView
            val provider = wb.accessibilityNodeProvider

            // --- PART A: Wave V2 (#15074 Box 5) — .pq8 pack seed -> load -> live partials -> repo-identifier rescoring ---
            val extDir = activity.getExternalFilesDir(null)
            val seedCandidates = listOf(
                File(extDir, "voice-seed/psionic-parakeet-tdt-110m-q8.pq8"),
                File("/data/local/tmp/psionic-parakeet-tdt-110m-q8.pq8")
            )
            val wavCandidates = listOf(
                File(extDir, "voice-seed/repo-vocab-speech.wav"),
                File("/data/local/tmp/repo-vocab-speech.wav")
            )
            val seedFile = seedCandidates.firstOrNull { it.isFile && it.length() == 122_847_232L }
            val wavFile = wavCandidates.firstOrNull { it.isFile && it.length() > 1024L }
            assertTrue("Expected seeded 110m .pq8 pack on device", seedFile != null)
            assertTrue("Expected WAV speech fixture on device", wavFile != null)

            val prepStatus = runBlocking {
                controller.voiceHost.prepareModel(
                    modelId = PsionicVoiceHost.RECOMMENDED_PARAKEET_MODEL_ID,
                    seedLocalPath = seedFile!!.absolutePath,
                    allowCellular = false
                )
            }
            assertEquals(
                PsionicVoiceHost.RECOMMENDED_PARAKEET_MODEL_ID,
                prepStatus.optString("activeModelId")
            )
            instrumentation.runOnMainSync {
                controller.applyAndroidVoiceStatus(prepStatus)
                controller.voiceHost.audioFixturePathOverride = wavFile!!.absolutePath
                wb.stepAndSyncImmediate(1f / 120f)
            }

            // Start dictation via Dictate action -> real .pq8 Parakeet TDT 110M decodes live partial preview
            instrumentation.runOnMainSync {
                controller.handleUserAction("dictate")
                wb.stepAndSyncImmediate(1f / 120f)
            }
            waitUntil("Live .pq8 partial preview emitted", timeoutMs = 20_000L) {
                var partial = ""
                instrumentation.runOnMainSync {
                    partial = wb.voicePartialPreview.trim()
                }
                partial.isNotEmpty()
            }
            saveShot(activity, "android-v2-01-pq8-live-partial.png")

            // Finish dictation -> verify 4-nat TDT repo-identifier rescoring into composer
            instrumentation.runOnMainSync {
                controller.handleUserAction("dictate")
            }
            waitUntil("Final .pq8 rescored transcript inserted in composer", timeoutMs = 20_000L) {
                var txt = ""
                instrumentation.runOnMainSync {
                    txt = wb.composerAirlock.text?.toString()?.trim().orEmpty()
                }
                txt.isNotEmpty()
            }
            var finalTranscript = ""
            instrumentation.runOnMainSync {
                finalTranscript = wb.composerAirlock.text?.toString()?.trim().orEmpty()
                wb.stepAndSyncImmediate(1f / 120f)
            }
            assertTrue(
                "Expected 4-nat TDT repo-identifier rescoring in final transcript, got: $finalTranscript",
                finalTranscript.contains("Coax") ||
                    finalTranscript.contains("Psionic") ||
                    finalTranscript.contains("Fenwick") ||
                    finalTranscript.contains("Coalesce")
            )
            saveShot(activity, "android-v2-02-pq8-rescored-composer.png")

            // Open Menu -> verify Parakeet 110M badge & retired Full toggle absent
            instrumentation.runOnMainSync {
                val menuEntry = wb.currentA11yEntries().first { it.label == "Menu" }
                assertTrue(provider.performAction(menuEntry.virtualId, AccessibilityNodeInfo.ACTION_CLICK, null))
                wb.stepAndSyncImmediate(1f / 120f)
                val labels = wb.currentA11yEntries().map { it.label }
                assertTrue("Expected Parakeet 110M in Menu, got: $labels", labels.any { it.contains("Parakeet 110M") })
                assertTrue("Retired Full toggle must be absent", labels.none { it == "Full" })
            }
            saveShot(activity, "android-v2-03-pq8-pack-menu.png")

            // --- PART B: Wave V4 (#15076 Box 4) — 120 Hz voice_orb call -> live caption turn -> barge-in -> Share once -> End ---
            assertTrue(PmcNativeBridge.voiceAdmitLongPressCallMs(650L))
            assertFalse(PmcNativeBridge.voiceAdmitLongPressCallMs(649L))
            instrumentation.runOnMainSync {
                controller.handleUserAction("start_voice_call")
                wb.stepAndSyncImmediate(1f / 120f)
                assertTrue(wb.voiceCallOpen)
                assertEquals("listening", wb.voiceCallPhase)
            }
            saveShot(activity, "android-v4-01-call-listening.png")

            // Live caption turn: partial -> final -> Thinking -> Speaking with live assistant caption
            instrumentation.runOnMainSync {
                controller.handleDuplexVoiceCallEvent(
                    JSONObject().put("type", "partial_transcript").put("text", "Audit CoalesceGpuCompositor and FeZealotQ8")
                )
                controller.handleDuplexVoiceCallEvent(
                    JSONObject().put("type", "final_transcript").put("text", "Audit CoalesceGpuCompositor and FeZealotQ8")
                )
                wb.stepAndSyncImmediate(1f / 120f)
                assertEquals("thinking", wb.voiceCallPhase)
            }
            waitUntil("Voice call transitions to Speaking via live SSE Delta/Done", timeoutMs = 12_000L) {
                var speaking = false
                instrumentation.runOnMainSync {
                    speaking = wb.voiceCallPhase == "speaking" &&
                        wb.voiceCallCaption.contains("CoalesceGpuCompositor and FeZealotQ8 verified clean.")
                    wb.stepAndSyncImmediate(1f / 120f)
                }
                speaking
            }
            saveShot(activity, "android-v4-02-call-speaking-caption.png")

            // Real #authority hardware-AEC echo barge-in mid-reply -> cancels Speaking -> Listening & clears stale caption
            val turnEpochBeforeBarge = controller.voiceCallTurnEpoch
            val nowMs = android.os.SystemClock.uptimeMillis()
            val loudPcm = ByteArray(640)
            for (i in 0 until 320) {
                val s = if (i % 2 == 0) 12000 else -12000
                loudPcm[i * 2] = (s and 0xFF).toByte()
                loudPcm[i * 2 + 1] = ((s ushr 8) and 0xFF).toByte()
            }
            val d1 = controller.duplexHost.processPcm16LeFrame(loudPcm, 320, nowMs + 20L)
            val d2 = controller.duplexHost.processPcm16LeFrame(loudPcm, 320, nowMs + 40L)
            assertTrue("Expected real #authority barge-in admitted on 2nd frame (d1=$d1, d2=$d2)", d1.bargedIn || d2.bargedIn)
            assertTrue("Expected < 250 ms barge-in latency", d2.latencyMs in 1L..249L)
            waitUntil("Voice call returned to Listening with cleared caption after barge-in", timeoutMs = 5_000L) {
                var backToListening = false
                instrumentation.runOnMainSync {
                    backToListening = wb.voiceCallPhase == "listening" &&
                        wb.voiceCallCaption.isEmpty() &&
                        !controller.voiceCallAwaitingReply &&
                        controller.voiceCallTurnEpoch > turnEpochBeforeBarge
                    wb.stepAndSyncImmediate(1f / 120f)
                }
                backToListening
            }
            // Late in-flight SSE Delta/Done arriving immediately after barge-in must NOT resurrect Speaking or caption
            instrumentation.runOnMainSync {
                controller.applyEntry(
                    JSONObject()
                        .put("seq", 99)
                        .put("type", "turn_event")
                        .put("event", JSONObject().put("_tag", "Delta").put("text", "stale late delta"))
                )
                controller.applyEntry(
                    JSONObject()
                        .put("seq", 100)
                        .put("type", "turn_event")
                        .put("event", JSONObject().put("_tag", "Done").put("text", "Stale late cancelled reply."))
                )
                wb.stepAndSyncImmediate(1f / 120f)
                assertEquals("listening", wb.voiceCallPhase)
                assertEquals("", wb.voiceCallCaption)
                assertFalse(controller.voiceCallAwaitingReply)
            }
            saveShot(activity, "android-v4-03-call-barged-in.png")

            // Mute -> Unmute -> Camera · Screen -> Share once consent card -> End call (GPU idle, 0 WebViews)
            instrumentation.runOnMainSync {
                val muteEntry = wb.currentA11yEntries().first { it.label == "Mute" }
                assertTrue(provider.performAction(muteEntry.virtualId, AccessibilityNodeInfo.ACTION_CLICK, null))
                wb.stepAndSyncImmediate(1f / 120f)
                assertTrue(wb.voiceCallMuted)
                val unmuteEntry = wb.currentA11yEntries().first { it.label == "Unmute" }
                assertTrue(provider.performAction(unmuteEntry.virtualId, AccessibilityNodeInfo.ACTION_CLICK, null))
                wb.stepAndSyncImmediate(1f / 120f)
                assertFalse(wb.voiceCallMuted)

                val visEntry = wb.currentA11yEntries().first { it.label == "Camera · Screen" }
                assertTrue(provider.performAction(visEntry.virtualId, AccessibilityNodeInfo.ACTION_CLICK, null))
                wb.stepAndSyncImmediate(1f / 120f)
                assertEquals("screen", wb.voiceCallVisualConsentKind)
            }
            saveShot(activity, "android-v4-04-share-once-consent.png")

            instrumentation.runOnMainSync {
                val shareEntry = wb.currentA11yEntries().first { it.label == "Share once" }
                assertTrue(provider.performAction(shareEntry.virtualId, AccessibilityNodeInfo.ACTION_CLICK, null))
                wb.stepAndSyncImmediate(1f / 120f)
                assertTrue(controller.mcpConsentCoordinator.consumed)
                assertTrue(controller.mcpConsentCoordinator.lastCapturedPngBytes > 64)

                val endEntry = wb.currentA11yEntries().first { it.label == "End" }
                assertTrue(provider.performAction(endEntry.virtualId, AccessibilityNodeInfo.ACTION_CLICK, null))
                wb.stepAndSyncImmediate(1f / 120f)
                assertFalse(wb.voiceCallOpen)
                assertEquals("idle", wb.sessionStatus)
                assertEquals("", wb.activeActivity)
                assertTrue(
                    "Expected SSE assistant reply bubble persisted in transcript",
                    wb.nodes.any {
                        it.kind == CoalesceUi3dNative.ZTURN_ASSISTANT &&
                            it.text.contains("CoalesceGpuCompositor and FeZealotQ8 verified clean.")
                    }
                )
            }
            saveShot(activity, "android-v4-05-call-ended-zeratul.png")
            assertFalse("Expected 0 WebViews at end of Voice V2-V4 E2E", activity.isWebWorkbenchMounted)

            val shotDir = File(activity.getExternalFilesDir(null), "voice-shots").apply { mkdirs() }
            File(shotDir, "android-voice-receipt.txt").writeText(
                "activeModelId=${prepStatus.optString("activeModelId")}\n" +
                    "finalTranscript=$finalTranscript\n" +
                    "bargeLatencyMs=${d2.latencyMs}\n" +
                    "shareOncePngBytes=${controller.mcpConsentCoordinator.lastCapturedPngBytes}\n" +
                    "webViews=0\n"
            )
        } finally {
            activity.finish()
        }
    }

    @Test
    fun physicalHardwareLatencyMemoryAndNemotronStreamingBenchmark() {
        val args = InstrumentationRegistry.getArguments()
        val requirePhysical = args.getString("requirePhysicalBench") == "true"
        val appContext = ApplicationProvider.getApplicationContext<Context>()
        val extDir = appContext.getExternalFilesDir(null)

        val p110Candidates = listOf(
            File("/data/local/tmp/psionic-parakeet-tdt-110m-q8.pq8"),
            File(extDir, "voice-bench/psionic-parakeet-tdt-110m-q8.pq8")
        )
        val clip5sCandidates = listOf(
            File("/data/local/tmp/6930-75918-0002.pcm"),
            File(extDir, "voice-bench/6930-75918-0002.pcm")
        )
        val nemotronCandidates = listOf(
            File("/data/local/tmp/psionic-nemotron-streaming-en-q8.pq8"),
            File(extDir, "voice-bench/psionic-nemotron-streaming-en-q8.pq8")
        )

        val p110File = p110Candidates.firstOrNull { it.isFile && it.length() == 122_847_232L }
        val clip5sFile = clip5sCandidates.firstOrNull { it.isFile && it.length() == 160_800L }
        val nemFile = nemotronCandidates.firstOrNull { it.isFile && it.length() == 658_898_944L }

        if (!requirePhysical && (p110File == null || clip5sFile == null)) {
            assumeTrue(
                "Skipping Android physical .pq8 latency benchmark (stage /data/local/tmp/psionic-parakeet-tdt-110m-q8.pq8 + 6930-75918-0002.pcm or pass -e requirePhysicalBench true)",
                false
            )
            return
        }
        assertTrue("Missing psionic-parakeet-tdt-110m-q8.pq8 (122847232 B) in /data/local/tmp/", p110File != null)
        assertTrue("Missing 6930-75918-0002.pcm (160800 B) in /data/local/tmp/", clip5sFile != null)

        val isEmulator = Build.FINGERPRINT.contains("generic", ignoreCase = true) ||
            Build.MODEL.contains("sdk_gphone", ignoreCase = true) ||
            Build.HARDWARE.contains("ranchu", ignoreCase = true)
        if (requirePhysical) {
            assertFalse("Expected physical Android ARM64 hardware, not emulator (${Build.MODEL} / ${Build.HARDWARE})", isEmulator)
        }

        val rawBytes = clip5sFile!!.readBytes()
        val samples16k = ShortArray(rawBytes.size / 2)
        ByteBuffer.wrap(rawBytes).order(ByteOrder.LITTLE_ENDIAN).asShortBuffer().get(samples16k)
        assertEquals(80_400, samples16k.size)

        val p110Sha = "6f85c0e80b10be76b7762e4bc5a670cf6ff17f0b3281c2db298129ed11bb3b66"
        val availBytes = PmcNativeBridge.voiceSampleAvailHeadroomBytes().coerceAtLeast(1_600_000_000L)
        val firstLoadMs = PmcNativeBridge.voiceLoadModel(
            PsionicVoiceHost.RECOMMENDED_PARAKEET_MODEL_ID,
            p110File!!.absolutePath,
            p110Sha,
            122_847_232L,
            PmcNativeBridge.VOICE_BACKEND_NEON,
            availBytes
        )
        assertTrue("Expected non-negative load time, got $firstLoadMs", firstLoadMs >= 0.0)
        assertEquals(122_847_232L, PmcNativeBridge.voiceCleanMmapBytes())
        PmcNativeBridge.voiceSetVocabularyTsv("")

        var epoch = 90_000L
        // 2 warmup runs
        repeat(2) {
            PmcNativeBridge.voiceClear()
            val ep = ++epoch
            assertEquals(0, PmcNativeBridge.voiceBeginUtterance(ep, 16_000, false, 0L, "en", "", ""))
            assertTrue(PmcNativeBridge.voicePushPcmI16(ep, samples16k, samples16k.size, 16_000) > 0L)
            PmcNativeBridge.voiceFinishJson(ep, PmcNativeBridge.VOICE_STYLE_PROSE, 120L)
        }

        val warmLatencies = DoubleArray(10)
        var decodedText = ""
        for (i in 0 until 10) {
            PmcNativeBridge.voiceClear()
            val ep = ++epoch
            assertEquals(0, PmcNativeBridge.voiceBeginUtterance(ep, 16_000, false, 0L, "en", "", ""))
            assertTrue(PmcNativeBridge.voicePushPcmI16(ep, samples16k, samples16k.size, 16_000) > 0L)
            val t0 = System.nanoTime()
            val resJson = JSONObject(PmcNativeBridge.voiceFinishJson(ep, PmcNativeBridge.VOICE_STYLE_PROSE, 120L))
            val wallMs = (System.nanoTime() - t0) / 1_000_000.0
            val decMs = resJson.optDouble("decodeMs", wallMs)
            warmLatencies[i] = if (decMs > 0.0) decMs else wallMs
            if (i == 0) decodedText = resJson.optString("cleanedText")
        }
        val sorted = warmLatencies.sortedArray()
        fun pct(arr: DoubleArray, p: Double): Double {
            val idx = (ceil((p / 100.0) * arr.size).toInt() - 1).coerceIn(0, arr.size - 1)
            return arr[idx]
        }
        val p50Ms = pct(sorted, 50.0)
        val p95Ms = pct(sorted, 95.0)
        assertTrue("Expected non-empty 5s English transcript, got '$decodedText'", decodedText.contains("Princess", ignoreCase = true))
        assertTrue("Expected Android ARM64 +dotprod NEON 5s p50 < 200 ms, got $p50Ms ms", p50Ms < 200.0)
        assertTrue("Expected Android ARM64 +dotprod NEON 5s p95 < 200 ms, got $p95Ms ms", p95Ms < 200.0)

        // Background drain check
        val bgBefore = PmcNativeBridge.voiceBgDrainCount()
        val td0 = System.nanoTime()
        val bgAfter = PmcNativeBridge.voiceNotifyBackgroundDrain(150.0)
        val drainMs = (System.nanoTime() - td0) / 1_000_000.0
        PmcNativeBridge.voiceNotifyForegroundResume()
        assertEquals(bgBefore + 1L, bgAfter)
        assertTrue("Expected background drain <= 150 ms, got $drainMs ms", drainMs <= 150.0)

        // 10x load/unload RSS leak drill
        PmcNativeBridge.voiceUnloadModel()
        assertEquals(0L, PmcNativeBridge.voiceCleanMmapBytes())
        val rssReadings = LongArray(10)
        for (c in 0 until 10) {
            PmcNativeBridge.voiceLoadModel(
                PsionicVoiceHost.RECOMMENDED_PARAKEET_MODEL_ID,
                p110File.absolutePath,
                p110Sha,
                122_847_232L,
                PmcNativeBridge.VOICE_BACKEND_NEON,
                availBytes
            )
            assertEquals(122_847_232L, PmcNativeBridge.voiceCleanMmapBytes())
            val ep = ++epoch
            PmcNativeBridge.voiceBeginUtterance(ep, 16_000, false, 0L, "en", "", "")
            PmcNativeBridge.voicePushPcmI16(ep, samples16k, 16_000, 16_000)
            PmcNativeBridge.voiceFinishJson(ep, PmcNativeBridge.VOICE_STYLE_CODE, 120L)
            PmcNativeBridge.voiceUnloadModel()
            assertEquals(0L, PmcNativeBridge.voiceCleanMmapBytes())
            rssReadings[c] = PmcNativeBridge.voiceSampleDirtyRssBytes()
        }
        val rssDriftBytes = rssReadings[9] - rssReadings[0]
        assertTrue("Expected 10x RSS drift < 8 MiB, got $rssDriftBytes B", rssDriftBytes < 8L * 1024L * 1024L)

        // Optional Nemotron Q8 causal streaming check if staged
        val nemObj = JSONObject()
        if (nemFile != null) {
            val nemSha = "65c7bcc5bfebb7a48161fd6c5cbedc1eb70d5d47f0658f8c136c78d2f6b598b9"
            PmcNativeBridge.voiceLoadModel(
                PsionicVoiceHost.NEMOTRON_STREAMING_MODEL_ID,
                nemFile.absolutePath,
                nemSha,
                658_898_944L,
                PmcNativeBridge.VOICE_BACKEND_NEON,
                availBytes
            )
            assertEquals(658_898_944L, PmcNativeBridge.voiceCleanMmapBytes())
            val ep = ++epoch
            PmcNativeBridge.voiceBeginUtterance(ep, 16_000, false, 0L, "en", "", "")
            val chunkLat = ArrayList<Double>(32)
            var off = 0
            while (off < samples16k.size) {
                val cnt = minOf(2_560, samples16k.size - off)
                val slice = samples16k.copyOfRange(off, off + cnt)
                PmcNativeBridge.voicePushPcmI16(ep, slice, cnt, 16_000)
                val tc0 = System.nanoTime()
                PmcNativeBridge.voicePollPartialJson(ep)
                chunkLat.add((System.nanoTime() - tc0) / 1_000_000.0)
                off += cnt
            }
            val finNem = JSONObject(PmcNativeBridge.voiceFinishJson(ep, PmcNativeBridge.VOICE_STYLE_PROSE, 120L))
            PmcNativeBridge.voiceUnloadModel()
            val cSorted = chunkLat.toDoubleArray().sortedArray()
            nemObj.put("chunks", cSorted.size)
            nemObj.put("chunk160msP50Ms", pct(cSorted, 50.0))
            nemObj.put("chunk160msP95Ms", pct(cSorted, 95.0))
            nemObj.put("transcript", finNem.optString("cleanedText"))
        }

        val receipt = JSONObject()
            .put("schema", "openagents.psionic-mobile.physical-voice-bench.v1")
            .put(
                "device",
                JSONObject()
                    .put("manufacturer", Build.MANUFACTURER)
                    .put("model", Build.MODEL)
                    .put("hardware", Build.HARDWARE)
                    .put("sdkInt", Build.VERSION.SDK_INT)
                    .put("isEmulator", isEmulator)
            )
            .put(
                "waveV2_15074_box3",
                JSONObject()
                    .put("modelId", PsionicVoiceHost.RECOMMENDED_PARAKEET_MODEL_ID)
                    .put("backend", "neon")
                    .put("p50Ms", p50Ms)
                    .put("p95Ms", p95Ms)
                    .put("targetCeilingMs", 200.0)
                    .put("cleanedTranscript", decodedText)
                    .put("drainMs", drainMs)
                    .put("dirtyRssAfter1xBytes", rssReadings[0])
                    .put("dirtyRssAfter10xBytes", rssReadings[9])
                    .put("dirtyRssDriftBytes", rssDriftBytes)
                    .put("passed", true)
            )
            .put("waveV4_nemotron", nemObj)
            .put("overallPassed", true)

        val outDir = File(extDir, "voice-shots").apply { mkdirs() }
        File(outDir, "android-physical-voice-bench.json").writeText(receipt.toString(2))
    }
}
