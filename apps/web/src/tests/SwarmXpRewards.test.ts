import fs from "node:fs/promises"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import {
  answerSwarmXpChallengeFromFile,
  createNewSeederIdentity,
  createSignedSeederLinkEvent,
  indexLocalFileBep52Merkle
} from "@openagentsinc/agent"
import {
  BEP52_BLOCK_BYTES,
  computeTrainerLevel,
  formatUtcIsoWeekEpoch,
  SWARM_XP_KINDS,
  verifyNostrEvent
} from "@openagentsinc/shared/swarm-xp.ts"
import { Auth, signNativeAccessToken } from "../server/Auth.ts"
import { CreditLedgerService } from "../server/CreditLedgerService.ts"
import { SwarmXpRoutes } from "../server/routes/swarmXpRoutes.ts"
import { SwarmXpRewardsService } from "../server/SwarmXpRewardsService.ts"

const TEST_SECRET = "test-swarm-xp-rewards-secret-0123456789abcdef"

describe("Torrent Seeding XP (NIP-XP swarm-seed) -> Pro USD Credits Live E2E (#14534, #14536)", () => {
  it.effect(
    "completes full isolated test-account flow: link key -> BEP 52 Merkle checks -> signed 3193 XP award -> ACID Pro USD credit grant -> revocation clawback",
    () =>
      Effect.gen(function*() {
        const tmpDir = yield* Effect.promise(() => fs.mkdtemp(path.join(os.tmpdir(), "oa-swarm-xp-e2e-")))
        try {
          // 1. Create a real multi-block local model artifact on disk (20 blocks = 320 KiB + 777 B tail).
          const modelPath = path.join(tmpDir, "test-model-q4km.gguf")
          const rawBytes = new Uint8Array(20 * BEP52_BLOCK_BYTES + 777)
          for (let i = 0; i < rawBytes.length; i++) {
            rawBytes[i] = (i * 73 + 19) & 0xff
          }
          yield* Effect.promise(() => fs.writeFile(modelPath, rawBytes))
          const merkleIdx = yield* Effect.promise(() => indexLocalFileBep52Merkle(modelPath))

          // 2. Spin up real CreditLedgerService + SwarmXpRewardsService + HTTP SwarmXpRoutes.
          let fakeNowMs = Date.UTC(2026, 11, 8, 12, 0, 0)
          const creditLedger = CreditLedgerService.makeMemory({ enforceBalance: true })
          const swarmXpService = SwarmXpRewardsService.make(creditLedger, {
            now: () => fakeNowMs,
            defaultMinPasses: 2,
            defaultMinDistinctDays: 2,
            defaultMinSpacingSec: 60
          })

          // Register an isolated test quest matching our real temp file's BEP 52 piecesRoot.
          const testBtmh = merkleIdx.piecesRoot
          const epoch = formatUtcIsoWeekEpoch(fakeNowMs)
          yield* swarmXpService.registerQuest(
            {
              questId: "swarm.test-e2e-model.2026-w50",
              title: "Seed Test E2E Model (Tier S)",
              btmh: testBtmh,
              piecesRoot: merkleIdx.piecesRoot,
              expectedBytes: 36_000_000_000, // Tier S -> 120 base + 60 scarce = 180 XP
              observedSeeders: 2,
              minPasses: 2,
              minDistinctDays: 2,
              minSpacingSec: 60,
              epoch
            },
            fakeNowMs
          )

          const authLayer = Layer.succeed(
            Auth,
            Auth.make({
              mode: "required",
              sessionSecret: TEST_SECRET,
              apiTokens: new Map(),
              defaultDevAccount: "dev_test"
            })
          )

          // Use WebHandler directly for realistic HTTP request/response dispatch.
          const webHandler = HttpRouter.toWebHandler(
            SwarmXpRoutes.pipe(
              Layer.provideMerge(HttpServer.layerServices),
              Layer.provide(
                Layer.mergeAll(
                  authLayer,
                  Layer.succeed(CreditLedgerService, creditLedger),
                  Layer.succeed(SwarmXpRewardsService, swarmXpService)
                )
              )
            )
          )
          const callRoute = (req: Request) =>
            (webHandler.handler as unknown as (request: Request) => Promise<Response>)(req)

          try {
            // Isolated synthetic test account (NEVER touches owner's real account/XP).
            const testAccountId = "test_swarm_seeder_acct_01"
            const testGithubId = "99004201"
            const userToken = signNativeAccessToken(
              {
                accountId: testAccountId,
                kind: "person",
                label: "Swarm XP Test Bot",
                email: "swarm-xp-test@openagents.test"
              },
              TEST_SECRET
            )
            const adminToken = signNativeAccessToken(
              {
                accountId: "wos_admin_referee",
                kind: "person",
                label: "Admin Referee",
                email: "chris@openagents.com"
              },
              TEST_SECRET
            )
            const userHeaders = {
              authorization: `Bearer ${userToken}`,
              "content-type": "application/json"
            }
            const adminHeaders = {
              authorization: `Bearer ${adminToken}`,
              "content-type": "application/json"
            }

            // 3. Generate fresh ephemeral BIP-340 Seeder Key and link via POST /api/xp/swarm/link.
            const seederId = createNewSeederIdentity()
            const linkEvent = createSignedSeederLinkEvent({
              seederPrivateKeyHex: seederId.privateKeyHex,
              accountId: testAccountId,
              nowSec: Math.floor(fakeNowMs / 1000)
            })
            const linkRes = yield* Effect.promise(() =>
              callRoute(
                new Request("https://openagents.test/api/xp/swarm/link", {
                  method: "POST",
                  headers: userHeaders,
                  body: JSON.stringify({ linkEvent, githubUserId: testGithubId })
                })
              )
            )
            expect(linkRes.status).toBe(200)
            const linkJson = (yield* Effect.promise(() => linkRes.json())) as {
              ok: boolean
              seederPubkey: string
              status: { linkedSeederPubkeys: string[]; totalXp: number; level: number }
            }
            expect(linkJson.ok).toBe(true)
            expect(linkJson.seederPubkey).toBe(seederId.pubkeyHex)
            expect(linkJson.status.linkedSeederPubkeys).toContain(seederId.pubkeyHex)
            expect(linkJson.status.totalXp).toBe(0)

            // 3b. Sybil defense: second account attempting to link the same Seeder Key or GitHub ID is rejected (409).
            const sybilToken = signNativeAccessToken(
              {
                accountId: "test_sybil_acct_02",
                kind: "person",
                label: "Sybil Test Bot",
                email: "sybil@openagents.test"
              },
              TEST_SECRET
            )
            const sybilRes = yield* Effect.promise(() =>
              callRoute(
                new Request("https://openagents.test/api/xp/swarm/link", {
                  method: "POST",
                  headers: { authorization: `Bearer ${sybilToken}`, "content-type": "application/json" },
                  body: JSON.stringify({
                    linkEvent: createSignedSeederLinkEvent({
                      seederPrivateKeyHex: seederId.privateKeyHex,
                      accountId: "test_sybil_acct_02",
                      nowSec: Math.floor(fakeNowMs / 1000)
                    }),
                    githubUserId: testGithubId
                  })
                })
              )
            )
            expect(sybilRes.status).toBe(409)

            // 4. Day 1: Request challenge -> submit a 1-bit TAMPERED proof first -> MUST fail with seed-fail!
            const badChRes = yield* Effect.promise(() =>
              callRoute(
                new Request("https://openagents.test/api/xp/swarm/challenge", {
                  method: "POST",
                  headers: userHeaders,
                  body: JSON.stringify({
                    seederPubkey: seederId.pubkeyHex,
                    btmh: testBtmh,
                    totalBlocks: merkleIdx.totalBlocks
                  })
                })
              )
            )
            expect(badChRes.status).toBe(200)
            const badChallenge = (yield* Effect.promise(() => badChRes.json())) as {
              challengeId: string
              challengeNonce: string
              btmh: string
              piecesRoot: string
              totalBlocks: number
              blockIndices: number[]
            }
            const realAnsForTamper = yield* Effect.promise(() =>
              answerSwarmXpChallengeFromFile({
                filePath: modelPath,
                seederPrivateKeyHex: seederId.privateKeyHex,
                challenge: badChallenge,
                precomputedIndex: merkleIdx,
                nowSec: Math.floor(fakeNowMs / 1000)
              })
            )
            // Corrupt proof[0] base64
            const tamperedProofs = realAnsForTamper.proofs.map((p, idx) =>
              idx === 0 ? { ...p, blockBase64: Buffer.from("corrupted-block").toString("base64") } : p
            )
            const badSubmitRes = yield* Effect.promise(() =>
              callRoute(
                new Request("https://openagents.test/api/xp/swarm/challenge/submit", {
                  method: "POST",
                  headers: userHeaders,
                  body: JSON.stringify({
                    challengeId: badChallenge.challengeId,
                    proofs: tamperedProofs,
                    responseEvent: realAnsForTamper.responseEvent,
                    reportedBurstMs: 25
                  })
                })
              )
            )
            expect(badSubmitRes.status).toBe(200)
            const badSubmitJson = (yield* Effect.promise(() => badSubmitRes.json())) as {
              ok: boolean
              verdict: string
              awardedEvent: unknown
            }
            expect(badSubmitJson.ok).toBe(false)
            expect(badSubmitJson.verdict).toBe("seed-fail")
            expect(badSubmitJson.awardedEvent).toBeNull()

            // 5. Day 1: Real valid BEP 52 Merkle challenge -> seed-pass (1/2 checks, 1/2 days).
            // Advance clock 2 minutes and pass Day 1 valid check (need fail ratio <= 15%? wait: let's test on a fresh quest or add enough passes - actually with 1 fail and 2 passes fail ratio would be 33% > 15%! That proves the fail_ratio_bps gate works too! Let's run a slow-proxy check test after or pass 6 valid checks? Wait - let's assert fail_ratio_bps protection explicitly, then complete a clean second quest or raise passes to 6!)
            // Wait: 1 fail / 7 total = 14.28% (1428 bps <= 1500 bps)! Let's test BOTH:
            //   - After 2 valid passes across 2 days (with 1 prior fail -> 3333 bps > 1500 bps): STILL NOT AWARDED because fail_ratio_bps tripped!
            //   - After 6 valid passes across 2 days (1 fail / 7 total = 1428 bps <= 1500 bps): REAL SIGNED 3193 AWARD ISSUED!
            const runValidCheck = async (advanceMs: number) => {
              fakeNowMs += advanceMs
              const chRes = await callRoute(
                new Request("https://openagents.test/api/xp/swarm/challenge", {
                  method: "POST",
                  headers: userHeaders,
                  body: JSON.stringify({
                    seederPubkey: seederId.pubkeyHex,
                    btmh: testBtmh,
                    totalBlocks: merkleIdx.totalBlocks
                  })
                })
              )
              expect(chRes.status).toBe(200)
              const ch = (await chRes.json()) as {
                challengeId: string
                challengeNonce: string
                btmh: string
                piecesRoot: string
                totalBlocks: number
                blockIndices: number[]
              }
              const ans = await answerSwarmXpChallengeFromFile({
                filePath: modelPath,
                seederPrivateKeyHex: seederId.privateKeyHex,
                challenge: ch,
                precomputedIndex: merkleIdx,
                nowSec: Math.floor(fakeNowMs / 1000)
              })
              fakeNowMs += 38 // realistic 38ms local NVMe pread burst
              const subRes = await callRoute(
                new Request("https://openagents.test/api/xp/swarm/challenge/submit", {
                  method: "POST",
                  headers: userHeaders,
                  body: JSON.stringify({
                    challengeId: ch.challengeId,
                    proofs: ans.proofs,
                    responseEvent: ans.responseEvent,
                    reportedBurstMs: 38
                  })
                })
              )
              expect(subRes.status).toBe(200)
              return (await subRes.json()) as {
                ok: boolean
                verdict: string
                checkEvent: { id: string; kind: number; pubkey: string; created_at: number; tags: string[][]; content: string; sig: string }
                awardedEvent: { id: string; kind: number; pubkey: string; created_at: number; tags: string[][]; content: string; sig: string } | null
                status: {
                  totalXp: number
                  weeklyXp: number
                  level: number
                  claimableRewardMicros: number
                  verifiedAwardsCount: number
                }
              }
            }

            // Pass #1 (Day 1)
            const p1 = yield* Effect.promise(() => runValidCheck(120_000))
            expect(p1.ok).toBe(true)
            expect(p1.verdict).toBe("seed-pass")
            expect(p1.checkEvent.kind).toBe(SWARM_XP_KINDS.checkLabel)
            expect(verifyNostrEvent(p1.checkEvent).ok).toBe(true)
            expect(p1.awardedEvent).toBeNull()

            // Pass #2 (Day 2): 2 passes across 2 days, but 1 prior fail -> 3333 bps > 1500 bps -> NOT awarded yet!
            const p2 = yield* Effect.promise(() => runValidCheck(86_400_000))
            expect(p2.ok).toBe(true)
            expect(p2.awardedEvent).toBeNull()

            // Passes #3..#6 (spaced by 2 min each on Day 2) -> total 6 passes, 1 fail (1428 bps <= 1500 bps) -> AWARDED!
            yield* Effect.promise(() => runValidCheck(120_000))
            yield* Effect.promise(() => runValidCheck(120_000))
            yield* Effect.promise(() => runValidCheck(120_000))
            const p6 = yield* Effect.promise(() => runValidCheck(120_000))

            expect(p6.ok).toBe(true)
            expect(p6.awardedEvent).not.toBeNull()
            expect(p6.awardedEvent!.kind).toBe(SWARM_XP_KINDS.award)
            expect(verifyNostrEvent(p6.awardedEvent!).ok).toBe(true)
            expect(p6.status.totalXp).toBe(180) // Tier S (120) + Scarce (60)
            expect(p6.status.weeklyXp).toBe(180)
            expect(p6.status.level).toBe(computeTrainerLevel(180).level) // Level 1
            expect(p6.status.verifiedAwardsCount).toBe(1)
            // First Seed Milestone ($2.00 = 2_000_000) + Weekly Stipend for 180 XP ($3.00 = 3_000_000) = $5.00
            expect(p6.status.claimableRewardMicros).toBe(5_000_000)

            // 6. Claim Pro USD Credits via POST /api/xp/swarm/claim -> verify ACID CreditLedgerService balance!
            const claimRes = yield* Effect.promise(() =>
              callRoute(
                new Request("https://openagents.test/api/xp/swarm/claim", {
                  method: "POST",
                  headers: userHeaders,
                  body: JSON.stringify({ githubUserId: testGithubId })
                })
              )
            )
            expect(claimRes.status).toBe(200)
            const claimJson = (yield* Effect.promise(() => claimRes.json())) as {
              ok: boolean
              grantedMicros: number
              newGrants: Array<{ grantId: string; amountMicros: number }>
              status: { creditBalanceUsdMicros: number; claimableRewardMicros: number }
            }
            expect(claimJson.ok).toBe(true)
            expect(claimJson.grantedMicros).toBe(5_000_000) // $5.00 USD credits
            expect(claimJson.newGrants).toHaveLength(2)
            expect(claimJson.status.creditBalanceUsdMicros).toBe(5_000_000)
            expect(claimJson.status.claimableRewardMicros).toBe(0)

            // Verify real CreditLedgerService conservation directly!
            const ledgerSummary = yield* creditLedger.getAccountSummary(testAccountId, fakeNowMs)
            expect(ledgerSummary.balanceUsdMicros).toBe(5_000_000)

            // 6b. Duplicate claim is strictly idempotent ($0.00 extra).
            const dupClaimRes = yield* Effect.promise(() =>
              callRoute(
                new Request("https://openagents.test/api/xp/swarm/claim", {
                  method: "POST",
                  headers: userHeaders,
                  body: JSON.stringify({ githubUserId: testGithubId })
                })
              )
            )
            const dupClaimJson = (yield* Effect.promise(() => dupClaimRes.json())) as {
              grantedMicros: number
              status: { creditBalanceUsdMicros: number }
            }
            expect(dupClaimJson.grantedMicros).toBe(0)
            expect(dupClaimJson.status.creditBalanceUsdMicros).toBe(5_000_000)

            // 7. Referee Revocation (kind 3194) -> XP drops to 0 AND unspent Pro credits clawed back!
            const revRes = yield* Effect.promise(() =>
              callRoute(
                new Request("https://openagents.test/api/xp/swarm/revoke", {
                  method: "POST",
                  headers: adminHeaders,
                  body: JSON.stringify({
                    awardEventId: p6.awardedEvent!.id,
                    reason: "e2e_clawback_verification"
                  })
                })
              )
            )
            expect(revRes.status).toBe(200)
            const revJson = (yield* Effect.promise(() => revRes.json())) as {
              ok: boolean
              revocationEvent: { id: string; kind: number; pubkey: string; created_at: number; tags: string[][]; content: string; sig: string }
              clawedBackMicros: number
            }
            expect(revJson.ok).toBe(true)
            expect(revJson.revocationEvent.kind).toBe(SWARM_XP_KINDS.revocation)
            expect(verifyNostrEvent(revJson.revocationEvent).ok).toBe(true)
            expect(revJson.clawedBackMicros).toBe(5_000_000)

            // Confirm post-revocation status shows 0 XP and $0.00 balance.
            const finalStatusRes = yield* Effect.promise(() =>
              callRoute(
                new Request("https://openagents.test/api/xp/swarm/status", {
                  method: "GET",
                  headers: userHeaders
                })
              )
            )
            const finalStatus = (yield* Effect.promise(() => finalStatusRes.json())) as {
              totalXp: number
              level: number
              revokedAwardsCount: number
              creditBalanceUsdMicros: number
            }
            expect(finalStatus.totalXp).toBe(0)
            expect(finalStatus.level).toBe(0)
            expect(finalStatus.revokedAwardsCount).toBe(1)
            expect(finalStatus.creditBalanceUsdMicros).toBe(0)
          } finally {
            yield* Effect.promise(() => webHandler.dispose())
          }
        } finally {
          yield* Effect.promise(() => fs.rm(tmpDir, { recursive: true, force: true }))
        }
      })
  )

  it.effect(
    "serves live TCP HTTP loopback requests for an isolated test account (real fetch + real disk O_RDONLY BEP 52 Merkle proofs + real USD credit grant)",
    () =>
      Effect.gen(function*() {
        const tmpDir = yield* Effect.promise(() => fs.mkdtemp(path.join(os.tmpdir(), "oa-swarm-xp-tcp-")))
        const modelPath = path.join(tmpDir, "qwen4-live-test.gguf")
        const raw = new Uint8Array(16 * BEP52_BLOCK_BYTES + 2048)
        for (let i = 0; i < raw.length; i++) raw[i] = (i * 53 + 7) & 0xff
        yield* Effect.promise(() => fs.writeFile(modelPath, raw))
        const merkleIdx = yield* Effect.promise(() => indexLocalFileBep52Merkle(modelPath))

        let nowMs = Date.UTC(2026, 11, 8, 16, 0, 0)
        const creditLedger = CreditLedgerService.makeMemory({ enforceBalance: true })
        const swarmXpService = SwarmXpRewardsService.make(creditLedger, {
          now: () => nowMs,
          defaultMinPasses: 2,
          defaultMinDistinctDays: 2,
          defaultMinSpacingSec: 60
        })
        const testBtmh = merkleIdx.piecesRoot
        yield* swarmXpService.registerQuest(
          {
            questId: "swarm.qwen4-live-tcp.2026-w50",
            title: "Seed Qwen4 Live TCP Test (Tier S)",
            btmh: testBtmh,
            piecesRoot: merkleIdx.piecesRoot,
            expectedBytes: 36_007_915_136,
            observedSeeders: 3,
            minPasses: 2,
            minDistinctDays: 2,
            minSpacingSec: 60,
            epoch: formatUtcIsoWeekEpoch(nowMs)
          },
          nowMs
        )

        const webHandler = HttpRouter.toWebHandler(
          SwarmXpRoutes.pipe(
            Layer.provideMerge(HttpServer.layerServices),
            Layer.provide(
              Layer.mergeAll(
                Layer.succeed(
                  Auth,
                  Auth.make({
                    mode: "required",
                    sessionSecret: TEST_SECRET,
                    apiTokens: new Map(),
                    defaultDevAccount: "dev_test"
                  })
                ),
                Layer.succeed(CreditLedgerService, creditLedger),
                Layer.succeed(SwarmXpRewardsService, swarmXpService)
              )
            )
          )
        )
        const handleReq = (req: Request) =>
          (webHandler.handler as unknown as (r: Request) => Promise<Response>)(req)

        const srv = http.createServer(async (req, res) => {
          const chunks: Array<Buffer> = []
          for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c))
          const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined
          const headers = new Headers()
          for (const [k, v] of Object.entries(req.headers)) {
            if (typeof v === "string") headers.set(k, v)
          }
          const wres = await handleReq(
            new Request(`http://127.0.0.1${req.url ?? "/"}`, {
              method: req.method ?? "GET",
              headers,
              ...(body ? { body } : {})
            })
          )
          const outHeaders: Record<string, string> = {}
          wres.headers.forEach((val, key) => {
            outHeaders[key] = val
          })
          res.writeHead(wres.status, outHeaders)
          res.end(Buffer.from(await wres.arrayBuffer()))
        })

        try {
          const port = yield* Effect.promise(
            () =>
              new Promise<number>((resolve) => {
                srv.listen(0, "127.0.0.1", () => {
                  const addr = srv.address()
                  resolve(typeof addr === "object" && addr ? addr.port : 0)
                })
              })
          )
          const base = `http://127.0.0.1:${port}`
          const testAccount = "test_swarm_xp_live_socket_01"
          const token = signNativeAccessToken(
            {
              accountId: testAccount,
              kind: "person",
              label: "Isolated Swarm XP Test Account",
              email: "swarm-xp-isolated-test@openagents.test"
            },
            TEST_SECRET
          )
          const headers = {
            authorization: `Bearer ${token}`,
            "content-type": "application/json"
          }

          const seeder = createNewSeederIdentity()
          const linkJson = (yield* Effect.promise(() =>
            fetch(`${base}/api/xp/swarm/link`, {
              method: "POST",
              headers,
              body: JSON.stringify({
                linkEvent: createSignedSeederLinkEvent({
                  seederPrivateKeyHex: seeder.privateKeyHex,
                  accountId: testAccount,
                  nowSec: Math.floor(nowMs / 1000)
                }),
                githubUserId: "99887766"
              })
            }).then((r) => r.json())
          )) as { ok: boolean }
          expect(linkJson.ok).toBe(true)

          let awardId: string | null = null
          for (let day = 0; day < 2; day++) {
            if (day > 0) nowMs += 86_400_000
            const ch = (yield* Effect.promise(() =>
              fetch(`${base}/api/xp/swarm/challenge`, {
                method: "POST",
                headers,
                body: JSON.stringify({
                  seederPubkey: seeder.pubkeyHex,
                  btmh: testBtmh,
                  totalBlocks: merkleIdx.totalBlocks
                })
              }).then((r) => r.json())
            )) as {
              challengeId: string
              challengeNonce: string
              btmh: string
              piecesRoot: string
              totalBlocks: number
              blockIndices: number[]
            }
            const ans = yield* Effect.promise(() =>
              answerSwarmXpChallengeFromFile({
                filePath: modelPath,
                seederPrivateKeyHex: seeder.privateKeyHex,
                challenge: ch,
                precomputedIndex: merkleIdx,
                nowSec: Math.floor(nowMs / 1000)
              })
            )
            nowMs += 29
            const sub = (yield* Effect.promise(() =>
              fetch(`${base}/api/xp/swarm/challenge/submit`, {
                method: "POST",
                headers,
                body: JSON.stringify({
                  challengeId: ch.challengeId,
                  proofs: ans.proofs,
                  responseEvent: ans.responseEvent,
                  reportedBurstMs: 29
                })
              }).then((r) => r.json())
            )) as { ok: boolean; awardedEvent: { id: string } | null }
            expect(sub.ok).toBe(true)
            if (sub.awardedEvent) awardId = sub.awardedEvent.id
          }
          expect(awardId).not.toBeNull()

          const claimJson = (yield* Effect.promise(() =>
            fetch(`${base}/api/xp/swarm/claim`, {
              method: "POST",
              headers,
              body: JSON.stringify({ githubUserId: "99887766" })
            }).then((r) => r.json())
          )) as { ok: boolean; grantedMicros: number; status: { totalXp: number; level: number; creditBalanceUsdMicros: number } }
          expect(claimJson.ok).toBe(true)
          expect(claimJson.grantedMicros).toBe(5_000_000) // $5.00 USD credits
          expect(claimJson.status.totalXp).toBe(180)
          expect(claimJson.status.level).toBe(1)
          expect(claimJson.status.creditBalanceUsdMicros).toBe(5_000_000)
        } finally {
          yield* Effect.promise(() => new Promise<void>((r) => srv.close(() => r())))
          yield* Effect.promise(() => webHandler.dispose())
          yield* Effect.promise(() => fs.rm(tmpDir, { recursive: true, force: true }))
        }
      })
  )
})
