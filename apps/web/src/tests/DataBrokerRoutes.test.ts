import crypto from "node:crypto"
import { generateNostrKeypair } from "@openagentsinc/shared/nip-schnorr.ts"
import { sha256Hex } from "@openagentsinc/shared/sha256.ts"
import {
  buildAndSignTraceSaleAgreement,
  extractAtifValuationFeatures,
  normalizeSparkTransferId,
  type BrokerQuoteV1,
  type SaleSettlementReceiptV1,
  type TraceValuationDescriptorV1
} from "@openagentsinc/shared/trace-broker.ts"
import { Effect, Layer } from "effect"
import { HttpRouter } from "effect/http"
import { describe, expect, it } from "vitest"
import { Auth } from "../server/Auth.ts"
import {
  BrokerSparkPayoutDriver,
  DataBrokerError,
  DataBrokerService
} from "../server/dataBroker/DataBrokerService.ts"
import { DataBrokerRoutes } from "../server/routes/dataBrokerRoutes.ts"
import { TraceArchiveStore } from "../server/TraceArchiveStore.ts"

const makeAtifPayload = (idSuffix: string, extraMsg = ""): string =>
  [
    JSON.stringify({
      type: "meta",
      meta: {
        schema_version: "ATIF-v2.0",
        document_type: "trajectories",
        create_time: "2026-12-18T20:05:00Z"
      }
    }),
    JSON.stringify({
      type: "session",
      session_id: `sess_${idSuffix}`,
      session: {
        start_time: "2026-12-18T20:00:00Z",
        end_time: "2026-12-18T20:05:00Z",
        final_metrics: { total_steps: 4, total_input_tokens: 900, total_output_tokens: 300 }
      }
    }),
    JSON.stringify({
      type: "trajectory",
      session_id: `sess_${idSuffix}`,
      trajectory_id: `traj_${idSuffix}`,
      trajectory: {
        ancestor_trajectory_ids: [],
        trajectory_depth: 0,
        status: "completed",
        start_time: "2026-12-18T20:00:00Z",
        end_time: "2026-12-18T20:05:00Z",
        step_count: 4,
        first_step_id: 1,
        agent: {
          name: "psionic-code",
          version: "0.4.0",
          model: { name: "psionic/qwen4-35b-a3b", provider: "openagents" }
        },
        environments: [{ name: "host", os: "linux", cwd: "/workspace" }],
        final_metrics: { total_steps: 4, total_input_tokens: 900, total_output_tokens: 300 },
        extensions: { "com.openagents.trace": { source_harness: "openagents" } }
      }
    }),
    JSON.stringify({
      type: "step",
      session_id: `sess_${idSuffix}`,
      trajectory_id: `traj_${idSuffix}`,
      step: {
        step_id: 1,
        source: "user",
        start_time: "2026-12-18T20:00:00Z",
        end_time: "2026-12-18T20:00:00Z",
        content: [{ type: "text", text: `Fix Effect service bug ${idSuffix} ${extraMsg}` }]
      }
    }),
    JSON.stringify({
      type: "step",
      session_id: `sess_${idSuffix}`,
      trajectory_id: `traj_${idSuffix}`,
      step: {
        step_id: 2,
        source: "agent",
        start_time: "2026-12-18T20:01:00Z",
        end_time: "2026-12-18T20:01:05Z",
        content: [
          { type: "text", text: "Running vitest with Context.Service" },
          { type: "action", action_id: "c1" }
        ],
        actions: [
          {
            action_id: "c1",
            type: "tool",
            name: "bash",
            arguments: { command: "pnpm test" },
            errored: true,
            output: [{ type: "text", text: "FAIL src/x.test.ts - exit code 1" }],
            canonical: {
              type: "shell_command",
              shell_command: { command: "pnpm test", exit_code: 1 }
            }
          }
        ],
        metrics: { input_tokens: 300, output_tokens: 100, response_id: `req_cloud_${idSuffix}` }
      }
    }),
    JSON.stringify({
      type: "step",
      session_id: `sess_${idSuffix}`,
      trajectory_id: `traj_${idSuffix}`,
      step: {
        step_id: 3,
        source: "agent",
        start_time: "2026-12-18T20:02:00Z",
        end_time: "2026-12-18T20:02:03Z",
        content: [
          { type: "text", text: "Updating src/x.ts" },
          { type: "action", action_id: "c2" }
        ],
        actions: [
          {
            action_id: "c2",
            type: "tool",
            name: "edit_file",
            arguments: { path: "src/x.ts" },
            output: [{ type: "text", text: "Updated" }],
            canonical: {
              type: "file_write",
              file_write: { path: "src/x.ts", operation: "edit" }
            }
          }
        ],
        metrics: { input_tokens: 300, output_tokens: 100 }
      }
    }),
    JSON.stringify({
      type: "step",
      session_id: `sess_${idSuffix}`,
      trajectory_id: `traj_${idSuffix}`,
      step: {
        step_id: 4,
        source: "agent",
        start_time: "2026-12-18T20:03:00Z",
        end_time: "2026-12-18T20:03:05Z",
        content: [
          { type: "text", text: "Re-running vitest" },
          { type: "action", action_id: "c3" }
        ],
        actions: [
          {
            action_id: "c3",
            type: "tool",
            name: "bash",
            arguments: { command: "pnpm test" },
            output: [{ type: "text", text: "PASS src/x.test.ts" }],
            canonical: {
              type: "shell_command",
              shell_command: { command: "pnpm test", exit_code: 0 }
            }
          }
        ],
        metrics: { input_tokens: 300, output_tokens: 100 }
      }
    })
  ].join("\n")

