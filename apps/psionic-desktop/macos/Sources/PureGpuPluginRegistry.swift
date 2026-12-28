import AppKit
import CoreGraphics
import Foundation

// MARK: - Zero-Core ("Everything Is a Toggleable Plugin") Desktop Registry & Control Center
// Single source of truth synced with `~/.openagents/plugins/trust-ledger.json` and
// daemon `GET/POST /api/plugins` (`docs/plugins/04-zero-core-all-plugins-audit.md`).

enum DesktopPluginId {
    // Opt-in Desktop UI & Workbench plugins (ALL default OFF for a calm clean window)
    static let tbench       = "psionic/oa-tbench"
    static let fenixSandbox = "psionic/oa-fenix-sandbox"
    static let files        = "psionic/desktop-files"
    static let split        = "psionic/desktop-split"
    static let triage       = "psionic/desktop-triage"
    static let voice        = "psionic/oa-voice"
    static let perfHud      = "psionic/desktop-perf-hud"

    // Core First-Party Agent Plugins (default ON; toggleable to OFF for Bare Model Mode)
    static let corePersona         = "psionic/core-persona"
    static let coreEnvironment     = "psionic/core-environment"
    static let coreFilesystem      = "psionic/core-filesystem"
    static let coreSearch          = "psionic/core-search"
    static let coreShell           = "psionic/core-shell"
    static let coreSubagents       = "psionic/core-subagents"
    static let coreCodingHarness   = "psionic/core-coding-harness"
    static let coreMemory          = "psionic/core-memory"
    static let coreSkills          = "psionic/core-skills"
    static let coreWeb             = "psionic/core-web"
    static let coreMcp             = "psionic/core-mcp"
    static let coreSessionCommands = "psionic/core-session-commands"
    static let goalsRsi            = "psionic/oa-goals-rsi"
    static let cloudCommerce       = "psionic/oa-cloud-commerce"
    static let containers          = "psionic/oa-containers"
}

enum DesktopPluginCategory: Int, CaseIterable {
    case all = 0
    case desktopUi = 1
    case core = 2

    var label: String {
        switch self {
        case .all: return "All"
        case .desktopUi: return "UI & Workspace"
        case .core: return "Core Tools"
        }
    }
}

struct DesktopPluginEntry: Equatable {
    let pluginId: String
    let title: String
    let category: DesktopPluginCategory
    let description: String
    let defaultEnabled: Bool
    let isToolBearing: Bool
}

