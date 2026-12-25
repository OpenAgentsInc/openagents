package com.openagents.psioniccode

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.abs

class PureGpuPairSceneTest {
    @Test
    fun verifiesFourTargetStructAbiSizesAndCameraZeroPixelDrift() {
        assertEquals("oa.coalesce.ui3d-demo.v1", CoalesceUi3dNative.schemaId())

        val abi = CoalesceUi3dNative.abiSizes()
        assertEquals(192, abi.themeGpuGlobals)
        assertEquals(96, abi.ui3dInstance)
        assertEquals(64, abi.glyphQuadInstance)
        assertEquals(32, abi.inputAirlockRect)
        assertEquals(48, abi.a11yNodeRect)
        assertEquals(64, abi.gpuDrawSlabHeader)

        val viewports = listOf(
            390f to 844f,
            412f to 915f,
            844f to 390f,
            1024f to 768f
        )
        for ((vw, vh) in viewports) {
            val rect = CoalesceUi3dNative.projectWorldRect(0f, -0.45f, 0.08f, 0.90f, 0.23f, 0.05f, vw, vh)
            val left = rect[0]
            val top = rect[1]
            val width = rect[2]
            val height = rect[3]
            assertTrue(width > 0f && height > 0f)

            // Exact 10 pt press pad boundary (0.0-px CPU vs GPU drift)
            val cy = top + height * 0.5f
            assertTrue(CoalesceUi3dNative.hitTestWorldRect(left - 9.95f, cy, 0f, -0.45f, 0.08f, 0.90f, 0.23f, 0.05f, vw, vh, 10f))
            assertFalse(CoalesceUi3dNative.hitTestWorldRect(left - 10.05f, cy, 0f, -0.45f, 0.08f, 0.90f, 0.23f, 0.05f, vw, vh, 10f))

            // Exact 36 pt release margin boundary
            assertTrue(CoalesceUi3dNative.hitTestWorldRect(left + width + 35.9f, cy, 0f, -0.45f, 0.08f, 0.90f, 0.23f, 0.05f, vw, vh, 36f))
            assertFalse(CoalesceUi3dNative.hitTestWorldRect(left + width + 36.1f, cy, 0f, -0.45f, 0.08f, 0.90f, 0.23f, 0.05f, vw, vh, 36f))
        }

        // TextRun.shifted pixel quantization
        val q3 = CoalesceUi3dNative.quantizeShift(14.37f, 3f)
        assertTrue(abs(q3 * 3f - kotlin.math.round(q3 * 3f)) < 1e-4f)
    }

    @Test
    fun verifiesPairSceneSlabAirlockVisibilityVoiceScene120HzAndWireVerifier() {
        CoalesceUi3dNative.VulkanContext().use { vk ->
            val diag = vk.diagnostics()
            if (diag.vulkanReady) {
                assertEquals(4, diag.shaderModulesReady)
            } else {
                // Honest reporting on host JVM without Android libvulkan.so: 0 fake shader modules
                assertEquals(0, diag.shaderModulesReady)
                assertEquals(0, diag.submittedFrames)
            }
        }

        CoalesceUi3dNative.PairSession(isModal = false, reducedMotion = false).use { pair ->
            assertTrue(pair.step(390f, 844f, 3f, 48f, 0f, 34f, 0f, 0, 1f / 120f))
            assertEquals(CoalesceUi3dNative.SLAB_MAGIC, pair.headerBuf.getInt(0))
            assertEquals(CoalesceUi3dNative.SLAB_VERSION, pair.headerBuf.getInt(4))
            assertTrue(pair.instanceCount >= 5)
            assertTrue(pair.a11yCount >= 6)
            assertTrue(pair.hasInputAirlock)
            assertTrue(pair.isStatic)

            // Tap `$ psi pair` slab (instance 0 center) -> PAIR_ACT_COPY_CMD
            val cmdX = pair.instancesBuf.getFloat(0) + pair.instancesBuf.getFloat(8) * 0.5f
            val cmdY = pair.instancesBuf.getFloat(4) + pair.instancesBuf.getFloat(12) * 0.5f
            pair.pointerDown(390f, 844f, 3f, 48f, 0f, 34f, 0f, cmdX, cmdY)
            val act = pair.pointerUp(390f, 844f, 3f, 48f, 0f, 34f, 0f, cmdX, cmdY)
            assertEquals(CoalesceUi3dNative.PAIR_ACT_COPY_CMD, act)
            assertFalse(pair.isStatic)

            // Scanner mode hides InputAirlock 1:1
            pair.setModeAndFlags(CoalesceUi3dNative.PAIR_MODE_SCANNER, false, false, 0, false)
            assertTrue(pair.step(390f, 844f, 3f, 48f, 0f, 34f, 0f, 0, 1f / 120f))
            assertFalse(pair.hasInputAirlock)
        }

        CoalesceUi3dNative.VoiceSession(reducedMotion = false).use { voice ->
            assertTrue(voice.isStatic)
            voice.setOpen(open = true, stateCode = 1)
            val bars = ByteArray(16) { idx -> ((idx + 1) * 14).toByte() }
            voice.ingestPcm(18_000, bars)
            for (frame in 0 until 24) {
                assertTrue(voice.step(390f, 844f, 3f, 0, 1f / 120f))
            }
            assertEquals(17, voice.instanceCount)
            assertFalse(voice.isStatic)
        }

        // Empty valid `"SLAB"` header wire check (64 B) + 0x0 visible InputAirlock rejection
        val rawSlab = ByteBuffer.allocate(64).order(ByteOrder.LITTLE_ENDIAN).apply {
            putInt(0, CoalesceUi3dNative.SLAB_MAGIC)
            putInt(4, CoalesceUi3dNative.SLAB_VERSION)
        }.array()
        assertTrue(CoalesceUi3dNative.verifySlabBytes(rawSlab))

        val zeroVisibleAirlock = ByteBuffer.allocate(64).order(ByteOrder.LITTLE_ENDIAN).apply {
            putInt(0, CoalesceUi3dNative.SLAB_MAGIC)
            putInt(4, CoalesceUi3dNative.SLAB_VERSION)
            putInt(20, 1) // has_input_airlock = 1
            putInt(56, CoalesceUi3dNative.AIRLOCK_VISIBLE) // 0x0 visible rect must fail
        }.array()
        assertFalse(CoalesceUi3dNative.verifySlabBytes(zeroVisibleAirlock))

        rawSlab[0] = 0
        assertFalse(CoalesceUi3dNative.verifySlabBytes(rawSlab))
    }
}
