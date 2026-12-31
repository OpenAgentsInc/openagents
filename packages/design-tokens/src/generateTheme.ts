/**
 * Algorithmic perceptual theme generator for `@openagentsinc/design-tokens`.
 *
 * Derives complete semantic color, elevation shadow, Retina hairline border,
 * diff (standard + colorblind Blue/Yellow), and search-highlight tokens from a
 * compact 3-part CIE LCH `ThemeSeed`, with four non-linear contrast scaling
 * curves, APCA/WCAG contrast solvers, memoized recursive sub-themes with
 * strict round-trip identity, and StyleX `noirColors` override projection.
 */

import {
  adjust,
  adjustTo,
  apcaContrast,
  clampChroma,
  composite,
  deltaE2000,
  getTextColor,
  mix,
  solveApcaBackground,
  solveWcagBackground,
  toCss,
  wcagContrast,
  type ColorFormat,
  type LchColor,
} from "./colorEngine.ts";

/** Compact 3-part perceptual seed driving algorithmic theme derivation. */
export interface ThemeSeed {
  readonly base: LchColor;
  readonly accent: LchColor;
  readonly contrast: number;
  readonly sidebarInput?: Omit<ThemeSeed, "sidebarInput"> | undefined;
}

/** Non-linear contrast scaling factors derived from `seed.contrast`. */
export interface ThemeContrastScales {
  /** Surface step: saturates past `contrast = 30` at `0.25` slope. */
  readonly s: number;
  /** Control step: asymmetric pull for dark vs light surfaces. */
  readonly u: number;
  /** Border step: accelerates `+40%` past `contrast = 30`. */
  readonly f: number;
  /** Text ink contrast scale. */
  readonly m: number;
  /** Shadow alpha boost (`_`) scaling elevation depth in High Contrast. */
  readonly shadowAlphaBoost: number;
  /** Empirical `1.09x` light-mode alpha-border compensation multiplier. */
  readonly lightAlphaBorderMultiplier: number;
}

/** Retina 2x media query matching `packages/design-tokens/src/tokens.stylex.ts`. */
export const RETINA_MEDIA =
  "@media (min-device-pixel-ratio: 2), (min-resolution: 192dpi)" as const;

/** First-party Coder Noir preset identifiers. */
export type NoirThemePresetId = "dark" | "dark-hc" | "light" | "light-hc";

/** Scoped recursive sub-theme surface identifiers. */
export type NoirThemeScope =
  | "elevated"
  | "sub"
  | "sidebar"
  | "menu"
  | "selected"
  | "focus";

/** Responsive CSS value override supporting Retina `@media` hairline boosts. */
export type ResponsiveThemeValue = {
  readonly default: string;
  readonly [RETINA_MEDIA]: string;
};

/** Exact 59-key override map matching `noirColors` in `tokens.stylex.ts`. */
export interface NoirColorOverrides {
  readonly shell: string;
  readonly bg: string;
  readonly card: string;
  readonly composerFrame: string;
  readonly composerBg: string;
  readonly composerBgFocus: string;
  readonly raised: string;
  readonly input: string;
  readonly popover: string;

  readonly ink: string;
  readonly inkSecondary: string;
  readonly inkMuted: string;
  readonly inkInverse: string;
  readonly inkDisabled: string;

  readonly borderSubtle: string;
  readonly border: string;
  readonly borderStrong: string;
  readonly cardEdge: string;
  readonly cardEdgeStrong: string;
  readonly specular: string;

  readonly hover: string;
  readonly hoverSubtle: string;
  readonly hoverStrong: string;
  readonly rowSelected: string;
  readonly wash: string;
  readonly selection: string;
  readonly focusRing: string;

  readonly backdrop: string;
  readonly backdropStrong: string;
  readonly shadowTint: string;
  readonly surfaceTintFaint: string;
  readonly surfaceTintSubtle: string;
  readonly surfaceTintSoft: string;
  readonly surfaceTint: string;
  readonly surfaceActive: string;
  readonly chipBorder: string;
  readonly chipBorderHover: string;

  readonly accent: string;
  readonly accentHover: string;
  readonly accentActive: string;
  readonly onAccent: string;

  readonly success: string;
  readonly successBg: string;
  readonly successBorder: string;
  readonly danger: string;
  readonly dangerBg: string;
  readonly dangerBgHover: string;
  readonly dangerBorder: string;
  readonly warning: string;
  readonly warningBg: string;
  readonly warningBorder: string;
  readonly warningTint: string;
  readonly warningTintHover: string;
  readonly blue: string;
  readonly blueBg: string;
  readonly blueBorder: string;
  readonly cyan: string;
  readonly magenta: string;
  readonly punctuation: string;
}

/** Exact 6-key override map matching `noirElevation` in `tokens.stylex.ts`. */
export interface NoirElevationOverrides {
  readonly shadowFocus: string;
  readonly shadowBorder: ResponsiveThemeValue;
  readonly shadowLow: string;
  readonly shadowMedium: string;
  readonly shadowHigh: string;
  readonly shadowInset: string;
}

/** Exact 9-key override map matching `noirBorder` in `tokens.stylex.ts`. */
export interface NoirBorderOverrides {
  readonly thinPixel: ResponsiveThemeValue;
  readonly borderFaintThin: ResponsiveThemeValue;
  readonly borderThin: ResponsiveThemeValue;
  readonly borderSolidThin: ResponsiveThemeValue;
  readonly borderStrongThin: ResponsiveThemeValue;
  readonly borderFaintAlphaThin: ResponsiveThemeValue;
  readonly borderAlphaThin: ResponsiveThemeValue;
  readonly borderSolidAlphaThin: ResponsiveThemeValue;
  readonly borderStrongAlphaThin: ResponsiveThemeValue;
}

/** Exact 18-key override map matching `noirDiff` in `tokens.stylex.ts`. */
export interface NoirDiffOverrides {
  readonly addedBg: string;
  readonly addedInlineBg: string;
  readonly addedGutterBg: string;
  readonly addedGutterFg: string;
  readonly removedBg: string;
  readonly removedInlineBg: string;
  readonly removedGutterBg: string;
  readonly removedGutterFg: string;
  readonly hunkBg: string;
  readonly hunkFg: string;
  readonly contextBg: string;
  readonly blankBg: string;
  readonly movedBg: string;
  readonly findMatchBg: string;
  readonly findMatchActiveBg: string;
  readonly findMatchBorder: string;
  readonly hatchPattern: string;
  readonly inlinePaddingBlock: string;
}

/** Raw CIE LCH palette covering every `noirColors` slot plus extended status aliases. */
export interface GeneratedLchColors {
  readonly shell: LchColor;
  readonly bg: LchColor;
  readonly card: LchColor;
  readonly composerFrame: LchColor;
  readonly composerBg: LchColor;
  readonly composerBgFocus: LchColor;
  readonly raised: LchColor;
  readonly input: LchColor;
  readonly popover: LchColor;

  readonly ink: LchColor;
  readonly inkSecondary: LchColor;
  readonly inkMuted: LchColor;
  readonly inkInverse: LchColor;
  readonly inkDisabled: LchColor;

  readonly borderSubtle: LchColor;
  readonly border: LchColor;
  readonly borderStrong: LchColor;
  readonly cardEdge: LchColor;
  readonly cardEdgeStrong: LchColor;
  readonly specular: LchColor;

  readonly hover: LchColor;
  readonly hoverSubtle: LchColor;
  readonly hoverStrong: LchColor;
  readonly rowSelected: LchColor;
  readonly wash: LchColor;
  readonly selection: LchColor;
  readonly focusRing: LchColor;

  readonly backdrop: LchColor;
  readonly backdropStrong: LchColor;
  readonly shadowTint: LchColor;
  readonly surfaceTintFaint: LchColor;
  readonly surfaceTintSubtle: LchColor;
  readonly surfaceTintSoft: LchColor;
  readonly surfaceTint: LchColor;
  readonly surfaceActive: LchColor;
  readonly chipBorder: LchColor;
  readonly chipBorderHover: LchColor;

