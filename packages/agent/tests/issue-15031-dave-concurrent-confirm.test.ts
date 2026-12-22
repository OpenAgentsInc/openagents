import crypto from "node:crypto"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import {
  generateNostrKeypair,
  signNostrEvent
} from "@openagentsinc/shared/nip-schnorr.ts"
import {
  buildAndSignTraceSaleAgreement,
  extractAtifValuationFeatures
} from "@openagentsinc/shared/trace-broker.ts"
import {
  BIFROST_TRANSPORT_KIND,
  DAVE_WIRE_TAG,
  DavePolicyLedger,
  DaveSovereignBrokerDaemon,
  deploySovereignAgent,
  type DaveDeliverResponseV1,
  type DaveNegotiateResponseV1,
  type EmbeddedNostrRelay,
  NostrRelayClient,
  SovereignCoreEngine,
  startEmbeddedNostrRelay,
  type SovereignSettlementRail
} from "../src/sovereign/index.ts"

function createDelayedSparkNetwork(sendDelayMs: number) {
  const balances = new Map<string, number>()
  const incomingByAddress = new Map<
    string,
    Array<{ readonly paymentId: string; readonly amountSats: number; readonly timestampSec: number }>
  >()
  let activeSendCount = 0
  let maxConcurrentSends = 0

  const makeWallet = (label: string, initialSats = 0): SovereignSettlementRail => {
    const cleanTag = label.toLowerCase().replace(/[^acdefghjklmnpqrstuvwxyz023456789]/g, "")
    const randSuffix = crypto
      .randomBytes(16)
      .toString("hex")
      .replace(/1/g, "2")
      .replace(/b/g, "c")
    const sparkAddr = `spark1p${cleanTag}${randSuffix}`
    const btcAddr = `bc1p${cleanTag}${randSuffix}`
    balances.set(sparkAddr, initialSats)
    incomingByAddress.set(sparkAddr, [])

    return {
      railKind: "spark_mainnet",
      getSparkAddress: async () => sparkAddr,
      getBitcoinDepositAddress: async () => btcAddr,
      createBolt11Invoice: async (amountSats) => ({
        bolt11: `lnbc${amountSats}n1ptest${sparkAddr}`,
        feeSats: 0
      }),
      syncAndGetBalanceSats: async () => balances.get(sparkAddr) ?? 0,
      waitForBalanceAtLeast: async (minSats) => {
        const b = balances.get(sparkAddr) ?? 0
        if (b < minSats) throw new Error(`Balance ${b} < ${minSats}`)
        return b
      },
      sendPayment: async (req) => {
        activeSendCount += 1
        maxConcurrentSends = Math.max(maxConcurrentSends, activeSendCount)
        try {
          if (sendDelayMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, sendDelayMs))
          }
          const amt = req.amountSats ?? 0
          const cur = balances.get(sparkAddr) ?? 0
          if (amt <= 0 || cur < amt) {
            throw new Error(`Insufficient Spark balance ${cur} for ${amt}`)
          }
          balances.set(sparkAddr, cur - amt)
          const destBal = balances.get(req.destination) ?? 0
          balances.set(req.destination, destBal + amt)
          const paymentId = `pay-${crypto.randomUUID()}`
          const bucket = incomingByAddress.get(req.destination) ?? []
          bucket.push({
            paymentId,
            amountSats: amt,
            timestampSec: Math.floor(Date.now() / 1000)
          })
          incomingByAddress.set(req.destination, bucket)
          return {
            paymentId,
            amountSats: amt,
            feeSats: 0,
            method: "spark"
          }
        } finally {
          activeSendCount -= 1
        }
      },
      waitForIncomingPayment: async (req) => {
        const bucket = incomingByAddress.get(sparkAddr) ?? []
        const found = bucket.find(
          (p) => p.amountSats >= req.minAmountSats && !req.claimedPaymentIds.has(p.paymentId)
        )
        if (!found) {
          throw new Error(`No incoming Spark payment >= ${req.minAmountSats} sats on ${sparkAddr}`)
        }
        req.claimedPaymentIds.add(found.paymentId)
        return found
      },
      disconnect: async () => {}
    }
  }

  return {
    makeWallet,
    getMaxConcurrentSends: () => maxConcurrentSends
  }
}

