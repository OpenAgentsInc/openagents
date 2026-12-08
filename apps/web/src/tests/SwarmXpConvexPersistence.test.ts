import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { TestConfect as TestConfect_ } from "@confect/test"
import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import {
  answerSwarmXpChallengeFromFile,
  createNewSeederIdentity,
  createSignedSeederLinkEvent,
  indexLocalFileBep52Merkle
} from "@openagentsinc/agent"
import {
  BEP52_BLOCK_BYTES,
  formatUtcIsoWeekEpoch,
  generateNostrKeypair
} from "@openagentsinc/shared/swarm-xp.ts"
import convexSchema from "../../confect/_generated/convexSchema"
import refs from "../../confect/_generated/refs"
import confectSchema from "../../confect/_generated/schema"
import {
  type ConvexAdminClientApi,
  ConvexAdminError
} from "../server/ConvexAdminClient.ts"
import { CreditLedgerService } from "../server/CreditLedgerService.ts"
import { SwarmXpRewardsService } from "../server/SwarmXpRewardsService.ts"

const TestConfect = TestConfect_.TestConfect<typeof confectSchema>()

const convexModules = {
  ...import.meta.glob([
    "../../convex/**/*.ts",
    "../../convex/**/*.js",
    "!../../convex/**/*.*.*"
  ]),
  "../../convex/_generated/api.js": async () => ({})
}

const makeConfectTestLayer = () =>
  TestConfect_.layer(confectSchema, convexSchema, convexModules)

/**
 * Bridges a real @confect/test database directly to ConvexAdminClientApi so
 * SwarmXpRewardsService and CreditLedgerService run against real Convex tables
 * (xpIdentityLinks, xpVerifiedAwards, swarmRewardEpochs, creditGrants, creditLedger, accountBalances).
 */
const makeTestConfectAdminBridge = (
  testConfect: Effect.Success<typeof TestConfect>
): ConvexAdminClientApi => {
  const internalGroups = refs.internal as Record<string, Record<string, unknown>>

  const resolveInternalRef = (fnPath: string) => {
    const [group, fnName] = fnPath.split(":")
    if (!group || !fnName) {
      throw new ConvexAdminError(`Invalid internal function path: ${fnPath}`, 400)
    }
    const ref = internalGroups[group]?.[fnName]
    if (!ref) {
      throw new ConvexAdminError(`Unknown internal function ref: ${fnPath}`, 404)
    }
    return ref
  }

  return {
    url: "https://test-confect.local",
    query: <T = unknown>(fnPath: string, args?: Record<string, unknown>) =>
      Effect.suspend(() => {
        const ref = resolveInternalRef(fnPath)
        return (
          testConfect.query as (r: unknown, a: Record<string, unknown>) => Effect.Effect<T, unknown>
        )(ref, args ?? {}).pipe(
          Effect.mapError((err) => new ConvexAdminError(`TestConfect query ${fnPath}: ${String(err)}`, 500, err))
        )
      }),
    mutation: <T = unknown>(fnPath: string, args?: Record<string, unknown>) =>
      Effect.suspend(() => {
        const ref = resolveInternalRef(fnPath)
        return (
          testConfect.mutation as (r: unknown, a: Record<string, unknown>) => Effect.Effect<T, unknown>
        )(ref, args ?? {}).pipe(
          Effect.mapError((err) => new ConvexAdminError(`TestConfect mutation ${fnPath}: ${String(err)}`, 500, err))
        )
      }),
    action: (fnPath: string) =>
      Effect.fail(new ConvexAdminError(`Action ${fnPath} not wired in TestConfect bridge`, 501)),
    watchDesktopExec: () => Effect.succeed(null)
  }
}

