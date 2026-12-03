// @vitest-environment happy-dom
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { TestClock } from "effect/testing"
import { OAComposer } from "@openagentsinc/ui/composer/prosemirror"
import {
  ApplyBareUpdate,
  BareMsg,
  CheckBareUpdate,
  dispatchBareWorkerEvent,
  HydrateBareConvex,
  InterruptBareTurn,
  LoadBareConversation,
  OpenAgentsApp,
  PickBareCwd,
  ProcessBareImages,
  resetBareNativeBridgeForTests,
  SaveBareAssistantTurn,
  SaveBareUserMessage,
  ScheduleBareFadeSettle,
  ScheduleBareStreamFlush,
  SetBareConversation,
  SetBareCwd,
  StartBareMagicAuth,
  StartBareOAuth,
  SubmitBarePrompt,
  VerifyBareMagicAuth
} from "../client/OpenAgentsApp.ts"
import { registerDesktopComposer } from "../client/bare/composerHost.ts"

const makeDesktopAppTestLayer = (
  submitted: Array<string>,
  interrupted: Array<string>
) =>
  Layer.mergeAll(
    TestHost.layer(),
    StartBareMagicAuth.toLayer(() => Effect.succeed(BareMsg.LoginMagicStartSettled({ result: { ok: true } }))),
    VerifyBareMagicAuth.toLayer(() => Effect.succeed(BareMsg.LoginAuthSettled({ result: { ok: true } }))),
    StartBareOAuth.toLayer(() => Effect.succeed(BareMsg.LoginAuthSettled({ result: { ok: true } }))),
    HydrateBareConvex.toLayer(({ accountId }) =>
      Effect.succeed(
        BareMsg.ConvexHydrated({
          result: {
            accountId,
            conversationId: "",
            conversations: [],
            messages: []
          }
        })
      )
    ),
    LoadBareConversation.toLayer(({ accountId, conversationId, gen }) =>
      Effect.succeed(
        BareMsg.ConversationLoaded({
          result: {
            accountId,
            conversationId,
            gen,
            ok: true,
            messages: []
          }
        })
      )
    ),
    SetBareConversation.toLayer(() => Effect.void),
    SaveBareUserMessage.toLayer(() => Effect.void),
    SaveBareAssistantTurn.toLayer(() => Effect.void),
    SubmitBarePrompt.toLayer(({ conversationId, text }) =>
      Effect.sync(() => {
        submitted.push(text.trim())
        return BareMsg.SubmitAck({
          accepted: text.trim().length > 0,
          ...(conversationId ? { conversationId } : {})
        })
      })
    ),
    InterruptBareTurn.toLayer(({ conversationId }) =>
      Effect.sync(() => {
        interrupted.push(conversationId ?? "")
      })
    ),
    PickBareCwd.toLayer(() => Effect.void),
    ProcessBareImages.layer,
    SetBareCwd.toLayer(() => Effect.void),
    CheckBareUpdate.toLayer(() => Effect.void),
    ApplyBareUpdate.toLayer(() => Effect.void),
    ScheduleBareStreamFlush.layer,
    ScheduleBareFadeSettle.layer
  )

describe("OpenAgents Desktop App — Claude Desktop OAComposer integration (HtmlPlay)", () => {
  it.effect(
    "renders OAComposer with ProseMirror shell, submits prompts, handles Stop, and opens /model picker",
    () =>
      Effect.gen(function* () {
        resetBareNativeBridgeForTests()
        registerDesktopComposer(OAComposer)
        try {
          const submitted: Array<string> = []
          const interrupted: Array<string> = []
          const play = yield* HtmlPlay.make(OpenAgentsApp, {}).pipe(
            Effect.provide(makeDesktopAppTestLayer(submitted, interrupted))
          )

          dispatchBareWorkerEvent({
            kind: "auth",
            state: "signed_in",
            accountId: "wos_user_desktop_composer",
            email: "alice@openagents.com",
            label: "Alice"
          })
          yield* TestClock.adjust("20 millis")

          // Verify OAComposer shell & Claude Desktop ProseMirror controls mounted cleanly
          yield* play.expect(Locator.testId("bare-composer-bar")).toExist()
          yield* play
            .expect(Locator.testId("bare-composer-bar"))
            .toHaveAttribute("data-composer-engine", "prosemirror")
          yield* play.expect(Locator.testId("oa-attach-image-btn")).toExist()
          yield* play.expect(Locator.testId("oa-model-picker-trigger")).toExist()
          yield* play.expect(Locator.testId("bare-input")).toExist()
          yield* play
            .expect(Locator.testId("bare-input"))
            .toHaveAttribute("data-oa-editor", "prosemirror")
          yield* play.expect(Locator.testId("bare-submit")).toExist()

          // Submit a real prompt through OAComposer -> SubmitBarePrompt
          yield* play.type(Locator.testId("bare-input"), "Summarize open issues")
          yield* TestClock.adjust("10 millis")
          yield* play.click(Locator.testId("bare-submit"))
          yield* TestClock.adjust("20 millis")

          assert.deepStrictEqual(submitted, ["Summarize open issues"])
          yield* play.expect(Locator.testId("bare-stop")).toExist()

          // Clicking Stop interrupts the live turn cleanly
          yield* play.click(Locator.testId("bare-stop"))
          yield* TestClock.adjust("20 millis")
          assert.strictEqual(interrupted.length, 1)

          dispatchBareWorkerEvent({ kind: "ended", ending: "interrupted", text: "" })
          yield* TestClock.adjust("20 millis")
          yield* play.expect(Locator.testId("bare-submit")).toExist()

          // Slash command /model opens ModelPicker cleanly
          yield* play.type(Locator.testId("bare-input"), "/model")
          yield* TestClock.adjust("10 millis")
          yield* play.click(Locator.testId("bare-submit"))
          yield* TestClock.adjust("20 millis")
          yield* play.expect(Locator.testId("bare-model-picker-dialog")).toExist()
        } finally {
          registerDesktopComposer(null)
        }
      })
  )
})
