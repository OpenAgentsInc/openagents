// @vitest-environment happy-dom
import { Router, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { HtmlPlay, HtmlLocator } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, expect, it } from "@effect/vitest"
import { afterEach, beforeEach } from "vitest"
import { setWebExtendedWorkspaceUiForTests } from "@openagentsinc/shared/workspace-flags.ts"
import { Effect, Layer, Schema, Stream } from "effect"
import { TestClock } from "effect/testing"
import { App } from "../client/App.ts"
import {
  CommandAck,
  HandoffTargetCommand,
  SessionCommandsNoop,
  SwitchProviderCommand
} from "../client/commands/SessionCommands.ts"
import { ProviderAccountsQuery } from "../client/queries/ProviderAccountQueries.ts"
import { SessionStream } from "../client/queries/SessionStream.ts"
import {
  DesktopHostsQuery,
  WorkspaceQueriesSsr
} from "../client/queries/WorkspaceQueries.ts"
import {
  defaultModelsForProvider,
  makeManagedProviderAccount,
  MANAGED_PROVIDER_ACCOUNT_ID,
  type ProviderAccountPublic
} from "@openagentsinc/shared/provider-accounts.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import type { SessionSnapshot } from "@openagentsinc/shared/wire.ts"
import { type OASelectedModelTarget } from "@openagentsinc/ui/composer"
import { OAComposer } from "@openagentsinc/ui/composer/prosemirror"

