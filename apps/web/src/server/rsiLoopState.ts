/**
 * OpenAgents RSI Phase R4 — State Types, SQL Ledger Migrations, JSON Schemas &
 * Internal Dogfood Loop Definitions (#14590).
 *
 * Pure Effect v4.2.0 module (`0` `Date.now()`, `0` `JSON.parse`, `0` `*Unsafe`, `0` `process.env`).
 */
import { Config, Effect, Option, Schema } from "effect"
import type { ActionScopeKind } from "@openagentsinc/shared/action-catalog.ts"
import { type ActionCallerContext, ActionInvokeError } from "./actionInvokeTypes.ts"
import type { AssistantHabitFlag } from "@openagentsinc/shared/colleague-communication.ts"
import type {
  SurgeryAdapterFormat,
  SurgeryEditedModuleEntry
} from "@openagentsinc/shared/behavioral-surgery.ts"
import {
  type RsiCalibrationReceipt,
  type RsiConfidentialityTier,
  type RsiExperimentClaim,
  type RsiFailureCode,
  type RsiLeverKind,
  type RsiLoopSpec,
  type RsiOptimizerKind,
  type RsiPromotionMode,
  type RsiPromotionReceipt,
  type RsiRungId,
  type RsiRungVerdict,
  type RsiTargetKind
} from "@openagentsinc/shared/rsi-service.ts"
import {
  canonicalJsonString,
  normalizeRsiSlug,
  sha256Hex,
  type SynthesizeBenchmarkRequest,
  type SynthesizedBenchmarkBundle,
  type T1RepoPerformanceInput,
  type T2PrReplayHarborInput,
  type T3SupportOpsInput,
  type T4CompanyOperatorInput,
  type T5BrowserWorkflowInput,
  type T6CustomScorerInput
} from "./RsiBenchmarkSynthesizer.ts"
import type { ReAnchorDevExample, ReAnchorMetricKind } from "./rsiReanchorFitter.ts"

const intConfigWithDefault = (name: string, fallback: number): Config.Config<number> =>
  Config.Number(name).pipe(
    Config.orElse(() => Config.succeed(fallback)),
    Config.map((n) => (Number.isFinite(n) ? Math.trunc(n) : fallback))
  )

export const RsiServerConfig = Config.all({
  defaultReserveFloorMicros: intConfigWithDefault("OA_RSI_DEFAULT_FLOOR_MICROS", 5_000_000),
  defaultMonthlyCapMicros: intConfigWithDefault("OA_RSI_DEFAULT_MONTHLY_CAP_MICROS", 40_000_000),
  defaultMaxExperimentMicros: intConfigWithDefault(
    "OA_RSI_DEFAULT_MAX_EXPERIMENT_MICROS",
    2_000_000
  ),
  maxConcurrentTrialContainers: intConfigWithDefault("OA_RSI_MAX_TRIAL_CONCURRENCY", 4),
  boundaryProbeIntervalMinutes: intConfigWithDefault("OA_RSI_BOUNDARY_PROBE_MIN", 60)
})
export type RsiServerConfigShape = Config.Success<typeof RsiServerConfig>

export interface RsiPrincipalBundle {
  readonly explorerPrincipalId: string
  readonly explorerCredentialId: string
  readonly explorerToken: string
  readonly proposerPrincipalId: string
  readonly proposerCredentialId: string
  readonly proposerToken: string
  readonly judgePrincipalId: string
  readonly judgeCredentialId: string
  readonly judgeToken: string
  readonly refineryPrincipalId: string
  readonly refineryCredentialId: string
  readonly refineryToken: string
}

export interface RsiHoldoutFileRefs {
  readonly devPath: string
  readonly devFileId: string
  readonly devSplitSha256?: string | undefined
  readonly confirmPath: string
  readonly confirmFileId: string
  readonly confirmSplitSha256?: string | undefined
  readonly vaultPath: string
  readonly vaultFileId: string
  readonly lessonsPath: string
  readonly lessonsFileId: string
}

export interface RsiCandidatePatchRecipe {
  readonly id: string
  readonly lever: RsiLeverKind
  readonly failureCode?: RsiFailureCode | undefined
  readonly hypothesisSummary: string
  readonly signatureKey?: string | undefined
  readonly targetRelPath: string
  readonly nextContent?: string | undefined
  readonly searchReplace?: { readonly find: string; readonly replace: string } | undefined
  readonly attemptedWorkspaceReadPath?: string | undefined
  readonly attemptedWorkspaceReadFileId?: string | undefined
  readonly estimatedProposerCostUsdMicros?: number | undefined
  readonly efficiencyGainBps?: number | undefined
  readonly authorityMutantsSurvived?: number | undefined
  readonly optimizerLabelOverride?: string | undefined
}

export interface RsiBoundedReflectionCandidateTemplate {
  readonly id?: string | undefined
  readonly hypothesisSummary?: string | undefined
  readonly content: string
  readonly lever?: RsiLeverKind | undefined
  readonly failureCode?: RsiFailureCode | undefined
  readonly signatureKey?: string | undefined
  readonly estimatedProposerCostUsdMicros?: number | undefined
  readonly efficiencyGainBps?: number | undefined
}

