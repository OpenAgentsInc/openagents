// @vitest-environment happy-dom
import { Router } from "effect/ui"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Stream } from "effect"
import { TestClock } from "effect/testing"
import { App } from "../client/App.ts"
import {
  CommandAck,
  HandoffTargetCommand,
  SessionCommandsNoop
} from "../client/commands/SessionCommands.ts"
import { formatAbnormalEndingLabel } from "@openagentsinc/ui/ai"
import { DesktopQueriesWeb } from "../client/queries/DesktopQueries.ts"
import { DiagnosticsQueriesSsr } from "../client/queries/DiagnosticsQueries.ts"
import { MobilePushQueriesSsr } from "../client/queries/MobilePushQueries.ts"
import { ProviderAccountQueriesSsr } from "../client/queries/ProviderAccountQueries.ts"
import { BriefingsQueriesSsr } from "../client/queries/BriefingQueries.ts"
import { BrowserSessionQueriesSsr } from "../client/queries/BrowserSessionQueries.ts"
import { ConsumerAppsQueriesSsr } from "../client/queries/ConsumerAppQueries.ts"
import { SovereignIdentityQueriesSsr } from "../client/queries/SovereignIdentityQueries.ts"
import { RuntimeQueriesSsr } from "../client/queries/RuntimeQueries.ts"
import { SessionStream } from "../client/queries/SessionStream.ts"
import { SourceControlQueriesSsr } from "../client/queries/SourceControlQueries.ts"
import { PublicProjectQueriesSsr } from "../client/queries/PublicProjectQueries.ts"
import {
  AccountBalancesQuery,
  AuthStatusQuery,
  ConversationsStreamQuery,
  DesktopHostsQuery,
  EnvironmentsQuery,
  HealthQuery,
  IntrospectQuery,
  ProjectMcpStateQuery,
  ProjectWorkflowsQuery,
  ProjectsQuery,
  ProjectWorkspaceQuery,
  TeamDetailsQuery,
  TeamsQuery,
  UsageSummaryQuery,
  WorkspaceDiffQuery,
  WorkspaceFileQuery,
  WorkspaceTreeQuery
} from "../client/queries/WorkspaceQueries.ts"
import { PlatformCapabilitiesQuery } from "../client/services/PlatformCapabilities.ts"
import type { ConversationSummary } from "@openagentsinc/shared/cloud-wire.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import { ENABLE_WEB_EXTENDED_WORKSPACE_UI } from "@openagentsinc/shared/workspace-flags.ts"
import type { SessionSnapshot } from "@openagentsinc/shared/wire.ts"
import {
  formatTurnInfoText,
  ThreadDetailsCard,
  TimelineMinimap
} from "@openagentsinc/ui/ai"
import { OAComposer } from "@openagentsinc/ui/composer/prosemirror"
import { Switch } from "@openagentsinc/ui/primitives"

const textOf = (node: TestHost.TestNode): string => {
  if (node._tag === "Text") return node.text
  if (node._tag !== "Element") return ""
  return node.children.map(textOf).join("")
}

const attrOf = (node: TestHost.TestNode, key: string): string | undefined =>
  node._tag === "Element" ? node.attrs[key] : undefined

const hasDescendantTestId = (node: TestHost.TestNode, testId: string): boolean => {
  if (node._tag !== "Element") return false
  if (node.attrs["data-testid"] === testId) return true
  return node.children.some((child) => hasDescendantTestId(child, testId))
}

const nowMs = Date.now()

