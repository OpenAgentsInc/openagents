/**
 * Domain D5 Gateway v1 SQL Store (`gateway_usage_receipts`, `gateway_auto_recharge`,
 * `gateway_task_budgets` — `#15133`).
 *
 * Enforces `spent_usd_micros + reserved_usd_micros <= cap_usd_micros` and
 * `spent_usd_micros <= cap_usd_micros` via `SERIALIZABLE` SQL transactions and
 * atomic conditional `UPDATE ... WHERE ... RETURNING *` statements across both
 * `sqlite://:memory:` and PostgreSQL 17.
 */
import type { DbApi } from "@openagentsinc/server-core/server"
import { Effect } from "effect"
import {
  decodeRowFromSql,
  gatewayAutoRechargeTable,
  gatewayTaskBudgetsTable,
  gatewayUsageReceiptsTable
} from "../../db/index.ts"
import {
  D5_MIGRATIONS,
  ensureDomainMigrations,
  upsertDomainDoc
} from "./dbBootstrap.ts"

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

export interface GatewayV1StoreResult<T> {
  readonly ok: boolean
  readonly code?: string | undefined
  readonly value: T | null
}

export interface GatewayV1Store {
  readonly backend: "effuse" | "memory"
  readonly recordUsageReceipt: (receipt: GatewayUsageReceiptRecord) => Effect.Effect<void>
  readonly listUsageReceiptsByAccount: (
    accountId: string,
    limit?: number
  ) => Effect.Effect<ReadonlyArray<GatewayUsageReceiptRecord>>
  readonly getAutoRecharge: (
    accountId: string
  ) => Effect.Effect<GatewayAutoRechargeConfig | null>
  readonly upsertAutoRecharge: (
    cfg: GatewayAutoRechargeConfig
  ) => Effect.Effect<GatewayAutoRechargeConfig>
  readonly createTaskBudget: (
    rec: GatewayTaskBudgetRecord
  ) => Effect.Effect<GatewayTaskBudgetRecord>
  readonly listTaskBudgets: (
    accountId: string,
    keyId?: string
  ) => Effect.Effect<ReadonlyArray<GatewayTaskBudgetRecord>>
  readonly getTaskBudget: (budgetId: string) => Effect.Effect<GatewayTaskBudgetRecord | null>
  readonly patchTaskBudget: (args: {
    readonly accountId: string
    readonly keyId: string
    readonly budgetId: string
    readonly label?: string | undefined
    readonly capUsdMicros?: number | undefined
    readonly updatedAtMs: number
  }) => Effect.Effect<GatewayV1StoreResult<GatewayTaskBudgetRecord>>
  readonly closeTaskBudget: (args: {
    readonly accountId: string
    readonly keyId: string
    readonly budgetId: string
    readonly nowMs: number
  }) => Effect.Effect<GatewayV1StoreResult<GatewayTaskBudgetRecord>>
  readonly holdTaskBudget: (args: {
    readonly accountId: string
    readonly budgetId: string
    readonly estMicros: number
    readonly nowMs: number
  }) => Effect.Effect<{
    readonly ok: boolean
    readonly code?: string | undefined
    readonly holdMicros: number
  }>
  readonly settleTaskBudgetHold: (args: {
    readonly accountId: string
    readonly budgetId: string
    readonly holdMicros: number
    readonly actualMicros: number
    readonly nowMs: number
  }) => Effect.Effect<void>
  readonly settleStreamingBudgetDelta: (args: {
    readonly accountId: string
    readonly budgetId: string
    readonly deltaMicros: number
    readonly nowMs: number
  }) => Effect.Effect<{
    readonly ok: boolean
    readonly code?: string | undefined
    readonly settledMicros: number
    readonly remainingMicros: number
  }>
}

