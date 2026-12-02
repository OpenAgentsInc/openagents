/**
 * Durable workflow persistence layer supporting both:
 * 1. Serializable in-memory backing store (for deterministic crash/restart tests & local dev)
 * 2. Self-hosted Convex Confect persistence (`projectWorkflows`, `workflowRuns`,
 *    `workflowKv`, `workflowSignals`) via `ConvexAdminClient`
 */
import { Context, Effect, Layer } from "effect"
import type { RepoScriptApprovalRecord } from "@openagentsinc/shared/repo-config.ts"
import type {
  WorkflowDefinitionSummary,
  WorkflowQuestionView,
  WorkflowRunStatus,
  WorkflowRunSubject,
  WorkflowRunView,
  WorkflowStepView,
  WorkflowTriggerConfig,
  WorkflowWebhookDeliveryView
} from "@openagentsinc/shared/workflows.ts"
import {
  ConvexAdminClient,
  type ConvexAdminClientApi,
  resolveConvexAdminEnv
} from "../ConvexAdminClient.ts"

export interface PersistedClockEntry {
  readonly name: string
  readonly deferredName: string
  readonly wakeAtMs: number
  readonly fired: boolean
}

export interface PersistedPoolHold {
  readonly pool: string
  readonly limit: number
  readonly stepName: string
  readonly acquiredAtMs: number
}

export interface StoredWorkflowJournal {
  readonly activities: Record<string, { readonly _tag: "Complete"; readonly exit: unknown }>
  readonly deferreds: Record<string, { readonly exit: unknown }>
  readonly clocks: Record<string, PersistedClockEntry>
  readonly poolHolds: Record<string, PersistedPoolHold>
  readonly executionResult?:
    | { readonly _tag: "Complete"; readonly exit: unknown }
    | { readonly _tag: "Suspended"; readonly failed?: boolean | undefined }
    | undefined
}

export const emptyWorkflowJournal = (): StoredWorkflowJournal => ({
  activities: {},
  deferreds: {},
  clocks: {},
  poolHolds: {}
})

export interface StoredWorkflowDefinition {
  readonly workflowId: string
  readonly projectId: string
  readonly accountId: string
  readonly teamId?: string | undefined
  readonly name: string
  readonly version: number
  readonly description: string
  readonly enabled: boolean
  readonly concurrency?: number | undefined
  readonly asks: Readonly<Record<string, string>>
  readonly triggers: ReadonlyArray<WorkflowTriggerConfig>
  readonly webhookSecretHash?: string | undefined
  /** Server-side only webhook secret (never exposed in public summaries). */
  readonly webhookSecret?: string | undefined
  readonly definitionJson: string
  readonly createdAtMs: number
  readonly updatedAtMs: number
}

export interface StoredWorkflowRun {
  readonly runId: string
  readonly workflowId: string
  readonly workflowName: string
  readonly workflowVersion: number
  readonly projectId: string
  readonly accountId: string
  readonly idempotencyKey: string
  readonly parentRunId: string | null
  readonly title: string
  readonly status: WorkflowRunStatus
  readonly detail: string | null
  readonly tags: ReadonlyArray<string>
  readonly subject: WorkflowRunSubject | null
  readonly payloadJson: string
  readonly resultJson: string | null
  readonly steps: ReadonlyArray<WorkflowStepView>
  readonly openQuestions: ReadonlyArray<WorkflowQuestionView>
  readonly journal: StoredWorkflowJournal
  readonly pauses: number
  readonly resumesAtMs: number | null
  readonly startedAtMs: number
  readonly endedAtMs: number | null
  readonly updatedAtMs: number
}

export interface StoredWorkflowKvEntry {
  readonly projectId: string
  readonly key: string
  readonly valueJson: string
  readonly version: number
  readonly updatedAtMs: number
}

export interface StoredWorkflowSignal {
  readonly signalId: string
  readonly projectId: string
  readonly targetRunId?: string | undefined
  readonly waitName?: string | undefined
  readonly workflowName?: string | undefined
  readonly channel?: string | undefined
  readonly payloadJson: string
  readonly status: "buffered" | "delivered" | "expired"
  readonly expiresAtMs: number
  readonly createdAtMs: number
  readonly deliveredAtMs?: number | undefined
}

export type KvBatchOp =
  | { readonly op: "set"; readonly key: string; readonly valueJson: string }
  | { readonly op: "delete"; readonly key: string }

/**
 * Plain JSON-serializable backing snapshot used for deterministic crash/restart
 * simulation and local development durability.
 */
