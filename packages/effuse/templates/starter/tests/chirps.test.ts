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
import { Context, Effect, Layer } from "effect"
import { describe, expect, it } from "vitest"
import { app } from "../bootstrap/app.ts"
import { createChirpsTable } from "../database/migrations/0001_create_chirps.ts"
import { NotifyFollowers } from "../src/handlers/chirps.ts"
import { OnboardingWorkflow } from "../src/workflows/OnboardingWorkflow.ts"

function makeStarterTestLayer() {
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

describe("Chirps resource, Precognition, SSR, and 5-table durable workflows", () => {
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

  it("stores a chirp, renders EffusePage SSR, and dispatches NotifyFollowers", () =>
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
        expect(html).toContain("__EFFUSE_PAGE__")
        expect(html).toContain("Zero React bytes on wire.")
      })
    ).pipe(Effect.runPromise))

  it("replays OnboardingWorkflow across a 3-day VirtualClock sleep and typed resume token", () =>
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
        expect(wf.activeWorkerCount()).toBe(0)

        yield* VirtualClock.travel("3 days")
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
