/**
 * Wave 5 (`#14809`) — Unit + headless `createTestRenderer` (Bun FFI) verification for
 * pure `@opentui/core` LaTeX math (`src/tui/renderers/latex/`) and terminal Mermaid
 * diagrams (`src/tui/renderers/merman/`) wired into `createPsionicMarkdownRenderable`.
 */
import { execFileSync } from "node:child_process"
import * as fs from "node:fs"
import * as path from "node:path"
import type { SyntaxStyle } from "@opentui/core"
import { describe, expect, it } from "vitest"
import {
  createPsionicMarkdownInlineHook,
  formatInlineMathProse,
  inlineLatexText,
  renderInlineLatex,
  renderLatex,
  resolvePsionicDiagramPalette
} from "../src/tui/markdown.ts"
import { measureCellWidth } from "../src/tui/renderers/latex/cellWidth.ts"
import { decodeHtmlEntitiesStrict, decodeMermaidText } from "../src/tui/renderers/merman/core/mermaid.ts"
import { detectMermaidDiagram } from "../src/tui/renderers/merman/detect.ts"
import { drawFlowchartDiagramGrid } from "../src/tui/renderers/merman/flowchart/drawing.ts"
import { parseMermaidFlowchartDiagram } from "../src/tui/renderers/merman/flowchart/parser.ts"
import { drawGanttDiagramGrid } from "../src/tui/renderers/merman/gantt/drawing.ts"
import { parseMermaidGanttDiagram } from "../src/tui/renderers/merman/gantt/parser.ts"
import { drawGitGraphDiagramGrid } from "../src/tui/renderers/merman/gitgraph/drawing.ts"
import { parseMermaidGitGraphDiagram } from "../src/tui/renderers/merman/gitgraph/parser.ts"
import { drawSequenceDiagramGrid } from "../src/tui/renderers/merman/sequence/drawing.ts"
import { parseMermaidSequenceDiagram } from "../src/tui/renderers/merman/sequence/parser.ts"
import { drawStateDiagramGrid } from "../src/tui/renderers/merman/state/drawing.ts"
import { parseMermaidStateDiagram } from "../src/tui/renderers/merman/state/parser.ts"
import { drawTimelineDiagramGrid } from "../src/tui/renderers/merman/timeline/drawing.ts"
import { parseMermaidTimelineDiagram } from "../src/tui/renderers/merman/timeline/parser.ts"
import {
  DARK_ANSI_PSIONIC_THEME,
  DARK_DALTONIZED_PSIONIC_THEME,
  LIGHT_ANSI_PSIONIC_THEME,
  LIGHT_DALTONIZED_PSIONIC_THEME,
  LIGHT_PSIONIC_THEME,
  MONO_PSIONIC_THEME,
  PSIONIC_DARK_THEME
} from "../src/tui/theme.ts"

const PKG_DIR = path.resolve(import.meta.dirname, "..")

function walkTsFiles(dir: string): ReadonlyArray<string> {
  const out: Array<string> = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walkTsFiles(full))
    else if (entry.name.endsWith(".ts")) out.push(full)
  }
  return out
}

function runBunRendererJson<T>(script: string): T {
  const out = execFileSync("bun", ["-e", script], {
    cwd: PKG_DIR,
    encoding: "utf8",
    timeout: 25_000,
    env: { ...process.env, SSH_CONNECTION: "1" }
  }).trim()
  const lastLine = out.split("\n").pop() ?? "{}"
  return JSON.parse(lastLine) as T
}

