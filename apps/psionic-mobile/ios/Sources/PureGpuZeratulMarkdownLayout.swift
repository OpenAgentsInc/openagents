import Foundation
import Metal
import UIKit

// MARK: - Word-Wrap, GFM Table, Thinking & Diff Layout into Pixel-Locked Glyph Atlas

extension PureGpuZeratulViewController {
    static func extractCommandFromRawArgs(_ rawArgs: String?) -> String? {
        guard let rawArgs, let d = rawArgs.data(using: .utf8),
              let obj = try? JSONSerialization.jsonObject(with: d) as? [String: Any]
        else { return nil }
        for key in ["command", "cmd", "path", "file_path", "pattern", "query"] {
            if let s = (obj[key] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !s.isEmpty {
                return s
            }
        }
        return nil
    }

    static func formatToolSummary(name: String, summary: String) -> String {
        var s = summary
            .replacingOccurrences(of: "\r\n", with: " ")
            .replacingOccurrences(of: "\n", with: " ")
            .replacingOccurrences(of: "\t", with: " ")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        while s.contains("  ") {
            s = s.replacingOccurrences(of: "  ", with: " ")
        }
        let lowerName = name.lowercased()
        if lowerName == "bash" || lowerName == "shell" || lowerName == "exec" {
            for _ in 0..<3 {
                if s.hasPrefix("cd "), let r = s.range(of: " && ") {
                    s = String(s[r.upperBound...]).trimmingCharacters(in: .whitespaces)
                } else if s.hasPrefix("cd "), let r = s.range(of: "; ") {
                    s = String(s[r.upperBound...]).trimmingCharacters(in: .whitespaces)
                } else {
                    break
                }
            }
        }
        if let homeRange = s.range(of: #"/Users/[^/\s]+/"#, options: .regularExpression) {
            s = s.replacingCharacters(in: homeRange, with: "~/")
        }
        s = s.replacingOccurrences(of: "~/work/openagents/", with: "")
        return s
    }

    static func parseInlineMarkdownSpans(_ line: String) -> [(text: String, isCode: Bool, isBold: Bool)] {
        PureGpuMarkdownTableCore.parseInlineSpans(line).map { ($0.text, $0.isCode, $0.isBold) }
    }

    static func parseMarkdownTableCells(_ line: String) -> [String] {
        PureGpuMarkdownTableCore.splitRow(line) ?? [line.trimmingCharacters(in: .whitespaces)]
    }

    static func parseMarkdownTableSeparator(_ line: String, expectedCols: Int) -> [Int]? {
        guard let aligns = PureGpuMarkdownTableCore.parseAlignments(line),
              aligns.count >= 2,
              aligns.count == expectedCols
        else { return nil }
        return aligns.map(\.rawValue)
    }

    static func measureRichLineWidth(
        _ text: String,
        atlas: Cui3dGlyphAtlas,
        defaultBold: Bool
    ) -> Float {
        let spans = parseInlineMarkdownSpans(text)
        var w: Float = 0
        for span in spans {
            let style: Cui3dGlyphAtlas.Style = span.isCode ? .monoStat : ((span.isBold || defaultBold) ? .sansBold : .sansBody)
            let cjkExtra: Float = Float(span.text.unicodeScalars.filter { $0.value > 0x24F }.count) * 14.5
            w += atlas.measureWidth(span.text, style: style) + cjkExtra
            if span.isCode && !span.text.trimmingCharacters(in: .whitespaces).isEmpty {
                let words = span.text.split(separator: " ", omittingEmptySubsequences: true).count
                w += Float(words) * 7.0
            }
        }
        return w
    }

    func ensureLayout(_ node: inout TranscriptNode, cardW: Float) {
        guard let atlas else { return }
        let usable = max(cardW - 28, 120)
        let isCollapsible = (node.kind == .thinking || node.kind == .tool || node.kind == .diff)
        let collapsedH: Float = (node.kind == .thinking) ? 38 : 40
        let wantBody = node.expanded || node.streaming || node.expandAnim > 0.01

        let needsRelayout = abs(node.layoutWidth - usable) >= 0.5
            || node.layoutTextLen != node.text.count
            || node.layoutExpanded != wantBody
            || node.layoutStreaming != node.streaming

        if !needsRelayout {
            if isCollapsible {
                let t = max(0, min(1, node.expandAnim))
                node.height = collapsedH + t * max(0, node.expandedHeight - collapsedH)
            } else if node.kind == .assistant {
                node.height = node.expandedHeight + max(0, node.infoExpandAnim) * 34.0
            } else {
                node.height = node.expandedHeight
            }
            return
        }
        node.layoutWidth = usable
        node.layoutTextLen = node.text.count
        node.layoutExpanded = wantBody
        node.layoutStreaming = node.streaming
        node.placed.removeAll(keepingCapacity: true)
        node.codePills.removeAll(keepingCapacity: true)
        node.tableSlabs.removeAll(keepingCapacity: true)
        let now = CACurrentMediaTime()

        if node.kind == .thinking {
            if !wantBody {
                node.expandedHeight = collapsedH
                node.height = collapsedH
                return
            }
            let clean = node.text.trimmingCharacters(in: .whitespacesAndNewlines)
            if clean.isEmpty {
                node.expandedHeight = 42
                let t = max(0, min(1, node.expandAnim))
                node.height = collapsedH + t * max(0, node.expandedHeight - collapsedH)
                return
            }
            let lineH: Float = 16.5
            let leftX: Float = 22
            let maxLineW: Float = max(100, cardW - leftX - 14)
            var wrappedLines: [String] = []
            let spaceW = atlas.measureWidth(" ", style: .sansSmall)
            for rawLine in clean.split(separator: "\n", omittingEmptySubsequences: false) {
                let words = String(rawLine).split(separator: " ", omittingEmptySubsequences: false)
                var current = ""
                var currentW: Float = 0
                for wSub in words {
                    let word = String(wSub)
                    let ww = atlas.measureWidth(word, style: .sansSmall)
                    if !current.isEmpty && currentW + spaceW + ww > maxLineW {
                        wrappedLines.append(current)
                        current = word
                        currentW = ww
                    } else if current.isEmpty {
                        current = word
                        currentW = ww
                    } else {
                        current += " " + word
                        currentW += spaceW + ww
                    }
                }
                wrappedLines.append(current)
            }
            let maxLines = node.streaming ? 8 : 48
            let visibleLines: ArraySlice<String> = wrappedLines.count > maxLines
                ? wrappedLines.suffix(maxLines)
                : wrappedLines[...]
            var y: Float = 46
            let glyphCol = node.streaming ? cIce : cMuted
            let arr = node.streaming ? now : (node.firstSeenAt - 1)
            for line in visibleLines {
                var x = leftX
                for sc in line.unicodeScalars {
                    let e = atlas.entry(for: sc, style: .sansSmall)
                    let adv = (e.sizePt.x <= 0 && sc.value > 0x24F) ? Float(14.5) : e.advancePt
                    if x + adv > leftX + maxLineW + 4 { break }
                    node.placed.append(PlacedGlyph(scalar: sc, style: .sansSmall, color: glyphCol, x: x, y: y, isCode: false, arrivedAt: arr))
                    x += adv
                }
                y += lineH
            }
            node.expandedHeight = max(56, y + 8)
            let t = max(0, min(1, node.expandAnim))
            node.height = collapsedH + t * max(0, node.expandedHeight - collapsedH)
            return
        }

        if node.kind == .tool {
            let baseH: Float = node.burstCount > 1 ? 42 : 38
            var fullH: Float = baseH
            if wantBody && (node.burstCount > 1 || !node.toolOutput.isEmpty || !node.text.isEmpty) {
                var y: Float = 52
                let lineH: Float = 15.0
                if node.burstCount > 1 {
                    for step in node.burstSteps.prefix(8) {
                        var x: Float = 16
                        for sc in step.unicodeScalars {
                            let e = atlas.entry(for: sc, style: .monoStat)
                            if x + e.advancePt > cardW - 16 { break }
                            node.placed.append(PlacedGlyph(scalar: sc, style: .monoStat, color: cIce, x: x, y: y, isCode: true, arrivedAt: now - 1))
                            x += e.advancePt
                        }
                        y += lineH
                    }
                    if !node.burstSteps.isEmpty { y += 4 }
                } else {
                    let isBash = (node.toolName.lowercased() == "bash" || node.toolName.lowercased() == "shell")
                    let fullCmd = Self.formatToolSummary(name: node.toolName, summary: node.text)
                    if isBash && !fullCmd.isEmpty {
                        let cmdText = "$ " + fullCmd
                        var x: Float = 16
                        for sc in cmdText.unicodeScalars {
                            let e = atlas.entry(for: sc, style: .monoStat)
                            if x + e.advancePt > cardW - 16 {
                                x = 24; y += lineH
                                if y > 52 + lineH * 3 { break }
                            }
                            node.placed.append(PlacedGlyph(scalar: sc, style: .monoStat, color: cIce, x: x, y: y, isCode: true, arrivedAt: now - 1))
                            x += e.advancePt
                        }
                        y += lineH + 6
                    }
                }
                if !node.toolOutput.isEmpty {
                    for line in node.toolOutput.split(separator: "\n", omittingEmptySubsequences: false).prefix(10) {
                        var x: Float = 16
                        for sc in line.unicodeScalars {
                            let e = atlas.entry(for: sc, style: .monoStat)
                            if x + e.advancePt > cardW - 16 { break }
                            node.placed.append(PlacedGlyph(scalar: sc, style: .monoStat, color: cMuted, x: x, y: y, isCode: true, arrivedAt: now - 1))
                            x += e.advancePt
                        }
                        y += lineH
                    }
                }
                fullH = max(baseH + 16, y + 10)
            }
            node.expandedHeight = fullH
            let t = max(0, min(1, node.expandAnim))
            node.height = baseH + t * max(0, fullH - baseH)
            return
        }

        if node.kind == .diff {
            var y: Float = 54
            let lineH: Float = 15.5
            let allLines = node.text.split(separator: "\n", omittingEmptySubsequences: false)
            let previewLines = min(allLines.count, 5)
            let baseDiffH: Float = max(56, 54 + Float(previewLines) * lineH + 12)
            let maxLines = wantBody ? 14 : 5
            let rawLines = allLines.prefix(maxLines)
            for raw in rawLines {
                let ln = String(raw)
                let col: SIMD4<Float> = ln.hasPrefix("+") ? cOk : (ln.hasPrefix("-") ? cAlert : cMuted)
                var x: Float = 18
                for sc in ln.unicodeScalars {
                    let e = atlas.entry(for: sc, style: .monoStat)
                    if x + e.advancePt > cardW - 18 { break }
                    node.placed.append(PlacedGlyph(scalar: sc, style: .monoStat, color: col, x: x, y: y, isCode: true, arrivedAt: now - 1))
                    x += e.advancePt
                }
                y += lineH
            }
            node.expandedHeight = max(baseDiffH, y + 12)
            let t = max(0, min(1, node.expandAnim))
            node.height = baseDiffH + t * max(0, node.expandedHeight - baseDiffH)
            return
        }

        if node.kind == .error {
            var x: Float = 14
            var y: Float = 44
            for word in node.text.split(separator: " ", omittingEmptySubsequences: false) {
                let s = String(word)
                let w = atlas.measureWidth(s, style: .sansSmall)
                if x > 14 && x + w > 14 + usable { x = 14; y += 17 }
                for sc in s.unicodeScalars {
                    let e = atlas.entry(for: sc, style: .sansSmall)
                    node.placed.append(PlacedGlyph(scalar: sc, style: .sansSmall, color: cInk, x: x, y: y, isCode: false, arrivedAt: now - 1))
                    x += e.advancePt
                }
                x += atlas.measureWidth(" ", style: .sansSmall)
            }
            node.height = y + 50
            return
        }

        var x: Float = 14
        var y: Float = node.kind == .user ? 24 : 30
        let lineH: Float = 20.5
        let textArr = node.streaming ? now : node.firstSeenAt
        let cBold = SIMD4<Float>(1.00, 1.00, 1.00, 1.00)
        let lines = node.text.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
        var inFence = false
        var lineIdx = 0

        func layoutWrappedRichText(
            _ text: String,
            leftX: Float,
            startBaselineY: Float,
            maxW: Float,
            lineStep: Float,
            forceHeading: Bool,
            defaultBold: Bool,
            defaultColor: SIMD4<Float>
        ) -> Float {
            var cx = leftX
            var cy = startBaselineY
            let maxRight = leftX + maxW
            let spans = Self.parseInlineMarkdownSpans(text)
            for span in spans {
                let isCode = span.isCode
                let isBold = span.isBold || forceHeading || defaultBold
                let style: Cui3dGlyphAtlas.Style = isCode ? .monoStat : (isBold ? .sansBold : .sansBody)
                let col = isCode ? cAccent : (forceHeading ? cIce : (isBold ? (defaultColor == cIce ? cIce : cBold) : defaultColor))
                let parts = span.text.split(separator: " ", omittingEmptySubsequences: false)
                for (wi, part) in parts.enumerated() {
                    let word = String(part)
                    let cjkExtraW: Float = Float(word.unicodeScalars.filter { $0.value > 0x24F }.count) * 14.5
                    let ww = atlas.measureWidth(word, style: style) + cjkExtraW
                    let pad: Float = isCode ? 3.5 : 0
                    if !word.isEmpty && cx > leftX && (cx + ww + pad * 2) > maxRight {
                        cx = leftX; cy += lineStep
                    }
                    if isCode && !word.isEmpty {
                        if (ww + pad * 2) <= maxW {
                            node.codePills.append(CodeSpan(rect: SIMD4<Float>(cx, cy - 12.0, ww + pad * 2, 16.0), arrivedAt: textArr))
                            cx += pad
                            for sc in word.unicodeScalars {
                                let e = atlas.entry(for: sc, style: style)
                                let adv = (e.sizePt.x <= 0 && sc.value > 0x24F) ? Float(14.5) : e.advancePt
                                node.placed.append(PlacedGlyph(scalar: sc, style: style, color: col, x: cx, y: cy, isCode: true, arrivedAt: textArr))
                                cx += adv
                            }
                            cx += pad
                        } else {
                            var segStart = cx
                            var segW: Float = 0
                            for sc in word.unicodeScalars {
                                let e = atlas.entry(for: sc, style: style)
                                let adv = (e.sizePt.x <= 0 && sc.value > 0x24F) ? Float(14.5) : e.advancePt
                                if cx > leftX && (cx + adv + pad * 2) > maxRight {
                                    if segW > 0 {
                                        node.codePills.append(CodeSpan(rect: SIMD4<Float>(segStart, cy - 12.0, segW + pad * 2, 16.0), arrivedAt: textArr))
                                    }
                                    cx = leftX; cy += lineStep
                                    segStart = cx; segW = 0
                                }
                                if segW == 0 { cx += pad }
                                node.placed.append(PlacedGlyph(scalar: sc, style: style, color: col, x: cx, y: cy, isCode: true, arrivedAt: textArr))
                                cx += adv
                                segW += adv
                            }
                            if segW > 0 {
                                node.codePills.append(CodeSpan(rect: SIMD4<Float>(segStart, cy - 12.0, segW + pad * 2, 16.0), arrivedAt: textArr))
                                cx += pad
                            }
                        }
                    } else if !word.isEmpty {
                        if ww <= maxW {
                            for sc in word.unicodeScalars {
                                let e = atlas.entry(for: sc, style: style)
                                let adv = (e.sizePt.x <= 0 && sc.value > 0x24F) ? Float(14.5) : e.advancePt
                                node.placed.append(PlacedGlyph(scalar: sc, style: style, color: col, x: cx, y: cy, isCode: false, arrivedAt: textArr))
                                cx += adv
                            }
                        } else {
                            for sc in word.unicodeScalars {
                                let e = atlas.entry(for: sc, style: style)
                                let adv = (e.sizePt.x <= 0 && sc.value > 0x24F) ? Float(14.5) : e.advancePt
                                if cx > leftX && (cx + adv) > maxRight {
                                    cx = leftX; cy += lineStep
                                }
                                node.placed.append(PlacedGlyph(scalar: sc, style: style, color: col, x: cx, y: cy, isCode: false, arrivedAt: textArr))
                                cx += adv
                            }
                        }
                    }
                    if wi + 1 < parts.count {
                        let spW = atlas.measureWidth(" ", style: style)
                        if cx > leftX && (cx + spW) <= maxRight {
                            cx += spW
                        } else if cx > leftX {
                            cx = leftX; cy += lineStep
                        }
                    }
                }
            }
            return cy + lineStep
        }

        while lineIdx < lines.count {
            let line = lines[lineIdx]
            if line.trimmingCharacters(in: .whitespaces).hasPrefix("```") {
                inFence.toggle()
                if x > 14 { x = 14; y += lineH }
                lineIdx += 1
                continue
            }
            if inFence {
                x = 18
                for sc in line.unicodeScalars {
                    let e = atlas.entry(for: sc, style: .monoStat)
                    if x + e.advancePt > 14 + usable {
                        x = 18; y += 15.5
                    }
                    node.placed.append(PlacedGlyph(scalar: sc, style: .monoStat, color: cIce, x: x, y: y, isCode: true, arrivedAt: textArr))
                    x += e.advancePt
                }
                y += 15.5
                x = 14
                lineIdx += 1
                continue
            }

            if node.kind == .assistant,
               let parsedTable = PureGpuMarkdownTableCore.parseTable(lines: lines, startIndex: lineIdx)
            {
                let headerCells = parsedTable.headers
                let alignments = parsedTable.alignments
                let bodyRows = parsedTable.rows
                let colCount = headerCells.count

                let padX: Float = 8
                let tblW = usable
                var natW = Array(repeating: Float(0), count: colCount)
                var minWordW = Array(repeating: Float(48), count: colCount)
                let maxWordFloor = min(Float(164), tblW * 0.28)
                func scanCell(_ text: String, col: Int, defaultBold: Bool) {
                    natW[col] = max(natW[col], Self.measureRichLineWidth(text, atlas: atlas, defaultBold: defaultBold) + padX * 2)
                    for span in PureGpuMarkdownTableCore.parseInlineSpans(text) {
                        let style: Cui3dGlyphAtlas.Style = span.isCode ? .monoStat : ((span.isBold || defaultBold) ? .sansBold : .sansBody)
                        for part in span.text.split(separator: " ", omittingEmptySubsequences: true) {
                            let ww = atlas.measureWidth(String(part), style: style) + (span.isCode ? 7.0 : 0.0) + padX * 2
                            if ww <= maxWordFloor {
                                minWordW[col] = max(minWordW[col], ww)
                            }
                        }
                    }
                }
                for c in 0..<colCount {
                    scanCell(headerCells[c], col: c, defaultBold: true)
                }
                for row in bodyRows {
                    for c in 0..<colCount {
                        scanCell(row[c], col: c, defaultBold: false)
                    }
                }
                let colW = PureGpuMarkdownTableCore.computeColumnWidths(
                    naturalWidths: natW,
                    minWordWidths: minWordW,
                    tableWidth: tblW
                )

                var colX = Array(repeating: Float(0), count: colCount)
                var accX: Float = 14
                for c in 0..<colCount {
                    colX[c] = accX
                    accX += colW[c]
                }

                let tblTop = y - 12.5
                var rowY = tblTop
                let tblLineH: Float = 18.0
                let rowPadTop: Float = 7
                let rowPadBot: Float = 6

                let hdrStartY = rowY
                var hdrEndY = hdrStartY + 18
                for c in 0..<colCount {
                    let innerW = max(colW[c] - padX * 2, 24)
                    let cellW = Self.measureRichLineWidth(headerCells[c], atlas: atlas, defaultBold: true)
                    let align = c < alignments.count ? alignments[c] : .left
                    let alignDx = cellW <= innerW ? PureGpuMarkdownTableCore.alignmentOffset(align: align, innerWidth: innerW, lineWidth: cellW) : 0
                    let nextY = layoutWrappedRichText(
                        headerCells[c],
                        leftX: colX[c] + padX + alignDx,
                        startBaselineY: hdrStartY + rowPadTop + 11.5,
                        maxW: innerW,
                        lineStep: tblLineH,
                        forceHeading: false,
                        defaultBold: true,
                        defaultColor: cIce
                    )
                    hdrEndY = max(hdrEndY, nextY - tblLineH + 4.5 + rowPadBot)
                }
                let hdrH = max(30, hdrEndY - hdrStartY)
                node.tableSlabs.append(TableSlab(
                    rect: SIMD4<Float>(15, hdrStartY + 1, tblW - 2, hdrH - 1),
                    fill: PureGpuTableTheme.headerBandFill,
                    accent: cAccent, radius: PureGpuTableTheme.headerBandRadius, border: 0, arrivedAt: textArr
                ))
                node.tableSlabs.append(TableSlab(
                    rect: SIMD4<Float>(15, hdrStartY + hdrH - 1, tblW - 2, 1),
                    fill: PureGpuTableTheme.headerDividerFill,
                    accent: cAccent, radius: 0, border: 0, arrivedAt: textArr
                ))
                rowY = hdrStartY + hdrH

                for (ri, row) in bodyRows.enumerated() {
                    let rStart = rowY
                    var rEnd = rStart + 18
                    for c in 0..<colCount {
                        let innerW = max(colW[c] - padX * 2, 24)
                        let cellW = Self.measureRichLineWidth(row[c], atlas: atlas, defaultBold: false)
                        let align = c < alignments.count ? alignments[c] : .left
                        let alignDx = cellW <= innerW ? PureGpuMarkdownTableCore.alignmentOffset(align: align, innerWidth: innerW, lineWidth: cellW) : 0
                        let nextY = layoutWrappedRichText(
                            row[c],
                            leftX: colX[c] + padX + alignDx,
                            startBaselineY: rStart + rowPadTop + 11.5,
                            maxW: innerW,
                            lineStep: tblLineH,
                            forceHeading: false,
                            defaultBold: false,
                            defaultColor: cInk
                        )
                        rEnd = max(rEnd, nextY - tblLineH + 4.5 + rowPadBot)
                    }
                    let rH = max(28, rEnd - rStart)
                    if ri % 2 == 1 {
                        node.tableSlabs.append(TableSlab(
                            rect: SIMD4<Float>(15, rStart, tblW - 2, rH - (ri + 1 == bodyRows.count ? 1 : 0)),
                            fill: PureGpuTableTheme.zebraRowFill,
                            accent: cAccent, radius: (ri + 1 == bodyRows.count ? 5 : 0), border: 0, arrivedAt: textArr
                        ))
                    }
                    if ri + 1 < bodyRows.count {
                        node.tableSlabs.append(TableSlab(
                            rect: SIMD4<Float>(15, rStart + rH - 0.75, tblW - 2, 0.75),
                            fill: PureGpuTableTheme.rowDividerFill,
                            accent: cAccent, radius: 0, border: 0, arrivedAt: textArr
                        ))
                    }
                    rowY = rStart + rH
                }

                let tblH = rowY - tblTop
                node.tableSlabs.insert(TableSlab(
                    rect: SIMD4<Float>(14, tblTop, tblW, tblH),
                    fill: PureGpuTableTheme.outerBoxFill,
                    accent: PureGpuTableTheme.outerBoxAccent,
                    radius: PureGpuTableTheme.outerBoxRadius,
                    border: PureGpuTableTheme.outerBoxBorder,
                    arrivedAt: textArr
                ), at: 0)
                for c in 1..<colCount {
                    node.tableSlabs.append(TableSlab(
                        rect: SIMD4<Float>(colX[c], tblTop + 1, 0.75, max(0, tblH - 2)),
                        fill: PureGpuTableTheme.colDividerFill,
                        accent: cAccent, radius: 0, border: 0, arrivedAt: textArr
                    ))
                }

                x = 14
                y = tblTop + tblH + 22
                lineIdx += parsedTable.consumedLineCount
                continue
            }

            var renderLine = line
            var forceHeading = false
            var lineIndent: Float = 14
            let trimmedLead = renderLine.trimmingCharacters(in: .whitespaces)
            if trimmedLead.hasPrefix("### ") || trimmedLead.hasPrefix("## ") || trimmedLead.hasPrefix("# ") {
                if let sp = trimmedLead.firstIndex(of: " ") {
                    renderLine = String(trimmedLead[trimmedLead.index(after: sp)...])
                    forceHeading = true
                }
            } else if trimmedLead.hasPrefix("- ") || trimmedLead.hasPrefix("* ") {
                let bulletPrefix = "• "
                let bw = atlas.measureWidth(bulletPrefix, style: .sansBold)
                var bx: Float = 18
                for sc in bulletPrefix.unicodeScalars {
                    let e = atlas.entry(for: sc, style: .sansBold)
                    node.placed.append(PlacedGlyph(scalar: sc, style: .sansBold, color: cAccent, x: bx, y: y, isCode: false, arrivedAt: textArr))
                    bx += e.advancePt
                }
                lineIndent = 18 + bw
                x = lineIndent
                renderLine = String(trimmedLead.dropFirst(2))
            }

            y = layoutWrappedRichText(
                renderLine,
                leftX: lineIndent,
                startBaselineY: y,
                maxW: max(14 + usable - lineIndent, 40),
                lineStep: lineH,
                forceHeading: forceHeading,
                defaultBold: false,
                defaultColor: cInk
            )
            x = 14
            lineIdx += 1
        }
        node.expandedHeight = max(46, y + (node.kind == .assistant ? 14 : -2))
        if node.kind == .assistant {
            node.height = node.expandedHeight + max(0, node.infoExpandAnim) * 34.0
        } else {
            node.height = node.expandedHeight
        }
    }
}
