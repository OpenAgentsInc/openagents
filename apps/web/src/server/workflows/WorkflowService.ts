/**
 * Multi-Provider Durable Workflows control-plane service (`WorkflowService`).
 *
 * Orchestrates Effect v4 `effect/workflow` executions backed by `WorkflowPersistence`,
 * coordinates human `ask()` approval gates, buffered `wait()`/`signal()` messaging,
 * concurrency pools (`within`), transactional KV `store`, HMAC-SHA256 webhooks with
 * `<webhook-data-...>` prompt-injection sandboxing, cron triggers, and GitHub PR/issue
 * event triggers.
 */
import { createHash, randomUUID } from "node:crypto"
import {
  Cause,
  Clock,
  Context,
  Duration,
  Effect,
  Exit,
  Layer,
  Option,
  Schema,
  Scope
} from "effect"
import { WorkflowEngine } from "effect/workflow"
import type { AgentRuntimeKind } from "@openagentsinc/shared/agent-runtimes.ts"
import {
  computeNextCronRunMs,
  validateCronExpression
} from "@openagentsinc/shared/cron-schedule.ts"
import {
  createRepoScriptApproval,
  evaluateRepoScriptApprovalGate,
  extractRepoScripts,
  parseOpenAgentsRepoConfig,
  resolveFourTierSettings,
  type OpenAgentsRepoConfig,
  type RepoScriptApprovalRecord,
  type TierSettingsOverride
} from "@openagentsinc/shared/repo-config.ts"
import {
  isTerminalWorkflowRunStatus,
  type ProjectWorkflowsSnapshot,
  type WorkflowAskChoice,
  type WorkflowDefinitionSummary,
  type WorkflowEffortLevel,
  type WorkflowExecutionTarget,
  type WorkflowProviderKind,
  type WorkflowQuestionView,
  type WorkflowRunView,
  type WorkflowTriggerConfig,
  type WorkflowWebhookDeliveryView
} from "@openagentsinc/shared/workflows.ts"
import { AgentRuntimeStore } from "../AgentRuntimeStore.ts"
import { FireLoopMonitor, type FireLoopMonitorApi } from "../FireLoopMonitor.ts"
import { MobilePushService, type MobilePushServiceApi } from "../MobilePushService.ts"
import { ProjectWorkspaceStore } from "../ProjectWorkspaceStore.ts"
import { RemoteRuntimeAdapter } from "../runtimes/RemoteRuntimeAdapter.ts"
import { SessionHub } from "../SessionHub.ts"
import {
  DEFAULT_WORKFLOW_WEBHOOK_DEDUPE_TTL_MS,
  DEFAULT_WORKFLOW_WEBHOOK_RATE_LIMIT_PER_MIN,
  evaluateWebhookFilters,
  extractWebhookDeliveryId,
  MAX_WORKFLOW_WEBHOOK_BODY_BYTES,
  normalizeWebhookHeaders,
  parseGitHubWorkflowTriggerEvent,
  redactWebhookHeaders,
  renderSandboxedWebhookPrompt,
  sandboxUntrustedWebhookValue,
  verifyWebhookHmacSignature,
  type WebhookFilterCondition,
  type WorkflowWebhookRequest
} from "./WebhookSandbox.ts"
import {
  WorkflowAgentRunner,
  type WorkflowAgentRunnerApi
} from "./WorkflowAgentBridge.ts"
import {
  makeDurableWorkflowEngine,
  type DurableWorkflowEngineHandle
} from "./WorkflowEngine.ts"
import {
  agent,
  ask,
  askDeferredOf,
  ConcurrencyPoolManager,
  defineWorkflow,
  errorToLine,
  makeStepContextForOnEnd,
  sleep,
  StepContext as StepContextTag,
  StepFailed,
  waitDeferredOf,
  within,
  WorkflowRunContext,
  WorkflowStop,
  type RegisteredWorkflowHandle,
  type SignalAddress,
  type WorkflowRunContextApi,
  type WorkflowSignalBrokerApi
} from "./WorkflowPrimitives.ts"
import {
  emptyWorkflowJournal,
  toWorkflowDefinitionSummary,
  toWorkflowRunView,
  WorkflowPersistence,
  type StoredWorkflowDefinition,
  type StoredWorkflowRun,
  type WorkflowPersistenceApi
} from "./WorkflowStore.ts"

export class WorkflowServiceError {
  readonly _tag = "WorkflowServiceError"
  readonly message: string
  readonly status: number
  readonly code: string
  constructor(message: string, status = 400, code = "workflow_error") {
    this.message = message
    this.status = status
    this.code = code
  }
}

export interface DeclarativeWorkflowStepSpec {
  readonly kind: "agent" | "ask" | "sleep"
  readonly name: string
  readonly brief?: string | undefined
  readonly provider?: WorkflowProviderKind | undefined
  readonly providerAccountId?: string | undefined
  readonly runtimeId?: string | undefined
  readonly runtimeKind?: AgentRuntimeKind | undefined
  readonly runtimeLabel?: string | undefined
  readonly model?: string | undefined
  readonly effort?: WorkflowEffortLevel | undefined
  readonly executionTarget?: WorkflowExecutionTarget | undefined
  readonly title?: string | undefined
  readonly body?: string | undefined
  readonly choices?: ReadonlyArray<string | WorkflowAskChoice> | undefined
  readonly askKind?: string | undefined
  readonly duration?: string | undefined
  readonly pool?: string | undefined
  readonly poolLimit?: number | undefined
}

export interface UpsertDeclarativeWorkflowInput {
  readonly workflowId?: string | undefined
  readonly name: string
  readonly version?: number | undefined
  readonly description?: string | undefined
  readonly enabled?: boolean | undefined
  readonly concurrency?: number | undefined
  readonly asks?: Readonly<Record<string, string>> | undefined
  readonly triggers?: ReadonlyArray<WorkflowTriggerConfig> | undefined
  readonly webhookSecret?: string | undefined
  readonly webhookPromptTemplate?: string | undefined
  readonly webhookFilters?: ReadonlyArray<WebhookFilterCondition> | undefined
  readonly steps?: ReadonlyArray<DeclarativeWorkflowStepSpec> | undefined
}

export interface WorkflowWebhookDispatchResult {
  readonly status: number
  readonly deliveryStatus: WorkflowWebhookDeliveryView["status"]
  readonly deliveryId: string
  readonly runId: string | null
  readonly sandboxedPrompt?: string | undefined
  readonly error?: string | undefined
}

interface OpenWaitRecord {
  readonly projectId: string
  readonly runId: string
  readonly workflowName: string
  readonly waitName: string
  readonly channel?: string | undefined
  readonly deferredName: string
}

const DEFAULT_SIGNAL_TTL_MS = 7 * 24 * 60 * 60 * 1000

const hashSecret = (secret: string): string =>
  createHash("sha256").update(`oa-wf-hook-v1:${secret}`).digest("hex")

