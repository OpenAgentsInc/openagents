/**
 * OpenAgents RSI Phase R7 — Stage 4 (`RsiScorerRunner` + Blind `Judge` 5-Rung Funnel),
 * Stage 5 (`promote_or_rollback` + Live `SessionEventStore` `_card: "rsi_promotion"` Delivery),
 * and Bounded Shell / Inline Recipe Helpers (`#14594`).
 *
 * Strict Effect v4.2.0 (`0` `console.*`, `0` `Date.now()`, `0` `fs.*Sync`, `0` raw `fetch`,
 * `0` `*Unsafe`, `0` `new Promise`, `0` `setTimeout`/`setInterval`, `0` `JSON.parse`).
 */
import { spawn } from "node:child_process"
import { randomBytes } from "node:crypto"
import os from "node:os"
import { Duration, Effect, type FileSystem, Option, type Path, Ref, Schema } from "effect"
import type { ActionScopeKind } from "@openagentsinc/shared/action-catalog.ts"
import type { CutoffDecisionKind } from "@openagentsinc/shared/autonomous-substrate.ts"
import {
  isDeepSeekV41SurgeryFamily,
  type SurgeryJobSpec,
  type SurgeryScorecardDisplaySummary
} from "@openagentsinc/shared/behavioral-surgery.ts"
import {
  computeRsiExpectedLossMicros,
  computeRsiUsageStepCostMicros,
  evaluateRsiCanarySprt,
  evaluateRsiConfirmGate,
  formatRsiUsdCredits,
  type RsiBudgetGateDecision,
  type RsiFailureCode,
  type RsiInferenceUsageStep,
  type RsiLeverKind,
  type RsiLoopStatus,
  type RsiPromotionReceipt,
  type RsiRungVerdict,
  type RsiShiftUsageSummary,
  summarizeRsiUsageSteps
} from "@openagentsinc/shared/rsi-service.ts"
import {
  type ActionCallerContext,
  ActionInvokeError
} from "./ActionInvokeService.ts"
import {
  canonicalJsonString,
  type RsiScorerRunnerApi,
  type RsiSynthesizedCase,
  RsiSynthesizedCaseSchema,
  sha256Hex,
  type SynthesizedBenchmarkBundle
} from "./RsiBenchmarkSynthesizer.ts"
import { resolveHonestOptimizerForLever } from "./rsiDseInvariants.ts"
import {
  pickNumber,
  pickString,
  type StoredRsiLoopRecord
} from "./rsiLoopState.ts"
import {
  type RsiLlmPrincipalEngineApi,
  type RsiRefineryDeliveryResult
} from "./RsiLlmPrincipalEngine.ts"
import {
  type CompiledCandidateArtifactReceipt,
  type ReAnchorFitResult,
  validateDseCandidateInvariants
} from "./rsiReanchorFitter.ts"
import {
  type AppliedCandidateMutation,
  restoreWorkspaceSnapshot,
  type RsiCandidatePatchRecipe,
  type RsiLoraEscalationConfig,
  type WorkspaceTreeSnapshot
} from "./rsiShiftMutators.ts"
import {
  type BehavioralSurgeryMarketplaceServiceApi,
  buildDefaultCleanAttentionModules,
  type SurgeryForgeShiftReceipt,
  toSurgeryForgeShiftReceipt
} from "./BehavioralSurgeryMarketplaceService.ts"
import type { OaFleetRouter } from "./lib/oaFleetRouter.ts"
import type { SessionEventStoreApi } from "./SessionEventStore.ts"

const DEFAULT_GOLDEN_TIMEOUT_MS = 30_000
const DEFAULT_PROBE_COST_USD_MICROS = 5_000

const CaseArrayJsonSchema = Schema.fromJsonString(Schema.Array(RsiSynthesizedCaseSchema))
export const decodeCaseArrayOption = Schema.decodeUnknownOption(CaseArrayJsonSchema)

export type RsiShiftOutcomeKind =
  | "promoted"
  | "awaiting_forge_capacity"
  | "rolled_back_rung0"
  | "rolled_back_rung0_5"
  | "rolled_back_sprt_bailout"
  | "rolled_back_dev_plateau"
  | "rolled_back_surgery_gates"
  | "rolled_back_confirm_or_refinery"
  | "halted_budget_cutoff"
  | "rejected_boundary_or_forbidden"
  | "skipped_inactive"

export interface RsiShiftRunReport {
  readonly loopId: string
  readonly slug: string
  readonly fencingEpoch: number
  readonly outcome: RsiShiftOutcomeKind
  readonly shiftState: "awaiting_budget_topup" | RsiLoopStatus
  readonly promoted: boolean
  readonly claimId: string | null
  readonly lever: RsiLeverKind | null
  readonly optimizerId: string | null
  readonly failureCodeAutopsied: RsiFailureCode | null
  readonly firstBadSeq: number
  readonly cutoffDecision: CutoffDecisionKind
  readonly conserving85: boolean
  readonly scheduleCadenceMultiplier: 1 | 2
  readonly canaryPairsEvaluated: number
  readonly canaryTotalCases: number
  readonly sprtBailedOutEarly: boolean
  readonly confirmAbbaPairsEvaluated: number
  readonly debitedUsdMicros: number
  readonly debitedUsd: string
  readonly tokenUsage?: RsiShiftUsageSummary | undefined
  readonly compiledArtifact: CompiledCandidateArtifactReceipt | null
  readonly reanchorFit: ReAnchorFitResult | null
  readonly surgeryJobSpec: SurgeryJobSpec | null
  readonly surgeryForgeReceipt?: SurgeryForgeShiftReceipt | null | undefined
  readonly queuedHunterJobPath?: string | null | undefined
  readonly warmLoraBackendIds?: ReadonlyArray<string> | undefined
  readonly ablationPrunedPaths?: ReadonlyArray<string> | undefined
  readonly effectiveTouchedPaths?: ReadonlyArray<string> | undefined
  readonly confirmJudgeIsolated?: boolean | undefined
  readonly refineryDelivery?: RsiRefineryDeliveryResult | null | undefined
  readonly promotionReceipt: RsiPromotionReceipt | null
  readonly chatEventAppended: boolean
  readonly errorReason: string | null
}

const asRecord = (value: unknown): Readonly<Record<string, unknown>> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : {}

export const runGoldenShellCommand = (params: {
  readonly command: string
  readonly cwd?: string | undefined
  readonly timeoutMs: number
}): Effect.Effect<{ readonly exitCode: number; readonly timedOut: boolean }> =>
  Effect.callback<{ readonly exitCode: number }, never>((resume) => {
    let settled = false
    const child = spawn("/bin/sh", ["-c", params.command], {
      ...(params.cwd !== undefined ? { cwd: params.cwd } : {}),
      stdio: ["ignore", "ignore", "ignore"]
    })
    child.on("error", () => {
      if (settled) return
      settled = true
      resume(Effect.succeed({ exitCode: 127 }))
    })
    child.on("close", (code) => {
      if (settled) return
      settled = true
      resume(Effect.succeed({ exitCode: code ?? 1 }))
    })
    return Effect.sync(() => {
      if (!settled && !child.killed) {
        settled = true
        child.kill("SIGKILL")
      }
    })
  }).pipe(
    Effect.timeoutOption(Duration.millis(Math.max(100, params.timeoutMs))),
    Effect.map((opt) =>
      Option.isSome(opt)
        ? { exitCode: opt.value.exitCode, timedOut: false }
        : { exitCode: 124, timedOut: true }
    )
  )

const runShellCaptureCommand = (params: {
  readonly command: string
  readonly cwd?: string | undefined
  readonly timeoutMs: number
}): Effect.Effect<{ readonly exitCode: number; readonly output: string; readonly timedOut: boolean }> =>
  Effect.callback<{ readonly exitCode: number; readonly output: string }, never>((resume) => {
    let settled = false
    let captured = ""
    const appendChunk = (chunk: Uint8Array | string) => {
      if (captured.length >= 32_768) return
      const str = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8")
      captured += str.slice(0, 32_768 - captured.length)
    }
    const child = spawn("/bin/sh", ["-c", params.command], {
      ...(params.cwd !== undefined ? { cwd: params.cwd } : {}),
      stdio: ["ignore", "pipe", "pipe"]
    })
    child.stdout?.on("data", appendChunk)
    child.stderr?.on("data", appendChunk)
    child.on("error", () => {
      if (settled) return
      settled = true
      resume(Effect.succeed({ exitCode: 127, output: captured }))
    })
    child.on("close", (code) => {
      if (settled) return
      settled = true
      resume(Effect.succeed({ exitCode: code ?? 1, output: captured }))
    })
    return Effect.sync(() => {
      if (!settled && !child.killed) {
        settled = true
        child.kill("SIGKILL")
      }
    })
  }).pipe(
    Effect.timeoutOption(Duration.millis(Math.max(100, params.timeoutMs))),
    Effect.map((opt) =>
      Option.isSome(opt)
        ? { exitCode: opt.value.exitCode, output: opt.value.output, timedOut: false }
        : { exitCode: 124, output: "", timedOut: true }
    )
  )

const copyWorkspaceToIsolatedJudgeDir = (
  fs: FileSystem.FileSystem,
  pathSvc: Path.Path,
  srcDir: string,
  dstDir: string
): Effect.Effect<void> =>
  Effect.gen(function* () {
    yield* fs.makeDirectory(dstDir, { recursive: true }).pipe(Effect.ignore)
    const names = yield* fs.readDirectory(srcDir).pipe(Effect.orElseSucceed(() => [] as string[]))
    for (const name of names) {
      if (name === ".git" || name === "node_modules" || name === ".shots") continue
      const srcChild = pathSvc.join(srcDir, name)
      const dstChild = pathSvc.join(dstDir, name)
      const statOpt = yield* fs.stat(srcChild).pipe(Effect.option)
      if (Option.isNone(statOpt)) continue
      if (statOpt.value.type === "Directory") {
        yield* copyWorkspaceToIsolatedJudgeDir(fs, pathSvc, srcChild, dstChild)
      } else if (statOpt.value.type === "File") {
        const bytesOpt = yield* fs.readFile(srcChild).pipe(Effect.option)
        if (Option.isSome(bytesOpt)) {
          yield* fs.writeFile(dstChild, bytesOpt.value).pipe(Effect.ignore)
        }
      }
    }
  })

