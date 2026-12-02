// @vitest-environment happy-dom
import { Router } from "effect/ui"
import { ssr } from "effect/ui/html/testing"
import { TestHost } from "effect/ui/testing"
import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { App } from "../client/App.ts"
import { SessionCommandsNoop } from "../client/commands/SessionCommands.ts"
import {
  PublicGraphQuery,
  PublicProjectQuery,
  PublicTeamQuery
} from "../client/queries/PublicProjectQueries.ts"
import { SessionStream } from "../client/queries/SessionStream.ts"
import { WorkspaceQueriesSsr } from "../client/queries/WorkspaceQueries.ts"
import { DesktopQueriesWeb } from "../client/queries/DesktopQueries.ts"
import { DiagnosticsQueriesSsr } from "../client/queries/DiagnosticsQueries.ts"
import { ProviderAccountQueriesSsr } from "../client/queries/ProviderAccountQueries.ts"
import { RuntimeQueriesSsr } from "../client/queries/RuntimeQueries.ts"
import { BrowserSessionQueriesSsr } from "../client/queries/BrowserSessionQueries.ts"
import { ConsumerAppsQueriesSsr } from "../client/queries/ConsumerAppQueries.ts"
import { BriefingsQueriesSsr } from "../client/queries/BriefingQueries.ts"
import { SovereignIdentityQueriesSsr } from "../client/queries/SovereignIdentityQueries.ts"
import { MobilePushQueriesSsr } from "../client/queries/MobilePushQueries.ts"
import { SourceControlQueriesSsr } from "../client/queries/SourceControlQueries.ts"
import { PlatformCapabilitiesQuery } from "../client/services/PlatformCapabilities.ts"
import { Auth } from "../server/Auth.ts"
import { ChatAuthGuard, isProtectedChatPagePath } from "../server/chatAuthGuard.ts"
import { PublicProjectService } from "../server/PublicProjectService.ts"
import { PublicProjectRoutes } from "../server/routes/publicProjectRoutes.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"
import { CANONICAL_ERGO_PROJECT_SLUG } from "@openagentsinc/shared/public-projects.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"

const makePublicServerTestHarness = () => {
  const store = TeamProjectStore.makeMemory()
  const storeLayer = Layer.succeed(TeamProjectStore, store)
  const serviceLayer = PublicProjectService.layerLive.pipe(Layer.provide(storeLayer))
  const authLayer = Layer.succeed(
    Auth,
    Auth.make({
      mode: "required",
      sessionSecret: "test-secret-0123456789abcdef0123456789abcdef",
      apiTokens: new Map(),
      defaultDevAccount: "dev"
    })
  )

  const appLayer = Layer.mergeAll(ChatAuthGuard, PublicProjectRoutes).pipe(
    Layer.provide(Layer.mergeAll(serviceLayer, authLayer, HttpServer.layerServices))
  )

  const web = HttpRouter.toWebHandler(appLayer)
  return { store, service: PublicProjectService.make(store), ...web }
}

