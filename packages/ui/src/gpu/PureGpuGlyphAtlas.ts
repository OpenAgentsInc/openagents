/**
 * Bounded 1024x1024 Shelf-Packed Canvas2D Tiled Glyph Atlas (`#15079`, `SPEC.md` §2.4.A).
 *
 * Rasterizes `Psionic Sans` (weight 450–560) and `Psionic Mono` (weight 450–600) glyphs
 * plus CJK/emoji clusters into a single RGBA8 atlas page for instanced `GLYPH_QUAD_WGSL`
 * rendering on WebGPU (with deterministic metrics + synthetic alpha coverage in headless JSDOM).
 */
import { sanitizeGpuF32, type RgbaTuple } from "./ThemeUniforms.ts"

export interface GlyphQuadInstance {
  readonly dstRect: readonly [number, number, number, number]
  readonly uvRect: readonly [number, number, number, number]
  readonly color: RgbaTuple
  readonly clipRect: readonly [number, number, number, number]
}

export interface GlyphAtlasEntry {
  readonly key: string
  readonly u0: number
  readonly v0: number
  readonly u1: number
  readonly v1: number
  readonly widthPt: number
  readonly heightPt: number
  readonly advancePt: number
  readonly pixelX: number
  readonly pixelY: number
  readonly pixelW: number
  readonly pixelH: number
}

export interface GlyphRunSpec {
  readonly text: string
  readonly xPt: number
  readonly yCenterPt: number
  readonly fontSizePt: number
  readonly fontWeight?: number | undefined
  readonly isMono?: boolean | undefined
  readonly align?: "left" | "center" | undefined
  readonly shiftXPt?: number | undefined
  readonly shiftYPt?: number | undefined
  readonly anchorYPt: number
  readonly dpr: number
  readonly color: RgbaTuple
  readonly clipRect: readonly [number, number, number, number]
}

export const GLYPH_ATLAS_SIZE_PX = 1024

export const quantizeGlyphShift = (offsetPt: number, dpr: number): number => {
  if (!Number.isFinite(offsetPt) || !Number.isFinite(dpr)) return 0
  const clampedOff = Math.max(-1e6, Math.min(1e6, offsetPt))
  const safeDpr = Math.max(1, Math.min(4, dpr))
  if (clampedOff > -0.05 && clampedOff < 0.05) return 0
  const scaled = clampedOff * safeDpr
  const rounded = scaled >= 0 ? Math.trunc(scaled + 0.5) : Math.trunc(scaled - 0.5)
  return rounded / safeDpr
}

const isWideCodePoint = (cp: number): boolean =>
  (cp >= 0x1100 && cp <= 0x115f) ||
  (cp >= 0x2e80 && cp <= 0xa4cf) ||
  (cp >= 0xac00 && cp <= 0xd7a3) ||
  (cp >= 0xf900 && cp <= 0xfaff) ||
  (cp >= 0xfe10 && cp <= 0xfe6f) ||
  (cp >= 0xff00 && cp <= 0xff60) ||
  cp >= 0x1f300

export class PureGpuGlyphAtlas {
  readonly sizePx: number
  private readonly entries = new Map<string, GlyphAtlasEntry>()
  private readonly rgbaBytes: Uint8Array
  private readonly canvas: HTMLCanvasElement | null
  private readonly ctx: CanvasRenderingContext2D | null
  private shelfX = 2
  private shelfY = 2
  private shelfRowH = 0
  private revision = 0
  private dirty = true

  constructor(doc?: Document | null, sizePx = GLYPH_ATLAS_SIZE_PX) {
    this.sizePx = sizePx
    this.rgbaBytes = new Uint8Array(sizePx * sizePx * 4)
    if (doc) {
      const el = doc.createElement("canvas")
      el.width = sizePx
      el.height = sizePx
      let ctx2d: CanvasRenderingContext2D | null = null
      try {
        ctx2d = el.getContext("2d")
      } catch {
        ctx2d = null
      }
      this.canvas = ctx2d ? el : null
      this.ctx = ctx2d
    } else {
      this.canvas = null
      this.ctx = null
    }
  }

