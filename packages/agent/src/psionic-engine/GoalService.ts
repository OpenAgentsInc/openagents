/**
 * Authoritative Effect v4 `GoalService` layer, `verify` subagent runner, and goal tools (`#14916` `PBD-04`).
 */
import { makeLocationNode } from "@openagentsinc/shared/effect"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import type {
  WorkspaceTool,
  WorkspaceToolContext,
  WorkspaceToolOutput
} from "../tools/workspaceTools.ts"
import {
  CreateGoalArgsJson,
  UpdateGoalArgsJson,
  type ComputeGitWorktreeSnapshotOptions,
  type EngineGoal,
  type GoalGateCommandOutput,
  type GoalLifecycleStatus
} from "./goalSchemasAndSnapshot.ts"
import { formatTokensCompact } from "./goalPromptsAndPersistence.ts"
import {
  countOutstandingGoalTasks,
  GoalService,
  GoalStore,
  makeGoalServiceShapeFromStore,
  type GoalServiceOptions,
  type VerifyInferenceTarget,
  type VerifySubagentOutcome,
  type VerifySubagentRequest
} from "./goalStore.ts"
import {
  SessionEventBus,
  SessionEventBusConfig,
  SessionEventBusConfigNode,
  SessionEventBusNode
} from "./SessionEventBus.ts"
import {
  SubagentService,
  SubagentServiceNode,
  type SubagentServiceShape
} from "./SubagentService.ts"
import { TaskRuntimeNode, TaskRuntimeService } from "./TaskRuntimeService.ts"
import {
  isVerifyReadOnlyBashCheckCommand,
  parseVerifySubagentVerdict
} from "./verifyBashClassifier.ts"

export * from "./goalSchemasAndSnapshot.ts"
export * from "./goalPromptsAndPersistence.ts"
export * from "./goalStore.ts"

export function buildSubagentVerifyRunner(
  subagentService: SubagentServiceShape,
  sessionId: string,
  resolveTarget: () => VerifyInferenceTarget | undefined
): (req: VerifySubagentRequest) => Effect.Effect<VerifySubagentOutcome> {
  return (req: VerifySubagentRequest) =>
    Effect.gen(function* () {
      const target = resolveTarget()
      if (!target) {
        return {
          passed: false,
          summary: "No inference target configured for read-only verify subagent.",
          verifierReadCount: 0,
          verifierBashCheckCount: 0,
          gaps: ["Configure a verification check receipt or verify subagent endpoint."]
        } satisfies VerifySubagentOutcome
      }
      const res = yield* subagentService.runSubagent({
        parentSessionId: sessionId,
        agent: "verify",
        description: "Verify goal completion",
        prompt: req.verificationPrompt,
        cwd: req.cwd,
        baseUrl: target.baseUrl,
        model: target.model,
        provider: target.provider,
        protocol: target.protocol,
        apiKey: target.apiKey,
        headers: target.headers,
        reasoningEffort: target.reasoningEffort,
        maxRounds: 12,
        signal: req.signal,
        fetchImpl: target.fetchImpl
      })
      const parsed = parseVerifySubagentVerdict(res.text)
      const fallbackDetail =
        !parsed.passed && parsed.gaps.length === 0 && parsed.summary.length === 0
          ? `Verify subagent finished without [VERIFY_PASSED] (reads=${res.verifyTrace?.verifierReadCount ?? 0}, bashChecks=${res.verifyTrace?.verifierBashCheckCount ?? 0}, toolsExecuted=${res.toolsExecuted}${res.error ? `, error=${res.error}` : ""}).`
          : undefined
      return {
        passed: parsed.passed,
        summary: parsed.summary || fallbackDetail || "",
        verifierReadCount: res.verifyTrace?.verifierReadCount ?? 0,
        verifierBashCheckCount: res.verifyTrace?.verifierBashCheckCount ?? 0,
        gaps: parsed.gaps.length > 0 ? parsed.gaps : fallbackDetail ? [fallbackDetail] : [],
        roundsExecuted: Math.max(1, res.toolsExecuted > 0 ? res.toolsExecuted + 1 : 1),
        ...(res.usage
          ? {
              usage: {
                inputTokens: res.usage.inputTokens,
                outputTokens: res.usage.outputTokens
              }
            }
          : {})
      } satisfies VerifySubagentOutcome
    })
}

