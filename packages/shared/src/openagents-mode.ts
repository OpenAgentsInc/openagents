import * as Schema from "effect/Schema"

/**
 * Unified OpenAgents `Local | Cloud` mode contract (`openagents.mode.state.v1`, #14601 U1).
 *
 * Pure TypeScript / Effect Schema mirror of `#authority runtime/agent/mode-authority.coax`
 * (`OA_MODE_LOCAL = 0`, `OA_MODE_CLOUD = 1`) plus the truthful turn status formatter
 * (`docs/architecture/2026-12-08-openagents-unified-local-cloud-spec.md` §4.1).
 *
 * Strictly USD credits in v1.0 UI (zero Bitcoin/sats/Wallet strings).
 */

export const OPENAGENTS_MODE_STATE_SCHEMA_ID = "openagents.mode.state.v1" as const

export const OpenAgentsModeSchema = Schema.Literals(["local", "cloud"])
export type OpenAgentsMode = typeof OpenAgentsModeSchema.Type

export const CANONICAL_CLOUD_SYNC_EGRESS_ACTION = "cloud_sync" as const

export const OpenAgentsModeEgressActionSchema = Schema.Literals([
  "cloud_sync",
  "convex_sync",
  "cloud_inference",
  "cloud_tools",
  "workos_refresh",
  "relay_dial",
  "byo_delegate",
  "local_to_cloud_promote"
])
export type OpenAgentsModeEgressAction = typeof OpenAgentsModeEgressActionSchema.Type

export const OpenAgentsModeStateSchema = Schema.Struct({
  schema: Schema.optional(Schema.Literal(OPENAGENTS_MODE_STATE_SCHEMA_ID)),
  mode: OpenAgentsModeSchema,
  authenticated: Schema.Boolean,
  explicitUserP2p: Schema.Boolean,
  explicitByoEnabled: Schema.Boolean,
  syncOptIn: Schema.Boolean,
  usdBalanceMicros: Schema.Number,
  offlineForced: Schema.Boolean
})
export type OpenAgentsModeState = typeof OpenAgentsModeStateSchema.Type

export const DEFAULT_LOCAL_OPENAGENTS_MODE_STATE: OpenAgentsModeState = {
  schema: OPENAGENTS_MODE_STATE_SCHEMA_ID,
  mode: "local",
  authenticated: false,
  explicitUserP2p: false,
  explicitByoEnabled: false,
  syncOptIn: false,
  usdBalanceMicros: 0,
  offlineForced: false
}

/**
 * Normalizes any raw mode string to `"local" | "cloud"`, failing closed to `"local"`.
 * Accepts legacy `"pro"` as `"cloud"` for smooth Wave T0/T1 interoperability.
 */
export function normalizeOpenAgentsMode(raw: unknown): OpenAgentsMode {
  if (raw === "cloud" || raw === "pro") return "cloud"
  return "local"
}

export function openAgentsModeToRuntimeTrack(mode: OpenAgentsMode): "local" | "pro" {
  return mode === "cloud" ? "pro" : "local"
}

export function runtimeTrackToOpenAgentsMode(track: unknown): OpenAgentsMode {
  return track === "pro" || track === "cloud" ? "cloud" : "local"
}

export interface ModeEgressOptions {
  readonly explicitUserP2p?: boolean | undefined
  readonly explicitByoEnabled?: boolean | undefined
  readonly hasAuth?: boolean | undefined
  readonly explicitConfirm?: boolean | undefined
  readonly offlineForced?: boolean | undefined
}

export interface ModeEgressDecision {
  readonly allowed: boolean
  readonly mode: OpenAgentsMode
  readonly action: string
  readonly reason: string
}

/**
 * Pure TypeScript parity evaluator mirroring `#authority runtime/agent/mode-authority.coax`:
 *   - `oa_mode_allow_cloud_sync(mode)` (`"cloud_sync"`, plus backward-compatible persisted wire alias `"convex_sync"`)
 *   - `oa_mode_allow_cloud_inference(mode)`
 *   - `oa_mode_allow_cloud_tools(mode)`
 *   - `oa_mode_allow_workos_refresh(mode)`
 *   - `oa_mode_allow_relay_dial(mode, explicit_user_p2p)`
 *   - `oa_mode_allow_byo_delegate(mode, explicit_byo_enabled)`
 *   - `oa_mode_admit_local_to_cloud_promote(has_auth, explicit_confirm)`
 *
 * Unknown modes, unknown actions, and `offlineForced: true` always fail closed.
 */
