import AppKit
import CoreGraphics
import Foundation

// MARK: - Psionic Code Pure-GPU Left Sidebar (Zeron ZGX `sidebar.luau` + `motion.luau` + Floating Switchglass Card)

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
    static let defaultWidthPt: Float = 256.0
    static let minWidthPt: Float = 216.0
    static let maxWidthPt: Float = 360.0
    static let outerInsetPt: Float = 8.0

    var isOpen: Bool = true
    var openAnim: Float = 1.0
    var widthPt: Float = PureGpuZeronSidebarState.defaultWidthPt
    var isResizing: Bool = false
    var scrollY: Float = 0.0
    var maxScrollY: Float = 0.0
    var scrollAreaRect: CGRect = .zero
    var sidebarOuterRect: CGRect = .zero
    var triageFilter: ZeronSidebarTriageFilter = .all
    var collapsedRepoIds: Set<String> = []
    var repoExpandAnim: [String: Float] = [:]
    var selectedMockSessionId: String? = "mock-oa-sidebar"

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
        switch triageFilter {
        case .all:
            return true
        case .active:
            return urgency == .working
        case .review:
            return urgency == .review || urgency == .ready
        }
    }
}

// MARK: - Sidebar Animation, Interaction & Metal Pass 2/3 Renderer

extension PureGpuDesktopEngine {
    /// Animated horizontal reservation for the left sidebar so the chat column stays optically centered.
    func minimalChatSidebarOuterWidth(vw: Float) -> Float {
        guard vw >= 560 else { return 0 }
        let clampedW = min(minimalChatSidebar.widthPt, max(PureGpuZeronSidebarState.minWidthPt, vw * 0.36))
        let targetOuter = clampedW + PureGpuZeronSidebarState.outerInsetPt
        return floor(targetOuter * minimalChatSidebar.openAnim)
    }

    func tickMinimalChatSidebar(dt: Float) {
        let targetOpen: Float = minimalChatSidebar.isOpen ? 1.0 : 0.0
        if reducedMotion || abs(targetOpen - minimalChatSidebar.openAnim) < 0.003 {
            minimalChatSidebar.openAnim = targetOpen
        } else {
            // Zeron `motion.luau` distance-scaled sidebar timing (~180ms critically eased)
            let distRatio = max(1.0, min(240.0 / 180.0, sqrt(max(1.0, minimalChatSidebar.widthPt) / 256.0)))
            let rate: Float = 18.0 / distRatio
            let alpha = min(1.0, 1.0 - exp(-dt * rate))
            minimalChatSidebar.openAnim += (targetOpen - minimalChatSidebar.openAnim) * alpha
        }

        for grp in minimalChatSidebar.mockGroups {
            let target: Float = minimalChatSidebar.collapsedRepoIds.contains(grp.id) ? 0.0 : 1.0
            let cur = minimalChatSidebar.repoExpandAnim[grp.id] ?? target
            if reducedMotion || abs(target - cur) < 0.004 {
                minimalChatSidebar.repoExpandAnim[grp.id] = target
            } else {
                let alpha = min(1.0, 1.0 - exp(-dt * 20.0))
                minimalChatSidebar.repoExpandAnim[grp.id] = cur + (target - cur) * alpha
            }
        }
    }

