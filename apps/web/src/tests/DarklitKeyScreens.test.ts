// @vitest-environment happy-dom
import { Router } from "effect/ui"
import { ssr } from "effect/ui/html/testing"
import { TestHost } from "effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import { App } from "../client/App.ts"
import { SessionCommandsNoop } from "../client/commands/SessionCommands.ts"
import { SessionStream } from "../client/queries/SessionStream.ts"
import { WorkspaceQueriesSsr } from "../client/queries/WorkspaceQueries.ts"
import { PUBLIC_PAGES } from "../server/AgentReadyData.ts"
import { renderPublicPageHtml } from "../server/PublicPageHtml.ts"

const clientLayerAt = (url: string) =>
  Layer.mergeAll(
    Router.memory({ routes: AppRoute, url }),
    TestHost.layer(),
    SessionStream.layerSsr,
    WorkspaceQueriesSsr,
    SessionCommandsNoop
  )

const PUBLIC_KEY_PATHS = [
  "/docs",
  "/docs/mcp",
  "/docs/api",
  "/pricing",
  "/privacy",
  "/terms"
] as const

const CLIENT_KEY_ROUTES = [
  "/",
  "/models",
  "/models/pq4a",
  "/playground",
  "/download",
  "/changelog",
  "/login",
  "/chat",
  "/settings",
  "/environments",
  "/teams",
  "/projects",
  "/p",
  "/openagents",
  "/openagents/psionic-ergo",
  "/sarah",
  "/quantum",
  "/library",
  "/library/foundations/ring"
] as const

describe("Darklit key screens contract (#14436 Phase 9.4)", () => {
  it("covers all 25 key screens across public SSR and client shell routes", () => {
    assert.strictEqual(PUBLIC_KEY_PATHS.length + CLIENT_KEY_ROUTES.length, 25)
  })

  for (const pagePath of PUBLIC_KEY_PATHS) {
    it(`public screen ${pagePath} renders Darklit chrome with power mark and zero Sign in copy`, () => {
      const page = PUBLIC_PAGES.find((p) => p.path === pagePath)
      assert.isDefined(page, `Missing PUBLIC_PAGES entry for ${pagePath}`)
      const origin = "https://openagents.com"
      const html = renderPublicPageHtml({
        path: page!.path,
        mdPath: page!.mdPath,
        title: page!.title,
        description: page!.description,
        schemaType: page!.schemaType,
        layout: page!.layout,
        bodyMarkdown: page!.bodyMarkdown(origin),
        origin,
        dateModified: "2026-12-07"
      })
      assert.include(html, 'class="oa-site-header"')
      assert.include(html, 'class="oa-site-login-btn"')
      assert.notMatch(html, /\bSign[ -][Ii]n\b/)
      assert.notInclude(html, 'data-theme="light"')
      assert.include(html, "max-width: 720px")
    })
  }

  for (const route of CLIENT_KEY_ROUTES) {
    it.effect(`client screen ${route} SSRs cleanly in Darklit without light mode or Sign in copy`, () =>
      Effect.gen(function*() {
        const result = yield* ssr(App, Router.props(AppRoute)).pipe(Effect.provide(clientLayerAt(route)))
        assert.isAbove(result.html.length, 100)
        assert.notInclude(result.html, 'data-theme="light"')
        assert.notMatch(result.html, /\bSign[ -][Ii]n\b/)
      }))
  }
})
