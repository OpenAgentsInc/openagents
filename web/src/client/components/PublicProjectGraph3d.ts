import { Context, Effect, Exit, Layer, Scope } from "effect"
import {
  BrowserCanvasLayer,
  BrowserWebGpuLayer,
  Camera,
  DataConduit,
  DataPacketStream,
  GRID_ACCENT_CYAN,
  GpuBackend,
  GridPlane,
  MonolithBox,
  NativeHeadlessGpuLayer,
  PylonMesh,
  RingCylinder,
  World,
  attachCameraControls,
  createCameraRig,
  createPickService,
  projectWorldToScreen,
  startRenderLoop,
  stepAndRender,
  stepCameraRig,
  type CameraBookmark,
  type CameraRigService,
  type DataConduitHandle,
  type EntityId,
  type GpuBackendKind,
  type MonolithHandle,
  type PickableBounds,
  type PylonArchetype,
  type PylonHandle,
  type RgbaTuple,
  type RingCylinderHandle,
  type Vec3Tuple
} from "../../../packages/effect-3d/index.ts"
import type {
  PublicGraphEdge,
  PublicGraphNode,
  PublicProjectGraphPayload
} from "../../shared/public-projects.ts"

export interface PublicProjectGraph3dCallbacks {
  readonly onSelectNode: (node: PublicGraphNode) => void
  readonly onBackendReady?: (backend: GpuBackendKind) => void
}

export interface MountedPublicProjectGraph3d {
  readonly dispose: () => Promise<void>
  readonly selectNodeById: (nodeId: string | null) => void
  readonly resetCamera: () => void
  readonly focusNode: (nodeId: string) => void
}

const GRAPH_VRAM_BUDGET_BYTES = 48 * 1024 * 1024

const TEAM_EDGE_RGBA: RgbaTuple = [0.94, 0.96, 1.0, 1.0]
const COMPLETED_RGBA: RgbaTuple = [0.34, 0.92, 0.72, 1.0]
const ACTIVE_RGBA: RgbaTuple = [0.38, 0.82, 1.0, 1.0]
const PLANNED_RGBA: RgbaTuple = [0.52, 0.56, 0.64, 0.9]
const HIGHLIGHT_RGBA: RgbaTuple = [1.0, 1.0, 1.0, 1.0]

const pickArchetypeForNode = (node: PublicGraphNode): PylonArchetype => {
  const slug = (node.projectSlug ?? "").toLowerCase()
  if (slug.includes("ergo")) return "cloud"
  if (slug.includes("psionic")) return "gpu"
  if (slug.includes("coax")) return "unified"
  return "cpu"
}

const makeResilientGpuLayer = (
  canvas: HTMLCanvasElement,
  backingW: number,
  backingH: number,
  dpr: number,
  reducedMotion: boolean
): Layer.Layer<GpuBackend> => {
  const renderGraph = {
    hdrEnabled: true,
    dpr,
    bloom: {
      enabled: !reducedMotion,
      threshold: 0.82,
      knee: 0.28,
      mix: 0.34,
      levels: 4
    },
    exposure: 1.38,
    blackLift: 0.012,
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
    width: Math.min(240, backingW),
    height: Math.min(160, backingH),
    vramBudgetBytes: GRAPH_VRAM_BUDGET_BYTES,
    renderGraph: canvas2dRenderGraph
  })

  const webGpuLayer = BrowserWebGpuLayer(canvas, {
    width: backingW,
    height: backingH,
    vramBudgetBytes: GRAPH_VRAM_BUDGET_BYTES,
    powerPreference: "low-power",
    maxStrokeSegments: 12_288,
    maxDynamicInstances: 2048,
    maxHudQuads: 1024,
    renderGraph
  })

  const canvas2dFallback = BrowserCanvasLayer(canvas, {
    width: backingW,
    height: backingH,
    vramBudgetBytes: GRAPH_VRAM_BUDGET_BYTES,
    renderGraph: canvas2dRenderGraph,
    gpu: undefined
  })

  return webGpuLayer.pipe(
    Layer.catch(() => canvas2dFallback),
    Layer.catch(() => headlessFallback)
  )
}

