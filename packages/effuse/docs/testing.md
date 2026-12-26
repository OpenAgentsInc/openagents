# Testing with Subsystem Layers & `VirtualClock`

Effuse treats deterministic property-based testing, stateful model testing, database savepoint isolation, and virtual time as first-class citizens via `@openagentsinc/effuse/testing` and `@anomaly/tear`.

## Subsystem Test Layers (`@openagentsinc/effuse/testing`)

Swap real infrastructure for fast, deterministic Effect `Layer`s with zero global mocking or module monkey-patching:

| Test Layer | Replaces | Built-In Assertions & Capabilities |
| --- | --- | --- |
| `DbTestLayer` (`RefreshDatabase`) | `Db` | Per-test `SAVEPOINT` rollback isolation over SQLite, PostgreSQL, or MySQL + `Factory` support. |
| `QueueTestLayer` (`QueueTest`) | `Queue` | `assertDispatched`, `assertNotDispatched`, `assertNothingDispatched`, `assertBatchedJob`. |
| `WorkflowTestLayer` (`WorkflowTest`) | `Workflow` | Deterministic 5-table replay + instant `VirtualClock` `run.sleep` wakeups. |
| `MailTestLayer` (`MailTest`) | `Mail` | `assertSent`, `assertNotSent`, `assertNothingSent`, attachment & recipient inspection. |
| `NotificationTestLayer` | `Notifications` | Captures multi-channel notification dispatches per recipient. |
| `StorageTestLayer` | `Storage` | In-memory disk map enforcing identical `O_NOFOLLOW` / path-traversal rules. |
| `CacheTestLayer` | `Cache` | Deterministic in-memory cache + fenced locks synchronized with `VirtualClock`. |
| `EventTestLayer` | `Events` | Captures `Event.define` dispatches and `afterCommit` outcomes. |
| `BroadcastTestLayer` | `Broadcast` | Captures `public`, `private`, and `presence` channel emissions. |
| `HttpClientTestLayer` | Outbound `HttpClient` | Recorded fixture responses + simulated `echoingProvider` `422` / network drops (disallowing stray internet calls). |
| `AiTestLayer` | `EffuseAiProvider` | Scripted completions, tool calls, embeddings, and simulated `FinishReason::Length` truncation turns. |
| `VirtualClockLayer` (`VirtualClock`) | `Clock` | `VirtualClock.travel("3 days")`, `VirtualClock.setUtc(...)` advancing rate limits, sessions, cron schedules, and workflow sleeps in `0 ms` wall time. |

## Full-Stack HTTP, Queue, SSR & Workflow Test Example

```ts
import { Context, Effect, Layer } from "effect"
import { describe, expect, it } from "vitest"
import { Workflow } from "@openagentsinc/effuse/server"
import {
  AiTestLayer,
  DbTestLayer,
  MailTestLayer,
  QueueTest,
  QueueTestLayer,
  VirtualClock,
  VirtualClockLayer,
  WorkflowTestLayer
} from "@openagentsinc/effuse/testing"
import { app } from "../bootstrap/app.js"
import { createChirpsTable } from "../database/migrations/0001_create_chirps.js"
import { OnboardingWorkflow } from "../src/workflows/OnboardingWorkflow.js"

function makeTestLayer() {
  const clockLayer = VirtualClockLayer("2026-12-25T00:00:00.000Z")
  const dbLayer = DbTestLayer({
    url: "sqlite::memory:",
    migrations: [createChirpsTable]
  }).pipe(Layer.provide(clockLayer))
  const queueLayer = QueueTestLayer.pipe(Layer.provide(dbLayer))
  const workflowLayer = WorkflowTestLayer.pipe(Layer.provide(Layer.mergeAll(dbLayer, clockLayer)))

  return Layer.mergeAll(
    app.serviceLayer,
    clockLayer,
    dbLayer,
    queueLayer,
    workflowLayer,
    MailTestLayer,
    AiTestLayer()
  )
}

describe("Chirps Precognition, SSR & 5-table workflows", () => {
  it("validates Precognition with 204 and zero side effects", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const ctx = yield* Layer.build(makeTestLayer())
        const testApp = app.withLayer(Layer.succeedContext(ctx))
        const queueTest = Context.get(ctx, QueueTest)

        const res = yield* testApp.handleEffect(
          new Request("http://localhost:3000/api/v1/chirps", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Precognition: "true",
              "Precognition-Validate-Only": "body"
            },
            body: JSON.stringify({ body: "Deterministic Effect 4.2.0 full-stack." })
          })
        )
        expect(res.status).toBe(204)
        expect(res.headers.get("Precognition-Success")).toBe("true")
        yield* queueTest.assertNothingDispatched()
      })
    ).pipe(Effect.runPromise))

  it("replays OnboardingWorkflow across a 3-day VirtualClock sleep", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const wf = yield* Workflow
        const started = yield* wf.start(OnboardingWorkflow, {
          workspaceId: "ws_demo",
          ownerEmail: "ops@example.com",
          planUsdCents: 1_000
        })

        const step1 = yield* wf.advanceRun(started.runId)
        expect(step1.status).toBe("waiting_sleep")

        yield* VirtualClock.travel("3 days")
        const step2 = yield* wf.advanceRun(started.runId)
        expect(step2.status).toBe("waiting_token")
      }).pipe(Effect.provide(makeTestLayer()))
    ).pipe(Effect.runPromise))
})
```

## Property-Based & Stateful Model Testing (`@anomaly/tear`)

Combine `@openagentsinc/effuse/testing` with `@anomaly/tear` (`*.pbt.test.ts` and `*.tear.ts`) to check parsers, `normalizeRateLimitIp`, inflector rules, concurrent queue workers, and workflow step replay across thousands of seeded schedules—replaying any shrunk failure deterministically from its `tpbt1_` token.
