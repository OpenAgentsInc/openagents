import { execFile } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { RSI_PLATEAU_STREAK_FOR_LORA, RsiLeverKind } from "@openagentsinc/shared/rsi-service.ts"
import type { WorkspaceTool, WorkspaceToolOutput } from "../../tools/workspaceTools.ts"
import {
  DEFAULT_MAX_SECONDARY_REGRESS_PERMILLE,
  DEFAULT_PQ4A_BENCH_REPS,
  buildInferenceTheoryReport,
  fetchServerRooflineInfo,
  type BenchSanityFlag,
  type InferenceTheoryGateReport,
  type InterleavedPromotionDecision,
  type InterleavedPromotionInput,
  type InterleavedWaveSummary,
  type SecondaryMetricWave,
  type ServerRooflineSnapshot
} from "./pq4aBenchRunner.ts"
import {
  RsiLoopStatus,
  RsiExperimentReceipt,
  RsiSessionLoop,
  parseRsiLeverToken,
  parseRsiFailureMode,
  shortLeverLabel,
  formatScoreBps,
  formatDeltaBps,
  RsiLoopStore,
  formatRsiScorecard,
  buildRsiStartPrompt,
  syncRsiInferencePlanFile,
  appendRsiInferenceLedgerRow
} from "./rsiStore.ts"
export async function materializeRsiInferenceTheoryGate(options: {
  readonly store?: Pick<RsiLoopStore, "updateFields"> | undefined
  readonly loop: RsiSessionLoop
  readonly cwd: string
  readonly baseUrl?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly rooflineOverride?: ServerRooflineSnapshot | undefined
  readonly planPath?: string | undefined
  readonly ledgerPath?: string | undefined
}): Promise<{
  readonly report: InferenceTheoryGateReport
  readonly theoryPath: string
  readonly planPath: string
  readonly ledgerPath: string
  readonly loop: RsiSessionLoop
  readonly prompt: string
}> {
  const roofline =
    options.rooflineOverride ??
    (await fetchServerRooflineInfo({
      baseUrl: options.baseUrl,
      fetchImpl: options.fetchImpl,
      timeoutMs: 2_500
    }))

  const observedDecode =
    options.loop.championScoreBps !== undefined && options.loop.championScoreBps > 0
      ? options.loop.championScoreBps / 100
      : roofline?.lastObservedC1TokPerSec

  const report = buildInferenceTheoryReport({
    loopId: options.loop.loopId,
    objective: options.loop.objective,
    benchmarkCmd: options.loop.benchmarkCmd,
    roofline,
    ...(observedDecode !== undefined ? { observedDecodeTokPerSec: observedDecode } : {})
  })

  fs.mkdirSync(options.cwd, { recursive: true })
  const theoryPath = path.join(options.cwd, "THEORY.md")
  const planPath = options.planPath ?? options.loop.planPath ?? path.join(options.cwd, "PLAN.md")
  const ledgerPath =
    options.ledgerPath ?? options.loop.ledgerPath ?? path.join(options.cwd, "ledger.jsonl")

  fs.writeFileSync(theoryPath, report.markdown, "utf8")

  const ledgerExistedNonEmpty = fs.existsSync(ledgerPath) && fs.statSync(ledgerPath).size > 0
  if (!ledgerExistedNonEmpty) {
    appendRsiInferenceLedgerRow(ledgerPath, {
      mode: "theory_gate",
      loop_id: options.loop.loopId,
      target_kind: "psionic_inference",
      objective: options.loop.objective,
      ceiling_c1_tok_s: roofline?.ceilingC1TokPerSec ?? null,
      pct_of_ceiling: report.pctOfPracticalCeiling,
      exceeds_physics_ceiling: report.exceedsPhysicsCeiling,
      ...(report.warning ? { warning: report.warning } : {}),
      timestamp: new Date().toISOString()
    })
  }

  const patch = {
    targetKind: "psionic_inference" as const,
    theoryPath,
    planPath,
    ledgerPath,
    ...(roofline ? { ceilingTokPerSec: roofline.ceilingC1TokPerSec } : {}),
    ...(roofline ? { pctOfCeiling: report.pctOfPracticalCeiling } : {}),
    ...(report.warning ? { physicsStretchWarning: report.warning } : {})
  }
  const updated: RsiSessionLoop = options.store
    ? (options.store.updateFields(patch) ?? { ...options.loop, ...patch })
    : { ...options.loop, ...patch }

  syncRsiInferencePlanFile(updated)

  return {
    report,
    theoryPath,
    planPath,
    ledgerPath,
    loop: updated,
    prompt: buildRsiStartPrompt(updated)
  }
}

