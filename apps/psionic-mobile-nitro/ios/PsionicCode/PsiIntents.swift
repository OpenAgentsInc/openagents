import AppIntents
import CoreSpotlight
import Foundation
import PsiPlatform
import UniformTypeIdentifiers

// MARK: - Shared App Group Catalog Store

nonisolated enum PsiIntentCatalogStore {
  static let appGroupId = "group.com.openagents.psioniccode"
  static let catalogKey = "psi.intents.catalog"
  static let agentsSnapshotKey = "psi.widget.agents"
  static let indexedSessionIdsKey = "psi.intents.indexedSessionIds"

  struct AgentCounts: Sendable {
    let needsInput: Int
    let active: Int
    let settled: Int
    let topNeedsInputTitle: String?
  }

  static func loadSessions() -> [PsiSessionEntity] {
    guard
      let defaults = UserDefaults(suiteName: appGroupId),
      let raw = defaults.string(forKey: catalogKey),
      let data = raw.data(using: .utf8),
      let json = try? JSONSerialization.jsonObject(with: data)
    else {
      return []
    }

    let rawItems: [[String: Any]]
    if let list = json as? [[String: Any]] {
      rawItems = list
    } else if let dict = json as? [String: Any] {
      if let sessions = dict["sessions"] as? [[String: Any]] {
        rawItems = sessions
      } else if let threads = dict["threads"] as? [[String: Any]] {
        rawItems = threads
      } else {
        rawItems = []
      }
    } else {
      rawItems = []
    }

    return rawItems.compactMap { item in
      let id =
        (item["id"] as? String)
        ?? (item["sessionId"] as? String)
        ?? (item["threadId"] as? String)
        ?? ""
      guard !id.isEmpty else { return nil }

      let title =
        (item["title"] as? String)
        ?? (item["name"] as? String)
        ?? "Untitled Session"
      let hostName =
        (item["hostName"] as? String)
        ?? (item["host"] as? String)
        ?? (item["environmentName"] as? String)
        ?? "host"
      let projectName =
        (item["projectName"] as? String)
        ?? (item["project"] as? String)
        ?? ""
      let status =
        (item["status"] as? String)
        ?? (item["phase"] as? String)
        ?? (item["shelf"] as? String)
        ?? "active"
      let updatedAtMs =
        (item["updatedAtMs"] as? NSNumber)?.doubleValue
        ?? (item["updatedAt"] as? NSNumber)?.doubleValue
        ?? 0

      return PsiSessionEntity(
        id: id,
        title: title,
        hostName: hostName,
        projectName: projectName,
        status: status,
        updatedAtMs: updatedAtMs
      )
    }
  }

  static func loadAgentCounts() -> AgentCounts {
    guard let defaults = UserDefaults(suiteName: appGroupId) else {
      return AgentCounts(needsInput: 0, active: 0, settled: 0, topNeedsInputTitle: nil)
    }

    if let raw = defaults.string(forKey: agentsSnapshotKey),
      let data = raw.data(using: .utf8),
      let dict = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
    {
      let waiting =
        (dict["waitingCount"] as? NSNumber)?.intValue
        ?? (dict["needsInputCount"] as? NSNumber)?.intValue
        ?? (dict["needsInput"] as? NSNumber)?.intValue
        ?? (dict["waiting"] as? NSNumber)?.intValue
        ?? 0
      let active =
        (dict["activeCount"] as? NSNumber)?.intValue
        ?? (dict["active"] as? NSNumber)?.intValue
        ?? (dict["running"] as? NSNumber)?.intValue
        ?? 0
      let settled =
        (dict["settledCount"] as? NSNumber)?.intValue
        ?? (dict["settled"] as? NSNumber)?.intValue
        ?? (dict["completed"] as? NSNumber)?.intValue
        ?? 0

      var topTitle: String?
      if let top = dict["topSession"] as? [String: Any],
        let title = top["title"] as? String,
        !title.isEmpty
      {
        topTitle = title
      }
      return AgentCounts(
        needsInput: waiting,
        active: active,
        settled: settled,
        topNeedsInputTitle: topTitle
      )
    }

    // Fallback: derive counts from the indexed session catalog if widget snapshot is absent.
    let sessions = loadSessions()
    var needsInput = 0
    var active = 0
    var settled = 0
    var topNeedsInput: String?

    for session in sessions {
      switch session.status.lowercased() {
      case "needs_input", "waiting", "approval":
        needsInput += 1
        if topNeedsInput == nil { topNeedsInput = session.title }
      case "settled", "done", "completed":
        settled += 1
      default:
        active += 1
      }
    }

    return AgentCounts(
      needsInput: needsInput,
      active: active,
      settled: settled,
      topNeedsInputTitle: topNeedsInput
    )
  }
}

