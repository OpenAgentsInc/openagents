import AppIntents
import Foundation
import SwiftUI
import WidgetKit

// MARK: - Checklist Persistence (App Group)

struct PsiChecklistItem: Codable, Identifiable, Hashable, Sendable {
  var id: String
  var text: String
  var done: Bool
  var sessionId: String?

  init(id: String, text: String, done: Bool, sessionId: String? = nil) {
    self.id = id
    self.text = text
    self.done = done
    self.sessionId = sessionId
  }
}

struct PsiChecklistSnapshot: Codable, Hashable, Sendable {
  var widgetKey: String
  var title: String
  var rev: Int
  var updatedAtMs: Double
  var items: [PsiChecklistItem]

  static let defaultSnapshot = PsiChecklistSnapshot(
    widgetKey: "default",
    title: "Agent Checklist",
    rev: 0,
    updatedAtMs: 0,
    items: [
      PsiChecklistItem(id: "review-inbox", text: "Review waiting agents", done: false),
      PsiChecklistItem(id: "check-diffs", text: "Inspect pending diffs", done: false),
      PsiChecklistItem(id: "ship-build", text: "Verify CI green", done: false),
    ]
  )
}

enum PsiChecklistStore {
  static func load() -> PsiChecklistSnapshot {
    guard
      let defaults = PsiWidgetConstants.sharedDefaults(),
      let raw = defaults.string(forKey: PsiWidgetConstants.checklistSnapshotKey),
      let data = raw.data(using: .utf8),
      let decoded = try? JSONDecoder().decode(PsiChecklistSnapshot.self, from: data)
    else {
      return .defaultSnapshot
    }
    return decoded
  }

  /// Toggles a checklist item offline in App Group `UserDefaults` (`psi.widget.checklist`),
  /// bumps the monotonic `rev` counter, and records a sync edit under
  /// `psi.widget.HomeWidget.edits.<widgetKey>` for host reconciliation.
  @discardableResult
  static func toggleItem(id: String) -> PsiChecklistSnapshot {
    var snapshot = load()
    guard let index = snapshot.items.firstIndex(where: { $0.id == id }) else {
      return snapshot
    }

    snapshot.items[index].done.toggle()
    snapshot.rev += 1
    snapshot.updatedAtMs = Date().timeIntervalSince1970 * 1000

    guard let defaults = PsiWidgetConstants.sharedDefaults() else {
      return snapshot
    }

    if let encoded = try? JSONEncoder().encode(snapshot),
      let json = String(data: encoded, encoding: .utf8)
    {
      defaults.set(json, forKey: PsiWidgetConstants.checklistSnapshotKey)
    }

    // Also emit monotonic delta for `PsiAppGroupStore.readHomeWidgetEdits()` host sync.
    let editKey = PsiWidgetConstants.homeWidgetEditsPrefix + snapshot.widgetKey
    var itemsDelta: [String: [String: Any]] = [:]
    if let existingRaw = defaults.string(forKey: editKey),
      let existingData = existingRaw.data(using: .utf8),
      let existingObj = try? JSONSerialization.jsonObject(with: existingData) as? [String: Any],
      let existingItems = existingObj["items"] as? [String: [String: Any]]
    {
      itemsDelta = existingItems
    }

    let toggled = snapshot.items[index]
    itemsDelta["checklist.\(toggled.id)"] = [
      "text": toggled.text,
      "done": toggled.done,
    ]

    let editPayload: [String: Any] = [
      "rev": snapshot.rev,
      "items": itemsDelta,
      "counters": [:] as [String: Any],
    ]
    if let deltaData = try? JSONSerialization.data(withJSONObject: editPayload),
      let deltaJson = String(data: deltaData, encoding: .utf8)
    {
      defaults.set(deltaJson, forKey: editKey)
    }

    return snapshot
  }
}

// MARK: - Interactive Toggle AppIntent

public struct PsiToggleChecklistItemIntent: AppIntent {
  public static var title: LocalizedStringResource = "Toggle Checklist Item"
  public static var description = IntentDescription(
    "Toggle a Psionic Code task checklist item offline from the Home Screen widget."
  )
  public static var openAppWhenRun: Bool = false

  @Parameter(title: "Item ID")
  public var itemId: String

  public init() {
    self.itemId = ""
  }

  public init(itemId: String) {
    self.itemId = itemId
  }

  public func perform() async throws -> some IntentResult {
    guard !itemId.isEmpty else { return .result() }
    PsiChecklistStore.toggleItem(id: itemId)
    WidgetCenter.shared.reloadTimelines(ofKind: PsiHomeWidget.kind)
    return .result()
  }
}

// MARK: - Timeline Provider