  readonly accent: LchColor;
  readonly accentHover: LchColor;
  readonly accentActive: LchColor;
  readonly onAccent: LchColor;

  readonly success: LchColor;
  readonly successBg: LchColor;
  readonly successBorder: LchColor;
  readonly danger: LchColor;
  readonly dangerBg: LchColor;
  readonly dangerBgHover: LchColor;
  readonly dangerBorder: LchColor;
  readonly warning: LchColor;
  readonly warningBg: LchColor;
  readonly warningBorder: LchColor;
  readonly warningTint: LchColor;
  readonly warningTintHover: LchColor;
  readonly info: LchColor;
  readonly infoBg: LchColor;
  readonly infoBorder: LchColor;
  readonly blue: LchColor;
  readonly blueBg: LchColor;
  readonly blueBorder: LchColor;
  readonly cyan: LchColor;
  readonly magenta: LchColor;
  readonly punctuation: LchColor;
}

/** Elevation shadow tokens (`noirElevation`). */
export interface NoirElevationTokens {
  readonly sm: string;
  readonly md: string;
  readonly lg: string;
  readonly popover: string;
  readonly modal: string;
  readonly shadowColor: LchColor;
  readonly shadowAlphaBoost: number;
}

/** Retina 0.5px hairline border tokens (`noirBorder`). */
export interface NoirBorderTokens {
  readonly borderSubtleThin: string;
  readonly borderThin: string;
  readonly borderSolidThin: string;
  readonly borderStrongThin: string;
  readonly cardEdgeThin: string;
  readonly cardEdgeStrongThin: string;
  readonly lch: {
    readonly borderSubtleThin: LchColor;
    readonly borderThin: LchColor;
    readonly borderSolid: LchColor;
    readonly borderSolidThin: LchColor;
    readonly borderStrongThin: LchColor;
    readonly borderFaintAlpha: LchColor;
    readonly borderFaintAlphaThin: LchColor;
    readonly cardEdgeThin: LchColor;
    readonly borderSolidAlpha: LchColor;
    readonly borderSolidAlphaThin: LchColor;
    readonly cardEdgeStrongThin: LchColor;
  };
}

/** Diff & search-highlight tokens (`noirDiff`), including colorblind Blue/Yellow mode. */
export interface NoirDiffTokens {
  readonly addBg: string;
  readonly addInk: string;
  readonly addGutter: string;
  readonly addHighlightBg: string;
  readonly delBg: string;
  readonly delInk: string;
  readonly delGutter: string;
  readonly delHighlightBg: string;
  readonly hunkBg: string;
  readonly hunkInk: string;

  readonly colorblindAddBg: string;
  readonly colorblindAddInk: string;
  readonly colorblindAddGutter: string;
  readonly colorblindAddHighlightBg: string;
  readonly colorblindDelBg: string;
  readonly colorblindDelInk: string;
  readonly colorblindDelGutter: string;
  readonly colorblindDelHighlightBg: string;

  readonly findMatchBg: string;
  readonly findMatchInk: string;
  readonly findMatchActiveBg: string;
  readonly findMatchActiveInk: string;
  readonly findMatchBorder: string;

  readonly addedLineBg: string;
  readonly addedInlineBg: string;
  readonly addedGutterBg: string;
  readonly addedGutterFg: string;
  readonly removedLineBg: string;
  readonly removedInlineBg: string;
  readonly removedGutterBg: string;
  readonly removedGutterFg: string;
  readonly contextBg: string;
  readonly blankBg: string;
  readonly movedBg: string;
  readonly hatchPattern: string;
  readonly colorblindHatchPattern: string;
  readonly inlinePaddingBlock: string;

  readonly lch: {
    readonly addBg: LchColor;
    readonly addInk: LchColor;
    readonly addGutter: LchColor;
    readonly addHighlightBg: LchColor;
    readonly delBg: LchColor;
    readonly delInk: LchColor;
    readonly delGutter: LchColor;
    readonly delHighlightBg: LchColor;
    readonly hunkBg: LchColor;
    readonly hunkInk: LchColor;

    readonly addedLineBg: LchColor;
    readonly addedInlineBg: LchColor;
    readonly addedGutterBg: LchColor;
    readonly addedGutterFg: LchColor;
    readonly removedLineBg: LchColor;
    readonly removedInlineBg: LchColor;
    readonly removedGutterBg: LchColor;
    readonly removedGutterFg: LchColor;
    readonly hunkFg: LchColor;
    readonly contextBg: LchColor;
    readonly blankBg: LchColor;
    readonly movedBg: LchColor;

    readonly colorblindAddBg: LchColor;
    readonly colorblindAddInk: LchColor;
    readonly colorblindAddGutter: LchColor;
    readonly colorblindAddHighlightBg: LchColor;
    readonly colorblindDelBg: LchColor;
    readonly colorblindDelInk: LchColor;
    readonly colorblindDelGutter: LchColor;
    readonly colorblindDelHighlightBg: LchColor;
    readonly colorblindAddedLineBg: LchColor;
    readonly colorblindAddedInlineBg: LchColor;
    readonly colorblindAddedGutterFg: LchColor;
    readonly colorblindRemovedLineBg: LchColor;
    readonly colorblindRemovedInlineBg: LchColor;
    readonly colorblindRemovedGutterFg: LchColor;

    readonly findMatchBg: LchColor;
    readonly findMatchInk: LchColor;
    readonly findMatchActiveBg: LchColor;
    readonly findMatchActiveInk: LchColor;
    readonly findMatchBorder: LchColor;
    readonly hatchStroke: LchColor;
    readonly colorblindHatchStroke: LchColor;
  };
}

/** Complete generated theme with semantic tokens, scales, and recursive sub-themes. */
export interface GeneratedTheme {
  readonly seed: ThemeSeed;
  readonly format: ColorFormat;
  readonly isDark: boolean;
  readonly scales: ThemeContrastScales;
  readonly lch: GeneratedLchColors;
  readonly colors: NoirColorOverrides;
  readonly elevation: NoirElevationTokens;
  readonly borders: NoirBorderTokens;
  readonly diff: NoirDiffTokens;

  elevatedTheme(): GeneratedTheme;
  subTheme(): GeneratedTheme;
  sidebarTheme(): GeneratedTheme;
  menuTheme(): GeneratedTheme;
  selectedTheme(): GeneratedTheme;
  focusTheme(): GeneratedTheme;
}

// ---------------------------------------------------------------------------
// Canonical OpenAgents Coder Noir presets
// ---------------------------------------------------------------------------

/** Pure neutral obsidian Coder Noir Dark preset (default). */
export const CODER_NOIR_DARK_SEED: ThemeSeed = {
  base: [3.6, 0, 0],
  accent: [94, 0, 0],
  contrast: 27,
};

/** Coder Noir Dark High-Contrast preset (`contrast: 90`). */
export const CODER_NOIR_DARK_HC_SEED: ThemeSeed = {
  base: [3.6, 0, 0],
  accent: [94, 0, 0],
  contrast: 90,
};

/** Coder Noir Light preset. */
export const CODER_NOIR_LIGHT_SEED: ThemeSeed = {
  base: [97.9, 0.3, 270],
  accent: [12, 0, 0],
  contrast: 30,
};

/** Coder Noir Light High-Contrast preset (`contrast: 90`). */
export const CODER_NOIR_LIGHT_HC_SEED: ThemeSeed = {
  base: [97.9, 0.3, 270],
  accent: [12, 0, 0],
  contrast: 90,
};

/** Canonical map of all 4 first-party Coder Noir preset seeds. */
export const NOIR_THEME_SEEDS: Readonly<Record<NoirThemePresetId, ThemeSeed>> = {
  dark: CODER_NOIR_DARK_SEED,
  "dark-hc": CODER_NOIR_DARK_HC_SEED,
  light: CODER_NOIR_LIGHT_SEED,
  "light-hc": CODER_NOIR_LIGHT_HC_SEED,
};

