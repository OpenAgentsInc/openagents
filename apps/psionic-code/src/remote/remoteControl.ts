/**
 * Layer 2/8 — Bidirectional `/remote-control` Bridge & Single-Winner Approval Lock.
 *
 * - `SingleWinnerApprovalBroker` races local TUI vs. remote Web/Mobile approval clients
 *   with a synchronous atomic claim lock so the FIRST responder wins cleanly, subsequent
 *   late responders receive `{ won: false, winner: "local" | "remote" }`, and the tool
 *   approval resolver fires EXACTLY once.
 * - `RemoteControlBridge` attaches an active local `ChatSession` with bidirectional
 *   prompts, file attachments, and approval forwarding over `ResilientRemoteBridge`.
 */
import crypto from "node:crypto"
import type { SessionRunnerShape } from "@openagentsinc/agent/psionic-engine/SessionRunner.ts"
import * as Cause from "effect/Cause"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Stream from "effect/Stream"
import type {
  ToolApprovalDecision,
  ToolApprovalHandler,
  ToolApprovalRequest
} from "../chat/permissions.ts"
import type { ChatImageAttachment, ChatProviderError, ChatTurnEvent } from "../chat/provider.ts"
import { Oa3eSessionCipher, type Oa3eEnvelope } from "./oa3eEnvelope.ts"
import {
  RemotePairingHostSession,
  type RemotePairingDescriptor,
  type RemotePeerHandshakeInit
} from "./pairing.ts"
import {
  ResilientRemoteBridge,
  type RemoteBridgeFrame,
  type RemoteBridgeStats,
  type ResilientRemoteBridgeOptions
} from "./transport.ts"

export type ApprovalWinnerSource = "local" | "remote"

export interface PendingBrokerApproval {
  readonly approvalId: string
  readonly request: ToolApprovalRequest
  readonly createdAt: string
}

export interface ApprovalResolution {
  readonly approvalId: string
  readonly decision: ToolApprovalDecision
  readonly winner: ApprovalWinnerSource
  readonly responderId?: string | undefined
  readonly resolvedAt: string
}

export type ClaimApprovalResult =
  | {
      readonly won: true
      readonly approvalId: string
      readonly winner: ApprovalWinnerSource
      readonly decision: ToolApprovalDecision
      readonly responderId?: string | undefined
    }
  | {
      readonly won: false
      readonly approvalId: string
      readonly winner?: ApprovalWinnerSource | undefined
      readonly decision?: ToolApprovalDecision | undefined
      readonly reason: "already_resolved" | "not_found"
    }

interface BrokerApprovalEntry {
  readonly info: PendingBrokerApproval
  resolved: boolean
  winner?: ApprovalWinnerSource | undefined
  decision?: ToolApprovalDecision | undefined
  responderId?: string | undefined
  resolverInvocations: number
  readonly resolvePromise: (resolution: ApprovalResolution) => void
  timeoutTimer?: ReturnType<typeof setTimeout> | undefined
}

export class SingleWinnerApprovalBroker {
  private readonly pending = new Map<string, BrokerApprovalEntry>()
  private readonly resolvedHistory = new Map<string, ApprovalResolution>()
  private readonly openListeners = new Set<(info: PendingBrokerApproval) => void>()
  private readonly resolveListeners = new Set<(resolution: ApprovalResolution) => void>()
  private readonly maxHistory: number

  constructor(options: { readonly maxHistory?: number | undefined } = {}) {
    this.maxHistory = Math.max(32, options.maxHistory ?? 500)
  }

  onApprovalOpened(listener: (info: PendingBrokerApproval) => void): () => void {
    this.openListeners.add(listener)
    return () => {
      this.openListeners.delete(listener)
    }
  }

  onApprovalResolved(listener: (resolution: ApprovalResolution) => void): () => void {
    this.resolveListeners.add(listener)
    return () => {
      this.resolveListeners.delete(listener)
    }
  }

  listPending(): ReadonlyArray<PendingBrokerApproval> {
    return [...this.pending.values()].map((e) => e.info)
  }

