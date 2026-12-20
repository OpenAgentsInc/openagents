// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception — PLG-03 #14930 lock-free 64-byte SharedArrayBuffer 3-tier hang attribution watchdog)
import { Duration, Effect, Schema } from "effect"

export const SAB_WATCHDOG_BYTE_LENGTH = 64 as const
export const SAB_WATCHDOG_INT32_LENGTH = 16 as const

export const SAB_SLOT_STATE = 0 as const
export const SAB_SLOT_EPOCH_STAMP = 1 as const
export const SAB_SLOT_PLUGIN_INDEX = 2 as const
export const SAB_SLOT_HOOK_INDEX = 3 as const
export const SAB_SLOT_ENTER_MS_LOW = 4 as const
export const SAB_SLOT_ENTER_MS_HIGH = 5 as const
export const SAB_SLOT_ACCUMULATED_GUEST_MS = 6 as const

export const SAB_STATE_IDLE = 0 as const
export const SAB_STATE_EXECUTING_GUEST = 1 as const
export const SAB_STATE_AWAITING_HOST_IO = 2 as const
export const SAB_STATE_FAULTED = 3 as const

export type SabWatchdogStateCode =
  | typeof SAB_STATE_IDLE
  | typeof SAB_STATE_EXECUTING_GUEST
  | typeof SAB_STATE_AWAITING_HOST_IO
  | typeof SAB_STATE_FAULTED

export const DEFAULT_SAB_SAMPLE_INTERVAL_MS = 20 as const
export const DEFAULT_SAB_CPU_SLICE_BUDGET_MS = 120 as const
export const HARD_MAX_SAB_EVICTION_WALL_MS = 250 as const

const TWO_POW_32 = 4_294_967_296

export class ModHangEvictedError extends Schema.TaggedError<ModHangEvictedError>()(
  "ModHangEvictedError",
  {
    pluginId: Schema.String,
    hookName: Schema.String,
    pluginSlotIndex: Schema.Number,
    hookSlotIndex: Schema.Number,
    elapsedGuestCpuMs: Schema.Number,
    epochStamp: Schema.Number,
    evictedAtMs: Schema.Number,
    message: Schema.String
  }
) {}

export interface SabWatchdogBuffer {
  readonly sab: SharedArrayBuffer
  readonly view: Int32Array
}

export interface SabWatchdogSlotResolver {
  readonly resolvePluginId: (pluginSlotIndex: number) => string
  readonly resolveHookName: (hookSlotIndex: number) => string
}

export interface SabWatchdogSample {
  readonly state: SabWatchdogStateCode
  readonly epochStamp: number
  readonly pluginSlotIndex: number
  readonly hookSlotIndex: number
  readonly pluginId: string
  readonly hookName: string
  readonly enterMonotonicMs: number
  readonly currentSliceGuestMs: number
  readonly totalGuestCpuMs: number
  readonly consistentSnapshot: boolean
}

export interface SabWatchdogHangBlame {
  readonly pluginId: string
  readonly hookName: string
  readonly pluginSlotIndex: number
  readonly hookSlotIndex: number
  readonly elapsedGuestCpuMs: number
  readonly epochStamp: number
}

export type SabWatchdogVerdict =
  | { readonly hung: false }
  | {
      readonly hung: true
      readonly blame: SabWatchdogHangBlame
    }

/**
 * Cross-thread monotonic millisecond clock (`performance.timeOrigin + performance.now()`),
 * aligned across main thread and `node:worker_threads` isolates.
 */
export function readSharedMonotonicMs(): number {
  return Math.floor(performance.timeOrigin + performance.now())
}

export function createSabWatchdogBuffer(): SabWatchdogBuffer {
  const sab = new SharedArrayBuffer(SAB_WATCHDOG_BYTE_LENGTH)
  const view = new Int32Array(sab)
  Atomics.store(view, SAB_SLOT_STATE, SAB_STATE_IDLE)
  Atomics.store(view, SAB_SLOT_EPOCH_STAMP, 0)
  Atomics.store(view, SAB_SLOT_PLUGIN_INDEX, -1)
  Atomics.store(view, SAB_SLOT_HOOK_INDEX, -1)
  Atomics.store(view, SAB_SLOT_ENTER_MS_LOW, 0)
  Atomics.store(view, SAB_SLOT_ENTER_MS_HIGH, 0)
  Atomics.store(view, SAB_SLOT_ACCUMULATED_GUEST_MS, 0)
  return { sab, view }
}

export function writeAtomicMonotonicMs(view: Int32Array, monotonicMs: number): void {
  const clamped = Math.max(0, Math.floor(monotonicMs))
  const high = Math.floor(clamped / TWO_POW_32) | 0
  const low = clamped | 0
  Atomics.store(view, SAB_SLOT_ENTER_MS_HIGH, high)
  Atomics.store(view, SAB_SLOT_ENTER_MS_LOW, low)
}

