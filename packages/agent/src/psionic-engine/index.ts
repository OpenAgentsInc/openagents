/**
 * `PsionicEngine` Effect v4 `Context.Service` + `LayerNode` core (`Wave 2A` / `#14800`).
 *
 * Pure local core (`0` cloud, WorkOS, Fireworks, SubQ, Convex, or OTLP imports).
 * Optional hosted/telemetry/remote capabilities plug in via `LayerNode.replace(...)` on
 * `InferenceProviderRegistryNode`, `TelemetrySinkNode`, and `RemoteBridgeSinkNode`.
 */
import { LayerNode, makeLocationNode } from "@openagentsinc/shared/effect"
import * as Layer from "effect/Layer"
import {
  makeSkillsRegistryLayer,
  SkillsRegistryService,
  type SkillsRegistryServiceShape
} from "../skills/watcher.ts"
import {
  makeSessionEventBusConfigLayer,
  SessionEventBus,
  SessionEventBusConfig,
  SessionEventBusConfigNode,
  SessionEventBusNode,
  type PublishSessionEventInput,
  type SessionBusEnvelope,
  type SessionBusEventKind,
  type SessionEventBusConfigShape,
  type SessionEventBusShape,
  type SessionRuntimeState,
  type SessionRuntimeStatus
} from "./SessionEventBus.ts"
import {
  InferenceProviderRegistry,
  InferenceProviderRegistryNode,
  InferenceProviderRegistryNoopLayer,
  makeCancel,
  RemoteBridgeSink,
  RemoteBridgeSinkNode,
  RemoteBridgeSinkNoopLayer,
  SessionRunner,
  SessionRunnerLayer,
  SessionRunnerNode,
  TelemetrySink,
  TelemetrySinkNode,
  TelemetrySinkNoopLayer,
  type ActiveSessionTurnSlot,
  type CooperativeCancel,
  type EngineInferenceStreamRequest,
  type EnginePrefixPrewarmRequest,
  type EngineRoundUsageTelemetry,
  type EngineTelemetryMetric,
  type InferenceProviderRegistryShape,
  type QueuedSessionPrompt,
  type RemoteBridgeSinkShape,
  type SessionInterruptReason,
  type SessionRunnerShape,
  type TelemetrySinkShape
} from "./SessionRunner.ts"
import {
  ToolPipeline,
  ToolPipelineLayer,
  ToolPipelineNode,
  type PreparedToolCallRepair,
  type RepairableEngineToolDescriptor,
  type RunToolPipelineStagesInput,
  type SpillStageInput,
  type ToolPipelineShape
} from "./ToolPipeline.ts"
import {
  ENGINE_CALL_DYNAMIC_TOOL_NAME,
  ENGINE_GET_DYNAMIC_TOOLS_NAME,
  LOCAL_PQ4A_STATIC_CORE_TOOL_NAMES,
  sortToolsDeterministicallyByName,
  TurnContextBuilder,
  TurnContextBuilderLayer,
  TurnContextBuilderNode,
  unwrapEffectiveToolTarget,
  type EngineSummarizableTool,
  type EngineToolCallLike,
  type PrepareTurnContextInput,
  type ResolvedEffectiveToolTarget,
  type TurnContextBuilderShape
} from "./TurnContextBuilder.ts"
import {
  COOPERATIVE_STOP_TIMEOUT,
  TurnStepExecutor,
  TurnStepExecutorLayer,
  TurnStepExecutorNode,
  type DrainRoundToolsInput,
  type RoundExecutorLike,
  type RunSerializedTurnStreamInput,
  type SupervisedRoundToolRunner,
  type TurnStepExecutorShape
} from "./TurnStepExecutor.ts"

