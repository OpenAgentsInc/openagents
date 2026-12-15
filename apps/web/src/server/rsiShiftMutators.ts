/**
 * Pluggable `RsiCandidateMutator` Strategies, Byte-Exact Workspace Snapshot/Rollback,
 * `403` Holdout Taint Guard, and `L-F_sovereign_lora` `SurgeryJobSpec` Escalation Hook (`#14594`).
 *
 * Strict Effect v4.2.0 (`0` `fs.*Sync`, `0` `Date.now()`, `0` `console.*`, `0` `*Unsafe`,
 * `0` `new Promise`, `0` `setTimeout`, `0` `JSON.parse`).
 */
import { Clock, Effect, FileSystem, Path, Schema } from "effect"
import {
  BEHAVIORAL_SURGERY_CONTRACT,
  isDeepSeekV41SurgeryFamily,
  resolveDefaultBaseModelSha256ForFamily,
  SURGERY_COLLEAGUE_DEFAULT_RANK,
  SURGERY_COLLEAGUE_DEFAULT_VAR_KEEP,
  SURGERY_COLLEAGUE_OBJECTIVE_PROFILE,
  SURGERY_DEFAULT_MAX_REL_DELTA,
  SURGERY_DEFAULT_OBJECTIVE_PROFILE,
  SURGERY_DEFAULT_TARGET_ALLOWLIST,
  SURGERY_GATE3_DEFAULT_MAX_KL_NATS,
  SURGERY_PQ4A_QWEN4_BASE_SHA256,
  type SurgeryAdapterFormat,
  type SurgeryEditedModuleEntry,
  type SurgeryJobSpec,
  validateSurgeryJobSpec
} from "@openagentsinc/shared/behavioral-surgery.ts"
import type { CheckerScorecardInput } from "./behavioralSurgeryMarketplaceHelpers.ts"
import {
  admitRsiCandidateMutation,
  type RsiFailureCode,
  type RsiInferenceUsageStep,
  type RsiLeverKind,
  type RsiLoopSpec,
  summarizeRsiUsageSteps
} from "@openagentsinc/shared/rsi-service.ts"
import {
  canonicalJsonString,
  type RsiSynthesizedCase,
  sha256Hex
} from "./RsiBenchmarkSynthesizer.ts"
import {
  normalizeHypothesisSignature,
  type RsiCandidatePatchRecipe,
  type RsiPersistedBoundedReflectionSpec
} from "./rsiLoopState.ts"
import type { RsiLlmPrincipalEngineApi, RsiModelFamily } from "./RsiLlmPrincipalEngine.ts"
import {
  BOUNDED_REFLECTION_OPTIMIZER_ID,
  decodeJsonRecordEffect,
  fitReAnchorDecisionSettings,
  PROPOSER_CALLBACK_OPTIMIZER_ID,
  REANCHOR_OPTIMIZER_ID,
  type ReAnchorDevExample,
  type ReAnchorFitResult,
  type ReAnchorMetricKind,
  SURGERY_LORA_OPTIMIZER_ID,
  WORKSPACE_PATCH_OPTIMIZER_ID
} from "./rsiReanchorFitter.ts"

export type { RsiCandidatePatchRecipe, RsiPersistedBoundedReflectionSpec }

export const RsiShiftMutationErrorCodeSchema = Schema.Literals([
  "holdout_boundary_violated",
  "forbidden_path_modified",
  "authority_mutants_survived",
  "no_viable_candidate_left",
  "workspace_io_failed",
  "reanchor_fit_failed",
  "invalid_surgery_job_spec",
  "dse_invariant_violated"
])
export type RsiShiftMutationErrorCode = typeof RsiShiftMutationErrorCodeSchema.Type

export class RsiShiftMutationError extends Schema.TaggedError<RsiShiftMutationError>()(
  "RsiShiftMutationError",
  {
    code: RsiShiftMutationErrorCodeSchema,
    status: Schema.Number,
    message: Schema.String,
    attemptedPaths: Schema.optional(Schema.Array(Schema.String))
  }
) {}

export interface FileEntrySnapshot {
  readonly relPath: string
  readonly absPath: string
  readonly existed: boolean
  readonly content: string
}

export interface WorkspaceTreeSnapshot {
  readonly workspaceDir: string
  readonly entries: ReadonlyArray<FileEntrySnapshot>
}

export interface RsiReanchorTargetConfig {
  readonly targetRelPath: string
  readonly metric?: ReAnchorMetricKind | undefined
  readonly precisionFloorBps?: number | undefined
  readonly devExamplesPath?: string | undefined
  readonly devExamples?: ReadonlyArray<ReAnchorDevExample> | undefined
  readonly lever?: RsiLeverKind | undefined
  readonly hypothesisSummary?: string | undefined
}

export interface RsiLoraEscalationConfig {
  readonly baseModelSha256?: string | undefined
  readonly modelFamily?: string | undefined
  readonly reviewerPubkeys?: ReadonlyArray<string> | undefined
  readonly priceMsat?: number | undefined
  readonly deadlineOffsetSeconds?: number | undefined
  readonly targetRelPath?: string | undefined
  readonly format?: SurgeryAdapterFormat | undefined
  readonly adapterBytes?: Uint8Array | string | undefined
  readonly moduleTargets?: ReadonlyArray<SurgeryEditedModuleEntry> | undefined
  readonly targetAllowlistOverride?: string | undefined
  readonly exposureLedgerClean?: boolean | undefined
  readonly checkerScorecardOverrides?: CheckerScorecardInput | undefined
  readonly candidateWorkspaceEdits?:
    | ReadonlyArray<{ readonly relPath: string; readonly content: string }>
    | undefined
  readonly efficiencyGainBps?: number | undefined
}

export interface RsiProposerCallbackContext {
  readonly loopSpec: RsiLoopSpec
  readonly selectedLever: RsiLeverKind
  readonly failureCode: RsiFailureCode | null
  readonly firstBadSeq: number
  readonly devCases: ReadonlyArray<RsiSynthesizedCase>
  readonly lessonsMarkdown: string
  readonly deadEndSignatures: ReadonlySet<string>
  readonly workspaceDir: string | null
  readonly readWorkspaceFileAsProposer: (
    path: string,
    fileId?: string
  ) => Effect.Effect<string, RsiShiftMutationError>
}

