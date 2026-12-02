// @vitest-environment happy-dom
import { Router } from "effect/ui"
import { HtmlLocator, HtmlPlay, ssr } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Exit, Layer, PubSub, Stream } from "effect"
import { TestClock } from "effect/testing"
import { App } from "../client/App.ts"
import { formatSessionMeta } from "../client/components/Sidebar.ts"
import {
  CreateConversationAck,
  CreateConversationCommand,
  SessionCommandsNoop
} from "../client/commands/SessionCommands.ts"
import {
  foldConvexSnapshotToSessionSnapshot,
  SessionStream
} from "../client/queries/SessionStream.ts"
import { DesktopQueriesWeb } from "../client/queries/DesktopQueries.ts"
import { MobilePushQueriesSsr } from "../client/queries/MobilePushQueries.ts"
import { ProviderAccountQueriesSsr } from "../client/queries/ProviderAccountQueries.ts"
import { BriefingsQueriesSsr } from "../client/queries/BriefingQueries.ts"
import { BrowserSessionQueriesSsr } from "../client/queries/BrowserSessionQueries.ts"
import { ConsumerAppsQueriesSsr } from "../client/queries/ConsumerAppQueries.ts"
import { SovereignIdentityQueriesSsr } from "../client/queries/SovereignIdentityQueries.ts"
import { RuntimeQueriesSsr } from "../client/queries/RuntimeQueries.ts"
import { SourceControlQueriesSsr } from "../client/queries/SourceControlQueries.ts"
import { PublicProjectQueriesSsr } from "../client/queries/PublicProjectQueries.ts"
import { DiagnosticsQueriesSsr } from "../client/queries/DiagnosticsQueries.ts"
import { PlatformCapabilitiesQuery } from "../client/services/PlatformCapabilities.ts"
import {
  AccountBalancesQuery,
  AuthStatusQuery,
  ConversationsStreamQuery,
  DesktopHostsQuery,
  EnvironmentsQuery,
  HealthQuery,
  IntrospectQuery,
  ProjectsQuery,
  ProjectMcpStateQuery,
  ProjectWorkflowsQuery,
  ProjectWorkspaceQuery,
  TeamDetailsQuery,
  TeamsQuery,
  UsageSummaryQuery,
  WorkspaceDiffQuery,
  WorkspaceFileQuery,
  WorkspaceQueriesSsr,
  WorkspaceTreeQuery
} from "../client/queries/WorkspaceQueries.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { parseGitUnifiedDiff, WorkspaceService } from "../server/WorkspaceService.ts"
import {
  CC_EVENT_SCHEMA,
  foldCloudEventsToSnapshot
} from "@openagentsinc/shared/cloud-wire.ts"
import {
  isConversationRunning,
  isTurnActivityStale,
  TURN_STATE_FAILED,
  TURN_STATE_RUNNING
} from "@openagentsinc/shared/turn-recovery.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import type { SessionSnapshot } from "@openagentsinc/shared/wire.ts"
import { parseUnifiedDiffLines } from "@openagentsinc/ui/DiffView.ts"

const sampleSnapshot = (sessionId: string): SessionSnapshot => ({
  sessionId,
  seq: 3,
  status: "ready",
  activeTurn: 1,
  title: `Thread ${sessionId}`,
  cwd: "/workspace/openagents.com",
  model: "google/gemini-4-neon",
  messages: [
    {
      id: "msg-1",
      role: "user",
      turn: 1,
      thinking: "",
      text: "Inspect package.json",
      tools: [],
      ending: null,
      streaming: false
    },
    {
      id: "msg-2",
      role: "assistant",
      turn: 1,
      thinking: "Reading package.json",
      text: "Checked workspace package.",
      tools: [
        {
          id: "tool-1",
          kind: "command",
          command: "pnpm check",
          path: "",
          found: true,
          exit: 0,
          timedOut: false,
          output: "tsc --noEmit passed"
        }
      ],
      ending: "finished",
      streaming: false
    }
  ],
  pendingPermit: null,
  todos: [{ id: "t1", content: "Ship Phase 2 IDE panes", status: "completed" }],
  stats: { ttftMs: 180, decodeMs: 250, outputTokens: 50 },
  lastError: null,
  workerPid: null
})

