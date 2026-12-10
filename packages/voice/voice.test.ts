import { Effect, Layer, Schema, SubscriptionRef } from "effect"
import { describe, expect, it, vi } from "vitest"
import {
  BrowserAudioInputService,
  BrowserAudioOutput,
  BrowserAudioOutputService,
  MAX_VOICE_UPLOAD_WAV_BASE64_CHARS,
  computeRmsLevel,
  decodeBase64ToUint8,
  decodePcm16Base64,
  encodePcm16Base64,
  encodePcm16SamplesToWavBytes,
  encodeUint8ToBase64,
  fitWavBase64ForUpload,
  float32ToPcm16,
  makeBrowserAudioInputLayer,
  makeBrowserAudioOutputLayer,
  pcm16ToFloat32,
  resampleLinear,
  type AudioInputAdapter,
  type AudioOutputAdapter
} from "./src/audio.ts"
import {
  GeminiLiveVoiceSession,
  GeminiLiveVoiceSessionService,
  makeGeminiLiveVoiceSessionLayer,
  type CompletedVoiceTurn,
  type VoiceWebSocketLike
} from "./src/client.ts"
import {
  GEMINI_LIVE_DEFAULT_MODEL,
  GEMINI_LIVE_DEFAULT_VOICE,
  SARAH_VOICE_CONFIG,
  VOICE_PRESETS,
  VoiceError
} from "./src/contracts.ts"
import {
  SARAH_EP289_VOICE_CONFIG,
  buildSarahEp289SystemInstruction
} from "./src/sarahGeneral.ts"
import {
  buildAudioInputMessage,
  buildContextUpdateMessage,
  buildGeminiLiveWebSocketUrl,
  buildSetupMessage,
  buildTextInputMessage,
  buildToolResponseMessage,
  parseServerMessage
} from "./src/protocol.ts"
import { listGeminiPrebuiltVoices, mintGeminiEphemeralToken } from "./src/tokens.ts"

class MockWebSocket implements VoiceWebSocketLike {
  readyState = 0
  readonly sent: Array<Record<string, unknown>> = []
  closed = false
  closeCode: number | undefined = undefined
  closeReason: string | undefined = undefined
  private readonly handlers = new Map<string, Array<(ev: unknown) => void>>()

  addEventListener(type: string, listener: (event: unknown) => void): void {
    const arr = this.handlers.get(type) ?? []
    arr.push(listener)
    this.handlers.set(type, arr)
  }

  removeEventListener(type: string, listener: (event: unknown) => void): void {
    const arr = this.handlers.get(type)
    if (!arr) return
    const next = arr.filter((fn) => fn !== listener)
    if (next.length === 0) {
      this.handlers.delete(type)
    } else {
      this.handlers.set(type, next)
    }
  }

  listenerCount(type?: string): number {
    if (type !== undefined) {
      return this.handlers.get(type)?.length ?? 0
    }
    let total = 0
    for (const arr of this.handlers.values()) {
      total += arr.length
    }
    return total
  }

  send(data: string): void {
    this.sent.push(JSON.parse(data) as Record<string, unknown>)
  }

  close(code = 1000, reason = ""): void {
    if (this.closed) return
    this.closed = true
    this.closeCode = code
    this.closeReason = reason
    this.readyState = 3
    this.emit("close", { code, reason })
  }

  open(): void {
    this.readyState = 1
    this.emit("open", {})
  }

  receive(payload: Record<string, unknown>): void {
    this.emit("message", { data: JSON.stringify(payload) })
  }

  private emit(type: string, event: unknown): void {
    for (const fn of [...(this.handlers.get(type) ?? [])]) {
      fn(event)
    }
  }
}

describe("@openagentsinc/voice audio DSP & codec", () => {
  it("round-trips Float32 -> PCM16 -> Base64 -> Float32 cleanly", () => {
    const input = new Float32Array([0, 0.5, -0.5, 1, -1])
    const pcm = float32ToPcm16(input)
    const b64 = encodePcm16Base64(pcm)
    const decodedPcm = decodePcm16Base64(b64)
    const decodedFloats = pcm16ToFloat32(decodedPcm)

    expect(decodedPcm.length).toBe(input.length)
    expect(decodedFloats[0]).toBeCloseTo(0, 3)
    expect(decodedFloats[1]).toBeCloseTo(0.5, 3)
    expect(decodedFloats[2]).toBeCloseTo(-0.5, 3)
    expect(decodedFloats[3]).toBeCloseTo(1, 3)
    expect(decodedFloats[4]).toBeCloseTo(-1, 3)
  })

  it("resamples 48 kHz mono frames to 16 kHz and computes bounded RMS level", () => {
    const input = new Float32Array(480)
    for (let i = 0; i < input.length; i++) {
      input[i] = Math.sin((2 * Math.PI * 440 * i) / 48_000) * 0.25
    }
    const out = resampleLinear(input, 48_000, 16_000)
    expect(out.length).toBe(160)
    const level = computeRmsLevel(out)
    expect(level).toBeGreaterThan(0.2)
    expect(level).toBeLessThanOrEqual(1)
    expect(computeRmsLevel(new Float32Array(160))).toBe(0)
  })
})

