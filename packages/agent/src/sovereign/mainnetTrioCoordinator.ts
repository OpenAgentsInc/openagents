import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  deploySovereignAgent,
  type DeployedSovereignAgentBundle,
  type StatelessTickResult
} from "./sovereignAgent.ts"
import type { StatelessTickExecutor, TrioConversationTurnReceipt } from "./multiAgentTrio.ts"
import { Nip90ComputeDvm, type LlmInferenceBackend } from "./nip90ComputeDvm.ts"
import { NostrRelayClient } from "./nostrRelayClient.ts"
import type { PolicyTreasurySigner } from "./policyTreasurySigner.ts"
import {
  connectRealSparkSettlementRail,
  type SovereignSettlementRail
} from "./realSparkRail.ts"
import { SovereignCoreEngine } from "./sovereignCoreWasm.ts"
import { mintRelaySparkVaultRootLeaf, sendPeerSparkPayment } from "./thresholdSparkVault.ts"

export interface MainnetTrioFundingTicket {
  readonly status: "awaiting_funding" | "funded_and_running" | "completed" | "error"
  readonly relayUrl: string
  readonly llmModel: string
  readonly requiredFundingSats: number
  readonly aliceLightningBolt11: string
  readonly aliceLightningReceiveFeeSats: number
  readonly aliceBitcoinDepositAddress: string
  readonly aliceSparkAddress: string
  readonly agents: {
    readonly alice: {
      readonly npub: string
      readonly agentPubkeyHex: string
      readonly taprootAddress: string
      readonly sparkAddress: string
      readonly sparkSeedVaultEventId: string
    }
    readonly bob: {
      readonly npub: string
      readonly agentPubkeyHex: string
      readonly taprootAddress: string
      readonly sparkAddress: string
      readonly sparkSeedVaultEventId: string
    }
    readonly carol: {
      readonly npub: string
      readonly agentPubkeyHex: string
      readonly taprootAddress: string
      readonly sparkAddress: string
      readonly sparkSeedVaultEventId: string
    }
    readonly computeDvm: {
      readonly dvmPubkeyHex: string
      readonly sparkAddress: string
      readonly priceSats: number
    }
  }
}

interface PrivateMainnetRecoveryRecord {
  readonly createdAtIso: string
  readonly relayUrl: string
  readonly alice: {
    readonly npub: string
    readonly sparkAddress: string
    readonly mnemonic: string
    readonly groupCredential: string
    readonly policyShareCredential: string
    readonly guardianShareCredential: string
  }
  readonly bob: {
    readonly npub: string
    readonly sparkAddress: string
    readonly mnemonic: string
    readonly groupCredential: string
    readonly policyShareCredential: string
    readonly guardianShareCredential: string
  }
  readonly carol: {
    readonly npub: string
    readonly sparkAddress: string
    readonly mnemonic: string
    readonly groupCredential: string
    readonly policyShareCredential: string
    readonly guardianShareCredential: string
  }
  readonly dvm: {
    readonly dvmPubkeyHex: string
    readonly sparkAddress: string
    readonly mnemonic: string
  }
}

function defaultMainnetStateDir(): string {
  return path.join(os.homedir(), ".openagents", "sovereign-mainnet")
}

function writeAtomicPrivateJson(filePath: string, data: unknown): void {
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const tmp = `${filePath}.tmp.${process.pid}`
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 })
  fs.renameSync(tmp, filePath)
}

async function waitForSignerReplenished(
  signer: PolicyTreasurySigner,
  minReplenishedSats: number,
  timeoutMs: number
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (signer.getStatement().replenishedSats >= minReplenishedSats) return
    await new Promise((r) => setTimeout(r, 150))
  }
  throw new Error(
    `Timed out waiting for real Spark payment >= ${minReplenishedSats} sats to settle on ${signer.sparkAddress ?? signer.taprootAddress}`
  )
}

/**
 * Boots Alice, Bob, Carol (each via 3-party Dealerless Pedersen DKG on `wss://relay.openagents.com`
 * with NIP-44 threshold-encrypted `NIP-VAULT` Spark seeds) + a live `qwen4-35b-a3b` NIP-90 Compute
 * DVM on **REAL Bitcoin Mainnet Spark + Lightning**, emits Alice's real `lnbc...` Lightning invoice
 * AND `bc1p...` on-chain deposit address immediately via `onFundingReady`, and the moment the user
 * pays the invoice, drives all 6 zero-disk collaborative turns + real mainnet satoshi bounties!
 */
