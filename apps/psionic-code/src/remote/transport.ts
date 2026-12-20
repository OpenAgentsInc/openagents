/**
 * Layer 2/8 — Resilient Remote Control Transport (`ResilientRemoteBridge`).
 *
 * Supports SSE/HTTP and WebSocket-compatible frame schemas with:
 * - Bounded replay buffer (`maxReplayEvents`)
 * - Monotonic sequence-number resume (`lastAckedSeq` / `lastReceivedSeq`)
 * - Epoch fencing (`epoch` rejects stale pre-reconnect senders)
 * - Batched event upload (`batchSize` / `flushIntervalMs`)
 * - Echo & duplicate deduplication by `eventId` (`id`) and `clientMessageId`
 */
import crypto from "node:crypto"
import type { Oa3eEnvelope, Oa3eSessionCipher } from "./oa3eEnvelope.ts"

export interface RemoteWebSocketLike {
  readonly readyState: number
  send(data: string | Uint8Array): void
  close(code?: number, reason?: string): void
  onopen?: ((event: unknown) => void) | null
  onmessage?: ((event: { readonly data: unknown }) => void) | null
  onerror?: ((event: unknown) => void) | null
  onclose?: ((event: unknown) => void) | null
}

export type RemoteBridgeFrameKind =
  | "event"
  | "prompt"
  | "attachment"
  | "approval_request"
  | "approval_response"
  | "ack"
  | "resume"
  | "heartbeat"

export interface RemoteBridgeFrame {
  readonly id: string
  readonly seq: number
  readonly epoch: number
  readonly direction: "outbound" | "inbound"
  readonly kind: RemoteBridgeFrameKind
  readonly clientMessageId?: string | undefined
  readonly timestamp: string
  readonly payload: Readonly<Record<string, unknown>>
}

export interface RemoteBatchUploadPayload {
  readonly sessionId: string
  readonly epoch: number
  readonly lastReceivedSeq: number
  readonly frames: ReadonlyArray<RemoteBridgeFrame>
  readonly oa3eEnvelope?: Oa3eEnvelope | undefined
}

export interface RemoteBatchUploadResult {
  readonly ok: boolean
  readonly ackedSeq?: number | undefined
  readonly error?: string | undefined
}

export type RemoteInboundRejectReason = "stale_epoch" | "echo" | "duplicate"

export type RemoteReceiveFrameResult =
  | {
      readonly accepted: true
      readonly frame: RemoteBridgeFrame
    }
  | {
      readonly accepted: false
      readonly reason: RemoteInboundRejectReason
      readonly currentEpoch: number
      readonly lastReceivedSeq: number
    }

export interface ResilientRemoteBridgeOptions {
  readonly sessionId: string
  /** Configurable `ws://`, `wss://`, `http://`, or `https://` relay URL (falls back to `PSIONIC_REMOTE_CONTROL_URL`). */
  readonly relayUrl?: string | undefined
  /** Optional HTTP endpoint for batched outbound uploads (`POST`). */
  readonly uploadUrl?: string | undefined
  /** Optional bearer token for HTTP upload / WebSocket relay requests. */
  readonly authToken?: string | undefined
  /** Optional `OA3E` v3 E2EE + `zstd` batch cipher. */
  readonly cipher?: Oa3eSessionCipher | undefined
  /** Injectable WebSocket factory for `ws://` / `wss://` relays. */
  readonly webSocketFactory?:
    | ((url: string, headers?: Record<string, string>) => RemoteWebSocketLike)
    | undefined
  /** Suppress mobile/remote push alerts when desktop has active focus/typing (`<= 30s`). */
  readonly suppressIfComputerFocused?: boolean | undefined
  /** Custom batch sender callback (takes precedence over HTTP/WS relay when set). */
  readonly sendBatch?:
    | ((batch: RemoteBatchUploadPayload) => Promise<RemoteBatchUploadResult> | RemoteBatchUploadResult)
    | undefined
  /** Injectable `fetch` implementation for HTTP uploads. */
  readonly fetchImpl?: typeof fetch | undefined
  /** Initial fencing epoch (default: `1`). */
  readonly initialEpoch?: number | undefined
  /** Maximum outbound frames retained in the bounded replay buffer (default: `1000`). */
  readonly maxReplayEvents?: number | undefined
  /** Maximum number of frames uploaded per batch (default: `16`). */
  readonly batchSize?: number | undefined
  /** Auto-flush interval in milliseconds when pending batch is non-empty (default: `50`). */
  readonly flushIntervalMs?: number | undefined
  /** Maximum IDs retained in echo/dedup LRU sets (default: `4096`). */
  readonly maxDedupIds?: number | undefined
}

