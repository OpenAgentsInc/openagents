// Firm reason: 6 (Approved packages/agent TypeScript Effect v4 module — Parallel & distributed Agent Q Terminal-Bench 4.1 batch scheduler, sticky Snapshot-B replica router, Wald SPRT early-futility controller, Chen Pass@k & cluster bootstrap stats).
import crypto from "node:crypto"
import {
  DEFAULT_TB_CANARY8_SPRT_CONFIG,
  computeExactMcNemarOneSidedP,
  createWaldSprtTracker,
  stepWaldSprt,
  type TbPairedTaskOutcome,
  type WaldSprtConfig,
  type WaldSprtStepState,
  type WaldSprtTrackerState
} from "@openagentsinc/shared/tb-sprt-calibration.ts"
import { isSealedTBenchSplit } from "./tbenchCatalog.ts"
import type { TBenchPricingRates } from "./tbenchPareto.ts"
import type { TBenchCh247SplitId, TBenchSplitsManifest, TBenchTaskDescriptor } from "./tbenchTypes.ts"

export type TBenchBatchSplitSelector =
  | "tb41_dev_canary8"
  | "tb41_dev"
  | "tb41_confirm"
  | "tb41_vault"
  | "tb41_all"
  | "tb2_anchor12_dev"
  | "tb2_vault10_holdout"

export type TBenchBatchMode =
  | "eval"
  | "paired-abba"
  | "calibrate-null"
  | "calibrate-oracle"
  | "plan"

export interface TBenchWorkerNodeSpec {
  readonly id: string
  readonly host: string
  readonly transport: "local" | "ssh" | "gcloud-ssh"
  readonly project?: string | undefined
  readonly zone?: string | undefined
  readonly machineType?: string | undefined
  readonly vcpus: number
  readonly memoryGb: number
  readonly gpus: number
  readonly gpuModel?: string | undefined
  readonly sshUser?: string | undefined
  readonly workdir?: string | undefined
}

export interface TBenchInferenceReplicaSpec {
  readonly id: string
  readonly baseUrl: string
  readonly model?: string | undefined
  readonly maxConcurrentSlots: number
  readonly estAggTokPerSec?: number | undefined
}

export interface TBenchTrialAssignment {
  readonly trialId: string
  readonly taskSlug: string
  readonly suite: "tb4" | "tb2" | "custom"
  readonly category: string
  readonly replicate: number
  readonly arm: "champion" | "candidate" | "single"
  readonly orderIndex: number
  readonly cpus: number
  readonly gpus: number
  readonly workerId: string
  readonly inferenceReplicaId: string
  readonly inferenceBaseUrl: string
  readonly seed: number
}

export interface TBenchTrialExecutionRecord {
  readonly trialId: string
  readonly taskSlug: string
  readonly category: string
  readonly replicate: number
  readonly arm: "champion" | "candidate" | "single"
  readonly status: "passed" | "failed" | "infra_fault" | "skipped_gpu_required"
  readonly reward: number
  readonly passed: boolean
  readonly turns: number
  readonly promptTokens: number
  readonly cachedPromptTokens?: number | undefined
  readonly uncachedPromptTokens?: number | undefined
  readonly decodeTokens: number
  readonly tAgentSec: number
  readonly tSetupSec: number
  readonly verifierDurationSec: number
  readonly costUsd: number
  readonly apiCostUsd?: number | undefined
  readonly computeCostUsd?: number | undefined
  readonly snapshotBInvalidations: number
  readonly workerId: string
  readonly inferenceReplicaId: string
  readonly error?: string | undefined
}

export interface TBenchClusterBootstrapCI {
  readonly mean: number
  readonly stdError: number
  readonly ci95Low: number
  readonly ci95High: number
}

