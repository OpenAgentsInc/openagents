// @vitest-environment happy-dom
import { Router } from "effect/ui"
import { HtmlPlay, ssr } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { TestClock } from "effect/testing"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import { storyFiles } from "@openagentsinc/ui/library"
import { App } from "../client/App.ts"
import { SessionCommandsNoop } from "../client/commands/SessionCommands.ts"
import { SessionStream } from "../client/queries/SessionStream.ts"
import { WorkspaceQueriesSsr } from "../client/queries/WorkspaceQueries.ts"
import { isLibraryRoute, isUiShowcaseRoute, libraryPropsFromRoute } from "../client/slices/AppTypes.ts"

const layerAt = (url: string) =>
  Layer.mergeAll(
    Router.memory({ routes: AppRoute, url }),
    TestHost.layer(),
    SessionStream.layerSsr,
    WorkspaceQueriesSsr,
    SessionCommandsNoop
  )

describe("Component library route /library (#14429)", () => {
  it("parses /library deep links into shell props", () => {
    const story = AppRoute.LibraryStory({ params: { group: "primitives", component: "badge", story: "matrix" } })
    assert.strictEqual(AppRoute.print(story), "/library/primitives/badge/matrix")
    assert.deepStrictEqual(libraryPropsFromRoute(story), {
      group: "primitives",
      component: "badge",
      story: "matrix"
    })
    assert.deepStrictEqual(libraryPropsFromRoute(AppRoute.Library()), {
      group: null,
      component: null,
      story: null
    })
    assert.isTrue(isLibraryRoute(story))
    assert.isTrue(isUiShowcaseRoute(AppRoute.Library()))
    assert.isFalse(isLibraryRoute(AppRoute.Home()))
  })

  it.effect("renders /library via SSR inside the app, in a fixed viewport with no page scroll", () =>
    Effect.gen(function*() {
      const result = yield* ssr(App, Router.props(AppRoute)).pipe(Effect.provide(layerAt("/library")))
      const first = storyFiles[0]
      assert.isDefined(first)
      assert.include(result.html, "data-testid=\"library-shell\"")
      assert.include(result.html, `data-story="${first?.id}/${first?.stories[0]?.slug}"`)
      assert.include(result.html, "fixed inset-0 overflow-hidden overscroll-none")
      assert.include(result.adopted, "/App/LibraryShell[library-shell]")
      // Darklit only: the library has no theme switch.
      assert.notInclude(result.html, "theme-toggle")
    }))

  it.effect("opens a deep link, edits an arg from the controls and moves between stories", () =>
    Effect.gen(function*() {
      yield* Effect.gen(function*() {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
        yield* TestClock.adjust("20 millis")
        yield* play.expect(Locator.testId("library-title")).toHaveText("Badge")
        yield* play.expect(Locator.testId("library-shell")).toHaveAttribute(
          "data-story",
          "primitives/badge/default"
        )
        yield* play.click(Locator.testId("library-control-size-lg"))
        yield* play.expect(Locator.className("oa-badge")).toHaveAttribute("data-size", "lg")
        yield* play.click(Locator.testId("library-viewport-390"))
        yield* play.expect(Locator.testId("library-canvas")).toHaveAttribute("data-viewport", "390")
        yield* play.expect(Locator.testId("library-nav-badge-matrix")).toHaveAttribute(
          "href",
          "/library/primitives/badge/matrix"
        )
      }).pipe(Effect.provide(layerAt("/library/primitives/badge")))
    }))

  it.effect("renders a matrix deep link as a grid", () =>
    Effect.gen(function*() {
      const result = yield* ssr(App, Router.props(AppRoute)).pipe(
        Effect.provide(layerAt("/library/primitives/badge/matrix"))
      )
      assert.include(result.html, "data-testid=\"library-matrix\"")
      assert.include(result.html, "data-story=\"primitives/badge/matrix\"")
    }))

  it.effect("renders 404 Not Found for retired /ui route after showcase removal", () =>
    Effect.gen(function*() {
      const result = yield* ssr(App, Router.props(AppRoute)).pipe(Effect.provide(layerAt("/ui")))
      assert.notInclude(result.html, "data-testid=\"ui-showcase\"")
      assert.include(result.html, "Not found")
    }))
})
