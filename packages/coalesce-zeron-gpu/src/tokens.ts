// Exact TypeScript mirror of single-source Coax `runtime/local/ui/zeron_kit/zeron_tokens.coax`.
// Zero drift from Zeron v0.3.39 (`zeron-dark.json`, `zeron-light.json`, `psionic`, `psionic-unn`).

export type V4 = readonly [number, number, number, number]

export const ZK_THEME_ZERON_DARK = 0 as const
export const ZK_THEME_ZERON_LIGHT = 1 as const
export const ZK_THEME_PSIONIC = 2 as const
export const ZK_THEME_PSIONIC_UNN = 3 as const

export type ZeronThemeId =
  | typeof ZK_THEME_ZERON_DARK
  | typeof ZK_THEME_ZERON_LIGHT
  | typeof ZK_THEME_PSIONIC
  | typeof ZK_THEME_PSIONIC_UNN

export const ZK_THEME_NAMES: Readonly<Record<ZeronThemeId, string>> = {
  [ZK_THEME_ZERON_DARK]: "Zeron Dark",
  [ZK_THEME_ZERON_LIGHT]: "Zeron Light",
  [ZK_THEME_PSIONIC]: "Psionic",
  [ZK_THEME_PSIONIC_UNN]: "UNN"
}

// Spacing scale (px)
export const ZK_SP_HAIR = 2
export const ZK_SP_1 = 4
export const ZK_SP_TIGHT = 6
export const ZK_SP_2 = 8
export const ZK_SP_SNUG = 10
export const ZK_SP_3 = 12
export const ZK_SP_4 = 16
export const ZK_SP_5 = 24
export const ZK_SP_6 = 32
export const ZK_SP_7 = 48
export const ZK_SP_8 = 64

// Radii (px)
export const ZK_R_SM = 4
export const ZK_R_MD = 6
export const ZK_R_LG = 8
export const ZK_R_XL = 12
export const ZK_R_2XL = 16
export const ZK_R_PILL = 9999

// Control heights (px)
export const ZK_H_XS = 24
export const ZK_H_SM = 28
export const ZK_H_MD = 32
export const ZK_H_LG = 40

// GPU Shader Kinds (`zeron_ui.coax`)
export const ZK_KIND_BOX = 0
export const ZK_KIND_GLASS = 1
export const ZK_KIND_ICON = 2
export const ZK_KIND_RING = 3
export const ZK_KIND_SPINNER = 4
export const ZK_KIND_EFFORT = 5
export const ZK_KIND_FX6 = 6
export const ZK_KIND_FX7 = 7

// Typography Style IDs (`ZeronGlyphAtlas`)
export const ZK_FONT_DISPLAY = 0
export const ZK_FONT_TITLE = 1
export const ZK_FONT_H1 = 2
export const ZK_FONT_H2 = 3
export const ZK_FONT_HEADING = 4
export const ZK_FONT_PROSE = 5
export const ZK_FONT_BODY = 6
export const ZK_FONT_BODY_MED = 7
export const ZK_FONT_BODY_SEMI = 8
export const ZK_FONT_CAPTION = 9
export const ZK_FONT_CAPTION_MED = 10
export const ZK_FONT_LABEL = 11
export const ZK_FONT_LABEL_SEMI = 12
export const ZK_FONT_MONO = 13
export const ZK_FONT_MONO_SM = 14
export const ZK_FONT_MONO_XS = 15

export type ZeronFontStyleId =
  | typeof ZK_FONT_DISPLAY
  | typeof ZK_FONT_TITLE
  | typeof ZK_FONT_H1
  | typeof ZK_FONT_H2
  | typeof ZK_FONT_HEADING
  | typeof ZK_FONT_PROSE
  | typeof ZK_FONT_BODY
  | typeof ZK_FONT_BODY_MED
  | typeof ZK_FONT_BODY_SEMI
  | typeof ZK_FONT_CAPTION
  | typeof ZK_FONT_CAPTION_MED
  | typeof ZK_FONT_LABEL
  | typeof ZK_FONT_LABEL_SEMI
  | typeof ZK_FONT_MONO
  | typeof ZK_FONT_MONO_SM
  | typeof ZK_FONT_MONO_XS

