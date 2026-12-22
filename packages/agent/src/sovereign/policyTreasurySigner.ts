import crypto from "node:crypto"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import {
  computeSettlementAnchorKey,
  mapTraceAttributionToDisclosure,
  resolveKnownSovereignAgent,
  type ExplorerDisclosureLevel,
  type ExplorerProofRef,
  type ExplorerTxKind
} from "@openagentsinc/shared/explorer.ts"
import { createAsyncMutex } from "./asyncRuntime.ts"
import {
  BifrostNode,
  type BifrostSignContext,
  type EcdhAuthorizationVerdict,
  type SignAuthorizationVerdict
} from "./bifrostNode.ts"
import {
  bytesToHex,
  computeNostrEventId,
  decodeGroupCredential,
  decodeShareCredential,
  encodeNpub,
  sha256Bytes,
  type FrostrGroupCredential,
  type FrostrShareCredential,
  type SignedNostrEvent
} from "./credentials.ts"
import { SovereignExplorerOutbox } from "./explorerOutbox.ts"
import { resolveNostrRelayTarget } from "./multiRelayPool.ts"
import type {
  NostrRelayLike,
  NostrRelayTarget,
  NostrSubscriptionHandle
} from "./nostrRelayClient.ts"
import type { SovereignSettlementRail } from "./realSparkRail.ts"
import type { SovereignCoreEngine } from "./sovereignCoreWasm.ts"

/** Addressable Nostr event kinds for Sovereign Agent relay-native records. */
export const SOV_KIND_PROFILE = 38000
export const SOV_KIND_STATE = 38001
export const SOV_KIND_SCHEDULE = 38002
export const SOV_KIND_TREASURY = 38004
export const SOV_KIND_TRAJECTORY = 38030
export const SOV_KIND_SPARK_DELIVERY = 3191

export interface SovereignTreasuryPolicyConfig {
  readonly allowanceSats: number
  readonly perOperationCapSats: number
  readonly feeCeilingSats: number
  readonly reserveFloorSats: number
  readonly warnAtBps: number
  readonly conserveAtBps: number
  readonly startsAtSec: number
  readonly expiresAtSec: number
}

export interface SovereignTaprootSpendIntent {
  readonly purchaseId: string
  readonly prevUtxoId: string
  readonly inputBalanceSats: number
  readonly destination: string
  readonly amountSats: number
  readonly feeSats: number
  readonly changeTaprootAddress: string
  readonly changeSats: number
  readonly reason: string
  readonly dvmJobEventId?: string
}

export interface SovereignTreasuryReceiptV2 {
  readonly schema: "openagents.sovereign-treasury-receipt.v2"
  readonly purchaseId: string
  readonly agentPubkeyHex: string
  readonly taprootPubkeyHex: string
  readonly taprootAddress: string
  readonly destination: string
  readonly amountSats: number
  readonly feeSats: number
  readonly remainingBalanceSats: number
  readonly settledTotalSats: number
  readonly cutoffTier: number
  readonly spendSighashHex: string
  readonly dvmJobEventId?: string
  readonly realPaymentId?: string
  readonly realPreimageHex?: string
  readonly realBitcoinMoved?: boolean
  readonly treasuryStatementEventId?: string
  readonly settledAtSec: number
  readonly policySignerPubkeyHex: string
}

export interface SovereignTreasuryStatementV2 {
  readonly schema: "openagents.sovereign-treasury-statement.v2"
  readonly agentPubkeyHex: string
  readonly taprootPubkeyHex: string
  readonly taprootAddress: string
  readonly sparkAddress?: string
  readonly realBitcoinBacked?: boolean
  readonly currentUtxoId: string
  readonly balanceSats: number
  readonly settledSats: number
  readonly replenishedSats: number
  readonly highestStateVersion?: number
  readonly cutoffTier: number
  readonly revokedShareIndices: ReadonlyArray<number>
  readonly policy: SovereignTreasuryPolicyConfig
  readonly updatedAtSec: number
}

export interface SovereignSparkDeliveryPayload {
  readonly schema: "openagents.spark-frost-delivery.v1"
  readonly transferId: string
  readonly senderAgentPubkeyHex: string
  readonly senderTaprootPubkeyHex: string
  readonly senderTaprootAddress: string
  readonly recipientAgentPubkeyHex: string
  readonly recipientTaprootAddress: string
  readonly amountSats: number
  readonly feeSats: number
  readonly nextTimelockBlocks: number
  readonly memo: string
  readonly inReplyToEventId?: string
  readonly spendIntent: SovereignTaprootSpendIntent
  readonly transferLeafSig64Hex: string
  readonly refundBranchSig64Hex: string
  readonly policyReceiptEvent: SignedNostrEvent
  readonly deliveredAtSec: number
}

export interface CustomSpendValidatorInput {
  readonly agentPubkeyHex: string
  readonly spendRequest: NonNullable<BifrostSignContext["spendRequest"]>
  readonly currentBalanceSats: number
  readonly settledSats: number
  readonly commitSettlement: boolean
}

export type CustomSpendValidator = (
  input: CustomSpendValidatorInput
) => Promise<SignAuthorizationVerdict> | SignAuthorizationVerdict

