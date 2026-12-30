import Foundation
import SwiftUI
import WidgetKit

// MARK: - Snapshot Model

struct PsiAgentTopSession: Codable, Hashable, Sendable {
  let id: String
  let title: String
  let hostName: String
  let phase: String
  let toolSummary: String

  enum CodingKeys: String, CodingKey {
    case id, sessionId, threadId
    case title, name
    case hostName, host
    case phase, status, shelf
    case toolSummary, summary
  }

  init(id: String, title: String, hostName: String, phase: String, toolSummary: String) {
    self.id = id
    self.title = title
    self.hostName = hostName
    self.phase = phase
    self.toolSummary = toolSummary
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    id =
      (try? container.decodeIfPresent(String.self, forKey: .id))
      ?? (try? container.decodeIfPresent(String.self, forKey: .sessionId))
      ?? (try? container.decodeIfPresent(String.self, forKey: .threadId))
      ?? ""
    title =
      (try? container.decodeIfPresent(String.self, forKey: .title))
      ?? (try? container.decodeIfPresent(String.self, forKey: .name))
      ?? "Untitled Session"
    hostName =
      (try? container.decodeIfPresent(String.self, forKey: .hostName))
      ?? (try? container.decodeIfPresent(String.self, forKey: .host))
      ?? "host"
    phase =
      (try? container.decodeIfPresent(String.self, forKey: .phase))
      ?? (try? container.decodeIfPresent(String.self, forKey: .status))
      ?? (try? container.decodeIfPresent(String.self, forKey: .shelf))
      ?? "active"
    toolSummary =
      (try? container.decodeIfPresent(String.self, forKey: .toolSummary))
      ?? (try? container.decodeIfPresent(String.self, forKey: .summary))
      ?? ""
  }

  func encode(to encoder: Encoder) throws {
    var container = encoder.container(keyedBy: CodingKeys.self)
    try container.encode(id, forKey: .id)
    try container.encode(title, forKey: .title)
    try container.encode(hostName, forKey: .hostName)
    try container.encode(phase, forKey: .phase)
    try container.encode(toolSummary, forKey: .toolSummary)
  }
}

struct PsiAgentsSnapshot: Codable, Hashable, Sendable {
  let activeCount: Int
  let waitingCount: Int
  let settledCount: Int
  let topSession: PsiAgentTopSession?
  let updatedAtMs: Double

  static let empty = PsiAgentsSnapshot(
    activeCount: 0,
    waitingCount: 0,
    settledCount: 0,
    topSession: nil,
    updatedAtMs: 0
  )

  static let placeholder = PsiAgentsSnapshot(
    activeCount: 2,
    waitingCount: 1,
    settledCount: 4,
    topSession: PsiAgentTopSession(
      id: "preview",
      title: "Refactor daemon websocket reconnect",
      hostName: "mac-studio",
      phase: "needs_input",
      toolSummary: "Waiting for approval"
    ),
    updatedAtMs: Date().timeIntervalSince1970 * 1000
  )

  enum CodingKeys: String, CodingKey {
    case activeCount, active, running
    case waitingCount, waiting, needsInput, needsInputCount
    case settledCount, settled, completed
    case topSession, sessions
    case updatedAtMs, updatedAt
  }

  init(
    activeCount: Int,
    waitingCount: Int,
    settledCount: Int,
    topSession: PsiAgentTopSession?,
    updatedAtMs: Double
  ) {
    self.activeCount = activeCount
    self.waitingCount = waitingCount
    self.settledCount = settledCount
    self.topSession = topSession
    self.updatedAtMs = updatedAtMs
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    activeCount =
      (try? container.decodeIfPresent(Int.self, forKey: .activeCount))
      ?? (try? container.decodeIfPresent(Int.self, forKey: .active))
      ?? (try? container.decodeIfPresent(Int.self, forKey: .running))
      ?? 0
    waitingCount =
      (try? container.decodeIfPresent(Int.self, forKey: .waitingCount))
      ?? (try? container.decodeIfPresent(Int.self, forKey: .needsInputCount))
      ?? (try? container.decodeIfPresent(Int.self, forKey: .needsInput))
      ?? (try? container.decodeIfPresent(Int.self, forKey: .waiting))
      ?? 0
    settledCount =
      (try? container.decodeIfPresent(Int.self, forKey: .settledCount))
      ?? (try? container.decodeIfPresent(Int.self, forKey: .settled))
      ?? (try? container.decodeIfPresent(Int.self, forKey: .completed))
      ?? 0
    if let direct = try? container.decodeIfPresent(PsiAgentTopSession.self, forKey: .topSession) {
      topSession = direct
    } else if let list = try? container.decodeIfPresent([PsiAgentTopSession].self, forKey: .sessions) {
      topSession = list.first
    } else {
      topSession = nil
    }
    updatedAtMs =
      (try? container.decodeIfPresent(Double.self, forKey: .updatedAtMs))
      ?? (try? container.decodeIfPresent(Double.self, forKey: .updatedAt))
      ?? 0
  }

