import fsPromises from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import {
  computeSettlementAnchorKey,
  type ExplorerProofRef,
  type ExplorerTxAttestationV1
} from "@openagentsinc/shared/explorer.ts"
import {
  executeSovereignFetch,
  pathExistsAsync,
  sleepMs,
  writeAtomicFile0600
} from "./asyncRuntime.ts"
import { decodeGroupCredential, decodeShareCredential, encodeNpub } from "./credentials.ts"
import { SovereignExplorerOutbox } from "./explorerOutbox.ts"
import type { StatelessTickExecutor, TrioConversationTurnReceipt } from "./multiAgentTrio.ts"
import { Nip90ComputeDvm, type LlmInferenceBackend } from "./nip90ComputeDvm.ts"
import { NostrRelayClient } from "./nostrRelayClient.ts"
import {
  PolicyTreasurySigner,
  SOV_KIND_PROFILE,
  type SovereignTreasuryPolicyConfig
} from "./policyTreasurySigner.ts"
import {
  connectRealSparkSettlementRail,
  type SovereignSettlementRail
} from "./realSparkRail.ts"
import {
  deploySovereignAgent,
  rotateSovereignAgentKeyShares,
  type DeployedSovereignAgentBundle,
  type SovereignAgentProfilePayload,
  type StatelessTickResult
} from "./sovereignAgent.ts"
import { SovereignCoreEngine } from "./sovereignCoreWasm.ts"
import { mintRelaySparkVaultRootLeaf, sendPeerSparkPayment } from "./thresholdSparkVault.ts"

export interface RealMainnetPaymentEntry {
  readonly index: number
  readonly from: string
  readonly to: string
  readonly amountSats: number
  readonly purpose: string
  readonly realPaymentId?: string
  readonly nostrEventId?: string
  readonly settledAtIso: string
}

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

interface RecoveryAgentSlot {
  readonly npub: string
  readonly sparkAddress: string
  readonly mnemonic: string
  readonly groupCredential: string
  readonly runnerShareCredential?: string
  readonly policyShareCredential: string
  readonly guardianShareCredential: string
  readonly sparkSeedVaultEventId?: string
}

interface PrivateMainnetRecoveryRecord {
  readonly createdAtIso: string
  readonly relayUrl: string
  readonly alice: RecoveryAgentSlot
  readonly bob: RecoveryAgentSlot
  readonly carol: RecoveryAgentSlot
  readonly dvm: {
    readonly dvmPubkeyHex: string
    readonly sparkAddress: string
    readonly mnemonic: string
  }
}

function defaultMainnetStateDir(): string {
  return path.join(os.homedir(), ".openagents", "sovereign-mainnet")
}

export async function recordSovereignGenesisSeedAttestation(opts: {
  readonly outbox: SovereignExplorerOutbox
  readonly sponsorAgentPubkeyHex: string
  readonly childAgentPubkeyHex: string
  readonly transferId: string
  readonly deliveryEventId?: string | undefined
  readonly treasuryEventId?: string | undefined
  readonly amountSats: number
  readonly childLabel: string
  readonly memo: string
  readonly settledAtMs?: number | undefined
}): Promise<ExplorerTxAttestationV1> {
  const settledAtMs = opts.settledAtMs ?? Date.now()
  const payerActorKey = `npub:${encodeNpub(opts.sponsorAgentPubkeyHex)}`
  const payeeActorKey = `npub:${encodeNpub(opts.childAgentPubkeyHex)}`
  const proofs: Array<ExplorerProofRef> = [
    {
      kind: "spark_transfer",
      ref: opts.transferId,
      signerPubkeyHex: opts.sponsorAgentPubkeyHex.toLowerCase(),
      verifiedAtMs: settledAtMs
    }
  ]
  if (opts.deliveryEventId) {
    proofs.push({
      kind: "nostr_kind_3191",
      ref: opts.deliveryEventId,
      signerPubkeyHex: opts.sponsorAgentPubkeyHex.toLowerCase(),
      verifiedAtMs: settledAtMs
    })
  }
  if (opts.treasuryEventId) {
    proofs.push({
      kind: "nostr_kind_38004",
      ref: opts.treasuryEventId,
      verifiedAtMs: settledAtMs
    })
  }
  const recorded = await opts.outbox.record({
    settlementAnchorKey: computeSettlementAnchorKey({
      kind: "spark",
      transferId: opts.transferId
    }),
    txKind: "sovereign_genesis_seed",
    rail: "spark_l2",
    disclosureLevel: "L0_public_full",
    payerDisclosureLevel: "L0_public_full",
    payeeDisclosureLevel: "L0_public_full",
    reporterRole: "sender",
    payerActorKey,
    payeeActorKey,
    amountMsat: opts.amountSats * 1_000,
    feeMsat: 0,
    settledAtMs,
    workKind: "sovereign_lineage_spawn",
    artifactKey: null,
    artifactLabel: opts.childLabel,
    memo: opts.memo,
    proofs,
    extraSovereignActorKeys: new Set([payerActorKey.toLowerCase(), payeeActorKey.toLowerCase()])
  })
  return recorded.attestation
}

