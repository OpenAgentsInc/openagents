/** @jsxImportSource @openagentsinc/effect-3d */
import { Cause, Context, Effect, Exit, Layer, Queue, Scope, Stream } from "effect"
import {
  AttentionArcs,
  BarSpectrum,
  BrowserCanvasLayer,
  Camera,
  DataConduit,
  DataPacketStream,
  ExpertField,
  GRID_ACCENT_CYAN,
  GRID_CYAN_ACCENT_THEME,
  GRID_MONOCHROME_THEME,
  GRID_MONOCHROME_WHITE,
  GpuBackend,
  GridPlane,
  MonolithBox,
  PylonMesh,
  RingCylinder,
  TensorMatrix,
  World,
  attachCameraControls,
  bindStreamToWorld,
  createCameraRig,
  createHudTrail,
  createPickService,
  createReplayController,
  drawAdvisoryBanner,
  drawHudFrame,
  drawHudText,
  drawLeaderCallout,
  drawReticle,
  drawSegmentedMeter,
  drawTelemetryTrace,
  hudAlpha,
  layoutLeaderCallouts,
  projectWorldToScreen,
  startRenderLoop,
  stepAndRender,
  stepCalloutSight,
  stepCameraRig,
  stepHudTrail,
  createCalloutSight,
  type AttentionArcsHandle,
  type BarSpectrumHandle,
  type CameraBookmark,
  type DataConduitHandle,
  type EntityId,
  type ExpertFieldHandle,
  type GpuBackendKind,
  type GridPlaneController,
  type MonolithHandle,
  type PickEvent,
  type PickableBounds,
  type PylonArchetype,
  type PylonHandle,
  type RenderedFrame,
  type ReplayMode,
  type RgbaTuple,
  type RingCylinderHandle,
  type TensorMatrixHandle,
  type TensorWavefrontMode,
  type Vec3Tuple
} from "@openagentsinc/effect-3d"

/**
 * Flagship domain-agnostic interactive showcase for `@openagentsinc/effect-3d` demonstrating
 * every Phase 1A–1E primitive on The Grid:
 *   - `<GridPlane>` (4m / 24m analytical floor grid + expanding receipt pulse rings)
 *   - All 5 `<PylonMesh>` archetypes (`unified`, `gpu`, `cpu`, `cloud`, `subagent`)
 *   - Dark-core chamfered `<MonolithBox>` with glowing analytical edges & `interiorFill`
 *   - `<DataConduit>` (`bezier`, `manhattan`, `ground`) + single-draw `<DataPacketStream>`
 *   - `<TensorMatrix>` (16x16 GEMM/GEMV), `<ExpertField>` (16x8 = 128 mini-pylons + Top-8 routes),
 *     `<AttentionArcs>`, `<RingCylinder>` (48 slots + wrap pointer + snapshots), `<BarSpectrum>` (12 bars)
 *   - Post-tonemap monochrome sci-fi HUD (`<HudFrame>`, `<Reticle>`, `<TelemetryTrace>`,
 *     `<SegmentedMeter>` + `HudTrail`, `<LeaderCallout>`, `<AdvisoryBanner>`, `<MsdfText>`)
 *   - `CameraRig` damped spring orbit + 5 bookmarks (`1–5`), `PickService` GPU+CPU click-to-lock,
 *     600-frame `ReplayController` (`Space` freeze + `←`/`→` scrub), and `M` cyan/mono toggle.
 */

export type ShowcaseAccentMode = "cyan" | "mono"

export interface ShowcaseStatusSnapshot {
  readonly ready: boolean
  readonly backend: GpuBackendKind | null
  readonly bloomActive: boolean
  readonly drawCalls: number
  readonly sceneDrawCalls: number
  readonly triangles: number
  readonly strokeSegments: number
  readonly instanceCount: number
  readonly hudQuads: number
  readonly vramBytes: number
  readonly vramBudgetBytes: number
  readonly liveResources: number
  readonly activeBookmark: string
  readonly activeBookmarkIndex: number
  readonly accentMode: ShowcaseAccentMode
  readonly frozen: boolean
  readonly replayMode: ReplayMode
  readonly replayIndex: number
  readonly replayCount: number
  readonly selectedEntityId: EntityId | null
  readonly selectedLabel: string | null
  readonly lastPickMethod: string | null
  readonly postScopeVram: number | null
  readonly postScopeLiveResources: number | null
  readonly frame: number
  readonly error: string | null
}

export interface ShowcaseTelemetryFrame {
  readonly seq: number
  readonly tSec: number
  readonly throughput: number
  readonly latencyMs: number
  readonly ringFill: number
  readonly ringWrap: number
  readonly ringCache: number
  readonly headroom: number
  readonly monolithFill: number
  readonly wavefrontMode: TensorWavefrontMode
  readonly pylonLoads: readonly [number, number, number, number, number]
  readonly expertIds: ReadonlyArray<number>
  readonly expertWeights: ReadonlyArray<number>
  readonly attnPos: number
  readonly attnCache: number
  readonly spectrumValues: ReadonlyArray<number>
  readonly spectrumChosen: number
  readonly spectrumThreshold: number
  readonly pressureWarning: boolean
  readonly triggerReceiptIdx: number
}

interface StationDescriptor {
  readonly key: string
  readonly entityId: EntityId
  readonly label: string
  readonly kind: string
  readonly anchor: Vec3Tuple
  readonly focusRadius: number
  readonly bounds: PickableBounds
  readonly pylonHandle?: PylonHandle | undefined
  readonly monolithHandle?: MonolithHandle | undefined
  readonly metricSummary: (frame: ShowcaseTelemetryFrame) => readonly [string, string]
}

export const SHOWCASE_BOOKMARKS: ReadonlyArray<CameraBookmark> = [
  {
    id: "overview",
    label: "1 OVERVIEW",
    theta: 0.42,
    phi: 1.04,
    radius: 19.6,
    target: [0.6, 0.9, -0.4],
    fovYDegrees: 44
  },
  {
    id: "pylons",
    label: "2 PYLONS",
    theta: -0.44,
    phi: 1.12,
    radius: 9.4,
    target: [-4.6, 1.1, -0.9],
    fovYDegrees: 44
  },
  {
    id: "tensor-lab",
    label: "3 TENSOR LAB",
    theta: 0.62,
    phi: 0.98,
    radius: 11.4,
    target: [6.0, 0.75, -1.6],
    fovYDegrees: 44
  },
  {
    id: "pipeline",
    label: "4 PIPELINE",
    theta: 0.14,
    phi: 1.14,
    radius: 11.8,
    target: [0.4, 1.0, 1.8],
    fovYDegrees: 44
  },
  {
    id: "hud",
    label: "5 HUD",
    theta: 0.0,
    phi: 1.16,
    radius: 12.8,
    target: [0.0, 1.25, 0.0],
    fovYDegrees: 42
  }
]

const SYNTH_SNAPSHOT_TICKS = new Float32Array([0.14, 0.38, 0.62, 0.84])
const TOP_EXPERTS_COUNT = 8
const SPECTRUM_BAR_COUNT = 12
const TELEMETRY_HZ = 30

