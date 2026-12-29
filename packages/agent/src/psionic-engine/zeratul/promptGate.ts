/**
 * Zeratul Typed Runtime Verification Invariant Gate (`promptGate.ts`, `#15161`).
 *
 * Replaces the retired 96-regex English-phrasing domain-heuristic cathedral
 * (`promptGateContract.ts`, `hasSpeedupThreshold`, `hasPercentMatchThreshold`,
 * `streamingParserCheckRequired`, `artifactInspectionPaths`, `git_ssh` principal/HEAD
 * heuristics) with strictly typed runtime tool-execution invariants:
 *   - Monotonic `mutationEpoch` tracked from actual file-write tool calls (`edit`/`write`)
 *   - Real shell `exitCode` & `detectMaskedVerificationCommand` invariants on verification runs
 *   - Zero regex literals, zero `new RegExp`, zero English intent/domain heuristics,
 *     and zero negative `"NEVER"` / `"do NOT"` prompt bandaids.
 */
import * as Schema from "effect/Schema"
import { isVerificationShellCommand } from "./systemOneClient.ts"
import { detectMaskedVerificationCommand, isReadOnlyBashCommand } from "./workingMemory.ts"

export const PromptInterfaceKind = Schema.Literals(["git_ssh", "ssh", "http"])
export type PromptInterfaceKind = typeof PromptInterfaceKind.Type

export const PromptCheckStatus = Schema.Literals([
  "pending",
  "downgraded",
  "stale",
  "passed"
])
export type PromptCheckStatus = typeof PromptCheckStatus.Type

export const PromptRemoteInterface = Schema.Struct({
  id: Schema.String,
  kind: PromptInterfaceKind,
  raw: Schema.String,
  scheme: Schema.optional(Schema.Literals(["http", "https"])),
  host: Schema.String,
  port: Schema.Int,
  user: Schema.optional(Schema.String),
  remotePath: Schema.optional(Schema.String),
  urlPath: Schema.optional(Schema.String),
  expectedOutput: Schema.optional(Schema.String),
  gitBranch: Schema.optional(Schema.String),
  probeFile: Schema.optional(Schema.String),
  bindScope: Schema.Literals(["external", "any"]),
  localHosted: Schema.optional(Schema.Boolean),
  requiredDaemon: Schema.optional(Schema.String)
})
export interface PromptRemoteInterface extends Schema.Schema.Type<typeof PromptRemoteInterface> {}

export const PromptPortRequirement = Schema.Struct({
  port: Schema.Int,
  protocol: Schema.Literals(["ssh", "http", "tcp"]),
  bindScope: Schema.Literals(["external", "any"]),
  daemonHint: Schema.optional(Schema.String)
})
export interface PromptPortRequirement extends Schema.Schema.Type<typeof PromptPortRequirement> {}

export const PromptPathRequirement = Schema.Struct({
  path: Schema.String,
  expectedKind: Schema.Literals(["git_bare_repo", "directory_or_file"]),
  expectedBranch: Schema.optional(Schema.String),
  writableByUser: Schema.optional(Schema.String)
})
export interface PromptPathRequirement extends Schema.Schema.Type<typeof PromptPathRequirement> {}

export const PromptFileTokenRequirement = Schema.Struct({
  path: Schema.String,
  token: Schema.String
})
export interface PromptFileTokenRequirement
  extends Schema.Schema.Type<typeof PromptFileTokenRequirement> {}

export const PromptQuantitativeThreshold = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(["speedup_multiplier", "percentage_min"]),
  comparator: Schema.Literal("gte"),
  targetValue: Schema.Number,
  unit: Schema.Literals(["x", "%"]),
  rawClause: Schema.String
})
export interface PromptQuantitativeThreshold
  extends Schema.Schema.Type<typeof PromptQuantitativeThreshold> {}