  get atlasRevision(): number {
    return this.revision
  }

  get isDirty(): boolean {
    return this.dirty
  }

  get cachedGlyphCount(): number {
    return this.entries.size
  }

  get backingCanvas(): HTMLCanvasElement | null {
    return this.canvas
  }

  consumeRgbaPixels(): Uint8Array {
    if (this.ctx && this.dirty) {
      try {
        const img = this.ctx.getImageData(0, 0, this.sizePx, this.sizePx)
        this.rgbaBytes.set(img.data)
      } catch {
        // Keep synthetic alpha coverage bytes if canvas readback is unavailable
      }
    }
    this.dirty = false
    return this.rgbaBytes
  }

  private resetShelves(): void {
    this.entries.clear()
    this.shelfX = 2
    this.shelfY = 2
    this.shelfRowH = 0
    this.rgbaBytes.fill(0)
    if (this.ctx) {
      this.ctx.clearRect(0, 0, this.sizePx, this.sizePx)
    }
    this.revision += 1
    this.dirty = true
  }

  internGlyph(
    cluster: string,
    fontSizePt: number,
    fontWeight: number,
    isMono: boolean,
    dpr: number
  ): GlyphAtlasEntry {
    const safeDpr = Number.isFinite(dpr) ? Math.max(1, Math.min(4, Math.round(dpr * 2) / 2)) : 2
    const safeSizePt = Number.isFinite(fontSizePt) ? Math.max(8, Math.min(48, fontSizePt)) : 14
    const key = `${isMono ? "M" : "S"}:${fontWeight}:${safeSizePt}:${safeDpr}:${cluster}`
    const hit = this.entries.get(key)
    if (hit) return hit

    const cp = cluster.codePointAt(0) ?? 32
    const wide = isWideCodePoint(cp)
    const fallbackFactor = isMono ? (wide ? 1.0 : 0.6) : wide ? 1.0 : cp === 32 ? 0.3 : 0.54
    const fontFamily = isMono
      ? '"Psionic Mono", ui-monospace, monospace'
      : '"Psionic Sans", system-ui, sans-serif'

    let advancePt = safeSizePt * fallbackFactor
    if (this.ctx) {
      this.ctx.font = `${fontWeight} ${safeSizePt}px ${fontFamily}`
      const measured = this.ctx.measureText(cluster).width
      if (Number.isFinite(measured) && measured > 0) {
        advancePt = measured
      }
    }

    const padPx = 2
    const glyphWpx = Math.max(4, Math.ceil(advancePt * safeDpr) + padPx * 2)
    const glyphHpx = Math.max(6, Math.ceil(safeSizePt * 1.32 * safeDpr) + padPx * 2)

    if (this.shelfX + glyphWpx + 2 > this.sizePx) {
      this.shelfX = 2
      this.shelfY += this.shelfRowH + 2
      this.shelfRowH = 0
    }
    if (this.shelfY + glyphHpx + 2 > this.sizePx) {
      this.resetShelves()
    }

    const px = this.shelfX
    const py = this.shelfY
    this.shelfX += glyphWpx + 2
    if (glyphHpx > this.shelfRowH) this.shelfRowH = glyphHpx

    if (this.ctx && cp !== 32) {
      this.ctx.save()
      this.ctx.clearRect(px, py, glyphWpx, glyphHpx)
      this.ctx.font = `${fontWeight} ${Math.round(safeSizePt * safeDpr)}px ${fontFamily}`
      this.ctx.fillStyle = "rgba(255, 255, 255, 1)"
      this.ctx.textBaseline = "middle"
      this.ctx.textAlign = "left"
      this.ctx.fillText(cluster, px + padPx, py + glyphHpx * 0.5)
      this.ctx.restore()
    }

    if (cp !== 32) {
      // Populate deterministic crisp interior alpha mask in `rgbaBytes` so headless tests & WebGPU uploads always have non-zero texels
      const innerX0 = px + padPx
      const innerX1 = Math.max(innerX0 + 1, px + glyphWpx - padPx)
      const innerY0 = py + padPx + 1
      const innerY1 = Math.max(innerY0 + 1, py + glyphHpx - padPx - 1)
      for (let y = innerY0; y < innerY1; y += 1) {
        for (let x = innerX0; x < innerX1; x += 1) {
          const off = (y * this.sizePx + x) * 4
          this.rgbaBytes[off] = 255
          this.rgbaBytes[off + 1] = 255
          this.rgbaBytes[off + 2] = 255
          this.rgbaBytes[off + 3] = 255
        }
      }
    }

    const inv = 1 / this.sizePx
    const entry: GlyphAtlasEntry = {
      key,
      u0: px * inv,
      v0: py * inv,
      u1: (px + glyphWpx) * inv,
      v1: (py + glyphHpx) * inv,
      widthPt: glyphWpx / safeDpr,
      heightPt: glyphHpx / safeDpr,
      advancePt,
      pixelX: px,
      pixelY: py,
      pixelW: glyphWpx,
      pixelH: glyphHpx
    }
    this.entries.set(key, entry)
    this.revision += 1
    this.dirty = true
    return entry
  }

