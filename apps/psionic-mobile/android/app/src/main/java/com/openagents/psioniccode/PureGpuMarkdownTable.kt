package com.openagents.psioniccode

import android.graphics.Color
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow

/**
 * Canonical Shared Pure-GPU GFM Markdown Table Core (Android mirror of
 * `packages/ui/native/PureGpuMarkdownTableCore.swift`).
 *
 * Uses identical GFM row/separator parsing, inline `code`/`**bold**` spans,
 * content-proportional column width sizing, alignment math, and Darklit v2 tokens
 * as macOS Desktop (Workbench + Minimal Chat) and iOS Pure-GPU.
 */
object PureGpuMarkdownTable {
    enum class Align { LEFT, CENTER, RIGHT }

    data class InlineSpan(
        val text: String,
        val isCode: Boolean,
        val isBold: Boolean
    )

    data class ParsedTable(
        val headers: List<String>,
        val alignments: List<Align>,
        val rows: List<List<String>>,
        val consumedLineCount: Int
    )

    sealed class MarkdownBlock {
        data class ProseLine(val text: String, val isHeading: Boolean, val isBullet: Boolean) : MarkdownBlock()
        data class CodeLine(val text: String) : MarkdownBlock()
        data class Table(val table: ParsedTable) : MarkdownBlock()
    }

    /** Canonical Darklit v2 table colors matching `PureGpuTableTheme` on macOS & iOS. */
    object Theme {
        val outerBoxFill: Int = Color.argb(245, 5, 5, 6)
        val outerBoxBorder: Int = Color.argb(72, 107, 115, 133)
        val headerBandFill: Int = Color.argb(235, 19, 20, 23)
        val zebraRowFill: Int = Color.argb(6, 255, 255, 255)
        val headerDividerFill: Int = Color.argb(51, 184, 199, 219)
        val rowDividerFill: Int = Color.argb(19, 255, 255, 255)
        val colDividerFill: Int = Color.argb(19, 255, 255, 255)
        val codePillFill: Int = Color.argb(240, 18, 19, 22)
        val codePillBorder: Int = Color.argb(61, 140, 158, 184)
        const val outerRadiusPt: Float = 9f
        const val headerRadiusPt: Float = 8f
        const val codePillRadiusPt: Float = 5f
    }

    fun splitRow(rawLine: String): List<String>? {
        val trimmed = rawLine.trim()
        if (!trimmed.contains('|')) return null
        var body = trimmed
        if (body.startsWith("|")) body = body.substring(1)
        if (body.endsWith("|") && !body.endsWith("\\|")) {
            body = body.substring(0, body.length - 1)
        }
        val cells = mutableListOf<String>()
        val cur = StringBuilder()
        var inCode = false
        var escaped = false
        for (ch in body) {
            if (escaped) {
                cur.append(ch)
                escaped = false
                continue
            }
            if (ch == '\\') {
                escaped = true
                continue
            }
            if (ch == '`') {
                inCode = !inCode
                cur.append(ch)
                continue
            }
            if (ch == '|' && !inCode) {
                cells.add(cur.toString().trim())
                cur.setLength(0)
                continue
            }
            cur.append(ch)
        }
        if (escaped) cur.append('\\')
        cells.add(cur.toString().trim())
        return if (cells.size >= 2) cells else null
    }

    fun parseAlignments(rawLine: String): List<Align>? {
        val cells = splitRow(rawLine) ?: return null
        if (cells.isEmpty()) return null
        val aligns = ArrayList<Align>(cells.size)
        for (cell in cells) {
            val s = cell.trim()
            if (s.isEmpty()) return null
            val leftColon = s.startsWith(":")
            val rightColon = s.endsWith(":")
            var core = s
            if (leftColon) core = core.substring(1)
            if (rightColon && core.isNotEmpty()) core = core.substring(0, core.length - 1)
            if (core.isEmpty() || !core.all { it == '-' }) return null
            aligns.add(
                when {
                    leftColon && rightColon -> Align.CENTER
                    rightColon -> Align.RIGHT
                    else -> Align.LEFT
                }
            )
        }
        return aligns
    }