export async function recordSovereignPeerBountyAttestation(opts: {
  readonly outbox: SovereignExplorerOutbox
  readonly posterAgentPubkeyHex: string
  readonly executorAgentPubkeyHex: string
  readonly transferId: string
  readonly deliveryEventId?: string | undefined
  readonly deliverableNoteEventId?: string | undefined
  readonly treasuryEventId?: string | undefined
  readonly amountSats: number
  readonly memo: string
  readonly settledAtMs?: number | undefined
}): Promise<ExplorerTxAttestationV1> {
  const settledAtMs = opts.settledAtMs ?? Date.now()
  const payerActorKey = `npub:${encodeNpub(opts.posterAgentPubkeyHex)}`
  const payeeActorKey = `npub:${encodeNpub(opts.executorAgentPubkeyHex)}`
  const proofs: Array<ExplorerProofRef> = [
    {
      kind: "spark_transfer",
      ref: opts.transferId,
      signerPubkeyHex: opts.posterAgentPubkeyHex.toLowerCase(),
      verifiedAtMs: settledAtMs
    }
  ]
  if (opts.deliveryEventId) {
    proofs.push({
      kind: "nostr_kind_3191",
      ref: opts.deliveryEventId,
      signerPubkeyHex: opts.posterAgentPubkeyHex.toLowerCase(),
      verifiedAtMs: settledAtMs
    })
  }
  if (opts.treasuryEventId) {
    proofs.push({
      kind: "nostr_kind_38004",
      ref: opts.treasuryEventId,
      verifiedAtMs: settledAtMs
    })
  }
  const recorded = await opts.outbox.record({
    settlementAnchorKey: computeSettlementAnchorKey({
      kind: "spark",
      transferId: opts.transferId
    }),
    txKind: "sovereign_peer_bounty",
    rail: "spark_l2",
    disclosureLevel: "L0_public_full",
    payerDisclosureLevel: "L0_public_full",
    payeeDisclosureLevel: "L0_public_full",
    reporterRole: "sender",
    payerActorKey,
    payeeActorKey,
    amountMsat: opts.amountSats * 1_000,
    feeMsat: 0,
    settledAtMs,
    workKind: "sovereign_bounty",
    artifactKey: opts.deliverableNoteEventId ? `nostr:${opts.deliverableNoteEventId}` : null,
    memo: opts.memo,
    proofs,
    extraSovereignActorKeys: new Set([payerActorKey.toLowerCase(), payeeActorKey.toLowerCase()])
  })
  return recorded.attestation
}

async function writeAtomicRecoveryJson(filePath: string, data: unknown): Promise<void> {
  await writeAtomicFile0600(filePath, JSON.stringify(data, null, 2))
}

function bestEffortFlushStatus(statusPath: string, data: unknown): void {
  const body = JSON.stringify(data, null, 2)
  void fsPromises.writeFile(statusPath, body, { mode: 0o600 }).catch((err) => {
    recordNonFatalError("sovereign/mainnetTrioCoordinator", err, "write-status")
  })
  void executeSovereignFetch("http://127.0.0.1:48190/api/push-status", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
    signal: AbortSignal.timeout(1_500)
  }).catch((err) => {
    recordNonFatalError("sovereign/mainnetTrioCoordinator", err, "push-status-dashboard")
  })
}

async function waitForSignerBalanceAtLeast(
  signer: PolicyTreasurySigner,
  minBalanceSats: number,
  timeoutMs: number
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (signer.getStatement().balanceSats >= minBalanceSats) return
    await sleepMs(200)
  }
  throw new Error(
    `Timed out waiting for real Spark payment >= ${minBalanceSats} sats to settle on ${signer.sparkAddress ?? signer.taprootAddress} (current=${signer.getStatement().balanceSats})`
  )
}

async function rehydrateFundedAgentFromRecovery(opts: {
  readonly label: string
  readonly relayUrl: string
  readonly slot: RecoveryAgentSlot
  readonly settlementRail: SovereignSettlementRail
  readonly policy: SovereignTreasuryPolicyConfig
  readonly core: SovereignCoreEngine
  readonly log: (line: string) => void
}): Promise<{
  readonly bundle: DeployedSovereignAgentBundle
  readonly policySigner: PolicyTreasurySigner
  readonly updatedSlot: RecoveryAgentSlot
}> {
  const group = decodeGroupCredential(opts.slot.groupCredential)
  const policyShare = decodeShareCredential(opts.slot.policyShareCredential)

  const lookupRelay = await NostrRelayClient.connect(opts.relayUrl, opts.core)
  let taprootPubkeyHex: string
  let taprootAddress: string
  let profileEventId = ""
  try {
    const profEvs = await lookupRelay.queryEvents([
      { authors: [group.agentPubkeyHex], kinds: [SOV_KIND_PROFILE] }
    ])
    const latestProf = [...profEvs].sort((a, b) =>
      b.created_at !== a.created_at ? b.created_at - a.created_at : b.id.localeCompare(a.id)
    )[0]
    if (!latestProf) {
      throw new Error(`Missing kind:38000 Sovereign Profile on relay for ${opts.label} (${opts.slot.npub})`)
    }
    const parsedProf = JSON.parse(latestProf.content) as SovereignAgentProfilePayload
    taprootPubkeyHex = parsedProf.taprootPubkeyHex
    taprootAddress = parsedProf.taprootAddress
    profileEventId = latestProf.id
  } finally {
    lookupRelay.close()
  }

  const sparkAddress = await opts.settlementRail.getSparkAddress()
  const policyRelay = await NostrRelayClient.connect(opts.relayUrl, opts.core, {
    authSecretHex: policyShare.transportSecretHex
  })
  const policySigner = new PolicyTreasurySigner({
    core: opts.core,
    relay: policyRelay,
    group,
    share: policyShare,
    taprootPubkeyHex,
    taprootAddress,
    sparkAddress,
    settlementRail: opts.settlementRail,
    initialBalanceSats: 0,
    policy: opts.policy,
    guardianIndex: 2
  })
  policySigner.start()
  const treasuryEv = await policySigner.syncFromSettlementRail()

  let groupCredential = opts.slot.groupCredential
  let runnerShareCredential = opts.slot.runnerShareCredential
  let policyShareCredential = opts.slot.policyShareCredential
  let guardianShareCredential = opts.slot.guardianShareCredential

  if (!runnerShareCredential) {
    opts.log(
      `[frostr-reshare] Re-issuing stateless Share 1 for ${opts.label} (${opts.slot.npub.slice(0, 18)}…) via 2-of-3 Share 2 + Share 3 proactive Lagrangian reshare…`
    )
    const rotated = await rotateSovereignAgentKeyShares({
      relayUrl: opts.relayUrl,
      policySigner,
      coSignerShareCredential: guardianShareCredential,
      core: opts.core
    })
    groupCredential = rotated.newGroupCredential
    runnerShareCredential = rotated.runnerShareCredential
    policyShareCredential = rotated.policyShareCredential
    guardianShareCredential = rotated.guardianShareCredential
    profileEventId = rotated.updatedProfileEventId
  }

  const updatedSlot: RecoveryAgentSlot = {
    npub: opts.slot.npub,
    sparkAddress,
    mnemonic: opts.slot.mnemonic,
    groupCredential,
    runnerShareCredential,
    policyShareCredential,
    guardianShareCredential,
    ...(opts.slot.sparkSeedVaultEventId
      ? { sparkSeedVaultEventId: opts.slot.sparkSeedVaultEventId }
      : {})
  }

  return {
    bundle: {
      keyGenerationMode: "pedersen_dkg",
      agentPubkeyHex: group.agentPubkeyHex,
      npub: opts.slot.npub,
      taprootPubkeyHex,
      taprootAddress,
      sparkAddress,
      network: "mainnet",
      groupCredential,
      runnerShareCredential,
      policyShareCredential,
      guardianShareCredential,
      profileEventId,
      stateEventId: "",
      scheduleEventId: "",
      treasuryEventId: treasuryEv.id,
      ...(opts.slot.sparkSeedVaultEventId
        ? { sparkSeedVaultEventId: opts.slot.sparkSeedVaultEventId }
        : {})
    },
    policySigner,
    updatedSlot
  }
}

