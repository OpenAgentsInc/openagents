import AppKit
import CoreGraphics
import Foundation

// MARK: - Thin Daemon Overlay & Coax Jarvis Bridge (TD-1 #15150)
// All plugin catalogs, slash-command definitions, TBench workbench tasks, and Fenix CoW
// sandbox operations live in the shared Effect daemon (`/api/plugins`, `/api/commands`,
// `/api/tbench/workbench/*`, `/api/fenix/*`). This file holds ONLY thin JSON DTOs,
// HTTP call-throughs, trust-ledger enablement mirror, and thin Coax UI/Jarvis call-throughs.

enum DesktopPluginId {
    static let tbench              = "psionic/oa-tbench"
    static let fenixSandbox        = "psionic/oa-fenix-sandbox"
    static let files               = "psionic/desktop-files"
    static let split               = "psionic/desktop-split"
    static let triage              = "psionic/desktop-triage"
    static let voice               = "psionic/oa-voice"
    static let perfHud             = "psionic/desktop-perf-hud"
    static let coreFilesystem      = "psionic/core-filesystem"
    static let coreSearch          = "psionic/core-search"
    static let coreShell           = "psionic/core-shell"
    static let coreCodingHarness   = "psionic/core-coding-harness"
    static let coreSessionCommands = "psionic/core-session-commands"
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

struct DaemonPluginRow: Codable, Equatable, Sendable {
    let pluginId: String
    let title: String
    let category: String
    let description: String
    let defaultEnabled: Bool
    var enabled: Bool

    var uiCategory: DesktopPluginCategory {
        category == "desktop-ui" ? .desktopUi : .core
    }
}

struct DaemonPluginsSnapshot: Codable, Sendable {
    let schema: String
    let ledgerPath: String
    let bareModelMode: Bool
    let enabledPluginIds: [String]
    let plugins: [DaemonPluginRow]
}

@MainActor
final class DaemonPluginMirror {
    var ledgerPathOverride: String? = nil
    var plugins: [DaemonPluginRow] = []
    var enabledIds: Set<String> = []
    var bareModelMode: Bool = false
    var isControlCenterOpen: Bool = false
    var controlCenterFilter: DesktopPluginCategory = .all
    var controlCenterScrollY: Float = 0
    var controlCenterMaxScrollY: Float = 0
    var controlCenterRect: CGRect = .zero

    var hasAnyToolPlugin: Bool {
        !bareModelMode && enabledIds.contains(where: { $0.hasPrefix("psionic/core-") || $0 == DesktopPluginId.tbench })
    }

    init() {
        loadLedgerSync()
    }

    var resolvedLedgerPath: String {
        if let o = ledgerPathOverride, !o.isEmpty { return o }
        return ("~/.openagents/plugins/trust-ledger.json" as NSString).expandingTildeInPath
    }

    func applySnapshot(_ snap: DaemonPluginsSnapshot) {
        plugins = snap.plugins
        enabledIds = Set(snap.enabledPluginIds)
        bareModelMode = snap.bareModelMode
    }

    func loadLedgerSync() {
        let path = resolvedLedgerPath
        guard let data = try? Data(contentsOf: URL(fileURLWithPath: path)),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        else { return }
        let disableAll = (obj["disableAllDefaults"] as? Bool) ?? false
        var enabled = Set<String>()
        var disabled = Set<String>()
        if let scoped = obj["scopedRules"] as? [String: Any] {
            for key in ["user", "profile", "admin"] {
                if let rule = scoped[key] as? [String: Any] {
                    if let en = rule["enabled"] as? [String] { enabled.formUnion(en) }
                    if let di = rule["disabled"] as? [String] { disabled.formUnion(di) }
                }
            }
        }
        if !plugins.isEmpty {
            var next = Set<String>()
            for i in plugins.indices {
                let id = plugins[i].pluginId
                let on = disabled.contains(id) ? false : (enabled.contains(id) ? true : (disableAll ? false : plugins[i].defaultEnabled))
                plugins[i].enabled = on
                if on { next.insert(id) }
            }
            enabledIds = next
            bareModelMode = next.isEmpty
        } else {
            enabledIds = enabled.subtracting(disabled)
            bareModelMode = disableAll && enabledIds.isEmpty
        }
    }

    func setEnabled(_ id: String, enabled: Bool) {
        if enabled { enabledIds.insert(id) } else { enabledIds.remove(id) }
        for i in plugins.indices where plugins[i].pluginId == id {
            plugins[i].enabled = enabled
        }
        bareModelMode = enabledIds.isEmpty
    }

