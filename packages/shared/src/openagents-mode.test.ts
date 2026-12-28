import * as Schema from "effect/Schema"
import { describe, expect, it } from "vitest"
import {
  CANONICAL_CLOUD_SYNC_EGRESS_ACTION,
  DEFAULT_LOCAL_OPENAGENTS_MODE_STATE,
  OPENAGENTS_MODE_STATE_SCHEMA_ID,
  OpenAgentsModeEgressActionSchema,
  OpenAgentsModeSchema,
  OpenAgentsModeStateSchema,
  evaluateModeEgress,
  formatOpenAgentsTurnStatus,
  normalizeOpenAgentsMode,
  openAgentsModeToRuntimeTrack,
  runtimeTrackToOpenAgentsMode
} from "./openagents-mode.ts"

describe("openagents-mode (#14601 U1)", () => {
  it("validates OpenAgentsModeSchema and OpenAgentsModeStateSchema", () => {
    const decodeMode = Schema.decodeUnknownSync(OpenAgentsModeSchema)
    expect(decodeMode("local")).toBe("local")
    expect(decodeMode("cloud")).toBe("cloud")
    expect(() => decodeMode("pro")).toThrow()
    expect(() => decodeMode("")).toThrow()

    const decodeAction = Schema.decodeUnknownSync(OpenAgentsModeEgressActionSchema)
    expect(CANONICAL_CLOUD_SYNC_EGRESS_ACTION).toBe("cloud_sync")
    expect(decodeAction("cloud_sync")).toBe("cloud_sync")
    expect(decodeAction("convex_sync")).toBe("convex_sync")
    expect(() => decodeAction("invalid_sync")).toThrow()

    const decodeState = Schema.decodeUnknownSync(OpenAgentsModeStateSchema)
    const parsed = decodeState(DEFAULT_LOCAL_OPENAGENTS_MODE_STATE)
    expect(parsed.schema).toBe(OPENAGENTS_MODE_STATE_SCHEMA_ID)
    expect(parsed.mode).toBe("local")
    expect(parsed.usdBalanceMicros).toBe(0)
    expect(parsed.syncOptIn).toBe(false)
    expect(parsed.offlineForced).toBe(false)
  })

  it("normalizes modes fail-closed and maps cleanly to/from legacy RuntimeTrack", () => {
    expect(normalizeOpenAgentsMode("local")).toBe("local")
    expect(normalizeOpenAgentsMode("cloud")).toBe("cloud")
    expect(normalizeOpenAgentsMode("pro")).toBe("cloud")
    expect(normalizeOpenAgentsMode("invalid")).toBe("local")
    expect(normalizeOpenAgentsMode(undefined)).toBe("local")

    expect(openAgentsModeToRuntimeTrack("local")).toBe("local")
    expect(openAgentsModeToRuntimeTrack("cloud")).toBe("pro")
    expect(runtimeTrackToOpenAgentsMode("local")).toBe("local")
    expect(runtimeTrackToOpenAgentsMode("pro")).toBe("cloud")
    expect(runtimeTrackToOpenAgentsMode("cloud")).toBe("cloud")
    expect(runtimeTrackToOpenAgentsMode(null)).toBe("local")
  })

  it("mirrors #authority mode-authority.coax egress predicates exhaustively", () => {
    // Cloud-only actions unconditionally denied in Local and allowed in Cloud
    // ("cloud_sync" canonical + "convex_sync" backward-compatible persisted wire alias)
    for (const action of [
      "cloud_sync",
      "convex_sync",
      "cloud_inference",
      "cloud_tools",
      "workos_refresh"
    ] as const) {
      expect(evaluateModeEgress("local", action).allowed).toBe(false)
      expect(evaluateModeEgress("cloud", action).allowed).toBe(true)
      expect(evaluateModeEgress("cloud", action, { offlineForced: true }).allowed).toBe(false)
      expect(evaluateModeEgress("unknown", action).allowed).toBe(false)
    }
    expect(evaluateModeEgress("cloud", "cloud_sync").reason).toBe(
      evaluateModeEgress("cloud", "convex_sync").reason
    )
    expect(evaluateModeEgress("local", "cloud_sync").reason).toBe(
      evaluateModeEgress("local", "convex_sync").reason
    )

    // Relay dial: Cloud OR Local with explicitUserP2p
    expect(evaluateModeEgress("local", "relay_dial").allowed).toBe(false)
    expect(evaluateModeEgress("local", "relay_dial", { explicitUserP2p: false }).allowed).toBe(false)
    expect(evaluateModeEgress("local", "relay_dial", { explicitUserP2p: true }).allowed).toBe(true)
    expect(evaluateModeEgress("cloud", "relay_dial", { explicitUserP2p: false }).allowed).toBe(true)
    expect(evaluateModeEgress("cloud", "relay_dial", { explicitUserP2p: true }).allowed).toBe(true)
    expect(evaluateModeEgress("invalid", "relay_dial", { explicitUserP2p: true }).allowed).toBe(false)

    // BYO delegate: allowed in valid modes when explicitByoEnabled
    expect(evaluateModeEgress("local", "byo_delegate").allowed).toBe(false)
    expect(evaluateModeEgress("local", "byo_delegate", { explicitByoEnabled: true }).allowed).toBe(true)
    expect(evaluateModeEgress("cloud", "byo_delegate", { explicitByoEnabled: false }).allowed).toBe(false)
    expect(evaluateModeEgress("cloud", "byo_delegate", { explicitByoEnabled: true }).allowed).toBe(true)
    expect(evaluateModeEgress("invalid", "byo_delegate", { explicitByoEnabled: true }).allowed).toBe(false)

    // Local -> Cloud promotion: requires both hasAuth and explicitConfirm
    expect(
      evaluateModeEgress("local", "local_to_cloud_promote", {
        hasAuth: false,
        explicitConfirm: false
      }).allowed
    ).toBe(false)
    expect(
      evaluateModeEgress("local", "local_to_cloud_promote", {
        hasAuth: true,
        explicitConfirm: false
      }).allowed
    ).toBe(false)
    expect(
      evaluateModeEgress("local", "local_to_cloud_promote", {
        hasAuth: false,
        explicitConfirm: true
      }).allowed
    ).toBe(false)
    expect(
      evaluateModeEgress("local", "local_to_cloud_promote", {
        hasAuth: true,
        explicitConfirm: true
      }).allowed
    ).toBe(true)

    // Unknown action fails closed
    expect(evaluateModeEgress("cloud", "unknown_egress_action").allowed).toBe(false)
  })

  it("formats truthful Local and Cloud turn status lines using USD only", () => {
    expect(formatOpenAgentsTurnStatus({ mode: "local" })).toBe("Local · Agent Q · $0.00")
    expect(
      formatOpenAgentsTurnStatus({ mode: "local", instant: true, latencyMs: 1 })
    ).toBe("Local · Instant · 1ms · $0.00")
    expect(
      formatOpenAgentsTurnStatus({ mode: "local", instant: true, latencyMs: 4.6 })
    ).toBe("Local · Instant · 5ms · $0.00")
    expect(
      formatOpenAgentsTurnStatus({ mode: "local", costUsdMicros: 50_000 })
    ).toBe("Local · Agent Q · $0.00")

    expect(
      formatOpenAgentsTurnStatus({ mode: "cloud", routedTarget: "Coder / Mac Studio" })
    ).toBe("Cloud · Routed -> Coder / Mac Studio")
    expect(
      formatOpenAgentsTurnStatus({
        mode: "cloud",
        routedTarget: "Coder / Mac Studio",
        costUsdMicros: 20_000
      })
    ).toBe("Cloud · Routed -> Coder / Mac Studio · $0.02")
    expect(
      formatOpenAgentsTurnStatus({ mode: "cloud", costUsdMicros: 20_000 })
    ).toBe("Cloud · $0.02")
    expect(formatOpenAgentsTurnStatus({ mode: "cloud" })).toBe("Cloud · Routed -> OpenAgents")
  })
})
