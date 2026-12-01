import { Context, Effect, Exit, Layer, Scope } from "effect"
import {
  BrowserCanvasLayer,
  BrowserWebGpuLayer,
  Camera,
  GpuBackend,
  NativeHeadlessGpuLayer,
  World,
  attachCameraControls,
  createCameraRig,
  createPickService,
  isEditableEventTarget,
  projectWorldToScreen,
  startRenderLoop,
  stepAndRender,
  stepCameraRig,
  type CameraRigService,
  type CameraRigState,
  type EntityId,
  type GpuBackendKind,
  type GpuBackendService,
  type PickEvent,
  type PickServiceApi,
  type RenderedFrame,
  type Vec3Tuple,
  type WorldService
} from "../../../packages/effect-3d/index.ts"
import {
  type InferencePhase,
  type InferenceTelemetryFrame,
  type InferenceViewerAccent,
  type InferenceViewerPrefs,
  type InferenceViewerTier,
  normalizeInferenceViewerTier,
  serializeSanitizedInferenceTrace
} from "../../shared/inference-telemetry.ts"
import { buildHudChrome, type HudChromeHandle } from "./hud-chrome.ts"
import {
  PHASE_LABELS,
  TIER_BOOKMARKS,
  TIER_SPECS,
  createInferenceHudStore,
  formatModelHeadline,
  formatReplayStatusLabel,
  formatTokensCompact,
  formatUsdCost,
  resolveInferenceProvenance,
  type InferenceHudStore,
  type ReplayPhaseMarkerKind,
  type SelectableEntityDescriptor
} from "./store.ts"
import { buildTier1Overview, type Tier1OverviewHandle } from "./tier1-overview.ts"
import { buildTier2LoopCore, type Tier2LoopCoreHandle } from "./tier2-loop-core.ts"
import { buildTier3TensorMath, type Tier3TensorMathHandle } from "./tier3-tensor-math.ts"
import { buildTier4SdkPipeline, type Tier4SdkPipelineHandle } from "./tier4-sdk-pipeline.ts"
import { buildTier5Constellation, type Tier5ConstellationHandle } from "./tier5-constellation.ts"

/**
 * Stable host contract between `BareApp.ts` and the lazy-loaded 3D Inference HUD module.
 */
export interface InferenceHudBridge {
  readonly getLatestFrame: () => InferenceTelemetryFrame | null
  readonly subscribeFrames: (listener: (frame: InferenceTelemetryFrame) => void) => () => void
  readonly getPrefs: () => InferenceViewerPrefs
  readonly updatePrefs: (patch: Partial<InferenceViewerPrefs>) => void
  readonly onOpenSubagentTranscript?: (subagentId: string) => void
  readonly onToggleExpand?: () => void
  readonly onClose?: () => void
  readonly onExportTrace?: (frames: ReadonlyArray<InferenceTelemetryFrame>) => void | Promise<void>
  readonly onTogglePopout?: () => void | Promise<void>
  readonly isPoppedOut?: () => boolean
}

export interface MountedInferenceHud {
  readonly dispose: () => Promise<void>
  readonly getActiveTier: () => 1 | 2 | 3 | 4 | 5
  readonly setTier: (tier: 1 | 2 | 3 | 4 | 5) => void
}

export type InferenceHudBackendTag = "webgpu" | "canvas2d" | "headless"

export interface InferenceHudDiagnostics {
  readonly backend: InferenceHudBackendTag
  readonly rawBackendKind: GpuBackendKind
  readonly activeTier: InferenceViewerTier
  readonly accentMode: InferenceViewerAccent
  readonly frozen: boolean
  readonly replayMode: "live" | "frozen" | "scrub"
  readonly replayCount: number
  readonly replayIndex: number
  readonly replaySeq: number | null
  readonly frozenOffsetSec: number
  readonly drawCalls: number
  readonly triangles: number
  readonly strokeSegments: number
  readonly instanceCount: number
  readonly hudQuads: number
  readonly bloomActive: boolean
  readonly vramBytes: number
  readonly vramBudgetBytes: number
  readonly liveResources: number
  readonly selectedKey: string | null
  readonly selectedSubagentId: string | null
  readonly provenanceKind: string
  readonly provenanceLabel: string
  readonly advisory: string | null
  readonly frameCount: number
}

export interface MountedInferenceHudExtended extends MountedInferenceHud {
  readonly getDiagnostics: () => InferenceHudDiagnostics
  readonly stepFrame: (dtSec?: number) => RenderedFrame | null
  readonly selectEntityByKey: (key: string | null) => boolean
  readonly pickAtClientPoint: (clientX: number, clientY: number) => Promise<PickEvent | null>
  readonly getEntityScreenPoint: (
    key: string
  ) => { readonly clientX: number; readonly clientY: number; readonly inFront: boolean } | null
  readonly toggleAccent: () => void
  readonly toggleFreeze: () => void
  readonly scrubDelta: (delta: number) => void
  readonly seekIndex: (index: number) => number
  readonly scrubNormalized: (t: number) => number
  readonly jumpToPhase: (kind: ReplayPhaseMarkerKind, direction?: "next" | "prev") => number
  readonly returnToLive: () => void
  readonly orbitCameraBy: (deltaThetaRad: number, deltaPhiRad: number) => void
  readonly getCameraState: () => CameraRigState | null
  readonly exportTrace: () => Promise<void>
  readonly getStore: () => InferenceHudStore
  readonly getGpuRef: () => GpuBackendService
}

export interface MountInferenceHudOptions {
  /** Optional custom `GpuBackend` layer for deterministic headless/Canvas2D testing. */
  readonly gpuLayer?: Layer.Layer<GpuBackend> | undefined
  /** Force Canvas2D fallback (skips WebGPU even when `navigator.gpu` exists). */
  readonly forceCanvas2d?: boolean | undefined
  /** Override backing canvas dimensions (used by deterministic headless tests). */
  readonly width?: number | undefined
  readonly height?: number | undefined
  /** Disable `startRenderLoop` rAF fiber for purely synchronous deterministic test stepping. */
  readonly disableRenderLoop?: boolean | undefined
}

export const INFERENCE_HUD_VRAM_BUDGET_BYTES = 64 * 1024 * 1024

const prefersReducedMotion = (): boolean => {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches
  } catch {
    return false
  }
}

const mapBackendTag = (kind: GpuBackendKind): InferenceHudBackendTag => {
  if (kind === "webgpu") return "webgpu"
  if (kind === "canvas2d") return "canvas2d"
  return "headless"
}

const computeBackingDimensions = (
  container: HTMLElement,
  opts?: MountInferenceHudOptions
): { readonly cssW: number; readonly cssH: number; readonly backingW: number; readonly backingH: number; readonly dpr: number } => {
  const rect = typeof container.getBoundingClientRect === "function"
    ? container.getBoundingClientRect()
    : { width: 0, height: 0 }
  const cssW = Math.max(
    240,
    Math.min(1360, Math.round(opts?.width ?? (rect.width || container.clientWidth || 460)))
  )
  const cssH = Math.max(
    240,
    Math.min(960, Math.round(opts?.height ?? (rect.height || container.clientHeight || 640)))
  )
  const rawDpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1
  let dpr = opts?.forceCanvas2d ? 1 : Math.min(rawDpr, 1.5)
  // Keep pixel count comfortably inside the <= 64 MB HDR + bloom + pick VRAM budget
  while (Math.round(cssW * dpr) * Math.round(cssH * dpr) > 1_280_000 && dpr > 1) {
    dpr = Math.max(1, dpr - 0.25)
  }
  return {
    cssW,
    cssH,
    backingW: Math.round(cssW * dpr),
    backingH: Math.round(cssH * dpr),
    dpr
  }
}