export function computeSovereignTaprootSighash(intent: SovereignTaprootSpendIntent): string {
  if (
    intent.amountSats <= 0 ||
    intent.feeSats < 0 ||
    intent.changeSats < 0 ||
    intent.amountSats + intent.feeSats + intent.changeSats !== intent.inputBalanceSats
  ) {
    throw new Error(
      `Invalid Taproot spend conservation: ${intent.amountSats} + ${intent.feeSats} + ${intent.changeSats} !== ${intent.inputBalanceSats}`
    )
  }
  const canonical = JSON.stringify([
    "BIP0341/TapSighash/sovereign-v1",
    intent.purchaseId,
    intent.prevUtxoId,
    intent.inputBalanceSats,
    intent.destination,
    intent.amountSats,
    intent.feeSats,
    intent.changeTaprootAddress,
    intent.changeSats,
    intent.reason,
    intent.dvmJobEventId ?? ""
  ])
  return bytesToHex(sha256Bytes(canonical))
}

export function computeGuardianSweepSighash(opts: {
  readonly sweepId: string
  readonly prevUtxoId: string
  readonly toAddress: string
  readonly amountSats: number
  readonly feeSats: number
}): string {
  const canonical = JSON.stringify([
    "BIP0341/TapSighash/guardian-sweep-v1",
    opts.sweepId,
    opts.prevUtxoId,
    opts.toAddress,
    opts.amountSats,
    opts.feeSats
  ])
  return bytesToHex(sha256Bytes(canonical))
}

export function computeSparkRefundBranchSighash(opts: {
  readonly transferId: string
  readonly sourceLeafId: string
  readonly recipient: string
  readonly amountSats: number
  readonly nextTimelockBlocks: number
}): string {
  return bytesToHex(
    sha256Bytes(
      JSON.stringify([
        "Spark/FROST/RefundBranch/v1",
        opts.transferId,
        opts.sourceLeafId,
        opts.recipient,
        opts.amountSats,
        opts.nextTimelockBlocks
      ])
    )
  )
}

/**
 * Independent Share 2 Policy & Treasury Signer daemon:
 * - Coordinates over `NostrRelayLike` (`MultiRelayPool` or `NostrRelayClient`) via Bifrost.
 * - Enforces `#authority` `sov_core_treasury_reserve_admit` (WASM) on every Bitcoin spend.
 * - Enforces monotonic `state_version` stale-relay anti-rollback fencing on `kind: 38001` writes.
 * - Runs optional `customSpendValidator` (e.g. Dave's deterministic ATIF/agreement verifier)
 *   before releasing any FROST nonce or partial signature.
 */
export class PolicyTreasurySigner {
  private _group: FrostrGroupCredential
  private _share: FrostrShareCredential
  readonly taprootPubkeyHex: string
  readonly taprootAddress: string
  readonly sparkAddress: string | undefined
  readonly policy: SovereignTreasuryPolicyConfig
  readonly guardianIndex: number
  readonly explorerOutbox: SovereignExplorerOutbox
  private readonly ownedExplorerOutbox: boolean
  private readonly core: SovereignCoreEngine
  private readonly settlementRail: SovereignSettlementRail | undefined
  private readonly customSpendValidator: CustomSpendValidator | undefined
  private relay: NostrRelayLike
  private bifrost: BifrostNode

  private initialDepositBaselineSats: number
  private balanceSats: number
  private settledSats = 0
  private replenishedSats = 0
  private highestStateVersion: number
  private currentUtxoId: string
  private lastCutoffTier = 0
  private lastStatementSec = 0
  private readonly revokedShareIndices = new Set<number>()
  private readonly completedPurchases = new Map<string, SovereignTreasuryReceiptV2>()
  private readonly signedSparkRefunds = new Set<string>()
  private readonly claimedSparkTransferIds = new Set<string>()
  private readonly claimedRealPaymentIds = new Set<string>()
  private deliverySub: NostrSubscriptionHandle | null = null
  private readonly treasuryMutex = createAsyncMutex("sovereign/policyTreasurySigner")

  get group(): FrostrGroupCredential {
    return this._group
  }

  get share(): FrostrShareCredential {
    return this._share
  }

  get currentRelay(): NostrRelayLike {
    return this.relay
  }

  get highestObservedStateVersion(): number {
    return this.highestStateVersion
  }

