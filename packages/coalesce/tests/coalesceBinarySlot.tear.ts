/**
 * Tear Effect 4 Concurrent Model Suite (`@anomaly/tear/mbt` + `EffectHostScheduler`)
 * for `#15054` (`CoalesceBinaryPort` zero-copy `psionic://shm` generation-fenced slot ring).
 *
 * Drives overlapping writers and expected-generation readers (`concurrency: 2`) across
 * bounded binary slots (`maxSlots: 3`), verifying:
 *   1. Exact Float32Array payload integrity (0% base64, 0 torn reads).
 *   2. Monotonic per-slot generation advancement.
 *   3. HTTP `409` (`stale_generation`) fencing whenever a reader's `expectedGen` lags
 *      behind a concurrent writer's committed generation.
 *   4. Clean bounded LRU ring eviction (`404 slot_not_found`) without corrupting surviving slots.
 *
 * Planted bug (`--plant-bug`): `stale-shm-gen-aba` (strictly harness-only via
 * `skipStaleGenerationFenceForBugTest`, never in shipped production code) disables the
 * `409` generation fence so stale readers silently observe newer payload bytes under
 * an old `expectedGen`.
 */
import { EffectHostScheduler } from "@anomaly/tear/host/effect"
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import * as Effect from "effect/Effect"
import {
  CSHM_DTYPE_F32,
  CoalesceBinaryPort,
  createCoalesceTearSimulator,
  viewSlotAsFloat32Array
} from "../src/index.ts"

const SLOTS = ["voice.vad", "psionic.embed", "gpu.instances", "camera.patch"] as const
type SlotName = (typeof SLOTS)[number]

type Act =
  | { readonly tag: "write"; readonly slotId: SlotName; readonly seedVal: number; readonly len: number }
  | { readonly tag: "readLatest"; readonly slotId: SlotName }
  | { readonly tag: "readStaleAfterBump"; readonly slotId: SlotName; readonly seedVal: number }
  | { readonly tag: "readExpected"; readonly slotId: SlotName; readonly expectedGen: number }
  | { readonly tag: "readRetry"; readonly slotId: SlotName; readonly expectedGen: number }

type Reply =
  | { readonly tag: "wrote"; readonly slotId: SlotName; readonly generation: number }
  | { readonly tag: "readOk"; readonly slotId: SlotName; readonly generation: number }
  | { readonly tag: "readErr"; readonly slotId: SlotName; readonly status: number; readonly code: string }

interface ShmSnapshot {
  readonly liveSlotCount: number
  readonly maxLiveSlotCountObserved: number
  readonly monotonicViolations: number
  readonly payloadIntegrityViolations: number
  readonly staleFenceViolations: number
  readonly unexpectedErrorStatuses: number
  readonly highestGenBySlot: Readonly<Record<string, number>>
}

function buildFloatVector(seedVal: number, len: number): Float32Array {
  const out = new Float32Array(len)
  for (let i = 0; i < len; i++) {
    out[i] = seedVal * 10 + i * 0.5
  }
  return out
}

function floatVectorsEqual(a: ReadonlyArray<number>, b: ReadonlyArray<number>): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}

class CoalesceShmTearHarness {
  readonly scheduler = new EffectHostScheduler()
  private readonly sim: ReturnType<typeof createCoalesceTearSimulator>
  private readonly highestGen = new Map<string, number>()
  private readonly historyBySlotGen = new Map<string, ReadonlyArray<number>>()
  private maxLiveSlotCountObserved = 0
  private monotonicViolations = 0
  private payloadIntegrityViolations = 0
  private staleFenceViolations = 0
  private unexpectedErrorStatuses = 0

  constructor(plantBug: boolean) {
    this.sim = createCoalesceTearSimulator({
      maxSlots: 3,
      skipStaleGenerationFenceForBugTest: plantBug
    })
  }

  private recordWrite(slotId: string, generation: number, vec: Float32Array): void {
    const prev = this.highestGen.get(slotId) ?? 0
    if (generation <= prev) {
      this.monotonicViolations += 1
    } else {
      this.highestGen.set(slotId, generation)
    }
    this.historyBySlotGen.set(`${slotId}@${generation}`, Array.from(vec))
  }

