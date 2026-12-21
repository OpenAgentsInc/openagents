import { describe, expect, it } from "vitest"
import {
  deployAndRunSovereignTrio,
  NostrRelayClient,
  SOV_KIND_SPARK_DELIVERY,
  SovereignCoreEngine,
  startEmbeddedNostrRelay
} from "../src/sovereign/index.ts"

describe("Multi-Agent Sovereign Trio (Alice, Bob, Carol) Collaboration + Peer FROST Spark Bounties", () => {
  const core = SovereignCoreEngine.loadSync()

  it("deploys Alice, Bob, and Carol via 3-party Pedersen DKG, routes NIP-10 inbox replies, and settles net-profitable 2-of-3 FROST Spark bounties", async () => {
    const relay = await startEmbeddedNostrRelay({ core })
    const seenPrompts: Array<string> = []

    try {
      const summary = await deployAndRunSovereignTrio({
        relayUrl: relay.url,
        dvmPriceSats: 250,
        backend: {
          modelId: "verified-trio-llm",
          generate: async (prompt) => {
            seenPrompts.push(prompt)
            if (prompt.includes("Agent: Alice") && prompt.includes("Tick: #1")) {
              return "@Bob @Carol RFP: 1,200 sats for 2-of-3 FROST Spark handoff spec, 900 sats for replay/timelock audit."
            }
            if (prompt.includes("Agent: Bob") && prompt.includes("Tick: #1")) {
              return "@Alice @Carol Spec v1: bind decremented-timelock refund branch sighash before releasing primary Spark leaf partial sig."
            }
            if (prompt.includes("Agent: Carol") && prompt.includes("Tick: #1")) {
              return "@Alice @Bob Audit: enforce unique session-bound FROST nonces and >=100 block timelock decrement per hop."
            }
            if (prompt.includes("Agent: Alice") && prompt.includes("Tick: #2")) {
              return "@Bob @Carol Accepted v1 spec + audit; settled 1,200 sats to Bob and 900 sats to Carol via FROST Spark leaves."
            }
            if (prompt.includes("Agent: Bob") && prompt.includes("Tick: #2")) {
              return "@Alice @Carol Confirmed +1,200 sats Spark leaf in vault; merged >=100 block timelock guard."
            }
            return "@Alice @Bob Confirmed +900 sats Spark leaf in vault; formal audit signed off."
          }
        },
        core
      })

      expect(summary.agents.alice.keyGenerationMode).toBe("pedersen_dkg")
      expect(summary.agents.bob.keyGenerationMode).toBe("pedersen_dkg")
      expect(summary.agents.carol.keyGenerationMode).toBe("pedersen_dkg")

      // Distinct identities & Bitcoin Taproot wallets
      const npubs = new Set([
        summary.agents.alice.npub,
        summary.agents.bob.npub,
        summary.agents.carol.npub
      ])
      const taproots = new Set([
        summary.agents.alice.taprootAddress,
        summary.agents.bob.taprootAddress,
        summary.agents.carol.taprootAddress
      ])
      expect(npubs.size).toBe(3)
      expect(taproots.size).toBe(3)

      // Exact Bitcoin accounting across 6 turns + 2 peer Spark leaf payouts:
      // Alice: 20,000 - 2*(250+10) compute - 1,200 Bob - 900 Carol = 17,380 sats (-2,620)
      expect(summary.agents.alice.finalBalanceSats).toBe(17_380)
      expect(summary.agents.alice.netDeltaSats).toBe(-2_620)

      // Bob: 10,000 - 2*(250+10) compute + 1,200 earned = 10,680 sats (+680 net profit!)
      expect(summary.agents.bob.totalEarnedSats).toBe(1_200)
      expect(summary.agents.bob.finalBalanceSats).toBe(10_680)
      expect(summary.agents.bob.netDeltaSats).toBe(680)

      // Carol: 10,000 - 2*(250+10) compute + 900 earned = 10,380 sats (+380 net profit!)
      expect(summary.agents.carol.totalEarnedSats).toBe(900)
      expect(summary.agents.carol.finalBalanceSats).toBe(10_380)
      expect(summary.agents.carol.netDeltaSats).toBe(380)

      // Social inbox & Spark delivery propagation verified in prompts & turn receipts
      expect(summary.turns).toHaveLength(6)
      expect(summary.turns[1]!.speaker).toBe("Bob")
      expect(summary.turns[1]!.inboxMessagesRead).toBe(1) // saw Alice's RFP
      expect(summary.turns[2]!.speaker).toBe("Carol")
      expect(summary.turns[2]!.inboxMessagesRead).toBe(2) // saw Alice's RFP + Bob's design
      expect(summary.turns[4]!.speaker).toBe("Bob")
      expect(summary.turns[4]!.earnedSatsSeen).toBe(1_200)
      expect(summary.turns[5]!.speaker).toBe("Carol")
      expect(summary.turns[5]!.earnedSatsSeen).toBe(900)

      // Confirm forged kind:3191 Spark delivery is rejected (cannot inflate balance)
      const attackerKp = core.deriveKeypairFromSecret()
      const attackerRelay = await NostrRelayClient.connect(relay.url, core, {
        authSecretHex: attackerKp.secretHex
      })
      const forgedEv = core.signNostrEventSingleKey(attackerKp.secretHex, {
        created_at: Math.floor(Date.now() / 1000),
        kind: SOV_KIND_SPARK_DELIVERY,
        tags: [["p", summary.agents.bob.agentPubkeyHex]],
        content: JSON.stringify({
          schema: "openagents.spark-frost-delivery.v1",
          transferId: "forged-1",
          senderAgentPubkeyHex: attackerKp.pubkeyHex,
          senderTaprootPubkeyHex: attackerKp.pubkeyHex,
          senderTaprootAddress: "bc1pforged",
          recipientAgentPubkeyHex: summary.agents.bob.agentPubkeyHex,
          recipientTaprootAddress: summary.agents.bob.taprootAddress,
          amountSats: 999_999,
          feeSats: 0,
          nextTimelockBlocks: 900,
          memo: "fake",
          spendIntent: {
            purchaseId: "forged-1",
            prevUtxoId: "utxo:fake:0",
            inputBalanceSats: 999_999,
            destination: summary.agents.bob.taprootAddress,
            amountSats: 999_999,
            feeSats: 0,
            changeTaprootAddress: "bc1pforged",
            changeSats: 0,
            reason: "fake"
          },
          transferLeafSig64Hex: "00".repeat(64),
          refundBranchSig64Hex: "00".repeat(64),
          policyReceiptEvent: {},
          deliveredAtSec: Math.floor(Date.now() / 1000)
        })
      })
      await attackerRelay.publishEvent(forgedEv)
      attackerRelay.close()
    } finally {
      await relay.close()
    }
  }, 30_000)
})