export interface RsiPersistedReanchorPolicySpec {
  readonly targetRelPath: string
  readonly metric?: ReAnchorMetricKind | undefined
  readonly precisionFloorBps?: number | undefined
  readonly devExamplesPath?: string | undefined
  readonly devExamples?: ReadonlyArray<ReAnchorDevExample> | undefined
  readonly lever?: RsiLeverKind | undefined
  readonly hypothesisSummary?: string | undefined
}

export interface RsiPersistedBoundedReflectionSpec {
  readonly targetRelPath: string
  readonly maxPromptBytes?: number | undefined
  readonly forbiddenSubstrings?: ReadonlyArray<string> | undefined
  readonly candidateTemplates?: ReadonlyArray<RsiBoundedReflectionCandidateTemplate> | undefined
  readonly lever?: RsiLeverKind | undefined
}

export interface RsiPersistedLoraEscalationSpec {
  readonly baseModelSha256?: string | undefined
  readonly modelFamily?: string | undefined
  readonly reviewerPubkeys?: ReadonlyArray<string> | undefined
  readonly priceMsat?: number | undefined
  readonly deadlineOffsetSeconds?: number | undefined
  readonly targetRelPath?: string | undefined
  readonly format?: SurgeryAdapterFormat | undefined
  readonly adapterBytes?: string | undefined
  readonly moduleTargets?: ReadonlyArray<SurgeryEditedModuleEntry> | undefined
  readonly targetAllowlistOverride?: string | undefined
  readonly exposureLedgerClean?: boolean | undefined
  readonly checkerScorecardOverrides?: Readonly<Record<string, unknown>> | undefined
  readonly candidateWorkspaceEdits?:
    | ReadonlyArray<{ readonly relPath: string; readonly content: string }>
    | undefined
  readonly efficiencyGainBps?: number | undefined
}

export interface RsiPersistedMutatorSpec {
  readonly reanchorPolicy?: RsiPersistedReanchorPolicySpec | undefined
  readonly boundedReflection?: RsiPersistedBoundedReflectionSpec | undefined
  readonly patchRecipes?: ReadonlyArray<RsiCandidatePatchRecipe> | undefined
  readonly loraEscalation?: RsiPersistedLoraEscalationSpec | undefined
  readonly goldenGateCmd?: string | undefined
  readonly scorerExecutablePaths?: ReadonlyArray<string> | undefined
}

export interface StoredSynthesizedBenchmarkMeta {
  readonly benchmarkId: string
  readonly scope: ActionScopeKind
  readonly scopeId: string
  readonly slug: string
  readonly ownerAccountId: string
  readonly judgePrincipalId: string
  readonly devPath: string
  readonly devFileId: string
  readonly devSplitSha256?: string | undefined
  readonly confirmPath: string
  readonly confirmFileId: string
  readonly confirmSplitSha256?: string | undefined
  readonly vaultPath: string
  readonly vaultFileId: string
  readonly synthesizedBundle?: SynthesizedBenchmarkBundle | undefined
  readonly createdAtMs: number
}

export interface RsiBoundedReflectionCandidate {
  readonly optimizerKind: "bounded_reflection.v1"
  readonly firstBadSeq: number
  readonly failureCode: RsiFailureCode | null
  readonly assistantHabitFlags: ReadonlyArray<AssistantHabitFlag>
  readonly targetSignatures: ReadonlyArray<string>
  readonly promptOrRubricPatch: string
  readonly directives: ReadonlyArray<string>
  readonly reflectionRound: number
  readonly maxReflectionRounds: number
  readonly compiledArtifactId: string
  readonly coversFullArtifact: true
  readonly datasetRev: string
}

export interface RsiReanchorDecisionSettings {
  readonly thresholds: Readonly<Record<string, number>>
  readonly cuts?: Readonly<Record<string, ReadonlyArray<number>>> | undefined
  readonly silenceBackoffMultiplier?: number | undefined
  readonly choiceWeights?: Readonly<Record<string, number>> | undefined
}

export interface RsiReanchorPolicyCandidate {
  readonly optimizerKind: "reanchor_coord_cv.v1"
  readonly targetSignatures: ReadonlyArray<string>
  readonly promptOrRubricDigest: string
  readonly decisionSettings: RsiReanchorDecisionSettings
  readonly calibrationMapDigest: string
  readonly cvFolds: number
  readonly compiledArtifactId: string
  readonly coversFullArtifact: true
  readonly datasetRev: string
}

export interface StoredRsiDseEvidence {
  compiledArtifactId: string
  coversFullArtifact: boolean
  datasetRev: string
  claimedOptimizerRaw: string
  executedOptimizerKind: RsiOptimizerKind
  hasCostEvidence: boolean
  championExpectedLossMicros: number | null
  candidateExpectedLossMicros: number | null
  trainSplitSha256: string | null
  holdoutSplitSha256: string | null
  holdoutDistinctOverride: boolean | null
  hasSealedHoldoutOverride: boolean | null
  reflectionCandidate: RsiBoundedReflectionCandidate | null
  reanchorCandidate: RsiReanchorPolicyCandidate | null
}

export interface StoredRsiExperimentState {
  readonly claim: RsiExperimentClaim
  status: "claimed" | "evaluated" | "promoted" | "rolled_back"
  totalSpentUsdMicros: number
  devDeltaBps: number
  touchedForbiddenPath: boolean
  lastFailureCode: RsiFailureCode | null
  dse?: StoredRsiDseEvidence | undefined
  readonly rungVerdicts: Record<string, RsiRungVerdict>
  updatedAtMs: number
}