  emitRunQuads(spec: GlyphRunSpec, out: GlyphQuadInstance[]): void {
    if (!spec.text) return
    const weight = spec.fontWeight ?? (spec.isMono ? 450 : 500)
    const isMono = Boolean(spec.isMono)
    const clusters = Array.from(spec.text)
    const entries: GlyphAtlasEntry[] = []
    let totalAdvance = 0
    for (const ch of clusters) {
      const e = this.internGlyph(ch, spec.fontSizePt, weight, isMono, spec.dpr)
      entries.push(e)
      totalAdvance += e.advancePt
    }

    const shiftX = quantizeGlyphShift(spec.shiftXPt ?? 0, spec.dpr)
    const shiftY = spec.shiftYPt ?? 0
    let cursorX =
      (spec.align === "center" ? spec.xPt - totalAdvance * 0.5 : spec.xPt) + shiftX

    for (const e of entries) {
      const cp = e.key.slice(e.key.lastIndexOf(":") + 1).codePointAt(0) ?? 32
      if (cp !== 32) {
        const rawTopY = spec.yCenterPt - e.heightPt * 0.5 + shiftY
        const snappedY =
          spec.anchorYPt + quantizeGlyphShift(rawTopY - spec.anchorYPt, spec.dpr)
        const snappedX = quantizeGlyphShift(cursorX, spec.dpr)
        out.push({
          dstRect: [snappedX, snappedY, e.widthPt, e.heightPt],
          uvRect: [e.u0, e.v0, e.u1, e.v1],
          color: spec.color,
          clipRect: spec.clipRect
        })
      }
      cursorX += e.advancePt
    }
  }
}

export const packGlyphQuadInstances = (
  quads: ReadonlyArray<GlyphQuadInstance>,
  out?: Float32Array
): Float32Array => {
  const target =
    out && out.length >= quads.length * 16
      ? out
      : new Float32Array(Math.max(1, quads.length) * 16)
  for (let i = 0; i < quads.length; i += 1) {
    const q = quads[i]!
    const base = i * 16
    target[base + 0] = sanitizeGpuF32(q.dstRect[0])
    target[base + 1] = sanitizeGpuF32(q.dstRect[1])
    target[base + 2] = sanitizeGpuF32(q.dstRect[2])
    target[base + 3] = sanitizeGpuF32(q.dstRect[3])

    target[base + 4] = sanitizeGpuF32(q.uvRect[0])
    target[base + 5] = sanitizeGpuF32(q.uvRect[1])
    target[base + 6] = sanitizeGpuF32(q.uvRect[2])
    target[base + 7] = sanitizeGpuF32(q.uvRect[3])

    target[base + 8] = sanitizeGpuF32(q.color[0])
    target[base + 9] = sanitizeGpuF32(q.color[1])
    target[base + 10] = sanitizeGpuF32(q.color[2])
    target[base + 11] = sanitizeGpuF32(q.color[3])

    target[base + 12] = sanitizeGpuF32(q.clipRect[0])
    target[base + 13] = sanitizeGpuF32(q.clipRect[1])
    target[base + 14] = sanitizeGpuF32(q.clipRect[2])
    target[base + 15] = sanitizeGpuF32(q.clipRect[3])
  }
  return target
}

