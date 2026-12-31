#if canImport(ActivityKit)
internal import ActivityKit
#endif
internal import Foundation
internal import NitroModules
#if canImport(WidgetKit)
internal import WidgetKit
#endif

/// Shared App Group container (`group.com.openagents.app`) used across the host app,
/// Share Extension, Live Activities / Widgets Extension, and Siri App Intents.
private enum OAExtensionsAppGroup {
  static let suiteName = "group.com.openagents.app"
  static let stagedShareKey = "oa.incomingShare.staged"
  static let queuedShareKey = "oa.incomingShare.queue"
  static let payloadsShareKey = "oa.incomingShare.payloads"
  static let liveTurnLatestKey = "oa.liveTurn.latest"
  static let siriSnapshotKey = "oa.siri.agentSnapshot"
  static let siriSnapshotChangedNotification = Notification.Name(
    "com.openagents.app.siriSnapshotDidChange"
  )

  static func defaults() -> UserDefaults? {
    UserDefaults(suiteName: suiteName)
  }
}

private struct ParsedLiveTurnPayload {
  let sessionId: String
  let agentName: String
  let hostName: String
  let title: String
  let phase: String
  let toolStep: String
  let progress: Double
  let pendingApprovals: Int
  let startedAt: Date
  let updatedAt: Date

