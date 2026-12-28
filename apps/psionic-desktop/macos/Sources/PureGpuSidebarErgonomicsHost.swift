import AppKit
import CoreGraphics
import Darwin
import Foundation

// MARK: - Wave C12 (#15118): Pure-GPU Left Sidebar Ergonomics Host (Thin macOS Wrapper over Coax C11)

enum ZeronSidebarOpenMode: UInt32, CaseIterable {
    case expanded = 0
    case rail = 1
    case hidden = 2
}

enum ZeronWorkspaceMode: UInt32, CaseIterable {
    case chat = 0
    case code = 1
    case workbench = 2

    var label: String {
        switch self {
        case .chat: return "Chat"
        case .code: return "Code"
        case .workbench: return "Workbench"
        }
    }
}

enum ZeronSettingsSection: UInt32, CaseIterable {
    case general = 0
    case localStack = 1
    case models = 2
    case fenix = 3
    case workbench = 4
    case shortcuts = 5
    case theme = 6

    var title: String {
        switch self {
        case .general: return "General"
        case .localStack: return "Local Stack"
        case .models: return "Models"
        case .fenix: return "Fenix"
        case .workbench: return "Workbench"
        case .shortcuts: return "Shortcuts"
        case .theme: return "Theme"
        }
    }
}

struct DesktopLayoutSnapshot: Codable {
    var openMode: UInt32
    var widthPt: Float
    var workspaceMode: UInt32
    var triageFilter: UInt32
    var settingsSection: UInt32
    var pinnedIds: [String]
    var archivedIds: [String]
    var renamedTitles: [String: String]
}

@MainActor
final class PureGpuSidebarErgonomicsState {
    var openMode: ZeronSidebarOpenMode = .expanded
    var isPeeking: Bool = false
    var peekAnim: Float = 0.0
    var narrowDrawerOpen: Bool = false
    var narrowDrawerAnim: Float = 0.0
    var workspaceMode: ZeronWorkspaceMode = .chat

    // Bounded 32-slot #authority Coax history stack
    var historyStack = cui3d_history_stack_t()
    var historyHashToSessionId: [UInt64: String] = [:]

    // Thread organization & live diff metadata
    var pinnedSessionIds: Set<String> = ["mock-oa-sidebar"]
    var archivedSessionIds: Set<String> = []
    var deletedSessionIds: Set<String> = []
    var unreadSessionIds: Set<String> = ["mock-oa-tbench", "mock-psi-zealot"]
    var renamedTitles: [String: String] = [:]
    var sessionDiffBadges: [String: String] = [
        "mock-oa-sidebar": "+148 -12",
        "mock-oa-fenix": "+42 -8",
        "mock-oa-tbench": "+19 -3",
        "mock-psi-zealot": "+64 -9"
    ]

    // Per-row hover overflow menu (`...`)
    var overflowSessionId: String? = nil
    var overflowAnchorPt: CGPoint = .zero
    var overflowMenuRect: CGRect = .zero
    var sessionRowRects: [String: CGRect] = [:]
    var overflowSessionHashMap: [UInt64: String] = [:]

    // Inline rename InputAirlock
    var renamingSessionId: String? = nil
    var renameDraft: String = ""
    var renameAirlockRect: CGRect = .zero

    // Secondary Settings 220pt inner sub-nav (`⌘,`)
    var settingsOpen: Bool = false
    var settingsSection: ZeronSettingsSection = .general
    var settingsSearchQuery: String = ""
    var settingsSubnavRect: CGRect = .zero

    // Persistence override (for deterministic isolated self-test)
    var layoutPathOverride: String? = nil
    nonisolated(unsafe) static var suppressDefaultPersistence: Bool = false
    private static let ioQueue = DispatchQueue(label: "com.openagents.psionic-desktop.layout-io", qos: .utility)

    // Pre-allocated Coax C11 zero-alloc draw-list buffers
    var coaxFrameSeq: UInt32 = 0
    var coaxSlabs: [cui3d_core_instance_t] = Array(repeating: cui3d_core_instance_t(), count: 128)
    var coaxTextRuns: [cui3d_text_run_t] = Array(repeating: cui3d_text_run_t(), count: 96)
    var coaxHits: [cui3d_hit_rect_t] = Array(repeating: cui3d_hit_rect_t(), count: 64)
    var coaxA11y: [cui3d_core_a11y_node_t] = Array(repeating: cui3d_core_a11y_node_t(), count: 64)
    var coaxUtf8: [UInt8] = Array(repeating: 0, count: 4096)

    init() {
        cui3d_desktop_bridge_ergo_history_init(&historyStack)
    }

    func resolvedLayoutPath() -> String {
        if let over = layoutPathOverride, !over.isEmpty {
            return over
        }
        let home = ProcessInfo.processInfo.environment["HOME"] ?? NSHomeDirectory()
        return "\(home)/.openagents/desktop/layout.json"
    }

    /// Ultra-fast POSIX read (< 0.05 ms, skips immediately on ENOENT, zero directory creation on init for #15119).
    func loadLayoutFastSync() -> DesktopLayoutSnapshot? {
        if layoutPathOverride == nil && Self.suppressDefaultPersistence { return nil }
        let path = resolvedLayoutPath()
        let fd = Darwin.open(path, O_RDONLY)
        if fd < 0 { return nil }
        defer { Darwin.close(fd) }
        var buf = [UInt8](repeating: 0, count: 8192)
        let n = Darwin.read(fd, &buf, buf.count)
        guard n > 2 else { return nil }
        let data = Data(bytes: buf, count: n)
        return try? JSONDecoder().decode(DesktopLayoutSnapshot.self, from: data)
    }

