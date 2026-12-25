/**
 * Black-box acceptance suite for Wave 1 `@openagentsinc/ui` `<GpuCanvas>`, `ThemeGpuGlobals`,
 * `GpuSurfaceController`, `GpuDeviceService`, and `scripts/vite-plugin-coax-wgsl.mjs` (`#15053`)
 * per `SPEC.md` §2.4.A & §2.5 and `docs/mobile/coalesce-spec.md` §4.4–§4.5.
 */
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { performance } from "node:perf_hooks"
import { fileURLToPath } from "node:url"
import { Effect } from "effect"
import { describe, expect, it } from "vitest"
import { resetUiStoragePortForTests, setUiStoragePort } from "../src/dom/index.ts"
import {
  createGpuDeviceManager,
  sha256HexUtf8,
  type GpuShaderCompilationEventDetail
} from "../src/gpu/GpuDeviceService.ts"
import {
  applyColorTheme,
  ARCADE_TOKENS,
  COLOR_THEME_CHANGE_EVENT,
  DARKLIT_TOKENS,
  PSIONIC_TOKENS,
  subscribeColorThemeChanges,
  UI_COLOR_THEMES
} from "../src/Theme.ts"
import type { UiColorThemeId } from "../src/types.ts"
import { renderView, visibleText } from "./darklit-helpers.ts"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const UI_ROOT = path.resolve(HERE, "..")
const REPO_ROOT = path.resolve(UI_ROOT, "../..")
const COAX_BIN = path.join(REPO_ROOT, "vendor/coax/coax/bin/coax")

const STRICT_WAVE1_GATE = process.env.WAVE1_GATE === "1"

const GPU_CANVAS_FILE = path.join(UI_ROOT, "src/GpuCanvas.ts")
const THEME_UNIFORMS_FILE = path.join(UI_ROOT, "src/gpu/ThemeUniforms.ts")
const GPU_SURFACE_CONTROLLER_FILE = path.join(UI_ROOT, "src/gpu/GpuSurfaceController.ts")
const GPU_DEVICE_SERVICE_FILE = path.join(UI_ROOT, "src/gpu/GpuDeviceService.ts")
const VITE_PLUGIN_COAX_WGSL_FILE = path.join(REPO_ROOT, "scripts/vite-plugin-coax-wgsl.mjs")
const ORB_COAX_SHADER_FILE = path.join(UI_ROOT, "src/gpu/shaders/presence-orb.coax")
const WAVEFORM_COAX_SHADER_FILE = path.join(UI_ROOT, "src/gpu/shaders/voice-waveform.coax")
const ORB_GENERATED_WGSL_FILE = path.join(UI_ROOT, "src/gpu/generated/presence-orb.wgsl")
const WAVEFORM_GENERATED_WGSL_FILE = path.join(UI_ROOT, "src/gpu/generated/voice-waveform.wgsl")

const THEME_GPU_GLOBALS_BYTES = 192
const THEME_GPU_GLOBALS_F32_LANES = 48

type UnknownRecord = Record<string, unknown>

const isRecord = (value: unknown): value is UnknownRecord =>
  typeof value === "object" && value !== null

const isZeroRequirementEffect = (
  value: unknown
): value is Effect.Effect<UnknownRecord, unknown, never> => Effect.isEffect(value)

const instantiateSurfaceController = (
  ctorOrFactory: unknown,
  opts: UnknownRecord
): UnknownRecord => {
  if (typeof ctorOrFactory !== "function") {
    throw new Error("Expected GpuSurfaceController factory or constructor")
  }
  if (
    ctorOrFactory.prototype !== undefined &&
    Object.getOwnPropertyNames(ctorOrFactory.prototype).length > 1
  ) {
    return Reflect.construct(ctorOrFactory, [opts]) as UnknownRecord
  }
  return (ctorOrFactory as (o: UnknownRecord) => UnknownRecord)(opts)
}

const importDynamic = async (absPath: string): Promise<UnknownRecord> => {
  const specifier = new URL(`file://${absPath}`).href
  const loaded: unknown = await import(specifier)
  if (!isRecord(loaded)) {
    throw new Error(`Expected module namespace record from ${absPath}`)
  }
  return loaded
}

