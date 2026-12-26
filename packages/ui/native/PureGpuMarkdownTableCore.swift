import Foundation
import simd

// MARK: - Canonical Shared Pure-GPU GFM Markdown Table Core (macOS Desktop + iOS Mobile)
//
// Zero AppKit / UIKit dependencies so both `apps/psionic-desktop` (macOS Workbench + Minimal Chat)
// and `apps/psionic-mobile/ios` compile and share the exact same GFM table parser, inline span
// tokenizer, content-proportional column sizer, alignment math, and Darklit v2 visual tokens.

public enum PureGpuTableAlign: Int, Equatable, Sendable {
    case left = 0
    case center = 1
    case right = 2
}

public struct PureGpuTableInlineSpan: Equatable, Sendable {
    public let text: String
    public let isCode: Bool
    public let isBold: Bool

    public init(text: String, isCode: Bool, isBold: Bool) {
        self.text = text
        self.isCode = isCode
        self.isBold = isBold
    }
}

public struct PureGpuParsedTable: Equatable, Sendable {
    public let headers: [String]
    public let alignments: [PureGpuTableAlign]
    public let rows: [[String]]
    public let consumedLineCount: Int

    public init(
        headers: [String],
        alignments: [PureGpuTableAlign],
        rows: [[String]],
        consumedLineCount: Int
    ) {
        self.headers = headers
        self.alignments = alignments
        self.rows = rows
        self.consumedLineCount = consumedLineCount
    }
}

public enum PureGpuTableDecorKind: Equatable, Sendable {
    case outerBox
    case headerBand
    case zebraRow
    case headerDivider
    case rowDivider
    case colDivider
}

/// Canonical Darklit v2 Pure-GPU Markdown Table visual tokens shared across every native surface.
public enum PureGpuTableTheme {
    public static let outerBoxFill = SIMD4<Float>(0.018, 0.020, 0.024, 0.96)
    public static let outerBoxAccent = SIMD4<Float>(0.42, 0.45, 0.52, 1.0)
    public static let outerBoxRadius: Float = 9.0
    public static let outerBoxBorder: Float = 0.28

    public static let headerBandFill = SIMD4<Float>(0.076, 0.080, 0.092, 0.92)
    public static let headerBandRadius: Float = 8.0

    public static let zebraRowFill = SIMD4<Float>(1.0, 1.0, 1.0, 0.024)
    public static let headerDividerFill = SIMD4<Float>(0.72, 0.78, 0.86, 0.20)
    public static let rowDividerFill = SIMD4<Float>(1.0, 1.0, 1.0, 0.075)
    public static let colDividerFill = SIMD4<Float>(1.0, 1.0, 1.0, 0.075)

    public static let codePillFill = SIMD4<Float>(0.072, 0.076, 0.088, 0.94)
    public static let codePillAccent = SIMD4<Float>(0.55, 0.62, 0.72, 1.0)
    public static let codePillRadius: Float = 5.0
    public static let codePillBorder: Float = 0.24
}

public enum PureGpuMarkdownTableCore {
    /// Splits a GFM pipe-delimited row into trimmed cell strings, respecting inline `` `code` ``
    /// spans and escaped `\|` pipes. Returns `nil` if fewer than 2 columns are present.
    public static func splitRow(_ rawLine: String) -> [String]? {
        let trimmed = rawLine.trimmingCharacters(in: .whitespaces)
        guard trimmed.contains("|") else { return nil }
        var body = trimmed
        if body.hasPrefix("|") { body.removeFirst() }
        if body.hasSuffix("|") && !body.hasSuffix("\\|") { body.removeLast() }

        var cells: [String] = []
        var cur = ""
        var inCode = false
        var escaped = false
        for ch in body {
            if escaped {
                cur.append(ch)
                escaped = false
                continue
            }
            if ch == "\\" {
                escaped = true
                continue
            }
            if ch == "`" {
                inCode.toggle()
                cur.append(ch)
                continue
            }
            if ch == "|" && !inCode {
                cells.append(cur.trimmingCharacters(in: .whitespaces))
                cur = ""
                continue
            }
            cur.append(ch)
        }
        if escaped { cur.append("\\") }
        cells.append(cur.trimmingCharacters(in: .whitespaces))
        return cells.count >= 2 ? cells : nil
    }

    /// Returns column alignments if `rawLine` is a valid GFM table separator row (e.g. `|---|:---:|---:|`).
    public static func parseAlignments(_ rawLine: String) -> [PureGpuTableAlign]? {
        guard let cells = splitRow(rawLine), !cells.isEmpty else { return nil }
        var aligns: [PureGpuTableAlign] = []
        aligns.reserveCapacity(cells.count)
        for cell in cells {
            let s = cell.trimmingCharacters(in: .whitespaces)
            guard !s.isEmpty else { return nil }
            let leftColon = s.hasPrefix(":")
            let rightColon = s.hasSuffix(":")
            var core = s
            if leftColon { core.removeFirst() }
            if rightColon && !core.isEmpty { core.removeLast() }
            guard !core.isEmpty && core.allSatisfy({ $0 == "-" }) else { return nil }
            if leftColon && rightColon {
                aligns.append(.center)
            } else if rightColon {
                aligns.append(.right)
            } else {
                aligns.append(.left)
            }
        }
        return aligns
    }

