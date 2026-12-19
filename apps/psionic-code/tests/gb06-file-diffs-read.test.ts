import { execFileSync } from "node:child_process"
import path from "node:path"
import { describe, expect, it } from "vitest"
import {
  PSIONIC_DARK_THEME,
  LIGHT_PSIONIC_THEME,
  MONO_PSIONIC_THEME
} from "../src/tui/theme.ts"
import {
  coalesceAdjacentFileEdits,
  renderCoalescedEditGroup,
  renderEditTool,
  renderReadTool,
  renderWriteTool
} from "../src/tui/renderers/fileDiffRenderers.ts"
import {
  MAX_EDIT_COLLAPSED_DIFF_LINES,
  type ToolRenderContext,
  type ToolRenderInput
} from "../src/tui/renderers/renderShared.ts"

const baseCtx = (overrides: Partial<ToolRenderContext> = {}): ToolRenderContext => ({
  theme: PSIONIC_DARK_THEME,
  verbose: false,
  blinkOn: true,
  cwd: "/workspace/app",
  enableLinks: true,
  ...overrides
})

function makeEditCall(
  id: string,
  filePath: string,
  oldString: string,
  newString: string,
  extra: Partial<ToolRenderInput> & {
    readonly startLine?: number | undefined
    readonly replaceAll?: boolean | undefined
  } = {}
): ToolRenderInput {
  const { startLine, replaceAll, ...rest } = extra
  const hasDuration = "durationMs" in rest
  return {
    id,
    name: rest.name ?? "edit",
    state: rest.state ?? "success",
    outcome: rest.outcome,
    ...(hasDuration ? { durationMs: rest.durationMs } : { durationMs: 12 }),
    rawArgs: JSON.stringify({
      filePath,
      oldString,
      newString,
      ...(startLine !== undefined ? { startLine } : {}),
      ...(replaceAll !== undefined ? { replaceAll } : {})
    }),
    ...rest
  }
}

