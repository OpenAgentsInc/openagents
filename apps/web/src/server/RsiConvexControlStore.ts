/**
 * OpenAgents RSI-W5 — Durable Convex Control Store (`rsiLoops` & `rsiPromotions`, #14719).
 *
 * Bridges `RsiLoopService` to self-hosted Convex Confect functions (`apps/web/confect/rsi.impl.ts`):
 * - Mirrors every `RsiLoopSpec` + telemetry snapshot via `rsi:upsertRsiLoop`
 * - Mirrors every `RsiPromotionReceipt` via `rsi:recordRsiPromotion`
 * - Hydrates `RsiLoopService` on cache miss across stateless Cloud Run replicas via
 *   `rsi:getRsiLoopInternal` and `rsi:listRsiLoopsInternal`
 *
 * Strict Effect v4.2.0 (`0` `Date.now()`, `0` `console.*`, `0` `fs.*Sync`, `0` raw `fetch`,
 * `0` `*Unsafe`, `0` `new Promise`, `0` `setTimeout`/`setInterval`, `0` `JSON.parse`, `0` `process.env`).
 */
import { Context, Effect, Layer } from "effect"
import {
  RSI_PROMOTION_RECEIPT_SCHEMA_ID,
  type RsiBenchmarkContract,
  type RsiBudgetPolicy,
  type RsiConfidentialityTier,
  type RsiLeverKind,
  type RsiLoopSpec,
  type RsiLoopStatus,
  type RsiPromotionMode,
  type RsiPromotionReceipt,
  type RsiRungId,
  type RsiTargetKind
} from "@openagentsinc/shared/rsi-service.ts"
import {
  ConvexAdminClient,
  type ConvexAdminClientApi,
  resolveConvexAdminEnv
} from "./ConvexAdminClient.ts"

export interface StoredConvexRsiLoopRow {
  readonly loopId: string
  readonly projectId: string
  readonly teamId: string | null
  readonly ownerAccountId: string
  readonly slug: string
  readonly systemTag: string
  readonly title: string
  readonly goalStatement: string
  readonly targetKind: RsiTargetKind
  readonly allowedLevers: ReadonlyArray<RsiLeverKind>
  readonly promotionMode: RsiPromotionMode
  readonly confidentialityTier: RsiConfidentialityTier
  readonly benchmark: RsiBenchmarkContract
  readonly budget: RsiBudgetPolicy
  readonly baselineScoreBps: number | null
  readonly championScoreBps: number | null
  readonly championArtifactRef: string | null
  readonly status: RsiLoopStatus
  readonly periodSpendUsdMicros: number
  readonly totalPromotions: number
  readonly totalExperiments: number
  readonly highGapStreak: number
  readonly activeExperimentId: string | null
  readonly activeRung: RsiRungId | null
  readonly revision: number
  readonly createdAtMs: number
  readonly updatedAtMs: number
}

export interface StoredConvexRsiPromotionRow {
  readonly promotionId: string
  readonly loopId: string
  readonly experimentId: string
  readonly lever: RsiLeverKind
  readonly baselineScoreBps: number
  readonly previousChampionBps: number
  readonly newChampionBps: number
  readonly confirmDeltaBps: number
  readonly pMcNemar: number
  readonly spentUsdMicros: number
  readonly marginalRoiMicrosPerBps: number | null
  readonly artifactRef: string | null
  readonly createdAtMs: number
}

export interface HydratedRsiLoopBundle {
  readonly loop: StoredConvexRsiLoopRow
  readonly promotions: ReadonlyArray<StoredConvexRsiPromotionRow>
}

export interface RsiLoopMirrorRuntimeStats {
  readonly periodSpendUsdMicros: number
  readonly totalPromotions: number
  readonly totalExperiments: number
  readonly highGapStreak: number
  readonly activeExperimentId: string | null
  readonly activeRung: RsiRungId | null
}

export interface RsiConvexBackingStore {
  readonly loops: Map<string, StoredConvexRsiLoopRow>
  readonly promotions: Map<string, StoredConvexRsiPromotionRow>
}

export const createRsiConvexBackingStore = (): RsiConvexBackingStore => ({
  loops: new Map<string, StoredConvexRsiLoopRow>(),
  promotions: new Map<string, StoredConvexRsiPromotionRow>()
})