    func handleSidebarResizeDrag(at pt: CGPoint, viewportWidthPt: Float) {
        guard minimalChatSidebar.isResizing else { return }
        let maxAllowed = min(PureGpuZeronSidebarState.maxWidthPt, max(PureGpuZeronSidebarState.minWidthPt, viewportWidthPt * 0.44))
        let rawW = Float(pt.x) - PureGpuZeronSidebarState.outerInsetPt
        minimalChatSidebar.widthPt = max(PureGpuZeronSidebarState.minWidthPt, min(maxAllowed, rawW))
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
        // Surface real live daemon sessions right at the top of the primary `openagents` repo group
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
        if atlas.measureWidth(text, style: style) <= maxWidth { return text }
        var out = ""
        let ellipsisW = atlas.measureWidth("…", style: style)
        let budget = max(12, maxWidth - ellipsisW)
        var w: Float = 0
        for ch in text {
            let s = String(ch)
            let cw = atlas.measureWidth(s, style: style)
            if w + cw > budget { break }
            out.append(ch)
            w += cw
        }
        return out + "…"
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

        guard vw >= 560, minimalChatSidebar.openAnim > 0.01 else { return }

        let inset = PureGpuZeronSidebarState.outerInsetPt
        let panelW = min(minimalChatSidebar.widthPt, max(PureGpuZeronSidebarState.minWidthPt, vw * 0.36))
        let slideOffset = (1.0 - minimalChatSidebar.openAnim) * (panelW + inset + 12.0)
        let panelX: Float = inset - slideOffset
        let panelY: Float = topH + inset
        let panelH: Float = max(200, vh - panelY - inset)
        let visA: Float = fadeA * min(1.0, minimalChatSidebar.openAnim * 1.15)

        minimalChatSidebar.sidebarOuterRect = CGRect(
            x: CGFloat(panelX), y: CGFloat(panelY),
            width: CGFloat(panelW), height: CGFloat(panelH)
        )

        let panelClip = SIMD4<Float>(
            max(0, panelX), panelY,
            min(vw, panelX + panelW), panelY + panelH
        )

        // Outer Floating Psionic × UNN Electrochromic Switchglass Card (Kind 12, Mode 1 luminous corner brackets)
        pushSlab(
            panelX, panelY, panelW, panelH,
            fullClip,
            ZeronDark.withAlpha(ZeronDark.cardBg, 0.96 * visA),
            ZeronDark.withAlpha(ZeronDark.border, visA),
            10, 18, 0, 12, 1.0, 0, 0.88, 0
        )

        let padX: Float = 10
        let innerX = panelX + padX
        let innerW = panelW - padX * 2
        var curY = panelY + 10

        // ---- 1. Top Primary Navigation Rows (`M06 SidebarNavRow` + Zeron HUD style) ----
        let navRows: [(icon: ZeronIconId, label: String, badge: String?, active: Bool)] = [
            (.plus, "New session", "Cmd+N", false),
            (.terminal, "Workbench", "\(max(tbenchWorkbench.catalog.tasks.count, 15))", tbenchWorkbench.isOpen),
            (.gitBranch, "Fenix repo", fenixSandbox.hasDirtyOverlay ? "dirty" : (fenixSandbox.summary.fileCount > 0 ? "\(fenixSandbox.summary.fileCount)f" : "demo"), minimalChat.zeronRepoMenuOpen)
        ]

        let navRowH: Float = 28
        for (ni, nav) in navRows.enumerated() {
            let target = HitTarget.minimalSidebarNav(ni)
            let isHov = (currentHoveredHit == target)
            let fill = nav.active ? ZeronDark.selectedWash : (isHov ? ZeronDark.hoverWash : SIMD4<Float>(0, 0, 0, 0))
            let edge = nav.active ? ZeronDark.borderStrong : (isHov ? ZeronDark.border : SIMD4<Float>(0, 0, 0, 0))
            if nav.active || isHov {
                pushSlab(
                    innerX, curY, innerW, navRowH,
                    panelClip,
                    ZeronDark.withAlpha(fill, visA),
                    ZeronDark.withAlpha(edge, visA),
                    6, 0, isHov ? 0.18 : 0.0, 12, 2.0, nav.active ? 1.0 : 0.0, nav.active ? 0.85 : 0.45, 0
                )
            }
            let iconCol = nav.active ? ZeronDark.accentBright : (isHov ? ZeronDark.textPrimary : ZeronDark.textSecondary)
            pushSlab(innerX + 8, curY + 7, 14, 14, panelClip, .zero, ZeronDark.withAlpha(iconCol, visA), 0, 0, 0, 15, nav.icon.rawValue, 0, 0, 0)
            pushText(nav.label, innerX + 29, curY + 18.0, .sansSmall, ZeronDark.withAlpha(nav.active || isHov ? ZeronDark.textPrimary : ZeronDark.textSecondary, visA), panelClip, 0)

            if let badge = nav.badge, !badge.isEmpty {
                let bw = atlas.measureWidth(badge, style: .monoStat) + 10
                let bx = innerX + innerW - 6 - bw
                let isDirtyBadge = (badge == "dirty")
                pushSlab(
                    bx, curY + 5.5, bw, 17,
                    panelClip,
                    ZeronDark.withAlpha(isDirtyBadge ? ZeronDark.warningWash : ZeronDark.surfaceBase, visA),
                    ZeronDark.withAlpha(isDirtyBadge ? ZeronDark.warning : ZeronDark.borderSubtle, visA),
                    4, 0, 0, 12, 0, 0, 0.70, 0
                )
                pushText(badge, bx + 5, curY + 17.0, .monoStat, ZeronDark.withAlpha(isDirtyBadge ? ZeronDark.warning : ZeronDark.textTertiary, visA), panelClip, 0)
            }
            registerHit(target, innerX, curY, innerW, navRowH, .button, nav.label)
            curY += navRowH + 2
        }

        curY += 6
        // Fine HUD hairline divider
        pushSlab(innerX, curY, innerW, 1, panelClip, ZeronDark.withAlpha(ZeronDark.borderSubtle, visA), .zero, 0, 0, 0, 6, 0, 0, 0, 0)
        curY += 8

        // ---- 2. Triage Urgency Filter Pill Strip (`All` | `Active` | `Review`) ----
        let groups = buildSidebarGroupsForDisplay()
        let allItems = groups.flatMap { $0.items }
        let activeCount = allItems.filter { $0.urgency == .working }.count
        let reviewCount = allItems.filter { $0.urgency == .review || $0.urgency == .ready }.count
        let filterCounts = [allItems.count, activeCount, reviewCount]

        let segH: Float = 24
        pushSlab(innerX, curY, innerW, segH, panelClip, ZeronDark.withAlpha(ZeronDark.wellSunken, visA), ZeronDark.withAlpha(ZeronDark.borderSubtle, visA), 6, 0, 0, 12, 0, 0, 0.72, 0)
        let segW = (innerW - 4) / Float(ZeronSidebarTriageFilter.allCases.count)
        for (fi, filter) in ZeronSidebarTriageFilter.allCases.enumerated() {
            let fx = innerX + 2 + Float(fi) * segW
            let fy = curY + 2
            let fh = segH - 4
            let isSel = (minimalChatSidebar.triageFilter == filter)
            let target = HitTarget.minimalSidebarTriage(fi)
            let isHov = (currentHoveredHit == target)
            if isSel || isHov {
                pushSlab(
                    fx, fy, segW, fh,
                    panelClip,
                    ZeronDark.withAlpha(isSel ? ZeronDark.selectedWash : ZeronDark.hoverWash, visA),
                    ZeronDark.withAlpha(isSel ? ZeronDark.accent : ZeronDark.borderSubtle, visA),
                    4.5, 0, 0, 12, 0, 0, isSel ? 0.85 : 0.40, 0
                )
            }
            let cnt = filterCounts[fi]
            let lbl = cnt > 0 ? "\(filter.label) \(cnt)" : filter.label
            let lw = atlas.measureWidth(lbl, style: .monoStat)
            let lx = fx + max(4, (segW - lw) * 0.5)
            let textCol = isSel ? ZeronDark.accentBright : (isHov ? ZeronDark.textPrimary : ZeronDark.textTertiary)
            let tabClip = SIMD4<Float>(fx + 2, fy, fx + segW - 2, fy + fh)
            pushText(lbl, lx, fy + 13.5, .monoStat, ZeronDark.withAlpha(textCol, visA), tabClip, 0)
            registerHit(target, fx, fy, segW, fh, .radioButton, "Filter \(filter.label) sessions")
        }
        curY += segH + 10

        // ---- 3. Pinned Bottom Footer Reservation ----
        let footerH: Float = 54
        let footerY: Float = panelY + panelH - footerH - 8
        let listTop: Float = curY
        let listBottom: Float = max(listTop + 40, footerY - 8)
        let listH: Float = listBottom - listTop

        minimalChatSidebar.scrollAreaRect = CGRect(
            x: CGFloat(panelX), y: CGFloat(listTop),
            width: CGFloat(panelW), height: CGFloat(listH)
        )
        let listClip = SIMD4<Float>(
            max(0, panelX + 2), listTop,
            min(vw, panelX + panelW - 2), listBottom
        )

        // ---- 4. Scrollable Repository-Grouped Session Tree ----
        var contentY: Float = listTop - minimalChatSidebar.scrollY
        let startContentY = contentY

        for grp in groups {
            let filtered = grp.items.filter { minimalChatSidebar.matchesFilter($0.urgency) }
            if filtered.isEmpty && minimalChatSidebar.triageFilter != .all {
                continue
            }

            let hdrH: Float = 24
            let expandAnim = minimalChatSidebar.repoExpandAnim[grp.id] ?? (minimalChatSidebar.collapsedRepoIds.contains(grp.id) ? 0.0 : 1.0)
            let repoTarget = HitTarget.minimalSidebarRepoToggle(grp.id)
            let isRepoHov = (currentHoveredHit == repoTarget)

            if contentY + hdrH >= listTop - 4 && contentY <= listBottom + 4 {
                if isRepoHov {
                    pushSlab(innerX, contentY, innerW, hdrH, listClip, ZeronDark.withAlpha(ZeronDark.hoverWash, visA), .zero, 5, 0, 0, 12, 0, 0, 0, 0)
                }
                // Rotating chevron (0 = right, pi/2 = down)
                let chevAngle: Float = expandAnim * (Float.pi * 0.5)
                pushSlab(innerX + 4, contentY + 6.5, 11, 11, listClip, .zero, ZeronDark.withAlpha(ZeronDark.textTertiary, visA), 0, 0, 0, 15, ZeronIconId.chevron.rawValue, chevAngle, 0, 0)
                // Folder icon
                pushSlab(innerX + 18, contentY + 6, 12, 12, listClip, .zero, ZeronDark.withAlpha(ZeronDark.accent, 0.82 * visA), 0, 0, 0, 15, ZeronIconId.folder.rawValue, 0, 0, 0)
                // Repo name
                let repoTitle = truncateSidebarLabel(grp.name, maxWidth: innerW - 96, style: .sansSmall)
                pushText(repoTitle, innerX + 35, contentY + 15.5, .sansSmall, ZeronDark.withAlpha(isRepoHov ? ZeronDark.textPrimary : ZeronDark.textSecondary, visA), listClip, 0)
                // Branch pill on right
                let brW = atlas.measureWidth(grp.branch, style: .monoStat)
                pushText(grp.branch, innerX + innerW - 6 - brW, contentY + 15.5, .monoStat, ZeronDark.withAlpha(ZeronDark.textDisabled, visA), listClip, 0)

                if contentY >= listTop - 2 && contentY + hdrH <= listBottom + 2 {
                    registerHit(repoTarget, innerX, contentY, innerW, hdrH, .button, "Toggle \(grp.name) repository")
                }
            }
            contentY += hdrH + 2

            if expandAnim > 0.02 {
                let rowH: Float = 38
                let rowGap: Float = 2
                let fullGroupH = Float(filtered.count) * (rowH + rowGap)
                let visibleGroupH = fullGroupH * expandAnim
                let groupBottom = contentY + visibleGroupH
                let groupClip = SIMD4<Float>(listClip.x, listClip.y, listClip.z, min(listClip.w, groupBottom))

                for item in filtered {
                    let ry = contentY
                    let target: HitTarget = (item.liveSessionIndex != nil)
                        ? .sessionRow(item.liveSessionIndex!)
                        : .minimalSidebarMockRow(item.id)
                    let isSelected: Bool = {
                        if let liveIdx = item.liveSessionIndex, liveIdx < recentSessions.count {
                            return recentSessions[liveIdx].id == activeSessionId
                        }
                        return minimalChatSidebar.selectedMockSessionId == item.id
                    }()
                    let isHov = (currentHoveredHit == target)

                    if ry + rowH >= groupClip.y - 2 && ry <= groupClip.w + 2 {
                        let rx = innerX + 6
                        let rw = innerW - 6
                        if isSelected || isHov {
                            pushSlab(
                                rx, ry, rw, rowH,
                                groupClip,
                                ZeronDark.withAlpha(isSelected ? ZeronDark.selectedWash : ZeronDark.hoverWash, visA),
                                ZeronDark.withAlpha(isSelected ? ZeronDark.accent : ZeronDark.borderSubtle, visA),
                                6, 0, isHov ? 0.16 : 0.0, 12,
                                isSelected ? 2.0 : 0.0,
                                isSelected ? 1.0 : 0.0, // Rocinante/UNN 3px cyan active edge bar!
                                isSelected ? 0.80 : 0.40,
                                0
                            )
                        }

                        // Status ring / animated working spinner
                        switch item.urgency {
                        case .working:
                            pushSlab(rx + 8, ry + 12, 13, 13, groupClip, .zero, ZeronDark.withAlpha(ZeronDark.accentBright, visA), 0, 0, 0, 13, 0, 0, 0, 0)
                        case .review:
                            pushSlab(rx + 9, ry + 13, 11, 11, groupClip, ZeronDark.wellSunken, ZeronDark.withAlpha(ZeronDark.warning, visA), 0, 0, 0, 3, 0, 0, 0, 1.0)
                        case .ready:
                            pushSlab(rx + 9, ry + 13, 11, 11, groupClip, ZeronDark.wellSunken, ZeronDark.withAlpha(ZeronDark.success, visA), 0, 0, 0, 3, 0, 0, 0, 1.0)
                        case .idle:
                            pushSlab(rx + 9, ry + 13, 11, 11, groupClip, ZeronDark.wellSunken, ZeronDark.withAlpha(ZeronDark.textDisabled, visA), 0, 0, 0, 3, 0, 0, 0, 0.75)
                        }

                        let badgeW: Float = item.badge.map { atlas.measureWidth($0, style: .monoStat) + 8 } ?? 0
                        let badgeReserve: Float = (badgeW > 0) ? (badgeW + 14) : 10
                        let titleMaxW = max(60, rw - 27 - badgeReserve)
                        let titleStr = truncateSidebarLabel(item.title, maxWidth: titleMaxW, style: .sansSmall)
                        let titleCol = isSelected ? ZeronDark.textPrimary : (isHov ? ZeronDark.textPrimary : ZeronDark.textSecondary)
                        pushText(titleStr, rx + 27, ry + 16.5, .sansSmall, ZeronDark.withAlpha(titleCol, visA), groupClip, 0)

                        let subStr = truncateSidebarLabel(item.subtitle, maxWidth: max(60, rw - 34), style: .monoStat)
                        pushText(subStr, rx + 27, ry + 31.0, .monoStat, ZeronDark.withAlpha(ZeronDark.textTertiary, visA), groupClip, 0)

                        if let badge = item.badge, !badge.isEmpty {
                            let bx = rx + rw - 6 - badgeW
                            let bCol: SIMD4<Float> = {
                                switch item.urgency {
                                case .working: return ZeronDark.accentBright
                                case .review: return ZeronDark.warning
                                case .ready: return ZeronDark.success
                                case .idle: return ZeronDark.textTertiary
                                }
                            }()
                            pushText(badge, bx + 4, ry + 16.5, .monoStat, ZeronDark.withAlpha(bCol, 0.90 * visA), groupClip, 0)
                        }

                        if ry >= listTop - 2 && ry + rowH <= min(listBottom, groupBottom) + 2 && expandAnim > 0.75 {
                            registerHit(target, rx, ry, rw, rowH, .button, "Open session \(item.title)")
                        }
                    }
                    contentY += rowH + rowGap
                }
                contentY = startContentY + (contentY - startContentY) - (fullGroupH - visibleGroupH)
            }
            contentY += 8
        }

        let totalContentH = max(0, (contentY - startContentY))
        minimalChatSidebar.maxScrollY = max(0, totalContentH - listH)
        minimalChatSidebar.scrollY = max(0, min(minimalChatSidebar.maxScrollY, minimalChatSidebar.scrollY))

        // Scroll fade scrims + ultra-thin 3pt cyan pill scrollbar (Claude Desktop / Zeron polish)
        if minimalChatSidebar.scrollY > 2.0 {
            pushSlab(panelX + 2, listTop, panelW - 4, 14, listClip, ZeronDark.withAlpha(ZeronDark.cardBg, 0.92 * visA), .zero, 0, 0, 0, 12, 0, 0, 0, 1.0)
        }
        if minimalChatSidebar.maxScrollY - minimalChatSidebar.scrollY > 2.0 {
            pushSlab(panelX + 2, listBottom - 16, panelW - 4, 16, listClip, ZeronDark.withAlpha(ZeronDark.cardBg, 0.92 * visA), .zero, 0, 0, 0, 12, 0, 0, 0, 2.0)
        }
        if minimalChatSidebar.maxScrollY > 4.0 && listH > 32 {
            let thumbH = max(24, listH * (listH / max(totalContentH, listH + 1)))
            let thumbFrac = minimalChatSidebar.scrollY / max(minimalChatSidebar.maxScrollY, 1)
            let thumbY = listTop + thumbFrac * (listH - thumbH)
            pushSlab(panelX + panelW - 5, thumbY, 2.5, thumbH, listClip, ZeronDark.withAlpha(ZeronDark.accent, 0.42 * visA), .zero, 1.25, 0, 0, 6, 0, 0, 0, 0)
        }

        // ---- 5. Pinned Bottom Stack & Theme Footer Well ----
        pushSlab(innerX, footerY - 5, innerW, 1, panelClip, ZeronDark.withAlpha(ZeronDark.borderSubtle, visA), .zero, 0, 0, 0, 6, 0, 0, 0, 0)
        pushSlab(innerX, footerY, innerW, footerH, panelClip, ZeronDark.withAlpha(ZeronDark.wellSunken, 0.95 * visA), ZeronDark.withAlpha(ZeronDark.borderSubtle, visA), 8, 0, 0, 12, 0, 0, 0.78, 0)

        let isLocalWarm = (activeSessionProvider != "openagents" && stackStatus.qwen4WarmOn8093)
        let isCloud = (activeSessionProvider == "openagents")
        let stackCol = isLocalWarm ? ZeronDark.success : (isCloud ? ZeronDark.accentBright : ZeronDark.accent)
        pushSlab(innerX + 10, footerY + 11, 10, 10, panelClip, ZeronDark.wellSunken, ZeronDark.withAlpha(stackCol, visA), 0, 0, 0, 3, 0, 0, 0, 1.0)
        let stackTitle = isLocalWarm ? "Local Metal PQ4A" : (isCloud ? "Cloud PQ4A TEE" : "Zeratul Local")
        pushText(stackTitle, innerX + 26, footerY + 19.5, .sansSmall, ZeronDark.withAlpha(ZeronDark.textPrimary, visA), panelClip, 0)

        let permSub = "\(permissionMode.uiLabel) · \(minimalChat.mode == .live ? "Live" : "Demo")"
        pushText(permSub, innerX + 26, footerY + 37.5, .monoStat, ZeronDark.withAlpha(ZeronDark.textTertiary, visA), panelClip, 0)

        // 1-click Theme cycle pill on right of footer
        let themeLbl = theme.label
        let themeW = atlas.measureWidth(themeLbl, style: .monoStat) + 14
        let themeX = innerX + innerW - 8 - themeW
        let themeY = footerY + 15
        let themeHov: Float = (currentHoveredHit == .minimalSidebarThemeCycle) ? 0.35 : 0.0
        pushSlab(
            themeX, themeY, themeW, 22,
            panelClip,
            ZeronDark.withAlpha(themeHov > 0.1 ? ZeronDark.hoverWash : ZeronDark.surfaceBase, visA),
            ZeronDark.withAlpha(themeHov > 0.1 ? ZeronDark.accentBright : ZeronDark.border, visA),
            5, 0, themeHov, 12, 0, 0, 0.80, 0
        )
        pushText(themeLbl, themeX + 7, themeY + 14.5, .monoStat, ZeronDark.withAlpha(themeHov > 0.1 ? ZeronDark.textPrimary : ZeronDark.accent, visA), panelClip, 0)
        registerHit(.minimalSidebarThemeCycle, themeX, themeY, themeW, 22, .button, "Cycle GPU theme (\(themeLbl))")

        // ---- 6. Invisible 8pt Right-Edge Resize Sash (Reveals 2pt Cyan Hairline on Hover/Drag) ----
        let sashX = panelX + panelW - 3
        let sashActive = minimalChatSidebar.isResizing || (currentHoveredHit == .minimalSidebarResizeSash)
        if sashActive {
            pushSlab(panelX + panelW + 1, panelY + 10, 2.0, panelH - 20, fullClip, ZeronDark.withAlpha(ZeronDark.accentBright, 0.78 * visA), .zero, 1.0, 0, 0, 6, 0, 0, 0, 0)
        }
        registerHit(.minimalSidebarResizeSash, sashX, panelY, 8, panelH, .splitter, "Resize sidebar")
    }
}