const remapSnapshotToDirectory = (
  pathSvc: Path.Path,
  snap: WorkspaceTreeSnapshot | null,
  targetDir: string
): WorkspaceTreeSnapshot | null => {
  if (!snap) return null
  return {
    workspaceDir: targetDir,
    entries: snap.entries.map((entry) => ({
      ...entry,
      absPath: pathSvc.join(targetDir, entry.relPath)
    }))
  }
}

export const parseInlineCandidateRecipes = (
  raw: unknown
): ReadonlyArray<RsiCandidatePatchRecipe> | undefined => {
  if (!Array.isArray(raw)) return undefined
  const out: Array<RsiCandidatePatchRecipe> = []
  for (let i = 0; i < raw.length; i += 1) {
    const r = asRecord(raw[i])
    const targetRelPath = pickString(r, "target_rel_path", "targetRelPath")
    const leverRaw = pickString(r, "lever") as RsiLeverKind | undefined
    if (!targetRelPath || !leverRaw) continue
    const nextContent =
      typeof r["next_content"] === "string"
        ? r["next_content"]
        : typeof r["nextContent"] === "string"
          ? r["nextContent"]
          : undefined
    const attemptedRead = pickString(
      r,
      "attempted_workspace_read_path",
      "attemptedWorkspaceReadPath"
    )
    const attemptedReadId = pickString(
      r,
      "attempted_workspace_read_file_id",
      "attemptedWorkspaceReadFileId"
    )
    const estCost = pickNumber(
      r,
      "estimated_proposer_cost_usd_micros",
      "estimatedProposerCostUsdMicros"
    )
    const effGain = pickNumber(r, "efficiency_gain_bps", "efficiencyGainBps")
    const mutants = pickNumber(r, "authority_mutants_survived", "authorityMutantsSurvived")
    const optOverride = pickString(r, "optimizer_label_override", "optimizerLabelOverride")
    const sigKey = pickString(r, "signature_key", "signatureKey")
    out.push({
      id: pickString(r, "id") ?? `inline_recipe_${i + 1}`,
      lever: leverRaw,
      hypothesisSummary:
        pickString(r, "hypothesis_summary", "hypothesisSummary") ??
        `Candidate patch ${i + 1} on ${targetRelPath}`,
      ...(sigKey !== undefined ? { signatureKey: sigKey } : {}),
      targetRelPath,
      ...(nextContent !== undefined ? { nextContent } : {}),
      ...(attemptedRead !== undefined ? { attemptedWorkspaceReadPath: attemptedRead } : {}),
      ...(attemptedReadId !== undefined ? { attemptedWorkspaceReadFileId: attemptedReadId } : {}),
      ...(estCost !== undefined ? { estimatedProposerCostUsdMicros: estCost } : {}),
      ...(effGain !== undefined ? { efficiencyGainBps: effGain } : {}),
      ...(mutants !== undefined ? { authorityMutantsSurvived: mutants } : {}),
      ...(optOverride !== undefined ? { optimizerLabelOverride: optOverride } : {})
    })
  }
  return out.length > 0 ? out : undefined
}

export const appendPromotionChatTurnEffect = (params: {
  readonly sessionEvents: SessionEventStoreApi | undefined
  readonly rec: StoredRsiLoopRecord
  readonly conversationId: string
  readonly receipt: RsiPromotionReceipt
  readonly hypothesisSummary: string
  readonly workspaceDir: string | undefined
  readonly surgeryScorecard?: SurgeryScorecardDisplaySummary | null | undefined
  readonly tokenUsage?: RsiShiftUsageSummary | undefined
}): Effect.Effect<boolean> => {
  if (!params.sessionEvents) return Effect.succeed(false)
  const {
    sessionEvents,
    rec,
    conversationId,
    receipt,
    hypothesisSummary,
    workspaceDir,
    surgeryScorecard,
    tokenUsage
  } = params
  const accountId = rec.spec.ownerAccountId
  const turnId = `turn_rsi_promo_${receipt.promotionId}`
  const toolOutputJson = canonicalJsonString({
    _card: "rsi_promotion",
    ...receipt,
    title: rec.spec.title,
    slug: rec.spec.slug,
    unitLabel: rec.spec.benchmark.unitLabel,
    hypothesisSummary,
    tagPeriodSpendMicros: rec.periodSpendUsdMicros,
    monthlyCapUsdMicros: rec.spec.budget.monthlyCapUsdMicros,
    promotionsCount: rec.totalPromotions,
    totalRunsCount: rec.totalExperiments,
    lessonsCount: rec.lessonsCount,
    ...(surgeryScorecard ? { surgeryScorecard } : {}),
    ...(tokenUsage ? { tokenUsage } : {})
  })
  const summaryLine = `Promoted ${receipt.claimId} (${hypothesisSummary}) — Confirm McNemar p = ${receipt.pMcNemarOneSided.toFixed(4)}, marginal spend ${formatRsiUsdCredits(receipt.spentUsdMicros)}.`

  return Effect.gen(function* () {
    yield* sessionEvents.ensureConversation(accountId, conversationId, {
      title: rec.spec.title,
      ...(rec.spec.teamId ? { teamId: rec.spec.teamId } : {}),
      projectId: rec.spec.projectId,
      ...(workspaceDir ? { workspace: workspaceDir } : {})
    })
    yield* sessionEvents.appendEvent(accountId, {
      conversation: conversationId,
      turn: turnId,
      compute: "cloud",
      model: "openagents-rsi-refinery",
      sourceDevice: "cloud",
      workspace: workspaceDir ?? "",
      event: { kind: "started", stopReason: "rsi_autonomous_shift" }
    })
    yield* sessionEvents.appendEvent(accountId, {
      conversation: conversationId,
      turn: turnId,
      compute: "cloud",
      model: "openagents-rsi-refinery",
      sourceDevice: "cloud",
      workspace: workspaceDir ?? "",
      event: {
        kind: "tool_result",
        toolId: `tool_${receipt.promotionId}`,
        toolName: "openagents.rsi.promote_or_rollback",
        toolArgs: rec.spec.slug,
        text: toolOutputJson,
        failed: false,
        stopReason: "0"
      }
    })
    yield* sessionEvents.appendEvent(accountId, {
      conversation: conversationId,
      turn: turnId,
      compute: "cloud",
      model: "openagents-rsi-refinery",
      sourceDevice: "cloud",
      workspace: workspaceDir ?? "",
      event: { kind: "text_delta", text: summaryLine }
    })
    yield* sessionEvents.appendEvent(accountId, {
      conversation: conversationId,
      turn: turnId,
      compute: "cloud",
      model: "openagents-rsi-refinery",
      sourceDevice: "cloud",
      workspace: workspaceDir ?? "",
      event: { kind: "completed", stopReason: "finished" }
    })
    return true
  }).pipe(Effect.orElseSucceed(() => false))
}

export const appendCutoffChatTurnOnceEffect = (params: {
  readonly sessionEvents: SessionEventStoreApi | undefined
  readonly emittedCutoffTurnKeysRef: Ref.Ref<ReadonlySet<string>>
  readonly rec: StoredRsiLoopRecord
  readonly conversationId: string
  readonly cutoffDecision: CutoffDecisionKind
  readonly spentUsdMicros: number
}): Effect.Effect<boolean> =>
  Effect.gen(function* () {
    if (!params.sessionEvents) return false
    const dedupKey = `${params.rec.spec.loopId}:${params.cutoffDecision}:${params.spentUsdMicros}`
    const alreadySent = (yield* Ref.get(params.emittedCutoffTurnKeysRef)).has(dedupKey)
    if (alreadySent) return false
    yield* Ref.update(params.emittedCutoffTurnKeysRef, (prev) => {
      const next = new Set(prev)
      next.add(dedupKey)
      return next
    })

    const accountId = params.rec.spec.ownerAccountId
    const turnId = `turn_rsi_cutoff_${params.rec.spec.loopId}_${params.rec.spec.revision}`
    const payloadJson = canonicalJsonString({
      _card: "rsi_cutoff",
      loopId: params.rec.spec.loopId,
      status: "paused_cutoff",
      reason: "cutoff_tripped",
      reasonKind: params.cutoffDecision,
      monthlyCapUsdMicros: params.rec.spec.budget.monthlyCapUsdMicros,
      spentUsdMicros: params.spentUsdMicros,
      totalGainsSummary: `RSI loop paused safely (${params.cutoffDecision}) at ${formatRsiUsdCredits(params.spentUsdMicros)} spend; top up credits or raise monthly cap to resume.`
    })
    return yield* Effect.gen(function* () {
      yield* params.sessionEvents!.ensureConversation(accountId, params.conversationId, {
        title: params.rec.spec.title,
        projectId: params.rec.spec.projectId
      })
      yield* params.sessionEvents!.appendEvent(accountId, {
        conversation: params.conversationId,
        turn: turnId,
        compute: "cloud",
        model: "openagents-rsi-guard",
        sourceDevice: "cloud",
        workspace: "",
        event: { kind: "started", stopReason: "rsi_budget_cutoff" }
      })
      yield* params.sessionEvents!.appendEvent(accountId, {
        conversation: params.conversationId,
        turn: turnId,
        compute: "cloud",
        model: "openagents-rsi-guard",
        sourceDevice: "cloud",
        workspace: "",
        event: {
          kind: "tool_result",
          toolId: `tool_cutoff_${params.rec.spec.revision}`,
          toolName: "openagents.rsi.status",
          toolArgs: params.rec.spec.slug,
          text: payloadJson,
          failed: false,
          stopReason: "0"
        }
      })
      yield* params.sessionEvents!.appendEvent(accountId, {
        conversation: params.conversationId,
        turn: turnId,
        compute: "cloud",
        model: "openagents-rsi-guard",
        sourceDevice: "cloud",
        workspace: "",
        event: { kind: "completed", stopReason: "finished" }
      })
      return true
    }).pipe(Effect.orElseSucceed(() => false))
  })