const compileDeclarativeWorkflow = (
  spec: UpsertDeclarativeWorkflowInput
): RegisteredWorkflowHandle => {
  const version = Math.max(1, Math.floor(spec.version ?? 1))
  const steps = spec.steps ?? []
  return defineWorkflow(
    spec.name,
    {
      version,
      description: spec.description ?? "",
      payload: Schema.Struct({
        input: Schema.optional(Schema.Unknown),
        sandboxedPrompt: Schema.optional(Schema.String),
        trigger: Schema.optional(Schema.String)
      }),
      ...(spec.concurrency !== undefined ? { concurrency: spec.concurrency } : {}),
      ...(spec.asks !== undefined ? { asks: spec.asks } : {}),
      ...(spec.triggers !== undefined ? { triggers: spec.triggers } : {})
    },
    (payload) =>
      Effect.gen(function*() {
        const outputs: Record<string, unknown> = {}
        for (const s of steps) {
          const runStep = Effect.gen(function*() {
            if (s.kind === "sleep") {
              yield* sleep(s.name, (s.duration ?? "10 seconds") as Duration.Input)
              outputs[s.name] = { slept: s.duration ?? "10 seconds" }
              return
            }
            if (s.kind === "ask") {
              const ans = yield* ask(s.name, {
                title: s.title ?? s.name,
                ...(s.body !== undefined ? { body: s.body } : {}),
                choices: s.choices && s.choices.length > 0 ? s.choices : ["Approve", "Reject"],
                ...(s.askKind !== undefined ? { kind: s.askKind } : {})
              })
              outputs[s.name] = Option.isSome(ans) ? ans.value : null
              return
            }
            const baseBrief = s.brief ?? `Execute step ${s.name}`
            const fullBrief =
              typeof payload.sandboxedPrompt === "string" && payload.sandboxedPrompt.length > 0
                ? `${baseBrief}\n\n${payload.sandboxedPrompt}`
                : baseBrief
            const res = yield* agent(s.name, {
              brief: fullBrief,
              ...(s.title !== undefined ? { title: s.title } : {}),
              ...(s.provider !== undefined ? { provider: s.provider } : {}),
              ...(s.providerAccountId !== undefined
                ? { providerAccountId: s.providerAccountId }
                : {}),
              ...(s.runtimeId !== undefined ? { runtimeId: s.runtimeId } : {}),
              ...(s.runtimeKind !== undefined ? { runtimeKind: s.runtimeKind } : {}),
              ...(s.runtimeLabel !== undefined ? { runtimeLabel: s.runtimeLabel } : {}),
              ...(s.model !== undefined ? { model: s.model } : {}),
              ...(s.effort !== undefined ? { effort: s.effort } : {}),
              ...(s.executionTarget !== undefined
                ? { executionTarget: s.executionTarget }
                : {})
            })
            outputs[s.name] = {
              value: res.value,
              threadId: res.thread.threadId,
              model: res.model,
              ...(res.runtimeId !== undefined ? { runtimeId: res.runtimeId } : {}),
              ...(res.runtimeKind !== undefined ? { runtimeKind: res.runtimeKind } : {}),
              ...(res.runtimeLabel !== undefined ? { runtimeLabel: res.runtimeLabel } : {})
            }
          })

          if (s.pool && s.pool.trim().length > 0) {
            yield* within(s.pool.trim(), { limit: s.poolLimit ?? 1 }, runStep)
          } else {
            yield* runStep
          }
        }
        return outputs
      })
  )
}

export interface WorkflowServiceApi {
  readonly persistence: WorkflowPersistenceApi
  readonly poolManager: ConcurrencyPoolManager
  readonly registerWorkflow: <P, R>(input: {
    readonly projectId: string
    readonly accountId: string
    readonly workflowId?: string | undefined
    readonly webhookSecret?: string | undefined
    readonly webhookPromptTemplate?: string | undefined
    readonly webhookFilters?: ReadonlyArray<WebhookFilterCondition> | undefined
    readonly handle: RegisteredWorkflowHandle<P, R>
  }) => Effect.Effect<WorkflowDefinitionSummary>
  readonly upsertDeclarativeWorkflow: (
    accountId: string,
    projectId: string,
    input: UpsertDeclarativeWorkflowInput
  ) => Effect.Effect<WorkflowDefinitionSummary, WorkflowServiceError>
  readonly deleteWorkflow: (
    projectId: string,
    workflowId: string
  ) => Effect.Effect<boolean>
  readonly startRun: (input: {
    readonly projectId: string
    readonly accountId: string
    readonly workflowId?: string | undefined
    readonly workflowName?: string | undefined
    readonly payload: Record<string, unknown>
    readonly idempotencyKey?: string | undefined
    readonly parentRunId?: string | undefined
    readonly title?: string | undefined
  }) => Effect.Effect<WorkflowRunView, WorkflowServiceError>
  readonly awaitRun: (
    runId: string
  ) => Effect.Effect<WorkflowRunView, WorkflowServiceError>
  readonly getRun: (
    runId: string
  ) => Effect.Effect<WorkflowRunView | null>
  readonly resumeRun: (
    runId: string
  ) => Effect.Effect<WorkflowRunView, WorkflowServiceError>
  readonly recoverIncompleteRuns: () => Effect.Effect<ReadonlyArray<string>>
  readonly cancelRun: (
    runId: string,
    reason?: string
  ) => Effect.Effect<WorkflowRunView, WorkflowServiceError>
  readonly answerQuestion: (
    runId: string,
    stepName: string,
    input: {
      readonly choice: string
      readonly reason?: string | undefined
      readonly answeredBy: string
    }
  ) => Effect.Effect<WorkflowRunView, WorkflowServiceError>
  readonly withdrawQuestion: (
    runId: string,
    stepName: string,
    input: {
      readonly by: string
      readonly reason?: string | undefined
    }
  ) => Effect.Effect<WorkflowRunView, WorkflowServiceError>
  readonly sendSignal: (
    projectId: string,
    address: SignalAddress,
    value: unknown,
    options?: { readonly id?: string | undefined; readonly ttlMs?: number | undefined }
  ) => Effect.Effect<"delivered" | "buffered">
  readonly sendSignalAll: (
    projectId: string,
    address: { readonly channel: string; readonly workflow?: string | undefined },
    value: unknown
  ) => Effect.Effect<number>
  readonly sweepClocks: () => Effect.Effect<number>
  readonly handleWebhook: (input: {
    readonly projectId: string
    readonly workflowId: string
    readonly hookName: string
    readonly request: WorkflowWebhookRequest
    readonly frameId?: string | undefined
  }) => Effect.Effect<WorkflowWebhookDispatchResult>
  readonly dispatchGitHubEvent: (input: {
    readonly projectId: string
    readonly accountId: string
    readonly eventName: string
    readonly payload: unknown
    readonly deliveryId?: string | undefined
  }) => Effect.Effect<ReadonlyArray<WorkflowRunView>>
  readonly dispatchDueCronWorkflows: (
    projectId: string,
    nowMs?: number
  ) => Effect.Effect<ReadonlyArray<WorkflowRunView>>
  readonly getProjectSnapshot: (
    projectId: string
  ) => Effect.Effect<ProjectWorkflowsSnapshot>
  readonly listKv: (
    projectId: string,
    prefix?: string
  ) => Effect.Effect<ReadonlyArray<{ readonly key: string; readonly valueJson: string; readonly updatedAtMs: number }>>
  readonly setKv: (
    projectId: string,
    key: string,
    valueJson: string
  ) => Effect.Effect<void>
  readonly deleteKv: (projectId: string, key: string) => Effect.Effect<boolean>
  readonly inspectRepoConfig: (input: {
    readonly projectId: string
    readonly repoId: string
    readonly rawConfig: string | OpenAgentsRepoConfig | null
    readonly executionHost: "local" | "cloud"
    readonly projectOverride?: TierSettingsOverride | undefined
    readonly environmentOverride?: TierSettingsOverride | undefined
    readonly managedPolicyAllowed?: boolean | undefined
  }) => Effect.Effect<{
    readonly valid: boolean
    readonly error: string | null
    readonly config: OpenAgentsRepoConfig | null
    readonly resolved: ReturnType<typeof resolveFourTierSettings>
    readonly scripts: ReadonlyArray<{
      readonly scriptKey: string
      readonly kind: string
      readonly label: string
      readonly command: string
      readonly digest: string
      readonly gate: ReturnType<typeof evaluateRepoScriptApprovalGate>
    }>
    readonly approvals: ReadonlyArray<RepoScriptApprovalRecord>
  }>
  readonly approveRepoScript: (input: {
    readonly projectId: string
    readonly repoId: string
    readonly rawConfig: string | OpenAgentsRepoConfig
    readonly scriptKey: string
    readonly approvedBy: string
  }) => Effect.Effect<RepoScriptApprovalRecord, WorkflowServiceError>
  readonly revokeRepoScriptApproval: (
    projectId: string,
    repoId: string,
    scriptKey: string
  ) => Effect.Effect<ReadonlyArray<RepoScriptApprovalRecord>>
}

