// Firm reason: 6 (Behavioral Surgery 3D Studio orchestrator using @openagentsinc/effect-3d with resilient WebGPU/Canvas2D/Headless fallback and interactive picking across all 5 modes).
import { Context, Effect, Exit, Layer, ManagedRuntime, Scope } from "effect"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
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
  makeDefaultSurgeryStudioSnapshot,
  type SurgeryStudioSnapshot,
  type SurgeryViewerAccent,
  type SurgeryVizMode
} from "@openagentsinc/shared/behavioral-surgery-viz.ts"
import { buildSurgeryHudOverlay, type SurgeryHudOverlayHandle } from "./hud-overlay.ts"
import {
  buildSurgeryGatesAndArms,
  type SurgeryGatesAndArmsHandle
} from "./scene-gates-arms.ts"
import {
  buildSurgeryProjectionAndPipeline,
  type SurgeryProjectionAndPipelineHandle
} from "./scene-projection-pipeline.ts"
import {
  buildSurgerySurfaceSubsystem,
  type SurgerySurfaceHandle
} from "./scene-surface.ts"
import {
  SURGERY_CAMERA_BOOKMARKS,
  bookmarkIndexToSurgeryMode,
  surgeryModeToBookmarkIndex,
  type MountedSurgeryVizScene,
  type SurgerySelectableEntity
} from "./types.ts"

export const SURGERY_VIZ_VRAM_BUDGET_BYTES = 64 * 1024 * 1024

export interface SurgeryVizSceneCallbacks {
  readonly onSelectMode?: ((mode: SurgeryVizMode, layerIndex?: number) => void) | undefined
  readonly onSelectArm?: ((armId: "arm1_base" | "arm2_spellbreaker" | "arm3_psionic") => void) | undefined
  readonly onSelectGate?: ((gateNumber: number) => void) | undefined
  readonly onSelectStage?: ((stageId: string) => void) | undefined
  readonly onToggleAccent?: (() => void) | undefined
  readonly onToggleFreeze?: (() => void) | undefined
}

export interface MountSurgeryVizOptions {
  readonly initialSnapshot?: SurgeryStudioSnapshot | undefined
  readonly initialMode?: SurgeryVizMode | undefined
  readonly initialLayer?: number | undefined
  readonly initialAccent?: SurgeryViewerAccent | undefined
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
  } catch (err) {
    recordNonFatalError("web/surgery-viz", err, "prefers-reduced-motion")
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
  opts?: MountSurgeryVizOptions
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
    Math.min(1920, Math.round(opts?.width ?? (rect.width || container.clientWidth || 560)))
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
  opts?: MountSurgeryVizOptions
): Layer.Layer<GpuBackend> => {
  if (opts?.gpuLayer) {
    return opts.gpuLayer
  }
  const renderGraph = {
    hdrEnabled: true,
    dpr,
    bloom: {
      enabled: !reducedMotion,
      threshold: 1.06,
      knee: 0.35,
      mix: 0.16,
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
    vramBudgetBytes: SURGERY_VIZ_VRAM_BUDGET_BYTES,
    renderGraph: canvas2dRenderGraph
  })

  const canvasFallback = BrowserCanvasLayer(canvas, {
    width: backingW,
    height: backingH,
    vramBudgetBytes: SURGERY_VIZ_VRAM_BUDGET_BYTES,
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
    vramBudgetBytes: SURGERY_VIZ_VRAM_BUDGET_BYTES,
    renderGraph
  }).pipe(Layer.catch(() => canvasFallback))
}

interface InternalSceneRuntime {
  readonly world: WorldService
  readonly gpu: GpuBackendService
  readonly cameraRig: CameraRigService
  readonly surface: SurgerySurfaceHandle
  readonly projPipe: SurgeryProjectionAndPipelineHandle
  readonly gatesArms: SurgeryGatesAndArmsHandle
  readonly hudOverlay: SurgeryHudOverlayHandle
  readonly allEntities: ReadonlyArray<SurgerySelectableEntity>
}

interface InternalHooks {
  readonly isDisposed: () => boolean
  readonly isFrozen: () => boolean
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

const buildSurgerySceneEffect = (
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
      World.layer({ clearColor: [0.008, 0.01, 0.014, 1] }),
      gpuLayer
    )
    const ctx = yield* Layer.buildWithScope(appLayer, outerScope)
    const world = Context.get(ctx, World)
    const gpu = Context.get(ctx, GpuBackend)

