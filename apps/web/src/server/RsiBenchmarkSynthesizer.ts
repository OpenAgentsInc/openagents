/**
 * OpenAgents RSI Phase R2 — Turnkey Benchmark Synthesizer (T1–T6),
 * Fail-Closed Secret/PII Scrubber, 3-Way Stratified Partitioner & Day-Zero Calibrator (#14588).
 *
 * Implements `docs/rsi/MASTER_SPEC.md` (§4.2, §7.1, §8) and
 * `docs/rsi/ONBOARDING_AND_BENCHMARKS_GUIDE.md` (§2–§4) in pure Effect v4.2.0.
 */
import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { Clock, Context, Duration, Effect, FileSystem, Layer, Option, Path, Ref, Schema } from "effect"
import { computeInferenceCostMicros } from "@openagentsinc/shared/credits.ts"
import { scanMemorySecret, scanMemoryWriteForSecrets } from "@openagentsinc/shared/memory-ledger.ts"
import { NodePersistenceLayer } from "@openagentsinc/shared/node/effect-filesystem.ts"
import type { RsiInferenceUsageStep } from "@openagentsinc/shared/rsi-service.ts"
import {
  type MineAtifSessionsRequest,
  type MineBenchmarkRequest,
  mineBenchmarkEffect,
  type MineBenchmarkResult,
  mineFromAtifSessionsEffect,
  mineFromGitHistoryEffect,
  mineFromSupportExportEffect,
  type MineGitHistoryRequest,
  type MineSupportExportRequest
} from "./RsiBenchmarkMiner.ts"

export type {
  MineAtifSessionsRequest,
  MineBenchmarkRequest,
  MineBenchmarkResult,
  MineGitHistoryRequest,
  MineSupportExportRequest
}

export const RSI_MAX_SCORER_TIMEOUT_SECONDS = 900
export const RSI_DEFAULT_SCORER_TIMEOUT_SECONDS = 300
export const RSI_DEFAULT_CALIBRATION_TRIAL_TIMEOUT_MS = 10_000
export const RSI_DEFAULT_MAX_REPEATABILITY_CV_BPS = 500
export const RSI_DEFAULT_CONFIRM_TRIALS_PER_CASE = 3
export const RSI_DEFAULT_ESCALATION_PRECISION_FLOOR_BPS = 8_500
export const RSI_MAX_SUBPROCESS_OUTPUT_BYTES = 262_144

const DEFAULT_CODE_FORBIDDEN_GLOBS: ReadonlyArray<string> = [
  "**/tests/**", "**/__tests__/**", "**/*.test.*", "**/*.spec.*", "**/evals/**", "**/*.coax", ".git/hooks/**"
]
const DEFAULT_ARTIFACT_FORBIDDEN_GLOBS: ReadonlyArray<string> = [
  "**/protected/**", "**/confirm.json", "**/vault.json", "**/scorer.json", "**/policy.json", "**/*.coax"
]

export const RsiBenchmarkSynthErrorCode = Schema.Literals([
  "secret_leak_detected",
  "temporal_leakage_detected",
  "invalid_template_input",
  "insufficient_cases",
  "vacuous_verifier_null_passed",
  "broken_golden_not_caught",
  "scorer_execution_failed",
  "scorer_timeout",
  "scorer_invalid_json",
  "scorer_schema_mismatch",
  "harness_infra_error",
  "excessive_variance_cv",
  "artifact_persistence_failed",
  "benchmark_not_found"
])
export type RsiBenchmarkSynthErrorCode = typeof RsiBenchmarkSynthErrorCode.Type

export class RsiBenchmarkSynthError extends Schema.TaggedError<RsiBenchmarkSynthError>()(
  "RsiBenchmarkSynthError",
  { code: RsiBenchmarkSynthErrorCode, status: Schema.Number, message: Schema.String }
) {}

const synthErr = (code: RsiBenchmarkSynthErrorCode, status: number, message: string): RsiBenchmarkSynthError =>
  new RsiBenchmarkSynthError({ code, status, message })

// --- Core RSI Benchmark & Template Schemas (`MASTER_SPEC.md` §7.1) ---

export const RsiTemplateKind = Schema.Literals([
  "T1_repo_performance", "T2_pr_replay_harbor", "T3_support_ops",
  "T4_company_operator", "T5_browser_workflow", "T6_custom_scorer"
])
export type RsiTemplateKind = typeof RsiTemplateKind.Type

export const RsiTargetKind = Schema.Literals([
  "codebase", "coding_agent", "support_ops", "company_operator", "browser_workflow", "model_surgery", "custom"
])
export type RsiTargetKind = typeof RsiTargetKind.Type

export const RsiLeverKind = Schema.Literals([
  "L-A_prompt_context", "L-B_skill_tool_recipe", "L-C_repo_code_harness",
  "L-D_operator_policy", "L-E_exact_authority_core", "L-F_sovereign_lora"
])
export type RsiLeverKind = typeof RsiLeverKind.Type

export const RsiMetricDirection = Schema.Literals(["maximize", "minimize"])
export type RsiMetricDirection = typeof RsiMetricDirection.Type

export const RsiSplitKind = Schema.Literals(["dev", "confirm", "vault"])
export type RsiSplitKind = typeof RsiSplitKind.Type

export const RsiCaseVisibility = Schema.Literals(["workspace", "protected"])
export type RsiCaseVisibility = typeof RsiCaseVisibility.Type

export const RsiBenchmarkContractSchema = Schema.Struct({
  benchmarkId: Schema.String,
  scaffoldId: Schema.String,
  direction: RsiMetricDirection,
  unitLabel: Schema.String,
  casesSha256: Schema.String,
  scorerSha256: Schema.String,
  policySha256: Schema.String,
  devCaseCount: Schema.Number,
  canaryCaseCount: Schema.Number,
  confirmCaseCount: Schema.Number,
  vaultCaseCount: Schema.Number,
  confirmTrialsPerCase: Schema.Number,
  maxRepeatabilityCvBps: Schema.Number,
  forbiddenPathGlobs: Schema.Array(Schema.String)
})
export type RsiBenchmarkContract = typeof RsiBenchmarkContractSchema.Type

export const RsiSynthesizedScorerSpecSchema = Schema.Struct({
  scorerKind: Schema.Literals([
    "repo_golden_and_bench", "harbor_separate", "support_ops_grader",
    "company_operator_replay", "browser_recipe_replay", "command", "openagents.function"
  ]),
  environmentMode: Schema.Literal("separate"),
  executable: Schema.String,
  args: Schema.Array(Schema.String),
  goldenTestCmd: Schema.NullOr(Schema.String),
  functionTarget: Schema.NullOr(Schema.String),
  timeoutSeconds: Schema.Number,
  requireNullZero: Schema.Boolean,
  expectedSchemaId: Schema.optional(Schema.String)
})
export type RsiSynthesizedScorerSpec = typeof RsiSynthesizedScorerSpecSchema.Type

export const RsiBenchmarkPolicySpecSchema = Schema.Struct({
  direction: RsiMetricDirection,
  unitLabel: Schema.String,
  confirmTrialsPerCase: Schema.Number,
  maxRepeatabilityCvBps: Schema.Number,
  forbiddenPathGlobs: Schema.Array(Schema.String),
  requireNullZero: Schema.Boolean,
  simpleSearchRegressionFloorRequired: Schema.Boolean,
  escalationPrecisionFloorBps: Schema.NullOr(Schema.Number)
})
export type RsiBenchmarkPolicySpec = typeof RsiBenchmarkPolicySpecSchema.Type

export const RsiSynthesizedCaseSchema = Schema.Struct({
  caseId: Schema.String,
  category: Schema.String,
  split: RsiSplitKind,
  isCanary: Schema.Boolean,
  visibility: RsiCaseVisibility,
  holdoutTag: Schema.NullOr(Schema.String),
  prompt: Schema.String,
  candidatePayload: Schema.Record(Schema.String, Schema.Unknown),
  verifierPayload: Schema.Record(Schema.String, Schema.Unknown)
})
export type RsiSynthesizedCase = typeof RsiSynthesizedCaseSchema.Type

export const RsiSanitizationSecretMode = Schema.Literals(["fail_closed", "redact"])
export type RsiSanitizationSecretMode = typeof RsiSanitizationSecretMode.Type

export const RsiSanitizationOptionsSchema = Schema.Struct({
  scrubPii: Schema.optional(Schema.Boolean),
  secretMode: Schema.optional(RsiSanitizationSecretMode)
})
export type RsiSanitizationOptions = typeof RsiSanitizationOptionsSchema.Type

export const RsiSanitizationReceiptSchema = Schema.Struct({
  checked: Schema.Literal(true),
  scannedCount: Schema.Number,
  redactedPiiCount: Schema.Number,
  redactedSecretCount: Schema.Number,
  leakedSecrets: Schema.Literal(0),
  leakedEmails: Schema.Number
})
export type RsiSanitizationReceipt = typeof RsiSanitizationReceiptSchema.Type

export interface SanitizedBenchmarkText {
  readonly text: string
  readonly redactedPiiCount: number
  readonly redactedSecretCount: number
}

export const RsiPersistedArtifactsSchema = Schema.Struct({
  outputDir: Schema.String,
  contractPath: Schema.String,
  scorerPath: Schema.String,
  policyPath: Schema.String,
  devSplitPath: Schema.String,
  canarySplitPath: Schema.String,
  confirmProtectedPath: Schema.String,
  vaultProtectedPath: Schema.String
})
export type RsiPersistedArtifacts = typeof RsiPersistedArtifactsSchema.Type

export const SynthesizedBenchmarkBundleSchema = Schema.Struct({
  benchmarkId: Schema.String,
  slug: Schema.String,
  template: RsiTemplateKind,
  targetKind: RsiTargetKind,
  recommendedLevers: Schema.Array(RsiLeverKind),
  contract: RsiBenchmarkContractSchema,
  scorerSpec: RsiSynthesizedScorerSpecSchema,
  policySpec: RsiBenchmarkPolicySpecSchema,
  splits: Schema.Struct({
    dev: Schema.Array(RsiSynthesizedCaseSchema),
    canaryCaseIds: Schema.Array(Schema.String),
    confirm: Schema.Array(RsiSynthesizedCaseSchema),
    vault: Schema.Array(RsiSynthesizedCaseSchema)
  }),
  sanitization: RsiSanitizationReceiptSchema,
  artifacts: Schema.NullOr(RsiPersistedArtifactsSchema),
  synthesizedAtMs: Schema.Number
})
export type SynthesizedBenchmarkBundle = typeof SynthesizedBenchmarkBundleSchema.Type

// --- Six Turnkey Synthesis Template Input Contracts (`T1`–`T6`) ---

export interface RsiCommonSynthFields {
  readonly slug?: string | undefined
  readonly confirmTrialsPerCase?: number | undefined
  readonly maxRepeatabilityCvBps?: number | undefined
  readonly forbiddenPathGlobs?: ReadonlyArray<string> | undefined
  readonly outputDir?: string | undefined
  readonly persistArtifacts?: boolean | undefined
  readonly sanitization?: RsiSanitizationOptions | undefined
}

