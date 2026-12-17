/**
 * Layer 7 — Non-blocking 4-tier priority Toast Queue controller & OpenTUI renderer.
 *
 * Implements R2-09 / S3-44 / S1-46:
 * - 4 priority tiers (`immediate` > `high` > `medium` > `low`) mapped cleanly
 *   onto semantic severities (`error`, `warning`, `success`, `info`)
 * - Key-based deduplication & folding (`×N` badge or in-place replace)
 * - Priority preemption with remaining-duration preservation for lower-tier toasts
 * - Deterministic auto-dismiss timers with injectable clock/timer hooks and clean `dispose()`
 */
import {
  BoxRenderable,
  StyledText,
  TextRenderable,
  bold,
  dim,
  fg,
  type CliRenderer,
  type TextChunk
} from "@opentui/core"
import type { PsionicThemeTokens } from "./theme.ts"

export type ToastTier = "info" | "success" | "warning" | "error"
export type ToastPriority = "low" | "medium" | "high" | "immediate"
export type ToastDedupeMode = "fold" | "replace"

export const TOAST_PRIORITY_RANK: Readonly<Record<ToastPriority, number>> = {
  low: 0,
  medium: 1,
  high: 2,
  immediate: 3
}

export const DEFAULT_TOAST_DURATION_MS: Readonly<Record<ToastPriority, number>> = {
  low: 5_000,
  medium: 5_000,
  high: 8_000,
  immediate: 8_000
}

export const DEFAULT_TIER_PRIORITY: Readonly<Record<ToastTier, ToastPriority>> = {
  info: "low",
  success: "medium",
  warning: "high",
  error: "immediate"
}

export interface ToastInput {
  readonly message: string
  readonly tier?: ToastTier | undefined
  readonly priority?: ToastPriority | undefined
  /** Deduplication key: matching active/queued toasts fold or replace instead of duplicating. */
  readonly key?: string | undefined
  /** How duplicate keys merge: `"fold"` (increment count, default) or `"replace"`. */
  readonly dedupeMode?: ToastDedupeMode | undefined
  /** Auto-dismiss timeout in ms (`0` or `persistent: true` disables auto-dismiss). */
  readonly durationMs?: number | undefined
  readonly persistent?: boolean | undefined
  /** Optional muted right-side hint (e.g. `"ctrl+o"`, `"/mcp"`). */
  readonly actionHint?: string | undefined
}

export interface ActiveToast {
  readonly id: string
  readonly key?: string | undefined
  readonly message: string
  readonly tier: ToastTier
  readonly priority: ToastPriority
  readonly count: number
  readonly durationMs: number
  readonly remainingMs: number
  readonly persistent: boolean
  readonly actionHint?: string | undefined
  readonly createdAt: number
  readonly updatedAt: number
}

export interface ToastQueueSnapshot {
  readonly active: ActiveToast | undefined
  readonly queued: ReadonlyArray<ActiveToast>
  readonly totalCount: number
}

export type ToastQueueListener = (snapshot: ToastQueueSnapshot) => void

export interface ToastQueueOptions {
  /** Maximum number of queued + active toasts retained (default: 32). */
  readonly maxQueueSize?: number | undefined
  /** Optional default duration overrides per priority tier. */
  readonly defaultDurationsMs?: Partial<Record<ToastPriority, number>> | undefined
  /** Optional deterministic clock override for tests. */
  readonly now?: (() => number) | undefined
  /** Optional timer scheduler overrides for tests. */
  readonly setTimer?: ((fn: () => void, ms: number) => unknown) | undefined
  readonly clearTimer?: ((handle: unknown) => void) | undefined
}

interface InternalToastEntry {
  readonly id: string
  readonly key?: string | undefined
  message: string
  tier: ToastTier
  priority: ToastPriority
  count: number
  durationMs: number
  remainingMs: number
  persistent: boolean
  actionHint?: string | undefined
  readonly createdAt: number
  updatedAt: number
  readonly seq: number
  startedAt?: number | undefined
}

