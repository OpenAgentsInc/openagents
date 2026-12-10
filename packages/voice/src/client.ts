import {
  Context,
  Deferred,
  Duration,
  Effect,
  Layer,
  ManagedRuntime,
  Option,
  PubSub,
  Stream,
  SubscriptionRef
} from "effect"
import {
  BrowserAudioInput,
  BrowserAudioOutput,
  encodePcm16ChunksToWavBase64,
  recordVoiceNonFatalError,
  type AudioInputAdapter,
  type AudioOutputAdapter
} from "./audio.ts"
import {
  AI_GATEWAY_DEFAULT_REALTIME_MODEL,
  formatVoiceDisplayName,
  INITIAL_VOICE_SESSION_SNAPSHOT,
  SARAH_VOICE_CONFIG,
  VoiceError,
  type VoiceActionRecord,
  type VoiceAuthGrant,
  type VoiceSessionConfig,
  type VoiceSessionSnapshot,
  type VoiceToolCall,
  type VoiceToolResult,
  type VoiceTranscriptEntry,
  type VoiceTransportKind
} from "./contracts.ts"
import {
  buildAiGatewayAudioAppendMessage,
  buildAiGatewayFunctionOutputMessages,
  buildAiGatewayResponseCancelMessage,
  buildAiGatewaySessionUpdateMessage,
  buildAiGatewayTextItemMessages,
  parseAiGatewayServerMessage
} from "./aiGatewayProtocol.ts"
import {
  buildAudioInputMessage,
  buildAudioStreamEndMessage,
  buildContextUpdateMessage,
  buildGeminiLiveWebSocketUrl,
  buildSetupMessage,
  buildTextInputMessage,
  buildToolResponseMessage,
  buildVideoFrameMessage,
  GEMINI_LIVE_INPUT_SAMPLE_RATE,
  GEMINI_LIVE_OUTPUT_SAMPLE_RATE,
  parseServerMessage
} from "./protocol.ts"
import {
  buildVercelAiGatewayRealtimeProtocols,
  buildVercelAiGatewayRealtimeUrl
} from "./tokens.ts"

export const DEFAULT_VOICE_CONNECT_TIMEOUT_MS = 15_000

export interface VoiceWebSocketLike {
  readonly readyState: number
  send: (data: string) => void
  close: (code?: number, reason?: string) => void
  addEventListener: (type: string, listener: (event: unknown) => void) => void
  removeEventListener?: ((type: string, listener: (event: unknown) => void) => void) | undefined
}

export type VoiceWebSocketFactory = (
  url: string,
  protocols?: ReadonlyArray<string>
) => VoiceWebSocketLike

export interface CompletedVoiceTurn {
  readonly userText: string
  readonly assistantText: string
  readonly actions: ReadonlyArray<VoiceActionRecord>
  readonly userAudioWavBase64?: string | null | undefined
  readonly userAudioSampleRateHz?: number | undefined
  readonly userAudioDurationMs?: number | undefined
  readonly assistantAudioWavBase64?: string | null | undefined
  readonly assistantAudioSampleRateHz?: number | undefined
  readonly assistantAudioDurationMs?: number | undefined
}

export interface VoiceConnectOptions {
  readonly connectTimeoutMs?: number | undefined
}

export interface GeminiLiveVoiceSessionOptions {
  readonly config?: Partial<VoiceSessionConfig> | undefined
  readonly createWebSocket?: VoiceWebSocketFactory | undefined
  readonly audioInput?: AudioInputAdapter | undefined
  readonly audioOutput?: AudioOutputAdapter | undefined
  readonly enableMic?: boolean | undefined
  readonly connectTimeoutMs?: number | undefined
  readonly nowMs?: (() => number) | undefined
  readonly onSnapshot?: ((snapshot: VoiceSessionSnapshot) => void) | undefined
  readonly onToolCall?: (
    call: VoiceToolCall,
    signal: AbortSignal
  ) => Promise<VoiceToolResult>
  readonly onTurnCompleted?: ((turn: CompletedVoiceTurn) => void) | undefined
}

export type VoiceSessionOptions = GeminiLiveVoiceSessionOptions

const WS_OPEN = 1
const MAX_TRANSCRIPTS = 100
const MAX_ACTIONS = 40
const SPEECH_RMS_THRESHOLD = 0.065

function mergeTranscriptText(prev: string, nextChunk: string, interim: boolean): string {
  if (interim) return nextChunk
  if (!prev) return nextChunk
  if (nextChunk.startsWith(prev)) return nextChunk
  return `${prev}${nextChunk}`
}

function humanizeToolName(name: string): string {
  return name
    .replaceAll("_", " ")
    .replace(/\b\w/g, (ch) => ch.toUpperCase())
}

export type VoiceSessionEvent =
  | { readonly _tag: "Snapshot"; readonly snapshot: VoiceSessionSnapshot }
  | { readonly _tag: "TurnCompleted"; readonly turn: CompletedVoiceTurn }

