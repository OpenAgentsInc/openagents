/**
 * Tear Browser Component Model Test (`@anomaly/tear-browser`, `*.tear.tsx`)
 * for `GpuGraphLayer` & `250+`-node `SplineGraph` (`#15056`, `SPEC.md` §2.5.2 & §3.2).
 *
 * Verifies:
 * - Automatic `GpuGraphLayer` instancing activation above `200` nodes (`250` nodes).
 * - Multi-theme synchronization (`darklit` <-> `arcade` <-> `psionic`).
 * - DPR-exact physical viewport snapping (`widthPhysical` / `heightPhysical`).
 * - Keyboard navigation (`ArrowRight`, `Enter`, `Escape`) + 15% neighborhood focus dimming
 *   + live `aria-activedescendant` DOM target retention.
 * - Offscreen / `visibilitychange` `0`-watt pause within `<= 1` frame.
 * - Automatic `GPUDevice.lost` recovery re-uploading the instanced storage buffer.
 */
import { Effect, Layer, Schema } from "effect"
import { BrowserHost, Html } from "effect/ui/html"
import { choice, expect, test, type Choice } from "@anomaly/tear/mbt"
import { browser, type MountContext } from "@anomaly/tear-browser"
import {
  DATAFLOW_GRAPH_INITIAL_STATE,
  DATAFLOW_GRAPH_SCHEMA_VERSION,
  DataflowGraph,
  type DataflowGraphSpec
} from "../src/DataflowGraph.ts"
import {
  createSimulatedNavigatorGpu,
  getWindowGpuDeviceManager,
  GpuDeviceLive,
  resetWindowGpuDeviceManagerForTests,
  type WebGpuCanvasContext
} from "../src/gpu/GpuDeviceService.ts"
import { getMountedGpuGraphController } from "../src/gpu/GpuGraphLayer.ts"
import {
  SPLINE_GRAPH_INITIAL_STATE,
  SplineGraph,
  SplineGraphInspector,
  splineGraphInspectorRing,
  type SplineGraphEdge,
  type SplineGraphNode,
  SplineGraphState
} from "../src/SplineGraph.ts"
import { applyColorTheme } from "../src/Theme.ts"
import { ThemeSwitcher } from "../src/ThemeSwitcher.ts"

const build250Graph = () => {
  const nodes: Array<SplineGraphNode> = [{ id: "hub", label: "Swarm", ring: "current" }]
  const edges: Array<SplineGraphEdge> = []
  for (let h = 0; h < 12; h += 1) {
    const hid = `plane-${h + 1}`
    nodes.push({
      id: hid,
      label: `Plane ${h + 1}`,
      ring: h % 2 === 0 ? "ok" : "working"
    })
    edges.push({ from: "hub", to: hid })
  }
  let idx = 0
  while (nodes.length < 250) {
    const parent = `plane-${(idx % 12) + 1}`
    const nid = `worker-${idx + 1}`
    nodes.push({ id: nid, label: `Node ${idx + 1}`, ring: "idle", quiet: true })
    edges.push({ from: parent, to: nid })
    idx += 1
  }
  return { nodes, edges }
}

const FIXTURE_250 = build250Graph()

const build250Dataflow = (): DataflowGraphSpec => ({
  schemaVersion: DATAFLOW_GRAPH_SCHEMA_VERSION,
  id: "tear-df-250",
  title: "Mesh",
  units: Array.from({ length: 250 }, (_, i) => ({
    id: `u-${i}`,
    label: `Unit ${i}`,
    kind: i % 8 === 0 ? ("source" as const) : ("process" as const),
    ring: i % 4 === 0 ? ("working" as const) : ("ok" as const),
    column: i % 8
  })),
  links: Array.from({ length: 249 }, (_, i) => ({
    id: `l-${i}`,
    from: { unitId: `u-${i}`, pinId: "out" },
    to: { unitId: `u-${i + 1}`, pinId: "in" },
    flowRate: i % 3 === 0 ? 64 : 0
  }))
})

