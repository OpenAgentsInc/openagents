/**
 * Multi-theme GPU uniform resolver and 192-byte (`12 x V4`) `ThemeGpuGlobals` packer
 * (`#15053`, `SPEC.md` §2.4.A & §2.5, `docs/mobile/coalesce-spec.md` §4.4).
 *
 * Resolves `darklit` (`0`), `arcade` (`1`), and `psionic` (`2`) token palettes plus
 * live `--oa-*` and `--oa-frame-*` CSS custom properties with zero hardcoded hex
 * literals outside `Theme.ts` and zero IEEE-754 NaN/Infinity/denormal lanes.
 */
import {
  ARCADE_TOKENS,
  DARKLIT_TOKENS,
  getActiveColorTheme,
  normalizeColorThemeId,
  PSIONIC_TOKENS,
  subscribeColorThemeChanges
} from "../Theme.ts"
import type { UiColorThemeId } from "../types.ts"

export type RgbaTuple = readonly [number, number, number, number]

export const THEME_GPU_GLOBALS_BYTES = 192
export const THEME_GPU_GLOBALS_FLOATS = 48

/** Minimum positive IEEE-754 normal `f32` (`2^-126`); values smaller in magnitude flush to `+0.0`. */
const F32_MIN_NORMAL = 1.1754944e-38

/** Default stationary Coax 3D camera `(cam_x, cam_y, cam_z, focal)` (`SPEC.md` §2.4.B). */
export const DEFAULT_CAMERA_POS_FOCAL: RgbaTuple = [0, 0, 5.45, 1.92]

export interface ThemeGpuGlobals {
  readonly widthPhysical: number
  readonly heightPhysical: number
  readonly dpr: number
  readonly timeSec: number
  readonly deltaSec: number
  readonly reducedMotion: boolean
  readonly themeId: UiColorThemeId
  /** Numeric shader discriminant (`0 = darklit`, `1 = arcade`, `2 = psionic`). */
  readonly themeCode: number
  readonly voiceEnergy: number
  readonly cameraPosFocal: RgbaTuple
  /** Resolved RGBA `[0..1]` values from active theme CSS custom properties (`--oa-*` & `--oa-frame-*`). */
  readonly canvasGround: RgbaTuple
  readonly inkPrimary: RgbaTuple
  readonly inkMuted: RgbaTuple
  readonly accentTint: RgbaTuple
  readonly frameLine: RgbaTuple
  readonly semOk: RgbaTuple
  readonly semAlert: RgbaTuple
  readonly semWarn: RgbaTuple
  readonly semInfo: RgbaTuple
}

export interface ResolveThemeGpuGlobalsOptions {
  readonly themeId?: UiColorThemeId | string | undefined
  readonly element?: Element | null | undefined
  readonly widthPhysical?: number | undefined
  readonly heightPhysical?: number | undefined
  readonly dpr?: number | undefined
  readonly timeSec?: number | undefined
  readonly deltaSec?: number | undefined
  readonly reducedMotion?: boolean | undefined
  readonly voiceEnergy?: number | undefined
  readonly cameraPosFocal?: RgbaTuple | undefined
}

export const themeIdToCode = (themeId: UiColorThemeId | string | undefined): number => {
  const normalized = normalizeColorThemeId(themeId)
  if (normalized === "arcade") return 1
  if (normalized === "psionic") return 2
  return 0
}

export const codeToThemeId = (code: number): UiColorThemeId => {
  if (code === 1) return "arcade"
  if (code === 2) return "psionic"
  return "darklit"
}

/** Flushes NaN, +/-Infinity, `-0`, and IEEE-754 `f32` subnormals to exact `+0`. */
export const sanitizeGpuF32 = (value: number): number => {
  if (!Number.isFinite(value) || value === 0) return 0
  const f = Math.fround(value)
  if (!Number.isFinite(f) || Math.abs(f) < F32_MIN_NORMAL) return 0
  return f
}

const clampUnitF32 = (value: number): number => {
  const f = sanitizeGpuF32(value)
  if (f <= 0) return 0
  if (f >= 1) return 1
  return f
}

const parseHexNibble = (code: number): number => {
  if (code >= 48 && code <= 57) return code - 48
  if (code >= 65 && code <= 70) return code - 55
  if (code >= 97 && code <= 102) return code - 87
  return -1
}

