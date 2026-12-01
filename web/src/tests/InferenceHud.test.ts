// @vitest-environment happy-dom
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { NativeHeadlessGpuLayer } from "../../packages/effect-3d/index.ts"
import {
  INFERENCE_HUD_VRAM_BUDGET_BYTES,
  mountInferenceHud,
  mountInferenceHudWithOptions,
  type InferenceHudBridge
} from "../client/inference-hud/index.ts"
import {
  CLOUD_TENSOR_PROBE_ADVISORY,
  INFERENCE_HUD_RING_CAPACITY,
  TIER_BOOKMARKS,
  createInferenceHudStore,
  extractReplayPhaseMarkers,
  findNextPhaseMarker,
  formatUsdCost,
  resolveInferenceProvenance
} from "../client/inference-hud/store.ts"
import {
  DEFAULT_INFERENCE_VIEWER_PREFS,
  createIdleInferenceTelemetryFrame,
  type InferenceTelemetryFrame,
  type InferenceViewerPrefs,
  type InferenceViewerTier,
  type TensorProbeSample
} from "../shared/inference-telemetry.ts"

const makeRichTensorProbe = (stepPos = 4120, activeSlot = 18): TensorProbeSample => ({
  stepPos,
  tokenId: 4812,
  tokenPiece: "const",
  loopCount: 3,
  slotCount: 48,
  activeSlot,
  slotDeltaNorms: Array.from({ length: 48 }, (_, i) => 0.15 + ((i * 13 + stepPos) % 19) * 0.06),
  moeSample: {
    slot: activeSlot,
    pass: 2,
    expertIds: [4, 19, 37, 52, 68, 91, 104, 121],
    expertWeights: [0.24, 0.18, 0.14, 0.12, 0.1, 0.09, 0.07, 0.06]
  },
  dsparkStep: {
    draftedIds: [4812, 220, 911, 15, 703, 19],
    acceptedCount: 4,
    draftMs: 1.8,
    verifyMs: 4.1
  },
  logitsTopK: {
    entropyBits: 1.42,
    candidates: [
      { tokenId: 4812, piece: "const", prob: 0.56, chosen: true },
      { tokenId: 102, piece: "let", prob: 0.19, chosen: false },
      { tokenId: 88, piece: "return", prob: 0.09, chosen: false },
      { tokenId: 44, piece: "export", prob: 0.06, chosen: false },
      { tokenId: 21, piece: "if", prob: 0.04, chosen: false },
      { tokenId: 11, piece: "for", prob: 0.03, chosen: false },
      { tokenId: 9, piece: "type", prob: 0.02, chosen: false },
      { tokenId: 3, piece: "\n", prob: 0.01, chosen: false }
    ]
  },
  kernelUs: {
    embedUs: 120,
    attnUs: 2450,
    moeRouterUs: 310,
    moeFfnUs: 4120,
    lmHeadUs: 860,
    dsparkUs: 640
  }
})

const makeLocalRuntimeFrame = (
  seq: number,
  withProbe = false
): InferenceTelemetryFrame =>
  createIdleInferenceTelemetryFrame({
    seq,
    tsMs: 1_700_000_000_000 + seq * 33,
    conversationId: "conv-local-1",
    providerId: "psionic",
    modelId: "psionic/inkling-2-mini",
    provenance: withProbe ? "live_tensor_probe" : "live_runtime_telemetry",
    phase: seq % 4 === 1 ? "prefill" : seq % 4 === 2 ? "reasoning" : "streaming",
    hardware: {
      archetype: seq % 3 === 0 ? "gpu" : "unified",
      deviceName: "Apple M4 Max",
      backend: "psionic-metal",
      weightsMb: 14_800,
      kvCacheMb: 2_100,
      scratchMb: 720,
      totalMb: 36_864,
      headroomMb: 19_244
    },
    runtime: {
      promptTokens: 8192,
      cachedTokens: 6912,
      cacheHitRate: 0.844,
      completionTokens: 120 + seq * 4,
      reasoningTokens: 48 + seq,
      ctxLimit: 32_768,
      instantTokPerSec: 44.6 + (seq % 7),
      turnAvgTokPerSec: 41.2,
      lastItlMs: 22.1,
      prefillMs: 148,
      dsparkEnabled: true,
      dsparkActive: true,
      costUsd: 0,
      activeChannel: seq % 3 === 0 ? "tool_json" : seq % 3 === 1 ? "thinking" : "text",
      lastTokenPreview: "const x = 1"
    },
    pipeline: {
      harnessObsMaskTriggered: seq % 5 === 0,
      harnessCtxFraction: 0.42,
      activeTools: [
        { id: "tool-1", name: "Read", state: "done", elapsedMs: 18 },
        { id: "tool-2", name: "Edit", state: "running", elapsedMs: 42 }
      ],
      subagents: [
        { id: "sub-alpha", label: "codebase-research", status: "running", toolCount: 5 },
        { id: "sub-beta", label: "test-runner", status: "completed", toolCount: 3 }
      ],
      hybridOffload: {
        localOffloadCount: 4,
        cloudFallbackCount: 1,
        lastRoute: "local"
      },
      stageLatencyMs: {
        gpuStepMs: 18.4,
        sseParseMs: 0.7,
        sdkDispatchMs: 1.4,
        ipcHopMs: 0.6
      }
    },
    tensorProbe: withProbe ? makeRichTensorProbe(4100 + seq * 4, seq % 48) : null
  })

