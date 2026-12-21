import crypto from "node:crypto"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { createAsyncMutex } from "./asyncRuntime.ts"
import type { SignedNostrEvent } from "./credentials.ts"
import type { NostrRelayLike, NostrSubscriptionHandle } from "./nostrRelayClient.ts"
import {
  computeSovereignTaprootSighash,
  type SovereignTaprootSpendIntent,
  type SovereignTreasuryReceiptV2
} from "./policyTreasurySigner.ts"
import type { SovereignSettlementRail } from "./realSparkRail.ts"
import type { SovereignCoreEngine } from "./sovereignCoreWasm.ts"
import { makeOpenAiCompatibleBackend } from "./sovereignCloudBackend.ts"
import type { LlmInferenceBackend } from "./x402ComputeBroker.ts"

export { makeOpenAiCompatibleBackend, type LlmInferenceBackend }

export const NIP90_KIND_TEXT_GEN_REQ = 5050
export const NIP90_KIND_TEXT_GEN_RES = 6050
export const NIP90_KIND_FEEDBACK = 7000
export const SOV_KIND_PAYMENT_PROOF = 9736

export interface SovereignPaymentProofPayload {
  readonly schema: "openagents.sovereign-nip90-payment.v1"
  readonly jobEventId: string
  readonly taprootPubkeyHex: string
  readonly spendIntent: SovereignTaprootSpendIntent
  readonly taprootSig64Hex: string
  readonly policyReceiptEvent: SignedNostrEvent
}

/**
 * Isolated Opt-In Inbound Legacy `NIP-90` Compatibility Adapter (`nostr-protocol/nips/90.md` `unrecommended`).
 *
 * First-party Sovereign Agents use `NIP-X402` (upfront compute/tools) + `NIP-MKT` / `NIP-DS v2`
 * (`kind: 3188` `NIP-44 v2` private negotiation). This adapter exists strictly so external legacy
 * NIP-90 DVM clients in the wild can still send targeted inbound requests to a Sovereign Agent
 * and settle in Bitcoin/Spark, while explicitly refusing retired `NIP-04` (`?iv=`) encryption.
 */
export class Nip90ComputeDvm {
  readonly dvmPubkeyHex: string
  readonly paymentDestination: string
  readonly priceSats: number
  private readonly secretHex: string
  private readonly core: SovereignCoreEngine
  private readonly relay: NostrRelayLike
  private readonly backend: LlmInferenceBackend
  private readonly trustedPolicySignerPubkeys: ReadonlySet<string> | null
  private reqSub: NostrSubscriptionHandle | null = null
  private paySub: NostrSubscriptionHandle | null = null
  private readonly pendingJobs = new Map<
    string,
    {
      readonly jobEvent: SignedNostrEvent
      readonly prompt: string
      readonly maxTokens: number
    }
  >()
  private readonly settledPurchaseIds = new Set<string>()
  private readonly spentUtxos = new Set<string>()
  private readonly claimedRealPaymentIds = new Set<string>()
  private readonly settlementRail: SovereignSettlementRail | undefined
  private readonly generationMutex = createAsyncMutex("sovereign/nip90ComputeDvm")

  constructor(opts: {
    readonly core: SovereignCoreEngine
    readonly relay: NostrRelayLike
    readonly backend: LlmInferenceBackend
    readonly priceSats: number
    readonly paymentDestination?: string
    readonly settlementRail?: SovereignSettlementRail
    readonly secretHex?: string
    readonly trustedPolicySignerPubkeys?: ReadonlyArray<string>
  }) {
    this.core = opts.core
    this.relay = opts.relay
    this.backend = opts.backend
    this.priceSats = opts.priceSats
    this.settlementRail = opts.settlementRail
    const kp = this.core.deriveKeypairFromSecret(opts.secretHex)
    this.secretHex = kp.secretHex
    this.dvmPubkeyHex = kp.pubkeyHex
    this.paymentDestination =
      opts.paymentDestination ?? `spark:dvm:${this.dvmPubkeyHex.slice(0, 24)}`
    this.trustedPolicySignerPubkeys = opts.trustedPolicySignerPubkeys
      ? new Set(opts.trustedPolicySignerPubkeys)
      : null
  }

  start(): void {
    if (this.reqSub) return
    if (this.settlementRail?.listCompletedReceivePaymentIds) {
      void this.settlementRail
        .listCompletedReceivePaymentIds()
        .then((ids) => {
          for (const id of ids) this.claimedRealPaymentIds.add(id)
        })
        .catch((err) => {
          recordNonFatalError("sovereign/nip90ComputeDvm", err, "listCompletedReceivePaymentIds")
        })
    }
    const since = Math.floor(Date.now() / 1000) - 5
    this.reqSub = this.relay.subscribe(
      [{ kinds: [NIP90_KIND_TEXT_GEN_REQ], since }],
      (ev) => {
        void this.handleJobRequest(ev)
      }
    )
    this.paySub = this.relay.subscribe(
      [{ kinds: [SOV_KIND_PAYMENT_PROOF], "#p": [this.dvmPubkeyHex], since }],
      (ev) => {
        void this.handlePaymentProof(ev)
      }
    )
  }

