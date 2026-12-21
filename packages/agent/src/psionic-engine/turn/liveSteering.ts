/**
 * Live steering channel enforcing strict FIFO message ordering across live mid-round
 * claims and round-boundary delivery (`OMP-07`, `#14890`).
 *
 * Invariant:
 * - Steering messages arriving during a round are either `accepted` live or `deferred`
 *   to the next round boundary.
 * - Once ANY steering message is `deferred` to a round boundary, NO subsequent steering
 *   message may leapfrog ahead of it via live delivery; all subsequent steering inputs
 *   queue strictly FIFO behind `deferred`.
 * - Accepted steering messages carry the exact 0-based `round` boundary where the model
 *   consumed them so session JSONL transcripts and `--resume` replay match reality 1:1.
 */
import type { ChatImageAttachment } from "../providers/index.ts"

export interface LiveSteeringMessage {
  readonly id: string
  readonly text: string
  readonly displayUserText?: string | false | undefined
  readonly images?: ReadonlyArray<ChatImageAttachment> | undefined
  readonly enqueuedAt: number
}

export interface ConsumedLiveSteeringMessage extends LiveSteeringMessage {
  readonly consumedAtRound: number
  readonly deliveryKind: "live" | "boundary"
}

export interface LiveSteeringClaim {
  readonly messages: ReadonlyArray<LiveSteeringMessage>
  /** Mark this claimed batch as delivered live in the active model round. */
  accept(): void
  /** Decline live delivery and defer this batch to the next round boundary (locks channel for round). */
  defer(): void
}

export interface LiveSteeringQueue {
  /** Returns true when at least one steering message is waiting in the queue. */
  hasPending(): boolean
  /** Dequeues the next pending steering batch in FIFO order. */
  takeBatch(maxCount?: number): ReadonlyArray<LiveSteeringMessage>
  /** Restores unconsumed messages back to the front of the queue preserving FIFO order. */
  restoreFront?(messages: ReadonlyArray<LiveSteeringMessage>): void
  /** Optional async wakeup when new steering arrives or `signal` aborts. */
  wait?(signal: AbortSignal): Promise<void>
}

export class InMemoryLiveSteeringQueue implements LiveSteeringQueue {
  private readonly items: Array<LiveSteeringMessage> = []
  private nextSeq = 0
  private readonly waiters = new Set<() => void>()
  private readonly now: () => number

  constructor(options?: { readonly now?: (() => number) | undefined }) {
    this.now = options?.now ?? Date.now
  }

  get size(): number {
    return this.items.length
  }

  hasPending(): boolean {
    return this.items.length > 0
  }

  enqueue(input: {
    readonly text: string
    readonly id?: string | undefined
    readonly displayUserText?: string | false | undefined
    readonly images?: ReadonlyArray<ChatImageAttachment> | undefined
  }): LiveSteeringMessage | undefined {
    const trimmed = input.text.trim()
    const images = input.images && input.images.length > 0 ? [...input.images] : undefined
    if (trimmed.length === 0 && !images) return undefined
    this.nextSeq += 1
    const msg: LiveSteeringMessage = {
      id: input.id ?? `steer_${this.nextSeq}`,
      text: trimmed,
      enqueuedAt: this.now(),
      ...(input.displayUserText !== undefined ? { displayUserText: input.displayUserText } : {}),
      ...(images !== undefined ? { images } : {})
    }
    this.items.push(msg)
    this.notifyWaiters()
    return msg
  }

  takeBatch(maxCount = Number.POSITIVE_INFINITY): ReadonlyArray<LiveSteeringMessage> {
    if (this.items.length === 0 || maxCount <= 0) return []
    const count = Number.isFinite(maxCount) ? Math.min(this.items.length, Math.floor(maxCount)) : this.items.length
    return this.items.splice(0, count)
  }

  restoreFront(messages: ReadonlyArray<LiveSteeringMessage>): void {
    if (messages.length === 0) return
    this.items.unshift(...messages)
    this.notifyWaiters()
  }

  peekAll(): ReadonlyArray<LiveSteeringMessage> {
    return [...this.items]
  }

  clear(): number {
    const count = this.items.length
    this.items.length = 0
    return count
  }

  wait(signal: AbortSignal): Promise<void> {
    if (this.items.length > 0 || signal.aborted) return Promise.resolve()
    return new Promise<void>((resolve) => {
      const done = (): void => {
        this.waiters.delete(done)
        signal.removeEventListener("abort", done)
        resolve()
      }
      this.waiters.add(done)
      signal.addEventListener("abort", done, { once: true })
    })
  }

  private notifyWaiters(): void {
    for (const waiter of [...this.waiters]) {
      waiter()
    }
  }
}

export class LiveSteeringChannel {
  private readonly acceptedBuffer: Array<ConsumedLiveSteeringMessage> = []
  private readonly deferredBuffer: Array<LiveSteeringMessage> = []
  private activeRound = 0
  private unsettledClaims = 0
  private readonly queue: LiveSteeringQueue

