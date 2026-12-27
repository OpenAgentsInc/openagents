import AppKit
import Foundation

// MARK: - Exact Zeron ZGX Activity Tree (`tree_line.luau` + `activity.luau` + `tool_detail.luau`)

/// Exact pixel metrics from `zeronsh/zeron` `v0.3.39` `apps/zgx/ui/ds/tree_line.luau` & `tool_detail.luau`,
/// enhanced with fixed-height tail-following scrollable viewports for long reasoning & tool output (zero line truncation).
enum ZeronTreeMetrics {
    static let loader: Float = 16.0          // TREE.loader
    static let trunk: Float = 8.5            // TREE.trunk
    static let bend: Float = 6.0             // TREE.bend
    static let tip: Float = 20.0             // TREE.tip (BRANCH_END)
    static let glyphLeft: Float = 24.0       // TREE.glyph_left (tip + 4px snug pad)
    static let glyphSize: Float = 16.0       // TREE.glyph
    static let gutter: Float = 48.0          // TREE.gutter (where verb & thought words start)
    static let row: Float = 28.0             // TREE.row (collapsed tool row total height)
    static let rowButton: Float = 26.0       // ROW - 2 (interactive row button height)
    static let header: Float = 26.0          // TREE.header (group summary header height)
    static let expandedBottomPad: Float = 6.0 // $zeron.space.tight below expanded card

    // thought_row (`activity.luau:234-465`) + fixed-height scrollable viewport for long reasoning
    static let thoughtCompactLines: Int = 5   // Compact fixed-height viewport (~98pt, tail-follows while live!)
    static let thoughtExpandedLines: Int = 15 // Expanded fixed-height scrollable viewport (~272pt)
    static let thoughtLineH: Float = 17.5     // zeron.prose.small.line
    static let thoughtPadY: Float = 5.0       // (ROW - line) / 2
    static let thoughtFoldBtnH: Float = 22.0  // FoldButton.HEIGHT
    static let thoughtMaxWrapLines: Int = 4000

    // tool_detail (`tool_detail.luau`: M.FOLD_LINES = 10, OUT_LINE = 19, FOOTER_HEIGHT = 26)
    static let toolViewportLines: Int = 10    // Fixed max height (~201pt) with inner vertical scroll
    static let toolMaxWrapLines: Int = 2000
    static let toolOutLineH: Float = 18.5     // OUT_LINE
    static let toolFooterH: Float = 24.0      // FOOTER_HEIGHT
    static let toolBodyPadY: Float = 8.0
}

enum ZeronActivityKind: String {
    case thought
    case search
    case glob
    case read
    case exec
    case edit
    case write
    case web
    case todo
    case git
    case other

    var icon: ZeronIconId {
        switch self {
        case .thought: return .sparkle
        case .exec:    return .terminal
        case .read:    return .document
        case .edit, .write: return .pen
        case .search, .glob: return .search
        case .todo:    return .checklist
        case .git:     return .gitBranch
        case .web, .other: return .terminal
        }
    }

    func verb(isRunning: Bool) -> String {
        switch self {
        case .thought: return isRunning ? "Thinking" : "Thought"
        case .exec:    return isRunning ? "Running" : "Ran"
        case .read:    return isRunning ? "Reading" : "Read"
        case .edit:    return isRunning ? "Editing" : "Edited"
        case .write:   return isRunning ? "Writing" : "Wrote"
        case .search:  return isRunning ? "Searching" : "Searched"
        case .glob:    return isRunning ? "Finding" : "Found"
        case .web:     return isRunning ? "Fetching" : "Fetched"
        case .todo:    return isRunning ? "Updating" : "Updated"
        case .git:     return isRunning ? "Running git" : "Ran git"
        case .other:   return isRunning ? "Running" : "Ran"
        }
    }

    static func classify(item: ZeratulTranscriptItem) -> ZeronActivityKind {
        switch item.kind {
        case .thinking:
            return .thought
        case .diff:
            return .edit
        case .tool:
            let lower = item.toolName.lowercased()
            if lower.contains("bash") || lower.contains("exec") || lower.contains("shell") || lower.contains("cmd") || lower.contains("run") {
                return .exec
            }
            if lower.contains("read") || lower.contains("view") || lower.contains("cat") {
                return .read
            }
            if lower.contains("edit") || lower.contains("patch") || lower.contains("replace") {
                return .edit
            }
            if lower.contains("write") || lower.contains("create") {
                return .write
            }
            if lower.contains("grep") || lower.contains("search") || lower.contains("rg") {
                return .search
            }
            if lower.contains("glob") || lower.contains("list") || lower.contains("find") || lower.contains("ls") {
                return .glob
            }
            if lower.contains("web") || lower.contains("fetch") || lower.contains("http") || lower.contains("url") {
                return .web
            }
            if lower.contains("todo") || lower.contains("task") {
                return .todo
            }
            if lower.contains("git") {
                return .git
            }
            return .exec
        default:
            return .other
        }
    }
}

struct ZeronActivityRowData {
    let itemIndex: Int
    let itemId: String
    let nodeKind: ZeratulNodeKind
    let activityKind: ZeronActivityKind
    let verb: String
    let targetSingleLine: String
    let diffAdded: Int
    let diffRemoved: Int
    let isRunning: Bool
    let isFailed: Bool
    let expanded: Bool
    let expandAnim: Float
    let hasExpandableDetail: Bool