const parseHexByte = (s: string, offset: number): number => {
  const hi = parseHexNibble(s.charCodeAt(offset))
  const lo = parseHexNibble(s.charCodeAt(offset + 1))
  if (hi < 0 || lo < 0) return -1
  return (hi << 4) | lo
}

/**
 * Parses CSS color strings (`rgb(...)`, `rgba(...)`, `color(srgb ...)`, and hex tokens from `Theme.ts`)
 * into normalized `[0..1]` RGBA floats with subnormal-safe clamping.
 */
export const parseCssColorRgba = (
  raw: string | null | undefined,
  fallback: RgbaTuple = [0, 0, 0, 1]
): RgbaTuple => {
  if (typeof raw !== "string") return fallback
  const trimmed = raw.trim()
  if (trimmed.length === 0) return fallback
  if (trimmed === "transparent") return [0, 0, 0, 0]

  // Leading '#' (ASCII 35) hex notation from Theme.ts or computed style
  if (trimmed.charCodeAt(0) === 35) {
    const body = trimmed.slice(1)
    if (body.length === 3 || body.length === 4) {
      const rNib = parseHexNibble(body.charCodeAt(0))
      const gNib = parseHexNibble(body.charCodeAt(1))
      const bNib = parseHexNibble(body.charCodeAt(2))
      const aNib = body.length === 4 ? parseHexNibble(body.charCodeAt(3)) : 15
      if (rNib >= 0 && gNib >= 0 && bNib >= 0 && aNib >= 0) {
        return [
          clampUnitF32((rNib * 17) / 255),
          clampUnitF32((gNib * 17) / 255),
          clampUnitF32((bNib * 17) / 255),
          clampUnitF32((aNib * 17) / 255)
        ]
      }
      return fallback
    }
    if (body.length === 6 || body.length === 8) {
      const r = parseHexByte(body, 0)
      const g = parseHexByte(body, 2)
      const b = parseHexByte(body, 4)
      const a = body.length === 8 ? parseHexByte(body, 6) : 255
      if (r >= 0 && g >= 0 && b >= 0 && a >= 0) {
        return [
          clampUnitF32(r / 255),
          clampUnitF32(g / 255),
          clampUnitF32(b / 255),
          clampUnitF32(a / 255)
        ]
      }
      return fallback
    }
    return fallback
  }

  // Functional `rgb(...)` / `rgba(...)` (both comma-separated and modern space/slash CSS Color 4)
  const rgbMatch = /^rgba?\(\s*([^)]+)\)$/i.exec(trimmed)
  if (rgbMatch !== null) {
    const inner = rgbMatch[1] ?? ""
    const parts = inner
      .replace(/\//g, " ")
      .split(/[\s,]+/)
      .filter((token) => token.length > 0)
    if (parts.length >= 3) {
      const parseChannel = (token: string, scale255: boolean): number => {
        if (token.endsWith("%")) {
          const pct = Number.parseFloat(token.slice(0, -1))
          return Number.isFinite(pct) ? clampUnitF32(pct / 100) : -1
        }
        const num = Number.parseFloat(token)
        if (!Number.isFinite(num)) return -1
        return clampUnitF32(scale255 ? num / 255 : num)
      }
      const r = parseChannel(parts[0]!, true)
      const g = parseChannel(parts[1]!, true)
      const b = parseChannel(parts[2]!, true)
      const a = parts[3] !== undefined ? parseChannel(parts[3], false) : 1
      if (r >= 0 && g >= 0 && b >= 0 && a >= 0) {
        return [r, g, b, a]
      }
    }
    return fallback
  }

  // `color(srgb r g b / a)` returned by WebKit/Blink getComputedStyle for wide/modern tokens
  const srgbMatch = /^color\(\s*srgb\s+([^)]+)\)$/i.exec(trimmed)
  if (srgbMatch !== null) {
    const parts = (srgbMatch[1] ?? "")
      .replace(/\//g, " ")
      .split(/\s+/)
      .filter((token) => token.length > 0)
    if (parts.length >= 3) {
      const r = Number.parseFloat(parts[0]!)
      const g = Number.parseFloat(parts[1]!)
      const b = Number.parseFloat(parts[2]!)
      const a = parts[3] !== undefined ? Number.parseFloat(parts[3]) : 1
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b) && Number.isFinite(a)) {
        return [clampUnitF32(r), clampUnitF32(g), clampUnitF32(b), clampUnitF32(a)]
      }
    }
  }

  return fallback
}

