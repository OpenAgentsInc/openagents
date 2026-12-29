// WebGPU + Canvas2D fallback runtime for the single-source Coax Zeron v0.3.39 GPU Component Library.
// Executes byte-for-byte Coax-compiled `zeron_ui.wgsl` and `zeron_glyph.wgsl` directly on WebGPU
// with a 1024x1024 shelf-packed Psionic Sans / Psionic Mono R8 glyph atlas and interleaved
// painter's-order layer rendering (layers 0..3).

import { ZERON_IMAGE_QUAD_WGSL, ZERON_PSI_ELECTRICITY_WGSL } from "./mediaShaders.ts"
import { ZERON_GLYPH_WGSL, ZERON_UI_WGSL } from "./shaders.ts"
import {
  ZK_FONT_BODY,
  ZK_FONT_BODY_MED,
  ZK_FONT_CAPTION,
  ZK_FONT_CAPTION_MED,
  ZK_FONT_LABEL,
  ZK_FONT_LABEL_SEMI,
  ZK_FONT_MONO_XS,
  ZK_FONT_SPECS,
  ZK_ICO_ARROW_UP,
  ZK_ICO_BOLT,
  ZK_ICO_CHECK,
  ZK_ICO_CHECK_CIRCLE,
  ZK_ICO_COMMAND,
  ZK_ICO_GIT_BRANCH,
  ZK_ICO_MIC,
  ZK_ICO_SHIELD,
  ZK_ICO_SPARKLE,
  ZK_ICO_TERMINAL,
  ZK_KIND_BOX,
  ZK_KIND_EFFORT,
  ZK_KIND_FX6,
  ZK_KIND_FX7,
  ZK_KIND_GLASS,
  ZK_KIND_ICON,
  ZK_KIND_RING,
  ZK_KIND_SPINNER,
  ZK_R_LG,
  ZK_R_MD,
  ZK_R_PILL,
  ZK_R_SM,
  ZK_R_XL,
  type V4,
  type ZeronFontStyleId,
  type ZeronPalette,
  type ZeronThemeId,
  zkAlpha,
  zkEffortColor,
  zkEffortDensity,
  zkPaletteFor
} from "./tokens.ts"

const THEME_GLOBALS_BYTES = 192
const INSTANCE_STRIDE_FLOATS = 24
const INSTANCE_STRIDE_BYTES = 96
const GLYPH_STRIDE_FLOATS = 16
const GLYPH_STRIDE_BYTES = 64
const ATLAS_DIM = 1024
const LAYER_COUNT = 4
const PSI_STRIDE_FLOATS = 20
const PSI_STRIDE_BYTES = 80
const IMG_UNIFORM_BYTES = 96
const MAX_IMG_QUADS = 16

export interface ZeronPsiPanel {
  readonly rect: V4
  readonly clipRect: V4
  readonly sceneRect: V4
  readonly radius: number
  readonly seed: number
  readonly intensity: number
  readonly borderAlpha: number
  readonly layer: number
}

export interface ZeronImageQuad {
  readonly key: string
  readonly rect: V4
  readonly clipRect: V4
  readonly uvRect: V4
  readonly radius: number
  readonly borderColor: V4
  readonly borderWidth: number
  readonly opacity: number
  readonly layer: number
}

export interface ZeronSlabInstance {
  readonly rect: V4
  readonly clipRect: V4
  readonly fillColor: V4
  readonly accentColor: V4
  readonly params: V4
  readonly extra: V4
  readonly layer: number
}

export interface ZeronTextRun {
  readonly x: number
  readonly baselineY: number
  readonly styleId: ZeronFontStyleId
  readonly color: V4
  readonly text: string
  readonly clipRect: V4
  readonly layer: number
}

export interface ZeronHitTarget {
  readonly id: string
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
  readonly label: string
  readonly cursor: "pointer" | "default" | "ew-resize"
  readonly onClick?: (() => void) | undefined
}

export interface ZeronGlyphQuad {
  readonly dstRect: V4
  readonly uvRect: V4
  readonly clipRect: V4
  readonly color: V4
  readonly layer: number
}

interface GlyphCacheEntry {
  readonly u0: number
  readonly v0: number
  readonly u1: number
  readonly v1: number
  readonly offsetXPt: number
  readonly offsetYPt: number
  readonly widthPt: number
  readonly heightPt: number
  readonly advancePt: number
}

function cssFontForStyle(styleId: ZeronFontStyleId, scale = 1): string {
  const spec = ZK_FONT_SPECS[styleId]
  const px = spec.size * scale
  const family = spec.mono
    ? '"Psionic Mono", ui-monospace, SFMono-Regular, Menlo, monospace'
    : '"Psionic Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'
  return `${spec.weight} ${px}px ${family}`
}

export class ZeronWebGlyphAtlas {
  readonly data = new Uint32Array(ATLAS_DIM * ATLAS_DIM)
  revision = 0
  private readonly atlasScale = 2
  private readonly cache = new Map<string, GlyphCacheEntry>()
  private readonly measureCtx: CanvasRenderingContext2D | null
  private readonly scratchCanvas: HTMLCanvasElement | null
  private readonly scratchCtx: CanvasRenderingContext2D | null
  private cursorX = 2
  private cursorY = 2
  private shelfH = 0

  constructor(doc?: Document) {
    const d = doc ?? (typeof document !== "undefined" ? document : null)
    if (d) {
      const mc = d.createElement("canvas")
      mc.width = 16
      mc.height = 16
      this.measureCtx = mc.getContext("2d")
      const sc = d.createElement("canvas")
      sc.width = 192
      sc.height = 192
      this.scratchCanvas = sc
      this.scratchCtx = sc.getContext("2d", { willReadFrequently: true })
    } else {
      this.measureCtx = null
      this.scratchCanvas = null
      this.scratchCtx = null
    }
  }

  reset(): void {
    this.data.fill(0)
    this.cache.clear()
    this.cursorX = 2
    this.cursorY = 2
    this.shelfH = 0
    this.revision += 1
  }

  measureText(styleId: ZeronFontStyleId, text: string): number {
    if (!text) return 0
    if (this.measureCtx) {
      this.measureCtx.font = cssFontForStyle(styleId, 1)
      return this.measureCtx.measureText(text).width
    }
    const spec = ZK_FONT_SPECS[styleId]
    return text.length * spec.size * (spec.mono ? 0.605 : 0.54)
  }

  private rasterizeGlyph(styleId: ZeronFontStyleId, ch: string): GlyphCacheEntry {
    const key = `${styleId}:${ch}`
    const cached = this.cache.get(key)
    if (cached) return cached

    const spec = ZK_FONT_SPECS[styleId]
    const sc = this.scratchCanvas
    const ctx = this.scratchCtx
    if (!sc || !ctx) {
      const fallback: GlyphCacheEntry = {
        u0: 0,
        v0: 0,
        u1: 0,
        v1: 0,
        offsetXPt: 0,
        offsetYPt: 0,
        widthPt: 0,
        heightPt: 0,
        advancePt: spec.size * (spec.mono ? 0.605 : 0.54)
      }
      this.cache.set(key, fallback)
      return fallback
    }

    const s = this.atlasScale
    ctx.font = cssFontForStyle(styleId, s)
    const m = ctx.measureText(ch)
    const advancePt = m.width / s

    if (ch === " " || ch === "\t") {
      const empty: GlyphCacheEntry = {
        u0: 0,
        v0: 0,
        u1: 0,
        v1: 0,
        offsetXPt: 0,
        offsetYPt: 0,
        widthPt: 0,
        heightPt: 0,
        advancePt
      }
      this.cache.set(key, empty)
      return empty
    }

    const pad = 3
    const left = Math.ceil(Math.max(0, m.actualBoundingBoxLeft ?? 2)) + pad
    const right = Math.ceil(Math.max(m.width, m.actualBoundingBoxRight ?? m.width)) + pad
    const ascent = Math.ceil(Math.max(spec.size * s * 0.9, m.actualBoundingBoxAscent ?? spec.size * s * 0.85)) + pad
    const descent = Math.ceil(Math.max(spec.size * s * 0.3, m.actualBoundingBoxDescent ?? spec.size * s * 0.25)) + pad

    const bw = Math.min(sc.width, Math.max(4, left + right))
    const bh = Math.min(sc.height, Math.max(4, ascent + descent))

    ctx.clearRect(0, 0, bw, bh)
    ctx.font = cssFontForStyle(styleId, s)
    ctx.fillStyle = "#ffffff"
    ctx.textBaseline = "alphabetic"
    ctx.textAlign = "left"
    ctx.fillText(ch, left, ascent)

    const img = ctx.getImageData(0, 0, bw, bh).data

    // Trim transparent margins tightly to conserve 1024x1024 atlas area
    let minX = bw
    let minY = bh
    let maxX = -1
    let maxY = -1
    for (let y = 0; y < bh; y++) {
      const rowOff = y * bw * 4
      for (let x = 0; x < bw; x++) {
        if (img[rowOff + x * 4 + 3]! > 2) {
          if (x < minX) minX = x
          if (x > maxX) maxX = x
          if (y < minY) minY = y
          if (y > maxY) maxY = y
        }
      }
    }

    if (maxX < minX || maxY < minY) {
      const empty: GlyphCacheEntry = {
        u0: 0,
        v0: 0,
        u1: 0,
        v1: 0,
        offsetXPt: 0,
        offsetYPt: 0,
        widthPt: 0,
        heightPt: 0,
        advancePt
      }
      this.cache.set(key, empty)
      return empty
    }

    const tx0 = Math.max(0, minX - 1)
    const ty0 = Math.max(0, minY - 1)
    const tx1 = Math.min(bw - 1, maxX + 1)
    const ty1 = Math.min(bh - 1, maxY + 1)
    const gw = tx1 - tx0 + 1
    const gh = ty1 - ty0 + 1

    if (this.cursorX + gw + 2 > ATLAS_DIM) {
      this.cursorX = 2
      this.cursorY += this.shelfH + 2
      this.shelfH = 0
    }
    if (this.cursorY + gh + 2 > ATLAS_DIM) {
      this.reset()
    }

    const ax = this.cursorX
    const ay = this.cursorY
    this.cursorX += gw + 2
    if (gh > this.shelfH) this.shelfH = gh

    for (let y = 0; y < gh; y++) {
      const dstRow = (ay + y) * ATLAS_DIM + ax
      const srcRow = (ty0 + y) * bw * 4
      for (let x = 0; x < gw; x++) {
        const a = img[srcRow + (tx0 + x) * 4 + 3]!
        // Store grayscale R8 coverage in low byte (upper bytes 0 -> zeron_glyph_fs grayscale path)
        this.data[dstRow + x] = a & 0xff
      }
    }

    this.revision += 1
    const entry: GlyphCacheEntry = {
      u0: ax / ATLAS_DIM,
      v0: ay / ATLAS_DIM,
      u1: (ax + gw) / ATLAS_DIM,
      v1: (ay + gh) / ATLAS_DIM,
      offsetXPt: (tx0 - left) / s,
      offsetYPt: (ty0 - ascent) / s,
      widthPt: gw / s,
      heightPt: gh / s,
      advancePt
    }
    this.cache.set(key, entry)
    return entry
  }