export interface ZeronFontSpec {
  readonly size: number
  readonly lineHeight: number
  readonly weight: number
  readonly mono: boolean
}

export const ZK_FONT_SPECS: Readonly<Record<ZeronFontStyleId, ZeronFontSpec>> = {
  [ZK_FONT_DISPLAY]: { size: 42, lineHeight: 48, weight: 600, mono: false },
  [ZK_FONT_TITLE]: { size: 28, lineHeight: 34, weight: 600, mono: false },
  [ZK_FONT_H1]: { size: 22, lineHeight: 30, weight: 600, mono: false },
  [ZK_FONT_H2]: { size: 18, lineHeight: 26, weight: 600, mono: false },
  [ZK_FONT_HEADING]: { size: 15, lineHeight: 20, weight: 520, mono: false },
  [ZK_FONT_PROSE]: { size: 15, lineHeight: 24, weight: 420, mono: false },
  [ZK_FONT_BODY]: { size: 13, lineHeight: 18, weight: 420, mono: false },
  [ZK_FONT_BODY_MED]: { size: 13, lineHeight: 18, weight: 520, mono: false },
  [ZK_FONT_BODY_SEMI]: { size: 13, lineHeight: 18, weight: 620, mono: false },
  [ZK_FONT_CAPTION]: { size: 12, lineHeight: 16, weight: 420, mono: false },
  [ZK_FONT_CAPTION_MED]: { size: 12, lineHeight: 16, weight: 520, mono: false },
  [ZK_FONT_LABEL]: { size: 11, lineHeight: 14, weight: 520, mono: false },
  [ZK_FONT_LABEL_SEMI]: { size: 11, lineHeight: 14, weight: 620, mono: false },
  [ZK_FONT_MONO]: { size: 13, lineHeight: 20, weight: 440, mono: true },
  [ZK_FONT_MONO_SM]: { size: 12, lineHeight: 16, weight: 440, mono: true },
  [ZK_FONT_MONO_XS]: { size: 11, lineHeight: 14, weight: 500, mono: true }
}

// 48 Procedural SDF Icon IDs (`zeron_ui.coax` Kind 2)
export const ZK_ICO_PLUS = 0
export const ZK_ICO_MINUS = 1
export const ZK_ICO_CLOSE = 2
export const ZK_ICO_CHECK = 3
export const ZK_ICO_CHEVRON_RIGHT = 4
export const ZK_ICO_CHEVRON_DOWN = 5
export const ZK_ICO_CHEVRON_LEFT = 6
export const ZK_ICO_CHEVRON_UP = 7
export const ZK_ICO_SEARCH = 8
export const ZK_ICO_SPARKLE = 9
export const ZK_ICO_GIT_BRANCH = 10
export const ZK_ICO_PULL_REQUEST = 11
export const ZK_ICO_GIT_MERGE = 12
export const ZK_ICO_FOLDER = 15
export const ZK_ICO_FILE = 16
export const ZK_ICO_FILE_CODE = 17
export const ZK_ICO_TERMINAL = 18
export const ZK_ICO_SUN = 19
export const ZK_ICO_MOON = 20
export const ZK_ICO_SETTINGS = 21
export const ZK_ICO_COPY = 22
export const ZK_ICO_TRASH = 23
export const ZK_ICO_EDIT = 24
export const ZK_ICO_EXTERNAL = 25
export const ZK_ICO_EYE = 26
export const ZK_ICO_EYE_CLOSED = 27
export const ZK_ICO_MIC = 28
export const ZK_ICO_ARROW_UP = 29
export const ZK_ICO_STOP = 30
export const ZK_ICO_CALENDAR = 31
export const ZK_ICO_CLOCK = 32
export const ZK_ICO_INFO = 33
export const ZK_ICO_DANGER_TRIANGLE = 34
export const ZK_ICO_CHECK_CIRCLE = 35
export const ZK_ICO_CLOSE_CIRCLE = 36
export const ZK_ICO_SIDEBAR = 37
export const ZK_ICO_COMMAND = 38
export const ZK_ICO_STAR = 39
export const ZK_ICO_STAR_FILLED = 40
export const ZK_ICO_DOTS = 41
export const ZK_ICO_PAPERCLIP = 42
export const ZK_ICO_IMAGE = 43
export const ZK_ICO_USER = 44
export const ZK_ICO_USERS = 45
export const ZK_ICO_SHIELD = 46
export const ZK_ICO_BOLT = 47