export const makeWorkflowService = (deps: {
  readonly persistence: WorkflowPersistenceApi
  readonly agentRunner: WorkflowAgentRunnerApi
  readonly fireLoopMonitor?: FireLoopMonitorApi | undefined
  readonly mobilePush?: MobilePushServiceApi | undefined
}): Effect.Effect<WorkflowServiceApi, never, Scope.Scope> =>
  Effect.gen(function*() {
    const serviceScope = yield* Scope.Scope
    const engineHandle: DurableWorkflowEngineHandle = yield* makeDurableWorkflowEngine(
      deps.persistence
    )
    const poolManager = new ConcurrencyPoolManager()
    const fireLoopMonitor = deps.fireLoopMonitor ?? FireLoopMonitor.make()

    // In-process handle registry keyed by workflowId and by `${projectId}:${tag}`
    const handlesById = new Map<string, RegisteredWorkflowHandle>()
    const handlesByTag = new Map<string, RegisteredWorkflowHandle>()
    const webhookExtrasByWorkflowId = new Map<
      string,
      {
        readonly secret?: string | undefined
        readonly promptTemplate?: string | undefined
        readonly filters?: ReadonlyArray<WebhookFilterCondition> | undefined
      }
    >()
    const openWaits = new Map<string, OpenWaitRecord>() // `${runId}:${waitName}`
    const runScopesResuming = new Set<string>()
    const activeParentLinks = new Map<string, Set<string>>() // parentRunId -> childRunIds

    const signalBroker: WorkflowSignalBrokerApi = {
      registerOpenWait: (waitRec) =>
        Effect.sync(() => {
          openWaits.set(`${waitRec.runId}:${waitRec.waitName}`, waitRec)
        }),
      unregisterOpenWait: (runId, waitName) =>
        Effect.sync(() => {
          openWaits.delete(`${runId}:${waitName}`)
        }),
      send: (projectId, address, value, options) =>
        Effect.gen(function*() {
          const nowMs = yield* Clock.currentTimeMillis
          const payloadJson = JSON.stringify(value ?? null)

          let targetWait: OpenWaitRecord | undefined
          if ("runId" in address) {
            targetWait = openWaits.get(`${address.runId}:${address.wait}`)
          } else {
            for (const candidate of openWaits.values()) {
              if (
                candidate.projectId === projectId &&
                candidate.workflowName === address.workflow &&
                candidate.channel === address.channel
              ) {
                targetWait = candidate
                break
              }
            }
          }

          if (targetWait !== undefined) {
            const run = yield* deps.persistence.getRun(targetWait.runId)
            if (run !== null && !isTerminalWorkflowRunStatus(run.status)) {
              const def = waitDeferredOf(targetWait.waitName)
              yield* engineHandle.engine.deferredDone(def, {
                workflowName: `${run.workflowName}@v${run.workflowVersion}`,
                executionId: run.runId,
                deferredName: def.name,
                exit: Exit.succeed({
                  outcome: "signalled" as const,
                  payloadJson
                })
              })
              return "delivered" as const
            }
          }

          const ttlMs = options?.ttlMs ?? DEFAULT_SIGNAL_TTL_MS
          const signalId = options?.id ?? `sig_${randomUUID()}`
          yield* deps.persistence.enqueueSignal({
            signalId,
            projectId,
            ...("runId" in address
              ? { targetRunId: address.runId, waitName: address.wait }
              : { workflowName: address.workflow, channel: address.channel }),
            payloadJson,
            status: "buffered",
            expiresAtMs: nowMs + ttlMs,
            createdAtMs: nowMs
          })
          return "buffered" as const
        }),
      sendAll: (projectId, address, value) =>
        Effect.gen(function*() {
          const payloadJson = JSON.stringify(value ?? null)
          const matches: Array<OpenWaitRecord> = []
          for (const candidate of openWaits.values()) {
            if (
              candidate.projectId === projectId &&
              candidate.channel === address.channel &&
              (address.workflow === undefined ||
                candidate.workflowName === address.workflow)
            ) {
              matches.push(candidate)
            }
          }
          let woken = 0
          for (const target of matches) {
            const run = yield* deps.persistence.getRun(target.runId)
            if (run !== null && !isTerminalWorkflowRunStatus(run.status)) {
              const def = waitDeferredOf(target.waitName)
              yield* engineHandle.engine.deferredDone(def, {
                workflowName: `${run.workflowName}@v${run.workflowVersion}`,
                executionId: run.runId,
                deferredName: def.name,
                exit: Exit.succeed({
                  outcome: "signalled" as const,
                  payloadJson
                })
              })
              woken += 1
            }
          }
          return woken
        })
    }

    const bindHandleToEngine = (
      handle: RegisteredWorkflowHandle
    ): Effect.Effect<void> =>
      Effect.gen(function*() {
        yield* engineHandle.engine.register(handle.effectWorkflow, (payload, executionId) =>
          Effect.gen(function*() {
            const storedRun = yield* deps.persistence.getRun(executionId)
            if (!storedRun) {
              return yield* Effect.die(
                new Error(`Missing persisted workflow run "${executionId}".`)
              )
            }

            const isResuming = runScopesResuming.has(executionId)
            runScopesResuming.delete(executionId)

            const ctx: WorkflowRunContextApi = {
              runId: executionId,
              workflowId: storedRun.workflowId,
              workflowName: handle.name,
              workflowVersion: handle.version,
              projectId: storedRun.projectId,
              accountId: storedRun.accountId,
              asksLabels: handle.asks,
              persistence: deps.persistence,
              agentRunner: deps.agentRunner,
              poolManager,
              signalBroker,
              engine: engineHandle.engine,
              usedNames: new Set(),
              activePools: new Set(),
              isResuming,
              fireLoopMonitor,
              onFireLoopHalt: (verdict, stepName) =>
                deps.mobilePush !== undefined
                  ? deps.mobilePush
                      .notifyStateTransition({
                        accountId: storedRun.accountId,
                        conversationId: executionId,
                        projectId: storedRun.projectId,
                        turnId: stepName,
                        threadTitle: storedRun.title || handle.name,
                        triggerKind: "turn_failed",
                        detail: `Fire Loop halted workflow "${handle.name}" at ${stepName}: ${verdict.rootCause}`.slice(
                          0,
                          240
                        ),
                        discriminator: `fire_loop_workflow:${executionId}:${stepName}`
                      })
                      .pipe(Effect.asVoid, Effect.ignore)
                  : Effect.void,
              invokeChild: (childHandle, childPayload, childOpts) =>
                Effect.gen(function*() {
                  const childWfId =
                    [...handlesById.entries()].find(
                      ([, h]) => h.tag === childHandle.tag
                    )?.[0] ?? `wf_child_${childHandle.name}_v${childHandle.version}`
                  if (!handlesById.has(childWfId)) {
                    yield* api.registerWorkflow({
                      projectId: storedRun.projectId,
                      accountId: storedRun.accountId,
                      workflowId: childWfId,
                      handle: childHandle
                    })
                  }
                  const childRun = yield* api
                    .startRun({
                      projectId: storedRun.projectId,
                      accountId: storedRun.accountId,
                      workflowId: childWfId,
                      payload: childPayload as Record<string, unknown>,
                      idempotencyKey:
                        childOpts?.key ??
                        `${executionId}/child/${childHandle.name}/${randomUUID().slice(0, 8)}`,
                      parentRunId: executionId
                    })
                    .pipe(Effect.orDie)
                  const settled = yield* api.awaitRun(childRun.runId).pipe(Effect.orDie)
                  const parsedVal =
                    settled.resultJson !== null
                      ? (JSON.parse(settled.resultJson) as any)
                      : undefined
                  return {
                    runId: settled.runId,
                    outcome:
                      settled.status === "completed" ||
                      settled.status === "stopped" ||
                      settled.status === "skipped" ||
                      settled.status === "cancelled"
                        ? settled.status
                        : "stopped",
                    ...(settled.status === "completed" ? { value: parsedVal } : {}),
                    ...(settled.detail !== null ? { reason: settled.detail } : {})
                  }
                })
            }

            const runOnEnd = (
              outcome: "completed" | "stopped" | "skipped" | "cancelled",
              reason?: string
            ): Effect.Effect<void> => {
              if (!handle.onEnd) return Effect.void
              const stepCtx = makeStepContextForOnEnd(ctx)
              return handle
                .onEnd(payload as any, {
                  id: executionId,
                  outcome,
                  ...(reason !== undefined ? { reason } : {})
                })
                .pipe(
                  Effect.provide(Layer.succeed(StepContextTag, stepCtx)),
                  Effect.ignore
                )
            }

            const executeBody = handle.body(payload as any, { id: executionId }).pipe(
              (bodyEff) =>
                handle.concurrency !== undefined && handle.concurrency > 0
                  ? within(handle.name, { limit: handle.concurrency }, bodyEff)
                  : bodyEff,
              Effect.provideService(WorkflowRunContext, ctx)
            )

            const exit = yield* Effect.exit(executeBody)
            const nowMs = yield* Clock.currentTimeMillis

            if (Exit.isSuccess(exit)) {
              const resultJson = JSON.stringify(exit.value ?? null)
              yield* deps.persistence.mutateRun(executionId, (r) => ({
                ...r,
                status: "completed",
                detail: null,
                resultJson,
                endedAtMs: nowMs,
                updatedAtMs: nowMs
              }))
              yield* poolManager.releaseAllForRun(executionId)
              fireLoopMonitor.resetRunSync(`workflow:${executionId}`)
              yield* runOnEnd("completed")
              return exit.value
            }

            const errOpt = Cause.findErrorOption(exit.cause)
            if (Option.isSome(errOpt)) {
              const err = errOpt.value
              if (err instanceof WorkflowStop) {
                const nextStatus = err.skipped ? ("skipped" as const) : ("stopped" as const)
                yield* deps.persistence.mutateRun(executionId, (r) => ({
                  ...r,
                  status: nextStatus,
                  detail: err.reason,
                  endedAtMs: nowMs,
                  updatedAtMs: nowMs
                }))
                yield* poolManager.releaseAllForRun(executionId)
                yield* runOnEnd(nextStatus, err.reason)
                return yield* Effect.fail(err)
              }
              if (err instanceof StepFailed) {
                // Step failure pauses the run cleanly under SuspendOnFailure
                yield* deps.persistence.mutateRun(executionId, (r) => ({
                  ...r,
                  status: "paused",
                  detail: err.message,
                  updatedAtMs: nowMs
                }))
                yield* poolManager.releaseAllForRun(executionId)
                return yield* Effect.fail(err)
              }
            }

            if (Cause.hasInterruptsOnly(exit.cause)) {
              // Note: workflow suspension also interrupts the body fiber!
              // Do NOT overwrite waiting/queued/paused status on suspension.
              const instance = yield* WorkflowEngine.WorkflowInstance
              if (instance.interrupted) {
                yield* deps.persistence.mutateRun(executionId, (r) => ({
                  ...r,
                  status: "cancelled",
                  detail: r.detail ?? "Cancelled",
                  openQuestions: [],
                  endedAtMs: nowMs,
                  updatedAtMs: nowMs
                }))
                yield* poolManager.releaseAllForRun(executionId)
                yield* runOnEnd("cancelled", "Cancelled")
              }
              return yield* Effect.failCause(exit.cause)
            }

            // Unexpected defect: pause the run with error detail
            const msg = errorToLine(Cause.squash(exit.cause))
            yield* deps.persistence.mutateRun(executionId, (r) => ({
              ...r,
              status: "paused",
              detail: msg,
              pauses: r.pauses + 1,
              updatedAtMs: nowMs
            }))
            yield* poolManager.releaseAllForRun(executionId)
            return yield* Effect.fail(new StepFailed({ step: "workflow", reason: msg }))
          })
        ).pipe(Effect.provideService(Scope.Scope, serviceScope))
      })

    const resolveHandleForWorkflow = (
      def: StoredWorkflowDefinition
    ): Effect.Effect<RegisteredWorkflowHandle | null> =>
      Effect.gen(function*() {
        const direct = handlesById.get(def.workflowId)
        if (direct) return direct
        const byTag = handlesByTag.get(`${def.projectId}:${def.name}@v${def.version}`)
        if (byTag) {
          handlesById.set(def.workflowId, byTag)
          return byTag
        }
        // Recompile declarative workflow if stored as JSON definition
        try {
          const parsed = JSON.parse(def.definitionJson) as UpsertDeclarativeWorkflowInput
          if (parsed && Array.isArray(parsed.steps)) {
            const compiled = compileDeclarativeWorkflow({
              ...parsed,
              name: def.name,
              version: def.version,
              description: def.description,
              ...(def.concurrency !== undefined ? { concurrency: def.concurrency } : {}),
              asks: def.asks,
              triggers: def.triggers
            })
            handlesById.set(def.workflowId, compiled)
            handlesByTag.set(`${def.projectId}:${compiled.tag}`, compiled)
            yield* bindHandleToEngine(compiled)
            return compiled
          }
        } catch {
          // non-declarative workflow that requires programmatic registration
        }
        return null
      })

    const api: WorkflowServiceApi = {
      persistence: deps.persistence,
      poolManager,

      registerWorkflow: (input) =>
        Effect.gen(function*() {
          const nowMs = yield* Clock.currentTimeMillis
          const workflowId =
            input.workflowId ??
            `wf_${input.projectId}_${input.handle.name}_v${input.handle.version}`
          const existing = yield* deps.persistence.getWorkflow(workflowId)
          const secret =
            input.webhookSecret ??
            webhookExtrasByWorkflowId.get(workflowId)?.secret ??
            existing?.webhookSecret

          const stored: StoredWorkflowDefinition = {
            workflowId,
            projectId: input.projectId,
            accountId: input.accountId,
            name: input.handle.name,
            version: input.handle.version,
            description: input.handle.description,
            enabled: existing?.enabled ?? true,
            ...(input.handle.concurrency !== undefined
              ? { concurrency: input.handle.concurrency }
              : {}),
            asks: { ...input.handle.asks },
            triggers: [...input.handle.triggers],
            ...(secret !== undefined
              ? { webhookSecret: secret, webhookSecretHash: hashSecret(secret) }
              : existing?.webhookSecretHash !== undefined
                ? { webhookSecretHash: existing.webhookSecretHash }
                : {}),
            definitionJson: existing?.definitionJson ?? JSON.stringify({ kind: "programmatic" }),
            createdAtMs: existing?.createdAtMs ?? nowMs,
            updatedAtMs: nowMs
          }

          yield* deps.persistence.upsertWorkflow(stored)
          handlesById.set(workflowId, input.handle)
          handlesByTag.set(`${input.projectId}:${input.handle.tag}`, input.handle)
          if (
            secret !== undefined ||
            input.webhookPromptTemplate !== undefined ||
            input.webhookFilters !== undefined
          ) {
            webhookExtrasByWorkflowId.set(workflowId, {
              ...(secret !== undefined ? { secret } : {}),
              ...(input.webhookPromptTemplate !== undefined
                ? { promptTemplate: input.webhookPromptTemplate }
                : {}),
              ...(input.webhookFilters !== undefined
                ? { filters: input.webhookFilters }
                : {})
            })
          }
          yield* bindHandleToEngine(input.handle)
          return toWorkflowDefinitionSummary(stored)
        }),

      upsertDeclarativeWorkflow: (accountId, projectId, input) =>
        Effect.gen(function*() {
          const cleanName = input.name.trim()
          if (cleanName.length === 0 || !/^[a-zA-Z0-9._-]{1,64}$/.test(cleanName)) {
            return yield* Effect.fail(
              new WorkflowServiceError(
                "Workflow name must be 1..64 characters of letters, digits, '.', '_', or '-'.",
                400,
                "invalid_name"
              )
            )
          }
          const triggers = (input.triggers ?? []).map((t) => {
            if (t.kind === "cron" && t.cronExpression) {
              const check = validateCronExpression(t.cronExpression)
              if (!check.ok) {
                throw new WorkflowServiceError(
                  `Invalid cron expression "${t.cronExpression}": ${check.error}`,
                  400,
                  "invalid_cron"
                )
              }
            }
            return t
          })
          const handle = compileDeclarativeWorkflow({
            ...input,
            name: cleanName,
            triggers
          })
          const nowMs = yield* Clock.currentTimeMillis
          const workflowId =
            input.workflowId?.trim() || `wf_${projectId}_${cleanName}_v${handle.version}`
          const existing = yield* deps.persistence.getWorkflow(workflowId)
          const secret =
            input.webhookSecret?.trim() ||
            webhookExtrasByWorkflowId.get(workflowId)?.secret ||
            existing?.webhookSecret

          const stored: StoredWorkflowDefinition = {
            workflowId,
            projectId,
            accountId,
            name: cleanName,
            version: handle.version,
            description: input.description?.trim() ?? "",
            enabled: input.enabled ?? existing?.enabled ?? true,
            ...(input.concurrency !== undefined ? { concurrency: input.concurrency } : {}),
            asks: { ...(input.asks ?? {}) },
            triggers,
            ...(secret !== undefined
              ? { webhookSecret: secret, webhookSecretHash: hashSecret(secret) }
              : {}),
            definitionJson: JSON.stringify({
              kind: "declarative",
              steps: input.steps ?? [],
              ...(input.webhookPromptTemplate !== undefined
                ? { webhookPromptTemplate: input.webhookPromptTemplate }
                : {}),
              ...(input.webhookFilters !== undefined
                ? { webhookFilters: input.webhookFilters }
                : {})
            }),
            createdAtMs: existing?.createdAtMs ?? nowMs,
            updatedAtMs: nowMs
          }

          yield* deps.persistence.upsertWorkflow(stored)
          handlesById.set(workflowId, handle)
          handlesByTag.set(`${projectId}:${handle.tag}`, handle)
          webhookExtrasByWorkflowId.set(workflowId, {
            ...(secret !== undefined ? { secret } : {}),
            ...(input.webhookPromptTemplate !== undefined
              ? { promptTemplate: input.webhookPromptTemplate }
              : {}),
            ...(input.webhookFilters !== undefined
              ? { filters: input.webhookFilters }
              : {})
          })
          yield* bindHandleToEngine(handle)
          return toWorkflowDefinitionSummary(stored)
        }),

      deleteWorkflow: (projectId, workflowId) =>
        Effect.gen(function*() {
          handlesById.delete(workflowId)
          webhookExtrasByWorkflowId.delete(workflowId)
          return yield* deps.persistence.deleteWorkflow(projectId, workflowId)
        }),

      startRun: (input) =>
        Effect.gen(function*() {
          let def: StoredWorkflowDefinition | null = null
          if (input.workflowId) {
            def = yield* deps.persistence.getWorkflow(input.workflowId)
          } else if (input.workflowName) {
            const list = yield* deps.persistence.listWorkflows(input.projectId)
            const matching = list
              .filter((w) => w.name === input.workflowName)
              .sort((a, b) => b.version - a.version)
            def = matching[0] ?? null
          }
          if (!def || def.projectId !== input.projectId) {
            return yield* Effect.fail(
              new WorkflowServiceError("Workflow not found.", 404, "not_found")
            )
          }

          const handle = yield* resolveHandleForWorkflow(def)
          if (!handle) {
            return yield* Effect.fail(
              new WorkflowServiceError(
                `Workflow "${def.name}@v${def.version}" handler is not registered.`,
                400,
                "unregistered_workflow"
              )
            )
          }

          const idempotencyKey =
            input.idempotencyKey?.trim() || `run_${randomUUID()}`

          // Deduplicate starts by (workflowId, idempotencyKey)
          const existingRun = yield* deps.persistence.getRunByIdempotency(
            def.workflowId,
            idempotencyKey
          )
          if (existingRun !== null) {
            return toWorkflowRunView(existingRun)
          }

          const decodedPayload = yield* Schema.decodeUnknownEffect(
            handle.payloadSchema as unknown as Schema.Codec<Record<string, unknown>>
          )(input.payload).pipe(
            Effect.mapError(
              (err) =>
                new WorkflowServiceError(
                  `Invalid workflow payload: ${errorToLine(err)}`,
                  400,
                  "invalid_payload"
                )
            )
          )

          const nowMs = yield* Clock.currentTimeMillis
          const runId = `wfr_${randomUUID().replace(/-/g, "").slice(0, 16)}`
          const initialRun: StoredWorkflowRun = {
            runId,
            workflowId: def.workflowId,
            workflowName: def.name,
            workflowVersion: def.version,
            projectId: input.projectId,
            accountId: input.accountId,
            idempotencyKey,
            parentRunId: input.parentRunId ?? null,
            title: input.title?.trim() || `${def.name} · ${idempotencyKey.slice(0, 24)}`,
            status: "running",
            detail: null,
            tags: [],
            subject: null,
            payloadJson: JSON.stringify(decodedPayload),
            resultJson: null,
            steps: [],
            openQuestions: [],
            journal: emptyWorkflowJournal(),
            pauses: 0,
            resumesAtMs: null,
            startedAtMs: nowMs,
            endedAtMs: null,
            updatedAtMs: nowMs
          }

          yield* deps.persistence.upsertRun(initialRun)

          if (input.parentRunId) {
            const set = activeParentLinks.get(input.parentRunId) ?? new Set()
            set.add(runId)
            activeParentLinks.set(input.parentRunId, set)
          }

          yield* engineHandle.engine
            .execute(handle.effectWorkflow, {
              executionId: runId,
              payload: decodedPayload,
              discard: true
            })
            .pipe(
              Effect.mapError(
                (err) =>
                  new WorkflowServiceError(
                    `Failed to start workflow execution: ${errorToLine(err)}`,
                    500,
                    "execution_error"
                  )
              )
            )

          // Yield once so fast synchronous initial steps record immediately
          yield* Effect.yieldNow
          const latest = yield* deps.persistence.getRun(runId)
          return toWorkflowRunView(latest ?? initialRun)
        }),

      awaitRun: (runId) =>
        Effect.gen(function*() {
          yield* engineHandle.awaitSettled(runId)
          const run = yield* deps.persistence.getRun(runId)
          if (!run) {
            return yield* Effect.fail(
              new WorkflowServiceError(`Workflow run "${runId}" not found.`, 404, "not_found")
            )
          }
          return toWorkflowRunView(run)
        }),

      getRun: (runId) =>
        deps.persistence
          .getRun(runId)
          .pipe(Effect.map((r) => (r ? toWorkflowRunView(r) : null))),

      resumeRun: (runId) =>
        Effect.gen(function*() {
          const run = yield* deps.persistence.getRun(runId)
          if (!run) {
            return yield* Effect.fail(
              new WorkflowServiceError(`Workflow run "${runId}" not found.`, 404, "not_found")
            )
          }
          if (isTerminalWorkflowRunStatus(run.status)) {
            return toWorkflowRunView(run)
          }
          const def = yield* deps.persistence.getWorkflow(run.workflowId)
          const handle = def ? yield* resolveHandleForWorkflow(def) : null
          if (!handle) {
            return yield* Effect.fail(
              new WorkflowServiceError(
                `Workflow "${run.workflowName}@v${run.workflowVersion}" is not registered; cannot resume.`,
                409,
                "retired_workflow"
              )
            )
          }

          const nowMs = yield* Clock.currentTimeMillis
          runScopesResuming.add(runId)
          yield* deps.persistence.mutateRun(runId, (curr) => ({
            ...curr,
            status: "running",
            detail: null,
            resumesAtMs: null,
            updatedAtMs: nowMs
          }))

          const payload = JSON.parse(run.payloadJson) as object
          yield* engineHandle.rehydrateAndResume(handle.effectWorkflow, runId, payload)
          yield* Effect.yieldNow
          const updated = yield* deps.persistence.getRun(runId)
          return toWorkflowRunView(updated ?? run)
        }),

      recoverIncompleteRuns: () =>
        Effect.gen(function*() {
          const allRuns = yield* deps.persistence.listAllRuns()
          const resumed: Array<string> = []
          for (const run of allRuns) {
            if (
              run.status === "running" ||
              run.status === "waiting" ||
              run.status === "queued"
            ) {
              const def = yield* deps.persistence.getWorkflow(run.workflowId)
              const handle = def ? yield* resolveHandleForWorkflow(def) : null
              if (!handle) continue
              runScopesResuming.add(run.runId)
              const payload = JSON.parse(run.payloadJson) as object
              yield* engineHandle.rehydrateAndResume(
                handle.effectWorkflow,
                run.runId,
                payload
              )
              resumed.push(run.runId)
            }
          }
          yield* engineHandle.sweepDueClocks()
          return resumed
        }),

      cancelRun: (runId, reason) =>
        Effect.gen(function*() {
          const run = yield* deps.persistence.getRun(runId)
          if (!run) {
            return yield* Effect.fail(
              new WorkflowServiceError(`Workflow run "${runId}" not found.`, 404, "not_found")
            )
          }
          if (isTerminalWorkflowRunStatus(run.status)) {
            return toWorkflowRunView(run)
          }
          const nowMs = yield* Clock.currentTimeMillis
          const cancelReason = reason?.trim() || "Cancelled by user"

          // Cancel any active child runs invoked by this run
          const children = activeParentLinks.get(runId)
          if (children) {
            for (const childId of children) {
              yield* api.cancelRun(childId, `Parent run ${runId} cancelled`).pipe(Effect.ignore)
            }
            activeParentLinks.delete(runId)
          }

          yield* deps.persistence.mutateRun(runId, (curr) => ({
            ...curr,
            status: "cancelled",
            detail: cancelReason,
            openQuestions: [],
            steps: curr.steps.map((s) =>
              s.status === "running"
                ? { ...s, status: "cancelled", endedAtMs: nowMs, detail: cancelReason }
                : s
            ),
            endedAtMs: nowMs,
            updatedAtMs: nowMs
          }))
          yield* poolManager.releaseAllForRun(runId)

          const def = yield* deps.persistence.getWorkflow(run.workflowId)
          const handle = def ? yield* resolveHandleForWorkflow(def) : null
          if (handle) {
            yield* engineHandle.engine.interruptUnsafe(handle.effectWorkflow, runId)
          }
          const latest = yield* deps.persistence.getRun(runId)
          return toWorkflowRunView(latest ?? run)
        }),

      answerQuestion: (runId, stepName, input) =>
        Effect.gen(function*() {
          const run = yield* deps.persistence.getRun(runId)
          if (!run) {
            return yield* Effect.fail(
              new WorkflowServiceError(`Workflow run "${runId}" not found.`, 404, "not_found")
            )
          }
          const question = run.openQuestions.find((q) => q.stepName === stepName)
          if (!question) {
            return yield* Effect.fail(
              new WorkflowServiceError(
                `No open question "${stepName}" on run "${runId}".`,
                404,
                "question_not_open"
              )
            )
          }
          const matchedChoice = question.choices.find((c) => c.value === input.choice)
          if (!matchedChoice) {
            return yield* Effect.fail(
              new WorkflowServiceError(
                `Invalid choice "${input.choice}". Allowed choices: ${question.choices.map((c) => c.value).join(", ")}.`,
                400,
                "invalid_choice"
              )
            )
          }
          const cleanReason = input.reason?.trim() || null
          if (matchedChoice.requireReason && cleanReason === null) {
            return yield* Effect.fail(
              new WorkflowServiceError(
                `Choice "${matchedChoice.value}" requires a reason.`,
                400,
                "reason_required"
              )
            )
          }

          const nowMs = yield* Clock.currentTimeMillis
          const deferred = askDeferredOf(stepName)
          yield* engineHandle.engine.deferredDone(deferred, {
            workflowName: `${run.workflowName}@v${run.workflowVersion}`,
            executionId: runId,
            deferredName: deferred.name,
            exit: Exit.succeed({
              outcome: "answered" as const,
              choice: matchedChoice.value,
              reason: cleanReason,
              answeredBy: input.answeredBy,
              answeredAtMs: nowMs
            })
          })

          // Ensure workflow is rehydrated if this answer arrived after a process restart!
          const def = yield* deps.persistence.getWorkflow(run.workflowId)
          const handle = def ? yield* resolveHandleForWorkflow(def) : null
          if (handle) {
            const payload = JSON.parse(run.payloadJson) as object
            yield* engineHandle.rehydrateAndResume(handle.effectWorkflow, runId, payload)
          }

          yield* Effect.yieldNow
          const updated = yield* deps.persistence.getRun(runId)
          return toWorkflowRunView(updated ?? run)
        }),

      withdrawQuestion: (runId, stepName, input) =>
        Effect.gen(function*() {
          const run = yield* deps.persistence.getRun(runId)
          if (!run) {
            return yield* Effect.fail(
              new WorkflowServiceError(`Workflow run "${runId}" not found.`, 404, "not_found")
            )
          }
          const question = run.openQuestions.find((q) => q.stepName === stepName)
          if (!question) {
            return yield* Effect.fail(
              new WorkflowServiceError(
                `No open question "${stepName}" on run "${runId}".`,
                404,
                "question_not_open"
              )
            )
          }

          const deferred = askDeferredOf(stepName)
          yield* engineHandle.engine.deferredDone(deferred, {
            workflowName: `${run.workflowName}@v${run.workflowVersion}`,
            executionId: runId,
            deferredName: deferred.name,
            exit: Exit.succeed({
              outcome: "withdrawn" as const,
              by: input.by,
              reason: input.reason?.trim() || null
            })
          })

          const def = yield* deps.persistence.getWorkflow(run.workflowId)
          const handle = def ? yield* resolveHandleForWorkflow(def) : null
          if (handle) {
            const payload = JSON.parse(run.payloadJson) as object
            yield* engineHandle.rehydrateAndResume(handle.effectWorkflow, runId, payload)
          }

          yield* Effect.yieldNow
          const updated = yield* deps.persistence.getRun(runId)
          return toWorkflowRunView(updated ?? run)
        }),

      sendSignal: (projectId, address, value, options) =>
        signalBroker.send(projectId, address, value, options),

      sendSignalAll: (projectId, address, value) =>
        signalBroker.sendAll(projectId, address, value),

      sweepClocks: () => engineHandle.sweepDueClocks(),

      handleWebhook: (input) =>
        Effect.gen(function*() {
          const nowMs = yield* Clock.currentTimeMillis
          const headers = normalizeWebhookHeaders(input.request.headers)
          const normalizedReq: WorkflowWebhookRequest = {
            ...input.request,
            headers
          }
          const headersRedacted = redactWebhookHeaders(headers)
          const deliveryId =
            extractWebhookDeliveryId(normalizedReq) ?? `wh_${randomUUID().slice(0, 12)}`

          const def = yield* deps.persistence.getWorkflow(input.workflowId)
          if (!def || def.projectId !== input.projectId || !def.enabled) {
            return {
              status: 404,
              deliveryStatus: "filtered" as const,
              deliveryId,
              runId: null,
              error: "Workflow webhook endpoint not found or disabled."
            }
          }

          const hookTrigger = def.triggers.find(
            (t) =>
              t.kind === "webhook" &&
              (t.webhookName === input.hookName || t.id === input.hookName)
          )
          if (!hookTrigger) {
            return {
              status: 404,
              deliveryStatus: "filtered" as const,
              deliveryId,
              runId: null,
              error: `Webhook trigger "${input.hookName}" not found on workflow "${def.name}".`
            }
          }

          const recordDelivery = (
            deliveryStatus: WorkflowWebhookDeliveryView["status"],
            runId: string | null,
            renderedPreview: string | null,
            error: string | null
          ) =>
            deps.persistence.recordWebhookDelivery({
              deliveryId,
              projectId: input.projectId,
              workflowId: def.workflowId,
              workflowName: def.name,
              triggerName: input.hookName,
              receivedAtMs: nowMs,
              status: deliveryStatus,
              runId,
              headersRedacted,
              renderedPreview,
              error
            })

          // 1. Body size limit (1 MiB)
          const byteLen = Buffer.byteLength(normalizedReq.bodyText, "utf8")
          if (byteLen > MAX_WORKFLOW_WEBHOOK_BODY_BYTES) {
            const error = `Webhook payload exceeds ${MAX_WORKFLOW_WEBHOOK_BODY_BYTES} bytes.`
            yield* recordDelivery("too_large", null, null, error)
            return {
              status: 413,
              deliveryStatus: "too_large" as const,
              deliveryId,
              runId: null,
              error
            }
          }

          // 2. Sliding-window rate limit (60 req/min)
          const rate = yield* deps.persistence.checkWebhookRateLimit(
            `hook:${def.workflowId}:${input.hookName}`,
            DEFAULT_WORKFLOW_WEBHOOK_RATE_LIMIT_PER_MIN,
            nowMs
          )
          if (!rate.allowed) {
            const error = "Webhook rate limit exceeded (60 requests/minute)."
            yield* recordDelivery("rate_limited", null, null, error)
            return {
              status: 429,
              deliveryStatus: "rate_limited" as const,
              deliveryId,
              runId: null,
              error
            }
          }

          // 3. HMAC-SHA256 verification (required by default when secret or signature config is set)
          const extras = webhookExtrasByWorkflowId.get(def.workflowId)
          const secret = extras?.secret ?? def.webhookSecret
          const sigRequired =
            hookTrigger.signature?.required !== false &&
            (secret !== undefined || hookTrigger.signature !== undefined)
          if (sigRequired) {
            const sigRes = verifyWebhookHmacSignature({
              rawBody: normalizedReq.bodyText,
              headers,
              secret,
              config: hookTrigger.signature
            })
            if (!sigRes.ok) {
              yield* recordDelivery("rejected_signature", null, null, sigRes.message)
              return {
                status: 401,
                deliveryStatus: "rejected_signature" as const,
                deliveryId,
                runId: null,
                error: sigRes.message
              }
            }
          }

          // 4. Deduplication by delivery header (7-day window)
          const dedupeKey = `wf-wh:${def.workflowId}:${input.hookName}:${deliveryId}`
          const claimed = yield* deps.persistence.claimWebhookDelivery(
            dedupeKey,
            DEFAULT_WORKFLOW_WEBHOOK_DEDUPE_TTL_MS,
            nowMs
          )
          if (!claimed) {
            yield* recordDelivery(
              "deduplicated",
              null,
              null,
              "Duplicate webhook delivery ignored."
            )
            return {
              status: 200,
              deliveryStatus: "deduplicated" as const,
              deliveryId,
              runId: null
            }
          }

          // 5. Optional filter conditions
          const filters = extras?.filters ?? []
          if (filters.length > 0 && !evaluateWebhookFilters(normalizedReq, filters)) {
            yield* recordDelivery(
              "filtered",
              null,
              null,
              "Webhook did not match configured trigger filters."
            )
            return {
              status: 200,
              deliveryStatus: "filtered" as const,
              deliveryId,
              runId: null
            }
          }

          // 6. Prompt-injection sandboxing (`<webhook-data-...>` + `$`/`@`/`/` neutralization)
          const template =
            extras?.promptTemplate ?? "Process webhook payload:\n{{body}}"
          const rendered = renderSandboxedWebhookPrompt(template, normalizedReq, {
            ...(input.frameId !== undefined ? { frameId: input.frameId } : {})
          })
          const fallbackSandboxed =
            rendered.frameTag !== null
              ? rendered.prompt
              : sandboxUntrustedWebhookValue(
                  normalizedReq.bodyText,
                  input.frameId
                ).framed

          const started = yield* api
            .startRun({
              projectId: input.projectId,
              accountId: def.accountId,
              workflowId: def.workflowId,
              idempotencyKey: `webhook:${input.hookName}:${deliveryId}`,
              title: `${def.name} · webhook ${input.hookName}`,
              payload: {
                trigger: `webhook:${input.hookName}`,
                deliveryId,
                sandboxedPrompt: fallbackSandboxed,
                method: normalizedReq.method,
                headers: headersRedacted,
                query: normalizedReq.query,
                body: normalizedReq.bodyText
              }
            })
            .pipe(Effect.result)

          if (started._tag === "Failure") {
            const errMsg = started.failure.message
            yield* recordDelivery("filtered", null, fallbackSandboxed.slice(0, 400), errMsg)
            return {
              status: started.failure.status,
              deliveryStatus: "filtered" as const,
              deliveryId,
              runId: null,
              error: errMsg
            }
          }

          yield* recordDelivery(
            "accepted",
            started.success.runId,
            fallbackSandboxed.slice(0, 400),
            null
          )
          return {
            status: 202,
            deliveryStatus: "accepted" as const,
            deliveryId,
            runId: started.success.runId,
            sandboxedPrompt: fallbackSandboxed
          }
        }),

      dispatchGitHubEvent: (input) =>
        Effect.gen(function*() {
          const parsed = parseGitHubWorkflowTriggerEvent(input.eventName, input.payload)
          if (!parsed) return []
          const workflows = yield* deps.persistence.listWorkflows(input.projectId)
          const startedRuns: Array<WorkflowRunView> = []

          for (const wf of workflows) {
            if (!wf.enabled) continue
            const matchedTrigger = wf.triggers.find((t) => {
              if (t.kind !== parsed.kind) return false
              if (
                t.repoSlug &&
                t.repoSlug.trim().toLowerCase() !== parsed.repoSlug.toLowerCase()
              ) {
                return false
              }
              if (
                t.eventActions &&
                t.eventActions.length > 0 &&
                !t.eventActions.map((a) => a.toLowerCase()).includes(parsed.action)
              ) {
                return false
              }
              if (t.labels && t.labels.length > 0) {
                const lowerLabels = new Set(parsed.labels.map((l) => l.toLowerCase()))
                if (!t.labels.every((req) => lowerLabels.has(req.toLowerCase()))) {
                  return false
                }
              }
              return true
            })
            if (!matchedTrigger) continue

            const sandboxedBody = sandboxUntrustedWebhookValue(
              `${parsed.title}\n\n${parsed.body}`
            ).framed
            const itemNum =
              parsed.kind === "github_pr" ? parsed.prNumber : parsed.issueNumber
            const idempotencyKey =
              input.deliveryId ??
              `gh:${parsed.kind}:${parsed.repoSlug}#${itemNum}:${parsed.action}`

            const res = yield* api
              .startRun({
                projectId: input.projectId,
                accountId: input.accountId,
                workflowId: wf.workflowId,
                idempotencyKey,
                title: `${wf.name} · ${parsed.kind === "github_pr" ? "PR" : "Issue"} #${itemNum}`,
                payload: {
                  trigger: parsed.kind,
                  event: parsed,
                  sandboxedPrompt: sandboxedBody
                }
              })
              .pipe(Effect.result)

            if (res._tag === "Success") {
              startedRuns.push(res.success)
            }
          }
          return startedRuns
        }),

      dispatchDueCronWorkflows: (projectId, nowMs) =>
        Effect.gen(function*() {
          const ts = nowMs ?? (yield* Clock.currentTimeMillis)
          const workflows = yield* deps.persistence.listWorkflows(projectId)
          const started: Array<WorkflowRunView> = []
          const currentMinuteFloor = Math.floor(ts / 60_000) * 60_000

          for (const wf of workflows) {
            if (!wf.enabled) continue
            for (const trig of wf.triggers) {
              if (trig.kind !== "cron" || !trig.cronExpression) continue
              // Check if currentMinuteFloor matches cron schedule by looking 1 minute earlier
              const nextFromPrior = computeNextCronRunMs(
                trig.cronExpression,
                trig.timezone ?? "UTC",
                currentMinuteFloor - 1
              )
              if (nextFromPrior !== currentMinuteFloor) continue
              const slotKey = `cron:${trig.id}:${currentMinuteFloor}`
              const res = yield* api
                .startRun({
                  projectId,
                  accountId: wf.accountId,
                  workflowId: wf.workflowId,
                  idempotencyKey: slotKey,
                  title: `${wf.name} · ${new Date(currentMinuteFloor).toISOString().slice(0, 16)}`,
                  payload: {
                    trigger: "cron",
                    scheduledAt: new Date(currentMinuteFloor).toISOString()
                  }
                })
                .pipe(Effect.result)
              if (res._tag === "Success") {
                started.push(res.success)
              }
            }
          }
          return started
        }),

      getProjectSnapshot: (projectId) =>
        Effect.gen(function*() {
          const [workflows, runs, deliveries] = yield* Effect.all([
            deps.persistence.listWorkflows(projectId),
            deps.persistence.listRuns(projectId, { limit: 100 }),
            deps.persistence.listWebhookDeliveries(projectId, 50)
          ])
          const runViews = runs.map(toWorkflowRunView)
          const openQuestions: Array<WorkflowQuestionView> = []
          for (const run of runViews) {
            for (const q of run.openQuestions) {
              openQuestions.push(q)
            }
          }
          return {
            projectId,
            workflows: workflows.map(toWorkflowDefinitionSummary),
            runs: runViews,
            openQuestions,
            deliveries: [...deliveries],
            error: null
          }
        }),

      listKv: (projectId, prefix) =>
        deps.persistence.kvList(projectId, prefix).pipe(
          Effect.map((rows) =>
            rows.map((r) => ({
              key: r.key,
              valueJson: r.valueJson,
              updatedAtMs: r.updatedAtMs
            }))
          )
        ),

      setKv: (projectId, key, valueJson) =>
        deps.persistence.kvSet(projectId, key, valueJson).pipe(Effect.asVoid),

      deleteKv: (projectId, key) => deps.persistence.kvDelete(projectId, key),

      inspectRepoConfig: (input) =>
        Effect.gen(function*() {
          const approvals = yield* deps.persistence.listRepoScriptApprovals(
            input.projectId
          )
          if (input.rawConfig === null) {
            return {
              valid: true,
              error: null,
              config: null,
              resolved: resolveFourTierSettings({
                projectOverride: input.projectOverride,
                environment: input.environmentOverride,
                repoConfig: null
              }),
              scripts: [],
              approvals
            }
          }
          const parsed = parseOpenAgentsRepoConfig(input.rawConfig)
          if (!parsed.ok) {
            return {
              valid: false,
              error: parsed.error,
              config: null,
              resolved: resolveFourTierSettings({
                projectOverride: input.projectOverride,
                environment: input.environmentOverride,
                repoConfig: null
              }),
              scripts: [],
              approvals
            }
          }
          const descriptors = extractRepoScripts(parsed.config)
          const scripts = descriptors.map((descriptor) => ({
            scriptKey: descriptor.scriptKey,
            kind: descriptor.kind,
            label: descriptor.label,
            command: descriptor.command,
            digest: descriptor.digest,
            gate: evaluateRepoScriptApprovalGate({
              executionHost: input.executionHost,
              repoId: input.repoId,
              descriptor,
              approvals,
              managedPolicyAllowed: input.managedPolicyAllowed
            })
          }))
          return {
            valid: true,
            error: null,
            config: parsed.config,
            resolved: resolveFourTierSettings({
              projectOverride: input.projectOverride,
              environment: input.environmentOverride,
              repoConfig: parsed.config
            }),
            scripts,
            approvals
          }
        }),

      approveRepoScript: (input) =>
        Effect.gen(function*() {
          const parsed = parseOpenAgentsRepoConfig(input.rawConfig)
          if (!parsed.ok) {
            return yield* Effect.fail(
              new WorkflowServiceError(parsed.error, 400, "invalid_repo_config")
            )
          }
          const descriptors = extractRepoScripts(parsed.config)
          const descriptor = descriptors.find((d) => d.scriptKey === input.scriptKey)
          if (!descriptor) {
            return yield* Effect.fail(
              new WorkflowServiceError(
                `Script "${input.scriptKey}" is not declared in openagents.json.`,
                404,
                "script_not_found"
              )
            )
          }
          const nowMs = yield* Clock.currentTimeMillis
          const approval = createRepoScriptApproval({
            repoId: input.repoId,
            descriptor,
            approvedBy: input.approvedBy,
            approvedAtMs: nowMs
          })
          yield* deps.persistence.saveRepoScriptApproval(input.projectId, approval)
          return approval
        }),

      revokeRepoScriptApproval: (projectId, repoId, scriptKey) =>
        deps.persistence.revokeRepoScriptApproval(projectId, repoId, scriptKey)
    }

    return api
  })

