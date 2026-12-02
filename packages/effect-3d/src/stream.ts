import { Cause, Effect, Fiber, Queue, Scope, Stream } from "effect"

/**
 * Zero-GC fixed-capacity telemetry ring buffer, deterministic live/freeze/scrub replay controller,
 * and latest-value coalescing `Effect.Stream` binding for `@openagentsinc/effect-3d`.
 */

export const DEFAULT_TELEMETRY_RING_CAPACITY = 600 // ~20 seconds at 30 Hz

/**
 * Pre-allocated fixed-capacity circular buffer with O(1) push, get, and latest queries.
 * Overwrites oldest entries cleanly without array shifting or per-push reallocation.
 */
export class TelemetryRingBuffer<T> {
  readonly capacity: number
  private readonly slots: Array<T | undefined>
  private head = 0
  private count = 0
  private pushed = 0

  constructor(capacity = DEFAULT_TELEMETRY_RING_CAPACITY) {
    const cap = Math.max(1, Math.floor(Number.isFinite(capacity) ? capacity : DEFAULT_TELEMETRY_RING_CAPACITY))
    this.capacity = cap
    this.slots = new Array<T | undefined>(cap)
  }

  /** Appends `frame` in O(1), overwriting the oldest slot when at capacity. */
  push(frame: T): void {
    this.slots[this.head] = frame
    this.head = (this.head + 1) % this.capacity
    if (this.count < this.capacity) {
      this.count += 1
    }
    this.pushed += 1
  }

  /**
   * Reads the frame at chronological index `index` (`0` = oldest retained, `length() - 1` = newest).
   */
  get(index: number): T | undefined {
    if (!Number.isInteger(index) || index < 0 || index >= this.count) {
      return undefined
    }
    const oldest = this.count === this.capacity ? this.head : 0
    return this.slots[(oldest + index) % this.capacity]
  }

  /** Returns the most recently pushed frame in O(1), or `undefined` when empty. */
  latest(): T | undefined {
    if (this.count === 0) return undefined
    const idx = (this.head - 1 + this.capacity) % this.capacity
    return this.slots[idx]
  }

  /** Returns the oldest currently retained frame in O(1), or `undefined` when empty. */
  oldest(): T | undefined {
    if (this.count === 0) return undefined
    const idx = this.count === this.capacity ? this.head : 0
    return this.slots[idx]
  }

  /** Number of retained frames currently stored (`0..capacity`). */
  length(): number {
    return this.count
  }

  /** Total monotonic count of frames ever pushed since creation or last `clear()`. */
  totalPushed(): number {
    return this.pushed
  }

  /** True once the ring has filled to `capacity`. */
  isFull(): boolean {
    return this.count === this.capacity
  }

  /** Clears all retained entries and resets indices without reallocating the backing array. */
  clear(): void {
    for (let i = 0; i < this.capacity; i++) {
      this.slots[i] = undefined
    }
    this.head = 0
    this.count = 0
    this.pushed = 0
  }

  /** Returns a chronological snapshot array ordered oldest -> newest. */
  toArray(): Array<T> {
    const out = new Array<T>(this.count)
    const oldest = this.count === this.capacity ? this.head : 0
    for (let i = 0; i < this.count; i++) {
      out[i] = this.slots[(oldest + i) % this.capacity]!
    }
    return out
  }
}

export const createTelemetryRingBuffer = <T>(
  capacity = DEFAULT_TELEMETRY_RING_CAPACITY
): TelemetryRingBuffer<T> => new TelemetryRingBuffer<T>(capacity)

// ---- ReplayController<T> ----

export type ReplayMode = "live" | "frozen" | "scrub"

export interface ReplayControllerOptions<T> {
  /** Ring buffer capacity (default `600` frames). Ignored if `buffer` is supplied. */
  readonly capacity?: number | undefined
  /** Optional pre-existing `TelemetryRingBuffer<T>` to wrap. */
  readonly buffer?: TelemetryRingBuffer<T> | undefined
  /**
   * Continue recording incoming `push(frame)` snapshots into the backing ring buffer while frozen
   * or scrubbing (default `true`). When `false`, pushes are ignored while frozen/scrubbing.
   */
  readonly recordWhileFrozen?: boolean | undefined
}

/**
 * Live / Freeze / Scrub historical replay controller backed by a fixed-capacity
 * `TelemetryRingBuffer<T>`.
 *
 * When frozen or scrubbing, `currentFrame()` deterministically returns the exact pinned historical
 * snapshot even as live frames continue recording into the ring buffer in the background.
 */
export class ReplayController<T> {
  readonly buffer: TelemetryRingBuffer<T>
  private readonly recordWhileFrozen: boolean
  private currentMode: ReplayMode = "live"
  private pinnedSeq = -1
  private pinnedFallback: T | null = null

