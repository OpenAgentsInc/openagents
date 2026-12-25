import { runDeterministicAndBioRedact } from "@openagentsinc/coalesce"
import type {
  MobilePickedAttachment,
  MobileSseFrameEvent
} from "@openagentsinc/shared/mobile-bridge.ts"

let monotonicCounter = 0

/**
 * Time-sortable client-minted ID (`ses_<ts>_<seq>_<rand>` / `msg_<ts>_<seq>_<rand>`).
 */
export function mintClientSortableId(prefix: "ses" | "msg" | "sse", nowMs: number = Date.now()): string {
  monotonicCounter = (monotonicCounter + 1) % 1_679_616
  const tsPart = Math.max(0, Math.floor(nowMs)).toString(36).padStart(9, "0")
  const seqPart = monotonicCounter.toString(36).padStart(4, "0")
  const randPart = Math.floor(Math.random() * 1_679_616)
    .toString(36)
    .padStart(4, "0")
  return `${prefix}_${tsPart}_${seqPart}_${randPart}`
}

/**
 * Equal-jitter exponential backoff (`delay = half + rand(0..half)`).
 */
export function computeEqualJitterDelayMs(
  attempt: number,
  randomUnit: number = Math.random(),
  baseMs: number = 500,
  capMs: number = 15_000
): number {
  const exp = Math.min(capMs, baseMs * Math.pow(2, Math.max(0, attempt)))
  const half = Math.floor(exp / 2)
  const clampedRand = Math.max(0, Math.min(1, randomUnit))
  return half + Math.floor(clampedRand * half)
}

export interface UploadedOutboxAttachment {
  readonly kind: "image" | "file"
  readonly sha256: string
  readonly fileName: string
  readonly mediaType: string
  readonly byteLength: number
  readonly storedPath: string
  readonly previewUrl: string
  readonly image?: {
    readonly mediaType: "image/png" | "image/jpeg" | "image/gif" | "image/webp"
    readonly base64Data: string
    readonly sourcePath?: string | undefined
    readonly width?: number | undefined
    readonly height?: number | undefined
  } | undefined
}

export interface OutboxPromptItem {
  readonly clientMessageId: string
  readonly hostId: string
  readonly sessionId: string
  readonly prompt: string
  readonly attachments: ReadonlyArray<MobilePickedAttachment>
  readonly isNewSession?: boolean | undefined
  readonly sessionTitle?: string | undefined
  readonly model?: string | undefined
  readonly worktreeName?: string | undefined
  readonly baseBranch?: string | undefined
  readonly useWorktree?: boolean | undefined
  readonly permissionMode?: string | undefined
  readonly reasoningEffort?: string | undefined
  readonly enqueuedAtMs: number
  sessionEnsured?: boolean | undefined
  uploadedById: Record<string, UploadedOutboxAttachment>
  activeElapsedMs: number
  attempts: number
  lastTickMs: number
  status: "queued" | "sending" | "failed"
  lastError?: string | undefined
}

export const OUTBOX_MAX_ACTIVE_RETRY_MS = 5 * 60 * 1_000
const OUTBOX_MAX_DELIVERED_DEDUPE_IDS = 512

/**
 * Idempotent 5-minute active-only `.send` outbox (`OPC-22`):
 * - Pauses elapsed retry budget while the app/tab is backgrounded (`hidden === true`),
 * - Flushes immediately on `notifyServerContact()`,
 * - Never drops a user's composed message on transient tunnel/cellular handoffs.
 */
export class PromptOutboxQueue {
  private readonly items = new Map<string, OutboxPromptItem>()
  private readonly order: Array<string> = []
  private readonly cancelledIds = new Set<string>()
  private readonly steeredIds = new Set<string>()
  private readonly deliveredIds = new Set<string>()
  private hidden = false
  private flushing = false
  private pendingImmediateFlush = false
  private retryTimer: ReturnType<typeof setTimeout> | undefined

  private readonly sendFn: (item: OutboxPromptItem) => Promise<boolean>
  private readonly onStateChange: (() => void) | undefined
  private readonly onDelivered: ((item: OutboxPromptItem) => void) | undefined

