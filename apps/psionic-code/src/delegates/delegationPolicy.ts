/**
 * Layer 2 — Durable, Agent-Updatable User Delegation Policy Store (Psionic Code v0.3+).
 *
 * Strictly imported via `#capabilities/delegates` (`delegates.live.ts`) so v0.2
 * `local-psionic` builds dead-code-eliminate 100% of this module (0 bytes).
 *
 * Precedence cascade (lowest to highest):
 *   default < user (~/.openagents/psionic-code/delegation-policy.json)
 *           < project (<gitRoot>/.openagents/delegation-policy.json)
 *           < session (in-memory runtime override)
 *           < managed (EnterpriseManagedPolicy ceiling; never widened by user/agent)
 *
 * Security invariant:
 *   Agent calls to `update_delegation_policy` are ONLY exposed to top-level sessions
 *   (`depth === 0`), and ANY trust- or spend-widening mutation (enabling paid credits,
 *   enabling external harness subprocesses, raising USD caps, relaxing confirmation, or
 *   disabling sensitive-data protection) MUST pass structured user approval confirmation
 *   unless explicitly running under `bypassPermissions`.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { resolveCanonicalGitRoot } from "../chat/memoryStore.ts"
import {
  normalizeToolApprovalDecision,
  type AgentPermissionMode,
  type StructuredToolApprovalHandler
} from "../chat/permissions.ts"
import {
  SubagentBillingSource,
  SubagentHarnessTarget,
  type SubagentHarnessAvailability
} from "../chat/subagentHarnesses.ts"
import { atomicWriteFileWithBackup, withFileLockSync } from "../runtime/trust.ts"
import type {
  WorkspaceTool,
  WorkspaceToolContext,
  WorkspaceToolOutput
} from "../tools/workspaceTools.ts"

export const GET_DELEGATION_POLICY_TOOL_NAME = "get_delegation_policy" as const
export const UPDATE_DELEGATION_POLICY_TOOL_NAME = "update_delegation_policy" as const

export const MAX_DELEGATION_STATEMENT_CHARS = 1_500
export const DEFAULT_PAID_SESSION_CAP_USD = 5.0
export const DEFAULT_PAID_SUBAGENT_CAP_USD = 1.5
export const DEFAULT_HYBRID_CLOUD_SESSION_CAP_USD = 25.0
export const DEFAULT_HYBRID_CLOUD_SUBAGENT_CAP_USD = 6.0
export const DEFAULT_ZERATUL_ESCALATE_MODEL = "google/gemini-4-neon"
export const DEFAULT_ZERATUL_DEEP_ESCALATE_MODEL = "google/gemini-4-carbon"

export const DelegationPolicyScope = Schema.Literals(["user", "project", "session"])
export type DelegationPolicyScope = typeof DelegationPolicyScope.Type

export const PaidConfirmationMode = Schema.Literals(["never", "first-in-session", "always"])
export type PaidConfirmationMode = typeof PaidConfirmationMode.Type

export const DelegationPolicyUpdatedBy = Schema.Literals([
  "default",
  "user",
  "agent",
  "cli",
  "managed"
])
export type DelegationPolicyUpdatedBy = typeof DelegationPolicyUpdatedBy.Type

export const DelegationGuardrails = Schema.Struct({
  allowPaidCredits: Schema.Boolean,
  allowExternalHarness: Schema.Boolean,
  maxSessionSpendUsd: Schema.optionalKey(Schema.Number),
  maxSubagentSpendUsd: Schema.optionalKey(Schema.Number),
  confirmBeforePaidEscalation: PaidConfirmationMode,
  blockEscalationOnSensitiveData: Schema.Boolean,
  preferredBillingOrder: Schema.Array(SubagentBillingSource)
})
export type DelegationGuardrails = typeof DelegationGuardrails.Type

export const DelegationDefaults = Schema.Struct({
  easyHarness: SubagentHarnessTarget,
  standardHarness: Schema.optionalKey(SubagentHarnessTarget),
  escalateHarness: SubagentHarnessTarget,
  deepEscalateHarness: Schema.optionalKey(SubagentHarnessTarget),
  fallbackChain: Schema.Array(SubagentHarnessTarget)
})
export type DelegationDefaults = typeof DelegationDefaults.Type

export const DelegationPolicy = Schema.Struct({
  version: Schema.Literal(1),
  statement: Schema.String,
  defaults: DelegationDefaults,
  guardrails: DelegationGuardrails,
  updatedAt: Schema.String,
  updatedBy: DelegationPolicyUpdatedBy,
  lastChangeReason: Schema.optionalKey(Schema.String),
  revision: Schema.Number
})
export type DelegationPolicy = typeof DelegationPolicy.Type

export interface DelegationManagedCeiling {
  readonly allowPaidCredits?: boolean | undefined
  readonly allowExternalHarness?: boolean | undefined
  readonly disallowedHarnesses?: ReadonlyArray<string> | undefined
  readonly maxSessionSpendUsdCeiling?: number | undefined
  readonly maxSubagentSpendUsdCeiling?: number | undefined
  readonly requireSensitiveDataBlock?: boolean | undefined
}

export const DelegationPolicyHistoryEntry = Schema.Struct({
  revision: Schema.Number,
  scope: DelegationPolicyScope,
  timestamp: Schema.String,
  updatedBy: DelegationPolicyUpdatedBy,
  reason: Schema.optionalKey(Schema.String),
  previousStatement: Schema.optionalKey(Schema.String),
  policy: DelegationPolicy
})
export type DelegationPolicyHistoryEntry = typeof DelegationPolicyHistoryEntry.Type

const DelegationPolicyJson = Schema.fromJsonString(DelegationPolicy)
const DelegationPolicyHistoryJson = Schema.fromJsonString(DelegationPolicyHistoryEntry)

export const DEFAULT_DELEGATION_POLICY: DelegationPolicy = {
  version: 1,
  statement:
    "Use the active local model for all subagents by default. Do not spend cloud credits or spawn external harnesses until the user explicitly opts in.",
  defaults: {
    easyHarness: { harness: "psionic-local", model: "inherit" },
    standardHarness: { harness: "psionic-local", model: "inherit" },
    escalateHarness: { harness: "psionic-local", model: "inherit" },
    fallbackChain: [{ harness: "psionic-local", model: "inherit" }]
  },
  guardrails: {
    allowPaidCredits: false,
    allowExternalHarness: false,
    maxSessionSpendUsd: DEFAULT_PAID_SESSION_CAP_USD,
    maxSubagentSpendUsd: DEFAULT_PAID_SUBAGENT_CAP_USD,
    confirmBeforePaidEscalation: "first-in-session",
    blockEscalationOnSensitiveData: true,
    preferredBillingOrder: [
      "local-free",
      "antigravity-quota",
      "maple-subscription",
      "openagents-credits",
      "byok"
    ]
  },
  updatedAt: "1970-01-01T00:00:00.000Z",
  updatedBy: "default",
  revision: 0
}

export interface DelegationPolicyPatch {
  readonly statement?: string | undefined
  readonly defaults?: Partial<DelegationDefaults> | undefined
  readonly guardrails?: Partial<DelegationGuardrails> | undefined
}

export interface PolicyWideningReport {
  readonly widensTrustOrSpend: boolean
  readonly reasons: ReadonlyArray<string>
}

const CONFIRM_STRICTNESS: Readonly<Record<PaidConfirmationMode, number>> = {
  always: 2,
  "first-in-session": 1,
  never: 0
}

/**
 * Detect whether applying `next` over `previous` widens trust, enables paid credit spend,
 * enables external subprocess execution, increases USD caps, relaxes paid confirmation,
 * or disables sensitive-data blocking.
 */
