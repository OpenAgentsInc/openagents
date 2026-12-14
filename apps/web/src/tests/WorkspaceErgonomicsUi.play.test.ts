// @vitest-environment happy-dom
import { Router } from "effect/ui"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, it } from "@effect/vitest"
import { Effect, Layer, Stream } from "effect"
import { TestClock } from "effect/testing"
import { App } from "../client/App.ts"
import { SessionCommandsNoop } from "../client/commands/SessionCommands.ts"
import { DesktopQueriesWeb } from "../client/queries/DesktopQueries.ts"
import { DiagnosticsQueriesSsr } from "../client/queries/DiagnosticsQueries.ts"
import { MobilePushQueriesSsr } from "../client/queries/MobilePushQueries.ts"
import { ProviderAccountQueriesSsr } from "../client/queries/ProviderAccountQueries.ts"
import { BrowserSessionQueriesSsr } from "../client/queries/BrowserSessionQueries.ts"
import { ConsumerAppsQueriesSsr } from "../client/queries/ConsumerAppQueries.ts"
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
  NetworkUsageQuery,
  UsageSummaryQuery
} from "../client/queries/WorkspaceQueries.ts"
import { WorkspaceDiffQuery, WorkspaceFileQuery, WorkspaceTreeQuery } from "../client/queries/WorkspaceFileQueries.ts"
import { PlatformCapabilitiesQuery } from "../client/services/PlatformCapabilities.ts"
import { AppMessage } from "../client/slices/AppTypes.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import { ENABLE_WEB_EXTENDED_WORKSPACE_UI } from "@openagentsinc/shared/workspace-flags.ts"
import type { SessionSnapshot } from "@openagentsinc/shared/wire.ts"
import {
  ThreadActivityAnnouncer,
  ThreadFindBar
} from "@openagentsinc/ui/ai"
import { UndoToast } from "@openagentsinc/ui/primitives"

const sampleSnapshot: SessionSnapshot = {
  sessionId: "sess_ergo_34",
  seq: 4,
  status: "ready",
  activeTurn: 2,
  title: "Ergonomics Test Thread",
  cwd: "/workspace/sess_ergo_34",
  model: "google/gemini-4-neon",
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
      text: "Found a Neon token parser edge case on line 42.",
      tools: [
        {
          id: "tool-1",
          kind: "command",
          command: "pnpm test",
          path: "",
          found: true,
          exit: 0,
          timedOut: false,
          output: "ok"
        }
      ],
      activity: [],
      ending: "finished",
      streaming: false
    }
  ],
  pendingPermit: null,
  todos: [],
  stats: null,
  lastError: null,
  workerPid: null
}