const cloneLoopRow = (row: StoredConvexRsiLoopRow): StoredConvexRsiLoopRow => ({
  ...row,
  allowedLevers: [...row.allowedLevers],
  benchmark: {
    ...row.benchmark,
    forbiddenPathGlobs: [...row.benchmark.forbiddenPathGlobs]
  },
  budget: { ...row.budget }
})

const clonePromotionRow = (row: StoredConvexRsiPromotionRow): StoredConvexRsiPromotionRow => ({
  ...row
})

export const buildConvexLoopRowFromSpec = (
  spec: RsiLoopSpec,
  stats: RsiLoopMirrorRuntimeStats
): StoredConvexRsiLoopRow => ({
  loopId: spec.loopId,
  projectId: spec.projectId,
  teamId: spec.teamId,
  ownerAccountId: spec.ownerAccountId,
  slug: spec.slug,
  systemTag: spec.budget.systemTag,
  title: spec.title,
  goalStatement: spec.goalStatement,
  targetKind: spec.targetKind,
  allowedLevers: [...spec.allowedLevers],
  promotionMode: spec.promotionMode,
  confidentialityTier: spec.confidentialityTier,
  benchmark: {
    ...spec.benchmark,
    forbiddenPathGlobs: [...spec.benchmark.forbiddenPathGlobs]
  },
  budget: { ...spec.budget },
  baselineScoreBps: spec.baselineScoreBps,
  championScoreBps: spec.championScoreBps,
  championArtifactRef: spec.championArtifactRef,
  status: spec.status,
  periodSpendUsdMicros: Math.max(0, Math.trunc(stats.periodSpendUsdMicros)),
  totalPromotions: Math.max(0, Math.trunc(stats.totalPromotions)),
  totalExperiments: Math.max(0, Math.trunc(stats.totalExperiments)),
  highGapStreak: Math.max(0, Math.trunc(stats.highGapStreak)),
  activeExperimentId: stats.activeExperimentId,
  activeRung: stats.activeRung,
  revision: Math.max(0, Math.trunc(spec.revision)),
  createdAtMs: Math.max(0, Math.trunc(spec.createdAtMs)),
  updatedAtMs: Math.max(0, Math.trunc(spec.updatedAtMs))
})

export const buildConvexPromotionRowFromReceipt = (
  spec: RsiLoopSpec,
  receipt: RsiPromotionReceipt
): StoredConvexRsiPromotionRow => ({
  promotionId: receipt.promotionId,
  loopId: receipt.loopId,
  experimentId: receipt.claimId,
  lever: receipt.lever,
  baselineScoreBps: Math.trunc(spec.baselineScoreBps ?? receipt.previousScoreBps),
  previousChampionBps: Math.trunc(receipt.previousScoreBps),
  newChampionBps: Math.trunc(receipt.newChampionScoreBps),
  confirmDeltaBps: Math.trunc(receipt.confirmDeltaBps),
  pMcNemar: receipt.pMcNemarOneSided,
  spentUsdMicros: Math.max(0, Math.trunc(receipt.spentUsdMicros)),
  marginalRoiMicrosPerBps:
    receipt.costPerBasisPointMicros !== null ? Math.trunc(receipt.costPerBasisPointMicros) : null,
  artifactRef: receipt.promotedArtifactRef,
  createdAtMs: Math.max(0, Math.trunc(receipt.createdAtMs))
})

export const convexRowToRsiLoopSpec = (row: StoredConvexRsiLoopRow): RsiLoopSpec => ({
  loopId: row.loopId,
  projectId: row.projectId,
  teamId: row.teamId,
  ownerAccountId: row.ownerAccountId,
  slug: row.slug,
  title: row.title,
  goalStatement: row.goalStatement,
  targetKind: row.targetKind,
  allowedLevers: [...row.allowedLevers],
  promotionMode: row.promotionMode,
  confidentialityTier: row.confidentialityTier,
  benchmark: {
    ...row.benchmark,
    forbiddenPathGlobs: [...row.benchmark.forbiddenPathGlobs]
  },
  budget: { ...row.budget },
  baselineScoreBps: row.baselineScoreBps,
  championScoreBps: row.championScoreBps,
  championArtifactRef: row.championArtifactRef,
  status: row.status,
  revision: row.revision,
  createdAtMs: row.createdAtMs,
  updatedAtMs: row.updatedAtMs
})

