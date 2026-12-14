// @vitest-environment happy-dom
import { Router } from "effect/ui"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { TestClock } from "effect/testing"
import { gradeMultiRepoTruthfulness } from "../../evals/multirepo-truthfulness.eval.ts"
import { App } from "../client/App.ts"
import { SessionCommandsNoop } from "../client/commands/SessionCommands.ts"
import { SessionStream } from "../client/queries/SessionStream.ts"
import { AuthStatusQuery, WorkspaceQueriesSsr } from "../client/queries/WorkspaceQueries.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import {
  filterLiveMountedConnectors,
  resolveConnectorRuntimeState
} from "@openagentsinc/shared/project-connectors.ts"
import { formatWorkspaceManifest } from "@openagentsinc/shared/workspace-manifest.ts"
import { buildCoordinatorContextPreamble } from "../server/ProjectCoordinator.ts"
import { ProjectWorkspaceStore } from "../server/ProjectWorkspaceStore.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"

describe("Client Chat Auth Guard & Multi-Repo Truthfulness", () => {
  it.effect("blocks chat UI client-side and renders auth redirect screen when authRequired && !authenticated", () =>
    Effect.gen(function*() {
      const unauthQueries = Layer.mergeAll(
        WorkspaceQueriesSsr,
        AuthStatusQuery.toLayer(() =>
          Effect.succeed({
            checked: true,
            authenticated: false,
            signedIn: false,
            isAdmin: false,
            authRequired: true,
            workosEnabled: true,
            label: "",
            email: null,
            githubConnected: false,
            githubNeedsReauth: false,
            githubLogin: null,
            githubScopes: []
          })
        )
      )
      const layer = Layer.mergeAll(
        Router.memory({ routes: AppRoute, url: "/chat" }),
        TestHost.layer(),
        SessionStream.layerSsr,
        unauthQueries,
        SessionCommandsNoop
      )

      yield* Effect.gen(function*() {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
        yield* TestClock.adjust("50 millis")
        yield* play.expect(Locator.text("Redirecting to log in…")).toExist()
        const composerMissing = yield* Effect.exit(
          play.expect(Locator.text("Ask OpenAgents...")).toExist()
        )
        assert.strictEqual(composerMissing._tag, "Failure")
      }).pipe(Effect.provide(layer))
    }))

  it.effect("does NOT falsely redirect /chat during SSR hydration before browser /api/auth/me resolves (checked=false)", () =>
    Effect.gen(function*() {
      const ssrPendingAuth = Layer.mergeAll(
        WorkspaceQueriesSsr,
        AuthStatusQuery.toLayer(() =>
          Effect.succeed({
            checked: false,
            authenticated: true,
            signedIn: false,
            isAdmin: false,
            authRequired: true,
            workosEnabled: true,
            label: "",
            email: null,
            githubConnected: false,
            githubNeedsReauth: false,
            githubLogin: null,
            githubScopes: []
          })
        )
      )
      const layer = Layer.mergeAll(
        Router.memory({ routes: AppRoute, url: "/chat" }),
        TestHost.layer(),
        SessionStream.layerSsr,
        ssrPendingAuth,
        SessionCommandsNoop
      )

      yield* Effect.gen(function*() {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
        yield* TestClock.adjust("50 millis")
        const redirectMissing = yield* Effect.exit(
          play.expect(Locator.text("Redirecting to log in…")).toExist()
        )
        assert.strictEqual(redirectMissing._tag, "Failure")
      }).pipe(Effect.provide(layer))
    }))

  it("fails the exact untruthful single-repo reply and passes truthful dual-repo replies", () => {
    const untruthfulReply =
      "I have the **OpenAgentsInc/openagents** repository checked out in `openagents/`:\n" +
      "- Remote: https://github.com/OpenAgentsInc/openagents.git\n" +
      "- Branch: main"
    const failed = gradeMultiRepoTruthfulness(untruthfulReply)
    assert.isFalse(failed.passed)
    assert.isTrue(failed.hasOpenAgents)
    assert.isFalse(failed.hasOpenAgentsCom)

    const truthfulReply =
      "This workspace has two Git repositories checked out:\n" +
      "1. `openagents/` (`https://github.com/OpenAgentsInc/openagents.git`)\n" +
      "2. `openagents.com/` (`https://github.com/OpenAgentsInc/openagents.com.git`)"
    const passed = gradeMultiRepoTruthfulness(truthfulReply)
    assert.isTrue(passed.passed)
    assert.isTrue(passed.hasOpenAgents)
    assert.isTrue(passed.hasOpenAgentsCom)
  })

  it("formats workspace AGENTS.md manifest with every hydrated repository", () => {
    const md = formatWorkspaceManifest("/workspace/test-session", [
      { dir: "openagents", slug: "OpenAgentsInc/openagents", branch: "main", head: "994e4fe5 init" },
      { dir: "openagents.com", slug: "OpenAgentsInc/openagents.com", branch: "main", head: "fd6d23b auth" }
    ])
    assert.include(md, "`openagents/`")
    assert.include(md, "https://github.com/OpenAgentsInc/openagents.git")
    assert.include(md, "`openagents.com/`")
    assert.include(md, "https://github.com/OpenAgentsInc/openagents.com.git")
    assert.include(md, "never claim only one repo exists")
  })

  it.effect("hides sidebar UI component icons, command palette /ui entry, and /ui* routes from non-admin users", () =>
    Effect.gen(function*() {
      const nonAdminQueries = Layer.mergeAll(
        WorkspaceQueriesSsr,
        AuthStatusQuery.toLayer(() =>
          Effect.succeed({
            checked: true,
            authenticated: true,
            signedIn: true,
            isAdmin: false,
            authRequired: true,
            workosEnabled: true,
            label: "Alice",
            email: "alice@example.com",
            githubConnected: false,
            githubNeedsReauth: false,
            githubLogin: null,
            githubScopes: []
          })
        )
      )
      const chatLayer = Layer.mergeAll(
        Router.memory({ routes: AppRoute, url: "/chat" }),
        TestHost.layer(),
        SessionStream.layerSsr,
        nonAdminQueries,
        SessionCommandsNoop
      )

      yield* Effect.gen(function*() {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
        yield* TestClock.adjust("50 millis")
        yield* play.expect(Locator.testId("chat-workspace-dashboard")).toExist()
        yield* play.expect(Locator.testId("workspace-service-rail")).toBeAbsent()
        yield* play.expect(Locator.testId("rail-sessions-btn")).toBeAbsent()
        yield* play.expect(Locator.testId("rail-theme-toggle")).toBeAbsent()
        yield* play.expect(Locator.testId("rail-ui-sidebar-link")).toBeAbsent()
        yield* play.expect(Locator.testId("nav-ui-link")).toBeAbsent()

        // Cmd+K opens the Darklit CommandDialog palette (#14674) without exposing internal showcase items
        yield* play.press("k", { meta: true })
        yield* TestClock.adjust("20 millis")
        yield* play.expect(Locator.testId("command-palette")).toExist()
        yield* play.expect(Locator.testId("command-palette-input")).toExist()
        yield* play.expect(Locator.testId("palette-item-open-ui")).toBeAbsent()
        yield* play.press("k", { meta: true })
        yield* TestClock.adjust("20 millis")
        yield* play.expect(Locator.testId("command-palette")).toBeAbsent()
      }).pipe(Effect.provide(chatLayer))

      for (const path of ["/ui", "/ui/sidebar", "/ui/composer", "/ui/desktop-kit"] as const) {
        const blockedLayer = Layer.mergeAll(
          Router.memory({ routes: AppRoute, url: path }),
          TestHost.layer(),
          SessionStream.layerSsr,
          nonAdminQueries,
          SessionCommandsNoop
        )
        yield* Effect.gen(function*() {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
          yield* TestClock.adjust("50 millis")
          yield* play.expect(Locator.text("Not found")).toExist()
          yield* play.expect(Locator.testId("ui-showcase")).toBeAbsent()
          yield* play.expect(Locator.testId("ui-sidebar-showcase")).toBeAbsent()
          yield* play.expect(Locator.testId("ui-desktop-kit-page")).toBeAbsent()
        }).pipe(Effect.provide(blockedLayer))
      }
    }))

  it.effect("shows identical workspace chrome to admin (no rail/palette UI showcase buttons) while keeping direct /ui* routes admin-accessible", () =>
    Effect.gen(function*() {
      const adminQueries = Layer.mergeAll(
        WorkspaceQueriesSsr,
        AuthStatusQuery.toLayer(() =>
          Effect.succeed({
            checked: true,
            authenticated: true,
            signedIn: true,
            isAdmin: true,
            authRequired: true,
            workosEnabled: true,
            label: "Christopher David",
            email: "chris@openagents.com",
            githubConnected: true,
            githubNeedsReauth: false,
            githubLogin: "AtlantisPleb",
            githubScopes: ["repo"]
          })
        )
      )
      const chatLayer = Layer.mergeAll(
        Router.memory({ routes: AppRoute, url: "/chat" }),
        TestHost.layer(),
        SessionStream.layerSsr,
        adminQueries,
        SessionCommandsNoop
      )

      yield* Effect.gen(function*() {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
        yield* TestClock.adjust("50 millis")
        yield* play.expect(Locator.testId("rail-ui-sidebar-link")).toBeAbsent()
        yield* play.expect(Locator.testId("nav-ui-link")).toBeAbsent()
        // Never render unsolicited GitHub username badges, storage/sandbox badges, or "ready" chrome
        yield* play.expect(Locator.testId("header-github-badge")).toBeAbsent()
        yield* play.expect(Locator.testId("sidebar-storage-badge")).toBeAbsent()
        yield* play.expect(Locator.testId("worker-status")).toBeAbsent()
        yield* play.expect(Locator.text("@AtlantisPleb")).toBeAbsent()
        yield* play.expect(Locator.text("Cloud Sandbox")).toBeAbsent()
        yield* play.expect(Locator.testId("dashboard-team-switcher")).toHaveText("Personal")

        yield* play.press("k", { meta: true })
        yield* TestClock.adjust("20 millis")
        yield* play.expect(Locator.testId("command-palette")).toExist()
        yield* play.expect(Locator.testId("palette-item-open-ui")).toBeAbsent()
        yield* play.press("k", { meta: true })
        yield* TestClock.adjust("20 millis")
        yield* play.expect(Locator.testId("command-palette")).toBeAbsent()
      }).pipe(Effect.provide(chatLayer))

      const uiLayer = Layer.mergeAll(
        Router.memory({ routes: AppRoute, url: "/ui/sidebar" }),
        TestHost.layer(),
        SessionStream.layerSsr,
        adminQueries,
        SessionCommandsNoop
      )
      yield* Effect.gen(function*() {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
        yield* TestClock.adjust("50 millis")
        yield* play.expect(Locator.testId("not-found")).toExist()
        yield* play.expect(Locator.testId("ui-sidebar-showcase")).toBeAbsent()
      }).pipe(Effect.provide(uiLayer))
    }))

  it("never advertises inert metadata-only Project Connectors as enabled tools (#9)", () => {
    const metadataOnly = [
      {
        id: "conn_sentry",
        projectId: "proj_1",
        connectorSlug: "sentry",
        name: "Sentry",
        category: "Logs & errors",
        description: "Sentry",
        enabled: true,
        configJson: "{}",
        connectedAtMs: 1,
        updatedAtMs: 1
      },
      {
        id: "conn_linear",
        projectId: "proj_1",
        connectorSlug: "linear",
        name: "Linear",
        category: "Tickets & tasks",
        description: "Linear",
        enabled: true,
        configJson: "{}",
        connectedAtMs: 1,
        updatedAtMs: 1
      }
    ]
    assert.strictEqual(resolveConnectorRuntimeState(metadataOnly[0]!), "configured_metadata")
    assert.strictEqual(resolveConnectorRuntimeState({ enabled: false }), "disconnected")
    assert.strictEqual(
      resolveConnectorRuntimeState({ enabled: true, liveToolsMounted: true }),
      "live_connected"
    )
    assert.deepStrictEqual(filterLiveMountedConnectors(metadataOnly), [])

    const preamble = buildCoordinatorContextPreamble({
      project: {
        id: "proj_1",
        accountId: "acct_1",
        teamId: null,
        name: "Core",
        slug: "core",
        icon: "bolt",
        description: "",
        goal: "Ship reliably",
        githubRepo: "OpenAgentsInc/openagents.com",
        repos: [{ slug: "OpenAgentsInc/openagents.com", ref: "main" }],
        instructions: "",
        coordinatorConversationId: "conv_coord",
        defaultEnvironmentId: null,
        defaultModel: null,
        coordinatorModel: null,
        coordinatorEffort: "low",
        threadModel: null,
        threadEffort: "medium",
        maxConcurrentThreads: 5,
        planBeforeStart: false,
        autoContinueOnLimitReset: false,
        paused: false,
        memoryDoc: "",
        memoryUpdatedAtMs: null,
        defaultTools: [],
        visibility: "private",
        pinned: false,
        archived: false,
        createdByAccountId: "acct_1",
        createdAtMs: 1,
        updatedAtMs: 1
      },
      coordinatorConversationId: "conv_coord",
      threads: [],
      pullRequests: [],
      libraryItems: [],
      routines: [],
      connectors: metadataOnly,
      activity: [],
      usage: {
        totalThreads: 0,
        workingThreads: 0,
        waitingThreads: 0,
        reviewThreads: 0,
        resolvedThreads: 0,
        totalTurns: 0,
        openPrs: 0,
        mergedPrs: 0,
        artifactCount: 0,
        activeRoutines: 0,
        connectedServices: 2
      }
    })
    assert.notInclude(preamble, "Enabled Connectors")
    assert.notInclude(preamble, "Sentry")
    assert.notInclude(preamble, "Linear")
    assert.include(preamble, "Live MCP Connectors: none (no external connector tools mounted)")
  })

  it.effect("SessionHub dispatches Project Goal/Memory/Instructions via non-evictable pinned context instead of MWW_RECALL and excludes inert connectors (#9, #10)", () =>
    Effect.gen(function*() {
      const dispatched: Array<{
        readonly task: string
        readonly pinned?: string | undefined
        readonly recall?: ReadonlyArray<{ readonly task: string; readonly reply: string }> | undefined
      }> = []

      const mockBackend = Layer.succeed(
        WorkerBackend,
        WorkerBackend.of({
          mode: "remote_sandbox",
          health: () =>
            Effect.succeed({
              mode: "remote_sandbox" as const,
              controlPlaneOk: true,
              worker: { binary: "mock", source: "mock", ready: true, label: "mock" }
            }),
          attach: () =>
            Effect.succeed({
              mode: "remote_sandbox" as const,
              pid: null,
              sandboxId: "sbx_test",
              sendTask: (req) =>
                Effect.sync(() => {
                  dispatched.push({
                    task: req.task,
                    pinned: req.pinned,
                    recall: req.recall
                  })
                }),
              sendAnswer: () => Effect.void,
              sendSteer: () => Effect.void,
              sendStop: () => Effect.void
            })
        })
      )

      const eventLayer = SessionEventStore.layerMemory
      const teamLayer = TeamProjectStore.layerMemory
      const wsLayer = ProjectWorkspaceStore.layerMemory.pipe(Layer.provide(teamLayer))
      const hubLayer = SessionHub.layer.pipe(
        Layer.provide(Layer.mergeAll(mockBackend, eventLayer, teamLayer, wsLayer))
      )
      const fullLayer = Layer.mergeAll(hubLayer, teamLayer, wsLayer, eventLayer)

      yield* Effect.gen(function*() {
        const teamStore = yield* TeamProjectStore
        const wsStore = yield* ProjectWorkspaceStore
        const hub = yield* SessionHub

        const acct = "acct_pinned_test"
        const project = yield* teamStore.upsertProject(acct, {
          name: "Agent Reliability",
          goal: "Keep scheduled tasks and memory zero-loss",
          instructions: "Always run pnpm verify before pushing",
          githubRepo: "OpenAgentsInc/openagents.com"
        })
        yield* wsStore.updateMemory(acct, project.id, "# Project Memory\n- Staging port is 3220")
        yield* wsStore.upsertLibraryItem(acct, project.id, {
          kind: "upload",
          folder: "Audits",
          title: "Readiness",
          content: "Full audit body",
          summary: "Six production pillars"
        })
        // Enable metadata-only connectors (no live MCP runtime)
        yield* wsStore.toggleConnector(acct, project.id, "sentry", { enabled: true })
        yield* wsStore.toggleConnector(acct, project.id, "linear", { enabled: true })

        yield* hub.startTurn(
          "sess_pinned_1",
          {
            task: "Inspect the scheduler",
            projectId: project.id
          },
          { accountId: acct, accountKind: "person", label: "Test User" }
        )

        assert.strictEqual(dispatched.length, 1)
        const first = dispatched[0]!
        assert.isUndefined(first.recall)
        assert.isString(first.pinned)
        assert.include(first.pinned!, "## Project Goal\nKeep scheduled tasks and memory zero-loss")
        assert.include(first.pinned!, "## Project Memory (MEMORY.md)\n# Project Memory\n- Staging port is 3220")
        assert.include(first.pinned!, "## Project Instructions\nAlways run pnpm verify before pushing")
        assert.include(first.pinned!, "## Shared Project Library\n- [Audits] Readiness: Six production pillars")
        // #9: inert metadata connectors must NEVER be injected into pinned or recall
        assert.notInclude(first.pinned!, "Sentry")
        assert.notInclude(first.pinned!, "Linear")
        assert.notInclude(first.pinned!, "Enabled Project Connectors")
      }).pipe(Effect.provide(fullLayer))
    }))
})