const toDescriptor = (rawAtif: string): {
  readonly canonicalAtif: string
  readonly descriptor: TraceValuationDescriptorV1
} => {
  const v = extractAtifValuationFeatures(rawAtif)
  return {
    canonicalAtif: v.canonicalAtifJsonl,
    descriptor: {
      trajectoryId: v.trajectoryId,
      stepsDigest: v.stepsDigest,
      artifactSha256: v.artifactSha256,
      byteLength: v.byteLength,
      sourceHarness: "openagents",
      modelNames: [...v.modelNames],
      toolNames: [...v.toolNames],
      cloudRequestIds: [...v.cloudRequestIds],
      features: v.features,
      redactionSummary: {
        secretsScrubbed: 1,
        emailsScrubbed: 1,
        headersScrubbed: 0,
        tokensScrubbed: 0,
        pathsScrubbed: 2
      },
      samplePreviews: [...v.samplePreviews]
    }
  }
}

const makeTestBrokerHarness = (opts?: { readonly enabled?: boolean }) => {
  const archiveStore = TraceArchiveStore.makeMemory()
  const settledByIdem = new Map<string, { readonly paymentHash: string; readonly preimage: string; readonly amountSats: number }>()
  let treasuryBalanceSats = 100_000
  let failOutcomeUnknownNext = false

  const payoutLayer = Layer.succeed(BrokerSparkPayoutDriver, {
    payBolt11: ({ amountSats, expectedPaymentHash, idempotencyUuid }) =>
      Effect.gen(function* () {
        const hit = settledByIdem.get(idempotencyUuid)
        if (hit) {
          return {
            status: "settled" as const,
            paymentHash: hit.paymentHash,
            preimage: hit.preimage
          }
        }
        if (treasuryBalanceSats < amountSats) {
          return yield* new DataBrokerError({
            status: 503,
            code: "treasury_insufficient_balance",
            message: "Insufficient Spark treasury balance."
          })
        }
        const preimage = InvoicePreimages.get(expectedPaymentHash)
        if (!preimage) {
          return yield* new DataBrokerError({
            status: 400,
            code: "unknown_invoice_hash",
            message: "Unknown test BOLT11 paymentHash."
          })
        }
        treasuryBalanceSats -= amountSats
        settledByIdem.set(idempotencyUuid, {
          paymentHash: expectedPaymentHash,
          preimage,
          amountSats
        })
        if (failOutcomeUnknownNext) {
          failOutcomeUnknownNext = false
          return { status: "outcome_unknown" as const }
        }
        return {
          status: "settled" as const,
          paymentHash: expectedPaymentHash,
          preimage
        }
      }),
    lookupByIdempotencyKey: (idempotencyUuid) =>
      Effect.succeed(settledByIdem.get(idempotencyUuid) ?? null)
  })

  const InvoicePreimages = new Map<string, string>()
  const issueSellerBolt11 = (sats: number) => {
    const preimage = crypto.randomBytes(32).toString("hex")
    const paymentHash = sha256Hex(Buffer.from(preimage, "hex"))
    InvoicePreimages.set(paymentHash, preimage)
    return {
      bolt11: `lnbcrt${sats}0n1pbroker${paymentHash.slice(0, 24)}`,
      paymentHash,
      preimage
    }
  }

  const authLayer = Layer.succeed(
    Auth,
    Auth.make({
      mode: "required",
      sessionSecret: "test-broker-session-secret-32bytes!",
      apiTokens: new Map([
        [
          "tok_seller_test_1",
          {
            accountId: "acct_seller_1",
            kind: "person" as const,
            authMethod: "bearer" as const,
            label: "seller-token"
          }
        ]
      ]),
      defaultDevAccount: "acct_dev"
    })
  )

  const brokerLayer = DataBrokerService.makeLayer(
    opts?.enabled !== undefined ? { enabled: opts.enabled } : undefined
  ).pipe(
    Layer.provide(Layer.mergeAll(Layer.succeed(TraceArchiveStore, archiveStore), payoutLayer))
  )

  const web = HttpRouter.toWebHandler(
    DataBrokerRoutes.pipe(Layer.provide(Layer.mergeAll(authLayer, brokerLayer)))
  )

  return {
    handler: web.handler,
    dispose: web.dispose,
    archiveStore,
    issueSellerBolt11,
    getTreasuryBalanceSats: () => treasuryBalanceSats,
    armOutcomeUnknownOnce: () => {
      failOutcomeUnknownNext = true
    }
  }
}