  constructor(opts: {
    readonly core: SovereignCoreEngine
    readonly relay: NostrRelayLike
    readonly group: FrostrGroupCredential | string
    readonly share: FrostrShareCredential | string
    readonly taprootPubkeyHex: string
    readonly taprootAddress: string
    readonly sparkAddress?: string
    readonly settlementRail?: SovereignSettlementRail
    readonly initialBalanceSats: number
    readonly initialUtxoId?: string
    readonly initialHighestStateVersion?: number
    readonly policy: SovereignTreasuryPolicyConfig
    readonly guardianIndex?: number
    readonly customSpendValidator?: CustomSpendValidator
    readonly explorerOutbox?: SovereignExplorerOutbox
    readonly explorerStateDir?: string
    readonly explorerIngestUrl?: string
    readonly enableExplorerRemoteFlush?: boolean
  }) {
    this.core = opts.core
    this.relay = opts.relay
    this._group =
      typeof opts.group === "string" ? decodeGroupCredential(opts.group) : opts.group
    this._share =
      typeof opts.share === "string" ? decodeShareCredential(opts.share) : opts.share
    this.taprootPubkeyHex = opts.taprootPubkeyHex
    this.taprootAddress = opts.taprootAddress
    this.sparkAddress = opts.sparkAddress
    this.settlementRail = opts.settlementRail
    this.customSpendValidator = opts.customSpendValidator
    this.initialDepositBaselineSats = opts.initialBalanceSats
    this.balanceSats = opts.initialBalanceSats
    this.highestStateVersion = opts.initialHighestStateVersion ?? -1
    this.currentUtxoId = opts.initialUtxoId ?? `utxo:${this._group.agentPubkeyHex.slice(0, 16)}:0`
    this.policy = opts.policy
    this.guardianIndex = opts.guardianIndex ?? 2
    this.ownedExplorerOutbox = opts.explorerOutbox === undefined
    this.explorerOutbox =
      opts.explorerOutbox ??
      new SovereignExplorerOutbox({
        stateDir: opts.explorerStateDir,
        ingestUrl: opts.explorerIngestUrl,
        enableRemoteFlush: opts.enableExplorerRemoteFlush,
        signingSecretHex: this._share.transportSecretHex,
        core: this.core
      })
    this.bifrost = this.buildBifrostNode()
  }

  private buildBifrostNode(): BifrostNode {
    return new BifrostNode({
      core: this.core,
      relay: this.relay,
      group: this._group,
      share: this._share,
      hooks: {
        authorizeSignCommit: (req) => this.authorizeSign(req, false),
        authorizeSignPackage: (req) => this.authorizeSign(req, true),
        authorizeEcdh: (req) => this.authorizeEcdh(req)
      }
    })
  }

  async rotateCredentials(opts: {
    readonly relayUrl: NostrRelayTarget
    readonly newGroup: FrostrGroupCredential | string
    readonly newPolicyShare: FrostrShareCredential | string
  }): Promise<SignedNostrEvent> {
    const nextGroup =
      typeof opts.newGroup === "string" ? decodeGroupCredential(opts.newGroup) : opts.newGroup
    const nextShare =
      typeof opts.newPolicyShare === "string"
        ? decodeShareCredential(opts.newPolicyShare)
        : opts.newPolicyShare
    if (nextGroup.agentPubkeyHex !== this._group.agentPubkeyHex) {
      throw new Error("Reshared group changed agentPubkeyHex")
    }
    const { relay: nextRelay } = await resolveNostrRelayTarget(opts.relayUrl, this.core, {
      authSecretHex: nextShare.transportSecretHex
    })
    const prevRelay = this.relay
    this.deliverySub?.close()
    this.deliverySub = null
    this.bifrost.stop()
    this._group = nextGroup
    this._share = nextShare
    this.relay = nextRelay
    this.revokedShareIndices.clear()
    this.bifrost = this.buildBifrostNode()
    this.start()
    if (prevRelay !== nextRelay) {
      prevRelay.close()
    }
    return await this.publishStatement()
  }

  start(): void {
    this.bifrost.start()
    if (!this.deliverySub) {
      const since = Math.floor(Date.now() / 1000) - 10
      this.deliverySub = this.relay.subscribe(
        [
          {
            kinds: [SOV_KIND_SPARK_DELIVERY],
            "#p": [this._group.agentPubkeyHex],
            since
          }
        ],
        (ev) => {
          void this.ingestSparkDeliveryEvent(ev).catch((err) => {
            recordNonFatalError("sovereign/policyTreasurySigner", err, "ingestSparkDeliveryEvent")
          })
        }
      )
    }
  }

  stop(): void {
    this.deliverySub?.close()
    this.deliverySub = null
    this.bifrost.stop()
    if (this.ownedExplorerOutbox) {
      this.explorerOutbox.cancelScheduledFlush()
    }
  }

  async ingestSparkDeliveryEvent(ev: SignedNostrEvent): Promise<boolean> {
    return await this.treasuryMutex.runExclusive(() => this.ingestSparkDeliveryEventLocked(ev))
  }

