import * as Schema from "effect/Schema"
import { describe, expect, it } from "vitest"
import {
  DARKLIT_PSIONIC_THEME,
  DARK_ANSI_PSIONIC_THEME,
  DARK_DALTONIZED_PSIONIC_THEME,
  LIGHT_ANSI_PSIONIC_THEME,
  LIGHT_DALTONIZED_PSIONIC_THEME,
  LIGHT_PSIONIC_THEME,
  MONO_PSIONIC_THEME,
  PSIONIC_DARK_THEME,
  PsionicThemeTokens,
  clampHexToAnsi16Hex,
  clampHexToAnsi256Hex,
  clampThemeToColorDepth,
  contrast,
  isLightTheme,
  isMonoTheme,
  resolveThemePreset,
  type TerminalColorDepth,
  type ThemePresetName
} from "../src/tui/theme.ts"

const ALL_PRESETS: ReadonlyArray<{
  readonly name: ThemePresetName
  readonly theme: PsionicThemeTokens
  readonly expectedTool: PsionicThemeTokens["tool"]
  readonly light: boolean
  readonly mono: boolean
}> = [
  {
    name: "dark",
    theme: PSIONIC_DARK_THEME,
    expectedTool: { settledHeaderFg: "#a4a4b2", settledArgsFg: "#7a7a88", panelBg: "#0d0d11" },
    light: false,
    mono: false
  },
  {
    name: "light",
    theme: LIGHT_PSIONIC_THEME,
    expectedTool: { settledHeaderFg: "#3f3f4a", settledArgsFg: "#6b6b78", panelBg: "#f2f2f7" },
    light: true,
    mono: false
  },
  {
    name: "none",
    theme: MONO_PSIONIC_THEME,
    expectedTool: { settledHeaderFg: "#b2b2b2", settledArgsFg: "#767676", panelBg: "#000000" },
    light: false,
    mono: true
  },
  {
    name: "dark-daltonized",
    theme: DARK_DALTONIZED_PSIONIC_THEME,
    expectedTool: { settledHeaderFg: "#a8b0be", settledArgsFg: "#7a8290", panelBg: "#0d1017" },
    light: false,
    mono: false
  },
  {
    name: "light-daltonized",
    theme: LIGHT_DALTONIZED_PSIONIC_THEME,
    expectedTool: { settledHeaderFg: "#3c424e", settledArgsFg: "#646c7a", panelBg: "#f0f3f8" },
    light: true,
    mono: false
  },
  {
    name: "dark-ansi",
    theme: DARK_ANSI_PSIONIC_THEME,
    expectedTool: { settledHeaderFg: "#c0c0c0", settledArgsFg: "#808080", panelBg: "#000000" },
    light: false,
    mono: false
  },
  {
    name: "light-ansi",
    theme: LIGHT_ANSI_PSIONIC_THEME,
    expectedTool: { settledHeaderFg: "#808080", settledArgsFg: "#808080", panelBg: "#ffffff" },
    light: true,
    mono: false
  }
]

const decodeTheme = Schema.decodeUnknownSync(PsionicThemeTokens)

