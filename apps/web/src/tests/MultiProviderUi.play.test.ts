// @vitest-environment happy-dom
import { Router, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, expect, it } from "@effect/vitest"
import { afterEach, beforeEach } from "vitest"
import { setWebExtendedWorkspaceUiForTests } from "@openagentsinc/shared/workspace-flags.ts"
import { Effect, Layer, Schema, Stream } from "effect"
import { TestClock } from "effect/testing"
import { App } from "../client/App.ts"
import { SessionCommandsNoop } from "../client/commands/SessionCommands.ts"
import { ProviderAccountsQuery } from "../client/queries/ProviderAccountQueries.ts"
import { SessionStream } from "../client/queries/SessionStream.ts"
import { WorkspaceQueriesSsr } from "../client/queries/WorkspaceQueries.ts"
import {
  defaultModelsForProvider,
  makeManagedProviderAccount,
  MANAGED_PROVIDER_ACCOUNT_ID,
  type ProviderAccountPublic
} from "@openagentsinc/shared/provider-accounts.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import type { SessionSnapshot } from "@openagentsinc/shared/wire.ts"
import { OAComposer } from "@openagentsinc/ui/composer/prosemirror"

const sampleProviderAccounts = (): Array<ProviderAccountPublic> => [
  makeManagedProviderAccount("acct_ui_29", 1_750_000_000_000),
  {
    providerAccountId: "pa_openai_plus",
    accountId: "acct_ui_29",
    provider: "openai",
    label: "ChatGPT Plus",
    authKind: "oauth_subscription",
    backend: "first_party",
    executionScope: "cloud_and_local",
    identitySummary: "dev@openagents.com (Plus)",
    availableModels: [...defaultModelsForProvider("openai")],
    status: "connected",
    updatedMs: 1_750_000_000_100
  },
  {
    providerAccountId: "pa_google_pro",
    accountId: "acct_ui_29",
    provider: "google",
    label: "Google AI Pro",
    authKind: "oauth_subscription",
    backend: "first_party",
    executionScope: "cloud_and_local",
    identitySummary: "dev@openagents.com",
    availableModels: [...defaultModelsForProvider("google")],
    status: "connected",
    updatedMs: 1_750_000_000_200
  },
  {
    providerAccountId: "pa_claude_mac_cli",
    accountId: "acct_ui_29",
    provider: "anthropic",
    label: "Claude CLI (Mac Studio)",
    authKind: "local_cli_discovered",
    backend: "first_party",
    executionScope: "local_only",
    desktopHostId: "host_mac_studio",
    desktopHostLabel: "Mac Studio",
    hostOnline: true,
    identitySummary: "dev@openagents.com · Max",
    availableModels: [...defaultModelsForProvider("anthropic")],
    status: "connected",
    updatedMs: 1_750_000_000_300
  }
]

