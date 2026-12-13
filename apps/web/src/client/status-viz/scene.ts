/**
 * Live 3D Network Observatory built on `@openagentsinc/effect-3d` (`openagents#14690`).
 *
 * Composes `GridPlane`, `MonolithBox`, `PylonMesh`, `DataConduit`, `DataPacketStream`,
 * `CameraRig`, and `PickService` with resilient WebGPU -> Canvas2D -> Headless fallback
 * and deterministic `Scope` VRAM disposal (`<= 64 MB` budget).
 */
import { Context, Effect, Exit, Layer, Scope } from "effect"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import {
  BrowserCanvasLayer,
  BrowserWebGpuLayer,
  Camera,
  DataConduit,
  GpuBackend,
  GridPlane,
  MonolithBox,
  NativeHeadlessGpuLayer,
  PylonMesh,
  World,
  attachCameraControls,
  createCameraRig,
  createDataPacketStream,
  createPickService,
  isEditableEventTarget,
  startRenderLoop,
  stepAndRender,
  stepCameraRig,
  type CameraBookmark,
  type CameraRigService,
  type ConduitState,
  type DataConduitHandle,
  type DataPacketStreamHandle,
  type EntityId,
  type GpuBackendKind,
  type GpuBackendService,
  type GridPlaneController,
  type PickEvent,
  type PickableBounds,
  type PylonHandle,
  type PylonStatus,
  type RgbaTuple,
  type Vec3Tuple,
  type WorldService
} from "@openagentsinc/effect-3d"
import type {
  DevicePressureState,
  StatusDeviceNode,
  StatusSnapshot
} from "@openagentsinc/shared/status.ts"

export const STATUS_VIZ_VRAM_BUDGET_BYTES = 64 * 1024 * 1024

// Darklit v2 semantic RGBA bridge (mirrors `--oa-sem-*` and `--oa-ink-*` tokens)
const RGBA_VOID: RgbaTuple = [0, 0, 0, 1]
const RGBA_INK_PRIMARY: RgbaTuple = [0.96, 0.96, 0.97, 1]
const RGBA_INK_FAINT: RgbaTuple = [0.28, 0.28, 0.3, 1]
const RGBA_SEM_OK: RgbaTuple = [0.29, 0.87, 0.5, 1]
const RGBA_SEM_WARN: RgbaTuple = [0.96, 0.62, 0.04, 1]
const RGBA_SEM_ALERT: RgbaTuple = [0.94, 0.39, 0.35, 1]
const RGBA_SEM_INFO: RgbaTuple = [0.48, 0.64, 0.77, 1]

export const STATUS_CAMERA_BOOKMARKS: ReadonlyArray<CameraBookmark> = [
  {
    id: "overview",
    label: "Overview",
    theta: 0.14,
    phi: 0.94,
    radius: 23.5,
    target: [0.4, 0.9, 0.0],
    fovYDegrees: 42
  },
  {
    id: "planes",
    label: "Planes",
    theta: 0.82,
    phi: 0.92,
    radius: 17.5,
    target: [4.2, 0.9, 0.0],
    fovYDegrees: 42
  },
  {
    id: "hotspots",
    label: "Hotspots",
    theta: 0.42,
    phi: 0.98,
    radius: 13.5,
    target: [5.4, 1.2, -0.8],
    fovYDegrees: 40
  },
  {
    id: "flow",
    label: "Flow",
    theta: -0.78,
    phi: 0.92,
    radius: 18.5,
    target: [-3.2, 0.8, 0.0],
    fovYDegrees: 42
  }
]

export interface StatusVizCallbacks {
  readonly onSelectDevice?: ((nodeId: string | null) => void) | undefined
  readonly onBackendReady?: ((backend: "webgpu" | "canvas2d" | "headless") => void) | undefined
}

export interface MountStatusVizOptions {
  readonly initialSnapshot: StatusSnapshot
  readonly initialSelectedNodeId?: string | null | undefined
  readonly gpuLayer?: Layer.Layer<GpuBackend> | undefined
  readonly forceCanvas2d?: boolean | undefined
  readonly width?: number | undefined
  readonly height?: number | undefined
  readonly disableRenderLoop?: boolean | undefined
}