const makeAppLayer = (url = "/chat/sess_ergo_34") =>
  Layer.mergeAll(
    Router.memory({ routes: AppRoute, url }),
    TestHost.layer(),
    SessionCommandsNoop,
    SessionStream.toLayer(() => Stream.succeed(sampleSnapshot)),
    ConversationsStreamQuery.toLayer(() =>
      Stream.succeed({
        conversations: [
          {
            id: "sess_ergo_34",
            account: "acct_chris",
            revision: 1,
            title: "Ergonomics Test Thread",
            sourceDevice: "web",
            workspace: "/workspace/sess_ergo_34",
            pinned: false,
            archived: false,
            unread: true,
            lastEventId: 4,
            createdAtMs: 1_700_000_000_000,
            updatedAtMs: 1_700_000_001_000
          }
        ],
        confirmed: true
      })
    ),
    AuthStatusQuery.layerSsr,
    HealthQuery.layerSsr,
    EnvironmentsQuery.layerSsr,
    TeamsQuery.layerSsr,
    TeamDetailsQuery.layerSsr,
    ProjectsQuery.layerSsr,
    ProjectWorkspaceQuery.layerSsr,
    ProjectMcpStateQuery.layerSsr,
    ProjectWorkflowsQuery.layerSsr,
    AccountBalancesQuery.layerSsr,
    UsageSummaryQuery.layerSsr,
    NetworkUsageQuery.layerSsr,
    IntrospectQuery.layerSsr,
    DesktopHostsQuery.layerSsr,
    WorkspaceDiffQuery.toLayer(() =>
      Effect.succeed({
        cwd: "/workspace/sess_ergo_34",
        isGitRepo: true,
        branch: "main",
        clean: true,
        files: [],
        rawDiff: ""
      })
    ),
    WorkspaceTreeQuery.toLayer(() =>
      Effect.succeed({ cwd: "/workspace/sess_ergo_34", dir: "", entries: [] })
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
    MobilePushQueriesSsr,
    SourceControlQueriesSsr,
    PublicProjectQueriesSsr,
    PlatformCapabilitiesQuery.layerWeb
  )

describe("Issue #34 Workspace Ergonomics Play UI Suite", () => {
  it.effect("renders ThreadFindBar, UndoToast, and ThreadActivityAnnouncer cleanly", () =>
    Effect.gen(function*() {
      const findPlay = yield* HtmlPlay.make(ThreadFindBar, {
        open: true,
        query: "Neon",
        caseSensitive: false,
        matchCount: 3,
        activeMatchIndex: 1
      })
      yield* findPlay.expect(Locator.testId("thread-find-bar")).toExist()
      yield* findPlay.expect(Locator.testId("thread-find-count")).toHaveText("2 of 3")

      const toastPlay = yield* HtmlPlay.make(UndoToast, {
        toast: {
          id: "undo-1",
          conversationId: "c1",
          title: "Fix auth",
          action: "archive",
          label: 'Archived "Fix auth"',
          createdAtMs: 1000,
          expiresAtMs: 6000
        }
      })
      yield* toastPlay.expect(Locator.testId("thread-undo-toast")).toExist()
      yield* toastPlay.expect(Locator.testId("thread-undo-btn")).toExist()

      const srPlay = yield* HtmlPlay.make(ThreadActivityAnnouncer, {
        politeText: "Thread settled.",
        assertiveText: "Approval required."
      })
      yield* srPlay.expect(Locator.testId("thread-announcer-polite")).toHaveText("Thread settled.")
      yield* srPlay.expect(Locator.testId("thread-announcer-assertive")).toHaveText("Approval required.")
    }).pipe(Effect.provide(TestHost.layer()))
  )

  it.effect("wires Find-in-Thread, Zen mode, Fork button, Undo toast 5s auto-expiry, and Side Chat inside App", () =>
    Effect.gen(function*() {
      window.localStorage.clear()
      const play = yield* HtmlPlay.make(App, {
        route: AppRoute.Conversation({ params: { id: "sess_ergo_34" } })
      })
      yield* TestClock.adjust("80 millis")

      // Sidebar lifecycle filter (extended UI), Transcript Fork button exist
      if (ENABLE_WEB_EXTENDED_WORKSPACE_UI) {
        yield* play.expect(Locator.testId("sidebar-filter-active")).toExist()
      } else {
        yield* play.expect(Locator.testId("sidebar-filter-active")).toBeAbsent()
      }
      yield* play.expect(Locator.testId("message-fork-msg-2")).toExist()
      yield* play.expect(Locator.testId("timeline-minimap")).toBeAbsent()
      yield* play.expect(Locator.testId("thread-activity-announcer")).toExist()

      // Cmd+K opens the CommandDialog palette (#14674) and toggles closed cleanly
      yield* play.press("k", { meta: true })
      yield* TestClock.adjust("20 millis")
      yield* play.expect(Locator.testId("command-palette")).toExist()
      yield* play.press("k", { meta: true })
      yield* TestClock.adjust("20 millis")
      yield* play.expect(Locator.testId("command-palette")).toBeAbsent()

      // Find in Thread via mod+f
      yield* play.press("f", { meta: true })
      yield* TestClock.adjust("20 millis")
      yield* play.expect(Locator.testId("thread-find-bar")).toExist()
      yield* play.type(Locator.testId("thread-find-input"), "Neon")
      yield* TestClock.adjust("20 millis")
      yield* play.expect(Locator.testId("thread-find-count")).toHaveText("1 of 2")
      yield* play.click(Locator.testId("thread-find-close"))
      yield* TestClock.adjust("20 millis")

      // Cmd+Shift+Z (macOS Redo) must NOT silently trap the user in Zen mode
      yield* play.press("z", { meta: true, shift: true })
      yield* play.expectIgnored()
      yield* TestClock.adjust("20 millis")
      yield* play.expect(Locator.attr("data-sidebar-open", "true")).toExist()

      // Toggle Zen Mode via mod+alt+z collapses sidebar
      yield* play.press("z", { meta: true, alt: true })
      yield* TestClock.adjust("20 millis")
      yield* play.expect(Locator.attr("data-sidebar-open", "false")).toExist()

      // Exit Zen mode via mod+alt+z document shortcut
      yield* play.press("z", { meta: true, alt: true })
      yield* TestClock.adjust("20 millis")
      yield* play.expect(Locator.attr("data-sidebar-open", "true")).toExist()

      // Cycle workspace focus landmarks via F6 / Shift+F6
      yield* play.press("F6")
      yield* TestClock.adjust("10 millis")
      yield* play.press("F6", { shift: true })
      yield* TestClock.adjust("10 millis")

      // Open Find-in-Thread directly via mod+f keybinding
      yield* play.press("f", { meta: true })
      yield* TestClock.adjust("20 millis")
      yield* play.expect(Locator.testId("thread-find-bar")).toExist()
      yield* play.click(Locator.testId("thread-find-close"))
      yield* TestClock.adjust("20 millis")

      // Undoable thread action shows 5-second Undo toast, which auto-expires after 5s
      yield* play.expect(Locator.testId("sidebar-row-settle-sess_ergo_34")).toExist()
      play.root.send(
        AppMessage.ShownUndoToast({
          toast: {
            id: "undo-sess_ergo_34",
            conversationId: "sess_ergo_34",
            title: "Ergonomics Test Session",
            action: "archive",
            label: 'Archived "Ergonomics Test Session"',
            previousArchived: false,
            createdAtMs: 1_700_000_000_000,
            expiresAtMs: 1_700_000_005_000
          }
        })
      )
      yield* TestClock.adjust("50 millis")
      yield* play.expect(Locator.testId("thread-undo-toast")).toExist()
      yield* TestClock.adjust("5100 millis")
      yield* play.expect(Locator.testId("thread-undo-toast")).toBeAbsent()

      // WebBtwDialog was removed in UI simplification (#14570)
      yield* play.expect(Locator.testId("web-btw-dialog")).toBeAbsent()
    }).pipe(Effect.provide(makeAppLayer()))
  )

  it.effect("renders standalone SettingsPage on /settings/keybindings without legacy KeybindingsEditor", () =>
    Effect.gen(function*() {
      window.localStorage.clear()
      const play = yield* HtmlPlay.make(App, {
        route: AppRoute.SettingsKeybindings({})
      })
      yield* TestClock.adjust("80 millis")
      yield* play.expect(Locator.testId("settings-keybindings-editor")).toBeAbsent()
      yield* play.expect(Locator.testId("settings-page")).toExist()
      yield* play.expect(Locator.testId("not-found")).toBeAbsent()
    }).pipe(Effect.provide(makeAppLayer("/settings/keybindings")))
  )
})
