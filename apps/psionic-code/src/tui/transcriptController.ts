/**
 * Transcript stream management, `TurnPart[]` `SubscriptionRef` turn projection,
 * `Ctrl+O` verbose toggling, scrollback virtualization, and `Rewind` rebuild helpers facade.
 *
 * Decomposed into topical modules under `./transcript/`:
 * - `toolStreamAndSegments.ts` — `ChatAppToolStreamManager`, `planStaticTurnSegments`, `reconstructTurnsFromChatHistory`, types
 * - `staticTurnBuilder.ts` — `buildStaticTurnBoxImpl`, compaction divider, line estimator
 * - `controller.ts` — `createTranscriptController`
 */
export {
  restoredToolCallToRenderInput,
  ChatAppToolStreamManager,
  planStaticTurnSegments,
  reconstructTurnsFromChatHistory,
  type FocusableTranscriptBlockDescriptor,
  type ChatAppToolStreamManagerOptions,
  type StaticTurnPreToolStep,
  type StaticTurnSnapshot,
  type PlannedStaticTurnSegment,
  type ReconstructedHistoryTurn,
  type TranscriptControllerDeps,
  type LiveTurnBlockHandle,
  type TranscriptController
} from "./transcript/toolStreamAndSegments.ts"

export { createTranscriptController } from "./transcript/controller.ts"
