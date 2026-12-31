import ActivityKit
import Foundation
import SwiftUI
import WidgetKit

// MARK: - Shared Constants & Palette

enum OAWidgetStore {
  static let appGroupId: String =
    (Bundle.main.object(forInfoDictionaryKey: "OAAppGroupIdentifier") as? String)
    ?? "group.com.openagents.app"
  static let liveActivityKind = "com.openagents.app.LiveActivity"
  static let statusWidgetKind = "com.openagents.app.AgentStatusWidget"
  static let siriSnapshotKey = "oa.siri.agentSnapshot"

  static func sharedDefaults() -> UserDefaults? {
    UserDefaults(suiteName: appGroupId)
  }
}

private enum OAWidgetPalette {
  static let oledBlack = Color.black
  static let surface = Color(red: 11 / 255, green: 13 / 255, blue: 16 / 255)
  static let border = Color(red: 30 / 255, green: 36 / 255, blue: 45 / 255)
  static let cyan = Color(red: 34 / 255, green: 211 / 255, blue: 238 / 255)
  static let cyanSurface = Color(red: 20 / 255, green: 38 / 255, blue: 50 / 255)
  static let amber = Color(red: 251 / 255, green: 191 / 255, blue: 36 / 255)
  static let amberSurface = Color(red: 43 / 255, green: 33 / 255, blue: 16 / 255)
  static let emerald = Color(red: 52 / 255, green: 211 / 255, blue: 153 / 255)
  static let textPrimary = Color.white
  static let textSecondary = Color(red: 148 / 255, green: 163 / 255, blue: 184 / 255)
  static let textMuted = Color(red: 100 / 255, green: 116 / 255, blue: 139 / 255)
}

// MARK: - ActivityKit Attributes (`com.openagents.app.LiveActivity`)

/// ActivityKit attributes for a live OpenAgents turn rendered on the Lock Screen
/// and Dynamic Island (`com.openagents.app.LiveActivity`).
///
/// Kept wire-identical to `Modules/OAExtensions/ios/OpenAgentsLiveActivityAttributes.swift`.
public struct OpenAgentsLiveActivityAttributes: ActivityAttributes {
  public struct ContentState: Codable, Hashable, Sendable {
    public var phase: String
    public var toolStep: String
    public var progress: Double
    public var pendingApprovals: Int
    public var elapsedStartDate: Date
    public var updatedAt: Date

    public init(
      phase: String,
      toolStep: String,
      progress: Double,
      pendingApprovals: Int,
      elapsedStartDate: Date,
      updatedAt: Date
    ) {
      self.phase = phase
      self.toolStep = toolStep
      self.progress = progress
      self.pendingApprovals = pendingApprovals
      self.elapsedStartDate = elapsedStartDate
      self.updatedAt = updatedAt
    }
  }

  public var sessionId: String
  public var agentName: String
  public var hostName: String
  public var title: String
  public var startedAt: Date

  public init(
    sessionId: String,
    agentName: String,
    hostName: String,
    title: String,
    startedAt: Date
  ) {
    self.sessionId = sessionId
    self.agentName = agentName
    self.hostName = hostName
    self.title = title
    self.startedAt = startedAt
  }
}

// MARK: - Live Activity Widget

