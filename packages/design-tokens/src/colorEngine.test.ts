import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type * as stylex from "@stylexjs/stylex";
import { afterEach, describe, expect, it } from "vitest";
import {
  adjust,
  adjustTo,
  apcaContrast,
  apcaContrastSigned,
  clampChroma,
  composite,
  deltaE2000,
  detectColorFormat,
  fromCss,
  getTextColor,
  labToLch,
  lchToDisplayP3,
  lchToLab,
  lchToOklch,
  lchToRgbHex,
  lchToSrgb,
  mix,
  oklchToLch,
  simulateColorVisionDeficiency,
  solveApcaBackground,
  solveWcagBackground,
  srgbToLch,
  toCss,
  wcagContrast,
  xyzD50ToD65,
  xyzD65ToD50,
  type ColorVisionDeficiency,
  type LchColor,
} from "./colorEngine.ts";
import {
  CODER_NOIR_DARK_HC_SEED,
  CODER_NOIR_DARK_SEED,
  CODER_NOIR_LIGHT_HC_SEED,
  CODER_NOIR_LIGHT_SEED,
  RETINA_MEDIA,
  generateTheme,
  resolveThemeScope,
  toNoirBorderOverrides,
  toNoirColorOverrides,
  toNoirColorblindDiffOverrides,
  toNoirDiffOverrides,
  toNoirElevationOverrides,
  type ThemeSeed,
} from "./generateTheme.ts";
import type { noirBorder, noirColors, noirDiff, noirElevation } from "./tokens.stylex.ts";

const ALL_PRESETS: readonly (readonly [string, ThemeSeed])[] = [
  ["Coder Noir Dark", CODER_NOIR_DARK_SEED],
  ["Coder Noir Dark HC", CODER_NOIR_DARK_HC_SEED],
  ["Coder Noir Light", CODER_NOIR_LIGHT_SEED],
  ["Coder Noir Light HC", CODER_NOIR_LIGHT_HC_SEED],
];

const ALL_CVD_TYPES: readonly ColorVisionDeficiency[] = [
  "protanopia",
  "deuteranopia",
  "tritanopia",
];

