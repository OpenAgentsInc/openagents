/**
 * Tear Browser Component Model Test (`@anomaly/tear-browser`, `*.tear.tsx`)
 * for `<GpuCanvas>`, `PresenceOrb` 2.0, `VoiceWaveformCanvas`, `ThemeGpuGlobals`,
 * `GpuSurfaceController`, and `GpuDeviceService` (`#15053`, `SPEC.md` §2.5 & §3.2).
 *
 * Exercises real Chromium DOM mounting of `ThemeSwitcher`, `GpuCanvas`, `PresenceOrb`,
 * and `VoiceWaveformCanvas` alongside deterministic WebGPU device/surface simulation:
 * - Multi-theme synchronization across `darklit` (0), `arcade` (1), and `psionic` (2).
 * - DPR-exact physical pixel snapping (`widthPhysical` / `heightPhysical`).
 * - Off-screen `IntersectionObserver` & `visibilitychange` 0-watt pause within <= 1 frame.
 * - `prefers-reduced-motion: reduce` static DOM fallback activation.
 * - Singleton `GPUDevice` sharing & automatic `device.lost` pipeline re-hydration.
 */
import { Effect, Layer, Schema } from "effect"
import { BrowserHost, Html } from "effect/ui/html"
import { choice, expect, test, type Choice } from "@anomaly/tear/mbt"
import { browser, type MountContext } from "@anomaly/tear-browser"
import { GpuCanvas } from "../src/GpuCanvas.ts"
import {
  createSimulatedNavigatorGpu,
  getWindowGpuDeviceManager,
  GpuDeviceLive,
  resetWindowGpuDeviceManagerForTests,
  type WebGpuCanvasContext
} from "../src/gpu/GpuDeviceService.ts"
import { getMountedGpuSurfaceController } from "../src/gpu/GpuSurfaceController.ts"
import { packPresenceOrbUniforms, PRESENCE_ORB_SHADER } from "../src/gpu/OrbShader.ts"
import { PresenceOrb } from "../src/PresenceOrb.ts"
import { RingGlyph } from "../src/RingGlyph.ts"
import { applyColorTheme } from "../src/Theme.ts"
import { ThemeSwitcher } from "../src/ThemeSwitcher.ts"
import { VoiceWaveformCanvas } from "../src/VoiceWaveformCanvas.ts"

const LifecycleModel = Schema.Struct({
  colorTheme: Schema.Literals(["darklit", "arcade", "psionic"]),
  orbState: Schema.Literals(["idle", "listening", "thinking", "speaking", "muted"]),
  audioLevel: Schema.Number
})

const LifecycleMsg = Schema.Union([
  Schema.TaggedStruct("SetTheme", {
    theme: Schema.Literals(["darklit", "arcade", "psionic"])
  }),
  Schema.TaggedStruct("SetOrbState", {
    orbState: Schema.Literals(["idle", "listening", "thinking", "speaking", "muted"]),
    level: Schema.Number
  })
])

interface HarnessControlApi {
  readonly setOffscreen: (offscreen: boolean) => void
  readonly setDocHidden: (hidden: boolean) => void
  readonly setReducedMotion: (reduced: boolean) => void
  readonly resizeDpr: (cssW: number, cssH: number, dpr: number) => void
  readonly triggerDeviceLost: () => Promise<void>
  readonly tickFrames: (count: number) => void
  readonly readState: () => {
    readonly status: string
    readonly reducedMotionFallbackActive: boolean
    readonly paused: boolean
    readonly offscreenRequested: boolean
    readonly docHiddenRequested: boolean
    readonly framesWhilePaused: number
    readonly widthPhysical: number
    readonly heightPhysical: number
    readonly dpr: number
    readonly themeCode: number
    readonly requestDeviceCalls: number
    readonly shaderCompilations: number
    readonly renderPassCount: number
    readonly lostCount: number
  }
}

declare global {
  interface Window {
    __oaGpuTearHarness?: HarnessControlApi
  }
}

