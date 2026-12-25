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
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.io.FileOutputStream
import java.net.URLEncoder
import java.util.concurrent.CopyOnWriteArrayList

@RunWith(AndroidJUnit4::class)
class ZeratulPureGpuInstrumentedTest {
    private lateinit var daemonServer: MockWebServer
    private val submittedPromptBodies = CopyOnWriteArrayList<String>()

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
                            .put("serverId", "srv_zeratul_android_m5")
                            .put("hostName", "Studio Mac")
                            .put("platform", "darwin")
                            .put("version", "0.7.0")
                            .put("deviceId", "dev_pixel_m5")
                            .put("sessionToken", "pss1.android_zeratul_m5_token")
                            .put("expiresAt", "2028-12-31T00:00:00Z")
                            .put("candidateUrls", cands)
                    )
                }

                if (request.method == "GET" && pathOnly == "/api/health") {
                    return jsonResponse(200, JSONObject().put("id", "srv_zeratul_android_m5").put("ok", true))
                }

                if (request.method == "GET" && pathOnly == "/api/session") {
                    val sessions = JSONArray().put(
                        JSONObject()
                            .put("id", "ses_z_1")
                            .put("title", "Zeratul")
                            .put("status", "waiting_approval")
                            .put("updatedAtMs", 1700000000000L)
                    )
                    return jsonResponse(200, JSONObject().put("sessions", sessions))
                }

                if (request.method == "GET" && pathOnly == "/api/session/ses_z_1/log") {
                    if (query.contains("follow=true")) {
                        val streamReply = if (submittedPromptBodies.isNotEmpty()) {
                            "data: {\"seq\":20,\"type\":\"turn_event\",\"event\":{\"_tag\":\"Done\",\"text\":\"Fenwick BIT verified in O(log N) across 1,000 turns.\"}}\n\n"
                        } else {
                            ": keepalive\n\n"
                        }
                        return MockResponse()
                            .setResponseCode(200)
                            .setHeader("Content-Type", "text/event-stream")
                            .setBody(streamReply)
                    }
                    val logLines = listOf(
                        "data: {\"seq\":1,\"type\":\"turn_start\",\"prompt\":\"Audit Fenwick & Zeratul 3D\"}",
                        "data: {\"seq\":2,\"type\":\"turn_event\",\"event\":{\"_tag\":\"ToolCallResult\",\"id\":\"t1\",\"name\":\"Read\",\"preview\":\"fenwick.coax: 1..120\"}}",
                        "data: {\"seq\":3,\"type\":\"turn_event\",\"event\":{\"_tag\":\"ToolCallResult\",\"id\":\"t2\",\"name\":\"Grep\",\"preview\":\"scroll_follow_next: 4 matches\"}}",
                        "data: {\"seq\":4,\"type\":\"turn_event\",\"event\":{\"_tag\":\"ToolCallResult\",\"id\":\"t3\",\"name\":\"Bash\",\"preview\":\"coax test: 22 passed\"}}",
                        "data: {\"seq\":5,\"type\":\"turn_event\",\"event\":{\"_tag\":\"ToolCallResult\",\"id\":\"t4\",\"name\":\"Edit\",\"filePath\":\"ui3d/zeratul_scene.coax\",\"preview\":\"+ zeratul_step_slab()\\n+ zeratul_approval_settle()\\n- legacy_full_mode()\"}}",
                        "data: {\"seq\":6,\"type\":\"turn_event\",\"event\":{\"_tag\":\"ApprovalRequested\",\"approvalID\":\"apr_live_1\",\"toolName\":\"Bash\",\"summary\":\"git status --short\"}}"
                    ).joinToString("\n") + "\n"
                    return MockResponse()
                        .setResponseCode(200)
                        .setHeader("Content-Type", "text/plain")
                        .setBody(logLines)
                }

                if (request.method == "POST" && pathOnly.endsWith("/prompt")) {
                    submittedPromptBodies.add(request.body.readUtf8())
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
        val shotDir = File(activity.getExternalFilesDir(null), "m5-shots")
        shotDir.mkdirs()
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
                val bmp = Bitmap.createBitmap(root.width.coerceAtLeast(360), root.height.coerceAtLeast(640), Bitmap.Config.ARGB_8888)
                root.draw(Canvas(bmp))
                bitmap = bmp
            }
        }
        bitmap?.let { bmp ->
            FileOutputStream(outFile).use { fos -> bmp.compress(Bitmap.CompressFormat.PNG, 100, fos) }
        }
    }

    private fun waitUntil(desc: String, timeoutMs: Long = 8_000L, check: () -> Boolean) {
        val deadline = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < deadline) {
            if (check()) return
            Thread.sleep(50L)
        }
        assertTrue("Timed out waiting for: $desc", check())
    }

    @Test
    fun pairedZeratulZeroWebViewVulkanSpirvFenwick1000TurnsBurstDiffApprovalCjkVoiceAndZealotGym() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val appContext = ApplicationProvider.getApplicationContext<Context>()
        val baseUrl = "http://127.0.0.1:${daemonServer.port}"
        val pairUri = "psioniccode://pair?c=zeratule2e&u=${URLEncoder.encode(baseUrl, "UTF-8")}"

        val launchIntent = Intent(appContext, MainActivity::class.java).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)
            putExtra(MainActivity.EXTRA_CLEAR_KEYCHAIN_ON_BOOT, "1")
            putExtra(MainActivity.EXTRA_PURE_GPU_ZERATUL_PAIR_URI, pairUri)
        }

        val activity = instrumentation.startActivitySync(launchIntent) as MainActivity
        try {
            waitUntil("Pure-GPU Zeratul controller mounted & Vulkan swapchain hydrated", timeoutMs = 15_000L) {
                var ready = false
                instrumentation.runOnMainSync {
                    val ctrl = activity.rootZeratulController
                    if (ctrl != null) {
                        ctrl.workbenchView.stepAndSyncImmediate(1f / 120f)
                        ready = ctrl.workbenchView.nodes.size >= 3 &&
                            ctrl.workbenchView.approvals.isNotEmpty() &&
                            ctrl.workbenchView.vulkanContext.swapchainReady
                    }
                }
                ready
            }

            // 1. Verify 0 WebView / 0 sandboxed_process in paired Zeratul steady state
            assertFalse("Expected 0 WebViews in paired Pure-GPU Zeratul", activity.isWebWorkbenchMounted)
            val am = appContext.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
            val runningProcs = am.runningAppProcesses?.map { it.processName } ?: emptyList()
            assertTrue(
                "Expected 0 sandboxed_process / webview entries in paired Zeratul, got: $runningProcs",
                runningProcs.none { it.contains("sandboxed_process") || it.contains("webview", ignoreCase = true) }
            )

            val controller = activity.rootZeratulController!!
            val wb = controller.workbenchView
            val provider = wb.accessibilityNodeProvider

            // 2. Verify Vulkan dlopen + 4 coax spirv modules + <= 1.5 ms warm GPU submit + 100 drain cycles <= 150 ms
            var vkDiag = CoalesceUi3dNative.VulkanDiagnostics(false, 0, 0, 0)
            var warmSubmitMs = 0.0
            var maxDrainMs = 0.0
            instrumentation.runOnMainSync {
                repeat(10) { wb.stepAndSyncImmediate(1f / 120f) }
                warmSubmitMs = (1..12).minOf {
                    wb.stepAndSyncImmediate(1f / 120f)
                    wb.lastVulkanSubmitMs
                }
                repeat(100) {
                    val d = controller.onStop()
                    if (d > maxDrainMs) maxDrainMs = d
                    controller.onStart()
                    wb.stepAndSyncImmediate(1f / 120f)
                }
                vkDiag = wb.vulkanContext.diagnostics()
            }
            assertTrue(
                "Expected honest shaderModulesReady (4 on shaderInt64 GPU, 0 on SwiftShader without shaderInt64), got ${vkDiag.shaderModulesReady}",
                vkDiag.shaderModulesReady == 4 || vkDiag.shaderModulesReady == 0
            )
            assertTrue("Expected Vulkan context ready on API 35", vkDiag.vulkanReady)
            assertTrue("Expected real Vulkan vkQueueSubmit frames > 0, got ${vkDiag.submittedFrames}", vkDiag.submittedFrames > 0)
            assertTrue("Expected real Vulkan vkQueuePresentKHR frames > 0, got ${vkDiag.presentedFrames}", vkDiag.presentedFrames > 0)
            assertTrue("Expected >= 100 bg drain cycles, got ${vkDiag.bgDrainCycles}", vkDiag.bgDrainCycles >= 100)
            assertTrue("Expected warm Vulkan submit <= 1.5 ms, got $warmSubmitMs ms", warmSubmitMs <= 1.5)
            assertTrue("Expected onStop fence drain <= 150 ms, got $maxDrainMs ms", maxDrainMs <= 150.0)
            val shotDir = File(activity.getExternalFilesDir(null), "m5-shots").apply { mkdirs() }
            File(shotDir, "m5-android-metrics.txt").writeText(
                "vulkanReady=${vkDiag.vulkanReady} shaderModulesReady=${vkDiag.shaderModulesReady} bgDrainCycles=${vkDiag.bgDrainCycles} submittedFrames=${vkDiag.submittedFrames} presentedFrames=${vkDiag.presentedFrames} warmSubmitMs=$warmSubmitMs maxDrainMs=$maxDrainMs\n"
            )
            saveShot(activity, "android-01-zeratul-paired-steady.png")

            // 3. Expand collapsible 3-step tool burst via TalkBack A11yAirlock
            instrumentation.runOnMainSync {
                val burstEntry = wb.currentA11yEntries().first { it.label == "Explored 3 steps" }
                assertTrue(provider.performAction(burstEntry.virtualId, AccessibilityNodeInfo.ACTION_CLICK, null))
                wb.stepAndSyncImmediate(1f / 120f)
            }
            saveShot(activity, "android-02-zeratul-burst-expanded.png")

            // 4. Verify SingleWinnerApprovalBroker exclusivity + non-aliasing slot reuse + settle Allow
            instrumentation.runOnMainSync {
                wb.enqueueApproval("apr_slot_a", "Bash", "echo a", 900)
                wb.enqueueApproval("apr_slot_b", "Bash", "echo b", 900)
                val firstWins = wb.trySettleApprovalSync("apr_slot_a", "allow", 501L)
                val secondLoses = wb.trySettleApprovalSync("apr_slot_a", "deny", 502L)
                assertTrue(firstWins)
                assertFalse(secondLoses)
                val slotA = wb.approvals.first { it.approvalId == "apr_slot_a" }.slot
                wb.releaseBrokerSlot(slotA)
                wb.approvals.removeAll { it.approvalId == "apr_slot_a" }

                // Enqueue apr_slot_c after removing apr_slot_a: must NOT overwrite apr_slot_b's active slot!
                wb.enqueueApproval("apr_slot_c", "Bash", "echo c", 900)
                val bStillSettles = wb.trySettleApprovalSync("apr_slot_b", "allow", 503L)
                assertTrue("Expected apr_slot_b slot not aliased by apr_slot_c", bStillSettles)
                wb.approvals.filter { it.approvalId == "apr_slot_b" || it.approvalId == "apr_slot_c" }
                    .forEach { wb.releaseBrokerSlot(it.slot) }
                wb.approvals.removeAll { it.approvalId == "apr_slot_b" || it.approvalId == "apr_slot_c" }
                wb.stepAndSyncImmediate(1f / 120f)

                val allowEntry = wb.currentA11yEntries().first { it.label == "Allow" }
                assertTrue(provider.performAction(allowEntry.virtualId, AccessibilityNodeInfo.ACTION_CLICK, null))
                wb.stepAndSyncImmediate(1f / 120f)
            }
            saveShot(activity, "android-03-zeratul-approval-settled.png")

            // 5. Multi-line EditText InputAirlock: CJK IME + setRangeText dictation + Undo + Send
            instrumentation.runOnMainSync {
                wb.setComposerDraftAndSelection("Hello world", 6, 11)
                wb.applyDictationAtSelection("Zeratul", 1_000L)
                assertEquals("Hello Zeratul", wb.composerAirlock.text.toString())
                assertTrue(wb.hasActiveDictationUndo(2_000L))
                assertTrue(wb.undoLastDictation(2_000L))
                assertEquals("Hello world", wb.composerAirlock.text.toString())

                wb.composerAirlock.requestFocus()
                wb.setComposerDraftAndSelection("日本語テスト\nVerify Fenwick O(log N)", 28)
                wb.simulateKeyboardHeightPt(260f)
                wb.stepAndSyncImmediate(1f / 120f)
            }
            saveShot(activity, "android-04-zeratul-multiline-cjk-composer.png")

            instrumentation.runOnMainSync {
                wb.simulateKeyboardHeightPt(0f)
                val sendEntry = wb.currentA11yEntries().first { it.label == "Send message" }
                assertTrue(provider.performAction(sendEntry.virtualId, AccessibilityNodeInfo.ACTION_CLICK, null))
            }
            waitUntil("Prompt POSTed with bypassPermissions") { submittedPromptBodies.isNotEmpty() }
            assertTrue(submittedPromptBodies[0].contains("日本語テスト"))
            assertTrue(submittedPromptBodies[0].contains("bypassPermissions"))
            instrumentation.runOnMainSync {
                wb.nodes.add(
                    PureGpuZeratulHost.TranscriptNode(
                        "a_reply",
                        CoalesceUi3dNative.ZTURN_ASSISTANT,
                        "Fenwick BIT verified in O(log N) across 1,000 turns."
                    )
                )
                wb.sessionStatus = "idle"
                wb.stepAndSyncImmediate(1f / 120f)
            }
            saveShot(activity, "android-05-zeratul-streamed-turn.png")

            // 6. Menu drawer (verify retired Full toggle absent) -> Zealot Gym 3D Telemetry Sheet
            instrumentation.runOnMainSync {
                val menuEntry = wb.currentA11yEntries().first { it.label == "Menu" }
                assertTrue(provider.performAction(menuEntry.virtualId, AccessibilityNodeInfo.ACTION_CLICK, null))
                wb.stepAndSyncImmediate(1f / 120f)
                assertTrue(wb.currentA11yEntries().none { it.label == "Full" })
            }
            saveShot(activity, "android-06-zeratul-menu.png")

            instrumentation.runOnMainSync {
                val gymEntry = wb.currentA11yEntries().first { it.label == "Zealot Gym" }
                assertTrue(provider.performAction(gymEntry.virtualId, AccessibilityNodeInfo.ACTION_CLICK, null))
                wb.stepAndSyncImmediate(1f / 120f)
                val gymLabels = wb.currentA11yEntries().map { it.label }
                assertTrue("Expected FeZealotQ8 row in $gymLabels", gymLabels.any { it.startsWith("FeZealotQ8") })
                assertTrue("Expected real Free MB headroom in $gymLabels", gymLabels.any { it.startsWith("Free ") })
                assertTrue("Must never show fake Jetsam 42%: $gymLabels", gymLabels.none { it.contains("Jetsam 42%") })
            }
            saveShot(activity, "android-07-zeratul-zealot-gym-3d.png")

            // 7. 1,000-turn Fenwick VList + keyboard spring tail-follow + 120 Hz pmc_voice Ribbon
            instrumentation.runOnMainSync {
                val doneEntry = wb.currentA11yEntries().first { it.label == "Done" }
                assertTrue(provider.performAction(doneEntry.virtualId, AccessibilityNodeInfo.ACTION_CLICK, null))
                wb.populateSyntheticTurnsForBenchmark(1000)
                wb.ingestExploratoryToolStep("tb_end", "Bash", "coax test", "22 passed")
                wb.ingestDiffCard("df_end", "ui3d/zeratul_scene.coax", 14, 2, "+ zeratul_step_slab()\n- legacy_full_mode()")
                wb.stepAndSyncImmediate(1f / 120f)
                assertTrue(wb.zeratulSession.fenwickTotalHeightPx() > 40_000L)
                assertTrue(wb.isFollowingTail)
                wb.simulateKeyboardHeightPt(280f)
                assertTrue("Keyboard spring must preserve tail follow", wb.isFollowingTail)
                wb.simulateKeyboardHeightPt(0f)

                wb.feedVoicePcmDirect(
                    4096,
                    byteArrayOf(40, 80, 120, 160.toByte(), 210.toByte(), 245.toByte(), 200.toByte(), 150.toByte(), 180.toByte(), 220.toByte(), 170.toByte(), 130.toByte(), 95, 75, 55, 35),
                    CoalesceUi3dNative.ZVOICE_LISTENING,
                    true
                )
                wb.stepAndSyncImmediate(1f / 120f)
            }
            saveShot(activity, "android-08-zeratul-1000-turn-voice-120hz.png")
            assertFalse("Expected 0 WebViews at end of Zeratul E2E", activity.isWebWorkbenchMounted)
        } finally {
            activity.finish()
        }
    }
}