describe("colorEngine: CIE LCH / OKLCH / sRGB / Display-P3 conversions", () => {
  it("inverts Bradford D50 <-> D65 chromatic adaptation accurately", () => {
    const d50: readonly [number, number, number] = [
      0.3457 / 0.3585,
      1,
      (1 - 0.3457 - 0.3585) / 0.3585,
    ];
    const d65 = xyzD50ToD65(d50);
    expect(d65[0]).toBeCloseTo(0.3127 / 0.329, 6);
    expect(d65[1]).toBeCloseTo(1.0, 6);
    expect(d65[2]).toBeCloseTo((1 - 0.3127 - 0.329) / 0.329, 6);

    const back = xyzD65ToD50(d65);
    expect(back[0]).toBeCloseTo(d50[0], 6);
    expect(back[1]).toBeCloseTo(d50[1], 6);
    expect(back[2]).toBeCloseTo(d50[2], 6);
  });

  it("round-trips Coder Noir hex colors through LCH -> sRGB hex without drift", () => {
    const hexSamples = [
      "#050505",
      "#0a0a0a",
      "#0e0e0e",
      "#191919",
      "#1e1e1e",
      "#2c2c2c",
      "#ededed",
      "#9fd08a",
      "#ff4d42",
      "#e6c15c",
      "#7fb2e8",
      "#74cfd1",
      "#d093d0",
    ];

    for (const hex of hexSamples) {
      const lch = fromCss(hex);
      expect(lchToRgbHex(lch)).toBe(hex);
    }
  });

  it("round-trips in-gamut LCH colors through Display-P3 and OKLCH", () => {
    const samples: readonly LchColor[] = [
      [50, 40, 30],
      [72, 55, 145],
      [60, 48, 255],
      [85, 65, 92],
      [20, 15, 320, 0.75],
    ];

    for (const sample of samples) {
      // Display-P3 round-trip
      const p3Css = lchToDisplayP3(sample);
      const fromP3 = fromCss(p3Css);
      expect(fromP3[0]).toBeCloseTo(sample[0], 1);
      expect(fromP3[1]).toBeCloseTo(sample[1], 1);
      expect(deltaE2000(sample, fromP3)).toBeLessThan(0.15);
      if (sample[3] !== undefined) {
        expect(fromP3[3]).toBeCloseTo(sample[3], 3);
      }

      // OKLCH round-trip
      const oklch = lchToOklch(sample);
      const back = oklchToLch(oklch);
      expect(deltaE2000(sample, back)).toBeLessThan(1e-4);
      expect(back[3]).toBe(sample[3]);
    }
  });

  it("parses all supported CSS color syntaxes and rejects invalid inputs", () => {
    expect(lchToRgbHex(fromCss("#fff"))).toBe("#ffffff");
    expect(lchToRgbHex(fromCss("#000"))).toBe("#000000");
    expect(lchToRgbHex(fromCss("#f0a8"))).toBe("#ff00aa88");
    expect(lchToRgbHex(fromCss("#191919e6"))).toBe("#191919e6");
    expect(lchToRgbHex(fromCss("rgb(237, 237, 237)"))).toBe("#ededed");
    expect(fromCss("rgba(237, 237, 237, 0.28)")[3]).toBeCloseTo(0.28, 4);
    expect(fromCss("rgb(237 237 237 / 50%)")[3]).toBeCloseTo(0.5, 4);

    const parsedLch = fromCss("lch(62.5% 42 180deg / 0.8)");
    expect(parsedLch[0]).toBeCloseTo(62.5, 3);
    expect(parsedLch[1]).toBeCloseTo(42, 3);
    expect(parsedLch[2]).toBeCloseTo(180, 3);
    expect(parsedLch[3]).toBeCloseTo(0.8, 3);

    const viaToCssLch = fromCss(toCss("LCH", [48.25, 31.5, 240, 0.65]));
    expect(viaToCssLch[0]).toBeCloseTo(48.25, 2);
    expect(viaToCssLch[1]).toBeCloseTo(31.5, 2);
    expect(viaToCssLch[2]).toBeCloseTo(240, 2);
    expect(viaToCssLch[3]).toBeCloseTo(0.65, 3);

    const viaToCssRgb = toCss("RGB", [94, 0, 0, 0.28]);
    expect(viaToCssRgb).toMatch(/^rgba\(\d+, \d+, \d+, 0\.28\)$/);
    expect(fromCss(viaToCssRgb)[3]).toBeCloseTo(0.28, 3);

    expect(() => fromCss("")).toThrow();
    expect(() => fromCss("#12345")).toThrow();
    expect(() => fromCss("hsl(120, 100%, 50%)")).toThrow();
  });

  describe("detectColorFormat()", () => {
    const originalCss = (globalThis as { CSS?: unknown }).CSS;

    afterEach(() => {
      if (originalCss === undefined) {
        delete (globalThis as { CSS?: unknown }).CSS;
      } else {
        (globalThis as { CSS?: unknown }).CSS = originalCss;
      }
    });

    it("falls back safely to RGB in SSR/Node and probes LCH > P3 > RGB when CSS.supports exists", () => {
      delete (globalThis as { CSS?: unknown }).CSS;
      expect(detectColorFormat()).toBe("RGB");

      (globalThis as { CSS?: unknown }).CSS = {
        supports: (_prop: string, val: string) => val.startsWith("lch("),
      };
      expect(detectColorFormat()).toBe("LCH");

      (globalThis as { CSS?: unknown }).CSS = {
        supports: (_prop: string, val: string) =>
          val.startsWith("color(display-p3"),
      };
      expect(detectColorFormat()).toBe("P3");

      (globalThis as { CSS?: unknown }).CSS = {
        supports: () => false,
      };
      expect(detectColorFormat()).toBe("RGB");
    });
  });
});

