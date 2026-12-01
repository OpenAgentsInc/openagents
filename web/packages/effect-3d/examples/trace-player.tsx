import {
  mountInferenceHudWithOptions,
  type InferenceHudBridge,
  type InferenceHudDiagnostics,
  type MountedInferenceHudExtended
} from "../../../src/client/inference-hud/index.ts"
import type { ReplayPhaseMarkerKind } from "../../../src/client/inference-hud/store.ts"
import {
  DEFAULT_INFERENCE_VIEWER_PREFS,
  INFERENCE_TRACE_SCHEMA_VERSION,
  buildSanitizedInferenceTrace,
  createIdleInferenceTelemetryFrame,
  decodeInferenceTraceCaptureSync,
  type InferenceTelemetryFrame,
  type InferenceTraceCapture,
  type InferenceViewerPrefs,
  type InferenceViewerTier
} from "../../../src/shared/inference-telemetry.ts"

type PlaybackSpeed = 0.25 | 0.5 | 1 | 2

interface TracePlayerState {
  readonly ready: boolean
  readonly backend: string | null
  readonly wgslErrors: number
  readonly frameCount: number
  readonly currentIndex: number
  readonly currentSeq: number | null
  readonly activeTier: InferenceViewerTier
  readonly playing: boolean
  readonly speed: PlaybackSpeed
  readonly vramBytes: number
  readonly liveResources: number
  readonly postDisposeVramBytes: number
  readonly postDisposeLiveResources: number
  readonly error: string | null
  readonly traceModelId: string | null
  readonly traceAppVersion: string | null
  readonly diagnostics: InferenceHudDiagnostics | null
}

interface TracePlayerSoakResult {
  readonly cycles: number
  readonly backend: string
  readonly maxVramBytes: number
  readonly maxPostDisposeVramBytes: number
  readonly maxPostDisposeLiveResources: number
  readonly finalVramBytes: number
  readonly finalLiveResources: number
  readonly totalMs: number
}

interface TracePlayerGlobalApi {
  readonly loadTraceJson: (jsonString: string) => {
    readonly ok: boolean
    readonly error?: string
    readonly frameCount?: number
  }
  readonly loadSampleTrace: () => { readonly ok: true; readonly frameCount: number }
  readonly getState: () => TracePlayerState
  readonly stepDelta: (delta: number) => TracePlayerState
  readonly seekIndex: (index: number) => TracePlayerState
  readonly jumpToPhase: (kind: ReplayPhaseMarkerKind, direction?: "next" | "prev") => TracePlayerState
  readonly setTier: (tier: InferenceViewerTier) => TracePlayerState
  readonly setPlaying: (playing: boolean) => TracePlayerState
  readonly setSpeed: (speed: PlaybackSpeed) => TracePlayerState
  readonly runMountDisposeSoak: (cycles?: number) => Promise<TracePlayerSoakResult>
  readonly dispose: () => Promise<{
    readonly postDisposeVramBytes: number
    readonly postDisposeLiveResources: number
  }>
  readonly remount: () => Promise<TracePlayerState>
}

declare global {
  interface Window {
    __OA_TRACE_PLAYER__?: TracePlayerGlobalApi
  }
}

const SAMPLE_TOKENS = [
  "const",
  " route",
  " =",
  " async",
  " (",
  "req",
  ")",
  " =>",
  " {",
  " return",
  " verify",
  "(",
  "state",
  ");",
  " }"
]

/**
 * Generates a realistic, strictly sanitized 180-frame Inkling 2 Mini `.oa-trace.json` sample
 * spanning Prefill -> Reasoning (with DSpark draft rejections) -> Tool Call -> Streaming.
 */