  stop(): void {
    this.reqSub?.close()
    this.paySub?.close()
    this.reqSub = null
    this.paySub = null
    this.pendingJobs.clear()
  }

  private async handleJobRequest(ev: SignedNostrEvent): Promise<void> {
    if (this.pendingJobs.has(ev.id)) return
    const targetTag = ev.tags.find((t) => t[0] === "p")
    if (targetTag && targetTag[1] && targetTag[1] !== this.dvmPubkeyHex) {
      return
    }

    // Refuse retired NIP-04 (`?iv=`) encrypted requests per ch065 & ch019
    const isEncrypted = ev.tags.some((t) => t[0] === "encrypted")
    if (isEncrypted && ev.content.includes("?iv=")) {
      const errEv = this.core.signNostrEventSingleKey(this.secretHex, {
        created_at: Math.floor(Date.now() / 1000),
        kind: NIP90_KIND_FEEDBACK,
        tags: [
          ["status", "error", "NIP-04 encryption is retired and refused; use NIP-44 v2 or NIP-MKT kind:3188"],
          ["e", ev.id],
          ["p", ev.pubkey]
        ],
        content: ""
      })
      await this.relay.publishEvent(errEv)
      return
    }

    let prompt = ""
    let maxTokens = 256
    if (isEncrypted) {
      try {
        const ck = this.core.singleConversationKey(this.secretHex, ev.pubkey)
        const decryptedTags = JSON.parse(
          this.core.nip44DecryptWithConvKey(ck, ev.content)
        ) as ReadonlyArray<ReadonlyArray<string>>
        const iTag = decryptedTags.find((t) => t[0] === "i")
        prompt = iTag?.[1] ?? ""
        const maxTok = decryptedTags.find((t) => t[0] === "param" && t[1] === "max_tokens")
        if (maxTok?.[2]) maxTokens = Math.min(768, Math.max(16, Number(maxTok[2])))
      } catch {
        return
      }
    } else {
      const iTag = ev.tags.find((t) => t[0] === "i")
      prompt = iTag?.[1] ?? ev.content
      const maxTokTag = ev.tags.find((t) => t[0] === "param" && t[1] === "max_tokens")
      if (maxTokTag?.[2]) maxTokens = Math.min(768, Math.max(16, Number(maxTokTag[2])))
    }

    if (!prompt.trim()) return

    const bidTag = ev.tags.find((t) => t[0] === "bid")
    if (bidTag && bidTag[1]) {
      const bidMsat = Number(bidTag[1])
      if (Number.isFinite(bidMsat) && bidMsat < this.priceSats * 1000) {
        const errEv = this.core.signNostrEventSingleKey(this.secretHex, {
          created_at: Math.floor(Date.now() / 1000),
          kind: NIP90_KIND_FEEDBACK,
          tags: [
            ["status", "error", `Bid ${bidMsat} msat below price ${this.priceSats * 1000} msat`],
            ["e", ev.id],
            ["p", ev.pubkey]
          ],
          content: ""
        })
        await this.relay.publishEvent(errEv)
        return
      }
    }

    this.pendingJobs.set(ev.id, { jobEvent: ev, prompt, maxTokens })

    const feedbackEv = this.core.signNostrEventSingleKey(this.secretHex, {
      created_at: Math.floor(Date.now() / 1000),
      kind: NIP90_KIND_FEEDBACK,
      tags: [
        ["status", "payment-required", `Pay ${this.priceSats} sats to execute ${this.backend.modelId}`],
        ["e", ev.id],
        ["p", ev.pubkey],
        ["amount", String(this.priceSats * 1000), this.paymentDestination]
      ],
      content: JSON.stringify({
        invoice_id: `inv-${crypto.randomUUID().slice(0, 12)}`,
        price_sats: this.priceSats,
        destination: this.paymentDestination,
        model: this.backend.modelId
      })
    })
    await this.relay.publishEvent(feedbackEv)
  }