describe("colorEngine: adjust, adjustTo, mix, composite, getTextColor", () => {
  it("clamps channels on adjust() and adjustTo() for both object and tuple inputs", () => {
    const base: LchColor = [90, 120, 350, 0.8];
    expect(adjust(base, { l: 25, c: 30, h: 25, a: 0.5 })).toEqual([
      100, 132, 15, 1,
    ]);
    expect(adjust(base, [-120, -200, -370, -2])).toEqual([0, 0, 340, 0]);
    expect(adjustTo(base, { l: 55, c: -5, h: -30, a: 0.4 })).toEqual([
      55, 0, 330, 0.4,
    ]);
    expect(adjustTo([50, 20, 100], [60, undefined, 200])).toEqual([
      60, 20, 200,
    ]);
  });

  it("interpolates cleanly in linear XYZ space + linear alpha", () => {
    const a: LchColor = [10, 0, 0, 0.2];
    const b: LchColor = [90, 0, 0, 0.8];
    expect(deltaE2000(mix(a, b, 0), a)).toBeLessThan(1e-4);
    expect(deltaE2000(mix(a, b, 1), b)).toBeLessThan(1e-4);

    const mid = mix(a, b, 0.5);
    expect(mid[3]).toBeCloseTo(0.5, 4);
    // Linear XYZ midpoint of L=10 and L=90 is brighter than L=50 because L* is cubic-root of Y
    expect(mid[0]).toBeGreaterThan(60);
    expect(mid[0]).toBeLessThan(80);
  });

  it("composites translucent sRGB foregrounds over backgrounds accurately", () => {
    const whiteHalf: LchColor = [100, 0, 0, 0.5];
    const black: LchColor = [0, 0, 0];
    const baked = composite(whiteHalf, black);
    const [r, g, b] = lchToSrgb(baked);
    expect(r).toBeCloseTo(0.5, 2);
    expect(g).toBeCloseTo(0.5, 2);
    expect(b).toBeCloseTo(0.5, 2);
    expect(baked[3]).toBeUndefined();
  });

  it("applies exact chroma-compensated polarity flip in getTextColor()", () => {
    expect(getTextColor([70, 0, 120])).toEqual([0, 0, 120]);
    expect(getTextColor([65, 0, 120])).toEqual([100, 0, 120]);
    // 70 - 100 * 0.075 = 62.5 <= 65 -> flips to 100, halves chroma
    expect(getTextColor([70, 100, 90])).toEqual([100, 50, 90]);
    // 80 - 100 * 0.075 = 72.5 > 65 -> flips to 0, halves chroma
    expect(getTextColor([80, 100, 90])).toEqual([0, 50, 90]);
  });
});