export function buildSampleInkling2MiniTrace(): InferenceTraceCapture {
  const baseTs = Date.UTC(2026, 11, 1, 6, 0, 0)
  const frames: Array<InferenceTelemetryFrame> = []
  const totalFrames = 180

  for (let i = 0; i < totalFrames; i += 1) {
    const seq = i + 1
    const isPrefill = i < 18
    const isReasoning = i >= 18 && i < 68
    const isToolCall = i >= 68 && i < 86
    const phase = isPrefill
      ? "prefill"
      : isReasoning
        ? "reasoning"
        : isToolCall
          ? "tool_call"
          : "streaming"
    const activeChannel = isPrefill
      ? "none"
      : isReasoning
        ? "thinking"
        : isToolCall
          ? "tool_json"
          : "text"

    const isRejectFrame = i === 38 || i === 56 || i === 112 || i === 148
    const draftedIds = [4812 + i, 220 + (i % 17), 911 + (i % 23), 15 + (i % 9), 703, 19]
    const acceptedCount = isRejectFrame ? 2 : draftedIds.length
    const activeSlot = isPrefill ? i % 6 : 6 + ((i * 3) % 36)
    const tokPiece = SAMPLE_TOKENS[i % SAMPLE_TOKENS.length]!
    const expertBase = isToolCall ? 64 : isReasoning ? 16 : 32
    const expertIds = Array.from({ length: 8 }, (_, k) => (expertBase + ((i + k * 7) % 64)) % 128)
    const expertWeights = [0.24, 0.18, 0.15, 0.12, 0.1, 0.09, 0.07, 0.05]

    frames.push(
      createIdleInferenceTelemetryFrame({
        seq,
        tsMs: baseTs + i * 33,
        conversationId: "sample-inkling-session",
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
          promptTokens: 6144,
          cachedTokens: 5280,
          cacheHitRate: 0.8594,
          completionTokens: isPrefill ? 0 : i - 17,
          reasoningTokens: isPrefill ? 0 : Math.min(50, i - 17),
          ctxLimit: 32_768,
          instantTokPerSec: isPrefill ? 0 : isRejectFrame ? 118.4 : 154.2 + ((i * 7) % 14),
          turnAvgTokPerSec: isPrefill ? 0 : 149.8,
          lastItlMs: isPrefill ? 0 : isRejectFrame ? 8.4 : 6.4,
          prefillMs: 138,
          dsparkEnabled: true,
          dsparkActive: !isPrefill,
          costUsd: 0,
          activeChannel,
          lastTokenPreview: tokPiece
        },
        pipeline: {
          harnessObsMaskTriggered: i >= 120,
          harnessCtxFraction: 0.1875 + (i / totalFrames) * 0.12,
          activeTools: isToolCall
            ? [
                { id: "tool-read", name: "Read", state: "done", elapsedMs: 16 },
                { id: "tool-edit", name: "Edit", state: "running", elapsedMs: (i - 68) * 33 }
              ]
            : i >= 86
              ? [{ id: "tool-edit", name: "Edit", state: "done", elapsedMs: 410 }]
              : [],
          subagents:
            i >= 60
              ? [
                  {
                    id: "sub-research",
                    label: "codebase-research",
                    status: i >= 135 ? "completed" : "running",
                    toolCount: 4
                  },
                  {
                    id: "sub-verify",
                    label: "test-runner",
                    status: i >= 165 ? "completed" : "running",
                    toolCount: 2
                  }
                ]
              : [],
          hybridOffload: {
            localOffloadCount: 4,
            cloudFallbackCount: 0,
            lastRoute: "local"
          },
          stageLatencyMs: {
            gpuStepMs: isPrefill ? 9.2 : 5.8,
            sseParseMs: 0.3,
            sdkDispatchMs: 0.6,
            ipcHopMs: 0.25
          }
        },
        tensorProbe: {
          stepPos: 6144 + i,
          tokenId: 4812 + i,
          tokenPiece: tokPiece,
          loopCount: 3,
          slotCount: 48,
          activeSlot,
          slotDeltaNorms: Array.from(
            { length: 48 },
            (_, slot) => 0.14 + (((slot * 11 + i * 5) % 23) / 23) * 0.95
          ),
          moeSample: {
            slot: activeSlot,
            pass: activeSlot < 6 || activeSlot >= 42 ? 0 : 1 + (Math.floor((activeSlot - 6) / 12) % 3),
            expertIds,
            expertWeights
          },
          dsparkStep: isPrefill
            ? null
            : {
                draftedIds,
                acceptedCount,
                draftMs: 1.6,
                verifyMs: isRejectFrame ? 4.8 : 3.9
              },
          logitsTopK: {
            entropyBits: isRejectFrame ? 2.15 : 0.88 + (i % 5) * 0.12,
            candidates: [
              { tokenId: 4812 + i, piece: tokPiece, prob: isRejectFrame ? 0.34 : 0.62, chosen: true },
              { tokenId: 102, piece: "let", prob: 0.16, chosen: false },
              { tokenId: 88, piece: "return", prob: 0.08, chosen: false },
              { tokenId: 44, piece: "export", prob: 0.05, chosen: false },
              { tokenId: 21, piece: "if", prob: 0.04, chosen: false },
              { tokenId: 11, piece: "for", prob: 0.02, chosen: false },
              { tokenId: 9, piece: "type", prob: 0.02, chosen: false },
              { tokenId: 3, piece: "\n", prob: 0.01, chosen: false }
            ]
          },
          kernelUs: {
            embedUs: 90,
            attnUs: 1420,
            moeRouterUs: 240,
            moeFfnUs: 2580,
            lmHeadUs: 620,
            dsparkUs: isPrefill ? 0 : 480
          }
        }
      })
    )
  }

  return buildSanitizedInferenceTrace({
    frames,
    appVersion: "1.0.0",
    modelId: "psionic/inkling-2-mini",
    exportedAtIso: new Date(baseTs + totalFrames * 33).toISOString()
  })
}