export function readAtomicMonotonicMs(view: Int32Array): number {
  let h1 = Atomics.load(view, SAB_SLOT_ENTER_MS_HIGH)
  let low = Atomics.load(view, SAB_SLOT_ENTER_MS_LOW) >>> 0
  const h2 = Atomics.load(view, SAB_SLOT_ENTER_MS_HIGH)
  if (h1 !== h2) {
    h1 = h2
    low = Atomics.load(view, SAB_SLOT_ENTER_MS_LOW) >>> 0
  }
  return h1 * TWO_POW_32 + low
}

function sabBeginSeqWrite(view: Int32Array): number {
  const cur = Atomics.load(view, SAB_SLOT_EPOCH_STAMP)
  const odd = (cur & 1) === 0 ? ((cur + 1) | 0) : cur
  Atomics.store(view, SAB_SLOT_EPOCH_STAMP, odd)
  return odd
}

function sabEndSeqWrite(view: Int32Array, odd: number): number {
  const even = (odd + 1) | 0
  Atomics.store(view, SAB_SLOT_EPOCH_STAMP, even)
  return even
}

/**
 * Marks entry into synchronous guest mod execution (`state = 1`) inside an odd/even Seqlock write.
 */
export function sabMarkGuestEnter(
  view: Int32Array,
  pluginSlotIndex: number,
  hookSlotIndex: number,
  nowMs: number = readSharedMonotonicMs()
): number {
  const odd = sabBeginSeqWrite(view)
  Atomics.store(view, SAB_SLOT_STATE, SAB_STATE_IDLE)
  Atomics.store(view, SAB_SLOT_PLUGIN_INDEX, pluginSlotIndex | 0)
  Atomics.store(view, SAB_SLOT_HOOK_INDEX, hookSlotIndex | 0)
  Atomics.store(view, SAB_SLOT_ACCUMULATED_GUEST_MS, 0)
  writeAtomicMonotonicMs(view, nowMs)
  Atomics.store(view, SAB_SLOT_STATE, SAB_STATE_EXECUTING_GUEST)
  return sabEndSeqWrite(view, odd)
}

/**
 * Marks suspension for legitimate host I/O (`state = 2`).
 * Transitions `epochStamp` to odd and `state -> 2` BEFORE updating `accumulatedGuestMs`
 * so a concurrent `sabSampleWatchdogState` reader can never double-count `2 * sliceMs`.
 */
export function sabMarkHostIoSuspend(
  view: Int32Array,
  nowMs: number = readSharedMonotonicMs()
): void {
  const curState = Atomics.load(view, SAB_SLOT_STATE)
  const enterMs = curState === SAB_STATE_EXECUTING_GUEST ? readAtomicMonotonicMs(view) : 0
  const odd = sabBeginSeqWrite(view)
  Atomics.store(view, SAB_SLOT_STATE, SAB_STATE_AWAITING_HOST_IO)
  if (curState === SAB_STATE_EXECUTING_GUEST) {
    const sliceMs = Math.max(0, Math.floor(nowMs) - enterMs)
    Atomics.add(view, SAB_SLOT_ACCUMULATED_GUEST_MS, sliceMs | 0)
  }
  sabEndSeqWrite(view, odd)
}

/**
 * Marks resumption of guest execution after host I/O completes (`state = 1`),
 * explicitly restoring `(pluginSlotIndex, hookSlotIndex)` so concurrent sibling calls
 * during host I/O wait can never misattribute blame.
 */
export function sabMarkHostIoResume(
  view: Int32Array,
  pluginSlotIndex?: number,
  hookSlotIndex?: number,
  nowMs: number = readSharedMonotonicMs()
): void {
  const odd = sabBeginSeqWrite(view)
  if (typeof pluginSlotIndex === "number") {
    Atomics.store(view, SAB_SLOT_PLUGIN_INDEX, pluginSlotIndex | 0)
  }
  if (typeof hookSlotIndex === "number") {
    Atomics.store(view, SAB_SLOT_HOOK_INDEX, hookSlotIndex | 0)
  }
  writeAtomicMonotonicMs(view, nowMs)
  Atomics.store(view, SAB_SLOT_STATE, SAB_STATE_EXECUTING_GUEST)
  sabEndSeqWrite(view, odd)
}

/**
 * Marks clean completion of guest execution (`state = 0`).
 */
export function sabMarkGuestIdle(view: Int32Array): void {
  const odd = sabBeginSeqWrite(view)
  Atomics.store(view, SAB_SLOT_STATE, SAB_STATE_IDLE)
  Atomics.store(view, SAB_SLOT_ACCUMULATED_GUEST_MS, 0)
  sabEndSeqWrite(view, odd)
}

/**
 * Marks faulted/evicted worker state (`state = 3`).
 */
export function sabMarkFaulted(view: Int32Array): void {
  const odd = sabBeginSeqWrite(view)
  Atomics.store(view, SAB_SLOT_STATE, SAB_STATE_FAULTED)
  sabEndSeqWrite(view, odd)
}