struct OpenAgentsLiveActivityWidget: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: OpenAgentsLiveActivityAttributes.self) { context in
      OALockScreenLiveActivityView(
        attributes: context.attributes,
        state: context.state
      )
      .activityBackgroundTint(OAWidgetPalette.oledBlack)
      .activitySystemActionForegroundColor(accentColor(for: context.state))
      .widgetURL(sessionDeepLink(for: context.attributes.sessionId))
    } dynamicIsland: { context in
      let accent = accentColor(for: context.state)
      let approvalNeeded = isApprovalNeeded(context.state)

      return DynamicIsland {
        DynamicIslandExpandedRegion(.leading) {
          HStack(spacing: 6) {
            Circle()
              .fill(accent)
              .frame(width: 8, height: 8)
            Text(context.attributes.agentName)
              .font(.caption.weight(.semibold))
              .foregroundStyle(OAWidgetPalette.textPrimary)
              .lineLimit(1)
          }
        }

        DynamicIslandExpandedRegion(.trailing) {
          if approvalNeeded {
            HStack(spacing: 4) {
              Image(systemName: "exclamationmark.triangle.fill")
                .font(.caption2)
              Text("Approval Needed")
                .font(.caption2.weight(.semibold))
            }
            .foregroundStyle(OAWidgetPalette.amber)
            .padding(.horizontal, 8)
            .padding(.vertical, 3)
            .background(OAWidgetPalette.amberSurface, in: Capsule())
          } else {
            Text(context.state.elapsedStartDate, style: .timer)
              .font(.caption.monospacedDigit().weight(.semibold))
              .foregroundStyle(accent)
              .multilineTextAlignment(.trailing)
              .frame(maxWidth: 64, alignment: .trailing)
          }
        }

        DynamicIslandExpandedRegion(.bottom) {
          VStack(alignment: .leading, spacing: 6) {
            Text(context.attributes.title)
              .font(.subheadline.weight(.semibold))
              .foregroundStyle(OAWidgetPalette.textPrimary)
              .lineLimit(1)

            HStack(spacing: 6) {
              Image(systemName: statusSymbol(for: context.state))
                .font(.caption2)
                .foregroundStyle(accent)
              Text(context.state.toolStep.isEmpty ? "Running..." : context.state.toolStep)
                .font(.caption)
                .foregroundStyle(OAWidgetPalette.textSecondary)
                .lineLimit(1)
              Spacer(minLength: 4)
              if approvalNeeded {
                Text(context.state.elapsedStartDate, style: .timer)
                  .font(.caption2.monospacedDigit())
                  .foregroundStyle(OAWidgetPalette.textMuted)
                  .frame(maxWidth: 54, alignment: .trailing)
              }
            }

            if context.state.progress > 0 {
              ProgressView(value: min(max(context.state.progress, 0), 1))
                .tint(accent)
            }
          }
          .padding(.top, 2)
        }
      } compactLeading: {
        Image(systemName: statusSymbol(for: context.state))
          .font(.caption2.weight(.bold))
          .foregroundStyle(accent)
      } compactTrailing: {
        if approvalNeeded {
          HStack(spacing: 2) {
            Image(systemName: "exclamationmark.triangle.fill")
              .font(.caption2)
            Text(context.state.pendingApprovals > 0 ? "\(context.state.pendingApprovals)" : "!")
              .font(.caption2.monospacedDigit().weight(.bold))
          }
          .foregroundStyle(OAWidgetPalette.amber)
        } else {
          Text(context.state.elapsedStartDate, style: .timer)
            .font(.caption2.monospacedDigit().weight(.semibold))
            .foregroundStyle(accent)
            .frame(maxWidth: 44, alignment: .trailing)
        }
      } minimal: {
        Image(systemName: statusSymbol(for: context.state))
          .font(.caption2.weight(.bold))
          .foregroundStyle(accent)
      }
      .widgetURL(sessionDeepLink(for: context.attributes.sessionId))
      .keylineTint(accent)
    }
  }

  private func isApprovalNeeded(_ state: OpenAgentsLiveActivityAttributes.ContentState) -> Bool {
    if state.pendingApprovals > 0 { return true }
    let normalized = state.phase.lowercased()
    return normalized == "approval_needed"
      || normalized == "approval"
      || normalized == "needs_input"
      || normalized == "waiting"
  }

  private func accentColor(for state: OpenAgentsLiveActivityAttributes.ContentState) -> Color {
    if isApprovalNeeded(state) { return OAWidgetPalette.amber }
    let normalized = state.phase.lowercased()
    if normalized == "settled" || normalized == "done" { return OAWidgetPalette.emerald }
    if normalized == "error" || normalized == "failed" { return OAWidgetPalette.amber }
    return OAWidgetPalette.cyan
  }

  private func statusSymbol(for state: OpenAgentsLiveActivityAttributes.ContentState) -> String {
    if isApprovalNeeded(state) { return "exclamationmark.triangle.fill" }
    switch state.phase.lowercased() {
    case "settled", "done", "completed":
      return "checkmark.circle.fill"
    case "error", "failed":
      return "xmark.octagon.fill"
    default:
      return "bolt.fill"
    }
  }

  private func sessionDeepLink(for sessionId: String) -> URL {
    let encoded = sessionId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? sessionId
    return URL(string: "openagents://session/\(encoded)") ?? URL(string: "openagents://home")!
  }
}