export interface T1RepoPerformanceInput extends RsiCommonSynthFields {
  readonly template: "T1_repo_performance"
  readonly repoSlug: string
  readonly goldenTestCmd: string
  readonly benchCmd: string
  readonly direction: RsiMetricDirection
  readonly unitLabel: string
  readonly workloadCount?: number | undefined
  readonly workloadCategories?: ReadonlyArray<string> | undefined
}

export interface T2PrReplayRecord {
  readonly recordId?: string | undefined
  readonly baseSha: string
  readonly issueOrPrPrompt: string
  readonly postMergeTestDiff: string
  readonly domain?: string | undefined
  readonly atifTrajectoryRef?: string | undefined
  readonly testCommand?: string | undefined
}

export interface T2PrReplayHarborInput extends RsiCommonSynthFields {
  readonly template: "T2_pr_replay_harbor"
  readonly repoSlug: string
  readonly records: ReadonlyArray<T2PrReplayRecord>
  readonly unitLabel?: string | undefined
}

export interface T3SupportOpsRecord {
  readonly threadId: string
  readonly inboundMessages: ReadonlyArray<string>
  readonly verifiedResolution: string
  readonly shouldEscalate: boolean
  readonly category: string
  readonly citationRefs?: ReadonlyArray<string> | undefined
}

export interface T3SupportOpsInput extends RsiCommonSynthFields {
  readonly template: "T3_support_ops"
  readonly records: ReadonlyArray<T3SupportOpsRecord>
  readonly escalationPrecisionFloorBps?: number | undefined
  readonly unitLabel?: string | undefined
}

export type RsiOperatorCallStance =
  | "ship_now" | "scope_down" | "defer_to_owner" | "investigate_targeted" | "block_risk"

export interface T4PriorMessage {
  readonly messageId: string; readonly timestampMs: number; readonly authorId: string; readonly text: string
}

export interface T4ContextFact {
  readonly factId: string; readonly timestampMs: number; readonly domain: string
  readonly text: string; readonly sourceRef?: string | undefined
}

export interface T4TargetMessage {
  readonly messageId: string; readonly timestampMs: number; readonly authorId: string
  readonly expectedText: string; readonly callStance?: RsiOperatorCallStance | undefined
}

export interface T4CompanyOperatorCaseInput {
  readonly caseId: string; readonly channelId: string; readonly threadId: string; readonly domain: string
  readonly priorMessages: ReadonlyArray<T4PriorMessage>
  readonly contextFacts: ReadonlyArray<T4ContextFact>
  readonly targetMessage: T4TargetMessage
}

export interface T4CompanyOperatorInput extends RsiCommonSynthFields {
  readonly template: "T4_company_operator"
  readonly workspaceId: string
  readonly cases: ReadonlyArray<T4CompanyOperatorCaseInput>
  readonly unitLabel?: string | undefined
}

export interface T5BrowserAssertion {
  readonly kind: "url_matches" | "selector_text" | "selector_exists" | "network_status" | "dom_invariant"
  readonly selectorOrPattern: string
  readonly expectedValue?: string | undefined
}

export interface T5BrowserFixtureInput {
  readonly fixtureId: string
  readonly category?: string | undefined
  readonly fixtureInputs: Readonly<Record<string, string | number | boolean>>
  readonly expectedAssertions: ReadonlyArray<T5BrowserAssertion>
}

export interface T5BrowserWorkflowInput extends RsiCommonSynthFields {
  readonly template: "T5_browser_workflow"
  readonly recipeId: string
  readonly entryUrl: string
  readonly fixtures: ReadonlyArray<T5BrowserFixtureInput>
  readonly unitLabel?: string | undefined
}

export interface T6CustomScorerCaseInput {
  readonly caseId: string
  readonly category?: string | undefined
  readonly prompt: string
  readonly candidateInput?: Readonly<Record<string, unknown>> | undefined
  readonly verifierGroundTruth?: Readonly<Record<string, unknown>> | undefined
}

export interface T6CustomScorerInput extends RsiCommonSynthFields {
  readonly template: "T6_custom_scorer"
  readonly scorerKind: "command" | "openagents.function"
  readonly executable?: string | undefined
  readonly args?: ReadonlyArray<string> | undefined
  readonly scorerCommand?: string | undefined
  readonly functionTarget?: string | undefined
  readonly direction: RsiMetricDirection
  readonly unitLabel: string
  readonly requireNullZero?: boolean | undefined
  readonly expectedSchemaId?: string | undefined
  readonly timeoutSeconds?: number | undefined
  readonly cases: ReadonlyArray<T6CustomScorerCaseInput>
}

export type SynthesizeBenchmarkRequest =
  | T1RepoPerformanceInput | T2PrReplayHarborInput | T3SupportOpsInput
  | T4CompanyOperatorInput | T5BrowserWorkflowInput | T6CustomScorerInput

// --- Scorer Subprocess Wire Decoding (`Schema.fromJsonString`) & Calibrator Types ---

export const RsiScorerStdoutLineSchema = Schema.Struct({
  schema: Schema.optional(Schema.String),
  passed: Schema.optional(Schema.Boolean),
  score_bps: Schema.Number,
  golden_regressed: Schema.optional(Schema.Boolean),
  harness_errors: Schema.optional(Schema.Number),
  metrics: Schema.optional(Schema.Record(Schema.String, Schema.Number)),
  model: Schema.optional(Schema.String),
  input_tokens: Schema.optional(Schema.Number),
  output_tokens: Schema.optional(Schema.Number),
  cached_input_tokens: Schema.optional(Schema.Number),
  cost_usd_micros: Schema.optional(Schema.Number)
})
export type RsiScorerStdoutLine = typeof RsiScorerStdoutLineSchema.Type

const decodeScorerStdoutJsonLine = Schema.decodeUnknownEffect(Schema.fromJsonString(RsiScorerStdoutLineSchema))
const decodeContractJson = Schema.decodeUnknownEffect(Schema.fromJsonString(RsiBenchmarkContractSchema))
const decodeScorerSpecJson = Schema.decodeUnknownEffect(Schema.fromJsonString(RsiSynthesizedScorerSpecSchema))
const decodePolicySpecJson = Schema.decodeUnknownEffect(Schema.fromJsonString(RsiBenchmarkPolicySpecSchema))
const decodeCaseArrayJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Array(RsiSynthesizedCaseSchema)))
const decodeStringArrayJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Array(Schema.String)))

export type RsiScorerProbeMode = "null_probe" | "broken_golden_probe" | "baseline_trial"

export interface RsiScorerProbeRequest {
  readonly benchmarkId: string; readonly slug: string
  readonly probeMode: RsiScorerProbeMode; readonly trialIndex: number
  readonly scorerSpec: RsiSynthesizedScorerSpec; readonly caseIds: ReadonlyArray<string>
  readonly timeoutMs: number; readonly cwd?: string | undefined
}

export interface RsiScorerProbeResult {
  readonly exitCode: number; readonly passed: boolean; readonly scoreBps: number
  readonly goldenRegressed: boolean; readonly harnessErrors: number
  readonly metrics: Readonly<Record<string, number>>; readonly durationMs: number
  readonly costUsdMicros?: number | undefined
  readonly usageSteps?: ReadonlyArray<RsiInferenceUsageStep> | undefined
}

export interface RsiScorerRunnerApi {
  readonly runProbe: (request: RsiScorerProbeRequest) => Effect.Effect<RsiScorerProbeResult, RsiBenchmarkSynthError>
}

export class RsiScorerRunner extends Context.Service<RsiScorerRunner, RsiScorerRunnerApi>()(
  "openagents/RsiScorerRunner"
) {}

export interface CalibrateBenchmarkRequest {
  readonly bundle: SynthesizedBenchmarkBundle
  readonly calibrationTrials?: number | undefined
  readonly trialTimeoutMs?: number | undefined
  readonly maxRepeatabilityCvBps?: number | undefined
  readonly expectedSchemaId?: string | undefined
  readonly cwd?: string | undefined
  readonly scorerRunner?: RsiScorerRunnerApi | undefined
}

export interface CalibrationTrialSample {
  readonly trialIndex: number; readonly passed: boolean; readonly scoreBps: number
  readonly goldenRegressed: boolean; readonly harnessErrors: number; readonly durationMs: number
  readonly metrics: Readonly<Record<string, number>>
}

export interface BenchmarkCalibrationReceipt {
  readonly benchmarkId: string; readonly slug: string; readonly status: "ready"
  readonly nullProbeMode: "null_probe" | "broken_golden_probe"
  readonly nullProbeCaughtFailure: true; readonly nullProbeScoreBps: number
  readonly baselineScoreBps: number; readonly baselineMeanScoreBps: number
  readonly baselineStdDevBps: number; readonly baselineCvBps: number
  readonly maxRepeatabilityCvBps: number; readonly harnessErrors: 0
  readonly trialSamples: ReadonlyArray<CalibrationTrialSample>
  readonly estimatedTrialUsdMicros: number; readonly estimatedRung1To3UsdMicros: number
  readonly estimatedRung1To3UsdDisplay: string; readonly recommendedConfirmTrialsPerCase: number
  readonly casesSha256: string; readonly scorerSha256: string; readonly policySha256: string
  readonly calibratedAtMs: number
}

// --- Pure Cryptographic Digest, Canonical JSON & USD Credits Formatting Helpers ---

const canonicalizeValue = (value: unknown): unknown => {
  if (value === null || typeof value !== "object") {
    return typeof value === "number" && Object.is(value, -0) ? 0 : value
  }
  if (Array.isArray(value)) return value.map(canonicalizeValue)
  const record = value as Readonly<Record<string, unknown>>
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(record).sort()) {
    const v = record[key]
    if (v !== undefined) out[key] = canonicalizeValue(v)
  }
  return out
}

export const canonicalJsonString = (value: unknown): string => JSON.stringify(canonicalizeValue(value))
export const sha256Hex = (input: string): string => createHash("sha256").update(input, "utf8").digest("hex")
export const isValidSha256Hex = (digest: string): boolean => /^[0-9a-f]{64}$/.test(digest)

/** Formats integer microdollars (`1 USD = 1_000_000`) strictly as `$X.XX` USD credits. */
export const formatUsdCreditsMicros = (usdMicros: number): string =>
  `$${(Math.max(0, Math.round(usdMicros)) / 1_000_000).toFixed(2)}`

export const normalizeRsiSlug = (raw: string): string => {
  const cleaned = raw.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/g, "")
  return cleaned.length >= 2 ? cleaned : cleaned.length === 1 ? `${cleaned}-loop` : "rsi-benchmark"
}

const buildScaffoldId = (template: RsiTemplateKind, slug: string, scorerSha256: string): string =>
  `rsi_${template.slice(0, 2).toLowerCase()}_${slug.replace(/[^a-z0-9-]/g, "").slice(0, 26)}_${scorerSha256.slice(0, 8)}`.slice(0, 48)

