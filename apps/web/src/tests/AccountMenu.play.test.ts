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

          // Compact 1-row footer trigger with USD credits; no stacked Settings/Credits rows or top-level nav soup
          yield* play.expect(Locator.testId("sidebar-signout-btn")).toBeAbsent()
          yield* play.expect(Locator.testId("sidebar-environments-btn")).toBeAbsent()
          yield* play.expect(Locator.testId("sidebar-projects-btn")).toBeAbsent()
          yield* play.expect(Locator.testId("sidebar-inbox-btn")).toBeAbsent()
          yield* play.expect(Locator.testId("sidebar-docs-btn")).toBeAbsent()
          yield* play.expect(Locator.testId("sidebar-menu")).toBeAbsent()
          yield* play.expect(Locator.testId("sidebar-settings")).toBeAbsent()
          yield* play.expect(Locator.testId("sidebar-credits")).toBeAbsent()
          yield* play.expect(Locator.testId("sidebar-search-toggle")).toExist()
          yield* play.expect(Locator.testId("sidebar-account-menu-trigger")).toExist()
          yield* play.expect(Locator.testId("sidebar-credits-amount")).toHaveText("$12.50")
          yield* play.expect(Locator.testId("sidebar-account-menu-trigger")).toHaveAttribute(
            "aria-expanded",
            "false"
          )

          // 1. Clicking compact footer opens minimal 5-item Account escape-hatch popover WITHOUT logging out
          yield* play.click(Locator.testId("sidebar-account-menu-trigger"))
          yield* TestClock.adjust("30 millis")
          expect(logoutCalls).toBe(0)

          yield* play.expect(Locator.testId("sidebar-account-menu-popup")).toExist()
          yield* play.expect(Locator.testId("account-menu-item-settings")).toExist()
          yield* play.expect(Locator.testId("account-menu-item-billing")).toExist()
          yield* play.expect(Locator.testId("account-menu-item-privacy")).toExist()
          yield* play.expect(Locator.testId("account-menu-item-version")).toExist()
          yield* play.expect(Locator.testId("account-menu-item-sign-out")).toExist()
          yield* play.expect(Locator.testId("account-menu-item-toggle-theme")).toBeAbsent()
          yield* play.expect(Locator.testId("sidebar-account-menu-version")).toHaveText("v1.0.0-rc13")

          // 2. Picking "Open Settings in chat" stays in chat (no standalone settings-page) and prefills /settings
          yield* play.click(Locator.testId("account-menu-item-settings"))
          yield* TestClock.adjust("40 millis")
          expect(logoutCalls).toBe(0)
          yield* play.expect(Locator.testId("settings-page")).toBeAbsent()
          yield* play.expect(Locator.testId("composer-input")).toHaveValue("/settings")

          // 3. Picking "Account & Billing" stays in chat with /settings prefilled (no standalone settings page)
          yield* play.click(Locator.testId("sidebar-account-menu-trigger"))
          yield* TestClock.adjust("30 millis")
          yield* play.click(Locator.testId("account-menu-item-billing"))
          yield* TestClock.adjust("40 millis")
          yield* play.expect(Locator.testId("settings-page")).toBeAbsent()
          yield* play.expect(Locator.testId("composer-input")).toHaveValue("/settings")

          // 4. Picking "Recovery Key / Privacy" opens the masked Recovery Key escape-hatch modal
          yield* play.click(Locator.testId("sidebar-account-menu-trigger"))
          yield* TestClock.adjust("30 millis")
          yield* play.click(Locator.testId("account-menu-item-privacy"))
          yield* TestClock.adjust("40 millis")
          yield* play.expect(Locator.testId("account-recovery-modal")).toExist()
          yield* play.expect(Locator.testId("account-recovery-key-value")).toHaveText(
            "••••-••••-••••-••••-••••-••••"
          )
          yield* play.expect(Locator.testId("settings-page")).toBeAbsent()

          // Close Recovery modal via Dialog close button
          yield* play.click(
            Locator.inside(
              Locator.testId("account-recovery-modal"),
              Locator.testId("oa-dialog-close-btn")
            )
          )
          yield* TestClock.adjust("30 millis")
          yield* play.expect(Locator.testId("account-recovery-modal")).toBeAbsent()

          // 5. Open account menu again and pick Sign out -> triggers LogoutCommand once
          yield* play.click(Locator.testId("sidebar-account-menu-trigger"))
          yield* TestClock.adjust("30 millis")
          yield* play.click(Locator.testId("account-menu-item-sign-out"))
          yield* TestClock.adjust("50 millis")
          expect(logoutCalls).toBe(1)

          // 6. SSR renders cleanly without any direct logout link or Bitcoin/sats copy
          const { html } = yield* ssr(App, Router.props(AppRoute))
          expect(html).toContain("sidebar-account-menu-trigger")
          expect(html).not.toContain("/api/auth/logout")
          expect(html.toLowerCase()).not.toContain("sats")
          expect(html.toLowerCase()).not.toContain("bitcoin")
        }).pipe(Effect.provide(testLayer))

        // 7. Direct SSR of legacy /settings and /settings/* routes renders chat smoothly (zero 404s, zero settings-page)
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
          expect(ssrRes.html).not.toContain('data-testid="settings-page"')
          expect(ssrRes.html).toContain("workspace-sidebar")
        }
      })
  )
})
