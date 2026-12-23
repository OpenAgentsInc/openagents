/**
 * Inbox row telemetry, ShiftGuard spatial stability, Snoozed/Settled/Archived shelves,
 * ArcadeSwipeableItem swipe-to-triage actions + Undo banner (#15062), and parallel
 * full-text transcript search + Mode-2 local mirror filtering (#15064).
 *
 * Darklit v2 discipline: zero hex literals, zero ALL-CAPS chrome labels, zero rest
 * descriptions, Psionic Sans chrome, Psionic Mono strictly for `+adds/-dels`,
 * `RingGlyph` + `InlinePair` primitives, `Button <= 3w`, `Placeholder <= 5w`.
 */
import type { Html } from "effect/ui/html"
import {
  ArcadeButton,
  ArcadeSwipeableItem,
  InlinePair,
  RingGlyph,
  type RingGlyphState,
  type RingGlyphTone
} from "@openagentsinc/ui"

// ---------------------------------------------------------------------------
// #15062 — Core Types & Constants
// ---------------------------------------------------------------------------

export type InboxTriageState = "active" | "snoozed" | "settled" | "archived"

export type InboxSessionStatus =
  | "idle"
  | "running"
  | "waiting_approval"
  | "stopped"
  | "error"

export interface InboxApprovalSummary {
  readonly approvalId?: string | undefined
  readonly summary?: string | undefined
}

export interface InboxRowTelemetry {
  readonly hostId: string
  readonly hostName: string
  readonly sessionId: string
  readonly title: string
  readonly status: InboxSessionStatus
  readonly model: string
  readonly cwd: string
  readonly updatedAt: string
  readonly turns: number
  readonly latestSeq: number
  readonly pendingApprovals: ReadonlyArray<InboxApprovalSummary>
  readonly gitBranch?: string | undefined
  readonly diffAdditions?: number | undefined
  readonly diffDeletions?: number | undefined
  readonly runStartedAtMs?: number | undefined
  readonly triageState?: InboxTriageState | undefined
  readonly snoozedUntilMs?: number | undefined
}

export interface LocalHarnessRowView {
  readonly hostId: string
  readonly hostName: string
  readonly catalogId: string
  readonly harness: string
  readonly title: string
  readonly cwd: string
  readonly model: string
  readonly updatedAt: string
  readonly updatedAtMs: number
  readonly turnCount: number
  readonly messageCount: number
  readonly archived?: boolean | undefined
}

export type InboxShelfId =
  | "needs_input"
  | "active"
  | "snoozed"
  | "settled"
  | "local_harnesses"
  | "archived"

export interface InboxShelf<TRow extends InboxRowTelemetry = InboxRowTelemetry> {
  readonly id: InboxShelfId
  readonly title: string
  readonly ringState: RingGlyphState
  readonly ringTone?: RingGlyphTone | undefined
  readonly rows: ReadonlyArray<TRow>
  readonly localHarnesses: ReadonlyArray<LocalHarnessRowView>
  readonly count: number
  readonly collapsible: boolean
  readonly defaultCollapsed: boolean
}

export const SHIFT_GUARD_COOLDOWN_MS = 1_500
export const DEFAULT_SNOOZE_DURATION_MS = 60 * 60 * 1_000
export const DEFAULT_SEARCH_DEADLINE_MS = 3_500
export const INBOX_SEARCH_INPUT_ID = "pm-inbox-search-input" as const

export function rowStableKey(row: Pick<InboxRowTelemetry, "hostId" | "sessionId">): string {
  return `${row.hostId}:${row.sessionId}`
}

export function isNeedsInputRow(row: Pick<InboxRowTelemetry, "status" | "pendingApprovals">): boolean {
  return row.status === "waiting_approval" || row.pendingApprovals.length > 0
}

export function effectiveTriageState(row: Pick<InboxRowTelemetry, "triageState">): InboxTriageState {
  return row.triageState ?? "active"
}

// ---------------------------------------------------------------------------
// #15062 — ShiftGuard Spatial Stability State Machine
// ---------------------------------------------------------------------------

export interface ShiftGuardSnapshot {
  readonly interactionActive: boolean
  readonly cooldownUntilMs: number
  readonly lockedOrder: ReadonlyArray<string>
  readonly pendingOrder: ReadonlyArray<string> | null
  readonly hasPendingReorder: boolean
}

/**
 * Locks inbox row display order during active touch/scroll gestures and for
 * `1,500ms` post-release cooldown so streaming SSE updates never jump rows
 * under the user's finger.
 *
 * High-signal exception: rows entering `Needs input` (`waiting_approval` or
 * non-empty `pendingApprovals`) surface immediately ahead of locked rows.
 */
