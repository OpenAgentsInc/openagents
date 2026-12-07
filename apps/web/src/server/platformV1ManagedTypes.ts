// Firm reason: 1 (Focused PlatformV1ManagedService document types, wire serializers, and deployment concurrency pool helpers extracted to stay under 1,500-line ceiling #14420).
import { randomBytes } from "node:crypto"
import type { Effect } from "effect"
import type {
  V1AppendManagedEventsRequest,
  V1CreateManagedSessionRequest,
  V1UpdateManagedSessionRequest,
  V1UpsertAgentRequest,
  V1UpsertDeploymentRequest,
  V1UpsertEnvironmentRequest,
  V1UpsertSessionResourceRequest
} from "@openagentsinc/shared/platform-v1.ts"
import type { ProResourceOwnerScope } from "@openagentsinc/shared/pro-context.ts"
import type { PlatformV1Error } from "./PlatformV1CoreService.ts"

export const makePrefixedId = (prefix: string): string =>
  `${prefix}_${randomBytes(10).toString("hex")}`

export const toIso = (ms: number): string => new Date(ms).toISOString()

export interface StoredAgentVersionDoc {
  readonly agentVersionId: string
  readonly agentId: string
  readonly version: number
  readonly name: string
  readonly description?: string | undefined
  readonly model: string
  readonly effort?: string | undefined
  readonly inferenceGeo?: string | undefined
  readonly system?: string | undefined
  readonly tools: ReadonlyArray<unknown>
  readonly skills: ReadonlyArray<unknown>
  readonly mcpServers: ReadonlyArray<unknown>
  readonly multiagent?: Record<string, unknown> | undefined
  readonly autonomy?: Record<string, unknown> | undefined
  readonly createdMs: number
}

export interface StoredAgentDoc {
  readonly agentId: string
  readonly ownerScope: ProResourceOwnerScope
  readonly ownerId: string
  readonly projectId?: string | undefined
  readonly teamId?: string | undefined
  readonly version: number
  readonly name: string
  readonly description?: string | undefined
  readonly model: string
  readonly effort?: string | undefined
  readonly inferenceGeo?: string | undefined
  readonly system?: string | undefined
  readonly tools: ReadonlyArray<unknown>
  readonly skills: ReadonlyArray<unknown>
  readonly mcpServers: ReadonlyArray<unknown>
  readonly multiagent?: Record<string, unknown> | undefined
  readonly autonomy?: Record<string, unknown> | undefined
  readonly status: "active" | "archived"
  readonly metadata: Record<string, string>
  readonly createdMs: number
  readonly updatedMs: number
  readonly archivedMs?: number | undefined
}

export interface StoredManagedThreadDoc {
  readonly threadId: string
  readonly sessionId: string
  readonly parentThreadId?: string | undefined
  readonly role: "coordinator" | "subagent" | "evaluator"
  readonly status: "running" | "idle" | "rescheduling" | "archived" | "terminated"
  readonly createdMs: number
  readonly updatedMs: number
}

export interface StoredManagedEventDoc {
  readonly eventId: string
  readonly sessionId: string
  readonly threadId: string
  readonly seq: number
  readonly type: string
  readonly data: Record<string, unknown>
  readonly interactionId?: string | undefined
  readonly createdMs: number
}

export interface StoredSessionResourceDoc {
  readonly resourceId: string
  readonly sessionId: string
  readonly kind: V1UpsertSessionResourceRequest["kind"]
  readonly sourceRefId: string
  readonly mountPath: string
  readonly accessMode: "read_only" | "read_write"
  readonly repoRef?: string | undefined
  readonly createdMs: number
  readonly updatedMs: number
}

export interface StoredManagedSessionDoc {
  readonly sessionId: string
  readonly primaryThreadId: string
  readonly ownerScope: ProResourceOwnerScope
  readonly ownerId: string
  readonly projectId?: string | undefined
  readonly teamId?: string | undefined
  readonly title: string
  readonly agentId?: string | undefined
  readonly agentVersion?: number | undefined
  readonly agentSnapshot: Record<string, unknown>
  readonly environmentId?: string | undefined
  readonly desktopHostId?: string | undefined
  readonly vaultIds: ReadonlyArray<string>
  readonly memoryStoreIds: ReadonlyArray<string>
  readonly status: "running" | "idle" | "rescheduling" | "archived" | "terminated"
  readonly budgetUsdMicros?: number | undefined
  readonly costUsdMicros: number
  readonly metadata: Record<string, string>
  readonly createdMs: number
  readonly updatedMs: number
  readonly archivedMs?: number | undefined
}

