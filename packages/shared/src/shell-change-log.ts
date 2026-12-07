/**
 * Bounded `ShellChangeLog` & Subagent-Churn Isolation (`#14418`, Wave T3-N3).
 *
 * Mirrors the `#authority` laws in `runtime/agent/environment/remote-reliability.coax`
 * (`rr_shell_*`) and T3 Code's `ShellChangeLog.ts` (`#48467`):
 *   - Retains the most recently changed `RR_SHELL_MAX_CHANGES` (`50`) aggregates in sequence order.
 *   - Tracks contiguous commit coverage (`coveredAfterSeq` .. `headSeq`) across sequence gaps,
 *     out-of-order commits, and LRU evictions.
 *   - Suppresses internal child-subagent token/stdout churn unless `treeState` transitions
 *     (`needs_input > failed > working > idle > done`).
 *   - Deduplicates per-thread updates while preserving `acknowledgedSequence`, `subagentSequence`,
 *     `subagentCreatedSequence`, and `treeState`.
 *   - Falls back deterministically to a trimmed shell snapshot keeping all open/attention rows
 *     plus the `25` newest settled rows (`RR_SHELL_TRIMMED_SETTLED_MAX`).
 */

export const RR_SHELL_MAX_CHANGES = 50
export const RR_SHELL_TRIMMED_SETTLED_MAX = 25

export const RR_TREE_DONE = 0
export const RR_TREE_IDLE = 1
export const RR_TREE_WORKING = 2
export const RR_TREE_FAILED = 3
export const RR_TREE_NEEDS_INPUT = 4

export const RR_SYNC_INCREMENTAL = 2
export const RR_SYNC_SNAPSHOT = 3

export type ShellTreeState = "done" | "idle" | "working" | "failed" | "needs_input"

const TREE_STATE_TO_CODE: Readonly<Record<ShellTreeState, number>> = {
  done: RR_TREE_DONE,
  idle: RR_TREE_IDLE,
  working: RR_TREE_WORKING,
  failed: RR_TREE_FAILED,
  needs_input: RR_TREE_NEEDS_INPUT
}

const CODE_TO_TREE_STATE: ReadonlyArray<ShellTreeState> = [
  "done",
  "idle",
  "working",
  "failed",
  "needs_input"
]

export const shellTreeStateCode = (state: ShellTreeState): number =>
  TREE_STATE_TO_CODE[state] ?? RR_TREE_DONE

export const shellTreeStateFromCode = (code: number): ShellTreeState => {
  const clamped = Math.max(RR_TREE_DONE, Math.min(RR_TREE_NEEDS_INPUT, Math.trunc(code)))
  return CODE_TO_TREE_STATE[clamped] ?? "done"
}

/**
 * Priority lattice join (`rr_shell_merge_tree_state`):
 * `needs_input (4) > failed (3) > working (2) > idle (1) > done (0)`.
 */
export const mergeShellTreeState = (a: ShellTreeState, b: ShellTreeState): ShellTreeState =>
  shellTreeStateCode(a) >= shellTreeStateCode(b) ? a : b

/**
 * Suppresses internal subagent token/stdout deltas unless `nextTreeState !== prevTreeState`
 * (`rr_shell_should_emit_subagent_event`).
 */
export const shouldEmitSubagentShellEvent = (opts: {
  readonly isSubagentTranscriptDelta: boolean
  readonly prevTreeState: ShellTreeState
  readonly nextTreeState: ShellTreeState
}): boolean => {
  if (!opts.isSubagentTranscriptDelta) return true
  return shellTreeStateCode(opts.nextTreeState) !== shellTreeStateCode(opts.prevTreeState)
}

/**
 * Advances `coveredAfterSeq` across initial commit, contiguous sequences, gaps, duplicates,
 * and LRU evictions (`rr_shell_advance_covered_after`).
 */
export const advanceShellCoveredAfter = (opts: {
  readonly prevHead: number
  readonly prevCoveredAfter: number
  readonly nextSeq: number
  readonly evictedSeq?: number | undefined
}): number => {
  let cov = opts.prevCoveredAfter
  if (opts.prevHead < 0) {
    cov = opts.nextSeq - 1
  } else if (opts.nextSeq !== opts.prevHead + 1) {
    const gapFloor = opts.nextSeq - 1 > opts.prevHead ? opts.nextSeq - 1 : opts.prevHead
    if (gapFloor > cov) cov = gapFloor
  }
  if (opts.evictedSeq !== undefined && opts.evictedSeq > cov) {
    cov = opts.evictedSeq
  }
  return cov
}

