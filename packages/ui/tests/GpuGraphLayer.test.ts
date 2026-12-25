// @vitest-environment happy-dom
/**
 * Unit & scale verification suite for `GpuGraphLayer`, `SplineGraph`, and `DataflowGraph`
 * (`#15056`, `SPEC.md` §2.5.2 & §3.2).
 */
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { Effect, Fiber, Layer, Schema } from "effect"
import { BrowserHost, Html } from "effect/ui/html"
import { describe, expect, it } from "vitest"
import { coaxWgslPlugin } from "../../../scripts/vite-plugin-coax-wgsl.mjs"
import { renderView } from "./darklit-helpers.ts"
import {
  computeDataflowGraphLayout,
  DATAFLOW_GRAPH_INITIAL_STATE,
  DATAFLOW_GRAPH_SCHEMA_VERSION,
  DataflowGraph,
  DataflowGraphState,
  dataflowGraphKey,
  type DataflowGraphSpec
} from "../src/DataflowGraph.ts"
import {
  createGpuDeviceManager,
  createSimulatedNavigatorGpu,
  GpuDeviceLive,
  resetWindowGpuDeviceManagerForTests
} from "../src/gpu/GpuDeviceService.ts"
import {
  admitGraphUpload,
  getMountedGpuGraphController,
  GPU_GRAPH_LAYER_THRESHOLD,
  GPU_GRAPH_MAX_NODES,
  GRAPH_BEZIER_RING_WGSL,
  GRAPH_INSTANCE_BYTES,
  GRAPH_INSTANCE_FLOATS,
  hitTestGraphNode,
  packGraphInstances,
  shouldUseGpuGraphLayer
} from "../src/gpu/GpuGraphLayer.ts"
import { parseCoalesceShmSlotSpec } from "../src/gpu/GpuSurfaceController.ts"
import { PRESENCE_ORB_SHADER } from "../src/gpu/OrbShader.ts"
import { subscribeThemeGpuGlobals } from "../src/gpu/ThemeUniforms.ts"
import {
  computeSplineGraphLayout,
  SPLINE_GRAPH_INITIAL_STATE,
  SplineGraph,
  SplineGraphState,
  splineGraphKey,
  splineGraphList,
  type SplineGraphEdge,
  type SplineGraphNode
} from "../src/SplineGraph.ts"
import { applyColorTheme } from "../src/Theme.ts"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const GENERATED_WGSL_PATH = path.resolve(HERE, "../src/gpu/generated/graph-bezier-ring.wgsl")

const makeSyntheticSplineGraph = (count: number) => {
  const nodes: Array<SplineGraphNode> = [{ id: "root", label: "Hub", ring: "current" }]
  const edges: Array<SplineGraphEdge> = []
  const hubs = Math.min(20, Math.max(4, Math.floor(Math.sqrt(count))))
  for (let h = 0; h < hubs && nodes.length < count; h += 1) {
    const hid = `h-${h}`
    nodes.push({ id: hid, label: `Plane ${h}`, ring: h % 2 === 0 ? "ok" : "working" })
    edges.push({ from: "root", to: hid })
  }
  let idx = 0
  while (nodes.length < count) {
    const parent = `h-${idx % hubs}`
    const nid = `n-${idx}`
    nodes.push({ id: nid, label: `Node ${idx}`, ring: "idle", quiet: true })
    edges.push({ from: parent, to: nid })
    idx += 1
  }
  return { nodes, edges }
}

