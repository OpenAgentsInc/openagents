// @vitest-environment happy-dom
// Firm reason: 6 (HtmlPlay component tests verifying OpenAgents Desktop renders interactive question_asked forms, submits typed answers, cancels forms, and hydrates pending questions)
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

const makeAppPlayLayer = () =>
  Layer.mergeAll(
    TestHost.layer(),
    StartAppMagicAuth.toLayer(() =>
      Effect.succeed(AppMsg.LoginMagicStartSettled({ result: { ok: true } }))
    ),
    VerifyAppMagicAuth.toLayer(() =>
      Effect.succeed(AppMsg.LoginAuthSettled({ result: { ok: true } }))
    ),
    StartAppOAuth.toLayer(() => Effect.succeed(AppMsg.LoginAuthSettled({ result: { ok: true } }))),
    HydrateAppConvex.toLayer(({ accountId }) =>
      Effect.succeed(
        AppMsg.ConvexHydrated({
          result: { accountId, conversationId: "", conversations: [], messages: [] }
        })
      )
    ),
    LoadAppConversation.toLayer(({ accountId, conversationId, gen }) =>
      Effect.succeed(
        AppMsg.ConversationLoaded({
          result: { accountId, conversationId, gen, ok: true, messages: [] }
        })
      )
    ),
    SetAppConversation.toLayer(() => Effect.void),
    SaveAppUserMessage.toLayer(() => Effect.void),
    SaveAppAssistantTurn.toLayer(() => Effect.void),
    SubmitAppPrompt.toLayer(({ conversationId, text }) =>
      Effect.succeed(
        AppMsg.SubmitAck({
          accepted: text.trim().length > 0,
          ...(conversationId ? { conversationId } : {})
        })
      )
    ),
    InterruptAppTurn.toLayer(() => Effect.void),
    PickAppCwd.toLayer(() => Effect.void),
    ProcessAppImages.layer,
    SetAppCwd.toLayer(() => Effect.void),
    CheckAppUpdate.toLayer(() => Effect.void),
    ApplyAppUpdate.toLayer(() => Effect.void),
    ScheduleAppStreamFlush.layer,
    ScheduleAppFadeSettle.layer
  )

