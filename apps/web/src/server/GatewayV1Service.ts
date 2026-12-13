// Firm reason: 1 (Effect v4 service for OpenAgents Discount Inference Gateway catalog, usage receipts, auto-recharge, task budgets, experiments, feedback, and Pylon seller earnings — #14712 GW-01..GW-07).
import crypto from "node:crypto"
import { Clock, Context, Data, Effect, Layer, Ref } from "effect"
import {
  admitTaskBudget,
  computeModelDiscountPercent,
  evaluateGatewayPriceCeiling,
  findGatewayCatalogModel,
  formatPerMillionUsd6,
  formatUsdMicrosFixed6,
  GATEWAY_BASE_URL,
  GATEWAY_DEDICATED_UPSELL_MONTHLY_USD_MICROS,
  GATEWAY_MODEL_CATALOG,
  selectStickyExperimentVariant,
  settleTaskBudget,
  type GatewayCatalogModel,
  type GatewayExperimentVariant,
  type GatewayPriceCeiling
} from "@openagentsinc/shared/gateway.ts"
import { CreditLedgerService, type CreditLedgerServiceApi } from "./CreditLedgerService.ts"

export class GatewayV1Error extends Data.TaggedError("GatewayV1Error")<{
  readonly status: number
  readonly code: string
  readonly message: string
  readonly param?: string | null | undefined
}> {}

export interface GatewayUsageReceiptRecord {
  readonly requestId: string
  readonly accountId: string
  readonly teamId?: string | null | undefined
  readonly apiKeyId?: string | null | undefined
  readonly apiKeyLabel?: string | null | undefined
  readonly model: string
  readonly endpoint: string
  readonly status: "settled" | "failed"
  readonly promptTokens: number
  readonly completionTokens: number
  readonly cacheReadInputTokens: number
  readonly cacheWriteInputTokens: number
  readonly cacheReported: boolean
  readonly billedCostUsdMicros: number
  readonly listCostUsdMicros: number
  readonly savedUsdMicros: number
  readonly plane: 0 | 1 | 2 | 3 | 4 | null
  readonly atLevel: 1 | 2 | 3 | 4 | null
  readonly modelMerkleRoot: string | null
  readonly totalLatencyMs: number
  readonly timeToFirstTokenMs: number | null
  readonly routingOverheadMs: number | null
  readonly experimentSlug?: string | null | undefined
  readonly experimentVariant?: string | null | undefined
  readonly taskBudgetId?: string | null | undefined
  readonly sellerAccountId?: string | null | undefined
  readonly createdAtMs: number
  readonly completedAtMs: number
}

export interface GatewayAutoRechargeConfig {
  readonly accountId: string
  readonly enabled: boolean
  readonly thresholdUsdMicros: number
  readonly rechargeAmountUsdMicros: number
  readonly updatedAtMs: number
}

export interface GatewayTaskBudgetRecord {
  readonly budgetId: string
  readonly accountId: string
  readonly keyId: string
  readonly label: string
  readonly capUsdMicros: number
  readonly spentUsdMicros: number
  readonly reservedUsdMicros: number
  readonly status: "open" | "closed"
  readonly createdAtMs: number
  readonly updatedAtMs: number
  readonly closedAtMs: number | null
}

export interface GatewayExperimentRecord {
  readonly experimentId: string
  readonly accountId: string
  readonly slug: string
  readonly name: string
  readonly status: "running" | "paused"
  readonly variants: ReadonlyArray<GatewayExperimentVariant>
  readonly createdAtMs: number
  readonly updatedAtMs: number
}

export interface GatewayFeedbackRecord {
  readonly feedbackId: string
  readonly accountId: string
  readonly requestId: string
  readonly score: number
  readonly passed: boolean | null
  readonly comment: string | null
  readonly experimentSlug: string | null
  readonly experimentVariant: string | null
  readonly createdAtMs: number
}

export interface PylonSellerEarningRecord {
  readonly earningId: string
  readonly sellerAccountId: string
  readonly requestId: string
  readonly model: string
  readonly modelMerkleRoot: string | null
  readonly tokensServed: number
  readonly earnedUsdMicros: number
  readonly settledAtMs: number
}

interface GatewayV1MemoryState {
  readonly receipts: ReadonlyArray<GatewayUsageReceiptRecord>
  readonly reservedByAccountMicros: ReadonlyMap<string, number>
  readonly autoRechargeByAccount: ReadonlyMap<string, GatewayAutoRechargeConfig>
  readonly taskBudgetsById: ReadonlyMap<string, GatewayTaskBudgetRecord>
  readonly experimentsById: ReadonlyMap<string, GatewayExperimentRecord>
  readonly feedback: ReadonlyArray<GatewayFeedbackRecord>
  readonly sellerEarnings: ReadonlyArray<PylonSellerEarningRecord>
}

const formatCatalogModelWire = (m: GatewayCatalogModel): Record<string, unknown> => ({
  id: m.id,
  object: "model",
  type: m.modelType,
  provider_name: m.providerName,
  label: m.label,
  endpoint: m.endpoint,
  supported_endpoints: [...m.supportedEndpoints],
  aliases: [...m.aliases],
  context_length: m.contextLength,
  max_output_tokens: m.maxOutputTokens,
  discount_percent: computeModelDiscountPercent(m).toFixed(2),
  pricing: {
    currency: "USD",
    input_per_million: formatPerMillionUsd6(m.inputPerMillionMicros),
    output_per_million: formatPerMillionUsd6(m.outputPerMillionMicros),
    cache_read_input_per_million: formatPerMillionUsd6(m.cacheReadPerMillionMicros),
    cache_write_input_per_million: formatPerMillionUsd6(m.cacheWritePerMillionMicros)
  },
  reference_pricing: {
    currency: "USD",
    input_per_million: formatPerMillionUsd6(m.referenceInputPerMillionMicros),
    output_per_million: formatPerMillionUsd6(m.referenceOutputPerMillionMicros)
  },
  capabilities: {
    vision: m.supportsVision,
    reasoning: m.supportsReasoning,
    streaming: m.supportsStreaming,
    tools: m.supportsTools,
    zdr: m.zdr,
    prompt_cache_verified: m.promptCacheVerified,
    byok_supported: m.byokSupported
  },
  zero_data_retention: m.zdr,
  zero_data_retention_route: m.zdrRoute,
  at_level: m.atLevel,
  quantizations: [...m.verifiedQuantizations],
  model_merkle_root: m.modelMerkleRoot,
  planes: [...m.planes],
  updated_at: m.updatedAtIso
})

const computePricingVersionSha256 = (rows: ReadonlyArray<Record<string, unknown>>): string =>
  `sha256:${crypto.createHash("sha256").update(JSON.stringify(rows)).digest("hex")}`

