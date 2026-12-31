import fs from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@stylexjs/stylex", () => ({
  create: <T extends Record<string, unknown>>(styles: T) => styles,
  defineVars: <T extends Record<string, unknown>>(vars: T) =>
    Object.fromEntries(
      Object.keys(vars).map((key) => [key, `var(--sx-${key})`]),
    ) as T,
  defineConsts: <T extends Record<string, unknown>>(consts: T) => consts,
  createTheme: <T extends Record<string, unknown>>(
    _vars: unknown,
    overrides: T,
  ) => overrides,
  props: (...styles: unknown[]) => ({
    className: styles.flat().some(Boolean) ? "stylex-themed" : undefined,
  }),
}));

import {
  CODER_NOIR_DARK_HC_SEED,
  CODER_NOIR_DARK_SEED,
  CODER_NOIR_LIGHT_HC_SEED,
  CODER_NOIR_LIGHT_SEED,
  NOIR_THEME_SEEDS,
  generateTheme,
  resolveThemeScope,
  toNoirBorderOverrides,
  toNoirColorOverrides,
  toNoirColorblindDiffOverrides,
  toNoirDiffOverrides,
  toNoirElevationOverrides,
  type NoirThemePresetId,
  type NoirThemeScope,
} from "@openagentsinc/design-tokens";
import {
  DEFAULT_NOIR_THEMES_PATH,
  renderNoirThemesModule,
} from "../../scripts/generateNoirThemes.ts";
import {
  NOIR_COLORBLIND_DIFF_THEMES,
  NOIR_PRESET_THEMES,
  NOIR_SCOPED_SUB_THEMES,
  applyGeneratedThemeToStyle,
  extractStylexVarName,
  getNoirColorblindDiffTheme,
  getNoirPresetTheme,
  getNoirScopedSubTheme,
  noirColorblindDiffTheme,
  noirDarkTheme,
  noirElevatedTheme,
  noirFocusTheme,
  noirHighContrastColorblindDiffTheme,
  noirHighContrastTheme,
  noirLightColorblindDiffTheme,
  noirLightElevatedTheme,
  noirLightFocusTheme,
  noirLightHighContrastColorblindDiffTheme,
  noirLightHighContrastTheme,
  noirLightMenuTheme,
  noirLightSelectedTheme,
  noirLightSidebarTheme,
  noirLightSubTheme,
  noirLightTheme,
  noirMenuTheme,
  noirSelectedTheme,
  noirSidebarTheme,
  noirSubTheme,
} from "./noirThemes.ts";
import { ThemeScope, useThemeScope } from "./ThemeScope.tsx";

const ALL_PRESETS: readonly NoirThemePresetId[] = [
  "dark",
  "dark-hc",
  "light",
  "light-hc",
];

const ALL_SCOPES: readonly NoirThemeScope[] = [
  "elevated",
  "sub",
  "sidebar",
  "menu",
  "selected",
  "focus",
];