  emitRunQuads(run: ZeronTextRun, out: Array<ZeronGlyphQuad>): void {
    let penX = run.x
    for (const ch of run.text) {
      const g = this.rasterizeGlyph(run.styleId, ch)
      if (g.widthPt > 0 && g.heightPt > 0) {
        out.push({
          dstRect: [penX + g.offsetXPt, run.baselineY + g.offsetYPt, g.widthPt, g.heightPt],
          uvRect: [g.u0, g.v0, g.u1, g.v1],
          clipRect: run.clipRect,
          color: run.color,
          layer: run.layer
        })
      }
      penX += g.advancePt
    }
  }
}

export class ZeronFrameBuilder {
  readonly slabs: Array<ZeronSlabInstance> = []
  readonly psiPanels: Array<ZeronPsiPanel> = []
  readonly images: Array<ZeronImageQuad> = []
  readonly runs: Array<ZeronTextRun> = []
  readonly hits: Array<ZeronHitTarget> = []
  readonly pal: ZeronPalette
  readonly themeId: ZeronThemeId
  readonly frosted: boolean
  readonly vw: number
  readonly vh: number
  readonly timeSec: number
  readonly scrollY: number
  readonly hoverId: string | null
  readonly pressedId: string | null
  private clip: V4
  private layer = 0
  private readonly atlas: ZeronWebGlyphAtlas

  constructor(opts: {
    readonly themeId: ZeronThemeId
    readonly frosted: boolean
    readonly vw: number
    readonly vh: number
    readonly timeSec: number
    readonly scrollY: number
    readonly hoverId: string | null
    readonly pressedId: string | null
    readonly atlas: ZeronWebGlyphAtlas
  }) {
    this.themeId = opts.themeId
    this.frosted = opts.frosted
    this.pal = zkPaletteFor(opts.themeId, opts.frosted)
    this.vw = opts.vw
    this.vh = opts.vh
    this.timeSec = opts.timeSec
    this.scrollY = opts.scrollY
    this.hoverId = opts.hoverId
    this.pressedId = opts.pressedId
    this.atlas = opts.atlas
    this.clip = [0, 0, opts.vw, opts.vh]
  }

  withLayer(layer: number, fn: () => void): void {
    const prev = this.layer
    this.layer = Math.max(0, Math.min(LAYER_COUNT - 1, layer))
    try {
      fn()
    } finally {
      this.layer = prev
    }
  }

  withClip(clip: V4, fn: () => void): void {
    const prev = this.clip
    this.clip = [
      Math.max(prev[0], clip[0]),
      Math.max(prev[1], clip[1]),
      Math.min(prev[2], clip[2]),
      Math.min(prev[3], clip[3])
    ]
    try {
      fn()
    } finally {
      this.clip = prev
    }
  }

  isHover(id: string): boolean {
    return this.hoverId === id
  }

  isPressed(id: string): boolean {
    return this.pressedId === id
  }

  measureText(styleId: ZeronFontStyleId, text: string): number {
    return this.atlas.measureText(styleId, text)
  }

  private emitSlab(
    rect: V4,
    fillColor: V4,
    accentColor: V4,
    p0: number,
    p1: number,
    p2: number,
    kind: number,
    extra: V4 = [0, 0, 0, 0]
  ): void {
    // Cull offscreen slabs cleanly
    if (rect[1] + rect[3] < this.clip[1] - 64 || rect[1] > this.clip[3] + 64) {
      return
    }
    this.slabs.push({
      rect,
      clipRect: this.clip,
      fillColor,
      accentColor,
      params: [p0, p1, p2, kind + this.layer * 16],
      extra,
      layer: this.layer
    })
  }

  box(
    x: number,
    y: number,
    w: number,
    h: number,
    r: number,
    fill: V4,
    borderCol: V4 = [0, 0, 0, 0],
    borderW = 0
  ): void {
    this.emitSlab([x, y, w, h], fill, borderCol, r, 0, borderW, ZK_KIND_BOX)
  }

  boxShadow(
    x: number,
    y: number,
    w: number,
    h: number,
    r: number,
    fill: V4,
    borderCol: V4,
    borderW: number,
    sh: V4
  ): void {
    this.emitSlab([x, y, w, h], fill, borderCol, r, sh[0], borderW, ZK_KIND_BOX, [
      sh[1],
      sh[2],
      sh[3],
      0
    ])
  }

  glass(
    x: number,
    y: number,
    w: number,
    h: number,
    r: number,
    tint: V4,
    borderCol: V4,
    sh: V4
  ): void {
    const kind = this.pal.frosted ? ZK_KIND_GLASS : ZK_KIND_BOX
    this.emitSlab([x, y, w, h], tint, borderCol, r, sh[0], 1, kind, [sh[1], sh[2], 0, 0])
  }

  icon(x: number, y: number, sz: number, iconId: number, color: V4): void {
    this.emitSlab([x, y, sz, sz], color, color, iconId, 0, this.pal.glyphStroke, ZK_KIND_ICON)
  }

  ring(
    x: number,
    y: number,
    sz: number,
    progress: number,
    strokePx: number,
    ink: V4,
    track: V4
  ): void {
    this.emitSlab([x, y, sz, sz], ink, track, progress, strokePx, 0.22, ZK_KIND_RING)
  }

  spinner(x: number, y: number, sz: number, phaseOff: number, ink: V4): void {
    this.emitSlab([x, y, sz, sz], ink, ink, phaseOff, 0, 0, ZK_KIND_SPINNER)
  }

  effortField(
    x: number,
    y: number,
    w: number,
    h: number,
    r: number,
    level: number
  ): void {
    const ink = zkEffortColor(level, this.pal.isLight)
    const density = zkEffortDensity(level)
    const tintA = this.pal.isLight ? 0.3 : 0.14
    const ringA = this.pal.isLight ? 0.45 : 0.3
    this.emitSlab([x, y, w, h], ink, ink, r, density, tintA, ZK_KIND_EFFORT, [ringA, 0, 0, 0])
  }

  agentLoader(x: number, y: number, sz: number, isSubagent: boolean, ink: V4): void {
    this.emitSlab([x, y, sz, sz], ink, ink, isSubagent ? 1 : 0, 0, 0, ZK_KIND_FX6)
  }

  voiceWave(x: number, y: number, w: number, h: number, amp: number, ink: V4): void {
    this.emitSlab([x, y, w, h], ink, ink, 2, amp, 0, ZK_KIND_FX6)
  }

  asciiField(
    x: number,
    y: number,
    w: number,
    h: number,
    r: number,
    ink: V4,
    holeRx = 0,
    holeRy = 0
  ): void {
    this.emitSlab([x, y, w, h], ink, ink, 1, r, 0, ZK_KIND_FX7, [holeRx, holeRy, 0, 0])
  }

  wallpaper(
    x: number,
    y: number,
    w: number,
    h: number,
    r: number,
    fxMode: 0 | 1 | 2,
    c0: V4,
    c1: V4
  ): void {
    this.emitSlab([x, y, w, h], c0, c1, 2, r, 0, ZK_KIND_FX7, [fxMode, 0, 0, 0])
  }

  psiElectricity(
    x: number,
    y: number,
    w: number,
    h: number,
    r: number,
    seed: number,
    intensity = 1.0,
    borderAlpha = 0.42,
    sceneRect?: V4
  ): void {
    if (y + h < this.clip[1] - 64 || y > this.clip[3] + 64) return
    this.psiPanels.push({
      rect: [x, y, w, h],
      clipRect: this.clip,
      sceneRect: sceneRect ?? [x, y, w, h],
      radius: r,
      seed,
      intensity,
      borderAlpha,
      layer: this.layer
    })
  }

  image(
    key: string,
    x: number,
    y: number,
    w: number,
    h: number,
    opts?: {
      readonly r?: number
      readonly uvRect?: V4
      readonly borderColor?: V4
      readonly borderWidth?: number
      readonly opacity?: number
    }
  ): void {
    if (y + h < this.clip[1] - 64 || y > this.clip[3] + 64) return
    this.images.push({
      key,
      rect: [x, y, w, h],
      clipRect: this.clip,
      uvRect: opts?.uvRect ?? [0, 0, 1, 1],
      radius: opts?.r ?? 0,
      borderColor: opts?.borderColor ?? [0, 0, 0, 0],
      borderWidth: opts?.borderWidth ?? 0,
      opacity: opts?.opacity ?? 1,
      layer: this.layer
    })
  }

  memberSky(x: number, y: number, w: number, h: number, r: number, seed: number): void {
    this.emitSlab([x, y, w, h], [1, 1, 1, 1], [1, 1, 1, 1], 3, r, seed, ZK_KIND_FX7)
  }

  chartSeg(x0: number, y0: number, x1: number, y1: number, stroke: number, col: V4): void {
    const lx = Math.min(x0, x1) - stroke - 2
    const ly = Math.min(y0, y1) - stroke - 2
    const rx = Math.max(x0, x1) + stroke + 2
    const ry = Math.max(y0, y1) + stroke + 2
    this.emitSlab(
      [lx, ly, Math.max(rx - lx, 2), Math.max(ry - ly, 2)],
      col,
      col,
      4,
      stroke,
      0,
      ZK_KIND_FX7,
      [x0, y0, x1, y1]
    )
  }

