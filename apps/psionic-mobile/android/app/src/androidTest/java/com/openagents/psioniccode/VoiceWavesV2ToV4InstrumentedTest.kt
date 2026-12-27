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
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.io.FileOutputStream
import java.net.URLEncoder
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
}
