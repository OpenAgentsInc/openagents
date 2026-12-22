// @vitest-environment happy-dom
import { Router } from "effect/ui"
import { ssr } from "effect/ui/html/testing"
import { TestHost } from "effect/ui/testing"
import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import {
  CANONICAL_OPENAGENTS_TEAM_ID,
  CANONICAL_ZEALOT_PROJECT_ID,
  CANONICAL_ZEALOT_PROJECT_SLUG
} from "@openagentsinc/shared/public-projects.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import { App } from "../client/App.ts"
import { SessionCommandsNoop } from "../client/commands/SessionCommands.ts"
import { SessionStream } from "../client/queries/SessionStream.ts"
import { WorkspaceQueriesSsr } from "../client/queries/WorkspaceQueries.ts"
import { Auth } from "../server/Auth.ts"
import { isProtectedChatPagePath, makeChatAuthGuard } from "../server/chatAuthGuard.ts"
import { PublicProjectService } from "../server/PublicProjectService.ts"
import { ProjectsRoutes } from "../server/routes/projectsRoutes.ts"
import { PublicProjectRoutes } from "../server/routes/publicProjectRoutes.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"

const TEST_ACCOUNT = "acct_zealot_owner"

const makePublicServerTestHarness = () => {
  const store = TeamProjectStore.makeMemory()
  const storeLayer = Layer.succeed(TeamProjectStore, store)
  const serviceLayer = PublicProjectService.layerLive.pipe(Layer.provide(storeLayer))
  const authLayer = Layer.succeed(
    Auth,
    Auth.make({
      mode: "required",
      sessionSecret: "test-secret-0123456789abcdef0123456789abcdef",
      apiTokens: new Map([
        [
          "zealot-test-token",
          {
            accountId: TEST_ACCOUNT,
            kind: "person",
            label: "Zealot Owner",
            email: "chris@openagents.com",
            authMethod: "bearer"
          }
        ]
      ]),
      defaultDevAccount: TEST_ACCOUNT
    })
  )

  const appLayer = Layer.mergeAll(
    makeChatAuthGuard({ simpleDec14LaunchDefault: true }),
    ProjectsRoutes,
    PublicProjectRoutes
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        serviceLayer,
        storeLayer,
        authLayer,
        SessionEventStore.layerMemory,
        HttpServer.layerServices
      )
    )
  )

  const web = HttpRouter.toWebHandler(appLayer)
  return { store, service: PublicProjectService.make(store), ...web }
}