interface FallbackThemePalette {
  readonly canvasGround: RgbaTuple
  readonly inkPrimary: RgbaTuple
  readonly inkMuted: RgbaTuple
  readonly accentTint: RgbaTuple
  readonly frameLine: RgbaTuple
  readonly semOk: RgbaTuple
  readonly semAlert: RgbaTuple
  readonly semWarn: RgbaTuple
  readonly semInfo: RgbaTuple
}

const buildFallbackPalette = (themeId: UiColorThemeId): FallbackThemePalette => {
  if (themeId === "arcade") {
    return {
      canvasGround: parseCssColorRgba(ARCADE_TOKENS.void),
      inkPrimary: parseCssColorRgba(ARCADE_TOKENS.inkPrimary),
      inkMuted: parseCssColorRgba(ARCADE_TOKENS.inkMuted),
      accentTint: parseCssColorRgba(ARCADE_TOKENS.tint),
      frameLine: parseCssColorRgba(ARCADE_TOKENS.cyan500),
      semOk: parseCssColorRgba(ARCADE_TOKENS.semOk),
      semAlert: parseCssColorRgba(ARCADE_TOKENS.semAlert),
      semWarn: parseCssColorRgba(ARCADE_TOKENS.semWarn),
      semInfo: parseCssColorRgba(ARCADE_TOKENS.semInfo)
    }
  }
  if (themeId === "psionic") {
    return {
      canvasGround: parseCssColorRgba(PSIONIC_TOKENS.void),
      inkPrimary: parseCssColorRgba(PSIONIC_TOKENS.inkPrimary),
      inkMuted: parseCssColorRgba(PSIONIC_TOKENS.inkMuted),
      accentTint: parseCssColorRgba(PSIONIC_TOKENS.tint),
      frameLine: parseCssColorRgba(PSIONIC_TOKENS.border),
      semOk: parseCssColorRgba(PSIONIC_TOKENS.semOk),
      semAlert: parseCssColorRgba(PSIONIC_TOKENS.semAlert),
      semWarn: parseCssColorRgba(PSIONIC_TOKENS.semWarn),
      semInfo: parseCssColorRgba(PSIONIC_TOKENS.semInfo)
    }
  }
  return {
    canvasGround: parseCssColorRgba(DARKLIT_TOKENS.void),
    inkPrimary: parseCssColorRgba(DARKLIT_TOKENS.inkPrimary),
    inkMuted: parseCssColorRgba(DARKLIT_TOKENS.inkMuted),
    accentTint: parseCssColorRgba(DARKLIT_TOKENS.inkPrimary),
    frameLine: parseCssColorRgba(DARKLIT_TOKENS.hairlineStrong),
    semOk: parseCssColorRgba(DARKLIT_TOKENS.semOk),
    semAlert: parseCssColorRgba(DARKLIT_TOKENS.semAlert),
    semWarn: parseCssColorRgba(DARKLIT_TOKENS.semWarn),
    semInfo: parseCssColorRgba(DARKLIT_TOKENS.semInfo)
  }
}

const detectReducedMotion = (): boolean => {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false
  }
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches
  } catch {
    return false
  }
}

/**
 * Resolves the active or requested color theme (`darklit`, `arcade`, `psionic`) and live
 * `--oa-*` / `--oa-frame-*` CSS custom properties into a `ThemeGpuGlobals` snapshot.
 */
