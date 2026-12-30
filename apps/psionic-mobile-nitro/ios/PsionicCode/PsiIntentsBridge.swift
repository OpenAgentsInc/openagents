import AppIntents
import CoreSpotlight
import Foundation
import PsiPlatform
import os

/// Observes `PsiAppEvents.intentCatalogDidChange`, refreshes Siri App Shortcut parameters, and
/// re-indexes `PsiSessionEntity` entries into CoreSpotlight (`CSSearchableIndex.default()`).
final class PsiIntentsBridge {
  static let shared = PsiIntentsBridge()

  nonisolated private static let logger = Logger(
    subsystem: "com.openagents.psioniccode",
    category: "PsiIntentsBridge"
  )

  private var observerToken: (any NSObjectProtocol)?
  private var indexingTask: Task<Void, Never>?

  private init() {}

  /// Idempotently installs the `PsiAppEvents.intentCatalogDidChange` observer and performs an
  /// initial shortcut + Spotlight sync.
  func install() {
    guard observerToken == nil else { return }
    observerToken = NotificationCenter.default.addObserver(
      forName: PsiAppEvents.intentCatalogDidChange,
      object: nil,
      queue: .main
    ) { [weak self] _ in
      Task { @MainActor [weak self] in
        self?.handleCatalogDidChange()
      }
    }
    handleCatalogDidChange()
  }

  /// Removes the active catalog observer and cancels any in-flight Spotlight indexing task.
  func uninstall() {
    if let token = observerToken {
      NotificationCenter.default.removeObserver(token)
      observerToken = nil
    }
    indexingTask?.cancel()
    indexingTask = nil
  }

  /// Immediately refreshes `PsiAppShortcuts` parameters and re-indexes sessions into CoreSpotlight.
  func handleCatalogDidChange() {
    PsiAppShortcuts.updateAppShortcutParameters()

    indexingTask?.cancel()
    indexingTask = Task.detached(priority: .utility) {
      await Self.reindexSessionsInSpotlight()
    }
  }

  nonisolated private static func reindexSessionsInSpotlight() async {
    let sessions = PsiIntentCatalogStore.loadSessions()
    let currentIds = Set(sessions.map(\.id))

    let defaults = UserDefaults(suiteName: PsiIntentCatalogStore.appGroupId)
    let previousIds = Set(defaults?.stringArray(forKey: PsiIntentCatalogStore.indexedSessionIdsKey) ?? [])
    let removedIds = Array(previousIds.subtracting(currentIds))

    let index = CSSearchableIndex.default()

    do {
      if !removedIds.isEmpty {
        try await index.deleteAppEntities(
          identifiedBy: removedIds,
          ofType: PsiSessionEntity.self
        )
      }
      if !sessions.isEmpty {
        try await index.indexAppEntities(sessions)
      }
      defaults?.set(Array(currentIds), forKey: PsiIntentCatalogStore.indexedSessionIdsKey)
    } catch {
      logger.error("Failed to re-index PsiSessionEntity in CoreSpotlight: \(error.localizedDescription, privacy: .public)")
    }
  }
}