    func resetDefaults(persist: Bool = false) {
        _ = persist
        var next = Set<String>()
        for i in plugins.indices {
            plugins[i].enabled = plugins[i].defaultEnabled
            if plugins[i].defaultEnabled { next.insert(plugins[i].pluginId) }
        }
        enabledIds = next
        bareModelMode = next.isEmpty && !plugins.isEmpty
    }

    func disableAll() {
        for i in plugins.indices { plugins[i].enabled = false }
        enabledIds.removeAll()
        bareModelMode = true
    }

    func enableAllUiPluginsForTesting() {
        for id in [
            DesktopPluginId.tbench, DesktopPluginId.fenixSandbox, DesktopPluginId.files,
            DesktopPluginId.split, DesktopPluginId.triage, DesktopPluginId.voice,
            DesktopPluginId.perfHud, DesktopPluginId.coreSessionCommands, DesktopPluginId.coreCodingHarness
        ] {
            setEnabled(id, enabled: true)
        }
    }

    var filteredPlugins: [DaemonPluginRow] {
        switch controlCenterFilter {
        case .all: return plugins
        case .desktopUi: return plugins.filter { $0.category == "desktop-ui" }
        case .core: return plugins.filter { $0.category != "desktop-ui" }
        }
    }
}

// MARK: - Thin Daemon Command Menu Mirror (`/api/commands`)

struct DaemonCommandRow: Codable, Equatable, Sendable {
    let id: String
    let label: String
    let usage: String
    let description: String
    let icon: String
    let insertsWithSpace: Bool
    let ownerPluginId: String?
    let action: String
}

struct DaemonCommandsSnapshot: Codable, Sendable {
    let schema: String
    let bareModelMode: Bool
    let enabledPluginCount: Int
    let commands: [DaemonCommandRow]
}

@MainActor
final class DaemonCommandOverlayState {
    var allCommands: [DaemonCommandRow] = []
    var filteredCommands: [DaemonCommandRow] = []
    var isOpen: Bool = false
    var selectedIndex: Int = 0
    var dismissedForDraft: String? = nil
    var popoverRect: CGRect = .zero

    func applySnapshot(_ snap: DaemonCommandsSnapshot) {
        allCommands = snap.commands
    }

    func close(dismissDraft: String? = nil) {
        isOpen = false
        selectedIndex = 0
        popoverRect = .zero
        if let d = dismissDraft { dismissedForDraft = d }
    }

    func moveSelection(delta: Int) {
        guard !filteredCommands.isEmpty else { selectedIndex = 0; return }
        selectedIndex = (selectedIndex + delta + filteredCommands.count) % filteredCommands.count
    }

    func update(composerText: String, enabledIds: Set<String>, bareModelMode: Bool) {
        let trimmed = composerText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.hasPrefix("/"), !trimmed.contains(" "), !trimmed.contains("\n") else {
            isOpen = false
            popoverRect = .zero
            dismissedForDraft = nil
            return
        }
        if dismissedForDraft == composerText { return }
        let q = String(trimmed.dropFirst()).lowercased()
        let allowed = allCommands.filter { cmd in
            guard let owner = cmd.ownerPluginId else { return true }
            return !bareModelMode && enabledIds.contains(owner)
        }
        filteredCommands = q.isEmpty ? allowed : allowed.filter {
            $0.id.lowercased().contains(q) || $0.label.lowercased().contains(q) || $0.description.lowercased().contains(q)
        }
        isOpen = !filteredCommands.isEmpty
        if selectedIndex >= filteredCommands.count { selectedIndex = 0 }
    }
}

// MARK: - Thin Daemon Terminal-Bench DTOs (`/api/tbench/workbench/*`)

enum DaemonTBenchWarmStatus: String, Codable, Sendable {
    case warm, warming, cold, error
}

struct DaemonTBenchGroup: Codable, Sendable, Equatable, Identifiable {
    let id: String
    let title: String
    let shortLabel: String
    let description: String
}

struct DaemonTBenchTask: Codable, Sendable, Equatable, Identifiable {
    var id: String { slug }
    let slug: String
    let suite: String
    let split: String
    let domain: String
    let group: String
    let starterPresetOrder: Int?
    let headline: String
    let whatItTeaches: String
    let baselineSignal: String
    let estimatedMinutes: String
    let warmStatus: DaemonTBenchWarmStatus
    let envImageWarm: Bool
    let verifierImageWarm: Bool
    let imageSizeLabel: String?
    let taskDirPresent: Bool
    let lastWarmError: String?