  getResolution(approvalId: string): ApprovalResolution | undefined {
    return this.resolvedHistory.get(approvalId)
  }

  /**
   * Open a new pending approval request that can be raced by local and remote clients.
   */
  requestApproval(
    request: ToolApprovalRequest,
    options: {
      readonly approvalId?: string | undefined
      readonly timeoutMs?: number | undefined
      readonly defaultOnTimeout?: ToolApprovalDecision | undefined
    } = {}
  ): {
    readonly approvalId: string
    readonly info: PendingBrokerApproval
    readonly promise: Promise<ApprovalResolution>
  } {
    const approvalId = options.approvalId?.trim() || `apr_${crypto.randomBytes(6).toString("hex")}`
    if (this.pending.has(approvalId)) {
      throw new Error(`Approval ID '${approvalId}' is already pending.`)
    }

    const info: PendingBrokerApproval = {
      approvalId,
      request,
      createdAt: new Date().toISOString()
    }

    let resolvePromise!: (resolution: ApprovalResolution) => void
    const promise = new Promise<ApprovalResolution>((resolve) => {
      resolvePromise = resolve
    })

    const entry: BrokerApprovalEntry = {
      info,
      resolved: false,
      resolverInvocations: 0,
      resolvePromise
    }

    if (options.timeoutMs !== undefined && options.timeoutMs > 0) {
      entry.timeoutTimer = setTimeout(() => {
        this.claimAndResolve(approvalId, options.defaultOnTimeout ?? "deny", "local", "timeout")
      }, options.timeoutMs)
      entry.timeoutTimer.unref()
    }

    this.pending.set(approvalId, entry)
    for (const listener of this.openListeners) {
      listener(info)
    }

    return { approvalId, info, promise }
  }

  /**
   * Atomically claim and resolve a pending approval.
   *
   * Because the check-and-set executes synchronously in a single JS turn, the FIRST
   * caller wins atomically, the tool resolver fires EXACTLY once, and every subsequent
   * responder receives `{ won: false, winner: "local" | "remote", reason: "already_resolved" }`.
   */
  claimAndResolve(
    approvalId: string,
    decision: ToolApprovalDecision,
    source: ApprovalWinnerSource,
    responderId?: string
  ): ClaimApprovalResult {
    const entry = this.pending.get(approvalId)
    if (!entry) {
      const prior = this.resolvedHistory.get(approvalId)
      if (prior) {
        return {
          won: false,
          approvalId,
          winner: prior.winner,
          decision: prior.decision,
          reason: "already_resolved"
        }
      }
      return {
        won: false,
        approvalId,
        reason: "not_found"
      }
    }

    if (entry.resolved) {
      return {
        won: false,
        approvalId,
        winner: entry.winner,
        decision: entry.decision,
        reason: "already_resolved"
      }
    }

    // Atomic synchronous claim
    entry.resolved = true
    entry.winner = source
    entry.decision = decision
    entry.responderId = responderId
    entry.resolverInvocations += 1

    if (entry.timeoutTimer) {
      clearTimeout(entry.timeoutTimer)
      entry.timeoutTimer = undefined
    }
    this.pending.delete(approvalId)

    const resolution: ApprovalResolution = {
      approvalId,
      decision,
      winner: source,
      ...(responderId !== undefined ? { responderId } : {}),
      resolvedAt: new Date().toISOString()
    }
    this.resolvedHistory.set(approvalId, resolution)
    if (this.resolvedHistory.size > this.maxHistory) {
      const firstKey = this.resolvedHistory.keys().next().value
      if (firstKey !== undefined) {
        this.resolvedHistory.delete(firstKey)
      }
    }

    entry.resolvePromise(resolution)
    for (const listener of this.resolveListeners) {
      listener(resolution)
    }

    return {
      won: true,
      approvalId,
      winner: source,
      decision,
      ...(responderId !== undefined ? { responderId } : {})
    }
  }