export const convexRowToPromotionReceipt = (
  row: StoredConvexRsiPromotionRow,
  promotionMode: RsiPromotionMode
): RsiPromotionReceipt => ({
  schema: RSI_PROMOTION_RECEIPT_SCHEMA_ID,
  promotionId: row.promotionId,
  loopId: row.loopId,
  claimId: row.experimentId,
  lever: row.lever,
  promotionMode,
  admitted: true,
  reason: "promoted",
  previousScoreBps: row.previousChampionBps,
  newChampionScoreBps: row.newChampionBps,
  confirmDeltaBps: row.confirmDeltaBps,
  devDeltaBps: row.confirmDeltaBps,
  generalizationGapBps: 0,
  rescuesN01: 0,
  regressionsN10: 0,
  pMcNemarOneSided: row.pMcNemar,
  bootstrapLow95Bps: row.confirmDeltaBps,
  bootstrapHigh95Bps: row.confirmDeltaBps,
  efficiencyGainBps: 0,
  spentUsdMicros: row.spentUsdMicros,
  costPerBasisPointMicros: row.marginalRoiMicrosPerBps,
  promotedArtifactRef: row.artifactRef,
  createdAtMs: row.createdAtMs
})

export interface RsiConvexControlStoreApi {
  readonly mode: "memory" | "convex"
  readonly upsertLoop: (
    spec: RsiLoopSpec,
    stats: RsiLoopMirrorRuntimeStats
  ) => Effect.Effect<StoredConvexRsiLoopRow>
  readonly recordPromotion: (
    spec: RsiLoopSpec,
    receipt: RsiPromotionReceipt
  ) => Effect.Effect<StoredConvexRsiPromotionRow>
  readonly getLoopWithPromotions: (params: {
    readonly loopIdOrSlug: string
    readonly ownerAccountId?: string | undefined
    readonly projectId?: string | undefined
    readonly promotionLimit?: number | undefined
  }) => Effect.Effect<HydratedRsiLoopBundle | null>
  readonly listLoopsWithPromotions: (params: {
    readonly ownerAccountId?: string | undefined
    readonly projectId?: string | undefined
    readonly promotionLimit?: number | undefined
  }) => Effect.Effect<ReadonlyArray<HydratedRsiLoopBundle>>
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v)

const asString = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : fallback)
const asNullableString = (v: unknown): string | null => (typeof v === "string" ? v : null)
const asNumber = (v: unknown, fallback = 0): number =>
  typeof v === "number" && Number.isFinite(v) ? v : fallback
const asNullableNumber = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null

