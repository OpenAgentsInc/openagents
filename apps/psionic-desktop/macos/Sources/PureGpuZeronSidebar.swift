import AppKit
import CoreGraphics
import Foundation

// MARK: - Psionic Code Pure-GPU Left Sidebar (Coax C11 `sidebar.coax` + `sidebar_ergonomics.coax` Host)

enum ZeronSidebarTriageFilter: Int, CaseIterable {
    case all = 0
    case needsInput = 1
    case readyForReview = 2
    case working = 3
    case completed = 4
    case archived = 5

    var shortLabel: String {
        switch self {
        case .all: return "All"
        case .needsInput: return "Input"
        case .readyForReview: return "Review"
        case .working: return "Work"
        case .completed: return "Done"
        case .archived: return "Arch"
        }
    }

    var label: String {
        switch self {
        case .all: return "All"
        case .needsInput: return "Needs input"
        case .readyForReview: return "Ready for review"
        case .working: return "Working"
        case .completed: return "Completed"
        case .archived: return "Archived"
        }
    }
}

enum ZeronSidebarUrgency: Int {
    case working = 0  // Animated Kind-13 elastic working spinner
    case review = 1   // Amber RingGlyph — needs review / input
    case ready = 2    // Emerald RingGlyph — completed / verified
    case idle = 3     // Muted RingGlyph — quiet thread
}

struct ZeronMockSessionItem: Equatable {
    let id: String
    let repoId: String
    let title: String
    let subtitle: String
    let badge: String?
    let urgency: ZeronSidebarUrgency
    let liveSessionIndex: Int?
}

struct ZeronMockRepoGroup: Equatable {
    let id: String
    let name: String
    let branch: String
    let items: [ZeronMockSessionItem]
}

@MainActor
final class PureGpuZeronSidebarState {
    static let defaultWidthPt: Float = CUI3D_DESKTOP_SIDEBAR_DEFAULT_W_PT
    static let minWidthPt: Float = CUI3D_DESKTOP_SIDEBAR_MIN_W_PT
    static let maxWidthPt: Float = CUI3D_DESKTOP_SIDEBAR_MAX_W_PT
    static let outerInsetPt: Float = CUI3D_DESKTOP_SIDEBAR_OUTER_INSET_PT

    var isOpen: Bool = true
    var openAnim: Float = 1.0
    var widthPt: Float = PureGpuZeronSidebarState.defaultWidthPt
    var isResizing: Bool = false
    var scrollY: Float = 0.0
    var maxScrollY: Float = 0.0
    var scrollAreaRect: CGRect = .zero
    var sidebarOuterRect: CGRect = .zero
    var activeTab: ZeronSidebarTab = .threads
    var triageFilter: ZeronSidebarTriageFilter = .all
    var collapsedRepoIds: Set<String> = []
    var repoExpandAnim: [String: Float] = [:]
    var selectedMockSessionId: String? = "mock-oa-sidebar"

    // Pre-allocated Coax C11 zero-alloc draw-list buffers (reused every frame)
    var coaxFrameSeq: UInt32 = 0
    var coaxSlabs: [cui3d_core_instance_t] = Array(repeating: cui3d_core_instance_t(), count: 384)
    var coaxTextRuns: [cui3d_text_run_t] = Array(repeating: cui3d_text_run_t(), count: 384)
    var coaxHits: [cui3d_hit_rect_t] = Array(repeating: cui3d_hit_rect_t(), count: 192)
    var coaxA11y: [cui3d_core_a11y_node_t] = Array(repeating: cui3d_core_a11y_node_t(), count: 192)
    var coaxUtf8: [UInt8] = Array(repeating: 0, count: 12288)
    var truncateScratch: [CChar] = Array(repeating: 0, count: 256)

    var mockGroups: [ZeronMockRepoGroup] = [
        ZeronMockRepoGroup(
            id: "openagents",
            name: "openagents",
            branch: "main",
            items: [
                ZeronMockSessionItem(
                    id: "mock-oa-sidebar",
                    repoId: "openagents",
                    title: "Pure-GPU ZGX sidebar rail",
                    subtitle: "PQ4A · now",
                    badge: "+148 -12",
                    urgency: .working,
                    liveSessionIndex: nil
                ),
                ZeronMockSessionItem(
                    id: "mock-oa-fenix",
                    repoId: "openagents",
                    title: "Fenix OARP1 GitHub delta sync",
                    subtitle: "Zeratul · 14m",
                    badge: "+42 -8",
                    urgency: .ready,
                    liveSessionIndex: nil
                ),
                ZeronMockSessionItem(
                    id: "mock-oa-tbench",
                    repoId: "openagents",
                    title: "TBench vllm-deepseek loop",
                    subtitle: "TB 4.1 · 1h",
                    badge: "+19 -3",
                    urgency: .review,
                    liveSessionIndex: nil
                ),
                ZeronMockSessionItem(
                    id: "mock-oa-metal",
                    repoId: "openagents",
                    title: "Metal 4 PQ4A decode tuning",
                    subtitle: "Local · 3h",
                    badge: nil,
                    urgency: .idle,
                    liveSessionIndex: nil
                )
            ]
        ),
        ZeronMockRepoGroup(
            id: "psionic",
            name: "psionic",
            branch: "main",
            items: [
                ZeronMockSessionItem(
                    id: "mock-psi-zealot",
                    repoId: "psionic",
                    title: "Zealot-Gate 96m FeQ8 parity",
                    subtitle: "Metal · 5h",
                    badge: "+64 -9",
                    urgency: .ready,
                    liveSessionIndex: nil
                ),
                ZeronMockSessionItem(
                    id: "mock-psi-coax",
                    repoId: "psionic",
                    title: "Coax C11 Fenwick virtual list",
                    subtitle: "Coax · 1d",
                    badge: nil,
                    urgency: .idle,
                    liveSessionIndex: nil
                )
            ]
        ),
        ZeronMockRepoGroup(
            id: "psionic-mobile",
            name: "psionic-mobile",
            branch: "build-33",
            items: [
                ZeronMockSessionItem(
                    id: "mock-mob-cow",
                    repoId: "psionic-mobile",
                    title: "iOS RepoPackWorkspace CoW",
                    subtitle: "iOS · 2d",
                    badge: nil,
                    urgency: .idle,
                    liveSessionIndex: nil
                )
            ]
        )
    ]

    func toggleRepo(_ repoId: String) {
        if collapsedRepoIds.contains(repoId) {
            collapsedRepoIds.remove(repoId)
        } else {
            collapsedRepoIds.insert(repoId)
        }
    }

