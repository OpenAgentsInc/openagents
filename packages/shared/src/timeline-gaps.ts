/**
 * Ordinal Gap-Aware Detached Timeline Merging (`#14418`, Wave T3-N3).
 *
 * Translates T3 Code's `threadHistoryMerge.ts` (`#48561`, `#49827`) into Effect/TypeScript:
 *   - Supports jumping directly to `aroundOrdinal` / `unreadCursorOrdinal` in a long thread
 *     without fetching `[minOrdinal..aroundOrdinal)` from turn 0.
 *   - Synthesizes explicit `{ kind: "timeline_gap", startOrdinal, endOrdinal, omittedCount }`
 *     markers for any unloaded prefix `[minOrdinal..firstLoaded - 1]` or interior gap between
 *     detached slices (e.g. an unread window `[80..95]` + live tail `[115..120]`).
 *   - Merges subsequent `[Load N earlier turns]` / prefetch pages seamlessly by ordinal with
 *     zero duplicates, shrinking or eliminating gaps as ranges become contiguous.
 *   - Refuses to detach across an unanchored fork boundary (`forkedFromConversationId` without
 *     a known `forkAnchorOrdinal`, or foreign-thread items below an unanchored fork seam).
 */
import { Schema } from "effect"

export const TimelineGapItem = Schema.Struct({
  kind: Schema.Literal("timeline_gap"),
  id: Schema.String,
  startOrdinal: Schema.Number,
  endOrdinal: Schema.Number,
  omittedCount: Schema.Number,
  cursor: Schema.String
})
export type TimelineGapItem = typeof TimelineGapItem.Type

export interface TimelineTurnItem<T = unknown> {
  readonly kind?: "turn" | undefined
  readonly id: string
  readonly ordinal: number
  readonly sourceThreadId?: string | undefined
  readonly payload?: T | undefined
}

export type TimelineSliceEntry<T = unknown> =
  | (TimelineTurnItem<T> & { readonly kind: "turn" })
  | TimelineGapItem

export interface ForkBoundaryDescriptor {
  readonly threadId?: string | undefined
  readonly forkedFromConversationId?: string | null | undefined
  readonly forkAnchorOrdinal?: number | null | undefined
}

export interface DetachedTimelineState<T = unknown> {
  readonly threadId: string
  readonly minOrdinal: number
  readonly headOrdinal: number | null
  readonly items: ReadonlyArray<TimelineTurnItem<T> & { readonly kind: "turn" }>
  readonly gaps: ReadonlyArray<TimelineGapItem>
  readonly entries: ReadonlyArray<TimelineSliceEntry<T>>
}

export interface MergeDetachedTimelineOptions<T = unknown> {
  readonly threadId?: string | undefined
  /** Lowest ordinal in the thread (`0` by default, matching `[0..aroundOrdinal)`). */
  readonly minOrdinal?: number | undefined
  /** Known newest ordinal on the server (e.g. `119`) so trailing gaps after `aroundOrdinal` are tracked too. */
  readonly headOrdinal?: number | undefined
  /** Target jump ordinal (`aroundOrdinal` or `unreadCursorOrdinal`) when opening detached. */
  readonly aroundOrdinal?: number | undefined
  readonly unreadCursorOrdinal?: number | undefined
  /** Fork lineage metadata; refuses detached jumps when a fork boundary is unanchored. */
  readonly forkBoundary?: ForkBoundaryDescriptor | undefined
  /** Set `true` when loading a detached window (`around` / `unreadCursor` / gap fill). Default `true`. */
  readonly detached?: boolean | undefined
  /** Optional rolled-back ordinals or item IDs to exclude during merge. */
  readonly rolledBackItemIds?: ReadonlySet<string> | undefined
  /** Custom merge function when an item ID already exists in `current` (defaults to keeping newer live item). */
  readonly preferExistingLiveItem?: ((existing: TimelineTurnItem<T>, incoming: TimelineTurnItem<T>) => TimelineTurnItem<T>) | undefined
}

export type MergeDetachedTimelineResult<T = unknown> =
  | {
      readonly ok: true
      readonly state: DetachedTimelineState<T>
    }
  | {
      readonly ok: false
      readonly reason: "unanchored_fork_boundary" | "invalid_ordinal"
      readonly message: string
      readonly state: DetachedTimelineState<T>
    }

export const encodeTimelineGapCursor = (startOrdinal: number, endOrdinal: number): string =>
  `gap:${startOrdinal}..${endOrdinal}`

export const decodeTimelineGapCursor = (
  cursor: string
): { readonly startOrdinal: number; readonly endOrdinal: number } | null => {
  const m = /^gap:(\d+)\.\.(\d+)$/.exec(cursor.trim())
  if (!m?.[1] || !m[2]) return null
  const startOrdinal = Number.parseInt(m[1], 10)
  const endOrdinal = Number.parseInt(m[2], 10)
  if (!Number.isSafeInteger(startOrdinal) || !Number.isSafeInteger(endOrdinal) || endOrdinal < startOrdinal) {
    return null
  }
  return { startOrdinal, endOrdinal }
}

