package com.openagents.psioniccode

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class ZealotMobileHwPolicyTest {
    private val zq8Sha = "a7674c0e1f7d33844ad6161131f23ac942355454107e077626edfc9f8b1e7a88"
    private val cfgSha = "d107f35b29475356832634fd1cdbdf15d8b87b8e5651f41fa04a96189da6c484"
    private val zbpeSha = "ada48017a9beaa5f03a521d2d35fb98757dd5f2d67aa332298a3398312244e99"
    private val zq8Bytes = 95_171_520L
    private val cfgBytes = 604L
    private val zbpeBytes = 129_944L

    @Test
    fun jvmFallbackEnforces256MiBReserveThermalRefusalAndGpuGateState() {
        try {
            PmcNativeBridge.zealotSetThermalState(0)
            PmcNativeBridge.zealotNotifyForegroundResume()
            assertTrue(PmcNativeBridge.zealotGpuGateOpen())

            val countBefore = PmcNativeBridge.zealotBgDrainCount()
            val waited = PmcNativeBridge.zealotNotifyBackgroundDrain(150.0)
            assertTrue(waited in 0L..150L)
            assertFalse(PmcNativeBridge.zealotGpuGateOpen())
            assertEquals(countBefore + 1L, PmcNativeBridge.zealotBgDrainCount())

            PmcNativeBridge.zealotNotifyForegroundResume()
            assertTrue(PmcNativeBridge.zealotGpuGateOpen())

            // 600 MiB avail -> 45% = 270 MiB < 256 MiB mandatory reserve + 32 MiB dirty -> must refuse in BOTH JvmCoreFallback and zealotLoad!
            assertFalse(
                PmcNativeBridge.jvmFallbackAdmitJetsamHeadroom(
                    availBytes = 600L * 1024L * 1024L,
                    plannedDirtyBytes = 32L * 1024L * 1024L,
                    minReserveBytes = 134_217_728L
                )
            )
            try {
                PmcNativeBridge.zealotLoad(
                    modelDir = "/tmp/unused",
                    zq8Sha = zq8Sha,
                    zq8Bytes = zq8Bytes,
                    cfgSha = cfgSha,
                    cfgBytes = cfgBytes,
                    zbpeSha = zbpeSha,
                    zbpeBytes = zbpeBytes,
                    availJetsamBytes = 600L * 1024L * 1024L,
                    preferredBackend = 2
                )
                fail("Expected 600 MiB avail (< 256 MiB reserve + 32 MiB dirty under 45% cap) zealotLoad to throw")
            } catch (_: IllegalStateException) {
                // Expected refusal from #authority mhp_admit_model_load / JvmCoreFallback
            }

            // Thermal >= 2 (serious) must refuse zealotLoad in BOTH native and JvmCoreFallback even with 4 GiB headroom
            PmcNativeBridge.zealotSetThermalState(2)
            assertEquals(2, PmcNativeBridge.zealotGetThermalState())
            try {
                PmcNativeBridge.zealotLoad(
                    modelDir = "/tmp/unused",
                    zq8Sha = zq8Sha,
                    zq8Bytes = zq8Bytes,
                    cfgSha = cfgSha,
                    cfgBytes = cfgBytes,
                    zbpeSha = zbpeSha,
                    zbpeBytes = zbpeBytes,
                    availJetsamBytes = 4L * 1024L * 1024L * 1024L,
                    preferredBackend = 2
                )
                fail("Expected thermal=2 zealotLoad to throw")
            } catch (expected: IllegalStateException) {
                assertTrue(expected.message.orEmpty().contains("thermal", ignoreCase = true))
            }

            PmcNativeBridge.jvmFallbackSetThermalState(2)
            try {
                PmcNativeBridge.jvmFallbackZealotLoad(
                    zq8Sha = zq8Sha,
                    zq8Bytes = zq8Bytes,
                    cfgSha = cfgSha,
                    cfgBytes = cfgBytes,
                    zbpeSha = zbpeSha,
                    zbpeBytes = zbpeBytes,
                    availJetsamBytes = 4L * 1024L * 1024L * 1024L,
                    preferredBackend = 2
                )
                fail("Expected JvmCoreFallback thermal=2 zealotLoad to throw")
            } catch (expected: IllegalStateException) {
                assertTrue(expected.message.orEmpty().contains("Thermal", ignoreCase = true))
            }
        } finally {
            PmcNativeBridge.zealotSetThermalState(0)
            PmcNativeBridge.jvmFallbackSetThermalState(0)
            PmcNativeBridge.zealotNotifyForegroundResume()
        }
    }
}
