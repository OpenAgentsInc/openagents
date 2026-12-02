// @vitest-environment happy-dom
import { Router } from "effect/ui"
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer, PubSub, Stream } from "effect"
import { TestClock } from "effect/testing"
import { App } from "../client/App.ts"
import {
  CommandAck,
  SessionCommandsNoop,
  StartTurnCommand
} from "../client/commands/SessionCommands.ts"
import { SessionStream } from "../client/queries/SessionStream.ts"
import { WorkspaceQueriesSsr } from "../client/queries/WorkspaceQueries.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import type { ImageAttachment, SessionSnapshot } from "@openagentsinc/shared/wire.ts"
import { WorkerBackend, type AttachedWorkerSession } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"

const PNG_1X1_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2f8AAAAASUVORK5CYII="

const makePngFile = (name = "screenshot.png"): File => {
  const bin = atob(PNG_1X1_B64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i)
  return new File([bytes], name, { type: "image/png" })
}

const baseSnapshot = (overrides: Partial<SessionSnapshot> = {}): SessionSnapshot => ({
  sessionId: "img-demo",
  seq: 1,
  status: "ready",
  activeTurn: 0,
  title: "Image Demo",
  cwd: "/tmp/demo",
  model: "google/gemini-4-neon",
  messages: [],
  pendingPermit: null,
  todos: [],
  stats: null,
  lastError: null,
  workerPid: null,
  ...overrides
})