/** Resolve a named recursive sub-theme scope from any `GeneratedTheme`. */
export function resolveThemeScope(
  theme: GeneratedTheme,
  scope: NoirThemeScope,
): GeneratedTheme {
  switch (scope) {
    case "elevated":
      return theme.elevatedTheme();
    case "sub":
      return theme.subTheme();
    case "sidebar":
      return theme.sidebarTheme();
    case "menu":
      return theme.menuTheme();
    case "selected":
      return theme.selectedTheme();
    case "focus":
      return theme.focusTheme();
  }
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

const MIN_STATUS_APCA = 38;
const MIN_TEXT_WCAG = 4.5;
const MIN_FIND_MATCH_DELTA_E = 10;

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function round4(v: number): number {
  const r = Math.round(v * 1e4) / 1e4;
  return Object.is(r, -0) ? 0 : r;
}

function normalizeLch(c: LchColor): LchColor {
  const L = round4(clamp(c[0], 0, 100));
  const C = round4(clamp(c[1], 0, 132));
  const H = round4(((c[2] % 360) + 360) % 360);
  if (c[3] === undefined) {
    return [L, C, H];
  }
  return [L, C, H, round4(clamp(c[3], 0, 1))];
}

function serializeSeedKey(
  seed: Omit<ThemeSeed, "sidebarInput">,
): string {
  const b = normalizeLch(seed.base);
  const a = normalizeLch(seed.accent);
  const c = round4(clamp(seed.contrast, 0, 100));
  return `${b.join(",")}|${a.join(",")}|${c}`;
}

function computeCacheKey(seed: ThemeSeed, format: ColorFormat): string {
  const core = serializeSeedKey(seed);
  const sidebar = seed.sidebarInput
    ? serializeSeedKey(seed.sidebarInput)
    : "-";
  return `${format}::${core}::${sidebar}`;
}

function computeScales(contrast: number, isDark: boolean): ThemeContrastScales {
  const c = clamp(contrast, 0, 100);
  const knee = 30;
  const above = Math.max(0, c - knee) / knee;

  // s: surface step saturating gently past contrast = 30 at 0.25 slope
  const s = c <= knee ? c / knee : 1 + above * 0.25;

  // u: control step with asymmetric pull for dark vs light surfaces
  const uBase = c <= knee ? c / knee : 1 + above * 0.45;
  const u = isDark ? uBase : uBase * 0.85;

  // f: border step accelerating +40% past contrast = 30 (~3.8x-4.2x at contrast=90)
  const f = c <= knee ? c / knee : 1 + above * 1.4;

  // m: text ink scale
  const m = c <= knee ? c / knee : 1 + above * 0.6;

  // _: shadow alpha boost scaling proportionally past contrast = 30
  const shadowAlphaBoost = c <= knee ? 1 : 1 + ((c - knee) / 60) * 0.65;

  // Empirical 1.09x light-mode alpha-border compensation
  const lightAlphaBorderMultiplier = isDark ? 1 : 1.09;

  return {
    s,
    u,
    f,
    m,
    shadowAlphaBoost,
    lightAlphaBorderMultiplier,
  };
}

/**
 * Ensures foreground `fg` reaches at least `minRatio` WCAG contrast against
 * `bg` by nudging `fg` lightness away from `bg`, preserving hue and chroma.
 */
function ensureForegroundWcag(
  fg: LchColor,
  bg: LchColor,
  minRatio: number,
  preferLight: boolean,
): LchColor {
  const initial = clampChroma(fg, "RGB");
  if (wcagContrast(initial, bg) >= minRatio) {
    return initial;
  }

  const targetExtreme = preferLight ? 100 : 0;
  let lo = fg[0];
  let hi = targetExtreme;
  let best = clampChroma([targetExtreme, fg[1], fg[2]], "RGB");

  if (wcagContrast(best, bg) < minRatio) {
    // Try opposite polarity if preferred polarity cannot satisfy minRatio
    const altExtreme = preferLight ? 0 : 100;
    const alt = clampChroma([altExtreme, fg[1], fg[2]], "RGB");
    if (wcagContrast(alt, bg) > wcagContrast(best, bg)) {
      best = alt;
      hi = altExtreme;
    } else {
      return best;
    }
  }

  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) * 0.5;
    const candidate = clampChroma([mid, fg[1], fg[2]], "RGB");
    if (wcagContrast(candidate, bg) >= minRatio + 0.05) {
      best = candidate;
      hi = mid;
    } else {
      lo = mid;
    }
  }
  return best;
}

/**
 * Dual-guard find-match solver guaranteeing:
 * 1. `wcagContrast(matchInk, matchBg) >= 4.5`
 * 2. `deltaE2000(matchBg, bg) >= 10` (and optional separation from `otherBg`)
 */
function solveFindMatchPair(
  bg: LchColor,
  hue: number,
  targetL: number,
  targetC: number,
  otherBg?: LchColor,
): { readonly bg: LchColor; readonly ink: LchColor } {
  const isDark = bg[0] < 50;
  let matchBg = clampChroma([clamp(targetL, 0, 100), targetC, hue], "RGB");

  // Guard 1: ensure perceptual separation from surface bg (and passive match bg)
  const needsSeparation = (candidate: LchColor): boolean =>
    deltaE2000(candidate, bg) < MIN_FIND_MATCH_DELTA_E ||
    (otherBg !== undefined &&
      deltaE2000(candidate, otherBg) < MIN_FIND_MATCH_DELTA_E);

  if (needsSeparation(matchBg)) {
    const step = isDark ? 4 : -4;
    let l = matchBg[0];
    for (let i = 0; i < 20 && needsSeparation(matchBg); i++) {
      l = clamp(l + step, 0, 100);
      matchBg = clampChroma([l, targetC, hue], "RGB");
    }
  }

  // Guard 2: pick high-contrast ink and enforce WCAG >= 4.5
  const polarity = getTextColor(matchBg);
  const darkInk: LchColor = [4, 0, 0];
  const lightInk: LchColor = [96, 0, 0];
  let matchInk: LchColor = polarity[0] === 0 ? darkInk : lightInk;

  const darkRatio = wcagContrast(darkInk, matchBg);
  const lightRatio = wcagContrast(lightInk, matchBg);
  if (wcagContrast(matchInk, matchBg) < MIN_TEXT_WCAG) {
    matchInk = darkRatio >= lightRatio ? darkInk : lightInk;
  }

  if (wcagContrast(matchInk, matchBg) < MIN_TEXT_WCAG) {
    matchBg = solveWcagBackground(matchBg, matchInk, MIN_TEXT_WCAG);
  }

  return { bg: matchBg, ink: matchInk };
}

function buildShadowString(
  layers: readonly (readonly [
    x: number,
    y: number,
    blur: number,
    spread: number,
    alpha: number,
  ])[],
  shadowColor: LchColor,
  alphaBoost: number,
  format: ColorFormat,
): string {
  return layers
    .map(([x, y, blur, spread, baseAlpha]) => {
      const a = clamp(baseAlpha * alphaBoost, 0.02, 0.95);
      const colorCss = toCss(format, adjustTo(shadowColor, { a }));
      return `${x}px ${y}px ${blur}px ${spread}px ${colorCss}`;
    })
    .join(", ");
}

/**
 * Projects a `GeneratedTheme` into the exact 59-key override map expected by
 * `stylex.createTheme(noirColors, ...)`.
 */