    func applySnapshot(_ snap: DesktopLayoutSnapshot, sidebar: PureGpuZeronSidebarState) {
        self.openMode = ZeronSidebarOpenMode(rawValue: snap.openMode) ?? .expanded
        sidebar.isOpen = (self.openMode == .expanded)
        sidebar.openAnim = (self.openMode == .hidden) ? 0.0 : 1.0
        sidebar.widthPt = cui3d_desktop_bridge_sidebar_clamp_width(snap.widthPt, 1280.0, 0)
        self.workspaceMode = ZeronWorkspaceMode(rawValue: snap.workspaceMode) ?? .chat
        sidebar.triageFilter = ZeronSidebarTriageFilter(rawValue: Int(snap.triageFilter)) ?? .all
        self.settingsSection = ZeronSettingsSection(rawValue: snap.settingsSection) ?? .general
        self.pinnedSessionIds = Set(snap.pinnedIds)
        self.archivedSessionIds = Set(snap.archivedIds)
        self.renamedTitles = snap.renamedTitles
    }

    func makeSnapshot(sidebar: PureGpuZeronSidebarState) -> DesktopLayoutSnapshot {
        DesktopLayoutSnapshot(
            openMode: openMode.rawValue,
            widthPt: sidebar.widthPt,
            workspaceMode: workspaceMode.rawValue,
            triageFilter: UInt32(sidebar.triageFilter.rawValue),
            settingsSection: settingsSection.rawValue,
            pinnedIds: Array(pinnedSessionIds).sorted(),
            archivedIds: Array(archivedSessionIds).sorted(),
            renamedTitles: renamedTitles
        )
    }

    private nonisolated static func writeAtomicOnIoQueue(data: Data, to path: String) -> Bool {
        let url = URL(fileURLWithPath: path)
        let dir = url.deletingLastPathComponent()
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let tmp = url.appendingPathExtension("tmp.\(getpid())")
        do {
            try data.write(to: tmp, options: .atomic)
            if Darwin.rename(tmp.path, url.path) != 0 {
                try? FileManager.default.removeItem(at: url)
                try FileManager.default.moveItem(at: tmp, to: url)
            }
            return true
        } catch {
            try? FileManager.default.removeItem(at: tmp)
            return false
        }
    }

    func saveLayoutAtomicSync(snapshot: DesktopLayoutSnapshot, to path: String) -> Bool {
        guard let data = try? JSONEncoder().encode(snapshot) else { return false }
        return Self.ioQueue.sync {
            Self.writeAtomicOnIoQueue(data: data, to: path)
        }
    }

    func scheduleSaveLayoutAsync(sidebar: PureGpuZeronSidebarState) {
        if layoutPathOverride == nil && Self.suppressDefaultPersistence { return }
        let snap = makeSnapshot(sidebar: sidebar)
        let path = resolvedLayoutPath()
        guard let data = try? JSONEncoder().encode(snap) else { return }
        Self.ioQueue.async {
            _ = Self.writeAtomicOnIoQueue(data: data, to: path)
        }
    }
}

// MARK: - Wave C12 Ergonomics Actions, Dimming, Static-Pause & Coax Draw-List Emitters

extension PureGpuDesktopEngine {
    func dimForWindowActive(_ c: SIMD4<Float>) -> SIMD4<Float> {
        let r = cui3d_desktop_bridge_ergo_window_dim_color(
            cui3d_core_v4_t(x: c.x, y: c.y, z: c.z, w: c.w),
            windowIsActive ? 1 : 0
        )
        return SIMD4<Float>(r.x, r.y, r.z, r.w)
    }

    func effectiveSidebarOpenAnimForReservation() -> Float {
        switch sidebarErgo.openMode {
        case .expanded:
            return minimalChatSidebar.openAnim
        case .rail:
            return 1.0
        case .hidden:
            return 0.0
        }
    }

    func cycleSidebarOpenMode() {
        if lastViewportPt.x > 0 && lastViewportPt.x < CUI3D_SIDEBAR_NARROW_VW_PT {
            sidebarErgo.narrowDrawerOpen.toggle()
            return
        }
        let nextRaw = cui3d_desktop_bridge_ergo_cycle_open_mode(sidebarErgo.openMode.rawValue)
        let nextMode = ZeronSidebarOpenMode(rawValue: nextRaw) ?? .expanded
        setSidebarOpenMode(nextMode, persist: true)
    }

    func setSidebarOpenMode(_ mode: ZeronSidebarOpenMode, persist: Bool) {
        sidebarErgo.openMode = mode
        sidebarErgo.isPeeking = false
        sidebarErgo.overflowSessionId = nil
        switch mode {
        case .expanded:
            minimalChatSidebar.isOpen = true
        case .rail:
            minimalChatSidebar.isOpen = false
        case .hidden:
            minimalChatSidebar.isOpen = false
            sidebarErgo.peekAnim = 0.0
        }
        if persist {
            sidebarErgo.scheduleSaveLayoutAsync(sidebar: minimalChatSidebar)
        }
    }

    func updateSidebarHoverPeek(at pt: CGPoint, viewportW: Float) {
        guard activeScreen == .minimalChat, viewportW >= CUI3D_SIDEBAR_NARROW_VW_PT else {
            sidebarErgo.isPeeking = false
            return
        }
        let nextPeek = cui3d_desktop_bridge_ergo_peek_step(
            sidebarErgo.openMode.rawValue,
            Float(pt.x),
            Float(pt.y),
            Self.windowDragBarHeightPt,
            minimalChatSidebar.widthPt,
            sidebarErgo.isPeeking ? 1 : 0
        )
        sidebarErgo.isPeeking = (nextPeek != 0)
    }

    func recordSessionHistory(sessionId: String) {
        guard !sessionId.isEmpty else { return }
        let h: UInt64 = sessionId.withCString { cstr in
            cui3d_bridge_fnv1a_64(cstr, strlen(cstr))
        }
        sidebarErgo.historyHashToSessionId[h] = sessionId
        _ = cui3d_desktop_bridge_ergo_history_push(&sidebarErgo.historyStack, h)
    }