describe("noirThemes: deterministic LCH StyleX theme generation", () => {
  it("matches renderNoirThemesModule() byte-for-byte with zero drift", () => {
    const actual = fs.readFileSync(DEFAULT_NOIR_THEMES_PATH, "utf8");
    const expected = renderNoirThemesModule();
    expect(actual).toBe(expected);
  });

  it("matches generateTheme() color, elevation, and border overrides for all 4 presets and 24 sub-themes", () => {
    expect(getNoirPresetTheme("dark")).toBe(noirDarkTheme);
    expect(getNoirPresetTheme("dark-hc")).toBe(noirHighContrastTheme);
    expect(getNoirPresetTheme("light")).toBe(noirLightTheme);
    expect(getNoirPresetTheme("light-hc")).toBe(noirLightHighContrastTheme);

    expect(getNoirColorblindDiffTheme("dark")).toBe(noirColorblindDiffTheme);
    expect(getNoirColorblindDiffTheme("dark-hc")).toBe(noirHighContrastColorblindDiffTheme);
    expect(getNoirColorblindDiffTheme("light")).toBe(noirLightColorblindDiffTheme);
    expect(getNoirColorblindDiffTheme("light-hc")).toBe(noirLightHighContrastColorblindDiffTheme);

    expect(getNoirScopedSubTheme("dark", "elevated")).toBe(noirElevatedTheme);
    expect(getNoirScopedSubTheme("dark", "sub")).toBe(noirSubTheme);
    expect(getNoirScopedSubTheme("dark", "sidebar")).toBe(noirSidebarTheme);
    expect(getNoirScopedSubTheme("dark", "menu")).toBe(noirMenuTheme);
    expect(getNoirScopedSubTheme("dark", "selected")).toBe(noirSelectedTheme);
    expect(getNoirScopedSubTheme("dark", "focus")).toBe(noirFocusTheme);

    expect(getNoirScopedSubTheme("light", "elevated")).toBe(noirLightElevatedTheme);
    expect(getNoirScopedSubTheme("light", "sub")).toBe(noirLightSubTheme);
    expect(getNoirScopedSubTheme("light", "sidebar")).toBe(noirLightSidebarTheme);
    expect(getNoirScopedSubTheme("light", "menu")).toBe(noirLightMenuTheme);
    expect(getNoirScopedSubTheme("light", "selected")).toBe(noirLightSelectedTheme);
    expect(getNoirScopedSubTheme("light", "focus")).toBe(noirLightFocusTheme);

    for (const preset of ALL_PRESETS) {
      const rootTheme = generateTheme(NOIR_THEME_SEEDS[preset], "RGB");
      const [colors, elevation, border, diff] = NOIR_PRESET_THEMES[preset];
      expect(colors).toEqual(toNoirColorOverrides(rootTheme, "RGB"));
      expect(elevation).toEqual(toNoirElevationOverrides(rootTheme, "RGB"));
      expect(border).toEqual(toNoirBorderOverrides(rootTheme, "RGB"));
      expect(diff).toEqual(toNoirDiffOverrides(rootTheme, "RGB"));
      expect(NOIR_COLORBLIND_DIFF_THEMES[preset]).toEqual(
        toNoirColorblindDiffOverrides(rootTheme, "RGB"),
      );

      for (const scope of ALL_SCOPES) {
        const scoped = resolveThemeScope(rootTheme, scope);
        const [subColors, subElevation, subBorder, subDiff] =
          NOIR_SCOPED_SUB_THEMES[preset][scope];
        expect(subColors).toEqual(toNoirColorOverrides(scoped, "RGB"));
        expect(subElevation).toEqual(toNoirElevationOverrides(scoped, "RGB"));
        expect(subBorder).toEqual(toNoirBorderOverrides(scoped, "RGB"));
        expect(subDiff).toEqual(toNoirDiffOverrides(scoped, "RGB"));
      }
    }
  });

  it("extracts StyleX CSS variable names and builds dynamic style maps for RGB, P3, and LCH formats", () => {
    expect(extractStylexVarName("var(--x1a2b3c)")).toBe("--x1a2b3c");
    expect(extractStylexVarName("var(--x1a2b3c, #000)")).toBe("--x1a2b3c");
    expect(extractStylexVarName("#0a0a0a")).toBeNull();
    expect(extractStylexVarName(null)).toBeNull();

    const dark = generateTheme(CODER_NOIR_DARK_SEED, "RGB");
    const rgbVars = applyGeneratedThemeToStyle(dark, "RGB", { retina: false });
    expect(rgbVars["--sx-bg"]).toBe(toNoirColorOverrides(dark, "RGB").bg);
    expect(rgbVars["--sx-thinPixel"]).toBe("1px");
    expect(rgbVars["--sx-addedBg"]).toBe(toNoirDiffOverrides(dark, "RGB").addedBg);
    expect(Object.keys(rgbVars).length).toBe(59 + 6 + 9 + 18);

    const cbVars = applyGeneratedThemeToStyle(dark, "RGB", {
      retina: false,
      colorblindDiff: true,
    });
    expect(cbVars["--sx-addedGutterFg"]).toBe(
      toNoirColorblindDiffOverrides(dark, "RGB").addedGutterFg,
    );

    const retinaVars = applyGeneratedThemeToStyle(dark, "RGB", { retina: true });
    expect(retinaVars["--sx-thinPixel"]).toBe("0.5px");
    expect(retinaVars["--sx-borderThin"]).toBe(
      toNoirBorderOverrides(dark, "RGB").borderThin[
        "@media (min-device-pixel-ratio: 2), (min-resolution: 192dpi)"
      ],
    );

    const p3Vars = applyGeneratedThemeToStyle(dark, "P3", { retina: false });
    expect(p3Vars["--sx-bg"]).toMatch(/^color\(display-p3 /);

    const lchVars = applyGeneratedThemeToStyle(dark, "LCH", { retina: false });
    expect(lchVars["--sx-bg"]).toMatch(/^lch\(/);
  });
});

describe("<ThemeScope> & useThemeScope", () => {
  const originalCss = (globalThis as { CSS?: unknown }).CSS;

  afterEach(() => {
    if (originalCss === undefined) {
      delete (globalThis as { CSS?: unknown }).CSS;
    } else {
      (globalThis as { CSS?: unknown }).CSS = originalCss;
    }
  });

  it("propagates preset, recursive sub-theme context, and round-trip identity elevated(sub(T)) === T", () => {
    const observed: Array<{
      readonly label: string;
      readonly preset: NoirThemePresetId;
      readonly baseL: number;
      readonly isDark: boolean;
    }> = [];

    function Probe({ label }: { readonly label: string }) {
      const ctx = useThemeScope();
      observed.push({
        label,
        preset: ctx.preset,
        baseL: ctx.theme.seed.base[0],
        isDark: ctx.theme.isDark,
      });
      return createElement("span", { "data-probe": label }, label);
    }

    const html = renderToStaticMarkup(
      createElement(
        ThemeScope,
        { preset: "light", testId: "root-light" },
        createElement(Probe, { label: "root" }),
        createElement(
          ThemeScope,
          { scope: "sub", testId: "sub" },
          createElement(Probe, { label: "sub" }),
          createElement(
            ThemeScope,
            { scope: "elevated", testId: "roundtrip" },
            createElement(Probe, { label: "roundtrip" }),
          ),
        ),
      ),
    );

    expect(html).toContain('data-theme-preset="light"');
    expect(html).toContain('data-theme-polarity="light"');
    expect(html).toContain('data-theme-scope="sub"');
    expect(html).toContain('data-theme-scope="elevated"');
    // Static RGB preset + roundtrip should not emit inline style vars
    expect(html).not.toContain("--sx-bg:");

    expect(observed[0]).toEqual({
      label: "root",
      preset: "light",
      baseL: CODER_NOIR_LIGHT_SEED.base[0],
      isDark: false,
    });
    expect(observed[1]!.baseL).toBeLessThan(observed[0]!.baseL);
    expect(observed[2]!.baseL).toBe(observed[0]!.baseL);
  });

  it("emits inline StyleX CSS variables for custom seeds and wide-gamut LCH/P3 formats", () => {
    const customHtml = renderToStaticMarkup(
      createElement(
        ThemeScope,
        {
          seed: { base: [10, 6, 250], accent: [76, 40, 200], contrast: 42 },
          format: "LCH",
          testId: "custom-lch",
        },
        createElement("span", null, "Custom LCH"),
      ),
    );
    expect(customHtml).toContain('data-theme-format="LCH"');
    expect(customHtml).toContain("--sx-bg:lch(");

    // Auto gamut detection honors CSS.supports
    (globalThis as { CSS?: unknown }).CSS = {
      supports: (_prop: string, value: string) =>
        value.startsWith("color(display-p3"),
    };
    const autoP3Html = renderToStaticMarkup(
      createElement(
        ThemeScope,
        { preset: "dark-hc", format: "auto" },
        createElement("span", null, "Auto P3"),
      ),
    );
    expect(autoP3Html).toContain('data-theme-format="P3"');
    expect(autoP3Html).toContain("color(display-p3 ");

    // Verify all 4 preset seeds map to expected polarity
    expect(generateTheme(CODER_NOIR_DARK_HC_SEED).isDark).toBe(true);
    expect(generateTheme(CODER_NOIR_LIGHT_HC_SEED).isDark).toBe(false);
  });
});
