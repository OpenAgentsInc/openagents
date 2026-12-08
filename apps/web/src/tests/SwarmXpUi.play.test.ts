// @vitest-environment happy-dom
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { Effect } from "effect"
import { describe, expect, it } from "@effect/vitest"
import { SwarmXpRewardsPanel } from "../client/components/SwarmXpRewardsPanel.ts"

const makeStatus = (overrides: Record<string, unknown> = {}) => ({
  accountId: "test_ui_seeder_01",
  epoch: "2026-W50",
  refereePubkey: "a".repeat(64),
  checkerPubkey: "b".repeat(64),
  linkedSeederPubkeys: [],
  totalXp: 0,
  weeklyXp: 0,
  level: 0,
  curve: "trainer-curve-v1",
  currentLevelFloorXp: 0,
  nextLevelThresholdXp: 100,
  progressRatio: 0,
  quests: [
    {
      questId: "swarm.qwen4.2026-w50",
      title: "Seed Qwen4-35B-A3B Q4_K_M (2026-W50)",
      btmh: "d30bc8b84bbc05d88bded31c856bb75260608c24f26e2ef253946a7f351ffa6c",
      piecesRoot: "4689736b18cb45291bb85217a07074e5de390fe24843d8990f63da865063505f",
      epoch: "2026-W50",
      tier: "S",
      awardXp: 180,
      passCount: 0,
      minPasses: 12,
      distinctDays: 0,
      minDistinctDays: 4,
      awarded: false,
      awardEventId: null
    }
  ],
  verifiedAwardsCount: 0,
  revokedAwardsCount: 0,
  claimableRewardMicros: 0,
  monthlyEarnedMicros: 0,
  monthlyCapMicros: 25_000_000,
  globalPoolRemainingMicros: 5_000_000_000,
  creditBalanceUsdMicros: 0,
  grants: [],
  ...overrides
})

describe("SwarmXpRewardsPanel UI (#14534, #14537)", () => {
  it.effect("renders verified XP, Level, check progress, and USD-only Pro credits and executes Link + Claim flows", () =>
    Effect.gen(function*() {
      const origFetch = globalThis.fetch
      const origBridge = (window as unknown as Record<string, unknown>)["openagentsDesktop"]
      const linkedPubkey = "c".repeat(64)

      let currentStatus = makeStatus()

      ;(window as unknown as Record<string, unknown>)["openagentsDesktop"] = {
        invoke: async (method: string) => {
          if (method === "localModelSignSwarmXpLink") {
            return {
              ok: true,
              pubkeyHex: linkedPubkey,
              npub: "npub1test",
              linkEvent: {
                id: "1".repeat(64),
                pubkey: linkedPubkey,
                created_at: 1_796_740_000,
                kind: 13195,
                tags: [["t", "oa:xp:link:v1"]],
                content: "{}",
                sig: "2".repeat(128)
              }
            }
          }
          return { ok: false, error: "unexpected" }
        }
      }

      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
        if (url.endsWith("/api/xp/swarm/status")) {
          return new Response(JSON.stringify(currentStatus), {
            status: 200,
            headers: { "content-type": "application/json" }
          })
        }
        if (url.endsWith("/api/xp/swarm/link")) {
          currentStatus = makeStatus({
            linkedSeederPubkeys: [linkedPubkey],
            totalXp: 180,
            weeklyXp: 180,
            level: 1,
            verifiedAwardsCount: 1,
            claimableRewardMicros: 5_000_000
          })
          return new Response(
            JSON.stringify({ ok: true, seederPubkey: linkedPubkey, status: currentStatus }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        if (url.endsWith("/api/xp/swarm/claim")) {
          currentStatus = makeStatus({
            linkedSeederPubkeys: [linkedPubkey],
            totalXp: 180,
            weeklyXp: 180,
            level: 1,
            verifiedAwardsCount: 1,
            claimableRewardMicros: 0,
            monthlyEarnedMicros: 5_000_000,
            creditBalanceUsdMicros: 5_000_000
          })
          return new Response(
            JSON.stringify({
              ok: true,
              grantedMicros: 5_000_000,
              newGrants: [],
              skippedReasons: [],
              status: currentStatus
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        return new Response("not found", { status: 404 })
      }) as typeof fetch

      try {
        const play = yield* HtmlPlay.make(SwarmXpRewardsPanel, {
          accountId: "test_ui_seeder_01"
        })
        yield* TestHost.settle
        yield* Effect.promise(() => new Promise((r) => setTimeout(r, 10)))
        yield* TestHost.settle

        yield* play.expect(Locator.testId("swarm-xp-level-row")).toHaveText(/Level 0.*0 XP/)
        yield* play.expect(Locator.testId("swarm-xp-link-btn")).toHaveText(/Link key/)

        // Strict Darklit & v1 UI rules: two-tone InlinePair, USD-only, zero resting prose, zero internals
        yield* play.expect(Locator.className("oa-inline-pair")).toExist()
        yield* play.expect(Locator.className("oa-settings-note")).toBeAbsent()
        const bodyText0 = (document.body.textContent ?? "").toLowerCase()
        expect(bodyText0).not.toContain("sats")
        expect(bodyText0).not.toContain("bitcoin")
        expect(bodyText0).not.toContain("lightning")
        expect(bodyText0).not.toContain("bep 52")
        expect(bodyText0).not.toContain("nip-xp")

        // Click Link key -> updates to Level 1 · 180 XP and enables Claim $5.00
        yield* play.click(Locator.testId("swarm-xp-link-btn"))
        yield* Effect.promise(() => new Promise((r) => setTimeout(r, 10)))
        yield* TestHost.settle

        yield* play.expect(Locator.testId("swarm-xp-level-row")).toHaveText(/Level 1.*180 XP/)
        yield* play.expect(Locator.testId("swarm-xp-claim-btn")).toHaveText(/Claim \$5\.00/)

        // Click Claim $5.00 -> settles Pro USD credits and displays $5.00 balance
        yield* play.click(Locator.testId("swarm-xp-claim-btn"))
        yield* Effect.promise(() => new Promise((r) => setTimeout(r, 10)))
        yield* TestHost.settle

        yield* play.expect(Locator.testId("swarm-xp-credits-row")).toHaveText(/\$5\.00/)
        yield* play.expect(Locator.testId("swarm-xp-notice")).toHaveText(
          /Granted \$5\.00 in Pro credits for 30 days\./
        )
      } finally {
        globalThis.fetch = origFetch
        ;(window as unknown as Record<string, unknown>)["openagentsDesktop"] = origBridge
      }
    }).pipe(Effect.provide(TestHost.layer()))
  )
})