/**
 * Bidirectional Gemini 4 Live session controller managing WebSocket lifecycle,
 * Sulafat (or chosen preset) setup, NON_BLOCKING parallel tool execution,
 * session resumption handles, live context updates, mic capture, gapless 24 kHz
 * playback, instant barge-in flush, accurate end-of-speech TTFA telemetry, and
 * dual input/output transcripts.
 */
export class GeminiLiveVoiceSession {
  private readonly config: VoiceSessionConfig
  private readonly createWebSocket: VoiceWebSocketFactory
  private readonly nowMs: () => number
  private readonly enableMic: boolean
  private readonly connectTimeoutMs: number
  private readonly onToolCall:
    | ((call: VoiceToolCall, signal: AbortSignal) => Promise<VoiceToolResult>)
    | undefined
  private readonly onTurnCompleted: ((turn: CompletedVoiceTurn) => void) | undefined
  private readonly listeners = new Set<(snapshot: VoiceSessionSnapshot) => void>()
  readonly snapshotRef: SubscriptionRef.SubscriptionRef<VoiceSessionSnapshot>
  private readonly eventsPubSub: PubSub.PubSub<VoiceSessionEvent>

  private audioInput: AudioInputAdapter | null
  private audioOutput: AudioOutputAdapter | null
  private readonly injectedAudioOutput: boolean
  private ws: VoiceWebSocketLike | null = null
  private detachSocketListeners: (() => void) | null = null
  private pendingConnectDeferred: Deferred.Deferred<void, VoiceError> | null = null
  private snapshot: VoiceSessionSnapshot
  private turnSeq = 0
  private connectSeq = 0
  private lastUserSpeechMs: number | null = null
  private activeUserEntryId: string | null = null
  private activeAssistantEntryId: string | null = null
  private turnUserText = ""
  private turnAssistantText = ""
  private userPreRollChunks: Array<string> = []
  private turnUserPcmChunks: Array<string> = []
  private turnAssistantPcmChunks: Array<string> = []
  private turnActionIds = new Set<string>()
  private awaitingPostToolResponse = false
  private activeTransport: VoiceTransportKind = "gemini_direct"
  private readonly runningToolAborts = new Map<string, AbortController>()
  private lastLevelEmitMs = 0
  private closedByClient = false

  constructor(options: GeminiLiveVoiceSessionOptions = {}) {
    this.config = {
      ...SARAH_VOICE_CONFIG,
      ...(options.config ?? {})
    }
    this.createWebSocket =
      options.createWebSocket ??
      ((url, protocols) =>
        protocols && protocols.length > 0 ? new WebSocket(url, [...protocols]) : new WebSocket(url))
    this.nowMs = options.nowMs ?? (() => Date.now())
    this.enableMic = options.enableMic !== false
    this.connectTimeoutMs = Math.max(
      1,
      options.connectTimeoutMs ?? DEFAULT_VOICE_CONNECT_TIMEOUT_MS
    )
    this.onToolCall = options.onToolCall
    this.onTurnCompleted = options.onTurnCompleted
    this.audioInput = options.audioInput ?? null
    this.audioOutput = options.audioOutput ?? null
    this.injectedAudioOutput = options.audioOutput !== undefined
    if (options.onSnapshot) {
      this.listeners.add(options.onSnapshot)
    }

    this.snapshot = {
      ...INITIAL_VOICE_SESSION_SNAPSHOT,
      model: this.config.model,
      voiceName: this.config.voiceName,
      thinkingLevel: this.config.thinkingLevel,
      resumptionHandle: this.config.resumptionHandle ?? null
    }
    this.effectRuntime = ManagedRuntime.make(Layer.empty)
    this.snapshotRef = this.effectRuntime.runSync(SubscriptionRef.make(this.snapshot))
    this.eventsPubSub = this.effectRuntime.runSync(PubSub.sliding<VoiceSessionEvent>(128))
  }

  private readonly effectRuntime: ManagedRuntime.ManagedRuntime<never, never>

  /** Reactive `SubscriptionRef` stream of voice session snapshots (#14508). */
  get snapshotStream(): Stream.Stream<VoiceSessionSnapshot> {
    return SubscriptionRef.changes(this.snapshotRef)
  }

  /** Reactive `PubSub` stream of voice snapshot & completed turn events (#14508). */
  get eventStream(): Stream.Stream<VoiceSessionEvent> {
    return Stream.fromPubSub(this.eventsPubSub)
  }

  getSnapshot(): VoiceSessionSnapshot {
    return this.snapshot
  }

  subscribe(listener: (snapshot: VoiceSessionSnapshot) => void): () => void {
    this.listeners.add(listener)
    listener(this.snapshot)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private update(patch: Partial<VoiceSessionSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch }
    this.effectRuntime.runSync(
      SubscriptionRef.set(this.snapshotRef, this.snapshot).pipe(
        Effect.andThen(
          PubSub.publish(this.eventsPubSub, { _tag: "Snapshot", snapshot: this.snapshot })
        )
      )
    )
    for (const listener of this.listeners) {
      listener(this.snapshot)
    }
  }