@MainActor
final class PureGpuPluginRegistryState {
    static let builtinCatalog: [DesktopPluginEntry] = [
        // Opt-in UI & Workspace Plugins (default OFF)
        DesktopPluginEntry(
            pluginId: DesktopPluginId.tbench,
            title: "Terminal-Bench",
            category: .desktopUi,
            description: "Workbench nav, /tbench picker, task brief, and live verifier.",
            defaultEnabled: false,
            isToolBearing: true
        ),
        DesktopPluginEntry(
            pluginId: DesktopPluginId.fenixSandbox,
            title: "Fenix CoW Sandbox",
            category: .desktopUi,
            description: "OARP1 repo badge, CoW diff/reset bar, and starter prompts.",
            defaultEnabled: false,
            isToolBearing: true
        ),
        DesktopPluginEntry(
            pluginId: DesktopPluginId.files,
            title: "File Tree & Diff",
            category: .desktopUi,
            description: "Sidebar Files tab, workspace tree, and unified/split diff viewer.",
            defaultEnabled: false,
            isToolBearing: false
        ),
        DesktopPluginEntry(
            pluginId: DesktopPluginId.split,
            title: "Split Panes",
            category: .desktopUi,
            description: "Binary split chat panes and draggable sash layout (Cmd+D).",
            defaultEnabled: false,
            isToolBearing: false
        ),
        DesktopPluginEntry(
            pluginId: DesktopPluginId.triage,
            title: "Thread Triage",
            category: .desktopUi,
            description: "Six-state sidebar urgency filter grid (All, Input, Review, Work, Done, Arch).",
            defaultEnabled: false,
            isToolBearing: false
        ),
        DesktopPluginEntry(
            pluginId: DesktopPluginId.voice,
            title: "Voice Input",
            category: .desktopUi,
            description: "Composer microphone control and live voice spectrum ribbon.",
            defaultEnabled: false,
            isToolBearing: false
        ),
        DesktopPluginEntry(
            pluginId: DesktopPluginId.perfHud,
            title: "GPU Perf HUD",
            category: .desktopUi,
            description: "Corner FPS and Metal GPU frame-time telemetry overlay.",
            defaultEnabled: false,
            isToolBearing: false
        ),

        // Core Agent Plugins (default ON; disable all -> Bare Model Mode)
        DesktopPluginEntry(
            pluginId: DesktopPluginId.coreFilesystem,
            title: "Filesystem Tools",
            category: .core,
            description: "Workspace file reading, writing, editing, and patching.",
            defaultEnabled: true,
            isToolBearing: true
        ),
        DesktopPluginEntry(
            pluginId: DesktopPluginId.coreSearch,
            title: "Code Search",
            category: .core,
            description: "Fast glob, ripgrep content search, and workspace map.",
            defaultEnabled: true,
            isToolBearing: true
        ),
        DesktopPluginEntry(
            pluginId: DesktopPluginId.coreShell,
            title: "Shell & Sandbox",
            category: .core,
            description: "Sandboxed bash execution, background jobs, and exec_vm.",
            defaultEnabled: true,
            isToolBearing: true
        ),
        DesktopPluginEntry(
            pluginId: DesktopPluginId.coreCodingHarness,
            title: "Coding Harness",
            category: .core,
            description: "Plan mode, compaction, checkpoints, and permission controls.",
            defaultEnabled: true,
            isToolBearing: true
        ),
        DesktopPluginEntry(
            pluginId: DesktopPluginId.coreSubagents,
            title: "Subagents",
            category: .core,
            description: "Delegated specialist subagents and isolated git worktrees.",
            defaultEnabled: true,
            isToolBearing: true
        ),
        DesktopPluginEntry(
            pluginId: DesktopPluginId.coreMemory,
            title: "Memory Ledger",
            category: .core,
            description: "Verified cross-session memory recall and /remember.",
            defaultEnabled: true,
            isToolBearing: true
        ),
        DesktopPluginEntry(
            pluginId: DesktopPluginId.coreWeb,
            title: "Web & GitHub",
            category: .core,
            description: "Sandboxed web fetch, search, and GitHub PR/issue tools.",
            defaultEnabled: true,
            isToolBearing: true
        ),
        DesktopPluginEntry(
            pluginId: DesktopPluginId.coreMcp,
            title: "MCP Servers",
            category: .core,
            description: "Model Context Protocol server tools and resources.",
            defaultEnabled: true,
            isToolBearing: true
        ),
        DesktopPluginEntry(
            pluginId: DesktopPluginId.coreSessionCommands,
            title: "Session Commands",
            category: .core,
            description: "Interactive /clear, /model, /settings, and /help commands.",
            defaultEnabled: true,
            isToolBearing: false
        ),
        DesktopPluginEntry(
            pluginId: DesktopPluginId.goalsRsi,
            title: "Goals & RSI",
            category: .core,
            description: "Autonomous verified goal loops and /rsi self-improvement.",
            defaultEnabled: false,
            isToolBearing: true
        )
    ]

    var entries: [DesktopPluginEntry] = builtinCatalog
    var enabledIds: Set<String> = []
    var disableAllDefaults: Bool = false
    var ledgerPathOverride: String? = nil

    // Pure-GPU Plugins Control Center modal state
    var isControlCenterOpen: Bool = false
    var controlCenterRect: CGRect = .zero
    var controlCenterFilter: DesktopPluginCategory = .all
    var controlCenterScrollY: Float = 0.0
    var controlCenterMaxScrollY: Float = 0.0

    init() {
        loadFromTrustLedgerFastSync()
    }

    var bareModelMode: Bool { enabledIds.isEmpty }

    var hasAnyToolPlugin: Bool {
        for e in entries where e.isToolBearing {
            if enabledIds.contains(e.pluginId) { return true }
        }
        return false
    }

    func isEnabled(_ pluginId: String) -> Bool {
        let key = pluginId.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if key == DesktopPluginId.tbench {
            return enabledIds.contains(DesktopPluginId.tbench) || enabledIds.contains(DesktopPluginId.containers)
        }
        return enabledIds.contains(key)
    }