/** Parses a `#rrggbb` token string from `Theme.ts` into normalized `[0..1]` RGBA floats. */
const parseTokenHexRgba = (hex: string): readonly [number, number, number, number] => {
  const clean = hex.trim().replace(/^#/, "")
  const r = Number.parseInt(clean.slice(0, 2), 16) / 255
  const g = Number.parseInt(clean.slice(2, 4), 16) / 255
  const b = Number.parseInt(clean.slice(4, 6), 16) / 255
  return [r, g, b, 1]
}

/**
 * Verifies exact 192-byte (`48 × f32` = `12 × V4`) `ThemeGpuGlobals` packing and asserts
 * zero `NaN`, zero `±Infinity`, and zero IEEE-754 subnormal/denormal `f32` lanes.
 */
const assertValid192ByteThemeUniformBuffer = (viewOrBuf: ArrayBuffer | ArrayBufferView): Float32Array => {
  const bytes =
    viewOrBuf instanceof ArrayBuffer
      ? new Uint8Array(viewOrBuf)
      : new Uint8Array(viewOrBuf.buffer, viewOrBuf.byteOffset, viewOrBuf.byteLength)
  expect(bytes.byteLength).toBe(THEME_GPU_GLOBALS_BYTES)

  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const lanes = new Float32Array(THEME_GPU_GLOBALS_F32_LANES)
  for (let i = 0; i < THEME_GPU_GLOBALS_F32_LANES; i += 1) {
    const bits = dv.getUint32(i * 4, true)
    const exp = (bits >>> 23) & 0xff
    const mantissa = bits & 0x7fffff
    // Exponent 0xff => NaN or Infinity; Exponent 0x00 with non-zero mantissa => subnormal/denormal
    expect(exp, `Lane ${i} contains NaN or Infinity (bits=0x${bits.toString(16)})`).not.toBe(0xff)
    expect(
      exp === 0 && mantissa !== 0,
      `Lane ${i} contains IEEE-754 denormal float (bits=0x${bits.toString(16)})`
    ).toBe(false)
    const f = dv.getFloat32(i * 4, true)
    expect(Number.isFinite(f)).toBe(true)
    lanes[i] = f
  }

  // Lanes 12..47 are the 9 RGBA color V4 vectors (`canvas_ground` .. `sem_info`), each in [0, 1]
  for (let i = 12; i < THEME_GPU_GLOBALS_F32_LANES; i += 1) {
    const c = lanes[i] ?? -1
    expect(c >= 0 && c <= 1, `Color lane ${i} out of [0, 1] range: ${c}`).toBe(true)
  }

  return lanes
}

describe("Wave 1 Black-Box Acceptance: <GpuCanvas>, ThemeGpuGlobals & coax wgsl HMR (#15053)", () => {
  describe("1. ThemeGpuGlobals 192-byte (12 × V4) packing & live oa:color-theme-change sync (SPEC.md §2.4.A & §2.5)", () => {
    it("locks UI_COLOR_THEMES ordering (darklit=0, arcade=1, psionic=2) and zero-denormal reference packing", () => {
      expect(UI_COLOR_THEMES.map((t) => t.id)).toEqual(["darklit", "arcade", "psionic"])

      const darklitGround = parseTokenHexRgba(DARKLIT_TOKENS.void)
      const arcadeGround = parseTokenHexRgba(ARCADE_TOKENS.void)
      const psionicGround = parseTokenHexRgba(PSIONIC_TOKENS.void)
      expect(darklitGround).toEqual([0, 0, 0, 1])
      expect(psionicGround).toEqual([0, 0, 0, 1])
      expect(arcadeGround[0]).toBeCloseTo(3 / 255, 5)

      // Verify IEEE-754 denormal detector catches subnormal bits while passing clean 192-byte buffers
      const clean = new ArrayBuffer(THEME_GPU_GLOBALS_BYTES)
      const cleanF32 = new Float32Array(clean)
      cleanF32.set([1440, 900, 2, 0, 1.25, 0.016, 2, 0.5, 0, 0, 5.45, 1.92], 0)
      for (let v = 3; v < 12; v += 1) {
        cleanF32.set([0, 0, 0, 1], v * 4)
      }
      const checked = assertValid192ByteThemeUniformBuffer(clean)
      expect(checked[6]).toBe(2)

      const subnormalBuf = clean.slice(0)
      new DataView(subnormalBuf).setUint32(4 * 5, 0x00000001, true) // smallest positive f32 denormal
      expect(() => assertValid192ByteThemeUniformBuffer(subnormalBuf)).toThrow(/denormal/i)
    })

    it.skipIf(!STRICT_WAVE1_GATE && !fs.existsSync(THEME_UNIFORMS_FILE))(
      "packs exact 192-byte ThemeGpuGlobals across darklit (0), arcade (1), and psionic (2) and updates live on oa:color-theme-change",
      async () => {
        expect(fs.existsSync(THEME_UNIFORMS_FILE)).toBe(true)
        const themeMod = await importDynamic(THEME_UNIFORMS_FILE)

        if (typeof themeMod.THEME_GPU_GLOBALS_BYTES === "number") {
          expect(themeMod.THEME_GPU_GLOBALS_BYTES).toBe(192)
        }

        // Locate ThemeGpuGlobals resolver and 192-byte packer exported from ThemeUniforms.ts
        const resolveFn = (themeMod.resolveThemeGpuGlobals ??
          themeMod.buildThemeGpuGlobals ??
          themeMod.makeThemeGpuGlobals ??
          themeMod.getThemeGpuGlobals ??
          themeMod.createThemeGpuGlobals) as ((opts?: UnknownRecord) => UnknownRecord) | undefined

        const packFn = (themeMod.packThemeGpuGlobals ??
          themeMod.writeThemeGpuGlobals ??
          themeMod.encodeThemeGpuGlobals ??
          themeMod.packThemeUniforms ??
          themeMod.themeGpuGlobalsToFloat32Array) as
          | ((globalsOrTheme: unknown, maybeOut?: ArrayBuffer | DataView | Float32Array) => unknown)
          | undefined

        expect(
          typeof resolveFn === "function" || typeof packFn === "function",
          `Expected ThemeUniforms.ts to export resolve/pack ThemeGpuGlobals helpers; found: ${Object.keys(themeMod).join(", ")}`
        ).toBe(true)

        const store = new Map<string, string>()
        setUiStoragePort({
          getItem: (k) => store.get(k) ?? null,
          setItem: (k, v) => {
            store.set(k, v)
          },
          removeItem: (k) => {
            store.delete(k)
          }
        })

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

        const observedEvents: Array<UiColorThemeId> = []
        const unsub = subscribeColorThemeChanges((spec) => {
          observedEvents.push(spec.id)
        })

        try {
          const expectedCodes: ReadonlyArray<readonly [UiColorThemeId, number]> = [
            ["darklit", 0],
            ["arcade", 1],
            ["psionic", 2]
          ]
          const packedAccents: Array<string> = []

          for (const [themeId, expectedCode] of expectedCodes) {
            applyColorTheme(themeId, { persist: false })

            const globals =
              typeof resolveFn === "function"
                ? resolveFn({
                    themeId,
                    widthPhysical: 1920,
                    heightPhysical: 1080,
                    dpr: 2,
                    timeSec: 1.5,
                    deltaSec: 1 / 120,
                    reducedMotion: false,
                    voiceEnergy: 0.25
                  })
                : undefined

            if (globals !== undefined) {
              expect(globals.themeId).toBe(themeId)
              expect(globals.themeCode).toBe(expectedCode)
            }

            if (typeof packFn === "function") {
              const outBuf = new ArrayBuffer(THEME_GPU_GLOBALS_BYTES)
              const outView = new DataView(outBuf)
              const packedRet =
                packFn.length >= 2
                  ? packFn(globals ?? { themeId, themeCode: expectedCode }, outView)
                  : packFn(globals ?? { themeId, themeCode: expectedCode })

              const targetBuf =
                packedRet instanceof ArrayBuffer || ArrayBuffer.isView(packedRet)
                  ? packedRet
                  : outBuf
              const lanes = assertValid192ByteThemeUniformBuffer(targetBuf)
              expect(lanes[6]).toBe(expectedCode) // timing_and_theme.z == theme_code_f32
              if (themeId === "darklit" || themeId === "psionic") {
                expect(lanes[12]).toBe(0)
                expect(lanes[13]).toBe(0)
                expect(lanes[14]).toBe(0)
              } else {
                expect(lanes[12]).toBeCloseTo(3 / 255, 3)
              }
              packedAccents.push(`${lanes[24]?.toFixed(4)},${lanes[25]?.toFixed(4)},${lanes[26]?.toFixed(4)}`)
            }
          }

          if (packedAccents.length === 3) {
            expect(new Set(packedAccents).size).toBeGreaterThanOrEqual(2)
          }
          expect(observedEvents).toEqual(["darklit", "arcade", "psionic"])

          // Verify live COLOR_THEME_CHANGE_EVENT ("oa:color-theme-change") constant & subscription
          expect(COLOR_THEME_CHANGE_EVENT).toBe("oa:color-theme-change")
          const subscribeUniforms = (themeMod.subscribeThemeGpuGlobals ??
            themeMod.watchThemeGpuGlobals ??
            themeMod.createThemeUniformTracker) as
            | ((listener?: (g: UnknownRecord) => void) => unknown)
            | undefined
          if (typeof subscribeUniforms === "function") {
            const seenCodes: Array<number> = []
            const sub = subscribeUniforms((g) => {
              if (typeof g.themeCode === "number") seenCodes.push(g.themeCode)
            })
            applyColorTheme("arcade", { persist: false })
            applyColorTheme("psionic", { persist: false })
            applyColorTheme("darklit", { persist: false })
            if (typeof sub === "function") sub()
            else if (isRecord(sub) && typeof sub.dispose === "function") sub.dispose()
            if (seenCodes.length > 0) {
              expect(seenCodes).toContain(1)
              expect(seenCodes).toContain(2)
              expect(seenCodes[seenCodes.length - 1]).toBe(0)
            }
          }
        } finally {
          applyColorTheme("darklit", { persist: false })
          unsub()
          if (!hadWindow) delete hostGlobal.window
          else hostGlobal.window = prevWindow
          resetUiStoragePortForTests()
        }
      }
    )
  })

  describe("2. scripts/vite-plugin-coax-wgsl.mjs .coax -> .wgsl & < 50 ms warm transform (SPEC.md §2.5)", () => {
    it.skipIf(
      !STRICT_WAVE1_GATE &&
        (!fs.existsSync(VITE_PLUGIN_COAX_WGSL_FILE) || !fs.existsSync(ORB_COAX_SHADER_FILE))
    )(
      "compiles checked .coax shaders to zero-hex WGSL, passes CPU coax test, and transforms warm in < 50 ms",
      async () => {
        expect(fs.existsSync(VITE_PLUGIN_COAX_WGSL_FILE)).toBe(true)
        expect(fs.existsSync(ORB_COAX_SHADER_FILE)).toBe(true)
        expect(fs.existsSync(WAVEFORM_COAX_SHADER_FILE)).toBe(true)
        expect(fs.existsSync(ORB_GENERATED_WGSL_FILE)).toBe(true)
        expect(fs.existsSync(WAVEFORM_GENERATED_WGSL_FILE)).toBe(true)

        // 1. CPU #test / #forall shader numerical & bounds proofs
        for (const coaxShader of [ORB_COAX_SHADER_FILE, WAVEFORM_COAX_SHADER_FILE]) {
          const res = spawnSync(COAX_BIN, ["test", coaxShader], {
            cwd: REPO_ROOT,
            encoding: "utf8",
            timeout: 45_000,
            env: { ...process.env, SSH_CONNECTION: "1" }
          })
          expect(res.status, res.stderr || res.stdout).toBe(0)
        }

        // 2. Generated WGSL artifacts have @vertex & @fragment and zero hardcoded #rrggbb colors
        for (const wgslPath of [ORB_GENERATED_WGSL_FILE, WAVEFORM_GENERATED_WGSL_FILE]) {
          const wgsl = fs.readFileSync(wgslPath, "utf8")
          expect(wgsl).toContain("@vertex")
          expect(wgsl).toContain("@fragment")
          expect(wgsl).not.toMatch(/#[0-9a-fA-F]{6}\b/)
        }

        // 3. Exercise Vite plugin load/transform and verify < 50 ms warm transform budget
        const pluginMod = await importDynamic(VITE_PLUGIN_COAX_WGSL_FILE)
        const factory = (pluginMod.coaxWgslPlugin ??
          pluginMod.vitePluginCoaxWgsl ??
          pluginMod.default) as ((opts?: UnknownRecord) => UnknownRecord) | undefined
        expect(typeof factory).toBe("function")
        if (typeof factory !== "function") return

        const plugin = factory({ root: REPO_ROOT })
        expect(typeof plugin.name).toBe("string")

        const queryId = `${ORB_COAX_SHADER_FILE}?wgsl`
        const rawSource = fs.readFileSync(ORB_COAX_SHADER_FILE, "utf8")

        const invokePluginCompile = async (): Promise<string> => {
          if (typeof pluginMod.compileCoaxWgsl === "function") {
            const out = await (pluginMod.compileCoaxWgsl as (file: string) => Promise<unknown> | unknown)(
              ORB_COAX_SHADER_FILE
            )
            return typeof out === "string" ? out : JSON.stringify(out)
          }
          const resolveHook = (hook: unknown): ((...args: Array<unknown>) => unknown) | undefined => {
            if (typeof hook === "function") return hook as (...args: Array<unknown>) => unknown
            if (isRecord(hook) && typeof hook.handler === "function") {
              return hook.handler as (...args: Array<unknown>) => unknown
            }
            return undefined
          }
          const loadFn = resolveHook(plugin.load)
          if (loadFn !== undefined) {
            const loaded = await loadFn.call({ addWatchFile: () => {} }, queryId)
            if (typeof loaded === "string") return loaded
            if (isRecord(loaded) && typeof loaded.code === "string") return loaded.code
          }
          const transformFn = resolveHook(plugin.transform)
          if (transformFn !== undefined) {
            const transformed = await transformFn.call(
              { addWatchFile: () => {} },
              rawSource,
              queryId
            )
            if (typeof transformed === "string") return transformed
            if (isRecord(transformed) && typeof transformed.code === "string") return transformed.code
          }
          throw new Error("Expected vite-plugin-coax-wgsl.mjs to expose load, transform, or compileCoaxWgsl")
        }

        // Cold prime
        const coldOutput = await invokePluginCompile()
        expect(coldOutput).toContain("@vertex")
        expect(coldOutput).toContain("@fragment")

        // Warm transform budget: median of 3 warm invocations must be < 50 ms
        const samplesMs: Array<number> = []
        for (let i = 0; i < 3; i += 1) {
          const t0 = performance.now()
          const warmOut = await invokePluginCompile()
          samplesMs.push(performance.now() - t0)
          expect(warmOut.length).toBeGreaterThan(32)
        }
        samplesMs.sort((a, b) => a - b)
        const medianWarmMs = samplesMs[1] ?? samplesMs[0] ?? 0
        expect(medianWarmMs).toBeLessThan(50)
      }
    )
  })

  describe("3. GpuCanvas / GpuSurfaceController reduced-motion fallback, 0-watt pause & device.lost recovery (SPEC.md §2.5)", () => {
    it.skipIf(
      !STRICT_WAVE1_GATE &&
        (!fs.existsSync(GPU_CANVAS_FILE) ||
          !fs.existsSync(GPU_SURFACE_CONTROLLER_FILE) ||
          !fs.existsSync(GPU_DEVICE_SERVICE_FILE))
    )(
      "renders accessible reduced-motion fallbacks, pauses within 1 frame off-screen/hidden, and recovers from GPUDevice.lost",
      async () => {
        expect(fs.existsSync(GPU_CANVAS_FILE)).toBe(true)
        expect(fs.existsSync(GPU_SURFACE_CONTROLLER_FILE)).toBe(true)
        expect(fs.existsSync(GPU_DEVICE_SERVICE_FILE)).toBe(true)

        const uiMod = await importDynamic(path.join(UI_ROOT, "src/index.ts"))
        const gpuCanvasMod = await importDynamic(GPU_CANVAS_FILE)
        const controllerMod = await importDynamic(GPU_SURFACE_CONTROLLER_FILE)
        const deviceMod = await importDynamic(GPU_DEVICE_SERVICE_FILE)

        const GpuCanvasFn = (uiMod.GpuCanvas ?? gpuCanvasMod.GpuCanvas) as
          | ((h: unknown, opts: UnknownRecord) => unknown)
          | undefined
        const PresenceOrbFn = uiMod.PresenceOrb as
          | ((h: unknown, opts?: UnknownRecord) => unknown)
          | undefined
        const VoiceWaveformCanvasFn = uiMod.VoiceWaveformCanvas as
          | ((h: unknown, opts?: UnknownRecord) => unknown)
          | undefined

        expect(typeof GpuCanvasFn).toBe("function")
        expect(typeof PresenceOrbFn).toBe("function")
        expect(typeof VoiceWaveformCanvasFn).toBe("function")

        const sampleShader = {
          kind: "coax-wgsl-v1" as const,
          moduleId: "test/sample-orb",
          wgsl: fs.existsSync(ORB_GENERATED_WGSL_FILE)
            ? fs.readFileSync(ORB_GENERATED_WGSL_FILE, "utf8")
            : "@vertex fn vs() -> @builtin(position) vec4f { return vec4f(0.0); } @fragment fn fs() -> @location(0) vec4f { return vec4f(0.0); }",
          vertexEntry: "orb_vs",
          fragmentEntry: "orb_fs",
          uniformBytes: 192
        }

        // 1. SSR / non-WebGPU / reduced-motion static DOM fallback & ARIA discipline
        if (typeof GpuCanvasFn === "function") {
          const decorativeHtml = await renderView(
            (h) =>
              GpuCanvasFn(h, {
                decorative: true,
                redraw: "on-change",
                shader: sampleShader,
                fallback: h.span.attr("data-fallback-ring", "still").children()
              }) as ReturnType<typeof h.div>
          )
          expect(decorativeHtml).toContain('data-fallback-ring="still"')
          expect(visibleText(decorativeHtml)).toBe("")

          const labeledHtml = await renderView(
            (h) =>
              GpuCanvasFn(h, {
                label: "Voice waveform",
                redraw: "animated",
                shader: sampleShader,
                fallback: h.span.attr("data-waveform-static", "1").children()
              }) as ReturnType<typeof h.div>
          )
          expect(labeledHtml).toContain("Voice waveform")
          expect(labeledHtml).toContain('data-waveform-static="1"')
        }

        if (typeof PresenceOrbFn === "function") {
          const orbGpuHtml = await renderView(
            (h) => PresenceOrbFn(h, { state: "listening", level: 0.6, gpu: true }) as ReturnType<typeof h.div>
          )
          expect(orbGpuHtml).toContain('role="status"')
          expect(orbGpuHtml).toContain('aria-live="polite"')
          expect(orbGpuHtml).toContain(">Listening<")
          expect(visibleText(orbGpuHtml)).toBe("")
        }

        if (typeof VoiceWaveformCanvasFn === "function") {
          const waveHtml = await renderView(
            (h) => VoiceWaveformCanvasFn(h, { active: false }) as ReturnType<typeof h.div>
          )
          expect(visibleText(waveHtml)).toBe("")
        }

        // 2. Lifecycle contract: reduced-motion static mode & <= 1-frame off-screen / visibility pause
        const makeController = (controllerMod.createGpuSurfaceController ??
          controllerMod.makeGpuSurfaceController ??
          controllerMod.GpuSurfaceController) as ((opts: UnknownRecord) => unknown) | undefined

        if (typeof makeController === "function") {
          let framesRendered = 0
          let rafQueue: Array<(ts: number) => void> = []
          const flushRaf = (ts: number) => {
            const batch = rafQueue
            rafQueue = []
            for (const cb of batch) cb(ts)
          }

          // Case A: prefers-reduced-motion: reduce -> 0 animated RAF loop frames
          const reducedCtrl = instantiateSurfaceController(makeController, {
            redraw: "animated",
            reducedMotion: true,
            requestFrame: (cb: (ts: number) => void) => {
              rafQueue.push(cb)
              return rafQueue.length
            },
            cancelFrame: () => {
              rafQueue = []
            },
            onFrame: () => {
              framesRendered += 1
            }
          })

          flushRaf(16)
          flushRaf(32)
          if (typeof reducedCtrl.reducedMotionFallbackActive === "boolean") {
            expect(reducedCtrl.reducedMotionFallbackActive).toBe(true)
          }
          expect(framesRendered).toBeLessThanOrEqual(1)
          if (typeof reducedCtrl.dispose === "function") reducedCtrl.dispose()
          if (typeof reducedCtrl.destroy === "function") reducedCtrl.destroy()

          // Case B: Off-screen IntersectionObserver & hidden document visibility pause within <= 1 frame
          framesRendered = 0
          rafQueue = []
          const animCtrl = instantiateSurfaceController(makeController, {
            redraw: "animated",
            reducedMotion: false,
            requestFrame: (cb: (ts: number) => void) => {
              rafQueue.push(cb)
              return rafQueue.length
            },
            cancelFrame: () => {
              rafQueue = []
            },
            onFrame: () => {
              framesRendered += 1
            }
          })

          const setIntersecting = (animCtrl.setIntersecting ??
            animCtrl.onIntersectionChange ??
            animCtrl.setVisible) as ((visible: boolean) => void) | undefined
          const setDocVisible = (animCtrl.setDocumentVisible ??
            animCtrl.onVisibilityChange) as ((visible: boolean) => void) | undefined

          if (typeof animCtrl.start === "function") animCtrl.start()
          flushRaf(16)

          if (typeof setIntersecting === "function") {
            setIntersecting.call(animCtrl, false)
            const countAtPause = framesRendered
            flushRaf(32)
            flushRaf(48)
            expect(framesRendered - countAtPause).toBeLessThanOrEqual(1)

            setIntersecting.call(animCtrl, true)
          }

          if (typeof setDocVisible === "function") {
            setDocVisible.call(animCtrl, false)
            const countAtHide = framesRendered
            flushRaf(64)
            flushRaf(80)
            expect(framesRendered - countAtHide).toBeLessThanOrEqual(1)
          }

          if (typeof animCtrl.dispose === "function") animCtrl.dispose()
          if (typeof animCtrl.destroy === "function") animCtrl.destroy()
        }

        // 3. GPUDeviceService singleton acquisition & automatic device.lost pipeline re-hydration
        let requestDeviceCalls = 0
        let shaderCompilations = 0
        let triggerLost: ((info: { readonly reason: string; readonly message: string }) => void) | undefined

        const makeFakeGpu = () => ({
          getPreferredCanvasFormat: () => "bgra8unorm",
          requestAdapter: async () => ({
            requestDevice: async () => {
              requestDeviceCalls += 1
              const lost = new Promise<{ readonly reason: string; readonly message: string }>(
                (resolve) => {
                  triggerLost = resolve
                }
              )
              return {
                lost,
                destroy: () => {},
                createShaderModule: (desc: { readonly code: string }) => {
                  if (desc.code.length > 0) shaderCompilations += 1
                  return { getCompilationInfo: async () => ({ messages: [] }) }
                },
                createRenderPipeline: () => ({}),
                createRenderPipelineAsync: async () => ({}),
                createBuffer: () => ({ destroy: () => {} }),
                createBindGroupLayout: () => ({}),
                createPipelineLayout: () => ({}),
                createBindGroup: () => ({}),
                queue: { writeBuffer: () => {}, submit: () => {} }
              }
            }
          })
        })

        const fakeGpu = makeFakeGpu()
        const acquireOrManager = (deviceMod.createGpuDeviceManager ??
          deviceMod.makeGpuDeviceManager ??
          deviceMod.makeGpuDeviceService) as ((opts?: UnknownRecord) => unknown) | undefined

        if (typeof acquireOrManager === "function") {
          const rawMgr = acquireOrManager({ gpu: fakeGpu, navigatorGpu: fakeGpu })
          const mgr: UnknownRecord = isZeroRequirementEffect(rawMgr)
            ? await Effect.runPromise(Effect.scoped(rawMgr))
            : (rawMgr as UnknownRecord)

          const getOrCompile = (mgr.ensurePipeline ??
            mgr.getOrCreatePipeline ??
            mgr.registerShader ??
            mgr.acquireDevice ??
            mgr.getDevice) as ((arg?: unknown) => unknown) | undefined

          if (typeof getOrCompile === "function") {
            const first = getOrCompile.call(mgr, sampleShader)
            if (isZeroRequirementEffect(first)) {
              await Effect.runPromise(first)
            } else if (first instanceof Promise) {
              await first
            }
            expect(requestDeviceCalls).toBe(1)

            // Trigger simulated OS sleep/wake GPUDevice.lost and verify re-acquisition
            if (triggerLost !== undefined) {
              triggerLost({ reason: "unknown", message: "Simulated sleep/wake reset" })
              await new Promise<void>((resolve) => {
                setTimeout(resolve, 10)
              })
            }

            const second = getOrCompile.call(mgr, sampleShader)
            if (isZeroRequirementEffect(second)) {
              await Effect.runPromise(second)
            } else if (second instanceof Promise) {
              await second
            }
            expect(requestDeviceCalls).toBeGreaterThanOrEqual(2)
            if (shaderCompilations > 0) {
              expect(shaderCompilations).toBeGreaterThanOrEqual(2)
            }
          }
        }
      }
    )

    it('dispatches "oa:gpu-shader-compilation" with synchronous UTF-8 SHA-256 and errorMessage === firstError on valid and failing WGSL modules', async () => {
      const validWgsl =
        "// multi-byte UTF-8 comment Ω 🚀\n@vertex fn vs_main() -> @builtin(position) vec4<f32> { return vec4<f32>(0.0); }\n@fragment fn fs_main() -> @location(0) vec4<f32> { return vec4<f32>(0.0, 0.7, 0.8, 1.0); }\n"
      const brokenWgsl =
        "@vertex fn vs_main() -> @builtin(position) vec4<f32> { let broken = ; }\n@fragment fn fs_main() -> @location(0) vec4<f32> { return vec4<f32>(1.0); }\n"

      expect(sha256HexUtf8("")).toBe(createHash("sha256").update("", "utf8").digest("hex"))
      expect(sha256HexUtf8(validWgsl)).toBe(
        createHash("sha256").update(validWgsl, "utf8").digest("hex")
      )
      expect(sha256HexUtf8(brokenWgsl)).toBe(
        createHash("sha256").update(brokenWgsl, "utf8").digest("hex")
      )

      const prevWindowDesc = Object.getOwnPropertyDescriptor(globalThis, "window")
      const winTarget =
        typeof globalThis.window !== "undefined" ? globalThis.window : new EventTarget()
      if (prevWindowDesc === undefined) {
        Object.defineProperty(globalThis, "window", {
          value: winTarget,
          configurable: true,
          writable: true
        })
      }

      const capturedEvents: GpuShaderCompilationEventDetail[] = []
      const onCompile = (event: Event) => {
        if (event instanceof CustomEvent && event.detail) {
          capturedEvents.push(event.detail as GpuShaderCompilationEventDetail)
        }
      }
      winTarget.addEventListener("oa:gpu-shader-compilation", onCompile)

      const mgr = createGpuDeviceManager({
        gpu: {
          getPreferredCanvasFormat: () => "bgra8unorm",
          requestAdapter: async () => ({
            requestDevice: async () => ({
              destroy: () => {},
              createShaderModule: (desc) => ({
                getCompilationInfo: async () =>
                  desc.code.includes("let broken = ;")
                    ? {
                        messages: [
                          {
                            type: "error" as const,
                            lineNum: 1,
                            linePos: 62,
                            message: "expected expression for let declaration"
                          }
                        ]
                      }
                    : { messages: [] }
              }),
              createBindGroupLayout: () => ({}),
              createPipelineLayout: () => ({}),
              createRenderPipeline: () => ({}),
              createRenderPipelineAsync: async () => ({}),
              createBuffer: () => ({ destroy: () => {} }),
              createBindGroup: () => ({}),
              queue: { writeBuffer: () => {}, submit: () => {} }
            })
          })
        }
      })

      try {
        const okEntry = await mgr.ensurePipeline({
          kind: "coax-wgsl-v1",
          moduleId: "r8-valid-wgsl",
          wgsl: validWgsl,
          vertexEntry: "vs_main",
          fragmentEntry: "fs_main",
          uniformBytes: 192
        })
        expect(okEntry).not.toBeNull()

        const badEntry = await mgr.ensurePipeline({
          kind: "coax-wgsl-v1",
          moduleId: "r8-broken-wgsl",
          wgsl: brokenWgsl,
          vertexEntry: "vs_main",
          fragmentEntry: "fs_main",
          uniformBytes: 192
        })
        expect(badEntry).toBeNull()

        const overrideDigest = "a".repeat(64)
        const overrideEntry = await mgr.ensurePipeline(
          {
            kind: "coax-wgsl-v1",
            moduleId: "r8-override-wgsl",
            wgsl: `${validWgsl}\n// override`,
            vertexEntry: "vs_main",
            fragmentEntry: "fs_main",
            uniformBytes: 192
          },
          { shaderSha256: overrideDigest }
        )
        expect(overrideEntry).not.toBeNull()

        expect(capturedEvents).toHaveLength(3)
        const [evValid, evBad, evOverride] = capturedEvents
        expect(evValid).toMatchObject({
          moduleId: "r8-valid-wgsl",
          ok: true,
          errorCount: 0,
          firstError: null,
          errorMessage: null,
          shaderSha256: createHash("sha256").update(validWgsl, "utf8").digest("hex")
        })
        expect(evValid?.errorMessage).toBe(evValid?.firstError)

        expect(evBad).toMatchObject({
          moduleId: "r8-broken-wgsl",
          ok: false,
          errorCount: 1,
          firstError: "expected expression for let declaration",
          errorMessage: "expected expression for let declaration",
          shaderSha256: createHash("sha256").update(brokenWgsl, "utf8").digest("hex")
        })
        expect(evBad?.errorMessage).toBe(evBad?.firstError)

        expect(evOverride?.shaderSha256).toBe(overrideDigest)
      } finally {
        winTarget.removeEventListener("oa:gpu-shader-compilation", onCompile)
        mgr.dispose()
        if (prevWindowDesc === undefined) {
          Reflect.deleteProperty(globalThis, "window")
        } else {
          Object.defineProperty(globalThis, "window", prevWindowDesc)
        }
      }
    })
  })
})