    @discardableResult
    func navigateSessionHistoryBack() -> Bool {
        let h = cui3d_desktop_bridge_ergo_history_back(&sidebarErgo.historyStack)
        guard h != 0, let sid = sidebarErgo.historyHashToSessionId[h] else { return false }
        applySessionSelectionWithoutHistoryPush(sessionId: sid)
        return true
    }

    @discardableResult
    func navigateSessionHistoryForward() -> Bool {
        let h = cui3d_desktop_bridge_ergo_history_forward(&sidebarErgo.historyStack)
        guard h != 0, let sid = sidebarErgo.historyHashToSessionId[h] else { return false }
        applySessionSelectionWithoutHistoryPush(sessionId: sid)
        return true
    }

    private func applySessionSelectionWithoutHistoryPush(sessionId: String) {
        sidebarErgo.unreadSessionIds.remove(sessionId)
        if sessionId.hasPrefix("live-") {
            let realId = String(sessionId.dropFirst(5))
            if realId != activeSessionId {
                Task { @MainActor [weak self] in
                    await self?.openExistingZeratulSession(sessionId: realId)
                }
            }
            return
        }
        minimalChatSidebar.selectedMockSessionId = sessionId
        for grp in minimalChatSidebar.mockGroups {
            if let item = grp.items.first(where: { $0.id == sessionId }) {
                activeSessionTitle = sidebarErgo.renamedTitles[sessionId] ?? item.title
                if minimalChat.mode == .live {
                    zeratulActivity = "\(grp.name) · \(activeSessionTitle)"
                }
                break
            }
        }
    }

    func setWorkspaceMode(_ mode: ZeronWorkspaceMode, persist: Bool = true) {
        sidebarErgo.workspaceMode = mode
        sidebarErgo.settingsOpen = false
        switch mode {
        case .chat:
            minimalChatSidebar.activeTab = .threads
            tbenchWorkbench.close()
        case .code:
            minimalChatSidebar.activeTab = .files
            ensureZeronFileTreePopulated(force: false)
            tbenchWorkbench.close()
        case .workbench:
            minimalChatSidebar.activeTab = .threads
            ensureTBenchCatalogPopulated()
        }
        if persist {
            sidebarErgo.scheduleSaveLayoutAsync(sidebar: minimalChatSidebar)
        }
    }

    func openRowOverflowMenu(sessionId: String, anchor: CGPoint) {
        if sidebarErgo.overflowSessionId == sessionId {
            sidebarErgo.overflowSessionId = nil
            sidebarErgo.overflowMenuRect = .zero
            return
        }
        sidebarErgo.overflowSessionId = sessionId
        sidebarErgo.overflowAnchorPt = anchor
    }

    func dismissRowOverflowMenu() {
        sidebarErgo.overflowSessionId = nil
        sidebarErgo.overflowMenuRect = .zero
    }

    func handleRowOverflowAction(_ actionIdx: Int, sessionId: String) {
        dismissRowOverflowMenu()
        switch actionIdx {
        case 0: // Rename (Inline InputAirlock)
            let rowR = sidebarErgo.sessionRowRects[sessionId] ?? CGRect(x: 24, y: 280, width: 224, height: 38)
            let air = cui3d_desktop_bridge_ergo_inline_rename_airlock(
                Float(rowR.minX), Float(rowR.minY), Float(rowR.width), Float(rowR.height)
            )
            sidebarErgo.renamingSessionId = sessionId
            sidebarErgo.renameAirlockRect = CGRect(
                x: CGFloat(air.x_pt), y: CGFloat(air.y_pt),
                width: CGFloat(air.w_pt), height: CGFloat(air.h_pt)
            )
            sidebarErgo.renameDraft = currentTitleForSession(sessionId)
        case 1: // Pin / Unpin
            if sidebarErgo.pinnedSessionIds.contains(sessionId) {
                sidebarErgo.pinnedSessionIds.remove(sessionId)
            } else {
                sidebarErgo.pinnedSessionIds.insert(sessionId)
            }
            sidebarErgo.scheduleSaveLayoutAsync(sidebar: minimalChatSidebar)
        case 2: // Archive / Restore
            if sidebarErgo.archivedSessionIds.contains(sessionId) {
                sidebarErgo.archivedSessionIds.remove(sessionId)
            } else {
                sidebarErgo.archivedSessionIds.insert(sessionId)
                sidebarErgo.pinnedSessionIds.remove(sessionId)
            }
            sidebarErgo.scheduleSaveLayoutAsync(sidebar: minimalChatSidebar)
        case 3: // Delete (and daemon DELETE /api/session/:id for live sessions)
            sidebarErgo.deletedSessionIds.insert(sessionId)
            sidebarErgo.pinnedSessionIds.remove(sessionId)
            sidebarErgo.archivedSessionIds.remove(sessionId)
            sidebarErgo.unreadSessionIds.remove(sessionId)
            sidebarErgo.renamedTitles.removeValue(forKey: sessionId)
            for gi in minimalChatSidebar.mockGroups.indices {
                let g = minimalChatSidebar.mockGroups[gi]
                let remaining = g.items.filter { $0.id != sessionId }
                if remaining.count != g.items.count {
                    minimalChatSidebar.mockGroups[gi] = ZeronMockRepoGroup(
                        id: g.id, name: g.name, branch: g.branch, items: remaining
                    )
                }
            }
            if sessionId.hasPrefix("live-") {
                let realId = String(sessionId.dropFirst(5))
                recentSessions.removeAll { $0.id == realId }
                if liveZeratulEnabled {
                    Task { @MainActor [weak self] in
                        await self?.daemonClient.removeSession(sessionId: realId)
                    }
                }
            }
            if minimalChatSidebar.selectedMockSessionId == sessionId {
                minimalChatSidebar.selectedMockSessionId = minimalChatSidebar.mockGroups.first?.items.first?.id
            }
            sidebarErgo.scheduleSaveLayoutAsync(sidebar: minimalChatSidebar)
        default:
            break
        }
    }