describe("@openagentsinc/voice Gemini 4 Live protocol", () => {
  it("selects constrained endpoint for ephemeral tokens and standard endpoint for API keys", () => {
    const ephemeralUrl = buildGeminiLiveWebSocketUrl({ authToken: "auth_tokens/abc123" })
    expect(ephemeralUrl).toContain("BidiGenerateContentConstrained?access_token=auth_tokens%2Fabc123")

    const directUrl = buildGeminiLiveWebSocketUrl({ apiKey: "test-key" })
    expect(directUrl).toContain("BidiGenerateContent?key=test-key")
  })

  it("builds Sarah Sulafat setup payload with googleSearch, NON_BLOCKING tools, sessionResumption, and thinking levels", () => {
    expect(SARAH_VOICE_CONFIG.model).toBe(GEMINI_LIVE_DEFAULT_MODEL)
    expect(SARAH_VOICE_CONFIG.voiceName).toBe(GEMINI_LIVE_DEFAULT_VOICE)
    expect(VOICE_PRESETS[0]?.voiceName).toBe("Sulafat")

    const fastSetup = buildSetupMessage({
      ...SARAH_VOICE_CONFIG,
      tools: [
        {
          name: "list_projects",
          description: "List projects",
          parameters: { type: "OBJECT", properties: {} }
        }
      ],
      resumptionHandle: "resume_handle_1"
    })
    expect(fastSetup.setup.model).toBe("models/gemini-4-live")
    expect(fastSetup.setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName).toBe("Sulafat")
    expect(fastSetup.setup.generationConfig.speechConfig.languageCode).toBe("en-US")
    expect(fastSetup.setup.generationConfig.thinkingConfig).toBeUndefined()
    expect(fastSetup.setup.sessionResumption).toEqual({ handle: "resume_handle_1" })
    expect(fastSetup.setup.tools).toEqual([
      { googleSearch: {} },
      {
        functionDeclarations: [
          {
            name: "list_projects",
            description: "List projects",
            behavior: "NON_BLOCKING",
            parameters: { type: "OBJECT", properties: {} }
          }
        ]
      }
    ])

    const deepSetup = buildSetupMessage({ ...SARAH_VOICE_CONFIG, thinkingLevel: "HIGH" })
    expect(deepSetup.setup.generationConfig.thinkingConfig).toEqual({ thinkingLevel: "HIGH" })
  })

  it("encodes toolResponse with scheduling only in MINIMAL mode and non-interrupting context updates", () => {
    const withSched = buildToolResponseMessage(
      [{ id: "c1", name: "list_projects", response: { ok: true }, scheduling: "WHEN_IDLE" }],
      true
    )
    expect(withSched).toEqual({
      toolResponse: {
        functionResponses: [
          { id: "c1", name: "list_projects", response: { ok: true }, scheduling: "WHEN_IDLE" }
        ]
      }
    })

    const withoutSched = buildToolResponseMessage(
      [{ id: "c1", name: "list_projects", response: { ok: true }, scheduling: "WHEN_IDLE" }],
      false
    )
    expect(withoutSched).toEqual({
      toolResponse: {
        functionResponses: [{ id: "c1", name: "list_projects", response: { ok: true } }]
      }
    })

    expect(buildContextUpdateMessage("[Context] Switched to SPLICEBOTS")).toEqual({
      clientContent: {
        turns: [{ role: "user", parts: [{ text: "[Context] Switched to SPLICEBOTS" }] }],
        turnComplete: false
      }
    })
  })

  it("parses serverContent, toolCall, toolCallCancellation, and sessionResumptionUpdate", () => {
    const sampleChunk = encodePcm16Base64(new Int16Array([100, -100, 250, -250]))
    const events = parseServerMessage({
      sessionResumptionUpdate: { newHandle: "h_abc", resumable: true },
      toolCall: {
        functionCalls: [{ id: "fc_1", name: "spawn_project_thread", args: { project: "SPLICEBOTS" } }]
      },
      toolCallCancellation: { ids: ["fc_0"] },
      serverContent: {
        inputTranscription: { text: "Hey Sarah" },
        outputTranscription: { text: "Hi there!" },
        modelTurn: {
          parts: [
            { inlineData: { mimeType: "audio/pcm;rate=24000", data: sampleChunk } }
          ]
        },
        turnComplete: true
      }
    })

    expect(events.map((e) => e.kind)).toEqual([
      "session_resumption",
      "tool_call",
      "tool_call_cancellation",
      "input_transcription",
      "output_transcription",
      "audio_chunk",
      "turn_complete"
    ])
    const audioEv = events.find((e) => e.kind === "audio_chunk")
    expect(audioEv && audioEv.kind === "audio_chunk" ? audioEv.sampleRate : 0).toBe(24_000)

    expect(buildAudioInputMessage(sampleChunk)).toEqual({
      realtimeInput: { audio: { data: sampleChunk, mimeType: "audio/pcm;rate=16000" } }
    })
    expect(buildTextInputMessage("Hello")).toEqual({
      realtimeInput: { text: "Hello" }
    })
  })
})

