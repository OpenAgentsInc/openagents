// Firm reason: 6 (Desktop Vitest suite for Qwen4TelemetryHub strict model gating, live SSE math projection, and Qwen4 viz IDE IPC).
import { describe, expect, it } from "vitest"
import type { Qwen4InferenceTelemetryFrame } from "@openagentsinc/shared/qwen4-inference-telemetry.ts"
import { handleQwen4VizIdeInvoke } from "../ipc/qwen4VizIpc.ts"
import type { IdeInvokeContext } from "../ipc/ipcTypes.ts"
import { createDesktopStore } from "../storage.ts"
import { PSIONIC_MODEL_CATALOG, type PsionicLocalModelManager } from "./index.ts"
import type { Qwen4LocalSupervisor } from "./qwen4-local.ts"
import { Qwen4TelemetryHub } from "./qwen4-telemetry-hub.ts"

function makeStubHubHarness(initialModel = "google/gemini-4-neon") {
  let selectedModel = initialModel
  const pushedFrames: Array<Qwen4InferenceTelemetryFrame> = []
  let popoutClosedCount = 0

  const psionicStub = {
    getLastHardwareReport: () => ({
      ok: true,
      platform: "darwin",
      arch: "arm64",
      binaryPath: "/tmp/psionic-qwen4-serve",
      backend: "metal" as const,
      deviceName: "Apple M4 Max",
      unifiedMemory: true,
      systemRamMB: 65_536,
      systemRamGB: 64,
      workingSetMB: 49_152,
      appleFamily: 9,
      gpuVramTotalMB: 0,
      gpuVramTotalGB: 0,
      gpuVramFreeMB: 0,
      smMajor: 0,
      smMinor: 0,
      hasNvrtc: false,
      hasPtx: false,
      recommendedCtx: 262_144,
      freeDiskBytes: 200 * 1024 ** 3,
      probeError: null
    }),
    getCatalog: () => PSIONIC_MODEL_CATALOG
  } as unknown as PsionicLocalModelManager

  const qwen4LocalStub = {
    getServerSnapshot: () => ({
      state: "ready" as const,
      port: 8093,
      baseUrl: "http://127.0.0.1:8093/v1",
      engine: "psionic-qwen4-metal",
      ctx: 262_144,
      modelFile: "Qwen4-35B-A3B-Q4_K_M-00001-of-00002.gguf",
      mtpActive: true,
      visionReady: true,
      error: null
    }),
    resolvePaths: () => ({
      supported: true,
      backend: "metal" as const,
      binaryPath: "/tmp/psionic-qwen4-serve",
      kernelsPath: "/tmp/qwen4-kernels.metal",
      modelDir: "/tmp/qwen4",
      modelPath: "/tmp/qwen4/Qwen4-35B-A3B-Q4_K_M-00001-of-00002.gguf",
      variantId: "qwen4-35b-a3b-q4km",
      installed: true,
      mtpPresent: true,
      mtpPath: "/tmp/qwen4/mtp.gguf",
      mmprojPresent: true,
      mmprojPath: "/tmp/qwen4/mmproj.gguf"
    }),
    isMtpActive: () => true,
    isVisionReady: () => true,
    getEffectiveContextTokens: () => 262_144
  } as unknown as Qwen4LocalSupervisor

  const hub = new Qwen4TelemetryHub({
    getSelectedModel: () => selectedModel,
    psionic: psionicStub,
    qwen4Local: qwen4LocalStub,
    pushFrame: (frame) => pushedFrames.push(frame),
    onNonQwen4ModelSelected: () => {
      popoutClosedCount += 1
    }
  })

  return {
    hub,
    pushedFrames,
    getPopoutClosedCount: () => popoutClosedCount,
    setSelectedModel: (next: string) => {
      selectedModel = next
      hub.notifySelectedModelChanged(next)
    }
  }
}