    func currentTitleForSession(_ sessionId: String) -> String {
        if let renamed = sidebarErgo.renamedTitles[sessionId], !renamed.isEmpty {
            return renamed
        }
        if sessionId.hasPrefix("live-") {
            let realId = String(sessionId.dropFirst(5))
            if let live = recentSessions.first(where: { $0.id == realId }) {
                return live.title
            }
        }
        for grp in minimalChatSidebar.mockGroups {
            if let item = grp.items.first(where: { $0.id == sessionId }) {
                return item.title
            }
        }
        return "Session"
    }

    func commitInlineRename() {
        guard let sid = sidebarErgo.renamingSessionId else { return }
        let trimmed = sidebarErgo.renameDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty {
            sidebarErgo.renamedTitles[sid] = trimmed
            if minimalChatSidebar.selectedMockSessionId == sid {
                activeSessionTitle = trimmed
            }
            sidebarErgo.scheduleSaveLayoutAsync(sidebar: minimalChatSidebar)
        }
        sidebarErgo.renamingSessionId = nil
        sidebarErgo.renameAirlockRect = .zero
    }

    func cancelInlineRename() {
        sidebarErgo.renamingSessionId = nil
        sidebarErgo.renameAirlockRect = .zero
    }

    @discardableResult
    func handleInlineRenameKeyDown(keyCode: UInt16, characters: String?) -> Bool {
        guard sidebarErgo.renamingSessionId != nil else { return false }
        switch keyCode {
        case 36: // Return
            commitInlineRename()
            return true
        case 53: // Escape
            cancelInlineRename()
            return true
        case 51: // Backspace
            if !sidebarErgo.renameDraft.isEmpty {
                sidebarErgo.renameDraft.removeLast()
            }
            return true
        default:
            if let chars = characters, !chars.isEmpty {
                let clean = chars.filter { !$0.isNewline && ($0.asciiValue ?? 0) >= 32 }
                if !clean.isEmpty {
                    sidebarErgo.renameDraft += clean
                    return true
                }
            }
            return true
        }
    }

    func toggleSettingsSubnav() {
        sidebarErgo.settingsOpen.toggle()
        if sidebarErgo.settingsOpen {
            dismissRowOverflowMenu()
            cancelInlineRename()
            tbenchWorkbench.close()
        } else {
            sidebarErgo.settingsSubnavRect = .zero
        }
    }

    func selectSettingsSection(_ section: ZeronSettingsSection) {
        sidebarErgo.settingsSection = section
        sidebarErgo.scheduleSaveLayoutAsync(sidebar: minimalChatSidebar)
    }

    func handleErgoRailButton(_ index: Int) {
        switch index {
        case 0: // + New
            sidebarErgo.settingsOpen = false
            handleSidebarNavAction(0)
        case 1: // Search (⌘K)
            sidebarErgo.settingsOpen = false
            toggleCommandPalette()
        case 2: // Files / Repos
            sidebarErgo.settingsOpen = false
            setWorkspaceMode(.code)
            setSidebarOpenMode(.expanded, persist: true)
        case 3: // Workbench
            sidebarErgo.settingsOpen = false
            setWorkspaceMode(.workbench)
            setSidebarOpenMode(.expanded, persist: true)
        case 4: // Settings (⌘,)
            toggleSettingsSubnav()
        default:
            break
        }
    }

    func computeStaticPauseEligibility() {
        let sbTarget: Float = minimalChatSidebar.isOpen ? 1.0 : 0.0
        let peekTarget: Float = sidebarErgo.isPeeking ? 1.0 : 0.0
        let drawerTarget: Float = sidebarErgo.narrowDrawerOpen ? 1.0 : 0.0
        let sbMoving = abs(minimalChatSidebar.openAnim - sbTarget) > 0.004 ||
            abs(sidebarErgo.peekAnim - peekTarget) > 0.004 ||
            abs(sidebarErgo.narrowDrawerAnim - drawerTarget) > 0.004 ||
            minimalChatSidebar.isResizing
        let repoMoving = minimalChatSidebar.mockGroups.contains { grp in
            let want: Float = minimalChatSidebar.collapsedRepoIds.contains(grp.id) ? 0.0 : 1.0
            let cur = minimalChatSidebar.repoExpandAnim[grp.id] ?? want
            return abs(cur - want) > 0.004
        }
        let springsMoving: UInt32 = (sbMoving || repoMoving || minimalChat.sendFlashAnim > 0.01) ? 1 : 0
        let turnRunning: UInt32 = (zeratulTurnStatus == "running" || minimalChat.messages.contains(where: { $0.isStreaming })) ? 1 : 0
        let hasWorkingSpinner: Bool = {
            guard activeScreen == .minimalChat else { return false }
            if sidebarErgo.openMode == .expanded || sidebarErgo.isPeeking {
                // In live mode, only real running daemon sessions keep the 120 Hz Metal loop awake
                // so idle windows drop cleanly to 0% CPU/GPU instead of spinning on static mock rows.
                if minimalChat.mode == .live {
                    return recentSessions.contains { $0.status == "running" }
                }
                return minimalChatSidebar.mockGroups.contains { g in
                    g.items.contains {
                        $0.urgency == .working &&
                        !sidebarErgo.deletedSessionIds.contains($0.id) &&
                        minimalChatSidebar.matchesFilter($0.urgency, isArchived: sidebarErgo.archivedSessionIds.contains($0.id))
                    }
                }
            }
            return false
        }()
        let demoActive: UInt32 = (activeScreen == .onboarding || (activeScreen == .minimalChat && minimalChat.mode == .demo && minimalChat.demoStage != .complete)) ? 1 : 0
        let voiceLive: UInt32 = voiceSpectrumLive ? 1 : 0
        let eligible = cui3d_desktop_bridge_ergo_static_pause_eligible(
            springsMoving, turnRunning, hasWorkingSpinner ? 1 : 0, demoActive, voiceLive
        )
        lastStaticPauseEligible = (eligible != 0)
        lastDirtyFlags = lastStaticPauseEligible ? UInt32(CUI3D_DIRTY_STATIC_PAUSE_ELIGIBLE) : UInt32(CUI3D_DIRTY_NEEDS_REDRAW)
    }