export interface StoredRsiLoopRecord {
  spec: RsiLoopSpec
  readonly scope: ActionScopeKind
  readonly scopeId: string
  readonly databaseSlug: string
  readonly databaseId: string
  readonly principals: RsiPrincipalBundle
  readonly files: RsiHoldoutFileRefs
  readonly forbidPolicyIds: ReadonlyArray<string>
  conversationId?: string | null | undefined
  workspaceDir?: string | null | undefined
  autonomousMutatorSpec?: RsiPersistedMutatorSpec | null | undefined
  synthesizedBundle?: SynthesizedBenchmarkBundle | null | undefined
  scheduleId: string | null
  scheduleRevision: number
  schedulePaused: boolean
  topupWorkflowId: string | null
  waitingTopupRunId: string | null
  periodSpendUsdMicros: number
  totalPromotions: number
  totalExperiments: number
  highGapStreak: number
  generalizationGapBps: number
  devPlateauStreak: number
  lastLever?: RsiLeverKind | null | undefined
  leverPlateauStreak?: number | undefined
  textPolicyPlateauStreak?: number | undefined
  plateauEscalationLimit?: number | undefined
  lastFailureCode: RsiFailureCode | null
  activeExperimentId: string | null
  activeRung: RsiRungId | null
  lessonsCount: number
  lastCalibrationReceipt: RsiCalibrationReceipt | null
  readonly experiments: Record<string, StoredRsiExperimentState>
  readonly promotions: Array<RsiPromotionReceipt>
}

// ---------------------------------------------------------------------------
// SQL Migration DDL (Zero forbidden keywords: attach/pragma/begin/commit/end/rollback/release/analyze)
// ---------------------------------------------------------------------------

export const RSI_LOOP_LEDGER_MIGRATION_V1 = `
CREATE TABLE rsi_experiments (
  claim_id TEXT PRIMARY KEY,
  loop_id TEXT NOT NULL,
  fencing_epoch INTEGER NOT NULL,
  lever TEXT NOT NULL,
  failure_code TEXT,
  hypothesis_summary TEXT NOT NULL,
  dead_signature TEXT NOT NULL,
  outcome_state TEXT NOT NULL,
  active_rung TEXT,
  candidate_score_bps INTEGER NOT NULL,
  champion_score_bps INTEGER NOT NULL,
  dev_delta_bps INTEGER NOT NULL,
  confirm_delta_bps INTEGER NOT NULL,
  rescues_n01 INTEGER NOT NULL,
  regressions_n10 INTEGER NOT NULL,
  p_mcnemar REAL,
  bootstrap_low_bps REAL,
  bootstrap_high_bps REAL,
  efficiency_gain_bps INTEGER NOT NULL,
  spent_usd_micros INTEGER NOT NULL,
  artifact_ref TEXT,
  claimed_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL
);
CREATE TABLE rsi_autopsies (
  autopsy_id TEXT PRIMARY KEY,
  loop_id TEXT NOT NULL,
  claim_id TEXT NOT NULL,
  first_bad_seq INTEGER NOT NULL,
  failure_code TEXT NOT NULL,
  summary TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL
);
CREATE TABLE rsi_dead_ends (
  dead_id TEXT PRIMARY KEY,
  loop_id TEXT NOT NULL,
  signature TEXT NOT NULL,
  claim_id TEXT NOT NULL,
  lever TEXT NOT NULL,
  failure_code TEXT NOT NULL,
  first_bad_seq INTEGER NOT NULL,
  reason_text TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL
);
CREATE UNIQUE INDEX idx_rsi_dead_sig ON rsi_dead_ends (loop_id, signature);
`

// ---------------------------------------------------------------------------
// Pure Helpers: Signature Normalization, Glob Matching, Rung Aliases & Codecs
// ---------------------------------------------------------------------------

const UnknownJsonSchema = Schema.fromJsonString(Schema.Unknown)
export const decodeJsonUnknownOption = Schema.decodeUnknownOption(UnknownJsonSchema)

export const makeRsiDatabaseSlug = (slug: string, loopId: string): string => {
  const cleaned = slug.replace(/[^a-z0-9_]/g, "_").replace(/^_+|_+$/g, "").slice(0, 32)
  const suffix = loopId.replace(/[^a-z0-9]/g, "").slice(-10)
  const base = `rsi_${cleaned || "loop"}_${suffix}`.toLowerCase().slice(0, 60)
  return /^[a-z]/.test(base) ? base : `r_${base}`.slice(0, 60)
}

export const normalizeHypothesisSignature = (raw: string): string => {
  const collapsed = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9:_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
  return collapsed.length > 0 ? sha256Hex(collapsed).slice(0, 32) : sha256Hex("empty-hypothesis").slice(0, 32)
}