/**
 * Plans bounded `ShellChangeLog` cursor catch-up (`rr_shell_plan_catchup`).
 */
export const planShellCatchup = (opts: {
  readonly cursorSeq: number
  readonly coveredAfterSeq: number
  readonly headSeq: number
  readonly changedCount: number
  readonly maxChanges?: number | undefined
}): "incremental" | "snapshot" => {
  const maxChanges = opts.maxChanges ?? RR_SHELL_MAX_CHANGES
  if (
    !Number.isInteger(opts.cursorSeq) ||
    opts.cursorSeq < 0 ||
    opts.cursorSeq < opts.coveredAfterSeq ||
    opts.cursorSeq > opts.headSeq
  ) {
    return "snapshot"
  }
  if (
    !Number.isInteger(opts.changedCount) ||
    opts.changedCount < 0 ||
    opts.changedCount > maxChanges
  ) {
    return "snapshot"
  }
  return "incremental"
}

export interface ShellProjectChange {
  readonly aggregateKind: "project"
  readonly aggregateId: string
  readonly type: string
  readonly sequence: number
}

export interface ShellThreadChange {
  readonly aggregateKind: "thread"
  readonly threadId: string
  readonly sequence: number
  readonly treeState: ShellTreeState
  /** Last sequence a non-transcript shell update touched on a subagent/parent row; 0 when none. */
  readonly subagentSequence: number
  /** Last sequence that acknowledged a client command; 0 when none. */
  readonly acknowledgedSequence: number
  /** Sequence of `thread.created` for a subagent lineage; 0 when not seen. */
  readonly subagentCreatedSequence: number
}

export type ShellChange = ShellProjectChange | ShellThreadChange

export interface ShellChanges {
  readonly throughSequence: number
  readonly changes: ReadonlyArray<ShellChange>
}

export type ShellInputEvent =
  | {
      readonly aggregateKind: "project"
      readonly aggregateId: string
      readonly type: string
      readonly sequence: number
    }
  | {
      readonly aggregateKind?: "thread" | undefined
      readonly threadId: string
      readonly sequence: number
      readonly type?: string | undefined
      readonly treeState?: ShellTreeState | undefined
      readonly prevTreeState?: ShellTreeState | undefined
      readonly isSubagentTranscriptDelta?: boolean | undefined
      readonly acknowledgesCommand?: boolean | undefined
      readonly isSubagentCreated?: boolean | undefined
    }

export interface ShellSnapshotRow {
  readonly threadId: string
  readonly title: string
  readonly updatedAtMs: number
  readonly treeState: ShellTreeState
  readonly settledAtMs?: number | null | undefined
  readonly settled?: boolean | undefined
  readonly isOpen?: boolean | undefined
  readonly unread?: boolean | undefined
  readonly pinned?: boolean | undefined
  readonly archived?: boolean | undefined
  readonly projectId?: string | undefined
  readonly branchName?: string | undefined
  readonly lastSequence?: number | undefined
  readonly acknowledgedSequence?: number | undefined
}

export interface TrimmedShellSnapshot {
  readonly throughSequence: number
  readonly rows: ReadonlyArray<ShellSnapshotRow>
  readonly openRowCount: number
  readonly settledRowCount: number
  readonly olderSettledOmittedCount: number
}

export type ShellSyncPayload =
  | {
      readonly mode: "incremental"
      readonly throughSequence: number
      readonly changes: ReadonlyArray<ShellChange>
      readonly rows: ReadonlyArray<ShellSnapshotRow>
    }
  | {
      readonly mode: "snapshot"
      readonly throughSequence: number
      readonly snapshot: TrimmedShellSnapshot
    }

export const isOpenOrAttentionShellRow = (row: ShellSnapshotRow): boolean => {
  if (row.archived === true) return false
  if (
    row.treeState === "needs_input" ||
    row.treeState === "failed" ||
    row.treeState === "working"
  ) {
    return true
  }
  if (row.unread === true || row.pinned === true || row.isOpen === true) {
    return true
  }
  const hasSettledMarker =
    row.settled === true ||
    (typeof row.settledAtMs === "number" && Number.isFinite(row.settledAtMs) && row.settledAtMs > 0)
  if (hasSettledMarker) return false
  return row.treeState === "idle"
}

