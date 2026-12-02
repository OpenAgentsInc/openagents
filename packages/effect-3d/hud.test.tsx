/** @jsxImportSource @openagentsinc/effect-3d */
import { Effect, Layer } from "effect"
import { describe, expect, it } from "vitest"
import {
  BoxGeometry,
  BrowserCanvasLayer,
  BrowserWebGpuLayer,
  GRID_CYAN_ACCENT_THEME,
  GRID_MONOCHROME_THEME,
  GpuBackend,
  HUD_ACCENT_B,
  HUD_ACCENT_G,
  HUD_ACCENT_R,
  HUD_ARM,
  HUD_ARM_DOWN,
  HUD_CUT_BUTTON,
  HUD_CUT_CARD,
  HUD_CUT_PANEL,
  HUD_GREY_DIM,
  HUD_GREY_LIGHT,
  HUD_GREY_MID,
  HUD_GREY_WHITE,
  HUD_OUTLINE,
  HUD_PANEL_BACK_ALPHA,
  HUD_QUAD_FLOATS,
  HUD_QUAD_WGSL,
  HUD_SIGHT_FADE_SEC,
  HUD_SIGHT_HOLD_FRAMES,
  MSDF_ATLAS_HEIGHT,
  MSDF_ATLAS_PX_RANGE,
  MSDF_ATLAS_WIDTH,
  NativeHeadlessGpuLayer,
  World,
  createCalloutSight,
  createHudTrail,
  decodeHudQuadKind,
  drawAdvisoryBanner,
  drawHudFrame,
  drawHudText,
  drawLeaderCallout,
  drawReticle,
  drawSegmentedMeter,
  drawTelemetryTrace,
  fitTextWithEllipsis,
  formatHudMetric,
  getDefaultMsdfAtlas,
  hudArcPoint,
  hudCut,
  hudFrameArm,
  hudFramePoint,
  hudFrameShortArm,
  hudSegmentCount,
  hudStatusLabel,
  hudThemeForMode,
  hudTone,
  isHudTrailBusy,
  layoutLeaderCallouts,
  mat4Create,
  mat4LookAt,
  mat4Multiply,
  mat4PerspectiveZO,
  measureText,
  measureTextWidth,
  projectWorldToScreen,
  sampleMsdfAtlasCoverage,
  snapHudTrail,
  stepAndRender,
  stepCalloutSight,
  stepHudTrail,
  validateWgslSource,
  type BrowserCanvasLike,
  type LeaderCalloutLayoutInput,
  type WebGpuNavigatorLike
} from "./index.ts"

interface HudMockWebGpuStats {
  readonly passes: Array<{ readonly label: string; readonly draws: Array<{ readonly verts: number; readonly instances: number }> }>
  readonly uploadedTextures: Array<{ readonly label: string; readonly width: number; readonly height: number }>
  readonly createdTextures: Set<string>
  readonly destroyedTextures: Set<string>
  readonly createdBuffers: Set<string>
  readonly destroyedBuffers: Set<string>
  readonly shaderErrors: Array<string>
  bindGroupCreates: number
}