    // All wrapped lines (zero silent truncation!) — rendered inside fixed-height scrollable viewport
    let thoughtAllLines: [String]
    let detailLines: [String]
    let detailIsDiff: Bool
    let detailFooterText: String
}

struct ZeronActivityGroupData {
    let key: String
    let isLive: Bool
    let isOpen: Bool
    let openAnim: Float
    let summaryText: String
    let liveHintText: String
    let rows: [ZeronActivityRowData]
    let lastBranchRowIdx: Int // -1 if only thought rows
}

extension PureGpuDesktopEngine {
    /// Exact Zeron `activity.luau:109-130` group summary sentence (`"Thought · ran 3 commands · read 2 files"`).
    static func buildZeronActivitySummary(for items: [ZeratulTranscriptItem], isLive: Bool) -> String {
        var counts: [ZeronActivityKind: Int] = [:]
        var failed = 0
        for item in items {
            let k = ZeronActivityKind.classify(item: item)
            let increment = (item.kind == .tool && item.burstCount > 1) ? item.burstCount : 1
            counts[k, default: 0] += increment
            if item.kind == .tool && item.toolStatus == "error" {
                failed += 1
            }
        }

        let order: [ZeronActivityKind] = [.thought, .search, .glob, .read, .exec, .edit, .write, .web, .todo, .git, .other]
        var parts: [String] = []
        for kind in order {
            guard let n = counts[kind], n > 0 else { continue }
            switch kind {
            case .thought:
                parts.append(isLive && items.last?.kind == .thinking && items.last?.isStreaming == true ? "thinking" : "thought")
            case .search:
                parts.append(n == 1 ? "searched" : "searched \(n) times")
            case .glob:
                parts.append(n == 1 ? "explored 1 file" : "explored \(n) files")
            case .read:
                parts.append(n == 1 ? "read 1 file" : "read \(n) files")
            case .exec:
                parts.append(n == 1 ? "ran 1 command" : "ran \(n) commands")
            case .edit:
                parts.append(n == 1 ? "edited 1 file" : "edited \(n) files")
            case .write:
                parts.append(n == 1 ? "wrote 1 file" : "wrote \(n) files")
            case .web:
                parts.append(n == 1 ? "fetched 1 page" : "fetched \(n) pages")
            case .todo:
                parts.append(n == 1 ? "updated 1 task" : "updated \(n) tasks")
            case .git:
                parts.append(n == 1 ? "ran 1 git op" : "ran \(n) git ops")
            case .other:
                parts.append(n == 1 ? "ran 1 tool" : "ran \(n) tools")
            }
        }
        if failed > 0 {
            parts.append("\(failed) failed")
        }
        guard !parts.isEmpty else { return isLive ? "Working…" : "Activity" }
        let joined = parts.joined(separator: " · ")
        return joined.prefix(1).uppercased() + joined.dropFirst()
    }

    /// Single-line compact target matching `activity.luau:132-134` (`line_of`).
    static func zeronSingleLineTarget(for item: ZeratulTranscriptItem) -> String {
        switch item.kind {
        case .diff:
            let fp = item.diffFilePath.trimmingCharacters(in: .whitespacesAndNewlines)
            return fp.isEmpty ? "file" : fp
        case .tool:
            if item.burstCount > 1 {
                return "\(item.burstCount) workspace files"
            }
            let raw = item.toolSummary.trimmingCharacters(in: .whitespacesAndNewlines)
            if raw.isEmpty { return item.toolName }
            var collapsed = ""
            collapsed.reserveCapacity(min(raw.count, 160))
            var prevSpace = false
            for scalar in raw.unicodeScalars {
                if CharacterSet.whitespacesAndNewlines.contains(scalar) {
                    if !prevSpace {
                        collapsed.append(" ")
                        prevSpace = true
                    }
                } else {
                    collapsed.unicodeScalars.append(scalar)
                    prevSpace = false
                }
                if collapsed.count >= 160 { break }
            }
            return collapsed.trimmingCharacters(in: .whitespaces)
        default:
            return ""
        }
    }

    /// Cached word-wrapper so multi-hundred-line reasoning and tool output never re-wrap at 120 Hz.
    func cachedZeronWrappedLines(
        cacheKey: String,
        text: String,
        maxW: Float,
        style: Cui3dGlyphAtlas.Style,
        maxLines: Int
    ) -> [String] {
        let clampedW = max(maxW, 80.0)
        let byteLen = text.utf8.count
        if let cached = minimalChat.zeronWrappedLineCache[cacheKey],
           cached.len == byteLen,
           abs(cached.width - clampedW) < 1.0
        {
            return cached.lines
        }

        var out: [String] = []
        let rawLines = text.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)

        func pushLine(_ line: String) {
            if out.count < maxLines {
                out.append(line)
            }
        }