const decodeTaskBudgetRow = (raw: Record<string, unknown>): GatewayTaskBudgetRecord => {
  const doc = decodeRowFromSql<Record<string, unknown>>(gatewayTaskBudgetsTable, raw)
  return {
    budgetId: String(doc["budgetId"]),
    accountId: String(doc["accountId"]),
    keyId: String(doc["keyId"]),
    label: String(doc["label"]),
    capUsdMicros: Number(doc["capUsdMicros"]),
    spentUsdMicros: Number(doc["spentUsdMicros"]),
    reservedUsdMicros: Number(doc["reservedUsdMicros"]),
    status: doc["status"] === "closed" ? "closed" : "open",
    createdAtMs: Number(doc["createdAtMs"]),
    updatedAtMs: Number(doc["updatedAtMs"]),
    closedAtMs:
      doc["closedAtMs"] === null || doc["closedAtMs"] === undefined
        ? null
        : Number(doc["closedAtMs"])
  }
}

const decodeReceiptRow = (raw: Record<string, unknown>): GatewayUsageReceiptRecord => {
  const doc = decodeRowFromSql<Record<string, unknown>>(gatewayUsageReceiptsTable, raw)
  return {
    requestId: String(doc["requestId"]),
    accountId: String(doc["accountId"]),
    teamId: doc["teamId"] === null || doc["teamId"] === undefined ? null : String(doc["teamId"]),
    apiKeyId:
      doc["apiKeyId"] === null || doc["apiKeyId"] === undefined ? null : String(doc["apiKeyId"]),
    apiKeyLabel:
      doc["apiKeyLabel"] === null || doc["apiKeyLabel"] === undefined
        ? null
        : String(doc["apiKeyLabel"]),
    model: String(doc["model"]),
    endpoint: String(doc["endpoint"]),
    status: doc["status"] === "failed" ? "failed" : "settled",
    promptTokens: Number(doc["promptTokens"]),
    completionTokens: Number(doc["completionTokens"]),
    cacheReadInputTokens: Number(doc["cacheReadInputTokens"]),
    cacheWriteInputTokens: Number(doc["cacheWriteInputTokens"]),
    cacheReported: Boolean(doc["cacheReported"]),
    billedCostUsdMicros: Number(doc["billedCostUsdMicros"]),
    listCostUsdMicros: Number(doc["listCostUsdMicros"]),
    savedUsdMicros: Number(doc["savedUsdMicros"]),
    plane:
      doc["plane"] === null || doc["plane"] === undefined
        ? null
        : (Number(doc["plane"]) as 0 | 1 | 2 | 3 | 4),
    atLevel:
      doc["atLevel"] === null || doc["atLevel"] === undefined
        ? null
        : (Number(doc["atLevel"]) as 1 | 2 | 3 | 4),
    modelMerkleRoot:
      doc["modelMerkleRoot"] === null || doc["modelMerkleRoot"] === undefined
        ? null
        : String(doc["modelMerkleRoot"]),
    totalLatencyMs: Number(doc["totalLatencyMs"]),
    timeToFirstTokenMs:
      doc["timeToFirstTokenMs"] === null || doc["timeToFirstTokenMs"] === undefined
        ? null
        : Number(doc["timeToFirstTokenMs"]),
    routingOverheadMs:
      doc["routingOverheadMs"] === null || doc["routingOverheadMs"] === undefined
        ? null
        : Number(doc["routingOverheadMs"]),
    experimentSlug:
      doc["experimentSlug"] === null || doc["experimentSlug"] === undefined
        ? null
        : String(doc["experimentSlug"]),
    experimentVariant:
      doc["experimentVariant"] === null || doc["experimentVariant"] === undefined
        ? null
        : String(doc["experimentVariant"]),
    taskBudgetId:
      doc["taskBudgetId"] === null || doc["taskBudgetId"] === undefined
        ? null
        : String(doc["taskBudgetId"]),
    sellerAccountId:
      doc["sellerAccountId"] === null || doc["sellerAccountId"] === undefined
        ? null
        : String(doc["sellerAccountId"]),
    createdAtMs: Number(doc["createdAtMs"]),
    completedAtMs: Number(doc["completedAtMs"])
  }
}