describe("Public Projects & /openagents/psionic-zealot (#15001)", () => {
  it("keeps /projects protected while leaving /p and /openagents public", () => {
    expect(isProtectedChatPagePath("/projects")).toBe(true)
    expect(isProtectedChatPagePath("/projects/abc")).toBe(true)
    expect(isProtectedChatPagePath("/p")).toBe(false)
    expect(isProtectedChatPagePath("/p/zealots")).toBe(false)
    expect(isProtectedChatPagePath("/p/openagents/psionic-zealot")).toBe(false)
    expect(isProtectedChatPagePath("/openagents")).toBe(false)
    expect(isProtectedChatPagePath("/openagents/psionic-zealot")).toBe(false)
  })

  it.effect(
    "serves unauthenticated /api/public/projects/graph, team, psionic-zealot detail, /p/zealots redirect, and index.md under simpleDec14Launch + auth.mode=required",
    () =>
      Effect.gen(function*() {
        const harness = makePublicServerTestHarness()
        try {
          const graphRes = yield* Effect.promise(() =>
            harness.handler(new Request("http://localhost/api/public/projects/graph"))
          )
          expect(graphRes.status).toBe(200)
          const graphBody = (yield* Effect.promise(() => graphRes.json())) as {
            teams: Array<{ slug: string }>
            projects: Array<{ slug: string }>
            featuredProjectPath: string
          }
          expect(graphBody.teams.some((t) => t.slug === "openagents")).toBe(true)
          expect(graphBody.projects[0]?.slug).toBe(CANONICAL_ZEALOT_PROJECT_SLUG)
          expect(graphBody.featuredProjectPath).toBe("/openagents/psionic-zealot")

          const projRes = yield* Effect.promise(() =>
            harness.handler(
              new Request("http://localhost/api/public/teams/openagents/projects/psionic-zealot")
            )
          )
          expect(projRes.status).toBe(200)
          const projBody = (yield* Effect.promise(() => projRes.json())) as {
            project: { id: string; slug: string; milestonesTotal: number }
            milestones: Array<{ key: string }>
            telemetry: Array<{ label: string; value: string }>
          }
          expect(projBody.project.id).toBe(CANONICAL_ZEALOT_PROJECT_ID)
          expect(projBody.project.milestonesTotal).toBe(6)
          expect(projBody.milestones.map((m) => m.key)).toEqual([
            "m0-decontam-bpe",
            "m1-stage1-pretrain",
            "m2-stage2-midtrain",
            "m3-teacher-adversarial",
            "m4-distill-qat",
            "m5-runtime-tb-ship"
          ])
          expect(projBody.telemetry.length).toBe(4)
          expect(
            (projBody as unknown as { zealotTraining?: { stage1CompletedSteps: number; stage2TotalSteps: number } })
              .zealotTraining
          ).toMatchObject({
            stage1CompletedSteps: 47684,
            stage2TotalSteps: 7153
          })

          const mdRes = yield* Effect.promise(() =>
            harness.handler(new Request("http://localhost/openagents/psionic-zealot/index.md"))
          )
          expect(mdRes.status).toBe(200)
          expect(mdRes.headers.get("content-type")).toContain("text/markdown")
          const mdText = yield* Effect.promise(() => mdRes.text())
          expect(mdText).toContain("# Psionic Zealot v1")
          expect(mdText).toContain("OpenAgentsInc/psionic#1293")
          expect(mdText).toContain("Live Pretraining & 4K Mid-Training Run")
          expect(mdText).toContain("Pretraining Uncensored")

          const aliasRedirect = yield* Effect.promise(() =>
            harness.handler(new Request("http://localhost/p/zealots", { redirect: "manual" }))
          )
          expect(aliasRedirect.status).toBe(302)
          expect(aliasRedirect.headers.get("location")).toBe("/openagents/psionic-zealot")
        } finally {
          yield* Effect.promise(() => harness.dispose())
        }
      })
  )

  it.effect(
    "supports authenticated POST /api/projects and PATCH /api/projects/:id updating visibility, milestones, and live telemetry",
    () =>
      Effect.gen(function*() {
        const harness = makePublicServerTestHarness()
        try {
          const team = yield* harness.store.createTeam(TEST_ACCOUNT, {
            name: "OpenAgents",
            visibility: "public"
          })
          expect(team.slug).toBe("openagents")

          const authHeaders = {
            authorization: "Bearer zealot-test-token",
            "content-type": "application/json"
          }

          const createRes = yield* Effect.promise(() =>
            harness.handler(
              new Request("http://localhost/api/projects", {
                method: "POST",
                headers: authHeaders,
                body: JSON.stringify({
                  id: CANONICAL_ZEALOT_PROJECT_ID,
                  teamId: team.id,
                  slug: CANONICAL_ZEALOT_PROJECT_SLUG,
                  name: "Psionic Zealot v1",
                  visibility: "public",
                  statusLabel: "M1 Active · Step 12,000 / 47,684",
                  githubRepo: "OpenAgentsInc/openagents",
                  companionRepos: ["OpenAgentsInc/psionic"],
                  telemetry: [
                    {
                      label: "Stage-1 Loss",
                      value: "1.842",
                      detail: "Step 12,000 · Dion3 TPU v6e-8",
                      tone: "success"
                    }
                  ]
                })
              })
            )
          )
          expect(createRes.status).toBe(201)

          const patchRes = yield* Effect.promise(() =>
            harness.handler(
              new Request(`http://localhost/api/projects/${CANONICAL_ZEALOT_PROJECT_ID}`, {
                method: "PATCH",
                headers: authHeaders,
                body: JSON.stringify({
                  statusLabel: "M1 Active · Step 24,000 / 47,684",
                  telemetry: [
                    {
                      label: "Stage-1 Loss",
                      value: "1.611",
                      detail: "Step 24,000 · ECE 0.014",
                      tone: "success"
                    }
                  ]
                })
              })
            )
          )
          expect(patchRes.status).toBe(200)

          const detailRes = yield* Effect.promise(() =>
            harness.handler(
              new Request("http://localhost/api/public/teams/openagents/projects/psionic-zealot")
            )
          )
          expect(detailRes.status).toBe(200)
          const detailBody = (yield* Effect.promise(() => detailRes.json())) as {
            project: { statusLabel: string; teamId: string }
            telemetry: Array<{ label: string; value: string }>
          }
          expect(detailBody.project.statusLabel).toBe("M1 Active · Step 24,000 / 47,684")
          expect(detailBody.telemetry[0]?.value).toBe("1.611")
          expect(CANONICAL_OPENAGENTS_TEAM_ID.length).toBeGreaterThan(10)
        } finally {
          yield* Effect.promise(() => harness.dispose())
        }
      })
  )

  it.effect("SSR renders /openagents/psionic-zealot with milestones, telemetry, and ZealotEvalWorkbench", () =>
    Effect.gen(function*() {
      const layer = Layer.mergeAll(
        Router.memory({ routes: AppRoute, url: "/openagents/psionic-zealot" }),
        TestHost.layer(),
        SessionStream.layerSsr,
        WorkspaceQueriesSsr,
        SessionCommandsNoop
      )
      const rendered = yield* ssr(App, Router.props(AppRoute)).pipe(Effect.provide(layer))
      expect(rendered.html).toContain("Psionic Zealot v1")
      expect(rendered.html).toContain("data-testid=\"public-project-telemetry\"")
      expect(rendered.html).toContain("data-testid=\"public-project-milestones\"")
      expect(rendered.html).toContain("data-testid=\"zealot-training-explorer\"")
      expect(rendered.html).toContain("data-testid=\"zealot-eval-workbench\"")
      expect(rendered.html).toContain("/openagents/psionic-zealot/index.md")
    })
  )
})