export function zkHex(r: number, g: number, b: number, a = 1): V4 {
  return [r / 255, g / 255, b / 255, a]
}

export function zkAlpha(c: V4, a: number): V4 {
  return [c[0], c[1], c[2], c[3] * Math.max(0, Math.min(1, a))]
}

export function zkNest(outer: number, insetA: number, insetB = 0): number {
  if (outer >= 9000) return ZK_R_PILL
  return Math.max(0, outer - insetA - insetB)
}

export interface ZeronPalette {
  readonly isLight: boolean
  readonly frosted: boolean
  readonly glyphStroke: number
  readonly window: V4
  readonly background: V4
  readonly sidebarTint: V4
  readonly surfaceSunken: V4
  readonly surfaceBase: V4
  readonly surfaceRaised: V4
  readonly surfaceOverlay: V4
  readonly popoverBg: V4
  readonly menuTint: V4
  readonly menuSolid: V4
  readonly islandTint: V4
  readonly composerBg: V4
  readonly composerEdge: V4
  readonly settingsCard: V4
  readonly settingsEdge: V4
  readonly backdrop: V4
  readonly textPrimary: V4
  readonly textSecondary: V4
  readonly textTertiary: V4
  readonly textDisabled: V4
  readonly border: V4
  readonly borderSubtle: V4
  readonly borderStrong: V4
  readonly hover: V4
  readonly pressed: V4
  readonly selectedBg: V4
  readonly selectedRing: V4
  readonly selectedFlat: V4
  readonly segmentedThumb: V4
  readonly treeLine: V4
  readonly primaryBg: V4
  readonly primaryHover: V4
  readonly primaryActive: V4
  readonly primaryText: V4
  readonly secondaryBg: V4
  readonly secondaryHover: V4
  readonly secondaryActive: V4
  readonly destructiveBg: V4
  readonly destructiveHover: V4
  readonly accent: V4
  readonly accentHover: V4
  readonly accentActive: V4
  readonly accentText: V4
  readonly switchTrack: V4
  readonly switchOn: V4
  readonly checkBg: V4
  readonly checkEdge: V4
  readonly fieldBg: V4
  readonly fieldHover: V4
  readonly fieldEdge: V4
  readonly fieldEdgeHover: V4
  readonly wellEdge: V4
  readonly infoInk: V4
  readonly infoWash: V4
  readonly infoEdge: V4
  readonly successInk: V4
  readonly successWash: V4
  readonly successEdge: V4
  readonly warningInk: V4
  readonly warningWash: V4
  readonly warningEdge: V4
  readonly dangerInk: V4
  readonly dangerWash: V4
  readonly dangerEdge: V4
  readonly accentInk: V4
  readonly accentWash: V4
  readonly accentEdge: V4
  readonly diffAdded: V4
  readonly diffRemoved: V4
  readonly synKeyword: V4
  readonly synFunction: V4
  readonly synType: V4
  readonly synString: V4
  readonly synNumber: V4
  readonly synComment: V4
  readonly shadowSm: V4
  readonly shadowMd: V4
  readonly shadowLg: V4
  readonly shadowMenu: V4
}