export interface StoredEnvironmentDoc {
  readonly environmentId: string
  readonly accountId: string
  readonly projectId?: string | undefined
  readonly teamId?: string | undefined
  readonly name: string
  readonly description: string
  readonly kind: "cloud" | "self_hosted"
  readonly networkingType: "unrestricted" | "limited" | "none"
  readonly allowedHosts: ReadonlyArray<string>
  readonly packages: ReadonlyArray<string>
  readonly desktopHostId?: string | undefined
  readonly status: "active" | "archived"
  readonly metadata: Record<string, string>
  readonly workItems: Array<{
    readonly workId: string
    readonly sessionId?: string | undefined
    status: "running" | "stopped" | "completed"
    readonly startedMs: number
    stoppedMs?: number | undefined
  }>
  readonly createdMs: number
  readonly updatedMs: number
  readonly archivedMs?: number | undefined
}

export interface StoredDeploymentDoc {
  readonly deploymentId: string
  readonly ownerScope: ProResourceOwnerScope
  readonly ownerId: string
  readonly projectId?: string | undefined
  readonly teamId?: string | undefined
  readonly name: string
  readonly agentId: string
  readonly agentVersion?: number | undefined
  readonly environmentId: string
  readonly vaultIds: ReadonlyArray<string>
  readonly memoryStoreIds: ReadonlyArray<string>
  readonly triggerKind: "cron" | "webhook" | "manual"
  readonly cronExpression?: string | undefined
  readonly timezone?: string | undefined
  readonly concurrencyPoolKey?: string | undefined
  readonly maxConcurrentRuns?: number | undefined
  readonly budgetUsdMicros?: number | undefined
  readonly status: "active" | "paused" | "archived"
  readonly metadata: Record<string, string>
  readonly createdMs: number
  readonly updatedMs: number
  readonly archivedMs?: number | undefined
}

export type DeploymentRunStatus = "running" | "queued" | "completed" | "stopped" | "failed"
export type DeploymentRunPoolPosition = "running" | "queued"

export interface StoredDeploymentRunDoc {
  readonly deploymentRunId: string
  readonly deploymentId: string
  readonly ownerScope: ProResourceOwnerScope
  readonly ownerId: string
  readonly projectId?: string | undefined
  readonly triggerType: "cron" | "webhook" | "manual"
  readonly subjectKey?: string | undefined
  readonly concurrencyPoolKey?: string | undefined
  status: DeploymentRunStatus
  poolPosition?: DeploymentRunPoolPosition | undefined
  readonly sessionId: string
  readonly seq: number
  readonly createdMs: number
  endedMs?: number | undefined
}

export interface UpsertDeploymentWithPoolInput extends V1UpsertDeploymentRequest {
  readonly concurrencyPoolKey?: string | undefined
  readonly concurrency_pool_key?: string | undefined
  readonly maxConcurrentRuns?: number | undefined
  readonly max_concurrent_runs?: number | undefined
}

export interface TriggerDeploymentRunOptions {
  readonly subjectKey?: string | undefined
  readonly subject_key?: string | undefined
  readonly dedupeActiveSubject?: boolean | undefined
  readonly triggerType?: "cron" | "webhook" | "manual" | undefined
}

export interface ListDeploymentRunsFilter {
  readonly deploymentId?: string | undefined
  readonly subjectKey?: string | undefined
  readonly status?: DeploymentRunStatus | undefined
  readonly concurrencyPoolKey?: string | undefined
}