export function evaluateModeEgress(
  mode: OpenAgentsMode | string,
  action: OpenAgentsModeEgressAction | string,
  opts?: ModeEgressOptions
): ModeEgressDecision {
  if (mode !== "local" && mode !== "cloud") {
    return {
      allowed: false,
      mode: "local",
      action,
      reason: "unknown_mode_fail_closed"
    }
  }
  if (opts?.offlineForced === true) {
    return {
      allowed: false,
      mode,
      action,
      reason: "offline_forced"
    }
  }

  switch (action) {
    case "cloud_sync":
    case "convex_sync":
    case "cloud_inference":
    case "cloud_tools":
    case "workos_refresh": {
      const allowed = mode === "cloud"
      return {
        allowed,
        mode,
        action,
        reason: allowed ? "cloud_mode_allowed" : "local_mode_egress_blocked"
      }
    }
    case "relay_dial": {
      if (mode === "cloud") {
        return { allowed: true, mode, action, reason: "cloud_mode_allowed" }
      }
      const allowed = opts?.explicitUserP2p === true
      return {
        allowed,
        mode,
        action,
        reason: allowed ? "local_explicit_p2p_allowed" : "local_relay_dial_blocked"
      }
    }
    case "byo_delegate": {
      const allowed = opts?.explicitByoEnabled === true
      return {
        allowed,
        mode,
        action,
        reason: allowed ? "byo_delegate_enabled" : "byo_delegate_disabled"
      }
    }
    case "local_to_cloud_promote": {
      const hasAuth = opts?.hasAuth === true
      const explicitConfirm = opts?.explicitConfirm === true
      const allowed = hasAuth && explicitConfirm
      return {
        allowed,
        mode,
        action,
        reason: allowed
          ? "promote_admitted"
          : !hasAuth
            ? "promote_requires_auth"
            : "promote_requires_confirm"
      }
    }
    default:
      return {
        allowed: false,
        mode,
        action,
        reason: "unknown_action_fail_closed"
      }
  }
}

export interface OpenAgentsTurnStatusInput {
  readonly mode: OpenAgentsMode
  /** Local engine label (defaults to `"Agent Q"`). */
  readonly engineLabel?: string | undefined
  /** True when the turn resolved via Local Fast-Path (R0-R2). */
  readonly instant?: boolean | undefined
  /** Observed latency in milliseconds for Local Instant turns. */
  readonly latencyMs?: number | undefined
  /** Post-route target chosen by One Router in Cloud mode (e.g. `"Coder / Mac Studio"`). */
  readonly routedTarget?: string | undefined
  /** Metered USD cost in micros (`1 USD = 1_000_000 micros`); always `$0.00` in Local mode. */
  readonly costUsdMicros?: number | undefined
}

function formatUsdMicros(micros: number): string {
  const safe = Number.isFinite(micros) && micros > 0 ? micros : 0
  const dollars = safe / 1_000_000
  return `$${dollars.toFixed(2)}`
}

/**
 * Formats the subtle Darklit turn status line (`DESIGN-BIBLE.md` / Unified Local-Cloud Spec §4.1):
 *   - `Local · Agent Q · $0.00`
 *   - `Local · Instant · 1ms · $0.00`
 *   - `Cloud · Routed -> <target>`
 *   - `Cloud · Routed -> <target> · $0.02` (when metered USD cost > 0 is present)
 *   - `Cloud · $0.02` (when metered USD cost > 0 without a named target)
 */
export function formatOpenAgentsTurnStatus(input: OpenAgentsTurnStatusInput): string {
  if (input.mode === "local") {
    if (input.instant === true) {
      const ms =
        typeof input.latencyMs === "number" && Number.isFinite(input.latencyMs)
          ? Math.max(0, Math.round(input.latencyMs))
          : 0
      return `Local · Instant · ${ms}ms · $0.00`
    }
    const engine = input.engineLabel?.trim() || "Agent Q"
    return `Local · ${engine} · $0.00`
  }

  const target = input.routedTarget?.trim() ?? ""
  const hasCost =
    typeof input.costUsdMicros === "number" &&
    Number.isFinite(input.costUsdMicros) &&
    input.costUsdMicros > 0
  if (target.length > 0 && hasCost) {
    return `Cloud · Routed -> ${target} · ${formatUsdMicros(input.costUsdMicros!)}`
  }
  if (target.length > 0) {
    return `Cloud · Routed -> ${target}`
  }
  if (hasCost) {
    return `Cloud · ${formatUsdMicros(input.costUsdMicros!)}`
  }
  return "Cloud · Routed -> OpenAgents"
}