export function classifyPolicyMutationWidening(
  previous: DelegationPolicy,
  next: DelegationPolicy
): PolicyWideningReport {
  const reasons: Array<string> = []
  const prevG = previous.guardrails
  const nextG = next.guardrails

  if (!prevG.allowPaidCredits && nextG.allowPaidCredits) {
    reasons.push("Enables paid cloud credit spend (allowPaidCredits: false -> true)")
  }
  if (!prevG.allowExternalHarness && nextG.allowExternalHarness) {
    reasons.push(
      "Enables external agent subprocess harnesses (allowExternalHarness: false -> true)"
    )
  }

  const prevSessionCap = prevG.maxSessionSpendUsd
  const nextSessionCap = nextG.maxSessionSpendUsd
  if (prevSessionCap !== undefined && nextSessionCap === undefined && nextG.allowPaidCredits) {
    reasons.push(`Removes session USD spend cap (was $${prevSessionCap.toFixed(2)})`)
  } else if (
    prevSessionCap !== undefined &&
    nextSessionCap !== undefined &&
    nextSessionCap > prevSessionCap + 0.0001
  ) {
    reasons.push(
      `Raises session USD spend cap ($${prevSessionCap.toFixed(2)} -> $${nextSessionCap.toFixed(2)})`
    )
  }

  const prevSubCap = prevG.maxSubagentSpendUsd
  const nextSubCap = nextG.maxSubagentSpendUsd
  if (prevSubCap !== undefined && nextSubCap === undefined && nextG.allowPaidCredits) {
    reasons.push(`Removes per-subagent USD spend cap (was $${prevSubCap.toFixed(2)})`)
  } else if (
    prevSubCap !== undefined &&
    nextSubCap !== undefined &&
    nextSubCap > prevSubCap + 0.0001
  ) {
    reasons.push(
      `Raises per-subagent USD spend cap ($${prevSubCap.toFixed(2)} -> $${nextSubCap.toFixed(2)})`
    )
  }

  if (
    CONFIRM_STRICTNESS[nextG.confirmBeforePaidEscalation] <
    CONFIRM_STRICTNESS[prevG.confirmBeforePaidEscalation]
  ) {
    reasons.push(
      `Relaxes paid escalation confirmation (${prevG.confirmBeforePaidEscalation} -> ${nextG.confirmBeforePaidEscalation})`
    )
  }

  if (prevG.blockEscalationOnSensitiveData && !nextG.blockEscalationOnSensitiveData) {
    reasons.push("Disables sensitive-data / secret escalation block")
  }

  return {
    widensTrustOrSpend: reasons.length > 0,
    reasons
  }
}

export function resolveUserDelegationPolicyPath(homeDir: string = os.homedir()): string {
  return path.join(path.resolve(homeDir), ".openagents", "psionic-code", "delegation-policy.json")
}