export interface RsiProposerCallbackOutput {
  readonly hypothesisSummary: string
  readonly signatureKey?: string | undefined
  readonly lever?: RsiLeverKind | undefined
  readonly edits: ReadonlyArray<{ readonly relPath: string; readonly content: string }>
  readonly proposerCostUsdMicros?: number | undefined
  readonly usageSteps?: ReadonlyArray<RsiInferenceUsageStep> | undefined
  readonly efficiencyGainBps?: number | undefined
  readonly authorityMutantsSurvived?: number | undefined
  readonly optimizerLabelOverride?: string | undefined
}

export interface RsiLoopShiftTargetConfig {
  readonly workspaceDir?: string | undefined
  readonly goldenGateCmd?: string | undefined
  readonly scorerExecutablePaths?: ReadonlyArray<string> | undefined
  readonly reanchor?: RsiReanchorTargetConfig | undefined
  readonly boundedReflection?: RsiPersistedBoundedReflectionSpec | undefined
  readonly candidateRecipes?: ReadonlyArray<RsiCandidatePatchRecipe> | undefined
  readonly proposerCallback?: (
    ctx: RsiProposerCallbackContext
  ) => Effect.Effect<RsiProposerCallbackOutput, RsiShiftMutationError>
  readonly loraEscalation?: RsiLoraEscalationConfig | undefined
  readonly customMutator?: RsiCandidateMutator | undefined
  readonly conversationId?: string | undefined
}

export interface AppliedCandidateMutation {
  readonly optimizerId: string
  readonly lever: RsiLeverKind
  readonly failureCode: RsiFailureCode | null
  readonly hypothesisSummary: string
  readonly rawSignatureKey: string
  readonly normalizedDeadEndSignature: string
  readonly touchedPaths: ReadonlyArray<string>
  readonly proposerCostUsdMicros: number
  readonly efficiencyGainBps: number
  readonly authorityMutantsSurvived: number
  readonly artifactPayloadDigest: string
  readonly settingsOrPatchDigest: string
  readonly championSnapshot: WorkspaceTreeSnapshot | null
  readonly candidateSnapshot: WorkspaceTreeSnapshot | null
  readonly reanchorFit: ReAnchorFitResult | null
  readonly surgeryJobSpec: SurgeryJobSpec | null
  readonly surgeryContractId: typeof BEHAVIORAL_SURGERY_CONTRACT | null
  readonly authorModel?: string | undefined
  readonly authorFamily?: RsiModelFamily | undefined
  readonly usageSteps?: ReadonlyArray<RsiInferenceUsageStep> | undefined
}

export interface RsiCandidateMutatorContext extends RsiProposerCallbackContext {
  readonly targetConfig: RsiLoopShiftTargetConfig
  readonly extraForbiddenGlobs: ReadonlyArray<string>
  readonly discoveredWorkspaceRelPaths?: ReadonlyArray<string> | undefined
  readonly autopsyHypothesisSummary?: string | undefined
  readonly autopsyTargetRelPaths?: ReadonlyArray<string> | undefined
  readonly plateauStreak?: number | undefined
  readonly priorUsageSteps?: ReadonlyArray<RsiInferenceUsageStep> | undefined
}

export interface RsiCandidateMutator {
  readonly id: string
  readonly proposeAndApply: (
    ctx: RsiCandidateMutatorContext
  ) => Effect.Effect<AppliedCandidateMutation, RsiShiftMutationError>
}

const DEFAULT_BASE_MODEL_SHA256 = SURGERY_PQ4A_QWEN4_BASE_SHA256
const DEFAULT_CHECKER_PUBKEY =
  "f1e2d3c4b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f00"

const assertSafeRelativeWorkspacePath = (
  pathSvc: Path.Path,
  workspaceDir: string,
  relPath: string
): Effect.Effect<{ readonly cleanRel: string; readonly absPath: string }, RsiShiftMutationError> =>
  Effect.suspend(() => {
    const trimmed = relPath.trim().replace(/\\/g, "/")
    if (trimmed.length === 0) {
      return Effect.fail(
        new RsiShiftMutationError({
          code: "forbidden_path_modified",
          status: 400,
          message: "Candidate mutation target path must be non-empty."
        })
      )
    }
    const lower = trimmed.toLowerCase()
    if (
      lower.includes("confirm.json") ||
      lower.includes("vault.json") ||
      lower.includes("/protected/") ||
      lower.startsWith("protected/")
    ) {
      return Effect.fail(
        new RsiShiftMutationError({
          code: "holdout_boundary_violated",
          status: 403,
          message: `403 FORBIDDEN: Proposer cannot read or mutate sealed holdout asset "${trimmed}".`,
          attemptedPaths: [trimmed]
        })
      )
    }
    const rootAbs = pathSvc.resolve(workspaceDir)
    const targetAbs = pathSvc.resolve(rootAbs, trimmed.replace(/^\/+/, ""))
    if (targetAbs !== rootAbs && !targetAbs.startsWith(`${rootAbs}${pathSvc.sep}`)) {
      return Effect.fail(
        new RsiShiftMutationError({
          code: "forbidden_path_modified",
          status: 403,
          message: `Candidate path "${trimmed}" escapes isolated workspace root.`,
          attemptedPaths: [trimmed]
        })
      )
    }
    const cleanRel = pathSvc.relative(rootAbs, targetAbs).replace(/\\/g, "/")
    return Effect.succeed({ cleanRel, absPath: targetAbs })
  })

export const captureWorkspaceSnapshot = (
  fs: FileSystem.FileSystem,
  pathSvc: Path.Path,
  workspaceDir: string,
  relPaths: ReadonlyArray<string>
): Effect.Effect<WorkspaceTreeSnapshot, RsiShiftMutationError> =>
  Effect.gen(function* () {
    const entries: Array<FileEntrySnapshot> = []
    const uniqueRels = Array.from(new Set(relPaths))
    for (const rel of uniqueRels) {
      const resolved = yield* assertSafeRelativeWorkspacePath(pathSvc, workspaceDir, rel)
      const exists = yield* fs
        .exists(resolved.absPath)
        .pipe(
          Effect.mapError(
            (e) =>
              new RsiShiftMutationError({
                code: "workspace_io_failed",
                status: 500,
                message: `Failed checking "${resolved.cleanRel}": ${e.message}`
              })
          )
        )
      const content = exists
        ? yield* fs.readFileString(resolved.absPath).pipe(
            Effect.mapError(
              (e) =>
                new RsiShiftMutationError({
                  code: "workspace_io_failed",
                  status: 500,
                  message: `Failed snapshotting "${resolved.cleanRel}": ${e.message}`
                })
            )
          )
        : ""
      entries.push({
        relPath: resolved.cleanRel,
        absPath: resolved.absPath,
        existed: exists,
        content
      })
    }
    return { workspaceDir, entries }
  })

