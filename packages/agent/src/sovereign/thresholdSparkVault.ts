import crypto from "node:crypto"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { BifrostNode } from "./bifrostNode.ts"
import {
  bytesToHex,
  decodeGroupCredential,
  decodeShareCredential,
  sha256Bytes,
  type SignedNostrEvent
} from "./credentials.ts"
import { isLocalLoopbackRelay, resolveNostrRelayTarget } from "./multiRelayPool.ts"
import type { NostrRelayTarget } from "./nostrRelayClient.ts"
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
import type { SovereignAgentProfilePayload } from "./sovereignAgent.ts"
import { SovereignCoreEngine } from "./sovereignCoreWasm.ts"

export { computeSparkRefundBranchSighash }

/** NIP-VAULT local/loopback threshold-encrypted Spark tree vault event kind (#14727). */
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
  readonly transferLeafSig64Hex: string
  readonly transferSighashHex: string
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

function sha256Hex(text: string): string {
  return bytesToHex(sha256Bytes(text))
}

function newestVaultEvent(events: ReadonlyArray<SignedNostrEvent>): SignedNostrEvent | null {
  if (events.length === 0) return null
  return [...events].sort((a, b) =>
    b.created_at !== a.created_at ? b.created_at - a.created_at : b.id.localeCompare(a.id)
  )[0]!
}

function relayAllowsNipVaultWrite(relayUrls: ReadonlyArray<string>): boolean {
  return relayUrls.length > 0 && relayUrls.every((u) => isLocalLoopbackRelay(u))
}

export async function mintRelaySparkVaultRootLeaf(opts: {
  readonly relayUrl: NostrRelayTarget
  readonly runnerShareCredential: string
  readonly depositTxid?: string
  readonly initialTimelockBlocks?: number
  readonly core?: SovereignCoreEngine
}): Promise<{ readonly vaultEventId: string; readonly vaultState: SparkVaultStateV1 }> {
  const core = opts.core ?? SovereignCoreEngine.loadSync()
  const share = decodeShareCredential(opts.runnerShareCredential)
  const { relay, owned } = await resolveNostrRelayTarget(opts.relayUrl, core, {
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

    const urls = relay.relayUrls ?? [relay.relayUrl]
    if (!relayAllowsNipVaultWrite(urls)) {
      return { vaultEventId: `local-only:${treasury.currentUtxoId}`, vaultState }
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
    if (owned) relay.close()
  }
}

export interface ExpectedTreasuryHint {
  readonly stalePrevUtxoId: string
  readonly currentUtxoId: string
  readonly balanceSats: number
}

export async function transferSparkLeafStateless(opts: {
  readonly relayUrl: NostrRelayTarget
  readonly runnerShareCredential: string
  readonly runnerNode?: BifrostNode
  readonly recipientAddress: string
  readonly amountSats: number
  readonly feeSats?: number
  readonly reason?: string
  readonly customProofJson?: string
  readonly expectedTreasuryHint?: ExpectedTreasuryHint | undefined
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
  const { relay, owned } = await resolveNostrRelayTarget(opts.relayUrl, core, {
    authSecretHex: share.transportSecretHex
  })

  const borrowedNode = Boolean(opts.runnerNode)
  let node: BifrostNode | null = opts.runnerNode ?? null
  try {
    const urls = relay.relayUrls ?? [relay.relayUrl]
    const canUseRelayVault = relayAllowsNipVaultWrite(urls)
    const [profEvs, treasEvs, vaultEvs] = await Promise.all([
      relay.queryEvents([{ authors: [share.agentPubkeyHex], kinds: [SOV_KIND_PROFILE] }]),
      relay.queryEvents([{ kinds: [SOV_KIND_TREASURY], "#p": [share.agentPubkeyHex] }]),
      canUseRelayVault
        ? relay.queryEvents([
            { authors: [share.agentPubkeyHex], kinds: [SOV_KIND_SPARK_VAULT], "#d": ["spark-vault"] }
          ])
        : Promise.resolve([] as ReadonlyArray<SignedNostrEvent>)
    ])
    const profEv = newestVaultEvent(profEvs)
    const treasEv = newestVaultEvent(treasEvs)
    const vaultEv = newestVaultEvent(vaultEvs)
    if (!profEv || !treasEv) {
      throw new Error("Missing profile or treasury statement on relay")
    }

    const profile = JSON.parse(profEv.content) as SovereignAgentProfilePayload
    const relayTreasury = JSON.parse(treasEv.content) as SovereignTreasuryStatementV2
    const treasury: SovereignTreasuryStatementV2 =
      opts.expectedTreasuryHint &&
      relayTreasury.currentUtxoId === opts.expectedTreasuryHint.stalePrevUtxoId
        ? {
            ...relayTreasury,
            currentUtxoId: opts.expectedTreasuryHint.currentUtxoId,
            balanceSats: opts.expectedTreasuryHint.balanceSats
          }
        : relayTreasury
    const group = decodeGroupCredential(profile.groupCredential)
    const policyIdx = profile.policySignerIndex

    if (!node) {
      node = new BifrostNode({ core, relay, group, share })
      node.start()
    }

    let prevVault: SparkVaultStateV1
    if (vaultEv && canUseRelayVault) {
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
          reason: opts.reason ?? "spark_leaf_transfer",
          ...(opts.customProofJson ? { customProofJson: opts.customProofJson } : {})
        }
      }
    })
    const receiptJson = spendSig.treasuryReceiptsJson[0]
    if (!receiptJson) {
      throw new Error("Policy signer did not emit treasury receipt for Spark transfer")
    }
    const policyReceiptEvent = JSON.parse(receiptJson) as SignedNostrEvent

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

    let updatedVaultEventId = `local-only:${transferId}`
    if (canUseRelayVault) {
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
      updatedVaultEventId = nextVaultEv.id
    }

    return {
      transferPackage,
      spendIntent,
      nextTimelockBlocks: nextTimelock,
      senderProfile: profile,
      updatedVaultState,
      updatedVaultEventId
    }
  } finally {
    if (!borrowedNode) {
      node?.stop()
    }
    if (owned) relay.close()
  }
}

export async function sendPeerSparkPayment(opts: {
  readonly relayUrl: NostrRelayTarget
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
  const { relay, owned } = await resolveNostrRelayTarget(opts.relayUrl, core, {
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
      relayUrl: relay,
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
    } catch (err) {
      recordNonFatalError("sovereign/thresholdSparkVault", err, "parse-receipt-metadata")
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
    if (owned) relay.close()
  }
}