export const makeGoalService = Effect.fn("PsionicEngine.GoalService.make")(function* (
  options: GoalServiceOptions = {}
) {
  const busConfig = yield* SessionEventBusConfig
  const eventBus = yield* SessionEventBus
  const taskRuntime = yield* TaskRuntimeService
  const subagents = yield* SubagentService

  const effectiveSessionId = options.sessionId ?? busConfig.sessionId
  const resolveVerifyTarget = (): VerifyInferenceTarget | undefined =>
    typeof options.verifyInferenceTarget === "function"
      ? options.verifyInferenceTarget()
      : options.verifyInferenceTarget

  const defaultVerifyRunner =
    options.runVerifySubagent ??
    (options.verifyInferenceTarget !== undefined
      ? buildSubagentVerifyRunner(subagents, effectiveSessionId, resolveVerifyTarget)
      : undefined)

  const store = new GoalStore({
    sessionId: effectiveSessionId,
    homeDir: options.homeDir,
    persist: options.persist ?? false,
    cwd: options.cwd,
    snapshotOptions: options.snapshotOptions,
    getOutstandingBackgroundTasks: () =>
      countOutstandingGoalTasks(taskRuntime.listTasks({ status: "running" })),
    runVerificationCommand: options.runVerificationCommand,
    runVerifySubagent: defaultVerifyRunner,
    eventBus
  })

  return GoalService.of(makeGoalServiceShapeFromStore(store))
})

export const GoalServiceDefaultLayer = Layer.effect(GoalService, makeGoalService())

export const makeGoalServiceLayer = (
  options: GoalServiceOptions
): Layer.Layer<
  GoalService,
  never,
  SessionEventBusConfig | SessionEventBus | TaskRuntimeService | SubagentService
> => Layer.effect(GoalService, makeGoalService(options))

export const GoalServiceNode = makeLocationNode({
  service: GoalService,
  layer: GoalServiceDefaultLayer,
  deps: [SessionEventBusConfigNode, SessionEventBusNode, TaskRuntimeNode, SubagentServiceNode]
})

// ---------------------------------------------------------------------------
// Shared Workspace Tools (`get_goal`, `create_goal`, `update_goal`)
// ---------------------------------------------------------------------------

export interface CreateGoalToolsOptions {
  readonly getCwd?: (() => string) | undefined
  readonly getOutstandingBackgroundTasks?: (() => number) | undefined
  readonly snapshotOptions?: ComputeGitWorktreeSnapshotOptions | undefined
  readonly runVerificationCommand?:
    | ((command: string, cwd: string) => Effect.Effect<GoalGateCommandOutput>)
    | undefined
  readonly runVerifySubagent?:
    | ((req: VerifySubagentRequest) => Effect.Effect<VerifySubagentOutcome>)
    | undefined
  readonly onTransition?: ((status: GoalLifecycleStatus, goal: EngineGoal) => void) | undefined
}