    // MARK: - Coax C11 Draw-List Draining Helper

    private func drainErgoDrawList(
        cur: cui3d_frame_cursors_t,
        pushSlab: (Float, Float, Float, Float, SIMD4<Float>, SIMD4<Float>, SIMD4<Float>, Float, Float, Float, Float, Float, Float, Float, Float) -> Void,
        pushText: (String, Float, Float, Cui3dGlyphAtlas.Style, SIMD4<Float>, SIMD4<Float>, Float) -> Void,
        registerHit: (HitTarget, Float, Float, Float, Float, NSAccessibility.Role, String) -> Void
    ) {
        for i in 0..<Int(cur.slab_count) {
            let s = sidebarErgo.coaxSlabs[i]
            pushSlab(
                s.rect.x, s.rect.y, s.rect.z, s.rect.w,
                SIMD4<Float>(s.clip_rect.x, s.clip_rect.y, s.clip_rect.z, s.clip_rect.w),
                SIMD4<Float>(s.fill_color.x, s.fill_color.y, s.fill_color.z, s.fill_color.w),
                SIMD4<Float>(s.accent_color.x, s.accent_color.y, s.accent_color.z, s.accent_color.w),
                s.params.x, s.params.y, s.params.z, s.params.w,
                s.extra.x, s.extra.y, s.extra.z, s.extra.w
            )
        }
        for i in 0..<Int(cur.text_run_count) {
            let r = sidebarErgo.coaxTextRuns[i]
            let off = Int(r.utf8_offset)
            let len = Int(r.utf8_len)
            guard off >= 0, len > 0, off + len <= sidebarErgo.coaxUtf8.count else { continue }
            let str = String(decoding: sidebarErgo.coaxUtf8[off..<(off + len)], as: UTF8.self)
            let style = Cui3dGlyphAtlas.Style(rawValue: Int(r.style_id)) ?? .sansSmall
            pushText(
                str, r.x_pt, r.baseline_y_pt, style,
                SIMD4<Float>(r.color.x, r.color.y, r.color.z, r.color.w),
                SIMD4<Float>(r.clip_rect.x, r.clip_rect.y, r.clip_rect.z, r.clip_rect.w),
                0
            )
        }
        for i in 0..<Int(cur.hit_count) {
            let h = sidebarErgo.coaxHits[i]
            let off = Int(h.label_offset)
            let len = Int(h.label_len)
            let lbl = (off >= 0 && len > 0 && off + len <= sidebarErgo.coaxUtf8.count)
                ? String(decoding: sidebarErgo.coaxUtf8[off..<(off + len)], as: UTF8.self)
                : "Sidebar ergonomics control"
            let target: HitTarget? = {
                switch h.target_kind {
                case CUI3D_HIT_ERGO_RAIL_BTN:
                    return .ergoRailButton(Int(h.target_index))
                case CUI3D_HIT_ERGO_HISTORY_BACK:
                    return .ergoHistoryBack
                case CUI3D_HIT_ERGO_HISTORY_FWD:
                    return .ergoHistoryForward
                case CUI3D_HIT_ERGO_MODE_SWITCH:
                    return .ergoModeSwitch(Int(h.target_index))
                case CUI3D_HIT_ERGO_ROW_MENU_ACT:
                    guard let sid = sidebarErgo.overflowSessionHashMap[h.target_id_hash] else { return nil }
                    return .ergoRowOverflowAct(Int(h.target_index), sid)
                case CUI3D_HIT_ERGO_SETTINGS_ITEM:
                    return .ergoSettingsItem(Int(h.target_index))
                case CUI3D_HIT_ERGO_SETTINGS_CLOSE:
                    return .ergoSettingsClose
                default:
                    return nil
                }
            }()
            if let target {
                registerHit(target, h.rect.x, h.rect.y, h.rect.z, h.rect.w, .button, lbl)
            }
        }
    }

    // MARK: - Top-Bar History Arrows (< >) + Mode Switcher ([Chat | Code | Workbench])