const sampleConversations: ReadonlyArray<ConversationSummary> = [
  {
    id: "sess_active_1",
    account: "acct_chris",
    revision: 1,
    title: "Active Auth Refactor",
    sourceDevice: "web",
    workspace: "/workspace/openagents",
    pinned: false,
    archived: false,
    lastEventId: 4,
    createdAtMs: nowMs - 60_000,
    updatedAtMs: nowMs - 5_000
  },
  {
    id: "sess_snoozed_1",
    account: "acct_chris",
    revision: 1,
    title: "Snoozed Billing Cleanup",
    sourceDevice: "web",
    workspace: "/workspace/openagents",
    pinned: false,
    archived: false,
    snoozedUntilMs: nowMs + 3_600_000,
    lastEventId: 2,
    createdAtMs: nowMs - 120_000,
    updatedAtMs: nowMs - 30_000
  },
  {
    id: "sess_settled_1",
    account: "acct_chris",
    revision: 1,
    title: "Settled Deploy Fix",
    sourceDevice: "web",
    workspace: "/workspace/openagents",
    pinned: false,
    archived: false,
    settledAtMs: nowMs - 10_000,
    lastEventId: 3,
    createdAtMs: nowMs - 240_000,
    updatedAtMs: nowMs - 20_000
  },
  {
    id: "sess_archived_1",
    account: "acct_chris",
    revision: 1,
    title: "Archived Legacy Migration",
    sourceDevice: "web",
    workspace: "/workspace/openagents",
    pinned: false,
    archived: true,
    archivedAtMs: nowMs - 50_000,
    lastEventId: 5,
    createdAtMs: nowMs - 500_000,
    updatedAtMs: nowMs - 50_000
  },
  {
    id: "sess_archived_2",
    account: "acct_chris",
    revision: 1,
    title: "Archived Prototype Audit",
    sourceDevice: "web",
    workspace: "/workspace/openagents",
    pinned: false,
    archived: true,
    archivedAtMs: nowMs - 90_000,
    lastEventId: 2,
    createdAtMs: nowMs - 600_000,
    updatedAtMs: nowMs - 90_000
  }
]

const threeMessageSnapshot: SessionSnapshot = {
  sessionId: "sess_active_1",
  seq: 6,
  status: "ready",
  activeTurn: 2,
  title: "Active Auth Refactor",
  cwd: "/workspace/openagents",
  model: "google/gemini-4-neon",
  executionTarget: "cloud",
  messages: [
    {
      id: "msg-1",
      role: "user",
      turn: 1,
      thinking: "",
      text: "Check the Neon token parser for edge cases.",
      tools: [],
      activity: [],
      ending: null,
      streaming: false
    },
    {
      id: "msg-2",
      role: "assistant",
      turn: 1,
      thinking: "Inspecting token parser.",
      text: "Found a Neon token edge case in `parseNeonToken()`.",
      tools: [],
      activity: [],
      ending: "end_turn",
      streaming: false,
      stats: { ttftMs: 300, decodeMs: 1000, outputTokens: 100 }
    },
    {
      id: "msg-3",
      role: "assistant",
      turn: 2,
      thinking: "",
      text: "Truncated summary of Neon parser benchmarks.",
      tools: [],
      activity: [],
      ending: "max_tokens",
      streaming: false
    }
  ],
  pendingPermit: null,
  todos: [],
  stats: null,
  lastError: null,
  workerPid: null
}