export * from "./errors.ts"
export {
  COOPERATIVE_STOP_TIMEOUT,
  ENGINE_CALL_DYNAMIC_TOOL_NAME,
  ENGINE_GET_DYNAMIC_TOOLS_NAME,
  InferenceProviderRegistry,
  InferenceProviderRegistryNode,
  InferenceProviderRegistryNoopLayer,
  LOCAL_PQ4A_STATIC_CORE_TOOL_NAMES,
  makeCancel,
  makeSessionEventBusConfigLayer,
  RemoteBridgeSink,
  RemoteBridgeSinkNode,
  RemoteBridgeSinkNoopLayer,
  SessionEventBus,
  SessionEventBusConfig,
  SessionEventBusConfigNode,
  SessionEventBusNode,
  SessionRunner,
  SessionRunnerLayer,
  SessionRunnerNode,
  sortToolsDeterministicallyByName,
  TelemetrySink,
  TelemetrySinkNode,
  TelemetrySinkNoopLayer,
  ToolPipeline,
  ToolPipelineLayer,
  ToolPipelineNode,
  TurnContextBuilder,
  TurnContextBuilderLayer,
  TurnContextBuilderNode,
  TurnStepExecutor,
  TurnStepExecutorLayer,
  TurnStepExecutorNode,
  unwrapEffectiveToolTarget,
  type ActiveSessionTurnSlot,
  type CooperativeCancel,
  type DrainRoundToolsInput,
  type EngineInferenceStreamRequest,
  type EnginePrefixPrewarmRequest,
  type EngineRoundUsageTelemetry,
  type EngineSummarizableTool,
  type EngineTelemetryMetric,
  type EngineToolCallLike,
  type InferenceProviderRegistryShape,
  type PreparedToolCallRepair,
  type PrepareTurnContextInput,
  type PublishSessionEventInput,
  type QueuedSessionPrompt,
  type RemoteBridgeSinkShape,
  type RepairableEngineToolDescriptor,
  type ResolvedEffectiveToolTarget,
  type RoundExecutorLike,
  type RunSerializedTurnStreamInput,
  type RunToolPipelineStagesInput,
  type SessionBusEnvelope,
  type SessionBusEventKind,
  type SessionEventBusConfigShape,
  type SessionEventBusShape,
  type SessionInterruptReason,
  type SessionRunnerShape,
  type SessionRuntimeState,
  type SessionRuntimeStatus,
  type SpillStageInput,
  type SupervisedRoundToolRunner,
  type TelemetrySinkShape,
  type ToolPipelineShape,
  type TurnContextBuilderShape,
  type TurnStepExecutorShape
}

export const SkillsRegistryNode = makeLocationNode({
  service: SkillsRegistryService,
  layer: makeSkillsRegistryLayer({ autoWatchOnList: false }),
  deps: []
})

export {
  makeSkillsRegistryLayer,
  SkillsRegistryService,
  type SkillsRegistryServiceShape
}

/**
 * Full `LayerNode` graph exposing core `PsionicEngine` services, `SkillsRegistryService`,
 * and pure DI extension sinks.
 */
export const PsionicEngineGraph = LayerNode.group([
  SessionEventBusNode,
  SessionRunnerNode,
  TurnContextBuilderNode,
  ToolPipelineNode,
  TurnStepExecutorNode,
  SkillsRegistryNode,
  InferenceProviderRegistryNode,
  TelemetrySinkNode,
  RemoteBridgeSinkNode
])

export type PsionicEngineServices = LayerNode.Output<typeof PsionicEngineGraph>

export interface CompilePsionicEngineOptions {
  readonly sessionId: string
  readonly inferenceProvider?: InferenceProviderRegistryShape | undefined
  readonly telemetrySink?: TelemetrySinkShape | undefined
  readonly remoteBridgeSink?: RemoteBridgeSinkShape | undefined
  readonly skillsRegistry?: SkillsRegistryServiceShape | undefined
  readonly replacements?: LayerNode.Replacements | undefined
}

/**
 * Compile a per-session `PsionicEngine` `Layer` via `LayerNode.compile(...)` with optional
 * surgical `.replace(...)` overrides for inference, telemetry, skills, and remote bridge sinks.
 */
export function compilePsionicEngineLayer(
  options: CompilePsionicEngineOptions
): Layer.Layer<PsionicEngineServices> {
  const replacements: Array<LayerNode.Replacement> = [
    SessionEventBusConfigNode.replace(makeSessionEventBusConfigLayer(options.sessionId))
  ]
  if (options.inferenceProvider) {
    replacements.push(
      InferenceProviderRegistryNode.replace(
        Layer.succeed(
          InferenceProviderRegistry,
          InferenceProviderRegistry.of(options.inferenceProvider)
        )
      )
    )
  }
  if (options.telemetrySink) {
    replacements.push(
      TelemetrySinkNode.replace(
        Layer.succeed(TelemetrySink, TelemetrySink.of(options.telemetrySink))
      )
    )
  }
  if (options.remoteBridgeSink) {
    replacements.push(
      RemoteBridgeSinkNode.replace(
        Layer.succeed(RemoteBridgeSink, RemoteBridgeSink.of(options.remoteBridgeSink))
      )
    )
  }
  if (options.skillsRegistry) {
    replacements.push(
      SkillsRegistryNode.replace(
        Layer.succeed(SkillsRegistryService, SkillsRegistryService.of(options.skillsRegistry))
      )
    )
  }
  if (options.replacements && options.replacements.length > 0) {
    replacements.push(...options.replacements)
  }
  return LayerNode.compile(PsionicEngineGraph, { replacements })
}