describe("Phase 2 WorkspaceService & Diff Parsing", () => {
  it.effect("lists repo tree, reads package.json, and blocks path traversal escapes", () =>
    Effect.gen(function*() {
      const ws = yield* WorkspaceService
      const tree = yield* ws.listTree("")
      assert.isTrue(tree.entries.some((e) => e.name === "package.json" && e.kind === "file"))
      assert.isTrue(tree.entries.some((e) => e.name === "src" && e.kind === "dir"))
      assert.isFalse(tree.entries.some((e) => e.name === "node_modules"))

      const pkg = yield* ws.readFile("package.json")
      assert.strictEqual(pkg.language, "json")
      assert.include(pkg.content, "\"@openagentsinc/web\"")

      const escape = yield* Effect.exit(ws.readFile("../../etc/passwd"))
      assert.isTrue(Exit.isFailure(escape))
    }).pipe(Effect.provide(WorkspaceService.layerAt(process.cwd()))))

  it("parses unified git diffs into file hunks and line numbers", () => {
    const raw = [
      "diff --git a/src/app.ts b/src/app.ts",
      "index 1111111..2222222 100644",
      "--- a/src/app.ts",
      "+++ b/src/app.ts",
      "@@ -1,2 +1,3 @@",
      " const a = 1",
      "-const b = 2",
      "+const b = 3",
      "+const c = 4"
    ].join("\n")

    const files = parseGitUnifiedDiff(raw)
    assert.strictEqual(files.length, 1)
    assert.strictEqual(files[0]!.path, "src/app.ts")
    assert.strictEqual(files[0]!.additions, 2)
    assert.strictEqual(files[0]!.deletions, 1)

    const lines = parseUnifiedDiffLines(files[0]!.patch)
    const adds = lines.filter((l) => l.kind === "add")
    assert.strictEqual(adds.length, 2)
    assert.strictEqual(adds[0]!.newNum, 2)
    assert.strictEqual(adds[1]!.newNum, 3)
  })
})