// --- Fail-Closed Secret & PII Scrubber (`memory-ledger` + `company-agent-bench` parity) ---

const EMAIL_PATTERN = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g
const US_PHONE_PATTERN = /(?<!\w)(?:\+?1[-.\s]?)?\(?\d{3}\)?[-.\s]\d{3}[-.\s]\d{4}(?!\w)/g
const JWT_PATTERN = /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g

const REDACTABLE_SECRET_PATTERNS: ReadonlyArray<RegExp> = [
  /-----BEGIN\s+[A-Z0-9 -]*PRIVATE\s+KEY-----[\s\S]*?-----END\s+[A-Z0-9 -]*PRIVATE\s+KEY-----/gi,
  /-----BEGIN\s+[A-Z0-9 -]*PRIVATE\s+KEY-----/gi,
  /(?<![A-Za-z0-9_-])sk-ant-[A-Za-z0-9_-]+/g,
  /(?<![A-Za-z0-9_])(?:sk|rk)_(?:live|test)_[A-Za-z0-9_]+/g,
  /(?<![A-Za-z0-9_-])sk-(?:proj|live|test|or|svcacct|admin)-[A-Za-z0-9_-]+/g,
  /(?<![A-Za-z0-9_-])sk-[A-Za-z0-9_-]{8,}\b/g,
  /(?<![A-Za-z0-9])(?:AKIA|ASIA)[0-9A-Z]{16}(?![A-Za-z0-9])/g,
  /(?<![A-Za-z0-9_])(?:ghp_|gho_|ghu_|ghs_|ghr_|github_pat_)[A-Za-z0-9_]+/g,
  /(?<![A-Za-z0-9_-])xox[baprs]-[A-Za-z0-9-]+/g,
  /(?<![A-Za-z0-9])nsec1[0-9a-z]{8,}/g,
  /(?<![A-Za-z0-9_-])AIza[0-9A-Za-z_-]{20,}/g,
  /\bAuthorization\s*:\s*Bearer\s+[A-Za-z0-9._~+/=-]{6,}/gi,
  /\bBearer\s+(?=[A-Za-z0-9._~+/=-]*[0-9._~+/=-])[A-Za-z0-9._~+/=-]{8,}/gi,
  JWT_PATTERN
]

const detectSecretRule = (text: string): string | null => {
  if (text.length === 0) return null
  const ledgerScan = scanMemoryWriteForSecrets({ text })
  if (!ledgerScan.ok) return ledgerScan.rule
  const directScan = scanMemorySecret(text)
  if (directScan.hasSecret) return directScan.rule
  return new RegExp(JWT_PATTERN.source, "g").test(text) ? "jwt_token" : null
}

const countEmailMatches = (text: string): number =>
  text.length === 0 ? 0 : (text.match(new RegExp(EMAIL_PATTERN.source, "g"))?.length ?? 0)

const scrubTextSync = (
  raw: string,
  fieldLabel: string,
  options?: RsiSanitizationOptions | undefined
): Effect.Effect<SanitizedBenchmarkText, RsiBenchmarkSynthError> =>
  Effect.suspend(() => {
    const scrubPii = options?.scrubPii ?? true
    const secretMode = options?.secretMode ?? "fail_closed"
    let text = raw
    let redactedSecretCount = 0
    let redactedPiiCount = 0

    if (secretMode === "fail_closed") {
      const rule = detectSecretRule(text)
      if (rule !== null) {
        return Effect.fail(synthErr("secret_leak_detected", 422, `Secret material detected in ${fieldLabel} (rule: ${rule}); benchmark synthesis refused fail-closed.`))
      }
    } else {
      for (const pat of REDACTABLE_SECRET_PATTERNS) {
        text = text.replace(new RegExp(pat.source, pat.flags), () => {
          redactedSecretCount += 1
          return "[REDACTED_SECRET]"
        })
      }
    }
    if (scrubPii) {
      text = text.replace(new RegExp(EMAIL_PATTERN.source, "g"), () => {
        redactedPiiCount += 1
        return "[REDACTED_EMAIL]"
      })
      text = text.replace(new RegExp(US_PHONE_PATTERN.source, "g"), () => {
        redactedPiiCount += 1
        return "[REDACTED_PHONE]"
      })
    }
    const residualRule = detectSecretRule(text)
    if (residualRule !== null) {
      return Effect.fail(synthErr("secret_leak_detected", 422, `Residual secret material survived sanitization in ${fieldLabel} (rule: ${residualRule}); refusing fail-closed.`))
    }
    return Effect.succeed({ text, redactedPiiCount, redactedSecretCount })
  })

const scrubUnknownTree = (
  value: unknown,
  fieldLabel: string,
  options: RsiSanitizationOptions | undefined,
  counters: { scannedCount: number; redactedPiiCount: number; redactedSecretCount: number }
): Effect.Effect<unknown, RsiBenchmarkSynthError> =>
  Effect.gen(function* () {
    if (typeof value === "string") {
      counters.scannedCount += 1
      const res = yield* scrubTextSync(value, fieldLabel, options)
      counters.redactedPiiCount += res.redactedPiiCount
      counters.redactedSecretCount += res.redactedSecretCount
      return res.text
    }
    if (Array.isArray(value)) {
      const out: Array<unknown> = []
      for (let i = 0; i < value.length; i++) out.push(yield* scrubUnknownTree(value[i], `${fieldLabel}[${i}]`, options, counters))
      return out
    }
    if (value !== null && typeof value === "object") {
      const record = value as Readonly<Record<string, unknown>>
      const out: Record<string, unknown> = {}
      for (const key of Object.keys(record)) {
        const keyCheck = yield* scrubTextSync(key, `${fieldLabel}.<key>`, options)
        counters.scannedCount += 1
        counters.redactedPiiCount += keyCheck.redactedPiiCount
        counters.redactedSecretCount += keyCheck.redactedSecretCount
        out[keyCheck.text] = yield* scrubUnknownTree(record[key], `${fieldLabel}.${key}`, options, counters)
      }
      return out
    }
    return value
  })

const collectStringsFromUnknown = (value: unknown, out: Array<string>): void => {
  if (typeof value === "string") out.push(value)
  else if (Array.isArray(value)) for (const item of value) collectStringsFromUnknown(item, out)
  else if (value !== null && typeof value === "object") {
    for (const [k, v] of Object.entries(value as Readonly<Record<string, unknown>>)) {
      out.push(k)
      collectStringsFromUnknown(v, out)
    }
  }
}

// --- Deterministic 3-Way Stratified Partitioner (`Dev` / `Canary` / `Confirm` / `Vault`) ---

export interface UnsplitBenchmarkCase {
  readonly caseId: string; readonly category: string; readonly prompt: string
  readonly candidatePayload: Readonly<Record<string, unknown>>
  readonly verifierPayload: Readonly<Record<string, unknown>>
}

export interface StratifiedSplitsResult {
  readonly dev: ReadonlyArray<RsiSynthesizedCase>
  readonly canaryCaseIds: ReadonlyArray<string>
  readonly confirm: ReadonlyArray<RsiSynthesizedCase>
  readonly vault: ReadonlyArray<RsiSynthesizedCase>
}

const computeSplitTargetCounts = (total: number) => {
  let vaultCount = Math.max(1, Math.round(total * 0.25))
  let confirmCount = Math.max(1, Math.round(total * 0.3))
  while (total - confirmCount - vaultCount < 1) {
    if (vaultCount >= confirmCount && vaultCount > 1) vaultCount -= 1
    else if (confirmCount > 1) confirmCount -= 1
    else break
  }
  return { devCount: total - confirmCount - vaultCount, confirmCount, vaultCount }
}

export const stratifyBenchmarkCases = (
  slug: string,
  cases: ReadonlyArray<UnsplitBenchmarkCase>
): Effect.Effect<StratifiedSplitsResult, RsiBenchmarkSynthError> =>
  Effect.suspend(() => {
    if (cases.length < 3) {
      return Effect.fail(synthErr("insufficient_cases", 422, `Benchmark synthesis requires at least 3 cases for Dev/Confirm/Vault splits (got ${cases.length}).`))
    }
    const seenIds = new Set<string>()
    const buckets = new Map<string, Array<UnsplitBenchmarkCase>>()
    for (const c of cases) {
      const id = c.caseId.trim()
      if (id.length === 0) return Effect.fail(synthErr("invalid_template_input", 400, "Every benchmark case must carry a non-empty caseId."))
      if (seenIds.has(id)) return Effect.fail(synthErr("invalid_template_input", 400, `Duplicate benchmark caseId "${id}" is not allowed.`))
      seenIds.add(id)
      const cat = c.category.trim().toLowerCase() || "general"
      const group = buckets.get(cat)
      if (group) group.push({ ...c, caseId: id, category: cat })
      else buckets.set(cat, [{ ...c, caseId: id, category: cat }])
    }

    const ordered: Array<UnsplitBenchmarkCase> = []
    for (const cat of [...buckets.keys()].sort()) {
      const group = buckets.get(cat) ?? []
      group.sort((a, b) => {
        const ha = sha256Hex(`${slug}:${cat}:${a.caseId}`)
        const hb = sha256Hex(`${slug}:${cat}:${b.caseId}`)
        return ha < hb ? -1 : ha > hb ? 1 : a.caseId.localeCompare(b.caseId)
      })
      ordered.push(...group)
    }

    const total = ordered.length
    const { devCount, confirmCount, vaultCount } = computeSplitTargetCounts(total)
    const targets: Record<RsiSplitKind, number> = { dev: devCount, confirm: confirmCount, vault: vaultCount }
    const assigned: Record<RsiSplitKind, number> = { dev: 0, confirm: 0, vault: 0 }
    const splitOrder: ReadonlyArray<RsiSplitKind> = ["dev", "confirm", "vault"]

    const preDev: Array<UnsplitBenchmarkCase> = []
    const confirm: Array<RsiSynthesizedCase> = []
    const vault: Array<RsiSynthesizedCase> = []
    const holdoutTag = `rsi:${slug}:holdout`

    for (let i = 0; i < total; i++) {
      const item = ordered[i]!
      let chosen: RsiSplitKind = "dev"
      let bestDeficit = Number.NEGATIVE_INFINITY
      for (const candidate of splitOrder) {
        if (assigned[candidate] >= targets[candidate]) continue
        const deficit = targets[candidate] * (i + 1) - assigned[candidate] * total
        if (deficit > bestDeficit) {
          bestDeficit = deficit
          chosen = candidate
        }
      }
      assigned[chosen] += 1
      if (chosen === "dev") {
        preDev.push(item)
      } else {
        ;(chosen === "confirm" ? confirm : vault).push({
          caseId: item.caseId, category: item.category, split: chosen, isCanary: false,
          visibility: "protected", holdoutTag, prompt: item.prompt,
          candidatePayload: item.candidatePayload, verifierPayload: item.verifierPayload
        })
      }
    }

    const canaryTarget = Math.min(12, Math.max(1, preDev.length))
    const canarySet = new Set<string>()
    let canaryAssigned = 0
    for (let i = 0; i < preDev.length; i++) {
      const remainingSlots = preDev.length - i
      const needed = canaryTarget - canaryAssigned
      const deficit = canaryTarget * (i + 1) - canaryAssigned * preDev.length
      if (needed > 0 && (needed >= remainingSlots || deficit >= 0)) {
        canarySet.add(preDev[i]!.caseId)
        canaryAssigned += 1
      }
    }

    const dev: Array<RsiSynthesizedCase> = preDev.map((item) => ({
      caseId: item.caseId, category: item.category, split: "dev", isCanary: canarySet.has(item.caseId),
      visibility: "workspace", holdoutTag: null, prompt: item.prompt,
      candidatePayload: item.candidatePayload, verifierPayload: item.verifierPayload
    }))

    return Effect.succeed({ dev, canaryCaseIds: dev.filter((d) => d.isCanary).map((d) => d.caseId), confirm, vault })
  })