  private baselineIn(y: number, h: number, styleId: ZeronFontStyleId): number {
    const sz = ZK_FONT_SPECS[styleId].size
    const cap = sz * 0.71
    return y + (h + cap) * 0.5 - 0.5
  }

  text(
    x: number,
    baselineY: number,
    styleId: ZeronFontStyleId,
    color: V4,
    text: string
  ): void {
    if (!text) return
    if (baselineY < this.clip[1] - 64 || baselineY > this.clip[3] + 64) return
    this.runs.push({
      x,
      baselineY,
      styleId,
      color,
      text,
      clipRect: this.clip,
      layer: this.layer
    })
  }

  textIn(
    x: number,
    y: number,
    h: number,
    styleId: ZeronFontStyleId,
    color: V4,
    text: string
  ): void {
    this.text(x, this.baselineIn(y, h, styleId), styleId, color, text)
  }

  textCenter(
    x: number,
    y: number,
    w: number,
    h: number,
    styleId: ZeronFontStyleId,
    color: V4,
    text: string
  ): void {
    const tw = this.measureText(styleId, text)
    const tx = x + Math.max((w - tw) * 0.5, 2)
    this.text(tx, this.baselineIn(y, h, styleId), styleId, color, text)
  }

  textRight(
    rightX: number,
    y: number,
    h: number,
    styleId: ZeronFontStyleId,
    color: V4,
    text: string
  ): void {
    const tw = this.measureText(styleId, text)
    this.text(rightX - tw, this.baselineIn(y, h, styleId), styleId, color, text)
  }

  hit(
    id: string,
    x: number,
    y: number,
    w: number,
    h: number,
    label: string,
    onClick?: () => void,
    cursor: "pointer" | "default" | "ew-resize" = "pointer"
  ): void {
    const x0 = Math.max(x, this.clip[0])
    const y0 = Math.max(y, this.clip[1])
    const x1 = Math.min(x + w, this.clip[2])
    const y1 = Math.min(y + h, this.clip[3])
    if (x1 - x0 < 2 || y1 - y0 < 2) return
    this.hits.push({ id, x: x0, y: y0, w: x1 - x0, h: y1 - y0, label, cursor, onClick })
  }

  // ---- High-level Zeron v0.3.39 GPU Components ----

  button(opts: {
    readonly id: string
    readonly x: number
    readonly y: number
    readonly w?: number
    readonly h?: number
    readonly label: string
    readonly variant?: "primary" | "secondary" | "ghost" | "accent"
    readonly iconId?: number
    readonly active?: boolean
    readonly onClick?: () => void
  }): number {
    const h = opts.h ?? 34
    const style = h <= 28 ? ZK_FONT_CAPTION_MED : ZK_FONT_BODY_MED
    const tw = this.measureText(style, opts.label)
    const iconPad = opts.iconId !== undefined ? 20 : 0
    const w = opts.w ?? Math.ceil(tw + iconPad + 28)
    const hovered = this.isHover(opts.id)
    const pressed = this.isPressed(opts.id)
    const variant = opts.variant ?? "secondary"

    let bg: V4 = this.pal.secondaryBg
    let fg: V4 = this.pal.textPrimary
    let border: V4 = this.pal.border
    let bw = 1

    if (variant === "primary") {
      bg = pressed ? this.pal.primaryActive : hovered ? this.pal.primaryHover : this.pal.primaryBg
      fg = this.pal.primaryText
      border = [0, 0, 0, 0]
      bw = 0
    } else if (variant === "accent") {
      bg = pressed ? this.pal.accentActive : hovered ? this.pal.accentHover : this.pal.accent
      fg = this.pal.accentText
      border = [0, 0, 0, 0]
      bw = 0
    } else if (variant === "ghost") {
      bg = opts.active
        ? this.pal.selectedFlat
        : hovered
          ? this.pal.hover
          : [0, 0, 0, 0]
      fg = opts.active ? this.pal.textPrimary : this.pal.textSecondary
      border = opts.active ? this.pal.accentEdge : [0, 0, 0, 0]
      bw = opts.active ? 1 : 0
    } else {
      bg = opts.active
        ? this.pal.accentWash
        : pressed
          ? this.pal.secondaryActive
          : hovered
            ? this.pal.secondaryHover
            : this.pal.secondaryBg
      border = opts.active ? this.pal.accent : this.pal.border
      fg = opts.active ? this.pal.textPrimary : this.pal.textPrimary
    }

    if (variant === "primary" || variant === "accent") {
      this.boxShadow(opts.x, opts.y, w, h, ZK_R_LG, bg, border, bw, this.pal.shadowSm)
    } else {
      this.box(opts.x, opts.y, w, h, ZK_R_LG, bg, border, bw)
    }

    const totalW = tw + iconPad
    const startX = opts.x + (w - totalW) * 0.5
    if (opts.iconId !== undefined) {
      this.icon(startX, opts.y + (h - 14) * 0.5, 14, opts.iconId, fg)
      this.textIn(startX + 20, opts.y, h, style, fg, opts.label)
    } else {
      this.textCenter(opts.x, opts.y, w, h, style, fg, opts.label)
    }

    this.hit(opts.id, opts.x, opts.y, w, h, opts.label, opts.onClick)
    return w
  }

  pillBadge(opts: {
    readonly x: number
    readonly y: number
    readonly label: string
    readonly tone?: "neutral" | "accent" | "success" | "warning" | "info"
    readonly dot?: boolean
    readonly h?: number
  }): number {
    const h = opts.h ?? 24
    const tw = this.measureText(ZK_FONT_CAPTION_MED, opts.label)
    const dotPad = opts.dot ? 12 : 0
    const w = Math.ceil(tw + dotPad + 20)
    const tone = opts.tone ?? "neutral"

    let bg = this.pal.secondaryBg
    let edge = this.pal.border
    let ink = this.pal.textSecondary
    if (tone === "accent") {
      bg = this.pal.accentWash
      edge = this.pal.accentEdge
      ink = this.pal.accentInk
    } else if (tone === "success") {
      bg = this.pal.successWash
      edge = this.pal.successEdge
      ink = this.pal.successInk
    } else if (tone === "warning") {
      bg = this.pal.warningWash
      edge = this.pal.warningEdge
      ink = this.pal.warningInk
    } else if (tone === "info") {
      bg = this.pal.infoWash
      edge = this.pal.infoEdge
      ink = this.pal.infoInk
    }

    this.box(opts.x, opts.y, w, h, ZK_R_PILL, bg, edge, 1)
    if (opts.dot) {
      this.box(opts.x + 10, opts.y + (h - 6) * 0.5, 6, 6, ZK_R_PILL, ink)
      this.textIn(opts.x + 21, opts.y, h, ZK_FONT_CAPTION_MED, ink, opts.label)
    } else {
      this.textCenter(opts.x, opts.y, w, h, ZK_FONT_CAPTION_MED, ink, opts.label)
    }
    return w
  }

  kbdChip(x: number, y: number, keyLabel: string): number {
    const tw = this.measureText(ZK_FONT_MONO_XS, keyLabel)
    const w = Math.max(22, Math.ceil(tw + 12))
    this.boxShadow(
      x,
      y,
      w,
      20,
      ZK_R_SM,
      this.pal.surfaceRaised,
      this.pal.borderStrong,
      1,
      this.pal.shadowSm
    )
    this.textCenter(x, y, w, 20, ZK_FONT_MONO_XS, this.pal.textSecondary, keyLabel)
    return w
  }

  switchControl(opts: {
    readonly id: string
    readonly x: number
    readonly y: number
    readonly checked: boolean
    readonly label: string
    readonly onToggle: () => void
  }): void {
    const w = 40
    const h = 24
    const hovered = this.isHover(opts.id)
    const trackBg = opts.checked
      ? hovered
        ? this.pal.accentHover
        : this.pal.switchOn
      : hovered
        ? this.pal.secondaryHover
        : this.pal.switchTrack
    this.box(opts.x, opts.y, w, h, ZK_R_PILL, trackBg, this.pal.borderSubtle, 1)
    const thumbX = opts.checked ? opts.x + w - 21 : opts.x + 3
    this.boxShadow(
      thumbX,
      opts.y + 3,
      18,
      18,
      ZK_R_PILL,
      [1, 1, 1, 1],
      [0, 0, 0, 0.12],
      0.5,
      this.pal.shadowSm
    )
    this.hit(opts.id, opts.x - 4, opts.y - 4, w + 8, h + 8, opts.label, opts.onToggle)
  }

  optionCard(opts: {
    readonly id: string
    readonly x: number
    readonly y: number
    readonly w: number
    readonly h: number
    readonly iconId: number
    readonly title: string
    readonly subtitle: string
    readonly meta?: string
    readonly selected: boolean
    readonly onClick: () => void
  }): void {
    const hovered = this.isHover(opts.id)
    const bg = opts.selected
      ? this.pal.frosted
        ? this.pal.settingsCard
        : this.pal.surfaceRaised
      : hovered
        ? this.pal.hover
        : this.pal.settingsCard
    const border = opts.selected
      ? this.pal.accent
      : hovered
        ? this.pal.borderStrong
        : this.pal.border
    const bw = opts.selected ? 2 : 1

    if (this.pal.frosted) {
      this.glass(opts.x, opts.y, opts.w, opts.h, ZK_R_XL, bg, border, this.pal.shadowSm)
      if (opts.selected) {
        // 2px crisp accent ring matching Zeron Onboarding OptionCard
        this.box(opts.x, opts.y, opts.w, opts.h, ZK_R_XL, [0, 0, 0, 0], this.pal.accent, 2)
      }
    } else {
      this.box(opts.x, opts.y, opts.w, opts.h, ZK_R_XL, bg, border, bw)
    }

    // 32x32 icon box
    const iconBg = opts.selected ? this.pal.accentWash : this.pal.secondaryBg
    this.box(opts.x + 14, opts.y + 20, 32, 32, ZK_R_LG, iconBg)
    this.icon(
      opts.x + 21,
      opts.y + 27,
      18,
      opts.iconId,
      opts.selected ? this.pal.accentInk : this.pal.textSecondary
    )

    this.textIn(opts.x + 58, opts.y + 15, 18, ZK_FONT_BODY_MED, this.pal.textPrimary, opts.title)
    this.textIn(opts.x + 58, opts.y + 35, 16, ZK_FONT_CAPTION, this.pal.textTertiary, opts.subtitle)
    if (opts.meta) {
      this.textIn(
        opts.x + 58,
        opts.y + 53,
        14,
        ZK_FONT_MONO_XS,
        opts.selected ? this.pal.accentInk : this.pal.textTertiary,
        opts.meta
      )
    }

    // Radio circle top-right
    const rx = opts.x + opts.w - 30
    const ry = opts.y + 16
    this.box(
      rx,
      ry,
      16,
      16,
      ZK_R_PILL,
      opts.selected ? this.pal.accent : this.pal.checkBg,
      opts.selected ? this.pal.accent : this.pal.checkEdge,
      1
    )
    if (opts.selected) {
      this.box(rx + 5, ry + 5, 6, 6, ZK_R_PILL, this.pal.accentText)
    }

    this.hit(opts.id, opts.x, opts.y, opts.w, opts.h, opts.title, opts.onClick)
  }