    var filteredEntries: [DesktopPluginEntry] {
        switch controlCenterFilter {
        case .all: return entries
        case .desktopUi: return entries.filter { $0.category == .desktopUi }
        case .core: return entries.filter { $0.category == .core }
        }
    }

    private func resolvedLedgerPath() -> String {
        if let override = ledgerPathOverride, !override.isEmpty {
            return override
        }
        if let envDir = ProcessInfo.processInfo.environment["PSIONIC_PLUGINS_DIR"], !envDir.isEmpty {
            return (envDir as NSString).appendingPathComponent("trust-ledger.json")
        }
        let home = FileManager.default.homeDirectoryForCurrentUser.path
        return "\(home)/.openagents/plugins/trust-ledger.json"
    }

    /// Fast synchronous read of `~/.openagents/plugins/trust-ledger.json` (<0.2ms, zero startup flash).
    func loadFromTrustLedgerFastSync() {
        let path = resolvedLedgerPath()
        var userEnabled: Set<String> = []
        var userDisabled: Set<String> = []
        var disableAll = false

        if let data = FileManager.default.contents(atPath: path),
           let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        {
            disableAll = (root["disableAllDefaults"] as? Bool) ?? false
            if let scoped = root["scopedRules"] as? [String: Any] {
                for scopeKey in ["user", "profile", "admin"] {
                    if let s = scoped[scopeKey] as? [String: Any] {
                        if let en = s["enabled"] as? [String] {
                            for id in en { userEnabled.insert(id.lowercased()) }
                        }
                        if let dis = s["disabled"] as? [String] {
                            for id in dis {
                                let k = id.lowercased()
                                userDisabled.insert(k)
                                userEnabled.remove(k)
                            }
                        }
                    }
                }
            }
        }

        disableAllDefaults = disableAll
        var active: Set<String> = []
        for entry in entries {
            let id = entry.pluginId
            if userDisabled.contains(id) { continue }
            if userEnabled.contains(id) {
                active.insert(id)
            } else if !disableAll && entry.defaultEnabled {
                active.insert(id)
            }
        }
        if userEnabled.contains(DesktopPluginId.containers) && !userDisabled.contains(DesktopPluginId.containers) {
            active.insert(DesktopPluginId.containers)
        }
        enabledIds = active
    }

    /// Atomically persists user enable/disable rules into `~/.openagents/plugins/trust-ledger.json` (`0o600`).
    func saveToTrustLedgerSync() {
        let path = resolvedLedgerPath()
        let dir = (path as NSString).deletingLastPathComponent
        try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)

        var root: [String: Any] = [
            "formatVersion": 1,
            "updatedAtMs": Int(Date().timeIntervalSince1970 * 1000.0),
            "installed": [String: Any](),
            "scopedRules": [
                "admin": ["enabled": [String](), "disabled": [String]()],
                "profile": ["enabled": [String](), "disabled": [String]()],
                "user": ["enabled": [String](), "disabled": [String]()]
            ],
            "grants": [String: Any](),
            "capabilityApprovals": [String: Any]()
        ]

        if let existingData = FileManager.default.contents(atPath: path),
           let existing = try? JSONSerialization.jsonObject(with: existingData) as? [String: Any]
        {
            root = existing
        }

        var scoped = (root["scopedRules"] as? [String: Any]) ?? [:]
        var userScope = (scoped["user"] as? [String: Any]) ?? [:]
        let knownIds = Set(entries.map(\.pluginId))
        let prevEn = ((userScope["enabled"] as? [String]) ?? []).filter { !knownIds.contains($0.lowercased()) }
        let prevDis = ((userScope["disabled"] as? [String]) ?? []).filter { !knownIds.contains($0.lowercased()) }

        var nextEn = Set(prevEn)
        var nextDis = Set(prevDis)
        for entry in entries {
            let isOn = enabledIds.contains(entry.pluginId)
            if isOn {
                if disableAllDefaults || !entry.defaultEnabled {
                    nextEn.insert(entry.pluginId)
                }
            } else {
                if !disableAllDefaults && entry.defaultEnabled {
                    nextDis.insert(entry.pluginId)
                }
            }
        }
        userScope["enabled"] = nextEn.sorted()
        userScope["disabled"] = nextDis.sorted()
        scoped["user"] = userScope
        root["scopedRules"] = scoped
        root["updatedAtMs"] = Int(Date().timeIntervalSince1970 * 1000.0)
        if disableAllDefaults {
            root["disableAllDefaults"] = true
        } else {
            root.removeValue(forKey: "disableAllDefaults")
        }

