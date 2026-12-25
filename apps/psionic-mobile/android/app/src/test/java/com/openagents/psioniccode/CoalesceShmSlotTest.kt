package com.openagents.psioniccode

import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

class CoalesceShmSlotTest {
    @Before
    fun setUp() {
        PmcNativeBridge.clearShmSlots()
    }

    @After
    fun tearDown() {
        PmcNativeBridge.clearShmSlots()
    }

    @Test
    fun cshmDirectByteBufferFloat32RoundTripAnd409StaleGenerationFence() {
        assertTrue(PmcNativeBridge.coalesceAdmitRpc("gpu.surface.set"))
        assertTrue(PmcNativeBridge.coalesceAdmitRpc("pair.openNative"))
        assertFalse(PmcNativeBridge.coalesceAdmitRpc("shell.exec"))
        assertEquals("oa.coalesce.edge-decoder.v1", CoalesceEdgeNative.schemaId())
        assertTrue(CoalesceEdgeNative.admitPackSize(2L * 1024 * 1024, 512L * 1024))
        assertEquals("oa.coalesce.ui3d-demo.v1", CoalesceUi3dNative.schemaId())

        assertEquals(400, PmcNativeBridge.coalesceAdmitShmPath("../bad", 1L, 1L))
        assertEquals(404, PmcNativeBridge.coalesceAdmitShmPath("voice.vad", 0L, 0L))

        val floatsIn = floatArrayOf(1.5f, -3.25f, 8.75f, 16.0f, -0.125f, 42.5f)
        val gen1 = PmcNativeBridge.putShmFloat32Slot("psionic.embed.0", floatsIn)
        assertEquals(1L, gen1)

        val read1 = PmcNativeBridge.readShmSlot("psionic.embed.0", expectedGen = 1L, includeHeader = false)
        assertEquals(200, read1.status)
        assertEquals(1L, read1.activeGen)
        assertEquals(3, read1.dtype)
        assertEquals(floatsIn.size, read1.dim0)
        assertArrayEquals(floatsIn, read1.toFloatArrayLittleEndian(), 0.0f)

        // Framed 32-byte CSHM header + payload verification via #authority cshm_verify_header
        val framed1 = PmcNativeBridge.readShmSlot("psionic.embed.0", expectedGen = 1L, includeHeader = true)
        assertEquals(200, framed1.status)
        val framedBytes = framed1.copyPayloadBytes()
        assertEquals(32 + floatsIn.size * 4, framedBytes.size)
        assertEquals('C'.code.toByte(), framedBytes[0])
        assertEquals('S'.code.toByte(), framedBytes[1])
        assertEquals('H'.code.toByte(), framedBytes[2])
        assertEquals('M'.code.toByte(), framedBytes[3])
        assertNotNull(PmcNativeBridge.verifyShmFrame(framedBytes))

        val corrupted = framedBytes.copyOf()
        corrupted[36] = (corrupted[36].toInt() xor 0xFF).toByte()
        assertNull(PmcNativeBridge.verifyShmFrame(corrupted))

        // Bump slot to gen=2 -> expectedGen=1 must return HTTP 409 Conflict
        val floatsNext = floatArrayOf(10f, 20f, 30f, 40f)
        val gen2 = PmcNativeBridge.putShmFloat32Slot("psionic.embed.0", floatsNext)
        assertEquals(2L, gen2)

        val stale = PmcNativeBridge.readShmSlot("psionic.embed.0", expectedGen = 1L, includeHeader = false)
        assertEquals(409, stale.status)
        assertEquals(2L, stale.activeGen)

        val fresh = PmcNativeBridge.readShmSlot("psionic.embed.0", expectedGen = 2L, includeHeader = false)
        assertEquals(200, fresh.status)
        assertArrayEquals(floatsNext, fresh.toFloatArrayLittleEndian(), 0.0f)
    }

    @Test
    fun gpuSurfaceAndNativePairDelegationPreserveSeamContract() {
        val compositor = CoalesceGpuCompositor()
        val res = compositor.configure(
            CoalesceGpuCompositor.SurfaceConfig(
                surfaceId = "graph-underlay",
                scene = "psionic-pair",
                visible = true,
                intensity = 0.8f,
                reducedMotion = false,
                accentRgb = floatArrayOf(0.42f, 0.76f, 0.85f),
                x = 12.0,
                y = 24.0,
                width = 360.0,
                height = 240.0,
                clipX = 12.0,
                clipY = 24.0,
                clipW = 360.0,
                clipH = 240.0,
                dpr = 3.0
            )
        )
        assertTrue(res.optBoolean("ok"))
        assertEquals("none", res.optString("gpuBackend"))
        assertEquals("graph-underlay", res.optString("surfaceId"))
        assertEquals(360.0, compositor.lastConfig?.clipW ?: 0.0, 0.0)
    }
}
