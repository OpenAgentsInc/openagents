package com.openagents.psioniccode

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * Verifies Android JNI wiring against the EXACT same compiled `#authority`
 * `runtime/local/mobile/zeratul-local-loop.coax` C11 library used on iOS (`#15167`):
 *   - Closed 17-entry tool registry, masks, schemas, and FNV-1a-64 hashing
 *   - 12-round multi-tool coding turn with large 2.4 KB tool payloads
 *   - Hard `<= 4,096`-token (`<= 12,288`-byte) micro-context ceiling & zero `<tool_response>`
 *   - FIFO Evidence Ring eviction (`count == 8`, `evicted == 4`) and relevance+LRU file eviction
 *   - Bit-identical round plans & compiled Stage A/B/C micro-contexts vs iOS `ZeratulPureGpuTests`
 */
class ZeratulLocalLoopParityTest {

    @Test
    fun androidJniLinksCompiledCoaxZeratulLocalLoopAndMatchesIosBitForBitAcross12Rounds() {
        assertTrue(
            "Expected libpsionic_mobile_core host JNI library to load compiled zeratul_local_loop.c",
            PmcNativeBridge.nativeLoaded
        )

        // 1. Canonical 17-entry closed tool registry parity
        assertEquals(17, PmcNativeBridge.zllToolCount())
        assertEquals("ANSWER", PmcNativeBridge.zllToolName(0))
        assertEquals("repo_map", PmcNativeBridge.zllToolName(1))
        assertEquals("read", PmcNativeBridge.zllToolName(5))
        assertEquals("web_fetch", PmcNativeBridge.zllToolName(16))
        assertEquals(5, PmcNativeBridge.zllToolIdFromName("read"))
        assertEquals(-1, PmcNativeBridge.zllToolIdFromName("repo_peek"))
        assertTrue(PmcNativeBridge.zllToolAcceptsRepoPath(5))
        assertFalse(PmcNativeBridge.zllToolAcceptsRepoPath(14))
        assertEquals(0x1FFFE, PmcNativeBridge.zllAllowedToolMask(true))
        assertEquals(0x1F3F8, PmcNativeBridge.zllAllowedToolMask(false))
        assertTrue(PmcNativeBridge.zllToolSchemaJson(5).contains("\"additionalProperties\":false"))
        assertEquals(0xAF63DC4C8601EC8CuL.toLong(), PmcNativeBridge.zllFnv1a64("a"))

        // 2. Run canonical 12-round multi-tool coding turn through EdgeDecoderHost.openZeratulLocalLoopSession()
        val tmpRoot = java.nio.file.Files.createTempDirectory("psionic-zll-parity-").toFile()
        try {
            val edgeHost = EdgeDecoderHost(noBackupRootDir = tmpRoot)
            val goal = "Inspect OARP1 workspace, locate router bug, patch file, and verify clean diff"
            val repoCtx = "Repo: OpenAgentsInc/openagents@bd0834a (1600 files, CoW 0M 0A 0D)"
            val repeatChunk = "payload_line_0123456789abcdef\n".repeat(80)

            var appendOnlyRawBytes = goal.toByteArray(Charsets.UTF_8).size + repoCtx.toByteArray(Charsets.UTF_8).size
            val transcriptTrace = StringBuilder()
            var lastStageA = ""
            var lastStageB = ""
            val stageC: String
            val verifyDigest: String
            val finalStats: PmcNativeBridge.ZllWmStats

            edgeHost.openZeratulLocalLoopSession().use { sess ->
                assertEquals(1, sess.upsertFileSlot("runtime/local/mobile/zeratul-local-loop.coax", 1, 90, 30_000, "zll_compile_micro_context"))
                assertEquals(1, sess.upsertFileSlot("apps/psionic-mobile/ios/Sources/ZeratulLocalDaemonHost.swift", 450, 620, 28_000, "runBundledZeratul3TierAgentLoop"))
                assertEquals(1, sess.upsertFileSlot("apps/psionic-mobile/android/app/src/main/java/com/openagents/psioniccode/PmcNativeBridge.kt", 1, 80, 25_000, "nativeZllWmCompilePrompt"))
                assertEquals(1, sess.upsertFileSlot("AGENTS.md", 1, 40, 20_000, "Cross-Platform Stack Law"))

                var estPromptTok = 300
                for (r in 0 until 12) {
                    assertEquals(1, sess.setGoal(goal, repoCtx, r, 12))
                    val plan = sess.planRound(
                        roundIdx = r,
                        maxRounds = 12,
                        maxCtx = 4096,
                        promptEstTokens = estPromptTok,
                        hasRepoPack = true,
                        s1RouteClass = if (r % 3 == 0) 2 else 0,
                        s1ActionId = PmcNativeBridge.ZLL_TOOL_ANSWER,
                        s1ActionConfQ15 = 0
                    )
                    if (r == 11) {
                        assertEquals(PmcNativeBridge.ZLL_MODE_FORCE_ANSWER, plan.mode)
                        assertEquals(0, plan.allowedToolMask)
                    } else {
                        assertEquals(PmcNativeBridge.ZLL_MODE_SELECT_ACTION, plan.mode)
                        assertEquals(0x1FFFE, plan.allowedToolMask)
                    }

                    val compileMask = if (plan.allowedToolMask != 0) plan.allowedToolMask else 0x1FFFE
                    val stageA = sess.compilePrompt(
                        stage = PmcNativeBridge.ZLL_STAGE_SELECT_ACTION,
                        allowedMask = compileMask,
                        maxPromptBytes = PmcNativeBridge.ZLL_WM_MAX_PROMPT_BYTES
                    )
                    val toolId = 1 + (r % 15)
                    val stageB = sess.compilePrompt(
                        stage = PmcNativeBridge.ZLL_STAGE_TOOL_ARGS,
                        allowedMask = compileMask,
                        targetToolId = toolId,
                        maxPromptBytes = PmcNativeBridge.ZLL_WM_MAX_PROMPT_BYTES
                    )

                    val aBytes = stageA.toByteArray(Charsets.UTF_8).size
                    val bBytes = stageB.toByteArray(Charsets.UTF_8).size
                    assertTrue("Stage A exceeded 12,288B at round $r: $aBytes", aBytes in 256..PmcNativeBridge.ZLL_WM_MAX_PROMPT_BYTES)
                    assertTrue("Stage B exceeded 12,288B at round $r: $bBytes", bBytes in 256..PmcNativeBridge.ZLL_WM_MAX_PROMPT_BYTES)
                    assertTrue(PmcNativeBridge.zllWmEstimateTokens(aBytes) <= PmcNativeBridge.ZLL_WM_MAX_PROMPT_TOKENS)
                    assertTrue(PmcNativeBridge.zllWmEstimateTokens(bBytes) <= PmcNativeBridge.ZLL_WM_MAX_PROMPT_TOKENS)
                    assertFalse("Stage A must never contain <tool_response>", stageA.contains("<tool_response>"))
                    assertFalse("Stage B must never contain <tool_response>", stageB.contains("<tool_response>"))
                    assertTrue(stageA.endsWith("<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n"))

                    val admit = if (plan.mode == PmcNativeBridge.ZLL_MODE_FORCE_ANSWER) {
                        PmcNativeBridge.ZLL_ADMIT_OK
                    } else {
                        sess.admitToolCall(toolId, "{\"round\":$r}", plan.allowedToolMask)
                    }
                    assertEquals(PmcNativeBridge.ZLL_ADMIT_OK, admit)

                    val ok = (r % 5) != 4
                    assertFalse(sess.recordToolOutcome(toolId, ok))
                    val rawPayload = "round=$r tool=$toolId $repeatChunk"
                    appendOnlyRawBytes += "<|im_start|>user\n<tool_response>\n$rawPayload\n</tool_response><|im_end|>\n".toByteArray(Charsets.UTF_8).size
                    val ringCount = sess.recordToolDigest(toolId, r, ok, "tool_$r", rawPayload)
                    assertEquals(minOf(r + 1, 8), ringCount)

                    estPromptTok = minOf(PmcNativeBridge.zllWmEstimateTokens(aBytes), 2048)
                    val aHash = java.lang.Long.toUnsignedString(PmcNativeBridge.zllFnv1a64(stageA), 16)
                    val bHash = java.lang.Long.toUnsignedString(PmcNativeBridge.zllFnv1a64(stageB), 16)
                    transcriptTrace.append("$r:${plan.mode}:${plan.allowedToolMask}:${plan.maxGenTokens}:$admit:$aHash:$bHash\n")
                    lastStageA = stageA
                    lastStageB = stageB
                }

                stageC = sess.compilePrompt(
                    stage = PmcNativeBridge.ZLL_STAGE_FORCE_ANSWER,
                    maxPromptBytes = PmcNativeBridge.ZLL_WM_MAX_PROMPT_BYTES
                )
                verifyDigest = sess.compilePrompt(
                    stage = PmcNativeBridge.ZLL_STAGE_VERIFY_DIGEST,
                    maxPromptBytes = 2560
                )
                finalStats = sess.stats()
            }

            // 3. Verify bounded ring stats, zero <tool_response>, and token savings vs append-only baseline
            assertEquals(4, finalStats.fileCount)
            assertEquals(0, finalStats.fileEvicted)
            assertEquals(8, finalStats.evidenceCount)
            assertEquals(4, finalStats.evidenceEvicted)

            val cBytes = stageC.toByteArray(Charsets.UTF_8).size
            val cTokens = PmcNativeBridge.zllWmEstimateTokens(cBytes)
            val baselineTokens = PmcNativeBridge.zllWmEstimateTokens(appendOnlyRawBytes)
            assertTrue("Stage C must stay <= 12,288B (got $cBytes)", cBytes in 512..PmcNativeBridge.ZLL_WM_MAX_PROMPT_BYTES)
            assertTrue("Stage C must stay <= 4,096 tok (got $cTokens)", cTokens <= PmcNativeBridge.ZLL_WM_MAX_PROMPT_TOKENS)
            assertFalse("Stage C must never contain <tool_response>", stageC.contains("<tool_response>"))
            assertTrue("Append-only baseline should overflow 4,096 tok (got $baselineTokens)", baselineTokens > 9000)
            assertTrue("Working Memory must cut tokens >60% vs append-only ($cTokens vs $baselineTokens)", cTokens * 100 < baselineTokens * 40)
            assertTrue("Verify digest must include newest round tool_11", verifyDigest.contains("[tool_11 ok]:"))

            // 4. Cross-platform bit-identical FNV-1a-64 checksums (pinned identically in iOS ZeratulPureGpuTests.swift!)
            val traceHash = java.lang.Long.toUnsignedString(PmcNativeBridge.zllFnv1a64(transcriptTrace.toString()), 16)
            val stageCHash = java.lang.Long.toUnsignedString(PmcNativeBridge.zllFnv1a64(stageC), 16)
            val verifyHash = java.lang.Long.toUnsignedString(PmcNativeBridge.zllFnv1a64(verifyDigest), 16)
            assertFalse(lastStageA.isEmpty())
            assertFalse(lastStageB.isEmpty())
            assertEquals("10ed0b88e2382dc8", traceHash)
            assertEquals("1a63256c511dea1b", stageCHash)
            assertEquals("354bda852eb86829", verifyHash)
            println("ZLL_PARITY_RECEIPT trace=$traceHash stageC=$stageCHash verify=$verifyHash cTok=$cTokens baseTok=$baselineTokens")
        } finally {
            tmpRoot.deleteRecursively()
        }
    }
}
