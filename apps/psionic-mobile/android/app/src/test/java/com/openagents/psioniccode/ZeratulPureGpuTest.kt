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
}