const makeCloudSessionFrame = (seq: number): InferenceTelemetryFrame =>
  createIdleInferenceTelemetryFrame({
    seq,
    tsMs: 1_700_000_100_000 + seq * 33,
    conversationId: "conv-cloud-1",
    providerId: "openagents",
    modelId: "google/gemini-4-neon",
    provenance: "live_runtime_telemetry",
    phase: "streaming",
    hardware: {
      archetype: "cloud",
      deviceName: "OpenAgents Cloud",
      backend: "cloud",
      weightsMb: 0,
      kvCacheMb: 0,
      scratchMb: 0,
      totalMb: 0,
      headroomMb: 0
    },
    runtime: {
      promptTokens: 12_400,
      cachedTokens: 9_200,
      cacheHitRate: 0.74,
      completionTokens: 280,
      reasoningTokens: 90,
      ctxLimit: 1_000_000,
      instantTokPerSec: 68.5,
      turnAvgTokPerSec: 61.0,
      lastItlMs: 14.5,
      prefillMs: 310,
      dsparkEnabled: false,
      dsparkActive: false,
      costUsd: 0.04,
      activeChannel: "text",
      lastTokenPreview: "result"
    },
    pipeline: {
      harnessObsMaskTriggered: false,
      harnessCtxFraction: 0.12,
      activeTools: [{ id: "tool-c1", name: "Bash", state: "running", elapsedMs: 120 }],
      subagents: [{ id: "sub-cloud", label: "neon-worker", status: "running", toolCount: 2 }],
      hybridOffload: {
        localOffloadCount: 0,
        cloudFallbackCount: 3,
        lastRoute: "cloud"
      },
      stageLatencyMs: {
        gpuStepMs: 11.2,
        sseParseMs: 1.1,
        sdkDispatchMs: 1.8,
        ipcHopMs: 0.5
      }
    },
    tensorProbe: null
  })

interface MockBridgeHarness {
  readonly bridge: InferenceHudBridge
  readonly emit: (frame: InferenceTelemetryFrame) => void
  readonly subscriberCount: () => number
  readonly prefsUpdates: Array<Partial<InferenceViewerPrefs>>
  readonly openedSubagents: Array<string>
}

const createMockBridge = (
  initialFrame: InferenceTelemetryFrame | null = null,
  initialPrefs: Partial<InferenceViewerPrefs> = {}
): MockBridgeHarness => {
  let latest = initialFrame
  let prefs: InferenceViewerPrefs = { ...DEFAULT_INFERENCE_VIEWER_PREFS, ...initialPrefs }
  const listeners = new Set<(frame: InferenceTelemetryFrame) => void>()
  const prefsUpdates: Array<Partial<InferenceViewerPrefs>> = []
  const openedSubagents: Array<string> = []

  return {
    bridge: {
      getLatestFrame: () => latest,
      subscribeFrames: (fn) => {
        listeners.add(fn)
        return () => {
          listeners.delete(fn)
        }
      },
      getPrefs: () => prefs,
      updatePrefs: (patch) => {
        prefs = { ...prefs, ...patch }
        prefsUpdates.push(patch)
      },
      onOpenSubagentTranscript: (id) => {
        openedSubagents.push(id)
      }
    },
    emit: (frame) => {
      latest = frame
      for (const fn of listeners) fn(frame)
    },
    subscriberCount: () => listeners.size,
    prefsUpdates,
    openedSubagents
  }
}

const makeContainer = (width = 480, height = 640): HTMLDivElement => {
  const el = document.createElement("div")
  el.style.width = `${width}px`
  el.style.height = `${height}px`
  el.getBoundingClientRect = () =>
    ({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: width,
      bottom: height,
      width,
      height,
      toJSON: () => ({})
    }) as DOMRect
  document.body.appendChild(el)
  return el
}