    func renderErgoTopBarHistoryAndModeSwitcher(
        startX: Float,
        topY: Float,
        vw: Float,
        fadeA: Float,
        fullClip: SIMD4<Float>,
        pushSlab: (Float, Float, Float, Float, SIMD4<Float>, SIMD4<Float>, SIMD4<Float>, Float, Float, Float, Float, Float, Float, Float, Float) -> Void,
        pushText: (String, Float, Float, Cui3dGlyphAtlas.Style, SIMD4<Float>, SIMD4<Float>, Float) -> Void,
        registerHit: (HitTarget, Float, Float, Float, Float, NSAccessibility.Role, String) -> Void
    ) -> Float {
        guard vw > 520 else { return startX }
        let pal = cui3d_desktop_bridge_palette(CUI3D_CORE_THEME_PSIONIC_UNN)
        let clipV4 = cui3d_core_v4_t(x: fullClip.x, y: fullClip.y, z: fullClip.z, w: fullClip.w)
        var cur = cui3d_frame_cursors_t()
        var hdr = cui3d_core_slab_header_t()
        sidebarErgo.coaxFrameSeq &+= 1
        cui3d_bridge_frame_begin(&cur, &hdr, sidebarErgo.coaxFrameSeq, 1)

        let canBack = cui3d_desktop_bridge_ergo_history_can_back(&sidebarErgo.historyStack)
        let canFwd = cui3d_desktop_bridge_ergo_history_can_forward(&sidebarErgo.historyStack)
        let hovBack: UInt32 = (currentHoveredHit == .ergoHistoryBack) ? 1 : 0
        let hovFwd: UInt32 = (currentHoveredHit == .ergoHistoryForward) ? 1 : 0
        let hovMode: Int32 = {
            if case .ergoModeSwitch(let m) = currentHoveredHit { return Int32(m) }
            return -1
        }()
        let w0 = atlas.measureWidth("Chat", style: .sansSmall)
        let w1 = atlas.measureWidth("Code", style: .sansSmall)
        let w2 = atlas.measureWidth("Workbench", style: .sansSmall)
        let winAct: UInt32 = windowIsActive ? 1 : 0

        let slabCap = sidebarErgo.coaxSlabs.count
        let runCap = sidebarErgo.coaxTextRuns.count
        let hitCap = sidebarErgo.coaxHits.count
        let a11yCap = sidebarErgo.coaxA11y.count
        let utf8Cap = sidebarErgo.coaxUtf8.count

        var nextX = startX
        sidebarErgo.coaxSlabs.withUnsafeMutableBufferPointer { sBuf in
            sidebarErgo.coaxTextRuns.withUnsafeMutableBufferPointer { rBuf in
                sidebarErgo.coaxHits.withUnsafeMutableBufferPointer { hBuf in
                    sidebarErgo.coaxA11y.withUnsafeMutableBufferPointer { aBuf in
                        sidebarErgo.coaxUtf8.withUnsafeMutableBufferPointer { uBuf in
                            nextX = cui3d_desktop_bridge_ergo_emit_history_arrows(
                                &cur, &hdr, sBuf.baseAddress, slabCap,
                                hBuf.baseAddress, hitCap, aBuf.baseAddress, a11yCap,
                                uBuf.baseAddress, utf8Cap, pal, clipV4,
                                startX, topY, fadeA, canBack, canFwd, hovBack, hovFwd, winAct
                            )
                            if vw > 660 {
                                nextX = cui3d_desktop_bridge_ergo_emit_mode_switcher(
                                    &cur, &hdr, sBuf.baseAddress, slabCap,
                                    rBuf.baseAddress, runCap,
                                    hBuf.baseAddress, hitCap, aBuf.baseAddress, a11yCap,
                                    uBuf.baseAddress, utf8Cap, pal, clipV4,
                                    nextX, topY, fadeA,
                                    sidebarErgo.workspaceMode.rawValue, hovMode,
                                    w0, w1, w2, winAct
                                )
                            }
                        }
                    }
                }
            }
        }
        drainErgoDrawList(cur: cur, pushSlab: pushSlab, pushText: pushText, registerHit: registerHit)
        return nextX
    }

    // MARK: - 60pt Collapsed Switchglass Icon Rail

    func renderErgoCollapsedIconRail(
        vw: Float,
        vh: Float,
        topH: Float,
        fadeA: Float,
        pushSlab: (Float, Float, Float, Float, SIMD4<Float>, SIMD4<Float>, SIMD4<Float>, Float, Float, Float, Float, Float, Float, Float, Float) -> Void,
        pushText: (String, Float, Float, Cui3dGlyphAtlas.Style, SIMD4<Float>, SIMD4<Float>, Float) -> Void,
        registerHit: (HitTarget, Float, Float, Float, Float, NSAccessibility.Role, String) -> Void
    ) {
        let pal = cui3d_desktop_bridge_palette(CUI3D_CORE_THEME_PSIONIC_UNN)
        var cur = cui3d_frame_cursors_t()
        var hdr = cui3d_core_slab_header_t()
        sidebarErgo.coaxFrameSeq &+= 1
        cui3d_bridge_frame_begin(&cur, &hdr, sidebarErgo.coaxFrameSeq, 1)

        let activeIdx: Int32 = {
            if sidebarErgo.settingsOpen { return 4 }
            if sidebarErgo.workspaceMode == .workbench || tbenchWorkbench.isOpen { return 3 }
            if sidebarErgo.workspaceMode == .code || minimalChatSidebar.activeTab == .files { return 2 }
            if zeronSuite.cmdOpen { return 1 }
            return -1
        }()
        let hoveredIdx: Int32 = {
            if case .ergoRailButton(let idx) = currentHoveredHit { return Int32(idx) }
            return -1
        }()
        let isLocalWarm = (activeSessionProvider != "openagents" && stackStatus.qwen4WarmOn8093)
        let isCloud = (activeSessionProvider == "openagents")
        let stackState: UInt32 = isLocalWarm ? 1 : (isCloud ? 2 : 0)
        let winAct: UInt32 = windowIsActive ? 1 : 0

        let slabCap = sidebarErgo.coaxSlabs.count
        let runCap = sidebarErgo.coaxTextRuns.count
        let hitCap = sidebarErgo.coaxHits.count
        let a11yCap = sidebarErgo.coaxA11y.count
        let utf8Cap = sidebarErgo.coaxUtf8.count

        var railRect = cui3d_core_v4_t()
        sidebarErgo.coaxSlabs.withUnsafeMutableBufferPointer { sBuf in
            sidebarErgo.coaxTextRuns.withUnsafeMutableBufferPointer { rBuf in
                sidebarErgo.coaxHits.withUnsafeMutableBufferPointer { hBuf in
                    sidebarErgo.coaxA11y.withUnsafeMutableBufferPointer { aBuf in
                        sidebarErgo.coaxUtf8.withUnsafeMutableBufferPointer { uBuf in
                            railRect = cui3d_desktop_bridge_ergo_emit_rail(
                                &cur, &hdr, sBuf.baseAddress, slabCap,
                                rBuf.baseAddress, runCap,
                                hBuf.baseAddress, hitCap, aBuf.baseAddress, a11yCap,
                                uBuf.baseAddress, utf8Cap, pal,
                                vw, vh, topH, fadeA, activeIdx, hoveredIdx, stackState, winAct
                            )
                        }
                    }
                }
            }
        }
        minimalChatSidebar.sidebarOuterRect = CGRect(
            x: CGFloat(railRect.x), y: CGFloat(railRect.y),
            width: CGFloat(railRect.z), height: CGFloat(railRect.w)
        )
        drainErgoDrawList(cur: cur, pushSlab: pushSlab, pushText: pushText, registerHit: registerHit)
    }

