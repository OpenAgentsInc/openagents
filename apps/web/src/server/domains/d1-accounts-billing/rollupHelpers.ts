/**
 * Domain D1 Pre-Aggregated Credit Rollups (`daily_credit_rollups`) & O(1) Usage Queries.
 *
 * Eliminates the P1 full-table `credit_ledger` scan in `getNetworkUsageSummary` and
 * `getModelDailyNetworkSpend` by maintaining atomic `(day_utc, account_id, model, kind)`
 * rollups inside the same `SERIALIZABLE` transaction as every credit grant, debit,
 * settlement, and refund, and reading via `idx_daily_credit_rollups_day_model` and the
 * composite primary key `("day_utc", "account_id", "model", "kind")`.
 *
 * Rollup `kind` conventions (100% compatible with `convexExportImporter.ts:backfillDailyCreditRollups`):
 *   - `"grant"` (model `""`): granted / refunded USD micros (`turn_count = 0`)
 *   - `"debit"` (model `<normalized-model>`): deducted USD micros + `turn_count`
 *   - `"promo_list_delta"` (model `<normalized-model>`): list-rate promo delta (`computedListMicros - deductedMicros`)
 *     so `$0` Helium promo turns still count toward `getModelDailyNetworkSpend` at published GA list rates!
 *   - `"tok_input"`, `"tok_output"`, `"tok_cached"`, `"tok_reasoning"` (model `<normalized-model>`): token totals
 *   - `"hr:HH:debit"`, `"hr:HH:tok_in"`, `"hr:HH:tok_out"`, `"hr:HH:tok_cache"`, `"hr:HH:tok_reason"`:
 *     UTC-hour sub-buckets enabling exact timezone-aware 90-day `dailySeries` and 24-hour `hourlySeries`
 *     entirely from `daily_credit_rollups` with `0` `credit_ledger` scans.
 */
import {
  type AccountUsageSummarySnapshot,
  computeInferenceCostMicros,
  type NetworkUsageSummarySnapshot,
  utcDayStartMs
} from "@openagentsinc/shared/credits.ts"
import { normalizeUsageTimeZone } from "@openagentsinc/shared/usage.ts"
import type { DbApi, DbError } from "@openagentsinc/server-core/server"
import { Effect } from "effect"
import { creditLedgerTable } from "../../db/catalogDomainsPart1.ts"
import {
  initUsageSeriesWindow,
  type ModelDailyNetworkSpendSnapshot
} from "../../lib/creditLedgerTypes.ts"

const DAY_MS = 86_400_000
const HOUR_MS = 3_600_000

export const formatUtcDay = (epochMs: number): string =>
  new Date(epochMs).toISOString().slice(0, 10)

const pad2 = (n: number): string => String(n).padStart(2, "0")

const parseSafeInt = (raw: unknown): number => {
  if (typeof raw === "number") return Number.isFinite(raw) ? Math.trunc(raw) : 0
  if (typeof raw === "bigint") return Number(raw)
  if (typeof raw === "string" && raw.trim().length > 0) {
    const parsed = Number(raw.trim())
    return Number.isFinite(parsed) ? Math.trunc(parsed) : 0
  }
  return 0
}

const parseUtcDayHourStartMs = (dayUtc: string, hourUtc: number): number => {
  const [yStr, mStr, dStr] = dayUtc.split("-")
  const y = Number(yStr)
  const m = Number(mStr)
  const d = Number(dStr)
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) return 0
  return Date.UTC(y, m - 1, d, hourUtc, 0, 0, 0)
}

export interface RollupDeltaRow {
  readonly dayUtc: string
  readonly accountId: string
  readonly model: string
  readonly kind: string
  readonly deltaAmountMicros: number
  readonly deltaTurnCount: number
}