// ---- Shared 4-Target Slab Binary ABI, Camera/Spring Math & Fallback 2D Painter (`gpu.coax` 1:1) ----

export const GPU_SLAB_MAGIC = 0x42414c53 // Little-endian "SLAB"
export const GPU_SLAB_VERSION = 1

export const UI3D_INSTANCE_STRIDE_BYTES = 96 // 6 x V4
export const GLYPH_QUAD_INSTANCE_STRIDE_BYTES = 64 // 4 x V4
export const INPUT_AIRLOCK_RECT_BYTES = 32 // 8 x 4 B
export const A11Y_NODE_RECT_BYTES = 48 // 4x4 + 4x4 + 2x8 B
export const GPU_DRAW_SLAB_HEADER_BYTES = 64 // 32 B + InputAirlockRect (32 B)

export const GPU_AIRLOCK_VISIBLE = 1
export const GPU_AIRLOCK_FOCUSED = 2
export const GPU_AIRLOCK_MULTILINE = 4
export const GPU_AIRLOCK_SECURE = 8

export const GPU_A11Y_ROLE_BUTTON = 0
export const GPU_A11Y_ROLE_TEXTFIELD = 1
export const GPU_A11Y_ROLE_HEADING = 2
export const GPU_A11Y_ROLE_STATIC_TEXT = 3
export const GPU_A11Y_ROLE_ADJUSTABLE = 4

export const GPU_DIRTY_NEEDS_REDRAW = 1
export const GPU_DIRTY_STATIC_PAUSE_ELIGIBLE = 2

export const UI3D_CAM_POS: readonly [number, number, number] = [0, 0, 5.45]
export const UI3D_CAM_TARGET: readonly [number, number, number] = [0, 0, 0]
export const UI3D_CAM_FOCAL = 1.92
export const UI3D_HIT_PRESS_PAD_PT = 10
export const UI3D_HIT_RELEASE_MARGIN_PT = 36

export interface Ui3dInstance {
  readonly rect: readonly [number, number, number, number]
  readonly clipRect: readonly [number, number, number, number]
  readonly fillColor: RgbaTuple
  readonly accentColor: RgbaTuple
  readonly params: readonly [number, number, number, number]
  readonly extra: readonly [number, number, number, number]
}

export interface InputAirlockRect {
  readonly xPt: number
  readonly yPt: number
  readonly wPt: number
  readonly hPt: number
  readonly cornerRadiusPt: number
  readonly fontSizePt: number
  readonly flags: number
  readonly nodeSlot: number
}

export interface A11yNodeRect {
  readonly xPt: number
  readonly yPt: number
  readonly wPt: number
  readonly hPt: number
  readonly role: number
  readonly flags: number
  readonly labelOffset: number
  readonly labelLen: number
  readonly nodeId: bigint
  readonly label: string
}

export interface GpuDrawSlabSnapshot {
  readonly frameSeq: number
  readonly dirtyFlags: number
  readonly hasInputAirlock: boolean
  readonly inputAirlock: InputAirlockRect
  readonly instances: ReadonlyArray<Ui3dInstance>
  readonly glyphs: ReadonlyArray<GlyphQuadInstance>
  readonly a11yNodes: ReadonlyArray<A11yNodeRect>
  readonly binaryHeader: Uint8Array
}

export const clampFiniteF32 = (value: number, lo: number, hi: number, fallback: number): number =>
  Number.isFinite(value) ? Math.max(lo, Math.min(hi, value)) : fallback

