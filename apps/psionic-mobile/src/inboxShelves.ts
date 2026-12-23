/**
 * Inbox row telemetry, ShiftGuard spatial stability, three-form shelf hierarchy
 * hierarchy (Needs input + Active rich 2-line cards, collapsed Snoozed shelf,
 * compact Settled history shelf with pagination), ArcadeSwipeableItem swipe-to-triage
 * actions + Undo banner (GH-15062), and parallel full-text transcript search + Mode-2
 * local mirror filtering (GH-15064).
 *
 * Pure OLED `psionic` / Darklit v2 discipline: zero hex literals, zero ALL-CAPS chrome
 * labels, zero rest descriptions, Psionic Sans chrome, Psionic Mono strictly for
 * `+adds/-dels`, `RingGlyph` + `InlinePair` primitives, `Button <= 3w`, `Placeholder <= 5w`.
 */
import type { Html } from "effect/ui/html"
import {
  ArcadeActivityIndicator,
  ArcadeButton,
  ArcadeSwipeableItem,
  InlinePair,
  RingGlyph,
  type RingGlyphState,
  type RingGlyphTone,
  type UiSlot
} from "@openagentsinc/ui"

// ---------------------------------------------------------------------------
// GH-15062 — Core Types & Constants
// ---------------------------------------------------------------------------

export type InboxTriageState = "active" | "snoozed" | "settled" | "archived"

export type InboxHarnessFilter = "all" | "active" | "antigravity" | "psionic"

export const INBOX_HARNESS_FILTER_OPTIONS: ReadonlyArray<{
  readonly id: InboxHarnessFilter
  readonly label: string
}> = [
  { id: "all", label: "All" },
  { id: "active", label: "Active" },
  { id: "antigravity", label: "Antigravity" },
  { id: "psionic", label: "Psionic" }
]

export type InboxSessionStatus =
  | "idle"
  | "running"
  | "waiting_approval"
  | "stopped"
  | "error"

export type InboxNeedsInputTag = "Approval" | "Question" | "Plan" | "Error"

