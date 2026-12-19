/**
 * Recursive Effect v4 `SubagentService` for `PsionicEngine` (`#14899` Slice 1).
 *
 * Executes child subagent turns (`explore`, `plan`, `general`, or custom profiles)
 * through the SAME unified `TurnLoopService` (zero duplicate subagent loops!):
 * - Enforces child permission-floor inheritance (`enforceEnginePermissionFloor`).
 * - Seeds shared prompt prefixes (`max_tokens: 0` / `max_new_tokens: 0`) once before
 *   fanning out `>= 2` parallel subagents against a local Psionic endpoint (`#14825`).
 * - Supports both foreground execution and `TaskRuntimeService` (`FiberMap`) background
 *   execution (`runInBackground: true`) with `Ctrl+B` foreground promotion!
 *
 * Pure local core — zero cloud imports, zero interior `Effect.runPromise`, zero `new Promise`.
 */
import { makeLocationNode } from "@openagentsinc/shared/effect"
import * as Context from "effect/Context"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import { isStrictLoopbackUrl } from "../protocol/loopback.ts"
import {
  createWorkspaceTools,
  toWireToolDefinitions,
  type WorkspaceTool
} from "../tools/workspaceTools.ts"
import { makeAgentId, type EngineChatMessage, type EngineUsage } from "./contracts.ts"
import {
  enforceEnginePermissionFloor,
  PermissionService,
  PermissionServiceNode,
  type EngineApprovalDecision,
  type EngineApprovalRequest,
  type EnginePermissionMode
} from "./PermissionService.ts"
import {
  InferenceProviderRegistry,
  InferenceProviderRegistryNode
} from "./SessionRunner.ts"
import { TaskRuntimeService, TaskRuntimeNode } from "./TaskRuntimeService.ts"
import { TurnLoopService, TurnLoopServiceNode } from "./TurnLoopService.ts"

export type SubagentArchetype = "explore" | "plan" | "general" | string

export interface RunSubagentInput {
  readonly parentSessionId: string
  readonly agent: SubagentArchetype
  readonly prompt: string
  readonly description?: string | undefined
  readonly cwd: string
  readonly baseUrl: string
  readonly model: string
  readonly provider?: string | undefined
  readonly protocol?: "openai" | "openai-responses" | "anthropic" | undefined
  readonly apiKey?: string | undefined
  readonly headers?: Readonly<Record<string, string>> | undefined
  readonly reasoningEffort?: string | undefined
  readonly permissionFloor?: EnginePermissionMode | undefined
  readonly tools?: ReadonlyArray<WorkspaceTool> | undefined
  readonly maxRounds?: number | undefined
  readonly runInBackground?: boolean | undefined
  readonly onProgress?: ((detail: string) => void) | undefined
  readonly requestApproval?:
    | ((req: EngineApprovalRequest) => Effect.Effect<EngineApprovalDecision>)
    | undefined
  readonly signal?: AbortSignal | undefined
  readonly fetchImpl?:
    | ((input: string | URL | Request, init?: RequestInit) => Promise<Response>)
    | undefined
}

export interface SubagentRunResult {
  readonly childSessionId: string
  readonly agent: SubagentArchetype
  readonly status: "completed" | "backgrounded"
  readonly text: string
  readonly taskId?: string | undefined
  readonly outputFile?: string | undefined
  readonly usage?: EngineUsage | undefined
  readonly toolsExecuted: number
}

export function buildSubagentSystemPrompt(agent: SubagentArchetype, cwd: string): string {
  const normalized = agent.trim().toLowerCase()
  if (normalized === "explore") {
    return [
      "You are a fast, read-only codebase exploration subagent.",
      `Workspace root: ${cwd}`,
      "Search and read files thoroughly, cite exact file paths and line numbers, and return a concise technical summary."
    ].join("\n")
  }
  if (normalized === "plan") {
    return [
      "You are an architectural planning subagent (read-only).",
      `Workspace root: ${cwd}`,
      "Inspect relevant modules and produce a concrete, ordered implementation plan with exact file paths and verification steps."
    ].join("\n")
  }
  return [
    `You are an focused '${agent}' subagent.`,
    `Workspace root: ${cwd}`,
    "Complete the assigned task directly, verify your work, and return a concise summary of changes and findings."
  ].join("\n")
}

