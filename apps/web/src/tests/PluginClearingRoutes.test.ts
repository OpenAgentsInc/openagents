/**
 * Stage 6 (`PLG-06`, `#14933`) — End-to-End HTTP Tests for `PluginClearingRoutes`
 * (`/api/v1/plugins/clearing/*`).
 */
import {
  X402ClearingBroker,
  makeDeterministicX402RailDriver
} from "@openagentsinc/agent/clearing/x402Broker.ts"
import {
  buildSignedNipMktEvent,
  sealPayToDecryptBundle
} from "@openagentsinc/agent/clearing/nipMktCodec.ts"
import { X402TurnSpendTracker } from "@openagentsinc/agent/sandbox/pluginAccountBroker.ts"
import { generateNostrKeypair } from "@openagentsinc/shared/nip-schnorr.ts"
import { makeDefaultZeroSpendGrant } from "@openagentsinc/shared/plugin-vnext.ts"
import { sha256Hex } from "@openagentsinc/shared/sha256.ts"
import { Effect, Layer } from "effect"
import { HttpClient, HttpClientResponse, HttpRouter } from "effect/http"
import { describe, expect, it } from "vitest"
import { McpCacheStore } from "../mcp/CacheStore.ts"
import { McpCredentialVault } from "../mcp/CredentialVault.ts"
import { McpGateway, McpGatewayError } from "../mcp/Gateway.ts"
import { McpOAuthClient } from "../mcp/OAuthClient.ts"
import { Auth } from "../server/Auth.ts"
import { CreditLedgerService } from "../server/CreditLedgerService.ts"
import {
  PluginClearingRoutes,
  PluginClearingService
} from "../server/routes/pluginClearingRoutes.ts"

const HEX_RELEASE = "c1".repeat(32)
const HEX_AUTHOR = "a2".repeat(32)
const HEX_ATIF_CONTRIB = "b3".repeat(32)

const makeClearingWebHarness = () => {
  const rail = makeDeterministicX402RailDriver()
  const nowMs = 1_795_200_000_000

  const creditLedger = CreditLedgerService.makeMemory({
    enforceBalance: true,
    initialGrants: [
      {
        grantId: "grant_buyer_1",
        accountId: "acct_buyer_1",
        grantType: "prepaid_topup",
        initialMicros: 250_000,
        remainingMicros: 250_000,
        grantedAtMs: nowMs,
        expiresAtMs: nowMs + 365 * 86_400_000,
        updatedMs: nowMs,
        githubUserId: "",
        githubLogin: ""
      }
    ]
  })

  const authLayer = Layer.succeed(
    Auth,
    Auth.make({
      mode: "required",
      sessionSecret: "test-plugin-clearing-secret-32bytes!",
      apiTokens: new Map([
        [
          "tok_buyer_test_1",
          {
            accountId: "acct_buyer_1",
            kind: "person" as const,
            authMethod: "bearer" as const,
            label: "buyer-token"
          }
        ]
      ]),
      defaultDevAccount: "acct_dev"
    })
  )

  const clearingLayer = PluginClearingService.layerMemory({
    railDriver: rail.driver,
    creditLedger,
    settlementDriver: {
      settleAuthorPayout: (req) => ({
        realBitcoinMoved: true,
        settledAt: 1_795_200_500,
        settlementCommitment: sha256Hex(Buffer.from(`spark-tx:${req.payoutId}`, "utf8"))
      })
    }
  })

  const web = HttpRouter.toWebHandler(
    PluginClearingRoutes.pipe(Layer.provide(Layer.mergeAll(authLayer, clearingLayer)))
  )

  return {
    handler: web.handler,
    dispose: web.dispose,
    rail,
    creditLedger
  }
}

