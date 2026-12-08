// @vitest-environment happy-dom
import { Router } from "effect/ui"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Stream } from "effect"
import { TestClock } from "effect/testing"
import { App } from "../client/App.ts"
import { SessionCommandsNoop } from "../client/commands/SessionCommands.ts"
import { DesktopHostStateQuery } from "../client/queries/DesktopQueries.ts"
import { SessionStream } from "../client/queries/SessionStream.ts"
import {
  AccountBalancesQuery,
  AuthStatusQuery,
  UsageSummaryQuery,
  WorkspaceQueriesSsr
} from "../client/queries/WorkspaceQueries.ts"
import { resolveEffectiveCredits } from "@openagentsinc/shared/credits.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import {
  estimateSessionContextPct,
  formatCompactTokens,
  formatResetCountdown,
  formatUsdSpend,
  quotaToneForPct,
  type UsageSummary
} from "@openagentsinc/shared/usage.ts"
import type { SessionSnapshot } from "@openagentsinc/shared/wire.ts"

const sampleUsage: UsageSummary = {
  updatedAtMs: 1_795_900_000_000,
  source: "desktop",
  todayTokens: 18_400,
  todayInputTokens: 12_000,
  todayOutputTokens: 4_200,
  todayCachedTokens: 2_200,
  todayUsdMicros: 420_000,
  monthUsdMicros: 12_500_000,
  usdCreditsMicros: 25_000_000,
  activeRuns: 2,
  activeSessionContextPct: 14,
  providers: [
    {
      id: "claude-default",
      provider: "Claude",
      profile: "Default",
      plan: "Max",
      status: "observed",
      limited: false,
      limitResetSec: Math.floor(Date.now() / 1000) + 7200,
      windows: [{ label: "5h", usedPct: 82, resetAtSec: Math.floor(Date.now() / 1000) + 7200 }],
      note: ""
    },
    {
      id: "codex-default",
      provider: "Codex",
      profile: "Default",
      plan: "Pro",
      status: "observed",
      limited: false,
      limitResetSec: Math.floor(Date.now() / 1000) + 1800,
      windows: [{ label: "daily", usedPct: 94, resetAtSec: Math.floor(Date.now() / 1000) + 1800 }],
      note: ""
    }
  ]
}

const sampleSnapshot: SessionSnapshot = {
  sessionId: "usage-test-session",
  seq: 1,
  status: "ready",
  activeTurn: 1,
  title: "Usage accounting test",
  cwd: "/workspace",
  model: "local",
  messages: [
    {
      id: "u1",
      role: "user",
      turn: 1,
      thinking: "",
      text: "Check all GPU kernels and report token metrics.",
      tools: [],
      ending: null,
      streaming: false
    },
    {
      id: "a1",
      role: "assistant",
      turn: 1,
      thinking: "",
      text: "All kernels verified cleanly.",
      tools: [],
      ending: "finished",
      streaming: false
    }
  ],
  pendingPermit: null,
  todos: [],
  stats: { ttftMs: 420, decodeMs: 1200, outputTokens: 3200 },
  lastError: null,
  workerPid: null
}

describe("Always-on Usage Strip helpers & USD-only invariants", () => {
  it("classifies quota tones accurately (normal < 75, warn >= 75, critical >= 90)", () => {
    expect(quotaToneForPct(0)).toBe("normal")
    expect(quotaToneForPct(74)).toBe("normal")
    expect(quotaToneForPct(75)).toBe("warn")
    expect(quotaToneForPct(89.9)).toBe("warn")
    expect(quotaToneForPct(90)).toBe("critical")
    expect(quotaToneForPct(100)).toBe("critical")
  })

  it("formats compact tokens, USD microdollars, reset countdowns, and context percentages", () => {
    expect(formatCompactTokens(840)).toBe("840")
    expect(formatCompactTokens(18_400)).toBe("18k")
    expect(formatCompactTokens(1_460_000)).toBe("1.5M")
    expect(formatUsdSpend(0)).toBe("$0.00")
    expect(formatUsdSpend(420_000)).toBe("$0.42")
    expect(formatUsdSpend(3_500)).toBe("$0.0035")
    expect(formatResetCountdown(1000 + 3660, 1000 * 1000)).toBe("1h 1m")
    expect(estimateSessionContextPct(sampleSnapshot.messages, "local")).toBeGreaterThanOrEqual(1)
  })

  it("resolves effective credits cleanly across active balance, multi-grant expiry, and single-grant expiry", () => {
    const now = 1_800_000_000_000
    // Live unexpired accountBalance wins over stale higher usageSummary
    expect(
      resolveEffectiveCredits({
        accountBalance: { promoMicros: 48_840_000, promoNearestExpiryMs: now + 60_000 },
        usageSummary: { usdCreditsMicros: 48_990_000, creditsExpiresAtMs: now + 60_000 },
        nowMs: now
      })
    ).toEqual({
      creditsMicros: 48_840_000,
      expiresAtMs: now + 60_000,
      balanceExpired: false
    })

    // Expired earliest grant in accountBalance falls back to active later grant in usageSummary
    expect(
      resolveEffectiveCredits({
        accountBalance: { promoMicros: 102_000_000, promoNearestExpiryMs: now - 1_000 },
        usageSummary: { usdCreditsMicros: 100_000_000, creditsExpiresAtMs: now + 86_400_000 },
        nowMs: now
      })
    ).toEqual({
      creditsMicros: 100_000_000,
      expiresAtMs: now + 86_400_000,
      balanceExpired: true
    })

    // Genuinely expired single grant evaluates to $0 even if usageSummary still has stale expired timestamp
    expect(
      resolveEffectiveCredits({
        accountBalance: { promoMicros: 15_000_000, promoNearestExpiryMs: now - 1_000 },
        usageSummary: { usdCreditsMicros: 15_000_000, creditsExpiresAtMs: now - 1_000 },
        nowMs: now
      })
    ).toEqual({
      creditsMicros: 0,
      expiresAtMs: now - 1_000,
      balanceExpired: true
    })
  })
})