const InterleavedWaveJsonSchema = Schema.Struct({
  reps: Schema.Number,
  failed: Schema.Number,
  voided: Schema.Boolean,
  sanity_flags: Schema.optionalKey(Schema.Array(Schema.String)),
  score_bps: Schema.Number,
  task_scores_bps: Schema.optionalKey(Schema.Array(Schema.Number)),
  median_effective_tok_s: Schema.Number,
  median_decode_tok_s: Schema.optionalKey(Schema.Number),
  aggregate_effective_tok_s: Schema.optionalKey(Schema.Number),
  median_ttft_ms: Schema.optionalKey(Schema.Number),
  median_e2e_ms: Schema.optionalKey(Schema.Number),
  cold_prefill_4k_tok_s: Schema.optionalKey(Schema.Number),
  cold_prefill_32k_tok_s: Schema.optionalKey(Schema.Number)
})

const InterleavedBenchReportJsonSchema = Schema.fromJsonString(
  Schema.Struct({
    mode: Schema.Literal("interleave"),
    reps: Schema.Number,
    score_bps: Schema.Number,
    task_base_bps: Schema.optionalKey(Schema.Array(Schema.Number)),
    task_cand_bps: Schema.optionalKey(Schema.Array(Schema.Number)),
    waves: Schema.Struct({
      ctl_pre: InterleavedWaveJsonSchema,
      cand: InterleavedWaveJsonSchema,
      ctl_post: InterleavedWaveJsonSchema
    })
  })
)

export interface ParsedInterleavedBenchReport {
  readonly baselineScoreBps: number
  readonly candidateScoreBps: number
  readonly taskBaseBps: ReadonlyArray<number>
  readonly taskCandBps: ReadonlyArray<number>
  readonly interleaved: InterleavedPromotionInput
}

function toBenchWaveSummary(w: typeof InterleavedWaveJsonSchema.Type): InterleavedWaveSummary {
  const effectiveFlags = w.sanity_flags
    ? (w.sanity_flags.filter(
        (f) => w.voided || f !== "ON_BATTERY"
      ) as ReadonlyArray<BenchSanityFlag>)
    : undefined
  return {
    repCount: w.reps,
    failedCount: w.failed,
    primaryMedian: w.median_effective_tok_s,
    ...(w.aggregate_effective_tok_s !== undefined
      ? { aggregateTotalTokPerSec: w.aggregate_effective_tok_s }
      : {}),
    ...(w.median_ttft_ms !== undefined ? { ttftMedianMs: w.median_ttft_ms } : {}),
    ...(w.median_e2e_ms !== undefined ? { e2eMedianMs: w.median_e2e_ms } : {}),
    ...(effectiveFlags && effectiveFlags.length > 0 ? { envFlags: effectiveFlags } : {}),
    voided: w.voided
  }
}

export function parseInterleavedBenchOutput(
  rawJson: string
): ParsedInterleavedBenchReport | undefined {
  const decoded = Schema.decodeOption(InterleavedBenchReportJsonSchema)(rawJson.trim())
  if (Option.isNone(decoded)) return undefined
  const val = decoded.value
  const { ctl_pre: ctlPre, cand, ctl_post: ctlPost } = val.waves
  const secondaryMetrics: Array<SecondaryMetricWave> = []
  if (
    ctlPre.cold_prefill_4k_tok_s !== undefined &&
    cand.cold_prefill_4k_tok_s !== undefined &&
    ctlPost.cold_prefill_4k_tok_s !== undefined &&
    ctlPre.cold_prefill_4k_tok_s > 0 &&
    cand.cold_prefill_4k_tok_s > 0 &&
    ctlPost.cold_prefill_4k_tok_s > 0
  ) {
    secondaryMetrics.push({
      name: "cold_prefill_4k_tok_s",
      ctlPreMedian: ctlPre.cold_prefill_4k_tok_s,
      candMedian: cand.cold_prefill_4k_tok_s,
      ctlPostMedian: ctlPost.cold_prefill_4k_tok_s,
      higherIsBetter: true
    })
  }
  if (
    ctlPre.cold_prefill_32k_tok_s !== undefined &&
    cand.cold_prefill_32k_tok_s !== undefined &&
    ctlPost.cold_prefill_32k_tok_s !== undefined &&
    ctlPre.cold_prefill_32k_tok_s > 0 &&
    cand.cold_prefill_32k_tok_s > 0 &&
    ctlPost.cold_prefill_32k_tok_s > 0
  ) {
    secondaryMetrics.push({
      name: "cold_prefill_32k_tok_s",
      ctlPreMedian: ctlPre.cold_prefill_32k_tok_s,
      candMedian: cand.cold_prefill_32k_tok_s,
      ctlPostMedian: ctlPost.cold_prefill_32k_tok_s,
      higherIsBetter: true
    })
  }
  const baselineScoreBps = Math.max(ctlPre.score_bps, ctlPost.score_bps)
  return {
    baselineScoreBps,
    candidateScoreBps: val.score_bps,
    taskBaseBps: val.task_base_bps ?? [],
    taskCandBps: val.task_cand_bps ?? [],
    interleaved: {
      ctlPre: toBenchWaveSummary(ctlPre),
      cand: toBenchWaveSummary(cand),
      ctlPost: toBenchWaveSummary(ctlPost),
      ...(secondaryMetrics.length > 0 ? { secondaryMetrics } : {}),
      minReps: DEFAULT_PQ4A_BENCH_REPS,
      maxRegressPermille: DEFAULT_MAX_SECONDARY_REGRESS_PERMILLE
    }
  }
}

