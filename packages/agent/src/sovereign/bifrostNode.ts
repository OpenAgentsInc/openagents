import crypto from "node:crypto"
import { makeDeferredPromise, startCancellableDeadline } from "./asyncRuntime.ts"
import {
  bytesToHex,
  computeNostrEventId,
  decodeGroupCredential,
  decodeShareCredential,
  sha256Bytes,
  type FrostrGroupCredential,
  type FrostrShareCredential,
  type SignedNostrEvent,
  type UnsignedNostrEvent
} from "./credentials.ts"
import { SovereignBifrostError } from "./errors.ts"
import type { MultiRelayPool } from "./multiRelayPool.ts"
import type { NostrRelayLike, NostrSubscriptionHandle } from "./nostrRelayClient.ts"
import type { SovereignCoreEngine } from "./sovereignCoreWasm.ts"

/** NIP-SOV / NIP-KEYS private encrypted transport kind over Nostr relays. */
export const BIFROST_TRANSPORT_KIND = 3188

export interface BifrostSignContext {
  readonly kind: "nostr_event" | "taproot_spend" | "guardian_sweep" | "spark_refund_branch"
  readonly unsignedEvent?: UnsignedNostrEvent
  readonly spendRequest?: {
    readonly purchaseId: string
    readonly destination: string
    readonly amountSats: number
    readonly feeSats: number
    readonly reason: string
    readonly dvmJobEventId?: string
    /** Optional deterministic authorization proof (e.g. Dave's verified kind:31920 + ATIF bundle). */
    readonly customProofJson?: string
  }
  readonly sweepRequest?: {
    readonly sweepId: string
    readonly toAddress: string
    readonly amountSats: number
    readonly feeSats: number
  }
  readonly sparkRefundRequest?: {
    readonly transferId: string
    readonly sourceLeafId: string
    readonly recipient: string
    readonly amountSats: number
    readonly nextTimelockBlocks: number
  }
}

export type BifrostWireMessage =
  | {
      readonly type: "/ping"
      readonly sessionId: string
      readonly fromIndex: number
    }
  | {
      readonly type: "/pong"
      readonly sessionId: string
      readonly fromIndex: number
    }
  | {
      readonly type: "/sign/commit/req"
      readonly sessionId: string
      readonly fromIndex: number
      readonly signerIds: ReadonlyArray<number>
      readonly msg32Hex: string
      readonly taprootTweaked: boolean
      readonly context?: BifrostSignContext
    }
  | {
      readonly type: "/sign/commit/res"
      readonly sessionId: string
      readonly fromIndex: number
      readonly pubnonce66Hex: string
    }
  | {
      readonly type: "/sign/package"
      readonly sessionId: string
      readonly fromIndex: number
      readonly signerIds: ReadonlyArray<number>
      readonly pubnonces66Hex: ReadonlyArray<string>
      readonly aggnonce66Hex: string
      readonly msg32Hex: string
      readonly taprootTweaked: boolean
      readonly context?: BifrostSignContext
    }
  | {
      readonly type: "/sign/partial"
      readonly sessionId: string
      readonly fromIndex: number
      readonly psig32Hex: string
      readonly treasuryReceiptJson?: string
    }
  | {
      readonly type: "/sign/result"
      readonly sessionId: string
      readonly fromIndex: number
      readonly sig64Hex: string
    }
  | {
      readonly type: "/sign/error"
      readonly sessionId: string
      readonly fromIndex: number
      readonly code: string
      readonly message: string
    }
  | {
      readonly type: "/ecdh/req"
      readonly sessionId: string
      readonly fromIndex: number
      readonly signerIds: ReadonlyArray<number>
      readonly peerPubkeyX32Hex: string
      readonly purpose: string
    }
  | {
      readonly type: "/ecdh/res"
      readonly sessionId: string
      readonly fromIndex: number
      readonly partial33Hex: string
    }
  | {
      readonly type: "/ecdh/result"
      readonly sessionId: string
      readonly fromIndex: number
      readonly ok: true
    }
  | {
      readonly type: "/ecdh/error"
      readonly sessionId: string
      readonly fromIndex: number
      readonly code: string
      readonly message: string
    }

