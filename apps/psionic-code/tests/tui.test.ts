import { describe, expect, it } from "vitest"
import {
  COMPOSER_KEY_BINDINGS,
  DARKLIT_PSIONIC_THEME,
  MAX_COMPOSER_LINES,
  MIN_COMPOSER_LINES,
  PSIONIC_EMBLEM_LINES,
  PSIONIC_GLYPHS,
  formatDisplayPath,
  formatFooterLeft,
  formatFooterRight,
  formatTurnMetrics,
  formatWelcomeSubtitle
} from "../src/index.ts"

describe("Psionic Code TUI layout & hierarchy", () => {
  it("keeps Darklit v2 pure black ground with distinct 5-tier text intensity", () => {
    expect(DARKLIT_PSIONIC_THEME.surface.ground).toBe("#000000")
    expect(DARKLIT_PSIONIC_THEME.surface.input).toBe("#000000")
    expect(DARKLIT_PSIONIC_THEME.surface.userMessage).not.toBe("#000000")

    // Verify monotonically decreasing luminance from primary -> secondary -> muted -> subtle
    const hexLuma = (hex: string): number => {
      const r = Number.parseInt(hex.slice(1, 3), 16)
      const g = Number.parseInt(hex.slice(3, 5), 16)
      const b = Number.parseInt(hex.slice(5, 7), 16)
      return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }

    const userPrompt = hexLuma(DARKLIT_PSIONIC_THEME.text.userPrompt)
    const primary = hexLuma(DARKLIT_PSIONIC_THEME.text.primary)
    const secondary = hexLuma(DARKLIT_PSIONIC_THEME.text.secondary)
    const muted = hexLuma(DARKLIT_PSIONIC_THEME.text.muted)
    const subtle = hexLuma(DARKLIT_PSIONIC_THEME.text.subtle)

    expect(userPrompt).toBeGreaterThanOrEqual(primary)
    expect(primary).toBeGreaterThan(secondary)
    expect(secondary).toBeGreaterThan(muted)
    expect(muted).toBeGreaterThan(subtle)
    expect(subtle).toBeGreaterThan(0)
  })

  it("matches Claude Code glyph vocabulary and 3-line emblem geometry", () => {
    expect(PSIONIC_GLYPHS.pointer).toBe("❯")
    expect(PSIONIC_GLYPHS.bullet).toBe("⏺")
    expect(PSIONIC_GLYPHS.thinking).toBe("∴")
    expect(PSIONIC_GLYPHS.resultConnector).toBe("  ⎿  ")
    expect(PSIONIC_GLYPHS.spinnerFrames.length).toBeGreaterThanOrEqual(6)
    expect(PSIONIC_EMBLEM_LINES).toHaveLength(3)
    for (const line of PSIONIC_EMBLEM_LINES) {
      expect(line).toHaveLength(7)
    }
  })

  it("formats cwd paths with home tilde substitution and left-truncation", () => {
    expect(formatDisplayPath("/Users/alice/work/openagents", "/Users/alice")).toBe(
      "~/work/openagents"
    )
    expect(formatDisplayPath("/Users/alice", "/Users/alice")).toBe("~")
    expect(formatDisplayPath("/Users/alice2/work", "/Users/alice")).toBe("/Users/alice2/work")

    const longPath = formatDisplayPath(
      "/Users/alice/work/very/deep/nested/directory/structure/project",
      "/Users/alice",
      24
    )
    expect(longPath.startsWith("…")).toBe(true)
    expect(longPath.length).toBeLessThanOrEqual(24)
  })

  it("formats welcome subtitle, split footer, and turn metrics concisely", () => {
    expect(formatWelcomeSubtitle({ mode: "auto" })).toBe("Connecting…")
    expect(
      formatWelcomeSubtitle({
        endpoint: {
          provider: "psionic-pq4a",
          protocol: "openai",
          baseUrl: "http://127.0.0.1:8093/v1",
          model: "local/pq4a"
        },
        mode: "auto",
        cloudCount: 0,
        localCount: 4,
        cloudSignedIn: false
      })
    ).toBe("PQ4A · Local Metal")

    expect(
      formatWelcomeSubtitle({
        endpoint: {
          provider: "openagents",
          protocol: "openai",
          baseUrl: "https://openagents.com/api/v1",
          model: "google/gemini-4-neon"
        },
        mode: "cloud",
        cloudSignedIn: true
      })
    ).toBe("Gemini 4 Neon · OpenAgents Cloud")

    expect(
      formatFooterLeft({
        endpoint: {
          provider: "psionic-pq4a",
          protocol: "openai",
          baseUrl: "http://127.0.0.1:8093/v1",
          model: "local/pq4a"
        },
        mode: "auto",
        totalTokens: 2514,
        cloudSignedIn: true
      })
    ).toBe("PQ4A · 2,514 tok")

    expect(formatFooterRight(false)).toContain("shift+enter")
    expect(formatFooterRight(false)).toContain("/help")
    expect(formatFooterRight(true)).toContain("esc interrupt")

    expect(
      formatTurnMetrics({
        outputTokens: 211,
        elapsedMs: 3600,
        tokensPerSecond: 81.4,
        estimated: false
      })
    ).toBe("81.4 tok/s · 211 tok · 3.6s")
  })

  it("binds Enter to submit and Shift+Enter / Option+Enter / LF to newline for scrollable multiline input", () => {
    expect(MIN_COMPOSER_LINES).toBe(1)
    expect(MAX_COMPOSER_LINES).toBeGreaterThanOrEqual(6)

    const plainEnter = COMPOSER_KEY_BINDINGS.find(
      (b) => b.name === "return" && !b.shift && !b.meta && !b.ctrl
    )
    const shiftEnter = COMPOSER_KEY_BINDINGS.find((b) => b.name === "return" && b.shift === true)
    const metaEnter = COMPOSER_KEY_BINDINGS.find((b) => b.name === "return" && b.meta === true)
    const linefeed = COMPOSER_KEY_BINDINGS.find((b) => b.name === "linefeed")

    expect(plainEnter?.action).toBe("submit")
    expect(shiftEnter?.action).toBe("newline")
    expect(metaEnter?.action).toBe("newline")
    expect(linefeed?.action).toBe("newline")
  })
})
