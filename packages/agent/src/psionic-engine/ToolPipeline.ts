/**
 * Composable Effect v4 `ToolPipeline` for `PsionicEngine`:
 *   `ToolInputRepair` -> `PreToolUse` hook & `Permission` gate -> execution -> `PostToolUse` -> spill.
 *
 * Pure local core — zero cloud, remote, or third-party provider imports.
 */
import { makeLocationNode } from "@openagentsinc/shared/effect"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import {
  repairRawToolArgs,
  resolveToolNameAlias,
  type JsonSchemaLike,
  type RawToolArgsRepairResult
} from "../tools/toolInputRepair.ts"
import { SessionEventBus, SessionEventBusNode } from "./SessionEventBus.ts"
import type { CooperativeCancel } from "./SessionRunner.ts"

export interface RepairableEngineToolDescriptor {
  readonly name: string
  readonly parameters: object
  readonly summarizeArgs: (rawArgs: string) => string
}

export interface PreparedToolCallRepair<TTool extends RepairableEngineToolDescriptor> {
  readonly resolvedTool: TTool | undefined
  readonly resolvedToolName: string
  readonly aliasedToolName: boolean
  readonly aliasNote?: string | undefined
  readonly outerRepair: RawToolArgsRepairResult | undefined
  readonly effectiveRawArgs: string
}

export interface RunToolPipelineStagesInput<TAuth, TExecResult, TFinalOutcome> {
  readonly sessionId: string
  readonly turnId: string
  readonly toolCallId: string
  readonly toolName: string
  readonly effectiveToolName: string
  readonly cancel?: CooperativeCancel | undefined
  readonly authorize: () => Effect.Effect<
    | { readonly allowed: true; readonly auth: TAuth }
    | { readonly allowed: false; readonly deniedOutcome: TFinalOutcome }
  >
  readonly execute: (auth: TAuth) => Effect.Effect<TExecResult>
  readonly postProcess: (auth: TAuth, execResult: TExecResult) => Effect.Effect<TFinalOutcome>
}

export interface SpillStageInput {
  readonly content: string
  readonly rawOutput?: string | undefined
  readonly shouldSpill: boolean
  readonly spill: (source: string) => string
}

export interface NormalizeUnifiedToolOutcomeInput {
  readonly content: string
  /**
   * Optional compact model-facing content produced by `tool.toModelOutput(...)` (`#14924`).
   * When provided on a successful (`ok: true`) tool run, `modelContent` is derived from
   * `modelContentOverride` while `uiContent` retains the rich `rawOutput ?? content`.
   */
  readonly modelContentOverride?: string | undefined
  readonly rawOutput?: string | undefined
  readonly preview: string
  readonly ok: boolean
  readonly shouldSpill?: boolean | undefined
  readonly spill?: ((source: string) => string) | undefined
  readonly scrub?: ((source: string) => string) | undefined
  readonly contextNotes?: ReadonlyArray<string> | undefined
  readonly feedbackNote?: string | undefined
}

export interface NormalizedUnifiedToolOutcome {
  /** Scrubbed + spilled + context-noted text committed to `role: "tool"` LLM history. */
  readonly modelContent: string
  /** Scrubbed text emitted on `ToolCallResult` / UI log (never divergently masked vs model error text). */
  readonly uiContent: string
  /** Scrubbed short preview string. */
  readonly scrubbedPreview: string
}

export interface ToolPipelineShape {
  readonly repairCallArguments: <TTool extends RepairableEngineToolDescriptor>(input: {
    readonly calledName: string
    readonly rawArgs: string
    readonly toolMap: ReadonlyMap<string, TTool>
  }) => Effect.Effect<PreparedToolCallRepair<TTool>>
  readonly repairTargetArguments: (input: {
    readonly toolName: string
    readonly rawArgs: string
    readonly schema: object
  }) => RawToolArgsRepairResult
  readonly runStages: <TAuth, TExecResult, TFinalOutcome>(
    input: RunToolPipelineStagesInput<TAuth, TExecResult, TFinalOutcome>
  ) => Effect.Effect<TFinalOutcome>
  readonly applySpillStage: (input: SpillStageInput) => string
  readonly normalizeUnifiedToolOutcome: (
    input: NormalizeUnifiedToolOutcomeInput
  ) => NormalizedUnifiedToolOutcome
}

export class ToolPipeline extends Context.Service<ToolPipeline, ToolPipelineShape>()(
  "@openagentsinc/agent/psionic-engine/ToolPipeline"
) {}