  /**
   * Create a `ToolApprovalHandler` that races an optional local TUI handler against
   * remote approval responses via this broker's atomic single-winner lock.
   */
  createToolApprovalHandler(
    options: {
      readonly localHandler?: ToolApprovalHandler | undefined
      readonly onOpened?: ((info: PendingBrokerApproval) => void) | undefined
      readonly onResolved?: ((resolution: ApprovalResolution) => void) | undefined
      readonly timeoutMs?: number | undefined
    } = {}
  ): ToolApprovalHandler {
    return async (request: ToolApprovalRequest): Promise<ToolApprovalDecision> => {
      const opened = this.requestApproval(request, {
        ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {})
      })
      options.onOpened?.(opened.info)

      if (options.localHandler) {
        void Promise.resolve(options.localHandler(request))
          .then((decision) => {
            this.claimAndResolve(opened.approvalId, decision, "local", "local-tui")
          })
          .catch(() => {
            // If local UI cancels/throws, keep waiting for remote or timeout
          })
      }

      const resolution = await opened.promise
      options.onResolved?.(resolution)
      return resolution.decision
    }
  }

  cancelAllPending(decision: ToolApprovalDecision = "deny"): void {
    for (const approvalId of [...this.pending.keys()]) {
      this.claimAndResolve(approvalId, decision, "local", "cancelled")
    }
  }
}

export interface RemoteFileAttachment {
  readonly name: string
  readonly mediaType: string
  readonly dataBase64?: string | undefined
  readonly textContent?: string | undefined
}

export interface RemoteControlSessionLike {
  readonly getSessionId: () => string
  readonly getSessionRunner?: (() => SessionRunnerShape) | undefined
  readonly streamTurn: (
    userPrompt: string,
    options?: {
      readonly signal?: AbortSignal | undefined
      readonly fetchImpl?: typeof fetch | undefined
      readonly onApprovalRequest?: ToolApprovalHandler | undefined
      readonly images?: ReadonlyArray<ChatImageAttachment> | undefined
    }
  ) => Stream.Stream<ChatTurnEvent, ChatProviderError>
}

export interface RemoteControlBridgeOptions {
  readonly session: RemoteControlSessionLike
  readonly relayUrl?: string | undefined
  readonly enableOa3e?: boolean | undefined
  readonly suppressIfComputerFocused?: boolean | undefined
  readonly pairingCode?: string | undefined
  readonly transportOptions?: Omit<ResilientRemoteBridgeOptions, "sessionId"> | undefined
  readonly localApprovalHandler?: ToolApprovalHandler | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly approvalTimeoutMs?: number | undefined
}

export interface RemoteControlStatus {
  readonly active: boolean
  readonly sessionId: string
  readonly epoch: number
  readonly pendingApprovals: number
  readonly activeTurns: number
  readonly pairingCode?: string | undefined
  readonly pairingQrUri?: string | undefined
  readonly keySuite?: "X25519+ML-KEM-768" | "X25519" | undefined
  readonly oa3eEncrypted?: boolean | undefined
  readonly relayUrl?: string | undefined
  readonly suppressIfComputerFocused?: boolean | undefined
  readonly transport: RemoteBridgeStats
}

function splitRemoteAttachments(attachments: ReadonlyArray<RemoteFileAttachment>): {
  readonly images: ReadonlyArray<ChatImageAttachment>
  readonly textBlocks: ReadonlyArray<string>
} {
  const images: Array<ChatImageAttachment> = []
  const textBlocks: Array<string> = []
  for (const att of attachments) {
    if (att.mediaType.startsWith("image/") && att.dataBase64) {
      images.push({
        mediaType: att.mediaType,
        dataBase64: att.dataBase64,
        label: att.name
      })
    } else if (att.textContent !== undefined) {
      textBlocks.push(`[Attachment: ${att.name} (${att.mediaType})]\n${att.textContent}`)
    } else if (att.dataBase64 !== undefined) {
      const decoded = Buffer.from(att.dataBase64, "base64").toString("utf8")
      textBlocks.push(`[Attachment: ${att.name} (${att.mediaType})]\n${decoded}`)
    }
  }
  return { images, textBlocks }
}

export class RemoteControlBridge {
  readonly sessionId: string
  readonly pairing: RemotePairingHostSession
  readonly cipher: Oa3eSessionCipher
  readonly transport: ResilientRemoteBridge
  readonly approvalBroker: SingleWinnerApprovalBroker

