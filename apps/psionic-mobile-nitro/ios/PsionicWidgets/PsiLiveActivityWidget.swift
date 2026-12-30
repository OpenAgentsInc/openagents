import ActivityKit
import Foundation
import SwiftUI
import WidgetKit

/// ActivityKit attributes for a live Psionic Code agent session rendered on the Lock Screen
/// and Dynamic Island.
public struct PsiAgentActivityAttributes: ActivityAttributes {
  public struct ContentState: Codable, Hashable, Sendable {
    public var phase: String
    public var toolSummary: String
    public var pendingApprovals: Int
    public var updatedAt: Date

    public init(
      phase: String,
      toolSummary: String,
      pendingApprovals: Int,
      updatedAt: Date
    ) {
      self.phase = phase
      self.toolSummary = toolSummary
      self.pendingApprovals = pendingApprovals
      self.updatedAt = updatedAt
    }
  }

  public var sessionId: String
  public var hostName: String
  public var title: String

  public init(sessionId: String, hostName: String, title: String) {
    self.sessionId = sessionId
    self.hostName = hostName
    self.title = title
  }
}

struct PsiLiveActivityWidget: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: PsiAgentActivityAttributes.self) { context in
      PsiLockScreenLiveActivityView(
        attributes: context.attributes,
        state: context.state
      )
      .activityBackgroundTint(PsiWidgetPalette.oledBlack)
      .activitySystemActionForegroundColor(accentColor(for: context.state))
      .widgetURL(sessionDeepLink(for: context.attributes.sessionId))
    } dynamicIsland: { context in
      let accent = accentColor(for: context.state)
      let needsAttention = isAttentionPhase(context.state)

      return DynamicIsland {
        DynamicIslandExpandedRegion(.leading) {
          HStack(spacing: 6) {
            Circle()
              .fill(accent)
              .frame(width: 8, height: 8)
            Text(context.attributes.hostName)
              .font(.caption.monospaced().weight(.semibold))
              .foregroundStyle(PsiWidgetPalette.textSecondary)
              .lineLimit(1)
          }
        }

        DynamicIslandExpandedRegion(.trailing) {
          if context.state.pendingApprovals > 0 {
            HStack(spacing: 4) {
              Image(systemName: "exclamationmark.triangle.fill")
                .font(.caption2)
              Text("\(context.state.pendingApprovals)")
                .font(.caption.monospacedDigit().weight(.bold))
            }
            .foregroundStyle(PsiWidgetPalette.amber)
            .padding(.horizontal, 7)
            .padding(.vertical, 3)
            .background(PsiWidgetPalette.amberSurface, in: Capsule())
          } else {
            Text(phaseBadgeText(context.state.phase))
              .font(.caption2.monospaced().weight(.bold))
              .foregroundStyle(accent)
              .padding(.horizontal, 7)
              .padding(.vertical, 3)
              .background(
                (needsAttention ? PsiWidgetPalette.amberSurface : PsiWidgetPalette.cyanSurface),
                in: Capsule()
              )
          }
        }

        DynamicIslandExpandedRegion(.bottom) {
          VStack(alignment: .leading, spacing: 4) {
            Text(context.attributes.title)
              .font(.subheadline.weight(.bold))
              .foregroundStyle(PsiWidgetPalette.textPrimary)
              .lineLimit(1)

            HStack(spacing: 6) {
              Image(systemName: statusSymbol(for: context.state))
                .font(.caption2)
                .foregroundStyle(accent)
              Text(context.state.toolSummary.isEmpty ? "Working..." : context.state.toolSummary)
                .font(.caption.monospaced())
                .foregroundStyle(PsiWidgetPalette.textSecondary)
                .lineLimit(1)
              Spacer(minLength: 4)
              Text(context.state.updatedAt, style: .relative)
                .font(.caption2.monospacedDigit())
                .foregroundStyle(PsiWidgetPalette.textMuted)
            }
          }
          .padding(.top, 2)
        }
      } compactLeading: {
        HStack(spacing: 4) {
          Image(systemName: statusSymbol(for: context.state))
            .font(.caption2.weight(.bold))
            .foregroundStyle(accent)
        }
      } compactTrailing: {
        if context.state.pendingApprovals > 0 {
          Text("\(context.state.pendingApprovals)")
            .font(.caption2.monospacedDigit().weight(.bold))
            .foregroundStyle(PsiWidgetPalette.amber)
        } else {
          Text(shortPhaseLabel(context.state.phase))
            .font(.caption2.monospaced().weight(.semibold))
            .foregroundStyle(accent)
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

  private func isAttentionPhase(_ state: PsiAgentActivityAttributes.ContentState) -> Bool {
    if state.pendingApprovals > 0 { return true }
    let normalized = state.phase.lowercased()
    return normalized == "needs_input"
      || normalized == "waiting"
      || normalized == "approval"
      || normalized == "blocked"
      || normalized == "error"
  }

  private func accentColor(for state: PsiAgentActivityAttributes.ContentState) -> Color {
    isAttentionPhase(state) ? PsiWidgetPalette.amber : PsiWidgetPalette.cyan
  }

  private func statusSymbol(for state: PsiAgentActivityAttributes.ContentState) -> String {
    if state.pendingApprovals > 0 { return "exclamationmark.triangle.fill" }
    switch state.phase.lowercased() {
    case "needs_input", "waiting", "approval":
      return "hand.raised.fill"
    case "settled", "done", "completed":
      return "checkmark.circle.fill"
    case "error", "failed":
      return "xmark.octagon.fill"
    default:
      return "bolt.fill"
    }
  }

  private func phaseBadgeText(_ phase: String) -> String {
    switch phase.lowercased() {
    case "needs_input", "waiting", "approval":
      return "NEEDS INPUT"
    case "settled", "done", "completed":
      return "SETTLED"
    case "error", "failed":
      return "ERROR"
    default:
      return "ACTIVE"
    }
  }

  private func shortPhaseLabel(_ phase: String) -> String {
    switch phase.lowercased() {
    case "needs_input", "waiting", "approval":
      return "WAIT"
    case "settled", "done", "completed":
      return "DONE"
    case "error", "failed":
      return "ERR"
    default:
      return "RUN"
    }
  }

  private func sessionDeepLink(for sessionId: String) -> URL {
    let encoded = sessionId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? sessionId
    return URL(string: "psionic://session/\(encoded)") ?? URL(string: "psionic://inbox")!
  }
}

private struct PsiLockScreenLiveActivityView: View {
  let attributes: PsiAgentActivityAttributes
  let state: PsiAgentActivityAttributes.ContentState

  private var needsAttention: Bool {
    if state.pendingApprovals > 0 { return true }
    let normalized = state.phase.lowercased()
    return normalized == "needs_input"
      || normalized == "waiting"
      || normalized == "approval"
      || normalized == "error"
  }

  private var accent: Color {
    needsAttention ? PsiWidgetPalette.amber : PsiWidgetPalette.cyan
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      HStack(alignment: .center, spacing: 8) {
        HStack(spacing: 6) {
          Circle()
            .fill(accent)
            .frame(width: 8, height: 8)
          Text("PSIONIC")
            .font(.caption2.monospaced().weight(.bold))
            .foregroundStyle(accent)
          Text("•")
            .font(.caption2)
            .foregroundStyle(PsiWidgetPalette.textMuted)
          Text(attributes.hostName)
            .font(.caption2.monospaced().weight(.semibold))
            .foregroundStyle(PsiWidgetPalette.textSecondary)
            .lineLimit(1)
        }

        Spacer(minLength: 4)

        if state.pendingApprovals > 0 {
          HStack(spacing: 4) {
            Image(systemName: "exclamationmark.triangle.fill")
              .font(.caption2)
            Text("\(state.pendingApprovals) APPROVAL\(state.pendingApprovals == 1 ? "" : "S")")
              .font(.caption2.monospaced().weight(.bold))
          }
          .foregroundStyle(PsiWidgetPalette.amber)
          .padding(.horizontal, 8)
          .padding(.vertical, 3)
          .background(PsiWidgetPalette.amberSurface, in: Capsule())
        } else {
          Text(state.updatedAt, style: .relative)
            .font(.caption2.monospacedDigit())
            .foregroundStyle(PsiWidgetPalette.textMuted)
        }
      }

      Text(attributes.title)
        .font(.headline.weight(.bold))
        .foregroundStyle(PsiWidgetPalette.textPrimary)
        .lineLimit(1)

      HStack(spacing: 6) {
        Image(systemName: needsAttention ? "hand.raised.fill" : "terminal.fill")
          .font(.caption)
          .foregroundStyle(accent)
        Text(state.toolSummary.isEmpty ? "Agent running..." : state.toolSummary)
          .font(.caption.monospaced())
          .foregroundStyle(PsiWidgetPalette.textSecondary)
          .lineLimit(1)
        Spacer(minLength: 0)
      }
      .padding(.horizontal, 10)
      .padding(.vertical, 7)
      .background(PsiWidgetPalette.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
      .overlay(
        RoundedRectangle(cornerRadius: 10, style: .continuous)
          .stroke(PsiWidgetPalette.border, lineWidth: 1)
      )
    }
    .padding(14)
    .background(PsiWidgetPalette.oledBlack)
  }
}