describe("Phase 2 Web IDE UI (Sidebar, Inspector Panes, Command Palette, /c/:id SSR)", () => {
  it.effect("drives Sidebar conversations, 4-tab IDE Inspector (Diffs/Files/Terminal/Activity), and Command Palette", () =>
    Effect.gen(function*() {
      const samplePatch = [
        "diff --git a/src/styles/variables-semantic.css b/src/styles/variables-semantic.css",
        "--- a/src/styles/variables-semantic.css",
        "+++ b/src/styles/variables-semantic.css",
        "@@ -615,1 +615,1 @@",
        "-    --color-surface: #212121;",
        "+    --color-surface: #000000;"
      ].join("\n")

      let eagerCreateCalls = 0
      const testLayer = Layer.mergeAll(
        Router.memory({ routes: AppRoute, url: "/chat" }),
        TestHost.layer(),
        SessionCommandsNoop,
        CreateConversationCommand.toLayer(() => {
          eagerCreateCalls += 1
          return Effect.succeed(
            CreateConversationAck.Created({ id: "cnv_new_phase2", title: "Phase 2 Thread" })
          )
        }),
        SessionStream.toLayer(({ sessionId }) => Stream.succeed(sampleSnapshot(sessionId))),
        ConversationsStreamQuery.toLayer(() =>
          Stream.succeed({
            conversations: [
              {
                id: "demo",
                account: "acct_chris",
                revision: 1,
                title: "Main Thread",
                sourceDevice: "web",
                workspace: "/workspace/openagents.com",
                pinned: true,
                archived: false,
                lastEventId: 3,
                createdAtMs: 1000,
                updatedAtMs: 2000
              },
              {
                id: "cnv_second",
                account: "acct_chris",
                revision: 1,
                title: "Refactor Sandboxes",
                sourceDevice: "desktop",
                workspace: "/workspace/openagents.com",
                pinned: false,
                archived: false,
                lastEventId: 1,
                createdAtMs: 900,
                updatedAtMs: 1500
              }
            ]
          })
        ),
        AuthStatusQuery.layerSsr,
        AccountBalancesQuery.layerSsr,
        UsageSummaryQuery.layerSsr,
        IntrospectQuery.layerSsr,
        DesktopHostsQuery.layerSsr,
        EnvironmentsQuery.layerSsr,
        TeamsQuery.layerSsr,
        TeamDetailsQuery.layerSsr,
        ProjectsQuery.layerSsr,
        ProjectWorkspaceQuery.layerSsr,
        ProjectMcpStateQuery.layerSsr,
        ProjectWorkflowsQuery.layerSsr,
        DiagnosticsQueriesSsr,
        RuntimeQueriesSsr,
        BrowserSessionQueriesSsr,
        ConsumerAppsQueriesSsr,
        BriefingsQueriesSsr,
        SovereignIdentityQueriesSsr,
        SourceControlQueriesSsr,
        PublicProjectQueriesSsr,
        HealthQuery.toLayer(() =>
          Effect.succeed({
            ok: true,
            controlPlaneOk: true,
            storageMode: "convex",
            backendMode: "remote_sandbox",
            workerLabel: "Cloud Sandbox Ready",
            activeSessions: 1,
            cachedRepos: ["OpenAgentsInc/openagents", "OpenAgentsInc/openagents.com"]
          })
        ),
        WorkspaceDiffQuery.toLayer(() =>
          Effect.succeed({
            cwd: "/workspace/openagents.com",
            isGitRepo: true,
            branch: "main",
            clean: false,
            files: [
              {
                path: "src/styles/variables-semantic.css",
                status: "modified",
                additions: 1,
                deletions: 1,
                patch: samplePatch
              }
            ],
            rawDiff: samplePatch
          })
        ),
        WorkspaceTreeQuery.toLayer(({ dir }) =>
          Effect.succeed({
            cwd: "/workspace/openagents.com",
            dir,
            entries: [
              { name: "src", path: "src", kind: "dir", size: 0 },
              { name: "README.md", path: "README.md", kind: "file", size: 2048 }
            ]
          })
        ),
        WorkspaceFileQuery.toLayer(({ path }) =>
          Effect.succeed({
            path,
            content: "# OpenAgents Web IDE\nInstitute Noir.",
            truncated: false,
            bytes: 36,
            language: "markdown"
          })
        ),
        DesktopQueriesWeb,
        MobilePushQueriesSsr,
        ProviderAccountQueriesSsr,
        PlatformCapabilitiesQuery.layerWeb
      )

      yield* Effect.gen(function*() {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
        yield* TestClock.adjust("50 millis")

        // 1. Sidebar renders pinned/recent threads, top-right palette trigger, no footer palette link, and Recent filter toggle
        yield* play.expect(Locator.testId("workspace-sidebar")).toExist()
        yield* play.expect(Locator.text("Main Thread")).toExist()
        yield* play.expect(Locator.text("Refactor Sandboxes")).toExist()
        yield* play.expect(Locator.testId("sidebar-new-chat")).toExist()
        yield* play.expect(Locator.testId("sidebar-palette-btn")).toExist()
        yield* play.expect(Locator.testId("sidebar-refresh")).toBeAbsent()
        yield* play.expect(Locator.testId("sidebar-filter-toggle")).toExist()
        yield* play.expect(Locator.text("Command Palette")).toBeAbsent()
        yield* play.expect(Locator.testId("sidebar-search")).toBeAbsent()

        // 1b. Clicking Recent filter icon toggles the session filter input and preserves toggle on zero matches
        yield* play.click(Locator.testId("sidebar-filter-toggle"))
        yield* TestClock.adjust("20 millis")
        yield* play.expect(Locator.testId("sidebar-search")).toExist()
        yield* play.type(Locator.testId("sidebar-search"), "Refactor")
        yield* TestClock.adjust("20 millis")
        yield* play.expect(Locator.text("Refactor Sandboxes")).toExist()
        yield* play.expect(Locator.text("Main Thread")).toBeAbsent()
        yield* play.type(Locator.testId("sidebar-search"), "nonexistent-thread")
        yield* TestClock.adjust("20 millis")
        yield* play.expect(Locator.text("No matching sessions")).toExist()
        yield* play.expect(Locator.testId("sidebar-filter-toggle")).toExist()
        yield* play.click(Locator.testId("sidebar-filter-toggle"))
        yield* TestClock.adjust("20 millis")
        yield* play.expect(Locator.testId("sidebar-search")).toBeAbsent()
        yield* play.expect(Locator.text("Main Thread")).toExist()

        // 2. Open Inspector Pane and verify Diffs tab
        yield* play.click(Locator.testId("toggle-inspector-btn"))
        yield* TestClock.adjust("50 millis")
        yield* play.expect(Locator.testId("inspector-pane")).toExist()
        yield* play.expect(Locator.text("src/styles/variables-semantic.css")).toExist()
        yield* play.expect(Locator.text("+    --color-surface: #000000;")).toExist()

        // 3. Switch to Files tab and open README.md
        yield* play.click(Locator.testId("tab-files"))
        yield* TestClock.adjust("50 millis")
        yield* play.expect(Locator.testId("ws-entry-README.md")).toExist()
        yield* play.click(Locator.testId("ws-entry-README.md"))
        yield* TestClock.adjust("50 millis")
        yield* play.expect(Locator.text("# OpenAgents Web IDE")).toExist()

        // 4. Switch to Terminal tab and verify live command log
        yield* play.click(Locator.testId("tab-terminal"))
        yield* TestClock.adjust("50 millis")
        yield* play.expect(Locator.text("tsc --noEmit passed")).toExist()

        // 5. Switch to Activity tab and verify tasks + telemetry
        yield* play.click(Locator.testId("tab-activity"))
        yield* TestClock.adjust("50 millis")
        yield* play.expect(Locator.text("Ship Phase 2 IDE panes")).toExist()
        yield* play.expect(Locator.text("180ms")).toExist()

        // 6. Open Command Palette from the top-right sidebar magnifying glass, and execute mode-plan
        yield* play.click(Locator.testId("sidebar-palette-btn"))
        yield* TestClock.adjust("30 millis")
        yield* play.expect(Locator.testId("command-palette")).toExist()
        yield* play.click(Locator.testId("palette-item-mode-plan"))
        yield* TestClock.adjust("30 millis")
        yield* play.expect(Locator.text("Plan mode")).toExist()

        // 7. Clicking New Session from Sidebar opens a fresh client-side draft UUID without saving an empty DB row
        yield* play.click(Locator.testId("sidebar-new-chat"))
        yield* TestClock.adjust("50 millis")
        assert.strictEqual(eagerCreateCalls, 0)
        yield* play.expect(Locator.testId("workspace-header-title")).toExist()
      }).pipe(Effect.provide(testLayer))
    }))

  it.effect("renders /chat/:id route via SSR and hydrates cleanly", () =>
    Effect.gen(function*() {
      const ssrLayer = Layer.mergeAll(
        Router.memory({ routes: AppRoute, url: "/chat/67ad4f55-da31-4286-a6aa-bdea5d14392f" }),
        TestHost.layer(),
        SessionStream.layerSsr,
        WorkspaceQueriesSsr,
        SessionCommandsNoop
      )
      const result = yield* ssr(App, Router.props(AppRoute)).pipe(
        Effect.provide(ssrLayer)
      )
      assert.isTrue(result.html.includes("workspace-sidebar"))
      assert.isTrue(result.html.includes("toggle-inspector-btn"))
      assert.include(result.adopted, "/App")
      assert.include(result.adopted, "/App/Sidebar[workspace-sidebar]")
    }))

  it.effect("defaults sidebar closed on mobile viewports and toggles drawer + backdrop cleanly", () =>
    Effect.gen(function*() {
      const prevInnerWidth = window.innerWidth
      Object.defineProperty(window, "innerWidth", { value: 390, configurable: true, writable: true })
      try {
        const mobileLayer = Layer.mergeAll(
          Router.memory({ routes: AppRoute, url: "/chat" }),
          TestHost.layer(),
          SessionCommandsNoop,
          SessionStream.layerSsr,
          WorkspaceQueriesSsr,
          ConversationsStreamQuery.toLayer(() =>
            Stream.succeed({
              conversations: [
                {
                  id: "cnv_mobile_1",
                  account: "acct_chris",
                  revision: 1,
                  title: "Mobile Session One",
                  sourceDevice: "web",
                  workspace: "/workspace/openagents.com",
                  pinned: false,
                  archived: false,
                  lastEventId: 1,
                  createdAtMs: 1000,
                  updatedAtMs: 2000
                }
              ]
            })
          )
        )

        yield* Effect.gen(function*() {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
          yield* TestClock.adjust("50 millis")

          // Sidebar auto-closes on mobile after hydration so chat takes full width
          yield* play.expect(Locator.testId("workspace-sidebar")).toBeAbsent()
          yield* play.expect(Locator.testId("mobile-toggle-sidebar-btn")).toExist()
          yield* play.expect(Locator.testId("workspace-header-title")).toExist()
          yield* play.expect(Locator.testId("header-new-chat-btn")).toExist()

          // Mobile header hides desktop-only toolbar clutter (usage pill, /btw, IDE inspector, details)
          yield* play.expect(Locator.testId("header-usage-pill")).toBeAbsent()
          yield* play.expect(Locator.testId("header-btw-btn")).toBeAbsent()
          yield* play.expect(Locator.testId("toggle-inspector-btn")).toBeAbsent()
          yield* play.expect(Locator.testId("toggle-thread-details-btn")).toBeAbsent()

          // Tapping header drawer toggle opens sidebar + backdrop
          yield* play.click(Locator.testId("mobile-toggle-sidebar-btn"))
          yield* TestClock.adjust("20 millis")
          yield* play.expect(Locator.testId("workspace-sidebar")).toExist()
          yield* play.expect(Locator.testId("mobile-sidebar-backdrop")).toExist()

          // Tapping a session auto-closes the mobile drawer
          yield* play.click(HtmlLocator.role("button", { name: "Mobile Session One" }))
          yield* TestClock.adjust("30 millis")
          yield* play.expect(Locator.testId("workspace-sidebar")).toBeAbsent()

          // Opening drawer and tapping backdrop closes it
          yield* play.click(Locator.testId("mobile-toggle-sidebar-btn"))
          yield* TestClock.adjust("20 millis")
          yield* play.expect(Locator.testId("workspace-sidebar")).toExist()
          yield* play.click(Locator.testId("mobile-sidebar-backdrop"))
          yield* TestClock.adjust("20 millis")
          yield* play.expect(Locator.testId("workspace-sidebar")).toBeAbsent()
        }).pipe(Effect.provide(mobileLayer))
      } finally {
        Object.defineProperty(window, "innerWidth", { value: prevInnerWidth, configurable: true, writable: true })
      }
    }))

  it.effect("shows blue running dot on non-selected working chats, keeps selected idle chats neutral, and replaces UUID subtitles with project/organization", () =>
    Effect.gen(function*() {
      const uuidA = "17636831-a56e-4ed6-94d8-6d2ac0510654"
      const uuidB = "8d6c702b-5661-4347-9fa0-f2a1b2c3d4e5"
      const now = Date.now()

      // Unit assertions for formatSessionMeta across project, org, UUID, and desktop workspaces
      const projectsById = new Map([["prj_oa", "OpenAgents"]])
      const teamsById = new Map([["team_gg", "Graphene Grotto"]])
      const baseConv = {
        id: uuidA,
        account: "acct_chris",
        revision: 1,
        title: "Investigate issues",
        sourceDevice: "web",
        workspace: `/workspace/${uuidA}`,
        pinned: false,
        archived: false,
        lastEventId: 1,
        createdAtMs: now - 3_600_000,
        updatedAtMs: now - 3_600_000
      }

      const personalUuidMeta = formatSessionMeta(baseConv, { projectsById, teamsById })
      assert.notInclude(personalUuidMeta, uuidA)
      assert.include(personalUuidMeta, "Personal")

      const projectMeta = formatSessionMeta(
        { ...baseConv, projectId: "prj_oa" },
        { projectsById, teamsById }
      )
      assert.notInclude(projectMeta, uuidA)
      assert.include(projectMeta, "OpenAgents")

      const orgAndProjectMeta = formatSessionMeta(
        { ...baseConv, teamId: "team_gg", projectId: "prj_oa" },
        { projectsById, teamsById, activeTeamName: "Graphene Grotto" }
      )
      assert.notInclude(orgAndProjectMeta, uuidA)
      assert.include(orgAndProjectMeta, "Graphene Grotto / OpenAgents")

      const orgOnlyMeta = formatSessionMeta(
        { ...baseConv, teamId: "team_gg" },
        { projectsById, teamsById, activeTeamName: "Graphene Grotto" }
      )
      assert.notInclude(orgOnlyMeta, uuidA)
      assert.include(orgOnlyMeta, "Graphene Grotto")

      // Reactive sidebar Play test: selected idle chat stays idle (never green "active"),
      // while non-selected working chat immediately shows blue "running" and settles live.
      type ConvListPayload = {
        conversations: Array<{
          id: string
          account: string
          revision: number
          title: string
          sourceDevice: string
          workspace: string
          teamId?: string
          projectId?: string
          pinned: boolean
          archived: boolean
          lastEventId: number
          activeTurnId?: string
          createdAtMs: number
          updatedAtMs: number
        }>
      }
      let latestConvs: ConvListPayload = {
        conversations: [
          {
            ...baseConv,
            id: uuidA,
            title: "Selected Idle Chat",
            workspace: `/workspace/${uuidA}`
          },
          {
            ...baseConv,
            id: uuidB,
            title: "Background Working Chat",
            workspace: `/workspace/${uuidB}`,
            projectId: "prj_oa",
            activeTurnId: "trn_live_bg",
            updatedAtMs: now - 5_000
          }
        ]
      }
      const convPubSub = yield* PubSub.unbounded<ConvListPayload>()

      const testLayer = Layer.mergeAll(
        Router.memory({ routes: AppRoute, url: `/chat/${uuidA}` }),
        TestHost.layer(),
        SessionCommandsNoop,
        SessionStream.toLayer(({ sessionId }) => Stream.succeed(sampleSnapshot(sessionId))),
        WorkspaceQueriesSsr,
        ProjectsQuery.toLayer(() =>
          Stream.succeed({
            projects: [
              {
                id: "prj_oa",
                accountId: "acct_chris",
                teamId: null,
                name: "OpenAgents",
                slug: "openagents",
                description: "",
                githubRepo: "OpenAgentsInc/openagents",
                repos: [{ slug: "OpenAgentsInc/openagents", ref: "main" }],
                instructions: "",
                defaultEnvironmentId: null,
                defaultModel: null,
                defaultTools: [],
                visibility: "private" as const,
                pinned: false,
                archived: false,
                createdByAccountId: "acct_chris",
                createdAtMs: now - 10_000,
                updatedAtMs: now - 10_000
              }
            ]
          })
        ),
        ConversationsStreamQuery.toLayer(() =>
          Stream.concat(Stream.sync(() => latestConvs), Stream.fromPubSub(convPubSub))
        )
      )

      yield* Effect.gen(function*() {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
        yield* TestClock.adjust("50 millis")
        yield* play.expect(Locator.testId(`sidebar-conv-${uuidA}`)).toExist()
        // Active background chat appears ONCE in Working — NOT duplicated in Recent
        yield* play.expect(Locator.testId(`sidebar-working-conv-${uuidB}`)).toExist()
        yield* play.expect(Locator.testId(`sidebar-conv-${uuidB}`)).toBeAbsent()

        const findBySlot = (node: TestHost.TestNode, slot: string): TestHost.TestElement | null => {
          if (node._tag !== "Element") return null
          if (node.attrs["data-slot"] === slot) return node
          for (const child of node.children) {
            const hit = findBySlot(child, slot)
            if (hit !== null) return hit
          }
          return null
        }
        const textOf = (node: TestHost.TestNode): string => {
          if (node._tag === "Text") return node.text
          if (node._tag !== "Element") return ""
          return node.children.map(textOf).join("")
        }

        const selectedRow = play.root.get(Locator.testId(`sidebar-conv-${uuidA}`))
        const bgRow = play.root.get(Locator.testId(`sidebar-working-conv-${uuidB}`))

        const selectedDot = findBySlot(selectedRow, "session-state-dot")
        const bgDot = findBySlot(bgRow, "session-state-dot")

        // Selected idle chat is idle (not bogus green "active"), unselected running chat is blue "running"
        assert.strictEqual(selectedDot?.attrs["data-state"], "idle")
        assert.strictEqual(bgDot?.attrs["data-state"], "running")

        // Subtitles show Personal / Project instead of raw UUIDs
        const selectedMetaEl = findBySlot(selectedRow, "sidebar-row-meta")
        const bgMetaEl = findBySlot(bgRow, "sidebar-row-meta")
        assert.isNotNull(selectedMetaEl)
        assert.isNotNull(bgMetaEl)
        const selectedMetaText = selectedMetaEl ? textOf(selectedMetaEl) : ""
        const bgMetaText = bgMetaEl ? textOf(bgMetaEl) : ""
        assert.notInclude(selectedMetaText, uuidA)
        assert.include(selectedMetaText, "Personal")
        assert.notInclude(bgMetaText, uuidB)
        assert.include(bgMetaText, "OpenAgents")

        // When background turn finishes in Convex stream, it leaves Working and moves to Recent as idle
        latestConvs = {
          conversations: [
            {
              ...baseConv,
              id: uuidA,
              title: "Selected Idle Chat",
              workspace: `/workspace/${uuidA}`
            },
            {
              ...baseConv,
              id: uuidB,
              title: "Background Working Chat",
              workspace: `/workspace/${uuidB}`,
              projectId: "prj_oa"
            }
          ]
        }
        yield* PubSub.publish(convPubSub, latestConvs)
        yield* TestClock.adjust("30 millis")
        yield* play.expect(Locator.testId(`sidebar-working-conv-${uuidB}`)).toBeAbsent()
        yield* play.expect(Locator.testId(`sidebar-conv-${uuidB}`)).toExist()

        const bgDotAfter = findBySlot(
          play.root.get(Locator.testId(`sidebar-conv-${uuidB}`)),
          "session-state-dot"
        )
        assert.strictEqual(bgDotAfter?.attrs["data-state"], "idle")
      }).pipe(Effect.provide(testLayer))

      // Verify SessionEventStore.layerMemory tracks activeTurnId on start, complete, and updateTurnState
      yield* Effect.gen(function*() {
        const store = yield* SessionEventStore
        yield* store.recordTurnStart("acct_mem", {
          id: "trn_mem_1",
          conversation: "conv_mem_1",
          request: { task: "Run tests", cwd: "/workspace/conv_mem_1" }
        })
        let listed = yield* store.listConversations("acct_mem")
        assert.strictEqual(listed[0]?.activeTurnId, "trn_mem_1")

        yield* store.appendEvent("acct_mem", {
          conversation: "conv_mem_1",
          turn: "trn_mem_1",
          event: { kind: "completed", text: "Done", stopReason: "end_turn" }
        })
        listed = yield* store.listConversations("acct_mem")
        assert.isUndefined(listed[0]?.activeTurnId)

        yield* store.recordTurnStart("acct_mem", {
          id: "trn_mem_2",
          conversation: "conv_mem_1",
          request: { task: "Retry", cwd: "/workspace/conv_mem_1" }
        })
        listed = yield* store.listConversations("acct_mem")
        assert.strictEqual(listed[0]?.activeTurnId, "trn_mem_2")

        yield* store.updateTurnState("acct_mem", "trn_mem_2", { state: TURN_STATE_FAILED })
        listed = yield* store.listConversations("acct_mem")
        assert.isUndefined(listed[0]?.activeTurnId)
      }).pipe(Effect.provide(SessionEventStore.layerMemory))

      // Verify stale 4-hour-old turns are settled out of "running"/"streaming" on both
      // foldCloudEventsToSnapshot and foldConvexSnapshotToSessionSnapshot, while fresh turns stay live
      const refNow = 1_795_918_000_000
      const fourHoursAgo = refNow - 4 * 60 * 60_000
      const twoMinsAgo = refNow - 2 * 60_000

      assert.isTrue(isTurnActivityStale(fourHoursAgo, { nowMs: refNow }))
      assert.isFalse(isTurnActivityStale(twoMinsAgo, { nowMs: refNow }))
      assert.isFalse(
        isConversationRunning(
          { activeTurnId: "trn_zombie", updatedAtMs: fourHoursAgo },
          { nowMs: refNow }
        )
      )
      assert.isTrue(
        isConversationRunning(
          { activeTurnId: "trn_live", updatedAtMs: twoMinsAgo },
          { nowMs: refNow }
        )
      )

      const staleFold = foldCloudEventsToSnapshot(
        "conv_stale_4h",
        {
          title: "Stale Chat",
          workspace: "/workspace/conv_stale_4h",
          lastEventId: 2,
          updatedAtMs: fourHoursAgo
        },
        [
          {
            schema: CC_EVENT_SCHEMA,
            eventId: 1,
            conversation: "conv_stale_4h",
            turn: "trn_zombie",
            sequence: 1,
            kind: "user_message",
            text: "Build upload UI",
            toolId: "",
            toolName: "",
            toolArgs: "",
            diff: "",
            failed: false,
            approvalStatus: "",
            compute: "sandbox",
            model: "google/gemini-4-neon",
            costMsat: 0,
            sourceDevice: "web",
            workspace: "/workspace/conv_stale_4h",
            usage: null,
            stopReason: "",
            createdAtMs: fourHoursAgo - 30_000
          },
          {
            schema: CC_EVENT_SCHEMA,
            eventId: 2,
            conversation: "conv_stale_4h",
            turn: "trn_zombie",
            sequence: 2,
            kind: "thinking_delta",
            text: "Implementing Image Upload",
            toolId: "",
            toolName: "",
            toolArgs: "",
            diff: "",
            failed: false,
            approvalStatus: "",
            compute: "sandbox",
            model: "google/gemini-4-neon",
            costMsat: 0,
            sourceDevice: "sandbox",
            workspace: "/workspace/conv_stale_4h",
            usage: null,
            stopReason: "",
            createdAtMs: fourHoursAgo
          }
        ],
        { nowMs: refNow }
      )
      assert.strictEqual(staleFold.status, "ready")
      assert.isFalse(staleFold.messages.some((m) => m.streaming))
      assert.strictEqual(staleFold.messages[1]?.ending, "interrupted")

      const staleConvexPayload = {
        conversation: {
          _id: "conv_doc_1",
          _creationTime: fourHoursAgo - 60_000,
          externalId: "conv_stale_4h",
          accountId: "acct_chris",
          revision: 2,
          title: "Stale Chat",
          sourceDevice: "sandbox",
          workspace: "/workspace/conv_stale_4h",
          pinned: false,
          archived: false,
          lastEventSeq: 2,
          activeTurnId: "trn_zombie",
          createdMs: fourHoursAgo - 60_000,
          updatedMs: fourHoursAgo
        },
        events: [
          {
            _id: "ev_doc_1",
            _creationTime: fourHoursAgo - 30_000,
            accountId: "acct_chris",
            conversationId: "conv_stale_4h",
            turnId: "trn_zombie",
            sequence: 1,
            kind: "user_message",
            text: "Build upload UI",
            toolId: "",
            toolName: "",
            toolArgs: "",
            diff: "",
            failed: false,
            approvalStatus: "",
            compute: "sandbox",
            model: "google/gemini-4-neon",
            costMsat: 0,
            sourceDevice: "web",
            workspace: "/workspace/conv_stale_4h",
            usage: null,
            stopReason: "",
            createdMs: fourHoursAgo - 30_000
          },
          {
            _id: "ev_doc_2",
            _creationTime: fourHoursAgo,
            accountId: "acct_chris",
            conversationId: "conv_stale_4h",
            turnId: "trn_zombie",
            sequence: 2,
            kind: "thinking_delta",
            text: "Implementing Image Upload",
            toolId: "",
            toolName: "",
            toolArgs: "",
            diff: "",
            failed: false,
            approvalStatus: "",
            compute: "sandbox",
            model: "google/gemini-4-neon",
            costMsat: 0,
            sourceDevice: "sandbox",
            workspace: "/workspace/conv_stale_4h",
            usage: null,
            stopReason: "",
            createdMs: fourHoursAgo
          }
        ],
        streamDeltas: [],
        latestTurn: {
          _id: "turn_doc_1",
          _creationTime: fourHoursAgo - 30_000,
          accountId: "acct_chris",
          turnId: "trn_zombie",
          conversationId: "conv_stale_4h",
          ordinal: 1,
          operation: "turn_trn_zombie",
          digest: "abc",
          state: TURN_STATE_RUNNING,
          stopRequested: false,
          request: { task: "Build upload UI", cwd: "/workspace/conv_stale_4h" },
          snapshot: { resumeAttempts: 0 },
          model: "google/gemini-4-neon",
          compute: "sandbox",
          costMsat: 0,
          workspace: "/workspace/conv_stale_4h",
          stopReason: "",
          error: "",
          createdMs: fourHoursAgo - 30_000,
          updatedMs: fourHoursAgo
        }
      } as unknown as Parameters<typeof foldConvexSnapshotToSessionSnapshot>[1]

      const staleConvexFold = foldConvexSnapshotToSessionSnapshot(
        "conv_stale_4h",
        staleConvexPayload,
        { nowMs: refNow }
      )
      assert.strictEqual(staleConvexFold.status, "ready")
      assert.isFalse(staleConvexFold.messages.some((m) => m.streaming))
      assert.strictEqual(staleConvexFold.messages[1]?.ending, "interrupted")

      const freshConvexPayload = {
        conversation: {
          _id: "conv_doc_2",
          _creationTime: twoMinsAgo,
          externalId: "conv_fresh",
          accountId: "acct_chris",
          revision: 2,
          title: "Fresh Chat",
          sourceDevice: "sandbox",
          workspace: "/workspace/conv_fresh",
          pinned: false,
          archived: false,
          lastEventSeq: 1,
          activeTurnId: "trn_live",
          createdMs: twoMinsAgo,
          updatedMs: twoMinsAgo
        },
        events: [
          {
            _id: "ev_doc_3",
            _creationTime: twoMinsAgo,
            accountId: "acct_chris",
            conversationId: "conv_fresh",
            turnId: "trn_live",
            sequence: 1,
            kind: "thinking_delta",
            text: "Working...",
            toolId: "",
            toolName: "",
            toolArgs: "",
            diff: "",
            failed: false,
            approvalStatus: "",
            compute: "sandbox",
            model: "google/gemini-4-neon",
            costMsat: 0,
            sourceDevice: "sandbox",
            workspace: "/workspace/conv_fresh",
            usage: null,
            stopReason: "",
            createdMs: twoMinsAgo
          }
        ],
        streamDeltas: [],
        latestTurn: {
          _id: "turn_doc_2",
          _creationTime: twoMinsAgo,
          accountId: "acct_chris",
          turnId: "trn_live",
          conversationId: "conv_fresh",
          ordinal: 1,
          operation: "turn_trn_live",
          digest: "def",
          state: TURN_STATE_RUNNING,
          stopRequested: false,
          request: { task: "Work", cwd: "/workspace/conv_fresh" },
          snapshot: { resumeAttempts: 0 },
          model: "google/gemini-4-neon",
          compute: "sandbox",
          costMsat: 0,
          workspace: "/workspace/conv_fresh",
          stopReason: "",
          error: "",
          createdMs: twoMinsAgo,
          updatedMs: twoMinsAgo
        }
      } as unknown as Parameters<typeof foldConvexSnapshotToSessionSnapshot>[1]

      const freshConvexFold = foldConvexSnapshotToSessionSnapshot(
        "conv_fresh",
        freshConvexPayload,
        { nowMs: refNow }
      )
      assert.strictEqual(freshConvexFold.status, "running")
      assert.isTrue(freshConvexFold.messages.some((m) => m.streaming))
    }))
})
