import * as stylex from "@stylexjs/stylex";
import {
  NOIR_THEME_SEEDS,
  detectColorFormat,
  generateTheme,
  resolveThemeScope,
  type ColorFormat,
  type GeneratedTheme,
  type NoirThemePresetId,
  type NoirThemeScope,
} from "@openagentsinc/design-tokens";
import {
  createContext,
  useContext,
  useMemo,
  type ReactNode,
} from "react";
import type { ThemeScopeContractProps } from "../contracts/index.ts";
import {
  NOIR_PRESET_THEMES,
  NOIR_SCOPED_SUB_THEMES,
  applyGeneratedThemeToStyle,
  type NoirThemeBundle,
} from "./noirThemes.ts";

export type { ThemeScopeContractProps };

export interface ThemeScopeProps extends ThemeScopeContractProps {
  readonly children?: ReactNode | undefined;
}

export interface ThemeScopeContextValue {
  readonly preset: NoirThemePresetId;
  readonly theme: GeneratedTheme;
  readonly format: ColorFormat | "auto";
  readonly isCustomSeed: boolean;
}

const DEFAULT_ROOT_THEME = generateTheme(NOIR_THEME_SEEDS.dark, "RGB");

const DEFAULT_THEME_SCOPE_CONTEXT: ThemeScopeContextValue = {
  preset: "dark",
  theme: DEFAULT_ROOT_THEME,
  format: "RGB",
  isCustomSeed: false,
};

const ALL_SCOPES: readonly NoirThemeScope[] = [
  "elevated",
  "sub",
  "sidebar",
  "menu",
  "selected",
  "focus",
];

const ThemeScopeContext = createContext<ThemeScopeContextValue>(
  DEFAULT_THEME_SCOPE_CONTEXT,
);

/** Read the active Coder Noir preset, resolved `GeneratedTheme`, and gamut format. */
export function useThemeScope(): ThemeScopeContextValue {
  return useContext(ThemeScopeContext);
}

const scopeSx = stylex.create({
  contents: {
    display: "contents",
  },
});

function matchStaticThemeBundle(
  preset: NoirThemePresetId,
  targetTheme: GeneratedTheme,
): NoirThemeBundle | null {
  const rootTheme = generateTheme(NOIR_THEME_SEEDS[preset], "RGB");
  if (targetTheme === rootTheme) {
    return NOIR_PRESET_THEMES[preset];
  }
  for (const candidateScope of ALL_SCOPES) {
    if (targetTheme === resolveThemeScope(rootTheme, candidateScope)) {
      return NOIR_SCOPED_SUB_THEMES[preset][candidateScope];
    }
  }
  return null;
}

/**
 * Zero-layout (`display: "contents"`) StyleX theme boundary for Coder Noir
 * presets (`dark`, `dark-hc`, `light`, `light-hc`), recursive surface
 * sub-themes (`elevated`, `sub`, `sidebar`, `menu`, `selected`, `focus`), and
 * arbitrary dynamic CIE LCH seeds / wide-gamut (`LCH` / `P3` / `RGB`) formats.
 *
 * Preserves round-trip identity: nesting `<ThemeScope scope="elevated">` inside
 * `<ThemeScope scope="sub">` resolves back to the parent preset's compiled
 * StyleX bundle automatically.
 */
export function ThemeScope({
  preset,
  scope,
  seed,
  format,
  testId,
  children,
}: ThemeScopeProps) {
  const parent = useContext(ThemeScopeContext);
  const resolvedPreset: NoirThemePresetId = preset ?? parent.preset;
  const resolvedFormat: ColorFormat | "auto" = format ?? parent.format;
  const isCustomSeed =
    seed !== undefined ? true : preset !== undefined ? false : parent.isCustomSeed;

  const activeTheme = useMemo(() => {
    const baseTheme =
      seed !== undefined
        ? generateTheme(seed, "RGB")
        : preset !== undefined
          ? generateTheme(NOIR_THEME_SEEDS[preset], "RGB")
          : parent.theme;
    return scope !== undefined ? resolveThemeScope(baseTheme, scope) : baseTheme;
  }, [parent.theme, preset, scope, seed]);

  const staticBundle = useMemo(
    () =>
      isCustomSeed ? null : matchStaticThemeBundle(resolvedPreset, activeTheme),
    [activeTheme, isCustomSeed, resolvedPreset],
  );

  const effectiveFormat: ColorFormat =
    resolvedFormat === "auto" ? detectColorFormat() : resolvedFormat;
  const needsDynamicVars = staticBundle === null || effectiveFormat !== "RGB";

  const dynamicStyleVars = useMemo(
    () =>
      needsDynamicVars
        ? applyGeneratedThemeToStyle(activeTheme, effectiveFormat)
        : null,
    [activeTheme, effectiveFormat, needsDynamicVars],
  );

  const contextValue = useMemo<ThemeScopeContextValue>(
    () => ({
      preset: resolvedPreset,
      theme: activeTheme,
      format: resolvedFormat,
      isCustomSeed,
    }),
    [activeTheme, isCustomSeed, resolvedFormat, resolvedPreset],
  );

  const polarity = activeTheme.isDark ? "dark" : "light";

  if (dynamicStyleVars !== null) {
    const sx = stylex.props(staticBundle, scopeSx.contents);
    return (
      <ThemeScopeContext.Provider value={contextValue}>
        <div
          className={sx.className}
          style={{ ...sx.style, ...dynamicStyleVars }}
          data-theme-preset={resolvedPreset}
          data-theme-scope={scope ?? "root"}
          data-theme-polarity={polarity}
          data-theme-format={effectiveFormat}
          data-testid={testId}
        >
          {children}
        </div>
      </ThemeScopeContext.Provider>
    );
  }

  return (
    <ThemeScopeContext.Provider value={contextValue}>
      <div
        {...stylex.props(staticBundle, scopeSx.contents)}
        data-theme-preset={resolvedPreset}
        data-theme-scope={scope ?? "root"}
        data-theme-polarity={polarity}
        data-theme-format={effectiveFormat}
        data-testid={testId}
      >
        {children}
      </div>
    </ThemeScopeContext.Provider>
  );
}