describe("colorEngine: APCA, WCAG, CIEDE2000 & CVD math", () => {
  it("computes APCA-W3 luminance contrast matching reference polarity curves", () => {
    const black: LchColor = [0, 0, 0];
    const white: LchColor = [100, 0, 0];

    // APCA-W3 0.0.98G-4g canonical extremes: +106.04 BoW, -107.88 WoB
    expect(apcaContrastSigned(black, white)).toBeCloseTo(106.04, 1);
    expect(apcaContrastSigned(white, black)).toBeCloseTo(-107.88, 1);
    expect(apcaContrast(black, white)).toBeCloseTo(106.04, 1);
    expect(apcaContrast(white, black)).toBeCloseTo(107.88, 1);
    expect(apcaContrast(white, white)).toBe(0);
    // Light-on-dark and dark-on-light use asymmetric exponents (0.65/0.62 vs 0.56/0.57)
    expect(apcaContrast(white, black)).toBeGreaterThan(
      apcaContrast(black, white),
    );
  });

  it("solves APCA backgrounds > 38 across hues and both ink polarities", () => {
    const lightInk: LchColor = [94, 0, 0];
    const darkInk: LchColor = [10, 0, 0];

    for (const hue of [30, 85, 135, 198, 250, 326]) {
      const darkBg = solveApcaBackground(hue, lightInk, 38);
      expect(apcaContrast(lightInk, darkBg)).toBeGreaterThan(38);

      const lightBg = solveApcaBackground(hue, darkInk, 38);
      expect(apcaContrast(darkInk, lightBg)).toBeGreaterThan(38);

      // Higher threshold forcing lower lightness / chroma stepping
      const strictBg = solveApcaBackground(hue, lightInk, 75);
      expect(apcaContrast(lightInk, strictBg)).toBeGreaterThan(75);
    }
  });

  it("computes WCAG 2.1 contrast, clamps chroma in-gamut, and solves WCAG backgrounds", () => {
    const black: LchColor = [0, 0, 0];
    const white: LchColor = [100, 0, 0];
    expect(wcagContrast(black, white)).toBeCloseTo(21, 2);
    expect(wcagContrast(white, black)).toBeCloseTo(21, 2);
    expect(wcagContrast(white, white)).toBe(1);

    const outOfGamut: LchColor = [70, 130, 150];
    const clamped = clampChroma(outOfGamut, "RGB");
    expect(clamped[0]).toBe(70);
    expect(clamped[2]).toBe(150);
    expect(clamped[1]).toBeLessThan(130);
    expect(clamped[1]).toBeGreaterThan(0);

    const lowContrastBg: LchColor = [62, 35, 210];
    const solved = solveWcagBackground(lowContrastBg, white, 4.5);
    expect(wcagContrast(white, solved)).toBeGreaterThanOrEqual(4.5);
  });

  it("matches Sharma, Wu & Dalal (2005) CIEDE2000 reference pairs", () => {
    // Reference pairs from Sharma et al. (2005) Table 1
    const pair1a = labToLch([50.0, 2.6772, -79.7751]);
    const pair1b = labToLch([50.0, 0.0, -82.7485]);
    expect(deltaE2000(pair1a, pair1b)).toBeCloseTo(2.0425, 3);

    const pair2a = labToLch([50.0, 3.1571, -77.2803]);
    const pair2b = labToLch([50.0, 0.0, -82.7485]);
    expect(deltaE2000(pair2a, pair2b)).toBeCloseTo(2.8615, 3);

    const pair3a = labToLch([50.0, 2.8361, -74.02]);
    const pair3b = labToLch([50.0, 0.0, -82.7485]);
    expect(deltaE2000(pair3a, pair3b)).toBeCloseTo(3.4412, 3);

    expect(deltaE2000(pair1a, pair1a)).toBe(0);
    expect(deltaE2000(pair1a, pair1b)).toBeCloseTo(
      deltaE2000(pair1b, pair1a),
      10,
    );
    expect(lchToLab(pair1a)[0]).toBeCloseTo(50, 5);
  });

  it("preserves neutral grays and collapses red/green under CVD simulation", () => {
    const neutral = srgbToLch([0.5, 0.5, 0.5]);
    for (const type of ALL_CVD_TYPES) {
      const sim = simulateColorVisionDeficiency(neutral, type);
      expect(sim[1]).toBeLessThan(0.5);
      expect(deltaE2000(neutral, sim)).toBeLessThan(0.5);
    }

    const red = fromCss("#d9483b");
    const green = fromCss("#4aa853");
    const blue = fromCss("#3b82d9");
    const yellow = fromCss("#e6c15c");

    const normalRg = deltaE2000(red, green);
    const deutRg = deltaE2000(
      simulateColorVisionDeficiency(red, "deuteranopia"),
      simulateColorVisionDeficiency(green, "deuteranopia"),
    );
    const deutBy = deltaE2000(
      simulateColorVisionDeficiency(blue, "deuteranopia"),
      simulateColorVisionDeficiency(yellow, "deuteranopia"),
    );

    expect(deutRg).toBeLessThan(normalRg * 0.5);
    expect(deutBy).toBeGreaterThan(30);
  });
});

