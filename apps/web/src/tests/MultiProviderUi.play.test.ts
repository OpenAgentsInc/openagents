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
import type { ProjectWorkspaceBundle } from "@openagentsinc/shared/teams-projects.ts"
import type { SessionSnapshot } from "@openagentsinc/shared/wire.ts"
import {
  CoordinatorPlanCard,
  type PlanDesktopHostOption
} from "@openagentsinc/ui/workbench"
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

          // 2. Search narrows options to Claude CLI ("Local" badge visible)
          const searchInput = Locator.testId("oa-model-picker-search")
          yield* play.type(searchInput, "claude cli")
          yield* TestClock.adjust("20 millis")
          yield* play.expect(Locator.testId("oa-model-group-pa_claude_mac_cli")).toExist()
          yield* play.expect(Locator.testId("oa-model-group-pa_openai_plus")).toBeAbsent()

          // 3. Pick filtered Claude CLI option (#1 in filtered list)
          yield* play.click(Locator.testId("oa-model-option-1"))
          yield* TestClock.adjust("20 millis")
          yield* play.expect(Locator.testId("oa-model-picker-popover")).toBeAbsent()

          // 4. Re-open, select Max effort, and press keyboard jump "3" (empty search) to verify 1..9 jump works
          yield* play.click(Locator.testId("oa-model-picker-trigger"))
          yield* TestClock.adjust("20 millis")
          yield* play.click(Locator.testId("oa-effort-option-max"))
          yield* TestClock.adjust("20 millis")
          yield* play.expect(Locator.testId("oa-model-picker-effort-badge")).toHaveText("Max")
          yield* play.keydown(Locator.testId("oa-model-picker-search"), "3")
          yield* TestClock.adjust("20 millis")
          yield* play.expect(Locator.testId("oa-model-picker-popover")).toBeAbsent()

          // 5. Re-open and pick Claude CLI via search + Enter so submission carries anthropic account + claude-code harness
          yield* play.click(Locator.testId("oa-model-picker-trigger"))
          yield* TestClock.adjust("20 millis")
          yield* play.type(Locator.testId("oa-model-picker-search"), "claude cli")
          yield* TestClock.adjust("20 millis")
          yield* play.keydown(Locator.testId("oa-model-picker-search"), "Enter")
          yield* TestClock.adjust("20 millis")
          yield* play.expect(Locator.testId("oa-model-picker-popover")).toBeAbsent()

          // 5. Submit prompt and assert providerAccountId + harness + effort
          yield* play.type(Locator.testId("oa-composer-textarea"), "Write the architecture spec")
          yield* TestClock.adjust("20 millis")
          yield* play.click(Locator.testId("oa-send-btn"))
          yield* TestClock.adjust("20 millis")

          expect(submissions).toHaveLength(1)
          expect(submissions[0]?.prompt).toBe("Write the architecture spec")
          expect(submissions[0]?.providerAccountId).toBe("pa_claude_mac_cli")
          expect(submissions[0]?.harness).toBe("claude-code")
          expect(submissions[0]?.effort).toBe("max")
        }).pipe(Effect.provide(TestHost.layer()))
      })
  )

  it.effect(
    "CoordinatorPlanCard provides inline per-task Model/Account and Cloud/Local Host pickers and auto-enforces Desktop for local_only accounts",
    () =>
      Effect.gen(function*() {
        const accounts = sampleProviderAccounts()
        const hosts = sampleDesktopHosts()
        const approvedPlans: Array<ReadonlyArray<ProposedPlanTask>> = []

        const plan: ProposedProjectPlan = {
          id: "plan_mp29",
          summary: "Ready to launch 3 multi-provider threads.",
          rawIntentCount: 3,
          coalescedTaskCount: 3,
          createdAtMs: 1_750_000_000_000,
          tasks: [
            {
              id: "task-1",
              title: "Refactor backend",
              prompt: "Refactor backend routes",
              branchName: "oa/refactor-backend",
              executionTarget: "cloud",
              providerAccountId: "pa_openai_plus",
              model: "gpt-5.3-codex",
              harness: "codex-app-server",
              selected: true
            },
            {
              id: "task-2",
              title: "Audit UI locally",
              prompt: "Audit UI components on Mac Studio",
              branchName: "oa/audit-ui",
              executionTarget: "desktop",
              desktopHostId: "host_mac_studio",
              providerAccountId: "pa_google_pro",
              model: "gemini-2.5-pro",
              harness: "gemini-acp",
              selected: true
            },
            {
              id: "task-3",
              title: "Write architecture spec",
              prompt: "Write architecture spec",
              branchName: "oa/write-spec",
              executionTarget: "desktop",
              desktopHostId: "host_mac_studio",
              providerAccountId: "pa_claude_mac_cli",
              model: "claude-opus-5-5",
              harness: "claude-code",
              selected: true
            }
          ],
          clarifyingQuestions: []
        }

        const PlanCardHostMessage = UiSchema.TaggedEnum({
          Approved: { count: Schema.Number }
        })

        const Host = Html.component({
          name: "PlanCardHost",
          props: Schema.Struct({}),
          model: Schema.Struct({ approvedCount: Schema.Number }),
          message: PlanCardHostMessage
        }).make({
          init: () => ({ approvedCount: 0 }),
          update: {
            Approved: ($, { count }) => $.evolve({ approvedCount: count })
          },
          view: (h) =>
            CoordinatorPlanCard(h, {
              key: "plan-card-under-test",
              props: {
                plan,
                providerAccounts: accounts,
                desktopHosts: hosts,
                defaultProviderAccountId: MANAGED_PROVIDER_ACCOUNT_ID,
                defaultModel: "google/gemini-4-neon"
              },
              onEmit: (ev) => {
                if (ev._tag === "ApprovedPlan") {
                  approvedPlans.push(ev.tasks)
                  return PlanCardHostMessage.Approved({ count: ev.tasks.length })
                }
                return undefined
              }
            })
        })

        yield* Effect.gen(function*() {
          const play = yield* HtmlPlay.make(Host, {})
          yield* TestClock.adjust("20 millis")

          // Verify all 3 inline per-task Model & Target selectors render
          yield* play.expect(Locator.testId("coordinator-plan-model-task-1")).toExist()
          yield* play.expect(Locator.testId("coordinator-plan-target-task-1")).toExist()
          yield* play.expect(Locator.testId("coordinator-plan-model-task-2")).toExist()
          yield* play.expect(Locator.testId("coordinator-plan-target-task-2")).toExist()
          yield* play.expect(Locator.testId("coordinator-plan-model-task-3")).toExist()
          yield* play.expect(Locator.testId("coordinator-plan-target-task-3")).toExist()

          // Switch task-1 from Cloud Codex to local_only Claude CLI -> auto-switches target to Desktop (Mac Studio)!
          yield* pickUiSelect(
            play,
            "coordinator-plan-model-task-1",
            "Claude · Claude Opus 5.5 · Local"
          )

          // Switch task-2 from Mac Studio Desktop to Cloud
          yield* pickUiSelect(play, "coordinator-plan-target-task-2", "Cloud")

          // Approve & launch all 3 threads
          yield* play.click(Locator.testId("coordinator-plan-approve-btn"))
          yield* TestClock.adjust("20 millis")

          expect(approvedPlans).toHaveLength(1)
          const launched = approvedPlans[0]!
          expect(launched).toHaveLength(3)

          expect(launched[0]?.providerAccountId).toBe("pa_claude_mac_cli")
          expect(launched[0]?.harness).toBe("claude-code")
          expect(launched[0]?.executionTarget).toBe("desktop")
          expect(launched[0]?.desktopHostId).toBe("host_mac_studio")

          expect(launched[1]?.providerAccountId).toBe("pa_google_pro")
          expect(launched[1]?.executionTarget).toBe("cloud")
          expect(launched[1]?.desktopHostId).toBeUndefined()

          expect(launched[2]?.providerAccountId).toBe("pa_claude_mac_cli")
          expect(launched[2]?.executionTarget).toBe("desktop")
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

          // Per-role overrides live in the General tab's Advanced fold
          yield* play.click(Locator.inside(Locator.testId("advanced-general"), Locator.className("oa-advanced-trigger")))
          yield* TestClock.adjust("10 millis")

          // Change Coordinator settings
          yield* pickUiSelect(play, "project-settings-coord-account", "ChatGPT Plus")
          yield* pickUiSelect(play, "project-settings-coord-model", "GPT-6.1 Sol")
          yield* pickUiSelect(play, "project-settings-coord-effort", "Max")
          yield* pickUiSelect(play, "project-settings-coord-harness", "Codex App Server")

          // Change Default Thread settings
          yield* pickUiSelect(
            play,
            "project-settings-thread-account",
            "Claude CLI (Mac Studio) · Local"
          )
          yield* pickUiSelect(play, "project-settings-thread-model", "Claude Opus 5.5")
          yield* pickUiSelect(play, "project-settings-thread-effort", "High")
          yield* pickUiSelect(play, "project-settings-thread-harness", "Claude Code")

          // Change Default Execution Target
          yield* pickUiSelect(
            play,
            "project-settings-default-target",
            "Connected workstation"
          )
          yield* TestClock.adjust("20 millis")

          yield* play.click(Locator.testId("project-settings-save-btn"))
          yield* TestClock.adjust("30 millis")

          expect(savedRequests).toHaveLength(1)
          const req = savedRequests[0]!
          expect(req["coordinatorProviderAccountId"]).toBe("pa_openai_plus")
          expect(req["coordinatorModel"]).toBe("gpt-6.1-sol")
          expect(req["coordinatorEffort"]).toBe("max")
          expect(req["coordinatorHarness"]).toBe("codex-app-server")
          expect(req["threadProviderAccountId"]).toBe("pa_claude_mac_cli")
          expect(req["threadModel"]).toBe("claude-opus-5-5")
          expect(req["threadEffort"]).toBe("high")
          expect(req["threadHarness"]).toBe("claude-code")
          expect(req["defaultExecutionTarget"]).toBe("desktop")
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