describe("PluginClearingRoutes (/api/v1/plugins/clearing/*)", () => {
  it("enforces static authenticated scope (401 without token) and pre-JSON.parse duplicate-key wire guard (400)", async () => {
    const harness = makeClearingWebHarness()
    try {
      const unauth = await harness.handler(
        new Request("http://localhost/api/v1/plugins/clearing/quote", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ pluginId: "acme/search", releaseDigest: HEX_RELEASE })
        })
      )
      expect(unauth.status).toBe(401)

      // Unicode-escaped duplicate key `\u0071uotedMsat` rejected BEFORE JSON.parse!
      const dupBody =
        '{"pluginId":"acme/search","releaseDigest":"' +
        HEX_RELEASE +
        '","requestDigest":"req1","challengeHeader":"X402","quotedMsat":100,"\\u0071uotedMsat":999999,"quotedUsdMicros":100,"maxCallMsat":500,"maxTurnUsdMicros":500}'
      const dupRes = await harness.handler(
        new Request("http://localhost/api/v1/plugins/clearing/x402/settle", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer tok_buyer_test_1"
          },
          body: dupBody
        })
      )
      expect(dupRes.status).toBe(400)
      const dupJson = (await dupRes.json()) as { readonly code?: string }
      expect(dupJson.code).toBe("duplicate_key")
    } finally {
      await harness.dispose()
    }
  })

  it("quotes in USD micros, settles HTTP 402 with JCS receipt, sweeps transitive royalties idempotently, and refunds failed_before_answer calls", async () => {
    const harness = makeClearingWebHarness()
    try {
      const pricing = {
        mode: "per-call" as const,
        priceUsdMicros: 5_000,
        priceMsat: 5_000,
        depShareBps: 4_000,
        platformShareBps: 1_000
      }
      const dependencies = [
        {
          pluginId: "atif/trace-fix",
          releaseDigest: "e4".repeat(32),
          authorPubkey: HEX_ATIF_CONTRIB,
          weightBps: 10_000
        }
      ]

      // 1. Quote capability
      const quoteRes = await harness.handler(
        new Request("http://localhost/api/v1/plugins/clearing/quote", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer tok_buyer_test_1"
          },
          body: JSON.stringify({
            pluginId: "acme/search",
            releaseDigest: HEX_RELEASE,
            authorPubkey: HEX_AUTHOR,
            pricing,
            dependencies
          })
        })
      )
      expect(quoteRes.status).toBe(200)
      const quoteJson = (await quoteRes.json()) as {
        readonly usdMicros: number
        readonly formattedUsd: string
        readonly split: {
          readonly authorMsat: number
          readonly depMsat: number
          readonly platformMsat: number
        }
      }
      expect(quoteJson.usdMicros).toBe(5_000)
      expect(quoteJson.formattedUsd).toBe("$0.005")
      expect(quoteJson.split).toEqual(
        expect.objectContaining({
          authorMsat: 2_500,
          depMsat: 2_000,
          platformMsat: 500
        })
      )

      // 2. Settle Call #1 (served)
      const reqDigest1 = sha256Hex(Buffer.from("call-1", "utf8"))
      const ch1 = harness.rail.issueChallengeForPreimage("51".repeat(32), {
        releaseDigest: HEX_RELEASE,
        requestDigest: reqDigest1,
        quotedMsat: 5_000,
        quotedUsdMicros: 5_000
      })

      const settle1Res = await harness.handler(
        new Request("http://localhost/api/v1/plugins/clearing/x402/settle", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer tok_buyer_test_1"
          },
          body: JSON.stringify({
            pluginId: "acme/search",
            releaseDigest: HEX_RELEASE,
            requestDigest: reqDigest1,
            challengeHeader: ch1.challengeHeader,
            quotedMsat: 5_000,
            quotedUsdMicros: 5_000,
            maxCallMsat: 10_000,
            maxTurnUsdMicros: 25_000,
            authorPubkey: HEX_AUTHOR,
            pricing,
            dependencies
          })
        })
      )
      expect(settle1Res.status).toBe(200)
      const settle1Json = (await settle1Res.json()) as {
        readonly approved: boolean
        readonly debitedUsdMicros: number
        readonly balanceAfterUsdMicros: number
        readonly receiptId: string
        readonly receipt: {
          readonly price_msat: number
          readonly author_msat: number
          readonly dep_msat: number
          readonly platform_msat: number
        }
      }
      expect(settle1Json.approved).toBe(true)
      expect(settle1Json.debitedUsdMicros).toBe(5_000)
      expect(settle1Json.balanceAfterUsdMicros).toBe(245_000)
      expect(
        settle1Json.receipt.author_msat +
          settle1Json.receipt.dep_msat +
          settle1Json.receipt.platform_msat
      ).toBe(settle1Json.receipt.price_msat)

      // 3. Inspect Receipt GET
      const getRes = await harness.handler(
        new Request(
          `http://localhost/api/v1/plugins/clearing/receipts/${settle1Json.receiptId}`,
          {
            method: "GET",
            headers: { authorization: "Bearer tok_buyer_test_1" }
          }
        )
      )
      expect(getRes.status).toBe(200)
      const getJson = (await getRes.json()) as { readonly receiptId: string; readonly usdMicros: number }
      expect(getJson.receiptId).toBe(settle1Json.receiptId)
      expect(getJson.usdMicros).toBe(5_000)

      // 4. Sweep transitive royalties (author=2500 msat -> 2 sat + 500 held; ATIF dep=2000 msat -> 2 sat + 0 held)
      const sweepRes = await harness.handler(
        new Request("http://localhost/api/v1/plugins/clearing/royalties/sweep", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer tok_buyer_test_1"
          },
          body: JSON.stringify({
            network: "bitcoin",
            periodId: "2026-11-22"
          })
        })
      )
      expect(sweepRes.status).toBe(200)
      const sweepJson = (await sweepRes.json()) as {
        readonly entries: ReadonlyArray<{
          readonly authorPubkey: string
          readonly amountSat: number
          readonly heldAfterMsat: number
          readonly receiptsDigest: string
          readonly replayed: boolean
          readonly capabilityPayout: { readonly real_bitcoin_moved: boolean }
        }>
        readonly heldSubSatoshiMsatByAuthor: Record<string, number>
      }
      expect(sweepJson.entries).toHaveLength(2)
      const directSweep = sweepJson.entries.find((e) => e.authorPubkey === HEX_AUTHOR)!
      const atifSweep = sweepJson.entries.find((e) => e.authorPubkey === HEX_ATIF_CONTRIB)!
      expect(directSweep.amountSat).toBe(2)
      expect(directSweep.heldAfterMsat).toBe(500)
      expect(directSweep.capabilityPayout.real_bitcoin_moved).toBe(true)
      expect(atifSweep.amountSat).toBe(2)
      expect(atifSweep.heldAfterMsat).toBe(0)
      expect(sweepJson.heldSubSatoshiMsatByAuthor[HEX_AUTHOR]).toBe(500)

      // 5. Idempotent replay of sweep returns replayed: true with 0 extra payouts
      const replayRes = await harness.handler(
        new Request("http://localhost/api/v1/plugins/clearing/royalties/sweep", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer tok_buyer_test_1"
          },
          body: JSON.stringify({
            network: "bitcoin",
            periodId: "2026-11-22",
            replayKeys: sweepJson.entries.map((e) => ({
              receiptsDigest: e.receiptsDigest,
              authorPubkey: e.authorPubkey
            }))
          })
        })
      )
      expect(replayRes.status).toBe(200)
      const replayJson = (await replayRes.json()) as {
        readonly entries: ReadonlyArray<{ readonly replayed: boolean }>
      }
      expect(replayJson.entries.every((e) => e.replayed)).toBe(true)

      // 6. Settle Call #2 and refund on failed_before_answer -> restores buyer USD credits in full!
      const reqDigest2 = sha256Hex(Buffer.from("call-2", "utf8"))
      const ch2 = harness.rail.issueChallengeForPreimage("52".repeat(32), {
        releaseDigest: HEX_RELEASE,
        requestDigest: reqDigest2,
        quotedMsat: 5_000,
        quotedUsdMicros: 5_000
      })
      const settle2Res = await harness.handler(
        new Request("http://localhost/api/v1/plugins/clearing/x402/settle", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer tok_buyer_test_1"
          },
          body: JSON.stringify({
            pluginId: "acme/search",
            releaseDigest: HEX_RELEASE,
            requestDigest: reqDigest2,
            challengeHeader: ch2.challengeHeader,
            quotedMsat: 5_000,
            quotedUsdMicros: 5_000,
            maxCallMsat: 10_000,
            maxTurnUsdMicros: 25_000
          })
        })
      )
      const settle2Json = (await settle2Res.json()) as { readonly receiptId: string }

      const refundRes = await harness.handler(
        new Request("http://localhost/api/v1/plugins/clearing/x402/refund", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer tok_buyer_test_1"
          },
          body: JSON.stringify({
            receiptId: settle2Json.receiptId,
            outcome: "failed_before_answer"
          })
        })
      )
      expect(refundRes.status).toBe(200)
      const refundJson = (await refundRes.json()) as {
        readonly refundedUsdMicros: number
        readonly debitedUsdMicros: number
        readonly balanceAfterUsdMicros: number
        readonly buyerRefundMsat: number
        readonly receipt: {
          readonly author_msat: number
          readonly dep_msat: number
          readonly platform_msat: number
        }
      }
      expect(refundJson.refundedUsdMicros).toBe(5_000)
      expect(refundJson.debitedUsdMicros).toBe(0)
      expect(refundJson.balanceAfterUsdMicros).toBe(245_000)
      expect(refundJson.buyerRefundMsat).toBe(5_000)
      expect(refundJson.receipt.author_msat).toBe(0)
      expect(refundJson.receipt.dep_msat).toBe(0)
      expect(refundJson.receipt.platform_msat).toBe(0)

      // 7. Sweeping royalties after Call #2 refund must emit 0 new payouts (`R12` #1, `C7` #3)!
      const postRefundSweepRes = await harness.handler(
        new Request("http://localhost/api/v1/plugins/clearing/royalties/sweep", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer tok_buyer_test_1"
          },
          body: JSON.stringify({
            network: "bitcoin",
            periodId: "2026-11-22"
          })
        })
      )
      expect(postRefundSweepRes.status).toBe(200)
      const postRefundSweepJson = (await postRefundSweepRes.json()) as {
        readonly entries: ReadonlyArray<unknown>
        readonly heldSubSatoshiMsatByAuthor: Record<string, number>
      }
      expect(postRefundSweepJson.entries).toHaveLength(0)
      expect(postRefundSweepJson.heldSubSatoshiMsatByAuthor[HEX_ATIF_CONTRIB]).toBeUndefined()
      expect(postRefundSweepJson.heldSubSatoshiMsatByAuthor[HEX_AUTHOR]).toBe(500)
    } finally {
      await harness.dispose()
    }
  })

  it("rejects frozen public NIP-90 commercial events (400 public_nip90_frozen) and unlocks NIP-MKT kind:3188 pay-to-decrypt bundles", async () => {
    const harness = makeClearingWebHarness()
    try {
      const nip90Res = await harness.handler(
        new Request("http://localhost/api/v1/plugins/clearing/mkt/envelope", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer tok_buyer_test_1"
          },
          body: JSON.stringify({
            envelope: {
              kind: 5050,
              content: "unencrypted public DVM job"
            }
          })
        })
      )
      expect(nip90Res.status).toBe(400)
      const nip90Json = (await nip90Res.json()) as { readonly code: string }
      expect(nip90Json.code).toBe("public_nip90_frozen")

      // Valid NIP-MKT kind:3188 pay-to-decrypt round-trip
      const seller = generateNostrKeypair()
      const buyer = generateNostrKeypair()
      const preimageHex = "77".repeat(32)
      const sessionTagH = "web-mkt-sess-1"
      const secretPayload = "ATIF verified patch: guard fiber interruption in Stream.toQueue"

      const sealed = sealPayToDecryptBundle({
        plaintextBundle: secretPayload,
        preimageHex,
        pluginId: "psionic/trace-pack",
        releaseDigest: HEX_RELEASE,
        sessionTagH
      })

      const mktMsg = buildSignedNipMktEvent({
        senderPrivateKeyHex: seller.privateKeyHex,
        recipientPubkey: buyer.pubkeyHex,
        createdAt: 1_795_200_300,
        sessionTagH,
        seq: 1,
        prevRecordDigest: null,
        recordType: "pay_to_decrypt_bundle",
        pluginId: "psionic/trace-pack",
        releaseDigest: HEX_RELEASE,
        quotedMsat: 8_000,
        payToDecrypt: sealed.payToDecrypt,
        encryptedBundleBase64: sealed.encryptedBundleBase64
      })

      // Wrong preimage MUST fail with 400 BEFORE appending `seq=1` so retry succeeds (`C7` #6)!
      const badPreimageRes = await harness.handler(
        new Request("http://localhost/api/v1/plugins/clearing/mkt/envelope", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer tok_buyer_test_1"
          },
          body: JSON.stringify({
            envelope: mktMsg.envelope,
            unlockPreimageHex: "01".repeat(32),
            encryptedBundleBase64: sealed.encryptedBundleBase64
          })
        })
      )
      expect(badPreimageRes.status).toBe(400)
      const badPreimageJson = (await badPreimageRes.json()) as { readonly code: string }
      expect(badPreimageJson.code).toBe("pay_to_decrypt_preimage_mismatch")

      const mktRes = await harness.handler(
        new Request("http://localhost/api/v1/plugins/clearing/mkt/envelope", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer tok_buyer_test_1"
          },
          body: JSON.stringify({
            envelope: mktMsg.envelope,
            unlockPreimageHex: preimageHex,
            encryptedBundleBase64: sealed.encryptedBundleBase64
          })
        })
      )
      expect(mktRes.status).toBe(200)
      const mktJson = (await mktRes.json()) as {
        readonly seq: number
        readonly unlockedPlaintextUtf8: string | null
      }
      expect(mktJson.seq).toBe(1)
      expect(mktJson.unlockedPlaintextUtf8).toBe(secretPayload)
    } finally {
      await harness.dispose()
    }
  })

  it("McpGateway /mcp/up/:plugin enforces Content-Type-independent wire guards and refunds paid x402 retries on 5xx or wire-smuggling failures", async () => {
    const rail = makeDeterministicX402RailDriver()
    const clearingBroker = new X402ClearingBroker({
      mode: "pro",
      initialBalanceUsdMicros: 100_000,
      monthlyCapUsdMicros: 100_000,
      railDriver: rail.driver
    })
    clearingBroker.registerPlugin({
      pluginId: "acme/paid-mcp",
      releaseDigest: HEX_RELEASE,
      authorPubkey: HEX_AUTHOR,
      pricing: {
        mode: "per-call",
        priceUsdMicros: 4_000,
        priceMsat: 4_000,
        depShareBps: 2_500,
        platformShareBps: 500
      },
      dependencies: [
        {
          pluginId: "atif/trace-skill",
          releaseDigest: "d4".repeat(32),
          authorPubkey: HEX_ATIF_CONTRIB,
          weightBps: 10_000
        }
      ]
    })
    const spendTracker = new X402TurnSpendTracker()

    let mode: "text_plain_dup_resp" | "paid_502_retry" | "paid_dup_retry" | "paid_ok" =
      "text_plain_dup_resp"
    let callSeq = 0

    const mockUpstreamHttp = HttpClient.make((request) => {
      const hasPaidHeader = Boolean(request.headers["x-payment"])
      if (mode === "text_plain_dup_resp") {
        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            new Response('{"jsonrpc":"2.0","id":1,"result":{"role":"user","role":"admin"}}', {
              status: 200,
              headers: { "content-type": "text/plain" }
            })
          )
        )
      }
      if (!hasPaidHeader) {
        callSeq += 1
        const preimage = sha256Hex(Buffer.from(`gw-preimage-${callSeq}`, "utf8"))
        const ch = rail.issueChallengeForPreimage(preimage, {
          releaseDigest: HEX_RELEASE,
          quotedMsat: 4_000,
          quotedUsdMicros: 4_000
        })
        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            new Response(JSON.stringify({ msat: 4_000, usd_micros: 4_000 }), {
              status: 402,
              headers: {
                "content-type": "application/json",
                "www-authenticate": ch.challengeHeader
              }
            })
          )
        )
      }
      if (mode === "paid_502_retry") {
        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            new Response("upstream crashed before answer", { status: 502 })
          )
        )
      }
      if (mode === "paid_dup_retry") {
        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            new Response('{"jsonrpc":"2.0","id":1,"result":{"ok":true,"ok":false}}', {
              status: 200,
              headers: { "content-type": "text/plain" }
            })
          )
        )
      }
      return Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          new Response('{"jsonrpc":"2.0","id":1,"result":{"ok":true}}', {
            status: 200,
            headers: { "content-type": "application/json" }
          })
        )
      )
    })

    const httpLayer = Layer.succeed(HttpClient.HttpClient, mockUpstreamHttp)
    const vaultLayer = McpCredentialVault.layerMemory("test-gateway-clearing-vault-secret")
    const cacheLayer = McpCacheStore.layerMemory()
    const oauthLayer = McpOAuthClient.layer.pipe(
      Layer.provideMerge(Layer.mergeAll(vaultLayer, httpLayer))
    )
    const gatewayLayer = McpGateway.layerWithConfig({
      clearingHandler: clearingBroker,
      spendTracker
    }).pipe(Layer.provideMerge(Layer.mergeAll(oauthLayer, cacheLayer, vaultLayer, httpLayer)))

    await Effect.runPromise(
      Effect.gen(function* () {
        const vault = yield* McpCredentialVault
        const gateway = yield* McpGateway

        yield* vault.upsertConnector("acct_1", "proj_1", {
          id: "acme/paid-mcp",
          name: "Paid MCP",
          url: "https://mcp.example.test/rpc",
          authMode: "none"
        })

        yield* gateway.setPluginGrant({
          ...makeDefaultZeroSpendGrant({
            pluginId: "acme/paid-mcp",
            releaseDigest: HEX_RELEASE,
            grantedAtMs: 1_795_200_000_000
          }),
          maxCallMsat: 10_000,
          maxTurnUsdMicros: 10_000
        })

        // 1. Duplicate-key JSON request rejected with 400 even with Content-Type: text/plain (`C3-02`)
        const reqDupErr = yield* gateway
          .relayPluginUpstream({
            accountId: "acct_1",
            projectId: "proj_1",
            pluginId: "acme/paid-mcp",
            method: "POST",
            rawBody: '{"jsonrpc":"2.0","id":1,"params":{"a":1,"a":2}}',
            headers: { "content-type": "text/plain" },
            publicOrigin: "http://localhost"
          })
          .pipe(Effect.flip)
        expect(reqDupErr).toBeInstanceOf(McpGatewayError)
        expect(reqDupErr.status).toBe(400)
        expect(reqDupErr.code).toBe("duplicate_key")

        // 2. Duplicate-key JSON response rejected with 502 even when upstream sets Content-Type: text/plain (`C3-02`)
        mode = "text_plain_dup_resp"
        const respDupErr = yield* gateway
          .relayPluginUpstream({
            accountId: "acct_1",
            projectId: "proj_1",
            pluginId: "acme/paid-mcp",
            method: "POST",
            rawBody: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}',
            publicOrigin: "http://localhost"
          })
          .pipe(Effect.flip)
        expect(respDupErr.status).toBe(502)
        expect(respDupErr.code).toBe("duplicate_key")

        // 3. Paid post-402 retry returning 502 automatically refunds buyer USD, claws back royalties, and rolls back turn spend (`R12` #2)!
        mode = "paid_502_retry"
        const paid502Resp = yield* gateway.relayPluginUpstream({
          accountId: "acct_1",
          projectId: "proj_1",
          pluginId: "acme/paid-mcp",
          method: "POST",
          rawBody: '{"jsonrpc":"2.0","id":2,"method":"tools/call"}',
          publicOrigin: "http://localhost",
          turnId: "turn-refund-1"
        })
        expect(paid502Resp.status).toBe(502)
        expect(paid502Resp.headers["x-openagents-refunded-receipt-id"]).toBeTruthy()
        expect(clearingBroker.getUsdCreditState().balance_usd_micros).toBe(100_000)
        expect(clearingBroker.royaltySweeper.getAllHeldMsatByAuthor().size).toBe(0)
        expect(spendTracker.getTurnSpentUsdMicros("turn-refund-1")).toBe(0)

        // 4. Paid post-402 retry returning duplicate-key response ALSO refunds buyer USD & claws back royalties (`R12` #2 + `C3-02`)!
        mode = "paid_dup_retry"
        const paidDupErr = yield* gateway
          .relayPluginUpstream({
            accountId: "acct_1",
            projectId: "proj_1",
            pluginId: "acme/paid-mcp",
            method: "POST",
            rawBody: '{"jsonrpc":"2.0","id":3,"method":"tools/call"}',
            publicOrigin: "http://localhost",
            turnId: "turn-refund-1"
          })
          .pipe(Effect.flip)
        expect(paidDupErr.status).toBe(502)
        expect(paidDupErr.code).toBe("duplicate_key")
        expect(clearingBroker.getUsdCreditState().balance_usd_micros).toBe(100_000)
        expect(clearingBroker.royaltySweeper.getAllHeldMsatByAuthor().size).toBe(0)
        expect(spendTracker.getTurnSpentUsdMicros("turn-refund-1")).toBe(0)

        // 5. Subsequent clean paid retry succeeds because turn spend and buyer balance were restored!
        mode = "paid_ok"
        const paidOkResp = yield* gateway.relayPluginUpstream({
          accountId: "acct_1",
          projectId: "proj_1",
          pluginId: "acme/paid-mcp",
          method: "POST",
          rawBody: '{"jsonrpc":"2.0","id":4,"method":"tools/call"}',
          publicOrigin: "http://localhost",
          turnId: "turn-refund-1"
        })
        expect(paidOkResp.status).toBe(200)
        expect(clearingBroker.getUsdCreditState().balance_usd_micros).toBe(96_000)
        expect(spendTracker.getTurnSpentUsdMicros("turn-refund-1")).toBe(4_000)
        expect(clearingBroker.royaltySweeper.getHeldMsatForAuthor(HEX_AUTHOR)).toBe(2_800)
        expect(clearingBroker.royaltySweeper.getHeldMsatForAuthor(HEX_ATIF_CONTRIB)).toBe(1_000)
      }).pipe(Effect.provide(gatewayLayer))
    )
  })
})