// MARK: - CoreSpotlight Indexed AppEntity

nonisolated struct PsiSessionEntity: AppEntity, IndexedEntity, Hashable, Sendable {
  static let typeDisplayRepresentation: TypeDisplayRepresentation = TypeDisplayRepresentation(
    name: "Coding Session"
  )
  static let defaultQuery = PsiSessionEntityQuery()

  let id: String
  let title: String
  let hostName: String
  let projectName: String
  let status: String
  let updatedAtMs: Double

  var displayRepresentation: DisplayRepresentation {
    var subtitleParts: [String] = []
    if !hostName.isEmpty { subtitleParts.append(hostName) }
    if !projectName.isEmpty { subtitleParts.append(projectName) }
    if !status.isEmpty { subtitleParts.append(status.replacingOccurrences(of: "_", with: " ")) }
    let subtitle = subtitleParts.joined(separator: " • ")

    return DisplayRepresentation(
      title: LocalizedStringResource(stringLiteral: title),
      subtitle: subtitle.isEmpty ? nil : LocalizedStringResource(stringLiteral: subtitle),
      image: DisplayRepresentation.Image(systemName: "terminal.fill")
    )
  }

  var attributeSet: CSSearchableItemAttributeSet {
    let attributes = CSSearchableItemAttributeSet(contentType: .text)
    attributes.title = title
    attributes.displayName = title
    var descriptionParts: [String] = []
    if !hostName.isEmpty { descriptionParts.append("Host: \(hostName)") }
    if !projectName.isEmpty { descriptionParts.append("Project: \(projectName)") }
    if !status.isEmpty { descriptionParts.append("Status: \(status)") }
    attributes.contentDescription = descriptionParts.joined(separator: " • ")
    attributes.keywords = [title, hostName, projectName, status, "Psionic Code", "agent"]
      .filter { !$0.isEmpty }
    if updatedAtMs > 0 {
      attributes.contentModificationDate = Date(timeIntervalSince1970: updatedAtMs / 1000.0)
    }
    return attributes
  }
}

nonisolated struct PsiSessionEntityQuery: EntityQuery, EntityStringQuery {
  func entities(for identifiers: [String]) async throws -> [PsiSessionEntity] {
    let idSet = Set(identifiers)
    return PsiIntentCatalogStore.loadSessions().filter { idSet.contains($0.id) }
  }

  func entities(matching string: String) async throws -> [PsiSessionEntity] {
    let needle = string.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    let all = PsiIntentCatalogStore.loadSessions()
    guard !needle.isEmpty else { return Array(all.prefix(12)) }
    return all.filter { session in
      session.title.lowercased().contains(needle)
        || session.hostName.lowercased().contains(needle)
        || session.projectName.lowercased().contains(needle)
        || session.status.lowercased().contains(needle)
    }
  }

  func suggestedEntities() async throws -> [PsiSessionEntity] {
    Array(PsiIntentCatalogStore.loadSessions().prefix(12))
  }
}

// MARK: - App Intents

