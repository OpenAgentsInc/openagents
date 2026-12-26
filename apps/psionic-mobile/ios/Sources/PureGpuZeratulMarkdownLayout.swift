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
        var out: [(text: String, isCode: Bool, isBold: Bool)] = []
        let chars = Array(line)
        var i = 0
        var buf = ""
        var inCode = false
        var inBold = false

        func flush() {
            if !buf.isEmpty {
                out.append((buf, inCode, inBold))
                buf = ""
            }
        }

        while i < chars.count {
            if chars[i] == "`" {
                flush()
                inCode.toggle()
                i += 1
                continue
            }
            if !inCode && i + 1 < chars.count && chars[i] == "*" && chars[i + 1] == "*" {
                flush()
                if inBold {
                    inBold = false
                    i += 2
                    continue
                }
                var hasClose = false
                var j = i + 2
                while j + 1 < chars.count {
                    if chars[j] == "`" { break }
                    if chars[j] == "*" && chars[j + 1] == "*" {
                        hasClose = true
                        break
                    }
                    j += 1
                }
                if hasClose {
                    inBold = true
                    i += 2
                    continue
                }
            }
            buf.append(chars[i])
            i += 1
        }
        flush()
        return out
    }

    static func parseMarkdownTableCells(_ line: String) -> [String] {
        var s = line.trimmingCharacters(in: .whitespaces)
        if s.hasPrefix("|") { s.removeFirst() }
        if s.hasSuffix("|") && !s.hasSuffix("\\|") { s.removeLast() }
        var cells: [String] = []
        var buf = ""
        var inCode = false
        var escaped = false
        for ch in s {
            if escaped {
                buf.append(ch)
                escaped = false
                continue
            }
            if ch == "\\" {
                escaped = true
                continue
            }
            if ch == "`" {
                inCode.toggle()
                buf.append(ch)
                continue
            }
            if ch == "|" && !inCode {
                cells.append(buf.trimmingCharacters(in: .whitespaces))
                buf = ""
                continue
            }
            buf.append(ch)
        }
        cells.append(buf.trimmingCharacters(in: .whitespaces))
        return cells
    }

    static func parseMarkdownTableSeparator(_ line: String, expectedCols: Int) -> [Int]? {
        guard line.contains("|") else { return nil }
        let cells = parseMarkdownTableCells(line)
        guard cells.count >= 2, cells.count == expectedCols else { return nil }
        var aligns: [Int] = []
        for c in cells {
            let t = c.trimmingCharacters(in: .whitespaces)
            guard !t.isEmpty else { return nil }
            let leftColon = t.hasPrefix(":")
            let rightColon = t.hasSuffix(":")
            var core = t
            if leftColon { core.removeFirst() }
            if rightColon && !core.isEmpty { core.removeLast() }
            guard !core.isEmpty && core.allSatisfy({ $0 == "-" }) else { return nil }
            if leftColon && rightColon { aligns.append(1) }
            else if rightColon { aligns.append(2) }
            else { aligns.append(0) }
        }
        return aligns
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
               line.contains("|"),
               lineIdx + 1 < lines.count,
               case let headerCells = Self.parseMarkdownTableCells(line),
               headerCells.count >= 2,
               let _ = Self.parseMarkdownTableSeparator(lines[lineIdx + 1], expectedCols: headerCells.count)
            {
                let colCount = headerCells.count
                var bodyRows: [[String]] = []
                var scan = lineIdx + 2
                while scan < lines.count {
                    let rl = lines[scan]
                    let tr = rl.trimmingCharacters(in: .whitespaces)
                    if tr.isEmpty || !tr.contains("|") { break }
                    var cells = Self.parseMarkdownTableCells(rl)
                    while cells.count < colCount { cells.append("") }
                    if cells.count > colCount { cells = Array(cells.prefix(colCount)) }
                    bodyRows.append(cells)
                    scan += 1
                }

                let padX: Float = 8
                let tblW = usable
                var natW = Array(repeating: Float(0), count: colCount)
                for c in 0..<colCount {
                    natW[c] = max(natW[c], Self.measureRichLineWidth(headerCells[c], atlas: atlas, defaultBold: true) + padX * 2)
                }
                for row in bodyRows {
                    for c in 0..<colCount {
                        natW[c] = max(natW[c], Self.measureRichLineWidth(row[c], atlas: atlas, defaultBold: false) + padX * 2)
                    }
                }
                let sumNat = natW.reduce(0, +)
                var colW = Array(repeating: Float(0), count: colCount)
                if sumNat <= tblW {
                    let extra = (tblW - sumNat) / Float(colCount)
                    for c in 0..<colCount { colW[c] = natW[c] + extra }
                } else {
                    let minW = min(Float(64), tblW / Float(colCount))
                    let equalShare = tblW / Float(colCount)
                    var locked = Array(repeating: false, count: colCount)
                    var remW = tblW
                    for c in 0..<colCount {
                        let capW = min(equalShare * 0.92, tblW * 0.42)
                        if natW[c] <= capW {
                            colW[c] = max(minW, natW[c])
                            locked[c] = true
                            remW -= colW[c]
                        }
                    }
                    let openIdx = (0..<colCount).filter { !locked[$0] }
                    if openIdx.isEmpty {
                        let scale = tblW / max(colW.reduce(0, +), 1)
                        for c in 0..<colCount { colW[c] *= scale }
                    } else {
                        let openNatSum = openIdx.reduce(Float(0)) { $0 + max(natW[$1], minW) }
                        for c in openIdx {
                            let share = (max(natW[c], minW) / max(openNatSum, 1)) * remW
                            colW[c] = max(minW, share)
                        }
                        let totalNow = colW.reduce(0, +)
                        if totalNow > tblW {
                            let excess = totalNow - tblW
                            let wideSum = openIdx.reduce(Float(0)) { $0 + max(colW[$1] - minW, 0) }
                            if wideSum > 0 {
                                for c in openIdx {
                                    colW[c] -= excess * (max(colW[c] - minW, 0) / wideSum)
                                }
                            }
                        }
                    }
                }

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
                    let nextY = layoutWrappedRichText(
                        headerCells[c],
                        leftX: colX[c] + padX,
                        startBaselineY: hdrStartY + rowPadTop + 11.5,
                        maxW: max(colW[c] - padX * 2, 24),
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
                    fill: SIMD4<Float>(0.076, 0.080, 0.092, 0.92),
                    accent: cAccent, radius: 6, border: 0, arrivedAt: textArr
                ))
                node.tableSlabs.append(TableSlab(
                    rect: SIMD4<Float>(15, hdrStartY + hdrH - 1, tblW - 2, 1),
                    fill: SIMD4<Float>(0.72, 0.78, 0.86, 0.20),
                    accent: cAccent, radius: 0, border: 0, arrivedAt: textArr
                ))
                rowY = hdrStartY + hdrH

                for (ri, row) in bodyRows.enumerated() {
                    let rStart = rowY
                    var rEnd = rStart + 18
                    for c in 0..<colCount {
                        let nextY = layoutWrappedRichText(
                            row[c],
                            leftX: colX[c] + padX,
                            startBaselineY: rStart + rowPadTop + 11.5,
                            maxW: max(colW[c] - padX * 2, 24),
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
                            fill: SIMD4<Float>(1.0, 1.0, 1.0, 0.024),
                            accent: cAccent, radius: (ri + 1 == bodyRows.count ? 5 : 0), border: 0, arrivedAt: textArr
                        ))
                    }
                    if ri + 1 < bodyRows.count {
                        node.tableSlabs.append(TableSlab(
                            rect: SIMD4<Float>(15, rStart + rH - 0.75, tblW - 2, 0.75),
                            fill: SIMD4<Float>(1.0, 1.0, 1.0, 0.075),
                            accent: cAccent, radius: 0, border: 0, arrivedAt: textArr
                        ))
                    }
                    rowY = rStart + rH
                }

                let tblH = rowY - tblTop
                node.tableSlabs.insert(TableSlab(
                    rect: SIMD4<Float>(14, tblTop, tblW, tblH),
                    fill: SIMD4<Float>(0.018, 0.020, 0.024, 0.96),
                    accent: SIMD4<Float>(0.42, 0.45, 0.52, 1.0), radius: 8, border: 0.28, arrivedAt: textArr
                ), at: 0)
                for c in 1..<colCount {
                    node.tableSlabs.append(TableSlab(
                        rect: SIMD4<Float>(colX[c], tblTop + 1, 0.75, max(0, tblH - 2)),
                        fill: SIMD4<Float>(1.0, 1.0, 1.0, 0.075),
                        accent: cAccent, radius: 0, border: 0, arrivedAt: textArr
                    ))
                }

                x = 14
                y = tblTop + tblH + 22
                lineIdx = scan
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
