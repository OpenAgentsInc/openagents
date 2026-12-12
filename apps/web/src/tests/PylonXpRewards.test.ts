import fs from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { TestConfect as TestConfect_ } from "@confect/test"
import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { createNewSeederIdentity, createSignedSeederLinkEvent } from "@openagentsinc/agent"
import {
  buildPylonReceiptEvent,
  buildPylonVerdictEvent,
  computePylonTierMultipliedXp,
  PYLON_POOLED_PRODUCT_IDS,
  PYLON_XP_KINDS,
  type PylonAtLevel
} from "@openagentsinc/shared/pylon-xp.ts"
import {
  generateNostrKeypair,
  SWARM_XP_KINDS,
  verifyNostrEvent
} from "@openagentsinc/shared/swarm-xp.ts"
import convexSchema from "../../confect/_generated/convexSchema"
import refs from "../../confect/_generated/refs"
import confectSchema from "../../confect/_generated/schema"
import { sanitizeDesktopHostSwarmSummary } from "../../confect/shared/swarmTelemetry.ts"
import { Auth, signNativeAccessToken } from "../server/Auth.ts"
import { type ConvexAdminClientApi, ConvexAdminError } from "../server/ConvexAdminClient.ts"
import { CreditLedgerService } from "../server/CreditLedgerService.ts"
import { SwarmXpRoutes } from "../server/routes/swarmXpRoutes.ts"
import {
  createBlindCanaryCorpus,
  PYLON_STRIKE_COOLDOWN_MS,
  SwarmXpRewardsService
} from "../server/SwarmXpRewardsService.ts"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, "../../../..")
const TEST_SECRET = "test-pylon-xp-rewards-secret-0123456789abcdef"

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

const makeTestConfectAdminBridge = (
  testConfect: Effect.Success<typeof TestConfect>
): ConvexAdminClientApi => {
  const internalGroups = refs.internal as Record<string, Record<string, unknown>>
  const resolveInternalRef = (fnPath: string) => {
    const [group, fnName] = fnPath.split(":")
    if (!group || !fnName) throw new ConvexAdminError(`Invalid internal path: ${fnPath}`, 400)
    const ref = internalGroups[group]?.[fnName]
    if (!ref) throw new ConvexAdminError(`Unknown internal ref: ${fnPath}`, 404)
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
      Effect.fail(new ConvexAdminError(`Action ${fnPath} not wired`, 501)),
    watchDesktopExec: () => Effect.succeed(null)
  }
}

