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
import { makeScreenTestLayer } from "./helpers/screenTestLayer.ts"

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
  it("redirects retired standalone routes (/teams, /projects, /teams/:id/docs, /environments, /inbox) to /chat in ChatAuthGuard", async () => {
    const secret = "legacy-redirect-guard-secret-32bytes!"
    const store = await Effect.runPromise(
      Effect.gen(function* () {
        return yield* SessionEventStore
      }).pipe(Effect.provide(SessionEventStore.layerMemory))
    )

    const StubPages = HttpRouter.addAll([
      HttpRouter.route("GET", "/projects", () =>
        Effect.succeed(HttpServerResponse.text("ssr-projects-index", { status: 200 }))
      ),
      HttpRouter.route("GET", "/projects/:id", () =>
        Effect.succeed(HttpServerResponse.text("ssr-project-workspace", { status: 200 }))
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
                    authMethod: "bearer"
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

      for (const path of [
        "/teams",
        "/environments",
        "/inbox",
        "/projects",
        "/projects/prj_1",
        "/teams/team_1/docs",
        "/teams/team_1/docs/doc_1"
      ]) {
        const res = await handler(new Request(`https://openagents.test${path}`, { headers }))
        expect(res.status, `${path} should 302`).toBe(302)
        expect(res.headers.get("location")).toMatch(
          /^\/chat\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
        )
      }
    } finally {
      await dispose()
    }
  })

  it.effect(
    "routes legacy /teams, /environments, and /inbox cleanly into chat",
    () =>
      Effect.gen(function* () {
        const legacyRoutes: ReadonlyArray<{ readonly url: string; readonly route: AppRoute }> = [
          { url: "/teams", route: AppRoute.Teams() },
          { url: "/environments", route: AppRoute.Environments() },
          { url: "/inbox", route: AppRoute.Inbox() }
        ]

        for (const item of legacyRoutes) {
          yield* Effect.gen(function* () {
            const root = yield* mountHydrated(item.route)
            expect(root.query(Locator.testId("not-found")), `${item.url} must not 404`).toBeUndefined()
            expect(
              root.query(Locator.testId("chat-workspace-dashboard")),
              `${item.url} should render chat workspace`
            ).toBeDefined()
            expect(
              root.query(Locator.testId("dashboard-sidebar-toggle")),
              `${item.url} should render sidebar toggle`
            ).toBeDefined()
          }).pipe(Effect.provide(makeScreenTestLayer({ url: item.url })))
        }
      })
  )
})
