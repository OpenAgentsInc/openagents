/**
 * Domain D8 Fast SQL Analytics & Status Telemetry Queries (`EC-M2d`, `#15134`).
 *
 * Eliminates the P1 `10` concurrent `.collect().length` full-table scans in
 * `confect/analytics.impl.ts` by executing indexed SQL `SELECT COUNT(*) AS cnt`
 * aggregate queries (`0` document row materializations!), and provides native
 * Effuse `Db` queries for `StatusTelemetryService` (`fleet_backend_health`,
 * `mesh_swarm_pylons`, `fleet_tco_wakeup_state`).
 */
import type { DbApi, DbError } from "@openagentsinc/server-core/server"
import { Effect } from "effect"
import { desktopAuditTable, turnsTable } from "../../db/catalogDomainsPart1.ts"
import {
  fleetBackendHealthTable,
  fleetTcoWakeupStateTable,
  meshSwarmPylonsTable
} from "../../db/catalogDomainsPart2.ts"
import type { FleetHealthConvexClient } from "../../lib/fleetHealthSwr.ts"
import {
  asNum,
  selectDecodedRows,
  selectFirstDecodedRow,
  stripInternalRowFields,
  upsertCatalogRow
} from "./dbRuntime.ts"

export const ANALYTICS_COUNT_TABLES = [
  ["conversations", "conversations"],
  ["turns", "turns"],
  ["turnEvents", "turn_events"],
  ["environments", "environments"],
  ["desktopHosts", "desktop_hosts"],
  ["desktopGrants", "desktop_grants"],
  ["desktopExecs", "desktop_execs"],
  ["desktopAudit", "desktop_audit"],
  ["accountBalances", "account_balances"],
  ["referralStats", "referral_stats"]
] as const

export interface AnalyticsTableCounts {
  readonly conversations: number
  readonly turns: number
  readonly turnEvents: number
  readonly environments: number
  readonly desktopHosts: number
  readonly desktopGrants: number
  readonly desktopExecs: number
  readonly desktopAudit: number
  readonly accountBalances: number
  readonly referralStats: number
}

export interface AnalyticsStatsSnapshot {
  readonly collectedAtMs: number
  readonly tableCounts: AnalyticsTableCounts
}

/**
 * Executes a single scalar `SELECT (SELECT COUNT(*) FROM ...) AS ...` aggregate query
 * across all 10 tables — `1` SQL round-trip, `0` document row materializations!
 */
export const getAnalyticsStats = (
  db: DbApi,
  nowMs?: number | undefined
): Effect.Effect<AnalyticsStatsSnapshot, DbError> =>
  Effect.gen(function* () {
    const q = db.quoteIdent
    const subqueries = ANALYTICS_COUNT_TABLES.map(
      ([camelKey, sqlTable]) => `(SELECT COUNT(*) FROM ${q(sqlTable)}) AS ${q(camelKey)}`
    ).join(", ")

    const rows = yield* db.query<Record<string, unknown>>(`SELECT ${subqueries}`)
    const row = rows[0] ?? {}

    return {
      collectedAtMs: nowMs ?? Date.now(),
      tableCounts: {
        conversations: asNum(row["conversations"], 0),
        turns: asNum(row["turns"], 0),
        turnEvents: asNum(row["turnEvents"], 0),
        environments: asNum(row["environments"], 0),
        desktopHosts: asNum(row["desktopHosts"], 0),
        desktopGrants: asNum(row["desktopGrants"], 0),
        desktopExecs: asNum(row["desktopExecs"], 0),
        desktopAudit: asNum(row["desktopAudit"], 0),
        accountBalances: asNum(row["accountBalances"], 0),
        referralStats: asNum(row["referralStats"], 0)
      }
    }
  })

export interface CompletedTurnExportItem {
  readonly accountId: string
  readonly turnId: string
  readonly conversationId: string
  readonly ordinal: number
  readonly state: number
  readonly model: string
  readonly compute: string
  readonly costMsat: number
  readonly workspace: string
  readonly stopReason: string
  readonly error: string
  readonly createdMs: number
  readonly updatedMs: number
}

export const exportCompletedTurns = (
  db: DbApi,
  input?: {
    readonly sinceUpdatedMs?: number | undefined
    readonly limit?: number | undefined
  }
): Effect.Effect<
  {
    readonly items: ReadonlyArray<CompletedTurnExportItem>
    readonly nextCursorUpdatedMs: number | null
  },
  DbError