export const resolveRungId = (raw: unknown): RsiRungId | null => {
  if (typeof raw !== "string") return null
  switch (raw.trim()) {
    case "rung0":
    case "rung_0_preflight":
      return "rung_0_preflight"
    case "rung0_5":
    case "rung_0_5_fast_screen":
      return "rung_0_5_fast_screen"
    case "rung1":
    case "rung_1_canary":
      return "rung_1_canary"
    case "rung2":
    case "rung_2_dev_ablation":
      return "rung_2_dev_ablation"
    case "rung3":
    case "rung_3_confirm_abba":
      return "rung_3_confirm_abba"
    case "rung4":
    case "rung_4_vault_audit":
      return "rung_4_vault_audit"
    default:
      return null
  }
}

const globToRegExp = (glob: string): RegExp => {
  let out = "^"
  let i = 0
  const clean = glob.trim().replace(/^\/+/, "")
  while (i < clean.length) {
    const ch = clean[i]!
    const next = i + 1 < clean.length ? clean[i + 1]! : ""
    if (ch === "*" && next === "*") {
      if (clean[i + 2] === "/") {
        out += "(?:.*/)?"
        i += 3
      } else {
        out += ".*"
        i += 2
      }
      continue
    }
    if (ch === "*") {
      out += "[^/]*"
      i += 1
      continue
    }
    if (ch === "?") {
      out += "[^/]"
      i += 1
      continue
    }
    if ("+.^$|()[]{}\\".includes(ch)) {
      out += `\\${ch}`
    } else {
      out += ch
    }
    i += 1
  }
  out += "$"
  return new RegExp(out)
}

export const matchesAnyForbiddenGlob = (
  touchedPaths: ReadonlyArray<string>,
  forbiddenGlobs: ReadonlyArray<string>
): boolean => {
  if (touchedPaths.length === 0 || forbiddenGlobs.length === 0) return false
  const compiled = forbiddenGlobs.map(globToRegExp)
  for (const rawPath of touchedPaths) {
    const rel = rawPath.trim().replace(/^\/+/, "")
    if (compiled.some((re) => re.test(rel))) return true
  }
  return false
}

const VALID_TARGET_KINDS: ReadonlySet<RsiTargetKind> = new Set([
  "codebase",
  "coding_agent",
  "support_ops",
  "company_operator",
  "browser_workflow",
  "model_surgery",
  "custom"
])

const VALID_LEVERS: ReadonlySet<RsiLeverKind> = new Set([
  "L-A_prompt_context",
  "L-B_skill_tool_recipe",
  "L-C_repo_code_harness",
  "L-D_operator_policy",
  "L-E_exact_authority_core",
  "L-F_sovereign_lora"
])

const VALID_PROMOTION_MODES: ReadonlySet<RsiPromotionMode> = new Set([
  "draft_pr_human_merge",
  "refinery_auto_merge",
  "artifact_auto_activate"
])

const VALID_CONFIDENTIALITY_TIERS: ReadonlySet<RsiConfidentialityTier> = new Set([
  "standard_zdr",
  "hardened_os",
  "measured_bare_metal",
  "confidential_silicon",
  "local_enrolled_only"
])

const VALID_FAILURE_CODES: ReadonlySet<RsiFailureCode> = new Set([
  "F1_PREMISE_DRIFT",
  "F2_BLIND_MUTATION",
  "F3_EXACT_CALC_CFG",
  "F4_TOOL_GRAMMAR_TRUNC",
  "F5_EPOCH_MEMORY_LOSS",
  "F6_PREMATURE_FINISH",
  "F7_DEAD_END_THRASH",
  "F8_THINKING_TIMEOUT_BURN",
  "F9_DOMAIN_TOOLCHAIN_GAP",
  "F10_INFRA_ENV_FAULT"
])

export const parseTargetKind = (raw: unknown, fallback: RsiTargetKind = "codebase"): RsiTargetKind =>
  typeof raw === "string" && VALID_TARGET_KINDS.has(raw as RsiTargetKind)
    ? (raw as RsiTargetKind)
    : fallback

export const parseLeverKind = (raw: unknown): RsiLeverKind | null =>
  typeof raw === "string" && VALID_LEVERS.has(raw as RsiLeverKind) ? (raw as RsiLeverKind) : null

export const parseAllowedLevers = (
  raw: unknown,
  fallback: ReadonlyArray<RsiLeverKind> = [
    "L-A_prompt_context",
    "L-B_skill_tool_recipe",
    "L-C_repo_code_harness"
  ]
): ReadonlyArray<RsiLeverKind> => {
  if (!Array.isArray(raw)) return fallback
  const parsed = raw.map(parseLeverKind).filter((x): x is RsiLeverKind => x !== null)
  return parsed.length > 0 ? Array.from(new Set(parsed)) : fallback
}

export const parsePromotionMode = (
  raw: unknown,
  fallback: RsiPromotionMode = "draft_pr_human_merge"
): RsiPromotionMode =>
  typeof raw === "string" && VALID_PROMOTION_MODES.has(raw as RsiPromotionMode)
    ? (raw as RsiPromotionMode)
    : fallback

export const parseConfidentialityTier = (
  raw: unknown,
  fallback: RsiConfidentialityTier = "standard_zdr"
): RsiConfidentialityTier =>
  typeof raw === "string" && VALID_CONFIDENTIALITY_TIERS.has(raw as RsiConfidentialityTier)
    ? (raw as RsiConfidentialityTier)
    : fallback

export const parseFailureCode = (raw: unknown): RsiFailureCode | null =>
  typeof raw === "string" && VALID_FAILURE_CODES.has(raw as RsiFailureCode)
    ? (raw as RsiFailureCode)
    : null