  constructor(
    sendFn: (item: OutboxPromptItem) => Promise<boolean>,
    onStateChange?: () => void,
    onDelivered?: (item: OutboxPromptItem) => void
  ) {
    this.sendFn = sendFn
    this.onStateChange = onStateChange
    this.onDelivered = onDelivered
  }

  setHidden(isHidden: boolean, nowMs: number = Date.now()): void {
    if (this.hidden === isHidden) return
    for (const item of this.items.values()) {
      if (!this.hidden && isHidden) {
        item.activeElapsedMs += Math.max(0, nowMs - item.lastTickMs)
      }
      item.lastTickMs = nowMs
    }
    this.hidden = isHidden
    if (!isHidden) {
      void this.flushNow(nowMs)
    } else if (this.retryTimer !== undefined) {
      clearTimeout(this.retryTimer)
      this.retryTimer = undefined
    }
  }

  enqueue(input: {
    readonly clientMessageId?: string | undefined
    readonly hostId: string
    readonly sessionId: string
    readonly prompt: string
    readonly attachments?: ReadonlyArray<MobilePickedAttachment> | undefined
    readonly isNewSession?: boolean | undefined
    readonly sessionTitle?: string | undefined
    readonly model?: string | undefined
    readonly worktreeName?: string | undefined
    readonly baseBranch?: string | undefined
    readonly useWorktree?: boolean | undefined
    readonly permissionMode?: string | undefined
    readonly reasoningEffort?: string | undefined
    readonly skipOutboundRedact?: boolean | undefined
    readonly nowMs?: number | undefined
  }): OutboxPromptItem {
    const nowMs = input.nowMs ?? Date.now()
    const safePrompt =
      input.skipOutboundRedact === true
        ? input.prompt
        : scrubOutboundTextBeforeNetwork(input.prompt).scrubbedText
    const id = input.clientMessageId ?? mintClientSortableId("msg", nowMs)
    const existing = this.items.get(id)
    if (existing) return existing
    if (this.deliveredIds.has(id) || this.cancelledIds.has(id)) {
      return {
        clientMessageId: id,
        hostId: input.hostId,
        sessionId: input.sessionId,
        prompt: safePrompt,
        attachments: input.attachments ? [...input.attachments] : [],
        ...(input.isNewSession ? { isNewSession: true } : {}),
        ...(input.sessionTitle ? { sessionTitle: input.sessionTitle } : {}),
        ...(input.model ? { model: input.model } : {}),
        ...(input.worktreeName !== undefined ? { worktreeName: input.worktreeName } : {}),
        ...(input.baseBranch !== undefined ? { baseBranch: input.baseBranch } : {}),
        ...(input.useWorktree !== undefined ? { useWorktree: input.useWorktree } : {}),
        ...(input.permissionMode !== undefined ? { permissionMode: input.permissionMode } : {}),
        ...(input.reasoningEffort !== undefined ? { reasoningEffort: input.reasoningEffort } : {}),
        enqueuedAtMs: nowMs,
        uploadedById: {},
        activeElapsedMs: 0,
        attempts: 1,
        lastTickMs: nowMs,
        status: "queued"
      }
    }
    const created: OutboxPromptItem = {
      clientMessageId: id,
      hostId: input.hostId,
      sessionId: input.sessionId,
      prompt: safePrompt,
      attachments: input.attachments ? [...input.attachments] : [],
      ...(input.isNewSession ? { isNewSession: true } : {}),
      ...(input.sessionTitle ? { sessionTitle: input.sessionTitle } : {}),
      ...(input.model ? { model: input.model } : {}),
      ...(input.worktreeName !== undefined ? { worktreeName: input.worktreeName } : {}),
      ...(input.baseBranch !== undefined ? { baseBranch: input.baseBranch } : {}),
      ...(input.useWorktree !== undefined ? { useWorktree: input.useWorktree } : {}),
      ...(input.permissionMode !== undefined ? { permissionMode: input.permissionMode } : {}),
      ...(input.reasoningEffort !== undefined ? { reasoningEffort: input.reasoningEffort } : {}),
      enqueuedAtMs: nowMs,
      uploadedById: {},
      activeElapsedMs: 0,
      attempts: 0,
      lastTickMs: nowMs,
      status: "queued"
    }
    this.items.set(id, created)
    this.order.push(id)
    this.onStateChange?.()
    void this.flushNow(nowMs)
    return created
  }

