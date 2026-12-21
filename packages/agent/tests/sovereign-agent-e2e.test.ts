import { describe, expect, it } from "vitest"
import {
  BifrostNode,
  decodeGroupCredential,
  decodeNpub,
  decodeShareCredential,
  deploySovereignAgent,
  guardianRevokeRunnerAndSweep,
  Nip90ComputeDvm,
  NostrRelayClient,
  runStatelessSovereignTick,
  SOV_KIND_STATE,
  SovereignCoreEngine,
  startEmbeddedNostrRelay,
  type SovereignAgentStatePayload
} from "../src/sovereign/index.ts"

describe("Sovereign Agent FROSTR + Bifrost + Treasury + Paid NIP-90 Compute E2E", () => {
  const core = SovereignCoreEngine.loadSync()

  it("round-trips bfgroup1/bfshare1/npub credentials and matches single-key NIP-44 via threshold ECDH", () => {
    const dealt = core.dealThresholdKeyset({
      threshold: 2,
      totalSigners: 3,
      network: "mainnet",
      secretHex: "0000000000000000000000000000000000000000000000000000000000000002"
    })
    expect(dealt.groupCredential.startsWith("bfgroup1")).toBe(true)
    expect(dealt.shareCredentials).toHaveLength(3)
    expect(dealt.shareCredentials[0]!.startsWith("bfshare1")).toBe(true)
    expect(dealt.taprootAddress.startsWith("bc1p")).toBe(true)
    expect(decodeNpub(dealt.npub)).toBe(dealt.agentPubkeyHex)

    const decodedGroup = decodeGroupCredential(dealt.groupCredential)
    expect(decodedGroup).toEqual(dealt.group)
    const decodedShare0 = decodeShareCredential(dealt.shareCredentials[0]!)
    expect(decodedShare0).toEqual(dealt.shares[0])

    // Corrupting checksum fails closed
    const bad =
      dealt.shareCredentials[0]!.slice(0, -1) +
      (dealt.shareCredentials[0]!.endsWith("q") ? "p" : "q")
    expect(() => decodeShareCredential(bad)).toThrow(/checksum/i)

    // Threshold 2-of-3 ECDH ({0, 2}) equals single-key NIP-44 conversation key bit-for-bit
    const p0 = core.ecdhPartial({
      secshare32Hex: dealt.shares[0]!.secshare32Hex,
      signerId: 0,
      signerIds: [0, 2],
      peerPubkeyX32Hex: dealt.agentPubkeyHex
    })
    const p2 = core.ecdhPartial({
      secshare32Hex: dealt.shares[2]!.secshare32Hex,
      signerId: 2,
      signerIds: [0, 2],
      peerPubkeyX32Hex: dealt.agentPubkeyHex
    })
    const threshCk = core.ecdhCombineConversationKey([p0, p2])
    const singleCk = core.singleConversationKey(
      "0000000000000000000000000000000000000000000000000000000000000002",
      dealt.agentPubkeyHex
    )
    expect(threshCk).toBe(singleCk)
  })

  it("deploys onto a relay, runs 2 stateless ticks paying NIP-90 compute from sovereign Bitcoin, blocks over-cap & forged spends, and sweeps via Guardian", async () => {
    const relay = await startEmbeddedNostrRelay({ core })
    const dvmRelay = await NostrRelayClient.connect(relay.url, core)
    let promptCalls = 0
    const dvm = new Nip90ComputeDvm({
      core,
      relay: dvmRelay,
      priceSats: 250,
      backend: {
        modelId: "verified-test-dvm",
        generate: async (prompt) => {
          promptCalls += 1
          return `Tick#${promptCalls} verified inference (${prompt.includes("Tick: #2") ? "resumed-from-relay" : "cold-boot"})`
        }
      }
    })
    dvm.start()

    const nowSec = Math.floor(Date.now() / 1000)
    const { bundle, policySigner, policyRelay } = await deploySovereignAgent({
      relayUrl: relay.url,
      name: "SovereignUnit01",
      about: "Relay-native FROSTR test agent",
      goals: ["Verify zero-disk threshold autonomy"],
      network: "mainnet",
      initialBalanceSats: 2_000,
      policy: {
        allowanceSats: 1_500,
        perOperationCapSats: 400,
        feeCeilingSats: 25,
        reserveFloorSats: 500,
        warnAtBps: 5000,
        conserveAtBps: 8500,
        startsAtSec: nowSec - 60,
        expiresAtSec: nowSec + 86_400
      },
      core
    })

    try {
      // Stateless Tick #1 (given ONLY relayUrl + runnerShareCredential)
      const t1 = await runStatelessSovereignTick({
        relayUrl: relay.url,
        runnerShareCredential: bundle.runnerShareCredential,
        feeSats: 10,
        core
      })
      expect(t1.tickNumber).toBe(1)
      expect(t1.spentSats).toBe(250)
      expect(t1.feeSats).toBe(10)
      expect(t1.remainingBalanceSats).toBe(1_740)
      expect(t1.dvmResponseText).toContain("cold-boot")
      expect(
        core.verifySchnorr(t1.taprootSpendSighashHex, bundle.taprootPubkeyHex, t1.taprootSig64Hex)
      ).toBe(true)

      // Stateless Tick #2 (resumes encrypted kind:38001 state from relay!)
      const t2 = await runStatelessSovereignTick({
        relayUrl: relay.url,
        runnerShareCredential: bundle.runnerShareCredential,
        feeSats: 10,
        core
      })
      expect(t2.tickNumber).toBe(2)
      expect(t2.remainingBalanceSats).toBe(1_480)
      expect(t2.dvmResponseText).toContain("resumed-from-relay")

      // Rogue runner attempting raw Taproot digest disguised without valid spend context is refused by Share 2!
      const rogueShare = decodeShareCredential(bundle.runnerShareCredential)
      const rogueRelay = await NostrRelayClient.connect(relay.url, core, {
        authSecretHex: rogueShare.transportSecretHex
      })
      const rogueNode = new BifrostNode({
        core,
        relay: rogueRelay,
        group: bundle.groupCredential,
        share: bundle.runnerShareCredential
      })
      rogueNode.start()
      await expect(
        rogueNode.thresholdSignDigest({
          msg32Hex: "11".repeat(32),
          peerIndices: [1],
          taprootTweaked: true,
          context: {
            kind: "taproot_spend",
            spendRequest: {
              purchaseId: "rogue-overcap",
              destination: "bc1pattacker",
              amountSats: 900,
              feeSats: 10,
              reason: "drain"
            }
          }
        })
      ).rejects.toThrow(/spend_sighash_mismatch|treasury_refused/i)

      // Expensive DVM above perOperationCapSats (400 sats) is refused by #authority treasury!
      const expensiveDvm = new Nip90ComputeDvm({
        core,
        relay: dvmRelay,
        priceSats: 500,
        backend: {
          modelId: "expensive-dvm",
          generate: async () => "should never execute"
        }
      })
      expensiveDvm.start()
      await expect(
        runStatelessSovereignTick({
          relayUrl: relay.url,
          runnerShareCredential: bundle.runnerShareCredential,
          maxBidSats: 600,
          dvmPubkeyHex: expensiveDvm.dvmPubkeyHex,
          feeSats: 10,
          core
        })
      ).rejects.toThrow(/treasury_refused/i)
      expensiveDvm.stop()

      // Relay state is genuinely encrypted ciphertext (never plaintext JSON on the relay)
      const storedStates = relay.storedEvents().filter((e) => e.kind === SOV_KIND_STATE)
      expect(storedStates).toHaveLength(1)
      expect(storedStates[0]!.content).not.toContain("Verify zero-disk")
      const decryptedJson = await rogueNode.thresholdDecryptNip44({
        peerPubkeyX32Hex: bundle.agentPubkeyHex,
        payload: storedStates[0]!.content,
        peerIndices: [1],
        purpose: "agent_state"
      })
      const stateDoc = JSON.parse(decryptedJson) as SovereignAgentStatePayload
      expect(stateDoc.tickCount).toBe(2)
      expect(stateDoc.memory).toHaveLength(2)

      // RSI holdout isolation: Share 1 runner requesting purpose="rsi_holdout" is refused by Share 2!
      await expect(
        rogueNode.thresholdDeriveConversationKey({
          peerPubkeyX32Hex: bundle.agentPubkeyHex,
          peerIndices: [1],
          purpose: "rsi_holdout"
        })
      ).rejects.toThrow(/holdout_forbidden/i)

      rogueNode.stop()
      rogueRelay.close()

      // Guardian revokes Share 1 and sweeps remaining 1,480 sats with Share 3 + Share 2!
      const sweepDest = core.dealThresholdKeyset({
        threshold: 2,
        totalSigners: 2,
        network: "mainnet"
      }).taprootAddress
      const sweep = await guardianRevokeRunnerAndSweep({
        relayUrl: relay.url,
        policySigner,
        guardianShareCredential: bundle.guardianShareCredential,
        sweepToAddress: sweepDest,
        feeSats: 10,
        core
      })
      expect(sweep.sweptSats).toBe(1_470)
      expect(policySigner.getStatement().balanceSats).toBe(0)

      // Revoked Share 1 runner is now completely locked out!
      await expect(
        runStatelessSovereignTick({
          relayUrl: relay.url,
          runnerShareCredential: bundle.runnerShareCredential,
          core
        })
      ).rejects.toThrow(/share_revoked/i)
    } finally {
      dvm.stop()
      dvmRelay.close()
      policySigner.stop()
      policyRelay.close()
      await relay.close()
    }
  }, 30_000)
})
