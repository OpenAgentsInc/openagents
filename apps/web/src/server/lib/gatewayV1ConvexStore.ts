// Firm reason: 1 (Convex + in-memory persistence adapter for GatewayV1Service — #14710 GW-06).
import { Effect, Ref } from "effect"
import {
  admitTaskBudget,
  settleTaskBudget
} from "@openagentsinc/shared/gateway.ts"
import type { ConvexAdminClientApi, ConvexAdminError } from "../ConvexAdminClient.ts"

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
  readonly backend: "convex" | "memory"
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
}

interface GatewayV1MemoryState {
  readonly receipts: ReadonlyArray<GatewayUsageReceiptRecord>
  readonly autoRechargeByAccount: ReadonlyMap<string, GatewayAutoRechargeConfig>
  readonly taskBudgetsById: ReadonlyMap<string, GatewayTaskBudgetRecord>
}

export const makeGatewayV1MemoryStore = (): Effect.Effect<GatewayV1Store> =>
  Effect.gen(function*() {
    const stateRef = yield* Ref.make<GatewayV1MemoryState>({
      receipts: [],
      autoRechargeByAccount: new Map(),
      taskBudgetsById: new Map()
    })

    return {
      backend: "memory",
      recordUsageReceipt: (receipt) =>
        Ref.update(stateRef, (cur) => ({
          ...cur,
          receipts: [receipt, ...cur.receipts].slice(0, 10_000)
        })),
      listUsageReceiptsByAccount: (accountId, limit) =>
        Ref.get(stateRef).pipe(
          Effect.map((s) => {
            const filtered = s.receipts.filter((r) => r.accountId === accountId)
            return limit !== undefined ? filtered.slice(0, limit) : filtered
          })
        ),
      getAutoRecharge: (accountId) =>
        Ref.get(stateRef).pipe(Effect.map((s) => s.autoRechargeByAccount.get(accountId) ?? null)),
      upsertAutoRecharge: (cfg) =>
        Ref.update(stateRef, (cur) => {
          const next = new Map(cur.autoRechargeByAccount)
          next.set(cfg.accountId, cfg)
          return { ...cur, autoRechargeByAccount: next }
        }).pipe(Effect.as(cfg)),
      createTaskBudget: (rec) =>
        Ref.update(stateRef, (cur) => {
          const next = new Map(cur.taskBudgetsById)
          next.set(rec.budgetId, rec)
          return { ...cur, taskBudgetsById: next }
        }).pipe(Effect.as(rec)),
      listTaskBudgets: (accountId, keyId) =>
        Ref.get(stateRef).pipe(
          Effect.map((s) =>
            Array.from(s.taskBudgetsById.values())
              .filter(
                (b) => b.accountId === accountId && (keyId === undefined || b.keyId === keyId)
              )
              .sort((a, b) => b.createdAtMs - a.createdAtMs)
          )
        ),
      getTaskBudget: (budgetId) =>
        Ref.get(stateRef).pipe(Effect.map((s) => s.taskBudgetsById.get(budgetId) ?? null)),
      patchTaskBudget: (args) =>
        Ref.modify(
          stateRef,
          (cur): readonly [GatewayV1StoreResult<GatewayTaskBudgetRecord>, GatewayV1MemoryState] => {
            const existing = cur.taskBudgetsById.get(args.budgetId)
            if (
              !existing ||
              existing.accountId !== args.accountId ||
              (args.keyId !== "self" && existing.keyId !== args.keyId)
            ) {
              return [{ ok: false, code: "task_budget_not_found", value: null }, cur]
            }
            if (existing.status === "closed") {
              return [{ ok: false, code: "task_budget_closed", value: null }, cur]
            }
            const updated: GatewayTaskBudgetRecord = {
              ...existing,
              label: args.label !== undefined ? args.label.trim() || existing.label : existing.label,
              capUsdMicros: args.capUsdMicros ?? existing.capUsdMicros,
              updatedAtMs: args.updatedAtMs
            }
            const next = new Map(cur.taskBudgetsById)
            next.set(updated.budgetId, updated)
            return [{ ok: true, value: updated }, { ...cur, taskBudgetsById: next }]
          }
        ),
      closeTaskBudget: (args) =>
        Ref.modify(
          stateRef,
          (cur): readonly [GatewayV1StoreResult<GatewayTaskBudgetRecord>, GatewayV1MemoryState] => {
            const existing = cur.taskBudgetsById.get(args.budgetId)
            if (
              !existing ||
              existing.accountId !== args.accountId ||
              (args.keyId !== "self" && existing.keyId !== args.keyId)
            ) {
              return [{ ok: false, code: "task_budget_not_found", value: null }, cur]
            }
            const closed: GatewayTaskBudgetRecord = {
              ...existing,
              status: "closed",
              closedAtMs: existing.closedAtMs ?? args.nowMs,
              updatedAtMs: args.nowMs
            }
            const next = new Map(cur.taskBudgetsById)
            next.set(closed.budgetId, closed)
            return [{ ok: true, value: closed }, { ...cur, taskBudgetsById: next }]
          }
        ),
      holdTaskBudget: (args) =>
        Ref.modify(
          stateRef,
          (
            cur
          ): readonly [
            { readonly ok: boolean; readonly code?: string | undefined; readonly holdMicros: number },
            GatewayV1MemoryState
          ] => {
            const existing = cur.taskBudgetsById.get(args.budgetId)
            if (!existing || existing.accountId !== args.accountId) {
              return [{ ok: false, code: "task_budget_not_found", holdMicros: 0 }, cur]
            }
            const safeEst = Math.max(0, Math.trunc(args.estMicros))
            const verdict = admitTaskBudget({
              capMicros: existing.capUsdMicros,
              spentMicros: existing.spentUsdMicros,
              reservedMicros: existing.reservedUsdMicros,
              estMicros: safeEst,
              isClosed: existing.status === "closed"
            })
            if (verdict !== "allow") {
              return [{ ok: false, code: "task_budget_exceeded", holdMicros: 0 }, cur]
            }
            const next = new Map(cur.taskBudgetsById)
            next.set(args.budgetId, {
              ...existing,
              reservedUsdMicros: existing.reservedUsdMicros + safeEst,
              updatedAtMs: args.nowMs
            })
            return [{ ok: true, holdMicros: safeEst }, { ...cur, taskBudgetsById: next }]
          }
        ),
      settleTaskBudgetHold: (args) =>
        Ref.update(stateRef, (cur) => {
          const latest = cur.taskBudgetsById.get(args.budgetId)
          if (!latest || latest.accountId !== args.accountId) return cur
          const res = settleTaskBudget({
            capMicros: latest.capUsdMicros,
            spentMicros: latest.spentUsdMicros,
            reservedMicros: latest.reservedUsdMicros,
            holdMicros: Math.min(latest.reservedUsdMicros, Math.max(0, Math.trunc(args.holdMicros))),
            actualMicros: Math.max(0, Math.trunc(args.actualMicros))
          })
          if (!res.ok) return cur
          const next = new Map(cur.taskBudgetsById)
          next.set(args.budgetId, {
            ...latest,
            spentUsdMicros: res.newSpentMicros,
            reservedUsdMicros: res.newReservedMicros,
            updatedAtMs: args.nowMs
          })
          return { ...cur, taskBudgetsById: next }
        })
    }
  })