describe("Wave 5 (#14809) — Zero-dependency helpers, MIT headers & source purity", () => {
  it("carries MIT attribution headers, zero new npm deps, and zero forbidden/cloud strings across latex & merman", () => {
    const pkgJson = JSON.parse(fs.readFileSync(path.join(PKG_DIR, "package.json"), "utf8")) as {
      readonly dependencies: Readonly<Record<string, string>>
    }
    expect("string-width" in pkgJson.dependencies).toBe(false)
    expect("entities" in pkgJson.dependencies).toBe(false)

    const rendererFiles = [
      ...walkTsFiles(path.join(PKG_DIR, "src/tui/renderers/latex")),
      ...walkTsFiles(path.join(PKG_DIR, "src/tui/renderers/merman"))
    ]
    expect(rendererFiles.length).toBeGreaterThanOrEqual(60)

    for (const file of rendererFiles) {
      const content = fs.readFileSync(file, "utf8")
      expect(content).toContain("SPDX-License-Identifier: MIT")
      expect(content).toContain("anomalyco/opencode")
      expect(content).not.toContain("opencode.ai")
      expect(content).not.toContain("@opencode/plugin")
      expect(content).not.toContain('from "string-width"')
      expect(content).not.toContain('from "entities"')
      expect(content).not.toContain("solid-js")
    }
  })

  it("measures ASCII, box-drawing, math symbols, CJK wide chars, combining marks, and ANSI sequences accurately", () => {
    expect(measureCellWidth("")).toBe(0)
    expect(measureCellWidth("abc 123")).toBe(7)
    expect(measureCellWidth("─│╭╮╯╰√∑∫ℝ")).toBe(10)
    expect(measureCellWidth("中文")).toBe(4)
    expect(measureCellWidth("x\u0302")).toBe(1)
    expect(measureCellWidth("\u001b[31mhello\u001b[0m")).toBe(5)
  })

  it("decodes strict HTML named, decimal, and hex entities without mangling bare ampersands", () => {
    expect(decodeHtmlEntitiesStrict("R&D")).toBe("R&D")
    expect(decodeHtmlEntitiesStrict("Fetch & parse")).toBe("Fetch & parse")
    expect(decodeMermaidText("Worker &amp; signer &lt;3s &#x2265; 1 &#8805; 0 &quot;ok&quot;")).toBe(
      'Worker & signer <3s ≥ 1 ≥ 0 "ok"'
    )
    expect(decodeHtmlEntitiesStrict("&unknownEntity;")).toBe("&unknownEntity;")
  })
})

describe("Wave 5 (#14809) — LaTeX 2D display layout, inline math & prose currency safety", () => {
  it("renders 2D fractions, radicals, matrices, integrals, and inline single-row formulas", () => {
    const frac = renderLatex(String.raw`x = \frac{-b \pm \sqrt{b^2 - 4ac}}{2a}`)
    expect(frac.height).toBeGreaterThanOrEqual(3)
    expect(frac.toString()).toContain("─")
    expect(frac.toString()).toContain("2a")

    const matrix = renderLatex(String.raw`\begin{pmatrix} a & b \\ c & d \end{pmatrix}`)
    expect(matrix.height).toBeGreaterThanOrEqual(2)
    expect(matrix.toString()).toContain("a b")
    expect(matrix.toString()).toContain("c d")

    expect(inlineLatexText("E=mc^2")).toBe("E = mc²")
    expect(inlineLatexText(String.raw`\frac{a}{b}`)).toBe("a/b")
    expect(inlineLatexText(String.raw`\mathbb{R}^n`)).toBe("ℝⁿ")
    expect(inlineLatexText(String.raw`\alpha+\beta`)).toBe("α + β")
    expect(renderInlineLatex(String.raw`\sqrt{x+1}`).height).toBe(1)
    expect(inlineLatexText("")).toBeUndefined()
    expect(inlineLatexText(String.raw`\frac{1}{`)).toBeUndefined()
    expect(inlineLatexText(String.raw`\unknowncommand`)).toBeUndefined()
  })

  it("never mangles prose dollar prices ($10.00 to $25.00, $100 and $200) or `$PATH` / `$HOME` code spans", () => {
    const currencyCases = [
      "Costs $10.00 to $25.00",
      "$100 and $200",
      "Tier pricing: $5, $10.00, $25.00, or $100/mo",
      "`$PATH` and `$HOME`",
      "Check `$HOME/.config` when spending $10.00 to $25.00."
    ]
    for (const sample of currencyCases) {
      expect(formatInlineMathProse(sample)).toBe(sample)
    }

    expect(formatInlineMathProse("Costs $10.00 to $25.00 while $E = mc^2$ and `$HOME` hold.")).toBe(
      "Costs $10.00 to $25.00 while E = mc² and `$HOME` hold."
    )
    expect(formatInlineMathProse("Mid-line $$\\alpha + \\beta$$ and \\(\\frac{1}{2}\\).")).toBe(
      "Mid-line α + β and 1/2."
    )

    const hook = createPsionicMarkdownInlineHook(PSIONIC_DARK_THEME, { cwd: "/workspace/proj", enabled: true })
    const currencySpans = hook(
      [{ text: "Costs $10.00 to $25.00 and $100 and $200", code: false }],
      {
        source: "Costs $10.00 to $25.00 and $100 and $200",
        conceal: true,
        syntaxStyle: {} as unknown as SyntaxStyle,
        tableCell: false
      }
    )
    expect(currencySpans.map((s) => s.text).join("")).toBe("Costs $10.00 to $25.00 and $100 and $200")

    const codeSpans = hook(
      [
        { text: "$PATH", code: true },
        { text: " and ", code: false },
        { text: "$HOME", code: true }
      ],
      {
        source: "`$PATH` and `$HOME`",
        conceal: true,
        syntaxStyle: {} as unknown as SyntaxStyle,
        tableCell: false
      }
    )
    expect(codeSpans.map((s) => s.text).join("")).toBe("$PATH and $HOME")
  })
})