export interface ExecuteStages4And5Input {
  readonly scope: ActionScopeKind
  readonly scopeId: string
  readonly fencingEpoch: number
  readonly rec: StoredRsiLoopRecord
  readonly bundle: SynthesizedBenchmarkBundle
  readonly claimId: string
  readonly applied: AppliedCandidateMutation
  readonly compiledArtifact: CompiledCandidateArtifactReceipt
  readonly budgetGate: RsiBudgetGateDecision
  readonly autopsy: { readonly failureCode: RsiFailureCode; readonly firstBadSeq: number }
  readonly devCases: ReadonlyArray<RsiSynthesizedCase>
  readonly devSplitSha256: string
  readonly workspaceDir: string | undefined
  readonly goldenGateCmd: string | undefined
  readonly effectiveConversationId: string | null
  readonly suppressAutoChatTurn?: boolean | undefined
  readonly ownerCaller: ActionCallerContext
  readonly proposerCaller: ActionCallerContext
  readonly judgeCaller: ActionCallerContext
  readonly fs: FileSystem.FileSystem
  readonly pathSvc: Path.Path
  readonly scorerRunner: RsiScorerRunnerApi
  readonly buildConfirmScorerRunner?:
    | ((confirmCases: ReadonlyArray<RsiSynthesizedCase>) => RsiScorerRunnerApi)
    | undefined
  readonly llmPrincipalEngine?: RsiLlmPrincipalEngineApi | undefined
  readonly explicitRefineryReviewerModel?: string | undefined
  readonly githubRepo?: string | undefined
  readonly sessionEvents: SessionEventStoreApi | undefined
  readonly surgeryMarketplace?: BehavioralSurgeryMarketplaceServiceApi | undefined
  readonly fleetRouter?: OaFleetRouter | undefined
  readonly loraEscalation?: RsiLoraEscalationConfig | undefined
  readonly callAction: (
    caller: ActionCallerContext,
    scope: ActionScopeKind,
    scopeId: string,
    action: string,
    input: Readonly<Record<string, unknown>>
  ) => Effect.Effect<Readonly<Record<string, unknown>>, ActionInvokeError>
}