> =>
  Effect.gen(function* () {
    const q = db.quoteIdent
    const since = input?.sinceUpdatedMs ?? 0
    const take = Math.max(1, Math.min(500, Math.trunc(input?.limit ?? 200)))

    // Terminal turn states: 2 (Completed), 3 (Failed), 4 (Interrupted)
    const rows = yield* selectDecodedRows<Record<string, unknown>>(
      db,
      turnsTable,
      `WHERE ${q("updated_ms")} >= ? AND ${q("state")} IN (2, 3, 4) ORDER BY ${q("updated_ms")} ASC LIMIT ?`,
      [since, take + 1]
    )

    const hasMore = rows.length > take
    const page = hasMore ? rows.slice(0, take) : rows
    const items: Array<CompletedTurnExportItem> = page.map((t) => ({
      accountId: String(t["accountId"]),
      turnId: String(t["turnId"]),
      conversationId: String(t["conversationId"]),
      ordinal: Number(t["ordinal"]),
      state: Number(t["state"]),
      model: String(t["model"]),
      compute: String(t["compute"]),
      costMsat: Number(t["costMsat"]),
      workspace: String(t["workspace"]),
      stopReason: String(t["stopReason"]),
      error: String(t["error"]),
      createdMs: Number(t["createdMs"]),
      updatedMs: Number(t["updatedMs"])
    }))

    return {
      items,
      nextCursorUpdatedMs:
        hasMore && items.length > 0 ? items[items.length - 1]!.updatedMs : null
    }
  })

export const exportDesktopAudit = (
  db: DbApi,
  input?: {
    readonly sinceCreatedMs?: number | undefined
    readonly limit?: number | undefined
  }
): Effect.Effect<
  {
    readonly items: ReadonlyArray<Record<string, unknown>>
    readonly nextCursorCreatedMs: number | null
  },
  DbError
> =>
  Effect.gen(function* () {
    const q = db.quoteIdent
    const since = input?.sinceCreatedMs ?? 0
    const take = Math.max(1, Math.min(500, Math.trunc(input?.limit ?? 200)))

    const rows = yield* selectDecodedRows<Record<string, unknown>>(
      db,
      desktopAuditTable,
      `WHERE ${q("created_ms")} >= ? ORDER BY ${q("created_ms")} ASC LIMIT ?`,
      [since, take + 1]
    )

    const hasMore = rows.length > take
    const page = hasMore ? rows.slice(0, take) : rows
    const items = page.map((r) => stripInternalRowFields(r))
    const last = items[items.length - 1]

    return {
      items,
      nextCursorCreatedMs:
        hasMore && last && typeof last["createdMs"] === "number" ? last["createdMs"] : null
    }
  })

// ---------------------------------------------------------------------------
// Status Telemetry SQL Queries (`fleet_backend_health`, `mesh_swarm_pylons`, `fleet_tco_wakeup_state`)
// ---------------------------------------------------------------------------

export interface FleetBackendHealthSqlDoc {
  readonly backendId: string
  readonly healthy: boolean
  readonly activeSlots?: number | undefined
  readonly maxSlots?: number | undefined
  readonly queueDepth?: number | undefined
  readonly p95TtftMs?: number | undefined
  readonly wakingFromBackfill?: boolean | undefined
  readonly asiaServeReady?: boolean | undefined
  readonly warmLoras?: ReadonlyArray<string> | undefined
  readonly modelFamily?: string | undefined
  readonly supportsCompletions?: boolean | undefined
  readonly supportsVision?: boolean | undefined
  readonly supportsDynamicLora?: boolean | undefined
  readonly checkedAtMs: number
}

export interface SwarmPylonSqlDoc {
  readonly pylonId: string
  readonly ownerAccountId?: string | undefined
  readonly label?: string | undefined
  readonly region: string
  readonly healthy: boolean
  readonly atLevel: 1 | 2 | 3 | 4
  readonly strikes: number
  readonly estimatedTtftMs: number
  readonly warmLoras?: ReadonlyArray<string> | undefined
  readonly modelFamily?: string | undefined
  readonly activeSlots?: number | undefined
  readonly maxSlots?: number | undefined
  readonly prefillTps?: number | undefined
  readonly queueDepth?: number | undefined
  readonly updatedAtMs: number
  readonly expiresAtMs: number
}

export interface FleetWakeupStateSqlDoc {
  readonly armed: boolean
  readonly lastAction: "disarmed" | "armed_emit" | "armed_hold"
  readonly currentTpuOverflowPct: number
  readonly flexStartTriggerCount: number
  readonly updatedAtMs: number
}