function toPublicToast(entry: InternalToastEntry, now: number): ActiveToast {
  const remainingMs =
    entry.persistent || entry.durationMs <= 0
      ? 0
      : entry.startedAt !== undefined
        ? Math.max(0, entry.remainingMs - Math.max(0, now - entry.startedAt))
        : entry.remainingMs
  return {
    id: entry.id,
    ...(entry.key !== undefined ? { key: entry.key } : {}),
    message: entry.message,
    tier: entry.tier,
    priority: entry.priority,
    count: entry.count,
    durationMs: entry.durationMs,
    remainingMs,
    persistent: entry.persistent,
    ...(entry.actionHint !== undefined ? { actionHint: entry.actionHint } : {}),
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt
  }
}

/**
 * Non-blocking 4-tier priority toast queue decoupled from active spinner text
 * and permanent transcript scrollback.
 */
export class ToastQueueController {
  private readonly maxQueueSize: number
  private readonly defaultDurations: Readonly<Record<ToastPriority, number>>
  private readonly nowFn: () => number
  private readonly setTimerFn: (fn: () => void, ms: number) => unknown
  private readonly clearTimerFn: (handle: unknown) => void

  private active: InternalToastEntry | undefined
  private readonly pending: Array<InternalToastEntry> = []
  private readonly listeners = new Set<ToastQueueListener>()
  private activeTimer: unknown
  private seq = 0
  private disposed = false