export interface PlatformV1ManagedServiceApi {
  readonly createAgent: (
    accountId: string,
    req: V1UpsertAgentRequest
  ) => Effect.Effect<Record<string, unknown>, PlatformV1Error>
  readonly listAgents: (
    accountId: string,
    includeArchived?: boolean
  ) => Effect.Effect<ReadonlyArray<Record<string, unknown>>>
  readonly getAgent: (
    accountId: string,
    agentId: string
  ) => Effect.Effect<Record<string, unknown>, PlatformV1Error>
  readonly updateAgent: (
    accountId: string,
    agentId: string,
    req: V1UpsertAgentRequest
  ) => Effect.Effect<Record<string, unknown>, PlatformV1Error>
  readonly archiveAgent: (
    accountId: string,
    agentId: string
  ) => Effect.Effect<Record<string, unknown>, PlatformV1Error>
  readonly listAgentVersions: (
    accountId: string,
    agentId: string
  ) => Effect.Effect<ReadonlyArray<Record<string, unknown>>, PlatformV1Error>
  readonly createSession: (
    accountId: string,
    req: V1CreateManagedSessionRequest
  ) => Effect.Effect<Record<string, unknown>, PlatformV1Error>
  readonly listSessions: (
    accountId: string,
    includeArchived?: boolean
  ) => Effect.Effect<ReadonlyArray<Record<string, unknown>>>
  readonly getSession: (
    accountId: string,
    sessionId: string
  ) => Effect.Effect<Record<string, unknown>, PlatformV1Error>
  readonly updateSession: (
    accountId: string,
    sessionId: string,
    req: V1UpdateManagedSessionRequest
  ) => Effect.Effect<Record<string, unknown>, PlatformV1Error>
  readonly archiveSession: (
    accountId: string,
    sessionId: string
  ) => Effect.Effect<Record<string, unknown>, PlatformV1Error>
  readonly deleteSession: (
    accountId: string,
    sessionId: string
  ) => Effect.Effect<Record<string, unknown>, PlatformV1Error>
  readonly appendSessionEvents: (
    accountId: string,
    sessionId: string,
    req: V1AppendManagedEventsRequest
  ) => Effect.Effect<Record<string, unknown>, PlatformV1Error>
  readonly listSessionEvents: (
    accountId: string,
    sessionId: string,
    threadId?: string | undefined
  ) => Effect.Effect<ReadonlyArray<Record<string, unknown>>, PlatformV1Error>
  readonly formatSessionEventsSse: (
    accountId: string,
    sessionId: string,
    threadId?: string | undefined
  ) => Effect.Effect<string, PlatformV1Error>
  readonly listSessionThreads: (
    accountId: string,
    sessionId: string
  ) => Effect.Effect<ReadonlyArray<Record<string, unknown>>, PlatformV1Error>
  readonly getSessionThread: (
    accountId: string,
    sessionId: string,
    threadId: string
  ) => Effect.Effect<Record<string, unknown>, PlatformV1Error>
  readonly archiveSessionThread: (
    accountId: string,
    sessionId: string,
    threadId: string
  ) => Effect.Effect<Record<string, unknown>, PlatformV1Error>
  readonly upsertSessionResource: (
    accountId: string,
    sessionId: string,
    req: V1UpsertSessionResourceRequest,
    resourceId?: string | undefined
  ) => Effect.Effect<Record<string, unknown>, PlatformV1Error>
  readonly listSessionResources: (
    accountId: string,
    sessionId: string
  ) => Effect.Effect<ReadonlyArray<Record<string, unknown>>, PlatformV1Error>
  readonly getSessionResource: (
    accountId: string,
    sessionId: string,
    resourceId: string
  ) => Effect.Effect<Record<string, unknown>, PlatformV1Error>
  readonly deleteSessionResource: (
    accountId: string,
    sessionId: string,
    resourceId: string
  ) => Effect.Effect<Record<string, unknown>, PlatformV1Error>
  readonly createEnvironment: (
    accountId: string,
    req: V1UpsertEnvironmentRequest
  ) => Effect.Effect<Record<string, unknown>, PlatformV1Error>
  readonly listEnvironments: (
    accountId: string,
    includeArchived?: boolean
  ) => Effect.Effect<ReadonlyArray<Record<string, unknown>>>
  readonly getEnvironment: (
    accountId: string,
    envId: string
  ) => Effect.Effect<Record<string, unknown>, PlatformV1Error>
  readonly updateEnvironment: (
    accountId: string,
    envId: string,
    req: V1UpsertEnvironmentRequest
  ) => Effect.Effect<Record<string, unknown>, PlatformV1Error>
  readonly archiveEnvironment: (
    accountId: string,
    envId: string
  ) => Effect.Effect<Record<string, unknown>, PlatformV1Error>
  readonly deleteEnvironment: (
    accountId: string,
    envId: string
  ) => Effect.Effect<Record<string, unknown>, PlatformV1Error>
  readonly listEnvironmentWork: (
    accountId: string,
    envId: string
  ) => Effect.Effect<ReadonlyArray<Record<string, unknown>>, PlatformV1Error>
  readonly getEnvironmentWorkStats: (
    accountId: string,
    envId: string
  ) => Effect.Effect<Record<string, unknown>, PlatformV1Error>
  readonly stopEnvironmentWork: (
    accountId: string,
    envId: string,
    workId: string
  ) => Effect.Effect<Record<string, unknown>, PlatformV1Error>
  readonly createDeployment: (
    accountId: string,
    req: UpsertDeploymentWithPoolInput
  ) => Effect.Effect<Record<string, unknown>, PlatformV1Error>
  readonly listDeployments: (
    accountId: string,
    includeArchived?: boolean
  ) => Effect.Effect<ReadonlyArray<Record<string, unknown>>>
  readonly getDeployment: (
    accountId: string,
    deploymentId: string
  ) => Effect.Effect<Record<string, unknown>, PlatformV1Error>
  readonly updateDeployment: (
    accountId: string,
    deploymentId: string,
    req: UpsertDeploymentWithPoolInput
  ) => Effect.Effect<Record<string, unknown>, PlatformV1Error>
  readonly setDeploymentStatus: (
    accountId: string,
    deploymentId: string,
    status: "active" | "paused" | "archived"
  ) => Effect.Effect<Record<string, unknown>, PlatformV1Error>
  readonly triggerDeploymentRun: (
    accountId: string,
    deploymentId: string,
    opts?: TriggerDeploymentRunOptions | undefined
  ) => Effect.Effect<Record<string, unknown>, PlatformV1Error>
  readonly completeDeploymentRun: (
    accountId: string,
    runId: string,
    opts?: { readonly status?: "completed" | "stopped" | "failed" | undefined } | undefined
  ) => Effect.Effect<Record<string, unknown>, PlatformV1Error>
  readonly listDeploymentRuns: (
    accountId: string,
    deploymentIdOrFilter?: string | ListDeploymentRunsFilter | undefined,
    opts?: ListDeploymentRunsFilter | undefined
  ) => Effect.Effect<ReadonlyArray<Record<string, unknown>>>
  readonly getDeploymentRun: (
    accountId: string,
    runId: string
  ) => Effect.Effect<Record<string, unknown>, PlatformV1Error>
}