  static func parse(from json: String) -> ParsedLiveTurnPayload? {
    guard
      let data = json.data(using: .utf8),
      let dict = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
    else {
      return nil
    }

    let sessionId = (dict["sessionId"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    guard !sessionId.isEmpty else { return nil }

    let agentName = ((dict["agentName"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines))
      .flatMap { $0.isEmpty ? nil : $0 } ?? "OpenAgents"
    let hostName = ((dict["hostName"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines))
      .flatMap { $0.isEmpty ? nil : $0 } ?? "Host"
    let title = ((dict["title"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines))
      .flatMap { $0.isEmpty ? nil : $0 } ?? "Agent Turn"
    let phase = ((dict["phase"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines))
      .flatMap { $0.isEmpty ? nil : $0 } ?? "running"
    let toolStep = ((dict["toolStep"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines))
      .flatMap { $0.isEmpty ? nil : $0 } ?? "Working..."

    let rawProgress = (dict["progress"] as? NSNumber)?.doubleValue ?? 0.0
    let clampedProgress = max(0.0, min(1.0, rawProgress))
    let pendingApprovals = max(0, (dict["pendingApprovals"] as? NSNumber)?.intValue ?? 0)

    let now = Date()
    let startedAtMs = (dict["startedAtMs"] as? NSNumber)?.doubleValue ?? 0
    let updatedAtMs = (dict["updatedAtMs"] as? NSNumber)?.doubleValue ?? 0
    let startedAt = startedAtMs > 0 ? Date(timeIntervalSince1970: startedAtMs / 1000.0) : now
    let updatedAt = updatedAtMs > 0 ? Date(timeIntervalSince1970: updatedAtMs / 1000.0) : now

    return ParsedLiveTurnPayload(
      sessionId: sessionId,
      agentName: agentName,
      hostName: hostName,
      title: title,
      phase: phase,
      toolStep: toolStep,
      progress: clampedProgress,
      pendingApprovals: pendingApprovals,
      startedAt: startedAt,
      updatedAt: updatedAt
    )
  }
}

final class HybridOAExtensions: HybridOAExtensionsSpec {
  private static let lock = NSLock()
  private static var lastSiriSnapshotJson: String?

  static func startOrUpdateLiveTurnActivity(payloadJson: String) throws {
    guard let payload = ParsedLiveTurnPayload.parse(from: payloadJson) else {
      return
    }

    OAExtensionsAppGroup.defaults()?.set(payloadJson, forKey: OAExtensionsAppGroup.liveTurnLatestKey)

    #if canImport(ActivityKit)
    if #available(iOS 16.2, *) {
      guard ActivityAuthorizationInfo().areActivitiesEnabled else { return }

      let state = OpenAgentsLiveActivityAttributes.ContentState(
        phase: payload.phase,
        toolStep: payload.toolStep,
        progress: payload.progress,
        pendingApprovals: payload.pendingApprovals,
        elapsedStartDate: payload.startedAt,
        updatedAt: payload.updatedAt
      )

      let normalizedPhase = payload.phase.lowercased()
      let isTerminal = normalizedPhase == "settled" || normalizedPhase == "done" || normalizedPhase == "error"
      let staleWindow: TimeInterval = isTerminal ? 120 : 1800
      let content = ActivityContent(
        state: state,
        staleDate: Date().addingTimeInterval(staleWindow)
      )

      let existing = Activity<OpenAgentsLiveActivityAttributes>.activities.first(where: {
        $0.attributes.sessionId == payload.sessionId
          && ($0.activityState == .active || $0.activityState == .stale)
      })

      if let activity = existing {
        Task {
          await activity.update(content)
        }
        return
      }

      // Clean up ended activities before starting a new Live Activity.
      for ended in Activity<OpenAgentsLiveActivityAttributes>.activities where ended.activityState == .ended {
        Task {
          await ended.end(nil, dismissalPolicy: .immediate)
        }
      }

      let attributes = OpenAgentsLiveActivityAttributes(
        sessionId: payload.sessionId,
        agentName: payload.agentName,
        hostName: payload.hostName,
        title: payload.title,
        startedAt: payload.startedAt
      )
      _ = try? Activity.request(
        attributes: attributes,
        content: content,
        pushType: nil
      )
    }
    #endif
  }

  static func endLiveTurnActivity(sessionId: String) throws {
    let trimmedId = sessionId.trimmingCharacters(in: .whitespacesAndNewlines)

    if let defaults = OAExtensionsAppGroup.defaults() {
      if trimmedId.isEmpty {
        defaults.removeObject(forKey: OAExtensionsAppGroup.liveTurnLatestKey)
      } else if let raw = defaults.string(forKey: OAExtensionsAppGroup.liveTurnLatestKey),
        let parsed = ParsedLiveTurnPayload.parse(from: raw),
        parsed.sessionId == trimmedId
      {
        defaults.removeObject(forKey: OAExtensionsAppGroup.liveTurnLatestKey)
      }
    }

    #if canImport(ActivityKit)
    if #available(iOS 16.2, *) {
      let targets = Activity<OpenAgentsLiveActivityAttributes>.activities.filter { activity in
        trimmedId.isEmpty || activity.attributes.sessionId == trimmedId
      }
      for activity in targets {
        Task {
          await activity.end(nil, dismissalPolicy: .immediate)
        }
      }
    }
    #endif
  }

  static func consumePendingSharePayload() throws -> String {
    return lock.withLock {
      guard let defaults = OAExtensionsAppGroup.defaults() else { return "" }

      if let staged = defaults.string(forKey: OAExtensionsAppGroup.stagedShareKey), !staged.isEmpty {
        defaults.removeObject(forKey: OAExtensionsAppGroup.stagedShareKey)
        defaults.removeObject(forKey: OAExtensionsAppGroup.payloadsShareKey)
        return staged
      }

      if let queueRaw = defaults.string(forKey: OAExtensionsAppGroup.queuedShareKey),
        let data = queueRaw.data(using: .utf8),
        var queue = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]],
        !queue.isEmpty
      {
        let first = queue.removeFirst()
        if queue.isEmpty {
          defaults.removeObject(forKey: OAExtensionsAppGroup.queuedShareKey)
        } else if let updatedData = try? JSONSerialization.data(withJSONObject: queue),
          let updatedJson = String(data: updatedData, encoding: .utf8)
        {
          defaults.set(updatedJson, forKey: OAExtensionsAppGroup.queuedShareKey)
        }
        if let firstData = try? JSONSerialization.data(withJSONObject: first),
          let firstJson = String(data: firstData, encoding: .utf8)
        {
          return firstJson
        }
      }

      if let payloads = defaults.string(forKey: OAExtensionsAppGroup.payloadsShareKey), !payloads.isEmpty {
        defaults.removeObject(forKey: OAExtensionsAppGroup.payloadsShareKey)
        return payloads
      }

      return ""
    }
  }

  static func updateSiriAgentSnapshot(snapshotJson: String) throws {
    let trimmed = snapshotJson.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return }

    let changed: Bool = lock.withLock {
      if lastSiriSnapshotJson == trimmed { return false }
      lastSiriSnapshotJson = trimmed
      return true
    }
    guard changed else { return }

    OAExtensionsAppGroup.defaults()?.set(trimmed, forKey: OAExtensionsAppGroup.siriSnapshotKey)

    #if canImport(WidgetKit)
    WidgetCenter.shared.reloadAllTimelines()
    #endif

    DispatchQueue.main.async {
      NotificationCenter.default.post(
        name: OAExtensionsAppGroup.siriSnapshotChangedNotification,
        object: nil
      )
    }
  }
}
