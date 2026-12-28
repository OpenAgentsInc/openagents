import AppKit
import CoreGraphics
import Foundation

// MARK: - Wave C11 (#15117): Thin Swift Host Binding for Coax Zeron ZGX Component Suite
//
// All fuzzy scoring, modal/airlock rects, file-tree bottom-up CoW status rollup + sticky
// ancestors + typeahead, Fenwick O(log N) diff lookup + split column geometry, binary split
// pane partition + sash ratio clamp + narrow collapse, dual-channel tail streaming, and
// zero-alloc draw-list emission delegate strictly to `cui3d_zeron_bridge_*` in
// `runtime/local/ui/ui3d/coalesce-ui3d-zeron-bridge.h`.

enum ZeronSidebarTab: Int, CaseIterable {
    case threads = 0
    case files = 1

    var label: String {
        switch self {
        case .threads: return "Threads"
        case .files: return "Files"
        }
    }
}

struct ZeronCommandItem {
    let id: String
    let scope: UInt32
    let label: String
    let shortcut: String
    let hash: UInt64
}

struct ZeronFileTreeNodeMeta {
    let path: String
    let name: String
}

struct ZeronDiffRowMeta {
    let lineNum: String
    let code: String
    let filePath: String
    let statsLabel: String
}

@MainActor
final class PureGpuZeronSuiteState {
    // ---- Shared Pre-Allocated Coax Draw-List Buffers (Zero Frame Heap Allocs) ----
    var coaxFrameSeq: UInt32 = 0
    var coaxSlabs: [cui3d_core_instance_t] = Array(repeating: cui3d_core_instance_t(), count: 512)
    var coaxTextRuns: [cui3d_text_run_t] = Array(repeating: cui3d_text_run_t(), count: 512)
    var coaxHits: [cui3d_hit_rect_t] = Array(repeating: cui3d_hit_rect_t(), count: 192)
    var coaxA11y: [cui3d_core_a11y_node_t] = Array(repeating: cui3d_core_a11y_node_t(), count: 192)
    var coaxUtf8: [UInt8] = Array(repeating: 0, count: 16384)

    // ---- 1. Command Palette (`⌘K`) ----
    var cmdOpen: Bool = false
    var cmdQuery: String = ""
    var cmdScope: UInt32 = CUI3D_CMD_SCOPE_ALL
    var cmdSelectedIndex: Int32 = 0
    var cmdModalRect: CGRect = .zero
    var cmdAirlockRect: CGRect = .zero
    var cmdLastExecutedId: String? = nil
    var cmdFilteredItems: [ZeronCommandItem] = []

    // ---- 2. Flat-Indexed File Tree (`Threads | Files` Sidebar Mode) ----
    var ftEntries: [cui3d_file_tree_entry_t] = []
    var ftMeta: [ZeronFileTreeNodeMeta] = []
    var ftExpandedPaths: Set<String> = [
        "openagents",
        "apps",
        "apps/psionic-desktop",
        "apps/psionic-desktop/macos",
        "apps/psionic-desktop/macos/Sources",
        "runtime",
        "runtime/local",
        "runtime/local/ui",
        "runtime/local/ui/ui3d",
        "packages",
        "packages/agent"
    ]
    var ftSelectedPath: String = "runtime/local/ui/ui3d/coalesce-ui3d-zeron.coax"
    var ftScrollY: Float = 0.0
    var ftMaxScrollY: Float = 0.0
    var ftTypeahead: String = ""
    var ftLastTypeaheadAt: Double = 0.0
    var ftStickyScratch: [Int32] = Array(repeating: -1, count: Int(CUI3D_FILE_TREE_MAX_STICKY))
    var ftSourceSignature: String = ""

    // ---- 3. Unified & Split Diff Viewer ----
    static let diffCapacity: Int = 256
    var diffOpen: Bool = false
    var diffMode: UInt32 = CUI3D_DIFF_MODE_UNIFIED
    var diffScrollY: Int64 = 0
    var diffMaxScrollY: Int64 = 0
    var diffPanelRect: CGRect = .zero
    var diffRows: [cui3d_diff_row_spec_t] = []
    var diffMeta: [ZeronDiffRowMeta] = []
    var diffFenwickTree: [Int64] = Array(repeating: 0, count: diffCapacity + 1)
    var diffFenwickHeights: [Int64] = Array(repeating: 0, count: diffCapacity + 1)
    var diffTitle: String = "Workspace Diff"
    var diffSignature: String = ""

    // ---- 4. Binary Split Chat Panes (`<= 6` panes) ----
    var splitEnabled: Bool = false
    var splitNodes: [cui3d_split_node_t] = [
        cui3d_split_node_t(
            kind: CUI3D_SPLIT_KIND_HORIZ, pane_id: 0, left_child: 1, right_child: 2,
            ratio: 0.5, session_slot: 0, pad0: 0, pad1: 0
        ),
        cui3d_split_node_t(
            kind: CUI3D_SPLIT_KIND_LEAF, pane_id: 1, left_child: -1, right_child: -1,
            ratio: 0.5, session_slot: 0, pad0: 0, pad1: 0
        ),
        cui3d_split_node_t(
            kind: CUI3D_SPLIT_KIND_LEAF, pane_id: 2, left_child: -1, right_child: -1,
            ratio: 0.5, session_slot: 1, pad0: 0, pad1: 0
        )
    ]
    var splitFocusedPaneId: UInt32 = 1
    var splitDraggingSashNode: Int32 = -1
    var splitViewportV4: cui3d_core_v4_t = cui3d_core_v4_t(x: 0, y: 0, z: 0, w: 0)
    var splitOutPanes: [cui3d_split_pane_rect_t] = Array(repeating: cui3d_split_pane_rect_t(), count: Int(CUI3D_SPLIT_MAX_PANES))
    var splitOutSashes: [cui3d_split_sash_rect_t] = Array(repeating: cui3d_split_sash_rect_t(), count: Int(CUI3D_SPLIT_MAX_PANES))
    var splitPaneCount: UInt32 = 0
    var splitSashCount: UInt32 = 0

    // ---- 5. Dual-Channel Tail Streaming (`ZRN-A2`) ----
    static let tailCapacity: Int = 256
    var tailState = cui3d_tail_stream_state_t()
    var tailTree: [Int64] = Array(repeating: 0, count: tailCapacity + 1)
    var tailHeights: [Int64] = Array(repeating: 0, count: tailCapacity + 1)

    init() {
        resetTailStream(windowSize: CUI3D_TAIL_EXPANDED_WINDOW)
    }

    func resetTailStream(windowSize: UInt32 = CUI3D_TAIL_EXPANDED_WINDOW) {
        let cap = UInt32(Self.tailCapacity)
        tailTree.withUnsafeMutableBufferPointer { tBuf in
            tailHeights.withUnsafeMutableBufferPointer { hBuf in
                cui3d_zeron_bridge_tail_init(
                    &tailState,
                    tBuf.baseAddress, tBuf.count,
                    hBuf.baseAddress, hBuf.count,
                    cap,
                    windowSize
                )
            }
        }
    }

    @discardableResult
    func appendTailDelta(bytes: UInt32, lines: UInt32, draftHeightPx: UInt32) -> Bool {
        let cap = UInt32(Self.tailCapacity)
        return tailTree.withUnsafeMutableBufferPointer { tBuf in
            tailHeights.withUnsafeMutableBufferPointer { hBuf in
                cui3d_zeron_bridge_tail_append_delta(
                    &tailState,
                    tBuf.baseAddress, tBuf.count,
                    hBuf.baseAddress, hBuf.count,
                    cap,
                    bytes,
                    lines,
                    max(draftHeightPx, 1)
                )
            }
        }
    }

    @discardableResult
    func commitTailDraft(finalHeightPx: UInt32, foldedRowHeightPx: UInt32 = 28) -> Bool {
        let cap = UInt32(Self.tailCapacity)
        return tailTree.withUnsafeMutableBufferPointer { tBuf in
            tailHeights.withUnsafeMutableBufferPointer { hBuf in
                cui3d_zeron_bridge_tail_commit_draft(
                    &tailState,
                    tBuf.baseAddress, tBuf.count,
                    hBuf.baseAddress, hBuf.count,
                    cap,
                    max(finalHeightPx, 1),
                    foldedRowHeightPx
                )
            }
        }
    }

    func isTailTurnFolded(turnIdx: UInt32, totalTurns: UInt32) -> Bool {
        cui3d_zeron_bridge_tail_is_folded(turnIdx, totalTurns, tailState.window_size) != 0
    }

    func tailTotalHeightPx() -> Int64 {
        let cap = UInt32(Self.tailCapacity)
        return tailTree.withUnsafeBufferPointer { tBuf in
            cui3d_zeron_bridge_tail_total_height(&tailState, tBuf.baseAddress, tBuf.count, cap)
        }
    }
}

// MARK: - Thin Coax C11 Component Suite Engine Extension

extension PureGpuDesktopEngine {
    static func zeronHash(_ str: String) -> UInt64 {
        str.withCString { cstr in
            cui3d_bridge_fnv1a_64(cstr, strlen(cstr))
        }
    }

    /// Maps Wave C11 Coax text run style IDs (`0` = UI sans, `1` = mono code/stat) to Psionic font atlas styles.
    private static func mapZeronTextStyle(_ styleId: UInt32, monoStyle: Cui3dGlyphAtlas.Style = .monoCode) -> Cui3dGlyphAtlas.Style {
        switch styleId {
        case 0: return .sansSmall
        case 1: return monoStyle
        default: return Cui3dGlyphAtlas.Style(rawValue: Int(styleId)) ?? .sansSmall
        }
    }

    // MARK: - 1. Command Palette (`⌘K`)