    var warmBadgeText: String {
        switch warmStatus {
        case .warm: return imageSizeLabel.map { "Warm · \($0)" } ?? "Warm"
        case .warming: return "Warming…"
        case .error: return "Error"
        case .cold: return "Cold"
        }
    }
}

struct DaemonTBenchCatalog: Codable, Sendable, Equatable {
    let schema: String
    let generatedAt: String
    let runtimeReady: Bool
    let runtimeEndpoint: String?
    let runtimeError: String?
    let warmCount: Int
    let totalCount: Int
    let starterPresetSlugs: [String]
    let groups: [DaemonTBenchGroup]
    let tasks: [DaemonTBenchTask]

    static let empty = DaemonTBenchCatalog(
        schema: "openagents.tbench.workbench-catalog.v1",
        generatedAt: "",
        runtimeReady: false,
        runtimeEndpoint: nil,
        runtimeError: "Syncing with daemon…",
        warmCount: 0,
        totalCount: 0,
        starterPresetSlugs: [],
        groups: [],
        tasks: []
    )
}

struct DaemonTBenchPrewarmJob: Codable, Sendable, Equatable {
    let active: Bool
    let preset: String
    let completed: Int
    let total: Int
}

struct DaemonTBenchTelemetry: Codable, Sendable, Equatable {
    let schema: String
    let sessionId: String
    let updatedAt: String
    let activeTaskSlug: String?
    let activeTaskSuite: String?
    let activeTaskDomain: String?
    let activeTaskInstruction: String?
    let containerId: String?
    let containerState: String
    let passed: Bool?
    let reward: Double?
    let criteriaPassed: Int
    let criteriaTotal: Int
    let s1Rounds: Int
    let s2Escalations: Int
    let roundCount: Int?
    let activeBackend: String?
    let gaListCostUsd: Double
    let dragoonCompactAccepted: Int
    let dragoonCompactFallback: Int
    let duplicateProbesBlocked: Int
    let prefixCacheHitPct: Double?
    let tSetupSec: Double?
    let tAgentSec: Double?
    let lastVerifySummary: String?

    var compactStatusChip: String? {
        guard let slug = activeTaskSlug, !slug.isEmpty, containerState != "idle" else { return nil }
        if let passed { return "\(slug) · \(passed ? "PASS" : "FAIL")" }
        return "\(slug) · \(containerState)"
    }
}

enum DaemonTBenchFilterTab: String, Sendable, Equatable, CaseIterable {
    case starter6, all, nearSolo, context, tassadar, frontier, fastSmoke

    var label: String {
        switch self {
        case .starter6: return "Starter 6"
        case .all: return "All"
        case .nearSolo: return "Near-Solo"
        case .context: return "Context"
        case .tassadar: return "Tassadar"
        case .frontier: return "Frontier"
        case .fastSmoke: return "Smoke"
        }
    }

    var groupId: String? {
        switch self {
        case .nearSolo: return "near-solo"
        case .context: return "context-and-loops"
        case .tassadar: return "tassadar-and-math"
        case .frontier: return "frontier-escalation"
        case .fastSmoke: return "fast-smoke"
        default: return nil
        }
    }
}

@MainActor
final class DaemonTBenchOverlayState {
    var isOpen: Bool = false
    var isLoading: Bool = false
    var activeTab: DaemonTBenchFilterTab = .starter6
    var searchQuery: String = ""
    var selectedIndex: Int = 0
    var taskBriefExpanded: Bool = true
    var lastError: String? = nil
    var catalog: DaemonTBenchCatalog = .empty
    var prewarmJob: DaemonTBenchPrewarmJob? = nil
    var sessionTelemetry: DaemonTBenchTelemetry? = nil

    static func detectTrigger(_ text: String) -> (query: String, isBareWord: Bool)? {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let l = t.lowercased()
        if l == "/tbench" || l == "/bench" { return ("", false) }
        if l == "tbench" { return ("", true) }
        if l.hasPrefix("/tbench ") { return (String(t.dropFirst(8)).trimmingCharacters(in: .whitespaces), false) }
        if l.hasPrefix("/bench ") { return (String(t.dropFirst(7)).trimmingCharacters(in: .whitespaces), false) }
        return nil
    }

