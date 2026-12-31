/**
 * Layer 2 — Pluggable Subagent Harness SPI & Registry (Psionic Code v0.3+).
 *
 * Strictly imported via `#capabilities/delegates` (`delegates.live.ts`) so v0.2
 * `local-psionic` builds dead-code-eliminate 100% of this module (0 bytes).
 *
 * Unifies all subagent execution backends (`psionic-local`, `psionic-cloud`,
 * `antigravity-acp`, and extensible generic ACP harnesses) behind Psionic Code's
 * existing `SubagentSessionLike` (`Stream<ChatTurnEvent, { message: string }>`).
 */
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import type { CustomAgentProfile } from "../agents/customProfiles.ts"
import type { AgentId } from "../contracts/ids.ts"
import type { AgentPermissionMode } from "./permissions.ts"
import type { ReasoningEffortProfile } from "./preferences.ts"
import type { ChatEndpoint } from "./provider.ts"
import type { PsionicParentForkSnapshot, SubagentSessionLike, SubagentType } from "./subagent.ts"
import type { SessionTranscriptWriter } from "./transcript.ts"

export const BUILTIN_SUBAGENT_HARNESS_IDS = [
  "psionic-local",
  "psionic-cloud",
  "antigravity-acp"
] as const

export const BuiltInSubagentHarnessId = Schema.Literals(BUILTIN_SUBAGENT_HARNESS_IDS)
export type BuiltInSubagentHarnessId = typeof BuiltInSubagentHarnessId.Type

export const SubagentHarnessId = Schema.NonEmptyString
export type SubagentHarnessId = BuiltInSubagentHarnessId | (string & {})

export const SubagentBillingSource = Schema.Literals([
  "local-free",
  "openagents-credits",
  "antigravity-quota",
  "maple-subscription",
  "byok"
])
export type SubagentBillingSource = typeof SubagentBillingSource.Type

export const SubagentTaskTier = Schema.Literals(["easy", "standard", "escalate"])
export type SubagentTaskTier = typeof SubagentTaskTier.Type

export const SubagentExecutionModeHint = Schema.Literals([
  "default",
  "accept-edits",
  "auto",
  "plan"
])
export type SubagentExecutionModeHint = typeof SubagentExecutionModeHint.Type

export const SubagentHarnessTarget = Schema.Struct({
  harness: SubagentHarnessId,
  model: Schema.optionalKey(Schema.String),
  effort: Schema.optionalKey(Schema.Literals(["off", "low", "medium", "high", "xhigh", "auto"])),
  executionMode: Schema.optionalKey(SubagentExecutionModeHint)
})
export type SubagentHarnessTarget = typeof SubagentHarnessTarget.Type

export interface SubagentHarnessModelInfo {
  readonly id: string
  readonly label: string
  readonly aliases: ReadonlyArray<string>
}

export interface SubagentHarnessAvailability {
  readonly harness: SubagentHarnessId
  readonly displayName: string
  readonly ready: boolean
  readonly billingSource: SubagentBillingSource
  readonly models: ReadonlyArray<SubagentHarnessModelInfo>
  readonly statusSummary: string
  readonly unavailableReason?: string | undefined
  readonly creditsRemainingUsd?: number | undefined
  readonly quotaRemainingFraction?: number | undefined
  readonly quotaResetsAtMs?: number | undefined
}

export type SubagentHarnessErrorCode =
  | "unavailable"
  | "auth_required"
  | "insufficient_credits"
  | "quota_exhausted"
  | "policy_denied"
  | "spend_cap_reached"
  | "launch_failed"
  | "protocol_error"

declare const SubagentHarnessErrorBrand: unique symbol

export class SubagentHarnessError extends Schema.TaggedError<
  SubagentHarnessError,
  { readonly [SubagentHarnessErrorBrand]: typeof SubagentHarnessErrorBrand }
>()("SubagentHarnessError", {
  harness: Schema.String,
  code: Schema.Literals([
    "unavailable",
    "auth_required",
    "insufficient_credits",
    "quota_exhausted",
    "policy_denied",
    "spend_cap_reached",
    "launch_failed",
    "protocol_error"
  ]),
  message: Schema.String,
  retryable: Schema.optionalKey(Schema.Boolean),
  resetsAtMs: Schema.optionalKey(Schema.Number)
}) {}