interface MountedSceneRuntime {
  readonly world: WorldService
  readonly gpu: GpuBackendService
  readonly cameraRig: CameraRigService
  readonly pickService: PickServiceApi
  readonly tier1: Tier1OverviewHandle
  readonly tier2: Tier2LoopCoreHandle
  readonly tier3: Tier3TensorMathHandle
  readonly tier4: Tier4SdkPipelineHandle
  readonly tier5: Tier5ConstellationHandle
  readonly hudChrome: HudChromeHandle
}

interface SceneCallbacks {
  readonly getTier: () => InferenceViewerTier
  readonly getAccentMode: () => InferenceViewerAccent
  readonly isDisposed: () => boolean
  readonly isFrozen: () => boolean
  readonly isBusy: () => boolean
  readonly getLastActivityMs: () => number
  readonly markActivity: () => void
  readonly onBookmarkKey: (tier: InferenceViewerTier) => void
  readonly onToggleAccentKey: () => void
  readonly onToggleFreezeKey: () => void
  readonly onResetKey: () => void
  readonly onScrubDeltaKey: (delta: number) => void
  readonly onPickEvent: (ev: PickEvent) => void
  readonly onDoubleClickCanvas: (xPx: number, yPx: number) => boolean
  readonly onFrameTick: (elapsed: number, dt: number) => void
  readonly onCaptureCamera: (viewProj: Float32Array, eye: Vec3Tuple) => void
  readonly onFrameRendered: (frame: RenderedFrame) => void
}

/**
 * Pure Effect scene graph builder (contains zero `Effect.runSync`/`Effect.runPromise` calls).
 */
const buildInferenceHudSceneEffect = (
  canvas: HTMLCanvasElement,
  gpuLayer: Layer.Layer<GpuBackend>,
  outerScope: Scope.Closeable,
  initialTier: InferenceViewerTier,
  reducedMotion: boolean,
  baseDpr: number,
  disableRenderLoop: boolean,
  callbacks: SceneCallbacks
): Effect.Effect<MountedSceneRuntime, unknown> =>
  Effect.gen(function* () {
    const appLayer = Layer.mergeAll(
      World.layer({ clearColor: [0, 0, 0, 1] }),
      gpuLayer
    )
    const ctx = yield* Layer.buildWithScope(appLayer, outerScope)
    const world = Context.get(ctx, World)
    const gpu = Context.get(ctx, GpuBackend)

    const runtime = yield* Effect.gen(function* () {
      yield* world.setClearColor([0, 0, 0, 1])
      yield* world.setAmbientLight(0.22)
      yield* world.setDirectionalLight({ direction: [0.55, 0.9, 0.65], intensity: 0.9 })

      const camHandle = yield* Camera({
        position: [12, 12, 22],
        target: [0, 1.15, -1.8],
        fovYDegrees: 46,
        near: 0.15,
        far: 340
      })

      const cameraRig = createCameraRig({
        bookmarks: TIER_BOOKMARKS,
        prefersReducedMotion: reducedMotion,
        idleOrbitRadPerSec: 0.032,
        minRadius: 3.2,
        maxRadius: 68,
        world,
        cameraEntityId: camHandle.id
      })
      cameraRig.flyToIndex(initialTier - 1, { instant: true })
      stepCameraRig(cameraRig, 0)

      // Build all 5 continuous zoom-tier zones on the unified Grid world
      const tier1 = yield* buildTier1Overview()
      const tier2 = yield* buildTier2LoopCore()
      const tier3 = yield* buildTier3TensorMath()
      const tier4 = yield* buildTier4SdkPipeline()
      const tier5 = yield* buildTier5Constellation()
      const hudChrome = yield* buildHudChrome()

      const initialBounds = [
        ...tier1.entities,
        ...tier2.entities,
        ...tier3.entities,
        ...tier4.entities,
        ...tier5.getEntities()
      ].map((e) => e.bounds)

      const pickService = yield* createPickService(world, gpu, {
        hoverThrottleMs: 67,
        cpuFallback: true,
        bounds: initialBounds
      })

      // Attach Scope-managed interactive camera controls + keyboard shortcuts (guarded by isEditableEventTarget)
      yield* attachCameraControls(canvas, cameraRig, {
        flyDurationMs: 420,
        onBookmarkSelect: (_bm, idx) => {
          if (typeof document !== "undefined" && isEditableEventTarget(document.activeElement)) return
          if (idx >= 0 && idx < 5) {
            callbacks.onBookmarkKey((idx + 1) as InferenceViewerTier)
          }
        },
        onReset: () => {
          if (typeof document !== "undefined" && isEditableEventTarget(document.activeElement)) return
          callbacks.onResetKey()
        },
        onToggleFreeze: () => {
          if (typeof document !== "undefined" && isEditableEventTarget(document.activeElement)) return
          callbacks.onToggleFreezeKey()
        },
        onToggleAccent: () => {
          if (typeof document !== "undefined" && isEditableEventTarget(document.activeElement)) return
          callbacks.onToggleAccentKey()
        },
        onScrubDelta: (delta) => {
          if (typeof document !== "undefined" && isEditableEventTarget(document.activeElement)) return
          callbacks.onScrubDeltaKey(delta)
        },
        onDoubleClick: (xPx, yPx) => callbacks.onDoubleClickCanvas(xPx, yPx),
        onUserInteraction: () => {
          callbacks.markActivity()
        }
      })

      yield* pickService.attachDomPicking(canvas, {
        enableHover: false,
        onPickEvent: (ev) => {
          callbacks.markActivity()
          callbacks.onPickEvent(ev)
        }
      })

      yield* world.onRenderPass("opaque", (passCtx) => {
        callbacks.onCaptureCamera(passCtx.snapshot.viewProjMatrix, passCtx.snapshot.cameraEye)
      })

      yield* world.onFrame(({ elapsed, dt }) => {
        if (!callbacks.isFrozen() || !cameraRig.getState().isSettled) {
          stepCameraRig(cameraRig, dt)
        }
        callbacks.onFrameTick(elapsed, dt)
      })

      // Render warm-up frame so camera projection matrix is populated immediately
      const firstFrame = yield* stepAndRender(1 / 60)
      callbacks.onFrameRendered(firstFrame)

      if (!disableRenderLoop && gpu.kind !== "software") {
        const isCanvas2d = gpu.kind === "canvas2d"
        yield* startRenderLoop({
          maxFps: isCanvas2d ? 30 : 60,
          idleFps: 15,
          idleTimeoutMs: 10_000,
          lastActivityMs: () => callbacks.getLastActivityMs(),
          isHidden: () =>
            callbacks.isDisposed() ||
            (typeof document !== "undefined" && document.visibilityState === "hidden") ||
            (callbacks.isFrozen() &&
              cameraRig.getState().isSettled &&
              (typeof performance !== "undefined" ? performance.now() : Date.now()) -
                callbacks.getLastActivityMs() >
                750),
          isBusy: () => callbacks.isBusy(),
          dprCapWhenBusy: 1.5,
          baseDpr,
          autoShedBloomMs: 4.0,
          autoShedBloomFrames: 10,
          onFrameRendered: (rendered) => callbacks.onFrameRendered(rendered)
        })
      }

      return {
        world,
        gpu,
        cameraRig,
        pickService,
        tier1,
        tier2,
        tier3,
        tier4,
        tier5,
        hudChrome
      }
    }).pipe(
      Effect.provideService(World, world),
      Effect.provideService(GpuBackend, gpu),
      Effect.provideService(Scope.Scope, outerScope)
    )

    return runtime
  })