export const resolveThemeGpuGlobals = (
  options?: ResolveThemeGpuGlobalsOptions | undefined
): ThemeGpuGlobals => {
  const scopedAttr =
    options?.element && typeof options.element.closest === "function"
      ? options.element.closest("[data-color-theme]")?.getAttribute("data-color-theme")
      : null
  const activeDocTheme =
    scopedAttr === "darklit" || scopedAttr === "arcade" || scopedAttr === "psionic"
      ? scopedAttr
      : getActiveColorTheme()
  const themeId =
    options?.themeId !== undefined ? normalizeColorThemeId(options.themeId) : activeDocTheme
  const themeCode = themeIdToCode(themeId)
  const fallback = buildFallbackPalette(themeId)

  let style: CSSStyleDeclaration | null = null
  const canReadLiveDomStyle =
    typeof window !== "undefined" &&
    typeof window.getComputedStyle === "function" &&
    typeof document !== "undefined" &&
    (options?.element != null ||
      (document.documentElement != null &&
        (options?.themeId === undefined || themeId === activeDocTheme)))

  if (canReadLiveDomStyle) {
    try {
      const target = options?.element ?? document.documentElement
      if (target != null) {
        style = window.getComputedStyle(target)
      }
    } catch {
      style = null
    }
  }

  const readToken = (cssVar: string, fb: RgbaTuple): RgbaTuple => {
    if (style === null) return fb
    const raw = style.getPropertyValue(cssVar)
    if (!raw || raw.trim().length === 0) return fb
    return parseCssColorRgba(raw, fb)
  }

  const dprRaw =
    options?.dpr ??
    (typeof window !== "undefined" && typeof window.devicePixelRatio === "number"
      ? window.devicePixelRatio
      : 1)
  const dpr = Math.max(0.5, sanitizeGpuF32(dprRaw) || 1)
  const widthPhysical = Math.max(1, Math.round(sanitizeGpuF32(options?.widthPhysical ?? 1) || 1))
  const heightPhysical = Math.max(1, Math.round(sanitizeGpuF32(options?.heightPhysical ?? 1) || 1))
  const timeSec = Math.max(0, sanitizeGpuF32(options?.timeSec ?? 0))
  const deltaSec = Math.max(0, Math.min(0.25, sanitizeGpuF32(options?.deltaSec ?? 0)))
  const reducedMotion = options?.reducedMotion ?? detectReducedMotion()
  const voiceEnergy = clampUnitF32(options?.voiceEnergy ?? 0)
  const cam = options?.cameraPosFocal ?? DEFAULT_CAMERA_POS_FOCAL

  return {
    widthPhysical,
    heightPhysical,
    dpr,
    timeSec,
    deltaSec,
    reducedMotion,
    themeId,
    themeCode,
    voiceEnergy,
    cameraPosFocal: [
      sanitizeGpuF32(cam[0]),
      sanitizeGpuF32(cam[1]),
      sanitizeGpuF32(cam[2]),
      sanitizeGpuF32(cam[3])
    ],
    canvasGround: readToken("--oa-void", fallback.canvasGround),
    inkPrimary: readToken("--oa-ink-primary", fallback.inkPrimary),
    inkMuted: readToken("--oa-ink-muted", fallback.inkMuted),
    accentTint: readToken("--oa-arcade-tint", fallback.accentTint),
    frameLine: readToken("--oa-frame-line", fallback.frameLine),
    semOk: readToken("--oa-sem-ok", fallback.semOk),
    semAlert: readToken("--oa-sem-alert", fallback.semAlert),
    semWarn: readToken("--oa-sem-warn", fallback.semWarn),
    semInfo: readToken("--oa-sem-info", fallback.semInfo)
  }
}

const isFullThemeGpuGlobals = (value: unknown): value is ThemeGpuGlobals => {
  if (typeof value !== "object" || value === null) return false
  const rec = value as Partial<ThemeGpuGlobals>
  return (
    Array.isArray(rec.canvasGround) &&
    Array.isArray(rec.inkPrimary) &&
    Array.isArray(rec.accentTint) &&
    typeof rec.themeCode === "number"
  )
}

const writeVec4 = (view: DataView, byteOffset: number, vec: RgbaTuple): void => {
  view.setFloat32(byteOffset + 0, sanitizeGpuF32(vec[0]), true)
  view.setFloat32(byteOffset + 4, sanitizeGpuF32(vec[1]), true)
  view.setFloat32(byteOffset + 8, sanitizeGpuF32(vec[2]), true)
  view.setFloat32(byteOffset + 12, sanitizeGpuF32(vec[3]), true)
}

/**
 * Packs `ThemeGpuGlobals` into the exact `192`-byte (`12 x V4` = `48 x f32`) little-endian layout
 * shared across C11, Metal, Vulkan SPIR-V, and WebGPU WGSL (`SPEC.md` §2.4.A).
 */