    // MARK: - Per-Row Hover Overflow Menu (`...`)

    func renderErgoRowOverflowMenu(
        vw: Float,
        vh: Float,
        pushSlab: (Float, Float, Float, Float, SIMD4<Float>, SIMD4<Float>, SIMD4<Float>, Float, Float, Float, Float, Float, Float, Float, Float) -> Void,
        pushText: (String, Float, Float, Cui3dGlyphAtlas.Style, SIMD4<Float>, SIMD4<Float>, Float) -> Void,
        registerHit: (HitTarget, Float, Float, Float, Float, NSAccessibility.Role, String) -> Void
    ) {
        guard let sid = sidebarErgo.overflowSessionId else {
            sidebarErgo.overflowMenuRect = .zero
            return
        }
        let sHash: UInt64 = sid.withCString { cui3d_bridge_fnv1a_64($0, strlen($0)) }
        sidebarErgo.overflowSessionHashMap[sHash] = sid

        let pal = cui3d_desktop_bridge_palette(CUI3D_CORE_THEME_PSIONIC_UNN)
        var cur = cui3d_frame_cursors_t()
        var hdr = cui3d_core_slab_header_t()
        sidebarErgo.coaxFrameSeq &+= 1
        cui3d_bridge_frame_begin(&cur, &hdr, sidebarErgo.coaxFrameSeq, 1)

        let hovAct: Int32 = {
            if case .ergoRowOverflowAct(let idx, let id) = currentHoveredHit, id == sid { return Int32(idx) }
            return -1
        }()
        let isPinned: UInt32 = sidebarErgo.pinnedSessionIds.contains(sid) ? 1 : 0
        let isArchived: UInt32 = sidebarErgo.archivedSessionIds.contains(sid) ? 1 : 0
        let winAct: UInt32 = windowIsActive ? 1 : 0

        let slabCap = sidebarErgo.coaxSlabs.count
        let runCap = sidebarErgo.coaxTextRuns.count
        let hitCap = sidebarErgo.coaxHits.count
        let a11yCap = sidebarErgo.coaxA11y.count
        let utf8Cap = sidebarErgo.coaxUtf8.count

        var mr = cui3d_core_v4_t()
        sidebarErgo.coaxSlabs.withUnsafeMutableBufferPointer { sBuf in
            sidebarErgo.coaxTextRuns.withUnsafeMutableBufferPointer { rBuf in
                sidebarErgo.coaxHits.withUnsafeMutableBufferPointer { hBuf in
                    sidebarErgo.coaxA11y.withUnsafeMutableBufferPointer { aBuf in
                        sidebarErgo.coaxUtf8.withUnsafeMutableBufferPointer { uBuf in
                            mr = cui3d_desktop_bridge_ergo_emit_overflow_menu(
                                &cur, &hdr, sBuf.baseAddress, slabCap,
                                rBuf.baseAddress, runCap,
                                hBuf.baseAddress, hitCap, aBuf.baseAddress, a11yCap,
                                uBuf.baseAddress, utf8Cap, pal,
                                Float(sidebarErgo.overflowAnchorPt.x),
                                Float(sidebarErgo.overflowAnchorPt.y),
                                vw, vh, sHash, isPinned, isArchived, hovAct, winAct
                            )
                        }
                    }
                }
            }
        }
        sidebarErgo.overflowMenuRect = CGRect(
            x: CGFloat(mr.x), y: CGFloat(mr.y),
            width: CGFloat(mr.z), height: CGFloat(mr.w)
        )
        drainErgoDrawList(cur: cur, pushSlab: pushSlab, pushText: pushText, registerHit: registerHit)
    }

    // MARK: - Secondary Settings 220pt Inner Sub-Nav (`⌘,`)