export function upsertRollupDeltasInTx(
  db: DbApi,
  deltas: ReadonlyArray<RollupDeltaRow>,
  nowMs: number
): Effect.Effect<void, DbError> {
  const nonZero = deltas.filter(
    (d) => d.deltaAmountMicros !== 0 || d.deltaTurnCount !== 0
  )
  if (nonZero.length === 0) return Effect.void

  const q = db.quoteIdent
  const table = q("daily_credit_rollups")
  const singleTuple = "(?, ?, ?, ?, ?, ?, ?)"
  const tuples = nonZero.map(() => singleTuple).join(", ")
  const params: Array<unknown> = []
  for (const d of nonZero) {
    params.push(
      d.dayUtc,
      d.accountId,
      d.model,
      d.kind,
      Math.trunc(d.deltaAmountMicros),
      Math.trunc(d.deltaTurnCount),
      Math.trunc(nowMs)
    )
  }

  const sql =
    `INSERT INTO ${table} (${q("day_utc")}, ${q("account_id")}, ${q("model")}, ${q("kind")}, ${q("amount_micros")}, ${q("turn_count")}, ${q("updated_at_ms")}) ` +
    `VALUES ${tuples} ` +
    `ON CONFLICT (${q("day_utc")}, ${q("account_id")}, ${q("model")}, ${q("kind")}) DO UPDATE SET ` +
    `${q("amount_micros")} = ${table}.${q("amount_micros")} + EXCLUDED.${q("amount_micros")}, ` +
    `${q("turn_count")} = ${table}.${q("turn_count")} + EXCLUDED.${q("turn_count")}, ` +
    `${q("updated_at_ms")} = EXCLUDED.${q("updated_at_ms")}`

  return Effect.asVoid(db.exec(sql, params, { role: "write" }))
}

export function buildGrantRollupDeltas(input: {
  readonly accountId: string
  readonly amountMicros: number
  readonly createdAtMs: number
}): ReadonlyArray<RollupDeltaRow> {
  const amt = Math.trunc(input.amountMicros)
  if (amt === 0) return []
  return [
    {
      dayUtc: formatUtcDay(input.createdAtMs),
      accountId: input.accountId,
      model: "",
      kind: "grant",
      deltaAmountMicros: amt,
      deltaTurnCount: 0
    }
  ]
}

export function buildDebitRollupDeltas(input: {
  readonly accountId: string
  readonly model: string | null | undefined
  readonly deductedMicros: number
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cachedTokens: number
  readonly reasoningTokens: number
  readonly createdAtMs: number
  readonly turnDelta?: number | undefined
}): ReadonlyArray<RollupDeltaRow> {
  const dayUtc = formatUtcDay(input.createdAtMs)
  const utcHour = new Date(input.createdAtMs).getUTCHours()
  const hh = pad2(utcHour)
  const modelKey = (input.model ?? "").trim().toLowerCase()
  const modelBucket = modelKey.length > 0 ? modelKey : "unknown"
  const deducted = Math.trunc(input.deductedMicros)
  const inTok = Math.max(0, Math.trunc(input.inputTokens))
  const outTok = Math.max(0, Math.trunc(input.outputTokens))
  const cacheTok = Math.max(0, Math.trunc(input.cachedTokens))
  const reasonTok = Math.max(0, Math.trunc(input.reasoningTokens))
  const turnDelta = input.turnDelta ?? 1

  const computedListMicros =
    modelKey.length > 0 && (inTok > 0 || outTok > 0 || reasonTok > 0)
      ? computeInferenceCostMicros({
          model: modelKey,
          inputTokens: inTok,
          cachedInputTokens: cacheTok,
          outputTokens: outTok + reasonTok
        })
      : 0
  const promoListDelta = Math.max(0, computedListMicros - Math.max(0, deducted))

  const rows: Array<RollupDeltaRow> = [
    {
      dayUtc,
      accountId: input.accountId,
      model: modelBucket,
      kind: "debit",
      deltaAmountMicros: deducted,
      deltaTurnCount: turnDelta
    },
    {
      dayUtc,
      accountId: input.accountId,
      model: modelBucket,
      kind: `hr:${hh}:debit`,
      deltaAmountMicros: deducted,
      deltaTurnCount: turnDelta
    }
  ]

  if (promoListDelta > 0) {
    rows.push({
      dayUtc,
      accountId: input.accountId,
      model: modelBucket,
      kind: "promo_list_delta",
      deltaAmountMicros: promoListDelta,
      deltaTurnCount: 0
    })
  }
  if (inTok > 0) {
    rows.push(
      { dayUtc, accountId: input.accountId, model: modelBucket, kind: "tok_input", deltaAmountMicros: inTok, deltaTurnCount: 0 },
      { dayUtc, accountId: input.accountId, model: modelBucket, kind: `hr:${hh}:tok_in`, deltaAmountMicros: inTok, deltaTurnCount: 0 }
    )
  }
  if (outTok > 0) {
    rows.push(
      { dayUtc, accountId: input.accountId, model: modelBucket, kind: "tok_output", deltaAmountMicros: outTok, deltaTurnCount: 0 },
      { dayUtc, accountId: input.accountId, model: modelBucket, kind: `hr:${hh}:tok_out`, deltaAmountMicros: outTok, deltaTurnCount: 0 }
    )
  }
  if (cacheTok > 0) {
    rows.push(
      { dayUtc, accountId: input.accountId, model: modelBucket, kind: "tok_cached", deltaAmountMicros: cacheTok, deltaTurnCount: 0 },
      { dayUtc, accountId: input.accountId, model: modelBucket, kind: `hr:${hh}:tok_cache`, deltaAmountMicros: cacheTok, deltaTurnCount: 0 }
    )
  }
  if (reasonTok > 0) {
    rows.push(
      { dayUtc, accountId: input.accountId, model: modelBucket, kind: "tok_reasoning", deltaAmountMicros: reasonTok, deltaTurnCount: 0 },
      { dayUtc, accountId: input.accountId, model: modelBucket, kind: `hr:${hh}:tok_reason`, deltaAmountMicros: reasonTok, deltaTurnCount: 0 }
    )
  }
  return rows
}

