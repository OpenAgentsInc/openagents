import ActivityKit
import SwiftUI
import WidgetKit

@main
struct PsionicLiveActivityBundle: WidgetBundle {
    var body: some Widget {
        PsionicTurnLiveActivityWidget()
    }
}

struct PsionicTurnLiveActivityWidget: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: PsionicTurnActivityAttributes.self) { context in
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 8) {
                    Image(systemName: Self.phaseSymbol(for: context.state.phase))
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundStyle(.white)
                    Text(Self.phaseTitle(for: context.state.phase))
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(.white)
                    Spacer()
                    if context.state.totalSteps > 0 {
                        Text("\(context.state.stepNumber)/\(context.state.totalSteps)")
                            .font(.system(size: 12, weight: .medium).monospacedDigit())
                            .foregroundStyle(.white.opacity(0.68))
                    }
                }
                Text(context.attributes.threadTitle)
                    .font(.system(size: 14, weight: .medium))
                    .foregroundStyle(.white.opacity(0.92))
                    .lineLimit(1)
                    .privacySensitive()
                Text(context.state.stepLabel)
                    .font(.system(size: 12, weight: .regular))
                    .foregroundStyle(.white.opacity(0.68))
                    .lineLimit(1)
                    .privacySensitive()
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
            .activityBackgroundTint(.black)
            .activitySystemActionForegroundColor(.white)
            .widgetURL(URL(string: context.attributes.deepLinkUrl))
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    HStack(spacing: 6) {
                        Image(systemName: Self.phaseSymbol(for: context.state.phase))
                            .font(.system(size: 13, weight: .semibold))
                        Text(Self.phaseTitle(for: context.state.phase))
                            .font(.system(size: 13, weight: .semibold))
                    }
                    .foregroundStyle(.white)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    if context.state.totalSteps > 0 {
                        Text("\(context.state.stepNumber)/\(context.state.totalSteps)")
                            .font(.system(size: 12, weight: .medium).monospacedDigit())
                            .foregroundStyle(.white.opacity(0.72))
                    }
                }
                DynamicIslandExpandedRegion(.bottom) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(context.attributes.threadTitle)
                            .font(.system(size: 13, weight: .medium))
                            .foregroundStyle(.white)
                            .lineLimit(1)
                            .privacySensitive()
                        Text(context.state.stepLabel)
                            .font(.system(size: 12))
                            .foregroundStyle(.white.opacity(0.72))
                            .lineLimit(1)
                            .privacySensitive()
                    }
                }
            } compactLeading: {
                Image(systemName: Self.phaseSymbol(for: context.state.phase))
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(.white)
            } compactTrailing: {
                if context.state.totalSteps > 0 {
                    Text("\(context.state.stepNumber)/\(context.state.totalSteps)")
                        .font(.system(size: 11, weight: .medium).monospacedDigit())
                        .foregroundStyle(.white)
                } else {
                    Text(Self.shortPhaseLabel(for: context.state.phase))
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(.white)
                }
            } minimal: {
                Image(systemName: Self.phaseSymbol(for: context.state.phase))
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(.white)
            }
            .widgetURL(URL(string: context.attributes.deepLinkUrl))
            .keylineTint(.white.opacity(0.24))
        }
    }

    private static func phaseSymbol(for phase: String) -> String {
        switch phase {
        case "waiting_approval":
            return "hand.raised.fill"
        case "completed":
            return "checkmark.circle.fill"
        case "error":
            return "exclamationmark.triangle.fill"
        default:
            return "waveform"
        }
    }

    private static func phaseTitle(for phase: String) -> String {
        switch phase {
        case "waiting_approval":
            return "Approval needed"
        case "completed":
            return "Completed"
        case "error":
            return "Stopped"
        default:
            return "Running"
        }
    }

    private static func shortPhaseLabel(for phase: String) -> String {
        switch phase {
        case "waiting_approval":
            return "Review"
        case "completed":
            return "Done"
        case "error":
            return "Stop"
        default:
            return "Live"
        }
    }
}
