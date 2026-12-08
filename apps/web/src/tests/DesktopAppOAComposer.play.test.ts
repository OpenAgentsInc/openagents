// @vitest-environment happy-dom
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { TestClock } from "effect/testing"
import {
  ApplyAppUpdate,
  AppMsg,
  CheckAppUpdate,
  dispatchAppWorkerEvent,
  HydrateAppConvex,
  InterruptAppTurn,
  LoadAppConversation,
  OpenAgentsApp,
  PickAppCwd,
  ProcessAppImages,
  resetAppNativeBridgeForTests,
  SaveAppAssistantTurn,
  SaveAppUserMessage,
  ScheduleAppFadeSettle,
  ScheduleAppStreamFlush,
  SetAppConversation,
  SetAppCwd,
  StartAppMagicAuth,
  StartAppOAuth,
  SubmitAppPrompt,
  VerifyAppMagicAuth
} from "../client/OpenAgentsApp.ts"

const makeDesktopAppTestLayer = (
  submitted: Array<string>,
  interrupted: Array<string>,
  submittedDeliveries?: Array<"steer" | "queue" | undefined>
) =>
  Layer.mergeAll(
    TestHost.layer(),
    StartAppMagicAuth.toLayer(() => Effect.succeed(AppMsg.LoginMagicStartSettled({ result: { ok: true } }))),
    VerifyAppMagicAuth.toLayer(() => Effect.succeed(AppMsg.LoginAuthSettled({ result: { ok: true } }))),
    StartAppOAuth.toLayer(() => Effect.succeed(AppMsg.LoginAuthSettled({ result: { ok: true } }))),
    HydrateAppConvex.toLayer(({ accountId }) =>
      Effect.succeed(
        AppMsg.ConvexHydrated({
          result: {
            accountId,
            conversationId: "",
            conversations: [],
            messages: []
          }
        })
      )
    ),
    LoadAppConversation.toLayer(({ accountId, conversationId, gen }) =>
      Effect.succeed(
        AppMsg.ConversationLoaded({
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
    SetAppConversation.toLayer(() => Effect.void),
    SaveAppUserMessage.toLayer(() => Effect.void),
    SaveAppAssistantTurn.toLayer(() => Effect.void),
    SubmitAppPrompt.toLayer(({ conversationId, delivery, text }) =>
      Effect.sync(() => {
        submitted.push(text.trim())
        submittedDeliveries?.push(delivery)
        return AppMsg.SubmitAck({
          accepted: text.trim().length > 0,
          ...(conversationId ? { conversationId } : {})
        })
      })
    ),
    InterruptAppTurn.toLayer(({ conversationId }) =>
      Effect.sync(() => {
        interrupted.push(conversationId ?? "")
      })
    ),
    PickAppCwd.toLayer(() => Effect.void),
    ProcessAppImages.layer,
    SetAppCwd.toLayer(() => Effect.void),
    CheckAppUpdate.toLayer(() => Effect.void),
    ApplyAppUpdate.toLayer(() => Effect.void),
    ScheduleAppStreamFlush.layer,
    ScheduleAppFadeSettle.layer
  )

describe("OpenAgents Desktop App — Claude Desktop OAComposer integration (HtmlPlay)", () => {
  it.effect(
    "renders OAComposer with ProseMirror shell, submits prompts, handles Stop, and opens /model picker",
    () =>
      Effect.gen(function* () {
        resetAppNativeBridgeForTests()
        try {
          const submitted: Array<string> = []
          const submittedDeliveries: Array<"steer" | "queue" | undefined> = []
          const interrupted: Array<string> = []
          const play = yield* HtmlPlay.make(OpenAgentsApp, {}).pipe(
            Effect.provide(makeDesktopAppTestLayer(submitted, interrupted, submittedDeliveries))
          )

          dispatchAppWorkerEvent({
            kind: "auth",
            state: "signed_in",
            accountId: "wos_user_desktop_composer",
            email: "alice@openagents.com",
            label: "Alice"
          })
          yield* TestClock.adjust("20 millis")

          // Verify OAComposer shell & Claude Desktop ProseMirror controls mounted cleanly
          yield* play.expect(Locator.testId("app-composer-bar")).toExist()
          yield* play
            .expect(Locator.testId("app-composer-bar"))
            .toHaveAttribute("data-composer-engine", "prosemirror")
          yield* play.expect(Locator.testId("oa-attach-image-btn")).toExist()
          // One model picker: the shell's, shown with the composer's `···` tray (#14330, #14431).
          yield* play.expect(Locator.testId("app-model-trigger")).toExist()
          yield* play.expect(Locator.testId("oa-model-picker-trigger")).toBeAbsent()
          yield* play.expect(Locator.testId("app-cwd-trigger")).toExist()
          // Attach is on the row, and folder and model stay in view under the box.
          yield* play.expect(Locator.testId("oa-attach-image-btn")).toExist()
          yield* play.expect(Locator.testId("app-context-strip")).toExist()
          yield* play.expect(Locator.testId("oa-composer-more-btn")).toBeAbsent()
          yield* play.expect(Locator.testId("app-input")).toExist()
          yield* play
            .expect(Locator.testId("app-input"))
            .toHaveAttribute("data-oa-editor", "prosemirror")
          yield* play.expect(Locator.testId("app-submit")).toExist()

          // Submit a real prompt through OAComposer -> SubmitAppPrompt
          yield* play.type(Locator.testId("app-input"), "Summarize open issues")
          yield* TestClock.adjust("10 millis")
          yield* play.click(Locator.testId("app-submit"))
          yield* TestClock.adjust("20 millis")

          assert.deepStrictEqual(submitted, ["Summarize open issues"])
          yield* play.expect(Locator.testId("app-stop")).toExist()

          // Clicking Stop interrupts the live turn cleanly
          yield* play.click(Locator.testId("app-stop"))
          yield* TestClock.adjust("20 millis")
          assert.strictEqual(interrupted.length, 1)

          dispatchAppWorkerEvent({ kind: "ended", ending: "interrupted", text: "" })
          yield* TestClock.adjust("20 millis")
          yield* play.expect(Locator.testId("app-submit")).toExist()

          // Mid-stream steering: typing while streaming and pressing Enter MUST immediately
          // display the user's steer message in the chat thread and dispatch delivery="steer"!
          yield* play.type(Locator.testId("app-input"), "First request")
          yield* TestClock.adjust("10 millis")
          yield* play.click(Locator.testId("app-submit"))
          yield* TestClock.adjust("20 millis")
          dispatchAppWorkerEvent({ kind: "reply", text: "Streaming initial response..." }, 100)
          yield* TestClock.adjust("20 millis")
          yield* play.expect(Locator.testId("app-stop")).toExist()

          yield* play.type(Locator.testId("app-input"), "Fix this first")
          yield* TestClock.adjust("10 millis")
          yield* play.keydown(Locator.testId("app-input"), "Enter")
          yield* TestClock.adjust("20 millis")

          assert.strictEqual(submitted[submitted.length - 1], "Fix this first")
          assert.strictEqual(submittedDeliveries[submittedDeliveries.length - 1], "steer")
          yield* play.expect(Locator.text("Fix this first")).toExist()
          yield* play.expect(Locator.testId("app-stop")).toExist()

          // Mid-stream queue (Cmd+Enter): shows in queued-runs-bar and auto-runs when current turn finishes!
          yield* play.type(Locator.testId("app-input"), "Then run full check")
          yield* TestClock.adjust("10 millis")
          yield* play.keydown(Locator.testId("app-input"), "Enter", { meta: true })
          yield* TestClock.adjust("20 millis")
          yield* play.expect(Locator.testId("queued-runs-bar")).toExist()
          yield* play.expect(Locator.text("Then run full check")).toExist()

          // Finish the steered turn -> queued follow-up auto-drains and submits!
          dispatchAppWorkerEvent({ kind: "reply", text: "Pivoted to fix this first." }, 200)
          dispatchAppWorkerEvent({ kind: "ended", ending: "finished", text: "" }, 220)
          yield* TestClock.adjust("20 millis")
          yield* play.expect(Locator.text("Pivoted to fix this first.")).toExist()
          assert.strictEqual(submitted[submitted.length - 1], "Then run full check")
          yield* play.expect(Locator.testId("queued-runs-bar")).toBeAbsent()

          // End the drained queued turn cleanly
          dispatchAppWorkerEvent({ kind: "reply", text: "All checks green." }, 300)
          dispatchAppWorkerEvent({ kind: "ended", ending: "finished", text: "" }, 320)
          yield* TestClock.adjust("20 millis")
          yield* play.expect(Locator.text("All checks green.")).toExist()
          yield* play.expect(Locator.testId("app-submit")).toExist()

          // Slash command /model opens ModelPicker cleanly
          yield* play.type(Locator.testId("app-input"), "/model")
          yield* TestClock.adjust("10 millis")
          yield* play.click(Locator.testId("app-submit"))
          yield* TestClock.adjust("20 millis")
          yield* play.expect(Locator.testId("app-model-picker-dialog")).toExist()

          // Completed background jobs auto-hide from idle chat & New chat clears running jobs (#14330)
          dispatchAppWorkerEvent({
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
          yield* play.expect(Locator.testId("app-jobs-strip")).toBeAbsent()
          yield* play.expect(Locator.testId("app-header-jobs-btn")).toBeAbsent()

          dispatchAppWorkerEvent({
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
          yield* play.expect(Locator.testId("app-jobs-strip")).toBeAbsent()
          yield* play.expect(Locator.testId("app-header-jobs-btn")).toBeAbsent()
          yield* play.expect(Locator.testId("chat-info-work-job-sh_running_1")).toExist()

          yield* play.click(Locator.testId("app-new-chat"))
          yield* TestClock.adjust("20 millis")
          yield* play.expect(Locator.testId("chat-info-work-job-sh_running_1")).toBeAbsent()
        } finally {
        }
      })
  )

  it.effect(
    "coerces legacy non-Agent-Q prefs to Agent Q, disables all other picker options, and blocks /claude & /agy direct chat",
    () =>
      Effect.gen(function* () {
        resetAppNativeBridgeForTests()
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
                  { id: "agent-q/agent-q", name: "Agent Q", local: true, ready: true },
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

            dispatchAppWorkerEvent({
              kind: "auth",
              state: "signed_in",
              accountId: "wos_user_ergo_local",
              email: "alice@openagents.com",
              label: "Alice"
            })
            yield* TestHost.settle
            yield* TestClock.adjust("20 millis")
            yield* TestHost.settle

            // Legacy psionic/inkling-2-mini pref is coerced to Agent Q
            yield* play.expect(Locator.testId("app-model-trigger")).toHaveText("Agent Q")

            // Open model picker: Agent Q is enabled, every other model is disabled
            yield* play.click(Locator.testId("app-model-trigger"))
            yield* TestHost.settle
            yield* play
              .expect(Locator.testId("model-picker-row-agent-q/agent-q"))
              .toHaveAttribute("aria-selected", "true")
            yield* play
              .expect(Locator.testId("model-picker-row-google/gemini-4-neon"))
              .toHaveAttribute("aria-disabled", "true")
            yield* play
              .expect(Locator.testId("model-picker-row-psionic/inkling-2-mini"))
              .toHaveAttribute("aria-disabled", "true")
            yield* play
              .expect(Locator.testId("model-picker-row-psionic/ergo-e32-maya-s"))
              .toHaveAttribute("aria-disabled", "true")

            // Selecting Agent Q closes the picker cleanly
            yield* play.click(Locator.testId("model-picker-row-agent-q/agent-q"))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("app-model-picker-dialog")).toBeAbsent()

            // Pasting an image while Agent Q is active (without local Qwen4 mmproj bottleneck) succeeds cleanly
            const fakePng = new File([new Uint8Array([137, 80, 78, 71])], "shot.png", {
              type: "image/png"
            })
            const pasteEvt = new Event("paste", { bubbles: true, cancelable: true }) as unknown as Record<string, unknown>
            pasteEvt["clipboardData"] = {
              items: [{ kind: "file", type: "image/png", getAsFile: () => fakePng }],
              files: [fakePng]
            }
            window.dispatchEvent(pasteEvt as unknown as Event)
            yield* TestHost.settle
            yield* play.expect(Locator.testId("app-attachment-error")).toBeAbsent()

            // Direct /claude and /agy user chat bypasses are blocked
            yield* play.type(Locator.testId("app-input"), "/claude hello")
            yield* TestClock.adjust("10 millis")
            yield* play.click(Locator.testId("app-submit"))
            yield* TestClock.adjust("20 millis")
            assert.deepStrictEqual(submitted, [])
            yield* play.expect(Locator.text("Only Agent Q is enabled.")).toExist()

            yield* play.type(Locator.testId("app-input"), "/agy hello")
            yield* TestClock.adjust("10 millis")
            yield* play.click(Locator.testId("app-submit"))
            yield* TestClock.adjust("20 millis")
            assert.deepStrictEqual(submitted, [])
          }).pipe(Effect.provide(makeDesktopAppTestLayer(submitted, interrupted)))
        } finally {
          if (prevIdeBridge === undefined) delete win["__oaIdeBridge"]
          else win["__oaIdeBridge"] = prevIdeBridge
          if (prevDesktopPost === undefined) delete win["__oaDesktopPostMessage"]
          else win["__oaDesktopPostMessage"] = prevDesktopPost
        }
      })
  )
})
