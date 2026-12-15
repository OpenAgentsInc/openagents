import { execFileSync, spawn, type ChildProcess } from "node:child_process"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import {
  BifrostNode,
  bytesToHex,
  computeNostrEventId,
  deploySovereignAgent,
  mintRelaySparkVaultRootLeaf,
  Nip90ComputeDvm,
  NostrRelayClient,
  rotateSovereignAgentKeyShares,
  runStatelessSovereignTick,
  SOV_KIND_SPARK_VAULT,
  SovereignCoreEngine,
  transferSparkLeafStateless
} from "../src/sovereign/index.ts"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(HERE, "..", "..", "..")

async function allocateFreePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.once("error", reject)
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address()
      const port = typeof addr === "object" && addr ? addr.port : 0
      srv.close(() => resolve(port))
    })
  })
}

async function waitForRelayReady(
  wsUrl: string,
  core: SovereignCoreEngine,
  timeoutMs: number
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const c = await NostrRelayClient.connect(wsUrl, core, 1_000)
      c.close()
      return
    } catch {
      await new Promise((r) => setTimeout(r, 100))
    }
  }
  throw new Error(`Timed out waiting for native Coax R1 relay at ${wsUrl}`)
}

describe("Sovereign Core C11 Parity + Live Coax R1 Relay DKG, Reshare & Spark Vault (#14724, #14727)", () => {
  const core = SovereignCoreEngine.loadSync()
  let tmpDir = ""
  let relayChild: ChildProcess | null = null
  let relayUrl = ""

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-sov-r1-e2e-"))
    const relayBin = path.join(tmpDir, "coax-r1-relay")
    execFileSync("bash", [path.join(REPO_ROOT, "protocols/nostr/relay/build.sh"), relayBin], {
      cwd: REPO_ROOT,
      stdio: "pipe",
      timeout: 90_000
    })

    const port = await allocateFreePort()
    relayUrl = `ws://127.0.0.1:${port}`
    const storePath = path.join(tmpDir, "relay-events.jsonl")
    relayChild = spawn(
      relayBin,
      [
        "--listen",
        "127.0.0.1",
        "--port",
        String(port),
        "--url",
        relayUrl,
        "--store",
        storePath,
        "--rate",
        "5000,5000,5000"
      ],
      { stdio: ["ignore", "pipe", "pipe"] }
    )
    await waitForRelayReady(relayUrl, core, 10_000)
  }, 120_000)

  afterAll(() => {
    if (relayChild) {
      relayChild.kill("SIGTERM")
      relayChild = null
    }
    if (tmpDir) {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it(
    "matches native C11 liboa_sovereign_core.a bit-for-bit across deal, FROST Taproot sign, ECDH, and Pedersen DKG",
    () => {
    const parityBin = path.join(REPO_ROOT, "packages/agent/build/sovereign-core-parity")
    if (!fs.existsSync(parityBin)) {
      execFileSync("bash", [path.join(REPO_ROOT, "scripts/build-sovereign-core.sh")], {
        cwd: REPO_ROOT,
        stdio: "pipe",
        timeout: 90_000
      })
    }
    const rawOut = execFileSync(parityBin, [], {
      encoding: "utf8",
      timeout: 15_000
    }).trim()
    const c11 = JSON.parse(rawOut) as {
      readonly abiVersion: number
      readonly taprootAddr: string
      readonly threshPk33Hex: string
      readonly taprootSig64Hex: string
      readonly convKey32Hex: string
      readonly dkgTaprootAddr: string
      readonly dkgShare0Hex: string
    }

    expect(c11.abiVersion).toBe(2)

    const secHex = "0000000000000000000000000000000000000000000000000000000000000003"
    const s1Hex = "0000000000000000000000000000000000000000000000000000000000000002"
    const s2Hex = "0000000000000000000000000000000000000000000000000000000000000007"
    const raHex = bytesToHex(Uint8Array.from({ length: 32 }, (_, i) => 0x10 + i))
    const rbHex = bytesToHex(Uint8Array.from({ length: 32 }, (_, i) => 0x40 + i))
    const msgHex = bytesToHex(Uint8Array.from({ length: 32 }, (_, i) => 0x80 + i))

    const dealt = core.dealThresholdKeyset({
      threshold: 2,
      totalSigners: 3,
      network: "mainnet",
      secretHex: secHex
    })
    expect(dealt.taprootAddress).toBe(c11.taprootAddr)
    expect(dealt.group.threshPk33Hex).toBe(c11.threshPk33Hex)

    const n0 = core.nonceGen({
      rand32Hex: raHex,
      secshare32Hex: dealt.shares[0]!.secshare32Hex,
      signerId: 0,
      pubshare33Hex: dealt.shares[0]!.pubshare33Hex,
      threshPk33Hex: dealt.group.threshPk33Hex,
      taprootTweaked: true,
      msg32Hex: msgHex
    })
    const n1 = core.nonceGen({
      rand32Hex: rbHex,
      secshare32Hex: dealt.shares[1]!.secshare32Hex,
      signerId: 1,
      pubshare33Hex: dealt.shares[1]!.pubshare33Hex,
      threshPk33Hex: dealt.group.threshPk33Hex,
      taprootTweaked: true,
      msg32Hex: msgHex
    })
    const agg = core.nonceAgg([n0.pubnonce66Hex, n1.pubnonce66Hex])
    const subPubs = [dealt.shares[0]!.pubshare33Hex, dealt.shares[1]!.pubshare33Hex]
    const ps0 = core.partialSign({
      secnonce64Hex: n0.secnonce64Hex,
      secshare32Hex: dealt.shares[0]!.secshare32Hex,
      signerId: 0,
      totalSigners: 3,
      threshold: 2,
      signerIds: [0, 1],
      signerPubshares33Hex: subPubs,
      threshPk33Hex: dealt.group.threshPk33Hex,
      aggnonce66Hex: agg,
      taprootTweaked: true,
      msg32Hex: msgHex
    })
    const ps1 = core.partialSign({
      secnonce64Hex: n1.secnonce64Hex,
      secshare32Hex: dealt.shares[1]!.secshare32Hex,
      signerId: 1,
      totalSigners: 3,
      threshold: 2,
      signerIds: [0, 1],
      signerPubshares33Hex: subPubs,
      threshPk33Hex: dealt.group.threshPk33Hex,
      aggnonce66Hex: agg,
      taprootTweaked: true,
      msg32Hex: msgHex
    })
    const sig64 = core.partialVerifyAndAgg({
      psigs32Hex: [ps0, ps1],
      pubnonces66Hex: [n0.pubnonce66Hex, n1.pubnonce66Hex],
      totalSigners: 3,
      threshold: 2,
      signerIds: [0, 1],
      signerPubshares33Hex: subPubs,
      threshPk33Hex: dealt.group.threshPk33Hex,
      taprootTweaked: true,
      msg32Hex: msgHex
    })
    expect(sig64).toBe(c11.taprootSig64Hex)

    const ecdh0 = core.ecdhPartial({
      secshare32Hex: dealt.shares[0]!.secshare32Hex,
      signerId: 0,
      signerIds: [0, 1],
      peerPubkeyX32Hex: dealt.agentPubkeyHex
    })
    const ecdh1 = core.ecdhPartial({
      secshare32Hex: dealt.shares[1]!.secshare32Hex,
      signerId: 1,
      signerIds: [0, 1],
      peerPubkeyX32Hex: dealt.agentPubkeyHex
    })
    expect(core.ecdhCombineConversationKey([ecdh0, ecdh1])).toBe(c11.convKey32Hex)

    // Pedersen DKG WASM vs C11 parity
    const r0 = core.dkgRound1({
      seed32Hex: secHex,
      index: 0,
      totalSigners: 3,
      threshold: 2,
      contextUtf8: "dkg-v01"
    })
    const r1 = core.dkgRound1({
      seed32Hex: s1Hex,
      index: 1,
      totalSigners: 3,
      threshold: 2,
      contextUtf8: "dkg-v01"
    })
    const r2 = core.dkgRound1({
      seed32Hex: s2Hex,
      index: 2,
      totalSigners: 3,
      threshold: 2,
      contextUtf8: "dkg-v01"
    })
    const fin0 = core.dkgFinish({
      receivedShares32Hex: [r0.shares32Hex[0]!, r1.shares32Hex[0]!, r2.shares32Hex[0]!],
      allCommitsHex: [r0.commitHex, r1.commitHex, r2.commitHex],
      totalSigners: 3,
      threshold: 2,
      network: "mainnet"
    })
    expect(fin0.taprootAddress).toBe(c11.dkgTaprootAddr)
    expect(fin0.secshare32Hex).toBe(c11.dkgShare0Hex)

    // @coax/nostr/event_sign.coax NIP-01 canonical serialization & Schnorr signature parity
    const ev = core.signNostrEventSingleKey(secHex, {
      created_at: 1_700_000_123,
      kind: 1,
      tags: [
        ["t", "sovereign\nquote\"check"],
        ["p", dealt.agentPubkeyHex]
      ],
      content: "hello\t\"coax\"\nnostr\\event_sign"
    })
      expect(ev.id).toBe(computeNostrEventId(ev).idHex)
      expect(core.verifyNostrEvent(ev)).toBe(true)
    },
    60_000
  )

  it("executes Bifrost /ping->/pong, /sign/result, and /ecdh/result over live compiled protocols/nostr/relay", async () => {
    const dealt = core.dealThresholdKeyset({
      threshold: 2,
      totalSigners: 3,
      network: "mainnet"
    })
    const relay0 = await NostrRelayClient.connect(relayUrl, core, {
      authSecretHex: dealt.shares[0]!.transportSecretHex
    })
    const relay1 = await NostrRelayClient.connect(relayUrl, core, {
      authSecretHex: dealt.shares[1]!.transportSecretHex
    })
    const node0 = new BifrostNode({ core, relay: relay0, group: dealt.group, share: dealt.shares[0]! })
    const node1 = new BifrostNode({ core, relay: relay1, group: dealt.group, share: dealt.shares[1]! })
    node0.start()
    node1.start()

    try {
      expect(await node0.pingPeer(1)).toBe(true)

      const msg32Hex = "ab".repeat(32)
      const signOut = await node0.thresholdSignDigest({
        msg32Hex,
        peerIndices: [1],
        taprootTweaked: true,
        broadcastResult: true
      })
      expect(core.verifySchnorr(msg32Hex, dealt.taprootPubkeyHex, signOut.sig64Hex)).toBe(true)

      const ck = await node0.thresholdDeriveConversationKey({
        peerPubkeyX32Hex: dealt.agentPubkeyHex,
        peerIndices: [1],
        purpose: "live_relay_test",
        broadcastResult: true
      })
      const ct = core.nip44EncryptWithConvKey(ck, "live-coax-r1-secret")
      expect(core.nip44DecryptWithConvKey(ck, ct)).toBe("live-coax-r1-secret")

      // Wait briefly for fire-and-forget /sign/result & /ecdh/result private 3188 events to arrive on node1
      const deadline = Date.now() + 3_000
      while (Date.now() < deadline && !node1.getReceivedSignResult(signOut.sessionId)) {
        await new Promise((r) => setTimeout(r, 30))
      }
      expect(node1.getReceivedSignResult(signOut.sessionId)).toBe(signOut.sig64Hex)
    } finally {
      node0.stop()
      node1.stop()
      relay0.close()
      relay1.close()
    }
  })

  it("runs 3-party dealerless Pedersen DKG, NIP-VAULT 2-of-3 FROST Spark leaf transfers, and proactive share resharing over live protocols/nostr/relay", async () => {
    const dvmRelay = await NostrRelayClient.connect(relayUrl, core)
    const dvm = new Nip90ComputeDvm({
      core,
      relay: dvmRelay,
      priceSats: 200,
      backend: {
        modelId: "coax-r1-test-dvm",
        generate: async (prompt) =>
          `R1-DVM-OK (${prompt.includes("Tick: #2") ? "post-reshare-tick2" : "dkg-tick1"})`
      }
    })
    dvm.start()

    const nowSec = Math.floor(Date.now() / 1000)
    const deployed = await deploySovereignAgent({
      relayUrl,
      name: "DealerlessSovereign01",
      about: "3-party Pedersen DKG + FROST Spark Vault + Proactive Reshare over Coax R1",
      goals: ["Operate with zero dealer, zero disk, and rotatable FROSTR shares"],
      network: "mainnet",
      initialBalanceSats: 5_000,
      usePedersenDkg: true,
      policy: {
        allowanceSats: 4_000,
        perOperationCapSats: 600,
        feeCeilingSats: 50,
        reserveFloorSats: 500,
        warnAtBps: 5000,
        conserveAtBps: 8500,
        startsAtSec: nowSec - 60,
        expiresAtSec: nowSec + 86_400
      },
      core
    })

    try {
      expect(deployed.bundle.keyGenerationMode).toBe("pedersen_dkg")
      expect(deployed.bundle.taprootAddress.startsWith("bc1p")).toBe(true)

      // 1. Tick #1 with DKG-generated Share 1
      const tick1 = await runStatelessSovereignTick({
        relayUrl,
        runnerShareCredential: deployed.bundle.runnerShareCredential,
        dvmPubkeyHex: dvm.dvmPubkeyHex,
        feeSats: 10,
        core
      })
      expect(tick1.tickNumber).toBe(1)
      expect(tick1.remainingBalanceSats).toBe(4_790)
      expect(tick1.dvmResponseText).toContain("dkg-tick1")

      // 2. Mint NIP-VAULT Spark root leaf (kind: 38005) & execute stateless 2-of-3 FROST Spark leaf transfer
      const minted = await mintRelaySparkVaultRootLeaf({
        relayUrl,
        runnerShareCredential: deployed.bundle.runnerShareCredential,
        core
      })
      expect(minted.vaultState.leaves[0]!.valueSats).toBe(4_790)

      const recipientAddr = core.dealThresholdKeyset({
        threshold: 2,
        totalSigners: 2,
        network: "mainnet"
      }).taprootAddress
      const xfer1 = await transferSparkLeafStateless({
        relayUrl,
        runnerShareCredential: deployed.bundle.runnerShareCredential,
        recipientAddress: recipientAddr,
        amountSats: 300,
        feeSats: 0,
        core
      })
      expect(
        core.verifySchnorr(
          xfer1.transferPackage.transferSighashHex,
          deployed.bundle.taprootPubkeyHex,
          xfer1.transferPackage.transferLeafSig64Hex
        )
      ).toBe(true)
      expect(
        core.verifySchnorr(
          xfer1.transferPackage.refundSighashHex,
          deployed.bundle.taprootPubkeyHex,
          xfer1.transferPackage.refundBranchSig64Hex
        )
      ).toBe(true)
      expect(xfer1.updatedVaultState.revision).toBe(2)
      expect(xfer1.transferPackage.changeLeaf?.valueSats).toBe(4_490)

      // Confirm relay stores encrypted ciphertext for kind:38005 (zero plaintext leakage)
      const vaultEvents = await dvmRelay.queryEvents([
        { authors: [deployed.bundle.agentPubkeyHex], kinds: [SOV_KIND_SPARK_VAULT] }
      ])
      expect(vaultEvents.length).toBeGreaterThanOrEqual(1)
      expect(vaultEvents[0]!.content).not.toContain("openagents.spark-vault-state.v1")

      // 3. Proactive Share Resharing (Share 2 Policy + Share 3 Guardian issue fresh 2-of-3 shares)
      const rotated = await rotateSovereignAgentKeyShares({
        relayUrl,
        policySigner: deployed.policySigner,
        coSignerShareCredential: deployed.bundle.guardianShareCredential,
        core
      })
      expect(rotated.agentPubkeyHex).toBe(deployed.bundle.agentPubkeyHex)
      expect(rotated.taprootAddress).toBe(deployed.bundle.taprootAddress)
      expect(rotated.runnerShareCredential).not.toBe(deployed.bundle.runnerShareCredential)

      // Old Share 1 is mathematically & transport-level invalidated!
      await expect(
        runStatelessSovereignTick({
          relayUrl,
          runnerShareCredential: deployed.bundle.runnerShareCredential,
          dvmPubkeyHex: dvm.dvmPubkeyHex,
          timeoutMs: 2_500,
          core
        })
      ).rejects.toThrow()

      // Reshared Share 1' seamlessly decrypts prior AgentState AND SparkVaultState without moving BTC!
      const tick2 = await runStatelessSovereignTick({
        relayUrl,
        runnerShareCredential: rotated.runnerShareCredential,
        dvmPubkeyHex: dvm.dvmPubkeyHex,
        feeSats: 10,
        core
      })
      expect(tick2.tickNumber).toBe(2)
      expect(tick2.remainingBalanceSats).toBe(4_280)
      expect(tick2.dvmResponseText).toContain("post-reshare-tick2")
    } finally {
      dvm.stop()
      dvmRelay.close()
      deployed.policySigner.stop()
      deployed.policySigner.currentRelay.close()
    }
  }, 60_000)
})
