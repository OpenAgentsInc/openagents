package com.openagents.psioniccode

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class VoiceWavesV2ToV4UnitTest {
    @Test
    fun vocabularySanitizationStripsNewlinesNullsCommentsEnforcesCapsAndClearsEmpty() {
        val oversized = "a".repeat(70_000)
        val tsv = PsionicVoiceHost.buildSanitizedVocabularyTsv(
            customLines = listOf("#comment line", "Coax\tcokes\n#injected\r\n"),
            repoTerms = listOf(
                "\n#sneakyComment",
                "Psionic\tsionic\u0000\nbar",
                "$oversized\t$oversized"
            )
        )
        val lines = tsv.split("\n").filter { it.isNotEmpty() }
        assertEquals(3, lines.size)
        assertFalse(tsv.contains("#sneakyComment"))
        assertFalse(tsv.contains("\r"))
        assertFalse(tsv.contains("\u0000"))
        assertTrue(tsv.toByteArray(Charsets.UTF_8).size <= 65_536)
        for (line in lines) {
            val cols = line.split("\t")
            assertTrue("term length <= 64", cols[0].length <= 64)
            assertFalse("term must not start with #", cols[0].startsWith("#"))
            if (cols.size > 1) {
                assertTrue("sounds length <= 192", cols[1].length <= 192)
            }
        }

        // Empty list produces empty TSV string so native voiceSetVocabularyTsv("") clears stale vocab
        val cleared = PsionicVoiceHost.buildSanitizedVocabularyTsv(emptyList(), emptyList())
        assertEquals("", cleared)
    }

    @Test
    fun voiceCallReplyGuardBlocksLateSseAfterBargeIn() {
        assertTrue(shouldApplyVoiceCallReply(voiceCallOpen = true, awaitingReply = true))
        assertFalse(shouldApplyVoiceCallReply(voiceCallOpen = true, awaitingReply = false))
        assertFalse(shouldApplyVoiceCallReply(voiceCallOpen = false, awaitingReply = true))
        assertFalse(shouldApplyVoiceCallReply(voiceCallOpen = false, awaitingReply = false))
    }
}