const mapRawConvexLoopDoc = (raw: Record<string, unknown>): StoredConvexRsiLoopRow | null => {
  const loopId = asString(raw["loopId"]).trim()
  if (loopId.length === 0) return null
  const benchRaw = isRecord(raw["benchmark"]) ? raw["benchmark"] : {}
  const budgetRaw = isRecord(raw["budget"]) ? raw["budget"] : {}
  const leversRaw = Array.isArray(raw["allowedLevers"]) ? raw["allowedLevers"] : []
  const globsRaw = Array.isArray(benchRaw["forbiddenPathGlobs"])
    ? benchRaw["forbiddenPathGlobs"]
    : []

  return {
    loopId,
    projectId: asString(raw["projectId"]),
    teamId: asNullableString(raw["teamId"]),
    ownerAccountId: asString(raw["ownerAccountId"]),
    slug: asString(raw["slug"]),
    systemTag: asString(raw["systemTag"]),
    title: asString(raw["title"]),
    goalStatement: asString(raw["goalStatement"]),
    targetKind: asString(raw["targetKind"], "custom") as RsiTargetKind,
    allowedLevers: leversRaw.filter((x): x is RsiLeverKind => typeof x === "string"),
    promotionMode: asString(raw["promotionMode"], "refinery_auto_merge") as RsiPromotionMode,
    confidentialityTier: asString(
      raw["confidentialityTier"],
      "standard_zdr"
    ) as RsiConfidentialityTier,
    benchmark: {
      benchmarkId: asString(benchRaw["benchmarkId"]),
      scaffoldId: asString(benchRaw["scaffoldId"]),
      direction: benchRaw["direction"] === "minimize" ? "minimize" : "maximize",
      unitLabel: asString(benchRaw["unitLabel"], "bps"),
      casesSha256: asString(benchRaw["casesSha256"]),
      scorerSha256: asString(benchRaw["scorerSha256"]),
      policySha256: asString(benchRaw["policySha256"]),
      devCaseCount: asNumber(benchRaw["devCaseCount"]),
      canaryCaseCount: asNumber(benchRaw["canaryCaseCount"]),
      confirmCaseCount: asNumber(benchRaw["confirmCaseCount"]),
      vaultCaseCount: asNumber(benchRaw["vaultCaseCount"]),
      confirmTrialsPerCase: asNumber(benchRaw["confirmTrialsPerCase"], 1),
      maxRepeatabilityCvBps: asNumber(benchRaw["maxRepeatabilityCvBps"], 500),
      forbiddenPathGlobs: globsRaw.filter((x): x is string => typeof x === "string")
    },
    budget: {
      systemTag: asString(budgetRaw["systemTag"], asString(raw["systemTag"])),
      monthlyCapUsdMicros: asNumber(budgetRaw["monthlyCapUsdMicros"]),
      minAccountFloorUsdMicros: asNumber(budgetRaw["minAccountFloorUsdMicros"]),
      maxExperimentUsdMicros: asNumber(budgetRaw["maxExperimentUsdMicros"]),
      maxConsecutiveFailures: asNumber(budgetRaw["maxConsecutiveFailures"], 5)
    },
    baselineScoreBps: asNullableNumber(raw["baselineScoreBps"]),
    championScoreBps: asNullableNumber(raw["championScoreBps"]),
    championArtifactRef: asNullableString(raw["championArtifactRef"]),
    status: asString(raw["status"], "draft") as RsiLoopStatus,
    periodSpendUsdMicros: asNumber(raw["periodSpendUsdMicros"]),
    totalPromotions: asNumber(raw["totalPromotions"]),
    totalExperiments: asNumber(raw["totalExperiments"]),
    highGapStreak: asNumber(raw["highGapStreak"]),
    activeExperimentId: asNullableString(raw["activeExperimentId"]),
    activeRung: asNullableString(raw["activeRung"]) as RsiRungId | null,
    revision: asNumber(raw["revision"]),
    createdAtMs: asNumber(raw["createdAtMs"]),
    updatedAtMs: asNumber(raw["updatedAtMs"])
  }
}

const mapRawConvexPromotionDoc = (
  raw: Record<string, unknown>
): StoredConvexRsiPromotionRow | null => {
  const promotionId = asString(raw["promotionId"]).trim()
  const loopId = asString(raw["loopId"]).trim()
  if (promotionId.length === 0 || loopId.length === 0) return null
  return {
    promotionId,
    loopId,
    experimentId: asString(raw["experimentId"]),
    lever: asString(raw["lever"], "L-A_prompt_context") as RsiLeverKind,
    baselineScoreBps: asNumber(raw["baselineScoreBps"]),
    previousChampionBps: asNumber(raw["previousChampionBps"]),
    newChampionBps: asNumber(raw["newChampionBps"]),
    confirmDeltaBps: asNumber(raw["confirmDeltaBps"]),
    pMcNemar: asNumber(raw["pMcNemar"], 1),
    spentUsdMicros: asNumber(raw["spentUsdMicros"]),
    marginalRoiMicrosPerBps: asNullableNumber(raw["marginalRoiMicrosPerBps"]),
    artifactRef: asNullableString(raw["artifactRef"]),
    createdAtMs: asNumber(raw["createdAtMs"])
  }
}