export function mount(root: HTMLElement, ctx: MountContext): void {
  // Harness-only planted bug (never in shipped production code):
  // skips forwarding off-screen IntersectionObserver state so RAF frames leak while offscreen.
  const leakOffscreenRafBug = ctx.bug === "leak-raf-when-offscreen"
  applyColorTheme("darklit", { persist: false })
  resetWindowGpuDeviceManagerForTests()

  const { gpu, telemetry } = createSimulatedNavigatorGpu()
  Object.defineProperty(window.navigator, "gpu", {
    value: gpu,
    configurable: true
  })

  const fakeCanvasCtx: WebGpuCanvasContext = {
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
    if (kind === "webgpu") return fakeCanvasCtx
    return origGetContext.apply(this, [kind, ...rest] as never)
  })

  const rafMap = new Map<number, FrameRequestCallback>()
  let rafSeq = 1
  let simClockMs = 16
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

  const resolveMountedControllers = () => {
    const explicitCtrl = getMountedGpuSurfaceController(
      document.querySelector('[data-testid="tear-explicit-gpu-canvas"]')
    )
    const orbCtrl = getMountedGpuSurfaceController(
      document.querySelector('[data-testid="tear-presence-orb"]')
    )
    const waveCtrl = getMountedGpuSurfaceController(
      document.querySelector('[data-testid="tear-voice-waveform"]')
    )
    const all = [explicitCtrl, orbCtrl, waveCtrl].filter(
      (c): c is NonNullable<typeof c> => c !== undefined
    )
    return { primary: explicitCtrl ?? orbCtrl ?? waveCtrl, all }
  }

  const flushTicks = (count: number) => {
    for (let i = 0; i < count; i += 1) {
      simClockMs += 16
      const batch = [...rafMap.values()]
      rafMap.clear()
      for (const cb of batch) {
        cb(simClockMs)
      }
    }
  }

  window.__oaGpuTearHarness = {
    setOffscreen: (offscreen: boolean) => {
      offscreenRequested = offscreen
      const { primary, all } = resolveMountedControllers()
      for (const c of all) {
        if (!leakOffscreenRafBug) {
          c.setIntersecting(!offscreen)
        } else if (!offscreen) {
          c.setIntersecting(true)
        }
      }
      if (primary && (offscreen || docHiddenRequested || primary.reducedMotionFallbackActive)) {
        framesAtPause = primary.frameCount
      }
    },
    setDocHidden: (hidden: boolean) => {
      docHiddenRequested = hidden
      const { primary, all } = resolveMountedControllers()
      for (const c of all) c.setDocumentVisible(!hidden)
      if (primary && (hidden || offscreenRequested || primary.reducedMotionFallbackActive)) {
        framesAtPause = primary.frameCount
      }
    },
    setReducedMotion: (reduced: boolean) => {
      const { primary, all } = resolveMountedControllers()
      for (const c of all) c.setReducedMotion(reduced)
      if (primary && (reduced || offscreenRequested || docHiddenRequested)) {
        framesAtPause = primary.frameCount
      }
    },
    resizeDpr: (cssW: number, cssH: number, dpr: number) => {
      Object.defineProperty(window, "devicePixelRatio", {
        value: dpr,
        configurable: true,
        writable: true
      })
      const wrap = document.querySelector<HTMLElement>('[data-testid="tear-explicit-wrap"]')
      if (wrap) {
        wrap.style.width = `${cssW}px`
        wrap.style.height = `${cssH}px`
      }
      const { primary } = resolveMountedControllers()
      primary?.resizePhysical(Math.round(cssW * dpr), Math.round(cssH * dpr), dpr)
    },
    triggerDeviceLost: async () => {
      telemetry.triggerDeviceLost("Tear simulated GPUDevice.lost")
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
      flushTicks(2)
    },
    tickFrames: (count: number) => {
      flushTicks(count)
    },
    readState: () => {
      const { primary } = resolveMountedControllers()
      const snap = primary?.snapshot()
      const deviceManager = getWindowGpuDeviceManager()
      const reducedActive = snap?.reducedMotionFallbackActive ?? false
      const shouldBePaused = offscreenRequested || docHiddenRequested || reducedActive
      const framesWhilePaused =
        snap && shouldBePaused ? Math.max(0, snap.frameCount - framesAtPause) : 0
      return {
        status: snap?.status ?? "initializing",
        reducedMotionFallbackActive: reducedActive,
        paused: snap?.paused ?? false,
        offscreenRequested,
        docHiddenRequested,
        framesWhilePaused,
        widthPhysical: snap?.widthPhysical ?? 1,
        heightPhysical: snap?.heightPhysical ?? 1,
        dpr: snap?.dpr ?? 1,
        themeCode: snap?.themeCode ?? 0,
        requestDeviceCalls: telemetry.requestDeviceCalls,
        shaderCompilations: telemetry.shaderCompilations,
        renderPassCount: telemetry.renderPassCount,
        lostCount: deviceManager.getDeviceLostCount()
      }
    }
  }

  const Demo = Html.component({
    name: "TearGpuCanvasLifecycleDemo",
    model: LifecycleModel,
    message: LifecycleMsg,
    restore: false
  }).make({
    init: () => ({
      colorTheme: "darklit",
      orbState: "listening",
      audioLevel: 0.65
    }),
    update: {
      SetTheme: ($, { theme }) => {
        applyColorTheme(theme, { persist: false })
        return $.evolve({ colorTheme: theme })
      },
      SetOrbState: ($, { orbState, level }) => $.evolve({ orbState, audioLevel: level })
    },
    view: (h, model) =>
      h.div
        .attrs({
          style:
            "background:var(--oa-void);color:var(--oa-ink-primary);padding:20px;min-height:100vh",
          "data-testid": "tear-gpu-root",
          "data-model-theme": model.colorTheme,
          "data-orb-state": model.orbState
        })
        .children(
          ThemeSwitcher(h, {
            value: model.colorTheme,
            testId: "tear-gpu-theme",
            onChange: (theme) => ({ _tag: "SetTheme", theme })
          }),
          h.button
            .attrs({ type: "button", "data-testid": "tear-cycle-orb" })
            .on("click", {
              _tag: "SetOrbState",
              orbState:
                model.orbState === "listening"
                  ? "speaking"
                  : model.orbState === "speaking"
                    ? "muted"
                    : "listening",
              level: model.orbState === "speaking" ? 0 : 0.72
            })
            .children("Cycle"),
          h.div
            .attrs({ style: "display:flex;gap:16px;align-items:center;margin-top:16px" })
            .children(
              PresenceOrb(h, {
                state: model.orbState,
                level: model.audioLevel,
                size: 180,
                gpu: true,
                testId: "tear-presence-orb"
              }),
              h.div.attrs({ style: "width:240px" }).children(
                VoiceWaveformCanvas(h, {
                  state: model.orbState === "speaking" ? "speaking" : "listening",
                  level: model.audioLevel,
                  barCount: 24,
                  label: "Voice waveform",
                  testId: "tear-voice-waveform"
                })
              ),
              h.div
                .attrs({
                  style: "width:160px;height:160px",
                  "data-testid": "tear-explicit-wrap"
                })
                .children(
                  GpuCanvas(h, {
                    label: "Orb surface",
                    mode: "webgpu",
                    redraw: "animated",
                    shader: PRESENCE_ORB_SHADER,
                    uniforms: {
                      state: model.orbState,
                      level: model.audioLevel,
                      dimmed: false,
                      sizePx: 160
                    },
                    packUniforms: packPresenceOrbUniforms,
                    testId: "tear-explicit-gpu-canvas",
                    fallback: RingGlyph(h, { state: "working", label: "Active" })
                  })
                )
            )
        )
  })

  const styleEl = document.createElement("style")
  styleEl.textContent = `
    .oa-gpu-canvas { position: relative; display: block; width: 100%; height: 100%; overflow: hidden; }
    .oa-gpu-canvas-stage { position: absolute; inset: 0; pointer-events: none; }
    .oa-gpu-canvas-surface { display: block; width: 100%; height: 100%; }
  `
  root.appendChild(styleEl)
  const uiContainer = document.createElement("div")
  root.appendChild(uiContainer)
  Layer.launch(
    BrowserHost.mount(Demo, {}, uiContainer, { head: false }).pipe(Layer.provide(GpuDeviceLive))
  ).pipe(Effect.runFork)
}