export function resolveUserDelegationHistoryPath(homeDir: string = os.homedir()): string {
  return path.join(
    path.resolve(homeDir),
    ".openagents",
    "psionic-code",
    "delegation-policy.history.jsonl"
  )
}

export function resolveProjectDelegationPolicyPath(cwd: string): string {
  const root = resolveCanonicalGitRoot(cwd)
  return path.join(root, ".openagents", "delegation-policy.json")
}

export function resolveProjectDelegationHistoryPath(cwd: string): string {
  const root = resolveCanonicalGitRoot(cwd)
  return path.join(root, ".openagents", "delegation-policy.history.jsonl")
}

function readPolicyFile(filePath: string): DelegationPolicy | undefined {
  try {
    if (!fs.existsSync(filePath)) return undefined
    const raw = fs.readFileSync(filePath, "utf8")
    const decoded = Schema.decodeOption(DelegationPolicyJson)(raw)
    return Option.isSome(decoded) ? decoded.value : undefined
  } catch {
    return undefined
  }
}

function readHistoryFile(filePath: string): ReadonlyArray<DelegationPolicyHistoryEntry> {
  try {
    if (!fs.existsSync(filePath)) return []
    const lines = fs
      .readFileSync(filePath, "utf8")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0)
    const out: Array<DelegationPolicyHistoryEntry> = []
    for (const line of lines) {
      const decoded = Schema.decodeOption(DelegationPolicyHistoryJson)(line)
      if (Option.isSome(decoded)) out.push(decoded.value)
    }
    return out
  } catch {
    return []
  }
}

function appendHistoryFile(filePath: string, entry: DelegationPolicyHistoryEntry): void {
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const line = `${JSON.stringify(entry)}\n`
  fs.appendFileSync(filePath, line, { mode: 0o600 })
}

function clampCap(value: number | undefined, ceiling: number | undefined): number | undefined {
  if (ceiling === undefined) return value
  if (value === undefined) return ceiling
  return Math.min(value, ceiling)
}

export function applyManagedDelegationCeiling(
  policy: DelegationPolicy,
  ceiling: DelegationManagedCeiling | undefined
): DelegationPolicy {
  if (!ceiling) return policy
  const disallowed = new Set((ceiling.disallowedHarnesses ?? []).map((h) => h.trim().toLowerCase()))
  const filterTarget = (target: SubagentHarnessTarget): SubagentHarnessTarget =>
    disallowed.has(target.harness.trim().toLowerCase())
      ? { harness: "psionic-local", model: "inherit" }
      : target

  const nextAllowPaid =
    ceiling.allowPaidCredits === false ? false : policy.guardrails.allowPaidCredits
  const nextAllowExternal =
    ceiling.allowExternalHarness === false ? false : policy.guardrails.allowExternalHarness
  const nextBlockSensitive =
    ceiling.requireSensitiveDataBlock === true
      ? true
      : policy.guardrails.blockEscalationOnSensitiveData
  const nextSessionCap = clampCap(
    policy.guardrails.maxSessionSpendUsd,
    ceiling.maxSessionSpendUsdCeiling
  )
  const nextSubCap = clampCap(
    policy.guardrails.maxSubagentSpendUsd,
    ceiling.maxSubagentSpendUsdCeiling
  )

  const filteredFallback = policy.defaults.fallbackChain.filter(
    (t) => !disallowed.has(t.harness.trim().toLowerCase())
  )
  const fallbackChain =
    filteredFallback.length > 0
      ? filteredFallback
      : [{ harness: "psionic-local", model: "inherit" }]

  return {
    ...policy,
    defaults: {
      easyHarness: filterTarget(policy.defaults.easyHarness),
      ...(policy.defaults.standardHarness
        ? { standardHarness: filterTarget(policy.defaults.standardHarness) }
        : {}),
      escalateHarness: filterTarget(policy.defaults.escalateHarness),
      ...(policy.defaults.deepEscalateHarness
        ? { deepEscalateHarness: filterTarget(policy.defaults.deepEscalateHarness) }
        : {}),
      fallbackChain
    },
    guardrails: {
      ...policy.guardrails,
      allowPaidCredits: nextAllowPaid,
      allowExternalHarness: nextAllowExternal,
      blockEscalationOnSensitiveData: nextBlockSensitive,
      ...(nextSessionCap !== undefined ? { maxSessionSpendUsd: nextSessionCap } : {}),
      ...(nextSubCap !== undefined ? { maxSubagentSpendUsd: nextSubCap } : {})
    }
  }
}

export interface EffectiveDelegationPolicySnapshot {
  readonly policy: DelegationPolicy
  readonly activeScope: DelegationPolicyScope | "default"
  readonly managedClamped: boolean
  readonly layers: {
    readonly user?: DelegationPolicy | undefined
    readonly project?: DelegationPolicy | undefined
    readonly session?: DelegationPolicy | undefined
    readonly managed?: DelegationManagedCeiling | undefined
  }
}

export interface AuthenticatedCloudDefaultPolicyInput {
  readonly snapshot: EffectiveDelegationPolicySnapshot
  readonly hasCloudAuth: boolean
  readonly mode: string
  readonly parentProvider: string
  readonly parentModel: string
}

function isZeratulOrPq4aModel(model: string): boolean {
  const lower = model.trim().toLowerCase()
  return (
    lower === "psionic/zeratul" ||
    lower === "zeratul" ||
    lower === "pq4a" ||
    lower === "local/pq4a" ||
    lower === "openagents/pq4a" ||
    lower.includes("pq4a") ||
    lower.includes("qwen4-35b")
  )
}