export const makeMemoryRsiConvexControlStore = (
  backing: RsiConvexBackingStore = createRsiConvexBackingStore()
): RsiConvexControlStoreApi => ({
  mode: "memory",
  upsertLoop: (spec, stats) =>
    Effect.sync(() => {
      const next = buildConvexLoopRowFromSpec(spec, stats)
      const prev = backing.loops.get(next.loopId)
      const merged: StoredConvexRsiLoopRow = prev
        ? {
            ...next,
            revision: Math.max(prev.revision, next.revision),
            updatedAtMs: Math.max(prev.updatedAtMs, next.updatedAtMs)
          }
        : next
      backing.loops.set(merged.loopId, cloneLoopRow(merged))
      return cloneLoopRow(merged)
    }),
  recordPromotion: (spec, receipt) =>
    Effect.sync(() => {
      const existing = backing.promotions.get(receipt.promotionId)
      if (existing) return clonePromotionRow(existing)
      const row = buildConvexPromotionRowFromReceipt(spec, receipt)
      backing.promotions.set(row.promotionId, clonePromotionRow(row))
      return clonePromotionRow(row)
    }),
  getLoopWithPromotions: ({ loopIdOrSlug, ownerAccountId, projectId, promotionLimit = 50 }) =>
    Effect.sync(() => {
      const clean = loopIdOrSlug.trim()
      if (clean.length === 0) return null
      let matched: StoredConvexRsiLoopRow | undefined
      for (const row of backing.loops.values()) {
        if (projectId !== undefined && row.projectId !== projectId) continue
        if (ownerAccountId !== undefined && row.ownerAccountId !== ownerAccountId) continue
        if (
          row.loopId === clean ||
          row.slug === clean ||
          row.systemTag === clean ||
          `rsi-shift-${row.slug}` === clean
        ) {
          matched = row
          break
        }
      }
      if (!matched) return null
      const promotions = [...backing.promotions.values()]
        .filter((p) => p.loopId === matched.loopId)
        .sort((a, b) => b.createdAtMs - a.createdAtMs)
        .slice(0, Math.max(1, Math.trunc(promotionLimit)))
        .map(clonePromotionRow)
      return { loop: cloneLoopRow(matched), promotions }
    }),
  listLoopsWithPromotions: ({ ownerAccountId, projectId, promotionLimit = 30 }) =>
    Effect.sync(() => {
      const matched = [...backing.loops.values()]
        .filter((row) => {
          if (projectId !== undefined && row.projectId !== projectId) return false
          if (ownerAccountId !== undefined && row.ownerAccountId !== ownerAccountId) return false
          return true
        })
        .sort((a, b) => b.updatedAtMs - a.updatedAtMs)
      const cap = Math.max(1, Math.trunc(promotionLimit))
      return matched.map((loop) => ({
        loop: cloneLoopRow(loop),
        promotions: [...backing.promotions.values()]
          .filter((p) => p.loopId === loop.loopId)
          .sort((a, b) => b.createdAtMs - a.createdAtMs)
          .slice(0, cap)
          .map(clonePromotionRow)
      }))
    })
})