const synthesizeTelemetryFrame = (seq: number): ShowcaseTelemetryFrame => {
  const t = seq / TELEMETRY_HZ
  const waveA = 0.5 + 0.5 * Math.sin(t * 0.75)
  const waveB = 0.5 + 0.5 * Math.cos(t * 0.48 + 0.7)
  const waveC = 0.5 + 0.5 * Math.sin(t * 1.15 + 1.9)

  const throughput = 54 + 28 * Math.sin(t * 0.95) + 11 * Math.cos(t * 2.15)
  const latencyMs = 14 + 9 * Math.cos(t * 0.72) + 4 * Math.sin(t * 1.85)
  const ringFill = 0.46 + 0.36 * (0.5 + 0.5 * Math.sin(t * 0.36))
  const ringWrap = (t * 0.14) % 1
  const ringCache = Math.min(ringFill * 0.78, 0.68)
  const headroom = Math.max(0.14, Math.min(0.92, 0.84 - ringFill * 0.45))
  const monolithFill = 0.28 + 0.62 * waveA
  const wavefrontMode: TensorWavefrontMode = Math.floor(t / 4.5) % 2 === 0 ? "gemm" : "gemv"

  const pylonLoads: readonly [number, number, number, number, number] = [
    0.58 + 0.34 * waveA,
    0.66 + 0.28 * waveB,
    0.22 + 0.22 * waveC,
    0.34 + 0.26 * (1 - waveA),
    0.48 + 0.42 * waveC
  ]

  // Deterministic rotating top-8 sparse experts across the 16x8 = 128 grid
  const stepBlock = Math.floor(seq / 6)
  const expertIds: Array<number> = []
  const expertWeights: Array<number> = []
  let weightSum = 0
  for (let k = 0; k < TOP_EXPERTS_COUNT; k++) {
    const id = (stepBlock * 7 + k * 19 + ((stepBlock + k) % 5) * 3) % 128
    const rawW = Math.exp(-k * 0.26) * (0.75 + 0.25 * Math.sin(t * 2.1 + k * 1.3))
    expertIds.push(id)
    expertWeights.push(rawW)
    weightSum += rawW
  }
  for (let k = 0; k < TOP_EXPERTS_COUNT; k++) {
    expertWeights[k] = expertWeights[k]! / weightSum
  }

  const attnPos = 640 + ((seq * 18) % 3200)
  const attnCache = 0.42 + 0.3 * (0.5 + 0.5 * Math.sin(t * 0.24))

  // Ranked probability spectrum (12 bars) with smooth top-1 competition
  const spectrumValues: Array<number> = []
  const leadShift = Math.floor(t * 0.65) % 3
  for (let i = 0; i < SPECTRUM_BAR_COUNT; i++) {
    const rank = (i - leadShift + SPECTRUM_BAR_COUNT) % SPECTRUM_BAR_COUNT
    const base = Math.exp(-rank * 0.34)
    const jitter = 0.08 * Math.sin(t * 2.4 + i * 0.9)
    spectrumValues.push(Math.max(0.05, Math.min(0.98, base * 0.88 + jitter)))
  }

  let chosenIdx = 0
  let bestVal = -1
  for (let i = 0; i < SPECTRUM_BAR_COUNT; i++) {
    if (spectrumValues[i]! > bestVal) {
      bestVal = spectrumValues[i]!
      chosenIdx = i
    }
  }

  const pressureWarning = Math.sin(t * 0.55) > 0.72
  const triggerReceiptIdx = seq > 0 && seq % 45 === 0 ? (Math.floor(seq / 45) % 5) : -1

  return {
    seq,
    tSec: t,
    throughput,
    latencyMs,
    ringFill,
    ringWrap,
    ringCache,
    headroom,
    monolithFill,
    wavefrontMode,
    pylonLoads,
    expertIds,
    expertWeights,
    attnPos,
    attnCache,
    spectrumValues,
    spectrumChosen: chosenIdx,
    spectrumThreshold: 0.36,
    pressureWarning,
    triggerReceiptIdx
  }
}

const makeSyntheticStream = (startSeq: number): Stream.Stream<ShowcaseTelemetryFrame> =>
  Stream.callback<ShowcaseTelemetryFrame>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        let seq = startSeq
        const intervalMs = Math.round(1000 / TELEMETRY_HZ)
        const timer = setInterval(() => {
          seq += 1
          Queue.offerUnsafe(queue, synthesizeTelemetryFrame(seq))
        }, intervalMs)
        return timer
      }),
      (timer) =>
        Effect.sync(() => {
          clearInterval(timer)
        })
    )
  )

export interface MountShowcaseOptions {
  readonly canvas: HTMLCanvasElement
  readonly statusBarEl?: HTMLElement | null | undefined
  readonly controlsHostEl?: HTMLElement | null | undefined
}

const updateGlobalStatus = (status: ShowcaseStatusSnapshot): void => {
  const g = globalThis as Record<string, unknown>
  g["__EFFECT3D_SHOWCASE__"] = status
  // Backward-compatible legacy status handle
  g["__EFFECT_3D_STATUS__"] = {
    ready: status.ready,
    backend: status.backend,
    frame: status.frame,
    drawCalls: status.drawCalls,
    triangles: status.triangles,
    vramBytes: status.vramBytes
  }
  if (status.error) {
    g["__EFFECT_3D_ERROR__"] = status.error
  }
}