    var filteredTasks: [DaemonTBenchTask] {
        let base: [DaemonTBenchTask]
        switch activeTab {
        case .starter6:
            let set = Set(catalog.starterPresetSlugs)
            base = catalog.tasks.filter { set.contains($0.slug) || $0.starterPresetOrder != nil }
                .sorted { ($0.starterPresetOrder ?? 99) < ($1.starterPresetOrder ?? 99) }
        case .all:
            base = catalog.tasks
        default:
            base = catalog.tasks.filter { $0.group == activeTab.groupId }
        }
        let q = searchQuery.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !q.isEmpty else { return base }
        return base.filter { $0.slug.lowercased().contains(q) || $0.domain.lowercased().contains(q) || $0.headline.lowercased().contains(q) }
    }

    func open(query: String = "") {
        isOpen = true
        searchQuery = query
        selectedIndex = 0
    }

    func close() { isOpen = false; selectedIndex = 0 }

    func selectTab(_ tab: DaemonTBenchFilterTab) { activeTab = tab; selectedIndex = 0 }

    func moveSelection(delta: Int) {
        let list = filteredTasks
        guard !list.isEmpty else { selectedIndex = 0; return }
        selectedIndex = (selectedIndex + delta + list.count) % list.count
    }

    func confirmSelection() -> String? {
        let list = filteredTasks
        guard selectedIndex >= 0 && selectedIndex < list.count else { return nil }
        let slug = list[selectedIndex].slug
        close()
        return "/tbench \(slug)"
    }
}

// MARK: - Thin Daemon Fenix Mirror (`/api/fenix/*`)

struct DaemonFenixStatus: Codable, Sendable, Equatable {
    var repo: String = "openagents"
    var branch: String = "main"
    var shortSha: String = "HEAD"
    var fileCount: Int = 0
    var addedCount: Int = 0
    var modifiedCount: Int = 0
    var deletedCount: Int = 0
    var hasDirtyOverlay: Bool = false
    var compactBadgeLabel: String = "openagents"
    var materializedDir: String = ""
}

struct DaemonFenixCommandReply: Codable, Sendable {
    let ok: Bool
    let command: String
    let reply: String
    let diffAdded: Int
    let diffRemoved: Int
    let patch: String
    let suggestion: String
    let status: DaemonFenixStatus
}

@MainActor
final class DaemonFenixMirror {
    var summary = DaemonFenixStatus()
    var lastDiffSummary: String = ""
    var hasDirtyOverlay: Bool { summary.hasDirtyOverlay }
    var compactBadgeLabel: String { summary.compactBadgeLabel }
}

// MARK: - ZeratulDaemonClient HTTP Call-Throughs (`/api/plugins`, `/api/commands`, `/api/tbench`, `/api/fenix`)

extension ZeratulDaemonClient {
    func fetchPluginsSnapshot() async -> DaemonPluginsSnapshot? {
        guard let (status, data) = try? await requestJson(method: "GET", path: "/api/plugins", timeoutSec: 2.5),
              status == 200
        else { return nil }
        return try? JSONDecoder().decode(DaemonPluginsSnapshot.self, from: data)
    }

    func fetchCommandsSnapshot(query: String = "") async -> DaemonCommandsSnapshot? {
        let q = query.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? ""
        let path = q.isEmpty ? "/api/commands" : "/api/commands?q=\(q)"
        guard let (status, data) = try? await requestJson(method: "GET", path: path, timeoutSec: 2.5),
              status == 200
        else { return nil }
        return try? JSONDecoder().decode(DaemonCommandsSnapshot.self, from: data)
    }

    func fetchTBenchCatalog(refresh: Bool) async throws -> DaemonTBenchCatalog {
        let path = refresh ? "/api/tbench/workbench/tasks?refresh=1" : "/api/tbench/workbench/tasks"
        let (status, data) = try await requestJson(method: "GET", path: path, timeoutSec: 8)
        guard (200..<300).contains(status) else { throw URLError(.badServerResponse) }
        return try JSONDecoder().decode(DaemonTBenchCatalog.self, from: data)
    }

    func fetchTBenchTelemetry(sessionId: String) async throws -> DaemonTBenchTelemetry {
        let safe = sessionId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? sessionId
        let (status, data) = try await requestJson(method: "GET", path: "/api/tbench/workbench/session/\(safe)", timeoutSec: 5)
        guard (200..<300).contains(status) else { throw URLError(.badServerResponse) }
        return try JSONDecoder().decode(DaemonTBenchTelemetry.self, from: data)
    }