  private removeOrderId(clientMessageId: string): void {
    const idx = this.order.indexOf(clientMessageId)
    if (idx >= 0) {
      this.order.splice(idx, 1)
    }
  }

  private cloneItem(item: OutboxPromptItem): OutboxPromptItem {
    return {
      ...item,
      attachments: [...item.attachments],
      uploadedById: { ...item.uploadedById }
    }
  }

  /**
   * Atomically pulls an item out of the outbox for editing, preserving all
   * attachments and session metadata. If the item is currently in flight, it is
   * marked cancelled so the drain loop will neither call `onDelivered` nor
   * re-queue it when `sendFn` resolves (preventing double-sends and lost drafts).
   * Returns `undefined` if the item is not in the queue (already delivered or removed).
   */
  pullForEdit(clientMessageId: string): OutboxPromptItem | undefined {
    const item = this.items.get(clientMessageId)
    if (!item) return undefined
    this.items.delete(clientMessageId)
    this.removeOrderId(clientMessageId)
    this.cancelledIds.add(clientMessageId)
    this.onStateChange?.()
    return this.cloneItem(item)
  }

  /**
   * Atomically removes an item from the outbox without returning it for edit.
   * Marks it cancelled if it was in flight so drain will ignore its resolution.
   */
  remove(clientMessageId: string): boolean {
    const item = this.items.get(clientMessageId)
    if (!item) return false
    this.items.delete(clientMessageId)
    this.removeOrderId(clientMessageId)
    this.cancelledIds.add(clientMessageId)
    this.onStateChange?.()
    return true
  }

  /**
   * Marks an item as steered live into the active turn so it is atomically
   * removed from the pending queue and cannot be double-sent by drain.
   */
  markSteered(clientMessageId: string): boolean {
    const item = this.items.get(clientMessageId)
    if (!item) return false
    this.items.delete(clientMessageId)
    this.removeOrderId(clientMessageId)
    this.cancelledIds.add(clientMessageId)
    this.steeredIds.add(clientMessageId)
    this.onStateChange?.()
    return true
  }

  /**
   * Returns true if `clientMessageId` was cancelled by `pullForEdit`, `remove`,
   * or `markSteered`. Callers passing this item to an async transport can check
   * it before committing.
   */
  isCancelled(clientMessageId: string): boolean {
    return this.cancelledIds.has(clientMessageId)
  }

  /**
   * Reorders queued items according to `orderedIds` without dropping any item
   * that is not listed in `orderedIds` (unlisted items retain their relative
   * order after the explicitly ordered ones).
   */
  reorder(orderedIds: ReadonlyArray<string>): ReadonlyArray<OutboxPromptItem> {
    const nextOrder: Array<string> = []
    const seen = new Set<string>()
    for (const id of orderedIds) {
      if (seen.has(id) || !this.items.has(id)) continue
      seen.add(id)
      nextOrder.push(id)
    }
    for (const id of this.order) {
      if (seen.has(id) || !this.items.has(id)) continue
      seen.add(id)
      nextOrder.push(id)
    }
    this.order.length = 0
    this.order.push(...nextOrder)
    this.onStateChange?.()
    return nextOrder
      .map((id) => this.items.get(id))
      .filter((item): item is OutboxPromptItem => item !== undefined)
      .map((item) => this.cloneItem(item))
  }

  listForSession(hostId: string, sessionId: string): ReadonlyArray<OutboxPromptItem> {
    const out: Array<OutboxPromptItem> = []
    for (const id of this.order) {
      const item = this.items.get(id)
      if (!item) continue
      if (item.hostId === hostId && item.sessionId === sessionId) {
        out.push(this.cloneItem(item))
      }
    }
    return out
  }

  size(): number {
    return this.items.size
  }

  notifyServerContact(nowMs: number = Date.now()): void {
    if (this.retryTimer !== undefined) {
      clearTimeout(this.retryTimer)
      this.retryTimer = undefined
    }
    void this.flushNow(nowMs)
  }