let registeredDefaultBenchScriptPath: string | undefined
export function registerRsiDefaultBenchScriptPath(scriptPath: string): void {
  registeredDefaultBenchScriptPath = scriptPath
}
function resolveDefaultBenchScriptPath(): string {
  return (
    registeredDefaultBenchScriptPath ??
    path.resolve(process.cwd(), "apps/psionic-code/scripts/bench-pq4a-tps.ts")
  )
}

/**
 * Executes one bounded `psionic_inference` `/rsi` shift end-to-end:
 * 1. Materializes `THEORY.md`, `PLAN.md`, and `ledger.jsonl` before Shift 1 if needed.
 * 2. Invokes `bench-pq4a-tps.ts --interleave ctl,cand,ctl` with a hard OS/subprocess timeout.
 * 3. Seeds Baseline (when unset) from `ctl_pre`, evaluates `ctl -> cand -> ctl` promotion gating,
 *    persists negative results into `PLAN.md` + `RsiLoopStore`, and triggers the 3-strike plateau
 *    `STATUS` transition automatically after 3 consecutive non-promoting shifts.
 */
export async function runRsiPsionicInferenceShift(options: {
  readonly store: RsiLoopStore
  readonly cwd: string
  readonly hypothesis: string
  readonly ctlUrl: string
  readonly candUrl?: string | undefined
  readonly lever?: typeof RsiLeverKind.Type | undefined
  readonly reps?: number | undefined
  readonly cases?: ReadonlyArray<string> | undefined
  readonly skipColdPrefill?: boolean | undefined
  readonly prefillSizes?: ReadonlyArray<number> | undefined
  readonly longPrefillTokens?: number | undefined
  readonly lockPath?: string | undefined
  readonly allowBattery?: boolean | undefined
  readonly benchScriptPath?: string | undefined
  readonly timeoutMs?: number | undefined
  readonly fetchImpl?: typeof fetch | undefined
}): Promise<{
  readonly loop: RsiSessionLoop
  readonly receipt: RsiExperimentReceipt
  readonly interleavedDecision: InterleavedPromotionDecision
  readonly theoryPath: string
  readonly planPath: string
  readonly ledgerPath: string
  readonly plateauTriggered: boolean
  readonly escalateLeverHint?: string | undefined
}> {
  const active = options.store.getLoop()
  if (!active) {
    throw new Error("No active RSI loop exists in RsiLoopStore.")
  }

  const gated = await materializeRsiInferenceTheoryGate({
    store: options.store,
    loop: active,
    cwd: options.cwd,
    baseUrl: options.ctlUrl,
    fetchImpl: options.fetchImpl
  })

  const candUrl = options.candUrl ?? options.ctlUrl
  const reps = options.reps ?? DEFAULT_PQ4A_BENCH_REPS
  const scriptPath = options.benchScriptPath ?? resolveDefaultBenchScriptPath()
  const timeoutMs = options.timeoutMs ?? 300_000

  const args: Array<string> = [
    scriptPath,
    "--interleave",
    "ctl,cand,ctl",
    "--ctl-url",
    options.ctlUrl,
    "--cand-url",
    candUrl,
    "--reps",
    String(reps),
    "--cwd",
    options.cwd,
    "--ledger",
    gated.ledgerPath
  ]
  if (options.cases && options.cases.length > 0) {
    args.push("--cases", options.cases.join(","))
  }
  if (options.skipColdPrefill) {
    args.push("--skip-cold-prefill")
  }
  if (options.prefillSizes && options.prefillSizes.length > 0) {
    args.push("--prefill-sizes", options.prefillSizes.map(String).join(","))
  }
  if (options.longPrefillTokens !== undefined) {
    args.push("--long", String(options.longPrefillTokens))
  }
  if (options.lockPath) {
    args.push("--lock-path", options.lockPath)
  }
  if (options.allowBattery) {
    args.push("--allow-battery")
  }

  const stdout = await new Promise<string>((resolve, reject) => {
    execFile(
      "bun",
      args,
      {
        cwd: options.cwd,
        timeout: timeoutMs,
        maxBuffer: 16 * 1024 * 1024,
        env: { ...process.env, SSH_CONNECTION: "1" }
      },
      (err, out, stderr) => {
        // Note: `bench-pq4a-tps.ts` sets `process.exitCode = 1` when a wave is voided or fails
        // while still emitting the structured JSON report on stdout so `rsiMode` can log `aborted`.
        if (out && out.trim().startsWith("{")) {
          resolve(out)
          return
        }
        reject(
          new Error(
            `bench-pq4a-tps.ts --interleave failed: ${err?.message ?? "unknown error"}${stderr ? ` (${stderr.trim().slice(0, 240)})` : ""}`
          )
        )
      }
    )
  })

  const parsed = parseInterleavedBenchOutput(stdout)
  if (!parsed) {
    throw new Error(
      `Failed to decode bench-pq4a-tps.ts --interleave JSON output: ${stdout.slice(0, 240)}`
    )
  }

  if (options.store.getLoop()?.baselineScoreBps === undefined) {
    options.store.recordExperiment({
      hypothesis: "Initial interleaved control baseline (ctl_pre)",
      candidateScoreBps: parsed.baselineScoreBps,
      isBaseline: true,
      notes: `Seeded from interleaved ctl wave (${parsed.interleaved.ctlPre.primaryMedian.toFixed(2)} tok/s)`
    })
  }

  const recorded = options.store.recordExperiment({
    hypothesis: options.hypothesis,
    lever: options.lever,
    baselineScoreBps: parsed.baselineScoreBps,
    candidateScoreBps: parsed.candidateScoreBps,
    ...(parsed.taskBaseBps.length > 0 ? { taskBaseBps: parsed.taskBaseBps } : {}),
    ...(parsed.taskCandBps.length > 0 ? { taskCandBps: parsed.taskCandBps } : {}),
    interleaved: parsed.interleaved
  })

  return {
    loop: recorded.loop,
    receipt: recorded.receipt,
    interleavedDecision: recorded.interleavedDecision!,
    theoryPath: gated.theoryPath,
    planPath: gated.planPath,
    ledgerPath: gated.ledgerPath,
    plateauTriggered: Boolean(recorded.loop.plateauTriggered),
    ...(recorded.escalateLeverHint ? { escalateLeverHint: recorded.escalateLeverHint } : {})
  }
}