    func prewarmTBench(preset: String, includeVerifier: Bool, wait: Bool) async throws -> DaemonTBenchPrewarmJob {
        let (status, data) = try await requestJson(
            method: "POST",
            path: "/api/tbench/workbench/prewarm",
            body: ["preset": preset, "includeVerifier": includeVerifier, "wait": wait],
            timeoutSec: 15
        )
        guard (200..<300).contains(status) else { throw URLError(.badServerResponse) }
        return try JSONDecoder().decode(DaemonTBenchPrewarmJob.self, from: data)
    }

    func fetchFenixStatus() async -> DaemonFenixStatus? {
        guard let (status, data) = try? await requestJson(method: "GET", path: "/api/fenix/status", timeoutSec: 3),
              status == 200
        else { return nil }
        return try? JSONDecoder().decode(DaemonFenixStatus.self, from: data)
    }

    func postFenixCommand(_ command: String) async -> DaemonFenixCommandReply? {
        guard let (status, data) = try? await requestJson(
            method: "POST",
            path: "/api/fenix/command",
            body: ["command": command],
            timeoutSec: 6
        ), status == 200 else { return nil }
        return try? JSONDecoder().decode(DaemonFenixCommandReply.self, from: data)
    }
}

// MARK: - Thin Engine Hooks (Daemon-Synced Overlays + Coax Jarvis Passthrough)

extension PureGpuDesktopEngine {
    static let fenixDemoChips: [(label: String, command: String)] = [
        ("Status", "status"),
        ("Recent commits", "commits 6"),
        ("CoW demo", "cow demo"),
        ("Diff", "diff")
    ]

    func isPluginEnabled(_ id: String) -> Bool {
        !pluginRegistry.bareModelMode && pluginRegistry.enabledIds.contains(id)
    }

    func syncDaemonOverlaysAsync() {
        Task { @MainActor [weak self] in
            guard let self else { return }
            if let snap = await self.daemonClient.fetchPluginsSnapshot() {
                self.pluginRegistry.applySnapshot(snap)
            }
            if let cmds = await self.daemonClient.fetchCommandsSnapshot() {
                self.slashMenu.applySnapshot(cmds)
            }
            if let fx = await self.daemonClient.fetchFenixStatus() {
                self.fenixSandbox.summary = fx
            }
            self.onNeedsRedraw?()
        }
    }

    func syncPluginsFromDaemonAsync() {
        syncDaemonOverlaysAsync()
    }

    func togglePluginsControlCenter() {
        if pluginRegistry.isControlCenterOpen { closePluginsControlCenter() } else { openPluginsControlCenter() }
    }

    func computePluginsControlCenterModalRect(vw: Float, vh: Float) -> SIMD4<Float> {
        let modalW = min(660, vw - 48)
        let modalH = min(520, vh - 80)
        return SIMD4<Float>(floor((vw - modalW) * 0.5), floor((vh - modalH) * 0.5), modalW, modalH)
    }

    func reconcileUiAfterPluginChange() {
        if !isPluginEnabled(DesktopPluginId.tbench) { tbenchWorkbench.close() }
        if !isPluginEnabled(DesktopPluginId.files) {
            zeronSuite.diffOpen = false
            minimalChatSidebar.activeTab = .threads
        }
        if !isPluginEnabled(DesktopPluginId.split) { zeronSuite.splitEnabled = false }
        updateSlashMenuForComposerText()
        onNeedsRedraw?()
    }

    func openPluginsControlCenter() {
        tbenchWorkbench.close()
        slashMenu.close()
        minimalChat.zeronAddMenuOpen = false
        minimalChat.zeronModelMenuOpen = false
        minimalChat.zeronContextHoverOpen = false
        minimalChat.zeronRepoMenuOpen = false
        pluginRegistry.isControlCenterOpen = true
        pluginRegistry.controlCenterScrollY = 0
        syncDaemonOverlaysAsync()
    }

    func closePluginsControlCenter() {
        pluginRegistry.isControlCenterOpen = false
        pluginRegistry.controlCenterRect = .zero
    }

    func toggleDesktopPlugin(id: String) {
        let next = !isPluginEnabled(id)
        pluginRegistry.setEnabled(id, enabled: next)
        reconcileUiAfterPluginChange()
        Task { @MainActor [weak self] in
            await self?.daemonClient.postPluginToggle(pluginId: id, enabled: next)
            self?.syncDaemonOverlaysAsync()
        }
    }

