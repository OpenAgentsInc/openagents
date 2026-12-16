/**
 * Layer 3 — `workflow` WorkspaceTool adapter for deterministic replayable multi-agent
 * workflows (#14767), supporting both foreground execution and background `local_workflow`
 * tasks inside `TaskRuntime`.
 */
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import type { ToolApprovalHandler } from "../chat/permissions.ts"
import type {
  PsionicParentForkSnapshot,
  SubagentRuntimeHooks,
  SubagentWorkspaceTool
} from "../chat/subagent.ts"
import type { TaskRuntime } from "../runtime/taskRuntime.ts"
import {
  generateWorkflowRunId,
  loadWorkflowReplayState,
  resolveWorkflowJournalPath,
  type WorkflowBudget
} from "../workflows/journal.ts"
import {
  parseSubagentResultOutput,
  runWorkflowScript,
  type NormalizedWorkflowAgentSpec,
  type WorkflowAgentStepOutcome,
  type WorkflowPhaseProgressEvent,
  type WorkflowRunResult
} from "../workflows/runner.ts"
import type { WorkspaceTool, WorkspaceToolContext, WorkspaceToolOutput } from "./workspaceTools.ts"

export const WORKFLOW_TOOL_NAME = "workflow" as const

const WORKFLOW_TOOL_BRAND = Symbol.for("@openagentsinc/psionic-code/WorkflowWorkspaceTool")

export const WORKFLOW_TOOL_DESCRIPTION =
  "Run a deterministic, replayable multi-agent JS/TS workflow in a confined VM with append-only journal.jsonl checkpointing. Primitives: `await agent(spec)`, `await parallel(steps, { concurrency?, staggerMs? })`, `await pipeline(steps, initialInput?)`, `await phase(name, fn)`, `log(...)`, and `input`. Pass `resumeRunId` to replay completed steps with 0 duplicate model calls (fails closed if script changed unless `forceNewRun: true`), `maxTokens`/`maxBudgetUsd`/`maxWallClockMs` for hard budget caps, or `run_in_background: true` for a background `local_workflow` task. Load skill `workflow-authoring` for full examples and API docs."

const WorkflowToolArgsSchema = Schema.Struct({
  script: Schema.NonEmptyString,
  label: Schema.optionalKey(Schema.String),
  input: Schema.optionalKey(Schema.Unknown),
  resumeRunId: Schema.optionalKey(Schema.String),
  resume_run_id: Schema.optionalKey(Schema.String),
  forceNewRun: Schema.optionalKey(Schema.Boolean),
  force_new_run: Schema.optionalKey(Schema.Boolean),
  maxTokens: Schema.optionalKey(Schema.Number),
  max_tokens: Schema.optionalKey(Schema.Number),
  maxBudgetUsd: Schema.optionalKey(Schema.Number),
  max_budget_usd: Schema.optionalKey(Schema.Number),
  maxWallClockMs: Schema.optionalKey(Schema.Number),
  max_wall_clock_ms: Schema.optionalKey(Schema.Number),
  run_in_background: Schema.optionalKey(Schema.Boolean)
})
export type WorkflowToolArgs = typeof WorkflowToolArgsSchema.Type

const WorkflowToolArgsJson = Schema.fromJsonString(WorkflowToolArgsSchema)

const WorkflowSummaryArgsJson = Schema.fromJsonString(
  Schema.Struct({
    label: Schema.optionalKey(Schema.String),
    resumeRunId: Schema.optionalKey(Schema.String),
    resume_run_id: Schema.optionalKey(Schema.String),
    run_in_background: Schema.optionalKey(Schema.Boolean),
    script: Schema.optionalKey(Schema.String)
  })
)

export interface WorkflowRuntimeHooks {
  readonly signal?: AbortSignal | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly onProgress?: ((detail: string) => void) | undefined
  readonly onPhaseEvent?: ((event: WorkflowPhaseProgressEvent) => void) | undefined
  readonly onApprovalRequest?: ToolApprovalHandler | undefined
  readonly parentForkSnapshot?: PsionicParentForkSnapshot | undefined
}

export interface WorkflowToolDeps {
  readonly getDepth: () => number
  readonly getWorkflowsDir: () => string
  readonly getSubagentTool: () => SubagentWorkspaceTool | undefined
  readonly taskRuntime?: TaskRuntime | undefined
  readonly estimateCostUsd?: ((tokensUsed: number, model?: string) => number) | undefined
}