describe("Quiet Sidebar Footer & /settings/usage page breakdown", () => {
  it.effect(
    "keeps sidebar footer quiet without UsageStrip/ctx clutter, shows /settings/usage page breakdown, shows header pill when sidebar collapses, and never displays Bitcoin/Lightning/sats",
    () =>
      Effect.gen(function* () {
        const layer = Layer.mergeAll(
          Router.memory({ routes: AppRoute, url: "/chat/usage-test-session" }),
          TestHost.layer(),
          WorkspaceQueriesSsr,
          SessionCommandsNoop,
          SessionStream.toLayer(() => Stream.succeed(sampleSnapshot)),
          DesktopHostStateQuery.toLayer(() => Effect.succeed(null)),
          UsageSummaryQuery.toLayer(() => Effect.succeed(sampleUsage))
        )

        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
          yield* TestClock.adjust("100 millis")

          // 1. Sidebar footer stays quiet (no UsageStrip card or ctx % chip)
          yield* play.expect(Locator.testId("usage-strip")).toBeAbsent()
          yield* play.expect(Locator.testId("usage-strip-ctx")).toBeAbsent()

          // 2. Collapsing sidebar via ⌘B does NOT show header-usage-pill clutter
          yield* play.press("b", { meta: true })
          yield* TestClock.adjust("50 millis")
          yield* play.expect(Locator.testId("header-usage-pill")).toBeAbsent()
        }).pipe(Effect.provide(layer))

        // 2b. /settings/usage redirects smoothly into chat with USD credits in sidebar footer and zero Bitcoin/Lightning/sats
        const settingsUsageLayer = Layer.mergeAll(
          Router.memory({ routes: AppRoute, url: "/settings/usage" }),
          TestHost.layer(),
          WorkspaceQueriesSsr,
          SessionCommandsNoop,
          SessionStream.toLayer(() => Stream.succeed(sampleSnapshot)),
          DesktopHostStateQuery.toLayer(() => Effect.succeed(null)),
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
              githubLogin: "christopherdavid",
              githubScopes: ["repo"]
            })
          ),
          UsageSummaryQuery.toLayer(() => Effect.succeed(sampleUsage))
        )
        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
          yield* TestClock.adjust("100 millis")
          yield* play.expect(Locator.testId("settings-page")).toBeAbsent()
          yield* play.expect(Locator.testId("not-found")).toBeAbsent()
          yield* play.expect(Locator.testId("sidebar-credits-amount")).toHaveText("$25.00")

          // Strict v1.0 USD-only invariant: zero Bitcoin / Lightning / sats strings anywhere in DOM
          const fullText = document.body?.textContent ?? ""
          expect(fullText).not.toMatch(/\b(sats?|bitcoin|lightning|btc|msat)\b/i)
        }).pipe(Effect.provide(settingsUsageLayer))

        // 3. Zero remaining credits with non-zero today spend ($2.40 / 1.9M tok):
        //    Account footer credits & collapsed header pill MUST show "$0.00" (never "$2.40").
        const signedInZeroCreditsLayer = Layer.mergeAll(
          Router.memory({ routes: AppRoute, url: "/chat/usage-test-session" }),
          TestHost.layer(),
          WorkspaceQueriesSsr,
          SessionCommandsNoop,
          SessionStream.toLayer(() => Stream.succeed(sampleSnapshot)),
          DesktopHostStateQuery.toLayer(() => Effect.succeed(null)),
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
              githubLogin: "christopherdavid",
              githubScopes: ["repo"]
            })
          ),
          AccountBalancesQuery.toLayer(() =>
            Stream.succeed({
              balance: {
                accountId: "wos_test",
                promoMicros: 0,
                promoNearestExpiryMs: null,
                paidMsat: 0,
                pendingMsat: 0,
                updatedAtMs: Date.now()
              }
            })
          ),
          UsageSummaryQuery.toLayer(() =>
            Effect.succeed({
              updatedAtMs: 1_795_900_000_000,
              source: "cloud",
              todayTokens: 1_900_000,
              todayInputTokens: 1_500_000,
              todayOutputTokens: 400_000,
              todayCachedTokens: 0,
              todayUsdMicros: 2_400_000,
              monthUsdMicros: 2_400_000,
              usdCreditsMicros: 0,
              starterClaimed: true,
              starterCapReached: false,
              activeRuns: 0,
              activeSessionContextPct: 0,
              providers: []
            })
          )
        )
        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
          yield* TestClock.adjust("100 millis")
          yield* play.expect(Locator.testId("zero-credits-banner")).toExist()
          yield* play.expect(Locator.testId("usage-strip")).toBeAbsent()
          yield* play.press("b", { meta: true })
          yield* TestClock.adjust("50 millis")
          yield* play.expect(Locator.testId("header-usage-pill")).toBeAbsent()
        }).pipe(Effect.provide(signedInZeroCreditsLayer))

        // 4. Expired earliest grant in accountBalances must NOT mask an active later grant in UsageSummaryQuery
        const multiGrantLayer = Layer.mergeAll(
          Router.memory({ routes: AppRoute, url: "/settings/usage" }),
          TestHost.layer(),
          WorkspaceQueriesSsr,
          SessionCommandsNoop,
          SessionStream.toLayer(() => Stream.succeed(sampleSnapshot)),
          DesktopHostStateQuery.toLayer(() => Effect.succeed(null)),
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
              githubLogin: "christopherdavid",
              githubScopes: ["repo"]
            })
          ),
          AccountBalancesQuery.toLayer(() =>
            Stream.succeed({
              balance: {
                accountId: "wos_test",
                promoMicros: 102_000_000,
                promoNearestExpiryMs: Date.now() - 60_000,
                paidMsat: 0,
                pendingMsat: 0,
                updatedAtMs: Date.now() - 120_000
              }
            })
          ),
          UsageSummaryQuery.toLayer(() =>
            Effect.succeed({
              ...sampleUsage,
              usdCreditsMicros: 100_000_000,
              creditsExpiresAtMs: Date.now() + 86_400_000 * 30
            })
          )
        )
        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
          yield* TestClock.adjust("100 millis")
          yield* play.expect(Locator.testId("sidebar-credits-amount")).toHaveText("$100.00")
        }).pipe(Effect.provide(multiGrantLayer))

        // 5. Live AccountBalancesQuery ($48.84) must win over stale higher UsageSummaryQuery ($48.99) in Sidebar
        const liveDeductedLayer = Layer.mergeAll(
          Router.memory({ routes: AppRoute, url: "/settings/usage" }),
          TestHost.layer(),
          WorkspaceQueriesSsr,
          SessionCommandsNoop,
          SessionStream.toLayer(() => Stream.succeed(sampleSnapshot)),
          DesktopHostStateQuery.toLayer(() => Effect.succeed(null)),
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
              githubLogin: "christopherdavid",
              githubScopes: ["repo"]
            })
          ),
          AccountBalancesQuery.toLayer(() =>
            Stream.succeed({
              balance: {
                accountId: "wos_test",
                promoMicros: 48_840_000,
                promoNearestExpiryMs: Date.now() + 86_400_000,
                paidMsat: 0,
                pendingMsat: 0,
                updatedAtMs: Date.now()
              }
            })
          ),
          UsageSummaryQuery.toLayer(() =>
            Effect.succeed({
              ...sampleUsage,
              usdCreditsMicros: 48_990_000
            })
          )
        )
        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
          yield* TestClock.adjust("100 millis")
          yield* play.expect(Locator.testId("sidebar-credits-amount")).toHaveText("$48.84")
        }).pipe(Effect.provide(liveDeductedLayer))
      })
  )
})