export const makeTimelineGapItem = (startOrdinal: number, endOrdinal: number): TimelineGapItem => ({
  kind: "timeline_gap",
  id: `timeline-gap-${startOrdinal}-${endOrdinal}`,
  startOrdinal,
  endOrdinal,
  omittedCount: endOrdinal - startOrdinal + 1,
  cursor: encodeTimelineGapCursor(startOrdinal, endOrdinal)
})

export const emptyDetachedTimeline = <T = unknown>(opts?: {
  readonly threadId?: string | undefined
  readonly minOrdinal?: number | undefined
}): DetachedTimelineState<T> => ({
  threadId: opts?.threadId ?? "default",
  minOrdinal: opts?.minOrdinal ?? 0,
  headOrdinal: null,
  items: [],
  gaps: [],
  entries: []
})

const hasUnanchoredForkBoundary = <T>(
  threadId: string,
  minOrdinal: number,
  currentItems: ReadonlyArray<TimelineTurnItem<T>>,
  incomingPage: ReadonlyArray<TimelineTurnItem<T>>,
  opts?: MergeDetachedTimelineOptions<T>
): { readonly blocked: boolean; readonly message: string } => {
  const fb = opts?.forkBoundary
  const isDetachedJump =
    opts?.detached !== false &&
    (opts?.aroundOrdinal !== undefined ||
      opts?.unreadCursorOrdinal !== undefined ||
      (currentItems.length === 0 &&
        incomingPage.length > 0 &&
        Math.min(...incomingPage.map((i) => i.ordinal)) > minOrdinal))

  if (fb?.forkedFromConversationId && fb.forkedFromConversationId.trim().length > 0) {
    const anchor = fb.forkAnchorOrdinal
    if (anchor === undefined || anchor === null || !Number.isInteger(anchor) || anchor < minOrdinal) {
      if (isDetachedJump) {
        return {
          blocked: true,
          message: `Cannot open detached timeline slice on forked thread ${threadId} without an anchored forkAnchorOrdinal.`
        }
      }
    } else if (isDetachedJump) {
      // Even with an anchor, if incoming items come from the parent thread at ordinals > anchor
      // or cross threads inconsistently without local re-indexing, refuse detached placement.
      const targetJump = opts?.aroundOrdinal ?? opts?.unreadCursorOrdinal
      if (targetJump !== undefined && targetJump <= anchor) {
        const hasUnanchoredForeignRow = incomingPage.some(
          (row) =>
            row.sourceThreadId !== undefined &&
            row.sourceThreadId !== threadId &&
            row.sourceThreadId !== fb.forkedFromConversationId
        )
        if (hasUnanchoredForeignRow) {
          return {
            blocked: true,
            message: `Detached page crosses foreign sourceThreadId boundary on forked thread ${threadId}.`
          }
        }
      }
    }
  }

  // Also refuse detached jump if page rows carry a foreign `sourceThreadId` with no fork metadata at all.
  if (
    isDetachedJump &&
    (!fb || !fb.forkedFromConversationId) &&
    incomingPage.some((r) => r.sourceThreadId !== undefined && r.sourceThreadId !== threadId)
  ) {
    return {
      blocked: true,
      message: `Cannot place foreign-thread items by ordinal without an anchored fork boundary on thread ${threadId}.`
    }
  }

  return { blocked: false, message: "" }
}

const buildEntriesAndGaps = <T>(
  sortedItems: ReadonlyArray<TimelineTurnItem<T> & { readonly kind: "turn" }>,
  minOrdinal: number,
  headOrdinal: number | null
): {
  readonly gaps: ReadonlyArray<TimelineGapItem>
  readonly entries: ReadonlyArray<TimelineSliceEntry<T>>
} => {
  const gaps: Array<TimelineGapItem> = []
  const entries: Array<TimelineSliceEntry<T>> = []

  if (sortedItems.length === 0) {
    if (headOrdinal !== null && headOrdinal >= minOrdinal) {
      const fullGap = makeTimelineGapItem(minOrdinal, headOrdinal)
      gaps.push(fullGap)
      entries.push(fullGap)
    }
    return { gaps, entries }
  }

  const first = sortedItems[0]!
  if (first.ordinal > minOrdinal) {
    const leadingGap = makeTimelineGapItem(minOrdinal, first.ordinal - 1)
    gaps.push(leadingGap)
    entries.push(leadingGap)
  }

  for (let i = 0; i < sortedItems.length; i += 1) {
    const item = sortedItems[i]!
    if (i > 0) {
      const prev = sortedItems[i - 1]!
      if (item.ordinal > prev.ordinal + 1) {
        const midGap = makeTimelineGapItem(prev.ordinal + 1, item.ordinal - 1)
        gaps.push(midGap)
        entries.push(midGap)
      }
    }
    entries.push(item)
  }

  const last = sortedItems[sortedItems.length - 1]!
  if (headOrdinal !== null && headOrdinal > last.ordinal) {
    const trailingGap = makeTimelineGapItem(last.ordinal + 1, headOrdinal)
    gaps.push(trailingGap)
    entries.push(trailingGap)
  }

  return { gaps, entries }
}