export interface WorkflowWorkspaceTool extends WorkspaceTool {
  readonly [WORKFLOW_TOOL_BRAND]: true
  readonly executeWithHooks: (
    rawArgs: string,
    context: WorkspaceToolContext,
    hooks?: WorkflowRuntimeHooks
  ) => Effect.Effect<WorkspaceToolOutput>
}

export function isWorkflowTool(tool: WorkspaceTool): tool is WorkflowWorkspaceTool {
  return (
    typeof tool === "object" &&
    tool !== null &&
    WORKFLOW_TOOL_BRAND in tool &&
    (tool as WorkflowWorkspaceTool)[WORKFLOW_TOOL_BRAND] === true
  )
}

export function formatWorkflowArgsSummary(raw: string): string {
  const decoded = Schema.decodeOption(WorkflowSummaryArgsJson)(raw.trim() || "{}")
  if (Option.isNone(decoded)) return ""
  const v = decoded.value
  const resume = (v.resumeRunId ?? v.resume_run_id)?.trim()
  const bg = v.run_in_background === true ? " [bg]" : ""
  if (v.label && v.label.trim().length > 0) {
    return `${v.label.trim()}${resume ? ` (resume ${resume})` : ""}${bg}`
  }
  if (resume) {
    return `resume ${resume}${bg}`
  }
  const firstLine = (v.script ?? "").trim().split("\n")[0]?.trim() ?? ""
  return `${firstLine.slice(0, 48)}${bg}`
}

function buildSubagentRawArgs(spec: NormalizedWorkflowAgentSpec): string {
  const payload: Record<string, unknown> = {
    description: spec.description,
    prompt: spec.prompt,
    subagent_type: spec.subagentType
  }
  if (spec.model !== undefined) payload["model"] = spec.model
  if (spec.reasoningEffort !== undefined) payload["reasoning_effort"] = spec.reasoningEffort
  if (spec.maxTurns !== undefined) payload["max_turns"] = spec.maxTurns
  if (spec.isolation !== undefined) payload["isolation"] = spec.isolation
  if (spec.forkTurns !== undefined) payload["fork_turns"] = spec.forkTurns
  return JSON.stringify(payload)
}

function formatWorkflowToolResult(result: WorkflowRunResult): WorkspaceToolOutput {
  const payload: Record<string, unknown> = {
    runId: result.runId,
    status: result.status,
    resumed: result.resumed,
    journalPath: result.journalPath,
    scriptSha256: result.scriptSha256,
    phases: result.phases,
    stepsExecuted: result.stepsExecuted,
    stepsReplayed: result.stepsReplayed,
    totalTokensUsed: result.totalTokensUsed,
    totalEstimatedCostUsd: result.totalEstimatedCostUsd,
    durationMs: result.durationMs,
    output: result.output
  }
  if (result.value !== undefined) payload["value"] = result.value
  if (result.logs.length > 0) payload["logs"] = result.logs
  if (result.budgetExhausted !== undefined) payload["budgetExhausted"] = result.budgetExhausted
  if (result.error !== undefined) payload["error"] = result.error

  const replayPart = result.stepsReplayed > 0 ? `, ${result.stepsReplayed} replayed` : ""
  const preview =
    result.status === "completed"
      ? `${result.runId} · ${result.stepsExecuted} step${result.stepsExecuted === 1 ? "" : "s"}${replayPart}`
      : `${result.runId} · ${result.status}`

  return {
    ok: result.ok,
    mutated: result.mutated,
    preview,
    content: JSON.stringify(payload, null, 2)
  }
}