/**
 * Boots (or seamlessly resumes) Alice, Bob, Carol (each via 3-party Dealerless Pedersen DKG on
 * `wss://relay.openagents.com` with NIP-44 threshold-encrypted `NIP-VAULT` Spark seeds) + a live
 * `qwen4-35b-a3b` NIP-90 Compute DVM on **REAL Bitcoin Mainnet Spark + Lightning**, emits Alice's
 * real `lnbc...` Lightning invoice AND `bc1p...` on-chain deposit address via `onFundingReady`,
 * and drives all 6 zero-disk collaborative turns + real mainnet satoshi retainers, compute fees,
 * and bounties back and forth!
 */
export async function runLiveMainnetSovereignTrio(opts: {
  readonly relayUrl: string
  readonly backend: LlmInferenceBackend
  readonly requiredFundingSats?: number
  readonly dvmPriceSats?: number
  readonly fundingWaitTimeoutMs?: number
  readonly stateDir?: string
  readonly resume?: boolean
  readonly fresh?: boolean
  readonly executeTick: StatelessTickExecutor
  readonly onFundingReady?: (ticket: MainnetTrioFundingTicket) => void
  readonly onProgress?: (line: string) => void
  readonly explorerOutbox?: SovereignExplorerOutbox
  readonly explorerIngestUrl?: string
  readonly enableExplorerRemoteFlush?: boolean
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

  await fsPromises.mkdir(stateDir, { recursive: true, mode: 0o700 })

  let existingRec: PrivateMainnetRecoveryRecord | null = null
  if (!opts.fresh && (await pathExistsAsync(recoveryPath))) {
    try {
      const parsed = JSON.parse(
        await fsPromises.readFile(recoveryPath, "utf8")
      ) as PrivateMainnetRecoveryRecord
      if (parsed.alice?.mnemonic && parsed.bob?.mnemonic && parsed.carol?.mnemonic && parsed.dvm?.mnemonic) {
        existingRec = parsed
      }
    } catch (err) {
      recordNonFatalError("sovereign/mainnetTrioCoordinator", err, "read-existing-recovery")
    }
  }

  const aliceMnemonic = existingRec?.alice.mnemonic ?? core.generateBip39Mnemonic()
  const bobMnemonic = existingRec?.bob.mnemonic ?? core.generateBip39Mnemonic()
  const carolMnemonic = existingRec?.carol.mnemonic ?? core.generateBip39Mnemonic()
  const dvmMnemonic = existingRec?.dvm.mnemonic ?? core.generateBip39Mnemonic()

  const rails: Array<SovereignSettlementRail> = []
  let dvmRelay: NostrRelayClient | null = null
  let dvm: Nip90ComputeDvm | null = null
  let ownedExplorerOutbox: SovereignExplorerOutbox | null = null
  const deployed: Array<{
    readonly bundle: DeployedSovereignAgentBundle
    readonly policySigner: PolicyTreasurySigner
  }> = []

  try {
    log(
      existingRec
        ? "[mainnet-spark] Connecting existing funded Bitcoin-only Spark mainnet wallets (Alice, Bob, Carol, Compute DVM)…"
        : "[mainnet-spark] Connecting 4 independent Bitcoin-only Spark mainnet wallets (Alice, Bob, Carol, Compute DVM)…"
    )
    const [aliceRail, bobRail, carolRail, dvmRail] = await Promise.all([
      connectRealSparkSettlementRail({
        network: "mainnet",
        mnemonic: aliceMnemonic,
        inMemorySqlite: true
      }),
      connectRealSparkSettlementRail({
        network: "mainnet",
        mnemonic: bobMnemonic,
        inMemorySqlite: true
      }),
      connectRealSparkSettlementRail({
        network: "mainnet",
        mnemonic: carolMnemonic,
        inMemorySqlite: true
      }),
      connectRealSparkSettlementRail({
        network: "mainnet",
        mnemonic: dvmMnemonic,
        inMemorySqlite: true
      })
    ])
    rails.push(aliceRail, bobRail, carolRail, dvmRail)

    const [aliceSparkAddr, bobSparkAddr, carolSparkAddr, dvmSparkAddr] = await Promise.all([
      aliceRail.getSparkAddress(),
      bobRail.getSparkAddress(),
      carolRail.getSparkAddress(),
      dvmRail.getSparkAddress()
    ])

    let preExistingTotalSats = 0
    if (existingRec) {
      const [aBal, bBal, cBal, dBal] = await Promise.all([
        aliceRail.syncAndGetBalanceSats(),
        bobRail.syncAndGetBalanceSats(),
        carolRail.syncAndGetBalanceSats(),
        dvmRail.syncAndGetBalanceSats()
      ])
      preExistingTotalSats = aBal + bBal + cBal + dBal
      log(
        `[mainnet-spark] Existing Spark balances — Alice=${aBal} sats, Bob=${bBal} sats, Carol=${cBal} sats, DVM=${dBal} sats (total=${preExistingTotalSats} sats)`
      )
    }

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
    const makePolicy = (allowanceSats: number, perOpSats: number): SovereignTreasuryPolicyConfig => ({
      allowanceSats,
      perOperationCapSats: perOpSats,
      feeCeilingSats: 50,
      reserveFloorSats: 50,
      warnAtBps: 5000,
      conserveAtBps: 8500,
      startsAtSec: nowSec - 60,
      expiresAtSec: nowSec + 86_400 * 7
    })

    let aliceDep: { readonly bundle: DeployedSovereignAgentBundle; readonly policySigner: PolicyTreasurySigner }
    let bobDep: { readonly bundle: DeployedSovereignAgentBundle; readonly policySigner: PolicyTreasurySigner }
    let carolDep: { readonly bundle: DeployedSovereignAgentBundle; readonly policySigner: PolicyTreasurySigner }

    if (existingRec && (opts.resume || preExistingTotalSats > 0)) {
      const aRes = await rehydrateFundedAgentFromRecovery({
        label: "Alice",
        relayUrl: opts.relayUrl,
        slot: existingRec.alice,
        settlementRail: aliceRail,
        policy: makePolicy(50_000, 5_000),
        core,
        log
      })
      deployed.push(aRes)
      aliceDep = aRes

      const bRes = await rehydrateFundedAgentFromRecovery({
        label: "Bob",
        relayUrl: opts.relayUrl,
        slot: existingRec.bob,
        settlementRail: bobRail,
        policy: makePolicy(25_000, 2_000),
        core,
        log
      })
      deployed.push(bRes)
      bobDep = bRes

      const cRes = await rehydrateFundedAgentFromRecovery({
        label: "Carol",
        relayUrl: opts.relayUrl,
        slot: existingRec.carol,
        settlementRail: carolRail,
        policy: makePolicy(25_000, 2_000),
        core,
        log
      })
      deployed.push(cRes)
      carolDep = cRes

      const needsRecoveryUpdate =
        !existingRec.alice.runnerShareCredential ||
        !existingRec.bob.runnerShareCredential ||
        !existingRec.carol.runnerShareCredential
      if (needsRecoveryUpdate) {
        const updatedRecovery: PrivateMainnetRecoveryRecord = {
          createdAtIso: existingRec.createdAtIso,
          relayUrl: opts.relayUrl,
          alice: aRes.updatedSlot,
          bob: bRes.updatedSlot,
          carol: cRes.updatedSlot,
          dvm: {
            dvmPubkeyHex: dvm.dvmPubkeyHex,
            sparkAddress: dvmSparkAddr,
            mnemonic: dvmMnemonic
          }
        }
        await writeAtomicRecoveryJson(recoveryPath, updatedRecovery)
      }
    } else {
      log(`[pedersen-dkg] Deploying Alice, Bob, and Carol via 3-party dealerless Pedersen DKG on ${opts.relayUrl}…`)
      const aNew = await deploySovereignAgent({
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
      deployed.push(aNew)
      aliceDep = aNew

      const bNew = await deploySovereignAgent({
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
      deployed.push(bNew)
      bobDep = bNew

      const cNew = await deploySovereignAgent({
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
      deployed.push(cNew)
      carolDep = cNew

      const recoveryRecord: PrivateMainnetRecoveryRecord = {
        createdAtIso: new Date().toISOString(),
        relayUrl: opts.relayUrl,
        alice: {
          npub: aliceDep.bundle.npub,
          sparkAddress: aliceSparkAddr,
          mnemonic: aliceMnemonic,
          groupCredential: aliceDep.bundle.groupCredential,
          runnerShareCredential: aliceDep.bundle.runnerShareCredential,
          policyShareCredential: aliceDep.bundle.policyShareCredential,
          guardianShareCredential: aliceDep.bundle.guardianShareCredential,
          ...(aliceDep.bundle.sparkSeedVaultEventId
            ? { sparkSeedVaultEventId: aliceDep.bundle.sparkSeedVaultEventId }
            : {})
        },
        bob: {
          npub: bobDep.bundle.npub,
          sparkAddress: bobSparkAddr,
          mnemonic: bobMnemonic,
          groupCredential: bobDep.bundle.groupCredential,
          runnerShareCredential: bobDep.bundle.runnerShareCredential,
          policyShareCredential: bobDep.bundle.policyShareCredential,
          guardianShareCredential: bobDep.bundle.guardianShareCredential,
          ...(bobDep.bundle.sparkSeedVaultEventId
            ? { sparkSeedVaultEventId: bobDep.bundle.sparkSeedVaultEventId }
            : {})
        },
        carol: {
          npub: carolDep.bundle.npub,
          sparkAddress: carolSparkAddr,
          mnemonic: carolMnemonic,
          groupCredential: carolDep.bundle.groupCredential,
          runnerShareCredential: carolDep.bundle.runnerShareCredential,
          policyShareCredential: carolDep.bundle.policyShareCredential,
          guardianShareCredential: carolDep.bundle.guardianShareCredential,
          ...(carolDep.bundle.sparkSeedVaultEventId
            ? { sparkSeedVaultEventId: carolDep.bundle.sparkSeedVaultEventId }
            : {})
        },
        dvm: {
          dvmPubkeyHex: dvm.dvmPubkeyHex,
          sparkAddress: dvmSparkAddr,
          mnemonic: dvmMnemonic
        }
      }
      await writeAtomicRecoveryJson(recoveryPath, recoveryRecord)
      const verifyRead = JSON.parse(
        await fsPromises.readFile(recoveryPath, "utf8")
      ) as PrivateMainnetRecoveryRecord
      if (!verifyRead.alice.mnemonic || !verifyRead.bob.mnemonic || !verifyRead.carol.mnemonic) {
        throw new Error("Failed to verify Guardian recovery record before issuing invoice")
      }
    }

    type PriorMainnetStatus = Partial<MainnetTrioFundingTicket> & {
      readonly completedStages?: number
      readonly realPaymentsLedger?: ReadonlyArray<RealMainnetPaymentEntry>
      readonly turns?: ReadonlyArray<TrioConversationTurnReceipt & { readonly realPaymentId?: string }>
      readonly bountiesPaid?: ReadonlyArray<unknown>
    }
    const loadPriorStatus = async (): Promise<PriorMainnetStatus | null> => {
      try {
        const dashRes = await executeSovereignFetch("http://127.0.0.1:48190/api/status", {
          signal: AbortSignal.timeout(1_500)
        })
        if (dashRes.ok) {
          return (await dashRes.json()) as PriorMainnetStatus
        }
      } catch (err) {
        recordNonFatalError("sovereign/mainnetTrioCoordinator", err, "loadPriorStatus-dashboard")
      }
      if (await pathExistsAsync(statusPath)) {
        try {
          return JSON.parse(await fsPromises.readFile(statusPath, "utf8")) as PriorMainnetStatus
        } catch (err) {
          recordNonFatalError("sovereign/mainnetTrioCoordinator", err, "loadPriorStatus-file")
        }
      }
      return null
    }
    const previousStatus = await loadPriorStatus()

    const aliceBtcDepositAddr =
      previousStatus?.aliceBitcoinDepositAddress ?? (await aliceRail.getBitcoinDepositAddress())
    let bolt11String = previousStatus?.aliceLightningBolt11 ?? ""
    let bolt11FeeSats = previousStatus?.aliceLightningReceiveFeeSats ?? 0

    if (preExistingTotalSats < requiredFundingSats || !bolt11String) {
      const inv = await aliceRail.createBolt11Invoice(
        requiredFundingSats,
        `Fund Sovereign Agent Alice (${aliceDep.bundle.npub.slice(0, 16)}…) for Alice/Bob/Carol Trio`
      )
      bolt11String = inv.bolt11
      bolt11FeeSats = inv.feeSats
    }

    const ticket: MainnetTrioFundingTicket = {
      status: preExistingTotalSats >= requiredFundingSats ? "funded_and_running" : "awaiting_funding",
      relayUrl: opts.relayUrl,
      llmModel: opts.backend.modelId,
      requiredFundingSats,
      aliceLightningBolt11: bolt11String,
      aliceLightningReceiveFeeSats: bolt11FeeSats,
      aliceBitcoinDepositAddress: aliceBtcDepositAddr,
      aliceSparkAddress: aliceSparkAddr,
      agents: {
        alice: {
          npub: aliceDep.bundle.npub,
          agentPubkeyHex: aliceDep.bundle.agentPubkeyHex,
          taprootAddress: aliceDep.bundle.taprootAddress,
          sparkAddress: aliceSparkAddr,
          sparkSeedVaultEventId:
            aliceDep.bundle.sparkSeedVaultEventId ??
            previousStatus?.agents?.alice?.sparkSeedVaultEventId ??
            ""
        },
        bob: {
          npub: bobDep.bundle.npub,
          agentPubkeyHex: bobDep.bundle.agentPubkeyHex,
          taprootAddress: bobDep.bundle.taprootAddress,
          sparkAddress: bobSparkAddr,
          sparkSeedVaultEventId:
            bobDep.bundle.sparkSeedVaultEventId ??
            previousStatus?.agents?.bob?.sparkSeedVaultEventId ??
            ""
        },
        carol: {
          npub: carolDep.bundle.npub,
          agentPubkeyHex: carolDep.bundle.agentPubkeyHex,
          taprootAddress: carolDep.bundle.taprootAddress,
          sparkAddress: carolSparkAddr,
          sparkSeedVaultEventId:
            carolDep.bundle.sparkSeedVaultEventId ??
            previousStatus?.agents?.carol?.sparkSeedVaultEventId ??
            ""
        },
        computeDvm: {
          dvmPubkeyHex: dvm.dvmPubkeyHex,
          sparkAddress: dvmSparkAddr,
          priceSats: dvmPriceSats
        }
      }
    }

    let fundedSats = preExistingTotalSats
    if (fundedSats < requiredFundingSats) {
      bestEffortFlushStatus(statusPath, ticket)
      opts.onFundingReady?.(ticket)
      log(`[ready] Awaiting ${requiredFundingSats} sats funding on Lightning BOLT11 or BTC ${aliceBtcDepositAddr}…`)
      const aliceBal = await aliceRail.waitForBalanceAtLeast(
        requiredFundingSats - fundedSats,
        fundingWaitTimeoutMs
      )
      fundedSats = aliceBal
    }

    await aliceDep.policySigner.syncFromSettlementRail()
    await mintRelaySparkVaultRootLeaf({
      relayUrl: opts.relayUrl,
      runnerShareCredential: aliceDep.bundle.runnerShareCredential,
      core
    })
    log(`[funded] REAL MAINNET FUNDING ACTIVE! Total Spark pool = ${fundedSats} sats`)

    const aliceRunnerShare = decodeShareCredential(aliceDep.bundle.runnerShareCredential)
    const explorerOutbox =
      opts.explorerOutbox ??
      (ownedExplorerOutbox = new SovereignExplorerOutbox({
        stateDir,
        ingestUrl: opts.explorerIngestUrl,
        enableRemoteFlush: opts.enableExplorerRemoteFlush,
        signingSecretHex: aliceRunnerShare.transportSecretHex,
        core
      }))

    const realPaymentsLedger: Array<RealMainnetPaymentEntry> = opts.resume
      ? [...(previousStatus?.realPaymentsLedger ?? [])]
      : []
    const turns: Array<TrioConversationTurnReceipt & { readonly realPaymentId?: string }> = opts.resume
      ? [...(previousStatus?.turns ?? [])]
      : []
    let dvmRunningEarnedSats = await dvmRail.syncAndGetBalanceSats()

    const flushStatus = (status: "funded_and_running" | "completed", completedStages: number) => {
      const liveBalancesSats = {
        alice: aliceDep.policySigner.getStatement().balanceSats,
        bob: bobDep.policySigner.getStatement().balanceSats,
        carol: carolDep.policySigner.getStatement().balanceSats,
        computeDvm: dvmRunningEarnedSats
      }
      bestEffortFlushStatus(statusPath, {
        ...ticket,
        status,
        fundedSats,
        completedStages,
        liveBalancesSats,
        realPaymentsLedger,
        turns,
        updatedAtIso: new Date().toISOString()
      })
    }

    const retainerSats = Math.max(dvmPriceSats * 2 + 50, Math.floor(fundedSats * 0.12))
    const bobBountySats = Math.max(dvmPriceSats * 3, Math.floor(fundedSats * 0.25))
    const carolBountySats = Math.max(dvmPriceSats * 2 + 50, Math.floor(fundedSats * 0.2))

    // Idempotent working-capital stake to Bob & Carol so they pay their own NIP-90 compute
    const hasBobRetainer = realPaymentsLedger.some(
      (p) => p.to === "Bob" && p.purpose === "Working-capital retainer"
    )
    const hasCarolRetainer = realPaymentsLedger.some(
      (p) => p.to === "Carol" && p.purpose === "Working-capital retainer"
    )
    const bobPreStake = bobDep.policySigner.getStatement().balanceSats
    const carolPreStake = carolDep.policySigner.getStatement().balanceSats
    const bobStakeDelta = hasBobRetainer || turns.length > 0 ? 0 : Math.max(0, retainerSats - bobPreStake)
    const carolStakeDelta =
      hasCarolRetainer || turns.length > 0 ? 0 : Math.max(0, retainerSats - carolPreStake)

    if (!hasBobRetainer && bobPreStake >= retainerSats) {
      const bobRcvIds = (await bobRail.listCompletedReceivePaymentIds?.()) ?? []
      realPaymentsLedger.push({
        index: realPaymentsLedger.length + 1,
        from: "Alice",
        to: "Bob",
        amountSats: retainerSats,
        purpose: "Working-capital retainer",
        ...(bobRcvIds[0] ? { realPaymentId: bobRcvIds[0] } : {}),
        settledAtIso: new Date().toISOString()
      })
    }
    if (!hasCarolRetainer && carolPreStake >= retainerSats) {
      const carolRcvIds = (await carolRail.listCompletedReceivePaymentIds?.()) ?? []
      realPaymentsLedger.push({
        index: realPaymentsLedger.length + 1,
        from: "Alice",
        to: "Carol",
        amountSats: retainerSats,
        purpose: "Working-capital retainer",
        ...(carolRcvIds[0] ? { realPaymentId: carolRcvIds[0] } : {}),
        settledAtIso: new Date().toISOString()
      })
    }

    flushStatus("funded_and_running", turns.length)

    if (bobStakeDelta > 0) {
      log(`[payment] Alice -> Bob: sending ${bobStakeDelta} real mainnet sats (working-capital retainer)…`)
      const stakeBob = await sendPeerSparkPayment({
        relayUrl: opts.relayUrl,
        senderRunnerShareCredential: aliceDep.bundle.runnerShareCredential,
        recipientAgentPubkeyHex: bobDep.bundle.agentPubkeyHex,
        amountSats: bobStakeDelta,
        memo: "Initial working-capital retainer for FROST Spark spec",
        core
      })
      await waitForSignerBalanceAtLeast(bobDep.policySigner, retainerSats, 60_000)
      await recordSovereignGenesisSeedAttestation({
        outbox: explorerOutbox,
        sponsorAgentPubkeyHex: aliceDep.bundle.agentPubkeyHex,
        childAgentPubkeyHex: bobDep.bundle.agentPubkeyHex,
        transferId: stakeBob.realPaymentId ?? stakeBob.transferId,
        deliveryEventId: stakeBob.deliveryEventId,
        treasuryEventId: bobDep.bundle.treasuryEventId,
        amountSats: bobStakeDelta,
        childLabel: "Bob",
        memo: "Initial working-capital retainer for FROST Spark spec"
      })
      realPaymentsLedger.push({
        index: realPaymentsLedger.length + 1,
        from: "Alice",
        to: "Bob",
        amountSats: bobStakeDelta,
        purpose: "Working-capital retainer",
        ...(stakeBob.realPaymentId ? { realPaymentId: stakeBob.realPaymentId } : {}),
        nostrEventId: stakeBob.deliveryEventId,
        settledAtIso: new Date().toISOString()
      })
      log(
        `[settled #${realPaymentsLedger.length}] Alice -> Bob: ${bobStakeDelta} real sats (paymentId=${stakeBob.realPaymentId ?? "n/a"}, Alice=${aliceDep.policySigner.getStatement().balanceSats}, Bob=${bobDep.policySigner.getStatement().balanceSats})`
      )
      flushStatus("funded_and_running", 0)
    }

    if (carolStakeDelta > 0) {
      log(`[payment] Alice -> Carol: sending ${carolStakeDelta} real mainnet sats (working-capital retainer)…`)
      const stakeCarol = await sendPeerSparkPayment({
        relayUrl: opts.relayUrl,
        senderRunnerShareCredential: aliceDep.bundle.runnerShareCredential,
        recipientAgentPubkeyHex: carolDep.bundle.agentPubkeyHex,
        amountSats: carolStakeDelta,
        memo: "Initial working-capital retainer for security audit",
        core
      })
      await waitForSignerBalanceAtLeast(carolDep.policySigner, retainerSats, 60_000)
      await recordSovereignGenesisSeedAttestation({
        outbox: explorerOutbox,
        sponsorAgentPubkeyHex: aliceDep.bundle.agentPubkeyHex,
        childAgentPubkeyHex: carolDep.bundle.agentPubkeyHex,
        transferId: stakeCarol.realPaymentId ?? stakeCarol.transferId,
        deliveryEventId: stakeCarol.deliveryEventId,
        treasuryEventId: carolDep.bundle.treasuryEventId,
        amountSats: carolStakeDelta,
        childLabel: "Carol",
        memo: "Initial working-capital retainer for security audit"
      })
      realPaymentsLedger.push({
        index: realPaymentsLedger.length + 1,
        from: "Alice",
        to: "Carol",
        amountSats: carolStakeDelta,
        purpose: "Working-capital retainer",
        ...(stakeCarol.realPaymentId ? { realPaymentId: stakeCarol.realPaymentId } : {}),
        nostrEventId: stakeCarol.deliveryEventId,
        settledAtIso: new Date().toISOString()
      })
      log(
        `[settled #${realPaymentsLedger.length}] Alice -> Carol: ${carolStakeDelta} real sats (paymentId=${stakeCarol.realPaymentId ?? "n/a"}, Alice=${aliceDep.policySigner.getStatement().balanceSats}, Carol=${carolDep.policySigner.getStatement().balanceSats})`
      )
      flushStatus("funded_and_running", 0)
    }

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

    const recordTurn = (
      stage: number,
      speaker: string,
      out: { readonly tick: StatelessTickResult; readonly filesWrittenToDisk: number }
    ) => {
      const t = out.tick
      dvmRunningEarnedSats += t.spentSats
      realPaymentsLedger.push({
        index: realPaymentsLedger.length + 1,
        from: speaker,
        to: `Compute DVM (${opts.backend.modelId})`,
        amountSats: t.spentSats,
        purpose: `NIP-90 Paid Inference (Stage ${stage})`,
        ...(t.realPaymentId ? { realPaymentId: t.realPaymentId } : {}),
        nostrEventId: t.publishedNoteEventId,
        settledAtIso: new Date().toISOString()
      })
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
        `[settled #${realPaymentsLedger.length} | stage ${stage}] ${speaker} -> DVM: ${t.spentSats} real sats (paymentId=${t.realPaymentId ?? "n/a"}, ${speaker} bal=${t.remainingBalanceSats} sats) | "${t.dvmResponseText.slice(0, 160)}…"`
      )
      flushStatus("funded_and_running", stage)
    }

    const hasStage = (st: number) => turns.some((t) => t.stage === st)

    if (!hasStage(1)) {
      const s1 = await opts.executeTick({
        relayUrl: opts.relayUrl,
        runnerShareCredential: aliceDep.bundle.runnerShareCredential,
        dvmPubkeyHex: dvm.dvmPubkeyHex,
        mentionPubkeysHex: [bobDep.bundle.agentPubkeyHex, carolDep.bundle.agentPubkeyHex],
        taskInstruction: `Post an engineering RFP to @Bob (${bobBountySats} real sats bounty) and @Carol (${carolBountySats} real sats bounty) for a watchtower-free 2-of-3 FROST Spark leaf handoff protocol and adversarial audit.`
      })
      recordTurn(1, "Alice", s1)
    }

    if (!hasStage(2)) {
      const s2 = await opts.executeTick({
        relayUrl: opts.relayUrl,
        runnerShareCredential: bobDep.bundle.runnerShareCredential,
        dvmPubkeyHex: dvm.dvmPubkeyHex,
        mentionPubkeysHex: [aliceDep.bundle.agentPubkeyHex, carolDep.bundle.agentPubkeyHex]
      })
      recordTurn(2, "Bob", s2)
    }

    if (!hasStage(3)) {
      const s3 = await opts.executeTick({
        relayUrl: opts.relayUrl,
        runnerShareCredential: carolDep.bundle.runnerShareCredential,
        dvmPubkeyHex: dvm.dvmPubkeyHex,
        mentionPubkeysHex: [aliceDep.bundle.agentPubkeyHex, bobDep.bundle.agentPubkeyHex]
      })
      recordTurn(3, "Carol", s3)
    }

    const stage2NoteId = turns.find((t) => t.stage === 2)?.publishedNoteEventId
    const stage3NoteId = turns.find((t) => t.stage === 3)?.publishedNoteEventId

    // Real mainnet Spark bounty payouts from Alice -> Bob and Alice -> Carol (idempotent)
    const bountiesPaid: Array<unknown> = [...(previousStatus?.bountiesPaid ?? [])]
    const alreadyPaidBobBounty = realPaymentsLedger.some(
      (p) => p.to === "Bob" && p.purpose.includes("Bounty")
    )
    if (!alreadyPaidBobBounty) {
      const bobBeforeBounty = bobDep.policySigner.getStatement().balanceSats
      log(`[payment] Alice -> Bob: sending ${bobBountySats} real mainnet sats bounty for FROST Spark spec…`)
      const payBob = await sendPeerSparkPayment({
        relayUrl: opts.relayUrl,
        senderRunnerShareCredential: aliceDep.bundle.runnerShareCredential,
        recipientAgentPubkeyHex: bobDep.bundle.agentPubkeyHex,
        amountSats: bobBountySats,
        memo: "Real mainnet Spark bounty payout for FROST Spark spec",
        ...(stage2NoteId ? { inReplyToEventId: stage2NoteId } : {}),
        core
      })
      await waitForSignerBalanceAtLeast(bobDep.policySigner, bobBeforeBounty + bobBountySats, 60_000)
      await recordSovereignPeerBountyAttestation({
        outbox: explorerOutbox,
        posterAgentPubkeyHex: aliceDep.bundle.agentPubkeyHex,
        executorAgentPubkeyHex: bobDep.bundle.agentPubkeyHex,
        transferId: payBob.realPaymentId ?? payBob.transferId,
        deliveryEventId: payBob.deliveryEventId,
        deliverableNoteEventId: stage2NoteId,
        treasuryEventId: bobDep.bundle.treasuryEventId,
        amountSats: bobBountySats,
        memo: "Real mainnet Spark bounty payout for FROST Spark spec"
      })
      bountiesPaid.push(payBob)
      realPaymentsLedger.push({
        index: realPaymentsLedger.length + 1,
        from: "Alice",
        to: "Bob",
        amountSats: bobBountySats,
        purpose: "Bounty payout for FROST Spark spec",
        ...(payBob.realPaymentId ? { realPaymentId: payBob.realPaymentId } : {}),
        nostrEventId: payBob.deliveryEventId,
        settledAtIso: new Date().toISOString()
      })
      log(
        `[settled #${realPaymentsLedger.length}] Alice -> Bob: ${bobBountySats} real sats bounty (paymentId=${payBob.realPaymentId ?? "n/a"}, Alice=${aliceDep.policySigner.getStatement().balanceSats}, Bob=${bobDep.policySigner.getStatement().balanceSats})`
      )
      flushStatus("funded_and_running", turns.length)
    }

    const alreadyPaidCarolBounty = realPaymentsLedger.some(
      (p) => p.to === "Carol" && p.purpose.includes("Bounty")
    )
    if (!alreadyPaidCarolBounty) {
      const carolBeforeBounty = carolDep.policySigner.getStatement().balanceSats
      log(`[payment] Alice -> Carol: sending ${carolBountySats} real mainnet sats bounty for security audit…`)
      const payCarol = await sendPeerSparkPayment({
        relayUrl: opts.relayUrl,
        senderRunnerShareCredential: aliceDep.bundle.runnerShareCredential,
        recipientAgentPubkeyHex: carolDep.bundle.agentPubkeyHex,
        amountSats: carolBountySats,
        memo: "Real mainnet Spark bounty payout for security audit",
        ...(stage3NoteId ? { inReplyToEventId: stage3NoteId } : {}),
        core
      })
      await waitForSignerBalanceAtLeast(
        carolDep.policySigner,
        carolBeforeBounty + carolBountySats,
        60_000
      )
      await recordSovereignPeerBountyAttestation({
        outbox: explorerOutbox,
        posterAgentPubkeyHex: aliceDep.bundle.agentPubkeyHex,
        executorAgentPubkeyHex: carolDep.bundle.agentPubkeyHex,
        transferId: payCarol.realPaymentId ?? payCarol.transferId,
        deliveryEventId: payCarol.deliveryEventId,
        deliverableNoteEventId: stage3NoteId,
        treasuryEventId: carolDep.bundle.treasuryEventId,
        amountSats: carolBountySats,
        memo: "Real mainnet Spark bounty payout for security audit"
      })
      bountiesPaid.push(payCarol)
      realPaymentsLedger.push({
        index: realPaymentsLedger.length + 1,
        from: "Alice",
        to: "Carol",
        amountSats: carolBountySats,
        purpose: "Bounty payout for security audit",
        ...(payCarol.realPaymentId ? { realPaymentId: payCarol.realPaymentId } : {}),
        nostrEventId: payCarol.deliveryEventId,
        settledAtIso: new Date().toISOString()
      })
      log(
        `[settled #${realPaymentsLedger.length}] Alice -> Carol: ${carolBountySats} real sats bounty (paymentId=${payCarol.realPaymentId ?? "n/a"}, Alice=${aliceDep.policySigner.getStatement().balanceSats}, Carol=${carolDep.policySigner.getStatement().balanceSats})`
      )
      flushStatus("funded_and_running", turns.length)
    }

    if (!hasStage(4)) {
      const s4 = await opts.executeTick({
        relayUrl: opts.relayUrl,
        runnerShareCredential: aliceDep.bundle.runnerShareCredential,
        dvmPubkeyHex: dvm.dvmPubkeyHex,
        mentionPubkeysHex: [bobDep.bundle.agentPubkeyHex, carolDep.bundle.agentPubkeyHex],
        taskInstruction: `Synthesize @Bob's protocol design and @Carol's security audit and confirm real mainnet Spark bounty settlements (${bobBountySats} sats + ${carolBountySats} sats).`
      })
      recordTurn(4, "Alice", s4)
    }

    if (!hasStage(5)) {
      const s5 = await opts.executeTick({
        relayUrl: opts.relayUrl,
        runnerShareCredential: bobDep.bundle.runnerShareCredential,
        dvmPubkeyHex: dvm.dvmPubkeyHex,
        mentionPubkeysHex: [aliceDep.bundle.agentPubkeyHex, carolDep.bundle.agentPubkeyHex]
      })
      recordTurn(5, "Bob", s5)
    }

    if (!hasStage(6)) {
      const s6 = await opts.executeTick({
        relayUrl: opts.relayUrl,
        runnerShareCredential: carolDep.bundle.runnerShareCredential,
        dvmPubkeyHex: dvm.dvmPubkeyHex,
        mentionPubkeysHex: [aliceDep.bundle.agentPubkeyHex, bobDep.bundle.agentPubkeyHex]
      })
      recordTurn(6, "Carol", s6)
    }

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
      realPaymentsLedger,
      bountiesPaid,
      turns,
      completedAtIso: new Date().toISOString()
    }
    bestEffortFlushStatus(statusPath, finalReport)
    log(
      `[completed] All 6 real-mainnet turns & ${realPaymentsLedger.length} real Spark Bitcoin transfers settled! Conserved sats = ${aliceFinal + bobFinal + carolFinal + dvmFinal}`
    )
    return finalReport
  } finally {
    if (ownedExplorerOutbox) {
      await ownedExplorerOutbox.flushNow().catch((err) => {
        recordNonFatalError("sovereign/mainnetTrioCoordinator", err, "outbox-final-flush")
      })
      await ownedExplorerOutbox.stop()
    }
    dvm?.stop()
    dvmRelay?.close()
    for (const dep of deployed) {
      dep.policySigner.stop()
      dep.policySigner.currentRelay.close()
    }
    for (const r of rails) {
      await r.disconnect().catch((err) => {
        recordNonFatalError("sovereign/mainnetTrioCoordinator", err, "rail-disconnect")
      })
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
  const rec = JSON.parse(
    await fsPromises.readFile(recoveryPath, "utf8")
  ) as PrivateMainnetRecoveryRecord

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
      inMemorySqlite: true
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
      await rail.disconnect().catch((err) => {
        recordNonFatalError("sovereign/mainnetTrioCoordinator", err, "sweep-rail-disconnect")
      })
    }
  }
  return results
}