export interface InboxApprovalSummary {
  readonly approvalId?: string | undefined
  readonly summary?: string | undefined
  readonly toolName?: string | undefined
  readonly kind?: "permission" | "question" | "plan" | undefined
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
  readonly updatedAtMs?: number | undefined
  readonly createdAt?: string | undefined
  readonly createdAtMs?: number | undefined
  readonly turns: number
  readonly latestSeq: number
  readonly pendingApprovals: ReadonlyArray<InboxApprovalSummary>
  readonly gitBranch?: string | undefined
  readonly repoName?: string | undefined
  readonly isWorktree?: boolean | undefined
  readonly harness?: string | undefined
  readonly sourceKind?: "paired_host" | "cloud_mirror" | "cloud_sandbox" | "external_catalog" | undefined
  readonly diffAdditions?: number | undefined
  readonly diffDeletions?: number | undefined
  readonly runStartedAtMs?: number | undefined
  readonly lastVisitedAtMs?: number | undefined
  readonly settledAtMs?: number | undefined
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
export const DEFAULT_AUTO_SETTLE_IDLE_MS = 15 * 60 * 1_000
export const DEFAULT_SEARCH_DEADLINE_MS = 3_500
export const SETTLED_INITIAL_PAGE_SIZE = 10
export const SETTLED_PAGE_INCREMENT = 25
export const INBOX_SEARCH_INPUT_ID = "pm-inbox-search-input" as const

const AUTO_WORKTREE_BRANCH_RE = /^(?:coder|psi)\/[0-9a-f-]{8,}$/i

export function rowStableKey(row: Pick<InboxRowTelemetry, "hostId" | "sessionId">): string {
  return `${row.hostId}:${row.sessionId}`
}

export function isNeedsInputRow(
  row: Pick<InboxRowTelemetry, "status" | "pendingApprovals">
): boolean {
  return (
    row.status === "waiting_approval" ||
    row.pendingApprovals.length > 0 ||
    row.status === "error"
  )
}

export function resolveNeedsInputTag(
  row: Pick<InboxRowTelemetry, "status" | "pendingApprovals">
): InboxNeedsInputTag | null {
  for (const appr of row.pendingApprovals) {
    if (
      appr.kind === "question" ||
      (typeof appr.toolName === "string" && /question/i.test(appr.toolName))
    ) {
      return "Question"
    }
  }
  for (const appr of row.pendingApprovals) {
    if (
      appr.kind === "plan" ||
      appr.toolName === "ExitPlanMode" ||
      appr.toolName === "exit_plan_mode"
    ) {
      return "Plan"
    }
  }
  if (row.status === "waiting_approval" || row.pendingApprovals.length > 0) {
    return "Approval"
  }
  if (row.status === "error") {
    return "Error"
  }
  return null
}

export function resolveRowUpdatedAtMs(
  row: Pick<InboxRowTelemetry, "updatedAt" | "updatedAtMs">
): number {
  if (
    typeof row.updatedAtMs === "number" &&
    Number.isFinite(row.updatedAtMs) &&
    row.updatedAtMs > 0
  ) {
    return row.updatedAtMs
  }
  if (typeof row.updatedAt === "string" && row.updatedAt.trim().length > 0) {
    const parsed = Date.parse(row.updatedAt)
    if (Number.isFinite(parsed) && parsed > 0) return parsed
  }
  return 0
}

/**
 * Pure Active vs. Snoozed vs. Settled vs. Archived classifier (3-form inbox model):
 * - Explicit `triageState` overrides (`archived`, `snoozed`, `settled`, `active`) win.
 * - Without an explicit override:
 *   1. `running` and `needs_input` (`waiting_approval`, pending approvals, `error`) -> `"active"`
 *   2. `stopped` or offline `cloud_mirror` snapshots -> `"settled"`
 *   3. `idle` reviewed (`lastVisitedAtMs >= updatedAtMs`) -> `"settled"`
 *   4. `idle` completed recently (`<= autoSettleIdleMs`, default 15m) & unreviewed -> `"active"`
 *   5. Brand-new `idle` thread (`turns === 0` with no stale timestamp) -> `"active"`
 *   6. All other completed/historical `idle` threads -> `"settled"`
 */
export function effectiveTriageState(
  row: Pick<
    InboxRowTelemetry,
    | "triageState"
    | "status"
    | "pendingApprovals"
    | "updatedAt"
    | "updatedAtMs"
    | "turns"
    | "lastVisitedAtMs"
    | "sourceKind"
  >,
  nowMs = Date.now(),
  autoSettleIdleMs = DEFAULT_AUTO_SETTLE_IDLE_MS
): InboxTriageState {
  if (row.triageState !== undefined) {
    return row.triageState
  }
  if (isNeedsInputRow(row) || row.status === "running") {
    return "active"
  }
  if (row.status === "stopped" || row.sourceKind === "cloud_mirror") {
    return "settled"
  }
  const updatedAtMs = resolveRowUpdatedAtMs(row)
  if (
    row.lastVisitedAtMs !== undefined &&
    Number.isFinite(row.lastVisitedAtMs) &&
    (updatedAtMs === 0 || row.lastVisitedAtMs >= updatedAtMs)
  ) {
    return "settled"
  }
  if (updatedAtMs > 0) {
    const ageMs = Math.max(0, nowMs - updatedAtMs)
    return ageMs <= autoSettleIdleMs ? "active" : "settled"
  }
  if (row.turns === 0) {
    return "active"
  }
  return "settled"
}

export function isShelfCollapsed<TRow extends InboxRowTelemetry>(
  shelf: Pick<InboxShelf<TRow>, "id" | "collapsible" | "defaultCollapsed">,
  overrides?: Readonly<Record<string, boolean>> | undefined
): boolean {
  if (!shelf.collapsible) return false
  const explicit = overrides?.[shelf.id]
  return explicit !== undefined ? explicit : shelf.defaultCollapsed
}

export function filterInboxRowsByQuery<TRow extends InboxRowTelemetry>(
  rows: ReadonlyArray<TRow>,
  query: string
): ReadonlyArray<TRow> {
  const trimmed = query.trim().toLowerCase()
  if (trimmed.length === 0) return rows
  const terms = trimmed.split(/\s+/).filter((t) => t.length > 0)
  return rows.filter((row) => {
    const haystack = [
      row.title,
      row.hostName,
      row.cwd,
      row.repoName ?? "",
      row.gitBranch ?? "",
      row.harness ?? "",
      row.model
    ]
      .join(" ")
      .toLowerCase()
    return terms.every((t) => haystack.includes(t))
  })
}

export function matchesInboxHarnessFilter(
  row: Pick<
    InboxRowTelemetry,
    | "harness"
    | "sourceKind"
    | "triageState"
    | "status"
    | "pendingApprovals"
    | "updatedAt"
    | "updatedAtMs"
    | "turns"
    | "lastVisitedAtMs"
  >,
  filter: InboxHarnessFilter,
  nowMs = Date.now()
): boolean {
  if (filter === "all") return true
  if (filter === "active") {
    return effectiveTriageState(row, nowMs) === "active"
  }
  const normalized = (row.harness ?? "").trim().toLowerCase()
  if (filter === "antigravity") {
    return normalized.includes("antigravity") || normalized === "agy"
  }
  if (filter === "psionic") {
    if (normalized.length === 0) return true
    return normalized.includes("psionic") || normalized.includes("openagents")
  }
  return true
}

export function filterInboxRowsByHarness<TRow extends InboxRowTelemetry>(
  rows: ReadonlyArray<TRow>,
  filter: InboxHarnessFilter,
  nowMs = Date.now()
): ReadonlyArray<TRow> {
  if (filter === "all") return rows
  return rows.filter((row) => matchesInboxHarnessFilter(row, filter, nowMs))
}

export function filterLocalHarnessesByHarness(
  rows: ReadonlyArray<LocalHarnessRowView>,
  filter: InboxHarnessFilter
): ReadonlyArray<LocalHarnessRowView> {
  if (filter === "all") return rows
  if (filter === "active") return []
  return rows.filter((row) => {
    const normalized = row.harness.trim().toLowerCase()
    if (filter === "antigravity") {
      return normalized.includes("antigravity") || normalized === "agy"
    }
    if (filter === "psionic") {
      return normalized.includes("psionic") || normalized.includes("openagents")
    }
    return true
  })
}

// ---------------------------------------------------------------------------
// GH-15062 — ShiftGuard Spatial Stability State Machine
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
 * High-signal exception: rows entering `Needs input` (`waiting_approval`,
 * non-empty `pendingApprovals`, or `error`) surface immediately ahead of locked rows.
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
// GH-15062 — Timed Snooze Auto-Wake
// ---------------------------------------------------------------------------

export interface SnoozeWakeResult<TRow extends InboxRowTelemetry> {
  readonly rows: ReadonlyArray<TRow>
  readonly wokeKeys: ReadonlyArray<string>
}

/**
 * Automatically wakes `snoozed` rows back to `active` when:
 * 1. `snoozedUntilMs` has elapsed (`nowMs >= snoozedUntilMs`), or
 * 2. an incoming approval / `Needs input` / error event arrives on that session.
 */
export function applySnoozeAutoWake<TRow extends InboxRowTelemetry>(
  rows: ReadonlyArray<TRow>,
  nowMs = Date.now()
): SnoozeWakeResult<TRow> {
  const wokeKeys: Array<string> = []
  let changed = false

  const nextRows = rows.map((row) => {
    if (effectiveTriageState(row, nowMs) !== "snoozed") return row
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
// GH-15062 — Shelf Partitioning (3-Form Inbox Hierarchy)
// ---------------------------------------------------------------------------

export interface PartitionInboxShelvesOptions {
  readonly showArchived?: boolean | undefined
  readonly nowMs?: number | undefined
  readonly autoSettleIdleMs?: number | undefined
  readonly shiftGuard?: ShiftGuard | undefined
}

function needsInputPriority(row: InboxRowTelemetry): number {
  const tag = resolveNeedsInputTag(row)
  if (tag === "Approval") return 0
  if (tag === "Question") return 1
  if (tag === "Plan") return 2
  if (tag === "Error") return 3
  return 4
}

export function partitionInboxShelves<TRow extends InboxRowTelemetry>(
  rows: ReadonlyArray<TRow>,
  localHarnesses: ReadonlyArray<LocalHarnessRowView> = [],
  options: PartitionInboxShelvesOptions = {}
): ReadonlyArray<InboxShelf<TRow>> {
  const nowMs = options.nowMs ?? Date.now()
  const autoSettleIdleMs = options.autoSettleIdleMs ?? DEFAULT_AUTO_SETTLE_IDLE_MS
  const { rows: awakeRows } = applySnoozeAutoWake(rows, nowMs)

  const needsInput: Array<TRow> = []
  const active: Array<TRow> = []
  const snoozed: Array<TRow> = []
  const settled: Array<TRow> = []
  const archived: Array<TRow> = []

  for (const row of awakeRows) {
    const state = effectiveTriageState(row, nowMs, autoSettleIdleMs)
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

  needsInput.sort(
    (a, b) =>
      needsInputPriority(a) - needsInputPriority(b) ||
      resolveRowUpdatedAtMs(b) - resolveRowUpdatedAtMs(a) ||
      rowStableKey(a).localeCompare(rowStableKey(b))
  )

  const orderedActive = options.shiftGuard
    ? options.shiftGuard.orderRows(active, nowMs)
    : active

  snoozed.sort(
    (a, b) =>
      (a.snoozedUntilMs ?? Number.MAX_SAFE_INTEGER) -
        (b.snoozedUntilMs ?? Number.MAX_SAFE_INTEGER) ||
      rowStableKey(a).localeCompare(rowStableKey(b))
  )

  settled.sort(
    (a, b) =>
      (b.settledAtMs ?? resolveRowUpdatedAtMs(b)) -
        (a.settledAtMs ?? resolveRowUpdatedAtMs(a)) ||
      rowStableKey(a).localeCompare(rowStableKey(b))
  )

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
      ringTone: needsInput.some((r) => r.status === "error" && r.pendingApprovals.length === 0)
        ? "alert"
        : "warn",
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
    ringState: orderedActive.some((r) => r.status === "running") ? "working" : "semantic",
    ringTone: orderedActive.some((r) => r.status === "running") ? undefined : "info",
    rows: orderedActive,
    localHarnesses: [],
    count: orderedActive.length,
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
      ringState: "idle",
      rows: settled,
      localHarnesses: [],
      count: settled.length,
      collapsible: true,
      defaultCollapsed: false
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
      defaultCollapsed: true
    })
  }

  return shelves
}

// ---------------------------------------------------------------------------
// GH-15062 — Swipe Triage Actions & Undo Banner State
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
        kind: "restore",
        label: "Active",
        swipeDirection: "right",
        maxScrollableAmount: 96
      },
      {
        kind: "archive",
        label: "Archive",
        swipeDirection: "left",
        maxScrollableAmount: 96
      }
    ]
  }
  if (triageState === "snoozed") {
    return [
      {
        kind: "restore",
        label: "Wake",
        swipeDirection: "right",
        maxScrollableAmount: 96
      },
      {
        kind: "archive",
        label: "Archive",
        swipeDirection: "left",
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
  readonly previousHadOverride?: boolean | undefined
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

    const prevState = effectiveTriageState(row, nowMs)
    const prevHadOverride = row.triageState !== undefined
    const prevSnoozed = row.snoozedUntilMs

    let nextState: InboxTriageState = "active"
    let nextSnoozed: number | undefined
    let nextSettledAtMs: number | undefined = row.settledAtMs

    if (action === "settle") {
      nextState = "settled"
      nextSettledAtMs = nowMs
    } else if (action === "snooze") {
      nextState = "snoozed"
      nextSnoozed = nowMs + Math.max(1_000, snoozeDurationMs)
    } else if (action === "archive") {
      nextState = "archived"
    } else {
      nextState = "active"
      nextSettledAtMs = undefined
    }

    undoState = {
      rowKey: key,
      sessionId: row.sessionId,
      hostId: row.hostId,
      title: row.title,
      action,
      previousTriageState: prevState,
      previousHadOverride: prevHadOverride,
      previousSnoozedUntilMs: prevSnoozed,
      expiresAtMs: nowMs + UNDO_BANNER_TTL_MS
    }

    return {
      ...row,
      triageState: nextState,
      snoozedUntilMs: nextSnoozed,
      settledAtMs: nextSettledAtMs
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
      triageState:
        undoState.previousHadOverride === false ? undefined : undoState.previousTriageState,
      snoozedUntilMs: undoState.previousSnoozedUntilMs
    }
  })
}