export interface SignAuthorizationVerdict {
  readonly allowed: boolean
  readonly code?: string
  readonly message?: string
  readonly treasuryReceiptJson?: string
}

export interface EcdhAuthorizationVerdict {
  readonly allowed: boolean
  readonly code?: string
  readonly message?: string
}

export interface BifrostPolicyHooks {
  readonly authorizeSignCommit?: (req: {
    readonly sessionId: string
    readonly requesterIndex: number
    readonly signerIds: ReadonlyArray<number>
    readonly msg32Hex: string
    readonly taprootTweaked: boolean
    readonly context?: BifrostSignContext
  }) => Promise<SignAuthorizationVerdict> | SignAuthorizationVerdict
  readonly authorizeSignPackage?: (req: {
    readonly sessionId: string
    readonly requesterIndex: number
    readonly signerIds: ReadonlyArray<number>
    readonly msg32Hex: string
    readonly taprootTweaked: boolean
    readonly context?: BifrostSignContext
  }) => Promise<SignAuthorizationVerdict> | SignAuthorizationVerdict
  readonly authorizeEcdh?: (req: {
    readonly sessionId: string
    readonly requesterIndex: number
    readonly signerIds: ReadonlyArray<number>
    readonly peerPubkeyX32Hex: string
    readonly purpose: string
  }) => Promise<EcdhAuthorizationVerdict> | EcdhAuthorizationVerdict
}

interface RetainedNonce {
  readonly secnonce64Hex: string
  readonly pubnonce66Hex: string
  readonly msg32Hex: string
  readonly taprootTweaked: boolean
  readonly requesterIndex: number
  readonly createdAtMs: number
}

export interface ThresholdSignOutcome {
  readonly sessionId: string
  readonly sig64Hex: string
  readonly treasuryReceiptsJson: ReadonlyArray<string>
}

function hasFastPublish(relay: NostrRelayLike): relay is MultiRelayPool {
  return (
    relay.isMultiRelayPool === true &&
    typeof (relay as MultiRelayPool).publishFastAny === "function"
  )
}

/**
 * Multi-Relay-Resilient FROSTR Bifrost node speaking 2-round BIP-445 FROST signing and
 * threshold ECDH over NIP-44 v2 encrypted Nostr relay events (`kind: 3188`).
 *
 * Subscribes simultaneously across all healthy relays in `NostrRelayLike` (`MultiRelayPool` or
 * `NostrRelayClient`), deduplicating `(sessionId, fromIndex, type)` frames so Round 1 and Round 2
 * complete at fastest-relay latency and survive arbitrary single-relay drops mid-ceremony.
 */
export class BifrostNode {
  readonly group: FrostrGroupCredential
  readonly share: FrostrShareCredential
  readonly transportPubkeyHex: string
  private readonly core: SovereignCoreEngine
  private readonly relay: NostrRelayLike
  private readonly hooks: BifrostPolicyHooks
  private sub: NostrSubscriptionHandle | null = null
  private readonly seenEventIds = new Set<string>()
  private readonly processedLogicalFrames = new Set<string>()
  private readonly pendingNonces = new Map<string, RetainedNonce>()
  private readonly completedSignResults = new Map<string, string>()
  private readonly completedEcdhSessions = new Set<string>()
  private readonly sessionWaiters = new Map<
    string,
    (msg: BifrostWireMessage, senderIndex: number) => void
  >()

  constructor(opts: {
    readonly core: SovereignCoreEngine
    readonly relay: NostrRelayLike
    readonly group: FrostrGroupCredential | string
    readonly share: FrostrShareCredential | string
    readonly hooks?: BifrostPolicyHooks
  }) {
    this.core = opts.core
    this.relay = opts.relay
    this.group =
      typeof opts.group === "string" ? decodeGroupCredential(opts.group) : opts.group
    this.share =
      typeof opts.share === "string" ? decodeShareCredential(opts.share) : opts.share
    if (this.group.threshPk33Hex !== this.share.threshPk33Hex) {
      throw new Error("FrostrShareCredential does not belong to FrostrGroupCredential")
    }
    const derived = this.core.deriveKeypairFromSecret(this.share.transportSecretHex)
    const member = this.group.members.find((m) => m.index === this.share.index)
    if (!member || member.transportPubkeyHex !== derived.pubkeyHex) {
      throw new Error(`Share index ${this.share.index} transport pubkey mismatch with group`)
    }
    this.transportPubkeyHex = derived.pubkeyHex
    this.hooks = opts.hooks ?? {}
  }