const createHudMockWebGpu = (): {
  readonly gpu: WebGpuNavigatorLike
  readonly canvas: BrowserCanvasLike
  readonly stats: HudMockWebGpuStats
} => {
  const stats: HudMockWebGpuStats = {
    passes: [],
    uploadedTextures: [],
    createdTextures: new Set(),
    destroyedTextures: new Set(),
    createdBuffers: new Set(),
    destroyedBuffers: new Set(),
    shaderErrors: [],
    bindGroupCreates: 0
  }
  let bufSeq = 0
  let texSeq = 0
  const texLabels = new WeakMap<object, { readonly label: string; readonly width: number; readonly height: number }>()

  const gpu: WebGpuNavigatorLike = {
    getPreferredCanvasFormat: () => "bgra8unorm",
    requestAdapter: async () => ({
      requestDevice: async () => ({
        queue: {
          writeBuffer: () => {},
          writeTexture: (dest) => {
            const target = (dest as { readonly texture?: object }).texture
            const meta = target ? texLabels.get(target) : undefined
            if (meta) stats.uploadedTextures.push(meta)
          },
          submit: () => {}
        },
        createBuffer: (desc) => {
          const key = `${desc.label ?? "buf"}#${bufSeq++}`
          stats.createdBuffers.add(key)
          return {
            destroy: () => {
              stats.destroyedBuffers.add(key)
            }
          }
        },
        createTexture: (desc) => {
          const key = `${desc.label ?? "tex"}#${texSeq++}`
          stats.createdTextures.add(key)
          const size = desc.size as readonly [number, number]
          const tex = {
            createView: () => ({}),
            destroy: () => {
              stats.destroyedTextures.add(key)
            }
          }
          texLabels.set(tex, {
            label: desc.label ?? "tex",
            width: size[0] ?? 0,
            height: size[1] ?? 0
          })
          return tex
        },
        createSampler: () => ({}),
        createShaderModule: (desc) => {
          const diags = validateWgslSource(desc.label ?? "shader", desc.code)
          for (const d of diags) stats.shaderErrors.push(d)
          return {
            getCompilationInfo: async () => ({
              messages: diags.map((message) => ({ type: "error" as const, message }))
            })
          }
        },
        createRenderPipeline: () => ({
          getBindGroupLayout: () => ({})
        }),
        createBindGroup: () => {
          stats.bindGroupCreates += 1
          return {}
        },
        createCommandEncoder: () => ({
          beginRenderPass: (desc) => {
            const label = (desc as { readonly label?: string })?.label ?? "pass"
            const passRec = { label, draws: [] as Array<{ readonly verts: number; readonly instances: number }> }
            stats.passes.push(passRec)
            return {
              setPipeline: () => {},
              setBindGroup: () => {},
              setVertexBuffer: () => {},
              setIndexBuffer: () => {},
              draw: (vertexCount, instanceCount = 1) => {
                passRec.draws.push({ verts: vertexCount, instances: instanceCount })
              },
              drawIndexed: (indexCount, instanceCount = 1) => {
                passRec.draws.push({ verts: indexCount, instances: instanceCount })
              },
              end: () => {}
            }
          },
          finish: () => ({})
        }),
        destroy: () => {}
      })
    })
  }

  const canvas: BrowserCanvasLike = {
    width: 640,
    height: 480,
    getContext: (id) =>
      id === "webgpu"
        ? {
            configure: () => {},
            unconfigure: () => {},
            getCurrentTexture: () => ({
              createView: () => ({}),
              destroy: () => {}
            })
          }
        : null
  }

  return { gpu, canvas, stats }
}