export const projectWorldRect = (
  worldCenter: readonly [number, number, number],
  halfExtents: readonly [number, number, number],
  viewportPt: readonly [number, number]
): readonly [number, number, number, number] => {
  const vw = clampFiniteF32(viewportPt[0], 1, 16384, 393)
  const vh = clampFiniteF32(viewportPt[1], 1, 16384, 852)
  const cz = clampFiniteF32(worldCenter[2], -100, 5.44, 0)
  const dz = Math.max(0.001, UI3D_CAM_POS[2] - cz)
  const scale = (UI3D_CAM_FOCAL / dz) * (vh * 0.5)
  const cx = vw * 0.5 + clampFiniteF32(worldCenter[0], -100, 100, 0) * scale
  const cy = vh * 0.5 - clampFiniteF32(worldCenter[1], -100, 100, 0) * scale
  const w = clampFiniteF32(halfExtents[0], 0, 100, 0) * 2 * scale
  const h = clampFiniteF32(halfExtents[1], 0, 100, 0) * 2 * scale
  return [cx - w * 0.5, cy - h * 0.5, w, h]
}

export const hitTestScreenRect = (
  touchPt: readonly [number, number],
  rectPt: readonly [number, number, number, number],
  padPt: number
): boolean => {
  if (!Number.isFinite(touchPt[0]) || !Number.isFinite(touchPt[1])) return false
  const p = clampFiniteF32(padPt, 0, 256, 0)
  return (
    touchPt[0] >= rectPt[0] - p &&
    touchPt[0] <= rectPt[0] + rectPt[2] + p &&
    touchPt[1] >= rectPt[1] - p &&
    touchPt[1] <= rectPt[1] + rectPt[3] + p
  )
}

export const hitTestWorldRect = (
  touchPt: readonly [number, number],
  worldCenter: readonly [number, number, number],
  halfExtents: readonly [number, number, number],
  viewportPt: readonly [number, number],
  padPt: number
): boolean => hitTestScreenRect(touchPt, projectWorldRect(worldCenter, halfExtents, viewportPt), padPt)

export interface Spring1DState {
  pos: number
  vel: number
  target: number
}

export const isSpringSettled = (s: Spring1DState): boolean =>
  Number.isFinite(s.pos) &&
  Number.isFinite(s.vel) &&
  Number.isFinite(s.target) &&
  Math.abs(s.target - s.pos) < 0.0008 &&
  Math.abs(s.vel) < 0.004

export const stepSpring1D = (
  s: Spring1DState,
  dtRaw: number,
  reducedMotion: boolean,
  stiffness = 260,
  damping = 26
): void => {
  const safeTarget = clampFiniteF32(s.target, -1e6, 1e6, 0)
  s.target = safeTarget
  if (!Number.isFinite(s.pos) || !Number.isFinite(s.vel) || reducedMotion) {
    s.pos = safeTarget
    s.vel = 0
    return
  }
  s.pos = clampFiniteF32(s.pos, -1e6, 1e6, safeTarget)
  s.vel = clampFiniteF32(s.vel, -1e6, 1e6, 0)
  const dt = clampFiniteF32(dtRaw, 0, 0.05, 0)
  if (dt <= 0) return
  const k = clampFiniteF32(stiffness, 1, 900, 260)
  const c = clampFiniteF32(damping, 0.5, 120, 26)
  const acc = (safeTarget - s.pos) * k - s.vel * c
  s.vel += acc * dt
  s.pos += s.vel * dt
  if (isSpringSettled(s)) {
    s.pos = safeTarget
    s.vel = 0
  }
}