    fun parseTable(lines: List<String>, startIndex: Int): ParsedTable? {
        if (startIndex + 1 >= lines.size) return null
        val headerCells = splitRow(lines[startIndex]) ?: return null
        val rawAligns = parseAlignments(lines[startIndex + 1]) ?: return null

        val colCount = max(headerCells.size, rawAligns.size)
        val normAligns = List(colCount) { c -> if (c < rawAligns.size) rawAligns[c] else Align.LEFT }
        val normHeaders = List(colCount) { c -> if (c < headerCells.size) headerCells[c] else "" }

        val rows = mutableListOf<List<String>>()
        var rIdx = startIndex + 2
        while (rIdx < lines.size) {
            val rTrim = lines[rIdx].trim()
            if (rTrim.isEmpty() || rTrim.startsWith("```") || !rTrim.contains('|')) break
            val cells = splitRow(lines[rIdx]) ?: break
            val normRow = List(colCount) { c ->
                when {
                    c >= cells.size -> ""
                    c == colCount - 1 && cells.size > colCount -> cells.subList(c, cells.size).joinToString(" | ")
                    else -> cells[c]
                }
            }
            rows.add(normRow)
            rIdx += 1
        }
        return ParsedTable(
            headers = normHeaders,
            alignments = normAligns,
            rows = rows,
            consumedLineCount = rIdx - startIndex
        )
    }

    fun parseInlineSpans(line: String): List<InlineSpan> {
        val out = mutableListOf<InlineSpan>()
        val n = line.length
        var i = 0
        val buf = StringBuilder()
        var inCode = false
        var inBold = false

        fun flush() {
            if (buf.isNotEmpty()) {
                out.add(InlineSpan(buf.toString(), inCode, inBold))
                buf.setLength(0)
            }
        }

        while (i < n) {
            val ch = line[i]
            if (ch == '`') {
                flush()
                inCode = !inCode
                i += 1
                continue
            }
            if (!inCode && i + 1 < n && ch == '*' && line[i + 1] == '*') {
                flush()
                if (inBold) {
                    inBold = false
                    i += 2
                    continue
                }
                var hasClose = false
                var j = i + 2
                while (j + 1 < n) {
                    if (line[j] == '`') break
                    if (line[j] == '*' && line[j + 1] == '*') {
                        hasClose = true
                        break
                    }
                    j += 1
                }
                if (hasClose) {
                    inBold = true
                    i += 2
                    continue
                }
            }
            buf.append(ch)
            i += 1
        }
        flush()
        return out
    }

    fun parseBlocks(raw: String): List<MarkdownBlock> {
        if (raw.isEmpty()) return emptyList()
        val lines = raw.split('\n')
        val out = mutableListOf<MarkdownBlock>()
        var inFence = false
        var li = 0
        var justClosedTable = false
        while (li < lines.size) {
            val rawLine = lines[li]
            val trimmed = rawLine.trim()
            if (trimmed.startsWith("```")) {
                justClosedTable = false
                inFence = !inFence
                li += 1
                continue
            }
            if (!inFence) {
                val tbl = parseTable(lines, li)
                if (tbl != null) {
                    out.add(MarkdownBlock.Table(tbl))
                    li += tbl.consumedLineCount
                    justClosedTable = true
                    continue
                }
            }
            if (justClosedTable && trimmed.isEmpty()) {
                li += 1
                continue
            }
            justClosedTable = false
            if (inFence) {
                out.add(MarkdownBlock.CodeLine(rawLine))
            } else {
                when {
                    trimmed.startsWith("### ") -> out.add(MarkdownBlock.ProseLine(trimmed.substring(4), isHeading = true, isBullet = false))
                    trimmed.startsWith("## ") -> out.add(MarkdownBlock.ProseLine(trimmed.substring(3), isHeading = true, isBullet = false))
                    trimmed.startsWith("# ") -> out.add(MarkdownBlock.ProseLine(trimmed.substring(2), isHeading = true, isBullet = false))
                    trimmed.startsWith("- ") || trimmed.startsWith("* ") -> out.add(MarkdownBlock.ProseLine("• " + trimmed.substring(2), isHeading = false, isBullet = true))
                    else -> out.add(MarkdownBlock.ProseLine(rawLine, isHeading = false, isBullet = false))
                }
            }
            li += 1
        }
        return out
    }