    func buildCommandPaletteCatalog() -> [ZeronCommandItem] {
        var items: [ZeronCommandItem] = [
            // Irreducible Host Kernel Commands (always available)
            ZeronCommandItem(id: "kernel:plugins", scope: CUI3D_CMD_SCOPE_ACTIONS, label: "Plugins", shortcut: "Cmd+Shift+P", hash: Self.zeronHash("kernel:plugins")),
            ZeronCommandItem(id: "action:new-session", scope: CUI3D_CMD_SCOPE_ACTIONS, label: "New session", shortcut: "Cmd+N", hash: Self.zeronHash("action:new-session")),
            ZeronCommandItem(id: "action:sidebar", scope: CUI3D_CMD_SCOPE_ACTIONS, label: "Toggle Sidebar", shortcut: "Cmd+\\", hash: Self.zeronHash("action:sidebar")),
        ]
        if isPluginEnabled(DesktopPluginId.tbench) {
            items.append(ZeronCommandItem(id: "tbench:open", scope: CUI3D_CMD_SCOPE_TBENCH, label: "Terminal-Bench", shortcut: "^T", hash: Self.zeronHash("tbench:open")))
            items.append(ZeronCommandItem(id: "tbench:verify", scope: CUI3D_CMD_SCOPE_TBENCH, label: "Verify Terminal-Bench", shortcut: "", hash: Self.zeronHash("tbench:verify")))
            items.append(ZeronCommandItem(id: "tbench:stop", scope: CUI3D_CMD_SCOPE_TBENCH, label: "Stop Terminal-Bench", shortcut: "", hash: Self.zeronHash("tbench:stop")))
        }
        if isPluginEnabled(DesktopPluginId.files) {
            items.append(ZeronCommandItem(id: "action:diff", scope: CUI3D_CMD_SCOPE_ACTIONS, label: "Open Diff Viewer", shortcut: "Cmd+Shift+D", hash: Self.zeronHash("action:diff")))
            items.append(ZeronCommandItem(id: "action:files", scope: CUI3D_CMD_SCOPE_ACTIONS, label: "Toggle File Tree", shortcut: "Cmd+Shift+E", hash: Self.zeronHash("action:files")))
        }
        if isPluginEnabled(DesktopPluginId.split) {
            items.append(ZeronCommandItem(id: "action:split", scope: CUI3D_CMD_SCOPE_ACTIONS, label: "Split Chat Pane", shortcut: "Cmd+D", hash: Self.zeronHash("action:split")))
        }
        if isPluginEnabled(DesktopPluginId.fenixSandbox) {
            items.append(ZeronCommandItem(id: "repo:fenix-menu", scope: CUI3D_CMD_SCOPE_REPOS, label: "Fenix Repo Sandbox", shortcut: "", hash: Self.zeronHash("repo:fenix-menu")))
            items.append(ZeronCommandItem(id: "repo:fenix-diff", scope: CUI3D_CMD_SCOPE_REPOS, label: "Fenix CoW Diff", shortcut: "", hash: Self.zeronHash("repo:fenix-diff")))
            items.append(ZeronCommandItem(id: "repo:fenix-reset", scope: CUI3D_CMD_SCOPE_REPOS, label: "Reset Fenix CoW Overlay", shortcut: "", hash: Self.zeronHash("repo:fenix-reset")))
        }
        if isPluginEnabled(DesktopPluginId.coreSessionCommands) {
            items.append(ZeronCommandItem(id: "theme:psionic", scope: CUI3D_CMD_SCOPE_THEMES, label: "Theme: Psionic", shortcut: "Cmd+1", hash: Self.zeronHash("theme:psionic")))
            items.append(ZeronCommandItem(id: "theme:darklit", scope: CUI3D_CMD_SCOPE_THEMES, label: "Theme: Darklit", shortcut: "Cmd+2", hash: Self.zeronHash("theme:darklit")))
            items.append(ZeronCommandItem(id: "theme:arcade", scope: CUI3D_CMD_SCOPE_THEMES, label: "Theme: Arcade", shortcut: "Cmd+3", hash: Self.zeronHash("theme:arcade")))
        }
        // Include live daemon sessions (and demo mock sessions only in demo mode)
        if minimalChat.mode == .live {
            for (idx, sess) in recentSessions.prefix(12).enumerated() {
                let id = "live-session:\(idx)"
                let lbl = sess.title.isEmpty ? "Psionic Code Session" : sess.title
                items.append(ZeronCommandItem(id: id, scope: CUI3D_CMD_SCOPE_SESSIONS, label: lbl, shortcut: "\(sess.turns)t", hash: Self.zeronHash(id)))
            }
        } else {
            for grp in minimalChatSidebar.mockGroups {
                for sess in grp.items {
                    let id = "session:\(sess.id)"
                    let cmdLbl = (sess.id == "mock-oa-tbench") ? "vllm-deepseek TB 4.1 loop" : sess.title
                    items.append(ZeronCommandItem(
                        id: id,
                        scope: CUI3D_CMD_SCOPE_SESSIONS,
                        label: cmdLbl,
                        shortcut: grp.name,
                        hash: Self.zeronHash(id)
                    ))
                }
            }
        }
        return items
    }

    func refreshCommandPaletteResults() {
        let catalog = buildCommandPaletteCatalog()
        let q = zeronSuite.cmdQuery
        let scope = zeronSuite.cmdScope
        var scored: [(item: ZeronCommandItem, score: Int32, order: Int)] = []
        scored.reserveCapacity(catalog.count)
        for (idx, item) in catalog.enumerated() {
            if scope != CUI3D_CMD_SCOPE_ALL && item.scope != scope { continue }
            let sc: Int32 = q.withCString { qPtr in
                item.label.withCString { lPtr in
                    cui3d_zeron_bridge_cmd_fuzzy_score(qPtr, strlen(qPtr), lPtr, strlen(lPtr))
                }
            }
            if sc >= 0 {
                scored.append((item, sc, idx))
            }
        }
        scored.sort { a, b in
            if a.score != b.score { return a.score > b.score }
            return a.order < b.order
        }
        zeronSuite.cmdFilteredItems = scored.map(\.item)
        if zeronSuite.cmdFilteredItems.isEmpty {
            zeronSuite.cmdSelectedIndex = -1
        } else {
            let clamped = max(0, min(Int32(zeronSuite.cmdFilteredItems.count - 1), zeronSuite.cmdSelectedIndex))
            zeronSuite.cmdSelectedIndex = clamped
        }
    }

    func toggleCommandPalette() {
        if zeronSuite.cmdOpen {
            closeCommandPalette()
        } else {
            openCommandPalette(query: "")
        }
    }

    func openCommandPalette(query: String = "") {
        minimalChat.zeronAddMenuOpen = false
        minimalChat.zeronModelMenuOpen = false
        minimalChat.zeronContextHoverOpen = false
        minimalChat.zeronRepoMenuOpen = false
        tbenchWorkbench.close()
        zeronSuite.cmdOpen = true
        zeronSuite.cmdQuery = query
        zeronSuite.cmdScope = CUI3D_CMD_SCOPE_ALL
        zeronSuite.cmdSelectedIndex = 0
        refreshCommandPaletteResults()
    }

    func closeCommandPalette() {
        zeronSuite.cmdOpen = false
        zeronSuite.cmdModalRect = .zero
        zeronSuite.cmdAirlockRect = .zero
    }

    func setCommandPaletteQuery(_ query: String) {
        zeronSuite.cmdQuery = query
        zeronSuite.cmdSelectedIndex = 0
        refreshCommandPaletteResults()
    }

    func setCommandPaletteScope(_ scope: UInt32) {
        zeronSuite.cmdScope = min(scope, CUI3D_CMD_SCOPE_COUNT - 1)
        zeronSuite.cmdSelectedIndex = 0
        refreshCommandPaletteResults()
    }

    func stepCommandPaletteSelection(delta: Int32) {
        refreshCommandPaletteResults()
        let count = Int32(min(zeronSuite.cmdFilteredItems.count, 8))
        zeronSuite.cmdSelectedIndex = cui3d_zeron_bridge_cmd_step_selection(
            zeronSuite.cmdSelectedIndex,
            count,
            delta
        )
    }

    @discardableResult
    func executeCommandPaletteRow(at rowIndex: Int) -> Bool {
        refreshCommandPaletteResults()
        guard rowIndex >= 0 && rowIndex < zeronSuite.cmdFilteredItems.count else { return false }
        let item = zeronSuite.cmdFilteredItems[rowIndex]
        zeronSuite.cmdLastExecutedId = item.id
        closeCommandPalette()
        switch item.id {
        case "kernel:plugins":
            openPluginsControlCenter()
        case "tbench:open":
            openTBenchWorkbenchPicker(query: "")
        case "tbench:verify":
            submitMinimalChatPrompt("/tbench verify")
        case "tbench:stop":
            submitMinimalChatPrompt("/tbench stop")
        case "action:diff":
            toggleZeronDiffViewer()
        case "action:split":
            toggleZeronSplitPanes()
        case "action:files":
            minimalChatSidebar.isOpen = true
            minimalChatSidebar.activeTab = (minimalChatSidebar.activeTab == .files) ? .threads : .files
            if minimalChatSidebar.activeTab == .files {
                ensureZeronFileTreePopulated(force: false)
            }
        case "action:sidebar":
            minimalChatSidebar.isOpen.toggle()
        case "action:new-session":
            startNewLiveMinimalChatSession()
        case "repo:fenix-menu":
            minimalChat.zeronRepoMenuOpen = true
        case "repo:fenix-diff":
            openZeronDiffViewer()
        case "repo:fenix-reset":
            _ = tryHandleFenixSandboxCommand("reset repo")
        case "theme:psionic":
            theme = .psionic
            resetDesktopJarvisAccentToDefault()
        case "theme:darklit":
            theme = .darklit
            resetDesktopJarvisAccentToDefault()
        case "theme:arcade":
            theme = .arcade
            resetDesktopJarvisAccentToDefault()
        default:
            if item.id.hasPrefix("live-session:"), let idx = Int(item.id.dropFirst("live-session:".count)), idx < recentSessions.count {
                let realId = recentSessions[idx].id
                Task { @MainActor [weak self] in
                    await self?.openExistingZeratulSession(sessionId: realId)
                }
            } else if item.id.hasPrefix("session:") {
                let sid = String(item.id.dropFirst("session:".count))
                selectMockSidebarSession(id: sid)
            }
        }
        return true
    }