        guard let out = try? JSONSerialization.data(withJSONObject: root, options: [.prettyPrinted, .sortedKeys]) else {
            return
        }
        let tmp = path + ".tmp.\(UUID().uuidString)"
        if FileManager.default.createFile(atPath: tmp, contents: out, attributes: [.posixPermissions: 0o600]) {
            _ = rename(tmp, path)
            chmod(path, 0o600)
        }
    }

    func setEnabled(_ pluginId: String, enabled: Bool, persist: Bool = true) {
        let key = pluginId.lowercased()
        if enabled {
            enabledIds.insert(key)
        } else {
            enabledIds.remove(key)
            if key == DesktopPluginId.tbench {
                enabledIds.remove(DesktopPluginId.containers)
            }
        }
        if persist { saveToTrustLedgerSync() }
    }

    func toggle(_ pluginId: String, persist: Bool = true) {
        let next = !isEnabled(pluginId)
        setEnabled(pluginId, enabled: next, persist: persist)
    }

    func disableAll(persist: Bool = true) {
        disableAllDefaults = true
        enabledIds.removeAll()
        if persist { saveToTrustLedgerSync() }
    }

    func resetDefaults(persist: Bool = true) {
        disableAllDefaults = false
        enabledIds = Set(entries.filter(\.defaultEnabled).map(\.pluginId))
        if persist { saveToTrustLedgerSync() }
    }

    /// Test-only helper for Wave C11/C12 suites that exercise every UI plugin surface.
    func enableAllUiPluginsForTesting() {
        for entry in entries {
            enabledIds.insert(entry.pluginId)
        }
        disableAllDefaults = false
    }
}

// MARK: - PureGpuDesktopEngine Plugins Control Center & Daemon Sync

extension PureGpuDesktopEngine {
    func isPluginEnabled(_ pluginId: String) -> Bool {
        pluginRegistry.isEnabled(pluginId)
    }

    func openPluginsControlCenter() {
        tbenchWorkbench.close()
        slashMenu.close()
        closeCommandPalette()
        dismissRowOverflowMenu()
        minimalChat.zeronAddMenuOpen = false
        minimalChat.zeronModelMenuOpen = false
        minimalChat.zeronContextHoverOpen = false
        minimalChat.zeronRepoMenuOpen = false
        pluginRegistry.isControlCenterOpen = true
        pluginRegistry.controlCenterScrollY = 0
        syncPluginsFromDaemonAsync()
    }

    func closePluginsControlCenter() {
        pluginRegistry.isControlCenterOpen = false
        pluginRegistry.controlCenterRect = .zero
    }

    func togglePluginsControlCenter() {
        if pluginRegistry.isControlCenterOpen {
            closePluginsControlCenter()
        } else {
            openPluginsControlCenter()
        }
    }

    func toggleDesktopPlugin(id pluginId: String) {
        let nextEnabled = !pluginRegistry.isEnabled(pluginId)
        pluginRegistry.setEnabled(pluginId, enabled: nextEnabled, persist: true)
        reconcileUiAfterPluginChange()
        guard pluginRegistry.ledgerPathOverride == nil else { return }
        Task { @MainActor [weak self] in
            await self?.daemonClient.postPluginToggle(pluginId: pluginId, enabled: nextEnabled)
        }
    }

    func disableAllDesktopPlugins() {
        pluginRegistry.disableAll(persist: true)
        reconcileUiAfterPluginChange()
        guard pluginRegistry.ledgerPathOverride == nil else { return }
        Task { @MainActor [weak self] in
            await self?.daemonClient.postPluginsDisableAll()
        }
    }

    func resetDesktopPluginsToDefaults() {
        pluginRegistry.resetDefaults(persist: true)
        reconcileUiAfterPluginChange()
        guard pluginRegistry.ledgerPathOverride == nil else { return }
        Task { @MainActor [weak self] in
            await self?.daemonClient.postPluginsResetDefaults()
        }
    }

