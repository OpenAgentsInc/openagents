# Testing with `@anomaly/tear` & `SimClock`

Coalesce treats deterministic property-based testing, stateful model testing, storage fault injection, and virtual time as first-class citizens via `@anomaly/tear`, `@openagentsinc/coalesce` (`CoalesceTearTestLayer`), and `@openagentsinc/coalesce/testing`.

## Subsystem Test Layers (`@openagentsinc/coalesce/testing`)

Swap real infrastructure for fast, deterministic Effect `Layer`s with zero global mocking or module monkey-patching:

| Test Layer | Replaces | Built-In Assertions & Capabilities |
| --- | --- | --- |
| `CoalesceTearTestLayer` (`createCoalesceTearSimulator`) | `CoalesceHostPort`, `CoalesceBinaryPort`, `CoalesceSurfacePort` | Seeded `CSHM` binary slot LRU ring, `Grant { via }` enforcement, `PMU1` / `PSB1` simulation, `inspectSlots()`, `inspectSurfaces()`. |
| `DbTestLayer` (`RefreshDatabase`) | `Db` | Per-test `SAVEPOINT` rollback isolation over SQLite, PostgreSQL, or MySQL + `DbGates` storage fault hooks. |
| `QueueTestLayer` | `Queue` | `assertDispatched`, `assertNotDispatched`, `assertBatchedJob`, `drainAll()`. |
| `WorkflowTestLayer` | `Workflow` | Deterministic 5-table replay + instant `SimClock` `run.sleep` wakeups. |
| `MailTestLayer` | `Mail` | `assertSent`, `assertNothingSent`, attachment & recipient inspection. |
| `HttpClientTestLayer` | Outbound `HttpClient` | Recorded fixture responses + simulated `echoingProvider` `422` / network drops (strictly disallowing stray internet requests). |
| `AiTestLayer` | `PsionicService` & `Agent` | Scripted tool calls, embeddings, and simulated `FinishReason::Length` truncation turns. |
| `SimClock` (`app.travel`) | `Clock` | `app.travel("3 days")`, `SimClock.setUtc(...)` advancing rate limits, session expiry, cron schedules, and workflow sleeps in `0 ms` wall time. |

## HTTP, Queue & Time-Travel Integration Test

```ts
import { describe, expect, it } from "vitest"
import { Effect } from "effect"
import {
  DbTestLayer,
  MailTest,
  MailTestLayer,
  QueueTest,
  QueueTestLayer,
  SimClock,
  WorkflowTestLayer
} from "@openagentsinc/coalesce/testing"
import { SendReceiptJob } from "../app/jobs/SendReceiptJob.js"
import { app } from "../app/app.js"

describe("Billing top-up & workflow lifecycle", () => {
  it("validates Precognition, dispatches receipt job, and advances 3 days via app.travel", () =>
    Effect.gen(function* () {
      const client = yield* app.testClient()

      // 1. Precognitive live check returns 204 without running store side effects
      const precogRes = yield* client.post("/api/v1/topups", {
        headers: {
          Precognition: "true",
          "Precognition-Validate-Only": "amountUsdCents"
        },
        json: { amountUsdCents: 1_000 } // $10.00 USD
      })
      expect(precogRes.status).toBe(204)

      const queue = yield* QueueTest
      yield* queue.assertNotDispatched(SendReceiptJob)

      // 2. Real submission dispatches SendReceiptJob after transaction commit
      const storeRes = yield* client.post("/api/v1/topups", {
        json: { amountUsdCents: 1_000 }
      })
      expect(storeRes.status).toBe(201)
      yield* queue.assertDispatched(SendReceiptJob, (job) => job.amountUsdCents === 1_000)

      // 3. Advance virtual clock by 3 days instantaneously
      yield* client.travel("3 days")
      const nowIso = yield* SimClock.nowIso()
      expect(nowIso.length).toBeGreaterThan(0)

      const mail = yield* MailTest
      yield* mail.assertNothingSent()
    }).pipe(
      Effect.provide(DbTestLayer({ migrations: [] })),
      Effect.provide(QueueTestLayer),
      Effect.provide(WorkflowTestLayer),
      Effect.provide(MailTestLayer),
      Effect.runPromise
    ))
})
```

## Stateful Model & Property Testing with `@anomaly/tear`

Use `@anomaly/tear` (`*.pbt.test.ts`, `*.tear.ts`, `*.system.ts`, `*.tear.tsx`) to drive concurrent fibers, `CSHM` slot evictions, and database transactions across thousands of seeded action sequences. Failing runs shrink automatically to a minimal counterexample and emit a deterministic `tpbt1_...` replay token:

```ts
import { Effect } from "effect"
import {
  CSHM_DTYPE_F32,
  CSHM_FLAG_PAYLOAD_CRC,
  CoalesceBinaryPort,
  createCoalesceTearSimulator
} from "@openagentsinc/coalesce"

export const runBinarySlotRoundtrip = Effect.gen(function* () {
  const sim = createCoalesceTearSimulator({
    maxSlots: 4,
    grants: [{ via: ["app"], capabilities: ["gpu.surface.set"] }],
    gpuBackend: "metal"
  })

  return yield* Effect.gen(function* () {
    const port = yield* CoalesceBinaryPort
    const written = yield* port.writeNativeSlot({
      slotId: "embed.vec",
      dtype: CSHM_DTYPE_F32,
      flags: CSHM_FLAG_PAYLOAD_CRC,
      dim0: 4,
      dim1: 1,
      payload: new Float32Array([0.25, 0.5, 0.75, 1.0])
    })
    const readBack = yield* sim.readSlotWithRetry("embed.vec", written.generation)
    return { gen: readBack.generation, slotCount: sim.inspectSlots().length }
  }).pipe(Effect.provide(sim.layer))
})
```

## Coax `#test`, `#forall` & Zero-Mutant Gate

For `#authority` Coax units (`runtime/local/coalesce/*.coax` and shader math), run:

```sh
./vendor/coax/coax/bin/coax test runtime/local/coalesce/shm-slot.coax
./vendor/coax/coax/bin/coax mutate runtime/local/coalesce/shm-slot.coax --changed origin/main --jobs 4
```

Every `#authority` procedure must achieve **`0` surviving mutants** before shipping.