struct PsiHomeWidgetEntry: TimelineEntry {
  let date: Date
  let snapshot: PsiChecklistSnapshot
}

struct PsiHomeWidgetProvider: TimelineProvider {
  func placeholder(in context: Context) -> PsiHomeWidgetEntry {
    PsiHomeWidgetEntry(date: Date(), snapshot: .defaultSnapshot)
  }

  func getSnapshot(in context: Context, completion: @escaping (PsiHomeWidgetEntry) -> Void) {
    let snapshot = context.isPreview ? .defaultSnapshot : PsiChecklistStore.load()
    completion(PsiHomeWidgetEntry(date: Date(), snapshot: snapshot))
  }

  func getTimeline(in context: Context, completion: @escaping (Timeline<PsiHomeWidgetEntry>) -> Void) {
    let now = Date()
    let entry = PsiHomeWidgetEntry(date: now, snapshot: PsiChecklistStore.load())
    let nextRefresh = Calendar.current.date(byAdding: .minute, value: 30, to: now) ?? now.addingTimeInterval(1800)
    completion(Timeline(entries: [entry], policy: .after(nextRefresh)))
  }
}

// MARK: - Widget

struct PsiHomeWidget: Widget {
  nonisolated static let kind = "PsiHomeWidget"

  var body: some WidgetConfiguration {
    StaticConfiguration(kind: Self.kind, provider: PsiHomeWidgetProvider()) { entry in
      PsiHomeWidgetView(entry: entry)
        .containerBackground(PsiWidgetPalette.oledBlack, for: .widget)
    }
    .configurationDisplayName("Psionic Tasks")
    .description("Check off agent and coding tasks offline right from your Home Screen.")
    .supportedFamilies([.systemSmall, .systemMedium, .systemLarge])
  }
}

private struct PsiHomeWidgetView: View {
  @Environment(\.widgetFamily) private var family
  let entry: PsiHomeWidgetEntry

  private var visibleLimit: Int {
    switch family {
    case .systemSmall: return 3
    case .systemMedium: return 4
    default: return 8
    }
  }

  private var completedCount: Int {
    entry.snapshot.items.filter(\.done).count
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      HStack(alignment: .center, spacing: 6) {
        Text(entry.snapshot.title.uppercased())
          .font(.caption2.monospaced().weight(.bold))
          .foregroundStyle(PsiWidgetPalette.cyan)
          .lineLimit(1)

        Spacer(minLength: 4)

        Text("\(completedCount)/\(entry.snapshot.items.count)")
          .font(.caption2.monospacedDigit().weight(.bold))
          .foregroundStyle(
            completedCount == entry.snapshot.items.count && !entry.snapshot.items.isEmpty
              ? PsiWidgetPalette.emerald
              : PsiWidgetPalette.amber
          )
          .padding(.horizontal, 6)
          .padding(.vertical, 2)
          .background(PsiWidgetPalette.surface, in: Capsule())
      }

      if entry.snapshot.items.isEmpty {
        Spacer(minLength: 0)
        Text("No tasks queued. Open Psionic Code to add checklist items.")
          .font(.caption)
          .foregroundStyle(PsiWidgetPalette.textSecondary)
        Spacer(minLength: 0)
      } else {
        VStack(alignment: .leading, spacing: 6) {
          ForEach(entry.snapshot.items.prefix(visibleLimit)) { item in
            Button(intent: PsiToggleChecklistItemIntent(itemId: item.id)) {
              HStack(spacing: 8) {
                Image(systemName: item.done ? "checkmark.circle.fill" : "circle")
                  .font(.subheadline.weight(.semibold))
                  .foregroundStyle(item.done ? PsiWidgetPalette.cyan : PsiWidgetPalette.amber)

                Text(item.text)
                  .font(.caption.weight(item.done ? .regular : .medium))
                  .foregroundStyle(item.done ? PsiWidgetPalette.textMuted : PsiWidgetPalette.textPrimary)
                  .strikethrough(item.done, color: PsiWidgetPalette.textMuted)
                  .lineLimit(1)

                Spacer(minLength: 0)
              }
              .padding(.horizontal, 8)
              .padding(.vertical, 6)
              .background(
                PsiWidgetPalette.surface,
                in: RoundedRectangle(cornerRadius: 8, style: .continuous)
              )
              .overlay(
                RoundedRectangle(cornerRadius: 8, style: .continuous)
                  .stroke(PsiWidgetPalette.border, lineWidth: 1)
              )
            }
            .buttonStyle(.plain)
          }
        }
      }

      Spacer(minLength: 0)
    }
    .widgetURL(URL(string: "psionic://inbox"))
  }
}