const FIXTURE_DF_250 = build250Dataflow()

const GraphTearModel = Schema.Struct({
  colorTheme: Schema.Literals(["darklit", "arcade", "psionic"]),
  graphState: SplineGraphState
})

const GraphTearMsg = Schema.Union([
  Schema.TaggedStruct("SetTheme", {
    theme: Schema.Literals(["darklit", "arcade", "psionic"])
  }),
  Schema.TaggedStruct("SetGraphState", {
    state: SplineGraphState
  })
])

interface GraphTearHarnessApi {
  readonly setOffscreen: (offscreen: boolean) => void
  readonly setDocHidden: (hidden: boolean) => void
  readonly resizeViewport: (cssW: number, cssH: number, dpr: number) => void
  readonly triggerDeviceLost: () => Promise<void>
  readonly flushFrames: (count: number) => void
  readonly readProbe: () => {
    readonly paused: boolean
    readonly offscreenRequested: boolean
    readonly docHiddenRequested: boolean
    readonly framesWhilePaused: number
    readonly physicalWidth: number
    readonly physicalHeight: number
    readonly dpr: number
    readonly instanceCount: number
    readonly deviceLostRecoveries: number
    readonly requestDeviceCalls: number
  }
}

declare global {
  interface Window {
    __oaGpuGraphTearHarness?: GraphTearHarnessApi
  }
}

