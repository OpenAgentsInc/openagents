# Testing Coalesce Apps (`@anomaly/tear`, `CoalesceTearTestLayer` & `SimClock`)

`@openagentsinc/coalesce/testing` re-exports 100% of `@openagentsinc/server-core/testing` (`DbTestLayer`, `RefreshDatabase`, `QueueTestLayer`, `WorkflowTestLayer`, `MailTestLayer`, `NotificationTestLayer`, `StorageTestLayer`, `CacheTestLayer`, `EventTestLayer`, `BroadcastTestLayer`, `HttpClientTestLayer`, `AiTestLayer`, `VirtualClock`) and layers Coalesce's deterministic native-bridge simulator and Coax-synchronized virtual clock.

For `VirtualClock`, `DbTestLayer`, and `AiTestLayer` helpers, see `@openagentsinc/coalesce/testing` (backed by `@openagentsinc/server-core/testing`).

## `CoalesceTearTestLayer` & `createCoalesceTearSimulator`

`createCoalesceTearSimulator` provides an in-memory, PCT-yield-instrumented Effect `Layer` for `CoalesceBinaryPort`, `CoalesceHostPort`, and `CoalesceSurfacePort`—enforcing the exact 49 admitted RPCs, root `Grant { via }` chains, LRU slot eviction, and monotonic `u64` `CSHM` ABA generation fencing (`409` `stale_generation`):

```ts
import {
  CSHM_DTYPE_F32,
  CoalesceBinaryPort,
  CoalesceSurfacePort
} from "@openagentsinc/coalesce"
import { createCoalesceTearSimulator } from "@openagentsinc/coalesce/testing"
import { Effect } from "effect"

export const verifyShmAndGpuSurface = Effect.gen(function* () {
  const sim = createCoalesceTearSimulator({
    maxSlots: 4,
    gpuBackend: "metal",
    grants: [
      {
        via: ["tests/workbench.tear.ts"],
        capabilities: ["gpu.surface.set", "core.ping"]
      }
    ]
  })

  return yield* Effect.gen(function* () {
    const binary = yield* CoalesceBinaryPort
    const surface = yield* CoalesceSurfacePort

    const slot = yield* binary.writeSlot({
      slotId: "audio.waveform",
      dtype: CSHM_DTYPE_F32,
      payload: new Float32Array([0.25, 0.5, 0.75, 1.0])
    })
    const receipt = yield* surface.setSurface({
      surfaceId: "pair-backdrop",
      scene: "pair_portal",
      visible: true
    })

    return {
      generation: slot.generation,
      activeSlots: sim.inspectSlots().length,
      gpuVisible: receipt.visible
    }
  }).pipe(Effect.provide(sim.layer))
})
```

## Synchronized `SimClock` (`VirtualClock.onTick` -> `coaxEpochMs`)

`makeSimClock` and `SimClockLayer` wrap `@openagentsinc/server-core/testing`'s `makeVirtualClock` `onTick` hook so advancing time via **either** `SimClock.travel("3 days")` or `VirtualClock.travel("3 days")` updates:
1. Effect `Clock` (`Clock.currentTimeMillis` and fiber `Effect.sleep` waiters)
2. Effuse 5-table `WorkflowTestLayer` timers, rate limiters, and cache TTLs
3. Coax native simulation epoch (`SimClock.coaxEpochMs()` `bigint` + `onCoaxSync` listeners)

```ts
import { Workflow } from "@openagentsinc/coalesce/server"
import {
  DbTestLayer,
  SimClock,
  SimClockLayer,
  WorkflowTestLayer
} from "@openagentsinc/coalesce/testing"
import { Effect, Layer } from "effect"

export const makeSynchronizedTestLayer = () => {
  const simLayer = SimClockLayer("2026-12-25T00:00:00.000Z")
  const dbLayer = DbTestLayer({ url: "sqlite::memory:" }).pipe(Layer.provide(simLayer))
  const wfLayer = WorkflowTestLayer.pipe(Layer.provide(Layer.mergeAll(dbLayer, simLayer)))
  return Layer.mergeAll(simLayer, dbLayer, wfLayer)
}

export const advanceClockAndReadCoaxEpoch = Effect.gen(function* () {
  const wf = yield* Workflow
  void wf
  yield* SimClock.travel("30 seconds")
  return yield* SimClock.coaxEpochMs()
}).pipe(Effect.provide(makeSynchronizedTestLayer()))
```

## Stateful `@anomaly/tear` Model Tests (`*.tear.ts`)

Coalesce verifies concurrent invariants across `coalesceBinarySlot.tear.ts` (concurrent readers/writers + LRU eviction ABA fencing), `psionicMobileHwPolicy.tear.ts` (Jetsam/thermal escalation), `pairScene3dAirlock.tear.ts`, `zeratulPureGpuWorkbench.tear.ts`, and `otaPmu1WgslRollback.tear.ts` (2-strike shader quarantine). Every `*.tear.ts` suite is registered in `scripts/tear-suites.d/` with a harness-only `--plant-bug` mutation check.