export function isUndoBannerVisible(undoState: UndoTriageState | null, nowMs = Date.now()): boolean {
  return undoState !== null && nowMs < undoState.expiresAtMs
}

// ---------------------------------------------------------------------------
// GH-15064 — Full-Text Search Fan-Out, Local Mirror Filter & Bulk Archive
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
// GH-15064 — Bulk Archive / Unarchive Selection Helpers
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
  if (hours < 24) return `${hours}h`
  const days = Math.floor(hours / 24)
  return `${days}d`
}

export function formatRelativeAgeCompact(
  row: Pick<InboxRowTelemetry, "updatedAt" | "updatedAtMs">,
  nowMs = Date.now()
): string {
  const ts = resolveRowUpdatedAtMs(row)
  if (ts > 0) {
    const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1_000))
    if (diffSec < 60) return `${diffSec}s`
    const mins = Math.floor(diffSec / 60)
    if (mins < 60) return `${mins}m`
    const hours = Math.floor(mins / 60)
    if (hours < 24) return `${hours}h`
    const days = Math.floor(hours / 24)
    return `${days}d`
  }
  const raw = row.updatedAt.trim()
  if (!raw) return ""
  if (/^just now$/i.test(raw)) return "now"
  if (/^\d+[smhd]$/.test(raw)) return raw
  return ""
}