describe("HUD Monochrome Tokens & Cut-Corner Geometry (hud-frame.coax parity)", () => {
  it("matches exact monochrome and Grid Cyan tokens from hud-frame.coax", () => {
    expect(HUD_GREY_WHITE).toBe(0.94)
    expect(HUD_GREY_LIGHT).toBe(0.78)
    expect(HUD_GREY_MID).toBe(0.6)
    expect(HUD_GREY_DIM).toBe(0.42)
    expect(HUD_OUTLINE).toBe(0.3)
    expect(HUD_ACCENT_R).toBe(0.216)
    expect(HUD_ACCENT_G).toBe(0.851)
    expect(HUD_ACCENT_B).toBe(0.851)
    expect(HUD_PANEL_BACK_ALPHA).toBe(0.72)

    // Pure monochrome mode: every RGBA token has R === G === B and accent collapses to WHITE 0.94
    const monoTokens = [
      GRID_MONOCHROME_THEME.void,
      GRID_MONOCHROME_THEME.panelBack,
      GRID_MONOCHROME_THEME.white,
      GRID_MONOCHROME_THEME.light,
      GRID_MONOCHROME_THEME.mid,
      GRID_MONOCHROME_THEME.dim,
      GRID_MONOCHROME_THEME.outline,
      GRID_MONOCHROME_THEME.accent,
      GRID_MONOCHROME_THEME.faultBg,
      GRID_MONOCHROME_THEME.faultFg
    ]
    for (const tok of monoTokens) {
      expect(tok[0]).toBe(tok[1])
      expect(tok[1]).toBe(tok[2])
    }
    expect(GRID_MONOCHROME_THEME.accent).toEqual([0.94, 0.94, 0.94, 1.0])
    expect(GRID_MONOCHROME_THEME.panelBack).toEqual([0, 0, 0, 0.72])
    expect(GRID_CYAN_ACCENT_THEME.accent).toEqual([0.216, 0.851, 0.851, 1.0])
    expect(hudThemeForMode("monochrome")).toBe(GRID_MONOCHROME_THEME)
    expect(hudThemeForMode("cyan")).toBe(GRID_CYAN_ACCENT_THEME)

    // Exact metaverse_hud_tone parity
    expect(hudTone(0)).toBe(0.94)
    expect(hudTone(1)).toBe(0.78)
    expect(hudTone(2)).toBe(0.6)
    expect(hudTone(3)).toBe(0.42)
    expect(hudTone(4)).toBe(0.216)
    expect(hudTone(5)).toBe(0.851)
    expect(hudTone(6)).toBe(0.851)
    expect(hudTone(-1)).toBe(0)
    expect(hudTone(7)).toBe(0)
  })

  it("matches exact 6-edge hudFramePoint, hudFrameArm, cuts, and hudSegmentCount math", () => {
    // Exact assertions from metaverse-engine/ui/hud-frame.coax:15-23
    const a = hudFramePoint(0, 0, 100, 40, 7, 0)
    const b = hudFramePoint(0, 0, 100, 40, 7, 6)
    expect(a).toEqual(b)
    expect(a).toEqual({ x: 0, y: 0 })

    const p = hudFramePoint(0, 0, 100, 40, 7, 1)
    const q = hudFramePoint(0, 0, 100, 40, 7, 2)
    expect(p).toEqual({ x: 93, y: 0 })
    expect(q).toEqual({ x: 100, y: 7 })

    const br = hudFramePoint(0, 0, 100, 40, 7, 3)
    expect(br).toEqual({ x: 100, y: 40 })

    const r = hudFramePoint(0, 0, 100, 40, 7, 4)
    const t = hudFramePoint(0, 0, 100, 40, 7, 5)
    expect(r).toEqual({ x: 7, y: 40 })
    expect(t).toEqual({ x: 0, y: 33 })
    expect(hudFramePoint(0, 0, 100, 40, 7, -1)).toEqual({ x: 0, y: 0 })
    expect(hudFramePoint(0, 0, 100, 40, 7, 7)).toEqual({ x: 0, y: 0 })

    // Exact corner arm bounds
    expect(HUD_ARM).toBe(22)
    expect(HUD_ARM_DOWN).toBe(0.6)
    expect(hudFrameArm(400, 1)).toBe(22)
    expect(hudFrameArm(40, 1)).toBe(10)
    expect(hudFrameArm(400, 2)).toBe(44)
    expect(hudFrameShortArm(400, 1)).toBeCloseTo(13.2, 5)

    // Standard cut presets
    expect(HUD_CUT_BUTTON).toBe(7)
    expect(HUD_CUT_PANEL).toBe(10)
    expect(HUD_CUT_CARD).toBe(12)
    expect(hudCut("button")).toBe(7)
    expect(hudCut("panel")).toBe(10)
    expect(hudCut("card")).toBe(12)

    // Exact hud_segment parity (metaverse-engine/ui/hud.coax:89-94)
    expect(hudSegmentCount(0, 20)).toBe(0)
    expect(hudSegmentCount(1, 20)).toBe(20)
    expect(hudSegmentCount(0.499, 20)).toBe(9)
    expect(hudSegmentCount(0.5, 20)).toBe(10)
    expect(hudSegmentCount(-1, 20)).toBe(0)
    expect(hudSegmentCount(2, 20)).toBe(20)
    expect(hudSegmentCount(Number.NaN, 20)).toBe(0)
    expect(hudSegmentCount(0.5, 0)).toBe(0)
    expect(hudSegmentCount(0.5, -1)).toBe(0)

    // Exact hud_arc_point parity
    const arc0 = hudArcPoint(100, 200, 40, 20, 0)
    const arc90 = hudArcPoint(100, 200, 40, 20, Math.PI * 0.5)
    expect(arc0).toEqual({ x: 140, y: 200 })
    expect(arc90.x).toBeCloseTo(100, 4)
    expect(arc90.y).toBeCloseTo(220, 4)
  })
})