export function buildRsiContinuationPrompt(loop: RsiSessionLoop): string {
  const lastExp = loop.experiments[loop.experiments.length - 1]
  const lastSummary = lastExp
    ? `Last experiment: ${lastExp.experimentId} [${lastExp.verdict}] (${formatScoreBps(lastExp.candidateScoreBps)}, ${formatDeltaBps(lastExp.deltaBps)}, p=${lastExp.pMcNemarOneSided.toFixed(4)}) — ${lastExp.hypothesis}`
    : "No baseline recorded yet — run the benchmark synchronously (`bash` with `timeoutMs: 120000`) and call `rsi_record_experiment(is_baseline: true)` FIRST."
  const benchLine = loop.benchmarkCmd
    ? `Benchmark command (run with \`bash\` \`timeoutMs: 120000\`): \`${loop.benchmarkCmd}\``
    : "Use the established reproducible benchmark command with `bash` `timeoutMs: 120000`."
  return [
    `[RSI Shift ${loop.shiftCount + 1} — ${loop.loopId}] Continue recursive self-improvement toward: ${loop.objective}`,
    `Current Champion: ${formatScoreBps(loop.championScoreBps)} (Baseline: ${formatScoreBps(loop.baselineScoreBps)}, Lever: ${loop.activeLever}, Plateau: ${loop.plateauStreak}/${RSI_PLATEAU_STREAK_FOR_LORA}).`,
    ...(loop.plateauTriggered && loop.plateauStatusSummary
      ? [`PLATEAU STATUS GATE: ${loop.plateauStatusSummary}`]
      : []),
    ...(loop.planPath
      ? [
          `Consult \`${loop.planPath}\` negative-result ledger before proposing any Challenger edit.`
        ]
      : []),
    lastSummary,
    benchLine,
    "Complete this full 5-stage shift IN THIS TURN: (1) use batched `read`/`grep` (no sequential `sed` loops) to confirm root cause, (2) apply ONE concrete single-causal `edit` before tool round 6, (3) run unit tests + benchmark (`timeoutMs: 120000`), (4) call `rsi_record_experiment` with paired `task_base_bps` & `task_cand_bps`, (5) keep Champion or `git checkout --` on rollback. Call `rsi_update_loop(status: 'complete')` once verified gains are promoted."
  ].join("\n")
}

