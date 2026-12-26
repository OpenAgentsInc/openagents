import { Workflow } from "@openagentsinc/coalesce/server"
import {
  AiTestLayer,
  CoalesceTearTestLayer,
  DbTestLayer,
  MailTestLayer,
  QueueTest,
  QueueTestLayer,
  SimClock,
  SimClockLayer,
  WorkflowTestLayer
} from "@openagentsinc/coalesce/testing"
import { Context, Effect, Layer } from "effect"
import { describe, expect, it } from "vitest"
import { app } from "../bootstrap/app.ts"
import { createChirpsTable } from "../database/migrations/0001_create_chirps_table.ts"
import { CreateChirpLive } from "../src/actions/CreateChirp.ts"
import { NotifyFollowers } from "../src/jobs/NotifyFollowers.ts"
import { ChirpFeedTelemetryLive } from "../src/services/index.ts"
import { OnboardWorkspace } from "../src/workflows/OnboardWorkspace.ts"

function makeStarterTestLayer() {
  const simLayer = SimClockLayer("2026-12-25T00:00:00.000Z")
  const dbLayer = DbTestLayer({
    url: "sqlite::memory:",
    migrations: [createChirpsTable]
  }).pipe(Layer.provide(simLayer))
  const queueLayer = QueueTestLayer.pipe(Layer.provide(dbLayer))
  const workflowLayer = WorkflowTestLayer.pipe(Layer.provide(Layer.mergeAll(dbLayer, simLayer)))
  const baseLayer = Layer.mergeAll(
    app.serviceLayer,
    CoalesceTearTestLayer(),
    simLayer,
    dbLayer,
    queueLayer,
    workflowLayer,
    MailTestLayer,
    AiTestLayer()
  )
  const telemetryLayer = ChirpFeedTelemetryLive.pipe(Layer.provide(baseLayer))
  const actionLayer = CreateChirpLive.pipe(
    Layer.provide(Layer.mergeAll(baseLayer, telemetryLayer))
  )
  return Layer.mergeAll(baseLayer, telemetryLayer, actionLayer)
}

describe("Chirps resource, Precognition, and 5-table durable workflows", () => {
  it("validates Precognition dry-run requests with 204 and zero side effects", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const ctx = yield* Layer.build(makeStarterTestLayer())
        const testApp = app.withLayer(Layer.succeedContext(ctx))
        const queueTest = Context.get(ctx, QueueTest)

        const invalid = yield* testApp.handleEffect(
          new Request("http://localhost:3000/api/v1/chirps", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Precognition: "true",
              "Precognition-Validate-Only": "body"
            },
            body: JSON.stringify({ body: "" })
          })
        )
        expect(invalid.status).toBe(422)

        const valid = yield* testApp.handleEffect(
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
        expect(valid.status).toBe(204)
        expect(valid.headers.get("Precognition-Success")).toBe("true")
        yield* queueTest.assertNothingDispatched()
      })
    ).pipe(Effect.runPromise))

  it("stores a chirp, renders Psionic SSR, and dispatches NotifyFollowers", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const ctx = yield* Layer.build(makeStarterTestLayer())
        const testApp = app.withLayer(Layer.succeedContext(ctx))
        const queueTest = Context.get(ctx, QueueTest)

        const created = yield* testApp.handleEffect(
          new Request("http://localhost:3000/api/v1/chirps", {
            method: "POST",
            headers: {
              Accept: "application/json",
              "Content-Type": "application/json"
            },
            body: JSON.stringify({ body: "Zero React bytes on wire." })
          })
        )
        expect(created.status).toBe(201)
        yield* queueTest.assertDispatched(NotifyFollowers)

        const page = yield* testApp.handleEffect(new Request("http://localhost:3000/"))
        expect(page.status).toBe(200)
        const html = yield* Effect.promise(() => page.text())
        expect(html).toContain('data-color-theme="psionic"')
        expect(html).toContain("__COALESCE_PAGE__")
      })
    ).pipe(Effect.runPromise))

  it("replays OnboardWorkspace across a 3-day SimClock sleep and typed resume token", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const wf = yield* Workflow
        const started = yield* wf.start(OnboardWorkspace, {
          workspaceId: "ws_demo",
          ownerEmail: "ops@example.com",
          planUsdCents: 1_000
        })

        const step1 = yield* wf.advanceRun(started.runId)
        expect(step1.status).toBe("waiting_sleep")
        expect(wf.activeWorkerCount()).toBe(0)

        yield* SimClock.travel("3 days")
        const step2 = yield* wf.advanceRun(started.runId)
        expect(step2.status).toBe("waiting_token")

        const tokens = yield* wf.listPendingTokens(started.runId)
        expect(tokens).toHaveLength(1)
        yield* wf.resumeWithToken(tokens[0]!.tokenId, {
          approved: true,
          reviewerId: "usr_reviewer"
        })

        const step3 = yield* wf.advanceRun(started.runId)
        expect(step3.status).toBe("completed")

        const snap = yield* wf.getRun<{
          readonly workspaceId: string
          readonly approvedBy: string
          readonly completedAt: string
        }>(started.runId)
        expect(snap.output?.workspaceId).toBe("ws_demo")
        expect(snap.output?.approvedBy).toBe("usr_reviewer")
      }).pipe(Effect.provide(makeStarterTestLayer()))
    ).pipe(Effect.runPromise))
})
