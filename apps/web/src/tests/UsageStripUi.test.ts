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
  UsageSummaryQuery,
  WorkspaceQueriesSsr
} from "../client/queries/WorkspaceQueries.ts"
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
})

describe("Always-on Usage Strip UI & /settings/usage page breakdown", () => {
  it.effect(
    "pins UsageStrip in Sidebar footer, opens /settings/usage page breakdown, shows header pill when sidebar collapses, and never displays Bitcoin/Lightning/sats",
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

          // 1. Condensed UsageStrip renders in Sidebar footer with USD credits, ctx %, today spend, and real provider quotas
          yield* play.expect(Locator.testId("usage-strip")).toExist()
          yield* play.expect(Locator.testId("usage-strip-credits")).toHaveText("$25.00 cr")
          yield* play.expect(Locator.testId("usage-strip-today")).toHaveText("18k tok · $0.422 live")
          yield* play.expect(Locator.testId("usage-strip-providers")).toExist()

          // 2. Clicking UsageStrip navigates to /settings/usage page with multi-provider quotas
          yield* play.click(Locator.testId("usage-strip-open-btn"))
          yield* TestClock.adjust("50 millis")
          yield* play.expect(Locator.testId("settings-page")).toExist()
          yield* play.expect(Locator.testId("account-credits-panel")).toExist()
          yield* play.expect(Locator.testId("account-credits-amount")).toHaveText("$25.00")
          yield* play.expect(Locator.testId("account-usage-providers")).toExist()
          yield* play.expect(Locator.text("Claude")).toExist()
          yield* play.expect(Locator.text("Codex")).toExist()

          // Strict v1.0 USD-only invariant: zero Bitcoin / Lightning / sats strings anywhere in DOM
          const fullText = document.body?.textContent ?? ""
          expect(fullText).not.toMatch(/\b(sats?|bitcoin|lightning|btc|msat)\b/i)

          // 3. Return to chat and collapse sidebar -> compact header usage pill stays visible
          yield* play.expect(Locator.testId("rail-home-btn")).toHaveAttribute("href", "/")
          yield* play.click(Locator.testId("rail-new-chat-btn"))
          yield* TestClock.adjust("40 millis")
          yield* play.click(Locator.testId("toggle-sidebar-btn"))
          yield* TestClock.adjust("50 millis")
          yield* play.expect(Locator.testId("header-usage-pill")).toExist()
        }).pipe(Effect.provide(layer))

        // 4. When idle with $0 spend and only synthetic openagents-cloud runs, strip stays single-row (no mystery % bar or redundant 0 tok line)
        const idleLayer = Layer.mergeAll(
          Router.memory({ routes: AppRoute, url: "/chat/usage-test-session" }),
          TestHost.layer(),
          WorkspaceQueriesSsr,
          SessionCommandsNoop,
          SessionStream.toLayer(() => Stream.succeed(sampleSnapshot)),
          DesktopHostStateQuery.toLayer(() => Effect.succeed(null)),
          UsageSummaryQuery.toLayer(() =>
            Effect.succeed({
              updatedAtMs: 1_795_900_000_000,
              source: "cloud",
              todayTokens: 0,
              todayInputTokens: 0,
              todayOutputTokens: 0,
              todayCachedTokens: 0,
              todayUsdMicros: 0,
              monthUsdMicros: 0,
              usdCreditsMicros: 0,
              activeRuns: 0,
              activeSessionContextPct: 1,
              providers: []
            })
          )
        )
        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
          yield* TestClock.adjust("80 millis")
          yield* play.expect(Locator.testId("usage-strip")).toExist()
          yield* play.expect(Locator.testId("usage-strip-credits")).toHaveText("$0.00")
          yield* play.expect(Locator.testId("usage-strip-today")).toBeAbsent()
          yield* play.expect(Locator.testId("usage-strip-providers")).toBeAbsent()
        }).pipe(Effect.provide(idleLayer))

        // 5. Live AccountBalancesQuery ($48.84) must win over stale higher UsageSummaryQuery ($48.99) in both Sidebar and Settings
        const liveDeductedLayer = Layer.mergeAll(
          Router.memory({ routes: AppRoute, url: "/chat/usage-test-session" }),
          TestHost.layer(),
          WorkspaceQueriesSsr,
          SessionCommandsNoop,
          SessionStream.toLayer(() => Stream.succeed(sampleSnapshot)),
          DesktopHostStateQuery.toLayer(() => Effect.succeed(null)),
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
          yield* play.expect(Locator.testId("usage-strip-credits")).toHaveText("$48.84 cr")
          yield* play.click(Locator.testId("usage-strip-open-btn"))
          yield* TestClock.adjust("50 millis")
          yield* play.expect(Locator.testId("account-credits-amount")).toHaveText("$48.84")
        }).pipe(Effect.provide(liveDeductedLayer))
      })
  )
})