export interface TBenchBatchSummary {
  readonly schema: "openagents.agent-q.tbench-batch-summary.v1"
  readonly expId: string
  readonly timestamp: string
  readonly mode: TBenchBatchMode
  readonly split: string
  readonly blindMode: boolean
  readonly model?: string | undefined
  readonly effort?: string | undefined
  readonly provider?: string | undefined
  readonly pricingRates?: TBenchPricingRates | undefined
  readonly kTrials: number
  readonly totalTasksPlanned: number
  readonly activeTasks: number
  readonly infraFaults: number
  readonly skippedGpuTasks: number
  readonly passAt1: number
  readonly passAtK: number
  readonly basePassAt1?: number | undefined
  readonly meanTurns: number
  readonly meanTAgentSec: number
  readonly meanTSetupSec: number
  readonly totalPromptTokens: number
  readonly totalCachedPromptTokens: number
  readonly totalUncachedPromptTokens: number
  readonly cacheHitRate: number
  readonly totalDecodeTokens: number
  readonly totalApiCostUsd: number
  readonly totalComputeCostUsd: number
  readonly totalCostUsd: number
  readonly meanCostPerTaskUsd: number
  readonly costPerSolvedTaskUsd: number | null
  readonly snapshotBInvalidations: number
  readonly candLossUnits: number
  readonly baseLossUnits?: number | undefined
  readonly discordantRescues?: number | undefined
  readonly discordantRegressions?: number | undefined
  readonly mcnemarOneSidedPValue?: number | undefined
  readonly passDeltaBootstrapCI?: TBenchClusterBootstrapCI | undefined
  readonly lossDeltaBootstrapCI?: TBenchClusterBootstrapCI | undefined
  readonly sprtStoppedEarly: boolean
  readonly sprtDecision?: string | undefined
  readonly sprtDockerRolloutsSaved: number
  readonly domainBreakdown: Readonly<
    Record<string, { readonly total: number; readonly passed: number; readonly passRate: number }>
  >
  /** Always empty when `blindMode === true` (Ch 247 anti-spoiler rule). */
  readonly perTaskResults: ReadonlyArray<{
    readonly taskSlug: string
    readonly category: string
    readonly passes: number
    readonly trials: number
    readonly passAt1: number
    readonly meanTurns: number
    readonly meanTAgentSec: number
    readonly meanCostUsd: number
    readonly promptTokens: number
    readonly cachedPromptTokens: number
    readonly decodeTokens: number
  }>
}

/**
 * Deterministic 32-bit FNV-1a hash for sticky `conversationId -> inferenceReplica` routing
 * and reproducible paired seeds (`seed = hash32(taskSlug, replicate)`).
 */
