import { Duration, Effect, Layer } from "effect"
import { TestClock } from "effect/testing"
import { describe, expect, it } from "vitest"
import { makeNip98ReplayCacheLayer, Nip98ReplayCacheService } from "../server/Auth.ts"
import {
  DesktopPairingStoreService,
  PAIRING_TTL_MS
} from "../server/DesktopPairingStore.ts"
import {
  makePrFixIterationTrackerLayer,
  makeWebhookDeliveryDeduplicatorLayer,
  PrFixIterationTrackerService,
  WebhookDeliveryDeduplicatorService
} from "../server/GitHubWebhookService.ts"

describe("Server Deduplicators & Replay Caches (#14510)", () => {
  it("evicts WebhookDeliveryDeduplicatorService and Nip98ReplayCacheService entries deterministically under TestClock", async () => {
    const layer = Layer.mergeAll(
      TestClock.layer(),
      makeWebhookDeliveryDeduplicatorLayer({ capacity: 64, ttlMs: 5_000 }),
      makePrFixIterationTrackerLayer({ maxEntries: 2 }),
      makeNip98ReplayCacheLayer({ maxEntries: 64, ttlMs: 10_000 }),
      DesktopPairingStoreService.layer
    )

    await Effect.runPromise(
      Effect.gen(function*() {
        const dedupe = yield* WebhookDeliveryDeduplicatorService
        const tracker = yield* PrFixIterationTrackerService
        const replay = yield* Nip98ReplayCacheService
        const pairing = yield* DesktopPairingStoreService

        // Webhook delivery deduplication with TestClock TTL
        expect(yield* dedupe.recordIfNew("deliv-1")).toBe(true)
        expect(yield* dedupe.recordIfNew("deliv-1")).toBe(false)
        yield* TestClock.adjust(Duration.millis(5_001))
        expect(yield* dedupe.recordIfNew("deliv-1")).toBe(true)

        // PR fix iteration tracker bounded LRU via Ref
        expect(yield* tracker.setCount("Org/Repo", 1, 2)).toBe(2)
        expect(yield* tracker.setCount("Org/Repo", 2, 1)).toBe(1)
        expect(yield* tracker.setCount("Org/Repo", 3, 1)).toBe(1)
        expect(yield* tracker.size).toBe(2)
        expect(yield* tracker.getCount("Org/Repo", 1)).toBe(0)
        expect(yield* tracker.getCount("Org/Repo", 3)).toBe(1)

        // NIP-98 replay cache with TestClock TTL
        expect(yield* replay.checkAndRecord("evt_abc")).toBe(true)
        expect(yield* replay.checkAndRecord("evt_abc")).toBe(false)
        yield* TestClock.adjust(Duration.millis(10_001))
        expect(yield* replay.checkAndRecord("evt_abc")).toBe(true)

        // DesktopPairingStoreService with TestClock expiry
        const init = yield* pairing.initPairingEffect(
          { hostname: "MacBook-Pro" },
          { origin: "https://openagents.com" }
        )
        const approved = yield* pairing.approvePairingEffect(init.code, {
          accountId: "acct_1",
          token: "tok_1",
          origin: "https://openagents.com",
          expiresAtMs: Date.now() + 60_000,
          command: "openagents connect"
        })
        expect(approved.ok).toBe(true)

        // Expire a second pairing via TestClock
        const init2 = yield* pairing.initPairingEffect(
          { hostname: "Studio" },
          { origin: "https://openagents.com" }
        )
        yield* TestClock.adjust(Duration.millis(PAIRING_TTL_MS + 1))
        const claimedExpired = yield* pairing.claimPairingEffect(init2.pollToken)
        expect(claimedExpired.status).toBe("not_found")
      }).pipe(Effect.provide(layer))
    )
  })
})
