import { execFileSync } from "node:child_process"
import path from "node:path"
import { describe, expect, it } from "vitest"
import {
  PSIONIC_DARK_THEME,
  LIGHT_PSIONIC_THEME,
  MONO_PSIONIC_THEME,
  VIRTUAL_DIFF_CHUNK_LINES,
  VIRTUAL_DIFF_MIN_LINES,
  WORD_DIFF_MAX_EDIT_RATIO,
  buildDiffRenderRows,
  buildInlineDiffFromPersistedDiff,
  buildInlineDiffFromToolArgs,
  buildStructuredInlineDiffFromToolArgs,
  buildUnifiedDiffHunks,
  classifyDiffLine,
  computeDiffTintPalette,
  computeMyersDiff,
  computeWordLevelDiff,
  createReadCodePreviewRenderable,
  detectDiffLanguage,
  extractPersistedToolDiffMetadata,
  formatDiffSummary,
  parseUnifiedGitDiffLines,
  resolveDiffViewMode,
  resolveReadTreeSitterFiletype,
  tokenizeLineForSyntax
} from "../src/index.ts"

describe("Wave 1C — Myers unified hunk diffing, word-level highlight & syntax tinting (R2-03)", () => {
  it("computes minimal Myers O(ND) edit scripts that reconstruct old and new arrays losslessly", () => {
    const cases: ReadonlyArray<readonly [ReadonlyArray<string>, ReadonlyArray<string>]> = [
      [[], []],
      [[], ["a", "b"]],
      [["a", "b"], []],
      [["a", "b", "c"], ["a", "b", "c"]],
      [["a", "b", "c"], ["a", "X", "c"]],
      [["a", "b", "c", "d", "e"], ["b", "c", "Y", "e", "f"]],
      [
        ["line1", "line2", "line3", "line4", "line5", "line6"],
        ["line1", "line2_mod", "line3", "line4", "inserted", "line5", "line6"]
      ]
    ]

    for (const [oldArr, newArr] of cases) {
      const ops = computeMyersDiff(oldArr, newArr)
      const reconstructedOld = ops.filter((o) => o.kind !== "add").map((o) => o.value)
      const reconstructedNew = ops.filter((o) => o.kind !== "del").map((o) => o.value)
      expect(reconstructedOld).toEqual(oldArr)
      expect(reconstructedNew).toEqual(newArr)
    }

    // Minimal edit distance for ["A", "B"] -> ["B", "C"] is 2 (del A, equal B, add C)
    const minimal = computeMyersDiff(["A", "B"], ["B", "C"])
    expect(minimal.map((o) => `${o.kind}:${o.value}`)).toEqual(["del:A", "equal:B", "add:C"])
  })

  it("groups Myers edits into unified hunks with 3 context lines and `...` hunk separators", () => {
    // 20-line file with changes at line 2 and line 19 -> 16 unchanged lines between them (> 6) -> 2 hunks
    const oldLines = Array.from({ length: 20 }, (_, i) => `const line${i + 1} = ${i + 1}`)
    const newLines = [...oldLines]
    newLines[1] = "const line2 = 200"
    newLines[18] = "const line19 = 1900"

    const result = buildUnifiedDiffHunks(oldLines, newLines)
    expect(result.addedLines).toBe(2)
    expect(result.removedLines).toBe(2)
    expect(result.summary).toBe("Added 2 lines, removed 2 lines")
    expect(result.hunks).toHaveLength(2)

    // Hunk 1: line 1 (1 context before), line 2 (del+add), lines 3-5 (3 context after)
    const hunk1 = result.hunks[0]!
    expect(hunk1.oldStart).toBe(1)
    expect(hunk1.oldCount).toBe(5)
    expect(hunk1.newStart).toBe(1)
    expect(hunk1.newCount).toBe(5)
    expect(hunk1.header).toBe("@@ -1,5 +1,5 @@")
    expect(hunk1.lines.map((l) => l.kind)).toEqual([
      "context",
      "del",
      "add",
      "context",
      "context",
      "context"
    ])
    expect(hunk1.lines[0]?.oldLineNumber).toBe(1)
    expect(hunk1.lines[0]?.newLineNumber).toBe(1)
    expect(hunk1.lines[1]?.oldLineNumber).toBe(2)
    expect(hunk1.lines[1]?.newLineNumber).toBeUndefined()
    expect(hunk1.lines[2]?.oldLineNumber).toBeUndefined()
    expect(hunk1.lines[2]?.newLineNumber).toBe(2)

    // Hunk 2: lines 16-18 (3 context before), line 19 (del+add), line 20 (1 context after)
    const hunk2 = result.hunks[1]!
    expect(hunk2.oldStart).toBe(16)
    expect(hunk2.oldCount).toBe(5)
    expect(hunk2.newStart).toBe(16)
    expect(hunk2.newCount).toBe(5)
    expect(hunk2.header).toBe("@@ -16,5 +16,5 @@")

    // Flattened inline diff emits `...` separator between non-contiguous hunks
    const structured = buildStructuredInlineDiffFromToolArgs(
      "edit",
      JSON.stringify({
        filePath: "src/example.ts",
        oldString: oldLines.join("\n"),
        newString: newLines.join("\n")
      })
    )
    expect(structured).toBeDefined()
    const separator = structured!.lines.find((l) => l.isHunkSeparator)
    expect(separator).toBeDefined()
    expect(separator?.kind).toBe("hunk")
    expect(separator?.text).toBe("...")

    // Edits separated by <= 6 unchanged lines (2 * 3 context) merge into a single hunk (no separator)
    const closeOld = Array.from({ length: 10 }, (_, i) => `row_${i + 1}`)
    const closeNew = [...closeOld]
    closeNew[1] = "row_2_changed"
    closeNew[8] = "row_9_changed" // lines 3..8 = 6 unchanged lines between them
    const merged = buildUnifiedDiffHunks(closeOld, closeNew)
    expect(merged.hunks).toHaveLength(1)
  })

  it("applies paired-line word-level intra-line highlight strictly when edit ratio < 0.4", () => {
    expect(WORD_DIFF_MAX_EDIT_RATIO).toBe(0.4)

    // Small change: ratio = (4 + 5) / (22 + 23) = 9 / 45 = 0.20 < 0.4 -> applied
    const small = computeWordLevelDiff("const timeoutMs = 5000", "const timeoutMs = 10000")
    expect(small.applied).toBe(true)
    expect(small.editRatio).toBeLessThan(0.4)
    expect(small.oldSegments.map((s) => s.text).join("")).toBe("const timeoutMs = 5000")
    expect(small.newSegments.map((s) => s.text).join("")).toBe("const timeoutMs = 10000")
    expect(small.oldSegments.filter((s) => s.changed).map((s) => s.text)).toEqual(["5000"])
    expect(small.newSegments.filter((s) => s.changed).map((s) => s.text)).toEqual(["10000"])

    // Heavy rewrite: completely different line -> editRatio >= 0.4 -> NOT applied
    const heavy = computeWordLevelDiff("const alpha = 1", "return fetchData(url)")
    expect(heavy.applied).toBe(false)
    expect(heavy.editRatio).toBeGreaterThanOrEqual(0.4)
    expect(heavy.oldSegments.every((s) => !s.changed)).toBe(true)
    expect(heavy.newSegments.every((s) => !s.changed)).toBe(true)

    // Exact boundary test: ratio = 0.40 is NOT < 0.4
    // "aaa bbb" (7) vs "aaa ccc" (7) -> changed = 3 + 3 = 6, total = 14 -> ratio = 6/14 = 0.428 >= 0.4
    const atOrAbove = computeWordLevelDiff("aaa bbb", "aaa ccc")
    expect(atOrAbove.editRatio).toBeGreaterThanOrEqual(0.4)
    expect(atOrAbove.applied).toBe(false)

    // Verify hunk builder attaches wordSegments ONLY to pairs below threshold
    const hunkResult = buildUnifiedDiffHunks(
      ["const retryCount = 3", "const alpha = 1"],
      ["const retryCount = 5", "return fetchData(url)"]
    )
    const lines = hunkResult.hunks[0]!.lines
    const delLines = lines.filter((l) => l.kind === "del")
    const addLines = lines.filter((l) => l.kind === "add")
    expect(delLines[0]?.wordSegments?.some((s) => s.changed)).toBe(true)
    expect(addLines[0]?.wordSegments?.some((s) => s.changed)).toBe(true)
    expect(delLines[1]?.wordSegments).toBeUndefined()
    expect(addLines[1]?.wordSegments).toBeUndefined()
  })

  it("formats diff summary headers with singular 'line' and plural 'lines' grammar", () => {
    expect(formatDiffSummary(1, 1)).toBe("Added 1 line, removed 1 line")
    expect(formatDiffSummary(1, 4)).toBe("Added 1 line, removed 4 lines")
    expect(formatDiffSummary(5, 1)).toBe("Added 5 lines, removed 1 line")
    expect(formatDiffSummary(12, 7)).toBe("Added 12 lines, removed 7 lines")
    expect(formatDiffSummary(1, 0)).toBe("Added 1 line")
    expect(formatDiffSummary(3, 0)).toBe("Added 3 lines")
    expect(formatDiffSummary(0, 1)).toBe("Removed 1 line")
    expect(formatDiffSummary(0, 2)).toBe("Removed 2 lines")
    expect(formatDiffSummary(0, 0)).toBe("No changes")
    expect(formatDiffSummary(3, 0, { alwaysIncludeZero: true })).toBe(
      "Added 3 lines, removed 0 lines"
    )
  })

  it("builds right-aligned selectable:false line-number gutters, markers, and syntax-tinted StyledText rows", () => {
    const structured = buildStructuredInlineDiffFromToolArgs(
      "edit",
      JSON.stringify({
        filePath: "src/worker.ts",
        startLine: 98,
        oldString: [
          "export async function runWorker(limit: number) {",
          "  const retries = 3 // retry cap",
          "  return execute(limit, retries)",
          "}"
        ].join("\n"),
        newString: [
          "export async function runWorker(limit: number) {",
          "  const retries = 5 // retry cap",
          "  return execute(limit, retries)",
          "}"
        ].join("\n")
      })
    )
    expect(structured).toBeDefined()
    expect(structured!.language).toBe("typescript")
    expect(structured!.summary).toBe("Added 1 line, removed 1 line")

    const plan = buildDiffRenderRows(structured!.lines, PSIONIC_DARK_THEME, {
      showSummary: true,
      addedLines: structured!.addedLines,
      removedLines: structured!.removedLines,
      filePath: structured!.filePath
    })

    // Summary row present with bold counts
    expect(plan.summaryRow?.contentText).toBe("Added 1 line, removed 1 line")
    expect(plan.summaryRow?.contentStyled.chunks.map((c) => c.text).join("")).toBe(
      "Added 1 line, removed 1 line"
    )

    // 3-digit line numbers (98..101) produce right-aligned 3-char old & new columns
    expect(plan.gutterLayout.showLineNumbers).toBe(true)
    expect(plan.gutterLayout.oldColWidth).toBe(3)
    expect(plan.gutterLayout.newColWidth).toBe(3)

    // Every gutter & marker is strictly selectable: false while code lines are selectable: true
    for (const row of plan.rows) {
      expect(row.gutterSelectable).toBe(false)
      expect(row.markerSelectable).toBe(false)
      expect(row.contentSelectable).toBe(true)
    }

    // Line 98 context has both old & new numbers right-aligned
    expect(plan.rows[0]?.gutterText).toBe(" 98  98 ")
    expect(plan.rows[0]?.markerText).toBe("  ")
    // Line 99 del has old number only
    expect(plan.rows[1]?.gutterText).toBe(" 99     ")
    expect(plan.rows[1]?.markerText).toBe("- ")
    expect(plan.rows[1]?.hasWordHighlight).toBe(true)
    // Line 99 add has new number only
    expect(plan.rows[2]?.gutterText).toBe("     99 ")
    expect(plan.rows[2]?.markerText).toBe("+ ")
    expect(plan.rows[2]?.hasWordHighlight).toBe(true)
    // Line 100 context has 3-digit numbers aligned
    expect(plan.rows[3]?.gutterText).toBe("100 100 ")

    // Syntax tinting produces multiple styled chunks (keyword, identifier, operator, number, comment)
    const addChunks = plan.rows[2]!.contentStyled.chunks
    expect(addChunks.length).toBeGreaterThanOrEqual(4)
    expect(addChunks.map((c) => c.text).join("")).toBe("  const retries = 5 // retry cap")

    // Changed token ("5") carries bold attribute + distinct word highlight bg vs unchanged line bg
    const changedChunk = addChunks.find((c) => c.text === "5")
    const unchangedChunk = addChunks.find((c) => c.text === "const")
    expect(changedChunk).toBeDefined()
    expect(unchangedChunk).toBeDefined()
    expect(changedChunk?.attributes).toBe(1) // bold
    expect(changedChunk?.bg).toBeDefined()
    expect(unchangedChunk?.bg).toBeDefined()
    expect(changedChunk?.bg?.toInts()).not.toEqual(unchangedChunk?.bg?.toInts())

    // Theme tint palette works cleanly on Dark, Light, and Mono themes
    const darkPalette = computeDiffTintPalette(PSIONIC_DARK_THEME)
    const lightPalette = computeDiffTintPalette(LIGHT_PSIONIC_THEME)
    const monoPalette = computeDiffTintPalette(MONO_PSIONIC_THEME)
    expect(darkPalette.isLight).toBe(false)
    expect(darkPalette.addLineBg).toBeDefined()
    expect(darkPalette.addWordBg).toBeDefined()
    expect(lightPalette.isLight).toBe(true)
    expect(lightPalette.delLineBg).toBeDefined()
    expect(monoPalette.isMono).toBe(true)
    expect(monoPalette.addLineBg).toBeUndefined()
  })

  it("detects languages and tokenizes syntax losslessly across TypeScript, Python, Rust, and JSON", () => {
    expect(detectDiffLanguage("src/app.tsx")).toBe("typescript")
    expect(detectDiffLanguage("scripts/train.py")).toBe("python")
    expect(detectDiffLanguage("crates/core/src/lib.rs")).toBe("rust")
    expect(detectDiffLanguage("package.json")).toBe("json")
    expect(detectDiffLanguage("runtime/pay/wallet.coax")).toBe("coax")
    expect(detectDiffLanguage("README.md")).toBe("markdown")
    expect(detectDiffLanguage("Makefile")).toBe("bash")

    const tsTokens = tokenizeLineForSyntax('export const x: number = foo("hi") // note', "typescript")
    expect(tsTokens.map((t) => t.text).join("")).toBe('export const x: number = foo("hi") // note')
    expect(tsTokens.some((t) => t.role === "keyword" && t.text.includes("export"))).toBe(true)
    expect(tsTokens.some((t) => t.role === "type" && t.text === "number")).toBe(true)
    expect(tsTokens.some((t) => t.role === "fn" && t.text === "foo")).toBe(true)
    expect(tsTokens.some((t) => t.role === "string" && t.text === '"hi"')).toBe(true)
    expect(tsTokens.some((t) => t.role === "comment" && t.text === "// note")).toBe(true)

    const pyTokens = tokenizeLineForSyntax("def calc(x): return x + 42 # sum", "python")
    expect(pyTokens.map((t) => t.text).join("")).toBe("def calc(x): return x + 42 # sum")
    expect(pyTokens.some((t) => t.role === "keyword" && t.text === "def")).toBe(true)
    expect(pyTokens.some((t) => t.role === "number" && t.text === "42")).toBe(true)
    expect(pyTokens.some((t) => t.role === "comment" && t.text === "# sum")).toBe(true)

    const jsonTokens = tokenizeLineForSyntax('  "enabled": true', "json")
    expect(jsonTokens.map((t) => t.text).join("")).toBe('  "enabled": true')
    expect(jsonTokens.some((t) => t.role === "property" && t.text === '"enabled"')).toBe(true)
    expect(jsonTokens.some((t) => t.role === "keyword" && t.text === "true")).toBe(true)
  })

  it("parses unified git diff lines with line numbers, language detection, and paired word highlights", () => {
    const rawGitDiff = [
      "diff --git a/src/config.ts b/src/config.ts",
      "index 1111111..2222222 100644",
      "--- a/src/config.ts",
      "+++ b/src/config.ts",
      "@@ -10,3 +10,3 @@ export function loadConfig() {",
      " const host = '127.0.0.1'",
      "-const port = 8090",
      "+const port = 8093",
      " return { host, port }"
    ]
    const parsed = parseUnifiedGitDiffLines(rawGitDiff)
    expect(parsed[0]?.kind).toBe("file")
    expect(parsed[4]?.kind).toBe("hunk")
    expect(parsed[5]).toMatchObject({ kind: "context", oldLineNumber: 10, newLineNumber: 10 })
    expect(parsed[6]).toMatchObject({
      kind: "del",
      oldLineNumber: 11,
      language: "typescript"
    })
    expect(parsed[7]).toMatchObject({
      kind: "add",
      newLineNumber: 11,
      language: "typescript"
    })
    expect(parsed[6]?.wordSegments?.filter((s) => s.changed).map((s) => s.text)).toEqual(["8090"])
    expect(parsed[7]?.wordSegments?.filter((s) => s.changed).map((s) => s.text)).toEqual(["8093"])
    expect(parsed[8]).toMatchObject({ kind: "context", oldLineNumber: 12, newLineNumber: 12 })

    // Single-line classification remains backward compatible
    expect(classifyDiffLine("+++ b/a.ts").kind).toBe("file")
    expect(classifyDiffLine("@@ -1,1 +1,1 @@").kind).toBe("hunk")
    expect(classifyDiffLine("+x").kind).toBe("add")
    expect(classifyDiffLine("-x").kind).toBe("del")
    expect(classifyDiffLine(" x").kind).toBe("context")
  })

  it("reconstructs full inline diff with word highlights and separators from PersistedToolDiffMetadata", () => {
    const oldLines = Array.from({ length: 18 }, (_, i) => `const v${i + 1} = ${i + 1}`)
    const newLines = [...oldLines]
    newLines[0] = "const v1 = 10"
    newLines[17] = "const v18 = 180"

    const persisted = extractPersistedToolDiffMetadata(
      "edit",
      JSON.stringify({
        file_path: "src/math.ts",
        old_string: oldLines.join("\n"),
        new_string: newLines.join("\n")
      })
    )
    expect(persisted).toBeDefined()
    expect(persisted!.hunks).toHaveLength(2)

    const hydrated = buildInlineDiffFromPersistedDiff(persisted!)
    expect(hydrated.filePath).toBe("src/math.ts")
    expect(hydrated.language).toBe("typescript")
    expect(hydrated.summary).toBe("Added 2 lines, removed 2 lines")
    expect(hydrated.lines.some((l) => l.isHunkSeparator && l.text === "...")).toBe(true)
    const firstAdd = hydrated.lines.find((l) => l.kind === "add")
    expect(firstAdd?.wordSegments?.some((s) => s.changed && s.text === "10")).toBe(true)

    // Backward-compatible buildInlineDiffFromToolArgs also supports write & snake_case edit
    const writeLines = buildInlineDiffFromToolArgs(
      "write",
      JSON.stringify({ filePath: "hello.py", content: "def main():\n    return 1\n" })
    )
    expect(writeLines.length).toBe(3)
    expect(writeLines[0]).toMatchObject({ kind: "add", newLineNumber: 1, language: "python" })
  })

  it("renders native @opentui/core@0.9.18 DiffRenderable hunks, split view > 120 cols, and 3,000+ line VirtualPatchDiff in createTestRenderer (Bun)", () => {
    const pkgDir = path.resolve(import.meta.dirname, "..")
    const smokeScript = `
      import { CodeRenderable, DiffRenderable, LineNumberRenderable, destroyTreeSitterClient } from "@opentui/core"
      import { createTestRenderer } from "@opentui/core/testing"
      import {
        PSIONIC_DARK_THEME,
        buildStructuredInlineDiffFromToolArgs,
        createDiffBlockRenderable,
        createPatchDiffRenderable
      } from "./src/index.ts"

      const setup = await createTestRenderer({ width: 90, height: 28 })
      try {
        const { renderer } = setup
        const oldLines = Array.from({ length: 16 }, (_, i) => "const v" + (i + 1) + " = " + (i + 1))
        const newLines = [...oldLines]
        newLines[1] = "const v2 = 222"
        newLines[14] = "const v15 = 1555"

        const diff = buildStructuredInlineDiffFromToolArgs("edit", JSON.stringify({
          filePath: "src/sample.ts",
          startLine: 40,
          oldString: oldLines.join("\\n"),
          newString: newLines.join("\\n")
        }))
        if (!diff) throw new Error("expected structured diff")

        const block = createDiffBlockRenderable(renderer, PSIONIC_DARK_THEME, diff.lines, {
          indentLeft: 2,
          showSummary: true,
          addedLines: diff.addedLines,
          removedLines: diff.removedLines,
          filePath: diff.filePath
        })
        renderer.root.add(block)
        await setup.renderOnce()

        const mountedDiffs = block.virtualDiff?.getMountedDiffNodes() ?? []
        if (mountedDiffs.length !== 2) throw new Error("expected 2 native DiffRenderable hunks, got " + mountedDiffs.length)
        let checkedSides = 0
        let checkedCodes = 0
        for (const diffNode of mountedDiffs) {
          if (!(diffNode instanceof DiffRenderable)) throw new Error("expected DiffRenderable")
          if (diffNode.view !== "unified") throw new Error("expected unified view at width 90")
          for (const side of diffNode.getChildren()) {
            if (side instanceof LineNumberRenderable) {
              checkedSides += 1
              for (const sub of side.getChildren()) {
                if (sub instanceof CodeRenderable) checkedCodes += 1
              }
            }
          }
        }
        const frame = setup.captureCharFrame()
        if (!frame.includes("Added 2 lines, removed 2 lines")) {
          throw new Error("missing summary header in rendered frame: " + frame)
        }
        if (!frame.includes("...")) {
          throw new Error("missing hunk separator in rendered frame")
        }
        if (!frame.includes("41") || !frame.includes("222")) {
          throw new Error("missing startLine-shifted line number or diff content: " + frame)
        }

        // Wide (> 120 cols) automatically selects split mode with 2 LineNumberRenderable sides
        const splitBlock = createDiffBlockRenderable(renderer, PSIONIC_DARK_THEME, diff.lines, {
          viewportWidth: 140,
          filePath: diff.filePath
        })
        const firstSplit = splitBlock.virtualDiff?.getMountedDiffNodes()[0]
        if (!firstSplit || firstSplit.view !== "split" || firstSplit.getChildren().length !== 2) {
          throw new Error("expected split DiffRenderable with 2 sides when width > 120")
        }

        // 3,200-line patch engages 128-line VirtualPatchDiff chunking (only visible window mounted)
        const hugeAdded = Array.from({ length: 3200 }, (_, i) => "+export const item_" + i + " = " + i).join("\\n")
        const hugePatch = "--- a/src/huge.ts\\n+++ b/src/huge.ts\\n@@ -0,0 +1,3200 @@\\n" + hugeAdded
        const virtualBlock = createPatchDiffRenderable(renderer, PSIONIC_DARK_THEME, hugePatch, {
          filePath: "src/huge.ts",
          scrollOffset: 0,
          viewportLines: 24
        })
        const mountedCount = virtualBlock.virtualDiff?.getMountedDiffNodes().length ?? 0
        if (!virtualBlock.virtualDiff?.isVirtualized || virtualBlock.virtualDiff.chunkCount !== 25 || mountedCount > 4) {
          throw new Error("expected virtualized 25 chunks with <= 4 mounted, got " + mountedCount)
        }
        virtualBlock.virtualDiff.dispose()
        splitBlock.virtualDiff?.dispose()
        block.virtualDiff?.dispose()

        console.log(JSON.stringify({ ok: true, checkedSides, checkedCodes, mountedCount }))
      } finally {
        setup.renderer.destroy()
        await destroyTreeSitterClient().catch(() => {})
      }
    `
    const out = execFileSync("bun", ["-e", smokeScript], {
      cwd: pkgDir,
      encoding: "utf8",
      timeout: 15_000
    }).trim()
    const parsed = JSON.parse(out.split("\n").pop() ?? "{}") as {
      ok?: boolean
      checkedSides?: number
      checkedCodes?: number
      mountedCount?: number
    }
    expect(parsed.ok).toBe(true)
    expect(parsed.checkedSides).toBe(2)
    expect(parsed.checkedCodes).toBe(2)
    expect(parsed.mountedCount).toBeLessThanOrEqual(4)
  })

  it("resolves tree-sitter Read filetypes, guards headless fallback, and renders CodeRenderable + non-selectable LineNumberRenderable (GB-06)", () => {
    expect(VIRTUAL_DIFF_MIN_LINES).toBe(3000)
    expect(VIRTUAL_DIFF_CHUNK_LINES).toBe(128)
    expect(resolveDiffViewMode("auto", 120)).toBe("unified")
    expect(resolveDiffViewMode("auto", 121)).toBe("split")

    expect(resolveReadTreeSitterFiletype("src/app.ts")).toBe("typescript")
    expect(resolveReadTreeSitterFiletype("src/view.tsx")).toBe("tsx")
    expect(resolveReadTreeSitterFiletype("src/view.jsx")).toBe("jsx")
    expect(resolveReadTreeSitterFiletype("scripts/run.py")).toBe("python")
    expect(resolveReadTreeSitterFiletype("crates/lib.rs")).toBe("rust")
    expect(resolveReadTreeSitterFiletype("cmd/main.go")).toBe("go")
    expect(resolveReadTreeSitterFiletype("config.json")).toBe("json")
    expect(resolveReadTreeSitterFiletype("deploy.yaml")).toBe("yaml")
    expect(resolveReadTreeSitterFiletype("Cargo.toml")).toBe("toml")
    expect(resolveReadTreeSitterFiletype("build.sh")).toBe("bash")
    expect(resolveReadTreeSitterFiletype("main.c")).toBe("c")
    expect(resolveReadTreeSitterFiletype("main.cpp")).toBe("cpp")
    expect(resolveReadTreeSitterFiletype("styles.css")).toBe("css")
    expect(resolveReadTreeSitterFiletype("index.html")).toBe("html")
    expect(resolveReadTreeSitterFiletype("App.swift")).toBe("swift")
    expect(resolveReadTreeSitterFiletype("README.md")).toBe("markdown")
    expect(resolveReadTreeSitterFiletype("schema.sql")).toBe("sql")
    expect(resolveReadTreeSitterFiletype("runtime/pay.coax")).toBeUndefined()
    expect(resolveReadTreeSitterFiletype("notes.txt")).toBeUndefined()
    expect(resolveReadTreeSitterFiletype(undefined)).toBeUndefined()

    // Safe fallback when renderer is missing / headless or filetype is unsupported
    expect(
      createReadCodePreviewRenderable(
        {} as Parameters<typeof createReadCodePreviewRenderable>[0],
        PSIONIC_DARK_THEME,
        { content: "const x = 1", filePath: "a.ts", filetype: "typescript", startLine: 1 }
      )
    ).toBeUndefined()
    expect(
      createReadCodePreviewRenderable(
        {} as Parameters<typeof createReadCodePreviewRenderable>[0],
        PSIONIC_DARK_THEME,
        { content: "hello", filePath: "notes.txt", filetype: undefined, startLine: 1 }
      )
    ).toBeUndefined()

    const pkgDir = path.resolve(import.meta.dirname, "..")
    const smokeScript = `
      import { CodeRenderable, LineNumberRenderable, destroyTreeSitterClient } from "@opentui/core"
      import { createTestRenderer } from "@opentui/core/testing"
      import {
        LIGHT_PSIONIC_THEME,
        MONO_PSIONIC_THEME,
        PSIONIC_DARK_THEME,
        createReadCodePreviewRenderable
      } from "./src/index.ts"

      const setup = await createTestRenderer({ width: 80, height: 20 })
      try {
        const { renderer } = setup
        const preview = {
          content: "export const port = 8093\\nexport const host = \\"127.0.0.1\\"\\nreturn { port, host }",
          filePath: "src/server.ts",
          filetype: "typescript",
          startLine: 25
        }

        const darkBox = createReadCodePreviewRenderable(renderer, PSIONIC_DARK_THEME, preview, { indentLeft: 5 })
        if (!darkBox) throw new Error("expected BoxRenderable for supported typescript filetype")
        const lineNum = darkBox.getChildren().find((c) => c instanceof LineNumberRenderable)
        if (!lineNum) throw new Error("expected LineNumberRenderable child")
        const children = lineNum.getChildren()
        const codeNode = children.find((c) => c instanceof CodeRenderable)
        const gutterNode = children.find((c) => !(c instanceof CodeRenderable))
        if (!codeNode) throw new Error("expected CodeRenderable target inside LineNumberRenderable")
        if (!gutterNode) throw new Error("expected gutter renderable inside LineNumberRenderable")
        if (gutterNode.selectable !== false) throw new Error("expected gutter to be non-selectable")
        if (lineNum.lineNumberOffset !== 24) throw new Error("expected lineNumberOffset 24, got " + lineNum.lineNumberOffset)

        renderer.root.add(darkBox)
        await setup.renderOnce()
        const frame = setup.captureCharFrame()
        if (!frame.includes("25") || !frame.includes("26") || !frame.includes("port = 8093")) {
          throw new Error("missing line numbers or code in rendered frame: " + frame)
        }

        // Suppress decorative bg omits opaque background (transparent alpha === 0)
        const lightSuppressed = createReadCodePreviewRenderable(renderer, LIGHT_PSIONIC_THEME, preview, {
          suppressDecorativeBg: true
        })
        if (!lightSuppressed) throw new Error("expected BoxRenderable with suppressDecorativeBg")
        const lightLineNum = lightSuppressed.getChildren().find((c) => c instanceof LineNumberRenderable)
        if (!lightLineNum || lightLineNum.bg.a !== 0) {
          throw new Error("expected transparent bg when suppressDecorativeBg is true, got alpha " + lightLineNum?.bg.a)
        }

        // Non-suppressed light theme applies theme.surface.code bg (alpha > 0)
        const lightNormal = createReadCodePreviewRenderable(renderer, LIGHT_PSIONIC_THEME, preview)
        const lightNormalLn = lightNormal?.getChildren().find((c) => c instanceof LineNumberRenderable)
        if (!lightNormalLn || lightNormalLn.bg.a === 0) {
          throw new Error("expected opaque theme.surface.code bg when not suppressed")
        }

        // Mono theme omits opaque bg automatically
        const monoBox = createReadCodePreviewRenderable(renderer, MONO_PSIONIC_THEME, preview)
        const monoLn = monoBox?.getChildren().find((c) => c instanceof LineNumberRenderable)
        if (!monoLn || monoLn.bg.a !== 0) {
          throw new Error("expected transparent bg for mono theme, got alpha " + monoLn?.bg.a)
        }

        // Unsupported filetype returns undefined cleanly
        const unsupported = createReadCodePreviewRenderable(renderer, PSIONIC_DARK_THEME, {
          content: "fn main() {}",
          filePath: "app.coax",
          filetype: undefined,
          startLine: 1
        })
        if (unsupported !== undefined) throw new Error("expected undefined for unsupported filetype")

        darkBox.destroyRecursively()
        lightSuppressed.destroyRecursively()
        lightNormal?.destroyRecursively()
        monoBox?.destroyRecursively()

        console.log(JSON.stringify({ ok: true, gutterSelectable: gutterNode.selectable, offset: lineNum.lineNumberOffset }))
      } finally {
        setup.renderer.destroy()
        await destroyTreeSitterClient().catch(() => {})
      }
    `
    const out = execFileSync("bun", ["-e", smokeScript], {
      cwd: pkgDir,
      encoding: "utf8",
      timeout: 15_000
    }).trim()
    const parsed = JSON.parse(out.split("\n").pop() ?? "{}") as {
      ok?: boolean
      gutterSelectable?: boolean
      offset?: number
    }
    expect(parsed.ok).toBe(true)
    expect(parsed.gutterSelectable).toBe(false)
    expect(parsed.offset).toBe(24)
  })
})