export function buildRsiSingleShiftPrompt(loop: RsiSessionLoop): string {
  return [
    `[Bounded Single RSI Shift — ${loop.loopId}] Execute exactly ONE 5-stage RSI shift on: ${loop.objective}`,
    "Stage 1: Budget & Champion check (`rsi_loop_state`).",
    "Stage 2: Explorer autopsy (`first_bad_seq` + `F1..F8`).",
    "Stage 3: Proposer single-causal Challenger edit.",
    "Stage 4: Paired benchmark evaluation + `rsi_record_experiment`.",
    "Stage 5: Promote Champion or revert Challenger rollback cleanly, then summarize the receipt."
  ].join("\n")
}

export function buildRsiMinePrompt(
  source: "git" | "atif" | "support",
  sourcePath: string | undefined,
  cloud: boolean
): string {
  const sourceHint =
    source === "atif"
      ? `ATIF-v2.0 trajectories (\`.atif.jsonl\` / \`.atif-e.jsonl\`)${sourcePath ? ` at \`${sourcePath}\`` : " under `~/.openagents/exports/` or `~/.openagents/psionic-code/sessions/atif-e/`"}`
      : `\`${source}\` history${sourcePath ? ` at \`${sourcePath}\`` : ""}`
  return [
    `Cold-start mine a stratified 3-split (Dev / Confirm / Vault) RSI benchmark locally from ${sourceHint}.`,
    "Inspect historical commits/ATIF-v2.0 traces with workspace tools, scrub all secrets fail-closed, enforce strict chronological `ts < target_ts` split cutoffs (oldest -> Dev, middle -> Confirm, newest -> Vault holdout), and present the calibrated benchmark plan.",
    ...(cloud
      ? [
          'After local mining and secret scrubbing succeed, onboard the sealed benchmark to OpenAgents Cloud via `rsi_cloud(verb: "onboard", goal_statement: ...)`.'
        ]
      : [])
  ].join("\n")
}

export function buildRsiBudgetLimitPrompt(loop: RsiSessionLoop): string {
  return [
    `[RSI Loop Budget Reached — ${loop.loopId}] Token budget (${loop.tokensUsed.toLocaleString("en-US")} / ${loop.tokenBudget?.toLocaleString("en-US") ?? "cap"} tok) has been reached.`,
    "Do NOT start a new Challenger mutation. Ensure the workspace is clean at the verified Champion, and provide a concise RSI Scorecard summary (Baseline -> Champion, promotions, rollbacks, falsified dead ends, and next recommended lever)."
  ].join("\n")
}

// ---------------------------------------------------------------------------
// Workspace Tools (`rsi_loop_state`, `rsi_record_experiment`, `rsi_update_loop`, `rsi_cloud`)
// ---------------------------------------------------------------------------

const NumberArrayOrJsonString = Schema.Union([
  Schema.Array(Schema.Number),
  Schema.fromJsonString(Schema.Array(Schema.Number))
])

const RecordExperimentArgsSchema = Schema.fromJsonString(
  Schema.Struct({
    hypothesis: Schema.NonEmptyString,
    candidate_score_bps: Schema.Number,
    baseline_score_bps: Schema.optionalKey(Schema.Number),
    lever: Schema.optionalKey(Schema.String),
    failure_mode: Schema.optionalKey(Schema.String),
    first_bad_seq: Schema.optionalKey(Schema.String),
    rescues_n01: Schema.optionalKey(Schema.Number),
    regressions_n10: Schema.optionalKey(Schema.Number),
    task_base_bps: Schema.optionalKey(NumberArrayOrJsonString),
    task_cand_bps: Schema.optionalKey(NumberArrayOrJsonString),
    ctl_pre_median_tok_s: Schema.optionalKey(Schema.Number),
    cand_median_tok_s: Schema.optionalKey(Schema.Number),
    ctl_post_median_tok_s: Schema.optionalKey(Schema.Number),
    interleaved_reps: Schema.optionalKey(Schema.Number),
    interleaved_report_json: Schema.optionalKey(Schema.String),
    golden_regressed: Schema.optionalKey(Schema.Boolean),
    harness_errors: Schema.optionalKey(Schema.Number),
    efficiency_gain_bps: Schema.optionalKey(Schema.Number),
    is_baseline: Schema.optionalKey(Schema.Boolean),
    checkpoint_id: Schema.optionalKey(Schema.String),
    notes: Schema.optionalKey(Schema.String)
  })
)

const UpdateLoopArgsSchema = Schema.fromJsonString(
  Schema.Struct({
    status: Schema.optionalKey(Schema.String),
    benchmark_cmd: Schema.optionalKey(Schema.String),
    active_lever: Schema.optionalKey(Schema.String),
    champion_ref: Schema.optionalKey(Schema.String),
    cloud_loop_id: Schema.optionalKey(Schema.String),
    cloud_slug: Schema.optionalKey(Schema.String)
  })
)

export function createLocalRsiTools(options: {
  readonly store: RsiLoopStore
  readonly getCwd: () => string
}): ReadonlyArray<WorkspaceTool> {
  const { store, getCwd } = options
  void getCwd

  const rsiLoopStateTool: WorkspaceTool = {
    name: "rsi_loop_state",
    description:
      "Read the current session's OpenAgents RSI loop state, Baseline -> Champion trajectory, lever ladder, USD credit cap, and recent experiment receipts.",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {},
      required: []
    },
    readOnly: true,
    concurrencySafe: true,
    destructive: false,
    isEnabled: () => true,
    isReadOnly: () => true,
    isConcurrencySafe: () => true,
    isDestructive: () => false,
    summarizeArgs: () => "state",
    executeRaw: (): Effect.Effect<WorkspaceToolOutput> =>
      Effect.sync(() => {
        const loop = store.getLoop()
        if (!loop) {
          return {
            ok: true,
            content: JSON.stringify({ active: false, message: "No active RSI loop." }),
            preview: "no active RSI loop"
          }
        }
        return {
          ok: true,
          content: JSON.stringify({
            active: true,
            loop,
            scorecard: formatRsiScorecard(loop)
          }),
          preview: `${loop.status} · ${formatScoreBps(loop.baselineScoreBps)}->${formatScoreBps(loop.championScoreBps)} (${loop.experiments.length} exp)`
        }
      })
  }

  const rsiRecordExperimentTool: WorkspaceTool = {
    name: "rsi_record_experiment",
    description:
      "Record a Baseline or Challenger experiment in the active RSI loop. Automatically runs OpenAgents' paired statistical promotion gate (exact one-sided McNemar p-value + paired task-cluster bootstrap 95% CI), updates the verified Champion or increments plateau streak, and persists an auditable receipt.",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        hypothesis: {
          type: "string",
          description: "Single-causal hypothesis tested by this trial."
        },
        candidate_score_bps: {
          type: "number",
          description: "Measured candidate score in basis points (0..10000, e.g. 8450 = 84.50%)."
        },
        baseline_score_bps: {
          type: "number",
          description: "Optional baseline/champion score in basis points."
        },
        lever: {
          type: "string",
          description: "RSI lever (L-A..L-F or full lever ID, e.g. L-C_repo_code_harness)."
        },
        failure_mode: {
          type: "string",
          description: "Autopsied failure mode (F1..F8 or none)."
        },
        first_bad_seq: {
          type: "string",
          description: "Earliest failing step/case identifier from Explorer autopsy."
        },
        rescues_n01: {
          type: "number",
          description: "Paired cases rescued (base fail -> cand pass)."
        },
        regressions_n10: {
          type: "number",
          description: "Paired cases regressed (base pass -> cand fail)."
        },
        task_base_bps: {
          type: "string",
          description:
            "Optional JSON array of per-task paired Champion scores (bps) for full ABBA Confirm gate."
        },
        task_cand_bps: {
          type: "string",
          description:
            "Optional JSON array of per-task paired Challenger scores (bps) for full ABBA Confirm gate."
        },
        ctl_pre_median_tok_s: {
          type: "number",
          description:
            "Optional pre-control median tok/s for psionic_inference ctl -> cand -> ctl promotion gating."
        },
        cand_median_tok_s: {
          type: "number",
          description:
            "Optional candidate median tok/s for psionic_inference ctl -> cand -> ctl promotion gating."
        },
        ctl_post_median_tok_s: {
          type: "number",
          description:
            "Optional post-control median tok/s for psionic_inference ctl -> cand -> ctl promotion gating."
        },
        interleaved_reps: {
          type: "number",
          description: "Repetitions per wave in ctl -> cand -> ctl benchmark (default 6)."
        },
        interleaved_report_json: {
          type: "string",
          description:
            "Optional raw JSON stdout from `bench-pq4a-tps.ts --interleave ctl,cand,ctl`."
        },
        golden_regressed: {
          type: "boolean",
          description: "True if any golden invariant regressed."
        },
        harness_errors: {
          type: "number",
          description: "Number of scorer/harness execution errors."
        },
        efficiency_gain_bps: {
          type: "number",
          description: "Optional Pareto efficiency gain (bps)."
        },
        is_baseline: {
          type: "boolean",
          description: "Set true when recording the initial Baseline."
        },
        checkpoint_id: { type: "string", description: "Optional git checkpoint/commit ref." },
        notes: { type: "string", description: "Concise evidence & verification command output." }
      },
      required: ["hypothesis", "candidate_score_bps"]
    },
    readOnly: false,
    concurrencySafe: false,
    destructive: false,
    isEnabled: () => true,
    isReadOnly: () => false,
    isConcurrencySafe: () => false,
    isDestructive: () => false,
    summarizeArgs: (rawArgs) => {
      const dec = Schema.decodeOption(RecordExperimentArgsSchema)(rawArgs.trim() || "{}")
      if (Option.isSome(dec)) {
        return `${dec.value.is_baseline ? "baseline" : "challenger"} ${formatScoreBps(dec.value.candidate_score_bps)}`
      }
      return "record"
    },
    executeRaw: (rawArgs): Effect.Effect<WorkspaceToolOutput> =>
      Effect.sync(() => {
        const decoded = Schema.decodeOption(RecordExperimentArgsSchema)(rawArgs.trim() || "{}")
        if (Option.isNone(decoded)) {
          return {
            ok: false,
            content:
              "Error: rsi_record_experiment requires JSON with `hypothesis` (string) and `candidate_score_bps` (number 0..10000).",
            preview: "invalid args"
          }
        }
        try {
          const args = decoded.value
          const parsedReport = args.interleaved_report_json
            ? parseInterleavedBenchOutput(args.interleaved_report_json)
            : undefined
          const explicitInterleaved: InterleavedPromotionInput | undefined =
            args.ctl_pre_median_tok_s !== undefined &&
            args.cand_median_tok_s !== undefined &&
            args.ctl_post_median_tok_s !== undefined
              ? {
                  ctlPre: {
                    repCount: args.interleaved_reps ?? DEFAULT_PQ4A_BENCH_REPS,
                    failedCount: 0,
                    primaryMedian: args.ctl_pre_median_tok_s
                  },
                  cand: {
                    repCount: args.interleaved_reps ?? DEFAULT_PQ4A_BENCH_REPS,
                    failedCount: 0,
                    primaryMedian: args.cand_median_tok_s
                  },
                  ctlPost: {
                    repCount: args.interleaved_reps ?? DEFAULT_PQ4A_BENCH_REPS,
                    failedCount: 0,
                    primaryMedian: args.ctl_post_median_tok_s
                  }
                }
              : undefined
          const res = store.recordExperiment({
            hypothesis: args.hypothesis,
            candidateScoreBps: args.candidate_score_bps,
            baselineScoreBps: args.baseline_score_bps ?? parsedReport?.baselineScoreBps,
            lever: parseRsiLeverToken(args.lever),
            failureMode: parseRsiFailureMode(args.failure_mode),
            firstBadSeq: args.first_bad_seq,
            rescuesN01: args.rescues_n01,
            regressionsN10: args.regressions_n10,
            taskBaseBps: args.task_base_bps ?? parsedReport?.taskBaseBps,
            taskCandBps: args.task_cand_bps ?? parsedReport?.taskCandBps,
            interleaved: parsedReport?.interleaved ?? explicitInterleaved,
            goldenRegressed: args.golden_regressed,
            harnessErrors: args.harness_errors,
            efficiencyGainBps: args.efficiency_gain_bps,
            isBaseline: args.is_baseline,
            checkpointId: args.checkpoint_id,
            notes: args.notes
          })
          return {
            ok: true,
            content: JSON.stringify({
              verdict: res.receipt.verdict,
              receipt: res.receipt,
              championScoreBps: res.loop.championScoreBps,
              plateauStreak: res.loop.plateauStreak,
              ...(res.plateauTriggered !== undefined
                ? { plateauTriggered: res.plateauTriggered }
                : {}),
              ...(res.interleavedDecision ? { interleavedDecision: res.interleavedDecision } : {}),
              ...(res.escalateLeverHint ? { escalateLeverHint: res.escalateLeverHint } : {})
            }),
            preview: `${res.receipt.experimentId} ${res.receipt.verdict} (${formatScoreBps(res.receipt.candidateScoreBps)}, ${formatDeltaBps(res.receipt.deltaBps)}, p=${res.receipt.pMcNemarOneSided.toFixed(4)})`
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          return { ok: false, content: `Error: ${message}`, preview: "failed" }
        }
      })
  }

  const rsiUpdateLoopTool: WorkspaceTool = {
    name: "rsi_update_loop",
    description:
      "Update the active RSI loop status (`active`, `paused`, `blocked`, `complete`), benchmark command, active lever (`L-A..L-F`), champion git ref, or linked Cloud RSI loop ID.",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        status: {
          type: "string",
          enum: ["active", "paused", "blocked", "complete"],
          description: "New loop status."
        },
        benchmark_cmd: { type: "string", description: "Reproducible benchmark command." },
        active_lever: { type: "string", description: "Next RSI lever (L-A..L-F)." },
        champion_ref: { type: "string", description: "Git commit or checkpoint ID of Champion." },
        cloud_loop_id: { type: "string", description: "Linked OpenAgents Cloud RSI loop ID." },
        cloud_slug: { type: "string", description: "Linked OpenAgents Cloud RSI loop slug." }
      },
      required: []
    },
    readOnly: false,
    concurrencySafe: false,
    destructive: false,
    isEnabled: () => true,
    isReadOnly: () => false,
    isConcurrencySafe: () => false,
    isDestructive: () => false,
    summarizeArgs: (rawArgs) => {
      const dec = Schema.decodeOption(UpdateLoopArgsSchema)(rawArgs.trim() || "{}")
      if (Option.isSome(dec)) {
        return dec.value.status ?? dec.value.active_lever ?? "update"
      }
      return "update"
    },
    executeRaw: (rawArgs): Effect.Effect<WorkspaceToolOutput> =>
      Effect.sync(() => {
        const decoded = Schema.decodeOption(UpdateLoopArgsSchema)(rawArgs.trim() || "{}")
        if (Option.isNone(decoded)) {
          return {
            ok: false,
            content: "Error: invalid JSON arguments for rsi_update_loop.",
            preview: "invalid args"
          }
        }
        const args = decoded.value
        let parsedStatus: RsiLoopStatus | undefined
        if (args.status !== undefined) {
          const s = args.status.trim().toLowerCase()
          if (s === "active" || s === "paused" || s === "blocked" || s === "complete") {
            parsedStatus = s
          } else {
            return {
              ok: false,
              content: `Error: invalid RSI loop status "${args.status}". Expected active, paused, blocked, or complete.`,
              preview: "invalid status"
            }
          }
        }
        const updated = store.updateFields({
          status: parsedStatus,
          benchmarkCmd: args.benchmark_cmd,
          activeLever: parseRsiLeverToken(args.active_lever),
          championRef: args.champion_ref,
          cloudLoopId: args.cloud_loop_id,
          cloudSlug: args.cloud_slug
        })
        if (!updated) {
          return {
            ok: false,
            content: "Error: no active RSI loop exists in this session.",
            preview: "no active loop"
          }
        }
        return {
          ok: true,
          content: JSON.stringify({ ok: true, loop: updated }),
          preview: `${updated.status} · ${shortLeverLabel(updated.activeLever)}`
        }
      })
  }

  return [rsiLoopStateTool, rsiRecordExperimentTool, rsiUpdateLoopTool]
}