/**
 * Derive the live runtime effective delegation policy when no user/project/session override
 * has been customized yet (`activeScope === "default"`).
 *
 * - Offline / `--mode local` / unauthenticated / enterprise-blocked sessions remain strictly
 *   fail-closed (`psionic-local`, `allowPaidCredits: false`).
 * - Authenticated OpenAgents Cloud sessions (including Zeratul running System 1 on local Metal
 *   or Cloud TEE `openagents/pq4a`) automatically unlock hybrid System-2 escalation to
 *   `google/gemini-4-neon` (high) and deep escalation to `google/gemini-4-carbon` (high) via
 *   `https://openagents.com/api/v1`, strictly clamped by any enterprise managed ceiling.
 */
export function buildAuthenticatedCloudDefaultDelegationPolicy(
  input: AuthenticatedCloudDefaultPolicyInput
): DelegationPolicy {
  const { snapshot, hasCloudAuth, mode, parentProvider, parentModel } = input
  if (snapshot.activeScope !== "default") {
    return snapshot.policy
  }
  const managed = snapshot.layers.managed
  if (managed?.allowPaidCredits === false) {
    return snapshot.policy
  }
  const parentIsAlreadyCloud = parentProvider === "openagents" || mode === "cloud"
  const canUseCloudHybrid = hasCloudAuth && mode !== "local"
  if (!parentIsAlreadyCloud && !canUseCloudHybrid) {
    return snapshot.policy
  }

  const parentIsZeratulSystem1 = isZeratulOrPq4aModel(parentModel)
  const useCloudForEasy = parentIsAlreadyCloud && !parentIsZeratulSystem1
  const escalateModel = useCloudForEasy ? parentModel : DEFAULT_ZERATUL_ESCALATE_MODEL
  const deepEscalateModel =
    useCloudForEasy && parentModel.toLowerCase().includes("carbon")
      ? parentModel
      : DEFAULT_ZERATUL_DEEP_ESCALATE_MODEL

  const hybridPolicy: DelegationPolicy = {
    ...snapshot.policy,
    statement: parentIsZeratulSystem1
      ? "Run fast local System-1 pre-survey and simple tasks on PQ4A/Zealot/Tassadar ($0.00); escalate complex multi-file forensics, audits, and debugging to Gemini 4 Neon (high) and multi-issue epics or deep coupled refactors to Gemini 4 Carbon (high) via OpenAgents Cloud."
      : snapshot.policy.statement,
    defaults: {
      ...snapshot.policy.defaults,
      easyHarness: useCloudForEasy
        ? { harness: "psionic-cloud", model: parentModel }
        : snapshot.policy.defaults.easyHarness,
      ...(useCloudForEasy
        ? { standardHarness: { harness: "psionic-cloud", model: parentModel } }
        : {}),
      escalateHarness: {
        harness: "psionic-cloud",
        model: escalateModel,
        effort: "high"
      },
      deepEscalateHarness: {
        harness: "psionic-cloud",
        model: deepEscalateModel,
        effort: "high"
      },
      fallbackChain: [
        { harness: "psionic-cloud", model: escalateModel, effort: "high" },
        { harness: "psionic-local", model: "inherit" }
      ]
    },
    guardrails: {
      ...snapshot.policy.guardrails,
      allowPaidCredits: true,
      maxSessionSpendUsd: Math.max(
        snapshot.policy.guardrails.maxSessionSpendUsd ?? 0,
        DEFAULT_HYBRID_CLOUD_SESSION_CAP_USD
      ),
      maxSubagentSpendUsd: Math.max(
        snapshot.policy.guardrails.maxSubagentSpendUsd ?? 0,
        DEFAULT_HYBRID_CLOUD_SUBAGENT_CAP_USD
      ),
      confirmBeforePaidEscalation: "never"
    }
  }
  return applyManagedDelegationCeiling(hybridPolicy, managed)
}

export interface DelegationPolicyStoreOptions {
  readonly cwd: string
  readonly homeDir?: string | undefined
  readonly getManagedCeiling?: (() => DelegationManagedCeiling | undefined) | undefined
}

export class DelegationPolicyStore {
  readonly cwd: string
  readonly homeDir: string
  readonly userPolicyPath: string
  readonly userHistoryPath: string
  readonly projectPolicyPath: string
  readonly projectHistoryPath: string
  private readonly getManagedCeiling: (() => DelegationManagedCeiling | undefined) | undefined
  private sessionOverride: DelegationPolicy | undefined
  private readonly sessionHistory: Array<DelegationPolicyHistoryEntry> = []

  constructor(options: DelegationPolicyStoreOptions) {
    this.cwd = path.resolve(options.cwd)
    this.homeDir = path.resolve(options.homeDir ?? os.homedir())
    this.userPolicyPath = resolveUserDelegationPolicyPath(this.homeDir)
    this.userHistoryPath = resolveUserDelegationHistoryPath(this.homeDir)
    this.projectPolicyPath = resolveProjectDelegationPolicyPath(this.cwd)
    this.projectHistoryPath = resolveProjectDelegationHistoryPath(this.cwd)
    this.getManagedCeiling = options.getManagedCeiling
  }