  private readonly session: RemoteControlSessionLike
  private readonly localApprovalHandler?: ToolApprovalHandler | undefined
  private readonly fetchImpl?: typeof fetch | undefined
  private readonly approvalTimeoutMs?: number | undefined
  private readonly enableOa3e: boolean

  private active = false
  private activeTurnCount = 0
  private readonly activeTurnControllers = new Set<AbortController>()
  private unsubscribeInbound: (() => void) | undefined

  constructor(options: RemoteControlBridgeOptions) {
    this.session = options.session
    this.sessionId = options.session.getSessionId()
    this.localApprovalHandler = options.localApprovalHandler
    this.fetchImpl = options.fetchImpl
    this.approvalTimeoutMs = options.approvalTimeoutMs
    this.enableOa3e = options.enableOa3e ?? true
    const resolvedRelayUrl =
      options.relayUrl ??
      options.transportOptions?.relayUrl ??
      options.transportOptions?.uploadUrl ??
      (process.env["PSIONIC_REMOTE_CONTROL_URL"]?.trim() || undefined)
    this.pairing = new RemotePairingHostSession({
      sessionId: this.sessionId,
      relayUrl: resolvedRelayUrl,
      pairingCode: options.pairingCode
    })
    this.cipher =
      options.transportOptions?.cipher ??
      new Oa3eSessionCipher({
        sessionId: this.sessionId,
        sessionKey: this.pairing.getSessionKey(),
        pqHybrid: this.pairing.descriptor.keySuite === "X25519+ML-KEM-768"
      })
    const suppressFocus =
      options.suppressIfComputerFocused ??
      options.transportOptions?.suppressIfComputerFocused ??
      true
    this.transport = new ResilientRemoteBridge({
      sessionId: this.sessionId,
      ...(resolvedRelayUrl ? { relayUrl: resolvedRelayUrl } : {}),
      fetchImpl: options.fetchImpl,
      ...options.transportOptions,
      suppressIfComputerFocused: suppressFocus,
      ...(this.enableOa3e ? { cipher: this.cipher } : {})
    })
    this.approvalBroker = new SingleWinnerApprovalBroker()
  }

  getPairingDescriptor(): RemotePairingDescriptor {
    return this.pairing.descriptor
  }

  acceptPeerHandshake(peer: RemotePeerHandshakeInit): Buffer {
    const derivedKey = this.pairing.acceptPeerHandshake(peer)
    this.cipher.rotateKey(
      derivedKey,
      undefined,
      Boolean(
        peer.mlKem768CiphertextBase64Url && this.pairing.descriptor.mlKem768PublicKeySpkiBase64Url
      )
    )
    return derivedKey
  }

  receiveEncryptedEnvelope(envelopeOrWire: Oa3eEnvelope | string | Uint8Array) {
    return this.transport.receiveEncryptedEnvelope(envelopeOrWire)
  }

  recordDesktopFocusActivity(focused: boolean, nowMs: number = Date.now()): void {
    this.transport.recordDesktopFocusActivity(focused, nowMs)
  }

  emitPresenceHeartbeat(nowMs: number = Date.now()): RemoteBridgeFrame {
    return this.transport.emitPresenceHeartbeat(nowMs)
  }

  isActive(): boolean {
    return this.active
  }

  start(): RemoteControlStatus {
    if (this.active) return this.getStatus()
    this.active = true
    this.unsubscribeInbound = this.transport.onInboundFrame((frame) => {
      void this.processAcceptedInboundFrame(frame)
    })
    this.transport.enqueueOutbound("event", {
      type: "remote_control_started",
      sessionId: this.sessionId,
      pairingCode: this.pairing.descriptor.pairingCode,
      keySuite: this.pairing.descriptor.keySuite,
      suppressIfComputerFocused: this.transport.suppressIfComputerFocused
    })
    this.transport.emitPresenceHeartbeat()
    return this.getStatus()
  }