export interface DurableWorkflowBackingSnapshot {
  readonly workflows: ReadonlyArray<StoredWorkflowDefinition>
  readonly runs: ReadonlyArray<StoredWorkflowRun>
  readonly kv: ReadonlyArray<StoredWorkflowKvEntry>
  readonly signals: ReadonlyArray<StoredWorkflowSignal>
  readonly deliveries: ReadonlyArray<WorkflowWebhookDeliveryView>
  readonly webhookDedupe: ReadonlyArray<readonly [string, number]>
  readonly repoScriptApprovals: ReadonlyArray<readonly [string, ReadonlyArray<RepoScriptApprovalRecord>]>
}

export interface DurableWorkflowBackingStore {
  readonly workflows: Map<string, StoredWorkflowDefinition>
  readonly runs: Map<string, StoredWorkflowRun>
  readonly kv: Map<string, StoredWorkflowKvEntry>
  readonly signals: Map<string, StoredWorkflowSignal>
  readonly deliveries: Array<WorkflowWebhookDeliveryView>
  readonly webhookDedupe: Map<string, number>
  readonly webhookRates: Map<string, Array<number>>
  readonly repoScriptApprovals: Map<string, Array<RepoScriptApprovalRecord>>
  readonly exportSnapshot: () => DurableWorkflowBackingSnapshot
}

export const createDurableWorkflowBackingStore = (
  snapshot?: DurableWorkflowBackingSnapshot | undefined
): DurableWorkflowBackingStore => {
  const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T
  const workflows = new Map<string, StoredWorkflowDefinition>()
  const runs = new Map<string, StoredWorkflowRun>()
  const kv = new Map<string, StoredWorkflowKvEntry>()
  const signals = new Map<string, StoredWorkflowSignal>()
  const deliveries: Array<WorkflowWebhookDeliveryView> = []
  const webhookDedupe = new Map<string, number>()
  const webhookRates = new Map<string, Array<number>>()
  const repoScriptApprovals = new Map<string, Array<RepoScriptApprovalRecord>>()

  if (snapshot !== undefined) {
    for (const w of snapshot.workflows) workflows.set(w.workflowId, clone(w))
    for (const r of snapshot.runs) runs.set(r.runId, clone(r))
    for (const e of snapshot.kv) kv.set(`${e.projectId}::${e.key}`, clone(e))
    for (const s of snapshot.signals) signals.set(s.signalId, clone(s))
    for (const d of snapshot.deliveries) deliveries.push(clone(d))
    for (const [k, exp] of snapshot.webhookDedupe) webhookDedupe.set(k, exp)
    for (const [pid, list] of snapshot.repoScriptApprovals) {
      repoScriptApprovals.set(pid, clone([...list]))
    }
  }

  return {
    workflows,
    runs,
    kv,
    signals,
    deliveries,
    webhookDedupe,
    webhookRates,
    repoScriptApprovals,
    exportSnapshot: () =>
      clone({
        workflows: [...workflows.values()],
        runs: [...runs.values()],
        kv: [...kv.values()],
        signals: [...signals.values()],
        deliveries: [...deliveries],
        webhookDedupe: [...webhookDedupe.entries()],
        repoScriptApprovals: [...repoScriptApprovals.entries()]
      })
  }
}

export const toWorkflowDefinitionSummary = (
  def: StoredWorkflowDefinition
): WorkflowDefinitionSummary => ({
  workflowId: def.workflowId,
  projectId: def.projectId,
  name: def.name,
  version: def.version,
  description: def.description,
  enabled: def.enabled,
  concurrency: def.concurrency ?? null,
  asks: { ...def.asks },
  triggers: [...def.triggers],
  createdAtMs: def.createdAtMs,
  updatedAtMs: def.updatedAtMs
})

export const toWorkflowRunView = (run: StoredWorkflowRun): WorkflowRunView => ({
  runId: run.runId,
  workflowId: run.workflowId,
  workflowName: run.workflowName,
  workflowVersion: run.workflowVersion,
  projectId: run.projectId,
  idempotencyKey: run.idempotencyKey,
  parentRunId: run.parentRunId,
  title: run.title,
  status: run.status,
  detail: run.detail,
  tags: [...run.tags],
  subject: run.subject,
  payloadJson: run.payloadJson,
  resultJson: run.resultJson,
  steps: [...run.steps],
  openQuestions: [...run.openQuestions],
  pauses: run.pauses,
  resumesAtMs: run.resumesAtMs,
  startedAtMs: run.startedAtMs,
  endedAtMs: run.endedAtMs,
  updatedAtMs: run.updatedAtMs
})

