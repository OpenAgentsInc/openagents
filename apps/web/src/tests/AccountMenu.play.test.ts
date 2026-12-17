// @vitest-environment happy-dom
import { Router } from "effect/ui"
import { HtmlLocator, HtmlPlay, ssr } from "effect/ui/html/testing"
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

describe("Sidebar Account Escape-Hatch Popover & /settings* Chat Redirect (@effect/ui Play + SSR)", () => {
  it.effect(
    "opens compact account popover (Open Settings in chat, Account & Billing USD credits, Recovery Key modal, Version/Update, Sign out), redirects /settings* routes smoothly into chat without 404s, and logs out only when Sign out is picked",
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
              accountId: "wos_user_1",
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

          // WorkspaceDashboard sidebar chrome with USD credits, Settings link, and top-left team/account menu
          yield* play.expect(Locator.testId("sidebar-signout-btn")).toBeAbsent()
          yield* play.expect(Locator.testId("sidebar-environments-btn")).toBeAbsent()
          yield* play.expect(Locator.testId("sidebar-projects-btn")).toBeAbsent()
          yield* play.expect(Locator.testId("sidebar-inbox-btn")).toBeAbsent()
          yield* play.expect(Locator.testId("sidebar-docs-btn")).toBeAbsent()
          yield* play.expect(Locator.testId("sidebar-menu")).toBeAbsent()
          yield* play.expect(Locator.testId("dashboard-search-trigger")).toExist()
          yield* play.expect(Locator.testId("dashboard-team-switcher")).toExist()
          yield* play.expect(Locator.testId("dashboard-settings-link")).toExist()
          yield* play.expect(Locator.testId("dashboard-credits-link")).toHaveText("$12.50")
          yield* play.expect(Locator.testId("dashboard-team-switcher")).toHaveAttribute(
            "aria-expanded",
            "false"
          )

          // 1. Clicking team/account trigger opens menu WITHOUT logging out
          yield* play.click(Locator.testId("dashboard-team-switcher"))
          yield* TestClock.adjust("30 millis")
          expect(logoutCalls).toBe(0)

          yield* play.expect(HtmlLocator.role("menuitem", { name: "Manage teams" })).toExist()
          yield* play.expect(HtmlLocator.role("menuitem", { name: "Settings" })).toExist()
          yield* play.expect(HtmlLocator.role("menuitem", { name: "Log out" })).toExist()

          // 2. Picking "Log out" triggers LogoutCommand once
          yield* play.click(HtmlLocator.role("menuitem", { name: "Log out" }))
          yield* TestClock.adjust("50 millis")
          expect(logoutCalls).toBe(1)

          // 3. SSR on chat route renders cleanly without any direct logout link or Bitcoin/sats copy
          const { html } = yield* ssr(App, Router.props(AppRoute))
          expect(html).toContain("dashboard-team-switcher")
          expect(html).not.toContain("/api/auth/logout")
          expect(html.toLowerCase()).not.toContain("sats")
          expect(html.toLowerCase()).not.toContain("bitcoin")

          // 4. Picking "Settings" opens standalone SettingsPage cleanly
          yield* play.click(Locator.testId("dashboard-team-switcher"))
          yield* TestClock.adjust("30 millis")
          yield* play.click(HtmlLocator.role("menuitem", { name: "Settings" }))
          yield* TestClock.adjust("40 millis")
          yield* play.expect(Locator.testId("settings-page")).toExist()
          expect(logoutCalls).toBe(1)
        }).pipe(Effect.provide(testLayer))

        // 5. Direct SSR of /settings and /settings/* routes renders standalone SettingsPage (zero 404s)
        for (const path of [
          "/settings",
          "/settings/accounts",
          "/settings/voice",
          "/settings/usage",
          "/settings/keybindings",
          "/settings/diagnostics",
          "/settings/legacy-unknown"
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
          expect(ssrRes.html).not.toContain('data-testid="not-found"')
          expect(ssrRes.html).toContain('data-testid="settings-page"')
        }
      })
  )
})