export function zkPaletteZeronDark(frosted: boolean): ZeronPalette {
  const tp = zkHex(237, 237, 239, 1) // #ededef
  const acc = zkHex(146, 119, 176, 1) // #9277b0
  return {
    isLight: false,
    frosted,
    glyphStroke: 1.17,
    window: zkHex(14, 14, 16, 1),
    background: zkHex(11, 11, 13, 1),
    sidebarTint: zkHex(235, 235, 235, 0.05),
    surfaceSunken: zkHex(0, 0, 0, 0.76),
    surfaceBase: zkHex(255, 255, 255, 0.031),
    surfaceRaised: zkHex(255, 255, 255, 0.059),
    surfaceOverlay: zkHex(27, 27, 30, 0.92),
    popoverBg: zkHex(42, 42, 47, 1),
    menuTint: frosted ? zkHex(24, 24, 27, 0.9) : zkHex(28, 28, 31, 1),
    menuSolid: zkHex(28, 28, 31, 1),
    islandTint: zkHex(27, 27, 28, 0.85),
    composerBg: frosted ? zkHex(20, 20, 23, 0.88) : zkHex(24, 24, 27, 1),
    composerEdge: zkHex(199, 210, 222, 0.11),
    settingsCard: zkHex(235, 235, 235, 0.043),
    settingsEdge: zkHex(255, 255, 255, 0.065),
    backdrop: zkHex(0, 0, 0, 0.45),
    textPrimary: tp,
    textSecondary: zkAlpha(tp, 0.62),
    textTertiary: zkAlpha(tp, 0.44),
    textDisabled: zkAlpha(tp, 0.28),
    border: zkHex(255, 255, 255, 0.088),
    borderSubtle: zkHex(255, 255, 255, 0.052),
    borderStrong: zkHex(255, 255, 255, 0.18),
    hover: zkHex(255, 255, 255, 0.055),
    pressed: zkHex(255, 255, 255, 0.095),
    selectedBg: zkHex(255, 255, 255, 0.11),
    selectedRing: zkHex(255, 255, 255, 0.12),
    selectedFlat: zkHex(235, 235, 235, 0.14),
    segmentedThumb: zkHex(235, 235, 235, 0.14),
    treeLine: zkHex(255, 255, 255, 0.12),
    primaryBg: zkHex(236, 236, 238, 1),
    primaryHover: zkHex(255, 255, 255, 1),
    primaryActive: zkHex(210, 210, 215, 1),
    primaryText: zkHex(11, 11, 12, 1),
    secondaryBg: zkHex(255, 255, 255, 0.08),
    secondaryHover: zkHex(255, 255, 255, 0.12),
    secondaryActive: zkHex(255, 255, 255, 0.16),
    destructiveBg: zkHex(197, 71, 68, 1),
    destructiveHover: zkHex(228, 96, 91, 1),
    accent: acc,
    accentHover: zkHex(158, 133, 187, 1),
    accentActive: zkHex(131, 105, 159, 1),
    accentText: zkHex(255, 255, 255, 1),
    switchTrack: zkHex(255, 255, 255, 0.12),
    switchOn: zkAlpha(acc, 0.88),
    checkBg: zkHex(255, 255, 255, 0.05),
    checkEdge: zkHex(255, 255, 255, 0.22),
    fieldBg: zkHex(255, 255, 255, 0.04),
    fieldHover: zkHex(255, 255, 255, 0.065),
    fieldEdge: zkHex(255, 255, 255, 0.1),
    fieldEdgeHover: zkHex(255, 255, 255, 0.2),
    wellEdge: zkHex(255, 255, 255, 0.08),
    infoInk: zkHex(110, 168, 254, 1),
    infoWash: zkHex(75, 143, 243, 0.14),
    infoEdge: zkHex(75, 143, 243, 0.34),
    successInk: zkHex(64, 206, 151, 1),
    successWash: zkHex(39, 172, 122, 0.14),
    successEdge: zkHex(39, 172, 122, 0.34),
    warningInk: zkHex(244, 182, 68, 1),
    warningWash: zkHex(214, 141, 10, 0.16),
    warningEdge: zkHex(214, 141, 10, 0.36),
    dangerInk: zkHex(245, 126, 122, 1),
    dangerWash: zkHex(228, 96, 91, 0.15),
    dangerEdge: zkHex(228, 96, 91, 0.34),
    accentInk: zkHex(178, 151, 208, 1),
    accentWash: zkAlpha(acc, 0.16),
    accentEdge: zkAlpha(acc, 0.38),
    diffAdded: zkHex(64, 206, 151, 1),
    diffRemoved: zkHex(245, 126, 122, 1),
    synKeyword: zkHex(180, 151, 242, 1),
    synFunction: zkHex(125, 180, 255, 1),
    synType: zkHex(244, 182, 68, 1),
    synString: zkHex(116, 212, 148, 1),
    synNumber: zkHex(245, 154, 96, 1),
    synComment: zkAlpha(tp, 0.44),
    shadowSm: [2.5, 1, 0.28, 0.08],
    shadowMd: [14, 5, 0.42, 0],
    shadowLg: [32, 12, 0.56, 0],
    shadowMenu: [42, 16, 0.58, 0]
  }
}

