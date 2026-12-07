// @vitest-environment happy-dom
import { Router } from "effect/ui"
import { HtmlPlay, ssr } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Stream } from "effect"
import { TestClock } from "effect/testing"
import { App } from "../client/App.ts"
import {
  CommandAck,
  LogoutCommand,
  SessionCommandsNoop
} from "../client/commands/SessionCommands.ts"
import { SessionStream } from "../client/queries/SessionStream.ts"
import {
  AccountBalancesQuery,
  AuthStatusQuery,
  WorkspaceQueriesSsr
} from "../client/queries/WorkspaceQueries.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import type { SessionSnapshot } from "@openagentsinc/shared/wire.ts"

const sampleSnapshot = (sessionId: string): SessionSnapshot => ({
  sessionId,
  seq: 1,
  status: "ready",
  activeTurn: 0,
  title: "Account Menu Test",
  cwd: "/workspace/openagents.com",
  model: "google/gemini-4-neon",
  messages: [],
  pendingPermit: null,
  todos: [],
  stats: null,
  lastError: null,
  workerPid: null
})

describe("Sidebar Account Menu & Settings Pages (@effect/ui Play + SSR)", () => {
  it.effect(
    "opens upward account menu from sidebar footer instead of logging out, navigates across /settings/* pages without any modal overlay, and logs out only when Log out is picked",
    () =>
      Effect.gen(function*() {
        let logoutCalls = 0

        const testLayer = Layer.mergeAll(
          Router.memory({ routes: AppRoute, url: "/chat" }),
          TestHost.layer(),
          SessionCommandsNoop,
          LogoutCommand.toLayer(() =>
            Effect.sync(() => {
              logoutCalls += 1
              return CommandAck.Ok()
            })
          ),
          SessionStream.toLayer(({ sessionId }) => Stream.succeed(sampleSnapshot(sessionId))),
          WorkspaceQueriesSsr,
          AuthStatusQuery.toLayer(() =>
            Effect.succeed({
              checked: true,
              authenticated: true,
              signedIn: true,
              isAdmin: false,
              authRequired: true,
              workosEnabled: true,
              label: "Christopher David",
              email: "chris@openagents.com",
              githubConnected: true,
              githubNeedsReauth: false,
              githubLogin: null,
              githubScopes: ["repo"]
            })
          ),
          AccountBalancesQuery.toLayer(() =>
            Stream.succeed({
              balance: {
                accountId: "wos_user_1",
                paidMsat: 0,
                promoMicros: 12_500_000,
                promoNearestExpiryMs: null,
                updatedAtMs: 1_795_884_600_000
              }
            })
          )
        )

        yield* Effect.gen(function*() {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
          yield* TestClock.adjust("50 millis")

          // Footer trigger exists and is NOT a direct logout link; Environments moved out of top sidebar
          yield* play.expect(Locator.testId("sidebar-signout-btn")).toBeAbsent()
          yield* play.expect(Locator.testId("sidebar-environments-btn")).toBeAbsent()
          yield* play.expect(Locator.testId("sidebar-account-menu-trigger")).toExist()
          yield* play.expect(Locator.testId("sidebar-account-menu-trigger")).toHaveAttribute(
            "aria-expanded",
            "false"
          )

          // 1. Clicking footer opens account menu WITHOUT logging out
          yield* play.click(Locator.testId("sidebar-account-menu-trigger"))
          yield* TestClock.adjust("30 millis")
          expect(logoutCalls).toBe(0)

          yield* play.expect(Locator.testId("sidebar-account-menu-popup")).toExist()
          yield* play.expect(Locator.testId("account-menu-item-settings")).toExist()
          yield* play.expect(Locator.testId("account-menu-item-credits")).toExist()
          yield* play.expect(Locator.testId("account-menu-item-environments")).toExist()
          yield* play.expect(Locator.testId("account-menu-item-teams")).toExist()
          yield* play.expect(Locator.testId("account-menu-item-toggle-theme")).toBeAbsent()
          yield* play.expect(Locator.testId("account-menu-item-sign-out")).toExist()
          yield* play.expect(Locator.testId("sidebar-account-menu-version")).toHaveText("v1.0.0-rc11")

          // Teams & Environments live in the bottom-left account flyout (not duplicated in the sidebar nav).
          yield* play.expect(Locator.testId("rail-teams-btn")).toBeAbsent()
          yield* play.expect(Locator.testId("header-environments-btn")).toBeAbsent()
          yield* play.expect(Locator.testId("sidebar-team-switcher")).toExist()
          yield* play.expect(Locator.testId("sidebar-projects-btn")).toExist()
          yield* play.expect(Locator.testId("rail-pull-requests-btn")).toBeAbsent()
          yield* play.expect(Locator.testId("rail-issues-btn")).toBeAbsent()
          yield* play.expect(Locator.testId("sidebar-lifecycle-filter")).toBeAbsent()
          yield* play.expect(Locator.testId("composer-mic-btn")).toBeAbsent()
          yield* play.expect(Locator.testId("composer-live-voice-btn")).toBeAbsent()

          // 2. Picking Credits navigates to the /settings/usage page (not a modal) with real USD balance
          yield* play.click(Locator.testId("account-menu-item-credits"))
          yield* TestClock.adjust("40 millis")
          expect(logoutCalls).toBe(0)
          yield* play.expect(Locator.testId("account-settings-modal")).toBeAbsent()
          yield* play.expect(Locator.testId("settings-page")).toExist()
          yield* play.expect(Locator.testId("settings-nav")).toExist()
          yield* play.expect(Locator.testId("account-credits-panel")).toExist()
          yield* play.expect(Locator.testId("account-credits-amount")).toHaveText("$12.50")

          // 3. Navigate across pruned Settings sections: Usage -> General (Voice/Keybindings parked)
          yield* play.click(Locator.testId("settings-nav-general"))
          yield* TestClock.adjust("40 millis")
          yield* play.expect(Locator.testId("account-settings-panel")).toExist()
          yield* play.expect(Locator.testId("account-theme-control")).toBeAbsent()
          yield* play.expect(Locator.testId("account-mode-control")).toExist()
          yield* play.expect(Locator.testId("settings-nav-voice")).toBeAbsent()
          yield* play.expect(Locator.testId("settings-nav-keybindings")).toBeAbsent()

          yield* play.expect(Locator.testId("settings-nav-automation")).toBeAbsent()
          yield* play.expect(Locator.testId("header-full-auto-pill")).toBeAbsent()

          // Rail Home icon links to / (native server route), no top-right Back to Chat button
          yield* play.expect(Locator.testId("back-to-chat-btn")).toBeAbsent()
          yield* play.expect(Locator.testId("rail-home-btn")).toHaveAttribute("href", "/")
          yield* play.expect(Locator.testId("rail-home-btn")).toHaveAttribute("data-native-nav", "true")
          yield* play.expect(Locator.testId("sidebar-palette-btn")).toExist()
          yield* play.click(Locator.testId("sidebar-new-chat"))
          yield* TestClock.adjust("40 millis")
          yield* play.expect(Locator.testId("settings-page")).toBeAbsent()

          // 3b. Picking Environments from the bottom-left flyout menu navigates to /environments
          yield* play.click(Locator.testId("sidebar-account-menu-trigger"))
          yield* TestClock.adjust("30 millis")
          yield* play.click(Locator.testId("account-menu-item-environments"))
          yield* TestClock.adjust("40 millis")
          yield* play.expect(Locator.testId("environments-page")).toExist()

          // 3c. Teams navigation works cleanly from the bottom-left flyout and Projects from sidebar
          yield* play.click(Locator.testId("sidebar-account-menu-trigger"))
          yield* TestClock.adjust("30 millis")
          yield* play.click(Locator.testId("account-menu-item-teams"))
          yield* TestClock.adjust("40 millis")
          yield* play.expect(Locator.testId("teams-page")).toExist()
          yield* play.click(Locator.testId("sidebar-projects-btn"))
          yield* TestClock.adjust("40 millis")
          yield* play.expect(Locator.testId("projects-page")).toExist()

          // 4. Open account menu again and pick Sign out -> triggers LogoutCommand once
          yield* play.click(Locator.testId("sidebar-account-menu-trigger"))
          yield* TestClock.adjust("30 millis")
          yield* play.click(Locator.testId("account-menu-item-sign-out"))
          yield* TestClock.adjust("50 millis")
          expect(logoutCalls).toBe(1)

          // 5. SSR renders cleanly without any direct logout link in sidebar footer
          const { html } = yield* ssr(App, Router.props(AppRoute))
          expect(html).toContain("sidebar-account-menu-trigger")
          expect(html).not.toContain("/api/auth/logout")
          expect(html.toLowerCase()).not.toContain("sats")
          expect(html.toLowerCase()).not.toContain("bitcoin")
        }).pipe(Effect.provide(testLayer))

        // 6. Direct SSR of /settings/* pages renders without modal overlays;
        // parked sub-routes gracefully fall back to the General panel.
        for (const [path, expectedPanel] of [
          ["/settings", "account-settings-panel"],
          ["/settings/accounts", "account-settings-panel"],
          ["/settings/voice", "account-settings-panel"],
          ["/settings/usage", "account-credits-panel"]
        ] as const) {
          const ssrRes = yield* ssr(App, Router.props(AppRoute)).pipe(
            Effect.provide(
              Layer.mergeAll(
                Router.memory({ routes: AppRoute, url: path }),
                TestHost.layer(),
                SessionCommandsNoop,
                SessionStream.layerSsr,
                WorkspaceQueriesSsr
              )
            )
          )
          expect(ssrRes.html).toContain("settings-page")
          expect(ssrRes.html).toContain(expectedPanel)
          expect(ssrRes.html).not.toContain("account-settings-modal")
        }
      })
  )
})