export const toAgentWire = (a: StoredAgentDoc): Record<string, unknown> => ({
  id: a.agentId,
  type: "agent",
  version: a.version,
  name: a.name,
  description: a.description ?? null,
  model: a.model,
  effort: a.effort ?? null,
  inference_geo: a.inferenceGeo ?? null,
  system: a.system ?? null,
  tools: [...a.tools],
  skills: [...a.skills],
  mcp_servers: [...a.mcpServers],
  status: a.status,
  metadata: { ...a.metadata },
  created_at: toIso(a.createdMs),
  updated_at: toIso(a.updatedMs),
  archived_at: a.archivedMs !== undefined ? toIso(a.archivedMs) : null
})

export const toAgentVersionWire = (v: StoredAgentVersionDoc): Record<string, unknown> => ({
  id: v.agentVersionId,
  type: "agent_version",
  agent_id: v.agentId,
  version: v.version,
  name: v.name,
  description: v.description ?? null,
  model: v.model,
  system: v.system ?? null,
  tools: [...v.tools],
  skills: [...v.skills],
  mcp_servers: [...v.mcpServers],
  created_at: toIso(v.createdMs)
})

export const toSessionWire = (s: StoredManagedSessionDoc): Record<string, unknown> => ({
  id: s.sessionId,
  type: "session",
  primary_thread_id: s.primaryThreadId,
  project_id: s.projectId ?? null,
  team_id: s.teamId ?? null,
  title: s.title,
  agent_id: s.agentId ?? null,
  agent_version: s.agentVersion ?? null,
  environment_id: s.environmentId ?? null,
  desktop_host_id: s.desktopHostId ?? null,
  vault_ids: [...s.vaultIds],
  memory_store_ids: [...s.memoryStoreIds],
  status: s.status,
  budget_usd_micros: s.budgetUsdMicros ?? null,
  cost_usd_micros: s.costUsdMicros,
  metadata: { ...s.metadata },
  created_at: toIso(s.createdMs),
  updated_at: toIso(s.updatedMs),
  archived_at: s.archivedMs !== undefined ? toIso(s.archivedMs) : null
})

export const toThreadWire = (t: StoredManagedThreadDoc): Record<string, unknown> => ({
  id: t.threadId,
  type: "session_thread",
  session_id: t.sessionId,
  parent_thread_id: t.parentThreadId ?? null,
  role: t.role,
  status: t.status,
  created_at: toIso(t.createdMs),
  updated_at: toIso(t.updatedMs)
})

export const toEventWire = (e: StoredManagedEventDoc): Record<string, unknown> => ({
  id: e.eventId,
  type: e.type,
  session_id: e.sessionId,
  thread_id: e.threadId,
  sequence: e.seq,
  data: e.data,
  ...(e.interactionId ? { interaction_id: e.interactionId } : {}),
  processed_at: toIso(e.createdMs)
})