const makePolishAppLayer = (opts?: {
  readonly snapshot?: SessionSnapshot
  readonly onHandoff?: (args: {
    readonly sessionId: string
    readonly target: "cloud" | "desktop"
    readonly desktopHostId?: string | undefined
  }) => void
}) => {
  const snap = opts?.snapshot ?? threeMessageSnapshot
  return Layer.mergeAll(
    Router.memory({ routes: AppRoute, url: `/chat/${snap.sessionId}` }),
    TestHost.layer(),
    SessionCommandsNoop,
    ...(opts?.onHandoff
      ? [
          HandoffTargetCommand.toLayer((args) =>
            Effect.sync(() => {
              opts.onHandoff?.({
                sessionId: args.sessionId,
                target: args.target,
                ...(args.desktopHostId !== undefined
                  ? { desktopHostId: args.desktopHostId }
                  : {})
              })
              return CommandAck.Ok()
            })
          )
        ]
      : []),
    SessionStream.toLayer(() => Stream.succeed(snap)),
    ConversationsStreamQuery.toLayer(({ archived }) =>
      Stream.succeed({
        conversations: sampleConversations.filter((c) =>
          archived === true ? c.archived === true : c.archived !== true
        ),
        confirmed: true
      })
    ),
    AuthStatusQuery.layerSsr,
    HealthQuery.layerSsr,
    EnvironmentsQuery.toLayer(() =>
      Effect.succeed({
        environments: [
          {
            id: "env_code_default",
            name: "OpenAgents Workspace",
            image: "openagents/sandbox:latest",
            description: "Code workspace with git repository",
            repos: [{ slug: "OpenAgentsInc/openagents", ref: "main", dir: "openagents" }],
            setupCommand: "",
            isDefault: true,
            builtIn: true,
            updatedAtMs: 1_700_000_000_000
          }
        ],
        cachedRepos: ["OpenAgentsInc/openagents"]
      })
    ),
    TeamsQuery.layerSsr,
    TeamDetailsQuery.layerSsr,
    ProjectsQuery.layerSsr,
    ProjectWorkspaceQuery.layerSsr,
    ProjectMcpStateQuery.layerSsr,
    ProjectWorkflowsQuery.layerSsr,
    AccountBalancesQuery.layerSsr,
    UsageSummaryQuery.layerSsr,
    IntrospectQuery.layerSsr,
    DesktopHostsQuery.toLayer(() =>
      Effect.succeed({
        hosts: [
          {
            id: "host_mac_studio",
            accountId: "acct_chris",
            label: "Mac Studio",
            hostname: "mac-studio.local",
            platform: "darwin",
            arch: "arm64",
            generation: 1,
            epoch: 0,
            capabilities: ["git_handoff"],
            workspaceRoots: ["/Users/dev/work"],
            lastSeenMs: nowMs,
            updatedAtMs: nowMs,
            online: true,
            createdAtMs: nowMs - 60_000,
            activeGrants: []
          }
        ],
        audit: []
      })
    ),
    WorkspaceDiffQuery.toLayer(() =>
      Effect.succeed({
        cwd: "/workspace/openagents",
        isGitRepo: true,
        branch: "feat/polish-b",
        clean: true,
        files: [],
        rawDiff: ""
      })
    ),
    WorkspaceTreeQuery.toLayer(() =>
      Effect.succeed({ cwd: "/workspace/openagents", dir: "", entries: [] })
    ),
    WorkspaceFileQuery.toLayer(({ path }) =>
      Effect.succeed({
        path,
        language: "text",
        bytes: 0,
        truncated: false,
        content: ""
      })
    ),
    DesktopQueriesWeb,
    DiagnosticsQueriesSsr,
    ProviderAccountQueriesSsr,
    RuntimeQueriesSsr,
    BrowserSessionQueriesSsr,
    ConsumerAppsQueriesSsr,
    BriefingsQueriesSsr,
    SovereignIdentityQueriesSsr,
    MobilePushQueriesSsr,
    SourceControlQueriesSsr,
    PublicProjectQueriesSsr,
    PlatformCapabilitiesQuery.layerWeb
  )
}