  private async ingestSparkDeliveryEventLocked(ev: SignedNostrEvent): Promise<boolean> {
    if (ev.kind !== SOV_KIND_SPARK_DELIVERY) return false
    if (!this.core.verifyNostrEvent(ev)) return false
    let payload: SovereignSparkDeliveryPayload
    try {
      payload = JSON.parse(ev.content) as SovereignSparkDeliveryPayload
    } catch {
      return false
    }
    if (payload.schema !== "openagents.spark-frost-delivery.v1") return false
    if (ev.pubkey !== payload.senderAgentPubkeyHex) return false
    const validDest =
      payload.spendIntent.destination === this.taprootAddress ||
      (this.sparkAddress !== undefined && payload.spendIntent.destination === this.sparkAddress)
    if (
      payload.recipientAgentPubkeyHex !== this._group.agentPubkeyHex ||
      payload.recipientTaprootAddress !== this.taprootAddress ||
      !validDest ||
      payload.spendIntent.amountSats !== payload.amountSats ||
      payload.amountSats <= 0
    ) {
      return false
    }
    if (this.claimedSparkTransferIds.has(payload.transferId)) {
      return false
    }

    let expectedTransferHash: string
    try {
      expectedTransferHash = computeSovereignTaprootSighash(payload.spendIntent)
    } catch {
      return false
    }
    if (
      !this.core.verifySchnorr(
        expectedTransferHash,
        payload.senderTaprootPubkeyHex,
        payload.transferLeafSig64Hex
      )
    ) {
      return false
    }

    const expectedRefundHash = computeSparkRefundBranchSighash({
      transferId: payload.transferId,
      sourceLeafId: payload.spendIntent.prevUtxoId,
      recipient: payload.spendIntent.destination,
      amountSats: payload.amountSats,
      nextTimelockBlocks: payload.nextTimelockBlocks
    })
    if (
      !this.core.verifySchnorr(
        expectedRefundHash,
        payload.senderTaprootPubkeyHex,
        payload.refundBranchSig64Hex
      )
    ) {
      return false
    }

    if (!this.core.verifyNostrEvent(payload.policyReceiptEvent)) {
      return false
    }
    let senderReceipt: SovereignTreasuryReceiptV2
    try {
      senderReceipt = JSON.parse(payload.policyReceiptEvent.content) as SovereignTreasuryReceiptV2
    } catch {
      return false
    }
    if (
      senderReceipt.schema !== "openagents.sovereign-treasury-receipt.v2" ||
      senderReceipt.agentPubkeyHex !== payload.senderAgentPubkeyHex ||
      senderReceipt.spendSighashHex !== expectedTransferHash ||
      senderReceipt.amountSats !== payload.amountSats
    ) {
      return false
    }

    if (this.settlementRail) {
      if (!senderReceipt.realBitcoinMoved || !senderReceipt.realPaymentId) {
        return false
      }
      await this.settlementRail.waitForIncomingPayment({
        minAmountSats: payload.amountSats,
        claimedPaymentIds: this.claimedRealPaymentIds,
        timeoutMs: 25_000
      })
      this.balanceSats = await this.settlementRail.syncAndGetBalanceSats()
    } else {
      this.balanceSats += payload.amountSats
    }

    this.claimedSparkTransferIds.add(payload.transferId)
    this.replenishedSats += payload.amountSats
    this.currentUtxoId = `utxo:spark-${payload.transferId.slice(0, 12)}:0`
    await this.publishStatement()
    return true
  }

  async syncFromSettlementRail(): Promise<SignedNostrEvent> {
    return await this.treasuryMutex.runExclusive(() => this.syncFromSettlementRailLocked())
  }

  private async syncFromSettlementRailLocked(): Promise<SignedNostrEvent> {
    if (!this.settlementRail) {
      return await this.publishStatement()
    }
    const realBal = await this.settlementRail.syncAndGetBalanceSats()
    if (this.settlementRail.listCompletedReceivePaymentIds) {
      const existingIds = await this.settlementRail.listCompletedReceivePaymentIds()
      for (const pid of existingIds) {
        this.claimedRealPaymentIds.add(pid)
      }
    }
    const expectedBal = this.initialDepositBaselineSats + this.replenishedSats - this.settledSats
    if (realBal > expectedBal) {
      if (this.initialDepositBaselineSats === 0 && this.replenishedSats === 0 && this.settledSats === 0) {
        this.initialDepositBaselineSats = realBal
      } else {
        this.replenishedSats += realBal - expectedBal
      }
      this.currentUtxoId = `utxo:real-spark-${crypto.randomUUID().slice(0, 12)}:0`
    }
    this.balanceSats = realBal
    return await this.publishStatement()
  }

  revokeShareIndex(index: number): void {
    if (index === this.share.index) {
      throw new Error("Policy signer cannot revoke its own share index")
    }
    this.revokedShareIndices.add(index)
  }

  recordObservedStateVersion(version: number): void {
    if (Number.isInteger(version) && version > this.highestStateVersion) {
      this.highestStateVersion = version
    }
  }

  async topUpSats(addedSats: number): Promise<SignedNostrEvent> {
    return await this.treasuryMutex.runExclusive(async () => {
      if (addedSats <= 0) throw new Error("topUpSats requires positive sats")
      this.balanceSats += addedSats
      this.replenishedSats += addedSats
      this.currentUtxoId = `utxo:topup-${crypto.randomUUID().slice(0, 12)}:0`
      return await this.publishStatement()
    })
  }