  stop(): RemoteControlStatus {
    if (!this.active) return this.getStatus()
    this.active = false
    this.unsubscribeInbound?.()
    this.unsubscribeInbound = undefined
    for (const controller of this.activeTurnControllers) {
      controller.abort(new Error("Remote control bridge stopped"))
    }
    this.activeTurnControllers.clear()
    this.approvalBroker.cancelAllPending("deny")
    this.transport.enqueueOutbound("event", {
      type: "remote_control_stopped",
      sessionId: this.sessionId
    })
    this.transport.disconnect()
    return this.getStatus()
  }

  getStatus(): RemoteControlStatus {
    const stats = this.transport.getStats()
    return {
      active: this.active,
      sessionId: this.sessionId,
      epoch: this.transport.epoch,
      pendingApprovals: this.approvalBroker.listPending().length,
      activeTurns: this.activeTurnCount,
      pairingCode: this.pairing.descriptor.pairingCode,
      pairingQrUri: this.pairing.descriptor.qrUri,
      keySuite: this.pairing.descriptor.keySuite,
      oa3eEncrypted: Boolean(stats.oa3eEncrypted),
      ...(stats.relayUrl ? { relayUrl: stats.relayUrl } : {}),
      suppressIfComputerFocused: stats.suppressIfComputerFocused ?? true,
      transport: stats
    }
  }

  formatStatus(): string {
    const s = this.getStatus()
    return [
      `Remote Control: ${s.active ? "ACTIVE" : "OFF"}`,
      `Session:        ${s.sessionId}`,
      `Pairing Code:   ${s.pairingCode}`,
      `Pairing URI:    ${s.pairingQrUri}`,
      `Encryption:     ${s.oa3eEncrypted ? `OA3E v3 (${s.keySuite} / AES-256-GCM + zstd>=512B)` : "plaintext"}`,
      `Relay:          ${s.relayUrl ?? "local-buffer (set PSIONIC_REMOTE_CONTROL_URL for WS/HTTP relay)"}`,
      `Focus Gate:     suppressIfComputerFocused=${s.suppressIfComputerFocused}`,
      `Epoch:          ${s.epoch}`,
      `Pending approvals: ${s.pendingApprovals}`,
      `Replay buffer:  ${s.transport.bufferedReplayCount} event(s) (lastAckedSeq=${s.transport.lastAckedSeq}, lastReceivedSeq=${s.transport.lastReceivedSeq})`
    ].join("\n")
  }

  /**
   * Create a racing `ToolApprovalHandler` forwarding approval requests over the remote
   * bridge while simultaneously allowing the local TUI to claim and win first.
   */
  createApprovalHandler(localOverride?: ToolApprovalHandler): ToolApprovalHandler {
    return this.approvalBroker.createToolApprovalHandler({
      localHandler: localOverride ?? this.localApprovalHandler,
      timeoutMs: this.approvalTimeoutMs,
      onOpened: (info) => {
        this.transport.enqueueOutbound("approval_request", {
          approvalId: info.approvalId,
          request: info.request,
          createdAt: info.createdAt
        })
      },
      onResolved: (resolution) => {
        this.transport.enqueueOutbound("approval_response", {
          approvalId: resolution.approvalId,
          decision: resolution.decision,
          winner: resolution.winner,
          resolvedAt: resolution.resolvedAt
        })
      }
    })
  }

  submitLocalApproval(
    approvalId: string,
    decision: ToolApprovalDecision,
    responderId: string = "local-tui"
  ): ClaimApprovalResult {
    return this.approvalBroker.claimAndResolve(approvalId, decision, "local", responderId)
  }

  submitRemoteApproval(
    approvalId: string,
    decision: ToolApprovalDecision,
    responderId: string = "remote-client"
  ): ClaimApprovalResult {
    return this.approvalBroker.claimAndResolve(approvalId, decision, "remote", responderId)
  }

  handleInboundFrame(frame: RemoteBridgeFrame) {
    return this.transport.receiveFrame(frame)
  }

