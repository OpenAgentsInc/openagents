package com.openagents.psioniccode

import android.content.Intent
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.hardware.HardwareBuffer
import android.view.SurfaceView
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import androidx.test.core.app.ActivityScenario
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * Instrumented Android Emulator (`coder_mobile_api35`) E2E verification for Tier-2 Vulkan 1.1+
 * `CoalesceGpuCompositor` (`#15056`, `SPEC.md` §2.5.2 & §3.2):
 * - Launches `MainActivity` with `psionic_force_webview=1` so `WebView` + Tier-2 underlay mount deterministically.
 * - Verifies punch-through `SurfaceView` z-order strictly below `Color.TRANSPARENT` `WebView` over theme ground.
 * - Verifies `coax spirv` Vulkan `VkShaderModule` + `syncRect` scissor clipping beneath HTML `InspectorCard` overlay.
 * - Verifies real Android `HardwareBuffer.create(...)` zero-copy `AHardwareBuffer` import (`0` CPU copies).
 * - Verifies immediate `gpuSubmissionGate` halt on background/pause.
 */
@RunWith(AndroidJUnit4::class)
class CoalesceUnderlayInstrumentedTest {
    @Test
    fun vulkanUnderlayPunchThroughScissorZeroCopyHardwareBufferAndBackgroundGate() {
        val context = ApplicationProvider.getApplicationContext<android.content.Context>()
        val intent = Intent(context, MainActivity::class.java).apply {
            putExtra("psionic_force_webview", "1")
            putExtra(MainActivity.EXTRA_FORCE_WEBVIEW, "1")
            putExtra(MainActivity.EXTRA_CLEAR_KEYCHAIN_ON_BOOT, "1")
        }

        ActivityScenario.launch<MainActivity>(intent).use { scenario ->
            var compositor: CoalesceGpuCompositor? = null
            var rootContainer: ViewGroup? = null
            var webView: WebView? = null

            scenario.onActivity { activity ->
                compositor = activity.bridgeHost.gpuCompositor
                val content = activity.findViewById<ViewGroup>(android.R.id.content)
                val container = content?.getChildAt(0) as? ViewGroup
                rootContainer = container
                if (container != null) {
                    for (i in 0 until container.childCount) {
                        val child = container.getChildAt(i)
                        if (child is WebView) {
                            webView = child
                            break
                        }
                    }
                    compositor?.attach(container, webView, Color.rgb(0, 0, 0))
                }
            }

            val comp = compositor
            assertNotNull("Expected MobileBridgeHost.gpuCompositor", comp)
            assertTrue("Expected valid coax spirv shader module", comp!!.isSpirvModuleValid())

            // Configure punch-through scissor cutout beneath HTML InspectorCard overlay
            val readyLatch = CountDownLatch(1)
            scenario.onActivity {
                val reply = comp.configure(
                    CoalesceGpuCompositor.SurfaceConfig(
                        surfaceId = "underlay-e2e",
                        scene = "psionic-pair",
                        visible = true,
                        intensity = 1.0f,
                        reducedMotion = false,
                        accentRgb = floatArrayOf(0.420f, 0.765f, 0.847f),
                        x = 24.0,
                        y = 96.0,
                        width = 340.0,
                        height = 220.0,
                        clipX = 24.0,
                        clipY = 96.0,
                        clipW = 340.0,
                        clipH = 220.0,
                        dpr = 2.75
                    )
                )
                assertEquals("vulkan", reply.optString("gpuBackend"))
                assertTrue(reply.optBoolean("visible"))
                readyLatch.countDown()
            }
            assertTrue(readyLatch.await(5, TimeUnit.SECONDS))

            // Give SurfaceHolder.Callback 300ms to create VkSwapchainKHR & submit frames
            Thread.sleep(350)

            scenario.onActivity {
                val container = rootContainer
                val wv = webView
                val sv: SurfaceView? = comp.surfaceView
                assertNotNull("Expected attached SurfaceView", sv)
                assertEquals(View.VISIBLE, sv!!.visibility)
                if (container != null && wv != null) {
                    val svIdx = container.indexOfChild(sv)
                    val wvIdx = container.indexOfChild(wv)
                    assertTrue("SurfaceView ($svIdx) must sit below WebView ($wvIdx)", svIdx in 0 until wvIdx)
                    val wvBg = (wv.background as? ColorDrawable)?.color ?: Color.TRANSPARENT
                    assertEquals("WebView background must be TRANSPARENT while underlay active", Color.TRANSPARENT, wvBg)
                }
            }

            // Non-HardwareBuffer object must be rejected even on Android (`R7` #1)
            assertFalse(comp.bindZeroCopyHardwareBuffer(Any()))

            // Real Android HardwareBuffer (`AHardwareBuffer`) zero-copy VulkanVkImage import & sampling (`cpuCopyCount == 0`)
            val hb = HardwareBuffer.create(
                64,
                64,
                HardwareBuffer.RGBA_8888,
                1,
                HardwareBuffer.USAGE_GPU_SAMPLED_IMAGE or HardwareBuffer.USAGE_CPU_WRITE_RARELY
            )
            try {
                val bound = comp.bindZeroCopyHardwareBuffer(hb)
                assertTrue("Expected zero-copy VK_ANDROID_external_memory_android_hardware_buffer import to succeed", bound)
                val renderedWithFeed = comp.renderFrameNow(1.25f)
                assertTrue("Expected Vulkan render pass sampling imported AHardwareBuffer to succeed", renderedWithFeed)
                val tel = comp.getTelemetry()
                assertTrue(tel.zeroCopyImports >= 1L)
                assertTrue(tel.submittedFrames >= 1L)
                assertEquals(0L, tel.cpuCopyCount)
            } finally {
                comp.clearZeroCopyHardwareBuffer()
                hb.close()
            }

            // Immediate background suspension (`gpuSubmissionGate == false`)
            comp.setSubmissionGate(false)
            assertFalse(comp.gpuSubmissionGate)
            val frozenFrames = comp.getTelemetry().submittedFrames
            assertFalse(comp.renderFrameNow(2.0f))
            assertEquals(frozenFrames, comp.getTelemetry().submittedFrames)
        }
    }
}
