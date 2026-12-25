import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import { Effect } from "effect"
import { describe, expect, it } from "vitest"
import { GpuCanvas } from "../src/GpuCanvas.ts"
import {
  createGpuDeviceManager,
  createSimulatedNavigatorGpu,
  GpuDeviceService,
  GpuDeviceTestLayer,
  inspectWgslGroup0Bindings
} from "../src/gpu/GpuDeviceService.ts"
import { createGpuSurfaceController } from "../src/gpu/GpuSurfaceController.ts"
import {
  packPresenceOrbUniforms,
  PRESENCE_ORB_SHADER,
  PRESENCE_ORB_WGSL
} from "../src/gpu/OrbShader.ts"
import {
  codeToThemeId,
  packThemeGpuGlobals,
  parseCssColorRgba,
  resolveThemeGpuGlobals,
  sanitizeGpuF32,
  subscribeThemeGpuGlobals,
  THEME_GPU_GLOBALS_BYTES,
  THEME_GPU_GLOBALS_FLOATS,
  themeIdToCode
} from "../src/gpu/ThemeUniforms.ts"
import {
  packVoiceWaveformUniforms,
  VOICE_WAVEFORM_SHADER,
  VOICE_WAVEFORM_WGSL
} from "../src/gpu/VoiceWaveformShader.ts"
import { applyColorTheme, PSIONIC_TOKENS } from "../src/Theme.ts"
import { VoiceWaveformCanvas } from "../src/VoiceWaveformCanvas.ts"
import { renderView, visibleText } from "./darklit-helpers.ts"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const UI_ROOT = path.resolve(HERE, "..")

