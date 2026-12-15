import crypto from "node:crypto"
import { BifrostNode } from "./bifrostNode.ts"
import {
  bytesToHex,
  decodeGroupCredential,
  decodeShareCredential,
  sha256Bytes,
  type SignedNostrEvent
} from "./credentials.ts"
import { NostrRelayClient } from "./nostrRelayClient.ts"
import {
  computeSovereignTaprootSighash,
  computeSparkRefundBranchSighash,
  SOV_KIND_PROFILE,
  SOV_KIND_SPARK_DELIVERY,
  SOV_KIND_TREASURY,
  type SovereignSparkDeliveryPayload,
  type SovereignTaprootSpendIntent,
  type SovereignTreasuryReceiptV2,
  type SovereignTreasuryStatementV2
} from "./policyTreasurySigner.ts"

export { computeSparkRefundBranchSighash }
import type { SovereignAgentProfilePayload } from "./sovereignAgent.ts"
import { SovereignCoreEngine } from "./sovereignCoreWasm.ts"

/** NIP-VAULT relay-stored threshold-encrypted Spark tree vault event kind (#14727). */
export const SOV_KIND_SPARK_VAULT = 38005

export interface SparkTreeLeaf {
  readonly leafId: string
  readonly parentTxid: string
  readonly vout: number
  readonly valueSats: number
  readonly taprootPubkeyHex: string
  readonly taprootAddress: string
  readonly timelockBlocks: number
  readonly status: "unspent" | "transferred"
}

export interface SignedSparkTransferPackage {
  readonly schema: "openagents.spark-frost-transfer.v1"
  readonly transferId: string
  readonly sourceLeafId: string
  readonly recipientSparkOrTaprootAddr: string
  readonly amountSats: number
  readonly feeSats: number
  readonly changeLeaf?: SparkTreeLeaf
  /** 64-byte BIP-340 Schnorr signature over the Spark leaf transfer sighash (2-of-3 FROST). */
  readonly transferLeafSig64Hex: string
  readonly transferSighashHex: string
  /** 64-byte BIP-340 Schnorr signature over the decremented-timelock refund branch (2-of-3 FROST). */
  readonly refundBranchSig64Hex: string
  readonly refundSighashHex: string
  readonly policyReceiptEvent: SignedNostrEvent
  readonly createdAtSec: number
}

export interface SparkVaultStateV1 {
  readonly schema: "openagents.spark-vault-state.v1"
  readonly revision: number
  readonly agentPubkeyHex: string
  readonly taprootAddress: string
  readonly leaves: ReadonlyArray<SparkTreeLeaf>
  readonly transfers: ReadonlyArray<SignedSparkTransferPackage>
  readonly updatedAtSec: number
}

function newestVaultEvent(events: ReadonlyArray<SignedNostrEvent>): SignedNostrEvent | null {
  if (events.length === 0) return null
  return [...events].sort((a, b) =>
    b.created_at !== a.created_at ? b.created_at - a.created_at : b.id.localeCompare(a.id)
  )[0]!
}

/**
 * Initializes and seals a threshold-encrypted `NIP-VAULT` Spark tree leaf vault (`kind: 38005`)
 * onto a Nostr relay using 2-of-3 Bifrost ECDH + 2-of-3 FROST Nostr signing.
 * Zero Breez single-mnemonic SDK or local SQLite database is used.
 */
