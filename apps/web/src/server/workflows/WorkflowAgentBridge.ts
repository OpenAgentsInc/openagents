/**
 * Multi-provider agent step runner abstraction for durable workflows.
 *
 * Bridges workflow `agent(...)` steps to per-step provider accounts, models,
 * reasoning efforts, execution targets (`cloud` vs `desktop`), harnesses, and
 * worktree isolation — supporting heterogeneous multi-provider pipelines
 * (e.g. Gemini triage -> Codex implement -> Claude review).
 */
import { randomUUID } from "node:crypto"
import { Context, Effect, Layer } from "effect"
import type { AgentRuntimeKind } from "@openagentsinc/shared/agent-runtimes.ts"
import type {
  WorkflowEffortLevel,
  WorkflowExecutionTarget,
  WorkflowProviderKind,
  WorkflowWorktreeSpec
} from "@openagentsinc/shared/workflows.ts"
import type { AgentRuntimeStoreApi } from "../AgentRuntimeStore.ts"
import type { ProjectWorkspaceStoreApi } from "../ProjectWorkspaceStore.ts"
import type { RemoteRuntimeAdapterApi } from "../runtimes/RemoteRuntimeAdapter.ts"
import type { SessionHub } from "../SessionHub.ts"

export class WorkflowAgentError {
  readonly _tag = "WorkflowAgentError"
  readonly message: string
  readonly retryable: boolean
  constructor(message: string, retryable = false) {
    this.message = message
    this.retryable = retryable
  }
}

export interface WorkflowAgentStartInput {
  readonly runId: string
  readonly projectId: string
  readonly accountId: string
  readonly workflowName: string
  readonly stepName: string
  readonly title: string
  readonly brief: string
  readonly provider?: WorkflowProviderKind | undefined
  readonly providerAccountId?: string | undefined
  readonly runtimeId?: string | undefined
  readonly runtimeKind?: AgentRuntimeKind | undefined
  readonly runtimeLabel?: string | undefined
  readonly model?: string | undefined
  readonly effort?: WorkflowEffortLevel | undefined
  readonly executionTarget?: WorkflowExecutionTarget | undefined
  readonly harness?: string | undefined
  readonly worktree?: WorkflowWorktreeSpec | undefined
  readonly threadId?: string | undefined
  readonly outputSchemaJson?: unknown
  readonly correctionAttempt: number
}

export interface WorkflowAgentTurnResult {
  readonly threadId: string
  readonly turnId: string
  readonly provider: WorkflowProviderKind
  readonly providerAccountId?: string | undefined
  readonly runtimeId?: string | undefined
  readonly runtimeKind?: AgentRuntimeKind | undefined
  readonly runtimeLabel?: string | undefined
  readonly model: string
  readonly effort?: WorkflowEffortLevel | undefined
  readonly executionTarget: WorkflowExecutionTarget
  readonly worktreeBranch?: string | undefined
  readonly reply: string
  readonly output?: unknown
  readonly ending: "completed" | "failed" | "stopped"
  readonly detail?: string | undefined
}

export interface WorkflowAgentRunnerApi {
  readonly runTurn: (
    input: WorkflowAgentStartInput
  ) => Effect.Effect<WorkflowAgentTurnResult, WorkflowAgentError>
  readonly interruptTurn?: (
    threadId: string,
    turnId: string
  ) => Effect.Effect<void>
}

const VALID_HARNESSES = new Set([
  "oa-worker",
  "claude-code",
  "codex-app-server",
  "gemini-acp",
  "antigravity-acp",
  "acp"
] as const)

type ValidHarness =
  | "oa-worker"
  | "claude-code"
  | "codex-app-server"
  | "gemini-acp"
  | "antigravity-acp"
  | "acp"

const toValidHarness = (raw: string | undefined): ValidHarness | undefined =>
  raw !== undefined && (VALID_HARNESSES as ReadonlySet<string>).has(raw)
    ? (raw as ValidHarness)
    : undefined

export const inferProviderFromModel = (
  model: string | undefined,
  explicit?: WorkflowProviderKind | undefined
): WorkflowProviderKind => {
  if (explicit !== undefined) return explicit
  const lower = (model ?? "").trim().toLowerCase()
  if (lower.startsWith("anthropic/") || lower.includes("claude")) return "anthropic"
  if (lower.startsWith("openai/") || lower.includes("gpt-") || lower.includes("codex") || lower.includes("o3")) {
    return "openai"
  }
  if (lower.startsWith("google/") || lower.includes("gemini")) return "google"
  return "openagents"
}

export class WorkflowAgentRunner extends Context.Service<
  WorkflowAgentRunner,
  WorkflowAgentRunnerApi