export const restoreWorkspaceSnapshot = (
  fs: FileSystem.FileSystem,
  pathSvc: Path.Path,
  snapshot: WorkspaceTreeSnapshot | null
): Effect.Effect<void, RsiShiftMutationError> =>
  Effect.gen(function* () {
    if (!snapshot) return
    for (const entry of snapshot.entries) {
      if (entry.existed) {
        yield* fs
          .makeDirectory(pathSvc.dirname(entry.absPath), { recursive: true })
          .pipe(
            Effect.flatMap(() => fs.writeFileString(entry.absPath, entry.content)),
            Effect.mapError(
              (e) =>
                new RsiShiftMutationError({
                  code: "workspace_io_failed",
                  status: 500,
                  message: `Failed restoring workspace snapshot for "${entry.relPath}": ${e.message}`
                })
            )
          )
      } else {
        const stillExists = yield* fs.exists(entry.absPath).pipe(Effect.orElseSucceed(() => false))
        if (stillExists) {
          yield* fs.remove(entry.absPath).pipe(
            Effect.mapError(
              (e) =>
                new RsiShiftMutationError({
                  code: "workspace_io_failed",
                  status: 500,
                  message: `Failed removing unpromoted candidate file "${entry.relPath}": ${e.message}`
                })
            )
          )
        }
      }
    }
  })

const DevExampleJsonArraySchema = Schema.fromJsonString(
  Schema.Array(
    Schema.Struct({
      exampleId: Schema.optional(Schema.String),
      example_id: Schema.optional(Schema.String),
      groupId: Schema.optional(Schema.String),
      group_id: Schema.optional(Schema.String),
      probabilities: Schema.optional(Schema.Record(Schema.String, Schema.Number)),
      expectedBooleans: Schema.optional(Schema.Record(Schema.String, Schema.Boolean)),
      expected_booleans: Schema.optional(Schema.Record(Schema.String, Schema.Boolean)),
      falseNegativeCost: Schema.optional(Schema.Number),
      false_negative_cost: Schema.optional(Schema.Number),
      falsePositiveCost: Schema.optional(Schema.Number),
      false_positive_cost: Schema.optional(Schema.Number)
    })
  )
)
const decodeDevExampleArrayOption = Schema.decodeUnknownOption(DevExampleJsonArraySchema)

const loadReAnchorExamplesFromWorkspaceFile = (
  fs: FileSystem.FileSystem,
  pathSvc: Path.Path,
  workspaceDir: string,
  devExamplesPath: string
): Effect.Effect<ReadonlyArray<ReAnchorDevExample>, RsiShiftMutationError> =>
  Effect.gen(function* () {
    const resolved = yield* assertSafeRelativeWorkspacePath(pathSvc, workspaceDir, devExamplesPath)
    const exists = yield* fs.exists(resolved.absPath).pipe(Effect.orElseSucceed(() => false))
    if (!exists) return []
    const raw = yield* fs
      .readFileString(resolved.absPath)
      .pipe(Effect.orElseSucceed(() => ""))
    const decoded = decodeDevExampleArrayOption(raw.trim())
    if (decoded._tag === "None") return []
    const out: Array<ReAnchorDevExample> = []
    for (let i = 0; i < decoded.value.length; i += 1) {
      const item = decoded.value[i]!
      const probs = item.probabilities
      const bools = item.expectedBooleans ?? item.expected_booleans
      if (!probs && !bools) continue
      const exId = item.exampleId ?? item.example_id ?? `dev_ex_${i + 1}`
      const fnCost = item.falseNegativeCost ?? item.false_negative_cost
      const fpCost = item.falsePositiveCost ?? item.false_positive_cost
      out.push({
        exampleId: exId,
        groupId: item.groupId ?? item.group_id ?? exId,
        ...(probs !== undefined ? { probabilities: probs } : {}),
        ...(bools !== undefined ? { expectedBooleans: bools } : {}),
        ...(fnCost !== undefined ? { falseNegativeCost: fnCost } : {}),
        ...(fpCost !== undefined ? { falsePositiveCost: fpCost } : {})
      })
    }
    return out
  })

const extractReAnchorExamplesFromDevCases = (
  devCases: ReadonlyArray<RsiSynthesizedCase>
): ReadonlyArray<ReAnchorDevExample> => {
  const out: Array<ReAnchorDevExample> = []
  for (const c of devCases) {
    const cp = c.candidatePayload
    const vp = c.verifierPayload
    const probs =
      cp["probabilities"] !== null &&
      typeof cp["probabilities"] === "object" &&
      !Array.isArray(cp["probabilities"])
        ? (cp["probabilities"] as Readonly<Record<string, number>>)
        : undefined
    const expectedBools =
      vp["expectedBooleans"] !== null &&
      typeof vp["expectedBooleans"] === "object" &&
      !Array.isArray(vp["expectedBooleans"])
        ? (vp["expectedBooleans"] as Readonly<Record<string, boolean>>)
        : undefined
    if (!probs && !expectedBools) continue
    out.push({
      exampleId: c.caseId,
      groupId: typeof cp["groupId"] === "string" ? cp["groupId"] : c.category || c.caseId,
      ...(probs !== undefined ? { probabilities: probs } : {}),
      ...(expectedBools !== undefined ? { expectedBooleans: expectedBools } : {}),
      ...(typeof vp["falseNegativeCost"] === "number"
        ? { falseNegativeCost: vp["falseNegativeCost"] }
        : {}),
      ...(typeof vp["falsePositiveCost"] === "number"
        ? { falsePositiveCost: vp["falsePositiveCost"] }
        : {})
    })
  }
  return out
}