export async function mintRelaySparkVaultRootLeaf(opts: {
  readonly relayUrl: string
  readonly runnerShareCredential: string
  readonly depositTxid?: string
  readonly initialTimelockBlocks?: number
  readonly core?: SovereignCoreEngine
}): Promise<{ readonly vaultEventId: string; readonly vaultState: SparkVaultStateV1 }> {
  const core = opts.core ?? SovereignCoreEngine.loadSync()
  const share = decodeShareCredential(opts.runnerShareCredential)
  const relay = await NostrRelayClient.connect(opts.relayUrl, core, {
    authSecretHex: share.transportSecretHex
  })

  let node: BifrostNode | null = null
  try {
    const [profEvs, treasEvs] = await Promise.all([
      relay.queryEvents([{ authors: [share.agentPubkeyHex], kinds: [SOV_KIND_PROFILE] }]),
      relay.queryEvents([{ kinds: [SOV_KIND_TREASURY], "#p": [share.agentPubkeyHex] }])
    ])
    const profEv = newestVaultEvent(profEvs)
    const treasEv = newestVaultEvent(treasEvs)
    if (!profEv || !treasEv) {
      throw new Error("Missing Sovereign Agent profile or treasury statement on relay")
    }
    const profile = JSON.parse(profEv.content) as SovereignAgentProfilePayload
    const treasury = JSON.parse(treasEv.content) as SovereignTreasuryStatementV2
    const group = decodeGroupCredential(profile.groupCredential)

    node = new BifrostNode({ core, relay, group, share })
    node.start()

    const nowSec = Math.floor(Date.now() / 1000)
    const rootLeaf: SparkTreeLeaf = {
      leafId: treasury.currentUtxoId,
      parentTxid: opts.depositTxid ?? sha256Hex(`deposit:${share.agentPubkeyHex}`),
      vout: 0,
      valueSats: treasury.balanceSats,
      taprootPubkeyHex: profile.taprootPubkeyHex,
      taprootAddress: profile.taprootAddress,
      timelockBlocks: opts.initialTimelockBlocks ?? 1_000,
      status: "unspent"
    }

    const vaultState: SparkVaultStateV1 = {
      schema: "openagents.spark-vault-state.v1",
      revision: 1,
      agentPubkeyHex: share.agentPubkeyHex,
      taprootAddress: profile.taprootAddress,
      leaves: [rootLeaf],
      transfers: [],
      updatedAtSec: nowSec
    }

    const sealed = await node.thresholdEncryptNip44({
      peerPubkeyX32Hex: share.agentPubkeyHex,
      plaintext: JSON.stringify(vaultState),
      peerIndices: [profile.policySignerIndex],
      purpose: "nip_vault_spark"
    })
    const vaultEv = await node.thresholdSignNostrEvent(
      {
        created_at: nowSec,
        kind: SOV_KIND_SPARK_VAULT,
        tags: [
          ["d", "spark-vault"],
          ["encrypted", "nip44-frostr-vault-v1"],
          ["revision", "1"]
        ],
        content: sealed
      },
      [profile.policySignerIndex]
    )
    const pub = await relay.publishEvent(vaultEv)
    if (!pub.accepted) {
      throw new Error(`Relay rejected NIP-VAULT Spark event: ${pub.message}`)
    }
    return { vaultEventId: vaultEv.id, vaultState }
  } finally {
    node?.stop()
    relay.close()
  }
}

/**
 * Stateless off-chain Spark leaf transfer signed directly with 2-of-3 FROST Bifrost shares
 * and persisted back into the relay's `NIP-VAULT` (`kind: 38005`) ciphertext (#14727):
 * 1. Fetches & Bifrost-decrypts `kind: 38005` `SparkVaultStateV1` in RAM (zero local files).
 * 2. Selects an unspent Spark leaf, co-signs the BIP-341 Taproot leaf spend (`taproot_spend`)
 *    under Share 2's `#authority` `sov_core_treasury_reserve_admit` policy, AND co-signs the
 *    decremented-timelock Spark refund branch (`spark_refund_branch`) via 2-of-3 FROST.
 * 3. Updates the leaf set (marking spent + minting change leaf if `changeSats > 0`),
 *    threshold-encrypts the updated `NIP-VAULT` state, and publishes to the relay.
 */