/**
 * O(1) indexed query against `idx_daily_credit_rollups_day_model` (`("day_utc", "model")`)
 * with `0` `credit_ledger` table scans.
 */
export function queryModelDailyNetworkSpend(
  db: DbApi,
  model: string,
  nowMs: number
): Effect.Effect<ModelDailyNetworkSpendSnapshot, DbError> {
  const q = db.quoteIdent
  const table = q("daily_credit_rollups")
  const normalizedModel = model.trim().toLowerCase()
  const dayStartMs = utcDayStartMs(nowMs)
  const dayUtc = formatUtcDay(dayStartMs)

  if (normalizedModel.length === 0) {
    return Effect.succeed({
      model: normalizedModel,
      dayStartMs,
      spendUsdMicros: 0,
      requests: 0
    })
  }

  return db
    .query<Record<string, unknown>>(
      `SELECT ${q("kind")}, COALESCE(SUM(${q("amount_micros")}), 0) AS total_amount, COALESCE(SUM(${q("turn_count")}), 0) AS total_turns ` +
        `FROM ${table} WHERE ${q("day_utc")} = ? AND ${q("model")} = ? AND ${q("kind")} IN ('debit', 'promo_list_delta') GROUP BY ${q("kind")}`,
      [dayUtc, normalizedModel]
    )
    .pipe(
      Effect.map((rows) => {
        let spendUsdMicros = 0
        let requests = 0
        for (const r of rows) {
          spendUsdMicros += parseSafeInt(r["total_amount"])
          if (r["kind"] === "debit") {
            requests += parseSafeInt(r["total_turns"])
          }
        }
        return {
          model: normalizedModel,
          dayStartMs,
          spendUsdMicros: Math.max(0, spendUsdMicros),
          requests: Math.max(0, requests)
        }
      })
    )
}

interface RollupWindowRow {
  readonly day_utc: unknown
  readonly account_id: unknown
  readonly model: unknown
  readonly kind: unknown
  readonly amount_micros: unknown
  readonly turn_count: unknown
}

/**
 * O(days/models) network usage summary reading exclusively from `daily_credit_rollups`
 * (`0` `credit_ledger` scans).
 */