/**
 * Builds the tiered GPU fallback layer:
 * 1. Explicit `opts.gpuLayer` (for deterministic tests)
 * 2. Real `BrowserWebGpuLayer` (`<= 64 MB` VRAM, HDR + quadratic-knee bloom)
 * 3. Automatic `BrowserCanvasLayer` (Canvas2D fallback when WebGPU is absent or fails)
 * 4. Automatic `NativeHeadlessGpuLayer` (for non-canvas test runtimes like happy-dom)
 */
const makeResilientGpuLayer = (
  canvas: HTMLCanvasElement,
  backingW: number,
  backingH: number,
  dpr: number,
  reducedMotion: boolean,
  opts?: MountInferenceHudOptions
): Layer.Layer<GpuBackend> => {
  if (opts?.gpuLayer) {
    return opts.gpuLayer
  }
  const renderGraph = {
    hdrEnabled: true,
    dpr,
    bloom: {
      enabled: !reducedMotion,
      threshold: 0.85,
      knee: 0.25,
      mix: 0.28,
      levels: 4
    },
    exposure: 1.35,
    blackLift: 0.014,
    reducedMotion
  } as const

  const canvas2dRenderGraph = {
    hdrEnabled: false,
    dpr: 1,
    bloom: { enabled: false, levels: 0 },
    exposure: 1.35,
    blackLift: 0.014,
    reducedMotion
  } as const

  const headlessFallback = NativeHeadlessGpuLayer({
    width: Math.min(160, backingW),
    height: Math.min(120, backingH),
    vramBudgetBytes: INFERENCE_HUD_VRAM_BUDGET_BYTES,
    renderGraph: canvas2dRenderGraph
  })

  if (opts?.forceCanvas2d) {
    return BrowserCanvasLayer(canvas, {
      width: backingW,
      height: backingH,
      vramBudgetBytes: INFERENCE_HUD_VRAM_BUDGET_BYTES,
      renderGraph: canvas2dRenderGraph,
      gpu: undefined
    }).pipe(Layer.catch(() => headlessFallback))
  }

  const webGpuLayer = BrowserWebGpuLayer(canvas, {
    width: backingW,
    height: backingH,
    vramBudgetBytes: INFERENCE_HUD_VRAM_BUDGET_BYTES,
    powerPreference: "low-power",
    maxStrokeSegments: 16_384,
    maxDynamicInstances: 4096,
    maxHudQuads: 4096,
    renderGraph
  })

  const canvas2dFallback = BrowserCanvasLayer(canvas, {
    width: backingW,
    height: backingH,
    vramBudgetBytes: INFERENCE_HUD_VRAM_BUDGET_BYTES,
    renderGraph: canvas2dRenderGraph,
    gpu: undefined
  })

  return webGpuLayer.pipe(
    Layer.catch(() => canvas2dFallback),
    Layer.catch(() => headlessFallback)
  )
}

/**
 * Extended internal mount entry point exposing deterministic test & E2E inspection handles
 * while keeping `mountInferenceHud(container, bridge)` 100% compatible with `BareApp.ts`.
 */