const toUtcDateKey = (ms: number): string => new Date(ms).toISOString().slice(0, 10)

const enumerateUtcDates = (startMs: number, endMs: number): ReadonlyArray<string> => {
  const out: Array<string> = []
  const startDay = Date.UTC(
    new Date(startMs).getUTCFullYear(),
    new Date(startMs).getUTCMonth(),
    new Date(startMs).getUTCDate()
  )
  const endDay = Date.UTC(
    new Date(endMs).getUTCFullYear(),
    new Date(endMs).getUTCMonth(),
    new Date(endMs).getUTCDate()
  )
  const maxDays = 366
  for (let d = startDay, count = 0; d <= endDay && count < maxDays; d += 86_400_000, count++) {
    out.push(new Date(d).toISOString().slice(0, 10))
  }
  return out
}

export interface GatewayV1ServiceApi {
  readonly listCatalogModels: (filter?: {
    readonly type?: string | undefined
    readonly provider?: string | undefined
    readonly zdr?: boolean | undefined
    readonly streaming?: boolean | undefined
    readonly reasoning?: boolean | undefined
    readonly vision?: boolean | undefined
  }) => Effect.Effect<Record<string, unknown>>

  readonly listPricingChanges: (input: {
    readonly sinceIso: string
    readonly limit?: number | undefined
  }) => Effect.Effect<Record<string, unknown>, GatewayV1Error>

  readonly evaluateSupply: (input: {
    readonly modelId: string
    readonly ceiling: GatewayPriceCeiling
    readonly zdr?: boolean | undefined
    readonly quantizations?: ReadonlyArray<string> | null | undefined
    readonly requirePromptCache?: boolean | undefined
    readonly livePlanes?: ReadonlyArray<0 | 1 | 2 | 3 | 4> | undefined
  }) => Effect.Effect<Record<string, unknown>, GatewayV1Error>

  readonly getAccountBalance: (
    accountId: string
  ) => Effect.Effect<Record<string, unknown>>

  readonly getAutoRecharge: (
    accountId: string
  ) => Effect.Effect<Record<string, unknown>>

  readonly updateAutoRecharge: (
    accountId: string,
    input: {
      readonly enabled: boolean
      readonly thresholdUsd: number
      readonly rechargeAmountUsd: number
    }
  ) => Effect.Effect<Record<string, unknown>, GatewayV1Error>

  readonly recordUsageReceipt: (
    receipt: GatewayUsageReceiptRecord
  ) => Effect.Effect<void>

  readonly listUsageRequests: (input: {
    readonly accountId: string
    readonly startMs?: number | undefined
    readonly endMs?: number | undefined
    readonly apiKeyId?: string | undefined
    readonly limit?: number | undefined
    readonly cursor?: string | undefined
  }) => Effect.Effect<Record<string, unknown>>

  readonly getUsageDaily: (input: {
    readonly accountId: string
    readonly startMs?: number | undefined
    readonly endMs?: number | undefined
  }) => Effect.Effect<Record<string, unknown>>

  readonly getTeamSavings: (input: {
    readonly accountId: string
    readonly startMs?: number | undefined
    readonly endMs?: number | undefined
  }) => Effect.Effect<Record<string, unknown>>

  readonly createTaskBudget: (input: {
    readonly accountId: string
    readonly keyId: string
    readonly label?: string | undefined
    readonly capUsd: number
  }) => Effect.Effect<Record<string, unknown>, GatewayV1Error>

  readonly listTaskBudgets: (input: {
    readonly accountId: string
    readonly keyId?: string | undefined
  }) => Effect.Effect<Record<string, unknown>>

  readonly getTaskBudget: (input: {
    readonly accountId: string
    readonly keyId: string
    readonly budgetId: string
  }) => Effect.Effect<Record<string, unknown>, GatewayV1Error>

  readonly patchTaskBudget: (input: {
    readonly accountId: string
    readonly keyId: string
    readonly budgetId: string
    readonly label?: string | undefined
    readonly capUsd?: number | undefined
  }) => Effect.Effect<Record<string, unknown>, GatewayV1Error>

  readonly closeTaskBudget: (input: {
    readonly accountId: string
    readonly keyId: string
    readonly budgetId: string
  }) => Effect.Effect<Record<string, unknown>, GatewayV1Error>

  readonly holdTaskBudget: (input: {
    readonly accountId: string
    readonly budgetId: string
    readonly estMicros: number
  }) => Effect.Effect<{ readonly holdMicros: number }, GatewayV1Error>

  readonly settleTaskBudgetHold: (input: {
    readonly accountId: string
    readonly budgetId: string
    readonly holdMicros: number
    readonly actualMicros: number
  }) => Effect.Effect<void>

  readonly createExperiment: (input: {
    readonly accountId: string
    readonly slug: string
    readonly name?: string | undefined
    readonly variants: ReadonlyArray<GatewayExperimentVariant>
  }) => Effect.Effect<Record<string, unknown>, GatewayV1Error>

  readonly listExperiments: (accountId: string) => Effect.Effect<Record<string, unknown>>

  readonly getExperiment: (
    accountId: string,
    experimentId: string
  ) => Effect.Effect<Record<string, unknown>, GatewayV1Error>

  readonly resolveExperimentVariant: (input: {
    readonly accountId: string
    readonly slug: string
    readonly endUser: string | null
  }) => Effect.Effect<{
    readonly experimentId: string
    readonly slug: string
    readonly variant: GatewayExperimentVariant
  } | null>

  readonly recordFeedback: (input: {
    readonly accountId: string
    readonly requestId: string
    readonly score: number
    readonly passed?: boolean | undefined
    readonly comment?: string | undefined
  }) => Effect.Effect<Record<string, unknown>, GatewayV1Error>

  readonly getSellerEarnings: (
    sellerAccountId: string
  ) => Effect.Effect<Record<string, unknown>>
}

const formatTaskBudgetWire = (b: GatewayTaskBudgetRecord): Record<string, unknown> => {
  const remainingMicros = Math.max(0, b.capUsdMicros - b.spentUsdMicros - b.reservedUsdMicros)
  return {
    id: b.budgetId,
    object: "task_budget",
    key_id: b.keyId,
    label: b.label,
    status: b.status,
    currency: "USD",
    cap_usd: formatUsdMicrosFixed6(b.capUsdMicros),
    spent_usd: formatUsdMicrosFixed6(b.spentUsdMicros),
    reserved_usd: formatUsdMicrosFixed6(b.reservedUsdMicros),
    remaining_usd: formatUsdMicrosFixed6(remainingMicros),
    created_at: new Date(b.createdAtMs).toISOString(),
    updated_at: new Date(b.updatedAtMs).toISOString(),
    closed_at: b.closedAtMs !== null ? new Date(b.closedAtMs).toISOString() : null
  }
}

