/**
 * Compact Zeratul turn-loop integration hooks shared by `TurnLoopService` and `ChatSession`
 * (`sessionTurnDriver`), keeping both turn drivers concise while sharing identical System One
 * round preparation, post-tool ingestion, pre-stop verification, and telemetry finalization.
 */
import * as Effect from "effect/Effect"
import type { DecisionEndpoint } from "../../providers/systemOneDecision.ts"
import type { FileStateCache } from "../../tools/fileStateCache.ts"
import type { ToolWireDefinition } from "../../tools/workspaceTools.ts"
import {
  resolveTurnExecutionStrategy,
  type EngineChatMessage,
  type TurnExecutionStrategy
} from "../contracts.ts"
import type { ChatMessage } from "../providers/index.ts"
import {
  ZeratulTurnController,
  getOrCreateSessionZeratulMemory,
  recordSessionZeratulStatusSummary,
  recordSessionZeratulTelemetry,
  type ZeratulRoundPreparation
} from "./controller.ts"
import type { ZeratulTelemetryFrame } from "./telemetry.ts"
import type { ZeratulWorkingMemory } from "./workingMemory.ts"

export interface ZeratulTurnHooksInit {
  readonly executionStrategy?: TurnExecutionStrategy | undefined
  readonly model: string
  readonly isSubagentTurn?: boolean | undefined
  readonly sessionId: string
  readonly turnId: string
  readonly turnNumber: number
  readonly prompt: string
  readonly memory?: ZeratulWorkingMemory | undefined
  readonly fileStateCache?: FileStateCache | undefined
  readonly cwd?: string | undefined
  readonly displayCwd?: string | undefined
  readonly homeDir?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly explicitZealotEndpoint?: DecisionEndpoint | undefined
  readonly maxCraftedTokens?: number | undefined
  readonly executorInfo?: {
    readonly modelId?: string | undefined
    readonly variantId?: string | undefined
    readonly loraSha256?: string | undefined
    readonly dflashReady?: boolean | undefined
    readonly backend?: string | undefined
  } | undefined
  readonly onTrace?: ((frame: ZeratulTelemetryFrame) => void) | undefined
}

export interface ZeratulPreparedEngineRound {
  readonly prep: ZeratulRoundPreparation
  readonly systemPrompt: string
  readonly engineMessages: ReadonlyArray<EngineChatMessage>
  readonly chatMessages: ReadonlyArray<ChatMessage>
  readonly selectedTools: ReadonlyArray<ToolWireDefinition>
  readonly recommendedEffort: "off" | "low" | "medium" | "high"
}

export interface ZeratulTurnHooks {
  readonly active: boolean
  readonly controller: ZeratulTurnController | undefined
  readonly prepareRoundEffect: (input: {
    readonly roundIndex: number
    readonly baseSystemInstruction?: string | undefined
    readonly availableTools: ReadonlyArray<ToolWireDefinition>
    readonly appendEquivalentMessages: ReadonlyArray<{
      readonly role: "system" | "user" | "assistant" | "tool"
      readonly content: string
    }>
  }) => Effect.Effect<ZeratulPreparedEngineRound | undefined>
  readonly ingestToolRecordsEffect: (
    records: ReadonlyArray<{
      readonly toolName: string
      readonly rawArgs?: string | undefined
      readonly ok: boolean
      readonly output: string
      readonly preview: string
    }>
  ) => Effect.Effect<void>
  readonly checkStopDirectiveEffect: (input: {
    readonly assistantText: string
    readonly roundIndex: number
    readonly maxRounds: number
  }) => Effect.Effect<
    | {
        readonly directive: string
        readonly label: string
        readonly latencyMs: number
        readonly fallback: boolean
      }
    | undefined
  >
  readonly emitTelemetryOnce: (opts: {
    readonly roundsExecuted: number
    readonly aborted?: boolean | undefined
    readonly failed?: boolean | undefined
  }) => void
}

export function createZeratulTurnHooks(init: ZeratulTurnHooksInit): ZeratulTurnHooks {
  const strategy = resolveTurnExecutionStrategy({
    executionStrategy: init.executionStrategy,
    model: init.model,
    isSubagentTurn: init.isSubagentTurn
  })
  if (strategy !== "zeratul-crafted") {
    return {
      active: false,
      controller: undefined,
      prepareRoundEffect: () => Effect.succeed(undefined),
      ingestToolRecordsEffect: () => Effect.void,
      checkStopDirectiveEffect: () => Effect.succeed(undefined),
      emitTelemetryOnce: () => {}
    }
  }

  const controller = new ZeratulTurnController({
    sessionId: init.sessionId,
    turnId: init.turnId,
    turnNumber: init.turnNumber,
    prompt: init.prompt,
    memory: init.memory ?? getOrCreateSessionZeratulMemory(init.sessionId),
    fileStateCache: init.fileStateCache,
    cwd: init.cwd,
    displayCwd: init.displayCwd,
    homeDir: init.homeDir,
    fetchImpl: init.fetchImpl,
    explicitZealotEndpoint: init.explicitZealotEndpoint,
    maxCraftedTokens: init.maxCraftedTokens,
    executorInfo: init.executorInfo ?? { modelId: init.model, backend: "metal" }
  })

  let emitted = false
  return {
    active: true,
    controller,
    prepareRoundEffect: (req) =>
      Effect.gen(function* () {
        const prep = yield* controller.prepareRoundEffect({
          roundIndex: req.roundIndex,
          baseSystemInstruction: req.baseSystemInstruction,
          availableTools: req.availableTools,
          appendEquivalentMessages: req.appendEquivalentMessages as ReadonlyArray<ChatMessage>
        })
        recordSessionZeratulStatusSummary(init.sessionId, prep.statusSummary)
        const engineMessages: ReadonlyArray<EngineChatMessage> = prep.compiled.messages
          .filter((m) => m.role !== "system")
          .map((m) => ({
            role: m.role,
            content: m.content,
            provenance: "UserAuthored" as const
          }))
        return {
          prep,
          systemPrompt: prep.compiled.systemPrompt,
          engineMessages,
          chatMessages: prep.compiled.messages,
          selectedTools: prep.selectedTools,
          recommendedEffort: prep.routeDecision.recommendedEffort
        }
      }),
    ingestToolRecordsEffect: (records) =>
      records.length > 0 ? controller.ingestToolRoundEffect(records) : Effect.void,
    checkStopDirectiveEffect: (req) =>
      req.roundIndex + 1 >= req.maxRounds
        ? Effect.succeed(undefined)
        : controller.checkStopCompletionEffect(req).pipe(
            Effect.map((v) =>
              !v.allowStop && v.directive
                ? {
                    directive: v.directive,
                    label: v.label,
                    latencyMs: v.latencyMs,
                    fallback: v.source === "layer1"
                  }
                : undefined
            )
          ),
    emitTelemetryOnce: (opts) => {
      if (emitted) return
      emitted = true
      const frame = controller.finalizeTurn(opts)
      recordSessionZeratulTelemetry(init.sessionId, frame)
      init.onTrace?.(frame)
    }
  }
}