const compareShellRows = (a: ShellSnapshotRow, b: ShellSnapshotRow): number => {
  const aPinned = a.pinned === true ? 1 : 0
  const bPinned = b.pinned === true ? 1 : 0
  if (aPinned !== bPinned) return bPinned - aPinned
  const aRank = shellTreeStateCode(a.treeState)
  const bRank = shellTreeStateCode(b.treeState)
  if (aRank !== bRank && (aRank >= RR_TREE_WORKING || bRank >= RR_TREE_WORKING)) {
    return bRank - aRank
  }
  if (a.updatedAtMs !== b.updatedAtMs) return b.updatedAtMs - a.updatedAtMs
  return a.threadId.localeCompare(b.threadId)
}

/**
 * Deterministically builds a trimmed shell snapshot keeping ALL open/attention rows
 * plus the `maxSettled` (`25` default) newest settled rows.
 */
export const buildTrimmedShellSnapshot = (
  allRows: ReadonlyArray<ShellSnapshotRow>,
  opts?: {
    readonly throughSequence?: number | undefined
    readonly maxSettled?: number | undefined
    readonly includeArchived?: boolean | undefined
  }
): TrimmedShellSnapshot => {
  const maxSettled = Math.max(0, Math.trunc(opts?.maxSettled ?? RR_SHELL_TRIMMED_SETTLED_MAX))
  const includeArchived = opts?.includeArchived === true

  const openRows: Array<ShellSnapshotRow> = []
  const settledRows: Array<ShellSnapshotRow> = []

  for (const row of allRows) {
    if (!includeArchived && row.archived === true) continue
    if (isOpenOrAttentionShellRow(row)) {
      openRows.push(row)
    } else {
      settledRows.push(row)
    }
  }

  openRows.sort(compareShellRows)
  settledRows.sort((a, b) => {
    if (a.updatedAtMs !== b.updatedAtMs) return b.updatedAtMs - a.updatedAtMs
    return a.threadId.localeCompare(b.threadId)
  })

  const keptSettled = settledRows.slice(0, maxSettled)
  const olderSettledOmittedCount = Math.max(0, settledRows.length - keptSettled.length)

  return {
    throughSequence: opts?.throughSequence ?? 0,
    rows: [...openRows, ...keptSettled],
    openRowCount: openRows.length,
    settledRowCount: keptSettled.length,
    olderSettledOmittedCount
  }
}

export interface ShellChangeLog {
  readonly maxChanges: number
  readonly record: (events: ReadonlyArray<ShellInputEvent>) => void
  readonly changesAfter: (afterSequence: number) => ShellChanges | undefined
  readonly syncFromCursor: (
    cursorSequence: number,
    allRows: ReadonlyArray<ShellSnapshotRow>,
    opts?: { readonly maxSettled?: number | undefined; readonly includeArchived?: boolean | undefined }
  ) => ShellSyncPayload
  readonly stats: () => {
    readonly headSequence: number | undefined
    readonly coveredAfterSequence: number
    readonly trackedCount: number
    readonly suppressedSubagentDeltas: number
  }
}

/**
 * Creates an in-memory bounded `ShellChangeLog` (`maxChanges = 50` default).
 */