export function createWorkflowTool(deps: WorkflowToolDeps): WorkflowWorkspaceTool {
  const executeWithHooks = (
    rawArgs: string,
    context: WorkspaceToolContext,
    hooks: WorkflowRuntimeHooks = {}
  ): Effect.Effect<WorkspaceToolOutput> =>
    Effect.gen(function* () {
      if (deps.getDepth() >= 1) {
        return {
          ok: false,
          preview: "depth limit",
          content:
            "Workflow tool is disabled inside child subagents (depth-1 guard). Complete your assigned task directly."
        }
      }

      const decoded = Schema.decodeOption(WorkflowToolArgsJson)(rawArgs.trim() || "{}")
      if (Option.isNone(decoded)) {
        return {
          ok: false,
          preview: "invalid arguments",
          content:
            "Invalid `workflow` arguments. Expected `{ script: string, label?, input?, resumeRunId?, forceNewRun?, maxTokens?, maxBudgetUsd?, maxWallClockMs?, run_in_background? }`."
        }
      }

      const subagentTool = deps.getSubagentTool()
      if (!subagentTool) {
        return {
          ok: false,
          preview: "subagents disabled",
          content:
            "Workflow execution requires subagent delegation to be enabled on this ChatSession."
        }
      }

      const args = decoded.value
      const resumeRunId = (args.resumeRunId ?? args.resume_run_id)?.trim()
      const forceNewRun = args.forceNewRun ?? args.force_new_run ?? false
      const budget: WorkflowBudget = {
        ...(args.maxTokens !== undefined || args.max_tokens !== undefined
          ? { maxTokens: args.maxTokens ?? args.max_tokens }
          : {}),
        ...(args.maxBudgetUsd !== undefined || args.max_budget_usd !== undefined
          ? { maxBudgetUsd: args.maxBudgetUsd ?? args.max_budget_usd }
          : {}),
        ...(args.maxWallClockMs !== undefined || args.max_wall_clock_ms !== undefined
          ? { maxWallClockMs: args.maxWallClockMs ?? args.max_wall_clock_ms }
          : {})
      }

      const workflowsDir = deps.getWorkflowsDir()

      const makeRunAgentStep = (stepHooks: {
        readonly fetchImpl?: typeof fetch | undefined
        readonly onApprovalRequest?: ToolApprovalHandler | undefined
        readonly parentForkSnapshot?: PsionicParentForkSnapshot | undefined
      }) => {
        return (
          spec: NormalizedWorkflowAgentSpec,
          runtime: {
            readonly signal: AbortSignal
            readonly onProgress?: ((detail: string) => void) | undefined
          }
        ): Effect.Effect<WorkflowAgentStepOutcome> =>
          Effect.gen(function* () {
            const startedMs = Date.now()
            const subHooks: SubagentRuntimeHooks = {
              signal: runtime.signal,
              fetchImpl: stepHooks.fetchImpl,
              onApprovalRequest: stepHooks.onApprovalRequest,
              parentForkSnapshot: stepHooks.parentForkSnapshot,
              onProgress: runtime.onProgress
            }
            const subRes = yield* subagentTool.executeWithHooks(
              buildSubagentRawArgs(spec),
              context,
              subHooks
            )
            const durationMs = Date.now() - startedMs
            const parsed = parseSubagentResultOutput(subRes.content)
            if (!subRes.ok) {
              return {
                ok: false,
                output: parsed.output,
                error: subRes.content,
                tokensUsed: parsed.tokensUsed,
                durationMs,
                mutated: subRes.mutated === true,
                ...(parsed.model !== undefined ? { model: parsed.model } : {})
              }
            }
            return {
              ok: true,
              output: parsed.output,
              tokensUsed: parsed.tokensUsed,
              durationMs,
              mutated: subRes.mutated === true,
              ...(parsed.model !== undefined ? { model: parsed.model } : {})
            }
          })
      }

      if (args.run_in_background === true) {
        if (!deps.taskRuntime) {
          return {
            ok: false,
            preview: "background unavailable",
            content: "Error: background workflow execution is not configured in this session."
          }
        }

        // Fail fast before launching background task if resume integrity check fails.
        if (resumeRunId && resumeRunId.length > 0 && !forceNewRun) {
          const check = loadWorkflowReplayState({
            resumeRunId,
            script: args.script,
            workflowsDir
          })
          if (!check.ok) {
            return {
              ok: false,
              preview: "resume failed",
              content: JSON.stringify(
                {
                  runId: resumeRunId,
                  status: "failed",
                  error: check.error
                },
                null,
                2
              )
            }
          }
        }

        const plannedRunId =
          resumeRunId && resumeRunId.length > 0 && !forceNewRun
            ? resumeRunId
            : generateWorkflowRunId()
        const plannedJournalPath = resolveWorkflowJournalPath(plannedRunId, { workflowsDir })
        const label = args.label?.trim() || `workflow ${plannedRunId}`

        const task = deps.taskRuntime.launchEffectTask({
          kind: "local_workflow",
          label,
          ownerAgentId: context.agentId,
          run: ({ appendOutput, signal }) =>
            Effect.gen(function* () {
              appendOutput(`[workflow ${plannedRunId}] started (${label})\n`)
              const bgResult = yield* runWorkflowScript(
                {
                  script: args.script,
                  label: args.label,
                  input: args.input,
                  runId: plannedRunId,
                  resumeRunId,
                  forceNewRun,
                  budget,
                  workflowsDir
                },
                {
                  runAgentStep: makeRunAgentStep({
                    fetchImpl: hooks.fetchImpl,
                    onApprovalRequest: hooks.onApprovalRequest,
                    parentForkSnapshot: hooks.parentForkSnapshot
                  }),
                  signal,
                  estimateCostUsd: deps.estimateCostUsd,
                  onPhaseEvent: (ev) => {
                    hooks.onPhaseEvent?.(ev)
                  },
                  onProgress: (detail) => {
                    appendOutput(`[progress] ${detail}\n`)
                    hooks.onProgress?.(detail)
                  }
                }
              )
              const formatted = formatWorkflowToolResult(bgResult)
              appendOutput(`${formatted.content}\n`)
              return {
                ok: bgResult.ok,
                ...(bgResult.ok ? {} : { error: bgResult.error ?? `Workflow ${bgResult.status}` })
              }
            })
        })

        return {
          ok: true,
          preview: `backgrounded (${task.id} · ${plannedRunId})`,
          content: JSON.stringify({
            taskId: task.id,
            kind: "local_workflow",
            runId: plannedRunId,
            journalPath: plannedJournalPath,
            outputFile: task.outputFile,
            status: "running"
          })
        }
      }

      const result = yield* runWorkflowScript(
        {
          script: args.script,
          label: args.label,
          input: args.input,
          resumeRunId,
          forceNewRun,
          budget,
          workflowsDir
        },
        {
          runAgentStep: makeRunAgentStep({
            fetchImpl: hooks.fetchImpl,
            onApprovalRequest: hooks.onApprovalRequest,
            parentForkSnapshot: hooks.parentForkSnapshot
          }),
          signal: hooks.signal,
          estimateCostUsd: deps.estimateCostUsd,
          onProgress: hooks.onProgress,
          onPhaseEvent: hooks.onPhaseEvent
        }
      )

      return formatWorkflowToolResult(result)
    })

  return {
    [WORKFLOW_TOOL_BRAND]: true,
    name: WORKFLOW_TOOL_NAME,
    description: WORKFLOW_TOOL_DESCRIPTION,
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        script: {
          type: "string",
          description:
            "JS/TS workflow script using `agent`, `parallel`, `pipeline`, `phase`, `log`, and `input`."
        },
        label: {
          type: "string",
          description: "Optional short label for the workflow run."
        },
        input: {
          type: "object",
          description: "Optional structured JSON input exposed as `input` inside the script."
        },
        resumeRunId: {
          type: "string",
          description:
            "Optional `wf_<id>` to resume from journal.jsonl (fails closed if script changed)."
        },
        forceNewRun: {
          type: "boolean",
          description: "Optional: start a fresh run even if `resumeRunId` was provided."
        },
        maxTokens: {
          type: "number",
          description: "Optional hard ceiling on live subagent tokens."
        },
        maxBudgetUsd: {
          type: "number",
          description: "Optional hard ceiling on estimated USD spend."
        },
        maxWallClockMs: {
          type: "number",
          description: "Optional hard ceiling on wall-clock duration in ms."
        },
        run_in_background: {
          type: "boolean",
          description:
            "Optional: run asynchronously as a `local_workflow` background task in TaskRuntime."
        }
      },
      required: ["script"]
    },
    readOnly: false,
    concurrencySafe: true,
    destructive: false,
    isEnabled: () => deps.getDepth() < 1,
    isConcurrencySafe: () => true,
    isReadOnly: () => false,
    isDestructive: () => false,
    validateInput: (input) => {
      const decoded = Schema.decodeUnknownOption(WorkflowToolArgsSchema)(input)
      if (Option.isNone(decoded)) {
        return {
          ok: false,
          error:
            "Invalid `workflow` tool arguments. Required: `script` (non-empty string). Optional: `label`, `input`, `resumeRunId`, `forceNewRun`, `maxTokens`, `maxBudgetUsd`, `maxWallClockMs`, `run_in_background`."
        }
      }
      return { ok: true }
    },
    summarizeArgs: formatWorkflowArgsSummary,
    executeRaw: (rawArgs, context) => executeWithHooks(rawArgs, context),
    executeWithHooks
  }
}