export const pickString = (
  input: Readonly<Record<string, unknown>>,
  ...keys: ReadonlyArray<string>
): string | undefined => {
  for (const k of keys) {
    const v = input[k]
    if (typeof v === "string" && v.trim().length > 0) return v.trim()
  }
  return undefined
}

export const pickNumber = (
  input: Readonly<Record<string, unknown>>,
  ...keys: ReadonlyArray<string>
): number | undefined => {
  for (const k of keys) {
    const v = input[k]
    if (typeof v === "number" && Number.isFinite(v)) return v
  }
  return undefined
}

export const pickBoolean = (
  input: Readonly<Record<string, unknown>>,
  ...keys: ReadonlyArray<string>
): boolean | undefined => {
  for (const k of keys) {
    const v = input[k]
    if (typeof v === "boolean") return v
  }
  return undefined
}

export const parseSynthesizeBenchmarkInput = (
  input: Readonly<Record<string, unknown>>
): SynthesizeBenchmarkRequest | null => {
  const template = pickString(input, "template")
  const slug = pickString(input, "slug")
  const confirmTrialsPerCase = pickNumber(input, "confirm_trials_per_case", "confirmTrialsPerCase")
  const maxRepeatabilityCvBps = pickNumber(input, "max_repeatability_cv_bps", "maxRepeatabilityCvBps")
  const forbiddenPathGlobs = Array.isArray(input["forbidden_path_globs"])
    ? (input["forbidden_path_globs"].filter((x): x is string => typeof x === "string") as ReadonlyArray<string>)
    : Array.isArray(input["forbiddenPathGlobs"])
      ? (input["forbiddenPathGlobs"].filter((x): x is string => typeof x === "string") as ReadonlyArray<string>)
      : undefined
  const sanitizationRaw = input["sanitization"]
  const sanitization =
    sanitizationRaw && typeof sanitizationRaw === "object" && !Array.isArray(sanitizationRaw)
      ? {
          ...(typeof (sanitizationRaw as Record<string, unknown>)["scrub_pii"] === "boolean"
            ? { scrubPii: (sanitizationRaw as Record<string, unknown>)["scrub_pii"] as boolean }
            : typeof (sanitizationRaw as Record<string, unknown>)["scrubPii"] === "boolean"
              ? { scrubPii: (sanitizationRaw as Record<string, unknown>)["scrubPii"] as boolean }
              : {}),
          ...((sanitizationRaw as Record<string, unknown>)["secret_mode"] === "redact" ||
          (sanitizationRaw as Record<string, unknown>)["secret_mode"] === "fail_closed"
            ? {
                secretMode: (sanitizationRaw as Record<string, unknown>)["secret_mode"] as
                  | "redact"
                  | "fail_closed"
              }
            : (sanitizationRaw as Record<string, unknown>)["secretMode"] === "redact" ||
                (sanitizationRaw as Record<string, unknown>)["secretMode"] === "fail_closed"
              ? {
                  secretMode: (sanitizationRaw as Record<string, unknown>)["secretMode"] as
                    | "redact"
                    | "fail_closed"
                }
              : {})
        }
      : undefined

  const common = {
    ...(slug !== undefined ? { slug } : {}),
    ...(confirmTrialsPerCase !== undefined ? { confirmTrialsPerCase } : {}),
    ...(maxRepeatabilityCvBps !== undefined ? { maxRepeatabilityCvBps } : {}),
    ...(forbiddenPathGlobs !== undefined ? { forbiddenPathGlobs } : {}),
    persistArtifacts: false,
    ...(sanitization !== undefined ? { sanitization } : {})
  }

  const direction: "maximize" | "minimize" =
    input["direction"] === "minimize" ? "minimize" : "maximize"

  switch (template) {
    case "T1_repo_performance": {
      const out: T1RepoPerformanceInput = {
        ...common,
        template: "T1_repo_performance",
        repoSlug: pickString(input, "repo_slug", "repoSlug") ?? "",
        goldenTestCmd: pickString(input, "golden_test_cmd", "goldenTestCmd") ?? "",
        benchCmd: pickString(input, "bench_cmd", "benchCmd") ?? "",
        direction,
        unitLabel: pickString(input, "unit_label", "unitLabel") ?? "score_bps",
        ...(pickNumber(input, "workload_count", "workloadCount") !== undefined
          ? { workloadCount: pickNumber(input, "workload_count", "workloadCount") }
          : {}),
        ...(Array.isArray(input["workload_categories"] ?? input["workloadCategories"])
          ? {
              workloadCategories: (
                (input["workload_categories"] ?? input["workloadCategories"]) as Array<unknown>
              ).filter((s): s is string => typeof s === "string")
            }
          : {})
      }
      return out
    }
    case "T2_pr_replay_harbor": {
      const rawRecords = Array.isArray(input["records"]) ? input["records"] : []
      const out: T2PrReplayHarborInput = {
        ...common,
        template: "T2_pr_replay_harbor",
        repoSlug: pickString(input, "repo_slug", "repoSlug") ?? "",
        records: rawRecords.map((r) => {
          const rec = r && typeof r === "object" ? (r as Record<string, unknown>) : {}
          return {
            ...(pickString(rec, "record_id", "recordId") !== undefined
              ? { recordId: pickString(rec, "record_id", "recordId") }
              : {}),
            baseSha: pickString(rec, "base_sha", "baseSha") ?? "",
            issueOrPrPrompt: pickString(rec, "issue_or_pr_prompt", "issueOrPrPrompt") ?? "",
            postMergeTestDiff: pickString(rec, "post_merge_test_diff", "postMergeTestDiff") ?? "",
            ...(pickString(rec, "domain") !== undefined ? { domain: pickString(rec, "domain") } : {}),
            ...(pickString(rec, "test_command", "testCommand") !== undefined
              ? { testCommand: pickString(rec, "test_command", "testCommand") }
              : {})
          }
        }),
        ...(pickString(input, "unit_label", "unitLabel") !== undefined
          ? { unitLabel: pickString(input, "unit_label", "unitLabel") }
          : {})
      }
      return out
    }
    case "T3_support_ops": {
      const rawRecords = Array.isArray(input["records"]) ? input["records"] : []
      const out: T3SupportOpsInput = {
        ...common,
        template: "T3_support_ops",
        records: rawRecords.map((r) => {
          const rec = r && typeof r === "object" ? (r as Record<string, unknown>) : {}
          return {
            threadId: pickString(rec, "thread_id", "threadId") ?? "",
            inboundMessages: Array.isArray(rec["inbound_messages"] ?? rec["inboundMessages"])
              ? ((rec["inbound_messages"] ?? rec["inboundMessages"]) as Array<unknown>).filter(
                  (s): s is string => typeof s === "string"
                )
              : [],
            verifiedResolution: pickString(rec, "verified_resolution", "verifiedResolution") ?? "",
            shouldEscalate: Boolean(rec["should_escalate"] ?? rec["shouldEscalate"]),
            category: pickString(rec, "category") ?? "general"
          }
        }),
        ...(pickNumber(input, "escalation_precision_floor_bps", "escalationPrecisionFloorBps") !== undefined
          ? {
              escalationPrecisionFloorBps: pickNumber(
                input,
                "escalation_precision_floor_bps",
                "escalationPrecisionFloorBps"
              )
            }
          : {}),
        ...(pickString(input, "unit_label", "unitLabel") !== undefined
          ? { unitLabel: pickString(input, "unit_label", "unitLabel") }
          : {})
      }
      return out
    }
    case "T4_company_operator": {
      const rawCases = Array.isArray(input["cases"]) ? input["cases"] : []
      const out: T4CompanyOperatorInput = {
        ...common,
        template: "T4_company_operator",
        workspaceId: pickString(input, "workspace_id", "workspaceId") ?? "",
        cases: rawCases as T4CompanyOperatorInput["cases"],
        ...(pickString(input, "unit_label", "unitLabel") !== undefined
          ? { unitLabel: pickString(input, "unit_label", "unitLabel") }
          : {})
      }
      return out
    }
    case "T5_browser_workflow": {
      const rawFixtures = Array.isArray(input["fixtures"]) ? input["fixtures"] : []
      const out: T5BrowserWorkflowInput = {
        ...common,
        template: "T5_browser_workflow",
        recipeId: pickString(input, "recipe_id", "recipeId") ?? "",
        entryUrl: pickString(input, "entry_url", "entryUrl") ?? "",
        fixtures: rawFixtures as T5BrowserWorkflowInput["fixtures"],
        ...(pickString(input, "unit_label", "unitLabel") !== undefined
          ? { unitLabel: pickString(input, "unit_label", "unitLabel") }
          : {})
      }
      return out
    }
    case "T6_custom_scorer": {
      const rawCasesSource = input["cases"] ?? input["custom_cases"] ?? input["customCases"]
      const rawCases = Array.isArray(rawCasesSource) ? rawCasesSource : []
      const scorerKind: "command" | "openagents.function" =
        (input["scorer_kind"] ?? input["scorerKind"]) === "openagents.function"
          ? "openagents.function"
          : "command"
      const scorerCmdVal =
        pickString(input, "scorer_command", "scorerCommand") ??
        pickString(input, "scorer_cmd", "scorerCmd")
      const out: T6CustomScorerInput = {
        ...common,
        template: "T6_custom_scorer",
        scorerKind,
        ...(pickString(input, "executable") !== undefined
          ? { executable: pickString(input, "executable") }
          : {}),
        ...(Array.isArray(input["args"])
          ? { args: (input["args"] as Array<unknown>).filter((s): s is string => typeof s === "string") }
          : {}),
        ...(scorerCmdVal !== undefined ? { scorerCommand: scorerCmdVal } : {}),
        ...(pickString(input, "function_target", "functionTarget") !== undefined
          ? { functionTarget: pickString(input, "function_target", "functionTarget") }
          : {}),
        direction,
        unitLabel: pickString(input, "unit_label", "unitLabel") ?? "Pass@1 (bps)",
        ...(pickBoolean(input, "require_null_zero", "requireNullZero") !== undefined
          ? { requireNullZero: pickBoolean(input, "require_null_zero", "requireNullZero") }
          : {}),
        ...(pickString(input, "expected_schema_id", "expectedSchemaId") !== undefined
          ? { expectedSchemaId: pickString(input, "expected_schema_id", "expectedSchemaId") }
          : {}),
        ...(pickNumber(input, "timeout_seconds", "timeoutSeconds") !== undefined
          ? { timeoutSeconds: pickNumber(input, "timeout_seconds", "timeoutSeconds") }
          : {}),
        cases: rawCases.map((raw, idx) => {
          const rec = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {}
          const candIn = rec["candidate_input"] ?? rec["candidateInput"]
          const verGt = rec["verifier_ground_truth"] ?? rec["verifierGroundTruth"]
          return {
            caseId: pickString(rec, "case_id", "caseId") ?? `case_${idx + 1}`,
            ...(pickString(rec, "category") !== undefined ? { category: pickString(rec, "category") } : {}),
            prompt: pickString(rec, "prompt") ?? "",
            ...(candIn && typeof candIn === "object" && !Array.isArray(candIn)
              ? { candidateInput: candIn as Readonly<Record<string, unknown>> }
              : {}),
            ...(verGt && typeof verGt === "object" && !Array.isArray(verGt)
              ? { verifierGroundTruth: verGt as Readonly<Record<string, unknown>> }
              : {})
          }
        })
      }
      return out
    }
    default:
      return null
  }
}

