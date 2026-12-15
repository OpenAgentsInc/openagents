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
  SOV_KIND_TREASURY,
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
      relay.queryEvents([{ authors: [share.agentPubkeyHex], kinds: [SOV_KIND_SPARK_VAULT] }])
    ])
    const profEv = newestVaultEvent(profEvs)
    const treasEv = newestVaultEvent(treasEvs)
    const vaultEv = newestVaultEvent(vaultEvs)
    if (!profEv || !treasEv || !vaultEv) {
      throw new Error("Missing profile, treasury, or NIP-VAULT Spark state on relay")
    }

    const profile = JSON.parse(profEv.content) as SovereignAgentProfilePayload
    const treasury = JSON.parse(treasEv.content) as SovereignTreasuryStatementV2
    const group = decodeGroupCredential(profile.groupCredential)
    const policyIdx = profile.policySignerIndex

    node = new BifrostNode({ core, relay, group, share })
    node.start()

    const decrypted = await node.thresholdDecryptNip44({
      peerPubkeyX32Hex: share.agentPubkeyHex,
      payload: vaultEv.content,
      peerIndices: [policyIdx],
      purpose: "nip_vault_spark"
    })
    const prevVault = JSON.parse(decrypted) as SparkVaultStateV1
    const activeLeaf = prevVault.leaves.find(
      (l) => l.status === "unspent" && l.leafId === treasury.currentUtxoId
    )
    if (!activeLeaf) {
      throw new Error(`No unspent Spark leaf matching treasury UTXO ${treasury.currentUtxoId}`)
    }
    const changeSats = activeLeaf.valueSats - opts.amountSats - feeSats
    if (changeSats < 0) {
      throw new Error(
        `Spark leaf value ${activeLeaf.valueSats} sats insufficient for ${opts.amountSats}+${feeSats}`
      )
    }

    const transferId = `spark-xfer-${crypto.randomUUID().slice(0, 12)}`
    const transferSighashHex = computeSovereignTaprootSighash({
      purchaseId: transferId,
      prevUtxoId: activeLeaf.leafId,
      inputBalanceSats: activeLeaf.valueSats,
      destination: opts.recipientAddress,
      amountSats: opts.amountSats,
      feeSats,
      changeTaprootAddress: profile.taprootAddress,
      changeSats,
      reason: opts.reason ?? "spark_leaf_transfer"
    })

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

    const nowAfterSec = Math.max(Math.floor(Date.now() / 1000), vaultEv.created_at + 1)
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

    const updatedLeaves: Array<SparkTreeLeaf> = prevVault.leaves.map((l) =>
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
      updatedVaultState,
      updatedVaultEventId: nextVaultEv.id
    }
  } finally {
    node?.stop()
    relay.close()
  }
}

function sha256Hex(text: string): string {
  return bytesToHex(sha256Bytes(text))
}