export type GpuLifecycleAction =
  | { readonly op: "switchTheme"; readonly theme: "darklit" | "arcade" | "psionic" }
  | { readonly op: "cycleOrbState" }
  | { readonly op: "setOffscreen"; readonly offscreen: boolean }
  | { readonly op: "setDocHidden"; readonly hidden: boolean }
  | { readonly op: "setReducedMotion"; readonly reduced: boolean }
  | { readonly op: "resizeDpr"; readonly cssW: number; readonly cssH: number; readonly dpr: number }
  | { readonly op: "deviceLost" }
  | { readonly op: "advanceFrames" }

export interface GpuLifecycleSnapshot {
  readonly modelTheme: string
  readonly modelOrbState: string
  readonly docColorTheme: string
  readonly themeCode: number
  readonly status: string
  readonly reducedMotionFallbackActive: boolean
  readonly paused: boolean
  readonly offscreenRequested: boolean
  readonly docHiddenRequested: boolean
  readonly framesWhilePaused: number
  readonly widthPhysical: number
  readonly heightPhysical: number
  readonly dpr: number
  readonly requestDeviceCalls: number
  readonly lostCount: number
  readonly orbAriaStatus: string
  readonly waveformHasLabel: boolean
}

const THEME_CODE_BY_ID: Readonly<Record<string, number>> = {
  darklit: 0,
  arcade: 1,
  psionic: 2
}

