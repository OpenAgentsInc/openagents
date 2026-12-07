import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { Auth } from "../server/Auth.ts"
import { DocumentText } from "../server/DocumentText.ts"
import { COMPOSER_ROUTE_SPECS, ComposerRoutes } from "../server/routes/composerRoutes.ts"
import { isValidRouteAuthScope } from "../server/routes/routeAuth.ts"
import { WorkerBackend, type AttachedWorkerSession } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { SessionUploadStore } from "../server/SessionUploadStore.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"
import { MAX_DOCUMENT_UPLOAD_BYTES } from "@openagentsinc/shared/composer.ts"
import type { WorkerEvent } from "@openagentsinc/shared/wire.ts"

describe("SessionHub Follow-Up Queue Persistence, Promotion & Auto-Drain", () => {
  it.effect("persists queued follow-ups across reloads, edits, promotes (Send now), drains on turn finish, and does NOT drain on user stop", () =>
    Effect.gen(function*() {
      const sentTasks: Array<string> = []
      const sentSteers: Array<string> = []
      let emitWorkerEvent: ((ev: WorkerEvent) => void) | null = null

      const fakeBackend = WorkerBackend.of({
        mode: "local_worker",
        health: () =>
          Effect.succeed({
            mode: "local_worker",
            controlPlaneOk: true,
            worker: { binary: "fake", source: "local_worker", ready: true, label: "Fake" }
          }),
        attach: ({ onEvent }) =>
          Effect.sync<AttachedWorkerSession>(() => {
            emitWorkerEvent = onEvent
            return {
              mode: "local_worker",
              pid: 4242,
              sandboxId: null,
              sendTask: (req) =>
                Effect.sync(() => {
                  sentTasks.push(req.task)
                }),
              sendAnswer: () => Effect.void,
              sendSteer: (req) =>
                Effect.sync(() => {
                  sentSteers.push(req.steer)
                }),
              sendStop: () => Effect.void
            }
          })
      })

      const store = yield* Effect.gen(function*() {
        return yield* SessionEventStore
      }).pipe(Effect.provide(SessionEventStore.layerMemory))
      const storeLayer = Layer.succeed(SessionEventStore, store)
      const makeHubLayer = () =>
        SessionHub.layer.pipe(
          Layer.provide(Layer.merge(Layer.succeed(WorkerBackend, fakeBackend), storeLayer))
        )

      const ctx = { accountId: "acct_queue_test", accountKind: "person" as const }
      const sessionId = "conv-queue-lifecycle"

      // Phase 1: Start turn 1, enqueue 3 follow-ups, edit one, remove one, promote one
      yield* Effect.gen(function*() {
        const hub = yield* SessionHub
        yield* hub.startTurn(sessionId, { task: "Turn 1 initial task" }, ctx)
        assert.strictEqual(sentTasks.length, 1)

        const q1 = yield* hub.enqueueTurn(
          sessionId,
          {
            task: "Follow-up A",
            contextChips: [
              { id: "file:README.md", kind: "file", label: "README.md", detail: "README.md", refId: "README.md" }
            ]
          },
          ctx
        )
        const q2 = yield* hub.enqueueTurn(sessionId, { task: "Follow-up B" }, ctx)
        const q3 = yield* hub.enqueueTurn(sessionId, { task: "Follow-up C" }, ctx)
        assert.strictEqual(q3.queue.length, 3)

        // Edit Follow-up B
        const edited = yield* hub.editQueuedTurn(
          sessionId,
          q2.item.id,
          { task: "Follow-up B (edited)" },
          ctx
        )
        assert.strictEqual(edited.item.text, "Follow-up B (edited)")

        // Remove Follow-up C
        const removed = yield* hub.removeQueuedTurn(sessionId, q3.item.id, ctx)
        assert.isTrue(removed.removed)
        assert.strictEqual(removed.queue.length, 2)

        // Promote Follow-up A while turn 1 is still running -> steers immediately!
        const promoted = yield* hub.promoteQueuedTurn(sessionId, q1.item.id, ctx)
        assert.strictEqual(promoted.mode, "steered")
        assert.strictEqual(promoted.queue.length, 1)
        assert.strictEqual(sentSteers.length, 1)
        assert.isTrue(sentSteers[0]!.includes("Follow-up A"))
        assert.isTrue(sentSteers[0]!.includes("README.md"))

        // Enqueue Follow-up D so 2 items remain persisted in store: [B (edited), D]
        yield* hub.enqueueTurn(sessionId, { task: "Follow-up D" }, ctx)
      }).pipe(Effect.provide(makeHubLayer()))

      // Phase 2: Fresh SessionHub instance restores persisted queue from SessionEventStore & auto-drains on finish!
      yield* Effect.gen(function*() {
        const hub = yield* SessionHub
        const snap = yield* hub.getSnapshot(sessionId, ctx)
        assert.strictEqual(snap.queuedTurns?.length, 2)
        assert.strictEqual(snap.queuedTurns?.[0]?.text, "Follow-up B (edited)")
        assert.strictEqual(snap.queuedTurns?.[1]?.text, "Follow-up D")

        // Simulate turn 1 finishing normally -> automatically drains "Follow-up B (edited)"!
        assert.isNotNull(emitWorkerEvent)
        emitWorkerEvent!({ kind: "ended", ending: "finished", text: "Turn 1 complete" })
        yield* Effect.promise(() => new Promise((r) => setTimeout(r, 80)))

        assert.strictEqual(sentTasks.length, 2)
        assert.strictEqual(sentTasks[1], "Follow-up B (edited)")

        const afterDrain = yield* hub.listQueue(sessionId, ctx)
        assert.strictEqual(afterDrain.length, 1)
        assert.strictEqual(afterDrain[0]?.text, "Follow-up D")

        // Simulate user stopping turn 2 -> MUST NOT auto-drain "Follow-up D"!
        emitWorkerEvent!({ kind: "ended", ending: "stopped", text: "" })
        yield* Effect.promise(() => new Promise((r) => setTimeout(r, 80)))

        assert.strictEqual(sentTasks.length, 2)
        const afterStop = yield* hub.listQueue(sessionId, ctx)
        assert.strictEqual(afterStop.length, 1)
        assert.strictEqual(afterStop[0]?.text, "Follow-up D")

        // Promote remaining item while idle -> starts turn immediately!
        const promotedIdle = yield* hub.promoteQueuedTurn(sessionId, afterStop[0]!.id, ctx)
        assert.strictEqual(promotedIdle.mode, "started")
        assert.strictEqual(promotedIdle.queue.length, 0)
        assert.strictEqual(sentTasks.length, 3)
        assert.strictEqual(sentTasks[2], "Follow-up D")
      }).pipe(Effect.provide(makeHubLayer()))
    }))

  it.effect("ComposerRoutes exposes authenticated queue, multi-format uploads, and mention endpoints", () =>
    Effect.gen(function*() {
      for (const spec of COMPOSER_ROUTE_SPECS) {
        assert.isTrue(isValidRouteAuthScope(spec.authScope))
        assert.strictEqual(spec.authScope, "authenticated")
      }

      const uploadRoot = yield* Effect.promise(() =>
        fs.mkdtemp(path.join(os.tmpdir(), "oa-composer-routes-uploads-"))
      )
      const wsRoot = yield* Effect.promise(() =>
        fs.mkdtemp(path.join(os.tmpdir(), "oa-composer-routes-ws-"))
      )
      yield* Effect.promise(async () => {
        await fs.mkdir(path.join(wsRoot, "src"), { recursive: true })
        await fs.writeFile(path.join(wsRoot, "src", "index.ts"), "export const x = 1\n")
      })

      const fakeBackend = WorkerBackend.of({
        mode: "local_worker",
        health: () =>
          Effect.succeed({
            mode: "local_worker",
            controlPlaneOk: true,
            worker: { binary: "fake", source: "local_worker", ready: true, label: "Fake" }
          }),
        attach: () =>
          Effect.succeed<AttachedWorkerSession>({
            mode: "local_worker",
            pid: 99,
            sandboxId: null,
            sendTask: () => Effect.void,
            sendAnswer: () => Effect.void,
            sendSteer: () => Effect.void,
            sendStop: () => Effect.void
          })
      })

      const uploadStore = SessionUploadStore.make({
        storageRoot: uploadRoot,
        documentText: DocumentText.make()
      })
      const baseLayer = Layer.mergeAll(
        Layer.succeed(
          Auth,
          Auth.make({
            mode: "dev",
            sessionSecret: "composer-routes-test-secret-012345",
            apiTokens: new Map(),
            defaultDevAccount: "acct_composer_routes"
          })
        ),
        SessionEventStore.layerMemory,
        Layer.succeed(WorkerBackend, fakeBackend),
        Layer.succeed(SessionUploadStore, uploadStore),
        WorkspaceService.layerAt(wsRoot)
      )
      const servicesLayer = SessionHub.layer.pipe(Layer.provideMerge(baseLayer))
      const routerLayer = Layer.mergeAll(ComposerRoutes, HttpServer.layerServices).pipe(
        Layer.provide(servicesLayer)
      )
      const { handler, dispose } = HttpRouter.toWebHandler(routerLayer)

      try {
        // 1. Queue CRUD + Send Now over HTTP
        const addRes = yield* Effect.promise(() =>
          handler(
            new Request("http://localhost/api/sessions/sess-http-1/queue", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ task: "Queued over HTTP" })
            })
          )
        )
        assert.strictEqual(addRes.status, 201)
        const addBody = (yield* Effect.promise(() => addRes.json())) as {
          item: { id: string; text: string }
          queuedTurns: Array<{ id: string; text: string }>
        }
        assert.strictEqual(addBody.item.text, "Queued over HTTP")
        assert.strictEqual(addBody.queuedTurns.length, 1)

        const editRes = yield* Effect.promise(() =>
          handler(
            new Request(
              `http://localhost/api/sessions/sess-http-1/queue/${addBody.item.id}`,
              {
                method: "PATCH",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ task: "Edited over HTTP" })
              }
            )
          )
        )
        assert.strictEqual(editRes.status, 200)
        const editBody = (yield* Effect.promise(() => editRes.json())) as {
          item: { text: string }
        }
        assert.strictEqual(editBody.item.text, "Edited over HTTP")

        const listRes = yield* Effect.promise(() =>
          handler(new Request("http://localhost/api/sessions/sess-http-1/queue"))
        )
        assert.strictEqual(listRes.status, 200)
        const listBody = (yield* Effect.promise(() => listRes.json())) as {
          queuedTurns: Array<{ text: string }>
        }
        assert.strictEqual(listBody.queuedTurns[0]?.text, "Edited over HTTP")

        const delRes = yield* Effect.promise(() =>
          handler(
            new Request(
              `http://localhost/api/sessions/sess-http-1/queue/${addBody.item.id}`,
              { method: "DELETE" }
            )
          )
        )
        assert.strictEqual(delRes.status, 200)

        // 2. Multi-format upload + extraction + raw retrieval + oversized 413 rejection
        const uploadRes = yield* Effect.promise(() =>
          handler(
            new Request("http://localhost/api/sessions/sess-http-1/uploads", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                fileName: "table.csv",
                mimeType: "text/csv",
                text: "col1,col2\nalpha,42\n"
              })
            })
          )
        )
        assert.strictEqual(uploadRes.status, 201)
        const uploadBody = (yield* Effect.promise(() => uploadRes.json())) as {
          attachment: { uploadId: string; extractedText: string; category: string }
        }
        assert.strictEqual(uploadBody.attachment.category, "csv")
        assert.isTrue(uploadBody.attachment.extractedText.includes("alpha\t42"))

        const rawRes = yield* Effect.promise(() =>
          handler(
            new Request(
              `http://localhost/api/sessions/sess-http-1/uploads/${uploadBody.attachment.uploadId}?raw=1`
            )
          )
        )
        assert.strictEqual(rawRes.status, 200)
        assert.strictEqual(rawRes.headers.get("x-content-type-options"), "nosniff")

        const oversizedRes = yield* Effect.promise(() =>
          handler(
            new Request("http://localhost/api/sessions/sess-http-1/uploads", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                fileName: "too-big.txt",
                text: "x".repeat(MAX_DOCUMENT_UPLOAD_BYTES + 16)
              })
            })
          )
        )
        assert.strictEqual(oversizedRes.status, 413)

        // 3. @file mention workspace search route
        const filesRes = yield* Effect.promise(() =>
          handler(new Request("http://localhost/api/sessions/sess-http-1/mentions/files?q=index"))
        )
        assert.strictEqual(filesRes.status, 200)
        const filesBody = (yield* Effect.promise(() => filesRes.json())) as {
          files: Array<{ path: string }>
        }
        assert.isTrue(filesBody.files.some((f) => f.path === "src/index.ts"))
      } finally {
        yield* Effect.promise(() => dispose())
        yield* Effect.promise(() => fs.rm(uploadRoot, { recursive: true, force: true }))
        yield* Effect.promise(() => fs.rm(wsRoot, { recursive: true, force: true }))
      }
    }))

  it.effect("maps canonical agent-q/agent-q to default cloud model on remote_sandbox while keeping it on local_worker", () =>
    Effect.gen(function*() {
      const dispatchedCloudModels: Array<string | undefined> = []
      const dispatchedLocalModels: Array<string | undefined> = []

      const makeFakeBackend = (
        mode: "remote_sandbox" | "local_worker",
        sink: Array<string | undefined>
      ) =>
        WorkerBackend.of({
          mode,
          health: () =>
            Effect.succeed({
              mode,
              controlPlaneOk: true,
              worker: { binary: "fake", source: mode, ready: true, label: "Fake" }
            }),
          attach: () =>
            Effect.sync<AttachedWorkerSession>(() => ({
              mode,
              pid: mode === "local_worker" ? 1234 : null,
              sandboxId: mode === "remote_sandbox" ? "sb-cloud-test" : null,
              sendTask: (req) =>
                Effect.sync(() => {
                  sink.push(req.model)
                }),
              sendAnswer: () => Effect.void,
              sendSteer: () => Effect.void,
              sendStop: () => Effect.void
            }))
        })

      const cloudStore = yield* SessionEventStore.pipe(Effect.provide(SessionEventStore.layerMemory))
      const cloudHubLayer = SessionHub.layer.pipe(
        Layer.provide(
          Layer.merge(
            Layer.succeed(WorkerBackend, makeFakeBackend("remote_sandbox", dispatchedCloudModels)),
            Layer.succeed(SessionEventStore, cloudStore)
          )
        )
      )
      yield* Effect.gen(function*() {
        const hub = yield* SessionHub
        yield* hub.startTurn(
          "conv-cloud-agent-q",
          { task: "try again", model: "agent-q/agent-q" },
          { accountId: "acct_cloud_agent_q", accountKind: "person" }
        )
      }).pipe(Effect.provide(cloudHubLayer))

      assert.strictEqual(dispatchedCloudModels.length, 1)
      assert.strictEqual(dispatchedCloudModels[0], "google/gemini-4-neon")

      const localStore = yield* SessionEventStore.pipe(Effect.provide(SessionEventStore.layerMemory))
      const localHubLayer = SessionHub.layer.pipe(
        Layer.provide(
          Layer.merge(
            Layer.succeed(WorkerBackend, makeFakeBackend("local_worker", dispatchedLocalModels)),
            Layer.succeed(SessionEventStore, localStore)
          )
        )
      )
      yield* Effect.gen(function*() {
        const hub = yield* SessionHub
        yield* hub.startTurn(
          "conv-local-agent-q",
          { task: "try again", model: "agent-q/agent-q" },
          { accountId: "acct_local_agent_q", accountKind: "person" }
        )
      }).pipe(Effect.provide(localHubLayer))

      assert.strictEqual(dispatchedLocalModels.length, 1)
      assert.strictEqual(dispatchedLocalModels[0], "agent-q/agent-q")
    }))
})