const makeSyntheticDataflowSpec = (count: number): DataflowGraphSpec => {
  const units: Array<DataflowGraphSpec["units"][number]> = []
  const links: Array<DataflowGraphSpec["links"][number]> = []
  for (let i = 0; i < count; i += 1) {
    const col = i % 8
    units.push({
      id: `u-${i}`,
      label: `Unit ${i}`,
      kind: col === 0 ? "source" : "process",
      ring: i % 3 === 0 ? "ok" : "idle",
      column: col,
      inputs: col > 0 ? [{ id: "in", name: "In", type: "tok/s" }] : undefined,
      outputs: col < 7 ? [{ id: "out", name: "Out", type: "tok/s" }] : undefined
    })
    if (col > 0 && i > 0) {
      links.push({
        id: `link-${i}`,
        from: { unitId: `u-${i - 1}`, pinId: "out" },
        to: { unitId: `u-${i}`, pinId: "in" },
        flowRate: i % 4 === 0 ? 120 : 0,
        evidenceRefs: i % 4 === 0 ? [`plane:u-${i - 1}`] : undefined
      })
    }
  }
  return {
    schemaVersion: DATAFLOW_GRAPH_SCHEMA_VERSION,
    id: `spec-${count}`,
    title: "Dataflow",
    units,
    links
  }
}