export function toNoirColorOverrides(
  theme: GeneratedTheme,
  format: ColorFormat = theme.format,
): NoirColorOverrides {
  const c = theme.lch;
  const f = (color: LchColor): string => toCss(format, color);
  return {
    shell: f(c.shell),
    bg: f(c.bg),
    card: f(c.card),
    composerFrame: f(c.composerFrame),
    composerBg: f(c.composerBg),
    composerBgFocus: f(c.composerBgFocus),
    raised: f(c.raised),
    input: f(c.input),
    popover: f(c.popover),

    ink: f(c.ink),
    inkSecondary: f(c.inkSecondary),
    inkMuted: f(c.inkMuted),
    inkInverse: f(c.inkInverse),
    inkDisabled: f(c.inkDisabled),

    borderSubtle: f(c.borderSubtle),
    border: f(c.border),
    borderStrong: f(c.borderStrong),
    cardEdge: f(c.cardEdge),
    cardEdgeStrong: f(c.cardEdgeStrong),
    specular: f(c.specular),

    hover: f(c.hover),
    hoverSubtle: f(c.hoverSubtle),
    hoverStrong: f(c.hoverStrong),
    rowSelected: f(c.rowSelected),
    wash: f(c.wash),
    selection: f(c.selection),
    focusRing: f(c.focusRing),

    backdrop: f(c.backdrop),
    backdropStrong: f(c.backdropStrong),
    shadowTint: f(c.shadowTint),
    surfaceTintFaint: f(c.surfaceTintFaint),
    surfaceTintSubtle: f(c.surfaceTintSubtle),
    surfaceTintSoft: f(c.surfaceTintSoft),
    surfaceTint: f(c.surfaceTint),
    surfaceActive: f(c.surfaceActive),
    chipBorder: f(c.chipBorder),
    chipBorderHover: f(c.chipBorderHover),

    accent: f(c.accent),
    accentHover: f(c.accentHover),
    accentActive: f(c.accentActive),
    onAccent: f(c.onAccent),

    success: f(c.success),
    successBg: f(c.successBg),
    successBorder: f(c.successBorder),
    danger: f(c.danger),
    dangerBg: f(c.dangerBg),
    dangerBgHover: f(c.dangerBgHover),
    dangerBorder: f(c.dangerBorder),
    warning: f(c.warning),
    warningBg: f(c.warningBg),
    warningBorder: f(c.warningBorder),
    warningTint: f(c.warningTint),
    warningTintHover: f(c.warningTintHover),
    blue: f(c.blue),
    blueBg: f(c.blueBg),
    blueBorder: f(c.blueBorder),
    cyan: f(c.cyan),
    magenta: f(c.magenta),
    punctuation: f(c.punctuation),
  };
}

/**
 * Projects a `GeneratedTheme` into the exact 6-key override map expected by
 * `stylex.createTheme(noirElevation, ...)`, including Retina hairline border shadows.
 */
export function toNoirElevationOverrides(
  theme: GeneratedTheme,
  format: ColorFormat = theme.format,
): NoirElevationOverrides {
  const c = theme.lch;
  const shadowColor = theme.elevation.shadowColor;
  const alphaBoost = theme.elevation.shadowAlphaBoost;
  const shadowBaseScale = theme.isDark ? 1 : 0.36;
  const f = (color: LchColor): string => toCss(format, color);

  const shadowCss = (baseAlpha: number): string =>
    f(
      adjustTo(shadowColor, {
        a: clamp(baseAlpha * shadowBaseScale * alphaBoost, 0.03, 0.92),
      }),
    );

  const insetEdge = f(
    adjustTo(c.ink, {
      a: clamp(
        0.06 * theme.scales.s * theme.scales.lightAlphaBorderMultiplier,
        0.02,
        0.35,
      ),
    }),
  );

  return {
    shadowFocus: `0 0 0 1px ${f(c.focusRing)}`,
    shadowBorder: {
      default: `0 0 0 1px ${f(c.border)}`,
      [RETINA_MEDIA]: `0 0 0 0.5px ${f(theme.borders.lch.borderThin)}`,
    },
    shadowLow: `0px 0.5px 1px 1px ${shadowCss(0.3)}`,
    shadowMedium: [
      `0 3px 8px ${shadowCss(0.5)}`,
      `0 2px 5px ${shadowCss(0.4)}`,
      `0 1px 1px ${shadowCss(0.3)}`,
    ].join(", "),
    shadowHigh: [
      `0 4px 40px ${shadowCss(0.65)}`,
      `0 3px 20px ${shadowCss(0.55)}`,
      `0 3px 12px ${shadowCss(0.45)}`,
      `0 2px 8px ${shadowCss(0.38)}`,
      `0 1px 1px ${shadowCss(0.3)}`,
    ].join(", "),
    shadowInset: [
      `inset 0 1px 3px ${shadowCss(0.55)}`,
      `inset 0 1px 1px ${shadowCss(0.4)}`,
      `inset 0 0 0 1px ${insetEdge}`,
    ].join(", "),
  };
}

/**
 * Projects a `GeneratedTheme` into the exact 9-key override map expected by
 * `stylex.createTheme(noirBorder, ...)`, preserving Retina `@media` 0.5px boosts.
 */
export function toNoirBorderOverrides(
  theme: GeneratedTheme,
  format: ColorFormat = theme.format,
): NoirBorderOverrides {
  const c = theme.lch;
  const b = theme.borders.lch;
  const f = (color: LchColor): string => toCss(format, color);

  return {
    thinPixel: {
      default: "1px",
      [RETINA_MEDIA]: "0.5px",
    },
    borderFaintThin: {
      default: f(c.borderSubtle),
      [RETINA_MEDIA]: f(b.borderSubtleThin),
    },
    borderThin: {
      default: f(c.border),
      [RETINA_MEDIA]: f(b.borderThin),
    },
    borderSolidThin: {
      default: f(b.borderSolid),
      [RETINA_MEDIA]: f(b.borderSolidThin),
    },
    borderStrongThin: {
      default: f(c.borderStrong),
      [RETINA_MEDIA]: f(b.borderStrongThin),
    },
    borderFaintAlphaThin: {
      default: f(b.borderFaintAlpha),
      [RETINA_MEDIA]: f(b.borderFaintAlphaThin),
    },
    borderAlphaThin: {
      default: f(c.cardEdge),
      [RETINA_MEDIA]: f(b.cardEdgeThin),
    },
    borderSolidAlphaThin: {
      default: f(b.borderSolidAlpha),
      [RETINA_MEDIA]: f(b.borderSolidAlphaThin),
    },
    borderStrongAlphaThin: {
      default: f(c.cardEdgeStrong),
      [RETINA_MEDIA]: f(b.cardEdgeStrongThin),
    },
  };
}

function buildHatchPattern(strokeColorCss: string): string {
  return `repeating-linear-gradient(-45deg, transparent 0 1.75px, ${strokeColorCss} 1.75px 2px)`;
}

/**
 * Projects a `GeneratedTheme` into the exact 18-key override map expected by
 * `stylex.createTheme(noirDiff, ...)` for standard green/red diff rendering.
 */
export function toNoirDiffOverrides(
  theme: GeneratedTheme,
  format: ColorFormat = theme.format,
): NoirDiffOverrides {
  const d = theme.diff.lch;
  const f = (color: LchColor): string => toCss(format, color);
  return {
    addedBg: f(d.addedLineBg),
    addedInlineBg: f(d.addedInlineBg),
    addedGutterBg: f(d.addedGutterBg),
    addedGutterFg: f(d.addedGutterFg),
    removedBg: f(d.removedLineBg),
    removedInlineBg: f(d.removedInlineBg),
    removedGutterBg: f(d.removedGutterBg),
    removedGutterFg: f(d.removedGutterFg),
    hunkBg: f(d.hunkBg),
    hunkFg: f(d.hunkFg),
    contextBg: f(d.contextBg),
    blankBg: f(d.blankBg),
    movedBg: f(d.movedBg),
    findMatchBg: f(d.findMatchBg),
    findMatchActiveBg: f(d.findMatchActiveBg),
    findMatchBorder: f(d.findMatchBorder),
    hatchPattern: buildHatchPattern(f(d.hatchStroke)),
    inlinePaddingBlock: theme.diff.inlinePaddingBlock,
  };
}

/**
 * Projects a `GeneratedTheme` into the exact 18-key override map expected by
 * `stylex.createTheme(noirDiff, ...)` for Blue/Yellow colorblind diff mode.
 */