const uiHost = browser<void, GpuLifecycleAction, GpuLifecycleSnapshot>({
  viewport: { width: 960, height: 640 },
  act: async (page, action) => {
    await page.evaluate(async (act) => {
      const api = window.__oaGpuTearHarness
      if (!api) return
      if (act.op === "switchTheme") {
        document
          .querySelector<HTMLButtonElement>(`[data-testid="tear-gpu-theme-${act.theme}"]`)
          ?.click()
        api.tickFrames(1)
        return
      }
      if (act.op === "cycleOrbState") {
        document.querySelector<HTMLButtonElement>('[data-testid="tear-cycle-orb"]')?.click()
        await Promise.resolve()
        api.tickFrames(1)
        return
      }
      if (act.op === "setOffscreen") {
        api.setOffscreen(act.offscreen)
        await Promise.resolve()
        await Promise.resolve()
        api.tickFrames(3)
        return
      }
      if (act.op === "setDocHidden") {
        api.setDocHidden(act.hidden)
        await Promise.resolve()
        await Promise.resolve()
        api.tickFrames(3)
        return
      }
      if (act.op === "setReducedMotion") {
        api.setReducedMotion(act.reduced)
        await Promise.resolve()
        await Promise.resolve()
        api.tickFrames(3)
        return
      }
      if (act.op === "resizeDpr") {
        api.resizeDpr(act.cssW, act.cssH, act.dpr)
        api.tickFrames(1)
        return
      }
      if (act.op === "deviceLost") {
        await api.triggerDeviceLost()
        return
      }
      if (act.op === "advanceFrames") {
        api.tickFrames(2)
      }
    }, action)
    return { ok: true }
  },
  observe: async (page) =>
    page.evaluate(() => {
      const root = document.querySelector<HTMLElement>('[data-testid="tear-gpu-root"]')
      const orbStatus = document.querySelector<HTMLElement>(
        '[data-testid="tear-presence-orb"] [role="status"]'
      )
      const waveform = document.querySelector<HTMLElement>('[data-testid="tear-voice-waveform"]')
      const probe = window.__oaGpuTearHarness?.readState()
      return {
        modelTheme: root?.getAttribute("data-model-theme") ?? "darklit",
        modelOrbState: root?.getAttribute("data-orb-state") ?? "listening",
        docColorTheme: document.documentElement.getAttribute("data-color-theme") ?? "darklit",
        themeCode: probe?.themeCode ?? 0,
        status: probe?.status ?? "initializing",
        reducedMotionFallbackActive: probe?.reducedMotionFallbackActive ?? false,
        paused: probe?.paused ?? false,
        offscreenRequested: probe?.offscreenRequested ?? false,
        docHiddenRequested: probe?.docHiddenRequested ?? false,
        framesWhilePaused: probe?.framesWhilePaused ?? 0,
        widthPhysical: probe?.widthPhysical ?? 1,
        heightPhysical: probe?.heightPhysical ?? 1,
        dpr: probe?.dpr ?? 1,
        requestDeviceCalls: probe?.requestDeviceCalls ?? 0,
        lostCount: probe?.lostCount ?? 0,
        orbAriaStatus: orbStatus?.textContent ?? "",
        waveformHasLabel: waveform?.getAttribute("aria-label") === "Voice waveform"
      }
    })
})

export default test<
  { readonly ui: GpuLifecycleAction },
  {
    expectedPhysW: number | null
    expectedPhysH: number | null
    expectedLosses: number
    hasLiveDevice: boolean
    offscreen: boolean
    docHidden: boolean
    reducedMotion: boolean
  },
  { ui: typeof uiHost }
