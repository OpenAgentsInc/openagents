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
import { registerDesktopComposer } from "../client/app/composerHost.ts"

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
          yield* play.expect(Locator.testId("bare-cwd-trigger")).toExist()
          // No duplicate legacy ModelPicker trigger rendered underneath OAComposer (#14330)
          yield* play.expect(Locator.testId("bare-model-trigger")).toBeAbsent()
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

          // Completed background jobs auto-hide from idle chat & New chat clears running jobs (#14330)
          dispatchBareWorkerEvent({
            kind: "job_update",
            job: {
              id: "sh_done_1",
              sessionId: "ses_done_1",
              conversationId: "",
              kind: "shell",
              status: "completed",
              title: "gh issue list",
              command: "gh issue list",
              shellId: "sh_done_1",
              cwd: "/work/openagents",
              outputPath: "",
              pid: null,
              exitCode: 0,
              signal: "",
              path: "",
              model: "",
              startedAtMs: 1_700_000_010_000,
              endedAtMs: 1_700_000_011_000,
              outputPreview: ""
            }
          })
          yield* TestClock.adjust("20 millis")
          yield* play.expect(Locator.testId("bare-jobs-strip")).toBeAbsent()
          yield* play.expect(Locator.testId("bare-header-jobs-btn")).toBeAbsent()

          dispatchBareWorkerEvent({
            kind: "job_update",
            job: {
              id: "sh_running_1",
              sessionId: "ses_running_1",
              conversationId: "",
              kind: "shell",
              status: "running",
              title: "pnpm test",
              command: "pnpm test",
              shellId: "sh_running_1",
              cwd: "/work/openagents",
              outputPath: "",
              pid: 4242,
              exitCode: null,
              signal: "",
              path: "",
              model: "",
              startedAtMs: 1_700_000_020_000,
              endedAtMs: null,
              outputPreview: ""
            }
          })
          yield* TestClock.adjust("20 millis")
          yield* play.expect(Locator.testId("bare-jobs-strip")).toExist()
          yield* play.expect(Locator.testId("bare-header-jobs-btn")).toHaveText("1 job running")

          yield* play.click(Locator.testId("bare-new-chat"))
          yield* TestClock.adjust("20 millis")
          yield* play.expect(Locator.testId("bare-jobs-strip")).toBeAbsent()
          yield* play.expect(Locator.testId("bare-header-jobs-btn")).toBeAbsent()
        } finally {
          registerDesktopComposer(null)
        }
      })
  )

  it.effect(
    "clears stale Inkling warnings on Ergo E32 Maya-S selection and never attributes Ergo local image errors to Inkling 2 Mini",
    () =>
      Effect.gen(function* () {
        resetBareNativeBridgeForTests()
        registerDesktopComposer(OAComposer)
        const win = window as unknown as Record<string, unknown>
        const prevIdeBridge = win["__oaIdeBridge"]
        const prevDesktopPost = win["__oaDesktopPostMessage"]
        win["__oaDesktopPostMessage"] = () => {}
        win["__oaIdeBridge"] = {
          platform: "electron",
          invokeIde: async (method: string) => {
            if (method === "ideGetState") {
              return {
                ok: true,
                platform: "electron",
                cwd: "/workspace/openagents",
                prefs: {
                  selectedModel: "psionic/inkling-2-mini",
                  interactiveApprovals: false
                },
                models: [
                  { id: "google/gemini-4-neon", name: "Gemini 4 Neon", ready: true },
                  {
                    id: "psionic/inkling-2-mini",
                    name: "Inkling 2 Mini (Local · $0)",
                    local: true,
                    ready: true
                  },
                  {
                    id: "psionic/ergo-e32-maya-s",
                    name: "Ergo E32 Maya-S (Local · $0)",
                    local: true,
                    ready: true
                  }
                ]
              }
            }
            return { ok: true }
          },
          onIdeEvent: () => () => {}
        }
        try {
          const submitted: Array<string> = []
          const interrupted: Array<string> = []
          yield* Effect.gen(function* () {
            const play = yield* HtmlPlay.make(OpenAgentsApp, {})

            dispatchBareWorkerEvent({
              kind: "auth",
              state: "signed_in",
              accountId: "wos_user_ergo_local",
              email: "alice@openagents.com",
              label: "Alice"
            })
            yield* TestHost.settle
            yield* TestClock.adjust("20 millis")
            yield* TestHost.settle

            // Trigger an Inkling text-only image paste warning
            const fakePng = new File([new Uint8Array([137, 80, 78, 71])], "shot.png", {
              type: "image/png"
            })
            const pasteEvt1 = new Event("paste", { bubbles: true, cancelable: true }) as unknown as Record<string, unknown>
            pasteEvt1["clipboardData"] = {
              items: [{ kind: "file", type: "image/png", getAsFile: () => fakePng }],
              files: [fakePng]
            }
            window.dispatchEvent(pasteEvt1 as unknown as Event)
            yield* TestHost.settle
            yield* play
              .expect(Locator.testId("bare-attachment-error"))
              .toHaveText("Inkling 2 Mini is text-only. Switch to Gemini 4 Neon to attach images.")

            // Switch to Ergo E32 Maya-S via the OAComposer model picker -> stale Inkling warning MUST clear
            yield* play.click(Locator.testId("oa-model-picker-trigger"))
            yield* TestHost.settle
            yield* play.click(Locator.testId("oa-model-option-3"))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("bare-attachment-error")).toBeAbsent()
            yield* play.expect(Locator.testId("bare-sidebar-credits-amount")).toHaveText("$0.00 (Ergo)")

            // Dropping a non-image text file onto window while Ergo E32 Maya-S is active must NOT trigger image error
            const txtFile = new File(["notes"], "notes.txt", { type: "text/plain" })
            const dropEvt = new Event("drop", { bubbles: true, cancelable: true }) as unknown as Record<string, unknown>
            dropEvt["dataTransfer"] = { types: ["Files"], files: [txtFile] }
            window.dispatchEvent(dropEvt as unknown as Event)
            yield* TestHost.settle
            yield* play.expect(Locator.testId("bare-attachment-error")).toBeAbsent()

            // Pasting an image while Ergo E32 Maya-S is active names Ergo E32 Maya-S (never Inkling 2 Mini)
            const pasteEvt2 = new Event("paste", { bubbles: true, cancelable: true }) as unknown as Record<string, unknown>
            pasteEvt2["clipboardData"] = {
              items: [{ kind: "file", type: "image/png", getAsFile: () => fakePng }],
              files: [fakePng]
            }
            window.dispatchEvent(pasteEvt2 as unknown as Event)
            yield* TestHost.settle
            yield* play
              .expect(Locator.testId("bare-attachment-error"))
              .toHaveText("Ergo E32 Maya-S is text-only. Switch to Gemini 4 Neon to attach images.")
          }).pipe(Effect.provide(makeDesktopAppTestLayer(submitted, interrupted)))
        } finally {
          if (prevIdeBridge === undefined) delete win["__oaIdeBridge"]
          else win["__oaIdeBridge"] = prevIdeBridge
          if (prevDesktopPost === undefined) delete win["__oaDesktopPostMessage"]
          else win["__oaDesktopPostMessage"] = prevDesktopPost
          registerDesktopComposer(null)
        }
      })
  )
})
