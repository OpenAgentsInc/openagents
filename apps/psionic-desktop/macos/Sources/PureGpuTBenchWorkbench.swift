import Foundation

// MARK: - Chat-Centric Terminal-Bench Workbench Models, Daemon Client & Picker State
//
// Standalone, zero-collision Swift 6 module for Psionic Code Desktop.
// Talks directly to the `psionic-code` daemon's `/api/tbench/workbench/*` routes via
// `extension ZeratulDaemonClient` and manages the `/tbench` / bare `tbench` picker state machine
// so wiring into Minimal Chat requires only a minimal view-layer hook.

enum TBenchWarmStatus: String, Codable, Sendable, Equatable {
    case warm
    case warming
    case cold
    case error

    var shortBadge: String {
        switch self {
        case .warm: return "WARM"
        case .warming: return "WARMING"
        case .cold: return "COLD"
        case .error: return "ERR"
        }
    }
}

struct TBenchWorkbenchGroup: Codable, Sendable, Equatable, Identifiable {
    let id: String
    let title: String
    let shortLabel: String
    let description: String
}

struct TBenchWorkbenchTask: Codable, Sendable, Equatable, Identifiable {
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
    let warmStatus: TBenchWarmStatus
    let envImageWarm: Bool
    let verifierImageWarm: Bool
    let imageSizeLabel: String?
    let taskDirPresent: Bool
    let lastWarmError: String?

    var id: String { slug }

    var isStarterPreset: Bool { starterPresetOrder != nil }

    var warmBadgeText: String {
        if warmStatus == .warm, let sz = imageSizeLabel, !sz.isEmpty {
            return "WARM · \(sz)"
        }
        return warmStatus.shortBadge
    }
}

struct TBenchWorkbenchCatalogSnapshot: Codable, Sendable, Equatable {
    let schema: String
    let generatedAt: String
    let runtimeReady: Bool
    let runtimeEndpoint: String?
    let runtimeError: String?
    let warmCount: Int
    let totalCount: Int
    let starterPresetSlugs: [String]
    let groups: [TBenchWorkbenchGroup]
    let tasks: [TBenchWorkbenchTask]

    static let empty = TBenchWorkbenchCatalogSnapshot(
        schema: "openagents.tbench.workbench-catalog.v1",
        generatedAt: "",
        runtimeReady: false,
        runtimeEndpoint: nil,
        runtimeError: nil,
        warmCount: 0,
        totalCount: 0,
        starterPresetSlugs: [],
        groups: [],
        tasks: []
    )
}

struct TBenchWorkbenchPrewarmTaskState: Codable, Sendable, Equatable, Identifiable {
    let slug: String
    let status: String
    let phase: String?
    let startedAt: String?
    let finishedAt: String?
    let durationMs: Int?
    let error: String?

    var id: String { slug }
}

struct TBenchWorkbenchPrewarmJob: Codable, Sendable, Equatable {
    let schema: String
    let active: Bool
    let jobId: String
    let startedAt: String?
    let finishedAt: String?
    let warmCount: Int
    let totalCount: Int
    let tasks: [TBenchWorkbenchPrewarmTaskState]
}

struct TBenchWorkbenchSessionTelemetry: Codable, Sendable, Equatable {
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

    /// Compact single-line badge for the chat header or composer footer.
    var compactStatusChip: String? {
        guard let slug = activeTaskSlug, !slug.isEmpty, containerState != "idle" else {
            return nil
        }
        var parts: [String] = [slug]
        if criteriaTotal > 0 {
            let verdict = (passed == true) ? "PASS" : (passed == false ? "FAIL" : containerState.uppercased())
            parts.append("\(verdict) \(criteriaPassed)/\(criteriaTotal)")
        } else {
            parts.append(containerState)
        }
        if s2Escalations > 0 {
            parts.append("S2:\(s2Escalations)")
        }
        if gaListCostUsd > 0.00005 {
            parts.append(String(format: "$%.2f", gaListCostUsd))
        } else {
            parts.append("$0.00")
        }
        if let cache = prefixCacheHitPct {
            parts.append(String(format: "cache %.0f%%", cache))
        }
        return parts.joined(separator: " · ")
    }
}

// MARK: - Composer Trigger Detection (`/tbench` and bare `tbench`)

struct TBenchWorkbenchComposerTrigger: Sendable, Equatable {
    let query: String
    let isBareWord: Bool
}

enum TBenchWorkbenchFilterTab: String, Sendable, Equatable, CaseIterable {
    case starter6 = "starter6"
    case nearSolo = "near-solo"
    case contextAndLoops = "context-and-loops"
    case tassadarAndMath = "tassadar-and-math"
    case frontierEscalation = "frontier-escalation"
    case fastSmoke = "fast-smoke"
    case all = "all"