export function mount(root: HTMLElement, ctx: MountContext): void {
  // Harness-only planted bug (never in shipped code):
  // skips pausing the graph render loop when scrolled offscreen.
  const plantedOffscreenLeakBug = ctx.bug === "m7-gpu-graph-leak-offscreen-frames"
  applyColorTheme("darklit", { persist: false })
  resetWindowGpuDeviceManagerForTests()

  const { gpu, telemetry } = createSimulatedNavigatorGpu()
  Object.defineProperty(window.navigator, "gpu", {
    value: gpu,
    configurable: true
  })

  const fakeGpuCtx: WebGpuCanvasContext = {
    configure: () => {},
    unconfigure: () => {},
    getCurrentTexture: () => ({ createView: () => ({}) })
  }
  const origGetContext = HTMLCanvasElement.prototype.getContext
  Reflect.set(HTMLCanvasElement.prototype, "getContext", function (
    this: HTMLCanvasElement,
    kind: string,
    ...rest: Array<unknown>
  ) {
    if (kind === "webgpu") return fakeGpuCtx
    return origGetContext.apply(this, [kind, ...rest] as never)
  })

  const rafMap = new Map<number, FrameRequestCallback>()
  let rafSeq = 1
  let simNow = 16
  window.requestAnimationFrame = (cb) => {
    const h = rafSeq++
    rafMap.set(h, cb)
    return h
  }
  window.cancelAnimationFrame = (h) => {
    rafMap.delete(h)
  }

  let offscreenRequested = false
  let docHiddenRequested = false
  let framesAtPause = 0

  const resolveGraphControllers = () => {
    const sgCtrl = getMountedGpuGraphController(
      document.querySelector('[data-testid="tear-graph-gpu-layer"]')
    )
    const dfCtrl = getMountedGpuGraphController(
      document.querySelector('[data-testid="tear-df-gpu-layer"]')
    )
    const all = [sgCtrl, dfCtrl].filter((c): c is NonNullable<typeof c> => c !== undefined)
    return { primary: sgCtrl ?? dfCtrl, all }
  }

  const tickSync = (count: number): void => {
    for (let i = 0; i < count; i += 1) {
      simNow += 16
      const batch = [...rafMap.values()]
      rafMap.clear()
      for (const cb of batch) cb(simNow)
    }
  }

  window.__oaGpuGraphTearHarness = {
    setOffscreen: (offscreen) => {
      offscreenRequested = offscreen
      const { primary, all } = resolveGraphControllers()
      for (const c of all) {
        if (!plantedOffscreenLeakBug) {
          c.setOffscreen(offscreen)
        } else if (!offscreen) {
          c.setOffscreen(false)
        }
      }
      if (primary && (offscreen || docHiddenRequested)) {
        framesAtPause = primary.getTelemetry().frameCount
      }
    },
    setDocHidden: (hidden) => {
      docHiddenRequested = hidden
      const { primary, all } = resolveGraphControllers()
      for (const c of all) c.setDocHidden(hidden)
      if (primary && (hidden || offscreenRequested)) {
        framesAtPause = primary.getTelemetry().frameCount
      }
    },
    resizeViewport: (cssW, cssH, dpr) => {
      const { primary } = resolveGraphControllers()
      primary?.setViewportSize(cssW, cssH, dpr)
    },
    triggerDeviceLost: async () => {
      getWindowGpuDeviceManager().simulateDeviceLostForTesting(
        "Tear simulated GPUDevice.lost on GpuGraphLayer"
      )
      await Promise.resolve()
      await Promise.resolve()
      tickSync(2)
    },
    flushFrames: (count) => {
      tickSync(count)
    },
    readProbe: () => {
      const { primary } = resolveGraphControllers()
      const t = primary?.getTelemetry()
      const shouldBePaused = offscreenRequested || docHiddenRequested
      const framesWhilePaused =
        t && shouldBePaused ? Math.max(0, t.frameCount - framesAtPause) : 0
      return {
        paused: t?.paused ?? false,
        offscreenRequested,
        docHiddenRequested,
        framesWhilePaused,
        physicalWidth: t?.physicalWidth ?? 1,
        physicalHeight: t?.physicalHeight ?? 1,
        dpr: t?.dpr ?? 1,
        instanceCount: t?.instanceCount ?? 0,
        deviceLostRecoveries: t?.deviceLostRecoveries ?? 0,
        requestDeviceCalls: telemetry.requestDeviceCalls
      }
    }
  }

  const Demo = Html.component({
    name: "TearGpuGraphLayerDemo",
    model: GraphTearModel,
    message: GraphTearMsg,
    restore: false
  }).make({
    init: () => ({
      colorTheme: "darklit",
      graphState: SPLINE_GRAPH_INITIAL_STATE
    }),
    update: {
      SetTheme: ($, { theme }) => {
        applyColorTheme(theme, { persist: false })
        return $.evolve({ colorTheme: theme })
      },
      SetGraphState: ($, { state }) => $.evolve({ graphState: state })
    },
    view: (h, model) => {
      const selected = FIXTURE_250.nodes.find((n) => n.id === model.graphState.selectedId)
      return h.div
        .attrs({
          style: "background:var(--oa-void);color:var(--oa-ink-primary);padding:16px",
          "data-testid": "tear-graph-root",
          "data-model-theme": model.colorTheme
        })
        .children(
          ThemeSwitcher(h, {
            value: model.colorTheme,
            testId: "tear-graph-theme",
            onChange: (theme) => ({ _tag: "SetTheme", theme })
          }),
          h.div.attrs({ style: "width:640px;height:420px;margin-top:12px" }).children(
            SplineGraph(h, {
              label: "Swarm",
              nodes: FIXTURE_250.nodes,
              edges: FIXTURE_250.edges,
              rootId: "hub",
              state: model.graphState,
              onState: (next) => ({ _tag: "SetGraphState", state: next }),
              inspector:
                selected !== undefined
                  ? SplineGraphInspector(h, {
                      key: `insp-${selected.id}`,
                      card: {
                        name: selected.label,
                        ring: splineGraphInspectorRing(selected),
                        bullets: ["Online"]
                      },
                      testId: "tear-graph-inspect"
                    })
                  : undefined,
              halo: false,
              testId: "tear-graph"
            })
          ),
          h.div.attrs({ style: "width:640px;height:180px;margin-top:8px" }).children(
            DataflowGraph(h, {
              label: "Mesh",
              spec: FIXTURE_DF_250,
              state: DATAFLOW_GRAPH_INITIAL_STATE,
              onState: () => ({ _tag: "SetGraphState", state: model.graphState }),
              testId: "tear-df"
            })
          )
        )
    }
  })

  const uiContainer = document.createElement("div")
  root.appendChild(uiContainer)
  Layer.launch(
    BrowserHost.mount(Demo, {}, uiContainer, { head: false }).pipe(Layer.provide(GpuDeviceLive))
  ).pipe(Effect.runFork)
}