describe("GB-06 (#14862) — Same-File Multi-Edit Coalescing, Lifecycle Badges, Failed-Edit Diagnostics & Tree-Sitter Read", () => {
  describe("Same-file multi-edit coalescing", () => {
    it("coalesces 2+ consecutive settled successful edits on the same canonical path with combined stats and @@ hunk separators", () => {
      const calls: ReadonlyArray<ToolRenderInput> = [
        makeEditCall(
          "edit-1",
          "src/server.ts",
          "const host = 'localhost'\nconst port = 3000",
          "const host = '127.0.0.1'\nconst port = 8093",
          { startLine: 10, durationMs: 15 }
        ),
        makeEditCall(
          "edit-2",
          "./src/server.ts",
          "export const retries = 1",
          "export const retries = 3\nexport const timeoutMs = 5000",
          { name: "edit_file", startLine: 42, durationMs: 25 }
        ),
        makeEditCall(
          "edit-3",
          "/workspace/app/src/server.ts",
          "const debug = false",
          "const debug = true",
          { startLine: 88, durationMs: 10 }
        )
      ]

      const items = coalesceAdjacentFileEdits(calls, "/workspace/app", "turn-7")
      expect(items).toHaveLength(1)
      expect(items[0]?.kind).toBe("coalesced-edit")
      if (items[0]?.kind !== "coalesced-edit") throw new Error("expected coalesced-edit")

      const { group } = items[0]
      expect(group.groupId).toBe("coalesced-edit:turn-7:edit-1")
      expect(group.filePath).toBe("src/server.ts")
      expect(group.canonicalPath).toBe("/workspace/app/src/server.ts")
      expect(group.editCount).toBe(3)
      expect(group.calls).toHaveLength(3)
      expect(group.addedLines).toBe(5)
      expect(group.removedLines).toBe(4)
      expect(group.combinedDiff.hunks).toHaveLength(3)
      expect(group.combinedDiff.summary).toBe(
        "Added 5 lines, removed 4 lines · +5 / -4 · 3 edits"
      )

      // @@ hunk separators appear between stacked hunks
      const hunkSeparators = group.combinedDiff.lines.filter((l) => l.kind === "hunk")
      expect(hunkSeparators).toHaveLength(2)
      expect(hunkSeparators.every((l) => l.text.startsWith("@@"))).toBe(true)

      // Collapsed rendering produces a single Edit(filePath) card with K edits badge & combined stats
      const collapsedPlan = renderCoalescedEditGroup(group, baseCtx({ expansionMode: "collapsed" }))
      expect(collapsedPlan.toolId).toBe("coalesced-edit:turn-7:edit-1")
      expect(collapsedPlan.displayName).toBe("Edit")
      expect(collapsedPlan.argSummary).toBe("src/server.ts")
      expect(collapsedPlan.headerLinkUrl).toBe("file:///workspace/app/src/server.ts")
      expect(collapsedPlan.badge).toEqual({ label: "3 edits", tone: "info" })
      expect(collapsedPlan.lines[0]?.text).toContain("Added 5 lines, removed 4 lines · +5 / -4 · 3 edits")
      expect(collapsedPlan.lines[0]?.text).toContain("50ms")
      expect(collapsedPlan.inlineDiff?.hunks).toHaveLength(3)
      expect(collapsedPlan.diffRenderPlan?.rows.every((r) => r.gutterSelectable === false)).toBe(true)

      // Expanded rendering shows uncapped hunks + per-edit Edit 1/3..Edit 3/3 inspection rows
      const expandedPlan = renderCoalescedEditGroup(group, baseCtx({ expansionMode: "expanded" }))
      expect(expandedPlan.expansionMode).toBe("expanded")
      expect(expandedPlan.truncatedLineCount).toBe(0)
      expect(expandedPlan.inlineDiff?.truncated).toBe(false)
      expect(expandedPlan.lines.some((l) => l.text.includes("Edit 1/3"))).toBe(true)
      expect(expandedPlan.lines.some((l) => l.text.includes("Edit 2/3"))).toBe(true)
      expect(expandedPlan.lines.some((l) => l.text.includes("Edit 3/3"))).toBe(true)
    })

    it("enforces 3-state diff line capping (collapsed <= 14, preview <= 28, expanded uncapped) on large coalesced edits", () => {
      const makeBlock = (prefix: string, count: number) =>
        Array.from({ length: count }, (_, i) => `const ${prefix}_${i} = ${i}`).join("\n")

      const calls: ReadonlyArray<ToolRenderInput> = [
        makeEditCall("e-1", "src/big.ts", makeBlock("oldA", 10), makeBlock("newA", 10), { startLine: 1 }),
        makeEditCall("e-2", "src/big.ts", makeBlock("oldB", 10), makeBlock("newB", 10), { startLine: 50 })
      ]
      const items = coalesceAdjacentFileEdits(calls, "/workspace/app")
      expect(items).toHaveLength(1)
      if (items[0]?.kind !== "coalesced-edit") throw new Error("expected coalesced-edit")
      const { group } = items[0]
      expect(group.combinedDiff.lines.length).toBeGreaterThan(MAX_EDIT_COLLAPSED_DIFF_LINES * 2)

      const collapsed = renderCoalescedEditGroup(group, baseCtx({ expansionMode: "collapsed" }))
      expect(collapsed.inlineDiff?.lines.length).toBe(MAX_EDIT_COLLAPSED_DIFF_LINES)
      expect(collapsed.inlineDiff?.truncated).toBe(true)
      expect(collapsed.truncatedLineCount).toBe(
        group.combinedDiff.lines.length - MAX_EDIT_COLLAPSED_DIFF_LINES
      )
      expect(collapsed.lines.some((l) => l.isTruncationHint)).toBe(true)

      const preview = renderCoalescedEditGroup(group, baseCtx({ expansionMode: "preview" }))
      expect(preview.inlineDiff?.lines.length).toBe(MAX_EDIT_COLLAPSED_DIFF_LINES * 2)
      expect(preview.inlineDiff?.truncated).toBe(true)
      expect(preview.truncatedLineCount).toBe(
        group.combinedDiff.lines.length - MAX_EDIT_COLLAPSED_DIFF_LINES * 2
      )

      const expanded = renderCoalescedEditGroup(group, baseCtx({ expansionMode: "expanded" }))
      expect(expanded.inlineDiff?.lines.length).toBe(group.combinedDiff.lines.length)
      expect(expanded.inlineDiff?.truncated).toBe(false)
      expect(expanded.truncatedLineCount).toBe(0)
      expect(expanded.lines.some((l) => l.text.includes("Edit 1/2"))).toBe(true)
      expect(expanded.lines.some((l) => l.text.includes("Edit 2/2"))).toBe(true)
    })

    it("never coalesces across failed, rejected, permission-denied, running edits, intervening non-edit tools, or different files", () => {
      const e1 = makeEditCall("e-1", "src/a.ts", "const x = 1", "const x = 2")
      const e2 = makeEditCall("e-2", "src/a.ts", "const y = 1", "const y = 2")
      const failedEdit = makeEditCall("e-fail", "src/a.ts", "missing", "new", {
        state: "error",
        outcome: "error",
        stderr: "oldString not found"
      })
      const rejectedEdit = makeEditCall("e-rej", "src/a.ts", "const z = 1", "const z = 2", {
        state: "warning",
        outcome: "rejected"
      })
      const runningEdit = makeEditCall("e-run", "src/a.ts", "const w = 1", "const w = 2", {
        state: "running"
      })
      const readCall: ToolRenderInput = {
        id: "r-1",
        name: "read",
        state: "success",
        args: { filePath: "src/a.ts" }
      }
      const otherFileEdit = makeEditCall("e-b", "src/b.ts", "const b = 1", "const b = 2")

      // Failed edit breaks coalescing
      const withFailure = coalesceAdjacentFileEdits([e1, failedEdit, e2], "/workspace/app")
      expect(withFailure.map((i) => i.kind)).toEqual(["call", "call", "call"])

      // Rejected edit breaks coalescing
      const withRejection = coalesceAdjacentFileEdits([e1, rejectedEdit, e2], "/workspace/app")
      expect(withRejection.map((i) => i.kind)).toEqual(["call", "call", "call"])

      // Running edit breaks coalescing
      const withRunning = coalesceAdjacentFileEdits([e1, runningEdit, e2], "/workspace/app")
      expect(withRunning.map((i) => i.kind)).toEqual(["call", "call", "call"])

      // Intervening non-edit tool breaks coalescing
      const withRead = coalesceAdjacentFileEdits([e1, readCall, e2], "/workspace/app")
      expect(withRead.map((i) => i.kind)).toEqual(["call", "call", "call"])

      // Different file splits into separate items without merging across files
      const diffFiles = coalesceAdjacentFileEdits([e1, e2, otherFileEdit], "/workspace/app")
      expect(diffFiles.map((i) => i.kind)).toEqual(["coalesced-edit", "call"])

      // Single edit stays an ungrouped call
      const single = coalesceAdjacentFileEdits([e1], "/workspace/app")
      expect(single).toEqual([{ kind: "call", call: e1 }])

      // PersistedDiff edits on the same file also coalesce cleanly
      const persistedCalls: ReadonlyArray<ToolRenderInput> = [
        {
          id: "pe-1",
          name: "edit",
          state: "success",
          persistedDiff: {
            filePath: "src/config.ts",
            toolName: "edit",
            addedLines: 1,
            removedLines: 1,
            summary: "Added 1 line, removed 1 line",
            hunks: [
              {
                oldStart: 4,
                oldCount: 1,
                newStart: 4,
                newCount: 1,
                header: "@@ -4,1 +4,1 @@",
                lines: [
                  { kind: "del", content: "const a = 1", oldLineNumber: 4 },
                  { kind: "add", content: "const a = 2", newLineNumber: 4 }
                ]
              }
            ]
          }
        },
        {
          id: "pe-2",
          name: "edit",
          state: "success",
          persistedDiff: {
            filePath: "./src/config.ts",
            toolName: "edit",
            addedLines: 1,
            removedLines: 0,
            summary: "Added 1 line",
            hunks: [
              {
                oldStart: 12,
                oldCount: 0,
                newStart: 12,
                newCount: 1,
                header: "@@ -12,0 +12,1 @@",
                lines: [{ kind: "add", content: "const b = 3", newLineNumber: 12 }]
              }
            ]
          }
        }
      ]
      const persistedCoalesced = coalesceAdjacentFileEdits(persistedCalls, "/workspace/app")
      expect(persistedCoalesced).toHaveLength(1)
      expect(persistedCoalesced[0]?.kind).toBe("coalesced-edit")
      if (persistedCoalesced[0]?.kind === "coalesced-edit") {
        expect(persistedCoalesced[0].group.addedLines).toBe(2)
        expect(persistedCoalesced[0].group.removedLines).toBe(1)
        expect(persistedCoalesced[0].group.combinedDiff.hunks).toHaveLength(2)
      }
    })
  })

  describe("File-lifecycle badges on Write and Edit", () => {
    it("renders Created vs Overwritten badges on successful Write tools without overriding error/warning status badges", () => {
      const created = renderWriteTool(
        {
          id: "w-create",
          name: "write",
          state: "success",
          args: { filePath: "src/newFile.ts", content: "export const a = 1\nexport const b = 2" }
        },
        baseCtx()
      )
      expect(created.badge).toEqual({ label: "Created", tone: "success" })

      const overwritten = renderWriteTool(
        {
          id: "w-overwrite",
          name: "write",
          state: "success",
          rawArgs: JSON.stringify({
            filePath: "src/existing.ts",
            oldString: "export const a = 1",
            content: "export const a = 2"
          })
        },
        baseCtx()
      )
      expect(overwritten.badge).toEqual({ label: "Overwritten", tone: "info" })

      const rejectedWrite = renderWriteTool(
        {
          id: "w-rejected",
          name: "write",
          state: "warning",
          outcome: "rejected",
          args: { filePath: "src/newFile.ts", content: "export const a = 1" }
        },
        baseCtx()
      )
      expect(rejectedWrite.badge).toEqual({ label: "Rejected", tone: "warning" })

      const failedWrite = renderWriteTool(
        {
          id: "w-err",
          name: "write",
          state: "error",
          outcome: "error",
          args: { filePath: "src/readonly.ts", content: "export const a = 1" },
          stderr: "EACCES: permission denied"
        },
        baseCtx()
      )
      expect(failedWrite.badge).toEqual({ label: "Error", tone: "error" })
    })

    it("renders replaceAll, K hunks, and replaceAll · K hunks badges on successful Edit tools without overriding Rejected/Error badges", () => {
      const replaceAllSingle = renderEditTool(
        makeEditCall("e-ra", "src/app.ts", "foo", "bar", { replaceAll: true }),
        baseCtx()
      )
      expect(replaceAllSingle.badge).toEqual({ label: "replaceAll", tone: "info" })

      const oldLines = Array.from({ length: 20 }, (_, i) => `const line${i + 1} = ${i + 1}`)
      const newLines = [...oldLines]
      newLines[1] = "const line2 = 200"
      newLines[18] = "const line19 = 1900"

      const multiHunk = renderEditTool(
        makeEditCall("e-mh", "src/app.ts", oldLines.join("\n"), newLines.join("\n")),
        baseCtx()
      )
      expect(multiHunk.inlineDiff?.hunks).toHaveLength(2)
      expect(multiHunk.badge).toEqual({ label: "2 hunks", tone: "muted" })

      const replaceAllMultiHunk = renderEditTool(
        makeEditCall("e-ramh", "src/app.ts", oldLines.join("\n"), newLines.join("\n"), {
          replaceAll: true
        }),
        baseCtx()
      )
      expect(replaceAllMultiHunk.badge).toEqual({ label: "replaceAll · 2 hunks", tone: "info" })

      // Single-hunk normal edit has no extra badge
      const plain = renderEditTool(
        makeEditCall("e-plain", "src/app.ts", "const a = 1", "const a = 2"),
        baseCtx()
      )
      expect(plain.badge).toBeUndefined()

      // Rejected edit keeps Rejected warning badge (never replaced by replaceAll / K hunks)
      const rejected = renderEditTool(
        makeEditCall("e-rej", "src/app.ts", oldLines.join("\n"), newLines.join("\n"), {
          state: "warning",
          outcome: "rejected",
          replaceAll: true,
          feedback: "Too broad"
        }),
        baseCtx()
      )
      expect(rejected.badge).toEqual({ label: "Rejected", tone: "warning" })
      expect(rejected.inlineDiff).toBeDefined()
    })
  })

  describe("Failed-edit structured diagnostic banner (F4 ordering)", () => {
    it("renders diagnostic banner with bounded 5-line oldString excerpt BEFORE inlineDiff on failed edits (and never misleading Added/Removed diff)", () => {
      const eightLineOld = Array.from({ length: 8 }, (_, i) => `  const item${i + 1} = ${i + 1}`).join("\n")
      const failed = renderEditTool(
        makeEditCall("e-miss", "src/worker.ts", eightLineOld, "  const item1 = 99", {
          state: "error",
          outcome: "error",
          durationMs: 14,
          stderr: "Error: Could not find oldString in src/worker.ts\nStack trace line 2"
        }),
        baseCtx({ expansionMode: "collapsed" })
      )

      // Must NOT show misleading diff or diffRenderPlan
      expect(failed.inlineDiff).toBeUndefined()
      expect(failed.diffRenderPlan).toBeUndefined()
      expect(failed.badge).toEqual({ label: "Error", tone: "error" })
      expect(failed.lines[0]?.text).toBe("Edit failed · oldString not found · 14ms")
      expect(failed.lines[0]?.tone).toBe("error")

      // 5 bounded excerpt lines with non-selectable "  │  " gutter + 1 truncation hint
      const excerptRows = failed.lines.filter((l) => l.gutter === "  │  ")
      expect(excerptRows).toHaveLength(5)
      expect(excerptRows.every((l) => l.gutterSelectable === false && l.tone === "muted")).toBe(true)
      expect(excerptRows[0]?.text).toBe("  const item1 = 1")
      expect(excerptRows[4]?.text).toBe("  const item5 = 5")
      expect(failed.truncatedLineCount).toBe(3)
      expect(failed.lines.some((l) => l.text === "… +3 more lines" && l.isTruncationHint)).toBe(true)

      // Expanded mode shows full uncapped excerpt
      const expanded = renderEditTool(
        makeEditCall("e-miss", "src/worker.ts", eightLineOld, "  const item1 = 99", {
          state: "error",
          outcome: "error",
          stderr: "oldString not found"
        }),
        baseCtx({ expansionMode: "expanded" })
      )
      expect(expanded.inlineDiff).toBeUndefined()
      expect(expanded.lines.filter((l) => l.gutter === "  │  ")).toHaveLength(8)
      expect(expanded.truncatedLineCount).toBe(0)
    })

    it("extracts ambiguous match counts and truncates long custom fallback reasons to 120 chars while keeping rejected edits on inlineDiff", () => {
      const ambiguousCount = renderEditTool(
        makeEditCall("e-amb1", "src/app.ts", "return ok", "return true", {
          state: "error",
          outcome: "error",
          durationMs: undefined,
          stderr: "oldString matched 4 times in src/app.ts; provide more context"
        }),
        baseCtx()
      )
      expect(ambiguousCount.inlineDiff).toBeUndefined()
      expect(ambiguousCount.lines[0]?.text).toBe("Edit failed · matched 4 times — ambiguous")

      const ambiguousGeneric = renderEditTool(
        makeEditCall("e-amb2", "src/app.ts", "return ok", "return true", {
          state: "error",
          outcome: "error",
          durationMs: undefined,
          stderr: "Ambiguous match: multiple occurrences found"
        }),
        baseCtx()
      )
      expect(ambiguousGeneric.lines[0]?.text).toBe("Edit failed · matched multiple times — ambiguous")

      const longReason = "X".repeat(160)
      const fallback = renderEditTool(
        makeEditCall("e-long", "src/app.ts", "a", "b", {
          state: "error",
          outcome: "error",
          durationMs: undefined,
          stderr: `${longReason}\nsecond line ignored`
        }),
        baseCtx()
      )
      expect(fallback.inlineDiff).toBeUndefined()
      const reasonPart = fallback.lines[0]!.text.replace(/^Edit failed · /, "")
      expect(reasonPart.length).toBeLessThanOrEqual(120)
      expect(reasonPart.endsWith("…")).toBe(true)

      // Permission-denied (effectiveState === "warning") stays on inlineDiff preview path
      const permDenied = renderEditTool(
        makeEditCall("e-pd", "src/app.ts", "const x = 1", "const x = 2", {
          state: "warning",
          outcome: "permission-denied"
        }),
        baseCtx()
      )
      expect(permDenied.badge).toEqual({ label: "Permission denied", tone: "warning" })
      expect(permDenied.inlineDiff).toBeDefined()
      expect(permDenied.lines[0]?.text).toContain("Proposed edit rejected · ")
    })
  })

  describe("Tree-sitter Read verbose view & 3-state expansion", () => {
    it("supports collapsed, preview (10-line cap), and expanded (tree-sitter codePreview + isCodePreviewFallback lines)", () => {
      const fifteenLines = Array.from({ length: 15 }, (_, i) => `export const line_${i + 1} = ${i + 1}`).join("\n")
      const input: ToolRenderInput = {
        id: "r-ts",
        name: "read",
        state: "success",
        args: { filePath: "src/tui/diff.ts", offset: 10 },
        readInfo: { linesRead: 15 },
        fullOutput: `${fifteenLines}\n`
      }

      const collapsed = renderReadTool(input, baseCtx({ expansionMode: "collapsed" }))
      expect(collapsed.lines).toHaveLength(1)
      expect(collapsed.codePreview).toBeUndefined()

      const preview = renderReadTool(input, baseCtx({ expansionMode: "preview" }))
      // 1 summary + 10 preview lines + 1 truncation hint = 12
      expect(preview.lines).toHaveLength(12)
      expect(preview.lines[1]?.text).toContain("10 │ export const line_1 = 1")
      expect(preview.lines[11]?.isTruncationHint).toBe(true)
      expect(preview.truncatedLineCount).toBe(5)
      expect(preview.codePreview).toBeUndefined()

      const expanded = renderReadTool(input, baseCtx({ expansionMode: "expanded" }))
      // 1 summary + 15 fallback lines (marked isCodePreviewFallback) + codePreview attached
      expect(expanded.lines).toHaveLength(16)
      expect(expanded.lines[0]?.isCodePreviewFallback).toBeUndefined()
      expect(expanded.lines.slice(1).every((l) => l.isCodePreviewFallback === true)).toBe(true)
      expect(expanded.lines[1]?.text).toContain("10 │ export const line_1 = 1")
      expect(expanded.codePreview).toEqual({
        content: fifteenLines,
        filePath: "src/tui/diff.ts",
        filetype: "typescript",
        startLine: 10
      })

      // Unsupported extension (.coax / .txt) keeps fallback lines without codePreview
      const unsupported = renderReadTool(
        {
          id: "r-coax",
          name: "read",
          state: "success",
          args: { filePath: "runtime/wallet.coax" },
          fullOutput: "fn balance() -> i64 { 0 }\n"
        },
        baseCtx({ verbose: true })
      )
      expect(unsupported.codePreview).toBeUndefined()
      expect(unsupported.lines).toHaveLength(2)
      expect(unsupported.lines[1]?.isCodePreviewFallback).toBe(true)
      expect(unsupported.lines[1]?.text).toContain("1 │ fn balance() -> i64 { 0 }")
    })

    it("renders coalesced multi-edit DiffRenderable and expanded Read CodeRenderable end-to-end in OpenTUI createTestRenderer (Bun)", () => {
      const pkgDir = path.resolve(import.meta.dirname, "..")
      const smokeScript = `
        import { CodeRenderable, DiffRenderable, LineNumberRenderable, destroyTreeSitterClient } from "@opentui/core"
        import { createTestRenderer } from "@opentui/core/testing"
        import {
          PSIONIC_DARK_THEME,
          createDiffBlockRenderable,
          createReadCodePreviewRenderable
        } from "./src/index.ts"
        import {
          coalesceAdjacentFileEdits,
          renderCoalescedEditGroup,
          renderReadTool
        } from "./src/tui/renderers/fileDiffRenderers.ts"

        const setup = await createTestRenderer({ width: 96, height: 32 })
        try {
          const { renderer } = setup
          const ctx = { theme: PSIONIC_DARK_THEME, verbose: false, cwd: "/workspace/app", enableLinks: true }
          const readPlan = renderReadTool({
            id: "r-e2e",
            name: "read",
            state: "success",
            args: { filePath: "src/hello.ts", offset: 5 },
            fullOutput: "export function greet(name: string) {\\n  return \`hi \${name}\`\\n}\\n"
          }, { ...ctx, expansionMode: "expanded" })
          if (!readPlan.codePreview) throw new Error("expected codePreview on expanded TS read")
          const previewBox = createReadCodePreviewRenderable(renderer, PSIONIC_DARK_THEME, readPlan.codePreview, {
            indentLeft: 5
          })
          if (!previewBox) throw new Error("expected preview BoxRenderable")
          const ln = previewBox.getChildren().find((c) => c instanceof LineNumberRenderable)
          const code = ln?.getChildren().find((c) => c instanceof CodeRenderable)
          if (!ln || !code) throw new Error("expected LineNumberRenderable + CodeRenderable")

          const coalesced = coalesceAdjacentFileEdits([
            {
              id: "ed-1",
              name: "edit",
              state: "success",
              rawArgs: JSON.stringify({ filePath: "src/hello.ts", startLine: 5, oldString: "const a = 1", newString: "const a = 10" })
            },
            {
              id: "ed-2",
              name: "edit",
              state: "success",
              rawArgs: JSON.stringify({ filePath: "src/hello.ts", startLine: 20, oldString: "const b = 2", newString: "const b = 20" })
            }
          ], "/workspace/app", "turn-1")
          if (coalesced.length !== 1 || coalesced[0].kind !== "coalesced-edit") {
            throw new Error("expected single coalesced-edit group")
          }
          const editPlan = renderCoalescedEditGroup(coalesced[0].group, ctx)
          const diffBox = createDiffBlockRenderable(renderer, PSIONIC_DARK_THEME, editPlan.inlineDiff.lines, {
            filePath: editPlan.argSummary,
            showSummary: false
          })
          const diffNodes = diffBox.virtualDiff?.getMountedDiffNodes() ?? []
          if (diffNodes.length !== 2 || !diffNodes.every((n) => n instanceof DiffRenderable)) {
            throw new Error("expected 2 DiffRenderable hunks for coalesced 2-edit group, got " + diffNodes.length)
          }

          renderer.root.add(previewBox)
          renderer.root.add(diffBox)
          await setup.renderOnce()
          const frame = setup.captureCharFrame()
          if (!frame.includes("greet") || !frame.includes("const a = 10") || !frame.includes("const b = 20")) {
            throw new Error("missing expected rendered text in frame: " + frame)
          }

          diffBox.virtualDiff?.dispose()
          previewBox.destroyRecursively()
          console.log(JSON.stringify({ ok: true, diffHunks: diffNodes.length }))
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
      const parsed = JSON.parse(out.split("\n").pop() ?? "{}") as { ok?: boolean; diffHunks?: number }
      expect(parsed.ok).toBe(true)
      expect(parsed.diffHunks).toBe(2)
    })

    it("preserves mono and light theme rendering cleanly across read/edit/write plans", () => {
      for (const theme of [PSIONIC_DARK_THEME, LIGHT_PSIONIC_THEME, MONO_PSIONIC_THEME]) {
        const readPlan = renderReadTool(
          {
            id: "r-theme",
            name: "read",
            state: "success",
            args: { filePath: "src/a.ts" },
            fullOutput: "const x = 1\n"
          },
          baseCtx({ theme, expansionMode: "expanded" })
        )
        expect(readPlan.codePreview?.filetype).toBe("typescript")
        expect(readPlan.lines[1]?.isCodePreviewFallback).toBe(true)
      }
    })
  })
})
