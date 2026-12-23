import ActivityKit
import Foundation

struct PsionicTurnActivityAttributes: ActivityAttributes {
    public struct ContentState: Codable, Hashable {
        var phase: String
        var stepLabel: String
        var stepNumber: Int
        var totalSteps: Int
        var updatedAtEpochSec: Int
    }

    var sessionID: String
    var hostId: String?
    var threadTitle: String
    var deepLinkUrl: String
}