function normalizeStateCode(raw: number): SabWatchdogStateCode {
  if (
    raw === SAB_STATE_IDLE ||
    raw === SAB_STATE_EXECUTING_GUEST ||
    raw === SAB_STATE_AWAITING_HOST_IO ||
    raw === SAB_STATE_FAULTED
  ) {
    return raw
  }
  return SAB_STATE_FAULTED
}

/**
 * Performs a lock-free odd/even Seqlock atomic read of the 64-byte watchdog buffer.
 * Any odd `epochStamp` or `e1 !== e2` indicates an in-flight writer transition and yields
 * `consistentSnapshot: false` (`currentSliceGuestMs: 0`).
 */
export function sabSampleWatchdogState(
  view: Int32Array,
  resolver: SabWatchdogSlotResolver,
  nowMs: number = readSharedMonotonicMs()
): SabWatchdogSample {
  const e1 = Atomics.load(view, SAB_SLOT_EPOCH_STAMP)
  const s1 = normalizeStateCode(Atomics.load(view, SAB_SLOT_STATE))
  const pluginSlotIndex = Atomics.load(view, SAB_SLOT_PLUGIN_INDEX)
  const hookSlotIndex = Atomics.load(view, SAB_SLOT_HOOK_INDEX)
  const enterMonotonicMs = readAtomicMonotonicMs(view)
  const accumulatedMs = Math.max(0, Atomics.load(view, SAB_SLOT_ACCUMULATED_GUEST_MS))
  const s2 = normalizeStateCode(Atomics.load(view, SAB_SLOT_STATE))
  const e2 = Atomics.load(view, SAB_SLOT_EPOCH_STAMP)

  const pluginId = resolver.resolvePluginId(pluginSlotIndex)
  const hookName = resolver.resolveHookName(hookSlotIndex)
  const consistentSnapshot = (e1 & 1) === 0 && e1 === e2 && s1 === s2

  if (s1 !== SAB_STATE_EXECUTING_GUEST || !consistentSnapshot) {
    return {
      state: s2,
      epochStamp: e2,
      pluginSlotIndex,
      hookSlotIndex,
      pluginId,
      hookName,
      enterMonotonicMs,
      currentSliceGuestMs: 0,
      totalGuestCpuMs: consistentSnapshot && s2 === SAB_STATE_AWAITING_HOST_IO ? accumulatedMs : 0,
      consistentSnapshot
    }
  }

  const currentSliceGuestMs = Math.max(0, Math.floor(nowMs) - enterMonotonicMs)
  const totalGuestCpuMs = accumulatedMs + currentSliceGuestMs

  return {
    state: SAB_STATE_EXECUTING_GUEST,
    epochStamp: e1,
    pluginSlotIndex,
    hookSlotIndex,
    pluginId,
    hookName,
    enterMonotonicMs,
    currentSliceGuestMs,
    totalGuestCpuMs,
    consistentSnapshot: true
  }
}

export function evaluateSabWatchdogSample(
  sample: SabWatchdogSample,
  cpuSliceBudgetMs: number = DEFAULT_SAB_CPU_SLICE_BUDGET_MS
): SabWatchdogVerdict {
  const budget = Math.max(10, Math.floor(cpuSliceBudgetMs))
  if (
    sample.state !== SAB_STATE_EXECUTING_GUEST ||
    !sample.consistentSnapshot ||
    sample.totalGuestCpuMs < budget
  ) {
    return { hung: false }
  }
  return {
    hung: true,
    blame: {
      pluginId: sample.pluginId,
      hookName: sample.hookName,
      pluginSlotIndex: sample.pluginSlotIndex,
      hookSlotIndex: sample.hookSlotIndex,
      elapsedGuestCpuMs: sample.totalGuestCpuMs,
      epochStamp: sample.epochStamp
    }
  }
}

export interface RunSabWatchdogLoopOptions {
  readonly view: Int32Array
  readonly resolver: SabWatchdogSlotResolver
  readonly sampleIntervalMs?: number | undefined
  readonly cpuSliceBudgetMs?: number | undefined
  readonly isStopped: () => boolean
  readonly onHangDetected: (blame: SabWatchdogHangBlame) => Effect.Effect<void>
}

export const runSabWatchdogLoopEffect = (
  options: RunSabWatchdogLoopOptions
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const intervalMs = Math.max(
      5,
      Math.min(50, Math.floor(options.sampleIntervalMs ?? DEFAULT_SAB_SAMPLE_INTERVAL_MS))
    )
    const budgetMs = Math.max(
      15,
      Math.floor(options.cpuSliceBudgetMs ?? DEFAULT_SAB_CPU_SLICE_BUDGET_MS)
    )

    while (!options.isStopped()) {
      yield* Effect.sleep(Duration.millis(intervalMs))
      if (options.isStopped()) {
        return
      }
      const sample = sabSampleWatchdogState(options.view, options.resolver)
      const verdict = evaluateSabWatchdogSample(sample, budgetMs)
      if (verdict.hung) {
        sabMarkFaulted(options.view)
        yield* options.onHangDetected(verdict.blame)
        return
      }
    }
  })