describe("@openagentsinc/voice session, parallel NON_BLOCKING tools & TTFA", () => {
  it("measures TTFA from end of user speech (not first spoken frame) and executes parallel tool calls", async () => {
    let clock = 1_000
    const micCapture: { onChunk: ((b64: string, rms: number) => void) | null } = { onChunk: null }
    let mutedFlag = false
    let micStopped = false
    const playedChunks: Array<string> = []
    let flushCount = 0
    const completedTurns: Array<CompletedVoiceTurn> = []
    const toolCallsReceived: Array<string> = []

    const mockInput: AudioInputAdapter = {
      start: async ({ onChunk }) => {
        micCapture.onChunk = onChunk
      },
      setMuted: (m) => {
        mutedFlag = m
      },
      stop: async () => {
        micStopped = true
      }
    }

    const mockOutput: AudioOutputAdapter = {
      enqueuePcm16Base64: (b64) => {
        playedChunks.push(b64)
      },
      flush: () => {
        flushCount += 1
      },
      close: async () => {}
    }

    let socket: MockWebSocket | null = null
    const session = new GeminiLiveVoiceSession({
      config: {
        ...SARAH_VOICE_CONFIG,
        tools: [
          { name: "spawn_project_thread", description: "Spawn thread" },
          { name: "inspect_local_workspace", description: "Inspect git status" }
        ]
      },
      createWebSocket: () => {
        socket = new MockWebSocket()
        queueMicrotask(() => {
          socket?.open()
          socket?.receive({ setupComplete: {} })
        })
        return socket
      },
      audioInput: mockInput,
      audioOutput: mockOutput,
      nowMs: () => clock,
      onToolCall: async (call) => {
        toolCallsReceived.push(call.name)
        return {
          title: call.name === "spawn_project_thread" ? "Spawned SPLICEBOTS thread" : "Checked git status",
          summary: "Done",
          status: "done",
          targetConversationId: call.name === "spawn_project_thread" ? "conv_99" : null,
          result: { ok: true, tool: call.name }
        }
      },
      onTurnCompleted: (turn) => {
        completedTurns.push(turn)
      }
    })

    await session.connect({ authToken: "auth_tokens/live-demo" })
    expect(session.getSnapshot().status).toBe("connected")
    expect(session.getSnapshot().voiceName).toBe("Sulafat")

    // Simulate user speaking for 5 full seconds: TTFA must measure from the LAST spoken frame!
    const micChunk = encodePcm16Base64(new Int16Array([500, -500, 600, -600]))
    clock = 1_000
    micCapture.onChunk?.(micChunk, 0.3)
    clock = 6_000
    micCapture.onChunk?.(micChunk, 0.25)
    socket!.receive({ serverContent: { inputTranscription: { text: "Spin up SPLICEBOTS and check git status." } } })

    // Server issues 2 NON_BLOCKING tool calls in parallel!
    socket!.receive({
      toolCall: {
        functionCalls: [
          { id: "call_1", name: "spawn_project_thread", args: { project: "SPLICEBOTS" } },
          { id: "call_2", name: "inspect_local_workspace", args: { action: "git_status" } }
        ]
      }
    })
    await new Promise((r) => setTimeout(r, 10))
    expect(toolCallsReceived).toEqual(["spawn_project_thread", "inspect_local_workspace"])
    expect(session.getSnapshot().actions.length).toBe(2)
    expect(session.getSnapshot().actions.every((a) => a.status === "done")).toBe(true)
    const toolResMsgs = socket!.sent.filter((m) => "toolResponse" in m)
    expect(toolResMsgs.length).toBe(2)

    // Sulafat responds 410 ms after user finished speaking (clock 6410 vs last speech 6000)
    clock = 6_410
    const replyPcm = encodePcm16Base64(new Int16Array([1000, -1000, 1200, -1200]))
    socket!.receive({
      serverContent: {
        outputTranscription: { text: "Done — I spun up the SPLICEBOTS thread and checked git status." },
        modelTurn: {
          parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: replyPcm } }]
        },
        turnComplete: true
      }
    })
    expect(playedChunks).toEqual([replyPcm])
    expect(session.getSnapshot().ttfaMs).toBe(410)
    expect(completedTurns.length).toBe(1)
    expect(completedTurns[0]?.userText).toContain("SPLICEBOTS")
    expect(completedTurns[0]?.assistantText).toContain("Done")
    expect(completedTurns[0]?.actions.length).toBe(2)

    // Mid-session context update & resumption handle tracking
    socket!.receive({ sessionResumptionUpdate: { newHandle: "h_res_2", resumable: true } })
    expect(session.getSnapshot().resumptionHandle).toBe("h_res_2")
    expect(session.sendContextUpdate("[Context] New PR #42 opened")).toBe(true)

    // Barge-in interrupts playback immediately
    socket!.receive({ serverContent: { interrupted: true } })
    expect(flushCount).toBeGreaterThanOrEqual(1)
    expect(session.getSnapshot().activity).toBe("listening")

    // Mute and disconnect cleanly
    session.setMuted(true)
    expect(mutedFlag).toBe(true)
    await session.disconnect()
    expect(micStopped).toBe(true)
    expect(session.getSnapshot().status).toBe("idle")
  })

  it("coalesces two-phase NON_BLOCKING toolCall + turnComplete -> toolResponse -> spoken reply into ONE clean turn", async () => {
    const completedTurns: Array<CompletedVoiceTurn> = []
    let socket: MockWebSocket | null = null
    const gate: { release: (() => void) | null } = { release: null }

    const session = new GeminiLiveVoiceSession({
      config: {
        ...SARAH_VOICE_CONFIG,
        tools: [{ name: "start_coding_chat", description: "Start coding chat" }]
      },
      enableMic: false,
      createWebSocket: () => {
        socket = new MockWebSocket()
        queueMicrotask(() => {
          socket?.open()
          socket?.receive({ setupComplete: {} })
        })
        return socket
      },
      audioOutput: {
        enqueuePcm16Base64: () => {},
        flush: () => {},
        close: async () => {}
      },
      onToolCall: async () => {
        await new Promise<void>((r) => {
          gate.release = r
        })
        return {
          title: "Coding task: Add upload",
          summary: "Running in workspace",
          status: "done",
          targetView: "conversation",
          targetConversationId: "conv_upload_1",
          result: { ok: true, conversationId: "conv_upload_1" }
        }
      },
      onTurnCompleted: (turn) => {
        completedTurns.push(turn)
      }
    })

    await session.connect({ authToken: "auth_tokens/live-coalesce" })

    // Phase 1: User speaks -> Gemini emits toolCall + first turnComplete with NO assistant text yet.
    socket!.receive({ serverContent: { inputTranscription: { text: "Yeah, do it." } } })
    socket!.receive({
      toolCall: {
        functionCalls: [
          { id: "fc_upload", name: "start_coding_chat", args: { prompt: "Add file upload" } }
        ]
      }
    })
    socket!.receive({ serverContent: { turnComplete: true } })

    // Must NOT flush a split placeholder turn yet while tool is running / awaiting post-tool speech!
    expect(completedTurns.length).toBe(0)
    expect(session.getSnapshot().activity).toBe("thinking")

    // Phase 2: Tool finishes -> sends toolResponse -> Gemini speaks reply + second turnComplete.
    gate.release?.()
    await new Promise((r) => setTimeout(r, 10))
    expect(socket!.sent.some((m) => "toolResponse" in m)).toBe(true)

    socket!.receive({
      serverContent: {
        outputTranscription: { text: "I've started a new coding task to add file upload." },
        turnComplete: true
      }
    })

    // Emitted EXACTLY ONCE with user speech + tool action + Sarah's spoken reply together!
    expect(completedTurns.length).toBe(1)
    expect(completedTurns[0]?.userText).toBe("Yeah, do it.")
    expect(completedTurns[0]?.assistantText).toBe("I've started a new coding task to add file upload.")
    expect(completedTurns[0]?.actions.map((a) => a.id)).toEqual(["fc_upload"])
    expect(completedTurns[0]?.actions[0]?.targetConversationId).toBe("conv_upload_1")

    await session.disconnect()
  })

  it("mints an ephemeral token via POST /v1beta/auth_tokens", async () => {
    let capturedUrl = ""
    let capturedHeader = ""
    const minted = await mintGeminiEphemeralToken({
      apiKey: "fake-api-key",
      nowMs: Date.UTC(2026, 11, 2, 19, 0, 0),
      fetchImpl: async (input, init) => {
        capturedUrl = String(input)
        capturedHeader = (init?.headers as Record<string, string>)["x-goog-api-key"] ?? ""
        return new Response(JSON.stringify({ name: "auth_tokens/ephemeral-xyz" }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        })
      }
    })

    expect(capturedUrl).toBe("https://generativelanguage.googleapis.com/v1beta/auth_tokens")
    expect(capturedHeader).toBe("fake-api-key")
    expect(minted.name).toBe("auth_tokens/ephemeral-xyz")
  })

  it("rejects stalled WebSocket handshakes after connectTimeoutMs, closes socket, and detaches all listeners", async () => {
    let stalledSocket: MockWebSocket | null = null
    const session = new GeminiLiveVoiceSession({
      enableMic: false,
      connectTimeoutMs: 25,
      createWebSocket: () => {
        stalledSocket = new MockWebSocket()
        queueMicrotask(() => {
          // Socket opens and sends setup, but server never sends setupComplete
          stalledSocket?.open()
        })
        return stalledSocket
      },
      audioOutput: {
        enqueuePcm16Base64: () => {},
        flush: () => {},
        close: async () => {}
      }
    })

    let caught: unknown = null
    try {
      await session.connect({ authToken: "auth_tokens/stalled" })
    } catch (err) {
      caught = err
    }

    expect(caught).toBeInstanceOf(VoiceError)
    expect((caught as VoiceError).code).toBe("connection_timeout")
    expect((caught as VoiceError).message).toContain("timed out after 25ms")
    expect(stalledSocket).not.toBeNull()
    expect(stalledSocket!.closed).toBe(true)
    expect(stalledSocket!.closeReason).toBe("connect_timeout")
    expect(stalledSocket!.listenerCount()).toBe(0)
    expect(session.getSnapshot().status).toBe("error")
    expect(session.getSnapshot().error).toContain("timed out after 25ms")

    // Per-call connectTimeoutMs override also enforces deadline when socket never opens
    let unopenedSocket: MockWebSocket | null = null
    const session2 = new GeminiLiveVoiceSession({
      enableMic: false,
      createWebSocket: () => {
        unopenedSocket = new MockWebSocket()
        return unopenedSocket
      },
      audioOutput: {
        enqueuePcm16Base64: () => {},
        flush: () => {},
        close: async () => {}
      }
    })
    await expect(
      session2.connect({ authToken: "auth_tokens/unopened" }, { connectTimeoutMs: 20 })
    ).rejects.toMatchObject({
      _tag: "VoiceError",
      code: "connection_timeout"
    })
    expect(unopenedSocket!.closed).toBe(true)
    expect(unopenedSocket!.listenerCount()).toBe(0)
  })

  it("rejects in-flight connect() cleanly and detaches all socket listeners on mid-handshake or post-connect disconnect()", async () => {
    let midSocket: MockWebSocket | null = null
    let resolveOpened: (() => void) | null = null
    const openedPromise = new Promise<void>((resolve) => {
      resolveOpened = resolve
    })
    const session = new GeminiLiveVoiceSession({
      enableMic: false,
      connectTimeoutMs: 5_000,
      createWebSocket: () => {
        midSocket = new MockWebSocket()
        queueMicrotask(() => {
          midSocket?.open()
          resolveOpened?.()
        })
        return midSocket
      },
      audioOutput: {
        enqueuePcm16Base64: () => {},
        flush: () => {},
        close: async () => {}
      }
    })

    const pendingConnect = session.connect({ authToken: "auth_tokens/mid-disconnect" })
    await openedPromise
    expect(midSocket).not.toBeNull()
    expect(midSocket!.listenerCount()).toBe(4)

    await session.disconnect()

    await expect(pendingConnect).rejects.toMatchObject({
      _tag: "VoiceError",
      code: "session_disconnected"
    })
    expect(midSocket!.closed).toBe(true)
    expect(midSocket!.listenerCount()).toBe(0)
    expect(session.getSnapshot().status).toBe("idle")

    // Immediate disconnect() before internal cleanup finishes also aborts cleanly
    const immediateConnect = session.connect({ authToken: "auth_tokens/immediate-cancel" })
    await session.disconnect()
    await expect(immediateConnect).rejects.toMatchObject({
      _tag: "VoiceError",
      code: "session_disconnected"
    })

    // Verify full connect -> disconnect also detaches all 4 listeners and ignores stale events
    let liveSocket: MockWebSocket | null = null
    const liveSession = new GeminiLiveVoiceSession({
      enableMic: false,
      createWebSocket: () => {
        liveSocket = new MockWebSocket()
        queueMicrotask(() => {
          liveSocket?.open()
          liveSocket?.receive({ setupComplete: {} })
        })
        return liveSocket
      },
      audioOutput: {
        enqueuePcm16Base64: () => {},
        flush: () => {},
        close: async () => {}
      }
    })

    await liveSession.connect({ authToken: "auth_tokens/live-clean" })
    expect(liveSocket!.listenerCount()).toBe(4)
    expect(liveSession.getSnapshot().status).toBe("connected")

    await liveSession.disconnect()
    expect(liveSocket!.listenerCount()).toBe(0)
    expect(liveSession.getSnapshot().status).toBe("idle")

    // Late message on detached socket must be a no-op
    liveSocket!.receive({ serverContent: { outputTranscription: { text: "ghost reply" } } })
    expect(liveSession.getSnapshot().transcripts).toEqual([])
  })

  it("enforces bounded timeoutMs via AbortSignal on mintGeminiEphemeralToken and listGeminiPrebuiltVoices", async () => {
    let mintSignalAborted = false
    await expect(
      mintGeminiEphemeralToken({
        apiKey: "test-api-key",
        timeoutMs: 20,
        fetchImpl: async (_input, init) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener(
              "abort",
              () => {
                mintSignalAborted = true
                reject(new DOMException("The operation was aborted.", "AbortError"))
              },
              { once: true }
            )
          })
      })
    ).rejects.toMatchObject({
      _tag: "VoiceError",
      code: "request_timeout"
    })
    expect(mintSignalAborted).toBe(true)

    let voicesSignalAborted = false
    await expect(
      listGeminiPrebuiltVoices({
        apiKey: "test-api-key",
        timeoutMs: 20,
        fetchImpl: async (_input, init) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener(
              "abort",
              () => {
                voicesSignalAborted = true
                reject(new DOMException("The operation was aborted.", "AbortError"))
              },
              { once: true }
            )
          })
      })
    ).rejects.toMatchObject({
      _tag: "VoiceError",
      code: "request_timeout"
    })
    expect(voicesSignalAborted).toBe(true)

    // Successful listGeminiPrebuiltVoices passes AbortSignal and parses catalog
    let passedSignal = null as AbortSignal | null
    const listed = await listGeminiPrebuiltVoices({
      apiKey: "test-api-key",
      timeoutMs: 1_000,
      fetchImpl: async (_input, init) => {
        passedSignal = init?.signal ?? null
        return new Response(
          JSON.stringify({
            voices: [{ id: "Sulafat", display_name: "Sulafat", language_code: "en-US" }],
            next_page_token: null
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      }
    })
    expect(passedSignal).not.toBeNull()
    expect(passedSignal?.aborted).toBe(false)
    expect(listed.voices.map((v) => v.id)).toEqual(["Sulafat"])
  })

  it("configures SARAH_QUANTUM_VOICE_CONFIG with curated grounding, Sulafat voice, and all 9 funnel tools", async () => {
    const {
      SARAH_QUANTUM_FUNNEL_TOOLS,
      SARAH_QUANTUM_VOICE_CONFIG,
      buildSarahQuantumSystemInstruction
    } = await import("./src/sarahQuantum.ts")

    expect(SARAH_QUANTUM_VOICE_CONFIG.model).toBe(GEMINI_LIVE_DEFAULT_MODEL)
    expect(SARAH_QUANTUM_VOICE_CONFIG.voiceName).toBe(GEMINI_LIVE_DEFAULT_VOICE)
    expect(SARAH_QUANTUM_VOICE_CONFIG.enableGoogleSearch).toBe(false)
    expect(SARAH_QUANTUM_FUNNEL_TOOLS.map((t) => t.name)).toEqual([
      "update_exposure_profile",
      "probe_domain_pq_tls",
      "lookup_pqc_reference",
      "deal_rules_evaluate",
      "save_lead",
      "send_exposure_brief",
      "create_payment_link",
      "escalate_to_founder",
      "log_moment",
      "open_repo_audit_flow"
    ])

    const setup = buildSetupMessage(SARAH_QUANTUM_VOICE_CONFIG)
    const setupInner = setup["setup"] as Record<string, unknown>
    const toolsList = setupInner["tools"] as Array<Record<string, unknown>>
    expect(toolsList).toHaveLength(1)
    expect(toolsList[0]).toHaveProperty("functionDeclarations")
    expect(toolsList[0]).not.toHaveProperty("googleSearch")

    const customInstruction = buildSarahQuantumSystemInstruction({
      voiceName: "Leda",
      contextSummary: "Overall tier: HIGH_HNDL"
    })
    expect(customInstruction).toContain("AI advisor for OpenAgents")
    expect(customInstruction).toContain("X25519MLKEM768")
    expect(customInstruction).toContain("Sarah (Bright)")
    expect(customInstruction).toContain("Overall tier: HIGH_HNDL")
  })

  it("omits Sulafat from user-facing preset labels, encodes 44-byte RIFF WAV audio, and drives Vercel AI Gateway Realtime over ai-gateway-realtime.v1", async () => {
    const { formatVoiceDisplayName } = await import("./src/contracts.ts")
    const { encodePcm16Base64, encodePcm16ChunksToWavBytes } = await import("./src/audio.ts")
    const { mintVercelAiGatewayRealtimeSecret } = await import("./src/tokens.ts")

    for (const preset of VOICE_PRESETS) {
      expect(preset.name.toLowerCase()).not.toContain("sulafat")
    }
    expect(formatVoiceDisplayName("Sulafat")).toBe("Sarah")
    expect(formatVoiceDisplayName("Leda")).toBe("Sarah (Bright)")

    const sampleChunk = encodePcm16Base64(new Int16Array([1000, -1000, 2000, -2000]))
    const wav = encodePcm16ChunksToWavBytes([sampleChunk], 24_000)
    expect(wav.wavBytes.byteLength).toBe(44 + 8)
    expect(new TextDecoder().decode(wav.wavBytes.subarray(0, 4))).toBe("RIFF")
    expect(new TextDecoder().decode(wav.wavBytes.subarray(8, 12))).toBe("WAVE")

    const secret = await mintVercelAiGatewayRealtimeSecret({
      apiKey: "vck_test_gateway_key",
      model: "google/gemini-3.8-live",
      fetchImpl: (async (_input, init) => {
        const headers = new Headers(init?.headers)
        expect(headers.get("Authorization")).toBe("Bearer vck_test_gateway_key")
        return new Response(
          JSON.stringify({ token: "vcst_ephemeral_test_123", expiresAt: 1_800_000_000 }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      }) as typeof fetch
    })
    expect(secret.token).toBe("vcst_ephemeral_test_123")
    expect(secret.wsUrl).toBe(
      "wss://ai-gateway.vercel.sh/v4/ai/realtime-model?ai-model-id=google%2Fgemini-3.8-live"
    )
    expect(secret.wsProtocols).toEqual([
      "ai-gateway-realtime.v1",
      "ai-gateway-auth.vcst_ephemeral_test_123"
    ])

    let seenUrl = ""
    let seenProtocols: ReadonlyArray<string> | undefined
    const completedTurns: Array<{
      readonly userText: string
      readonly assistantText: string
      readonly assistantAudioWavBase64?: string | null | undefined
    }> = []
    let socketRef: MockWebSocket | null = null

    const session = new GeminiLiveVoiceSession({
      enableMic: false,
      createWebSocket: (url, protocols) => {
        seenUrl = url
        seenProtocols = protocols
        const ws = new MockWebSocket()
        socketRef = ws
        queueMicrotask(() => {
          ws.open()
          queueMicrotask(() => {
            ws.receive({ type: "session-created", sessionId: "sess_gw_1" })
          })
        })
        return ws
      },
      onToolCall: async (call) => ({
        result: { ok: true, probed: call.args["domain"] },
        summary: "Probed PQ TLS"
      }),
      onTurnCompleted: (t) => completedTurns.push(t)
    })

    await session.connect({
      transport: "ai_gateway",
      authToken: secret.token,
      wsUrl: secret.wsUrl,
      wsProtocols: secret.wsProtocols,
      model: secret.model
    })

    expect(seenUrl).toBe(secret.wsUrl)
    expect(seenProtocols).toEqual(secret.wsProtocols)
    expect(socketRef).not.toBeNull()
    expect(socketRef!.sent[0]?.["type"]).toBe("session-update")

    session.sendText("Check openagents.com")
    socketRef!.receive({
      type: "function-call-arguments-done",
      responseId: "resp_1",
      itemId: "item_1",
      callId: "call_gw_1",
      name: "probe_domain_pq_tls",
      arguments: JSON.stringify({ domain: "openagents.com" })
    })
    socketRef!.receive({ type: "response-done", responseId: "resp_1", status: "completed" })

    await new Promise((r) => setTimeout(r, 20))
    expect(
      socketRef!.sent.some(
        (p: Record<string, unknown>) =>
          p["type"] === "conversation-item-create" &&
          (p["item"] as Record<string, unknown>)?.["type"] === "function-call-output"
      )
    ).toBe(true)

    socketRef!.receive({
      type: "audio-delta",
      responseId: "resp_2",
      itemId: "item_2",
      delta: sampleChunk
    })
    socketRef!.receive({
      type: "audio-transcript-delta",
      responseId: "resp_2",
      itemId: "item_2",
      delta: "openagents.com negotiates X25519MLKEM768!"
    })
    socketRef!.receive({ type: "response-done", responseId: "resp_2", status: "completed" })

    expect(completedTurns).toHaveLength(1)
    expect(completedTurns[0]?.userText).toBe("Check openagents.com")
    expect(completedTurns[0]?.assistantText).toBe("openagents.com negotiates X25519MLKEM768!")
    expect(Boolean(completedTurns[0]?.assistantAudioWavBase64)).toBe(true)
    await session.disconnect()
  })

  it("composes scoped GeminiLiveVoiceSessionService / BrowserAudioInputService / BrowserAudioOutputService layers and cleans up on scope close (#14508)", async () => {
    let inputStopped = false
    let outputClosed = false
    let socketRef: MockWebSocket | null = null

    const mockInput: AudioInputAdapter = {
      start: async () => {},
      setMuted: () => {},
      stop: async () => {
        inputStopped = true
      }
    }
    const mockOutput: AudioOutputAdapter = {
      enqueuePcm16Base64: () => {},
      flush: () => {},
      close: async () => {
        outputClosed = true
      }
    }

    const layer = Layer.mergeAll(
      makeBrowserAudioInputLayer({ adapter: mockInput }),
      makeBrowserAudioOutputLayer({ adapter: mockOutput }),
      makeGeminiLiveVoiceSessionLayer({
        enableMic: false,
        audioInput: mockInput,
        audioOutput: mockOutput,
        createWebSocket: () => {
          socketRef = new MockWebSocket()
          queueMicrotask(() => {
            socketRef?.open()
            socketRef?.receive({ setupComplete: {} })
          })
          return socketRef
        }
      })
    )

    await Effect.runPromise(
      Effect.gen(function* () {
        yield* BrowserAudioInputService
        yield* BrowserAudioOutputService
        const session = yield* GeminiLiveVoiceSessionService
        yield* session.connectEffect({ authToken: "auth_tokens/effect-scoped" })
        const snap = yield* SubscriptionRef.get(session.snapshotRef)
        expect(snap.status).toBe("connected")
      }).pipe(Effect.provide(layer))
    )

    expect(socketRef).not.toBeNull()
    expect(socketRef!.closed).toBe(true)
    expect(socketRef!.listenerCount()).toBe(0)
    expect(inputStopped).toBe(true)
    expect(outputClosed).toBe(true)

    const decodedErr = Schema.decodeUnknownSync(VoiceError)({
      _tag: "VoiceError",
      code: "connection_timeout",
      message: "timed out"
    })
    expect(decodedErr).toBeInstanceOf(VoiceError)
    expect(decodedErr.code).toBe("connection_timeout")
  })

  it("structured-logs non-fatal WebAudio cleanup errors instead of swallowing them silently (#14542)", async () => {
    const prevDebug = process.env["OA_DEBUG_ERRORS"]
    const prevAudioCtx = (globalThis as Record<string, unknown>)["AudioContext"]
    const debugSpy = vi.spyOn(console, "debug").mockImplementation(() => {})
    process.env["OA_DEBUG_ERRORS"] = "1"
    try {
      class FailingAudioContext {
        state = "suspended"
        currentTime = 0
        destination = {}
        resume() {
          return Promise.reject(new Error("resume-blocked"))
        }
        createBuffer(_ch: number, len: number, _rate: number) {
          return {
            duration: len / 24_000,
            copyToChannel() {}
          }
        }
        createBufferSource() {
          return {
            buffer: null,
            onended: null,
            connect() {},
            start() {},
            stop() {
              throw new Error("source-already-stopped")
            },
            disconnect() {}
          }
        }
        close() {
          return Promise.reject(new Error("context-close-failed"))
        }
      }
      ;(globalThis as Record<string, unknown>)["AudioContext"] = FailingAudioContext

      const output = new BrowserAudioOutput()
      const pcm = encodePcm16Base64(new Int16Array([500, -500, 250, -250]))
      output.enqueuePcm16Base64(pcm)
      await output.close()
      await Promise.resolve()

      const messages = debugSpy.mock.calls.map((args) => String(args[0] ?? ""))
      expect(messages.some((m) => m.includes("[voice/audio] non-fatal error (stop-playback-source): source-already-stopped"))).toBe(true)
      expect(messages.some((m) => m.includes("[voice/audio] non-fatal error (close-playback-context): context-close-failed"))).toBe(true)
      expect(messages.some((m) => m.includes("[voice/audio] non-fatal error (resume-playback-context): resume-blocked"))).toBe(true)
    } finally {
      debugSpy.mockRestore()
      if (prevDebug === undefined) delete process.env["OA_DEBUG_ERRORS"]
      else process.env["OA_DEBUG_ERRORS"] = prevDebug
      if (prevAudioCtx === undefined) delete (globalThis as Record<string, unknown>)["AudioContext"]
      else (globalThis as Record<string, unknown>)["AudioContext"] = prevAudioCtx
    }
  })

  it("fitWavBase64ForUpload downsamples oversized 24 kHz WAVs safely below serverless HTTP payload limits", () => {
    // 70 seconds at 24 kHz mono PCM16 = 1,680,000 samples = 3.36 MB raw = 4.48 MB base64 (> 2.6M cap)
    const samples = new Int16Array(1_680_000)
    for (let i = 0; i < samples.length; i += 64) {
      samples[i] = 2_048
    }
    const rawWav = encodePcm16SamplesToWavBytes(samples, 24_000)
    const oversizedB64 = encodeUint8ToBase64(rawWav.wavBytes)
    expect(oversizedB64.length).toBeGreaterThan(MAX_VOICE_UPLOAD_WAV_BASE64_CHARS)

    const fitted = fitWavBase64ForUpload(oversizedB64, 24_000, rawWav.durationMs)
    expect(fitted).not.toBeNull()
    expect(fitted!.wavBase64.length).toBeLessThanOrEqual(MAX_VOICE_UPLOAD_WAV_BASE64_CHARS)
    expect(fitted!.sampleRateHz).toBeLessThan(24_000)

    const decoded = decodeBase64ToUint8(fitted!.wavBase64)
    expect(decoded.byteLength).toBeGreaterThan(44)
    expect(String.fromCharCode(decoded[0]!, decoded[1]!, decoded[2]!, decoded[3]!)).toBe("RIFF")
    expect(String.fromCharCode(decoded[8]!, decoded[9]!, decoded[10]!, decoded[11]!)).toBe("WAVE")
  })

  it("buildSetupMessage(SARAH_EP289_VOICE_CONFIG) wires tuned /sarah prompt, delivery direction, and 700ms VAD silence", () => {
    const setup = buildSetupMessage({
      ...SARAH_EP289_VOICE_CONFIG,
      systemInstruction: buildSarahEp289SystemInstruction({ executionMode: "cloud" })
    })
    expect(setup.setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName).toBe("Sulafat")
    expect(setup.setup.realtimeInputConfig).toEqual({
      automaticActivityDetection: { silenceDurationMs: 700 }
    })
    const instr = setup.setup.systemInstruction?.parts[0]?.text ?? ""
    expect(instr).toContain("[VOICE DELIVERY DIRECTION]")
    expect(instr).toContain("Soft attack on consonants, unhurried breathy warmth.")
    expect(instr).toContain("genuinely conversational")
    const toolNames = (SARAH_EP289_VOICE_CONFIG.tools ?? []).map((t) => t.name)
    expect(toolNames).toEqual([
      "remember_memory",
      "revise_memory",
      "forget_memory",
      "recall_memory",
      "run_coding_agent",
      "read_session_status",
      "stop_coding_agent",
      "list_sessions_and_machines",
      "inspect_repo_code",
      "edit_repo_file",
      "create_pull_request",
      "merge_pull_request"
    ])
  })
})
