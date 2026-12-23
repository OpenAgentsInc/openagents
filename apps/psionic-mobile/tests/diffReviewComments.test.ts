import { describe, expect, it } from "vitest"
import {
  cancelDiffReviewDraft,
  clearDiffReviewComments,
  countHiddenTestFiles,
  createDiffReviewDraftState,
  deleteDiffReviewComment,
  deserializeDiffReviewDraftState,
  editDiffReviewComment,
  extractDiffHunkContext,
  filterDiffFilesByTests,
  resolveFileJumpState,
  saveDiffReviewComment,
  selectDiffReviewLine,
  serializeDiffReviewDraftState,
  serializeDiffReviewForPrompt,
  stepFileJumpIndex,
  toDiffLineComments,
  updateDiffReviewDraftText
} from "../src/diffReviewComments.ts"

const SAMPLE_PATCH_A = [
  "@@ -1,6 +1,7 @@",
  " const a = 1",
  " const b = 2",
  " const c = 3",
  "-const d = 4",
  "+const d = 40",
  "+const e = 50",
  " const f = 6",
  " const g = 7"
].join("\n")

const SAMPLE_PATCH_B = [
  "@@ -10,3 +10,3 @@",
  " export function greet() {",
  "-  return 'hi'",
  "+  return 'hello'",
  " }"
].join("\n")

describe("diffReviewComments multi-file inline review CRUD & persistence (#15060)", () => {
  it("supports tap-to-start and tap-to-extend line-range selection, create, edit, delete, and roundtrip persistence", () => {
    let state = createDiffReviewDraftState()

    // First tap selects single line
    state = selectDiffReviewLine(state, { file: "src/a.ts", side: "new", line: 4 })
    expect(state.selectedRange).toEqual({
      file: "src/a.ts",
      side: "new",
      startLine: 4,
      endLine: 4
    })

    // Second tap on same file & side extends range
    state = selectDiffReviewLine(state, { file: "src/a.ts", side: "new", line: 5 })
    expect(state.selectedRange).toEqual({
      file: "src/a.ts",
      side: "new",
      startLine: 4,
      endLine: 5
    })

    state = updateDiffReviewDraftText(state, "Check overflow here")
    state = saveDiffReviewComment(state, {
      patchByFile: { "src/a.ts": SAMPLE_PATCH_A }
    })
    expect(state.selectedRange).toBeUndefined()
    expect(state.draftText).toBe("")
    expect(state.comments).toHaveLength(1)
    expect(state.comments[0]?.codeSnippet).toContain("+const d = 40")
    expect(state.comments[0]?.codeSnippet).toContain("const b = 2")

    // Add comment on a second file
    state = selectDiffReviewLine(state, { file: "src/b.ts", side: "new", line: 11 })
    state = saveDiffReviewComment(state, {
      commentText: "Prefer template literal",
      patchByFile: { "src/b.ts": SAMPLE_PATCH_B }
    })
    expect(state.comments).toHaveLength(2)

    // Edit first comment
    const firstId = state.comments[0]!.id
    state = editDiffReviewComment(state, firstId)
    expect(state.editingCommentId).toBe(firstId)
    expect(state.draftText).toBe("Check overflow here")
    state = saveDiffReviewComment(state, { commentText: "Clamp overflow to 100" })
    expect(state.comments.find((c) => c.id === firstId)?.comment).toBe("Clamp overflow to 100")

    // Persist & restore across drawer close/reopen
    const persisted = serializeDiffReviewDraftState(state)
    const restored = deserializeDiffReviewDraftState(persisted)
    expect(restored.comments).toHaveLength(2)
    expect(restored.nextSeq).toBe(3)
    expect(toDiffLineComments(restored.comments, "src/a.ts")).toHaveLength(1)

    // Delete & clear
    state = deleteDiffReviewComment(restored, firstId)
    expect(state.comments).toHaveLength(1)
    state = clearDiffReviewComments(cancelDiffReviewDraft(state))
    expect(state.comments).toHaveLength(0)
  })

  it("extracts 3-line hunk context and serializes review comments deterministically", () => {
    const snippet = extractDiffHunkContext(SAMPLE_PATCH_A, "new", 4, 5, 3)
    expect(snippet).toContain("const b = 2")
    expect(snippet).toContain("+const d = 40")
    expect(snippet).toContain("+const e = 50")
    expect(snippet).toContain("const g = 7")

    const promptA = serializeDiffReviewForPrompt(
      [
        {
          id: "drc_2",
          path: "src/z.ts",
          side: "new",
          startLine: 12,
          endLine: 12,
          comment: "Second file note"
        },
        {
          id: "drc_1",
          path: "src/a.ts",
          side: "new",
          startLine: 4,
          endLine: 5,
          comment: "First file note",
          codeSnippet: snippet
        }
      ]
    )
    const promptB = serializeDiffReviewForPrompt(
      [
        {
          id: "drc_1",
          path: "src/a.ts",
          side: "new",
          startLine: 4,
          endLine: 5,
          comment: "First file note",
          codeSnippet: snippet
        },
        {
          id: "drc_2",
          path: "src/z.ts",
          side: "new",
          startLine: 12,
          endLine: 12,
          comment: "Second file note"
        }
      ]
    )
    expect(promptA).toBe(promptB)
    expect(promptA.indexOf("src/a.ts")).toBeLessThan(promptA.indexOf("src/z.ts"))
    expect(promptA).toContain("Review comments (2):")
  })

  it("filters test files and tracks 1 / M file jump state", () => {
    const files = [
      { file: "src/app.ts" },
      { file: "src/app.test.ts" },
      { file: "src/__tests__/helper.ts" },
      { file: "src/util.ts" }
    ]
    expect(countHiddenTestFiles(files)).toBe(2)
    expect(filterDiffFilesByTests(files, false)).toHaveLength(4)
    expect(filterDiffFilesByTests(files, true).map((f) => f.file)).toEqual([
      "src/app.ts",
      "src/util.ts"
    ])

    expect(resolveFileJumpState(0, 0)).toEqual({
      index: 0,
      total: 0,
      label: "0 / 0 files",
      canPrev: false,
      canNext: false
    })
    expect(resolveFileJumpState(3, 0)).toEqual({
      index: 0,
      total: 3,
      label: "1 / 3 files",
      canPrev: false,
      canNext: true
    })
    expect(stepFileJumpIndex(0, 3, -1)).toBe(0)
    expect(stepFileJumpIndex(0, 3, 1)).toBe(1)
    expect(stepFileJumpIndex(2, 3, 5)).toBe(2)
  })
})