export type GraphTearAction =
  | { readonly op: "switchTheme"; readonly theme: "darklit" | "arcade" | "psionic" }
  | { readonly op: "pressKey"; readonly key: "Home" | "ArrowRight" | "Enter" | "Escape" }
  | { readonly op: "setOffscreen"; readonly offscreen: boolean }
  | { readonly op: "setDocHidden"; readonly hidden: boolean }
  | { readonly op: "resizeViewport"; readonly cssW: number; readonly cssH: number; readonly dpr: number }
  | { readonly op: "deviceLost" }

export interface GraphTearSnapshot {
  readonly modelTheme: string
  readonly docTheme: string
  readonly gpuLayerActive: boolean
  readonly activeDescendantExists: boolean
  readonly inspectorOpen: boolean
  readonly paused: boolean
  readonly offscreenRequested: boolean
  readonly docHiddenRequested: boolean
  readonly framesWhilePaused: boolean
  readonly physicalWidth: number
  readonly physicalHeight: number
  readonly instanceCount: number
  readonly deviceLostRecoveries: number
}

const uiHost = browser<void, GraphTearAction, GraphTearSnapshot>({
  viewport: { width: 960, height: 640 },
  act: async (page, action) => {
    await page.evaluate(async (act) => {
      const api = window.__oaGpuGraphTearHarness
      if (!api) return
      if (act.op === "switchTheme") {
        document
          .querySelector<HTMLButtonElement>(`[data-testid="tear-graph-theme-${act.theme}"]`)
          ?.click()
        api.flushFrames(1)
        return
      }
      if (act.op === "pressKey") {
        const canvas = document.querySelector<HTMLElement>('[data-testid="tear-graph-canvas"]')
        if (canvas) {
          canvas.focus()
          canvas.dispatchEvent(
            new KeyboardEvent("keydown", { key: act.key, bubbles: true, cancelable: true })
          )
        }
        await Promise.resolve()
        api.flushFrames(1)
        return
      }
      if (act.op === "setOffscreen") {
        api.setOffscreen(act.offscreen)
        await Promise.resolve()
        api.flushFrames(3)
        return
      }
      if (act.op === "setDocHidden") {
        api.setDocHidden(act.hidden)
        await Promise.resolve()
        api.flushFrames(3)
        return
      }
      if (act.op === "resizeViewport") {
        api.resizeViewport(act.cssW, act.cssH, act.dpr)
        api.flushFrames(1)
        return
      }
      if (act.op === "deviceLost") {
        await api.triggerDeviceLost()
      }
    }, action)
    return { ok: true }
  },
  observe: async (page) =>
    page.evaluate(() => {
      const root = document.querySelector<HTMLElement>('[data-testid="tear-graph-root"]')
      const graph = document.querySelector<HTMLElement>('[data-testid="tear-graph"]')
      const canvas = document.querySelector<HTMLElement>('[data-testid="tear-graph-canvas"]')
      const activeId = canvas?.getAttribute("aria-activedescendant") ?? ""
      const activeEl = activeId.length > 0 ? document.getElementById(activeId) : null
      const inspector = document.querySelector<HTMLElement>('[data-testid="tear-graph-inspector"]')
      const probe = window.__oaGpuGraphTearHarness?.readProbe()
      return {
        modelTheme: root?.getAttribute("data-model-theme") ?? "darklit",
        docTheme: document.documentElement.getAttribute("data-color-theme") ?? "darklit",
        gpuLayerActive: graph?.getAttribute("data-gpu-layer") === "active",
        activeDescendantExists: activeId.length === 0 || activeEl !== null,
        inspectorOpen: inspector !== null,
        paused: probe?.paused ?? false,
        offscreenRequested: probe?.offscreenRequested ?? false,
        docHiddenRequested: probe?.docHiddenRequested ?? false,
        framesWhilePaused: (probe?.framesWhilePaused ?? 0) > 0,
        physicalWidth: probe?.physicalWidth ?? 1,
        physicalHeight: probe?.physicalHeight ?? 1,
        instanceCount: probe?.instanceCount ?? 0,
        deviceLostRecoveries: probe?.deviceLostRecoveries ?? 0
      }
    })
})