    func renderErgoSettingsSubnavOverlay(
        canvasLeft: Float,
        topH: Float,
        vw: Float,
        vh: Float,
        fadeA: Float,
        pushSlab: (Float, Float, Float, Float, SIMD4<Float>, SIMD4<Float>, SIMD4<Float>, Float, Float, Float, Float, Float, Float, Float, Float) -> Void,
        pushText: (String, Float, Float, Cui3dGlyphAtlas.Style, SIMD4<Float>, SIMD4<Float>, Float) -> Void,
        registerHit: (HitTarget, Float, Float, Float, Float, NSAccessibility.Role, String) -> Void
    ) {
        guard sidebarErgo.settingsOpen else {
            sidebarErgo.settingsSubnavRect = .zero
            return
        }
        let pal = cui3d_desktop_bridge_palette(CUI3D_CORE_THEME_PSIONIC_UNN)
        var cur = cui3d_frame_cursors_t()
        var hdr = cui3d_core_slab_header_t()
        sidebarErgo.coaxFrameSeq &+= 1
        cui3d_bridge_frame_begin(&cur, &hdr, sidebarErgo.coaxFrameSeq, 1)

        let hovSec: Int32 = {
            if case .ergoSettingsItem(let idx) = currentHoveredHit { return Int32(idx) }
            return -1
        }()
        let winAct: UInt32 = windowIsActive ? 1 : 0

        let slabCap = sidebarErgo.coaxSlabs.count
        let runCap = sidebarErgo.coaxTextRuns.count
        let hitCap = sidebarErgo.coaxHits.count
        let a11yCap = sidebarErgo.coaxA11y.count
        let utf8Cap = sidebarErgo.coaxUtf8.count

        var nav = cui3d_core_v4_t()
        let detailRows = settingsDetailRowsForActiveSection()
        sidebarErgo.coaxSlabs.withUnsafeMutableBufferPointer { sBuf in
            sidebarErgo.coaxTextRuns.withUnsafeMutableBufferPointer { rBuf in
                sidebarErgo.coaxHits.withUnsafeMutableBufferPointer { hBuf in
                    sidebarErgo.coaxA11y.withUnsafeMutableBufferPointer { aBuf in
                        sidebarErgo.coaxUtf8.withUnsafeMutableBufferPointer { uBuf in
                            nav = sidebarErgo.settingsSearchQuery.withCString { qPtr in
                                cui3d_desktop_bridge_ergo_emit_settings_subnav(
                                    &cur, &hdr, sBuf.baseAddress, slabCap,
                                    rBuf.baseAddress, runCap,
                                    hBuf.baseAddress, hitCap, aBuf.baseAddress, a11yCap,
                                    uBuf.baseAddress, utf8Cap, pal,
                                    canvasLeft, topH, vw, vh, fadeA,
                                    sidebarErgo.settingsSection.rawValue, hovSec,
                                    qPtr, strlen(qPtr), winAct
                                )
                            }
                            var ry = nav.y + 62.0
                            for row in detailRows {
                                ry = row.key.withCString { kPtr in
                                    row.val.withCString { vPtr in
                                        cui3d_desktop_bridge_ergo_emit_settings_row(
                                            &cur, &hdr, sBuf.baseAddress, slabCap,
                                            rBuf.baseAddress, runCap,
                                            uBuf.baseAddress, utf8Cap, pal,
                                            nav, vw, ry, fadeA, row.accent ? 1 : 0,
                                            kPtr, strlen(kPtr), vPtr, strlen(vPtr), winAct
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        sidebarErgo.settingsSubnavRect = CGRect(
            x: CGFloat(nav.x), y: CGFloat(nav.y),
            width: CGFloat(nav.z), height: CGFloat(nav.w)
        )
        drainErgoDrawList(cur: cur, pushSlab: pushSlab, pushText: pushText, registerHit: registerHit)
    }

    private func settingsDetailRowsForActiveSection() -> [(key: String, val: String, accent: Bool)] {
        switch sidebarErgo.settingsSection {
        case .general:
            return [
                ("Permission mode", permissionMode.uiLabel, true),
                ("Sidebar state", sidebarErgo.openMode == .expanded ? "Expanded (\(Int(minimalChatSidebar.widthPt)) pt)" : (sidebarErgo.openMode == .rail ? "Icon rail (60 pt)" : "Hidden + hover-peek"), false),
                ("Idle GPU pause", "Static-frame 0% idle enabled", true),
                ("Layout persistence", "~/.openagents/desktop/layout.json", false)
            ]
        case .localStack:
            return [
                ("System-1 Zealot", stackStatus.zealotGateReadyOn8094 ? "Ready on :8094 (\(stackStatus.zealotCartridgeCount) cartridges)" : "Standby (:8094)", stackStatus.zealotGateReadyOn8094),
                ("System-1.5 Dragoon", stackStatus.dragoonReadyOn8095 ? "Ready on :8095" : "Standby (:8095)", stackStatus.dragoonReadyOn8095),
                ("System-2 Metal PQ4A", stackStatus.qwen4WarmOn8093 ? "Warm on :8093" : "Cold / Cloud TEE", stackStatus.qwen4WarmOn8093),
                ("Metal lock guard", "/tmp/psionic-metal-heavy.lock", false)
            ]
        case .models:
            return [
                ("Active model", activeSessionModel, true),
                ("Provider", activeSessionProvider, false),
                ("Cloud gateway", "https://openagents.com/api/v1", false),
                ("Pricing policy", "Published vendor GA On-Demand rates", false)
            ]
        case .fenix:
            return [
                ("Mounted repo", fenixSandbox.summary.repo, true),
                ("CoW indexed files", "\(fenixSandbox.summary.fileCount) files", false),
                ("Overlay status", fenixSandbox.hasDirtyOverlay ? "Dirty CoW changes" : "Clean", fenixSandbox.hasDirtyOverlay),
                ("Transport", "OARP1 Zstd + 1-HTTP PATCH sync", false)
            ]
        case .workbench:
            return [
                ("Curated tasks", "\(max(tbenchWorkbench.catalog.tasks.count, 15)) Terminal-Bench tasks", true),
                ("Runtime", tbenchWorkbench.catalog.runtimeEndpoint ?? "Colima / Docker", false),
                ("Warm images", "\(tbenchWorkbench.catalog.warmCount) warm", false),
                ("Telemetry strip", "Live S1/S2 rounds + GA cost", false)
            ]
        case .shortcuts:
            return [
                ("Cycle sidebar", "Cmd+\\", true),
                ("Command Palette", "Cmd+K", false),
                ("History Back / Forward", "Cmd+[ / Cmd+]", false),
                ("Settings / Files / Split", "Cmd+, · Cmd+Shift+E · Cmd+D", false)
            ]
        case .theme:
            return [
                ("Active theme", theme.label, true),
                ("Chrome typeface", "Psionic Sans Variable", false),
                ("Code typeface", "Psionic Mono Variable", false),
                ("Inactive window dim", "72% alpha via Coax #authority", false)
            ]
        }
    }
}