export class ShiftGuard {
  private readonly cooldownMs: number
  private interactionActive = false
  private cooldownUntilMs = 0
  private lockedOrder: Array<string> = []
  private pendingOrder: Array<string> | null = null

  constructor(cooldownMs = SHIFT_GUARD_COOLDOWN_MS) {
    this.cooldownMs = Math.max(0, cooldownMs)
  }

  beginInteraction(nowMs = Date.now()): void {
    this.interactionActive = true
    this.cooldownUntilMs = Math.max(this.cooldownUntilMs, nowMs + this.cooldownMs)
  }

  endInteraction(nowMs = Date.now()): void {
    this.interactionActive = false
    this.cooldownUntilMs = nowMs + this.cooldownMs
  }

  isLocked(nowMs = Date.now()): boolean {
    return this.interactionActive || nowMs < this.cooldownUntilMs
  }

  getCooldownRemainingMs(nowMs = Date.now()): number {
    if (this.interactionActive) return this.cooldownMs
    return Math.max(0, this.cooldownUntilMs - nowMs)
  }

  hasPendingReorder(): boolean {
    return this.pendingOrder !== null
  }

  snapshot(): ShiftGuardSnapshot {
    return {
      interactionActive: this.interactionActive,
      cooldownUntilMs: this.cooldownUntilMs,
      lockedOrder: [...this.lockedOrder],
      pendingOrder: this.pendingOrder ? [...this.pendingOrder] : null,
      hasPendingReorder: this.pendingOrder !== null
    }
  }

  reset(): void {
    this.interactionActive = false
    this.cooldownUntilMs = 0
    this.lockedOrder = []
    this.pendingOrder = null
  }

  /**
   * Flushes any queued reorder once touch/scroll is inactive and cooldown expired.
   * Returns `true` if a pending order was applied.
   */
  flushIfReady(nowMs = Date.now()): boolean {
    if (this.isLocked(nowMs)) return false
    if (this.pendingOrder === null) return false
    this.lockedOrder = this.pendingOrder
    this.pendingOrder = null
    return true
  }

  /**
   * Orders `rows` according to ShiftGuard stability rules:
   * - When unlocked: adopts incoming order directly and clears pending state.
   * - When locked: keeps existing rows strictly in their locked positions,
   *   appends newly arrived non-urgent rows at the tail, records the desired
   *   incoming order as pending, and surfaces `Needs input` rows immediately.
   */
  orderRows<TRow extends InboxRowTelemetry>(
    rows: ReadonlyArray<TRow>,
    nowMs = Date.now()
  ): ReadonlyArray<TRow> {
    if (rows.length === 0) {
      if (!this.isLocked(nowMs)) {
        this.lockedOrder = []
        this.pendingOrder = null
      } else {
        this.pendingOrder = []
      }
      return []
    }

    const incomingKeys = rows.map(rowStableKey)

    if (!this.isLocked(nowMs)) {
      const urgent: Array<TRow> = []
      const rest: Array<TRow> = []
      for (const row of rows) {
        if (isNeedsInputRow(row)) urgent.push(row)
        else rest.push(row)
      }
      const surfaced = urgent.length > 0 ? [...urgent, ...rest] : rows
      this.lockedOrder = surfaced.map(rowStableKey)
      this.pendingOrder = null
      return surfaced
    }

    if (this.lockedOrder.length === 0) {
      this.lockedOrder = incomingKeys
      this.pendingOrder = null
      return rows
    }

    const byKey = new Map<string, TRow>()
    for (const row of rows) {
      byKey.set(rowStableKey(row), row)
    }

    const urgentKeys: Array<string> = []
    const urgentSet = new Set<string>()
    for (const row of rows) {
      if (isNeedsInputRow(row)) {
        const key = rowStableKey(row)
        if (!urgentSet.has(key)) {
          urgentSet.add(key)
          urgentKeys.push(key)
        }
      }
    }

    const lockedSet = new Set<string>()
    const result: Array<TRow> = []

    // High-signal exception: `Needs input` rows surface immediately.
    for (const key of urgentKeys) {
      const row = byKey.get(key)
      if (row) {
        result.push(row)
        lockedSet.add(key)
      }
    }

    // Preserve locked order for all remaining rows already visible.
    for (const key of this.lockedOrder) {
      if (lockedSet.has(key)) continue
      const row = byKey.get(key)
      if (row) {
        result.push(row)
        lockedSet.add(key)
      }
    }

    // Append newly arrived non-urgent rows at the tail to avoid shifting existing rows.
    for (const row of rows) {
      const key = rowStableKey(row)
      if (!lockedSet.has(key)) {
        result.push(row)
        lockedSet.add(key)
      }
    }

    const sameOrder =
      incomingKeys.length === this.lockedOrder.length &&
      incomingKeys.every((k, i) => k === this.lockedOrder[i])

    this.pendingOrder = sameOrder ? null : incomingKeys
    return result
  }
}