export function zkPaletteZeronLight(frosted: boolean): ZeronPalette {
  const tp = zkHex(27, 27, 29, 1) // #1b1b1d
  const acc = zkHex(122, 85, 196, 1) // #7a55c4
  return {
    isLight: true,
    frosted,
    glyphStroke: 1.45,
    window: zkHex(246, 246, 247, 1),
    background: zkHex(245, 245, 247, 1),
    sidebarTint: zkHex(26, 26, 26, 0.045),
    surfaceSunken: zkHex(0, 0, 0, 0.051),
    surfaceBase: zkHex(255, 255, 255, 0.55),
    surfaceRaised: zkHex(255, 255, 255, 0.85),
    surfaceOverlay: zkHex(252, 252, 253, 0.94),
    popoverBg: zkHex(255, 255, 255, 1),
    menuTint: frosted ? zkHex(252, 252, 254, 0.92) : zkHex(251, 251, 252, 1),
    menuSolid: zkHex(251, 251, 252, 1),
    islandTint: zkHex(255, 255, 255, 0.88),
    composerBg: zkHex(255, 255, 255, 0.96),
    composerEdge: zkHex(59, 71, 90, 0.14),
    settingsCard: zkHex(26, 26, 26, 0.04),
    settingsEdge: zkHex(0, 0, 0, 0.1),
    backdrop: zkHex(0, 0, 0, 0.2),
    textPrimary: tp,
    textSecondary: zkAlpha(tp, 0.64),
    textTertiary: zkAlpha(tp, 0.48),
    textDisabled: zkAlpha(tp, 0.28),
    border: zkHex(0, 0, 0, 0.14),
    borderSubtle: zkHex(0, 0, 0, 0.09),
    borderStrong: zkHex(0, 0, 0, 0.22),
    hover: zkHex(0, 0, 0, 0.045),
    pressed: zkHex(0, 0, 0, 0.075),
    selectedBg: zkHex(255, 255, 255, 0.94),
    selectedRing: zkHex(0, 0, 0, 0.2),
    selectedFlat: zkHex(0, 0, 0, 0.075),
    segmentedThumb: zkHex(255, 255, 255, 0.92),
    treeLine: zkHex(0, 0, 0, 0.14),
    primaryBg: tp,
    primaryHover: zkHex(45, 45, 49, 1),
    primaryActive: zkHex(0, 0, 0, 1),
    primaryText: zkHex(255, 255, 255, 1),
    secondaryBg: zkHex(0, 0, 0, 0.055),
    secondaryHover: zkHex(0, 0, 0, 0.085),
    secondaryActive: zkHex(0, 0, 0, 0.115),
    destructiveBg: zkHex(197, 71, 68, 1),
    destructiveHover: zkHex(161, 55, 53, 1),
    accent: acc,
    accentHover: zkHex(109, 72, 184, 1),
    accentActive: zkHex(96, 61, 168, 1),
    accentText: zkHex(255, 255, 255, 1),
    switchTrack: zkHex(0, 0, 0, 0.12),
    switchOn: zkAlpha(acc, 0.88),
    checkBg: zkHex(255, 255, 255, 0.88),
    checkEdge: zkHex(0, 0, 0, 0.22),
    fieldBg: zkHex(255, 255, 255, 0.72),
    fieldHover: zkHex(255, 255, 255, 0.9),
    fieldEdge: zkHex(0, 0, 0, 0.13),
    fieldEdgeHover: zkHex(0, 0, 0, 0.22),
    wellEdge: zkHex(0, 0, 0, 0.09),
    infoInk: zkHex(38, 94, 175, 1),
    infoWash: zkHex(75, 143, 243, 0.1),
    infoEdge: zkHex(51, 117, 212, 0.26),
    successInk: zkHex(3, 117, 79, 1),
    successWash: zkHex(39, 172, 122, 0.1),
    successEdge: zkHex(3, 144, 98, 0.26),
    warningInk: zkHex(144, 93, 2, 1),
    warningWash: zkHex(214, 141, 10, 0.12),
    warningEdge: zkHex(180, 117, 1, 0.3),
    dangerInk: zkHex(197, 71, 68, 1),
    dangerWash: zkHex(228, 96, 91, 0.1),
    dangerEdge: zkHex(197, 71, 68, 0.26),
    accentInk: acc,
    accentWash: zkAlpha(acc, 0.1),
    accentEdge: zkAlpha(acc, 0.28),
    diffAdded: zkHex(3, 117, 79, 1),
    diffRemoved: zkHex(161, 55, 53, 1),
    synKeyword: zkHex(100, 76, 171, 1),
    synFunction: zkHex(38, 94, 175, 1),
    synType: zkHex(144, 93, 2, 1),
    synString: zkHex(35, 119, 56, 1),
    synNumber: zkHex(194, 90, 20, 1),
    synComment: zkAlpha(tp, 0.5),
    shadowSm: [2.5, 1, 0.08, 0.07],
    shadowMd: [12, 4, 0.1, 0],
    shadowLg: [30, 10, 0.14, 0],
    shadowMenu: [42, 16, 0.13, 0]
  }
}