  usageMeterRow(opts: {
    readonly x: number
    readonly y: number
    readonly w: number
    readonly label: string
    readonly pct: number
    readonly color: V4
  }): void {
    const clamped = Math.max(0, Math.min(1, opts.pct))
    this.textIn(opts.x, opts.y, 14, ZK_FONT_CAPTION, this.pal.textTertiary, opts.label)
    const barX = opts.x + 28
    const barW = Math.max(40, opts.w - 72)
    this.box(barX, opts.y + 5, barW, 4, ZK_R_PILL, this.pal.secondaryBg)
    this.box(barX, opts.y + 5, Math.max(4, barW * clamped), 4, ZK_R_PILL, opts.color)
    this.textRight(
      opts.x + opts.w,
      opts.y,
      14,
      ZK_FONT_CAPTION_MED,
      this.pal.textSecondary,
      `${Math.round(clamped * 100)}%`
    )
  }

  checkboxRow(opts: {
    readonly id: string
    readonly x: number
    readonly y: number
    readonly checked: boolean
    readonly label: string
    readonly onToggle: () => void
  }): void {
    const bg = opts.checked ? this.pal.accent : this.pal.checkBg
    const edge = opts.checked ? this.pal.accent : this.pal.checkEdge
    this.box(opts.x, opts.y, 16, 16, ZK_R_SM, bg, edge, 1)
    if (opts.checked) {
      this.icon(opts.x + 2, opts.y + 2, 12, ZK_ICO_CHECK, this.pal.accentText)
    }
    this.textIn(opts.x + 24, opts.y - 1, 18, ZK_FONT_BODY, this.pal.textPrimary, opts.label)
    const tw = this.measureText(ZK_FONT_BODY, opts.label)
    this.hit(opts.id, opts.x, opts.y - 2, 28 + tw, 22, opts.label, opts.onToggle)
  }

  sectionLabel(x: number, y: number, title: string): number {
    this.textIn(x, y, 16, ZK_FONT_LABEL, this.pal.textTertiary, title)
    return y + 24
  }
}

// ---- WebGPU Device & Pipeline Host ----

export interface ZeronWebGpuTelemetry {
  readonly backend: "webgpu" | "canvas2d"
  readonly instances: number
  readonly glyphs: number
  readonly hits: number
  readonly fps: number
  readonly themeId: ZeronThemeId
  readonly frosted: boolean
  readonly fallbackReason: string | null
}

export interface MountZeronWebGpuOptions {
  readonly initialThemeId?: ZeronThemeId
  readonly initialFrosted?: boolean
  readonly initialScrollY?: number
  readonly lockTheme?: boolean
  readonly images?: Readonly<Record<string, string>>
  readonly renderFrame: (ctx: ZeronFrameBuilder) => number // returns total content height
  readonly onTelemetry?: (telemetry: ZeronWebGpuTelemetry) => void
  readonly onThemeChange?: (themeId: ZeronThemeId, frosted: boolean) => void
}

export interface MountedZeronWebGpuSurface {
  readonly root: HTMLElement
  readonly canvas: HTMLCanvasElement
  readonly setTheme: (themeId: ZeronThemeId) => void
  readonly setFrosted: (frosted: boolean) => void
  readonly scrollTo: (y: number) => void
  readonly requestRedraw: () => void
  readonly getTelemetry: () => ZeronWebGpuTelemetry
  readonly dispose: () => void
}

function rgbaCss(c: V4): string {
  const r = Math.round(Math.max(0, Math.min(1, c[0])) * 255)
  const g = Math.round(Math.max(0, Math.min(1, c[1])) * 255)
  const b = Math.round(Math.max(0, Math.min(1, c[2])) * 255)
  const a = Math.max(0, Math.min(1, c[3]))
  return `rgba(${r}, ${g}, ${b}, ${a.toFixed(4)})`
}

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const cr = Math.max(0, Math.min(r, w * 0.5, h * 0.5))
  ctx.beginPath()
  ctx.moveTo(x + cr, y)
  ctx.arcTo(x + w, y, x + w, y + h, cr)
  ctx.arcTo(x + w, y + h, x, y + h, cr)
  ctx.arcTo(x, y + h, x, y, cr)
  ctx.arcTo(x, y, x + w, y, cr)
  ctx.closePath()
}