  start(): void {
    if (this.sub) return
    const since = Math.floor(Date.now() / 1000) - 10
    this.sub = this.relay.subscribe(
      [
        {
          kinds: [BIFROST_TRANSPORT_KIND],
          "#p": [this.transportPubkeyHex],
          since
        }
      ],
      (ev) => {
        if (this.seenEventIds.has(ev.id)) return
        this.seenEventIds.add(ev.id)
        void this.handleIncomingEvent(ev)
      }
    )
  }

  /**
   * Refreshes subscriptions across newly restored/healthy relays in a `MultiRelayPool`
   * without losing retained Round-1 nonces or active session waiters.
   */
  rebindSubscription(): void {
    this.sub?.close()
    this.sub = null
    this.start()
  }

  stop(): void {
    this.sub?.close()
    this.sub = null
    this.pendingNonces.clear()
    this.sessionWaiters.clear()
  }

  private findMemberByPubkey(transportPubkeyHex: string) {
    return this.group.members.find((m) => m.transportPubkeyHex === transportPubkeyHex)
  }

  private findMemberByIndex(index: number) {
    const m = this.group.members.find((x) => x.index === index)
    if (!m) {
      throw new Error(`Unknown FROSTR member index ${index}`)
    }
    return m
  }

  private async sendToPeer(targetIndex: number, message: BifrostWireMessage): Promise<void> {
    const peer = this.findMemberByIndex(targetIndex)
    const convKey = this.core.singleConversationKey(
      this.share.transportSecretHex,
      peer.transportPubkeyHex
    )
    const plaintext = JSON.stringify(message)
    // Recipient-scoped blinded `h` tag so public relays learn zero plaintext hashes
    const randomTagNonce = crypto.randomBytes(16).toString("hex")
    const blindedH = bytesToHex(sha256Bytes(`${convKey}:${randomTagNonce}`))
    const ciphertext = this.core.nip44EncryptWithConvKey(convKey, plaintext)
    const ev = this.core.signNostrEventSingleKey(this.share.transportSecretHex, {
      created_at: Math.floor(Date.now() / 1000),
      kind: BIFROST_TRANSPORT_KIND,
      tags: [
        ["p", peer.transportPubkeyHex],
        ["h", blindedH],
        ["t", "oa:artifact:v1"]
      ],
      content: ciphertext
    })
    const res = hasFastPublish(this.relay)
      ? await this.relay.publishFastAny(ev, 1, 6_000)
      : await this.relay.publishEvent(ev)
    if (!res.accepted) {
      throw new SovereignBifrostError({
        sessionId: message.sessionId,
        reason: "relay_rejected",
        message: `Relay pool rejected Bifrost ${message.type}: ${res.message}`
      })
    }
  }

  private async handleIncomingEvent(ev: SignedNostrEvent): Promise<void> {
    const sender = this.findMemberByPubkey(ev.pubkey)
    if (!sender || sender.index === this.share.index) return
    let msg: BifrostWireMessage
    try {
      const convKey = this.core.singleConversationKey(
        this.share.transportSecretHex,
        sender.transportPubkeyHex
      )
      const plaintext = this.core.nip44DecryptWithConvKey(convKey, ev.content)
      msg = JSON.parse(plaintext) as BifrostWireMessage
    } catch {
      return
    }
    if (msg.fromIndex !== sender.index) return

    // Deduplicate logical frame across multi-relay fan-out so single-use FROST nonces are never double-consumed
    const frameKey = `${msg.sessionId}:${sender.index}:${msg.type}`
    if (this.processedLogicalFrames.has(frameKey)) return
    this.processedLogicalFrames.add(frameKey)
    if (this.processedLogicalFrames.size > 4_096) {
      const oldest = this.processedLogicalFrames.values().next().value
      if (oldest) this.processedLogicalFrames.delete(oldest)
    }

    const waiter = this.sessionWaiters.get(msg.sessionId)
    if (
      waiter &&
      (msg.type === "/pong" ||
        msg.type === "/sign/commit/res" ||
        msg.type === "/sign/partial" ||
        msg.type === "/sign/error" ||
        msg.type === "/ecdh/res" ||
        msg.type === "/ecdh/error")
    ) {
      waiter(msg, sender.index)
      return
    }

    if (msg.type === "/ping") {
      await this.sendToPeer(sender.index, {
        type: "/pong",
        sessionId: msg.sessionId,
        fromIndex: this.share.index
      })
      return
    }

    if (msg.type === "/sign/commit/req") {
      await this.handleCommitReq(sender.index, msg)
      return
    }

    if (msg.type === "/sign/package") {
      await this.handleSigningPackage(sender.index, msg)
      return
    }

    if (msg.type === "/sign/result") {
      this.completedSignResults.set(msg.sessionId, msg.sig64Hex)
      return
    }

    if (msg.type === "/ecdh/result") {
      this.completedEcdhSessions.add(msg.sessionId)
      return
    }

    if (msg.type === "/ecdh/req") {
      await this.handleEcdhReq(sender.index, msg)
    }
  }