// ---------------------------------------------------------------------------
// #15062 — Timed Snooze Auto-Wake
// ---------------------------------------------------------------------------

export interface SnoozeWakeResult<TRow extends InboxRowTelemetry> {
  readonly rows: ReadonlyArray<TRow>
  readonly wokeKeys: ReadonlyArray<string>
}

/**
 * Automatically wakes `snoozed` rows back to `active` when:
 * 1. `snoozedUntilMs` has elapsed (`nowMs >= snoozedUntilMs`), or
 * 2. an incoming approval / `Needs input` event arrives on that session.
 */
export function applySnoozeAutoWake<TRow extends InboxRowTelemetry>(
  rows: ReadonlyArray<TRow>,
  nowMs = Date.now()
): SnoozeWakeResult<TRow> {
  const wokeKeys: Array<string> = []
  let changed = false

  const nextRows = rows.map((row) => {
    if (effectiveTriageState(row) !== "snoozed") return row
    const timerExpired = row.snoozedUntilMs !== undefined && nowMs >= row.snoozedUntilMs
    const needsInputArrived = isNeedsInputRow(row)
    if (!timerExpired && !needsInputArrived) return row

    changed = true
    wokeKeys.push(rowStableKey(row))
    return {
      ...row,
      triageState: "active" as const,
      snoozedUntilMs: undefined
    }
  })

  return {
    rows: changed ? nextRows : rows,
    wokeKeys
  }
}

// ---------------------------------------------------------------------------
// #15062 — Shelf Partitioning
// ---------------------------------------------------------------------------

export interface PartitionInboxShelvesOptions {
  readonly showArchived?: boolean | undefined
  readonly nowMs?: number | undefined
}

export function partitionInboxShelves<TRow extends InboxRowTelemetry>(
  rows: ReadonlyArray<TRow>,
  localHarnesses: ReadonlyArray<LocalHarnessRowView> = [],
  options: PartitionInboxShelvesOptions = {}
): ReadonlyArray<InboxShelf<TRow>> {
  const nowMs = options.nowMs ?? Date.now()
  const { rows: awakeRows } = applySnoozeAutoWake(rows, nowMs)

  const needsInput: Array<TRow> = []
  const active: Array<TRow> = []
  const snoozed: Array<TRow> = []
  const settled: Array<TRow> = []
  const archived: Array<TRow> = []

  for (const row of awakeRows) {
    const state = effectiveTriageState(row)
    if (state === "archived") {
      archived.push(row)
      continue
    }
    if (isNeedsInputRow(row)) {
      needsInput.push(row)
      continue
    }
    if (state === "snoozed") {
      snoozed.push(row)
    } else if (state === "settled") {
      settled.push(row)
    } else {
      active.push(row)
    }
  }

  const shelves: Array<InboxShelf<TRow>> = []

  if (options.showArchived) {
    shelves.push({
      id: "archived",
      title: "Archived",
      ringState: "idle",
      rows: archived,
      localHarnesses: [],
      count: archived.length,
      collapsible: false,
      defaultCollapsed: false
    })
    return shelves
  }

  if (needsInput.length > 0) {
    shelves.push({
      id: "needs_input",
      title: "Needs input",
      ringState: "semantic",
      ringTone: "warn",
      rows: needsInput,
      localHarnesses: [],
      count: needsInput.length,
      collapsible: false,
      defaultCollapsed: false
    })
  }

  shelves.push({
    id: "active",
    title: "Active",
    ringState: "working",
    rows: active,
    localHarnesses: [],
    count: active.length,
    collapsible: false,
    defaultCollapsed: false
  })

  if (snoozed.length > 0) {
    shelves.push({
      id: "snoozed",
      title: "Snoozed",
      ringState: "semantic",
      ringTone: "info",
      rows: snoozed,
      localHarnesses: [],
      count: snoozed.length,
      collapsible: true,
      defaultCollapsed: true
    })
  }

  if (settled.length > 0) {
    shelves.push({
      id: "settled",
      title: "Settled",
      ringState: "semantic",
      ringTone: "ok",
      rows: settled,
      localHarnesses: [],
      count: settled.length,
      collapsible: true,
      defaultCollapsed: true
    })
  }

  const visibleHarnesses = localHarnesses.filter((item) => !item.archived)
  if (visibleHarnesses.length > 0) {
    shelves.push({
      id: "local_harnesses",
      title: "Local harnesses",
      ringState: "idle",
      rows: [],
      localHarnesses: visibleHarnesses,
      count: visibleHarnesses.length,
      collapsible: true,
      defaultCollapsed: false
    })
  }

  return shelves
}