function paintCanvas2DFallback(
  ctx: CanvasRenderingContext2D,
  builder: ZeronFrameBuilder,
  dpr: number,
  loadedBitmaps: ReadonlyMap<string, ImageBitmap>
): void {
  ctx.save()
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.fillStyle = rgbaCss(builder.pal.window)
  ctx.fillRect(0, 0, builder.vw, builder.vh)

  const t = builder.timeSec

  for (let layer = 0; layer < LAYER_COUNT; layer++) {
    for (const pp of builder.psiPanels) {
      if (pp.layer !== layer) continue
      const [x, y, w, h] = pp.rect
      ctx.save()
      roundRectPath(ctx, x, y, w, h, pp.radius)
      ctx.clip()
      const g = ctx.createLinearGradient(x, y, x + w, y + h)
      g.addColorStop(0, "#05102b")
      g.addColorStop(0.5, "#0d3882")
      g.addColorStop(1, "#08204d")
      ctx.fillStyle = g
      ctx.fillRect(x, y, w, h)
      ctx.strokeStyle = "rgba(80, 224, 255, 0.55)"
      ctx.lineWidth = 1.5
      for (let b = 0; b < 4; b++) {
        ctx.beginPath()
        ctx.moveTo(x, y + ((b + 0.5) / 4) * h)
        for (let s = 1; s <= 10; s++) {
          const sx = x + (s / 10) * w
          const sy = y + ((b + 0.5) / 4) * h + Math.sin(s * 1.9 + b * 2.3 + t * 2) * 32
          ctx.lineTo(sx, sy)
        }
        ctx.stroke()
      }
      ctx.restore()
    }

    for (const slab of builder.slabs) {
      if (slab.layer !== layer) continue
      const [x, y, w, h] = slab.rect
      const [cx0, cy0, cx1, cy1] = slab.clipRect
      const kind = Math.round(slab.params[3] - layer * 16)

      ctx.save()
      ctx.beginPath()
      ctx.rect(cx0, cy0, Math.max(0, cx1 - cx0), Math.max(0, cy1 - cy0))
      ctx.clip()

      if (kind === ZK_KIND_BOX || kind === ZK_KIND_GLASS) {
        const r = slab.params[0]
        const blur = slab.params[1]
        const bw = slab.params[2]
        if (blur > 0.5 && slab.extra[1] > 0.01) {
          ctx.shadowColor = `rgba(0, 0, 0, ${slab.extra[1]})`
          ctx.shadowBlur = blur
          ctx.shadowOffsetY = slab.extra[0]
        }
        roundRectPath(ctx, x, y, w, h, r)
        if (slab.fillColor[3] > 0.002) {
          ctx.fillStyle = rgbaCss(slab.fillColor)
          ctx.fill()
        }
        ctx.shadowColor = "transparent"
        if (kind === ZK_KIND_GLASS) {
          const grad = ctx.createLinearGradient(x, y, x, y + h)
          grad.addColorStop(0, "rgba(255,255,255,0.06)")
          grad.addColorStop(0.4, "rgba(255,255,255,0.01)")
          grad.addColorStop(1, "rgba(255,255,255,0.0)")
          ctx.fillStyle = grad
          ctx.fill()
        }
        if (bw > 0.05 && slab.accentColor[3] > 0.002) {
          ctx.strokeStyle = rgbaCss(slab.accentColor)
          ctx.lineWidth = bw
          ctx.stroke()
        }
      } else if (kind === ZK_KIND_RING) {
        const prog = Math.max(0, Math.min(1, slab.params[0]))
        const sw = Math.max(1.5, slab.params[1])
        const rad = Math.min(w, h) * 0.5 - sw
        const cx = x + w * 0.5
        const cy = y + h * 0.5
        ctx.lineWidth = sw
        ctx.lineCap = "round"
        ctx.strokeStyle = rgbaCss(slab.accentColor)
        ctx.beginPath()
        ctx.arc(cx, cy, Math.max(1, rad), 0, Math.PI * 2)
        ctx.stroke()
        ctx.strokeStyle = rgbaCss(slab.fillColor)
        ctx.beginPath()
        ctx.arc(cx, cy, Math.max(1, rad), -Math.PI * 0.5, -Math.PI * 0.5 + prog * Math.PI * 2)
        ctx.stroke()
      } else if (kind === ZK_KIND_SPINNER) {
        const cx = x + w * 0.5
        const cy = y + h * 0.5
        const rad = Math.min(w, h) * 0.36
        ctx.strokeStyle = rgbaCss(slab.fillColor)
        ctx.lineWidth = 2
        ctx.lineCap = "round"
        for (let i = 0; i < 3; i++) {
          const a0 = t * 3.2 + (i * Math.PI * 2) / 3
          ctx.beginPath()
          ctx.arc(cx, cy, rad, a0, a0 + 0.9)
          ctx.stroke()
        }
      } else if (kind === ZK_KIND_EFFORT) {
        const r = slab.params[0]
        const dens = slab.params[1]
        roundRectPath(ctx, x, y, w, h, r)
        ctx.fillStyle = rgbaCss(zkAlpha(slab.fillColor, 0.16))
        ctx.fill()
        ctx.strokeStyle = rgbaCss(zkAlpha(slab.fillColor, 0.38))
        ctx.lineWidth = 1
        ctx.stroke()
        ctx.clip()
        ctx.fillStyle = rgbaCss(zkAlpha(slab.fillColor, 0.72))
        const step = Math.max(5, 13 - dens * 7)
        for (let gx = x + 6; gx < x + w - 4; gx += step) {
          for (let gy = y + 6; gy < y + h - 4; gy += step) {
            const wave = Math.sin(gx * 0.08 + t * 2.2) * Math.cos(gy * 0.11 - t * 1.6)
            if (wave > 0.35 - dens * 0.75) {
              ctx.beginPath()
              ctx.arc(gx, gy, 1.3 + dens * 0.9, 0, Math.PI * 2)
              ctx.fill()
            }
          }
        }
      } else if (kind === ZK_KIND_FX6) {
        const mode = Math.round(slab.params[0])
        ctx.fillStyle = rgbaCss(slab.fillColor)
        if (mode === 0 || mode === 1) {
          const cols = mode === 0 ? 5 : 3
          const rows = 3
          const cw = w / cols
          const ch = h / rows
          for (let ry = 0; ry < rows; ry++) {
            for (let rx = 0; rx < cols; rx++) {
              const pulse = 0.25 + 0.75 * (0.5 + 0.5 * Math.sin(t * 4.5 + rx * 0.9 + ry * 1.4))
              ctx.globalAlpha = pulse
              ctx.fillRect(x + rx * cw + 1, y + ry * ch + 1, Math.max(2, cw - 2), Math.max(2, ch - 2))
            }
          }
        } else if (mode === 2) {
          const bars = 12
          const bw = w / bars
          for (let i = 0; i < bars; i++) {
            const lvl = 0.2 + 0.8 * Math.abs(Math.sin(t * 3.8 + i * 0.55)) * Math.max(0.2, slab.params[1])
            const bh = h * lvl
            ctx.fillRect(x + i * bw + 1, y + (h - bh) * 0.5, Math.max(2, bw - 3), bh)
          }
        }
      } else if (kind === ZK_KIND_FX7) {
        const mode = Math.round(slab.params[0])
        if (mode === 1) {
          roundRectPath(ctx, x, y, w, h, slab.params[1])
          ctx.clip()
          ctx.fillStyle = rgbaCss(zkAlpha(slab.fillColor, 0.35))
          ctx.font = '10px "Psionic Mono", monospace'
          const chars = "01.:+*=#"
          for (let gy = y + 12; gy < y + h - 4; gy += 14) {
            for (let gx = x + 8; gx < x + w - 8; gx += 11) {
              const idx = Math.abs(Math.floor(Math.sin(gx * 12.7 + gy * 3.1 + Math.floor(t * 4)) * 99)) % chars.length
              ctx.fillText(chars[idx]!, gx, gy)
            }
          }
        } else if (mode === 3) {
          roundRectPath(ctx, x, y, w, h, slab.params[1])
          const grad = ctx.createLinearGradient(x, y, x, y + h)
          grad.addColorStop(0, "#1c173d")
          grad.addColorStop(0.32, "#5a46c8")
          grad.addColorStop(0.58, "#d98c7a")
          grad.addColorStop(0.76, "#f1efe8")
          grad.addColorStop(1, "#f1efe8")
          ctx.fillStyle = grad
          ctx.fill()
          ctx.strokeStyle = "rgba(0,0,0,0.16)"
          ctx.lineWidth = 1
          ctx.stroke()
        } else if (mode === 4) {
          ctx.strokeStyle = rgbaCss(slab.fillColor)
          ctx.lineWidth = Math.max(1.5, slab.params[1])
          ctx.lineCap = "round"
          ctx.beginPath()
          ctx.moveTo(slab.extra[0], slab.extra[1])
          ctx.lineTo(slab.extra[2], slab.extra[3])
          ctx.stroke()
        }
      } else if (kind === ZK_KIND_ICON) {
        const iconId = Math.round(slab.params[0])
        const cx = x + w * 0.5
        const cy = y + h * 0.5
        const s = Math.min(w, h) * 0.38
        ctx.strokeStyle = rgbaCss(slab.fillColor)
        ctx.fillStyle = rgbaCss(slab.fillColor)
        ctx.lineWidth = Math.max(1.4, slab.params[2])
        ctx.lineCap = "round"
        ctx.lineJoin = "round"
        ctx.beginPath()
        if (iconId === ZK_ICO_CHECK) {
          ctx.moveTo(cx - s * 0.85, cy + s * 0.05)
          ctx.lineTo(cx - s * 0.2, cy + s * 0.7)
          ctx.lineTo(cx + s * 0.9, cy - s * 0.65)
          ctx.stroke()
        } else if (iconId === ZK_ICO_BOLT) {
          ctx.moveTo(cx + s * 0.15, cy - s)
          ctx.lineTo(cx - s * 0.65, cy + s * 0.1)
          ctx.lineTo(cx + s * 0.05, cy + s * 0.1)
          ctx.lineTo(cx - s * 0.15, cy + s)
          ctx.lineTo(cx + s * 0.65, cy - s * 0.1)
          ctx.lineTo(cx - s * 0.05, cy - s * 0.1)
          ctx.closePath()
          ctx.stroke()
        } else if (iconId === ZK_ICO_SPARKLE) {
          ctx.moveTo(cx, cy - s)
          ctx.quadraticCurveTo(cx, cy, cx + s, cy)
          ctx.quadraticCurveTo(cx, cy, cx, cy + s)
          ctx.quadraticCurveTo(cx, cy, cx - s, cy)
          ctx.quadraticCurveTo(cx, cy, cx, cy - s)
          ctx.stroke()
        } else if (iconId === ZK_ICO_GIT_BRANCH) {
          ctx.arc(cx - s * 0.45, cy - s * 0.55, s * 0.24, 0, Math.PI * 2)
          ctx.moveTo(cx - s * 0.45, cy - s * 0.3)
          ctx.lineTo(cx - s * 0.45, cy + s * 0.6)
          ctx.moveTo(cx + s * 0.45, cy - s * 0.3)
          ctx.quadraticCurveTo(cx + s * 0.45, cy + s * 0.25, cx - s * 0.45, cy + s * 0.3)
          ctx.stroke()
          ctx.beginPath()
          ctx.arc(cx + s * 0.45, cy - s * 0.55, s * 0.24, 0, Math.PI * 2)
          ctx.stroke()
        } else if (iconId === ZK_ICO_SHIELD) {
          ctx.moveTo(cx, cy - s)
          ctx.lineTo(cx + s * 0.85, cy - s * 0.55)
          ctx.lineTo(cx + s * 0.72, cy + s * 0.25)
          ctx.quadraticCurveTo(cx, cy + s, cx, cy + s)
          ctx.quadraticCurveTo(cx, cy + s, cx - s * 0.72, cy + s * 0.25)
          ctx.lineTo(cx - s * 0.85, cy - s * 0.55)
          ctx.closePath()
          ctx.stroke()
        } else if (iconId === ZK_ICO_TERMINAL) {
          ctx.moveTo(cx - s * 0.75, cy - s * 0.45)
          ctx.lineTo(cx - s * 0.15, cy)
          ctx.lineTo(cx - s * 0.75, cy + s * 0.45)
          ctx.moveTo(cx + s * 0.05, cy + s * 0.45)
          ctx.lineTo(cx + s * 0.8, cy + s * 0.45)
          ctx.stroke()
        } else if (iconId === ZK_ICO_ARROW_UP) {
          ctx.moveTo(cx, cy + s * 0.8)
          ctx.lineTo(cx, cy - s * 0.8)
          ctx.moveTo(cx - s * 0.6, cy - s * 0.2)
          ctx.lineTo(cx, cy - s * 0.8)
          ctx.lineTo(cx + s * 0.6, cy - s * 0.2)
          ctx.stroke()
        } else if (iconId === ZK_ICO_MIC) {
          roundRectPath(ctx, cx - s * 0.35, cy - s * 0.85, s * 0.7, s * 1.1, s * 0.35)
          ctx.stroke()
          ctx.beginPath()
          ctx.arc(cx, cy + s * 0.05, s * 0.68, 0.15 * Math.PI, 0.85 * Math.PI)
          ctx.moveTo(cx, cy + s * 0.73)
          ctx.lineTo(cx, cy + s)
          ctx.stroke()
        } else if (iconId === ZK_ICO_CHECK_CIRCLE) {
          ctx.arc(cx, cy, s * 0.9, 0, Math.PI * 2)
          ctx.moveTo(cx - s * 0.4, cy + s * 0.02)
          ctx.lineTo(cx - s * 0.1, cy + s * 0.32)
          ctx.lineTo(cx + s * 0.45, cy - s * 0.3)
          ctx.stroke()
        } else if (iconId === ZK_ICO_COMMAND) {
          const r = s * 0.32
          ctx.strokeRect(cx - r, cy - r, r * 2, r * 2)
          for (const [dx, dy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) {
            ctx.beginPath()
            ctx.arc(cx + dx * r * 1.65, cy + dy * r * 1.65, r * 0.65, 0, Math.PI * 2)
            ctx.stroke()
          }
        } else {
          ctx.arc(cx, cy, s * 0.78, 0, Math.PI * 2)
          ctx.stroke()
        }
      }

      ctx.restore()
    }

    for (const img of builder.images) {
      if (img.layer !== layer) continue
      const bmp = loadedBitmaps.get(img.key)
      if (!bmp) continue
      const [x, y, w, h] = img.rect
      const [cx0, cy0, cx1, cy1] = img.clipRect
      ctx.save()
      ctx.beginPath()
      ctx.rect(cx0, cy0, Math.max(0, cx1 - cx0), Math.max(0, cy1 - cy0))
      ctx.clip()
      roundRectPath(ctx, x, y, w, h, img.radius)
      ctx.clip()
      ctx.globalAlpha = img.opacity
      ctx.drawImage(
        bmp,
        img.uvRect[0] * bmp.width,
        img.uvRect[1] * bmp.height,
        (img.uvRect[2] - img.uvRect[0]) * bmp.width,
        (img.uvRect[3] - img.uvRect[1]) * bmp.height,
        x,
        y,
        w,
        h
      )
      if (img.borderWidth > 0.05 && img.borderColor[3] > 0.002) {
        roundRectPath(ctx, x, y, w, h, img.radius)
        ctx.strokeStyle = rgbaCss(img.borderColor)
        ctx.lineWidth = img.borderWidth
        ctx.stroke()
      }
      ctx.restore()
    }

    for (const run of builder.runs) {
      if (run.layer !== layer) continue
      const [cx0, cy0, cx1, cy1] = run.clipRect
      ctx.save()
      ctx.beginPath()
      ctx.rect(cx0, cy0, Math.max(0, cx1 - cx0), Math.max(0, cy1 - cy0))
      ctx.clip()
      ctx.font = cssFontForStyle(run.styleId, 1)
      ctx.fillStyle = rgbaCss(run.color)
      ctx.textBaseline = "alphabetic"
      ctx.textAlign = "left"
      ctx.fillText(run.text, run.x, run.baselineY)
      ctx.restore()
    }
  }
  ctx.restore()
}

export function mountZeronWebGpuSurface(
  container: HTMLElement,
  options: MountZeronWebGpuOptions
): MountedZeronWebGpuSurface {
  const doc = container.ownerDocument
  const win = doc.defaultView ?? window

  let themeId: ZeronThemeId = options.initialThemeId ?? 0
  let frosted: boolean = options.initialFrosted ?? true
  let scrollY = Math.max(0, options.initialScrollY ?? 0)
  let contentHeight = Math.max(2400, scrollY + 1000)
  let hoverId: string | null = null
  let pressedId: string | null = null
  let lastHits: Array<ZeronHitTarget> = []
  let disposed = false
  let rafId = 0
  let webGpuPending = true
  let backend: "webgpu" | "canvas2d" = "canvas2d"
  let fallbackReason: string | null = "Initializing WebGPU..."
  let lastInstances = 0
  let lastGlyphs = 0
  let fps = 60
  let frameCounter = 0
  let fpsWindowStart = 0
  const startTimeMs = performance.now()

  const atlas = new ZeronWebGlyphAtlas(doc)

  const root = doc.createElement("div")
  root.setAttribute("data-zeron-gpu-host", "true")
  root.setAttribute("data-zeron-gpu-backend", backend)
  root.style.position = "relative"
  root.style.width = "100%"
  root.style.height = "100%"
  root.style.minHeight = "100vh"
  root.style.overflow = "hidden"
  root.style.userSelect = "none"
  root.style.touchAction = "pan-y"

  const canvas = doc.createElement("canvas")
  canvas.style.display = "block"
  canvas.style.width = "100%"
  canvas.style.height = "100%"
  root.appendChild(canvas)

  container.replaceChildren(root)

  // WebGPU handles (typed loosely to avoid @webgpu/types ambient requirement)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let gpuDevice: any = null
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let gpuCtx: any = null
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let uiPipeline: any = null
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let glyphPipeline: any = null
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let psiPipeline: any = null
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let imgPipeline: any = null
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let imgSampler: any = null
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let globalsBuf: any = null
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let psiBuf: any = null
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let psiBindGroup: any = null
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const imgUniformBufs: Array<any> = []
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const gpuTextures = new Map<string, any>()
  const loadedBitmaps = new Map<string, ImageBitmap>()
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let instancesBuf: any = null
  let instancesCap = 0
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let quadsBuf: any = null
  let quadsCap = 0
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let atlasBuf: any = null
  let uploadedAtlasRev = -1
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let uiBindGroup: any = null
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let glyphBindGroup: any = null
  let ctx2d: CanvasRenderingContext2D | null = null

  const globalsF32 = new Float32Array(THEME_GLOBALS_BYTES / 4)
  const psiF32 = new Float32Array(32 * PSI_STRIDE_FLOATS)
  const imgUniformF32 = new Float32Array(IMG_UNIFORM_BYTES / 4)
  let instancesF32 = new Float32Array(4096 * INSTANCE_STRIDE_FLOATS)
  let quadsF32 = new Float32Array(16384 * GLYPH_STRIDE_FLOATS)

  const GPU_USAGE_STORAGE = 0x0080
  const GPU_USAGE_UNIFORM = 0x0040
  const GPU_USAGE_COPY_DST = 0x0008
  const GPU_TEX_USAGE = 0x04 | 0x02 | 0x10 // TEXTURE_BINDING | COPY_DST | RENDER_ATTACHMENT

  const uploadBitmapToGpu = (key: string, bmp: ImageBitmap) => {
    if (!gpuDevice || disposed) return
    gpuTextures.get(key)?.destroy?.()
    const tex = gpuDevice.createTexture({
      size: [bmp.width, bmp.height, 1],
      format: "rgba8unorm",
      usage: GPU_TEX_USAGE
    })
    gpuDevice.queue.copyExternalImageToTexture(
      { source: bmp },
      { texture: tex },
      [bmp.width, bmp.height]
    )
    gpuTextures.set(key, tex)
  }

  if (options.images) {
    for (const [key, url] of Object.entries(options.images)) {
      void fetch(url)
        .then((r) => (r.ok ? r.blob() : null))
        .then((b) => (b ? createImageBitmap(b) : null))
        .then((bmp) => {
          if (!bmp || disposed) return
          loadedBitmaps.set(key, bmp)
          uploadBitmapToGpu(key, bmp)
        })
        .catch(() => {})
    }
  }

  const ensureGpuBuffers = (needInstances: number, needQuads: number) => {
    if (!gpuDevice) return
    let rebuildUi = false
    let rebuildGlyph = false

    const targetInst = Math.max(2048, 1 << Math.ceil(Math.log2(Math.max(1, needInstances))))
    if (!instancesBuf || targetInst > instancesCap) {
      instancesBuf?.destroy?.()
      instancesCap = targetInst
      instancesBuf = gpuDevice.createBuffer({
        size: instancesCap * INSTANCE_STRIDE_BYTES,
        usage: GPU_USAGE_STORAGE | GPU_USAGE_COPY_DST
      })
      if (instancesF32.length < instancesCap * INSTANCE_STRIDE_FLOATS) {
        instancesF32 = new Float32Array(instancesCap * INSTANCE_STRIDE_FLOATS)
      }
      rebuildUi = true
    }

    const targetQuads = Math.max(8192, 1 << Math.ceil(Math.log2(Math.max(1, needQuads))))
    if (!quadsBuf || targetQuads > quadsCap) {
      quadsBuf?.destroy?.()
      quadsCap = targetQuads
      quadsBuf = gpuDevice.createBuffer({
        size: quadsCap * GLYPH_STRIDE_BYTES,
        usage: GPU_USAGE_STORAGE | GPU_USAGE_COPY_DST
      })
      if (quadsF32.length < quadsCap * GLYPH_STRIDE_FLOATS) {
        quadsF32 = new Float32Array(quadsCap * GLYPH_STRIDE_FLOATS)
      }
      rebuildGlyph = true
    }

    if (rebuildUi || !uiBindGroup) {
      uiBindGroup = gpuDevice.createBindGroup({
        layout: uiPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: globalsBuf } },
          { binding: 1, resource: { buffer: instancesBuf } }
        ]
      })
    }

    if (rebuildGlyph || !glyphBindGroup) {
      glyphBindGroup = gpuDevice.createBindGroup({
        layout: glyphPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: globalsBuf } },
          { binding: 1, resource: { buffer: quadsBuf } },
          { binding: 2, resource: { buffer: atlasBuf } }
        ]
      })
    }
  }

  const initWebGpu = async () => {
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const navGpu = (navigator as any).gpu
      if (!navGpu) {
        fallbackReason = "navigator.gpu unavailable"
        webGpuPending = false
        ctx2d = canvas.getContext("2d")
        root.setAttribute("data-zeron-gpu-fallback-reason", fallbackReason)
        return
      }
      const adapter = await navGpu.requestAdapter({ powerPreference: "high-performance" })
      if (!adapter) {
        fallbackReason = "No WebGPU adapter"
        webGpuPending = false
        ctx2d = canvas.getContext("2d")
        root.setAttribute("data-zeron-gpu-fallback-reason", fallbackReason)
        return
      }
      const device = await adapter.requestDevice()
      if (disposed) {
        device.destroy?.()
        return
      }
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const wgpuCtx = canvas.getContext("webgpu") as any
      if (!wgpuCtx) {
        fallbackReason = "canvas.getContext('webgpu') returned null"
        webGpuPending = false
        ctx2d = canvas.getContext("2d")
        root.setAttribute("data-zeron-gpu-fallback-reason", fallbackReason)
        return
      }
      const format = navGpu.getPreferredCanvasFormat()
      wgpuCtx.configure({
        device,
        format,
        alphaMode: "premultiplied"
      })

      device.pushErrorScope("validation")

      const uiModule = device.createShaderModule({ label: "zeron_ui.wgsl", code: ZERON_UI_WGSL })
      const glyphModule = device.createShaderModule({
        label: "zeron_glyph.wgsl",
        code: ZERON_GLYPH_WGSL
      })
      const psiModule = device.createShaderModule({
        label: "zeron_psi_electricity.wgsl",
        code: ZERON_PSI_ELECTRICITY_WGSL
      })
      const imgModule = device.createShaderModule({
        label: "zeron_image_quad.wgsl",
        code: ZERON_IMAGE_QUAD_WGSL
      })

      const premulBlend = {
        color: {
          srcFactor: "one",
          dstFactor: "one-minus-src-alpha",
          operation: "add"
        },
        alpha: {
          srcFactor: "one",
          dstFactor: "one-minus-src-alpha",
          operation: "add"
        }
      }

      const uiP = device.createRenderPipeline({
        label: "ZeronUiPipeline",
        layout: "auto",
        vertex: { module: uiModule, entryPoint: "zeron_ui_vs" },
        fragment: {
          module: uiModule,
          entryPoint: "zeron_ui_fs",
          targets: [{ format, blend: premulBlend }]
        },
        primitive: { topology: "triangle-list" }
      })

      const glyphP = device.createRenderPipeline({
        label: "ZeronGlyphPipeline",
        layout: "auto",
        vertex: { module: glyphModule, entryPoint: "zeron_glyph_vs" },
        fragment: {
          module: glyphModule,
          entryPoint: "zeron_glyph_fs",
          targets: [{ format, blend: premulBlend }]
        },
        primitive: { topology: "triangle-list" }
      })

      const psiP = device.createRenderPipeline({
        label: "ZeronPsiElectricityPipeline",
        layout: "auto",
        vertex: { module: psiModule, entryPoint: "psi_vs" },
        fragment: {
          module: psiModule,
          entryPoint: "psi_fs",
          targets: [{ format, blend: premulBlend }]
        },
        primitive: { topology: "triangle-list" }
      })

      const imgP = device.createRenderPipeline({
        label: "ZeronImageQuadPipeline",
        layout: "auto",
        vertex: { module: imgModule, entryPoint: "img_vs" },
        fragment: {
          module: imgModule,
          entryPoint: "img_fs",
          targets: [{ format, blend: premulBlend }]
        },
        primitive: { topology: "triangle-list" }
      })

      const err = await device.popErrorScope()
      if (err) {
        fallbackReason = `WebGPU validation error: ${err.message}`
        webGpuPending = false
        ctx2d = canvas.getContext("2d")
        root.setAttribute("data-zeron-gpu-fallback-reason", fallbackReason)
        return
      }

      globalsBuf = device.createBuffer({
        size: 256,
        usage: GPU_USAGE_STORAGE | GPU_USAGE_COPY_DST
      })
      atlasBuf = device.createBuffer({
        size: ATLAS_DIM * ATLAS_DIM * 4,
        usage: GPU_USAGE_STORAGE | GPU_USAGE_COPY_DST
      })
      psiBuf = device.createBuffer({
        size: 32 * PSI_STRIDE_BYTES,
        usage: GPU_USAGE_STORAGE | GPU_USAGE_COPY_DST
      })
      psiBindGroup = device.createBindGroup({
        layout: psiP.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: { buffer: psiBuf } }]
      })
      imgSampler = device.createSampler({
        magFilter: "linear",
        minFilter: "linear",
        addressModeU: "clamp-to-edge",
        addressModeV: "clamp-to-edge"
      })
      imgUniformBufs.length = 0
      for (let i = 0; i < MAX_IMG_QUADS; i++) {
        imgUniformBufs.push(
          device.createBuffer({
            size: IMG_UNIFORM_BYTES,
            usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST
          })
        )
      }

      gpuDevice = device
      gpuCtx = wgpuCtx
      uiPipeline = uiP
      glyphPipeline = glyphP
      psiPipeline = psiP
      imgPipeline = imgP
      backend = "webgpu"
      webGpuPending = false
      fallbackReason = null
      root.setAttribute("data-zeron-gpu-backend", "webgpu")
      root.removeAttribute("data-zeron-gpu-fallback-reason")
      ensureGpuBuffers(2048, 8192)
      for (const [key, bmp] of loadedBitmaps.entries()) {
        uploadBitmapToGpu(key, bmp)
      }
    } catch (e) {
      fallbackReason = e instanceof Error ? e.message : String(e)
      webGpuPending = false
      ctx2d = canvas.getContext("2d")
      root.setAttribute("data-zeron-gpu-fallback-reason", fallbackReason)
    }
  }

  const measureViewport = () => {
    const rect = root.getBoundingClientRect()
    const vw = Math.max(320, Math.round(rect.width || win.innerWidth || 1280))
    const vh = Math.max(400, Math.round(rect.height || win.innerHeight || 820))
    const dpr = Math.max(1, Math.min(3, win.devicePixelRatio || 2))
    return { vw, vh, dpr }
  }

  const syncCanvasSize = (vw: number, vh: number, dpr: number) => {
    const pw = Math.round(vw * dpr)
    const ph = Math.round(vh * dpr)
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw
      canvas.height = ph
    }
  }

  const renderOneFrame = () => {
    if (disposed) return
    const now = performance.now()
    const timeSec = (now - startTimeMs) / 1000
    const { vw, vh, dpr } = measureViewport()
    syncCanvasSize(vw, vh, dpr)

    const maxScroll = Math.max(0, contentHeight - vh)
    if (scrollY > maxScroll) scrollY = maxScroll
    if (scrollY < 0) scrollY = 0

    const builder = new ZeronFrameBuilder({
      themeId,
      frosted,
      vw,
      vh,
      timeSec,
      scrollY,
      hoverId,
      pressedId,
      atlas
    })

    contentHeight = Math.max(vh, options.renderFrame(builder))
    lastHits = builder.hits
    lastInstances = builder.slabs.length

    if (backend === "webgpu" && gpuDevice && gpuCtx && uiPipeline && glyphPipeline) {
      const quads: Array<ZeronGlyphQuad> = []
      for (const run of builder.runs) {
        atlas.emitRunQuads(run, quads)
      }
      lastGlyphs = quads.length

      ensureGpuBuffers(builder.slabs.length + 16, quads.length + 64)

      const pal = builder.pal
      globalsF32[0] = vw * dpr
      globalsF32[1] = vh * dpr
      globalsF32[2] = dpr
      globalsF32[3] = 0
      globalsF32[4] = timeSec
      globalsF32[5] = 0.016
      globalsF32[6] = themeId
      globalsF32[7] = 0
      globalsF32.set(pal.window, 8)
      globalsF32.set(pal.surfaceBase, 12)
      globalsF32.set(pal.borderSubtle, 16)
      globalsF32.set(pal.textPrimary, 20)
      globalsF32.set(pal.textSecondary, 24)
      globalsF32.set(pal.accent, 28)
      globalsF32.set(pal.successInk, 32)
      globalsF32.set(pal.warningInk, 36)
      globalsF32.set(pal.dangerInk, 40)
      globalsF32.set(pal.infoInk, 44)
      gpuDevice.queue.writeBuffer(globalsBuf, 0, globalsF32.buffer, 0, THEME_GLOBALS_BYTES)

      // Pack slabs by painter's-order layer 0..3
      const slabStart = [0, 0, 0, 0]
      const slabCount = [0, 0, 0, 0]
      let slabCursor = 0
      for (let L = 0; L < LAYER_COUNT; L++) {
        slabStart[L] = slabCursor
        for (const s of builder.slabs) {
          if (s.layer !== L) continue
          const o = slabCursor * INSTANCE_STRIDE_FLOATS
          instancesF32[o + 0] = s.rect[0]
          instancesF32[o + 1] = s.rect[1]
          instancesF32[o + 2] = s.rect[2]
          instancesF32[o + 3] = s.rect[3]
          instancesF32[o + 4] = s.clipRect[0]
          instancesF32[o + 5] = s.clipRect[1]
          instancesF32[o + 6] = s.clipRect[2]
          instancesF32[o + 7] = s.clipRect[3]
          instancesF32[o + 8] = s.fillColor[0]
          instancesF32[o + 9] = s.fillColor[1]
          instancesF32[o + 10] = s.fillColor[2]
          instancesF32[o + 11] = s.fillColor[3]
          instancesF32[o + 12] = s.accentColor[0]
          instancesF32[o + 13] = s.accentColor[1]
          instancesF32[o + 14] = s.accentColor[2]
          instancesF32[o + 15] = s.accentColor[3]
          instancesF32[o + 16] = s.params[0]
          instancesF32[o + 17] = s.params[1]
          instancesF32[o + 18] = s.params[2]
          instancesF32[o + 19] = s.params[3]
          instancesF32[o + 20] = s.extra[0]
          instancesF32[o + 21] = s.extra[1]
          instancesF32[o + 22] = s.extra[2]
          instancesF32[o + 23] = s.extra[3]
          slabCursor += 1
        }
        slabCount[L] = slabCursor - slabStart[L]!
      }
      if (slabCursor > 0) {
        gpuDevice.queue.writeBuffer(
          instancesBuf,
          0,
          instancesF32.buffer,
          0,
          slabCursor * INSTANCE_STRIDE_BYTES
        )
      }

      // Pack glyph quads by layer 0..3
      const quadStart = [0, 0, 0, 0]
      const quadCount = [0, 0, 0, 0]
      let quadCursor = 0
      for (let L = 0; L < LAYER_COUNT; L++) {
        quadStart[L] = quadCursor
        for (const q of quads) {
          if (q.layer !== L) continue
          const o = quadCursor * GLYPH_STRIDE_FLOATS
          quadsF32[o + 0] = q.dstRect[0]
          quadsF32[o + 1] = q.dstRect[1]
          quadsF32[o + 2] = q.dstRect[2]
          quadsF32[o + 3] = q.dstRect[3]
          quadsF32[o + 4] = q.uvRect[0]
          quadsF32[o + 5] = q.uvRect[1]
          quadsF32[o + 6] = q.uvRect[2]
          quadsF32[o + 7] = q.uvRect[3]
          quadsF32[o + 8] = q.color[0]
          quadsF32[o + 9] = q.color[1]
          quadsF32[o + 10] = q.color[2]
          quadsF32[o + 11] = q.color[3]
          quadsF32[o + 12] = q.clipRect[0]
          quadsF32[o + 13] = q.clipRect[1]
          quadsF32[o + 14] = q.clipRect[2]
          quadsF32[o + 15] = q.clipRect[3]
          quadCursor += 1
        }
        quadCount[L] = quadCursor - quadStart[L]!
      }
      if (quadCursor > 0) {
        gpuDevice.queue.writeBuffer(
          quadsBuf,
          0,
          quadsF32.buffer,
          0,
          quadCursor * GLYPH_STRIDE_BYTES
        )
      }

      if (uploadedAtlasRev !== atlas.revision) {
        gpuDevice.queue.writeBuffer(atlasBuf, 0, atlas.data.buffer, 0, atlas.data.byteLength)
        uploadedAtlasRev = atlas.revision
      }

      // Pack Protoss Psionic Electricity panels by layer 0..3
      const psiStart = [0, 0, 0, 0]
      const psiCount = [0, 0, 0, 0]
      let psiCursor = 0
      for (let L = 0; L < LAYER_COUNT; L++) {
        psiStart[L] = psiCursor
        for (const pp of builder.psiPanels) {
          if (pp.layer !== L || psiCursor >= 32) continue
          const o = psiCursor * PSI_STRIDE_FLOATS
          psiF32[o + 0] = vw * dpr
          psiF32[o + 1] = vh * dpr
          psiF32[o + 2] = dpr
          psiF32[o + 3] = timeSec
          psiF32[o + 4] = pp.rect[0]
          psiF32[o + 5] = pp.rect[1]
          psiF32[o + 6] = pp.rect[2]
          psiF32[o + 7] = pp.rect[3]
          psiF32[o + 8] = pp.clipRect[0]
          psiF32[o + 9] = pp.clipRect[1]
          psiF32[o + 10] = pp.clipRect[2]
          psiF32[o + 11] = pp.clipRect[3]
          psiF32[o + 12] = pp.sceneRect[0]
          psiF32[o + 13] = pp.sceneRect[1]
          psiF32[o + 14] = pp.sceneRect[2]
          psiF32[o + 15] = pp.sceneRect[3]
          psiF32[o + 16] = pp.radius
          psiF32[o + 17] = pp.seed
          psiF32[o + 18] = pp.intensity
          psiF32[o + 19] = pp.borderAlpha
          psiCursor += 1
        }
        psiCount[L] = psiCursor - psiStart[L]!
      }
      if (psiCursor > 0 && psiBuf) {
        gpuDevice.queue.writeBuffer(psiBuf, 0, psiF32.buffer, 0, psiCursor * PSI_STRIDE_BYTES)
      }

      // Prepare image quad draw calls grouped by layer 0..3
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const imgDrawsByLayer: Array<Array<any>> = [[], [], [], []]
      let imgSlot = 0
      for (const im of builder.images) {
        if (imgSlot >= MAX_IMG_QUADS) break
        const tex = gpuTextures.get(im.key)
        if (!tex || !imgPipeline || !imgSampler) continue
        const uBuf = imgUniformBufs[imgSlot]!
        imgUniformF32[0] = vw * dpr
        imgUniformF32[1] = vh * dpr
        imgUniformF32[2] = dpr
        imgUniformF32[3] = im.radius
        imgUniformF32[4] = im.rect[0]
        imgUniformF32[5] = im.rect[1]
        imgUniformF32[6] = im.rect[2]
        imgUniformF32[7] = im.rect[3]
        imgUniformF32[8] = im.clipRect[0]
        imgUniformF32[9] = im.clipRect[1]
        imgUniformF32[10] = im.clipRect[2]
        imgUniformF32[11] = im.clipRect[3]
        imgUniformF32[12] = im.uvRect[0]
        imgUniformF32[13] = im.uvRect[1]
        imgUniformF32[14] = im.uvRect[2]
        imgUniformF32[15] = im.uvRect[3]
        imgUniformF32[16] = im.borderColor[0]
        imgUniformF32[17] = im.borderColor[1]
        imgUniformF32[18] = im.borderColor[2]
        imgUniformF32[19] = im.borderColor[3]
        imgUniformF32[20] = im.borderWidth
        imgUniformF32[21] = im.opacity
        imgUniformF32[22] = 0
        imgUniformF32[23] = 0
        gpuDevice.queue.writeBuffer(uBuf, 0, imgUniformF32.buffer, 0, IMG_UNIFORM_BYTES)
        const bgImg = gpuDevice.createBindGroup({
          layout: imgPipeline.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: uBuf } },
            { binding: 1, resource: imgSampler },
            { binding: 2, resource: tex.createView() }
          ]
        })
        imgDrawsByLayer[im.layer]?.push(bgImg)
        imgSlot += 1
      }

      const bg = pal.window
      const encoder = gpuDevice.createCommandEncoder()
      const pass = encoder.beginRenderPass({
        colorAttachments: [
          {
            view: gpuCtx.getCurrentTexture().createView(),
            clearValue: { r: bg[0], g: bg[1], b: bg[2], a: 1 },
            loadOp: "clear",
            storeOp: "store"
          }
        ]
      })

      for (let L = 0; L < LAYER_COUNT; L++) {
        if (psiCount[L]! > 0 && psiPipeline && psiBindGroup) {
          pass.setPipeline(psiPipeline)
          pass.setBindGroup(0, psiBindGroup)
          pass.draw(6, psiCount[L]!, 0, psiStart[L]!)
        }
        if (slabCount[L]! > 0) {
          pass.setPipeline(uiPipeline)
          pass.setBindGroup(0, uiBindGroup)
          pass.draw(6, slabCount[L]!, 0, slabStart[L]!)
        }
        const layerImgs = imgDrawsByLayer[L]!
        if (layerImgs.length > 0 && imgPipeline) {
          pass.setPipeline(imgPipeline)
          for (const bgImg of layerImgs) {
            pass.setBindGroup(0, bgImg)
            pass.draw(6, 1, 0, 0)
          }
        }
        if (quadCount[L]! > 0) {
          pass.setPipeline(glyphPipeline)
          pass.setBindGroup(0, glyphBindGroup)
          pass.draw(6, quadCount[L]!, 0, quadStart[L]!)
        }
      }

      pass.end()
      gpuDevice.queue.submit([encoder.finish()])
    } else if (!webGpuPending) {
      if (!ctx2d) ctx2d = canvas.getContext("2d")
      lastGlyphs = builder.runs.reduce((acc, r) => acc + r.text.length, 0)
      if (ctx2d) {
        paintCanvas2DFallback(ctx2d, builder, dpr, loadedBitmaps)
      }
    }

    frameCounter += 1
    if (fpsWindowStart === 0 || now - fpsWindowStart >= 500) {
      if (fpsWindowStart > 0) {
        fps = Math.max(1, Math.round((frameCounter * 1000) / (now - fpsWindowStart)))
      }
      frameCounter = 0
      fpsWindowStart = now
      root.setAttribute("data-zeron-gpu-instances", String(lastInstances))
      root.setAttribute("data-zeron-gpu-glyphs", String(lastGlyphs))
      options.onTelemetry?.({
        backend,
        instances: lastInstances,
        glyphs: lastGlyphs,
        hits: lastHits.length,
        fps,
        themeId,
        frosted,
        fallbackReason
      })
    }

    rafId = win.requestAnimationFrame(renderOneFrame)
  }

  const findHitAt = (clientX: number, clientY: number): ZeronHitTarget | null => {
    const rect = canvas.getBoundingClientRect()
    const x = clientX - rect.left
    const y = clientY - rect.top
    for (let i = lastHits.length - 1; i >= 0; i--) {
      const h = lastHits[i]!
      if (x >= h.x && x <= h.x + h.w && y >= h.y && y <= h.y + h.h) {
        return h
      }
    }
    return null
  }

  const onPointerMove = (ev: PointerEvent) => {
    const hit = findHitAt(ev.clientX, ev.clientY)
    hoverId = hit?.id ?? null
    canvas.style.cursor = hit?.cursor ?? "default"
  }

  const onPointerDown = (ev: PointerEvent) => {
    const hit = findHitAt(ev.clientX, ev.clientY)
    pressedId = hit?.id ?? null
  }

  const onPointerUp = (ev: PointerEvent) => {
    const hit = findHitAt(ev.clientX, ev.clientY)
    const wasPressed = pressedId
    pressedId = null
    if (hit && hit.id === wasPressed) {
      hit.onClick?.()
    }
  }

  const onPointerLeave = () => {
    hoverId = null
    pressedId = null
    canvas.style.cursor = "default"
  }

  const onWheel = (ev: WheelEvent) => {
    ev.preventDefault()
    const { vh } = measureViewport()
    const maxScroll = Math.max(0, contentHeight - vh)
    scrollY = Math.max(0, Math.min(maxScroll, scrollY + ev.deltaY))
  }

  const onKeyDown = (ev: KeyboardEvent) => {
    const tag = (ev.target as HTMLElement | null)?.tagName
    if (tag === "INPUT" || tag === "TEXTAREA") return
    if ((ev.key === "t" || ev.key === "T") && !options.lockTheme) {
      themeId = ((themeId + 1) % 4) as ZeronThemeId
      options.onThemeChange?.(themeId, frosted)
    } else if (ev.key === "f" || ev.key === "F") {
      frosted = !frosted
      options.onThemeChange?.(themeId, frosted)
    } else if (ev.key === "PageDown" || ev.key === " ") {
      ev.preventDefault()
      const { vh } = measureViewport()
      scrollY = Math.min(Math.max(0, contentHeight - vh), scrollY + vh * 0.75)
    } else if (ev.key === "PageUp") {
      ev.preventDefault()
      const { vh } = measureViewport()
      scrollY = Math.max(0, scrollY - vh * 0.75)
    }
  }

  canvas.addEventListener("pointermove", onPointerMove)
  canvas.addEventListener("pointerdown", onPointerDown)
  canvas.addEventListener("pointerup", onPointerUp)
  canvas.addEventListener("pointerleave", onPointerLeave)
  canvas.addEventListener("wheel", onWheel, { passive: false })
  win.addEventListener("keydown", onKeyDown)

  // Reset glyph atlas once Psionic webfonts finish loading so WebGPU glyphs use exact variable font
  if (doc.fonts?.ready) {
    void doc.fonts.ready.then(() => {
      if (!disposed) {
        atlas.reset()
        uploadedAtlasRev = -1
      }
    })
  }

  void initWebGpu()
  rafId = win.requestAnimationFrame(renderOneFrame)

  return {
    root,
    canvas,
    setTheme(next: ZeronThemeId) {
      themeId = next
      options.onThemeChange?.(themeId, frosted)
    },
    setFrosted(next: boolean) {
      frosted = next
      options.onThemeChange?.(themeId, frosted)
    },
    scrollTo(y: number) {
      const { vh } = measureViewport()
      scrollY = Math.max(0, Math.min(Math.max(0, contentHeight - vh), y))
    },
    requestRedraw() {
      // Continuous rAF loop handles animated shaders cleanly
    },
    getTelemetry() {
      return {
        backend,
        instances: lastInstances,
        glyphs: lastGlyphs,
        hits: lastHits.length,
        fps,
        themeId,
        frosted,
        fallbackReason
      }
    },
    dispose() {
      disposed = true
      win.cancelAnimationFrame(rafId)
      canvas.removeEventListener("pointermove", onPointerMove)
      canvas.removeEventListener("pointerdown", onPointerDown)
      canvas.removeEventListener("pointerup", onPointerUp)
      canvas.removeEventListener("pointerleave", onPointerLeave)
      canvas.removeEventListener("wheel", onWheel)
      win.removeEventListener("keydown", onKeyDown)
      globalsBuf?.destroy?.()
      instancesBuf?.destroy?.()
      quadsBuf?.destroy?.()
      atlasBuf?.destroy?.()
      gpuDevice?.destroy?.()
    }
  }
}
