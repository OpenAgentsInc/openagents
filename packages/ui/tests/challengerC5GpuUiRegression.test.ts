// @vitest-environment happy-dom
/**
 * Gate 2 Challenger C5 Regression Suite (`#15053` & `#15056`).
 *
 * Covers reproducible adversarial boundary, concurrency, and 50k-scale bugs in:
 * 1. `GpuDeviceService` + `GpuSurfaceController`: `GPUDevice.lost` firing mid-pipeline
 *    creation (`ensurePipeline` / `createRenderPipelineAsync`) either strands the surface
 *    in `"fallback"` or binds/submits render passes to the dead `GPUDevice` with a forged
 *    post-loss epoch instead of acquiring a replacement `GPUDevice`.
 * 2. `GpuCanvas` + `GpuSurfaceController` (`PresenceOrb` / `VoiceWaveformCanvas`):
 *    reactive `redraw` policy updates (`"animated"` <-> `"on-change"`) are ignored after
 *    initial mount, and mounting `> 256` simultaneous `<GpuCanvas>` surfaces in one commit
 *    evicts early payloads from `livePayloadSlots` before `AttachGpuCanvas` runs.
 * 3. `GpuGraphLayer` (`createGpuGraphSurfaceController`): unmounting (`dispose()`) while
 *    `renderFrame()` awaits `manager.ensurePipeline(...)` falls through to Canvas2D
 *    rendering, incrementing `frameCount` and mutating `hostEl` attributes after unmount.
 * 4. `GpuGraphLayer`, `SplineGraph`, and `DataflowGraph` (`20,000`–`50,001`-node boundaries):
 *    - `packGraphInstances` clamps `nodes` to `50,000` (`GPU_GRAPH_MAX_NODES`) but leaves
 *      `boxes` and `edges` uncapped so `> 50,000`-unit graphs with feedback arcs exceed
 *      `maxInstances` (`200,016`) and fail `admitGraphUpload` (`admitted === false`).
 *    - `splineGraphKey` subtracts `length / 100000` against `score = 0.25`, freezing all
 *      arrow-key navigation at `"root"` on `50,000`-node radial layouts (`radius > 75,000 px`),
 *      and `computeSplineGraphLayout` recurses unboundedly (`RangeError` on `20,000`-node chains).
 *    - `dataflowGraphList` runs an `O(V * E)` nested loop on every `DataflowGraph` render
 *      (`~700+ ms` at `10,000` units, `~18 s` at `50,000` units).
 */
import { Effect, Fiber, Layer, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { BrowserHost, Html } from "effect/ui/html"
import { describe, expect, it } from "vitest"
import {
  computeDataflowGraphLayout,
  DATAFLOW_GRAPH_SCHEMA_VERSION,
  dataflowGraphList
} from "../src/DataflowGraph.ts"
import { GpuCanvas } from "../src/GpuCanvas.ts"
import {
  createGpuDeviceManager,
  createSimulatedNavigatorGpu,
  resetWindowGpuDeviceManagerForTests,
  type WebGpuAdapter,
  type WebGpuDevice,
  type WebGpuDeviceLostInfo,
  type WebGpuNavigatorGpu
} from "../src/gpu/GpuDeviceService.ts"
import {
  createGpuGraphSurfaceController,
  GPU_GRAPH_MAX_NODES,
  packGraphInstances
} from "../src/gpu/GpuGraphLayer.ts"
import { createGpuSurfaceController } from "../src/gpu/GpuSurfaceController.ts"
import { packPresenceOrbUniforms, PRESENCE_ORB_SHADER } from "../src/gpu/OrbShader.ts"
import { PresenceOrb } from "../src/PresenceOrb.ts"
import {
  computeSplineGraphLayout,
  SPLINE_GRAPH_INITIAL_STATE,
  splineGraphKey
} from "../src/SplineGraph.ts"
import { VoiceWaveformCanvas } from "../src/VoiceWaveformCanvas.ts"

const delay = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms)
  })

