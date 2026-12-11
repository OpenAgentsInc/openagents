// @vitest-environment happy-dom
import { Router } from "effect/ui"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { TestClock } from "effect/testing"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import { App } from "../client/App.ts"
import { AppMessage } from "../client/slices/AppTypes.ts"
import {
  makeScreenTestLayer,
  SCREEN_TEST_TEAM
} from "./helpers/screenTestLayer.ts"

const textOf = (node: TestHost.TestNode): string =>
  node._tag === "Text"
    ? node.text
    : node._tag === "Element"
      ? node.children.map(textOf).join(" ")
      : ""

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

describe("Team switcher & Team Docs workspace regressions", () => {
  it.effect(
    "switching between Team and Personal via bottom-left account menu updates the trigger label on every switch",
    () =>
      Effect.gen(function* () {
        window.localStorage.clear()
        Object.defineProperty(window, "innerWidth", { value: 1440, configurable: true })
        Object.defineProperty(window, "innerHeight", { value: 900, configurable: true })

        const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
        yield* TestClock.adjust("50 millis")

        yield* play
          .expect(Locator.testId("sidebar-account-menu-trigger"))
          .toHaveText(new RegExp(SCREEN_TEST_TEAM.name))

        // Switch Team -> Personal
        yield* play.click(Locator.testId("sidebar-account-menu-trigger"))
        yield* TestClock.adjust("30 millis")
        yield* play.click(Locator.testId("account-menu-workspace-personal"))
        yield* TestClock.adjust("50 millis")

        yield* play
          .expect(Locator.testId("sidebar-account-menu-trigger"))
          .toHaveText(/Elena Vance/)

        // Switch Personal -> Team
        yield* play.click(Locator.testId("sidebar-account-menu-trigger"))
        yield* TestClock.adjust("30 millis")
        yield* play.click(Locator.testId(`account-menu-workspace-${SCREEN_TEST_TEAM.id}`))
        yield* TestClock.adjust("50 millis")

        yield* play
          .expect(Locator.testId("sidebar-account-menu-trigger"))
          .toHaveText(new RegExp(SCREEN_TEST_TEAM.name))
      }).pipe(
        Effect.provide(
          makeScreenTestLayer({
            url: "/chat/11111111-1111-4111-8111-111111111111"
          })
        )
      )
  )

  it.effect(
    "renders a live Docs index in sidebar nav and opens /teams/:teamId/docs without a blank page",
    () =>
      Effect.gen(function* () {
        const root = yield* mountHydrated(
          AppRoute.TeamDocs({ params: { teamId: SCREEN_TEST_TEAM.id } })
        )

        expect(root.query(Locator.testId("not-found"))).toBeUndefined()
        expect(root.query(Locator.testId("sidebar-docs-nav"))).toBeDefined()
        expect(root.query(Locator.testId("team-docs-page"))).toBeDefined()
        expect(textOf(root.get(Locator.testId("workspace-header-title")))).toContain("Docs")
      }).pipe(
        Effect.provide(
          makeScreenTestLayer({
            url: `/teams/${SCREEN_TEST_TEAM.id}/docs`
          })
        )
      )
  )

  it.effect(
    "opens a direct /teams/:teamId/docs/:docId link on TeamDocsPage instead of redirecting to an empty chat",
    () =>
      Effect.gen(function* () {
        const root = yield* mountHydrated(
          AppRoute.TeamDoc({
            params: { teamId: SCREEN_TEST_TEAM.id, docId: "doc_9f685450e0d64468a859bc410de70241" }
          })
        )

        expect(root.query(Locator.testId("not-found"))).toBeUndefined()
        expect(root.get(Locator.testId("team-docs-page"))).toBeDefined()
      }).pipe(
        Effect.provide(
          makeScreenTestLayer({
            url: `/teams/${SCREEN_TEST_TEAM.id}/docs/doc_9f685450e0d64468a859bc410de70241`
          })
        )
      )
  )
})