  private verifyReadPayload(slotId: string, generation: number, actual: Float32Array): void {
    const expected = this.historyBySlotGen.get(`${slotId}@${generation}`)
    if (!expected || !floatVectorsEqual(Array.from(actual), expected)) {
      this.payloadIntegrityViolations += 1
    }
  }

  act(act: Act): Promise<Reply> {
    const self = this
    return this.scheduler.run(
      Effect.gen(function* () {
        const port = yield* CoalesceBinaryPort

        if (act.tag === "write") {
          const vec = buildFloatVector(act.seedVal, act.len)
          const snap = yield* port.writeSlot({
            slotId: act.slotId,
            dtype: CSHM_DTYPE_F32,
            payload: vec
          })
          const genNum = Number(snap.generation)
          self.recordWrite(act.slotId, genNum, vec)
          return {
            tag: "wrote",
            slotId: act.slotId,
            generation: genNum
          } satisfies Reply
        }

        if (act.tag === "readStaleAfterBump") {
          // Deterministically ensure >= 2 generations exist on this slot, then probe gen1
          const v1 = buildFloatVector(act.seedVal, 4)
          const w1 = yield* port.writeSlot({
            slotId: act.slotId,
            dtype: CSHM_DTYPE_F32,
            payload: v1
          })
          const gen1 = Number(w1.generation)
          self.recordWrite(act.slotId, gen1, v1)

          const v2 = buildFloatVector(act.seedVal + 5, 4)
          const w2 = yield* port.writeSlot({
            slotId: act.slotId,
            dtype: CSHM_DTYPE_F32,
            payload: v2
          })
          const gen2 = Number(w2.generation)
          self.recordWrite(act.slotId, gen2, v2)

          const staleProbe = yield* Effect.result(port.readSlot(act.slotId, BigInt(gen1)))
          if (staleProbe._tag === "Success") {
            const readGen = Number(staleProbe.success.generation)
            self.verifyReadPayload(act.slotId, readGen, viewSlotAsFloat32Array(staleProbe.success))
            if (readGen !== gen1) {
              self.staleFenceViolations += 1
            }
            return {
              tag: "readOk",
              slotId: act.slotId,
              generation: readGen
            } satisfies Reply
          }
          if (staleProbe.failure.status !== 404 && staleProbe.failure.status !== 409) {
            self.unexpectedErrorStatuses += 1
          }
          if (
            staleProbe.failure.status === 409 &&
            staleProbe.failure.activeGen !== undefined &&
            Number(staleProbe.failure.activeGen) === gen1
          ) {
            self.staleFenceViolations += 1
          }
          return {
            tag: "readErr",
            slotId: act.slotId,
            status: staleProbe.failure.status,
            code: staleProbe.failure.code
          } satisfies Reply
        }

        if (act.tag === "readLatest") {
          const res = yield* Effect.result(port.readSlot(act.slotId, 0n))
          if (res._tag === "Failure") {
            if (res.failure.status !== 404 && res.failure.status !== 409) {
              self.unexpectedErrorStatuses += 1
            }
            return {
              tag: "readErr",
              slotId: act.slotId,
              status: res.failure.status,
              code: res.failure.code
            } satisfies Reply
          }
          const genNum = Number(res.success.generation)
          self.verifyReadPayload(act.slotId, genNum, viewSlotAsFloat32Array(res.success))
          return {
            tag: "readOk",
            slotId: act.slotId,
            generation: genNum
          } satisfies Reply
        }

        if (act.tag === "readExpected") {
          const res = yield* Effect.result(port.readSlot(act.slotId, BigInt(act.expectedGen)))
          if (res._tag === "Failure") {
            if (res.failure.status !== 404 && res.failure.status !== 409) {
              self.unexpectedErrorStatuses += 1
            }
            if (
              res.failure.status === 409 &&
              res.failure.activeGen !== undefined &&
              Number(res.failure.activeGen) === act.expectedGen
            ) {
              self.staleFenceViolations += 1
            }
            return {
              tag: "readErr",
              slotId: act.slotId,
              status: res.failure.status,
              code: res.failure.code
            } satisfies Reply
          }
          const genNum = Number(res.success.generation)
          self.verifyReadPayload(act.slotId, genNum, viewSlotAsFloat32Array(res.success))
          if (genNum !== act.expectedGen) {
            self.staleFenceViolations += 1
          }
          return {
            tag: "readOk",
            slotId: act.slotId,
            generation: genNum
          } satisfies Reply
        }

        const res = yield* Effect.result(
          self.sim.readSlotWithRetry(act.slotId, BigInt(act.expectedGen), 3)
        )
        if (res._tag === "Failure") {
          if (res.failure.status !== 404 && res.failure.status !== 409) {
            self.unexpectedErrorStatuses += 1
          }
          return {
            tag: "readErr",
            slotId: act.slotId,
            status: res.failure.status,
            code: res.failure.code
          } satisfies Reply
        }
        const genNum = Number(res.success.generation)
        self.verifyReadPayload(act.slotId, genNum, viewSlotAsFloat32Array(res.success))
        return {
          tag: "readOk",
          slotId: act.slotId,
          generation: genNum
        } satisfies Reply
      }).pipe(Effect.provide(self.sim.layer))
    )
  }