private struct OALockScreenLiveActivityView: View {
  let attributes: OpenAgentsLiveActivityAttributes
  let state: OpenAgentsLiveActivityAttributes.ContentState

  private var approvalNeeded: Bool {
    if state.pendingApprovals > 0 { return true }
    let normalized = state.phase.lowercased()
    return normalized == "approval_needed"
      || normalized == "approval"
      || normalized == "needs_input"
      || normalized == "waiting"
  }

  private var accent: Color {
    if approvalNeeded { return OAWidgetPalette.amber }
    let normalized = state.phase.lowercased()
    if normalized == "settled" || normalized == "done" { return OAWidgetPalette.emerald }
    if normalized == "error" || normalized == "failed" { return OAWidgetPalette.amber }
    return OAWidgetPalette.cyan
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      HStack(alignment: .center, spacing: 8) {
        HStack(spacing: 6) {
          Circle()
            .fill(accent)
            .frame(width: 8, height: 8)
          Text(attributes.agentName)
            .font(.caption.weight(.semibold))
            .foregroundStyle(OAWidgetPalette.textPrimary)
            .lineLimit(1)
          if !attributes.hostName.isEmpty {
            Text("·")
              .font(.caption2)
              .foregroundStyle(OAWidgetPalette.textMuted)
            Text(attributes.hostName)
              .font(.caption)
              .foregroundStyle(OAWidgetPalette.textSecondary)
              .lineLimit(1)
          }
        }

        Spacer(minLength: 4)

        if approvalNeeded {
          HStack(spacing: 4) {
            Image(systemName: "exclamationmark.triangle.fill")
              .font(.caption2)
            Text("Approval Needed")
              .font(.caption2.weight(.semibold))
          }
          .foregroundStyle(OAWidgetPalette.amber)
          .padding(.horizontal, 8)
          .padding(.vertical, 3)
          .background(OAWidgetPalette.amberSurface, in: Capsule())
        }

        Text(state.elapsedStartDate, style: .timer)
          .font(.caption.monospacedDigit().weight(.medium))
          .foregroundStyle(OAWidgetPalette.textSecondary)
          .frame(maxWidth: 56, alignment: .trailing)
      }

      Text(attributes.title)
        .font(.headline.weight(.semibold))
        .foregroundStyle(OAWidgetPalette.textPrimary)
        .lineLimit(1)

      HStack(spacing: 6) {
        Image(systemName: approvalNeeded ? "hand.raised.fill" : "terminal.fill")
          .font(.caption)
          .foregroundStyle(accent)
        Text(state.toolStep.isEmpty ? "Running..." : state.toolStep)
          .font(.caption)
          .foregroundStyle(OAWidgetPalette.textSecondary)
          .lineLimit(1)
        Spacer(minLength: 0)
      }
      .padding(.horizontal, 10)
      .padding(.vertical, 7)
      .background(OAWidgetPalette.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
      .overlay(
        RoundedRectangle(cornerRadius: 10, style: .continuous)
          .stroke(OAWidgetPalette.border, lineWidth: 1)
      )

      if state.progress > 0 {
        ProgressView(value: min(max(state.progress, 0), 1))
          .tint(accent)
      }
    }
    .padding(14)
    .background(OAWidgetPalette.oledBlack)
  }
}

