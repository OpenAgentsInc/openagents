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
import { SessionStream } from "../client/queries/SessionStream.ts"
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
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import type { SessionSnapshot } from "@openagentsinc/shared/wire.ts"

const makeSnapshot = (sessionId: string): SessionSnapshot => ({
  sessionId,
  seq: 1,
  status: "ready",
  activeTurn: 1,
  title: `Session ${sessionId}`,
  cwd: `/workspace/${sessionId}`,
  model: "google/gemini-4-neon",
  messages: [],
  pendingPermit: null,
  todos: [],
  stats: null,
  lastError: null,
  workerPid: null
})

describe("WP-0.2 InspectorPane sessionId propagation, session switching & structured error UX", () => {
  it.effect("passes active sessionId to all workspace queries and resets state when switching sessions", () =>
    Effect.gen(function*() {
      const diffCalls: Array<{ readonly sessionId: string; readonly refresh: number }> = []
      const treeCalls: Array<{ readonly sessionId: string; readonly dir: string; readonly refresh: number }> = []
      const fileCalls: Array<{ readonly sessionId: string; readonly path: string; readonly refresh: number }> = []

      const testLayer = Layer.mergeAll(
        Router.memory({ routes: AppRoute, url: "/chat/sess-alpha" }),
        TestHost.layer(),
        SessionCommandsNoop,
        SessionStream.toLayer(({ sessionId }) => Stream.succeed(makeSnapshot(sessionId))),
        ConversationsStreamQuery.toLayer(() =>
          Stream.succeed({
            conversations: [
              {
                id: "sess-alpha",
                account: "acct_chris",
                revision: 1,
                title: "Alpha Session",
                sourceDevice: "web",
                workspace: "/workspace/sess-alpha",
                pinned: false,
                archived: false,
                lastEventId: 1,
                createdAtMs: 1000,
                updatedAtMs: 2000
              },
              {
                id: "sess-beta",
                account: "acct_chris",
                revision: 1,
                title: "Beta Session",
                sourceDevice: "web",
                workspace: "/workspace/sess-beta",
                pinned: false,
                archived: false,
                lastEventId: 1,
                createdAtMs: 900,
                updatedAtMs: 1900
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
        SourceControlQueriesSsr,
        PublicProjectQueriesSsr,
        HealthQuery.layerSsr,
        WorkspaceDiffQuery.toLayer(({ sessionId, refresh }) => {
          diffCalls.push({ sessionId, refresh })
          return Effect.succeed({
            cwd: `/workspace/${sessionId}`,
            isGitRepo: true,
            branch: `branch-${sessionId}`,
            clean: false,
            files: [
              {
                path: `${sessionId}.ts`,
                status: "modified",
                additions: 1,
                deletions: 0,
                patch: `diff --git a/${sessionId}.ts b/${sessionId}.ts\n+export const id = "${sessionId}"`
              }
            ],
            rawDiff: `diff --git a/${sessionId}.ts b/${sessionId}.ts\n+export const id = "${sessionId}"`
          })
        }),
        WorkspaceTreeQuery.toLayer(({ sessionId, dir, refresh }) => {
          treeCalls.push({ sessionId, dir, refresh })
          return Effect.succeed({
            cwd: `/workspace/${sessionId}`,
            dir,
            entries:
              dir === ""
                ? [
                  { name: "src", path: "src", kind: "dir", size: 0 },
                  { name: `${sessionId}.md`, path: `${sessionId}.md`, kind: "file", size: 32 }
                ]
                : [{ name: "nested.ts", path: "src/nested.ts", kind: "file", size: 64 }]
          })
        }),
        WorkspaceFileQuery.toLayer(({ sessionId, path, refresh }) => {
          fileCalls.push({ sessionId, path, refresh })
          return Effect.succeed({
            path,
            content: `# File for ${sessionId}`,
            truncated: false,
            bytes: 24,
            language: "markdown"
          })
        }),
        DesktopQueriesWeb,
        MobilePushQueriesSsr,
        ProviderAccountQueriesSsr,
        RuntimeQueriesSsr,
        BrowserSessionQueriesSsr,
        ConsumerAppsQueriesSsr,
        BriefingsQueriesSsr,
        SovereignIdentityQueriesSsr,
        PlatformCapabilitiesQuery.layerWeb
      )

      yield* Effect.gen(function*() {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
        yield* TestClock.adjust("50 millis")

        // Open inspector -> diff query runs with sessionId: "sess-alpha"
        yield* play.click(Locator.testId("toggle-inspector-btn"))
        yield* TestClock.adjust("50 millis")
        yield* play.expect(Locator.testId("inspector-pane")).toExist()
        yield* play.expect(Locator.text("branch-sess-alpha")).toExist()
        assert.isTrue(diffCalls.some((c) => c.sessionId === "sess-alpha"))

        // Switch to Files tab -> tree query runs with sessionId: "sess-alpha", open file -> file query runs with sessionId
        yield* play.click(Locator.testId("tab-files"))
        yield* TestClock.adjust("50 millis")
        yield* play.expect(Locator.testId("ws-entry-sess-alpha.md")).toExist()
        assert.isTrue(treeCalls.some((c) => c.sessionId === "sess-alpha" && c.dir === ""))

        yield* play.click(Locator.testId("ws-entry-sess-alpha.md"))
        yield* TestClock.adjust("50 millis")
        yield* play.expect(Locator.testId("workspace-file-code")).toExist()
        assert.isTrue(fileCalls.some((c) => c.sessionId === "sess-alpha" && c.path === "sess-alpha.md"))

        // Switch session via sidebar to Beta Session -> inspector re-keys, resets selectedFile & queries sess-beta
        yield* play.click(Locator.testId("sidebar-conv-sess-beta-hit"))
        yield* TestClock.adjust("80 millis")
        yield* play.expect(Locator.testId("ws-entry-sess-beta.md")).toExist()
        assert.isTrue(treeCalls.some((c) => c.sessionId === "sess-beta" && c.dir === ""))
      }).pipe(Effect.provide(testLayer))
    }))

  it.effect("renders Desktop host offline alert with Retry button that increments refreshNonce and recovers", () =>
    Effect.gen(function*() {
      let attempts = 0
      const testLayer = Layer.mergeAll(
        TestHost.layer(),
        WorkspaceDiffQuery.toLayer(({ sessionId, refresh }) => {
          attempts += 1
          if (attempts === 1) {
            return Effect.fail({
              _tag: "WorkspaceQueryError" as const,
              message: "Desktop host 'MacBook Pro' is offline.",
              status: 503,
              code: "desktop_host_offline"
            })
          }
          return Effect.succeed({
            cwd: `/workspace/${sessionId}`,
            isGitRepo: true,
            branch: `recovered-r${refresh}`,
            clean: true,
            files: [],
            rawDiff: ""
          })
        }),
        WorkspaceTreeQuery.layerSsr,
        WorkspaceFileQuery.layerSsr
      )

      yield* Effect.gen(function*() {
        const play = yield* HtmlPlay.make(InspectorPane, {
          sessionId: "sess-desktop-offline",
          activeTab: "diffs",
          snapshot: null
        })
        yield* TestClock.adjust("50 millis")

        yield* play.expect(Locator.text("Desktop host offline")).toExist()
        yield* play.expect(Locator.testId("inspector-retry-btn")).toExist()

        yield* play.click(Locator.testId("inspector-retry-btn"))
        yield* TestClock.adjust("50 millis")
        assert.strictEqual(attempts, 2)
        yield* play.expect(Locator.text("recovered-r1")).toExist()
      }).pipe(Effect.provide(testLayer))
    }))

  it.effect("renders structured monochrome states for desktop_host_upgrade_required and binary_file", () =>
    Effect.gen(function*() {
      const testLayer = Layer.mergeAll(
        TestHost.layer(),
        WorkspaceDiffQuery.toLayer(() =>
          Effect.fail({
            _tag: "WorkspaceQueryError" as const,
            message: "Connected desktop host bridge must be updated to inspect workspace files.",
            status: 503,
            code: "desktop_host_upgrade_required"
          })
        ),
        WorkspaceTreeQuery.toLayer(({ dir }) =>
          Effect.succeed({
            cwd: "/workspace/s1",
            dir,
            entries: [{ name: "logo.png", path: "logo.png", kind: "file", size: 512 }]
          })
        ),
        WorkspaceFileQuery.toLayer(() =>
          Effect.fail({
            _tag: "WorkspaceQueryError" as const,
            message: "Binary file preview is not supported",
            status: 415,
            code: "binary_file"
          })
        )
      )

      yield* Effect.gen(function*() {
        const diffPlay = yield* HtmlPlay.make(InspectorPane, {
          sessionId: "sess-upgrade",
          activeTab: "diffs",
          snapshot: null
        })
        yield* TestClock.adjust("50 millis")
        yield* diffPlay.expect(Locator.text("Desktop bridge update required")).toExist()

        const filePlay = yield* HtmlPlay.make(InspectorPane, {
          sessionId: "sess-bin",
          activeTab: "files",
          snapshot: null
        })
        yield* TestClock.adjust("50 millis")
        yield* filePlay.click(Locator.testId("ws-entry-logo.png"))
        yield* TestClock.adjust("50 millis")
        yield* filePlay.expect(Locator.text("Binary file")).toExist()
      }).pipe(Effect.provide(testLayer))
    }))

  it.effect("parses structured { error, code } JSON envelopes in WorkspaceDiffQuery.layerBrowser", () =>
    Effect.gen(function*() {
      const origFetch = globalThis.fetch
      const seenUrls: Array<string> = []
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
        seenUrls.push(url)
        return new Response(
          JSON.stringify({
            error: "Desktop host 'Studio' is offline.",
            code: "desktop_host_offline"
          }),
          { status: 503, headers: { "content-type": "application/json" } }
        )
      }) as typeof fetch

      try {
        const testLayer = Layer.mergeAll(
          TestHost.layer(),
          WorkspaceDiffQuery.layerBrowser,
          WorkspaceTreeQuery.layerSsr,
          WorkspaceFileQuery.layerSsr
        )
        yield* Effect.gen(function*() {
          const play = yield* HtmlPlay.make(InspectorPane, {
            sessionId: "sess_browser_42",
            activeTab: "diffs",
            snapshot: null
          })
          yield* TestClock.adjust("50 millis")
          yield* play.expect(Locator.text("Desktop host offline")).toExist()
          yield* play.expect(Locator.text("Desktop host 'Studio' is offline.")).toExist()
          assert.include(seenUrls, "/api/workspace/diff?sessionId=sess_browser_42")
        }).pipe(Effect.provide(testLayer))
      } finally {
        globalThis.fetch = origFetch
      }
    }))

  it.effect("mounts Terminal tab cleanly without duplicate CollapsiblePanel key errors when multiple turns reuse tool IDs", () =>
    Effect.gen(function*() {
      window.localStorage.clear()
      const multiTurnDuplicateToolSnapshot: SessionSnapshot = {
        ...makeSnapshot("sess-dup-tools"),
        activeTurn: 2,
        todos: [
          { id: "dup", content: "First item", status: "completed" },
          { id: "dup", content: "Second item", status: "in_progress" }
        ],
        messages: [
          {
            id: "msg-u1",
            role: "user",
            turn: 1,
            thinking: "",
            text: "Run typecheck",
            tools: [],
            ending: null,
            streaming: false
          },
          {
            id: "msg-a1",
            role: "assistant",
            turn: 1,
            thinking: "",
            text: "Checked turn 1.",
            tools: [
              {
                id: "t1",
                kind: "command",
                command: "pnpm check",
                path: "",
                found: true,
                exit: 0,
                timedOut: false,
                output: "turn 1 check passed"
              },
              {
                id: "call_0",
                kind: "command",
                command: "ls -la",
                path: "",
                found: true,
                exit: 0,
                timedOut: false,
                output: "turn 1 workspace listing"
              }
            ],
            ending: "finished",
            streaming: false
          },
          {
            id: "msg-u2",
            role: "user",
            turn: 2,
            thinking: "",
            text: "Run unit tests",
            tools: [],
            ending: null,
            streaming: false
          },
          {
            id: "msg-a2",
            role: "assistant",
            turn: 2,
            thinking: "",
            text: "Checked turn 2.",
            tools: [
              {
                id: "t1",
                kind: "command",
                command: "pnpm test",
                path: "",
                found: true,
                exit: 0,
                timedOut: false,
                output: "turn 2 tests passed"
              },
              {
                id: "call_0",
                kind: "command",
                command: "git status",
                path: "",
                found: true,
                exit: 0,
                timedOut: false,
                output: "turn 2 git status clean"
              }
            ],
            ending: "finished",
            streaming: false
          }
        ]
      }

      const testLayer = Layer.mergeAll(
        TestHost.layer(),
        WorkspaceDiffQuery.toLayer(() =>
          Effect.succeed({
            cwd: "/workspace/sess-dup-tools",
            isGitRepo: true,
            branch: "main",
            clean: true,
            files: [],
            rawDiff: ""
          })
        ),
        WorkspaceTreeQuery.layerSsr,
        WorkspaceFileQuery.layerSsr
      )

      yield* Effect.gen(function*() {
        const play = yield* HtmlPlay.make(InspectorPane, {
          sessionId: "sess-dup-tools",
          activeTab: "diffs",
          snapshot: multiTurnDuplicateToolSnapshot
        })
        yield* TestClock.adjust("50 millis")
        yield* play.expect(Locator.testId("inspector-pane")).toExist()

        // Switch to Terminal tab: must NOT crash with duplicate CollapsiblePanel[term-t1] error
        yield* play.click(Locator.testId("tab-terminal"))
        yield* TestClock.adjust("50 millis")
        yield* play.expect(Locator.testId("inspector-pane")).toExist()
        yield* play.expect(Locator.testId("inspector-agent-command-logs")).toExist()
        yield* play.expect(Locator.text("turn 1 check passed")).toExist()
        yield* play.expect(Locator.text("turn 1 workspace listing")).toExist()
        yield* play.expect(Locator.text("turn 2 tests passed")).toExist()
        yield* play.expect(Locator.text("turn 2 git status clean")).toExist()

        // Switch to Activity tab with duplicate todo IDs: also mounts cleanly
        yield* play.click(Locator.testId("tab-activity"))
        yield* TestClock.adjust("50 millis")
        yield* play.expect(Locator.text("First item")).toExist()
        yield* play.expect(Locator.text("Second item")).toExist()
      }).pipe(Effect.provide(testLayer))
    }))
})