export const makeConvexRsiConvexControlStore = (
  convex: ConvexAdminClientApi,
  backing?: RsiConvexBackingStore | undefined
): RsiConvexControlStoreApi => {
  const local = makeMemoryRsiConvexControlStore(backing)

  return {
    mode: "convex",
    upsertLoop: (spec, stats) =>
      Effect.gen(function* () {
        const stored = yield* local.upsertLoop(spec, stats)
        yield* convex
          .mutation("rsi:upsertRsiLoop", {
            loopId: stored.loopId,
            projectId: stored.projectId,
            teamId: stored.teamId,
            ownerAccountId: stored.ownerAccountId,
            slug: stored.slug,
            systemTag: stored.systemTag,
            title: stored.title,
            goalStatement: stored.goalStatement,
            targetKind: stored.targetKind,
            allowedLevers: [...stored.allowedLevers],
            promotionMode: stored.promotionMode,
            confidentialityTier: stored.confidentialityTier,
            benchmark: {
              ...stored.benchmark,
              forbiddenPathGlobs: [...stored.benchmark.forbiddenPathGlobs]
            },
            budget: { ...stored.budget },
            baselineScoreBps: stored.baselineScoreBps,
            championScoreBps: stored.championScoreBps,
            championArtifactRef: stored.championArtifactRef,
            status: stored.status,
            periodSpendUsdMicros: stored.periodSpendUsdMicros,
            totalPromotions: stored.totalPromotions,
            totalExperiments: stored.totalExperiments,
            highGapStreak: stored.highGapStreak,
            activeExperimentId: stored.activeExperimentId,
            activeRung: stored.activeRung,
            revision: stored.revision,
            createdAtMs: stored.createdAtMs,
            updatedAtMs: stored.updatedAtMs
          })
          .pipe(Effect.ignore)
        return stored
      }),
    recordPromotion: (spec, receipt) =>
      Effect.gen(function* () {
        const stored = yield* local.recordPromotion(spec, receipt)
        yield* convex
          .mutation("rsi:recordRsiPromotion", {
            promotionId: stored.promotionId,
            loopId: stored.loopId,
            experimentId: stored.experimentId,
            lever: stored.lever,
            baselineScoreBps: stored.baselineScoreBps,
            previousChampionBps: stored.previousChampionBps,
            newChampionBps: stored.newChampionBps,
            confirmDeltaBps: stored.confirmDeltaBps,
            pMcNemar: stored.pMcNemar,
            spentUsdMicros: stored.spentUsdMicros,
            marginalRoiMicrosPerBps: stored.marginalRoiMicrosPerBps,
            artifactRef: stored.artifactRef,
            createdAtMs: stored.createdAtMs
          })
          .pipe(Effect.ignore)
        return stored
      }),
    getLoopWithPromotions: (params) =>
      Effect.gen(function* () {
        const raw = yield* convex
          .query<Record<string, unknown> | null>("rsi:getRsiLoopInternal", {
            loopIdOrSlug: params.loopIdOrSlug,
            ...(params.ownerAccountId !== undefined
              ? { ownerAccountId: params.ownerAccountId }
              : {}),
            ...(params.projectId !== undefined ? { projectId: params.projectId } : {}),
            ...(params.promotionLimit !== undefined
              ? { promotionLimit: params.promotionLimit }
              : {})
          })
          .pipe(Effect.orElseSucceed(() => null))
        if (raw && isRecord(raw["loop"])) {
          const loop = mapRawConvexLoopDoc(raw["loop"])
          if (loop) {
            const rawPromos = Array.isArray(raw["promotions"]) ? raw["promotions"] : []
            const promotions: Array<StoredConvexRsiPromotionRow> = []
            for (const item of rawPromos) {
              if (!isRecord(item)) continue
              const mapped = mapRawConvexPromotionDoc(item)
              if (mapped) promotions.push(mapped)
            }
            return { loop, promotions }
          }
        }
        return yield* local.getLoopWithPromotions(params)
      }),
    listLoopsWithPromotions: (params) =>
      Effect.gen(function* () {
        const raw = yield* convex
          .query<Record<string, unknown> | null>("rsi:listRsiLoopsInternal", {
            ...(params.ownerAccountId !== undefined
              ? { ownerAccountId: params.ownerAccountId }
              : {}),
            ...(params.projectId !== undefined ? { projectId: params.projectId } : {}),
            ...(params.promotionLimit !== undefined
              ? { promotionLimit: params.promotionLimit }
              : {})
          })
          .pipe(Effect.orElseSucceed(() => null))
        if (raw && Array.isArray(raw["loops"])) {
          const rawPromos = Array.isArray(raw["promotions"]) ? raw["promotions"] : []
          const allPromotions: Array<StoredConvexRsiPromotionRow> = []
          for (const item of rawPromos) {
            if (!isRecord(item)) continue
            const mapped = mapRawConvexPromotionDoc(item)
            if (mapped) allPromotions.push(mapped)
          }
          const out: Array<HydratedRsiLoopBundle> = []
          for (const rawLoop of raw["loops"]) {
            if (!isRecord(rawLoop)) continue
            const loop = mapRawConvexLoopDoc(rawLoop)
            if (!loop) continue
            const promotions = allPromotions
              .filter((p) => p.loopId === loop.loopId)
              .sort((a, b) => b.createdAtMs - a.createdAtMs)
            out.push({ loop, promotions })
          }
          return out
        }
        return yield* local.listLoopsWithPromotions(params)
      })
  }
}

export class RsiConvexControlStore extends Context.Service<
  RsiConvexControlStore,
  RsiConvexControlStoreApi
>()("openagents/server/RsiConvexControlStore") {
  static readonly makeMemory = makeMemoryRsiConvexControlStore
  static readonly makeConvex = makeConvexRsiConvexControlStore

  static readonly layerMemory = (
    backing?: RsiConvexBackingStore
  ): Layer.Layer<RsiConvexControlStore> =>
    Layer.sync(RsiConvexControlStore, () =>
      RsiConvexControlStore.of(makeMemoryRsiConvexControlStore(backing))
    )

  static readonly layerFromEnv: Layer.Layer<RsiConvexControlStore> = Layer.sync(
    RsiConvexControlStore,
    () => {
      const env = resolveConvexAdminEnv()
      if (env !== null) {
        return RsiConvexControlStore.of(
          makeConvexRsiConvexControlStore(ConvexAdminClient.make(env))
        )
      }
      return RsiConvexControlStore.of(makeMemoryRsiConvexControlStore())
    }
  )
}
