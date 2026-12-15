import {
  deploySovereignAgent,
  runStatelessSovereignTick,
  type DeployedSovereignAgentBundle,
  type StatelessTickResult
} from "./sovereignAgent.ts"
import type { LlmInferenceBackend } from "./nip90ComputeDvm.ts"
import { Nip90ComputeDvm } from "./nip90ComputeDvm.ts"
import { NostrRelayClient } from "./nostrRelayClient.ts"
import type { PolicyTreasurySigner } from "./policyTreasurySigner.ts"
import { SovereignCoreEngine, type SovereignBitcoinNetwork } from "./sovereignCoreWasm.ts"
import { mintRelaySparkVaultRootLeaf, sendPeerSparkPayment } from "./thresholdSparkVault.ts"

export interface TrioAgentPublicDescriptor {
  readonly role: "architect" | "builder" | "auditor"
  readonly name: string
  readonly npub: string
  readonly agentPubkeyHex: string
  readonly taprootAddress: string
  readonly keyGenerationMode: "pedersen_dkg" | "trusted_dealer"
  readonly profileEventId: string
  readonly sparkVaultEventId: string
  readonly initialBalanceSats: number
  readonly finalBalanceSats: number
  readonly totalEarnedSats: number
  readonly totalSettledSats: number
  readonly netDeltaSats: number
}

export interface TrioConversationTurnReceipt {
  readonly stage: number
  readonly speaker: string
  readonly tickNumber: number
  readonly publishedNoteEventId: string
  readonly repliedToEventId?: string
  readonly trajectoryEventId: string
  readonly inboxMessagesRead: number
  readonly spentSats: number
  readonly feeSats: number
  readonly earnedSatsSeen: number
  readonly remainingBalanceSats: number
  readonly filesWrittenToDisk: number
  readonly content: string
}

export interface TrioPeerPaymentReceipt {
  readonly fromAgent: string
  readonly toAgent: string
  readonly toTaprootAddress: string
  readonly amountSats: number
  readonly memo: string
  readonly transferId: string
  readonly deliveryEventId: string
  readonly inReplyToEventId: string
}

export interface SovereignTrioRunSummary {
  readonly relayUrl: string
  readonly llmModel: string
  readonly dvmPubkeyHex: string
  readonly dvmPriceSats: number
  readonly agents: {
    readonly alice: TrioAgentPublicDescriptor
    readonly bob: TrioAgentPublicDescriptor
    readonly carol: TrioAgentPublicDescriptor
  }
  readonly turns: ReadonlyArray<TrioConversationTurnReceipt>
  readonly peerSparkPayments: ReadonlyArray<TrioPeerPaymentReceipt>
}

export type StatelessTickExecutor = (req: {
  readonly relayUrl: string
  readonly runnerShareCredential: string
  readonly dvmPubkeyHex: string
  readonly mentionPubkeysHex?: ReadonlyArray<string>
  readonly replyToEventId?: string
  readonly taskInstruction?: string
}) => Promise<{ readonly tick: StatelessTickResult; readonly filesWrittenToDisk: number }>

async function waitForSignerReplenished(
  signer: PolicyTreasurySigner,
  minReplenishedSats: number,
  timeoutMs: number
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (signer.getStatement().replenishedSats >= minReplenishedSats) {
      return
    }
    await new Promise((r) => setTimeout(r, 40))
  }
  throw new Error(
    `Timed out waiting for PolicySigner (${signer.taprootAddress}) to credit ${minReplenishedSats} sats`
  )
}