export interface WorkflowPersistenceApi {
  readonly mode: "memory" | "convex"
  readonly upsertWorkflow: (def: StoredWorkflowDefinition) => Effect.Effect<StoredWorkflowDefinition>
  readonly deleteWorkflow: (projectId: string, workflowId: string) => Effect.Effect<boolean>
  readonly getWorkflow: (workflowId: string) => Effect.Effect<StoredWorkflowDefinition | null>
  readonly listWorkflows: (projectId: string) => Effect.Effect<ReadonlyArray<StoredWorkflowDefinition>>
  readonly upsertRun: (run: StoredWorkflowRun) => Effect.Effect<StoredWorkflowRun>
  readonly getRun: (runId: string) => Effect.Effect<StoredWorkflowRun | null>
  readonly getRunByIdempotency: (
    workflowId: string,
    idempotencyKey: string
  ) => Effect.Effect<StoredWorkflowRun | null>
  readonly listRuns: (
    projectId: string,
    options?: { readonly status?: WorkflowRunStatus | undefined; readonly limit?: number | undefined }
  ) => Effect.Effect<ReadonlyArray<StoredWorkflowRun>>
  readonly listAllRuns: () => Effect.Effect<ReadonlyArray<StoredWorkflowRun>>
  readonly mutateRun: (
    runId: string,
    updater: (current: StoredWorkflowRun) => StoredWorkflowRun
  ) => Effect.Effect<StoredWorkflowRun | null>
  // Transactional KV store
  readonly kvGet: (projectId: string, key: string) => Effect.Effect<StoredWorkflowKvEntry | null>
  readonly kvSet: (
    projectId: string,
    key: string,
    valueJson: string,
    nowMs?: number
  ) => Effect.Effect<StoredWorkflowKvEntry>
  readonly kvDelete: (projectId: string, key: string) => Effect.Effect<boolean>
  readonly kvList: (
    projectId: string,
    prefix?: string
  ) => Effect.Effect<ReadonlyArray<StoredWorkflowKvEntry>>
  readonly kvApplyBatch: (
    projectId: string,
    ops: ReadonlyArray<KvBatchOp>,
    nowMs?: number
  ) => Effect.Effect<number>
  readonly kvTransaction: <A, E, R>(
    projectId: string,
    effect: (tx: {
      readonly get: (key: string) => Effect.Effect<string | undefined>
      readonly set: (key: string, valueJson: string) => Effect.Effect<void>
      readonly delete: (key: string) => Effect.Effect<void>
      readonly list: (prefix: string) => Effect.Effect<ReadonlyArray<{ readonly key: string; readonly valueJson: string }>>
    }) => Effect.Effect<A, E, R>
  ) => Effect.Effect<A, E, R>
  // Buffered signals
  readonly enqueueSignal: (signal: StoredWorkflowSignal) => Effect.Effect<StoredWorkflowSignal>
  readonly consumeSignal: (
    signalId: string,
    deliveredAtMs: number
  ) => Effect.Effect<StoredWorkflowSignal | null>
  readonly listBufferedSignals: (query: {
    readonly projectId: string
    readonly targetRunId?: string | undefined
    readonly waitName?: string | undefined
    readonly workflowName?: string | undefined
    readonly channel?: string | undefined
    readonly nowMs?: number | undefined
  }) => Effect.Effect<ReadonlyArray<StoredWorkflowSignal>>
  // Webhook deliveries, dedupe & sliding-window rate limits
  readonly claimWebhookDelivery: (
    key: string,
    ttlMs: number,
    nowMs: number
  ) => Effect.Effect<boolean>
  readonly checkWebhookRateLimit: (
    bucketKey: string,
    limitPerMinute: number,
    nowMs: number
  ) => Effect.Effect<{ readonly allowed: boolean; readonly remaining: number; readonly retryAfterMs: number }>
  readonly recordWebhookDelivery: (delivery: WorkflowWebhookDeliveryView) => Effect.Effect<void>
  readonly listWebhookDeliveries: (
    projectId: string,
    limit?: number
  ) => Effect.Effect<ReadonlyArray<WorkflowWebhookDeliveryView>>
  // Checked-in repo script approvals
  readonly listRepoScriptApprovals: (
    projectId: string
  ) => Effect.Effect<ReadonlyArray<RepoScriptApprovalRecord>>
  readonly saveRepoScriptApproval: (
    projectId: string,
    approval: RepoScriptApprovalRecord
  ) => Effect.Effect<ReadonlyArray<RepoScriptApprovalRecord>>
  readonly revokeRepoScriptApproval: (
    projectId: string,
    repoId: string,
    scriptKey: string
  ) => Effect.Effect<ReadonlyArray<RepoScriptApprovalRecord>>
  readonly exportSnapshot?: (() => DurableWorkflowBackingSnapshot) | undefined
}

