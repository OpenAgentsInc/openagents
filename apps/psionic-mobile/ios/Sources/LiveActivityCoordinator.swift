import ActivityKit
import Foundation

/// Coordinates Lock Screen & Dynamic Island Live Activities (`#15047`) with
/// native `1.5 s` streaming throttle and `25 s` post-completion hold.
@MainActor
final class LiveActivityCoordinator {
    static let throttleIntervalSec: TimeInterval = 1.5
    static let completionHoldNanoseconds: UInt64 = 25_000_000_000

    private var activeActivities: [String: Activity<PsionicTurnActivityAttributes>] = [:]
    private var lastUpdateAtBySession: [String: TimeInterval] = [:]
    private var lastPhaseBySession: [String: String] = [:]
    private var holdTasksBySession: [String: Task<Void, Never>] = [:]

    func update(
        sessionID: String,
        hostId: String?,
        title: String,
        phase: String,
        stepLabel: String?,
        stepNumber: Int,
        totalSteps: Int,
        deepLinkUrl: String?
    ) async -> [String: Any] {
        let cleanSessionId = sessionID.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleanSessionId.isEmpty else {
            return ["ok": false, "activityActive": false]
        }

        holdTasksBySession[cleanSessionId]?.cancel()
        holdTasksBySession.removeValue(forKey: cleanSessionId)

        let effectiveDeepLink = (deepLinkUrl?.trimmingCharacters(in: .whitespacesAndNewlines)).flatMap {
            $0.isEmpty ? nil : $0
        } ?? Self.makeDeepLink(sessionID: cleanSessionId, hostId: hostId)

        if phase == "dismiss" {
            await endActivity(sessionID: cleanSessionId, state: nil)
            return ["ok": true, "activityActive": false, "throttled": false]
        }

        let now = ProcessInfo.processInfo.systemUptime
        let previousPhase = lastPhaseBySession[cleanSessionId]
        let lastSent = lastUpdateAtBySession[cleanSessionId] ?? -.greatestFiniteMagnitude
        if phase == "running", previousPhase == "running", (now - lastSent) < Self.throttleIntervalSec {
            return ["ok": true, "activityActive": activeActivities[cleanSessionId] != nil, "throttled": true]
        }

        lastUpdateAtBySession[cleanSessionId] = now
        lastPhaseBySession[cleanSessionId] = phase

        let state = PsionicTurnActivityAttributes.ContentState(
            phase: phase,
            stepLabel: stepLabel?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false
                ? stepLabel!
                : Self.defaultStepLabel(for: phase),
            stepNumber: max(0, stepNumber),
            totalSteps: max(0, totalSteps),
            updatedAtEpochSec: Int(Date().timeIntervalSince1970)
        )

        guard ActivityAuthorizationInfo().areActivitiesEnabled else {
            scheduleCompletionHoldIfNeeded(sessionID: cleanSessionId, phase: phase, finalState: state)
            return ["ok": true, "activityActive": false, "throttled": false]
        }

        let content = ActivityContent(
            state: state,
            staleDate: Date().addingTimeInterval(phase == "running" ? 120 : 30)
        )

        if let existing = activeActivities[cleanSessionId] {
            await existing.update(content)
        } else {
            let attributes = PsionicTurnActivityAttributes(
                sessionID: cleanSessionId,
                hostId: hostId,
                threadTitle: title.isEmpty ? "Psionic session" : title,
                deepLinkUrl: effectiveDeepLink
            )
            if let created = try? Activity.request(
                attributes: attributes,
                content: content,
                pushType: nil
            ) {
                activeActivities[cleanSessionId] = created
            }
        }

        scheduleCompletionHoldIfNeeded(sessionID: cleanSessionId, phase: phase, finalState: state)
        return [
            "ok": true,
            "activityActive": activeActivities[cleanSessionId] != nil,
            "throttled": false
        ]
    }

    private func scheduleCompletionHoldIfNeeded(
        sessionID: String,
        phase: String,
        finalState: PsionicTurnActivityAttributes.ContentState
    ) {
        guard phase == "completed" || phase == "error" else { return }
        holdTasksBySession[sessionID] = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: Self.completionHoldNanoseconds)
            guard !Task.isCancelled else { return }
            await self?.endActivity(sessionID: sessionID, state: finalState)
        }
    }

    private func endActivity(
        sessionID: String,
        state: PsionicTurnActivityAttributes.ContentState?
    ) async {
        lastPhaseBySession.removeValue(forKey: sessionID)
        lastUpdateAtBySession.removeValue(forKey: sessionID)
        guard let existing = activeActivities.removeValue(forKey: sessionID) else { return }
        if let state {
            let content = ActivityContent(state: state, staleDate: nil)
            await existing.end(content, dismissalPolicy: .immediate)
        } else {
            await existing.end(nil, dismissalPolicy: .immediate)
        }
    }

    static func makeDeepLink(sessionID: String, hostId: String?) -> String {
        var comps = URLComponents()
        comps.scheme = "psioniccode"
        comps.host = "session"
        var items = [URLQueryItem(name: "sessionID", value: sessionID)]
        if let hostId, !hostId.isEmpty {
            items.append(URLQueryItem(name: "hostId", value: hostId))
        }
        comps.queryItems = items
        return comps.string ?? "psioniccode://session"
    }

    private static func defaultStepLabel(for phase: String) -> String {
        switch phase {
        case "waiting_approval":
            return "Approval needed"
        case "completed":
            return "Turn complete"
        case "error":
            return "Turn stopped"
        default:
            return "Working"
        }
    }
}