  constructor(options: ReplayControllerOptions<T> = {}) {
    this.buffer = options.buffer ?? new TelemetryRingBuffer<T>(options.capacity ?? DEFAULT_TELEMETRY_RING_CAPACITY)
    this.recordWhileFrozen = options.recordWhileFrozen ?? true
  }

  private minSeq(): number {
    return this.buffer.totalPushed() - this.buffer.length()
  }

  private maxSeq(): number {
    return this.buffer.totalPushed() - 1
  }

  /** Records a new live frame into history (respecting `recordWhileFrozen`). */
  push(frame: T): void {
    if (this.currentMode !== "live" && !this.recordWhileFrozen) {
      return
    }
    this.buffer.push(frame)
  }

  mode(): ReplayMode {
    return this.currentMode
  }

  isFrozen(): boolean {
    return this.currentMode !== "live"
  }

  frameCount(): number {
    return this.buffer.length()
  }

  /** Freezes playback at the current latest frame (no-op if already frozen/scrubbing). */
  freeze(): void {
    if (this.currentMode !== "live") return
    this.currentMode = "frozen"
    if (this.buffer.length() > 0) {
      this.pinnedSeq = this.maxSeq()
      this.pinnedFallback = this.buffer.latest() ?? null
    } else {
      this.pinnedSeq = -1
      this.pinnedFallback = null
    }
  }

  /** Returns to live tail following newest incoming frames. */
  resume(): void {
    this.currentMode = "live"
    this.pinnedSeq = -1
    this.pinnedFallback = null
  }

  /** Toggles between `"live"` and `"frozen"` (exiting `"scrub"` back to `"live"`). */
  toggleFreeze(): ReplayMode {
    if (this.currentMode === "live") {
      this.freeze()
    } else {
      this.resume()
    }
    return this.currentMode
  }

  /**
   * Seeks directly to chronological index `index` in `[0, frameCount() - 1]` and enters `"scrub"`
   * mode. Returns the clamped chronological index (`-1` if empty).
   */
  seekIndex(index: number): number {
    const len = this.buffer.length()
    if (len === 0) {
      this.currentMode = "scrub"
      this.pinnedSeq = -1
      this.pinnedFallback = null
      return -1
    }
    const clamped = Math.max(0, Math.min(len - 1, Math.floor(Number.isFinite(index) ? index : len - 1)))
    this.currentMode = "scrub"
    this.pinnedSeq = this.minSeq() + clamped
    this.pinnedFallback = this.buffer.get(clamped) ?? null
    return clamped
  }

  /**
   * Steps relative to the current frame by `delta` (negative = backward in history, positive =
   * forward). Stepping backward from `"live"` automatically enters `"scrub"` mode.
   */
  stepDelta(delta: number): number {
    const len = this.buffer.length()
    if (len === 0) return -1
    const safeDelta = Number.isFinite(delta) ? Math.trunc(delta) : 0
    const base = this.currentIndex()
    const target = Math.max(0, Math.min(len - 1, (base < 0 ? len - 1 : base) + safeDelta))
    return this.seekIndex(target)
  }

  /**
   * Seeks to normalized timeline position `t` in `[0, 1]` (`0` = oldest retained, `1` = newest).
   */
  seekNormalized(t: number): number {
    const len = this.buffer.length()
    if (len === 0) return -1
    const clampedT = Number.isFinite(t) ? Math.min(1, Math.max(0, t)) : 1
    return this.seekIndex(Math.round(clampedT * (len - 1)))
  }

  /**
   * Current chronological index in `[0, frameCount() - 1]`, or `-1` when empty.
   * If a pinned frame was evicted by `> capacity` live pushes while frozen, returns `0`.
   */
  currentIndex(): number {
    const len = this.buffer.length()
    if (len === 0) return -1
    if (this.currentMode === "live") {
      return len - 1
    }
    if (this.pinnedSeq < 0) return 0
    const offset = this.pinnedSeq - this.minSeq()
    if (offset < 0) return 0
    if (offset >= len) return len - 1
    return offset
  }

  /** Normalized playhead position in `[0, 1]` (`1` when live or single-frame). */
  normalizedPosition(): number {
    const len = this.buffer.length()
    if (len <= 1) return 1
    const idx = this.currentIndex()
    return idx < 0 ? 1 : idx / (len - 1)
  }