export const makeGatewayV1EffuseStore = (options: {
  readonly db: DbApi
  readonly backend?: "effuse" | "memory" | undefined
}): GatewayV1Store => {
  const { db } = options
  const q = db.quoteIdent
  const ensureReady = ensureDomainMigrations(db, D5_MIGRATIONS).pipe(Effect.ignore)

  const getTaskBudgetInternal = (budgetId: string): Effect.Effect<GatewayTaskBudgetRecord | null> =>
    Effect.gen(function* () {
      yield* ensureReady
      const rows = yield* db
        .query<Record<string, unknown>>(
          `SELECT * FROM ${q("gateway_task_budgets")} WHERE ${q("budget_id")} = ? LIMIT 1`,
          [budgetId.trim()],
          { role: "write" }
        )
        .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Record<string, unknown>>))
      const row = rows[0]
      return row ? decodeTaskBudgetRow(row) : null
    })

  return {
    backend: options.backend ?? "effuse",

    recordUsageReceipt: (receipt) =>
      Effect.gen(function* () {
        yield* ensureReady
        const rowId = `gurc_${receipt.requestId.trim()}`
        yield* upsertDomainDoc(
          db,
          gatewayUsageReceiptsTable,
          {
            _id: rowId,
            _creationTime: receipt.createdAtMs,
            requestId: receipt.requestId.trim(),
            accountId: receipt.accountId,
            teamId: receipt.teamId ?? null,
            apiKeyId: receipt.apiKeyId ?? null,
            apiKeyLabel: receipt.apiKeyLabel ?? null,
            model: receipt.model,
            endpoint: receipt.endpoint,
            status: receipt.status,
            promptTokens: Math.max(0, Math.trunc(receipt.promptTokens)),
            completionTokens: Math.max(0, Math.trunc(receipt.completionTokens)),
            cacheReadInputTokens: Math.max(0, Math.trunc(receipt.cacheReadInputTokens)),
            cacheWriteInputTokens: Math.max(0, Math.trunc(receipt.cacheWriteInputTokens)),
            cacheReported: Boolean(receipt.cacheReported),
            billedCostUsdMicros: Math.max(0, Math.trunc(receipt.billedCostUsdMicros)),
            listCostUsdMicros: Math.max(0, Math.trunc(receipt.listCostUsdMicros)),
            savedUsdMicros: Math.max(0, Math.trunc(receipt.savedUsdMicros)),
            plane: receipt.plane,
            atLevel: receipt.atLevel,
            modelMerkleRoot: receipt.modelMerkleRoot,
            totalLatencyMs: receipt.totalLatencyMs,
            timeToFirstTokenMs: receipt.timeToFirstTokenMs,
            routingOverheadMs: receipt.routingOverheadMs,
            experimentSlug: receipt.experimentSlug ?? null,
            experimentVariant: receipt.experimentVariant ?? null,
            taskBudgetId: receipt.taskBudgetId ?? null,
            sellerAccountId: receipt.sellerAccountId ?? null,
            createdAtMs: Math.round(receipt.createdAtMs),
            completedAtMs: Math.round(receipt.completedAtMs)
          },
          { nowMs: receipt.completedAtMs }
        ).pipe(Effect.ignore)
      }),

    listUsageReceiptsByAccount: (accountId, limit) =>
      Effect.gen(function* () {
        yield* ensureReady
        const cap =
          limit !== undefined && Number.isFinite(limit) && limit > 0
            ? Math.min(10_000, Math.trunc(limit))
            : 10_000
        const rows = yield* db
          .query<Record<string, unknown>>(
            `SELECT * FROM ${q("gateway_usage_receipts")} WHERE ${q("account_id")} = ? ORDER BY ${q("created_at_ms")} DESC, ${q("id")} DESC LIMIT ?`,
            [accountId, cap]
          )
          .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Record<string, unknown>>))
        return rows.map(decodeReceiptRow)
      }),

    getAutoRecharge: (accountId) =>
      Effect.gen(function* () {
        yield* ensureReady
        const rows = yield* db
          .query<Record<string, unknown>>(
            `SELECT * FROM ${q("gateway_auto_recharge")} WHERE ${q("account_id")} = ? LIMIT 1`,
            [accountId]
          )
          .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Record<string, unknown>>))
        const row = rows[0]
        if (!row) return null
        const doc = decodeRowFromSql<Record<string, unknown>>(gatewayAutoRechargeTable, row)
        return {
          accountId: String(doc["accountId"]),
          enabled: Boolean(doc["enabled"]),
          thresholdUsdMicros: Number(doc["thresholdUsdMicros"]),
          rechargeAmountUsdMicros: Number(doc["rechargeAmountUsdMicros"]),
          updatedAtMs: Number(doc["updatedAtMs"])
        }
      }),

    upsertAutoRecharge: (cfg) =>
      Effect.gen(function* () {
        yield* ensureReady
        const rowId = `garc_${cfg.accountId.trim()}`
        yield* upsertDomainDoc(
          db,
          gatewayAutoRechargeTable,
          {
            _id: rowId,
            _creationTime: cfg.updatedAtMs,
            accountId: cfg.accountId,
            enabled: cfg.enabled,
            thresholdUsdMicros: Math.trunc(cfg.thresholdUsdMicros),
            rechargeAmountUsdMicros: Math.trunc(cfg.rechargeAmountUsdMicros),
            updatedAtMs: Math.round(cfg.updatedAtMs)
          },
          { nowMs: cfg.updatedAtMs }
        ).pipe(Effect.ignore)
        return cfg
      }),

    createTaskBudget: (rec) =>
      Effect.gen(function* () {
        yield* ensureReady
        yield* upsertDomainDoc(
          db,
          gatewayTaskBudgetsTable,
          {
            _id: `gtbg_${rec.budgetId.trim()}`,
            _creationTime: rec.createdAtMs,
            budgetId: rec.budgetId.trim(),
            accountId: rec.accountId,
            keyId: rec.keyId,
            label: rec.label,
            capUsdMicros: Math.trunc(rec.capUsdMicros),
            spentUsdMicros: Math.trunc(rec.spentUsdMicros),
            reservedUsdMicros: Math.trunc(rec.reservedUsdMicros),
            status: rec.status,
            createdAtMs: Math.round(rec.createdAtMs),
            updatedAtMs: Math.round(rec.updatedAtMs),
            closedAtMs: rec.closedAtMs
          },
          { nowMs: rec.createdAtMs }
        ).pipe(Effect.ignore)
        return rec
      }),

    listTaskBudgets: (accountId, keyId) =>
      Effect.gen(function* () {
        yield* ensureReady
        const rows =
          keyId !== undefined
            ? yield* db
                .query<Record<string, unknown>>(
                  `SELECT * FROM ${q("gateway_task_budgets")} WHERE ${q("account_id")} = ? AND ${q("key_id")} = ? ORDER BY ${q("created_at_ms")} DESC`,
                  [accountId, keyId],
                  { role: "write" }
                )
                .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Record<string, unknown>>))
            : yield* db
                .query<Record<string, unknown>>(
                  `SELECT * FROM ${q("gateway_task_budgets")} WHERE ${q("account_id")} = ? ORDER BY ${q("created_at_ms")} DESC`,
                  [accountId],
                  { role: "write" }
                )
                .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Record<string, unknown>>))
        return rows.map(decodeTaskBudgetRow)
      }),

    getTaskBudget: getTaskBudgetInternal,

    patchTaskBudget: (args) =>
      Effect.gen(function* () {
        yield* ensureReady
        return yield* db
          .transaction(
            Effect.gen(function* () {
              const existing = yield* getTaskBudgetInternal(args.budgetId)
              if (
                !existing ||
                existing.accountId !== args.accountId ||
                (args.keyId !== "self" && existing.keyId !== args.keyId)
              ) {
                return { ok: false, code: "task_budget_not_found", value: null }
              }
              if (existing.status === "closed") {
                return { ok: false, code: "task_budget_closed", value: null }
              }
              const nextLabel =
                args.label !== undefined ? args.label.trim() || existing.label : existing.label
              const nextCap =
                args.capUsdMicros !== undefined
                  ? Math.trunc(args.capUsdMicros)
                  : existing.capUsdMicros
              const updatedRows = yield* db.query<Record<string, unknown>>(
                `UPDATE ${q("gateway_task_budgets")}
                 SET ${q("label")} = ?,
                     ${q("cap_usd_micros")} = ?,
                     ${q("updated_at_ms")} = ?
                 WHERE ${q("budget_id")} = ? AND ${q("account_id")} = ? AND ${q("status")} = 'open'
                 RETURNING *`,
                [nextLabel, nextCap, Math.round(args.updatedAtMs), args.budgetId.trim(), args.accountId],
                { role: "write" }
              )
              const row = updatedRows[0]
              if (!row) {
                return { ok: false, code: "task_budget_closed", value: null }
              }
              return { ok: true, value: decodeTaskBudgetRow(row) }
            }),
            { isolationLevel: "serializable", maxConflictRetries: 8 }
          )
          .pipe(
            Effect.orElseSucceed(
              (): GatewayV1StoreResult<GatewayTaskBudgetRecord> => ({
                ok: false,
                code: "store_unavailable",
                value: null
              })
            )
          )
      }),

    closeTaskBudget: (args) =>
      Effect.gen(function* () {
        yield* ensureReady
        return yield* db
          .transaction(
            Effect.gen(function* () {
              const existing = yield* getTaskBudgetInternal(args.budgetId)
              if (
                !existing ||
                existing.accountId !== args.accountId ||
                (args.keyId !== "self" && existing.keyId !== args.keyId)
              ) {
                return { ok: false, code: "task_budget_not_found", value: null }
              }
              const closedAt = existing.closedAtMs ?? Math.round(args.nowMs)
              const updatedRows = yield* db.query<Record<string, unknown>>(
                `UPDATE ${q("gateway_task_budgets")}
                 SET ${q("status")} = 'closed',
                     ${q("closed_at_ms")} = ?,
                     ${q("updated_at_ms")} = ?
                 WHERE ${q("budget_id")} = ? AND ${q("account_id")} = ?
                 RETURNING *`,
                [closedAt, Math.round(args.nowMs), args.budgetId.trim(), args.accountId],
                { role: "write" }
              )
              const row = updatedRows[0]
              return row
                ? { ok: true, value: decodeTaskBudgetRow(row) }
                : { ok: false, code: "task_budget_not_found", value: null }
            }),
            { isolationLevel: "serializable", maxConflictRetries: 8 }
          )
          .pipe(
            Effect.orElseSucceed(
              (): GatewayV1StoreResult<GatewayTaskBudgetRecord> => ({
                ok: false,
                code: "store_unavailable",
                value: null
              })
            )
          )
      }),

    holdTaskBudget: (args) =>
      Effect.gen(function* () {
        yield* ensureReady
        const safeEst = Math.max(0, Math.trunc(args.estMicros))
        const cleanBudgetId = args.budgetId.trim()
        return yield* db
          .transaction(
            Effect.gen(function* () {
              const updatedRows = yield* db.query<Record<string, unknown>>(
                `UPDATE ${q("gateway_task_budgets")}
                 SET ${q("reserved_usd_micros")} = ${q("reserved_usd_micros")} + ?,
                     ${q("updated_at_ms")} = ?
                 WHERE ${q("budget_id")} = ?
                   AND ${q("account_id")} = ?
                   AND ${q("status")} = 'open'
                   AND ${q("cap_usd_micros")} > 0
                   AND ${q("spent_usd_micros")} >= 0
                   AND ${q("reserved_usd_micros")} >= 0
                   AND (${q("spent_usd_micros")} + ${q("reserved_usd_micros")} + ?) <= ${q("cap_usd_micros")}
                 RETURNING *`,
                [safeEst, Math.round(args.nowMs), cleanBudgetId, args.accountId, safeEst],
                { role: "write" }
              )
              if (updatedRows.length > 0) {
                return { ok: true as const, holdMicros: safeEst }
              }
              const existing = yield* getTaskBudgetInternal(cleanBudgetId)
              if (!existing || existing.accountId !== args.accountId) {
                return { ok: false as const, code: "task_budget_not_found", holdMicros: 0 }
              }
              return { ok: false as const, code: "task_budget_exceeded", holdMicros: 0 }
            }),
            { isolationLevel: "serializable", maxConflictRetries: 12 }
          )
          .pipe(
            Effect.orElseSucceed(() => ({
              ok: false as const,
              code: "task_budget_exceeded",
              holdMicros: 0
            }))
          )
      }),

    settleTaskBudgetHold: (args) =>
      Effect.gen(function* () {
        yield* ensureReady
        const safeHold = Math.max(0, Math.trunc(args.holdMicros))
        const safeActual = Math.max(0, Math.trunc(args.actualMicros))
        const cleanBudgetId = args.budgetId.trim()
        yield* db
          .transaction(
            Effect.gen(function* () {
              const existing = yield* getTaskBudgetInternal(cleanBudgetId)
              if (!existing || existing.accountId !== args.accountId || existing.capUsdMicros <= 0) {
                return
              }
              const releasedHold = Math.min(existing.reservedUsdMicros, safeHold)
              const nextReserved = existing.reservedUsdMicros - releasedHold
              const maxAllowedDelta = Math.max(
                0,
                existing.capUsdMicros - existing.spentUsdMicros - nextReserved
              )
              const boundedDelta = Math.min(safeActual, maxAllowedDelta)
              yield* db.exec(
                `UPDATE ${q("gateway_task_budgets")}
                 SET ${q("spent_usd_micros")} = ${q("spent_usd_micros")} + ?,
                     ${q("reserved_usd_micros")} = ${q("reserved_usd_micros")} - ?,
                     ${q("updated_at_ms")} = ?
                 WHERE ${q("budget_id")} = ?
                   AND ${q("account_id")} = ?
                   AND ${q("reserved_usd_micros")} >= ?
                   AND (${q("spent_usd_micros")} + ${q("reserved_usd_micros")} - ? + ?) <= ${q("cap_usd_micros")}`,
                [
                  boundedDelta,
                  releasedHold,
                  Math.round(args.nowMs),
                  cleanBudgetId,
                  args.accountId,
                  releasedHold,
                  releasedHold,
                  boundedDelta
                ],
                { role: "write" }
              )
            }),
            { isolationLevel: "serializable", maxConflictRetries: 12 }
          )
          .pipe(Effect.ignore)
      }),

    settleStreamingBudgetDelta: (args) =>
      Effect.gen(function* () {
        yield* ensureReady
        const safeDelta = Math.max(0, Math.trunc(args.deltaMicros))
        const cleanBudgetId = args.budgetId.trim()
        return yield* db
          .transaction(
            Effect.gen(function* () {
              const updatedRows = yield* db.query<Record<string, unknown>>(
                `UPDATE ${q("gateway_task_budgets")}
                 SET ${q("spent_usd_micros")} = ${q("spent_usd_micros")} + ?,
                     ${q("updated_at_ms")} = ?
                 WHERE ${q("budget_id")} = ?
                   AND ${q("account_id")} = ?
                   AND ${q("status")} = 'open'
                   AND ${q("cap_usd_micros")} > 0
                   AND (${q("spent_usd_micros")} + ${q("reserved_usd_micros")} + ?) <= ${q("cap_usd_micros")}
                 RETURNING *`,
                [safeDelta, Math.round(args.nowMs), cleanBudgetId, args.accountId, safeDelta],
                { role: "write" }
              )
              const row = updatedRows[0]
              if (row) {
                const updated = decodeTaskBudgetRow(row)
                const remainingMicros = Math.max(
                  0,
                  updated.capUsdMicros - updated.spentUsdMicros - updated.reservedUsdMicros
                )
                return {
                  ok: true as const,
                  settledMicros: safeDelta,
                  remainingMicros
                }
              }
              const existing = yield* getTaskBudgetInternal(cleanBudgetId)
              if (!existing || existing.accountId !== args.accountId) {
                return {
                  ok: false as const,
                  code: "task_budget_not_found",
                  settledMicros: 0,
                  remainingMicros: 0
                }
              }
              const remainingMicros = Math.max(
                0,
                existing.capUsdMicros - existing.spentUsdMicros - existing.reservedUsdMicros
              )
              return {
                ok: false as const,
                code: "task_budget_exceeded",
                settledMicros: 0,
                remainingMicros
              }
            }),
            { isolationLevel: "serializable", maxConflictRetries: 12 }
          )
          .pipe(
            Effect.orElseSucceed(() => ({
              ok: false as const,
              code: "task_budget_exceeded",
              settledMicros: 0,
              remainingMicros: 0
            }))
          )
      })
  }
}