  constructor(options: ToastQueueOptions = {}) {
    this.maxQueueSize = Math.max(1, Math.floor(options.maxQueueSize ?? 32))
    this.defaultDurations = {
      low: Math.max(0, options.defaultDurationsMs?.low ?? DEFAULT_TOAST_DURATION_MS.low),
      medium: Math.max(0, options.defaultDurationsMs?.medium ?? DEFAULT_TOAST_DURATION_MS.medium),
      high: Math.max(0, options.defaultDurationsMs?.high ?? DEFAULT_TOAST_DURATION_MS.high),
      immediate: Math.max(
        0,
        options.defaultDurationsMs?.immediate ?? DEFAULT_TOAST_DURATION_MS.immediate
      )
    }
    this.nowFn = options.now ?? (() => Date.now())
    this.setTimerFn = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
    this.clearTimerFn =
      options.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>))
  }

  private clearActiveTimer(): void {
    if (this.activeTimer !== undefined) {
      this.clearTimerFn(this.activeTimer)
      this.activeTimer = undefined
    }
  }

  private sortPending(): void {
    this.pending.sort((a, b) => {
      const prioDiff = TOAST_PRIORITY_RANK[b.priority] - TOAST_PRIORITY_RANK[a.priority]
      if (prioDiff !== 0) return prioDiff
      return a.seq - b.seq
    })
  }

  private emit(): void {
    if (this.listeners.size === 0) return
    const snapshot = this.getSnapshot()
    for (const listener of this.listeners) {
      try {
        listener(snapshot)
      } catch {
        // Never allow listener errors to disrupt toast queue state
      }
    }
  }

  private armActiveTimer(): void {
    this.clearActiveTimer()
    const current = this.active
    if (!current || this.disposed) return
    if (current.persistent || current.durationMs <= 0) {
      current.startedAt = undefined
      return
    }
    const waitMs = Math.max(1, current.remainingMs)
    current.startedAt = this.nowFn()
    const activeId = current.id
    this.activeTimer = this.setTimerFn(() => {
      this.activeTimer = undefined
      if (this.disposed) return
      if (this.active?.id === activeId) {
        this.active = undefined
        this.promoteNext()
        this.emit()
      }
    }, waitMs)
  }

  private pauseActiveForPreemption(): void {
    const current = this.active
    if (!current) return
    const now = this.nowFn()
    this.clearActiveTimer()
    if (!current.persistent && current.durationMs > 0 && current.startedAt !== undefined) {
      const elapsed = Math.max(0, now - current.startedAt)
      current.remainingMs = Math.max(0, current.remainingMs - elapsed)
    }
    current.startedAt = undefined
    this.active = undefined
    if (current.persistent || current.durationMs <= 0 || current.remainingMs > 0) {
      this.pending.push(current)
      this.sortPending()
    }
  }

  private promoteNext(): void {
    if (this.active !== undefined || this.pending.length === 0) return
    this.sortPending()
    const next = this.pending.shift()
    if (!next) return
    this.active = next
    this.armActiveTimer()
  }

  private enforceMaxQueueSize(): void {
    const maxPending = Math.max(0, this.maxQueueSize - (this.active ? 1 : 0))
    if (this.pending.length <= maxPending) return
    this.sortPending()
    // Drop lowest-priority tail entries first
    this.pending.length = maxPending
  }

  private resolveDuration(priority: ToastPriority, input: ToastInput): {
    readonly durationMs: number
    readonly persistent: boolean
  } {
    if (input.persistent === true || input.durationMs === 0) {
      return { durationMs: 0, persistent: true }
    }
    const resolved =
      input.durationMs !== undefined
        ? Math.max(1, Math.floor(input.durationMs))
        : this.defaultDurations[priority]
    if (resolved <= 0) {
      return { durationMs: 0, persistent: true }
    }
    return { durationMs: resolved, persistent: false }
  }

  /**
   * Push a toast onto the priority queue.
   * Matching `key` deduplicates/folds in place and refreshes the auto-dismiss timer.
   */
  push(input: ToastInput): ActiveToast {
    const now = this.nowFn()
    const tier: ToastTier = input.tier ?? "info"
    const priority: ToastPriority = input.priority ?? DEFAULT_TIER_PRIORITY[tier]
    const message = input.message.trim()
    const dedupeMode: ToastDedupeMode = input.dedupeMode ?? "fold"
    const key = input.key !== undefined && input.key.trim().length > 0 ? input.key.trim() : undefined
    const { durationMs, persistent } = this.resolveDuration(priority, input)

    if (this.disposed) {
      return {
        id: "toast-disposed",
        ...(key !== undefined ? { key } : {}),
        message,
        tier,
        priority,
        count: 1,
        durationMs,
        remainingMs: durationMs,
        persistent,
        ...(input.actionHint !== undefined ? { actionHint: input.actionHint } : {}),
        createdAt: now,
        updatedAt: now
      }
    }

    // 1. Check active toast for key deduplication
    if (key !== undefined && this.active?.key === key) {
      const target = this.active
      target.message = message
      target.tier = tier
      if (TOAST_PRIORITY_RANK[priority] > TOAST_PRIORITY_RANK[target.priority]) {
        target.priority = priority
      }
      target.count = dedupeMode === "fold" ? target.count + 1 : 1
      target.durationMs = durationMs
      target.remainingMs = durationMs
      target.persistent = persistent
      target.actionHint = input.actionHint
      target.updatedAt = now
      this.armActiveTimer()
      this.emit()
      return toPublicToast(target, now)
    }

    // 2. Check pending queue for key deduplication
    if (key !== undefined) {
      const existingIdx = this.pending.findIndex((entry) => entry.key === key)
      if (existingIdx >= 0) {
        const target = this.pending[existingIdx]!
        target.message = message
        target.tier = tier
        if (TOAST_PRIORITY_RANK[priority] > TOAST_PRIORITY_RANK[target.priority]) {
          target.priority = priority
        }
        target.count = dedupeMode === "fold" ? target.count + 1 : 1
        target.durationMs = durationMs
        target.remainingMs = durationMs
        target.persistent = persistent
        target.actionHint = input.actionHint
        target.updatedAt = now

        if (
          this.active !== undefined &&
          TOAST_PRIORITY_RANK[target.priority] > TOAST_PRIORITY_RANK[this.active.priority]
        ) {
          this.pending.splice(existingIdx, 1)
          this.pauseActiveForPreemption()
          this.active = target
          this.armActiveTimer()
          this.enforceMaxQueueSize()
        } else {
          this.sortPending()
        }
        this.emit()
        return toPublicToast(target, now)
      }
    }

    // 3. Create new toast entry
    this.seq += 1
    const entry: InternalToastEntry = {
      id: `toast-${this.seq}`,
      ...(key !== undefined ? { key } : {}),
      message,
      tier,
      priority,
      count: 1,
      durationMs,
      remainingMs: durationMs,
      persistent,
      ...(input.actionHint !== undefined ? { actionHint: input.actionHint } : {}),
      createdAt: now,
      updatedAt: now,
      seq: this.seq
    }

    if (this.active === undefined) {
      this.active = entry
      this.armActiveTimer()
    } else if (TOAST_PRIORITY_RANK[entry.priority] > TOAST_PRIORITY_RANK[this.active.priority]) {
      this.pauseActiveForPreemption()
      this.active = entry
      this.armActiveTimer()
      this.enforceMaxQueueSize()
    } else {
      this.pending.push(entry)
      this.sortPending()
      this.enforceMaxQueueSize()
    }

    this.emit()
    return toPublicToast(entry, now)
  }

  info(
    message: string,
    options: Omit<ToastInput, "message" | "tier"> = {}
  ): ActiveToast {
    return this.push({ ...options, message, tier: "info" })
  }

  success(
    message: string,
    options: Omit<ToastInput, "message" | "tier"> = {}
  ): ActiveToast {
    return this.push({ ...options, message, tier: "success" })
  }

  warning(
    message: string,
    options: Omit<ToastInput, "message" | "tier"> = {}
  ): ActiveToast {
    return this.push({ ...options, message, tier: "warning" })
  }

  error(
    message: string,
    options: Omit<ToastInput, "message" | "tier"> = {}
  ): ActiveToast {
    return this.push({ ...options, message, tier: "error" })
  }

  /** Dismiss a toast by its `id` or deduplication `key`. */
  dismiss(idOrKey: string): boolean {
    if (this.active && (this.active.id === idOrKey || this.active.key === idOrKey)) {
      this.clearActiveTimer()
      this.active = undefined
      this.promoteNext()
      this.emit()
      return true
    }
    const idx = this.pending.findIndex((entry) => entry.id === idOrKey || entry.key === idOrKey)
    if (idx >= 0) {
      this.pending.splice(idx, 1)
      this.emit()
      return true
    }
    return false
  }

  /** Dismiss the currently visible toast and promote the next highest-priority toast. */
  dismissActive(): boolean {
    if (!this.active) return false
    this.clearActiveTimer()
    this.active = undefined
    this.promoteNext()
    this.emit()
    return true
  }

  /** Clear active and pending toasts without disposing listeners. */
  clear(): void {
    const hadAny = this.active !== undefined || this.pending.length > 0
    this.clearActiveTimer()
    this.active = undefined
    this.pending.length = 0
    if (hadAny) {
      this.emit()
    }
  }

  getActive(): ActiveToast | undefined {
    if (!this.active) return undefined
    return toPublicToast(this.active, this.nowFn())
  }

  getQueue(): ReadonlyArray<ActiveToast> {
    const now = this.nowFn()
    const list: Array<ActiveToast> = []
    if (this.active) {
      list.push(toPublicToast(this.active, now))
    }
    for (const entry of this.pending) {
      list.push(toPublicToast(entry, now))
    }
    return list
  }

  getPendingCount(): number {
    return this.pending.length
  }

  getSnapshot(): ToastQueueSnapshot {
    const now = this.nowFn()
    const active = this.active ? toPublicToast(this.active, now) : undefined
    const queued = this.pending.map((entry) => toPublicToast(entry, now))
    return {
      active,
      queued,
      totalCount: (active ? 1 : 0) + queued.length
    }
  }

  subscribe(listener: ToastQueueListener): () => void {
    if (this.disposed) return () => {}
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  isDisposed(): boolean {
    return this.disposed
  }

  /** Cleanly cancel all active timers, drop pending items, and detach all subscribers. */
  dispose(): void {
    this.disposed = true
    this.clearActiveTimer()
    this.active = undefined
    this.pending.length = 0
    this.listeners.clear()
  }
}