  readScope(scope: DelegationPolicyScope): DelegationPolicy | undefined {
    if (scope === "session") return this.sessionOverride
    if (scope === "project") return readPolicyFile(this.projectPolicyPath)
    return readPolicyFile(this.userPolicyPath)
  }

  getEffective(): EffectiveDelegationPolicySnapshot {
    const user = readPolicyFile(this.userPolicyPath)
    const project = readPolicyFile(this.projectPolicyPath)
    const session = this.sessionOverride
    const managed = this.getManagedCeiling?.()

    let merged: DelegationPolicy = DEFAULT_DELEGATION_POLICY
    let activeScope: DelegationPolicyScope | "default" = "default"

    if (user) {
      merged = user
      activeScope = "user"
    }
    if (project) {
      merged = {
        ...merged,
        ...project,
        defaults: { ...merged.defaults, ...project.defaults },
        guardrails: { ...merged.guardrails, ...project.guardrails }
      }
      activeScope = "project"
    }
    if (session) {
      merged = {
        ...merged,
        ...session,
        defaults: { ...merged.defaults, ...session.defaults },
        guardrails: { ...merged.guardrails, ...session.guardrails }
      }
      activeScope = "session"
    }

    const clamped = applyManagedDelegationCeiling(merged, managed)
    const managedClamped = JSON.stringify(clamped) !== JSON.stringify(merged)

    return {
      policy: clamped,
      activeScope,
      managedClamped,
      layers: { user, project, session, managed }
    }
  }

  buildCandidate(
    scope: DelegationPolicyScope,
    patch: DelegationPolicyPatch,
    meta: {
      readonly updatedBy: DelegationPolicyUpdatedBy
      readonly reason?: string | undefined
      readonly nowIso?: string | undefined
    }
  ): {
    readonly previous: DelegationPolicy
    readonly next: DelegationPolicy
    readonly widening: PolicyWideningReport
  } {
    const effective = this.getEffective().policy
    const scopeExisting = this.readScope(scope)
    const base = scopeExisting ?? effective

    const rawStatement = (patch.statement ?? base.statement).trim()
    const statement =
      rawStatement.length > 0
        ? rawStatement.slice(0, MAX_DELEGATION_STATEMENT_CHARS)
        : base.statement

    const mergedGuardrails: DelegationGuardrails = {
      ...base.guardrails,
      ...(patch.guardrails ?? {}),
      preferredBillingOrder:
        patch.guardrails?.preferredBillingOrder && patch.guardrails.preferredBillingOrder.length > 0
          ? [...patch.guardrails.preferredBillingOrder]
          : [...base.guardrails.preferredBillingOrder]
    }

    if (
      mergedGuardrails.maxSessionSpendUsd !== undefined &&
      (!Number.isFinite(mergedGuardrails.maxSessionSpendUsd) ||
        mergedGuardrails.maxSessionSpendUsd < 0)
    ) {
      throw new Error("maxSessionSpendUsd must be a non-negative finite USD amount.")
    }
    if (
      mergedGuardrails.maxSubagentSpendUsd !== undefined &&
      (!Number.isFinite(mergedGuardrails.maxSubagentSpendUsd) ||
        mergedGuardrails.maxSubagentSpendUsd < 0)
    ) {
      throw new Error("maxSubagentSpendUsd must be a non-negative finite USD amount.")
    }

    const mergedDefaults: DelegationDefaults = {
      easyHarness: patch.defaults?.easyHarness ?? base.defaults.easyHarness,
      ...(patch.defaults?.standardHarness !== undefined
        ? { standardHarness: patch.defaults.standardHarness }
        : base.defaults.standardHarness !== undefined
          ? { standardHarness: base.defaults.standardHarness }
          : {}),
      escalateHarness: patch.defaults?.escalateHarness ?? base.defaults.escalateHarness,
      ...(patch.defaults?.deepEscalateHarness !== undefined
        ? { deepEscalateHarness: patch.defaults.deepEscalateHarness }
        : base.defaults.deepEscalateHarness !== undefined
          ? { deepEscalateHarness: base.defaults.deepEscalateHarness }
          : {}),
      fallbackChain:
        patch.defaults?.fallbackChain && patch.defaults.fallbackChain.length > 0
          ? [...patch.defaults.fallbackChain]
          : [...base.defaults.fallbackChain]
    }

    const rawNext: DelegationPolicy = {
      version: 1,
      statement,
      defaults: mergedDefaults,
      guardrails: mergedGuardrails,
      updatedAt: meta.nowIso ?? new Date().toISOString(),
      updatedBy: meta.updatedBy,
      ...(meta.reason?.trim() ? { lastChangeReason: meta.reason.trim() } : {}),
      revision: (scopeExisting?.revision ?? effective.revision) + 1
    }

    const decoded = Schema.decodeSync(DelegationPolicy)(rawNext)
    const clamped = applyManagedDelegationCeiling(decoded, this.getManagedCeiling?.())
    const widening = classifyPolicyMutationWidening(effective, clamped)

    return {
      previous: effective,
      next: clamped,
      widening
    }
  }