export const mountGridHudShowcase = (opts: MountShowcaseOptions): void => {
  const { canvas, statusBarEl, controlsHostEl } = opts
  const params = new URLSearchParams(window.location.search)
  const forceCanvasFallback = params.get("fallback") === "canvas2d"
  const initialAccent: ShowcaseAccentMode = params.get("mode") === "mono" ? "mono" : "cyan"
  const reducedMotionParam =
    params.get("reducedMotion") === "1" ||
    (typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches)
  const initialBookmarkIdx = Math.max(
    0,
    Math.min(
      SHOWCASE_BOOKMARKS.length - 1,
      Number.parseInt(params.get("bookmark") ?? "1", 10) - 1 || 0
    )
  )

  if (forceCanvasFallback) {
    try {
      Object.defineProperty(navigator, "gpu", {
        value: undefined,
        configurable: true
      })
    } catch {
      // ignore if non-configurable
    }
  }

  // Size backing canvas crisply while keeping WebGPU VRAM well under 64 MB budget
  const rect = canvas.getBoundingClientRect()
  const cssW = Math.max(640, Math.min(1360, Math.round(rect.width || window.innerWidth || 1200)))
  const cssH = Math.max(420, Math.min(820, Math.round(rect.height || window.innerHeight - 44 || 700)))
  let dpr = forceCanvasFallback ? 1 : Math.min(window.devicePixelRatio || 1, 1.5)
  while (Math.round(cssW * dpr) * Math.round(cssH * dpr) > 1_440_000 && dpr > 1) {
    dpr = Math.max(1, dpr - 0.25)
  }
  const backingW = Math.round(cssW * dpr)
  const backingH = Math.round(cssH * dpr)
  canvas.width = backingW
  canvas.height = backingH

  let activeOuterScope: Scope.Closeable | null = null
  let activeGpuRef: { vramAllocatedBytes: () => number; liveResourceCount: () => number } | null = null
  let currentStatus: ShowcaseStatusSnapshot = {
    ready: false,
    backend: null,
    bloomActive: false,
    drawCalls: 0,
    sceneDrawCalls: 0,
    triangles: 0,
    strokeSegments: 0,
    instanceCount: 0,
    hudQuads: 0,
    vramBytes: 0,
    vramBudgetBytes: 64 * 1024 * 1024,
    liveResources: 0,
    activeBookmark: SHOWCASE_BOOKMARKS[initialBookmarkIdx]!.id,
    activeBookmarkIndex: initialBookmarkIdx,
    accentMode: initialAccent,
    frozen: false,
    replayMode: "live",
    replayIndex: 0,
    replayCount: 0,
    selectedEntityId: null,
    selectedLabel: null,
    lastPickMethod: null,
    postScopeVram: null,
    postScopeLiveResources: null,
    frame: 0,
    error: null
  }
  updateGlobalStatus(currentStatus)

  const mountOnce = async (): Promise<void> => {
    if (activeOuterScope) {
      await Effect.runPromise(Scope.close(activeOuterScope, Exit.void))
      activeOuterScope = null
    }

    const outerScope = Effect.runSync(Scope.make())
    activeOuterScope = outerScope

    const AppLayer = Layer.mergeAll(
      World.layer({ clearColor: [0, 0, 0, 1] }),
      BrowserCanvasLayer(canvas, {
        width: backingW,
        height: backingH,
        vramBudgetBytes: 64 * 1024 * 1024,
        renderGraph: {
          dpr,
          bloom: { enabled: !reducedMotionParam, threshold: 0.85, knee: 0.25, mix: 0.28, levels: 4 },
          exposure: 1.35,
          blackLift: 0.014,
          reducedMotion: reducedMotionParam
        },
        ...(forceCanvasFallback ? { gpu: undefined } : {})
      })
    )

    const boot = Effect.gen(function* () {
      const ctx = yield* Layer.buildWithScope(AppLayer, outerScope)
      const world = Context.get(ctx, World)
      const gpu = Context.get(ctx, GpuBackend)
      activeGpuRef = gpu

      yield* Effect.gen(function* () {
        yield* world.setClearColor([0, 0, 0, 1])
        yield* world.setAmbientLight(0.2)
        yield* world.setDirectionalLight({ direction: [0.55, 0.9, 0.65], intensity: 0.92 })

        // ---- 1. Procedural World-Space Grid Floor (1 draw call) ----
        const gridCtrl: GridPlaneController = yield* GridPlane({
          minorSpacing: 4,
          majorEvery: 6,
          minorLight: 0.24,
          majorLight: 0.55,
          fogStart: 8,
          fogEnd: 120,
          extent: 264,
          color: GRID_MONOCHROME_WHITE
        })

        // ---- 2. Camera & Critically-Damped Spring CameraRig ----
        const camHandle = yield* Camera({
          position: [8, 9, 16],
          target: [0.6, 0.9, -0.4],
          fovYDegrees: 44,
          near: 0.15,
          far: 320
        })

        const cameraRig = createCameraRig({
          bookmarks: SHOWCASE_BOOKMARKS,
          prefersReducedMotion: reducedMotionParam,
          idleOrbitRadPerSec: 0.045,
          minRadius: 3.5,
          maxRadius: 48,
          world,
          cameraEntityId: camHandle.id
        })
        cameraRig.flyToIndex(initialBookmarkIdx, { instant: true })
        stepCameraRig(cameraRig, 0)

        // ---- 3. Central Dark-Core Chamfered Monolith ----
        const monolith: MonolithHandle = yield* MonolithBox({
          position: [0, 1.35, 0],
          size: [1.9, 2.7, 1.9],
          cutCorners: true,
          edgeLight: 0.92,
          edgeCorePx: 0.95,
          edgeGlowPx: 4.4,
          interiorFill: 0.62,
          highlighted: true,
          label: "showcase.monolith"
        })

        // ---- 4. All 5 Compute Pylon Archetypes ----
        const pylonSpecs: ReadonlyArray<{
          readonly key: string
          readonly label: string
          readonly archetype: PylonArchetype
          readonly pos: Vec3Tuple
          readonly status: "busy" | "online" | "draining"
          readonly load: number
          readonly sparkRate: number
          readonly rings: ReadonlyArray<{ readonly fraction: number; readonly label: string; readonly highlight?: boolean }>
        }> = [
          {
            key: "pylon-unified",
            label: "NODE-01 UNIFIED",
            archetype: "unified",
            pos: [-7.4, 0, 1.8],
            status: "busy",
            load: 0.78,
            sparkRate: 2.2,
            rings: [
              { fraction: 0.78, label: "MEM", highlight: true },
              { fraction: 0.54, label: "CACHE" },
              { fraction: 0.34, label: "SCRATCH" }
            ]
          },
          {
            key: "pylon-gpu",
            label: "NODE-02 GPU RACK",
            archetype: "gpu",
            pos: [-5.2, 0, -1.8],
            status: "busy",
            load: 0.84,
            sparkRate: 2.6,
            rings: [
              { fraction: 0.84, label: "VRAM", highlight: true },
              { fraction: 0.62, label: "PIPE" }
            ]
          },
          {
            key: "pylon-cpu",
            label: "NODE-03 HOST CPU",
            archetype: "cpu",
            pos: [-2.6, 0, 2.4],
            status: "online",
            load: 0.34,
            sparkRate: 0.9,
            rings: [{ fraction: 0.42, label: "BUS" }]
          },
          {
            key: "pylon-cloud",
            label: "NODE-04 CLOUD RELAY",
            archetype: "cloud",
            pos: [-4.6, 0, -6.2],
            status: "draining",
            load: 0.48,
            sparkRate: 1.1,
            rings: [{ fraction: 0.55, label: "RELAY" }]
          },
          {
            key: "pylon-subagent",
            label: "NODE-05 SATELLITE",
            archetype: "subagent",
            pos: [-1.5, 0, -2.8],
            status: "busy",
            load: 0.66,
            sparkRate: 1.8,
            rings: [{ fraction: 0.66, label: "LINK", highlight: true }]
          }
        ]

        const pylons: Array<PylonHandle> = []
        for (let i = 0; i < pylonSpecs.length; i++) {
          const spec = pylonSpecs[i]!
          const handle = yield* PylonMesh({
            archetype: spec.archetype,
            position: spec.pos,
            status: spec.status,
            load: spec.load,
            sparkRate: spec.sparkRate,
            plinthRings: spec.rings,
            phaseSeed: i * 1.15,
            label: spec.key
          })
          pylons.push(handle)
        }

        // ---- 5. DataConduits (bezier, manhattan, ground) + Single-Draw DataPacketStream ----
        const packetStream = yield* DataPacketStream.create({
          capacity: 256,
          label: "showcase.packets"
        })

        const conduits: Array<DataConduitHandle> = []
        conduits.push(
          yield* DataConduit({
            id: "c-unified-core",
            from: [-7.4, 0.95, 1.8],
            to: [-0.95, 1.35, 0.4],
            pathKind: "bezier",
            state: "active",
            arcHeight: 1.45,
            packetStream,
            packetRate: 1.8,
            packetShape: "diamond",
            packetSpeed: 0.58,
            packetSize: 0.14
          })
        )
        conduits.push(
          yield* DataConduit({
            id: "c-gpu-core",
            from: [-5.2, 0.86, -1.8],
            to: [-0.95, 1.15, -0.45],
            pathKind: "bezier",
            state: "active",
            arcHeight: 1.35,
            packetStream,
            packetRate: 2.1,
            packetShape: "square",
            packetSpeed: 0.64,
            packetSize: 0.14
          })
        )
        conduits.push(
          yield* DataConduit({
            id: "c-cloud-core",
            from: [-4.6, 1.15, -6.2],
            to: [-0.55, 2.05, -0.95],
            pathKind: "bezier",
            state: "congested",
            arcHeight: 1.8,
            packetStream,
            packetRate: 0.9,
            packetShape: "chevron",
            packetSpeed: 0.46,
            packetSize: 0.15
          })
        )
        conduits.push(
          yield* DataConduit({
            id: "c-cpu-core",
            from: [-2.6, 0.25, 2.4],
            to: [-0.95, 0.2, 0.65],
            pathKind: "ground",
            state: "active",
            packetStream,
            packetRate: 1.2,
            packetShape: "square",
            packetSpeed: 0.72,
            packetSize: 0.12
          })
        )
        conduits.push(
          yield* DataConduit({
            id: "c-sat-core",
            from: [-1.5, 0.35, -2.8],
            to: [-0.3, 0.4, -0.95],
            pathKind: "ground",
            state: "active",
            packetStream,
            packetRate: 1.4,
            packetShape: "diamond",
            packetSpeed: 0.8,
            packetSize: 0.11
          })
        )
        conduits.push(
          yield* DataConduit({
            id: "c-core-expert",
            from: [0.95, 1.35, -0.3],
            to: [4.55, 0.45, -1.4],
            pathKind: "bezier",
            state: "active",
            arcHeight: 1.55,
            packetStream,
            packetRate: 2.3,
            packetShape: "chevron",
            packetSpeed: 0.62,
            packetSize: 0.15
          })
        )
        conduits.push(
          yield* DataConduit({
            id: "c-core-ring",
            from: [0.85, 1.65, -0.95],
            to: [3.2, 0.65, -4.6],
            pathKind: "manhattan",
            elevationY: 2.15,
            state: "active",
            packetStream,
            packetRate: 1.5,
            packetShape: "square",
            packetSpeed: 0.56,
            packetSize: 0.13
          })
        )
        conduits.push(
          yield* DataConduit({
            id: "c-core-tensor",
            from: [0.95, 0.9, 0.6],
            to: [3.6, 0.25, 3.0],
            pathKind: "manhattan",
            elevationY: 1.45,
            state: "active",
            packetStream,
            packetRate: 1.6,
            packetShape: "diamond",
            packetSpeed: 0.6,
            packetSize: 0.13
          })
        )

        // ---- 6. Tensor Lab Visualizers (5 specialized components) ----
        const tensorMatrix: TensorMatrixHandle = yield* TensorMatrix({
          rows: 16,
          cols: 16,
          tileWidth: 0.16,
          tileDepth: 0.16,
          gap: 0.035,
          maxElevation: 0.44,
          position: [5.2, 0.04, 3.0],
          monochrome: initialAccent === "mono",
          label: "showcase.tensor-matrix"
        })

        const expertField: ExpertFieldHandle = yield* ExpertField({
          rows: 16,
          cols: 8,
          cellSpacingX: 0.28,
          cellSpacingZ: 0.28,
          pillarWidth: 0.18,
          maxHeight: 1.55,
          routerOrigin: [-2.4, 1.45, 0],
          gatherTarget: [2.4, 1.35, 0],
          position: [6.8, 0.02, -1.4],
          monochrome: initialAccent === "mono",
          label: "showcase.expert-field"
        })

        const attentionArcs: AttentionArcsHandle = yield* AttentionArcs({
          maxTokens: 4096,
          windowLen: 1024,
          slotCount: 16,
          globalStride: 5,
          railLength: 8.6,
          localArcHeight: 0.65,
          globalArcHeight: 2.15,
          cachedWallHeight: 0.42,
          position: [0.0, 0.05, 5.4],
          monochrome: initialAccent === "mono",
          label: "showcase.attention-arcs"
        })

        const ringCylinder: RingCylinderHandle = yield* RingCylinder({
          segments: 48,
          rings: 1,
          radius: 1.45,
          ringHeight: 0.46,
          segmentThickness: 0.14,
          maxSnapshots: 8,
          position: [3.2, 0.24, -4.6],
          monochrome: initialAccent === "mono",
          label: "showcase.ring-cylinder"
        })

        const barSpectrum: BarSpectrumHandle = yield* BarSpectrum({
          maxBars: SPECTRUM_BAR_COUNT,
          layout: "semicircle",
          radius: 1.85,
          barWidth: 0.2,
          barDepth: 0.2,
          maxBarHeight: 2.1,
          thresholdValue: 0.36,
          position: [7.8, 0.04, -5.2],
          monochrome: initialAccent === "mono",
          label: "showcase.bar-spectrum"
        })

        // ---- 7. Station Registry & PickService (GPU r32uint + CPU ray-AABB bounds) ----
        const stations: Array<StationDescriptor> = [
          {
            key: "monolith",
            entityId: monolith.entityId,
            label: "MONOLITH-CORE",
            kind: "CHAMFERED OCCLUDER",
            anchor: [0, 2.0, 0],
            focusRadius: 7.5,
            bounds: {
              entityId: monolith.entityId,
              min: [-1.05, 0, -1.05],
              max: [1.05, 2.8, 1.05],
              label: "MONOLITH-CORE"
            },
            monolithHandle: monolith,
            metricSummary: (f) => [
              `FILL ${(f.monolithFill * 100).toFixed(0)}% · WF ${f.wavefrontMode.toUpperCase()}`,
              `FLOW ${f.throughput.toFixed(1)} OP/S · ${f.latencyMs.toFixed(1)} MS`
            ]
          },
          ...pylonSpecs.map((spec, idx): StationDescriptor => {
            const h = pylons[idx]!
            const halfW = spec.archetype === "subagent" ? 0.45 : 0.65
            return {
              key: spec.key,
              entityId: h.entityId,
              label: spec.label,
              kind: `PYLON · ${spec.archetype.toUpperCase()}`,
              anchor: [spec.pos[0], h.machineTop + 0.45, spec.pos[2]],
              focusRadius: 6.2,
              bounds: {
                entityId: h.entityId,
                min: [spec.pos[0] - halfW, 0, spec.pos[2] - halfW],
                max: [spec.pos[0] + halfW, h.machineTop + 2.4, spec.pos[2] + halfW],
                label: spec.label
              },
              pylonHandle: h,
              metricSummary: (f) => [
                `LOAD ${(f.pylonLoads[idx]! * 100).toFixed(0)}% · ${spec.status.toUpperCase()}`,
                `BEAM ${h.getBeamHeight().toFixed(2)} M · RINGS ${spec.rings.length}`
              ]
            }
          }),
          {
            key: "tensor-matrix",
            entityId: tensorMatrix.entity.id,
            label: "TENSOR-16X16",
            kind: "256-TILE MMA MATRIX",
            anchor: [5.2, 0.85, 3.0],
            focusRadius: 7.2,
            bounds: {
              entityId: tensorMatrix.entity.id,
              min: [3.5, 0, 1.3],
              max: [6.9, 0.95, 4.7],
              label: "TENSOR-16X16"
            },
            metricSummary: (f) => [
              `MODE ${f.wavefrontMode.toUpperCase()} · 256 TILES`,
              `RATE ${f.throughput.toFixed(1)} OP/S · 1 DRAW`
            ]
          },
          {
            key: "expert-field",
            entityId: expertField.entity.id,
            label: "EXPERT-128",
            kind: "16X8 SPARSE ROUTER",
            anchor: [6.8, 1.35, -1.4],
            focusRadius: 8.4,
            bounds: {
              entityId: expertField.entity.id,
              min: [4.4, 0, -2.7],
              max: [9.2, 1.9, -0.1],
              label: "EXPERT-128"
            },
            metricSummary: (f) => [
              `TOP-8 ACTIVE · LEAD E${String(f.expertIds[0] ?? 0).padStart(3, "0")}`,
              `MAX WT ${((f.expertWeights[0] ?? 0) * 100).toFixed(1)}% · 128 NODES`
            ]
          },
          {
            key: "ring-cylinder",
            entityId: ringCylinder.entity.id,
            label: "RING-48",
            kind: "48-SLOT RING BUFFER",
            anchor: [3.2, 0.75, -4.6],
            focusRadius: 6.4,
            bounds: {
              entityId: ringCylinder.entity.id,
              min: [1.5, 0, -6.3],
              max: [4.9, 1.0, -2.9],
              label: "RING-48"
            },
            metricSummary: (f) => [
              `FILL ${(f.ringFill * 100).toFixed(0)}% · CACHE ${(f.ringCache * 100).toFixed(0)}%`,
              `WRAP PTR ${(f.ringWrap * 48).toFixed(0)}/48 · 4 SNAPS`
            ]
          },
          {
            key: "bar-spectrum",
            entityId: barSpectrum.entity.id,
            label: "SPECTRUM-12",
            kind: "RANKED BAR SPECTRUM",
            anchor: [7.8, 1.25, -5.2],
            focusRadius: 6.8,
            bounds: {
              entityId: barSpectrum.entity.id,
              min: [5.6, 0, -7.4],
              max: [10.0, 2.4, -3.2],
              label: "SPECTRUM-12"
            },
            metricSummary: (f) => [
              `LOCK BAR #${f.spectrumChosen + 1} · P=${(f.spectrumValues[f.spectrumChosen] ?? 0).toFixed(2)}`,
              `CUT PLANE ${f.spectrumThreshold.toFixed(2)} · 12 BARS`
            ]
          }
        ]

        const stationByEntityId = new Map<EntityId, StationDescriptor>()
        const stationByKey = new Map<string, StationDescriptor>()
        for (const s of stations) {
          stationByEntityId.set(s.entityId, s)
          stationByKey.set(s.key, s)
        }

        const pickService = yield* createPickService(world, gpu, {
          hoverThrottleMs: 67,
          cpuFallback: true,
          bounds: stations.map((s) => s.bounds)
        })

        // ---- 8. Telemetry Ring Buffer (600 frames) + ReplayController + Stream Binding ----
        const replay = createReplayController<ShowcaseTelemetryFrame>({
          capacity: 600,
          recordWhileFrozen: true
        })

        // Seed 64 frames immediately so oscilloscope & replay scrub work at frame #1
        const SEED_FRAMES = 64
        for (let i = 0; i < SEED_FRAMES; i++) {
          replay.push(synthesizeTelemetryFrame(i))
        }

        // ---- 9. Interactive UI State ----
        let accentMode: ShowcaseAccentMode = initialAccent
        let activeBookmarkIndex = initialBookmarkIdx
        let selectedStation: StationDescriptor = stations[0]!
        let lastPickMethod: string | null = "initial"
        let lastActivityTs = performance.now()
        let lastViewProj: Float32Array | null = null
        let lastCameraEye: Vec3Tuple = [8, 9, 16]

        const markSelection = (station: StationDescriptor, method: string): void => {
          selectedStation = station
          lastPickMethod = method
          monolith.setHighlighted(station.entityId === monolith.entityId)
          for (const s of stations) {
            if (s.pylonHandle) {
              s.pylonHandle.setSelected(s.entityId === station.entityId)
            }
          }
        }
        markSelection(selectedStation, "initial")

        const applyTelemetryFrame = (frame: ShowcaseTelemetryFrame, dtSec: number): void => {
          // Monolith interior fill
          monolith.setInteriorFill(frame.monolithFill)

          // Pylons load & receipt pulse rings
          for (let i = 0; i < pylons.length; i++) {
            pylons[i]!.setLoad(frame.pylonLoads[i]!)
          }
          if (!replay.isFrozen() && frame.triggerReceiptIdx >= 0 && frame.triggerReceiptIdx < pylons.length) {
            const pSpec = pylonSpecs[frame.triggerReceiptIdx]!
            const ringColor: RgbaTuple = accentMode === "mono" ? GRID_MONOCHROME_WHITE : GRID_ACCENT_CYAN
            pylons[frame.triggerReceiptIdx]!.triggerReceiptRing(ringColor, 0.95)
            gridCtrl.triggerPulseRing(pSpec.pos[0], pSpec.pos[2], ringColor, {
              startRadius: 0.6,
              endRadius: 2.6,
              durationSec: 1.05
            })
          }

          // Tensor Lab components
          tensorMatrix.stepWavefront(frame.tSec, frame.wavefrontMode, {
            accentMix: accentMode === "mono" ? 0 : 0.65
          })
          expertField.updateRouting(frame.expertIds, frame.expertWeights, frame.expertIds.length)
          expertField.stepDecay(dtSec * 1000, frame.tSec)
          attentionArcs.setAttentionState(frame.attnPos, frame.attnCache, (frame.tSec * 0.45) % 1)
          ringCylinder.updateRing(
            frame.ringFill,
            frame.ringWrap,
            frame.ringCache,
            SYNTH_SNAPSHOT_TICKS,
            SYNTH_SNAPSHOT_TICKS.length
          )
          barSpectrum.updateBars(
            frame.spectrumValues,
            frame.spectrumChosen,
            frame.spectrumThreshold,
            frame.spectrumValues.length
          )
        }

        // Bind live 30 Hz synthetic telemetry stream with latest-value coalescing
        yield* bindStreamToWorld(
          makeSyntheticStream(SEED_FRAMES),
          (frame) => {
            applyTelemetryFrame(frame, 1 / TELEMETRY_HZ)
          },
          { replay }
        )

        // Apply initial frame immediately
        applyTelemetryFrame(replay.currentFrame()!, 1 / TELEMETRY_HZ)

        // ---- 10. Pass 5 Post-Tonemap Monochrome Sci-Fi HUD ----
        const hud = yield* world.createHudDrawList({
          label: "showcase.hud",
          maxQuads: 6144,
          maxStrokes: 8192
        })

        const throughputTrail = createHudTrail(0.72)
        const ringTrail = createHudTrail(0.6)
        const calloutSights = [
          createCalloutSight(true),
          createCalloutSight(true),
          createCalloutSight(true),
          createCalloutSight(true)
        ]

        const tracePrimaryBuf = new Float32Array(64)
        const traceSecondaryBuf = new Float32Array(64)

        const syncControlsBarDom = (): void => {
          if (!controlsHostEl) return
          const buttons = controlsHostEl.querySelectorAll<HTMLButtonElement>("button[data-action]")
          buttons.forEach((btn) => {
            const action = btn.dataset.action ?? ""
            if (action.startsWith("bookmark:")) {
              const idx = Number.parseInt(action.slice(9), 10)
              btn.classList.toggle("active", idx === activeBookmarkIndex)
            } else if (action === "accent") {
              btn.textContent = accentMode === "cyan" ? "M · CYAN" : "M · MONO"
              btn.classList.toggle("active", accentMode === "cyan")
            } else if (action === "freeze") {
              btn.textContent = replay.isFrozen() ? "SPACE · RESUME" : "SPACE · FREEZE"
              btn.classList.toggle("active", replay.isFrozen())
            }
          })
        }

        const toggleAccent = (): void => {
          accentMode = accentMode === "cyan" ? "mono" : "cyan"
          const color: RgbaTuple = accentMode === "mono" ? GRID_MONOCHROME_WHITE : GRID_ACCENT_CYAN
          for (const c of conduits) {
            if (c.getState() === "active") {
              // Refresh active conduit accent via state pulse
              c.setState("active")
            }
          }
          void color
          syncControlsBarDom()
        }

        const toggleFreeze = (): void => {
          replay.toggleFreeze()
          const cur = replay.currentFrame()
          if (cur) applyTelemetryFrame(cur, 0)
          syncControlsBarDom()
        }

        const scrubDelta = (delta: number): void => {
          replay.stepDelta(delta)
          const cur = replay.currentFrame()
          if (cur) applyTelemetryFrame(cur, 0)
          syncControlsBarDom()
        }

        const flyToBookmark = (index: number, instant = false): void => {
          const bm = cameraRig.flyToIndex(index, { durationMs: 420, instant })
          if (bm) {
            activeBookmarkIndex = index
            syncControlsBarDom()
          }
        }

        // Attach Scope-managed Camera Controls & DOM Picking
        yield* attachCameraControls(canvas, cameraRig, {
          onBookmarkSelect: (_bm, idx) => {
            activeBookmarkIndex = idx
            syncControlsBarDom()
          },
          onReset: () => {
            activeBookmarkIndex = 0
            syncControlsBarDom()
          },
          onToggleFreeze: toggleFreeze,
          onToggleAccent: toggleAccent,
          onScrubDelta: scrubDelta,
          onDoubleClick: (xPx, yPx) => {
            const gx = (xPx / Math.max(1, canvas.clientWidth || cssW)) * gpu.width
            const gy = (yPx / Math.max(1, canvas.clientHeight || cssH)) * gpu.height
            void Effect.runPromise(
              pickService.pickDoubleClick(gx, gy).pipe(
                Effect.tap((ev) =>
                  Effect.sync(() => {
                    if (ev.entityId !== null) {
                      const st = stationByEntityId.get(ev.entityId)
                      if (st) {
                        markSelection(st, ev.method)
                        cameraRig.focusPoint(st.anchor, st.focusRadius, { durationMs: 420 })
                      }
                    }
                  })
                ),
                Effect.catch(() => Effect.void)
              )
            )
            return true
          },
          onUserInteraction: () => {
            lastActivityTs = performance.now()
          }
        })

        yield* pickService.attachDomPicking(canvas, {
          enableHover: false, // keep click picking zero-stall; hover tested explicitly via PickService
          onPickEvent: (ev: PickEvent) => {
            lastActivityTs = performance.now()
            if (ev.kind === "select" || ev.kind === "double_click") {
              if (ev.entityId !== null) {
                const st = stationByEntityId.get(ev.entityId)
                if (st) {
                  markSelection(st, ev.method)
                }
              }
            }
          }
        })

        // Capture live camera projection matrices every frame
        yield* world.onRenderPass("opaque", (passCtx) => {
          lastViewProj = passCtx.snapshot.viewProjMatrix
          lastCameraEye = passCtx.snapshot.cameraEye
        })

        // Rebuild Pass 5 monochrome sci-fi HUD each frame
        const rebuildHud = (elapsed: number, dt: number): void => {
          const frame = replay.currentFrame() ?? synthesizeTelemetryFrame(0)
          const theme = accentMode === "cyan" ? GRID_CYAN_ACCENT_THEME : GRID_MONOCHROME_THEME
          const activeDpr = gpu.getRenderGraphConfig().dpr
          const vw = gpu.width / activeDpr
          const vh = gpu.height / activeDpr

          // If frozen or scrubbing, keep 3D state pinned deterministically to scrubbed frame
          if (replay.isFrozen()) {
            applyTelemetryFrame(frame, 0)
          }

          // Gather trailing 64 samples ending at replay.currentIndex() so scrubbing rewinds trace!
          const curIdx = replay.currentIndex()
          const bufLen = replay.frameCount()
          const sampleCount = 64
          for (let i = 0; i < sampleCount; i++) {
            const srcIdx = Math.max(0, Math.min(bufLen - 1, curIdx - (sampleCount - 1 - i)))
            const s = replay.buffer.get(srcIdx) ?? frame
            tracePrimaryBuf[i] = s.throughput
            traceSecondaryBuf[i] = s.latencyMs
          }

          stepHudTrail(throughputTrail, Math.min(1, frame.throughput / 100), dt)
          stepHudTrail(ringTrail, frame.ringFill, dt)

          hud.clear()

          // 1. TOP-LEFT CUT-CORNER TITLE & PROVENANCE BLOCK
          const tlFrame = drawHudFrame(hud, {
            x: 14,
            y: 14,
            width: Math.min(392, vw * 0.46),
            height: 76,
            title: "EFFECT-3D // GRID",
            statusChip: "DEMO · SYNTHETIC TELEMETRY",
            statusTone: "accent",
            active: true,
            theme
          })
          const timings = gpu.getFrameTimings()
          drawHudText(
            hud,
            `${gpu.kind.toUpperCase()} · BLOOM ${timings.bloomActive ? "ON" : "OFF"} · ${timings.drawCalls} DRAWS · ${(timings.vramAllocatedBytes / (1024 * 1024)).toFixed(1)} MB`,
            tlFrame.contentX,
            tlFrame.contentY,
            {
              sizePx: 8.5,
              tracking: 0.06,
              rgba: theme.light,
              maxWidthPx: tlFrame.contentWidth
            }
          )
          const bmLabel = SHOWCASE_BOOKMARKS[activeBookmarkIndex]?.label ?? "FREE ORBIT"
          drawHudText(
            hud,
            `CAM [${bmLabel}] · MODE [${accentMode.toUpperCase()}] · REPLAY [${replay.mode().toUpperCase()} ${curIdx + 1}/${bufLen}]`,
            tlFrame.contentX,
            tlFrame.contentY + 14,
            {
              sizePx: 8.5,
              tracking: 0.05,
              rgba: theme.mid,
              maxWidthPx: tlFrame.contentWidth
            }
          )

          // 2. TOP-RIGHT BOOKMARK RAIL & OPTIONAL ADVISORY BANNER
          const trW = Math.min(316, vw * 0.42)
          const trFrame = drawHudFrame(hud, {
            x: vw - trW - 14,
            y: 14,
            width: trW,
            height: 62,
            title: "VIEWPORTS [1-5] · [M] · [SPACE]",
            statusChip: replay.isFrozen() ? "FROZEN" : "LIVE",
            statusTone: replay.isFrozen() ? "fault" : "normal",
            active: replay.isFrozen(),
            theme
          })
          const chipLabels = ["1 OVW", "2 PYL", "3 TNS", "4 PIP", "5 HUD"]
          const chipGap = 5
          const chipW = (trFrame.contentWidth - chipGap * (chipLabels.length - 1)) / chipLabels.length
          for (let i = 0; i < chipLabels.length; i++) {
            const cx = trFrame.contentX + i * (chipW + chipGap)
            const cy = trFrame.contentY
            const ch = 17
            const isActive = i === activeBookmarkIndex
            hud.pushCutRect(
              cx,
              cy,
              chipW,
              ch,
              4,
              isActive ? hudAlpha(theme.accent, 0.22) : hudAlpha(theme.void, 0.6)
            )
            const bc = isActive ? theme.accent : theme.outline
            hud.pushStroke2d(cx, cy, cx + chipW, cy, bc, isActive ? 0.8 : 0.5, 1.2)
            hud.pushStroke2d(cx, cy + ch, cx + chipW, cy + ch, bc, isActive ? 0.8 : 0.5, 1.2)
            drawHudText(hud, chipLabels[i]!, cx + chipW * 0.5, cy + ch * 0.5, {
              sizePx: 8,
              tracking: 0.06,
              rgba: isActive ? theme.accent : theme.mid,
              align: "center",
              baseline: "middle",
              maxWidthPx: chipW - 4
            })
          }

          if (activeBookmarkIndex === 4 || replay.isFrozen() || frame.pressureWarning) {
            drawAdvisoryBanner(hud, {
              x: vw - Math.min(264, vw * 0.36) - 14,
              y: 84,
              width: Math.min(264, vw * 0.36),
              height: 58,
              title: replay.isFrozen() ? "REPLAY SCRUB HOLD" : "SYNTHETIC PRESSURE",
              detail: replay.isFrozen()
                ? `FRAME #${frame.seq} · USE <- / -> KEYS`
                : `CONDUIT PULSE PEAK · WF ${frame.wavefrontMode.toUpperCase()}`,
              active: true,
              theme
            })
          }

          // 3. BOTTOM-LEFT LIVE TELEMETRY TRACE + 3 SEGMENTED METER BANKS
          const blW = Math.min(416, vw * 0.5)
          const blH = 148
          const blFrame = drawHudFrame(hud, {
            x: 14,
            y: vh - blH - 14,
            width: blW,
            height: blH,
            title: "TELEMETRY INSTRUMENTATION",
            statusChip: frame.wavefrontMode.toUpperCase(),
            statusTone: "accent",
            theme
          })
          const traceW = Math.max(150, blFrame.contentWidth * 0.54)
          drawTelemetryTrace(hud, {
            x: blFrame.contentX,
            y: blFrame.contentY,
            width: traceW,
            height: blFrame.contentHeight,
            primary: tracePrimaryBuf,
            secondary: traceSecondaryBuf,
            minValue: 0,
            maxValue: 100,
            unit: "op/s",
            primaryLabel: "FLOW",
            secondaryLabel: "LAT",
            threshold: 65,
            timeSpanLabel: "T - 2.1 S",
            nowLabel: replay.isFrozen() ? "HOLD" : "NOW",
            theme
          })

          const metersX = blFrame.contentX + traceW + 10
          const metersW = Math.max(80, blFrame.contentWidth - traceW - 10)
          const barW = Math.max(48, metersW - 58)
          drawSegmentedMeter(hud, {
            x: metersX,
            y: blFrame.contentY,
            width: barW,
            height: 36,
            label: "FLOW RATE",
            value: Math.min(1, frame.throughput / 100),
            trail: throughputTrail,
            threshold: 0.65,
            theme
          })
          drawSegmentedMeter(hud, {
            x: metersX,
            y: blFrame.contentY + 46,
            width: barW,
            height: 36,
            label: "RING FILL",
            value: frame.ringFill,
            trail: ringTrail,
            threshold: 0.65,
            theme
          })
          drawSegmentedMeter(hud, {
            x: metersX + barW + 6,
            y: blFrame.contentY + 6,
            width: 52,
            height: 76,
            label: "HEADRM",
            value: frame.headroom,
            orientation: "radial",
            threshold: 0.65,
            theme
          })

          // 4. BOTTOM-RIGHT SELECTED STATION INSPECTOR & REPLAY TIMELINE SCRUBBER
          const brW = Math.min(286, vw * 0.36)
          const brH = 132
          const brFrame = drawHudFrame(hud, {
            x: vw - brW - 14,
            y: vh - brH - 14,
            width: brW,
            height: brH,
            title: selectedStation.label,
            statusChip: selectedStation.kind,
            statusTone: "accent",
            active: true,
            theme
          })
          const [mLine1, mLine2] = selectedStation.metricSummary(frame)
          drawHudText(hud, mLine1, brFrame.contentX, brFrame.contentY, {
            sizePx: 8.5,
            tracking: 0.05,
            rgba: theme.white,
            maxWidthPx: brFrame.contentWidth
          })
          drawHudText(hud, mLine2, brFrame.contentX, brFrame.contentY + 14, {
            sizePx: 8.5,
            tracking: 0.05,
            rgba: theme.light,
            maxWidthPx: brFrame.contentWidth
          })
          drawHudText(
            hud,
            `ENTITY #${selectedStation.entityId} · PICK ${String(lastPickMethod ?? "none").toUpperCase()}`,
            brFrame.contentX,
            brFrame.contentY + 28,
            {
              sizePx: 8,
              tracking: 0.06,
              rgba: theme.mid,
              maxWidthPx: brFrame.contentWidth
            }
          )

          // Replay timeline progress rail at bottom of inspector card
          const scrubY = brFrame.contentY + brFrame.contentHeight - 18
          const scrubW = brFrame.contentWidth
          hud.pushRect(brFrame.contentX, scrubY, scrubW, 5, hudAlpha(theme.outline, 0.45))
          const normPos = replay.normalizedPosition()
          const fillW = Math.max(2, scrubW * normPos)
          hud.pushRect(
            brFrame.contentX,
            scrubY,
            fillW,
            5,
            replay.isFrozen() ? theme.accent : theme.white
          )
          const headX = brFrame.contentX + fillW
          hud.pushStroke2d(headX, scrubY - 3, headX, scrubY + 8, theme.accent, 1.1, 2.6)
          drawHudText(
            hud,
            replay.isFrozen()
              ? `SCRUB ${curIdx + 1}/${bufLen} · SEQ #${frame.seq}`
              : `RING ${bufLen}/600 · [SPACE] FREEZE`,
            brFrame.contentX,
            scrubY + 9,
            {
              sizePx: 7.8,
              tracking: 0.05,
              rgba: replay.isFrozen() ? theme.accent : theme.mid,
              maxWidthPx: scrubW
            }
          )

          // 5. WORLD-PROJECTED RETICLE & DE-OVERLAPPED LEADER CALLOUTS
          const vp = lastViewProj
          if (vp) {
            const a = selectedStation.anchor
            const dist = Math.hypot(
              a[0] - lastCameraEye[0],
              a[1] - lastCameraEye[1],
              a[2] - lastCameraEye[2]
            )
            drawReticle(hud, {
              worldPos: a,
              viewProj: vp,
              viewport: { width: vw, height: vh },
              radius: 26,
              rotationRad: reducedMotionParam ? 0 : elapsed * 0.42,
              locked: true,
              label: selectedStation.label,
              rangeText: `RNG ${dist.toFixed(1)} M`,
              theme
            })

            const calloutStations = [
              stationByKey.get("pylon-unified")!,
              stationByKey.get("pylon-gpu")!,
              stationByKey.get("expert-field")!,
              stationByKey.get("bar-spectrum")!
            ]

            const layoutInputs: Array<{
              readonly id: string
              readonly anchorX: number
              readonly anchorY: number
              readonly width: number
              readonly height: number
              readonly preferredSide: "left" | "right"
            }> = []
            const visibleMap: Array<{ readonly st: StationDescriptor; readonly sightIdx: number }> = []

            for (let i = 0; i < calloutStations.length; i++) {
              const st = calloutStations[i]!
              const proj = projectWorldToScreen(st.anchor, vp, vw, vh)
              const inBounds =
                proj.inFront &&
                proj.x > 40 &&
                proj.x < vw - 40 &&
                proj.y > 95 &&
                proj.y < vh - 165
              stepCalloutSight(calloutSights[i]!, inBounds, dt)
              if (calloutSights[i]!.alpha > 0.04 && proj.inFront) {
                layoutInputs.push({
                  id: st.key,
                  anchorX: proj.x,
                  anchorY: proj.y,
                  width: 144,
                  height: 30,
                  preferredSide: proj.x < vw * 0.5 ? "left" : "right"
                })
                visibleMap.push({ st, sightIdx: i })
              }
            }

            if (layoutInputs.length > 0) {
              const placements = layoutLeaderCallouts(layoutInputs, {
                viewportWidth: vw,
                viewportHeight: vh,
                margin: 24
              })
              for (let i = 0; i < placements.length; i++) {
                const place = placements[i]!
                const meta = visibleMap[i]!
                const [sub] = meta.st.metricSummary(frame)
                drawLeaderCallout(hud, {
                  placement: place,
                  title: meta.st.label,
                  subtitle: sub,
                  active: meta.st.entityId === selectedStation.entityId,
                  alpha: calloutSights[meta.sightIdx]!.alpha,
                  theme
                })
              }
            }
          }
        }

        // Step camera spring & HUD inside world.onFrame
        yield* world.onFrame(({ elapsed, dt }) => {
          stepCameraRig(cameraRig, dt)
          rebuildHud(elapsed, dt)
        })

        // Render 2 warm-up frames so lastViewProj is populated and projected HUD draws immediately
        yield* stepAndRender(1 / 60)
        const firstFrame = yield* stepAndRender(1 / 60)

        const reportFrame = (frame: RenderedFrame): void => {
          const t = gpu.getFrameTimings()
          const bloomDraws = t.bloomActive ? 1 + Math.max(0, gpu.getRenderGraphConfig().bloom.levels - 1) * 2 : 0
          const sceneDrawCalls = Math.max(0, t.drawCalls - bloomDraws)
          currentStatus = {
            ready: true,
            backend: frame.backend,
            bloomActive: t.bloomActive,
            drawCalls: t.drawCalls,
            sceneDrawCalls,
            triangles: t.triangles,
            strokeSegments: t.strokeSegments,
            instanceCount: t.instanceCount,
            hudQuads: t.hudQuads,
            vramBytes: t.vramAllocatedBytes,
            vramBudgetBytes: t.vramBudgetBytes,
            liveResources: gpu.liveResourceCount(),
            activeBookmark: SHOWCASE_BOOKMARKS[activeBookmarkIndex]?.id ?? "free",
            activeBookmarkIndex,
            accentMode,
            frozen: replay.isFrozen(),
            replayMode: replay.mode(),
            replayIndex: replay.currentIndex(),
            replayCount: replay.frameCount(),
            selectedEntityId: selectedStation.entityId,
            selectedLabel: selectedStation.label,
            lastPickMethod,
            postScopeVram: currentStatus.postScopeVram,
            postScopeLiveResources: currentStatus.postScopeLiveResources,
            frame: frame.frame,
            error: null
          }
          updateGlobalStatus(currentStatus)
          if (statusBarEl) {
            statusBarEl.textContent =
              `${frame.backend.toUpperCase()} · bloom=${t.bloomActive ? "on" : "off"} · draws=${t.drawCalls} (scene=${sceneDrawCalls}) · vram=${(t.vramAllocatedBytes / (1024 * 1024)).toFixed(2)}MB · view=${currentStatus.activeBookmark} · mode=${accentMode} · ${replay.isFrozen() ? `frozen#${replay.currentIndex() + 1}` : "live"} · sel=${selectedStation.label}`
          }
        }

        reportFrame(firstFrame)

        // Wire optional bottom HTML controls strip
        if (controlsHostEl) {
          controlsHostEl.innerHTML = ""
          const makeBtn = (label: string, action: string, onClick: () => void) => {
            const b = document.createElement("button")
            b.type = "button"
            b.textContent = label
            b.dataset.action = action
            b.addEventListener("click", () => {
              lastActivityTs = performance.now()
              onClick()
            })
            controlsHostEl.appendChild(b)
          }
          SHOWCASE_BOOKMARKS.forEach((bm, idx) => {
            makeBtn(bm.label, `bookmark:${idx}`, () => flyToBookmark(idx))
          })
          makeBtn("M · CYAN", "accent", toggleAccent)
          makeBtn("SPACE · FREEZE", "freeze", toggleFreeze)
          makeBtn("← SCRUB", "scrub-back", () => scrubDelta(-5))
          makeBtn("SCRUB →", "scrub-fwd", () => scrubDelta(5))
          makeBtn("R · RESET", "reset", () => flyToBookmark(0))
          syncControlsBarDom()
        }

        // Expose deterministic showcase control API for interactive inspection & E2E verification
        ;(globalThis as Record<string, unknown>)["__EFFECT3D_SHOWCASE_API__"] = {
          flyToBookmark: (index: number, instant = false) => {
            flyToBookmark(index, instant)
            const f = Effect.runSync(
              stepAndRender(1 / 60).pipe(
                Effect.provideService(World, world),
                Effect.provideService(GpuBackend, gpu)
              )
            )
            reportFrame(f)
            return currentStatus
          },
          toggleAccent: () => {
            toggleAccent()
            const f = Effect.runSync(
              stepAndRender(1 / 60).pipe(
                Effect.provideService(World, world),
                Effect.provideService(GpuBackend, gpu)
              )
            )
            reportFrame(f)
            return currentStatus
          },
          toggleFreeze: () => {
            toggleFreeze()
            const f = Effect.runSync(
              stepAndRender(1 / 60).pipe(
                Effect.provideService(World, world),
                Effect.provideService(GpuBackend, gpu)
              )
            )
            reportFrame(f)
            return currentStatus
          },
          scrubDelta: (delta: number) => {
            scrubDelta(delta)
            const f = Effect.runSync(
              stepAndRender(1 / 60).pipe(
                Effect.provideService(World, world),
                Effect.provideService(GpuBackend, gpu)
              )
            )
            reportFrame(f)
            return currentStatus
          },
          getStationScreenPoint: (keyOrIndex: string | number) => {
            const st =
              typeof keyOrIndex === "number" ? stations[keyOrIndex] : stationByKey.get(keyOrIndex)
            if (!st || !lastViewProj) return null
            const r = canvas.getBoundingClientRect()
            const proj = projectWorldToScreen(st.anchor, lastViewProj, r.width || cssW, r.height || cssH)
            return {
              key: st.key,
              entityId: st.entityId,
              label: st.label,
              clientX: r.left + proj.x,
              clientY: r.top + proj.y,
              inFront: proj.inFront
            }
          },
          pickStation: async (key: string) => {
            const st = stationByKey.get(key)
            if (!st || !lastViewProj) return null
            const proj = projectWorldToScreen(st.anchor, lastViewProj, gpu.width, gpu.height)
            const ev = await Effect.runPromise(pickService.pickClick(proj.x, proj.y))
            if (ev.entityId !== null) {
              const hit = stationByEntityId.get(ev.entityId)
              if (hit) markSelection(hit, ev.method)
            }
            const f = Effect.runSync(
              stepAndRender(1 / 60).pipe(
                Effect.provideService(World, world),
                Effect.provideService(GpuBackend, gpu)
              )
            )
            reportFrame(f)
            return { event: ev, status: currentStatus }
          },
          teardown: async () => {
            if (!activeOuterScope) {
              return {
                postScopeVram: currentStatus.postScopeVram,
                postScopeLiveResources: currentStatus.postScopeLiveResources
              }
            }
            const scopeToClose = activeOuterScope
            activeOuterScope = null
            await Effect.runPromise(Scope.close(scopeToClose, Exit.void))
            const postVram = activeGpuRef ? activeGpuRef.vramAllocatedBytes() : 0
            const postLive = activeGpuRef ? activeGpuRef.liveResourceCount() : 0
            currentStatus = {
              ...currentStatus,
              vramBytes: postVram,
              liveResources: postLive,
              postScopeVram: postVram,
              postScopeLiveResources: postLive
            }
            updateGlobalStatus(currentStatus)
            if (statusBarEl) {
              statusBarEl.textContent = `SCOPE CLOSED · postScopeVram=${postVram}B · postScopeLiveResources=${postLive}`
            }
            return { postScopeVram: postVram, postScopeLiveResources: postLive }
          },
          remount: async () => {
            await mountOnce()
            return currentStatus
          }
        }

        // Start adaptive Scope-managed render loop (0 FPS hidden, 15 FPS idle, 60 FPS active)
        yield* startRenderLoop({
          maxFps: forceCanvasFallback ? 30 : 60,
          idleFps: 15,
          idleTimeoutMs: 12000,
          lastActivityMs: () => lastActivityTs,
          autoShedBloomMs: 4.0,
          autoShedBloomFrames: 10,
          onFrameRendered: reportFrame
        })
      }).pipe(
        Effect.provideService(World, world),
        Effect.provideService(GpuBackend, gpu),
        Effect.provideService(Scope.Scope, outerScope)
      )
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.sync(() => {
          const msg = Cause.pretty(cause)
          currentStatus = { ...currentStatus, ready: false, error: msg }
          updateGlobalStatus(currentStatus)
          if (statusBarEl) statusBarEl.textContent = `ERROR: ${msg}`
        })
      )
    )

    await Effect.runPromise(boot)
  }

  void mountOnce()

  window.addEventListener("beforeunload", () => {
    if (activeOuterScope) {
      const s = activeOuterScope
      activeOuterScope = null
      void Effect.runPromise(Scope.close(s, Exit.void))
    }
  })
}