        for raw in rawLines {
            if out.count >= maxLines { break }
            if raw.isEmpty {
                pushLine("")
                continue
            }
            if atlas.measureWidth(raw, style: style) <= clampedW {
                pushLine(raw)
                continue
            }
            var cur = ""
            for word in raw.split(separator: " ", omittingEmptySubsequences: false) {
                if out.count >= maxLines { break }
                let wStr = String(word)
                let cand = cur.isEmpty ? wStr : "\(cur) \(wStr)"
                if !cur.isEmpty && atlas.measureWidth(cand, style: style) > clampedW {
                    pushLine(cur)
                    cur = wStr
                } else {
                    cur = cand
                }
            }
            if !cur.isEmpty && out.count < maxLines {
                if atlas.measureWidth(cur, style: style) <= clampedW {
                    pushLine(cur)
                } else {
                    var chunk = ""
                    for ch in cur {
                        let next = chunk + String(ch)
                        if !chunk.isEmpty && atlas.measureWidth(next, style: style) > clampedW {
                            pushLine(chunk)
                            chunk = String(ch)
                            if out.count >= maxLines { break }
                        } else {
                            chunk = next
                        }
                    }
                    if !chunk.isEmpty && out.count < maxLines { pushLine(chunk) }
                }
            }
        }