  getStatement(): SovereignTreasuryStatementV2 {
    return {
      schema: "openagents.sovereign-treasury-statement.v2",
      agentPubkeyHex: this.group.agentPubkeyHex,
      taprootPubkeyHex: this.taprootPubkeyHex,
      taprootAddress: this.taprootAddress,
      ...(this.sparkAddress ? { sparkAddress: this.sparkAddress } : {}),
      ...(this.settlementRail ? { realBitcoinBacked: true } : {}),
      currentUtxoId: this.currentUtxoId,
      balanceSats: this.balanceSats,
      settledSats: this.settledSats,
      replenishedSats: this.replenishedSats,
      ...(this.highestStateVersion >= 0 ? { highestStateVersion: this.highestStateVersion } : {}),
      cutoffTier: this.lastCutoffTier,
      revokedShareIndices: Array.from(this.revokedShareIndices).sort((a, b) => a - b),
      policy: this.policy,
      updatedAtSec: Math.floor(Date.now() / 1000)
    }
  }

  async publishStatement(): Promise<SignedNostrEvent> {
    const nowSec = Math.max(Math.floor(Date.now() / 1000), this.lastStatementSec + 1)
    this.lastStatementSec = nowSec
    const stmt: SovereignTreasuryStatementV2 = {
      ...this.getStatement(),
      updatedAtSec: nowSec
    }
    const ev = this.core.signNostrEventSingleKey(this.share.transportSecretHex, {
      created_at: nowSec,
      kind: SOV_KIND_TREASURY,
      tags: [
        ["d", `treasury:${this.group.agentPubkeyHex}`],
        ["p", this.group.agentPubkeyHex],
        ["taproot", this.taprootAddress],
        ["balance_sats", String(this.balanceSats)]
      ],
      content: JSON.stringify(stmt)
    })
    const res = await this.relay.publishEvent(ev)
    if (!res.accepted) {
      throw new Error(`Failed to publish treasury statement: ${res.message}`)
    }
    return ev
  }

  private authorizeEcdh(req: {
    readonly requesterIndex: number
    readonly signerIds: ReadonlyArray<number>
    readonly purpose: string
  }): EcdhAuthorizationVerdict {
    for (const id of req.signerIds) {
      if (this.revokedShareIndices.has(id)) {
        return {
          allowed: false,
          code: "share_revoked",
          message: `Share index ${id} has been revoked by guardian/policy`
        }
      }
    }
    if (req.purpose === "rsi_holdout" && req.requesterIndex === 0) {
      return {
        allowed: false,
        code: "holdout_forbidden",
        message: "NIP-SOV v2 forbids runner/explorer holdout decryption"
      }
    }
    return { allowed: true }
  }

  private async authorizeSign(
    req: {
      readonly requesterIndex: number
      readonly signerIds: ReadonlyArray<number>
      readonly msg32Hex: string
      readonly taprootTweaked: boolean
      readonly context?: BifrostSignContext
    },
    commitSettlement: boolean
  ): Promise<SignAuthorizationVerdict> {
    const ctx = req.context
    const needsTreasuryLock =
      ctx !== undefined &&
      (ctx.kind === "taproot_spend" ||
        ctx.kind === "guardian_sweep" ||
        ctx.kind === "spark_refund_branch" ||
        (ctx.kind === "nostr_event" && ctx.unsignedEvent?.kind === SOV_KIND_STATE))
    if (needsTreasuryLock) {
      return await this.treasuryMutex.runExclusive(() =>
        this.authorizeSignInternal(req, commitSettlement)
      )
    }
    return await this.authorizeSignInternal(req, commitSettlement)
  }