export function getToastTierIcon(tier: ToastTier): string {
  switch (tier) {
    case "success":
      return "✓"
    case "warning":
      return "!"
    case "error":
      return "×"
    case "info":
    default:
      return "i"
  }
}

export function getToastTierColor(tier: ToastTier, theme: PsionicThemeTokens): string {
  switch (tier) {
    case "success":
      return theme.feedback.success
    case "warning":
      return theme.feedback.warning
    case "error":
      return theme.feedback.error
    case "info":
    default:
      return theme.feedback.info
  }
}

/**
 * Format a compact single-line representation of a toast (including fold count
 * and optional queued indicator / action hint).
 */
export function formatToastDisplay(
  toast: ActiveToast,
  pendingCount: number = 0
): string {
  const icon = getToastTierIcon(toast.tier)
  const parts: Array<string> = [`${icon} ${toast.message}`]
  if (toast.count > 1) {
    parts.push(`(×${toast.count})`)
  }
  if (toast.actionHint && toast.actionHint.trim().length > 0) {
    parts.push(`· ${toast.actionHint.trim()}`)
  }
  if (pendingCount > 0) {
    parts.push(`+${pendingCount} more`)
  }
  return parts.join(" ")
}

export function buildToastStyledText(
  toast: ActiveToast,
  theme: PsionicThemeTokens,
  pendingCount: number = 0
): StyledText {
  const icon = getToastTierIcon(toast.tier)
  const color = getToastTierColor(toast.tier, theme)
  const chunks: Array<TextChunk> = [
    bold(fg(color)(icon)),
    fg(theme.text.primary)(` ${toast.message}`)
  ]
  if (toast.count > 1) {
    chunks.push(dim(fg(color)(` (×${toast.count})`)))
  }
  if (toast.actionHint && toast.actionHint.trim().length > 0) {
    chunks.push(dim(fg(theme.text.muted)(` · ${toast.actionHint.trim()}`)))
  }
  if (pendingCount > 0) {
    chunks.push(dim(fg(theme.text.subtle)(` · +${pendingCount} more`)))
  }
  return new StyledText(chunks)
}