// ---------------------------------------------------------------------------
// #15062 — Swipe Triage Actions & Undo Banner State
// ---------------------------------------------------------------------------

export type SwipeTriageActionKind = "settle" | "snooze" | "archive" | "restore"

export interface SwipeTriageActionDescriptor {
  readonly kind: SwipeTriageActionKind
  readonly label: string
  readonly swipeDirection: "left" | "right"
  readonly maxScrollableAmount: number
}

export function getSwipeTriageActions(
  triageState: InboxTriageState
): ReadonlyArray<SwipeTriageActionDescriptor> {
  if (triageState === "archived") {
    return [
      {
        kind: "restore",
        label: "Restore",
        swipeDirection: "right",
        maxScrollableAmount: 96
      }
    ]
  }
  if (triageState === "settled") {
    return [
      {
        kind: "archive",
        label: "Archive",
        swipeDirection: "left",
        maxScrollableAmount: 96
      },
      {
        kind: "restore",
        label: "Active",
        swipeDirection: "right",
        maxScrollableAmount: 96
      }
    ]
  }
  if (triageState === "snoozed") {
    return [
      {
        kind: "archive",
        label: "Archive",
        swipeDirection: "left",
        maxScrollableAmount: 96
      },
      {
        kind: "restore",
        label: "Wake",
        swipeDirection: "right",
        maxScrollableAmount: 96
      }
    ]
  }
  return [
    {
      kind: "settle",
      label: "Settle",
      swipeDirection: "right",
      maxScrollableAmount: 96
    },
    {
      kind: "snooze",
      label: "Snooze",
      swipeDirection: "left",
      maxScrollableAmount: 96
    },
    {
      kind: "archive",
      label: "Archive",
      swipeDirection: "left",
      maxScrollableAmount: 120
    }
  ]
}

export interface UndoTriageState {
  readonly rowKey: string
  readonly sessionId: string
  readonly hostId: string
  readonly title: string
  readonly action: SwipeTriageActionKind
  readonly previousTriageState: InboxTriageState
  readonly previousSnoozedUntilMs?: number | undefined
  readonly expiresAtMs: number
}

export interface TriageTransitionResult<TRow extends InboxRowTelemetry> {
  readonly rows: ReadonlyArray<TRow>
  readonly undoState: UndoTriageState | null
}

const UNDO_BANNER_TTL_MS = 6_000

export function applyTriageAction<TRow extends InboxRowTelemetry>(
  rows: ReadonlyArray<TRow>,
  targetKey: string,
  action: SwipeTriageActionKind,
  nowMs = Date.now(),
  snoozeDurationMs = DEFAULT_SNOOZE_DURATION_MS
): TriageTransitionResult<TRow> {
  let undoState: UndoTriageState | null = null

  const nextRows = rows.map((row) => {
    const key = rowStableKey(row)
    if (key !== targetKey) return row

    const prevState = effectiveTriageState(row)
    const prevSnoozed = row.snoozedUntilMs

    let nextState: InboxTriageState = "active"
    let nextSnoozed: number | undefined

    if (action === "settle") {
      nextState = "settled"
    } else if (action === "snooze") {
      nextState = "snoozed"
      nextSnoozed = nowMs + Math.max(1_000, snoozeDurationMs)
    } else if (action === "archive") {
      nextState = "archived"
    } else {
      nextState = "active"
    }

    undoState = {
      rowKey: key,
      sessionId: row.sessionId,
      hostId: row.hostId,
      title: row.title,
      action,
      previousTriageState: prevState,
      previousSnoozedUntilMs: prevSnoozed,
      expiresAtMs: nowMs + UNDO_BANNER_TTL_MS
    }

    return {
      ...row,
      triageState: nextState,
      snoozedUntilMs: nextSnoozed
    }
  })

  return {
    rows: undoState ? nextRows : rows,
    undoState
  }
}

export function undoLastTriage<TRow extends InboxRowTelemetry>(
  rows: ReadonlyArray<TRow>,
  undoState: UndoTriageState | null
): ReadonlyArray<TRow> {
  if (!undoState) return rows
  return rows.map((row) => {
    if (rowStableKey(row) !== undoState.rowKey) return row
    return {
      ...row,
      triageState: undoState.previousTriageState,
      snoozedUntilMs: undoState.previousSnoozedUntilMs
    }
  })
}