export async function transferSparkLeafStateless(opts: {
  readonly relayUrl: string
  readonly runnerShareCredential: string
  readonly recipientAddress: string
  readonly amountSats: number
  readonly feeSats?: number
  readonly reason?: string
  readonly core?: SovereignCoreEngine
  }): Promise<{
  readonly transferPackage: SignedSparkTransferPackage
  readonly spendIntent: SovereignTaprootSpendIntent
  readonly nextTimelockBlocks: number
  readonly senderProfile: SovereignAgentProfilePayload
  readonly updatedVaultState: SparkVaultStateV1
  readonly updatedVaultEventId: string
}> {
  const core = opts.core ?? SovereignCoreEngine.loadSync()
  const feeSats = opts.feeSats ?? 0
  const share = decodeShareCredential(opts.runnerShareCredential)
  const relay = await NostrRelayClient.connect(opts.relayUrl, core, {
    authSecretHex: share.transportSecretHex
  })

  let node: BifrostNode | null = null
  try {
    const [profEvs, treasEvs, vaultEvs] = await Promise.all([
      relay.queryEvents([{ authors: [share.agentPubkeyHex], kinds: [SOV_KIND_PROFILE] }]),
      relay.queryEvents([{ kinds: [SOV_KIND_TREASURY], "#p": [share.agentPubkeyHex] }]),
      relay.queryEvents([
        { authors: [share.agentPubkeyHex], kinds: [SOV_KIND_SPARK_VAULT], "#d": ["spark-vault"] }
      ])
    ])
    const profEv = newestVaultEvent(profEvs)
    const treasEv = newestVaultEvent(treasEvs)
    const vaultEv = newestVaultEvent(vaultEvs)
    if (!profEv || !treasEv) {
      throw new Error("Missing profile or treasury statement on relay")
    }

    const profile = JSON.parse(profEv.content) as SovereignAgentProfilePayload
    const treasury = JSON.parse(treasEv.content) as SovereignTreasuryStatementV2
    const group = decodeGroupCredential(profile.groupCredential)
    const policyIdx = profile.policySignerIndex

    node = new BifrostNode({ core, relay, group, share })
    node.start()

    let prevVault: SparkVaultStateV1
    if (vaultEv) {
      const decrypted = await node.thresholdDecryptNip44({
        peerPubkeyX32Hex: share.agentPubkeyHex,
        payload: vaultEv.content,
        peerIndices: [policyIdx],
        purpose: "nip_vault_spark"
      })
      prevVault = JSON.parse(decrypted) as SparkVaultStateV1
    } else {
      prevVault = {
        schema: "openagents.spark-vault-state.v1",
        revision: 0,
        agentPubkeyHex: share.agentPubkeyHex,
        taprootAddress: profile.taprootAddress,
        leaves: [],
        transfers: [],
        updatedAtSec: Math.floor(Date.now() / 1000)
      }
    }

    // Reconcile active leaf with authoritative Share 2 treasury UTXO/balance (e.g. after NIP-90 compute spends or incoming Spark credits)
    let reconciledLeaves = [...prevVault.leaves]
    let activeLeaf = reconciledLeaves.find(
      (l) => l.status === "unspent" && l.leafId === treasury.currentUtxoId
    )
    if (!activeLeaf) {
      reconciledLeaves = reconciledLeaves.map((l) =>
        l.status === "unspent" ? { ...l, status: "transferred" as const } : l
      )
      activeLeaf = {
        leafId: treasury.currentUtxoId,
        parentTxid: sha256Hex(`reconcile:${treasury.currentUtxoId}`),
        vout: 0,
        valueSats: treasury.balanceSats,
        taprootPubkeyHex: profile.taprootPubkeyHex,
        taprootAddress: profile.taprootAddress,
        timelockBlocks: 1_000,
        status: "unspent"
      }
      reconciledLeaves.push(activeLeaf)
    }
    const changeSats = activeLeaf.valueSats - opts.amountSats - feeSats
    if (changeSats < 0) {
      throw new Error(
        `Spark leaf value ${activeLeaf.valueSats} sats insufficient for ${opts.amountSats}+${feeSats}`
      )
    }

    const transferId = `spark-xfer-${crypto.randomUUID().slice(0, 12)}`
    const spendIntent: SovereignTaprootSpendIntent = {
      purchaseId: transferId,
      prevUtxoId: activeLeaf.leafId,
      inputBalanceSats: activeLeaf.valueSats,
      destination: opts.recipientAddress,
      amountSats: opts.amountSats,
      feeSats,
      changeTaprootAddress: profile.taprootAddress,
      changeSats,
      reason: opts.reason ?? "spark_leaf_transfer"
    }
    const transferSighashHex = computeSovereignTaprootSighash(spendIntent)

    // 1. Co-sign primary Spark leaf spend under Share 2 #authority treasury gate
    const spendSig = await node.thresholdSignDigest({
      msg32Hex: transferSighashHex,
      peerIndices: [policyIdx],
      taprootTweaked: true,
      context: {
        kind: "taproot_spend",
        spendRequest: {
          purchaseId: transferId,
          destination: opts.recipientAddress,
          amountSats: opts.amountSats,
          feeSats,
          reason: opts.reason ?? "spark_leaf_transfer"
        }
      }
    })
    const receiptJson = spendSig.treasuryReceiptsJson[0]
    if (!receiptJson) {
      throw new Error("Policy signer did not emit treasury receipt for Spark transfer")
    }
    const policyReceiptEvent = JSON.parse(receiptJson) as SignedNostrEvent

    // 2. Co-sign decremented-timelock Spark refund branch leaf via 2-of-3 FROST
    const nextTimelock = Math.max(100, activeLeaf.timelockBlocks - 100)
    const refundSighashHex = computeSparkRefundBranchSighash({
      transferId,
      sourceLeafId: activeLeaf.leafId,
      recipient: opts.recipientAddress,
      amountSats: opts.amountSats,
      nextTimelockBlocks: nextTimelock
    })
    const refundSig = await node.thresholdSignDigest({
      msg32Hex: refundSighashHex,
      peerIndices: [policyIdx],
      taprootTweaked: true,
      context: {
        kind: "spark_refund_branch",
        sparkRefundRequest: {
          transferId,
          sourceLeafId: activeLeaf.leafId,
          recipient: opts.recipientAddress,
          amountSats: opts.amountSats,
          nextTimelockBlocks: nextTimelock
        }
      }
    })

    const nextChildLeafId = `utxo:${transferSighashHex.slice(0, 16)}:1`
    const changeLeaf: SparkTreeLeaf | undefined =
      changeSats > 0
        ? {
            leafId: nextChildLeafId,
            parentTxid: transferSighashHex,
            vout: 1,
            valueSats: changeSats,
            taprootPubkeyHex: profile.taprootPubkeyHex,
            taprootAddress: profile.taprootAddress,
            timelockBlocks: nextTimelock,
            status: "unspent"
          }
        : undefined

    const nowAfterSec = Math.max(
      Math.floor(Date.now() / 1000),
      (vaultEv?.created_at ?? 0) + 1
    )
    const transferPackage: SignedSparkTransferPackage = {
      schema: "openagents.spark-frost-transfer.v1",
      transferId,
      sourceLeafId: activeLeaf.leafId,
      recipientSparkOrTaprootAddr: opts.recipientAddress,
      amountSats: opts.amountSats,
      feeSats,
      ...(changeLeaf ? { changeLeaf } : {}),
      transferLeafSig64Hex: spendSig.sig64Hex,
      transferSighashHex,
      refundBranchSig64Hex: refundSig.sig64Hex,
      refundSighashHex,
      policyReceiptEvent,
      createdAtSec: nowAfterSec
    }

    const updatedLeaves: Array<SparkTreeLeaf> = reconciledLeaves.map((l) =>
      l.leafId === activeLeaf.leafId ? { ...l, status: "transferred" as const } : l
    )
    if (changeLeaf) {
      updatedLeaves.push(changeLeaf)
    }

    const updatedVaultState: SparkVaultStateV1 = {
      schema: "openagents.spark-vault-state.v1",
      revision: prevVault.revision + 1,
      agentPubkeyHex: share.agentPubkeyHex,
      taprootAddress: profile.taprootAddress,
      leaves: updatedLeaves,
      transfers: [...prevVault.transfers, transferPackage],
      updatedAtSec: nowAfterSec
    }

    const sealed = await node.thresholdEncryptNip44({
      peerPubkeyX32Hex: share.agentPubkeyHex,
      plaintext: JSON.stringify(updatedVaultState),
      peerIndices: [policyIdx],
      purpose: "nip_vault_spark"
    })
    const nextVaultEv = await node.thresholdSignNostrEvent(
      {
        created_at: nowAfterSec,
        kind: SOV_KIND_SPARK_VAULT,
        tags: [
          ["d", "spark-vault"],
          ["encrypted", "nip44-frostr-vault-v1"],
          ["revision", String(updatedVaultState.revision)]
        ],
        content: sealed
      },
      [policyIdx]
    )
    const pub = await relay.publishEvent(nextVaultEv)
    if (!pub.accepted) {
      throw new Error(`Relay rejected updated NIP-VAULT Spark state: ${pub.message}`)
    }

    return {
      transferPackage,
      spendIntent,
      nextTimelockBlocks: nextTimelock,
      senderProfile: profile,
      updatedVaultState,
      updatedVaultEventId: nextVaultEv.id
    }
  } finally {
    node?.stop()
    relay.close()
  }
}

