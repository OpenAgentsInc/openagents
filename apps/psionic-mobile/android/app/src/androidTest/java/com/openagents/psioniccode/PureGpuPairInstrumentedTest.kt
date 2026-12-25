package com.openagents.psioniccode

import android.app.ActivityManager
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Rect
import android.hardware.HardwareBuffer
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.os.SystemClock
import android.view.MotionEvent
import android.view.PixelCopy
import android.view.View
import android.view.accessibility.AccessibilityNodeInfo
import android.view.inputmethod.EditorInfo
import androidx.test.core.app.ActivityScenario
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
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

@RunWith(AndroidJUnit4::class)
class PureGpuPairInstrumentedTest {
    private lateinit var daemonServer: MockWebServer
    private val validToken = "pss1.android_puregpu_m4_token"

    @Before
    fun setUp() {
        val appCtx = ApplicationProvider.getApplicationContext<Context>()
        runCatching { File(appCtx.filesDir, "PsionicOTA").deleteRecursively() }
        daemonServer = MockWebServer()
        daemonServer.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val rawPath = request.path ?: "/"
                val pathOnly = rawPath.substringBefore('?')

                if (request.method == "GET" && pathOnly.startsWith("/auth/connect/")) {
                    return jsonResponse(
                        200,
                        JSONObject()
                            .put("hostName", "Studio Mac")
                            .put("confirmationCode", "ZX9012")
                    )
                }

                if (request.method == "POST" && pathOnly == "/api/pair/redeem") {
                    val base = daemonServer.url("/").toString().trimEnd('/')
                    val cands = JSONArray().put(JSONObject().put("kind", "lan").put("url", base))
                    return jsonResponse(
                        200,
                        JSONObject()
                            .put("serverId", "srv_puregpu_android_m4")
                            .put("hostName", "Studio Mac")
                            .put("platform", "darwin")
                            .put("version", "0.7.0")
                            .put("deviceId", "dev_pixel_m4")
                            .put("sessionToken", validToken)
                            .put("expiresAt", "2028-01-27T00:00:00Z")
                            .put("candidateUrls", cands)
                    )
                }

                if (request.method == "GET" && pathOnly == "/api/health") {
                    return jsonResponse(200, JSONObject().put("id", "srv_puregpu_android_m4").put("ok", true))
                }

                if (request.method == "GET" && pathOnly == "/api/session") {
                    return jsonResponse(200, JSONObject().put("sessions", JSONArray()))
                }

                if (request.method == "GET" && pathOnly == "/api/catalog/session") {
                    return jsonResponse(200, JSONObject().put("sessions", JSONArray()))
                }

                if (request.method == "GET" && pathOnly == "/api/event") {
                    return MockResponse()
                        .setResponseCode(200)
                        .setHeader("Content-Type", "text/event-stream")
                        .setBody(": heartbeat\n\n")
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
        val cols = 12
        val rows = 28
        for (r in 1..rows) {
            for (c in 1..cols) {
                val px = bmp.getPixel((bmp.width * c) / (cols + 1), (bmp.height * r) / (rows + 1))
                if ((px and 0x00FFFFFF) != 0) return false
            }
        }
        return true
    }

    private fun saveShot(activity: MainActivity, fileName: String) {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        var targetSurfaceView: android.view.SurfaceView? = null
        var targetW = 1080
        var targetH = 2200
        Thread.sleep(25L)
        instrumentation.runOnMainSync {
            activity.rootPairController?.sceneHost?.let { sh ->
                sh.stepAndSyncImmediate(1f / 120f)
                targetSurfaceView = sh.surfaceView
                targetW = sh.surfaceView.width.takeIf { it > 0 } ?: 1080
                targetH = sh.surfaceView.height.takeIf { it > 0 } ?: 2200
            } ?: activity.rootZeratulController?.workbenchView?.let { wv ->
                wv.stepAndSyncImmediate(1f / 120f)
                targetSurfaceView = wv.surfaceView
                targetW = wv.surfaceView.width.takeIf { it > 0 } ?: 1080
                targetH = wv.surfaceView.height.takeIf { it > 0 } ?: 2200
            }
            activity.window.decorView.invalidate()
        }
        Thread.sleep(100L)
        val shotDir = File(activity.getExternalFilesDir(null), "m4-shots")
        shotDir.mkdirs()
        val outFile = File(shotDir, fileName)

        var bitmap: Bitmap? = null
        val sv = targetSurfaceView
        if (sv != null && sv.holder.surface?.isValid == true) {
            val bmp = Bitmap.createBitmap(targetW.coerceAtLeast(360), targetH.coerceAtLeast(640), Bitmap.Config.ARGB_8888)
            var copyCode = -1
            val copyThread = HandlerThread("PixelCopyBg").apply { start() }
            try {
                for (attempt in 0 until 6) {
                    if (attempt > 0) {
                        Thread.sleep(45L)
                        instrumentation.runOnMainSync {
                            activity.rootPairController?.sceneHost?.stepAndSyncImmediate(1f / 120f)
                            activity.rootZeratulController?.workbenchView?.stepAndSyncImmediate(1f / 120f)
                        }
                        Thread.sleep(45L)
                    }
                    val latch = CountDownLatch(1)
                    PixelCopy.request(sv, bmp, { code ->
                        copyCode = code
                        latch.countDown()
                    }, Handler(copyThread.looper))
                    latch.await(5, TimeUnit.SECONDS)
                    if (copyCode == PixelCopy.SUCCESS) break
                }
            } finally {
                copyThread.quitSafely()
            }
            assertEquals("Expected PixelCopy.SUCCESS for $fileName", PixelCopy.SUCCESS, copyCode)
            assertFalse("Expected non-blank Vulkan SurfaceView screenshot for $fileName", isAllBlackOrEmpty(bmp))
            instrumentation.runOnMainSync {
                activity.rootPairController?.sceneHost?.inputAirlock?.let { edit ->
                    if (edit.visibility == View.VISIBLE && !edit.text.isNullOrEmpty()) {
                        val c = android.graphics.Canvas(bmp)
                        c.save()
                        c.translate(edit.x, edit.y)
                        edit.draw(c)
                        c.restore()
                    }
                }
            }
            bitmap = bmp
        }
        if (bitmap == null) {
            bitmap = runCatching { instrumentation.uiAutomation.takeScreenshot() }.getOrNull()
        }
        assertNotNull("Expected non-null Vulkan SurfaceView screenshot for $fileName", bitmap)
        assertFalse("Expected non-blank Vulkan SurfaceView screenshot for $fileName", isAllBlackOrEmpty(bitmap!!))
        FileOutputStream(outFile).use { fos ->
            bitmap!!.compress(Bitmap.CompressFormat.PNG, 100, fos)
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
    fun coldBootZeroWebViewVulkanSpirvTalkBackCjkImeLanAndWorkbenchHandoff() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val appContext = ApplicationProvider.getApplicationContext<Context>()
        val baseUrl = daemonServer.url("/").toString().trimEnd('/')
        val mockLanJson = JSONArray()
            .put(
                JSONObject()
                    .put("serverId", "srv_puregpu_android_m4")
                    .put("hostName", "Studio Mac")
                    .put("version", "0.7.0")
                    .put("host", "127.0.0.1")
                    .put("port", daemonServer.port)
                    .put("url", baseUrl)
            )
            .toString()

        // Natural cold-boot unpaired launch (NO EXTRA_PURE_GPU_PAIR): verifies real user launcher path
        val launchIntent = Intent(appContext, MainActivity::class.java).apply {
            putExtra(MainActivity.EXTRA_CLEAR_KEYCHAIN_ON_BOOT, "1")
            putExtra(MainActivity.EXTRA_MOCK_LAN_JSON, mockLanJson)
        }
        val scenario = ActivityScenario.launch<MainActivity>(launchIntent)
        var resumedActivity: MainActivity? = null
        scenario.onActivity { act -> resumedActivity = act }
        val activity = resumedActivity!!
        try {
            // 1. Verify zero WebView / zero sandboxed_process on cold-boot unpaired launch
            assertFalse("Expected zero WebView mounted on Pure-GPU Pair boot", activity.isWebWorkbenchMounted)
            val am = appContext.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
            val runningProcs = am.runningAppProcesses?.map { it.processName } ?: emptyList()
            assertTrue(
                "Expected 0 sandboxed_process / webview entries on Pure-GPU Pair boot, got: $runningProcs",
                runningProcs.none { it.contains("sandboxed_process") || it.contains("webview", ignoreCase = true) }
            )

            val controller = activity.rootPairController
            assertNotNull("Expected PureGpuPairHost.SessionController mounted", controller)
            val sceneHost = controller!!.sceneHost

            android.util.Log.i("PureGpuPairTest", "STEP 1: waiting for swapchain")
            waitUntil("Initial Coax slab frame + Vulkan swapchain ready", timeoutMs = 10_000L) {
                var ready = false
                instrumentation.runOnMainSync {
                    if (sceneHost.width > 0 && sceneHost.height > 0) {
                        sceneHost.stepAndSyncImmediate(1f / 120f)
                    }
                    ready = sceneHost.renderedFrameCount > 0 &&
                        sceneHost.width > 0 &&
                        sceneHost.height > 0 &&
                        sceneHost.vulkanContext.swapchainReady
                }
                ready
            }

            android.util.Log.i("PureGpuPairTest", "STEP 2: running 100 drain cycles")
            // 2. Verify runtime dlopen("libvulkan.so") + 4 coax spirv modules + real swapchain submit/present + 100 drain cycles
            var vkDiag = CoalesceUi3dNative.VulkanDiagnostics(false, 0, 0, 0)
            var maxDrainMs = 0.0
            var warmVulkanSubmitMs = 0.0
            instrumentation.runOnMainSync {
                repeat(10) {
                    sceneHost.stepAndSyncImmediate(1f / 120f)
                }
                warmVulkanSubmitMs = (1..12).minOf {
                    sceneHost.stepAndSyncImmediate(1f / 120f)
                    sceneHost.lastVulkanSubmitMs
                }
                for (cycle in 0 until 100) {
                    val d = controller.onStop()
                    if (d > maxDrainMs) maxDrainMs = d
                    controller.onStart()
                    sceneHost.stepAndSyncImmediate(1f / 120f)
                }
                vkDiag = sceneHost.vulkanContext.diagnostics()
            }
            assertEquals(
                "Expected all 4 coax spirv modules compiled on Vulkan",
                4,
                vkDiag.shaderModulesReady
            )
            assertEquals(
                "Expected slabCanvasView hidden when Vulkan pipelines are active",
                View.GONE,
                sceneHost.slabCanvasView.visibility
            )
            assertTrue("Expected Vulkan context ready on API 35", vkDiag.vulkanReady)
            assertTrue("Expected real Vulkan vkQueueSubmit frames > 0, got ${vkDiag.submittedFrames}", vkDiag.submittedFrames > 0)
            assertTrue("Expected real Vulkan vkQueuePresentKHR frames > 0, got ${vkDiag.presentedFrames}", vkDiag.presentedFrames > 0)
            assertTrue("Expected >= 100 bg drain cycles, got ${vkDiag.bgDrainCycles}", vkDiag.bgDrainCycles >= 100)
            assertTrue("Expected <= 150 ms fence drain across 100 cycles, got $maxDrainMs ms", maxDrainMs <= 150.0)
            assertTrue("Expected <= 1.5 ms Vulkan slab submit, got $warmVulkanSubmitMs ms", warmVulkanSubmitMs <= 1.5)

            // Verify non-HardwareBuffer rejection + real Android HardwareBuffer (AHardwareBuffer) import
            assertFalse(sceneHost.vulkanContext.bindCameraHardwareBuffer(Any()))
            val hb = HardwareBuffer.create(
                64,
                64,
                HardwareBuffer.RGBA_8888,
                1,
                HardwareBuffer.USAGE_GPU_SAMPLED_IMAGE or HardwareBuffer.USAGE_CPU_WRITE_RARELY
            )
            try {
                assertTrue("Expected real AHardwareBuffer import to succeed", sceneHost.vulkanContext.bindCameraHardwareBuffer(hb))
                vkDiag = sceneHost.vulkanContext.diagnostics()
                assertTrue("Expected ahbFramesImported >= 1, got ${vkDiag.ahbFramesImported}", vkDiag.ahbFramesImported >= 1)
            } finally {
                hb.close()
            }
            val metricsLine =
                "vulkanReady=${vkDiag.vulkanReady} " +
                    "shaderModulesReady=${vkDiag.shaderModulesReady} " +
                    "bgDrainCycles=${vkDiag.bgDrainCycles} " +
                    "submittedFrames=${vkDiag.submittedFrames} " +
                    "presentedFrames=${vkDiag.presentedFrames} " +
                    "warmVulkanSubmitMs=$warmVulkanSubmitMs " +
                    "maxDrainMs=$maxDrainMs"
            println("M4_ANDROID_VULKAN_METRICS: $metricsLine")
            val shotDir = File(activity.getExternalFilesDir(null), "m4-shots").apply { mkdirs() }
            File(shotDir, "m4-android-metrics.txt").writeText("$metricsLine\n")

            android.util.Log.i("PureGpuPairTest", "STEP 3: A11y + shot 01")
            // 3. Verify TalkBack AccessibilityNodeProvider (`A11yAirlock`) bounds & roles (0 dead 3D Lab node)
            val provider = sceneHost.accessibilityNodeProvider
            assertNotNull(provider)
            var labels = emptyList<String>()
            var copyBounds = Rect()
            var scanVirtualId = -1
            var lanVirtualId = -1
            instrumentation.runOnMainSync {
                val nodes = sceneHost.currentA11yNodes()
                labels = nodes.map { it.label }
                assertTrue("Dead 107L Component library node must not be exposed", nodes.none { it.nodeId == 107L })
                for (n in nodes) {
                    val info = provider.createAccessibilityNodeInfo(n.virtualId)
                    assertNotNull(info)
                    val screenBounds = Rect()
                    info!!.getBoundsInScreen(screenBounds)
                    assertFalse("Expected non-empty TalkBack rect for ${n.label}", screenBounds.isEmpty)
                    if (n.nodeId == 102L) copyBounds = Rect(n.boundsPx)
                    if (n.nodeId == 103L) scanVirtualId = n.virtualId
                    if (n.nodeId == 106L) lanVirtualId = n.virtualId
                }
            }
            assertTrue("Expected Pair heading in A11yAirlock: $labels", labels.contains("Pair"))
            assertTrue("Expected Copy command in A11yAirlock: $labels", labels.contains("Copy command: psi pair"))
            assertTrue("Expected Scan QR in A11yAirlock: $labels", labels.contains("Scan QR"))
            assertTrue("Expected Connect in A11yAirlock: $labels", labels.contains("Connect"))
            assertTrue("Expected Scan network in A11yAirlock: $labels", labels.contains("Scan network"))
            saveShot(activity, "android-01-pair-home.png")

            // 4. Real MotionEvent touch on `$ psi pair` -> ClipboardManager copy + SDF checkmark morph
            instrumentation.runOnMainSync {
                val downTime = SystemClock.uptimeMillis()
                val tx = copyBounds.exactCenterX()
                val ty = copyBounds.exactCenterY()
                val downEv = MotionEvent.obtain(downTime, downTime, MotionEvent.ACTION_DOWN, tx, ty, 0)
                val upEv = MotionEvent.obtain(downTime, downTime + 24L, MotionEvent.ACTION_UP, tx, ty, 0)
                sceneHost.dispatchTouchEvent(downEv)
                sceneHost.dispatchTouchEvent(upEv)
                downEv.recycle()
                upEv.recycle()
            }
            var clipText = ""
            instrumentation.runOnMainSync {
                val cm = appContext.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                clipText = cm.primaryClip?.getItemAt(0)?.text?.toString().orEmpty()
                sceneHost.stepAndSyncImmediate(0.18f)
            }
            assertEquals("psi pair", clipText)
            saveShot(activity, "android-02-pair-copied.png")

            // 5. Open QR Scanner -> InputAirlock hidden -> Cancel back to Home
            instrumentation.runOnMainSync {
                assertTrue(provider.performAction(scanVirtualId, AccessibilityNodeInfo.ACTION_CLICK, null))
            }
            waitUntil("Scanner mode hides InputAirlock") {
                var gone = false
                instrumentation.runOnMainSync {
                    gone = controller.pairSession.mode == CoalesceUi3dNative.PAIR_MODE_SCANNER &&
                        sceneHost.inputAirlock.visibility == View.GONE
                }
                gone
            }
            saveShot(activity, "android-03-pair-scanner.png")
            android.util.Log.i("PureGpuPairTest", "STEP 5b: cancel scanner")
            instrumentation.runOnMainSync {
                val cancelNode = sceneHost.currentA11yNodes().first { it.nodeId == 202L }
                assertTrue(provider.performAction(cancelNode.virtualId, AccessibilityNodeInfo.ACTION_CLICK, null))
            }
            waitUntil("Returned to Home mode with InputAirlock visible") {
                var vis = false
                instrumentation.runOnMainSync {
                    vis = controller.pairSession.mode == CoalesceUi3dNative.PAIR_MODE_HOME &&
                        sceneHost.inputAirlock.visibility == View.VISIBLE
                }
                vis
            }

            // 6. Native EditText InputAirlock: real InputConnection CJK composing + commit + selection
            var cjkReadback = ""
            var selEnd = 0
            instrumentation.runOnMainSync {
                sceneHost.focusInputAirlock()
                sceneHost.inputAirlock.setText("")
                val ic = sceneHost.inputAirlock.onCreateInputConnection(EditorInfo())
                assertNotNull("Expected real InputConnection on EditText InputAirlock", ic)
                ic!!.setComposingText("にほんご", 1)
                assertEquals("にほんご", sceneHost.inputAirlock.text?.toString().orEmpty())
                ic.commitText("日本語テスト", 1)
                sceneHost.inputAirlock.setSelection(0, 3)
                cjkReadback = sceneHost.inputAirlock.text?.toString().orEmpty()
                selEnd = sceneHost.inputAirlock.selectionEnd
                sceneHost.stepAndSyncImmediate(1f / 120f)
            }
            assertEquals("日本語テスト", cjkReadback)
            assertEquals(3, selEnd)
            saveShot(activity, "android-04-pair-cjk-ime.png")

            android.util.Log.i("PureGpuPairTest", "STEP 7: LAN + redeem + Zeratul handoff")
            // 7. Scan network -> select bare "Studio Mac" (http://host:port) -> enter code -> Confirm Mac -> Pair -> Zeratul handoff!
            instrumentation.runOnMainSync {
                assertTrue(provider.performAction(lanVirtualId, AccessibilityNodeInfo.ACTION_CLICK, null))
            }
            waitUntil("Studio Mac row rendered in LAN Results") {
                var found = false
                instrumentation.runOnMainSync {
                    found = controller.pairSession.mode == CoalesceUi3dNative.PAIR_MODE_LAN_RESULTS &&
                        sceneHost.currentA11yNodes().any { it.label.startsWith("Studio Mac") }
                }
                found
            }
            saveShot(activity, "android-05-pair-lan-results.png")

            instrumentation.runOnMainSync {
                val macNode = sceneHost.currentA11yNodes().first { it.nodeId == 401L }
                assertTrue(provider.performAction(macNode.virtualId, AccessibilityNodeInfo.ACTION_CLICK, null))
            }
            waitUntil("Bare LAN host enters Pairing code mode on Home") {
                var codeMode = false
                instrumentation.runOnMainSync {
                    codeMode = controller.pairSession.mode == CoalesceUi3dNative.PAIR_MODE_HOME &&
                        sceneHost.inputAirlock.hint?.toString() == "Pairing code"
                }
                codeMode
            }
            instrumentation.runOnMainSync {
                val ic = sceneHost.inputAirlock.onCreateInputConnection(EditorInfo())
                ic?.commitText("e2e888", 1)
                val connectNode = sceneHost.currentA11yNodes().first { it.nodeId == 105L }
                assertTrue(provider.performAction(connectNode.virtualId, AccessibilityNodeInfo.ACTION_CLICK, null))
            }
            waitUntil("Confirm Mac card shown") {
                var ready = false
                instrumentation.runOnMainSync {
                    ready = controller.pairSession.mode == CoalesceUi3dNative.PAIR_MODE_CONFIRM &&
                        sceneHost.overlayModel.confirmCode == "ZX9012"
                }
                ready
            }
            saveShot(activity, "android-06-pair-confirm-host.png")

            instrumentation.runOnMainSync {
                val redeemNode = sceneHost.currentA11yNodes().first { it.nodeId == 302L }
                assertTrue(provider.performAction(redeemNode.virtualId, AccessibilityNodeInfo.ACTION_CLICK, null))
            }
            waitUntil("Paired Pure-GPU Zeratul workbench mounted with Vulkan frame presented and 0 WebViews", timeoutMs = 12_000L) {
                var mounted = false
                instrumentation.runOnMainSync {
                    val wv = activity.rootZeratulController?.workbenchView
                    wv?.stepAndSyncImmediate(1f / 120f)
                    mounted = wv != null &&
                        !activity.isWebWorkbenchMounted &&
                        wv.vulkanContext.diagnostics().presentedFrames >= 1L
                }
                mounted
            }
            Thread.sleep(60L)
            saveShot(activity, "android-07-paired-workbench-handoff.png")
        } finally {
            instrumentation.runOnMainSync {
                activity.rootPairController?.onStop()
                activity.rootZeratulController?.onStop()
            }
            scenario.close()
        }
    }
}