export interface MountedStatusVizScene {
  readonly backend: "webgpu" | "canvas2d" | "headless"
  readonly updateSnapshot: (snapshot: StatusSnapshot, selectedNodeId?: string | null) => void
  readonly setSelectedNode: (nodeId: string | null) => void
  readonly setBookmark: (index: number) => void
  readonly setFrozen: (frozen: boolean) => void
  readonly renderOnce: (dtSec?: number) => Promise<void>
  readonly getVramBytes: () => number
  readonly dispose: () => Promise<void>
}

const INGRESS_ANCHORS: Readonly<Record<string, Vec3Tuple>> = {
  "surface:api": [-10.0, 0.35, -5.0],
  "surface:web_chat": [-10.0, 0.35, -3.0],
  "surface:desktop": [-10.0, 0.35, -1.0],
  "surface:agents": [-10.0, 0.35, 1.0],
  "surface:playground": [-10.0, 0.35, 3.0],
  "surface:voice": [-10.0, 0.35, 5.0]
}

const PLANE_HUB_ANCHORS: Readonly<Record<number, Vec3Tuple>> = {
  0: [2.2, 0.35, -5.4],
  1: [4.2, 0.35, -1.8],
  2: [4.2, 0.35, 2.0],
  3: [2.2, 0.35, 5.6]
}

const ROUTER_ANCHOR: Vec3Tuple = [-2.2, 0.65, 0.0]

const pressureToRgba = (pressure: DevicePressureState): RgbaTuple => {
  switch (pressure) {
    case "overwhelmed":
    case "degraded":
      return RGBA_SEM_ALERT
    case "under_provisioned":
    case "warming":
      return RGBA_SEM_WARN
    case "balanced":
      return RGBA_SEM_OK
    case "underutilized":
      return RGBA_SEM_INFO
    case "offline":
      return RGBA_INK_FAINT
  }
}

const pressureToPylonStatus = (device: StatusDeviceNode): PylonStatus => {
  if (!device.online || device.pressure === "offline") return "offline"
  if (device.draining || device.waking || device.pressure === "warming") return "draining"
  if (device.pressure === "degraded") return "stale"
  if (device.activeSlots > 0 || device.totalTps > 0 || device.pressure === "overwhelmed") {
    return "busy"
  }
  return "online"
}

const computeDeviceWorldPosition = (
  device: StatusDeviceNode,
  indexInPlane: number,
  totalInPlane: number
): Vec3Tuple => {
  const hub = PLANE_HUB_ANCHORS[device.plane] ?? [4.0, 0, 0]
  const cols = Math.min(4, Math.max(1, Math.ceil(Math.sqrt(totalInPlane))))
  const row = Math.floor(indexInPlane / cols)
  const col = indexInPlane % cols
  const spreadZ = (col - (Math.min(cols, totalInPlane) - 1) / 2) * 2.15
  const offsetX = 2.8 + row * 2.35
  return [hub[0] + offsetX, 0, hub[2] + spreadZ * 0.72]
}

const prefersReducedMotion = (): boolean => {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches
  } catch (err) {
    recordNonFatalError("web/status-viz", err, "prefers-reduced-motion")
    return false
  }
}

