// @vitest-environment happy-dom
import { Query, Router } from "effect/ui"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { afterEach, beforeEach, describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Stream } from "effect"
import { TestClock } from "effect/testing"
import type { ProjectRecord } from "@openagentsinc/shared/teams-projects.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import { App } from "../client/App.ts"
import { SessionCommandsNoop } from "../client/commands/SessionCommands.ts"
import { ProjectsPage } from "../client/pages/ProjectsPage.ts"
import { SessionStream } from "../client/queries/SessionStream.ts"
import {
  AccountBalancesQuery,
  AuthStatusQuery,
  EnvironmentsQuery,
  ProjectsQuery,
  TeamsQuery,
  UsageSummaryQuery,
  WorkspaceQueriesSsr
} from "../client/queries/WorkspaceQueries.ts"
import { ConvexBrowserClient } from "../client/services/ConvexClientLayer.ts"
import {
  clearWorkspaceContextHint,
  writeWorkspaceContextHint
} from "../client/services/LocalCache.ts"
import { makeInitialAppModel, verifiedTeamIdForQueries } from "../client/slices/AppTypes.ts"

const sampleProject = (overrides?: Partial<ProjectRecord>): ProjectRecord => ({
  id: "prj_live_1",
  accountId: "acct_chris",
  teamId: null,
  name: "OpenAgents Core",
  slug: "openagents-core",
  icon: "briefcase",
  goal: "Ship production projects",
  description: "Main repo",
  instructions: "",
  githubRepo: "OpenAgentsInc/openagents",
  repos: [{ slug: "OpenAgentsInc/openagents" }],
  defaultEnvironmentId: null,
  defaultModel: null,
  defaultTools: [],
  visibility: "private",
  pinned: false,
  archived: false,
  paused: false,
  createdByAccountId: "acct_chris",
  createdAtMs: 1_700_000_000_000,
  updatedAtMs: 1_700_000_000_000,
  ...overrides
})