export class GatewayV1Service extends Context.Service<GatewayV1Service, GatewayV1ServiceApi>()(
  "openagents/GatewayV1Service"
) {
  static readonly make = (deps: {
    readonly creditLedger?: CreditLedgerServiceApi | null | undefined
  }): Effect.Effect<GatewayV1ServiceApi> =>
    Effect.gen(function*() {
      const stateRef = yield* Ref.make<GatewayV1MemoryState>({
        receipts: [],
        reservedByAccountMicros: new Map(),
        autoRechargeByAccount: new Map(),
        taskBudgetsById: new Map(),
        experimentsById: new Map(),
        feedback: [],
        sellerEarnings: []
      })

      const listCatalogModels: GatewayV1ServiceApi["listCatalogModels"] = (filter) =>
        Effect.gen(function*() {
          const nowMs = yield* Clock.currentTimeMillis
          let models = [...GATEWAY_MODEL_CATALOG]
          if (filter?.type) {
            const t = filter.type.trim().toLowerCase()
            models = models.filter((m) => m.modelType === t)
          }
          if (filter?.provider) {
            const p = filter.provider.trim().toLowerCase()
            models = models.filter((m) => m.providerName.toLowerCase().includes(p))
          }
          if (filter?.zdr === true) {
            models = models.filter((m) => m.zdr)
          }
          if (filter?.streaming === true) {
            models = models.filter((m) => m.supportsStreaming)
          }
          if (filter?.reasoning === true) {
            models = models.filter((m) => m.supportsReasoning)
          }
          if (filter?.vision === true) {
            models = models.filter((m) => m.supportsVision)
          }
          const data = models.map(formatCatalogModelWire)
          const pricingVersion = computePricingVersionSha256(data)
          const latestUpdated =
            models.reduce((acc, m) => (m.updatedAtIso > acc ? m.updatedAtIso : acc), "") ||
            new Date(nowMs).toISOString()
          return {
            object: "list",
            base_url: GATEWAY_BASE_URL,
            pricing_version: pricingVersion,
            pricing_checked_at: new Date(nowMs).toISOString(),
            pricing_updated_at: latestUpdated,
            data,
            models: data
          }
        })

      const listPricingChanges: GatewayV1ServiceApi["listPricingChanges"] = (input) =>
        Effect.gen(function*() {
          const parsedSince = Date.parse(input.sinceIso)
          if (!Number.isFinite(parsedSince)) {
            return yield* Effect.fail(
              new GatewayV1Error({
                status: 400,
                code: "invalid_since",
                param: "since",
                message: "Query parameter `since` must be a valid RFC 3339 timestamp."
              })
            )
          }
          const nowMs = yield* Clock.currentTimeMillis
          const allWire = GATEWAY_MODEL_CATALOG.map(formatCatalogModelWire)
          const pricingVersion = computePricingVersionSha256(allWire)
          const limit = Math.min(100, Math.max(1, Math.trunc(input.limit ?? 100)))
          const changed = GATEWAY_MODEL_CATALOG.filter(
            (m) => Date.parse(m.updatedAtIso) >= parsedSince
          ).slice(0, limit)
          return {
            object: "pricing.changes",
            pricing_version: pricingVersion,
            pricing_checked_at: new Date(nowMs).toISOString(),
            pricing_updated_at:
              changed[0]?.updatedAtIso ??
              GATEWAY_MODEL_CATALOG[0]?.updatedAtIso ??
              new Date(nowMs).toISOString(),
            data: changed.map((m) => ({
              model_id: m.id,
              change_type: "updated",
              changed_at: m.updatedAtIso,
              model: formatCatalogModelWire(m)
            })),
            has_more: false,
            next_cursor: null
          }
        })

      const evaluateSupply: GatewayV1ServiceApi["evaluateSupply"] = (input) =>
        Effect.gen(function*() {
          const model = findGatewayCatalogModel(input.modelId)
          if (!model) {
            return yield* Effect.fail(
              new GatewayV1Error({
                status: 404,
                code: "model_not_found",
                param: "model",
                message: `Model "${input.modelId}" was not found in the OpenAgents catalog.`
              })
            )
          }
          const allowedPlanes = input.livePlanes ? new Set(input.livePlanes) : null
          const planeNames: Readonly<Record<number, string>> = {
            0: "plane_0_owned_local",
            1: "plane_1_cloud_tee",
            2: "plane_2_cloud_tpu",
            3: "plane_3_pylon_swarm",
            4: "plane_4_authorized_frontier"
          }
          const eligiblePlanes: Array<number> = []
          for (const plane of model.planes) {
            if (allowedPlanes && !allowedPlanes.has(plane)) continue
            const planeZdr = plane === 0 || plane === 1 || (plane === 3 && model.zdr)
            if (input.zdr && !planeZdr) continue
            if (input.requirePromptCache && !model.promptCacheVerified) continue
            if (input.quantizations && input.quantizations.length > 0) {
              const allowedQ = new Set(input.quantizations.map((q) => q.toLowerCase()))
              if (!model.verifiedQuantizations.some((q) => allowedQ.has(q.toLowerCase()))) continue
            }
            const offerIn = plane === 0 ? 0 : model.inputPerMillionMicros
            const offerOut = plane === 0 ? 0 : model.outputPerMillionMicros
            const clears = evaluateGatewayPriceCeiling({
              listInputPerMillionMicros: model.referenceInputPerMillionMicros,
              listOutputPerMillionMicros: model.referenceOutputPerMillionMicros,
              offerInputPerMillionMicros: offerIn,
              offerOutputPerMillionMicros: offerOut,
              ceiling: input.ceiling
            })
            if (!clears) continue
            eligiblePlanes.push(plane)
          }

          const minDisc = input.ceiling.minDiscountPercent ?? 0
          const keepBps = 10_000 - Math.round(minDisc * 100)
          const maxIn =
            input.ceiling.maxInputPerMillionMicros ??
            Math.floor((model.referenceInputPerMillionMicros * keepBps) / 10_000)
          const maxOut =
            input.ceiling.maxOutputPerMillionMicros ??
            Math.floor((model.referenceOutputPerMillionMicros * keepBps) / 10_000)

          return {
            object: "model.supply",
            model: model.id,
            min_discount_percent: minDisc,
            zdr: Boolean(input.zdr),
            list_input_per_million: formatPerMillionUsd6(model.referenceInputPerMillionMicros),
            list_output_per_million: formatPerMillionUsd6(model.referenceOutputPerMillionMicros),
            max_input_per_million: formatPerMillionUsd6(maxIn),
            max_output_per_million: formatPerMillionUsd6(maxOut),
            candidate_count: eligiblePlanes.length,
            candidates: eligiblePlanes.map((p) => planeNames[p] ?? `plane_${p}`),
            planes: eligiblePlanes,
            verified_quantizations: [...model.verifiedQuantizations],
            model_merkle_root: model.modelMerkleRoot,
            prompt_cache_verified: model.promptCacheVerified
          }
        })

      const getAccountBalance: GatewayV1ServiceApi["getAccountBalance"] = (accountId) =>
        Effect.gen(function*() {
          const state = yield* Ref.get(stateRef)
          const summary = deps.creditLedger
            ? yield* deps.creditLedger.getAccountSummary(accountId)
            : null
          const balanceMicros = summary?.balanceUsdMicros ?? 0
          const reservedMicros = state.reservedByAccountMicros.get(accountId) ?? 0
          const availableMicros = Math.max(0, balanceMicros - reservedMicros)
          const autoRecharge = state.autoRechargeByAccount.get(accountId) ?? null
          return {
            object: "account.balance",
            currency: "USD",
            balance_usd: Number((balanceMicros / 1_000_000).toFixed(6)),
            available_usd: Number((availableMicros / 1_000_000).toFixed(6)),
            reserved_usd: Number((reservedMicros / 1_000_000).toFixed(6)),
            balance_usd_micros: balanceMicros,
            available_usd_micros: availableMicros,
            reserved_usd_micros: reservedMicros,
            auto_recharge_enabled: autoRecharge?.enabled ?? false,
            threshold_usd: autoRecharge
              ? Number((autoRecharge.thresholdUsdMicros / 1_000_000).toFixed(2))
              : 10,
            recharge_amount_usd: autoRecharge
              ? Number((autoRecharge.rechargeAmountUsdMicros / 1_000_000).toFixed(2))
              : 25
          }
        })

      const getAutoRecharge: GatewayV1ServiceApi["getAutoRecharge"] = (accountId) =>
        Effect.gen(function*() {
          const state = yield* Ref.get(stateRef)
          const cfg = state.autoRechargeByAccount.get(accountId)
          return {
            object: "account.auto_recharge",
            currency: "USD",
            enabled: cfg?.enabled ?? false,
            threshold_usd: cfg ? Number((cfg.thresholdUsdMicros / 1_000_000).toFixed(2)) : 10,
            recharge_amount_usd: cfg
              ? Number((cfg.rechargeAmountUsdMicros / 1_000_000).toFixed(2))
              : 25,
            updated_at: cfg ? new Date(cfg.updatedAtMs).toISOString() : null
          }
        })

      const updateAutoRecharge: GatewayV1ServiceApi["updateAutoRecharge"] = (accountId, input) =>
        Effect.gen(function*() {
          if (
            !Number.isFinite(input.thresholdUsd) ||
            input.thresholdUsd < 0 ||
            input.thresholdUsd > 10_000
          ) {
            return yield* Effect.fail(
              new GatewayV1Error({
                status: 400,
                code: "invalid_threshold",
                param: "threshold_usd",
                message: "threshold_usd must be between $0 and $10,000."
              })
            )
          }
          if (
            !Number.isFinite(input.rechargeAmountUsd) ||
            input.rechargeAmountUsd < 5 ||
            input.rechargeAmountUsd > 1_000
          ) {
            return yield* Effect.fail(
              new GatewayV1Error({
                status: 400,
                code: "invalid_recharge_amount",
                param: "recharge_amount_usd",
                message: "recharge_amount_usd must be between $5 and $1,000."
              })
            )
          }
          const nowMs = yield* Clock.currentTimeMillis
          const cfg: GatewayAutoRechargeConfig = {
            accountId,
            enabled: input.enabled,
            thresholdUsdMicros: Math.round(input.thresholdUsd * 1_000_000),
            rechargeAmountUsdMicros: Math.round(input.rechargeAmountUsd * 1_000_000),
            updatedAtMs: nowMs
          }
          yield* Ref.update(stateRef, (cur) => {
            const next = new Map(cur.autoRechargeByAccount)
            next.set(accountId, cfg)
            return { ...cur, autoRechargeByAccount: next }
          })
          return {
            object: "account.auto_recharge",
            currency: "USD",
            enabled: cfg.enabled,
            threshold_usd: Number((cfg.thresholdUsdMicros / 1_000_000).toFixed(2)),
            recharge_amount_usd: Number((cfg.rechargeAmountUsdMicros / 1_000_000).toFixed(2)),
            updated_at: new Date(cfg.updatedAtMs).toISOString()
          }
        })

      const recordUsageReceipt: GatewayV1ServiceApi["recordUsageReceipt"] = (receipt) =>
        Ref.update(stateRef, (cur) => {
          const nextReceipts = [receipt, ...cur.receipts].slice(0, 10_000)
          let nextEarnings = cur.sellerEarnings
          if (
            receipt.status === "settled" &&
            receipt.plane === 3 &&
            receipt.sellerAccountId &&
            receipt.billedCostUsdMicros > 0
          ) {
            // 80% seller payout share on verified Plane 3 Pylon Swarm turns
            const sellerMicros = Math.floor((receipt.billedCostUsdMicros * 80) / 100)
            const earning: PylonSellerEarningRecord = {
              earningId: `earn_${crypto.randomBytes(8).toString("hex")}`,
              sellerAccountId: receipt.sellerAccountId,
              requestId: receipt.requestId,
              model: receipt.model,
              modelMerkleRoot: receipt.modelMerkleRoot,
              tokensServed: receipt.promptTokens + receipt.completionTokens,
              earnedUsdMicros: sellerMicros,
              settledAtMs: receipt.completedAtMs
            }
            nextEarnings = [earning, ...cur.sellerEarnings].slice(0, 10_000)
          }
          return { ...cur, receipts: nextReceipts, sellerEarnings: nextEarnings }
        })

      const listUsageRequests: GatewayV1ServiceApi["listUsageRequests"] = (input) =>
        Effect.gen(function*() {
          const state = yield* Ref.get(stateRef)
          const limit = Math.min(100, Math.max(1, Math.trunc(input.limit ?? 100)))
          const cursorMs = input.cursor ? Number(input.cursor) : null
          const filtered = state.receipts.filter((r) => {
            if (r.accountId !== input.accountId) return false
            if (input.startMs !== undefined && r.createdAtMs < input.startMs) return false
            if (input.endMs !== undefined && r.createdAtMs >= input.endMs) return false
            if (input.apiKeyId && r.apiKeyId !== input.apiKeyId) return false
            if (cursorMs !== null && Number.isFinite(cursorMs) && r.createdAtMs >= cursorMs) {
              return false
            }
            return true
          })
          const page = filtered.slice(0, limit)
          const hasMore = filtered.length > limit
          const nextCursor = hasMore ? String(page[page.length - 1]?.createdAtMs ?? "") : null
          return {
            object: "list",
            scope: "account",
            data: page.map((r) => ({
              request_id: r.requestId,
              api_key_id: r.apiKeyId ?? null,
              api_key_name: r.apiKeyLabel ?? null,
              model: r.model,
              endpoint: r.endpoint,
              status: r.status,
              prompt_tokens: r.promptTokens,
              completion_tokens: r.completionTokens,
              cache_read_input_tokens: r.cacheReadInputTokens,
              cache_write_input_tokens: r.cacheWriteInputTokens,
              total_tokens: r.promptTokens + r.completionTokens,
              billed_cost_usd:
                r.status === "settled" ? formatUsdMicrosFixed6(r.billedCostUsdMicros) : null,
              list_cost_usd:
                r.status === "settled" ? formatUsdMicrosFixed6(r.listCostUsdMicros) : null,
              saved_usd: r.status === "settled" ? formatUsdMicrosFixed6(r.savedUsdMicros) : null,
              currency: "USD",
              plane: r.plane,
              at_level: r.atLevel,
              model_merkle_root: r.modelMerkleRoot,
              total_latency_ms: r.totalLatencyMs,
              time_to_first_token_ms: r.timeToFirstTokenMs,
              routing_overhead_ms: r.routingOverheadMs,
              experiment_slug: r.experimentSlug ?? null,
              experiment_variant: r.experimentVariant ?? null,
              created_at: new Date(r.createdAtMs).toISOString(),
              completed_at: new Date(r.completedAtMs).toISOString()
            })),
            has_more: hasMore,
            next_cursor: nextCursor
          }
        })

      const getUsageDaily: GatewayV1ServiceApi["getUsageDaily"] = (input) =>
        Effect.gen(function*() {
          const nowMs = yield* Clock.currentTimeMillis
          const endMs = input.endMs ?? nowMs
          const startMs = input.startMs ?? endMs - 29 * 86_400_000
          const state = yield* Ref.get(stateRef)
          const inWindow = state.receipts.filter(
            (r) => r.accountId === input.accountId && r.createdAtMs >= startMs && r.createdAtMs <= endMs
          )

          interface DayAcc {
            requestCount: number
            settledCount: number
            spendMicros: number
            savedMicros: number
            promptTokens: number
            cachedTokens: number
            cacheReportedCount: number
          }
          const byDate = new Map<string, DayAcc>()
          for (const d of enumerateUtcDates(startMs, endMs)) {
            byDate.set(d, {
              requestCount: 0,
              settledCount: 0,
              spendMicros: 0,
              savedMicros: 0,
              promptTokens: 0,
              cachedTokens: 0,
              cacheReportedCount: 0
            })
          }

          let totalRequests = 0
          let settledRequests = 0
          let spendMicros = 0
          let savedMicros = 0
          let promptTokens = 0
          let cachedTokens = 0
          let cacheReportedCount = 0

          for (const r of inWindow) {
            const key = toUtcDateKey(r.createdAtMs)
            const acc = byDate.get(key)
            totalRequests += 1
            if (acc) acc.requestCount += 1
            if (r.status === "settled") {
              settledRequests += 1
              spendMicros += r.billedCostUsdMicros
              savedMicros += r.savedUsdMicros
              promptTokens += r.promptTokens
              if (r.cacheReported) {
                cacheReportedCount += 1
                cachedTokens += r.cacheReadInputTokens
              }
              if (acc) {
                acc.settledCount += 1
                acc.spendMicros += r.billedCostUsdMicros
                acc.savedMicros += r.savedUsdMicros
                acc.promptTokens += r.promptTokens
                if (r.cacheReported) {
                  acc.cacheReportedCount += 1
                  acc.cachedTokens += r.cacheReadInputTokens
                }
              }
            }
          }

          const computeCacheHitPct = (
            reportedCount: number,
            totalPrompt: number,
            totalCached: number
          ): number | null => {
            if (reportedCount === 0 || totalPrompt === 0) return null
            return Number(((totalCached / totalPrompt) * 100).toFixed(1))
          }

          return {
            object: "usage.daily",
            scope: "account",
            currency: "USD",
            start_at: new Date(startMs).toISOString(),
            end_at: new Date(endMs).toISOString(),
            total_requests: totalRequests,
            settled_requests: settledRequests,
            spend_usd: formatUsdMicrosFixed6(spendMicros),
            saved_usd: formatUsdMicrosFixed6(savedMicros),
            prompt_tokens: promptTokens,
            cached_tokens: cachedTokens,
            cache_reported_request_count: cacheReportedCount,
            cache_hit_pct: computeCacheHitPct(cacheReportedCount, promptTokens, cachedTokens),
            daily_spend: Array.from(byDate.entries()).map(([date, acc]) => ({
              date,
              request_count: acc.requestCount,
              settled_request_count: acc.settledCount,
              spend_usd: formatUsdMicrosFixed6(acc.spendMicros),
              saved_usd: formatUsdMicrosFixed6(acc.savedMicros),
              prompt_tokens: acc.promptTokens,
              cached_tokens: acc.cachedTokens,
              cache_reported_request_count: acc.cacheReportedCount,
              cache_hit_pct: computeCacheHitPct(
                acc.cacheReportedCount,
                acc.promptTokens,
                acc.cachedTokens
              )
            }))
          }
        })

      const getTeamSavings: GatewayV1ServiceApi["getTeamSavings"] = (input) =>
        Effect.gen(function*() {
          const nowMs = yield* Clock.currentTimeMillis
          const endMs = input.endMs ?? nowMs
          const startMs = input.startMs ?? endMs - 30 * 86_400_000
          const state = yield* Ref.get(stateRef)
          const settled = state.receipts.filter(
            (r) =>
              r.accountId === input.accountId &&
              r.status === "settled" &&
              r.createdAtMs >= startMs &&
              r.createdAtMs <= endMs
          )

          let billedMicros = 0
          let listMicros = 0
          let savedMicros = 0
          const byModel = new Map<
            string,
            { requests: number; billedMicros: number; listMicros: number; savedMicros: number }
          >()
          const byKey = new Map<
            string,
            { keyId: string; requests: number; billedMicros: number; savedMicros: number }
          >()

          for (const r of settled) {
            billedMicros += r.billedCostUsdMicros
            listMicros += r.listCostUsdMicros
            savedMicros += r.savedUsdMicros

            const mAcc = byModel.get(r.model) ?? {
              requests: 0,
              billedMicros: 0,
              listMicros: 0,
              savedMicros: 0
            }
            mAcc.requests += 1
            mAcc.billedMicros += r.billedCostUsdMicros
            mAcc.listMicros += r.listCostUsdMicros
            mAcc.savedMicros += r.savedUsdMicros
            byModel.set(r.model, mAcc)

            const kId = r.apiKeyId ?? "session"
            const kAcc = byKey.get(kId) ?? {
              keyId: kId,
              requests: 0,
              billedMicros: 0,
              savedMicros: 0
            }
            kAcc.requests += 1
            kAcc.billedMicros += r.billedCostUsdMicros
            kAcc.savedMicros += r.savedUsdMicros
            byKey.set(kId, kAcc)
          }

          // Trailing 30-day spend for GW-07 Serverless -> Dedicated Fleet upsell signal
          const trailing30Start = nowMs - 30 * 86_400_000
          const trailing30BilledMicros = state.receipts
            .filter(
              (r) =>
                r.accountId === input.accountId &&
                r.status === "settled" &&
                r.createdAtMs >= trailing30Start
            )
            .reduce((acc, r) => acc + r.billedCostUsdMicros, 0)

          const dedicatedRecommended =
            trailing30BilledMicros >= GATEWAY_DEDICATED_UPSELL_MONTHLY_USD_MICROS
          const estDedicatedSavingsMicros = dedicatedRecommended
            ? Math.floor(trailing30BilledMicros * 0.35)
            : 0

          const discountPct =
            listMicros > 0 ? Number(((savedMicros / listMicros) * 100).toFixed(2)) : 0

          return {
            object: "usage.team_savings",
            currency: "USD",
            start_at: new Date(startMs).toISOString(),
            end_at: new Date(endMs).toISOString(),
            settled_requests: settled.length,
            billed_usd: formatUsdMicrosFixed6(billedMicros),
            list_usd: formatUsdMicrosFixed6(listMicros),
            saved_usd: formatUsdMicrosFixed6(savedMicros),
            discount_pct: discountPct,
            trailing_30d_spend_usd: formatUsdMicrosFixed6(trailing30BilledMicros),
            dedicated_slice_recommended: dedicatedRecommended,
            estimated_dedicated_monthly_savings_usd: formatUsdMicrosFixed6(
              estDedicatedSavingsMicros
            ),
            by_model: Array.from(byModel.entries()).map(([model, v]) => ({
              model,
              requests: v.requests,
              billed_usd: formatUsdMicrosFixed6(v.billedMicros),
              list_usd: formatUsdMicrosFixed6(v.listMicros),
              saved_usd: formatUsdMicrosFixed6(v.savedMicros),
              discount_pct:
                v.listMicros > 0 ? Number(((v.savedMicros / v.listMicros) * 100).toFixed(2)) : 0
            })),
            by_key: Array.from(byKey.values()).map((k) => ({
              api_key_id: k.keyId,
              requests: k.requests,
              billed_usd: formatUsdMicrosFixed6(k.billedMicros),
              saved_usd: formatUsdMicrosFixed6(k.savedMicros)
            }))
          }
        })

      const createTaskBudget: GatewayV1ServiceApi["createTaskBudget"] = (input) =>
        Effect.gen(function*() {
          if (!Number.isFinite(input.capUsd) || input.capUsd <= 0 || input.capUsd > 100_000) {
            return yield* Effect.fail(
              new GatewayV1Error({
                status: 400,
                code: "invalid_cap_usd",
                param: "cap_usd",
                message: "cap_usd must be a positive number up to $100,000."
              })
            )
          }
          const nowMs = yield* Clock.currentTimeMillis
          const budgetId = `tb_${crypto.randomBytes(8).toString("hex")}`
          const rec: GatewayTaskBudgetRecord = {
            budgetId,
            accountId: input.accountId,
            keyId: input.keyId,
            label: (input.label ?? "").trim() || "Task budget",
            capUsdMicros: Math.round(input.capUsd * 1_000_000),
            spentUsdMicros: 0,
            reservedUsdMicros: 0,
            status: "open",
            createdAtMs: nowMs,
            updatedAtMs: nowMs,
            closedAtMs: null
          }
          yield* Ref.update(stateRef, (cur) => {
            const next = new Map(cur.taskBudgetsById)
            next.set(budgetId, rec)
            return { ...cur, taskBudgetsById: next }
          })
          return formatTaskBudgetWire(rec)
        })

      const listTaskBudgets: GatewayV1ServiceApi["listTaskBudgets"] = (input) =>
        Effect.gen(function*() {
          const state = yield* Ref.get(stateRef)
          const rows = Array.from(state.taskBudgetsById.values())
            .filter(
              (b) =>
                b.accountId === input.accountId &&
                (input.keyId === undefined || b.keyId === input.keyId)
            )
            .sort((a, b) => b.createdAtMs - a.createdAtMs)
          return {
            object: "list",
            data: rows.map(formatTaskBudgetWire)
          }
        })

      const lookupOwnedTaskBudget = (
        accountId: string,
        keyId: string,
        budgetId: string
      ): Effect.Effect<GatewayTaskBudgetRecord, GatewayV1Error> =>
        Effect.gen(function*() {
          const state = yield* Ref.get(stateRef)
          const b = state.taskBudgetsById.get(budgetId)
          if (!b || b.accountId !== accountId || (keyId !== "self" && b.keyId !== keyId)) {
            return yield* Effect.fail(
              new GatewayV1Error({
                status: 404,
                code: "task_budget_not_found",
                message: `Task budget "${budgetId}" was not found.`
              })
            )
          }
          return b
        })

      const getTaskBudget: GatewayV1ServiceApi["getTaskBudget"] = (input) =>
        lookupOwnedTaskBudget(input.accountId, input.keyId, input.budgetId).pipe(
          Effect.map(formatTaskBudgetWire)
        )

      const patchTaskBudget: GatewayV1ServiceApi["patchTaskBudget"] = (input) =>
        Effect.gen(function*() {
          const existing = yield* lookupOwnedTaskBudget(
            input.accountId,
            input.keyId,
            input.budgetId
          )
          if (existing.status === "closed") {
            return yield* Effect.fail(
              new GatewayV1Error({
                status: 409,
                code: "task_budget_closed",
                message: "Cannot modify a closed task budget."
              })
            )
          }
          let nextCap = existing.capUsdMicros
          if (input.capUsd !== undefined) {
            if (!Number.isFinite(input.capUsd) || input.capUsd <= 0 || input.capUsd > 100_000) {
              return yield* Effect.fail(
                new GatewayV1Error({
                  status: 400,
                  code: "invalid_cap_usd",
                  param: "cap_usd",
                  message: "cap_usd must be a positive number up to $100,000."
                })
              )
            }
            nextCap = Math.round(input.capUsd * 1_000_000)
          }
          const nowMs = yield* Clock.currentTimeMillis
          const updated: GatewayTaskBudgetRecord = {
            ...existing,
            label: input.label !== undefined ? input.label.trim() || existing.label : existing.label,
            capUsdMicros: nextCap,
            updatedAtMs: nowMs
          }
          yield* Ref.update(stateRef, (cur) => {
            const next = new Map(cur.taskBudgetsById)
            next.set(updated.budgetId, updated)
            return { ...cur, taskBudgetsById: next }
          })
          return formatTaskBudgetWire(updated)
        })

      const closeTaskBudget: GatewayV1ServiceApi["closeTaskBudget"] = (input) =>
        Effect.gen(function*() {
          const existing = yield* lookupOwnedTaskBudget(
            input.accountId,
            input.keyId,
            input.budgetId
          )
          const nowMs = yield* Clock.currentTimeMillis
          const closed: GatewayTaskBudgetRecord = {
            ...existing,
            status: "closed",
            closedAtMs: existing.closedAtMs ?? nowMs,
            updatedAtMs: nowMs
          }
          yield* Ref.update(stateRef, (cur) => {
            const next = new Map(cur.taskBudgetsById)
            next.set(closed.budgetId, closed)
            return { ...cur, taskBudgetsById: next }
          })
          return formatTaskBudgetWire(closed)
        })

      const holdTaskBudget: GatewayV1ServiceApi["holdTaskBudget"] = (input) =>
        Effect.gen(function*() {
          const state = yield* Ref.get(stateRef)
          const existing = state.taskBudgetsById.get(input.budgetId)
          if (!existing || existing.accountId !== input.accountId) {
            return yield* Effect.fail(
              new GatewayV1Error({
                status: 404,
                code: "task_budget_not_found",
                param: "X-OA-Task-Budget",
                message: `Task budget "${input.budgetId}" was not found.`
              })
            )
          }
          const verdict = admitTaskBudget({
            capMicros: existing.capUsdMicros,
            spentMicros: existing.spentUsdMicros,
            reservedMicros: existing.reservedUsdMicros,
            estMicros: input.estMicros,
            isClosed: existing.status === "closed"
          })
          if (verdict !== "allow") {
            return yield* Effect.fail(
              new GatewayV1Error({
                status: 402,
                code: "task_budget_exceeded",
                param: "X-OA-Task-Budget",
                message: `Task budget "${existing.budgetId}" is closed or has insufficient remaining USD cap.`
              })
            )
          }
          const nowMs = yield* Clock.currentTimeMillis
          yield* Ref.update(stateRef, (cur) => {
            const latest = cur.taskBudgetsById.get(input.budgetId)
            if (!latest) return cur
            const next = new Map(cur.taskBudgetsById)
            next.set(input.budgetId, {
              ...latest,
              reservedUsdMicros: latest.reservedUsdMicros + Math.max(0, Math.trunc(input.estMicros)),
              updatedAtMs: nowMs
            })
            return { ...cur, taskBudgetsById: next }
          })
          return { holdMicros: Math.max(0, Math.trunc(input.estMicros)) }
        })

      const settleTaskBudgetHold: GatewayV1ServiceApi["settleTaskBudgetHold"] = (input) =>
        Effect.gen(function*() {
          const nowMs = yield* Clock.currentTimeMillis
          yield* Ref.update(stateRef, (cur) => {
            const latest = cur.taskBudgetsById.get(input.budgetId)
            if (!latest || latest.accountId !== input.accountId) return cur
            const res = settleTaskBudget({
              capMicros: latest.capUsdMicros,
              spentMicros: latest.spentUsdMicros,
              reservedMicros: latest.reservedUsdMicros,
              holdMicros: Math.min(latest.reservedUsdMicros, Math.max(0, Math.trunc(input.holdMicros))),
              actualMicros: Math.max(0, Math.trunc(input.actualMicros))
            })
            if (!res.ok) return cur
            const next = new Map(cur.taskBudgetsById)
            next.set(input.budgetId, {
              ...latest,
              spentUsdMicros: res.newSpentMicros,
              reservedUsdMicros: res.newReservedMicros,
              updatedAtMs: nowMs
            })
            return { ...cur, taskBudgetsById: next }
          })
        })

      const createExperiment: GatewayV1ServiceApi["createExperiment"] = (input) =>
        Effect.gen(function*() {
          const slug = input.slug.trim().toLowerCase()
          if (!/^[a-z0-9][a-z0-9_-]{1,63}$/.test(slug)) {
            return yield* Effect.fail(
              new GatewayV1Error({
                status: 400,
                code: "invalid_experiment_slug",
                param: "slug",
                message: "Experiment slug must be 2–64 lowercase alphanumeric, dash, or underscore characters."
              })
            )
          }
          if (input.variants.length < 2) {
            return yield* Effect.fail(
              new GatewayV1Error({
                status: 400,
                code: "invalid_variants",
                param: "variants",
                message: "An experiment requires at least 2 variants."
              })
            )
          }
          const nowMs = yield* Clock.currentTimeMillis
          const experimentId = `exp_${crypto.randomBytes(8).toString("hex")}`
          const rec: GatewayExperimentRecord = {
            experimentId,
            accountId: input.accountId,
            slug,
            name: (input.name ?? "").trim() || slug,
            status: "running",
            variants: [...input.variants],
            createdAtMs: nowMs,
            updatedAtMs: nowMs
          }
          yield* Ref.update(stateRef, (cur) => {
            const next = new Map(cur.experimentsById)
            next.set(experimentId, rec)
            return { ...cur, experimentsById: next }
          })
          return {
            id: rec.experimentId,
            object: "experiment",
            slug: rec.slug,
            name: rec.name,
            status: rec.status,
            variants: rec.variants,
            created_at: new Date(rec.createdAtMs).toISOString()
          }
        })

      const formatExperimentWithStats = (
        exp: GatewayExperimentRecord,
        state: GatewayV1MemoryState
      ): Record<string, unknown> => {
        const variantStats = exp.variants.map((v) => {
          const reqs = state.receipts.filter(
            (r) =>
              r.accountId === exp.accountId &&
              r.experimentSlug === exp.slug &&
              r.experimentVariant === v.name &&
              r.status === "settled"
          )
          const fbs = state.feedback.filter(
            (f) =>
              f.accountId === exp.accountId &&
              f.experimentSlug === exp.slug &&
              f.experimentVariant === v.name
          )
          const spendMicros = reqs.reduce((acc, r) => acc + r.billedCostUsdMicros, 0)
          const savedMicros = reqs.reduce((acc, r) => acc + r.savedUsdMicros, 0)
          const avgScore =
            fbs.length > 0
              ? Number((fbs.reduce((a, f) => a + f.score, 0) / fbs.length).toFixed(2))
              : null
          const passChecked = fbs.filter((f) => f.passed !== null)
          const passRate =
            passChecked.length > 0
              ? Number(
                  ((passChecked.filter((f) => f.passed === true).length / passChecked.length) * 100).toFixed(1)
                )
              : null
          return {
            ...v,
            requests: reqs.length,
            spend_usd: formatUsdMicrosFixed6(spendMicros),
            saved_usd: formatUsdMicrosFixed6(savedMicros),
            feedback_count: fbs.length,
            avg_score: avgScore,
            deterministic_pass_rate_pct: passRate
          }
        })
        return {
          id: exp.experimentId,
          object: "experiment",
          slug: exp.slug,
          name: exp.name,
          status: exp.status,
          variants: variantStats,
          created_at: new Date(exp.createdAtMs).toISOString()
        }
      }

      const listExperiments: GatewayV1ServiceApi["listExperiments"] = (accountId) =>
        Effect.gen(function*() {
          const state = yield* Ref.get(stateRef)
          const exps = Array.from(state.experimentsById.values())
            .filter((e) => e.accountId === accountId)
            .sort((a, b) => b.createdAtMs - a.createdAtMs)
          return {
            object: "list",
            data: exps.map((e) => formatExperimentWithStats(e, state))
          }
        })

      const getExperiment: GatewayV1ServiceApi["getExperiment"] = (accountId, experimentId) =>
        Effect.gen(function*() {
          const state = yield* Ref.get(stateRef)
          const exp =
            state.experimentsById.get(experimentId) ??
            Array.from(state.experimentsById.values()).find(
              (e) => e.accountId === accountId && e.slug === experimentId
            )
          if (!exp || exp.accountId !== accountId) {
            return yield* Effect.fail(
              new GatewayV1Error({
                status: 404,
                code: "experiment_not_found",
                message: `Experiment "${experimentId}" was not found.`
              })
            )
          }
          return formatExperimentWithStats(exp, state)
        })

      const resolveExperimentVariant: GatewayV1ServiceApi["resolveExperimentVariant"] = (input) =>
        Effect.gen(function*() {
          const state = yield* Ref.get(stateRef)
          const slug = input.slug.trim().toLowerCase()
          const exp = Array.from(state.experimentsById.values()).find(
            (e) => e.accountId === input.accountId && e.slug === slug && e.status === "running"
          )
          if (!exp) return null
          const stickyKey = input.endUser || input.accountId
          const variant = selectStickyExperimentVariant(exp.slug, stickyKey, exp.variants)
          if (!variant) return null
          return { experimentId: exp.experimentId, slug: exp.slug, variant }
        })

      const recordFeedback: GatewayV1ServiceApi["recordFeedback"] = (input) =>
        Effect.gen(function*() {
          if (!Number.isFinite(input.score) || input.score < 1 || input.score > 5) {
            return yield* Effect.fail(
              new GatewayV1Error({
                status: 400,
                code: "invalid_score",
                param: "score",
                message: "score must be a number between 1 and 5."
              })
            )
          }
          const nowMs = yield* Clock.currentTimeMillis
          const state = yield* Ref.get(stateRef)
          const matchedReq = state.receipts.find(
            (r) => r.accountId === input.accountId && r.requestId === input.requestId
          )
          const rec: GatewayFeedbackRecord = {
            feedbackId: `fb_${crypto.randomBytes(8).toString("hex")}`,
            accountId: input.accountId,
            requestId: input.requestId,
            score: input.score,
            passed: input.passed ?? null,
            comment: input.comment?.trim() || null,
            experimentSlug: matchedReq?.experimentSlug ?? null,
            experimentVariant: matchedReq?.experimentVariant ?? null,
            createdAtMs: nowMs
          }
          yield* Ref.update(stateRef, (cur) => ({
            ...cur,
            feedback: [rec, ...cur.feedback].slice(0, 10_000)
          }))
          return {
            id: rec.feedbackId,
            object: "feedback",
            request_id: rec.requestId,
            score: rec.score,
            passed: rec.passed,
            comment: rec.comment,
            experiment_slug: rec.experimentSlug,
            experiment_variant: rec.experimentVariant,
            created_at: new Date(rec.createdAtMs).toISOString()
          }
        })

      const getSellerEarnings: GatewayV1ServiceApi["getSellerEarnings"] = (sellerAccountId) =>
        Effect.gen(function*() {
          const state = yield* Ref.get(stateRef)
          const rows = state.sellerEarnings.filter((e) => e.sellerAccountId === sellerAccountId)
          let totalMicros = 0
          let totalTokens = 0
          const byModel = new Map<
            string,
            { requests: number; tokens: number; earnedMicros: number; merkleRoot: string | null }
          >()
          for (const e of rows) {
            totalMicros += e.earnedUsdMicros
            totalTokens += e.tokensServed
            const acc = byModel.get(e.model) ?? {
              requests: 0,
              tokens: 0,
              earnedMicros: 0,
              merkleRoot: e.modelMerkleRoot
            }
            acc.requests += 1
            acc.tokens += e.tokensServed
            acc.earnedMicros += e.earnedUsdMicros
            byModel.set(e.model, acc)
          }
          return {
            object: "pylon.seller_earnings",
            currency: "USD",
            seller_account_id: sellerAccountId,
            total_requests: rows.length,
            total_tokens_served: totalTokens,
            total_earned_usd: formatUsdMicrosFixed6(totalMicros),
            total_earned_usd_micros: totalMicros,
            payout_model: "verified_pylon_compute",
            by_model: Array.from(byModel.entries()).map(([model, v]) => ({
              model,
              requests: v.requests,
              tokens_served: v.tokens,
              earned_usd: formatUsdMicrosFixed6(v.earnedMicros),
              model_merkle_root: v.merkleRoot
            }))
          }
        })

      return GatewayV1Service.of({
        listCatalogModels,
        listPricingChanges,
        evaluateSupply,
        getAccountBalance,
        getAutoRecharge,
        updateAutoRecharge,
        recordUsageReceipt,
        listUsageRequests,
        getUsageDaily,
        getTeamSavings,
        createTaskBudget,
        listTaskBudgets,
        getTaskBudget,
        patchTaskBudget,
        closeTaskBudget,
        holdTaskBudget,
        settleTaskBudgetHold,
        createExperiment,
        listExperiments,
        getExperiment,
        resolveExperimentVariant,
        recordFeedback,
        getSellerEarnings
      })
    })

  static readonly layer: Layer.Layer<GatewayV1Service, never, never> = Layer.effect(
    GatewayV1Service,
    Effect.gen(function*() {
      const creditLedgerOpt = yield* Effect.serviceOption(CreditLedgerService)
      return yield* GatewayV1Service.make({
        creditLedger: creditLedgerOpt._tag === "Some" ? creditLedgerOpt.value : null
      })
    })
  )
}
