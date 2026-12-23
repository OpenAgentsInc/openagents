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

/**
 * Idempotent 5-minute active-only `.send` outbox (`OPC-22`):
 * - Pauses elapsed retry budget while the app/tab is backgrounded (`hidden === true`),
 * - Flushes immediately on `notifyServerContact()`,
 * - Never drops a user's composed message on transient tunnel/cellular handoffs.
 */
export class PromptOutboxQueue {
  private readonly items = new Map<string, OutboxPromptItem>()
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
    readonly nowMs?: number | undefined
  }): OutboxPromptItem {
    const nowMs = input.nowMs ?? Date.now()
    const id = input.clientMessageId ?? mintClientSortableId("msg", nowMs)
    const existing = this.items.get(id)
    if (existing) return existing
    const created: OutboxPromptItem = {
      clientMessageId: id,
      hostId: input.hostId,
      sessionId: input.sessionId,
      prompt: input.prompt,
      attachments: input.attachments ? [...input.attachments] : [],
      ...(input.isNewSession ? { isNewSession: true } : {}),
      ...(input.sessionTitle ? { sessionTitle: input.sessionTitle } : {}),
      enqueuedAtMs: nowMs,
      uploadedById: {},
      activeElapsedMs: 0,
      attempts: 0,
      lastTickMs: nowMs,
      status: "queued"
    }
    this.items.set(id, created)
    this.onStateChange?.()
    void this.flushNow(nowMs)
    return created
  }

  listForSession(hostId: string, sessionId: string): ReadonlyArray<OutboxPromptItem> {
    const out: Array<OutboxPromptItem> = []
    for (const item of this.items.values()) {
      if (item.hostId === hostId && item.sessionId === sessionId) {
        out.push({ ...item })
      }
    }
    return out.sort((a, b) => a.enqueuedAtMs - b.enqueuedAtMs)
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
      for (const [id, item] of this.items.entries()) {
        if (item.status === "sending" || item.status === "failed") continue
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
          if (delivered) {
            this.items.delete(id)
            this.onDelivered?.(item)
            this.onStateChange?.()
            continue
          }
          item.status = "queued"
          item.lastTickMs = nowMs
          needsReschedule = true
          maxAttempts = Math.max(maxAttempts, item.attempts)
        } catch (err) {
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
 */
export class ScrollIntentTracker {
  private followingTail = true
  private bottom = true
  private lastScrollTop = 0

  get isFollowingTail(): boolean {
    return this.followingTail
  }

  get atBottom(): boolean {
    return this.bottom
  }

  onScroll(metrics: {
    readonly scrollTop: number
    readonly scrollHeight: number
    readonly clientHeight: number
  }): { readonly isFollowingTail: boolean; readonly atBottom: boolean } {
    const distanceFromBottom = metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight
    const nowAtBottom = distanceFromBottom <= 36
    if (metrics.scrollTop < this.lastScrollTop - 6 && !nowAtBottom) {
      this.followingTail = false
    } else if (nowAtBottom) {
      this.followingTail = true
    }
    this.bottom = nowAtBottom
    this.lastScrollTop = Math.max(0, metrics.scrollTop)
    return { isFollowingTail: this.followingTail, atBottom: this.bottom }
  }

  followTailNow(): void {
    this.followingTail = true
    this.bottom = true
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