describe("DataBrokerRoutes v0.4+ gate, valuation, tripwire, and Spark settlement", () => {
  it("returns 404 by default when OA_DATA_BROKER_V04_ENABLED is not set (nothing active in v0.3)", async () => {
    const prev = process.env["OA_DATA_BROKER_V04_ENABLED"]
    delete process.env["OA_DATA_BROKER_V04_ENABLED"]
    const harness = makeTestBrokerHarness()
    try {
      const res = await harness.handler(
        new Request("http://localhost/api/v1/data-broker/check-digests", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer tok_seller_test_1",
            "x-psionic-code-version": "0.4.0"
          },
          body: JSON.stringify({ stepsDigests: ["abc"] })
        })
      )
      expect(res.status).toBe(404)
    } finally {
      if (prev !== undefined) process.env["OA_DATA_BROKER_V04_ENABLED"] = prev
      await harness.dispose()
    }
  })

  it("rejects v0.3 and v0.4 clients with 403 psionic_v05_required even when server flag is enabled", async () => {
    const harness = makeTestBrokerHarness({ enabled: true })
    try {
      for (const badVer of ["0.2.0", "0.3.0-rc.6", "0.3.0", "0.4.0-rc.1", "0.4.0", ""]) {
        const headers: Record<string, string> = {
          "content-type": "application/json",
          authorization: "Bearer tok_seller_test_1"
        }
        if (badVer) headers["x-psionic-code-version"] = badVer
        const res = await harness.handler(
          new Request("http://localhost/api/v1/data-broker/check-digests", {
            method: "POST",
            headers,
            body: JSON.stringify({ stepsDigests: ["abc"] })
          })
        )
        expect(res.status).toBe(403)
        const body = (await res.json()) as { code: string }
        expect(body.code).toBe("psionic_v05_required")
      }
    } finally {
      await harness.dispose()
    }
  })

  it("executes private vs public (+25%) valuation, rejects secret tripwire/bait-and-switch/duplicates, and reconciles payout_in_flight", async () => {
    const harness = makeTestBrokerHarness({ enabled: true })
    try {
      const seller = generateNostrKeypair()
      const traceA = toDescriptor(makeAtifPayload("alpha"))
      const traceB = toDescriptor(makeAtifPayload("beta"))

      const baseHeaders = {
        "content-type": "application/json",
        authorization: "Bearer tok_seller_test_1",
        "x-psionic-code-version": "0.5.0-alpha.0"
      }

      // 1. Compare private vs public (+25%) quotes
      const privQuoteRes = await harness.handler(
        new Request("http://localhost/api/v1/data-broker/estimate", {
          method: "POST",
          headers: baseHeaders,
          body: JSON.stringify({
            sellerPubkeyHex: seller.pubkeyHex,
            visibility: "private",
            traces: [traceA.descriptor]
          })
        })
      )
      expect(privQuoteRes.status).toBe(200)
      const privQuote = (await privQuoteRes.json()) as BrokerQuoteV1

      const pubQuoteRes = await harness.handler(
        new Request("http://localhost/api/v1/data-broker/estimate", {
          method: "POST",
          headers: baseHeaders,
          body: JSON.stringify({
            sellerPubkeyHex: seller.pubkeyHex,
            visibility: "public",
            attribution: "npub",
            traces: [traceA.descriptor]
          })
        })
      )
      expect(pubQuoteRes.status).toBe(200)
      const pubQuote = (await pubQuoteRes.json()) as BrokerQuoteV1
      expect(Math.abs(pubQuote.totalPayoutSats - privQuote.totalPayoutSats * 1.25)).toBeLessThanOrEqual(1)
      expect(pubQuote.totalPayoutSats).toBeGreaterThan(privQuote.totalPayoutSats)
      expect(privQuote.usageGrant.publicDatasetRedistribution).toBe(false)
      expect(pubQuote.usageGrant.publicDatasetRedistribution).toBe(true)

      // 2. Reject secret tripwire (422) if raw artifact smuggles a secret
      const inv1 = harness.issueSellerBolt11(privQuote.totalPayoutSats)
      const signed1 = buildAndSignTraceSaleAgreement({
        quote: privQuote,
        bolt11: inv1.bolt11,
        paymentHash: inv1.paymentHash,
        traces: [
          {
            trajectoryId: traceA.descriptor.trajectoryId,
            stepsDigest: traceA.descriptor.stepsDigest,
            artifactSha256: traceA.descriptor.artifactSha256,
            byteLength: traceA.descriptor.byteLength,
            payoutSats: privQuote.totalPayoutSats
          }
        ],
        privateKeyHex: seller.privateKeyHex
      })

      const leakedAtif = traceA.canonicalAtif.replace(
        "Fix Effect service bug",
        "Fix Effect service bug sk-proj-1234567890abcdefghijklmnop"
      )
      const tripwireRes = await harness.handler(
        new Request("http://localhost/api/v1/data-broker/sell", {
          method: "POST",
          headers: baseHeaders,
          body: JSON.stringify({
            quoteId: privQuote.quoteId,
            brokerSignature: privQuote.brokerSignature,
            agreementEvent: signed1.signedEvent,
            artifacts: [{ stepsDigest: traceA.descriptor.stepsDigest, rawAtif: leakedAtif }]
          })
        })
      )
      expect(tripwireRes.status).toBe(422)

      // 3. Settle public quote cleanly and verify archive + duplicate rejection (409)
      const invPub = harness.issueSellerBolt11(pubQuote.totalPayoutSats)
      const signedPub = buildAndSignTraceSaleAgreement({
        quote: pubQuote,
        bolt11: invPub.bolt11,
        paymentHash: invPub.paymentHash,
        traces: [
          {
            trajectoryId: traceA.descriptor.trajectoryId,
            stepsDigest: traceA.descriptor.stepsDigest,
            artifactSha256: traceA.descriptor.artifactSha256,
            byteLength: traceA.descriptor.byteLength,
            payoutSats: pubQuote.totalPayoutSats
          }
        ],
        privateKeyHex: seller.privateKeyHex
      })

      const sellPubRes = await harness.handler(
        new Request("http://localhost/api/v1/data-broker/sell", {
          method: "POST",
          headers: baseHeaders,
          body: JSON.stringify({
            quoteId: pubQuote.quoteId,
            brokerSignature: pubQuote.brokerSignature,
            agreementEvent: signedPub.signedEvent,
            artifacts: [
              { stepsDigest: traceA.descriptor.stepsDigest, rawAtif: traceA.canonicalAtif }
            ]
          })
        })
      )
      expect(sellPubRes.status).toBe(200)
      const receiptPub = (await sellPubRes.json()) as SaleSettlementReceiptV1
      expect(receiptPub.status).toBe("settled")
      expect(receiptPub.settledSats).toBe(pubQuote.totalPayoutSats)
      expect(receiptPub.paymentPreimage).toBe(invPub.preimage)
      expect(receiptPub.publicTraceIds.length).toBe(1)

      // Trying to settle the earlier privQuote for the SAME stepsDigest now returns 409 duplicate_trace!
      const dupRes = await harness.handler(
        new Request("http://localhost/api/v1/data-broker/sell", {
          method: "POST",
          headers: baseHeaders,
          body: JSON.stringify({
            quoteId: privQuote.quoteId,
            brokerSignature: privQuote.brokerSignature,
            agreementEvent: signed1.signedEvent,
            artifacts: [
              { stepsDigest: traceA.descriptor.stepsDigest, rawAtif: traceA.canonicalAtif }
            ]
          })
        })
      )
      expect(dupRes.status).toBe(409)

      // 4. Test 202 payout_in_flight + idempotent UUIDv5 reconciliation without double-pay!
      const quoteBRes = await harness.handler(
        new Request("http://localhost/api/v1/data-broker/estimate", {
          method: "POST",
          headers: baseHeaders,
          body: JSON.stringify({
            sellerPubkeyHex: seller.pubkeyHex,
            visibility: "private",
            traces: [traceB.descriptor]
          })
        })
      )
      const quoteB = (await quoteBRes.json()) as BrokerQuoteV1
      const invB = harness.issueSellerBolt11(quoteB.totalPayoutSats)
      const signedB = buildAndSignTraceSaleAgreement({
        quote: quoteB,
        bolt11: invB.bolt11,
        paymentHash: invB.paymentHash,
        traces: [
          {
            trajectoryId: traceB.descriptor.trajectoryId,
            stepsDigest: traceB.descriptor.stepsDigest,
            artifactSha256: traceB.descriptor.artifactSha256,
            byteLength: traceB.descriptor.byteLength,
            payoutSats: quoteB.totalPayoutSats
          }
        ],
        privateKeyHex: seller.privateKeyHex
      })

      const balanceBeforeB = harness.getTreasuryBalanceSats()
      harness.armOutcomeUnknownOnce()

      const inFlightRes = await harness.handler(
        new Request("http://localhost/api/v1/data-broker/sell", {
          method: "POST",
          headers: baseHeaders,
          body: JSON.stringify({
            quoteId: quoteB.quoteId,
            brokerSignature: quoteB.brokerSignature,
            agreementEvent: signedB.signedEvent,
            artifacts: [
              { stepsDigest: traceB.descriptor.stepsDigest, rawAtif: traceB.canonicalAtif }
            ]
          })
        })
      )
      expect(inFlightRes.status).toBe(202)
      const inFlightBody = (await inFlightRes.json()) as SaleSettlementReceiptV1
      expect(inFlightBody.status).toBe("payout_in_flight")
      expect(inFlightBody.idempotencyUuid).toBe(
        normalizeSparkTransferId(`pur_${quoteB.quoteId}`)
      )

      // Poll GET /purchases/:purchaseId -> reconciles via idempotencyUuid to settled with ZERO double debit!
      const reconciledRes = await harness.handler(
        new Request(
          `http://localhost/api/v1/data-broker/purchases/${inFlightBody.purchaseId}`,
          {
            method: "GET",
            headers: baseHeaders
          }
        )
      )
      expect(reconciledRes.status).toBe(200)
      const reconciledBody = (await reconciledRes.json()) as SaleSettlementReceiptV1
      expect(reconciledBody.status).toBe("settled")
      expect(reconciledBody.paymentPreimage).toBe(invB.preimage)
      expect(harness.getTreasuryBalanceSats()).toBe(balanceBeforeB - quoteB.totalPayoutSats)
    } finally {
      await harness.dispose()
    }
  })
})
