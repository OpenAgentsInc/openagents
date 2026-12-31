#if canImport(ActivityKit)
public import ActivityKit
public import Foundation

/// ActivityKit attributes for a live OpenAgents turn rendered on the Lock Screen
/// and Dynamic Island (`com.openagents.app.LiveActivity`).
///
/// Kept wire-identical to `ios/OpenAgentsWidgets/OpenAgentsLiveActivity.swift` so
/// the host app and Widget Extension stay decoupled with zero Nitro C++ bloat in
/// the Widget Extension process.
@available(iOS 16.2, *)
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
#endif
