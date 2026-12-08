// Firm reason: 6 (Qwen4-35B-A3B Effect 3D scene orchestrator with resilient WebGPU/Canvas2D/Headless fallback and interactive picking).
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
  startRenderLoop,
  stepAndRender,
  stepCameraRig,
  type CameraRigService,
  type Effect3dError,
  type GpuBackendKind,
  type GpuBackendService,
  type PickEvent,
  type RenderedFrame,
  type Vec3Tuple,
  type WorldService
} from "@openagentsinc/effect-3d"
import {
  makeIdleQwen4TelemetryFrame,
  type Qwen4FocusId,
  type Qwen4InferenceTelemetryFrame,
  type Qwen4ViewerAccent
} from "@openagentsinc/shared/qwen4-inference-telemetry.ts"
import { buildQwen4HudOverlay, type Qwen4HudOverlayHandle } from "./hud-overlay.ts"
import { buildHybridAndMoeSubsystems, type HybridAndMoeHandle } from "./scene-hybrid-moe.ts"
import { buildMtpAndVisionSubsystems, type MtpAndVisionHandle } from "./scene-mtp-vision.ts"
import { buildTrunkAndPleSubsystems, type TrunkAndPleHandle } from "./scene-trunk-ple.ts"
import {
  QWEN4_CAMERA_BOOKMARKS,
  bookmarkIndexToFocusId,
  focusIdToBookmarkIndex,
  type MountedQwen4VizScene,
  type Qwen4SelectableEntity
} from "./types.ts"

export const QWEN4_VIZ_VRAM_BUDGET_BYTES = 64 * 1024 * 1024
const TOK_HISTORY_CAP = 64

export interface Qwen4VizSceneCallbacks {
  readonly onSelectFocus?: ((focusId: Qwen4FocusId, layerIndex?: number) => void) | undefined
  readonly onToggleAccent?: (() => void) | undefined
  readonly onToggleFreeze?: (() => void) | undefined
}

export interface MountQwen4VizOptions {
  readonly initialFrame?: Qwen4InferenceTelemetryFrame | undefined
  readonly initialFocus?: Qwen4FocusId | undefined
  readonly initialLayer?: number | undefined
  readonly initialAccent?: Qwen4ViewerAccent | undefined
  readonly gpuLayer?: Layer.Layer<GpuBackend> | undefined
  readonly forceCanvas2d?: boolean | undefined
  readonly width?: number | undefined
  readonly height?: number | undefined
  readonly disableRenderLoop?: boolean | undefined
}

const prefersReducedMotion = (): boolean => {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches
  } catch {
    return false
  }
}

const mapBackendTag = (kind: GpuBackendKind): "webgpu" | "canvas2d" | "headless" => {
  if (kind === "webgpu") return "webgpu"
  if (kind === "canvas2d") return "canvas2d"
  return "headless"
}