  private upsertTranscript(role: "user" | "assistant" | "system", text: string, final: boolean): void {
    const clean = text
    if (!clean.trim()) return
    const currentId =
      role === "user"
        ? this.activeUserEntryId
        : role === "assistant"
          ? this.activeAssistantEntryId
          : null

    const list = [...this.snapshot.transcripts]
    if (currentId) {
      const idx = list.findIndex((e) => e.id === currentId)
      if (idx >= 0) {
        const prev = list[idx]!
        const nextText = mergeTranscriptText(prev.text, clean, !final && role === "user")
        list[idx] = {
          ...prev,
          text: nextText,
          final
        }
        if (role === "user") this.turnUserText = nextText
        if (role === "assistant") this.turnAssistantText = nextText
        this.update({ transcripts: list.slice(-MAX_TRANSCRIPTS) })
        return
      }
    }

    const id = `vt_${++this.turnSeq}`
    const entry: VoiceTranscriptEntry = {
      id,
      role,
      text: clean,
      final,
      timestampMs: this.nowMs()
    }
    if (role === "user") {
      this.activeUserEntryId = id
      this.turnUserText = clean
    }
    if (role === "assistant") {
      this.activeAssistantEntryId = id
      this.turnAssistantText = clean
    }
    list.push(entry)
    this.update({ transcripts: list.slice(-MAX_TRANSCRIPTS) })
  }

  private finalizeTranscript(role: "user" | "assistant"): void {
    const targetId = role === "user" ? this.activeUserEntryId : this.activeAssistantEntryId
    if (!targetId) return
    const list = this.snapshot.transcripts.map((entry) =>
      entry.id === targetId ? { ...entry, final: true } : entry
    )
    if (role === "user") this.activeUserEntryId = null
    if (role === "assistant") this.activeAssistantEntryId = null
    this.update({ transcripts: list })
  }

  private upsertAction(record: VoiceActionRecord): void {
    const list = [...this.snapshot.actions]
    const idx = list.findIndex((a) => a.id === record.id)
    if (idx >= 0) {
      list[idx] = record
    } else {
      list.unshift(record)
    }
    this.update({ actions: list.slice(0, MAX_ACTIONS) })
  }

  private flushCompletedTurn(): void {
    const userText = this.turnUserText.trim()
    const assistantText = this.turnAssistantText.trim()
    const userChunks = this.turnUserPcmChunks
    const assistantChunks = this.turnAssistantPcmChunks
    if (
      !userText &&
      !assistantText &&
      this.turnActionIds.size === 0 &&
      userChunks.length === 0 &&
      assistantChunks.length === 0
    ) {
      return
    }
    const turnActions = this.snapshot.actions.filter((a) => this.turnActionIds.has(a.id))
    this.turnUserText = ""
    this.turnAssistantText = ""
    this.userPreRollChunks = []
    this.turnUserPcmChunks = []
    this.turnAssistantPcmChunks = []
    this.turnActionIds = new Set<string>()
    this.awaitingPostToolResponse = false
    if (
      userText.length > 0 ||
      assistantText.length > 0 ||
      userChunks.length > 0 ||
      assistantChunks.length > 0
    ) {
      const userWav =
        userChunks.length > 0
          ? encodePcm16ChunksToWavBase64(userChunks, GEMINI_LIVE_INPUT_SAMPLE_RATE)
          : null
      const assistantWav =
        assistantChunks.length > 0
          ? encodePcm16ChunksToWavBase64(assistantChunks, GEMINI_LIVE_OUTPUT_SAMPLE_RATE)
          : null
      const completedTurn: CompletedVoiceTurn = {
        userText,
        assistantText,
        actions: turnActions,
        userAudioWavBase64: userWav?.wavBase64 ?? null,
        ...(userWav
          ? {
              userAudioSampleRateHz: GEMINI_LIVE_INPUT_SAMPLE_RATE,
              userAudioDurationMs: userWav.durationMs
            }
          : {}),
        assistantAudioWavBase64: assistantWav?.wavBase64 ?? null,
        ...(assistantWav
          ? {
              assistantAudioSampleRateHz: GEMINI_LIVE_OUTPUT_SAMPLE_RATE,
              assistantAudioDurationMs: assistantWav.durationMs
            }
          : {})
      }
      this.effectRuntime.runSync(
        PubSub.publish(this.eventsPubSub, { _tag: "TurnCompleted", turn: completedTurn })
      )
      this.onTurnCompleted?.(completedTurn)
    }
  }

