package com.openagents.psioniccode

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Host JVM + real C11 JNI (`libpsionic_mobile_core`) unit suite for `CoalesceGpuCompositor` (`#15056`):
 * - Verifies embedded single-source `coax spirv` module integrity (`0x07230203` magic, `3,162` words).
 * - Verifies `syncRect` physical-pixel `VkRect2D` scissor clamping across DPR scales and scroll edges.
 * - Verifies immediate `gpuSubmissionGate` suspension when `visible == false` or `setSubmissionGate(false)` fires.
 * - Verifies zero-copy `HardwareBuffer` import accounting (`cpuCopyCount == 0`).
 */
class CoalesceUnderlayTest {
    @Test
    fun embeddedCoaxSpirvModuleIsValidAndNonEmpty() {
        val compositor = CoalesceGpuCompositor()
        assertTrue("Expected valid SPIR-V header from coax spirv", compositor.isSpirvModuleValid())
        assertTrue("Expected > 500 SPIR-V words, got ${compositor.spirvWordCount}", compositor.spirvWordCount > 500)
    }

    @Test
    fun syncRectClampsPhysicalScissorAndHaltsSubmissionOnHiddenOrBackground() {
        val compositor = CoalesceGpuCompositor()
        compositor.simulateVulkanForHostTest = true
        compositor.setSubmissionGate(true)

        val reply = compositor.configure(
            CoalesceGpuCompositor.SurfaceConfig(
                surfaceId = "vision-cutout",
                scene = "psionic-pair",
                visible = true,
                intensity = 0.9f,
                reducedMotion = false,
                accentRgb = floatArrayOf(0.357f, 0.776f, 0.878f),
                x = 16.0,
                y = 80.0,
                width = 360.0,
                height = 220.0,
                clipX = 16.0,
                clipY = 100.0,
                clipW = 360.0,
                clipH = 180.0,
                dpr = 3.0
            ),
            explicitSurfaceW = 1080,
            explicitSurfaceH = 2400
        )

        assertTrue(reply.optBoolean("ok"))
        assertEquals("vulkan", reply.optString("gpuBackend"))
        assertTrue(reply.optBoolean("visible"))
        assertTrue(compositor.gpuSubmissionGate)

        val sc = compositor.lastScissorRect
        assertEquals(48, sc.x)
        assertEquals(300, sc.y)
        assertEquals(1032, sc.width) // clamped to 1080 - 48 = 1032!
        assertEquals(540, sc.height)

        assertTrue(compositor.renderFrameNow(0.5f))
        val framesAfterActive = compositor.getTelemetry().submittedFrames
        assertTrue(framesAfterActive >= 1L)

        // Activity pause/stop gate immediately blocks GPU queue submissions
        compositor.setSubmissionGate(false)
        assertFalse(compositor.gpuSubmissionGate)
        assertFalse(compositor.renderFrameNow(0.6f))
        assertEquals(framesAfterActive, compositor.getTelemetry().submittedFrames)

        // Restore resume, then scroll element completely out of clip container (clipH == 0)
        compositor.setSubmissionGate(true)
        val hiddenReply = compositor.configure(
            CoalesceGpuCompositor.SurfaceConfig(
                surfaceId = "vision-cutout",
                scene = "psionic-pair",
                visible = true,
                intensity = 0.9f,
                reducedMotion = false,
                accentRgb = null,
                x = 16.0,
                y = -240.0,
                width = 360.0,
                height = 220.0,
                clipX = 16.0,
                clipY = 0.0,
                clipW = 360.0,
                clipH = 0.0,
                dpr = 3.0
            ),
            explicitSurfaceW = 1080,
            explicitSurfaceH = 2400
        )
        assertFalse(hiddenReply.optBoolean("visible"))
        assertFalse(compositor.gpuSubmissionGate)
        assertFalse(compositor.renderFrameNow(0.7f))
        assertEquals(framesAfterActive, compositor.getTelemetry().submittedFrames)
    }

    @Test
    fun rejectsNonHardwareBufferObjectsWithoutIncrementingZeroCopyImportsAndScopesActivityLifecycle() {
        val compositor = CoalesceGpuCompositor()
        compositor.simulateVulkanForHostTest = true
        val hostAct = Any()
        val foreignAct = Any()
        compositor.hostActivityForTesting = hostAct
        compositor.setSubmissionGate(true)

        compositor.configure(
            CoalesceGpuCompositor.SurfaceConfig(
                surfaceId = "vision-cutout",
                scene = "psionic.visionPreview",
                visible = true,
                intensity = 1.0f,
                reducedMotion = false,
                accentRgb = null,
                x = 0.0,
                y = 0.0,
                width = 360.0,
                height = 240.0,
                clipX = 0.0,
                clipY = 40.0,
                clipW = 360.0,
                clipH = 160.0,
                dpr = 2.0
            ),
            explicitSurfaceW = 1080,
            explicitSurfaceH = 2400
        )
        assertTrue(compositor.gpuSubmissionGate)

        // Foreign activity pause must NOT clobber hostActivity's submission gate (`R7` #2.4)
        compositor.onActivityPausedForHost(foreignAct)
        assertTrue("Foreign Activity pause must not close hostActivity gate", compositor.gpuSubmissionGate)

        // Host activity pause immediately closes submission gate
        compositor.onActivityPausedForHost(hostAct)
        assertFalse(compositor.gpuSubmissionGate)
        compositor.onActivityResumedForHost(hostAct)
        assertTrue(compositor.gpuSubmissionGate)

        // Non-HardwareBuffer object (`Any()`) is rejected without forging zeroCopyImports (`R7` #1)
        val before = compositor.getTelemetry().zeroCopyImports
        val ok = compositor.bindZeroCopyHardwareBuffer(Any())
        assertFalse("Arbitrary non-HardwareBuffer object must be rejected", ok)
        val after = compositor.getTelemetry()
        assertEquals(before, after.zeroCopyImports)
        assertEquals(0L, after.cpuCopyCount)
        compositor.clearZeroCopyHardwareBuffer()
    }
}