  getReceivedSignResult(sessionId: string): string | undefined {
    return this.completedSignResults.get(sessionId)
  }

  hasReceivedEcdhResult(sessionId: string): boolean {
    return this.completedEcdhSessions.has(sessionId)
  }

  private async handleCommitReq(
    senderIndex: number,
    msg: Extract<BifrostWireMessage, { readonly type: "/sign/commit/req" }>
  ): Promise<void> {
    if (!msg.signerIds.includes(this.share.index)) {
      await this.sendToPeer(senderIndex, {
        type: "/sign/error",
        sessionId: msg.sessionId,
        fromIndex: this.share.index,
        code: "not_in_signer_set",
        message: "Responder share index is not in signerIds"
      })
      return
    }

    if (this.hooks.authorizeSignCommit) {
      const verdict = await this.hooks.authorizeSignCommit({
        sessionId: msg.sessionId,
        requesterIndex: senderIndex,
        signerIds: msg.signerIds,
        msg32Hex: msg.msg32Hex,
        taprootTweaked: msg.taprootTweaked,
        ...(msg.context ? { context: msg.context } : {})
      })
      if (!verdict.allowed) {
        await this.sendToPeer(senderIndex, {
          type: "/sign/error",
          sessionId: msg.sessionId,
          fromIndex: this.share.index,
          code: verdict.code ?? "policy_refused",
          message: verdict.message ?? "Policy signer refused commit request"
        })
        return
      }
    }

    const nonce = this.core.nonceGen({
      secshare32Hex: this.share.secshare32Hex,
      signerId: this.share.index,
      pubshare33Hex: this.share.pubshare33Hex,
      threshPk33Hex: this.share.threshPk33Hex,
      taprootTweaked: msg.taprootTweaked,
      msg32Hex: msg.msg32Hex
    })
    this.pendingNonces.set(msg.sessionId, {
      secnonce64Hex: nonce.secnonce64Hex,
      pubnonce66Hex: nonce.pubnonce66Hex,
      msg32Hex: msg.msg32Hex,
      taprootTweaked: msg.taprootTweaked,
      requesterIndex: senderIndex,
      createdAtMs: Date.now()
    })
    await this.sendToPeer(senderIndex, {
      type: "/sign/commit/res",
      sessionId: msg.sessionId,
      fromIndex: this.share.index,
      pubnonce66Hex: nonce.pubnonce66Hex
    })
  }