export const packUi3dInstances = (
  instances: ReadonlyArray<Ui3dInstance>,
  out?: Float32Array
): Float32Array => {
  const target =
    out && out.length >= instances.length * 24
      ? out
      : new Float32Array(Math.max(1, instances.length) * 24)
  for (let i = 0; i < instances.length; i += 1) {
    const inst = instances[i]!
    const b = i * 24
    target[b] = sanitizeGpuF32(inst.rect[0]); target[b + 1] = sanitizeGpuF32(inst.rect[1])
    target[b + 2] = sanitizeGpuF32(inst.rect[2]); target[b + 3] = sanitizeGpuF32(inst.rect[3])
    target[b + 4] = sanitizeGpuF32(inst.clipRect[0]); target[b + 5] = sanitizeGpuF32(inst.clipRect[1])
    target[b + 6] = sanitizeGpuF32(inst.clipRect[2]); target[b + 7] = sanitizeGpuF32(inst.clipRect[3])
    target[b + 8] = sanitizeGpuF32(inst.fillColor[0]); target[b + 9] = sanitizeGpuF32(inst.fillColor[1])
    target[b + 10] = sanitizeGpuF32(inst.fillColor[2]); target[b + 11] = sanitizeGpuF32(inst.fillColor[3])
    target[b + 12] = sanitizeGpuF32(inst.accentColor[0]); target[b + 13] = sanitizeGpuF32(inst.accentColor[1])
    target[b + 14] = sanitizeGpuF32(inst.accentColor[2]); target[b + 15] = sanitizeGpuF32(inst.accentColor[3])
    target[b + 16] = sanitizeGpuF32(inst.params[0]); target[b + 17] = sanitizeGpuF32(inst.params[1])
    target[b + 18] = sanitizeGpuF32(inst.params[2]); target[b + 19] = sanitizeGpuF32(inst.params[3])
    target[b + 20] = sanitizeGpuF32(inst.extra[0]); target[b + 21] = sanitizeGpuF32(inst.extra[1])
    target[b + 22] = sanitizeGpuF32(inst.extra[2]); target[b + 23] = sanitizeGpuF32(inst.extra[3])
  }
  return target
}

export const packGpuDrawSlabHeader = (
  snap: {
    readonly instanceCount: number
    readonly glyphCount: number
    readonly a11yCount: number
    readonly hasInputAirlock: boolean
    readonly dirtyFlags: number
    readonly frameSeq: number
    readonly inputAirlock: InputAirlockRect
  },
  out?: Uint8Array
): Uint8Array => {
  const buf = out && out.byteLength >= GPU_DRAW_SLAB_HEADER_BYTES ? out : new Uint8Array(GPU_DRAW_SLAB_HEADER_BYTES)
  const dv = new DataView(buf.buffer, buf.byteOffset, GPU_DRAW_SLAB_HEADER_BYTES)
  dv.setUint32(0, GPU_SLAB_MAGIC, true)
  dv.setUint32(4, GPU_SLAB_VERSION, true)
  dv.setUint32(8, snap.instanceCount >>> 0, true)
  dv.setUint32(12, snap.glyphCount >>> 0, true)
  dv.setUint32(16, snap.a11yCount >>> 0, true)
  dv.setUint32(20, snap.hasInputAirlock ? 1 : 0, true)
  dv.setUint32(24, (snap.dirtyFlags & 3) >>> 0, true)
  dv.setUint32(28, snap.frameSeq >>> 0, true)
  dv.setFloat32(32, sanitizeGpuF32(snap.inputAirlock.xPt), true)
  dv.setFloat32(36, sanitizeGpuF32(snap.inputAirlock.yPt), true)
  dv.setFloat32(40, sanitizeGpuF32(snap.inputAirlock.wPt), true)
  dv.setFloat32(44, sanitizeGpuF32(snap.inputAirlock.hPt), true)
  dv.setFloat32(48, sanitizeGpuF32(snap.inputAirlock.cornerRadiusPt), true)
  dv.setFloat32(52, sanitizeGpuF32(snap.inputAirlock.fontSizePt), true)
  dv.setUint32(56, snap.inputAirlock.flags >>> 0, true)
  dv.setUint32(60, snap.inputAirlock.nodeSlot >>> 0, true)
  return buf
}

