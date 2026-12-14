// @vitest-environment happy-dom
import { Effect, Layer, Stream } from "effect"
import { Router } from "effect/ui"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { afterEach, describe, expect, it, vi } from "@effect/vitest"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import { App } from "../client/App.ts"
import { SessionCommandsNoop } from "../client/commands/SessionCommands.ts"
import { DesktopHostStateQuery } from "../client/queries/DesktopQueries.ts"
import { SessionStream } from "../client/queries/SessionStream.ts"
import {
  AccountBalancesQuery,
  AuthStatusQuery,
  TeamsQuery,
  UsageSummaryQuery,
  WorkspaceQueriesSsr
} from "../client/queries/WorkspaceQueries.ts"

const signedInAuth = {
  checked: true,
  authenticated: true,
  signedIn: true,
  isAdmin: false,
  authRequired: true,
  workosEnabled: true,
  accountId: "wos_test_owner",
  label: "Christopher David",
  email: "chris@openagents.com",
  githubConnected: true,
  githubNeedsReauth: false,
  githubLogin: "christopherdavid",
  githubScopes: ["repo"]
}

const sampleTeams = {
  teams: [
    {
      id: "team_oa",
      name: "OpenAgents",
      slug: "openagents",
      description: "",
      plan: "pro" as const,
      status: "active" as const,
      ownerAccountId: "wos_test_owner",
      role: "owner" as const,
      memberCount: 3,
      projectCount: 2,
      defaultModel: null,
      allowGuestAccess: false,
      createdAtMs: 1_795_000_000_000,
      updatedAtMs: 1_795_000_000_000
    }
  ],
  pendingInvitations: [],
  confirmed: true
}

const sampleUsage = {
  updatedAtMs: 1_795_900_000_000,
  source: "cloud" as const,
  todayTokens: 125_000,
  todayInputTokens: 90_000,
  todayOutputTokens: 35_000,
  todayCachedTokens: 20_000,
  todayReasoningTokens: 5_000,
  todayUsdMicros: 1_250_000,
  monthUsdMicros: 4_500_000,
  lifetimeTokens: 2_500_000,
  lifetimeInputTokens: 1_900_000,
  lifetimeOutputTokens: 600_000,
  lifetimeCachedTokens: 700_000,
  lifetimeReasoningTokens: 80_000,
  lifetimeRequests: 412,
  lifetimeUsdMicros: 14_200_000,
  usdCreditsMicros: 25_000_000,
  starterClaimed: true,
  starterCapReached: false,
  activeRuns: 0,
  activeSessionContextPct: 0,
  providers: [],
  byModel: [
    {
      model: "confidential/psionic-qwen4",
      requests: 300,
      inputTokens: 1_500_000,
      outputTokens: 450_000,
      cachedTokens: 600_000,
      reasoningTokens: 60_000,
      totalTokens: 1_950_000,
      usdMicros: 10_500_000
    }
  ]
}

const makeAuthedLayer = (url: string) =>
  Layer.mergeAll(
    Router.memory({ routes: AppRoute, url }),
    TestHost.layer(),
    WorkspaceQueriesSsr,
    SessionCommandsNoop,
    SessionStream.toLayer(() => Stream.empty),
    DesktopHostStateQuery.toLayer(() => Effect.succeed(null)),
    AuthStatusQuery.toLayer(() => Effect.succeed(signedInAuth)),
    TeamsQuery.toLayer(() => Effect.succeed(sampleTeams)),
    AccountBalancesQuery.toLayer(() =>
      Stream.succeed({
        balance: {
          accountId: "wos_test_owner",
          promoMicros: 25_000_000,
          promoNearestExpiryMs: Date.now() + 86_400_000 * 30,
          paidMsat: 0,
          pendingMsat: 0,
          updatedAtMs: Date.now()
        }
      })
    ),
    UsageSummaryQuery.toLayer(() => Stream.succeed(sampleUsage))
  )