export const PromptAcceptanceContract = Schema.Struct({
  hasActiveContract: Schema.Boolean,
  remoteInterfaces: Schema.Array(PromptRemoteInterface),
  requiredPorts: Schema.Array(PromptPortRequirement),
  requiredPaths: Schema.Array(PromptPathRequirement),
  requiredFileTokens: Schema.optional(Schema.Array(PromptFileTokenRequirement)),
  quantitativeThresholds: Schema.optional(Schema.Array(PromptQuantitativeThreshold)),
  streamingParserCheckRequired: Schema.optional(Schema.Boolean),
  artifactInspectionPaths: Schema.optional(Schema.Array(Schema.String)),
  requiredUsers: Schema.Array(Schema.String),
  loginDelegatedToUser: Schema.Boolean,
  clientWorkflowConditional: Schema.Boolean,
  postCleanupLivenessRequired: Schema.Boolean
})
export interface PromptAcceptanceContract
  extends Schema.Schema.Type<typeof PromptAcceptanceContract> {}

export interface PromptGateViolation {
  readonly code:
    | "PROTOCOL_DOWNGRADE"
    | "PRINCIPAL_DOWNGRADE"
    | "BIND_SCOPE_DOWNGRADE"
    | "POST_VERIFY_MUTATION"
    | "DESTRUCTIVE_CLEANUP"
    | "DETACHED_GIT_HEAD"
    | "UNVERIFIED_INTERFACE"
    | "MISSING_FILE_DIRECTIVE"
    | "UNMET_QUANTITATIVE_THRESHOLD"
    | "UNVERIFIED_STREAMING_PARSER"
    | "UNINSPECTED_ARTIFACT"
    | "MISSING_POST_CLEANUP_LIVENESS"
    | "MASKED_VERIFICATION"
  readonly checkId: string
  readonly message: string
}

export interface PromptGateCheckState {
  readonly id: string
  readonly kind:
    | "exact_interface"
    | "file_token"
    | "quantitative_threshold"
    | "streaming_chunk_selftest"
    | "artifact_numeric_inspection"
    | "post_cleanup_liveness"
  readonly status: PromptCheckStatus
  readonly verifiedAtMutationEpoch: number | undefined
  readonly detail: string
}

export interface PromptGateStopEvaluation {
  readonly allowStop: boolean
  readonly label: "ACCEPT" | "REJECT_PROMPT_GATE"
  readonly directive?: string | undefined
  readonly unmetCheckIds: ReadonlyArray<string>
  readonly violations: ReadonlyArray<PromptGateViolation>
}

export type PromptGateMutationClass = "none" | "ephemeral_cleanup" | "substantive"

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "0.0.0.0"])
const PRIVATE_HOST_SUFFIXES = [
  ".local",
  ".internal",
  ".lan",
  ".docker",
  ".docker.internal",
  ".svc",
  ".cluster.local",
  ".localhost",
  ".test"
]

export function isContainerOrLocalServiceHost(host: string): boolean {
  const lower = host.trim().toLowerCase()
  if (lower.length === 0) return false
  if (LOOPBACK_HOSTS.has(lower)) return true
  if (!lower.includes(".")) return true
  return PRIVATE_HOST_SUFFIXES.some((s) => lower.endsWith(s))
}

const EMPTY_CONTRACT: PromptAcceptanceContract = Object.freeze({
  hasActiveContract: false,
  remoteInterfaces: [],
  requiredPorts: [],
  requiredPaths: [],
  requiredFileTokens: [],
  quantitativeThresholds: [],
  streamingParserCheckRequired: false,
  artifactInspectionPaths: [],
  requiredUsers: [],
  loginDelegatedToUser: false,
  clientWorkflowConditional: false,
  postCleanupLivenessRequired: false
})

/**
 * Clean-room contract extractor (`#15161`): returns an empty structural contract with
 * zero English-phrasing domain heuristics. Verification relies on typed runtime tool
 * execution invariants + neural `oa.zealot.verify` cartridges.
 */
export function extractPromptAcceptanceContract(_rawPrompt: string): PromptAcceptanceContract {
  return EMPTY_CONTRACT
}