const makeMemoryPersistence = (
  backing: DurableWorkflowBackingStore = createDurableWorkflowBackingStore()
): WorkflowPersistenceApi => {
  const kvKey = (projectId: string, key: string) => `${projectId}::${key}`
  // Per-project transaction mutex queue so concurrent KV transactions serialize cleanly
  const txChains = new Map<string, Promise<void>>()

  const withProjectTxLock = <A, E, R>(
    projectId: string,
    run: Effect.Effect<A, E, R>
  ): Effect.Effect<A, E, R> =>
    Effect.suspend(() => {
      const prev = txChains.get(projectId) ?? Promise.resolve()
      let release!: () => void
      const next = new Promise<void>((resolve) => {
        release = resolve
      })
      txChains.set(projectId, prev.then(() => next))
      return Effect.promise(() => prev).pipe(
        Effect.andThen(run),
        Effect.ensuring(Effect.sync(() => release()))
      )
    })

  const api: WorkflowPersistenceApi = {
    mode: "memory",
    upsertWorkflow: (def) =>
      Effect.sync(() => {
        const stored: StoredWorkflowDefinition = {
          ...def,
          asks: { ...def.asks },
          triggers: [...def.triggers]
        }
        backing.workflows.set(def.workflowId, stored)
        return stored
      }),
    deleteWorkflow: (projectId, workflowId) =>
      Effect.sync(() => {
        const existing = backing.workflows.get(workflowId)
        if (!existing || existing.projectId !== projectId) return false
        backing.workflows.delete(workflowId)
        return true
      }),
    getWorkflow: (workflowId) =>
      Effect.sync(() => backing.workflows.get(workflowId) ?? null),
    listWorkflows: (projectId) =>
      Effect.sync(() =>
        [...backing.workflows.values()]
          .filter((w) => w.projectId === projectId)
          .sort((a, b) => b.updatedAtMs - a.updatedAtMs)
      ),
    upsertRun: (run) =>
      Effect.sync(() => {
        const stored: StoredWorkflowRun = {
          ...run,
          tags: [...run.tags],
          steps: [...run.steps],
          openQuestions: [...run.openQuestions],
          journal: {
            activities: { ...run.journal.activities },
            deferreds: { ...run.journal.deferreds },
            clocks: { ...run.journal.clocks },
            poolHolds: { ...run.journal.poolHolds },
            ...(run.journal.executionResult !== undefined
              ? { executionResult: run.journal.executionResult }
              : {})
          }
        }
        backing.runs.set(run.runId, stored)
        return stored
      }),
    getRun: (runId) => Effect.sync(() => backing.runs.get(runId) ?? null),
    getRunByIdempotency: (workflowId, idempotencyKey) =>
      Effect.sync(() => {
        for (const run of backing.runs.values()) {
          if (run.workflowId === workflowId && run.idempotencyKey === idempotencyKey) {
            return run
          }
        }
        return null
      }),
    listRuns: (projectId, options) =>
      Effect.sync(() => {
        const limit = options?.limit ?? 100
        return [...backing.runs.values()]
          .filter(
            (r) =>
              r.projectId === projectId &&
              (options?.status === undefined || r.status === options.status)
          )
          .sort((a, b) => b.updatedAtMs - a.updatedAtMs)
          .slice(0, limit)
      }),
    listAllRuns: () =>
      Effect.sync(() =>
        [...backing.runs.values()].sort((a, b) => b.updatedAtMs - a.updatedAtMs)
      ),
    mutateRun: (runId, updater) =>
      Effect.sync(() => {
        const current = backing.runs.get(runId)
        if (!current) return null
        const updated = updater(current)
        backing.runs.set(runId, updated)
        return updated
      }),
    kvGet: (projectId, key) =>
      Effect.sync(() => backing.kv.get(kvKey(projectId, key)) ?? null),
    kvSet: (projectId, key, valueJson, nowMs) =>
      Effect.sync(() => {
        const composite = kvKey(projectId, key)
        const existing = backing.kv.get(composite)
        const entry: StoredWorkflowKvEntry = {
          projectId,
          key,
          valueJson,
          version: (existing?.version ?? 0) + 1,
          updatedAtMs: nowMs ?? Date.now()
        }
        backing.kv.set(composite, entry)
        return entry
      }),
    kvDelete: (projectId, key) =>
      Effect.sync(() => backing.kv.delete(kvKey(projectId, key))),
    kvList: (projectId, prefix = "") =>
      Effect.sync(() =>
        [...backing.kv.values()]
          .filter(
            (entry) =>
              entry.projectId === projectId &&
              (prefix.length === 0 || entry.key.startsWith(prefix))
          )
          .sort((a, b) => a.key.localeCompare(b.key))
      ),
    kvApplyBatch: (projectId, ops, nowMs) =>
      Effect.sync(() => {
        const ts = nowMs ?? Date.now()
        let applied = 0
        for (const item of ops) {
          const composite = kvKey(projectId, item.key)
          if (item.op === "delete") {
            if (backing.kv.delete(composite)) applied += 1
          } else {
            const prev = backing.kv.get(composite)
            backing.kv.set(composite, {
              projectId,
              key: item.key,
              valueJson: item.valueJson,
              version: (prev?.version ?? 0) + 1,
              updatedAtMs: ts
            })
            applied += 1
          }
        }
        return applied
      }),
    kvTransaction: (projectId, effect) =>
      withProjectTxLock(
        projectId,
        Effect.gen(function*() {
          // Stage reads/writes in a snapshot map; commit atomically on success, discard on failure!
          const staged = new Map<string, string | null>()
          const tx = {
            get: (key: string) =>
              Effect.sync(() => {
                if (staged.has(key)) {
                  const v = staged.get(key)
                  return v === null ? undefined : v
                }
                return backing.kv.get(kvKey(projectId, key))?.valueJson
              }),
            set: (key: string, valueJson: string) =>
              Effect.sync(() => {
                staged.set(key, valueJson)
              }),
            delete: (key: string) =>
              Effect.sync(() => {
                staged.set(key, null)
              }),
            list: (prefix: string) =>
              Effect.sync(() => {
                const merged = new Map<string, string>()
                for (const entry of backing.kv.values()) {
                  if (
                    entry.projectId === projectId &&
                    (prefix.length === 0 || entry.key.startsWith(prefix))
                  ) {
                    merged.set(entry.key, entry.valueJson)
                  }
                }
                for (const [k, v] of staged.entries()) {
                  if (prefix.length === 0 || k.startsWith(prefix)) {
                    if (v === null) merged.delete(k)
                    else merged.set(k, v)
                  }
                }
                return [...merged.entries()]
                  .sort(([a], [b]) => a.localeCompare(b))
                  .map(([key, valueJson]) => ({ key, valueJson }))
              })
          }
          const result = yield* effect(tx)
          const ops: Array<KvBatchOp> = []
          for (const [key, value] of staged.entries()) {
            if (value === null) ops.push({ op: "delete", key })
            else ops.push({ op: "set", key, valueJson: value })
          }
          if (ops.length > 0) {
            yield* api.kvApplyBatch(projectId, ops)
          }
          return result
        })
      ),
    enqueueSignal: (signal) =>
      Effect.sync(() => {
        const existing = backing.signals.get(signal.signalId)
        if (existing) return existing
        backing.signals.set(signal.signalId, signal)
        return signal
      }),
    consumeSignal: (signalId, deliveredAtMs) =>
      Effect.sync(() => {
        const existing = backing.signals.get(signalId)
        if (!existing || existing.status !== "buffered") return null
        const updated: StoredWorkflowSignal = {
          ...existing,
          status: "delivered",
          deliveredAtMs
        }
        backing.signals.set(signalId, updated)
        return updated
      }),
    listBufferedSignals: (query) =>
      Effect.sync(() => {
        const now = query.nowMs ?? Date.now()
        return [...backing.signals.values()]
          .filter((s) => {
            if (s.projectId !== query.projectId) return false
            if (s.status !== "buffered" || s.expiresAtMs <= now) return false
            if (query.targetRunId !== undefined && query.waitName !== undefined) {
              return s.targetRunId === query.targetRunId && s.waitName === query.waitName
            }
            if (query.workflowName !== undefined && query.channel !== undefined) {
              return s.workflowName === query.workflowName && s.channel === query.channel
            }
            return false
          })
          .sort((a, b) => a.createdAtMs - b.createdAtMs)
      }),
    claimWebhookDelivery: (key, ttlMs, nowMs) =>
      Effect.sync(() => {
        const existingExp = backing.webhookDedupe.get(key)
        if (existingExp !== undefined && existingExp > nowMs) {
          return false
        }
        backing.webhookDedupe.set(key, nowMs + ttlMs)
        return true
      }),
    checkWebhookRateLimit: (bucketKey, limitPerMinute, nowMs) =>
      Effect.sync(() => {
        const windowStart = nowMs - 60_000
        const prev = backing.webhookRates.get(bucketKey) ?? []
        const active = prev.filter((ts) => ts > windowStart)
        if (active.length >= limitPerMinute) {
          backing.webhookRates.set(bucketKey, active)
          const oldest = active[0] ?? nowMs
          return {
            allowed: false,
            remaining: 0,
            retryAfterMs: Math.max(1000, oldest + 60_000 - nowMs)
          }
        }
        active.push(nowMs)
        backing.webhookRates.set(bucketKey, active)
        return {
          allowed: true,
          remaining: Math.max(0, limitPerMinute - active.length),
          retryAfterMs: 0
        }
      }),
    recordWebhookDelivery: (delivery) =>
      Effect.sync(() => {
        backing.deliveries.unshift(delivery)
        if (backing.deliveries.length > 200) {
          backing.deliveries.length = 200
        }
      }),
    listWebhookDeliveries: (projectId, limit = 50) =>
      Effect.sync(() =>
        backing.deliveries
          .filter((d) => d.projectId === projectId)
          .slice(0, limit)
      ),
    listRepoScriptApprovals: (projectId) =>
      Effect.sync(() => [...(backing.repoScriptApprovals.get(projectId) ?? [])]),
    saveRepoScriptApproval: (projectId, approval) =>
      Effect.sync(() => {
        const existing = backing.repoScriptApprovals.get(projectId) ?? []
        const filtered = existing.filter(
          (item) =>
            !(item.repoId === approval.repoId && item.scriptKey === approval.scriptKey)
        )
        const next = [...filtered, approval]
        backing.repoScriptApprovals.set(projectId, next)
        return next
      }),
    revokeRepoScriptApproval: (projectId, repoId, scriptKey) =>
      Effect.sync(() => {
        const existing = backing.repoScriptApprovals.get(projectId) ?? []
        const next = existing.filter(
          (item) => !(item.repoId === repoId && item.scriptKey === scriptKey)
        )
        backing.repoScriptApprovals.set(projectId, next)
        return next
      }),
    exportSnapshot: backing.exportSnapshot
  }

  return api
}