    func disableAllDesktopPlugins() {
        pluginRegistry.disableAll()
        reconcileUiAfterPluginChange()
        Task { @MainActor [weak self] in
            await self?.daemonClient.postPluginsDisableAll()
            self?.syncDaemonOverlaysAsync()
        }
    }

    func resetDesktopPluginsToDefaults() {
        pluginRegistry.resetDefaults()
        reconcileUiAfterPluginChange()
        Task { @MainActor [weak self] in
            await self?.daemonClient.postPluginsResetDefaults()
            self?.syncDaemonOverlaysAsync()
        }
    }

    func updateSlashMenuForComposerText() {
        slashMenu.update(
            composerText: composerText,
            enabledIds: pluginRegistry.enabledIds,
            bareModelMode: pluginRegistry.bareModelMode
        )
    }

    func computeSlashPopoverHeight(vh: Float) -> Float {
        let rows = min(max(slashMenu.filteredCommands.count, 1), 8)
        return min(34.0 + Float(rows) * 34.0 + 16.0, max(180.0, vh * 0.48))
    }

    func applySlashCommandSelection(at index: Int, fillOnly: Bool) -> (nextText: String?, submitted: Bool) {
        guard index >= 0 && index < slashMenu.filteredCommands.count else { return (nil, false) }
        let cmd = slashMenu.filteredCommands[index]
        slashMenu.close()
        if fillOnly || cmd.insertsWithSpace {
            let filled = "\(cmd.label) "
            composerText = filled
            return (filled, false)
        }
        composerText = ""
        dispatchDaemonCommandAction(cmd.action, args: "")
        return ("", true)
    }

    func tryHandleDesktopSlashCommand(_ trimmed: String) -> Bool {
        guard trimmed.hasPrefix("/") else { return false }
        let clean = String(trimmed.dropFirst())
        let parts = clean.split(separator: " ", maxSplits: 1).map(String.init)
        let id = (parts.first ?? "").lowercased()
        let args = parts.count > 1 ? parts[1] : ""
        guard let cmd = slashMenu.allCommands.first(where: { $0.id == id }) else { return false }
        if let owner = cmd.ownerPluginId, !isPluginEnabled(owner) { return false }
        if cmd.action == "submit_prompt" { return false }
        dispatchDaemonCommandAction(cmd.action, args: args)
        return true
    }

    private func dispatchDaemonCommandAction(_ action: String, args: String) {
        switch action {
        case "open_plugins": openPluginsControlCenter()
        case "quit_app": NSApp.terminate(nil)
        case "open_tbench": openTBenchWorkbenchPicker(query: args)
        case "open_model_picker": minimalChat.zeronModelMenuOpen = true
        case "toggle_diff": zeronSuite.diffOpen.toggle()
        case "toggle_split": zeronSuite.splitEnabled.toggle()
        case "toggle_files": minimalChatSidebar.activeTab = (minimalChatSidebar.activeTab == .files ? .threads : .files)
        case "open_settings": sidebarErgo.settingsOpen = true
        case "new_session": startNewLiveMinimalChatSession()
        case "open_command_palette": openCommandPalette(query: "")
        case "fenix_command": _ = tryHandleFenixSandboxCommand(args.isEmpty ? "status" : args)
        default: break
        }
    }

    func tryHandleFenixSandboxCommand(_ command: String) -> Bool {
        let trimmed = command.trimmingCharacters(in: .whitespacesAndNewlines)
        let l = trimmed.lowercased()
        guard l == "fenix" || l == "status" || l.hasPrefix("commits") || l == "cow demo" || l == "diff" || l == "reset" || l == "reset repo" else {
            return false
        }
        Task { @MainActor [weak self] in
            guard let self else { return }
            if let res = await self.daemonClient.postFenixCommand(trimmed) {
                self.applyFenixCommandReply(res)
            }
        }
        return true
    }