export const makeToolPipeline = Effect.fn("PsionicEngine.ToolPipeline.make")(function* () {
  const bus = yield* SessionEventBus

  const repairCallArguments = Effect.fn("PsionicEngine.ToolPipeline.repairCallArguments")(
    function* <TTool extends RepairableEngineToolDescriptor>(input: {
      readonly calledName: string
      readonly rawArgs: string
      readonly toolMap: ReadonlyMap<string, TTool>
    }) {
      const availableSet = new Set<string>(input.toolMap.keys())
      const alias = resolveToolNameAlias(input.calledName, availableSet)
      const resolvedTool = input.toolMap.get(alias.toolName)
      if (!resolvedTool) {
        return yield* Effect.succeed<PreparedToolCallRepair<TTool>>({
          resolvedTool: undefined,
          resolvedToolName: alias.toolName,
          aliasedToolName: alias.aliased,
          ...(alias.repairNote !== undefined ? { aliasNote: alias.repairNote } : {}),
          outerRepair: undefined,
          effectiveRawArgs: input.rawArgs
        })
      }

      const outerRepair = repairRawToolArgs(
        input.rawArgs,
        resolvedTool.parameters as JsonSchemaLike,
        {
          toolName: resolvedTool.name
        }
      )
      return yield* Effect.succeed<PreparedToolCallRepair<TTool>>({
        resolvedTool,
        resolvedToolName: resolvedTool.name,
        aliasedToolName: alias.aliased,
        ...(alias.repairNote !== undefined ? { aliasNote: alias.repairNote } : {}),
        outerRepair,
        effectiveRawArgs: outerRepair.ok ? outerRepair.rawArgs : input.rawArgs
      })
    }
  )

  const repairTargetArguments = (input: {
    readonly toolName: string
    readonly rawArgs: string
    readonly schema: object
  }): RawToolArgsRepairResult =>
    repairRawToolArgs(input.rawArgs, input.schema as JsonSchemaLike, { toolName: input.toolName })

  const runStages = Effect.fn("PsionicEngine.ToolPipeline.runStages")(function* <
    TAuth,
    TExecResult,
    TFinalOutcome
  >(input: RunToolPipelineStagesInput<TAuth, TExecResult, TFinalOutcome>) {
    yield* bus.publish({
      sessionId: input.sessionId,
      kind: "tool.started",
      turnId: input.turnId,
      payload: {
        toolCallId: input.toolCallId,
        toolName: input.toolName,
        effectiveToolName: input.effectiveToolName
      }
    })

    const authDecision = yield* input.authorize()
    if (!authDecision.allowed) {
      yield* bus.publish({
        sessionId: input.sessionId,
        kind: "tool.completed",
        turnId: input.turnId,
        payload: {
          toolCallId: input.toolCallId,
          toolName: input.toolName,
          effectiveToolName: input.effectiveToolName,
          authorized: false
        }
      })
      return authDecision.deniedOutcome
    }

    const execResult = yield* input.execute(authDecision.auth)
    const finalOutcome = yield* input.postProcess(authDecision.auth, execResult)

    yield* bus.publish({
      sessionId: input.sessionId,
      kind: "tool.completed",
      turnId: input.turnId,
      payload: {
        toolCallId: input.toolCallId,
        toolName: input.toolName,
        effectiveToolName: input.effectiveToolName,
        authorized: true
      }
    })

    return finalOutcome
  })

  const applySpillStage = (input: SpillStageInput): string => {
    if (!input.shouldSpill) return input.content
    const source = input.rawOutput ?? input.content
    try {
      return input.spill(source)
    } catch {
      return input.content
    }
  }

  const normalizeUnifiedToolOutcome = (
    input: NormalizeUnifiedToolOutcomeInput
  ): NormalizedUnifiedToolOutcome => {
    const scrubText = input.scrub ?? ((s: string) => s)
    const scrubbedContent = scrubText(input.content)
    const scrubbedModelSource =
      input.ok && input.modelContentOverride !== undefined
        ? scrubText(input.modelContentOverride)
        : scrubbedContent
    const scrubbedRawOutput =
      input.rawOutput !== undefined ? scrubText(input.rawOutput) : undefined
    const scrubbedPreview = scrubText(input.preview)

    const spilledUiBase =
      input.shouldSpill && input.spill
        ? applySpillStage({
            content: scrubbedContent,
            ...(scrubbedRawOutput !== undefined ? { rawOutput: scrubbedRawOutput } : {}),
            shouldSpill: true,
            spill: input.spill
          })
        : scrubbedContent

    const shouldSpillModel =
      Boolean(input.shouldSpill && input.spill) &&
      (input.modelContentOverride === undefined ||
        scrubbedModelSource.length >= scrubbedContent.length)
    const spilledModelBase =
      shouldSpillModel && input.spill
        ? applySpillStage({
            content: scrubbedModelSource,
            ...(input.modelContentOverride === undefined && scrubbedRawOutput !== undefined
              ? { rawOutput: scrubbedRawOutput }
              : {}),
            shouldSpill: true,
            spill: input.spill
          })
        : scrubbedModelSource

    const notesSuffix =
      input.contextNotes && input.contextNotes.length > 0
        ? `\n\n${input.contextNotes.map((n) => scrubText(n)).join("\n")}`
        : ""
    const feedbackSuffix = input.feedbackNote ? `\n\n${scrubText(input.feedbackNote)}` : ""
    const modelContent = `${spilledModelBase}${notesSuffix}${feedbackSuffix}`

    // Single-point pre-model scrubbing invariant (#14921): failed/errored tools emit the exact
    // same scrubbed error string to both UI and LLM history so Turn N+1 history reconstruction
    // never diverges on signed/preserved-thinking prefixes.
    const uiContent = !input.ok ? modelContent : (scrubbedRawOutput ?? spilledUiBase)

    return {
      modelContent,
      uiContent,
      scrubbedPreview
    }
  }

  return ToolPipeline.of({
    repairCallArguments,
    repairTargetArguments,
    runStages,
    applySpillStage,
    normalizeUnifiedToolOutcome
  })
})

export const ToolPipelineLayer = Layer.effect(ToolPipeline, makeToolPipeline())

export const ToolPipelineNode = makeLocationNode({
  service: ToolPipeline,
  layer: ToolPipelineLayer,
  deps: [SessionEventBusNode]
})