const swallowConvexError =
  <A>(fallback: A) =>
  (eff: Effect.Effect<A, ConvexAdminError>): Effect.Effect<A> =>
    eff.pipe(Effect.catch(() => Effect.succeed(fallback)))

export const makeGatewayV1ConvexStore = (convexAdmin: ConvexAdminClientApi): GatewayV1Store => ({
  backend: "convex",
  recordUsageReceipt: (receipt) =>
    convexAdmin
      .mutation("gateway:recordUsageReceiptInternal", {
        requestId: receipt.requestId,
        accountId: receipt.accountId,
        teamId: receipt.teamId ?? null,
        apiKeyId: receipt.apiKeyId ?? null,
        apiKeyLabel: receipt.apiKeyLabel ?? null,
        model: receipt.model,
        endpoint: receipt.endpoint,
        status: receipt.status,
        promptTokens: receipt.promptTokens,
        completionTokens: receipt.completionTokens,
        cacheReadInputTokens: receipt.cacheReadInputTokens,
        cacheWriteInputTokens: receipt.cacheWriteInputTokens,
        cacheReported: receipt.cacheReported,
        billedCostUsdMicros: receipt.billedCostUsdMicros,
        listCostUsdMicros: receipt.listCostUsdMicros,
        savedUsdMicros: receipt.savedUsdMicros,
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
        createdAtMs: receipt.createdAtMs,
        completedAtMs: receipt.completedAtMs
      })
      .pipe(
        Effect.asVoid,
        Effect.catch(() => Effect.void)
      ),

  listUsageReceiptsByAccount: (accountId, limit) =>
    convexAdmin
      .query<ReadonlyArray<GatewayUsageReceiptRecord>>("gateway:listUsageReceiptsByAccountInternal", {
        accountId,
        ...(limit !== undefined ? { limit } : {})
      })
      .pipe(swallowConvexError<ReadonlyArray<GatewayUsageReceiptRecord>>([])),

  getAutoRecharge: (accountId) =>
    convexAdmin
      .query<GatewayAutoRechargeConfig | null>("gateway:getAutoRechargeInternal", { accountId })
      .pipe(swallowConvexError<GatewayAutoRechargeConfig | null>(null)),

  upsertAutoRecharge: (cfg) =>
    convexAdmin
      .mutation<GatewayAutoRechargeConfig | null>("gateway:upsertAutoRechargeInternal", {
        accountId: cfg.accountId,
        enabled: cfg.enabled,
        thresholdUsdMicros: cfg.thresholdUsdMicros,
        rechargeAmountUsdMicros: cfg.rechargeAmountUsdMicros,
        updatedAtMs: cfg.updatedAtMs
      })
      .pipe(
        Effect.map((doc) => doc ?? cfg),
        swallowConvexError(cfg)
      ),

  createTaskBudget: (rec) =>
    convexAdmin
      .mutation<GatewayTaskBudgetRecord | null>("gateway:createTaskBudgetInternal", {
        budgetId: rec.budgetId,
        accountId: rec.accountId,
        keyId: rec.keyId,
        label: rec.label,
        capUsdMicros: rec.capUsdMicros,
        createdAtMs: rec.createdAtMs
      })
      .pipe(
        Effect.map((doc) => doc ?? rec),
        swallowConvexError(rec)
      ),

  listTaskBudgets: (accountId, keyId) =>
    convexAdmin
      .query<ReadonlyArray<GatewayTaskBudgetRecord>>("gateway:listTaskBudgetsInternal", {
        accountId,
        ...(keyId !== undefined ? { keyId } : {})
      })
      .pipe(swallowConvexError<ReadonlyArray<GatewayTaskBudgetRecord>>([])),

  getTaskBudget: (budgetId) =>
    convexAdmin
      .query<GatewayTaskBudgetRecord | null>("gateway:getTaskBudgetInternal", { budgetId })
      .pipe(swallowConvexError<GatewayTaskBudgetRecord | null>(null)),

  patchTaskBudget: (args) =>
    convexAdmin
      .mutation<{
        readonly ok: boolean
        readonly code?: string | undefined
        readonly budget: GatewayTaskBudgetRecord | null
      }>("gateway:patchTaskBudgetInternal", {
        accountId: args.accountId,
        keyId: args.keyId,
        budgetId: args.budgetId,
        ...(args.label !== undefined ? { label: args.label } : {}),
        ...(args.capUsdMicros !== undefined ? { capUsdMicros: args.capUsdMicros } : {}),
        updatedAtMs: args.updatedAtMs
      })
      .pipe(
        Effect.map((res) => ({ ok: res.ok, code: res.code, value: res.budget })),
        swallowConvexError<GatewayV1StoreResult<GatewayTaskBudgetRecord>>({
          ok: false,
          code: "store_unavailable",
          value: null
        })
      ),

  closeTaskBudget: (args) =>
    convexAdmin
      .mutation<{
        readonly ok: boolean
        readonly code?: string | undefined
        readonly budget: GatewayTaskBudgetRecord | null
      }>("gateway:closeTaskBudgetInternal", args)
      .pipe(
        Effect.map((res) => ({ ok: res.ok, code: res.code, value: res.budget })),
        swallowConvexError<GatewayV1StoreResult<GatewayTaskBudgetRecord>>({
          ok: false,
          code: "store_unavailable",
          value: null
        })
      ),

  holdTaskBudget: (args) =>
    convexAdmin
      .mutation<{
        readonly ok: boolean
        readonly code?: string | undefined
        readonly holdMicros: number
      }>("gateway:holdTaskBudgetInternal", args)
      .pipe(
        swallowConvexError<{
          readonly ok: boolean
          readonly code?: string | undefined
          readonly holdMicros: number
        }>({
          ok: false,
          code: "store_unavailable",
          holdMicros: 0
        })
      ),

  settleTaskBudgetHold: (args) =>
    convexAdmin
      .mutation("gateway:settleTaskBudgetInternal", args)
      .pipe(
        Effect.asVoid,
        Effect.catch(() => Effect.void)
      )
})