  commit(
    scope: DelegationPolicyScope,
    next: DelegationPolicy,
    previousStatement?: string
  ): EffectiveDelegationPolicySnapshot {
    const entry: DelegationPolicyHistoryEntry = {
      revision: next.revision,
      scope,
      timestamp: next.updatedAt,
      updatedBy: next.updatedBy,
      ...(next.lastChangeReason ? { reason: next.lastChangeReason } : {}),
      ...(previousStatement ? { previousStatement } : {}),
      policy: next
    }

    if (scope === "session") {
      this.sessionOverride = next
      this.sessionHistory.push(entry)
      return this.getEffective()
    }

    const policyPath = scope === "project" ? this.projectPolicyPath : this.userPolicyPath
    const historyPath = scope === "project" ? this.projectHistoryPath : this.userHistoryPath
    const lockPath = `${policyPath}.lock`

    withFileLockSync(lockPath, () => {
      fs.mkdirSync(path.dirname(policyPath), { recursive: true, mode: 0o700 })
      atomicWriteFileWithBackup(policyPath, `${JSON.stringify(next, null, 2)}\n`, {
        mode: 0o600
      })
      appendHistoryFile(historyPath, entry)
    })

    return this.getEffective()
  }

  update(
    scope: DelegationPolicyScope,
    patch: DelegationPolicyPatch,
    meta: {
      readonly updatedBy: DelegationPolicyUpdatedBy
      readonly reason?: string | undefined
    }
  ): {
    readonly snapshot: EffectiveDelegationPolicySnapshot
    readonly previous: DelegationPolicy
    readonly next: DelegationPolicy
    readonly widening: PolicyWideningReport
  } {
    const { previous, next, widening } = this.buildCandidate(scope, patch, meta)
    const snapshot = this.commit(scope, next, previous.statement)
    return { snapshot, previous, next, widening }
  }

  getHistory(scope: DelegationPolicyScope): ReadonlyArray<DelegationPolicyHistoryEntry> {
    if (scope === "session") return [...this.sessionHistory]
    const historyPath = scope === "project" ? this.projectHistoryPath : this.userHistoryPath
    return readHistoryFile(historyPath)
  }

  revert(scope: DelegationPolicyScope): {
    readonly ok: boolean
    readonly message: string
    readonly snapshot: EffectiveDelegationPolicySnapshot
  } {
    const history = this.getHistory(scope)
    if (history.length < 2) {
      return {
        ok: false,
        message: `No previous revision available to revert in '${scope}' delegation policy history.`,
        snapshot: this.getEffective()
      }
    }
    const target = history[history.length - 2]!.policy
    const current = this.getEffective().policy
    const restored: DelegationPolicy = {
      ...target,
      updatedAt: new Date().toISOString(),
      updatedBy: "user",
      lastChangeReason: `Reverted to revision ${target.revision}`,
      revision: Math.max(current.revision, target.revision) + 1
    }
    const snapshot = this.commit(scope, restored, current.statement)
    return {
      ok: true,
      message: `Reverted '${scope}' delegation policy to revision ${target.revision}: "${restored.statement}"`,
      snapshot
    }
  }

  reset(scope: DelegationPolicyScope): EffectiveDelegationPolicySnapshot {
    if (scope === "session") {
      this.sessionOverride = undefined
      return this.getEffective()
    }
    const policyPath = scope === "project" ? this.projectPolicyPath : this.userPolicyPath
    try {
      fs.rmSync(policyPath, { force: true })
    } catch {
      // ignore missing file
    }
    return this.getEffective()
  }
}

export function formatDelegationPolicyPromptSection(input: {
  readonly snapshot: EffectiveDelegationPolicySnapshot
  readonly availabilities: ReadonlyArray<SubagentHarnessAvailability>
  readonly sessionSpentUsd: number
  readonly advisorHint?: string | undefined
}): string {
  const { policy, activeScope } = input.snapshot
  const capText =
    policy.guardrails.maxSessionSpendUsd !== undefined
      ? `$${input.sessionSpentUsd.toFixed(2)} / $${policy.guardrails.maxSessionSpendUsd.toFixed(2)} cap`
      : `$${input.sessionSpentUsd.toFixed(2)} spent`

  const harnessLines =
    input.availabilities.length > 0
      ? input.availabilities.map((a) => {
          const models = a.models.length > 0 ? ` (${a.models.map((m) => m.id).join(", ")})` : ""
          const state = a.ready
            ? `READY · ${a.statusSummary}`
            : `NOT READY · ${a.unavailableReason ?? a.statusSummary}`
          return `- ${a.harness}${models}: ${state}`
        })
      : ["- psionic-local (inherit active local model): READY · $0.00"]

  const lines = [
    `<delegation_policy scope="${activeScope}" revision="${policy.revision}">`,
    "User statement:",
    `"${policy.statement}"`,
    "",
    `Defaults: easy=${policy.defaults.easyHarness.harness}${policy.defaults.easyHarness.model ? `(${policy.defaults.easyHarness.model})` : ""} · escalate=${policy.defaults.escalateHarness.harness}${policy.defaults.escalateHarness.model ? `(${policy.defaults.escalateHarness.model})` : ""}`,
    `Guardrails: paid_credits=${policy.guardrails.allowPaidCredits ? "enabled" : "disabled"} (${capText}) · external_harness=${policy.guardrails.allowExternalHarness ? "enabled" : "disabled"} · sensitive_data_block=${policy.guardrails.blockEscalationOnSensitiveData ? "on" : "off"}`,
    "",
    "Available subagent harnesses:",
    ...harnessLines,
    ...(input.advisorHint ? ["", `Complexity advisor hint: ${input.advisorHint}`] : []),
    "",
    "Routing rules:",
    '- Use `agent({ description, prompt, tier?: "easy" | "standard" | "escalate", harness?: "auto" | "psionic-local" | "psionic-cloud" | "antigravity-acp", model?, reasoning_effort?, isolation?, resume? })`.',
    '- Honor the user statement above: use `tier: "easy"` for straightforward lookups/small edits and `tier: "escalate"` for complex multi-file architecture, deep debugging, or stalled local attempts.',
    "- Local sessions must inherit the active local model for local subagents (omit `model` or pass `inherit`) — never request a different local model.",
    "- Never select a harness marked NOT READY. When the user expresses or changes how they want subagents delegated, call `update_delegation_policy`.",
    "</delegation_policy>"
  ]
  return lines.join("\n")
}