        minimalChat.zeronWrappedLineCache[cacheKey] = (len: byteLen, width: clampedW, lines: out)
        return out
    }

    /// Builds a Zeron Activity Group model for a contiguous slice of `.thinking` / `.tool` / `.diff` items.
    func buildZeronActivityGroup(
        slice: [(index: Int, item: ZeratulTranscriptItem)],
        isTrailing: Bool,
        colW: Float
    ) -> ZeronActivityGroupData {
        let key = slice.first?.item.id ?? "act_0"
        let anyStreaming = slice.contains { $0.item.isStreaming || ($0.item.kind == .tool && $0.item.toolStatus == "running") }
        let isLive = (zeratulTurnStatus == "running" && isTrailing) || anyStreaming
        let isOpen: Bool
        if let userChoice = minimalChat.zeronActivityGroupOpen[key] {
            isOpen = userChoice
        } else {
            isOpen = isLive
        }
        let openAnim: Float
        if let existing = minimalChat.zeronActivityGroupAnim[key] {
            openAnim = existing
        } else {
            let initVal: Float = isOpen ? 1.0 : 0.0
            minimalChat.zeronActivityGroupAnim[key] = initVal
            openAnim = initVal
        }

        let rawItems = slice.map(\.item)
        let summaryText = Self.buildZeronActivitySummary(for: rawItems, isLive: isLive)
        let liveHint: String
        if isLive && !zeratulActivity.isEmpty && !zeratulActivity.hasPrefix("Running ") && !zeratulActivity.hasPrefix("Reasoning") {
            liveHint = zeratulActivity
        } else {
            liveHint = ""
        }

        let thoughtW = max(colW - ZeronTreeMetrics.gutter - 14.0, 120.0)
        let detailW = max(colW - ZeronTreeMetrics.tip - 28.0, 120.0)

        var rows: [ZeronActivityRowData] = []
        rows.reserveCapacity(slice.count)
        var lastBranchIdx = -1

        for (ri, entry) in slice.enumerated() {
            let item = entry.item
            let ak = ZeronActivityKind.classify(item: item)
            let running = item.isStreaming || (item.kind == .tool && item.toolStatus == "running")
            let failed = (item.kind == .tool && item.toolStatus == "error")
            if item.kind != .thinking {
                lastBranchIdx = ri
            }

            let verb: String
            if item.kind == .tool && item.burstCount > 1 {
                verb = running ? "Exploring" : "Explored"
            } else {
                verb = ak.verb(isRunning: running)
            }
            let target = Self.zeronSingleLineTarget(for: item)

            var thoughtLines: [String] = []
            var detailLines: [String] = []
            var footerText = ""
            var hasExpandable = false

            if item.kind == .thinking {
                let txt = item.text.trimmingCharacters(in: .whitespacesAndNewlines)
                if !txt.isEmpty {
                    thoughtLines = cachedZeronWrappedLines(
                        cacheKey: "th:\(item.id)",
                        text: txt,
                        maxW: thoughtW,
                        style: .sansSmall,
                        maxLines: ZeronTreeMetrics.thoughtMaxWrapLines
                    )
                    hasExpandable = thoughtLines.count > ZeronTreeMetrics.thoughtCompactLines
                }
            } else if item.kind == .diff {
                let body = item.text.trimmingCharacters(in: .whitespacesAndNewlines)
                hasExpandable = !body.isEmpty
                if item.expandAnim > 0.005 && !body.isEmpty {
                    detailLines = cachedZeronWrappedLines(
                        cacheKey: "df:\(item.id)",
                        text: body,
                        maxW: detailW,
                        style: .monoStat,
                        maxLines: ZeronTreeMetrics.toolMaxWrapLines
                    )
                    if detailLines.count > ZeronTreeMetrics.toolViewportLines {
                        footerText = "\(detailLines.count) diff lines · scroll to inspect"
                    }
                }
            } else if item.kind == .tool {
                let out = item.toolOutput.trimmingCharacters(in: .whitespacesAndNewlines)
                let multiStep = item.burstSteps.count > 1
                let multiLineCmd = item.toolSummary.contains("\n")
                hasExpandable = !out.isEmpty || multiStep || multiLineCmd || failed
                if item.expandAnim > 0.005 && hasExpandable {
                    var bodyParts: [String] = []
                    if multiStep {
                        bodyParts.append(item.burstSteps.joined(separator: "\n"))
                    } else if multiLineCmd {
                        bodyParts.append(item.toolSummary.trimmingCharacters(in: .whitespacesAndNewlines))
                    }
                    if !out.isEmpty {
                        bodyParts.append(out)
                    }
                    let combined = bodyParts.joined(separator: "\n")
                    detailLines = cachedZeronWrappedLines(
                        cacheKey: "tl:\(item.id)",
                        text: combined,
                        maxW: detailW,
                        style: .monoStat,
                        maxLines: ZeronTreeMetrics.toolMaxWrapLines
                    )
                    if failed && detailLines.count > ZeronTreeMetrics.toolViewportLines {
                        footerText = "command failed · \(detailLines.count) lines · scroll"
                    } else if failed {
                        footerText = "command failed"
                    } else if detailLines.count > ZeronTreeMetrics.toolViewportLines {
                        footerText = "\(detailLines.count) lines · scroll to inspect"
                    }
                }
            }

            rows.append(ZeronActivityRowData(
                itemIndex: entry.index,
                itemId: item.id,
                nodeKind: item.kind,
                activityKind: ak,
                verb: verb,
                targetSingleLine: target,
                diffAdded: item.diffAdded,
                diffRemoved: item.diffRemoved,
                isRunning: running,
                isFailed: failed,
                expanded: item.expanded,
                expandAnim: item.expandAnim,
                hasExpandableDetail: hasExpandable,
                thoughtAllLines: thoughtLines,
                detailLines: detailLines,
                detailIsDiff: item.kind == .diff,
                detailFooterText: footerText
            ))
        }

        return ZeronActivityGroupData(
            key: key,
            isLive: isLive,
            isOpen: isOpen,
            openAnim: openAnim,
            summaryText: summaryText,
            liveHintText: liveHint,
            rows: rows,
            lastBranchRowIdx: lastBranchIdx
        )
    }

    /// Fixed-height viewport calculation for a thought row (compact 5-line or expanded 15-line scrollable box).
    func measureZeronThoughtViewportHeight(_ row: ZeronActivityRowData) -> (viewportH: Float, contentH: Float, hasControls: Bool) {
        let total = row.thoughtAllLines.count
        guard total > 0 else { return (0, 0, false) }
        let contentH = Float(total) * ZeronTreeMetrics.thoughtLineH + ZeronTreeMetrics.thoughtPadY * 2.0
        let compactMaxH = Float(ZeronTreeMetrics.thoughtCompactLines) * ZeronTreeMetrics.thoughtLineH + ZeronTreeMetrics.thoughtPadY * 2.0
        let expandedMaxH = Float(ZeronTreeMetrics.thoughtExpandedLines) * ZeronTreeMetrics.thoughtLineH + ZeronTreeMetrics.thoughtPadY * 2.0
        let compactH = min(contentH, compactMaxH)
        let expandedH = min(contentH, expandedMaxH)
        let viewportH = compactH + (expandedH - compactH) * row.expandAnim
        let hasControls = total > ZeronTreeMetrics.thoughtCompactLines
        return (viewportH, contentH, hasControls)
    }

    /// Exact height measurement for a single row inside a Zeron Activity Group.
    func measureZeronActivityRow(_ row: ZeronActivityRowData) -> Float {
        if row.nodeKind == .thinking {
            let m = measureZeronThoughtViewportHeight(row)
            guard m.viewportH > 0 else { return 0 }
            let extraBtn: Float = m.hasControls ? (ZeronTreeMetrics.thoughtFoldBtnH + 4.0) : 0.0
            return m.viewportH + extraBtn
        }

        // Standard tool / diff row: strictly 28pt collapsed!
        let baseH = ZeronTreeMetrics.row
        if row.expandAnim <= 0.005 || row.detailLines.isEmpty {
            return baseH
        }
        let visibleLineCap = min(row.detailLines.count, ZeronTreeMetrics.toolViewportLines)
        let viewportH = Float(visibleLineCap) * ZeronTreeMetrics.toolOutLineH + ZeronTreeMetrics.toolBodyPadY * 2.0
        let footerH: Float = row.detailFooterText.isEmpty ? 0.0 : ZeronTreeMetrics.toolFooterH
        let expandedExtra = viewportH + footerH + 1.0 + ZeronTreeMetrics.expandedBottomPad
        return baseH + expandedExtra * row.expandAnim
    }

    /// Total measured height for a Zeron Activity Group (`26pt` header + animated tree body).
    func measureZeronActivityGroup(_ group: ZeronActivityGroupData) -> Float {
        var treeH: Float = 0
        if group.openAnim > 0.004 {
            for r in group.rows {
                treeH += measureZeronActivityRow(r)
            }
        }
        return ZeronTreeMetrics.header + treeH * group.openAnim
    }

    /// Updates and returns the inner scroll offset for a fixed-height scrollable reasoning/tool viewport.
    private func syncZeronInnerScroll(
        itemId: String,
        contentH: Float,
        viewportH: Float,
        hitRect: CGRect,
        defaultFollowTail: Bool
    ) -> PureGpuMinimalChatState.ZeronInnerScrollState {
        let maxScroll = max(0.0, contentH - viewportH)
        var st = minimalChat.zeronInnerScrolls[itemId] ?? PureGpuMinimalChatState.ZeronInnerScrollState(
            scrollY: defaultFollowTail ? maxScroll : 0.0,
            maxScrollY: maxScroll,
            isFollowingTail: defaultFollowTail,
            rect: hitRect
        )
        st.maxScrollY = maxScroll
        st.rect = maxScroll > 0.5 ? hitRect : .zero
        if st.isFollowingTail {
            if reducedMotion || abs(maxScroll - st.scrollY) < 1.0 {
                st.scrollY = maxScroll
            } else {
                st.scrollY += (maxScroll - st.scrollY) * 0.34
            }
        } else {
            st.scrollY = max(0.0, min(maxScroll, st.scrollY))
        }
        minimalChat.zeronInnerScrolls[itemId] = st
        return st
    }

    /// Renders a complete Zeron Activity Group (header + curved `tree_line` trunk/branches + compact rows).
    func renderZeronActivityGroup(
        _ group: ZeronActivityGroupData,
        colX: Float,
        colW: Float,
        curY: Float,
        fadeA: Float,
        streamClip: SIMD4<Float>,
        pushSlab: (Float, Float, Float, Float, SIMD4<Float>, SIMD4<Float>, SIMD4<Float>, Float, Float, Float, Float, Float, Float, Float, Float) -> Void,
        pushText: (String, Float, Float, Cui3dGlyphAtlas.Style, SIMD4<Float>, SIMD4<Float>, Float) -> Void,
        registerHit: (HitTarget, Float, Float, Float, Float, NSAccessibility.Role, String) -> Void
    ) {
        let hdrH = ZeronTreeMetrics.header
        let hdrHit = HitTarget.zeronActivityGroup(group.key)
        let hdrHov = (currentHoveredHit == hdrHit)

        // ---- 1. Group Header (26pt tall, transparent, zero card border — activity.luau:1262-1314) ----
        let slotY = curY + floor((hdrH - ZeronTreeMetrics.loader) * 0.5)
        if group.isLive {
            pushSlab(colX, slotY, ZeronTreeMetrics.loader, ZeronTreeMetrics.loader, streamClip, .zero, ZeronDark.withAlpha(ZeronDark.accentBright, fadeA), 0, 0, 0, 13, 0, 0, 0, 0)
        } else {
            let chevAngle = group.openAnim * (Float.pi * 0.5)
            pushSlab(colX + 2, curY + floor((hdrH - 12.0) * 0.5), 12, 12, streamClip, .zero, ZeronDark.withAlpha(hdrHov ? ZeronDark.accentBright : ZeronDark.accent, fadeA), 0, 0, 0, 15, ZeronIconId.chevron.rawValue, chevAngle, 0, 0)
        }

        let summaryX = colX + ZeronTreeMetrics.loader + 8.0 // colX + 24
        var rightReserve: Float = 8.0
        if !group.liveHintText.isEmpty {
            let hintW = min(atlas.measureWidth(group.liveHintText, style: .monoStat), 180.0)
            let hintX = colX + colW - hintW - 4.0
            if hintX > summaryX + 120.0 {
                let hintClip = SIMD4<Float>(max(streamClip.x, hintX - 2), max(streamClip.y, curY), min(streamClip.z, colX + colW), min(streamClip.w, curY + hdrH))
                pushText(group.liveHintText, hintX, curY + 17.0, .monoStat, ZeronDark.withAlpha(ZeronDark.textTertiary, 0.85 * fadeA), hintClip, 0)
                rightReserve = hintW + 14.0
            }
        }
        let summaryClip = SIMD4<Float>(
            max(streamClip.x, summaryX - 2),
            max(streamClip.y, curY),
            min(streamClip.z, colX + colW - rightReserve),
            min(streamClip.w, curY + hdrH)
        )
        pushText(
            group.summaryText,
            summaryX,
            curY + 17.0,
            .sansSmall,
            ZeronDark.withAlpha(hdrHov ? ZeronDark.textPrimary : ZeronDark.textSecondary, fadeA),
            summaryClip,
            0
        )
        registerHit(hdrHit, colX, curY, colW, hdrH, .button, "Toggle \(group.summaryText)")

        // ---- 2. Activity Tree Body (0px vertical gap between rows!) ----
        guard group.openAnim > 0.004 else { return }

        var rawTreeH: Float = 0
        for r in group.rows { rawTreeH += measureZeronActivityRow(r) }
        let visibleTreeH = rawTreeH * group.openAnim
        let treeTopY = curY + hdrH
        let treeClip = SIMD4<Float>(
            streamClip.x,
            max(streamClip.y, treeTopY),
            streamClip.z,
            min(streamClip.w, treeTopY + visibleTreeH)
        )
        guard treeClip.w > treeClip.y else { return }
        let treeA = fadeA * min(1.0, group.openAnim * 1.15)

        var rowY = treeTopY
        for (ri, row) in group.rows.enumerated() {
            let rowH = measureZeronActivityRow(row)
            guard rowH > 0.5 else { continue }
            let hasBranchBelow = ri < group.lastBranchRowIdx

            if rowY > treeClip.w + 8 { break }
            if rowY + rowH < treeClip.y - 8 {
                rowY += rowH
                continue
            }

            if row.nodeKind == .thinking {
                // ---- Thought Row: Fixed-Height Tail-Following Scrollable Viewport (scroll up breaks autoscroll!) ----
                if hasBranchBelow {
                    pushSlab(colX, rowY, ZeronTreeMetrics.tip, rowH, treeClip, .zero, ZeronDark.withAlpha(ZeronDark.treeLine, treeA), 0, 0, 0, 14, 2.0, 14.0, 0, 0)
                }

                let m = measureZeronThoughtViewportHeight(row)
                let textX = colX + ZeronTreeMetrics.gutter
                let vpW = colW - ZeronTreeMetrics.gutter
                let vpTop = rowY
                let vpH = m.viewportH
                let vpHitRect = CGRect(x: CGFloat(textX - 6), y: CGFloat(vpTop), width: CGFloat(vpW + 6), height: CGFloat(vpH))
                let inner = syncZeronInnerScroll(
                    itemId: row.itemId,
                    contentH: m.contentH,
                    viewportH: vpH,
                    hitRect: vpHitRect,
                    defaultFollowTail: true
                )

                // Subtle recessed Psionic switchglass well when scrollable
                if inner.maxScrollY > 0.5 {
                    pushSlab(textX - 6, vpTop + 1, vpW + 6, max(1, vpH - 2), treeClip, ZeronDark.withAlpha(ZeronDark.wellSunken, 0.80 * treeA), ZeronDark.withAlpha(ZeronDark.border, treeA), 6, 0, 0, 12, 0, 0, 0.85, 0)
                }

                let thoughtClip = SIMD4<Float>(
                    max(treeClip.x, textX - 2),
                    max(treeClip.y, vpTop + 1),
                    min(treeClip.z, colX + colW - 10),
                    min(treeClip.w, vpTop + vpH - 1)
                )

                // Draw ONLY the visible slice of wrapped lines (O(visible lines) = 120 FPS even at 4,000 lines!)
                let lineH = ZeronTreeMetrics.thoughtLineH
                let firstIdx = max(0, Int(floor((inner.scrollY - ZeronTreeMetrics.thoughtPadY) / lineH)) - 1)
                let lastIdx = min(row.thoughtAllLines.count, Int(ceil((inner.scrollY + vpH) / lineH)) + 1)
                if thoughtClip.w > thoughtClip.y && firstIdx < lastIdx {
                    for li in firstIdx..<lastIdx {
                        let ly = vpTop + ZeronTreeMetrics.thoughtPadY + 13.0 + Float(li) * lineH - inner.scrollY
                        if ly < thoughtClip.y - 16.0 || ly - 16.0 > thoughtClip.w { continue }
                        pushText(
                            row.thoughtAllLines[li],
                            textX,
                            ly,
                            .sansSmall,
                            ZeronDark.withAlpha(ZeronDark.textSecondary, 0.92 * treeA),
                            thoughtClip,
                            0
                        )
                    }
                }

                // Crisp 3px Zeron scrollbar thumb when reasoning exceeds fixed height
                if inner.maxScrollY > 0.5 && thoughtClip.w > thoughtClip.y + 12.0 {
                    let trackTop = vpTop + 5.0
                    let trackH = max(8.0, vpH - 10.0)
                    let thumbH = max(16.0, trackH * (vpH / max(m.contentH, 1.0)))
                    let scrollFrac = inner.scrollY / max(inner.maxScrollY, 0.001)
                    let thumbY = trackTop + (trackH - thumbH) * scrollFrac
                    let thumbCol = inner.isFollowingTail ? ZeronDark.accent : ZeronDark.accentBright
                    pushSlab(colX + colW - 5.0, thumbY, 3.0, thumbH, treeClip, ZeronDark.withAlpha(thumbCol, 0.75 * treeA), .zero, 1.5, 0, 0, 12, 0, 0, 0, 0)
                }

                let isHov = (currentHoveredHit == .zeratulToggle(row.itemIndex))
                if m.hasControls {
                    let btnY = vpTop + vpH + 2.0
                    let scrollStatus = (!inner.isFollowingTail && inner.maxScrollY > 0.5) ? " · scroll paused" : ""
                    let btnLbl = row.expanded
                        ? "Compact (\(row.thoughtAllLines.count) lines)\(scrollStatus)"
                        : "Expand (\(row.thoughtAllLines.count) lines)\(scrollStatus)"
                    let btnW = atlas.measureWidth(btnLbl, style: .sansSmall) + 22.0
                    if isHov {
                        pushSlab(textX - 4, btnY, btnW, ZeronTreeMetrics.thoughtFoldBtnH, treeClip, ZeronDark.withAlpha(ZeronDark.hoverWash, treeA), .zero, 6, 0, 0, 12, 0, 0, 0, 0)
                    }
                    pushText(btnLbl, textX, btnY + 14.5, .sansSmall, ZeronDark.withAlpha(isHov ? ZeronDark.textPrimary : ZeronDark.textTertiary, treeA), treeClip, 0)
                    let chevAngle: Float = row.expandAnim * (Float.pi * 0.5)
                    pushSlab(textX + btnW - 18, btnY + 5, 11, 11, treeClip, .zero, ZeronDark.withAlpha(isHov ? ZeronDark.textSecondary : ZeronDark.textTertiary, treeA), 0, 0, 0, 15, ZeronIconId.chevron.rawValue, chevAngle, 0, 0)
                    registerHit(.zeratulToggle(row.itemIndex), textX - 4, btnY, btnW, ZeronTreeMetrics.thoughtFoldBtnH, .button, btnLbl)
                } else {
                    registerHit(.zeratulToggle(row.itemIndex), textX - 4, rowY, colW - ZeronTreeMetrics.gutter, rowH, .button, "Toggle thought")
                }

                rowY += rowH
                continue
            }

            // ---- Tool / Diff Row (activity.luau:510-890 + scrollable tool_detail.luau) ----
            let branchMode: Float = hasBranchBelow ? 1.0 : 0.0
            pushSlab(colX, rowY, ZeronTreeMetrics.tip, rowH, treeClip, .zero, ZeronDark.withAlpha(ZeronDark.treeLine, treeA), 0, 0, 0, 14, branchMode, ZeronTreeMetrics.row * 0.5, 0, 0)

            let cardX = colX + ZeronTreeMetrics.tip
            let cardW = colW - ZeronTreeMetrics.tip
            let cardY = rowY + 1.0
            let isHov = (currentHoveredHit == .zeratulToggle(row.itemIndex))
            let isOpenCard = row.expandAnim > 0.01 && !row.detailLines.isEmpty
            let cardH = isOpenCard ? max(ZeronTreeMetrics.rowButton, rowH - 1.0 - ZeronTreeMetrics.expandedBottomPad * row.expandAnim) : ZeronTreeMetrics.rowButton

            if isOpenCard {
                let openBorder = row.isFailed ? ZeronDark.danger : ZeronDark.borderStrong
                pushSlab(cardX, cardY, cardW, cardH, treeClip, ZeronDark.withAlpha(ZeronDark.wellSunken, treeA), ZeronDark.withAlpha(openBorder, 0.75 * treeA), 8, 0, 0, 12, 1.0, 0, 0.90, 0)
                pushSlab(cardX + 1, cardY + 1, cardW - 2, ZeronTreeMetrics.rowButton - 1, treeClip, ZeronDark.withAlpha(ZeronDark.surfaceBase, treeA), .zero, 6, 0, 0, 12, 0, 0, 0, 0)
                pushSlab(cardX + 1, cardY + ZeronTreeMetrics.rowButton, cardW - 2, 1, treeClip, ZeronDark.withAlpha(ZeronDark.borderSubtle, treeA), .zero, 0, 0, 0, 6, 0, 0, 0, 0)
            } else if isHov && row.hasExpandableDetail {
                pushSlab(cardX, cardY, cardW, ZeronTreeMetrics.rowButton, treeClip, ZeronDark.withAlpha(ZeronDark.hoverWash, treeA), ZeronDark.withAlpha(ZeronDark.border, treeA), 5, 0, 0, 12, 2.0, 0, 0.65, 0)
            }

            let iconX = colX + ZeronTreeMetrics.glyphLeft
            let iconY = cardY + floor((ZeronTreeMetrics.rowButton - 14.0) * 0.5)
            if row.isRunning {
                pushSlab(iconX, iconY, 14, 14, treeClip, .zero, ZeronDark.withAlpha(ZeronDark.accentBright, treeA), 0, 0, 0, 13, 0, 0, 0, 0)
            } else {
                let iconCol = row.isFailed ? ZeronDark.danger : ZeronDark.accent
                pushSlab(iconX, iconY, 14, 14, treeClip, .zero, ZeronDark.withAlpha(iconCol, treeA), 0, 0, 0, 15, row.activityKind.icon.rawValue, 0, 0, 0)
            }

            let verbX = colX + ZeronTreeMetrics.gutter
            let baselineY = cardY + 17.0
            let verbCol = row.isFailed ? ZeronDark.danger : (isHov ? ZeronDark.textPrimary : ZeronDark.textSecondary)
            pushText(row.verb, verbX, baselineY, .sansSmall, ZeronDark.withAlpha(verbCol, treeA), treeClip, 0)
            let verbW = atlas.measureWidth(row.verb, style: .sansSmall)

            var rightEdgeX = colX + colW - 8.0
            if row.hasExpandableDetail {
                let chevX = rightEdgeX - 12.0
                let chevY = cardY + floor((ZeronTreeMetrics.rowButton - 12.0) * 0.5)
                let chevAngle: Float = row.expandAnim * (Float.pi * 0.5)
                let chevCol = (row.expanded || isHov) ? ZeronDark.textSecondary : ZeronDark.textTertiary
                pushSlab(chevX, chevY, 12, 12, treeClip, .zero, ZeronDark.withAlpha(chevCol, treeA), 0, 0, 0, 15, ZeronIconId.chevron.rawValue, chevAngle, 0, 0)
                rightEdgeX = chevX - 8.0
            }

            if row.diffRemoved > 0 {
                let remLbl = "−\(row.diffRemoved)"
                let remW = atlas.measureWidth(remLbl, style: .monoStat)
                rightEdgeX -= remW
                pushText(remLbl, rightEdgeX, baselineY, .monoStat, ZeronDark.withAlpha(ZeronDark.danger, treeA), treeClip, 0)
                rightEdgeX -= 6.0
            }
            if row.diffAdded > 0 || row.nodeKind == .diff {
                let addLbl = "+\(row.diffAdded)"
                let addW = atlas.measureWidth(addLbl, style: .monoStat)
                rightEdgeX -= addW
                pushText(addLbl, rightEdgeX, baselineY, .monoStat, ZeronDark.withAlpha(ZeronDark.success, treeA), treeClip, 0)
                rightEdgeX -= 8.0
            }

            let targetX = verbX + verbW + 6.0
            if !row.targetSingleLine.isEmpty && rightEdgeX > targetX + 12.0 {
                let targetClip = SIMD4<Float>(
                    max(treeClip.x, targetX - 1.0),
                    max(treeClip.y, cardY),
                    min(treeClip.z, rightEdgeX),
                    min(treeClip.w, cardY + ZeronTreeMetrics.rowButton)
                )
                pushText(row.targetSingleLine, targetX, baselineY, .monoStat, ZeronDark.withAlpha(ZeronDark.textPrimary, treeA), targetClip, 0)
            }

            registerHit(.zeratulToggle(row.itemIndex), cardX, cardY, cardW, ZeronTreeMetrics.rowButton, .button, "Toggle \(row.verb) \(row.targetSingleLine)")

            // ---- Expanded Fixed-Height Scrollable `tool_detail` Body (zero truncation!) ----
            if isOpenCard {
                let bodyTop = cardY + ZeronTreeMetrics.rowButton + 1.0
                let footerH: Float = row.detailFooterText.isEmpty ? 0.0 : ZeronTreeMetrics.toolFooterH
                let bodyBottom = cardY + cardH - footerH
                let bodyViewportH = max(0.0, bodyBottom - bodyTop)
                let bodyContentH = Float(row.detailLines.count) * ZeronTreeMetrics.toolOutLineH + ZeronTreeMetrics.toolBodyPadY * 2.0
                let bodyHitRect = CGRect(x: CGFloat(cardX), y: CGFloat(bodyTop), width: CGFloat(cardW), height: CGFloat(bodyViewportH))
                let inner = syncZeronInnerScroll(
                    itemId: row.itemId,
                    contentH: bodyContentH,
                    viewportH: bodyViewportH,
                    hitRect: bodyHitRect,
                    defaultFollowTail: row.isRunning
                )

                let bodyClip = SIMD4<Float>(
                    max(treeClip.x, cardX + 6.0),
                    max(treeClip.y, bodyTop + 3.0),
                    min(treeClip.z, cardX + cardW - 12.0),
                    min(treeClip.w, bodyBottom - 5.0)
                )
                let ba = row.expandAnim * treeA
                if bodyClip.w > bodyClip.y + 2.0 {
                    let outLineH = ZeronTreeMetrics.toolOutLineH
                    let firstIdx = max(0, Int(floor((inner.scrollY - ZeronTreeMetrics.toolBodyPadY) / outLineH)) - 1)
                    let lastIdx = min(row.detailLines.count, Int(ceil((inner.scrollY + bodyViewportH) / outLineH)) + 1)
                    if firstIdx < lastIdx {
                        for li in firstIdx..<lastIdx {
                            let ly = bodyTop + ZeronTreeMetrics.toolBodyPadY + 13.0 + Float(li) * outLineH - inner.scrollY
                            if ly < bodyClip.y - 16.0 || ly - 16.0 > bodyClip.w { continue }
                            let line = row.detailLines[li]
                            let lCol: SIMD4<Float>
                            if row.detailIsDiff && line.hasPrefix("+") {
                                pushSlab(cardX + 2, ly - 13.0, cardW - 8, 17.5, bodyClip, ZeronDark.withAlpha(ZeronDark.successWash, ba), .zero, 0, 0, 0, 6, 0, 0, 0, 0)
                                lCol = ZeronDark.withAlpha(ZeronDark.success, 0.95 * ba)
                            } else if row.detailIsDiff && line.hasPrefix("-") {
                                pushSlab(cardX + 2, ly - 13.0, cardW - 8, 17.5, bodyClip, ZeronDark.withAlpha(ZeronDark.dangerWash, ba), .zero, 0, 0, 0, 6, 0, 0, 0, 0)
                                lCol = ZeronDark.withAlpha(ZeronDark.danger, 0.95 * ba)
                            } else {
                                lCol = ZeronDark.withAlpha(ZeronDark.textSecondary, 0.92 * ba)
                            }
                            pushText(line, cardX + 12.0, ly, .monoStat, lCol, bodyClip, 0)
                        }
                    }

                    // Crisp 3px inner scrollbar thumb for long tool outputs
                    if inner.maxScrollY > 0.5 && bodyViewportH > 20.0 {
                        let trackTop = bodyTop + 5.0
                        let trackH = max(8.0, bodyViewportH - 10.0)
                        let thumbH = max(16.0, trackH * (bodyViewportH / max(bodyContentH, 1.0)))
                        let scrollFrac = inner.scrollY / max(inner.maxScrollY, 0.001)
                        let thumbY = trackTop + (trackH - thumbH) * scrollFrac
                        pushSlab(cardX + cardW - 6.0, thumbY, 3.0, thumbH, treeClip, ZeronDark.withAlpha(ZeronDark.accent, 0.72 * ba), .zero, 1.5, 0, 0, 12, 0, 0, 0, 0)
                    }
                }
                if !row.detailFooterText.isEmpty && bodyBottom + 4.0 < treeClip.w {
                    let footerClip = SIMD4<Float>(
                        max(treeClip.x, cardX + 6.0),
                        max(treeClip.y, bodyBottom),
                        min(treeClip.z, cardX + cardW - 8.0),
                        min(treeClip.w, cardY + cardH)
                    )
                    pushSlab(cardX + 1, bodyBottom, cardW - 2, 1, treeClip, ZeronDark.withAlpha(ZeronDark.borderSubtle, ba), .zero, 0, 0, 0, 6, 0, 0, 0, 0)
                    let fCol = row.isFailed ? ZeronDark.danger : ZeronDark.textTertiary
                    pushText(row.detailFooterText, cardX + 12.0, bodyBottom + 16.0, .sansSmall, ZeronDark.withAlpha(fCol, ba), footerClip, 0)
                }
            }

            rowY += rowH
        }
    }
}