    func syncPluginsFromDaemonAsync() {
        guard pluginRegistry.ledgerPathOverride == nil else { return }
        Task { @MainActor [weak self] in
            guard let self else { return }
            if let ids = await self.daemonClient.fetchEnabledPluginIds() {
                self.pluginRegistry.enabledIds = Set(ids.map { $0.lowercased() })
                self.reconcileUiAfterPluginChange()
            }
        }
    }

    /// Immediately hides any open panel/tab/overlay whose owning plugin was just disabled.
    func reconcileUiAfterPluginChange() {
        if !isPluginEnabled(DesktopPluginId.tbench) {
            tbenchWorkbench.close()
            if sidebarErgo.workspaceMode == .workbench {
                sidebarErgo.workspaceMode = .chat
            }
        }
        if !isPluginEnabled(DesktopPluginId.fenixSandbox) {
            minimalChat.zeronRepoMenuOpen = false
        }
        if !isPluginEnabled(DesktopPluginId.files) {
            minimalChatSidebar.activeTab = .threads
            zeronSuite.diffOpen = false
            zeronSuite.diffPanelRect = .zero
            if sidebarErgo.workspaceMode == .code {
                sidebarErgo.workspaceMode = .chat
            }
        }
        if !isPluginEnabled(DesktopPluginId.split) {
            zeronSuite.splitEnabled = false
        }
        if !isPluginEnabled(DesktopPluginId.triage) {
            minimalChatSidebar.triageFilter = .all
        }
        if !isPluginEnabled(DesktopPluginId.voice) {
            voiceSpectrumLive = false
        }
        updateSlashMenuForComposerText()
    }

    func computePluginsControlCenterModalRect(vw: Float, vh: Float) -> SIMD4<Float> {
        let modalW = min(660.0, max(320.0, vw - 48.0))
        let modalH = min(540.0, max(280.0, vh - 80.0))
        let mx = floor((vw - modalW) * 0.5)
        let my = floor(max(36.0, (vh - modalH) * 0.36))
        return SIMD4<Float>(mx, my, modalW, modalH)
    }