export const toResourceWire = (r: StoredSessionResourceDoc): Record<string, unknown> => ({
  id: r.resourceId,
  type: "session_resource",
  session_id: r.sessionId,
  kind: r.kind,
  source_ref_id: r.sourceRefId,
  mount_path: r.mountPath,
  access_mode: r.accessMode,
  repo_ref: r.repoRef ?? null,
  created_at: toIso(r.createdMs),
  updated_at: toIso(r.updatedMs)
})

export const toEnvironmentWire = (e: StoredEnvironmentDoc): Record<string, unknown> => ({
  id: e.environmentId,
  type: "environment",
  name: e.name,
  description: e.description,
  kind: e.kind,
  networking: {
    type: e.networkingType,
    allowed_hosts: [...e.allowedHosts]
  },
  packages: [...e.packages],
  desktop_host_id: e.desktopHostId ?? null,
  status: e.status,
  metadata: { ...e.metadata },
  created_at: toIso(e.createdMs),
  updated_at: toIso(e.updatedMs),
  archived_at: e.archivedMs !== undefined ? toIso(e.archivedMs) : null
})

export const toDeploymentWire = (d: StoredDeploymentDoc): Record<string, unknown> => ({
  id: d.deploymentId,
  type: "deployment",
  name: d.name,
  agent_id: d.agentId,
  agent_version: d.agentVersion ?? null,
  environment_id: d.environmentId,
  vault_ids: [...d.vaultIds],
  memory_store_ids: [...d.memoryStoreIds],
  trigger: {
    kind: d.triggerKind,
    cron_expression: d.cronExpression ?? null,
    timezone: d.timezone ?? "UTC"
  },
  concurrency_pool_key: d.concurrencyPoolKey ?? null,
  concurrencyPoolKey: d.concurrencyPoolKey ?? null,
  max_concurrent_runs: d.maxConcurrentRuns ?? null,
  maxConcurrentRuns: d.maxConcurrentRuns ?? null,
  budget_usd_micros: d.budgetUsdMicros ?? null,
  status: d.status,
  metadata: { ...d.metadata },
  created_at: toIso(d.createdMs),
  updated_at: toIso(d.updatedMs),
  archived_at: d.archivedMs !== undefined ? toIso(d.archivedMs) : null
})

export const toDeploymentRunWire = (r: StoredDeploymentRunDoc): Record<string, unknown> => ({
  id: r.deploymentRunId,
  type: "deployment_run",
  deployment_id: r.deploymentId,
  trigger_type: r.triggerType,
  session_id: r.sessionId,
  status: r.status,
  pool_position: r.poolPosition ?? null,
  poolPosition: r.poolPosition ?? null,
  concurrency_pool_key: r.concurrencyPoolKey ?? null,
  subject_key: r.subjectKey ?? null,
  subjectKey: r.subjectKey ?? null,
  created_at: toIso(r.createdMs),
  ended_at: r.endedMs !== undefined ? toIso(r.endedMs) : null
})

export const resolveEffectivePoolKey = (d: StoredDeploymentDoc): string | undefined => {
  const clean = (d.concurrencyPoolKey ?? "").trim()
  if (clean.length > 0) return clean
  if (d.maxConcurrentRuns !== undefined && d.maxConcurrentRuns > 0) {
    return `depl_pool:${d.deploymentId}`
  }
  return undefined
}

export const parsePoolSettings = (
  req: UpsertDeploymentWithPoolInput,
  fallback?: {
    readonly concurrencyPoolKey?: string | undefined
    readonly maxConcurrentRuns?: number | undefined
  }
): {
  readonly concurrencyPoolKey?: string | undefined
  readonly maxConcurrentRuns?: number | undefined
} => {
  const rawKey =
    req.concurrencyPoolKey ??
    req.concurrency_pool_key ??
    req.metadata?.["concurrencyPoolKey"] ??
    req.metadata?.["concurrency_pool_key"] ??
    fallback?.concurrencyPoolKey
  const cleanKey = (rawKey ?? "").trim() || undefined

  const rawMax =
    req.maxConcurrentRuns ??
    req.max_concurrent_runs ??
    (req.metadata?.["maxConcurrentRuns"] !== undefined
      ? Number(req.metadata["maxConcurrentRuns"])
      : req.metadata?.["max_concurrent_runs"] !== undefined
        ? Number(req.metadata["max_concurrent_runs"])
        : fallback?.maxConcurrentRuns)
  const maxConcurrentRuns =
    rawMax !== undefined && Number.isFinite(rawMax) && rawMax > 0
      ? Math.floor(rawMax)
      : undefined

  return {
    ...(cleanKey ? { concurrencyPoolKey: cleanKey } : {}),
    ...(maxConcurrentRuns !== undefined ? { maxConcurrentRuns } : {})
  }
}