>({
  id: "ui-gpu-canvas-lifecycle",
  description:
    "Browser model test of <GpuCanvas>, ThemeGpuGlobals, DPR resize, 0-watt pause, reduced motion & device.lost recovery",
  bug: "leak-raf-when-offscreen",
  maxSteps: 12,
  hosts: { ui: uiHost },

  state: () => ({
    expectedPhysW: null,
    expectedPhysH: null,
    expectedLosses: 0,
    hasLiveDevice: true,
    offscreen: false,
    docHidden: false,
    reducedMotion: false
  }),

  choices(w): Choice<{ readonly ui: GpuLifecycleAction }>[] {
    const snap = w.snapshots.ui
    const nextTheme: "darklit" | "arcade" | "psionic" =
      snap.modelTheme === "darklit"
        ? "arcade"
        : snap.modelTheme === "arcade"
          ? "psionic"
          : "darklit"

    return [
      choice({ ui: { op: "switchTheme", theme: nextTheme } }, 4),
      choice({ ui: { op: "cycleOrbState" } }, 3),
      choice({ ui: { op: "setOffscreen", offscreen: !snap.offscreenRequested } }, 5),
      choice({ ui: { op: "setDocHidden", hidden: !snap.docHiddenRequested } }, 4),
      choice({ ui: { op: "setReducedMotion", reduced: !snap.reducedMotionFallbackActive } }, 4),
      choice({ ui: { op: "resizeDpr", cssW: 240, cssH: 180, dpr: 2 } }, 3),
      choice({ ui: { op: "resizeDpr", cssW: 320, cssH: 120, dpr: 3 } }, 3),
      choice({ ui: { op: "deviceLost" } }, 3),
      choice({ ui: { op: "advanceFrames" } }, 3)
    ]
  },

  act(w, action) {
    if (action.ui.op === "resizeDpr") {
      w.state.expectedPhysW = Math.round(action.ui.cssW * action.ui.dpr)
      w.state.expectedPhysH = Math.round(action.ui.cssH * action.ui.dpr)
    } else if (action.ui.op === "setOffscreen") {
      w.state.offscreen = action.ui.offscreen
      if (!w.state.offscreen && !w.state.docHidden && !w.state.reducedMotion) {
        w.state.hasLiveDevice = true
      }
    } else if (action.ui.op === "setDocHidden") {
      w.state.docHidden = action.ui.hidden
      if (!w.state.offscreen && !w.state.docHidden && !w.state.reducedMotion) {
        w.state.hasLiveDevice = true
      }
    } else if (action.ui.op === "setReducedMotion") {
      w.state.reducedMotion = action.ui.reduced
      if (!w.state.offscreen && !w.state.docHidden && !w.state.reducedMotion) {
        w.state.hasLiveDevice = true
      }
    } else if (action.ui.op === "deviceLost") {
      if (w.state.hasLiveDevice) {
        w.state.expectedLosses += 1
        const currentlyPaused =
          w.state.offscreen || w.state.docHidden || w.state.reducedMotion
        w.state.hasLiveDevice = !currentlyPaused
      }
    }
    w.hosts.ui.send(action.ui)
  },

  check(w) {
    const snap = w.snapshots.ui
    expect(snap.docColorTheme, "document-theme-matches-model").toEqual(snap.modelTheme)
    expect(snap.themeCode, "theme-gpu-globals-code-matches-active-theme").toEqual(
      THEME_CODE_BY_ID[snap.modelTheme] ?? 0
    )
    const expectedLabel =
      snap.modelOrbState === "speaking"
        ? "Speaking"
        : snap.modelOrbState === "muted"
          ? "Muted"
          : "Listening"
    expect(snap.orbAriaStatus, "presence-orb-polite-status-intact").toEqual(expectedLabel)
    expect(snap.waveformHasLabel, "voice-waveform-aria-label-intact").toEqual(true)

    const shouldPause =
      snap.offscreenRequested || snap.docHiddenRequested || snap.reducedMotionFallbackActive
    expect(snap.paused, "gpu-canvas-pauses-when-offscreen-hidden-or-reduced-motion").toEqual(
      shouldPause
    )
    expect(snap.framesWhilePaused, "zero-extra-raf-frames-while-paused").toEqual(0)

    if (snap.reducedMotionFallbackActive) {
      expect(snap.status, "reduced-motion-activates-static-fallback").toEqual("reduced-motion")
    }

    if (w.state.expectedPhysW !== null && w.state.expectedPhysH !== null) {
      expect(snap.widthPhysical, "dpr-exact-physical-width").toEqual(w.state.expectedPhysW)
      expect(snap.heightPhysical, "dpr-exact-physical-height").toEqual(w.state.expectedPhysH)
    }

    expect(snap.lostCount, "device-lost-events-tracked").toEqual(w.state.expectedLosses)
    if (
      w.state.expectedLosses > 0 &&
      !snap.reducedMotionFallbackActive &&
      !snap.offscreenRequested &&
      !snap.docHiddenRequested
    ) {
      expect(
        snap.requestDeviceCalls >= w.state.expectedLosses + 1,
        "gpu-device-reacquired-after-loss"
      ).toEqual(true)
    }
  }
})