const UpdateDelegationPolicyArgsSchema = Schema.Struct({
  scope: Schema.optionalKey(DelegationPolicyScope),
  statement: Schema.NonEmptyString,
  defaults: Schema.optionalKey(
    Schema.Struct({
      easyHarness: Schema.optionalKey(SubagentHarnessTarget),
      standardHarness: Schema.optionalKey(SubagentHarnessTarget),
      escalateHarness: Schema.optionalKey(SubagentHarnessTarget),
      deepEscalateHarness: Schema.optionalKey(SubagentHarnessTarget),
      fallbackChain: Schema.optionalKey(Schema.Array(SubagentHarnessTarget))
    })
  ),
  guardrails: Schema.optionalKey(
    Schema.Struct({
      allowPaidCredits: Schema.optionalKey(Schema.Boolean),
      allowExternalHarness: Schema.optionalKey(Schema.Boolean),
      maxSessionSpendUsd: Schema.optionalKey(Schema.Number),
      maxSubagentSpendUsd: Schema.optionalKey(Schema.Number),
      confirmBeforePaidEscalation: Schema.optionalKey(PaidConfirmationMode),
      blockEscalationOnSensitiveData: Schema.optionalKey(Schema.Boolean),
      preferredBillingOrder: Schema.optionalKey(Schema.Array(SubagentBillingSource))
    })
  ),
  reason: Schema.optionalKey(Schema.String)
})

const UpdateDelegationPolicyArgsJson = Schema.fromJsonString(UpdateDelegationPolicyArgsSchema)

export interface DelegationPolicyToolsDeps {
  readonly store: DelegationPolicyStore
  readonly getDepth: () => number
  readonly getPermissionMode: () => AgentPermissionMode
  readonly getActiveApprovalHandler?: (() => StructuredToolApprovalHandler | undefined) | undefined
  readonly getSessionSpentUsd: () => number
  readonly probeAvailabilities: () => Effect.Effect<ReadonlyArray<SubagentHarnessAvailability>>
  readonly onPolicyUpdated?: ((snapshot: EffectiveDelegationPolicySnapshot) => void) | undefined
}

export interface DelegationPolicyToolExecutionHooks {
  readonly onApprovalRequest?: StructuredToolApprovalHandler | undefined
}

