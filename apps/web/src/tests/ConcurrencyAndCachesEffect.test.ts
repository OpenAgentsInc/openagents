import { Deferred, Duration, Effect, Fiber, Layer } from "effect"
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
import {
  makeSarahArchiveAndSyncLayer,
  SarahArchiveAndSyncService
} from "../server/SarahRepoAndArchive.ts"
import { ConcurrencyPoolService } from "../server/workflows/WorkflowPrimitives.ts"

describe("Server Concurrency Pools, Deduplicators & Replay Caches (#14510)", () => {
  it("releases ConcurrencyPoolManager permits on fiber interruption and defect with zero leaks", async () => {
    await Effect.runPromise(
      Effect.gen(function*() {
        const pool = yield* ConcurrencyPoolService
        const entered = yield* Deferred.make<void>()

        // Fiber 1 acquires sole permit (limit: 1) via withPermit and blocks forever
        const f1 = yield* pool
          .withPermit(
            { pool: "gpu-slot", limit: 1, runId: "run-1", stepName: "step-1" },
            () =>
              Deferred.succeed(entered, undefined).pipe(Effect.andThen(Effect.never))
          )
          .pipe(Effect.forkChild)

        yield* Deferred.await(entered)
        expect(pool.snapshotPool("gpu-slot")).toEqual({ active: 1, queued: 0 })

        // Fiber 2 queues behind Fiber 1
        const f2 = yield* pool
          .withPermit(
            { pool: "gpu-slot", limit: 1, runId: "run-2", stepName: "step-2" },
            () => Effect.succeed("f2-ran")
          )
          .pipe(Effect.forkChild)

        yield* Effect.yieldNow
        expect(pool.snapshotPool("gpu-slot").queued).toBe(1)

        // Interrupt Fiber 1 -> permit MUST be released immediately so Fiber 2 runs!
        yield* Fiber.interrupt(f1)
        const f2Result = yield* Fiber.join(f2)
        expect(f2Result).toBe("f2-ran")
        expect(pool.snapshotPool("gpu-slot")).toEqual({ active: 0, queued: 0 })

        // Also verify defect inside withPermit releases permit
        const defectExit = yield* pool
          .withPermit(
            { pool: "gpu-slot", limit: 1, runId: "run-3", stepName: "step-3" },
            () => Effect.die("boom")
          )
          .pipe(Effect.exit)
        expect(defectExit._tag).toBe("Failure")
        expect(pool.snapshotPool("gpu-slot")).toEqual({ active: 0, queued: 0 })
      }).pipe(Effect.provide(ConcurrencyPoolService.layer))
    )
  })

  it("evicts WebhookDeliveryDeduplicatorService and Nip98ReplayCacheService entries deterministically under TestClock", async () => {
    const layer = Layer.mergeAll(
      TestClock.layer(),
      makeWebhookDeliveryDeduplicatorLayer({ capacity: 64, ttlMs: 5_000 }),
      makePrFixIterationTrackerLayer({ maxEntries: 2 }),
      makeNip98ReplayCacheLayer({ maxEntries: 64, ttlMs: 10_000 }),
      DesktopPairingStoreService.layer,
      makeSarahArchiveAndSyncLayer()
    )

    await Effect.runPromise(
      Effect.gen(function*() {
        const dedupe = yield* WebhookDeliveryDeduplicatorService
        const tracker = yield* PrFixIterationTrackerService
        const replay = yield* Nip98ReplayCacheService
        const pairing = yield* DesktopPairingStoreService
        const sarah = yield* SarahArchiveAndSyncService
        expect(sarah).toBeDefined()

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