const safeJsonParse = <T>(raw: string | undefined, fallback: T): T => {
  if (!raw || raw.trim().length === 0) return fallback
  try {
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

const mapConvexWorkflowDoc = (doc: Record<string, unknown>): StoredWorkflowDefinition => ({
  workflowId: String(doc["workflowId"] ?? ""),
  projectId: String(doc["projectId"] ?? ""),
  accountId: String(doc["accountId"] ?? ""),
  ...(typeof doc["teamId"] === "string" ? { teamId: doc["teamId"] } : {}),
  name: String(doc["name"] ?? ""),
  version: Number(doc["version"] ?? 1),
  description: String(doc["description"] ?? ""),
  enabled: Boolean(doc["enabled"]),
  ...(typeof doc["concurrency"] === "number" ? { concurrency: doc["concurrency"] } : {}),
  asks: safeJsonParse<Record<string, string>>(String(doc["asksJson"] ?? "{}"), {}),
  triggers: safeJsonParse<Array<WorkflowTriggerConfig>>(String(doc["triggersJson"] ?? "[]"), []),
  ...(typeof doc["webhookSecretHash"] === "string"
    ? { webhookSecretHash: doc["webhookSecretHash"] }
    : {}),
  definitionJson: String(doc["definitionJson"] ?? "{}"),
  createdAtMs: Number(doc["createdMs"] ?? 0),
  updatedAtMs: Number(doc["updatedMs"] ?? 0)
})

const mapConvexRunDoc = (doc: Record<string, unknown>): StoredWorkflowRun => ({
  runId: String(doc["runId"] ?? ""),
  workflowId: String(doc["workflowId"] ?? ""),
  workflowName: String(doc["workflowName"] ?? ""),
  workflowVersion: Number(doc["workflowVersion"] ?? 1),
  projectId: String(doc["projectId"] ?? ""),
  accountId: String(doc["accountId"] ?? ""),
  idempotencyKey: String(doc["idempotencyKey"] ?? ""),
  parentRunId: typeof doc["parentRunId"] === "string" ? doc["parentRunId"] : null,
  title: String(doc["title"] ?? ""),
  status: String(doc["status"] ?? "running") as WorkflowRunStatus,
  detail: typeof doc["detail"] === "string" ? doc["detail"] : null,
  tags: Array.isArray(doc["tags"]) ? doc["tags"].map(String) : [],
  subject: safeJsonParse<WorkflowRunSubject | null>(
    typeof doc["subjectJson"] === "string" ? doc["subjectJson"] : undefined,
    null
  ),
  payloadJson: String(doc["payloadJson"] ?? "{}"),
  resultJson: typeof doc["resultJson"] === "string" ? doc["resultJson"] : null,
  steps: safeJsonParse<Array<WorkflowStepView>>(String(doc["stepsJson"] ?? "[]"), []),
  openQuestions: safeJsonParse<Array<WorkflowQuestionView>>(
    String(doc["questionsJson"] ?? "[]"),
    []
  ),
  journal: safeJsonParse<StoredWorkflowJournal>(
    String(doc["journalJson"] ?? "{}"),
    emptyWorkflowJournal()
  ),
  pauses: Number(doc["pauses"] ?? 0),
  resumesAtMs: typeof doc["resumesAtMs"] === "number" ? doc["resumesAtMs"] : null,
  startedAtMs: Number(doc["startedMs"] ?? 0),
  endedAtMs: typeof doc["endedMs"] === "number" ? doc["endedMs"] : null,
  updatedAtMs: Number(doc["updatedMs"] ?? 0)
})

const makeConvexPersistence = (
  convex: ConvexAdminClientApi
): WorkflowPersistenceApi => {
  const local = makeMemoryPersistence()

  const syncRunToConvex = (run: StoredWorkflowRun): Effect.Effect<void> =>
    convex
      .mutation("workflows:upsertRunInternal", {
        runId: run.runId,
        workflowId: run.workflowId,
        workflowName: run.workflowName,
        workflowVersion: run.workflowVersion,
        projectId: run.projectId,
        accountId: run.accountId,
        idempotencyKey: run.idempotencyKey,
        ...(run.parentRunId !== null ? { parentRunId: run.parentRunId } : {}),
        title: run.title,
        status: run.status,
        ...(run.detail !== null ? { detail: run.detail } : {}),
        tags: [...run.tags],
        ...(run.subject !== null ? { subjectJson: JSON.stringify(run.subject) } : {}),
        payloadJson: run.payloadJson,
        ...(run.resultJson !== null ? { resultJson: run.resultJson } : {}),
        stepsJson: JSON.stringify(run.steps),
        questionsJson: JSON.stringify(run.openQuestions),
        journalJson: JSON.stringify(run.journal),
        pauses: run.pauses,
        ...(run.resumesAtMs !== null ? { resumesAtMs: run.resumesAtMs } : {}),
        startedMs: run.startedAtMs,
        ...(run.endedAtMs !== null ? { endedMs: run.endedAtMs } : {}),
        updatedMs: run.updatedAtMs
      })
      .pipe(Effect.asVoid, Effect.ignore)

  return {
    ...local,
    mode: "convex",
    upsertWorkflow: (def) =>
      Effect.gen(function*() {
        const stored = yield* local.upsertWorkflow(def)
        yield* convex
          .mutation("workflows:upsertWorkflowInternal", {
            workflowId: stored.workflowId,
            projectId: stored.projectId,
            accountId: stored.accountId,
            ...(stored.teamId !== undefined ? { teamId: stored.teamId } : {}),
            name: stored.name,
            version: stored.version,
            description: stored.description,
            enabled: stored.enabled,
            ...(stored.concurrency !== undefined ? { concurrency: stored.concurrency } : {}),
            asksJson: JSON.stringify(stored.asks),
            triggersJson: JSON.stringify(stored.triggers),
            ...(stored.webhookSecretHash !== undefined
              ? { webhookSecretHash: stored.webhookSecretHash }
              : {}),
            definitionJson: stored.definitionJson,
            createdMs: stored.createdAtMs,
            updatedMs: stored.updatedAtMs
          })
          .pipe(Effect.ignore)
        return stored
      }),
    deleteWorkflow: (projectId, workflowId) =>
      Effect.gen(function*() {
        const deleted = yield* local.deleteWorkflow(projectId, workflowId)
        const remote = yield* convex
          .mutation<boolean>("workflows:deleteWorkflowInternal", { projectId, workflowId })
          .pipe(Effect.orElseSucceed(() => deleted))
        return deleted || remote
      }),
    getWorkflow: (workflowId) =>
      Effect.gen(function*() {
        const cached = yield* local.getWorkflow(workflowId)
        if (cached !== null) return cached
        const raw = yield* convex
          .query<Record<string, unknown> | null>("workflows:getWorkflowInternal", { workflowId })
          .pipe(Effect.orElseSucceed(() => null))
        if (!raw) return null
        const mapped = mapConvexWorkflowDoc(raw)
        yield* local.upsertWorkflow(mapped)
        return mapped
      }),
    listWorkflows: (projectId) =>
      Effect.gen(function*() {
        const remote = yield* convex
          .query<ReadonlyArray<Record<string, unknown>>>("workflows:listWorkflowsInternal", {
            projectId
          })
          .pipe(Effect.orElseSucceed(() => null))
        if (remote !== null) {
          const mapped = remote.map(mapConvexWorkflowDoc)
          for (const w of mapped) {
            yield* local.upsertWorkflow(w)
          }
          return mapped
        }
        return yield* local.listWorkflows(projectId)
      }),
    upsertRun: (run) =>
      Effect.gen(function*() {
        const stored = yield* local.upsertRun(run)
        yield* syncRunToConvex(stored)
        return stored
      }),
    mutateRun: (runId, updater) =>
      Effect.gen(function*() {
        const updated = yield* local.mutateRun(runId, updater)
        if (updated !== null) {
          yield* syncRunToConvex(updated)
        }
        return updated
      }),
    getRun: (runId) =>
      Effect.gen(function*() {
        const cached = yield* local.getRun(runId)
        if (cached !== null) return cached
        const raw = yield* convex
          .query<Record<string, unknown> | null>("workflows:getRunInternal", { runId })
          .pipe(Effect.orElseSucceed(() => null))
        if (!raw) return null
        const mapped = mapConvexRunDoc(raw)
        yield* local.upsertRun(mapped)
        return mapped
      }),
    listRuns: (projectId, options) =>
      Effect.gen(function*() {
        const remote = yield* convex
          .query<ReadonlyArray<Record<string, unknown>>>("workflows:listRunsInternal", {
            projectId,
            ...(options?.status !== undefined ? { status: options.status } : {}),
            ...(options?.limit !== undefined ? { limit: options.limit } : {})
          })
          .pipe(Effect.orElseSucceed(() => null))
        if (remote !== null) {
          const mapped = remote.map(mapConvexRunDoc)
          for (const r of mapped) {
            yield* local.upsertRun(r)
          }
          return mapped
        }
        return yield* local.listRuns(projectId, options)
      }),
    kvApplyBatch: (projectId, ops, nowMs) =>
      Effect.gen(function*() {
        const applied = yield* local.kvApplyBatch(projectId, ops, nowMs)
        if (ops.length > 0) {
          yield* convex
            .mutation("workflows:kvApplyBatchInternal", { projectId, ops: [...ops] })
            .pipe(Effect.ignore)
        }
        return applied
      }),
    enqueueSignal: (signal) =>
      Effect.gen(function*() {
        const stored = yield* local.enqueueSignal(signal)
        yield* convex
          .mutation("workflows:enqueueSignalInternal", {
            signalId: stored.signalId,
            projectId: stored.projectId,
            ...(stored.targetRunId !== undefined ? { targetRunId: stored.targetRunId } : {}),
            ...(stored.waitName !== undefined ? { waitName: stored.waitName } : {}),
            ...(stored.workflowName !== undefined ? { workflowName: stored.workflowName } : {}),
            ...(stored.channel !== undefined ? { channel: stored.channel } : {}),
            payloadJson: stored.payloadJson,
            status: stored.status,
            expiresAtMs: stored.expiresAtMs,
            createdMs: stored.createdAtMs
          })
          .pipe(Effect.ignore)
        return stored
      }),
    consumeSignal: (signalId, deliveredAtMs) =>
      Effect.gen(function*() {
        const consumed = yield* local.consumeSignal(signalId, deliveredAtMs)
        yield* convex
          .mutation("workflows:consumeSignalInternal", { signalId, deliveredMs: deliveredAtMs })
          .pipe(Effect.ignore)
        return consumed
      })
  }
}

export class WorkflowPersistence extends Context.Service<
  WorkflowPersistence,
  WorkflowPersistenceApi
>()("openagents/WorkflowPersistence") {
  static readonly makeMemory = makeMemoryPersistence
  static readonly makeConvex = makeConvexPersistence

  static readonly layerMemory = (
    backing?: DurableWorkflowBackingStore
  ): Layer.Layer<WorkflowPersistence> =>
    Layer.sync(WorkflowPersistence, () =>
      WorkflowPersistence.of(makeMemoryPersistence(backing))
    )

  static readonly layerFromEnv: Layer.Layer<WorkflowPersistence> = Layer.sync(
    WorkflowPersistence,
    () => {
      const env = resolveConvexAdminEnv()
      if (env !== null) {
        return WorkflowPersistence.of(makeConvexPersistence(ConvexAdminClient.make(env)))
      }
      return WorkflowPersistence.of(makeMemoryPersistence())
    }
  )
}