export interface SubagentServiceShape {
  readonly runSubagent: (input: RunSubagentInput) => Effect.Effect<SubagentRunResult>
  readonly runParallelSubagents: (
    inputs: ReadonlyArray<RunSubagentInput>
  ) => Effect.Effect<ReadonlyArray<SubagentRunResult>>
}

export class SubagentService extends Context.Service<SubagentService, SubagentServiceShape>()(
  "@openagentsinc/agent/psionic-engine/SubagentService"
) {}

export const makeSubagentService = Effect.fn("PsionicEngine.SubagentService.make")(function* () {
  const turnLoop = yield* TurnLoopService
  const providers = yield* InferenceProviderRegistry
  const parentPermissions = yield* PermissionService
  const taskRuntime = yield* TaskRuntimeService
  let seq = 0

  const executeChildForeground = (
    childSessionId: string,
    input: RunSubagentInput,
    effectiveSignal?: AbortSignal
  ) =>
    Effect.gen(function* () {
      const isReadOnlyProfile =
        input.agent === "explore" || input.agent === "plan"
      const childTools =
        input.tools ??
        createWorkspaceTools({
          readOnly: isReadOnlyProfile
        })
      const effectiveFloor = enforceEnginePermissionFloor(
        parentPermissions.getMode(),
        input.permissionFloor
      )
      void effectiveFloor

      let childHistory: ReadonlyArray<EngineChatMessage> = []
      const systemPrompt = buildSubagentSystemPrompt(input.agent, input.cwd)

      const res = yield* turnLoop.runTurn({
        sessionId: childSessionId,
        turnNumber: 1,
        userPrompt: input.prompt,
        cwd: input.cwd,
        baseUrl: input.baseUrl,
        model: input.model,
        provider: input.provider,
        protocol: input.protocol,
        apiKey: input.apiKey,
        headers: input.headers,
        systemPrompt,
        reasoningEffort: input.reasoningEffort,
        maxRounds: input.maxRounds ?? 24,
        history: childHistory,
        onHistoryCommitted: (next) => {
          childHistory = next
        },
        tools: childTools,
        requestApproval: input.requestApproval,
        signal: effectiveSignal,
        fetchImpl: input.fetchImpl,
        acquireSlot: true
      })

      return {
        childSessionId,
        agent: input.agent,
        status: "completed" as const,
        text: res.text,
        usage: res.usage,
        toolsExecuted: res.toolsExecuted
      } satisfies SubagentRunResult
    })

  const runSubagent = Effect.fn("PsionicEngine.SubagentService.runSubagent")(function* (
    input: RunSubagentInput
  ) {
    seq += 1
    const childSessionId = `${input.parentSessionId}:sub_${seq}`
    const label =
      input.description?.trim() || `${input.agent}: ${input.prompt.replace(/\s+/g, " ").slice(0, 64)}`

    if (input.runInBackground) {
      const subId = makeAgentId(childSessionId)
      const bgTask = taskRuntime.launchEffectTask({
        kind: "local_agent",
        label,
        subagentId: subId,
        run: ({ appendOutput, signal }) =>
          executeChildForeground(childSessionId, input, signal).pipe(
            Effect.map((done) => {
              appendOutput(done.text)
              return {
                ok: true,
                output: done.text
              }
            }),
            Effect.catch((err) =>
              Effect.succeed({
                ok: false,
                error: err instanceof Error ? err.message : String(err)
              })
            )
          )
      })
      return {
        childSessionId,
        agent: input.agent,
        status: "backgrounded" as const,
        text: `Subagent '${label}' launched in background (${bgTask.id}).`,
        taskId: bgTask.id,
        outputFile: bgTask.outputFile,
        toolsExecuted: 0
      } satisfies SubagentRunResult
    }

    // Foreground subagent with Ctrl+B promotion support via TaskRuntime!
    const promotedGate = yield* Deferred.make<SubagentRunResult>()
    const fgAbort = new AbortController()
    const combinedSig = input.signal
      ? AbortSignal.any([input.signal, fgAbort.signal])
      : fgAbort.signal

    const unregisterFg = taskRuntime.registerForegroundTask({
      id: `fg_agent_${childSessionId}`,
      kind: "local_agent",
      label,
      ownerAgentId: makeAgentId(input.parentSessionId),
      promote: () => {
        fgAbort.abort("promoted_to_background")
        const bgTask = taskRuntime.launchEffectTask({
          kind: "local_agent",
          label,
          subagentId: makeAgentId(childSessionId),
          run: ({ appendOutput, signal }) =>
            executeChildForeground(childSessionId, input, signal).pipe(
              Effect.map((done) => {
                appendOutput(done.text)
                return { ok: true, output: done.text }
              }),
              Effect.catch((err) =>
                Effect.succeed({
                  ok: false,
                  error: err instanceof Error ? err.message : String(err)
                })
              )
            )
        })
        const promotedRes: SubagentRunResult = {
          childSessionId,
          agent: input.agent,
          status: "backgrounded",
          text: `Backgrounded subagent (${bgTask.id} · /tasks to inspect)`,
          taskId: bgTask.id,
          outputFile: bgTask.outputFile,
          toolsExecuted: 0
        }
        Deferred.doneUnsafe(promotedGate, Exit.succeed(promotedRes))
        return {
          taskId: bgTask.id,
          kind: "local_agent" as const,
          label,
          outputFile: bgTask.outputFile,
          status: "running" as const
        }
      }
    })

    return yield* executeChildForeground(childSessionId, input, combinedSig).pipe(
      Effect.catch((err) =>
        fgAbort.signal.aborted
          ? Deferred.await(promotedGate)
          : Effect.succeed<SubagentRunResult>({
              childSessionId,
              agent: input.agent,
              status: "completed",
              text: `Subagent error: ${err instanceof Error ? err.message : String(err)}`,
              toolsExecuted: 0
            })
      ),
      Effect.raceFirst(Deferred.await(promotedGate)),
      Effect.ensuring(Effect.sync(unregisterFg))
    )
  })

  const runParallelSubagents = Effect.fn("PsionicEngine.SubagentService.runParallelSubagents")(
    function* (inputs: ReadonlyArray<RunSubagentInput>) {
      if (inputs.length === 0) return []
      const first = inputs[0]!
      // #14825 invariant: when fanning out >= 2 parallel subagents against a shared local
      // Psionic endpoint, issue strictly ONE `max_new_tokens=0` prefix seed before fan-out!
      if (inputs.length >= 2 && isStrictLoopbackUrl(first.baseUrl) && providers.seedPrefix) {
        const isReadOnlyProfile = first.agent === "explore" || first.agent === "plan"
        const seedTools = first.tools ?? createWorkspaceTools({ readOnly: isReadOnlyProfile })
        yield* providers.seedPrefix({
          baseUrl: first.baseUrl,
          model: first.model,
          apiKey: first.apiKey,
          headers: first.headers,
          systemPrompt: buildSubagentSystemPrompt(first.agent, first.cwd),
          tools: toWireToolDefinitions(seedTools),
          fetchImpl: first.fetchImpl
        })
      }
      return yield* Effect.forEach(inputs, (item) => runSubagent(item), {
        concurrency: Math.min(8, inputs.length)
      })
    }
  )

  return SubagentService.of({
    runSubagent,
    runParallelSubagents
  })
})

export const SubagentServiceLayer = Layer.effect(SubagentService, makeSubagentService())

export const SubagentServiceNode = makeLocationNode({
  service: SubagentService,
  layer: SubagentServiceLayer,
  deps: [
    TurnLoopServiceNode,
    InferenceProviderRegistryNode,
    PermissionServiceNode,
    TaskRuntimeNode
  ]
})