/**
 * Merges a detached or contiguous timeline page (`aroundOrdinal`, `unreadCursorOrdinal`,
 * `[Load N earlier turns]` gap fill, or live tail) into `current` by ordinal without duplicates.
 */
export const mergeDetachedTimelinePage = <T = unknown>(
  current: DetachedTimelineState<T> | null | undefined,
  pageItems: ReadonlyArray<TimelineTurnItem<T>>,
  opts?: MergeDetachedTimelineOptions<T>
): MergeDetachedTimelineResult<T> => {
  const baseState =
    current ??
    emptyDetachedTimeline<T>({
      threadId: opts?.threadId,
      minOrdinal: opts?.minOrdinal
    })
  const threadId = opts?.threadId ?? baseState.threadId
  const minOrdinal = opts?.minOrdinal ?? baseState.minOrdinal

  for (const row of pageItems) {
    if (!Number.isInteger(row.ordinal) || row.ordinal < minOrdinal) {
      return {
        ok: false,
        reason: "invalid_ordinal",
        message: `Timeline item "${row.id}" has invalid ordinal ${String(row.ordinal)} (< minOrdinal ${minOrdinal}).`,
        state: baseState
      }
    }
  }

  const forkGuard = hasUnanchoredForkBoundary(
    threadId,
    minOrdinal,
    baseState.items,
    pageItems,
    opts
  )
  if (forkGuard.blocked) {
    return {
      ok: false,
      reason: "unanchored_fork_boundary",
      message: forkGuard.message,
      state: baseState
    }
  }

  const rolledBack = opts?.rolledBackItemIds
  const byId = new Map<string, TimelineTurnItem<T> & { readonly kind: "turn" }>()
  const byOrdinal = new Map<number, TimelineTurnItem<T> & { readonly kind: "turn" }>()

  for (const existing of baseState.items) {
    if (rolledBack?.has(existing.id)) continue
    byId.set(existing.id, existing)
    byOrdinal.set(existing.ordinal, existing)
  }

  for (const incomingRaw of pageItems) {
    if (rolledBack?.has(incomingRaw.id)) continue
    const normalized: TimelineTurnItem<T> & { readonly kind: "turn" } = {
      ...incomingRaw,
      kind: "turn"
    }
    const priorById = byId.get(normalized.id) ?? byOrdinal.get(normalized.ordinal)
    if (priorById) {
      const chosen = opts?.preferExistingLiveItem
        ? { ...opts.preferExistingLiveItem(priorById, normalized), kind: "turn" as const }
        : priorById
      byId.set(chosen.id, chosen)
      byOrdinal.set(chosen.ordinal, chosen)
    } else {
      byId.set(normalized.id, normalized)
      byOrdinal.set(normalized.ordinal, normalized)
    }
  }

  const mergedItems = Array.from(byOrdinal.values()).sort((a, b) => {
    if (a.ordinal !== b.ordinal) return a.ordinal - b.ordinal
    return a.id.localeCompare(b.id)
  })

  let headOrdinal = baseState.headOrdinal
  if (opts?.headOrdinal !== undefined && Number.isInteger(opts.headOrdinal)) {
    headOrdinal = headOrdinal === null ? opts.headOrdinal : Math.max(headOrdinal, opts.headOrdinal)
  }
  if (mergedItems.length > 0) {
    const maxLoaded = mergedItems[mergedItems.length - 1]!.ordinal
    headOrdinal = headOrdinal === null ? maxLoaded : Math.max(headOrdinal, maxLoaded)
  }

  const { gaps, entries } = buildEntriesAndGaps(mergedItems, minOrdinal, headOrdinal)

  return {
    ok: true,
    state: {
      threadId,
      minOrdinal,
      headOrdinal,
      items: mergedItems,
      gaps,
      entries
    }
  }
}

/**
 * Computes the next bounded `[startOrdinal..endOrdinal]` request range when clicking
 * `[Load N earlier turns]` on a `TimelineGapItem` (loading newest-first toward the seam
 * so scrolling stays anchored).
 */
export const planGapLoadWindow = (
  gap: Pick<TimelineGapItem, "startOrdinal" | "endOrdinal">,
  pageSize = 25
): { readonly fromOrdinal: number; readonly toOrdinal: number; readonly count: number } => {
  const clampedSize = Math.max(1, Math.trunc(pageSize))
  const toOrdinal = gap.endOrdinal
  const fromOrdinal = Math.max(gap.startOrdinal, toOrdinal - clampedSize + 1)
  return {
    fromOrdinal,
    toOrdinal,
    count: toOrdinal - fromOrdinal + 1
  }
}