export function zkPaletteFor(themeId: ZeronThemeId, frosted: boolean): ZeronPalette {
  if (themeId === ZK_THEME_ZERON_LIGHT) {
    return zkPaletteZeronLight(frosted)
  }
  const p = zkPaletteZeronDark(frosted)
  if (themeId === ZK_THEME_PSIONIC) {
    return {
      ...p,
      window: zkHex(0, 0, 0, 1),
      background: zkHex(0, 0, 0, 1),
      accent: zkHex(107, 195, 216, 1),
      accentHover: zkHex(127, 216, 255, 1),
      accentInk: zkHex(127, 216, 255, 1),
      accentWash: zkHex(107, 195, 216, 0.16),
      accentEdge: zkHex(107, 195, 216, 0.36),
      switchOn: zkHex(107, 195, 216, 0.84)
    }
  }
  if (themeId === ZK_THEME_PSIONIC_UNN) {
    return {
      ...p,
      window: zkHex(3, 6, 11, 1),
      background: zkHex(3, 6, 11, 1),
      sidebarTint: zkHex(16, 32, 56, 0.42),
      settingsCard: zkHex(18, 34, 58, 0.45),
      settingsEdge: zkHex(107, 195, 216, 0.16),
      composerBg: zkHex(7, 14, 26, 0.94),
      menuSolid: zkHex(8, 15, 28, 1),
      menuTint: zkHex(8, 15, 28, 0.92),
      accent: zkHex(107, 195, 216, 1),
      accentHover: zkHex(127, 216, 255, 1),
      accentInk: zkHex(127, 216, 255, 1),
      accentWash: zkHex(107, 195, 216, 0.18),
      accentEdge: zkHex(107, 195, 216, 0.38),
      switchOn: zkHex(107, 195, 216, 0.84)
    }
  }
  return p
}

export function zkEffortColor(level: number, isLight: boolean): V4 {
  if (isLight) {
    if (level === 0) return zkHex(102, 102, 111, 1)
    if (level === 1) return zkHex(86, 114, 122, 1)
    if (level === 2) return zkHex(70, 106, 147, 1)
    if (level === 3) return zkHex(90, 79, 192, 1)
    if (level === 4) return zkHex(140, 69, 163, 1)
    if (level === 5) return zkHex(159, 108, 18, 1)
    return zkHex(180, 81, 31, 1)
  }
  if (level === 0) return zkHex(139, 139, 147, 1)
  if (level === 1) return zkHex(138, 159, 165, 1)
  if (level === 2) return zkHex(125, 155, 184, 1)
  if (level === 3) return zkHex(141, 134, 216, 1)
  if (level === 4) return zkHex(180, 126, 194, 1)
  if (level === 5) return zkHex(205, 163, 77, 1)
  return zkHex(217, 132, 90, 1)
}

export function zkEffortDensity(level: number): number {
  const table = [0.24, 0.34, 0.44, 0.56, 0.68, 0.82, 0.96] as const
  return table[Math.max(0, Math.min(6, Math.round(level)))] ?? 0.68
}