describe("Wave 5 (#14809) — Mermaid 6-diagram engines & Darklit v2 palette mapping", () => {
  it("parses and draws flowchart, sequence, state, gitGraph, gantt, and timeline diagrams across all 7 theme presets", () => {
    const allThemes = [
      PSIONIC_DARK_THEME,
      LIGHT_PSIONIC_THEME,
      MONO_PSIONIC_THEME,
      DARK_DALTONIZED_PSIONIC_THEME,
      LIGHT_DALTONIZED_PSIONIC_THEME,
      DARK_ANSI_PSIONIC_THEME,
      LIGHT_ANSI_PSIONIC_THEME
    ]
    for (const preset of allThemes) {
      const palette = resolvePsionicDiagramPalette(preset)
      expect(palette.primary).toBeDefined()
      expect(palette.boxBorder).toBeDefined()
    }

    expect(detectMermaidDiagram("flowchart LR\n  A --> B")).toBe("flowchart")
    expect(detectMermaidDiagram("sequenceDiagram\n  A->>B: hi")).toBe("sequence")
    expect(detectMermaidDiagram("stateDiagram-v2\n  [*] --> Idle")).toBe("state")
    expect(detectMermaidDiagram("gitGraph\n  commit")).toBe("gitGraph")
    expect(detectMermaidDiagram("gantt\n  title Plan")).toBe("gantt")
    expect(detectMermaidDiagram("timeline\n  title History")).toBe("timeline")

    const flowGrid = drawFlowchartDiagramGrid(
      parseMermaidFlowchartDiagram("flowchart LR\n  A[Prompt &amp; Input] --> B[Local Qwen4]"),
      { compact: true, layoutMaxWidth: 72 }
    )
    expect(flowGrid.toString({ trimTop: true, trimBottom: true })).toContain("Prompt & Input")
    expect(flowGrid.toString({ trimTop: true, trimBottom: true })).toContain("Local Qwen4")

    const seqGrid = drawSequenceDiagramGrid(
      parseMermaidSequenceDiagram("sequenceDiagram\n  TUI->>Loop: submit\n  Loop-->>TUI: delta"),
      { compact: true }
    )
    expect(seqGrid.toString()).toContain("TUI")
    expect(seqGrid.toString()).toContain("Loop")

    const stateGrid = drawStateDiagramGrid(
      parseMermaidStateDiagram("stateDiagram-v2\n  [*] --> Ready\n  Ready --> Running: start"),
      { layoutMaxWidth: 72 }
    )
    expect(stateGrid.toString({ trimTop: true, trimBottom: true })).toContain("Ready")
    expect(stateGrid.toString({ trimTop: true, trimBottom: true })).toContain("Running")

    const gitGrid = drawGitGraphDiagramGrid(
      parseMermaidGitGraphDiagram('gitGraph\n  commit id: "init"\n  branch feat\n  commit id: "ship"')
    )
    expect(gitGrid.toString({ trimBottom: true })).toContain("init")
    expect(gitGrid.toString({ trimBottom: true })).toContain("ship")

    const ganttGrid = drawGanttDiagramGrid(
      parseMermaidGanttDiagram(
        "gantt\n  title Wave 5\n  dateFormat YYYY-MM-DD\n  section TUI\n  Port renderers :a1, 2026-12-01, 3d"
      ),
      { layoutMaxWidth: 80 }
    )
    expect(ganttGrid.toString({ trimBottom: true })).toContain("Port renderers")

    const timelineGrid = drawTimelineDiagramGrid(
      parseMermaidTimelineDiagram("timeline\n  title Releases\n  2026 : v0.2 Local")
    )
    expect(timelineGrid.toString({ trimBottom: true })).toContain("v0.2 Local")
  })
})