export function queryNetworkUsageSummary(
  db: DbApi,
  nowMs: number,
  rawTimeZone?: string | undefined
): Effect.Effect<NetworkUsageSummarySnapshot, DbError> {
  const q = db.quoteIdent
  const table = q("daily_credit_rollups")
  const resolvedTz = normalizeUsageTimeZone(rawTimeZone)
  const window = initUsageSeriesWindow(nowMs, resolvedTz)
  const startDayUtc = formatUtcDay(nowMs - 92 * DAY_MS)
  const endDayUtc = formatUtcDay(nowMs + DAY_MS)

  return Effect.gen(function* () {
    const [allTimeRows, windowRows] = yield* Effect.all([
      db.query<Record<string, unknown>>(
        `SELECT ${q("kind")}, COALESCE(SUM(${q("amount_micros")}), 0) AS total_amount, COALESCE(SUM(${q("turn_count")}), 0) AS total_turns ` +
          `FROM ${table} WHERE ${q("kind")} IN ('debit', 'tok_input', 'tok_output', 'tok_cached', 'tok_reasoning') GROUP BY ${q("kind")}`,
        []
      ),
      db.query<RollupWindowRow>(
        `SELECT ${q("day_utc")}, ${q("account_id")}, ${q("model")}, ${q("kind")}, ${q("amount_micros")}, ${q("turn_count")} ` +
          `FROM ${table} WHERE ${q("day_utc")} >= ? AND ${q("day_utc")} <= ?`,
        [startDayUtc, endDayUtc]
      )
    ])

    let totalUsdMicros = 0
    let totalRequests = 0
    let totalInputTokens = 0
    let totalOutputTokens = 0
    let totalCachedTokens = 0
    let totalReasoningTokens = 0

    for (const r of allTimeRows) {
      const k = String(r["kind"] ?? "")
      const amt = parseSafeInt(r["total_amount"])
      if (k === "debit") {
        totalUsdMicros += amt
        totalRequests += parseSafeInt(r["total_turns"])
      } else if (k === "tok_input") {
        totalInputTokens += amt
      } else if (k === "tok_output") {
        totalOutputTokens += amt
      } else if (k === "tok_cached") {
        totalCachedTokens += amt
      } else if (k === "tok_reasoning") {
        totalReasoningTokens += amt
      }
    }

    let todayUsdMicros = 0
    let todayRequests = 0
    let todayInputTokens = 0
    let todayOutputTokens = 0
    let todayCachedTokens = 0
    let todayReasoningTokens = 0
    let monthUsdMicros = 0
    const activeAccounts30d = new Set<string>()
    const thirtyDaysAgoDayUtc = formatUtcDay(nowMs - 30 * DAY_MS)

    const daysWithHourly = new Set<string>()
    for (const r of windowRows) {
      const kind = String(r.kind ?? "")
      if (kind.startsWith("hr:")) {
        daysWithHourly.add(`${String(r.day_utc ?? "")}\0${String(r.account_id ?? "")}\0${String(r.model ?? "")}`)
      }
    }

    const applySlice = (
      sliceStartMs: number,
      dayUtc: string,
      accountId: string,
      subKind: "debit" | "tok_in" | "tok_out" | "tok_cache" | "tok_reason",
      amt: number,
      turns: number,
      hasExactHour: boolean
    ) => {
      if (dayUtc >= thirtyDaysAgoDayUtc && accountId.length > 0 && (amt > 0 || turns > 0)) {
        activeAccounts30d.add(accountId)
      }
      const calKey = window.keyOf(sliceStartMs)
      if (calKey === window.todayKey) {
        if (subKind === "debit") {
          todayUsdMicros += amt
          todayRequests += turns
        } else if (subKind === "tok_in") todayInputTokens += amt
        else if (subKind === "tok_out") todayOutputTokens += amt
        else if (subKind === "tok_cache") todayCachedTokens += amt
        else if (subKind === "tok_reason") todayReasoningTokens += amt
      }
      if (subKind === "debit" && calKey.startsWith(window.monthPrefix)) {
        monthUsdMicros += amt
      }
      const dayIdx = window.dailyIndexByKey.get(calKey)
      if (dayIdx !== undefined) {
        const b = window.dailySeries[dayIdx]!
        if (subKind === "debit") {
          b.usdMicros += amt
          b.requests += turns
        } else if (subKind === "tok_in") {
          b.inputTokens += amt
          b.totalTokens += amt
        } else if (subKind === "tok_out") {
          b.outputTokens += amt
          b.totalTokens += amt
        } else if (subKind === "tok_cache") {
          b.cachedTokens += amt
        } else if (subKind === "tok_reason") {
          b.reasoningTokens += amt
        }
      }
      if (hasExactHour && sliceStartMs >= window.hourlyWindowStartMs) {
        const hourIdx = Math.floor((sliceStartMs - window.hourlyWindowStartMs) / HOUR_MS)
        if (hourIdx >= 0 && hourIdx < window.HOURLY_BUCKETS) {
          const hb = window.hourlySeries[hourIdx]!
          if (subKind === "debit") {
            hb.usdMicros += amt
            hb.requests += turns
          } else if (subKind === "tok_in") {
            hb.inputTokens += amt
            hb.totalTokens += amt
          } else if (subKind === "tok_out") {
            hb.outputTokens += amt
            hb.totalTokens += amt
          } else if (subKind === "tok_cache") {
            hb.cachedTokens += amt
          } else if (subKind === "tok_reason") {
            hb.reasoningTokens += amt
          }
        }
      }
    }

    for (const r of windowRows) {
      const dayUtc = String(r.day_utc ?? "")
      const accountId = String(r.account_id ?? "")
      const model = String(r.model ?? "")
      const kind = String(r.kind ?? "")
      const amt = parseSafeInt(r.amount_micros)
      const turns = parseSafeInt(r.turn_count)

      if (kind.startsWith("hr:") && kind.length > 6) {
        const hh = Number(kind.slice(3, 5))
        const tail = kind.slice(6)
        if (
          Number.isFinite(hh) &&
          (tail === "debit" ||
            tail === "tok_in" ||
            tail === "tok_out" ||
            tail === "tok_cache" ||
            tail === "tok_reason")
        ) {
          applySlice(parseUtcDayHourStartMs(dayUtc, hh), dayUtc, accountId, tail, amt, turns, true)
        }
        continue
      }

      if (!daysWithHourly.has(`${dayUtc}\0${accountId}\0${model}`)) {
        const fallbackMs = parseUtcDayHourStartMs(dayUtc, 12)
        if (kind === "debit") applySlice(fallbackMs, dayUtc, accountId, "debit", amt, turns, false)
        else if (kind === "tok_input") applySlice(fallbackMs, dayUtc, accountId, "tok_in", amt, 0, false)
        else if (kind === "tok_output") applySlice(fallbackMs, dayUtc, accountId, "tok_out", amt, 0, false)
        else if (kind === "tok_cached") applySlice(fallbackMs, dayUtc, accountId, "tok_cache", amt, 0, false)
        else if (kind === "tok_reasoning") applySlice(fallbackMs, dayUtc, accountId, "tok_reason", amt, 0, false)
      }
    }

    return {
      todayTokens: Math.max(0, todayInputTokens + todayOutputTokens),
      todayInputTokens: Math.max(0, todayInputTokens),
      todayOutputTokens: Math.max(0, todayOutputTokens),
      todayCachedTokens: Math.max(0, todayCachedTokens),
      todayReasoningTokens: Math.max(0, todayReasoningTokens),
      todayUsdMicros: Math.max(0, todayUsdMicros),
      monthUsdMicros: Math.max(0, monthUsdMicros),
      lifetimeTokens: Math.max(0, totalInputTokens + totalOutputTokens),
      lifetimeInputTokens: Math.max(0, totalInputTokens),
      lifetimeOutputTokens: Math.max(0, totalOutputTokens),
      lifetimeCachedTokens: Math.max(0, totalCachedTokens),
      lifetimeReasoningTokens: Math.max(0, totalReasoningTokens),
      lifetimeRequests: Math.max(0, totalRequests),
      lifetimeUsdMicros: Math.max(0, totalUsdMicros),
      activeAccounts: activeAccounts30d.size,
      hourlySeries: window.hourlySeries,
      dailySeries: window.dailySeries
    }
  })
}

