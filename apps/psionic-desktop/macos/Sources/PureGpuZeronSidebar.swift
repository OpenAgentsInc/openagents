import AppKit
import CoreGraphics
import Foundation

// MARK: - Psionic Code Pure-GPU Left Sidebar (Coax C11 `sidebar.coax` Zero-Alloc Draw-List Host)

enum ZeronSidebarTriageFilter: Int, CaseIterable {
    case all = 0
    case active = 1
    case review = 2

    var label: String {
        switch self {
        case .all: return "All"
        case .active: return "Active"
        case .review: return "Review"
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
    var coaxSlabs: [cui3d_core_instance_t] = Array(repeating: cui3d_core_instance_t(), count: 256)
    var coaxTextRuns: [cui3d_text_run_t] = Array(repeating: cui3d_text_run_t(), count: 256)
    var coaxHits: [cui3d_hit_rect_t] = Array(repeating: cui3d_hit_rect_t(), count: 128)
    var coaxA11y: [cui3d_core_a11y_node_t] = Array(repeating: cui3d_core_a11y_node_t(), count: 128)
    var coaxUtf8: [UInt8] = Array(repeating: 0, count: 8192)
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
                    badge: "+148",
                    urgency: .working,
                    liveSessionIndex: nil
                ),
                ZeronMockSessionItem(
                    id: "mock-oa-fenix",
                    repoId: "openagents",
                    title: "Fenix OARP1 GitHub delta sync",
                    subtitle: "Zeratul · 14m",
                    badge: "2f",
                    urgency: .ready,
                    liveSessionIndex: nil
                ),
                ZeronMockSessionItem(
                    id: "mock-oa-tbench",
                    repoId: "openagents",
                    title: "TBench vllm-deepseek loop",
                    subtitle: "TB 4.1 · 1h",
                    badge: "6/7",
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
                    badge: "PASS",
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

    func matchesFilter(_ urgency: ZeronSidebarUrgency) -> Bool {
        cui3d_desktop_bridge_sidebar_matches_triage(
            UInt32(triageFilter.rawValue),
            UInt32(urgency.rawValue)
        ) != 0
    }
}

// MARK: - Sidebar Animation, Interaction & Coax C11 Metal Pass 2/3 Renderer

extension PureGpuDesktopEngine {
    /// Animated horizontal reservation for the left sidebar via Coax C11 `sidebar.coax`.
    func minimalChatSidebarOuterWidth(vw: Float) -> Float {
        cui3d_desktop_bridge_sidebar_outer_width(
            minimalChatSidebar.widthPt,
            minimalChatSidebar.openAnim,
            vw
        )
    }

    func tickMinimalChatSidebar(dt: Float) {
        minimalChatSidebar.openAnim = cui3d_desktop_bridge_sidebar_open_step(
            minimalChatSidebar.openAnim,
            minimalChatSidebar.isOpen ? 1 : 0,
            minimalChatSidebar.widthPt,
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
        case 0:
            if minimalChat.mode == .live {
                startNewLiveMinimalChatSession()
            } else {
                minimalChatSidebar.selectedMockSessionId = "mock-oa-sidebar"
                replayFullOnboardingToMinimalChat()
            }
        case 1:
            minimalChat.zeronAddMenuOpen = false
            minimalChat.zeronModelMenuOpen = false
            minimalChat.zeronContextHoverOpen = false
            minimalChat.zeronRepoMenuOpen = false
            if tbenchWorkbench.isOpen {
                tbenchWorkbench.close()
            } else {
                openTBenchWorkbenchPicker(query: "")
            }
        case 2:
            minimalChat.zeronAddMenuOpen = false
            minimalChat.zeronModelMenuOpen = false
            minimalChat.zeronContextHoverOpen = false
            tbenchWorkbench.close()
            minimalChat.zeronRepoMenuOpen.toggle()
        default:
            break
        }
    }

    func selectMockSidebarSession(id: String) {
        minimalChatSidebar.selectedMockSessionId = id
        for grp in minimalChatSidebar.mockGroups {
            if let item = grp.items.first(where: { $0.id == id }) {
                activeSessionTitle = item.title
                if minimalChat.mode == .live {
                    zeratulActivity = "\(grp.name) · \(item.title)"
                }
                break
            }
        }
    }

    private func buildSidebarGroupsForDisplay() -> [ZeronMockRepoGroup] {
        var groups = minimalChatSidebar.mockGroups
        guard minimalChat.mode == .live, !recentSessions.isEmpty else {
            return groups
        }
        var liveItems: [ZeronMockSessionItem] = []
        for (idx, sess) in recentSessions.prefix(6).enumerated() {
            let shortModel = sess.model.replacingOccurrences(of: "openagents/", with: "").replacingOccurrences(of: "psionic/", with: "")
            let urg: ZeronSidebarUrgency = (sess.status == "running") ? .working : (sess.id == activeSessionId ? .ready : .idle)
            liveItems.append(ZeronMockSessionItem(
                id: "live-\(sess.id)",
                repoId: "openagents",
                title: sess.title.isEmpty ? "Zeratul session" : sess.title,
                subtitle: "\(shortModel) · \(sess.turns)t",
                badge: sess.status == "running" ? "LIVE" : nil,
                urgency: urg,
                liveSessionIndex: idx
            ))
        }
        if !groups.isEmpty {
            let first = groups[0]
            groups[0] = ZeronMockRepoGroup(
                id: first.id,
                name: first.name,
                branch: first.branch,
                items: liveItems + first.items
            )
        }
        return groups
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

        let m = cui3d_desktop_bridge_sidebar_layout(
            minimalChatSidebar.widthPt,
            minimalChatSidebar.openAnim,
            vw,
            vh,
            topH,
            fadeA
        )
        guard m.panel_w > 0.0, m.vis_alpha > 0.0 else { return }

        minimalChatSidebar.sidebarOuterRect = CGRect(
            x: CGFloat(m.panel_x), y: CGFloat(m.panel_y),
            width: CGFloat(m.panel_w), height: CGFloat(m.panel_h)
        )
        let effectiveListTop = m.list_top + 30.0
        let listH = max(0.0, m.list_bottom - effectiveListTop)
        minimalChatSidebar.scrollAreaRect = CGRect(
            x: CGFloat(m.panel_x), y: CGFloat(effectiveListTop),
            width: CGFloat(m.panel_w), height: CGFloat(listH)
        )

        let pal = cui3d_desktop_bridge_palette(CUI3D_CORE_THEME_PSIONIC_UNN)
        let fullClipV4 = cui3d_core_v4_t(x: fullClip.x, y: fullClip.y, z: fullClip.z, w: fullClip.w)
        var cur = cui3d_frame_cursors_t()
        var hdr = cui3d_core_slab_header_t()
        minimalChatSidebar.coaxFrameSeq &+= 1
        cui3d_bridge_frame_begin(&cur, &hdr, minimalChatSidebar.coaxFrameSeq, 1)

        var repoHashToId: [UInt64: String] = [:]
        var mockSessionHashToId: [UInt64: String] = [:]

        let slabCap = minimalChatSidebar.coaxSlabs.count
        let runCap = minimalChatSidebar.coaxTextRuns.count
        let hitCap = minimalChatSidebar.coaxHits.count
        let a11yCap = minimalChatSidebar.coaxA11y.count
        let utf8Cap = minimalChatSidebar.coaxUtf8.count

        // Prepare strings & measurements outside the raw buffer borrows
        let navRows: [(icon: ZeronIconId, label: String, badge: String, badgeW: Float, active: Bool, dirty: Bool)] = [
            (.plus, "New session", "Cmd+N", atlas.measureWidth("Cmd+N", style: .monoStat), false, false),
            {
                let b = "\(max(tbenchWorkbench.catalog.tasks.count, 15))"
                return (.terminal, "Workbench", b, atlas.measureWidth(b, style: .monoStat), tbenchWorkbench.isOpen, false)
            }(),
            {
                let b = fenixSandbox.hasDirtyOverlay ? "dirty" : (fenixSandbox.summary.fileCount > 0 ? "\(fenixSandbox.summary.fileCount)f" : "demo")
                return (.gitBranch, "Fenix repo", b, atlas.measureWidth(b, style: .monoStat), minimalChat.zeronRepoMenuOpen, b == "dirty")
            }()
        ]

        let groups = buildSidebarGroupsForDisplay()
        let allItems = groups.flatMap { $0.items }
        let activeCount = allItems.filter { $0.urgency == .working }.count
        let reviewCount = allItems.filter { $0.urgency == .review || $0.urgency == .ready }.count
        let filterCounts = [allItems.count, activeCount, reviewCount]
        let triageLabels = ZeronSidebarTriageFilter.allCases.enumerated().map { (fi, f) -> (String, Float) in
            let cnt = filterCounts[fi]
            let lbl = cnt > 0 ? "\(f.label) \(cnt)" : f.label
            return (lbl, atlas.measureWidth(lbl, style: .monoStat))
        }
        let hoveredTriageIdx: Int32 = {
            if case .minimalSidebarTriage(let idx) = currentHoveredHit { return Int32(idx) }
            return -1
        }()

        // Pre-format truncated repo/session labels so Coax emitters remain 100% zero-alloc
        struct PreparedSessionRow {
            let item: ZeronMockSessionItem
            let hash: UInt64
            let title: String
            let subtitle: String
            let badge: String
            let badgeW: Float
            let selected: Bool
            let hovered: Bool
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

        var preparedGroups: [PreparedRepoGroup] = []
        preparedGroups.reserveCapacity(groups.count)
        let rowW = m.inner_w - 6.0
        for grp in groups {
            let filtered = grp.items.filter { minimalChatSidebar.matchesFilter($0.urgency) }
            if filtered.isEmpty && minimalChatSidebar.triageFilter != .all { continue }
            let rHash = Self.hashId(grp.id)
            repoHashToId[rHash] = grp.id
            let expAnim = minimalChatSidebar.repoExpandAnim[grp.id] ?? (minimalChatSidebar.collapsedRepoIds.contains(grp.id) ? 0.0 : 1.0)
            let rTitle = truncateSidebarLabel(grp.name, maxWidth: max(40.0, m.inner_w - 96.0), style: .sansSmall)
            let brW = atlas.measureWidth(grp.branch, style: .monoStat)
            let rHov = (currentHoveredHit == .minimalSidebarRepoToggle(grp.id))

            var prepRows: [PreparedSessionRow] = []
            prepRows.reserveCapacity(filtered.count)
            for item in filtered {
                let sHash = Self.hashId(item.id)
                if item.liveSessionIndex == nil {
                    mockSessionHashToId[sHash] = item.id
                }
                let bStr = item.badge ?? ""
                let bW: Float = bStr.isEmpty ? 0.0 : atlas.measureWidth(bStr, style: .monoStat)
                let badgeReserve: Float = (bW > 0.0) ? (bW + 22.0) : 10.0
                let tStr = truncateSidebarLabel(item.title, maxWidth: max(60.0, rowW - 27.0 - badgeReserve), style: .sansSmall)
                let subStr = truncateSidebarLabel(item.subtitle, maxWidth: max(60.0, rowW - 34.0), style: .monoStat)
                let target: HitTarget = (item.liveSessionIndex != nil)
                    ? .sessionRow(item.liveSessionIndex!)
                    : .minimalSidebarMockRow(item.id)
                let isSelected: Bool = {
                    if let liveIdx = item.liveSessionIndex, liveIdx < recentSessions.count {
                        return recentSessions[liveIdx].id == activeSessionId
                    }
                    return minimalChatSidebar.selectedMockSessionId == item.id
                }()
                prepRows.append(PreparedSessionRow(
                    item: item,
                    hash: sHash,
                    title: tStr,
                    subtitle: subStr,
                    badge: bStr,
                    badgeW: bW,
                    selected: isSelected,
                    hovered: currentHoveredHit == target
                ))
            }
            preparedGroups.append(PreparedRepoGroup(
                id: grp.id,
                hash: rHash,
                title: rTitle,
                branch: grp.branch,
                branchW: brW,
                expandAnim: expAnim,
                hovered: rHov,
                rows: prepRows
            ))
        }

        let isLocalWarm = (activeSessionProvider != "openagents" && stackStatus.qwen4WarmOn8093)
        let isCloud = (activeSessionProvider == "openagents")
        let stackState: UInt32 = isLocalWarm ? 1 : (isCloud ? 2 : 0)
        let stackTitle = isLocalWarm ? "Local Metal PQ4A" : (isCloud ? "Cloud PQ4A TEE" : "Zeratul Local")
        let permSub = "\(permissionMode.uiLabel) · \(minimalChat.mode == .live ? "Live" : "Demo")"
        let themeLbl = theme.label
        let themeW = atlas.measureWidth(themeLbl, style: .monoStat)
        let themeHovered: UInt32 = (currentHoveredHit == .minimalSidebarThemeCycle) ? 1 : 0
        let sashActive: UInt32 = (minimalChatSidebar.isResizing || currentHoveredHit == .minimalSidebarResizeSash) ? 1 : 0

        // ---- Emit entire Sidebar draw-list through #authority Coax C11 ----
        minimalChatSidebar.coaxSlabs.withUnsafeMutableBufferPointer { slabBuf in
            minimalChatSidebar.coaxTextRuns.withUnsafeMutableBufferPointer { runBuf in
                minimalChatSidebar.coaxHits.withUnsafeMutableBufferPointer { hitBuf in
                    minimalChatSidebar.coaxA11y.withUnsafeMutableBufferPointer { a11yBuf in
                        minimalChatSidebar.coaxUtf8.withUnsafeMutableBufferPointer { utf8Buf in
                            var curY = cui3d_desktop_bridge_sidebar_emit_chrome(
                                &cur, &hdr, slabBuf.baseAddress, slabCap, m, pal, fullClipV4
                            )

                            for (ni, nav) in navRows.enumerated() {
                                let isHov = (currentHoveredHit == .minimalSidebarNav(ni))
                                curY = nav.label.withCString { lblPtr in
                                    nav.badge.withCString { bdgPtr in
                                        cui3d_desktop_bridge_sidebar_emit_nav_row(
                                            &cur, &hdr,
                                            slabBuf.baseAddress, slabCap,
                                            runBuf.baseAddress, runCap,
                                            hitBuf.baseAddress, hitCap,
                                            a11yBuf.baseAddress, a11yCap,
                                            utf8Buf.baseAddress, utf8Cap,
                                            m, pal, vw, curY, Int32(ni), nav.icon.rawValue,
                                            nav.active ? 1 : 0, isHov ? 1 : 0, nav.dirty ? 1 : 0,
                                            nav.badgeW, lblPtr, strlen(lblPtr), bdgPtr, strlen(bdgPtr)
                                        )
                                    }
                                }
                            }

                            var totalContentH: Float = 0.0
                            if minimalChatSidebar.activeTab == .threads {
                                _ = triageLabels[0].0.withCString { l0 in
                                    triageLabels[1].0.withCString { l1 in
                                        triageLabels[2].0.withCString { l2 in
                                            cui3d_desktop_bridge_sidebar_emit_triage_bar(
                                                &cur, &hdr,
                                                slabBuf.baseAddress, slabCap,
                                                runBuf.baseAddress, runCap,
                                                hitBuf.baseAddress, hitCap,
                                                a11yBuf.baseAddress, a11yCap,
                                                utf8Buf.baseAddress, utf8Cap,
                                                m, pal, vw, curY,
                                                UInt32(minimalChatSidebar.triageFilter.rawValue),
                                                hoveredTriageIdx,
                                                l0, strlen(l0), triageLabels[0].1,
                                                l1, strlen(l1), triageLabels[1].1,
                                                l2, strlen(l2), triageLabels[2].1
                                            )
                                        }
                                    }
                                }

                                var contentY = effectiveListTop - minimalChatSidebar.scrollY
                                let startContentY = contentY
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
                                                m, pal, vw, contentY, Int32(gi), grp.hash,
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
                                            x: max(0.0, m.panel_x + 2.0),
                                            y: effectiveListTop,
                                            z: min(vw, m.panel_x + m.panel_w - 2.0),
                                            w: min(m.list_bottom, groupBottom)
                                        )
                                        for row in grp.rows {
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
                                                            m, pal, groupClip, groupBottom, contentY,
                                                            sessIdx, row.hash,
                                                            UInt32(row.item.urgency.rawValue),
                                                            row.selected ? 1 : 0, row.hovered ? 1 : 0,
                                                            grp.expandAnim, row.badgeW,
                                                            tPtr, strlen(tPtr), sPtr, strlen(sPtr), bPtr, strlen(bPtr)
                                                        )
                                                    }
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
                                            m, pal, vw, fullClipV4,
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
                case CUI3D_CORE_HIT_SIDEBAR_TRIAGE:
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
                default:
                    return nil
                }
            }()
            if let target {
                registerHit(target, h.rect.x, h.rect.y, h.rect.z, h.rect.w, role, lbl)
            }
        }

        // ---- Wave C11: Compact 2-Tab Switch (`Threads` | `Files`) + Coax File Tree Content ----
        let sbPanelClip = SIMD4<Float>(max(0.0, m.panel_x), m.panel_y, min(vw, m.panel_x + m.panel_w), m.panel_y + m.panel_h)
        let tabY = m.list_top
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
            // Subtle workspace rollup badge in the triage bar slot when Files tab is active
            let statusLine = "CoW tree · \(zeronSuite.ftEntries.count) nodes"
            pushText(statusLine, m.inner_x + 4, m.list_top - 14.0, .monoStat, ZeronDark.withAlpha(ZeronDark.textTertiary, m.vis_alpha), sbPanelClip, 0)
            renderZeronFileTreeSidebarContent(
                m: m,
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