export interface RemoteBridgeStats {
  readonly sessionId: string
  readonly connected: boolean
  readonly relayUrl?: string | undefined
  readonly relayTransport?: "none" | "http" | "ws" | "custom" | undefined
  readonly oa3eEncrypted?: boolean | undefined
  readonly suppressIfComputerFocused?: boolean | undefined
  readonly currentEpoch: number
  readonly nextOutboundSeq: number
  readonly lastAckedSeq: number
  readonly lastReceivedSeq: number
  readonly bufferedReplayCount: number
  readonly pendingBatchCount: number
  readonly acceptedInboundCount: number
  readonly rejectedStaleEpochCount: number
  readonly rejectedEchoCount: number
  readonly rejectedDuplicateCount: number
  readonly replayedCount: number
  readonly batchesUploadedCount: number
}

class BoundedIdSet {
  private readonly set = new Set<string>()
  private readonly order: Array<string> = []
  private readonly maxSize: number

  constructor(maxSize: number) {
    this.maxSize = Math.max(16, maxSize)
  }

  has(id: string): boolean {
    return this.set.has(id)
  }

  add(id: string): void {
    if (this.set.has(id)) return
    this.set.add(id)
    this.order.push(id)
    if (this.order.length > this.maxSize) {
      const oldest = this.order.shift()
      if (oldest !== undefined) {
        this.set.delete(oldest)
      }
    }
  }
}

export function serializeWebSocketFrame(frame: RemoteBridgeFrame): string {
  return JSON.stringify(frame)
}

export function parseWebSocketFrame(raw: string): RemoteBridgeFrame | undefined {
  try {
    const parsed = JSON.parse(raw) as Partial<RemoteBridgeFrame>
    if (
      parsed &&
      typeof parsed.id === "string" &&
      parsed.id.length > 0 &&
      typeof parsed.seq === "number" &&
      Number.isInteger(parsed.seq) &&
      parsed.seq >= 0 &&
      typeof parsed.epoch === "number" &&
      Number.isInteger(parsed.epoch) &&
      parsed.epoch >= 1 &&
      (parsed.direction === "outbound" || parsed.direction === "inbound") &&
      typeof parsed.kind === "string" &&
      typeof parsed.payload === "object" &&
      parsed.payload !== null
    ) {
      return parsed as RemoteBridgeFrame
    }
    return undefined
  } catch {
    return undefined
  }
}

export class ResilientRemoteBridge {
  readonly sessionId: string
  readonly relayUrl?: string | undefined
  readonly suppressIfComputerFocused: boolean
  private readonly uploadUrl?: string | undefined
  private readonly authToken?: string | undefined
  private cipher?: Oa3eSessionCipher | undefined
  private readonly webSocketFactory?:
    | ((url: string, headers?: Record<string, string>) => RemoteWebSocketLike)
    | undefined
  private wsClient: RemoteWebSocketLike | undefined
  private desktopFocused = false
  private lastDesktopInputAtMs: number | null = null
  private readonly sendBatchImpl?:
    | ((batch: RemoteBatchUploadPayload) => Promise<RemoteBatchUploadResult> | RemoteBatchUploadResult)
    | undefined
  private readonly fetchImpl: typeof fetch
  private readonly maxReplayEvents: number
  private readonly batchSize: number
  private readonly flushIntervalMs: number

  private connected = true
  private currentEpoch: number
  private nextOutboundSeq = 1
  private lastAckedSeq = 0
  private lastReceivedSeq = 0

  private readonly replayBuffer: Array<RemoteBridgeFrame> = []
  private readonly pendingBatch: Array<RemoteBridgeFrame> = []
  private readonly outboundEventIds: BoundedIdSet
  private readonly outboundClientMessageIds: BoundedIdSet
  private readonly seenInboundEventIds: BoundedIdSet
  private readonly seenInboundClientMessageIds: BoundedIdSet
  private readonly inboundListeners = new Set<(frame: RemoteBridgeFrame) => void>()

  private flushTimer: ReturnType<typeof setTimeout> | undefined
  private flushInFlight: Promise<boolean> | undefined

  private acceptedInboundCount = 0
  private rejectedStaleEpochCount = 0
  private rejectedEchoCount = 0
  private rejectedDuplicateCount = 0
  private replayedCount = 0
  private batchesUploadedCount = 0