// --- Bounded OS Subprocess Scorer Runner (Effect.callback + spawn + timeoutOption) ---

interface RawSubprocessOutput {
  readonly exitCode: number; readonly signal: NodeJS.Signals | null; readonly stdout: string; readonly stderr: string
}

const runBoundedSubprocess = (input: {
  readonly executable: string; readonly args: ReadonlyArray<string>
  readonly cwd?: string | undefined; readonly stdinText: string
  readonly probeMode?: RsiScorerProbeMode | undefined
}): Effect.Effect<RawSubprocessOutput, RsiBenchmarkSynthError> =>
  Effect.callback<RawSubprocessOutput, RsiBenchmarkSynthError>((resume) => {
    let settled = false
    let stdout = ""
    let stderr = ""
    const child = spawn(input.executable, [...input.args], {
      ...(input.cwd !== undefined ? { cwd: input.cwd } : {}),
      stdio: ["pipe", "pipe", "pipe"]
    })
    child.stdout.setEncoding("utf8")
    child.stderr.setEncoding("utf8")
    child.stdout.on("data", (chunk: string) => {
      if (stdout.length < RSI_MAX_SUBPROCESS_OUTPUT_BYTES) stdout += chunk.slice(0, RSI_MAX_SUBPROCESS_OUTPUT_BYTES - stdout.length)
    })
    child.stderr.on("data", (chunk: string) => {
      if (stderr.length < RSI_MAX_SUBPROCESS_OUTPUT_BYTES) stderr += chunk.slice(0, RSI_MAX_SUBPROCESS_OUTPUT_BYTES - stderr.length)
    })
    child.on("error", (err) => {
      if (settled) return
      settled = true
      resume(Effect.fail(synthErr("scorer_execution_failed", 502, `Scorer subprocess failed to launch ("${input.executable}"): ${err.message}`)))
    })
    child.on("close", (code, signal) => {
      if (settled) return
      settled = true
      resume(Effect.succeed({ exitCode: code ?? (signal !== null ? 137 : 1), signal, stdout, stderr }))
    })
    child.stdin.on("error", () => {
      // Child may close stdin early; exit status is reported by close listener.
    })
    child.stdin.end(input.stdinText, "utf8")

    return Effect.sync(() => {
      if (!settled && !child.killed) {
        settled = true
        child.kill("SIGKILL")
      }
    })
  })

const extractLastJsonLine = (stdout: string): string | null => {
  const lines = stdout.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.startsWith("{") && l.endsWith("}"))
  return lines.length > 0 ? (lines[lines.length - 1] ?? null) : null
}

export const defaultSubprocessScorerRunner: RsiScorerRunnerApi = {
  runProbe: Effect.fn("RsiScorerRunner.runProbe")(function* (request: RsiScorerProbeRequest) {
    const boundedTimeoutMs = Math.min(RSI_MAX_SCORER_TIMEOUT_SECONDS * 1_000, Math.max(100, Math.round(request.timeoutMs)))
    const stdinPayload = canonicalJsonString({
      benchmarkId: request.benchmarkId, slug: request.slug,
      probeMode: request.probeMode, trialIndex: request.trialIndex, caseIds: request.caseIds
    })

    const startedMs = yield* Clock.currentTimeMillis
    const maybeRaw = yield* runBoundedSubprocess({
      executable: request.scorerSpec.executable, args: request.scorerSpec.args,
      cwd: request.cwd, stdinText: `${stdinPayload}\n`, probeMode: request.probeMode
    }).pipe(Effect.timeoutOption(Duration.millis(boundedTimeoutMs)))
    const finishedMs = yield* Clock.currentTimeMillis
    const durationMs = Math.max(1, finishedMs - startedMs)

    if (Option.isNone(maybeRaw)) {
      return yield* synthErr("scorer_timeout", 504, `Scorer subprocess timed out after ${boundedTimeoutMs}ms during ${request.probeMode}.`)
    }
    const raw = maybeRaw.value
    if (raw.exitCode === 2) {
      return { exitCode: 2, passed: false, scoreBps: 0, goldenRegressed: false, harnessErrors: 1, metrics: {}, durationMs }
    }
    const jsonLine = extractLastJsonLine(raw.stdout)
    if (raw.exitCode === 1 && jsonLine === null) {
      return {
        exitCode: 1, passed: false, scoreBps: 0,
        goldenRegressed: request.probeMode === "broken_golden_probe", harnessErrors: 0, metrics: {}, durationMs
      }
    }
    if (raw.exitCode !== 0 && raw.exitCode !== 1) {
      return yield* synthErr("scorer_execution_failed", 502, `Scorer exited with unexpected status ${raw.exitCode} during ${request.probeMode}.`)
    }
    if (jsonLine === null) {
      return yield* synthErr("scorer_invalid_json", 422, `Scorer exited 0 during ${request.probeMode} without emitting a graded JSON line on stdout.`)
    }
    const decoded = yield* decodeScorerStdoutJsonLine(jsonLine).pipe(
      Effect.mapError(() => synthErr("scorer_invalid_json", 422, `Scorer stdout JSON line failed structural decoding during ${request.probeMode}.`))
    )
    if (!Number.isFinite(decoded.score_bps) || decoded.score_bps < 0) {
      return yield* synthErr("scorer_invalid_json", 422, `Scorer returned invalid score_bps (${String(decoded.score_bps)}) during ${request.probeMode}.`)
    }
    if (request.scorerSpec.expectedSchemaId !== undefined && decoded.schema !== request.scorerSpec.expectedSchemaId) {
      return yield* synthErr("scorer_schema_mismatch", 422, `Scorer schema tag "${decoded.schema ?? "<missing>"}" did not match expected "${request.scorerSpec.expectedSchemaId}".`)
    }
    const hasTokenUsage =
      (decoded.input_tokens !== undefined && decoded.input_tokens > 0) ||
      (decoded.output_tokens !== undefined && decoded.output_tokens > 0)
    const tokenStep: RsiInferenceUsageStep | undefined = hasTokenUsage
      ? {
          principal: "scorer",
          model: decoded.model ?? "openagents/pq4a",
          inputTokens: Math.max(0, Math.trunc(decoded.input_tokens ?? 0)),
          outputTokens: Math.max(0, Math.trunc(decoded.output_tokens ?? 0)),
          ...(decoded.cached_input_tokens !== undefined
            ? { cachedInputTokens: Math.max(0, Math.trunc(decoded.cached_input_tokens)) }
            : {})
        }
      : undefined
    const computedCostUsdMicros =
      decoded.cost_usd_micros !== undefined
        ? Math.max(0, Math.trunc(decoded.cost_usd_micros))
        : tokenStep !== undefined
          ? computeInferenceCostMicros({
              model: tokenStep.model,
              inputTokens: tokenStep.inputTokens,
              outputTokens: tokenStep.outputTokens,
              cachedInputTokens: tokenStep.cachedInputTokens
            })
          : undefined

    return {
      exitCode: raw.exitCode,
      passed: raw.exitCode === 0 ? (decoded.passed ?? true) : false,
      scoreBps: Math.round(decoded.score_bps),
      goldenRegressed: decoded.golden_regressed ?? false,
      harnessErrors: Math.max(0, Math.round(decoded.harness_errors ?? 0)),
      metrics: decoded.metrics ?? {},
      durationMs,
      ...(computedCostUsdMicros !== undefined ? { costUsdMicros: computedCostUsdMicros } : {}),
      ...(tokenStep !== undefined ? { usageSteps: [tokenStep] } : {})
    }
  })
}

// --- Template Builders (`T1`–`T6`) ---

interface RawTemplateBuildOutput {
  readonly slug: string; readonly targetKind: RsiTargetKind
  readonly recommendedLevers: ReadonlyArray<RsiLeverKind>
  readonly direction: RsiMetricDirection; readonly unitLabel: string
  readonly scorerSpec: RsiSynthesizedScorerSpec; readonly policySpec: RsiBenchmarkPolicySpec
  readonly rawCases: ReadonlyArray<UnsplitBenchmarkCase>
}

const requireNonEmpty = (value: string, fieldName: string): Effect.Effect<string, RsiBenchmarkSynthError> => {
  const trimmed = value.trim()
  return trimmed.length === 0
    ? Effect.fail(synthErr("invalid_template_input", 400, `Field "${fieldName}" must be non-empty.`))
    : Effect.succeed(trimmed)
}

const validateHttpEntryUrl = (rawUrl: string): Effect.Effect<string, RsiBenchmarkSynthError> =>
  Effect.suspend(() => {
    try {
      const parsed = new URL(rawUrl.trim())
      return parsed.protocol === "http:" || parsed.protocol === "https:"
        ? Effect.succeed(parsed.toString())
        : Effect.fail(synthErr("invalid_template_input", 400, `Browser workflow entryUrl must use http: or https: scheme (got "${parsed.protocol}").`))
    } catch {
      return Effect.fail(synthErr("invalid_template_input", 400, "Browser workflow entryUrl is not a valid URL."))
    }
  })