  observe(): ShmSnapshot {
    const live = this.sim.inspectSlots()
    if (live.length > this.maxLiveSlotCountObserved) {
      this.maxLiveSlotCountObserved = live.length
    }
    for (const s of live) {
      const recorded = this.historyBySlotGen.get(`${s.slotId}@${Number(s.generation)}`)
      if (!recorded || s.byteLength !== recorded.length * 4) {
        this.payloadIntegrityViolations += 1
      }
    }
    const highestGenBySlot: Record<string, number> = {}
    for (const [k, v] of this.highestGen.entries()) {
      highestGenBySlot[k] = v
    }
    return {
      liveSlotCount: live.length,
      maxLiveSlotCountObserved: this.maxLiveSlotCountObserved,
      monotonicViolations: this.monotonicViolations,
      payloadIntegrityViolations: this.payloadIntegrityViolations,
      staleFenceViolations: this.staleFenceViolations,
      unexpectedErrorStatuses: this.unexpectedErrorStatuses,
      highestGenBySlot
    }
  }
}

const shmHost = host<CoalesceShmTearHarness, Act, Reply, ShmSnapshot>({
  scheduler: (h) => h.scheduler,
  open: (ctx) => new CoalesceShmTearHarness(ctx.bug === "stale-shm-gen-aba"),
  act: (h, act) => h.act(act),
  observe: (h) => h.observe()
})

interface ModelState {
  stepSeq: number
}

export default test<Act, ModelState, { shm: typeof shmHost }>({
  id: "coalesce-binary-slot-ring",
  description:
    "Concurrent Effect 4 MBT verification of CoalesceBinaryPort zero-copy CSHM generation-fenced slot ring (409 stale-generation fence + bounded LRU ring)",
  bug: "stale-shm-gen-aba",
  maxSteps: 14,
  concurrency: 2,
  hosts: { shm: shmHost },
  state: () => ({ stepSeq: 0 }),
  choices(w): Choice<Act>[] {
    const out: Choice<Act>[] = []
    const highestBySlot = w.snapshots.shm?.highestGenBySlot ?? {}
    for (const slotId of SLOTS) {
      for (const seedVal of [1, 2, 3]) {
        out.push(choice({ tag: "write", slotId, seedVal, len: 4 }, 3))
      }
      out.push(choice({ tag: "readStaleAfterBump", slotId, seedVal: 2 }, 4))
      out.push(choice({ tag: "readLatest", slotId }, 2))
      const knownGen = highestBySlot[slotId] ?? 1
      out.push(choice({ tag: "readExpected", slotId, expectedGen: knownGen }, 3))
      if (knownGen > 1) {
        out.push(choice({ tag: "readExpected", slotId, expectedGen: knownGen - 1 }, 4))
        out.push(choice({ tag: "readRetry", slotId, expectedGen: knownGen - 1 }, 2))
      }
    }
    return out
  },
  act(w, a) {
    w.state.stepSeq += 1
    w.hosts.shm.send(a)
  },
  check(w) {
    const snap = w.snapshots.shm
    assert(snap.maxLiveSlotCountObserved <= 3, "slot-ring-bounded-by-maxSlots")
    expect(snap.monotonicViolations, "generation-strictly-monotonic").toEqual(0)
    expect(snap.payloadIntegrityViolations, "exact-zero-copy-float32-payload-integrity").toEqual(0)
    expect(snap.staleFenceViolations, "http-409-stale-generation-fence-enforced").toEqual(0)
    expect(snap.unexpectedErrorStatuses, "shm-errors-strictly-404-or-409").toEqual(0)
  }
})