export function formatWakeTimeCompact(
  snoozedUntilMs: number | undefined,
  nowMs = Date.now()
): string {
  if (snoozedUntilMs === undefined || !Number.isFinite(snoozedUntilMs)) return ""
  const remSec = Math.max(0, Math.ceil((snoozedUntilMs - nowMs) / 1_000))
  if (remSec < 60) return "soon"
  const mins = Math.ceil(remSec / 60)
  if (mins < 60) return `${mins}m`
  const hours = Math.round(mins / 60)
  if (hours < 24) return `${hours}h`
  const days = Math.round(hours / 24)
  return `${days}d`
}

export function extractRepoLabel(cwd: string, repoName?: string | undefined): string {
  const explicit = repoName?.trim()
  if (explicit) return explicit
  const clean = cwd.trim().replace(/[\\/]+$/, "")
  if (!clean || clean === "cloud-sandbox") return ""
  const parts = clean.split(/[\\/]/).filter((p) => p.length > 0)
  return parts[parts.length - 1] ?? ""
}

export function formatVisibleBranch(gitBranch: string | undefined): string {
  const clean = gitBranch?.trim() ?? ""
  if (!clean) return ""
  if (AUTO_WORKTREE_BRANCH_RE.test(clean)) return ""
  return clean
}

export function formatRowHostBadge(
  row: Pick<InboxRowTelemetry, "hostName" | "sourceKind" | "harness">
): string {
  const cleanHost = row.hostName.replace(/\.local$/i, "").trim()
  if (row.sourceKind === "cloud_mirror") {
    return `${cleanHost} · Sleeping`
  }
  if (row.sourceKind === "cloud_sandbox") {
    return "Cloud"
  }
  if (row.harness && row.harness.trim().length > 0 && row.harness !== "psionic-code") {
    return row.harness.trim()
  }
  return cleanHost
}

