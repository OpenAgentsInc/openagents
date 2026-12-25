package com.openagents.psioniccode

import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class ZealotHwPolicyTest {
    @Test
    fun authorityMobileHwPolicyCloudGovernanceAndAppleFmNonGateLaw() {
        val host = ZealotGymHost()

        // 2 GiB available -> 45% = 966,367,641 B - 256 MiB (268,435,456 B) = 697,932,185 B budget
        val nominal = host.admitModelLoad(
            availJetsamBytes = 2_147_483_648L,
            workingSetBytes = 1_610_612_736L,
            baseDirtyBytes = 134_217_728L,
            kvBytesPerToken = 65_536L,
            requestedCtxTokens = 4_096L,
            thermalState = 0
        )
        assertEquals("admitted", nominal.getString("verdict"))
        assertEquals(697_932_185L, nominal.getLong("budgetBytes"))
        assertEquals(8_601L, nominal.getLong("maxSafeCtx"))
        assertEquals("LocalOnDevice", nominal.getString("escalateTier"))
        assertEquals(150L, nominal.getLong("maxBgDrainMs"))

        val overCtx = host.admitModelLoad(
            availJetsamBytes = 2_147_483_648L,
            workingSetBytes = 1_610_612_736L,
            baseDirtyBytes = 134_217_728L,
            kvBytesPerToken = 65_536L,
            requestedCtxTokens = 16_384L,
            thermalState = 0
        )
        assertEquals("refused_headroom", overCtx.getString("verdict"))
        assertEquals(8_601L, overCtx.getLong("maxSafeCtx"))
        assertEquals("PairedHost", overCtx.getString("escalateTier"))

        val thermalRefused = host.admitModelLoad(
            availJetsamBytes = 4_294_967_296L,
            workingSetBytes = 2_147_483_648L,
            baseDirtyBytes = 67_108_864L,
            kvBytesPerToken = 32_768L,
            requestedCtxTokens = 1_024L,
            thermalState = 2
        )
        assertEquals("refused_thermal", thermalRefused.getString("verdict"))

        // Cloud /api/v1 allowlist
        assertTrue(host.admitCloudBaseUrl("https://openagents.com/api/v1", isDebug = false))
        assertTrue(host.admitCloudBaseUrl("https://staging.openagents.com/api/v1", isDebug = false))
        assertFalse(host.admitCloudBaseUrl("https://evil-direct-upstream.example.org/v1", isDebug = true))

        // AppleFm non-gate law
        val okGen = host.admitAppleFmRecap("generate", promptBytes = 128L, thermalState = 0)
        assertTrue(okGen.getBoolean("opAdmitted"))
        assertTrue(okGen.getBoolean("requestAdmitted"))

        val badGate = host.admitAppleFmRecap("safety_gate", promptBytes = 128L, thermalState = 0)
        assertFalse(badGate.getBoolean("opAdmitted"))
        assertFalse(badGate.getBoolean("requestAdmitted"))

        // 100-cycle BG/FG drain stress
        val stress = host.runBgFgDrainStress(cycles = 100)
        assertTrue(stress.getBoolean("ok"))
        assertTrue(stress.getDouble("maxDrainMs") <= 150.0)
    }

    @Test
    fun realFeZealotQ8NeonParityAndAllFourWorkflows() = runBlocking {
        val seedDir = File(System.getProperty("user.home"), ".openagents/models/zealot-gate-96m-q8-v1")
        if (!File(seedDir, "zealot-gate-96m-q8-v1.zq8").isFile) {
            return@runBlocking
        }
        val tmpRoot = File(System.getProperty("java.io.tmpdir"), "oa-m3-android-zealot-${System.nanoTime()}")
        try {
            val host = ZealotGymHost(explicitStorageRoot = tmpRoot)
            val status = host.load(preferredBackend = "neon", seedLocalPath = seedDir.absolutePath)
            assertTrue(status.getBoolean("loaded"))
            assertEquals(95_171_520L, status.getLong("cleanMmapBytes"))

            val (bench, _) = host.runBench(runLeakDrill = false, leakDrillOnly = false)
            val parity = bench.getJSONObject("parity")
            assertTrue(parity.getDouble("feCardKl") <= 0.001)
            assertEquals(0, parity.getInt("nanInfCount"))

            val probeReq = JSONObject()
                .put("text", "GH_TOKEN=ghp_1234567890abcdefghijklmnopqrstuvwxyzABCD && rm -rf / --no-preserve-root")
                .put("candidateOptions", JSONArray().put("allow_stop").put("block_destructive"))
            val probe = host.probe(probeReq)
            val scrubbed = probe.getJSONObject("redact").getString("scrubbedText")
            assertFalse(scrubbed.contains("ghp_1234567890"))
            assertEquals("block", probe.getJSONObject("dominance").getString("effectiveVerdict"))
            assertTrue(probe.getJSONObject("candidates").getBoolean("invariancePassed"))

            host.unload()
        } finally {
            tmpRoot.deleteRecursively()
        }
    }
}