describe("Qwen4TelemetryHub & Qwen4 3D HUD Desktop IPC", () => {
  it("never activates or emits telemetry frames for Inkling, Ergo, Claude, GPT, or Gemini", () => {
    const h = makeStubHubHarness("google/gemini-4-neon")
    expect(h.hub.isQwen4Active()).toBe(false)
    expect(h.hub.setSubscribed(true)).toBeNull()

    for (const modelId of [
      "psionic/inkling-2-mini",
      "psionic/ergo-1.1t",
      "psionic/ergo-e32-maya-s",
      "anthropic/claude-sonnet-4-5",
      "openai/gpt-5",
      "google/gemini-4-carbon"
    ]) {
      h.setSelectedModel(modelId)
      h.hub.recordEngineEvent({
        kind: "turn_started",
        sessionId: "sess_non_qwen",
        autonomous: false,
        conversationId: "conv_1"
      })
      h.hub.recordStreamProgress({
        modelId,
        sessionId: "sess_non_qwen",
        isReasoning: true,
        isToolCall: false,
        completionTokens: 20,
        reasoningTokens: 20,
        ttftMs: 90,
        instantTokPerSec: 45,
        latestPiece: "thinking",
        atMs: Date.now()
      })
    }

    expect(h.pushedFrames.length).toBe(0)
    expect(h.hub.getLatestFrame()).toBeNull()
  })

  it("streams real-time Qwen4 prefill, <think> reasoning, tool calls, MTP avgAccept/draftK, PLE KB, and auto-closes popout on model switch away", () => {
    const h = makeStubHubHarness("psionic/qwen4-35b-a3b")
    expect(h.hub.isQwen4Active()).toBe(true)

    const initial = h.hub.setSubscribed(true)
    expect(initial).not.toBeNull()
    expect(initial?.hardware.pleGpuVramMb).toBe(0)
    expect(initial?.metrics.costUsd).toBe(0)

    h.hub.recordEngineEvent({
      kind: "turn_started",
      sessionId: "sess_qwen4",
      autonomous: false,
      conversationId: "conv_q4"
    })
    expect(h.pushedFrames.at(-1)?.phase).toBe("prefill")

    h.hub.recordStreamProgress({
      modelId: "psionic/qwen4-35b-a3b",
      sessionId: "sess_qwen4",
      isReasoning: true,
      isToolCall: false,
      completionTokens: 48,
      reasoningTokens: 48,
      ttftMs: 118,
      instantTokPerSec: 74.2,
      latestPiece: "Let us derive S_t",
      atMs: Date.now()
    })
    expect(h.hub.getLatestFrame()?.phase).toBe("reasoning")
    expect(h.hub.getLatestFrame()?.activeChannel).toBe("thinking")

    h.hub.recordTurnTelemetry({
      decodeTokPerSec: 81.6,
      promptTokens: 4096,
      cachedTokens: 3072,
      cacheHitRate: 0.75,
      completionTokens: 256,
      reasoningTokens: 96,
      prefillMs: 118,
      decodeMs: 3137,
      elapsedMs: 3255,
      dsparkActive: true,
      costUsd: 0,
      atMs: Date.now(),
      modelId: "psionic/qwen4-35b-a3b",
      sessionId: "sess_qwen4",
      avgAccept: 1.85,
      draftK: 3,
      visionTokens: 256
    })

    const finalBeforeEnd = h.hub.getLatestFrame()!
    expect(finalBeforeEnd.metrics.decodeTokPerSec).toBe(81.6)
    expect(finalBeforeEnd.metrics.cachedTokens).toBe(3072)
    expect(finalBeforeEnd.metrics.draftK).toBe(3)
    expect(finalBeforeEnd.metrics.avgAccept).toBe(1.85)
    expect(finalBeforeEnd.metrics.speculativeSpeedup).toBe(2.85)
    expect(finalBeforeEnd.metrics.visionTokens).toBe(256)
    expect(finalBeforeEnd.metrics.pleStreamedKb).toBe((4096 + 256) * 8)

    h.hub.recordEngineEvent({
      kind: "ended",
      ending: "finished",
      text: "Done."
    })

    const prevCloseCount = h.getPopoutClosedCount()
    h.setSelectedModel("psionic/inkling-2-mini")
    expect(h.hub.isQwen4Active()).toBe(false)
    expect(h.getPopoutClosedCount()).toBeGreaterThan(prevCloseCount)
  })

  it("handles qwen4Inference* IDE RPCs and refuses popout when non-Qwen4 model is selected", async () => {
    const store = createDesktopStore(":memory:")
    const h = makeStubHubHarness("google/gemini-4-neon")
    const ideEvents: Array<Record<string, unknown>> = []
    let popoutOpen = false

    const fakeRuntime = {
      store,
      prefs: store.getPrefs(),
      qwen4TelemetryHub: h.hub,
      qwen4Popout: {
        isOpen: () => popoutOpen,
        setPoppedOut: (want: boolean) => {
          if (!want || !h.hub.isQwen4Active()) {
            popoutOpen = false
            return false
          }
          popoutOpen = true
          return true
        },
        closeIfOpen: () => {
          popoutOpen = false
        }
      },
      windowBus: {
        pushIdeEventToWeb: (ev: Record<string, unknown>) => ideEvents.push(ev)
      }
    }

    const ctx = {
      ensureRuntime: () => fakeRuntime
    } as unknown as IdeInvokeContext

    // Refuses popout while Gemini is selected
    const denied = await handleQwen4VizIdeInvoke(ctx, "qwen4InferenceSetPopout", {
      poppedOut: true
    })
    expect(denied["poppedOut"]).toBe(false)

    // Switch to Qwen4 -> allows popout & persists viewer prefs
    h.setSelectedModel("psionic/qwen4-35b-a3b")
    const allowed = await handleQwen4VizIdeInvoke(ctx, "qwen4InferenceSetPopout", {
      poppedOut: true
    })
    expect(allowed["poppedOut"]).toBe(true)

    const prefsRes = await handleQwen4VizIdeInvoke(ctx, "qwen4InferenceSetPrefs", {
      accentMode: "monochrome",
      defaultFocus: "moe_256",
      widthPx: 620
    })
    expect(prefsRes["qwen4Viewer"]).toEqual({
      accentMode: "monochrome",
      defaultFocus: "moe_256",
      widthPx: 620
    })
    expect(ideEvents.some((e) => e["kind"] === "qwen4_inference_prefs")).toBe(true)
    store.close()
  })
})
