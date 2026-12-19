import { execFileSync } from "node:child_process"
import path from "node:path"
import { describe, expect, it } from "vitest"
import type { CliRenderer, SyntaxStyle } from "@opentui/core"
import {
  PSIONIC_DARK_THEME,
  THINKING_AUTO_COLLAPSE_DELAY_MS,
  THINKING_CHEVRON_CLOSED,
  THINKING_CHEVRON_OPEN,
  computeCollapseAnimationHeights,
  computeExpandAnimationHeights,
  createPsionicMarkdownNodeRenderer,
  createPsionicTableOptions,
  estimateThinkingBodyLines,
  extractThinkingHeaders,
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

  it("configures rounded Psionic Dark grid tables with balanced word wrapping and pure black code ground", () => {
    expect(PSIONIC_DARK_THEME.surface.code).toBe("#000000")
    const opts = createPsionicTableOptions(PSIONIC_DARK_THEME)
    expect(opts.style).toBe("grid")
    expect(opts.borders).toBe(true)
    expect(opts.outerBorder).toBe(true)
    expect(opts.borderStyle).toBe("rounded")
    expect(opts.borderColor).toBe(PSIONIC_DARK_THEME.border.subtle)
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
      `· Thinking… ${THINKING_CHEVRON_OPEN}`
    )
    expect(formatThinkingHeaderLabel({ finalized: true, open: true, elapsedMs: 1900 })).toBe(
      `· Thought for 1.9s ${THINKING_CHEVRON_OPEN}`
    )
    expect(formatThinkingHeaderLabel({ finalized: true, open: false, elapsedMs: 1900 })).toBe(
      `· Thought for 1.9s ${THINKING_CHEVRON_CLOSED}`
    )
    expect(formatThinkingHeaderLabel({ finalized: true, open: false })).toBe(
      `· Thought ${THINKING_CHEVRON_CLOSED}`
    )
  })

  it("extracts standalone thinking headlines and formats them inline after Thinking/Thought on one line", () => {
    const sample = [
      "**Analyzing Investigation Threads**",
      "",
      "I've mapped out the `investigations/` folder including **42-gemini-4-thinking-ui**.",
      "",
      "**Scrutinizing `Script Oracle`:**",
      "```python",
      "# Python comment inside code fence should be ignored",
      "**Not a header inside code**",
      "```",
      "",
      "## Exploring Protocol Discrepancies",
      "Checked **inline** bold and **Note:** prefix should not become headers.",
      "- **List bold item**",
      "",
      "**Synthesizing Antt and Ref-Twin Kernels**",
      "**Synthesizing Antt and Ref-Twin Kernels**",
      "",
      "**Unclosed streaming bold header"
    ].join("\n")

    const headers = extractThinkingHeaders(sample)
    expect(headers).toEqual([
      "Analyzing Investigation Threads",
      "Scrutinizing Script Oracle",
      "Exploring Protocol Discrepancies",
      "Synthesizing Antt and Ref-Twin Kernels"
    ])

    expect(
      formatThinkingHeaderLabel({
        finalized: false,
        open: false,
        headers: ["Analyzing Investigation Threads", "Scrutinizing Script Oracle"]
      })
    ).toBe(`· Thinking: Analyzing Investigation Threads, Scrutinizing Script Oracle ${THINKING_CHEVRON_CLOSED}`)

    expect(
      formatThinkingHeaderLabel({
        finalized: false,
        open: true,
        elapsedMs: 12_000,
        headers: ["Analyzing Investigation Threads", "Scrutinizing Script Oracle"]
      })
    ).toBe(`· Thinking… 12s: Analyzing Investigation Threads, Scrutinizing Script Oracle ${THINKING_CHEVRON_OPEN}`)

    expect(
      formatThinkingHeaderLabel({
        finalized: true,
        open: false,
        elapsedMs: 1_900,
        headers
      })
    ).toBe(
      `· Thought for 1.9s: Analyzing Investigation Threads, Scrutinizing Script Oracle, Exploring Protocol Discrepancies, Synthesizing Antt and Ref-Twin Kernels ${THINKING_CHEVRON_CLOSED}`
    )

    // Width-aware truncation keeps the collapse chevron visible on the same line
    const narrow = formatThinkingHeaderLabel({
      finalized: true,
      open: false,
      elapsedMs: 12_000,
      headers,
      maxWidth: 72
    })
    expect(narrow.length).toBeLessThanOrEqual(72)
    expect(narrow.startsWith("· Thought for 12s: Analyzing Investigation Threads")).toBe(true)
    expect(narrow.endsWith(`… ${THINKING_CHEVRON_CLOSED}`)).toBe(true)

    // Tiny width falls back cleanly to the base label without dropping the chevron
    expect(
      formatThinkingHeaderLabel({
        finalized: true,
        open: false,
        elapsedMs: 12_000,
        headers,
        maxWidth: 22
      })
    ).toBe(`· Thought for 12s ${THINKING_CHEVRON_CLOSED}`)

    // Redacted thinking blocks never expose headers
    expect(
      formatThinkingHeaderLabel({
        finalized: true,
        open: false,
        elapsedMs: 2_400,
        redacted: true,
        headers
      })
    ).toBe("· Thought (redacted · 2.4s)")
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
      PSIONIC_DARK_THEME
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

  it("renders a clickable top-right Copy button on markdown code blocks with live streaming, feedback, failure, and scrollback opt-out (Bun/OpenTUI)", () => {
    const pkgDir = path.resolve(import.meta.dirname, "..")
    const copyScript = `
      import { ScrollBoxRenderable } from "@opentui/core"
      import { createTestRenderer } from "@opentui/core/testing"
      import {
        PSIONIC_DARK_THEME,
        createPsionicMarkdownRenderable,
        createPsionicSyntaxStyle
      } from "./src/index.ts"

      const findBySuffix = (node, suffix, out = []) => {
        if (typeof node.id === "string" && node.id.endsWith(suffix)) out.push(node)
        for (const c of node.getChildren?.() ?? []) findBySuffix(c, suffix, out)
        return out
      }

      const setup = await createTestRenderer({ width: 78, height: 22 })
      try {
        const { renderer, mockMouse } = setup
        const syntax = createPsionicSyntaxStyle(renderer.nativeScene, PSIONIC_DARK_THEME)
        const copied = []
        const events = []
        let failNext = false
        let scrollBoxMouseUps = 0

        const scrollBox = new ScrollBoxRenderable(renderer, { width: "100%", height: "100%" })
        scrollBox.onMouseUp = () => { scrollBoxMouseUps += 1 }

        const md = createPsionicMarkdownRenderable(renderer, syntax, PSIONIC_DARK_THEME, {
          content: "Snippet:\\n\\n\`\`\`ts\\nconst a = 1\\n\`\`\`\\n\\n\`\`\`\\necho hi\\n\`\`\`",
          streaming: false,
          codeCopyFeedbackDurationMs: 50,
          copyCodeText: (code) => {
            if (failNext) {
              failNext = false
              return false
            }
            copied.push(code)
            return true
          },
          onCodeCopied: (ev) => { events.push(ev) }
        })
        scrollBox.add(md)
        renderer.root.add(scrollBox)
        await setup.renderOnce()

        const initialFrame = setup.captureCharFrame()
        if (!initialFrame.includes("╭─ typescript") || !initialFrame.includes("Copy ─╮")) {
          throw new Error("Expected labeled code card with top-right Copy button:\\n" + initialFrame)
        }
        const btns = findBySuffix(md, "-copy")
        if (btns.length !== 2) throw new Error("Expected 2 copy buttons, got " + btns.length)

        // Click labeled block copy button
        await mockMouse.click(btns[0].x + 2, btns[0].y)
        await setup.renderOnce()
        const copiedFrame = setup.captureCharFrame()
        if (!copiedFrame.includes("✓ Copied ─╮")) {
          throw new Error("Expected ✓ Copied feedback after click:\\n" + copiedFrame)
        }
        if (copied.length !== 1 || copied[0] !== "const a = 1") {
          throw new Error("Expected exact raw code copied, got " + JSON.stringify(copied))
        }
        if (scrollBoxMouseUps !== 0) {
          throw new Error("Clicking Copy must stopPropagation and not trigger scrollBox.onMouseUp")
        }
        if (events.length !== 1 || !events[0].ok || events[0].filetype !== "typescript") {
          throw new Error("Unexpected onCodeCopied event: " + JSON.stringify(events))
        }

        // Wait for feedback reset
        await new Promise((r) => setTimeout(r, 80))
        await setup.renderOnce()
        if (!setup.captureCharFrame().includes("Copy ─╮")) {
          throw new Error("Expected Copy label restored after feedback timer")
        }

        // Click unlabeled block copy button
        await mockMouse.click(btns[1].x + 2, btns[1].y)
        await setup.renderOnce()
        if (copied[1] !== "echo hi") {
          throw new Error("Expected unlabeled block raw code copied, got " + JSON.stringify(copied))
        }

        // Failure state renders ! Failed
        failNext = true
        await mockMouse.click(btns[0].x + 2, btns[0].y)
        await setup.renderOnce()
        if (!setup.captureCharFrame().includes("! Failed ─╮")) {
          throw new Error("Expected ! Failed feedback when clipboard fails")
        }

        // Streaming code block updates copy payload in-place
        renderer.root.remove(scrollBox)
        const streamCopied = []
        const streamMd = createPsionicMarkdownRenderable(renderer, syntax, PSIONIC_DARK_THEME, {
          content: "\`\`\`bash\\necho one\\n",
          streaming: true,
          codeCopyFeedbackDurationMs: 0,
          copyCodeText: (code) => { streamCopied.push(code); return true }
        })
        renderer.root.add(streamMd)
        await setup.renderOnce()
        streamMd.content = "\`\`\`bash\\necho one\\necho two\\n\`\`\`"
        streamMd.streaming = false
        await setup.renderOnce()
        const streamBtns = findBySuffix(streamMd, "-copy")
        if (streamBtns.length !== 1) throw new Error("Expected 1 streaming copy button")
        await mockMouse.click(streamBtns[0].x + 2, streamBtns[0].y)
        await setup.renderOnce()
        if (streamCopied[0] !== "echo one\\necho two") {
          throw new Error("Expected latest streamed code copied, got " + JSON.stringify(streamCopied))
        }

        // Non-interactive scrollback opt-out omits Copy button
        renderer.root.remove(streamMd)
        const staticMd = createPsionicMarkdownRenderable(renderer, syntax, PSIONIC_DARK_THEME, {
          content: "\`\`\`ts\\nconst z = 3\\n\`\`\`",
          streaming: false,
          enableCodeCopyButton: false
        })
        renderer.root.add(staticMd)
        await setup.renderOnce()
        if (findBySuffix(staticMd, "-copy").length !== 0 || setup.captureCharFrame().includes("Copy ─╮")) {
          throw new Error("Expected no Copy button when enableCodeCopyButton is false")
        }

        console.log("PSIONIC_CODE_COPY_OK")
      } finally {
        setup.renderer.destroy()
      }
    `
    const out = execFileSync("bun", ["-e", copyScript], {
      cwd: pkgDir,
      encoding: "utf8",
      timeout: 15_000
    })
    expect(out).toContain("PSIONIC_CODE_COPY_OK")
  })
})
