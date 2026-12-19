/**
 * Re-exports the canonical Effect v4 `TurnSnapshotStore` & `TurnSnapshotsService`
 * from `@openagentsinc/agent/psionic-engine` (`#14899` Slice 1), defaulted to `ChatMessage`.
 */
import {
  DEFAULT_MAX_SNAPSHOT_BLOB_BYTES,
  DEFAULT_MAX_SNAPSHOT_STORE_BYTES,
  DEFAULT_MAX_TURN_SNAPSHOTS,
  PSIONIC_TURN_SNAPSHOTS_SCHEMA,
  REWIND_USAGE,
  TurnSnapshotStore as EngineTurnSnapshotStore,
  TurnSnapshotsDefaultLayer,
  TurnSnapshotsNode,
  TurnSnapshotsService,
  formatTurnDiffStatsSummary,
  makeTurnSnapshotsLayer,
  normalizeProtocolRewindMode,
  parseRewindArgs,
  resolveDefaultSessionsDir,
  resolveTurnSnapshotsDir,
  type FileDiffStat,
  type FileDiffStatStatus,
  type FilePreEditSnapshot,
  type ParsedRewindCommand,
  type PendingPreEditSnapshot,
  type RewindMode,
  type RewindSelector,
  type TurnDiffStats,
  type TurnRewindResult as EngineTurnRewindResult,
  type TurnSnapshotStoreOptions,
  type TurnSnapshotSummary
} from "@openagentsinc/agent/psionic-engine/index.ts"
import type { ChatMessage } from "./provider.ts"

export type TurnRewindResult<TMessage = ChatMessage> = EngineTurnRewindResult<TMessage>

export class TurnSnapshotStore<TMessage = ChatMessage> extends EngineTurnSnapshotStore<TMessage> {}

export {
  DEFAULT_MAX_SNAPSHOT_BLOB_BYTES,
  DEFAULT_MAX_SNAPSHOT_STORE_BYTES,
  DEFAULT_MAX_TURN_SNAPSHOTS,
  PSIONIC_TURN_SNAPSHOTS_SCHEMA,
  REWIND_USAGE,
  TurnSnapshotsDefaultLayer,
  TurnSnapshotsNode,
  TurnSnapshotsService,
  formatTurnDiffStatsSummary,
  makeTurnSnapshotsLayer,
  normalizeProtocolRewindMode,
  parseRewindArgs,
  resolveDefaultSessionsDir,
  resolveTurnSnapshotsDir,
  type FileDiffStat,
  type FileDiffStatStatus,
  type FilePreEditSnapshot,
  type ParsedRewindCommand,
  type PendingPreEditSnapshot,
  type RewindMode,
  type RewindSelector,
  type TurnDiffStats,
  type TurnSnapshotStoreOptions,
  type TurnSnapshotSummary
}
