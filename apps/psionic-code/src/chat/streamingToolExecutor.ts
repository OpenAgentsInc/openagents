/**
 * Re-exports the canonical Effect v4 `StreamingToolExecutor` & `StreamingToolExecutorService`
 * from `@openagentsinc/agent/psionic-engine` (`#14899` Slice 1), defaulted to `ChatToolCall` & `ChatTurnEvent`.
 */
import {
  DEFAULT_MAX_TOOL_CONCURRENCY,
  StreamingToolExecutor as EngineStreamingToolExecutor,
  StreamingToolExecutorLayer,
  StreamingToolExecutorNode,
  StreamingToolExecutorService,
  makeStreamingToolExecutorService,
  type FinishedToolEntry as EngineFinishedToolEntry,
  type StreamingToolExecutionInput as EngineStreamingToolExecutionInput,
  type StreamingToolExecutionOutcome as EngineStreamingToolExecutionOutcome,
  type StreamingToolExecutorOptions as EngineStreamingToolExecutorOptions,
  type StreamingToolExecutorServiceShape,
  type StreamingToolMetadata,
  type StreamingToolProgressPayload,
  type StreamingToolStatus,
  type SupervisedEffectPromiseRunner
} from "@openagentsinc/agent/psionic-engine/index.ts"
import type { ChatToolCall, ChatTurnEvent } from "./provider.ts"

export const MAX_TOOL_CONCURRENCY = DEFAULT_MAX_TOOL_CONCURRENCY

export type StreamingToolExecutionInput<
  TCall extends ChatToolCall = ChatToolCall,
  TEvent = ChatTurnEvent
> = EngineStreamingToolExecutionInput<TCall, TEvent>

export type StreamingToolExecutionOutcome<
  TResult,
  TEvent = ChatTurnEvent
> = EngineStreamingToolExecutionOutcome<TResult, TEvent>

export type FinishedToolEntry<
  TResult,
  TCall extends ChatToolCall = ChatToolCall,
  TEvent = ChatTurnEvent
> = EngineFinishedToolEntry<TResult, TCall, TEvent>

export type StreamingToolExecutorOptions<
  TResult,
  TCall extends ChatToolCall = ChatToolCall,
  TEvent = ChatTurnEvent
> = EngineStreamingToolExecutorOptions<TResult, TCall, TEvent>

export class StreamingToolExecutor<
  TResult,
  TCall extends ChatToolCall = ChatToolCall,
  TEvent = ChatTurnEvent
> extends EngineStreamingToolExecutor<TResult, TCall, TEvent> {}

export {
  DEFAULT_MAX_TOOL_CONCURRENCY,
  StreamingToolExecutorLayer,
  StreamingToolExecutorNode,
  StreamingToolExecutorService,
  makeStreamingToolExecutorService,
  type StreamingToolExecutorServiceShape,
  type StreamingToolMetadata,
  type StreamingToolProgressPayload,
  type StreamingToolStatus,
  type SupervisedEffectPromiseRunner
}