// MARK: - Home Screen Agent Status Widget

private struct OAStatusEntry: TimelineEntry {
  let date: Date
  let activeCount: Int
  let waitingCount: Int
  let settledCount: Int
  let topTitle: String
}

private struct OAStatusTimelineProvider: TimelineProvider {
  func placeholder(in context: Context) -> OAStatusEntry {
    OAStatusEntry(date: Date(), activeCount: 1, waitingCount: 0, settledCount: 3, topTitle: "Running tests")
  }

  func getSnapshot(in context: Context, completion: @escaping (OAStatusEntry) -> Void) {
    completion(loadEntry())
  }

  func getTimeline(in context: Context, completion: @escaping (Timeline<OAStatusEntry>) -> Void) {
    let entry = loadEntry()
    let refresh = Calendar.current.date(byAdding: .minute, value: 15, to: Date()) ?? Date().addingTimeInterval(900)
    completion(Timeline(entries: [entry], policy: .after(refresh)))
  }

  private func loadEntry() -> OAStatusEntry {
    guard
      let raw = OAWidgetStore.sharedDefaults()?.string(forKey: OAWidgetStore.siriSnapshotKey),
      let data = raw.data(using: .utf8),
      let dict = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
    else {
      return OAStatusEntry(date: Date(), activeCount: 0, waitingCount: 0, settledCount: 0, topTitle: "No active agents")
    }

    let active = (dict["activeCount"] as? NSNumber)?.intValue ?? 0
    let waiting = (dict["waitingCount"] as? NSNumber)?.intValue ?? 0
    let settled = (dict["settledCount"] as? NSNumber)?.intValue ?? 0
    let topTitle = (dict["topWaitingTitle"] as? String)
      .flatMap { $0.isEmpty ? nil : $0 }
      ?? ((dict["recentThreads"] as? [[String: Any]])?.first?["title"] as? String)
      ?? "OpenAgents"

    return OAStatusEntry(
      date: Date(),
      activeCount: active,
      waitingCount: waiting,
      settledCount: settled,
      topTitle: topTitle
    )
  }
}

struct OpenAgentsStatusWidget: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: OAWidgetStore.statusWidgetKind, provider: OAStatusTimelineProvider()) { entry in
      VStack(alignment: .leading, spacing: 8) {
        HStack {
          Text("OpenAgents")
            .font(.caption.weight(.semibold))
            .foregroundStyle(OAWidgetPalette.textSecondary)
          Spacer()
          if entry.waitingCount > 0 {
            Text("\(entry.waitingCount) waiting")
              .font(.caption2.weight(.semibold))
              .foregroundStyle(OAWidgetPalette.amber)
          }
        }
        Text(entry.topTitle)
          .font(.subheadline.weight(.semibold))
          .foregroundStyle(OAWidgetPalette.textPrimary)
          .lineLimit(2)
        Spacer(minLength: 0)
        HStack(spacing: 12) {
          Label("\(entry.activeCount) active", systemImage: "bolt.fill")
            .font(.caption2)
            .foregroundStyle(OAWidgetPalette.cyan)
          Label("\(entry.settledCount) done", systemImage: "checkmark.circle.fill")
            .font(.caption2)
            .foregroundStyle(OAWidgetPalette.textSecondary)
        }
      }
      .padding(14)
      .containerBackground(OAWidgetPalette.oledBlack, for: .widget)
      .widgetURL(URL(string: "openagents://home"))
    }
    .configurationDisplayName("OpenAgents Status")
    .description("Track running agents and pending approvals.")
    .supportedFamilies([.systemSmall, .systemMedium])
  }
}

// MARK: - Widget Bundle Entrypoint

@main
struct OpenAgentsWidgetsBundle: WidgetBundle {
  var body: some Widget {
    OpenAgentsLiveActivityWidget()
    OpenAgentsStatusWidget()
  }
}