  func encode(to encoder: Encoder) throws {
    var container = encoder.container(keyedBy: CodingKeys.self)
    try container.encode(activeCount, forKey: .activeCount)
    try container.encode(waitingCount, forKey: .waitingCount)
    try container.encode(settledCount, forKey: .settledCount)
    try container.encodeIfPresent(topSession, forKey: .topSession)
    try container.encode(updatedAtMs, forKey: .updatedAtMs)
  }

  static func loadFromSharedDefaults() -> PsiAgentsSnapshot {
    guard
      let defaults = PsiWidgetConstants.sharedDefaults(),
      let raw = defaults.string(forKey: PsiWidgetConstants.agentsSnapshotKey),
      let data = raw.data(using: .utf8),
      let decoded = try? JSONDecoder().decode(PsiAgentsSnapshot.self, from: data)
    else {
      return .empty
    }
    return decoded
  }
}

// MARK: - Timeline Provider

struct PsiAgentActivityEntry: TimelineEntry {
  let date: Date
  let snapshot: PsiAgentsSnapshot
}

struct PsiAgentActivityProvider: TimelineProvider {
  func placeholder(in context: Context) -> PsiAgentActivityEntry {
    PsiAgentActivityEntry(date: Date(), snapshot: .placeholder)
  }

  func getSnapshot(in context: Context, completion: @escaping (PsiAgentActivityEntry) -> Void) {
    let snapshot = context.isPreview ? .placeholder : PsiAgentsSnapshot.loadFromSharedDefaults()
    completion(PsiAgentActivityEntry(date: Date(), snapshot: snapshot))
  }

  func getTimeline(in context: Context, completion: @escaping (Timeline<PsiAgentActivityEntry>) -> Void) {
    let now = Date()
    let snapshot = PsiAgentsSnapshot.loadFromSharedDefaults()
    let entry = PsiAgentActivityEntry(date: now, snapshot: snapshot)
    let nextRefresh = Calendar.current.date(byAdding: .minute, value: 15, to: now) ?? now.addingTimeInterval(900)
    completion(Timeline(entries: [entry], policy: .after(nextRefresh)))
  }
}

// MARK: - Widget

struct PsiAgentActivityWidget: Widget {
  static let kind = "PsiAgentActivityWidget"

  var body: some WidgetConfiguration {
    StaticConfiguration(kind: Self.kind, provider: PsiAgentActivityProvider()) { entry in
      PsiAgentActivityWidgetView(entry: entry)
        .containerBackground(PsiWidgetPalette.oledBlack, for: .widget)
    }
    .configurationDisplayName("Agent Activity")
    .description("Track active, waiting, and settled Psionic Code agents at a glance.")
    .supportedFamilies([.systemSmall, .systemMedium, .accessoryRectangular])
  }
}

private struct PsiAgentActivityWidgetView: View {
  @Environment(\.widgetFamily) private var family
  let entry: PsiAgentActivityEntry

  private static let inboxURL = URL(string: "psionic://inbox")!

  var body: some View {
    switch family {
    case .accessoryRectangular:
      accessoryView
        .widgetURL(Self.inboxURL)
    case .systemSmall:
      smallView
        .widgetURL(Self.inboxURL)
    default:
      mediumView
        .widgetURL(Self.inboxURL)
    }
  }

  private var smallView: some View {
    VStack(alignment: .leading, spacing: 8) {
      HStack(spacing: 6) {
        Circle()
          .fill(entry.snapshot.waitingCount > 0 ? PsiWidgetPalette.amber : PsiWidgetPalette.cyan)
          .frame(width: 7, height: 7)
        Text("PSIONIC")
          .font(.caption2.monospaced().weight(.bold))
          .foregroundStyle(PsiWidgetPalette.cyan)
        Spacer(minLength: 0)
      }

      HStack(spacing: 6) {
        countPill(
          label: "ACT",
          count: entry.snapshot.activeCount,
          color: PsiWidgetPalette.cyan
        )
        countPill(
          label: "WAIT",
          count: entry.snapshot.waitingCount,
          color: PsiWidgetPalette.amber
        )
        countPill(
          label: "DONE",
          count: entry.snapshot.settledCount,
          color: PsiWidgetPalette.emerald
        )
      }

      Spacer(minLength: 0)

      if let top = entry.snapshot.topSession {
        VStack(alignment: .leading, spacing: 2) {
          Text(top.title)
            .font(.caption.weight(.semibold))
            .foregroundStyle(PsiWidgetPalette.textPrimary)
            .lineLimit(2)
          Text(top.hostName)
            .font(.caption2.monospaced())
            .foregroundStyle(PsiWidgetPalette.textMuted)
            .lineLimit(1)
        }
      } else {
        Text("All quiet. Tap to open Inbox.")
          .font(.caption2)
          .foregroundStyle(PsiWidgetPalette.textSecondary)
          .lineLimit(2)
      }
    }
  }