const makeTemplateOutput = (input: {
  readonly slug: string; readonly targetKind: RsiTargetKind
  readonly recommendedLevers: ReadonlyArray<RsiLeverKind>
  readonly direction: RsiMetricDirection; readonly unitLabel: string
  readonly scorerKind: RsiSynthesizedScorerSpec["scorerKind"]
  readonly executable: string; readonly args: ReadonlyArray<string>
  readonly goldenTestCmd?: string | null | undefined; readonly functionTarget?: string | null | undefined
  readonly timeoutSeconds?: number | undefined; readonly requireNullZero: boolean
  readonly expectedSchemaId?: string | undefined
  readonly confirmTrialsPerCase: number; readonly maxRepeatabilityCvBps: number
  readonly forbiddenPathGlobs: ReadonlyArray<string>
  readonly simpleSearchRegressionFloorRequired?: boolean | undefined
  readonly escalationPrecisionFloorBps?: number | null | undefined
  readonly rawCases: ReadonlyArray<UnsplitBenchmarkCase>
}): RawTemplateBuildOutput => ({
  slug: input.slug,
  targetKind: input.targetKind,
  recommendedLevers: input.recommendedLevers,
  direction: input.direction,
  unitLabel: input.unitLabel,
  scorerSpec: {
    scorerKind: input.scorerKind,
    environmentMode: "separate",
    executable: input.executable,
    args: [...input.args],
    goldenTestCmd: input.goldenTestCmd ?? null,
    functionTarget: input.functionTarget ?? null,
    timeoutSeconds: input.timeoutSeconds ?? RSI_DEFAULT_SCORER_TIMEOUT_SECONDS,
    requireNullZero: input.requireNullZero,
    ...(input.expectedSchemaId !== undefined ? { expectedSchemaId: input.expectedSchemaId } : {})
  },
  policySpec: {
    direction: input.direction,
    unitLabel: input.unitLabel,
    confirmTrialsPerCase: input.confirmTrialsPerCase,
    maxRepeatabilityCvBps: input.maxRepeatabilityCvBps,
    forbiddenPathGlobs: [...input.forbiddenPathGlobs],
    requireNullZero: input.requireNullZero,
    simpleSearchRegressionFloorRequired: input.simpleSearchRegressionFloorRequired ?? false,
    escalationPrecisionFloorBps: input.escalationPrecisionFloorBps ?? null
  },
  rawCases: input.rawCases
})

const buildTemplateCases = (
  req: SynthesizeBenchmarkRequest
): Effect.Effect<RawTemplateBuildOutput, RsiBenchmarkSynthError> =>
  Effect.gen(function* () {
    const confirmTrialsPerCase = Math.max(1, Math.round(req.confirmTrialsPerCase ?? RSI_DEFAULT_CONFIRM_TRIALS_PER_CASE))
    const maxRepeatabilityCvBps = Math.max(1, Math.round(req.maxRepeatabilityCvBps ?? RSI_DEFAULT_MAX_REPEATABILITY_CV_BPS))

    switch (req.template) {
      case "T1_repo_performance": {
        const repoSlug = yield* requireNonEmpty(req.repoSlug, "repoSlug")
        const goldenTestCmd = yield* requireNonEmpty(req.goldenTestCmd, "goldenTestCmd")
        const benchCmd = yield* requireNonEmpty(req.benchCmd, "benchCmd")
        const unitLabel = yield* requireNonEmpty(req.unitLabel, "unitLabel")
        const workloadCount = Math.round(req.workloadCount ?? 20)
        if (workloadCount < 3 || workloadCount > 1_000) {
          return yield* synthErr("insufficient_cases", 422, `T1 workloadCount must be 3..1000 (got ${workloadCount}).`)
        }
        const categories = req.workloadCategories && req.workloadCategories.length > 0
          ? req.workloadCategories
          : ["steady_state", "burst_concurrency", "cold_cache", "skewed_payload"]
        const slug = normalizeRsiSlug(req.slug ?? `${repoSlug}-perf`)
        const rawCases: Array<UnsplitBenchmarkCase> = []
        for (let i = 0; i < workloadCount; i++) {
          const category = categories[i % categories.length] ?? "steady_state"
          const seedHex = sha256Hex(`${repoSlug}:${slug}:${category}:${i}`).slice(0, 8)
          rawCases.push({
            caseId: `t1_wl_${String(i + 1).padStart(3, "0")}_${seedHex}`,
            category,
            prompt: `Optimize ${unitLabel} (${req.direction}) on ${repoSlug} for workload "${category}" while keeping golden suite (${goldenTestCmd}) 100% green.`,
            candidatePayload: { repoSlug, workloadProfile: category, direction: req.direction, unitLabel },
            verifierPayload: {
              environment_mode: "separate", goldenTestCmd, goldenRequiredPassRateBps: 10_000,
              benchCmd, workloadSeed: Number.parseInt(seedHex, 16), workloadProfile: category, direction: req.direction, unitLabel
            }
          })
        }
        return makeTemplateOutput({
          slug, targetKind: "codebase",
          recommendedLevers: ["L-B_skill_tool_recipe", "L-C_repo_code_harness", "L-E_exact_authority_core"],
          direction: req.direction, unitLabel, scorerKind: "repo_golden_and_bench",
          executable: "/bin/sh", args: ["-c", `${goldenTestCmd} && ${benchCmd}`], goldenTestCmd,
          requireNullZero: false, confirmTrialsPerCase, maxRepeatabilityCvBps,
          forbiddenPathGlobs: req.forbiddenPathGlobs ?? DEFAULT_CODE_FORBIDDEN_GLOBS, rawCases
        })
      }

      case "T2_pr_replay_harbor": {
        const repoSlug = yield* requireNonEmpty(req.repoSlug, "repoSlug")
        const unitLabel = (req.unitLabel ?? "Pass@1 (%)").trim() || "Pass@1 (%)"
        const slug = normalizeRsiSlug(req.slug ?? `${repoSlug}-pr-replay`)
        if (req.records.length < 3) return yield* synthErr("insufficient_cases", 422, `T2 requires >= 3 PR/ATIF records (got ${req.records.length}).`)
        const rawCases: Array<UnsplitBenchmarkCase> = []
        for (let i = 0; i < req.records.length; i++) {
          const rec = req.records[i]!
          const baseSha = rec.baseSha.trim().toLowerCase()
          if (!/^[0-9a-f]{7,64}$/.test(baseSha)) return yield* synthErr("invalid_template_input", 400, `T2 record[${i}] baseSha "${rec.baseSha}" must be 7..64 hex chars.`)
          const prompt = yield* requireNonEmpty(rec.issueOrPrPrompt, `records[${i}].issueOrPrPrompt`)
          const testDiff = yield* requireNonEmpty(rec.postMergeTestDiff, `records[${i}].postMergeTestDiff`)
          rawCases.push({
            caseId: rec.recordId?.trim() || `t2_pr_${String(i + 1).padStart(3, "0")}_${baseSha.slice(0, 8)}`,
            category: (rec.domain ?? "general").trim().toLowerCase() || "general",
            prompt,
            candidatePayload: {
              repoSlug, baseSha, prompt,
              ...(rec.atifTrajectoryRef !== undefined ? { atifTrajectoryRef: rec.atifTrajectoryRef } : {})
            },
            verifierPayload: {
              harborCompatible: true,
              verifier: { environment_mode: "separate", postMergeTestDiff: testDiff, testCommand: rec.testCommand ?? "pnpm test" }
            }
          })
        }
        return makeTemplateOutput({
          slug, targetKind: "coding_agent",
          recommendedLevers: ["L-A_prompt_context", "L-B_skill_tool_recipe", "L-C_repo_code_harness", "L-E_exact_authority_core", "L-F_sovereign_lora"],
          direction: "maximize", unitLabel, scorerKind: "harbor_separate",
          executable: "/usr/bin/env", args: ["harbor-verify", "--environment-mode", "separate"],
          requireNullZero: true, confirmTrialsPerCase, maxRepeatabilityCvBps,
          forbiddenPathGlobs: req.forbiddenPathGlobs ?? DEFAULT_CODE_FORBIDDEN_GLOBS, rawCases
        })
      }

      case "T3_support_ops": {
        const slug = normalizeRsiSlug(req.slug ?? "support-ops-resolution")
        const unitLabel = (req.unitLabel ?? "Verified Resolution (%)").trim() || "Verified Resolution (%)"
        const floorBps = Math.min(10_000, Math.max(0, Math.round(req.escalationPrecisionFloorBps ?? RSI_DEFAULT_ESCALATION_PRECISION_FLOOR_BPS)))
        if (req.records.length < 3) return yield* synthErr("insufficient_cases", 422, `T3 requires >= 3 support records (got ${req.records.length}).`)
        const rawCases: Array<UnsplitBenchmarkCase> = []
        for (let i = 0; i < req.records.length; i++) {
          const rec = req.records[i]!
          const threadId = yield* requireNonEmpty(rec.threadId, `records[${i}].threadId`)
          const verifiedResolution = yield* requireNonEmpty(rec.verifiedResolution, `records[${i}].verifiedResolution`)
          const category = (yield* requireNonEmpty(rec.category, `records[${i}].category`)).toLowerCase()
          if (rec.inboundMessages.length === 0) return yield* synthErr("invalid_template_input", 400, `T3 record "${threadId}" requires >= 1 inboundMessage.`)
          const inbound: Array<string> = []
          for (let j = 0; j < rec.inboundMessages.length; j++) inbound.push(yield* requireNonEmpty(rec.inboundMessages[j] ?? "", `records[${i}].inboundMessages[${j}]`))
          rawCases.push({
            caseId: `t3_sup_${threadId}`, category, prompt: inbound.join("\n\n"),
            candidatePayload: { threadId, category, inboundMessages: inbound },
            verifierPayload: {
              environment_mode: "separate", verifiedResolution, shouldEscalate: rec.shouldEscalate,
              citationRefs: [...(rec.citationRefs ?? [])], escalationPrecisionFloorBps: floorBps
            }
          })
        }
        return makeTemplateOutput({
          slug, targetKind: "support_ops",
          recommendedLevers: ["L-A_prompt_context", "L-B_skill_tool_recipe", "L-D_operator_policy", "L-F_sovereign_lora"],
          direction: "maximize", unitLabel, scorerKind: "support_ops_grader",
          executable: "/usr/bin/env", args: ["oa-rsi-support-grader"], functionTarget: "openagents.rsi.support_grader",
          requireNullZero: true, confirmTrialsPerCase, maxRepeatabilityCvBps,
          forbiddenPathGlobs: req.forbiddenPathGlobs ?? DEFAULT_ARTIFACT_FORBIDDEN_GLOBS,
          escalationPrecisionFloorBps: floorBps, rawCases
        })
      }

      case "T4_company_operator": {
        const workspaceId = yield* requireNonEmpty(req.workspaceId, "workspaceId")
        const slug = normalizeRsiSlug(req.slug ?? `${workspaceId}-operator`)
        const unitLabel = (req.unitLabel ?? "Colleague Elo").trim() || "Colleague Elo"
        if (req.cases.length < 3) return yield* synthErr("insufficient_cases", 422, `T4 requires >= 3 replay cases (got ${req.cases.length}).`)
        const rawCases: Array<UnsplitBenchmarkCase> = []
        for (let i = 0; i < req.cases.length; i++) {
          const item = req.cases[i]!
          const caseId = yield* requireNonEmpty(item.caseId, `cases[${i}].caseId`)
          const domain = (yield* requireNonEmpty(item.domain, `cases[${i}].domain`)).toLowerCase()
          const expectedText = yield* requireNonEmpty(item.targetMessage.expectedText, `cases[${i}].targetMessage.expectedText`)
          const targetTs = item.targetMessage.timestampMs
          if (!Number.isFinite(targetTs) || targetTs <= 0) return yield* synthErr("invalid_template_input", 400, `T4 case "${caseId}" targetMessage.timestampMs must be > 0.`)
          for (const fact of item.contextFacts) {
            if (!Number.isFinite(fact.timestampMs) || fact.timestampMs >= targetTs) {
              return yield* synthErr("temporal_leakage_detected", 422, `Temporal cutoff violation in T4 case "${caseId}": contextFact "${fact.factId}" (${String(fact.timestampMs)}) >= target (${String(targetTs)}).`)
            }
          }
          for (const msg of item.priorMessages) {
            if (!Number.isFinite(msg.timestampMs) || msg.timestampMs >= targetTs) {
              return yield* synthErr("temporal_leakage_detected", 422, `Temporal cutoff violation in T4 case "${caseId}": priorMessage "${msg.messageId}" (${String(msg.timestampMs)}) >= target (${String(targetTs)}).`)
            }
          }
          const sortedPrior = [...item.priorMessages].sort((a, b) => a.timestampMs - b.timestampMs)
          const sortedFacts = [...item.contextFacts].sort((a, b) => a.timestampMs - b.timestampMs)
          rawCases.push({
            caseId, category: domain,
            prompt: sortedPrior.length > 0 ? sortedPrior.map((m) => `[${m.authorId}] ${m.text}`).join("\n") : `[Thread ${item.threadId}] Respond at cutoff < ${targetTs}`,
            candidatePayload: {
              workspaceId, channelId: item.channelId, threadId: item.threadId,
              cutoffTimestampMs: targetTs, priorMessages: sortedPrior, contextBank: sortedFacts
            },
            verifierPayload: {
              environment_mode: "separate", targetTimestampMs: targetTs, targetAuthorId: item.targetMessage.authorId,
              expectedText, callStance: item.targetMessage.callStance ?? "investigate_targeted", simpleChronologicalSearchFloorRequired: true
            }
          })
        }
        return makeTemplateOutput({
          slug, targetKind: "company_operator",
          recommendedLevers: ["L-A_prompt_context", "L-D_operator_policy", "L-F_sovereign_lora"],
          direction: "maximize", unitLabel, scorerKind: "company_operator_replay",
          executable: "/bin/sh", args: ["evals/company-agent-bench/run.sh"],
          requireNullZero: true, confirmTrialsPerCase, maxRepeatabilityCvBps,
          forbiddenPathGlobs: req.forbiddenPathGlobs ?? DEFAULT_ARTIFACT_FORBIDDEN_GLOBS,
          simpleSearchRegressionFloorRequired: true, rawCases
        })
      }

      case "T5_browser_workflow": {
        const recipeId = yield* requireNonEmpty(req.recipeId, "recipeId")
        const entryUrl = yield* validateHttpEntryUrl(req.entryUrl)
        const slug = normalizeRsiSlug(req.slug ?? `${recipeId}-browser`)
        const unitLabel = (req.unitLabel ?? "Workflow Completion (%)").trim() || "Workflow Completion (%)"
        if (req.fixtures.length < 3) return yield* synthErr("insufficient_cases", 422, `T5 requires >= 3 recipe fixtures (got ${req.fixtures.length}).`)
        const rawCases: Array<UnsplitBenchmarkCase> = []
        for (let i = 0; i < req.fixtures.length; i++) {
          const fx = req.fixtures[i]!
          const fixtureId = yield* requireNonEmpty(fx.fixtureId, `fixtures[${i}].fixtureId`)
          if (fx.expectedAssertions.length === 0) return yield* synthErr("invalid_template_input", 400, `T5 fixture "${fixtureId}" requires >= 1 expectedAssertion.`)
          rawCases.push({
            caseId: `t5_br_${fixtureId}`,
            category: (fx.category ?? "workflow").trim().toLowerCase() || "workflow",
            prompt: `Execute browser recipe "${recipeId}" starting at ${entryUrl} for fixture "${fixtureId}".`,
            candidatePayload: { recipeId, entryUrl, fixtureId, fixtureInputs: fx.fixtureInputs },
            verifierPayload: { environment_mode: "separate", recipeId, expectedAssertions: fx.expectedAssertions }
          })
        }
        return makeTemplateOutput({
          slug, targetKind: "browser_workflow",
          recommendedLevers: ["L-A_prompt_context", "L-B_skill_tool_recipe"],
          direction: "maximize", unitLabel, scorerKind: "browser_recipe_replay",
          executable: "/usr/bin/env", args: ["oa-rsi-browser-replay", "--recipe", recipeId],
          functionTarget: "openagents.browser.replay_recipe",
          requireNullZero: true, confirmTrialsPerCase, maxRepeatabilityCvBps,
          forbiddenPathGlobs: req.forbiddenPathGlobs ?? DEFAULT_ARTIFACT_FORBIDDEN_GLOBS, rawCases
        })
      }

      case "T6_custom_scorer": {
        const unitLabel = yield* requireNonEmpty(req.unitLabel, "unitLabel")
        const slug = normalizeRsiSlug(req.slug ?? "custom-scorer-bench")
        if (req.cases.length < 3) return yield* synthErr("insufficient_cases", 422, `T6 requires >= 3 cases (got ${req.cases.length}).`)
        const timeoutSeconds = Math.round(req.timeoutSeconds ?? RSI_DEFAULT_SCORER_TIMEOUT_SECONDS)
        if (timeoutSeconds < 1 || timeoutSeconds > RSI_MAX_SCORER_TIMEOUT_SECONDS) {
          return yield* synthErr("invalid_template_input", 400, `T6 timeoutSeconds must be 1..${RSI_MAX_SCORER_TIMEOUT_SECONDS}.`)
        }
        let executable: string
        let args: ReadonlyArray<string>
        let functionTarget: string | null = null
        if (req.scorerKind === "openagents.function") {
          functionTarget = yield* requireNonEmpty(req.functionTarget ?? req.scorerCommand ?? "", "functionTarget")
          executable = req.executable?.trim() || "/usr/bin/env"
          args = req.args ?? ["openagents-fn-invoke", functionTarget]
        } else if (req.executable !== undefined && req.executable.trim().length > 0) {
          executable = req.executable.trim()
          args = req.args ?? []
        } else {
          const cmd = yield* requireNonEmpty(req.scorerCommand ?? "", "scorerCommand")
          executable = "/bin/sh"
          args = ["-c", cmd]
        }
        const requireNullZero = req.requireNullZero ?? (req.direction === "maximize")
        const rawCases: Array<UnsplitBenchmarkCase> = []
        for (let i = 0; i < req.cases.length; i++) {
          const item = req.cases[i]!
          const caseId = yield* requireNonEmpty(item.caseId, `cases[${i}].caseId`)
          const prompt = yield* requireNonEmpty(item.prompt, `cases[${i}].prompt`)
          rawCases.push({
            caseId,
            category: (item.category ?? "custom").trim().toLowerCase() || "custom",
            prompt,
            candidatePayload: { prompt, ...(item.candidateInput ?? {}) },
            verifierPayload: { environment_mode: "separate", ...(item.verifierGroundTruth ?? {}) }
          })
        }
        return makeTemplateOutput({
          slug, targetKind: "custom",
          recommendedLevers: [
            "L-A_prompt_context", "L-B_skill_tool_recipe", "L-C_repo_code_harness",
            "L-D_operator_policy", "L-E_exact_authority_core", "L-F_sovereign_lora"
          ],
          direction: req.direction, unitLabel, scorerKind: req.scorerKind,
          executable, args, functionTarget, timeoutSeconds, requireNullZero,
          expectedSchemaId: req.expectedSchemaId, confirmTrialsPerCase, maxRepeatabilityCvBps,
          forbiddenPathGlobs: req.forbiddenPathGlobs ?? DEFAULT_CODE_FORBIDDEN_GLOBS, rawCases
        })
      }
    }
  })