async function bootTracePlayer(): Promise<void> {
  const mountEl = document.getElementById("hud-mount")
  const stageEl = document.getElementById("trace-stage")
  const errorEl = document.getElementById("trace-error")
  const metaEl = document.getElementById("trace-meta")
  const fileInput = document.getElementById("trace-file-input") as HTMLInputElement | null
  const openFileBtn = document.getElementById("btn-open-file") as HTMLButtonElement | null
  const sampleBtn = document.getElementById("btn-load-sample") as HTMLButtonElement | null
  const playPauseBtn = document.getElementById("btn-play-pause") as HTMLButtonElement | null
  const speedBtns = Array.from(document.querySelectorAll<HTMLButtonElement>(".tp-speed-btn"))

  if (!mountEl) return

  const search = new URLSearchParams(window.location.search)
  const forceCanvas2d = search.get("fallback") === "canvas2d"

  let wgslErrors = 0
  const origConsoleError = console.error.bind(console)
  console.error = (...args: Array<unknown>) => {
    const joined = args.map((a) => String(a)).join(" ")
    if (/wgsl|shader|validation|webgpu/i.test(joined)) {
      wgslErrors += 1
    }
    origConsoleError(...args)
  }
  window.addEventListener("error", (ev) => {
    if (/wgsl|shader|webgpu/i.test(ev.message || "")) {
      wgslErrors += 1
    }
  })

  let hud: MountedInferenceHudExtended | null = null
  let activeTrace: InferenceTraceCapture | null = null
  let currentPrefs: InferenceViewerPrefs = { ...DEFAULT_INFERENCE_VIEWER_PREFS }
  let playing = true
  let speed: PlaybackSpeed = 1
  let lastError: string | null = null
  let postDisposeVramBytes = 0
  let postDisposeLiveResources = 0
  let playbackTimer: number | null = null
  let frameListeners = new Set<(frame: InferenceTelemetryFrame) => void>()

  const setError = (msg: string | null): void => {
    lastError = msg
    if (!errorEl) return
    if (msg) {
      errorEl.textContent = msg
      errorEl.style.display = "block"
    } else {
      errorEl.textContent = ""
      errorEl.style.display = "none"
    }
  }

  const updateToolbar = (): void => {
    if (playPauseBtn) {
      playPauseBtn.textContent = playing ? "Pause" : "Play"
      playPauseBtn.classList.toggle("active", playing)
    }
    for (const btn of speedBtns) {
      const btnSpeed = Number(btn.dataset["speed"] ?? "1")
      btn.classList.toggle("active", btnSpeed === speed)
    }
    if (metaEl) {
      const diag = hud?.getDiagnostics() ?? null
      if (activeTrace && diag) {
        metaEl.textContent = `${activeTrace.modelId} · v${activeTrace.appVersion} · ${diag.replayCount} frames · seq #${diag.replaySeq ?? 0} · backend=${diag.backend} · VRAM ${(diag.vramBytes / (1024 * 1024)).toFixed(1)} MB`
      } else if (diag) {
        metaEl.textContent = `Ready (no trace loaded) · backend=${diag.backend}`
      } else {
        metaEl.textContent = `Disposed · postDisposeVram=${postDisposeVramBytes}B · liveResources=${postDisposeLiveResources}`
      }
    }
  }

  const stopPlaybackTimer = (): void => {
    if (playbackTimer !== null) {
      window.clearInterval(playbackTimer)
      playbackTimer = null
    }
  }

  const startPlaybackTimer = (): void => {
    stopPlaybackTimer()
    if (!playing || !hud) return
    const intervalMs = Math.max(16, Math.round(33 / speed))
    playbackTimer = window.setInterval(() => {
      if (!playing || !hud) return
      const store = hud.getStore()
      const total = store.frameCount()
      if (total <= 1) return
      const cur = store.currentIndex()
      const next = cur >= total - 1 ? 0 : cur + 1
      hud.seekIndex(next)
      updateToolbar()
    }, intervalMs)
  }

  const loadTraceCapture = (capture: InferenceTraceCapture): void => {
    activeTrace = capture
    setError(null)
    if (!hud) return
    const store = hud.getStore()
    store.clear()
    for (const frame of capture.frames) {
      store.push(frame)
    }
    if (capture.frames.length > 0) {
      hud.seekIndex(0)
    }
    updateToolbar()
    startPlaybackTimer()
  }

  const mountHudInstance = async (): Promise<MountedInferenceHudExtended> => {
    if (hud) {
      await hud.dispose()
      hud = null
    }
    mountEl.replaceChildren()
    frameListeners = new Set()

    const bridge: InferenceHudBridge = {
      getLatestFrame: () => activeTrace?.frames[0] ?? null,
      subscribeFrames: (listener) => {
        frameListeners.add(listener)
        return () => {
          frameListeners.delete(listener)
        }
      },
      getPrefs: () => currentPrefs,
      updatePrefs: (patch) => {
        currentPrefs = { ...currentPrefs, ...patch }
      }
    }

    const mounted = await mountInferenceHudWithOptions(mountEl, bridge, {
      forceCanvas2d
    })
    hud = mounted
    if (activeTrace) {
      loadTraceCapture(activeTrace)
    } else {
      updateToolbar()
    }
    return mounted
  }

  const disposeHudInstance = async (): Promise<{
    readonly postDisposeVramBytes: number
    readonly postDisposeLiveResources: number
  }> => {
    stopPlaybackTimer()
    if (!hud) {
      return { postDisposeVramBytes, postDisposeLiveResources }
    }
    const gpuRef = hud.getGpuRef()
    const toDispose = hud
    hud = null
    await toDispose.dispose()
    postDisposeVramBytes = gpuRef.vramAllocatedBytes()
    postDisposeLiveResources = gpuRef.liveResourceCount()
    updateToolbar()
    return { postDisposeVramBytes, postDisposeLiveResources }
  }

  const loadTraceJson = (
    jsonString: string
  ): { readonly ok: boolean; readonly error?: string; readonly frameCount?: number } => {
    try {
      const parsed: unknown = JSON.parse(jsonString)
      if (
        typeof parsed !== "object" ||
        parsed === null ||
        (parsed as Record<string, unknown>)["schemaVersion"] !== INFERENCE_TRACE_SCHEMA_VERSION
      ) {
        const msg = `Invalid .oa-trace.json: expected schemaVersion === ${INFERENCE_TRACE_SCHEMA_VERSION}`
        setError(msg)
        return { ok: false, error: msg }
      }
      const capture = decodeInferenceTraceCaptureSync(parsed)
      loadTraceCapture(capture)
      return { ok: true, frameCount: capture.frames.length }
    } catch (err) {
      const msg = `Failed to parse .oa-trace.json: ${err instanceof Error ? err.message : String(err)}`
      setError(msg)
      return { ok: false, error: msg }
    }
  }

  const getState = (): TracePlayerState => {
    const diag = hud?.getDiagnostics() ?? null
    return {
      ready: diag !== null,
      backend: diag?.backend ?? null,
      wgslErrors,
      frameCount: diag?.replayCount ?? activeTrace?.frames.length ?? 0,
      currentIndex: diag?.replayIndex ?? -1,
      currentSeq: diag?.replaySeq ?? null,
      activeTier: diag?.activeTier ?? currentPrefs.defaultTier,
      playing,
      speed,
      vramBytes: diag?.vramBytes ?? 0,
      liveResources: diag?.liveResources ?? 0,
      postDisposeVramBytes,
      postDisposeLiveResources,
      error: lastError,
      traceModelId: activeTrace?.modelId ?? null,
      traceAppVersion: activeTrace?.appVersion ?? null,
      diagnostics: diag
    }
  }

  const readDroppedOrPickedFile = async (file: File): Promise<void> => {
    try {
      const text = await file.text()
      loadTraceJson(text)
    } catch (err) {
      setError(`Could not read file "${file.name}": ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  openFileBtn?.addEventListener("click", () => {
    fileInput?.click()
  })

  fileInput?.addEventListener("change", () => {
    const file = fileInput.files?.[0]
    if (file) {
      void readDroppedOrPickedFile(file)
      fileInput.value = ""
    }
  })

  sampleBtn?.addEventListener("click", () => {
    loadTraceCapture(buildSampleInkling2MiniTrace())
  })

  playPauseBtn?.addEventListener("click", () => {
    playing = !playing
    if (playing) {
      startPlaybackTimer()
    } else {
      stopPlaybackTimer()
    }
    updateToolbar()
  })

  for (const btn of speedBtns) {
    btn.addEventListener("click", () => {
      const next = Number(btn.dataset["speed"] ?? "1")
      if (next === 0.25 || next === 0.5 || next === 1 || next === 2) {
        speed = next
        updateToolbar()
        if (playing) startPlaybackTimer()
      }
    })
  }

  if (stageEl) {
    stageEl.addEventListener("dragover", (ev) => {
      ev.preventDefault()
      stageEl.setAttribute("data-drag-active", "true")
    })
    stageEl.addEventListener("dragleave", (ev) => {
      if (ev.target === stageEl) {
        stageEl.removeAttribute("data-drag-active")
      }
    })
    stageEl.addEventListener("drop", (ev) => {
      ev.preventDefault()
      stageEl.removeAttribute("data-drag-active")
      const file = ev.dataTransfer?.files?.[0]
      if (file) {
        void readDroppedOrPickedFile(file)
      }
    })
  }

  await mountHudInstance()
  if (search.get("empty") !== "1") {
    loadTraceCapture(buildSampleInkling2MiniTrace())
  }

  window.__OA_TRACE_PLAYER__ = {
    loadTraceJson,
    loadSampleTrace: () => {
      const sample = buildSampleInkling2MiniTrace()
      loadTraceCapture(sample)
      return { ok: true, frameCount: sample.frames.length }
    },
    getState,
    stepDelta: (delta: number) => {
      playing = false
      stopPlaybackTimer()
      hud?.scrubDelta(delta)
      updateToolbar()
      return getState()
    },
    seekIndex: (index: number) => {
      playing = false
      stopPlaybackTimer()
      hud?.seekIndex(index)
      updateToolbar()
      return getState()
    },
    jumpToPhase: (kind: ReplayPhaseMarkerKind, direction: "next" | "prev" = "prev") => {
      playing = false
      stopPlaybackTimer()
      hud?.jumpToPhase(kind, direction)
      updateToolbar()
      return getState()
    },
    setTier: (tier: InferenceViewerTier) => {
      hud?.setTier(tier)
      updateToolbar()
      return getState()
    },
    setPlaying: (nextPlaying: boolean) => {
      playing = nextPlaying
      if (playing) startPlaybackTimer()
      else stopPlaybackTimer()
      updateToolbar()
      return getState()
    },
    setSpeed: (nextSpeed: PlaybackSpeed) => {
      speed = nextSpeed
      if (playing) startPlaybackTimer()
      updateToolbar()
      return getState()
    },
    runMountDisposeSoak: async (cycles = 50): Promise<TracePlayerSoakResult> => {
      const count = Math.max(1, Math.min(200, Math.floor(cycles)))
      const started = performance.now()
      playing = false
      stopPlaybackTimer()
      let maxVramBytes = 0
      let maxPostDisposeVramBytes = 0
      let maxPostDisposeLiveResources = 0
      let lastBackend = "headless"

      for (let i = 0; i < count; i += 1) {
        const mounted = await mountHudInstance()
        const diag = mounted.getDiagnostics()
        lastBackend = diag.backend
        if (diag.vramBytes > maxVramBytes) maxVramBytes = diag.vramBytes
        mounted.stepFrame(1 / 60)
        const post = await disposeHudInstance()
        if (post.postDisposeVramBytes > maxPostDisposeVramBytes) {
          maxPostDisposeVramBytes = post.postDisposeVramBytes
        }
        if (post.postDisposeLiveResources > maxPostDisposeLiveResources) {
          maxPostDisposeLiveResources = post.postDisposeLiveResources
        }
      }

      return {
        cycles: count,
        backend: lastBackend,
        maxVramBytes,
        maxPostDisposeVramBytes,
        maxPostDisposeLiveResources,
        finalVramBytes: postDisposeVramBytes,
        finalLiveResources: postDisposeLiveResources,
        totalMs: Math.round(performance.now() - started)
      }
    },
    dispose: () => disposeHudInstance(),
    remount: async () => {
      await mountHudInstance()
      return getState()
    }
  }

  window.addEventListener("beforeunload", () => {
    void disposeHudInstance()
  })
}

void bootTracePlayer()