export function isUndoBannerVisible(undoState: UndoTriageState | null, nowMs = Date.now()): boolean {
  return undoState !== null && nowMs < undoState.expiresAtMs
}

// ---------------------------------------------------------------------------
// #15064 — Full-Text Search Fan-Out, Local Mirror Filter & Bulk Archive
// ---------------------------------------------------------------------------

export interface InboxSearchSnippetSpan {
  readonly before: string
  readonly match: string
  readonly after: string
}

export interface InboxSearchHit {
  readonly hostId: string
  readonly hostName: string
  readonly sessionId: string
  readonly catalogId: string
  readonly harness: string
  readonly title: string
  readonly updatedAtMs: number
  readonly archived: boolean
  readonly rank: number
  readonly source: "host" | "cloud_mirror"
  readonly snippet: InboxSearchSnippetSpan
  readonly turnIndex?: number | undefined
}

export interface LocalMirrorSearchDoc {
  readonly hostId: string
  readonly hostName: string
  readonly sessionId: string
  readonly catalogId: string
  readonly harness: string
  readonly title: string
  readonly text: string
  readonly updatedAtMs: number
  readonly archived?: boolean | undefined
  readonly turnIndex?: number | undefined
}

export interface HostSearchTarget {
  readonly hostId: string
  readonly hostName: string
  readonly search: (
    query: string,
    options: { readonly limit: number; readonly includeArchived: boolean; readonly signal: AbortSignal }
  ) => Promise<ReadonlyArray<Omit<InboxSearchHit, "hostId" | "hostName" | "source">>>
}

export interface InboxSearchOptions {
  readonly query: string
  readonly hosts: ReadonlyArray<HostSearchTarget>
  readonly localMirrorDocs?: ReadonlyArray<LocalMirrorSearchDoc> | undefined
  readonly limit?: number | undefined
  readonly includeArchived?: boolean | undefined
  readonly deadlineMs?: number | undefined
}

export interface InboxSearchResult {
  readonly query: string
  readonly hits: ReadonlyArray<InboxSearchHit>
  readonly timedOutHosts: ReadonlyArray<string>
  readonly failedHosts: ReadonlyArray<string>
}

export function extractLocalSnippet(
  rawText: string,
  query: string,
  radius = 44
): InboxSearchSnippetSpan {
  const collapsed = rawText
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim()
  if (collapsed.length === 0) return { before: "", match: "", after: "" }

  const terms = query
    .trim()
    .split(/\s+/)
    .filter((t) => t.length > 0)

  const lower = collapsed.toLowerCase()
  let bestIdx = -1
  let bestLen = 0
  for (const term of terms) {
    const idx = lower.indexOf(term.toLowerCase())
    if (idx !== -1 && (bestIdx === -1 || idx < bestIdx)) {
      bestIdx = idx
      bestLen = term.length
    }
  }

  if (bestIdx === -1) {
    const clipped =
      collapsed.length > radius * 2 ? `${collapsed.slice(0, radius * 2 - 1).trimEnd()}…` : collapsed
    return { before: clipped, match: "", after: "" }
  }

  const start = Math.max(0, bestIdx - radius)
  const end = Math.min(collapsed.length, bestIdx + bestLen + radius)
  return {
    before: `${start > 0 ? "…" : ""}${collapsed.slice(start, bestIdx)}`,
    match: collapsed.slice(bestIdx, bestIdx + bestLen),
    after: `${collapsed.slice(bestIdx + bestLen, end)}${end < collapsed.length ? "…" : ""}`
  }
}

/**
 * Filters decrypted Mode-2 cloud mirror records locally on device with zero
 * plaintext sent to cloud search endpoints.
 */
