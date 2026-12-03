// @vitest-environment happy-dom
import { Router } from "effect/ui"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer, Stream } from "effect"
import { TestClock } from "effect/testing"
import { App } from "../client/App.ts"
import { SessionCommandsNoop } from "../client/commands/SessionCommands.ts"
import { InspectorPane } from "../client/components/InspectorPane.ts"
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
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import { ENABLE_WEB_EXTENDED_WORKSPACE_UI } from "@openagentsinc/shared/workspace-flags.ts"
import type { SessionSnapshot } from "@openagentsinc/shared/wire.ts"
import {
  ThreadActivityAnnouncer,
  ThreadFindBar,
  TimelineMinimap
} from "@openagentsinc/ui/ai"
import { UndoToast } from "@openagentsinc/ui/primitives"
import {
  KeybindingsEditor,
  RightPanelTabs
} from "@openagentsinc/ui/workbench"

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

const makeInspectorLayer = () =>
  Layer.mergeAll(
    TestHost.layer(),
    WorkspaceDiffQuery.toLayer(() =>
      Effect.succeed({
        cwd: "/workspace/sess_ergo_34",
        isGitRepo: true,
        branch: "feat/ergo",
        clean: true,
        files: [],
        rawDiff: ""
      })
    ),
    WorkspaceTreeQuery.toLayer(() =>
      Effect.succeed({
        cwd: "/workspace/sess_ergo_34",
        dir: "",
        entries: [
          { name: "alpha.ts", path: "alpha.ts", kind: "file" as const, size: 42 },
          { name: "beta.ts", path: "beta.ts", kind: "file" as const, size: 64 }
        ]
      })
    ),
    WorkspaceFileQuery.toLayer(({ path }) =>
      Effect.succeed({
        path,
        language: "typescript",
        bytes: 42,
        truncated: false,
        content: `export const file = "${path}"\n`
      })
    )
  )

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
    BriefingsQueriesSsr,
    SovereignIdentityQueriesSsr,
    MobilePushQueriesSsr,
    SourceControlQueriesSsr,
    PublicProjectQueriesSsr,
    PlatformCapabilitiesQuery.layerWeb
  )