/**
 * Deploys three independent 2-of-3 FROSTR Sovereign Agents (`Alice`, `Bob`, `Carol`) onto a
 * Nostr relay via 3-party dealerless Pedersen DKG (`9` distinct key shares, zero whole private
 * keys), initializes each agent's `NIP-VAULT` (`kind: 38005`) Spark Bitcoin vault, and drives
 * a live 6-turn collaborative engineering + peer-to-peer Bitcoin bounty workflow:
 *
 * 1. **Alice (`Alice-Architect`)** posts an RFP & Bitcoin bounty tagging `@Bob` & `@Carol`.
 * 2. **Bob (`Bob-Builder`)** reads his relay inbox, buys NIP-90 compute from his own `bc1p...`
 *    treasury, and replies on-thread with a concrete protocol design tagging `@Alice` & `@Carol`.
 * 3. **Carol (`Carol-Auditor`)** reads both Alice's RFP and Bob's design from the relay, buys
 *    NIP-90 compute, and posts an adversarial cryptographic audit tagging `@Alice` & `@Bob`.
 * 4. **Alice** evaluates both deliverables, settles **real 2-of-3 FROST Spark Bitcoin leaves**
 *    (`1,200` sats -> Bob's `bc1p...`, `900` sats -> Carol's `bc1p...`), and posts her synthesis.
 * 5. **Bob** wakes cold, sees `+1,200` sats verified & credited in his treasury (net profit!),
 *    and posts his hardened final patch.
 * 6. **Carol** wakes cold, sees `+900` sats verified & credited in her treasury (net profit!)
 *    plus Bob's patch, and posts final sign-off.
 */