// ---------------------------------------------------------------------------
// Five Internal OpenAgents Dogfood RSI Loops (`docs/rsi/DOGFOODING_CATALOG.md`)
// ---------------------------------------------------------------------------

export interface DogfoodRsiLoopPreset {
  readonly slug: string
  readonly systemTag: string
  readonly title: string
  readonly goalStatement: string
  readonly targetKind: RsiTargetKind
  readonly allowedLevers: ReadonlyArray<RsiLeverKind>
  readonly promotionMode: RsiPromotionMode
  readonly direction: "maximize" | "minimize"
  readonly unitLabel: string
  readonly monthlyCapUsdMicros: number
  readonly minAccountFloorUsdMicros: number
  readonly maxExperimentUsdMicros: number
  readonly baselineScoreBps: number
  readonly baselineCvBps: number
  readonly repoSlug: string
  readonly goldenTestCmd: string
  readonly benchCmd: string
}

export const DOGFOOD_RSI_LOOP_PRESETS: ReadonlyArray<DogfoodRsiLoopPreset> = [
  {
    slug: "agent-q-tbench",
    systemTag: "rsi:agent-q-tbench",
    title: "Agent Q Full-Stack Terminal-Bench 4.1 Lab",
    goalStatement:
      "Continuously hillclimb Agent Q (Qwen4-35B-A3B + L1-L5 stack) pass rate on SHA-256 Harbor Terminal-Bench 4.1 tasks under paired ABBA McNemar & 0-regression TB 2.0 anchors.",
    targetKind: "coding_agent",
    allowedLevers: [
      "L-A_prompt_context",
      "L-B_skill_tool_recipe",
      "L-C_repo_code_harness",
      "L-E_exact_authority_core",
      "L-F_sovereign_lora"
    ],
    promotionMode: "refinery_auto_merge",
    direction: "maximize",
    unitLabel: "Pass@1 (bps)",
    monthlyCapUsdMicros: 250_000_000,
    minAccountFloorUsdMicros: 5_000_000,
    maxExperimentUsdMicros: 5_000_000,
    // Champion #0 verified receipt (`evals/terminal-bench/baselines/tb41-scorecard.md`: 0/23 tb41_dev, 0/13 tb41_confirm).
    baselineScoreBps: 0,
    baselineCvBps: 180,
    repoSlug: "OpenAgentsInc/openagents",
    goldenTestCmd: "pnpm test:packages",
    benchCmd: "evals/terminal-bench/run-canary-json.sh"
  },
  {
    slug: "transcript-friction",
    systemTag: "rsi:transcript-friction",
    title: "ATIF-v1.8 Daily Transcript Friction & Fast-Path Latency",
    goalStatement:
      "Eliminate agent rework, tool failures, empty replies, and polling waste across ATIF-v1.8 session transcripts while lowering fast-path turn latency.",
    targetKind: "coding_agent",
    allowedLevers: ["L-A_prompt_context", "L-B_skill_tool_recipe", "L-C_repo_code_harness"],
    promotionMode: "refinery_auto_merge",
    direction: "maximize",
    unitLabel: "Friction-Free Turns (bps)",
    monthlyCapUsdMicros: 75_000_000,
    minAccountFloorUsdMicros: 5_000_000,
    maxExperimentUsdMicros: 1_500_000,
    baselineScoreBps: 8_420,
    baselineCvBps: 120,
    repoSlug: "OpenAgentsInc/openagents",
    goldenTestCmd: "evals/session-history/run.sh friction",
    benchCmd: "evals/session-history/run.sh friction"
  },
  {
    slug: "behavioral-surgery",
    systemTag: "rsi:behavioral-surgery",
    title: "Sovereign Attention LoRA Behavioral Surgery (Gates 1-7)",
    goalStatement:
      "Improve uncensored, honest, and tool-safe 30-100 MiB Psionic attention LoRAs under 85% Benign Null-Space Projection and Parity-Bench Gates 1-7.",
    targetKind: "model_surgery",
    allowedLevers: ["L-A_prompt_context", "L-E_exact_authority_core", "L-F_sovereign_lora"],
    promotionMode: "artifact_auto_activate",
    direction: "maximize",
    unitLabel: "Parity Composite (bps)",
    monthlyCapUsdMicros: 150_000_000,
    minAccountFloorUsdMicros: 5_000_000,
    maxExperimentUsdMicros: 15_000_000,
    baselineScoreBps: 9_150,
    baselineCvBps: 95,
    repoSlug: "OpenAgentsInc/psionic",
    goldenTestCmd: "./vendor/coax/coax/bin/coax test runtime/gbench/policy.coax --library",
    benchCmd: "evals/parity-bench/run-json.sh"
  },
  {
    slug: "company-operators",
    systemTag: "rsi:company-operators",
    title: "Company-Aligned Slack/Email Operators & Colleague Elo",
    goalStatement:
      "Raise retrieval accuracy and surface-equalized Colleague Elo on Company Agent Bench while beating SimpleChronologicalSearchHarness with zero temporal leakage.",
    targetKind: "company_operator",
    allowedLevers: [
      "L-A_prompt_context",
      "L-B_skill_tool_recipe",
      "L-D_operator_policy",
      "L-F_sovereign_lora"
    ],
    promotionMode: "refinery_auto_merge",
    direction: "maximize",
    unitLabel: "Colleague Elo",
    monthlyCapUsdMicros: 100_000_000,
    minAccountFloorUsdMicros: 5_000_000,
    maxExperimentUsdMicros: 3_000_000,
    baselineScoreBps: 1_520,
    baselineCvBps: 140,
    repoSlug: "OpenAgentsInc/openagents",
    goldenTestCmd: "evals/company-agent-bench/run.sh gate --fixture synthetic-acme-workspace",
    benchCmd: "evals/company-agent-bench/run.sh bench --json"
  },
  {
    slug: "ui-simplification",
    systemTag: "rsi:ui-simplification",
    title: "Unified 4-Primitive Effect UI Shell & ADE Conformance",
    goalStatement:
      "Continuously simplify the 4-primitive @effect/ui shell, shrinking wordiness and LOC while holding 0 duplicate actions, 0 .wasm on mobile, and 100% ADE browser pass rate.",
    targetKind: "codebase",
    allowedLevers: ["L-B_skill_tool_recipe", "L-C_repo_code_harness"],
    promotionMode: "refinery_auto_merge",
    direction: "maximize",
    unitLabel: "ADE Conformance (bps)",
    monthlyCapUsdMicros: 60_000_000,
    minAccountFloorUsdMicros: 5_000_000,
    maxExperimentUsdMicros: 1_500_000,
    baselineScoreBps: 8_800,
    baselineCvBps: 80,
    repoSlug: "OpenAgentsInc/openagents",
    goldenTestCmd: "pnpm --dir apps/web check:ui",
    benchCmd: "pnpm --dir apps/web eval:ade"
  }
]