    fun computeColumnWidths(
        naturalWidths: FloatArray,
        minWordWidths: FloatArray,
        tableWidth: Float
    ): FloatArray {
        val colCount = naturalWidths.size
        if (colCount == 0) return FloatArray(0)
        val safeTableW = max(tableWidth, colCount * 32f)
        val natW = FloatArray(colCount)
        val minW = FloatArray(colCount)
        for (c in 0 until colCount) {
            val floorCandidate = if (c < minWordWidths.size) minWordWidths[c] else 48f
            minW[c] = max(48f, min(floorCandidate, safeTableW * 0.42f))
            natW[c] = max(max(48f, naturalWidths[c]), minW[c])
        }

        val colW = FloatArray(colCount) { safeTableW / colCount }
        val totalNat = natW.sum()
        if (totalNat <= safeTableW) {
            val extra = safeTableW - totalNat
            val weights = FloatArray(colCount) { c -> max(natW[c] - 24f, 12f).toDouble().pow(1.35).toFloat() }
            val wSum = max(weights.sum(), 1f)
            for (c in 0 until colCount) {
                colW[c] = natW[c] + extra * (weights[c] / wSum)
            }
            return colW
        }

        val compactCap = min(168f, safeTableW * 0.34f)
        val minFlexColW = min(72f, safeTableW / colCount)
        val fixed = BooleanArray(colCount)
        var fixedSum = 0f
        var flexCount = colCount
        for (c in 0 until colCount) {
            if (natW[c] <= compactCap && flexCount > 1) {
                val candidateRem = safeTableW - (fixedSum + natW[c])
                if (candidateRem >= (flexCount - 1) * minFlexColW) {
                    fixed[c] = true
                    fixedSum += natW[c]
                    flexCount -= 1
                }
            }
        }

        val remW = max(safeTableW - fixedSum, max(flexCount, 1) * 48f)
        var flexNatSum = 0f
        for (c in 0 until colCount) if (!fixed[c]) flexNatSum += natW[c]
        flexNatSum = max(flexNatSum, 1f)
        for (c in 0 until colCount) {
            colW[c] = if (fixed[c]) natW[c] else max(minW[c], remW * (natW[c] / flexNatSum))
        }

        val sumW = colW.sum()
        if (sumW > safeTableW + 0.5f) {
            val excess = sumW - safeTableW
            var slackSum = 0f
            for (c in 0 until colCount) if (!fixed[c]) slackSum += max(0f, colW[c] - minW[c])
            if (slackSum >= excess && slackSum > 0.5f) {
                for (c in 0 until colCount) {
                    if (!fixed[c]) {
                        val slack = max(0f, colW[c] - minW[c])
                        colW[c] -= excess * (slack / slackSum)
                    }
                }
            } else if (sumW > 1f) {
                val scale = safeTableW / sumW
                for (c in 0 until colCount) colW[c] *= scale
            }
        } else if (sumW < safeTableW - 0.5f && sumW > 1f) {
            val scale = safeTableW / sumW
            for (c in 0 until colCount) colW[c] *= scale
        }
        return colW
    }

    fun alignmentOffset(align: Align, innerWidth: Float, lineWidth: Float): Float = when (align) {
        Align.LEFT -> 0f
        Align.CENTER -> max(0f, (innerWidth - lineWidth) * 0.5f)
        Align.RIGHT -> max(0f, innerWidth - lineWidth)
    }

    /** Wraps plain text into lines that fit within `maxWidthPt`, preserving clean word boundaries. */
    fun wrapText(text: String, maxWidthPt: Float, measureWidth: (String) -> Float): List<String> {
        if (text.isEmpty()) return listOf("")
        if (measureWidth(text) <= maxWidthPt) return listOf(text)
        val out = mutableListOf<String>()
        val words = text.split(' ')
        var cur = ""
        for (w in words) {
            val cand = if (cur.isEmpty()) w else "$cur $w"
            if (cur.isNotEmpty() && measureWidth(cand) > maxWidthPt) {
                out.add(cur)
                cur = w
            } else {
                cur = cand
            }
        }
        if (cur.isNotEmpty()) out.add(cur)
        return if (out.isEmpty()) listOf("") else out
    }
}