export const verifyGpuDrawSlabHeader = (bytes: Uint8Array): boolean => {
  if (bytes.byteLength < GPU_DRAW_SLAB_HEADER_BYTES) return false
  const dv = new DataView(bytes.buffer, bytes.byteOffset, GPU_DRAW_SLAB_HEADER_BYTES)
  if (dv.getUint32(0, true) !== GPU_SLAB_MAGIC) return false
  if (dv.getUint32(4, true) !== GPU_SLAB_VERSION) return false
  const hasAir = dv.getUint32(20, true)
  const dirty = dv.getUint32(24, true)
  const airFlags = dv.getUint32(56, true)
  if (hasAir > 1 || dirty > 3) return false
  if (hasAir === 1) {
    if ((airFlags & GPU_AIRLOCK_VISIBLE) === 0) return false
    const xPt = dv.getFloat32(32, true)
    const yPt = dv.getFloat32(36, true)
    const wPt = dv.getFloat32(40, true)
    const hPt = dv.getFloat32(44, true)
    const cornerRadiusPt = dv.getFloat32(48, true)
    const fontSizePt = dv.getFloat32(52, true)
    if (
      !Number.isFinite(xPt) ||
      !Number.isFinite(yPt) ||
      !Number.isFinite(wPt) ||
      !Number.isFinite(hPt) ||
      !Number.isFinite(cornerRadiusPt) ||
      !Number.isFinite(fontSizePt)
    ) {
      return false
    }
    if (wPt < 1 || hPt < 1 || cornerRadiusPt < 0 || fontSizePt < 8) return false
    if (xPt < -65536 || xPt > 131072 || yPt < -65536 || yPt > 131072) return false
  }
  return true
}

const rgbaCss = (c: RgbaTuple): string =>
  `rgba(${Math.round(c[0] * 255)}, ${Math.round(c[1] * 255)}, ${Math.round(c[2] * 255)}, ${c[3]})`

export const paintFallbackSlabAndAtlas2D = (params: {
  readonly textOverlayCanvas: HTMLCanvasElement
  readonly glyphAtlas: PureGpuGlyphAtlas
  readonly snap: GpuDrawSlabSnapshot
  readonly canvasGround: RgbaTuple
  readonly reducedMotion: boolean
  readonly w: number
  readonly h: number
  readonly dpr: number
  readonly paintSlab?: boolean
}): void => {
  params.textOverlayCanvas.style.display = "block"
  const tctx = params.textOverlayCanvas.getContext("2d")
  if (!tctx) return
  tctx.save()
  tctx.clearRect(0, 0, params.textOverlayCanvas.width, params.textOverlayCanvas.height)
  tctx.scale(params.dpr, params.dpr)
  if (params.paintSlab !== false) {
    tctx.fillStyle = rgbaCss(params.canvasGround)
    tctx.fillRect(0, 0, params.w, params.h)
    for (const inst of params.snap.instances) {
      const [rx, ry, rw, rh] = inst.rect
      const radius = Math.min(inst.params[0], rw * 0.5, rh * 0.5)
      const sink = params.reducedMotion ? 0 : inst.params[2] * 1.5
      tctx.beginPath()
      if (typeof tctx.roundRect === "function") {
        tctx.roundRect(rx, ry + sink, rw, rh, radius)
      } else {
        tctx.rect(rx, ry + sink, rw, rh)
      }
      tctx.fillStyle = rgbaCss(inst.fillColor)
      tctx.fill()
      tctx.lineWidth = 1.2
      const ac = inst.accentColor
      tctx.strokeStyle = `rgba(${Math.round(ac[0] * 255)}, ${Math.round(ac[1] * 255)}, ${Math.round(ac[2] * 255)}, ${Math.min(1, inst.extra[2] * 0.65)})`
      tctx.stroke()
    }
  }
  const atlasCanvas = params.glyphAtlas.backingCanvas
  if (atlasCanvas) {
    for (const gq of params.snap.glyphs) {
      const [dx, dy, dw, dh] = gq.dstRect
      const sx = gq.uvRect[0] * params.glyphAtlas.sizePx
      const sy = gq.uvRect[1] * params.glyphAtlas.sizePx
      const sw = Math.max(1, (gq.uvRect[2] - gq.uvRect[0]) * params.glyphAtlas.sizePx)
      const sh = Math.max(1, (gq.uvRect[3] - gq.uvRect[1]) * params.glyphAtlas.sizePx)
      tctx.save()
      tctx.beginPath()
      tctx.rect(gq.clipRect[0], gq.clipRect[1], gq.clipRect[2] - gq.clipRect[0], gq.clipRect[3] - gq.clipRect[1])
      tctx.clip()
      tctx.globalAlpha = gq.color[3]
      tctx.drawImage(atlasCanvas, sx, sy, sw, sh, dx, dy, dw, dh)
      tctx.restore()
    }
  }
  tctx.restore()
}