  async flushNow(nowMs: number = Date.now()): Promise<void> {
    if (this.hidden) return
    if (this.flushing) {
      this.pendingImmediateFlush = true
      return
    }
    this.flushing = true
    let needsReschedule = false
    let maxAttempts = 0

    try {
      const snapshotIds = [...this.order]
      for (const id of snapshotIds) {
        const item = this.items.get(id)
        if (!item) continue
        if (item.status === "sending" || item.status === "failed") continue
        if (this.cancelledIds.has(id)) {
          this.items.delete(id)
          this.removeOrderId(id)
          continue
        }
        item.activeElapsedMs += Math.max(0, nowMs - item.lastTickMs)
        item.lastTickMs = nowMs

        if (item.activeElapsedMs >= OUTBOX_MAX_ACTIVE_RETRY_MS) {
          item.status = "failed"
          item.lastError = "Delivery timed out"
          this.onStateChange?.()
          continue
        }

        item.status = "sending"
        item.attempts += 1
        this.onStateChange?.()

        try {
          const delivered = await this.sendFn(item)
          // If the item was pulled for edit, removed, or steered while in flight,
          // do not re-queue it or emit onDelivered.
          if (this.cancelledIds.has(id) || this.items.get(id) !== item) {
            continue
          }
          if (delivered) {
            this.items.delete(id)
            this.removeOrderId(id)
            this.deliveredIds.add(id)
            if (this.deliveredIds.size > OUTBOX_MAX_DELIVERED_DEDUPE_IDS) {
              const oldest = this.deliveredIds.values().next().value
              if (oldest !== undefined) this.deliveredIds.delete(oldest)
            }
            this.onDelivered?.(item)
            this.onStateChange?.()
            continue
          }
          item.status = "queued"
          item.lastTickMs = nowMs
          needsReschedule = true
          maxAttempts = Math.max(maxAttempts, item.attempts)
        } catch (err) {
          if (this.cancelledIds.has(id) || this.items.get(id) !== item) {
            continue
          }
          item.status = "queued"
          item.lastError = err instanceof Error ? err.message : String(err)
          item.lastTickMs = nowMs
          needsReschedule = true
          maxAttempts = Math.max(maxAttempts, item.attempts)
        }
        this.onStateChange?.()
      }
    } finally {
      this.flushing = false
    }

    if (this.pendingImmediateFlush && !this.hidden) {
      this.pendingImmediateFlush = false
      await this.flushNow(nowMs)
      return
    }

    if (needsReschedule && !this.hidden && this.retryTimer === undefined) {
      const waitMs = computeEqualJitterDelayMs(maxAttempts)
      this.retryTimer = setTimeout(() => {
        this.retryTimer = undefined
        void this.flushNow()
      }, waitMs)
    }
  }

  dispose(): void {
    if (this.retryTimer !== undefined) {
      clearTimeout(this.retryTimer)
      this.retryTimer = undefined
    }
    this.items.clear()
    this.order.length = 0
    this.cancelledIds.clear()
    this.steeredIds.clear()
    this.deliveredIds.clear()
  }
}

/**
 * Focus-aware `16 ms` SSE frame batcher (`OPC-23`):
 * Coalesces bursts to 60fps and sheds intermediate off-screen deltas when buffer >= 50%,
 * while never dropping structural lifecycle or approval frames.
 */
export class FocusAwareEventBatcher {
  private buffer: Array<MobileSseFrameEvent> = []
  private flushTimer: ReturnType<typeof setTimeout> | undefined
  private focusedStreamId: string | undefined

  private readonly onFlush: (frames: ReadonlyArray<MobileSseFrameEvent>) => void
  private readonly frameIntervalMs: number
  private readonly maxCapacity: number

  constructor(
    onFlush: (frames: ReadonlyArray<MobileSseFrameEvent>) => void,
    frameIntervalMs: number = 16,
    maxCapacity: number = 256
  ) {
    this.onFlush = onFlush
    this.frameIntervalMs = frameIntervalMs
    this.maxCapacity = maxCapacity
  }

  setFocusedStreamId(streamId: string | undefined): void {
    this.focusedStreamId = streamId
  }

