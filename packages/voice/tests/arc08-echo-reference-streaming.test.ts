import { describe, expect, it } from "vitest"
import {
  EchoReferenceBargeInGuard,
  StreamingTtsSentenceChunker,
  StreamingTtsSynthesisQueue,
  encodePcm16Base64,
  float32ToPcm16,
  splitStreamingTtsSentences
} from "@openagentsinc/voice"

function makeSinePcm16Base64(amplitude: number, durationMs: number, sampleRateHz = 24_000): string {
  const count = Math.round((sampleRateHz * durationMs) / 1000)
  const floats = new Float32Array(count)
  for (let i = 0; i < count; i++) {
    floats[i] = Math.sin((2 * Math.PI * 440 * i) / sampleRateHz) * amplitude
  }
  return encodePcm16Base64(float32ToPcm16(floats))
}

describe("ARC-08 — EchoReferenceBargeInGuard & Sentence-Chunked Streaming TTS", () => {
  it("suppresses open-speaker echo bleed across 120-250ms propagation delay while keeping human barge-in snappy", () => {
    const guard = new EchoReferenceBargeInGuard({
      lookbackWindowMs: 250,
      minPropagationDelayMs: 120,
      baseThreshold: 0.05,
      echoMarginFactor: 1.5,
      noiseFloor: 0.015,
      consecutiveFramesRequired: 2
    })

    // Speaker emits TTS energy at t=1000ms (playbackRms = 0.20 -> threshold = 0.20 * 1.5 + 0.015 = 0.315)
    guard.recordPlaybackRms(0.2, 1000)

    // Acoustic bleed arrives 180ms later (micRms = 0.14 >= 0.05 naive threshold, but < 0.315)
    const bleed1 = guard.evaluateMicFrame(0.14, 1180)
    const bleed2 = guard.evaluateMicFrame(0.16, 1220)
    expect(bleed1.shouldBargeIn).toBe(false)
    expect(bleed1.suppressedAsEcho).toBe(true)
    expect(bleed1.effectiveThreshold).toBeCloseTo(0.315, 5)
    expect(bleed2.shouldBargeIn).toBe(false)
    expect(bleed2.suppressedAsEcho).toBe(true)

    // Genuine human speaks over speaker within window (micRms = 0.42 >= 0.315 across 2 frames)
    guard.recordPlaybackRms(0.2, 1200)
    const human1 = guard.evaluateMicFrame(0.42, 1340)
    expect(human1.shouldBargeIn).toBe(false)
    expect(human1.consecutiveSpeechFrames).toBe(1)

    const human2 = guard.evaluateMicFrame(0.45, 1420)
    expect(human2.shouldBargeIn).toBe(true)

    // Once lookback window (> 250ms) expires, threshold returns to baseThreshold (0.05)
    const quietAfter = guard.evaluateMicFrame(0.06, 1600)
    expect(quietAfter.effectiveThreshold).toBe(0.05)
    expect(quietAfter.consecutiveSpeechFrames).toBe(1)
  })

  it("tracks scheduled PCM16 playback buffers and resets cleanly on interrupt", () => {
    const guard = new EchoReferenceBargeInGuard()
    const loudPcmB64 = makeSinePcm16Base64(0.35, 300, 24_000)
    const endMs = guard.recordScheduledPcm16Base64(loudPcmB64, 24_000, 5_000)
    expect(endMs).toBeGreaterThanOrEqual(5_300)

    const activeRef = guard.getReferencePlaybackRms(5_180)
    expect(activeRef).toBeGreaterThan(0.15)

    guard.reset()
    expect(guard.getReferencePlaybackRms(5_180)).toBe(0)
    expect(guard.getEffectiveThreshold(5_180)).toBe(0.05)
  })

  it("buffers streaming deltas until . / ! / ? / \\n with >= 24 chars without splitting decimals", () => {
    const chunker = new StreamingTtsSentenceChunker({ minSentenceChars: 24 })

    // Short prefix (< 24 chars) stays buffered until combined clause >= 24 chars
    expect(chunker.pushDelta("Sure. ")).toEqual([])
    expect(chunker.pushDelta("Latency dropped to 3.14 ms ")).toEqual([])
    const first = chunker.pushDelta("across all local voice turns! Next ")
    expect(first).toEqual(["Sure. Latency dropped to 3.14 ms across all local voice turns!"])

    const second = chunker.pushDelta("we verify full-duplex echo gating.\nShort tail")
    expect(second).toEqual(["Next we verify full-duplex echo gating."])
    expect(chunker.flush()).toEqual(["Short tail"])

    expect(splitStreamingTtsSentences("Done.")).toEqual(["Done."])
  })

  it("synthesizes sentence 1 immediately while pipelining sentences 2..N in parallel and cancels on barge-in", async () => {
    const delivered: Array<{ index: number; sentence: string; audio: string }> = []
    const startedIndices: Array<number> = []
    const resolvers = new Map<number, (val: string) => void>()

    const queue = new StreamingTtsSynthesisQueue<string>({
      synthesize: (_sentence, index, signal) =>
        new Promise<string>((resolve, reject) => {
          startedIndices.push(index)
          signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true })
          resolvers.set(index, resolve)
        }),
      onChunkReady: ({ index, sentence, result }) => {
        delivered.push({ index, sentence, audio: result })
      }
    })

    const sentences = queue.enqueueTextSummaryOrFull(
      "First sentence starts playing right away for low latency. Second sentence streams in parallel right behind it! Third sentence will be cancelled on barge-in."
    )
    expect(sentences).toHaveLength(3)
    // All 3 synthesis requests launched in parallel immediately
    expect(startedIndices).toEqual([0, 1, 2])

    // Sentence 0 resolves first -> delivered immediately before 1 & 2 finish!
    resolvers.get(0)?.("pcm_chunk_0")
    await Promise.resolve()
    expect(delivered.map((d) => d.audio)).toEqual(["pcm_chunk_0"])

    // Sentence 1 resolves -> delivered next
    resolvers.get(1)?.("pcm_chunk_1")
    await Promise.resolve()
    expect(delivered.map((d) => d.audio)).toEqual(["pcm_chunk_0", "pcm_chunk_1"])

    // User barges in -> cancels queued/in-flight sentence 2 immediately
    queue.cancel()
    resolvers.get(2)?.("pcm_chunk_2")
    await Promise.resolve()
    expect(queue.isCancelled()).toBe(true)
    expect(delivered.map((d) => d.audio)).toEqual(["pcm_chunk_0", "pcm_chunk_1"])
  })
})