describe("Issue #34 Workspace Ergonomics Play UI Suite", () => {
  it.effect("hosts multi-tab RightPanel with multiple file tabs, close + reopen, maximize, PR & SideChat tabs", () =>
    Effect.gen(function*() {
      window.localStorage.clear()
      const play = yield* HtmlPlay.make(InspectorPane, {
        sessionId: "sess_ergo_34",
        activeTab: "files",
        snapshot: sampleSnapshot,
        canEdit: true
      })

      yield* TestClock.adjust("50 millis")
      yield* play.expect(Locator.testId("right-panel-tabs")).toExist()
      yield* play.expect(Locator.testId("ws-entry-alpha.ts")).toExist()

      // Open two distinct file tabs via Files explorer
      yield* play.click(Locator.testId("ws-entry-alpha.ts"))
      yield* TestClock.adjust("50 millis")
      yield* play.expect(Locator.testId("right-panel-tab-file:alpha.ts")).toExist()

      yield* play.click(Locator.testId("files-back-btn"))
      yield* TestClock.adjust("50 millis")
      yield* play.click(Locator.testId("ws-entry-beta.ts"))
      yield* TestClock.adjust("50 millis")
      yield* play.expect(Locator.testId("right-panel-tab-file:beta.ts")).toExist()

      // Close beta.ts tab and reopen it via Reopen Closed Tab button
      yield* play.click(Locator.testId("right-panel-tab-close-file:beta.ts"))
      yield* TestClock.adjust("20 millis")
      yield* play.expect(Locator.testId("right-panel-tab-file:beta.ts")).toBeAbsent()
      yield* play.expect(Locator.testId("right-panel-reopen-tab")).toExist()

      yield* play.click(Locator.testId("right-panel-reopen-tab"))
      yield* TestClock.adjust("20 millis")
      yield* play.expect(Locator.testId("right-panel-tab-file:beta.ts")).toExist()

      // Add Pull Request and Side Chat tabs via `+` add-tab menu
      yield* play.click(Locator.testId("right-panel-add-tab-btn"))
      yield* play.click(Locator.testId("right-panel-add-pull-request"))
      yield* TestClock.adjust("20 millis")
      yield* play.expect(Locator.testId("inspector-pr-empty")).toExist()

      yield* play.click(Locator.testId("right-panel-add-tab-btn"))
      yield* play.click(Locator.testId("right-panel-add-side-chat"))
      yield* TestClock.adjust("20 millis")
      yield* play.expect(Locator.testId("side-chat-pane")).toExist()

      // Toggle maximize
      yield* play.click(Locator.testId("right-panel-maximize-btn"))
      yield* play.expect(Locator.testId("inspector-pane")).toHaveAttribute("data-maximized", "true")
    }).pipe(Effect.provide(makeInspectorLayer()))
  )

  it.effect("renders ThreadFindBar, TimelineMinimap, UndoToast, KeybindingsEditor, and ThreadActivityAnnouncer cleanly", () =>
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

      const minimapPlay = yield* HtmlPlay.make(TimelineMinimap, {
        markers: [
          { id: "m1", messageId: "msg-1", kind: "user", label: "Check parser" },
          { id: "m2", messageId: "msg-2", kind: "assistant", label: "Found edge case", hasFindMatch: true },
          { id: "m3", messageId: "msg-3", kind: "error", label: "Failed test" }
        ],
        activeMessageId: "msg-2"
      })
      yield* minimapPlay.expect(Locator.testId("minimap-marker-msg-1")).toExist()
      yield* minimapPlay.expect(Locator.testId("minimap-marker-msg-2")).toExist()
      yield* minimapPlay.expect(Locator.testId("minimap-marker-msg-3")).toExist()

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

      const kbPlay = yield* HtmlPlay.make(KeybindingsEditor, {
        overrides: [{ command: "commandPalette.toggle", key: "mod+shift+p" }]
      })
      yield* kbPlay.expect(Locator.testId("keybindings-editor")).toExist()
      yield* kbPlay.expect(Locator.testId("keybinding-row-commandPalette.toggle")).toExist()
      yield* kbPlay.expect(Locator.testId("keybinding-reset-commandPalette.toggle")).toExist()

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

      // Sidebar lifecycle filter (extended UI), Transcript Fork button & Minimap exist
      if (ENABLE_WEB_EXTENDED_WORKSPACE_UI) {
        yield* play.expect(Locator.testId("sidebar-lifecycle-filter")).toExist()
      } else {
        yield* play.expect(Locator.testId("sidebar-lifecycle-filter")).toBeAbsent()
      }
      yield* play.expect(Locator.testId("message-fork-msg-2")).toExist()
      yield* play.expect(Locator.testId("timeline-minimap")).toExist()
      yield* play.expect(Locator.testId("thread-activity-announcer")).toExist()

      // Open Command Palette -> Find in Thread
      yield* play.press("k", { meta: true })
      yield* TestClock.adjust("20 millis")
      yield* play.click(Locator.testId("palette-item-find-in-thread"))
      yield* TestClock.adjust("20 millis")
      yield* play.expect(Locator.testId("thread-find-bar")).toExist()
      yield* play.type(Locator.testId("thread-find-input"), "Neon")
      yield* TestClock.adjust("20 millis")
      yield* play.expect(Locator.testId("thread-find-count")).toHaveText("1 of 2")
      yield* play.click(Locator.testId("thread-find-close"))
      yield* TestClock.adjust("20 millis")

      // Open Side Chat via Command Palette without leaving main thread (extended UI)
      if (ENABLE_WEB_EXTENDED_WORKSPACE_UI) {
        yield* play.press("k", { meta: true })
        yield* TestClock.adjust("20 millis")
        yield* play.click(Locator.testId("palette-item-open-side-chat"))
        yield* TestClock.adjust("50 millis")
        yield* play.expect(Locator.testId("inspector-pane")).toExist()
        yield* play.expect(Locator.testId("side-chat-pane")).toExist()
      }

      // Toggle Zen Mode collapses sidebar & right panel
      yield* play.press("k", { meta: true })
      yield* TestClock.adjust("20 millis")
      yield* play.click(Locator.testId("palette-item-toggle-zen-mode"))
      yield* TestClock.adjust("20 millis")
      yield* play.expect(Locator.testId("workspace-sidebar")).toBeAbsent()
      yield* play.expect(Locator.testId("inspector-pane")).toBeAbsent()

      // Exit Zen mode via mod+shift+z document shortcut
      yield* play.press("z", { meta: true, shift: true })
      yield* TestClock.adjust("20 millis")
      yield* play.expect(Locator.testId("workspace-sidebar")).toExist()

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

      // Archive thread shows 5-second Undo toast, which auto-expires after 5s
      yield* play.click(Locator.testId("sidebar-archive-sess_ergo_34"))
      yield* TestClock.adjust("50 millis")
      yield* play.expect(Locator.testId("thread-undo-toast")).toExist()
      yield* TestClock.adjust("5100 millis")
      yield* play.expect(Locator.testId("thread-undo-toast")).toBeAbsent()

      // /btw slash command opens Side Chat tab when extended UI is enabled
      if (ENABLE_WEB_EXTENDED_WORKSPACE_UI) {
        yield* play.type(Locator.testId("composer-input"), "/btw What does token parser line 42 check?")
        yield* play.keydown(Locator.testId("composer-input"), "Enter")
        yield* TestClock.adjust("50 millis")
        yield* play.expect(Locator.testId("inspector-pane")).toExist()
        yield* play.expect(Locator.testId("side-chat-pane")).toExist()
      }
    }).pipe(Effect.provide(makeAppLayer()))
  )

  it.effect("renders /settings/keybindings route with KeybindingsEditor", () =>
    Effect.gen(function*() {
      window.localStorage.clear()
      const play = yield* HtmlPlay.make(App, {
        route: AppRoute.SettingsKeybindings({})
      })
      yield* TestClock.adjust("80 millis")
      if (ENABLE_WEB_EXTENDED_WORKSPACE_UI) {
        yield* play.expect(Locator.testId("settings-keybindings-editor")).toExist()
        yield* play.expect(Locator.testId("keybinding-row-workspace.focusNext")).toExist()
      } else {
        yield* play.expect(Locator.testId("settings-keybindings-editor")).toBeAbsent()
      }
    }).pipe(Effect.provide(makeAppLayer("/settings/keybindings")))
  )

  it.effect("RightPanelTabs separates scrollable tab strip from pinned right action cluster and preserves legacy tab testIds", () =>
    Effect.gen(function*() {
      const play = yield* HtmlPlay.make(RightPanelTabs, {
        tabs: [
          { id: "diff", kind: "diff", title: "Diff" },
          { id: "files", kind: "files", title: "Files" },
          { id: "terminal", kind: "terminal", title: "Terminal" },
          { id: "preview", kind: "preview", title: "Preview" },
          { id: "activity", kind: "activity", title: "Activity" },
          { id: "side-chat:s1", kind: "side-chat", title: "Side chat" }
        ],
        activeTabId: "preview",
        canReopenClosed: false,
        maximized: false
      })
      yield* TestClock.adjust("20 millis")

      const strip = play.root.get(Locator.testId("right-panel-tabs-strip"))
      const actions = play.root.get(Locator.testId("right-panel-tabs-actions"))
      const stripClass = strip.attrs?.["class"] ?? ""
      const actionsClass = actions.attrs?.["class"] ?? ""

      assert.include(stripClass, "min-w-0")
      assert.include(stripClass, "flex-1")
      assert.include(stripClass, "overflow-x-auto")
      assert.include(stripClass, "no-scrollbar")
      assert.include(actionsClass, "shrink-0")
      assert.include(actionsClass, "border-l")

      // All legacy tab data-testids preserved
      yield* play.expect(Locator.testId("tab-diffs")).toExist()
      yield* play.expect(Locator.testId("tab-files")).toExist()
      yield* play.expect(Locator.testId("tab-terminal")).toExist()
      yield* play.expect(Locator.testId("tab-preview")).toExist()
      yield* play.expect(Locator.testId("tab-activity")).toExist()
      yield* play.expect(Locator.testId("tab-side-chat")).toExist()

      // Action cluster controls pinned independently
      yield* play.expect(Locator.testId("right-panel-add-tab-btn")).toExist()
      yield* play.expect(Locator.testId("right-panel-maximize-btn")).toExist()
      yield* play.expect(Locator.testId("right-panel-close-btn")).toExist()
    }).pipe(Effect.provide(TestHost.layer()))
  )
})
