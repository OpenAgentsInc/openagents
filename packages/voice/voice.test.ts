import { describe, expect, it } from "vitest"
import {
  computeRmsLevel,
  decodePcm16Base64,
  encodePcm16Base64,
  float32ToPcm16,
  pcm16ToFloat32,
  resampleLinear,
  type AudioInputAdapter,
  type AudioOutputAdapter
} from "./src/audio.ts"
import {
  GeminiLiveVoiceSession,
  type CompletedVoiceTurn,
  type VoiceWebSocketLike
} from "./src/client.ts"
import {
  GEMINI_LIVE_DEFAULT_MODEL,
  GEMINI_LIVE_DEFAULT_VOICE,
  SARAH_VOICE_CONFIG,
  VOICE_PRESETS
} from "./src/contracts.ts"
import {
  buildAudioInputMessage,
  buildContextUpdateMessage,
  buildGeminiLiveWebSocketUrl,
  buildSetupMessage,
  buildTextInputMessage,
  buildToolResponseMessage,
  parseServerMessage
} from "./src/protocol.ts"
import { mintGeminiEphemeralToken } from "./src/tokens.ts"

class MockWebSocket implements VoiceWebSocketLike {
  readyState = 0
  readonly sent: Array<Record<string, unknown>> = []
  closed = false
  private readonly handlers = new Map<string, Array<(ev: unknown) => void>>()

  addEventListener(type: string, listener: (event: unknown) => void): void {
    const arr = this.handlers.get(type) ?? []
    arr.push(listener)
    this.handlers.set(type, arr)
  }

  send(data: string): void {
    this.sent.push(JSON.parse(data) as Record<string, unknown>)
  }

  close(code = 1000, reason = ""): void {
    if (this.closed) return
    this.closed = true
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
    for (const fn of this.handlers.get(type) ?? []) {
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
})