  connectEffect(
    grant: VoiceAuthGrant,
    options?: VoiceConnectOptions
  ): Effect.Effect<void, VoiceError> {
    return Effect.gen({ self: this }, function* () {
      const targetSeq = this.connectSeq + 2
      yield* this.disconnectEffect
      if (this.connectSeq + 1 !== targetSeq) {
        return yield* Effect.fail(
          new VoiceError({
            code: "session_disconnected",
            message: "Voice session disconnected before handshake completed."
          })
        )
      }
      this.connectSeq = targetSeq
      this.closedByClient = false
      this.activeUserEntryId = null
      this.activeAssistantEntryId = null
      this.lastUserSpeechMs = null
      this.turnUserText = ""
      this.turnAssistantText = ""
      this.turnUserPcmChunks = []
      this.turnAssistantPcmChunks = []
      this.turnActionIds = new Set<string>()
      this.awaitingPostToolResponse = false
      const isAiGateway =
        grant.transport === "ai_gateway" || Boolean(grant.authToken?.startsWith("vcst_"))
      this.activeTransport = isAiGateway ? "ai_gateway" : "gemini_direct"

      this.update({
        status: "connecting",
        activity: "idle",
        ...(grant.model ? { model: grant.model } : {}),
        error: null,
        micNotice: null,
        ttfaMs: null,
        connectedAtMs: null,
        inputLevel: 0,
        outputLevel: 0
      })

      if (!this.audioOutput) {
        this.audioOutput = new BrowserAudioOutput({
          onStateChange: (playing, level) => {
            if (this.snapshot.status !== "connected") return
            this.update({
              outputLevel: playing ? level : 0,
              activity: playing
                ? "speaking"
                : this.snapshot.activity === "speaking"
                  ? "listening"
                  : this.snapshot.activity
            })
          }
        })
      }

      const timeoutMs = Math.max(1, options?.connectTimeoutMs ?? this.connectTimeoutMs)
      const wsUrl = isAiGateway
        ? (grant.wsUrl ??
          buildVercelAiGatewayRealtimeUrl(grant.model ?? AI_GATEWAY_DEFAULT_REALTIME_MODEL))
        : buildGeminiLiveWebSocketUrl(grant)
      const wsProtocols = isAiGateway
        ? (grant.wsProtocols ??
          (grant.authToken ? buildVercelAiGatewayRealtimeProtocols(grant.authToken) : undefined))
        : undefined
      const ws = this.createWebSocket(wsUrl, wsProtocols)
      this.ws = ws

      const handshake = yield* Deferred.make<void, VoiceError>()
      let settled = false
      const settleOk = () => {
        if (settled) return
        settled = true
        if (this.pendingConnectDeferred === handshake) {
          this.pendingConnectDeferred = null
        }
        this.effectRuntime.runSync(Deferred.succeed(handshake, undefined))
      }
      const settleErr = (err: VoiceError) => {
        if (settled) return
        settled = true
        if (this.pendingConnectDeferred === handshake) {
          this.pendingConnectDeferred = null
        }
        this.effectRuntime.runSync(Deferred.fail(handshake, err))
      }

      const onOpen = () => {
        if (this.ws !== ws) return
        if (this.activeTransport === "ai_gateway") {
          ws.send(JSON.stringify(buildAiGatewaySessionUpdateMessage(this.config)))
          return
        }
        const setup = buildSetupMessage({
          ...this.config,
          ...(this.snapshot.resumptionHandle
            ? { resumptionHandle: this.snapshot.resumptionHandle }
            : {})
        })
        ws.send(JSON.stringify(setup))
      }

      const onMessage = (rawEvent: unknown) => {
        if (this.ws !== ws) return
        void this.handleIncomingMessage(rawEvent, settleOk)
      }

      const onError = () => {
        if (this.ws !== ws) return
        const message = "Gemini Live WebSocket connection failed."
        detach()
        this.ws = null
        this.abortRunningTools()
        void this.stopMic()
        try {
          ws.close(1011, "websocket_error")
        } catch (err) {
          recordVoiceNonFatalError("voice/client", "close-on-error", err)
        }
        this.update({
          status: "error",
          activity: "idle",
          micActive: false,
          inputLevel: 0,
          outputLevel: 0,
          error: message
        })
        settleErr(new VoiceError({ code: "websocket_error", message }))
      }

      const onClose = (rawEvent: unknown) => {
        if (this.ws !== ws) return
        detach()
        this.ws = null
        this.abortRunningTools()
        void this.stopMic()
        const rec =
          rawEvent && typeof rawEvent === "object"
            ? (rawEvent as { code?: number; reason?: string })
            : {}
        const reason =
          typeof rec.reason === "string" && rec.reason.trim().length > 0
            ? rec.reason.trim()
            : null

        if (!settled) {
          if (this.closedByClient) {
            this.update({
              status: "idle",
              activity: "idle",
              micActive: false,
              inputLevel: 0,
              outputLevel: 0
            })
            settleErr(
              new VoiceError({
                code: "session_disconnected",
                message: "Voice session disconnected before handshake completed."
              })
            )
            return
          }
          const errText = reason
            ? `Voice session closed (${rec.code ?? "error"}): ${reason}`
            : `Voice session closed before setup completed (code ${rec.code ?? "unknown"}).`
          this.update({
            status: "error",
            activity: "idle",
            micActive: false,
            inputLevel: 0,
            outputLevel: 0,
            error: errText
          })
          settleErr(new VoiceError({ code: "websocket_error", message: errText }))
          return
        }

        const unexpected = !this.closedByClient && rec.code !== 1000 && rec.code !== 1005
        if (unexpected) {
          const errText = reason
            ? `Voice session closed (${rec.code ?? "error"}): ${reason}`
            : `Voice session disconnected unexpectedly (code ${rec.code ?? "unknown"}).`
          this.update({
            status: "error",
            activity: "idle",
            micActive: false,
            inputLevel: 0,
            outputLevel: 0,
            error: errText
          })
        } else {
          this.update({
            status: "idle",
            activity: "idle",
            micActive: false,
            inputLevel: 0,
            outputLevel: 0
          })
        }
      }

      const detach = () => {
        ws.removeEventListener?.("open", onOpen)
        ws.removeEventListener?.("message", onMessage)
        ws.removeEventListener?.("error", onError)
        ws.removeEventListener?.("close", onClose)
        if (this.detachSocketListeners === detach) {
          this.detachSocketListeners = null
        }
      }

      this.detachSocketListeners = detach
      this.pendingConnectDeferred = handshake
      ws.addEventListener("open", onOpen)
      ws.addEventListener("message", onMessage)
      ws.addEventListener("error", onError)
      ws.addEventListener("close", onClose)

      const awaited = yield* Deferred.await(handshake).pipe(
        Effect.timeoutOption(Duration.millis(timeoutMs)),
        Effect.onInterrupt(() =>
          Effect.sync(() => {
            if (!settled) {
              settled = true
              if (this.pendingConnectDeferred === handshake) {
                this.pendingConnectDeferred = null
              }
              detach()
              if (this.ws === ws) {
                this.ws = null
              }
              this.abortRunningTools()
              void this.stopMic()
              try {
                ws.close(1000, "connect_interrupted")
              } catch (err) {
                recordVoiceNonFatalError("voice/client", "close-on-interrupt", err)
              }
            }
          })
        )
      )

      if (Option.isNone(awaited)) {
        settled = true
        if (this.pendingConnectDeferred === handshake) {
          this.pendingConnectDeferred = null
        }
        const timeoutErr = new VoiceError({
          code: "connection_timeout",
          message: `Gemini Live voice handshake timed out after ${timeoutMs}ms.`
        })
        detach()
        if (this.ws === ws) {
          this.ws = null
        }
        this.abortRunningTools()
        void this.stopMic()
        try {
          ws.close(1000, "connect_timeout")
        } catch (err) {
          recordVoiceNonFatalError("voice/client", "close-on-timeout", err)
        }
        this.update({
          status: "error",
          activity: "idle",
          micActive: false,
          inputLevel: 0,
          outputLevel: 0,
          error: timeoutErr.message
        })
        return yield* Effect.fail(timeoutErr)
      }
    }).pipe(Effect.withSpan("GeminiLiveVoiceSession.connect"))
  }

