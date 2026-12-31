import AppIntents
import CoreSpotlight
import Foundation
import UIKit
import UniformTypeIdentifiers
import os

// MARK: - Shared App Group Snapshot Store

nonisolated enum OAIntentSnapshotStore {
  static let appGroupId = "group.com.openagents.app"
  static let siriSnapshotKey = "oa.siri.agentSnapshot"
  static let pendingPromptKey = "oa.siri.pendingPrompt"
  static let indexedEntityIdsKey = "oa.siri.indexedEntityIds"
  static let snapshotDidChangeNotification = Notification.Name(
    "com.openagents.app.siriSnapshotDidChange"
  )

  struct AgentStatusSummary: Sendable {
    let activeCount: Int
    let waitingCount: Int
    let settledCount: Int
    let topWaitingTitle: String?
  }

  static func loadSnapshotDictionary() -> [String: Any]? {
    guard
      let defaults = UserDefaults(suiteName: appGroupId),
      let raw = defaults.string(forKey: siriSnapshotKey),
      let data = raw.data(using: .utf8),
      let dict = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
    else {
      return nil
    }
    return dict
  }

  static func loadAgentSummary() -> AgentStatusSummary {
    guard let dict = loadSnapshotDictionary() else {
      return AgentStatusSummary(activeCount: 0, waitingCount: 0, settledCount: 0, topWaitingTitle: nil)
    }

    let active = (dict["activeCount"] as? NSNumber)?.intValue ?? 0
    let waiting = (dict["waitingCount"] as? NSNumber)?.intValue ?? 0
    let settled = (dict["settledCount"] as? NSNumber)?.intValue ?? 0
    let topWaiting = (dict["topWaitingTitle"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)

    return AgentStatusSummary(
      activeCount: active,
      waitingCount: waiting,
      settledCount: settled,
      topWaitingTitle: (topWaiting?.isEmpty == false) ? topWaiting : nil
    )
  }

  /// Loads pinned agents and recent threads from the shared App Group snapshot for Siri
  /// parameter disambiguation and CoreSpotlight `IndexedEntity` indexing.
  static func loadEntities() -> [OAAgentThreadEntity] {
    guard let dict = loadSnapshotDictionary() else { return [] }

    var results: [OAAgentThreadEntity] = []
    var seenIds = Set<String>()

    let pinnedRaw = (dict["pinnedAgents"] as? [[String: Any]]) ?? []
    let recentRaw = (dict["recentThreads"] as? [[String: Any]]) ?? []

    for raw in pinnedRaw + recentRaw {
      let id = (raw["id"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
      guard !id.isEmpty, seenIds.insert(id).inserted else { continue }

      let kind = (raw["kind"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "thread"
      let title = (raw["title"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "Untitled"
      let agentName = (raw["agentName"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "OpenAgents"
      let hostName = (raw["hostName"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
      let status = (raw["status"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "active"
      let summary = (raw["summary"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
      let isPinned = (raw["isPinned"] as? Bool) ?? (kind == "agent")
      let updatedAtMs = (raw["updatedAtMs"] as? NSNumber)?.doubleValue ?? 0

      results.append(
        OAAgentThreadEntity(
          id: id,
          kind: kind,
          title: title,
          agentName: agentName,
          hostName: hostName,
          status: status,
          summary: summary,
          isPinned: isPinned,
          updatedAtMs: updatedAtMs
        )
      )
    }

    return results
  }

  static func stagePendingPrompt(prompt: String, targetSessionId: String?) {
    guard let defaults = UserDefaults(suiteName: appGroupId) else { return }
    var payload: [String: Any] = [
      "prompt": prompt,
      "createdAtMs": Int64(Date().timeIntervalSince1970 * 1000),
    ]
    if let targetSessionId, !targetSessionId.isEmpty {
      payload["sessionId"] = targetSessionId
    }
    if let data = try? JSONSerialization.data(withJSONObject: payload),
      let json = String(data: data, encoding: .utf8)
    {
      defaults.set(json, forKey: pendingPromptKey)
    }
  }
}

// MARK: - CoreSpotlight Indexed AppEntity (Pinned Agents & Recent Threads)

nonisolated struct OAAgentThreadEntity: AppEntity, IndexedEntity, Hashable, Sendable {
  static let typeDisplayRepresentation = TypeDisplayRepresentation(
    name: "OpenAgents Thread"
  )
  static let defaultQuery = OAAgentThreadEntityQuery()

  let id: String
  let kind: String // "agent" | "thread"
  let title: String
  let agentName: String
  let hostName: String
  let status: String
  let summary: String
  let isPinned: Bool
  let updatedAtMs: Double

  var displayRepresentation: DisplayRepresentation {
    var subtitleParts: [String] = []
    if !agentName.isEmpty && agentName != title { subtitleParts.append(agentName) }
    if !hostName.isEmpty { subtitleParts.append(hostName) }
    if !status.isEmpty { subtitleParts.append(status.replacingOccurrences(of: "_", with: " ")) }
    let subtitle = subtitleParts.joined(separator: " · ")

    return DisplayRepresentation(
      title: LocalizedStringResource(stringLiteral: title),
      subtitle: subtitle.isEmpty ? nil : LocalizedStringResource(stringLiteral: subtitle),
      image: DisplayRepresentation.Image(
        systemName: isPinned ? "pin.fill" : "terminal.fill"
      )
    )
  }

  var attributeSet: CSSearchableItemAttributeSet {
    let attributes = CSSearchableItemAttributeSet(contentType: .text)
    attributes.title = title
    attributes.displayName = title
    var descriptionParts: [String] = []
    if !summary.isEmpty { descriptionParts.append(summary) }
    if !agentName.isEmpty { descriptionParts.append("Agent: \(agentName)") }
    if !hostName.isEmpty { descriptionParts.append("Host: \(hostName)") }
    if !status.isEmpty { descriptionParts.append("Status: \(status)") }
    attributes.contentDescription = descriptionParts.joined(separator: " · ")
    attributes.keywords = [
      title,
      agentName,
      hostName,
      status,
      isPinned ? "pinned" : "recent",
      "OpenAgents",
      "agent",
    ].filter { !$0.isEmpty }
    if updatedAtMs > 0 {
      attributes.contentModificationDate = Date(timeIntervalSince1970: updatedAtMs / 1000.0)
    }
    return attributes
  }
}

nonisolated struct OAAgentThreadEntityQuery: EntityQuery, EntityStringQuery {
  func entities(for identifiers: [String]) async throws -> [OAAgentThreadEntity] {
    let idSet = Set(identifiers)
    return OAIntentSnapshotStore.loadEntities().filter { idSet.contains($0.id) }
  }

  func entities(matching string: String) async throws -> [OAAgentThreadEntity] {
    let needle = string.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    let all = OAIntentSnapshotStore.loadEntities()
    guard !needle.isEmpty else { return Array(all.prefix(16)) }
    return all.filter { entity in
      entity.title.lowercased().contains(needle)
        || entity.agentName.lowercased().contains(needle)
        || entity.hostName.lowercased().contains(needle)
        || entity.summary.lowercased().contains(needle)
        || entity.status.lowercased().contains(needle)
    }
  }

  func suggestedEntities() async throws -> [OAAgentThreadEntity] {
    Array(OAIntentSnapshotStore.loadEntities().prefix(16))
  }
}

// MARK: - Siri App Intents

/// Reads the shared App Group summary without launching the full OpenAgents UI.
struct CheckAgentsIntent: AppIntent {
  static let title: LocalizedStringResource = "Check My Agents"
  static let description = IntentDescription(
    "Check how many OpenAgents threads are running, waiting for approval, or settled."
  )
  static let openAppWhenRun: Bool = false

  func perform() async throws -> some IntentResult & ProvidesDialog {
    let summary = OAIntentSnapshotStore.loadAgentSummary()
    let total = summary.activeCount + summary.waitingCount + summary.settledCount

    if total == 0 {
      return .result(dialog: "You have no active agents in OpenAgents right now.")
    }

    var text =
      "\(summary.activeCount) active, \(summary.waitingCount) waiting for approval, and \(summary.settledCount) settled in OpenAgents."
    if summary.waitingCount > 0, let top = summary.topWaitingTitle {
      text += " Next approval: \(top)."
    }

    return .result(dialog: IntentDialog(stringLiteral: text))
  }
}

/// Sends a prompt directly to OpenAgents (optionally targeting a pinned agent or recent thread).
struct AskOpenAgentsIntent: AppIntent {
  static let title: LocalizedStringResource = "Ask OpenAgents"
  static let description = IntentDescription(
    "Send a prompt to an OpenAgents coding agent."
  )
  static let openAppWhenRun: Bool = true

  @Parameter(title: "Prompt")
  var prompt: String

  @Parameter(title: "Agent or Thread")
  var target: OAAgentThreadEntity?

  @MainActor
  func perform() async throws -> some IntentResult & ProvidesDialog {
    let trimmed = prompt.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else {
      return .result(dialog: "What would you like to ask OpenAgents?")
    }

    OAIntentSnapshotStore.stagePendingPrompt(prompt: trimmed, targetSessionId: target?.id)

    var components = URLComponents()
    components.scheme = "openagents"
    if let target {
      let encodedId = target.id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? target.id
      components.host = "session"
      components.path = "/\(encodedId)"
    } else {
      components.host = "ask"
    }
    components.queryItems = [URLQueryItem(name: "prompt", value: trimmed)]

    if let url = components.url {
      await UIApplication.shared.open(url)
    }

    if let target {
      return .result(dialog: "Sending your prompt to \(target.title) in OpenAgents.")
    }
    return .result(dialog: "Asking OpenAgents.")
  }
}

/// Opens a Spotlight-indexed or Siri-selected OpenAgents thread.
struct OpenThreadIntent: AppIntent {
  static let title: LocalizedStringResource = "Open Agent Thread"
  static let description = IntentDescription(
    "Open a pinned agent or recent thread in OpenAgents."
  )
  static let openAppWhenRun: Bool = true

  @Parameter(title: "Thread")
  var thread: OAAgentThreadEntity

  @MainActor
  func perform() async throws -> some IntentResult & ProvidesDialog {
    let encodedId = thread.id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? thread.id
    if let url = URL(string: "openagents://session/\(encodedId)") {
      await UIApplication.shared.open(url)
    }
    return .result(dialog: "Opening \(thread.title) in OpenAgents.")
  }
}

// MARK: - App Shortcuts Provider

struct OAAppShortcuts: AppShortcutsProvider {
  static var shortcutTileColor: ShortcutTileColor { .teal }

  static var appShortcuts: [AppShortcut] {
    AppShortcut(
      intent: CheckAgentsIntent(),
      phrases: [
        "Check my agents in \(.applicationName)",
        "Check agent status in \(.applicationName)",
      ],
      shortTitle: "Check Agents",
      systemImageName: "bolt.circle.fill"
    )
    AppShortcut(
      intent: AskOpenAgentsIntent(),
      phrases: [
        "Ask \(.applicationName)",
        "Send a prompt in \(.applicationName)",
      ],
      shortTitle: "Ask OpenAgents",
      systemImageName: "bubble.left.and.text.bubble.right.fill"
    )
    AppShortcut(
      intent: OpenThreadIntent(),
      phrases: [
        "Open \(\.$thread) in \(.applicationName)",
      ],
      shortTitle: "Open Thread",
      systemImageName: "terminal.fill"
    )
  }
}

// MARK: - CoreSpotlight Indexer & Shortcut Sync

final class OASpotlightIndexer {
  static let shared = OASpotlightIndexer()

  nonisolated private static let logger = Logger(
    subsystem: "com.openagents.app",
    category: "OASpotlightIndexer"
  )

  private var observerToken: (any NSObjectProtocol)?
  private var indexingTask: Task<Void, Never>?

  private init() {}

  func install() {
    guard observerToken == nil else { return }
    observerToken = NotificationCenter.default.addObserver(
      forName: OAIntentSnapshotStore.snapshotDidChangeNotification,
      object: nil,
      queue: .main
    ) { [weak self] _ in
      self?.syncNow()
    }
    syncNow()
  }

  func uninstall() {
    if let token = observerToken {
      NotificationCenter.default.removeObserver(token)
      observerToken = nil
    }
    indexingTask?.cancel()
    indexingTask = nil
  }

  func syncNow() {
    OAAppShortcuts.updateAppShortcutParameters()
    indexingTask?.cancel()
    indexingTask = Task.detached(priority: .utility) {
      await Self.reindexEntitiesInSpotlight()
    }
  }

  nonisolated private static func reindexEntitiesInSpotlight() async {
    let entities = OAIntentSnapshotStore.loadEntities()
    let currentIds = Set(entities.map(\.id))

    let defaults = UserDefaults(suiteName: OAIntentSnapshotStore.appGroupId)
    let previousIds = Set(
      defaults?.stringArray(forKey: OAIntentSnapshotStore.indexedEntityIdsKey) ?? []
    )
    let removedIds = Array(previousIds.subtracting(currentIds))

    let index = CSSearchableIndex.default()
    do {
      if !removedIds.isEmpty {
        try await index.deleteAppEntities(
          identifiedBy: removedIds,
          ofType: OAAgentThreadEntity.self
        )
      }
      if !entities.isEmpty {
        try await index.indexAppEntities(entities)
      }
      defaults?.set(Array(currentIds), forKey: OAIntentSnapshotStore.indexedEntityIdsKey)
    } catch {
      logger.error(
        "CoreSpotlight indexing failed: \(error.localizedDescription, privacy: .public)"
      )
    }
  }
}