export function filterLocalMirrorSessions(
  docs: ReadonlyArray<LocalMirrorSearchDoc>,
  query: string,
  options: { readonly includeArchived?: boolean | undefined; readonly limit?: number | undefined } = {}
): ReadonlyArray<InboxSearchHit> {
  const trimmed = query.trim()
  if (trimmed.length === 0) return []
  const includeArchived = options.includeArchived === true
  const limit = Math.max(1, options.limit ?? 30)
  const terms = trimmed
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length > 0)

  const hits: Array<InboxSearchHit> = []
  for (const doc of docs) {
    const isArchived = doc.archived === true
    if (!includeArchived && isArchived) continue
    const titleLower = doc.title.toLowerCase()
    const bodyLower = doc.text.toLowerCase()
    const combined = `${titleLower} ${bodyLower}`
    if (!terms.every((t) => combined.includes(t))) continue

    // Title matches rank ahead of body-only matches (more negative = better, matching bm25 sign).
    const titleHits = terms.filter((t) => titleLower.includes(t)).length
    const rank = -(titleHits * 10 + 1)
    const snippetSource =
      terms.some((t) => bodyLower.includes(t)) && doc.text.length > 0 ? doc.text : doc.title

    hits.push({
      hostId: doc.hostId,
      hostName: doc.hostName,
      sessionId: doc.sessionId,
      catalogId: doc.catalogId,
      harness: doc.harness,
      title: doc.title,
      updatedAtMs: doc.updatedAtMs,
      archived: isArchived,
      rank,
      source: "cloud_mirror",
      snippet: extractLocalSnippet(snippetSource, trimmed),
      ...(doc.turnIndex !== undefined ? { turnIndex: doc.turnIndex } : {})
    })
  }

  hits.sort((a, b) => a.rank - b.rank || b.updatedAtMs - a.updatedAtMs)
  return hits.slice(0, limit)
}

/**
 * Fans out search queries across all paired hosts in parallel alongside local
 * decrypted Mode-2 mirror filtering, bounded by a hard `3.5s` deadline.
 */