  constructor(options: ResilientRemoteBridgeOptions) {
    this.sessionId = options.sessionId
    const envRelay = process.env["PSIONIC_REMOTE_CONTROL_URL"]?.trim() || undefined
    const resolvedRelay = options.relayUrl?.trim() || options.uploadUrl?.trim() || envRelay
    this.relayUrl = resolvedRelay
    this.uploadUrl =
      resolvedRelay && /^https?:\/\//i.test(resolvedRelay) ? resolvedRelay : options.uploadUrl
    this.authToken = options.authToken ?? process.env["PSIONIC_REMOTE_CONTROL_TOKEN"]?.trim()
    this.cipher = options.cipher
    this.webSocketFactory = options.webSocketFactory
    this.suppressIfComputerFocused = options.suppressIfComputerFocused ?? true
    this.sendBatchImpl = options.sendBatch
    this.fetchImpl = options.fetchImpl ?? fetch
    this.currentEpoch = Math.max(1, options.initialEpoch ?? 1)
    this.maxReplayEvents = Math.max(8, options.maxReplayEvents ?? 1_000)
    this.batchSize = Math.max(1, options.batchSize ?? 16)
    this.flushIntervalMs = Math.max(0, options.flushIntervalMs ?? 50)
    const maxDedup = Math.max(64, options.maxDedupIds ?? 4_096)
    this.outboundEventIds = new BoundedIdSet(maxDedup)
    this.outboundClientMessageIds = new BoundedIdSet(maxDedup)
    this.seenInboundEventIds = new BoundedIdSet(maxDedup)
    this.seenInboundClientMessageIds = new BoundedIdSet(maxDedup)
  }

  get epoch(): number {
    return this.currentEpoch
  }

  get ackedSeq(): number {
    return this.lastAckedSeq
  }

  get receivedSeq(): number {
    return this.lastReceivedSeq
  }

  isConnected(): boolean {
    return this.connected
  }

  onInboundFrame(listener: (frame: RemoteBridgeFrame) => void): () => void {
    this.inboundListeners.add(listener)
    return () => {
      this.inboundListeners.delete(listener)
    }
  }

  setCipher(cipher: Oa3eSessionCipher | undefined): void {
    this.cipher = cipher
  }

  getCipher(): Oa3eSessionCipher | undefined {
    return this.cipher
  }

  recordDesktopFocusActivity(focused: boolean, nowMs: number = Date.now()): void {
    this.desktopFocused = focused
    if (focused) {
      this.lastDesktopInputAtMs = nowMs
    }
  }

  shouldSuppressRemoteAlert(nowMs: number = Date.now(), graceMs = 30_000): boolean {
    if (!this.suppressIfComputerFocused || !this.desktopFocused) return false
    if (this.lastDesktopInputAtMs === null) return this.desktopFocused
    const elapsed = nowMs - this.lastDesktopInputAtMs
    return elapsed >= -5_000 && elapsed <= graceMs
  }

  emitPresenceHeartbeat(nowMs: number = Date.now()): RemoteBridgeFrame {
    return this.enqueueOutbound("heartbeat", {
      type: "desktop_presence_heartbeat",
      suppressIfComputerFocused: this.suppressIfComputerFocused,
      desktopFocused: this.desktopFocused,
      lastDesktopInputAtMs: this.lastDesktopInputAtMs,
      suppressRemoteNotification: this.shouldSuppressRemoteAlert(nowMs),
      atMs: nowMs
    })
  }

  receiveEncryptedEnvelope(envelopeOrWire: Oa3eEnvelope | string | Uint8Array): ReadonlyArray<RemoteReceiveFrameResult> {
    if (!this.cipher) {
      throw new Error("OA3E cipher is not configured on this transport.")
    }
    const decoded = this.cipher.openJson<RemoteBatchUploadPayload | RemoteBridgeFrame>(envelopeOrWire)
    if (decoded && typeof decoded === "object" && "frames" in decoded && Array.isArray(decoded.frames)) {
      return decoded.frames.map((frame) => this.receiveFrame(frame))
    }
    return [this.receiveFrame(decoded as RemoteBridgeFrame)]
  }

