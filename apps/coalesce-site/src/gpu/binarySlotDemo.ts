import { Effect } from "effect"
import { CoalesceBinaryPort } from "@openagentsinc/coalesce"
import { createCoalesceTearSimulator } from "@openagentsinc/coalesce/testing/CoalesceTearTestLayer.ts"

export interface BinarySlotDemoState {
  readonly slotId: string
  readonly generation: string
  readonly byteLength: number
  readonly samples: ReadonlyArray<number>
  readonly fenceStatus: string
  readonly fenceRejected: boolean
}

const sim = createCoalesceTearSimulator({ maxSlots: 8, gpuBackend: "none" })
const DEMO_SLOT_ID = "audio-rms-0"

const buildWave = (phase: number): Float32Array => {
  const arr = new Float32Array(24)
  for (let i = 0; i < arr.length; i++) {
    const t = i / (arr.length - 1)
    const env = 0.25 + 0.75 * Math.sin(t * Math.PI)
    const osc = 0.5 + 0.5 * Math.sin(t * Math.PI * 3.5 + phase)
    arr[i] = Math.max(0.08, Math.min(0.95, env * (0.28 + 0.65 * osc)))
  }
  return arr
}

export const INITIAL_SLOT_STATE: BinarySlotDemoState = {
  slotId: DEMO_SLOT_ID,
  generation: "0",
  byteLength: 0,
  samples: Array.from(buildWave(0)),
  fenceStatus: "Ready",
  fenceRejected: false
}

export const writeDemoSlotFrameEffect = (
  phase: number
): Effect.Effect<BinarySlotDemoState> =>
  Effect.gen(function* () {
    const payload = buildWave(phase)
    const shm = yield* CoalesceBinaryPort
    const written = yield* shm.writeSlot(DEMO_SLOT_ID, payload)
    const snap = yield* shm.readSlot(DEMO_SLOT_ID, written.generation)
    return {
      slotId: DEMO_SLOT_ID,
      generation: snap.generation.toString(),
      byteLength: snap.buffer.byteLength,
      samples: Array.from(payload),
      fenceStatus: `Matched gen ${snap.generation.toString()}`,
      fenceRejected: false
    }
  }).pipe(
    Effect.provide(sim.layer),
    Effect.orDie
  )

export const probeStaleGenerationEffect = (
  currentGen: string
): Effect.Effect<BinarySlotDemoState> =>
  Effect.gen(function* () {
    const parsed = BigInt(currentGen)
    const shm = yield* CoalesceBinaryPort
    // Ensure generation >= 2 so expectedGen >= 1 is strictly stale (0 means "any generation").
    const fresh =
      parsed < 2n
        ? yield* (function* () {
            if (parsed === 0n) yield* shm.writeSlot(DEMO_SLOT_ID, buildWave(0.2))
            return yield* shm.writeSlot(DEMO_SLOT_ID, buildWave(0.9))
          })()
        : yield* shm.readSlot(DEMO_SLOT_ID)
    const staleGen = fresh.generation - 1n
    const probe = yield* shm.readSlot(DEMO_SLOT_ID, staleGen).pipe(
      Effect.match({
        onFailure: (err) => ({
          rejected: true,
          status: `${err.code} (${err.status})`
        }),
        onSuccess: (s) => ({
          rejected: false,
          status: `gen ${s.generation.toString()}`
        })
      })
    )
    const arr = new Float32Array(fresh.buffer.slice(0))
    return {
      slotId: DEMO_SLOT_ID,
      generation: fresh.generation.toString(),
      byteLength: fresh.buffer.byteLength,
      samples: Array.from(arr),
      fenceStatus: probe.rejected
        ? `Rejected stale gen ${staleGen.toString()}: ${probe.status}`
        : probe.status,
      fenceRejected: probe.rejected
    }
  }).pipe(
    Effect.provide(sim.layer),
    Effect.orDie
  )