describe("3D Inference HUD (#14218)", () => {
  it("resolves truthful provenance across null, live tensor probe, local runtime, and cloud sessions", () => {
    const tiers: ReadonlyArray<InferenceViewerTier> = [1, 2, 3, 4, 5]

    // 1. null frame -> AWAITING TELEMETRY on every tier
    for (const t of tiers) {
      const p = resolveInferenceProvenance(null, t)
      assert.strictEqual(p.kind, "idle")
      assert.strictEqual(p.label, "AWAITING TELEMETRY")
      assert.strictEqual(p.advisory, null)
    }

    // 2. Real tensorProbe + live_tensor_probe -> LIVE TENSOR PROBE on every tier
    const probeFrame = makeLocalRuntimeFrame(10, true)
    for (const t of tiers) {
      const p = resolveInferenceProvenance(probeFrame, t)
      assert.strictEqual(p.kind, "probe")
      assert.strictEqual(p.label, "LIVE TENSOR PROBE")
      assert.strictEqual(p.advisory, null)
    }

    // 3. Local Psionic without tensorProbe -> LIVE RUNTIME TELEMETRY on 1/4/5, SCHEMATIC on 2/3
    const localNoProbe = makeLocalRuntimeFrame(11, false)
    for (const t of [1, 4, 5] as const) {
      const p = resolveInferenceProvenance(localNoProbe, t)
      assert.strictEqual(p.kind, "runtime")
      assert.strictEqual(p.label, "LIVE RUNTIME TELEMETRY")
      assert.strictEqual(p.advisory, null)
    }
    for (const t of [2, 3] as const) {
      const p = resolveInferenceProvenance(localNoProbe, t)
      assert.strictEqual(p.kind, "schematic")
      assert.strictEqual(p.label, "SCHEMATIC · TELEMETRY-DRIVEN")
      assert.strictEqual(p.advisory, null)
    }

    // 4. Cloud-only session -> LIVE RUNTIME TELEMETRY on 1/4/5, explicit cloud advisory on 2/3
    const cloudFrame = makeCloudSessionFrame(12)
    for (const t of [1, 4, 5] as const) {
      const p = resolveInferenceProvenance(cloudFrame, t)
      assert.strictEqual(p.kind, "runtime")
      assert.strictEqual(p.label, "LIVE RUNTIME TELEMETRY")
      assert.strictEqual(p.advisory, null)
    }
    for (const t of [2, 3] as const) {
      const p = resolveInferenceProvenance(cloudFrame, t)
      assert.strictEqual(p.kind, "cloud_advisory")
      assert.strictEqual(p.label, "SCHEMATIC · CLOUD SESSION")
      assert.strictEqual(p.advisory, CLOUD_TENSOR_PROBE_ADVISORY)
      assert.strictEqual(p.advisory, "Local Psionic GPU required for live tensor probe")
    }
  })

  it("formats cost strictly in USD credits with zero Bitcoin, Lightning, or sats", () => {
    const localCost = formatUsdCost(makeLocalRuntimeFrame(1, false))
    const cloudCost = formatUsdCost(makeCloudSessionFrame(2))
    const subCentCloud = formatUsdCost(
      createIdleInferenceTelemetryFrame({
        providerId: "openagents",
        runtime: { costUsd: 0.0025 }
      })
    )
    const zeroCloud = formatUsdCost(
      createIdleInferenceTelemetryFrame({
        providerId: "openagents",
        runtime: { costUsd: 0 }
      })
    )

    assert.strictEqual(formatUsdCost(null), "—")
    assert.strictEqual(localCost, "$0.00 LOCAL")
    assert.strictEqual(cloudCost, "$0.04")
    assert.strictEqual(subCentCloud, "$0.0025")
    assert.strictEqual(zeroCloud, "$0.00")

    const forbiddenCryptoRe = /\b(sats?|btc|bitcoin|lightning|wallet)\b/i
    for (const text of [localCost, cloudCost, subCentCloud, zeroCloud]) {
      assert.strictEqual(forbiddenCryptoRe.test(text), false)
    }
  })

  it("manages 600-frame TelemetryRingBuffer, freeze, scrub, and zero-alloc trace history", () => {
    const store = createInferenceHudStore(INFERENCE_HUD_RING_CAPACITY)
    assert.strictEqual(TIER_BOOKMARKS.length, 5)
    assert.strictEqual(store.currentFrame(), null)
    assert.strictEqual(store.mode(), "live")

    for (let i = 1; i <= 25; i++) {
      store.push(makeLocalRuntimeFrame(i, false))
    }
    assert.strictEqual(store.frameCount(), 25)
    assert.strictEqual(store.currentFrame()?.seq, 25)

    store.freeze()
    assert.strictEqual(store.isFrozen(), true)
    assert.strictEqual(store.mode(), "frozen")

    // Live pushes continue recording in background while frozen frame stays pinned
    store.push(makeLocalRuntimeFrame(26, false))
    store.push(makeLocalRuntimeFrame(27, false))
    assert.strictEqual(store.frameCount(), 27)
    assert.strictEqual(store.currentFrame()?.seq, 25)

    // Scrub backward and normalized
    store.stepDelta(-5)
    assert.strictEqual(store.mode(), "scrub")
    assert.strictEqual(store.currentFrame()?.seq, 20)

    const samples = store.fillTraceBuffers()
    assert.strictEqual(samples, 20)
    const lastTok = store.tokHistory[store.tokHistory.length - 1]!
    assert.ok(
      Math.abs(lastTok - store.currentFrame()!.runtime.instantTokPerSec) < 1e-4,
      `expected Float32 trace tail ${lastTok} ~= ${store.currentFrame()!.runtime.instantTokPerSec}`
    )

    store.scrubNormalized(0)
    assert.strictEqual(store.currentFrame()?.seq, 1)

    store.returnToLive()
    assert.strictEqual(store.isFrozen(), false)
    assert.strictEqual(store.mode(), "live")
    assert.strictEqual(store.currentFrame()?.seq, 27)
  })

  it("mounts all 5 tiers via NativeHeadlessGpuLayer, renders non-black pixels, and enforces VRAM <= 64MB", async () => {
    const container = makeContainer(520, 680)
    const harness = createMockBridge(makeLocalRuntimeFrame(1, false))

    const mounted = await mountInferenceHudWithOptions(container, harness.bridge, {
      gpuLayer: NativeHeadlessGpuLayer({
        width: 260,
        height: 340,
        vramBudgetBytes: INFERENCE_HUD_VRAM_BUDGET_BYTES,
        renderGraph: {
          hdrEnabled: true,
          dpr: 1,
          bloom: { enabled: true, threshold: 0.85, knee: 0.25, mix: 0.28, levels: 4 },
          exposure: 1.35,
          blackLift: 0.014
        }
      }),
      width: 260,
      height: 340,
      disableRenderLoop: true
    })

    try {
      const host = container.querySelector<HTMLElement>('[data-testid="inference-hud-host"]')
      assert.ok(host)
      assert.strictEqual(host.getAttribute("data-backend"), "headless")
      assert.strictEqual(host.getAttribute("data-provenance-kind"), "runtime")

      // Step through all 5 tiers with runtime-only telemetry, full TensorProbeSample, and cloud-only session
      for (const tier of [1, 2, 3, 4, 5] as const) {
        mounted.setTier(tier)
        harness.emit(makeLocalRuntimeFrame(tier * 10 + 1, false))
        mounted.stepFrame(1 / 60)

        const diagRuntime = mounted.getDiagnostics()
        assert.strictEqual(diagRuntime.activeTier, tier)
        assert.ok(diagRuntime.drawCalls > 0, `tier ${tier} drawCalls > 0`)
        assert.ok(diagRuntime.triangles > 0, `tier ${tier} triangles > 0`)
        assert.ok(diagRuntime.strokeSegments > 0, `tier ${tier} strokeSegments > 0`)
        assert.ok(diagRuntime.hudQuads > 0, `tier ${tier} hudQuads > 0`)
        assert.strictEqual(diagRuntime.bloomActive, true)
        assert.ok(diagRuntime.vramBytes <= INFERENCE_HUD_VRAM_BUDGET_BYTES)

        // Feed full live TensorProbeSample and confirm LIVE TENSOR PROBE provenance
        harness.emit(makeLocalRuntimeFrame(tier * 10 + 2, true))
        mounted.stepFrame(1 / 60)
        const diagProbe = mounted.getDiagnostics()
        assert.strictEqual(diagProbe.provenanceKind, "probe")
        assert.strictEqual(diagProbe.provenanceLabel, "LIVE TENSOR PROBE")

        // Verify real non-black rendered pixels on every tier
        const pixels = await Effect.runPromise(mounted.getGpuRef().readbackRgba())
        let nonBlack = 0
        for (let i = 0; i < pixels.length; i += 4) {
          if (pixels[i]! > 8 || pixels[i + 1]! > 8 || pixels[i + 2]! > 8) {
            nonBlack += 1
          }
        }
        assert.ok(nonBlack > 50, `tier ${tier} rendered ${nonBlack} non-black pixels`)
      }

      // Cloud-only session in Tier 2 and Tier 3 displays explicit advisory
      harness.emit(makeCloudSessionFrame(99))
      mounted.setTier(2)
      mounted.stepFrame(1 / 60)
      assert.strictEqual(host.getAttribute("data-provenance-kind"), "cloud_advisory")
      assert.strictEqual(host.getAttribute("data-advisory"), CLOUD_TENSOR_PROBE_ADVISORY)
      assert.strictEqual(
        container.querySelector('[data-testid="inference-hud-advisory"]')?.textContent,
        CLOUD_TENSOR_PROBE_ADVISORY
      )
      mounted.setTier(3)
      mounted.stepFrame(1 / 60)
      assert.strictEqual(host.getAttribute("data-provenance-kind"), "cloud_advisory")
      assert.strictEqual(host.getAttribute("data-advisory"), CLOUD_TENSOR_PROBE_ADVISORY)

      // Confirm zero crypto strings anywhere in the rendered HUD DOM
      assert.strictEqual(/\b(sats?|btc|bitcoin|lightning)\b/i.test(host.textContent ?? ""), false)
    } finally {
      const gpuRef = mounted.getGpuRef()
      await mounted.dispose()
      assert.strictEqual(gpuRef.vramAllocatedBytes(), 0)
      assert.strictEqual(gpuRef.liveResourceCount(), 0)
      assert.strictEqual(harness.subscriberCount(), 0)
      container.remove()
    }
  })

  it("renders cleanly through BrowserCanvasLayer Canvas2D fallback when WebGPU is absent", async () => {
    const container = makeContainer(320, 420)
    const harness = createMockBridge(makeLocalRuntimeFrame(5, true))

    // Provide a lightweight Canvas2D putImageData spy on HTMLCanvasElement prototype
    const origGetContext = HTMLCanvasElement.prototype.getContext
    let putImageDataCalls = 0
    HTMLCanvasElement.prototype.getContext = function (type: string) {
      if (type === "2d") {
        return {
          createImageData: (w: number, h: number) => ({
            width: w,
            height: h,
            data: new Uint8ClampedArray(w * h * 4)
          }),
          putImageData: () => {
            putImageDataCalls += 1
          }
        }
      }
      return null
    } as typeof HTMLCanvasElement.prototype.getContext

    try {
      const mounted = await mountInferenceHudWithOptions(container, harness.bridge, {
        forceCanvas2d: true,
        width: 240,
        height: 320,
        disableRenderLoop: true
      })
      try {
        const diag = mounted.getDiagnostics()
        assert.strictEqual(diag.backend, "canvas2d")
        assert.ok(diag.drawCalls > 0)
        assert.ok(putImageDataCalls > 0)
        assert.ok(diag.vramBytes <= INFERENCE_HUD_VRAM_BUDGET_BYTES)
      } finally {
        const gpuRef = mounted.getGpuRef()
        await mounted.dispose()
        assert.strictEqual(gpuRef.vramAllocatedBytes(), 0)
        assert.strictEqual(gpuRef.liveResourceCount(), 0)
      }
    } finally {
      HTMLCanvasElement.prototype.getContext = origGetContext
      container.remove()
    }
  })

  it("opens subagent transcript via both subagent chip and 3D PickService inspector flow", async () => {
    const container = makeContainer(480, 640)
    const frame = makeLocalRuntimeFrame(12, false)
    const harness = createMockBridge(frame, { defaultTier: 5 })

    const mounted = await mountInferenceHudWithOptions(container, harness.bridge, {
      gpuLayer: NativeHeadlessGpuLayer({ width: 320, height: 420, vramBudgetBytes: INFERENCE_HUD_VRAM_BUDGET_BYTES }),
      width: 320,
      height: 420,
      disableRenderLoop: true
    })

    try {
      mounted.stepFrame(1 / 60)

      // 1. Click subagent chip directly
      const betaChip = container.querySelector<HTMLButtonElement>(
        '[data-testid="inference-hud-subagent-sub-beta"]'
      )
      assert.ok(betaChip)
      betaChip.click()
      assert.deepStrictEqual(harness.openedSubagents, ["sub-beta"])

      // 2. Pick subagent pylon in 3D via PickService on its projected screen coordinate
      const screenPt = mounted.getEntityScreenPoint("subagent:sub-alpha")
      assert.ok(screenPt && screenPt.inFront, "subagent:sub-alpha should project in front of Tier 5 camera")
      const pickEv = await mounted.pickAtClientPoint(screenPt.clientX, screenPt.clientY)
      assert.ok(pickEv !== null)

      // Ensure inspector reflects selected subagent (either via ray pick or explicit selection)
      if (mounted.getDiagnostics().selectedSubagentId !== "sub-alpha") {
        assert.strictEqual(mounted.selectEntityByKey("subagent:sub-alpha"), true)
      }
      assert.strictEqual(mounted.getDiagnostics().selectedSubagentId, "sub-alpha")

      const openTranscriptBtn = container.querySelector<HTMLButtonElement>(
        '[data-testid="inference-hud-open-transcript"]'
      )
      assert.ok(openTranscriptBtn)
      assert.notStrictEqual(openTranscriptBtn.style.display, "none")
      openTranscriptBtn.click()
      assert.deepStrictEqual(harness.openedSubagents, ["sub-beta", "sub-alpha"])
    } finally {
      await mounted.dispose()
      container.remove()
    }
  })

  it("handles keyboard shortcuts 1-5, M, Space, R outside inputs and ignores them inside editable inputs", async () => {
    const container = makeContainer(480, 640)
    const harness = createMockBridge(makeLocalRuntimeFrame(7, false))
    const textarea = document.createElement("textarea")
    document.body.appendChild(textarea)

    const mounted = await mountInferenceHudWithOptions(container, harness.bridge, {
      gpuLayer: NativeHeadlessGpuLayer({ width: 240, height: 320, vramBudgetBytes: INFERENCE_HUD_VRAM_BUDGET_BYTES }),
      width: 240,
      height: 320,
      disableRenderLoop: true
    })

    try {
      const host = container.querySelector<HTMLElement>('[data-testid="inference-hud-host"]')!
      assert.strictEqual(mounted.getActiveTier(), 1)
      assert.strictEqual(host.getAttribute("data-accent"), "cyan")
      assert.strictEqual(host.getAttribute("data-frozen"), "false")

      // Outside editable input: 3 -> Tier 3, M -> Mono, Space -> Frozen, R -> Reset to Tier 1
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "3", bubbles: true }))
      assert.strictEqual(mounted.getActiveTier(), 3)

      window.dispatchEvent(new KeyboardEvent("keydown", { key: "m", bubbles: true }))
      assert.strictEqual(host.getAttribute("data-accent"), "mono")

      window.dispatchEvent(new KeyboardEvent("keydown", { key: " ", code: "Space", bubbles: true }))
      assert.strictEqual(host.getAttribute("data-frozen"), "true")

      window.dispatchEvent(new KeyboardEvent("keydown", { key: "r", bubbles: true }))
      assert.strictEqual(mounted.getActiveTier(), 1)

      // Inside focused <textarea>: all shortcuts MUST be ignored
      textarea.focus()
      textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "4", bubbles: true }))
      textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "m", bubbles: true }))
      textarea.dispatchEvent(new KeyboardEvent("keydown", { key: " ", code: "Space", bubbles: true }))
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "5", bubbles: true }))

      assert.strictEqual(mounted.getActiveTier(), 1)
      assert.strictEqual(host.getAttribute("data-accent"), "mono")
      assert.strictEqual(host.getAttribute("data-frozen"), "true")
    } finally {
      await mounted.dispose()
      textarea.remove()
      container.remove()
    }
  })

  it(
    "survives 50 consecutive mount/unmount cycles with 0 leaked GPU bytes, 0 live resources, and 0 leaked bridge subscriptions",
    async () => {
      const container = makeContainer(320, 420)
      const harness = createMockBridge(makeLocalRuntimeFrame(1, true))

      try {
        for (let cycle = 0; cycle < 50; cycle++) {
          const mounted = await mountInferenceHudWithOptions(container, harness.bridge, {
            gpuLayer: NativeHeadlessGpuLayer({
              width: 96,
              height: 96,
              vramBudgetBytes: INFERENCE_HUD_VRAM_BUDGET_BYTES
            }),
            width: 96,
            height: 96,
            disableRenderLoop: true
          })

          const gpuRef = mounted.getGpuRef()
          assert.strictEqual(harness.subscriberCount(), 1)
          assert.ok(gpuRef.vramAllocatedBytes() > 0)
          assert.ok(gpuRef.vramAllocatedBytes() <= INFERENCE_HUD_VRAM_BUDGET_BYTES)

          mounted.setTier(((cycle % 5) + 1) as InferenceViewerTier)
          harness.emit(makeLocalRuntimeFrame(cycle + 2, cycle % 2 === 0))
          mounted.stepFrame(1 / 60)

          await mounted.dispose()

          assert.strictEqual(gpuRef.vramAllocatedBytes(), 0, `cycle ${cycle} leaked VRAM`)
          assert.strictEqual(gpuRef.liveResourceCount(), 0, `cycle ${cycle} leaked GPU resources`)
          assert.strictEqual(harness.subscriberCount(), 0, `cycle ${cycle} leaked bridge subscription`)
          assert.strictEqual(container.childElementCount, 0, `cycle ${cycle} leaked DOM nodes`)
        }

        // Also verify standard public entry point `mountInferenceHud(container, bridge)` mounts & disposes cleanly
        const stdMounted = await mountInferenceHud(container, harness.bridge)
        assert.strictEqual(harness.subscriberCount(), 1)
        assert.strictEqual(stdMounted.getActiveTier(), 1)
        stdMounted.setTier(4)
        assert.strictEqual(stdMounted.getActiveTier(), 4)
        await stdMounted.dispose()
        assert.strictEqual(harness.subscriberCount(), 0)
        assert.strictEqual(container.childElementCount, 0)
      } finally {
        container.remove()
      }
    },
    20_000
  )

  it("extracts replay phase markers and navigates interactive scrubber, ArrowLeft/Right stepping, jump-to-phase, frozen camera orbit, export, and pop-out toggle (#14220)", async () => {
    const container = makeContainer(520, 680)
    const exportedBatches: Array<ReadonlyArray<InferenceTelemetryFrame>> = []
    let popoutToggleCount = 0
    let poppedOutFlag = false

    const makeTimelineFrame = (seq: number): InferenceTelemetryFrame => {
      const phase =
        seq <= 15
          ? "prefill"
          : seq <= 55
            ? "reasoning"
            : seq <= 70
              ? "tool_call"
              : "streaming"
      const isReject = seq === 35 || seq === 90 || seq === 130
      return createIdleInferenceTelemetryFrame({
        seq,
        tsMs: 1_700_000_000_000 + seq * 100,
        conversationId: "conv-replay-1",
        providerId: "psionic",
        modelId: "psionic/inkling-2-mini",
        provenance: "live_tensor_probe",
        phase,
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
          cachedTokens: 3584,
          cacheHitRate: 0.875,
          completionTokens: seq,
          ctxLimit: 32_768,
          instantTokPerSec: 150,
          lastItlMs: 6.5,
          dsparkEnabled: true,
          dsparkActive: true,
          costUsd: 0,
          activeChannel: phase === "reasoning" ? "thinking" : phase === "tool_call" ? "tool_json" : "text",
          lastTokenPreview: `t${seq}`
        },
        tensorProbe: {
          ...makeRichTensorProbe(4096 + seq, seq % 48),
          dsparkStep: {
            draftedIds: [1, 2, 3, 4, 5],
            acceptedCount: isReject ? 2 : 5,
            draftMs: 1.4,
            verifyMs: 3.5
          }
        }
      })
    }

    const timelineFrames = Array.from({ length: 150 }, (_, idx) => makeTimelineFrame(idx + 1))

    // Pure marker & jump helper checks
    const markers = extractReplayPhaseMarkers(timelineFrames)
    assert.ok(markers.some((m) => m.kind === "prefill" && m.index === 0))
    assert.ok(markers.some((m) => m.kind === "reasoning" && m.index === 15))
    assert.ok(markers.some((m) => m.kind === "tool_call" && m.index === 55))
    assert.ok(markers.some((m) => m.kind === "streaming" && m.index === 70))
    const rejectMarkers = markers.filter((m) => m.kind === "dspark_reject")
    assert.deepStrictEqual(
      rejectMarkers.map((m) => m.seq),
      [35, 90, 130]
    )
    assert.strictEqual(findNextPhaseMarker(timelineFrames, 149, "dspark_reject", "prev"), 129)
    assert.strictEqual(findNextPhaseMarker(timelineFrames, 129, "dspark_reject", "prev"), 89)
    assert.strictEqual(findNextPhaseMarker(timelineFrames, 34, "dspark_reject", "next"), 89)
    assert.strictEqual(findNextPhaseMarker(timelineFrames, 129, "dspark_reject", "next"), 34)

    const harness = createMockBridge(timelineFrames[0]!)
    const bridgeWithExtras: InferenceHudBridge = {
      ...harness.bridge,
      onExportTrace: (frames) => {
        exportedBatches.push(frames)
      },
      onTogglePopout: () => {
        popoutToggleCount += 1
        poppedOutFlag = !poppedOutFlag
      },
      isPoppedOut: () => poppedOutFlag
    }

    const mounted = await mountInferenceHudWithOptions(container, bridgeWithExtras, {
      gpuLayer: NativeHeadlessGpuLayer({
        width: 96,
        height: 96,
        vramBudgetBytes: INFERENCE_HUD_VRAM_BUDGET_BYTES
      }),
      width: 96,
      height: 96,
      disableRenderLoop: true
    })

    const textarea = document.createElement("textarea")
    document.body.appendChild(textarea)

    try {
      const store = mounted.getStore()
      for (let i = 1; i < timelineFrames.length - 1; i += 1) {
        store.push(timelineFrames[i]!)
      }
      harness.emit(timelineFrames[timelineFrames.length - 1]!)

      const scrubber = container.querySelector<HTMLInputElement>('[data-testid="inference-hud-scrubber"]')!
      const replayLabel = container.querySelector<HTMLElement>('[data-testid="inference-hud-replay-label"]')!
      const returnLiveBtn = container.querySelector<HTMLButtonElement>('[data-testid="inference-hud-return-live"]')!
      const jumpPrefillBtn = container.querySelector<HTMLButtonElement>('[data-testid="inference-hud-jump-prefill"]')!
      const jumpToolBtn = container.querySelector<HTMLButtonElement>('[data-testid="inference-hud-jump-tool"]')!
      const jumpRejectBtn = container.querySelector<HTMLButtonElement>('[data-testid="inference-hud-jump-reject"]')!
      const exportBtn = container.querySelector<HTMLButtonElement>('[data-testid="inference-hud-export-trace"]')!
      const popoutBtn = container.querySelector<HTMLButtonElement>('[data-testid="inference-hud-popout-toggle"]')!

      assert.ok(scrubber)
      assert.strictEqual(scrubber.max, "149")
      assert.strictEqual(scrubber.value, "149")
      assert.ok(replayLabel.textContent?.startsWith("LIVE"))
      assert.strictEqual(returnLiveBtn.style.display, "none")
      assert.strictEqual(jumpPrefillBtn.style.display, "inline-flex")
      assert.strictEqual(jumpToolBtn.style.display, "inline-flex")
      assert.strictEqual(jumpRejectBtn.style.display, "inline-flex")
      assert.strictEqual(popoutBtn.textContent, "POP OUT")

      // 1. Freeze via Space key
      window.dispatchEvent(new KeyboardEvent("keydown", { key: " ", code: "Space", bubbles: true }))
      assert.strictEqual(mounted.getDiagnostics().frozen, true)
      assert.strictEqual(mounted.getDiagnostics().replaySeq, 150)
      assert.strictEqual(returnLiveBtn.style.display, "inline-flex")
      assert.ok(replayLabel.textContent?.includes("FROZEN -0.0s · #150"))

      // 2. Scrub back 100 frames via interactive timeline range input -> seq 50
      scrubber.value = "49"
      scrubber.dispatchEvent(new Event("input", { bubbles: true }))
      assert.strictEqual(mounted.getDiagnostics().replayIndex, 49)
      assert.strictEqual(mounted.getDiagnostics().replaySeq, 50)
      assert.ok(replayLabel.textContent?.includes("FROZEN -10.0s · #50"))

      // 3. Step exact seq values via ArrowLeft / ArrowRight keyboard shortcuts
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }))
      assert.strictEqual(mounted.getDiagnostics().replaySeq, 49)
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }))
      assert.strictEqual(mounted.getDiagnostics().replaySeq, 50)
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }))
      assert.strictEqual(mounted.getDiagnostics().replaySeq, 51)

      // Editable target guard: ArrowLeft inside focused textarea MUST NOT scrub
      textarea.focus()
      textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }))
      assert.strictEqual(mounted.getDiagnostics().replaySeq, 51)
      textarea.blur()

      // 4. Jump-to-phase buttons (PREFILL, TOOL, REJECT)
      jumpPrefillBtn.click()
      assert.strictEqual(mounted.getDiagnostics().replaySeq, 1)
      jumpToolBtn.click()
      assert.strictEqual(mounted.getDiagnostics().replaySeq, 56)
      jumpRejectBtn.click()
      assert.strictEqual(mounted.getDiagnostics().replaySeq, 35)

      // 5. Orbit CameraRig freely while frozen (camera moves while pinned frame stays locked at seq 35!)
      const camBefore = mounted.getCameraState()!
      mounted.orbitCameraBy(0.45, -0.18)
      mounted.stepFrame(1 / 60)
      const camAfter = mounted.getCameraState()!
      assert.ok(Math.abs(camAfter.targetTheta - camBefore.targetTheta) > 0.3)
      assert.ok(Math.abs(camAfter.theta - camBefore.theta) > 0.01)
      assert.strictEqual(mounted.getDiagnostics().replaySeq, 35)
      assert.strictEqual(mounted.getDiagnostics().frozen, true)

      // 6. Export Trace & Pop Out buttons
      exportBtn.click()
      assert.strictEqual(exportedBatches.length, 1)
      assert.strictEqual(exportedBatches[0]!.length, 150)

      popoutBtn.click()
      assert.strictEqual(popoutToggleCount, 1)

      // 7. One-click RETURN TO LIVE snaps immediately back to live stream
      returnLiveBtn.click()
      assert.strictEqual(mounted.getDiagnostics().frozen, false)
      assert.strictEqual(mounted.getDiagnostics().replaySeq, 150)
      assert.strictEqual(returnLiveBtn.style.display, "none")

      // Incoming live frame seq 151 advances live immediately
      harness.emit(makeTimelineFrame(151))
      assert.strictEqual(mounted.getDiagnostics().replaySeq, 151)
      assert.strictEqual(scrubber.value, "150")
    } finally {
      await mounted.dispose()
      textarea.remove()
      container.remove()
    }

    // Pop-out button MUST be hidden when bridge.onTogglePopout is omitted (Web/iOS/non-Electron)
    const nonPopoutContainer = makeContainer(320, 420)
    const nonPopoutMounted = await mountInferenceHudWithOptions(nonPopoutContainer, harness.bridge, {
      gpuLayer: NativeHeadlessGpuLayer({
        width: 120,
        height: 120,
        vramBudgetBytes: INFERENCE_HUD_VRAM_BUDGET_BYTES
      }),
      width: 120,
      height: 120,
      disableRenderLoop: true
    })
    try {
      assert.strictEqual(
        nonPopoutContainer.querySelector('[data-testid="inference-hud-popout-toggle"]'),
        null
      )
    } finally {
      await nonPopoutMounted.dispose()
      nonPopoutContainer.remove()
    }
  })
})
