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
import { GeminiLiveVoiceSession, type VoiceWebSocketLike } from "./src/client.ts"
import {
  GEMINI_LIVE_DEFAULT_MODEL,
  GEMINI_LIVE_DEFAULT_VOICE,
  SARAH_VOICE_CONFIG,
  VOICE_PRESETS
} from "./src/contracts.ts"
import {
  buildAudioInputMessage,
  buildGeminiLiveWebSocketUrl,
  buildSetupMessage,
  buildTextInputMessage,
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

  it("builds Sarah Sulafat setup payload with fast default and deeper thinking modes", () => {
    expect(SARAH_VOICE_CONFIG.model).toBe(GEMINI_LIVE_DEFAULT_MODEL)
    expect(SARAH_VOICE_CONFIG.voiceName).toBe(GEMINI_LIVE_DEFAULT_VOICE)
    expect(VOICE_PRESETS[0]?.voiceName).toBe("Sulafat")

    const fastSetup = buildSetupMessage(SARAH_VOICE_CONFIG)
    expect(fastSetup.setup.model).toBe("models/gemini-4-live")
    expect(fastSetup.setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName).toBe("Sulafat")
    expect(fastSetup.setup.generationConfig.speechConfig.languageCode).toBe("en-US")
    expect(fastSetup.setup.generationConfig.thinkingConfig).toBeUndefined()
    expect(fastSetup.setup.inputAudioTranscription).toEqual({})
    expect(fastSetup.setup.outputAudioTranscription).toEqual({})

    const deepSetup = buildSetupMessage({ ...SARAH_VOICE_CONFIG, thinkingLevel: "HIGH" })
    expect(deepSetup.setup.generationConfig.thinkingConfig).toEqual({ thinkingLevel: "HIGH" })
  })

  it("parses serverContent audio, transcripts, interruption, and turnComplete", () => {
    const sampleChunk = encodePcm16Base64(new Int16Array([100, -100, 250, -250]))
    const events = parseServerMessage({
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

describe("@openagentsinc/voice session & ephemeral tokens", () => {
  it("runs a full connect -> audio -> Sulafat response -> barge-in -> disconnect lifecycle", async () => {
    let clock = 1_000
    const micCapture: { onChunk: ((b64: string, rms: number) => void) | null } = { onChunk: null }
    let mutedFlag = false
    let micStopped = false
    const playedChunks: Array<string> = []
    let flushCount = 0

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
      config: SARAH_VOICE_CONFIG,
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
      nowMs: () => clock
    })

    await session.connect({ authToken: "auth_tokens/live-demo" })
    expect(session.getSnapshot().status).toBe("connected")
    expect(session.getSnapshot().voiceName).toBe("Sulafat")
    expect(socket!.sent[0]).toMatchObject({
      setup: {
        model: "models/gemini-4-live"
      }
    })

    // Stream mic audio chunk
    const micChunk = encodePcm16Base64(new Int16Array([500, -500, 600, -600]))
    micCapture.onChunk?.(micChunk, 0.3)
    expect(socket!.sent.some((m) => "realtimeInput" in m)).toBe(true)

    // Send a text prompt and receive Sulafat audio + transcript after 390ms
    clock = 2_000
    expect(session.sendText("Introduce yourself")).toBe(true)
    clock = 2_390
    const replyPcm = encodePcm16Base64(new Int16Array([1000, -1000, 1200, -1200]))
    socket!.receive({
      serverContent: {
        outputTranscription: { text: "Hi, I'm Sarah!" },
        modelTurn: {
          parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: replyPcm } }]
        }
      }
    })
    expect(playedChunks).toEqual([replyPcm])
    expect(session.getSnapshot().ttfaMs).toBe(390)
    expect(session.getSnapshot().activity).toBe("speaking")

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