const computeBackingDimensions = (
  container: HTMLElement | null,
  opts: MountStatusVizOptions
): {
  readonly cssW: number
  readonly cssH: number
  readonly backingW: number
  readonly backingH: number
  readonly dpr: number
} => {
  const rect =
    container && typeof container.getBoundingClientRect === "function"
      ? container.getBoundingClientRect()
      : { width: 0, height: 0 }
  const cssW = Math.max(
    320,
    Math.min(1600, Math.round(opts.width ?? (rect.width || container?.clientWidth || 920)))
  )
  const cssH = Math.max(
    280,
    Math.min(900, Math.round(opts.height ?? (rect.height || container?.clientHeight || 480)))
  )
  const rawDpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1
  let dpr = opts.forceCanvas2d ? 1 : Math.min(rawDpr, 2)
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
  canvas: HTMLCanvasElement | null,
  backingW: number,
  backingH: number,
  dpr: number,
  reducedMotion: boolean,
  opts: MountStatusVizOptions
): Layer.Layer<GpuBackend> => {
  if (opts.gpuLayer) return opts.gpuLayer

  const headlessFallback = NativeHeadlessGpuLayer({
    width: Math.min(320, backingW),
    height: Math.min(200, backingH),
    vramBudgetBytes: STATUS_VIZ_VRAM_BUDGET_BYTES,
    renderGraph: {
      hdrEnabled: false,
      dpr: 1,
      bloom: { enabled: false, levels: 0 },
      exposure: 1.05,
      blackLift: 0,
      reducedMotion
    }
  })

  if (!canvas) return headlessFallback

  const canvasFallback = BrowserCanvasLayer(canvas, {
    width: backingW,
    height: backingH,
    vramBudgetBytes: STATUS_VIZ_VRAM_BUDGET_BYTES,
    renderGraph: {
      hdrEnabled: false,
      dpr: 1,
      bloom: { enabled: false, levels: 0 },
      exposure: 1.05,
      blackLift: 0,
      reducedMotion
    },
    gpu: undefined
  }).pipe(Layer.catch(() => headlessFallback))

  if (opts.forceCanvas2d) return canvasFallback

  const hasWebGpu =
    typeof navigator !== "undefined" &&
    "gpu" in navigator &&
    Boolean((navigator as unknown as { readonly gpu?: unknown }).gpu)
  if (!hasWebGpu) return canvasFallback

  return BrowserWebGpuLayer(canvas, {
    width: backingW,
    height: backingH,
    vramBudgetBytes: STATUS_VIZ_VRAM_BUDGET_BYTES,
    renderGraph: {
      hdrEnabled: true,
      dpr,
      bloom: {
        enabled: !reducedMotion,
        threshold: 1.05,
        knee: 0.3,
        mix: 0.14,
        levels: 3
      },
      exposure: 1.06,
      blackLift: 0,
      reducedMotion
    }
  }).pipe(Layer.catch(() => canvasFallback))
}

const mapBackendKind = (kind: GpuBackendKind): "webgpu" | "canvas2d" | "headless" =>
  kind === "webgpu" ? "webgpu" : kind === "canvas2d" ? "canvas2d" : "headless"

const tpsToPacketRate = (tps: number): number => {
  if (!Number.isFinite(tps) || tps <= 0) return 0
  return Math.min(8, Math.max(0.35, Math.log10(tps + 1) * 1.45))
}

const tpsToSparkRate = (tps: number): number => {
  if (!Number.isFinite(tps) || tps <= 0) return 0
  return Math.min(5.5, Math.max(0.4, Math.log10(tps + 1) * 1.15))
}

interface MountedDeviceVisual {
  readonly nodeId: string
  readonly entityId: EntityId
  readonly handle: PylonHandle
  readonly conduit: DataConduitHandle
  readonly position: Vec3Tuple
  readonly bounds: PickableBounds
}