/**
 * Per-account usage summary backed by indexed SQL `SUM(...)` over
 * `idx_credit_ledger_by_account_created` (`("account_id", "created_at_ms")`).
 */
export function queryAccountUsageSummary(
  db: DbApi,
  accountId: string,
  nowMs: number,
  rawTimeZone?: string | undefined
): Effect.Effect<AccountUsageSummarySnapshot, DbError> {
  const q = db.quoteIdent
  const ledgerSql = q(creditLedgerTable.sqlName)
  const resolvedTz = normalizeUsageTimeZone(rawTimeZone)
  const window = initUsageSeriesWindow(nowMs, resolvedTz)
  const windowStartMs = window.dailySeries[0]?.bucketStartMs ?? nowMs - 90 * DAY_MS

  return Effect.gen(function* () {
    const [totalsRows, recentRows] = yield* Effect.all([
      db.query<Record<string, unknown>>(
        `SELECT COUNT(*) AS req_count, ` +
          `COALESCE(SUM(${q("amount_micros")}), 0) AS sum_amount, ` +
          `COALESCE(SUM(${q("input_tokens")}), 0) AS sum_in, ` +
          `COALESCE(SUM(${q("output_tokens")}), 0) AS sum_out, ` +
          `COALESCE(SUM(${q("cached_tokens")}), 0) AS sum_cache, ` +
          `COALESCE(SUM(${q("reasoning_tokens")}), 0) AS sum_reason ` +
          `FROM ${ledgerSql} WHERE ${q("account_id")} = ? AND ${q("kind")} = 'debit'`,
        [accountId]
      ),
      db.query<Record<string, unknown>>(
        `SELECT ${q("amount_micros")}, ${q("input_tokens")}, ${q("output_tokens")}, ${q("cached_tokens")}, ${q("reasoning_tokens")}, ${q("created_at_ms")} ` +
          `FROM ${ledgerSql} WHERE ${q("account_id")} = ? AND ${q("created_at_ms")} >= ? AND ${q("kind")} = 'debit'`,
        [accountId, Math.trunc(windowStartMs)]
      )
    ])

    const tot = totalsRows[0] ?? {}
    const totalRequests = parseSafeInt(tot["req_count"])
    const totalUsdMicros = parseSafeInt(tot["sum_amount"])
    const totalInputTokens = parseSafeInt(tot["sum_in"])
    const totalOutputTokens = parseSafeInt(tot["sum_out"])
    const totalCachedTokens = parseSafeInt(tot["sum_cache"])
    const totalReasoningTokens = parseSafeInt(tot["sum_reason"])

    let todayUsdMicros = 0
    let todayRequests = 0
    let todayInputTokens = 0
    let todayOutputTokens = 0
    let todayCachedTokens = 0
    let todayReasoningTokens = 0
    let monthUsdMicros = 0

    for (const row of recentRows) {
      const createdAtMs = parseSafeInt(row["created_at_ms"])
      const amt = Math.max(0, parseSafeInt(row["amount_micros"]))
      const inTok = Math.max(0, parseSafeInt(row["input_tokens"]))
      const outTok = Math.max(0, parseSafeInt(row["output_tokens"]))
      const cacheTok = Math.max(0, parseSafeInt(row["cached_tokens"]))
      const reasonTok = Math.max(0, parseSafeInt(row["reasoning_tokens"]))

      const calKey = window.keyOf(createdAtMs)
      if (calKey === window.todayKey) {
        todayUsdMicros += amt
        todayRequests += 1
        todayInputTokens += inTok
        todayOutputTokens += outTok
        todayCachedTokens += cacheTok
        todayReasoningTokens += reasonTok
      }
      if (calKey.startsWith(window.monthPrefix)) {
        monthUsdMicros += amt
      }
      const dayIdx = window.dailyIndexByKey.get(calKey)
      if (dayIdx !== undefined) {
        const b = window.dailySeries[dayIdx]!
        b.inputTokens += inTok
        b.outputTokens += outTok
        b.cachedTokens += cacheTok
        b.reasoningTokens += reasonTok
        b.totalTokens += inTok + outTok
        b.requests += 1
        b.usdMicros += amt
      }
      if (createdAtMs >= window.hourlyWindowStartMs) {
        const hourIdx = Math.floor((createdAtMs - window.hourlyWindowStartMs) / HOUR_MS)
        if (hourIdx >= 0 && hourIdx < window.HOURLY_BUCKETS) {
          const hb = window.hourlySeries[hourIdx]!
          hb.inputTokens += inTok
          hb.outputTokens += outTok
          hb.cachedTokens += cacheTok
          hb.reasoningTokens += reasonTok
          hb.totalTokens += inTok + outTok
          hb.requests += 1
          hb.usdMicros += amt
        }
      }
    }

    void todayRequests
    return {
      todayTokens: todayInputTokens + todayOutputTokens,
      todayInputTokens,
      todayOutputTokens,
      todayCachedTokens,
      todayReasoningTokens,
      todayUsdMicros,
      monthUsdMicros,
      lifetimeTokens: totalInputTokens + totalOutputTokens,
      lifetimeInputTokens: totalInputTokens,
      lifetimeOutputTokens: totalOutputTokens,
      lifetimeCachedTokens: totalCachedTokens,
      lifetimeReasoningTokens: totalReasoningTokens,
      lifetimeRequests: totalRequests,
      lifetimeUsdMicros: totalUsdMicros,
      hourlySeries: window.hourlySeries,
      dailySeries: window.dailySeries
    }
  })
}