function buildUniqueCleanAtifJsonl(agentTag: string): string {
  const records = [
    {
      type: "meta",
      meta: {
        schema_version: "ATIF-v2.0",
        document_type: "trajectories",
        create_time: "2026-12-22T22:00:00Z"
      }
    },
    {
      type: "session",
      session_id: agentTag,
      session: {
        start_time: "2026-12-22T21:55:00Z",
        end_time: "2026-12-22T22:00:00Z",
        final_metrics: { total_steps: 4, total_input_tokens: 900, total_output_tokens: 300 }
      }
    },
    {
      type: "trajectory",
      session_id: agentTag,
      trajectory_id: `traj_${agentTag}`,
      trajectory: {
        ancestor_trajectory_ids: [],
        trajectory_depth: 0,
        status: "completed",
        start_time: "2026-12-22T21:55:00Z",
        end_time: "2026-12-22T22:00:00Z",
        step_count: 4,
        first_step_id: 1,
        agent: {
          name: "psionic-code",
          version: "0.6.0",
          model: { name: "google/gemini-4-carbon", provider: "openagents" }
        },
        environments: [
          {
            name: "host",
            os: "darwin",
            cwd: "$WORKSPACE",
            vcs: { type: "git", branch: "main" }
          }
        ],
        final_metrics: { total_steps: 4, total_input_tokens: 900, total_output_tokens: 300 },
        extensions: { "com.openagents.trace": { source_harness: "openagents" } }
      }
    },
    {
      type: "step",
      session_id: agentTag,
      trajectory_id: `traj_${agentTag}`,
      step: {
        step_id: 1,
        source: "user",
        start_time: "2026-12-22T21:55:00Z",
        end_time: "2026-12-22T21:55:01Z",
        content: [
          {
            type: "text",
            text: `Fix concurrent settlement handler for ${agentTag} in $WORKSPACE`
          }
        ]
      }
    },
    {
      type: "step",
      session_id: agentTag,
      trajectory_id: `traj_${agentTag}`,
      step: {
        step_id: 2,
        source: "agent",
        start_time: "2026-12-22T21:56:00Z",
        end_time: "2026-12-22T21:56:05Z",
        content: [
          { type: "text", text: `Running vitest suite for ${agentTag}` },
          { type: "action", action_id: "c1" }
        ],
        actions: [
          {
            action_id: "c1",
            type: "tool",
            name: "bash",
            arguments: { command: "pnpm test" },
            errored: true,
            output: [{ type: "text", text: "FAIL src/pool.test.ts - exit code 1" }],
            canonical: {
              type: "shell_command",
              shell_command: { command: "pnpm test", exit_code: 1 }
            }
          }
        ],
        metrics: { input_tokens: 300, output_tokens: 100, response_id: `req_oa_${agentTag}` }
      }
    },
    {
      type: "step",
      session_id: agentTag,
      trajectory_id: `traj_${agentTag}`,
      step: {
        step_id: 3,
        source: "agent",
        start_time: "2026-12-22T21:57:00Z",
        end_time: "2026-12-22T21:57:04Z",
        content: [
          { type: "text", text: `Applying mutex fix in src/pool.ts for ${agentTag}` },
          { type: "action", action_id: "c2" }
        ],
        actions: [
          {
            action_id: "c2",
            type: "tool",
            name: "edit_file",
            arguments: { path: "$WORKSPACE/src/pool.ts" },
            output: [{ type: "text", text: "Applied edit" }],
            canonical: {
              type: "file_write",
              file_write: { path: "$WORKSPACE/src/pool.ts", operation: "edit" }
            }
          }
        ],
        metrics: { input_tokens: 300, output_tokens: 100 }
      }
    },
    {
      type: "step",
      session_id: agentTag,
      trajectory_id: `traj_${agentTag}`,
      step: {
        step_id: 4,
        source: "agent",
        start_time: "2026-12-22T21:58:00Z",
        end_time: "2026-12-22T21:58:06Z",
        content: [
          { type: "text", text: "Re-running vitest suite" },
          { type: "action", action_id: "c3" }
        ],
        actions: [
          {
            action_id: "c3",
            type: "tool",
            name: "bash",
            arguments: { command: "pnpm test" },
            output: [{ type: "text", text: "PASS src/pool.test.ts" }],
            canonical: {
              type: "shell_command",
              shell_command: { command: "pnpm test", exit_code: 0 }
            }
          }
        ],
        metrics: { input_tokens: 300, output_tokens: 100 }
      }
    }
  ]
  return `${records.map((r) => JSON.stringify(r)).join("\n")}\n`
}