export const makeStatusTelemetrySqlQueries = (db: DbApi) => {
  const q = db.quoteIdent

  const listFleetBackendHealth = (
    sinceMs?: number | undefined
  ): Effect.Effect<ReadonlyArray<FleetBackendHealthSqlDoc>, DbError> =>
    (sinceMs !== undefined && sinceMs > 0
      ? selectDecodedRows<FleetBackendHealthSqlDoc & Record<string, unknown>>(
          db,
          fleetBackendHealthTable,
          `WHERE ${q("checked_at_ms")} >= ? ORDER BY ${q("checked_at_ms")} DESC`,
          [sinceMs]
        )
      : selectDecodedRows<FleetBackendHealthSqlDoc & Record<string, unknown>>(
          db,
          fleetBackendHealthTable,
          `ORDER BY ${q("checked_at_ms")} DESC`
        )
    ).pipe(
      Effect.map((rows) =>
        rows.map((r) => stripInternalRowFields(r) as unknown as FleetBackendHealthSqlDoc)
      )
    )

  const upsertFleetBackendHealthBatch = (
    items: ReadonlyArray<FleetBackendHealthSqlDoc>
  ): Effect.Effect<void, DbError> =>
    db.transaction(
      Effect.gen(function* () {
        for (const item of items) {
          const existing = yield* selectFirstDecodedRow<Record<string, unknown>>(
            db,
            fleetBackendHealthTable,
            `WHERE ${q("backend_id")} = ?`,
            [item.backendId]
          )
          yield* upsertCatalogRow(
            db,
            fleetBackendHealthTable,
            {
              ...(existing
                ? { _id: existing["_id"], _creationTime: existing["_creationTime"] }
                : {}),
              ...item
            },
            item.checkedAtMs
          )
        }
      })
    )

  const listActiveSwarmPylons = (
    nowMs: number
  ): Effect.Effect<ReadonlyArray<SwarmPylonSqlDoc>, DbError> =>
    selectDecodedRows<SwarmPylonSqlDoc & Record<string, unknown>>(
      db,
      meshSwarmPylonsTable,
      `WHERE ${q("expires_at_ms")} > ? ORDER BY ${q("updated_at_ms")} DESC`,
      [nowMs]
    ).pipe(
      Effect.map((rows) =>
        rows.map((r) => stripInternalRowFields(r) as unknown as SwarmPylonSqlDoc)
      )
    )

  const getFleetTcoWakeupState = (
    stateKey = "default"
  ): Effect.Effect<FleetWakeupStateSqlDoc | null, DbError> =>
    selectFirstDecodedRow<FleetWakeupStateSqlDoc & Record<string, unknown>>(
      db,
      fleetTcoWakeupStateTable,
      `WHERE ${q("state_key")} = ?`,
      [stateKey]
    ).pipe(
      Effect.map((r) =>
        r
          ? {
              armed: Boolean(r.armed),
              lastAction: r.lastAction,
              currentTpuOverflowPct: Number(r.currentTpuOverflowPct),
              flexStartTriggerCount: Number(r.flexStartTriggerCount),
              updatedAtMs: Number(r.updatedAtMs)
            }
          : null
      )
    )

  const asFleetHealthSWRAdapter = (): FleetHealthConvexClient => ({
    query: <A = unknown>(name: string, args: Record<string, unknown>) => {
      if (name === "mesh:listFleetBackendHealthInternal") {
        const sinceMs = typeof args["sinceMs"] === "number" ? args["sinceMs"] : 0
        return listFleetBackendHealth(sinceMs) as unknown as Effect.Effect<A, unknown>
      }
      return Effect.succeed([] as unknown as A)
    },
    mutation: <A = unknown>(name: string, args: Record<string, unknown>) => {
      if (name === "mesh:upsertFleetBackendHealthBatchInternal") {
        const items = Array.isArray(args["items"])
          ? (args["items"] as ReadonlyArray<FleetBackendHealthSqlDoc>)
          : []
        return upsertFleetBackendHealthBatch(items).pipe(
          Effect.as(null as unknown as A)
        )
      }
      return Effect.succeed(null as unknown as A)
    }
  })

  return {
    listFleetBackendHealth,
    upsertFleetBackendHealthBatch,
    listActiveSwarmPylons,
    getFleetTcoWakeupState,
    asFleetHealthSWRAdapter
  }
}