  async connect(grant: VoiceAuthGrant, options?: VoiceConnectOptions): Promise<void> {
    await this.effectRuntime.runPromise(this.connectEffect(grant, options))
  }

  private abortRunningTools(): void {
    for (const ctrl of this.runningToolAborts.values()) {
      try {
        ctrl.abort()
      } catch (err) {
        recordVoiceNonFatalError("voice/client", "abort-running-tool", err)
      }
    }
    this.runningToolAborts.clear()
  }

  private dispatchToolCalls(calls: ReadonlyArray<VoiceToolCall>): void {
    const allowScheduling = this.config.thinkingLevel === "MINIMAL"
    for (const call of calls) {
      const startedAtMs = this.nowMs()
      const ctrl = new AbortController()
      this.runningToolAborts.set(call.id, ctrl)
      this.turnActionIds.add(call.id)

      const initialRecord: VoiceActionRecord = {
        id: call.id,
        toolName: call.name,
        title: humanizeToolName(call.name),
        summary: "Running...",
        status: "running",
        startedAtMs,
        endedAtMs: null,
        targetView: null,
        targetProjectId: null,
        targetConversationId: null
      }
      this.upsertAction(initialRecord)

      void (async () => {
        let toolResult: VoiceToolResult
        try {
          if (!this.onToolCall) {
            toolResult = {
              result: { ok: false, error: `Tool "${call.name}" is not mounted in this runtime.` },
              summary: "Tool unavailable",
              status: "error",
              scheduling: "WHEN_IDLE"
            }
          } else {
            toolResult = await this.onToolCall(call, ctrl.signal)
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          toolResult = {
            result: { ok: false, error: message },
            summary: message,
            status: ctrl.signal.aborted ? "cancelled" : "error",
            scheduling: "WHEN_IDLE"
          }
        } finally {
          this.runningToolAborts.delete(call.id)
        }

        if (ctrl.signal.aborted) {
          this.upsertAction({
            ...initialRecord,
            status: "cancelled",
            summary: "Cancelled",
            endedAtMs: this.nowMs()
          })
          return
        }

        this.upsertAction({
          ...initialRecord,
          title: toolResult.title ?? initialRecord.title,
          summary: toolResult.summary ?? "Completed",
          status: toolResult.status ?? "done",
          endedAtMs: this.nowMs(),
          targetView: toolResult.targetView ?? null,
          targetProjectId: toolResult.targetProjectId ?? null,
          targetConversationId: toolResult.targetConversationId ?? null
        })

        if (this.ws && this.ws.readyState === WS_OPEN) {
          if (this.activeTransport === "ai_gateway") {
            const outMsgs = buildAiGatewayFunctionOutputMessages({
              callId: call.id,
              name: call.name,
              response: toolResult.result,
              triggerResponse: this.runningToolAborts.size === 0
            })
            for (const m of outMsgs) {
              this.ws.send(JSON.stringify(m))
            }
          } else {
            this.ws.send(
              JSON.stringify(
                buildToolResponseMessage(
                  [
                    {
                      id: call.id,
                      name: call.name,
                      response: toolResult.result,
                      scheduling: toolResult.scheduling ?? "WHEN_IDLE"
                    }
                  ],
                  allowScheduling
                )
              )
            )
          }
        }
      })()
    }
  }

  private async handleIncomingMessage(rawEvent: unknown, onSetupReady: () => void): Promise<void> {
    const data =
      rawEvent && typeof rawEvent === "object" && "data" in rawEvent
        ? (rawEvent as { data: unknown }).data
        : rawEvent

    let text = ""
    if (typeof data === "string") {
      text = data
    } else if (data instanceof ArrayBuffer) {
      text = new TextDecoder().decode(new Uint8Array(data))
    } else if (typeof Blob !== "undefined" && data instanceof Blob) {
      text = await data.text()
    } else if (ArrayBuffer.isView(data)) {
      text = new TextDecoder().decode(new Uint8Array(data.buffer, data.byteOffset, data.byteLength))
    } else {
      return
    }

    let events
    if (this.activeTransport === "ai_gateway") {
      events = parseAiGatewayServerMessage(text)
    } else {
      let parsed: unknown
      try {
        parsed = JSON.parse(text)
      } catch {
        return
      }
      events = parseServerMessage(parsed)
    }

    for (const ev of events) {
      switch (ev.kind) {
        case "setup_complete": {
          this.update({
            status: "connected",
            activity: "listening",
            connectedAtMs: this.nowMs(),
            error: null
          })
          onSetupReady()
          if (this.enableMic) {
            void this.startMic()
          }
          break
        }
        case "session_resumption": {
          if (ev.newHandle) {
            this.update({ resumptionHandle: ev.newHandle })
          }
          break
        }
        case "tool_call": {
          this.update({ activity: "thinking" })
          this.dispatchToolCalls(ev.calls)
          break
        }
        case "tool_call_cancellation": {
          for (const id of ev.ids) {
            const ctrl = this.runningToolAborts.get(id)
            if (ctrl) {
              ctrl.abort()
              this.runningToolAborts.delete(id)
            }
            const existing = this.snapshot.actions.find((a) => a.id === id)
            if (existing && existing.status === "running") {
              this.upsertAction({
                ...existing,
                status: "cancelled",
                summary: "Cancelled by interruption",
                endedAtMs: this.nowMs()
              })
            }
          }
          break
        }
        case "input_transcription": {
          // If a previous turn paused after a tool call waiting for the model's spoken
          // follow-up and the user starts speaking a brand-new turn instead, flush the
          // completed tool turn cleanly before capturing the new utterance.
          if (
            this.awaitingPostToolResponse &&
            this.activeUserEntryId === null &&
            this.runningToolAborts.size === 0
          ) {
            this.awaitingPostToolResponse = false
            this.flushCompletedTurn()
          }
          // Always advance speech-end marker while user is speaking so TTFA reflects
          // end-of-speech -> first audio byte, never the beginning of a long utterance.
          this.lastUserSpeechMs = this.nowMs()
          this.upsertTranscript("user", ev.text, !ev.interim)
          break
        }
        case "output_transcription": {
          this.finalizeTranscript("user")
          this.upsertTranscript("assistant", ev.text, false)
          break
        }
        case "model_text": {
          this.finalizeTranscript("user")
          this.upsertTranscript("assistant", ev.text, false)
          break
        }
        case "audio_chunk": {
          this.finalizeTranscript("user")
          if (this.lastUserSpeechMs !== null) {
            const elapsed = Math.max(0, this.nowMs() - this.lastUserSpeechMs)
            this.lastUserSpeechMs = null
            this.update({ ttfaMs: elapsed, activity: "speaking" })
          } else if (this.snapshot.activity !== "speaking") {
            this.update({ activity: "speaking" })
          }
          if (this.turnAssistantPcmChunks.length < 1_800) {
            this.turnAssistantPcmChunks.push(ev.base64)
          }
          this.audioOutput?.enqueuePcm16Base64(ev.base64, ev.sampleRate)
          break
        }
        case "interrupted": {
          this.awaitingPostToolResponse = false
          this.audioOutput?.flush()
          this.finalizeTranscript("assistant")
          this.flushCompletedTurn()
          this.lastUserSpeechMs = this.nowMs()
          this.update({ activity: "listening", outputLevel: 0 })
          break
        }
        case "interaction_status": {
          const upper = ev.status.toUpperCase()
          if (upper.includes("THINK") || upper.includes("WORK") || upper.includes("RUN")) {
            this.update({ activity: "thinking" })
          }
          break
        }
        case "generation_complete": {
          break
        }
        case "turn_complete": {
          this.finalizeTranscript("user")
          this.finalizeTranscript("assistant")
          // Gemini 4 Live with NON_BLOCKING tools often emits a first turnComplete right
          // after issuing toolCall (before the model speaks its post-tool reply), then a
          // second turnComplete after toolResponse when the model speaks. Keep the turn
          // open across that boundary so user speech + tool actions + spoken reply save
          // as ONE clean conversation turn instead of splitting into placeholder turns.
          const waitingForPostToolReply =
            this.turnAssistantText.trim().length === 0 &&
            (this.runningToolAborts.size > 0 || this.turnActionIds.size > 0)
          if (waitingForPostToolReply) {
            this.awaitingPostToolResponse = true
          } else {
            this.awaitingPostToolResponse = false
            this.flushCompletedTurn()
          }
          this.lastUserSpeechMs = null
          if (this.snapshot.status === "connected") {
            this.update({ activity: this.runningToolAborts.size > 0 ? "thinking" : "listening" })
          }
          break
        }
        case "go_away": {
          this.upsertTranscript(
            "system",
            `Session rotation notice${ev.timeLeft ? ` (${ev.timeLeft} remaining)` : ""}.`,
            true
          )
          break
        }
      }
    }
  }

  private async startMic(): Promise<void> {
    if (!this.audioInput) {
      this.audioInput = new BrowserAudioInput()
    }
    try {
      await this.audioInput.start({
        onChunk: (pcm16Base64, rmsLevel) => {
          if (this.ws && this.ws.readyState === WS_OPEN && !this.snapshot.muted) {
            // Update speech-end timestamp continuously while active speech is detected
            // so TTFA measures from the final spoken frame rather than the first one.
            if (rmsLevel > SPEECH_RMS_THRESHOLD && this.snapshot.activity !== "speaking") {
              this.lastUserSpeechMs = this.nowMs()
            }
            const isSpeakingOut = this.snapshot.activity === "speaking"
            const isActiveSpeech =
              this.activeUserEntryId !== null ||
              (!isSpeakingOut && rmsLevel > SPEECH_RMS_THRESHOLD) ||
              (isSpeakingOut && rmsLevel > SPEECH_RMS_THRESHOLD * 2.4)
            if (isActiveSpeech) {
              if (this.userPreRollChunks.length > 0) {
                for (const pre of this.userPreRollChunks) {
                  if (this.turnUserPcmChunks.length < 1_800) {
                    this.turnUserPcmChunks.push(pre)
                  }
                }
                this.userPreRollChunks = []
              }
              if (this.turnUserPcmChunks.length < 1_800) {
                this.turnUserPcmChunks.push(pcm16Base64)
              }
            } else if (!isSpeakingOut) {
              this.userPreRollChunks.push(pcm16Base64)
              if (this.userPreRollChunks.length > 12) {
                this.userPreRollChunks.shift()
              }
            }
            const wireMsg =
              this.activeTransport === "ai_gateway"
                ? buildAiGatewayAudioAppendMessage(pcm16Base64)
                : buildAudioInputMessage(pcm16Base64)
            this.ws.send(JSON.stringify(wireMsg))
          }
        },
        onLevel: (rmsLevel) => {
          const now = this.nowMs()
          if (now - this.lastLevelEmitMs < 55) return
          this.lastLevelEmitMs = now
          if (this.snapshot.status === "connected") {
            this.update({ inputLevel: this.snapshot.muted ? 0 : rmsLevel })
          }
        }
      })
      this.audioInput.setMuted(this.snapshot.muted)
      this.update({ micActive: true, micNotice: null })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      this.update({
        micActive: false,
        micNotice: `Mic unavailable (${msg}) — you can still type prompts below to talk with ${formatVoiceDisplayName(this.config.voiceName)}.`
      })
    }
  }

  private async stopMic(): Promise<void> {
    if (!this.audioInput) return
    try {
      await this.audioInput.stop()
    } catch (err) {
      recordVoiceNonFatalError("voice/client", "stop-mic", err)
    }
  }

  setMuted(muted: boolean): void {
    this.audioInput?.setMuted(muted)
    if (muted && this.ws && this.ws.readyState === WS_OPEN) {
      try {
        if (this.activeTransport === "gemini_direct") {
          this.ws.send(JSON.stringify(buildAudioStreamEndMessage()))
        }
      } catch (err) {
        recordVoiceNonFatalError("voice/client", "send-audio-stream-end", err)
      }
    }
    this.update({ muted, inputLevel: muted ? 0 : this.snapshot.inputLevel })
  }

  sendText(text: string): boolean {
    const trimmed = text.trim()
    if (!trimmed || !this.ws || this.ws.readyState !== WS_OPEN) return false
    if (this.awaitingPostToolResponse) {
      this.awaitingPostToolResponse = false
      this.flushCompletedTurn()
    }
    this.audioOutput?.flush()
    this.finalizeTranscript("assistant")
    this.activeUserEntryId = null
    this.upsertTranscript("user", trimmed, true)
    this.activeUserEntryId = null
    this.turnUserText = trimmed
    this.lastUserSpeechMs = this.nowMs()
    this.update({ activity: "thinking" })
    if (this.activeTransport === "ai_gateway") {
      for (const m of buildAiGatewayTextItemMessages(trimmed)) {
        this.ws.send(JSON.stringify(m))
      }
    } else {
      this.ws.send(JSON.stringify(buildTextInputMessage(trimmed)))
    }
    return true
  }

  /**
   * Injects a live context update mid-session without interrupting speech or triggering a turn.
   */
  sendContextUpdate(text: string): boolean {
    const trimmed = text.trim()
    if (!trimmed || !this.ws || this.ws.readyState !== WS_OPEN) return false
    if (this.activeTransport === "ai_gateway") {
      return true
    }
    this.ws.send(JSON.stringify(buildContextUpdateMessage(trimmed)))
    return true
  }

  /**
   * Streams a single JPEG/PNG screen or camera frame over the live Gemini WebSocket.
   */
  sendVideoFrame(
    imageBase64: string,
    mimeType: "image/jpeg" | "image/png" = "image/jpeg"
  ): boolean {
    const clean = imageBase64.trim()
    if (!clean || !this.ws || this.ws.readyState !== WS_OPEN) return false
    if (this.activeTransport === "ai_gateway") {
      return false
    }
    this.ws.send(JSON.stringify(buildVideoFrameMessage(clean, mimeType)))
    return true
  }

  interrupt(): void {
    this.awaitingPostToolResponse = false
    this.audioOutput?.flush()
    if (this.activeTransport === "ai_gateway" && this.ws && this.ws.readyState === WS_OPEN) {
      try {
        this.ws.send(JSON.stringify(buildAiGatewayResponseCancelMessage()))
      } catch (err) {
        recordVoiceNonFatalError("voice/client", "send-response-cancel", err)
      }
    }
    this.finalizeTranscript("assistant")
    this.flushCompletedTurn()
    if (this.snapshot.status === "connected") {
      this.update({ activity: "listening", outputLevel: 0 })
    }
  }

  readonly disconnectEffect: Effect.Effect<void> = Effect.tryPromise({
    try: () => this.disconnect(),
    catch: (err) => (err instanceof Error ? err.message : String(err))
  }).pipe(Effect.catch(() => Effect.void))

  async disconnect(): Promise<void> {
    this.connectSeq += 1
    if (this.awaitingPostToolResponse) {
      this.awaitingPostToolResponse = false
      this.flushCompletedTurn()
    }
    this.closedByClient = true
    const pendingHandshake = this.pendingConnectDeferred
    this.pendingConnectDeferred = null
    const detach = this.detachSocketListeners
    this.detachSocketListeners = null
    detach?.()
    if (this.ws) {
      const socket = this.ws
      this.ws = null
      try {
        socket.close(1000, "client_disconnect")
      } catch (err) {
        recordVoiceNonFatalError("voice/client", "close-on-disconnect", err)
      }
    }
    this.abortRunningTools()
    await this.stopMic()
    if (this.audioOutput) {
      await this.audioOutput.close()
      if (!this.injectedAudioOutput) {
        this.audioOutput = null
      }
    }
    this.lastUserSpeechMs = null
    this.activeUserEntryId = null
    this.activeAssistantEntryId = null
    this.update({
      status: "idle",
      activity: "idle",
      micActive: false,
      inputLevel: 0,
      outputLevel: 0
    })
    if (pendingHandshake) {
      this.effectRuntime.runSync(
        Deferred.fail(
          pendingHandshake,
          new VoiceError({
            code: "session_disconnected",
            message: "Voice session disconnected before handshake completed."
          })
        )
      )
    }
  }
}

export class GeminiLiveVoiceSessionService extends Context.Service<
  GeminiLiveVoiceSessionService,
  GeminiLiveVoiceSession
>()("@openagentsinc/voice/GeminiLiveVoiceSessionService") {}

/**
 * Scoped Effect `Layer` providing `GeminiLiveVoiceSessionService` with guaranteed
 * socket/mic/audio teardown on `Scope` close (#14508).
 */
export const makeGeminiLiveVoiceSessionLayer = (
  options?: GeminiLiveVoiceSessionOptions
): Layer.Layer<GeminiLiveVoiceSessionService> =>
  Layer.effect(
    GeminiLiveVoiceSessionService,
    Effect.acquireRelease(
      Effect.sync(() => new GeminiLiveVoiceSession(options)),
      (session) => session.disconnectEffect
    )
  )

export function createVoiceSession(
  options?: GeminiLiveVoiceSessionOptions
): GeminiLiveVoiceSession {
  return new GeminiLiveVoiceSession(options)
}