export function isStrictlyReadOnlyForPromptGate(command: string): boolean {
  return isReadOnlyBashCommand(command)
}

export function extractInlineTempScripts(_command: string): ReadonlyArray<{
  readonly path: string
  readonly body: string
}> {
  return []
}

export function classifyBashMutationForPromptGate(
  command: string,
  _contract: PromptAcceptanceContract
): PromptGateMutationClass {
  return isReadOnlyBashCommand(command) ? "none" : "substantive"
}

/**
 * Stateful, zero-regex runtime verification invariant gate tracked per Zeratul turn.
 */
export class ZeratulPromptGate {
  private readonly contract: PromptAcceptanceContract = EMPTY_CONTRACT
  private mutationEpoch = 0
  private lastVerifiedMutationEpoch = -1
  private lastVerificationMasked = false
  private lastVerificationCommand = ""
  private readonly violations: Array<PromptGateViolation> = []

  constructor(_prompt = "") {}

  resetFromPrompt(_prompt: string): void {
    this.mutationEpoch = 0
    this.lastVerifiedMutationEpoch = -1
    this.lastVerificationMasked = false
    this.lastVerificationCommand = ""
    this.violations.length = 0
  }

  getContract(): PromptAcceptanceContract {
    return this.contract
  }

  getMutationEpoch(): number {
    return this.mutationEpoch
  }

  hasActiveContract(): boolean {
    return this.lastVerificationMasked
  }

  hasQuantitativeThresholds(): boolean {
    return false
  }

  hasUnmetQuantitativeThresholds(): boolean {
    return false
  }

  observeFileMutation(_input: { readonly path: string; readonly content?: string | undefined }): void {
    this.mutationEpoch += 1
  }

  observeExternalSpecialistMutation(_output: string): void {
    this.mutationEpoch += 1
  }

  observeBashExecution(input: {
    readonly command: string
    readonly exitCode: number
    readonly ok: boolean
    readonly output: string
  }): void {
    const cmd = input.command.trim()
    if (cmd.length === 0) return

    const masked = detectMaskedVerificationCommand(cmd)
    const isVerify = isVerificationShellCommand(cmd)
    if (masked && (this.mutationEpoch > 0 || isVerify)) {
      this.lastVerificationMasked = true
      this.lastVerificationCommand = cmd.slice(0, 180)
      this.violations.push({
        code: "MASKED_VERIFICATION",
        checkId: "runtime_masked_verification",
        message: `Verification command masked its exit status: ${this.lastVerificationCommand}`
      })
      return
    }

    if (input.exitCode === 0 && input.ok && (isVerify || (this.lastVerificationMasked && isReadOnlyBashCommand(cmd)))) {
      this.lastVerificationMasked = false
      this.lastVerifiedMutationEpoch = this.mutationEpoch
      this.lastVerificationCommand = cmd.slice(0, 180)
      return
    }

    if (!isReadOnlyBashCommand(cmd)) {
      this.mutationEpoch += 1
    }
  }

  isSatisfied(): boolean {
    return !this.lastVerificationMasked
  }

  evaluateStopGate(): PromptGateStopEvaluation {
    if (this.lastVerificationMasked) {
      return {
        allowStop: false,
        label: "REJECT_PROMPT_GATE",
        directive: `Latest verification command \`${this.lastVerificationCommand}\` masked its exit status. Re-run the verification command without exit-code masking and confirm exit code 0 before finishing.`,
        unmetCheckIds: ["runtime_masked_verification"],
        violations: [...this.violations]
      }
    }
    return {
      allowStop: true,
      label: "ACCEPT",
      unmetCheckIds: [],
      violations: [...this.violations]
    }
  }

  formatForContext(_maxChars = 1_250): string {
    if (!this.lastVerificationMasked) return ""
    return `Runtime verification invariant: re-run \`${this.lastVerificationCommand}\` without exit-code masking (mutationEpoch=${this.mutationEpoch}, lastVerifiedEpoch=${this.lastVerifiedMutationEpoch}).`
  }
}