  constructor(queue: LiveSteeringQueue, initialRound = 0) {
    this.queue = queue
    this.activeRound = initialRound
  }

  get round(): number {
    return this.activeRound
  }

  /** Steering messages delivered live during the active round, in FIFO order. */
  get accepted(): ReadonlyArray<ConsumedLiveSteeringMessage> {
    return [...this.acceptedBuffer]
  }

  /** Steering messages deferred to the upcoming round boundary, in FIFO order. */
  get deferred(): ReadonlyArray<LiveSteeringMessage> {
    return [...this.deferredBuffer]
  }

  hasDeferred(): boolean {
    return this.deferredBuffer.length > 0
  }

  hasPendingOrDeferred(): boolean {
    return this.deferredBuffer.length > 0 || this.queue.hasPending()
  }

  beginRound(round: number): void {
    this.activeRound = round
  }

  /**
   * Waits for steering input when live delivery is still eligible (`deferred.length === 0`).
   * Once any batch is deferred, waits only for `signal` abort so subsequent steering stays
   * queued strictly behind `deferred` until the round boundary.
   */
  wait(signal: AbortSignal): Promise<void> {
    if (this.deferredBuffer.length === 0 && this.unsettledClaims === 0) {
      if (this.queue.wait) return this.queue.wait(signal)
      if (this.queue.hasPending() || signal.aborted) return Promise.resolve()
    }
    if (signal.aborted) return Promise.resolve()
    return new Promise<void>((resolve) => {
      signal.addEventListener("abort", () => resolve(), { once: true })
    })
  }

  /**
   * Claims the next steering batch for live in-round delivery.
   * Returns `undefined` if any message has already been deferred in this round, if an
   * earlier claim is still unsettled, or if `signal` is aborted — preventing out-of-order leapfrogging.
   */
  claimLive(options?: {
    readonly signal?: AbortSignal | undefined
    readonly maxCount?: number | undefined
  }): LiveSteeringClaim | undefined {
    if (
      this.deferredBuffer.length > 0 ||
      this.unsettledClaims > 0 ||
      options?.signal?.aborted
    ) {
      return undefined
    }
    const messages = this.queue.takeBatch(options?.maxCount)
    if (messages.length === 0) return undefined

    this.unsettledClaims += 1
    const claimedRound = this.activeRound
    let settled = false

    return {
      messages,
      accept: () => {
        if (settled) return
        settled = true
        this.unsettledClaims -= 1
        for (const msg of messages) {
          this.acceptedBuffer.push({
            ...msg,
            consumedAtRound: claimedRound,
            deliveryKind: "live"
          })
        }
      },
      defer: () => {
        if (settled) return
        settled = true
        this.unsettledClaims -= 1
        this.deferredBuffer.push(...messages)
      }
    }
  }

  /**
   * Explicitly defers the next pending steering batch (or an explicit message) to the
   * round boundary, locking the channel against live leapfrogging for the rest of the round.
   */
  deferPendingToBoundary(): number {
    const taken = this.queue.takeBatch()
    if (taken.length > 0) {
      this.deferredBuffer.push(...taken)
    }
    return this.deferredBuffer.length
  }

  /**
   * Takes all steering messages accepted live during the active round (clearing `acceptedBuffer`)
   * so the turn loop can commit them to history & transcript immediately after the model stream.
   */
  takeAcceptedForRound(): ReadonlyArray<ConsumedLiveSteeringMessage> {
    if (this.acceptedBuffer.length === 0) return []
    return this.acceptedBuffer.splice(0, this.acceptedBuffer.length)
  }

  /**
   * Drains all deferred + newly queued steering messages in strict FIFO order at a round
   * boundary (`nextRound`), advancing the channel to `nextRound`.
   */
  drainRoundBoundary(nextRound: number): ReadonlyArray<ConsumedLiveSteeringMessage> {
    const queuedTail = this.queue.takeBatch()
    const combined: Array<LiveSteeringMessage> = [...this.deferredBuffer, ...queuedTail]
    this.deferredBuffer.length = 0
    this.activeRound = nextRound
    if (combined.length === 0) return []
    return combined.map((msg) => ({
      ...msg,
      consumedAtRound: nextRound,
      deliveryKind: "boundary" as const
    }))
  }

  /**
   * Restores any unconsumed `deferred` messages back to the front of the backing queue
   * (ahead of any newer messages) when a turn aborts or errors before reaching the boundary.
   */
  restoreDeferredToQueue(): number {
    if (this.deferredBuffer.length === 0) return 0
    const count = this.deferredBuffer.length
    const toRestore = this.deferredBuffer.splice(0, count)
    this.queue.restoreFront?.(toRestore)
    return count
  }
}

export function isLiveSteeringChannel(
  value: LiveSteeringQueue | LiveSteeringChannel
): value is LiveSteeringChannel {
  return value instanceof LiveSteeringChannel
}