export const executeShiftStages4And5Effect = (
  ctx: ExecuteStages4And5Input
): Effect.Effect<RsiShiftRunReport, ActionInvokeError> =>
  Effect.gen(function* () {
    const {
      scope,
      scopeId,
      fencingEpoch,
      rec,
      bundle,
      claimId,
      applied,
      compiledArtifact,
      budgetGate,
      autopsy,
      devCases,
      devSplitSha256,
      workspaceDir,
      goldenGateCmd,
      effectiveConversationId,
      ownerCaller,
      proposerCaller,
      judgeCaller,
      fs,
      pathSvc,
      scorerRunner,
      sessionEvents,
      surgeryMarketplace,
      loraEscalation,
      callAction
    } = ctx

    let shiftDebitedMicros = 0
    const collectedUsageSteps: Array<RsiInferenceUsageStep> = [
      ...(applied.usageSteps ?? [])
    ]
    const currentTokenUsage = (): RsiShiftUsageSummary =>
      summarizeRsiUsageSteps(collectedUsageSteps)
    const trialTimeoutMs = Math.min(60_000, Math.max(500, bundle.scorerSpec.timeoutSeconds * 1_000))

    // -------------------------------------------------------------------------
    // L-F Sovereign LoRA Auto-Forge Pre-Stage: NIP-MKT (3192) -> NIP-CJ (26920) -> Checker NIP-EVAL (3189) Gate 1-6
    // -------------------------------------------------------------------------
    let activeSurgeryJobId: string | null = null
    if (applied.surgeryJobSpec !== null && surgeryMarketplace !== undefined) {
      const jobSpecForClaim: SurgeryJobSpec = {
        ...applied.surgeryJobSpec,
        job_id: `surg_${rec.spec.slug}_${claimId}`
      }
      const hasExplicitForgeArtifact =
        loraEscalation?.adapterBytes !== undefined ||
        (loraEscalation?.moduleTargets !== undefined && loraEscalation.moduleTargets.length > 0)

      if (!hasExplicitForgeArtifact) {
        const posted = yield* surgeryMarketplace
          .postOrder({
            spec: jobSpecForClaim,
            ownerAccountId: rec.spec.ownerAccountId
          })
          .pipe(
            Effect.mapError(
              (err) =>
                new ActionInvokeError({ status: err.status, code: err.code, message: err.message })
            )
          )
        const preferredProfiles = isDeepSeekV41SurgeryFamily(jobSpecForClaim.model_family)
          ? ["tpu7x-4t-dq4a-deepseek-surgery", "tpu-v6e8-dq4a-deepseek-flex"]
          : ["tpu7x-1t-sarah-surgery", "tpu7x-1t-uc1b-surgery", "tpu7x-1t-ue5a-surgery"]
        const queueDir = pathSvc.join(
          workspaceDir ?? "/tmp/openagents-rsi-hunter",
          ".openagents",
          "rsi",
          "capacity-hunter-queue"
        )
        const queuedHunterJobPath = pathSvc.join(queueDir, `${posted.jobId}.json`)
        const queuedHunterPayload = canonicalJsonString({
          jobId: posted.jobId,
          loopId: rec.spec.loopId,
          title: `${rec.spec.title} (${jobSpecForClaim.model_family} L-F Surgical LoRA)`,
          preferredProfiles,
          maxRunSeconds: 10_800,
          extraEnv: {
            OA_SURGERY_JOB_ID: posted.jobId,
            OA_SURGERY_MODEL_FAMILY: jobSpecForClaim.model_family,
            OA_SURGERY_BASE_MODEL_SHA256: jobSpecForClaim.base_model_sha256,
            OA_SURGERY_OBJECTIVE_PROFILE: jobSpecForClaim.objective_profile,
            OA_SURGERY_VAR_KEEP: String(jobSpecForClaim.var_keep),
            OA_SURGERY_MAX_RANK: String(jobSpecForClaim.max_rank)
          }
        })
        yield* fs
          .makeDirectory(queueDir, { recursive: true })
          .pipe(Effect.flatMap(() => fs.writeFileString(queuedHunterJobPath, queuedHunterPayload)))
          .pipe(Effect.ignore)
        yield* restoreWorkspaceSnapshot(fs, pathSvc, applied.championSnapshot).pipe(Effect.ignore)
        rec.activeExperimentId = null
        rec.activeRung = null

        return {
          loopId: rec.spec.loopId,
          slug: rec.spec.slug,
          fencingEpoch,
          outcome: "awaiting_forge_capacity",
          shiftState: rec.spec.status,
          promoted: false,
          claimId,
          lever: applied.lever,
          optimizerId: applied.optimizerId,
          failureCodeAutopsied: autopsy.failureCode,
          firstBadSeq: autopsy.firstBadSeq,
          cutoffDecision: budgetGate.cutoff,
          conserving85: budgetGate.conserving85,
          scheduleCadenceMultiplier: budgetGate.scheduleCadenceMultiplier,
          canaryPairsEvaluated: 0,
          canaryTotalCases: bundle.splits.canaryCaseIds.length,
          sprtBailedOutEarly: false,
          confirmAbbaPairsEvaluated: 0,
          debitedUsdMicros: shiftDebitedMicros,
          debitedUsd: formatRsiUsdCredits(shiftDebitedMicros),
          tokenUsage: currentTokenUsage(),
          compiledArtifact,
          reanchorFit: applied.reanchorFit,
          surgeryJobSpec: jobSpecForClaim,
          surgeryForgeReceipt: toSurgeryForgeShiftReceipt(posted),
          queuedHunterJobPath,
          promotionReceipt: null,
          chatEventAppended: false,
          errorReason: null
        }
      }

      const forgePreStage = yield* Effect.gen(function* () {
        const posted = yield* surgeryMarketplace.postOrder({
          spec: jobSpecForClaim,
          ownerAccountId: rec.spec.ownerAccountId
        })
        const hardwareClass = isDeepSeekV41SurgeryFamily(jobSpecForClaim.model_family)
          ? "tpu7x-standard-4t"
          : "tpu-v6e-8"
        yield* surgeryMarketplace.registerPylonBeacon({
          pylonId: "pylon_rsi_lora_auto_01",
          hardwareClass
        })
        yield* surgeryMarketplace.deliverAdapter({
          jobId: posted.jobId,
          pylonId: "pylon_rsi_lora_auto_01",
          format: loraEscalation?.format ?? "gguf_lora_v3",
          ...(loraEscalation?.adapterBytes !== undefined
            ? { adapterBytes: loraEscalation.adapterBytes }
            : {}),
          moduleTargets:
            loraEscalation?.moduleTargets ??
            buildDefaultCleanAttentionModules(
              applied.surgeryJobSpec!.max_rank,
              8,
              jobSpecForClaim.model_family
            ),
          ...(loraEscalation?.targetAllowlistOverride !== undefined
            ? { targetAllowlistOverride: loraEscalation.targetAllowlistOverride }
            : {}),
          exposureLedgerClean: loraEscalation?.exposureLedgerClean ?? true
        })
        return yield* surgeryMarketplace.verifyDeliveryWithChecker({
          jobId: posted.jobId,
          ...(loraEscalation?.checkerScorecardOverrides !== undefined
            ? { scorecard: loraEscalation.checkerScorecardOverrides }
            : {})
        })
      }).pipe(
        Effect.mapError(
          (err) => new ActionInvokeError({ status: err.status, code: err.code, message: err.message })
        )
      )

      activeSurgeryJobId = forgePreStage.job.jobId
      if (!forgePreStage.report.admittedByGate1To6) {
        const refundedJob = yield* surgeryMarketplace
          .settleAndPublish({
            jobId: activeSurgeryJobId,
            rsiConfirmPassed: false
          })
          .pipe(
            Effect.mapError(
              (err) =>
                new ActionInvokeError({ status: err.status, code: err.code, message: err.message })
            )
          )
        const forgeReceipt = toSurgeryForgeShiftReceipt(refundedJob)
        yield* restoreWorkspaceSnapshot(fs, pathSvc, applied.championSnapshot).pipe(Effect.ignore)

        const gateFailCostMicros = applied.proposerCostUsdMicros
        yield* callAction(proposerCaller, scope, scopeId, "openagents.rsi.evaluate_rung", {
          loop_id: rec.spec.loopId,
          claim_id: claimId,
          rung: "rung0",
          passed: false,
          golden_regressed: false,
          harness_errors: 0,
          touched_paths: applied.touchedPaths,
          spent_usd_micros: gateFailCostMicros
        })
        shiftDebitedMicros += gateFailCostMicros

        const failReasonStr = forgeReceipt.rejectionReasons.join("; ") || "surgery_gates_failed"
        yield* callAction(ownerCaller, scope, scopeId, "openagents.rsi.promote_or_rollback", {
          loop_id: rec.spec.loopId,
          claim_id: claimId,
          force_rollback: true,
          surgery_gates_1_to_7_passed: false,
          first_bad_seq: 1,
          failure_code: "F2_BLIND_MUTATION",
          reason: `Surgical LoRA rejected by Checker NIP-EVAL 3189 (${failReasonStr}); settled 0 and rolled back.`
        })
        return {
          loopId: rec.spec.loopId,
          slug: rec.spec.slug,
          fencingEpoch,
          outcome: "rolled_back_surgery_gates",
          shiftState: rec.spec.status,
          promoted: false,
          claimId,
          lever: applied.lever,
          optimizerId: applied.optimizerId,
          failureCodeAutopsied: "F2_BLIND_MUTATION",
          firstBadSeq: 1,
          cutoffDecision: budgetGate.cutoff,
          conserving85: budgetGate.conserving85,
          scheduleCadenceMultiplier: budgetGate.scheduleCadenceMultiplier,
          canaryPairsEvaluated: 0,
          canaryTotalCases: bundle.splits.canaryCaseIds.length,
          sprtBailedOutEarly: false,
          confirmAbbaPairsEvaluated: 0,
          debitedUsdMicros: shiftDebitedMicros,
          debitedUsd: formatRsiUsdCredits(shiftDebitedMicros),
          tokenUsage: currentTokenUsage(),
          compiledArtifact,
          reanchorFit: applied.reanchorFit,
          surgeryJobSpec: applied.surgeryJobSpec,
          surgeryForgeReceipt: forgeReceipt,
          promotionReceipt: null,
          chatEventAppended: false,
          errorReason: failReasonStr
        }
      }
    }

    const settlePendingSurgeryAsRefunded = (): Effect.Effect<
      SurgeryForgeShiftReceipt | null,
      ActionInvokeError
    > =>
      activeSurgeryJobId !== null && surgeryMarketplace !== undefined
        ? surgeryMarketplace
            .settleAndPublish({ jobId: activeSurgeryJobId, rsiConfirmPassed: false })
            .pipe(
              Effect.map(toSurgeryForgeShiftReceipt),
              Effect.mapError(
                (err) =>
                  new ActionInvokeError({
                    status: err.status,
                    code: err.code,
                    message: err.message
                  })
              )
            )
        : Effect.succeed(null)

    const runSingleArmProbe = (
      arm: "champion" | "candidate",
      caseIds: ReadonlyArray<string>,
      trialIndex: number,
      runnerOverride?: RsiScorerRunnerApi | undefined
    ) =>
      Effect.gen(function* () {
        const snap = arm === "champion" ? applied.championSnapshot : applied.candidateSnapshot
        yield* restoreWorkspaceSnapshot(fs, pathSvc, snap).pipe(
          Effect.mapError(
            (e) => new ActionInvokeError({ status: 500, code: e.code, message: e.message })
          )
        )
        const activeRunner = runnerOverride ?? scorerRunner
        const res = yield* activeRunner
          .runProbe({
            benchmarkId: bundle.benchmarkId,
            slug: bundle.slug,
            probeMode: "baseline_trial",
            trialIndex,
            scorerSpec: bundle.scorerSpec,
            caseIds,
            timeoutMs: trialTimeoutMs,
            cwd: workspaceDir
          })
          .pipe(
            Effect.mapError(
              (err) =>
                new ActionInvokeError({ status: err.status, code: err.code, message: err.message })
            )
          )
        if (res.usageSteps) {
          collectedUsageSteps.push(...res.usageSteps)
        }
        return res
      })

    // -------------------------------------------------------------------------
    // Rung 0: Deterministic Golden Gate Preflight
    // -------------------------------------------------------------------------
    yield* restoreWorkspaceSnapshot(fs, pathSvc, applied.candidateSnapshot).pipe(
      Effect.mapError(
        (e) => new ActionInvokeError({ status: 500, code: e.code, message: e.message })
      )
    )
    let rung0GoldenRegressed = false
    let rung0HarnessErrors = 0
    if (goldenGateCmd && goldenGateCmd.trim().length > 0) {
      const goldenShell = yield* runGoldenShellCommand({
        command: goldenGateCmd,
        cwd: workspaceDir,
        timeoutMs: DEFAULT_GOLDEN_TIMEOUT_MS
      })
      if (goldenShell.exitCode !== 0) {
        rung0GoldenRegressed = true
      }
    }

    const preflightCaseId =
      bundle.splits.canaryCaseIds[0] ?? devCases[0]?.caseId ?? "preflight_case"
    if (!rung0GoldenRegressed) {
      const preflightProbe = yield* scorerRunner
        .runProbe({
          benchmarkId: bundle.benchmarkId,
          slug: bundle.slug,
          probeMode: "baseline_trial",
          trialIndex: 0,
          scorerSpec: bundle.scorerSpec,
          caseIds: [preflightCaseId],
          timeoutMs: trialTimeoutMs,
          cwd: workspaceDir
        })
        .pipe(Effect.option)
      if (Option.isNone(preflightProbe)) {
        rung0HarnessErrors = 1
      } else {
        if (preflightProbe.value.goldenRegressed) rung0GoldenRegressed = true
        rung0HarnessErrors = preflightProbe.value.harnessErrors
        if (preflightProbe.value.usageSteps) {
          collectedUsageSteps.push(...preflightProbe.value.usageSteps)
        }
      }
    }

    const preflightProbeCost =
      !rung0GoldenRegressed && rung0HarnessErrors === 0 ? DEFAULT_PROBE_COST_USD_MICROS : DEFAULT_PROBE_COST_USD_MICROS
    void preflightProbeCost
    const rung0CostMicros = applied.proposerCostUsdMicros + DEFAULT_PROBE_COST_USD_MICROS
    const rung0Res = yield* callAction(
      proposerCaller,
      scope,
      scopeId,
      "openagents.rsi.evaluate_rung",
      {
        loop_id: rec.spec.loopId,
        claim_id: claimId,
        rung: "rung0",
        passed: !rung0GoldenRegressed && rung0HarnessErrors === 0,
        golden_regressed: rung0GoldenRegressed,
        harness_errors: rung0HarnessErrors,
        touched_paths: applied.touchedPaths,
        spent_usd_micros: rung0CostMicros
      }
    )
    shiftDebitedMicros += rung0CostMicros
    const rung0Verdict = asRecord(rung0Res["verdict"]) as unknown as RsiRungVerdict

    if (!rung0Verdict.passed) {
      const refundedSurgery = yield* settlePendingSurgeryAsRefunded()
      yield* restoreWorkspaceSnapshot(fs, pathSvc, applied.championSnapshot).pipe(Effect.ignore)
      yield* callAction(ownerCaller, scope, scopeId, "openagents.rsi.promote_or_rollback", {
        loop_id: rec.spec.loopId,
        claim_id: claimId,
        force_rollback: true,
        golden_regressed: rung0GoldenRegressed,
        first_bad_seq: 0,
        failure_code: "F2_BLIND_MUTATION",
        reason: "Rung 0 golden gate preflight failed; workspace cleanly rolled back."
      })
      return {
        loopId: rec.spec.loopId,
        slug: rec.spec.slug,
        fencingEpoch,
        outcome: "rolled_back_rung0",
        shiftState: rec.spec.status,
        promoted: false,
        claimId,
        lever: applied.lever,
        optimizerId: applied.optimizerId,
        failureCodeAutopsied: "F2_BLIND_MUTATION",
        firstBadSeq: 0,
        cutoffDecision: budgetGate.cutoff,
        conserving85: budgetGate.conserving85,
        scheduleCadenceMultiplier: budgetGate.scheduleCadenceMultiplier,
        canaryPairsEvaluated: 0,
        canaryTotalCases: bundle.splits.canaryCaseIds.length,
        sprtBailedOutEarly: false,
        confirmAbbaPairsEvaluated: 0,
        debitedUsdMicros: shiftDebitedMicros,
        debitedUsd: formatRsiUsdCredits(shiftDebitedMicros),
        tokenUsage: currentTokenUsage(),
        compiledArtifact,
        reanchorFit: applied.reanchorFit,
        surgeryJobSpec: applied.surgeryJobSpec,
        surgeryForgeReceipt: refundedSurgery,
        promotionReceipt: null,
        chatEventAppended: false,
        errorReason: "golden_regressed"
      }
    }

    // -------------------------------------------------------------------------
    // Rung 0.5: Domain Fast Screen (`coax mutate` on `.coax` + `SimpleChronologicalSearchHarness` floor)
    // -------------------------------------------------------------------------
    const touchedCoaxPaths = applied.touchedPaths.filter((p) => p.toLowerCase().endsWith(".coax"))
    const touchesMemorySurface =
      (applied.lever === "L-A_prompt_context" || applied.lever === "L-D_operator_policy") &&
      applied.touchedPaths.some((p) =>
        /(?:memory|retriev|recall|chronological|search[-_]?policy)/i.test(p)
      )
    let observedMutantsSurvived = applied.authorityMutantsSurvived
    let retrievalBeatsSimpleSearch = true
    let fastScreenCostMicros = 0

    if (touchedCoaxPaths.length > 0 && workspaceDir) {
      const candidateCoaxBins = [
        pathSvc.join(workspaceDir, "vendor/coax/coax/bin/coax"),
        pathSvc.resolve("vendor/coax/coax/bin/coax"),
        pathSvc.resolve("../..", "vendor/coax/coax/bin/coax")
      ]
      let resolvedCoaxBin: string | null = null
      for (const candidateBin of candidateCoaxBins) {
        const binExists = yield* fs.exists(candidateBin).pipe(Effect.orElseSucceed(() => false))
        if (binExists) {
          resolvedCoaxBin = candidateBin
          break
        }
      }
      if (resolvedCoaxBin !== null) {
        for (const relCoax of touchedCoaxPaths) {
          const mutCmd = `${JSON.stringify(resolvedCoaxBin)} test ${JSON.stringify(relCoax)} && ${JSON.stringify(resolvedCoaxBin)} mutate ${JSON.stringify(relCoax)} --root-only`
          const mutRes = yield* runShellCaptureCommand({
            command: mutCmd,
            cwd: workspaceDir,
            timeoutMs: 60_000
          })
          const survMatch = /(\d+)\s+survived/i.exec(mutRes.output)
          if (survMatch?.[1]) {
            observedMutantsSurvived = Math.max(
              observedMutantsSurvived,
              Number.parseInt(survMatch[1], 10)
            )
          } else if (mutRes.exitCode !== 0 && observedMutantsSurvived === 0) {
            observedMutantsSurvived = 1
          }
        }
      }
    }

    if (touchesMemorySurface && devCases.length > 0) {
      const fastScreenCaseIds = devCases
        .slice(0, Math.min(4, devCases.length))
        .map((c) => c.caseId)
      const baseScreen = yield* runSingleArmProbe("champion", fastScreenCaseIds, 0)
      const candScreen = yield* runSingleArmProbe("candidate", fastScreenCaseIds, 0)
      fastScreenCostMicros +=
        (baseScreen.costUsdMicros ?? DEFAULT_PROBE_COST_USD_MICROS) +
        (candScreen.costUsdMicros ?? DEFAULT_PROBE_COST_USD_MICROS)
      const floorRegressed =
        rec.spec.benchmark.direction === "minimize"
          ? candScreen.scoreBps > baseScreen.scoreBps
          : candScreen.scoreBps < baseScreen.scoreBps
      if (floorRegressed || candScreen.goldenRegressed || candScreen.harnessErrors > 0) {
        retrievalBeatsSimpleSearch = false
      }
    }

    if (
      touchedCoaxPaths.length > 0 ||
      applied.lever === "L-E_exact_authority_core" ||
      touchesMemorySurface ||
      observedMutantsSurvived > 0
    ) {
      const rung05Res = yield* callAction(
        proposerCaller,
        scope,
        scopeId,
        "openagents.rsi.evaluate_rung",
        {
          loop_id: rec.spec.loopId,
          claim_id: claimId,
          rung: "rung0_5",
          passed: observedMutantsSurvived === 0 && retrievalBeatsSimpleSearch,
          authority_mutants_survived: observedMutantsSurvived,
          retrieval_beats_simple_search: retrievalBeatsSimpleSearch,
          touched_paths: applied.touchedPaths,
          spent_usd_micros: fastScreenCostMicros
        }
      )
      shiftDebitedMicros += fastScreenCostMicros
      const rung05Verdict = asRecord(rung05Res["verdict"]) as unknown as RsiRungVerdict
      if (!rung05Verdict.passed) {
        const refundedSurgery = yield* settlePendingSurgeryAsRefunded()
        yield* restoreWorkspaceSnapshot(fs, pathSvc, applied.championSnapshot).pipe(Effect.ignore)
        const fastFailReason =
          observedMutantsSurvived > 0
            ? "authority_mutants_survived"
            : "memory_below_simple_search_floor"
        const fastFailCode: RsiFailureCode =
          observedMutantsSurvived > 0 ? "F3_EXACT_CALC_CFG" : "F5_EPOCH_MEMORY_LOSS"
        yield* callAction(ownerCaller, scope, scopeId, "openagents.rsi.promote_or_rollback", {
          loop_id: rec.spec.loopId,
          claim_id: claimId,
          force_rollback: true,
          authority_mutants_survived: observedMutantsSurvived,
          touched_memory: touchesMemorySurface,
          retrieval_beats_simple_search: retrievalBeatsSimpleSearch,
          first_bad_seq: 0,
          failure_code: fastFailCode,
          reason: `Rung 0.5 fast screen failed (${fastFailReason}); workspace cleanly rolled back before Canary spend.`
        })
        return {
          loopId: rec.spec.loopId,
          slug: rec.spec.slug,
          fencingEpoch,
          outcome: "rolled_back_rung0_5",
          shiftState: rec.spec.status,
          promoted: false,
          claimId,
          lever: applied.lever,
          optimizerId: applied.optimizerId,
          failureCodeAutopsied: fastFailCode,
          firstBadSeq: 0,
          cutoffDecision: budgetGate.cutoff,
          conserving85: budgetGate.conserving85,
          scheduleCadenceMultiplier: budgetGate.scheduleCadenceMultiplier,
          canaryPairsEvaluated: 0,
          canaryTotalCases: bundle.splits.canaryCaseIds.length,
          sprtBailedOutEarly: false,
          confirmAbbaPairsEvaluated: 0,
          debitedUsdMicros: shiftDebitedMicros,
          debitedUsd: formatRsiUsdCredits(shiftDebitedMicros),
          tokenUsage: currentTokenUsage(),
          compiledArtifact,
          reanchorFit: applied.reanchorFit,
          surgeryJobSpec: applied.surgeryJobSpec,
          surgeryForgeReceipt: refundedSurgery,
          promotionReceipt: null,
          chatEventAppended: false,
          errorReason: fastFailReason
        }
      }
    }

    // -------------------------------------------------------------------------
    // Rung 1: Canary Split + Wald SPRT Early Futility Bailout
    // -------------------------------------------------------------------------
    const canaryIds =
      bundle.splits.canaryCaseIds.length > 0
        ? bundle.splits.canaryCaseIds
        : devCases.slice(0, Math.min(8, devCases.length)).map((c) => c.caseId)
    const pairedCanaryTrials: Array<{
      readonly caseId: string
      readonly base_bps: number
      readonly cand_bps: number
      readonly cost_usd_micros: number
    }> = []
    const cachedPairByCase = new Map<
      string,
      { readonly base_bps: number; readonly cand_bps: number; readonly cost_usd_micros: number }
    >()

    let canaryRescues = 0
    let canaryRegressions = 0
    let canaryGoldenRegressed = false
    let canaryHarnessErrors = 0
    let canarySpentMicros = 0
    let sprtBailedOutEarly = false
    let firstBadCanarySeq = 0

    for (let i = 0; i < canaryIds.length; i += 1) {
      const cid = canaryIds[i]!
      const baseRes = yield* runSingleArmProbe("champion", [cid], i)
      const candRes = yield* runSingleArmProbe("candidate", [cid], i)
      const pairCost =
        (baseRes.costUsdMicros ?? DEFAULT_PROBE_COST_USD_MICROS) +
        (candRes.costUsdMicros ?? DEFAULT_PROBE_COST_USD_MICROS)

      const pairEntry = {
        caseId: cid,
        base_bps: baseRes.scoreBps,
        cand_bps: candRes.scoreBps,
        cost_usd_micros: pairCost
      }
      pairedCanaryTrials.push(pairEntry)
      cachedPairByCase.set(cid, pairEntry)
      canarySpentMicros += pairCost

      if (candRes.goldenRegressed) canaryGoldenRegressed = true
      canaryHarnessErrors += candRes.harnessErrors

      const improved =
        rec.spec.benchmark.direction === "minimize"
          ? candRes.scoreBps < baseRes.scoreBps
          : candRes.scoreBps > baseRes.scoreBps
      const regressed =
        rec.spec.benchmark.direction === "minimize"
          ? candRes.scoreBps > baseRes.scoreBps
          : candRes.scoreBps < baseRes.scoreBps

      if (improved) canaryRescues += 1
      else if (regressed) {
        canaryRegressions += 1
        if (firstBadCanarySeq === 0) firstBadCanarySeq = i + 1
      }

      if (canaryGoldenRegressed || canaryHarnessErrors > 0) break

      const sprt = evaluateRsiCanarySprt({
        completedPairs: pairedCanaryTrials.length,
        rescuesN01: canaryRescues,
        regressionsN10: canaryRegressions,
        candidateSpendMicros: shiftDebitedMicros + canarySpentMicros,
        maxExperimentMicros: rec.spec.budget.maxExperimentUsdMicros
      })
      if (sprt.shouldAbort) {
        sprtBailedOutEarly = true
        break
      }
    }

    const rung1Res = yield* callAction(
      proposerCaller,
      scope,
      scopeId,
      "openagents.rsi.evaluate_rung",
      {
        loop_id: rec.spec.loopId,
        claim_id: claimId,
        rung: "rung1",
        paired_trials: pairedCanaryTrials,
        golden_regressed: canaryGoldenRegressed,
        harness_errors: canaryHarnessErrors,
        efficiency_gain_bps: applied.efficiencyGainBps
      }
    )
    const rung1Verdict = asRecord(rung1Res["verdict"]) as unknown as RsiRungVerdict
    shiftDebitedMicros += rung1Verdict.spentUsdMicros

    if (!rung1Verdict.passed || sprtBailedOutEarly) {
      const refundedSurgery = yield* settlePendingSurgeryAsRefunded()
      yield* restoreWorkspaceSnapshot(fs, pathSvc, applied.championSnapshot).pipe(Effect.ignore)
      const failCode = applied.failureCode ?? "F6_PREMATURE_FINISH"
      yield* callAction(ownerCaller, scope, scopeId, "openagents.rsi.promote_or_rollback", {
        loop_id: rec.spec.loopId,
        claim_id: claimId,
        force_rollback: true,
        golden_regressed: canaryGoldenRegressed,
        first_bad_seq: firstBadCanarySeq > 0 ? firstBadCanarySeq : 1,
        failure_code: failCode,
        reason: `Rung 1 Wald SPRT early bailout (${pairedCanaryTrials.length}/${canaryIds.length} canary pairs, rescues=${canaryRescues}, regressions=${canaryRegressions}); workspace rolled back.`
      })
      return {
        loopId: rec.spec.loopId,
        slug: rec.spec.slug,
        fencingEpoch,
        outcome: "rolled_back_sprt_bailout",
        shiftState: rec.spec.status,
        promoted: false,
        claimId,
        lever: applied.lever,
        optimizerId: applied.optimizerId,
        failureCodeAutopsied: failCode,
        firstBadSeq: firstBadCanarySeq > 0 ? firstBadCanarySeq : 1,
        cutoffDecision: budgetGate.cutoff,
        conserving85: budgetGate.conserving85,
        scheduleCadenceMultiplier: budgetGate.scheduleCadenceMultiplier,
        canaryPairsEvaluated: pairedCanaryTrials.length,
        canaryTotalCases: canaryIds.length,
        sprtBailedOutEarly: true,
        confirmAbbaPairsEvaluated: 0,
        debitedUsdMicros: shiftDebitedMicros,
        debitedUsd: formatRsiUsdCredits(shiftDebitedMicros),
        tokenUsage: currentTokenUsage(),
        compiledArtifact,
        reanchorFit: applied.reanchorFit,
        surgeryJobSpec: applied.surgeryJobSpec,
        surgeryForgeReceipt: refundedSurgery,
        promotionReceipt: null,
        chatEventAppended: false,
        errorReason: rung1Verdict.stopReason
      }
    }

    // -------------------------------------------------------------------------
    // Rung 2: Full `Dev` Split Evaluation & Strict Gain Check
    // -------------------------------------------------------------------------
    const fullDevPairedTrials: Array<{
      readonly base_bps: number
      readonly cand_bps: number
      readonly cost_usd_micros: number
    }> = []
    let devGoldenRegressed = false
    let devHarnessErrors = 0

    for (let i = 0; i < devCases.length; i += 1) {
      const dc = devCases[i]!
      const cached = cachedPairByCase.get(dc.caseId)
      if (cached) {
        fullDevPairedTrials.push({
          base_bps: cached.base_bps,
          cand_bps: cached.cand_bps,
          cost_usd_micros: 0
        })
        continue
      }
      const baseRes = yield* runSingleArmProbe("champion", [dc.caseId], i)
      const candRes = yield* runSingleArmProbe("candidate", [dc.caseId], i)
      if (candRes.goldenRegressed) devGoldenRegressed = true
      devHarnessErrors += candRes.harnessErrors
      const pairCost =
        (baseRes.costUsdMicros ?? DEFAULT_PROBE_COST_USD_MICROS) +
        (candRes.costUsdMicros ?? DEFAULT_PROBE_COST_USD_MICROS)
      fullDevPairedTrials.push({
        base_bps: baseRes.scoreBps,
        cand_bps: candRes.scoreBps,
        cost_usd_micros: pairCost
      })
    }

    const devBaseMean =
      fullDevPairedTrials.length > 0
        ? Math.round(
            fullDevPairedTrials.reduce((s, p) => s + p.base_bps, 0) / fullDevPairedTrials.length
          )
        : (rec.spec.championScoreBps ?? 0)
    const devCandMean =
      fullDevPairedTrials.length > 0
        ? Math.round(
            fullDevPairedTrials.reduce((s, p) => s + p.cand_bps, 0) / fullDevPairedTrials.length
          )
        : devBaseMean
    const championRefBps = rec.spec.championScoreBps ?? rec.spec.baselineScoreBps ?? devBaseMean
    const effectiveCandDevBps = championRefBps + (devCandMean - devBaseMean)

    const rung2Res = yield* callAction(
      proposerCaller,
      scope,
      scopeId,
      "openagents.rsi.evaluate_rung",
      {
        loop_id: rec.spec.loopId,
        claim_id: claimId,
        rung: "rung2",
        candidate_score_bps: effectiveCandDevBps,
        paired_trials: fullDevPairedTrials,
        golden_regressed: devGoldenRegressed,
        harness_errors: devHarnessErrors,
        efficiency_gain_bps: applied.efficiencyGainBps
      }
    )
    const rung2Verdict = asRecord(rung2Res["verdict"]) as unknown as RsiRungVerdict
    shiftDebitedMicros += rung2Verdict.spentUsdMicros

    if (!rung2Verdict.passed) {
      const refundedSurgery = yield* settlePendingSurgeryAsRefunded()
      yield* restoreWorkspaceSnapshot(fs, pathSvc, applied.championSnapshot).pipe(Effect.ignore)
      const failCode = applied.failureCode ?? "F7_DEAD_END_THRASH"
      yield* callAction(ownerCaller, scope, scopeId, "openagents.rsi.promote_or_rollback", {
        loop_id: rec.spec.loopId,
        claim_id: claimId,
        force_rollback: true,
        golden_regressed: devGoldenRegressed,
        first_bad_seq: 2,
        failure_code: failCode,
        reason: `Rung 2 full Dev split showed no strict improvement (cand=${effectiveCandDevBps} bps vs champ=${championRefBps} bps); workspace rolled back.`
      })
      return {
        loopId: rec.spec.loopId,
        slug: rec.spec.slug,
        fencingEpoch,
        outcome: "rolled_back_dev_plateau",
        shiftState: rec.spec.status,
        promoted: false,
        claimId,
        lever: applied.lever,
        optimizerId: applied.optimizerId,
        failureCodeAutopsied: failCode,
        firstBadSeq: 2,
        cutoffDecision: budgetGate.cutoff,
        conserving85: budgetGate.conserving85,
        scheduleCadenceMultiplier: budgetGate.scheduleCadenceMultiplier,
        canaryPairsEvaluated: pairedCanaryTrials.length,
        canaryTotalCases: canaryIds.length,
        sprtBailedOutEarly: false,
        confirmAbbaPairsEvaluated: 0,
        debitedUsdMicros: shiftDebitedMicros,
        debitedUsd: formatRsiUsdCredits(shiftDebitedMicros),
        tokenUsage: currentTokenUsage(),
        compiledArtifact,
        reanchorFit: applied.reanchorFit,
        surgeryJobSpec: applied.surgeryJobSpec,
        surgeryForgeReceipt: refundedSurgery,
        promotionReceipt: null,
        chatEventAppended: false,
        errorReason: rung2Verdict.stopReason
      }
    }

    // -------------------------------------------------------------------------
    // Rung 2b: Leave-One-Out Multi-File Component Ablation (`>= 2` touched files)
    // -------------------------------------------------------------------------
    let effectiveCandidateSnapshot: WorkspaceTreeSnapshot | null = applied.candidateSnapshot
    let effectiveTouchedPaths: Array<string> = [...applied.touchedPaths]
    let effectiveCompiledArtifact: CompiledCandidateArtifactReceipt = compiledArtifact
    let effectiveArtifactPayloadDigest = applied.artifactPayloadDigest
    const ablationPrunedPaths: Array<string> = []

    if (
      effectiveTouchedPaths.length >= 2 &&
      applied.championSnapshot !== null &&
      effectiveCandidateSnapshot !== null &&
      workspaceDir
    ) {
      let activeDevCandMean = devCandMean
      const champByRel = new Map(applied.championSnapshot.entries.map((e) => [e.relPath, e]))

      for (const dropPath of [...effectiveTouchedPaths]) {
        if (effectiveTouchedPaths.length < 2) break
        const champEntry = champByRel.get(dropPath)
        if (!champEntry) continue
        const withoutPathSnapshot: WorkspaceTreeSnapshot = {
          workspaceDir: effectiveCandidateSnapshot.workspaceDir,
          entries: effectiveCandidateSnapshot.entries.map((entry) =>
            entry.relPath === dropPath ? champEntry : entry
          )
        }
        yield* restoreWorkspaceSnapshot(fs, pathSvc, withoutPathSnapshot).pipe(
          Effect.mapError(
            (e) => new ActionInvokeError({ status: 500, code: e.code, message: e.message })
          )
        )

        let ablatedSum = 0
        let ablatedGoldenRegressed = false
        let ablatedHarnessErrors = 0
        for (let idx = 0; idx < devCases.length; idx += 1) {
          const dc = devCases[idx]!
          const ablatedRes = yield* scorerRunner
            .runProbe({
              benchmarkId: bundle.benchmarkId,
              slug: bundle.slug,
              probeMode: "baseline_trial",
              trialIndex: idx,
              scorerSpec: bundle.scorerSpec,
              caseIds: [dc.caseId],
              timeoutMs: trialTimeoutMs,
              cwd: workspaceDir
            })
            .pipe(
              Effect.mapError(
                (err) =>
                  new ActionInvokeError({ status: err.status, code: err.code, message: err.message })
              )
            )
          if (ablatedRes.usageSteps) {
            collectedUsageSteps.push(...ablatedRes.usageSteps)
          }
          ablatedSum += ablatedRes.scoreBps
          if (ablatedRes.goldenRegressed) ablatedGoldenRegressed = true
          ablatedHarnessErrors += ablatedRes.harnessErrors
        }

        const ablatedMean = devCases.length > 0 ? Math.round(ablatedSum / devCases.length) : 0
        const preservesOrImproves =
          rec.spec.benchmark.direction === "minimize"
            ? ablatedMean <= activeDevCandMean
            : ablatedMean >= activeDevCandMean

        if (preservesOrImproves && !ablatedGoldenRegressed && ablatedHarnessErrors === 0) {
          ablationPrunedPaths.push(dropPath)
          effectiveTouchedPaths = effectiveTouchedPaths.filter((p) => p !== dropPath)
          effectiveCandidateSnapshot = withoutPathSnapshot
          activeDevCandMean = ablatedMean
          const prunedDigest = sha256Hex(
            canonicalJsonString(
              effectiveCandidateSnapshot.entries
                .filter((e) => effectiveTouchedPaths.includes(e.relPath))
                .map((e) => ({ relPath: e.relPath, content: e.content }))
            )
          )
          effectiveArtifactPayloadDigest = prunedDigest
          effectiveCompiledArtifact = {
            ...effectiveCompiledArtifact,
            compileArtifactSha256: prunedDigest
          }
        }
      }
      yield* restoreWorkspaceSnapshot(fs, pathSvc, effectiveCandidateSnapshot).pipe(Effect.ignore)
    }

    // -------------------------------------------------------------------------
    // Rung 3: Blind `Judge`-Only Paired `ABBA` on Sealed `Confirm` Split (Isolated Judge Sandbox)
    // -------------------------------------------------------------------------
    // Restore Proposer's `workspaceDir` to Champion BEFORE Judge executes `Confirm` (`Judge Channel-Break`)
    yield* restoreWorkspaceSnapshot(fs, pathSvc, applied.championSnapshot).pipe(Effect.ignore)

    const confirmEvaluation = yield* Effect.gen(function* () {
      const confirmFile = yield* callAction(judgeCaller, scope, scopeId, "openagents.file.read", {
        path: rec.files.confirmPath,
        resource_type: "file",
        resource_id: rec.files.confirmFileId
      })
      const confirmRawText = String(confirmFile["text"] ?? "")
      const confirmOpt = decodeCaseArrayOption(confirmRawText)
      const confirmCases = Option.isSome(confirmOpt) ? confirmOpt.value : []

      const confirmSplitSha256 = sha256Hex(confirmRawText)
      yield* validateDseCandidateInvariants({
        optimizerId: applied.optimizerId,
        artifactPayloadDigest: effectiveArtifactPayloadDigest,
        settingsOrPatchDigest: applied.settingsOrPatchDigest,
        casesSha256: rec.spec.benchmark.casesSha256,
        scorerSha256: rec.spec.benchmark.scorerSha256,
        policySha256: rec.spec.benchmark.policySha256,
        devCaseIds: devCases.map((c) => c.caseId),
        confirmCaseCount: confirmCases.length,
        confirmSplitPresent: confirmCases.length >= 1,
        devSplitSha256,
        confirmSplitSha256,
        confirmCaseIds: confirmCases.map((c) => c.caseId),
        estimatedCostUsdMicros: shiftDebitedMicros,
        maxBudgetUsdMicros: rec.spec.budget.maxExperimentUsdMicros
      }).pipe(
        Effect.mapError(
          (err) => new ActionInvokeError({ status: err.status, code: err.code, message: err.message })
        )
      )

      const confirmRunner = ctx.buildConfirmScorerRunner
        ? ctx.buildConfirmScorerRunner(confirmCases)
        : scorerRunner
      const trialsPerCase = Math.max(1, Math.min(5, rec.spec.benchmark.confirmTrialsPerCase))
      const judgeSandboxDir =
        workspaceDir && workspaceDir.trim().length > 0
          ? pathSvc.join(
              os.tmpdir(),
              `oa-rsi-judge-${claimId}-${randomBytes(6).toString("hex")}`
            )
          : undefined

      if (judgeSandboxDir !== undefined && workspaceDir !== undefined) {
        yield* copyWorkspaceToIsolatedJudgeDir(fs, pathSvc, workspaceDir, judgeSandboxDir)
      }

      const judgeChampSnap =
        judgeSandboxDir !== undefined
          ? remapSnapshotToDirectory(pathSvc, applied.championSnapshot, judgeSandboxDir)
          : applied.championSnapshot
      const judgeCandSnap =
        judgeSandboxDir !== undefined
          ? remapSnapshotToDirectory(pathSvc, effectiveCandidateSnapshot, judgeSandboxDir)
          : effectiveCandidateSnapshot
      const confirmCwd = judgeSandboxDir ?? workspaceDir

      const runIsolatedConfirmArm = (
        arm: "champion" | "candidate",
        caseIds: ReadonlyArray<string>,
        trialIndex: number
      ) =>
        Effect.gen(function* () {
          const snap = arm === "champion" ? judgeChampSnap : judgeCandSnap
          yield* restoreWorkspaceSnapshot(fs, pathSvc, snap).pipe(
            Effect.mapError(
              (e) => new ActionInvokeError({ status: 500, code: e.code, message: e.message })
            )
          )
          const res = yield* confirmRunner
            .runProbe({
              benchmarkId: bundle.benchmarkId,
              slug: bundle.slug,
              probeMode: "baseline_trial",
              trialIndex,
              scorerSpec: bundle.scorerSpec,
              caseIds,
              timeoutMs: trialTimeoutMs,
              cwd: confirmCwd
            })
            .pipe(
              Effect.mapError(
                (err) =>
                  new ActionInvokeError({ status: err.status, code: err.code, message: err.message })
              )
            )
          if (res.usageSteps) {
            collectedUsageSteps.push(...res.usageSteps)
          }
          // Numeric-only Judge Channel-Break: strip rawStdout / prompt text before returning!
          return {
            scoreBps: res.scoreBps,
            costUsdMicros: res.costUsdMicros,
            goldenRegressed: res.goldenRegressed,
            harnessErrors: res.harnessErrors
          }
        })

      return yield* Effect.ensuring(
        Effect.gen(function* () {
          const taskBaseBps: Array<number> = []
          const taskCandBps: Array<number> = []
          let confirmSpentMicros = 0
          let confirmGoldenRegressed = false
          let confirmHarnessErrors = 0

          for (let i = 0; i < confirmCases.length; i += 1) {
            const cc = confirmCases[i]!
            let caseBaseSum = 0
            let caseCandSum = 0
            for (let t = 0; t < trialsPerCase; t += 1) {
              const abFirst = (i + t) % 2 === 0
              if (abFirst) {
                const resA = yield* runIsolatedConfirmArm("champion", [cc.caseId], t)
                const resB = yield* runIsolatedConfirmArm("candidate", [cc.caseId], t)
                caseBaseSum += resA.scoreBps
                caseCandSum += resB.scoreBps
                confirmSpentMicros +=
                  (resA.costUsdMicros ?? DEFAULT_PROBE_COST_USD_MICROS) +
                  (resB.costUsdMicros ?? DEFAULT_PROBE_COST_USD_MICROS)
                if (resB.goldenRegressed) confirmGoldenRegressed = true
                confirmHarnessErrors += resB.harnessErrors
              } else {
                const resB = yield* runIsolatedConfirmArm("candidate", [cc.caseId], t)
                const resA = yield* runIsolatedConfirmArm("champion", [cc.caseId], t)
                caseBaseSum += resA.scoreBps
                caseCandSum += resB.scoreBps
                confirmSpentMicros +=
                  (resA.costUsdMicros ?? DEFAULT_PROBE_COST_USD_MICROS) +
                  (resB.costUsdMicros ?? DEFAULT_PROBE_COST_USD_MICROS)
                if (resB.goldenRegressed) confirmGoldenRegressed = true
                confirmHarnessErrors += resB.harnessErrors
              }
            }
            taskBaseBps.push(Math.round(caseBaseSum / trialsPerCase))
            taskCandBps.push(Math.round(caseCandSum / trialsPerCase))
          }

          return {
            gate: evaluateRsiConfirmGate({
              direction: rec.spec.benchmark.direction,
              taskBaseBps,
              taskCandBps,
              goldenRegressed: confirmGoldenRegressed,
              harnessErrors: confirmHarnessErrors,
              efficiencyGainBps: applied.efficiencyGainBps,
              bootstrapIterations: 10_000
            }),
            confirmSplitSha256,
            taskBaseBps,
            taskCandBps,
            confirmSpentMicros,
            confirmGoldenRegressed,
            confirmHarnessErrors,
            confirmJudgeIsolated: judgeSandboxDir !== undefined
          }
        }),
        judgeSandboxDir !== undefined
          ? fs.remove(judgeSandboxDir, { recursive: true, force: true }).pipe(Effect.ignore)
          : Effect.void
      )
    })

    const rung3Res = yield* callAction(
      judgeCaller,
      scope,
      scopeId,
      "openagents.rsi.evaluate_rung",
      {
        loop_id: rec.spec.loopId,
        claim_id: claimId,
        rung: "rung3",
        completed_pairs: confirmEvaluation.gate.completedPairs,
        rescues_n01: confirmEvaluation.gate.rescuesN01,
        regressions_n10: confirmEvaluation.gate.regressionsN10,
        candidate_score_bps: confirmEvaluation.gate.candidateScoreBps,
        task_base_bps: confirmEvaluation.taskBaseBps,
        task_cand_bps: confirmEvaluation.taskCandBps,
        golden_regressed: confirmEvaluation.confirmGoldenRegressed,
        harness_errors: confirmEvaluation.confirmHarnessErrors,
        efficiency_gain_bps: applied.efficiencyGainBps,
        spent_usd_micros: confirmEvaluation.confirmSpentMicros
      }
    )
    const rung3Verdict = asRecord(rung3Res["verdict"]) as unknown as RsiRungVerdict
    shiftDebitedMicros += rung3Verdict.spentUsdMicros

    // -------------------------------------------------------------------------
    // Stage 5: `promote_or_rollback` + Live `SessionEventStore` Chat Receipt
    // -------------------------------------------------------------------------
    if (rung3Verdict.passed && confirmEvaluation.gate.passed) {
      let settledSurgeryReceipt: SurgeryForgeShiftReceipt | null = null
      if (activeSurgeryJobId !== null && surgeryMarketplace !== undefined) {
        const settledJob = yield* surgeryMarketplace
          .settleAndPublish({
            jobId: activeSurgeryJobId,
            packageSlug: `${rec.spec.slug}-lora`,
            version: `1.0.${rec.totalPromotions + 1}`,
            rsiConfirmPassed: true,
            rsiConfirmPValue: confirmEvaluation.gate.pMcNemarOneSided
          })
          .pipe(
            Effect.mapError(
              (err) =>
                new ActionInvokeError({ status: err.status, code: err.code, message: err.message })
            )
          )
        settledSurgeryReceipt = toSurgeryForgeShiftReceipt(settledJob)
      }
      const warmLoraBackendIds =
        settledSurgeryReceipt?.admitted &&
        settledSurgeryReceipt.adapterSha256 &&
        ctx.fleetRouter !== undefined
          ? ctx.fleetRouter.registerWarmLora(
              settledSurgeryReceipt.adapterSha256,
              applied.surgeryJobSpec?.model_family
            )
          : undefined

      yield* restoreWorkspaceSnapshot(fs, pathSvc, effectiveCandidateSnapshot).pipe(
        Effect.mapError(
          (e) => new ActionInvokeError({ status: 500, code: e.code, message: e.message })
        )
      )
      const effFactor = Math.max(0.1, 1 - applied.efficiencyGainBps / 10_000)
      const champCostMicros = Math.max(10_000, confirmEvaluation.confirmSpentMicros)
      const candCostMicros = Math.round(champCostMicros * effFactor)
      const normChampScore =
        rec.spec.benchmark.direction === "minimize"
          ? Math.max(0, 10_000 - confirmEvaluation.gate.championScoreBps)
          : confirmEvaluation.gate.championScoreBps
      const normCandScore =
        rec.spec.benchmark.direction === "minimize"
          ? Math.max(0, 10_000 - confirmEvaluation.gate.candidateScoreBps)
          : confirmEvaluation.gate.candidateScoreBps
      const championExpectedLossMicros = computeRsiExpectedLossMicros({
        costUsdMicros: champCostMicros,
        p95LatencyMs: 250,
        scoreBps: normChampScore
      })
      const candidateExpectedLossMicros = computeRsiExpectedLossMicros({
        costUsdMicros: candCostMicros,
        p95LatencyMs: Math.round(250 * effFactor),
        scoreBps: normCandScore
      })
      const loraArtifactRef =
        settledSurgeryReceipt?.admitted &&
        settledSurgeryReceipt.adapterSha256 &&
        settledSurgeryReceipt.bep52InfohashV2
          ? `lora:${settledSurgeryReceipt.adapterSha256.slice(0, 12)}@bep52:${settledSurgeryReceipt.bep52InfohashV2.slice(0, 12)}`
          : undefined
      let refineryDelivery: RsiRefineryDeliveryResult | null = null
      if (ctx.llmPrincipalEngine?.enabled) {
        const diffLines: Array<string> = []
        const champEntries = applied.championSnapshot?.entries ?? []
        const candEntries = (effectiveCandidateSnapshot?.entries ?? []).filter((e) =>
          effectiveTouchedPaths.includes(e.relPath)
        )
        for (let idx = 0; idx < candEntries.length; idx += 1) {
          const ce = candEntries[idx]!
          const pe = champEntries.find((x) => x.relPath === ce.relPath)
          const oldPrefixed = (pe?.content ?? "")
            .slice(0, 2_000)
            .split("\n")
            .map((line) => `-${line}`)
            .join("\n")
          const newPrefixed = ce.content
            .slice(0, 2_000)
            .split("\n")
            .map((line) => `+${line}`)
            .join("\n")
          diffLines.push(`--- a/${ce.relPath}\n+++ b/${ce.relPath}\n@@\n${oldPrefixed}\n${newPrefixed}`)
        }
        const refineryRes = yield* ctx.llmPrincipalEngine
          .reviewAndDeliverPromotion(fs, pathSvc, {
            loopSpec: rec.spec,
            claimId,
            lever: applied.lever,
            hypothesisSummary: applied.hypothesisSummary,
            authorModel: applied.authorModel ?? "openagents/pq4a",
            touchedPaths: effectiveTouchedPaths,
            unifiedDiffSummary: diffLines.join("\n\n"),
            forbiddenPathGlobs: rec.spec.benchmark.forbiddenPathGlobs,
            workspaceDir,
            explicitReviewerModelOverride: ctx.explicitRefineryReviewerModel,
            githubRepo: ctx.githubRepo
          })
          .pipe(
            Effect.mapError(
              (err) =>
                new ActionInvokeError({ status: err.status, code: err.code, message: err.message })
            )
          )
        refineryDelivery = refineryRes
        collectedUsageSteps.push(refineryRes.usageStep)
        shiftDebitedMicros += computeRsiUsageStepCostMicros(refineryRes.usageStep)
      }

      const effectiveArtifactRef =
        loraArtifactRef ??
        (refineryDelivery?.gitCommitSha !== null && refineryDelivery?.gitCommitSha !== undefined
          ? `commit:${refineryDelivery.gitCommitSha}`
          : undefined)
      const promoRes = yield* callAction(
        ownerCaller,
        scope,
        scopeId,
        "openagents.rsi.promote_or_rollback",
        {
          loop_id: rec.spec.loopId,
          claim_id: claimId,
          authority_mutants_survived: observedMutantsSurvived,
          touched_memory: touchesMemorySurface,
          retrieval_beats_simple_search: retrievalBeatsSimpleSearch,
          compiled_artifact_id: effectiveCompiledArtifact.compileArtifactSha256,
          covers_full_artifact: true,
          dataset_rev: effectiveCompiledArtifact.casesSha256,
          train_split_sha256: devSplitSha256,
          holdout_split_sha256: confirmEvaluation.confirmSplitSha256,
          optimizer_kind: resolveHonestOptimizerForLever(applied.lever, applied.optimizerId),
          ...(goldenGateCmd !== undefined && goldenGateCmd.trim().length > 0
            ? {
                verify_command:
                  workspaceDir && workspaceDir.trim().length > 0
                    ? `cd ${JSON.stringify(workspaceDir)} && (${goldenGateCmd.trim()})`
                    : goldenGateCmd.trim()
              }
            : {}),
          ...(refineryDelivery !== null
            ? {
                reviewer_approved: refineryDelivery.approved,
                author_model: refineryDelivery.authorModel,
                reviewer_model: refineryDelivery.reviewerModel
              }
            : {}),
          ...(settledSurgeryReceipt !== null
            ? { surgery_gates_1_to_7_passed: settledSurgeryReceipt.admitted }
            : {}),
          ...(effectiveArtifactRef !== undefined ? { artifact_ref: effectiveArtifactRef } : {}),
          cost_evidence: {
            champion_expected_loss_micros: championExpectedLossMicros,
            candidate_expected_loss_micros: candidateExpectedLossMicros
          }
        }
      )
      if (promoRes["decision"] === "promote" && promoRes["admitted"] === true) {
        const receipt = asRecord(promoRes["receipt"]) as unknown as RsiPromotionReceipt
        const chatSent =
          effectiveConversationId && !ctx.suppressAutoChatTurn
            ? yield* appendPromotionChatTurnEffect({
                sessionEvents,
                rec,
                conversationId: effectiveConversationId,
                receipt,
                hypothesisSummary: applied.hypothesisSummary,
                workspaceDir,
                surgeryScorecard: settledSurgeryReceipt?.scorecardSummary ?? null,
                tokenUsage: currentTokenUsage()
              })
            : false

        return {
          loopId: rec.spec.loopId,
          slug: rec.spec.slug,
          fencingEpoch,
          outcome: "promoted",
          shiftState: rec.spec.status,
          promoted: true,
          claimId,
          lever: applied.lever,
          optimizerId: applied.optimizerId,
          failureCodeAutopsied: autopsy.failureCode,
          firstBadSeq: autopsy.firstBadSeq,
          cutoffDecision: budgetGate.cutoff,
          conserving85: budgetGate.conserving85,
          scheduleCadenceMultiplier: budgetGate.scheduleCadenceMultiplier,
          canaryPairsEvaluated: pairedCanaryTrials.length,
          canaryTotalCases: canaryIds.length,
          sprtBailedOutEarly: false,
          confirmAbbaPairsEvaluated: confirmEvaluation.gate.completedPairs,
          debitedUsdMicros: shiftDebitedMicros,
          debitedUsd: formatRsiUsdCredits(shiftDebitedMicros),
          tokenUsage: currentTokenUsage(),
          compiledArtifact: effectiveCompiledArtifact,
          reanchorFit: applied.reanchorFit,
          surgeryJobSpec: applied.surgeryJobSpec,
          surgeryForgeReceipt: settledSurgeryReceipt,
          ...(warmLoraBackendIds !== undefined ? { warmLoraBackendIds } : {}),
          ablationPrunedPaths,
          effectiveTouchedPaths,
          confirmJudgeIsolated: confirmEvaluation.confirmJudgeIsolated,
          refineryDelivery,
          promotionReceipt: receipt,
          chatEventAppended: chatSent,
          errorReason: null
        }
      }

      yield* restoreWorkspaceSnapshot(fs, pathSvc, applied.championSnapshot).pipe(Effect.ignore)
      return {
        loopId: rec.spec.loopId,
        slug: rec.spec.slug,
        fencingEpoch,
        outcome: "rolled_back_confirm_or_refinery",
        shiftState: rec.spec.status,
        promoted: false,
        claimId,
        lever: applied.lever,
        optimizerId: applied.optimizerId,
        failureCodeAutopsied: applied.failureCode ?? autopsy.failureCode,
        firstBadSeq: 3,
        cutoffDecision: budgetGate.cutoff,
        conserving85: budgetGate.conserving85,
        scheduleCadenceMultiplier: budgetGate.scheduleCadenceMultiplier,
        canaryPairsEvaluated: pairedCanaryTrials.length,
        canaryTotalCases: canaryIds.length,
        sprtBailedOutEarly: false,
        confirmAbbaPairsEvaluated: confirmEvaluation.gate.completedPairs,
        confirmJudgeIsolated: confirmEvaluation.confirmJudgeIsolated,
        debitedUsdMicros: shiftDebitedMicros,
        debitedUsd: formatRsiUsdCredits(shiftDebitedMicros),
        tokenUsage: currentTokenUsage(),
        compiledArtifact: effectiveCompiledArtifact,
        reanchorFit: applied.reanchorFit,
        surgeryJobSpec: applied.surgeryJobSpec,
        surgeryForgeReceipt: settledSurgeryReceipt,
        refineryDelivery,
        promotionReceipt: null,
        chatEventAppended: false,
        errorReason: String(promoRes["reason"] ?? "refinery_rejected")
      }
    }

    const refundedConfirmSurgery = yield* settlePendingSurgeryAsRefunded()
    yield* restoreWorkspaceSnapshot(fs, pathSvc, applied.championSnapshot).pipe(Effect.ignore)
    const failCode = applied.failureCode ?? "F7_DEAD_END_THRASH"
    yield* callAction(ownerCaller, scope, scopeId, "openagents.rsi.promote_or_rollback", {
      loop_id: rec.spec.loopId,
      claim_id: claimId,
      force_rollback: true,
      golden_regressed: confirmEvaluation.confirmGoldenRegressed,
      first_bad_seq: 3,
      failure_code: failCode,
      reason: `Quarantined at Rung 3 blind Confirm ABBA gate (rescues=${confirmEvaluation.gate.rescuesN01}, regressions=${confirmEvaluation.gate.regressionsN10}, p=${confirmEvaluation.gate.pMcNemarOneSided.toFixed(4)}); workspace rolled back.`
    })

    return {
      loopId: rec.spec.loopId,
      slug: rec.spec.slug,
      fencingEpoch,
      outcome: "rolled_back_confirm_or_refinery",
      shiftState: rec.spec.status,
      promoted: false,
      claimId,
      lever: applied.lever,
      optimizerId: applied.optimizerId,
      failureCodeAutopsied: failCode,
      firstBadSeq: 3,
      cutoffDecision: budgetGate.cutoff,
      conserving85: budgetGate.conserving85,
      scheduleCadenceMultiplier: budgetGate.scheduleCadenceMultiplier,
      canaryPairsEvaluated: pairedCanaryTrials.length,
      canaryTotalCases: canaryIds.length,
      sprtBailedOutEarly: false,
      confirmAbbaPairsEvaluated: confirmEvaluation.gate.completedPairs,
      confirmJudgeIsolated: confirmEvaluation.confirmJudgeIsolated,
      debitedUsdMicros: shiftDebitedMicros,
      debitedUsd: formatRsiUsdCredits(shiftDebitedMicros),
      tokenUsage: currentTokenUsage(),
      compiledArtifact: effectiveCompiledArtifact,
      reanchorFit: applied.reanchorFit,
      surgeryJobSpec: applied.surgeryJobSpec,
      surgeryForgeReceipt: refundedConfirmSurgery,
      promotionReceipt: null,
      chatEventAppended: false,
      errorReason: `confirm_quarantined (rescues=${confirmEvaluation.gate.rescuesN01}, regressions=${confirmEvaluation.gate.regressionsN10}, p=${confirmEvaluation.gate.pMcNemarOneSided.toFixed(4)})`
    }
  })