    return yield* Effect.gen(function* () {
      yield* world.setClearColor([0.008, 0.01, 0.014, 1])
      yield* world.setAmbientLight(0.35)
      yield* world.setDirectionalLight({ direction: [0.55, 0.95, 0.52], intensity: 1.2 })

      const camHandle = yield* Camera({
        position: [12.0, 10.6, 13.5],
        target: [1.6, 0.55, -0.3],
        fovYDegrees: 42,
        near: 0.15,
        far: 260
      })

      const cameraRig = createCameraRig({
        bookmarks: SURGERY_CAMERA_BOOKMARKS,
        prefersReducedMotion: reducedMotion,
        idleOrbitRadPerSec: 0.032,
        minRadius: 3.4,
        maxRadius: 56,
        world,
        cameraEntityId: camHandle.id
      })
      cameraRig.flyToIndex(initialBookmarkIndex, { instant: true })
      stepCameraRig(cameraRig, 0)

      const surface = yield* buildSurgerySurfaceSubsystem()
      const projPipe = yield* buildSurgeryProjectionAndPipeline(surface.packetStream)
      const gatesArms = yield* buildSurgeryGatesAndArms(surface.packetStream)
      const hudOverlay = yield* buildSurgeryHudOverlay()

      const allEntities: ReadonlyArray<SurgerySelectableEntity> = [
        ...surface.entities,
        ...projPipe.entities,
        ...gatesArms.entities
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
          isBusy: () => false,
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
        surface,
        projPipe,
        gatesArms,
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
 * Mounts the 5-mode Behavioral Surgery 3D Studio inside `container`.
 */
export const mountSurgeryVizScene = async (
  container: HTMLElement,
  callbacks: SurgeryVizSceneCallbacks = {},
  options?: MountSurgeryVizOptions
): Promise<MountedSurgeryVizScene> => {
  const reducedMotion = prefersReducedMotion()
  const dims = computeBackingDimensions(container, options)

  const canvas = container.ownerDocument.createElement("canvas")
  canvas.className = "oa-surgery-viz-canvas"
  canvas.setAttribute("data-testid", "app-surgery-viz-canvas")
  canvas.width = dims.backingW
  canvas.height = dims.backingH
  container.replaceChildren(canvas)

  let currentSnapshot: SurgeryStudioSnapshot =
    options?.initialSnapshot ?? makeDefaultSurgeryStudioSnapshot()
  let currentMode: SurgeryVizMode = options?.initialMode ?? "surface"
  let selectedLayer = Math.max(0, Math.min(61, Math.round(options?.initialLayer ?? 3)))
  let accentMode: SurgeryViewerAccent = options?.initialAccent ?? "cyan"
  let frozen = false
  let showLabels = false
  let currentDpr = dims.dpr
  let disposed = false
  let selectedKey: string | null = null
  let frameCount = 0
  let latestRendered: RenderedFrame | null = null
  let lastViewProj: Float32Array | null = null
  let lastActivityMs = typeof performance !== "undefined" ? performance.now() : Date.now()

  const sceneBoundary = ManagedRuntime.make(Layer.empty)
  const outerScope = sceneBoundary.runSync(Scope.make())
  let runtimeRef: InternalSceneRuntime | null = null

  const gpuLayer = makeResilientGpuLayer(
    canvas,
    dims.backingW,
    dims.backingH,
    dims.dpr,
    reducedMotion,
    options
  )

  const hooks: InternalHooks = {
    isDisposed: () => disposed,
    isFrozen: () => frozen,
    getLastActivityMs: () => lastActivityMs,
    markActivity: () => {
      lastActivityMs = typeof performance !== "undefined" ? performance.now() : Date.now()
    },
    onBookmarkIndex: (index) => {
      const mode = bookmarkIndexToSurgeryMode(index)
      currentMode = mode
      callbacks.onSelectMode?.(mode)
    },
    onReset: () => {
      selectedKey = null
      currentMode = "surface"
      runtimeRef?.cameraRig.flyToIndex(0, { durationMs: 380 })
      callbacks.onSelectMode?.("surface")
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
      if (!runtimeRef) return
      if (ev.entityId === null) {
        selectedKey = null
        return
      }
      const hit = runtimeRef.allEntities.find((e) => e.entityId === ev.entityId) ?? null
      if (!hit) return
      selectedKey = hit.key
      if (hit.mode !== currentMode) {
        currentMode = hit.mode
        runtimeRef.cameraRig.flyToIndex(surgeryModeToBookmarkIndex(hit.mode), { durationMs: 380 })
        callbacks.onSelectMode?.(hit.mode, hit.layerIndex)
      } else if (hit.layerIndex !== undefined) {
        selectedLayer = hit.layerIndex
        callbacks.onSelectMode?.(hit.mode, hit.layerIndex)
      }
      if (hit.armId) callbacks.onSelectArm?.(hit.armId)
      if (hit.gateNumber !== undefined) callbacks.onSelectGate?.(hit.gateNumber)
      if (hit.stageId) callbacks.onSelectStage?.(hit.stageId)
    },
    onCaptureCamera: (viewProj) => {
      lastViewProj = viewProj
    },
    onFrameTick: (elapsed, dt) => {
      const rt = runtimeRef
      if (!rt) return
      const mono = accentMode === "monochrome"
      rt.surface.update(currentSnapshot, elapsed, dt, mono, selectedKey, selectedLayer)
      rt.projPipe.update(currentSnapshot, elapsed, dt, mono, selectedKey)
      rt.gatesArms.update(currentSnapshot, elapsed, dt, mono, selectedKey)

      const selectedEntity =
        selectedKey !== null
          ? (rt.allEntities.find((e) => e.key === selectedKey) ?? null)
          : null
      const candidates = rt.allEntities.filter((e) => e.mode === currentMode)
      rt.hudOverlay.render({
        viewportWidth: canvas.width / Math.max(1, currentDpr),
        viewportHeight: canvas.height / Math.max(1, currentDpr),
        elapsed,
        dt,
        accentMode,
        showLabels,
        snapshot: currentSnapshot,
        selectedEntity,
        calloutCandidates: candidates,
        viewProj: lastViewProj
      })
    },
    onFrameRendered: (rendered) => {
      frameCount += 1
      latestRendered = rendered
    }
  }

  const exit = await sceneBoundary.runPromiseExit(
    buildSurgerySceneEffect(
      canvas,
      gpuLayer,
      outerScope,
      surgeryModeToBookmarkIndex(currentMode),
      reducedMotion,
      dims.dpr,
      Boolean(options?.disableRenderLoop),
      hooks
    )
  )

  if (Exit.isFailure(exit)) {
    await sceneBoundary.runPromise(Scope.close(outerScope, Exit.void))
    await sceneBoundary.dispose()
    throw new Error(`Failed to mount Behavioral Surgery 3D Studio: ${String(exit.cause)}`)
  }

  runtimeRef = exit.value

  const resizeNow = (): void => {
    if (disposed || !runtimeRef) return
    const next = computeBackingDimensions(container, options)
    if (canvas.width === next.backingW && canvas.height === next.backingH) return
    canvas.width = next.backingW
    canvas.height = next.backingH
    currentDpr = next.dpr
    if (runtimeRef.gpu.resize) {
      sceneBoundary.runSync(runtimeRef.gpu.resize(next.backingW, next.backingH))
    }
  }

  let resizeObserver: ResizeObserver | null = null
  if (typeof ResizeObserver !== "undefined") {
    resizeObserver = new ResizeObserver(() => resizeNow())
    resizeObserver.observe(container)
  }

  return {
    dispose: async () => {
      if (disposed) return
      disposed = true
      resizeObserver?.disconnect()
      resizeObserver = null
      runtimeRef = null
      await sceneBoundary.runPromise(Scope.close(outerScope, Exit.void))
      await sceneBoundary.dispose()
      if (canvas.parentElement === container) {
        container.removeChild(canvas)
      }
    },
    setSnapshot: (snapshot) => {
      currentSnapshot = snapshot
      hooks.markActivity()
    },
    setMode: (mode, instant = false) => {
      if (currentMode === mode && !instant) return
      currentMode = mode
      hooks.markActivity()
      runtimeRef?.cameraRig.flyToIndex(surgeryModeToBookmarkIndex(mode), {
        instant,
        durationMs: instant ? 0 : 420
      })
    },
    setSelectedLayer: (layerIndex) => {
      selectedLayer = Math.max(0, Math.min(61, Math.round(layerIndex)))
      hooks.markActivity()
    },
    setAccentMode: (accent) => {
      accentMode = accent
      hooks.markActivity()
    },
    setFrozen: (nextFrozen) => {
      frozen = nextFrozen
    },
    setShowLabels: (show) => {
      showLabels = show
    },
    resizeNow,
    stepFrame: (dtSec = 1 / 60) => {
      if (disposed || !runtimeRef) return null
      const rt = runtimeRef
      const rendered = sceneBoundary.runSync(
        stepAndRender(dtSec).pipe(
          Effect.provideService(World, rt.world),
          Effect.provideService(GpuBackend, rt.gpu)
        )
      )
      latestRendered = rendered
      return rendered
    },
    getDiagnostics: () => {
      const timings = runtimeRef?.gpu.getFrameTimings()
      const rawKind = runtimeRef?.gpu.kind ?? "software"
      return {
        backend: mapBackendTag(rawKind),
        rawBackendKind: rawKind,
        mode: currentMode,
        accentMode,
        frozen,
        selectedLayer,
        selectedArmId: currentSnapshot.selectedArmId,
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
