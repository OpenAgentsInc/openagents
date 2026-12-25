import {
  AiTestLayer,
  CoalesceTearTestLayer,
  DbTestLayer,
  MailTestLayer,
  QueueTestLayer,
  TestHarness,
  WorkflowTestLayer
} from "@openagentsinc/coalesce/testing"
import { Effect, Layer } from "effect"
import { describe, expect, it } from "vitest"
import { app } from "../bootstrap/app.ts"
import { CreateChirpLive } from "../src/actions/CreateChirp.ts"
import { NotifyFollowers } from "../src/jobs/NotifyFollowers.ts"
import { ChirpFeedTelemetryLive } from "../src/services/index.ts"
import { OnboardWorkspace } from "../src/workflows/OnboardWorkspace.ts"

const StarterTestLayer = Layer.mergeAll(
  CoalesceTearTestLayer,
  DbTestLayer.refreshDatabase(app),
  QueueTestLayer,
  WorkflowTestLayer,
  MailTestLayer,
  AiTestLayer
).pipe(Layer.provideMerge(ChirpFeedTelemetryLive), Layer.provideMerge(CreateChirpLive))

describe("Chirps resource & Precognition", () => {
  it("validates Precognition dry-run requests with 204 and zero side effects", () =>
    Effect.gen(function* () {
      const client = yield* TestHarness.client(app)
      const queue = yield* QueueTestLayer

      const invalid = yield* client.post(
        "/chirps",
        { body: "" },
        { headers: { Precognition: "true", "Precognition-Validate-Only": "body" } }
      )
      expect(invalid.status).toBe(422)

      const valid = yield* client.post(
        "/chirps",
        { body: "Deterministic Effect 4.2.0 full-stack." },
        { headers: { Precognition: "true", "Precognition-Validate-Only": "body" } }
      )
      expect(valid.status).toBe(204)
      expect(valid.headers.get("Precognition-Success")).toBe("true")
      yield* queue.assertNothingDispatched()
    }).pipe(Effect.provide(StarterTestLayer), Effect.runPromise))

  it("stores a chirp, renders Psionic SSR, and dispatches NotifyFollowers", () =>
    Effect.gen(function* () {
      const client = yield* TestHarness.client(app)
      const queue = yield* QueueTestLayer

      const created = yield* client.postJson("/api/v1/chirps", {
        body: "Zero React bytes on wire."
      })
      expect(created.status).toBe(201)
      yield* queue.assertDispatched(NotifyFollowers)

      const page = yield* client.get("/")
      expect(page.status).toBe(200)
      expect(page.text).toContain('data-color-theme="psionic"')
      expect(page.text).toContain("__COALESCE_PAGE__")
    }).pipe(Effect.provide(StarterTestLayer), Effect.runPromise))

  it("replays OnboardWorkspace across a 3-day SimClock sleep and typed resume token", () =>
    Effect.gen(function* () {
      const workflows = yield* WorkflowTestLayer
      const handle = yield* workflows.start(OnboardWorkspace, {
        workspaceId: "ws_demo",
        ownerEmail: "ops@example.com",
        planUsdCents: 1_000
      })

      yield* workflows.travel("3 days")
      yield* workflows.resumeToken(handle.runId, "billing-review", {
        approved: true,
        reviewerId: "usr_reviewer"
      })

      const result = yield* workflows.result(handle)
      expect(result.workspaceId).toBe("ws_demo")
      expect(result.approvedBy).toBe("usr_reviewer")
    }).pipe(Effect.provide(StarterTestLayer), Effect.runPromise))
})