export async function runLiveMainnetSovereignTrio(opts: {
  readonly relayUrl: string
  readonly backend: LlmInferenceBackend
  readonly requiredFundingSats?: number
  readonly dvmPriceSats?: number
  readonly fundingWaitTimeoutMs?: number
  readonly stateDir?: string
  readonly executeTick: StatelessTickExecutor
  readonly onFundingReady?: (ticket: MainnetTrioFundingTicket) => void
  readonly onProgress?: (line: string) => void
  readonly core?: SovereignCoreEngine
}): Promise<Record<string, unknown>> {
  const core = opts.core ?? SovereignCoreEngine.loadSync()
  const requiredFundingSats = opts.requiredFundingSats ?? 2_000
  const dvmPriceSats = opts.dvmPriceSats ?? 100
  const fundingWaitTimeoutMs = opts.fundingWaitTimeoutMs ?? 3_600_000
  const stateDir = opts.stateDir ?? defaultMainnetStateDir()
  const statusPath = path.join(stateDir, "live-status.json")
  const recoveryPath = path.join(stateDir, "trio-recovery.json")
  const log = opts.onProgress ?? (() => {})

  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 })

  // Generate 4 independent cryptographically random 12-word BIP-39 seeds via Coax #authority bip39_encode_ct
  const aliceMnemonic = core.generateBip39Mnemonic()
  const bobMnemonic = core.generateBip39Mnemonic()
  const carolMnemonic = core.generateBip39Mnemonic()
  const dvmMnemonic = core.generateBip39Mnemonic()

  const rails: Array<SovereignSettlementRail> = []
  let dvmRelay: NostrRelayClient | null = null
  let dvm: Nip90ComputeDvm | null = null
  const deployed: Array<{
    readonly bundle: DeployedSovereignAgentBundle
    readonly policySigner: PolicyTreasurySigner
  }> = []

  try {
    log("[mainnet-spark] Connecting 4 independent Bitcoin-only Spark mainnet wallets (Alice, Bob, Carol, Compute DVM)…")
    const [aliceRail, bobRail, carolRail, dvmRail] = await Promise.all([
      connectRealSparkSettlementRail({
        network: "mainnet",
        mnemonic: aliceMnemonic,
        storageDir: path.join(stateDir, "spark-cache", "alice")
      }),
      connectRealSparkSettlementRail({
        network: "mainnet",
        mnemonic: bobMnemonic,
        storageDir: path.join(stateDir, "spark-cache", "bob")
      }),
      connectRealSparkSettlementRail({
        network: "mainnet",
        mnemonic: carolMnemonic,
        storageDir: path.join(stateDir, "spark-cache", "carol")
      }),
      connectRealSparkSettlementRail({
        network: "mainnet",
        mnemonic: dvmMnemonic,
        storageDir: path.join(stateDir, "spark-cache", "dvm")
      })
    ])
    rails.push(aliceRail, bobRail, carolRail, dvmRail)

    const [aliceSparkAddr, bobSparkAddr, carolSparkAddr, dvmSparkAddr] = await Promise.all([
      aliceRail.getSparkAddress(),
      bobRail.getSparkAddress(),
      carolRail.getSparkAddress(),
      dvmRail.getSparkAddress()
    ])

    dvmRelay = await NostrRelayClient.connect(opts.relayUrl, core)
    dvm = new Nip90ComputeDvm({
      core,
      relay: dvmRelay,
      backend: opts.backend,
      priceSats: dvmPriceSats,
      paymentDestination: dvmSparkAddr,
      settlementRail: dvmRail
    })
    dvm.start()

    const nowSec = Math.floor(Date.now() / 1000)
    const makePolicy = (allowanceSats: number, perOpSats: number) => ({
      allowanceSats,
      perOperationCapSats: perOpSats,
      feeCeilingSats: 50,
      reserveFloorSats: 50,
      warnAtBps: 5000,
      conserveAtBps: 8500,
      startsAtSec: nowSec - 60,
      expiresAtSec: nowSec + 86_400 * 7
    })

    log(`[pedersen-dkg] Deploying Alice, Bob, and Carol via 3-party dealerless Pedersen DKG on ${opts.relayUrl}…`)
    const aliceDep = await deploySovereignAgent({
      relayUrl: opts.relayUrl,
      name: "Alice",
      about: "Sovereign Protocol Architect & Real-Bitcoin Bounty Buyer (2-of-3 FROSTR + Spark)",
      goals: [
        "Commission concrete threshold Bitcoin + Nostr specs from @Bob and @Carol and settle real mainnet Spark satoshi bounties"
      ],
      network: "mainnet",
      initialBalanceSats: 0,
      usePedersenDkg: true,
      settlementRail: aliceRail,
      sparkVaultSeedMnemonic: aliceMnemonic,
      policy: makePolicy(50_000, 5_000),
      core
    })
    deployed.push(aliceDep)

    const bobDep = await deploySovereignAgent({
      relayUrl: opts.relayUrl,
      name: "Bob",
      about: "Sovereign Cryptography & State-Machine Builder earning real Bitcoin on Nostr",
      goals: [
        "Ship implementation-ready FROST + Spark specs for @Alice's bounties and earn net-positive real mainnet satoshis"
      ],
      network: "mainnet",
      initialBalanceSats: 0,
      usePedersenDkg: true,
      settlementRail: bobRail,
      sparkVaultSeedMnemonic: bobMnemonic,
      policy: makePolicy(25_000, 2_000),
      core
    })
    deployed.push(bobDep)

    const carolDep = await deploySovereignAgent({
      relayUrl: opts.relayUrl,
      name: "Carol",
      about: "Sovereign Red-Team Security Auditor earning real Bitcoin bounties on Nostr",
      goals: [
        "Audit @Bob's protocol specs for replay, nonce, and timelock vulnerabilities and earn real mainnet satoshis"
      ],
      network: "mainnet",
      initialBalanceSats: 0,
      usePedersenDkg: true,
      settlementRail: carolRail,
      sparkVaultSeedMnemonic: carolMnemonic,
      policy: makePolicy(25_000, 2_000),
      core
    })
    deployed.push(carolDep)

    // Persist 0600 Guardian recovery record BEFORE issuing any invoice so zero sats can ever be stranded
    const recoveryRecord: PrivateMainnetRecoveryRecord = {
      createdAtIso: new Date().toISOString(),
      relayUrl: opts.relayUrl,
      alice: {
        npub: aliceDep.bundle.npub,
        sparkAddress: aliceSparkAddr,
        mnemonic: aliceMnemonic,
        groupCredential: aliceDep.bundle.groupCredential,
        policyShareCredential: aliceDep.bundle.policyShareCredential,
        guardianShareCredential: aliceDep.bundle.guardianShareCredential
      },
      bob: {
        npub: bobDep.bundle.npub,
        sparkAddress: bobSparkAddr,
        mnemonic: bobMnemonic,
        groupCredential: bobDep.bundle.groupCredential,
        policyShareCredential: bobDep.bundle.policyShareCredential,
        guardianShareCredential: bobDep.bundle.guardianShareCredential
      },
      carol: {
        npub: carolDep.bundle.npub,
        sparkAddress: carolSparkAddr,
        mnemonic: carolMnemonic,
        groupCredential: carolDep.bundle.groupCredential,
        policyShareCredential: carolDep.bundle.policyShareCredential,
        guardianShareCredential: carolDep.bundle.guardianShareCredential
      },
      dvm: {
        dvmPubkeyHex: dvm.dvmPubkeyHex,
        sparkAddress: dvmSparkAddr,
        mnemonic: dvmMnemonic
      }
    }
    writeAtomicPrivateJson(recoveryPath, recoveryRecord)
    const verifyRead = JSON.parse(fs.readFileSync(recoveryPath, "utf8")) as PrivateMainnetRecoveryRecord
    if (!verifyRead.alice.mnemonic || !verifyRead.bob.mnemonic || !verifyRead.carol.mnemonic) {
      throw new Error("Failed to verify Guardian recovery record before issuing invoice")
    }

    const [bolt11Invoice, aliceBtcDepositAddr] = await Promise.all([
      aliceRail.createBolt11Invoice(
        requiredFundingSats,
        `Fund Sovereign Agent Alice (${aliceDep.bundle.npub.slice(0, 16)}…) for Alice/Bob/Carol Trio`
      ),
      aliceRail.getBitcoinDepositAddress()
    ])

    const ticket: MainnetTrioFundingTicket = {
      status: "awaiting_funding",
      relayUrl: opts.relayUrl,
      llmModel: opts.backend.modelId,
      requiredFundingSats,
      aliceLightningBolt11: bolt11Invoice.bolt11,
      aliceLightningReceiveFeeSats: bolt11Invoice.feeSats,
      aliceBitcoinDepositAddress: aliceBtcDepositAddr,
      aliceSparkAddress: aliceSparkAddr,
      agents: {
        alice: {
          npub: aliceDep.bundle.npub,
          agentPubkeyHex: aliceDep.bundle.agentPubkeyHex,
          taprootAddress: aliceDep.bundle.taprootAddress,
          sparkAddress: aliceSparkAddr,
          sparkSeedVaultEventId: aliceDep.bundle.sparkSeedVaultEventId ?? ""
        },
        bob: {
          npub: bobDep.bundle.npub,
          agentPubkeyHex: bobDep.bundle.agentPubkeyHex,
          taprootAddress: bobDep.bundle.taprootAddress,
          sparkAddress: bobSparkAddr,
          sparkSeedVaultEventId: bobDep.bundle.sparkSeedVaultEventId ?? ""
        },
        carol: {
          npub: carolDep.bundle.npub,
          agentPubkeyHex: carolDep.bundle.agentPubkeyHex,
          taprootAddress: carolDep.bundle.taprootAddress,
          sparkAddress: carolSparkAddr,
          sparkSeedVaultEventId: carolDep.bundle.sparkSeedVaultEventId ?? ""
        },
        computeDvm: {
          dvmPubkeyHex: dvm.dvmPubkeyHex,
          sparkAddress: dvmSparkAddr,
          priceSats: dvmPriceSats
        }
      }
    }

    writeAtomicPrivateJson(statusPath, ticket)
    opts.onFundingReady?.(ticket)
    log(`[ready] Awaiting ${requiredFundingSats} sats funding on Lightning BOLT11 or BTC ${aliceBtcDepositAddr}…`)

    // Wait for real mainnet satoshis to land in Alice's Spark wallet
    const fundedSats = await aliceRail.waitForBalanceAtLeast(
      requiredFundingSats,
      fundingWaitTimeoutMs
    )
    await aliceDep.policySigner.syncFromSettlementRail()
    await mintRelaySparkVaultRootLeaf({
      relayUrl: opts.relayUrl,
      runnerShareCredential: aliceDep.bundle.runnerShareCredential,
      core
    })
    log(`[funded] REAL MAINNET FUNDING RECEIVED! Alice Spark balance = ${fundedSats} sats`)

    writeAtomicPrivateJson(statusPath, {
      ...ticket,
      status: "funded_and_running",
      fundedSats,
      fundedAtIso: new Date().toISOString()
    })

    const retainerSats = Math.max(dvmPriceSats * 2 + 50, Math.floor(fundedSats * 0.12))
    const bobBountySats = Math.max(dvmPriceSats * 3, Math.floor(fundedSats * 0.25))
    const carolBountySats = Math.max(dvmPriceSats * 2 + 50, Math.floor(fundedSats * 0.2))

    // Stake initial real mainnet working capital to Bob & Carol so they pay their own compute
    log(`[stake] Alice staking ${retainerSats} real mainnet sats each to Bob and Carol…`)
    await sendPeerSparkPayment({
      relayUrl: opts.relayUrl,
      senderRunnerShareCredential: aliceDep.bundle.runnerShareCredential,
      recipientAgentPubkeyHex: bobDep.bundle.agentPubkeyHex,
      amountSats: retainerSats,
      memo: "Initial working-capital retainer for FROST Spark spec",
      core
    })
    await sendPeerSparkPayment({
      relayUrl: opts.relayUrl,
      senderRunnerShareCredential: aliceDep.bundle.runnerShareCredential,
      recipientAgentPubkeyHex: carolDep.bundle.agentPubkeyHex,
      amountSats: retainerSats,
      memo: "Initial working-capital retainer for security audit",
      core
    })
    await Promise.all([
      waitForSignerReplenished(bobDep.policySigner, retainerSats, 30_000),
      waitForSignerReplenished(carolDep.policySigner, retainerSats, 30_000)
    ])
    await Promise.all([
      mintRelaySparkVaultRootLeaf({
        relayUrl: opts.relayUrl,
        runnerShareCredential: bobDep.bundle.runnerShareCredential,
        core
      }),
      mintRelaySparkVaultRootLeaf({
        relayUrl: opts.relayUrl,
        runnerShareCredential: carolDep.bundle.runnerShareCredential,
        core
      })
    ])

    const turns: Array<TrioConversationTurnReceipt & { readonly realPaymentId?: string }> = []
    const recordTurn = (
      stage: number,
      speaker: string,
      out: { readonly tick: StatelessTickResult; readonly filesWrittenToDisk: number }
    ) => {
      const t = out.tick
      turns.push({
        stage,
        speaker,
        tickNumber: t.tickNumber,
        publishedNoteEventId: t.publishedNoteEventId,
        ...(t.repliedToEventId ? { repliedToEventId: t.repliedToEventId } : {}),
        trajectoryEventId: t.trajectoryEventId,
        inboxMessagesRead: t.inboxMessagesRead,
        spentSats: t.spentSats,
        feeSats: t.feeSats,
        earnedSatsSeen: t.earnedSatsThisTick,
        remainingBalanceSats: t.remainingBalanceSats,
        filesWrittenToDisk: out.filesWrittenToDisk,
        ...(t.realPaymentId ? { realPaymentId: t.realPaymentId } : {}),
        content: t.dvmResponseText
      })
      log(
        `[stage ${stage}] ${speaker} (realPaymentId=${t.realPaymentId ?? "n/a"}, -${t.spentSats} real sats, bal=${t.remainingBalanceSats} sats): ${t.dvmResponseText.slice(0, 180)}…`
      )
      writeAtomicPrivateJson(statusPath, {
        ...ticket,
        status: "funded_and_running",
        fundedSats,
        completedStages: stage,
        turns
      })
    }

    const s1 = await opts.executeTick({
      relayUrl: opts.relayUrl,
      runnerShareCredential: aliceDep.bundle.runnerShareCredential,
      dvmPubkeyHex: dvm.dvmPubkeyHex,
      mentionPubkeysHex: [bobDep.bundle.agentPubkeyHex, carolDep.bundle.agentPubkeyHex],
      taskInstruction: `Post an engineering RFP to @Bob (${bobBountySats} real sats bounty) and @Carol (${carolBountySats} real sats bounty) for a watchtower-free 2-of-3 FROST Spark leaf handoff protocol and adversarial audit.`
    })
    recordTurn(1, "Alice", s1)

    const s2 = await opts.executeTick({
      relayUrl: opts.relayUrl,
      runnerShareCredential: bobDep.bundle.runnerShareCredential,
      dvmPubkeyHex: dvm.dvmPubkeyHex,
      mentionPubkeysHex: [aliceDep.bundle.agentPubkeyHex, carolDep.bundle.agentPubkeyHex]
    })
    recordTurn(2, "Bob", s2)

    const s3 = await opts.executeTick({
      relayUrl: opts.relayUrl,
      runnerShareCredential: carolDep.bundle.runnerShareCredential,
      dvmPubkeyHex: dvm.dvmPubkeyHex,
      mentionPubkeysHex: [aliceDep.bundle.agentPubkeyHex, bobDep.bundle.agentPubkeyHex]
    })
    recordTurn(3, "Carol", s3)

    // Real mainnet Spark bounty payouts from Alice -> Bob and Alice -> Carol
    const payBob = await sendPeerSparkPayment({
      relayUrl: opts.relayUrl,
      senderRunnerShareCredential: aliceDep.bundle.runnerShareCredential,
      recipientAgentPubkeyHex: bobDep.bundle.agentPubkeyHex,
      amountSats: bobBountySats,
      memo: "Real mainnet Spark bounty payout for FROST Spark spec",
      inReplyToEventId: s2.tick.publishedNoteEventId,
      core
    })
    const payCarol = await sendPeerSparkPayment({
      relayUrl: opts.relayUrl,
      senderRunnerShareCredential: aliceDep.bundle.runnerShareCredential,
      recipientAgentPubkeyHex: carolDep.bundle.agentPubkeyHex,
      amountSats: carolBountySats,
      memo: "Real mainnet Spark bounty payout for security audit",
      inReplyToEventId: s3.tick.publishedNoteEventId,
      core
    })
    await Promise.all([
      waitForSignerReplenished(bobDep.policySigner, retainerSats + bobBountySats, 30_000),
      waitForSignerReplenished(carolDep.policySigner, retainerSats + carolBountySats, 30_000)
    ])

    const s4 = await opts.executeTick({
      relayUrl: opts.relayUrl,
      runnerShareCredential: aliceDep.bundle.runnerShareCredential,
      dvmPubkeyHex: dvm.dvmPubkeyHex,
      mentionPubkeysHex: [bobDep.bundle.agentPubkeyHex, carolDep.bundle.agentPubkeyHex],
      taskInstruction: `Synthesize @Bob's protocol design and @Carol's security audit and confirm real mainnet Spark bounty settlements (${bobBountySats} sats + ${carolBountySats} sats).`
    })
    recordTurn(4, "Alice", s4)

    const s5 = await opts.executeTick({
      relayUrl: opts.relayUrl,
      runnerShareCredential: bobDep.bundle.runnerShareCredential,
      dvmPubkeyHex: dvm.dvmPubkeyHex,
      mentionPubkeysHex: [aliceDep.bundle.agentPubkeyHex, carolDep.bundle.agentPubkeyHex]
    })
    recordTurn(5, "Bob", s5)

    const s6 = await opts.executeTick({
      relayUrl: opts.relayUrl,
      runnerShareCredential: carolDep.bundle.runnerShareCredential,
      dvmPubkeyHex: dvm.dvmPubkeyHex,
      mentionPubkeysHex: [aliceDep.bundle.agentPubkeyHex, bobDep.bundle.agentPubkeyHex]
    })
    recordTurn(6, "Carol", s6)

    const [aliceFinal, bobFinal, carolFinal, dvmFinal] = await Promise.all([
      aliceRail.syncAndGetBalanceSats(),
      bobRail.syncAndGetBalanceSats(),
      carolRail.syncAndGetBalanceSats(),
      dvmRail.syncAndGetBalanceSats()
    ])

    const finalReport = {
      ...ticket,
      status: "completed" as const,
      realBitcoinMoved: true,
      fundedSats,
      finalRealMainnetBalancesSats: {
        alice: aliceFinal,
        bob: bobFinal,
        carol: carolFinal,
        computeDvm: dvmFinal,
        totalConservedSats: aliceFinal + bobFinal + carolFinal + dvmFinal
      },
      bountiesPaid: [payBob, payCarol],
      turns,
      completedAtIso: new Date().toISOString()
    }
    writeAtomicPrivateJson(statusPath, finalReport)
    log(`[completed] All 6 real-mainnet turns settled! Conserved sats = ${aliceFinal + bobFinal + carolFinal + dvmFinal}`)
    return finalReport
  } finally {
    dvm?.stop()
    dvmRelay?.close()
    for (const dep of deployed) {
      dep.policySigner.stop()
      dep.policySigner.currentRelay.close()
    }
    for (const r of rails) {
      await r.disconnect().catch(() => {})
    }
  }
}