const computeOverviewBookmark = (graph: PublicProjectGraphPayload): CameraBookmark => {
  if (graph.nodes.length === 0) {
    return {
      id: "overview",
      label: "Overview",
      theta: 0.38,
      phi: 0.98,
      radius: 22,
      target: [0, 1.0, 2.0],
      fovYDegrees: 44
    }
  }
  let minX = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let minZ = Number.POSITIVE_INFINITY
  let maxZ = Number.NEGATIVE_INFINITY
  for (const node of graph.nodes) {
    const [x, , z] = node.position
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (z < minZ) minZ = z
    if (z > maxZ) maxZ = z
  }
  const cx = (minX + maxX) * 0.5
  const cz = (minZ + maxZ) * 0.5
  const span = Math.max(maxX - minX, maxZ - minZ, 13)
  const radius = Math.max(18, Math.min(36, span * 1.12 + 7.5))
  return {
    id: "overview",
    label: "Overview",
    theta: 0.44,
    phi: 0.88,
    radius,
    target: [cx, 1.0, cz + 0.6],
    fovYDegrees: 44
  }
}

interface NodeVisualBinding {
  readonly node: PublicGraphNode
  readonly entityId: EntityId
  readonly anchor: Vec3Tuple
  readonly labelOffsetY: number
  readonly monolith?: MonolithHandle | undefined
  readonly pylon?: PylonHandle | undefined
  readonly haloRing?: RingCylinderHandle | undefined
  readonly labelEl: HTMLDivElement
}