describe("OpenAgents Desktop interactive question_asked forms (HtmlPlay)", () => {
  it.effect(
    "renders hydrated and live question_asked forms, validates fields, submits typed answers via ideReplyQuestion, cancels forms, and clears on question_resolved",
    () =>
      Effect.gen(function* () {
        resetAppNativeBridgeForTests()
        const win = window as unknown as Record<string, unknown>
        const prevIdeBridge = win["__oaIdeBridge"]
        const prevDesktopPost = win["__oaDesktopPostMessage"]

        const replyCalls: Array<Record<string, unknown>> = []
        const ideListeners = new Set<(event: unknown) => void>()

        const pushIdeEvent = (event: unknown) => {
          for (const listener of ideListeners) {
            listener(event)
          }
        }

        win["__oaIdeBridge"] = {
          platform: "electron",
          invokeIde: async (method: string, params?: Record<string, unknown>) => {
            if (method === "ideGetState") {
              return {
                ok: true,
                prefs: { selectedModel: "psionic/qwen4-35b-a3b" },
                pendingQuestions: [
                  {
                    id: "frm_hydrated_1",
                    sessionId: "ses_hydrated",
                    title: "Hydrated Question",
                    fields: [
                      {
                        key: "confirm",
                        type: "boolean",
                        title: "Continue restored deployment?",
                        default: true
                      }
                    ]
                  }
                ]
              }
            }
            if (method === "ideReplyQuestion") {
              replyCalls.push(params ?? {})
              return { ok: true }
            }
            return { ok: true }
          },
          onIdeEvent: (listener: (event: unknown) => void) => {
            ideListeners.add(listener)
            return () => ideListeners.delete(listener)
          }
        }

        win["__oaDesktopPostMessage"] = (payload: unknown) => {
          const rec = payload as Record<string, unknown>
          if (String(rec["method"] ?? "") === "getAuth") {
            dispatchAppWorkerEvent({
              kind: "auth",
              state: "local_only",
              accountId: "",
              email: "",
              label: "Local Mode"
            })
          }
        }

        try {
          yield* Effect.gen(function* () {
            const play = yield* HtmlPlay.make(OpenAgentsApp, {})
            yield* TestHost.settle
            yield* TestClock.adjust("20 millis")
            yield* TestHost.settle

            // 1. Hydrated pending question from ideGetState renders immediately
            yield* play.expect(Locator.testId("app-question-card-frm_hydrated_1")).toExist()

            // Resolving it remotely via question_resolved clears the card cleanly
            pushIdeEvent({
              kind: "question_resolved",
              id: "frm_hydrated_1",
              status: "replied"
            })
            yield* TestHost.settle
            yield* play.expect(Locator.testId("app-question-card-frm_hydrated_1")).toBeAbsent()

            // 2. Live question_asked with radio + conditional `when` + multiselect + integer + boolean
            pushIdeEvent({
              kind: "question_asked",
              request: {
                id: "frm_live_1",
                sessionId: "ses_live_1",
                title: "Deployment Options",
                fields: [
                  {
                    key: "target",
                    type: "string",
                    title: "Target environment",
                    required: true,
                    custom: false,
                    options: [
                      { value: "staging", label: "Staging", description: "Preview cluster" },
                      { value: "prod", label: "Production", description: "Live users" }
                    ]
                  },
                  {
                    key: "prod_reason",
                    type: "string",
                    title: "Production change note",
                    required: true,
                    when: [{ key: "target", op: "eq", value: "prod" }]
                  },
                  {
                    key: "regions",
                    type: "multiselect",
                    title: "Regions",
                    required: true,
                    options: [
                      { value: "us", label: "US" },
                      { value: "eu", label: "EU" }
                    ]
                  },
                  {
                    key: "replicas",
                    type: "integer",
                    title: "Replicas",
                    required: true,
                    minimum: 1,
                    maximum: 10
                  },
                  {
                    key: "dry_run",
                    type: "boolean",
                    title: "Dry run only",
                    default: false
                  }
                ]
              }
            })
            yield* TestHost.settle

            yield* play.expect(Locator.testId("app-question-card-frm_live_1")).toExist()
            // Conditional field must be hidden before "prod" is selected
            yield* play.expect(Locator.testId("question-field-input-prod_reason")).toBeAbsent()

            // Submitting empty required fields triggers validation without calling ideReplyQuestion
            yield* play.click(Locator.testId("question-card-submit"))
            yield* TestHost.settle
            assert.strictEqual(replyCalls.length, 0)

            // Pick "prod" -> conditional field appears!
            yield* play.click(Locator.testId("question-field-option-target-prod"))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("question-field-input-prod_reason")).toExist()

            // Fill remaining fields and submit
            yield* play.type(Locator.testId("question-field-input-prod_reason"), "Hotfix websearch")
            yield* play.click(Locator.testId("question-field-multi-regions-us"))
            yield* play.click(Locator.testId("question-field-multi-regions-eu"))
            yield* play.type(Locator.testId("question-field-input-replicas"), "3")
            yield* play.click(Locator.testId("question-field-bool-dry_run"))
            yield* TestHost.settle

            yield* play.click(Locator.testId("question-card-submit"))
            yield* TestHost.settle
            yield* TestClock.adjust("20 millis")
            yield* TestHost.settle

            assert.strictEqual(replyCalls.length, 1)
            assert.deepStrictEqual(replyCalls[0], {
              id: "frm_live_1",
              sessionId: "ses_live_1",
              answer: {
                target: "prod",
                prod_reason: "Hotfix websearch",
                regions: ["us", "eu"],
                replicas: 3,
                dry_run: true
              }
            })
            yield* play.expect(Locator.testId("app-question-card-frm_live_1")).toBeAbsent()

            // 3. Cancel flow sends cancel: true via ideReplyQuestion and clears the card
            pushIdeEvent({
              kind: "question_asked",
              request: {
                id: "frm_cancel_1",
                sessionId: "ses_live_1",
                title: "Optional Follow-up",
                fields: [{ key: "note", type: "string", title: "Any notes?" }]
              }
            })
            yield* TestHost.settle
            yield* play.expect(Locator.testId("app-question-card-frm_cancel_1")).toExist()

            yield* play.click(Locator.testId("question-card-cancel"))
            yield* TestHost.settle
            yield* TestClock.adjust("20 millis")
            yield* TestHost.settle

            assert.strictEqual(replyCalls.length, 2)
            assert.deepStrictEqual(replyCalls[1], {
              id: "frm_cancel_1",
              sessionId: "ses_live_1",
              cancel: true
            })
            yield* play.expect(Locator.testId("app-question-card-frm_cancel_1")).toBeAbsent()
          }).pipe(Effect.provide(makeAppPlayLayer()))
        } finally {
          if (prevIdeBridge === undefined) delete win["__oaIdeBridge"]
          else win["__oaIdeBridge"] = prevIdeBridge
          if (prevDesktopPost === undefined) delete win["__oaDesktopPostMessage"]
          else win["__oaDesktopPostMessage"] = prevDesktopPost
          resetAppNativeBridgeForTests()
        }
      }),
    30_000
  )
})