    func matchesFilter(_ urgency: ZeronSidebarUrgency, isArchived: Bool = false) -> Bool {
        cui3d_desktop_bridge_ergo_triage6_matches(
            UInt32(triageFilter.rawValue),
            UInt32(urgency.rawValue),
            isArchived ? 1 : 0
        ) != 0
    }
}

// MARK: - Sidebar Animation, Interaction & Coax C11 Metal Pass 2/3 Renderer

extension PureGpuDesktopEngine {
    /// Animated horizontal reservation for the left sidebar via Coax C11 `sidebar_ergonomics.coax`.
    func minimalChatSidebarOuterWidth(vw: Float) -> Float {
        cui3d_desktop_bridge_ergo_reserved_width(
            vw,
            sidebarErgo.openMode.rawValue,
            minimalChatSidebar.widthPt,
            effectiveSidebarOpenAnimForReservation()
        )
    }

    func tickMinimalChatSidebar(dt: Float) {
        let wantExpanded: UInt32 = (sidebarErgo.openMode == .expanded && minimalChatSidebar.isOpen) ? 1 : 0
        minimalChatSidebar.openAnim = cui3d_desktop_bridge_sidebar_open_step(
            minimalChatSidebar.openAnim,
            wantExpanded,
            minimalChatSidebar.widthPt,
            dt,
            reducedMotion ? 1 : 0
        )
        sidebarErgo.peekAnim = cui3d_desktop_bridge_sidebar_open_step(
            sidebarErgo.peekAnim,
            (sidebarErgo.openMode == .hidden && sidebarErgo.isPeeking) ? 1 : 0,
            minimalChatSidebar.widthPt,
            dt,
            reducedMotion ? 1 : 0
        )
        sidebarErgo.narrowDrawerAnim = cui3d_desktop_bridge_sidebar_open_step(
            sidebarErgo.narrowDrawerAnim,
            sidebarErgo.narrowDrawerOpen ? 1 : 0,
            288.0,
            dt,
            reducedMotion ? 1 : 0
        )

        for grp in minimalChatSidebar.mockGroups {
            let isCollapsed = minimalChatSidebar.collapsedRepoIds.contains(grp.id)
            let cur = minimalChatSidebar.repoExpandAnim[grp.id] ?? (isCollapsed ? 0.0 : 1.0)
            minimalChatSidebar.repoExpandAnim[grp.id] = cui3d_desktop_bridge_sidebar_repo_fold_step(
                cur,
                isCollapsed ? 1 : 0,
                dt,
                reducedMotion ? 1 : 0
            )
        }
    }

    func handleSidebarResizeDrag(at pt: CGPoint, viewportWidthPt: Float) {
        guard minimalChatSidebar.isResizing else { return }
        minimalChatSidebar.widthPt = cui3d_desktop_bridge_sidebar_resize_from_pointer(
            Float(pt.x),
            viewportWidthPt
        )
    }

    func handleSidebarNavAction(_ index: Int) {
        switch index {
        case 0: // New session
            if minimalChat.mode == .live {
                startNewLiveMinimalChatSession()
            } else {
                selectMockSidebarSession(id: "mock-oa-sidebar")
                replayFullOnboardingToMinimalChat()
            }
        case 1: // Search (`⌘K`) -> Command Palette
            dismissRowOverflowMenu()
            toggleCommandPalette()
        case 2: // Workbench
            minimalChat.zeronAddMenuOpen = false
            minimalChat.zeronModelMenuOpen = false
            minimalChat.zeronContextHoverOpen = false
            minimalChat.zeronRepoMenuOpen = false
            if tbenchWorkbench.isOpen {
                tbenchWorkbench.close()
            } else {
                openTBenchWorkbenchPicker(query: "")
            }
        case 3: // Fenix repo
            minimalChat.zeronAddMenuOpen = false
            minimalChat.zeronModelMenuOpen = false
            minimalChat.zeronContextHoverOpen = false
            tbenchWorkbench.close()
            minimalChat.zeronRepoMenuOpen.toggle()
        case 4: // Plugins Control Center (irreducible escape hatch)
            dismissRowOverflowMenu()
            togglePluginsControlCenter()
        default:
            break
        }
    }

    func selectMockSidebarSession(id: String) {
        minimalChatSidebar.selectedMockSessionId = id
        sidebarErgo.unreadSessionIds.remove(id)
        recordSessionHistory(sessionId: id)
        for grp in minimalChatSidebar.mockGroups {
            if let item = grp.items.first(where: { $0.id == id }) {
                activeSessionTitle = sidebarErgo.renamedTitles[id] ?? item.title
                if minimalChat.mode == .live {
                    zeratulActivity = "\(grp.name) · \(activeSessionTitle)"
                }
                break
            }
        }
    }

    private func buildSidebarGroupsForDisplay() -> [ZeronMockRepoGroup] {
        let groups = minimalChatSidebar.mockGroups.map { grp in
            ZeronMockRepoGroup(
                id: grp.id,
                name: grp.name,
                branch: grp.branch,
                items: grp.items.filter { !sidebarErgo.deletedSessionIds.contains($0.id) }
            )
        }
        guard minimalChat.mode == .live else {
            return groups
        }
        if recentSessions.isEmpty {
            return []
        }
        var liveItems: [ZeronMockSessionItem] = []
        for (idx, sess) in recentSessions.prefix(12).enumerated() {
            let sid = "live-\(sess.id)"
            if sidebarErgo.deletedSessionIds.contains(sid) { continue }
            let shortModel = sess.model.replacingOccurrences(of: "openagents/", with: "").replacingOccurrences(of: "psionic/", with: "")
            let urg: ZeronSidebarUrgency = (sess.status == "running") ? .working : (sess.id == activeSessionId ? .ready : .idle)
            liveItems.append(ZeronMockSessionItem(
                id: sid,
                repoId: "openagents",
                title: sess.title.isEmpty ? "Zeratul session" : sess.title,
                subtitle: "\(shortModel) · \(sess.turns)t",
                badge: sess.status == "running" ? "LIVE" : sidebarErgo.sessionDiffBadges[sid],
                urgency: urg,
                liveSessionIndex: idx
            ))
        }
        let repoLabel: String = {
            let r = fenixSandbox.summary.repo
            if !r.isEmpty && r != "default" && r != "unmounted" {
                return r.split(separator: "/").last.map(String.init) ?? "openagents"
            }
            if !workspaceCwd.isEmpty {
                return URL(fileURLWithPath: workspaceCwd).lastPathComponent
            }
            return "openagents"
        }()
        let branchLabel: String = {
            let b = fenixSandbox.summary.branch
            return (!b.isEmpty && b != "default") ? b : "main"
        }()
        // In live mode with real daemon sessions, render ONLY real sessions (no fake mock demo threads).
        return [
            ZeronMockRepoGroup(
                id: "openagents",
                name: repoLabel,
                branch: branchLabel,
                items: liveItems
            )
        ]
    }