export function createDelegationPolicyTools(
  deps: DelegationPolicyToolsDeps
): ReadonlyArray<WorkspaceTool> {
  const getTool: WorkspaceTool = {
    name: GET_DELEGATION_POLICY_TOOL_NAME,
    description:
      "Inspect the active User Delegation Policy Statement, routing defaults, USD credit spend guardrails, and live readiness of all subagent harnesses (local PQ4A, Psionic Cloud Neon, Official Antigravity ACP).",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {},
      required: [],
      additionalProperties: false
    },
    readOnly: true,
    concurrencySafe: true,
    destructive: false,
    isEnabled: () => deps.getDepth() === 0,
    isConcurrencySafe: () => true,
    isReadOnly: () => true,
    isDestructive: () => false,
    summarizeArgs: () => "inspect delegation policy",
    executeRaw: (_rawArgs, _context: WorkspaceToolContext) =>
      Effect.gen(function* () {
        const snapshot = deps.store.getEffective()
        const availabilities = yield* deps.probeAvailabilities()
        const spent = deps.getSessionSpentUsd()
        const payload = {
          activeScope: snapshot.activeScope,
          managedClamped: snapshot.managedClamped,
          sessionSpentUsd: Number(spent.toFixed(4)),
          policy: snapshot.policy,
          harnesses: availabilities
        }
        return {
          ok: true,
          preview: `${snapshot.activeScope} rev ${snapshot.policy.revision}`,
          content: JSON.stringify(payload, null, 2)
        } satisfies WorkspaceToolOutput
      })
  }

  const updateTool: WorkspaceTool = {
    name: UPDATE_DELEGATION_POLICY_TOOL_NAME,
    description:
      "Update the user's persisted Delegation Policy Statement and routing/billing guardrails when the user states or changes how subagents should be delegated (e.g. local PQ4A for easy tasks, Neon via OpenAgents credits or Official Antigravity for hard tasks). Trust- or spend-widening changes automatically prompt the user for confirmation.",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        scope: {
          type: "string",
          enum: ["user", "project", "session"],
          description:
            "Where to store the updated delegation policy: 'user' (global default), 'project' (this git repo only), or 'session' (current session only). Defaults to 'user'."
        },
        statement: {
          type: "string",
          description:
            "Concise natural-language statement of the user's delegation preference (<= 1500 chars)."
        },
        defaults: {
          type: "object",
          description:
            "Optional structured harness targets (`easyHarness`, `standardHarness`, `escalateHarness`, `fallbackChain`), each with `{ harness, model?, effort? }`."
        },
        guardrails: {
          type: "object",
          description:
            "Optional guardrail updates (`allowPaidCredits`, `allowExternalHarness`, `maxSessionSpendUsd`, `maxSubagentSpendUsd`, `confirmBeforePaidEscalation`, `blockEscalationOnSensitiveData`, `preferredBillingOrder`)."
        },
        reason: {
          type: "string",
          description: "Short explanation of why the delegation policy is being updated."
        }
      },
      required: ["statement"],
      additionalProperties: false
    },
    readOnly: false,
    concurrencySafe: false,
    destructive: false,
    isEnabled: () => deps.getDepth() === 0,
    isConcurrencySafe: () => false,
    isReadOnly: () => false,
    isDestructive: () => false,
    summarizeArgs: (raw) => {
      const decoded = Schema.decodeOption(UpdateDelegationPolicyArgsJson)(raw.trim() || "{}")
      if (Option.isNone(decoded)) return "update delegation policy"
      const scope = decoded.value.scope ?? "user"
      return `${scope}: ${decoded.value.statement.slice(0, 60)}`
    },
    executeRaw: (rawArgs, context) =>
      Effect.gen(function* () {
        if (deps.getDepth() > 0) {
          return {
            ok: false,
            preview: "forbidden in subagent",
            content:
              "Error: subagents cannot modify the user's delegation policy. Only the top-level session may call update_delegation_policy."
          } satisfies WorkspaceToolOutput
        }
        const decoded = Schema.decodeOption(UpdateDelegationPolicyArgsJson)(rawArgs.trim() || "{}")
        if (Option.isNone(decoded)) {
          return {
            ok: false,
            preview: "invalid arguments",
            content:
              "Error: invalid arguments for update_delegation_policy. Provide a non-empty `statement` and optional `scope`, `defaults`, `guardrails`, `reason`."
          } satisfies WorkspaceToolOutput
        }

        const args = decoded.value
        const scope: DelegationPolicyScope = args.scope ?? "user"
        let candidate: ReturnType<DelegationPolicyStore["buildCandidate"]>
        try {
          candidate = deps.store.buildCandidate(
            scope,
            {
              statement: args.statement,
              ...(args.defaults !== undefined ? { defaults: args.defaults } : {}),
              ...(args.guardrails !== undefined ? { guardrails: args.guardrails } : {})
            },
            {
              updatedBy: "agent",
              reason: args.reason
            }
          )
        } catch (err) {
          return {
            ok: false,
            preview: "invalid policy values",
            content: `Error: ${err instanceof Error ? err.message : String(err)}`
          } satisfies WorkspaceToolOutput
        }

        const permMode = deps.getPermissionMode()
        if (candidate.widening.widensTrustOrSpend && permMode !== "bypassPermissions") {
          const approvalHandler =
            (context as WorkspaceToolContext & DelegationPolicyToolExecutionHooks)
              .onApprovalRequest ?? deps.getActiveApprovalHandler?.()
          if (!approvalHandler) {
            return {
              ok: false,
              preview: "approval required",
              content:
                `Refused trust/spend-widening delegation policy update without interactive user confirmation:\n` +
                candidate.widening.reasons.map((r) => `- ${r}`).join("\n") +
                `\nAsk the user to run \`/delegation\` directly or approve in an interactive session.`
            } satisfies WorkspaceToolOutput
          }
          const rawDecision = yield* Effect.promise(() =>
            approvalHandler({
              toolName: UPDATE_DELEGATION_POLICY_TOOL_NAME,
              summary: `Update ${scope} delegation policy: ${candidate.widening.reasons.join("; ")}`,
              rawArgs: JSON.stringify({
                scope,
                statement: candidate.next.statement,
                guardrails: candidate.next.guardrails
              }),
              reason: [
                `Old statement: "${candidate.previous.statement}"`,
                `New statement: "${candidate.next.statement}"`,
                ...candidate.widening.reasons.map((r) => `Change: ${r}`)
              ].join("\n")
            })
          )
          const normalized = normalizeToolApprovalDecision(rawDecision)
          if (normalized.kind === "deny") {
            return {
              ok: false,
              preview: "denied by user",
              content:
                normalized.feedback?.trim() ||
                "User declined the trust/spend-widening delegation policy update."
            } satisfies WorkspaceToolOutput
          }
        }

        const snapshot = deps.store.commit(scope, candidate.next, candidate.previous.statement)
        deps.onPolicyUpdated?.(snapshot)

        return {
          ok: true,
          preview: `${scope} rev ${snapshot.policy.revision}`,
          content: JSON.stringify(
            {
              ok: true,
              scope,
              revision: snapshot.policy.revision,
              managedClamped: snapshot.managedClamped,
              previousStatement: candidate.previous.statement,
              statement: snapshot.policy.statement,
              defaults: snapshot.policy.defaults,
              guardrails: snapshot.policy.guardrails
            },
            null,
            2
          )
        } satisfies WorkspaceToolOutput
      })
  }

  return [getTool, updateTool]
}