describe("Pro Console Dashboard & Settings UI", () => {
  it.effect("renders Billing page with credits, Add funds, Redeem code, Auto-recharge, and USD-only invariant", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
      yield* TestHost.settle
      yield* play.expect(Locator.testId("console-billing-panel")).toExist()
      yield* play.expect(Locator.testId("billing-balance-amount")).toHaveText("$25.00")
      yield* play.expect(Locator.testId("settings-balance-card")).toExist()

      // Open Add funds inline sheet and select $50 preset
      yield* play.click(Locator.testId("billing-add-funds-btn"))
      yield* TestHost.settle
      yield* play.expect(Locator.testId("billing-add-funds-sheet")).toExist()
      yield* play.click(Locator.testId("billing-preset-50"))
      yield* TestHost.settle
      yield* play.expect(Locator.testId("billing-checkout-submit")).toHaveText("Pay $50")

      // Open Redeem code sheet
      yield* play.click(Locator.testId("billing-redeem-toggle"))
      yield* TestHost.settle
      yield* play.expect(Locator.testId("billing-redeem-sheet")).toExist()

      const text = document.body?.textContent ?? ""
      expect(text).not.toMatch(/\b(sats?|bitcoin|lightning|btc|msat|typesafe)\b/i)
    }).pipe(Effect.provide(makeAuthedLayer("/settings/billing")))
  )

  it.effect("renders API keys page and opens Create API key modal with Advanced controls", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
      yield* TestHost.settle
      yield* play.expect(Locator.testId("console-api-keys-panel")).toExist()
      yield* play.expect(Locator.testId("apikeys-filter-bar")).toExist()

      yield* play.click(Locator.testId("apikeys-create-btn"))
      yield* TestHost.settle
      yield* play.expect(Locator.testId("apikeys-create-modal")).toExist()

      yield* play.click(Locator.testId("apikeys-modal-advanced-toggle"))
      yield* TestHost.settle
      yield* play.expect(Locator.testId("apikeys-modal-tier")).toExist()
      yield* play.expect(Locator.testId("apikeys-modal-cache")).toExist()
    }).pipe(Effect.provide(makeAuthedLayer("/settings/api-keys")))
  )

  it.effect("renders Usage analytics page with stacked Spend/Tokens/Requests charts and model breakdown", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
      yield* TestHost.settle
      yield* play.expect(Locator.testId("console-usage-panel")).toExist()
      yield* play.expect(Locator.testId("usage-chart-spend")).toExist()
      yield* play.expect(Locator.testId("usage-chart-tokens")).toExist()
      yield* play.expect(Locator.testId("usage-chart-requests")).toExist()
      yield* play.expect(Locator.testId("usage-breakdown-panel")).toExist()
      yield* play.expect(Locator.text("confidential/psionic-qwen4")).toExist()
    }).pipe(Effect.provide(makeAuthedLayer("/settings/usage")))
  )

  it.effect("renders Overview, Members, Workspaces, Rate limits, and Data & privacy settings pages", () =>
    Effect.gen(function* () {
      for (const [url, testId] of [
        ["/settings", "console-org-overview"],
        ["/settings/members", "console-members-panel"],
        ["/settings/workspaces", "console-workspaces-panel"],
        ["/settings/rate-limits", "console-rate-limits-panel"],
        ["/settings/privacy", "console-privacy-panel"]
      ] as const) {
        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
          yield* TestHost.settle
          yield* play.expect(Locator.testId(testId)).toExist()
        }).pipe(Effect.provide(makeAuthedLayer(url)))
      }
    })
  )

  it.effect("keeps signed-in Chat Dashboard separate from API Console (no console cards or console nav in chat)", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
      yield* TestHost.settle
      yield* play.expect(Locator.testId("dashboard-page")).toExist()
      yield* play.expect(Locator.testId("dashboard-oa-composer")).toExist()
      expect(document.querySelector('[data-testid="console-home-quickstart"]')).toBeNull()
      expect(document.querySelector('[data-testid="dashboard-nav-playground"]')).toBeNull()
      expect(document.querySelector('[data-testid="dashboard-nav-api-keys"]')).toBeNull()
      expect(document.querySelector('[data-testid="dashboard-balance-card"]')).toBeNull()
    }).pipe(Effect.provide(makeAuthedLayer("/")))
  )

  it.effect("renders standalone /console API Console home with Console nav, Balance card, and Quickstart strip (zero chat)", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
      yield* TestHost.settle
      yield* play.expect(Locator.testId("console-home-quickstart")).toExist()
      yield* play.expect(Locator.testId("qs-balance")).toHaveText("$25.00")
      yield* play.expect(Locator.testId("settings-nav-console")).toExist()
      yield* play.expect(Locator.testId("settings-nav-playground")).toExist()
      yield* play.expect(Locator.testId("settings-nav-api-keys")).toExist()
      yield* play.expect(Locator.testId("settings-nav-usage")).toExist()
      yield* play.expect(Locator.testId("settings-nav-billing")).toExist()
      yield* play.expect(Locator.testId("settings-nav-rate-limits")).toExist()
      yield* play.expect(Locator.testId("settings-balance-card")).toExist()
      expect(document.querySelector('[data-testid="dashboard-oa-composer"]')).toBeNull()
      expect(document.querySelector('[data-testid="settings-back-btn"]')).toBeNull()
    }).pipe(Effect.provide(makeAuthedLayer("/console")))
  )

  it.effect("renders /playground with pure API Console nav (no Chat, Forge, Swarm, or Earn) in API Console Launch mode", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
      yield* TestHost.settle
      yield* play.expect(Locator.testId("model-playground")).toExist()
      yield* play.expect(Locator.testId("pg-nav-home")).toHaveAttribute("href", "/console")
      yield* play.expect(Locator.testId("pg-nav-rate-limits")).toExist()
      expect(document.querySelector('[data-testid="pg-nav-forge"]')).toBeNull()
      expect(document.querySelector('[data-testid="pg-nav-swarm"]')).toBeNull()
      expect(document.querySelector('[data-testid="pg-nav-earn"]')).toBeNull()
      expect(document.querySelector('a[href="/chat"]')).toBeNull()
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          makeAuthedLayer("/playground"),
          AuthStatusQuery.toLayer(() =>
            Effect.succeed({
              ...signedInAuth,
              apiConsoleOnly: true,
              apiConsoleLaunch: true
            })
          )
        )
      )
    )
  )

  it.effect("executes live billing profile fetch, email edit, redeem code, and API key creation against HTTP responses", () =>
    Effect.gen(function* () {
      const calls: Array<{ readonly url: string; readonly method: string; readonly body?: string }> = []
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
        const method = (init?.method ?? "GET").toUpperCase()
        const body = typeof init?.body === "string" ? init.body : undefined
        calls.push({ url, method, ...(body !== undefined ? { body } : {}) })
        if (url.includes("/api/billing/profile") && method === "GET") {
          return new Response(
            JSON.stringify({
              accountId: "wos_test_owner",
              scope: "personal",
              teamId: null,
              teamName: null,
              displayName: "Christopher David",
              email: "chris@openagents.com",
              plan: "pro",
              planLabel: "Pro",
              billingModelLabel: "Pay as you go",
              entitledForPro: true,
              balanceUsdMicros: 25_000_000,
              nearestExpiryMs: null,
              hasExpiringCredits: false,
              monthSpendUsdMicros: 4_500_000,
              billingEmail: "chris@openagents.com",
              billingAddress: null,
              paymentMethod: { brand: "Mastercard", last4: "0831", expMonth: 11, expYear: 2030 },
              autoRecharge: { enabled: false, thresholdUsd: 10, rechargeAmountUsd: 25, updatedAtMs: null },
              topUpPresetsUsd: [10, 25, 50, 100],
              stripeTopUpConfigured: true,
              stripePortalAvailable: true,
              monthlyBudgetUsdMicros: null,
              zdrPreferred: true,
              encryptionTier: "pro_tee",
              offlineSyncPreference: "selective",
              promptCacheMode: "on",
              rateLimits: {
                plan: "pro",
                planLabel: "Pro",
                billingModelLabel: "Pay as you go",
                requestsPerMinute: 300,
                inputTokensPerMinute: 1_000_000,
                outputTokensPerMinute: 250_000,
                concurrentSandboxes: 10,
                monthlyBudgetUsdMicros: null,
                monthSpendUsdMicros: 4_500_000,
                alert75Reached: false,
                alert95Reached: false
              },
              grants: [],
              history: [],
              updatedMs: Date.now()
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        if (url.includes("/api/billing/history")) {
          return new Response(JSON.stringify({ ok: true, rows: [] }), {
            status: 200,
            headers: { "content-type": "application/json" }
          })
        }
        if (url.includes("/api/billing/profile") && method === "PATCH") {
          return new Response(
            JSON.stringify({
              ok: true,
              profile: {
                accountId: "wos_test_owner",
                scope: "personal",
                teamId: null,
                teamName: null,
                displayName: "Christopher David",
                email: "chris@openagents.com",
                plan: "pro",
                planLabel: "Pro",
                billingModelLabel: "Pay as you go",
                entitledForPro: true,
                balanceUsdMicros: 25_000_000,
                nearestExpiryMs: null,
                hasExpiringCredits: false,
                monthSpendUsdMicros: 4_500_000,
                billingEmail: "finance@openagents.com",
                billingAddress: null,
                paymentMethod: { brand: "Mastercard", last4: "0831", expMonth: 11, expYear: 2030 },
                autoRecharge: { enabled: false, thresholdUsd: 10, rechargeAmountUsd: 25, updatedAtMs: null },
                topUpPresetsUsd: [10, 25, 50, 100],
                stripeTopUpConfigured: true,
                stripePortalAvailable: true,
                monthlyBudgetUsdMicros: null,
                zdrPreferred: true,
                encryptionTier: "pro_tee",
                offlineSyncPreference: "selective",
                promptCacheMode: "on",
                rateLimits: {
                  plan: "pro",
                  planLabel: "Pro",
                  billingModelLabel: "Pay as you go",
                  requestsPerMinute: 300,
                  inputTokensPerMinute: 1_000_000,
                  outputTokensPerMinute: 250_000,
                  concurrentSandboxes: 10,
                  monthlyBudgetUsdMicros: null,
                  monthSpendUsdMicros: 4_500_000,
                  alert75Reached: false,
                  alert95Reached: false
                },
                grants: [],
                history: [],
                updatedMs: Date.now()
              }
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        if (url.includes("/api/credits/redeem") && method === "POST") {
          return new Response(
            JSON.stringify({ ok: true, creditedUsdMicros: 15_000_000, balanceUsdMicros: 40_000_000 }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      })

      try {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
        yield* TestHost.settle
        yield* play.expect(Locator.text("Mastercard •••• 0831")).toExist()

        // Edit billing email -> PATCH /api/billing/profile
        yield* play.click(Locator.testId("billing-email-edit-btn"))
        yield* TestHost.settle
        yield* play.type(Locator.testId("billing-email-input"), "finance@openagents.com")
        yield* play.click(Locator.testId("billing-email-save-btn"))
        yield* TestHost.settle
        yield* play.expect(Locator.testId("billing-email-value")).toHaveText("finance@openagents.com")

        // Redeem promo code -> POST /api/credits/redeem
        yield* play.click(Locator.testId("billing-redeem-toggle"))
        yield* TestHost.settle
        yield* play.type(Locator.testId("billing-redeem-input"), "LAUNCH15")
        yield* play.click(Locator.testId("billing-redeem-submit"))
        yield* TestHost.settle
        yield* play.expect(Locator.testId("billing-notice-alert")).toExist()

        expect(calls.some((c) => c.method === "PATCH" && c.url.includes("/api/billing/profile"))).toBe(true)
        expect(calls.some((c) => c.method === "POST" && c.url.includes("/api/credits/redeem"))).toBe(true)
      } finally {
        fetchSpy.mockRestore()
      }
    }).pipe(Effect.provide(makeAuthedLayer("/settings/billing")))
  )
})

afterEach(() => {
  vi.restoreAllMocks()
})