    private func truncateSidebarLabel(_ text: String, maxWidth: Float, style: Cui3dGlyphAtlas.Style) -> String {
        let atlasPtr = Unmanaged.passUnretained(atlas).toOpaque()
        let measureCb: cui3d_measure_text_fn = { ctx, utf8Ptr, len, styleId in
            guard let ctx, let utf8Ptr, len > 0 else { return 0 }
            let raw = UnsafeBufferPointer(start: UnsafeRawPointer(utf8Ptr).assumingMemoryBound(to: UInt8.self), count: len)
            let s = String(decoding: raw, as: UTF8.self)
            let st = Cui3dGlyphAtlas.Style(rawValue: Int(styleId)) ?? .sansSmall
            return MainActor.assumeIsolated {
                Unmanaged<Cui3dGlyphAtlas>.fromOpaque(ctx).takeUnretainedValue().measureWidth(s, style: st)
            }
        }
        return text.withCString { cstr in
            let written = minimalChatSidebar.truncateScratch.withUnsafeMutableBufferPointer { outBuf in
                cui3d_bridge_truncate_utf8(
                    cstr,
                    strlen(cstr),
                    maxWidth,
                    UInt32(style.rawValue),
                    measureCb,
                    atlasPtr,
                    outBuf.baseAddress,
                    outBuf.count
                )
            }
            guard written > 0 else { return "" }
            return minimalChatSidebar.truncateScratch.withUnsafeBufferPointer { buf in
                let u8 = UnsafeRawPointer(buf.baseAddress!).assumingMemoryBound(to: UInt8.self)
                return String(decoding: UnsafeBufferPointer(start: u8, count: written), as: UTF8.self)
            }
        }
    }

    private static func hashId(_ str: String) -> UInt64 {
        str.withCString { cstr in
            cui3d_bridge_fnv1a_64(cstr, strlen(cstr))
        }
    }

    func renderMinimalChatSidebar(
        vw: Float,
        vh: Float,
        topH: Float,
        fadeA: Float,
        fullClip: SIMD4<Float>,
        pushSlab: (Float, Float, Float, Float, SIMD4<Float>, SIMD4<Float>, SIMD4<Float>, Float, Float, Float, Float, Float, Float, Float, Float) -> Void,
        pushText: (String, Float, Float, Cui3dGlyphAtlas.Style, SIMD4<Float>, SIMD4<Float>, Float) -> Void,
        registerHit: (HitTarget, Float, Float, Float, Float, NSAccessibility.Role, String) -> Void
    ) {
        minimalChatSidebar.scrollAreaRect = .zero
        minimalChatSidebar.sidebarOuterRect = .zero
        sidebarErgo.sessionRowRects.removeAll(keepingCapacity: true)

        // 1. Narrow (< 700 pt) Mobile Slide-Over Drawer Mode (scrim + drawer emitted via Coax)
        let isNarrow = (vw < CUI3D_SIDEBAR_NARROW_VW_PT)
        if isNarrow {
            guard sidebarErgo.narrowDrawerAnim > 0.01 else { return }
            let dr = cui3d_desktop_bridge_ergo_narrow_drawer_rect(vw, vh, topH, sidebarErgo.narrowDrawerAnim)
            let mNarrow = cui3d_sidebar_metrics_t(
                panel_x: dr.x, panel_y: dr.y, panel_w: dr.z, panel_h: dr.w,
                inner_x: dr.x + 10.0, inner_w: max(120.0, dr.z - 20.0),
                vis_alpha: fadeA * min(1.0, sidebarErgo.narrowDrawerAnim * 1.15),
                outer_reserved_w: 0.0,
                list_top: dr.y + 180.0,
                list_bottom: max(dr.y + 220.0, dr.y + dr.w - 66.0),
                footer_y: dr.y + dr.w - 62.0,
                footer_h: 54.0
            )
            renderFullSidebarDrawer(
                mBase: mNarrow, overlayKind: 1, topH: topH,
                vw: vw, vh: vh, fadeA: fadeA, fullClip: fullClip,
                pushSlab: pushSlab, pushText: pushText, registerHit: registerHit
            )
            return
        }

        // 2. Collapsed 60pt Icon Rail Mode
        if sidebarErgo.openMode == .rail {
            renderErgoCollapsedIconRail(
                vw: vw, vh: vh, topH: topH, fadeA: fadeA,
                pushSlab: pushSlab, pushText: pushText, registerHit: registerHit
            )
            return
        }

        // 3. Hidden Mode with 8pt Left-Edge Floating Hover-Peek Drawer
        let isHoverPeeking = (sidebarErgo.openMode == .hidden)
        let activeAnim = isHoverPeeking ? sidebarErgo.peekAnim : minimalChatSidebar.openAnim
        let m = cui3d_desktop_bridge_sidebar_layout(
            minimalChatSidebar.widthPt,
            activeAnim,
            vw,
            vh,
            topH,
            fadeA
        )
        guard m.panel_w > 0.0, m.vis_alpha > 0.0 else { return }

        renderFullSidebarDrawer(
            mBase: m,
            overlayKind: isHoverPeeking ? 2 : 0,
            topH: topH,
            vw: vw, vh: vh, fadeA: fadeA, fullClip: fullClip,
            pushSlab: pushSlab, pushText: pushText, registerHit: registerHit
        )
    }