    var label: String {
        switch self {
        case .starter6: return "Starter (6)"
        case .nearSolo: return "Near-Solo"
        case .contextAndLoops: return "Context"
        case .tassadarAndMath: return "Tassadar"
        case .frontierEscalation: return "Frontier"
        case .fastSmoke: return "Smoke (4)"
        case .all: return "All (15)"
        }
    }
}

@MainActor
final class TBenchWorkbenchPickerState {
    var isOpen: Bool = false
    var activeTab: TBenchWorkbenchFilterTab = .starter6
    var searchQuery: String = ""
    var selectedIndex: Int = 0
    var isLoading: Bool = false
    var lastError: String? = nil
    var catalog: TBenchWorkbenchCatalogSnapshot = .empty
    var prewarmJob: TBenchWorkbenchPrewarmJob? = nil
    var sessionTelemetry: TBenchWorkbenchSessionTelemetry? = nil
    var taskBriefExpanded: Bool = true

    static func detectComposerTrigger(_ composerText: String) -> TBenchWorkbenchComposerTrigger? {
        let trimmed = composerText.trimmingCharacters(in: .whitespacesAndNewlines)
        let lower = trimmed.lowercased()
        if lower == "/tbench" || lower == "/bench" {
            return TBenchWorkbenchComposerTrigger(query: "", isBareWord: false)
        }
        if lower == "tbench" {
            return TBenchWorkbenchComposerTrigger(query: "", isBareWord: true)
        }
        if lower.hasPrefix("/tbench ") {
            let q = String(trimmed.dropFirst("/tbench ".count)).trimmingCharacters(in: .whitespaces)
            return TBenchWorkbenchComposerTrigger(query: q, isBareWord: false)
        }
        if lower.hasPrefix("/bench ") {
            let q = String(trimmed.dropFirst("/bench ".count)).trimmingCharacters(in: .whitespaces)
            return TBenchWorkbenchComposerTrigger(query: q, isBareWord: false)
        }
        if lower.hasPrefix("tbench ") {
            let q = String(trimmed.dropFirst("tbench ".count)).trimmingCharacters(in: .whitespaces)
            // Only keep picker open for single-token slug/filter queries, not multi-word prose
            if !q.contains(" ") {
                return TBenchWorkbenchComposerTrigger(query: q, isBareWord: true)
            }
        }
        return nil
    }

    var filteredTasks: [TBenchWorkbenchTask] {
        let base: [TBenchWorkbenchTask]
        switch activeTab {
        case .starter6:
            base = catalog.tasks
                .filter { $0.starterPresetOrder != nil }
                .sorted { ($0.starterPresetOrder ?? 99) < ($1.starterPresetOrder ?? 99) }
        case .all:
            base = catalog.tasks
        case .nearSolo, .contextAndLoops, .tassadarAndMath, .frontierEscalation, .fastSmoke:
            base = catalog.tasks.filter { $0.group == activeTab.rawValue }
        }

        let q = searchQuery.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !q.isEmpty else { return base }
        return base.filter { task in
            task.slug.lowercased().contains(q)
                || task.domain.lowercased().contains(q)
                || task.headline.lowercased().contains(q)
                || task.whatItTeaches.lowercased().contains(q)
        }
    }

    var selectedTask: TBenchWorkbenchTask? {
        let list = filteredTasks
        guard !list.isEmpty else { return nil }
        let idx = min(max(0, selectedIndex), list.count - 1)
        return list[idx]
    }

    func open(query: String = "") {
        isOpen = true
        searchQuery = query
        if !query.isEmpty {
            activeTab = .all
        }
        selectedIndex = 0
    }

    func close() {
        isOpen = false
        searchQuery = ""
        selectedIndex = 0
    }

    func moveSelection(delta: Int) {
        let count = filteredTasks.count
        guard count > 0 else {
            selectedIndex = 0
            return
        }
        selectedIndex = (selectedIndex + delta % count + count) % count
    }

    func selectTab(_ tab: TBenchWorkbenchFilterTab) {
        activeTab = tab
        selectedIndex = 0
    }

    /// Returns the canonical `/tbench <slug>` chat prompt for the highlighted task and closes the picker.
    func confirmSelection() -> String? {
        guard let task = selectedTask else { return nil }
        close()
        return "/tbench \(task.slug)"
    }
}

// MARK: - ZeratulDaemonClient Extension (`/api/tbench/workbench/*`)