  private async authorizeSignInternal(
    req: {
      readonly requesterIndex: number
      readonly signerIds: ReadonlyArray<number>
      readonly msg32Hex: string
      readonly taprootTweaked: boolean
      readonly context?: BifrostSignContext
    },
    commitSettlement: boolean
  ): Promise<SignAuthorizationVerdict> {
    for (const id of req.signerIds) {
      if (this.revokedShareIndices.has(id)) {
        return {
          allowed: false,
          code: "share_revoked",
          message: `Share index ${id} has been revoked`
        }
      }
    }

    const ctx = req.context
    if (!ctx) {
      return {
        allowed: false,
        code: "missing_context",
        message: "Policy signer requires explicit BifrostSignContext"
      }
    }

    if (ctx.kind === "nostr_event") {
      if (req.taprootTweaked || !ctx.unsignedEvent) {
        return {
          allowed: false,
          code: "invalid_nostr_context",
          message: "nostr_event signing cannot use taprootTweaked=true"
        }
      }
      if (ctx.unsignedEvent.pubkey !== this.group.agentPubkeyHex) {
        return {
          allowed: false,
          code: "wrong_pubkey",
          message: "Unsigned Nostr event pubkey does not match group pubkey"
        }
      }
      const { idHex } = computeNostrEventId(ctx.unsignedEvent)
      if (idHex !== req.msg32Hex) {
        return {
          allowed: false,
          code: "event_id_mismatch",
          message: "Unsigned Nostr event preimage does not match msg32Hex"
        }
      }
      // Stale-relay anti-rollback fence on kind:38001 AgentState updates
      if (ctx.unsignedEvent.kind === SOV_KIND_STATE) {
        const verTag = ctx.unsignedEvent.tags.find((t) => t[0] === "state_version")?.[1]
        const ver = verTag !== undefined ? Number(verTag) : Number.NaN
        if (!Number.isInteger(ver) || ver < 0) {
          return {
            allowed: false,
            code: "missing_state_version",
            message: "kind:38001 state event requires integer state_version tag"
          }
        }
        if (this.highestStateVersion >= 0 && ver <= this.highestStateVersion) {
          return {
            allowed: false,
            code: "stale_state_rollback_refused",
            message: `Refused stale state_version ${ver} <= highest attested version ${this.highestStateVersion}`
          }
        }
        if (commitSettlement) {
          this.highestStateVersion = ver
        }
      }
      return { allowed: true }
    }

    if (ctx.kind === "guardian_sweep") {
      if (!req.taprootTweaked || !ctx.sweepRequest) {
        return {
          allowed: false,
          code: "invalid_sweep_context",
          message: "guardian_sweep requires taprootTweaked=true and sweepRequest"
        }
      }
      if (!req.signerIds.includes(this.guardianIndex)) {
        return {
          allowed: false,
          code: "guardian_required",
          message: "guardian_sweep requires Guardian Share participation"
        }
      }
      const sw = ctx.sweepRequest
      if (sw.amountSats + sw.feeSats !== this.balanceSats || sw.amountSats <= 0) {
        return {
          allowed: false,
          code: "sweep_amount_mismatch",
          message: `Sweep ${sw.amountSats}+${sw.feeSats} must equal current balance ${this.balanceSats}`
        }
      }
      const expectedHash = computeGuardianSweepSighash({
        sweepId: sw.sweepId,
        prevUtxoId: this.currentUtxoId,
        toAddress: sw.toAddress,
        amountSats: sw.amountSats,
        feeSats: sw.feeSats
      })
      if (expectedHash !== req.msg32Hex) {
        return {
          allowed: false,
          code: "sweep_sighash_mismatch",
          message: "Guardian sweep sighash mismatch"
        }
      }
      if (commitSettlement) {
        if (this.settlementRail) {
          await this.settlementRail.sendPayment({
            destination: sw.toAddress,
            amountSats: sw.amountSats,
            idempotencyKey: sw.sweepId
          })
          this.balanceSats = await this.settlementRail.syncAndGetBalanceSats()
        } else {
          this.balanceSats = 0
        }
        this.currentUtxoId = `swept:${sw.sweepId}`
        await this.publishStatement()
      }
      return { allowed: true }
    }

    if (ctx.kind === "taproot_spend") {
      if (!req.taprootTweaked || !ctx.spendRequest) {
        return {
          allowed: false,
          code: "invalid_spend_context",
          message: "taproot_spend requires taprootTweaked=true and spendRequest"
        }
      }
      const sp = ctx.spendRequest
      const existing = this.completedPurchases.get(sp.purchaseId)
      if (existing) {
        return {
          allowed: false,
          code: "duplicate_purchase_id",
          message: `Purchase ${sp.purchaseId} was already settled`
        }
      }
      const changeSats = this.balanceSats - sp.amountSats - sp.feeSats
      if (changeSats < 0) {
        return {
          allowed: false,
          code: "insufficient_balance",
          message: `Spend ${sp.amountSats}+${sp.feeSats} exceeds balance ${this.balanceSats}`
        }
      }
      const expectedHash = computeSovereignTaprootSighash({
        purchaseId: sp.purchaseId,
        prevUtxoId: this.currentUtxoId,
        inputBalanceSats: this.balanceSats,
        destination: sp.destination,
        amountSats: sp.amountSats,
        feeSats: sp.feeSats,
        changeTaprootAddress: this.taprootAddress,
        changeSats,
        reason: sp.reason,
        ...(sp.dvmJobEventId ? { dvmJobEventId: sp.dvmJobEventId } : {})
      })
      if (expectedHash !== req.msg32Hex) {
        return {
          allowed: false,
          code: "spend_sighash_mismatch",
          message: "Runner Taproot sighash does not match authoritative UTXO/balance/change"
        }
      }

      if (this.customSpendValidator) {
        const customVerdict = await this.customSpendValidator({
          agentPubkeyHex: this.group.agentPubkeyHex,
          spendRequest: sp,
          currentBalanceSats: this.balanceSats,
          settledSats: this.settledSats,
          commitSettlement
        })
        if (!customVerdict.allowed) {
          return customVerdict
        }
      }

      const nowSec = Math.floor(Date.now() / 1000)
      const check = this.core.treasuryReserveAdmit({
        unit: "msat",
        perOpMicrounits: this.policy.perOperationCapSats * 1000,
        feeCeilingMicrounits: this.policy.feeCeilingSats * 1000,
        allowanceMicrounits: this.policy.allowanceSats * 1000,
        reserveFloorMicrounits: this.policy.reserveFloorSats * 1000,
        warnAtBps: this.policy.warnAtBps,
        conserveAtBps: this.policy.conserveAtBps,
        spenderCapMicrounits: this.policy.allowanceSats * 1000,
        spenderSpentMicrounits: this.settledSats * 1000,
        replenishedMicrounits: this.replenishedSats * 1000,
        settledMicrounits: this.settledSats * 1000,
        heldMicrounits: 0,
        unknownMicrounits: 0,
        consecutiveFailures: 0,
        amountMicrounits: sp.amountSats * 1000,
        feeMicrounits: sp.feeSats * 1000,
        balanceMicrounits: this.balanceSats * 1000,
        nowSec,
        startsAtSec: this.policy.startsAtSec,
        expiresAtSec: this.policy.expiresAtSec
      })
      if (!check.allowed) {
        return {
          allowed: false,
          code: `treasury_refused_${check.code}`,
          message: `#authority sov_treasury_reserve refused spend (code=${check.code}, cutoff=${check.cutoffTier})`
        }
      }

      if (!commitSettlement) {
        return { allowed: true }
      }

      let realPaymentId: string | undefined
      let realPreimageHex: string | undefined
      let actualFeeSats = sp.feeSats
      if (this.settlementRail) {
        const paid = await this.settlementRail.sendPayment({
          destination: sp.destination,
          amountSats: sp.amountSats,
          idempotencyKey: sp.purchaseId
        })
        realPaymentId = paid.paymentId
        realPreimageHex = paid.preimageHex
        actualFeeSats = paid.feeSats
        this.balanceSats = await this.settlementRail.syncAndGetBalanceSats()
      } else {
        this.balanceSats = changeSats
      }
      this.settledSats += sp.amountSats + actualFeeSats
      this.lastCutoffTier = check.cutoffTier
      this.currentUtxoId = `utxo:${req.msg32Hex.slice(0, 16)}:1`

      const statementEvent = await this.publishStatement()

      const receipt: SovereignTreasuryReceiptV2 = {
        schema: "openagents.sovereign-treasury-receipt.v2",
        purchaseId: sp.purchaseId,
        agentPubkeyHex: this.group.agentPubkeyHex,
        taprootPubkeyHex: this.taprootPubkeyHex,
        taprootAddress: this.taprootAddress,
        destination: sp.destination,
        amountSats: sp.amountSats,
        feeSats: actualFeeSats,
        remainingBalanceSats: this.balanceSats,
        settledTotalSats: this.settledSats,
        cutoffTier: this.lastCutoffTier,
        spendSighashHex: req.msg32Hex,
        ...(sp.dvmJobEventId ? { dvmJobEventId: sp.dvmJobEventId } : {}),
        ...(realPaymentId ? { realPaymentId, realBitcoinMoved: true } : {}),
        ...(realPreimageHex ? { realPreimageHex } : {}),
        treasuryStatementEventId: statementEvent.id,
        settledAtSec: nowSec,
        policySignerPubkeyHex: this.bifrost.transportPubkeyHex
      }
      this.completedPurchases.set(sp.purchaseId, receipt)
      const signedReceiptEvent = this.core.signNostrEventSingleKey(
        this.share.transportSecretHex,
        {
          created_at: nowSec,
          kind: 3190,
          tags: [
            ["p", this.group.agentPubkeyHex],
            ["d", `receipt:${sp.purchaseId}`],
            ...(sp.dvmJobEventId ? [["e", sp.dvmJobEventId]] : [])
          ],
          content: JSON.stringify(receipt)
        }
      )
      await this.relay.publishEvent(signedReceiptEvent)

      await this.recordShare2SpendAttestation({
        spendRequest: sp,
        actualFeeSats,
        realPaymentId,
        statementEvent,
        settledAtMs: nowSec * 1_000
      })

      return {
        allowed: true,
        treasuryReceiptJson: JSON.stringify(signedReceiptEvent)
      }
    }

    if (ctx.kind === "spark_refund_branch") {
      if (!req.taprootTweaked || !ctx.sparkRefundRequest) {
        return {
          allowed: false,
          code: "invalid_spark_refund_context",
          message: "spark_refund_branch requires taprootTweaked=true and sparkRefundRequest"
        }
      }
      const sr = ctx.sparkRefundRequest
      if (this.signedSparkRefunds.has(sr.transferId)) {
        return {
          allowed: false,
          code: "duplicate_spark_refund",
          message: `Spark refund branch for ${sr.transferId} was already signed`
        }
      }
      const approved = this.completedPurchases.get(sr.transferId)
      if (
        !approved ||
        approved.amountSats !== sr.amountSats ||
        approved.destination !== sr.recipient ||
        sr.nextTimelockBlocks < 100
      ) {
        return {
          allowed: false,
          code: "unapproved_spark_transfer",
          message: "Spark refund branch does not match an approved treasury transfer"
        }
      }
      const expectedRefundHash = computeSparkRefundBranchSighash(sr)
      if (expectedRefundHash !== req.msg32Hex) {
        return {
          allowed: false,
          code: "spark_refund_sighash_mismatch",
          message: "Spark refund branch sighash mismatch"
        }
      }
      if (commitSettlement) {
        this.signedSparkRefunds.add(sr.transferId)
      }
      return { allowed: true }
    }

    return {
      allowed: false,
      code: "unknown_context",
      message: "Unsupported BifrostSignContext"
    }
  }

