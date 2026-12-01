import { Effect, Option } from "effect"
import { describe, expect, it } from "vitest"
import {
  INFERENCE_PHASES,
  INFERENCE_TELEMETRY_SCHEMA_VERSION,
  INFERENCE_TRACE_MAX_BYTES,
  INFERENCE_TRACE_SCHEMA_VERSION,
  MAX_TOKEN_PREVIEW_CHARS,
  TELEMETRY_PROVENANCES,
  buildSanitizedInferenceTrace,
  createIdleInferenceTelemetryFrame,
  decodeInferenceTelemetryFrameEffect,
  decodeInferenceTelemetryFrameOption,
  decodeInferenceTelemetryFrameSync,
  decodeInferenceTraceCaptureOption,
  decodeInferenceTraceCaptureSync,
  decodeTensorProbeSampleOption,
  decodeTensorProbeSampleSync,
  encodeInferenceTelemetryFrameSync,
  encodeInferenceTraceCaptureSync,
  encodeTensorProbeSampleSync,
  sanitizeInferenceTelemetryFrame,
  serializeSanitizedInferenceTrace,
  truncateTokenPreview,
  type InferenceTelemetryFrame,
  type TensorProbeSample
} from "../shared/inference-telemetry.ts"

describe("InferenceTelemetry Effect Schema contract (#14216)", () => {
  it("round-trips a local Psionic frame with tensorProbe: null and live_runtime_telemetry provenance", async () => {
    const frame: InferenceTelemetryFrame = {
      schemaVersion: INFERENCE_TELEMETRY_SCHEMA_VERSION,
      seq: 42,
      tsMs: 1_796_050_123_456,
      conversationId: "conv-local-1",
      providerId: "psionic",
      modelId: "inkling-2-mini",
      provenance: "live_runtime_telemetry",
      phase: "streaming",
      hardware: {
        archetype: "unified",
        deviceName: "Apple M5 Max",
        backend: "psionic-metal",
        weightsMb: 17_420,
        kvCacheMb: 1024,
        scratchMb: 256,
        totalMb: 131_072,
        headroomMb: 112_372
      },
      runtime: {
        promptTokens: 4096,
        cachedTokens: 3840,
        cacheHitRate: 0.9375,
        completionTokens: 180,
        reasoningTokens: 72,
        ctxLimit: 32_768,
        instantTokPerSec: 152.4,
        turnAvgTokPerSec: 146.8,
        lastItlMs: 6.56,
        prefillMs: 142,
        dsparkEnabled: true,
        dsparkActive: true,
        costUsd: 0,
        activeChannel: "text",
        lastTokenPreview: "const x = 1;"
      },
      pipeline: {
        harnessObsMaskTriggered: false,
        harnessCtxFraction: 0.125,
        activeTools: [
          { id: "call-1", name: "read", state: "done", elapsedMs: 14 },
          { id: "call-2", name: "bash", state: "running", elapsedMs: 210 }
        ],
        subagents: [],
        hybridOffload: {
          localOffloadCount: 3,
          cloudFallbackCount: 0,
          lastRoute: "local"
        },
        stageLatencyMs: {
          gpuStepMs: 6.56,
          sseParseMs: 0.4,
          sdkDispatchMs: 0.8,
          ipcHopMs: 0.3
        }
      },
      tensorProbe: null
    }

    const encoded = encodeInferenceTelemetryFrameSync(frame)
    const wireJson = JSON.parse(JSON.stringify(encoded)) as unknown
    const decodedSync = decodeInferenceTelemetryFrameSync(wireJson)
    expect(decodedSync).toEqual(frame)

    const decodedEffect = await Effect.runPromise(decodeInferenceTelemetryFrameEffect(wireJson))
    expect(decodedEffect).toEqual(frame)
    expect(decodedEffect.runtime.costUsd).toBe(0)
    expect(decodedEffect.tensorProbe).toBeNull()
    expect(decodedEffect.provenance).toBe("live_runtime_telemetry")
  })

  it("round-trips a local Psionic frame with populated TensorProbeSample and live_tensor_probe provenance", () => {
    const sample: TensorProbeSample = {
      stepPos: 4215,
      tokenId: 12844,
      tokenPiece: "function",
      loopCount: 3,
      slotCount: 48,
      activeSlot: 17,
      slotDeltaNorms: Array.from({ length: 48 }, (_, i) => Math.round((0.1 + i * 0.02) * 1000) / 1000),
      moeSample: {
        slot: 17,
        pass: 1,
        expertIds: [3, 14, 29, 44, 67, 88, 102, 121],
        expertWeights: [0.24, 0.18, 0.15, 0.12, 0.1, 0.09, 0.07, 0.05]
      },
      dsparkStep: {
        draftedIds: [12844, 220, 914, 11],
        acceptedCount: 3,
        draftMs: 2.1,
        verifyMs: 6.4
      },
      logitsTopK: {
        entropyBits: 1.42,
        candidates: [
          { tokenId: 12844, piece: "function", prob: 0.62, chosen: true },
          { tokenId: 9102, piece: "const", prob: 0.21, chosen: false },
          { tokenId: 4011, piece: "export", prob: 0.11, chosen: false }
        ]
      },
      kernelUs: {
        embedUs: 85,
        attnUs: 1920,
        moeRouterUs: 240,
        moeFfnUs: 2810,
        lmHeadUs: 460,
        dsparkUs: 610
      }
    }

    const encodedSample = encodeTensorProbeSampleSync(sample)
    expect(decodeTensorProbeSampleSync(encodedSample)).toEqual(sample)

    const frame = createIdleInferenceTelemetryFrame({
      seq: 99,
      tsMs: 1_796_050_200_000,
      conversationId: "conv-probe-1",
      providerId: "psionic",
      modelId: "inkling-2-mini",
      phase: "streaming",
      runtime: {
        activeChannel: "text",
        lastTokenPreview: sample.tokenPiece,
        dsparkEnabled: true,
        dsparkActive: true
      },
      tensorProbe: sample
    })

    expect(frame.provenance).toBe("live_tensor_probe")
    expect(frame.tensorProbe).toEqual(sample)
    const roundTripped = decodeInferenceTelemetryFrameSync(
      JSON.parse(JSON.stringify(encodeInferenceTelemetryFrameSync(frame)))
    )
    expect(roundTripped).toEqual(frame)
  })

  it("round-trips a Cloud Gemini 4 Neon frame with USD credits, subagents, and null tensorProbe", () => {
    const cloudFrame = createIdleInferenceTelemetryFrame({
      seq: 7,
      tsMs: 1_796_050_300_000,
      conversationId: "conv-cloud-1",
      providerId: "openagents",
      modelId: "google/gemini-4-neon",
      phase: "reasoning",
      runtime: {
        promptTokens: 28_400,
        cachedTokens: 24_000,
        cacheHitRate: 0.8451,
        completionTokens: 640,
        reasoningTokens: 410,
        ctxLimit: 1_000_000,
        instantTokPerSec: 94.5,
        turnAvgTokPerSec: 88.2,
        lastItlMs: 10.6,
        prefillMs: 420,
        costUsd: 0.0184,
        activeChannel: "thinking",
        lastTokenPreview: "Checking schema"
      },
      pipeline: {
        harnessObsMaskTriggered: true,
        harnessCtxFraction: 0.67,
        activeTools: [{ id: "t-1", name: "grep", state: "running", elapsedMs: 85 }],
        subagents: [
          { id: "sub-1", label: "Codebase Researcher", status: "running", toolCount: 4 },
          { id: "sub-2", label: "Test Verifier", status: "completed", toolCount: 2 }
        ],
        hybridOffload: {
          localOffloadCount: 2,
          cloudFallbackCount: 1,
          lastRoute: "cloud"
        }
      }
    })

    expect(cloudFrame.hardware.archetype).toBe("cloud")
    expect(cloudFrame.provenance).toBe("live_runtime_telemetry")
    expect(cloudFrame.tensorProbe).toBeNull()
    expect(cloudFrame.runtime.costUsd).toBe(0.0184)

    const decoded = decodeInferenceTelemetryFrameSync(
      JSON.parse(JSON.stringify(encodeInferenceTelemetryFrameSync(cloudFrame)))
    )
    expect(decoded).toEqual(cloudFrame)
  })

  it("rejects invalid schema versions, phases, provenances, and malformed tensor probes", () => {
    const valid = createIdleInferenceTelemetryFrame({ seq: 1, tsMs: 1000 })

    expect(Option.isSome(decodeInferenceTelemetryFrameOption(valid))).toBe(true)
    expect(
      Option.isNone(decodeInferenceTelemetryFrameOption({ ...valid, schemaVersion: 2 }))
    ).toBe(true)
    expect(
      Option.isNone(decodeInferenceTelemetryFrameOption({ ...valid, provenance: "fabricated" }))
    ).toBe(true)
    expect(
      Option.isNone(decodeInferenceTelemetryFrameOption({ ...valid, phase: "hallucinating" }))
    ).toBe(true)
    expect(
      Option.isNone(decodeTensorProbeSampleOption({ stepPos: "bad" }))
    ).toBe(true)

    expect(TELEMETRY_PROVENANCES).toEqual([
      "live_tensor_probe",
      "live_runtime_telemetry",
      "architectural_schematic"
    ])
    expect(INFERENCE_PHASES).toContain("prefill")
    expect(INFERENCE_PHASES).toContain("tool_call")
    expect(INFERENCE_PHASES).toContain("tool_exec")
  })

  it("bounds token previews strictly to <= 16 chars and escapes control whitespace", () => {
    const preview = truncateTokenPreview("hello\nworld\tthis is very long")
    expect(preview.length).toBeLessThanOrEqual(MAX_TOKEN_PREVIEW_CHARS)
    expect(preview).toBe("hello\\nworld\\tth")
    expect(truncateTokenPreview("")).toBe("")

    const frame = createIdleInferenceTelemetryFrame({
      runtime: { lastTokenPreview: "0123456789abcdef_overflow" }
    })
    expect(frame.runtime.lastTokenPreview).toBe("0123456789abcdef")
    expect(frame.runtime.lastTokenPreview.length).toBe(16)
  })

  it("sanitizes secrets, auth headers, URLs, paths, and raw conversation IDs in .oa-trace.json (#14220)", () => {
    const dirtyFrame = createIdleInferenceTelemetryFrame({
      seq: 11,
      tsMs: 1_796_050_200_000,
      conversationId: "secret-user-conv-with-sk-secret999999",
      providerId: "psionic",
      modelId: "psionic/inkling-2-mini https://user:pass@evil.example/v1?token=1",
      provenance: "live_tensor_probe",
      phase: "tool_call",
      hardware: {
        archetype: "unified",
        deviceName: "Apple M5 Max /Users/alice/private/keys.pem",
        backend: "psionic-metal Authorization: Bearer tok_super_secret",
        weightsMb: 17_420,
        kvCacheMb: 1024,
        scratchMb: 256,
        totalMb: 131_072,
        headroomMb: 112_372
      },
      runtime: {
        promptTokens: 2048,
        cachedTokens: 1536,
        cacheHitRate: 0.75,
        completionTokens: 42,
        reasoningTokens: 10,
        ctxLimit: 32_768,
        instantTokPerSec: 148.5,
        turnAvgTokPerSec: 144.0,
        lastItlMs: 6.7,
        prefillMs: 92,
        dsparkEnabled: true,
        dsparkActive: true,
        costUsd: 0,
        activeChannel: "tool_json",
        lastTokenPreview: "sk-secret123456"
      },
      pipeline: {
        harnessObsMaskTriggered: false,
        harnessCtxFraction: 0.25,
        activeTools: [
          {
            id: "call-ghp_abcdef1234567890",
            name: "read /Users/alice/.ssh/id_rsa ghp_abcdef1234567890",
            state: "running",
            elapsedMs: 14
          }
        ],
        subagents: [
          {
            id: "sub-AIzaSySecret1234567890",
            label: "x-api-key: secret-val AIzaSySecret1234567890 C:\\Users\\alice\\env",
            status: "running",
            toolCount: 2
          }
        ]
      },
      tensorProbe: {
        stepPos: 2090,
        tokenId: 42,
        tokenPiece: "Bearer tok123",
        loopCount: 3,
        slotCount: 48,
        activeSlot: 12,
        slotDeltaNorms: [0.4, 0.7, 1.0],
        moeSample: {
          slot: 12,
          pass: 1,
          expertIds: [1, 2, 3, 4, 5, 6, 7, 8],
          expertWeights: [0.2, 0.15, 0.15, 0.1, 0.1, 0.1, 0.1, 0.1]
        },
        dsparkStep: {
          draftedIds: [1, 2, 3, 4],
          acceptedCount: 2,
          draftMs: 1.5,
          verifyMs: 3.4
        },
        logitsTopK: {
          entropyBits: 1.12,
          candidates: [
            { tokenId: 42, piece: "sk-live-abc12345", prob: 0.65, chosen: true },
            { tokenId: 43, piece: "const x = 1; // very long prompt text that must truncate", prob: 0.35, chosen: false }
          ]
        },
        kernelUs: {
          embedUs: 80,
          attnUs: 1200,
          moeRouterUs: 180,
          moeFfnUs: 2200,
          lmHeadUs: 440,
          dsparkUs: 320
        }
      }
    })

    const sanitizedFrame = sanitizeInferenceTelemetryFrame(dirtyFrame)
    // Input frame must not be mutated
    expect(dirtyFrame.conversationId).toBe("secret-user-conv-with-sk-secret999999")
    expect(sanitizedFrame.conversationId).toMatch(/^conv-[0-9a-f]{8}$/)
    expect(sanitizedFrame.runtime.lastTokenPreview).toBe("")
    expect(sanitizedFrame.tensorProbe?.tokenPiece).toBe("")
    expect(sanitizedFrame.tensorProbe?.logitsTopK?.candidates[0]?.piece).toBe("")
    expect(
      (sanitizedFrame.tensorProbe?.logitsTopK?.candidates[1]?.piece.length ?? 0) <=
        MAX_TOKEN_PREVIEW_CHARS
    ).toBe(true)

    const trace = buildSanitizedInferenceTrace({
      frames: [dirtyFrame],
      appVersion: "1.2.3",
      modelId: dirtyFrame.modelId,
      exportedAtIso: "2026-12-01T06:00:00.000Z"
    })
    expect(trace.schemaVersion).toBe(INFERENCE_TRACE_SCHEMA_VERSION)
    const encoded = encodeInferenceTraceCaptureSync(trace)
    const serialized = JSON.stringify(encoded)

    // None of the sensitive patterns or raw paths/keys may survive anywhere in serialized JSON
    for (const forbidden of [
      "sk-secret",
      "sk-live",
      "Bearer",
      "tok_super_secret",
      "tok123",
      "ghp_",
      "AIza",
      "x-api-key",
      "Authorization",
      "evil.example",
      "/Users/alice",
      "C:\\\\Users\\\\alice",
      "secret-user-conv",
      "very long prompt text"
    ]) {
      expect(serialized).not.toContain(forbidden)
    }

    // Schema round-trip & invalid schemaVersion rejection
    const decoded = decodeInferenceTraceCaptureSync(JSON.parse(serialized))
    expect(decoded).toEqual(trace)
    expect(
      Option.isNone(decodeInferenceTraceCaptureOption({ ...decoded, schemaVersion: 2 }))
    ).toBe(true)
  })

  it("enforces <= 2 MB trace bound by trimming oldest frames from the front while preserving newest frames (#14220)", () => {
    const richFrames: Array<InferenceTelemetryFrame> = []
    const norms = Array.from({ length: 48 }, (_, i) => Number((0.1 + i * 0.02).toFixed(4)))
    for (let seq = 1; seq <= 2800; seq += 1) {
      richFrames.push(
        createIdleInferenceTelemetryFrame({
          seq,
          tsMs: 1_796_050_000_000 + seq * 33,
          providerId: "psionic",
          modelId: "psionic/inkling-2-mini",
          provenance: "live_tensor_probe",
          phase: "streaming",
          runtime: { instantTokPerSec: 150, completionTokens: seq, lastTokenPreview: "tok" },
          tensorProbe: {
            stepPos: 4096 + seq,
            tokenId: seq,
            tokenPiece: "tok",
            loopCount: 3,
            slotCount: 48,
            activeSlot: seq % 48,
            slotDeltaNorms: norms,
            moeSample: {
              slot: seq % 48,
              pass: 2,
              expertIds: [1, 8, 17, 29, 44, 67, 89, 112],
              expertWeights: [0.22, 0.18, 0.14, 0.12, 0.11, 0.09, 0.08, 0.06]
            },
            dsparkStep: {
              draftedIds: [10, 20, 30, 40, 50, 60],
              acceptedCount: 4,
              draftMs: 1.5,
              verifyMs: 3.8
            },
            logitsTopK: {
              entropyBits: 1.05,
              candidates: [
                { tokenId: 1, piece: "const", prob: 0.5, chosen: true },
                { tokenId: 2, piece: "let", prob: 0.2, chosen: false },
                { tokenId: 3, piece: "return", prob: 0.15, chosen: false },
                { tokenId: 4, piece: "export", prob: 0.15, chosen: false }
              ]
            },
            kernelUs: {
              embedUs: 90,
              attnUs: 1300,
              moeRouterUs: 210,
              moeFfnUs: 2400,
              lmHeadUs: 540,
              dsparkUs: 410
            }
          }
        })
      )
    }

    // Raw 2,800 rich tensor frames exceed 2 MB
    expect(Buffer.byteLength(JSON.stringify(richFrames), "utf8")).toBeGreaterThan(
      INFERENCE_TRACE_MAX_BYTES
    )

    const result = serializeSanitizedInferenceTrace({
      frames: richFrames,
      appVersion: "1.0.0"
    })
    expect(result.bytes).toBeLessThanOrEqual(INFERENCE_TRACE_MAX_BYTES)
    expect(Buffer.byteLength(result.json, "utf8")).toBe(result.bytes)
    expect(result.trimmedCount).toBeGreaterThan(0)
    expect(result.capture.frames.length).toBe(richFrames.length - result.trimmedCount)
    // Oldest frames dropped from front; most recent frame preserved at tail
    expect(result.capture.frames[result.capture.frames.length - 1]?.seq).toBe(2800)
    expect(result.capture.frames[0]?.seq).toBe(result.trimmedCount + 1)

    const decoded = decodeInferenceTraceCaptureSync(JSON.parse(result.json))
    expect(decoded.frames.length).toBe(result.capture.frames.length)
  })
})