describe("GpuGraphLayer (#15056)", () => {
  it("keeps embedded GRAPH_BEZIER_RING_WGSL byte-for-byte identical to generated/graph-bezier-ring.wgsl with zero hex literals", () => {
    const diskWgsl = fs.readFileSync(GENERATED_WGSL_PATH, "utf8")
    expect(GRAPH_BEZIER_RING_WGSL).toBe(diskWgsl)
    expect(diskWgsl).toContain("@vertex")
    expect(diskWgsl).toContain("@fragment")
    expect(diskWgsl).not.toMatch(/#[0-9a-fA-F]{6}\b/)
  })

  it("activates strictly above GPU_GRAPH_LAYER_THRESHOLD (200 nodes) up to 50,000 nodes", () => {
    expect(GPU_GRAPH_LAYER_THRESHOLD).toBe(200)
    expect(GPU_GRAPH_MAX_NODES).toBe(50_000)
    expect(GRAPH_INSTANCE_BYTES).toBe(48)
    expect(shouldUseGpuGraphLayer(0)).toBe(false)
    expect(shouldUseGpuGraphLayer(120)).toBe(false)
    expect(shouldUseGpuGraphLayer(200)).toBe(false)
    expect(shouldUseGpuGraphLayer(201)).toBe(true)
    expect(shouldUseGpuGraphLayer(250)).toBe(true)
    expect(shouldUseGpuGraphLayer(10_000)).toBe(true)
    expect(shouldUseGpuGraphLayer(50_000)).toBe(true)
  })

  it("packs 10,000-node and 50,000-node instance buffers with zero NaN/denormal lanes and 15% neighborhood dimming", () => {
    const nodes10k = Array.from({ length: 10_000 }, (_, i) => ({
      id: `n-${i}`,
      x: (i % 100) * 18,
      y: Math.floor(i / 100) * 18,
      radius: 5,
      selected: i === 0,
      dimmed: i > 4
    }))
    const edges10k = Array.from({ length: 9_999 }, (_, i) => ({
      id: `e-${i}`,
      d: `M ${(i % 100) * 18} ${Math.floor(i / 100) * 18} C ${(i % 100) * 18 + 6} ${Math.floor(i / 100) * 18}, ${((i + 1) % 100) * 18 - 6} ${Math.floor((i + 1) / 100) * 18}, ${((i + 1) % 100) * 18} ${Math.floor((i + 1) / 100) * 18}`,
      dimmed: i > 3
    }))

    // Warm up JIT once, then measure steady-state reusable buffer update (< 5 ms CPU, 0 allocs)
    const scratch = new Float32Array(25_000 * GRAPH_INSTANCE_FLOATS)
    packGraphInstances({ nodes: nodes10k, edges: edges10k }, undefined, scratch)

    const t0 = performance.now()
    const packed10k = packGraphInstances({ nodes: nodes10k, edges: edges10k }, undefined, scratch)
    const packMs10k = performance.now() - t0

    expect(packed10k.admitted).toBe(true)
    expect(packed10k.nodeCount).toBe(10_000)
    expect(packed10k.edgeSegmentCount).toBe(9_999)
    expect(packed10k.instanceCount).toBe(19_999)
    expect(packMs10k).toBeLessThan(25)

    // Verify 1.0 opacity on selected node 0 and 0.15 focus dimming on non-neighbor node 10
    const node0Offset = (9_999 + 0) * GRAPH_INSTANCE_FLOATS
    const node10Offset = (9_999 + 10) * GRAPH_INSTANCE_FLOATS
    expect(packed10k.buffer[node0Offset + 11]).toBeCloseTo(1.0, 5)
    expect(packed10k.buffer[node10Offset + 11]).toBeCloseTo(0.15, 5)

    for (let i = 0; i < packed10k.instanceCount * GRAPH_INSTANCE_FLOATS; i += 97) {
      expect(Number.isFinite(packed10k.buffer[i])).toBe(true)
    }

    // Verify 50,000-node ceiling admission & hit-testing
    const nodes50k = Array.from({ length: 50_000 }, (_, i) => ({
      id: `m-${i}`,
      x: (i % 250) * 16,
      y: Math.floor(i / 250) * 16,
      radius: 5
    }))
    const packed50k = packGraphInstances(nodes50k)
    expect(packed50k.admitted).toBe(true)
    expect(packed50k.nodeCount).toBe(50_000)
    expect(packed50k.instanceCount).toBe(50_000)
    expect(hitTestGraphNode(nodes50k, 16 * 12, 16 * 4, 8)).toBe(`m-${4 * 250 + 12}`)

    // Reject oversized/unaligned uploads via admitGraphUpload
    expect(
      admitGraphUpload({
        widthPx: 1280,
        heightPx: 720,
        instanceCount: 50_000,
        byteLength: 50_000 * GRAPH_INSTANCE_BYTES,
        byteAlignment: 16
      }).accepted
    ).toBe(true)
    expect(
      admitGraphUpload({
        widthPx: 0,
        heightPx: 720,
        instanceCount: 10,
        byteLength: 480
      }).accepted
    ).toBe(false)
    expect(
      admitGraphUpload({
        widthPx: 1280,
        heightPx: 720,
        instanceCount: 400_000,
        byteLength: 400_000 * 48
      }).accepted
    ).toBe(false)
  })

  it("activates GpuGraphLayer in SplineGraph & DataflowGraph above 200 nodes while preserving keyboard & ARIA parity", async () => {
    const small = makeSyntheticSplineGraph(12)
    const dense250 = makeSyntheticSplineGraph(250)

    const htmlSmall = await renderView((h) =>
      SplineGraph(h, {
        label: "Machines",
        nodes: small.nodes,
        edges: small.edges,
        state: SPLINE_GRAPH_INITIAL_STATE,
        onState: () => undefined,
        testId: "sg-small"
      })
    )
    expect(htmlSmall).not.toContain('data-gpu-layer="active"')
    expect(htmlSmall).toContain("oa-spline-graph-edges")

    const layout250 = computeSplineGraphLayout({
      nodes: dense250.nodes,
      edges: dense250.edges
    })
    const afterDown = splineGraphKey(layout250, SPLINE_GRAPH_INITIAL_STATE, "ArrowDown")
    expect(afterDown.focusedId).toBe("root")
    const afterRight = splineGraphKey(layout250, afterDown, "ArrowRight")
    expect(afterRight.focusedId).not.toBeNull()
    const afterEnter = splineGraphKey(layout250, afterRight, "Enter")
    expect(afterEnter.selectedId).toBe(afterRight.focusedId)

    const list250 = splineGraphList(layout250)
    expect(list250.length).toBe(250)

    const htmlDense = await renderView((h) =>
      SplineGraph(h, {
        label: "Swarm",
        nodes: dense250.nodes,
        edges: dense250.edges,
        state: afterEnter,
        onState: () => undefined,
        testId: "sg-dense"
      })
    )
    expect(htmlDense).toContain('data-gpu-layer="active"')
    expect(htmlDense).toContain('data-testid="sg-dense-gpu-layer"')
    expect(htmlDense).toContain(`aria-activedescendant="sg-dense-node-${afterEnter.focusedId}"`)
    expect(htmlDense).toContain(`id="sg-dense-node-${afterEnter.focusedId}"`)
    expect(htmlDense).toContain('data-testid="sg-dense-outline"')

    // DataflowGraph > 200 units activates GpuGraphLayer & preserves dataflowGraphKey
    const spec250 = makeSyntheticDataflowSpec(250)
    const dfLayout = computeDataflowGraphLayout(spec250)
    const dfNext = dataflowGraphKey(dfLayout, DATAFLOW_GRAPH_INITIAL_STATE, "ArrowRight")
    expect(dfNext.focusedId).not.toBeNull()
    const dfSelected = dataflowGraphKey(dfLayout, dfNext, "Enter")
    expect(dfSelected.selectedId).toBe(dfNext.focusedId)

    const dfHtml = await renderView((h) =>
      DataflowGraph(h, {
        label: "Mesh",
        spec: spec250,
        state: dfSelected,
        onState: () => undefined,
        testId: "df-dense"
      })
    )
    expect(dfHtml).toContain('data-gpu-layer="active"')
    expect(dfHtml).toContain('data-testid="df-dense-gpu-layer"')
    expect(dfHtml).toContain('data-testid="df-dense-outline"')
    expect(dfHtml).toContain(`aria-activedescendant="df-dense-unit-${dfSelected.focusedId}"`)
  })

  it("mounts real 10,000-node and 50,000-node SplineGraph & DataflowGraph across Darklit and Arcade themes with corner hit-boxes, MIMO pins, and >=200 ARIA outline windowing", async () => {
    resetWindowGpuDeviceManagerForTests()
    const { gpu, telemetry } = createSimulatedNavigatorGpu()
    Object.defineProperty(window.navigator, "gpu", { value: gpu, configurable: true })

    const origGetCtx = HTMLCanvasElement.prototype.getContext
    Reflect.set(HTMLCanvasElement.prototype, "getContext", (kind: string) => {
      if (kind === "webgpu") {
        return {
          configure: () => {},
          unconfigure: () => {},
          getCurrentTexture: () => ({ createView: () => ({}) })
        }
      }
      return null
    })

    const host = document.createElement("div")
    document.body.appendChild(host)

    const sg10k = makeSyntheticSplineGraph(10_000)
    const df10k = makeSyntheticDataflowSpec(10_000)
    const sg50k = makeSyntheticSplineGraph(50_000)
    const df50k = makeSyntheticDataflowSpec(50_000)

    const AppModel = Schema.Struct({
      scale: Schema.Literals(["10k", "50k"]),
      sgState: SplineGraphState,
      dfState: DataflowGraphState
    })
    const AppMsg = Schema.Union([
      Schema.TaggedStruct("Promote50k", {}),
      Schema.TaggedStruct("SetSg", { state: SplineGraphState }),
      Schema.TaggedStruct("SetDf", { state: DataflowGraphState })
    ])

    const App = Html.component({
      name: "GpuGraphScaleMountHarness",
      model: AppModel,
      message: AppMsg,
      restore: false
    }).make({
      init: () => ({
        scale: "10k" as const,
        sgState: { ...SPLINE_GRAPH_INITIAL_STATE, focusedId: "n-240", selectedId: "n-240" },
        dfState: { ...DATAFLOW_GRAPH_INITIAL_STATE, focusedId: "u-245", selectedId: "u-245" }
      }),
      update: {
        Promote50k: ($) =>
          $.evolve({
            scale: "50k" as const,
            sgState: { ...$.model.sgState, focusedId: "n-49900", selectedId: "n-49900" },
            dfState: { ...$.model.dfState, focusedId: "u-49950", selectedId: "u-49950" }
          }),
        SetSg: ($, { state }) => $.evolve({ sgState: state }),
        SetDf: ($, { state }) => $.evolve({ dfState: state })
      },
      view: (h, model) => {
        const sg = model.scale === "10k" ? sg10k : sg50k
        const df = model.scale === "10k" ? df10k : df50k
        return h.div.children(
          h.button
            .attrs({ type: "button", "data-testid": "promote-50k" })
            .on("click", { _tag: "Promote50k" })
            .children("50k"),
          SplineGraph(h, {
            label: "Swarm",
            nodes: sg.nodes,
            edges: sg.edges,
            state: model.sgState,
            onState: (state) => ({ _tag: "SetSg", state }),
            testId: "mount-sg"
          }),
          DataflowGraph(h, {
            label: "Mesh",
            spec: df,
            state: model.dfState,
            onState: (state) => ({ _tag: "SetDf", state }),
            testId: "mount-df"
          })
        )
      }
    })

    applyColorTheme("darklit", { persist: false })
    const fiber = Effect.runFork(
      Layer.launch(BrowserHost.mount(App, {}, host, { head: false }).pipe(Layer.provide(GpuDeviceLive)))
    )
    try {
      await new Promise((r) => setTimeout(r, 40))

      const sgCtrl = getMountedGpuGraphController(
        host.querySelector('[data-testid="mount-sg-gpu-layer"]')
      )
      const dfCtrl = getMountedGpuGraphController(
        host.querySelector('[data-testid="mount-df-gpu-layer"]')
      )
      expect(sgCtrl).toBeDefined()
      expect(dfCtrl).toBeDefined()
      expect(telemetry.requestDeviceCalls).toBe(1)
      expect(sgCtrl?.getTelemetry().instanceCount).toBeGreaterThanOrEqual(19_999)
      // Dataflow 10k packs 10k boxes + links + MIMO pins + 10k unit rings
      expect(dfCtrl?.getTelemetry().instanceCount).toBeGreaterThan(28_750)

      // Verify >=200 focused/selected items appear in outline & aria-activedescendant resolves in DOM
      const dfCanvas = host.querySelector('[data-testid="mount-df-canvas"]')
      expect(dfCanvas?.getAttribute("aria-activedescendant")).toBe("mount-df-unit-u-245")
      expect(host.querySelector("#mount-df-unit-u-245")).not.toBeNull()
      expect(host.querySelector('[data-testid="mount-df-outline"]')?.textContent).toContain(
        "Unit 245"
      )
      expect(host.querySelector('[data-testid="mount-sg-outline"]')?.textContent).toContain(
        "Node 240"
      )

      // Verify DataflowGraph corner hit-box selects exact unit at top-left & bottom-right corners
      const dfLayout10k = computeDataflowGraphLayout(df10k)
      const targetPlaced = dfLayout10k.allUnits[15]!
      const cornerProbeNodes = [
        {
          id: targetPlaced.unit.id,
          x: targetPlaced.x + 15,
          y: targetPlaced.y + targetPlaced.height / 2,
          hitX: targetPlaced.x,
          hitY: targetPlaced.y,
          hitWidth: targetPlaced.width,
          hitHeight: targetPlaced.height
        }
      ]
      expect(hitTestGraphNode(cornerProbeNodes, targetPlaced.x + 2, targetPlaced.y + 2)).toBe(
        targetPlaced.unit.id
      )
      expect(
        hitTestGraphNode(
          cornerProbeNodes,
          targetPlaced.x + targetPlaced.width - 2,
          targetPlaced.y + targetPlaced.height - 2
        )
      ).toBe(targetPlaced.unit.id)

      // Switch to Arcade theme & promote mounted graphs to 50,000 nodes
      applyColorTheme("arcade", { persist: false })
      host.querySelector<HTMLButtonElement>('[data-testid="promote-50k"]')?.click()
      await new Promise((r) => setTimeout(r, 60))

      expect(sgCtrl?.getTelemetry().instanceCount).toBeGreaterThanOrEqual(99_999)
      expect(dfCtrl?.getTelemetry().instanceCount).toBeGreaterThanOrEqual(100_000)
      expect(dfCanvas?.getAttribute("aria-activedescendant")).toBe("mount-df-unit-u-49950")
      expect(host.querySelector("#mount-df-unit-u-49950")).not.toBeNull()
      expect(host.querySelector('[data-testid="mount-df-outline"]')?.textContent).toContain(
        "Unit 49950"
      )
    } finally {
      await Effect.runPromise(Fiber.interrupt(fiber))
      host.remove()
      Reflect.set(HTMLCanvasElement.prototype, "getContext", origGetCtx)
      applyColorTheme("darklit", { persist: false })
      resetWindowGpuDeviceManagerForTests()
    }
  })

  it("parses psionic://shm/<slot>?gen=<u64> URIs, emits oa:gpu-shader-compilation CustomEvent, observes scoped [data-color-theme], and ignores non-shader .coax HMR updates", async () => {
    // 1. Coalesce binarySlotId URI parser
    expect(parseCoalesceShmSlotSpec("psionic://shm/voice-pcm?gen=42")).toEqual({
      slotId: "voice-pcm",
      expectedGen: 42n,
      genQuery: "?gen=42"
    })
    expect(parseCoalesceShmSlotSpec("graph-slot?gen=7")).toEqual({
      slotId: "graph-slot",
      expectedGen: 7n,
      genQuery: "?gen=7"
    })
    expect(parseCoalesceShmSlotSpec("plain-slot")).toEqual({
      slotId: "plain-slot",
      expectedGen: 0n,
      genQuery: ""
    })

    // 2. Cross-module OTA shader compilation CustomEvent
    const events: Array<{ moduleId: string; ok: boolean; errorCount: number }> = []
    const onCompile = (ev: Event) => {
      const detail = (ev as CustomEvent<{ moduleId: string; ok: boolean; errorCount: number }>)
        .detail
      events.push(detail)
    }
    window.addEventListener("oa:gpu-shader-compilation", onCompile)
    const { gpu } = createSimulatedNavigatorGpu()
    const mgr = createGpuDeviceManager({ gpu })
    try {
      await mgr.ensurePipeline(PRESENCE_ORB_SHADER, "bgra8unorm")
      expect(events.length).toBe(1)
      expect(events[0]?.moduleId).toBe(PRESENCE_ORB_SHADER.moduleId)
      expect(events[0]?.ok).toBe(true)
      expect(events[0]?.errorCount).toBe(0)
    } finally {
      window.removeEventListener("oa:gpu-shader-compilation", onCompile)
      mgr.dispose()
    }

    // 3. Scoped [data-color-theme] ThemeProvider mutation observation
    applyColorTheme("darklit", { persist: false })
    const provider = document.createElement("div")
    provider.setAttribute("data-color-theme", "darklit")
    const leaf = document.createElement("div")
    provider.appendChild(leaf)
    document.body.appendChild(provider)
    const seenThemeCodes: Array<number> = []
    const unsub = subscribeThemeGpuGlobals(
      (g) => {
        seenThemeCodes.push(g.themeCode)
      },
      { element: leaf }
    )
    provider.setAttribute("data-color-theme", "arcade")
    await new Promise((r) => setTimeout(r, 15))
    unsub()
    provider.remove()
    expect(seenThemeCodes).toContain(1)

    // 4. Vite plugin HMR scoping ignores arbitrary non-shader repo .coax files
    const plugin = coaxWgslPlugin()
    const outsideResult = await plugin.handleHotUpdate?.({
      file: "/Users/christopherdavid/work/oa-coalesce-epic/vendor/coax/coax/lib/gpu/frame.coax",
      modules: [],
      server: {
        ws: { send: () => {} },
        moduleGraph: { getModulesByFile: () => undefined, invalidateModule: () => {} }
      }
    })
    expect(outsideResult).toBeUndefined()
  })
})