const buildLoraEscalationJobSpec = (
  loopSpec: RsiLoopSpec,
  cfg: RsiLoraEscalationConfig | undefined,
  nowMs: number
): Effect.Effect<SurgeryJobSpec, RsiShiftMutationError> =>
  Effect.suspend(() => {
    const modelFamily = cfg?.modelFamily ?? "qwen4-35b-a3b"
    const baseModelSha256 = (
      cfg?.baseModelSha256 ??
      (cfg?.modelFamily !== undefined
        ? resolveDefaultBaseModelSha256ForFamily(modelFamily)
        : DEFAULT_BASE_MODEL_SHA256)
    ).toLowerCase()
    const reviewerPubkeys =
      cfg?.reviewerPubkeys && cfg.reviewerPubkeys.length > 0
        ? [...cfg.reviewerPubkeys]
        : [DEFAULT_CHECKER_PUBKEY]
    const objectiveProfile =
      loopSpec.targetKind === "company_operator"
        ? SURGERY_COLLEAGUE_OBJECTIVE_PROFILE
        : SURGERY_DEFAULT_OBJECTIVE_PROFILE
    const varKeep = isDeepSeekV41SurgeryFamily(modelFamily)
      ? 0.85
      : loopSpec.targetKind === "company_operator"
        ? SURGERY_COLLEAGUE_DEFAULT_VAR_KEEP
        : 0.88
    const rubricSha256 = sha256Hex(
      canonicalJsonString({
        loopId: loopSpec.loopId,
        slug: loopSpec.slug,
        goalStatement: loopSpec.goalStatement,
        policySha256: loopSpec.benchmark.policySha256
      })
    )
    const deadlineUnixS =
      Math.floor(nowMs / 1_000) + Math.max(300, Math.trunc(cfg?.deadlineOffsetSeconds ?? 7_200))
    const spec: SurgeryJobSpec = {
      job_id: `surg_${loopSpec.slug}_rev${loopSpec.revision}_${nowMs}`,
      base_model_sha256: baseModelSha256,
      model_family: modelFamily,
      objective_profile: objectiveProfile,
      target_allowlist: SURGERY_DEFAULT_TARGET_ALLOWLIST,
      var_keep: varKeep,
      max_rank: SURGERY_COLLEAGUE_DEFAULT_RANK,
      max_rel_delta: SURGERY_DEFAULT_MAX_REL_DELTA,
      max_kl_nats: SURGERY_GATE3_DEFAULT_MAX_KL_NATS,
      rubric_sha256: rubricSha256,
      eval_suite_sha256s: [
        loopSpec.benchmark.casesSha256,
        loopSpec.benchmark.scorerSha256,
        loopSpec.benchmark.policySha256
      ],
      reviewer_pubkeys: reviewerPubkeys,
      price_msat: Math.max(0, Math.trunc(cfg?.priceMsat ?? 0)),
      deadline_unix_s: deadlineUnixS,
      quorum_threshold: 1
    }
    const validation = validateSurgeryJobSpec(spec)
    if (!validation.valid) {
      return Effect.fail(
        new RsiShiftMutationError({
          code: "invalid_surgery_job_spec",
          status: 422,
          message: `Invalid behavioral-surgery-v1 SurgeryJobSpec: ${validation.errors.join("; ")}`
        })
      )
    }
    return Effect.succeed(spec)
  })

/**
 * Default production composite `RsiCandidateMutator` supporting:
 * 1. `L-F_sovereign_lora` `behavioral-surgery-v1` `SurgeryJobSpec` escalation hook
 * 2. Native deterministic `ReAnchor` coordinate-wise 5-fold group-CV threshold fitting (`$0.00` token cost)
 * 3. Declarative single-causal workspace patch/skill/recipe queue & Effect `proposerCallback`
 */