describe("Issue #15031: Simultaneous multi-agent Dave confirm settlements serialize cleanly", () => {
  const core = SovereignCoreEngine.loadSync()
  let relay: EmbeddedNostrRelay

  beforeAll(async () => {
    relay = await startEmbeddedNostrRelay({ core })
  })

  afterAll(async () => {
    await relay.close()
  })

  it("serializes 5 simultaneous dave.deliver.req.v1 confirms with 0 spend_sighash_mismatch errors and distinct transfer IDs", async () => {
    const initialDaveBalance = 1_000
    const sparkNet = createDelayedSparkNetwork(25)
    const daveRail = sparkNet.makeWallet("dave", initialDaveBalance)
    const daveLedger = new DavePolicyLedger({
      maxPerTraceSats: 100,
      maxDailySellerSats: 500,
      maxDailyGlobalSats: 5_000
    })

    const nowSec = Math.floor(Date.now() / 1000)
    const deployedDave = await deploySovereignAgent({
      relayUrl: relay.url,
      name: "Dave (Issue #15031 Concurrency Test)",
      about: "Autonomous ATIF-v2.0 Trace Broker",
      goals: ["Broker verified ATIF-v2.0 traces"],
      network: "mainnet",
      initialBalanceSats: initialDaveBalance,
      settlementRail: daveRail,
      customSpendValidator: daveLedger.createShare2SpendValidator(),
      policy: {
        allowanceSats: 5_000,
        perOperationCapSats: 100,
        feeCeilingSats: 10,
        reserveFloorSats: 50,
        warnAtBps: 7_500,
        conserveAtBps: 9_000,
        startsAtSec: nowSec - 60,
        expiresAtSec: nowSec + 86_400
      },
      core
    })

    const daveDaemon = await DaveSovereignBrokerDaemon.start({
      relayTarget: relay.url,
      groupCredential: deployedDave.bundle.groupCredential,
      runnerShareCredential: deployedDave.bundle.runnerShareCredential,
      ledger: daveLedger,
      core
    })

    const agentCount = 5
    const sellers = await Promise.all(
      Array.from({ length: agentCount }, async (_, idx) => {
        const label = `agent${idx + 1}`
        const key = generateNostrKeypair()
        const client = await NostrRelayClient.connect(relay.url, core)
        const rail = sparkNet.makeWallet(label, 0)
        const sparkAddr = await rail.getSparkAddress()
        const rawAtif = buildUniqueCleanAtifJsonl(`concurrent-${label}`)
        const extracted = extractAtifValuationFeatures(rawAtif)
        const sessionId = `sess-15031-${label}`
        const convKey = core.singleConversationKey(
          key.privateKeyHex,
          deployedDave.bundle.agentPubkeyHex
        )
        return { label, key, client, rail, sparkAddr, rawAtif, extracted, sessionId, convKey }
      })
    )

    const waitForDaveReply = <T>(
      seller: (typeof sellers)[number],
      expectedType: string
    ): Promise<T> =>
      new Promise<T>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error(`[${seller.label}] Timed out waiting for ${expectedType}`)),
          20_000
        )
        const sub = seller.client.subscribe(
          [
            {
              kinds: [BIFROST_TRANSPORT_KIND],
              "#p": [seller.key.pubkeyHex],
              "#t": [DAVE_WIRE_TAG]
            }
          ],
          (ev) => {
            if (ev.pubkey !== deployedDave.bundle.agentPubkeyHex) return
            try {
              const plain = core.nip44DecryptWithConvKey(seller.convKey, ev.content)
              const parsed = JSON.parse(plain) as {
                sessionId?: string
                type?: string
                code?: string
                message?: string
              }
              if (parsed.sessionId === seller.sessionId) {
                if (parsed.type === "dave.error.v1") {
                  clearTimeout(timer)
                  sub.close()
                  reject(
                    new Error(
                      `[${seller.label}] Dave refused (${parsed.code}): ${parsed.message}`
                    )
                  )
                  return
                }
                if (parsed.type === expectedType) {
                  clearTimeout(timer)
                  sub.close()
                  resolve(parsed as T)
                }
              }
            } catch {
              // ignore unrelated frames
            }
          }
        )
      })

    try {
      // Phase 1: All 5 agents negotiate simultaneously
      const negotiated = await Promise.all(
        sellers.map(async (seller) => {
          const replyPromise = waitForDaveReply<DaveNegotiateResponseV1>(
            seller,
            "dave.negotiate.res.v1"
          )
          const negPlain = JSON.stringify({
            schema: "openagents.dave-trace-market.v1",
            type: "dave.negotiate.req.v1",
            sessionId: seller.sessionId,
            sellerMessage: `Selling verified trace from ${seller.label}`,
            visibility: "public",
            attribution: "npub",
            sellerSparkAddress: seller.sparkAddr,
            traces: [
              {
                trajectoryId: seller.extracted.trajectoryId,
                stepsDigest: seller.extracted.stepsDigest,
                artifactSha256: seller.extracted.artifactSha256,
                byteLength: seller.extracted.byteLength,
                sourceHarness: "openagents",
                modelNames: seller.extracted.modelNames,
                toolNames: seller.extracted.toolNames,
                cloudRequestIds: seller.extracted.cloudRequestIds,
                features: seller.extracted.features,
                redactionSummary: {
                  secretsScrubbed: 0,
                  emailsScrubbed: 0,
                  headersScrubbed: 0,
                  tokensScrubbed: 0,
                  pathsScrubbed: 0
                },
                samplePreviews: seller.extracted.samplePreviews
              }
            ]
          })
          const signedNeg = signNostrEvent(
            {
              pubkey: seller.key.pubkeyHex,
              created_at: Math.floor(Date.now() / 1000),
              kind: BIFROST_TRANSPORT_KIND,
              tags: [
                ["p", deployedDave.bundle.agentPubkeyHex],
                ["t", DAVE_WIRE_TAG]
              ],
              content: core.nip44EncryptWithConvKey(seller.convKey, negPlain)
            },
            seller.key.privateKeyHex
          )
          await seller.client.publishEvent({
            ...signedNeg,
            tags: signedNeg.tags.map((t) => [...t])
          })
          const res = await replyPromise
          expect(res.quote.totalPayoutSats).toBeGreaterThan(0)
          return { seller, negRes: res }
        })
      )

      // Phase 2: All 5 agents fire dave.deliver.req.v1 confirms simultaneously!
      const deliveries = await Promise.all(
        negotiated.map(async ({ seller, negRes }) => {
          const acceptedOffer = negRes.quote.perTraceOffers[0]!
          const signedBundle = buildAndSignTraceSaleAgreement({
            quote: negRes.quote,
            sparkAddress: seller.sparkAddr,
            buyerAgentPubkey: deployedDave.bundle.agentPubkeyHex,
            traces: [
              {
                trajectoryId: acceptedOffer.trajectoryId,
                stepsDigest: acceptedOffer.stepsDigest,
                artifactSha256: acceptedOffer.artifactSha256,
                byteLength: seller.extracted.byteLength,
                payoutSats: acceptedOffer.payoutSats
              }
            ],
            privateKeyHex: seller.key.privateKeyHex
          })

          const deliverPromise = waitForDaveReply<DaveDeliverResponseV1>(
            seller,
            "dave.deliver.res.v1"
          )
          const deliverPlain = JSON.stringify({
            schema: "openagents.dave-trace-market.v1",
            type: "dave.deliver.req.v1",
            sessionId: seller.sessionId,
            quoteId: negRes.quote.quoteId,
            brokerSignature: negRes.quote.brokerSignature,
            agreementEvent: signedBundle.signedEvent,
            artifacts: [
              {
                stepsDigest: seller.extracted.stepsDigest,
                rawAtif: seller.rawAtif
              }
            ]
          })
          const signedDeliver = signNostrEvent(
            {
              pubkey: seller.key.pubkeyHex,
              created_at: Math.floor(Date.now() / 1000),
              kind: BIFROST_TRANSPORT_KIND,
              tags: [
                ["p", deployedDave.bundle.agentPubkeyHex],
                ["t", DAVE_WIRE_TAG]
              ],
              content: core.nip44EncryptWithConvKey(seller.convKey, deliverPlain)
            },
            seller.key.privateKeyHex
          )
          await seller.client.publishEvent({
            ...signedDeliver,
            tags: signedDeliver.tags.map((t) => [...t])
          })

          const deliverRes = await deliverPromise
          return { seller, negRes, deliverRes }
        })
      )

      // Verify all 5 settled cleanly with distinct transfer IDs & exact accounting
      const purchaseIds = new Set<string>()
      const sparkTransferIds = new Set<string>()
      let totalPaidSats = 0

      for (const { seller, negRes, deliverRes } of deliveries) {
        expect(deliverRes.ok).toBe(true)
        expect(deliverRes.receipt.status).toBe("settled")
        expect(deliverRes.receipt.settledSats).toBe(negRes.quote.totalPayoutSats)
        purchaseIds.add(deliverRes.receipt.purchaseId)
        if (deliverRes.receipt.sparkTransferId) {
          sparkTransferIds.add(deliverRes.receipt.sparkTransferId)
        }
        totalPaidSats += deliverRes.receipt.settledSats
        expect(await seller.rail.syncAndGetBalanceSats()).toBe(negRes.quote.totalPayoutSats)
      }

      expect(purchaseIds.size).toBe(agentCount)
      expect(sparkTransferIds.size).toBe(agentCount)
      expect(sparkNet.getMaxConcurrentSends()).toBe(1)
      expect(await daveRail.syncAndGetBalanceSats()).toBe(initialDaveBalance - totalPaidSats)
      expect(deployedDave.policySigner.getStatement().balanceSats).toBe(
        initialDaveBalance - totalPaidSats
      )
      expect(daveLedger.getStats().settledQuotes).toBe(agentCount)
      expect(daveLedger.getStats().purchasedTraces).toBe(agentCount)
    } finally {
      for (const seller of sellers) {
        seller.client.close()
      }
      await daveDaemon.stop()
      deployedDave.policySigner.stop()
    }
  }, 30_000)
})
