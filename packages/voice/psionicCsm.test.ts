import { Effect, Stream } from "effect"
import { describe, expect, it } from "vitest"
import { encodePcm16SamplesToWavBytes } from "./src/audio.ts"
import {
  PSIONIC_CSM_SAMPLE_RATE_HZ,
  PsionicCsmClientService,
  PsionicCsmError,
  clampPsionicCsmLoraScale,
  makePsionicCsmClient,
  makePsionicCsmClientLayer
} from "./src/psionicCsm.ts"

function buildStreamingWavHeader(): Uint8Array {
  const { wavBytes } = encodePcm16SamplesToWavBytes(
    new Int16Array([0, 1000, -1000, 2000]),
    PSIONIC_CSM_SAMPLE_RATE_HZ
  )
  const header = wavBytes.slice(0, 44)
  const view = new DataView(header.buffer, header.byteOffset, 44)
  view.setUint32(4, 0xffffffff, true)
  view.setUint32(40, 0xffffffff, true)
  return header
}

describe("PsionicCsmClient (@openagentsinc/voice/psionic-csm)", () => {
  it("clamps continuous /v1/lora scale to [0.0, 2.0] with strict zero-NaN/Inf guard", () => {
    expect(clampPsionicCsmLoraScale(Number.NaN)).toBe(0)
    expect(clampPsionicCsmLoraScale(Number.POSITIVE_INFINITY)).toBe(0)
    expect(clampPsionicCsmLoraScale(Number.NEGATIVE_INFINITY)).toBe(0)
    expect(clampPsionicCsmLoraScale(-0.5)).toBe(0)
    expect(clampPsionicCsmLoraScale(0)).toBe(0)
    expect(clampPsionicCsmLoraScale(0.85)).toBe(0.85)
    expect(clampPsionicCsmLoraScale(2.0)).toBe(2.0)
    expect(clampPsionicCsmLoraScale(5.25)).toBe(2.0)
  })

  it("queries GET /health via PsionicCsmClientService Layer", async () => {
    const mockFetch: typeof fetch = async (input) => {
      expect(String(input)).toBe("http://127.0.0.1:18701/health")
      return new Response(
        JSON.stringify({
          ok: true,
          status: "ready",
          model: "csm-1b",
          backend: "metal",
          device: "Apple M5 Max",
          loaded: true,
          mimi_loaded: true,
          smart_turn_loaded: true,
          weight_bytes: 2_705_113_088,
          resident_bytes: 2_322_817_024,
          mem_mb: 2215.21,
          ttfa_ms: 144.77,
          rtf: 0.455,
          completed_speaks: 5,
          aborted_speaks: 1,
          active_lora_id: "sarah-voice-prosody-v1",
          active_lora_path: "/tmp/sarah-voice-prosody-v1.gguf",
          active_lora_scale: 0.75,
          lora_pairs: 64,
          cached_prompts: 2
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    }

    const program = Effect.gen(function* () {
      const csm = yield* PsionicCsmClientService
      return yield* csm.health()
    }).pipe(
      Effect.provide(
        makePsionicCsmClientLayer({
          baseUrl: "http://127.0.0.1:18701/",
          fetchImpl: mockFetch
        })
      )
    )

    const res = await Effect.runPromise(program)
    expect(res.ok).toBe(true)
    expect(res.device).toBe("Apple M5 Max")
    expect(res.ttfa_ms).toBeCloseTo(144.77, 2)
    expect(res.rtf).toBeCloseTo(0.455, 3)
    expect(res.active_lora_id).toBe("sarah-voice-prosody-v1")
  })

  it("serializes multi-turn Segment[] history and parses 24 kHz WAV + X-Psionic-* telemetry in speakWav", async () => {
    let capturedBody: Record<string, unknown> | null = null
    const { wavBytes } = encodePcm16SamplesToWavBytes(
      new Int16Array([0, 8192, -8192, 16384]),
      PSIONIC_CSM_SAMPLE_RATE_HZ
    )

    const client = makePsionicCsmClient({
      baseUrl: "http://127.0.0.1:18701",
      fetchImpl: async (_url, init) => {
        capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>
        return new Response(wavBytes as BodyInit, {
          status: 200,
          headers: {
            "Content-Type": "audio/wav",
            "X-Psionic-TTFA-Ms": "138.5",
            "X-Psionic-Prefill-Ms": "49.2",
            "X-Psionic-Decode-Ms": "810.0",
            "X-Psionic-Mimi-Ms": "92.3",
            "X-Psionic-Total-Ms": "951.5",
            "X-Psionic-RTF": "0.452",
            "X-Psionic-Frames": "26",
            "X-Psionic-Evicted-Segments": "2"
          }
        })
      }
    })

    const out = await Effect.runPromise(
      client.speakWav({
        text: "Keeping multi-turn acoustic context aligned.",
        voice: "sarah",
        speakerId: 0,
        segments: [
          { speakerId: 1, text: "Hey Sarah, check our latency.", audioBase64: "UklGRg==" },
          { speakerId: 0, text: "Running below 160 milliseconds TTFA." }
        ],
        seed: 7
      })
    )

    expect(capturedBody).toMatchObject({
      text: "Keeping multi-turn acoustic context aligned.",
      stream: false,
      voice: "sarah",
      speaker_id: 0,
      seed: 7,
      segments: [
        { speaker_id: 1, text: "Hey Sarah, check our latency.", audio_base64: "UklGRg==" },
        { speaker_id: 0, text: "Running below 160 milliseconds TTFA." }
      ]
    })
    expect(out.sampleRateHz).toBe(24_000)
    expect(Array.from(out.pcm16)).toEqual([0, 8192, -8192, 16384])
    expect(out.ttfaMs).toBeCloseTo(138.5, 1)
    expect(out.rtf).toBeCloseTo(0.452, 3)
    expect(out.evictedSegments).toBe(2)
  })

  it("strips split 44-byte RIFF header, aligns odd byte boundaries, and propagates AbortSignal / consumer barge-in", async () => {
    const header = buildStreamingWavHeader()
    const samples = new Int16Array([100, -200, 300, -400, 500, -600])
    const pcmBytes = new Uint8Array(samples.buffer)
    const full = new Uint8Array(header.byteLength + pcmBytes.byteLength)
    full.set(header, 0)
    full.set(pcmBytes, header.byteLength)

    let fetchSignalAborted = false

    const client = makePsionicCsmClient({
      baseUrl: "http://127.0.0.1:18701",
      fetchImpl: async (_url, init) => {
        init?.signal?.addEventListener("abort", () => {
          fetchSignalAborted = true
        })
        const slices = [
          full.subarray(0, 17),
          full.subarray(17, 45), // crosses 44-byte header + 1 odd PCM byte
          full.subarray(45, 50), // 5 bytes -> leaves 1 odd byte
          full.subarray(50) // remaining 6 bytes -> completes all 6 samples
        ]
        let idx = 0
        const stream = new ReadableStream<Uint8Array>({
          pull(controller) {
            if (idx < slices.length) {
              controller.enqueue(slices[idx++]!)
            } else {
              controller.close()
            }
          }
        })
        return new Response(stream, { status: 200, headers: { "Content-Type": "audio/wav" } })
      }
    })

    const chunks = await Effect.runPromise(
      Stream.runCollect(client.speakStream({ text: "Stream alignment test" }))
    )
    const merged: Array<number> = []
    for (const c of chunks) {
      expect(c.byteLength % 2).toBe(0)
      merged.push(...Array.from(c.pcm16))
    }
    expect(merged).toEqual([100, -200, 300, -400, 500, -600])

    // Verify early consumer interruption (Stream.take(1)) aborts underlying fetch for <5ms server POLLHUP
    fetchSignalAborted = false
    const clientInfinite = makePsionicCsmClient({
      baseUrl: "http://127.0.0.1:18701",
      fetchImpl: async (_url, init) => {
        init?.signal?.addEventListener("abort", () => {
          fetchSignalAborted = true
        })
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(full)
          }
        })
        return new Response(stream, { status: 200 })
      }
    })

    const firstOnly = await Effect.runPromise(
      Stream.runCollect(clientInfinite.speakStream({ text: "Interruptible turn" }).pipe(Stream.take(1)))
    )
    expect(firstOnly.length).toBe(1)
    expect(fetchSignalAborted).toBe(true)

    // Verify caller AbortController barge-in yields PsionicCsmError(code="aborted")
    const ac = new AbortController()
    ac.abort()
    const exit = await Effect.runPromiseExit(
      Stream.runCollect(client.speakStream({ text: "Pre-aborted", signal: ac.signal }))
    )
    expect(exit._tag).toBe("Failure")
  })

  it("enforces zero-NaN and [0.0, 2.0] clamping in setLora and evaluates smartTurn", async () => {
    const seenBodies: Array<Record<string, unknown>> = []
    const client = makePsionicCsmClient({
      baseUrl: "http://127.0.0.1:18701",
      fetchImpl: async (url, init) => {
        if (String(url).endsWith("/v1/lora")) {
          const b = JSON.parse(String(init?.body)) as Record<string, unknown>
          seenBodies.push(b)
          return new Response(
            JSON.stringify({
              ok: true,
              action: b["action"],
              active_lora_id: b["action"] === "unload" ? null : "sarah-v1",
              active_lora_path: b["action"] === "unload" ? null : "/tmp/sarah-v1.gguf",
              scale: typeof b["scale"] === "number" ? b["scale"] : 0,
              lora_pairs: 64,
              elapsed_ms: 0.42
            }),
            { status: 200 }
          )
        }
        return new Response(
          JSON.stringify({
            ok: true,
            prediction: 1,
            probability: 0.94,
            mel_ms: 9.1,
            infer_ms: 11.4,
            total_ms: 20.5
          }),
          { status: 200 }
        )
      }
    })

    const loaded = await Effect.runPromise(
      client.setLora({ action: "load", path: "/tmp/sarah-v1.gguf", id: "sarah-v1", scale: 9.0 })
    )
    expect(loaded.scale).toBe(2.0)
    expect(seenBodies[0]?.["scale"]).toBe(2.0)

    const nanScaled = await Effect.runPromise(
      client.setLora({ action: "scale", scale: Number.NaN })
    )
    expect(nanScaled.scale).toBe(0.0)
    expect(seenBodies[1]?.["scale"]).toBe(0.0)

    const eou = await Effect.runPromise(
      client.smartTurn({ audioBase64: "UklGRg==" })
    )
    expect(eou.prediction).toBe(1)
    expect(eou.probability).toBeCloseTo(0.94, 2)
    expect(eou.totalMs).toBeLessThanOrEqual(25)

    // Reject empty speak text with PsionicCsmError
    const bad = await Effect.runPromiseExit(client.speakWav({ text: "   " }))
    expect(bad._tag).toBe("Failure")
    if (bad._tag === "Failure") {
      const sq = JSON.stringify(bad.cause)
      expect(sq).toContain("PsionicCsmError")
    }
    expect(new PsionicCsmError({ code: "aborted", message: "cancelled" }).code).toBe("aborted")
  })

  const liveUrl = process.env["PSIONIC_CSM_LIVE_URL"]
  it.skipIf(!liveUrl)("verifies live psionic-csm-serve Metal streaming, Segment[], barge-in, and Smart Turn", async () => {
    const client = makePsionicCsmClient({ baseUrl: liveUrl! })
    const h = await Effect.runPromise(client.health())
    expect(h.ok).toBe(true)
    expect(h.loaded).toBe(true)
    expect(h.mimi_loaded).toBe(true)

    const chunks = await Effect.runPromise(
      Stream.runCollect(
        client.speakStream({
          text: "Live Effect client streaming twenty four kilohertz audio from Psionic Metal.",
          voice: "sarah",
          maxAudioLengthMs: 4500,
          seed: 21
        })
      )
    )
    expect(chunks.length).toBeGreaterThan(0)
    expect(chunks[0]!.elapsedMs).toBeLessThanOrEqual(350)

    const turn = await Effect.runPromise(
      client.speakWav({
        text: "Following up with multi-turn segment history.",
        voice: "sarah",
        maxAudioLengthMs: 3500,
        segments: [
          { speakerId: 1, text: "Can you hear our previous turn?" },
          { speakerId: 0, text: "Loud and clear." }
        ],
        seed: 22
      })
    )
    expect(turn.sampleRateHz).toBe(24_000)
    expect(turn.rtf).toBeLessThanOrEqual(0.8)

    const st = await Effect.runPromise(client.smartTurn({ wavBytes: turn.wavBytes }))
    expect(st.ok).toBe(true)
    expect(st.totalMs).toBeLessThanOrEqual(40)
  }, 30_000)
})