export interface SubagentHarnessDispatchInput {
  readonly subagentId: AgentId
  readonly subagentType: SubagentType
  readonly customProfile?: CustomAgentProfile | undefined
  readonly description: string
  readonly prompt: string
  readonly target: SubagentHarnessTarget
  readonly cwd: string
  readonly worktreePath?: string | undefined
  readonly worktreeNotice?: string | undefined
  readonly permissionMode: AgentPermissionMode
  readonly maxTurns: number
  readonly parentForkSnapshot?: PsionicParentForkSnapshot | undefined
  readonly forkTurns?: number | undefined
  readonly evidenceBriefing?: string | undefined
  readonly resumeExternalSessionId?: string | undefined
  readonly maxSpendUsd?: number | undefined
  readonly sidechainWriter?: SessionTranscriptWriter | undefined
}

export interface SubagentHarnessSessionHandle {
  readonly session: SubagentSessionLike
  readonly resolvedHarness: SubagentHarnessId
  readonly resolvedModel: string
  readonly resolvedEffort: ReasoningEffortProfile
  readonly billingSource: SubagentBillingSource
  /** Present for local loopback endpoints requiring LocalEndpointSlotGate serialization. */
  readonly localEndpoint?: ChatEndpoint | undefined
  /** Optional external session ID (e.g. ACP sessionId) for follow-up `resume`. */
  readonly getExternalSessionId?: (() => string | undefined) | undefined
  /** Optional live USD spend reader for budget accounting and TUI badges. */
  readonly getEstimatedUsd?: (() => number) | undefined
  /** Optional quota/fallback notice for TUI display. */
  readonly quotaNotice?: string | undefined
  /** Guaranteed best-effort release hook called on normal finish, error, or abort. */
  readonly release?: (() => Effect.Effect<void>) | undefined
}

export interface SubagentHarnessAdapter {
  readonly id: SubagentHarnessId
  readonly displayName: string
  readonly billingSource: SubagentBillingSource
  readonly probeAvailability: () => Effect.Effect<SubagentHarnessAvailability>
  readonly createSession: (
    input: SubagentHarnessDispatchInput
  ) => Effect.Effect<SubagentHarnessSessionHandle, SubagentHarnessError>
}

export class SubagentHarnessRegistry {
  private readonly adapters = new Map<string, SubagentHarnessAdapter>()

  register(adapter: SubagentHarnessAdapter): void {
    this.adapters.set(adapter.id.trim().toLowerCase(), adapter)
  }

  unregister(id: string): boolean {
    return this.adapters.delete(id.trim().toLowerCase())
  }

  get(id: string): SubagentHarnessAdapter | undefined {
    return this.adapters.get(id.trim().toLowerCase())
  }

  list(): ReadonlyArray<SubagentHarnessAdapter> {
    return [...this.adapters.values()]
  }

  has(id: string): boolean {
    return this.adapters.has(id.trim().toLowerCase())
  }

  probeAll(): Effect.Effect<ReadonlyArray<SubagentHarnessAvailability>> {
    const adapters = this.list()
    return Effect.forEach(
      adapters,
      (adapter) =>
        adapter.probeAvailability().pipe(
          Effect.catchDefect((err: unknown) =>
            Effect.succeed<SubagentHarnessAvailability>({
              harness: adapter.id,
              displayName: adapter.displayName,
              ready: false,
              billingSource: adapter.billingSource,
              models: [],
              statusSummary: "Probe failed",
              unavailableReason: err instanceof Error ? err.message : String(err)
            })
          )
        ),
      { concurrency: "unbounded" }
    )
  }
}

export function isExternalSubagentHarness(harnessId: string): boolean {
  const lower = harnessId.trim().toLowerCase()
  return lower !== "psionic-local" && lower !== "psionic-cloud"
}

export function isPaidSubagentBilling(billingSource: SubagentBillingSource): boolean {
  return billingSource === "openagents-credits" || billingSource === "byok"
}

export function normalizeHarnessTargetAlias(raw: string): SubagentHarnessId {
  const lower = raw.trim().toLowerCase()
  if (lower === "local" || lower === "pq4a" || lower === "psionic-local") {
    return "psionic-local"
  }
  if (
    lower === "cloud" ||
    lower === "psionic-cloud" ||
    lower === "psionic-neon" ||
    lower === "openagents-cloud"
  ) {
    return "psionic-cloud"
  }
  if (
    lower === "antigravity" ||
    lower === "agy" ||
    lower === "antigravity-acp" ||
    lower === "agy-acp"
  ) {
    return "antigravity-acp"
  }
  if (lower === "maple" || lower === "maple-acp" || lower === "maple-agent") {
    return "maple-acp"
  }
  return raw.trim()
}
