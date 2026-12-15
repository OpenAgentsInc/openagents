import { describe, expect, it } from "vitest"
import type { CliRenderer, SyntaxStyle } from "@opentui/core"
import {
  DARKLIT_PSIONIC_THEME,
  THINKING_AUTO_COLLAPSE_DELAY_MS,
  THINKING_CHEVRON_CLOSED,
  THINKING_CHEVRON_OPEN,
  computeCollapseAnimationHeights,
  computeExpandAnimationHeights,
  createPsionicMarkdownNodeRenderer,
  createPsionicTableOptions,
  estimateThinkingBodyLines,
  formatThinkingHeaderLabel,
  isClosedCodeFence,
  normalizeCodeLanguage,
  stripTrailingPartialCodeFence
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

  it("computes strictly monotonic collapse and expand animation height frames for thinking traces", () => {
    expect(THINKING_AUTO_COLLAPSE_DELAY_MS).toBe(2_000)

    const collapse = computeCollapseAnimationHeights(12)
    expect(collapse.length).toBeGreaterThanOrEqual(3)
    expect(collapse[collapse.length - 1]).toBe(0)
    for (let i = 1; i < collapse.length; i += 1) {
      expect(collapse[i]!).toBeLessThan(collapse[i - 1]!)
    }

    const expand = computeExpandAnimationHeights(12)
    expect(expand.length).toBeGreaterThanOrEqual(3)
    expect(expand[expand.length - 1]).toBe(12)
    for (let i = 1; i < expand.length; i += 1) {
      expect(expand[i]!).toBeGreaterThan(expand[i - 1]!)
    }

    expect(computeCollapseAnimationHeights(1)).toEqual([0])
    expect(computeCollapseAnimationHeights(0)).toEqual([0])
    expect(estimateThinkingBodyLines("Line 1 with `inline_code`\n\n- **Bullet** item", 80)).toBe(3)
  })

  it("formats collapsible thinking trace header labels with open/closed chevrons matching web parity", () => {
    expect(formatThinkingHeaderLabel({ finalized: false, open: true })).toBe(
      `∴ Thinking… ${THINKING_CHEVRON_OPEN}`
    )
    expect(formatThinkingHeaderLabel({ finalized: true, open: true, elapsedMs: 1900 })).toBe(
      `∴ Thought for 1.9s ${THINKING_CHEVRON_OPEN}`
    )
    expect(formatThinkingHeaderLabel({ finalized: true, open: false, elapsedMs: 1900 })).toBe(
      `∴ Thought for 1.9s ${THINKING_CHEVRON_CLOSED}`
    )
    expect(formatThinkingHeaderLabel({ finalized: true, open: false })).toBe(
      `∴ Thought ${THINKING_CHEVRON_CLOSED}`
    )
  })

  it("strips partial trailing closing fences while streaming without touching real code lines", () => {
    expect(
      stripTrailingPartialCodeFence("agent(\n  a: 1\n)\n`", "```ts\nagent(\n  a: 1\n)\n`")
    ).toBe("agent(\n  a: 1\n)")
    expect(
      stripTrailingPartialCodeFence("agent(\n  a: 1\n)\n``", "```ts\nagent(\n  a: 1\n)\n``")
    ).toBe("agent(\n  a: 1\n)")
    expect(
      stripTrailingPartialCodeFence("agent(\n  a: 1\n)\n  ``", "```ts\nagent(\n  a: 1\n)\n  ``")
    ).toBe("agent(\n  a: 1\n)")
    // Closed fence preserves text untouched.
    expect(
      stripTrailingPartialCodeFence("agent(\n  a: 1\n)", "```ts\nagent(\n  a: 1\n)\n```")
    ).toBe("agent(\n  a: 1\n)")
    // Inline backticks inside real code lines are never stripped.
    expect(
      stripTrailingPartialCodeFence("const s = `hi`", "```ts\nconst s = `hi`")
    ).toBe("const s = `hi`")
    // Matching tilde fences also strip partial closing tildes.
    expect(
      stripTrailingPartialCodeFence("echo hi\n~~", "~~~sh\necho hi\n~~")
    ).toBe("echo hi")
  })

  it("renders headings synchronously without codeBlockOnly so top-level mode avoids streaming flash", () => {
    const fakeRenderer = {} as unknown as CliRenderer
    const fakeSyntaxStyle = {} as unknown as SyntaxStyle
    const renderNode = createPsionicMarkdownNodeRenderer(
      fakeRenderer,
      fakeSyntaxStyle,
      DARKLIT_PSIONIC_THEME
    ) as ((token: { readonly type: string; readonly raw?: string }) => unknown) & {
      codeBlockOnly?: boolean
    }

    // With `internalBlockMode: "top-level"`, custom heading/hr/code nodes carry explicit
    // `marginTop: 0` (working around OpenTUI's `Math.max(NaN, block.marginTop)` bug) so
    // every block gets exact 1-line top-level spacing AND headings never flash `# ` while streaming.
    expect(renderNode.codeBlockOnly).toBeUndefined()
    expect(renderNode({ type: "paragraph", raw: "Hello" })).toBeUndefined()
    expect(renderNode({ type: "code", raw: "```ts\nconst x = 1\n" })).toBeUndefined()
  })
})