export function toNoirColorblindDiffOverrides(
  theme: GeneratedTheme,
  format: ColorFormat = theme.format,
): NoirDiffOverrides {
  const d = theme.diff.lch;
  const f = (color: LchColor): string => toCss(format, color);
  return {
    addedBg: f(d.colorblindAddedLineBg),
    addedInlineBg: f(d.colorblindAddedInlineBg),
    addedGutterBg: f(d.colorblindAddBg),
    addedGutterFg: f(d.colorblindAddedGutterFg),
    removedBg: f(d.colorblindRemovedLineBg),
    removedInlineBg: f(d.colorblindRemovedInlineBg),
    removedGutterBg: f(d.colorblindDelBg),
    removedGutterFg: f(d.colorblindRemovedGutterFg),
    hunkBg: f(d.hunkBg),
    hunkFg: f(d.hunkFg),
    contextBg: f(d.contextBg),
    blankBg: f(d.blankBg),
    movedBg: f(d.movedBg),
    findMatchBg: f(d.findMatchBg),
    findMatchActiveBg: f(d.findMatchActiveBg),
    findMatchBorder: f(d.findMatchBorder),
    hatchPattern: buildHatchPattern(f(d.colorblindHatchStroke)),
    inlinePaddingBlock: theme.diff.inlinePaddingBlock,
  };
}

// ---------------------------------------------------------------------------
// Memoized algorithmic theme generator
// ---------------------------------------------------------------------------

const THEME_CACHE = new Map<string, GeneratedTheme>();

/**
 * Generates (and memoizes) a complete semantic theme from a 3-part `ThemeSeed`,
 * with recursive sub-themes satisfying strict round-trip identity
 * (`elevatedTheme(subTheme(T)) === T` and `subTheme(elevatedTheme(T)) === T`
 * on non-pure-white themes).
 */