export async function fanOutInboxSearch(options: InboxSearchOptions): Promise<InboxSearchResult> {
  const query = options.query.trim()
  if (query.length === 0) {
    return {
      query: options.query,
      hits: [],
      timedOutHosts: [],
      failedHosts: []
    }
  }

  const limit = Math.max(1, options.limit ?? 30)
  const includeArchived = options.includeArchived === true
  const deadlineMs = Math.max(100, options.deadlineMs ?? DEFAULT_SEARCH_DEADLINE_MS)
  const timedOutHosts: Array<string> = []
  const failedHosts: Array<string> = []

  const mirrorHits = filterLocalMirrorSessions(options.localMirrorDocs ?? [], query, {
    includeArchived,
    limit
  })

  const hostPromises = options.hosts.map(async (host) => {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeoutPromise = new Promise<"__timeout__">((resolve) => {
      timer = setTimeout(() => {
        controller.abort()
        resolve("__timeout__")
      }, deadlineMs)
    })

    try {
      const result = await Promise.race([
        host.search(query, { limit, includeArchived, signal: controller.signal }),
        timeoutPromise
      ])
      if (result === "__timeout__") {
        timedOutHosts.push(host.hostId)
        return [] as ReadonlyArray<InboxSearchHit>
      }
      return result.map((item) => ({
        ...item,
        hostId: host.hostId,
        hostName: host.hostName,
        source: "host" as const
      }))
    } catch {
      failedHosts.push(host.hostId)
      return [] as ReadonlyArray<InboxSearchHit>
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
  })

  const perHost = await Promise.all(hostPromises)
  const seen = new Set<string>()
  const merged: Array<InboxSearchHit> = []

  const all = [...perHost.flat(), ...mirrorHits]
  all.sort((a, b) => a.rank - b.rank || b.updatedAtMs - a.updatedAtMs)

  for (const hit of all) {
    const key = `${hit.hostId}:${hit.sessionId}:${hit.catalogId}`
    if (seen.has(key)) continue
    seen.add(key)
    merged.push(hit)
    if (merged.length >= limit) break
  }

  return {
    query,
    hits: merged,
    timedOutHosts,
    failedHosts
  }
}

// ---------------------------------------------------------------------------
// #15064 — Bulk Archive / Unarchive Selection Helpers
// ---------------------------------------------------------------------------

export function toggleArchivedSelection(
  selectedIds: ReadonlySet<string>,
  sessionId: string
): ReadonlySet<string> {
  const next = new Set(selectedIds)
  if (next.has(sessionId)) {
    next.delete(sessionId)
  } else {
    next.add(sessionId)
  }
  return next
}

export function selectAllArchived(rows: ReadonlyArray<InboxRowTelemetry>): ReadonlySet<string> {
  const next = new Set<string>()
  for (const row of rows) {
    if (effectiveTriageState(row) === "archived") {
      next.add(row.sessionId)
    }
  }
  return next
}

export function clearArchivedSelection(): ReadonlySet<string> {
  return new Set<string>()
}

export function buildBulkUnarchivePayload(selectedIds: ReadonlySet<string>): {
  readonly ids: ReadonlyArray<string>
  readonly archived: false
} {
  return {
    ids: [...selectedIds],
    archived: false
  }
}

// ---------------------------------------------------------------------------
// Formatting Helpers
// ---------------------------------------------------------------------------

export function formatElapsedCompact(startedAtMs: number | undefined, nowMs = Date.now()): string {
  if (startedAtMs === undefined || !Number.isFinite(startedAtMs) || startedAtMs <= 0) return ""
  const elapsedSec = Math.max(0, Math.floor((nowMs - startedAtMs) / 1_000))
  if (elapsedSec < 60) return `${elapsedSec}s`
  const mins = Math.floor(elapsedSec / 60)
  if (mins < 60) return `${mins}m`
  const hours = Math.floor(mins / 60)
  return `${hours}h`
}

function undoActionLabel(action: SwipeTriageActionKind): string {
  if (action === "settle") return "Settled"
  if (action === "snooze") return "Snoozed"
  if (action === "archive") return "Archived"
  return "Restored"
}

// ---------------------------------------------------------------------------
// Pure-Token UI Rendering Helpers (Darklit v2)
// ---------------------------------------------------------------------------

/**
 * Renders branch, elapsed run timer, and tabular `Psionic Mono` `+adds/-dels`
 * telemetry for an Inbox row.
 */
export function renderInboxRowMeta<Msg>(
  h: Html.H<Msg>,
  row: InboxRowTelemetry,
  nowMs = Date.now()
) {
  const adds = row.diffAdditions ?? 0
  const dels = row.diffDeletions ?? 0
  const hasDiff = adds > 0 || dels > 0
  const elapsed =
    row.status === "running" ? formatElapsedCompact(row.runStartedAtMs, nowMs) : ""
  const branch = row.gitBranch?.trim() ?? ""

  if (!branch && !hasDiff && !elapsed) return null

  return h.div
    .class("pm-inbox-row-meta")
    .attrs({ "data-testid": `inbox-row-meta-${row.sessionId}` })
    .children(
      branch
        ? h.span.class("pm-inbox-branch").children(branch)
        : null,
      elapsed
        ? h.span.class("pm-inbox-elapsed").children(elapsed)
        : null,
      hasDiff
        ? h.span
            .class("pm-mono-diff")
            .attrs({ "data-testid": `inbox-row-diff-${row.sessionId}` })
            .children(
              adds > 0 ? h.span.class("pm-diff-add").children(`+${adds}`) : null,
              adds > 0 && dels > 0 ? " " : null,
              dels > 0 ? h.span.class("pm-diff-del").children(`-${dels}`) : null
            )
        : null
    )
}

export interface InboxShelfHeaderOptions<Msg> {
  readonly collapsed?: boolean | undefined
  readonly onToggle?: Msg | undefined
}

export function renderInboxShelfHeader<Msg, TRow extends InboxRowTelemetry>(
  h: Html.H<Msg>,
  shelf: InboxShelf<TRow>,
  options: InboxShelfHeaderOptions<Msg> = {}
) {
  const headerContent = h.div.class("pm-inbox-shelf-title").children(
    RingGlyph(h, {
      state: shelf.ringState,
      tone: shelf.ringTone,
      size: 10,
      decorative: true
    }),
    InlinePair(h, {
      primary: shelf.title,
      muted: String(shelf.count)
    })
  )

  if (shelf.collapsible && options.onToggle !== undefined) {
    return h.button
      .class("pm-inbox-shelf-header")
      .attrs({
        type: "button",
        "aria-expanded": options.collapsed ? "false" : "true",
        "data-testid": `inbox-shelf-header-${shelf.id}`
      })
      .on("click", options.onToggle)
      .children(
        headerContent,
        h.span
          .class("pm-inbox-shelf-chevron")
          .attrs({ "aria-hidden": "true" })
          .children(options.collapsed ? "+" : "−")
      )
  }

  return h.div
    .class("pm-inbox-shelf-header")
    .attrs({ "data-testid": `inbox-shelf-header-${shelf.id}` })
    .children(headerContent)
}

export function renderUndoTriageBanner<Msg>(
  h: Html.H<Msg>,
  undoState: UndoTriageState | null,
  onUndo: Msg,
  onDismiss: Msg,
  nowMs = Date.now()
) {
  if (!isUndoBannerVisible(undoState, nowMs) || !undoState) return null
  return h.div
    .class("pm-undo-banner")
    .attrs({
      role: "status",
      "aria-live": "polite",
      "data-testid": "inbox-undo-banner"
    })
    .children(
      InlinePair(h, {
        primary: undoActionLabel(undoState.action),
        muted: undoState.title
      }),
      h.div.class("pm-actions-row").children(
        ArcadeButton(h, {
          preset: "hud",
          size: "sm",
          onClick: onUndo,
          testId: "inbox-undo-btn",
          text: "Undo"
        }),
        ArcadeButton(h, {
          preset: "hud",
          size: "sm",
          onClick: onDismiss,
          testId: "inbox-undo-dismiss-btn",
          attrs: { "data-variant": "ghost" },
          text: "Dismiss"
        })
      )
    )
}

export interface InboxSearchBarOptions<Msg> {
  readonly query: string
  readonly searching?: boolean | undefined
  readonly showArchived?: boolean | undefined
  readonly onInput: (value: string) => Msg
  readonly onClear: Msg
  readonly onToggleArchived: Msg
}

export function renderInboxSearchBar<Msg>(
  h: Html.H<Msg>,
  options: InboxSearchBarOptions<Msg>
) {
  return h.div
    .class("pm-inbox-search-bar")
    .attrs({ "data-testid": "inbox-search-bar" })
    .children(
      h.input
        .class("pm-inbox-search-input")
        .attrs({
          id: INBOX_SEARCH_INPUT_ID,
          type: "search",
          value: options.query,
          placeholder: "Search threads",
          "aria-label": "Search threads",
          "data-testid": "inbox-search-input"
        })
        .on("input", (event) => options.onInput(event.value)),
      options.query.length > 0
        ? ArcadeButton(h, {
            preset: "hud",
            size: "sm",
            onClick: options.onClear,
            testId: "inbox-search-clear-btn",
            attrs: { "data-variant": "ghost" },
            text: "Clear"
          })
        : null,
      ArcadeButton(h, {
        preset: "hud",
        size: "sm",
        loading: options.searching,
        onClick: options.onToggleArchived,
        testId: "inbox-archived-toggle-btn",
        attrs: {
          "data-variant": options.showArchived ? "solid" : "ghost",
          "aria-pressed": options.showArchived ? "true" : "false"
        },
        text: "Archived"
      })
    )
}

export function renderSearchSnippet<Msg>(
  h: Html.H<Msg>,
  snippet: InboxSearchSnippetSpan,
  testId?: string
) {
  return h.span
    .class("pm-search-snippet")
    .attrs({ "data-testid": testId })
    .children(
      snippet.before,
      snippet.match
        ? h.mark.class("pm-search-match").children(snippet.match)
        : null,
      snippet.after
    )
}

export interface ArchivedBulkBarOptions<Msg> {
  readonly selectedCount: number
  readonly totalArchivedCount: number
  readonly busy?: boolean | undefined
  readonly onSelectAll: Msg
  readonly onClearSelection: Msg
  readonly onBulkUnarchive: Msg
}

export function renderArchivedBulkBar<Msg>(
  h: Html.H<Msg>,
  options: ArchivedBulkBarOptions<Msg>
) {
  if (options.totalArchivedCount === 0) return null
  const allSelected = options.selectedCount >= options.totalArchivedCount
  return h.div
    .class("pm-archived-bulk-bar")
    .attrs({ "data-testid": "inbox-archived-bulk-bar" })
    .children(
      InlinePair(h, {
        primary: `${options.selectedCount} selected`,
        muted: `of ${options.totalArchivedCount}`
      }),
      h.div.class("pm-actions-row").children(
        ArcadeButton(h, {
          preset: "hud",
          size: "sm",
          onClick: allSelected ? options.onClearSelection : options.onSelectAll,
          testId: "inbox-archived-select-all-btn",
          attrs: { "data-variant": "ghost" },
          text: allSelected ? "Clear" : "Select all"
        }),
        ArcadeButton(h, {
          preset: "hud",
          size: "sm",
          disabled: options.selectedCount === 0,
          loading: options.busy,
          onClick: options.onBulkUnarchive,
          testId: "inbox-archived-unarchive-btn",
          text: "Unarchive"
        })
      )
    )
}

export interface SwipeableInboxRowOptions<Msg> {
  readonly key: string
  readonly row: InboxRowTelemetry
  readonly action: SwipeTriageActionDescriptor
  readonly onSwipeComplete: Msg
  readonly disabled?: boolean | undefined
  readonly children: Parameters<typeof ArcadeSwipeableItem<Msg>>[1]["children"]
}

export function renderSwipeableInboxRow<Msg>(
  h: Html.H<Msg>,
  options: SwipeableInboxRowOptions<Msg>
) {
  return ArcadeSwipeableItem(h, {
    key: options.key,
    swipeDirection: options.action.swipeDirection,
    maxScrollableAmount: options.action.maxScrollableAmount,
    actionLabel: options.action.label,
    disabled: options.disabled,
    onSwipeComplete: options.onSwipeComplete,
    testId: `inbox-swipe-${options.row.sessionId}`,
    children: options.children
  })
}