const computeBackingDimensions = (
  container: HTMLElement,
  opts?: MountQwen4VizOptions
): {
  readonly cssW: number
  readonly cssH: number
  readonly backingW: number
  readonly backingH: number
  readonly dpr: number
} => {
  const rect =
    typeof container.getBoundingClientRect === "function"
      ? container.getBoundingClientRect()
      : { width: 0, height: 0 }
  const cssW = Math.max(
    240,
    Math.min(1920, Math.round(opts?.width ?? (rect.width || container.clientWidth || 520)))
  )
  const cssH = Math.max(
    220,
    Math.min(1200, Math.round(opts?.height ?? (rect.height || container.clientHeight || 420)))
  )
  const rawDpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1
  let dpr = opts?.forceCanvas2d ? 1 : Math.min(rawDpr, 2)
  while (Math.round(cssW * dpr) * Math.round(cssH * dpr) > 2_000_000 && dpr > 1) {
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

const makeResilientGpuLayer = (
  canvas: HTMLCanvasElement,
  backingW: number,
  backingH: number,
  dpr: number,
  reducedMotion: boolean,
  opts?: MountQwen4VizOptions
): Layer.Layer<GpuBackend> => {
  if (opts?.gpuLayer) {
    return opts.gpuLayer
  }
  const renderGraph = {
    hdrEnabled: true,
    dpr,
    bloom: {
      enabled: !reducedMotion,
      threshold: 1.08,
      knee: 0.35,
      mix: 0.14,
      levels: 4
    },
    exposure: 1.08,
    blackLift: 0.008,
    reducedMotion
  } as const

  const canvas2dRenderGraph = {
    hdrEnabled: false,
    dpr: 1,
    bloom: { enabled: false, levels: 0 },
    exposure: 1.08,
    blackLift: 0.008,
    reducedMotion
  } as const

  const headlessFallback = NativeHeadlessGpuLayer({
    width: Math.min(160, backingW),
    height: Math.min(120, backingH),
    vramBudgetBytes: QWEN4_VIZ_VRAM_BUDGET_BYTES,
    renderGraph: canvas2dRenderGraph
  })

  const canvasFallback = BrowserCanvasLayer(canvas, {
    width: backingW,
    height: backingH,
    vramBudgetBytes: QWEN4_VIZ_VRAM_BUDGET_BYTES,
    renderGraph: canvas2dRenderGraph,
    gpu: undefined
  }).pipe(Layer.catch(() => headlessFallback))

  if (opts?.forceCanvas2d) {
    return canvasFallback
  }

  const navGpu =
    typeof navigator !== "undefined" && "gpu" in navigator
      ? (navigator as unknown as { readonly gpu?: unknown }).gpu
      : undefined
  if (!navGpu) {
    return canvasFallback
  }

  return BrowserWebGpuLayer(canvas, {
    width: backingW,
    height: backingH,
    vramBudgetBytes: QWEN4_VIZ_VRAM_BUDGET_BYTES,
    renderGraph
  }).pipe(Layer.catch(() => canvasFallback))
}

interface InternalSceneRuntime {
  readonly world: WorldService
  readonly gpu: GpuBackendService
  readonly cameraRig: CameraRigService
  readonly trunkPle: TrunkAndPleHandle
  readonly hybridMoe: HybridAndMoeHandle
  readonly mtpVision: MtpAndVisionHandle
  readonly hudOverlay: Qwen4HudOverlayHandle
  readonly allEntities: ReadonlyArray<Qwen4SelectableEntity>
}

interface InternalHooks {
  readonly isDisposed: () => boolean
  readonly isFrozen: () => boolean
  readonly isBusy: () => boolean
  readonly getLastActivityMs: () => number
  readonly markActivity: () => void
  readonly onBookmarkIndex: (index: number) => void
  readonly onReset: () => void
  readonly onToggleFreeze: () => void
  readonly onToggleAccent: () => void
  readonly onPickEvent: (ev: PickEvent) => void
  readonly onCaptureCamera: (viewProj: Float32Array, eye: Vec3Tuple) => void
  readonly onFrameTick: (elapsed: number, dt: number) => void
  readonly onFrameRendered: (frame: RenderedFrame) => void
}

const buildQwen4SceneEffect = (
  canvas: HTMLCanvasElement,
  gpuLayer: Layer.Layer<GpuBackend>,
  outerScope: Scope.Closeable,
  initialBookmarkIndex: number,
  reducedMotion: boolean,
  baseDpr: number,
  disableRenderLoop: boolean,
  hooks: InternalHooks
): Effect.Effect<InternalSceneRuntime, Effect3dError> =>
  Effect.gen(function* () {
    const appLayer = Layer.mergeAll(
      World.layer({ clearColor: [0.014, 0.018, 0.026, 1] }),
      gpuLayer
    )
    const ctx = yield* Layer.buildWithScope(appLayer, outerScope)
    const world = Context.get(ctx, World)
    const gpu = Context.get(ctx, GpuBackend)

    return yield* Effect.gen(function* () {
      yield* world.setClearColor([0.014, 0.018, 0.026, 1])
      yield* world.setAmbientLight(0.34)
      yield* world.setDirectionalLight({ direction: [0.58, 0.94, 0.56], intensity: 1.18 })

      const camHandle = yield* Camera({
        position: [13.2, 12.2, 16.4],
        target: [0.35, 0.35, 0.45],
        fovYDegrees: 42,
        near: 0.15,
        far: 240
      })

      const cameraRig = createCameraRig({
        bookmarks: QWEN4_CAMERA_BOOKMARKS,
        prefersReducedMotion: reducedMotion,
        idleOrbitRadPerSec: 0.036,
        minRadius: 3.4,
        maxRadius: 48,
        world,
        cameraEntityId: camHandle.id
      })
      cameraRig.flyToIndex(initialBookmarkIndex, { instant: true })
      stepCameraRig(cameraRig, 0)

      const trunkPle = yield* buildTrunkAndPleSubsystems()
      const hybridMoe = yield* buildHybridAndMoeSubsystems(trunkPle.packetStream)
      const mtpVision = yield* buildMtpAndVisionSubsystems(trunkPle.packetStream)
      const hudOverlay = yield* buildQwen4HudOverlay()

      const allEntities: ReadonlyArray<Qwen4SelectableEntity> = [
        ...trunkPle.entities,
        ...hybridMoe.entities,
        ...mtpVision.entities
      ]

      const pickService = yield* createPickService(world, gpu, {
        hoverThrottleMs: 67,
        cpuFallback: true,
        bounds: allEntities.map((e) => e.bounds)
      })

      yield* attachCameraControls(canvas, cameraRig, {
        flyDurationMs: 420,
        onBookmarkSelect: (_bm, idx) => {
          if (typeof document !== "undefined" && isEditableEventTarget(document.activeElement)) {
            return
          }
          hooks.onBookmarkIndex(idx)
        },
        onReset: () => {
          if (typeof document !== "undefined" && isEditableEventTarget(document.activeElement)) {
            return
          }
          hooks.onReset()
        },
        onToggleFreeze: () => {
          if (typeof document !== "undefined" && isEditableEventTarget(document.activeElement)) {
            return
          }
          hooks.onToggleFreeze()
        },
        onToggleAccent: () => {
          if (typeof document !== "undefined" && isEditableEventTarget(document.activeElement)) {
            return
          }
          hooks.onToggleAccent()
        },
        onUserInteraction: () => hooks.markActivity()
      })

      yield* pickService.attachDomPicking(canvas, {
        enableHover: false,
        onPickEvent: (ev) => {
          hooks.markActivity()
          hooks.onPickEvent(ev)
        }
      })

      yield* world.onRenderPass("opaque", (passCtx) => {
        hooks.onCaptureCamera(passCtx.snapshot.viewProjMatrix, passCtx.snapshot.cameraEye)
      })

      yield* world.onFrame(({ dt, elapsed }) => {
        if (!hooks.isFrozen() || !cameraRig.getState().isSettled) {
          stepCameraRig(cameraRig, dt)
        }
        hooks.onFrameTick(elapsed, dt)
      })

      const firstRendered = yield* stepAndRender(1 / 60)
      hooks.onFrameRendered(firstRendered)

      if (!disableRenderLoop && gpu.kind !== "software") {
        const isCanvas2d = gpu.kind === "canvas2d"
        yield* startRenderLoop({
          maxFps: isCanvas2d ? 30 : 60,
          idleFps: 15,
          idleTimeoutMs: 10_000,
          lastActivityMs: () => hooks.getLastActivityMs(),
          isHidden: () =>
            hooks.isDisposed() ||
            (typeof document !== "undefined" && document.visibilityState === "hidden"),
          isBusy: () => hooks.isBusy(),
          dprCapWhenBusy: 1.5,
          baseDpr,
          autoShedBloomMs: 4.0,
          autoShedBloomFrames: 10,
          onFrameRendered: (rendered) => hooks.onFrameRendered(rendered)
        })
      }

      return {
        world,
        gpu,
        cameraRig,
        trunkPle,
        hybridMoe,
        mtpVision,
        hudOverlay,
        allEntities
      }
    }).pipe(
      Effect.provideService(World, world),
      Effect.provideService(GpuBackend, gpu),
      Effect.provideService(Scope.Scope, outerScope)
    )
  })

/**
 * Mounts the Qwen4-35B-A3B Effect 3D visualizer inside `container`.
 */
export const mountQwen4VizScene = async (
  container: HTMLElement,
  callbacks: Qwen4VizSceneCallbacks = {},
  options?: MountQwen4VizOptions
): Promise<MountedQwen4VizScene> => {
  const reducedMotion = prefersReducedMotion()
  const dims = computeBackingDimensions(container, options)

  const canvas = container.ownerDocument.createElement("canvas")
  canvas.className = "oa-qwen4-viz-canvas"
  canvas.setAttribute("data-testid", "app-qwen4-viz-canvas")
  canvas.width = dims.backingW
  canvas.height = dims.backingH
  container.replaceChildren(canvas)

  let currentFrame: Qwen4InferenceTelemetryFrame =
    options?.initialFrame ?? makeIdleQwen4TelemetryFrame()
  let currentFocus: Qwen4FocusId = options?.initialFocus ?? "overview"
  let selectedLayer = Math.max(0, Math.min(40, Math.round(options?.initialLayer ?? 1)))
  let accentMode: Qwen4ViewerAccent = options?.initialAccent ?? "cyan"
  let frozen = false
  let showLabels = false
  let currentDpr = dims.dpr
  let disposed = false
  let selectedKey: string | null = null
  let frameCount = 0
  let latestRendered: RenderedFrame | null = null
  let lastViewProj: Float32Array | null = null
  let lastEye: Vec3Tuple = [13.5, 11.8, 16.4]
  let lastActivityMs = typeof performance !== "undefined" ? performance.now() : Date.now()

  const tokHistory = new Float32Array(TOK_HISTORY_CAP)
  let tokHistoryCount = 0
  let lastTokSampleMs = 0

  const recordTokSample = (tokPerSec: number, nowMs: number): void => {
    if (nowMs - lastTokSampleMs < 140 && tokHistoryCount > 0) return
    lastTokSampleMs = nowMs
    if (tokHistoryCount < TOK_HISTORY_CAP) {
      tokHistory[tokHistoryCount] = tokPerSec
      tokHistoryCount += 1
    } else {
      tokHistory.copyWithin(0, 1)
      tokHistory[TOK_HISTORY_CAP - 1] = tokPerSec
    }
  }
  recordTokSample(currentFrame.metrics.decodeTokPerSec, Date.now())

  // arch-allow-effect-run: Scope.make + mountQwen4VizScene boundary bridges DOM mount lifecycle to Effect v4
  const outerScope = Effect.runSync(Scope.make())
  let runtimeRef: InternalSceneRuntime | null = null

  const gpuLayer = makeResilientGpuLayer(
    canvas,
    dims.backingW,
    dims.backingH,
    dims.dpr,
    reducedMotion,
    options
  )

  const selectCalloutCandidates = (
    all: ReadonlyArray<Qwen4SelectableEntity>
  ): ReadonlyArray<Qwen4SelectableEntity> => {
    if (currentFocus === "overview") {
      return all.filter(
        (e) =>
          e.key === "qwen4:ple_ngram" ||
          e.key === "qwen4:moe_256" ||
          e.key === "qwen4:mtp_nextn"
      )
    }
    return all.filter((e) => e.focusId === currentFocus)
  }

  const hooks: InternalHooks = {
    isDisposed: () => disposed,
    isFrozen: () => frozen,
    isBusy: () =>
      currentFrame.phase !== "idle" &&
      currentFrame.phase !== "error" &&
      currentFrame.phase !== "booting",
    getLastActivityMs: () => lastActivityMs,
    markActivity: () => {
      lastActivityMs = typeof performance !== "undefined" ? performance.now() : Date.now()
    },
    onBookmarkIndex: (idx) => {
      const nextFocus = bookmarkIndexToFocusId(idx)
      currentFocus = nextFocus
      callbacks.onSelectFocus?.(nextFocus)
    },
    onReset: () => {
      currentFocus = "overview"
      selectedKey = null
      runtimeRef?.cameraRig.flyToIndex(0)
      callbacks.onSelectFocus?.("overview")
    },
    onToggleFreeze: () => {
      frozen = !frozen
      callbacks.onToggleFreeze?.()
    },
    onToggleAccent: () => {
      accentMode = accentMode === "cyan" ? "monochrome" : "cyan"
      callbacks.onToggleAccent?.()
    },
    onPickEvent: (ev) => {
      if ((ev.kind !== "select" && ev.kind !== "double_click") || !runtimeRef) return
      const hit = runtimeRef.allEntities.find((e) => e.entityId === ev.entityId) ?? null
      if (!hit) {
        selectedKey = null
        return
      }
      selectedKey = hit.key
      currentFocus = hit.focusId
      if (hit.layerIndex !== undefined) {
        selectedLayer = hit.layerIndex
      }
      runtimeRef.cameraRig.flyToIndex(focusIdToBookmarkIndex(hit.focusId))
      callbacks.onSelectFocus?.(hit.focusId, hit.layerIndex)
    },
    onCaptureCamera: (viewProj, eye) => {
      if (!lastViewProj || lastViewProj.length !== viewProj.length) {
        lastViewProj = new Float32Array(viewProj)
      } else {
        lastViewProj.set(viewProj)
      }
      lastEye = [eye[0], eye[1], eye[2]]
    },
    onFrameTick: (elapsed, dt) => {
      if (!runtimeRef) return
      // Keep WebGPU/Canvas2D backing dimensions locked 1:1 to live container CSS bounds (zero aspect stretch!)
      if (!options?.width && !options?.height && runtimeRef.gpu.resize) {
        const liveDims = computeBackingDimensions(container, options)
        if (
          liveDims.backingW !== runtimeRef.gpu.width ||
          liveDims.backingH !== runtimeRef.gpu.height
        ) {
          currentDpr = liveDims.dpr
          // arch-allow-effect-run: Synchronize GPU framebuffer size before rendering current frame
          Effect.runSync(
            runtimeRef.gpu
              .resize(liveDims.backingW, liveDims.backingH)
              .pipe(Effect.catch(() => Effect.void))
          )
        }
      }
      const mono = accentMode === "monochrome"
      if (!frozen) {
        runtimeRef.trunkPle.update(currentFrame, elapsed, dt, mono, selectedKey)
        runtimeRef.hybridMoe.update(currentFrame, elapsed, dt, mono, selectedKey, selectedLayer)
        runtimeRef.mtpVision.update(currentFrame, elapsed, dt, mono, selectedKey, selectedLayer)
      }
      const selectedEntity = selectedKey
        ? (runtimeRef.allEntities.find((e) => e.key === selectedKey) ?? null)
        : null
      const vw = Math.max(1, Math.round(runtimeRef.gpu.width / currentDpr))
      const vh = Math.max(1, Math.round(runtimeRef.gpu.height / currentDpr))
      runtimeRef.hudOverlay.render({
        viewportWidth: vw,
        viewportHeight: vh,
        elapsed,
        dt,
        focusId: currentFocus,
        accentMode,
        frozen,
        showLabels,
        frame: currentFrame,
        tokHistory,
        tokHistoryCount,
        selectedEntity,
        calloutCandidates: selectCalloutCandidates(runtimeRef.allEntities),
        viewProj: lastViewProj,
        cameraEye: lastEye,
        backendKind: runtimeRef.gpu.kind,
        timings: runtimeRef.gpu.getFrameTimings()
      })
    },
    onFrameRendered: (rendered) => {
      latestRendered = rendered
      frameCount += 1
      const backendTag = mapBackendTag(runtimeRef?.gpu.kind ?? "software")
      canvas.setAttribute("data-backend", backendTag)
      canvas.setAttribute("data-frames", String(frameCount))
      canvas.setAttribute("data-draw-calls", String(rendered.drawCalls))
    }
  }

  // arch-allow-effect-run: Mounts Effect 3D scene graph inside DOM container promise boundary
  const sceneRuntime = await Effect.runPromise(
    buildQwen4SceneEffect(
      canvas,
      gpuLayer,
      outerScope,
      focusIdToBookmarkIndex(currentFocus),
      reducedMotion,
      dims.dpr,
      Boolean(options?.disableRenderLoop),
      hooks
    )
  )
  runtimeRef = sceneRuntime

  // Step one post-assign frame so HUD overlay & subsystem instances reflect initialFrame immediately
  // arch-allow-effect-run: Synchronous initial warm-up frame render after runtimeRef binding
  const warmup = Effect.runSync(
    stepAndRender(1 / 60).pipe(
      Effect.provideService(World, sceneRuntime.world),
      Effect.provideService(GpuBackend, sceneRuntime.gpu)
    )
  )
  hooks.onFrameRendered(warmup)

  let resizeObserver: ResizeObserver | null = null
  let resizeRafId: number | null = null
  const applyLiveResize = (): void => {
    if (disposed || !runtimeRef) return
    const next = computeBackingDimensions(container, options)
    currentDpr = next.dpr
    if (runtimeRef.gpu.width !== next.backingW || runtimeRef.gpu.height !== next.backingH) {
      if (runtimeRef.gpu.resize) {
        // arch-allow-effect-run: Resize WebGPU/Canvas2D render targets & swapchain to match live DOM bounds
        Effect.runSync(
          runtimeRef.gpu.resize(next.backingW, next.backingH).pipe(Effect.catch(() => Effect.void))
        )
      } else if (runtimeRef.gpu.kind === "canvas2d") {
        canvas.width = next.backingW
        canvas.height = next.backingH
      }
      // arch-allow-effect-run: Immediately render a crisp frame at the updated aspect ratio
      const resizedFrame = Effect.runSync(
        stepAndRender(1 / 60).pipe(
          Effect.provideService(World, runtimeRef.world),
          Effect.provideService(GpuBackend, runtimeRef.gpu)
        )
      )
      hooks.onFrameRendered(resizedFrame)
    }
    hooks.markActivity()
  }

  if (typeof ResizeObserver !== "undefined") {
    resizeObserver = new ResizeObserver(() => {
      if (disposed || !runtimeRef) return
      if (typeof requestAnimationFrame === "function") {
        if (resizeRafId !== null) return
        resizeRafId = requestAnimationFrame(() => {
          resizeRafId = null
          applyLiveResize()
        })
      } else {
        applyLiveResize()
      }
    })
    resizeObserver.observe(container)
  }

  return {
    dispose: async () => {
      if (disposed) return
      disposed = true
      if (resizeRafId !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(resizeRafId)
        resizeRafId = null
      }
      resizeObserver?.disconnect()
      resizeObserver = null
      // arch-allow-effect-run: Cleanly release all GPU/World resources held in outerScope
      await Effect.runPromise(Scope.close(outerScope, Exit.void))
      if (canvas.parentElement === container) {
        container.replaceChildren()
      }
    },
    setFrame: (frame) => {
      currentFrame = frame
      recordTokSample(frame.metrics.decodeTokPerSec, Date.now())
      hooks.markActivity()
    },
    setFocus: (focusId, instant = false) => {
      if (currentFocus === focusId && !instant) return
      currentFocus = focusId
      hooks.markActivity()
      runtimeRef?.cameraRig.flyToIndex(focusIdToBookmarkIndex(focusId), { instant })
    },
    setSelectedLayer: (layerIndex) => {
      const clamped = Math.max(0, Math.min(40, Math.round(layerIndex)))
      if (selectedLayer === clamped) return
      selectedLayer = clamped
      hooks.markActivity()
    },
    setAccentMode: (accent) => {
      accentMode = accent
      hooks.markActivity()
    },
    setFrozen: (nextFrozen) => {
      frozen = nextFrozen
      hooks.markActivity()
    },
    setShowLabels: (nextShow) => {
      showLabels = nextShow
      hooks.markActivity()
    },
    resizeNow: applyLiveResize,
    stepFrame: (dtSec = 1 / 60) => {
      if (disposed || !runtimeRef) return null
      // arch-allow-effect-run: Deterministic synchronous test/scrub frame step
      const rendered = Effect.runSync(
        stepAndRender(dtSec).pipe(
          Effect.provideService(World, runtimeRef.world),
          Effect.provideService(GpuBackend, runtimeRef.gpu)
        )
      )
      hooks.onFrameRendered(rendered)
      return rendered
    },
    getDiagnostics: () => {
      const timings = runtimeRef?.gpu.getFrameTimings()
      const rawKind = runtimeRef?.gpu.kind ?? "software"
      return {
        backend: mapBackendTag(rawKind),
        rawBackendKind: rawKind,
        focusId: currentFocus,
        accentMode,
        frozen,
        selectedLayer,
        drawCalls: latestRendered?.drawCalls ?? timings?.drawCalls ?? 0,
        triangles: latestRendered?.triangles ?? timings?.triangles ?? 0,
        strokeSegments: latestRendered?.strokeSegments ?? timings?.strokeSegments ?? 0,
        instanceCount: latestRendered?.instanceCount ?? timings?.instanceCount ?? 0,
        hudQuads: latestRendered?.hudQuads ?? timings?.hudQuads ?? 0,
        vramBytes: timings?.vramAllocatedBytes ?? 0,
        frameCount
      }
    }
  }
}

export * from "./types.ts"