describe("Wave 5 (#14809) — Headless createTestRenderer E2E (streaming fences, currency safety, narrow viewports & themes)", () => {
  it("renders LaTeX & Mermaid in MarkdownRenderable, preserves $10.00/$25.00 & `$PATH`, and upgrades streaming fences cleanly", () => {
    const result = runBunRendererJson<{
      readonly proseFrame: string
      readonly mathIncompleteIsCard: boolean
      readonly mathCompletedIsScrollBox: boolean
      readonly mathCompletedFrame: string
      readonly mermaidIncompleteIsCard: boolean
      readonly mermaidIncompleteFrame: string
      readonly mermaidCompletedFrame: string
      readonly narrowFlowFitsWidth: boolean
      readonly narrowMonoHasNoCrash: boolean
    }>(`
      import { BoxRenderable, ScrollBoxRenderable, TextRenderable } from "@opentui/core"
      import { createTestRenderer } from "@opentui/core/testing"
      import {
        DARK_ANSI_PSIONIC_THEME,
        MONO_PSIONIC_THEME,
        PSIONIC_DARK_THEME,
        createPsionicMarkdownRenderable,
        createPsionicSyntaxStyle
      } from "./src/index.ts"

      // 1. Inline math + display math + prose currency + code spans
      const t1 = await createTestRenderer({ width: 92, height: 28, remote: true })
      const s1 = createPsionicSyntaxStyle(t1.renderer.nativeScene, PSIONIC_DARK_THEME)
      const md1 = createPsionicMarkdownRenderable(t1.renderer, s1, PSIONIC_DARK_THEME, {
        streaming: false,
        content: [
          "Costs $10.00 to $25.00 ($100 and $200) while \`$PATH\` and \`$HOME\` stay literal.",
          "",
          "Inline $E = mc^2$ and \\\\(\\\\frac{a}{b}\\\\) plus $$\\\\alpha + \\\\beta$$.",
          "",
          "\`\`\`tex",
          "\\\\frac{1}{2}",
          "\`\`\`"
        ].join("\\n")
      })
      t1.renderer.root.add(md1)
      await t1.renderOnce()
      const proseFrame = t1.captureCharFrame()
      s1.destroy()
      t1.renderer.destroy()
      await t1.renderer.closed

      // 2. Streaming incomplete math fence -> upgrades cleanly on fence close
      const t2 = await createTestRenderer({ width: 80, height: 18, remote: true })
      const s2 = createPsionicSyntaxStyle(t2.renderer.nativeScene, PSIONIC_DARK_THEME)
      const md2 = createPsionicMarkdownRenderable(t2.renderer, s2, PSIONIC_DARK_THEME, {
        streaming: true,
        content: "\`\`\`math\\n\\\\frac{x+1}{"
      })
      t2.renderer.root.add(md2)
      await t2.renderOnce()
      const mathIncompleteIsCard = md2.getChildren()[0] instanceof BoxRenderable
      md2.content = "\`\`\`math\\n\\\\frac{x+1}{y-1}\\n\`\`\`"
      md2.streaming = false
      await t2.renderOnce()
      const mathCompletedIsScrollBox = md2.getChildren()[0] instanceof ScrollBoxRenderable
      const mathCompletedFrame = t2.captureCharFrame()
      s2.destroy()
      t2.renderer.destroy()
      await t2.renderer.closed

      // 3. Streaming incomplete mermaid fence -> falls back to code card, then upgrades cleanly on close
      const t3 = await createTestRenderer({ width: 84, height: 18, remote: true })
      const s3 = createPsionicSyntaxStyle(t3.renderer.nativeScene, PSIONIC_DARK_THEME)
      const md3 = createPsionicMarkdownRenderable(t3.renderer, s3, PSIONIC_DARK_THEME, {
        streaming: true,
        content: "\`\`\`mermaid\\nflowchart LR\\n  A -->"
      })
      t3.renderer.root.add(md3)
      await t3.renderOnce()
      const mermaidIncompleteIsCard = md3.getChildren()[0] instanceof BoxRenderable
      const mermaidIncompleteFrame = t3.captureCharFrame()
      md3.content = "\`\`\`mermaid\\nflowchart LR\\n  A[Start] --> B[Shipped]\\n\`\`\`"
      md3.streaming = false
      await t3.renderOnce()
      const mermaidCompletedFrame = t3.captureCharFrame()
      s3.destroy()
      t3.renderer.destroy()
      await t3.renderer.closed

      // 4. Narrow < 80-col viewport & MONO/ANSI themes degrade without overflow or panic
      const t4 = await createTestRenderer({ width: 58, height: 32, remote: true })
      const s4 = createPsionicSyntaxStyle(t4.renderer.nativeScene, MONO_PSIONIC_THEME)
      const md4 = createPsionicMarkdownRenderable(t4.renderer, s4, DARK_ANSI_PSIONIC_THEME, {
        streaming: false,
        content: [
          "\`\`\`mermaid",
          "flowchart LR",
          "  Step1[Parse Input] --> Step2[Layout Cells] --> Step3[Render Terminal]",
          "\`\`\`",
          "",
          "\`\`\`latex",
          "\\\\text{Start wide equation content that scrolls horizontally inside narrow viewport End}",
          "\`\`\`"
        ].join("\\n")
      })
      t4.renderer.root.add(md4)
      await t4.renderOnce()
      const flowNode = md4.getChildren()[0]
      const narrowFlowFitsWidth = flowNode instanceof TextRenderable && flowNode.scrollWidth <= 58
      const narrowFrame = t4.captureCharFrame()
      const narrowMonoHasNoCrash = narrowFrame.includes("Parse Input") && narrowFrame.includes("Render Terminal")
      s4.destroy()
      t4.renderer.destroy()
      await t4.renderer.closed

      console.log(JSON.stringify({
        proseFrame,
        mathIncompleteIsCard,
        mathCompletedIsScrollBox,
        mathCompletedFrame,
        mermaidIncompleteIsCard,
        mermaidIncompleteFrame,
        mermaidCompletedFrame,
        narrowFlowFitsWidth,
        narrowMonoHasNoCrash
      }))
    `)

    expect(result.proseFrame).toContain("Costs $10.00 to $25.00 ($100 and $200)")
    expect(result.proseFrame).toContain("$PATH and $HOME")
    expect(result.proseFrame).toContain("Inline E = mc² and a/b plus α + β.")
    expect(result.proseFrame).not.toContain("\\frac")

    expect(result.mathIncompleteIsCard).toBe(true)
    expect(result.mathCompletedIsScrollBox).toBe(true)
    expect(result.mathCompletedFrame).toContain("x + 1")
    expect(result.mathCompletedFrame).toContain("───────")
    expect(result.mathCompletedFrame).toContain("y - 1")
    expect(result.mathCompletedFrame).not.toContain("\\frac")

    expect(result.mermaidIncompleteIsCard).toBe(true)
    expect(result.mermaidIncompleteFrame).toContain("flowchart LR")
    expect(result.mermaidCompletedFrame).toContain("Start")
    expect(result.mermaidCompletedFrame).toContain("Shipped")
    expect(result.mermaidCompletedFrame).not.toContain("flowchart LR")

    expect(result.narrowFlowFitsWidth).toBe(true)
    expect(result.narrowMonoHasNoCrash).toBe(true)
  })
})