    func applyFenixCommandReply(_ res: DaemonFenixCommandReply) {
        fenixSandbox.summary = res.status
        fenixSandbox.lastDiffSummary = res.reply
        if !res.suggestion.isEmpty { composerSuggestion = res.suggestion }
        let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
        zeratulItems.append(ZeratulTranscriptItem(
            id: "fx_u_\(nowMs)_\(zeratulItems.count)", kind: .user, title: "You", text: res.command
        ))
        zeratulItems.append(ZeratulTranscriptItem(
            id: "fx_a_\(nowMs)_\(zeratulItems.count)", kind: res.diffAdded > 0 ? .diff : .assistant,
            title: "Fenix", text: res.patch.isEmpty ? res.reply : "\(res.reply)\n\n```diff\n\(res.patch)\n```",
            diffAdded: res.diffAdded, diffRemoved: res.diffRemoved
        ))
        fenixPendingContextForDaemon.append((user: res.command, assistant: res.reply))
        onNeedsRedraw?()
    }

    func buildDaemonWirePrompt(forUserPrompt userPrompt: String) -> String {
        guard !fenixPendingContextForDaemon.isEmpty else { return userPrompt }
        let ctx = fenixPendingContextForDaemon.suffix(4).map { "User: \($0.user)\nFenix: \($0.assistant)" }.joined(separator: "\n")
        return "Active Fenix Repo Sandbox: \(fenixSandbox.summary.repo) @ \(fenixSandbox.summary.shortSha)\n\(ctx)\nUser request: \(userPrompt)"
    }

    // Thin Coax JARVIS C11 passthrough (`runtime/local/ui/ui-cmd-policy.coax` via `zeratul-workbench-3d.coax`)
    func bootstrapDesktopJarvis() {
        cui3d_bridge_jarvis_reset(true)
    }

    func activeDesktopJarvisAccentColor(base: SIMD4<Float>) -> SIMD4<Float> {
        let snap = cui3d_bridge_jarvis_snapshot()
        guard snap.jarvis_enabled != 0 && snap.accent_code != 0 else { return base }
        return SIMD4<Float>(snap.accent_r, snap.accent_g, snap.accent_b, 1.0)
    }

    func resetDesktopJarvisAccentToDefault() {
        let snap = cui3d_bridge_jarvis_snapshot()
        guard snap.jarvis_enabled != 0 && snap.accent_code != 0 else { return }
        var op = cui3d_jarvis_op_t()
        op.op = 1; op.key_id = 3; op.value_code = 0
        _ = withUnsafePointer(to: &op) { cui3d_bridge_jarvis_apply_ops($0, 1, false) }
    }

    func renderPluginsControlCenterModal(
        vw: Float, vh: Float, fadeA: Float = 1.0, fullClip: SIMD4<Float>? = nil,
        pushSlab: (Float, Float, Float, Float, SIMD4<Float>, SIMD4<Float>, SIMD4<Float>, Float, Float, Float, Float, Float, Float, Float, Float) -> Void,
        pushText: (String, Float, Float, Cui3dGlyphAtlas.Style, SIMD4<Float>, SIMD4<Float>, Float) -> Void,
        registerHit: (HitTarget, Float, Float, Float, Float, NSAccessibility.Role, String) -> Void
    ) {
        let fullClip = fullClip ?? SIMD4<Float>(0, 0, vw, vh)
        let modalW = min(660, vw - 48)
        let modalH = min(520, vh - 80)
        let mx = floor((vw - modalW) * 0.5)
        let my = floor((vh - modalH) * 0.5)
        pluginRegistry.controlCenterRect = CGRect(x: CGFloat(mx), y: CGFloat(my), width: CGFloat(modalW), height: CGFloat(modalH))
        pushSlab(0, 0, vw, vh, fullClip, SIMD4<Float>(0, 0, 0, 0.56 * fadeA), .zero, 0, 0, 0, 6, 0, 0, 0, 0)
        pushSlab(mx, my, modalW, modalH, fullClip, ZeronDark.withAlpha(ZeronDark.menuSolid, fadeA), ZeronDark.withAlpha(ZeronDark.borderStrong, fadeA), 10, 26, 0, 12, 1.0, 0, 0.94, 0)
        pushText("Plugins Control Center", mx + 20, my + 28, .sansBold, ZeronDark.withAlpha(ZeronDark.textPrimary, fadeA), fullClip, 0)
        registerHit(.pluginsModalClose, mx + modalW - 36, my + 12, 24, 24, .button, "Close Plugins")
        let rows = pluginRegistry.filteredPlugins
        let listTop = my + 78
        let listH = modalH - 120
        let rowH: Float = 52
        pluginRegistry.controlCenterMaxScrollY = max(0, Float(rows.count) * rowH - listH)
        let clip = SIMD4<Float>(mx + 12, listTop, mx + modalW - 12, listTop + listH)
        for (i, p) in rows.enumerated() {
            let ry = listTop + Float(i) * rowH - pluginRegistry.controlCenterScrollY
            if ry + rowH < listTop || ry > listTop + listH { continue }
            pushSlab(mx + 16, ry + 2, modalW - 32, rowH - 6, clip, ZeronDark.withAlpha(p.enabled ? ZeronDark.selectedWash : ZeronDark.surfaceBase, fadeA), ZeronDark.withAlpha(p.enabled ? ZeronDark.accent : ZeronDark.border, fadeA), 6, 0, 0, 12, 0, 0, 0.7, 0)
            pushText(p.title, mx + 28, ry + 21, .sansBold, ZeronDark.withAlpha(ZeronDark.textPrimary, fadeA), clip, 0)
            pushText(p.description, mx + 28, ry + 38, .sansSmall, ZeronDark.withAlpha(ZeronDark.textSecondary, fadeA), clip, 0)
            pushText(p.enabled ? "ON" : "OFF", mx + modalW - 58, ry + 28, .monoStat, ZeronDark.withAlpha(p.enabled ? ZeronDark.success : ZeronDark.textTertiary, fadeA), clip, 0)
            registerHit(.pluginToggleRow(p.pluginId), mx + 16, ry + 2, modalW - 32, rowH - 6, .button, "Toggle \(p.title)")
        }
        registerHit(.pluginsDisableAll, mx + 16, my + modalH - 34, 108, 24, .button, "Bare Model Mode")
        registerHit(.pluginsResetDefaults, mx + 132, my + modalH - 34, 108, 24, .button, "Reset Defaults")
    }