    // overlayKind: 0 = docked, 1 = narrow slide-over scrim, 2 = hover-peek drop shadow
    private func renderFullSidebarDrawer(
        mBase: cui3d_sidebar_metrics_t,
        overlayKind: UInt32,
        topH: Float,
        vw: Float,
        vh: Float,
        fadeA: Float,
        fullClip: SIMD4<Float>,
        pushSlab: (Float, Float, Float, Float, SIMD4<Float>, SIMD4<Float>, SIMD4<Float>, Float, Float, Float, Float, Float, Float, Float, Float) -> Void,
        pushText: (String, Float, Float, Cui3dGlyphAtlas.Style, SIMD4<Float>, SIMD4<Float>, Float) -> Void,
        registerHit: (HitTarget, Float, Float, Float, Float, NSAccessibility.Role, String) -> Void
    ) {
        let winAct: UInt32 = windowIsActive ? 1 : 0
        let dimMul: Float = windowIsActive ? 1.0 : 0.72
        var m = mBase
        m.vis_alpha = mBase.vis_alpha * dimMul

        minimalChatSidebar.sidebarOuterRect = CGRect(
            x: CGFloat(m.panel_x), y: CGFloat(m.panel_y),
            width: CGFloat(m.panel_w), height: CGFloat(m.panel_h)
        )

        let pal = cui3d_desktop_bridge_palette(CUI3D_CORE_THEME_PSIONIC_UNN)
        let fullClipV4 = cui3d_core_v4_t(x: fullClip.x, y: fullClip.y, z: fullClip.z, w: fullClip.w)
        var cur = cui3d_frame_cursors_t()
        var hdr = cui3d_core_slab_header_t()
        minimalChatSidebar.coaxFrameSeq &+= 1
        cui3d_bridge_frame_begin(&cur, &hdr, minimalChatSidebar.coaxFrameSeq, 1)

        var repoHashToId: [UInt64: String] = [:]
        var mockSessionHashToId: [UInt64: String] = [:]
        var allSessionHashToId: [UInt64: String] = [:]

        let slabCap = minimalChatSidebar.coaxSlabs.count
        let runCap = minimalChatSidebar.coaxTextRuns.count
        let hitCap = minimalChatSidebar.coaxHits.count
        let a11yCap = minimalChatSidebar.coaxA11y.count
        let utf8Cap = minimalChatSidebar.coaxUtf8.count

        // Irreducible Nav Rows (New session, Search ⌘K, Plugins) + Plugin-Gated Rows (Workbench, Fenix repo)
        let pluginBadge = pluginRegistry.bareModelMode ? "Bare" : "\(pluginRegistry.enabledIds.count)"
        var navRows: [(actionId: Int, icon: ZeronIconId, label: String, badge: String, badgeW: Float, active: Bool, dirty: Bool)] = [
            (0, .plus, "New session", "Cmd+N", atlas.measureWidth("Cmd+N", style: .monoStat), false, false),
            (1, .search, "Search", "Cmd+K", atlas.measureWidth("Cmd+K", style: .monoStat), zeronSuite.cmdOpen, false)
        ]
        if isPluginEnabled(DesktopPluginId.tbench) {
            let b = "\(max(tbenchWorkbench.catalog.tasks.count, 15))"
            navRows.append((2, .terminal, "Workbench", b, atlas.measureWidth(b, style: .monoStat), tbenchWorkbench.isOpen || sidebarErgo.workspaceMode == .workbench, false))
        }
        if isPluginEnabled(DesktopPluginId.fenixSandbox) {
            let b = fenixSandbox.hasDirtyOverlay ? "dirty" : (fenixSandbox.summary.fileCount > 0 ? "\(fenixSandbox.summary.fileCount)f" : "demo")
            navRows.append((3, .gitBranch, "Fenix repo", b, atlas.measureWidth(b, style: .monoStat), minimalChat.zeronRepoMenuOpen, b == "dirty"))
        }
        navRows.append((4, .sparkle, "Plugins", pluginBadge, atlas.measureWidth(pluginBadge, style: .monoStat), pluginRegistry.isControlCenterOpen, pluginRegistry.bareModelMode))

        let groups = buildSidebarGroupsForDisplay()
        let allItems = groups.flatMap { $0.items }
        var triageCounts = [Int](repeating: 0, count: Int(CUI3D_TRIAGE6_COUNT))
        for item in allItems {
            let isArch = sidebarErgo.archivedSessionIds.contains(item.id)
            for fi in 0..<Int(CUI3D_TRIAGE6_COUNT) {
                if cui3d_desktop_bridge_ergo_triage6_matches(UInt32(fi), UInt32(item.urgency.rawValue), isArch ? 1 : 0) != 0 {
                    triageCounts[fi] += 1
                }
            }
        }
        // Pack 6-state triage labels into flat UTF-8 buffer for zero-alloc Coax emitter
        var packedTriageStr = ""
        var triageOffsets = [UInt32](repeating: 0, count: 6)
        var triageLens = [UInt32](repeating: 0, count: 6)
        var triageWidths = [Float](repeating: 0, count: 6)
        for (fi, f) in ZeronSidebarTriageFilter.allCases.enumerated() {
            let cnt = triageCounts[fi]
            let lbl = cnt > 0 ? "\(f.shortLabel) \(cnt)" : f.shortLabel
            triageOffsets[fi] = UInt32(packedTriageStr.utf8.count)
            triageLens[fi] = UInt32(lbl.utf8.count)
            triageWidths[fi] = atlas.measureWidth(lbl, style: .monoStat)
            packedTriageStr += lbl
        }
        let hoveredTriageIdx: Int32 = {
            if case .minimalSidebarTriage(let idx) = currentHoveredHit { return Int32(idx) }
            return -1
        }()

        // Pre-format pinned & repo session rows
        struct PreparedSessionRow {
            let item: ZeronMockSessionItem
            let hash: UInt64
            let title: String
            let subtitle: String
            let badge: String
            let badgeW: Float
            let selected: Bool
            let hovered: Bool
            let unread: Bool
            let showOverflowBtn: Bool
            let isRenaming: Bool
        }
        struct PreparedRepoGroup {
            let id: String
            let hash: UInt64
            let title: String
            let branch: String
            let branchW: Float
            let expandAnim: Float
            let hovered: Bool
            let rows: [PreparedSessionRow]
        }

        let rowW = m.inner_w - 6.0
        func prepareRow(_ item: ZeronMockSessionItem) -> PreparedSessionRow {
            let sHash = Self.hashId(item.id)
            allSessionHashToId[sHash] = item.id
            if item.liveSessionIndex == nil {
                mockSessionHashToId[sHash] = item.id
            }
            let displayTitle = sidebarErgo.renamedTitles[item.id] ?? item.title
            let isUnread = sidebarErgo.unreadSessionIds.contains(item.id)
            let isRenaming = (sidebarErgo.renamingSessionId == item.id)
            let target: HitTarget = (item.liveSessionIndex != nil)
                ? .sessionRow(item.liveSessionIndex!)
                : .minimalSidebarMockRow(item.id)
            let isRowOrBtnHov = (currentHoveredHit == target) || (currentHoveredHit == .ergoRowOverflowBtn(item.id)) || (sidebarErgo.overflowSessionId == item.id)
            let showOverflow = isRowOrBtnHov && !isRenaming
            let diffOrBadge = sidebarErgo.sessionDiffBadges[item.id] ?? (item.badge ?? "")
            let bStr = showOverflow ? "" : diffOrBadge
            let bW: Float = bStr.isEmpty ? 0.0 : atlas.measureWidth(bStr, style: .monoStat)
            let rightReserve: Float = showOverflow ? 30.0 : ((bW > 0.0) ? (bW + 16.0) : 10.0)
            let unreadReserve: Float = isUnread ? 10.0 : 0.0
            let tStr = isRenaming ? "" : truncateSidebarLabel(displayTitle, maxWidth: max(56.0, rowW - 27.0 - unreadReserve - rightReserve), style: .sansSmall)
            let subStr = truncateSidebarLabel(item.subtitle, maxWidth: max(60.0, rowW - 34.0), style: .monoStat)
            let isSelected: Bool = {
                if let liveIdx = item.liveSessionIndex, liveIdx < recentSessions.count {
                    return recentSessions[liveIdx].id == activeSessionId
                }
                return minimalChatSidebar.selectedMockSessionId == item.id
            }()
            return PreparedSessionRow(
                item: item,
                hash: sHash,
                title: tStr,
                subtitle: subStr,
                badge: bStr,
                badgeW: bW,
                selected: isSelected,
                hovered: isRowOrBtnHov,
                unread: isUnread,
                showOverflowBtn: showOverflow,
                isRenaming: isRenaming
            )
        }

        var pinnedRows: [PreparedSessionRow] = []
        var preparedGroups: [PreparedRepoGroup] = []
        preparedGroups.reserveCapacity(groups.count)
        for grp in groups {
            let filtered = grp.items.filter {
                minimalChatSidebar.matchesFilter($0.urgency, isArchived: sidebarErgo.archivedSessionIds.contains($0.id))
            }
            for item in filtered where sidebarErgo.pinnedSessionIds.contains(item.id) {
                pinnedRows.append(prepareRow(item))
            }
            let nonPinned = filtered.filter { !sidebarErgo.pinnedSessionIds.contains($0.id) }
            if nonPinned.isEmpty && minimalChatSidebar.triageFilter != .all { continue }
            let rHash = Self.hashId(grp.id)
            repoHashToId[rHash] = grp.id
            let expAnim = minimalChatSidebar.repoExpandAnim[grp.id] ?? (minimalChatSidebar.collapsedRepoIds.contains(grp.id) ? 0.0 : 1.0)
            let rTitle = truncateSidebarLabel(grp.name, maxWidth: max(40.0, m.inner_w - 96.0), style: .sansSmall)
            let brW = atlas.measureWidth(grp.branch, style: .monoStat)
            let rHov = (currentHoveredHit == .minimalSidebarRepoToggle(grp.id))
            preparedGroups.append(PreparedRepoGroup(
                id: grp.id,
                hash: rHash,
                title: rTitle,
                branch: grp.branch,
                branchW: brW,
                expandAnim: expAnim,
                hovered: rHov,
                rows: nonPinned.map(prepareRow)
            ))
        }

        let isLocalWarm = (activeSessionProvider != "openagents" && stackStatus.qwen4WarmOn8093)
        let isCloud = (activeSessionProvider == "openagents")
        let stackState: UInt32 = pluginRegistry.bareModelMode ? 0 : (isLocalWarm ? 1 : (isCloud ? 2 : 0))
        let stackTitle = pluginRegistry.bareModelMode ? "Bare Model" : (isLocalWarm ? "Local Metal" : (isCloud ? "Cloud TEE" : "Zeratul"))
        let permSub = pluginRegistry.bareModelMode ? "0 plugins" : "\(pluginRegistry.enabledIds.count) plugins"
        let themeLbl = theme.label
        let themeW = atlas.measureWidth(themeLbl, style: .monoStat)
        let themeHovered: UInt32 = (currentHoveredHit == .minimalSidebarThemeCycle) ? 1 : 0
        let sashActive: UInt32 = (minimalChatSidebar.isResizing || currentHoveredHit == .minimalSidebarResizeSash) ? 1 : 0

        let renameDraftW: Float = sidebarErgo.renameDraft.isEmpty ? 0.0 : atlas.measureWidth(sidebarErgo.renameDraft, style: .sansSmall)
        var tabBarY: Float = m.panel_y + 138.0
        var effectiveListTop: Float = m.panel_y + 170.0

        // ---- Emit entire Sidebar draw-list through #authority Coax C11 (zero platform UI drawing!) ----
        minimalChatSidebar.coaxSlabs.withUnsafeMutableBufferPointer { slabBuf in
            minimalChatSidebar.coaxTextRuns.withUnsafeMutableBufferPointer { runBuf in
                minimalChatSidebar.coaxHits.withUnsafeMutableBufferPointer { hitBuf in
                    minimalChatSidebar.coaxA11y.withUnsafeMutableBufferPointer { a11yBuf in
                        minimalChatSidebar.coaxUtf8.withUnsafeMutableBufferPointer { utf8Buf in
                            if overlayKind != 0 {
                                cui3d_desktop_bridge_ergo_emit_overlay_chrome(
                                    &cur, &hdr, slabBuf.baseAddress, slabCap, pal,
                                    cui3d_core_v4_t(x: m.panel_x, y: m.panel_y, z: m.panel_w, w: m.panel_h),
                                    fullClipV4, topH, m.vis_alpha, overlayKind == 1 ? 1 : 0, winAct
                                )
                            }
                            var curY = cui3d_desktop_bridge_sidebar_emit_chrome(
                                &cur, &hdr, slabBuf.baseAddress, slabCap, m, pal, fullClipV4
                            )

                            for nav in navRows {
                                let isHov = (currentHoveredHit == .minimalSidebarNav(nav.actionId))
                                curY = nav.label.withCString { lblPtr in
                                    nav.badge.withCString { bdgPtr in
                                        cui3d_desktop_bridge_sidebar_emit_nav_row(
                                            &cur, &hdr,
                                            slabBuf.baseAddress, slabCap,
                                            runBuf.baseAddress, runCap,
                                            hitBuf.baseAddress, hitCap,
                                            a11yBuf.baseAddress, a11yCap,
                                            utf8Buf.baseAddress, utf8Cap,
                                            m, pal, vw, curY, Int32(nav.actionId), nav.icon.rawValue,
                                            nav.active ? 1 : 0, isHov ? 1 : 0, nav.dirty ? 1 : 0,
                                            nav.badgeW, lblPtr, strlen(lblPtr), bdgPtr, strlen(bdgPtr)
                                        )
                                    }
                                }
                            }

                            let showFilesTab = isPluginEnabled(DesktopPluginId.files)
                            let showTriageGrid = isPluginEnabled(DesktopPluginId.triage)
                            let showWorkbenchMode = isPluginEnabled(DesktopPluginId.tbench) && (sidebarErgo.workspaceMode == .workbench)
                            let showThreadsList = (!showWorkbenchMode && (!showFilesTab || minimalChatSidebar.activeTab == .threads))
                            if showThreadsList && showTriageGrid {
                                curY = packedTriageStr.withCString { pkPtr in
                                    triageOffsets.withUnsafeBufferPointer { oBuf in
                                        triageLens.withUnsafeBufferPointer { lBuf in
                                            triageWidths.withUnsafeBufferPointer { wBuf in
                                                cui3d_desktop_bridge_ergo_emit_triage6_bar(
                                                    &cur, &hdr,
                                                    slabBuf.baseAddress, slabCap,
                                                    runBuf.baseAddress, runCap,
                                                    hitBuf.baseAddress, hitCap,
                                                    a11yBuf.baseAddress, a11yCap,
                                                    utf8Buf.baseAddress, utf8Cap,
                                                    m, pal, vw, curY,
                                                    UInt32(minimalChatSidebar.triageFilter.rawValue),
                                                    hoveredTriageIdx,
                                                    pkPtr, strlen(pkPtr),
                                                    oBuf.baseAddress, lBuf.baseAddress, wBuf.baseAddress,
                                                    winAct
                                                )
                                            }
                                        }
                                    }
                                }
                            } else {
                                curY += 8.0
                            }

                            tabBarY = curY
                            effectiveListTop = (showFilesTab || showWorkbenchMode) ? (tabBarY + 30.0) : (tabBarY + 2.0)
                            var mList = m
                            mList.list_top = effectiveListTop
                            let listH = max(0.0, mList.list_bottom - effectiveListTop)
                            minimalChatSidebar.scrollAreaRect = CGRect(
                                x: CGFloat(m.panel_x), y: CGFloat(effectiveListTop),
                                width: CGFloat(m.panel_w), height: CGFloat(listH)
                            )

                            var totalContentH: Float = 0.0
                            if showThreadsList {
                                var contentY = effectiveListTop - minimalChatSidebar.scrollY
                                let startContentY = contentY

                                // Pinned section at top of thread list (emitted via Coax C11)
                                if !pinnedRows.isEmpty {
                                    contentY = cui3d_desktop_bridge_ergo_emit_pinned_header(
                                        &cur, &hdr,
                                        slabBuf.baseAddress, slabCap,
                                        runBuf.baseAddress, runCap,
                                        utf8Buf.baseAddress, utf8Cap,
                                        mList, pal, vw, contentY, winAct
                                    )
                                    let pinClip = cui3d_core_v4_t(
                                        x: max(0.0, mList.panel_x + 2.0),
                                        y: effectiveListTop,
                                        z: min(vw, mList.panel_x + mList.panel_w - 2.0),
                                        w: mList.list_bottom
                                    )
                                    for row in pinnedRows {
                                        let rowStartY = contentY
                                        let sessIdx: Int32 = row.item.liveSessionIndex.map(Int32.init) ?? -1
                                        contentY = row.title.withCString { tPtr in
                                            row.subtitle.withCString { sPtr in
                                                row.badge.withCString { bPtr in
                                                    cui3d_desktop_bridge_sidebar_emit_session_row(
                                                        &cur, &hdr,
                                                        slabBuf.baseAddress, slabCap,
                                                        runBuf.baseAddress, runCap,
                                                        hitBuf.baseAddress, hitCap,
                                                        a11yBuf.baseAddress, a11yCap,
                                                        utf8Buf.baseAddress, utf8Cap,
                                                        mList, pal, pinClip, mList.list_bottom, contentY,
                                                        sessIdx, row.hash,
                                                        UInt32(row.item.urgency.rawValue),
                                                        row.selected ? 1 : 0, row.hovered ? 1 : 0,
                                                        1.0, row.badgeW,
                                                        tPtr, strlen(tPtr), sPtr, strlen(sPtr), bPtr, strlen(bPtr)
                                                    )
                                                }
                                            }
                                        }
                                        let rRect = CGRect(x: CGFloat(m.inner_x + 6.0), y: CGFloat(rowStartY), width: CGFloat(rowW), height: 38.0)
                                        sidebarErgo.sessionRowRects[row.item.id] = rRect
                                        if rowStartY + 38.0 >= effectiveListTop && rowStartY <= mList.list_bottom {
                                            let isBtnAct: UInt32 = (currentHoveredHit == .ergoRowOverflowBtn(row.item.id) || sidebarErgo.overflowSessionId == row.item.id) ? 1 : 0
                                            sidebarErgo.renameDraft.withCString { dPtr in
                                                cui3d_desktop_bridge_ergo_emit_row_decor(
                                                    &cur, &hdr,
                                                    slabBuf.baseAddress, slabCap,
                                                    runBuf.baseAddress, runCap,
                                                    hitBuf.baseAddress, hitCap,
                                                    a11yBuf.baseAddress, a11yCap,
                                                    utf8Buf.baseAddress, utf8Cap,
                                                    pal, cui3d_core_v4_t(x: m.inner_x + 6.0, y: rowStartY, z: rowW, w: 38.0),
                                                    pinClip, m.vis_alpha, row.hash,
                                                    row.unread ? 1 : 0, row.showOverflowBtn ? 1 : 0, isBtnAct,
                                                    row.isRenaming ? 1 : 0, dPtr, strlen(dPtr), renameDraftW, winAct
                                                )
                                            }
                                        }
                                    }
                                    contentY += 8.0
                                }

                                // Repo groups
                                for (gi, grp) in preparedGroups.enumerated() {
                                    contentY = grp.title.withCString { tPtr in
                                        grp.branch.withCString { bPtr in
                                            cui3d_desktop_bridge_sidebar_emit_repo_header(
                                                &cur, &hdr,
                                                slabBuf.baseAddress, slabCap,
                                                runBuf.baseAddress, runCap,
                                                hitBuf.baseAddress, hitCap,
                                                a11yBuf.baseAddress, a11yCap,
                                                utf8Buf.baseAddress, utf8Cap,
                                                mList, pal, vw, contentY, Int32(gi), grp.hash,
                                                grp.expandAnim, grp.hovered ? 1 : 0, grp.branchW,
                                                tPtr, strlen(tPtr), bPtr, strlen(bPtr)
                                            )
                                        }
                                    }

                                    if grp.expandAnim > 0.02 {
                                        let fullGroupH = Float(grp.rows.count) * 40.0
                                        let visibleGroupH = fullGroupH * grp.expandAnim
                                        let groupBottom = contentY + visibleGroupH
                                        let groupClip = cui3d_core_v4_t(
                                            x: max(0.0, mList.panel_x + 2.0),
                                            y: effectiveListTop,
                                            z: min(vw, mList.panel_x + mList.panel_w - 2.0),
                                            w: min(mList.list_bottom, groupBottom)
                                        )
                                        for row in grp.rows {
                                            let rowStartY = contentY
                                            let sessIdx: Int32 = row.item.liveSessionIndex.map(Int32.init) ?? -1
                                            contentY = row.title.withCString { tPtr in
                                                row.subtitle.withCString { sPtr in
                                                    row.badge.withCString { bPtr in
                                                        cui3d_desktop_bridge_sidebar_emit_session_row(
                                                            &cur, &hdr,
                                                            slabBuf.baseAddress, slabCap,
                                                            runBuf.baseAddress, runCap,
                                                            hitBuf.baseAddress, hitCap,
                                                            a11yBuf.baseAddress, a11yCap,
                                                            utf8Buf.baseAddress, utf8Cap,
                                                            mList, pal, groupClip, groupBottom, contentY,
                                                            sessIdx, row.hash,
                                                            UInt32(row.item.urgency.rawValue),
                                                            row.selected ? 1 : 0, row.hovered ? 1 : 0,
                                                            grp.expandAnim, row.badgeW,
                                                            tPtr, strlen(tPtr), sPtr, strlen(sPtr), bPtr, strlen(bPtr)
                                                        )
                                                    }
                                                }
                                            }
                                            let rRect = CGRect(x: CGFloat(m.inner_x + 6.0), y: CGFloat(rowStartY), width: CGFloat(rowW), height: 38.0)
                                            sidebarErgo.sessionRowRects[row.item.id] = rRect
                                            if rowStartY + 38.0 >= effectiveListTop && rowStartY <= min(mList.list_bottom, groupBottom) && grp.expandAnim > 0.75 {
                                                let isBtnAct: UInt32 = (currentHoveredHit == .ergoRowOverflowBtn(row.item.id) || sidebarErgo.overflowSessionId == row.item.id) ? 1 : 0
                                                sidebarErgo.renameDraft.withCString { dPtr in
                                                    cui3d_desktop_bridge_ergo_emit_row_decor(
                                                        &cur, &hdr,
                                                        slabBuf.baseAddress, slabCap,
                                                        runBuf.baseAddress, runCap,
                                                        hitBuf.baseAddress, hitCap,
                                                        a11yBuf.baseAddress, a11yCap,
                                                        utf8Buf.baseAddress, utf8Cap,
                                                        pal, cui3d_core_v4_t(x: m.inner_x + 6.0, y: rowStartY, z: rowW, w: 38.0),
                                                        groupClip, m.vis_alpha, row.hash,
                                                        row.unread ? 1 : 0, row.showOverflowBtn ? 1 : 0, isBtnAct,
                                                        row.isRenaming ? 1 : 0, dPtr, strlen(dPtr), renameDraftW, winAct
                                                    )
                                                }
                                            }
                                        }
                                        contentY = startContentY + (contentY - startContentY) - (fullGroupH - visibleGroupH)
                                    }
                                    contentY += 8.0
                                }

                                totalContentH = max(0.0, contentY - startContentY)
                                minimalChatSidebar.maxScrollY = max(0.0, totalContentH - listH)
                                minimalChatSidebar.scrollY = max(0.0, min(minimalChatSidebar.maxScrollY, minimalChatSidebar.scrollY))
                            }

                            stackTitle.withCString { stPtr in
                                permSub.withCString { pmPtr in
                                    themeLbl.withCString { thPtr in
                                        cui3d_desktop_bridge_sidebar_emit_footer_and_sash(
                                            &cur, &hdr,
                                            slabBuf.baseAddress, slabCap,
                                            runBuf.baseAddress, runCap,
                                            hitBuf.baseAddress, hitCap,
                                            a11yBuf.baseAddress, a11yCap,
                                            utf8Buf.baseAddress, utf8Cap,
                                            mList, pal, vw, fullClipV4,
                                            minimalChatSidebar.scrollY,
                                            minimalChatSidebar.maxScrollY,
                                            totalContentH,
                                            stackState, themeHovered, sashActive, themeW,
                                            stPtr, strlen(stPtr), pmPtr, strlen(pmPtr), thPtr, strlen(thPtr)
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        // ---- Drain Coax-emitted Slabs -> Metal Pass 2 ----
        let emittedSlabs = Int(cur.slab_count)
        for i in 0..<emittedSlabs {
            let s = minimalChatSidebar.coaxSlabs[i]
            pushSlab(
                s.rect.x, s.rect.y, s.rect.z, s.rect.w,
                SIMD4<Float>(s.clip_rect.x, s.clip_rect.y, s.clip_rect.z, s.clip_rect.w),
                SIMD4<Float>(s.fill_color.x, s.fill_color.y, s.fill_color.z, s.fill_color.w),
                SIMD4<Float>(s.accent_color.x, s.accent_color.y, s.accent_color.z, s.accent_color.w),
                s.params.x, s.params.y, s.params.z, s.params.w,
                s.extra.x, s.extra.y, s.extra.z, s.extra.w
            )
        }

        // ---- Drain Coax-emitted TextRuns -> Metal Pass 3 ----
        let emittedRuns = Int(cur.text_run_count)
        for i in 0..<emittedRuns {
            let r = minimalChatSidebar.coaxTextRuns[i]
            let off = Int(r.utf8_offset)
            let len = Int(r.utf8_len)
            guard off >= 0, len > 0, off + len <= minimalChatSidebar.coaxUtf8.count else { continue }
            let str = String(decoding: minimalChatSidebar.coaxUtf8[off..<(off + len)], as: UTF8.self)
            let style = Cui3dGlyphAtlas.Style(rawValue: Int(r.style_id)) ?? .sansSmall
            pushText(
                str,
                r.x_pt,
                r.baseline_y_pt,
                style,
                SIMD4<Float>(r.color.x, r.color.y, r.color.z, r.color.w),
                SIMD4<Float>(r.clip_rect.x, r.clip_rect.y, r.clip_rect.z, r.clip_rect.w),
                0
            )
        }

        // ---- Drain Coax-emitted HitRects + A11y -> Engine Hit Table ----
        let emittedHits = Int(cur.hit_count)
        for i in 0..<emittedHits {
            let h = minimalChatSidebar.coaxHits[i]
            let off = Int(h.label_offset)
            let len = Int(h.label_len)
            let lbl: String = (off >= 0 && len > 0 && off + len <= minimalChatSidebar.coaxUtf8.count)
                ? String(decoding: minimalChatSidebar.coaxUtf8[off..<(off + len)], as: UTF8.self)
                : "Sidebar control"
            let role: NSAccessibility.Role = (h.a11y_role == CUI3D_A11Y_ROLE_ADJUSTABLE) ? .splitter : .button
            let target: HitTarget? = {
                switch h.target_kind {
                case CUI3D_CORE_HIT_SIDEBAR_NAV:
                    return .minimalSidebarNav(Int(h.target_index))
                case CUI3D_CORE_HIT_SIDEBAR_TRIAGE, CUI3D_HIT_ERGO_TRIAGE6:
                    return .minimalSidebarTriage(Int(h.target_index))
                case CUI3D_CORE_HIT_SIDEBAR_REPO_TOGGLE:
                    guard let rid = repoHashToId[h.target_id_hash] else { return nil }
                    return .minimalSidebarRepoToggle(rid)
                case CUI3D_CORE_HIT_SIDEBAR_SESSION_ROW:
                    if h.target_index >= 0 {
                        return .sessionRow(Int(h.target_index))
                    }
                    guard let sid = mockSessionHashToId[h.target_id_hash] else { return nil }
                    return .minimalSidebarMockRow(sid)
                case CUI3D_CORE_HIT_SIDEBAR_THEME_CYCLE:
                    return .minimalSidebarThemeCycle
                case CUI3D_CORE_HIT_SIDEBAR_RESIZE_SASH:
                    return .minimalSidebarResizeSash
                case CUI3D_HIT_ERGO_ROW_MENU_BTN:
                    guard let sid = allSessionHashToId[h.target_id_hash] else { return nil }
                    return .ergoRowOverflowBtn(sid)
                default:
                    return nil
                }
            }()
            if let target {
                registerHit(target, h.rect.x, h.rect.y, h.rect.z, h.rect.w, role, lbl)
            }
        }
        if hdr.has_input_airlock != 0 && hdr.input_airlock.node_slot == 2 {
            sidebarErgo.renameAirlockRect = CGRect(
                x: CGFloat(hdr.input_airlock.x_pt), y: CGFloat(hdr.input_airlock.y_pt),
                width: CGFloat(hdr.input_airlock.w_pt), height: CGFloat(hdr.input_airlock.h_pt)
            )
        }

        // ---- Compact 2-Tab Switch (`Threads` | `Files`) or In-Place Workbench Mode List (Plugin-Gated!) ----
        let sbPanelClip = SIMD4<Float>(max(0.0, m.panel_x), m.panel_y, min(vw, m.panel_x + m.panel_w), m.panel_y + m.panel_h)
        let listClip = SIMD4<Float>(max(0.0, m.panel_x + 2.0), effectiveListTop, min(vw, m.panel_x + m.panel_w - 2.0), m.list_bottom)
        if isPluginEnabled(DesktopPluginId.tbench) && sidebarErgo.workspaceMode == .workbench {
            pushText(
                "Workbench tasks · \(max(tbenchWorkbench.catalog.tasks.count, 15))",
                m.inner_x + 4, tabBarY + 16.0, .monoStat,
                ZeronDark.withAlpha(ZeronDark.accent, m.vis_alpha), sbPanelClip, 0
            )
            var wy = effectiveListTop
            for (ti, task) in tbenchWorkbench.catalog.tasks.prefix(8).enumerated() {
                if wy + 34.0 > m.list_bottom { break }
                let tHov = (currentHoveredHit == .tbenchTaskRow(ti))
                pushSlab(
                    m.inner_x, wy, m.inner_w, 32.0, listClip,
                    ZeronDark.withAlpha(tHov ? ZeronDark.hoverWash : ZeronDark.surfaceBase, m.vis_alpha),
                    ZeronDark.withAlpha(tHov ? ZeronDark.accent : ZeronDark.borderSubtle, m.vis_alpha),
                    6, 0, tHov ? 0.14 : 0, 12, 0, 0, 0.55, 0
                )
                let slugLbl = truncateSidebarLabel(task.slug, maxWidth: max(80.0, m.inner_w - 54.0), style: .sansSmall)
                pushText(slugLbl, m.inner_x + 10.0, wy + 15.0, .sansSmall, ZeronDark.withAlpha(ZeronDark.textPrimary, m.vis_alpha), listClip, 0)
                pushText(task.domain, m.inner_x + 10.0, wy + 27.5, .monoStat, ZeronDark.withAlpha(ZeronDark.textTertiary, m.vis_alpha), listClip, 0)
                let stLbl = (task.warmStatus == .warm) ? "WARM" : "COLD"
                let stW = atlas.measureWidth(stLbl, style: .monoStat)
                pushText(
                    stLbl, m.inner_x + m.inner_w - 8.0 - stW, wy + 16.0, .monoStat,
                    ZeronDark.withAlpha(task.warmStatus == .warm ? ZeronDark.success : ZeronDark.textDisabled, m.vis_alpha), listClip, 0
                )
                registerHit(.tbenchTaskRow(ti), m.inner_x, wy, m.inner_w, 32.0, .button, "Run \(task.slug)")
                wy += 36.0
            }
            return
        }

        guard isPluginEnabled(DesktopPluginId.files) else { return }

        let tabY = tabBarY
        let tabH: Float = 24.0
        let tabGap: Float = 4.0
        let tabW = max(48.0, floor((m.inner_w - tabGap) * 0.5))
        pushSlab(
            m.inner_x, tabY, m.inner_w, tabH,
            sbPanelClip,
            ZeronDark.withAlpha(ZeronDark.wellSunken, m.vis_alpha),
            ZeronDark.withAlpha(ZeronDark.borderSubtle, m.vis_alpha),
            6, 0, 0, 12, 0, 0, 0.55, 0
        )
        for tab in ZeronSidebarTab.allCases {
            let tx = m.inner_x + Float(tab.rawValue) * (tabW + tabGap)
            let isActive = (minimalChatSidebar.activeTab == tab)
            let isHov = (currentHoveredHit == .zeronSidebarTab(tab.rawValue))
            if isActive || isHov {
                pushSlab(
                    tx + 1, tabY + 1, tabW - 2, tabH - 2,
                    sbPanelClip,
                    ZeronDark.withAlpha(isActive ? ZeronDark.accentWash : ZeronDark.hoverWash, m.vis_alpha),
                    ZeronDark.withAlpha(isActive ? ZeronDark.accent : ZeronDark.border, m.vis_alpha),
                    5, 0, 0, 12, 0, 0, isActive ? 0.78 : 0.45, 0
                )
            }
            let lblW = atlas.measureWidth(tab.label, style: .sansSmall)
            pushText(
                tab.label,
                tx + floor((tabW - lblW) * 0.5),
                tabY + 16.0,
                .sansSmall,
                ZeronDark.withAlpha(isActive ? ZeronDark.accentBright : (isHov ? ZeronDark.textPrimary : ZeronDark.textTertiary), m.vis_alpha),
                sbPanelClip,
                0
            )
            registerHit(.zeronSidebarTab(tab.rawValue), tx, tabY, tabW, tabH, .button, "\(tab.label) sidebar tab")
        }

        if minimalChatSidebar.activeTab == .files {
            var mFiles = m
            mFiles.list_top = effectiveListTop
            renderZeronFileTreeSidebarContent(
                m: mFiles,
                pal: pal,
                vw: vw,
                listTopY: effectiveListTop,
                pushSlab: pushSlab,
                pushText: pushText,
                registerHit: registerHit
            )
        }
    }
}