describe("GB-03 (#14859) — Settled-Tool Muting Theme Tokens & Helpers", () => {
  it("decodes PsionicThemeTokens with tool struct and rejects missing or empty tool tokens", () => {
    for (const preset of ALL_PRESETS) {
      const decoded = decodeTheme(preset.theme)
      expect(decoded.tool).toEqual(preset.expectedTool)
    }

    const { tool: _omitted, ...withoutTool } = PSIONIC_DARK_THEME
    expect(() => decodeTheme(withoutTool)).toThrow()

    expect(() =>
      decodeTheme({
        ...PSIONIC_DARK_THEME,
        tool: { settledHeaderFg: "", settledArgsFg: "#7a7a88", panelBg: "#0d0d11" }
      })
    ).toThrow()

    expect(() =>
      decodeTheme({
        ...PSIONIC_DARK_THEME,
        tool: { settledHeaderFg: "#a4a4b2", settledArgsFg: "", panelBg: "#0d0d11" }
      })
    ).toThrow()

    expect(() =>
      decodeTheme({
        ...PSIONIC_DARK_THEME,
        tool: { settledHeaderFg: "#a4a4b2", settledArgsFg: "#7a7a88", panelBg: "" }
      })
    ).toThrow()
  })

  it("populates exact tool tokens across all 7 presets, DARKLIT alias, and resolveThemePreset", () => {
    expect(DARKLIT_PSIONIC_THEME).toBe(PSIONIC_DARK_THEME)
    expect(DARKLIT_PSIONIC_THEME.tool).toEqual(PSIONIC_DARK_THEME.tool)

    for (const preset of ALL_PRESETS) {
      expect(preset.theme.tool).toEqual(preset.expectedTool)
      const resolved = resolveThemePreset(preset.name, {})
      expect(resolved.name).toBe(preset.name)
      expect(resolved.tokens.tool).toEqual(preset.expectedTool)
    }
  })

  it("clamps tool tokens cleanly across truecolor, ansi256, ansi16, and none color depths", () => {
    const depths: ReadonlyArray<TerminalColorDepth> = ["truecolor", "ansi256", "ansi16", "none"]

    for (const preset of ALL_PRESETS) {
      for (const depth of depths) {
        const clamped = clampThemeToColorDepth(preset.theme, depth)
        const decoded = decodeTheme(clamped)

        if (depth === "truecolor") {
          expect(clamped).toBe(preset.theme)
          expect(decoded.tool).toEqual(preset.expectedTool)
        } else if (depth === "none") {
          expect(clamped).toBe(MONO_PSIONIC_THEME)
          expect(decoded.tool).toEqual(MONO_PSIONIC_THEME.tool)
        } else if (depth === "ansi256") {
          expect(decoded.tool.settledHeaderFg).toBe(clampHexToAnsi256Hex(preset.expectedTool.settledHeaderFg))
          expect(decoded.tool.settledArgsFg).toBe(clampHexToAnsi256Hex(preset.expectedTool.settledArgsFg))
          expect(decoded.tool.panelBg).toBe(clampHexToAnsi256Hex(preset.expectedTool.panelBg))
        } else {
          expect(decoded.tool.settledHeaderFg).toBe(clampHexToAnsi16Hex(preset.expectedTool.settledHeaderFg))
          expect(decoded.tool.settledArgsFg).toBe(clampHexToAnsi16Hex(preset.expectedTool.settledArgsFg))
          expect(decoded.tool.panelBg).toBe(clampHexToAnsi16Hex(preset.expectedTool.panelBg))
        }

        expect(decoded.tool.settledHeaderFg).toMatch(/^#[0-9a-f]{6}$/i)
        expect(decoded.tool.settledArgsFg).toMatch(/^#[0-9a-f]{6}$/i)
        expect(decoded.tool.panelBg).toMatch(/^#[0-9a-f]{6}$/i)
      }
    }

    // TMUX auto-clamps dark/light presets to ansi256 without throwing on tool tokens
    const tmuxDark = resolveThemePreset("dark", { TMUX: "/tmp/tmux-501/default,1,0" })
    expect(tmuxDark.colorDepth).toBe("ansi256")
    expect(tmuxDark.tokens.tool.settledHeaderFg).toBe(clampHexToAnsi256Hex(PSIONIC_DARK_THEME.tool.settledHeaderFg))
    expect(tmuxDark.tokens.tool.panelBg).toBe(clampHexToAnsi256Hex(PSIONIC_DARK_THEME.tool.panelBg))
  })

  it("classifies monochrome and light themes accurately via isMonoTheme and isLightTheme", () => {
    for (const preset of ALL_PRESETS) {
      expect(isMonoTheme(preset.theme)).toBe(preset.mono)
      expect(isLightTheme(preset.theme)).toBe(preset.light)

      // Clamped color presets remain non-mono in ansi256/ansi16 and mono in none
      expect(isMonoTheme(clampThemeToColorDepth(preset.theme, "none"))).toBe(true)
      expect(isMonoTheme(clampThemeToColorDepth(preset.theme, "ansi256"))).toBe(preset.mono)
      expect(isMonoTheme(clampThemeToColorDepth(preset.theme, "ansi16"))).toBe(preset.mono)
      expect(isLightTheme(clampThemeToColorDepth(preset.theme, "ansi256"))).toBe(preset.light)
      expect(isLightTheme(clampThemeToColorDepth(preset.theme, "ansi16"))).toBe(preset.light)
    }

    // Synthetic achromatic theme (RGB channel spread <= 4 on both success and error)
    const customMono: PsionicThemeTokens = {
      ...PSIONIC_DARK_THEME,
      feedback: {
        ...PSIONIC_DARK_THEME.feedback,
        success: "#c0c2c4", // spread = 4
        error: "#909294" // spread = 4
      }
    }
    expect(isMonoTheme(customMono)).toBe(true)

    // Spread of 5 on error breaks monochrome classification
    const customSlightlyTinted: PsionicThemeTokens = {
      ...customMono,
      feedback: {
        ...customMono.feedback,
        error: "#959090" // spread = 5
      }
    }
    expect(isMonoTheme(customSlightlyTinted)).toBe(false)

    // Light vs dark boundary on surface.ground luminance (>= 0.5)
    const brightGround: PsionicThemeTokens = {
      ...PSIONIC_DARK_THEME,
      surface: { ...PSIONIC_DARK_THEME.surface, ground: "#808080" }
    }
    const darkGround: PsionicThemeTokens = {
      ...LIGHT_PSIONIC_THEME,
      surface: { ...LIGHT_PSIONIC_THEME.surface, ground: "#7f7f7f" }
    }
    const unparseableGround: PsionicThemeTokens = {
      ...PSIONIC_DARK_THEME,
      surface: { ...PSIONIC_DARK_THEME.surface, ground: "transparent" }
    }
    expect(isLightTheme(brightGround)).toBe(true)
    expect(isLightTheme(darkGround)).toBe(false)
    expect(isLightTheme(unparseableGround)).toBe(false)
  })

  it("enforces settled-tool visual muting hierarchy and WCAG legibility across all 7 presets", () => {
    for (const preset of ALL_PRESETS) {
      const { surface, text, tool } = preset.theme
      const primaryContrast = contrast(text.primary, surface.ground)
      const headerContrast = contrast(tool.settledHeaderFg, surface.ground)
      const argsContrast = contrast(tool.settledArgsFg, surface.ground)
      const headerOnPanelContrast = contrast(tool.settledHeaderFg, tool.panelBg)
      const argsOnPanelContrast = contrast(tool.settledArgsFg, tool.panelBg)
      const panelElevationContrast = contrast(tool.panelBg, surface.ground)

      // Settled header strictly recedes behind primary text on ground
      expect(headerContrast).toBeLessThan(primaryContrast)
      // Settled args are equal to or softer than settled header
      expect(argsContrast).toBeLessThanOrEqual(headerContrast)

      // WCAG legibility: AA (>= 4.5:1) for truecolor/mono/dark-ansi; >= 3.9:1 for fixed ANSI-16 light gray
      const minHeaderContrast = preset.name === "light-ansi" ? 3.9 : 4.5
      const minArgsContrast = preset.name === "light-ansi" ? 3.9 : 4.5
      expect(headerContrast).toBeGreaterThanOrEqual(minHeaderContrast)
      expect(argsContrast).toBeGreaterThanOrEqual(minArgsContrast)
      expect(headerOnPanelContrast).toBeGreaterThanOrEqual(minHeaderContrast)
      expect(argsOnPanelContrast).toBeGreaterThanOrEqual(preset.name === "light-ansi" ? 3.9 : 4.2)

      // Decorative panelBg stays subtle near ground (never high-contrast jarring boxes)
      expect(panelElevationContrast).toBeLessThan(1.2)

      // Mono and ANSI-16 themes keep panelBg equal to surface.ground (no decorative box tint)
      if (preset.name === "none" || preset.name === "dark-ansi" || preset.name === "light-ansi") {
        expect(tool.panelBg).toBe(surface.ground)
      } else {
        expect(tool.panelBg).not.toBe(surface.ground)
      }
    }
  })
})