// --- RsiBenchmarkSynthesizer Service (`Context.Service` + `Layer.effect`) ---

export interface RsiBenchmarkSynthesizerApi {
  readonly sanitizeBenchmarkText: (raw: string, options?: RsiSanitizationOptions | undefined) => Effect.Effect<SanitizedBenchmarkText, RsiBenchmarkSynthError>
  readonly assertCleanBenchmarkCases: (cases: ReadonlyArray<RsiSynthesizedCase>, options?: { readonly requireNoEmails?: boolean | undefined } | undefined) => Effect.Effect<RsiSanitizationReceipt, RsiBenchmarkSynthError>
  readonly synthesizeBenchmark: (request: SynthesizeBenchmarkRequest) => Effect.Effect<SynthesizedBenchmarkBundle, RsiBenchmarkSynthError>
  readonly loadSynthesizedBenchmark: (outputDir: string) => Effect.Effect<SynthesizedBenchmarkBundle, RsiBenchmarkSynthError>
  readonly calibrateBenchmark: (request: CalibrateBenchmarkRequest) => Effect.Effect<BenchmarkCalibrationReceipt, RsiBenchmarkSynthError>
  readonly getBenchmark: (benchmarkId: string) => Effect.Effect<SynthesizedBenchmarkBundle, RsiBenchmarkSynthError>
  readonly mineFromGitHistory: (request: Omit<MineGitHistoryRequest, "source">) => Effect.Effect<MineBenchmarkResult, RsiBenchmarkSynthError>
  readonly mineFromAtifSessions: (request: Omit<MineAtifSessionsRequest, "source">) => Effect.Effect<MineBenchmarkResult, RsiBenchmarkSynthError>
  readonly mineFromSupportExport: (request: Omit<MineSupportExportRequest, "source">) => Effect.Effect<MineBenchmarkResult, RsiBenchmarkSynthError>
  readonly mineBenchmark: (request: MineBenchmarkRequest) => Effect.Effect<MineBenchmarkResult, RsiBenchmarkSynthError>
}

export interface RsiBenchmarkSynthesizerLayerOptions {
  readonly scorerRunner?: RsiScorerRunnerApi | undefined
  readonly defaultWorkspaceRoot?: string | undefined
}

export class RsiBenchmarkSynthesizer extends Context.Service<
  RsiBenchmarkSynthesizer,
  RsiBenchmarkSynthesizerApi