describe("Swarm XP Convex Persistence & Cold Restart Durability (#14534)", () => {
  it.effect(
    "enforces transactional identity uniqueness, award deduplication, revocation, and epoch budget circuit breaker in Convex tables",
    () =>
      Effect.gen(function*() {
        const testConfect = yield* TestConfect
        const now = Date.UTC(2026, 11, 8, 12, 0, 0)

        // 1. Identity link uniqueness + GitHub Sybil resistance + maxKeysPerAccount
        const link1 = yield* testConfect.mutation(refs.internal.swarmXp.upsertIdentityLinkInternal, {
          accountId: "acct_test_1",
          seederPubkey: "11".repeat(32),
          githubUserId: "gh_test_1001",
          linkEventId: "aa".repeat(32),
          linkEventJson: "{}",
          linkedAtMs: now,
          maxKeysPerAccount: 2
        })
        expect(link1).toEqual({ ok: true, alreadyLinked: false })

        // Re-linking same key to same account is idempotent
        const link1Dup = yield* testConfect.mutation(refs.internal.swarmXp.upsertIdentityLinkInternal, {
          accountId: "acct_test_1",
          seederPubkey: "11".repeat(32),
          githubUserId: "gh_test_1001",
          linkEventId: "aa".repeat(32),
          linkEventJson: "{}",
          linkedAtMs: now + 1000,
          maxKeysPerAccount: 2
        })
        expect(link1Dup).toEqual({ ok: true, alreadyLinked: true })

        // Same seeder pubkey on a different account fails with already_linked_elsewhere
        const crossKey = yield* testConfect.mutation(refs.internal.swarmXp.upsertIdentityLinkInternal, {
          accountId: "acct_test_2",
          seederPubkey: "11".repeat(32),
          githubUserId: "gh_test_2002",
          linkEventId: "ab".repeat(32),
          linkEventJson: "{}",
          linkedAtMs: now + 2000,
          maxKeysPerAccount: 2
        })
        expect(crossKey).toEqual({ ok: false, code: "already_linked_elsewhere", alreadyLinked: false })

        // Same GitHub user on a different account fails with sybil_limit_reached
        const crossGh = yield* testConfect.mutation(refs.internal.swarmXp.upsertIdentityLinkInternal, {
          accountId: "acct_test_2",
          seederPubkey: "22".repeat(32),
          githubUserId: "gh_test_1001",
          linkEventId: "ac".repeat(32),
          linkEventJson: "{}",
          linkedAtMs: now + 3000,
          maxKeysPerAccount: 2
        })
        expect(crossGh).toEqual({ ok: false, code: "sybil_limit_reached", alreadyLinked: false })

        // Key #2 succeeds, key #3 hits maxKeysPerAccount = 2
        const link2 = yield* testConfect.mutation(refs.internal.swarmXp.upsertIdentityLinkInternal, {
          accountId: "acct_test_1",
          seederPubkey: "33".repeat(32),
          githubUserId: "gh_test_1001",
          linkEventId: "ad".repeat(32),
          linkEventJson: "{}",
          linkedAtMs: now + 4000,
          maxKeysPerAccount: 2
        })
        expect(link2).toEqual({ ok: true, alreadyLinked: false })

        const link3 = yield* testConfect.mutation(refs.internal.swarmXp.upsertIdentityLinkInternal, {
          accountId: "acct_test_1",
          seederPubkey: "44".repeat(32),
          githubUserId: "gh_test_1001",
          linkEventId: "ae".repeat(32),
          linkEventJson: "{}",
          linkedAtMs: now + 5000,
          maxKeysPerAccount: 2
        })
        expect(link3).toEqual({ ok: false, code: "sybil_limit_reached", alreadyLinked: false })

        const acctLinks = yield* testConfect.query(refs.internal.swarmXp.listIdentityLinksByAccountInternal, {
          accountId: "acct_test_1"
        })
        expect(acctLinks.length).toBe(2)

        // 2. Verified award recording + deduplication by uniquenessKey + revocation
        const awardRec1 = yield* testConfect.mutation(refs.internal.swarmXp.recordVerifiedAwardInternal, {
          awardEventId: "f1".repeat(32),
          refereePubkey: "99".repeat(32),
          questId: "q1".repeat(32),
          questCoordinate: "3191:" + "99".repeat(32) + ":swarm.test:1",
          uniquenessKey: "ukey:2026-W50:btmh1:seeder1",
          seederPubkey: "11".repeat(32),
          accountId: "acct_test_1",
          btmh: "b1".repeat(32),
          epoch: "2026-W50",
          xp: 180,
          acceptedAtSec: Math.floor(now / 1000),
          awardEventJson: "{}",
          createdAtMs: now
        })
        expect(awardRec1).toEqual({ ok: true, alreadyRecorded: false })

        // Duplicate uniquenessKey is idempotently rejected
        const awardRecDup = yield* testConfect.mutation(refs.internal.swarmXp.recordVerifiedAwardInternal, {
          awardEventId: "f2".repeat(32),
          refereePubkey: "99".repeat(32),
          questId: "q1".repeat(32),
          questCoordinate: "3191:" + "99".repeat(32) + ":swarm.test:1",
          uniquenessKey: "ukey:2026-W50:btmh1:seeder1",
          seederPubkey: "11".repeat(32),
          accountId: "acct_test_1",
          btmh: "b1".repeat(32),
          epoch: "2026-W50",
          xp: 180,
          acceptedAtSec: Math.floor(now / 1000) + 10,
          awardEventJson: "{}",
          createdAtMs: now + 10_000
        })
        expect(awardRecDup).toEqual({ ok: true, alreadyRecorded: true })

        // Revocation patches the stored record
        const revOk = yield* testConfect.mutation(refs.internal.swarmXp.revokeVerifiedAwardInternal, {
          awardEventId: "f1".repeat(32),
          revocationEventId: "r1".repeat(32),
          revocationReason: "checker_audit_failed",
          revokedAtMs: now + 20_000
        })
        expect(revOk).toEqual({ ok: true, accountId: "acct_test_1" })

        const revMissing = yield* testConfect.mutation(refs.internal.swarmXp.revokeVerifiedAwardInternal, {
          awardEventId: "00".repeat(32),
          revocationEventId: "r2".repeat(32),
          revocationReason: "nope",
          revokedAtMs: now + 21_000
        })
        expect(revMissing).toEqual({ ok: false })

        const awards = yield* testConfect.query(refs.internal.swarmXp.listVerifiedAwardsByAccountInternal, {
          accountId: "acct_test_1"
        })
        expect(awards.length).toBe(1)
        expect(awards[0]?.revokedAtMs).toBe(now + 20_000)
        expect(awards[0]?.revocationReason).toBe("checker_audit_failed")

        // 3. Monthly global reward budget pool & circuit breaker
        const r1 = yield* testConfect.mutation(refs.internal.swarmXp.reserveEpochBudgetInternal, {
          monthKey: "2026-12",
          defaultBudgetMicros: 10_000_000, // $10.00 pool
          deltaMicros: 7_000_000, // $7.00
          nowMs: now
        })
        expect(r1).toEqual({
          ok: true,
          budgetMicros: 10_000_000,
          disbursedMicros: 7_000_000,
          remainingMicros: 3_000_000
        })

        // Next $5.00 exceeds remaining $3.00 -> budget_pool_exhausted
        const r2 = yield* testConfect.mutation(refs.internal.swarmXp.reserveEpochBudgetInternal, {
          monthKey: "2026-12",
          defaultBudgetMicros: 10_000_000,
          deltaMicros: 5_000_000,
          nowMs: now + 1000
        })
        expect(r2).toEqual({
          ok: false,
          code: "budget_pool_exhausted",
          budgetMicros: 10_000_000,
          disbursedMicros: 7_000_000,
          remainingMicros: 3_000_000
        })

        const epochDoc = yield* testConfect.query(refs.internal.swarmXp.getRewardEpochInternal, {
          monthKey: "2026-12"
        })
        expect(epochDoc?.disbursedMicros).toBe(7_000_000)
        expect(epochDoc?.grantCount).toBe(1)
      }).pipe(Effect.provide(makeConfectTestLayer()))
  )

  it.effect(
    "preserves linked keys, verified XP, claimed Pro USD credits, budget pool, and revocations across a cold SwarmXpRewardsService restart",
    () =>
      Effect.gen(function*() {
        const testConfect = yield* TestConfect
        const convexAdmin = makeTestConfectAdminBridge(testConfect)
        const creditLedger = CreditLedgerService.makeConvex(convexAdmin, { enforceBalance: true })

        const refKeys = generateNostrKeypair()
        const chkKeys = generateNostrKeypair()
        let fakeNowMs = Date.UTC(2026, 11, 8, 12, 0, 0)
        const epoch = formatUtcIsoWeekEpoch(fakeNowMs)

        const tmpDir = yield* Effect.promise(() => fs.mkdtemp(path.join(os.tmpdir(), "oa-swarm-convex-")))
        try {
          const modelPath = path.join(tmpDir, "convex-test-model.gguf")
          const rawBytes = new Uint8Array(12 * BEP52_BLOCK_BYTES + 321)
          for (let i = 0; i < rawBytes.length; i++) {
            rawBytes[i] = (i * 41 + 7) & 0xff
          }
          yield* Effect.promise(() => fs.writeFile(modelPath, rawBytes))
          const merkleIdx = yield* Effect.promise(() => indexLocalFileBep52Merkle(modelPath))

          const questCfg = {
            questId: "swarm.convex-durability.2026-w50",
            title: "Seed Convex Durability Model (Tier S)",
            btmh: merkleIdx.piecesRoot,
            piecesRoot: merkleIdx.piecesRoot,
            expectedBytes: 36_000_000_000, // 180 XP
            observedSeeders: 2,
            minPasses: 2,
            minDistinctDays: 2,
            minSpacingSec: 60,
            epoch
          }

          // --- Instance A (warm) ---
          const svcA = SwarmXpRewardsService.make(creditLedger, {
            refereePrivateKeyHex: refKeys.privateKeyHex,
            checkerPrivateKeyHex: chkKeys.privateKeyHex,
            globalMonthlyPoolMicros: 25_000_000, // $25.00 pool
            defaultMinPasses: 2,
            defaultMinDistinctDays: 2,
            defaultMinSpacingSec: 60,
            now: () => fakeNowMs,
            convexAdmin
          })
          expect(svcA.persistenceMode).toBe("convex")
          yield* svcA.registerQuest(questCfg, fakeNowMs)

          const testAccount = "acct_test_convex_restart_1"
          const seeder = createNewSeederIdentity()
          const linkEv = createSignedSeederLinkEvent({
            seederPrivateKeyHex: seeder.privateKeyHex,
            accountId: testAccount,
            nowSec: Math.floor(fakeNowMs / 1000)
          })
          yield* svcA.linkSeederKey({
            accountId: testAccount,
            githubUserId: "gh_convex_test_42",
            linkEvent: linkEv,
            nowMs: fakeNowMs
          })

          // Pass #1 (day 1)
          const ch1 = yield* svcA.createChallenge({
            accountId: testAccount,
            seederPubkey: seeder.pubkeyHex,
            btmh: questCfg.btmh,
            totalBlocks: merkleIdx.totalBlocks,
            nowMs: fakeNowMs
          })
          const ans1 = yield* Effect.promise(() =>
            answerSwarmXpChallengeFromFile({
              filePath: modelPath,
              precomputedIndex: merkleIdx,
              seederPrivateKeyHex: seeder.privateKeyHex,
              challenge: ch1,
              nowSec: Math.floor((fakeNowMs + 25) / 1000)
            })
          )
          const sub1 = yield* svcA.submitChallengeProof({
            accountId: testAccount,
            challengeId: ch1.challengeId,
            proofs: ans1.proofs,
            responseEvent: ans1.responseEvent,
            reportedBurstMs: 25,
            nowMs: fakeNowMs + 25
          })
          expect(sub1.ok).toBe(true)
          expect(sub1.awardedEvent).toBeNull()

          // Pass #2 (day 2) -> mints signed 3193 award & persists to Convex
          fakeNowMs += 86_400_000
          const ch2 = yield* svcA.createChallenge({
            accountId: testAccount,
            seederPubkey: seeder.pubkeyHex,
            btmh: questCfg.btmh,
            totalBlocks: merkleIdx.totalBlocks,
            nowMs: fakeNowMs
          })
          const ans2 = yield* Effect.promise(() =>
            answerSwarmXpChallengeFromFile({
              filePath: modelPath,
              precomputedIndex: merkleIdx,
              seederPrivateKeyHex: seeder.privateKeyHex,
              challenge: ch2,
              nowSec: Math.floor((fakeNowMs + 30) / 1000)
            })
          )
          const sub2 = yield* svcA.submitChallengeProof({
            accountId: testAccount,
            challengeId: ch2.challengeId,
            proofs: ans2.proofs,
            responseEvent: ans2.responseEvent,
            reportedBurstMs: 30,
            nowMs: fakeNowMs + 30
          })
          expect(sub2.ok).toBe(true)
          expect(sub2.awardedEvent).not.toBeNull()
          const awardId = sub2.awardedEvent!.id

          // Claim rewards on Instance A (180 XP -> $5.00 First Verified Seed milestone)
          const claimA = yield* svcA.claimRewards({
            accountId: testAccount,
            githubUserId: "gh_convex_test_42",
            nowMs: fakeNowMs + 1000
          })
          expect(claimA.ok).toBe(true)
          expect(claimA.grantedMicros).toBe(5_000_000)

          // --- Instance B (cold restart: brand-new empty in-memory maps, same Convex DB) ---
          const svcB = SwarmXpRewardsService.make(creditLedger, {
            refereePrivateKeyHex: refKeys.privateKeyHex,
            checkerPrivateKeyHex: chkKeys.privateKeyHex,
            globalMonthlyPoolMicros: 25_000_000,
            defaultMinPasses: 2,
            defaultMinDistinctDays: 2,
            defaultMinSpacingSec: 60,
            now: () => fakeNowMs + 5_000,
            convexAdmin
          })
          yield* svcB.registerQuest(questCfg, fakeNowMs + 5_000)

          const statusB = yield* svcB.getAccountStatus(testAccount, fakeNowMs + 5_000)
          expect(statusB.linkedSeederPubkeys).toEqual([seeder.pubkeyHex])
          expect(statusB.totalXp).toBe(180)
          expect(statusB.weeklyXp).toBe(180)
          expect(statusB.level).toBe(1)
          expect(statusB.verifiedAwardsCount).toBe(1)
          expect(statusB.revokedAwardsCount).toBe(0)
          expect(statusB.creditBalanceUsdMicros).toBe(5_000_000)
          expect(statusB.claimableRewardMicros).toBe(0) // Already claimed before restart!
          expect(statusB.globalPoolRemainingMicros).toBe(20_000_000) // $25 - $5 = $20 left
          expect(statusB.grants.length).toBe(2) // $2.00 first milestone + $3.00 weekly stipend = $5.00

          // Cold instance can issue a new challenge for the persisted seeder pubkey
          const chCold = yield* svcB.createChallenge({
            accountId: testAccount,
            seederPubkey: seeder.pubkeyHex,
            btmh: questCfg.btmh,
            totalBlocks: merkleIdx.totalBlocks,
            nowMs: fakeNowMs + 6_000
          })
          expect(chCold.btmh).toBe(questCfg.btmh)

          // Cold instance rejects another account trying to link the same seeder pubkey
          const thiefLink = createSignedSeederLinkEvent({
            seederPrivateKeyHex: seeder.privateKeyHex,
            accountId: "acct_test_thief",
            nowSec: Math.floor((fakeNowMs + 7_000) / 1000)
          })
          const thiefRes = yield* svcB
            .linkSeederKey({
              accountId: "acct_test_thief",
              linkEvent: thiefLink,
              nowMs: fakeNowMs + 7_000
            })
            .pipe(Effect.result)
          expect(thiefRes._tag).toBe("Failure")

          // Cold instance can revoke the persisted 3193 award purely through Convex
          const revB = yield* svcB.revokeAward({
            awardEventId: awardId,
            reason: "post_restart_audit_revocation",
            nowMs: fakeNowMs + 8_000
          })
          expect(revB.ok).toBe(true)

          const afterRevStatus = yield* svcB.getAccountStatus(testAccount, fakeNowMs + 9_000)
          expect(afterRevStatus.totalXp).toBe(0)
          expect(afterRevStatus.verifiedAwardsCount).toBe(0)
          expect(afterRevStatus.revokedAwardsCount).toBe(1)
        } finally {
          yield* Effect.promise(() => fs.rm(tmpDir, { recursive: true, force: true }))
        }
      }).pipe(Effect.provide(makeConfectTestLayer()))
  )
})
