import { describe, expect, it } from "vitest"
import {
  DARKLIT_PSIONIC_THEME,
  createPsionicTableOptions,
  isClosedCodeFence,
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

  it("detects unclosed vs closed code fences so streaming code blocks update in-place without flicker", () => {
    expect(isClosedCodeFence("```markdown")).toBe(false)
    expect(isClosedCodeFence("```markdown\n| Name | Role |\n| --- | --- |\n")).toBe(false)
    expect(isClosedCodeFence("```markdown\n| Name | Role |\n```")).toBe(true)
    expect(isClosedCodeFence("```markdown\n| Name | Role |\n```\n")).toBe(true)
    expect(isClosedCodeFence("~~~ts\nconst x = 1\n~~~")).toBe(true)
    expect(isClosedCodeFence("~~~ts\nconst x = 1\n")).toBe(false)
    expect(isClosedCodeFence("    indented()\n")).toBe(true)
  })

  it("configures rounded Darklit v2 grid tables with balanced word wrapping and pure black code ground", () => {
    expect(DARKLIT_PSIONIC_THEME.surface.code).toBe("#000000")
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