/**
 * Sends a peer-to-peer 2-of-3 FROST Spark Bitcoin payment from one Sovereign Agent to another
 * over a Nostr relay:
 * 1. Resolves the recipient agent's `bc1p...` Taproot address from its signed `kind: 38000` profile.
 * 2. Executes `transferSparkLeafStateless` (`Share 1 + Share 2` 2-of-3 FROST leaf + refund branch).
 * 3. Threshold-signs and publishes `kind: 3191` (`SOV_KIND_SPARK_DELIVERY`) so the recipient's
 *    Policy Signer verifies both BIP-340 Schnorr signatures and credits the sats immediately.
 */
export async function sendPeerSparkPayment(opts: {
  readonly relayUrl: string
  readonly senderRunnerShareCredential: string
  readonly recipientAgentPubkeyHex: string
  readonly amountSats: number
  readonly memo: string
  readonly inReplyToEventId?: string
  readonly feeSats?: number
  readonly core?: SovereignCoreEngine
}): Promise<{
  readonly deliveryEventId: string
  readonly transferId: string
  readonly senderAgentPubkeyHex: string
  readonly recipientAgentPubkeyHex: string
  readonly recipientTaprootAddress: string
  readonly amountSats: number
  readonly senderRemainingBalanceSats: number
  readonly realPaymentId?: string
}> {
  const core = opts.core ?? SovereignCoreEngine.loadSync()
  const senderShare = decodeShareCredential(opts.senderRunnerShareCredential)
  const relay = await NostrRelayClient.connect(opts.relayUrl, core, {
    authSecretHex: senderShare.transportSecretHex
  })

  let node: BifrostNode | null = null
  try {
    const recProfEvs = await relay.queryEvents([
      { authors: [opts.recipientAgentPubkeyHex], kinds: [SOV_KIND_PROFILE] }
    ])
    const recProfEv = newestVaultEvent(recProfEvs)
    if (!recProfEv) {
      throw new Error(
        `Recipient sovereign agent profile not found on relay for ${opts.recipientAgentPubkeyHex}`
      )
    }
    const recProfile = JSON.parse(recProfEv.content) as SovereignAgentProfilePayload
    const destinationAddress = recProfile.sparkAddress ?? recProfile.taprootAddress

    const xfer = await transferSparkLeafStateless({
      relayUrl: opts.relayUrl,
      runnerShareCredential: opts.senderRunnerShareCredential,
      recipientAddress: destinationAddress,
      amountSats: opts.amountSats,
      feeSats: opts.feeSats ?? 0,
      reason: `peer_spark:${opts.memo.slice(0, 64)}`,
      core
    })

    const senderGroup = decodeGroupCredential(xfer.senderProfile.groupCredential)
    node = new BifrostNode({ core, relay, group: senderGroup, share: senderShare })
    node.start()

    const nowSec = Math.floor(Date.now() / 1000)
    const deliveryPayload: SovereignSparkDeliveryPayload = {
      schema: "openagents.spark-frost-delivery.v1",
      transferId: xfer.transferPackage.transferId,
      senderAgentPubkeyHex: senderShare.agentPubkeyHex,
      senderTaprootPubkeyHex: xfer.senderProfile.taprootPubkeyHex,
      senderTaprootAddress: xfer.senderProfile.taprootAddress,
      recipientAgentPubkeyHex: opts.recipientAgentPubkeyHex,
      recipientTaprootAddress: recProfile.taprootAddress,
      amountSats: opts.amountSats,
      feeSats: xfer.transferPackage.feeSats,
      nextTimelockBlocks: xfer.nextTimelockBlocks,
      memo: opts.memo,
      ...(opts.inReplyToEventId ? { inReplyToEventId: opts.inReplyToEventId } : {}),
      spendIntent: xfer.spendIntent,
      transferLeafSig64Hex: xfer.transferPackage.transferLeafSig64Hex,
      refundBranchSig64Hex: xfer.transferPackage.refundBranchSig64Hex,
      policyReceiptEvent: xfer.transferPackage.policyReceiptEvent,
      deliveredAtSec: nowSec
    }

    const deliveryEv = await node.thresholdSignNostrEvent(
      {
        created_at: nowSec,
        kind: SOV_KIND_SPARK_DELIVERY,
        tags: [
          ["d", xfer.transferPackage.transferId],
          ["p", opts.recipientAgentPubkeyHex],
          ["amount_sats", String(opts.amountSats)],
          ...(opts.inReplyToEventId ? [["e", opts.inReplyToEventId]] : [])
        ],
        content: JSON.stringify(deliveryPayload)
      },
      [xfer.senderProfile.policySignerIndex]
    )
    const pub = await relay.publishEvent(deliveryEv)
    if (!pub.accepted) {
      throw new Error(`Relay rejected Spark delivery event: ${pub.message}`)
    }

    const senderRemainingBalanceSats = xfer.transferPackage.changeLeaf?.valueSats ?? 0
    let realPaymentId: string | undefined
    try {
      const parsedReceipt = JSON.parse(
        xfer.transferPackage.policyReceiptEvent.content
      ) as SovereignTreasuryReceiptV2
      realPaymentId = parsedReceipt.realPaymentId
    } catch {
      // optional receipt metadata
    }
    return {
      deliveryEventId: deliveryEv.id,
      transferId: xfer.transferPackage.transferId,
      senderAgentPubkeyHex: senderShare.agentPubkeyHex,
      recipientAgentPubkeyHex: opts.recipientAgentPubkeyHex,
      recipientTaprootAddress: destinationAddress,
      amountSats: opts.amountSats,
      senderRemainingBalanceSats,
      ...(realPaymentId ? { realPaymentId } : {})
    }
  } finally {
    node?.stop()
    relay.close()
  }
}

function sha256Hex(text: string): string {
  return bytesToHex(sha256Bytes(text))
}