export async function mountPublicProjectGraph3d(
  container: HTMLElement,
  graph: PublicProjectGraphPayload,
  callbacks: PublicProjectGraph3dCallbacks,
  initialSelectedNodeId?: string | null
): Promise<MountedPublicProjectGraph3d> {
  const reducedMotion =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches

  const dpr =
    typeof window !== "undefined" ? Math.min(2, Math.max(1, window.devicePixelRatio || 1)) : 1
  const rect = container.getBoundingClientRect()
  const cssW = Math.max(320, Math.round(rect.width || container.clientWidth || 920))
  const cssH = Math.max(320, Math.round(rect.height || container.clientHeight || 460))
  const backingW = Math.round(cssW * dpr)
  const backingH = Math.round(cssH * dpr)

  const stage = document.createElement("div")
  stage.className = "oa-pg3d-stage"
  stage.setAttribute("data-testid", "public-graph-3d-stage")

  const canvas = document.createElement("canvas")
  canvas.className = "oa-pg3d-canvas"
  canvas.width = backingW
  canvas.height = backingH
  canvas.setAttribute("data-testid", "public-graph-3d-canvas")
  canvas.setAttribute("aria-label", "Interactive 3D OpenAgents Public Project Topology")

  const labelsLayer = document.createElement("div")
  labelsLayer.className = "oa-pg3d-labels"
  labelsLayer.setAttribute("aria-hidden", "false")

  stage.append(canvas, labelsLayer)
  container.replaceChildren(stage)

  const outerScope = Effect.runSync(Scope.make())
  const gpuLayer = makeResilientGpuLayer(canvas, backingW, backingH, dpr, reducedMotion)

  let disposed = false
  let selectedId: string | null = initialSelectedNodeId ?? null
  let lastActivityMs = typeof performance !== "undefined" ? performance.now() : Date.now()
  let lastViewProj: Float32Array | null = null
  let currentCssW = cssW
  let currentCssH = cssH
  let cameraRigRef: CameraRigService | null = null
  let bindings: Array<NodeVisualBinding> = []
  const bindingByEntityId = new Map<EntityId, NodeVisualBinding>()
  const bindingByNodeId = new Map<string, NodeVisualBinding>()
  const overviewBookmark = computeOverviewBookmark(graph)

  const markActivity = () => {
    lastActivityMs = typeof performance !== "undefined" ? performance.now() : Date.now()
  }

  const syncSelectionVisuals = () => {
    for (const b of bindings) {
      const isSelected = b.node.id === selectedId
      if (b.pylon) {
        b.pylon.setSelected(isSelected)
        if (isSelected) {
          b.pylon.triggerReceiptRing(ACTIVE_RGBA, 1.1)
        }
      }
      if (b.monolith) {
        b.monolith.setHighlighted(isSelected)
        if (b.node.kind === "milestone") {
          const baseRgba =
            b.node.status === "completed"
              ? COMPLETED_RGBA
              : b.node.status === "active"
                ? ACTIVE_RGBA
                : PLANNED_RGBA
          b.monolith.setEdgeRgba(isSelected ? HIGHLIGHT_RGBA : baseRgba)
          b.monolith.setEdgeLight(isSelected ? 1.0 : b.node.status === "planned" ? 0.52 : 0.88)
        } else {
          b.monolith.setEdgeRgba(isSelected ? HIGHLIGHT_RGBA : TEAM_EDGE_RGBA)
        }
      }
      b.labelEl.setAttribute("data-selected", isSelected ? "true" : "false")
    }
  }

  const focusNodeInternal = (nodeId: string) => {
    const binding = bindingByNodeId.get(nodeId)
    if (!binding || !cameraRigRef) return
    markActivity()
    const radius =
      binding.node.kind === "team" ? 16 : binding.node.kind === "project" ? 13 : 10.5
    cameraRigRef.flyTo(
      {
        id: `focus:${nodeId}`,
        label: binding.node.label,
        theta: 0.36,
        phi: 0.95,
        radius,
        target: [binding.anchor[0], binding.anchor[1] + 0.8, binding.anchor[2]],
        fovYDegrees: 44
      },
      { durationMs: 420 }
    )
  }

  const selectNodeInternal = (nodeId: string | null, emitCallback: boolean, fly: boolean) => {
    selectedId = nodeId
    syncSelectionVisuals()
    if (nodeId) {
      const binding = bindingByNodeId.get(nodeId)
      if (binding) {
        if (fly) focusNodeInternal(nodeId)
        if (emitCallback) callbacks.onSelectNode(binding.node)
      }
    }
  }

  const updateProjectedLabels = () => {
    if (!lastViewProj || disposed) return
    for (const b of bindings) {
      const proj = projectWorldToScreen(
        [b.anchor[0], b.anchor[1] + b.labelOffsetY, b.anchor[2]],
        lastViewProj,
        currentCssW,
        currentCssH
      )
      if (!proj.visible) {
        b.labelEl.style.opacity = "0"
        b.labelEl.style.pointerEvents = "none"
        continue
      }
      const clampedX = Math.max(54, Math.min(currentCssW - 54, proj.x))
      const clampedY = Math.max(22, Math.min(currentCssH - 22, proj.y))
      b.labelEl.style.opacity = "1"
      b.labelEl.style.pointerEvents = "auto"
      b.labelEl.style.transform = `translate3d(${clampedX.toFixed(1)}px, ${clampedY.toFixed(1)}px, 0) translate(-50%, -100%)`
    }
  }

  const bootProgram = Effect.gen(function*() {
    const appLayer = Layer.mergeAll(
      World.layer({ clearColor: [0.024, 0.027, 0.036, 1] }),
      gpuLayer
    )
    const ctx = yield* Layer.buildWithScope(appLayer, outerScope)
    const world = Context.get(ctx, World)
    const gpu = Context.get(ctx, GpuBackend)
    callbacks.onBackendReady?.(gpu.kind)

    return yield* Effect.gen(function*() {
      yield* world.setClearColor([0.024, 0.027, 0.036, 1])
      yield* world.setAmbientLight(0.26)
      yield* world.setDirectionalLight({ direction: [0.45, 0.92, 0.6], intensity: 0.95 })

      const camHandle = yield* Camera({
        position: [10, 12, 20],
        target: overviewBookmark.target,
        fovYDegrees: overviewBookmark.fovYDegrees ?? 44,
        near: 0.15,
        far: 300
      })

      const cameraRig = createCameraRig({
        bookmarks: [overviewBookmark],
        prefersReducedMotion: reducedMotion,
        idleOrbitRadPerSec: reducedMotion ? 0 : 0.042,
        minRadius: 5.5,
        maxRadius: 46,
        world,
        cameraEntityId: camHandle.id
      })
      cameraRig.flyToIndex(0, { instant: true })
      stepCameraRig(cameraRig, 0)
      cameraRigRef = cameraRig

      // Architectural floor grid
      yield* GridPlane({
        minorSpacing: 3.5,
        majorEvery: 5,
        minorLight: 0.22,
        majorLight: 0.56,
        fogStart: 10,
        fogEnd: 92,
        extent: 190,
        color: GRID_ACCENT_CYAN
      })

      const packetStream = yield* DataPacketStream.create({
        capacity: 384,
        label: "public.projects.packets"
      })

      const nodePosById = new Map<string, Vec3Tuple>()
      const pickBounds: Array<PickableBounds> = []
      const pylons: Array<PylonHandle> = []
      const rings: Array<{ readonly handle: RingCylinderHandle; readonly speed: number; readonly fill: number }> = []
      const conduits: Array<DataConduitHandle> = []

      // Build 3D geometry for every graph node
      for (const node of graph.nodes) {
        const [x, y, z] = node.position
        nodePosById.set(node.id, [x, y, z])

        const labelEl = document.createElement("div")
        labelEl.className = `oa-pg3d-label oa-pg3d-label--${node.kind} oa-pg3d-label--${node.status}`
        labelEl.setAttribute("role", "button")
        labelEl.setAttribute("tabindex", "0")
        labelEl.setAttribute("data-node-id", node.id)
        labelEl.setAttribute("data-selected", node.id === selectedId ? "true" : "false")

        const dot = document.createElement("span")
        dot.className = "oa-pg3d-label-dot"
        const text = document.createElement("span")
        text.className = "oa-pg3d-label-text"
        text.textContent = node.label
        labelEl.append(dot, text)

        if (node.issueNumber !== null) {
          const badge = document.createElement("span")
          badge.className = "oa-pg3d-label-tag"
          badge.textContent = `#${node.issueNumber}`
          labelEl.append(badge)
        } else if (node.kind === "team") {
          const badge = document.createElement("span")
          badge.className = "oa-pg3d-label-tag"
          badge.textContent = "TEAM"
          labelEl.append(badge)
        }

        const activate = () => selectNodeInternal(node.id, true, true)
        labelEl.addEventListener("click", (ev) => {
          ev.stopPropagation()
          activate()
        })
        labelEl.addEventListener("keydown", (ev) => {
          if (ev.key === "Enter" || ev.key === " ") {
            ev.preventDefault()
            activate()
          }
        })
        labelsLayer.appendChild(labelEl)

        if (node.kind === "team") {
          const monolith = yield* MonolithBox({
            position: [x, y + 1.55, z],
            size: [2.5, 3.1, 2.5],
            cutCorners: true,
            edgeLight: 0.94,
            edgeCorePx: 1.0,
            edgeGlowPx: 4.4,
            interiorFill: 0.16,
            label: `pub.team.${node.teamSlug}`
          })
          monolith.setEdgeRgba(TEAM_EDGE_RGBA)
          const haloRing = yield* RingCylinder({
            segments: 40,
            rings: 1,
            radius: 2.35,
            ringHeight: 0.18,
            segmentThickness: 0.08,
            position: [x, 0.14, z],
            label: `pub.team.ring.${node.teamSlug}`
          })
          haloRing.updateRing(0.72, 0, 0.35)
          rings.push({ handle: haloRing, speed: 0.14, fill: 0.72 })
          pickBounds.push({
            entityId: monolith.entityId,
            min: [x - 1.6, y, z - 1.6],
            max: [x + 1.6, y + 3.2, z + 1.6],
            label: node.label
          })
          const binding: NodeVisualBinding = {
            node,
            entityId: monolith.entityId,
            anchor: [x, y, z],
            labelOffsetY: 3.55,
            monolith,
            haloRing,
            labelEl
          }
          bindings.push(binding)
          bindingByEntityId.set(monolith.entityId, binding)
          bindingByNodeId.set(node.id, binding)
        } else if (node.kind === "project") {
          const isFeatured =
            (node.projectSlug ?? "").toLowerCase().includes("ergo") || node.status === "active"
          const pylon = yield* PylonMesh({
            archetype: pickArchetypeForNode(node),
            position: [x, y, z],
            status: isFeatured ? "busy" : "online",
            load: isFeatured ? 0.82 : 0.44,
            sparkRate: isFeatured ? 1.4 : 0.65,
            phaseSeed: x * 0.3 + z * 0.2,
            label: `pub.proj.${node.projectSlug ?? node.id}`
          })
          pylons.push(pylon)

          let haloRing: RingCylinderHandle | undefined
          if (isFeatured) {
            haloRing = yield* RingCylinder({
              segments: 36,
              rings: 1,
              radius: 1.85,
              ringHeight: 0.2,
              segmentThickness: 0.09,
              position: [x, y + 0.15, z],
              label: `pub.proj.ring.${node.projectSlug ?? node.id}`
            })
            haloRing.updateRing(0.6, 0, 0.4)
            rings.push({ handle: haloRing, speed: -0.22, fill: 0.6 })
          }

          pickBounds.push({
            entityId: pylon.entityId,
            min: [x - 1.3, y, z - 1.3],
            max: [x + 1.3, y + Math.max(2.2, pylon.machineTop), z + 1.3],
            label: node.label
          })
          const binding: NodeVisualBinding = {
            node,
            entityId: pylon.entityId,
            anchor: [x, y, z],
            labelOffsetY: Math.max(2.7, pylon.machineTop + 0.85),
            pylon,
            haloRing,
            labelEl
          }
          bindings.push(binding)
          bindingByEntityId.set(pylon.entityId, binding)
          bindingByNodeId.set(node.id, binding)
        } else {
          // Milestone node
          const isActive = node.status === "active"
          const isCompleted = node.status === "completed"
          const height = isActive ? 1.35 : isCompleted ? 1.0 : 0.72
          const monolith = yield* MonolithBox({
            position: [x, y + height * 0.5, z],
            size: [1.05, height, 1.05],
            cutCorners: true,
            edgeLight: isActive ? 0.96 : isCompleted ? 0.86 : 0.5,
            edgeCorePx: isActive ? 1.0 : 0.82,
            edgeGlowPx: isActive ? 4.4 : 3.0,
            interiorFill: isCompleted ? 0.85 : isActive ? 0.45 : 0.08,
            label: `pub.milestone.${node.milestoneKey ?? node.id}`
          })
          monolith.setEdgeRgba(
            isCompleted ? COMPLETED_RGBA : isActive ? ACTIVE_RGBA : PLANNED_RGBA
          )

          let haloRing: RingCylinderHandle | undefined
          if (isActive) {
            haloRing = yield* RingCylinder({
              segments: 28,
              rings: 1,
              radius: 1.05,
              ringHeight: 0.12,
              segmentThickness: 0.07,
              position: [x, y + 0.1, z],
              label: `pub.milestone.ring.${node.milestoneKey ?? node.id}`
            })
            haloRing.updateRing(0.45, 0, 0.2)
            rings.push({ handle: haloRing, speed: 0.38, fill: 0.45 })
          }

          pickBounds.push({
            entityId: monolith.entityId,
            min: [x - 0.85, y, z - 0.85],
            max: [x + 0.85, y + height + 0.2, z + 0.85],
            label: node.label
          })
          const binding: NodeVisualBinding = {
            node,
            entityId: monolith.entityId,
            anchor: [x, y, z],
            labelOffsetY: height + 0.55,
            monolith,
            haloRing,
            labelEl
          }
          bindings.push(binding)
          bindingByEntityId.set(monolith.entityId, binding)
          bindingByNodeId.set(node.id, binding)
        }
      }

      // Build animated 3D conduits for every edge
      const makeEdgeConduit = (edge: PublicGraphEdge) =>
        Effect.gen(function*() {
          const fromPos = nodePosById.get(edge.from)
          const toPos = nodePosById.get(edge.to)
          if (!fromPos || !toPos) return
          const isDep = edge.kind === "dependency"
          const isParent = edge.kind === "parent"
          const isOwns = edge.kind === "owns"
          const yFrom = isOwns ? 0.35 : isDep ? 1.55 : 0.95
          const yTo = isOwns ? 0.35 : isDep ? 1.55 : 0.65
          const conduit = yield* DataConduit({
            id: edge.id,
            from: [fromPos[0], fromPos[1] + yFrom, fromPos[2]],
            to: [toPos[0], toPos[1] + yTo, toPos[2]],
            pathKind: isOwns ? "ground" : "bezier",
            arcHeight: isDep ? 2.5 : isParent ? 1.45 : 0.95,
            state: edge.active ? "active" : "idle",
            packetStream,
            packetRate: edge.active ? (isParent ? 1.35 : isDep ? 0.9 : 0.72) : 0,
            packetShape: isDep ? "chevron" : isParent ? "diamond" : "square",
            packetSpeed: isParent ? 0.86 : isDep ? 0.62 : 0.7,
            packetSize: isParent ? 0.16 : 0.13
          })
          conduits.push(conduit)
        })

      for (const edge of graph.edges) {
        yield* makeEdgeConduit(edge)
      }

      const pickService = yield* createPickService(world, gpu, {
        hoverThrottleMs: 80,
        cpuFallback: true,
        bounds: pickBounds
      })

      yield* attachCameraControls(canvas, cameraRig, {
        flyDurationMs: 420,
        onReset: () => {
          markActivity()
          cameraRig.flyToIndex(0, { durationMs: 420 })
        },
        onUserInteraction: () => {
          markActivity()
        }
      })

      yield* pickService.attachDomPicking(canvas, {
        enableHover: false,
        onPickEvent: (ev) => {
          if ((ev.kind !== "select" && ev.kind !== "double_click") || ev.entityId === null) return
          const hit = bindingByEntityId.get(ev.entityId)
          if (hit) {
            selectNodeInternal(hit.node.id, true, true)
          }
        }
      })

      yield* world.onRenderPass("opaque", (passCtx) => {
        lastViewProj = new Float32Array(passCtx.snapshot.viewProjMatrix)
        updateProjectedLabels()
      })

      yield* world.onFrame(({ elapsed, dt }) => {
        stepCameraRig(cameraRig, dt)
        for (const p of pylons) {
          p.stepAnimation(dt, elapsed)
        }
        for (const c of conduits) {
          c.stepAnimation(dt, elapsed)
        }
        for (const r of rings) {
          const ptr = ((elapsed * r.speed) % 1 + 1) % 1
          r.handle.updateRing(r.fill, ptr, r.fill * 0.5)
        }
        packetStream.step(dt)
      })

      syncSelectionVisuals()
      yield* stepAndRender(1 / 60)

      if (gpu.kind !== "software") {
        const isCanvas2d = gpu.kind === "canvas2d"
        yield* startRenderLoop({
          maxFps: isCanvas2d ? 30 : 60,
          idleFps: 18,
          idleTimeoutMs: 12_000,
          lastActivityMs: () => lastActivityMs,
          isHidden: () =>
            disposed ||
            (typeof document !== "undefined" && document.visibilityState === "hidden"),
          isBusy: () => false,
          dprCapWhenBusy: 1.5,
          baseDpr: dpr,
          autoShedBloomMs: 4.5,
          autoShedBloomFrames: 10
        })
      }

      return { world, gpu, cameraRig }
    }).pipe(
      Effect.provideService(World, world),
      Effect.provideService(GpuBackend, gpu),
      Effect.provideService(Scope.Scope, outerScope)
    )
  })

  const runtime = await Effect.runPromise(bootProgram).catch(() => null)

  let resizeObserver: ResizeObserver | null = null
  if (typeof ResizeObserver !== "undefined" && runtime !== null) {
    resizeObserver = new ResizeObserver((entries) => {
      if (disposed) return
      const entry = entries[0]
      if (!entry) return
      const nextW = Math.max(320, Math.round(entry.contentRect.width))
      const nextH = Math.max(320, Math.round(entry.contentRect.height))
      if (nextW === currentCssW && nextH === currentCssH) return
      currentCssW = nextW
      currentCssH = nextH
      markActivity()
      updateProjectedLabels()
    })
    resizeObserver.observe(container)
  }

  return {
    dispose: async () => {
      if (disposed) return
      disposed = true
      resizeObserver?.disconnect()
      resizeObserver = null
      bindings = []
      bindingByEntityId.clear()
      bindingByNodeId.clear()
      await Effect.runPromise(Scope.close(outerScope, Exit.void)).catch(() => undefined)
      stage.remove()
    },
    selectNodeById: (nodeId) => {
      selectNodeInternal(nodeId, false, false)
    },
    resetCamera: () => {
      markActivity()
      cameraRigRef?.flyToIndex(0, { durationMs: 420 })
    },
    focusNode: (nodeId) => {
      focusNodeInternal(nodeId)
    }
  }
}