  push(frame: MobileSseFrameEvent): void {
    const halfCap = Math.floor(this.maxCapacity / 2)
    if (this.buffer.length >= halfCap && frame.streamId !== this.focusedStreamId) {
      if (this.isSheddableOffscreenDelta(frame)) {
        return
      }
    }
    if (this.buffer.length >= this.maxCapacity) {
      this.flushImmediate()
    }
    this.buffer.push(frame)
    if (this.flushTimer === undefined) {
      this.flushTimer = setTimeout(() => {
        this.flushImmediate()
      }, this.frameIntervalMs)
    }
  }

  flushImmediate(): void {
    if (this.flushTimer !== undefined) {
      clearTimeout(this.flushTimer)
      this.flushTimer = undefined
    }
    if (this.buffer.length === 0) return
    const batch = this.buffer
    this.buffer = []
    this.onFlush(batch)
  }

  dispose(): void {
    if (this.flushTimer !== undefined) {
      clearTimeout(this.flushTimer)
      this.flushTimer = undefined
    }
    this.buffer = []
  }

  private isSheddableOffscreenDelta(frame: MobileSseFrameEvent): boolean {
    if (frame.kind !== "event" || !frame.data) return false
    if (frame.eventType && frame.eventType !== "turn_event" && frame.eventType !== "session.log") {
      return false
    }
    return (
      frame.data.includes('"_tag":"Delta"') ||
      frame.data.includes('"_tag":"ReasoningDelta"') ||
      frame.data.includes('"_tag":"ToolCallProgress"')
    )
  }
}

/**
 * Separates physical `atBottom` from user scroll intent `isFollowingTail` (`OPC-24`).
 *
 * Timeline viewport scroll-intent tracking:
 * - `holdProgrammaticScroll()` marks our own scroll-to-bottom writes so async `scroll`
 *   events fired by programmatic positioning never falsely release follow mode.
 * - `followTailNow()` resets `lastScrollTop` so switching from a long thread to a
 *   shorter thread never looks like an upward scroll.
 */
export class ScrollIntentTracker {
  private followingTail = true
  private bottom = true
  private lastScrollTop = 0
  private programmaticHolds = 0

  get isFollowingTail(): boolean {
    return this.followingTail
  }

  get atBottom(): boolean {
    return this.bottom
  }

  get isProgrammaticScrollHeld(): boolean {
    return this.programmaticHolds > 0
  }

  holdProgrammaticScroll(): () => void {
    this.programmaticHolds += 1
    let released = false
    return () => {
      if (released) return
      released = true
      this.programmaticHolds = Math.max(0, this.programmaticHolds - 1)
    }
  }

  releaseFollow(): void {
    this.followingTail = false
    this.bottom = false
  }

  peekScroll(metrics: {
    readonly scrollTop: number
    readonly scrollHeight: number
    readonly clientHeight: number
  }): {
    readonly isFollowingTail: boolean
    readonly atBottom: boolean
    readonly distanceFromBottom: number
    readonly scrollDirection: "up" | "down" | "none"
    readonly clampedTop: number
  } {
    const distanceFromBottom = Math.max(
      0,
      metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight
    )
    const nowAtBottom = distanceFromBottom <= 36
    const clampedTop = Math.max(0, metrics.scrollTop)
    const scrollDirection: "up" | "down" | "none" =
      clampedTop > this.lastScrollTop + 6
        ? "down"
        : clampedTop < this.lastScrollTop - 6
          ? "up"
          : "none"
    let nextFollowingTail = this.followingTail
    if (this.programmaticHolds === 0) {
      if (scrollDirection === "up" && !nowAtBottom) {
        nextFollowingTail = false
      } else if (nowAtBottom) {
        nextFollowingTail = true
      }
    }
    return {
      isFollowingTail: nextFollowingTail,
      atBottom: nowAtBottom,
      distanceFromBottom,
      scrollDirection,
      clampedTop
    }
  }

  onScroll(metrics: {
    readonly scrollTop: number
    readonly scrollHeight: number
    readonly clientHeight: number
  }): {
    readonly isFollowingTail: boolean
    readonly atBottom: boolean
    readonly distanceFromBottom: number
    readonly scrollDirection: "up" | "down" | "none"
  } {
    const evaluated = this.peekScroll(metrics)
    this.followingTail = evaluated.isFollowingTail
    this.bottom = evaluated.atBottom
    this.lastScrollTop = evaluated.clampedTop
    return {
      isFollowingTail: evaluated.isFollowingTail,
      atBottom: evaluated.atBottom,
      distanceFromBottom: evaluated.distanceFromBottom,
      scrollDirection: evaluated.scrollDirection
    }
  }