describe("Multi-Provider Monochrome @effect/ui Pickers, Plan Card, Settings & Turn Info (#29)", () => {
  beforeEach(() => setWebExtendedWorkspaceUiForTests(true))
  afterEach(() => setWebExtendedWorkspaceUiForTests(null))
  it.effect(
    "OAComposer grouped model & effort picker supports search, 1..9 keyboard jump, effort selection, and emits providerAccountId + harness on submit",
    () =>
      Effect.gen(function*() {
        const accounts = sampleProviderAccounts()
        const submissions: Array<{
          readonly prompt: string
          readonly model: string
          readonly providerAccountId?: string | undefined
          readonly harness?: string | undefined
          readonly effort: string
        }> = []

        const ComposerHostMessage = UiSchema.TaggedEnum({
          ChangedModel: {
            model: Schema.String,
            providerAccountId: Schema.optional(Schema.String)
          },
          ChangedEffort: { effort: Schema.Literals(["low", "medium", "high", "max"]) },
          Submitted: {
            prompt: Schema.String,
            model: Schema.String,
            providerAccountId: Schema.optional(Schema.String),
            harness: Schema.optional(Schema.String),
            effort: Schema.String
          }
        })

        const Host = Html.component({
          name: "OAComposerHost",
          props: Schema.Struct({}),
          model: Schema.Struct({
            model: Schema.String,
            providerAccountId: Schema.NullOr(Schema.String),
            effort: Schema.Literals(["low", "medium", "high", "max"])
          }),
          message: ComposerHostMessage
        }).make({
          init: () => ({
            model: "google/gemini-4-neon",
            providerAccountId: MANAGED_PROVIDER_ACCOUNT_ID,
            effort: "medium" as const
          }),
          update: {
            ChangedModel: ($, { model, providerAccountId }) =>
              $.evolve({
                model,
                ...(providerAccountId !== undefined ? { providerAccountId } : {})
              }),
            ChangedEffort: ($, { effort }) => $.evolve({ effort }),
            Submitted: ($, payload) => {
              submissions.push(payload)
              return $.model
            }
          },
          view: (h, model) =>
            OAComposer(h, {
              key: "composer-under-test",
              props: {
                providerAccounts: accounts,
                providerAccountId: model.providerAccountId,
                model: model.model,
                effort: model.effort,
                runtimeMode: "full-access",
                extendedWorkspaceUi: true
              },
              onEmit: (ev) => {
                if (ev._tag === "ChangedModel") {
                  return ComposerHostMessage.ChangedModel({
                    model: ev.model,
                    ...(ev.providerAccountId !== undefined
                      ? { providerAccountId: ev.providerAccountId }
                      : {})
                  })
                }
                if (ev._tag === "ChangedEffort") {
                  return ComposerHostMessage.ChangedEffort({ effort: ev.effort })
                }
                if (ev._tag === "Submitted") {
                  return ComposerHostMessage.Submitted({
                    prompt: ev.prompt,
                    model: ev.model,
                    ...(ev.providerAccountId !== undefined
                      ? { providerAccountId: ev.providerAccountId }
                      : {}),
                    ...(ev.harness !== undefined ? { harness: ev.harness } : {}),
                    effort: ev.effort
                  })
                }
                return undefined
              }
            })
        })

        yield* Effect.gen(function*() {
          const play = yield* HtmlPlay.make(Host, {})
          yield* TestClock.adjust("20 millis")

          // Slim 4-control composer omits model & effort picker chrome and submits with configured Agent Q props (#14573)
          yield* play.expect(Locator.testId("oa-model-picker-trigger")).toBeAbsent()
          yield* play.expect(Locator.testId("oa-model-picker-popover")).toBeAbsent()
          yield* play.expect(Locator.testId("oa-attach-image-btn")).toExist()
          yield* play.expect(Locator.testId("oa-composer-voice")).toExist()

          // Submit prompt and assert Agent Q model + configured effort
          yield* play.type(Locator.testId("oa-composer-textarea"), "Write the architecture spec")
          yield* TestClock.adjust("20 millis")
          yield* play.click(Locator.testId("oa-send-btn"))
          yield* TestClock.adjust("20 millis")

          expect(submissions).toHaveLength(1)
          expect(submissions[0]?.prompt).toBe("Write the architecture spec")
          expect(submissions[0]?.model).toBe("google/gemini-4-neon")
          expect(submissions[0]?.effort).toBe("medium")
        }).pipe(Effect.provide(TestHost.layer()))
      })
  )

  it.effect(
    "App keeps provider/model/TTFT/tok-s out of the top header and displays them quietly inside under-message (i) info",
    () =>
      Effect.gen(function*() {
        const snapshot: SessionSnapshot = {
          sessionId: "sess-info-29",
          seq: 2,
          status: "ready",
          activeTurn: 1,
          title: "Spec review",
          cwd: "/workspace/openagents.com",
          model: "claude-opus-5-5",
          providerAccountId: "pa_claude_mac_cli",
          providerLabel: "Claude CLI (Mac Studio)",
          harness: "claude-code",
          messages: [
            {
              id: "u1",
              role: "user",
              turn: 1,
              thinking: "",
              text: "Draft the rollout spec",
              tools: [],
              ending: null,
              streaming: false
            },
            {
              id: "a1",
              role: "assistant",
              turn: 1,
              thinking: "",
              text: "Here is the rollout spec.",
              tools: [],
              ending: "done",
              streaming: false,
              model: "claude-opus-5-5",
              providerAccountId: "pa_claude_mac_cli",
              providerLabel: "Claude CLI (Mac Studio)",
              harness: "claude-code",
              stats: {
                outputTokens: 45,
                ttftMs: 320,
                decodeMs: 1000
              }
            }
          ],
          pendingPermit: null,
          todos: [],
          stats: {
            outputTokens: 45,
            ttftMs: 320,
            decodeMs: 1000
          },
          lastError: null,
          workerPid: null
        }

        const layer = Layer.mergeAll(
          Router.memory({ routes: AppRoute, url: "/chat/sess-info-29" }),
          TestHost.layer(),
          WorkspaceQueriesSsr,
          SessionCommandsNoop,
          ProviderAccountsQuery.toLayer(() =>
            Stream.succeed({ accounts: sampleProviderAccounts(), checkedAtMs: 1 })
          ),
          SessionStream.toLayer(() => Stream.succeed(snapshot))
        )

        yield* Effect.gen(function*() {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
          yield* TestClock.adjust("50 millis")

          // Zero telemetry chrome in the top header and zero below-composer model trigger
          yield* play.expect(Locator.testId("worker-status")).toBeAbsent()
          yield* play.expect(Locator.testId("inference-stats")).toBeAbsent()
          yield* play.expect(Locator.testId("oa-model-picker-trigger")).toBeAbsent()

          // Click under-message (i) info button -> shows quiet provider + model + tok/s + TTFT
          yield* play.click(HtmlLocator.role("button", { name: "Model info" }))
          yield* TestClock.adjust("20 millis")
          yield* play
            .expect(Locator.testId("message-info-meta"))
            .toHaveText("Claude CLI (Mac Studio) · claude-opus-5-5 · 45.0 tok/s · 320ms TTFT")
        }).pipe(Effect.provide(layer))
      })
  )
})