    /// Parses a GFM table starting at `lines[startIndex]` when followed by a valid separator line.
    public static func parseTable(lines: [String], startIndex: Int) -> PureGpuParsedTable? {
        guard startIndex + 1 < lines.count,
              let headerCells = splitRow(lines[startIndex]),
              let rawAligns = parseAlignments(lines[startIndex + 1])
        else { return nil }

        let colCount = max(headerCells.count, rawAligns.count)
        var normAligns = rawAligns
        while normAligns.count < colCount { normAligns.append(.left) }
        if normAligns.count > colCount { normAligns = Array(normAligns.prefix(colCount)) }

        var normHeaders: [String] = []
        normHeaders.reserveCapacity(colCount)
        for c in 0..<colCount {
            normHeaders.append(c < headerCells.count ? headerCells[c] : "")
        }

        var rows: [[String]] = []
        var rIdx = startIndex + 2
        while rIdx < lines.count {
            let rTrim = lines[rIdx].trimmingCharacters(in: .whitespaces)
            if rTrim.isEmpty || rTrim.hasPrefix("```") || !rTrim.contains("|") {
                break
            }
            guard let cells = splitRow(lines[rIdx]) else { break }
            var normRow: [String] = []
            normRow.reserveCapacity(colCount)
            for c in 0..<colCount {
                if c < cells.count {
                    if c == colCount - 1 && cells.count > colCount {
                        normRow.append(cells[c...].joined(separator: " | "))
                    } else {
                        normRow.append(cells[c])
                    }
                } else {
                    normRow.append("")
                }
            }
            rows.append(normRow)
            rIdx += 1
        }

        return PureGpuParsedTable(
            headers: normHeaders,
            alignments: normAligns,
            rows: rows,
            consumedLineCount: rIdx - startIndex
        )
    }

    /// Parses inline `` `code` `` and balanced `**bold**` spans inside a table cell or markdown line.
    public static func parseInlineSpans(_ line: String) -> [PureGpuTableInlineSpan] {
        var out: [PureGpuTableInlineSpan] = []
        let chars = Array(line)
        var i = 0
        var buf = ""
        var inCode = false
        var inBold = false

        func flush() {
            if !buf.isEmpty {
                out.append(PureGpuTableInlineSpan(text: buf, isCode: inCode, isBold: inBold))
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

    /// Content-proportional column sizing shared by Desktop Workbench, Desktop Minimal Chat, and iOS.
    /// Keeps compact identifier/label columns unwrapped while allocating remaining space to wide prose columns.
    public static func computeColumnWidths(
        naturalWidths: [Float],
        minWordWidths: [Float],
        tableWidth: Float
    ) -> [Float] {
        let colCount = naturalWidths.count
        guard colCount > 0 else { return [] }
        let safeTableW = max(tableWidth, Float(colCount) * 32.0)
        var natW = naturalWidths.map { max(Float(48.0), $0) }
        var minW = [Float](repeating: 48.0, count: colCount)
        for c in 0..<colCount {
            let floorCandidate = c < minWordWidths.count ? minWordWidths[c] : 48.0
            minW[c] = max(Float(48.0), min(floorCandidate, safeTableW * 0.42))
            natW[c] = max(natW[c], minW[c])
        }

        var colW = [Float](repeating: safeTableW / Float(colCount), count: colCount)
        let totalNat = natW.reduce(0, +)
        if totalNat <= safeTableW {
            let extra = safeTableW - totalNat
            let weights = natW.map { powf(max($0 - 24.0, 12.0), 1.35) }
            let wSum = max(weights.reduce(0, +), 1.0)
            for c in 0..<colCount {
                colW[c] = natW[c] + extra * (weights[c] / wSum)
            }
            return colW
        }

        let compactCap = min(Float(168.0), safeTableW * 0.34)
        let minFlexColW = min(Float(72.0), safeTableW / Float(colCount))
        var fixed = [Bool](repeating: false, count: colCount)
        var fixedSum: Float = 0
        var flexCount = colCount
        for c in 0..<colCount {
            if natW[c] <= compactCap && flexCount > 1 {
                let candidateRem = safeTableW - (fixedSum + natW[c])
                if candidateRem >= Float(flexCount - 1) * minFlexColW {
                    fixed[c] = true
                    fixedSum += natW[c]
                    flexCount -= 1
                }
            }
        }

        let remW = max(safeTableW - fixedSum, Float(max(flexCount, 1)) * 48.0)
        var flexNatSum: Float = 0
        for c in 0..<colCount where !fixed[c] { flexNatSum += natW[c] }
        flexNatSum = max(flexNatSum, 1.0)
        for c in 0..<colCount {
            if fixed[c] {
                colW[c] = natW[c]
            } else {
                colW[c] = max(minW[c], remW * (natW[c] / flexNatSum))
            }
        }

        let sumW = colW.reduce(0, +)
        if sumW > safeTableW + 0.5 {
            let excess = sumW - safeTableW
            var slackSum: Float = 0
            for c in 0..<colCount where !fixed[c] {
                slackSum += max(0, colW[c] - minW[c])
            }
            if slackSum >= excess && slackSum > 0.5 {
                for c in 0..<colCount where !fixed[c] {
                    let slack = max(0, colW[c] - minW[c])
                    colW[c] -= excess * (slack / slackSum)
                }
            } else if sumW > 1.0 {
                let scale = safeTableW / sumW
                for c in 0..<colCount { colW[c] *= scale }
            }
        } else if sumW < safeTableW - 0.5 && sumW > 1.0 {
            let scale = safeTableW / sumW
            for c in 0..<colCount { colW[c] *= scale }
        }
        return colW
    }

    /// Computes horizontal alignment offset inside a cell of `innerWidth` for a wrapped line of `lineWidth`.
    public static func alignmentOffset(
        align: PureGpuTableAlign,
        innerWidth: Float,
        lineWidth: Float
    ) -> Float {
        switch align {
        case .left:   return 0
        case .center: return max(0, (innerWidth - lineWidth) * 0.5)
        case .right:  return max(0, innerWidth - lineWidth)
        }
    }
}
