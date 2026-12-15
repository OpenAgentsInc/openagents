import { describe, expect, it } from "vitest"
import {
  DARKLIT_PSIONIC_THEME,
  createPsionicTableOptions,
  normalizeCodeLanguage
} from "../src/index.ts"

describe("Psionic Code Markdown helpers", () => {
  it("normalizes common fenced code language aliases for tree-sitter highlighting", () => {
    expect(normalizeCodeLanguage("ts")).toBe("typescript")
    expect(normalizeCodeLanguage("TSX")).toBe("tsx")
    expect(normalizeCodeLanguage("sh")).toBe("bash")
    expect(normalizeCodeLanguage("zsh")).toBe("bash")
    expect(normalizeCodeLanguage("py")).toBe("python")
    expect(normalizeCodeLanguage("rs")).toBe("rust")
    expect(normalizeCodeLanguage("yml")).toBe("yaml")
    expect(normalizeCodeLanguage("ts title=example.ts")).toBe("typescript")
    expect(normalizeCodeLanguage("   ")).toBeUndefined()
    expect(normalizeCodeLanguage(undefined)).toBeUndefined()
  })

  it("configures rounded Darklit v2 grid tables with balanced word wrapping", () => {
    const opts = createPsionicTableOptions(DARKLIT_PSIONIC_THEME)
    expect(opts.style).toBe("grid")
    expect(opts.borders).toBe(true)
    expect(opts.outerBorder).toBe(true)
    expect(opts.borderStyle).toBe("rounded")
    expect(opts.borderColor).toBe(DARKLIT_PSIONIC_THEME.border.subtle)
    expect(opts.columnFitter).toBe("balanced")
    expect(opts.wrapMode).toBe("word")
    expect(opts.cellPaddingX).toBe(1)
  })
})