export const makeShellChangeLog = (maxChanges = RR_SHELL_MAX_CHANGES): ShellChangeLog => {
  const effectiveMax = Math.max(1, Math.trunc(maxChanges))
  const changes = new Map<string, ShellChange>()
  const knownThreadTreeState = new Map<string, ShellTreeState>()
  let head: number | undefined = undefined
  let coveredAfter = Number.POSITIVE_INFINITY
  let suppressedSubagentDeltas = 0

  const record = (events: ReadonlyArray<ShellInputEvent>): void => {
    for (const stored of events) {
      const prevHead = head ?? -1
      if (head === undefined) {
        coveredAfter = advanceShellCoveredAfter({
          prevHead: -1,
          prevCoveredAfter: 0,
          nextSeq: stored.sequence
        })
      } else if (stored.sequence !== head + 1) {
        coveredAfter = advanceShellCoveredAfter({
          prevHead,
          prevCoveredAfter: coveredAfter,
          nextSeq: stored.sequence
        })
        if (stored.sequence <= head) continue
      }
      head = stored.sequence

      if (stored.aggregateKind === "project") {
        const key = `project:${stored.aggregateId}`
        changes.delete(key)
        changes.set(key, {
          aggregateKind: "project",
          aggregateId: stored.aggregateId,
          type: stored.type,
          sequence: stored.sequence
        })
      } else {
        const key = `thread:${stored.threadId}`
        const existing = changes.get(key)
        const previousThread =
          existing && existing.aggregateKind === "thread" ? existing : undefined
        const prevTreeState =
          stored.prevTreeState ??
          previousThread?.treeState ??
          knownThreadTreeState.get(stored.threadId) ??
          "idle"
        const nextTreeState = stored.treeState ?? prevTreeState
        const isTranscriptDelta = stored.isSubagentTranscriptDelta === true

        if (
          !shouldEmitSubagentShellEvent({
            isSubagentTranscriptDelta: isTranscriptDelta,
            prevTreeState,
            nextTreeState
          }) &&
          !stored.acknowledgesCommand &&
          !stored.isSubagentCreated
        ) {
          knownThreadTreeState.set(stored.threadId, nextTreeState)
          suppressedSubagentDeltas += 1
          continue
        }

        knownThreadTreeState.set(stored.threadId, nextTreeState)
        changes.delete(key)
        changes.set(key, {
          aggregateKind: "thread",
          threadId: stored.threadId,
          sequence: stored.sequence,
          treeState: nextTreeState,
          subagentSequence: isTranscriptDelta
            ? nextTreeState !== prevTreeState
              ? stored.sequence
              : (previousThread?.subagentSequence ?? 0)
            : stored.sequence,
          acknowledgedSequence: stored.acknowledgesCommand
            ? stored.sequence
            : (previousThread?.acknowledgedSequence ?? 0),
          subagentCreatedSequence: stored.isSubagentCreated
            ? stored.sequence
            : (previousThread?.subagentCreatedSequence ?? 0)
        })
      }

      if (changes.size > effectiveMax) {
        const oldestEntry = changes.entries().next().value
        if (oldestEntry !== undefined) {
          const [oldestKey, oldest] = oldestEntry
          changes.delete(oldestKey)
          coveredAfter = Math.max(coveredAfter, oldest.sequence)
        }
      }
    }
  }

  const changesAfter = (afterSequence: number): ShellChanges | undefined => {
    if (
      head === undefined ||
      !Number.isInteger(afterSequence) ||
      afterSequence < 0 ||
      afterSequence < coveredAfter ||
      afterSequence > head
    ) {
      return undefined
    }
    const after: Array<ShellChange> = []
    for (const change of changes.values()) {
      if (change.sequence > afterSequence) {
        after.push(change)
      }
    }
    const decision = planShellCatchup({
      cursorSeq: afterSequence,
      coveredAfterSeq: coveredAfter,
      headSeq: head,
      changedCount: after.length,
      maxChanges: effectiveMax
    })
    if (decision !== "incremental") return undefined
    return {
      throughSequence: head,
      changes: after
    }
  }

  const syncFromCursor = (
    cursorSequence: number,
    allRows: ReadonlyArray<ShellSnapshotRow>,
    opts?: { readonly maxSettled?: number | undefined; readonly includeArchived?: boolean | undefined }
  ): ShellSyncPayload => {
    const delta = changesAfter(cursorSequence)
    if (delta !== undefined) {
      const byThreadId = new Map<string, ShellSnapshotRow>()
      for (const row of allRows) byThreadId.set(row.threadId, row)
      const changedRows: Array<ShellSnapshotRow> = []
      for (const change of delta.changes) {
        if (change.aggregateKind === "thread") {
          const row = byThreadId.get(change.threadId)
          if (row) {
            changedRows.push({
              ...row,
              treeState: change.treeState,
              lastSequence: change.sequence,
              ...(change.acknowledgedSequence > 0
                ? { acknowledgedSequence: change.acknowledgedSequence }
                : {})
            })
          }
        }
      }
      return {
        mode: "incremental",
        throughSequence: delta.throughSequence,
        changes: delta.changes,
        rows: changedRows
      }
    }

    return {
      mode: "snapshot",
      throughSequence: head ?? 0,
      snapshot: buildTrimmedShellSnapshot(allRows, {
        throughSequence: head ?? 0,
        maxSettled: opts?.maxSettled,
        includeArchived: opts?.includeArchived
      })
    }
  }

  return {
    maxChanges: effectiveMax,
    record,
    changesAfter,
    syncFromCursor,
    stats: () => ({
      headSequence: head,
      coveredAfterSequence: coveredAfter,
      trackedCount: changes.size,
      suppressedSubagentDeltas
    })
  }
}