describe("HudTrail (hud-style.coax / components/core/hud.coax parity) & Truthful Formatting", () => {
  it("holds 0.30s on drop, eases down in under 1s, resets hold on a second drop, and snaps trail up on rise", () => {
    const tr = createHudTrail()
    stepHudTrail(tr, 0.8, 0.016)
    expect(tr.fill).toBe(0.8)
    expect(tr.trail).toBe(0.8)
    expect(isHudTrailBusy(tr)).toBe(false)

    // 0.15s (9 frames at 60 Hz) after a drop to 0.5: fill eases down, trail holds at 0.8
    for (let i = 0; i < 9; i++) stepHudTrail(tr, 0.5, 1 / 60)
    expect(tr.fill).toBeLessThan(0.52)
    expect(tr.fill).toBeGreaterThanOrEqual(0.5)
    expect(tr.trail).toBe(0.8)
    expect(isHudTrailBusy(tr)).toBe(true)

    // 0.35s total (+12 frames): hold expired at 0.30s and trail has started catching up
    for (let i = 0; i < 12; i++) stepHudTrail(tr, 0.5, 1 / 60)
    expect(tr.fill).toBe(0.5)
    expect(tr.trail).toBeLessThan(0.8)
    expect(tr.trail).toBeGreaterThan(0.7)

    // Second drop to 0.4: resets 0.30s hold timer
    stepHudTrail(tr, 0.4, 1 / 60)
    const held = tr.trail
    for (let i = 0; i < 12; i++) stepHudTrail(tr, 0.4, 1 / 60)
    expect(tr.trail).toBe(held)

    // +1.0s (60 frames): catches up cleanly with no overshoot
    for (let i = 0; i < 60; i++) {
      stepHudTrail(tr, 0.4, 1 / 60)
      expect(tr.trail).toBeGreaterThanOrEqual(tr.fill)
      expect(tr.trail).toBeLessThanOrEqual(held)
    }
    expect(tr.trail).toBe(0.4)
    expect(tr.fill).toBe(0.4)
    expect(isHudTrailBusy(tr)).toBe(false)

    // Rising value moves trail up immediately while fill eases
    stepHudTrail(tr, 0.9, 1 / 60)
    expect(tr.trail).toBe(0.9)
    expect(tr.fill).toBeGreaterThan(0.4)
    expect(tr.fill).toBeLessThan(0.9)

    // Out-of-range, stalled dt, NaN, and snap
    stepHudTrail(tr, 7, 5)
    expect(tr.fill).toBe(1)
    expect(tr.trail).toBe(1)
    stepHudTrail(tr, Number.NaN, 0.016)
    expect(tr.goal).toBe(0)
    expect(tr.fill).toBeGreaterThanOrEqual(0)
    expect(tr.fill).toBeLessThanOrEqual(1)
    snapHudTrail(tr, 0.3)
    expect(tr.fill).toBe(0.3)
    expect(tr.trail).toBe(0.3)
  })

  it("never collapses stale, unknown, refused, or non-finite values to '0'", () => {
    expect(formatHudMetric(0, "stale", "tok/s")).toBe("STALE")
    expect(formatHudMetric(42.5, "stale", "ms")).toBe("STALE")
    expect(formatHudMetric(null, "unknown", "%")).toBe("N/A")
    expect(formatHudMetric(0, "unknown", "%")).toBe("N/A")
    expect(formatHudMetric(12, "refused", "GB")).toBe("REFUSED")
    expect(formatHudMetric(null, "ok", "ms")).toBe("N/A")
    expect(formatHudMetric(undefined, "ok", "ms")).toBe("N/A")
    expect(formatHudMetric(Number.NaN, "ok", "%")).toBe("N/A")
    expect(formatHudMetric(Number.POSITIVE_INFINITY, "ok", "%")).toBe("N/A")
    expect(hudStatusLabel("ok")).toBe("OK")
    expect(hudStatusLabel("stale")).toBe("STALE")
    expect(hudStatusLabel("unknown")).toBe("N/A")
    expect(hudStatusLabel("refused")).toBe("REFUSED")

    // Healthy finite metrics format crisply
    expect(formatHudMetric(72, "ok", "%")).toBe("72%")
    expect(formatHudMetric(42.56, "ok", "tok/s")).toBe("42.6 tok/s")
    expect(formatHudMetric(10, "ok", undefined, { prefix: "$", decimals: 2 })).toBe("$10.00")
    expect(formatHudMetric(-0, "ok", "ms")).toBe("0 ms")
  })
})