describe("generateTheme: presets, contrast curves, sub-themes & accessibility", () => {
  it("preserves pure neutral obsidian character on Coder Noir Dark", () => {
    const dark = generateTheme(CODER_NOIR_DARK_SEED);
    expect(dark.isDark).toBe(true);
    expect(dark.lch.shell[1]).toBe(0);
    expect(dark.lch.bg[1]).toBe(0);
    expect(dark.lch.card[1]).toBe(0);
    expect(dark.lch.raised[1]).toBe(0);
    expect(dark.lch.input[1]).toBe(0);
    expect(dark.lch.ink[1]).toBe(0);
    expect(dark.lch.shell[0]).toBeLessThan(dark.lch.bg[0]);
    expect(dark.lch.bg[0]).toBeLessThan(dark.lch.card[0]);
    expect(dark.lch.card[0]).toBeLessThan(dark.lch.raised[0]);
    expect(dark.lch.raised[0]).toBeLessThan(dark.lch.input[0]);
  });

  it("satisfies APCA > 38 on all semantic status backgrounds across all 4 presets", () => {
    for (const [name, seed] of ALL_PRESETS) {
      const theme = generateTheme(seed);
      const statusPairs: readonly (readonly [string, LchColor, LchColor])[] = [
        ["successBg", theme.lch.success, theme.lch.successBg],
        ["dangerBg", theme.lch.danger, theme.lch.dangerBg],
        ["warningBg", theme.lch.warning, theme.lch.warningBg],
        ["infoBg", theme.lch.info, theme.lch.infoBg],
      ];

      for (const [slot, statusInk, statusBg] of statusPairs) {
        expect(
          apcaContrast(theme.lch.ink, statusBg),
          `${name}: primary ink on ${slot}`,
        ).toBeGreaterThan(38);
        expect(
          apcaContrast(statusInk, statusBg),
          `${name}: ${slot} ink on ${slot}`,
        ).toBeGreaterThan(38);
      }
    }
  });

  it("satisfies WCAG >= 4.5:1 on primary/secondary text, status inks, and find-matches across all 4 presets", () => {
    for (const [name, seed] of ALL_PRESETS) {
      const theme = generateTheme(seed);

      // Primary ink against all primary surfaces
      for (const surface of [
        theme.lch.bg,
        theme.lch.card,
        theme.lch.raised,
        theme.lch.input,
        theme.lch.popover,
      ]) {
        expect(
          wcagContrast(theme.lch.ink, surface),
          `${name}: primary ink`,
        ).toBeGreaterThanOrEqual(4.5);
      }

      expect(
        wcagContrast(theme.lch.inkSecondary, theme.lch.bg),
        `${name}: inkSecondary`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        wcagContrast(theme.lch.onAccent, theme.lch.accent),
        `${name}: onAccent`,
      ).toBeGreaterThanOrEqual(4.5);

      for (const statusInk of [
        theme.lch.success,
        theme.lch.danger,
        theme.lch.warning,
        theme.lch.blue,
        theme.lch.cyan,
        theme.lch.magenta,
      ]) {
        expect(
          wcagContrast(statusInk, theme.lch.bg),
          `${name}: status ink`,
        ).toBeGreaterThanOrEqual(4.5);
      }

      // Find-match dual-guard: WCAG >= 4.5 AND deltaE2000 >= 10
      expect(
        wcagContrast(theme.diff.lch.findMatchInk, theme.diff.lch.findMatchBg),
        `${name}: findMatch WCAG`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        deltaE2000(theme.diff.lch.findMatchBg, theme.lch.bg),
        `${name}: findMatch deltaE vs bg`,
      ).toBeGreaterThanOrEqual(10);

      expect(
        wcagContrast(
          theme.diff.lch.findMatchActiveInk,
          theme.diff.lch.findMatchActiveBg,
        ),
        `${name}: findMatchActive WCAG`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        deltaE2000(theme.diff.lch.findMatchActiveBg, theme.lch.bg),
        `${name}: findMatchActive deltaE vs bg`,
      ).toBeGreaterThanOrEqual(10);
      expect(
        deltaE2000(
          theme.diff.lch.findMatchActiveBg,
          theme.diff.lch.findMatchBg,
        ),
        `${name}: findMatchActive deltaE vs passive`,
      ).toBeGreaterThanOrEqual(10);
    }
  });

  it("enforces non-linear contrast curves: HC f border sharpness > 3x Default, s saturation, 1.09x light alpha, Retina *Thin boost", () => {
    const dark = generateTheme(CODER_NOIR_DARK_SEED);
    const darkHc = generateTheme(CODER_NOIR_DARK_HC_SEED);
    const light = generateTheme(CODER_NOIR_LIGHT_SEED);
    const lightHc = generateTheme(CODER_NOIR_LIGHT_HC_SEED);

    // High-Contrast f border sharpness > 3x Default
    expect(darkHc.scales.f / dark.scales.f).toBeGreaterThan(3);
    expect(lightHc.scales.f / light.scales.f).toBeGreaterThan(3);

    // Surface step s saturates gently past contrast=30 (does not triple)
    expect(darkHc.scales.s / dark.scales.s).toBeLessThan(2);
    expect(lightHc.scales.s / light.scales.s).toBeLessThan(1.6);

    // Shadow alpha boost scales up in HC
    expect(darkHc.elevation.shadowAlphaBoost).toBeGreaterThan(
      dark.elevation.shadowAlphaBoost,
    );
    expect(lightHc.elevation.shadowAlphaBoost).toBeGreaterThan(
      light.elevation.shadowAlphaBoost,
    );

    // Empirical 1.09x light-mode alpha-border multiplier at matched contrast=30
    const dark30 = generateTheme({ ...CODER_NOIR_DARK_SEED, contrast: 30 });
    expect(light.scales.lightAlphaBorderMultiplier).toBeCloseTo(1.09, 5);
    expect(
      (light.lch.cardEdge[3] ?? 0) / (dark30.lch.cardEdge[3] ?? 1),
    ).toBeCloseTo(1.09, 3);

    // Retina *Thin dark-mode lightness boost (+50%..+100% of delta from bg)
    const subtleDelta = dark.lch.borderSubtle[0] - dark.lch.bg[0];
    const subtleThinDelta =
      dark.borders.lch.borderSubtleThin[0] - dark.lch.bg[0];
    expect(subtleThinDelta / subtleDelta).toBeCloseTo(2.0, 2);

    const borderDelta = dark.lch.border[0] - dark.lch.bg[0];
    const borderThinDelta = dark.borders.lch.borderThin[0] - dark.lch.bg[0];
    expect(borderThinDelta / borderDelta).toBeCloseTo(1.75, 2);

    const strongDelta = dark.lch.borderStrong[0] - dark.lch.bg[0];
    const strongThinDelta =
      dark.borders.lch.borderStrongThin[0] - dark.lch.bg[0];
    expect(strongThinDelta / strongDelta).toBeCloseTo(1.5, 2);
  });

  it("maintains strict memoized round-trip identity elevatedTheme(subTheme(T)) === T and subTheme(elevatedTheme(T)) === T", () => {
    for (const [name, seed] of ALL_PRESETS) {
      const theme = generateTheme(seed);
      expect(generateTheme(seed), `${name}: memoized`).toBe(theme);

      const sub = theme.subTheme();
      const elevated = theme.elevatedTheme();
      expect(sub).not.toBe(theme);
      expect(elevated).not.toBe(theme);

      expect(sub.elevatedTheme(), `${name}: elevated(sub(T)) === T`).toBe(
        theme,
      );
      expect(elevated.subTheme(), `${name}: sub(elevated(T)) === T`).toBe(
        theme,
      );

      // Verify all other scoped sub-themes produce valid distinct themes
      expect(theme.sidebarTheme().lch.bg[0]).toBeLessThan(theme.lch.bg[0]);
      expect(theme.menuTheme().lch.bg[0]).toBeGreaterThan(theme.lch.bg[0]);
      expect(theme.selectedTheme()).not.toBe(theme);
      expect(theme.focusTheme().seed.contrast).toBeGreaterThan(
        theme.seed.contrast,
      );
    }

    // Custom sidebarInput override is honored
    const customSidebarSeed: ThemeSeed = {
      ...CODER_NOIR_DARK_SEED,
      sidebarInput: {
        base: [8, 2, 240],
        accent: [94, 0, 0],
        contrast: 35,
      },
    };
    const withSidebar = generateTheme(customSidebarSeed);
    expect(withSidebar.sidebarTheme().seed.base).toEqual([8, 2, 240]);
    expect(withSidebar.sidebarTheme().seed.contrast).toBe(35);
  });

  it("guarantees CVD distinguishability on colorblind Blue/Yellow diff colors across all 4 presets", () => {
    for (const [name, seed] of ALL_PRESETS) {
      const theme = generateTheme(seed);
      const {
        colorblindAddInk,
        colorblindDelInk,
        colorblindAddBg,
        colorblindDelBg,
      } = theme.diff.lch;

      for (const cvd of ALL_CVD_TYPES) {
        const simAddInk = simulateColorVisionDeficiency(colorblindAddInk, cvd);
        const simDelInk = simulateColorVisionDeficiency(colorblindDelInk, cvd);
        const simAddBg = simulateColorVisionDeficiency(colorblindAddBg, cvd);
        const simDelBg = simulateColorVisionDeficiency(colorblindDelBg, cvd);

        expect(
          deltaE2000(simAddInk, simDelInk),
          `${name} (${cvd}): colorblind diff ink separation`,
        ).toBeGreaterThan(12);
        expect(
          deltaE2000(simAddBg, simDelBg),
          `${name} (${cvd}): colorblind diff bg separation`,
        ).toBeGreaterThan(6);
      }
    }
  });

  it("projects 100% key-parity overrides for noirColors, noirElevation, and noirBorder across RGB, P3, and LCH formats", () => {
    const tokensSrc = fs.readFileSync(
      path.join(path.dirname(fileURLToPath(import.meta.url)), "tokens.stylex.ts"),
      "utf8",
    );
    const extractDefineVarsKeys = (varName: string): string[] => {
      const blockRe = new RegExp(
        `export const ${varName} = stylex\\.defineVars\\(\\{([\\s\\S]*?)\\n\\}\\);`,
      );
      const match = blockRe.exec(tokensSrc);
      expect(match, `Missing ${varName} block in tokens.stylex.ts`).not.toBeNull();
      return [...match![1]!.matchAll(/^  ([a-zA-Z0-9_]+):/gm)]
        .map((m) => m[1]!)
        .sort();
    };

    const expectedColorKeys = extractDefineVarsKeys("noirColors");
    const expectedElevationKeys = extractDefineVarsKeys("noirElevation");
    const expectedBorderKeys = extractDefineVarsKeys("noirBorder");
    const expectedDiffKeys = extractDefineVarsKeys("noirDiff");
    expect(expectedColorKeys.length).toBeGreaterThanOrEqual(59);
    expect(expectedElevationKeys).toHaveLength(6);
    expect(expectedBorderKeys).toHaveLength(9);
    expect(expectedDiffKeys).toHaveLength(18);

    const dark = generateTheme(CODER_NOIR_DARK_SEED);

    const rgbOverrides = toNoirColorOverrides(dark, "RGB");
    // Compile-time verification that overrides match stylex.createTheme(noirColors, ...)
    const _stylexColorsCompat: Parameters<
      typeof stylex.createTheme<typeof noirColors>
    >[1] = rgbOverrides;
    expect(_stylexColorsCompat).toBe(rgbOverrides);
    expect(Object.keys(rgbOverrides).sort()).toEqual(expectedColorKeys);
    expect(rgbOverrides.bg).toMatch(/^#[0-9a-f]{6}$/);
    expect(rgbOverrides.cardEdge).toMatch(/^rgba\(/);
    expect(rgbOverrides.backdrop).toMatch(/^rgba\(/);
    expect(rgbOverrides.blueBg).toMatch(/^#[0-9a-f]{6}$/);

    const p3Overrides = toNoirColorOverrides(dark, "P3");
    expect(Object.keys(p3Overrides).sort()).toEqual(expectedColorKeys);
    expect(p3Overrides.bg).toMatch(/^color\(display-p3 /);

    const lchOverrides = toNoirColorOverrides(dark, "LCH");
    expect(Object.keys(lchOverrides).sort()).toEqual(expectedColorKeys);
    expect(lchOverrides.bg).toMatch(/^lch\(/);

    // Elevation overrides (6 keys + Retina shadowBorder)
    const elevationOverrides = toNoirElevationOverrides(dark, "RGB");
    const _stylexElevationCompat: Parameters<
      typeof stylex.createTheme<typeof noirElevation>
    >[1] = elevationOverrides;
    expect(_stylexElevationCompat).toBe(elevationOverrides);
    expect(Object.keys(elevationOverrides).sort()).toEqual(expectedElevationKeys);
    expect(elevationOverrides.shadowBorder.default).toMatch(/^0 0 0 1px #/);
    expect(elevationOverrides.shadowBorder[RETINA_MEDIA]).toMatch(/^0 0 0 0\.5px #/);

    // Border overrides (9 keys + Retina hairline media query)
    const borderOverrides = toNoirBorderOverrides(dark, "RGB");
    const _stylexBorderCompat: Parameters<
      typeof stylex.createTheme<typeof noirBorder>
    >[1] = borderOverrides;
    expect(_stylexBorderCompat).toBe(borderOverrides);
    expect(Object.keys(borderOverrides).sort()).toEqual(expectedBorderKeys);
    expect(borderOverrides.thinPixel.default).toBe("1px");
    expect(borderOverrides.thinPixel[RETINA_MEDIA]).toBe("0.5px");
    expect(borderOverrides.borderThin[RETINA_MEDIA]).toMatch(/^#[0-9a-f]{6}$/);

    // Diff overrides (18 keys for both standard and colorblind Blue/Yellow modes)
    const diffOverrides = toNoirDiffOverrides(dark, "RGB");
    const _stylexDiffCompat: Parameters<
      typeof stylex.createTheme<typeof noirDiff>
    >[1] = diffOverrides;
    expect(_stylexDiffCompat).toBe(diffOverrides);
    expect(Object.keys(diffOverrides).sort()).toEqual(expectedDiffKeys);
    expect(diffOverrides.addedBg).toMatch(/^#[0-9a-f]{6}$/);
    expect(diffOverrides.addedInlineBg).toMatch(/^#[0-9a-f]{6}$/);
    expect(diffOverrides.removedBg).toMatch(/^#[0-9a-f]{6}$/);
    expect(diffOverrides.removedInlineBg).toMatch(/^#[0-9a-f]{6}$/);
    expect(diffOverrides.hatchPattern).toContain("repeating-linear-gradient(-45deg");
    expect(diffOverrides.inlinePaddingBlock).toBe("2px");

    const colorblindOverrides = toNoirColorblindDiffOverrides(dark, "RGB");
    const _stylexCbDiffCompat: Parameters<
      typeof stylex.createTheme<typeof noirDiff>
    >[1] = colorblindOverrides;
    expect(_stylexCbDiffCompat).toBe(colorblindOverrides);
    expect(Object.keys(colorblindOverrides).sort()).toEqual(expectedDiffKeys);
    expect(colorblindOverrides.addedGutterFg).not.toBe(diffOverrides.addedGutterFg);
    expect(colorblindOverrides.removedGutterFg).not.toBe(diffOverrides.removedGutterFg);
    expect(colorblindOverrides.hatchPattern).toContain("repeating-linear-gradient(-45deg");

    // APCA > 38 and WCAG >= 4.5 on all diff gutter pairs across all 4 presets
    for (const [name, seed] of ALL_PRESETS) {
      const t = generateTheme(seed);
      expect(
        apcaContrast(t.diff.lch.addedGutterFg, t.diff.lch.addedGutterBg),
        `${name}: addedGutter APCA`,
      ).toBeGreaterThan(38);
      expect(
        wcagContrast(t.diff.lch.addedGutterFg, t.diff.lch.addedGutterBg),
        `${name}: addedGutter WCAG`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        apcaContrast(t.diff.lch.removedGutterFg, t.diff.lch.removedGutterBg),
        `${name}: removedGutter APCA`,
      ).toBeGreaterThan(38);
      expect(
        wcagContrast(t.diff.lch.removedGutterFg, t.diff.lch.removedGutterBg),
        `${name}: removedGutter WCAG`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        apcaContrast(t.diff.lch.colorblindAddedGutterFg, t.diff.lch.colorblindAddBg),
        `${name}: colorblind addedGutter APCA`,
      ).toBeGreaterThan(38);
      expect(
        apcaContrast(t.diff.lch.colorblindRemovedGutterFg, t.diff.lch.colorblindDelBg),
        `${name}: colorblind removedGutter APCA`,
      ).toBeGreaterThan(38);
    }

    // resolveThemeScope matches direct sub-theme methods
    expect(resolveThemeScope(dark, "elevated")).toBe(dark.elevatedTheme());
    expect(resolveThemeScope(dark, "sub")).toBe(dark.subTheme());
    expect(resolveThemeScope(dark, "sidebar")).toBe(dark.sidebarTheme());
    expect(resolveThemeScope(dark, "menu")).toBe(dark.menuTheme());
    expect(resolveThemeScope(dark, "selected")).toBe(dark.selectedTheme());
    expect(resolveThemeScope(dark, "focus")).toBe(dark.focusTheme());
  });
});