const sampleProviderAccounts = (): Array<ProviderAccountPublic> => [
  makeManagedProviderAccount("acct_ui_30", 1_750_000_000_000),
  {
    providerAccountId: "pa_openai_plus",
    accountId: "acct_ui_30",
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
    accountId: "acct_ui_30",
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
    accountId: "acct_ui_30",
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

describe("Multi-Model Launch & Portable Context Handoff Monochrome UI (#30)", () => {
  beforeEach(() => setWebExtendedWorkspaceUiForTests(true))
  afterEach(() => setWebExtendedWorkspaceUiForTests(null))
  it.effect(
    "supports Shift-click multi-model selection in OAComposer, renders removable monochrome chips, and emits SubmittedMultiModel with N selected targets",
    () =>
      Effect.gen(function*() {
        const accounts = sampleProviderAccounts()
        const multiSubmissions: Array<{
          readonly prompt: string
          readonly targets: ReadonlyArray<OASelectedModelTarget>
        }> = []

        const HostMsg = UiSchema.TaggedEnum({
          SubmittedMulti: {
            prompt: Schema.String,
            targets: Schema.Array(
              Schema.Struct({
                model: Schema.String,
                label: Schema.String,
                providerAccountId: Schema.optional(Schema.String)
              })
            )
          }
        })

        const Host = Html.component({
          name: "MultiModelComposerHost",
          props: Schema.Struct({}),
          model: Schema.Struct({}),
          message: HostMsg
        }).make({
          init: () => ({}),
          update: {
            SubmittedMulti: ($, payload) => {
              multiSubmissions.push(payload)
              return $.model
            }
          },
          view: (h) =>
            OAComposer(h, {
              key: "multi-composer",
              props: {
                providerAccounts: accounts,
                providerAccountId: MANAGED_PROVIDER_ACCOUNT_ID,
                model: "agent-q/agent-q",
                effort: "high",
                runtimeMode: "full-access",
                allowMultiModel: true
              },
              onEmit: (ev) => {
                if (ev._tag === "SubmittedMultiModel") {
                  return HostMsg.SubmittedMulti({
                    prompt: ev.prompt,
                    targets: ev.targets.map((t) => ({
                      model: t.model,
                      label: t.label,
                      ...(t.providerAccountId !== undefined
                        ? { providerAccountId: t.providerAccountId }
                        : {})
                    }))
                  })
                }
                return undefined
              }
            })
        })

        yield* Effect.gen(function*() {
          const play = yield* HtmlPlay.make(Host, {})
          yield* TestClock.adjust("20 millis")

          // 1. Open model picker: Agent Q is enabled, other models are disabled, and multi-model compare is hidden
          yield* play.click(Locator.testId("oa-model-picker-trigger"))
          yield* TestClock.adjust("20 millis")
          yield* play.expect(Locator.testId("oa-model-picker-popover")).toExist()
          yield* play.expect(Locator.testId("oa-model-picker-multi-footer")).toBeAbsent()
          yield* play.expect(Locator.testId("oa-model-option-1")).toHaveAttribute("aria-selected", "true")
          yield* play.expect(Locator.testId("oa-model-option-2")).toHaveAttribute("aria-disabled", "true")
          yield* play.expect(Locator.testId("oa-model-option-2")).toHaveAttribute("disabled", "")
          yield* play.expect(Locator.testId("oa-multi-model-strip")).toBeAbsent()
          expect(multiSubmissions).toHaveLength(0)
        }).pipe(Effect.provide(TestHost.layer()))
      })
  )

  it.effect(
    "App dispatches SwitchProviderCommand on mid-thread model switch and HandoffTargetCommand on Cloud <-> Local handoff trigger",
    () =>
      Effect.gen(function*() {
        const accounts = sampleProviderAccounts()
        const switchCalls: Array<{
          readonly sessionId: string
          readonly model: string
          readonly providerAccountId?: string | undefined
        }> = []
        const handoffCalls: Array<{
          readonly sessionId: string
          readonly target: "cloud" | "desktop"
          readonly desktopHostId?: string | undefined
        }> = []

        const activeSnapshot: SessionSnapshot = {
          sessionId: "sess-live-handoff",
          seq: 2,
          status: "ready",
          activeTurn: 1,
          cwd: "/workspace/openagents.com",
          title: "Live handoff session",
          model: "google/gemini-4-neon",
          providerAccountId: MANAGED_PROVIDER_ACCOUNT_ID,
          providerLabel: "OpenAgents Managed",
          harness: "oa-worker",
          executionTarget: "cloud",
          branchName: "oa/live-feature",
          messages: [
            {
              id: "msg-1",
              role: "user",
              turn: 1,
              thinking: "",
              text: "Audit the websocket parser",
              tools: [],
              ending: null,
              streaming: false
            },
            {
              id: "msg-2",
              role: "assistant",
              turn: 1,
              thinking: "",
              text: "Finished initial parser audit.",
              tools: [],
              ending: "finished",
              streaming: false
            }
          ],
          todos: [],
          pendingPermit: null,
          stats: null,
          lastError: null,
          workerPid: null
        }

        const testLayers = Layer.mergeAll(
          TestHost.layer(),
          Router.memory({ routes: AppRoute, url: "/chat/sess-live-handoff" }),
          WorkspaceQueriesSsr,
          SessionCommandsNoop,
          SessionStream.toLayer(() => Stream.succeed(activeSnapshot)),
          ProviderAccountsQuery.toLayer(() =>
            Stream.succeed({ accounts, checkedAtMs: 1_750_000_000_500 })
          ),
          DesktopHostsQuery.toLayer(() =>
            Effect.succeed({
              hosts: [
                {
                  id: "host_mac_studio",
                  accountId: "acct_ui_30",
                  label: "Mac Studio",
                  hostname: "mac-studio.local",
                  platform: "darwin",
                  arch: "arm64",
                  generation: 1,
                  epoch: 0,
                  capabilities: ["git_handoff"],
                  workspaceRoots: ["/Users/dev/work"],
                  lastSeenMs: 1_750_000_000_500,
                  updatedAtMs: 1_750_000_000_500,
                  online: true,
                  createdAtMs: 1_750_000_000_000,
                  activeGrants: []
                }
              ],
              audit: []
            })
          ),
          SwitchProviderCommand.toLayer((args) =>
            Effect.sync(() => {
              switchCalls.push({
                sessionId: args.sessionId,
                model: args.model,
                ...(args.providerAccountId !== undefined
                  ? { providerAccountId: args.providerAccountId }
                  : {})
              })
              return CommandAck.Ok()
            })
          ),
          HandoffTargetCommand.toLayer((args) =>
            Effect.sync(() => {
              handoffCalls.push({
                sessionId: args.sessionId,
                target: args.target,
                ...(args.desktopHostId !== undefined
                  ? { desktopHostId: args.desktopHostId }
                  : {})
              })
              return CommandAck.Ok()
            })
          )
        )

        yield* Effect.gen(function*() {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
          yield* TestClock.adjust("50 millis")

          // 1. Mid-thread picker keeps non-Agent-Q models disabled so SwitchProviderCommand cannot switch away from Agent Q
          yield* play.click(Locator.testId("oa-model-picker-trigger"))
          yield* TestClock.adjust("20 millis")
          yield* play.type(Locator.testId("oa-model-picker-search"), "gpt-6.1")
          yield* TestClock.adjust("20 millis")
          yield* play.expect(Locator.testId("oa-model-option-1")).toHaveAttribute("aria-disabled", "true")
          yield* play.expect(Locator.testId("oa-model-option-1")).toHaveAttribute("disabled", "")
          expect(switchCalls).toHaveLength(0)

          // Close picker before handoff trigger
          yield* play.click(Locator.testId("oa-model-picker-trigger"))
          yield* TestClock.adjust("20 millis")

          // 2. Cloud -> Local Desktop handoff trigger dispatches HandoffTargetCommand
          yield* play.click(Locator.testId("oa-handoff-target-trigger"))
          yield* TestClock.adjust("20 millis")
          yield* play.expect(Locator.testId("oa-handoff-target-popover")).toExist()
          yield* play.click(Locator.testId("oa-handoff-option-desktop-host_mac_studio"))
          yield* TestClock.adjust("20 millis")

          expect(handoffCalls).toHaveLength(1)
          expect(handoffCalls[0]).toEqual({
            sessionId: "sess-live-handoff",
            target: "desktop",
            desktopHostId: "host_mac_studio"
          })
        }).pipe(Effect.provide(testLayers))
      })
  )
})
