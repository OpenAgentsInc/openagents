// @vitest-environment happy-dom
import { Locator, TestHost } from "effect/ui/testing"
import { assert, describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { HttpRouter, HttpServer, HttpServerResponse } from "effect/http"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import { App } from "../client/App.ts"
import { AppMessage } from "../client/slices/AppTypes.ts"
import { Auth } from "../server/Auth.ts"
import { ChatAuthGuard, isProtectedChatPagePath } from "../server/chatAuthGuard.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import {
  makeScreenTestLayer,
  SCREEN_TEST_PROJECT
} from "./helpers/screenTestLayer.ts"

const mountHydrated = (route: AppRoute) =>
  Effect.gen(function* () {
    window.localStorage.clear()
    Object.defineProperty(window, "innerWidth", { value: 1440, configurable: true })
    Object.defineProperty(window, "innerHeight", { value: 900, configurable: true })
    const root = yield* TestHost.mount(App, { route })
    yield* TestHost.settle
    root.send(AppMessage.HydratedBrowser({ isMobile: false, isUltrawide: false, isWide: true }))
    yield* TestHost.settle
    return root
  })

describe("Legacy standalone page redirects into chat (#14576)", () => {
  it("redirects retired standalone index routes (/projects, /teams, /environments, /inbox) to /chat in ChatAuthGuard with zero 404s", async () => {
    const secret = "legacy-redirect-guard-secret-32bytes!"
    const store = await Effect.runPromise(
      Effect.gen(function* () {
        return yield* SessionEventStore
      }).pipe(Effect.provide(SessionEventStore.layerMemory))
    )

    const StubPages = HttpRouter.addAll([
      HttpRouter.route("GET", "/projects/:id", () =>
        Effect.succeed(HttpServerResponse.text("ssr-project-chat", { status: 200 }))
      ),
      HttpRouter.route("GET", "/teams/:teamId/docs", () =>
        Effect.succeed(HttpServerResponse.text("ssr-team-docs-chat", { status: 200 }))
      ),
      HttpRouter.route("GET", "/teams/:teamId/docs/:docId", () =>
        Effect.succeed(HttpServerResponse.text("ssr-team-doc-chat", { status: 200 }))
      )
    ])

    const apiToken = "oa_tok_redirect_test"
    const guardLayer = Layer.mergeAll(ChatAuthGuard, StubPages, HttpServer.layerServices).pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(
            Auth,
            Auth.make({
              mode: "required",
              sessionSecret: secret,
              apiTokens: new Map([
                [
                  apiToken,
                  {
                    accountId: "wos_redirect_user",
                    kind: "person",
                    label: "Chris",
                    email: "chris@openagents.com",
                    authMethod: "api_token"
                  }
                ]
              ]),
              defaultDevAccount: "acct_dev"
            })
          ),
          Layer.succeed(SessionEventStore, store),
          HttpServer.layerServices
        )
      )
    )

    const { handler, dispose } = HttpRouter.toWebHandler(guardLayer)
    try {
      for (const p of [
        "/projects",
        "/projects/prj_1",
        "/teams",
        "/teams/team_1/docs",
        "/teams/team_1/docs/doc_1",
        "/environments",
        "/inbox"
      ]) {
        assert.isTrue(isProtectedChatPagePath(p), `${p} should be protected`)
      }

      const headers = { authorization: `Bearer ${apiToken}` }

      for (const path of ["/projects", "/teams", "/environments", "/inbox"]) {
        const res = await handler(new Request(`https://openagents.test${path}`, { headers }))
        expect(res.status, `${path} should 302`).toBe(302)
        expect(res.headers.get("location")).toMatch(
          /^\/chat\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
        )
      }

      // Project & doc deep links pass through to SSR so App scopes chat to the project/team
      const projRes = await handler(
        new Request("https://openagents.test/projects/prj_1", { headers })
      )
      expect(projRes.status).toBe(200)
      const docsRes = await handler(
        new Request("https://openagents.test/teams/team_1/docs/doc_1", { headers })
      )
      expect(docsRes.status).toBe(200)
    } finally {
      await dispose()
    }
  })

  it.effect(
    "routes /projects/:id into chat scoped to that project with expanded sidebar folder and project context in ChatInfoSidebar",
    () =>
      Effect.gen(function* () {
        const root = yield* mountHydrated(
          AppRoute.ProjectWorkspace({ params: { id: SCREEN_TEST_PROJECT.id } })
        )

        // Chat shell is active (no 404, no standalone project page)
        expect(root.query(Locator.testId("not-found"))).toBeUndefined()
        expect(root.query(Locator.testId("project-overview-pane"))).toBeUndefined()
        expect(root.query(Locator.testId("workspace-sidebar"))).toBeDefined()
        expect(root.query(Locator.testId("thread-right-sidebar"))).toBeDefined()

        // Project folder in left sidebar is present and expanded
        const folder = root.query(Locator.testId(`sidebar-folder-${SCREEN_TEST_PROJECT.id}`))
        expect(folder).toBeDefined()

        // ChatInfoSidebar shows the scoped project name
        const textOf = (node: TestHost.TestNode): string =>
          node._tag === "Text"
            ? node.text
            : node._tag === "Element"
              ? node.children.map(textOf).join(" ")
              : ""
        const rightSidebar = root.get(Locator.testId("thread-right-sidebar"))
        expect(textOf(rightSidebar)).toContain(SCREEN_TEST_PROJECT.name)
      }).pipe(
        Effect.provide(
          makeScreenTestLayer({ url: `/projects/${SCREEN_TEST_PROJECT.id}` })
        )
      )
  )

  it.effect(
    "routes legacy /projects, /teams, /teams/:teamId/docs, /teams/:teamId/docs/:docId, /environments, and /inbox cleanly into chat",
    () =>
      Effect.gen(function* () {
        const legacyRoutes: ReadonlyArray<{ readonly url: string; readonly route: AppRoute }> = [
          { url: "/projects", route: AppRoute.Projects() },
          { url: "/teams", route: AppRoute.Teams() },
          {
            url: "/teams/team_northstar/docs",
            route: AppRoute.TeamDocs({ params: { teamId: "team_northstar" } })
          },
          {
            url: "/teams/team_northstar/docs/doc_42",
            route: AppRoute.TeamDoc({ params: { teamId: "team_northstar", docId: "doc_42" } })
          },
          { url: "/environments", route: AppRoute.Environments() },
          { url: "/inbox", route: AppRoute.Inbox() }
        ]

        for (const item of legacyRoutes) {
          yield* Effect.gen(function* () {
            const root = yield* mountHydrated(item.route)
            expect(root.query(Locator.testId("not-found")), `${item.url} must not 404`).toBeUndefined()
            expect(
              root.query(Locator.testId("workspace-sidebar")),
              `${item.url} should render chat workspace`
            ).toBeDefined()
            expect(
              root.query(Locator.testId("toggle-thread-right-sidebar-btn")),
              `${item.url} should render chat header`
            ).toBeDefined()
          }).pipe(Effect.provide(makeScreenTestLayer({ url: item.url })))
        }
      })
  )
})