describe("Slice 2 (#14555): Unified NIP-XP Pylon XP (pylon-serve, pylon-split-stage, pylon-check), 3194 Strike Revocation & USD-Only Isolation", () => {
  it.effect(
    "awards tier-multiplied pylon-serve (1.0x..3.0x), pylon-split-stage, and corroborated pylon-check via HTTP routes; enforces idempotency, rejects self-reports, isolates buyer USD payouts from promo pools, and revokes on PA_VERDICT_STRIKE",
    () =>
      Effect.gen(function*() {
        const nowMs = Date.UTC(2026, 11, 8, 18, 0, 0)
        const nowSec = Math.floor(nowMs / 1000)

        const creditLedger = CreditLedgerService.makeMemory({ enforceBalance: true })
        const swarmXpService = SwarmXpRewardsService.make(creditLedger, {
          now: () => nowMs,
          globalMonthlyPoolMicros: 50_000_000 // $50.00 promo pool
        })

        const authLayer = Layer.succeed(
          Auth,
          Auth.make({
            mode: "required",
            sessionSecret: TEST_SECRET,
            apiTokens: new Map(),
            defaultDevAccount: "dev_test"
          })
        )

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
          const providerAccountId = "acct_pylon_provider_01"
          const checkerAccountId = "acct_pylon_checker_01"
          const buyerAccountId = "acct_pylon_buyer_01"

          // Fund buyer with $10.00 USD credits for metered buyer-funded settlement
          yield* creditLedger.grantCredits!({
            accountId: buyerAccountId,
            grantId: "buyer_topup:test_01",
            amountMicros: 10_000_000,
            expiresAtMs: nowMs + 365 * 86_400_000,
            grantType: "stripe_topup",
            reason: "Buyer USD credit top-up",
            nowMs
          })

          const providerToken = signNativeAccessToken(
            { accountId: providerAccountId, kind: "person", label: "Pylon Provider", email: "provider@openagents.test" },
            TEST_SECRET
          )
          const checkerToken = signNativeAccessToken(
            { accountId: checkerAccountId, kind: "person", label: "Pylon Checker", email: "checker@openagents.test" },
            TEST_SECRET
          )
          const providerHeaders = { authorization: `Bearer ${providerToken}`, "content-type": "application/json" }
          const checkerHeaders = { authorization: `Bearer ${checkerToken}`, "content-type": "application/json" }

          // Link provider and checker keys via existing kind: 13195 single Sybil anchor
          const providerId = createNewSeederIdentity()
          const checkerId = createNewSeederIdentity()
          const corroboratorId = generateNostrKeypair()
          const buyerId = generateNostrKeypair()

          const linkProvRes = yield* Effect.promise(() =>
            callRoute(
              new Request("https://openagents.test/api/xp/swarm/link", {
                method: "POST",
                headers: providerHeaders,
                body: JSON.stringify({
                  linkEvent: createSignedSeederLinkEvent({
                    seederPrivateKeyHex: providerId.privateKeyHex,
                    accountId: providerAccountId,
                    nowSec
                  }),
                  githubUserId: "gh_pylon_prov_1"
                })
              })
            )
          )
          expect(linkProvRes.status).toBe(200)

          const linkChkRes = yield* Effect.promise(() =>
            callRoute(
              new Request("https://openagents.test/api/xp/swarm/link", {
                method: "POST",
                headers: checkerHeaders,
                body: JSON.stringify({
                  linkEvent: createSignedSeederLinkEvent({
                    seederPrivateKeyHex: checkerId.privateKeyHex,
                    accountId: checkerAccountId,
                    nowSec
                  }),
                  githubUserId: "gh_pylon_chk_1"
                })
              })
            )
          )
          expect(linkChkRes.status).toBe(200)

          // 1. Verify all 5 AtLevel tier multipliers (1.0x, 1.5x, 2.25x, 3.0x, 3.0x)
          const tierCases: ReadonlyArray<{ readonly level: PylonAtLevel; readonly expectedXp: number }> = [
            { level: "open", expectedXp: 40 },
            { level: "hardened-os", expectedXp: 60 },
            { level: "measured-bare-metal", expectedXp: 90 },
            { level: "tee-gpu", expectedXp: 120 },
            { level: "tee-cloud", expectedXp: 120 }
          ]
          let runningExpectedXp = 0
          let measuredAwardId = ""
          let measuredReceiptId = ""

          for (const tc of tierCases) {
            expect(computePylonTierMultipliedXp(40, tc.level)).toBe(tc.expectedXp)
            const receiptId = `rcpt-serve-${tc.level}-001`
            const verdictId = `verd-serve-${tc.level}-001`
            const buyerSpendMicros = tc.level === "measured-bare-metal" ? 4_500_000 : undefined // $4.50 buyer-funded payout

            const receiptEvent = buildPylonReceiptEvent(
              buyerId.privateKeyHex,
              {
                v: 1,
                type: "pylon-receipt",
                receipt_id: receiptId,
                provider_pubkey: providerId.pubkeyHex,
                model: "qwen4-35b",
                at_level: tc.level,
                product_id: "psionic.cluster.inference.pooled.remote_whole_request",
                stage_index: 0,
                stage_count: 1,
                tokens_total: 1024,
                base_xp: 40,
                ...(buyerSpendMicros !== undefined
                  ? { buyer_account_id: buyerAccountId, buyer_spend_micros: buyerSpendMicros }
                  : {})
              },
              nowSec
            )
            const verdictEvent = buildPylonVerdictEvent(
              checkerId.privateKeyHex,
              {
                v: 1,
                type: "pylon-verdict",
                verdict_id: verdictId,
                receipt_id: receiptId,
                provider_pubkey: providerId.pubkeyHex,
                verdict: "PA_VERDICT_PASS",
                at_level: tc.level,
                ir7_commit_sha256: "aa".repeat(32)
              },
              nowSec
            )

            const res = yield* Effect.promise(() =>
              callRoute(
                new Request("https://openagents.test/api/xp/pylon/award", {
                  method: "POST",
                  headers: providerHeaders,
                  body: JSON.stringify({ rule: "pylon-serve", receiptEvent, verdictEvent })
                })
              )
            )
            expect(res.status).toBe(200)
            const json = (yield* Effect.promise(() => res.json())) as {
              ok: boolean
              alreadyRecorded: boolean
              xpAwarded: number
              buyerPayoutMicros: number
              awardEvent: { id: string; kind: number; pubkey: string; created_at: number; tags: string[][]; content: string; sig: string }
              status: {
                totalXp: number
                pylonXp: number
                monthlyEarnedMicros: number
                globalPoolRemainingMicros: number
                creditBalanceUsdMicros: number
                buyerFundedPayoutMicros: number
              }
            }
            expect(json.ok).toBe(true)
            expect(json.alreadyRecorded).toBe(false)
            expect(json.xpAwarded).toBe(tc.expectedXp)
            expect(json.awardEvent.kind).toBe(SWARM_XP_KINDS.award)
            expect(verifyNostrEvent(json.awardEvent).ok).toBe(true)
            runningExpectedXp += tc.expectedXp
            expect(json.status.pylonXp).toBe(runningExpectedXp)

            if (tc.level === "measured-bare-metal") {
              measuredAwardId = json.awardEvent.id
              measuredReceiptId = receiptId
              expect(json.buyerPayoutMicros).toBe(4_500_000)
              expect(json.status.creditBalanceUsdMicros).toBe(4_500_000)
              expect(json.status.buyerFundedPayoutMicros).toBe(4_500_000)
              // Strict isolation: buyer-funded payout MUST NOT touch promo cap or global promo pool!
              expect(json.status.monthlyEarnedMicros).toBe(0)
              expect(json.status.globalPoolRemainingMicros).toBe(50_000_000)
              const buyerSummary = yield* creditLedger.getAccountSummary(buyerAccountId, nowMs)
              expect(buyerSummary.balanceUsdMicros).toBe(5_500_000) // $10.00 - $4.50 = $5.50
            }

            // Duplicate receipt_id MUST be strictly idempotent (0 extra XP, 0 extra payout!)
            const dupRes = yield* Effect.promise(() =>
              callRoute(
                new Request("https://openagents.test/api/xp/pylon/award", {
                  method: "POST",
                  headers: providerHeaders,
                  body: JSON.stringify({ rule: "pylon-serve", receiptEvent, verdictEvent })
                })
              )
            )
            expect(dupRes.status).toBe(200)
            const dupJson = (yield* Effect.promise(() => dupRes.json())) as {
              alreadyRecorded: boolean
              xpAwarded: number
              buyerPayoutMicros: number
            }
            expect(dupJson.alreadyRecorded).toBe(true)
            expect(dupJson.xpAwarded).toBe(0)
            expect(dupJson.buyerPayoutMicros).toBe(0)
          }

          // 2. pylon-split-stage (stage 1 in dense_split -> 32 * 2.25 = 72 XP) + rejects stage 0
          const splitReceipt = buildPylonReceiptEvent(
            buyerId.privateKeyHex,
            {
              v: 1,
              type: "pylon-receipt",
              receipt_id: "rcpt-split-dense-001",
              provider_pubkey: providerId.pubkeyHex,
              model: "qwen4-35b",
              at_level: "measured-bare-metal",
              product_id: "psionic.cluster.inference.pooled.dense_split",
              stage_index: 1,
              stage_count: 2,
              tokens_total: 512,
              base_xp: 32
            },
            nowSec
          )
          const splitVerdict = buildPylonVerdictEvent(
            checkerId.privateKeyHex,
            {
              v: 1,
              type: "pylon-verdict",
              verdict_id: "verd-split-dense-001",
              receipt_id: "rcpt-split-dense-001",
              provider_pubkey: providerId.pubkeyHex,
              verdict: "PA_VERDICT_PASS",
              at_level: "measured-bare-metal",
              ir7_commit_sha256: "bb".repeat(32)
            },
            nowSec
          )
          const splitRes = yield* Effect.promise(() =>
            callRoute(
              new Request("https://openagents.test/api/xp/pylon/award", {
                method: "POST",
                headers: providerHeaders,
                body: JSON.stringify({
                  rule: "pylon-split-stage",
                  receiptEvent: splitReceipt,
                  verdictEvent: splitVerdict
                })
              })
            )
          )
          expect(splitRes.status).toBe(200)
          const splitJson = (yield* Effect.promise(() => splitRes.json())) as { xpAwarded: number }
          expect(splitJson.xpAwarded).toBe(72)
          runningExpectedXp += 72

          // Reject self-reported provider claim (buyerPubkey === providerPubkey)
          const selfReportReceipt = buildPylonReceiptEvent(
            providerId.privateKeyHex,
            {
              v: 1,
              type: "pylon-receipt",
              receipt_id: "rcpt-self-report-001",
              provider_pubkey: providerId.pubkeyHex,
              model: "qwen4-35b",
              at_level: "tee-gpu",
              product_id: "psionic.cluster.inference.pooled.remote_whole_request",
              stage_index: 0,
              stage_count: 1,
              tokens_total: 100,
              base_xp: 40
            },
            nowSec
          )
          const selfReportVerdict = buildPylonVerdictEvent(
            checkerId.privateKeyHex,
            {
              v: 1,
              type: "pylon-verdict",
              verdict_id: "verd-self-report-001",
              receipt_id: "rcpt-self-report-001",
              provider_pubkey: providerId.pubkeyHex,
              verdict: "PA_VERDICT_PASS",
              at_level: "tee-gpu",
              ir7_commit_sha256: "cc".repeat(32)
            },
            nowSec
          )
          const selfReportRes = yield* Effect.promise(() =>
            callRoute(
              new Request("https://openagents.test/api/xp/pylon/award", {
                method: "POST",
                headers: providerHeaders,
                body: JSON.stringify({
                  rule: "pylon-serve",
                  receiptEvent: selfReportReceipt,
                  verdictEvent: selfReportVerdict
                })
              })
            )
          )
          expect(selfReportRes.status).toBe(400)
          const selfReportJson = (yield* Effect.promise(() => selfReportRes.json())) as { code: string }
          expect(selfReportJson.code).toBe("self_report_forbidden")

          // 3. pylon-check for independent checker submitting corroborated IR7 verdict (idempotent by verdict_id)
          const chkVerdict = buildPylonVerdictEvent(
            checkerId.privateKeyHex,
            {
              v: 1,
              type: "pylon-verdict",
              verdict_id: "verd-check-corrob-001",
              receipt_id: measuredReceiptId,
              provider_pubkey: providerId.pubkeyHex,
              verdict: "PA_VERDICT_PASS",
              at_level: "measured-bare-metal",
              ir7_commit_sha256: "dd".repeat(32),
              base_xp: 25
            },
            nowSec
          )
          const corrVerdict = buildPylonVerdictEvent(
            corroboratorId.privateKeyHex,
            {
              v: 1,
              type: "pylon-verdict",
              verdict_id: "verd-check-corrob-002",
              receipt_id: measuredReceiptId,
              provider_pubkey: providerId.pubkeyHex,
              verdict: "PA_VERDICT_PASS",
              at_level: "measured-bare-metal",
              ir7_commit_sha256: "dd".repeat(32)
            },
            nowSec
          )
          const chkRes = yield* Effect.promise(() =>
            callRoute(
              new Request("https://openagents.test/api/xp/pylon/award", {
                method: "POST",
                headers: checkerHeaders,
                body: JSON.stringify({
                  rule: "pylon-check",
                  verdictEvent: chkVerdict,
                  corroboratorEvent: corrVerdict
                })
              })
            )
          )
          expect(chkRes.status).toBe(200)
          const chkJson = (yield* Effect.promise(() => chkRes.json())) as {
            xpAwarded: number
            alreadyRecorded: boolean
            status: { pylonXp: number }
          }
          expect(chkJson.xpAwarded).toBe(25)
          expect(chkJson.alreadyRecorded).toBe(false)
          expect(chkJson.status.pylonXp).toBe(25)

          // Duplicate verdict_id is idempotent
          const chkDup = yield* Effect.promise(() =>
            callRoute(
              new Request("https://openagents.test/api/xp/pylon/award", {
                method: "POST",
                headers: checkerHeaders,
                body: JSON.stringify({
                  rule: "pylon-check",
                  verdictEvent: chkVerdict,
                  corroboratorEvent: corrVerdict
                })
              })
            )
          )
          const chkDupJson = (yield* Effect.promise(() => chkDup.json())) as {
            alreadyRecorded: boolean
            xpAwarded: number
          }
          expect(chkDupJson.alreadyRecorded).toBe(true)
          expect(chkDupJson.xpAwarded).toBe(0)

          // 4. PA_VERDICT_STRIKE -> atomic kind 3194 revocation deducts XP & halts promo claims!
          const strikeVerdict = buildPylonVerdictEvent(
            checkerId.privateKeyHex,
            {
              v: 1,
              type: "pylon-verdict",
              verdict_id: "verd-strike-001",
              receipt_id: measuredReceiptId,
              provider_pubkey: providerId.pubkeyHex,
              verdict: "PA_VERDICT_STRIKE",
              at_level: "measured-bare-metal",
              ir7_commit_sha256: "ee".repeat(32),
              reason: "ir7_top128_mismatch"
            },
            nowSec + 60
          )
          expect(strikeVerdict.kind).toBe(PYLON_XP_KINDS.verdict)

          const revokeRes = yield* Effect.promise(() =>
            callRoute(
              new Request("https://openagents.test/api/xp/pylon/revoke", {
                method: "POST",
                headers: checkerHeaders,
                body: JSON.stringify({
                  strikeVerdictEvent: strikeVerdict,
                  awardEventId: measuredAwardId
                })
              })
            )
          )
          expect(revokeRes.status).toBe(200)
          const revokeJson = (yield* Effect.promise(() => revokeRes.json())) as {
            ok: boolean
            revokedAwardIds: string[]
            revocationEvents: Array<{ id: string; kind: number; pubkey: string; created_at: number; tags: string[][]; content: string; sig: string }>
            promoClaimsHalted: boolean
          }
          expect(revokeJson.ok).toBe(true)
          expect(revokeJson.revokedAwardIds).toContain(measuredAwardId)
          expect(revokeJson.revocationEvents[0]!.kind).toBe(SWARM_XP_KINDS.revocation)
          expect(verifyNostrEvent(revokeJson.revocationEvents[0]!).ok).toBe(true)
          expect(revokeJson.promoClaimsHalted).toBe(true)

          // Confirm revoked XP (90 XP) deducted AND promo claims halted (403 promo_claims_halted)
          const postStatusRes = yield* Effect.promise(() =>
            callRoute(
              new Request("https://openagents.test/api/xp/swarm/status", {
                method: "GET",
                headers: providerHeaders
              })
            )
          )
          const postStatus = (yield* Effect.promise(() => postStatusRes.json())) as {
            totalXp: number
            pylonXp: number
            revokedAwardsCount: number
            promoClaimsHalted: boolean
            claimableRewardMicros: number
          }
          expect(postStatus.pylonXp).toBe(runningExpectedXp - 90)
          expect(postStatus.revokedAwardsCount).toBe(1)
          expect(postStatus.promoClaimsHalted).toBe(true)
          expect(postStatus.claimableRewardMicros).toBe(0)

          const haltedClaimRes = yield* Effect.promise(() =>
            callRoute(
              new Request("https://openagents.test/api/xp/swarm/claim", {
                method: "POST",
                headers: providerHeaders,
                body: JSON.stringify({ githubUserId: "gh_pylon_prov_1" })
              })
            )
          )
          expect(haltedClaimRes.status).toBe(403)
          const haltedJson = (yield* Effect.promise(() => haltedClaimRes.json())) as { code: string }
          expect(haltedJson.code).toBe("promo_claims_halted")

          // 5. OACI blind_usage + PA_VERDICT_PASS via HTTP /api/xp/pylon/award (maps "tee" -> 3.0x tee-gpu) & blind canary >= 2 checker adjudication via /api/xp/pylon/revoke
          const oaciProviderId = createNewSeederIdentity()
          const oaciAcct = "acct_pylon_oaci_01"
          const oaciToken = signNativeAccessToken(
            { accountId: oaciAcct, kind: "person", label: "OACI Pylon", email: "oaci@openagents.test" },
            TEST_SECRET
          )
          const oaciHeaders = { authorization: `Bearer ${oaciToken}`, "content-type": "application/json" }
          const linkOaciRes = yield* Effect.promise(() =>
            callRoute(
              new Request("https://openagents.test/api/xp/swarm/link", {
                method: "POST",
                headers: oaciHeaders,
                body: JSON.stringify({
                  linkEvent: createSignedSeederLinkEvent({
                    seederPrivateKeyHex: oaciProviderId.privateKeyHex,
                    accountId: oaciAcct,
                    nowSec
                  })
                })
              })
            )
          )
          expect(linkOaciRes.status).toBe(200)

          const oaciVerdict = buildPylonVerdictEvent(
            checkerId.privateKeyHex,
            {
              v: 1,
              type: "pylon-verdict",
              verdict_id: "verd-oaci-tee-01",
              receipt_id: "req-oaci-tee-01",
              provider_pubkey: oaciProviderId.pubkeyHex,
              verdict: "PA_VERDICT_PASS",
              at_level: "tee-gpu",
              ir7_commit_sha256: "55".repeat(32)
            },
            nowSec + 120
          )
          const oaciAwardRes = yield* Effect.promise(() =>
            callRoute(
              new Request("https://openagents.test/api/xp/pylon/award", {
                method: "POST",
                headers: oaciHeaders,
                body: JSON.stringify({
                  rule: "pylon-serve",
                  oaciBlindUsage: {
                    requestId: "req-oaci-tee-01",
                    pylonPubkey: oaciProviderId.pubkeyHex,
                    atLevel: "tee",
                    modelMerkleRoot: "66".repeat(32),
                    promptTokens: 64,
                    completionTokens: 16,
                    finishReason: "stop",
                    framesSha256: "77".repeat(32),
                    baseXp: 40
                  },
                  verdictEvent: oaciVerdict
                })
              })
            )
          )
          expect(oaciAwardRes.status).toBe(200)
          const oaciAwardJson = (yield* Effect.promise(() => oaciAwardRes.json())) as {
            xpAwarded: number
            atLevel: string
          }
          expect(oaciAwardJson.atLevel).toBe("tee-gpu")
          expect(oaciAwardJson.xpAwarded).toBe(120) // 40 * 3.0x

          const corpus = createBlindCanaryCorpus({
            epochId: "canary-http-w50",
            epochSecret: "http-canary-secret-0123456789abcdef",
            prompts: ["Return exact SHA-256 of 'openagents'."]
          })
          yield* swarmXpService.registerBlindCanaryEpoch({
            epochId: corpus.epochId,
            promptDigests: corpus.promptDigests,
            nowMs
          })
          const canaryStrike1 = buildPylonVerdictEvent(
            checkerId.privateKeyHex,
            {
              v: 1,
              type: "pylon-verdict",
              verdict_id: "verd-http-canary-1",
              receipt_id: "req-oaci-tee-01",
              provider_pubkey: oaciProviderId.pubkeyHex,
              verdict: "PA_VERDICT_STRIKE",
              at_level: "tee-gpu",
              ir7_commit_sha256: "88".repeat(32)
            },
            nowSec + 130
          )
          const canaryStrike2 = buildPylonVerdictEvent(
            corroboratorId.privateKeyHex,
            {
              v: 1,
              type: "pylon-verdict",
              verdict_id: "verd-http-canary-2",
              receipt_id: "req-oaci-tee-01",
              provider_pubkey: oaciProviderId.pubkeyHex,
              verdict: "PA_VERDICT_STRIKE",
              at_level: "tee-gpu",
              ir7_commit_sha256: "88".repeat(32)
            },
            nowSec + 131
          )
          const canaryHttpRes = yield* Effect.promise(() =>
            callRoute(
              new Request("https://openagents.test/api/xp/pylon/revoke", {
                method: "POST",
                headers: checkerHeaders,
                body: JSON.stringify({
                  strikeVerdictEvent: canaryStrike1,
                  corroboratorVerdictEvents: [canaryStrike2],
                  canaryEpochId: corpus.epochId,
                  canaryPromptDigest: corpus.promptDigests[0]!,
                  canaryAtLevel: "tee-gpu",
                  canaryProviderPubkey: oaciProviderId.pubkeyHex,
                  canaryReceiptId: "req-oaci-tee-01"
                })
              })
            )
          )
          expect(canaryHttpRes.status).toBe(200)
          const canaryHttpJson = (yield* Effect.promise(() => canaryHttpRes.json())) as {
            outcome: string
            verdict: string
            strikeRecorded: boolean
            cooldownUntilMs: number
            revokedAwardIds: ReadonlyArray<string>
          }
          expect(canaryHttpJson.outcome).toBe("contradicted")
          expect(canaryHttpJson.verdict).toBe("PA_VERDICT_STRIKE")
          expect(canaryHttpJson.strikeRecorded).toBe(true)
          expect(canaryHttpJson.cooldownUntilMs).toBe(nowMs + PYLON_STRIKE_COOLDOWN_MS)
          expect(canaryHttpJson.revokedAwardIds).toHaveLength(1)
        } finally {
          yield* Effect.promise(() => webHandler.dispose())
        }
      })
  )

  it.effect(
    "persists Pylon XP awards, PA_VERDICT_STRIKE 3194 revocations, and promo-halt durability across a cold Convex restart",
    () =>
      Effect.gen(function*() {
        const testConfect = yield* TestConfect
        const convexAdmin = makeTestConfectAdminBridge(testConfect)
        const creditLedger = CreditLedgerService.makeConvex(convexAdmin, { enforceBalance: true })
        const refKeys = generateNostrKeypair()
        const chkKeys = generateNostrKeypair()
        const nowMs = Date.UTC(2026, 11, 8, 19, 0, 0)
        const nowSec = Math.floor(nowMs / 1000)

        const svcA = SwarmXpRewardsService.make(creditLedger, {
          refereePrivateKeyHex: refKeys.privateKeyHex,
          checkerPrivateKeyHex: chkKeys.privateKeyHex,
          now: () => nowMs,
          convexAdmin
        })

        const provider = createNewSeederIdentity()
        const buyer = generateNostrKeypair()
        const checker = generateNostrKeypair()
        const accountId = "acct_pylon_convex_01"

        yield* svcA.linkSeederKey({
          accountId,
          githubUserId: "gh_pylon_convex_01",
          linkEvent: createSignedSeederLinkEvent({
            seederPrivateKeyHex: provider.privateKeyHex,
            accountId,
            nowSec
          }),
          nowMs
        })

        const receipt = buildPylonReceiptEvent(
          buyer.privateKeyHex,
          {
            v: 1,
            type: "pylon-receipt",
            receipt_id: "rcpt-convex-tee-01",
            provider_pubkey: provider.pubkeyHex,
            model: "qwen4-35b",
            at_level: "tee-gpu",
            product_id: "psionic.cluster.inference.pooled.sparse_expert",
            stage_index: 1,
            stage_count: 2,
            tokens_total: 2048,
            base_xp: 40
          },
          nowSec
        )
        const passVerdict = buildPylonVerdictEvent(
          checker.privateKeyHex,
          {
            v: 1,
            type: "pylon-verdict",
            verdict_id: "verd-convex-pass-01",
            receipt_id: "rcpt-convex-tee-01",
            provider_pubkey: provider.pubkeyHex,
            verdict: "PA_VERDICT_PASS",
            at_level: "tee-gpu",
            ir7_commit_sha256: "12".repeat(32)
          },
          nowSec
        )

        const aw = yield* svcA.recordPylonAward({
          accountId,
          rule: "pylon-split-stage",
          receiptEvent: receipt,
          verdictEvent: passVerdict,
          nowMs
        })
        expect(aw.xpAwarded).toBe(120) // 40 * 3.0x tee-gpu

        // Cold restart: new service instance hydrates verified Pylon XP from Convex
        const svcB = SwarmXpRewardsService.make(creditLedger, {
          refereePrivateKeyHex: refKeys.privateKeyHex,
          checkerPrivateKeyHex: chkKeys.privateKeyHex,
          now: () => nowMs + 5_000,
          convexAdmin
        })
        const coldStatus = yield* svcB.getAccountStatus(accountId, nowMs + 5_000)
        expect(coldStatus.pylonXp).toBe(120)
        expect(coldStatus.totalXp).toBe(120)
        expect(coldStatus.promoClaimsHalted).toBe(false)

        // Revoke via PA_VERDICT_STRIKE on cold instance -> persists 3194 revocation + promo halt!
        const strike = buildPylonVerdictEvent(
          checker.privateKeyHex,
          {
            v: 1,
            type: "pylon-verdict",
            verdict_id: "verd-convex-strike-01",
            receipt_id: "rcpt-convex-tee-01",
            provider_pubkey: provider.pubkeyHex,
            verdict: "PA_VERDICT_STRIKE",
            at_level: "tee-gpu",
            ir7_commit_sha256: "34".repeat(32),
            reason: "canary_mismatch"
          },
          nowSec + 10
        )
        const rev = yield* svcB.revokePylonStrike({ strikeVerdictEvent: strike, nowMs: nowMs + 10_000 })
        expect(rev.ok).toBe(true)
        expect(rev.promoClaimsHalted).toBe(true)

        // Third cold instance still sees 0 XP and promoClaimsHalted === true from Convex!
        const svcC = SwarmXpRewardsService.make(creditLedger, {
          refereePrivateKeyHex: refKeys.privateKeyHex,
          checkerPrivateKeyHex: chkKeys.privateKeyHex,
          now: () => nowMs + 20_000,
          convexAdmin
        })
        const afterStrike = yield* svcC.getAccountStatus(accountId, nowMs + 20_000)
        expect(afterStrike.pylonXp).toBe(0)
        expect(afterStrike.totalXp).toBe(0)
        expect(afterStrike.promoClaimsHalted).toBe(true)
      }).pipe(Effect.provide(makeConfectTestLayer()))
  )

  it("sanitizes Pylon telemetry cleanly and preserves strict USD-only v1 UI (zero Bitcoin/Lightning/sats/Wallet leaks)", async () => {
    const sanitized = sanitizeDesktopHostSwarmSummary({
      enabled: true,
      pausedOnBattery: false,
      pausedAll: false,
      activeTorrents: 1,
      downloadingCount: 0,
      seedingCount: 1,
      connectedPeers: 4,
      lanPeers: 1,
      downloadBytesPerSec: 0,
      uploadBytesPerSec: 1024,
      uploadedBytesTotal: 4096,
      listenPort: 6881,
      dhtNodes: 10,
      lsdPeerHits: 1,
      trackersOk: 1,
      trackersTotal: 1,
      updatedAtMs: 1_796_760_000_000,
      torrents: [],
      pylon: {
        enabled: true,
        atLevel: "measured-bare-metal",
        verifiedPeers: 3,
        rejectedGossipCount: 2,
        passiveRouteAlpn: "/openagents/pylon-route/1",
        pooledProducts: [...PYLON_POOLED_PRODUCT_IDS],
        verifiedPylonXp: 270,
        buyerFundedUsdMicros: 4_500_000
      }
    })
    expect(sanitized?.pylon?.pooledProducts).toEqual([...PYLON_POOLED_PRODUCT_IDS])
    expect(sanitized?.pylon?.verifiedPylonXp).toBe(270)
    expect(sanitized?.pylon?.buyerFundedUsdMicros).toBe(4_500_000)

    // Verify zero Bitcoin/Lightning/sats/Wallet UI strings in v1 Swarm/Earn rewards surfaces
    const uiFiles = [
      path.join(REPO_ROOT, "apps/web/src/client/components/SwarmXpRewardsPanel.ts"),
      path.join(REPO_ROOT, "packages/ui/src/desktop-kit/SwarmRewardsView.ts")
    ]
    const forbiddenUiRe = /\b(sats?|bitcoin|lightning|btc|wallet)\b/i
    for (const file of uiFiles) {
      const src = await fs.readFile(file, "utf8")
      // Strip comments so only rendered/runtime strings & identifiers are inspected
      const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "")
      expect(forbiddenUiRe.test(codeOnly), `Forbidden v1 UI term in ${path.basename(file)}`).toBe(false)
    }
  })
})