export function generateTheme(
  input: ThemeSeed,
  format: ColorFormat = "RGB",
): GeneratedTheme {
  const normalizedSeed: ThemeSeed = {
    base: normalizeLch(input.base),
    accent: normalizeLch(input.accent),
    contrast: round4(clamp(input.contrast, 0, 100)),
    ...(input.sidebarInput !== undefined
      ? {
          sidebarInput: {
            base: normalizeLch(input.sidebarInput.base),
            accent: normalizeLch(input.sidebarInput.accent),
            contrast: round4(clamp(input.sidebarInput.contrast, 0, 100)),
          },
        }
      : {}),
  };

  const cacheKey = computeCacheKey(normalizedSeed, format);
  const cached = THEME_CACHE.get(cacheKey);
  if (cached !== undefined) {
    return cached;
  }

  const base = normalizedSeed.base;
  const baseL = base[0];
  const baseC = base[1];
  const baseH = base[2];
  const isDark = baseL < 50;
  const dir = isDark ? 1 : -1;

  const scales = computeScales(normalizedSeed.contrast, isDark);
  const { s, u, f, m, shadowAlphaBoost, lightAlphaBorderMultiplier } = scales;

  // -------------------------------------------------------------------------
  // 1. Surfaces (pure neutral obsidian preserved when baseC === 0)
  // -------------------------------------------------------------------------
  const bg = clampChroma(base, "RGB");
  const shell = clampChroma(
    adjust(bg, { l: isDark ? -2.3 * s : -2.2 * s }),
    "RGB",
  );
  const card = clampChroma(
    adjust(bg, { l: isDark ? 1.0 * s : 1.5 * s }),
    "RGB",
  );
  const composerFrame = clampChroma(
    adjust(bg, { l: isDark ? 0.6 * s : -0.9 * s }),
    "RGB",
  );
  const composerBg = clampChroma(
    adjust(bg, { l: isDark ? 1.8 * s : 1.8 * s }),
    "RGB",
  );
  const composerBgFocus = clampChroma(
    adjust(bg, { l: isDark ? 2.5 * s : 2.1 * s }),
    "RGB",
  );
  const raised = clampChroma(
    adjust(bg, { l: isDark ? 5.6 * s : -3.2 * s }),
    "RGB",
  );
  const inputSurface = clampChroma(
    adjust(bg, { l: isDark ? 8.0 * u : -4.2 * u }),
    "RGB",
  );
  const popover = clampChroma(
    adjust(bg, { l: isDark ? 5.8 * s : 1.8 * s }),
    "RGB",
  );

  // -------------------------------------------------------------------------
  // 2. Ink ramp (guaranteed WCAG >= 4.5 on primary & secondary text)
  // -------------------------------------------------------------------------
  const polarityInk = getTextColor(bg);
  const inkPrefersLight = polarityInk[0] > 50;
  const inkChroma = Math.min(baseC * 0.15, 2);
  const hcInkBoost = Math.max(0, m - 1);

  const rawInk: LchColor = inkPrefersLight
    ? [clamp(94 + hcInkBoost * 4, 0, 100), inkChroma, baseH]
    : [clamp(10 - hcInkBoost * 6, 0, 100), inkChroma, baseH];
  const ink = ensureForegroundWcag(
    ensureForegroundWcag(rawInk, bg, MIN_TEXT_WCAG, inkPrefersLight),
    raised,
    MIN_TEXT_WCAG,
    inkPrefersLight,
  );

  const rawInkSecondary: LchColor = inkPrefersLight
    ? [clamp(54 + hcInkBoost * 18, 0, 92), inkChroma, baseH]
    : [clamp(42 - hcInkBoost * 16, 8, 100), inkChroma, baseH];
  const inkSecondary = ensureForegroundWcag(
    rawInkSecondary,
    bg,
    MIN_TEXT_WCAG,
    inkPrefersLight,
  );

  const rawInkMuted: LchColor = inkPrefersLight
    ? [clamp(44 + hcInkBoost * 18, 0, 84), inkChroma, baseH]
    : [clamp(52 - hcInkBoost * 18, 16, 100), inkChroma, baseH];
  const inkMuted = clampChroma(rawInkMuted, "RGB");

  const inkInverse: LchColor = inkPrefersLight
    ? clampChroma([4, inkChroma, baseH], "RGB")
    : clampChroma([98, inkChroma, baseH], "RGB");

  const inkDisabled = adjustTo(ink, {
    a: clamp((isDark ? 0.28 : 0.32) + hcInkBoost * 0.12, 0.28, 0.6),
  });

  // -------------------------------------------------------------------------
  // 3. Borders & translucent alpha edges (scaled by f + 1.09x light boost)
  // -------------------------------------------------------------------------
  const borderChroma = Math.min(baseC * 0.35, 4);
  const borderSubtle = clampChroma(
    [clamp(baseL + dir * 6.8 * f, 0, 100), borderChroma, baseH],
    "RGB",
  );
  const border = clampChroma(
    [clamp(baseL + dir * 15.5 * f, 0, 100), borderChroma, baseH],
    "RGB",
  );
  const borderStrong = clampChroma(
    [clamp(baseL + dir * 24.0 * f, 0, 100), borderChroma, baseH],
    "RGB",
  );

  const alphaBorderScale = f * lightAlphaBorderMultiplier;
  const cardEdge = adjustTo(ink, {
    a: clamp(0.11 * alphaBorderScale, 0.02, 0.85),
  });
  const cardEdgeStrong = adjustTo(ink, {
    a: clamp(0.2 * alphaBorderScale, 0.04, 0.95),
  });
  const specular = adjustTo(ink, {
    a: clamp(0.065 * s * lightAlphaBorderMultiplier, 0.02, 0.45),
  });

  // -------------------------------------------------------------------------
  // 4. Interactive states, Overlays, Surface Tints & Accent
  // -------------------------------------------------------------------------
  const hover = adjustTo(ink, {
    a: clamp(0.08 * u * lightAlphaBorderMultiplier, 0.04, 0.22),
  });
  const hoverSubtle = adjustTo(ink, {
    a: clamp(0.06 * u * lightAlphaBorderMultiplier, 0.03, 0.18),
  });
  const hoverStrong = adjustTo(ink, {
    a: clamp(0.16 * u * lightAlphaBorderMultiplier, 0.08, 0.34),
  });
  const rowSelected = raised;
  const wash = adjustTo(ink, {
    a: clamp(0.22 * u * lightAlphaBorderMultiplier, 0.12, 0.42),
  });
  const selection = adjustTo(ink, {
    a: clamp(0.35 * u, 0.22, 0.55),
  });
  const focusRing = adjustTo(ink, {
    a: clamp(0.6 + (f - 1) * 0.12, 0.55, 0.95),
  });

  const shadowColor: LchColor = isDark
    ? [0, 0, 0]
    : clampChroma([12, Math.min(baseC * 0.5, 4), baseH], "RGB");
  const backdropBase: LchColor = isDark
    ? shell
    : clampChroma([4, Math.min(baseC * 0.25, 2), baseH], "RGB");
  const backdrop = adjustTo(backdropBase, {
    a: clamp((isDark ? 0.72 : 0.42) * shadowAlphaBoost, 0.35, 0.88),
  });
  const backdropStrong = adjustTo(backdropBase, {
    a: clamp((isDark ? 0.86 : 0.58) * shadowAlphaBoost, 0.45, 0.94),
  });
  const shadowTint = adjustTo(shadowColor, {
    a: clamp((isDark ? 0.72 : 0.24) * shadowAlphaBoost, 0.14, 0.92),
  });
  const surfaceTintFaint = adjustTo(ink, {
    a: clamp(0.025 * s * lightAlphaBorderMultiplier, 0.015, 0.12),
  });
  const surfaceTintSubtle = adjustTo(ink, {
    a: clamp(0.045 * s * lightAlphaBorderMultiplier, 0.025, 0.18),
  });
  const surfaceTintSoft = adjustTo(ink, {
    a: clamp(0.055 * s * lightAlphaBorderMultiplier, 0.03, 0.22),
  });
  const surfaceTint = adjustTo(ink, {
    a: clamp(0.065 * s * lightAlphaBorderMultiplier, 0.035, 0.25),
  });
  const surfaceActive = adjustTo(ink, {
    a: clamp(0.12 * u * lightAlphaBorderMultiplier, 0.06, 0.32),
  });
  const chipBorder = adjustTo(ink, {
    a: clamp(0.25 * alphaBorderScale, 0.12, 0.92),
  });
  const chipBorderHover = adjustTo(ink, {
    a: clamp(0.45 * alphaBorderScale, 0.22, 0.98),
  });

  const accent = clampChroma(normalizedSeed.accent, "RGB");
  const accentIsLight = accent[0] > 50;
  const accentHover = clampChroma(
    adjust(accent, { l: accentIsLight ? 3 : 8 }),
    "RGB",
  );
  const accentActive = clampChroma(
    adjust(accent, { l: accentIsLight ? -14 : 16 }),
    "RGB",
  );
  const accentPolarity = getTextColor(accent);
  const rawOnAccent: LchColor =
    accentPolarity[0] === 0
      ? [4, Math.min(accent[1] * 0.1, 2), accent[2]]
      : [98, Math.min(accent[1] * 0.1, 2), accent[2]];
  const onAccent = ensureForegroundWcag(
    rawOnAccent,
    accent,
    MIN_TEXT_WCAG,
    accentPolarity[0] > 50,
  );

  // -------------------------------------------------------------------------
  // 5. Semantic status & syntax tokens (APCA > 38 on status bgs, WCAG >= 4.5)
  // -------------------------------------------------------------------------
  const statusHue = {
    success: 132,
    danger: 32,
    warning: 85,
    info: 252,
    cyan: 198,
    magenta: 326,
  } as const;

  const makeStatusInk = (
    hue: number,
    darkL: number,
    darkC: number,
    lightL: number,
    lightC: number,
  ): LchColor => {
    const raw: LchColor = isDark
      ? [clamp(darkL + hcInkBoost * 6, 0, 96), darkC, hue]
      : [clamp(lightL - hcInkBoost * 7, 12, 100), lightC, hue];
    return ensureForegroundWcag(raw, bg, MIN_TEXT_WCAG, inkPrefersLight);
  };

  const success = makeStatusInk(statusHue.success, 79, 38, 40, 44);
  const danger = makeStatusInk(statusHue.danger, 64, 82, 42, 68);
  const warning = makeStatusInk(statusHue.warning, 80, 56, 40, 52);
  const blue = makeStatusInk(statusHue.info, 72, 40, 40, 48);
  const info = blue;
  const cyan = makeStatusInk(statusHue.cyan, 78, 34, 40, 38);
  const magenta = makeStatusInk(statusHue.magenta, 69, 36, 40, 44);
  const punctuation = ensureForegroundWcag(
    isDark
      ? [clamp(81 + hcInkBoost * 8, 0, 96), inkChroma, baseH]
      : [clamp(32 - hcInkBoost * 8, 10, 100), inkChroma, baseH],
    bg,
    MIN_TEXT_WCAG,
    inkPrefersLight,
  );

  const solveStatusBg = (
    hue: number,
    statusInk: LchColor,
    darkTargetL: number,
    lightTargetL: number,
    chroma: number,
  ): LchColor => {
    const targetL = isDark
      ? clamp(baseL + darkTargetL * s, 0, 40)
      : clamp(baseL - lightTargetL * s, 60, 100);
    let candidate = solveApcaBackground(hue, ink, MIN_STATUS_APCA, {
      targetChroma: chroma,
      targetL,
      preferDark: isDark,
    });
    if (apcaContrast(statusInk, candidate) <= MIN_STATUS_APCA) {
      candidate = solveApcaBackground(hue, statusInk, MIN_STATUS_APCA, {
        targetChroma: chroma,
        targetL: candidate[0],
        preferDark: isDark,
      });
    }
    return candidate;
  };

  const successBg = solveStatusBg(statusHue.success, success, 7.0, 5.2, 18);
  const dangerBg = solveStatusBg(statusHue.danger, danger, 7.5, 5.2, 20);
  const warningBg = solveStatusBg(statusHue.warning, warning, 7.2, 5.8, 22);
  const infoBg = solveStatusBg(statusHue.info, info, 7.2, 5.2, 18);

  const makeStatusBorder = (hue: number, chroma: number): LchColor =>
    clampChroma(
      [clamp(baseL + dir * 16.5 * f, 0, 100), chroma, hue],
      "RGB",
    );

  const successBorder = makeStatusBorder(statusHue.success, 24);
  const dangerBorder = makeStatusBorder(statusHue.danger, 30);
  const warningBorder = makeStatusBorder(statusHue.warning, 28);
  const infoBorder = makeStatusBorder(statusHue.info, 26);

  const dangerBgHover = adjustTo(danger, {
    a: clamp((isDark ? 0.25 : 0.18) * u, 0.12, 0.42),
  });
  const warningTint = adjustTo(warning, {
    a: clamp((isDark ? 0.14 : 0.16) * u, 0.08, 0.34),
  });
  const warningTintHover = adjustTo(warning, {
    a: clamp((isDark ? 0.24 : 0.26) * u, 0.14, 0.46),
  });

  const lchColors: GeneratedLchColors = {
    shell,
    bg,
    card,
    composerFrame,
    composerBg,
    composerBgFocus,
    raised,
    input: inputSurface,
    popover,

    ink,
    inkSecondary,
    inkMuted,
    inkInverse,
    inkDisabled,

    borderSubtle,
    border,
    borderStrong,
    cardEdge,
    cardEdgeStrong,
    specular,

    hover,
    hoverSubtle,
    hoverStrong,
    rowSelected,
    wash,
    selection,
    focusRing,

    backdrop,
    backdropStrong,
    shadowTint,
    surfaceTintFaint,
    surfaceTintSubtle,
    surfaceTintSoft,
    surfaceTint,
    surfaceActive,
    chipBorder,
    chipBorderHover,

    accent,
    accentHover,
    accentActive,
    onAccent,

    success,
    successBg,
    successBorder,
    danger,
    dangerBg,
    dangerBgHover,
    dangerBorder,
    warning,
    warningBg,
    warningBorder,
    warningTint,
    warningTintHover,
    info,
    infoBg,
    infoBorder,
    blue,
    blueBg: infoBg,
    blueBorder: infoBorder,
    cyan,
    magenta,
    punctuation,
  };

  // -------------------------------------------------------------------------
  // 6. Retina `*Thin` borders (+50%..+100% dark-mode lightness boost)
  // -------------------------------------------------------------------------
  const boostBorderL = (b: LchColor, darkBoost: number, lightBoost: number): LchColor => {
    const delta = b[0] - baseL;
    const mult = isDark ? darkBoost : lightBoost;
    return clampChroma([clamp(baseL + delta * mult, 0, 100), b[1], b[2]], "RGB");
  };

  const borderSolid = clampChroma(
    [clamp(baseL + dir * 19.8 * f, 0, 100), borderChroma, baseH],
    "RGB",
  );
  const borderSubtleThin = boostBorderL(borderSubtle, 2.0, 1.25); // +100% dark
  const borderThin = boostBorderL(border, 1.75, 1.2); // +75% dark
  const borderSolidThin = boostBorderL(borderSolid, 1.62, 1.18); // +62% dark
  const borderStrongThin = boostBorderL(borderStrong, 1.5, 1.15); // +50% dark

  const borderFaintAlpha = adjustTo(ink, {
    a: clamp(0.08 * alphaBorderScale, 0.02, 0.78),
  });
  const borderFaintAlphaThin = adjustTo(borderFaintAlpha, {
    a: clamp((borderFaintAlpha[3] ?? 1) * (isDark ? 1.75 : 1.25), 0.03, 0.9),
  });
  const cardEdgeThin = adjustTo(cardEdge, {
    a: clamp((cardEdge[3] ?? 1) * (isDark ? 1.75 : 1.25), 0.04, 0.95),
  });
  const borderSolidAlpha = adjustTo(ink, {
    a: clamp(0.16 * alphaBorderScale, 0.04, 0.88),
  });
  const borderSolidAlphaThin = adjustTo(borderSolidAlpha, {
    a: clamp((borderSolidAlpha[3] ?? 1) * (isDark ? 1.62 : 1.22), 0.06, 0.96),
  });
  const cardEdgeStrongThin = adjustTo(cardEdgeStrong, {
    a: clamp((cardEdgeStrong[3] ?? 1) * (isDark ? 1.5 : 1.2), 0.08, 1),
  });

  const borders: NoirBorderTokens = {
    borderSubtleThin: toCss(format, borderSubtleThin),
    borderThin: toCss(format, borderThin),
    borderSolidThin: toCss(format, borderSolidThin),
    borderStrongThin: toCss(format, borderStrongThin),
    cardEdgeThin: toCss(format, cardEdgeThin),
    cardEdgeStrongThin: toCss(format, cardEdgeStrongThin),
    lch: {
      borderSubtleThin,
      borderThin,
      borderSolid,
      borderSolidThin,
      borderStrongThin,
      borderFaintAlpha,
      borderFaintAlphaThin,
      cardEdgeThin,
      borderSolidAlpha,
      borderSolidAlphaThin,
      cardEdgeStrongThin,
    },
  };

  // -------------------------------------------------------------------------
  // 7. Elevation shadows (`noirElevation`, scaled by shadowAlphaBoost `_`)
  // -------------------------------------------------------------------------
  const shadowBaseScale = isDark ? 1 : 0.42;

  const elevation: NoirElevationTokens = {
    sm: buildShadowString(
      [[0, 1, 2, 0, 0.28 * shadowBaseScale]],
      shadowColor,
      shadowAlphaBoost,
      format,
    ),
    md: buildShadowString(
      [
        [0, 2, 6, -1, 0.34 * shadowBaseScale],
        [0, 1, 2, -1, 0.22 * shadowBaseScale],
      ],
      shadowColor,
      shadowAlphaBoost,
      format,
    ),
    lg: buildShadowString(
      [
        [0, 8, 24, -4, 0.44 * shadowBaseScale],
        [0, 2, 6, -2, 0.26 * shadowBaseScale],
      ],
      shadowColor,
      shadowAlphaBoost,
      format,
    ),
    popover: buildShadowString(
      [
        [0, 12, 32, -4, 0.5 * shadowBaseScale],
        [0, 2, 8, -2, 0.3 * shadowBaseScale],
      ],
      shadowColor,
      shadowAlphaBoost,
      format,
    ),
    modal: buildShadowString(
      [
        [0, 24, 60, -8, 0.62 * shadowBaseScale],
        [0, 6, 18, -4, 0.34 * shadowBaseScale],
      ],
      shadowColor,
      shadowAlphaBoost,
      format,
    ),
    shadowColor,
    shadowAlphaBoost,
  };

  // -------------------------------------------------------------------------
  // 8. Diff tokens (`noirDiff`): Standard + Colorblind Blue/Yellow + Find-Match
  // -------------------------------------------------------------------------
  const diffLineAlpha = clamp(
    (isDark ? 0.095 : 0.06) * Math.min(s, 1.3),
    0.055,
    0.14,
  );
  const diffInlineAlpha = clamp(
    (isDark ? 0.16 : 0.1) * Math.min(s, 1.3),
    0.095,
    0.22,
  );

  const addBg = successBg;
  const addInk = success;
  const addGutter = success;
  const addHighlightBg = solveStatusBg(statusHue.success, success, 14, 11, 28);

  const delBg = dangerBg;
  const delInk = danger;
  const delGutter = danger;
  const delHighlightBg = solveStatusBg(statusHue.danger, danger, 14, 11, 32);

  const hunkBg = infoBg;
  const hunkInk = blue;

  // Opaque alpha-composited line & inline word-diff backgrounds over canvas bg
  const addedLineBg = composite(adjustTo(addInk, { a: diffLineAlpha }), bg);
  const addedInlineBg = composite(adjustTo(addInk, { a: diffInlineAlpha }), bg);
  const addedGutterBg = addBg;
  const addedGutterFg = ensureForegroundWcag(
    addInk,
    addedGutterBg,
    MIN_TEXT_WCAG,
    inkPrefersLight,
  );

  const removedLineBg = composite(adjustTo(delInk, { a: diffLineAlpha }), bg);
  const removedInlineBg = composite(adjustTo(delInk, { a: diffInlineAlpha }), bg);
  const removedGutterBg = delBg;
  const removedGutterFg = ensureForegroundWcag(
    delInk,
    removedGutterBg,
    MIN_TEXT_WCAG,
    inkPrefersLight,
  );

  const hunkFg = ensureForegroundWcag(
    hunkInk,
    hunkBg,
    MIN_TEXT_WCAG,
    inkPrefersLight,
  );
  const contextBg = bg;
  const blankBg = composite(adjustTo(shell, { a: 0.65 }), bg);
  const movedBg = composite(
    adjustTo(magenta, { a: isDark ? 0.11 : 0.08 }),
    bg,
  );

  // Colorblind mode: Cool Blue (H=250) vs Warm Golden-Amber (H=68) with
  // deliberate lightness + opponent-axis separation across all 3 CVD types
  const cbAddHue = 250;
  const cbDelHue = 68;

  const colorblindAddInk = makeStatusInk(cbAddHue, 68, 48, 34, 52);
  const colorblindDelInk = makeStatusInk(cbDelHue, 84, 62, 46, 56);
  const colorblindAddGutter = colorblindAddInk;
  const colorblindDelGutter = colorblindDelInk;

  const colorblindAddBg = solveStatusBg(cbAddHue, colorblindAddInk, 7.0, 5.5, 22);
  const colorblindDelBg = solveStatusBg(cbDelHue, colorblindDelInk, 12.5, 11.0, 28);
  const colorblindAddHighlightBg = solveStatusBg(
    cbAddHue,
    colorblindAddInk,
    14.0,
    11.5,
    34,
  );
  const colorblindDelHighlightBg = solveStatusBg(
    cbDelHue,
    colorblindDelInk,
    20.0,
    17.5,
    40,
  );

  const colorblindAddedLineBg = composite(
    adjustTo(colorblindAddInk, { a: diffLineAlpha }),
    bg,
  );
  const colorblindAddedInlineBg = composite(
    adjustTo(colorblindAddInk, { a: diffInlineAlpha }),
    bg,
  );
  const colorblindAddedGutterFg = ensureForegroundWcag(
    colorblindAddInk,
    colorblindAddBg,
    MIN_TEXT_WCAG,
    inkPrefersLight,
  );
  const colorblindRemovedLineBg = composite(
    adjustTo(colorblindDelInk, { a: diffLineAlpha }),
    bg,
  );
  const colorblindRemovedInlineBg = composite(
    adjustTo(colorblindDelInk, { a: diffInlineAlpha }),
    bg,
  );
  const colorblindRemovedGutterFg = ensureForegroundWcag(
    colorblindDelInk,
    colorblindDelBg,
    MIN_TEXT_WCAG,
    inkPrefersLight,
  );

  const passiveFind = solveFindMatchPair(
    bg,
    85,
    isDark ? 32 : 90,
    isDark ? 36 : 56,
  );
  const activeFind = solveFindMatchPair(
    bg,
    58,
    isDark ? 78 : 66,
    isDark ? 74 : 76,
    passiveFind.bg,
  );
  const findMatchBorder = ensureForegroundWcag(
    clampChroma([isDark ? 82 : 34, 70, 58], "RGB"),
    bg,
    MIN_TEXT_WCAG,
    inkPrefersLight,
  );
  const hatchStroke = adjustTo(delInk, { a: isDark ? 0.22 : 0.2 });
  const colorblindHatchStroke = adjustTo(colorblindDelInk, {
    a: isDark ? 0.24 : 0.22,
  });
  const inlinePaddingBlock = "2px";

  const diffLch = {
    addBg,
    addInk,
    addGutter,
    addHighlightBg,
    delBg,
    delInk,
    delGutter,
    delHighlightBg,
    hunkBg,
    hunkInk,
    addedLineBg,
    addedInlineBg,
    addedGutterBg,
    addedGutterFg,
    removedLineBg,
    removedInlineBg,
    removedGutterBg,
    removedGutterFg,
    hunkFg,
    contextBg,
    blankBg,
    movedBg,
    colorblindAddBg,
    colorblindAddInk,
    colorblindAddGutter,
    colorblindAddHighlightBg,
    colorblindDelBg,
    colorblindDelInk,
    colorblindDelGutter,
    colorblindDelHighlightBg,
    colorblindAddedLineBg,
    colorblindAddedInlineBg,
    colorblindAddedGutterFg,
    colorblindRemovedLineBg,
    colorblindRemovedInlineBg,
    colorblindRemovedGutterFg,
    findMatchBg: passiveFind.bg,
    findMatchInk: passiveFind.ink,
    findMatchActiveBg: activeFind.bg,
    findMatchActiveInk: activeFind.ink,
    findMatchBorder,
    hatchStroke,
    colorblindHatchStroke,
  } as const;

  const diff: NoirDiffTokens = {
    addBg: toCss(format, diffLch.addBg),
    addInk: toCss(format, diffLch.addInk),
    addGutter: toCss(format, diffLch.addGutter),
    addHighlightBg: toCss(format, diffLch.addHighlightBg),
    delBg: toCss(format, diffLch.delBg),
    delInk: toCss(format, diffLch.delInk),
    delGutter: toCss(format, diffLch.delGutter),
    delHighlightBg: toCss(format, diffLch.delHighlightBg),
    hunkBg: toCss(format, diffLch.hunkBg),
    hunkInk: toCss(format, diffLch.hunkInk),

    addedLineBg: toCss(format, diffLch.addedLineBg),
    addedInlineBg: toCss(format, diffLch.addedInlineBg),
    addedGutterBg: toCss(format, diffLch.addedGutterBg),
    addedGutterFg: toCss(format, diffLch.addedGutterFg),
    removedLineBg: toCss(format, diffLch.removedLineBg),
    removedInlineBg: toCss(format, diffLch.removedInlineBg),
    removedGutterBg: toCss(format, diffLch.removedGutterBg),
    removedGutterFg: toCss(format, diffLch.removedGutterFg),
    contextBg: toCss(format, diffLch.contextBg),
    blankBg: toCss(format, diffLch.blankBg),
    movedBg: toCss(format, diffLch.movedBg),
    hatchPattern: buildHatchPattern(toCss(format, diffLch.hatchStroke)),
    colorblindHatchPattern: buildHatchPattern(
      toCss(format, diffLch.colorblindHatchStroke),
    ),
    inlinePaddingBlock,

    colorblindAddBg: toCss(format, diffLch.colorblindAddBg),
    colorblindAddInk: toCss(format, diffLch.colorblindAddInk),
    colorblindAddGutter: toCss(format, diffLch.colorblindAddGutter),
    colorblindAddHighlightBg: toCss(format, diffLch.colorblindAddHighlightBg),
    colorblindDelBg: toCss(format, diffLch.colorblindDelBg),
    colorblindDelInk: toCss(format, diffLch.colorblindDelInk),
    colorblindDelGutter: toCss(format, diffLch.colorblindDelGutter),
    colorblindDelHighlightBg: toCss(format, diffLch.colorblindDelHighlightBg),

    findMatchBg: toCss(format, diffLch.findMatchBg),
    findMatchInk: toCss(format, diffLch.findMatchInk),
    findMatchActiveBg: toCss(format, diffLch.findMatchActiveBg),
    findMatchActiveInk: toCss(format, diffLch.findMatchActiveInk),
    findMatchBorder: toCss(format, diffLch.findMatchBorder),

    lch: diffLch,
  };

  // -------------------------------------------------------------------------
  // 9. Recursive sub-theme step (exact round-trip: elevated(sub(T)) === T)
  // -------------------------------------------------------------------------
  const elevStep = round4((isDark ? 2.0 : 1.2) * Math.min(s, 1.5));

  const deriveWithBase = (nextBase: LchColor, nextContrast = normalizedSeed.contrast): GeneratedTheme =>
    generateTheme(
      {
        ...normalizedSeed,
        base: normalizeLch(nextBase),
        contrast: round4(clamp(nextContrast, 0, 100)),
      },
      format,
    );

  const theme: GeneratedTheme = {
    seed: normalizedSeed,
    format,
    isDark,
    scales,
    lch: lchColors,
    colors: undefined as unknown as NoirColorOverrides,
    elevation,
    borders,
    diff,

    elevatedTheme: () =>
      deriveWithBase([clamp(round4(baseL + elevStep), 0, 100), baseC, baseH]),

    subTheme: () =>
      deriveWithBase([clamp(round4(baseL - elevStep), 0, 100), baseC, baseH]),

    sidebarTheme: () => {
      if (normalizedSeed.sidebarInput !== undefined) {
        return generateTheme(normalizedSeed.sidebarInput, format);
      }
      const sidebarDelta = isDark ? -elevStep : -elevStep * 1.4;
      return deriveWithBase([
        clamp(round4(baseL + sidebarDelta), 0, 100),
        baseC,
        baseH,
      ]);
    },

    menuTheme: () =>
      deriveWithBase(
        [
          clamp(round4(baseL + (isDark ? elevStep * 1.5 : elevStep)), 0, 100),
          baseC,
          baseH,
        ],
        Math.max(normalizedSeed.contrast, 30),
      ),

    selectedTheme: () =>
      deriveWithBase(mix(base, accent, isDark ? 0.14 : 0.1)),

    focusTheme: () =>
      deriveWithBase(
        [clamp(round4(baseL + (isDark ? elevStep * 0.5 : 0)), 0, 100), baseC, baseH],
        Math.min(100, normalizedSeed.contrast + 18),
      ),
  };

  // Populate `colors` using the canonical `toNoirColorOverrides` mapper
  (theme as { colors: NoirColorOverrides }).colors = toNoirColorOverrides(
    theme,
    format,
  );

  THEME_CACHE.set(cacheKey, theme);
  return theme;
}