>()("openagents/WorkflowAgentRunner") {
  static readonly makeStub = (
    handler?: (
      input: WorkflowAgentStartInput
    ) => Effect.Effect<WorkflowAgentTurnResult, WorkflowAgentError>
  ): WorkflowAgentRunnerApi => ({
    runTurn: (input) => {
      if (handler !== undefined) return handler(input)
      const provider = inferProviderFromModel(input.model, input.provider)
      const model = input.model ?? "google/gemini-4-neon"
      const executionTarget = input.executionTarget ?? "cloud"
      const threadId = input.threadId ?? `wf_thr_${randomUUID().slice(0, 8)}`
      const worktreeBranch =
        input.worktree?.type === "worktree"
          ? input.worktree.branchName ?? `oa/wf-${input.stepName}`
          : undefined
      const targetLabel = input.runtimeLabel ?? input.runtimeId ?? model
      return Effect.succeed({
        threadId,
        turnId: `trn_${randomUUID().slice(0, 8)}`,
        provider,
        ...(input.providerAccountId !== undefined
          ? { providerAccountId: input.providerAccountId }
          : {}),
        ...(input.runtimeId !== undefined ? { runtimeId: input.runtimeId } : {}),
        ...(input.runtimeKind !== undefined ? { runtimeKind: input.runtimeKind } : {}),
        ...(input.runtimeLabel !== undefined ? { runtimeLabel: input.runtimeLabel } : {}),
        model,
        ...(input.effort !== undefined ? { effort: input.effort } : {}),
        executionTarget,
        ...(worktreeBranch !== undefined ? { worktreeBranch } : {}),
        reply: `Completed ${input.stepName} on ${targetLabel} (${executionTarget}).`,
        ending: "completed"
      })
    }
  })

  static readonly makeControlPlane = (deps: {
    readonly workspaceStore: ProjectWorkspaceStoreApi
    readonly hub: SessionHub["Service"]
    readonly runtimeStore?: AgentRuntimeStoreApi | undefined
    readonly remoteRuntimeAdapter?: RemoteRuntimeAdapterApi | undefined
  }): WorkflowAgentRunnerApi => ({
    runTurn: (input) =>
      Effect.gen(function*() {
        const resolvedRuntime =
          input.runtimeId !== undefined && input.runtimeId.trim().length > 0 && deps.runtimeStore
            ? yield* deps.runtimeStore
                .getRuntime(input.accountId, input.runtimeId.trim())
                .pipe(Effect.orElseSucceed(() => null))
            : null

        const runtimeId = input.runtimeId?.trim() || resolvedRuntime?.runtimeId || undefined
        const runtimeKind = input.runtimeKind ?? resolvedRuntime?.kind
        const runtimeLabel = input.runtimeLabel?.trim() || resolvedRuntime?.displayName || undefined
        const runtimeModel =
          resolvedRuntime &&
          (resolvedRuntime.transportConfig.kind === "remote_api" ||
            resolvedRuntime.transportConfig.kind === "remote_ws" ||
            resolvedRuntime.transportConfig.kind === "openai_compat" ||
            resolvedRuntime.transportConfig.kind === "a2a")
            ? resolvedRuntime.transportConfig.model
            : undefined

        const provider = inferProviderFromModel(input.model ?? runtimeModel, input.provider)
        const model = input.model ?? runtimeModel ?? resolvedRuntime?.registryAgentId ?? "google/gemini-4-neon"
        const executionTarget: WorkflowExecutionTarget =
          input.executionTarget ??
          (resolvedRuntime?.hostScope === "desktop" ? "desktop" : "cloud")
        const worktreeBranch =
          input.worktree?.type === "worktree"
            ? input.worktree.branchName ?? `oa/wf-${input.stepName}-${input.runId.slice(-6)}`
            : `oa/wf-${input.stepName}`

        let threadId = input.threadId
        if (!threadId) {
          const spawned = yield* deps.workspaceStore
            .spawnThread(input.accountId, input.projectId, {
              title: input.title,
              branchName: worktreeBranch,
              executionTarget,
              triageState: "working",
              triageSummary: `Workflow ${input.workflowName} · step ${input.stepName}${runtimeLabel ? ` (${runtimeLabel})` : ""}`,
              threadModel: model,
              threadEffort:
                input.effort === "low" || input.effort === "high"
                  ? input.effort
                  : "medium",
              ...(runtimeId !== undefined ? { runtimeId } : {}),
              ...(runtimeKind !== undefined ? { runtimeKind } : {}),
              ...(runtimeLabel !== undefined ? { runtimeLabel } : {})
            })
            .pipe(
              Effect.mapError(
                (err) =>
                  new WorkflowAgentError(
                    `Failed to spawn workflow thread: ${err.message}`,
                    true
                  )
              )
            )
          threadId = spawned.conversationId
        }

        const promptWithSchema =
          input.outputSchemaJson !== undefined
            ? `${input.brief}\n\nRespond with a valid JSON object matching this schema:\n\`\`\`json\n${JSON.stringify(input.outputSchemaJson, null, 2)}\n\`\`\``
            : input.brief

        const isRemoteKind =
          runtimeKind === "remote_api" ||
          runtimeKind === "remote_ws" ||
          runtimeKind === "openai_compat" ||
          runtimeKind === "a2a"

        if (
          isRemoteKind &&
          runtimeId !== undefined &&
          deps.remoteRuntimeAdapter !== undefined
        ) {
          const remoteTurn = yield* deps.remoteRuntimeAdapter
            .startTurn({
              accountId: input.accountId,
              runtimeId,
              ...(resolvedRuntime !== null ? { runtime: resolvedRuntime } : {}),
              conversationId: threadId,
              prompt: promptWithSchema,
              title: input.title,
              model
            })
            .pipe(
              Effect.mapError(
                (err) =>
                  new WorkflowAgentError(
                    `Failed to run remote workflow step on ${runtimeLabel ?? runtimeId}: ${err.message}`,
                    true
                  )
              )
            )
          return {
            threadId: remoteTurn.conversationId,
            turnId: remoteTurn.turnId,
            provider,
            ...(input.providerAccountId !== undefined
              ? { providerAccountId: input.providerAccountId }
              : {}),
            runtimeId,
            ...(runtimeKind !== undefined ? { runtimeKind } : {}),
            ...(runtimeLabel !== undefined ? { runtimeLabel } : {}),
            model,
            ...(input.effort !== undefined ? { effort: input.effort } : {}),
            executionTarget,
            ...(input.worktree?.type === "worktree" ? { worktreeBranch } : {}),
            reply:
              remoteTurn.text ||
              `Dispatched remote turn to ${runtimeLabel ?? runtimeId} (${remoteTurn.status}).`,
            ending:
              remoteTurn.status === "failed"
                ? "failed"
                : remoteTurn.status === "cancelled"
                  ? "stopped"
                  : "completed"
          }
        }

        const isAcpKind =
          runtimeKind === "acp_registry" ||
          runtimeKind === "acp_local" ||
          runtimeKind === "acp_remote"
        const validHarness = toValidHarness(input.harness) ?? (isAcpKind ? "acp" : undefined)
        yield* deps.hub
          .startTurn(
            threadId,
            {
              task: promptWithSchema,
              model,
              effort:
                input.effort === "low" || input.effort === "high"
                  ? input.effort
                  : "medium",
              ...(input.providerAccountId !== undefined
                ? { providerAccountId: input.providerAccountId }
                : {}),
              ...(runtimeId !== undefined ? { runtimeId } : {}),
              ...(runtimeKind !== undefined ? { runtimeKind } : {}),
              ...(runtimeLabel !== undefined ? { runtimeLabel } : {}),
              ...(validHarness !== undefined ? { harness: validHarness } : {})
            },
            { accountId: input.accountId }
          )
          .pipe(
            Effect.mapError(
              (err) =>
                new WorkflowAgentError(
                  `Failed to start workflow agent turn: ${err.message}`,
                  true
                )
            )
          )

        return {
          threadId,
          turnId: `trn_${randomUUID().slice(0, 8)}`,
          provider,
          ...(input.providerAccountId !== undefined
            ? { providerAccountId: input.providerAccountId }
            : {}),
          ...(runtimeId !== undefined ? { runtimeId } : {}),
          ...(runtimeKind !== undefined ? { runtimeKind } : {}),
          ...(runtimeLabel !== undefined ? { runtimeLabel } : {}),
          model,
          ...(input.effort !== undefined ? { effort: input.effort } : {}),
          executionTarget,
          ...(input.worktree?.type === "worktree" ? { worktreeBranch } : {}),
          reply: `Dispatched turn to thread ${threadId} (${runtimeLabel ?? model} · ${executionTarget}).`,
          ending: "completed"
        }
      })
  })

  static readonly layerStub = (
    handler?: (
      input: WorkflowAgentStartInput
    ) => Effect.Effect<WorkflowAgentTurnResult, WorkflowAgentError>
  ): Layer.Layer<WorkflowAgentRunner> =>
    Layer.sync(WorkflowAgentRunner, () =>
      WorkflowAgentRunner.of(WorkflowAgentRunner.makeStub(handler))
    )
}