export const packThemeGpuGlobals = (
  globalsOrOptions?: ThemeGpuGlobals | ResolveThemeGpuGlobalsOptions | undefined,
  out?: DataView | Float32Array | Uint8Array | ArrayBuffer | undefined,
  byteOffset = 0
): Float32Array => {
  const g = isFullThemeGpuGlobals(globalsOrOptions)
    ? globalsOrOptions
    : resolveThemeGpuGlobals(globalsOrOptions)

  let view: DataView
  if (out instanceof DataView) {
    view = new DataView(out.buffer, out.byteOffset + byteOffset, THEME_GPU_GLOBALS_BYTES)
  } else if (out instanceof ArrayBuffer) {
    view = new DataView(out, byteOffset, THEME_GPU_GLOBALS_BYTES)
  } else if (ArrayBuffer.isView(out)) {
    view = new DataView(out.buffer, out.byteOffset + byteOffset, THEME_GPU_GLOBALS_BYTES)
  } else {
    view = new DataView(new ArrayBuffer(THEME_GPU_GLOBALS_BYTES))
  }

  const cam = g.cameraPosFocal ?? DEFAULT_CAMERA_POS_FOCAL

  // 0: viewport_and_dpr (width_phys, height_phys, dpr, reduced_motion_f32)
  writeVec4(view, 0, [
    g.widthPhysical,
    g.heightPhysical,
    g.dpr,
    g.reducedMotion ? 1 : 0
  ])
  // 1: timing_and_theme (time_sec, delta_sec, theme_code_f32, voice_energy)
  writeVec4(view, 16, [g.timeSec, g.deltaSec, g.themeCode, g.voiceEnergy ?? 0])
  // 2: camera_pos_focal (cam_x, cam_y, cam_z, focal)
  writeVec4(view, 32, cam)
  // 3..11: 9 theme RGBA color vectors
  writeVec4(view, 48, g.canvasGround)
  writeVec4(view, 64, g.inkPrimary)
  writeVec4(view, 80, g.inkMuted)
  writeVec4(view, 96, g.accentTint)
  writeVec4(view, 112, g.frameLine)
  writeVec4(view, 128, g.semOk)
  writeVec4(view, 144, g.semAlert)
  writeVec4(view, 160, g.semWarn)
  writeVec4(view, 176, g.semInfo)

  return new Float32Array(view.buffer, view.byteOffset, THEME_GPU_GLOBALS_FLOATS)
}

/**
 * Subscribes to `"oa:color-theme-change"` (and root `data-color-theme` attribute changes)
 * and emits resolved `ThemeGpuGlobals` snapshots synchronously on every theme switch.
 */
export const subscribeThemeGpuGlobals = (
  listener: (globals: ThemeGpuGlobals) => void,
  options?: Omit<ResolveThemeGpuGlobalsOptions, "themeId"> | undefined
): (() => void) => {
  let lastNotifiedSignature: string | null = null

  const notifyResolved = (explicitGlobalTheme?: UiColorThemeId | undefined): void => {
    const scopedHost =
      options?.element && typeof options.element.closest === "function"
        ? options.element.closest("[data-color-theme]")
        : null
    const hasScopedThemeHost =
      scopedHost !== null &&
      (typeof document === "undefined" || scopedHost !== document.documentElement)
    const nextGlobals =
      !hasScopedThemeHost && explicitGlobalTheme !== undefined
        ? resolveThemeGpuGlobals({ ...options, themeId: explicitGlobalTheme })
        : resolveThemeGpuGlobals(options)
    const sig = `${nextGlobals.themeId}|${nextGlobals.accentTint.join(",")}|${nextGlobals.canvasGround.join(",")}`
    if (sig !== lastNotifiedSignature) {
      lastNotifiedSignature = sig
      listener(nextGlobals)
    }
  }

  const unsubEvent = subscribeColorThemeChanges((spec) => {
    notifyResolved(spec.id)
  })

  let mutationObserver: MutationObserver | null = null
  if (
    typeof MutationObserver !== "undefined" &&
    typeof document !== "undefined" &&
    document.documentElement != null
  ) {
    mutationObserver = new MutationObserver((mutations) => {
      const el = options?.element
      const relevant = mutations.some((m) => {
        if (m.target === document.documentElement) return true
        if (el != null && m.target instanceof Node) {
          return m.target === el || m.target.contains(el)
        }
        return false
      })
      if (relevant) {
        notifyResolved(undefined)
      }
    })
    mutationObserver.observe(document.documentElement, {
      attributes: true,
      subtree: Boolean(options?.element),
      attributeFilter: ["data-color-theme"]
    })
  }

  return () => {
    unsubEvent()
    mutationObserver?.disconnect()
  }
}