describe("Vector-Baked SDF/MSDF Text Engine (src/msdf-text.ts)", () => {
  it("bakes a complete deterministic ASCII 32–126 + technical symbols SDF atlas with zero cell bleed", () => {
    const atlas = getDefaultMsdfAtlas()
    expect(atlas.width).toBe(MSDF_ATLAS_WIDTH)
    expect(atlas.height).toBe(MSDF_ATLAS_HEIGHT)
    expect(atlas.pxRange).toBe(MSDF_ATLAS_PX_RANGE)
    expect(atlas.pixels.byteLength).toBe(MSDF_ATLAS_WIDTH * MSDF_ATLAS_HEIGHT * 4)

    // Verify full ASCII 32..126 coverage
    for (let cp = 32; cp <= 126; cp++) {
      const g = atlas.glyphs.get(cp)
      expect(g, `missing ASCII ${cp} (${String.fromCharCode(cp)})`).toBeDefined()
      if (cp !== 32) {
        expect(g!.hasInk).toBe(true)
        // Sample glyph cell at 16x16 (2-texel stride) and confirm solid positive SDF ink
        let maxCov = 0
        for (let sy = 0; sy <= 16; sy++) {
          for (let sx = 0; sx <= 16; sx++) {
            const u = g!.u0 + (g!.u1 - g!.u0) * (sx / 16)
            const v = g!.v0 + (g!.v1 - g!.v0) * (sy / 16)
            const cov = sampleMsdfAtlasCoverage(atlas, u, v, 4.0)
            if (cov > maxCov) maxCov = cov
          }
        }
        expect(maxCov, `glyph ${g!.char} should have solid ink`).toBeGreaterThan(0.8)
        // Four extreme corners of the cell are completely clear (zero neighbor bleed)
        expect(sampleMsdfAtlasCoverage(atlas, g!.u0, g!.v0, 4.0)).toBe(0)
        expect(sampleMsdfAtlasCoverage(atlas, g!.u1, g!.v0, 4.0)).toBe(0)
        expect(sampleMsdfAtlasCoverage(atlas, g!.u0, g!.v1, 4.0)).toBe(0)
        expect(sampleMsdfAtlasCoverage(atlas, g!.u1, g!.v1, 4.0)).toBe(0)
      }
    }

    // Verify all required technical symbols exist with ink
    const techSymbols = ["→", "←", "↑", "↓", "·", "•", "Δ", "‖", "×", "≥", "≤", "±", "°"]
    for (const sym of techSymbols) {
      const g = atlas.glyphs.get(sym.codePointAt(0)!)
      expect(g, `missing technical symbol ${sym}`).toBeDefined()
      expect(g!.hasInk).toBe(true)
    }
  })

  it("measures text linearly with tracking and fits text cleanly via fitTextWithEllipsis", () => {
    const m1 = measureText("GRID", 12, 0)
    const m2 = measureText("GRID", 24, 0)
    expect(m2.width).toBeCloseTo(m1.width * 2, 4)
    expect(m1.glyphCount).toBe(4)

    const tracked = measureText("GRID", 12, 0.12)
    // 3 inter-character gaps * 0.12 * 12 = 4.32 px extra
    expect(tracked.width - m1.width).toBeCloseTo(3 * 0.12 * 12, 4)
    expect(measureText("", 12).width).toBe(0)

    const full = "TELEMETRY INSTRUMENTATION CHANNEL 04"
    const fullW = measureTextWidth(full, 10, 0.08)
    expect(fitTextWithEllipsis(full, fullW + 1, 10, 0.08)).toBe(full)
    expect(fitTextWithEllipsis(full, 0, 10, 0.08)).toBe("")
    expect(fitTextWithEllipsis(full, 8, 10, 0.08)).toBe("") // narrower than "..."

    for (const maxW of [32, 48, 72, 110, 160, 220]) {
      const fitted = fitTextWithEllipsis(full, maxW, 10, 0.08)
      expect(fitted.endsWith("...")).toBe(true)
      expect(measureTextWidth(fitted, 10, 0.08)).toBeLessThanOrEqual(maxW + 1e-3)
    }
  })

  it("emits kind='glyph' quads into HudDrawList with atlas UV coordinates and pxRange", async () => {
    const out = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const world = yield* World
          const list = yield* world.createHudDrawList({ label: "text-test" })
          const res = drawHudText(list, "Δ 42.5 → OK", 20, 30, {
            sizePx: 14,
            tracking: 0.12,
            rgba: [0.94, 0.94, 0.94, 1]
          })
          const qCount = list.quadCount()
          const kinds: Array<string> = []
          const pxRanges: Array<number> = []
          for (let i = 0; i < qCount; i++) {
            const o = i * HUD_QUAD_FLOATS
            kinds.push(decodeHudQuadKind(list.quadData[o + 12]!))
            pxRanges.push(list.quadData[o + 14]!)
          }
          return { res, qCount, kinds, pxRanges }
        })
      ).pipe(Effect.provide(World.layer()))
    )

    // "Δ 42.5 → OK" has 11 chars, 3 spaces -> 8 ink-bearing glyph quads
    expect(out.res.quadsEmitted).toBe(8)
    expect(out.qCount).toBe(8)
    expect(out.kinds.every((k) => k === "glyph")).toBe(true)
    expect(out.pxRanges.every((r) => r === MSDF_ATLAS_PX_RANGE)).toBe(true)
  })
})