export const TOAST_OVERLAY_Z_INDEX = 2600

/**
 * Suppress hardware terminal cursor bleed when a floating overlay covers the physical cursor cell
 * (`packages/tui/src/ui/toast.tsx:60-67`).
 */
export function suppressHardwareCursorUnderRenderable(
  renderer: CliRenderer,
  box: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
): void {
  const cursor = renderer.getCursorState()
  const x = cursor.x - 1
  const y = cursor.y - 1
  if (
    !cursor.visible ||
    x < box.x ||
    x >= box.x + box.width ||
    y < box.y ||
    y >= box.y + box.height
  ) {
    return
  }
  renderer.setCursorPosition(cursor.x, cursor.y, false)
}

export interface CreateToastRenderableOptions {
  readonly overlay?: boolean | undefined
}

/**
 * Create a 1-row non-blocking OpenTUI toast notification bar (`selectable: false`)
 * with `renderAfter` hardware-cursor bleed suppression.
 */
export function createToastRenderable(
  renderer: CliRenderer,
  theme: PsionicThemeTokens,
  toast: ActiveToast,
  pendingCount: number = 0,
  options?: CreateToastRenderableOptions
): BoxRenderable {
  const isOverlay = options?.overlay === true
  const cols = typeof renderer.width === "number" && renderer.width > 16 ? renderer.width : 80
  const box = new BoxRenderable(renderer, {
    id: `psionic-toast-${toast.id}`,
    ...(isOverlay
      ? {
          position: "absolute" as const,
          zIndex: TOAST_OVERLAY_Z_INDEX,
          top: 1,
          right: 2,
          maxWidth: Math.max(20, Math.min(60, cols - 6)),
          backgroundColor: theme.surface.userMessage,
          border: ["left", "right"] as const,
          borderStyle: "single" as const,
          borderColor: getToastTierColor(toast.tier, theme)
        }
      : {
          width: "100%" as const
        }),
    height: 1,
    paddingLeft: 1,
    paddingRight: 1,
    flexDirection: "row",
    alignItems: "center",
    renderAfter() {
      suppressHardwareCursorUnderRenderable(renderer, this)
    }
  })
  box.add(
    new TextRenderable(renderer, {
      content: buildToastStyledText(toast, theme, pendingCount),
      ...(isOverlay ? {} : { width: "100%" as const }),
      height: 1,
      truncate: true,
      selectable: false
    })
  )
  return box
}