/**
 * Sweeps all real mainnet satoshis held across Alice, Bob, Carol, and the Compute DVM
 * back to a user-provided Spark address (`spark1p...`) or BOLT11 invoice (`lnbc...`).
 */
export async function sweepMainnetTrioWallets(opts: {
  readonly destination: string
  readonly stateDir?: string
}): Promise<ReadonlyArray<{ readonly wallet: string; readonly sweptSats: number; readonly paymentId?: string }>> {
  const stateDir = opts.stateDir ?? defaultMainnetStateDir()
  const recoveryPath = path.join(stateDir, "trio-recovery.json")
  const rec = JSON.parse(fs.readFileSync(recoveryPath, "utf8")) as PrivateMainnetRecoveryRecord

  const entries: ReadonlyArray<{ readonly label: string; readonly mnemonic: string }> = [
    { label: "alice", mnemonic: rec.alice.mnemonic },
    { label: "bob", mnemonic: rec.bob.mnemonic },
    { label: "carol", mnemonic: rec.carol.mnemonic },
    { label: "dvm", mnemonic: rec.dvm.mnemonic }
  ]

  const results: Array<{ readonly wallet: string; readonly sweptSats: number; readonly paymentId?: string }> = []
  for (const e of entries) {
    const rail = await connectRealSparkSettlementRail({
      network: "mainnet",
      mnemonic: e.mnemonic,
      storageDir: path.join(stateDir, "spark-cache", e.label)
    })
    try {
      const bal = await rail.syncAndGetBalanceSats()
      if (bal <= 0) {
        results.push({ wallet: e.label, sweptSats: 0 })
        continue
      }
      const sent = await rail.sendPayment({
        destination: opts.destination,
        amountSats: bal,
        idempotencyKey: `sweep-${e.label}-${Date.now()}`
      })
      results.push({ wallet: e.label, sweptSats: sent.amountSats, paymentId: sent.paymentId })
    } finally {
      await rail.disconnect().catch(() => {})
    }
  }
  return results
}