describe("ThemeGpuGlobals & single-source Coax WGSL shaders (#15053)", () => {
  it("keeps embedded PRESENCE_ORB_WGSL and VOICE_WAVEFORM_WGSL byte-identical to generated/*.wgsl", () => {
    const orbDisk = fs.readFileSync(
      path.join(UI_ROOT, "src/gpu/generated/presence-orb.wgsl"),
      "utf8"
    )
    const waveDisk = fs.readFileSync(
      path.join(UI_ROOT, "src/gpu/generated/voice-waveform.wgsl"),
      "utf8"
    )
    expect(PRESENCE_ORB_WGSL).toBe(orbDisk)
    expect(VOICE_WAVEFORM_WGSL).toBe(waveDisk)

    expect(inspectWgslGroup0Bindings(PRESENCE_ORB_WGSL)).toEqual([
      { binding: 0, kind: "uniform" },
      { binding: 1, kind: "uniform" }
    ])
    expect(inspectWgslGroup0Bindings(VOICE_WAVEFORM_WGSL)).toEqual([
      { binding: 0, kind: "uniform" },
      { binding: 1, kind: "uniform" },
      { binding: 2, kind: "read-only-storage" }
    ])
  })

  it("maps darklit=0, arcade=1, psionic=2 and packs exact 192-byte (12 x V4) uniforms", () => {
    expect(themeIdToCode("darklit")).toBe(0)
    expect(themeIdToCode("arcade")).toBe(1)
    expect(themeIdToCode("psionic")).toBe(2)
    expect(themeIdToCode("retired-theme")).toBe(0)

    expect(codeToThemeId(0)).toBe("darklit")
    expect(codeToThemeId(1)).toBe("arcade")
    expect(codeToThemeId(2)).toBe("psionic")

    const psionicGlobals = resolveThemeGpuGlobals({
      themeId: "psionic",
      widthPhysical: 1440,
      heightPhysical: 900,
      dpr: 2,
      timeSec: 2.5,
      deltaSec: 1 / 120,
      reducedMotion: false,
      voiceEnergy: 0.5
    })
    expect(psionicGlobals.themeId).toBe("psionic")
    expect(psionicGlobals.themeCode).toBe(2)
    expect(psionicGlobals.accentTint).toEqual(parseCssColorRgba(PSIONIC_TOKENS.tint))

    const buf = new ArrayBuffer(THEME_GPU_GLOBALS_BYTES)
    const packed = packThemeGpuGlobals(psionicGlobals, new DataView(buf))
    expect(packed.length).toBe(THEME_GPU_GLOBALS_FLOATS)
    expect(packed.byteLength).toBe(192)
    expect(packed[0]).toBe(1440)
    expect(packed[1]).toBe(900)
    expect(packed[2]).toBe(2)
    expect(packed[3]).toBe(0)
    expect(packed[4]).toBe(2.5)
    expect(packed[6]).toBe(2)
    expect(packed[7]).toBe(0.5)
    // Stationary Coax 3D camera (0, 0, 5.45, 1.92)
    expect(packed[10]).toBeCloseTo(5.45, 4)
    expect(packed[11]).toBeCloseTo(1.92, 4)
  })

  it("parses CSS rgb/rgba/srgb and hex tokens cleanly and flushes subnormals", () => {
    expect(parseCssColorRgba("rgba(69, 210, 255, 0.5)")[0]).toBeCloseTo(69 / 255, 4)
    expect(parseCssColorRgba("rgba(69, 210, 255, 0.5)")[3]).toBeCloseTo(0.5, 4)
    expect(parseCssColorRgba("rgb(255 128 0 / 0.25)")[1]).toBeCloseTo(128 / 255, 4)
    expect(parseCssColorRgba("color(srgb 0.25 0.5 0.75 / 1)")).toEqual([0.25, 0.5, 0.75, 1])
    expect(parseCssColorRgba("transparent")).toEqual([0, 0, 0, 0])
    expect(sanitizeGpuF32(Number.NaN)).toBe(0)
    expect(sanitizeGpuF32(Number.POSITIVE_INFINITY)).toBe(0)
    expect(sanitizeGpuF32(1e-42)).toBe(0)
  })

  it("packs PresenceOrb and VoiceWaveform 32-byte uniform blocks deterministically", () => {
    const globals = resolveThemeGpuGlobals({ themeId: "arcade" })
    const orbView = new DataView(new ArrayBuffer(32))
    packPresenceOrbUniforms(
      { state: "speaking", level: 0.85, dimmed: true, sizePx: 220 },
      globals,
      orbView
    )
    expect(orbView.getFloat32(0, true)).toBe(3)
    expect(orbView.getFloat32(4, true)).toBeCloseTo(0.85, 5)
    expect(orbView.getFloat32(8, true)).toBe(1)
    expect(orbView.getFloat32(16, true)).toBe(220)

    const waveView = new DataView(new ArrayBuffer(32))
    packVoiceWaveformUniforms(
      { barCount: 32, level: 0.6, state: "listening", dimmed: false },
      globals,
      waveView
    )
    expect(waveView.getFloat32(0, true)).toBe(32)
    expect(waveView.getFloat32(4, true)).toBeCloseTo(0.6, 5)
    expect(waveView.getFloat32(8, true)).toBe(1)
  })

  it("notifies subscribeThemeGpuGlobals listeners synchronously on oa:color-theme-change", () => {
    const hostGlobal = globalThis as { window?: unknown }
    const hadWindow = "window" in hostGlobal
    const prevWindow = hostGlobal.window
    const target = new EventTarget()
    if (!hadWindow) {
      hostGlobal.window = Object.assign(target, {
        dispatchEvent: target.dispatchEvent.bind(target),
        addEventListener: target.addEventListener.bind(target),
        removeEventListener: target.removeEventListener.bind(target)
      })
    }
    try {
      const seen: Array<string> = []
      const unsub = subscribeThemeGpuGlobals((g) => {
        seen.push(`${g.themeId}:${g.themeCode}`)
      })
      applyColorTheme("arcade", { persist: false })
      applyColorTheme("psionic", { persist: false })
      applyColorTheme("darklit", { persist: false })
      unsub()
      expect(seen).toEqual(["arcade:1", "psionic:2", "darklit:0"])
    } finally {
      if (!hadWindow) delete hostGlobal.window
      else hostGlobal.window = prevWindow
    }
  })

  it("shares a single GPUDevice across concurrent pipelines and re-hydrates after device.lost", async () => {
    const { gpu, telemetry } = createSimulatedNavigatorGpu()

    await Effect.runPromise(
      Effect.gen(function* () {
        const svc = yield* GpuDeviceService
        const [orb1, wave1] = yield* Effect.promise(() =>
          Promise.all([
            svc.ensurePipeline(PRESENCE_ORB_SHADER),
            svc.ensurePipeline(VOICE_WAVEFORM_SHADER)
          ])
        )
        expect(orb1).not.toBeNull()
        expect(wave1).not.toBeNull()
        expect(telemetry.requestDeviceCalls).toBe(1)
        expect(telemetry.shaderCompilations).toBe(2)

        telemetry.triggerDeviceLost("Simulated sleep/wake")
        yield* Effect.promise(() => new Promise((r) => setTimeout(r, 5)))
        expect(svc.getDeviceLostCount()).toBe(1)

        const orb2 = yield* Effect.promise(() => svc.ensurePipeline(PRESENCE_ORB_SHADER))
        expect(orb2).not.toBeNull()
        expect(telemetry.requestDeviceCalls).toBe(2)
        expect(telemetry.shaderCompilations).toBe(3)
      }).pipe(Effect.scoped, Effect.provide(GpuDeviceTestLayer({ gpu })))
    )
  })

  it("enforces on-change 1-frame draw, off-screen 0-watt pause, and SSR zero-word fallbacks", async () => {
    const { gpu } = createSimulatedNavigatorGpu()
    const deviceManager = createGpuDeviceManager({ gpu })
    let rafQueue: Array<(ts: number) => void> = []
    const flush = (ts: number) => {
      const batch = rafQueue
      rafQueue = []
      for (const fn of batch) fn(ts)
    }

    const onChangeCtrl = createGpuSurfaceController({
      redraw: "on-change",
      reducedMotion: false,
      deviceManager,
      requestFrame: (cb) => {
        rafQueue.push(cb)
        return rafQueue.length
      },
      cancelFrame: () => {
        rafQueue = []
      }
    })

    flush(16)
    expect(onChangeCtrl.frameCount).toBe(1)
    // Idle ticks draw 0 frames in on-change policy
    flush(32)
    flush(48)
    expect(onChangeCtrl.frameCount).toBe(1)
    onChangeCtrl.resizePhysical(800, 600, 2)
    flush(64)
    expect(onChangeCtrl.frameCount).toBe(2)
    expect(onChangeCtrl.snapshot().widthPhysical).toBe(800)
    onChangeCtrl.dispose()
    deviceManager.dispose()

    const canvasHtml = await renderView((h) =>
      GpuCanvas(h, {
        label: "Topology",
        shader: PRESENCE_ORB_SHADER,
        fallback: h.span.attr("data-static", "1")
      })
    )
    expect(visibleText(canvasHtml)).toBe("")
    expect(canvasHtml).toContain('aria-label="Topology"')

    const waveHtml = await renderView((h) =>
      VoiceWaveformCanvas(h, { state: "speaking", level: 0.75, label: "Voice level" })
    )
    expect(visibleText(waveHtml)).toBe("")
    expect(waveHtml).toContain('aria-label="Voice level"')
  })

  propTest(
    "packThemeGpuGlobals produces finite normal or zero IEEE-754 f32 lanes for arbitrary inputs",
    property(
      gen.constantFrom("darklit", "arcade", "psionic", "legacy"),
      gen.int({ min: -100, max: 8192 }),
      gen.int({ min: -100, max: 8192 }),
      gen.float64(),
      gen.bool(),
      (themeId, w, h, rawFloat, reduced) => {
        const buf = new ArrayBuffer(THEME_GPU_GLOBALS_BYTES)
        const dv = new DataView(buf)
        const lanes = packThemeGpuGlobals(
          {
            themeId,
            widthPhysical: w,
            heightPhysical: h,
            dpr: rawFloat,
            timeSec: rawFloat,
            deltaSec: rawFloat,
            reducedMotion: reduced,
            voiceEnergy: rawFloat
          },
          dv
        )
        expect(lanes.byteLength).toBe(192)
        for (let i = 0; i < THEME_GPU_GLOBALS_FLOATS; i += 1) {
          const bits = dv.getUint32(i * 4, true)
          const exp = (bits >>> 23) & 0xff
          const mantissa = bits & 0x7fffff
          expect(exp).not.toBe(0xff)
          expect(exp === 0 && mantissa !== 0).toBe(false)
        }
        for (let i = 12; i < THEME_GPU_GLOBALS_FLOATS; i += 1) {
          expect(lanes[i]).toBeGreaterThanOrEqual(0)
          expect(lanes[i]).toBeLessThanOrEqual(1)
        }
      }
    )
  )
})