export async function mountInferenceHudWithOptions(
  container: HTMLElement,
  bridge: InferenceHudBridge,
  options?: MountInferenceHudOptions
): Promise<MountedInferenceHudExtended> {
  const initialPrefs = bridge.getPrefs()
  let activeTier: InferenceViewerTier = normalizeInferenceViewerTier(initialPrefs.defaultTier, 1)
  let accentMode: InferenceViewerAccent = initialPrefs.accentMode === "mono" ? "mono" : "cyan"
  const reducedMotion = prefersReducedMotion()
  let disposed = false
  let lastActivityMs = typeof performance !== "undefined" ? performance.now() : Date.now()
  let renderedFrameCount = 0
  let lastViewProj: Float32Array | null = null
  let lastCameraEye: Vec3Tuple = [12, 12, 22]

  const store = createInferenceHudStore()
  const initialFrame = bridge.getLatestFrame()
  if (initialFrame) {
    store.push(initialFrame)
  }

  // Build crisp Institute Noir container DOM preserving every existing data-testid
  const root = document.createElement("div")
  root.className = "oa-ihud-root"
  root.setAttribute("data-testid", "inference-hud-host")
  root.setAttribute("data-tier", String(activeTier))
  root.setAttribute("data-accent", accentMode)
  root.setAttribute("data-frozen", "false")
  root.setAttribute("data-backend", "headless")

  const canvas = document.createElement("canvas")
  canvas.className = "oa-ihud-canvas"
  canvas.setAttribute("data-testid", "inference-hud-canvas")
  canvas.setAttribute("aria-label", "Live 3D inference telemetry visualization")
  root.appendChild(canvas)

  // Top HUD rail: model/phase/provenance on left, tier/accent/freeze/reset controls on right
  const topRail = document.createElement("div")
  topRail.className = "oa-ihud-top-rail"

  const titleCard = document.createElement("div")
  titleCard.className = "oa-ihud-card oa-ihud-title-card"

  const headlineEl = document.createElement("div")
  headlineEl.className = "oa-ihud-headline"
  headlineEl.setAttribute("data-testid", "inference-hud-headline")

  const badgeRow = document.createElement("div")
  badgeRow.className = "oa-ihud-badge-row"

  const phasePill = document.createElement("span")
  phasePill.className = "oa-ihud-phase-pill"
  phasePill.setAttribute("data-testid", "inference-hud-phase")

  const provenanceChip = document.createElement("span")
  provenanceChip.className = "oa-ihud-provenance"
  provenanceChip.setAttribute("data-testid", "inference-hud-provenance")

  badgeRow.append(phasePill, provenanceChip)

  const advisoryStrip = document.createElement("div")
  advisoryStrip.className = "oa-ihud-advisory"
  advisoryStrip.setAttribute("data-testid", "inference-hud-advisory")
  advisoryStrip.style.display = "none"

  titleCard.append(headlineEl, badgeRow, advisoryStrip)

  const controlsBar = document.createElement("div")
  controlsBar.className = "oa-ihud-controls"

  const tierButtons = new Map<InferenceViewerTier, HTMLButtonElement>()
  for (const spec of TIER_SPECS) {
    const btn = document.createElement("button")
    btn.type = "button"
    btn.className = "oa-ihud-chip-btn"
    btn.textContent = spec.shortLabel
    btn.title = `${spec.title} (${spec.id})`
    btn.setAttribute("data-testid", `inference-hud-tier-${spec.id}`)
    btn.addEventListener("click", () => {
      applyTier(spec.id, true)
    })
    tierButtons.set(spec.id, btn)
    controlsBar.appendChild(btn)
  }

  const accentBtn = document.createElement("button")
  accentBtn.type = "button"
  accentBtn.className = "oa-ihud-chip-btn"
  accentBtn.setAttribute("data-testid", "inference-hud-accent-toggle")
  accentBtn.title = "Toggle Monochrome / Grid Cyan accent (M)"
  accentBtn.addEventListener("click", () => {
    toggleAccent(true)
  })

  const freezeBtn = document.createElement("button")
  freezeBtn.type = "button"
  freezeBtn.className = "oa-ihud-chip-btn"
  freezeBtn.setAttribute("data-testid", "inference-hud-freeze-toggle")
  freezeBtn.title = "Freeze / resume live telemetry (Space)"
  freezeBtn.addEventListener("click", () => {
    toggleFreeze()
  })

  const exportTraceBtn = document.createElement("button")
  exportTraceBtn.type = "button"
  exportTraceBtn.className = "oa-ihud-chip-btn"
  exportTraceBtn.setAttribute("data-testid", "inference-hud-export-trace")
  exportTraceBtn.textContent = "EXPORT TRACE"
  exportTraceBtn.title = "Export sanitized .oa-trace.json replay capture"
  exportTraceBtn.addEventListener("click", () => {
    void triggerExportTrace()
  })

  let popoutBtn: HTMLButtonElement | null = null
  if (typeof bridge.onTogglePopout === "function") {
    popoutBtn = document.createElement("button")
    popoutBtn.type = "button"
    popoutBtn.className = "oa-ihud-chip-btn"
    popoutBtn.setAttribute("data-testid", "inference-hud-popout-toggle")
    const isPopped = bridge.isPoppedOut?.() === true
    popoutBtn.textContent = isPopped ? "DOCK" : "POP OUT"
    popoutBtn.title = isPopped
      ? "Dock 3D Inference HUD back into main window (Cmd+Shift+Opt+I)"
      : "Pop out 3D Inference HUD into a separate window (Cmd+Shift+Opt+I)"
    popoutBtn.addEventListener("click", () => {
      void bridge.onTogglePopout?.()
    })
  }

  controlsBar.append(accentBtn, freezeBtn, exportTraceBtn)
  if (popoutBtn) {
    controlsBar.appendChild(popoutBtn)
  }
  topRail.append(titleCard, controlsBar)
  root.appendChild(topRail)

  // Bottom HUD rail: selected entity inspector + interactive replay scrubber + tier caption + metrics + subagent chips
  const bottomRail = document.createElement("div")
  bottomRail.className = "oa-ihud-bottom-rail"

  const inspectorCard = document.createElement("div")
  inspectorCard.className = "oa-ihud-inspector"
  inspectorCard.setAttribute("data-testid", "inference-hud-inspector")

  const inspectorTextWrap = document.createElement("div")
  inspectorTextWrap.className = "oa-ihud-inspector-text"

  const inspectorTitleEl = document.createElement("div")
  inspectorTitleEl.className = "oa-ihud-inspector-title"

  const inspectorDetailEl = document.createElement("div")
  inspectorDetailEl.className = "oa-ihud-inspector-detail"

  inspectorTextWrap.append(inspectorTitleEl, inspectorDetailEl)

  const openTranscriptBtn = document.createElement("button")
  openTranscriptBtn.type = "button"
  openTranscriptBtn.className = "oa-ihud-chip-btn oa-ihud-open-transcript-btn"
  openTranscriptBtn.setAttribute("data-testid", "inference-hud-open-transcript")
  openTranscriptBtn.textContent = "OPEN TRANSCRIPT"
  openTranscriptBtn.style.display = "none"
  openTranscriptBtn.addEventListener("click", () => {
    const subId = selectedEntity?.subagentId
    if (subId) {
      bridge.onOpenSubagentTranscript?.(subId)
    }
  })

  inspectorCard.append(inspectorTextWrap, openTranscriptBtn)

  // Interactive Replay Timeline Scrubber bar (connected to 600-frame TelemetryRingBuffer + ReplayController)
  const replayBar = document.createElement("div")
  replayBar.className = "oa-ihud-replay-bar"
  replayBar.setAttribute("data-testid", "inference-hud-replay-bar")

  const replayHeader = document.createElement("div")
  replayHeader.className = "oa-ihud-replay-header"

  const replayStatusBtn = document.createElement("button")
  replayStatusBtn.type = "button"
  replayStatusBtn.className = "oa-ihud-replay-status"
  replayStatusBtn.setAttribute("data-testid", "inference-hud-replay-status")
  replayStatusBtn.title = "Freeze or resume live replay (Space)"
  replayStatusBtn.addEventListener("click", () => {
    toggleFreeze()
  })

  const liveDotEl = document.createElement("span")
  liveDotEl.className = "oa-ihud-live-dot"
  liveDotEl.setAttribute("data-live", "true")

  const replayLabelEl = document.createElement("span")
  replayLabelEl.className = "oa-ihud-replay-label"
  replayLabelEl.setAttribute("data-testid", "inference-hud-replay-label")
  replayLabelEl.textContent = "LIVE"

  replayStatusBtn.append(liveDotEl, replayLabelEl)

  const replayActions = document.createElement("div")
  replayActions.className = "oa-ihud-replay-actions"

  const stepPrevBtn = document.createElement("button")
  stepPrevBtn.type = "button"
  stepPrevBtn.className = "oa-ihud-chip-btn oa-ihud-step-btn"
  stepPrevBtn.setAttribute("data-testid", "inference-hud-step-prev")
  stepPrevBtn.setAttribute("aria-label", "Previous telemetry frame")
  stepPrevBtn.title = "Step backward 1 frame (←)"
  stepPrevBtn.textContent = "◀"
  stepPrevBtn.addEventListener("click", () => {
    scrubDelta(-1)
  })

  const stepNextBtn = document.createElement("button")
  stepNextBtn.type = "button"
  stepNextBtn.className = "oa-ihud-chip-btn oa-ihud-step-btn"
  stepNextBtn.setAttribute("data-testid", "inference-hud-step-next")
  stepNextBtn.setAttribute("aria-label", "Next telemetry frame")
  stepNextBtn.title = "Step forward 1 frame (→)"
  stepNextBtn.textContent = "▶"
  stepNextBtn.addEventListener("click", () => {
    scrubDelta(1)
  })

  const makeJumpBtn = (
    label: string,
    kind: ReplayPhaseMarkerKind,
    testId: string,
    title: string
  ): HTMLButtonElement => {
    const btn = document.createElement("button")
    btn.type = "button"
    btn.className = "oa-ihud-chip-btn oa-ihud-jump-btn"
    btn.setAttribute("data-testid", testId)
    btn.setAttribute("data-marker-kind", kind)
    btn.textContent = label
    btn.title = title
    btn.style.display = "none"
    btn.addEventListener("click", (ev) => {
      jumpToPhase(kind, ev.shiftKey ? "next" : "prev")
    })
    return btn
  }

  const jumpPrefillBtn = makeJumpBtn(
    "PREFILL",
    "prefill",
    "inference-hud-jump-prefill",
    "Jump to Prefill marker (Shift+Click for next)"
  )
  const jumpToolBtn = makeJumpBtn(
    "TOOL",
    "tool_call",
    "inference-hud-jump-tool",
    "Jump to Tool Call marker (Shift+Click for next)"
  )
  const jumpRejectBtn = makeJumpBtn(
    "REJECT",
    "dspark_reject",
    "inference-hud-jump-reject",
    "Jump to DSpark Reject marker (Shift+Click for next)"
  )

  const returnLiveBtn = document.createElement("button")
  returnLiveBtn.type = "button"
  returnLiveBtn.className = "oa-ihud-chip-btn oa-ihud-return-live-btn"
  returnLiveBtn.setAttribute("data-testid", "inference-hud-return-live")
  returnLiveBtn.textContent = "RETURN TO LIVE"
  returnLiveBtn.title = "Snap back to live telemetry stream"
  returnLiveBtn.style.display = "none"
  returnLiveBtn.addEventListener("click", () => {
    returnToLive()
  })

  replayActions.append(
    stepPrevBtn,
    stepNextBtn,
    jumpPrefillBtn,
    jumpToolBtn,
    jumpRejectBtn,
    returnLiveBtn
  )
  replayHeader.append(replayStatusBtn, replayActions)

  const scrubberWrap = document.createElement("div")
  scrubberWrap.className = "oa-ihud-scrubber-wrap"

  const scrubberTicksEl = document.createElement("div")
  scrubberTicksEl.className = "oa-ihud-scrubber-ticks"
  scrubberTicksEl.setAttribute("data-testid", "inference-hud-scrubber-ticks")

  const scrubberInput = document.createElement("input")
  scrubberInput.type = "range"
  scrubberInput.className = "oa-ihud-scrubber"
  scrubberInput.min = "0"
  scrubberInput.max = "0"
  scrubberInput.step = "1"
  scrubberInput.value = "0"
  scrubberInput.setAttribute("data-testid", "inference-hud-scrubber")
  scrubberInput.setAttribute("aria-label", "Inference telemetry replay timeline scrubber")
  scrubberInput.addEventListener("input", () => {
    const parsed = Number.parseInt(scrubberInput.value, 10)
    if (Number.isFinite(parsed)) {
      seekIndex(parsed)
    }
  })
  scrubberInput.addEventListener("keydown", (ev) => {
    if (ev.key === " " || ev.code === "Space") {
      ev.preventDefault()
      toggleFreeze()
    }
  })

  scrubberWrap.append(scrubberTicksEl, scrubberInput)
  replayBar.append(replayHeader, scrubberWrap)

  const tierCaption = document.createElement("div")
  tierCaption.className = "oa-ihud-tier-caption"
  tierCaption.setAttribute("data-testid", "inference-hud-tier-caption")

  const metricsGrid = document.createElement("div")
  metricsGrid.className = "oa-ihud-metrics-grid"

  const makeMetricCell = (label: string, testId: string): HTMLSpanElement => {
    const cell = document.createElement("div")
    cell.className = "oa-ihud-metric-cell"
    const lbl = document.createElement("span")
    lbl.className = "oa-ihud-metric-label"
    lbl.textContent = label
    const val = document.createElement("span")
    val.className = "oa-ihud-metric-value"
    val.setAttribute("data-testid", testId)
    val.textContent = "—"
    cell.append(lbl, val)
    metricsGrid.appendChild(cell)
    return val
  }

  const tokVal = makeMetricCell("DECODE", "inference-hud-metric-tok")
  const kvVal = makeMetricCell("KV PREFIX", "inference-hud-metric-kv")
  const ctxVal = makeMetricCell("CONTEXT", "inference-hud-metric-ctx")
  const memVal = makeMetricCell("MEMORY / COST", "inference-hud-metric-mem")

  const subagentsRow = document.createElement("div")
  subagentsRow.className = "oa-ihud-subagents-row"
  subagentsRow.setAttribute("data-testid", "inference-hud-subagents")

  bottomRail.append(inspectorCard, replayBar, tierCaption, metricsGrid, subagentsRow)
  root.appendChild(bottomRail)
  container.appendChild(root)

  const dims = computeBackingDimensions(container, options)
  canvas.width = dims.backingW
  canvas.height = dims.backingH

  const outerScope = Effect.runSync(Scope.make())
  const gpuLayer = makeResilientGpuLayer(
    canvas,
    dims.backingW,
    dims.backingH,
    dims.dpr,
    reducedMotion,
    options
  )

  let runtime: MountedSceneRuntime | null = null
  let selectedEntity: SelectableEntityDescriptor | null = null
  const entityById = new Map<EntityId, SelectableEntityDescriptor>()
  const entityByKey = new Map<string, SelectableEntityDescriptor>()

  const getAllEntities = (): ReadonlyArray<SelectableEntityDescriptor> => {
    if (!runtime) return []
    return [
      ...runtime.tier1.entities,
      ...runtime.tier2.entities,
      ...runtime.tier3.entities,
      ...runtime.tier4.entities,
      ...runtime.tier5.getEntities()
    ]
  }

  const rebuildEntityIndex = (): void => {
    entityById.clear()
    entityByKey.clear()
    const all = getAllEntities()
    for (let i = 0; i < all.length; i++) {
      const ent = all[i]!
      entityByKey.set(ent.key, ent)
      entityById.set(ent.entityId, ent)
      if (ent.aliasEntityIds) {
        for (const aliasId of ent.aliasEntityIds) {
          entityById.set(aliasId, ent)
        }
      }
    }
    if (runtime) {
      runtime.pickService.setBounds(all.map((e) => e.bounds))
    }
    if (selectedEntity && !entityByKey.has(selectedEntity.key)) {
      selectedEntity = null
    }
  }

  const selectEntity = (ent: SelectableEntityDescriptor | null): void => {
    selectedEntity = ent
    const key = ent?.key ?? null
    if (runtime) {
      runtime.tier1.setSelectedKey(key)
      runtime.tier2.setSelectedKey(key)
      runtime.tier3.setSelectedKey(key)
      runtime.tier4.setSelectedKey(key)
      runtime.tier5.setSelectedKey(key)
    }
    syncDom()
  }

  const selectDefaultEntityForTier = (tier: InferenceViewerTier): void => {
    const defaultKey =
      tier === 1
        ? "station:psionic"
        : tier === 2
          ? "tier2:loop-core"
          : tier === 3
            ? "tier3:expert-field"
            : tier === 4
              ? "tier4:stage-serve"
              : "tier5:coordinator"
    const match = entityByKey.get(defaultKey) ?? null
    if (match) {
      selectEntity(match)
    }
  }

  const stepOneFrameSync = (dtSec = 1 / 60): RenderedFrame | null => {
    if (disposed || !runtime) return null
    const rendered = Effect.runSync(
      stepAndRender(dtSec).pipe(
        Effect.provideService(World, runtime.world),
        Effect.provideService(GpuBackend, runtime.gpu)
      )
    )
    renderedFrameCount += 1
    return rendered
  }

  const syncDom = (): void => {
    if (disposed) return
    const frame = store.currentFrame()
    const tierSpec = TIER_SPECS.find((t) => t.id === activeTier) ?? TIER_SPECS[0]!
    const phase: InferencePhase = frame?.phase ?? "idle"
    const provenance = resolveInferenceProvenance(frame, activeTier)
    const backendTag: InferenceHudBackendTag = runtime
      ? mapBackendTag(runtime.gpu.kind)
      : "headless"

    root.setAttribute("data-tier", String(activeTier))
    root.setAttribute("data-accent", accentMode)
    root.setAttribute("data-frozen", store.isFrozen() ? "true" : "false")
    root.setAttribute("data-phase", phase)
    root.setAttribute("data-backend", backendTag)
    root.setAttribute("data-provenance-kind", provenance.kind)
    if (provenance.advisory) {
      root.setAttribute("data-advisory", provenance.advisory)
      advisoryStrip.textContent = provenance.advisory
      advisoryStrip.style.display = "block"
    } else {
      root.removeAttribute("data-advisory")
      advisoryStrip.textContent = ""
      advisoryStrip.style.display = "none"
    }

    headlineEl.textContent = formatModelHeadline(frame)
    phasePill.textContent = PHASE_LABELS[phase]
    phasePill.setAttribute("data-phase", phase)
    provenanceChip.textContent = provenance.label
    provenanceChip.setAttribute("data-provenance-kind", provenance.kind)

    for (const [id, btn] of tierButtons) {
      const selected = id === activeTier
      btn.setAttribute("data-active", selected ? "true" : "false")
      btn.setAttribute("aria-pressed", String(selected))
    }

    accentBtn.textContent = accentMode === "cyan" ? "CYAN" : "MONO"
    accentBtn.setAttribute("data-active", accentMode === "cyan" ? "true" : "false")

    freezeBtn.textContent = store.isFrozen() ? "FROZEN" : "LIVE"
    freezeBtn.setAttribute("data-active", store.isFrozen() ? "true" : "false")

    tierCaption.textContent = `${tierSpec.title} — ${tierSpec.subtitle}`

    // Inspector card readout + 1-click Open Transcript for selected subagent
    if (selectedEntity) {
      const summary = selectedEntity.summarize(frame)
      inspectorTitleEl.textContent = `${selectedEntity.label} · ${summary.subtitle}`
      inspectorDetailEl.textContent = `${summary.line1} · ${summary.line2}`
      if (selectedEntity.subagentId) {
        openTranscriptBtn.style.display = "inline-flex"
        openTranscriptBtn.setAttribute("data-subagent-id", selectedEntity.subagentId)
      } else {
        openTranscriptBtn.style.display = "none"
        openTranscriptBtn.removeAttribute("data-subagent-id")
      }
    } else {
      inspectorTitleEl.textContent = `${tierSpec.title} · INSPECTOR`
      inspectorDetailEl.textContent = "Click any 3D station or subagent pylon to inspect"
      openTranscriptBtn.style.display = "none"
      openTranscriptBtn.removeAttribute("data-subagent-id")
    }

    if (!frame) {
      tokVal.textContent = "—"
      kvVal.textContent = "—"
      ctxVal.textContent = "—"
      memVal.textContent = "—"
    } else {
      const tps = frame.runtime.instantTokPerSec
      const itl = frame.runtime.lastItlMs
      tokVal.textContent =
        tps > 0
          ? `${tps.toFixed(1)} t/s${itl > 0 ? ` · ${Math.round(itl)}ms` : ""}`
          : frame.runtime.prefillMs > 0
            ? `PF ${Math.round(frame.runtime.prefillMs)}ms`
            : "IDLE"

      const kvPct = Math.round(Math.max(0, Math.min(1, frame.runtime.cacheHitRate)) * 100)
      kvVal.textContent =
        frame.runtime.promptTokens > 0
          ? `${kvPct}% (${formatTokensCompact(frame.runtime.cachedTokens)})`
          : "—"

      const ctxPct =
        frame.runtime.ctxLimit > 0
          ? Math.round((frame.runtime.promptTokens / frame.runtime.ctxLimit) * 100)
          : 0
      ctxVal.textContent =
        frame.runtime.ctxLimit > 0
          ? `${formatTokensCompact(frame.runtime.promptTokens)} / ${formatTokensCompact(frame.runtime.ctxLimit)} (${ctxPct}%)`
          : "—"

      const usedMb = Math.round(
        frame.hardware.weightsMb + frame.hardware.kvCacheMb + frame.hardware.scratchMb
      )
      const memPart =
        frame.hardware.totalMb > 0
          ? `${(usedMb / 1024).toFixed(1)}/${(frame.hardware.totalMb / 1024).toFixed(0)}GB`
          : frame.hardware.archetype.toUpperCase()
      const dsparkPart = frame.runtime.dsparkActive ? " · DSPARK" : ""
      memVal.textContent = `${memPart} · ${formatUsdCost(frame)}${dsparkPart}`
    }

    // Subagent quick-jump chips (clicking selects in 3D AND invokes onOpenSubagentTranscript)
    const subs = frame?.pipeline.subagents ?? []
    subagentsRow.replaceChildren()
    if (subs.length > 0) {
      subagentsRow.style.display = "flex"
      for (const sub of subs.slice(0, 6)) {
        const chip = document.createElement("button")
        chip.type = "button"
        chip.className = "oa-ihud-subagent-chip"
        chip.setAttribute("data-testid", `inference-hud-subagent-${sub.id}`)
        chip.setAttribute("data-status", sub.status)
        chip.textContent = `${sub.label} · ${sub.status.toUpperCase()}`
        chip.addEventListener("click", () => {
          const ent = entityByKey.get(`subagent:${sub.id}`) ?? null
          if (ent) selectEntity(ent)
          bridge.onOpenSubagentTranscript?.(sub.id)
        })
        subagentsRow.appendChild(chip)
      }
    } else {
      subagentsRow.style.display = "none"
    }

    syncReplayBar()
  }

  let lastTicksSig = ""

  const syncReplayBar = (): void => {
    if (disposed) return
    const frame = store.currentFrame()
    const latest = store.latestFrame()
    const frozen = store.isFrozen()
    const count = store.frameCount()
    const curIdx = store.currentIndex()
    const maxIdx = Math.max(0, count - 1)
    const displayIdx = curIdx >= 0 ? curIdx : maxIdx

    liveDotEl.setAttribute("data-live", frozen ? "false" : "true")
    replayStatusBtn.setAttribute("data-frozen", frozen ? "true" : "false")
    replayLabelEl.textContent = formatReplayStatusLabel(frame, latest, frozen)

    scrubberInput.min = "0"
    scrubberInput.max = String(maxIdx)
    scrubberInput.value = String(displayIdx)
    scrubberInput.disabled = count <= 1

    stepPrevBtn.disabled = count <= 1 || displayIdx <= 0
    stepNextBtn.disabled = count <= 1 || displayIdx >= maxIdx
    returnLiveBtn.style.display = frozen ? "inline-flex" : "none"
    exportTraceBtn.disabled = count === 0

    if (popoutBtn) {
      const isPopped = bridge.isPoppedOut?.() === true
      popoutBtn.textContent = isPopped ? "DOCK" : "POP OUT"
      popoutBtn.setAttribute("data-popped-out", isPopped ? "true" : "false")
    }

    const oldestSeq = count > 0 ? (store.ring.oldest()?.seq ?? -1) : -1
    const latestSeq = latest?.seq ?? -1
    const ticksSig = `${count}:${oldestSeq}:${latestSeq}`
    if (ticksSig !== lastTicksSig) {
      lastTicksSig = ticksSig
      const markers = store.phaseMarkers()
      let hasPrefill = false
      let hasTool = false
      let hasReject = false
      scrubberTicksEl.replaceChildren()
      for (const marker of markers) {
        if (marker.kind === "prefill") hasPrefill = true
        else if (marker.kind === "tool_call") hasTool = true
        else if (marker.kind === "dspark_reject") hasReject = true

        const tick = document.createElement("span")
        tick.className = "oa-ihud-scrubber-tick"
        tick.setAttribute("data-marker-kind", marker.kind)
        tick.setAttribute("data-seq", String(marker.seq))
        tick.style.left = `${(marker.normalizedPos * 100).toFixed(2)}%`
        scrubberTicksEl.appendChild(tick)
      }
      jumpPrefillBtn.style.display = hasPrefill ? "inline-flex" : "none"
      jumpToolBtn.style.display = hasTool ? "inline-flex" : "none"
      jumpRejectBtn.style.display = hasReject ? "inline-flex" : "none"
    }
  }

  const triggerExportTrace = async (): Promise<void> => {
    lastActivityMs = typeof performance !== "undefined" ? performance.now() : Date.now()
    const frames = store.framesSnapshot()
    if (frames.length === 0) return
    if (typeof bridge.onExportTrace === "function") {
      await bridge.onExportTrace(frames)
      return
    }
    // Graceful browser file-download fallback when Electron IPC is absent
    if (typeof document === "undefined" || typeof Blob !== "function" || typeof URL === "undefined") {
      return
    }
    const serialized = serializeSanitizedInferenceTrace({ frames })
    const stamp = new Date().toISOString().replace(/[:.]/g, "-")
    const blob = new Blob([`${serialized.json}\n`], { type: "application/json" })
    const url = URL.createObjectURL(blob)
    try {
      const link = document.createElement("a")
      link.href = url
      link.download = `openagents-trace-${stamp}.oa-trace.json`
      link.style.display = "none"
      document.body.appendChild(link)
      link.click()
      link.remove()
    } finally {
      URL.revokeObjectURL(url)
    }
  }

  const applyTier = (tier: InferenceViewerTier, persist: boolean): void => {
    const next = normalizeInferenceViewerTier(tier, activeTier)
    lastActivityMs = typeof performance !== "undefined" ? performance.now() : Date.now()
    activeTier = next
    if (runtime) {
      runtime.cameraRig.flyToIndex(next - 1, {
        durationMs: 420,
        instant: reducedMotion
      })
    }
    selectDefaultEntityForTier(next)
    if (persist) {
      bridge.updatePrefs({ defaultTier: next })
    }
    syncDom()
    if (store.isFrozen() || options?.disableRenderLoop) {
      stepOneFrameSync(1 / 60)
    }
  }

  const toggleAccent = (persist: boolean): void => {
    lastActivityMs = typeof performance !== "undefined" ? performance.now() : Date.now()
    accentMode = accentMode === "cyan" ? "mono" : "cyan"
    if (persist) {
      bridge.updatePrefs({ accentMode })
    }
    syncDom()
    if (store.isFrozen() || options?.disableRenderLoop) {
      stepOneFrameSync(1 / 60)
    }
  }

  const toggleFreeze = (): void => {
    lastActivityMs = typeof performance !== "undefined" ? performance.now() : Date.now()
    store.toggleFreeze()
    syncDom()
    stepOneFrameSync(0)
  }

  const scrubDelta = (delta: number): void => {
    lastActivityMs = typeof performance !== "undefined" ? performance.now() : Date.now()
    store.stepDelta(delta)
    syncDom()
    stepOneFrameSync(0)
  }

  const seekIndex = (index: number): number => {
    lastActivityMs = typeof performance !== "undefined" ? performance.now() : Date.now()
    const target = store.seekIndex(index)
    syncDom()
    stepOneFrameSync(0)
    return target
  }

  const scrubNormalized = (t: number): number => {
    lastActivityMs = typeof performance !== "undefined" ? performance.now() : Date.now()
    const target = store.scrubNormalized(t)
    syncDom()
    stepOneFrameSync(0)
    return target
  }

  const jumpToPhase = (kind: ReplayPhaseMarkerKind, direction: "next" | "prev" = "prev"): number => {
    lastActivityMs = typeof performance !== "undefined" ? performance.now() : Date.now()
    const target = store.jumpToPhase(kind, direction)
    if (target >= 0) {
      syncDom()
      stepOneFrameSync(0)
    }
    return target
  }

  const returnToLive = (): void => {
    lastActivityMs = typeof performance !== "undefined" ? performance.now() : Date.now()
    store.returnToLive()
    syncDom()
    stepOneFrameSync(0)
  }

  const handlePickResult = (ev: PickEvent, focusCamera = false): void => {
    if (ev.entityId === null) return
    const ent = entityById.get(ev.entityId) ?? null
    if (!ent) return
    selectEntity(ent)
    if (focusCamera && runtime) {
      if (ent.tier !== activeTier) {
        activeTier = ent.tier
      }
      runtime.cameraRig.focusPoint(ent.anchor, ent.focusRadius, {
        durationMs: 420,
        instant: reducedMotion
      })
      syncDom()
    }
    if (store.isFrozen() || options?.disableRenderLoop) {
      stepOneFrameSync(1 / 60)
    }
  }

  const callbacks: SceneCallbacks = {
    getTier: () => activeTier,
    getAccentMode: () => accentMode,
    isDisposed: () => disposed,
    isFrozen: () => store.isFrozen(),
    isBusy: () => {
      const ph = store.currentFrame()?.phase ?? "idle"
      return ph !== "idle" && ph !== "aborted"
    },
    getLastActivityMs: () => lastActivityMs,
    markActivity: () => {
      lastActivityMs = typeof performance !== "undefined" ? performance.now() : Date.now()
    },
    onBookmarkKey: (tier) => {
      applyTier(tier, true)
    },
    onToggleAccentKey: () => {
      toggleAccent(true)
    },
    onToggleFreezeKey: () => {
      toggleFreeze()
    },
    onResetKey: () => {
      applyTier(1, false)
    },
    onScrubDeltaKey: (delta) => {
      scrubDelta(delta)
    },
    onPickEvent: (ev) => {
      if (ev.kind === "select" || ev.kind === "double_click") {
        handlePickResult(ev, ev.kind === "double_click")
      }
    },
    onDoubleClickCanvas: (xPx, yPx) => {
      if (!runtime) return false
      const gx = (xPx / Math.max(1, canvas.clientWidth || dims.cssW)) * runtime.gpu.width
      const gy = (yPx / Math.max(1, canvas.clientHeight || dims.cssH)) * runtime.gpu.height
      void Effect.runPromise(
        runtime.pickService.pickDoubleClick(gx, gy).pipe(
          Effect.tap((ev) => Effect.sync(() => handlePickResult(ev, true))),
          Effect.catch(() => Effect.void)
        )
      )
      return true
    },
    onCaptureCamera: (viewProj, eye) => {
      lastViewProj = viewProj
      lastCameraEye = eye
    },
    onFrameTick: (elapsed, dt) => {
      if (!runtime || disposed) return
      const frame = store.currentFrame()
      const mono = accentMode === "mono"
      const effectiveDt = store.isFrozen() ? 0 : dt
      runtime.tier1.update(frame, elapsed, effectiveDt, mono)
      runtime.tier2.update(frame, elapsed, effectiveDt, mono)
      runtime.tier3.update(frame, elapsed, effectiveDt, mono)
      runtime.tier4.update(frame, elapsed, effectiveDt, mono)
      const subagentsChanged = runtime.tier5.update(frame, elapsed, effectiveDt, mono)
      if (subagentsChanged) {
        rebuildEntityIndex()
      }

      const activeTierEntities =
        activeTier === 1
          ? runtime.tier1.entities
          : activeTier === 2
            ? runtime.tier2.entities
            : activeTier === 3
              ? runtime.tier3.entities
              : activeTier === 4
                ? runtime.tier4.entities
                : runtime.tier5.getEntities()

      const activeDpr = runtime.gpu.getRenderGraphConfig().dpr
      const measuredTopH = topRail.offsetHeight || 0
      const measuredBottomH = bottomRail.offsetHeight || 0
      const scaleY = (runtime.gpu.height / activeDpr) / Math.max(1, canvas.clientHeight || dims.cssH)
      runtime.hudChrome.render({
        viewportWidth: runtime.gpu.width / activeDpr,
        viewportHeight: runtime.gpu.height / activeDpr,
        topInsetPx: measuredTopH > 0 ? Math.round((measuredTopH + 18) * scaleY) : undefined,
        bottomInsetPx: measuredBottomH > 0 ? Math.round((measuredBottomH + 18) * scaleY) : undefined,
        elapsed,
        dt: effectiveDt,
        tier: activeTier,
        accentMode,
        reducedMotion,
        store,
        frame,
        selectedEntity,
        tierCalloutEntities: activeTierEntities,
        viewProj: lastViewProj,
        cameraEye: lastCameraEye,
        backendKind: runtime.gpu.kind,
        timings: runtime.gpu.getFrameTimings()
      })
    },
    onFrameRendered: () => {
      renderedFrameCount += 1
    }
  }

  // Mount full Effect Scope + 5-tier 3D scene graph
  try {
    runtime = await Effect.runPromise(
      buildInferenceHudSceneEffect(
        canvas,
        gpuLayer,
        outerScope,
        activeTier,
        reducedMotion,
        dims.dpr,
        options?.disableRenderLoop ?? false,
        callbacks
      )
    )
  } catch (err) {
    await Effect.runPromise(Scope.close(outerScope, Exit.void))
    root.remove()
    throw err
  }

  rebuildEntityIndex()
  selectDefaultEntityForTier(activeTier)
  syncDom()
  // Render one synced frame after initial selection so Reticle + Inspector are locked immediately
  stepOneFrameSync(1 / 60)

  // Subscribe to live telemetry frames
  const unsubFrames = bridge.subscribeFrames((frame) => {
    if (disposed) return
    lastActivityMs = typeof performance !== "undefined" ? performance.now() : Date.now()
    store.push(frame)
    if (!store.isFrozen()) {
      syncDom()
      if (options?.disableRenderLoop) {
        stepOneFrameSync(1 / 60)
      }
    } else {
      syncReplayBar()
    }
  })

  // Optional ResizeObserver keeps interaction responsive (non-destructive)
  let resizeObserver: ResizeObserver | null = null
  if (typeof ResizeObserver === "function") {
    resizeObserver = new ResizeObserver(() => {
      if (disposed) return
      lastActivityMs = typeof performance !== "undefined" ? performance.now() : Date.now()
      if (store.isFrozen() || options?.disableRenderLoop) {
        stepOneFrameSync(0)
      }
    })
    resizeObserver.observe(container)
  }

  const getDiagnostics = (): InferenceHudDiagnostics => {
    const frame = store.currentFrame()
    const prov = resolveInferenceProvenance(frame, activeTier)
    const timings = runtime
      ? runtime.gpu.getFrameTimings()
      : {
          frame: 0,
          cpuEncodeMs: 0,
          gpuPassMs: 0,
          drawCalls: 0,
          triangles: 0,
          strokeSegments: 0,
          instanceCount: 0,
          hudQuads: 0,
          bloomActive: false,
          vramAllocatedBytes: 0,
          vramBudgetBytes: INFERENCE_HUD_VRAM_BUDGET_BYTES
        }
    return {
      backend: runtime ? mapBackendTag(runtime.gpu.kind) : "headless",
      rawBackendKind: runtime ? runtime.gpu.kind : "software",
      activeTier,
      accentMode,
      frozen: store.isFrozen(),
      replayMode: store.mode(),
      replayCount: store.frameCount(),
      replayIndex: store.currentIndex(),
      replaySeq: frame ? frame.seq : null,
      frozenOffsetSec: store.isFrozen() ? store.frozenOffsetSeconds() : 0,
      drawCalls: timings.drawCalls,
      triangles: timings.triangles,
      strokeSegments: timings.strokeSegments,
      instanceCount: timings.instanceCount,
      hudQuads: timings.hudQuads,
      bloomActive: timings.bloomActive,
      vramBytes: runtime ? runtime.gpu.vramAllocatedBytes() : 0,
      vramBudgetBytes: timings.vramBudgetBytes,
      liveResources: runtime ? runtime.gpu.liveResourceCount() : 0,
      selectedKey: selectedEntity?.key ?? null,
      selectedSubagentId: selectedEntity?.subagentId ?? null,
      provenanceKind: prov.kind,
      provenanceLabel: prov.label,
      advisory: prov.advisory,
      frameCount: renderedFrameCount
    }
  }

  const dispose = async (): Promise<void> => {
    if (disposed) return
    disposed = true
    if (resizeObserver !== null) {
      resizeObserver.disconnect()
      resizeObserver = null
    }
    unsubFrames()
    await Effect.runPromise(Scope.close(outerScope, Exit.void))
    canvas.width = 0
    canvas.height = 0
    root.remove()
  }

  return {
    getActiveTier: () => activeTier,
    setTier: (tier) => {
      applyTier(tier, false)
    },
    dispose,
    getDiagnostics,
    stepFrame: (dtSec = 1 / 60) => stepOneFrameSync(dtSec),
    selectEntityByKey: (key) => {
      if (key === null) {
        selectEntity(null)
        return true
      }
      const ent = entityByKey.get(key) ?? null
      if (!ent) return false
      selectEntity(ent)
      if (store.isFrozen() || options?.disableRenderLoop) {
        stepOneFrameSync(1 / 60)
      }
      return true
    },
    pickAtClientPoint: async (clientX, clientY) => {
      if (!runtime || disposed) return null
      const r =
        typeof canvas.getBoundingClientRect === "function"
          ? canvas.getBoundingClientRect()
          : { left: 0, top: 0, width: dims.cssW, height: dims.cssH }
      const w = Math.max(1, r.width || canvas.clientWidth || dims.cssW)
      const h = Math.max(1, r.height || canvas.clientHeight || dims.cssH)
      const gx = ((clientX - r.left) / w) * runtime.gpu.width
      const gy = ((clientY - r.top) / h) * runtime.gpu.height
      const ev = await Effect.runPromise(
        runtime.pickService.pickClick(gx, gy).pipe(Effect.catch(() => Effect.succeed(null)))
      )
      if (ev) {
        handlePickResult(ev, false)
      }
      return ev
    },
    getEntityScreenPoint: (key) => {
      if (!lastViewProj) return null
      const ent = entityByKey.get(key)
      if (!ent) return null
      const r =
        typeof canvas.getBoundingClientRect === "function"
          ? canvas.getBoundingClientRect()
          : { left: 0, top: 0, width: dims.cssW, height: dims.cssH }
      const w = Math.max(1, r.width || canvas.clientWidth || dims.cssW)
      const h = Math.max(1, r.height || canvas.clientHeight || dims.cssH)
      const proj = projectWorldToScreen(ent.anchor, lastViewProj, w, h)
      return {
        clientX: r.left + proj.x,
        clientY: r.top + proj.y,
        inFront: proj.inFront
      }
    },
    toggleAccent: () => {
      toggleAccent(true)
    },
    toggleFreeze: () => {
      toggleFreeze()
    },
    scrubDelta: (delta) => {
      scrubDelta(delta)
    },
    seekIndex: (index) => seekIndex(index),
    scrubNormalized: (t) => scrubNormalized(t),
    jumpToPhase: (kind, direction) => jumpToPhase(kind, direction),
    returnToLive: () => {
      returnToLive()
    },
    orbitCameraBy: (deltaThetaRad, deltaPhiRad) => {
      if (!runtime || disposed) return
      lastActivityMs = typeof performance !== "undefined" ? performance.now() : Date.now()
      runtime.cameraRig.orbitBy(deltaThetaRad, deltaPhiRad)
      stepOneFrameSync(1 / 60)
    },
    getCameraState: () => (runtime ? runtime.cameraRig.getState() : null),
    exportTrace: () => triggerExportTrace(),
    getStore: () => store,
    getGpuRef: () => runtime!.gpu
  }
}

export async function mountInferenceHud(
  container: HTMLElement,
  bridge: InferenceHudBridge
): Promise<MountedInferenceHud> {
  return mountInferenceHudWithOptions(container, bridge)
}