  private async handleSigningPackage(
    senderIndex: number,
    msg: Extract<BifrostWireMessage, { readonly type: "/sign/package" }>
  ): Promise<void> {
    const retained = this.pendingNonces.get(msg.sessionId)
    this.pendingNonces.delete(msg.sessionId)
    if (
      !retained ||
      retained.requesterIndex !== senderIndex ||
      retained.msg32Hex !== msg.msg32Hex ||
      retained.taprootTweaked !== msg.taprootTweaked
    ) {
      await this.sendToPeer(senderIndex, {
        type: "/sign/error",
        sessionId: msg.sessionId,
        fromIndex: this.share.index,
        code: "missing_or_mismatched_nonce",
        message: "No matching Round-1 nonce for signing package"
      })
      return
    }

    let treasuryReceiptJson: string | undefined
    if (this.hooks.authorizeSignPackage) {
      let verdict: SignAuthorizationVerdict
      try {
        verdict = await this.hooks.authorizeSignPackage({
          sessionId: msg.sessionId,
          requesterIndex: senderIndex,
          signerIds: msg.signerIds,
          msg32Hex: msg.msg32Hex,
          taprootTweaked: msg.taprootTweaked,
          ...(msg.context ? { context: msg.context } : {})
        })
      } catch (err) {
        await this.sendToPeer(senderIndex, {
          type: "/sign/error",
          sessionId: msg.sessionId,
          fromIndex: this.share.index,
          code: "policy_signer_exception",
          message: err instanceof Error ? err.message : String(err)
        })
        return
      }
      if (!verdict.allowed) {
        await this.sendToPeer(senderIndex, {
          type: "/sign/error",
          sessionId: msg.sessionId,
          fromIndex: this.share.index,
          code: verdict.code ?? "policy_refused",
          message: verdict.message ?? "Policy signer refused signing package"
        })
        return
      }
      treasuryReceiptJson = verdict.treasuryReceiptJson
    }

    try {
      const recomputedAgg = this.core.nonceAgg(msg.pubnonces66Hex)
      if (recomputedAgg !== msg.aggnonce66Hex) {
        throw new Error("Coordinator aggnonce mismatch")
      }
      const signerPubshares = msg.signerIds.map(
        (id) => this.findMemberByIndex(id).pubshare33Hex
      )
      const psig32Hex = this.core.partialSign({
        secnonce64Hex: retained.secnonce64Hex,
        secshare32Hex: this.share.secshare32Hex,
        signerId: this.share.index,
        totalSigners: this.group.totalSigners,
        threshold: this.group.threshold,
        signerIds: msg.signerIds,
        signerPubshares33Hex: signerPubshares,
        threshPk33Hex: this.group.threshPk33Hex,
        aggnonce66Hex: msg.aggnonce66Hex,
        taprootTweaked: msg.taprootTweaked,
        msg32Hex: msg.msg32Hex
      })
      await this.sendToPeer(senderIndex, {
        type: "/sign/partial",
        sessionId: msg.sessionId,
        fromIndex: this.share.index,
        psig32Hex,
        ...(treasuryReceiptJson ? { treasuryReceiptJson } : {})
      })
    } catch (err) {
      await this.sendToPeer(senderIndex, {
        type: "/sign/error",
        sessionId: msg.sessionId,
        fromIndex: this.share.index,
        code: "sign_failed",
        message: err instanceof Error ? err.message : String(err)
      })
    }
  }

  private async handleEcdhReq(
    senderIndex: number,
    msg: Extract<BifrostWireMessage, { readonly type: "/ecdh/req" }>
  ): Promise<void> {
    if (!msg.signerIds.includes(this.share.index)) {
      await this.sendToPeer(senderIndex, {
        type: "/ecdh/error",
        sessionId: msg.sessionId,
        fromIndex: this.share.index,
        code: "not_in_signer_set",
        message: "Responder share index not in ECDH signerIds"
      })
      return
    }
    if (this.hooks.authorizeEcdh) {
      const verdict = await this.hooks.authorizeEcdh({
        sessionId: msg.sessionId,
        requesterIndex: senderIndex,
        signerIds: msg.signerIds,
        peerPubkeyX32Hex: msg.peerPubkeyX32Hex,
        purpose: msg.purpose
      })
      if (!verdict.allowed) {
        await this.sendToPeer(senderIndex, {
          type: "/ecdh/error",
          sessionId: msg.sessionId,
          fromIndex: this.share.index,
          code: verdict.code ?? "ecdh_refused",
          message: verdict.message ?? "Policy signer refused ECDH decryption"
        })
        return
      }
    }
    try {
      const partial33Hex = this.core.ecdhPartial({
        secshare32Hex: this.share.secshare32Hex,
        signerId: this.share.index,
        signerIds: msg.signerIds,
        peerPubkeyX32Hex: msg.peerPubkeyX32Hex
      })
      await this.sendToPeer(senderIndex, {
        type: "/ecdh/res",
        sessionId: msg.sessionId,
        fromIndex: this.share.index,
        partial33Hex
      })
    } catch (err) {
      await this.sendToPeer(senderIndex, {
        type: "/ecdh/error",
        sessionId: msg.sessionId,
        fromIndex: this.share.index,
        code: "ecdh_failed",
        message: err instanceof Error ? err.message : String(err)
      })
    }
  }