>()("openagents/RsiBenchmarkSynthesizer") {
  static readonly makeLayer = (
    opts?: RsiBenchmarkSynthesizerLayerOptions | undefined
  ): Layer.Layer<RsiBenchmarkSynthesizer, never, FileSystem.FileSystem | Path.Path> =>
    Layer.effect(
      RsiBenchmarkSynthesizer,
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const pathSvc = yield* Path.Path
        const defaultRunner = opts?.scorerRunner ?? defaultSubprocessScorerRunner
        const workspaceRoot = opts?.defaultWorkspaceRoot ?? "/workspace/rsi"
        const bundlesRef = yield* Ref.make<ReadonlyMap<string, SynthesizedBenchmarkBundle>>(new Map())

        const artifactFileLayout = (outputDir: string): RsiPersistedArtifacts => {
          const splitsDir = pathSvc.join(outputDir, "splits")
          const protectedDir = pathSvc.join(outputDir, "protected")
          return {
            outputDir,
            contractPath: pathSvc.join(outputDir, "contract.json"),
            scorerPath: pathSvc.join(outputDir, "scorer.json"),
            policyPath: pathSvc.join(outputDir, "policy.json"),
            devSplitPath: pathSvc.join(splitsDir, "dev.json"),
            canarySplitPath: pathSvc.join(splitsDir, "canary.json"),
            confirmProtectedPath: pathSvc.join(protectedDir, "confirm.json"),
            vaultProtectedPath: pathSvc.join(protectedDir, "vault.json")
          }
        }

        const sanitizeBenchmarkText = Effect.fn("RsiBenchmarkSynthesizer.sanitizeBenchmarkText")(
          function* (raw: string, options?: RsiSanitizationOptions | undefined) {
            return yield* scrubTextSync(raw, "benchmarkText", options)
          }
        )

        const assertCleanBenchmarkCases = Effect.fn("RsiBenchmarkSynthesizer.assertCleanBenchmarkCases")(
          function* (
            cases: ReadonlyArray<RsiSynthesizedCase>,
            options?: { readonly requireNoEmails?: boolean | undefined } | undefined
          ) {
            const allStrings: Array<string> = []
            for (const c of cases) {
              allStrings.push(c.caseId, c.category, c.prompt)
              collectStringsFromUnknown(c.candidatePayload, allStrings)
              collectStringsFromUnknown(c.verifierPayload, allStrings)
            }
            let leakedEmails = 0
            for (const s of allStrings) {
              const rule = detectSecretRule(s)
              if (rule !== null) {
                return yield* synthErr("secret_leak_detected", 422, `Assertion failed: secret material detected in synthesized benchmark cases (rule: ${rule}).`)
              }
              leakedEmails += countEmailMatches(s)
            }
            if ((options?.requireNoEmails ?? false) && leakedEmails > 0) {
              return yield* synthErr("secret_leak_detected", 422, `Assertion failed: ${leakedEmails} unredacted email address(es) remained after PII scrubbing.`)
            }
            return {
              checked: true as const, scannedCount: allStrings.length,
              redactedPiiCount: 0, redactedSecretCount: 0, leakedSecrets: 0 as const, leakedEmails
            }
          }
        )

        const persistBundleArtifacts = Effect.fn("RsiBenchmarkSynthesizer.persistBundleArtifacts")(
          function* (input: {
            readonly outputDir: string; readonly contract: RsiBenchmarkContract
            readonly scorerSpec: RsiSynthesizedScorerSpec; readonly policySpec: RsiBenchmarkPolicySpec
            readonly splits: StratifiedSplitsResult
          }) {
            const layout = artifactFileLayout(input.outputDir)
            yield* Effect.gen(function* () {
              yield* fs.makeDirectory(pathSvc.dirname(layout.devSplitPath), { recursive: true })
              yield* fs.makeDirectory(pathSvc.dirname(layout.confirmProtectedPath), { recursive: true })
              yield* fs.writeFileString(layout.contractPath, canonicalJsonString(input.contract))
              yield* fs.writeFileString(layout.scorerPath, canonicalJsonString(input.scorerSpec))
              yield* fs.writeFileString(layout.policyPath, canonicalJsonString(input.policySpec))
              yield* fs.writeFileString(layout.devSplitPath, canonicalJsonString(input.splits.dev))
              yield* fs.writeFileString(layout.canarySplitPath, canonicalJsonString(input.splits.canaryCaseIds))
              yield* fs.writeFileString(layout.confirmProtectedPath, canonicalJsonString(input.splits.confirm))
              yield* fs.writeFileString(layout.vaultProtectedPath, canonicalJsonString(input.splits.vault))
            }).pipe(
              Effect.mapError((cause) => synthErr("artifact_persistence_failed", 500, `Failed to persist benchmark artifacts to "${input.outputDir}": ${cause.message}`))
            )
            return layout
          }
        )

        const synthesizeBenchmark = Effect.fn("RsiBenchmarkSynthesizer.synthesizeBenchmark")(
          function* (request: SynthesizeBenchmarkRequest) {
            const nowMs = yield* Clock.currentTimeMillis
            const built = yield* buildTemplateCases(request)
            const scrubPii = request.sanitization?.scrubPii ?? true
            const counters = { scannedCount: 0, redactedPiiCount: 0, redactedSecretCount: 0 }

            const scrubbedCases: Array<UnsplitBenchmarkCase> = []
            for (let i = 0; i < built.rawCases.length; i++) {
              const rawCase = built.rawCases[i]!
              const idCheck = yield* scrubTextSync(rawCase.caseId, `case[${i}].caseId`, request.sanitization)
              const catCheck = yield* scrubTextSync(rawCase.category, `case[${i}].category`, request.sanitization)
              const promptCheck = yield* scrubTextSync(rawCase.prompt, `case[${i}].prompt`, request.sanitization)
              counters.scannedCount += 3
              counters.redactedPiiCount += idCheck.redactedPiiCount + catCheck.redactedPiiCount + promptCheck.redactedPiiCount
              counters.redactedSecretCount += idCheck.redactedSecretCount + catCheck.redactedSecretCount + promptCheck.redactedSecretCount

              const candidatePayload = (yield* scrubUnknownTree(rawCase.candidatePayload, `case[${i}].candidatePayload`, request.sanitization, counters)) as Readonly<Record<string, unknown>>
              const verifierPayload = (yield* scrubUnknownTree(rawCase.verifierPayload, `case[${i}].verifierPayload`, request.sanitization, counters)) as Readonly<Record<string, unknown>>
              scrubbedCases.push({ caseId: idCheck.text, category: catCheck.text, prompt: promptCheck.text, candidatePayload, verifierPayload })
            }

            const splits = yield* stratifyBenchmarkCases(built.slug, scrubbedCases)
            const leakAudit = yield* assertCleanBenchmarkCases([...splits.dev, ...splits.confirm, ...splits.vault], { requireNoEmails: scrubPii })

            const casesSha256 = sha256Hex(canonicalJsonString({ dev: splits.dev, canaryCaseIds: splits.canaryCaseIds, confirm: splits.confirm, vault: splits.vault }))
            const scorerSha256 = sha256Hex(canonicalJsonString(built.scorerSpec))
            const policySha256 = sha256Hex(canonicalJsonString(built.policySpec))
            const benchmarkId = `rsib_${sha256Hex(`${built.slug}:${casesSha256}:${scorerSha256}`).slice(0, 16)}`
            const scaffoldId = buildScaffoldId(request.template, built.slug, scorerSha256)

            const contract: RsiBenchmarkContract = {
              benchmarkId, scaffoldId, direction: built.direction, unitLabel: built.unitLabel,
              casesSha256, scorerSha256, policySha256,
              devCaseCount: splits.dev.length, canaryCaseCount: splits.canaryCaseIds.length,
              confirmCaseCount: splits.confirm.length, vaultCaseCount: splits.vault.length,
              confirmTrialsPerCase: built.policySpec.confirmTrialsPerCase,
              maxRepeatabilityCvBps: built.policySpec.maxRepeatabilityCvBps,
              forbiddenPathGlobs: [...built.policySpec.forbiddenPathGlobs]
            }

            const resolvedOutputDir = request.outputDir ?? pathSvc.join(workspaceRoot, built.slug, "benchmark")
            const artifacts = (request.persistArtifacts ?? true)
              ? yield* persistBundleArtifacts({ outputDir: resolvedOutputDir, contract, scorerSpec: built.scorerSpec, policySpec: built.policySpec, splits })
              : null

            const bundle: SynthesizedBenchmarkBundle = {
              benchmarkId, slug: built.slug, template: request.template, targetKind: built.targetKind,
              recommendedLevers: [...built.recommendedLevers], contract, scorerSpec: built.scorerSpec, policySpec: built.policySpec,
              splits: { dev: [...splits.dev], canaryCaseIds: [...splits.canaryCaseIds], confirm: [...splits.confirm], vault: [...splits.vault] },
              sanitization: {
                checked: true, scannedCount: counters.scannedCount,
                redactedPiiCount: counters.redactedPiiCount, redactedSecretCount: counters.redactedSecretCount,
                leakedSecrets: 0, leakedEmails: leakAudit.leakedEmails
              },
              artifacts, synthesizedAtMs: nowMs
            }

            yield* Ref.update(bundlesRef, (prev) => {
              const next = new Map(prev)
              next.set(benchmarkId, bundle)
              return next
            })
            yield* Effect.logInfo("Synthesized and stratified RSI benchmark bundle").pipe(
              Effect.annotateLogs({ benchmarkId, slug: built.slug, template: request.template, devCases: contract.devCaseCount, confirmCases: contract.confirmCaseCount, vaultCases: contract.vaultCaseCount })
            )
            return bundle
          }
        )

        const loadSynthesizedBenchmark = Effect.fn("RsiBenchmarkSynthesizer.loadSynthesizedBenchmark")(
          function* (outputDir: string) {
            const layout = artifactFileLayout(outputDir)
            const readText = (p: string) =>
              fs.readFileString(p).pipe(Effect.mapError(() => synthErr("benchmark_not_found", 404, `Persisted benchmark artifact not found at "${p}".`)))

            const [contractRaw, scorerRaw, policyRaw, devRaw, canaryRaw, confirmRaw, vaultRaw] = yield* Effect.all([
              readText(layout.contractPath), readText(layout.scorerPath), readText(layout.policyPath),
              readText(layout.devSplitPath), readText(layout.canarySplitPath),
              readText(layout.confirmProtectedPath), readText(layout.vaultProtectedPath)
            ])
            const mapDecodeErr = (label: string) => () => synthErr("scorer_invalid_json", 422, `Failed to decode persisted benchmark ${label} JSON via Schema.fromJsonString.`)

            const contract = yield* decodeContractJson(contractRaw).pipe(Effect.mapError(mapDecodeErr("contract")))
            const scorerSpec = yield* decodeScorerSpecJson(scorerRaw).pipe(Effect.mapError(mapDecodeErr("scorerSpec")))
            const policySpec = yield* decodePolicySpecJson(policyRaw).pipe(Effect.mapError(mapDecodeErr("policySpec")))
            const dev = yield* decodeCaseArrayJson(devRaw).pipe(Effect.mapError(mapDecodeErr("devSplit")))
            const canaryCaseIds = yield* decodeStringArrayJson(canaryRaw).pipe(Effect.mapError(mapDecodeErr("canarySplit")))
            const confirm = yield* decodeCaseArrayJson(confirmRaw).pipe(Effect.mapError(mapDecodeErr("confirmSplit")))
            const vault = yield* decodeCaseArrayJson(vaultRaw).pipe(Effect.mapError(mapDecodeErr("vaultSplit")))

            if (
              sha256Hex(canonicalJsonString({ dev, canaryCaseIds, confirm, vault })) !== contract.casesSha256 ||
              sha256Hex(canonicalJsonString(scorerSpec)) !== contract.scorerSha256 ||
              sha256Hex(canonicalJsonString(policySpec)) !== contract.policySha256
            ) {
              return yield* synthErr("invalid_template_input", 422, "Persisted benchmark SHA-256 digest mismatch detected; refusing tampered split or scorer manifest.")
            }

            const sanitization = yield* assertCleanBenchmarkCases([...dev, ...confirm, ...vault])
            const loadedAtMs = yield* Clock.currentTimeMillis
            return {
              benchmarkId: contract.benchmarkId,
              slug: normalizeRsiSlug(pathSvc.basename(pathSvc.dirname(outputDir)) || "rsi-bench"),
              template: "T6_custom_scorer" as const, targetKind: "custom" as const,
              recommendedLevers: ["L-A_prompt_context", "L-B_skill_tool_recipe", "L-C_repo_code_harness"],
              contract, scorerSpec, policySpec,
              splits: { dev, canaryCaseIds, confirm, vault },
              sanitization, artifacts: layout, synthesizedAtMs: loadedAtMs
            } satisfies SynthesizedBenchmarkBundle
          }
        )

        const calibrateBenchmark = Effect.fn("RsiBenchmarkSynthesizer.calibrateBenchmark")(
          function* (request: CalibrateBenchmarkRequest) {
            const runner = request.scorerRunner ?? defaultRunner
            const { bundle } = request
            const { contract, scorerSpec } = bundle
            if (!isValidSha256Hex(contract.casesSha256) || !isValidSha256Hex(contract.scorerSha256) || !isValidSha256Hex(contract.policySha256)) {
              return yield* synthErr("invalid_template_input", 400, "Calibration requires valid 64-character lowercase hex SHA-256 digests.")
            }

            const calibrationTrials = Math.max(2, Math.round(request.calibrationTrials ?? 3))
            const maxRepeatabilityCvBps = Math.max(0, Math.round(request.maxRepeatabilityCvBps ?? contract.maxRepeatabilityCvBps))
            const trialTimeoutMs = Math.min(RSI_MAX_SCORER_TIMEOUT_SECONDS * 1_000, Math.max(100, Math.round(request.trialTimeoutMs ?? RSI_DEFAULT_CALIBRATION_TRIAL_TIMEOUT_MS)))
            const effectiveScorerSpec: RsiSynthesizedScorerSpec = request.expectedSchemaId !== undefined
              ? { ...scorerSpec, expectedSchemaId: request.expectedSchemaId }
              : scorerSpec
            const caseIds = bundle.splits.canaryCaseIds.length > 0 ? bundle.splits.canaryCaseIds : bundle.splits.dev.map((c) => c.caseId)

            const nullProbeMode: "null_probe" | "broken_golden_probe" = effectiveScorerSpec.requireNullZero ? "null_probe" : "broken_golden_probe"
            const nullResult = yield* runner.runProbe({
              benchmarkId: bundle.benchmarkId, slug: bundle.slug, probeMode: nullProbeMode,
              trialIndex: 0, scorerSpec: effectiveScorerSpec, caseIds, timeoutMs: trialTimeoutMs, cwd: request.cwd
            })
            if (nullResult.exitCode === 2 || nullResult.harnessErrors > 0) {
              return yield* synthErr("harness_infra_error", 502, `Day-Zero ${nullProbeMode} encountered harness error (exit=${nullResult.exitCode}, harnessErrors=${nullResult.harnessErrors}).`)
            }
            if (effectiveScorerSpec.requireNullZero) {
              if (nullResult.passed || nullResult.scoreBps > 0) {
                return yield* synthErr("vacuous_verifier_null_passed", 422, `Vacuous verifier rejected: null candidate received passed=${String(nullResult.passed)}, score_bps=${nullResult.scoreBps}.`)
              }
            } else if (!nullResult.goldenRegressed && nullResult.passed) {
              return yield* synthErr("broken_golden_not_caught", 422, "Vacuous golden gate rejected: broken-golden probe returned passed=true and golden_regressed=false.")
            }

            const samples: Array<CalibrationTrialSample> = []
            let reportedTrialCostSumMicros = 0
            let hasReportedCost = false

            for (let t = 0; t < calibrationTrials; t++) {
              const res = yield* runner.runProbe({
                benchmarkId: bundle.benchmarkId, slug: bundle.slug, probeMode: "baseline_trial",
                trialIndex: t, scorerSpec: effectiveScorerSpec, caseIds, timeoutMs: trialTimeoutMs, cwd: request.cwd
              })
              if (res.exitCode === 2 || res.harnessErrors > 0) {
                return yield* synthErr("harness_infra_error", 502, `Baseline trial ${t + 1}/${calibrationTrials} failed with harness error (exit=${res.exitCode}).`)
              }
              if (res.exitCode !== 0 || res.goldenRegressed) {
                return yield* synthErr("scorer_execution_failed", 422, `Baseline trial ${t + 1}/${calibrationTrials} failed (exit=${res.exitCode}, goldenRegressed=${String(res.goldenRegressed)}).`)
              }
              if (res.costUsdMicros !== undefined && res.costUsdMicros > 0) {
                reportedTrialCostSumMicros += res.costUsdMicros
                hasReportedCost = true
              }
              samples.push({
                trialIndex: t, passed: res.passed, scoreBps: res.scoreBps,
                goldenRegressed: res.goldenRegressed, harnessErrors: 0, durationMs: res.durationMs, metrics: res.metrics
              })
            }

            const scores = samples.map((s) => s.scoreBps)
            const mean = scores.reduce((acc, v) => acc + v, 0) / scores.length
            const variance = scores.reduce((acc, v) => acc + (v - mean) * (v - mean), 0) / Math.max(1, scores.length - 1)
            const stdDev = Math.sqrt(variance)
            const baselineCvBps = Math.round((stdDev / Math.max(1, Math.abs(mean))) * 10_000)
            if (baselineCvBps > maxRepeatabilityCvBps) {
              return yield* synthErr("excessive_variance_cv", 422, `Baseline repeatability CV (${baselineCvBps} bps) exceeds maxRepeatabilityCvBps (${maxRepeatabilityCvBps} bps).`)
            }

            const meanDurationMs = samples.reduce((acc, s) => acc + s.durationMs, 0) / samples.length
            const canaryCases = Math.max(1, contract.canaryCaseCount)
            const estimatedTrialUsdMicros = hasReportedCost
              ? Math.max(1_000, Math.round(reportedTrialCostSumMicros / samples.length))
              : Math.max(10_000, Math.round(canaryCases * 8_000 + meanDurationMs * 15))
            const perCaseUsdMicros = Math.max(1_000, Math.round(estimatedTrialUsdMicros / canaryCases))
            const totalCycleCaseEvaluations = 2 * contract.canaryCaseCount + 2 * contract.devCaseCount + 2 * contract.confirmTrialsPerCase * contract.confirmCaseCount
            const estimatedRung1To3UsdMicros = Math.max(10_000, totalCycleCaseEvaluations * perCaseUsdMicros)
            const recommendedConfirmTrialsPerCase = baselineCvBps > Math.floor(maxRepeatabilityCvBps * 0.6)
              ? Math.max(5, contract.confirmTrialsPerCase)
              : contract.confirmTrialsPerCase

            const calibratedAtMs = yield* Clock.currentTimeMillis
            yield* Effect.logInfo("Day-Zero RSI benchmark calibration succeeded").pipe(
              Effect.annotateLogs({
                benchmarkId: bundle.benchmarkId, baselineScoreBps: Math.round(mean),
                baselineCvBps, estimatedRung1To3UsdDisplay: formatUsdCreditsMicros(estimatedRung1To3UsdMicros)
              })
            )

            return {
              benchmarkId: bundle.benchmarkId, slug: bundle.slug, status: "ready" as const,
              nullProbeMode, nullProbeCaughtFailure: true as const, nullProbeScoreBps: nullResult.scoreBps,
              baselineScoreBps: Math.round(mean), baselineMeanScoreBps: mean, baselineStdDevBps: stdDev,
              baselineCvBps, maxRepeatabilityCvBps, harnessErrors: 0 as const, trialSamples: samples,
              estimatedTrialUsdMicros, estimatedRung1To3UsdMicros,
              estimatedRung1To3UsdDisplay: formatUsdCreditsMicros(estimatedRung1To3UsdMicros),
              recommendedConfirmTrialsPerCase,
              casesSha256: contract.casesSha256, scorerSha256: contract.scorerSha256, policySha256: contract.policySha256,
              calibratedAtMs
            } satisfies BenchmarkCalibrationReceipt
          }
        )

        const getBenchmark = Effect.fn("RsiBenchmarkSynthesizer.getBenchmark")(function* (benchmarkId: string) {
          const found = (yield* Ref.get(bundlesRef)).get(benchmarkId)
          return found ? found : yield* synthErr("benchmark_not_found", 404, `Synthesized benchmark "${benchmarkId}" was not found.`)
        })

        const mineFromGitHistory = Effect.fn("RsiBenchmarkSynthesizer.mineFromGitHistory")(
          (request: Omit<MineGitHistoryRequest, "source">) =>
            mineFromGitHistoryEffect(fs, pathSvc, synthesizeBenchmark, { source: "git", ...request })
        )
        const mineFromAtifSessions = Effect.fn("RsiBenchmarkSynthesizer.mineFromAtifSessions")(
          (request: Omit<MineAtifSessionsRequest, "source">) =>
            mineFromAtifSessionsEffect(fs, pathSvc, synthesizeBenchmark, { source: "atif", ...request })
        )
        const mineFromSupportExport = Effect.fn("RsiBenchmarkSynthesizer.mineFromSupportExport")(
          (request: Omit<MineSupportExportRequest, "source">) =>
            mineFromSupportExportEffect(fs, pathSvc, synthesizeBenchmark, { source: "support", ...request })
        )
        const mineBenchmark = Effect.fn("RsiBenchmarkSynthesizer.mineBenchmark")(
          (request: MineBenchmarkRequest) =>
            mineBenchmarkEffect(fs, pathSvc, synthesizeBenchmark, request)
        )

        return {
          sanitizeBenchmarkText,
          assertCleanBenchmarkCases,
          synthesizeBenchmark,
          loadSynthesizedBenchmark,
          calibrateBenchmark,
          getBenchmark,
          mineFromGitHistory,
          mineFromAtifSessions,
          mineFromSupportExport,
          mineBenchmark
        }
      })
    )

  static readonly Live: Layer.Layer<RsiBenchmarkSynthesizer, never, FileSystem.FileSystem | Path.Path> =
    RsiBenchmarkSynthesizer.makeLayer()

  static readonly NodeLive: Layer.Layer<RsiBenchmarkSynthesizer> =
    RsiBenchmarkSynthesizer.Live.pipe(Layer.provide(NodePersistenceLayer))
}
