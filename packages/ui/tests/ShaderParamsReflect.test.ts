import { spawnSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import {
  INSPECTOR_CARD_BULLET_WORDS,
  INSPECTOR_CARD_BULLETS,
  INSPECTOR_CARD_SUMMARY_WORDS,
  INSPECTOR_CARD_WORDS
} from "../src/InspectorCard.ts"
import { countWords } from "../src/WordBudget.ts"
import {
  buildShaderInspectorCardOptions,
  CPU_RASTER_MAX_ITERS,
  CPU_RASTER_SCENE,
  CPU_RASTER_THEME,
  createGoldenRasterSnapshot,
  encodeRgba8ToPng,
  fnv1a64,
  packShaderParamsIntoLE,
  packShaderParamsLE,
  reflectCoaxShaderParams,
  renderCpuReferenceRgba8,
  SHADER_PARAM_FLAG_NONE,
  SHADER_PARAM_FLAG_SNAP_STEP,
  SHADER_PARAM_KIND,
  type ShaderParamDesc
} from "../src/gpu/ShaderParamsReflect.ts"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const UI_ROOT = path.resolve(HERE, "..")
const REPO_ROOT = path.resolve(UI_ROOT, "../..")
const SHADERS_DIR = path.join(UI_ROOT, "src/gpu/shaders")
const COAX_BIN = path.join(REPO_ROOT, "vendor/coax/coax/bin/coax")

describe("Workstream 9: ShaderParamsReflect + CPU Reference Rasterizer (#15157)", () => {
  it("reflects @shader_param(...) and // @param annotations into typed ShaderControlDescriptor[]", () => {
    const src = `
      CustomFxUniforms :: struct {
        @shader_param(kind=float, min=1.0, max=3.0, step=0.5, default=2.0, label="Glow Gain", snap=true)
        glow_gain: f32;
        // @param mode kind=int min=-10 max=10 step=1 default=3 label="Blend Mode"
        mode: s32;
        @shader_param(kind=bool_u32, default=1, label="Scanlines")
        scanlines: u32;
        // @param anchor kind=vec2 min=-2 max=2 default=0.25 label="Focal Anchor"
        anchor: V2;
        @shader_param(kind=color_rgba, min=0, max=1, default=0.5, label="Rim Tint")
        rim_tint: V4;
      }
    `
    const schema = reflectCoaxShaderParams(src)
    expect(schema.structName).toBe("CustomFxUniforms")
    expect(schema.byteLength).toBe(48)
    expect(schema.params.map((p) => [p.name, p.kind, p.offsetBytes, p.byteSize])).toEqual([
      ["glow_gain", SHADER_PARAM_KIND.FLOAT, 0, 4],
      ["mode", SHADER_PARAM_KIND.INT, 4, 4],
      ["scanlines", SHADER_PARAM_KIND.BOOL_U32, 8, 4],
      ["anchor", SHADER_PARAM_KIND.VEC2, 16, 8],
      ["rim_tint", SHADER_PARAM_KIND.COLOR_RGBA, 32, 16]
    ])
    expect(schema.controls.map((c) => c.controlType)).toEqual([
      "slider",
      "integer",
      "toggle",
      "vec2",
      "color"
    ])
    expect(schema.params[0]!.flags).toBe(SHADER_PARAM_FLAG_SNAP_STEP)

    // Storybook InspectorCard descriptor bridge respects Darklit word budgets
    const card = buildShaderInspectorCardOptions(
      schema,
      { glow_gain: 2.5, mode: 4, scanlines: true },
      { actionLabel: "Reset" }
    )
    expect(card.bullets!.length).toBeLessThanOrEqual(INSPECTOR_CARD_BULLETS)
    for (const b of card.bullets!) {
      expect(countWords(b)).toBeLessThanOrEqual(INSPECTOR_CARD_BULLET_WORDS)
    }
    expect(countWords(card.summary ?? "")).toBeLessThanOrEqual(INSPECTOR_CARD_SUMMARY_WORDS)
    const totalWords = countWords(
      [card.name, ...(card.bullets ?? []), card.summary ?? "", card.action?.label ?? ""].join(" ")
    )
    expect(totalWords).toBeLessThanOrEqual(INSPECTOR_CARD_WORDS)
  })

  it("reflects all three shipped Coax shaders (presence-orb, voice-waveform, graph-bezier-ring)", () => {
    const orbSrc = fs.readFileSync(path.join(SHADERS_DIR, "presence-orb.coax"), "utf8")
    const orb = reflectCoaxShaderParams(orbSrc)
    expect(orb.structName).toBe("OrbUniforms")
    expect(orb.byteLength).toBe(32)
    expect(orb.params.map((p) => [p.name, p.offsetBytes])).toEqual([
      ["state_code", 0],
      ["audio_level", 4],
      ["dimmed_f32", 8],
      ["harmonic_phase", 12],
      ["diameter_px", 16],
      ["rim_sharpness", 20],
      ["breath_scale", 24],
      ["energy_gain", 28]
    ])
    expect(orb.params[0]!.enumOptions?.map((o) => o.label)).toEqual([
      "idle",
      "listening",
      "thinking",
      "speaking",
      "muted"
    ])
    expect(orb.params[1]!.minVal).toBe(0)
    expect(orb.params[1]!.maxVal).toBe(1)
    expect(orb.params[2]!.kind).toBe(SHADER_PARAM_KIND.BOOL_U32)

    const waveSrc = fs.readFileSync(path.join(SHADERS_DIR, "voice-waveform.coax"), "utf8")
    const wave = reflectCoaxShaderParams(waveSrc)
    expect(wave.structName).toBe("WaveformUniforms")
    expect(wave.byteLength).toBe(32)
    expect(wave.params.map((p) => p.name)).toEqual([
      "bar_count",
      "rms_level",
      "state_code",
      "scroll_phase",
      "gap_ratio",
      "min_bar_height",
      "dimmed_f32",
      "gain"
    ])
    expect(wave.params[0]!.minVal).toBe(8)
    expect(wave.params[0]!.maxVal).toBe(128)
    expect(wave.params[4]!.minVal).toBe(0.1)
    expect(wave.params[4]!.maxVal).toBe(0.6)

    const graphSrc = fs.readFileSync(path.join(SHADERS_DIR, "graph-bezier-ring.coax"), "utf8")
    const graph = reflectCoaxShaderParams(graphSrc)
    expect(graph.structName).toBe("GraphLayerUniforms")
    expect(graph.byteLength).toBe(32)
    expect(graph.params[4]!.name).toBe("zoom")
    expect(graph.params[4]!.defaultVal).toBe(1)
  })

  it("packs LE uniforms byte-for-byte identically to shader_params.coax with NaN/Inf fallback, clamping, and overflow refusal", () => {
    const descs: readonly ShaderParamDesc[] = [
      {
        name: "gain",
        label: "Gain",
        structName: "Test",
        fieldName: "gain",
        kind: SHADER_PARAM_KIND.FLOAT,
        offsetBytes: 0,
        byteSize: 4,
        alignBytes: 4,
        minVal: 1.0,
        maxVal: 3.0,
        stepVal: 0.5,
        defaultVal: 2.0,
        flags: SHADER_PARAM_FLAG_SNAP_STEP
      },
      {
        name: "mode",
        label: "Mode",
        structName: "Test",
        fieldName: "mode",
        kind: SHADER_PARAM_KIND.INT,
        offsetBytes: 4,
        byteSize: 4,
        alignBytes: 4,
        minVal: -10.0,
        maxVal: 10.0,
        stepVal: 1.0,
        defaultVal: 3.0,
        flags: SHADER_PARAM_FLAG_NONE
      },
      {
        name: "enabled",
        label: "Enabled",
        structName: "Test",
        fieldName: "enabled",
        kind: SHADER_PARAM_KIND.BOOL_U32,
        offsetBytes: 8,
        byteSize: 4,
        alignBytes: 4,
        minVal: 0.0,
        maxVal: 1.0,
        stepVal: 1.0,
        defaultVal: 1.0,
        flags: SHADER_PARAM_FLAG_NONE
      },
      {
        name: "anchor",
        label: "Anchor",
        structName: "Test",
        fieldName: "anchor",
        kind: SHADER_PARAM_KIND.VEC2,
        offsetBytes: 16,
        byteSize: 8,
        alignBytes: 8,
        minVal: -2.0,
        maxVal: 2.0,
        stepVal: 0.0,
        defaultVal: 0.25,
        flags: SHADER_PARAM_FLAG_NONE
      },
      {
        name: "tint",
        label: "Tint",
        structName: "Test",
        fieldName: "tint",
        kind: SHADER_PARAM_KIND.COLOR_RGBA,
        offsetBytes: 32,
        byteSize: 16,
        alignBytes: 16,
        minVal: 0.0,
        maxVal: 1.0,
        stepVal: 0.0,
        defaultVal: 0.5,
        flags: SHADER_PARAM_FLAG_NONE
      }
    ]

    // Exact test vector from `runtime/local/ui/ui3d/shader_params.coax`
    const packed = packShaderParamsLE(
      descs,
      [1.63, -3.7, 0.5, -5.0, -0.0, 0.25, 1.5, 0.625, 0.75],
      48
    )
    const dv = new DataView(packed.buffer)
    // 1.5f32 = 0x3FC00000 -> LE: 00 00 C0 3F
    expect([...packed.subarray(0, 4)]).toEqual([0x00, 0x00, 0xc0, 0x3f])
    // -4i32 = 0xFFFFFFFC -> LE: FC FF FF FF
    expect([...packed.subarray(4, 8)]).toEqual([0xfc, 0xff, 0xff, 0xff])
    expect(dv.getUint32(8, true)).toBe(1)
    expect(dv.getFloat32(16, true)).toBe(-2.0)
    // -0.0 flushed to canonical +0.0 (0x00000000, not 0x80000000)
    expect(dv.getUint32(20, true)).toBe(0)
    expect(dv.getFloat32(32, true)).toBe(0.25)
    expect(dv.getFloat32(36, true)).toBe(1.0)
    expect(dv.getFloat32(40, true)).toBe(0.625)
    expect(dv.getFloat32(44, true)).toBe(0.75)

    // NaN / +/-Infinity fallback to defaults (named-record form)
    const nanPacked = packShaderParamsLE(
      descs,
      {
        gain: Number.NaN,
        mode: Number.POSITIVE_INFINITY,
        enabled: Number.NaN,
        anchor: [Number.NEGATIVE_INFINITY, Number.NaN],
        tint: [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 0.125]
      },
      48
    )
    const nanDv = new DataView(nanPacked.buffer)
    expect(nanDv.getFloat32(0, true)).toBe(2.0)
    expect(nanDv.getInt32(4, true)).toBe(3)
    expect(nanDv.getUint32(8, true)).toBe(1)
    expect(nanDv.getFloat32(16, true)).toBe(0.25)
    expect(nanDv.getFloat32(20, true)).toBe(0.25)
    expect(nanDv.getFloat32(32, true)).toBe(0.5)
    expect(nanDv.getFloat32(44, true)).toBe(0.125)

    // Atomic overflow & alignment refusal without mutating dst
    const small = new Uint8Array(28)
    small[0] = 0x5a
    expect(packShaderParamsIntoLE(descs, [1.5, 0, 1, 0, 0, 0, 0, 0, 1], small)).toBe(0)
    expect(small[0]).toBe(0x5a)

    const misaligned: ShaderParamDesc = { ...descs[3]!, offsetBytes: 4 }
    const okBuf = new Uint8Array(32)
    expect(packShaderParamsIntoLE([misaligned], [0, 0], okBuf)).toBe(0)
  })

  it("renders deterministic CPU reference frames, enforces CPU_RASTER_MAX_ITERS=256, and emits valid golden PNGs", () => {
    const snapA = createGoldenRasterSnapshot({
      sceneId: CPU_RASTER_SCENE.PRESENCE_ORB,
      width: 16,
      height: 16,
      maxIters: 4,
      timeSec: 1.25,
      energy: 0.65,
      reducedMotion: false,
      themeCode: CPU_RASTER_THEME.PSIONIC
    })
    const snapB = createGoldenRasterSnapshot({
      sceneId: CPU_RASTER_SCENE.PRESENCE_ORB,
      width: 16,
      height: 16,
      maxIters: 4,
      timeSec: 1.25,
      energy: 0.65,
      reducedMotion: false,
      themeCode: CPU_RASTER_THEME.PSIONIC
    })

    // Bit-exact determinism across repeated runs AND bit-for-bit parity with `cpu_raster.coax`
    expect(snapA.receipt.pixelsWritten).toBe(256)
    expect(snapA.receipt.itersCapped).toBe(0)
    expect(snapA.receipt.fnv1aHash).toBe(2005584781135862441n)
    expect(snapA.pixelHashHex).toBe(snapB.pixelHashHex)
    expect(snapA.pngHashHex).toBe(snapB.pngHashHex)
    expect(fnv1a64(snapA.rgba8)).toBe(snapA.receipt.fnv1aHash)
    // Verify PNG magic signature and IEND trailer
    expect([...snapA.pngBytes.subarray(0, 8)]).toEqual([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a
    ])
    expect(Buffer.from(snapA.pngBytes.subarray(12, 16)).toString("ascii")).toBe("IHDR")
    expect(
      Buffer.from(snapA.pngBytes.subarray(snapA.pngBytes.byteLength - 8, snapA.pngBytes.byteLength - 4)).toString("ascii")
    ).toBe("IEND")

    // Distinct scenes produce exact Coax-parity golden hashes
    const wave = renderCpuReferenceRgba8({
      sceneId: CPU_RASTER_SCENE.VOICE_WAVEFORM,
      width: 16,
      height: 16,
      maxIters: 4,
      timeSec: 0.75,
      energy: 0.8,
      themeCode: CPU_RASTER_THEME.ARCADE
    })
    const slab = renderCpuReferenceRgba8({
      sceneId: CPU_RASTER_SCENE.ROUNDED_SLAB,
      width: 16,
      height: 16,
      maxIters: 4,
      timeSec: 2.0,
      energy: 0.5,
      themeCode: CPU_RASTER_THEME.DARKLIT
    })
    expect(wave.fnv1aHash).toBe(8278286484899142445n)
    expect(slab.fnv1aHash).toBe(958633656046361210n)

    // Reduced-motion stability across time (exact Coax-parity golden hashes)
    const rmGolden = [8102280637806647797n, 17060042324385873357n, 17208394833742275697n] as const
    for (const sc of [
      CPU_RASTER_SCENE.PRESENCE_ORB,
      CPU_RASTER_SCENE.VOICE_WAVEFORM,
      CPU_RASTER_SCENE.ROUNDED_SLAB
    ]) {
      const r0 = renderCpuReferenceRgba8({
        sceneId: sc,
        width: 8,
        height: 8,
        timeSec: 0,
        energy: 0.6,
        reducedMotion: true
      })
      const r9 = renderCpuReferenceRgba8({
        sceneId: sc,
        width: 8,
        height: 8,
        timeSec: 9.5,
        energy: 0.6,
        reducedMotion: true
      })
      expect(r0.fnv1aHash).toBe(rmGolden[sc])
      expect(r0.fnv1aHash).toBe(r9.fnv1aHash)
      expect(r0.itersCapped).toBe(0)
    }

    // Loop-budget cap enforcement at exact CPU_RASTER_MAX_ITERS (256) boundary
    const r256 = renderCpuReferenceRgba8({
      sceneId: CPU_RASTER_SCENE.PRESENCE_ORB,
      width: 4,
      height: 4,
      maxIters: CPU_RASTER_MAX_ITERS,
      timeSec: 0.5,
      energy: 0.7
    })
    const r257 = renderCpuReferenceRgba8({
      sceneId: CPU_RASTER_SCENE.PRESENCE_ORB,
      width: 4,
      height: 4,
      maxIters: CPU_RASTER_MAX_ITERS + 1,
      timeSec: 0.5,
      energy: 0.7
    })
    expect(r256.itersCapped).toBe(0)
    expect(r257.itersCapped).toBe(16)
    expect(r256.fnv1aHash).toBe(r257.fnv1aHash)

    expect(() => encodeRgba8ToPng(4, 4, new Uint8Array(10))).toThrow()
  })

  it("passes `./vendor/coax/coax/bin/coax test` on both shader_params.coax and cpu_raster.coax", () => {
    expect(fs.existsSync(COAX_BIN), `Expected Coax binary at ${COAX_BIN}`).toBe(true)
    for (const rel of [
      "runtime/local/ui/ui3d/shader_params.coax",
      "runtime/local/ui/ui3d/cpu_raster.coax"
    ]) {
      const res = spawnSync(COAX_BIN, ["test", rel], {
        cwd: REPO_ROOT,
        encoding: "utf8"
      })
      expect(res.status, `${rel} coax test failed:\n${res.stdout}\n${res.stderr}`).toBe(0)
      expect(res.stdout).toContain("0 failed")
    }
  })
})