  private var mediumView: some View {
    VStack(alignment: .leading, spacing: 10) {
      HStack {
        HStack(spacing: 6) {
          Circle()
            .fill(entry.snapshot.waitingCount > 0 ? PsiWidgetPalette.amber : PsiWidgetPalette.cyan)
            .frame(width: 8, height: 8)
          Text("PSIONIC AGENTS")
            .font(.caption.monospaced().weight(.bold))
            .foregroundStyle(PsiWidgetPalette.cyan)
        }
        Spacer(minLength: 0)
        Text("INBOX")
          .font(.caption2.monospaced().weight(.semibold))
          .foregroundStyle(PsiWidgetPalette.textMuted)
      }

      HStack(spacing: 8) {
        countCard(label: "Active", count: entry.snapshot.activeCount, color: PsiWidgetPalette.cyan)
        countCard(label: "Waiting", count: entry.snapshot.waitingCount, color: PsiWidgetPalette.amber)
        countCard(label: "Settled", count: entry.snapshot.settledCount, color: PsiWidgetPalette.emerald)
      }

      if let top = entry.snapshot.topSession {
        HStack(spacing: 8) {
          Image(systemName: isWaiting(top.phase) ? "hand.raised.fill" : "bolt.fill")
            .font(.caption)
            .foregroundStyle(isWaiting(top.phase) ? PsiWidgetPalette.amber : PsiWidgetPalette.cyan)
          VStack(alignment: .leading, spacing: 1) {
            Text(top.title)
              .font(.caption.weight(.semibold))
              .foregroundStyle(PsiWidgetPalette.textPrimary)
              .lineLimit(1)
            Text(top.toolSummary.isEmpty ? top.hostName : "\(top.hostName) • \(top.toolSummary)")
              .font(.caption2.monospaced())
              .foregroundStyle(PsiWidgetPalette.textSecondary)
              .lineLimit(1)
          }
          Spacer(minLength: 0)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 7)
        .background(PsiWidgetPalette.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay(
          RoundedRectangle(cornerRadius: 10, style: .continuous)
            .stroke(PsiWidgetPalette.border, lineWidth: 1)
        )
      } else {
        Text("No active sessions • Open Psionic Code Inbox")
          .font(.caption)
          .foregroundStyle(PsiWidgetPalette.textSecondary)
          .lineLimit(1)
      }
    }
  }

  private var accessoryView: some View {
    VStack(alignment: .leading, spacing: 2) {
      Text("PSIONIC")
        .font(.caption2.monospaced().weight(.bold))
      Text(
        "A:\(entry.snapshot.activeCount)  W:\(entry.snapshot.waitingCount)  S:\(entry.snapshot.settledCount)"
      )
      .font(.caption.monospacedDigit().weight(.semibold))
      if let top = entry.snapshot.topSession {
        Text(top.title)
          .font(.caption2)
          .lineLimit(1)
      }
    }
  }

  private func countPill(label: String, count: Int, color: Color) -> some View {
    VStack(spacing: 2) {
      Text("\(count)")
        .font(.subheadline.monospacedDigit().weight(.bold))
        .foregroundStyle(color)
      Text(label)
        .font(.system(size: 8, weight: .bold, design: .monospaced))
        .foregroundStyle(PsiWidgetPalette.textMuted)
    }
    .frame(maxWidth: .infinity)
    .padding(.vertical, 6)
    .background(PsiWidgetPalette.surface, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
  }

  private func countCard(label: String, count: Int, color: Color) -> some View {
    VStack(alignment: .leading, spacing: 2) {
      Text("\(count)")
        .font(.title3.monospacedDigit().weight(.bold))
        .foregroundStyle(color)
      Text(label.uppercased())
        .font(.system(size: 9, weight: .bold, design: .monospaced))
        .foregroundStyle(PsiWidgetPalette.textMuted)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.horizontal, 10)
    .padding(.vertical, 7)
    .background(PsiWidgetPalette.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
    .overlay(
      RoundedRectangle(cornerRadius: 10, style: .continuous)
        .stroke(PsiWidgetPalette.border, lineWidth: 1)
    )
  }

  private func isWaiting(_ phase: String) -> Bool {
    let lower = phase.lowercased()
    return lower == "needs_input" || lower == "waiting" || lower == "approval"
  }
}