    func renderPluginsControlCenterModal(
        vw: Float,
        vh: Float,
        pushSlab: (Float, Float, Float, Float, SIMD4<Float>, SIMD4<Float>, SIMD4<Float>, Float, Float, Float, Float, Float, Float, Float, Float) -> Void,
        pushText: (String, Float, Float, Cui3dGlyphAtlas.Style, SIMD4<Float>, SIMD4<Float>, Float) -> Void,
        registerHit: (HitTarget, Float, Float, Float, Float, NSAccessibility.Role, String) -> Void
    ) {
        guard pluginRegistry.isControlCenterOpen else {
            pluginRegistry.controlCenterRect = .zero
            return
        }
        let vp = SIMD4<Float>(0, 0, vw, vh)
        let m = computePluginsControlCenterModalRect(vw: vw, vh: vh)
        let mx = m.x, my = m.y, mw = m.z, mh = m.w
        pluginRegistry.controlCenterRect = CGRect(x: CGFloat(mx), y: CGFloat(my), width: CGFloat(mw), height: CGFloat(mh))

        // 1. Deep backdrop scrim + 100% opaque obsidian Mode-1 switchglass card
        pushSlab(0, 0, vw, vh, vp, SIMD4<Float>(0.010, 0.018, 0.036, 0.78), .zero, 0, 0, 0, 12, 0, 0, 0, 0)
        pushSlab(mx, my, mw, mh, vp, SIMD4<Float>(0.024, 0.048, 0.092, 1.0), ZeronDark.borderStrong, 12, 26, 0, 12, 1.0, 0, 0.94, 0)

        // 2. Header Row: Title + Active Count + Bare Model + Defaults + Close
        let hdrH: Float = 48.0
        pushText("Plugins", mx + 18, my + 30, .sansTitle, ZeronDark.textPrimary, vp, 0)
        let titleW = atlas.measureWidth("Plugins", style: .sansTitle)
        let statusStr = pluginRegistry.bareModelMode ? "Bare model · 0 active" : "\(pluginRegistry.enabledIds.count) active"
        pushText(statusStr, mx + 28 + titleW, my + 29, .monoStat, pluginRegistry.bareModelMode ? ZeronDark.warning : ZeronDark.accentBright, vp, 0)

        // Close button (`×`)
        let closeSz: Float = 26
        let closeX = mx + mw - 14 - closeSz
        let closeY = my + 11
        if currentHoveredHit == .pluginsModalClose {
            pushSlab(closeX, closeY, closeSz, closeSz, vp, ZeronDark.hoverWash, .zero, 6, 0, 0, 12, 0, 0, 0, 0)
        }
        pushSlab(closeX + 7, closeY + 7, 12, 12, vp, .zero, ZeronDark.textSecondary, 0, 0, 0, 15, ZeronIconId.closeX.rawValue, 0, 0, 0)
        registerHit(.pluginsModalClose, closeX, closeY, closeSz, closeSz, .button, "Close plugins")

        // Reset Defaults button
        let defLbl = "Defaults"
        let defW = atlas.measureWidth(defLbl, style: .sansSmall) + 18
        let defX = closeX - defW - 8
        let defHov = currentHoveredHit == .pluginsResetDefaults
        pushSlab(defX, closeY, defW, 26, vp, defHov ? ZeronDark.hoverWash : ZeronDark.surfaceBase, ZeronDark.border, 6, 0, 0, 12, 0, 0, 0.80, 0)
        pushText(defLbl, defX + 9, closeY + 17, .sansSmall, ZeronDark.textPrimary, vp, 0)
        registerHit(.pluginsResetDefaults, defX, closeY, defW, 26, .button, "Reset default plugins")

        // Disable All (Bare Model) button
        let bareLbl = "Bare Model"
        let bareW = atlas.measureWidth(bareLbl, style: .sansSmall) + 18
        let bareX = defX - bareW - 8
        let bareHov = currentHoveredHit == .pluginsDisableAll
        pushSlab(bareX, closeY, bareW, 26, vp, bareHov ? ZeronDark.dangerWash : ZeronDark.surfaceBase, ZeronDark.withAlpha(ZeronDark.danger, 0.50), 6, 0, 0, 12, 0, 0, 0.80, 0)
        pushText(bareLbl, bareX + 9, closeY + 17, .sansSmall, ZeronDark.danger, vp, 0)
        registerHit(.pluginsDisableAll, bareX, closeY, bareW, 26, .button, "Disable all plugins (Bare Model Mode)")

        // 3. Category Filter Pills (`All` | `UI & Workspace` | `Core Tools`)
        let tabY = my + hdrH
        let tabH: Float = 32.0
        var tx = mx + 16
        for cat in DesktopPluginCategory.allCases {
            let lbl = cat.label
            let tw = atlas.measureWidth(lbl, style: .sansSmall) + 20
            let isSel = (pluginRegistry.controlCenterFilter == cat)
            let isHov = (currentHoveredHit == .pluginsFilterTab(cat.rawValue))
            if isSel || isHov {
                pushSlab(tx, tabY + 2, tw, 24, vp, isSel ? ZeronDark.selectedWash : ZeronDark.hoverWash, isSel ? ZeronDark.accent : ZeronDark.border, 12, 0, 0, 12, 0, 0, isSel ? 0.78 : 0.40, 0)
            }
            pushText(lbl, tx + 10, tabY + 18, .sansSmall, isSel ? ZeronDark.accentBright : ZeronDark.textSecondary, vp, 0)
            registerHit(.pluginsFilterTab(cat.rawValue), tx, tabY + 2, tw, 24, .button, "Filter \(lbl)")
            tx += tw + 6
        }
        pushSlab(mx + 14, tabY + tabH - 1, mw - 28, 1, vp, ZeronDark.borderSubtle, .zero, 0, 0, 0, 6, 0, 0, 0, 0)

        // 4. Scrollable Plugin List
        let footerH: Float = 30.0
        let listTop = tabY + tabH + 4.0
        let listBot = my + mh - footerH - 4.0
        let listH = max(40.0, listBot - listTop)
        let listClip = SIMD4<Float>(mx + 10, listTop, mx + mw - 10, listBot)
        let rowH: Float = 48.0
        let items = pluginRegistry.filteredEntries
        let totalH = Float(items.count) * rowH + 6.0
        pluginRegistry.controlCenterMaxScrollY = max(0.0, totalH - listH)
        pluginRegistry.controlCenterScrollY = max(0.0, min(pluginRegistry.controlCenterMaxScrollY, pluginRegistry.controlCenterScrollY))

        for (idx, item) in items.enumerated() {
            let ry = listTop + Float(idx) * rowH - pluginRegistry.controlCenterScrollY
            if ry + rowH < listTop || ry > listBot { continue }
            let isOn = pluginRegistry.isEnabled(item.pluginId)
            let isHov = (currentHoveredHit == .pluginToggleRow(item.pluginId))

            if isHov || isOn {
                pushSlab(
                    mx + 12, ry + 2, mw - 26, rowH - 4,
                    listClip,
                    isHov ? ZeronDark.hoverWash : ZeronDark.withAlpha(ZeronDark.surfaceBase, isOn ? 0.90 : 0.0),
                    isOn ? ZeronDark.withAlpha(ZeronDark.accent, 0.36) : ZeronDark.borderSubtle,
                    7, 0, 0, 12, isOn ? 2.0 : 0.0, isOn ? 1.0 : 0.0, isOn ? 0.65 : 0.35, 0
                )
            }

            // Right-side ON/OFF toggle pill
            let pillW: Float = 48
            let pillH: Float = 22
            let pillX = mx + mw - 22 - pillW
            let pillY = ry + (rowH - pillH) * 0.5
            let pillLbl = isOn ? "ON" : "OFF"
            let pillFill = isOn ? ZeronDark.primaryBg : ZeronDark.wellSunken
            let pillEdge = isOn ? ZeronDark.accentBright : ZeronDark.border
            let pillInk = isOn ? ZeronDark.accentBright : ZeronDark.textTertiary
            pushSlab(pillX, pillY, pillW, pillH, listClip, pillFill, pillEdge, 11, 0, 0, 12, 0, 0, 0.85, 0)
            let pw = atlas.measureWidth(pillLbl, style: .monoStat)
            pushText(pillLbl, pillX + (pillW - pw) * 0.5, pillY + 14.5, .monoStat, pillInk, listClip, 0)

            let textClip = SIMD4<Float>(mx + 22, max(listTop, ry), pillX - 12, min(listBot, ry + rowH))
            pushText(item.title, mx + 22, ry + 20, .sansBold, isOn ? ZeronDark.textPrimary : ZeronDark.textSecondary, textClip, 0)
            let tw = atlas.measureWidth(item.title, style: .sansBold)
            pushText(item.pluginId, mx + 30 + tw, ry + 20, .monoStat, ZeronDark.textTertiary, textClip, 0)
            pushText(item.description, mx + 22, ry + 37, .sansSmall, ZeronDark.textSecondary, textClip, 0)

            if ry + rowH > listTop + 4 && ry < listBot - 4 {
                registerHit(.pluginToggleRow(item.pluginId), mx + 12, max(listTop, ry + 2), mw - 26, min(rowH - 4, listBot - max(listTop, ry + 2)), .button, "Toggle \(item.title) (\(isOn ? "ON" : "OFF"))")
            }
        }

        // Scrollbar thumb when list overflows
        if pluginRegistry.controlCenterMaxScrollY > 2.0 {
            let trackH = max(24.0, listH - 10.0)
            let thumbH = max(24.0, trackH * (listH / max(totalH, listH + 1.0)))
            let frac = pluginRegistry.controlCenterScrollY / max(pluginRegistry.controlCenterMaxScrollY, 1.0)
            let thumbY = listTop + 5.0 + frac * (trackH - thumbH)
            pushSlab(mx + mw - 7.0, thumbY, 3.0, thumbH, vp, ZeronDark.withAlpha(ZeronDark.accent, 0.58), .zero, 1.5, 0, 0, 6, 0, 0, 0, 0)
        }

        // 5. Footer Strip
        let fy = my + mh - footerH
        pushSlab(mx + 14, fy, mw - 28, 1, vp, ZeronDark.borderSubtle, .zero, 0, 0, 0, 6, 0, 0, 0, 0)
        pushText("Synced with ~/.openagents/plugins/trust-ledger.json · Esc to close", mx + 16, fy + 19, .monoStat, ZeronDark.textTertiary, vp, 0)
    }
}