    @discardableResult
    func executeSelectedCommandPaletteItem() -> Bool {
        executeCommandPaletteRow(at: Int(zeronSuite.cmdSelectedIndex))
    }

    func renderZeronCommandPaletteOverlay(
        vw: Float,
        vh: Float,
        pushSlab: (Float, Float, Float, Float, SIMD4<Float>, SIMD4<Float>, SIMD4<Float>, Float, Float, Float, Float, Float, Float, Float, Float) -> Void,
        pushText: (String, Float, Float, Cui3dGlyphAtlas.Style, SIMD4<Float>, SIMD4<Float>, Float) -> Void,
        registerHit: (HitTarget, Float, Float, Float, Float, NSAccessibility.Role, String) -> Void
    ) {
        guard zeronSuite.cmdOpen else {
            zeronSuite.cmdModalRect = .zero
            zeronSuite.cmdAirlockRect = .zero
            return
        }
        refreshCommandPaletteResults()
        let visibleCount = min(zeronSuite.cmdFilteredItems.count, 8)
        let visU32 = UInt32(max(visibleCount, 1))
        let modalV4 = cui3d_zeron_bridge_cmd_modal_rect(vw, vh, visU32)
        let air = cui3d_zeron_bridge_cmd_airlock_rect(modalV4, 1)
        zeronSuite.cmdModalRect = CGRect(x: CGFloat(modalV4.x), y: CGFloat(modalV4.y), width: CGFloat(modalV4.z), height: CGFloat(modalV4.w))
        zeronSuite.cmdAirlockRect = CGRect(x: CGFloat(air.x_pt), y: CGFloat(air.y_pt), width: CGFloat(air.w_pt), height: CGFloat(air.h_pt))

        let pal = cui3d_desktop_bridge_palette(CUI3D_CORE_THEME_PSIONIC_UNN)
        var cur = cui3d_frame_cursors_t()
        var hdr = cui3d_core_slab_header_t()
        zeronSuite.coaxFrameSeq &+= 1
        cui3d_bridge_frame_begin(&cur, &hdr, zeronSuite.coaxFrameSeq, 1)

        let slabCap = zeronSuite.coaxSlabs.count
        let runCap = zeronSuite.coaxTextRuns.count
        let hitCap = zeronSuite.coaxHits.count
        let a11yCap = zeronSuite.coaxA11y.count
        let utf8Cap = zeronSuite.coaxUtf8.count

        let queryStr = zeronSuite.cmdQuery
        let rowsToEmit = Array(zeronSuite.cmdFilteredItems.prefix(8))
        let selIdx = zeronSuite.cmdSelectedIndex
        let activeScope = zeronSuite.cmdScope

        zeronSuite.coaxSlabs.withUnsafeMutableBufferPointer { slabBuf in
            zeronSuite.coaxTextRuns.withUnsafeMutableBufferPointer { runBuf in
                zeronSuite.coaxHits.withUnsafeMutableBufferPointer { hitBuf in
                    zeronSuite.coaxA11y.withUnsafeMutableBufferPointer { a11yBuf in
                        zeronSuite.coaxUtf8.withUnsafeMutableBufferPointer { utf8Buf in
                            _ = queryStr.withCString { qPtr in
                                cui3d_zeron_bridge_cmd_emit_frame(
                                    &cur, &hdr,
                                    slabBuf.baseAddress, slabCap,
                                    runBuf.baseAddress, runCap,
                                    hitBuf.baseAddress, hitCap,
                                    a11yBuf.baseAddress, a11yCap,
                                    utf8Buf.baseAddress, utf8Cap,
                                    pal, vw, vh, activeScope, visU32,
                                    qPtr, strlen(qPtr)
                                )
                            }
                            for (ri, item) in rowsToEmit.enumerated() {
                                let isSel: UInt32 = (Int32(ri) == selIdx) ? 1 : 0
                                _ = item.label.withCString { lPtr in
                                    item.shortcut.withCString { sPtr in
                                        cui3d_zeron_bridge_cmd_emit_row(
                                            &cur, &hdr,
                                            slabBuf.baseAddress, slabCap,
                                            runBuf.baseAddress, runCap,
                                            hitBuf.baseAddress, hitCap,
                                            a11yBuf.baseAddress, a11yCap,
                                            utf8Buf.baseAddress, utf8Cap,
                                            pal, modalV4, UInt32(ri), isSel,
                                            lPtr, strlen(lPtr), sPtr, strlen(sPtr),
                                            item.hash
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        // Enforce crisp backdrop dimming (0.78) and 100% opaque obsidian modal backing so Pass-2 slabs never ghost through.
        if cur.slab_count >= 1 {
            zeronSuite.coaxSlabs[0].fill_color.w = 0.78
        }
        if cur.slab_count >= 2 {
            zeronSuite.coaxSlabs[1].fill_color = cui3d_core_v4_t(x: 0.024, y: 0.048, z: 0.092, w: 1.0)
        }

        drainZeronDrawList(
            cur: cur,
            monoStyle: .monoStat,
            slabsUseXywhClip: true,
            boundsClip: SIMD4<Float>(0, 0, vw, vh),
            textRightInset: 0,
            pushSlab: pushSlab,
            pushText: pushText,
            registerHit: registerHit
        )
    }

    // MARK: - 2. Flat-Indexed File Tree (`Threads | Files` Sidebar Mode)

    func ensureZeronFileTreePopulated(force: Bool = false) {
        let s = fenixSandbox.summary
        let sig = "\(s.repo):\(s.shortSha):\(s.fileCount):\(s.modifiedCount):\(s.addedCount):\(s.deletedCount)"
        if !force && !zeronSuite.ftEntries.isEmpty && zeronSuite.ftSourceSignature == sig {
            recomputeZeronFileTreeRollup()
            return
        }
        zeronSuite.ftSourceSignature = sig

        // Curated deep OpenAgents hierarchy (5 levels deep) + live Fenix CoW dirty overlays when mounted
        var pathStatus: [(path: String, status: UInt32)] = [
            ("apps/psionic-desktop/build.sh", CUI3D_FILE_GIT_MODIFIED),
            ("apps/psionic-desktop/macos/Bridge.h", CUI3D_FILE_GIT_MODIFIED),
            ("apps/psionic-desktop/macos/Sources/PureGpuDesktopApp.swift", CUI3D_FILE_GIT_MODIFIED),
            ("apps/psionic-desktop/macos/Sources/PureGpuZeronSidebar.swift", CUI3D_FILE_GIT_MODIFIED),
            ("apps/psionic-desktop/macos/Sources/PureGpuZeronSuiteHost.swift", CUI3D_FILE_GIT_ADDED),
            ("apps/psionic-desktop/linux/src/DesktopEngine.cpp", CUI3D_FILE_GIT_MODIFIED),
            ("runtime/local/ui/ui3d/coalesce-ui3d-zeron.coax", CUI3D_FILE_GIT_ADDED),
            ("runtime/local/ui/ui3d/coalesce-ui3d-zeron-bridge.h", CUI3D_FILE_GIT_ADDED),
            ("runtime/local/ui/ui3d/command_palette.coax", CUI3D_FILE_GIT_CLEAN),
            ("runtime/local/ui/ui3d/file_tree.coax", CUI3D_FILE_GIT_CLEAN),
            ("runtime/local/ui/ui3d/diff_viewer.coax", CUI3D_FILE_GIT_CLEAN),
            ("runtime/local/ui/ui3d/split_panes.coax", CUI3D_FILE_GIT_CLEAN),
            ("runtime/local/ui/ui3d/tail_stream.coax", CUI3D_FILE_GIT_CLEAN),
            ("packages/agent/src/tbench/tbenchPareto.ts", CUI3D_FILE_GIT_CLEAN),
            ("AGENTS.md", CUI3D_FILE_GIT_CLEAN),
            ("INVARIANTS.md", CUI3D_FILE_GIT_CLEAN),
        ]

        // Incorporate real Fenix CoW overlay dirty files if mounted
        let fenixDiff = fenixSandbox.workspace.computeWorkspaceDiff()
        if fenixDiff.changedFiles > 0 {
            var existing = Set(pathStatus.map(\.path))
            for rawLine in fenixDiff.summary.split(separator: "\n").prefix(12) {
                let parts = rawLine.split(separator: " ", maxSplits: 1)
                guard parts.count == 2 else { continue }
                let tag = String(parts[0])
                let path = String(parts[1])
                let code: UInt32 = (tag == "A") ? CUI3D_FILE_GIT_ADDED : ((tag == "D") ? CUI3D_FILE_GIT_DELETED : CUI3D_FILE_GIT_MODIFIED)
                if existing.contains(path) {
                    if let i = pathStatus.firstIndex(where: { $0.path == path }) {
                        pathStatus[i].status = code
                    }
                } else {
                    pathStatus.append((path, code))
                    existing.insert(path)
                }
            }
        }

        // Build deterministic pre-order flat tree (`parent_index < child_index`) rooted at repo directory
        final class TreeNode {
            let name: String
            let path: String
            let isDir: Bool
            var status: UInt32
            var children: [TreeNode] = []
            init(name: String, path: String, isDir: Bool, status: UInt32) {
                self.name = name; self.path = path; self.isDir = isDir; self.status = status
            }
        }
        let repoRootName = s.repo.split(separator: "/").last.map(String.init) ?? "openagents"
        let root = TreeNode(name: repoRootName, path: "openagents", isDir: true, status: CUI3D_FILE_GIT_CLEAN)

        for entry in pathStatus {
            let comps = entry.path.split(separator: "/").map(String.init)
            var cur = root
            var accumPath = ""
            for (ci, comp) in comps.enumerated() {
                accumPath = accumPath.isEmpty ? comp : "\(accumPath)/\(comp)"
                let isLeaf = (ci == comps.count - 1)
                if let found = cur.children.first(where: { $0.name == comp && $0.isDir == !isLeaf }) {
                    if isLeaf { found.status = entry.status }
                    cur = found
                } else {
                    let child = TreeNode(name: comp, path: accumPath, isDir: !isLeaf, status: isLeaf ? entry.status : CUI3D_FILE_GIT_CLEAN)
                    cur.children.append(child)
                    cur = child
                }
            }
        }

        func sortRecursive(_ n: TreeNode) {
            n.children.sort { a, b in
                if a.isDir != b.isDir { return a.isDir && !b.isDir }
                return a.name.localizedCaseInsensitiveCompare(b.name) == .orderedAscending
            }
            for c in n.children { sortRecursive(c) }
        }
        sortRecursive(root)

        var flatEntries: [cui3d_file_tree_entry_t] = []
        var flatMeta: [ZeronFileTreeNodeMeta] = []
        func flatten(_ n: TreeNode, parentIdx: Int32, depth: UInt32) {
            let myIdx = Int32(flatEntries.count)
            let isExpanded: UInt32 = (n.isDir && zeronSuite.ftExpandedPaths.contains(n.path)) ? 1 : 0
            flatEntries.append(cui3d_file_tree_entry_t(
                parent_index: parentIdx,
                depth: depth,
                is_dir: n.isDir ? 1 : 0,
                expanded: isExpanded,
                git_status: n.status,
                rollup_status: 0,
                name_hash: Self.zeronHash(n.path)
            ))
            flatMeta.append(ZeronFileTreeNodeMeta(path: n.path, name: n.name))
            for c in n.children {
                flatten(c, parentIdx: myIdx, depth: depth + 1)
            }
        }
        flatten(root, parentIdx: -1, depth: 0)

        zeronSuite.ftEntries = flatEntries
        zeronSuite.ftMeta = flatMeta
        recomputeZeronFileTreeRollup()
    }

    func recomputeZeronFileTreeRollup() {
        let count = UInt32(zeronSuite.ftEntries.count)
        guard count > 0 else { return }
        zeronSuite.ftEntries.withUnsafeMutableBufferPointer { buf in
            cui3d_zeron_bridge_ft_rollup_status(buf.baseAddress, buf.count, count)
        }
    }

    func handleZeronFileTreeRowClick(flatIndex: Int) {
        guard flatIndex >= 0 && flatIndex < zeronSuite.ftEntries.count && flatIndex < zeronSuite.ftMeta.count else { return }
        let meta = zeronSuite.ftMeta[flatIndex]
        zeronSuite.ftSelectedPath = meta.path
        if zeronSuite.ftEntries[flatIndex].is_dir != 0 {
            let nextExp: UInt32 = (zeronSuite.ftEntries[flatIndex].expanded != 0) ? 0 : 1
            zeronSuite.ftEntries[flatIndex].expanded = nextExp
            if nextExp != 0 {
                zeronSuite.ftExpandedPaths.insert(meta.path)
            } else {
                zeronSuite.ftExpandedPaths.remove(meta.path)
            }
        } else {
            // Clicking a file opens/previews it in the Wave C11 Diff/File Viewer!
            openZeronDiffViewer(focusPath: meta.path)
        }
    }

    func handleZeronFileTreeTypeaheadChar(_ ch: String) {
        let elapsedMs = Float((simClock - zeronSuite.ftLastTypeaheadAt) * 1000.0)
        if cui3d_zeron_bridge_ft_typeahead_should_reset(elapsedMs) {
            zeronSuite.ftTypeahead = ""
        }
        zeronSuite.ftLastTypeaheadAt = simClock
        zeronSuite.ftTypeahead += ch
        let pref = zeronSuite.ftTypeahead
        let count = UInt32(zeronSuite.ftEntries.count)
        let visCount = zeronSuite.ftEntries.withUnsafeBufferPointer { buf in
            cui3d_zeron_bridge_ft_visible_count(buf.baseAddress, buf.count, count)
        }
        for rank in 0..<visCount {
            let flatIdx = zeronSuite.ftEntries.withUnsafeBufferPointer { buf in
                cui3d_zeron_bridge_ft_nth_visible(buf.baseAddress, buf.count, count, rank)
            }
            guard flatIdx >= 0 && Int(flatIdx) < zeronSuite.ftMeta.count else { continue }
            let name = zeronSuite.ftMeta[Int(flatIdx)].name
            let matched = pref.withCString { pPtr in
                name.withCString { nPtr in
                    cui3d_zeron_bridge_ft_prefix_match(pPtr, strlen(pPtr), nPtr, strlen(nPtr))
                }
            }
            if matched {
                zeronSuite.ftSelectedPath = zeronSuite.ftMeta[Int(flatIdx)].path
                break
            }
        }
    }

    func renderZeronFileTreeSidebarContent(
        m: cui3d_sidebar_metrics_t,
        pal: cui3d_palette_t,
        vw: Float,
        listTopY: Float,
        pushSlab: (Float, Float, Float, Float, SIMD4<Float>, SIMD4<Float>, SIMD4<Float>, Float, Float, Float, Float, Float, Float, Float, Float) -> Void,
        pushText: (String, Float, Float, Cui3dGlyphAtlas.Style, SIMD4<Float>, SIMD4<Float>, Float) -> Void,
        registerHit: (HitTarget, Float, Float, Float, Float, NSAccessibility.Role, String) -> Void
    ) {
        ensureZeronFileTreePopulated(force: false)
        let count = UInt32(zeronSuite.ftEntries.count)
        guard count > 0 else { return }

        let listH = max(40.0, m.list_bottom - listTopY)
        let visCount = zeronSuite.ftEntries.withUnsafeBufferPointer { buf in
            cui3d_zeron_bridge_ft_visible_count(buf.baseAddress, buf.count, count)
        }
        let totalContentH = Float(visCount) * CUI3D_FILE_TREE_ROW_H
        zeronSuite.ftMaxScrollY = max(0.0, totalContentH - listH)
        zeronSuite.ftScrollY = max(0.0, min(zeronSuite.ftMaxScrollY, zeronSuite.ftScrollY))

        let stickyCount: UInt32 = zeronSuite.ftEntries.withUnsafeBufferPointer { eBuf in
            zeronSuite.ftStickyScratch.withUnsafeMutableBufferPointer { sBuf in
                cui3d_zeron_bridge_ft_sticky_ancestors(
                    eBuf.baseAddress, eBuf.count, count,
                    zeronSuite.ftScrollY,
                    sBuf.baseAddress, sBuf.count
                )
            }
        }
        let stickyH = Float(stickyCount) * CUI3D_FILE_TREE_ROW_H
        let bodyTopY = listTopY + stickyH

        var cur = cui3d_frame_cursors_t()
        var hdr = cui3d_core_slab_header_t()
        zeronSuite.coaxFrameSeq &+= 1
        cui3d_bridge_frame_begin(&cur, &hdr, zeronSuite.coaxFrameSeq, 1)

        let slabCap = zeronSuite.coaxSlabs.count
        let runCap = zeronSuite.coaxTextRuns.count
        let hitCap = zeronSuite.coaxHits.count
        let a11yCap = zeronSuite.coaxA11y.count
        let utf8Cap = zeronSuite.coaxUtf8.count
        let rowX = m.inner_x
        let rowW = m.inner_w
        let bodyClip = cui3d_core_v4_t(
            x: max(0.0, m.panel_x + 2.0),
            y: bodyTopY,
            z: min(vw, m.panel_x + m.panel_w - 2.0),
            w: m.list_bottom
        )
        let stickyClip = cui3d_core_v4_t(
            x: max(0.0, m.panel_x + 2.0),
            y: listTopY,
            z: min(vw, m.panel_x + m.panel_w - 2.0),
            w: bodyTopY
        )

        // Emit scrollable visible rows first, then sticky ancestor headers on top
        let firstRank = UInt32(max(0, Int(floor(zeronSuite.ftScrollY / CUI3D_FILE_TREE_ROW_H))))
        let maxVisibleInView = UInt32(ceil(listH / CUI3D_FILE_TREE_ROW_H)) + 2
        let endRank = min(visCount, firstRank + maxVisibleInView)

        zeronSuite.coaxSlabs.withUnsafeMutableBufferPointer { slabBuf in
            zeronSuite.coaxTextRuns.withUnsafeMutableBufferPointer { runBuf in
                zeronSuite.coaxHits.withUnsafeMutableBufferPointer { hitBuf in
                    zeronSuite.coaxA11y.withUnsafeMutableBufferPointer { a11yBuf in
                        zeronSuite.coaxUtf8.withUnsafeMutableBufferPointer { utf8Buf in
                            for rank in firstRank..<endRank {
                                let flatIdx = zeronSuite.ftEntries.withUnsafeBufferPointer { eBuf in
                                    cui3d_zeron_bridge_ft_nth_visible(eBuf.baseAddress, eBuf.count, count, rank)
                                }
                                guard flatIdx >= 0 && Int(flatIdx) < zeronSuite.ftEntries.count else { continue }
                                let entry = zeronSuite.ftEntries[Int(flatIdx)]
                                let meta = zeronSuite.ftMeta[Int(flatIdx)]
                                let ry = listTopY + Float(rank) * CUI3D_FILE_TREE_ROW_H - zeronSuite.ftScrollY
                                if ry < bodyTopY - 0.5 || ry + CUI3D_FILE_TREE_ROW_H > m.list_bottom + 0.5 { continue }
                                let isSel: UInt32 = (meta.path == zeronSuite.ftSelectedPath) ? 1 : 0
                                _ = meta.name.withCString { nPtr in
                                    cui3d_zeron_bridge_ft_emit_row(
                                        &cur, &hdr,
                                        slabBuf.baseAddress, slabCap,
                                        runBuf.baseAddress, runCap,
                                        hitBuf.baseAddress, hitCap,
                                        a11yBuf.baseAddress, a11yCap,
                                        utf8Buf.baseAddress, utf8Cap,
                                        pal, entry, flatIdx, rowX, ry, rowW, bodyClip, isSel,
                                        nPtr, strlen(nPtr)
                                    )
                                }
                            }

                            if stickyCount > 0 {
                                // Solid backing slab behind sticky ancestor stack
                                let stickyBg = cui3d_core_instance_t(
                                    rect: cui3d_core_v4_t(x: m.panel_x + 3.0, y: listTopY, z: m.panel_w - 6.0, w: stickyH),
                                    clip_rect: stickyClip,
                                    fill_color: pal.card_bg,
                                    accent_color: pal.border_subtle,
                                    params: cui3d_core_v4_t(x: 4.0, y: 0, z: 0, w: 12.0),
                                    extra: cui3d_core_v4_t(x: 0, y: 0, z: 0.45, w: 0)
                                )
                                _ = cui3d_bridge_emit_slab(&cur, &hdr, slabBuf.baseAddress, slabCap, stickyBg)

                                for si in 0..<Int(stickyCount) {
                                    let ancIdx = zeronSuite.ftStickyScratch[si]
                                    guard ancIdx >= 0 && Int(ancIdx) < zeronSuite.ftEntries.count else { continue }
                                    let entry = zeronSuite.ftEntries[Int(ancIdx)]
                                    let meta = zeronSuite.ftMeta[Int(ancIdx)]
                                    let sy = listTopY + Float(si) * CUI3D_FILE_TREE_ROW_H
                                    _ = meta.name.withCString { nPtr in
                                        cui3d_zeron_bridge_ft_emit_row(
                                            &cur, &hdr,
                                            slabBuf.baseAddress, slabCap,
                                            runBuf.baseAddress, runCap,
                                            hitBuf.baseAddress, hitCap,
                                            a11yBuf.baseAddress, a11yCap,
                                            utf8Buf.baseAddress, utf8Cap,
                                            pal, entry, ancIdx, rowX, sy, rowW, stickyClip, 0,
                                            nPtr, strlen(nPtr)
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        drainZeronDrawList(
            cur: cur,
            monoStyle: .monoStat,
            slabsUseXywhClip: false,
            boundsClip: SIMD4<Float>(max(0.0, m.panel_x + 2.0), listTopY, min(vw, m.panel_x + m.panel_w - 2.0), m.list_bottom),
            textRightInset: 22.0,
            pushSlab: pushSlab,
            pushText: pushText,
            registerHit: registerHit
        )
    }

    // MARK: - 3. Unified & Split Diff Viewer

    func toggleZeronDiffViewer() {
        if zeronSuite.diffOpen {
            zeronSuite.diffOpen = false
            zeronSuite.diffPanelRect = .zero
        } else {
            openZeronDiffViewer()
        }
    }

    func openZeronDiffViewer(focusPath: String? = nil) {
        zeronSuite.cmdOpen = false
        tbenchWorkbench.close()
        minimalChat.zeronRepoMenuOpen = false
        minimalChat.zeronAddMenuOpen = false
        minimalChat.zeronModelMenuOpen = false
        zeronSuite.diffOpen = true
        zeronSuite.diffScrollY = 0
        populateZeronDiffViewer(focusPath: focusPath)
    }

    func toggleZeronDiffMode() {
        zeronSuite.diffMode = (zeronSuite.diffMode == CUI3D_DIFF_MODE_UNIFIED)
            ? CUI3D_DIFF_MODE_SPLIT
            : CUI3D_DIFF_MODE_UNIFIED
    }

    func populateZeronDiffViewer(focusPath: String? = nil) {
        var rows: [cui3d_diff_row_spec_t] = []
        var meta: [ZeronDiffRowMeta] = []

        func addRow(kind: UInt32, oldL: UInt32, newL: UInt32, fileIdx: UInt32, add: UInt32, del: UInt32, h: UInt32, lineNum: String, code: String, path: String, stats: String) {
            guard rows.count < PureGpuZeronSuiteState.diffCapacity else { return }
            rows.append(cui3d_diff_row_spec_t(
                kind: kind, old_line: oldL, new_line: newL, file_index: fileIdx,
                additions: add, deletions: del, height_px: h, flags: 0
            ))
            meta.append(ZeronDiffRowMeta(lineNum: lineNum, code: code, filePath: path, statsLabel: stats))
        }

        // File 0: Coax Zeron Component Suite C11 bridge diff
        let f0 = focusPath ?? "runtime/local/ui/ui3d/coalesce-ui3d-zeron.coax"
        addRow(kind: CUI3D_DIFF_LINE_FILE_HDR, oldL: 0, newL: 0, fileIdx: 0, add: 8, del: 3, h: 36,
               lineNum: "", code: f0, path: f0, stats: "+8 -3")
        addRow(kind: CUI3D_DIFF_LINE_HUNK, oldL: 18, newL: 18, fileIdx: 0, add: 0, del: 0, h: 24,
               lineNum: "@@", code: "@@ -18,9 +18,14 @@ cui3d_zeron_cmd_fuzzy_score & split_compute_rects", path: f0, stats: "+8 -3")
        addRow(kind: CUI3D_DIFF_LINE_CONTEXT, oldL: 19, newL: 19, fileIdx: 0, add: 0, del: 0, h: 22,
               lineNum: "19", code: "cui3d_zeron_cmd_fuzzy_score :: (query: [] const u8, label: [] const u8) -> s32 {", path: f0, stats: "+8 -3")
        addRow(kind: CUI3D_DIFF_LINE_REMOVED, oldL: 20, newL: 0, fileIdx: 0, add: 0, del: 1, h: 22,
               lineNum: "20", code: "-  return legacy_substring_scan(query, label);", path: f0, stats: "+8 -3")
        addRow(kind: CUI3D_DIFF_LINE_ADDED, oldL: 0, newL: 20, fileIdx: 0, add: 1, del: 0, h: 22,
               lineNum: "20", code: "+  return cmd_fuzzy_score(query, label); // Tier1 prefix > Tier2 acronym > Tier3", path: f0, stats: "+8 -3")
        addRow(kind: CUI3D_DIFF_LINE_CONTEXT, oldL: 21, newL: 21, fileIdx: 0, add: 0, del: 0, h: 22,
               lineNum: "21", code: "}", path: f0, stats: "+8 -3")
        addRow(kind: CUI3D_DIFF_LINE_REMOVED, oldL: 24, newL: 0, fileIdx: 0, add: 0, del: 1, h: 22,
               lineNum: "24", code: "-  // Full O(N) relayout on every streamed token delta", path: f0, stats: "+8 -3")
        addRow(kind: CUI3D_DIFF_LINE_ADDED, oldL: 0, newL: 24, fileIdx: 0, add: 1, del: 0, h: 22,
               lineNum: "24", code: "+  // O(log N) single tail Fenwick slot update (full_relayout_count == 0)", path: f0, stats: "+8 -3")
        addRow(kind: CUI3D_DIFF_LINE_REMOVED, oldL: 25, newL: 0, fileIdx: 0, add: 0, del: 1, h: 22,
               lineNum: "25", code: "-  relayout_all_transcript_turns(state);", path: f0, stats: "+8 -3")
        addRow(kind: CUI3D_DIFF_LINE_ADDED, oldL: 0, newL: 25, fileIdx: 0, add: 1, del: 0, h: 22,
               lineNum: "25", code: "+  fenwick_set_height(tree, heights, cap, tail_slot, cast(s64)safe_h);", path: f0, stats: "+8 -3")
        addRow(kind: CUI3D_DIFF_LINE_ADDED, oldL: 0, newL: 26, fileIdx: 0, add: 1, del: 0, h: 22,
               lineNum: "26", code: "+  st[0].tail_fenwick_updates = st[0].tail_fenwick_updates + 1;", path: f0, stats: "+8 -3")
        addRow(kind: CUI3D_DIFF_LINE_CONTEXT, oldL: 27, newL: 27, fileIdx: 0, add: 0, del: 0, h: 22,
               lineNum: "27", code: "  return true;", path: f0, stats: "+8 -3")

        // File 1: Swift Thin Host Wiring
        let f1 = "apps/psionic-desktop/macos/Sources/PureGpuZeronSuiteHost.swift"
        addRow(kind: CUI3D_DIFF_LINE_FILE_HDR, oldL: 0, newL: 0, fileIdx: 1, add: 5, del: 1, h: 36,
               lineNum: "", code: f1, path: f1, stats: "+5 -1")
        addRow(kind: CUI3D_DIFF_LINE_HUNK, oldL: 1, newL: 1, fileIdx: 1, add: 0, del: 0, h: 24,
               lineNum: "@@", code: "@@ -1,4 +1,8 @@ Thin Metal Pass 2/3 drainer for cui3d_zeron_bridge_*", path: f1, stats: "+5 -1")
        addRow(kind: CUI3D_DIFF_LINE_REMOVED, oldL: 2, newL: 0, fileIdx: 1, add: 0, del: 1, h: 22,
               lineNum: "2", code: "-  // Swift computed split pane layout locally", path: f1, stats: "+5 -1")
        addRow(kind: CUI3D_DIFF_LINE_ADDED, oldL: 0, newL: 2, fileIdx: 1, add: 1, del: 0, h: 22,
               lineNum: "2", code: "+  let panes = cui3d_zeron_bridge_split_compute_rects(nodes, count, 0, vp, ...)", path: f1, stats: "+5 -1")
        addRow(kind: CUI3D_DIFF_LINE_ADDED, oldL: 0, newL: 3, fileIdx: 1, add: 1, del: 0, h: 22,
               lineNum: "3", code: "+  _ = cui3d_zeron_bridge_split_emit_chrome(&cur, &hdr, slabs, hits, ...)", path: f1, stats: "+5 -1")
        addRow(kind: CUI3D_DIFF_LINE_ADDED, oldL: 0, newL: 4, fileIdx: 1, add: 1, del: 0, h: 22,
               lineNum: "4", code: "+  _ = cui3d_zeron_bridge_diff_emit_header(&cur, &hdr, slabs, runs, ...)", path: f1, stats: "+5 -1")
        addRow(kind: CUI3D_DIFF_LINE_CONTEXT, oldL: 5, newL: 5, fileIdx: 1, add: 0, del: 0, h: 22,
               lineNum: "5", code: "  drainZeronDrawList(cur: cur, monoStyle: .monoCode, ...)", path: f1, stats: "+5 -1")

        zeronSuite.diffRows = rows
        zeronSuite.diffMeta = meta
        zeronSuite.diffFenwickTree = Array(repeating: 0, count: PureGpuZeronSuiteState.diffCapacity + 1)
        zeronSuite.diffFenwickHeights = Array(repeating: 0, count: PureGpuZeronSuiteState.diffCapacity + 1)

        let rowCount = UInt32(rows.count)
        zeronSuite.diffFenwickTree.withUnsafeMutableBufferPointer { tBuf in
            zeronSuite.diffFenwickHeights.withUnsafeMutableBufferPointer { hBuf in
                for (i, r) in rows.enumerated() {
                    cui3d_zeron_bridge_diff_set_row(
                        tBuf.baseAddress, tBuf.count,
                        hBuf.baseAddress, hBuf.count,
                        rowCount, UInt32(i), r.height_px
                    )
                }
            }
        }
    }

    func renderZeronDiffViewerPane(
        canvasLeft: Float,
        canvasW: Float,
        topY: Float,
        bottomY: Float,
        fadeA: Float,
        fullClip: SIMD4<Float>,
        pushSlab: (Float, Float, Float, Float, SIMD4<Float>, SIMD4<Float>, SIMD4<Float>, Float, Float, Float, Float, Float, Float, Float, Float) -> Void,
        pushText: (String, Float, Float, Cui3dGlyphAtlas.Style, SIMD4<Float>, SIMD4<Float>, Float) -> Void,
        registerHit: (HitTarget, Float, Float, Float, Float, NSAccessibility.Role, String) -> Void
    ) {
        guard zeronSuite.diffOpen else {
            zeronSuite.diffPanelRect = .zero
            return
        }
        if zeronSuite.diffRows.isEmpty {
            populateZeronDiffViewer()
        }

        let pad: Float = 16.0
        let panelX = canvasLeft + pad
        let panelY = topY + 4.0
        let panelW = max(360.0, canvasW - pad * 2.0)
        let panelH = max(220.0, bottomY - panelY - 8.0)
        zeronSuite.diffPanelRect = CGRect(x: CGFloat(panelX), y: CGFloat(panelY), width: CGFloat(panelW), height: CGFloat(panelH))

        // Outer Psionic Mode-1 switchglass frame + title strip with Close button
        pushSlab(
            panelX, panelY, panelW, panelH,
            fullClip,
            ZeronDark.withAlpha(ZeronDark.menuSolid, 0.96 * fadeA),
            ZeronDark.withAlpha(ZeronDark.borderStrong, fadeA),
            10, 0, 0, 12, 1.0, 0, 0.92, 0
        )
        let closeW: Float = 54.0
        let closeX = panelX + panelW - closeW - 10.0
        let closeY = panelY + 8.0
        let closeHov = (currentHoveredHit == .zeronDiffClose)
        pushSlab(
            closeX, closeY, closeW, 22.0,
            fullClip,
            ZeronDark.withAlpha(closeHov ? ZeronDark.hoverWash : ZeronDark.surfaceBase, fadeA),
            ZeronDark.withAlpha(closeHov ? ZeronDark.accentBright : ZeronDark.border, fadeA),
            5, 0, closeHov ? 0.35 : 0, 12, 2.0, 0, 0.80, 0
        )
        pushText("Close", closeX + 11.0, closeY + 15.0, .sansSmall, ZeronDark.withAlpha(ZeronDark.textSecondary, fadeA), fullClip, 0)
        registerHit(.zeronDiffClose, closeX, closeY, closeW, 22.0, .button, "Close Diff Viewer")

        let modeLbl = (zeronSuite.diffMode == CUI3D_DIFF_MODE_SPLIT) ? "Side-by-Side Split" : "Unified"
        pushText("Diff Viewer · \(modeLbl)", panelX + 14.0, panelY + 23.0, .sansBold, ZeronDark.withAlpha(ZeronDark.textPrimary, fadeA), fullClip, 0)

        let rowCount = UInt32(zeronSuite.diffRows.count)
        let totalH = zeronSuite.diffFenwickTree.withUnsafeBufferPointer { tBuf in
            cui3d_zeron_bridge_diff_total_height(tBuf.baseAddress, tBuf.count, rowCount)
        }
        let headerY = panelY + 38.0
        let headerH: Float = 36.0
        let bodyY = headerY + headerH + 6.0
        let bodyH = max(80.0, panelY + panelH - bodyY - 10.0)
        zeronSuite.diffMaxScrollY = max(0, totalH - Int64(bodyH))
        zeronSuite.diffScrollY = max(0, min(zeronSuite.diffMaxScrollY, zeronSuite.diffScrollY))

        let firstVis = zeronSuite.diffFenwickTree.withUnsafeBufferPointer { tBuf in
            cui3d_zeron_bridge_diff_first_visible(tBuf.baseAddress, tBuf.count, rowCount, zeronSuite.diffScrollY)
        }
        let stickyIdx = zeronSuite.diffRows.withUnsafeBufferPointer { rBuf in
            cui3d_zeron_bridge_diff_sticky_header(rBuf.baseAddress, rBuf.count, rowCount, max(firstVis, 0))
        }
        let hdrMeta = (stickyIdx >= 0 && Int(stickyIdx) < zeronSuite.diffMeta.count)
            ? zeronSuite.diffMeta[Int(stickyIdx)]
            : (zeronSuite.diffMeta.first ?? ZeronDiffRowMeta(lineNum: "", code: "", filePath: "diff", statsLabel: ""))

        let pal = cui3d_desktop_bridge_palette(CUI3D_CORE_THEME_PSIONIC_UNN)
        var cur = cui3d_frame_cursors_t()
        var hdr = cui3d_core_slab_header_t()
        zeronSuite.coaxFrameSeq &+= 1
        cui3d_bridge_frame_begin(&cur, &hdr, zeronSuite.coaxFrameSeq, 1)

        let slabCap = zeronSuite.coaxSlabs.count
        let runCap = zeronSuite.coaxTextRuns.count
        let hitCap = zeronSuite.coaxHits.count
        let a11yCap = zeronSuite.coaxA11y.count
        let utf8Cap = zeronSuite.coaxUtf8.count

        let innerX = panelX + 10.0
        let innerW = max(120.0, panelW - 20.0)
        let headerRect = cui3d_core_v4_t(x: innerX, y: headerY, z: innerW, w: headerH)
        let bodyClip = cui3d_core_v4_t(x: innerX, y: bodyY, z: innerX + innerW, w: bodyY + bodyH)
        let cols = cui3d_zeron_bridge_diff_column_rects(innerX, innerW, zeronSuite.diffMode)

        // Draw subtle center divider in Split mode
        if zeronSuite.diffMode == CUI3D_DIFF_MODE_SPLIT {
            pushSlab(
                cols.x + cols.y + 1.5, bodyY, 1.0, bodyH,
                fullClip,
                ZeronDark.withAlpha(ZeronDark.borderSubtle, fadeA),
                .zero, 0, 0, 0, 6, 0, 0, 0, 0
            )
        }

        var headerCur = cui3d_frame_cursors_t()
        var headerHdr = cui3d_core_slab_header_t()
        zeronSuite.coaxFrameSeq &+= 1
        cui3d_bridge_frame_begin(&headerCur, &headerHdr, zeronSuite.coaxFrameSeq, 1)

        zeronSuite.coaxSlabs.withUnsafeMutableBufferPointer { slabBuf in
            zeronSuite.coaxTextRuns.withUnsafeMutableBufferPointer { runBuf in
                zeronSuite.coaxHits.withUnsafeMutableBufferPointer { hitBuf in
                    zeronSuite.coaxA11y.withUnsafeMutableBufferPointer { a11yBuf in
                        zeronSuite.coaxUtf8.withUnsafeMutableBufferPointer { utf8Buf in
                            _ = hdrMeta.filePath.withCString { fpPtr in
                                hdrMeta.statsLabel.withCString { stPtr in
                                    cui3d_zeron_bridge_diff_emit_header(
                                        &headerCur, &headerHdr,
                                        slabBuf.baseAddress, slabCap,
                                        runBuf.baseAddress, runCap,
                                        hitBuf.baseAddress, hitCap,
                                        a11yBuf.baseAddress, a11yCap,
                                        utf8Buf.baseAddress, utf8Cap,
                                        pal, headerRect, zeronSuite.diffMode,
                                        fpPtr, strlen(fpPtr), stPtr, strlen(stPtr)
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
        drainZeronDrawList(
            cur: headerCur,
            monoStyle: .monoCode,
            slabsUseXywhClip: true,
            boundsClip: SIMD4<Float>(innerX, headerY, innerX + innerW, headerY + headerH),
            textRightInset: 0,
            pushSlab: pushSlab,
            pushText: pushText,
            registerHit: registerHit
        )

        zeronSuite.coaxFrameSeq &+= 1
        cui3d_bridge_frame_begin(&cur, &hdr, zeronSuite.coaxFrameSeq, 1)

        zeronSuite.coaxSlabs.withUnsafeMutableBufferPointer { slabBuf in
            zeronSuite.coaxTextRuns.withUnsafeMutableBufferPointer { runBuf in
                zeronSuite.coaxHits.withUnsafeMutableBufferPointer { _ in
                    zeronSuite.coaxA11y.withUnsafeMutableBufferPointer { _ in
                        zeronSuite.coaxUtf8.withUnsafeMutableBufferPointer { utf8Buf in
                            var rowY = bodyY - Float(zeronSuite.diffScrollY)
                            var ri = 0
                            while ri < zeronSuite.diffRows.count {
                                let row = zeronSuite.diffRows[ri]
                                let rm = zeronSuite.diffMeta[ri]
                                let rowH = max(Float(row.height_px), 18.0)

                                // In Split mode, pair adjacent REMOVED (left) + ADDED (right) rows on the same Y line!
                                if zeronSuite.diffMode == CUI3D_DIFF_MODE_SPLIT,
                                   row.kind == CUI3D_DIFF_LINE_REMOVED,
                                   ri + 1 < zeronSuite.diffRows.count,
                                   zeronSuite.diffRows[ri + 1].kind == CUI3D_DIFF_LINE_ADDED
                                {
                                    let addRow = zeronSuite.diffRows[ri + 1]
                                    let addMeta = zeronSuite.diffMeta[ri + 1]
                                    let pairH = max(rowH, max(Float(addRow.height_px), 18.0))
                                    if rowY + pairH >= bodyY && rowY <= bodyY + bodyH {
                                        _ = rm.lineNum.withCString { lnPtr in
                                            rm.code.withCString { cdPtr in
                                                cui3d_zeron_bridge_diff_emit_row(
                                                    &cur, &hdr,
                                                    slabBuf.baseAddress, slabCap,
                                                    runBuf.baseAddress, runCap,
                                                    utf8Buf.baseAddress, utf8Cap,
                                                    pal, row, innerX, rowY, innerW, bodyClip, zeronSuite.diffMode,
                                                    lnPtr, strlen(lnPtr), cdPtr, strlen(cdPtr)
                                                )
                                            }
                                        }
                                        _ = addMeta.lineNum.withCString { lnPtr in
                                            addMeta.code.withCString { cdPtr in
                                                cui3d_zeron_bridge_diff_emit_row(
                                                    &cur, &hdr,
                                                    slabBuf.baseAddress, slabCap,
                                                    runBuf.baseAddress, runCap,
                                                    utf8Buf.baseAddress, utf8Cap,
                                                    pal, addRow, innerX, rowY, innerW, bodyClip, zeronSuite.diffMode,
                                                    lnPtr, strlen(lnPtr), cdPtr, strlen(cdPtr)
                                                )
                                            }
                                        }
                                    }
                                    rowY += pairH
                                    ri += 2
                                    continue
                                }

                                if rowY + rowH >= bodyY && rowY <= bodyY + bodyH {
                                    _ = rm.lineNum.withCString { lnPtr in
                                        rm.code.withCString { cdPtr in
                                            cui3d_zeron_bridge_diff_emit_row(
                                                &cur, &hdr,
                                                slabBuf.baseAddress, slabCap,
                                                runBuf.baseAddress, runCap,
                                                utf8Buf.baseAddress, utf8Cap,
                                                pal, row, innerX, rowY, innerW, bodyClip, zeronSuite.diffMode,
                                                lnPtr, strlen(lnPtr), cdPtr, strlen(cdPtr)
                                            )
                                        }
                                    }
                                }
                                rowY += rowH
                                ri += 1
                            }
                        }
                    }
                }
            }
        }

        drainZeronDrawList(
            cur: cur,
            monoStyle: .monoCode,
            slabsUseXywhClip: false,
            boundsClip: SIMD4<Float>(innerX, bodyY, innerX + innerW, bodyY + bodyH),
            textRightInset: 6.0,
            pushSlab: pushSlab,
            pushText: pushText,
            registerHit: registerHit
        )
    }

    // MARK: - 4. Binary Split Chat Panes (`<= 6` panes)

    func toggleZeronSplitPanes() {
        zeronSuite.splitEnabled.toggle()
        if zeronSuite.splitEnabled {
            zeronSuite.diffOpen = false
        }
    }

    func computeZeronSplitLayout(viewport: cui3d_core_v4_t) -> UInt32 {
        zeronSuite.splitViewportV4 = viewport
        var sashCount: UInt32 = 0
        let nodeCount = UInt32(zeronSuite.splitNodes.count)
        let paneCount = zeronSuite.splitNodes.withUnsafeBufferPointer { nBuf in
            zeronSuite.splitOutPanes.withUnsafeMutableBufferPointer { pBuf in
                zeronSuite.splitOutSashes.withUnsafeMutableBufferPointer { sBuf in
                    cui3d_zeron_bridge_split_compute_rects(
                        nBuf.baseAddress, nBuf.count, nodeCount, 0,
                        viewport, zeronSuite.splitFocusedPaneId,
                        pBuf.baseAddress, pBuf.count,
                        sBuf.baseAddress, sBuf.count,
                        &sashCount
                    )
                }
            }
        }
        zeronSuite.splitPaneCount = paneCount
        zeronSuite.splitSashCount = sashCount
        return paneCount
    }

    func handleZeronSplitSashDrag(at pt: CGPoint) {
        let nodeIdx = Int(zeronSuite.splitDraggingSashNode)
        guard nodeIdx >= 0 && nodeIdx < zeronSuite.splitNodes.count else { return }
        let vp = zeronSuite.splitViewportV4
        let isVert = (zeronSuite.splitNodes[nodeIdx].kind == CUI3D_SPLIT_KIND_VERT)
        let origin = isVert ? vp.y : vp.x
        let extent = isVert ? vp.w : vp.z
        let ptrPos = isVert ? Float(pt.y) : Float(pt.x)
        zeronSuite.splitNodes[nodeIdx].ratio = cui3d_zeron_bridge_split_drag_ratio(origin, extent, ptrPos)
    }

    func renderZeronSplitSecondaryPaneAndChrome(
        fadeA: Float,
        fullClip: SIMD4<Float>,
        pushSlab: (Float, Float, Float, Float, SIMD4<Float>, SIMD4<Float>, SIMD4<Float>, Float, Float, Float, Float, Float, Float, Float, Float) -> Void,
        pushText: (String, Float, Float, Cui3dGlyphAtlas.Style, SIMD4<Float>, SIMD4<Float>, Float) -> Void,
        registerHit: (HitTarget, Float, Float, Float, Float, NSAccessibility.Role, String) -> Void
    ) {
        guard zeronSuite.splitEnabled && zeronSuite.splitPaneCount > 0 else { return }

        // Render secondary split pane content when >= 2 panes are visible
        if zeronSuite.splitPaneCount >= 2 {
            let p1 = zeronSuite.splitOutPanes[1]
            let r = p1.rect
            let paneClip = SIMD4<Float>(r.x + 2, r.y + 2, r.x + r.z - 2, r.y + r.w - 2)
            pushSlab(
                r.x, r.y, r.z, r.w,
                fullClip,
                ZeronDark.withAlpha(ZeronDark.cardBg, 0.55 * fadeA),
                .zero, 8, 0, 0, 12, 0, 0, 0, 0
            )
            // Pane 2 header strip
            pushSlab(
                r.x + 1, r.y + 1, r.z - 2, 32,
                paneClip,
                ZeronDark.withAlpha(ZeronDark.surfaceBase, 0.90 * fadeA),
                .zero, 0, 0, 0, 6, 0, 0, 0, 0
            )
            pushText("Pane 2 · Fenix OARP1 Delta Sync", r.x + 14, r.y + 21, .sansBold, ZeronDark.withAlpha(ZeronDark.accentBright, fadeA), paneClip, 0)
            let focusLbl = (p1.focused != 0) ? "Focused" : "Split"
            let fW = atlas.measureWidth(focusLbl, style: .monoStat)
            pushText(focusLbl, r.x + r.z - fW - 14, r.y + 21, .monoStat, ZeronDark.withAlpha(ZeronDark.textTertiary, fadeA), paneClip, 0)
            registerHit(.zeronSplitPaneFocus(Int(p1.pane_id)), r.x, r.y, r.z, 34, .button, "Focus split pane 2")

            // Pane 2 operator prompt bubble + live assistant response + Coax C11 tail telemetry
            var py = r.y + 48
            let bubW = min(r.z - 36, 360)
            let bubX = r.x + r.z - bubW - 14
            pushSlab(bubX, py, bubW, 42, paneClip, ZeronDark.withAlpha(ZeronDark.bubbleBg, fadeA), ZeronDark.withAlpha(ZeronDark.accent, 0.55 * fadeA), 9, 0, 0, 12, 2.0, 2.0, 0.80, 0)
            pushText("Verify ZRN-A2 tail streaming + split ratio clamp.", bubX + 12, py + 25, .sansSmall, ZeronDark.withAlpha(ZeronDark.textPrimary, fadeA), paneClip, 0)
            py += 58

            let lines: [(String, Cui3dGlyphAtlas.Style, SIMD4<Float>)] = [
                ("Dual-channel tail stream active via Coax C11:", .sansBody, ZeronDark.textPrimary),
                ("• Tail Fenwick updates: \(zeronSuite.tailState.tail_fenwick_updates)  (O(log N) tail slot)", .monoStat, ZeronDark.accentBright),
                ("• Full relayouts: \(zeronSuite.tailState.full_relayout_count)  ·  Folded turns (>32): \(zeronSuite.tailState.folded_turn_count)", .monoStat, ZeronDark.success),
                ("• Split panes: \(zeronSuite.splitPaneCount) active  ·  Ratio: \(String(format: "%.2f", zeronSuite.splitNodes[0].ratio))", .monoStat, ZeronDark.textSecondary),
                ("• Auto-collapses cleanly on viewports < 700 pt.", .sansSmall, ZeronDark.textTertiary),
            ]
            for (txt, st, col) in lines {
                pushText(txt, r.x + 16, py, st, ZeronDark.withAlpha(col, fadeA), paneClip, 0)
                py += 24
            }

            // Compact Coax snippet card inside Pane 2
            let codeY = py + 8
            let codeH: Float = 112
            if codeY + codeH < r.y + r.w - 12 {
                pushSlab(r.x + 14, codeY, r.z - 28, codeH, paneClip, ZeronDark.withAlpha(ZeronDark.wellSunken, fadeA), ZeronDark.withAlpha(ZeronDark.border, fadeA), 8, 0, 0, 12, 1.0, 0, 0.85, 0)
                pushText("split_panes.coax", r.x + 26, codeY + 20, .monoStat, ZeronDark.withAlpha(ZeronDark.accent, fadeA), paneClip, 0)
                pushText("ratio := split_drag_sash_ratio(origin, extent, ptr);", r.x + 26, codeY + 46, .monoCode, ZeronDark.withAlpha(ZeronDark.textPrimary, fadeA), paneClip, 0)
                pushText("cnt   := split_compute_rects(nodes, n, 0, vp, focus);", r.x + 26, codeY + 68, .monoCode, ZeronDark.withAlpha(ZeronDark.textSecondary, fadeA), paneClip, 0)
                pushText("// Guaranteed non-overlapping partition <= 6 panes", r.x + 26, codeY + 90, .monoCode, ZeronDark.withAlpha(ZeronDark.textTertiary, fadeA), paneClip, 0)
            }
        }

        // Also render Pane 1 matching header strip & click-to-focus hit rect
        let p0 = zeronSuite.splitOutPanes[0]
        if zeronSuite.splitPaneCount >= 2 {
            let r0 = p0.rect
            let p0Clip = SIMD4<Float>(r0.x + 2, r0.y + 2, r0.x + r0.z - 2, r0.y + r0.w - 2)
            pushSlab(
                r0.x + 1, r0.y + 1, r0.z - 2, 32,
                p0Clip,
                ZeronDark.withAlpha(ZeronDark.surfaceBase, 0.90 * fadeA),
                .zero, 0, 0, 0, 6, 0, 0, 0, 0
            )
            pushText("Pane 1 · Active Zeratul Thread", r0.x + 14, r0.y + 21, .sansBold, ZeronDark.withAlpha(ZeronDark.textPrimary, fadeA), p0Clip, 0)
            let p0Lbl = (p0.focused != 0) ? "Focused" : "Split"
            let p0W = atlas.measureWidth(p0Lbl, style: .monoStat)
            pushText(p0Lbl, r0.x + r0.z - p0W - 14, r0.y + 21, .monoStat, ZeronDark.withAlpha(ZeronDark.accentBright, fadeA), p0Clip, 0)
        }
        registerHit(.zeronSplitPaneFocus(Int(p0.pane_id)), p0.rect.x, p0.rect.y, p0.rect.z, 34, .button, "Focus split pane 1")

        // Emit Pane focus borders & draggable cyan sashes strictly through Coax C11 `split_emit_chrome`
        let pal = cui3d_desktop_bridge_palette(CUI3D_CORE_THEME_PSIONIC_UNN)
        var cur = cui3d_frame_cursors_t()
        var hdr = cui3d_core_slab_header_t()
        zeronSuite.coaxFrameSeq &+= 1
        cui3d_bridge_frame_begin(&cur, &hdr, zeronSuite.coaxFrameSeq, 1)

        let hoveredSash: Int32 = {
            if zeronSuite.splitDraggingSashNode >= 0 { return zeronSuite.splitDraggingSashNode }
            if case .zeronSplitSash(let idx) = currentHoveredHit { return Int32(idx) }
            return -1
        }()
        let clipV4 = cui3d_core_v4_t(x: fullClip.x, y: fullClip.y, z: fullClip.z, w: fullClip.w)
        let slabCap = zeronSuite.coaxSlabs.count
        let hitCap = zeronSuite.coaxHits.count
        let a11yCap = zeronSuite.coaxA11y.count
        let utf8Cap = zeronSuite.coaxUtf8.count

        zeronSuite.coaxSlabs.withUnsafeMutableBufferPointer { slabBuf in
            zeronSuite.coaxHits.withUnsafeMutableBufferPointer { hitBuf in
                zeronSuite.coaxA11y.withUnsafeMutableBufferPointer { a11yBuf in
                    zeronSuite.coaxUtf8.withUnsafeMutableBufferPointer { utf8Buf in
                        zeronSuite.splitOutPanes.withUnsafeBufferPointer { pBuf in
                            zeronSuite.splitOutSashes.withUnsafeBufferPointer { sBuf in
                                _ = cui3d_zeron_bridge_split_emit_chrome(
                                    &cur, &hdr,
                                    slabBuf.baseAddress, slabCap,
                                    hitBuf.baseAddress, hitCap,
                                    a11yBuf.baseAddress, a11yCap,
                                    utf8Buf.baseAddress, utf8Cap,
                                    pal,
                                    pBuf.baseAddress, pBuf.count, zeronSuite.splitPaneCount,
                                    sBuf.baseAddress, sBuf.count, zeronSuite.splitSashCount,
                                    hoveredSash,
                                    clipV4
                                )
                            }
                        }
                    }
                }
            }
        }

        drainZeronDrawList(
            cur: cur,
            monoStyle: .monoStat,
            slabsUseXywhClip: false,
            boundsClip: fullClip,
            textRightInset: 0,
            pushSlab: pushSlab,
            pushText: pushText,
            registerHit: registerHit
        )
    }

    // MARK: - Shared Coax Draw-List Drainer (Slabs + TextRuns + HitRects)

    private static func intersectClip(_ a: SIMD4<Float>, _ b: SIMD4<Float>) -> SIMD4<Float> {
        SIMD4<Float>(max(a.x, b.x), max(a.y, b.y), min(a.z, b.z), min(a.w, b.w))
    }

    private func drainZeronDrawList(
        cur: cui3d_frame_cursors_t,
        monoStyle: Cui3dGlyphAtlas.Style,
        slabsUseXywhClip: Bool,
        boundsClip: SIMD4<Float>,
        textRightInset: Float,
        pushSlab: (Float, Float, Float, Float, SIMD4<Float>, SIMD4<Float>, SIMD4<Float>, Float, Float, Float, Float, Float, Float, Float, Float) -> Void,
        pushText: (String, Float, Float, Cui3dGlyphAtlas.Style, SIMD4<Float>, SIMD4<Float>, Float) -> Void,
        registerHit: (HitTarget, Float, Float, Float, Float, NSAccessibility.Role, String) -> Void
    ) {
        let emittedSlabs = Int(cur.slab_count)
        for i in 0..<emittedSlabs {
            let s = zeronSuite.coaxSlabs[i]
            let rawClip: SIMD4<Float> = slabsUseXywhClip
                ? SIMD4<Float>(s.clip_rect.x, s.clip_rect.y, s.clip_rect.x + s.clip_rect.z, s.clip_rect.y + s.clip_rect.w)
                : SIMD4<Float>(s.clip_rect.x, s.clip_rect.y, s.clip_rect.z, s.clip_rect.w)
            let finalClip = Self.intersectClip(rawClip, boundsClip)
            if finalClip.z <= finalClip.x || finalClip.w <= finalClip.y { continue }
            pushSlab(
                s.rect.x, s.rect.y, s.rect.z, s.rect.w,
                finalClip,
                SIMD4<Float>(s.fill_color.x, s.fill_color.y, s.fill_color.z, s.fill_color.w),
                SIMD4<Float>(s.accent_color.x, s.accent_color.y, s.accent_color.z, s.accent_color.w),
                s.params.x, s.params.y, s.params.z, s.params.w,
                s.extra.x, s.extra.y, s.extra.z, s.extra.w
            )
        }

        let emittedRuns = Int(cur.text_run_count)
        for i in 0..<emittedRuns {
            let r = zeronSuite.coaxTextRuns[i]
            let off = Int(r.utf8_offset)
            let len = Int(r.utf8_len)
            guard off >= 0, len > 0, off + len <= zeronSuite.coaxUtf8.count else { continue }
            let str = String(decoding: zeronSuite.coaxUtf8[off..<(off + len)], as: UTF8.self)
            let style = Self.mapZeronTextStyle(r.style_id, monoStyle: monoStyle)
            // Wave C11 Coax emitters store `(x, y, w, h)` in `r.clip_rect`; convert to `(x0, y0, x1, y1)` for Pass 3!
            let runClipXyxy = SIMD4<Float>(
                r.clip_rect.x,
                r.clip_rect.y,
                r.clip_rect.x + max(0.0, r.clip_rect.z - textRightInset),
                r.clip_rect.y + r.clip_rect.w
            )
            let finalClip = Self.intersectClip(runClipXyxy, boundsClip)
            if finalClip.z <= finalClip.x || finalClip.w <= finalClip.y { continue }
            pushText(
                str,
                r.x_pt,
                r.baseline_y_pt,
                style,
                SIMD4<Float>(r.color.x, r.color.y, r.color.z, r.color.w),
                finalClip,
                0
            )
        }

        let emittedHits = Int(cur.hit_count)
        for i in 0..<emittedHits {
            let h = zeronSuite.coaxHits[i]
            let off = Int(h.label_offset)
            let len = Int(h.label_len)
            let lbl: String = (off >= 0 && len > 0 && off + len <= zeronSuite.coaxUtf8.count)
                ? String(decoding: zeronSuite.coaxUtf8[off..<(off + len)], as: UTF8.self)
                : "Zeron control"
            let role: NSAccessibility.Role = (h.a11y_role == CUI3D_A11Y_ROLE_ADJUSTABLE) ? .splitter : .button
            let target: HitTarget? = {
                switch h.target_kind {
                case CUI3D_CORE_HIT_CMD_PALETTE_ROW:
                    if h.target_index < 0 {
                        return .zeronCmdScopeTab(Int(-h.target_index - 1))
                    }
                    return .zeronCmdPaletteRow(Int(h.target_index))
                case CUI3D_CORE_HIT_FILE_TREE_ROW:
                    return .zeronFileTreeRow(Int(h.target_index))
                case CUI3D_CORE_HIT_DIFF_MODE_TOGGLE:
                    return .zeronDiffModeToggle
                case CUI3D_CORE_HIT_SPLIT_SASH:
                    return .zeronSplitSash(Int(h.target_index))
                default:
                    return nil
                }
            }()
            if let target {
                registerHit(target, h.rect.x, h.rect.y, h.rect.z, h.rect.w, role, lbl)
            }
        }
    }
}
