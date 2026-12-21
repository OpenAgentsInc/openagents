import crypto from "node:crypto"
import { describe, expect, it } from "vitest"
import {
  deploySovereignAgent,
  Nip90ComputeDvm,
  NostrRelayClient,
  runStatelessSovereignTick,
  sendPeerSparkPayment,
  SOV_KIND_SPARK_VAULT,
  SovereignCoreEngine,
  startEmbeddedNostrRelay,
  type SovereignSettlementRail
} from "../src/sovereign/index.ts"

/**
 * Deterministic in-process Spark network ledger implementing `SovereignSettlementRail`
 * so Vitest verifies real-rail payment execution, incoming wallet verification, and
 * rejection of unbacked receipts without spending live mainnet satoshis during CI.
 */
function createTestSparkNetwork() {
  const balances = new Map<string, number>()
  const incomingByAddress = new Map<
    string,
    Array<{ readonly paymentId: string; readonly amountSats: number; readonly timestampSec: number }>
  >()

  const makeWallet = (label: string, initialSats = 0): SovereignSettlementRail => {
    const sparkAddr = `spark1ptest${label}${crypto.randomBytes(6).toString("hex")}`
    const btcAddr = `bc1ptest${label}${crypto.randomBytes(6).toString("hex")}`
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

  return { makeWallet, getBalance: (addr: string) => balances.get(addr) ?? 0 }
}

describe("Real Spark/Lightning Settlement Rail + NIP-VAULT BIP-39 Seed Custody", () => {
  const core = SovereignCoreEngine.loadSync()

  it("generates checked 12-word and 24-word BIP-39 mnemonics via @coax/crypto/bip39.coax", () => {
    const m12 = core.generateBip39Mnemonic("00".repeat(16))
    expect(m12).toBe(
      "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about"
    )
    const m24 = core.generateBip39Mnemonic("00".repeat(32))
    expect(m24.split(" ")).toHaveLength(24)
    expect(m24.endsWith(" art")).toBe(true)
  })

  it("settles real rail satoshis from Alice -> DVM and Alice -> Bob -> DVM with zero-fee conservation and threshold-encrypted NIP-VAULT seed", async () => {
    const relay = await startEmbeddedNostrRelay({ core })
    const net = createTestSparkNetwork()
    const aliceRail = net.makeWallet("alice", 2_000)
    const bobRail = net.makeWallet("bob", 0)
    const dvmRail = net.makeWallet("dvm", 0)

    const dvmAddr = await dvmRail.getSparkAddress()
    const dvmRelay = await NostrRelayClient.connect(relay.url, core)
    const dvm = new Nip90ComputeDvm({
      core,
      relay: dvmRelay,
      priceSats: 100,
      paymentDestination: dvmAddr,
      settlementRail: dvmRail,
      backend: {
        modelId: "real-rail-test-llm",
        generate: async (prompt) =>
          prompt.includes("Agent: Alice") ? "@Bob RFP open (500 sats)" : "@Alice Spec delivered"
      }
    })
    dvm.start()

    const nowSec = Math.floor(Date.now() / 1000)
    const policy = {
      allowanceSats: 10_000,
      perOperationCapSats: 2_000,
      feeCeilingSats: 50,
      reserveFloorSats: 50,
      warnAtBps: 5000,
      conserveAtBps: 8500,
      startsAtSec: nowSec - 60,
      expiresAtSec: nowSec + 86_400
    }

    const aliceMnemonic = core.generateBip39Mnemonic()
    const bobMnemonic = core.generateBip39Mnemonic()

    const aliceDep = await deploySovereignAgent({
      relayUrl: relay.url,
      name: "Alice",
      about: "Real-rail buyer",
      goals: ["Commission Bob"],
      network: "mainnet",
      initialBalanceSats: 2_000,
      settlementRail: aliceRail,
      sparkVaultSeedMnemonic: aliceMnemonic,
      policy,
      core
    })
    const bobDep = await deploySovereignAgent({
      relayUrl: relay.url,
      name: "Bob",
      about: "Real-rail builder",
      goals: ["Earn real sats"],
      network: "mainnet",
      initialBalanceSats: 0,
      settlementRail: bobRail,
      sparkVaultSeedMnemonic: bobMnemonic,
      policy,
      core
    })

    try {
      // Confirm seed is NIP-44 ciphertext on the relay (never plaintext words!)
      const vaultEvs = relay
        .storedEvents()
        .filter((e) => e.kind === SOV_KIND_SPARK_VAULT && e.pubkey === aliceDep.bundle.agentPubkeyHex)
      expect(vaultEvs).toHaveLength(1)
      expect(vaultEvs[0]!.content).not.toContain(aliceMnemonic.split(" ")[0]!)

      // 1. Alice runs Tick #1 -> pays 100 real sats to DVM
      const t1 = await runStatelessSovereignTick({
        relayUrl: relay.url,
        runnerShareCredential: aliceDep.bundle.runnerShareCredential,
        dvmPubkeyHex: dvm.dvmPubkeyHex,
        mentionPubkeysHex: [bobDep.bundle.agentPubkeyHex],
        core
      })
      expect(t1.realBitcoinMoved).toBe(true)
      expect(t1.realPaymentId).toMatch(/^pay-/)
      expect(t1.spentSats).toBe(100)
      expect(t1.feeSats).toBe(0)
      expect(await aliceRail.syncAndGetBalanceSats()).toBe(1_900)
      expect(await dvmRail.syncAndGetBalanceSats()).toBe(100)

      // 2. Alice pays Bob 500 real sats via sendPeerSparkPayment -> Bob's wallet goes 0 -> 500!
      await sendPeerSparkPayment({
        relayUrl: relay.url,
        senderRunnerShareCredential: aliceDep.bundle.runnerShareCredential,
        recipientAgentPubkeyHex: bobDep.bundle.agentPubkeyHex,
        amountSats: 500,
        memo: "Retainer + bounty",
        core
      })
      const deadline = Date.now() + 3_000
      while (Date.now() < deadline && bobDep.policySigner.getStatement().balanceSats < 500) {
        await new Promise((r) => setTimeout(r, 30))
      }
      expect(await aliceRail.syncAndGetBalanceSats()).toBe(1_400)
      expect(await bobRail.syncAndGetBalanceSats()).toBe(500)
      expect(bobDep.policySigner.getStatement().balanceSats).toBe(500)

      // 3. Bob uses his earned real sats (500 -> 400) to pay the DVM (100 -> 200) on Tick #1!
      const t2 = await runStatelessSovereignTick({
        relayUrl: relay.url,
        runnerShareCredential: bobDep.bundle.runnerShareCredential,
        dvmPubkeyHex: dvm.dvmPubkeyHex,
        core
      })
      expect(t2.realBitcoinMoved).toBe(true)
      expect(await bobRail.syncAndGetBalanceSats()).toBe(400)
      expect(await dvmRail.syncAndGetBalanceSats()).toBe(200)
      expect(
        (await aliceRail.syncAndGetBalanceSats()) +
          (await bobRail.syncAndGetBalanceSats()) +
          (await dvmRail.syncAndGetBalanceSats())
      ).toBe(2_000)
    } finally {
      dvm.stop()
      dvmRelay.close()
      aliceDep.policySigner.stop()
      aliceDep.policySigner.currentRelay.close()
      bobDep.policySigner.stop()
      bobDep.policySigner.currentRelay.close()
      await relay.close()
    }
  }, 30_000)
})