  private async collectPeerResponses<T extends BifrostWireMessage["type"]>(opts: {
    readonly sessionId: string
    readonly peerIndices: ReadonlyArray<number>
    readonly expectedType: T
    readonly errorType: "/sign/error" | "/ecdh/error"
    readonly sendRequests: () => Promise<void>
    readonly timeoutMs: number
  }): Promise<ReadonlyMap<number, Extract<BifrostWireMessage, { readonly type: T }>>> {
    this.start()
    const { promise, resolve, reject } = makeDeferredPromise<
      ReadonlyMap<number, Extract<BifrostWireMessage, { readonly type: T }>>
    >()
    const results = new Map<
      number,
      Extract<BifrostWireMessage, { readonly type: T }>
    >()
    const needed = new Set(opts.peerIndices)
    const timer = startCancellableDeadline(opts.timeoutMs, () => {
      this.sessionWaiters.delete(opts.sessionId)
      reject(
        new SovereignBifrostError({
          sessionId: opts.sessionId,
          reason: "timeout",
          message: `Timed out awaiting ${opts.expectedType} from peers [${Array.from(needed).join(",")}]`
        })
      )
    })

    this.sessionWaiters.set(opts.sessionId, (msg, senderIndex) => {
      if (!needed.has(senderIndex)) return
      if (msg.type === opts.errorType) {
        timer.cancel()
        this.sessionWaiters.delete(opts.sessionId)
        reject(
          new SovereignBifrostError({
            sessionId: opts.sessionId,
            reason: msg.code,
            message: `Peer ${senderIndex} refused (${msg.code}): ${msg.message}`
          })
        )
        return
      }
      if (msg.type === opts.expectedType) {
        results.set(
          senderIndex,
          msg as Extract<BifrostWireMessage, { readonly type: T }>
        )
        if (results.size === needed.size) {
          timer.cancel()
          this.sessionWaiters.delete(opts.sessionId)
          resolve(results)
        }
      }
    })

    opts.sendRequests().catch((err) => {
      timer.cancel()
      this.sessionWaiters.delete(opts.sessionId)
      reject(err instanceof Error ? err : new Error(String(err)))
    })
    return await promise
  }

  async pingPeer(peerIndex: number, timeoutMs = 5_000): Promise<boolean> {
    const sessionId = `ping-${crypto.randomUUID()}`
    await this.collectPeerResponses({
      sessionId,
      peerIndices: [peerIndex],
      expectedType: "/pong",
      errorType: "/sign/error",
      timeoutMs,
      sendRequests: async () => {
        await this.sendToPeer(peerIndex, {
          type: "/ping",
          sessionId,
          fromIndex: this.share.index
        })
      }
    })
    return true
  }

