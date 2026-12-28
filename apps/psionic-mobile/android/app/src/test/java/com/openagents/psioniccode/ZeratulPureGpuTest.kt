package com.openagents.psioniccode

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ZeratulPureGpuTest {
    @Test
    fun verifiesCoerceUiModeFenwick1000TurnsKeyboardSpringAndApprovalBroker() {
        assertEquals(0, CoalesceUi3dNative.zeratulCoerceUiMode(0))
        assertEquals(0, CoalesceUi3dNative.zeratulCoerceUiMode(1))
        assertEquals(0, CoalesceUi3dNative.zeratulCoerceUiMode(99))

        assertTrue(CoalesceUi3dNative.zeratulIsExploratoryTool(CoalesceUi3dNative.ZTOOL_READ))
        assertTrue(CoalesceUi3dNative.zeratulIsExploratoryTool(CoalesceUi3dNative.ZTOOL_BASH))
        assertFalse(CoalesceUi3dNative.zeratulIsExploratoryTool(CoalesceUi3dNative.ZTOOL_EDIT))
        assertTrue(
            CoalesceUi3dNative.zeratulShouldCoalesceBurst(
                CoalesceUi3dNative.ZTURN_TOOL_BURST,
                CoalesceUi3dNative.ZTOOL_GREP
            )
        )

        // Keyboard spring strictly preserves user tail-follow intent
        assertTrue(
            CoalesceUi3dNative.zeratulScrollFollowNext(
                true, false, CoalesceUi3dNative.SCROLL_EVT_KEYBOARD_SPRING
            )
        )
        assertFalse(
            CoalesceUi3dNative.zeratulScrollFollowNext(
                false, true, CoalesceUi3dNative.SCROLL_EVT_KEYBOARD_SPRING
            )
        )

        CoalesceUi3dNative.ZeratulSession(reducedMotion = false).use { z ->
            for (i in 0 until 1000) {
                z.upsertTurn(
                    index0Based = i,
                    kind = if (i % 2 == 0) CoalesceUi3dNative.ZTURN_USER else CoalesceUi3dNative.ZTURN_ASSISTANT,
                    expanded = false,
                    baseHeightPx = 56,
                    explicitHeightPx = 66L,
                    activeCount = 1000
                )
            }
            assertEquals(66_000L, z.fenwickTotalHeightPx())
            val mid = z.fenwickFirstVisible(33_000L)
            assertTrue(mid in 495..505)

            // SingleWinnerApprovalBroker race exclusivity
            z.approvalInit(0, 777L, 1200)
            assertTrue(z.approvalSettle(0, 777L, CoalesceUi3dNative.ZAPPROVAL_ALLOWED, 10L))
            assertFalse(z.approvalSettle(0, 777L, CoalesceUi3dNative.ZAPPROVAL_DENIED, 11L))

            // setRangeText dictation cursor insertion + -1 guard + 1-tap Undo
            z.setDraft("Hello world")
            assertEquals(-1, z.applyDictationRange(99, 99, "overflow", 500L))
            assertEquals("Hello world", z.getDraft())
            z.applyDictationRange(6, 11, "Zeratul", 1_000L)
            assertEquals("Hello Zeratul", z.getDraft())
            assertTrue(z.hasDictationUndo(4_000L))
            assertTrue(z.undoDictation(4_000L))
            assertEquals("Hello world", z.getDraft())
            assertFalse(z.hasDictationUndo(4_001L))

            // Bottom-anchored scroll_target_top with keyboard inset
            assertEquals(
                4760L,
                CoalesceUi3dNative.zeratulScrollTargetTop(
                    isFollowingTail = true,
                    currentTopPx = 4400L,
                    viewportHPx = 600L,
                    keyboardInsetPx = 300L,
                    nextTotalHPx = 5060L
                )
            )

            // Zero-JSON pmc_voice feed + slab step
            z.ingestVoicePcm(4096, ByteArray(16) { 128.toByte() }, CoalesceUi3dNative.ZVOICE_LISTENING, true)
            assertTrue(z.voiceRmsLevel > 0.1f)
            assertTrue(
                z.syncStateAndStep(
                    isStreaming = true,
                    isFollowingTail = true,
                    menuOpen = false,
                    composerFocused = true,
                    composerLines = 2,
                    scrollTopPx = 65_200L,
                    keyboardInsetPt = 280f,
                    gymOpen = false,
                    gymStage = 4,
                    gymProgressPct = 100,
                    vw = 412f,
                    vh = 915f,
                    dpr = 3f,
                    topIn = 12f,
                    botIn = 12f,
                    dtRaw = 1f / 120f
                )
            )
            assertEquals(CoalesceUi3dNative.SLAB_MAGIC, z.headerBuf.getInt(0))
            assertTrue(z.hasInputAirlock)
            assertTrue(z.instanceCount > 0)
        }
    }

    @Test
    fun verifiesSharedGfmMarkdownTableParsingAlignmentAndColumnSizing() {
        val md = """
            **psionic-mobile — Build 33 (v0.7.0)**

            | Check | Status | Count |
            |:------|:------:|------:|
            | TypeScript | Clean (`tsc --noEmit` exit 0) | 0 |
            | Tests | 27 files \| 122 tests — all passing | 122 |
            | Latest commit | `6e3bc89072` — OARP1 repo pack | 1 |

            Status: Green.
        """.trimIndent()

        val blocks = PureGpuMarkdownTable.parseBlocks(md)
        val tableBlock = blocks.filterIsInstance<PureGpuMarkdownTable.MarkdownBlock.Table>().firstOrNull()
        assertTrue(tableBlock != null)
        val tbl = tableBlock!!.table
        assertEquals(listOf("Check", "Status", "Count"), tbl.headers)
        assertEquals(
            listOf(
                PureGpuMarkdownTable.Align.LEFT,
                PureGpuMarkdownTable.Align.CENTER,
                PureGpuMarkdownTable.Align.RIGHT
            ),
            tbl.alignments
        )
        assertEquals(3, tbl.rows.size)
        assertEquals("27 files | 122 tests — all passing", tbl.rows[1][1])

        val spans = PureGpuMarkdownTable.parseInlineSpans("Clean (`tsc --noEmit` exit 0)")
        assertEquals(3, spans.size)
        assertTrue(spans[1].isCode)
        assertEquals("tsc --noEmit", spans[1].text)

        val widths = PureGpuMarkdownTable.computeColumnWidths(
            naturalWidths = floatArrayOf(110f, 480f, 68f),
            minWordWidths = floatArrayOf(96f, 110f, 60f),
            tableWidth = 360f
        )
        assertEquals(3, widths.size)
        assertTrue(kotlin.math.abs(widths.sum() - 360f) < 1.5f)
        assertTrue(widths[1] > widths[0] && widths[1] > widths[2])
        assertEquals(0f, PureGpuMarkdownTable.alignmentOffset(PureGpuMarkdownTable.Align.LEFT, 100f, 40f), 0.01f)
        assertEquals(30f, PureGpuMarkdownTable.alignmentOffset(PureGpuMarkdownTable.Align.CENTER, 100f, 40f), 0.01f)
        assertEquals(60f, PureGpuMarkdownTable.alignmentOffset(PureGpuMarkdownTable.Align.RIGHT, 100f, 40f), 0.01f)
    }

    @Test
    fun verifiesZeroSplashMobilePerfBenchReceiptAndComposerReadyInvariants() {
        val receipt = PureGpuMobilePerfBench.runCoaxSessionPerfBench()
        assertEquals("psionic.perf-receipt.v1", receipt.schema)
        assertEquals("mobile", receipt.surface)
        assertTrue(receipt.ok)
        assertEquals("chat", receipt.initialScreen)
        assertEquals("zeratul", receipt.uiMode)
        assertEquals("bypassPermissions", receipt.permissionMode)
        assertFalse(receipt.webViewMounted)
        assertEquals(1.0, receipt.initialRevealAnim, 0.001)
        assertTrue(receipt.initialComposerFocused)
        assertTrue(receipt.composerReadyOnFirstFrame)
        assertEquals(0, receipt.loadingIndicatorsVisible)
        assertTrue(receipt.firstKeystrokeVerified)
        assertTrue(receipt.typingBurstVerified)
        assertTrue("expected 0 < ttffMs < 200.0, got ${receipt.ttffMs}", receipt.ttffMs > 0.0 && receipt.ttffMs < 200.0)
        assertTrue("expected 0 < ttftMs < 200.0, got ${receipt.ttftMs}", receipt.ttftMs > 0.0 && receipt.ttftMs < 200.0)
        assertTrue("expected coaxSessionInitMs < 10.0, got ${receipt.phasesMs["coaxSessionInitMs"]}", (receipt.phasesMs["coaxSessionInitMs"] ?: 999.0) < 10.0)
        assertTrue(receipt.keystrokeToPixelP95Ms <= 8.33)
        assertTrue(receipt.frameCpuP95Ms <= 3.0)

        val json = receipt.toJsonString()
        assertTrue(json.contains("\"schema\": \"psionic.perf-receipt.v1\""))
        assertTrue(json.contains("\"surface\": \"mobile\""))
        assertTrue(json.contains("\"loadingIndicatorsVisible\": 0"))
        assertTrue(json.contains("\"permissionMode\": \"bypassPermissions\""))
    }
}