describe("Image uploads end-to-end", () => {
  it.effect("attaches, previews, removes, and submits images via Composer and renders MessageAttachmentGallery", () =>
    Effect.gen(function*() {
      const pubsub = yield* PubSub.unbounded<SessionSnapshot>()
      const sentTurns: Array<{
        readonly task: string
        readonly attachments: ReadonlyArray<ImageAttachment> | undefined
      }> = []

      const testLayer = Layer.mergeAll(
        Router.memory({ routes: AppRoute, url: "/chat" }),
        TestHost.layer(),
        WorkspaceQueriesSsr,
        SessionCommandsNoop,
        SessionStream.toLayer(() =>
          Stream.concat(
            Stream.succeed(baseSnapshot({ seq: 1 })),
            Stream.fromPubSub(pubsub)
          )
        ),
        StartTurnCommand.toLayer(({ task, attachments }) =>
          Effect.sync(() => {
            sentTurns.push({ task, attachments })
            return CommandAck.Ok()
          })
        )
      )

      yield* Effect.gen(function*() {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
        yield* TestClock.adjust("50 millis")

        // Attach button and file input exist
        yield* play.expect(Locator.testId("oa-attach-image-btn")).toExist()
        const fileInput = HtmlLocator.label("Attach image")

        // 1. Choose an image -> preview thumbnail renders and Send becomes enabled even without text
        yield* play.change(fileInput, { files: [makePngFile("mockup.png")] })
        yield* TestClock.adjust("50 millis")
        yield* play.expect(Locator.testId("oa-attachment-preview")).toExist()

        // 2. Remove the image -> preview disappears
        yield* play.click(HtmlLocator.role("button", { name: "Remove mockup.png" }))
        yield* TestClock.adjust("20 millis")
        yield* play.expect(Locator.testId("oa-attachment-preview")).toBeAbsent()

        // 3. Attach an image again and submit with no caption text (captionless image send)
        yield* play.change(fileInput, { files: [makePngFile("bug.png")] })
        yield* TestClock.adjust("50 millis")
        yield* play.expect(Locator.testId("oa-attachment-preview")).toExist()
        yield* play.click(HtmlLocator.role("button", { name: "Send" }))
        yield* TestClock.adjust("50 millis")

        assert.strictEqual(sentTurns.length, 1)
        assert.strictEqual(sentTurns[0]?.task, "")
        assert.strictEqual(sentTurns[0]?.attachments?.length, 1)
        assert.strictEqual(sentTurns[0]?.attachments?.[0]?.name, "bug.png")
        assert.strictEqual(sentTurns[0]?.attachments?.[0]?.mimeType, "image/png")
        assert.strictEqual(sentTurns[0]?.attachments?.[0]?.data, PNG_1X1_B64)

        // Optimistic user bubble renders the attached image immediately
        yield* play.expect(Locator.testId("message-attachments")).toExist()
        yield* play.expect(Locator.testId("message-attachment-thumb")).toExist()

        // Composer attachment preview strip cleared after submit
        yield* play.expect(Locator.testId("oa-attachment-preview")).toBeAbsent()

        // 4. Streamed snapshot with attachment opens lightbox on click and closes on button click
        yield* PubSub.publish(
          pubsub,
          baseSnapshot({
            seq: 2,
            status: "ready",
            activeTurn: 1,
            messages: [
              {
                id: "msg-1",
                role: "user",
                turn: 1,
                thinking: "",
                text: "Explain this screenshot",
                attachments: [
                  {
                    id: "att-1",
                    name: "bug.png",
                    mimeType: "image/png",
                    data: PNG_1X1_B64
                  }
                ],
                tools: [],
                ending: null,
                streaming: false
              }
            ]
          })
        )
        yield* TestClock.adjust("50 millis")

        yield* play.click(HtmlLocator.role("button", { name: "View bug.png" }))
        yield* TestClock.adjust("20 millis")
        yield* play.expect(Locator.testId("attachment-lightbox")).toExist()

        yield* play.click(HtmlLocator.role("button", { name: "Close preview" }))
        yield* TestClock.adjust("20 millis")
        yield* play.expect(Locator.testId("attachment-lightbox")).toBeAbsent()
      }).pipe(Effect.provide(testLayer))
    }))

  it.effect("SessionHub accepts image-only turns, forwards attachments to worker, and restores them on reload", () =>
    Effect.gen(function*() {
      const forwarded: Array<{
        readonly task: string
        readonly attachments?: ReadonlyArray<ImageAttachment> | undefined
      }> = []

      const fakeBackend = WorkerBackend.of({
        mode: "remote_sandbox",
        health: () =>
          Effect.succeed({
            mode: "remote_sandbox",
            controlPlaneOk: true,
            worker: { binary: "fake", source: "remote_sandbox", ready: true, label: "Fake" }
          }),
        attach: () =>
          Effect.succeed<AttachedWorkerSession>({
            mode: "remote_sandbox",
            pid: null,
            sandboxId: "sbx_test",
            sendTask: (req) =>
              Effect.sync(() => {
                forwarded.push({ task: req.task, attachments: req.attachments })
              }),
            sendAnswer: () => Effect.void,
            sendSteer: () => Effect.void,
            sendStop: () => Effect.void
          })
      })

      const storeLayer = SessionEventStore.layerMemory
      const hubLayer = SessionHub.layer.pipe(
        Layer.provide(Layer.merge(Layer.succeed(WorkerBackend, fakeBackend), storeLayer))
      )
      const layer = Layer.merge(hubLayer, storeLayer)

      yield* Effect.gen(function*() {
        const hub = yield* SessionHub
        const snap = yield* hub.startTurn(
          "conv-image-test",
          {
            task: "",
            attachments: [
              {
                id: "att-hub-1",
                name: "iphone.jpg",
                mimeType: "image/jpeg",
                data: PNG_1X1_B64
              }
            ]
          },
          { accountId: "acct_img_test", accountKind: "person" }
        )

        assert.strictEqual(forwarded.length, 1)
        assert.strictEqual(forwarded[0]?.task, "Analyze the attached image.")
        assert.strictEqual(forwarded[0]?.attachments?.length, 1)
        assert.strictEqual(forwarded[0]?.attachments?.[0]?.name, "iphone.jpg")
        assert.strictEqual(snap.messages[0]?.attachments?.length, 1)

        // Fresh reload via store-backed snapshot restores the persisted image attachment
        const reloaded = yield* hub.getSnapshot("conv-image-test", {
          accountId: "acct_img_test",
          accountKind: "person"
        })
        assert.strictEqual(reloaded.messages[0]?.attachments?.length, 1)
        assert.strictEqual(reloaded.messages[0]?.attachments?.[0]?.name, "iphone.jpg")
      }).pipe(Effect.provide(layer))
    }))
})