  followTailNow(): void {
    this.followingTail = true
    this.bottom = true
    this.lastScrollTop = 0
  }
}

const TAIL_SETTLE_MAX_FRAMES = 60

export function measuredThreadEndOffset(el: {
  readonly scrollHeight: number
  readonly clientHeight: number
}): number {
  return Math.max(0, el.scrollHeight - el.clientHeight)
}

/**
 * Multi-frame layout-settled stick-to-bottom controller for `#pm-thread-scroll`.
 *
 * Layout-settled timeline viewport restoration:
 * - Waits across animation frames until Tear paints the loaded transcript and layout
 *   holds at `measuredThreadEndOffset(el)` for 2 consecutive frames (up to 60 frames).
 * - Watches DOM mutations & container resize while `tracker.isFollowingTail === true`
 *   so streaming tokens, tool expansions, and `catalog.updated` refreshes auto-scroll.
 * - Immediately cancels settling and releases follow when the user scrolls upward
 *   (wheel up or upward touch drag) so auto-scroll never fights the user.
 */
export class ThreadTailAutoScroller {
  private attachedEl: HTMLElement | null = null
  private mutationObserver: MutationObserver | null = null
  private resizeObserver: ResizeObserver | null = null
  private settleRafId: number | null = null
  private settleEpoch = 0
  private lastTouchY: number | null = null
  private onWheelBound: ((ev: WheelEvent) => void) | null = null
  private onTouchStartBound: ((ev: TouchEvent) => void) | null = null
  private onTouchMoveBound: ((ev: TouchEvent) => void) | null = null
  private onTouchEndBound: (() => void) | null = null

  private readonly tracker: ScrollIntentTracker

  constructor(tracker: ScrollIntentTracker) {
    this.tracker = tracker
  }