extension ZeratulDaemonClient {
    private static let tbenchJsonDecoder = JSONDecoder()

    private func tbenchRequest(
        method: String,
        path: String,
        query: [URLQueryItem]? = nil,
        body: [String: Any]? = nil,
        timeoutSec: TimeInterval = 25
    ) async throws -> (status: Int, data: Data) {
        let reg = try await ensureConnected(allowAutostart: true)
        guard var comps = URLComponents(string: "\(reg.url)\(path)") else {
            throw URLError(.badURL)
        }
        if let query, !query.isEmpty {
            comps.queryItems = query
        }
        guard let url = comps.url else { throw URLError(.badURL) }
        var req = URLRequest(url: url)
        req.httpMethod = method
        req.timeoutInterval = timeoutSec
        req.setValue("Bearer \(reg.token)", forHTTPHeaderField: "Authorization")
        if let body {
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        let (data, resp) = try await URLSession.shared.data(for: req)
        let status = (resp as? HTTPURLResponse)?.statusCode ?? 0
        return (status, data)
    }

    func fetchTBenchWorkbenchCatalog(refresh: Bool = false) async throws -> TBenchWorkbenchCatalogSnapshot {
        let query = refresh ? [URLQueryItem(name: "refresh", value: "1")] : nil
        var (status, data) = try await tbenchRequest(
            method: "GET",
            path: "/api/tbench/workbench/tasks",
            query: query,
            timeoutSec: 12
        )
        // Auto-upgrade stale pre-workbench daemon on 404 (matching ensureStackReady)
        if status == 404 {
            try await restartDaemon()
            (status, data) = try await tbenchRequest(
                method: "GET",
                path: "/api/tbench/workbench/tasks",
                query: query,
                timeoutSec: 12
            )
        }
        guard (200..<300).contains(status) else {
            throw NSError(domain: "TBenchWorkbench", code: status, userInfo: [
                NSLocalizedDescriptionKey: "Failed to fetch Terminal-Bench workbench catalog (HTTP \(status))"
            ])
        }
        return try Self.tbenchJsonDecoder.decode(TBenchWorkbenchCatalogSnapshot.self, from: data)
    }

    func prewarmTBenchWorkbench(
        preset: String? = "starter6",
        slugs: [String]? = nil,
        includeVerifier: Bool = true,
        wait: Bool = false
    ) async throws -> TBenchWorkbenchPrewarmJob {
        var payload: [String: Any] = [
            "includeVerifier": includeVerifier,
            "wait": wait
        ]
        if let slugs, !slugs.isEmpty {
            payload["slugs"] = slugs
        } else if let preset, !preset.isEmpty {
            payload["preset"] = preset
        }
        let (status, data) = try await tbenchRequest(
            method: "POST",
            path: "/api/tbench/workbench/prewarm",
            body: payload,
            timeoutSec: wait ? 600 : 15
        )
        guard (200..<300).contains(status) else {
            throw NSError(domain: "TBenchWorkbench", code: status, userInfo: [
                NSLocalizedDescriptionKey: "Failed to start Terminal-Bench prewarm (HTTP \(status))"
            ])
        }
        return try Self.tbenchJsonDecoder.decode(TBenchWorkbenchPrewarmJob.self, from: data)
    }

    func fetchTBenchPrewarmStatus() async throws -> TBenchWorkbenchPrewarmJob {
        let (status, data) = try await tbenchRequest(
            method: "GET",
            path: "/api/tbench/workbench/prewarm/status",
            timeoutSec: 8
        )
        guard (200..<300).contains(status) else {
            throw NSError(domain: "TBenchWorkbench", code: status, userInfo: [
                NSLocalizedDescriptionKey: "Failed to fetch prewarm status (HTTP \(status))"
            ])
        }
        return try Self.tbenchJsonDecoder.decode(TBenchWorkbenchPrewarmJob.self, from: data)
    }

    func fetchTBenchSessionTelemetry(sessionId: String) async throws -> TBenchWorkbenchSessionTelemetry {
        let encoded = sessionId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? sessionId
        let (status, data) = try await tbenchRequest(
            method: "GET",
            path: "/api/tbench/workbench/session/\(encoded)",
            timeoutSec: 8
        )
        guard (200..<300).contains(status) else {
            throw NSError(domain: "TBenchWorkbench", code: status, userInfo: [
                NSLocalizedDescriptionKey: "Failed to fetch TBench session telemetry (HTTP \(status))"
            ])
        }
        return try Self.tbenchJsonDecoder.decode(TBenchWorkbenchSessionTelemetry.self, from: data)
    }
}