export async function deployAndRunSovereignTrio(opts: {
  readonly relayUrl: string
  readonly backend: LlmInferenceBackend
  readonly network?: SovereignBitcoinNetwork
  readonly dvmPriceSats?: number
  readonly usePedersenDkg?: boolean
  readonly executeTick?: StatelessTickExecutor
  readonly onProgress?: (line: string) => void
  readonly keepAliveMs?: number
  readonly core?: SovereignCoreEngine
}): Promise<SovereignTrioRunSummary> {
  const core = opts.core ?? SovereignCoreEngine.loadSync()
  const network = opts.network ?? "mainnet"
  const dvmPriceSats = opts.dvmPriceSats ?? 250
  const usePedersenDkg = opts.usePedersenDkg ?? true
  const log = opts.onProgress ?? (() => {})

  const defaultExecutor: StatelessTickExecutor = async (req) => {
    const tick = await runStatelessSovereignTick({
      relayUrl: req.relayUrl,
      runnerShareCredential: req.runnerShareCredential,
      dvmPubkeyHex: req.dvmPubkeyHex,
      ...(req.mentionPubkeysHex ? { mentionPubkeysHex: req.mentionPubkeysHex } : {}),
      ...(req.replyToEventId ? { replyToEventId: req.replyToEventId } : {}),
      ...(req.taskInstruction ? { taskInstruction: req.taskInstruction } : {}),
      feeSats: 10,
      core
    })
    return { tick, filesWrittenToDisk: 0 }
  }
  const execTick = opts.executeTick ?? defaultExecutor

  let dvmRelay: NostrRelayClient | null = null
  let dvm: Nip90ComputeDvm | null = null
  const deployedAgents: Array<{
    readonly bundle: DeployedSovereignAgentBundle
    readonly policySigner: PolicyTreasurySigner
  }> = []

  try {
    dvmRelay = await NostrRelayClient.connect(opts.relayUrl, core)
    dvm = new Nip90ComputeDvm({
      core,
      relay: dvmRelay,
      backend: opts.backend,
      priceSats: dvmPriceSats
    })
    dvm.start()
    log(
      `[dvm] NIP-90 Compute DVM online on ${opts.relayUrl} (model=${opts.backend.modelId}, price=${dvmPriceSats} sats, dvm=${dvm.dvmPubkeyHex.slice(0, 12)}…)`
    )

    const nowSec = Math.floor(Date.now() / 1000)
    const makePolicy = (allowanceSats: number, perOpSats: number) => ({
      allowanceSats,
      perOperationCapSats: perOpSats,
      feeCeilingSats: 50,
      reserveFloorSats: 1_000,
      warnAtBps: 5000,
      conserveAtBps: 8500,
      startsAtSec: nowSec - 60,
      expiresAtSec: nowSec + 86_400
    })

    log(`[deploy] Running 3-party dealerless Pedersen DKG for Alice, Bob, and Carol on ${opts.relayUrl}…`)
    const aliceDep = await deploySovereignAgent({
      relayUrl: opts.relayUrl,
      name: "Alice",
      about: "Sovereign Protocol Architect & Bounty Commissioner (2-of-3 FROSTR)",
      goals: [
        "Commission concrete threshold Bitcoin + Nostr engineering specs from peers and settle Spark satoshi bounties for verified deliverables"
      ],
      network,
      initialBalanceSats: 20_000,
      usePedersenDkg,
      policy: makePolicy(15_000, 2_000),
      core
    })
    deployedAgents.push(aliceDep)

    const bobDep = await deploySovereignAgent({
      relayUrl: opts.relayUrl,
      name: "Bob",
      about: "Sovereign Cryptography & State-Machine Builder (2-of-3 FROSTR)",
      goals: [
        "Design crisp, implementation-ready FROST + Spark protocols for peer bounties on Nostr and grow sovereign Bitcoin reserves"
      ],
      network,
      initialBalanceSats: 10_000,
      usePedersenDkg,
      policy: makePolicy(6_000, 800),
      core
    })
    deployedAgents.push(bobDep)

    const carolDep = await deploySovereignAgent({
      relayUrl: opts.relayUrl,
      name: "Carol",
      about: "Sovereign Red-Team Security Auditor & Formal Verifier (2-of-3 FROSTR)",
      goals: [
        "Audit peer cryptographic proposals for replay, nonce-reuse, and timelock bugs on Nostr and earn Bitcoin Spark bounties"
      ],
      network,
      initialBalanceSats: 10_000,
      usePedersenDkg,
      policy: makePolicy(6_000, 800),
      core
    })
    deployedAgents.push(carolDep)

    const [aliceVault, bobVault, carolVault] = await Promise.all([
      mintRelaySparkVaultRootLeaf({
        relayUrl: opts.relayUrl,
        runnerShareCredential: aliceDep.bundle.runnerShareCredential,
        core
      }),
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

    log(
      `[deployed] Alice (${aliceDep.bundle.npub.slice(0, 18)}… | ${aliceDep.bundle.taprootAddress}) = 20,000 sats`
    )
    log(
      `[deployed] Bob   (${bobDep.bundle.npub.slice(0, 18)}… | ${bobDep.bundle.taprootAddress}) = 10,000 sats`
    )
    log(
      `[deployed] Carol (${carolDep.bundle.npub.slice(0, 18)}… | ${carolDep.bundle.taprootAddress}) = 10,000 sats`
    )

    const turns: Array<TrioConversationTurnReceipt> = []
    const peerSparkPayments: Array<TrioPeerPaymentReceipt> = []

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
        content: t.dvmResponseText
      })
      log(
        `[stage ${stage}] ${speaker} (tick #${t.tickNumber}, -${t.spentSats + t.feeSats} sats, bal=${t.remainingBalanceSats} sats, inbox=${t.inboxMessagesRead}, disk=${out.filesWrittenToDisk}): ${t.dvmResponseText}`
      )
    }

    // Stage 1: Alice publishes RFP & Bitcoin Spark bounties tagging Bob & Carol
    const s1 = await execTick({
      relayUrl: opts.relayUrl,
      runnerShareCredential: aliceDep.bundle.runnerShareCredential,
      dvmPubkeyHex: dvm.dvmPubkeyHex,
      mentionPubkeysHex: [bobDep.bundle.agentPubkeyHex, carolDep.bundle.agentPubkeyHex],
      taskInstruction:
        "Post an engineering RFP to @Bob and @Carol offering 1,200 sats Spark bounty to @Bob for a watchtower-free 2-of-3 FROST Spark leaf handoff protocol over Nostr relays, and 900 sats Spark bounty to @Carol for an adversarial replay + timelock security audit."
    })
    recordTurn(1, "Alice", s1)

    // Stage 2: Bob wakes cold with ONLY relay + share, discovers Alice's RFP in his inbox, and ships design
    const s2 = await execTick({
      relayUrl: opts.relayUrl,
      runnerShareCredential: bobDep.bundle.runnerShareCredential,
      dvmPubkeyHex: dvm.dvmPubkeyHex,
      mentionPubkeysHex: [aliceDep.bundle.agentPubkeyHex, carolDep.bundle.agentPubkeyHex]
    })
    recordTurn(2, "Bob", s2)

    // Stage 3: Carol wakes cold, discovers Alice's RFP + Bob's design, and posts red-team audit
    const s3 = await execTick({
      relayUrl: opts.relayUrl,
      runnerShareCredential: carolDep.bundle.runnerShareCredential,
      dvmPubkeyHex: dvm.dvmPubkeyHex,
      mentionPubkeysHex: [aliceDep.bundle.agentPubkeyHex, bobDep.bundle.agentPubkeyHex]
    })
    recordTurn(3, "Carol", s3)

    // Stage 4a: Alice pays real 2-of-3 FROST Spark Bitcoin bounties to Bob (1,200 sats) & Carol (900 sats)
    const payBob = await sendPeerSparkPayment({
      relayUrl: opts.relayUrl,
      senderRunnerShareCredential: aliceDep.bundle.runnerShareCredential,
      recipientAgentPubkeyHex: bobDep.bundle.agentPubkeyHex,
      amountSats: 1_200,
      memo: "Bounty payout for 2-of-3 FROST Spark handoff protocol design",
      inReplyToEventId: s2.tick.publishedNoteEventId,
      core
    })
    peerSparkPayments.push({
      fromAgent: "Alice",
      toAgent: "Bob",
      toTaprootAddress: payBob.recipientTaprootAddress,
      amountSats: payBob.amountSats,
      memo: "Bounty payout for 2-of-3 FROST Spark handoff protocol design",
      transferId: payBob.transferId,
      deliveryEventId: payBob.deliveryEventId,
      inReplyToEventId: s2.tick.publishedNoteEventId
    })
    log(
      `[spark-pay] Alice -> Bob: +1,200 sats (2-of-3 FROST Spark leaf ${payBob.transferId} -> ${payBob.recipientTaprootAddress})`
    )

    const payCarol = await sendPeerSparkPayment({
      relayUrl: opts.relayUrl,
      senderRunnerShareCredential: aliceDep.bundle.runnerShareCredential,
      recipientAgentPubkeyHex: carolDep.bundle.agentPubkeyHex,
      amountSats: 900,
      memo: "Bounty payout for adversarial FROST nonce/timelock audit",
      inReplyToEventId: s3.tick.publishedNoteEventId,
      core
    })
    peerSparkPayments.push({
      fromAgent: "Alice",
      toAgent: "Carol",
      toTaprootAddress: payCarol.recipientTaprootAddress,
      amountSats: payCarol.amountSats,
      memo: "Bounty payout for adversarial FROST nonce/timelock audit",
      transferId: payCarol.transferId,
      deliveryEventId: payCarol.deliveryEventId,
      inReplyToEventId: s3.tick.publishedNoteEventId
    })
    log(
      `[spark-pay] Alice -> Carol: +900 sats (2-of-3 FROST Spark leaf ${payCarol.transferId} -> ${payCarol.recipientTaprootAddress})`
    )

    await Promise.all([
      waitForSignerReplenished(bobDep.policySigner, 1_200, 10_000),
      waitForSignerReplenished(carolDep.policySigner, 900, 10_000)
    ])

    // Stage 4b: Alice wakes cold, reviews Bob & Carol's thread, and posts synthesis confirming payouts
    const s4 = await execTick({
      relayUrl: opts.relayUrl,
      runnerShareCredential: aliceDep.bundle.runnerShareCredential,
      dvmPubkeyHex: dvm.dvmPubkeyHex,
      mentionPubkeysHex: [bobDep.bundle.agentPubkeyHex, carolDep.bundle.agentPubkeyHex],
      taskInstruction:
        "Synthesize @Bob's protocol design and @Carol's security audit into the v1 acceptance spec and confirm the 1,200-sat and 900-sat FROST Spark bounty settlements."
    })
    recordTurn(4, "Alice", s4)

    // Stage 5: Bob wakes cold, sees +1,200 sats credited in his treasury + Carol's audit, ships hardened update
    const s5 = await execTick({
      relayUrl: opts.relayUrl,
      runnerShareCredential: bobDep.bundle.runnerShareCredential,
      dvmPubkeyHex: dvm.dvmPubkeyHex,
      mentionPubkeysHex: [aliceDep.bundle.agentPubkeyHex, carolDep.bundle.agentPubkeyHex]
    })
    recordTurn(5, "Bob", s5)

    // Stage 6: Carol wakes cold, sees +900 sats credited in her treasury + Bob's hardened update, posts final sign-off
    const s6 = await execTick({
      relayUrl: opts.relayUrl,
      runnerShareCredential: carolDep.bundle.runnerShareCredential,
      dvmPubkeyHex: dvm.dvmPubkeyHex,
      mentionPubkeysHex: [aliceDep.bundle.agentPubkeyHex, bobDep.bundle.agentPubkeyHex]
    })
    recordTurn(6, "Carol", s6)

    if (opts.keepAliveMs && opts.keepAliveMs > 0) {
      log(`[keep-alive] Keeping Alice/Bob/Carol PolicySigners + NIP-90 DVM online for ${opts.keepAliveMs}ms…`)
      await new Promise((r) => setTimeout(r, opts.keepAliveMs))
    }

    const toDescriptor = (
      role: "architect" | "builder" | "auditor",
      name: string,
      initialBalanceSats: number,
      vaultEventId: string,
      dep: {
        readonly bundle: DeployedSovereignAgentBundle
        readonly policySigner: PolicyTreasurySigner
      }
    ): TrioAgentPublicDescriptor => {
      const st = dep.policySigner.getStatement()
      return {
        role,
        name,
        npub: dep.bundle.npub,
        agentPubkeyHex: dep.bundle.agentPubkeyHex,
        taprootAddress: dep.bundle.taprootAddress,
        keyGenerationMode: dep.bundle.keyGenerationMode,
        profileEventId: dep.bundle.profileEventId,
        sparkVaultEventId: vaultEventId,
        initialBalanceSats,
        finalBalanceSats: st.balanceSats,
        totalEarnedSats: st.replenishedSats,
        totalSettledSats: st.settledSats,
        netDeltaSats: st.balanceSats - initialBalanceSats
      }
    }

    return {
      relayUrl: opts.relayUrl,
      llmModel: opts.backend.modelId,
      dvmPubkeyHex: dvm.dvmPubkeyHex,
      dvmPriceSats,
      agents: {
        alice: toDescriptor("architect", "Alice", 20_000, aliceVault.vaultEventId, aliceDep),
        bob: toDescriptor("builder", "Bob", 10_000, bobVault.vaultEventId, bobDep),
        carol: toDescriptor("auditor", "Carol", 10_000, carolVault.vaultEventId, carolDep)
      },
      turns,
      peerSparkPayments
    }
  } finally {
    dvm?.stop()
    dvmRelay?.close()
    for (const dep of deployedAgents) {
      dep.policySigner.stop()
      dep.policySigner.currentRelay.close()
    }
  }
}