  /**
   * Returns the active frame: latest frame in `"live"` mode, or exact frozen/scrubbed frame in
   * `"frozen"` / `"scrub"` mode.
   */
  currentFrame(): T | null {
    const len = this.buffer.length()
    if (this.currentMode === "live") {
      return len > 0 ? (this.buffer.latest() ?? null) : null
    }
    if (len > 0 && this.pinnedSeq >= this.minSeq() && this.pinnedSeq <= this.maxSeq()) {
      const frame = this.buffer.get(this.pinnedSeq - this.minSeq())
      if (frame !== undefined) return frame
    }
    return this.pinnedFallback
  }

  /** Clears recorded history and resets to `"live"` mode. */
  clear(): void {
    this.buffer.clear()
    this.currentMode = "live"
    this.pinnedSeq = -1
    this.pinnedFallback = null
  }
}

export const createReplayController = <T>(
  options?: ReplayControllerOptions<T>
): ReplayController<T> => new ReplayController<T>(options)

// ---- Latest-Value Coalescing Stream Binding ----

export interface BindStreamOptions<T, E = never> {
  /** Optional `ReplayController<T>` recording every incoming frame and gating live updates while frozen. */
  readonly replay?: ReplayController<T> | undefined
  /** Optional standalone `TelemetryRingBuffer<T>` to record incoming frames into. */
  readonly ringBuffer?: TelemetryRingBuffer<T> | undefined
  /** Optional error observer if the upstream stream fails. */
  readonly onError?: ((error: E) => void) | undefined
}

export interface StreamBindingHandle<T> {
  readonly producerFiber: Fiber.Fiber<void, never>
  readonly consumerFiber: Fiber.Fiber<void, never>
  readonly receivedCount: () => number
  readonly appliedCount: () => number
  readonly coalescedCount: () => number
  readonly latest: () => T | undefined
}

/**
 * Consumes an `Effect.Stream<T, E, R>` inside scoped background fibers with O(1) latest-value
 * coalescing (`Queue.sliding(1)`), guaranteeing fast telemetry producers never backpressure or
 * build unbounded queues while `applyFrame` always receives the freshest frame.
 *
 * When `options.replay` is supplied, every incoming frame is recorded into history while live
 * updates to `applyFrame` pause automatically while `replay.isFrozen()` is true.
 */
export const bindStreamToWorld = <T, E, R, R2 = never>(
  stream: Stream.Stream<T, E, R>,
  applyFrame: (frame: T) => void | Effect.Effect<void, never, R2>,
  options: BindStreamOptions<T, E> = {}
): Effect.Effect<StreamBindingHandle<T>, never, Scope.Scope | R | R2> =>
  Effect.gen(function* () {
    // Sliding queue of capacity 1 coalesces bursts into the single latest value with zero backpressure
    const mailbox = yield* Queue.sliding<T, Cause.Done>(1)
    const DONE_SENTINEL = Symbol("effect-3d.stream.done")

    let received = 0
    let applied = 0
    let coalesced = 0
    let latestFrame: T | undefined

    const runApply = (frame: T): Effect.Effect<void, never, R2> =>
      Effect.suspend(() => {
        const res = applyFrame(frame)
        if (Effect.isEffect(res)) {
          return res as Effect.Effect<void, never, R2>
        }
        return Effect.void
      })

    // Consumer fiber: takes coalesced latest frames one-by-one until mailbox ends or Scope closes
    const consumerFiber = yield* Effect.forkScoped(
      Effect.gen(function* () {
        while (true) {
          const item = yield* Queue.take(mailbox).pipe(
            Effect.catch(() => Effect.succeed<typeof DONE_SENTINEL>(DONE_SENTINEL))
          )
          if (item === DONE_SENTINEL) break
          applied += 1
          yield* runApply(item as T)
        }
      })
    )

    // Producer fiber: drains upstream stream non-blockingly into replay buffer + sliding(1) mailbox
    const producerFiber = yield* Effect.forkScoped(
      stream.pipe(
        Stream.runForEach((frame) =>
          Effect.sync(() => {
            received += 1
            latestFrame = frame
            options.replay?.push(frame)
            options.ringBuffer?.push(frame)
            if (options.replay?.isFrozen()) {
              return
            }
            const beforeSize = Queue.sizeUnsafe(mailbox)
            if (beforeSize !== undefined && beforeSize >= 1) {
              coalesced += 1
            }
            Queue.offerUnsafe(mailbox, frame)
          })
        ),
        Effect.catch((err) =>
          Effect.sync(() => {
            options.onError?.(err)
          })
        ),
        Effect.ensuring(
          Effect.sync(() => {
            Queue.endUnsafe(mailbox)
          })
        )
      )
    )

    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        Queue.endUnsafe(mailbox)
      })
    )

    return {
      producerFiber,
      consumerFiber,
      receivedCount: () => received,
      appliedCount: () => applied,
      coalescedCount: () => coalesced,
      latest: () => latestFrame
    }
  })