describe("LeaderCallout Sight Fade (hud-sight.coax) & Deterministic De-Overlap Solver", () => {
  it("fades callout visibility over 0.15s and suppresses single-frame occlusion flicker", () => {
    expect(HUD_SIGHT_FADE_SEC).toBe(0.15)
    expect(HUD_SIGHT_HOLD_FRAMES).toBe(2)

    const s = createCalloutSight()
    // First observation snaps immediately
    stepCalloutSight(s, true, 0.016)
    expect(s.shown).toBe(true)
    expect(s.alpha).toBe(1)

    // Single stray occlusion frame is ignored (hold = 2)
    stepCalloutSight(s, false, 0.016)
    expect(s.shown).toBe(true)
    expect(s.alpha).toBe(1)

    // Return to visible resets disagree count
    stepCalloutSight(s, true, 0.016)
    expect(s.disagreeCount).toBe(0)

    // Two consecutive occluded frames trigger fade-out over 0.15s
    stepCalloutSight(s, false, 0.016)
    expect(s.shown).toBe(true)
    stepCalloutSight(s, false, 0.075)
    expect(s.shown).toBe(false)
    expect(s.alpha).toBeCloseTo(0.5, 4)

    stepCalloutSight(s, false, 0.075)
    expect(s.alpha).toBe(0)

    // Two consecutive visible frames trigger fade-in over 0.15s
    stepCalloutSight(s, true, 0.016)
    expect(s.shown).toBe(false)
    stepCalloutSight(s, true, 0.075)
    expect(s.shown).toBe(true)
    expect(s.alpha).toBeCloseTo(0.5, 4)
    stepCalloutSight(s, true, 0.1)
    expect(s.alpha).toBe(1)
  })

  it("solves tightly clustered and edge-clamped callouts with zero pairwise box overlaps", () => {
    const assertNoOverlapsAndInBounds = (
      inputs: ReadonlyArray<LeaderCalloutLayoutInput>,
      vw: number,
      vh: number,
      margin: number,
      gap: number
    ) => {
      const placed = layoutLeaderCallouts(inputs, {
        viewportWidth: vw,
        viewportHeight: vh,
        margin,
        gap
      })
      expect(placed).toHaveLength(inputs.length)
      expect(placed.map((p) => p.id)).toEqual(inputs.map((i) => i.id))

      for (let i = 0; i < placed.length; i++) {
        const a = placed[i]!
        expect(a.boxX).toBeGreaterThanOrEqual(margin - 1e-3)
        expect(a.boxY).toBeGreaterThanOrEqual(margin - 1e-3)
        expect(a.boxX + a.width).toBeLessThanOrEqual(vw - margin + 1e-3)
        expect(a.boxY + a.height).toBeLessThanOrEqual(vh - margin + 1e-3)

        for (let j = i + 1; j < placed.length; j++) {
          const b = placed[j]!
          const overlapX = a.boxX < b.boxX + b.width + gap - 1e-3 && a.boxX + a.width + gap - 1e-3 > b.boxX
          const overlapY = a.boxY < b.boxY + b.height + gap - 1e-3 && a.boxY + a.height + gap - 1e-3 > b.boxY
          expect(overlapX && overlapY, `callout ${a.id} collided with ${b.id}`).toBe(false)
        }
      }
      return placed
    }

    // 1. 8 callouts projected onto the exact same screen coordinate
    const samePoint: Array<LeaderCalloutLayoutInput> = Array.from({ length: 8 }, (_, idx) => ({
      id: `node-${idx}`,
      anchorX: 320,
      anchorY: 240,
      width: 112,
      height: 30
    }))
    assertNoOverlapsAndInBounds(samePoint, 640, 480, 8, 6)

    // 2. 12 callouts clustered near the top-right viewport corner (forces left-flip + multi-column packing)
    const cornerCluster: Array<LeaderCalloutLayoutInput> = Array.from({ length: 12 }, (_, idx) => ({
      id: `corner-${idx}`,
      anchorX: 600 + (idx % 3) * 4,
      anchorY: 28 + (idx % 4) * 5,
      width: 116,
      height: 32
    }))
    assertNoOverlapsAndInBounds(cornerCluster, 640, 480, 8, 6)
  })
})