    func renderZeronSlashCommandPreviewPopover(
        colX: Float, colW: Float, anchorBottomY: Float, vh: Float, fadeA: Float, fullClip: SIMD4<Float>,
        pushSlab: (Float, Float, Float, Float, SIMD4<Float>, SIMD4<Float>, SIMD4<Float>, Float, Float, Float, Float, Float, Float, Float, Float) -> Void,
        pushText: (String, Float, Float, Cui3dGlyphAtlas.Style, SIMD4<Float>, SIMD4<Float>, Float) -> Void,
        registerHit: (HitTarget, Float, Float, Float, Float, NSAccessibility.Role, String) -> Void
    ) {
        let cmds = slashMenu.filteredCommands
        guard !cmds.isEmpty else { return }
        let popH = computeSlashPopoverHeight(vh: vh)
        let popY = max(Self.windowDragBarHeightPt + 8, anchorBottomY - popH)
        slashMenu.popoverRect = CGRect(x: CGFloat(colX), y: CGFloat(popY), width: CGFloat(colW), height: CGFloat(popH))
        minimalChat.zeronActivePopoverRect = slashMenu.popoverRect
        pushSlab(colX, popY, colW, popH, fullClip, ZeronDark.withAlpha(ZeronDark.menuSolid, fadeA), ZeronDark.withAlpha(ZeronDark.borderStrong, fadeA), 10, 22, 0, 12, 1.0, 0, 0.92, 0)
        pushText("Commands", colX + 14, popY + 22, .sansBold, ZeronDark.withAlpha(ZeronDark.textPrimary, fadeA), fullClip, 0)
        let rowH: Float = 34
        for (i, c) in cmds.prefix(8).enumerated() {
            let ry = popY + 34 + Float(i) * rowH
            let sel = i == slashMenu.selectedIndex
            if sel {
                pushSlab(colX + 8, ry + 1, colW - 16, rowH - 2, fullClip, ZeronDark.withAlpha(ZeronDark.selectedWash, fadeA), ZeronDark.withAlpha(ZeronDark.accent, fadeA), 6, 0, 0, 12, 0, 0, 0.7, 0)
            }
            pushText(c.label, colX + 16, ry + 21, .monoBold, ZeronDark.withAlpha(ZeronDark.textPrimary, fadeA), fullClip, 0)
            pushText(c.description, colX + 116, ry + 21, .sansSmall, ZeronDark.withAlpha(ZeronDark.textSecondary, fadeA), SIMD4<Float>(colX + 110, ry, colX + colW - 12, ry + rowH), 0)
            registerHit(.zeronSlashCommandRow(i), colX + 8, ry + 1, colW - 16, rowH - 2, .button, c.label)
        }
    }
}