  private get isWsRelay(): boolean {
    return Boolean(this.relayUrl && /^wss?:\/\//i.test(this.relayUrl))
  }

  private get hasRelaySink(): boolean {
    return Boolean(this.sendBatchImpl || this.uploadUrl || this.isWsRelay)
  }

  getStats(): RemoteBridgeStats {
    const relayTransport = this.sendBatchImpl
      ? "custom"
      : this.isWsRelay
        ? "ws"
        : this.uploadUrl
          ? "http"
          : "none"
    return {
      sessionId: this.sessionId,
      connected: this.connected,
      ...(this.relayUrl ? { relayUrl: this.relayUrl } : {}),
      relayTransport,
      oa3eEncrypted: Boolean(this.cipher),
      suppressIfComputerFocused: this.suppressIfComputerFocused,
      currentEpoch: this.currentEpoch,
      nextOutboundSeq: this.nextOutboundSeq,
      lastAckedSeq: this.lastAckedSeq,
      lastReceivedSeq: this.lastReceivedSeq,
      bufferedReplayCount: this.replayBuffer.length,
      pendingBatchCount: this.pendingBatch.length,
      acceptedInboundCount: this.acceptedInboundCount,
      rejectedStaleEpochCount: this.rejectedStaleEpochCount,
      rejectedEchoCount: this.rejectedEchoCount,
      rejectedDuplicateCount: this.rejectedDuplicateCount,
      replayedCount: this.replayedCount,
      batchesUploadedCount: this.batchesUploadedCount
    }
  }

  getReplayBufferSnapshot(sinceSeq: number = 0): ReadonlyArray<RemoteBridgeFrame> {
    return this.replayBuffer.filter((f) => f.seq > sinceSeq)
  }

  /**
   * Enqueue an outbound frame into the bounded replay buffer and batched upload queue.
   */
  enqueueOutbound(
    kind: RemoteBridgeFrameKind,
    payload: Readonly<Record<string, unknown>>,
    options: {
      readonly eventId?: string | undefined
      readonly clientMessageId?: string | undefined
    } = {}
  ): RemoteBridgeFrame {
    const seq = this.nextOutboundSeq
    this.nextOutboundSeq += 1
    const id = options.eventId?.trim() || `evt_${seq}_${crypto.randomBytes(4).toString("hex")}`
    const clientMessageId = options.clientMessageId?.trim() || undefined

    const frame: RemoteBridgeFrame = {
      id,
      seq,
      epoch: this.currentEpoch,
      direction: "outbound",
      kind,
      ...(clientMessageId !== undefined ? { clientMessageId } : {}),
      timestamp: new Date().toISOString(),
      payload
    }

    this.outboundEventIds.add(id)
    if (clientMessageId) {
      this.outboundClientMessageIds.add(clientMessageId)
    }

    this.replayBuffer.push(frame)
    if (this.replayBuffer.length > this.maxReplayEvents) {
      this.replayBuffer.splice(0, this.replayBuffer.length - this.maxReplayEvents)
    }

    this.pendingBatch.push(frame)
    if (this.connected) {
      if (this.pendingBatch.length >= this.batchSize) {
        void this.flush()
      } else {
        this.scheduleFlush()
      }
    }

    return frame
  }

  /**
   * Advance `lastAckedSeq` monotonically when the remote peer acknowledges receipt.
   */
  acknowledge(seq: number): number {
    if (Number.isInteger(seq) && seq > this.lastAckedSeq) {
      this.lastAckedSeq = seq
    }
    return this.lastAckedSeq
  }

  /**
   * Explicitly fence out any inbound frames from epochs older than `nextEpoch`.
   */
  fenceEpoch(nextEpoch: number): number {
    if (Number.isInteger(nextEpoch) && nextEpoch > this.currentEpoch) {
      this.currentEpoch = nextEpoch
    }
    return this.currentEpoch
  }

  /**
   * Mark the transport disconnected; new outbound events continue buffering in the
   * bounded replay buffer until `reconnect()` resumes from `lastAckedSeq`.
   */
  disconnect(): void {
    this.connected = false
    if (this.flushTimer) {
      clearTimeout(this.flushTimer)
      this.flushTimer = undefined
    }
    if (this.wsClient) {
      try {
        this.wsClient.close(1000, "disconnect")
      } catch {
        // ignore close failure
      }
      this.wsClient = undefined
    }
  }

  /**
   * Reconnect with a bumped fencing epoch (`currentEpoch + 1`), re-queuing all buffered
   * outbound frames after `remoteLastReceivedSeq ?? lastAckedSeq` under the new epoch
   * while preserving original `seq` and `id` for exact deduplication on the peer.
   */
  async reconnect(
    options: {
      readonly remoteLastReceivedSeq?: number | undefined
      readonly autoFlush?: boolean | undefined
    } = {}
  ): Promise<{
    readonly epoch: number
    readonly resumeFromSeq: number
    readonly replayedFrames: ReadonlyArray<RemoteBridgeFrame>
    readonly flushed: boolean
  }> {
    this.currentEpoch += 1
    this.connected = true

    const resumeFromSeq = Math.max(
      this.lastAckedSeq,
      options.remoteLastReceivedSeq ?? this.lastAckedSeq
    )
    if (options.remoteLastReceivedSeq !== undefined) {
      this.acknowledge(options.remoteLastReceivedSeq)
    }

    const toReplay = this.replayBuffer
      .filter((f) => f.seq > resumeFromSeq)
      .map((f): RemoteBridgeFrame => ({
        ...f,
        epoch: this.currentEpoch
      }))

    // Replace pending batch with the exact deduplicated replay slice
    this.pendingBatch.length = 0
    for (const frame of toReplay) {
      this.pendingBatch.push(frame)
    }
    this.replayedCount += toReplay.length

    let flushed = false
    if (options.autoFlush !== false && this.pendingBatch.length > 0) {
      flushed = await this.flush()
    }

    return {
      epoch: this.currentEpoch,
      resumeFromSeq,
      replayedFrames: toReplay,
      flushed
    }
  }

  /**
   * Process an inbound frame from a remote client/relay with strict epoch fencing,
   * echo suppression, and sequence/ID deduplication.
   */
  receiveFrame(frame: RemoteBridgeFrame): RemoteReceiveFrameResult {
    // 1. Epoch fencing: reject any stale pre-reconnect sender frame
    if (frame.epoch < this.currentEpoch) {
      this.rejectedStaleEpochCount += 1
      return {
        accepted: false,
        reason: "stale_epoch",
        currentEpoch: this.currentEpoch,
        lastReceivedSeq: this.lastReceivedSeq
      }
    }

    // 2. Echo suppression: reject frames that originated from this bridge
    if (
      this.outboundEventIds.has(frame.id) ||
      (frame.clientMessageId !== undefined &&
        this.outboundClientMessageIds.has(frame.clientMessageId))
    ) {
      this.rejectedEchoCount += 1
      return {
        accepted: false,
        reason: "echo",
        currentEpoch: this.currentEpoch,
        lastReceivedSeq: this.lastReceivedSeq
      }
    }

    // 3. Duplicate suppression by eventId, clientMessageId, or overlapping sequence number
    if (
      this.seenInboundEventIds.has(frame.id) ||
      (frame.clientMessageId !== undefined &&
        this.seenInboundClientMessageIds.has(frame.clientMessageId)) ||
      (frame.seq > 0 && frame.seq <= this.lastReceivedSeq)
    ) {
      this.rejectedDuplicateCount += 1
      return {
        accepted: false,
        reason: "duplicate",
        currentEpoch: this.currentEpoch,
        lastReceivedSeq: this.lastReceivedSeq
      }
    }

    if (frame.epoch > this.currentEpoch) {
      this.currentEpoch = frame.epoch
    }

    this.seenInboundEventIds.add(frame.id)
    if (frame.clientMessageId !== undefined) {
      this.seenInboundClientMessageIds.add(frame.clientMessageId)
    }
    if (frame.seq > this.lastReceivedSeq) {
      this.lastReceivedSeq = frame.seq
    }

    if (frame.kind === "ack") {
      const ackSeq = frame.payload["ackedSeq"]
      if (typeof ackSeq === "number" && Number.isInteger(ackSeq)) {
        this.acknowledge(ackSeq)
      }
    }

    this.acceptedInboundCount += 1
    for (const listener of this.inboundListeners) {
      listener(frame)
    }

    return {
      accepted: true,
      frame
    }
  }

  /**
   * Flush pending outbound frames in batches of `batchSize`.
   */
  async flush(): Promise<boolean> {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer)
      this.flushTimer = undefined
    }
    if (!this.connected || this.pendingBatch.length === 0) {
      return true
    }
    if (!this.hasRelaySink) {
      return true
    }
    if (this.flushInFlight) {
      return this.flushInFlight
    }