  attach(el: HTMLElement | null): void {
    if (el === this.attachedEl) return
    this.detachObservers()
    this.attachedEl = el
    if (!el || typeof window === "undefined") return

    const cancelOnUserUpwardIntent = () => {
      this.cancelSettle()
      const dist = measuredThreadEndOffset(el) - el.scrollTop
      if (dist > 36) {
        this.tracker.releaseFollow()
      }
    }

    this.onWheelBound = (ev: WheelEvent) => {
      if (ev.deltaY < 0 && el.scrollTop > 0) {
        this.cancelSettle()
        this.tracker.releaseFollow()
      }
    }
    this.onTouchStartBound = (ev: TouchEvent) => {
      this.lastTouchY = ev.touches[0]?.clientY ?? null
    }
    this.onTouchMoveBound = (ev: TouchEvent) => {
      const y = ev.touches[0]?.clientY
      if (typeof y === "number" && this.lastTouchY !== null) {
        // Finger moving downward on screen scrolls viewport content UP toward older messages.
        if (y > this.lastTouchY + 6 && el.scrollTop > 0) {
          this.cancelSettle()
          this.tracker.releaseFollow()
        } else {
          cancelOnUserUpwardIntent()
        }
      }
      if (typeof y === "number") this.lastTouchY = y
    }
    this.onTouchEndBound = () => {
      this.lastTouchY = null
    }

    el.addEventListener("wheel", this.onWheelBound, { passive: true })
    el.addEventListener("touchstart", this.onTouchStartBound, { passive: true })
    el.addEventListener("touchmove", this.onTouchMoveBound, { passive: true })
    el.addEventListener("touchend", this.onTouchEndBound, { passive: true })
    el.addEventListener("touchcancel", this.onTouchEndBound, { passive: true })

    if (typeof MutationObserver !== "undefined") {
      this.mutationObserver = new MutationObserver(() => {
        if (!this.tracker.isFollowingTail) return
        this.pinElementToBottom(el)
      })
      this.mutationObserver.observe(el, {
        childList: true,
        subtree: true,
        characterData: true
      })
    }

    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver(() => {
        if (!this.tracker.isFollowingTail) return
        this.pinElementToBottom(el)
      })
      this.resizeObserver.observe(el)
    }
  }

  cancelSettle(): void {
    this.settleEpoch += 1
    if (this.settleRafId !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(this.settleRafId)
    }
    this.settleRafId = null
  }

  requestSettleToBottom(getElement: () => HTMLElement | null): void {
    if (typeof window === "undefined") return
    this.cancelSettle()
    const epoch = this.settleEpoch

    const immediate = getElement()
    if (immediate) {
      this.attach(immediate)
      if (this.tracker.isFollowingTail) {
        this.pinElementToBottom(immediate)
      }
    }

    if (typeof requestAnimationFrame !== "function") return

    let stableFrames = 0
    let frames = 0
    let sawContent = Boolean(immediate && immediate.scrollHeight > immediate.clientHeight)

    const reconcile = () => {
      this.settleRafId = null
      if (epoch !== this.settleEpoch || !this.tracker.isFollowingTail) return
      const el = getElement()
      frames += 1
      if (frames > TAIL_SETTLE_MAX_FRAMES) return
      if (!el) {
        this.settleRafId = requestAnimationFrame(reconcile)
        return
      }
      this.attach(el)
      const end = measuredThreadEndOffset(el)
      if (end > 0) sawContent = true
      if (Math.abs(el.scrollTop - end) > 1) {
        stableFrames = 0
        this.pinElementToBottom(el)
        this.settleRafId = requestAnimationFrame(reconcile)
        return
      }
      stableFrames += 1
      // Wait for at least 2 stable frames after content appears (or 4 frames for short threads)
      const targetStable = sawContent ? 2 : 4
      if (stableFrames < targetStable) {
        this.settleRafId = requestAnimationFrame(reconcile)
      }
    }

    this.settleRafId = requestAnimationFrame(reconcile)
  }

  private pinElementToBottom(el: HTMLElement): void {
    const end = measuredThreadEndOffset(el)
    const release = this.tracker.holdProgrammaticScroll()
    el.scrollTop = end
    // Keep the hold across the microtask / next animation frame so the async browser
    // `scroll` event fired by assigning `scrollTop` is never misread as user scrolling.
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => release())
    } else {
      queueMicrotask(release)
    }
  }

  private detachObservers(): void {
    if (this.attachedEl) {
      if (this.onWheelBound) this.attachedEl.removeEventListener("wheel", this.onWheelBound)
      if (this.onTouchStartBound)
        this.attachedEl.removeEventListener("touchstart", this.onTouchStartBound)
      if (this.onTouchMoveBound)
        this.attachedEl.removeEventListener("touchmove", this.onTouchMoveBound)
      if (this.onTouchEndBound) {
        this.attachedEl.removeEventListener("touchend", this.onTouchEndBound)
        this.attachedEl.removeEventListener("touchcancel", this.onTouchEndBound)
      }
    }
    this.mutationObserver?.disconnect()
    this.mutationObserver = null
    this.resizeObserver?.disconnect()
    this.resizeObserver = null
    this.onWheelBound = null
    this.onTouchStartBound = null
    this.onTouchMoveBound = null
    this.onTouchEndBound = null
    this.lastTouchY = null
  }
}

/**
 * Bounds host switching / snapshot fetches (`8,000 ms` default) so sleeping hosts never hang UI.
 */
export async function withHostSwitchDeadline<T>(
  work: Promise<T>,
  timeoutMs: number = 8_000
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error("Host switch timed out"))
        }, timeoutMs)
      })
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

/**
 * Scrubs clipboard pastes, share-extension payloads, or outbound cloud prompts synchronously
 * (`< 15 ms` on-device `Zealot-Redact` / deterministic secret-scrub) before enqueueing for network send.
 */
export function scrubOutboundTextBeforeNetwork(text: string): {
  readonly scrubbedText: string
  readonly redactionCount: number
  readonly elapsedMs: number
} {
  const res = runDeterministicAndBioRedact(text)
  return {
    scrubbedText: res.scrubbedText,
    redactionCount: res.redactionCount,
    elapsedMs: res.elapsedMs
  }
}