export function createGoalTools(
  store: GoalStore,
  isPersistentEnabled: () => boolean,
  options?: CreateGoalToolsOptions
): ReadonlyArray<WorkspaceTool> {
  const getGoalTool: WorkspaceTool = {
    name: "get_goal",
    description:
      "Retrieve the active thread goal, its full objective, status, token usage, and remaining token budget.",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {},
      required: []
    },
    readOnly: true,
    concurrencySafe: true,
    destructive: false,
    isEnabled: () => true,
    isConcurrencySafe: () => true,
    isReadOnly: () => true,
    isDestructive: () => false,
    summarizeArgs: () => "",
    executeRaw: (): Effect.Effect<WorkspaceToolOutput> =>
      Effect.sync(() => {
        const goal = store.getGoal()
        const remainingTokens =
          goal && goal.tokenBudget !== undefined
            ? Math.max(0, goal.tokenBudget - goal.tokensUsed)
            : null
        return {
          ok: true,
          preview: goal ? `${goal.status} · ${formatTokensCompact(goal.tokensUsed)} tok` : "none",
          content: JSON.stringify({ goal: goal ?? null, remainingTokens }, null, 2)
        }
      })
  }

  const createGoalTool: WorkspaceTool = {
    name: "create_goal",
    description:
      "Create a persistent multi-turn thread goal with an objective, optional token_budget, and optional read-only verification_commands. Fails if an unfinished goal already exists.",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        objective: {
          type: "string",
          description: "Full end-state objective for the thread goal."
        },
        token_budget: {
          type: "number",
          description: "Optional positive integer token budget cap."
        },
        verification_commands: {
          type: "array",
          items: { type: "string" },
          description:
            "Optional read-only check commands (e.g. `pnpm test`, `tsc --noEmit`) required before completion."
        }
      },
      required: ["objective"]
    },
    readOnly: false,
    concurrencySafe: false,
    destructive: false,
    isEnabled: () => true,
    isConcurrencySafe: () => false,
    isReadOnly: () => false,
    isDestructive: () => false,
    summarizeArgs: (raw) => {
      const decoded = Schema.decodeOption(CreateGoalArgsJson)(raw.trim() || "{}")
      if (Option.isNone(decoded)) return ""
      const obj = decoded.value.objective.trim()
      return obj.length > 48 ? `${obj.slice(0, 47)}…` : obj
    },
    executeRaw: (
      rawArgs: string,
      toolCtx: WorkspaceToolContext
    ): Effect.Effect<WorkspaceToolOutput> =>
      Effect.sync(() => {
        if (!isPersistentEnabled()) {
          return {
            ok: false,
            preview: "persistent mode required",
            content: "Goal tools require persistent mode (`/persistent` or `/goal <objective>`)."
          }
        }
        const existing = store.getGoal()
        if (existing && existing.status !== "complete" && existing.status !== "budget_limited") {
          return {
            ok: false,
            preview: "goal already active",
            content:
              "Cannot create a new goal because this thread already has an unfinished goal; complete or clear the existing goal first."
          }
        }
        const decoded = Schema.decodeOption(CreateGoalArgsJson)(rawArgs.trim() || "{}")
        if (Option.isNone(decoded)) {
          return {
            ok: false,
            preview: "invalid arguments",
            content:
              "Invalid `create_goal` arguments. Required: `objective` (non-empty string). Optional: `token_budget` (positive number), `verification_commands` (string[])."
          }
        }
        const objective = decoded.value.objective.trim()
        if (objective.length === 0) {
          return {
            ok: false,
            preview: "empty objective",
            content: "Goal objective must be non-empty."
          }
        }
        const budget = decoded.value.token_budget
        if (budget !== undefined && (!Number.isFinite(budget) || budget <= 0)) {
          return {
            ok: false,
            preview: "invalid budget",
            content: "`token_budget` must be a positive number."
          }
        }
        const rawCommands = decoded.value.verification_commands
        const validCommands: Array<string> = []
        if (rawCommands) {
          for (const rawCmd of rawCommands) {
            const trimmedCmd = rawCmd.trim()
            if (trimmedCmd.length === 0) continue
            const safety = isVerifyReadOnlyBashCheckCommand(trimmedCmd)
            if (!safety.allowed) {
              return {
                ok: false,
                preview: "unsafe verification command",
                content:
                  safety.reason ??
                  `Disallowed verification command '${trimmedCmd}'; only read-only check commands are permitted.`
              }
            }
            validCommands.push(trimmedCmd)
          }
        }
        const effectiveCwd = options?.getCwd?.() || toolCtx.cwd
        const created = store.createGoal(objective, {
          tokenBudget: budget,
          ...(validCommands.length > 0 ? { verificationCommands: validCommands } : {}),
          cwd: effectiveCwd,
          snapshotOptions: options?.snapshotOptions
        })
        return {
          ok: true,
          preview: `created (${created.goalId})`,
          content: JSON.stringify({ goal: created }, null, 2)
        }
      })
  }

  const updateGoalTool: WorkspaceTool = {
    name: "update_goal",
    description:
      "Update the active thread goal status to 'complete' (transitions through 'pending_verification' and requires passing check receipts or read-only verify pass), 'blocked' (requires >= 3 consecutive blocker turns or explicit hard_blocker_receipt), or 'paused' (only if explicitly requested by the user).",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        status: {
          type: "string",
          description: "Target terminal or paused status: 'complete', 'blocked', or 'paused'.",
          enum: ["complete", "blocked", "paused"]
        },
        reason: {
          type: "string",
          description: "Optional concise human-facing status note (rendered only in human UI)."
        },
        hard_blocker_receipt: {
          type: "string",
          description:
            "Optional hard external blocker category ('auth', 'capability', 'missing_secret', or 'missing_hardware') authorizing immediate 'blocked' status.",
          enum: ["auth", "capability", "missing_secret", "missing_hardware"]
        }
      },
      required: ["status"]
    },
    readOnly: false,
    concurrencySafe: false,
    destructive: false,
    isEnabled: () => true,
    isConcurrencySafe: () => false,
    isReadOnly: () => false,
    isDestructive: () => false,
    summarizeArgs: (raw) => {
      const decoded = Schema.decodeOption(UpdateGoalArgsJson)(raw.trim() || "{}")
      return Option.isSome(decoded) ? decoded.value.status : ""
    },
    executeRaw: (
      rawArgs: string,
      toolCtx: WorkspaceToolContext
    ): Effect.Effect<WorkspaceToolOutput> =>
      Effect.gen(function* () {
        if (!store.getGoal()) {
          return {
            ok: false,
            preview: "no active goal",
            content: "No thread goal exists to update."
          }
        }
        const decoded = Schema.decodeOption(UpdateGoalArgsJson)(rawArgs.trim() || "{}")
        if (Option.isNone(decoded)) {
          return {
            ok: false,
            preview: "invalid arguments",
            content:
              "Invalid `update_goal` arguments. Required: `status` ('complete' | 'blocked' | 'paused')."
          }
        }
        const effectiveCwd = options?.getCwd?.() || toolCtx.cwd
        const outstandingBg = options?.getOutstandingBackgroundTasks?.()
        const res = yield* store.updateGoalEffect(store, {
          status: decoded.value.status,
          reason: decoded.value.reason,
          hardBlockerReceipt:
            decoded.value.hard_blocker_receipt ?? decoded.value.hardBlockerReceipt,
          cwd: effectiveCwd,
          snapshotOptions: options?.snapshotOptions,
          ...(outstandingBg !== undefined ? { outstandingBackgroundTasks: outstandingBg } : {}),
          runVerificationCommand: options?.runVerificationCommand,
          runVerifySubagent: options?.runVerifySubagent,
          onTransition: options?.onTransition,
          signal: toolCtx.signal
        })

        if (!res.ok) {
          return {
            ok: false,
            preview: res.preview,
            content:
              res.gaps.length > 0
                ? JSON.stringify(
                    {
                      ok: false,
                      error: res.message,
                      goal: res.goal ?? null,
                      deduplicated: res.deduplicated,
                      gaps: res.gaps
                    },
                    null,
                    2
                  )
                : res.message
          }
        }

        return {
          ok: true,
          preview: res.preview,
          content: JSON.stringify(
            {
              goal: res.goal ?? null,
              deduplicated: res.deduplicated,
              completionBudgetReport: res.completionBudgetReport ?? null
            },
            null,
            2
          )
        }
      })
  }

  return [getGoalTool, createGoalTool, updateGoalTool]
}