  /**
   * Execute a remote prompt (with optional file/image attachments) on the attached local
   * `ChatSession` and stream all turn events back through `ResilientRemoteBridge`.
   */
  async executeRemotePrompt(
    prompt: string,
    options: {
      readonly attachments?: ReadonlyArray<RemoteFileAttachment> | undefined
      readonly clientMessageId?: string | undefined
      readonly localApprovalHandler?: ToolApprovalHandler | undefined
    } = {}
  ): Promise<{
    readonly ok: boolean
    readonly eventsEmitted: number
    readonly error?: string | undefined
  }> {
    const { images, textBlocks } = splitRemoteAttachments(options.attachments ?? [])
    const combinedPrompt =
      textBlocks.length > 0 ? `${textBlocks.join("\n\n")}\n\n${prompt}` : prompt

    const controller = new AbortController()
    this.activeTurnControllers.add(controller)
    this.activeTurnCount += 1
    let eventsEmitted = 0

    try {
      this.transport.enqueueOutbound(
        "event",
        {
          type: "remote_turn_start",
          prompt: combinedPrompt
        },
        { clientMessageId: options.clientMessageId }
      )
      eventsEmitted += 1

      const approvalHandler = this.createApprovalHandler(options.localApprovalHandler)
      const stream = this.session.streamTurn(combinedPrompt, {
        signal: controller.signal,
        fetchImpl: this.fetchImpl,
        onApprovalRequest: approvalHandler,
        ...(images.length > 0 ? { images } : {})
      })

      const streamEffect = Stream.runForEach(stream, (event) =>
        Effect.sync(() => {
          this.transport.enqueueOutbound("event", {
            type: "turn_event",
            event
          })
          eventsEmitted += 1
        })
      )
      const sessionRunner = this.session.getSessionRunner?.()
      if (!sessionRunner) {
        throw new Error(
          `RemoteControlBridge session '${this.sessionId}' does not expose SessionRunner.`
        )
      }
      await new Promise<void>((resolve, reject) => {
        let streamFailure: unknown
        const fiber = sessionRunner.forkBackgroundSync(
          `remoteControl.turn:${this.sessionId}`,
          streamEffect.pipe(
            Effect.catch((err) =>
              Effect.sync(() => {
                streamFailure = err
              })
            )
          )
        )
        fiber.addObserver((exit) => {
          if (streamFailure !== undefined) {
            reject(
              streamFailure instanceof Error ? streamFailure : new Error(String(streamFailure))
            )
            return
          }
          if (Exit.isFailure(exit)) {
            const sq = Cause.squash(exit.cause)
            reject(sq instanceof Error ? sq : new Error(String(sq)))
            return
          }
          resolve()
        })
      })

      this.transport.enqueueOutbound("event", {
        type: "remote_turn_complete"
      })
      eventsEmitted += 1
      await this.transport.flush()
      return { ok: true, eventsEmitted }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      this.transport.enqueueOutbound("event", {
        type: "remote_turn_error",
        error: message
      })
      eventsEmitted += 1
      await this.transport.flush()
      return { ok: false, eventsEmitted, error: message }
    } finally {
      this.activeTurnControllers.delete(controller)
      this.activeTurnCount = Math.max(0, this.activeTurnCount - 1)
    }
  }

  private async processAcceptedInboundFrame(frame: RemoteBridgeFrame): Promise<void> {
    if (!this.active) return

    if (frame.kind === "approval_response") {
      const approvalId = frame.payload["approvalId"]
      const decision = frame.payload["decision"]
      const responderId = frame.payload["responderId"]
      if (
        typeof approvalId === "string" &&
        (decision === "allow" || decision === "allow-session" || decision === "deny")
      ) {
        this.submitRemoteApproval(
          approvalId,
          decision,
          typeof responderId === "string" ? responderId : "remote-client"
        )
      }
      return
    }

    if (frame.kind === "prompt" || frame.kind === "attachment") {
      const prompt = frame.payload["prompt"]
      const attachments = Array.isArray(frame.payload["attachments"])
        ? (frame.payload["attachments"] as ReadonlyArray<RemoteFileAttachment>)
        : undefined
      if (typeof prompt === "string" && prompt.trim().length > 0) {
        await this.executeRemotePrompt(prompt, {
          attachments,
          clientMessageId: frame.clientMessageId
        })
      }
    }
  }
}