  async thresholdSignDigest(opts: {
    readonly msg32Hex: string
    readonly peerIndices: ReadonlyArray<number>
    readonly taprootTweaked: boolean
    readonly context?: BifrostSignContext
    readonly broadcastResult?: boolean
    readonly timeoutMs?: number
  }): Promise<ThresholdSignOutcome> {
    const timeoutMs =
      opts.timeoutMs ?? (opts.context?.kind === "taproot_spend" ? 45_000 : 12_000)
    const signerIds = [this.share.index, ...opts.peerIndices].sort((a, b) => a - b)
    if (signerIds.length < this.group.threshold) {
      throw new SovereignBifrostError({
        sessionId: "preflight",
        reason: "below_threshold",
        message: `Need >= ${this.group.threshold} signers, got ${signerIds.length}`
      })
    }

    const commitSessionId = `sign-${crypto.randomUUID()}`
    const ownNonce = this.core.nonceGen({
      secshare32Hex: this.share.secshare32Hex,
      signerId: this.share.index,
      pubshare33Hex: this.share.pubshare33Hex,
      threshPk33Hex: this.share.threshPk33Hex,
      taprootTweaked: opts.taprootTweaked,
      msg32Hex: opts.msg32Hex
    })

    const commitReplies = await this.collectPeerResponses({
      sessionId: commitSessionId,
      peerIndices: opts.peerIndices,
      expectedType: "/sign/commit/res",
      errorType: "/sign/error",
      timeoutMs,
      sendRequests: async () => {
        for (const peerIdx of opts.peerIndices) {
          await this.sendToPeer(peerIdx, {
            type: "/sign/commit/req",
            sessionId: commitSessionId,
            fromIndex: this.share.index,
            signerIds,
            msg32Hex: opts.msg32Hex,
            taprootTweaked: opts.taprootTweaked,
            ...(opts.context ? { context: opts.context } : {})
          })
        }
      }
    })

    const pubnoncesById = new Map<number, string>()
    pubnoncesById.set(this.share.index, ownNonce.pubnonce66Hex)
    for (const [peerIdx, res] of commitReplies.entries()) {
      pubnoncesById.set(peerIdx, res.pubnonce66Hex)
    }
    const orderedPubnonces = signerIds.map((id) => pubnoncesById.get(id)!)
    const orderedPubshares = signerIds.map((id) => this.findMemberByIndex(id).pubshare33Hex)
    const aggnonce66Hex = this.core.nonceAgg(orderedPubnonces)

    const ownPsig = this.core.partialSign({
      secnonce64Hex: ownNonce.secnonce64Hex,
      secshare32Hex: this.share.secshare32Hex,
      signerId: this.share.index,
      totalSigners: this.group.totalSigners,
      threshold: this.group.threshold,
      signerIds,
      signerPubshares33Hex: orderedPubshares,
      threshPk33Hex: this.group.threshPk33Hex,
      aggnonce66Hex,
      taprootTweaked: opts.taprootTweaked,
      msg32Hex: opts.msg32Hex
    })

    const partialReplies = await this.collectPeerResponses({
      sessionId: commitSessionId,
      peerIndices: opts.peerIndices,
      expectedType: "/sign/partial",
      errorType: "/sign/error",
      timeoutMs,
      sendRequests: async () => {
        for (const peerIdx of opts.peerIndices) {
          await this.sendToPeer(peerIdx, {
            type: "/sign/package",
            sessionId: commitSessionId,
            fromIndex: this.share.index,
            signerIds,
            pubnonces66Hex: orderedPubnonces,
            aggnonce66Hex,
            msg32Hex: opts.msg32Hex,
            taprootTweaked: opts.taprootTweaked,
            ...(opts.context ? { context: opts.context } : {})
          })
        }
      }
    })

    const psigsById = new Map<number, string>()
    const treasuryReceiptsJson: Array<string> = []
    psigsById.set(this.share.index, ownPsig)
    for (const [peerIdx, res] of partialReplies.entries()) {
      psigsById.set(peerIdx, res.psig32Hex)
      if (res.treasuryReceiptJson) {
        treasuryReceiptsJson.push(res.treasuryReceiptJson)
      }
    }
    const orderedPsigs = signerIds.map((id) => psigsById.get(id)!)

    const sig64Hex = this.core.partialVerifyAndAgg({
      psigs32Hex: orderedPsigs,
      pubnonces66Hex: orderedPubnonces,
      totalSigners: this.group.totalSigners,
      threshold: this.group.threshold,
      signerIds,
      signerPubshares33Hex: orderedPubshares,
      threshPk33Hex: this.group.threshPk33Hex,
      taprootTweaked: opts.taprootTweaked,
      msg32Hex: opts.msg32Hex
    })

    if (opts.broadcastResult) {
      for (const peerIdx of opts.peerIndices) {
        await this.sendToPeer(peerIdx, {
          type: "/sign/result",
          sessionId: commitSessionId,
          fromIndex: this.share.index,
          sig64Hex
        })
      }
    }

    return { sessionId: commitSessionId, sig64Hex, treasuryReceiptsJson }
  }