describe("Public Teams & Public Follow-Along Projects", () => {
  it("keeps /projects protected while leaving /p and /openagents public", () => {
    expect(isProtectedChatPagePath("/projects")).toBe(true)
    expect(isProtectedChatPagePath("/projects/abc")).toBe(true)
    expect(isProtectedChatPagePath("/p")).toBe(false)
    expect(isProtectedChatPagePath("/p/openagents/psionic-ergo")).toBe(false)
    expect(isProtectedChatPagePath("/openagents")).toBe(false)
    expect(isProtectedChatPagePath("/openagents/psionic-ergo")).toBe(false)
  })

  it.effect(
    "serves unauthenticated public graph, team, Ergo project, and index.md even under auth.mode=required",
    () =>
      Effect.gen(function*() {
        const harness = makePublicServerTestHarness()
        try {
          const graphRes = yield* Effect.promise(() =>
            harness.handler(new Request("http://localhost/api/public/graph"))
          )
          expect(graphRes.status).toBe(200)
          expect(graphRes.headers.get("cache-control")).toContain("public")
          const graphBody = (yield* Effect.promise(() => graphRes.json())) as {
            teams: Array<{ slug: string }>
            projects: Array<{ slug: string }>
            nodes: Array<{ id: string }>
            edges: Array<{ id: string }>
          }
          expect(graphBody.teams.some((t) => t.slug === "openagents")).toBe(true)
          expect(graphBody.projects.some((p) => p.slug === CANONICAL_ERGO_PROJECT_SLUG)).toBe(true)
          expect(graphBody.nodes.length).toBeGreaterThan(5)
          expect(graphBody.edges.length).toBeGreaterThan(4)

          const teamRes = yield* Effect.promise(() =>
            harness.handler(new Request("http://localhost/api/public/teams/openagents"))
          )
          expect(teamRes.status).toBe(200)
          const teamBody = (yield* Effect.promise(() => teamRes.json())) as {
            team: { slug: string; name: string }
            projects: Array<{ slug: string }>
          }
          expect(teamBody.team.slug).toBe("openagents")
          expect(teamBody.projects.some((p) => p.slug === CANONICAL_ERGO_PROJECT_SLUG)).toBe(true)

          const ergoRes = yield* Effect.promise(() =>
            harness.handler(
              new Request("http://localhost/api/public/teams/openagents/projects/psionic-ergo")
            )
          )
          expect(ergoRes.status).toBe(200)
          const ergoRaw = yield* Effect.promise(() => ergoRes.text())
          // Strict security invariant: zero private fields leaked
          expect(ergoRaw).not.toContain("ownerAccountId")
          expect(ergoRaw).not.toContain("coordinatorConversationId")
          expect(ergoRaw).not.toContain("dailyBudgetUsd")
          expect(ergoRaw).not.toContain("maxThreadCostUsd")

          const ergo = JSON.parse(ergoRaw) as {
            project: { slug: string; name: string; license: string }
            milestones: Array<{ key: string; status: string; issueNumber?: number }>
            issues: Array<{ number: number }>
            commits: Array<{ shortSha: string }>
            buildRuns: Array<{ id: string }>
          }
          expect(ergo.project.slug).toBe("psionic-ergo")
          expect(ergo.project.license).toBe("Apache-2.0")
          expect(ergo.milestones.find((m) => m.key === "milestone-a")?.status).toBe("completed")
          expect(ergo.milestones.find((m) => m.key === "milestone-b")?.status).toBe("completed")
          expect(ergo.milestones.find((m) => m.key === "milestone-c")?.status).toBe("completed")
          expect(ergo.milestones.find((m) => m.key === "milestone-d")?.status).toBe("completed")
          expect(ergo.milestones.find((m) => m.key === "follow-up")?.status).toBe("active")
          expect(ergo.issues.some((i) => i.number === 14246)).toBe(true)
          expect(ergo.issues.some((i) => i.number === 14247)).toBe(true)
          expect(ergo.commits.some((c) => c.shortSha.startsWith("c275b28d0f"))).toBe(true)
          expect(ergo.buildRuns.length).toBeGreaterThanOrEqual(4)

          const mdRes = yield* Effect.promise(() =>
            harness.handler(new Request("http://localhost/openagents/psionic-ergo/index.md"))
          )
          expect(mdRes.status).toBe(200)
          expect(mdRes.headers.get("content-type")).toContain("text/markdown")
          const mdText = yield* Effect.promise(() => mdRes.text())
          expect(mdText).toContain("# Psionic: Amazon Ergo 1.1T Support")
          expect(mdText).toContain("35d14b0342")
          expect(mdText).toContain("#14247")

          const dirMdRes = yield* Effect.promise(() =>
            harness.handler(new Request("http://localhost/p/index.md"))
          )
          expect(dirMdRes.status).toBe(200)
          const dirMdText = yield* Effect.promise(() => dirMdRes.text())
          expect(dirMdText).toContain("# OpenAgents Public Projects")
          expect(dirMdText).toContain("/openagents/psionic-ergo")
        } finally {
          yield* Effect.promise(() => harness.dispose())
        }
      })
  )

  it.effect(
    "enforces strict double opt-in (team.visibility=public AND project.visibility=public) and redacts private fields",
    () =>
      Effect.gen(function*() {
        const harness = makePublicServerTestHarness()
        try {
          // 1. Private team with a "public" project MUST NEVER leak
          const privateTeam = yield* harness.store.createTeam(
            "acct_secret_owner",
            { name: "Secret R&D", visibility: "private" },
            { email: "secret@private.invalid", displayName: "Secret Owner" }
          )
          yield* harness.store.upsertProject("acct_secret_owner", {
            teamId: privateTeam.id,
            name: "Classified Project",
            slug: "classified-proj",
            visibility: "public",
            instructions: "TOP_SECRET_COORDINATOR_PROMPT",
            dailyBudgetUsd: 9999
          })

          // 2. Public team with BOTH a private/team project AND a public project
          const publicTeam = yield* harness.store.createTeam(
            "acct_public_owner",
            {
              name: "Frontier Lab",
              description: "Public robotics & kernels lab",
              visibility: "public"
            },
            { email: "founder@frontier.invalid", displayName: "Founder" }
          )
          yield* harness.store.upsertProject("acct_public_owner", {
            teamId: publicTeam.id,
            name: "Internal Payroll",
            slug: "internal-payroll",
            visibility: "team",
            instructions: "INTERNAL_SECRET_INSTR"
          })
          yield* harness.store.upsertProject("acct_public_owner", {
            teamId: publicTeam.id,
            name: "Open Kernel Bench",
            slug: "open-kernel-bench",
            visibility: "public",
            githubRepo: "OpenAgentsInc/openagents",
            publicSummary: "Public benchmark harness for GPU kernels.",
            instructions: "NEVER_LEAK_THIS_PROMPT_TO_PUBLIC",
            dailyBudgetUsd: 250
          })

          // Verify private team returns 404
          const privTeamRes = yield* Effect.promise(() =>
            harness.handler(new Request(`http://localhost/api/public/teams/${privateTeam.slug}`))
          )
          expect(privTeamRes.status).toBe(404)

          // Verify private/team project inside public team returns 404
          const teamProjRes = yield* Effect.promise(() =>
            harness.handler(
              new Request(
                `http://localhost/api/public/teams/${publicTeam.slug}/projects/internal-payroll`
              )
            )
          )
          expect(teamProjRes.status).toBe(404)

          // Verify double-opt-in public project returns 200 with zero leaked secrets/emails/prompts
          const pubProjRes = yield* Effect.promise(() =>
            harness.handler(
              new Request(
                `http://localhost/api/public/teams/${publicTeam.slug}/projects/open-kernel-bench`
              )
            )
          )
          expect(pubProjRes.status).toBe(200)
          const raw = yield* Effect.promise(() => pubProjRes.text())
          expect(raw).toContain("Open Kernel Bench")
          expect(raw).not.toContain("NEVER_LEAK_THIS_PROMPT_TO_PUBLIC")
          expect(raw).not.toContain("INTERNAL_SECRET_INSTR")
          expect(raw).not.toContain("TOP_SECRET_COORDINATOR_PROMPT")
          expect(raw).not.toContain("founder@frontier.invalid")
          expect(raw).not.toContain("acct_public_owner")
          expect(raw).not.toContain("250")
        } finally {
          yield* Effect.promise(() => harness.dispose())
        }
      })
  )

  it.effect(
    "SSRs /openagents/psionic-ergo and /p with full Institute Noir UI without authentication",
    () =>
      Effect.gen(function*() {
        const store = TeamProjectStore.makeMemory()
        const publicService = PublicProjectService.make(store)
        const ssrPublicQueries = Layer.mergeAll(
          PublicGraphQuery.toLayer(({ teamSlug, focusProjectSlug }) =>
            publicService.getGraph({ teamSlug, focusProjectSlug }).pipe(
              Effect.mapError((err) => ({
                _tag: "PublicProjectQueryError" as const,
                status: err.status,
                message: err.message
              }))
            )
          ),
          PublicTeamQuery.toLayer(({ teamSlug }) =>
            publicService.getTeam(teamSlug).pipe(
              Effect.mapError((err) => ({
                _tag: "PublicProjectQueryError" as const,
                status: err.status,
                message: err.message
              })),
              Effect.flatMap((detail) =>
                detail
                  ? Effect.succeed(detail)
                  : Effect.fail({
                      _tag: "PublicProjectQueryError" as const,
                      status: 404,
                      message: "Not found"
                    })
              )
            )
          ),
          PublicProjectQuery.toLayer(({ teamSlug, projectSlug }) =>
            publicService.getProject(teamSlug, projectSlug).pipe(
              Effect.mapError((err) => ({
                _tag: "PublicProjectQueryError" as const,
                status: err.status,
                message: err.message
              })),
              Effect.flatMap((detail) =>
                detail
                  ? Effect.succeed(detail)
                  : Effect.fail({
                      _tag: "PublicProjectQueryError" as const,
                      status: 404,
                      message: "Not found"
                    })
              )
            )
          )
        )

        const baseLayers = Layer.mergeAll(
          TestHost.layer(),
          SessionStream.layerSsr,
          WorkspaceQueriesSsr,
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
          PlatformCapabilitiesQuery.layerSsr,
          ssrPublicQueries,
          SessionCommandsNoop
        )

        const ergoSsr = yield* ssr(App, Router.props(AppRoute)).pipe(
          Effect.provide(
            Layer.mergeAll(
              Router.memory({ routes: AppRoute, url: "/openagents/psionic-ergo" }),
              baseLayers
            )
          )
        )
        expect(ergoSsr.html).toContain("Psionic: Amazon Ergo 1.1T Support")
        expect(ergoSsr.html).toContain("1.1T / 55B")
        expect(ergoSsr.html).toContain("4 / 5 SHIPPED")
        expect(ergoSsr.html).toContain("Milestone D")
        expect(ergoSsr.html).toContain("#14247")
        expect(ergoSsr.html).toContain("c275b28d0f")
        expect(ergoSsr.html).toContain("public-graph-3d-host")

        const dirSsr = yield* ssr(App, Router.props(AppRoute)).pipe(
          Effect.provide(
            Layer.mergeAll(
              Router.memory({ routes: AppRoute, url: "/p" }),
              baseLayers
            )
          )
        )
        expect(dirSsr.html).toContain("Follow OpenAgents Engineering Live")
        expect(dirSsr.html).toContain("Psionic: Amazon Ergo 1.1T Support")
      })
  )
})