/**
 * Configure a toast slot container as a floating `position: "absolute"` `zIndex: 2600`
 * overlay (`top: 1`, `right: 2`) with `renderAfter` cursor-bleed suppression so showing/hiding
 * toasts causes zero transcript `scrollBox` layout reflows.
 */
export function configureToastOverlayContainer(
  renderer: CliRenderer,
  container: BoxRenderable,
  theme?: PsionicThemeTokens,
  options?: { readonly host?: BoxRenderable | undefined }
): BoxRenderable {
  const targetHost =
    options?.host ??
    (container.parent?.id === "psionic-dock" && container.parent.parent instanceof BoxRenderable
      ? container.parent.parent
      : undefined)
  if (targetHost && container.parent && container.parent !== targetHost) {
    container.parent.remove(container)
    targetHost.add(container)
  }
  const cols = typeof renderer.width === "number" && renderer.width > 16 ? renderer.width : 80
  container.position = "absolute"
  container.zIndex = TOAST_OVERLAY_Z_INDEX
  container.top = 1
  container.right = 2
  container.width = Math.max(24, Math.min(60, cols - 6))
  if (theme) {
    container.backgroundColor = theme.surface.userMessage
  }
  container.renderAfter = function renderAfterToastOverlay() {
    suppressHardwareCursorUnderRenderable(renderer, this)
  }
  return container
}

/**
 * Mount a reactive `position: "absolute"` `zIndex: 2600` toast overlay layer onto `host`
 * (defaults to `renderer.root`), automatically subscribing to `toastQueue` snapshots.
 */
export function mountToastOverlayLayer(
  renderer: CliRenderer,
  toastQueue: ToastQueueController,
  getTheme: () => PsionicThemeTokens,
  options?: { readonly host?: BoxRenderable | undefined; readonly id?: string | undefined }
): { readonly container: BoxRenderable; readonly sync: () => void; readonly dispose: () => void } {
  const container = new BoxRenderable(renderer, {
    id: options?.id ?? "psionic-toast-overlay",
    position: "absolute",
    zIndex: TOAST_OVERLAY_Z_INDEX,
    top: 1,
    right: 2,
    height: 0,
    visible: false,
    flexDirection: "column",
    renderAfter() {
      suppressHardwareCursorUnderRenderable(renderer, this)
    }
  })
  const host = options?.host ?? renderer.root
  host.add(container)

  const renderSnapshot = (snapshot: ToastQueueSnapshot): void => {
    if (renderer.isDestroyed || container.isDestroyed) return
    for (const child of [...container.getChildren()]) {
      container.remove(child)
      child.destroyRecursively()
    }
    if (!snapshot.active) {
      container.visible = false
      container.height = 0
    } else {
      const theme = getTheme()
      const cols = typeof renderer.width === "number" && renderer.width > 16 ? renderer.width : 80
      container.maxWidth = Math.max(20, Math.min(60, cols - 6))
      container.backgroundColor = theme.surface.userMessage
      container.border = ["left", "right"]
      container.borderStyle = "single"
      container.borderColor = getToastTierColor(snapshot.active.tier, theme)
      container.paddingLeft = 1
      container.paddingRight = 1
      container.visible = true
      container.height = 1
      container.add(
        new TextRenderable(renderer, {
          content: buildToastStyledText(snapshot.active, theme, snapshot.queued.length),
          height: 1,
          truncate: true,
          selectable: false
        })
      )
    }
    renderer.requestRender()
  }

  const unsubscribe = toastQueue.subscribe(renderSnapshot)
  renderSnapshot(toastQueue.getSnapshot())

  const onResize = (): void => {
    if (!renderer.isDestroyed && !container.isDestroyed && container.visible) {
      renderSnapshot(toastQueue.getSnapshot())
    }
  }
  renderer.on("resize", onResize)

  return {
    container,
    sync: () => renderSnapshot(toastQueue.getSnapshot()),
    dispose: () => {
      unsubscribe()
      renderer.off("resize", onResize)
      if (!container.isDestroyed) {
        container.parent?.remove(container)
        container.destroyRecursively()
      }
    }
  }
}