  async thresholdSignNostrEvent(
    template: Omit<UnsignedNostrEvent, "pubkey">,
    peerIndices: ReadonlyArray<number>,
    timeoutMs = 10_000
  ): Promise<SignedNostrEvent> {
    const unsigned: UnsignedNostrEvent = {
      pubkey: this.group.agentPubkeyHex,
      created_at: template.created_at,
      kind: template.kind,
      tags: template.tags,
      content: template.content
    }
    const { idHex } = computeNostrEventId(unsigned)
    const { sig64Hex } = await this.thresholdSignDigest({
      msg32Hex: idHex,
      peerIndices,
      taprootTweaked: false,
      context: {
        kind: "nostr_event",
        unsignedEvent: unsigned
      },
      timeoutMs
    })
    const signed: SignedNostrEvent = { ...unsigned, id: idHex, sig: sig64Hex }
    if (!this.core.verifyNostrEvent(signed)) {
      throw new SovereignBifrostError({
        sessionId: idHex,
        reason: "verify_failed",
        message: "Aggregated threshold Nostr signature failed BIP-340 verification"
      })
    }
    return signed
  }

  async thresholdDeriveConversationKey(opts: {
    readonly peerPubkeyX32Hex: string
    readonly peerIndices: ReadonlyArray<number>
    readonly purpose: string
    readonly broadcastResult?: boolean
    readonly timeoutMs?: number
  }): Promise<string> {
    const timeoutMs = opts.timeoutMs ?? 12_000
    const signerIds = [this.share.index, ...opts.peerIndices].sort((a, b) => a - b)
    if (signerIds.length < this.group.threshold) {
      throw new SovereignBifrostError({
        sessionId: "ecdh-preflight",
        reason: "below_threshold",
        message: `Need >= ${this.group.threshold} signers for ECDH, got ${signerIds.length}`
      })
    }
    const sessionId = `ecdh-${crypto.randomUUID()}`
    const ownPartial = this.core.ecdhPartial({
      secshare32Hex: this.share.secshare32Hex,
      signerId: this.share.index,
      signerIds,
      peerPubkeyX32Hex: opts.peerPubkeyX32Hex
    })
    const replies = await this.collectPeerResponses({
      sessionId,
      peerIndices: opts.peerIndices,
      expectedType: "/ecdh/res",
      errorType: "/ecdh/error",
      timeoutMs,
      sendRequests: async () => {
        for (const peerIdx of opts.peerIndices) {
          await this.sendToPeer(peerIdx, {
            type: "/ecdh/req",
            sessionId,
            fromIndex: this.share.index,
            signerIds,
            peerPubkeyX32Hex: opts.peerPubkeyX32Hex,
            purpose: opts.purpose
          })
        }
      }
    })
    const partialsById = new Map<number, string>()
    partialsById.set(this.share.index, ownPartial)
    for (const [peerIdx, res] of replies.entries()) {
      partialsById.set(peerIdx, res.partial33Hex)
    }
    const orderedPartials = signerIds.map((id) => partialsById.get(id)!)
    const convKey = this.core.ecdhCombineConversationKey(orderedPartials)
    if (opts.broadcastResult) {
      for (const peerIdx of opts.peerIndices) {
        await this.sendToPeer(peerIdx, {
          type: "/ecdh/result",
          sessionId,
          fromIndex: this.share.index,
          ok: true
        })
      }
    }
    return convKey
  }

  async thresholdEncryptNip44(opts: {
    readonly peerPubkeyX32Hex: string
    readonly plaintext: string
    readonly peerIndices: ReadonlyArray<number>
    readonly purpose: string
    readonly timeoutMs?: number
  }): Promise<string> {
    const convKey = await this.thresholdDeriveConversationKey(opts)
    return this.core.nip44EncryptWithConvKey(convKey, opts.plaintext)
  }

  async thresholdDecryptNip44(opts: {
    readonly peerPubkeyX32Hex: string
    readonly payload: string
    readonly peerIndices: ReadonlyArray<number>
    readonly purpose: string
    readonly timeoutMs?: number
  }): Promise<string> {
    const convKey = await this.thresholdDeriveConversationKey(opts)
    return this.core.nip44DecryptWithConvKey(convKey, opts.payload)
  }
}