function undoActionLabel(action: SwipeTriageActionKind): string {
  if (action === "settle") return "Settled"
  if (action === "snooze") return "Snoozed"
  if (action === "archive") return "Archived"
  return "Restored"
}

// ---------------------------------------------------------------------------
// Pure-Token UI Rendering Helpers (Psionic Pure-OLED / Darklit v2)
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
    row.status === "running"
      ? formatElapsedCompact(row.runStartedAtMs ?? resolveRowUpdatedAtMs(row), nowMs)
      : ""
  const branch = formatVisibleBranch(row.gitBranch)

  if (!branch && !hasDiff && !elapsed) return null

  return h.div
    .class("pm-inbox-row-meta")
    .attrs({ "data-testid": `inbox-row-meta-${row.sessionId}` })
    .children(
      branch ? h.span.class("pm-inbox-branch").children(branch) : null,
      elapsed ? h.span.class("pm-inbox-elapsed").children(elapsed) : null,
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

export interface ActiveInboxCardOptions<Msg> {
  readonly row: InboxRowTelemetry
  readonly onSelect: Msg
  readonly mainTestId: string
  readonly selected?: boolean | undefined
  readonly nowMs?: number | undefined
}

/**
 * Form 1 (Active card): Rich, scannable 2-line card for `Needs input` and `Active` rows.
 * - Line 1: status indicator (cyan spinner when running, amber ring when waiting, alert ring
 *   on error, green ring when ready to review) + Title + right-aligned action tag & timer/age.
 * - Line 2: repo / worktree or branch + subtle host/harness label + Psionic Mono `+adds -dels`.
 */
export function renderActiveInboxCard<Msg>(
  h: Html.H<Msg>,
  options: ActiveInboxCardOptions<Msg>
) {
  const { row } = options
  const nowMs = options.nowMs ?? Date.now()
  const needsInputTag = resolveNeedsInputTag(row)
  const isError = needsInputTag === "Error"
  const isRunning = row.status === "running" && needsInputTag === null
  const repo = extractRepoLabel(row.cwd, row.repoName)
  const branch = formatVisibleBranch(row.gitBranch)
  const hostBadge = formatRowHostBadge(row)
  const adds = row.diffAdditions ?? 0
  const dels = row.diffDeletions ?? 0
  const hasDiff = adds > 0 || dels > 0

  const timeLabel = isRunning
    ? formatElapsedCompact(row.runStartedAtMs ?? resolveRowUpdatedAtMs(row), nowMs)
    : formatRelativeAgeCompact(row, nowMs)

  const statusIndicator = isRunning
    ? ArcadeActivityIndicator(h, {
        type: "small",
        size: 16,
        strokeWidth: 2,
        label: "Working",
        testId: `inbox-row-spinner-${row.sessionId}`
      })
    : RingGlyph(h, {
        state: "semantic",
        tone: isError ? "alert" : needsInputTag !== null ? "warn" : "ok",
        size: 12,
        decorative: true
      })

  const cardClasses = [
    "pm-inbox-card",
    needsInputTag !== null ? "pm-inbox-card-attention" : "",
    isError ? "pm-inbox-card-error" : "",
    isRunning ? "pm-inbox-card-running" : ""
  ]
    .filter((c) => c.length > 0)
    .join(" ")

  const metaParts: Array<string> = []
  if (repo) metaParts.push(repo)
  if (hostBadge) metaParts.push(hostBadge)
  if (branch) metaParts.push(branch)

  return h.div
    .class("pm-inbox-card-shell")
    .attrs({
      "data-card-state":
        isError ? "error" : needsInputTag !== null ? "attention" : isRunning ? "running" : "ready",
      "data-selected": options.selected ? "true" : undefined
    })
    .children(
      h.button
        .class(cardClasses)
        .attrs({
          type: "button",
          "data-testid": options.mainTestId
        })
        .on("click", options.onSelect)
        .children(
          h.div.class("pm-inbox-card-line1").children(
            h.span.class("pm-inbox-status-slot").children(statusIndicator),
            h.span.class("pm-inbox-card-title").children(row.title),
            h.span.class("pm-inbox-card-right").children(
              needsInputTag !== null
                ? h.span
                    .class("pm-inbox-action-tag")
                    .attrs({
                      "data-tone": isError ? "alert" : "warn",
                      "data-testid": `inbox-row-tag-${row.sessionId}`
                    })
                    .children(needsInputTag)
                : null,
              timeLabel
                ? h.span
                    .class("pm-inbox-card-time")
                    .attrs({ "data-running": isRunning ? "true" : undefined })
                    .children(timeLabel)
                : null
            )
          ),
          h.div.class("pm-inbox-card-line2").children(
            h.span.class("pm-inbox-card-meta-left").children(
              ...metaParts.flatMap((part, idx) => {
                const nodes = []
                if (idx > 0) {
                  nodes.push(
                    h.span
                      .key(`sep-${idx}`)
                      .class("pm-inbox-meta-sep")
                      .attrs({ "aria-hidden": "true" })
                      .children("·")
                  )
                }
                nodes.push(
                  h.span
                    .key(`part-${idx}`)
                    .class(idx === 0 && repo ? "pm-inbox-repo" : "pm-inbox-meta-part")
                    .children(part)
                )
                return nodes
              })
            ),
            hasDiff
              ? h.span
                  .class("pm-mono-diff pm-inbox-card-diff")
                  .attrs({ "data-testid": `inbox-row-diff-${row.sessionId}` })
                  .children(
                    adds > 0 ? h.span.class("pm-diff-add").children(`+${adds}`) : null,
                    adds > 0 && dels > 0 ? " " : null,
                    dels > 0 ? h.span.class("pm-diff-del").children(`-${dels}`) : null
                  )
              : null
          )
        )
    )
}

export interface CompactSnoozedRowOptions<Msg> {
  readonly row: InboxRowTelemetry
  readonly onSelect: Msg
  readonly onWake: Msg
  readonly mainTestId: string
  readonly nowMs?: number | undefined
}

/**
 * Form 2 (Snoozed row): Compact single-line Snoozed row with wake time, host,
 * and 1-tap `Wake` action (in addition to swipe-to-wake).
 */
export function renderCompactSnoozedRow<Msg>(
  h: Html.H<Msg>,
  options: CompactSnoozedRowOptions<Msg>
) {
  const { row } = options
  const nowMs = options.nowMs ?? Date.now()
  const wakeLabel = formatWakeTimeCompact(row.snoozedUntilMs, nowMs)
  const hostBadge = formatRowHostBadge(row)

  return h.div
    .class("pm-inbox-compact-row pm-inbox-compact-snoozed")
    .attrs({ "data-testid": `inbox-snoozed-row-${row.sessionId}` })
    .children(
      h.button
        .class("pm-inbox-compact-main")
        .attrs({
          type: "button",
          "data-testid": options.mainTestId
        })
        .on("click", options.onSelect)
        .children(
          RingGlyph(h, { state: "semantic", tone: "info", size: 10, decorative: true }),
          h.span.class("pm-inbox-compact-title").children(row.title),
          h.span.class("pm-inbox-compact-meta").children(
            wakeLabel ? h.span.class("pm-inbox-wake-time").children(wakeLabel) : null,
            hostBadge ? h.span.class("pm-inbox-compact-secondary").children(hostBadge) : null
          )
        ),
      ArcadeButton(h, {
        preset: "hud",
        size: "xs",
        onClick: options.onWake,
        testId: `wake-snoozed-${row.sessionId}`,
        attrs: { "data-variant": "ghost" },
        text: "Wake"
      })
    )
}

export interface CompactSettledRowOptions<Msg> {
  readonly row: InboxRowTelemetry
  readonly onSelect: Msg
  readonly mainTestId: string
  readonly selected?: boolean | undefined
  readonly nowMs?: number | undefined
}

/**
 * Form 3 (Settled row): Compact, lower-contrast 1-line Settled / Archived row
 * (`title + muted repo/status + relative age`) so active cards stand out unmistakably.
 */
export function renderCompactSettledRow<Msg>(
  h: Html.H<Msg>,
  options: CompactSettledRowOptions<Msg>
) {
  const { row } = options
  const nowMs = options.nowMs ?? Date.now()
  const repo = extractRepoLabel(row.cwd, row.repoName)
  const secondary =
    row.sourceKind === "cloud_mirror"
      ? `${row.hostName} · Sleeping`
      : row.sourceKind === "cloud_sandbox"
        ? "Cloud"
        : repo || row.hostName
  const ageLabel = formatRelativeAgeCompact(row, nowMs)

  return h.div
    .class("pm-inbox-compact-row pm-inbox-compact-settled")
    .attrs({
      "data-selected": options.selected ? "true" : undefined,
      "data-testid": `inbox-settled-row-${row.sessionId}`
    })
    .children(
      h.button
        .class("pm-inbox-compact-main")
        .attrs({
          type: "button",
          "data-testid": options.mainTestId
        })
        .on("click", options.onSelect)
        .children(
          h.span.class("pm-inbox-compact-title").children(row.title),
          h.span.class("pm-inbox-compact-meta").children(
            secondary ? h.span.class("pm-inbox-compact-secondary").children(secondary) : null,
            ageLabel ? h.span.class("pm-inbox-compact-age").children(ageLabel) : null
          )
        )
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
    h.span.class("pm-inbox-shelf-label").children(shelf.title)
  )
  const rightMeta = h.span.class("pm-inbox-shelf-right").children(
    h.span.class("pm-inbox-shelf-count").children(String(shelf.count)),
    shelf.collapsible && options.onToggle !== undefined
      ? h.span
          .class("pm-inbox-shelf-chevron")
          .attrs({ "aria-hidden": "true" })
          .children(options.collapsed ? "▸" : "▾")
      : null
  )

  if (shelf.collapsible && options.onToggle !== undefined) {
    return h.button
      .class("pm-inbox-shelf-header pm-inbox-shelf-toggle")
      .attrs({
        type: "button",
        "aria-expanded": options.collapsed ? "false" : "true",
        "data-shelf-id": shelf.id,
        "data-collapsed": options.collapsed ? "true" : "false",
        "data-testid": `inbox-shelf-header-${shelf.id}`
      })
      .on("click", options.onToggle)
      .children(headerContent, rightMeta)
  }

  return h.div
    .class("pm-inbox-shelf-header")
    .attrs({
      "data-shelf-id": shelf.id,
      "data-testid": `inbox-shelf-header-${shelf.id}`
    })
    .children(headerContent, rightMeta)
}

export function renderSettledShowMoreButton<Msg>(
  h: Html.H<Msg>,
  remainingCount: number,
  onShowMore: Msg
) {
  if (remainingCount <= 0) return null
  return h.button
    .class("pm-inbox-show-more")
    .attrs({
      type: "button",
      "data-testid": "inbox-settled-show-more-btn"
    })
    .on("click", onShowMore)
    .children(
      InlinePair(h, {
        primary: "Show more",
        muted: String(remainingCount)
      })
    )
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

export interface InboxSearchBarOptions<Msg, R = never> {
  readonly query: string
  readonly searching?: boolean | undefined
  readonly showArchived?: boolean | undefined
  readonly showArchivedButton?: boolean | undefined
  readonly trailingAction?: UiSlot<Msg, R> | undefined
  readonly onInput: (value: string) => Msg
  readonly onClear: Msg
  readonly onToggleArchived: Msg
}

export function renderInboxSearchBar<Msg, R = never>(
  h: Html.H<Msg>,
  options: InboxSearchBarOptions<Msg, R>
) {
  const showArchivedBtn =
    options.showArchivedButton ?? (options.trailingAction === undefined || options.showArchived === true)
  return h.div
    .class("pm-inbox-search-bar")
    .attrs({ "data-testid": "inbox-search-bar" })
    .children(
      h.div.class("pm-inbox-search-field").children(
        h.span.class("pm-inbox-search-icon").attrs({ "aria-hidden": "true" }).children(
          h.svg
            .attrs({
              width: "14",
              height: "14",
              viewBox: "0 0 24 24",
              fill: "none",
              stroke: "currentColor",
              "stroke-width": "2",
              "stroke-linecap": "round",
              "stroke-linejoin": "round",
              "aria-hidden": "true"
            })
            .children(
              h.circle.attrs({ cx: "11", cy: "11", r: "7" }),
              h.path.attrs({ d: "m21 21-4.3-4.3" })
            )
        ),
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
          .on("input", (event) => options.onInput(event.value))
      ),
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
      showArchivedBtn
        ? ArcadeButton(h, {
            preset: "hud",
            size: "sm",
            loading: options.searching,
            selected: options.showArchived,
            onClick: options.onToggleArchived,
            testId: "inbox-archived-toggle-btn",
            attrs: {
              "data-variant": "ghost",
              "aria-pressed": options.showArchived ? "true" : "false"
            },
            text: options.showArchived ? "Inbox" : "Archived"
          })
        : null,
      options.trailingAction ?? null
    )
}

export interface InboxHarnessFilterStripOptions<Msg, R = never> {
  readonly activeFilter: InboxHarnessFilter
  readonly onSelectFilter: (filter: InboxHarnessFilter) => Msg
  readonly trailingChips?: ReadonlyArray<UiSlot<Msg, R>> | undefined
}

export function renderInboxHarnessFilterStrip<Msg, R = never>(
  h: Html.H<Msg>,
  options: InboxHarnessFilterStripOptions<Msg, R>
) {
  const hasTrailing = (options.trailingChips?.length ?? 0) > 0
  return h.div
    .class("pm-inbox-filter-strip")
    .attrs({
      role: "tablist",
      "aria-label": "Filter threads",
      "data-testid": "inbox-harness-filter-strip"
    })
    .children(
      ...INBOX_HARNESS_FILTER_OPTIONS.map((opt) => {
        const isActive = options.activeFilter === opt.id
        return h.button
          .key(`harness-filter-${opt.id}`)
          .class("pm-inbox-filter-chip")
          .attrs({
            type: "button",
            role: "tab",
            "aria-selected": isActive ? "true" : "false",
            "data-active": isActive ? "true" : "false",
            "data-testid": `inbox-filter-chip-${opt.id}`
          })
          .on("click", () => options.onSelectFilter(opt.id))
          .children(opt.label)
      }),
      hasTrailing
        ? h.span.class("pm-inbox-filter-sep").attrs({ "aria-hidden": "true" })
        : null,
      ...(options.trailingChips ?? [])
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
      snippet.match ? h.mark.class("pm-search-match").children(snippet.match) : null,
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
  readonly className?: string | undefined
  readonly children: Parameters<typeof ArcadeSwipeableItem<Msg>>[1]["children"]
}

export function renderSwipeableInboxRow<Msg>(
  h: Html.H<Msg>,
  options: SwipeableInboxRowOptions<Msg>
) {
  const cls = options.className ? `pm-inbox-swipe ${options.className}` : "pm-inbox-swipe"
  return ArcadeSwipeableItem(h, {
    key: options.key,
    className: cls,
    swipeDirection: options.action.swipeDirection,
    maxScrollableAmount: options.action.maxScrollableAmount,
    actionLabel: options.action.label,
    disabled: options.disabled,
    onSwipeComplete: options.onSwipeComplete,
    testId: `inbox-swipe-${options.row.sessionId}`,
    children: options.children
  })
}