describe("Projects live stream + stale activeTeamId reconciliation", () => {
  beforeEach(() => {
    clearWorkspaceContextHint()
  })

  afterEach(() => {
    clearWorkspaceContextHint()
  })

  it("verifiedTeamIdForQueries suppresses unverified localStorage team IDs", () => {
    const unverified = {
      ...makeInitialAppModel(AppRoute.Projects()),
      activeTeamId: "17df8a3c-46cd-4826-bee2-51ad977ebea2",
      activeTeamVerified: false
    }
    expect(verifiedTeamIdForQueries(unverified)).toBeNull()

    const verified = {
      ...unverified,
      activeTeamVerified: true
    }
    expect(verifiedTeamIdForQueries(verified)).toBe("17df8a3c-46cd-4826-bee2-51ad977ebea2")

    const fromRoute = {
      ...unverified,
      route: AppRoute.TeamDocs({ params: { teamId: "team_route" } })
    }
    expect(verifiedTeamIdForQueries(fromRoute)).toBe("team_route")
  })

  it.effect(
    "ProjectsPage renders projects immediately when ProjectsQuery is a live open Convex stream (waiting=true)",
    () =>
      Effect.gen(function*() {
        const proj = sampleProject()
        // Simulate a Convex reactiveQuery stream: emits the initial projects and stays open forever
        // (Atom.makeStream marks AsyncResult.Success with waiting: true while the stream is open).
        const testLayer = Layer.mergeAll(
          Router.memory({ routes: AppRoute, url: "/projects" }),
          TestHost.layer(),
          SessionCommandsNoop,
          SessionStream.layerSsr,
          WorkspaceQueriesSsr,
          TeamsQuery.toLayer(() => Effect.succeed({ teams: [], pendingInvitations: [], confirmed: true })),
          EnvironmentsQuery.toLayer(() => Effect.succeed({ environments: [], cachedRepos: [] })),
          AccountBalancesQuery.toLayer(() =>
            Stream.concat(Stream.succeed({ balance: null }), Stream.never)
          ),
          ProjectsQuery.toLayer(() =>
            Stream.concat(
              Stream.succeed({ projects: [proj], confirmed: true }),
              Stream.never
            )
          )
        )

        yield* Effect.gen(function*() {
          const play = yield* HtmlPlay.make(ProjectsPage, {
            signedIn: true,
            sidebarOpen: true,
            activeTeamId: null
          })
          yield* TestClock.adjust("50 millis")

          yield* play.expect(Locator.testId(`project-card-${proj.id}`)).toExist()
          yield* play.expect(Locator.testId("projects-loading")).toBeAbsent()
        }).pipe(Effect.provide(testLayer))
      })
  )

  it.effect(
    "App reconciles stale localStorage activeTeamId on /projects without sending stale teamId to UsageSummaryQuery",
    () =>
      Effect.gen(function*() {
        const staleTeamId = "17df8a3c-46cd-4826-bee2-51ad977ebea2"
        writeWorkspaceContextHint({
          activeTeamId: staleTeamId,
          activeProjectId: "prj_stale",
          activeEnvId: null,
          accountId: "acct_chris"
        })

        const usageTeamIds: Array<string | null | undefined> = []
        const projectTeamIds: Array<string | null | undefined> = []
        const proj = sampleProject()

        const testLayer = Layer.mergeAll(
          Router.memory({ routes: AppRoute, url: "/projects" }),
          TestHost.layer(),
          SessionCommandsNoop,
          SessionStream.layerSsr,
          WorkspaceQueriesSsr,
          AuthStatusQuery.toLayer(() =>
            Effect.succeed({
              checked: true,
              authenticated: true,
              signedIn: true,
              isAdmin: false,
              authRequired: false,
              workosEnabled: true,
              accountId: "acct_chris",
              label: "Chris",
              email: "chris@openagents.com",
              githubConnected: false,
              githubNeedsReauth: false,
              githubLogin: null,
              githubScopes: []
            })
          ),
          TeamsQuery.toLayer(() => Effect.succeed({ teams: [], pendingInvitations: [], confirmed: true })),
          EnvironmentsQuery.toLayer(() => Effect.succeed({ environments: [], cachedRepos: [] })),
          AccountBalancesQuery.toLayer(() =>
            Stream.concat(Stream.succeed({ balance: null }), Stream.never)
          ),
          ProjectsQuery.toLayer(({ teamId }) => {
            projectTeamIds.push(teamId)
            return Stream.concat(
              Stream.succeed({ projects: teamId ? [] : [proj], confirmed: true }),
              Stream.never
            )
          }),
          UsageSummaryQuery.toLayer(({ teamId }) => {
            usageTeamIds.push(teamId)
            return Effect.succeed({
              updatedAtMs: 0,
              source: "cloud",
              todayTokens: 0,
              todayInputTokens: 0,
              todayOutputTokens: 0,
              todayCachedTokens: 0,
              todayReasoningTokens: 0,
              todayUsdMicros: 0,
              monthUsdMicros: 0,
              lifetimeTokens: 0,
              lifetimeInputTokens: 0,
              lifetimeOutputTokens: 0,
              lifetimeCachedTokens: 0,
              lifetimeReasoningTokens: 0,
              lifetimeUsdMicros: 0,
              activeRuns: 0,
              balanceMicros: 0,
              balanceUsd: 0,
              creditsMicros: 0,
              usdCreditsMicros: 0,
              activeSessionContextPct: 0,
              providers: [],
              paidMsat: 0
            })
          })
        )

        yield* Effect.gen(function*() {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
          yield* TestClock.adjust("50 millis")

          // Never sent the stale unauthorized teamId to usage or projects endpoints
          expect(usageTeamIds).not.toContain(staleTeamId)
          expect(projectTeamIds).not.toContain(staleTeamId)

          // Personal project rendered cleanly (never stuck on Loading)
          yield* play.expect(Locator.testId(`project-card-${proj.id}`)).toExist()
          yield* play.expect(Locator.testId("projects-loading")).toBeAbsent()
        }).pipe(Effect.provide(testLayer))
      })
  )

  it.effect(
    "ProjectsQuery.makeLayerConvex emits via REST bootstrap even when Convex reactiveQuery stalls",
    () =>
      Effect.gen(function*() {
        const proj = sampleProject()
        const origFetch = globalThis.fetch
        globalThis.fetch = (async () =>
          new Response(JSON.stringify({ projects: [proj] }), {
            status: 200,
            headers: { "content-type": "application/json" }
          })) as typeof fetch
        try {
          const fakeConvex = Layer.succeed(
            ConvexBrowserClient,
            ConvexBrowserClient.of({
              configuredUrl: "https://convex.example.test",
              fetchSyncToken: () => Effect.succeed(null),
              getAccountId: () => Effect.succeed("acct_chris"),
              clearAuthCache: () => Effect.void,
              getClient: () =>
                Effect.succeed({
                  accountId: "acct_chris",
                  convexUrl: "https://convex.example.test",
                  client: {
                    reactiveQuery: () => Stream.never
                  } as never
                })
            })
          )
          const layer = Layer.merge(
            ProjectsQuery.makeLayerConvex().pipe(Layer.provide(fakeConvex)),
            Query.layer().pipe(Layer.provideMerge(TestHost.layer()))
          )
          const first = yield* Effect.gen(function*() {
            const service = yield* ProjectsQuery
            return yield* service({ refresh: 0, teamId: null }).pipe(
              Stream.take(1),
              Stream.runCollect
            )
          }).pipe(Effect.provide(layer))

          const items = Array.from(first)
          expect(items).toHaveLength(1)
          expect(items[0]?.projects).toHaveLength(1)
          expect(items[0]?.projects[0]?.id).toBe(proj.id)
        } finally {
          globalThis.fetch = origFetch
        }
      })
  )

  it.effect(
    "Home -> Projects ignores stale localStorage teamId and demo session teamId, keeping Personal dropdown clickable",
    () =>
      Effect.gen(function*() {
        const staleTeamId = "17df8a3c-46cd-4826-bee2-51ad977ebea2"
        writeWorkspaceContextHint({
          activeTeamId: staleTeamId,
          activeProjectId: null,
          activeEnvId: null,
          accountId: "acct_chris"
        })
        const usageTeamIds: Array<string | null | undefined> = []
        let demoStreamOpened = false
        const testLayer = Layer.mergeAll(
          Router.memory({ routes: AppRoute, url: "/" }),
          TestHost.layer(),
          SessionCommandsNoop,
          SessionStream.toLayer(({ sessionId }) => {
            if (sessionId === "demo") demoStreamOpened = true
            return Stream.succeed({
              sessionId,
              seq: 1,
              status: "ready" as const,
              activeTurn: 0,
              title: "Stale demo",
              cwd: "/workspace",
              model: "agent-q/agent-q",
              teamId: staleTeamId,
              messages: [],
              pendingPermit: null,
              todos: [],
              stats: null,
              lastError: null,
              workerPid: null
            })
          }),
          WorkspaceQueriesSsr,
          AuthStatusQuery.toLayer(() =>
            Effect.succeed({
              checked: true,
              authenticated: true,
              signedIn: true,
              isAdmin: false,
              authRequired: false,
              workosEnabled: true,
              accountId: "acct_chris",
              label: "Christopher David",
              email: "chris@openagents.com",
              githubConnected: false,
              githubNeedsReauth: false,
              githubLogin: null,
              githubScopes: []
            })
          ),
          TeamsQuery.toLayer(() => Effect.succeed({ teams: [], pendingInvitations: [], confirmed: true })),
          EnvironmentsQuery.toLayer(() => Effect.succeed({ environments: [], cachedRepos: [] })),
          AccountBalancesQuery.toLayer(() =>
            Stream.concat(Stream.succeed({ balance: null }), Stream.never)
          ),
          ProjectsQuery.toLayer(() =>
            Stream.concat(Stream.succeed({ projects: [], confirmed: true }), Stream.never)
          ),
          UsageSummaryQuery.toLayer(({ teamId }) => {
            usageTeamIds.push(teamId)
            return Effect.succeed({
              updatedAtMs: 0,
              source: "cloud",
              todayTokens: 0,
              todayInputTokens: 0,
              todayOutputTokens: 0,
              todayCachedTokens: 0,
              todayReasoningTokens: 0,
              todayUsdMicros: 0,
              monthUsdMicros: 0,
              lifetimeTokens: 0,
              lifetimeInputTokens: 0,
              lifetimeOutputTokens: 0,
              lifetimeCachedTokens: 0,
              lifetimeReasoningTokens: 0,
              lifetimeUsdMicros: 0,
              activeRuns: 0,
              balanceMicros: 0,
              balanceUsd: 0,
              creditsMicros: 0,
              usdCreditsMicros: 0,
              activeSessionContextPct: 0,
              providers: [],
              paidMsat: 0
            })
          })
        )
        yield* Effect.gen(function*() {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
          yield* TestClock.adjust("200 millis")
          // Clickable Personal dropdown stays visible on Home (never collapses to bare logo)
          yield* play.expect(Locator.testId("dashboard-team-switcher")).toHaveText("Personal")

          yield* play.click(Locator.text("Projects"))
          yield* TestClock.adjust("200 millis")
          // Never opened demo SessionStream on /projects and never sent staleTeamId to usage
          expect(demoStreamOpened).toBe(false)
          expect(usageTeamIds).not.toContain(staleTeamId)
          yield* play.expect(Locator.testId("dashboard-team-switcher")).toHaveText("Personal")
        }).pipe(Effect.provide(testLayer))
      })
  )
})
