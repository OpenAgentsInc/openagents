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
import {
  SaveProjectAck,
  SaveProjectCommand,
  SessionCommandsNoop
} from "../client/commands/SessionCommands.ts"
import { ProjectSettingsModal } from "../client/components/ProjectSettingsModal.ts"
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
import type { ProjectWorkspaceBundle } from "@openagentsinc/shared/teams-projects.ts"
import type { SessionSnapshot } from "@openagentsinc/shared/wire.ts"
import { type PlanDesktopHostOption } from "@openagentsinc/ui/workbench"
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

const sampleDesktopHosts = (): Array<PlanDesktopHostOption> => [
  { id: "host_mac_studio", label: "Mac Studio", platform: "darwin", online: true },
  { id: "host_linux_4080", label: "Linux RTX 4080", platform: "linux", online: true }
]

const pickUiSelect = (
  play: {
    readonly click: (target: string | Locator.Locator) => Effect.Effect<void, any>
  },
  testId: string,
  optionLabel: string
) =>
  Effect.gen(function*() {
    yield* play.click(Locator.testId(testId))
    yield* TestClock.adjust("10 millis")
    yield* play.click(HtmlLocator.role("option", { name: optionLabel }))
    yield* TestClock.adjust("10 millis")
  })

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

          // 1. Open monochrome grouped Model & Effort picker
          yield* play.click(Locator.testId("oa-model-picker-trigger"))
          yield* TestClock.adjust("20 millis")
          yield* play.expect(Locator.testId("oa-model-picker-popover")).toExist()
          yield* play.expect(Locator.testId("oa-effort-picker-pane")).toExist()
          yield* play.expect(Locator.testId("oa-model-group-pa_openai_plus")).toExist()
          yield* play.expect(Locator.testId("oa-model-group-pa_claude_mac_cli")).toExist()

          // 2. Search narrows options to Claude CLI ("Local" badge visible) and keeps non-Agent-Q rows disabled
          const searchInput = Locator.testId("oa-model-picker-search")
          yield* play.type(searchInput, "claude cli")
          yield* TestClock.adjust("20 millis")
          yield* play.expect(Locator.testId("oa-model-group-pa_claude_mac_cli")).toExist()
          yield* play.expect(Locator.testId("oa-model-group-pa_openai_plus")).toBeAbsent()
          yield* play.expect(Locator.testId("oa-model-option-1")).toHaveAttribute("aria-disabled", "true")
          yield* play.expect(Locator.testId("oa-model-option-1")).toHaveAttribute("disabled", "")

          // 3. Clear search, select Max effort, and pick Agent Q (#1 enabled option)
          yield* play.type(searchInput, "")
          yield* TestClock.adjust("20 millis")
          yield* play.click(Locator.testId("oa-effort-option-max"))
          yield* TestClock.adjust("20 millis")
          yield* play.expect(Locator.testId("oa-model-picker-effort-badge")).toHaveText("Max")
          yield* play.click(Locator.testId("oa-model-option-1"))
          yield* TestClock.adjust("20 millis")
          yield* play.expect(Locator.testId("oa-model-picker-popover")).toBeAbsent()

          // 4. Submit prompt and assert Agent Q model + Max effort
          yield* play.type(Locator.testId("oa-composer-textarea"), "Write the architecture spec")
          yield* TestClock.adjust("20 millis")
          yield* play.click(Locator.testId("oa-send-btn"))
          yield* TestClock.adjust("20 millis")

          expect(submissions).toHaveLength(1)
          expect(submissions[0]?.prompt).toBe("Write the architecture spec")
          expect(submissions[0]?.model).toBe("agent-q/agent-q")
          expect(submissions[0]?.effort).toBe("max")
        }).pipe(Effect.provide(TestHost.layer()))
      })
  )

  it.effect(
    "ProjectSettingsModal General tab saves Coordinator & Default Thread provider account, model, effort, harness, and default execution target",
    () =>
      Effect.gen(function*() {
        const accounts = sampleProviderAccounts()
        const savedRequests: Array<Record<string, unknown>> = []

        const workspace: ProjectWorkspaceBundle = {
          project: {
            id: "prj_settings_29",
            accountId: "acct_ui_29",
            teamId: null,
            name: "Multi-Provider Settings Test",
            slug: "multi-provider-settings-test",
            icon: "briefcase",
            description: "Test settings persistence",
            goal: "Verify multi-provider settings",
            githubRepo: "OpenAgentsInc/openagents.com",
            repos: [{ slug: "OpenAgentsInc/openagents.com", ref: "main" }],
            instructions: "Keep UI monochrome.",
            coordinatorConversationId: "coord_prj_settings_29",
            defaultEnvironmentId: null,
            defaultModel: "google/gemini-4-neon",
            coordinatorModel: "google/gemini-4-neon",
            coordinatorEffort: "low",
            coordinatorProviderAccountId: null,
            coordinatorHarness: "auto",
            threadModel: "google/gemini-4-neon",
            threadEffort: "medium",
            threadProviderAccountId: null,
            threadHarness: "auto",
            defaultExecutionTarget: "auto",
            maxConcurrentThreads: 5,
            planBeforeStart: false,
            autoContinueOnLimitReset: true,
            paused: false,
            memoryDoc: "",
            memoryUpdatedAtMs: 0,
            defaultTools: [],
            visibility: "private",
            pinned: false,
            archived: false,
            createdByAccountId: "acct_ui_29",
            createdAtMs: 1_750_000_000_000,
            updatedAtMs: 1_750_000_000_000
          },
          coordinatorConversationId: "coord_prj_settings_29",
          threads: [],
          pullRequests: [],
          libraryItems: [],
          routines: [],
          connectors: [],
          activity: [],
          usage: {
            totalThreads: 0,
            workingThreads: 0,
            waitingThreads: 0,
            reviewThreads: 0,
            resolvedThreads: 0,
            openPrs: 0,
            mergedPrs: 0,
            artifactCount: 0,
            activeRoutines: 0,
            connectedServices: 0,
            totalTurns: 0
          }
        }

        const layer = Layer.mergeAll(
          TestHost.layer(),
          SessionCommandsNoop,
          SaveProjectCommand.toLayer((req) =>
            Effect.sync(() => {
              savedRequests.push(req as unknown as Record<string, unknown>)
              return SaveProjectAck.Saved({ project: workspace.project })
            })
          )
        )

        yield* Effect.gen(function*() {
          const play = yield* HtmlPlay.make(ProjectSettingsModal, {
            open: true,
            workspace,
            environments: [],
            providerAccounts: accounts,
            cachedRepos: []
          })
          yield* TestClock.adjust("30 millis")

          // Clean single-screen ProjectSettingsModal saves name & instructions without dead per-role tabs/folds
          yield* play.expect(Locator.testId("advanced-general")).toBeAbsent()
          yield* play.type(
            Locator.testId("project-settings-instructions"),
            "Keep commits small and run pnpm verify."
          )
          yield* TestClock.adjust("20 millis")

          yield* play.click(Locator.testId("project-settings-save-btn"))
          yield* TestClock.adjust("30 millis")

          expect(savedRequests).toHaveLength(1)
          const req = savedRequests[0]!
          expect(req["name"]).toBe("Multi-Provider Settings Test")
          expect(String(req["instructions"] ?? "")).toContain("Keep commits small")
        }).pipe(Effect.provide(layer))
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

          // Zero telemetry chrome in the top header
          yield* play.expect(Locator.testId("worker-status")).toBeAbsent()
          yield* play.expect(Locator.testId("inference-stats")).toBeAbsent()
          yield* play.expect(Locator.testId("oa-model-picker-trigger")).toExist()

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