  private async recordShare2SpendAttestation(opts: {
    readonly spendRequest: NonNullable<BifrostSignContext["spendRequest"]>
    readonly actualFeeSats: number
    readonly realPaymentId: string | undefined
    readonly statementEvent: SignedNostrEvent
    readonly settledAtMs: number
  }): Promise<void> {
    try {
      const sp = opts.spendRequest
      const transferRef = opts.realPaymentId ?? sp.purchaseId
      const settlementAnchorKey = computeSettlementAnchorKey({
        kind: "spark",
        transferId: transferRef
      })
      const payerActorKey = `npub:${encodeNpub(this.group.agentPubkeyHex)}`

      let txKind: ExplorerTxKind = "p2p_spark_transfer"
      let workKind = "spark_transfer"
      let payeeActorKey: string
      let payeeDisclosureLevel: ExplorerDisclosureLevel = "L0_public_full"
      let artifactKey: string | null = null
      const extraProofs: Array<ExplorerProofRef> = []

      const knownPayee = resolveKnownSovereignAgent(sp.destination)
      if (knownPayee) {
        payeeActorKey = knownPayee.actorKey
      } else if (
        sp.destination.startsWith("bc1") ||
        sp.destination.startsWith("tb1") ||
        sp.destination.startsWith("bcrt1")
      ) {
        payeeActorKey = `btc:${sp.destination}`
      } else {
        payeeActorKey = `spark:${sp.destination}`
      }

      if (sp.reason.startsWith("dave_trace_purchase")) {
        txKind = "earn_trace_sale"
        workKind = "atif_trace"
        if (sp.customProofJson) {
          try {
            const parsedProof = JSON.parse(sp.customProofJson) as {
              readonly agreementEvent?: {
                readonly id?: string
                readonly pubkey?: string
                readonly content?: string
              }
            }
            const agEv = parsedProof.agreementEvent
            if (agEv?.pubkey && /^[0-9a-f]{64}$/i.test(agEv.pubkey)) {
              payeeActorKey = `npub:${encodeNpub(agEv.pubkey.toLowerCase())}`
            }
            if (agEv?.id && agEv.pubkey) {
              extraProofs.push({
                kind: "nostr_kind_31920",
                ref: agEv.id,
                signerPubkeyHex: agEv.pubkey.toLowerCase(),
                verifiedAtMs: opts.settledAtMs
              })
            }
            if (agEv?.content) {
              const agBody = JSON.parse(agEv.content) as {
                readonly attribution?: "npub" | "anonymous" | "none"
                readonly visibility?: "public" | "private"
                readonly traces?: ReadonlyArray<{ readonly stepsDigest?: string }>
              }
              payeeDisclosureLevel = mapTraceAttributionToDisclosure(
                agBody.attribution,
                agBody.visibility
              )
              const firstDigest = agBody.traces?.[0]?.stepsDigest
              if (firstDigest) {
                artifactKey = `atif:${firstDigest}`
              }
            }
          } catch (parseErr) {
            recordNonFatalError(
              "sovereign/policyTreasurySigner",
              parseErr,
              "parse-dave-proof-for-explorer"
            )
          }
        }
      } else if (sp.reason === "x402_compute") {
        txKind = "x402_sovereign_compute"
        workKind = "x402_inference"
        artifactKey = sp.dvmJobEventId ? `x402:${sp.dvmJobEventId}` : null
      } else if (sp.reason.startsWith("nip90") || sp.dvmJobEventId) {
        txKind = "legacy_nip90_dvm_compute"
        workKind = "nip90_dvm"
        artifactKey = sp.dvmJobEventId ? `nostr:${sp.dvmJobEventId}` : null
      } else if (/genesis\s+seed/i.test(sp.reason)) {
        txKind = "sovereign_genesis_seed"
        workKind = "sovereign_lineage_spawn"
      } else if (/\bbounty\b/i.test(sp.reason)) {
        txKind = "sovereign_peer_bounty"
        workKind = "sovereign_bounty"
      }

      const proofs: ReadonlyArray<ExplorerProofRef> = [
        {
          kind: "nostr_kind_38004",
          ref: opts.statementEvent.id,
          signerPubkeyHex: opts.statementEvent.pubkey,
          verifiedAtMs: opts.settledAtMs
        },
        {
          kind: "spark_transfer",
          ref: transferRef,
          signerPubkeyHex: this.group.agentPubkeyHex,
          verifiedAtMs: opts.settledAtMs
        },
        ...extraProofs
      ]

      await this.explorerOutbox.record({
        settlementAnchorKey,
        txKind,
        rail: "spark_l2",
        disclosureLevel: payeeDisclosureLevel,
        payerDisclosureLevel: "L0_public_full",
        payeeDisclosureLevel,
        reporterRole: "share2_cosigner",
        reporterPubkeyHex: this.bifrost.transportPubkeyHex,
        payerActorKey,
        payeeActorKey,
        amountMsat: sp.amountSats * 1_000,
        feeMsat: opts.actualFeeSats * 1_000,
        settledAtMs: opts.settledAtMs,
        workKind,
        artifactKey,
        memo: sp.reason,
        proofs,
        extraSovereignActorKeys: new Set([payerActorKey.toLowerCase()])
      })
    } catch (err) {
      recordNonFatalError("sovereign/policyTreasurySigner", err, "recordShare2SpendAttestation")
    }
  }
}
