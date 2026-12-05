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
import type {
  ProposedPlanTask,
  ProposedProjectPlan
} from "@openagentsinc/shared/coordinator-planning.ts"
import {
  defaultModelsForProvider,
  makeManagedProviderAccount,
  MANAGED_PROVIDER_ACCOUNT_ID,
  type ProviderAccountPublic
} from "@openagentsinc/shared/provider-accounts.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import type { SessionSnapshot } from "@openagentsinc/shared/wire.ts"
import {
  CoordinatorPlanCard,
  type PlanDesktopHostOption
} from "@openagentsinc/ui/workbench"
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

const sampleDesktopHosts = (): Array<PlanDesktopHostOption> => [
  { id: "host_mac_studio", label: "Mac Studio", platform: "darwin", online: true }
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
                model: "google/gemini-4-neon",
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

          // 1. Open model picker & verify monochrome Shift-click hint
          yield* play.click(Locator.testId("oa-model-picker-trigger"))
          yield* TestClock.adjust("20 millis")
          yield* play.expect(Locator.testId("oa-model-picker-multi-footer")).toHaveText(
            "Shift-click to compare models"
          )

          // 2. Shift-click a second model to enter multi-model mode (keeps popover open!)
          yield* play.fire(Locator.testId("oa-model-option-2"), "click", {
            shift: true,
            meta: false,
            ctrl: false,
            alt: false,
            button: 0,
            clientX: 0,
            clientY: 0
          })
          yield* TestClock.adjust("20 millis")
          yield* play.expect(Locator.testId("oa-model-picker-popover")).toExist()
          yield* play.expect(Locator.testId("oa-multi-model-strip")).toExist()
          yield* play.expect(Locator.testId("oa-multi-model-chip-1")).toExist()
          yield* play.expect(Locator.testId("oa-multi-model-chip-2")).toExist()

          // Add a 3rd model via the monochrome compare toggle button
          yield* play.click(Locator.testId("oa-model-compare-toggle-5"))
          yield* TestClock.adjust("20 millis")
          yield* play.expect(Locator.testId("oa-multi-model-chip-3")).toExist()

          // Close picker, type a prompt, and submit to launch 3 parallel threads!
          yield* play.click(Locator.testId("oa-model-picker-trigger"))
          yield* TestClock.adjust("20 millis")
          yield* play.type(
            Locator.testId("oa-composer-textarea"),
            "Implement streaming cache invalidation"
          )
          yield* TestClock.adjust("20 millis")
          yield* play.click(Locator.testId("oa-send-btn"))
          yield* TestClock.adjust("20 millis")

          expect(multiSubmissions).toHaveLength(1)
          expect(multiSubmissions[0]!.prompt).toBe("Implement streaming cache invalidation")
          expect(multiSubmissions[0]!.targets).toHaveLength(3)
          const uniqueModels = new Set(
            multiSubmissions[0]!.targets.map((t) => `${t.providerAccountId ?? ""}:${t.model}`)
          )
          expect(uniqueModels.size).toBe(3)
          // Selection strip clears cleanly after launch
          yield* play.expect(Locator.testId("oa-multi-model-strip")).toBeAbsent()
        }).pipe(Effect.provide(TestHost.layer()))
      })
  )

  it.effect(
    "CoordinatorPlanCard 'Compare models' fans out checked tasks across selected models on unique isolated branches with truthful local/cloud targets",
    () =>
      Effect.gen(function*() {
        const accounts = sampleProviderAccounts()
        const hosts = sampleDesktopHosts()
        const approvedBatches: Array<ReadonlyArray<ProposedPlanTask>> = []

        const plan: ProposedProjectPlan = {
          id: "plan-compare-1",
          summary: "Refactor API retry policy",
          rawIntentCount: 1,
          coalescedTaskCount: 1,
          clarifyingQuestions: [],
          createdAtMs: 1_750_000_000_000,
          tasks: [
            {
              id: "task-retry",
              title: "Refactor API retry policy",
              prompt: "Refactor API retry policy with jitter",
              branchName: "oa/refactor-retry",
              executionTarget: "cloud",
              model: "google/gemini-4-neon",
              providerAccountId: MANAGED_PROVIDER_ACCOUNT_ID,
              effort: "high",
              selected: true
            }
          ]
        }

        const HostMsg = UiSchema.TaggedEnum({
          Approved: { tasks: Schema.Array(Schema.Unknown) }
        })

        const Host = Html.component({
          name: "ComparePlanCardHost",
          props: Schema.Struct({}),
          model: Schema.Struct({}),
          message: HostMsg
        }).make({
          init: () => ({}),
          update: {
            Approved: ($, { tasks }) => {
              approvedBatches.push(tasks as ReadonlyArray<ProposedPlanTask>)
              return $.model
            }
          },
          view: (h) =>
            CoordinatorPlanCard(h, {
              key: "compare-plan-card",
              props: {
                plan,
                providerAccounts: accounts,
                desktopHosts: hosts,
                defaultProviderAccountId: MANAGED_PROVIDER_ACCOUNT_ID,
                defaultModel: "google/gemini-4-neon"
              },
              onEmit: (ev) =>
                ev._tag === "ApprovedPlan"
                  ? HostMsg.Approved({ tasks: [...ev.tasks] })
                  : undefined
            })
        })

        yield* Effect.gen(function*() {
          const play = yield* HtmlPlay.make(Host, {})
          yield* TestClock.adjust("20 millis")

          // 1. Open monochrome "Compare models" panel
          yield* play.click(Locator.testId("coordinator-plan-compare-btn"))
          yield* TestClock.adjust("20 millis")
          yield* play.expect(Locator.testId("coordinator-plan-compare-panel")).toExist()

          // 2. Also toggle the local-only Claude CLI model into the comparison set
          yield* play.click(
            HtmlLocator.role("button", { name: "Claude · Claude Opus 5.5 · Local" })
          )
          yield* TestClock.adjust("20 millis")

          // 3. Launch parallel threads
          yield* play.click(Locator.testId("coordinator-plan-launch-compare-btn"))
          yield* TestClock.adjust("20 millis")

          expect(approvedBatches).toHaveLength(1)
          const spawned = approvedBatches[0]!
          expect(spawned.length).toBeGreaterThanOrEqual(3)

          const branches = new Set(spawned.map((t) => t.branchName))
          expect(branches.size).toBe(spawned.length)
          for (const b of branches) {
            expect(b.startsWith("oa/refactor-retry-")).toBe(true)
          }

          // Local-only Claude CLI task MUST truthfully target desktop + online Mac Studio host
          const localClaudeTask = spawned.find(
            (t) => t.providerAccountId === "pa_claude_mac_cli"
          )
          expect(localClaudeTask).toBeDefined()
          expect(localClaudeTask!.executionTarget).toBe("desktop")
          expect(localClaudeTask!.desktopHostId).toBe("host_mac_studio")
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

          // 1. Mid-thread provider/model switch dispatches SwitchProviderCommand
          yield* play.click(Locator.testId("oa-model-picker-trigger"))
          yield* TestClock.adjust("20 millis")
          yield* play.type(Locator.testId("oa-model-picker-search"), "gpt-6.1")
          yield* TestClock.adjust("20 millis")
          yield* play.click(Locator.testId("oa-model-option-1"))
          yield* TestClock.adjust("20 millis")

          expect(switchCalls.length).toBeGreaterThanOrEqual(1)
          expect(switchCalls[0]!.sessionId).toBe("sess-live-handoff")
          expect(switchCalls[0]!.model).toContain("gpt-6.1")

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