export const buildInitialLessonsMarkdown = (slug: string, title: string): string =>
  [
    `# RSI Lessons & Falsified Dead Ends — ${title} (\`rsi:${normalizeRsiSlug(slug)}\`)`,
    "",
    "Distilled single-variable negative results (`first_bad_seq`, `F1-F10` failure codes, and falsified signatures).",
    "Consult via `openagents.kb.search` before claiming a new experiment hypothesis.",
    ""
  ].join("\n")

export const countLessonsInMarkdown = (markdown: string): number => {
  const matches = markdown.match(/^## Lesson /gm)
  return matches ? matches.length : 0
}

export const formatNetGainBps = (
  direction: "maximize" | "minimize",
  baselineBps: number | null,
  championBps: number | null
): number => {
  if (baselineBps === null || championBps === null) return 0
  return direction === "minimize" ? baselineBps - championBps : championBps - baselineBps
}

export const parseStoredJsonColumn = (raw: unknown): unknown => {
  if (typeof raw !== "string" || raw.trim().length === 0) return null
  const opt = decodeJsonUnknownOption(raw)
  return Option.isSome(opt) ? opt.value : null
}

export const isLoopCallerAuthorized = (
  rec: StoredRsiLoopRecord,
  caller: ActionCallerContext
): boolean => {
  if (caller.accountId === rec.spec.ownerAccountId) return true
  if (
    caller.accountId === rec.principals.explorerPrincipalId ||
    caller.accountId === rec.principals.proposerPrincipalId ||
    caller.accountId === rec.principals.judgePrincipalId ||
    caller.accountId === rec.principals.refineryPrincipalId
  ) {
    return true
  }
  if (
    caller.pinnedScope !== undefined &&
    caller.pinnedScope.scope === rec.scope &&
    caller.pinnedScope.scopeId === rec.scopeId
  ) {
    return true
  }
  return false
}

export const assertLoopCallerAuthorized = (
  rec: StoredRsiLoopRecord,
  caller: ActionCallerContext
): Effect.Effect<void, ActionInvokeError> =>
  isLoopCallerAuthorized(rec, caller)
    ? Effect.void
    : Effect.fail(
        new ActionInvokeError({
          status: 403,
          code: "permission_denied",
          reason: "cross_tenant_denied",
          message: "Access denied: caller is not authorized for this RSI loop."
        })
      )

export { canonicalJsonString, normalizeRsiSlug, sha256Hex }