export class WorkflowService extends Context.Service<
  WorkflowService,
  WorkflowServiceApi
>()("openagents/WorkflowService") {
  static readonly layerScoped = (deps?: {
    readonly persistence?: WorkflowPersistenceApi | undefined
    readonly agentRunner?: WorkflowAgentRunnerApi | undefined
    readonly fireLoopMonitor?: FireLoopMonitorApi | undefined
    readonly mobilePush?: MobilePushServiceApi | undefined
  }): Layer.Layer<WorkflowService> =>
    Layer.effect(
      WorkflowService,
      makeWorkflowService({
        persistence: deps?.persistence ?? WorkflowPersistence.makeMemory(),
        agentRunner: deps?.agentRunner ?? WorkflowAgentRunner.makeStub(),
        fireLoopMonitor: deps?.fireLoopMonitor,
        mobilePush: deps?.mobilePush
      }).pipe(Effect.map((api) => WorkflowService.of(api)))
    )

  static readonly layerFromControlPlane: Layer.Layer<
    WorkflowService,
    never,
    WorkflowPersistence | ProjectWorkspaceStore | SessionHub
  > = Layer.effect(
    WorkflowService,
    Effect.gen(function*() {
      const persistence = yield* WorkflowPersistence
      const workspaceStore = yield* ProjectWorkspaceStore
      const hub = yield* SessionHub
      const runtimeStoreOpt = yield* Effect.serviceOption(AgentRuntimeStore)
      const remoteRuntimeAdapterOpt = yield* Effect.serviceOption(RemoteRuntimeAdapter)
      const fireLoopMonitorOpt = yield* Effect.serviceOption(FireLoopMonitor)
      const mobilePushOpt = yield* Effect.serviceOption(MobilePushService)
      const agentRunner = WorkflowAgentRunner.makeControlPlane({
        workspaceStore,
        hub,
        ...(Option.isSome(runtimeStoreOpt) ? { runtimeStore: runtimeStoreOpt.value } : {}),
        ...(Option.isSome(remoteRuntimeAdapterOpt)
          ? { remoteRuntimeAdapter: remoteRuntimeAdapterOpt.value }
          : {})
      })
      const service = yield* makeWorkflowService({
        persistence,
        agentRunner,
        fireLoopMonitor: Option.getOrUndefined(fireLoopMonitorOpt),
        mobilePush: Option.getOrUndefined(mobilePushOpt)
      })
      return WorkflowService.of(service)
    })
  )
}