describe("Challenger C5 GPU UI lifecycle, device.lost & 50k graph regressions (#15053, #15056)", () => {
  it("re-acquires a live GPUDevice when GPUDevice.lost fires mid-pipeline creation instead of stranding in fallback or binding the dead device", async () => {
    let deviceSeq = 0
    const devices: Array<{
      readonly id: number
      renderPasses: number
      readonly triggerLost: (message: string) => void
      readonly resolveCompile: () => void
      readonly rejectCompile: (err: Error) => void
    }> = []

    const gpu: WebGpuNavigatorGpu = {
      getPreferredCanvasFormat: () => "bgra8unorm",
      requestAdapter: async (): Promise<WebGpuAdapter> => ({
        requestDevice: async (): Promise<WebGpuDevice> => {
          const id = ++deviceSeq
          let lostResolve: ((info: WebGpuDeviceLostInfo) => void) | null = null
          let compileResolve: (() => void) | null = null
          let compileReject: ((err: Error) => void) | null = null
          const lost = new Promise<WebGpuDeviceLostInfo>((res) => {
            lostResolve = res
          })
          const rec = {
            id,
            renderPasses: 0,
            triggerLost: (message: string) => {
              lostResolve?.({ reason: "unknown", message })
              lostResolve = null
            },
            resolveCompile: () => {
              compileResolve?.()
            },
            rejectCompile: (err: Error) => {
              compileReject?.(err)
            }
          }
          devices.push(rec)

          return {
            limits: { maxTextureDimension2D: 8192 },
            lost,
            destroy: () => {},
            createShaderModule: () => ({
              getCompilationInfo: async () => ({ messages: [] })
            }),
            createBindGroupLayout: () => ({}),
            createPipelineLayout: () => ({}),
            createRenderPipeline: () => ({ getBindGroupLayout: () => ({}) }),
            createRenderPipelineAsync: () =>
              new Promise((res, rej) => {
                compileResolve = () => res({ getBindGroupLayout: () => ({}) })
                compileReject = rej
              }),
            createBuffer: (d) => ({ size: d.size, destroy: () => {} }),
            createBindGroup: () => ({}),
            createCommandEncoder: () => ({
              beginRenderPass: () => {
                rec.renderPasses += 1
                return {
                  setViewport: () => {},
                  setScissorRect: () => {},
                  setPipeline: () => {},
                  setBindGroup: () => {},
                  draw: () => {},
                  end: () => {}
                }
              },
              finish: () => ({})
            }),
            queue: {
              writeBuffer: () => {},
              submit: () => {}
            }
          }
        }
      })
    }

    // Subcase A: Lost device rejects in-flight createRenderPipelineAsync -> must recover on Device 2
    const mgr = createGpuDeviceManager({ gpu })
    const canvas = document.createElement("canvas")
    const rafs = new Map<number, (ts: number) => void>()
    let rafSeq = 1
    const ctrl = createGpuSurfaceController({
      canvas,
      mode: "webgpu",
      redraw: "animated",
      reducedMotion: false,
      shader: PRESENCE_ORB_SHADER,
      deviceManager: mgr,
      canvasContextFactory: () => ({
        configure: () => {},
        unconfigure: () => {},
        getCurrentTexture: () => ({ createView: () => ({}) })
      }),
      requestFrame: (cb) => {
        const h = rafSeq++
        rafs.set(h, cb)
        return h
      },
      cancelFrame: (h) => {
        rafs.delete(h)
      }
    })

    await delay(10)
    const dev1 = devices[devices.length - 1]
    if (!dev1) throw new Error("Expected initial GPUDevice")
    dev1.triggerLost("GPU reset while createRenderPipelineAsync in flight")
    await delay(5)
    dev1.rejectCompile(new Error("GPUDevice lost during pipeline compilation"))
    await delay(10)
    const dev2 = devices[devices.length - 1]
    if (dev2 && dev2.id !== dev1.id) {
      dev2.resolveCompile()
      await delay(10)
    }

    try {
      expect(devices.length).toBe(2)
      expect(ctrl.status).toBe("ready")
    } finally {
      ctrl.dispose()
      mgr.dispose()
    }
  })

  it("never binds or submits render passes to a lost GPUDevice when a stale createRenderPipelineAsync resolves after device.lost", async () => {
    let deviceSeq = 0
    const devices: Array<{
      readonly id: number
      renderPasses: number
      readonly triggerLost: (message: string) => void
      readonly resolveCompile: () => void
    }> = []

    const gpu: WebGpuNavigatorGpu = {
      getPreferredCanvasFormat: () => "bgra8unorm",
      requestAdapter: async (): Promise<WebGpuAdapter> => ({
        requestDevice: async (): Promise<WebGpuDevice> => {
          const id = ++deviceSeq
          let lostResolve: ((info: WebGpuDeviceLostInfo) => void) | null = null
          let compileResolve: (() => void) | null = null
          const lost = new Promise<WebGpuDeviceLostInfo>((res) => {
            lostResolve = res
          })
          const rec = {
            id,
            renderPasses: 0,
            triggerLost: (message: string) => {
              lostResolve?.({ reason: "unknown", message })
              lostResolve = null
            },
            resolveCompile: () => {
              compileResolve?.()
            }
          }
          devices.push(rec)

          return {
            limits: { maxTextureDimension2D: 8192 },
            lost,
            destroy: () => {},
            createShaderModule: () => ({
              getCompilationInfo: async () => ({ messages: [] })
            }),
            createBindGroupLayout: () => ({}),
            createPipelineLayout: () => ({}),
            createRenderPipeline: () => ({ getBindGroupLayout: () => ({}) }),
            createRenderPipelineAsync: () =>
              new Promise((res) => {
                compileResolve = () => res({ getBindGroupLayout: () => ({}) })
              }),
            createBuffer: (d) => ({ size: d.size, destroy: () => {} }),
            createBindGroup: () => ({}),
            createCommandEncoder: () => ({
              beginRenderPass: () => {
                rec.renderPasses += 1
                return {
                  setViewport: () => {},
                  setScissorRect: () => {},
                  setPipeline: () => {},
                  setBindGroup: () => {},
                  draw: () => {},
                  end: () => {}
                }
              },
              finish: () => ({})
            }),
            queue: {
              writeBuffer: () => {},
              submit: () => {}
            }
          }
        }
      })
    }

    const mgr = createGpuDeviceManager({ gpu })
    const canvas = document.createElement("canvas")
    const rafs = new Map<number, (ts: number) => void>()
    let rafSeq = 1
    const ctrl = createGpuSurfaceController({
      canvas,
      mode: "webgpu",
      redraw: "animated",
      reducedMotion: false,
      shader: PRESENCE_ORB_SHADER,
      deviceManager: mgr,
      canvasContextFactory: () => ({
        configure: () => {},
        unconfigure: () => {},
        getCurrentTexture: () => ({ createView: () => ({}) })
      }),
      requestFrame: (cb) => {
        const h = rafSeq++
        rafs.set(h, cb)
        return h
      },
      cancelFrame: (h) => {
        rafs.delete(h)
      }
    })

    await delay(10)
    const dev1 = devices[devices.length - 1]
    if (!dev1) throw new Error("Expected initial GPUDevice")
    dev1.triggerLost("GPU reset before stale pipeline resolves")
    await delay(5)
    dev1.resolveCompile()
    await delay(10)
    const latest = devices[devices.length - 1]
    if (latest && latest.id !== dev1.id) {
      latest.resolveCompile()
      await delay(10)
    }
    for (const cb of [...rafs.values()]) cb(32)

    try {
      expect(devices.length).toBe(2)
      expect(dev1.renderPasses).toBe(0)
    } finally {
      ctrl.dispose()
      mgr.dispose()
    }
  })

  it("propagates reactive redraw policy updates ('animated' <-> 'on-change') across PresenceOrb and VoiceWaveformCanvas state transitions", async () => {
    resetWindowGpuDeviceManagerForTests()
    const { gpu } = createSimulatedNavigatorGpu()
    Object.defineProperty(window.navigator, "gpu", { value: gpu, configurable: true })

    const rafMap = new Map<number, FrameRequestCallback>()
    let rafSeq = 1
    const origRaf = window.requestAnimationFrame
    const origCaf = window.cancelAnimationFrame
    const reqRaf = (cb: FrameRequestCallback) => {
      const id = rafSeq++
      rafMap.set(id, cb)
      return id
    }
    const canRaf = (id: number) => {
      rafMap.delete(id)
    }
    window.requestAnimationFrame = reqRaf
    window.cancelAnimationFrame = canRaf
    globalThis.requestAnimationFrame = reqRaf
    globalThis.cancelAnimationFrame = canRaf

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

    const AppModel = Schema.Struct({
      orbState: Schema.Literals(["listening", "muted"]),
      waveState: Schema.Literals(["idle", "speaking"])
    })
    const AppMsg = UiSchema.TaggedEnum({ Toggle: {} })
    const App = Html.component({
      name: "ChallengerC5RedrawApp",
      model: AppModel,
      message: AppMsg,
      restore: false
    }).make({
      init: () => ({ orbState: "listening" as const, waveState: "idle" as const }),
      update: {
        Toggle: ($) =>
          $.evolve({
            orbState: $.model.orbState === "listening" ? "muted" : "listening",
            waveState: $.model.waveState === "idle" ? "speaking" : "idle"
          })
      },
      view: (h, model) =>
        h.div.children(
          h.button
            .attrs({ "data-testid": "c5-toggle-redraw", type: "button" })
            .on("click", AppMsg.Toggle())
            .children("Toggle"),
          PresenceOrb(h, { state: model.orbState, level: 0.8, gpu: true, testId: "c5-orb" }),
          VoiceWaveformCanvas(h, { state: model.waveState, level: 0.8, gpu: true, testId: "c5-wave" })
        )
    })

    const fiber = Effect.runFork(Layer.launch(BrowserHost.mount(App, {}, host, { head: false })))
    try {
      await delay(25)
      for (let t = 1; t <= 3; t += 1) {
        const batch = [...rafMap.values()]
        rafMap.clear()
        for (const fn of batch) fn(t * 16)
      }

      // Transition PresenceOrb -> "muted" ("on-change") and VoiceWaveformCanvas -> "speaking" ("animated")
      host.querySelector<HTMLButtonElement>('[data-testid="c5-toggle-redraw"]')?.click()
      await delay(15)

      const orbGpu = host.querySelector('[data-testid="c5-orb"] .oa-gpu-canvas')
      const waveGpu = host.querySelector('[data-testid="c5-wave"] .oa-gpu-canvas')

      // Flush 1 dirty transition frame
      {
        const batch = [...rafMap.values()]
        rafMap.clear()
        for (const fn of batch) fn(64)
      }
      const orbFramesAtMute = Number(orbGpu?.getAttribute("data-gpu-frames") ?? "0")
      const waveFramesAtSpeak = Number(waveGpu?.getAttribute("data-gpu-frames") ?? "0")

      // Advance 4 idle/animation ticks
      for (let t = 5; t <= 8; t += 1) {
        const batch = [...rafMap.values()]
        rafMap.clear()
        for (const fn of batch) fn(t * 16)
      }
      const orbFramesAfterIdle = Number(orbGpu?.getAttribute("data-gpu-frames") ?? "0")
      const waveFramesAfterAnim = Number(waveGpu?.getAttribute("data-gpu-frames") ?? "0")

      expect(orbGpu?.getAttribute("data-gpu-redraw")).toBe("on-change")
      expect(orbFramesAfterIdle - orbFramesAtMute).toBe(0)

      expect(waveGpu?.getAttribute("data-gpu-redraw")).toBe("animated")
      expect(waveFramesAfterAnim - waveFramesAtSpeak).toBeGreaterThan(0)
    } finally {
      await Effect.runPromise(Fiber.interrupt(fiber))
      host.remove()
      Reflect.set(HTMLCanvasElement.prototype, "getContext", origGetCtx)
      window.requestAnimationFrame = origRaf
      window.cancelAnimationFrame = origCaf
      globalThis.requestAnimationFrame = origRaf
      globalThis.cancelAnimationFrame = origCaf
      resetWindowGpuDeviceManagerForTests()
    }
  })

  it("mounts 300 simultaneous <GpuCanvas> surfaces on 1 shared GPUDevice without evicting early shader payloads or leaking RAFs on unmount", async () => {
    resetWindowGpuDeviceManagerForTests()
    const { gpu, telemetry } = createSimulatedNavigatorGpu()
    Object.defineProperty(window.navigator, "gpu", { value: gpu, configurable: true })

    const rafMap = new Map<number, FrameRequestCallback>()
    let rafSeq = 1
    const origRaf = window.requestAnimationFrame
    const origCaf = window.cancelAnimationFrame
    window.requestAnimationFrame = (cb) => {
      const id = rafSeq++
      rafMap.set(id, cb)
      return id
    }
    window.cancelAnimationFrame = (id) => {
      rafMap.delete(id)
    }
    globalThis.requestAnimationFrame = window.requestAnimationFrame
    globalThis.cancelAnimationFrame = window.cancelAnimationFrame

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

    const StormModel = Schema.Struct({ mounted: Schema.Boolean })
    const StormMsg = UiSchema.TaggedEnum({ Unmount: {} })
    const StormApp = Html.component({
      name: "ChallengerC5Storm300App",
      model: StormModel,
      message: StormMsg,
      restore: false
    }).make({
      init: () => ({ mounted: true }),
      update: { Unmount: ($) => $.evolve({ mounted: false }) },
      view: (h, model) =>
        h.div.children(
          h.button
            .attrs({ "data-testid": "c5-unmount-300", type: "button" })
            .on("click", StormMsg.Unmount())
            .children("Unmount"),
          model.mounted
            ? h.div.children(
                ...Array.from({ length: 300 }, (_, i) =>
                  GpuCanvas(h, {
                    key: `c300-${i}`,
                    decorative: true,
                    mode: "webgpu",
                    redraw: "animated",
                    shader: PRESENCE_ORB_SHADER,
                    uniforms: { state: "speaking", level: 0.5, dimmed: false, sizePx: 160 },
                    packUniforms: packPresenceOrbUniforms,
                    testId: `c300-${i}`,
                    fallback: h.span()
                  })
                )
              )
            : null
        )
    })

    const fiber = Effect.runFork(Layer.launch(BrowserHost.mount(StormApp, {}, host, { head: false })))
    try {
      await delay(40)
      expect(telemetry.requestDeviceCalls).toBe(1)
      expect(host.querySelector('[data-testid="c300-0"]')?.getAttribute("data-gpu-epoch")).toBe("1")
      expect(host.querySelector('[data-testid="c300-299"]')?.getAttribute("data-gpu-epoch")).toBe("1")

      host.querySelector<HTMLButtonElement>('[data-testid="c5-unmount-300"]')?.click()
      await delay(20)
      expect(rafMap.size).toBe(0)
    } finally {
      await Effect.runPromise(Fiber.interrupt(fiber))
      host.remove()
      Reflect.set(HTMLCanvasElement.prototype, "getContext", origGetCtx)
      window.requestAnimationFrame = origRaf
      window.cancelAnimationFrame = origCaf
      globalThis.requestAnimationFrame = origRaf
      globalThis.cancelAnimationFrame = origCaf
      resetWindowGpuDeviceManagerForTests()
    }
  })

  it("does not draw or mutate host DOM attributes when GpuGraphLayer unmounts during an in-flight pipeline acquisition", async () => {
    const wrap = document.createElement("div")
    wrap.className = "oa-spline-graph-canvas"
    const hostEl = document.createElement("div")
    const canvas = document.createElement("canvas")
    hostEl.appendChild(canvas)
    wrap.appendChild(hostEl)
    document.body.appendChild(wrap)

    let getContext2dAfterDispose = 0
    let disposed = false
    Reflect.set(canvas, "getContext", (kind: string) => {
      if (kind === "2d" && disposed) {
        getContext2dAfterDispose += 1
      }
      return null
    })

    let resolveAdapter: ((adapter: WebGpuAdapter | null) => void) | null = null
    const slowGpu: WebGpuNavigatorGpu = {
      requestAdapter: () =>
        new Promise((res) => {
          resolveAdapter = res
        })
    }
    const mgr = createGpuDeviceManager({ gpu: slowGpu })
    const rafs: Array<(ts: number) => void> = []
    const ctrl = createGpuGraphSurfaceController({
      hostEl,
      canvas,
      packed: packGraphInstances([{ id: "n1", x: 10, y: 10 }]),
      selectionActive: false,
      deviceManager: mgr,
      requestFrame: (cb) => {
        rafs.push(cb)
        return rafs.length
      },
      cancelFrame: () => {}
    })

    try {
      rafs.shift()?.(16)
      await delay(5)

      disposed = true
      ctrl.dispose()
      hostEl.removeAttribute("data-gpu-active")
      const framesAtDispose = ctrl.getTelemetry().frameCount

      const { gpu: simGpu } = createSimulatedNavigatorGpu()
      resolveAdapter?.(await simGpu.requestAdapter())
      await delay(15)

      expect(getContext2dAfterDispose).toBe(0)
      expect(ctrl.getTelemetry().frameCount).toBe(framesAtDispose)
      expect(hostEl.getAttribute("data-gpu-active")).toBeNull()
    } finally {
      mgr.dispose()
      wrap.remove()
    }
  })

  it("clamps >50,000-unit GpuGraphLayer uploads (boxes + feedback edges) within admitGraphUpload capacity", () => {
    const overCount = GPU_GRAPH_MAX_NODES + 20
    const packedOver = packGraphInstances({
      nodes: Array.from({ length: overCount }, (_, i) => ({
        id: `n-${i}`,
        x: (i % 250) * 16,
        y: Math.floor(i / 250) * 16,
        radius: 5
      })),
      boxes: Array.from({ length: overCount }, (_, i) => ({
        id: `b-${i}`,
        x: (i % 250) * 16,
        y: Math.floor(i / 250) * 16,
        width: 40,
        height: 24
      })),
      edges: Array.from({ length: overCount }, (_, i) => ({
        id: `e-${i}`,
        d: "M 100 100 C 126 100, 126 66, 50 66 C -26 66, -26 100, 0 100"
      }))
    })
    expect(packedOver.nodeCount).toBe(GPU_GRAPH_MAX_NODES)
    expect(packedOver.admitted).toBe(true)
  })

  it("preserves SplineGraph keyboard arrow traversal at 50,000 nodes when ring radius exceeds 75,000 px", () => {
    const sgNodes50k = Array.from({ length: GPU_GRAPH_MAX_NODES }, (_, i) =>
      i === 0
        ? { id: "root", label: "Hub", ring: "current" as const }
        : i <= 20
          ? { id: `h-${i}`, label: `Plane ${i}`, ring: "ok" as const }
          : { id: `n-${i}`, label: `Node ${i}`, ring: "idle" as const, quiet: true }
    )
    const sgEdges50k = sgNodes50k.slice(1).map((n, idx) =>
      idx < 20 ? { from: "root", to: n.id } : { from: `h-${(idx % 20) + 1}`, to: n.id }
    )
    const sgLayout50k = computeSplineGraphLayout({ nodes: sgNodes50k, edges: sgEdges50k })
    const atRoot = splineGraphKey(sgLayout50k, SPLINE_GRAPH_INITIAL_STATE, "Home")
    const movedRight = splineGraphKey(sgLayout50k, atRoot, "ArrowRight")
    expect(movedRight.focusedId).not.toBe("root")
    expect(movedRight.focusedId).not.toBeNull()
  })

  it("computes SplineGraph radial and tree layouts on deep 20,000-node chains without call-stack overflow", () => {
    const chainNodes = Array.from({ length: 20_000 }, (_, i) => ({ id: `c-${i}`, label: `N ${i}` }))
    const chainEdges = Array.from({ length: 19_999 }, (_, i) => ({
      from: `c-${i}`,
      to: `c-${i + 1}`
    }))
    expect(() =>
      computeSplineGraphLayout({ nodes: chainNodes, edges: chainEdges, layout: "radial" })
    ).not.toThrow()
    expect(() =>
      computeSplineGraphLayout({ nodes: chainNodes, edges: chainEdges, layout: "tree" })
    ).not.toThrow()
  })

  it("constructs DataflowGraph accessible list in O(V + E) (< 100 ms at 10,000 units)", () => {
    const n10k = 10_000
    const dfLayout10k = computeDataflowGraphLayout({
      schemaVersion: DATAFLOW_GRAPH_SCHEMA_VERSION,
      id: "df-10k",
      title: "Dataflow 10k",
      units: Array.from({ length: n10k }, (_, i) => ({
        id: `u-${i}`,
        label: `Unit ${i}`,
        kind: i % 8 === 0 ? ("source" as const) : ("process" as const),
        column: i % 8
      })),
      links: Array.from({ length: n10k - 1 }, (_, i) => ({
        id: `l-${i}`,
        from: { unitId: `u-${i}`, pinId: "out" },
        to: { unitId: `u-${i + 1}`, pinId: "in" }
      }))
    })
    const t0 = performance.now()
    const items = dataflowGraphList(dfLayout10k)
    const elapsedMs = performance.now() - t0
    expect(items.length).toBe(n10k)
    expect(elapsedMs).toBeLessThan(100)
  })
})