struct CheckAgentsIntent: AppIntent {
  static let title: LocalizedStringResource = "Check My Agents"
  static let description = IntentDescription(
    "Check how many Psionic Code agents need input, are active, or have settled."
  )
  static let openAppWhenRun: Bool = false

  func perform() async throws -> some IntentResult & ProvidesDialog {
    let counts = PsiIntentCatalogStore.loadAgentCounts()
    let total = counts.needsInput + counts.active + counts.settled

    if total == 0 {
      return .result(
        dialog: "You have no active Psionic Code agents right now."
      )
    }

    var summary =
      "\(counts.needsInput) needing input, \(counts.active) active, and \(counts.settled) settled in Psionic Code."
    if counts.needsInput > 0, let topTitle = counts.topNeedsInputTitle {
      summary += " Top waiting session: \(topTitle)."
    }

    return .result(dialog: IntentDialog(stringLiteral: summary))
  }
}

struct OpenThreadIntent: AppIntent {
  static let title: LocalizedStringResource = "Open Coding Session"
  static let description = IntentDescription(
    "Open a Psionic Code coding session thread."
  )
  static let openAppWhenRun: Bool = true

  @Parameter(title: "Session")
  var session: PsiSessionEntity

  func perform() async throws -> some IntentResult & ProvidesDialog {
    let encodedId =
      session.id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? session.id
    if let url = URL(string: "psionic://session/\(encodedId)") {
      PsiAppEvents.shared.open(url)
    }
    return .result(dialog: "Opening \(session.title) in Psionic Code.")
  }
}

struct StartNewThreadIntent: AppIntent {
  static let title: LocalizedStringResource = "Start New Coding Session"
  static let description = IntentDescription(
    "Start a new Psionic Code agent thread with an optional prompt."
  )
  static let openAppWhenRun: Bool = true

  @Parameter(title: "Prompt")
  var prompt: String?

  func perform() async throws -> some IntentResult & ProvidesDialog {
    var components = URLComponents()
    components.scheme = "psionic"
    components.host = "new"

    let trimmed = prompt?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    if !trimmed.isEmpty {
      components.queryItems = [URLQueryItem(name: "prompt", value: trimmed)]
    }

    if let url = components.url {
      PsiAppEvents.shared.open(url)
    }

    if trimmed.isEmpty {
      return .result(dialog: "Starting a new thread in Psionic Code.")
    }
    return .result(dialog: "Starting a new Psionic Code thread with your prompt.")
  }
}

struct StartVoicePromptIntent: AppIntent {
  static let title: LocalizedStringResource = "Start Voice Prompt"
  static let description = IntentDescription(
    "Open Psionic Code and start a voice prompt for your coding agent."
  )
  static let openAppWhenRun: Bool = true

  func perform() async throws -> some IntentResult & ProvidesDialog {
    if let url = URL(string: "psionic://voice") {
      PsiAppEvents.shared.open(url)
    }
    return .result(dialog: "Starting voice prompt in Psionic Code.")
  }
}

// MARK: - Siri App Shortcuts Provider

struct PsiAppShortcuts: AppShortcutsProvider {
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
      intent: OpenThreadIntent(),
      phrases: [
        "Open a session in \(.applicationName)",
        "Open \(\.$session) in \(.applicationName)",
      ],
      shortTitle: "Open Session",
      systemImageName: "terminal.fill"
    )
    AppShortcut(
      intent: StartNewThreadIntent(),
      phrases: [
        "Start a new thread in \(.applicationName)",
        "Start a new coding session in \(.applicationName)",
      ],
      shortTitle: "New Thread",
      systemImageName: "square.and.pencil"
    )
    AppShortcut(
      intent: StartVoicePromptIntent(),
      phrases: [
        "Start voice prompt in \(.applicationName)",
        "Talk to \(.applicationName)",
      ],
      shortTitle: "Voice Prompt",
      systemImageName: "waveform.circle.fill"
    )
  }
}