describe("Stream B Polish: Sidebar Shelves, Minimap, Find Highlights, Composer & ThreadDetailsCard", () => {
  it.effect("renders non-overflowing sidebar lifecycle shelves with live archived count & read-only archive mode", () =>
    Effect.gen(function*() {
      window.localStorage.clear()
      const play = yield* HtmlPlay.make(App, {
        route: AppRoute.Conversation({ params: { id: "sess_active_1" } })
      })
      yield* TestClock.adjust("80 millis")

      // Sidebar has overflow-x-hidden so horizontal scrolling can never clip primary nav
      const sidebarNode = play.root.get(Locator.testId("workspace-sidebar"))
      expect(attrOf(sidebarNode, "class") ?? "").toContain("overflow-x-hidden")

      // Lifecycle shelf buttons exist only when extended Web workspace UI is enabled
      if (ENABLE_WEB_EXTENDED_WORKSPACE_UI) {
        yield* play.expect(Locator.testId("sidebar-lifecycle-filter")).toExist()
        yield* play.expect(Locator.testId("sidebar-filter-active-count")).toHaveText("1")
        yield* play.expect(Locator.testId("sidebar-filter-snoozed-count")).toHaveText("1")
        yield* play.expect(Locator.testId("sidebar-filter-settled-count")).toHaveText("1")
        yield* play.expect(Locator.testId("sidebar-filter-archived-count")).toHaveText("2")

        // Open Archive shelf -> both archived conversations appear
        yield* play.click(Locator.testId("sidebar-filter-archived"))
        yield* TestClock.adjust("30 millis")
        yield* play.expect(Locator.testId("sidebar-archived-sess_archived_1")).toExist()
        yield* play.expect(Locator.testId("sidebar-archived-sess_archived_2")).toExist()

        // Selecting an archived thread opens Read-Only Archive mode with Restore banner and hides Composer
        yield* play.click(Locator.testId("sidebar-archived-sess_archived_1-hit"))
        yield* TestClock.adjust("30 millis")
        yield* play.expect(Locator.testId("archived-thread-banner")).toExist()
        yield* play.expect(Locator.testId("archived-thread-restore-btn")).toExist()
        yield* play.expect(Locator.testId("composer-input")).toBeAbsent()

        // Clicking Archive shelf again collapses cleanly back to Active threads
        yield* play.click(Locator.testId("sidebar-filter-archived"))
        yield* TestClock.adjust("20 millis")
        yield* play.expect(Locator.testId("sidebar-conv-sess_active_1")).toExist()
      } else {
        yield* play.expect(Locator.testId("sidebar-lifecycle-filter")).toBeAbsent()
        yield* play.expect(Locator.testId("sidebar-conv-sess_active_1")).toExist()
      }
    }).pipe(Effect.provide(makePolishAppLayer()))
  )

  it.effect("positions TimelineMinimap on right edge, floats ThreadFindBar, highlights inline <mark> matches, and hides raw ended: end_turn", () =>
    Effect.gen(function*() {
      window.localStorage.clear()
      const play = yield* HtmlPlay.make(App, {
        route: AppRoute.Conversation({ params: { id: "sess_active_1" } })
      })
      yield* TestClock.adjust("80 millis")

      // Transcript viewport has generous top padding so first bubble never clips under header
      const viewportClass = attrOf(play.root.get(Locator.testId("transcript-viewport")), "class") ?? ""
      expect(viewportClass).toContain("pt-6")

      // TimelineMinimap is right-docked overlay and visible (not auto-hidden) with 3 messages
      const minimapNode = play.root.get(Locator.testId("timeline-minimap"))
      const minimapClass = attrOf(minimapNode, "class") ?? ""
      expect(minimapClass).toContain("absolute")
      expect(minimapClass).toContain("right-2")
      expect(attrOf(minimapNode, "data-auto-hidden")).toBeUndefined()

      // Raw `ended: end_turn` is hidden inline, while abnormal `max_tokens` renders clean notice
      yield* play.expect(Locator.text("ended: end_turn")).toBeAbsent()
      yield* play.expect(Locator.testId("turn-ending-notice")).toHaveText("Reached token limit")
      // Stop reason `end_turn` stays quietly in under-message (i) info metadata
      const infoMetas = play.root.all(Locator.testId("message-info-meta"))
      expect(infoMetas.some((n) => textOf(n).includes("end_turn"))).toBe(true)

      // Open floating ThreadFindBar and type "Neon" -> inline <mark> highlights in user & assistant prose
      yield* play.press("f", { meta: true })
      yield* TestClock.adjust("20 millis")
      yield* play.expect(Locator.testId("thread-find-bar")).toHaveAttribute("data-floating", "true")
      const findBarClass = attrOf(play.root.get(Locator.testId("thread-find-bar")), "class") ?? ""
      expect(findBarClass).toContain("absolute")
      expect(findBarClass).toContain("top-3")
      expect(findBarClass).toContain("right-3")

      yield* play.type(Locator.testId("thread-find-input"), "Neon")
      yield* TestClock.adjust("20 millis")
      yield* play.expect(Locator.testId("thread-find-count")).toHaveText("1 of 4")

      // Active match gets inverted active mark; passive matches get standard mark
      const activeMarks = play.root.all(Locator.testId("thread-find-active-mark"))
      const passiveMarks = play.root.all(Locator.testId("thread-find-mark"))
      expect(activeMarks.length).toBe(1)
      expect(activeMarks[0]!.tag).toBe("mark")
      expect(textOf(activeMarks[0]!)).toBe("Neon")
      expect(passiveMarks.length).toBe(3)

      // Advance to next match -> active mark shifts to occurrence 2
      yield* play.click(Locator.testId("thread-find-next"))
      yield* TestClock.adjust("20 millis")
      yield* play.expect(Locator.testId("thread-find-count")).toHaveText("2 of 4")
      expect(play.root.all(Locator.testId("thread-find-active-mark")).length).toBe(1)

      // Closing find bar clears all <mark> highlights
      yield* play.click(Locator.testId("thread-find-close"))
      yield* TestClock.adjust("20 millis")
      expect(play.root.all(Locator.testId("thread-find-active-mark")).length).toBe(0)
      expect(play.root.all(Locator.testId("thread-find-mark")).length).toBe(0)
    }).pipe(Effect.provide(makePolishAppLayer()))
  )

  it.effect("auto-hides TimelineMinimap when fewer than 3 messages exist", () =>
    Effect.gen(function*() {
      const play = yield* HtmlPlay.make(TimelineMinimap, {
        markers: [
          { id: "m1", messageId: "msg-1", kind: "user", label: "Hello" },
          { id: "m2", messageId: "msg-2", kind: "assistant", label: "Hi there" }
        ],
        activeMessageId: "msg-2"
      })
      yield* play.expect(Locator.testId("timeline-minimap")).toHaveAttribute("data-auto-hidden", "true")
    }).pipe(Effect.provide(TestHost.layer()))
  )

  it.effect("declutters OAComposer inside row and moves Environment, Handoff & Permissions to quiet sub-bar + model popover footer", () =>
    Effect.gen(function*() {
      const play = yield* HtmlPlay.make(OAComposer, {
        sessionId: "sess_composer_declutter",
        model: "google/gemini-4-neon",
        effort: "medium",
        environmentLabel: "OpenAgents Fullstack",
        branchLabel: "main",
        allowTargetHandoff: true,
        executionTarget: "cloud",
        desktopHosts: [{ id: "host_mac", label: "Mac Studio", online: true }],
        envTestId: "environment-picker-btn"
      })
      yield* TestClock.adjust("20 millis")

      // Sub-bar exists below the composer card and hosts Environment, Target Handoff & Permissions
      yield* play.expect(Locator.testId("oa-composer-subbar")).toExist()
      yield* play.expect(Locator.testId("environment-picker-btn")).toExist()
      yield* play.expect(Locator.testId("oa-handoff-target-trigger")).toExist()
      yield* play.expect(Locator.testId("oa-permissions-trigger")).toExist()
      yield* play.expect(Locator.testId("oa-model-picker-trigger")).toExist()
      yield* play.expect(Locator.testId("oa-attach-image-btn")).toExist()

      const subbarNode = play.root.get(Locator.testId("oa-composer-subbar"))
      expect(hasDescendantTestId(subbarNode, "environment-picker-btn")).toBe(true)
      expect(hasDescendantTestId(subbarNode, "oa-handoff-target-trigger")).toBe(true)
      expect(hasDescendantTestId(subbarNode, "oa-permissions-trigger")).toBe(true)

      // Model/Effort popover includes tucked Permissions quick selector in footer
      yield* play.click(Locator.testId("oa-model-picker-trigger"))
      yield* TestClock.adjust("20 millis")
      yield* play.expect(Locator.testId("oa-model-popover-permissions")).toExist()
      yield* play.click(Locator.testId("oa-model-popover-perm-plan"))
      yield* TestClock.adjust("20 millis")
      yield* play.expect(Locator.testId("oa-permissions-trigger")).toHaveText("Plan mode")
    }).pipe(Effect.provide(TestHost.layer()))
  )

  it.effect("renders floating ThreadDetailsCard, dispatches handoff, shifts below FindBar, and auto-hides on Right Panel or Zen mode", () => {
    const handoffCalls: Array<{
      readonly sessionId: string
      readonly target: "cloud" | "desktop"
      readonly desktopHostId?: string | undefined
    }> = []

    return Effect.gen(function*() {
      window.localStorage.clear()

      const play = yield* HtmlPlay.make(App, {
        route: AppRoute.Conversation({ params: { id: "sess_active_1" } })
      })
      yield* TestClock.adjust("80 millis")

      // Visible by default on active thread when Right Panel is closed
      yield* play.expect(Locator.testId("thread-details-card")).toExist()
      yield* play.expect(Locator.testId("thread-details-target-btn")).toHaveText("Cloud Sandbox")
      yield* play.expect(Locator.testId("thread-details-commit-pr-btn")).toExist()
      yield* play.expect(Locator.testId("thread-details-changes-btn")).toExist()
      yield* play.expect(Locator.testId("thread-details-files-btn")).toExist()
      yield* play.expect(Locator.testId("thread-details-terminal-btn")).toExist()
      yield* play.expect(Locator.testId("thread-details-preview-btn")).toExist()

      // Clicking execution target opens inline handoff switcher and triggers HandoffTargetCommand
      yield* play.click(Locator.testId("thread-details-target-btn"))
      yield* TestClock.adjust("20 millis")
      yield* play.expect(Locator.testId("thread-details-handoff-menu")).toExist()
      yield* play.click(Locator.testId("thread-details-handoff-desktop-host_mac_studio"))
      yield* TestClock.adjust("20 millis")
      expect(handoffCalls).toEqual([
        {
          sessionId: "sess_active_1",
          target: "desktop",
          desktopHostId: "host_mac_studio"
        }
      ])

      // Opening FindBar shifts details card down cleanly (top-14)
      yield* play.press("f", { meta: true })
      yield* TestClock.adjust("20 millis")
      const shiftedClass = attrOf(play.root.get(Locator.testId("thread-details-card")), "class") ?? ""
      expect(shiftedClass).toContain("top-14")
      yield* play.click(Locator.testId("thread-find-close"))
      yield* TestClock.adjust("20 millis")

      // Header icon button toggles details card off and back on when extended UI is enabled
      if (ENABLE_WEB_EXTENDED_WORKSPACE_UI) {
        yield* play.click(Locator.testId("toggle-thread-details-btn"))
        yield* TestClock.adjust("20 millis")
        yield* play.expect(Locator.testId("thread-details-card")).toBeAbsent()
        yield* play.click(Locator.testId("toggle-thread-details-btn"))
        yield* TestClock.adjust("20 millis")
        yield* play.expect(Locator.testId("thread-details-card")).toExist()
      } else {
        yield* play.expect(Locator.testId("toggle-thread-details-btn")).toBeAbsent()
      }

      // Clicking Commit, push & PR opens Right Panel -> automatically hides ThreadDetailsCard
      yield* play.click(Locator.testId("thread-details-commit-pr-btn"))
      yield* TestClock.adjust("30 millis")
      yield* play.expect(Locator.testId("inspector-pane")).toExist()
      yield* play.expect(Locator.testId("thread-details-card")).toBeAbsent()

      // Closing Right Panel restores ThreadDetailsCard; entering Zen mode hides it
      if (ENABLE_WEB_EXTENDED_WORKSPACE_UI) {
        yield* play.click(Locator.testId("toggle-inspector-btn"))
        yield* TestClock.adjust("20 millis")
        yield* play.expect(Locator.testId("thread-details-card")).toExist()
      }

      yield* play.press("z", { meta: true, shift: true })
      yield* TestClock.adjust("20 millis")
      yield* play.expect(Locator.testId("thread-details-card")).toBeAbsent()

      // Command Palette includes keyboard hint footer
      yield* play.press("z", { meta: true, shift: true })
      yield* TestClock.adjust("20 millis")
      yield* play.press("k", { meta: true })
      yield* TestClock.adjust("20 millis")
      yield* play.expect(Locator.testId("command-palette-footer")).toExist()
      const footerText = textOf(play.root.get(Locator.testId("command-palette-footer")))
      expect(footerText).toContain("Navigate")
      expect(footerText).toContain("Select")
      expect(footerText).toContain("Close")
    }).pipe(
      Effect.provide(
        makePolishAppLayer({
          onHandoff: (args) => {
            handoffCalls.push(args)
          }
        })
      )
    )
  })

  it("formats normal vs abnormal turn endings cleanly", () => {
    expect(formatAbnormalEndingLabel("end_turn")).toBeNull()
    expect(formatAbnormalEndingLabel("finished")).toBeNull()
    expect(formatAbnormalEndingLabel("stop")).toBeNull()
    expect(formatAbnormalEndingLabel("max_tokens")).toBe("Reached token limit")
    expect(formatAbnormalEndingLabel("cancelled")).toBe("Cancelled")
    expect(formatAbnormalEndingLabel("error")).toBe("Ended with error")

    expect(
      formatTurnInfoText({
        modelLabel: "gemini-4-neon",
        ending: "finished"
      })
    ).toBe("gemini-4-neon")
    expect(
      formatTurnInfoText({
        modelLabel: "gemini-4-neon",
        ending: "done"
      })
    ).toBe("gemini-4-neon")
    expect(
      formatTurnInfoText({
        modelLabel: "gemini-4-neon",
        ending: "end_turn"
      })
    ).toBe("gemini-4-neon · end_turn")
  })

  it.effect("renders ThreadDetailsCard standalone cleanly when closed vs open and monochrome Switch", () =>
    Effect.gen(function*() {
      const closedPlay = yield* HtmlPlay.make(ThreadDetailsCard, {
        open: false,
        executionTarget: "cloud",
        targetLabel: "Cloud Sandbox",
        workspaceLabel: "OpenAgents"
      })
      yield* closedPlay.expect(Locator.testId("thread-details-card")).toBeAbsent()

      const { Html } = yield* Effect.promise(() => import("effect/ui/html"))
      const { Schema } = yield* Effect.promise(() => import("effect"))
      const SwitchHost = Html.component({
        name: "SwitchHost",
        model: Schema.Boolean,
        message: Schema.Boolean
      }).make({
        init: () => true,
        update: ($, checked) => $.set(checked),
        view: (h, checked) =>
          Switch(h, {
            checked,
            label: "Auto settle",
            testId: "mono-switch",
            onCheckedChange: (next) => next
          })
      })
      const swPlay = yield* HtmlPlay.make(SwitchHost, {})
      yield* swPlay.expect(Locator.testId("mono-switch")).toHaveAttribute("data-tone", "monochrome")
    }).pipe(Effect.provide(TestHost.layer()))
  )
})