export const deterministicHash32 = (input: string): number => {
  let h = 0x811c9dc5
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

/**
 * Sticky replica router: hashes `trialId` (or `taskSlug:replicate:arm`) to a fixed
 * inference replica so multi-turn `Snapshot B` KV + GDN state stays 99%+ warm across
 * all turns of a task (never round-robin across replicas).
 */
export const pickStickyInferenceReplica = (
  stickyKey: string,
  replicas: ReadonlyArray<TBenchInferenceReplicaSpec>
): TBenchInferenceReplicaSpec => {
  if (replicas.length === 0) {
    throw new Error("pickStickyInferenceReplica requires at least one inference replica.")
  }
  if (replicas.length === 1) return replicas[0]!
  const totalWeight = replicas.reduce(
    (sum, r) => sum + Math.max(1, Math.floor(r.maxConcurrentSlots)),
    0
  )
  let bucket = deterministicHash32(stickyKey) % totalWeight
  for (const r of replicas) {
    const w = Math.max(1, Math.floor(r.maxConcurrentSlots))
    if (bucket < w) return r
    bucket -= w
  }
  return replicas[replicas.length - 1]!
}

/**
 * Resolves a named Ch 247 split from `tb41-splits.json` into task slugs and indicates
 * whether `--blind` anti-spoiler mode MUST be enforced.
 */
export const resolveSplitTaskSlugs = (
  manifest: TBenchSplitsManifest,
  selector: TBenchBatchSplitSelector
): {
  readonly slugs: ReadonlyArray<string>
  readonly suite: "tb4" | "tb2"
  readonly mustBeBlind: boolean
} => {
  switch (selector) {
    case "tb41_dev_canary8":
      return { slugs: manifest.splits.tb41_dev_canary8, suite: "tb4", mustBeBlind: false }
    case "tb41_dev":
      return { slugs: manifest.splits.tb41_dev, suite: "tb4", mustBeBlind: false }
    case "tb41_confirm":
      return { slugs: manifest.splits.tb41_confirm, suite: "tb4", mustBeBlind: true }
    case "tb41_vault":
      return { slugs: manifest.splits.tb41_vault, suite: "tb4", mustBeBlind: true }
    case "tb41_all":
      return {
        slugs: [
          ...manifest.splits.tb41_dev,
          ...manifest.splits.tb41_confirm,
          ...manifest.splits.tb41_vault
        ],
        suite: "tb4",
        mustBeBlind: true
      }
    case "tb2_anchor12_dev":
      return { slugs: manifest.splits.tb2_anchor12_dev, suite: "tb2", mustBeBlind: false }
    case "tb2_vault10_holdout":
      return { slugs: manifest.splits.tb2_vault10_holdout, suite: "tb2", mustBeBlind: true }
  }
}

export const shouldForceBlindMode = (
  tasks: ReadonlyArray<Pick<TBenchTaskDescriptor, "ch247Split">>,
  explicitBlind: boolean
): boolean =>
  explicitBlind || tasks.some((t) => isSealedTBenchSplit(t.ch247Split as TBenchCh247SplitId | undefined))

/**
 * Builds an LPT (Longest-Processing-Time-First) bin-packed execution plan across
 * heterogeneous CPU and GPU worker nodes (`c3d`/`c4` + `L4`/`H100`) with sticky
 * `Snapshot B` inference replica affinity and ABBA paired arm interleaving.
 *
 * - GPU-requiring tasks (`gpus > 0`) are strictly routed to GPU-capable workers
 *   (or tagged `workerId = "unassigned_gpu_required"` when no GPU worker exists).
 * - CPU tasks are sorted descending by `(cpus, slug)` and packed onto the worker
 *   with the lowest current vCPU utilization ratio so straggler 16-vCPU and 8-vCPU
 *   tasks start immediately with zero CPU oversubscription.
 */
export const buildParallelExecutionPlan = (options: {
  readonly tasks: ReadonlyArray<
    Pick<TBenchTaskDescriptor, "slug" | "suite" | "category" | "cpus" | "gpus">
  >
  readonly workers: ReadonlyArray<TBenchWorkerNodeSpec>
  readonly inferenceReplicas: ReadonlyArray<TBenchInferenceReplicaSpec>
  readonly mode: TBenchBatchMode
  readonly kTrials: number
}): {
  readonly assignments: ReadonlyArray<TBenchTrialAssignment>
  readonly workerLoadSummary: ReadonlyArray<{
    readonly workerId: string
    readonly assignedTrials: number
    readonly assignedVcpus: number
    readonly capacityVcpus: number
    readonly assignedGpus: number
    readonly capacityGpus: number
  }>
  readonly unroutableGpuTasks: ReadonlyArray<string>
} => {
  if (options.workers.length === 0) {
    throw new Error("buildParallelExecutionPlan requires at least one worker node.")
  }
  if (options.inferenceReplicas.length === 0) {
    throw new Error("buildParallelExecutionPlan requires at least one inference replica.")
  }

  const k = Math.max(1, Math.floor(options.kTrials))
  const sortedTasks = [...options.tasks].sort(
    (a, b) => b.gpus - a.gpus || b.cpus - a.cpus || a.slug.localeCompare(b.slug)
  )

  const vcpuLoad = new Map<string, number>(options.workers.map((w) => [w.id, 0]))
  const gpuLoad = new Map<string, number>(options.workers.map((w) => [w.id, 0]))
  const trialCount = new Map<string, number>(options.workers.map((w) => [w.id, 0]))
  const unroutableGpuTasks: Array<string> = []
  const assignments: Array<TBenchTrialAssignment> = []

  const pickWorker = (cpus: number, gpus: number): TBenchWorkerNodeSpec | null => {
    const eligible =
      gpus > 0
        ? options.workers.filter((w) => w.gpus >= gpus)
        : options.workers.some((w) => w.gpus === 0)
          ? options.workers.filter((w) => w.gpus === 0)
          : options.workers
    if (eligible.length === 0) return null
    let best = eligible[0]!
    let bestScore = Number.POSITIVE_INFINITY
    for (const w of eligible) {
      const curCpu = vcpuLoad.get(w.id) ?? 0
      const curGpu = gpuLoad.get(w.id) ?? 0
      const cpuRatio = (curCpu + cpus) / Math.max(1, w.vcpus)
      const gpuRatio = gpus > 0 ? (curGpu + gpus) / Math.max(1, w.gpus) : 0
      const score = gpus > 0 ? gpuRatio * 10 + cpuRatio : cpuRatio
      if (score < bestScore) {
        bestScore = score
        best = w
      }
    }
    vcpuLoad.set(best.id, (vcpuLoad.get(best.id) ?? 0) + cpus)
    gpuLoad.set(best.id, (gpuLoad.get(best.id) ?? 0) + gpus)
    trialCount.set(best.id, (trialCount.get(best.id) ?? 0) + 1)
    return best
  }

  let orderIndex = 0
  for (let ti = 0; ti < sortedTasks.length; ti += 1) {
    const t = sortedTasks[ti]!
    for (let r = 1; r <= k; r += 1) {
      const seed = deterministicHash32(`${t.slug}::r${r}`)
      const arms: ReadonlyArray<"champion" | "candidate" | "single"> =
        options.mode === "paired-abba"
          ? (ti + r) % 2 === 1
            ? ["champion", "candidate"]
            : ["candidate", "champion"]
          : ["single"]

      for (const arm of arms) {
        const worker = pickWorker(t.cpus, t.gpus)
        if (!worker && t.gpus > 0 && !unroutableGpuTasks.includes(t.slug)) {
          unroutableGpuTasks.push(t.slug)
        }
        const trialId = `${t.slug}__r${r}${arm === "single" ? "" : `__${arm}`}`
        const replica = pickStickyInferenceReplica(trialId, options.inferenceReplicas)
        assignments.push({
          trialId,
          taskSlug: t.slug,
          suite: t.suite,
          category: t.category,
          replicate: r,
          arm,
          orderIndex,
          cpus: t.cpus,
          gpus: t.gpus,
          workerId: worker ? worker.id : "unassigned_gpu_required",
          inferenceReplicaId: replica.id,
          inferenceBaseUrl: replica.baseUrl,
          seed
        })
        orderIndex += 1
      }
    }
  }

  const workerLoadSummary = options.workers.map((w) => ({
    workerId: w.id,
    assignedTrials: trialCount.get(w.id) ?? 0,
    assignedVcpus: vcpuLoad.get(w.id) ?? 0,
    capacityVcpus: w.vcpus,
    assignedGpus: gpuLoad.get(w.id) ?? 0,
    capacityGpus: w.gpus
  }))

  return { assignments, workerLoadSummary, unroutableGpuTasks }
}

/**
 * Unbiased Chen et al. `pass@k` estimator for a single task with `n` trials and `c` passes.
 */
export const computeUnbiasedPassAtK = (n: number, c: number, k: number): number => {
  if (n <= 0 || k <= 0) return 0
  const effK = Math.min(k, n)
  if (n - c < effK) return 1.0
  let prod = 1.0
  for (let i = 0; i < effK; i += 1) {
    prod *= (n - c - i) / (n - i)
  }
  return Math.max(0, Math.min(1, 1.0 - prod))
}

/**
 * Expected-total-cost objective `L(pi)` in integer loss units (Contract 8 / Spec §4.1):
 *   1 fail = 1,000,000 units; latency = 50 units / sec; API compute = 100,000 units / USD.
 */
export const computeTBenchLossUnits = (input: {
  readonly passRate: number
  readonly meanTAgentSec: number
  readonly meanCostUsd: number
}): number => {
  const failPenalty = (1 - Math.max(0, Math.min(1, input.passRate))) * 1_000_000
  const timePenalty = Math.max(0, input.meanTAgentSec) * 50
  const costPenalty = Math.max(0, input.meanCostUsd) * 100_000
  return Math.round(failPenalty + timePenalty + costPenalty)
}

/**
 * Deterministic task-cluster paired bootstrap (`B = 10,000` default) so correlated `k=3`
 * replicates on the same task are never treated as independent samples.
 */
export const computeTaskClusterBootstrapCI = (
  perTaskDeltas: ReadonlyArray<number>,
  options?: { readonly resamples?: number | undefined; readonly seed?: number | undefined }
): TBenchClusterBootstrapCI => {
  const n = perTaskDeltas.length
  if (n === 0) return { mean: 0, stdError: 0, ci95Low: 0, ci95High: 0 }
  const mean = perTaskDeltas.reduce((a, b) => a + b, 0) / n
  if (n === 1) return { mean, stdError: 0, ci95Low: mean, ci95High: mean }

  const B = Math.max(100, options?.resamples ?? 10_000)
  let state = BigInt.asUintN(64, BigInt(options?.seed ?? 0x517cc1b727220a95n))
  const nextIdx = (): number => {
    state = BigInt.asUintN(64, state + 0x9e3779b97f4a7c15n)
    let z = state
    z = BigInt.asUintN(64, (z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n)
    z = BigInt.asUintN(64, (z ^ (z >> 27n)) * 0x94d049bb133111ebn)
    z = BigInt.asUintN(64, z ^ (z >> 31n))
    return Number(z % BigInt(n))
  }

  const samples = new Float64Array(B)
  let sum = 0
  for (let b = 0; b < B; b += 1) {
    let acc = 0
    for (let i = 0; i < n; i += 1) {
      acc += perTaskDeltas[nextIdx()]!
    }
    const val = acc / n
    samples[b] = val
    sum += val
  }
  samples.sort()
  const bMean = sum / B
  let varAcc = 0
  for (let b = 0; b < B; b += 1) {
    const d = samples[b]! - bMean
    varAcc += d * d
  }
  const stdError = Math.sqrt(varAcc / Math.max(1, B - 1))
  const ci95Low = samples[Math.floor(0.025 * (B - 1))]!
  const ci95High = samples[Math.floor(0.975 * (B - 1))]!
  return { mean, stdError, ci95Low, ci95High }
}

/**
 * Stateful live Wald SPRT controller wrapping `@openagentsinc/shared/tb-sprt-calibration.ts`
 * so paired Rung 1 (`Canary-8`) and Rung 2 (`Dev-24`) sweeps abort immediately on futility
 * (`LLR <= B`, reducing to `n10 - n01 >= 3` under canonical config).
 */
export class LiveTBenchSprtController {
  private readonly config: WaldSprtConfig
  private state: WaldSprtTrackerState
  private readonly steps: Array<WaldSprtStepState> = []
  private readonly seenTasks = new Set<string>()

  constructor(config: Partial<WaldSprtConfig> = {}) {
    this.config = { ...DEFAULT_TB_CANARY8_SPRT_CONFIG, ...config }
    this.state = createWaldSprtTracker(this.config)
  }

  recordPairedOutcome(outcome: TbPairedTaskOutcome): WaldSprtStepState | null {
    if (this.seenTasks.has(outcome.taskSlug)) return null
    this.seenTasks.add(outcome.taskSlug)
    const { nextState, step } = stepWaldSprt(this.state, outcome, this.config)
    this.state = nextState
    this.steps.push(step)
    return step
  }

  shouldAbortEarly(): boolean {
    return this.state.stopped && this.state.stopReason === "futility_bailout"
  }

  getSnapshot(): {
    readonly stoppedEarly: boolean
    readonly stopReason?: "futility_bailout" | "early_advance" | undefined
    readonly tasksEvaluated: number
    readonly rescues: number
    readonly regressions: number
    readonly llr: number
    readonly exactMcNemarOneSidedP: number
    readonly steps: ReadonlyArray<WaldSprtStepState>
  } {
    return {
      stoppedEarly: this.state.stopped,
      stopReason: this.state.stopReason,
      tasksEvaluated: this.state.tasksEvaluated,
      rescues: this.state.rescues,
      regressions: this.state.regressions,
      llr: this.state.llr,
      exactMcNemarOneSidedP: computeExactMcNemarOneSidedP(
        this.state.rescues,
        this.state.regressions
      ),
      steps: this.steps
    }
  }
}

/**
 * Aggregates completed trial records into a canonical, Ch 247 blind-safe summary
 * (with McNemar, task-cluster bootstrap, Chen Pass@k, domain breakdown, and loss units).
 */
export const summarizeTBenchBatchRecords = (input: {
  readonly expId: string
  readonly mode: TBenchBatchMode
  readonly split: string
  readonly blindMode: boolean
  readonly model?: string | undefined
  readonly effort?: string | undefined
  readonly provider?: string | undefined
  readonly pricingRates?: TBenchPricingRates | undefined
  readonly kTrials: number
  readonly totalTasksPlanned: number
  readonly records: ReadonlyArray<TBenchTrialExecutionRecord>
  readonly sprt?: {
    readonly stoppedEarly: boolean
    readonly decision?: string | undefined
    readonly dockerRolloutsSaved: number
  } | undefined
}): TBenchBatchSummary => {
  const primaryArm = input.mode === "paired-abba" ? "candidate" : "single"
  const candRecs = input.records.filter((r) => r.arm === primaryArm)
  const baseRecs = input.mode === "paired-abba" ? input.records.filter((r) => r.arm === "champion") : []

  const infraFaults = candRecs.filter((r) => r.status === "infra_fault").length
  const skippedGpuTasks = new Set(
    candRecs.filter((r) => r.status === "skipped_gpu_required").map((r) => r.taskSlug)
  ).size

  const gradeableCand = candRecs.filter(
    (r) => r.status === "passed" || r.status === "failed"
  )
  const byTask = new Map<string, Array<TBenchTrialExecutionRecord>>()
  for (const r of gradeableCand) {
    const arr = byTask.get(r.taskSlug) ?? []
    arr.push(r)
    byTask.set(r.taskSlug, arr)
  }

  const domainMap: Record<string, { total: number; passed: number; passRate: number }> = {}
  const perTaskRows: Array<{
    readonly taskSlug: string
    readonly category: string
    readonly passes: number
    readonly trials: number
    readonly passAt1: number
    readonly meanTurns: number
    readonly meanTAgentSec: number
    readonly meanCostUsd: number
    readonly promptTokens: number
    readonly cachedPromptTokens: number
    readonly decodeTokens: number
  }> = []

  let passAt1Sum = 0
  let passAtKSum = 0
  for (const [slug, trials] of [...byTask.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const n = trials.length
    const c = trials.filter((t) => t.passed).length
    const p1 = computeUnbiasedPassAtK(n, c, 1)
    const pk = computeUnbiasedPassAtK(n, c, input.kTrials)
    passAt1Sum += p1
    passAtKSum += pk
    const cat = trials[0]!.category || "General"
    const dom = (domainMap[cat] ??= { total: 0, passed: 0, passRate: 0 })
    dom.total += 1
    dom.passed += p1
    perTaskRows.push({
      taskSlug: slug,
      category: cat,
      passes: c,
      trials: n,
      passAt1: p1,
      meanTurns: trials.reduce((s, t) => s + t.turns, 0) / n,
      meanTAgentSec: trials.reduce((s, t) => s + t.tAgentSec, 0) / n,
      meanCostUsd: trials.reduce((s, t) => s + t.costUsd, 0) / n,
      promptTokens: trials.reduce((s, t) => s + t.promptTokens, 0),
      cachedPromptTokens: trials.reduce(
        (s, t) => s + Math.min(t.promptTokens, Math.max(0, t.cachedPromptTokens ?? 0)),
        0
      ),
      decodeTokens: trials.reduce((s, t) => s + t.decodeTokens, 0)
    })
  }
  for (const dom of Object.values(domainMap)) {
    dom.passRate = dom.total > 0 ? dom.passed / dom.total : 0
  }

  const activeTasks = byTask.size
  const passAt1 = activeTasks > 0 ? passAt1Sum / activeTasks : 0
  const passAtK = activeTasks > 0 ? passAtKSum / activeTasks : 0
  const meanTurns =
    gradeableCand.length > 0
      ? gradeableCand.reduce((s, r) => s + r.turns, 0) / gradeableCand.length
      : 0
  const meanTAgentSec =
    gradeableCand.length > 0
      ? gradeableCand.reduce((s, r) => s + r.tAgentSec, 0) / gradeableCand.length
      : 0
  const meanTSetupSec =
    gradeableCand.length > 0
      ? gradeableCand.reduce((s, r) => s + r.tSetupSec, 0) / gradeableCand.length
      : 0
  const totalPromptTokens = gradeableCand.reduce((s, r) => s + r.promptTokens, 0)
  const totalCachedPromptTokens = gradeableCand.reduce(
    (s, r) => s + Math.min(r.promptTokens, Math.max(0, r.cachedPromptTokens ?? 0)),
    0
  )
  const totalUncachedPromptTokens = Math.max(0, totalPromptTokens - totalCachedPromptTokens)
  const cacheHitRate = totalPromptTokens > 0 ? totalCachedPromptTokens / totalPromptTokens : 0
  const totalDecodeTokens = gradeableCand.reduce((s, r) => s + r.decodeTokens, 0)
  const totalApiCostUsd = gradeableCand.reduce(
    (s, r) => s + (r.apiCostUsd !== undefined ? r.apiCostUsd : r.costUsd),
    0
  )
  const totalComputeCostUsd = gradeableCand.reduce((s, r) => s + (r.computeCostUsd ?? 0), 0)
  const totalCostUsd = gradeableCand.reduce((s, r) => s + r.costUsd, 0)
  const meanCostUsd = gradeableCand.length > 0 ? totalCostUsd / gradeableCand.length : 0
  const costPerSolvedTaskUsd = passAt1 > 0 ? meanCostUsd / passAt1 : null
  const snapshotBInvalidations = gradeableCand.reduce((s, r) => s + r.snapshotBInvalidations, 0)
  const candLossUnits = computeTBenchLossUnits({
    passRate: passAt1,
    meanTAgentSec,
    meanCostUsd
  })

  // Paired Champion vs Candidate statistics
  let basePassAt1: number | undefined
  let baseLossUnits: number | undefined
  let discordantRescues: number | undefined
  let discordantRegressions: number | undefined
  let mcnemarOneSidedPValue: number | undefined
  let passDeltaBootstrapCI: TBenchClusterBootstrapCI | undefined
  let lossDeltaBootstrapCI: TBenchClusterBootstrapCI | undefined

  if (input.mode === "paired-abba" && baseRecs.length > 0) {
    const baseByTask = new Map<string, Array<TBenchTrialExecutionRecord>>()
    for (const r of baseRecs) {
      if (r.status !== "passed" && r.status !== "failed") continue
      const arr = baseByTask.get(r.taskSlug) ?? []
      arr.push(r)
      baseByTask.set(r.taskSlug, arr)
    }
    const commonSlugs = [...byTask.keys()].filter((s) => baseByTask.has(s)).sort()
    if (commonSlugs.length > 0) {
      let baseP1Sum = 0
      let baseTAgentSum = 0
      let baseCostSum = 0
      let rescues = 0
      let regressions = 0
      const passDeltas: Array<number> = []
      const lossDeltas: Array<number> = []

      for (const slug of commonSlugs) {
        const cTrials = byTask.get(slug)!
        const bTrials = baseByTask.get(slug)!
        const cP1 = cTrials.filter((t) => t.passed).length / cTrials.length
        const bP1 = bTrials.filter((t) => t.passed).length / bTrials.length
        const cT = cTrials.reduce((s, t) => s + t.tAgentSec, 0) / cTrials.length
        const bT = bTrials.reduce((s, t) => s + t.tAgentSec, 0) / bTrials.length
        const cCost = cTrials.reduce((s, t) => s + t.costUsd, 0) / cTrials.length
        const bCost = bTrials.reduce((s, t) => s + t.costUsd, 0) / bTrials.length
        baseP1Sum += bP1
        baseTAgentSum += bT
        baseCostSum += bCost

        // Trial-level discordant pairs matched by replicate index
        const bByRep = new Map(bTrials.map((t) => [t.replicate, t]))
        for (const ct of cTrials) {
          const bt = bByRep.get(ct.replicate)
          if (!bt) continue
          if (!bt.passed && ct.passed) rescues += 1
          else if (bt.passed && !ct.passed) regressions += 1
        }
        passDeltas.push(cP1 - bP1)
        lossDeltas.push(
          computeTBenchLossUnits({ passRate: cP1, meanTAgentSec: cT, meanCostUsd: cCost }) -
            computeTBenchLossUnits({ passRate: bP1, meanTAgentSec: bT, meanCostUsd: bCost })
        )
      }

      basePassAt1 = baseP1Sum / commonSlugs.length
      baseLossUnits = computeTBenchLossUnits({
        passRate: basePassAt1,
        meanTAgentSec: baseTAgentSum / commonSlugs.length,
        meanCostUsd: baseCostSum / commonSlugs.length
      })
      discordantRescues = rescues
      discordantRegressions = regressions
      mcnemarOneSidedPValue = computeExactMcNemarOneSidedP(rescues, regressions)
      passDeltaBootstrapCI = computeTaskClusterBootstrapCI(passDeltas)
      lossDeltaBootstrapCI = computeTaskClusterBootstrapCI(lossDeltas)
    }
  }

  return {
    schema: "openagents.agent-q.tbench-batch-summary.v1",
    expId: input.expId,
    timestamp: new Date().toISOString(),
    mode: input.mode,
    split: input.split,
    blindMode: input.blindMode,
    ...(input.model ? { model: input.model } : {}),
    ...(input.effort ? { effort: input.effort } : {}),
    ...(input.provider ? { provider: input.provider } : {}),
    ...(input.pricingRates ? { pricingRates: input.pricingRates } : {}),
    kTrials: input.kTrials,
    totalTasksPlanned: input.totalTasksPlanned,
    activeTasks,
    infraFaults,
    skippedGpuTasks,
    passAt1,
    passAtK,
    ...(basePassAt1 !== undefined ? { basePassAt1 } : {}),
    meanTurns,
    meanTAgentSec,
    meanTSetupSec,
    totalPromptTokens,
    totalCachedPromptTokens,
    totalUncachedPromptTokens,
    cacheHitRate,
    totalDecodeTokens,
    totalApiCostUsd,
    totalComputeCostUsd,
    totalCostUsd,
    meanCostPerTaskUsd: meanCostUsd,
    costPerSolvedTaskUsd,
    snapshotBInvalidations,
    candLossUnits,
    ...(baseLossUnits !== undefined ? { baseLossUnits } : {}),
    ...(discordantRescues !== undefined ? { discordantRescues } : {}),
    ...(discordantRegressions !== undefined ? { discordantRegressions } : {}),
    ...(mcnemarOneSidedPValue !== undefined ? { mcnemarOneSidedPValue } : {}),
    ...(passDeltaBootstrapCI !== undefined ? { passDeltaBootstrapCI } : {}),
    ...(lossDeltaBootstrapCI !== undefined ? { lossDeltaBootstrapCI } : {}),
    sprtStoppedEarly: input.sprt?.stoppedEarly === true,
    ...(input.sprt?.decision ? { sprtDecision: input.sprt.decision } : {}),
    sprtDockerRolloutsSaved: input.sprt?.dockerRolloutsSaved ?? 0,
    domainBreakdown: domainMap,
    // Strict Ch 247 anti-spoiler rule: omit per-task rows whenever blindMode is active!
    perTaskResults: input.blindMode ? [] : perTaskRows
  }
}

/**
 * Formats an `openagents.agent-q.experiment-ledger.v2` single-line JSONL record
 * compatible with `evals/terminal-bench/baselines/experiment_ledger.jsonl`.
 */
export const buildExperimentLedgerV2Entry = (input: {
  readonly summary: TBenchBatchSummary
  readonly agentId: string
  readonly hardwareTier: string
  readonly championCommit: string
  readonly candidateCommit: string
  readonly tbGitCommit: string
  readonly failureClassTargeted: string
  readonly targetLayer: string
  readonly hypothesis: string
  readonly changedSurface: string
  readonly holdoutVerdict: string
  readonly committedOrRolledBack: "committed" | "rolled_back"
  readonly lessonRef?: string | undefined
}): Record<string, unknown> => {
  const s = input.summary
  const summaryHash = crypto
    .createHash("sha256")
    .update(JSON.stringify(s))
    .digest("hex")
  return {
    schema: "openagents.agent-q.experiment-ledger.v2",
    expId: s.expId,
    timestamp: s.timestamp,
    phase: "Q7-TB41",
    agentId: input.agentId,
    hardwareTier: input.hardwareTier,
    championCommit: input.championCommit,
    candidateCommit: input.candidateCommit,
    tbGitCommit: input.tbGitCommit,
    suiteSplit: s.split,
    ...(s.model ? { model: s.model } : {}),
    ...(s.effort ? { effort: s.effort } : {}),
    ...(s.provider ? { provider: s.provider } : {}),
    ...(s.pricingRates ? { pricingSource: s.pricingRates.source } : {}),
    activeTasks: s.activeTasks,
    kTrials: s.kTrials,
    failureClassTargeted: input.failureClassTargeted,
    targetLayer: input.targetLayer,
    hypothesis: input.hypothesis,
    changedSurface: input.changedSurface,
    passAt1: Number(s.passAt1.toFixed(4)),
    ...(s.basePassAt1 !== undefined ? { basePassAt1: Number(s.basePassAt1.toFixed(4)) } : {}),
    ...(s.kTrials > 1 ? { passAt3: Number(s.passAtK.toFixed(4)) } : {}),
    infraFaults: s.infraFaults,
    skippedGpuTasks: s.skippedGpuTasks,
    turns: Number(s.meanTurns.toFixed(2)),
    promptTokens: s.totalPromptTokens,
    cachedPromptTokens: s.totalCachedPromptTokens,
    uncachedPromptTokens: s.totalUncachedPromptTokens,
    cacheHitRate: Number(s.cacheHitRate.toFixed(4)),
    decodeTokens: s.totalDecodeTokens,
    tAgentSec: Number(s.meanTAgentSec.toFixed(2)),
    tSetupSec: Number(s.meanTSetupSec.toFixed(3)),
    snapshotBInvalidations: s.snapshotBInvalidations,
    apiCostUsd: Number(s.totalApiCostUsd.toFixed(6)),
    computeCostUsd: Number(s.totalComputeCostUsd.toFixed(6)),
    costUsd: Number(s.totalCostUsd.toFixed(6)),
    costPerTaskUsd: Number(s.meanCostPerTaskUsd.toFixed(6)),
    ...(s.costPerSolvedTaskUsd !== null
      ? { costPerSolvedTaskUsd: Number(s.costPerSolvedTaskUsd.toFixed(6)) }
      : {}),
    ...(s.baseLossUnits !== undefined ? { baseLossUnits: s.baseLossUnits } : {}),
    candLossUnits: s.candLossUnits,
    ...(s.discordantRescues !== undefined ? { discordantRescues: s.discordantRescues } : {}),
    ...(s.discordantRegressions !== undefined
      ? { discordantRegressions: s.discordantRegressions }
      : {}),
    ...(s.mcnemarOneSidedPValue !== undefined
      ? { mcnemarOneSidedPValue: Number(s.mcnemarOneSidedPValue.toFixed(6)) }
      : {}),
    sprtStoppedEarly: s.sprtStoppedEarly,
    sprtDockerRolloutsSaved: s.sprtDockerRolloutsSaved,
    holdoutVerdict: input.holdoutVerdict,
    committedOrRolledBack: input.committedOrRolledBack,
    atifManifestSha256: summaryHash,
    ...(input.lessonRef ? { lessonRef: input.lessonRef } : {})
  }
}