    const doFlush = async (): Promise<boolean> => {
      while (this.connected && this.pendingBatch.length > 0) {
        const chunk = this.pendingBatch.slice(0, this.batchSize)
        const payload: RemoteBatchUploadPayload = {
          sessionId: this.sessionId,
          epoch: this.currentEpoch,
          lastReceivedSeq: this.lastReceivedSeq,
          frames: chunk
        }
        const res = await this.deliverBatch(payload)
        if (!res.ok) {
          return false
        }
        this.pendingBatch.splice(0, chunk.length)
        this.batchesUploadedCount += 1
        if (res.ackedSeq !== undefined) {
          this.acknowledge(res.ackedSeq)
        }
      }
      return true
    }

    this.flushInFlight = doFlush().finally(() => {
      this.flushInFlight = undefined
    })
    return this.flushInFlight
  }

  dispose(): void {
    this.disconnect()
    this.inboundListeners.clear()
  }

  private scheduleFlush(): void {
    if (this.flushTimer || !this.connected) return
    if (!this.hasRelaySink) return
    this.flushTimer = setTimeout(() => {
      this.flushTimer = undefined
      void this.flush()
    }, this.flushIntervalMs)
    this.flushTimer.unref()
  }

  private ensureWebSocket(): RemoteWebSocketLike | undefined {
    if (!this.isWsRelay || !this.relayUrl) return undefined
    if (this.wsClient && this.wsClient.readyState <= 1) {
      return this.wsClient
    }
    const headers: Record<string, string> = {}
    if (this.authToken) {
      headers["authorization"] = `Bearer ${this.authToken}`
    }
    const ws = this.webSocketFactory
      ? this.webSocketFactory(this.relayUrl, headers)
      : (new WebSocket(this.relayUrl) as unknown as RemoteWebSocketLike)
    ws.onmessage = (ev) => {
      try {
        const raw = typeof ev.data === "string" ? ev.data : Buffer.from(ev.data as Uint8Array).toString("utf8")
        const parsed = JSON.parse(raw) as Partial<Oa3eEnvelope> & Record<string, unknown>
        if (parsed?.magic === "OA3E" && this.cipher) {
          this.receiveEncryptedEnvelope(parsed as Oa3eEnvelope)
        } else {
          const frame = parseWebSocketFrame(raw)
          if (frame) this.receiveFrame(frame)
        }
      } catch {
        // ignore malformed inbound socket payload
      }
    }
    this.wsClient = ws
    return ws
  }

  private async deliverBatch(payload: RemoteBatchUploadPayload): Promise<RemoteBatchUploadResult> {
    try {
      const oa3eEnvelope = this.cipher ? this.cipher.sealJson(payload) : undefined
      const enrichedPayload: RemoteBatchUploadPayload = oa3eEnvelope
        ? { ...payload, oa3eEnvelope }
        : payload

      if (this.sendBatchImpl) {
        return await this.sendBatchImpl(enrichedPayload)
      }
      if (this.isWsRelay) {
        const ws = this.ensureWebSocket()
        if (!ws) return { ok: false, error: "WebSocket unavailable" }
        const wireText = oa3eEnvelope ? JSON.stringify(oa3eEnvelope) : JSON.stringify(payload)
        ws.send(wireText)
        const lastSeq = payload.frames[payload.frames.length - 1]?.seq
        return { ok: true, ...(lastSeq !== undefined ? { ackedSeq: lastSeq } : {}) }
      }
      if (!this.uploadUrl) {
        return { ok: true }
      }
      const headers: Record<string, string> = {
        "content-type": "application/json",
        ...(oa3eEnvelope ? { "x-oa-envelope": "OA3E/3" } : {})
      }
      if (this.authToken) {
        headers["authorization"] = `Bearer ${this.authToken}`
      }
      const wireBody = oa3eEnvelope ? JSON.stringify(oa3eEnvelope) : JSON.stringify(payload)
      const response = await this.fetchImpl(this.uploadUrl, {
        method: "POST",
        headers,
        body: wireBody
      })
      if (!response.ok) {
        return { ok: false, error: `HTTP ${response.status}` }
      }
      let ackedSeq: number | undefined
      try {
        const json = (await response.json()) as { readonly ackedSeq?: unknown }
        if (typeof json?.ackedSeq === "number" && Number.isInteger(json.ackedSeq)) {
          ackedSeq = json.ackedSeq
        }
      } catch {
        // empty or non-JSON body is acceptable
      }
      return { ok: true, ...(ackedSeq !== undefined ? { ackedSeq } : {}) }
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err)
      }
    }
  }
}