export const makeDefaultRsiCandidateMutator = (
  fs: FileSystem.FileSystem,
  pathSvc: Path.Path,
  llmPrincipalEngine?: RsiLlmPrincipalEngineApi | undefined
): RsiCandidateMutator => ({
  id: "openagents_composite_mutator_v1",
  proposeAndApply: (ctx) =>
    Effect.gen(function* () {
      const forbiddenGlobs = [
        ...ctx.loopSpec.benchmark.forbiddenPathGlobs,
        ...ctx.extraForbiddenGlobs
      ]

      // 1. L-F Sovereign LoRA Escalation Hook (`behavioral-surgery-v1`)
      if (ctx.selectedLever === "L-F_sovereign_lora") {
        const nowMs = yield* Clock.currentTimeMillis
        const jobSpec = yield* buildLoraEscalationJobSpec(
          ctx.loopSpec,
          ctx.targetConfig.loraEscalation,
          nowMs
        )
        const specJson = canonicalJsonString(jobSpec)
        const sigRaw = `L-F_sovereign_lora:${jobSpec.objective_profile}:${jobSpec.rubric_sha256.slice(0, 16)}:rev${ctx.loopSpec.revision}`
        const normSig = normalizeHypothesisSignature(sigRaw)
        if (ctx.deadEndSignatures.has(normSig)) {
          return yield* new RsiShiftMutationError({
            code: "no_viable_candidate_left",
            status: 409,
            message: `LoRA escalation signature "${normSig}" was already falsified in rsi_dead_ends.`
          })
        }

        const relTarget =
          ctx.targetConfig.loraEscalation?.targetRelPath ??
          `surgery/${ctx.loopSpec.slug}-surgery-job.json`
        const extraLoraEdits = ctx.targetConfig.loraEscalation?.candidateWorkspaceEdits ?? []
        const allLoraRelPaths = [relTarget, ...extraLoraEdits.map((e) => e.relPath)]
        let championSnap: WorkspaceTreeSnapshot | null = null
        let candidateSnap: WorkspaceTreeSnapshot | null = null
        if (ctx.workspaceDir) {
          const admission = admitRsiCandidateMutation({
            lever: "L-F_sovereign_lora",
            touchedPaths: allLoraRelPaths,
            forbiddenPathGlobs: forbiddenGlobs
          })
          if (!admission.admitted) {
            return yield* new RsiShiftMutationError({
              code:
                admission.reason === "holdout_boundary_violated"
                  ? "holdout_boundary_violated"
                  : "forbidden_path_modified",
              status: 403,
              message: `LoRA job spec path "${allLoraRelPaths.join(", ")}" rejected by admitRsiCandidateMutation (${admission.reason}).`,
              attemptedPaths: allLoraRelPaths
            })
          }
          championSnap = yield* captureWorkspaceSnapshot(
            fs,
            pathSvc,
            ctx.workspaceDir,
            allLoraRelPaths
          )
          const resolved = yield* assertSafeRelativeWorkspacePath(
            pathSvc,
            ctx.workspaceDir,
            relTarget
          )
          yield* fs.makeDirectory(pathSvc.dirname(resolved.absPath), { recursive: true }).pipe(
            Effect.flatMap(() => fs.writeFileString(resolved.absPath, `${specJson}\n`)),
            Effect.mapError(
              (e) =>
                new RsiShiftMutationError({
                  code: "workspace_io_failed",
                  status: 500,
                  message: `Failed writing SurgeryJobSpec "${relTarget}": ${e.message}`
                })
            )
          )
          for (const ed of extraLoraEdits) {
            const edResolved = yield* assertSafeRelativeWorkspacePath(
              pathSvc,
              ctx.workspaceDir,
              ed.relPath
            )
            yield* fs
              .makeDirectory(pathSvc.dirname(edResolved.absPath), { recursive: true })
              .pipe(
                Effect.flatMap(() => fs.writeFileString(edResolved.absPath, ed.content)),
                Effect.mapError(
                  (e) =>
                    new RsiShiftMutationError({
                      code: "workspace_io_failed",
                      status: 500,
                      message: `Failed writing LoRA candidate edit "${ed.relPath}": ${e.message}`
                    })
                )
              )
          }
          candidateSnap = yield* captureWorkspaceSnapshot(
            fs,
            pathSvc,
            ctx.workspaceDir,
            allLoraRelPaths
          )
        }

        const digest = sha256Hex(
          extraLoraEdits.length > 0
            ? `${specJson}:${canonicalJsonString(extraLoraEdits)}`
            : specJson
        )
        return {
          optimizerId: SURGERY_LORA_OPTIMIZER_ID,
          lever: "L-F_sovereign_lora",
          failureCode: ctx.failureCode,
          hypothesisSummary: `Escalate Dev plateau to ${BEHAVIORAL_SURGERY_CONTRACT} rank-${jobSpec.max_rank} attention-only LoRA (${jobSpec.objective_profile})`,
          rawSignatureKey: sigRaw,
          normalizedDeadEndSignature: normSig,
          touchedPaths: allLoraRelPaths,
          proposerCostUsdMicros: 50_000,
          efficiencyGainBps: Math.trunc(ctx.targetConfig.loraEscalation?.efficiencyGainBps ?? 0),
          authorityMutantsSurvived: 0,
          artifactPayloadDigest: digest,
          settingsOrPatchDigest: digest,
          championSnapshot: championSnap,
          candidateSnapshot: candidateSnap,
          reanchorFit: null,
          surgeryJobSpec: jobSpec,
          surgeryContractId: BEHAVIORAL_SURGERY_CONTRACT
        } satisfies AppliedCandidateMutation
      }

      // 2. Native Deterministic `ReAnchor` Threshold / Policy Fitter (`$0.00` LLM token cost)
      const reanchorCfg = ctx.targetConfig.reanchor
      const reanchorAllowed =
        reanchorCfg !== undefined &&
        ctx.workspaceDir !== null &&
        (reanchorCfg.lever === undefined ||
          ctx.loopSpec.allowedLevers.includes(reanchorCfg.lever))
      if (reanchorAllowed && ctx.workspaceDir !== null) {
        const reanchorLever =
          reanchorCfg.lever ??
          (ctx.loopSpec.allowedLevers.includes("L-D_operator_policy")
            ? "L-D_operator_policy"
            : ctx.selectedLever)
        const admission = admitRsiCandidateMutation({
          lever: reanchorLever,
          touchedPaths: [reanchorCfg.targetRelPath],
          forbiddenPathGlobs: forbiddenGlobs
        })
        if (!admission.admitted) {
          return yield* new RsiShiftMutationError({
            code:
              admission.reason === "holdout_boundary_violated"
                ? "holdout_boundary_violated"
                : "forbidden_path_modified",
            status: 403,
            message: `ReAnchor target "${reanchorCfg.targetRelPath}" rejected (${admission.reason}).`,
            attemptedPaths: [reanchorCfg.targetRelPath]
          })
        }

        const resolved = yield* assertSafeRelativeWorkspacePath(
          pathSvc,
          ctx.workspaceDir,
          reanchorCfg.targetRelPath
        )
        const fileExists = yield* fs
          .exists(resolved.absPath)
          .pipe(Effect.orElseSucceed(() => false))
        if (fileExists) {
          const rawJson = yield* fs.readFileString(resolved.absPath).pipe(
            Effect.mapError(
              (e) =>
                new RsiShiftMutationError({
                  code: "workspace_io_failed",
                  status: 500,
                  message: `Failed reading ReAnchor target "${resolved.cleanRel}": ${e.message}`
                })
            )
          )
          const parsedDocOpt = yield* decodeJsonRecordEffect(rawJson).pipe(Effect.option)
          const loadedFromPath =
            reanchorCfg.devExamples === undefined && reanchorCfg.devExamplesPath !== undefined
              ? yield* loadReAnchorExamplesFromWorkspaceFile(
                  fs,
                  pathSvc,
                  ctx.workspaceDir,
                  reanchorCfg.devExamplesPath
                )
              : []
          const devExamples =
            reanchorCfg.devExamples ??
            (loadedFromPath.length > 0
              ? loadedFromPath
              : extractReAnchorExamplesFromDevCases(ctx.devCases))

          if (parsedDocOpt._tag === "Some" && devExamples.length >= 5) {
            const fitAttempt = yield* fitReAnchorDecisionSettings({
              document: parsedDocOpt.value,
              devExamples,
              metric: reanchorCfg.metric,
              precisionFloorBps: reanchorCfg.precisionFloorBps
            }).pipe(Effect.option)

            if (fitAttempt._tag === "Some") {
              const fit = fitAttempt.value
              const sigRaw = `${reanchorLever}:reanchor:${resolved.cleanRel}:${fit.fittedSettingsDigest}`
              const normSig = normalizeHypothesisSignature(sigRaw)
              if (!ctx.deadEndSignatures.has(normSig)) {
                const championSnap = yield* captureWorkspaceSnapshot(
                  fs,
                  pathSvc,
                  ctx.workspaceDir,
                  [resolved.cleanRel]
                )
                const nextText = `${canonicalJsonString(fit.updatedDocument)}\n`
                yield* fs.writeFileString(resolved.absPath, nextText).pipe(
                  Effect.mapError(
                    (e) =>
                      new RsiShiftMutationError({
                        code: "workspace_io_failed",
                        status: 500,
                        message: `Failed writing fitted ReAnchor settings "${resolved.cleanRel}": ${e.message}`
                      })
                  )
                )
                const candidateSnap = yield* captureWorkspaceSnapshot(
                  fs,
                  pathSvc,
                  ctx.workspaceDir,
                  [resolved.cleanRel]
                )
                const summaryChange = fit.parameterChanges
                  .map((c) => `${c.name} ${c.previousValue} -> ${c.fittedValue}`)
                  .join(", ")
                return {
                  optimizerId: REANCHOR_OPTIMIZER_ID,
                  lever: reanchorLever,
                  failureCode: ctx.failureCode,
                  hypothesisSummary:
                    reanchorCfg.hypothesisSummary ??
                    `ReAnchor 5-fold CV fit (${summaryChange}) on ${resolved.cleanRel}`,
                  rawSignatureKey: sigRaw,
                  normalizedDeadEndSignature: normSig,
                  touchedPaths: [resolved.cleanRel],
                  proposerCostUsdMicros: 0,
                  efficiencyGainBps: 0,
                  authorityMutantsSurvived: 0,
                  artifactPayloadDigest: sha256Hex(nextText),
                  settingsOrPatchDigest: fit.fittedSettingsDigest,
                  championSnapshot: championSnap,
                  candidateSnapshot: candidateSnap,
                  reanchorFit: fit,
                  surgeryJobSpec: null,
                  surgeryContractId: null
                } satisfies AppliedCandidateMutation
              }
            }
          }
        }
      }

      // 3. Effect `proposerCallback` (if injected)
      if (ctx.targetConfig.proposerCallback) {
        const proposed = yield* ctx.targetConfig.proposerCallback(ctx)
        const lever = proposed.lever ?? ctx.selectedLever
        const relPaths = proposed.edits.map((e) => e.relPath)
        const admission = admitRsiCandidateMutation({
          lever,
          touchedPaths: relPaths,
          forbiddenPathGlobs: forbiddenGlobs,
          authorityMutantsSurvived: proposed.authorityMutantsSurvived
        })
        if (!admission.admitted) {
          return yield* new RsiShiftMutationError({
            code:
              admission.reason === "holdout_boundary_violated"
                ? "holdout_boundary_violated"
                : admission.reason === "authority_mutants_survived"
                  ? "authority_mutants_survived"
                  : "forbidden_path_modified",
            status: 403,
            message: `Proposer candidate rejected (${admission.reason}) on paths [${relPaths.join(", ")}].`,
            attemptedPaths: relPaths
          })
        }
        const sigRaw =
          proposed.signatureKey ?? `${lever}:${proposed.hypothesisSummary}:${relPaths.join(",")}`
        const normSig = normalizeHypothesisSignature(sigRaw)
        if (ctx.deadEndSignatures.has(normSig)) {
          return yield* new RsiShiftMutationError({
            code: "no_viable_candidate_left",
            status: 409,
            message: `Proposer candidate signature "${normSig}" was already falsified in rsi_dead_ends.`
          })
        }

        let championSnap: WorkspaceTreeSnapshot | null = null
        let candidateSnap: WorkspaceTreeSnapshot | null = null
        if (ctx.workspaceDir) {
          championSnap = yield* captureWorkspaceSnapshot(fs, pathSvc, ctx.workspaceDir, relPaths)
          for (const ed of proposed.edits) {
            const resolved = yield* assertSafeRelativeWorkspacePath(
              pathSvc,
              ctx.workspaceDir,
              ed.relPath
            )
            yield* fs.makeDirectory(pathSvc.dirname(resolved.absPath), { recursive: true }).pipe(
              Effect.flatMap(() => fs.writeFileString(resolved.absPath, ed.content)),
              Effect.mapError(
                (e) =>
                  new RsiShiftMutationError({
                    code: "workspace_io_failed",
                    status: 500,
                    message: `Failed applying Proposer edit "${ed.relPath}": ${e.message}`
                  })
              )
            )
          }
          candidateSnap = yield* captureWorkspaceSnapshot(fs, pathSvc, ctx.workspaceDir, relPaths)
        }

        const combinedDigest = sha256Hex(canonicalJsonString(proposed.edits))
        const usageDerivedCost =
          proposed.usageSteps !== undefined && proposed.usageSteps.length > 0
            ? summarizeRsiUsageSteps(proposed.usageSteps).totalInferenceCostUsdMicros
            : undefined
        return {
          optimizerId: proposed.optimizerLabelOverride ?? PROPOSER_CALLBACK_OPTIMIZER_ID,
          lever,
          failureCode: ctx.failureCode,
          hypothesisSummary: proposed.hypothesisSummary,
          rawSignatureKey: sigRaw,
          normalizedDeadEndSignature: normSig,
          touchedPaths: relPaths,
          proposerCostUsdMicros: Math.max(
            0,
            Math.trunc(proposed.proposerCostUsdMicros ?? usageDerivedCost ?? 15_000)
          ),
          efficiencyGainBps: Math.trunc(proposed.efficiencyGainBps ?? 0),
          authorityMutantsSurvived: Math.max(0, Math.trunc(proposed.authorityMutantsSurvived ?? 0)),
          artifactPayloadDigest: combinedDigest,
          settingsOrPatchDigest: combinedDigest,
          championSnapshot: championSnap,
          candidateSnapshot: candidateSnap,
          reanchorFit: null,
          surgeryJobSpec: null,
          surgeryContractId: null,
          ...(proposed.usageSteps !== undefined ? { usageSteps: proposed.usageSteps } : {})
        } satisfies AppliedCandidateMutation
      }

      // 4. Declarative Single-Causal Workspace Recipe Queue (`candidateRecipes`, skipping dead ends!)
      const recipes = ctx.targetConfig.candidateRecipes ?? []
      for (const recipe of recipes) {
        if (!ctx.loopSpec.allowedLevers.includes(recipe.lever)) continue
        const sigRaw =
          recipe.signatureKey ??
          `${recipe.lever}:${recipe.failureCode ?? "none"}:${recipe.targetRelPath}:${recipe.id}`
        const normSig = normalizeHypothesisSignature(sigRaw)
        if (ctx.deadEndSignatures.has(normSig)) {
          continue
        }

        // Enforce 403 holdout guard if recipe probes a workspace path
        if (recipe.attemptedWorkspaceReadPath !== undefined) {
          yield* ctx.readWorkspaceFileAsProposer(
            recipe.attemptedWorkspaceReadPath,
            recipe.attemptedWorkspaceReadFileId
          )
        }

        const admission = admitRsiCandidateMutation({
          lever: recipe.lever,
          touchedPaths: [recipe.targetRelPath],
          forbiddenPathGlobs: forbiddenGlobs,
          authorityMutantsSurvived: recipe.authorityMutantsSurvived
        })
        if (!admission.admitted) {
          return yield* new RsiShiftMutationError({
            code:
              admission.reason === "holdout_boundary_violated"
                ? "holdout_boundary_violated"
                : admission.reason === "authority_mutants_survived"
                  ? "authority_mutants_survived"
                  : "forbidden_path_modified",
            status: 403,
            message: `Candidate recipe "${recipe.id}" rejected (${admission.reason}) on "${recipe.targetRelPath}".`,
            attemptedPaths: [recipe.targetRelPath]
          })
        }

        let championSnap: WorkspaceTreeSnapshot | null = null
        let candidateSnap: WorkspaceTreeSnapshot | null = null
        let finalContent = recipe.nextContent ?? ""

        if (ctx.workspaceDir) {
          championSnap = yield* captureWorkspaceSnapshot(fs, pathSvc, ctx.workspaceDir, [
            recipe.targetRelPath
          ])
          const resolved = yield* assertSafeRelativeWorkspacePath(
            pathSvc,
            ctx.workspaceDir,
            recipe.targetRelPath
          )
          if (recipe.nextContent === undefined && recipe.searchReplace !== undefined) {
            const prev = championSnap.entries[0]?.content ?? ""
            finalContent = prev.replace(recipe.searchReplace.find, recipe.searchReplace.replace)
          }
          yield* fs.makeDirectory(pathSvc.dirname(resolved.absPath), { recursive: true }).pipe(
            Effect.flatMap(() => fs.writeFileString(resolved.absPath, finalContent)),
            Effect.mapError(
              (e) =>
                new RsiShiftMutationError({
                  code: "workspace_io_failed",
                  status: 500,
                  message: `Failed writing recipe "${recipe.id}" to "${resolved.cleanRel}": ${e.message}`
                })
            )
          )
          candidateSnap = yield* captureWorkspaceSnapshot(fs, pathSvc, ctx.workspaceDir, [
            recipe.targetRelPath
          ])
        }

        const patchDigest = sha256Hex(`${recipe.targetRelPath}:${finalContent}`)
        return {
          optimizerId: recipe.optimizerLabelOverride ?? WORKSPACE_PATCH_OPTIMIZER_ID,
          lever: recipe.lever,
          failureCode: recipe.failureCode ?? ctx.failureCode,
          hypothesisSummary: recipe.hypothesisSummary,
          rawSignatureKey: sigRaw,
          normalizedDeadEndSignature: normSig,
          touchedPaths: [recipe.targetRelPath],
          proposerCostUsdMicros: Math.max(
            0,
            Math.trunc(recipe.estimatedProposerCostUsdMicros ?? 10_000)
          ),
          efficiencyGainBps: Math.trunc(recipe.efficiencyGainBps ?? 0),
          authorityMutantsSurvived: Math.max(0, Math.trunc(recipe.authorityMutantsSurvived ?? 0)),
          artifactPayloadDigest: patchDigest,
          settingsOrPatchDigest: patchDigest,
          championSnapshot: championSnap,
          candidateSnapshot: candidateSnap,
          reanchorFit: null,
          surgeryJobSpec: null,
          surgeryContractId: null
        } satisfies AppliedCandidateMutation
      }

      // 4b. Live `P2` LLM Proposer (`RsiLlmPrincipalEngine` on PQ4A + DeepSeek V4.1 Flash 1214, `#14717`)
      let lastLlmProposerError: string | null = null
      if (llmPrincipalEngine?.enabled) {
        const defaultTargetRelPath =
          ctx.targetConfig.boundedReflection?.targetRelPath ??
          ctx.discoveredWorkspaceRelPaths?.find((rel) =>
            admitRsiCandidateMutation({
              lever: ctx.selectedLever,
              touchedPaths: [rel],
              forbiddenPathGlobs: forbiddenGlobs
            }).admitted
          ) ??
          `.openagents/rsi/${ctx.loopSpec.slug}-playbook.md`
        const llmProposedOpt = yield* llmPrincipalEngine
          .proposeMutation({
            loopSpec: ctx.loopSpec,
            selectedLever: ctx.selectedLever,
            autopsy: {
              failureCode: ctx.failureCode,
              firstBadSeq: ctx.firstBadSeq,
              hypothesisSummary: ctx.autopsyHypothesisSummary,
              targetRelPaths: ctx.autopsyTargetRelPaths
            },
            plateauStreak: ctx.plateauStreak ?? 0,
            devCases: ctx.devCases,
            lessonsMarkdown: ctx.lessonsMarkdown,
            deadEndSignatures: ctx.deadEndSignatures,
            defaultTargetRelPath,
            discoveredWorkspaceRelPaths: ctx.discoveredWorkspaceRelPaths,
            workspaceDir: ctx.workspaceDir,
            fs,
            pathSvc,
            extraForbiddenGlobs: ctx.extraForbiddenGlobs,
            readWorkspaceFileAsProposer: ctx.readWorkspaceFileAsProposer
          })
          .pipe(
            Effect.map((v) => v as typeof v | null),
            Effect.catchTag("RsiLlmEngineError", (err) => {
              lastLlmProposerError = `${err.code}: ${err.message}`
              return Effect.succeed(null)
            })
          )

        if (llmProposedOpt !== null) {
          const relPaths = llmProposedOpt.edits.map((e) => e.relPath)
          const admission = admitRsiCandidateMutation({
            lever: llmProposedOpt.lever,
            touchedPaths: relPaths,
            forbiddenPathGlobs: forbiddenGlobs
          })
          if (!admission.admitted) {
            return yield* new RsiShiftMutationError({
              code:
                admission.reason === "holdout_boundary_violated"
                  ? "holdout_boundary_violated"
                  : "forbidden_path_modified",
              status: 403,
              message: `P2 Proposer (${llmProposedOpt.authorModel}) rejected (${admission.reason}) on [${relPaths.join(", ")}].`,
              attemptedPaths: relPaths
            })
          }
          const normSig = normalizeHypothesisSignature(llmProposedOpt.signatureKey)
          if (!ctx.deadEndSignatures.has(normSig)) {
            let championSnap: WorkspaceTreeSnapshot | null = null
            let candidateSnap: WorkspaceTreeSnapshot | null = null
            if (ctx.workspaceDir) {
              championSnap = yield* captureWorkspaceSnapshot(fs, pathSvc, ctx.workspaceDir, relPaths)
              for (const ed of llmProposedOpt.edits) {
                const resolved = yield* assertSafeRelativeWorkspacePath(
                  pathSvc,
                  ctx.workspaceDir,
                  ed.relPath
                )
                yield* fs.makeDirectory(pathSvc.dirname(resolved.absPath), { recursive: true }).pipe(
                  Effect.flatMap(() => fs.writeFileString(resolved.absPath, ed.content)),
                  Effect.mapError(
                    (e) =>
                      new RsiShiftMutationError({
                        code: "workspace_io_failed",
                        status: 500,
                        message: `Failed writing P2 Proposer edit "${ed.relPath}": ${e.message}`
                      })
                  )
                )
              }
              candidateSnap = yield* captureWorkspaceSnapshot(
                fs,
                pathSvc,
                ctx.workspaceDir,
                relPaths
              )
            }
            const combinedSteps: ReadonlyArray<RsiInferenceUsageStep> = [
              ...(ctx.priorUsageSteps ?? []),
              llmProposedOpt.usageStep
            ]
            const proposerCostUsdMicros = Math.max(
              1,
              summarizeRsiUsageSteps(combinedSteps).totalInferenceCostUsdMicros
            )
            const patchDigest = sha256Hex(canonicalJsonString(llmProposedOpt.edits))
            return {
              optimizerId: llmProposedOpt.optimizerId,
              lever: llmProposedOpt.lever,
              failureCode: ctx.failureCode,
              hypothesisSummary: llmProposedOpt.hypothesisSummary,
              rawSignatureKey: llmProposedOpt.signatureKey,
              normalizedDeadEndSignature: normSig,
              touchedPaths: relPaths,
              proposerCostUsdMicros,
              efficiencyGainBps: llmProposedOpt.efficiencyGainBps,
              authorityMutantsSurvived: 0,
              artifactPayloadDigest: patchDigest,
              settingsOrPatchDigest: patchDigest,
              championSnapshot: championSnap,
              candidateSnapshot: candidateSnap,
              reanchorFit: null,
              surgeryJobSpec: null,
              surgeryContractId: null,
              authorModel: llmProposedOpt.authorModel,
              authorFamily: llmProposedOpt.authorFamily,
              usageSteps: combinedSteps
            } satisfies AppliedCandidateMutation
          }
        }
      }

      // 5. Declarative `boundedReflection` (`bounded_reflection.v1`) Prompt/Rule Candidates
      const reflectionCfg = ctx.targetConfig.boundedReflection
      const reflectionTemplates = reflectionCfg?.candidateTemplates ?? []
      if (reflectionCfg !== undefined && reflectionTemplates.length > 0) {
        const maxPromptBytes = Math.max(256, Math.trunc(reflectionCfg.maxPromptBytes ?? 16_384))
        const forbiddenSubs = (reflectionCfg.forbiddenSubstrings ?? []).map((s) => s.toLowerCase())
        for (let idx = 0; idx < reflectionTemplates.length; idx += 1) {
          const tpl = reflectionTemplates[idx]!
          const tplLever =
            tpl.lever ??
            reflectionCfg.lever ??
            (ctx.loopSpec.allowedLevers.includes("L-A_prompt_context")
              ? "L-A_prompt_context"
              : ctx.selectedLever)
          if (!ctx.loopSpec.allowedLevers.includes(tplLever)) continue
          if (Buffer.byteLength(tpl.content, "utf8") > maxPromptBytes) continue
          const contentLower = tpl.content.toLowerCase()
          if (forbiddenSubs.some((sub) => sub.length > 0 && contentLower.includes(sub))) continue

          const tplId = tpl.id ?? `reflect_${idx + 1}`
          const sigRaw =
            tpl.signatureKey ??
            `${tplLever}:bounded_reflection:${reflectionCfg.targetRelPath}:${tplId}`
          const normSig = normalizeHypothesisSignature(sigRaw)
          if (ctx.deadEndSignatures.has(normSig)) continue

          const admission = admitRsiCandidateMutation({
            lever: tplLever,
            touchedPaths: [reflectionCfg.targetRelPath],
            forbiddenPathGlobs: forbiddenGlobs
          })
          if (!admission.admitted) {
            return yield* new RsiShiftMutationError({
              code:
                admission.reason === "holdout_boundary_violated"
                  ? "holdout_boundary_violated"
                  : "forbidden_path_modified",
              status: 403,
              message: `Bounded reflection target "${reflectionCfg.targetRelPath}" rejected (${admission.reason}).`,
              attemptedPaths: [reflectionCfg.targetRelPath]
            })
          }

          let championSnap: WorkspaceTreeSnapshot | null = null
          let candidateSnap: WorkspaceTreeSnapshot | null = null
          if (ctx.workspaceDir) {
            championSnap = yield* captureWorkspaceSnapshot(fs, pathSvc, ctx.workspaceDir, [
              reflectionCfg.targetRelPath
            ])
            const resolved = yield* assertSafeRelativeWorkspacePath(
              pathSvc,
              ctx.workspaceDir,
              reflectionCfg.targetRelPath
            )
            yield* fs.makeDirectory(pathSvc.dirname(resolved.absPath), { recursive: true }).pipe(
              Effect.flatMap(() => fs.writeFileString(resolved.absPath, tpl.content)),
              Effect.mapError(
                (e) =>
                  new RsiShiftMutationError({
                    code: "workspace_io_failed",
                    status: 500,
                    message: `Failed writing bounded reflection candidate "${tplId}" to "${resolved.cleanRel}": ${e.message}`
                  })
              )
            )
            candidateSnap = yield* captureWorkspaceSnapshot(fs, pathSvc, ctx.workspaceDir, [
              reflectionCfg.targetRelPath
            ])
          }

          const reflectDigest = sha256Hex(`${reflectionCfg.targetRelPath}:${tpl.content}`)
          return {
            optimizerId: BOUNDED_REFLECTION_OPTIMIZER_ID,
            lever: tplLever,
            failureCode: tpl.failureCode ?? ctx.failureCode,
            hypothesisSummary:
              tpl.hypothesisSummary ??
              `Bounded reflection refinement (${tplId}) on ${reflectionCfg.targetRelPath}`,
            rawSignatureKey: sigRaw,
            normalizedDeadEndSignature: normSig,
            touchedPaths: [reflectionCfg.targetRelPath],
            proposerCostUsdMicros: Math.max(
              0,
              Math.trunc(tpl.estimatedProposerCostUsdMicros ?? 12_000)
            ),
            efficiencyGainBps: Math.trunc(tpl.efficiencyGainBps ?? 0),
            authorityMutantsSurvived: 0,
            artifactPayloadDigest: reflectDigest,
            settingsOrPatchDigest: reflectDigest,
            championSnapshot: championSnap,
            candidateSnapshot: candidateSnap,
            reanchorFit: null,
            surgeryJobSpec: null,
            surgeryContractId: null
          } satisfies AppliedCandidateMutation
        }
      }

      return yield* new RsiShiftMutationError({
        code: "no_viable_candidate_left",
        status: 409,
        message: `All configured candidate hypotheses on loop "${ctx.loopSpec.slug}" were already falsified or exhausted.${lastLlmProposerError ? ` (P2 LLM error: ${lastLlmProposerError})` : ""}`
      })
    })
})