export default test<
  { readonly ui: GraphTearAction },
  { expectedPhysW: number | null; expectedPhysH: number | null; expectedLosses: number },
  { ui: typeof uiHost }
>({
  id: "ui-gpu-graph-layer-lifecycle",
  description:
    "Browser model test of 250-node GpuGraphLayer instancing, keyboard ARIA parity, DPR snapping, 0-watt pause & device.lost recovery",
  bug: "m7-gpu-graph-leak-offscreen-frames",
  maxSteps: 12,
  hosts: { ui: uiHost },

  state: () => ({
    expectedPhysW: null,
    expectedPhysH: null,
    expectedLosses: 0
  }),

  choices(w): Choice<{ readonly ui: GraphTearAction }>[] {
    const snap = w.snapshots.ui
    const nextTheme: "darklit" | "arcade" | "psionic" =
      snap.modelTheme === "darklit"
        ? "arcade"
        : snap.modelTheme === "arcade"
          ? "psionic"
          : "darklit"
    return [
      choice({ ui: { op: "switchTheme", theme: nextTheme } }, 3),
      choice({ ui: { op: "pressKey", key: "Home" } }, 2),
      choice({ ui: { op: "pressKey", key: "ArrowRight" } }, 3),
      choice({ ui: { op: "pressKey", key: "Enter" } }, 3),
      choice({ ui: { op: "pressKey", key: "Escape" } }, 2),
      choice({ ui: { op: "setOffscreen", offscreen: !snap.offscreenRequested } }, 5),
      choice({ ui: { op: "setDocHidden", hidden: !snap.docHiddenRequested } }, 4),
      choice({ ui: { op: "resizeViewport", cssW: 480, cssH: 320, dpr: 2 } }, 3),
      choice({ ui: { op: "deviceLost" } }, 3)
    ]
  },

  act(w, action) {
    if (action.ui.op === "resizeViewport") {
      w.state.expectedPhysW = Math.round(action.ui.cssW * action.ui.dpr)
      w.state.expectedPhysH = Math.round(action.ui.cssH * action.ui.dpr)
    } else if (action.ui.op === "deviceLost") {
      w.state.expectedLosses += 1
    }
    w.hosts.ui.send(action.ui)
  },

  check(w) {
    const snap = w.snapshots.ui
    expect(snap.gpuLayerActive, "250-node-graph-activates-gpu-layer").toEqual(true)
    expect(snap.docTheme, "document-theme-matches-model").toEqual(snap.modelTheme)
    expect(snap.activeDescendantExists, "focused-node-mounted-in-dom-for-aria").toEqual(true)
    expect(snap.instanceCount, "packs-250-nodes-plus-249-edges").toEqual(499)

    const shouldPause = snap.offscreenRequested || snap.docHiddenRequested
    expect(snap.paused, "pauses-when-offscreen-or-hidden").toEqual(shouldPause)
    expect(snap.framesWhilePaused, "zero-frames-leaked-while-paused").toEqual(false)

    if (w.state.expectedPhysW !== null && w.state.expectedPhysH !== null) {
      expect(snap.physicalWidth, "dpr-exact-physical-width").toEqual(w.state.expectedPhysW)
      expect(snap.physicalHeight, "dpr-exact-physical-height").toEqual(w.state.expectedPhysH)
    }

    expect(snap.deviceLostRecoveries, "tracks-device-lost-recoveries").toEqual(
      w.state.expectedLosses
    )
  }
})