export const mountStatusVizScene = async (
  container: HTMLElement | null,
  callbacks: StatusVizCallbacks,
  opts: MountStatusVizOptions
): Promise<MountedStatusVizScene> => {
  const reducedMotion = prefersReducedMotion()
  const dims = computeBackingDimensions(container, opts)

  let canvas: HTMLCanvasElement | null = null
  if (container && typeof document !== "undefined") {
    container.innerHTML = ""
    canvas = document.createElement("canvas")
    canvas.className = "oa-status-3d-canvas"
    canvas.width = dims.backingW
    canvas.height = dims.backingH
    canvas.style.width = "100%"
    canvas.style.height = "100%"
    canvas.style.display = "block"
    canvas.setAttribute("aria-label", "Interactive 3D network status visualization")
    container.appendChild(canvas)
  }

  const scope = Effect.runSync(Scope.make())
  const gpuLayer = makeResilientGpuLayer(
    canvas,
    dims.backingW,
    dims.backingH,
    dims.dpr,
    reducedMotion,
    opts
  )

  let currentSnapshot = opts.initialSnapshot
  let selectedNodeId: string | null = opts.initialSelectedNodeId ?? null
  let frozen = false
  let disposed = false
  let wakeupPulseAccum = 0
  let lastActivityMs = Date.now()

  const deviceVisuals = new Map<string, MountedDeviceVisual>()
  const entityToNodeId = new Map<EntityId, string>()
  const ingressConduits = new Map<string, DataConduitHandle>()
  const planeConduits = new Map<number, DataConduitHandle>()
  let spilloverConduit: DataConduitHandle | null = null
  let gridController: GridPlaneController | null = null
  let packetStream: DataPacketStreamHandle | null = null
  let worldRef: WorldService | null = null
  let gpuRef: GpuBackendService | null = null
  let cameraRigRef: CameraRigService | null = null
  let stopResize: (() => void) | null = null

  const applyDeviceVisualState = (vis: MountedDeviceVisual, dev: StatusDeviceNode): void => {
    const isSelected = selectedNodeId === dev.nodeId
    const rgba = pressureToRgba(dev.pressure)
    vis.handle.setStatus(pressureToPylonStatus(dev))
    vis.handle.setLoad(dev.utilizationBps / 10_000)
    vis.handle.setSparkRate(reducedMotion ? 0 : tpsToSparkRate(dev.totalTps))
    vis.handle.setSelected(isSelected)
    vis.handle.setPlinthRings([
      {
        fraction: dev.utilizationBps / 10_000,
        label: "Slots",
        highlight: dev.pressure === "overwhelmed" || dev.pressure === "under_provisioned",
        rgba
      },
      ...(dev.memFreePct !== null
        ? [
            {
              fraction: Math.max(0, Math.min(1, 1 - dev.memFreePct / 100)),
              label: "Memory",
              rgba: dev.memFreePct < 15 ? RGBA_SEM_ALERT : RGBA_INK_PRIMARY
            }
          ]
        : [])
    ])
    if (dev.pressure === "overwhelmed" && !reducedMotion) {
      vis.handle.triggerReceiptRing(RGBA_SEM_ALERT, 1.35)
    }

    const conduitState: ConduitState = !dev.online
      ? "idle"
      : dev.pressure === "overwhelmed" || dev.pressure === "degraded"
        ? "error"
        : dev.pressure === "under_provisioned" || dev.pressure === "warming"
          ? "congested"
          : dev.totalTps > 0
            ? "active"
            : "idle"
    vis.conduit.setState(conduitState)
  }

  const syncAllVisuals = (snap: StatusSnapshot): void => {
    currentSnapshot = snap
    const byId = new Map<string, StatusDeviceNode>()
    for (const dev of snap.devices) {
      byId.set(dev.nodeId, dev)
    }

    for (const [nodeId, vis] of deviceVisuals) {
      const dev = byId.get(nodeId)
      if (dev) {
        applyDeviceVisualState(vis, dev)
      }
    }

    for (const surface of snap.surfaces) {
      const conduit = ingressConduits.get(surface.surface)
      if (conduit) {
        conduit.setState(surface.totalTps > 0 ? "active" : "idle")
      }
    }

    for (const plane of snap.planes) {
      const conduit = planeConduits.get(plane.plane)
      if (conduit) {
        const state: ConduitState =
          plane.provisioning === "offline"
            ? "idle"
            : plane.provisioning === "overwhelmed"
              ? "error"
              : plane.provisioning === "under_provisioned" || plane.provisioning === "scaling_up"
                ? "congested"
                : plane.totalTps > 0 || plane.onlineDevices > 0
                  ? "active"
                  : "idle"
        conduit.setState(state)
      }
    }

    if (spilloverConduit) {
      spilloverConduit.setState(snap.wakeup.armed ? "congested" : "idle")
    }
  }

  const buildProgram = Effect.gen(function* () {
    const appLayer = Layer.mergeAll(World.layer({ clearColor: RGBA_VOID }), gpuLayer)
    const ctx = yield* Layer.buildWithScope(appLayer, scope)
    const world = Context.get(ctx, World)
    const gpu = Context.get(ctx, GpuBackend)
    worldRef = world
    gpuRef = gpu

    yield* Effect.gen(function* () {
      yield* world.setClearColor(RGBA_VOID)
      yield* world.setAmbientLight(0.32)
      yield* world.setDirectionalLight({ direction: [0.55, 0.92, 0.5], intensity: 1.15 })

      const camHandle = yield* Camera({
        position: [0.5, 13.5, 19.5],
        target: [0.4, 0.9, 0.0],
        fovYDegrees: 42,
        near: 0.2,
        far: 240
      })

      const cameraRig = createCameraRig({
        bookmarks: STATUS_CAMERA_BOOKMARKS,
        prefersReducedMotion: reducedMotion,
        idleOrbitRadPerSec: reducedMotion ? 0 : 0.018,
        minRadius: 5,
        maxRadius: 55,
        world,
        cameraEntityId: camHandle.id
      })
      cameraRig.flyToIndex(0, { instant: true })
      stepCameraRig(cameraRig, 0)
      cameraRigRef = cameraRig

      gridController = yield* GridPlane({
        minorSpacing: 2.5,
        majorEvery: 4,
        minorLight: 0.16,
        majorLight: 0.34,
        fogStart: 8,
        fogEnd: 65,
        extent: 80,
        color: RGBA_INK_PRIMARY,
        autoAnimate: !reducedMotion
      })

      // Central Router Core Monolith
      yield* MonolithBox({
        size: [1.5, 2.2, 1.5],
        position: [ROUTER_ANCHOR[0], 1.1, ROUTER_ANCHOR[2]],
        edgeRgba: RGBA_INK_PRIMARY
      })

      // Shared instanced packet stream (single GPU draw call for all token packets)
      packetStream = yield* createDataPacketStream({
        capacity: 1024,
        label: "status.tokens.packets",
        autoAnimate: !reducedMotion
      })

      // Ingress hubs & conduits -> Router Core
      for (const surface of opts.initialSnapshot.surfaces) {
        const anchor = INGRESS_ANCHORS[`surface:${surface.surface}`] ?? [-10, 0.35, 0]
        yield* MonolithBox({
          size: [0.65, 0.65, 0.65],
          position: [anchor[0], 0.33, anchor[2]],
          edgeRgba: surface.surface === "api" ? RGBA_SEM_INFO : RGBA_INK_PRIMARY
        })
        const conduit = yield* DataConduit({
          id: `in.${surface.surface}`,
          from: [anchor[0] + 0.35, 0.45, anchor[2]],
          to: [ROUTER_ANCHOR[0] - 0.75, 0.9, ROUTER_ANCHOR[2]],
          pathKind: "bezier",
          arcHeight: 1.25,
          state: surface.totalTps > 0 ? "active" : "idle",
          rgba: surface.surface === "api" ? RGBA_SEM_INFO : RGBA_INK_PRIMARY,
          packetStream,
          packetRate: reducedMotion ? 0 : tpsToPacketRate(surface.totalTps),
          packetShape: surface.surface === "api" ? "diamond" : "square",
          packetSpeed: 0.55,
          packetSize: 0.14,
          autoAnimate: !reducedMotion
        })
        ingressConduits.set(surface.surface, conduit)
      }

      // 4 Compute Plane Hubs & conduits from Router Core
      for (const plane of opts.initialSnapshot.planes) {
        const hub = PLANE_HUB_ANCHORS[plane.plane] ?? [4, 0.35, 0]
        yield* MonolithBox({
          size: [0.95, 0.9, 0.95],
          position: [hub[0], 0.45, hub[2]],
          edgeRgba:
            plane.provisioning === "overwhelmed"
              ? RGBA_SEM_ALERT
              : plane.provisioning === "under_provisioned" || plane.provisioning === "scaling_up"
                ? RGBA_SEM_WARN
                : RGBA_INK_PRIMARY
        })
        const conduit = yield* DataConduit({
          id: `plane.${plane.plane}`,
          from: [ROUTER_ANCHOR[0] + 0.75, 0.95, ROUTER_ANCHOR[2]],
          to: [hub[0] - 0.5, 0.65, hub[2]],
          pathKind: "bezier",
          arcHeight: 1.5,
          state:
            plane.provisioning === "overwhelmed"
              ? "error"
              : plane.provisioning === "under_provisioned"
                ? "congested"
                : plane.totalTps > 0
                  ? "active"
                  : "idle",
          packetStream,
          packetRate: reducedMotion ? 0 : tpsToPacketRate(plane.totalTps),
          packetShape: "diamond",
          packetSpeed: 0.62,
          packetSize: 0.16,
          autoAnimate: !reducedMotion
        })
        planeConduits.set(plane.plane, conduit)
      }

      // Spillover conduit Plane 2 (Cloud TPU) -> Plane 3 (Pylon Swarm)
      spilloverConduit = yield* DataConduit({
        id: "spillover.2.3",
        from: [PLANE_HUB_ANCHORS[2]![0], 0.9, PLANE_HUB_ANCHORS[2]![2]],
        to: [PLANE_HUB_ANCHORS[3]![0], 0.9, PLANE_HUB_ANCHORS[3]![2]],
        pathKind: "bezier",
        arcHeight: 2.1,
        state: opts.initialSnapshot.wakeup.armed ? "congested" : "idle",
        rgba: RGBA_SEM_WARN,
        packetStream,
        packetRate: reducedMotion || !opts.initialSnapshot.wakeup.armed ? 0 : 2.2,
        packetShape: "chevron",
        packetSpeed: 0.75,
        packetSize: 0.16,
        autoAnimate: !reducedMotion
      })

      // Online & Offline Device Pylons grouped by plane
      const pickBounds: Array<PickableBounds> = []
      for (const plane of [0, 1, 2, 3] as const) {
        const planeDevices = opts.initialSnapshot.devices.filter((d) => d.plane === plane)
        const hub = PLANE_HUB_ANCHORS[plane] ?? [4, 0.35, 0]
        for (let i = 0; i < planeDevices.length; i += 1) {
          const dev = planeDevices[i]!
          const pos = computeDeviceWorldPosition(dev, i, planeDevices.length)
          const pylon = yield* PylonMesh({
            archetype: dev.archetype,
            status: pressureToPylonStatus(dev),
            load: dev.utilizationBps / 10_000,
            sparkRate: reducedMotion ? 0 : tpsToSparkRate(dev.totalTps),
            selected: selectedNodeId === dev.nodeId,
            label: dev.nodeId,
            position: pos,
            phaseSeed: i * 1.13 + plane * 2.1,
            autoAnimate: !reducedMotion
          })

          const conduit = yield* DataConduit({
            id: `dev.${dev.nodeId}`,
            from: [hub[0] + 0.45, 0.5, hub[2]],
            to: [pos[0], 0.45, pos[2]],
            pathKind: "bezier",
            arcHeight: 0.8,
            state: dev.online ? (dev.totalTps > 0 ? "active" : "idle") : "idle",
            packetStream,
            packetRate: reducedMotion || !dev.online ? 0 : tpsToPacketRate(dev.totalTps) * 0.65,
            packetShape: "square",
            packetSpeed: 0.7,
            packetSize: 0.12,
            autoAnimate: !reducedMotion
          })

          const bounds: PickableBounds = {
            entityId: pylon.entityId,
            min: [pos[0] - 0.8, 0, pos[2] - 0.8],
            max: [pos[0] + 0.8, 3.8, pos[2] + 0.8]
          }
          pickBounds.push(bounds)

          const vis: MountedDeviceVisual = {
            nodeId: dev.nodeId,
            entityId: pylon.entityId,
            handle: pylon,
            conduit,
            position: pos,
            bounds
          }
          deviceVisuals.set(dev.nodeId, vis)
          entityToNodeId.set(pylon.entityId, dev.nodeId)
          applyDeviceVisualState(vis, dev)
        }
      }

      const pickService = yield* createPickService(world, gpu, {
        hoverThrottleMs: 67,
        cpuFallback: true,
        bounds: pickBounds
      })

      if (canvas && typeof window !== "undefined") {
        yield* attachCameraControls(canvas, cameraRig, {
          flyDurationMs: 420,
          onBookmarkSelect: (_bm, idx) => {
            if (typeof document !== "undefined" && isEditableEventTarget(document.activeElement)) {
              return
            }
            cameraRig.flyToIndex(idx, { durationMs: 420 })
            lastActivityMs = Date.now()
          },
          onReset: () => {
            if (typeof document !== "undefined" && isEditableEventTarget(document.activeElement)) {
              return
            }
            cameraRig.flyToIndex(0, { durationMs: 420 })
            lastActivityMs = Date.now()
          },
          onUserInteraction: () => {
            lastActivityMs = Date.now()
          }
        })

        yield* pickService.attachDomPicking(canvas, {
          enableHover: false,
          onPickEvent: (ev: PickEvent) => {
            lastActivityMs = Date.now()
            if (ev.kind !== "select") return
            if (ev.entityId !== null) {
              const matched = entityToNodeId.get(ev.entityId) ?? null
              if (matched !== null) {
                selectedNodeId = matched
                syncAllVisuals(currentSnapshot)
                callbacks.onSelectDevice?.(matched)
              }
            }
          }
        })

        if (typeof ResizeObserver !== "undefined" && container) {
          const ro = new ResizeObserver(() => {
            if (disposed || !canvas || !container || !gpu.resize) return
            const next = computeBackingDimensions(container, {
              ...opts,
              width: undefined,
              height: undefined
            })
            if (next.backingW !== canvas.width || next.backingH !== canvas.height) {
              canvas.width = next.backingW
              canvas.height = next.backingH
              void Effect.runPromise(gpu.resize(next.backingW, next.backingH)).catch((err) => {
                recordNonFatalError("web/status-viz", err, "gpu.resize")
              })
            }
          })
          ro.observe(container)
          stopResize = () => ro.disconnect()
        }
      }

      // Per-frame camera + wakeup pulse ring stepper
      yield* world.onFrame(({ dt }) => {
        if (disposed) return
        if (!frozen || !cameraRig.getState().isSettled) {
          stepCameraRig(cameraRig, dt)
        }
        if (!frozen && currentSnapshot.wakeup.armed && gridController && !reducedMotion) {
          wakeupPulseAccum += dt
          if (wakeupPulseAccum >= 2.4) {
            wakeupPulseAccum = 0
            gridController.triggerPulseRing(ROUTER_ANCHOR[0], ROUTER_ANCHOR[2], RGBA_SEM_WARN, {
              startRadius: 0.9,
              endRadius: 9.5,
              durationSec: 2.2,
              initialAlpha: 0.55
            })
          }
        }
      })

      // Render initial frame immediately
      yield* stepAndRender(1 / 60)

      if (!opts.disableRenderLoop && gpu.kind !== "software") {
        const isCanvas2d = gpu.kind === "canvas2d"
        yield* startRenderLoop({
          maxFps: reducedMotion ? 10 : isCanvas2d ? 30 : 60,
          idleFps: reducedMotion ? 4 : 15,
          idleTimeoutMs: 10_000,
          lastActivityMs: () => lastActivityMs,
          isHidden: () =>
            disposed ||
            (typeof document !== "undefined" && document.visibilityState === "hidden"),
          isBusy: () => false,
          dprCapWhenBusy: 1.5,
          baseDpr: dims.dpr,
          autoShedBloomMs: 4.0,
          autoShedBloomFrames: 10
        })
      }
    }).pipe(
      Effect.provideService(World, world),
      Effect.provideService(GpuBackend, gpu),
      Effect.provideService(Scope.Scope, scope)
    )

    return mapBackendKind(gpu.kind)
  })

  const exit = await Effect.runPromiseExit(buildProgram)
  if (Exit.isFailure(exit)) {
    await Effect.runPromise(Scope.close(scope, Exit.void))
    throw new Error("Failed to mount 3D status scene.")
  }

  const backend = exit.value
  callbacks.onBackendReady?.(backend)

  return {
    backend,
    updateSnapshot: (snapshot, nextSelected) => {
      if (disposed) return
      if (nextSelected !== undefined) selectedNodeId = nextSelected
      syncAllVisuals(snapshot)
    },
    setSelectedNode: (nodeId) => {
      if (disposed) return
      selectedNodeId = nodeId
      syncAllVisuals(currentSnapshot)
      if (nodeId && cameraRigRef) {
        const vis = deviceVisuals.get(nodeId)
        if (vis) {
          cameraRigRef.focusPoint([vis.position[0], 0.9, vis.position[2]], 9.5, {
            durationMs: 420
          })
          lastActivityMs = Date.now()
        }
      }
    },
    setBookmark: (index) => {
      if (disposed || !cameraRigRef) return
      cameraRigRef.flyToIndex(index, { durationMs: 420 })
      lastActivityMs = Date.now()
    },
    setFrozen: (nextFrozen) => {
      frozen = nextFrozen
    },
    renderOnce: async (dtSec = 1 / 60) => {
      if (disposed || !worldRef || !gpuRef) return
      await Effect.runPromise(
        stepAndRender(dtSec).pipe(
          Effect.provideService(World, worldRef),
          Effect.provideService(GpuBackend, gpuRef)
        )
      )
    },
    getVramBytes: () => gpuRef?.vramAllocatedBytes() ?? 0,
    dispose: async () => {
      if (disposed) return
      disposed = true
      stopResize?.()
      await Effect.runPromise(Scope.close(scope, Exit.void))
      if (container && canvas && canvas.parentElement === container) {
        container.removeChild(canvas)
      }
    }
  }
}