describe("HUD Widgets, WebGPU Shader Compilation, Pass 5 Draw Calls & Cross-Backend Rendering", () => {
  it("validates HUD_QUAD_WGSL with zero diagnostics and renders all 6 widgets in <= 3 HUD draw calls via BrowserWebGpuLayer", async () => {
    expect(validateWgslSource("HUD_QUAD_WGSL", HUD_QUAD_WGSL)).toEqual([])

    const { gpu, canvas, stats } = createHudMockWebGpu()
    const AppLayer = Layer.mergeAll(
      World.layer({ clearColor: [0, 0, 0, 1] }),
      BrowserWebGpuLayer(canvas, {
        width: 640,
        height: 480,
        vramBudgetBytes: 64 * 1024 * 1024,
        gpu
      })
    )

    const view = mat4Create()
    const proj = mat4Create()
    const vp = mat4Create()
    mat4LookAt(view, [0, 3.2, 7.8], [0, 0.8, 0], [0, 1, 0])
    mat4PerspectiveZO(proj, (46 * Math.PI) / 180, 640 / 480, 0.1, 100)
    mat4Multiply(vp, 0, proj, 0, view, 0)

    const projected = projectWorldToScreen([0, 1.2, 0], vp, 640, 480)
    expect(projected.visible).toBe(true)
    expect(projected.x).toBeCloseTo(320, 0)

    const trail = createHudTrail(0.82)
    stepHudTrail(trail, 0.56, 0.05)

    const res = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const world = yield* World
          const backend = yield* GpuBackend
          yield* world.registerGridPlane({ minorSpacing: 4, majorEvery: 6 })
          yield* (
            <scene clearColor={[0, 0, 0, 1]}>
              <camera position={[0, 3.2, 7.8]} target={[0, 0.8, 0]} fovYDegrees={46} />
              <box size={[1.4, 1.8, 1.4]} position={[0, 0.9, 0]} tint={[0.01, 0.01, 0.01, 1]} />
              <hudOverlay label="main-hud" maxQuads={2048} maxStrokes={4096}>
                <hudFrame
                  x={16}
                  y={16}
                  width={220}
                  height={62}
                  title="PRIMARY TELEMETRY"
                  statusChip="LIVE"
                  statusTone="accent"
                  active
                  theme={GRID_MONOCHROME_THEME}
                />
                <reticle
                  worldPos={[0, 1.2, 0]}
                  viewProj={vp}
                  viewport={{ width: 640, height: 480 }}
                  radius={26}
                  locked
                  label="NODE 01"
                  rangeText="RNG 7.9 M"
                  theme={GRID_MONOCHROME_THEME}
                />
                <telemetryTrace
                  x={16}
                  y={330}
                  width={230}
                  height={120}
                  primary={[24, 32, 38, 44, 41, 49, 53, 51, 58, 62]}
                  secondary={[14, 16, 15, 19, 18, 21, 19, 22, 20, 23]}
                  unit="tok/s"
                  primaryLabel="RATE"
                  secondaryLabel="LAT"
                  threshold={50}
                  theme={GRID_MONOCHROME_THEME}
                />
                <segmentedMeter
                  x={410}
                  y={340}
                  width={210}
                  height={32}
                  label="CAPACITY"
                  value={0.56}
                  trail={trail}
                  threshold={0.65}
                  theme={GRID_MONOCHROME_THEME}
                />
                <segmentedMeter
                  x={410}
                  y={384}
                  width={210}
                  height={32}
                  label="LINK CACHE"
                  value={0}
                  status="stale"
                  theme={GRID_MONOCHROME_THEME}
                />
                <leaderCallout
                  worldPos={[0, 2.0, 0]}
                  viewProj={vp}
                  viewport={{ width: 640, height: 480 }}
                  title="CORE STACK"
                  subtitle="48 SLOTS · NOMINAL"
                  valueText="62.0"
                  active
                  theme={GRID_MONOCHROME_THEME}
                />
                <advisoryBanner
                  x={390}
                  y={16}
                  width={234}
                  height={76}
                  title="FAULT ADVISORY"
                  detail="Channel 02 pressure ≥ 65%"
                  active
                  theme={GRID_MONOCHROME_THEME}
                />
              </hudOverlay>
            </scene>
          )

          // Glowing 3D wireframe edges
          const strokes = yield* world.createStrokeBatch({ label: "wire", maxSegments: 64 })
          strokes.writer.push3d([-0.7, 1.8, 0.7], [0.7, 1.8, 0.7], [0.94, 0.94, 0.94, 1], 1, 5, 2.0, 2.0, "solid")

          const frame1 = yield* stepAndRender(1 / 60)
          const bgAfterFrame1 = stats.bindGroupCreates
          const hudPass = stats.passes.find((p) => p.label === "effect-3d.pass5.hud-overlay")
          yield* stepAndRender(1 / 60)
          const bgAfterFrame2 = stats.bindGroupCreates
          const timings = backend.getFrameTimings()
          return { frame1, hudPass, bgAfterFrame1, bgAfterFrame2, timings }
        })
      ).pipe(Effect.provide(AppLayer))
    )

    // Zero WGSL compilation errors
    expect(stats.shaderErrors).toEqual([])
    // SDF/MSDF glyph atlas was uploaded to GPU texture
    expect(
      stats.uploadedTextures.some(
        (t) =>
          t.label === "effect-3d.hud-glyph-atlas" &&
          t.width === MSDF_ATLAS_WIDTH &&
          t.height === MSDF_ATLAS_HEIGHT
      )
    ).toBe(true)

    // Pass 5 executed in <= 3 HUD draw calls (1 batched quad draw + 1 batched 2D stroke draw = 2!)
    expect(res.hudPass).toBeDefined()
    expect(res.hudPass!.draws.length).toBeGreaterThanOrEqual(2)
    expect(res.hudPass!.draws.length).toBeLessThanOrEqual(3)
    expect(res.timings.hudQuads).toBeGreaterThan(80)
    expect(res.bgAfterFrame2).toBe(res.bgAfterFrame1)

    // Zero GPU resource leaks on Scope teardown
    expect(stats.destroyedTextures.size).toBe(stats.createdTextures.size)
    expect(stats.destroyedBuffers.size).toBe(stats.createdBuffers.size)
  })

  it("renders crisp monochrome HUD frames, MSDF glyphs, and non-zero status badges in Software and Canvas2D fallback", async () => {
    const runBackend = async (kind: "software" | "canvas2d", cyanMode: boolean) => {
      let puts = 0
      const mockCanvas: BrowserCanvasLike = {
        width: 320,
        height: 220,
        getContext: (id) =>
          id === "2d"
            ? {
                createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
                putImageData: () => {
                  puts += 1
                }
              }
            : null
      }
      const gpuLayer =
        kind === "software"
          ? NativeHeadlessGpuLayer({ width: 320, height: 220 })
          : BrowserCanvasLayer(mockCanvas, { width: 320, height: 220 })

      const theme = cyanMode ? GRID_CYAN_ACCENT_THEME : GRID_MONOCHROME_THEME
      const res = await Effect.runPromise(
        Effect.gen(function* () {
          const world = yield* World
          const gpu = yield* GpuBackend
          const inside = yield* Effect.scoped(
            Effect.gen(function* () {
              yield* world.setClearColor([0, 0, 0, 1])
              const geom = yield* gpu.uploadGeometry(BoxGeometry.create(1.2, 1.2, 1.2))
              yield* world.spawnScoped({
                transform: { position: [0, 0, 0] },
                mesh: { geometryHandleId: geom.id, shaderHandleId: 0, tint: [0.05, 0.05, 0.05, 1] }
              })
              const hud = yield* world.createHudDrawList({
                label: "hud-all",
                maxQuads: 2048,
                maxStrokes: 4096
              })

              drawHudFrame(hud, {
                x: 8,
                y: 8,
                width: 180,
                height: 52,
                title: "STATUS MONITOR",
                statusChip: "OK",
                active: true,
                theme
              })
              drawReticle(hud, { x: 256, y: 60, radius: 22, locked: true, label: "TGT", theme })
              drawTelemetryTrace(hud, {
                x: 8,
                y: 120,
                width: 144,
                height: 88,
                primary: [10, 22, 34, 28, 45, 58, 52, 66],
                secondary: [8, 12, 14, 15, 18, 19, 20, 21],
                unit: "ms",
                primaryLabel: "SIG",
                theme
              })
              drawSegmentedMeter(hud, {
                x: 164,
                y: 124,
                width: 146,
                height: 28,
                label: "FILL",
                value: 0.75,
                threshold: 0.65,
                theme
              })
              drawSegmentedMeter(hud, {
                x: 164,
                y: 160,
                width: 56,
                height: 54,
                label: "RAD",
                value: 0.5,
                orientation: "radial",
                theme
              })
              drawLeaderCallout(hud, {
                anchorX: 256,
                anchorY: 60,
                viewport: { width: 320, height: 220 },
                title: "ANCHOR",
                valueText: "1.2",
                theme
              })
              drawAdvisoryBanner(hud, {
                x: 226,
                y: 150,
                width: 88,
                height: 62,
                title: "REFUSED",
                detail: "Denied",
                active: true,
                theme
              })

              const frame = yield* stepAndRender(1 / 60)
              const pixels = yield* gpu.readbackRgba()
              return { frame, pixels, quadCount: hud.quadCount(), strokeCount: hud.strokeCount() }
            })
          )
          return {
            ...inside,
            postEntities: world.activeEntityCount(),
            postBatches: world.activeBatchCount(),
            postVram: gpu.vramAllocatedBytes(),
            postResources: gpu.liveResourceCount()
          }
        }).pipe(Effect.provide(Layer.mergeAll(World.layer(), gpuLayer)))
      )

      expect(res.frame.backend).toBe(kind)
      expect(res.quadCount).toBeGreaterThan(60)
      expect(res.strokeCount).toBeGreaterThan(60)
      expect(res.postEntities).toBe(0)
      expect(res.postBatches).toBe(0)
      expect(res.postVram).toBe(0)
      expect(res.postResources).toBe(0)
      if (kind === "canvas2d") expect(puts).toBe(1)

      // Check MSDF title text area inside HudFrame (x=18..110, y=14..28) has crisp bright glyph pixels
      let brightTextPixels = 0
      let maxChroma = 0
      for (let py = 14; py <= 28; py++) {
        for (let px = 16; px <= 120; px++) {
          const idx = (py * 320 + px) * 4
          const r = res.pixels[idx]!
          const g = res.pixels[idx + 1]!
          const b = res.pixels[idx + 2]!
          if (Math.max(r, g, b) > 150) brightTextPixels++
          const chroma = Math.max(r, g, b) - Math.min(r, g, b)
          if (chroma > maxChroma) maxChroma = chroma
        }
      }
      expect(brightTextPixels).toBeGreaterThan(25)
      if (!cyanMode) {
        // Pure monochrome invariant: zero color chroma anywhere in HUD header region!
        expect(maxChroma).toBeLessThanOrEqual(2)
      } else {
        // Cyan accent mode illuminates active title with distinct cyan chroma (G,B > R)
        expect(maxChroma).toBeGreaterThan(80)
      }
    }

    await runBackend("software", false)
    await runBackend("software", true)
    await runBackend("canvas2d", false)
  })
})