  private async handlePaymentProof(ev: SignedNostrEvent): Promise<void> {
    let proof: SovereignPaymentProofPayload
    try {
      proof = JSON.parse(ev.content) as SovereignPaymentProofPayload
    } catch {
      return
    }
    if (proof.schema !== "openagents.sovereign-nip90-payment.v1") return
    const pending = this.pendingJobs.get(proof.jobEventId)
    if (!pending) return

    let verifiedRealPaymentId: string | undefined
    try {
      const receipt = this.verifyPaymentProofOrThrow(proof, pending.jobEvent)
      if (this.settlementRail) {
        if (!receipt.realBitcoinMoved || !receipt.realPaymentId) {
          throw new Error("Requires real Bitcoin/Spark payment settlement")
        }
        const incoming = await this.settlementRail.waitForIncomingPayment({
          minAmountSats: this.priceSats,
          claimedPaymentIds: this.claimedRealPaymentIds,
          timeoutMs: 45_000
        })
        verifiedRealPaymentId = incoming.paymentId
      }
    } catch (err) {
      const rejectEv = this.core.signNostrEventSingleKey(this.secretHex, {
        created_at: Math.floor(Date.now() / 1000),
        kind: NIP90_KIND_FEEDBACK,
        tags: [
          ["status", "error", err instanceof Error ? err.message : String(err)],
          ["e", pending.jobEvent.id],
          ["p", pending.jobEvent.pubkey]
        ],
        content: ""
      })
      await this.relay.publishEvent(rejectEv)
      return
    }

    this.pendingJobs.delete(proof.jobEventId)
    this.settledPurchaseIds.add(proof.spendIntent.purchaseId)
    this.spentUtxos.add(proof.spendIntent.prevUtxoId)

    try {
      const completion = await this.enqueueGeneration(() =>
        this.backend.generate(pending.prompt, pending.maxTokens)
      )
      const resEv = this.core.signNostrEventSingleKey(this.secretHex, {
        created_at: Math.floor(Date.now() / 1000),
        kind: NIP90_KIND_TEXT_GEN_RES,
        tags: [
          ["request", JSON.stringify(pending.jobEvent)],
          ["e", pending.jobEvent.id],
          ["p", pending.jobEvent.pubkey],
          ["amount", String(this.priceSats * 1000)],
          ["model", this.backend.modelId],
          ["settlement_sighash", computeSovereignTaprootSighash(proof.spendIntent)],
          ...(verifiedRealPaymentId
            ? [
                ["real_payment_id", verifiedRealPaymentId],
                ["real_bitcoin_moved", "true"]
              ]
            : [])
        ],
        content: completion
      })
      await this.relay.publishEvent(resEv)
    } catch (err) {
      const errEv = this.core.signNostrEventSingleKey(this.secretHex, {
        created_at: Math.floor(Date.now() / 1000),
        kind: NIP90_KIND_FEEDBACK,
        tags: [
          ["status", "error", err instanceof Error ? err.message : String(err)],
          ["e", pending.jobEvent.id],
          ["p", pending.jobEvent.pubkey]
        ],
        content: ""
      })
      await this.relay.publishEvent(errEv).catch((pubErr) => {
        recordNonFatalError("sovereign/nip90ComputeDvm", pubErr, "publish-error-feedback")
      })
    }
  }

  private async enqueueGeneration<T>(fn: () => Promise<T>): Promise<T> {
    return await this.generationMutex.runExclusive(fn)
  }

  private verifyPaymentProofOrThrow(
    proof: SovereignPaymentProofPayload,
    jobEvent: SignedNostrEvent
  ): SovereignTreasuryReceiptV2 {
    const sp = proof.spendIntent
    if (this.settledPurchaseIds.has(sp.purchaseId)) {
      throw new Error(`Duplicate purchaseId ${sp.purchaseId}`)
    }
    if (this.spentUtxos.has(sp.prevUtxoId)) {
      throw new Error(`Double-spend attempt on UTXO ${sp.prevUtxoId}`)
    }
    if (sp.destination !== this.paymentDestination) {
      throw new Error(`Wrong payment destination ${sp.destination}`)
    }
    if (sp.amountSats < this.priceSats) {
      throw new Error(`Underpaid: got ${sp.amountSats} sats, required ${this.priceSats} sats`)
    }
    if (sp.dvmJobEventId !== jobEvent.id) {
      throw new Error("Payment spendIntent is not bound to this job event ID")
    }

    const sighashHex = computeSovereignTaprootSighash(sp)
    if (!this.core.verifySchnorr(sighashHex, proof.taprootPubkeyHex, proof.taprootSig64Hex)) {
      throw new Error("Invalid 2-of-3 FROST BIP-340 Taproot signature on spend")
    }
    if (!this.core.verifyNostrEvent(proof.policyReceiptEvent)) {
      throw new Error("Invalid Schnorr signature on Policy Signer treasury receipt event")
    }
    if (
      this.trustedPolicySignerPubkeys &&
      !this.trustedPolicySignerPubkeys.has(proof.policyReceiptEvent.pubkey)
    ) {
      throw new Error("Untrusted Policy Signer pubkey on treasury receipt")
    }
    const receipt = JSON.parse(proof.policyReceiptEvent.content) as SovereignTreasuryReceiptV2
    if (
      receipt.schema !== "openagents.sovereign-treasury-receipt.v2" ||
      receipt.agentPubkeyHex !== jobEvent.pubkey ||
      receipt.taprootPubkeyHex !== proof.taprootPubkeyHex ||
      receipt.spendSighashHex !== sighashHex ||
      receipt.amountSats !== sp.amountSats
    ) {
      throw new Error("Treasury receipt fields do not match verified Taproot spend")
    }
    return receipt
  }
}

export { Nip90ComputeDvm as LegacyNip90IngressAdapter }
