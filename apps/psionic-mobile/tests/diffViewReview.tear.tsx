/**
 * Tear Browser Component Model Test (`@anomaly/tear-browser`, `*.tear.tsx`)
 * for tap-to-comment inline `DiffView` review, multi-file draft persistence
 * across drawer close/reopen, and deterministic `Send review (N)` serialization (#15060).
 */
import { Effect, Layer, Schema } from "effect"
import { BrowserHost, Html } from "effect/ui/html"
import { choice, expect, test, type Choice } from "@anomaly/tear/mbt"
import { browser, type MountContext } from "@anomaly/tear-browser"
import { DiffView } from "@openagentsinc/ui"
import {
  cancelDiffReviewDraft,
  createDiffReviewDraftState,
  deleteDiffReviewComment,
  deserializeDiffReviewDraftState,
  renderChangesToolbar,
  renderDiffReviewChips,
  renderInlineCommentComposer,
  saveDiffReviewComment,
  selectDiffReviewLine,
  serializeDiffReviewDraftState,
  serializeDiffReviewForPrompt,
  stepFileJumpIndex,
  toDiffLineComments,
  updateDiffReviewDraftText
} from "../src/diffReviewComments.ts"

const FILES = [
  {
    file: "src/alpha.ts",
    status: "modified",
    additions: 2,
    deletions: 1,
    patch: [
      "@@ -1,4 +1,5 @@",
      " const a = 1",
      "-const b = 2",
      "+const b = 20",
      "+const c = 30",
      " const d = 4"
    ].join("\n")
  },
  {
    file: "src/alpha.test.ts",
    status: "modified",
    additions: 1,
    deletions: 0,
    patch: ["@@ -1,2 +1,3 @@", " it('works', () => {", "+  expect(true).toBe(true)", " })"].join("\n")
  }
] as const

const PATCH_BY_FILE: Readonly<Record<string, string>> = Object.fromEntries(
  FILES.map((f) => [f.file, f.patch])
)

const ReviewModel = Schema.Struct({
  drawerOpen: Schema.Boolean,
  serializedState: Schema.String,
  selectedFile: Schema.NullOr(Schema.String),
  selectedSide: Schema.Literals(["old", "new"]),
  selectedStart: Schema.Number,
  selectedEnd: Schema.Number,
  draftText: Schema.String,
  lastPrompt: Schema.String
})

const ReviewMsg = Schema.Union([
  Schema.TaggedStruct("ToggleDrawer", {}),
  Schema.TaggedStruct("SelectLine", {
    file: Schema.String,
    side: Schema.Literals(["old", "new"]),
    line: Schema.Number
  }),
  Schema.TaggedStruct("UpdateDraft", { text: Schema.String }),
  Schema.TaggedStruct("SaveDraft", {}),
  Schema.TaggedStruct("CancelDraft", {}),
  Schema.TaggedStruct("RemoveComment", { id: Schema.String }),
  Schema.TaggedStruct("ToggleHideTests", {}),
  Schema.TaggedStruct("StepFile", { delta: Schema.Number }),
  Schema.TaggedStruct("SendReview", {})
])

export function mount(root: HTMLElement, ctx: MountContext): void {
  const loseDraftOnCloseBug = ctx.bug === "drop-review-draft-on-drawer-close"

  const Demo = Html.component({
    name: "TearDiffViewReviewDemo",
    model: ReviewModel,
    message: ReviewMsg,
    restore: false
  }).make({
    init: () => ({
      drawerOpen: true,
      serializedState: serializeDiffReviewDraftState(createDiffReviewDraftState()),
      selectedFile: null,
      selectedSide: "new",
      selectedStart: 0,
      selectedEnd: 0,
      draftText: "",
      lastPrompt: ""
    }),
    update: {
      ToggleDrawer: ($) => {
        const nextOpen = !$.model.drawerOpen
        const nextSerialized =
          !nextOpen && loseDraftOnCloseBug
            ? serializeDiffReviewDraftState(createDiffReviewDraftState())
            : $.model.serializedState
        return $.evolve({
          drawerOpen: nextOpen,
          serializedState: nextSerialized
        })
      },
      SelectLine: ($, { file, side, line }) => {
        const base = deserializeDiffReviewDraftState($.model.serializedState)
        const withSelection = $.model.selectedFile
          ? {
              ...base,
              selectedRange: {
                file: $.model.selectedFile,
                side: $.model.selectedSide,
                startLine: $.model.selectedStart,
                endLine: $.model.selectedEnd
              }
            }
          : base
        const next = selectDiffReviewLine(withSelection, { file, side, line })
        return $.evolve({
          serializedState: serializeDiffReviewDraftState(next),
          selectedFile: next.selectedRange?.file ?? null,
          selectedSide: next.selectedRange?.side ?? "new",
          selectedStart: next.selectedRange?.startLine ?? 0,
          selectedEnd: next.selectedRange?.endLine ?? 0,
          draftText: next.draftText
        })
      },
      UpdateDraft: ($, { text }) => $.evolve({ draftText: text }),
      SaveDraft: ($) => {
        if (!$.model.selectedFile) return $.model
        const base = deserializeDiffReviewDraftState($.model.serializedState)
        const withDraft = updateDiffReviewDraftText(
          {
            ...base,
            selectedRange: {
              file: $.model.selectedFile,
              side: $.model.selectedSide,
              startLine: $.model.selectedStart,
              endLine: $.model.selectedEnd
            }
          },
          $.model.draftText
        )
        const next = saveDiffReviewComment(withDraft, { patchByFile: PATCH_BY_FILE })
        return $.evolve({
          serializedState: serializeDiffReviewDraftState(next),
          selectedFile: null,
          selectedStart: 0,
          selectedEnd: 0,
          draftText: ""
        })
      },
      CancelDraft: ($) => {
        const next = cancelDiffReviewDraft(deserializeDiffReviewDraftState($.model.serializedState))
        return $.evolve({
          serializedState: serializeDiffReviewDraftState(next),
          selectedFile: null,
          selectedStart: 0,
          selectedEnd: 0,
          draftText: ""
        })
      },
      RemoveComment: ($, { id }) => {
        const next = deleteDiffReviewComment(deserializeDiffReviewDraftState($.model.serializedState), id)
        return $.evolve({ serializedState: serializeDiffReviewDraftState(next) })
      },
      ToggleHideTests: ($) => {
        const cur = deserializeDiffReviewDraftState($.model.serializedState)
        const next = { ...cur, hideTests: !cur.hideTests, activeFileIndex: 0 }
        return $.evolve({ serializedState: serializeDiffReviewDraftState(next) })
      },
      StepFile: ($, { delta }) => {
        const cur = deserializeDiffReviewDraftState($.model.serializedState)
        const visibleCount = cur.hideTests ? 1 : FILES.length
        const next = {
          ...cur,
          activeFileIndex: stepFileJumpIndex(cur.activeFileIndex, visibleCount, delta)
        }
        return $.evolve({ serializedState: serializeDiffReviewDraftState(next) })
      },
      SendReview: ($) => {
        const cur = deserializeDiffReviewDraftState($.model.serializedState)
        const prompt = serializeDiffReviewForPrompt(cur.comments, { patchByFile: PATCH_BY_FILE })
        return $.evolve({ lastPrompt: prompt })
      }
    },
    view: (h, model) => {
      const state = deserializeDiffReviewDraftState(model.serializedState)
      const visibleFiles = state.hideTests
        ? FILES.filter((f) => !f.file.includes(".test."))
        : FILES
      const activeRange = model.selectedFile
        ? {
            file: model.selectedFile,
            side: model.selectedSide,
            startLine: model.selectedStart,
            endLine: model.selectedEnd
          }
        : undefined
      const currentFile = visibleFiles[Math.min(state.activeFileIndex, Math.max(0, visibleFiles.length - 1))]

      return h.div
        .attrs({
          style: "background:var(--oa-void,#000);color:var(--oa-ink-primary,#f5f5f7);padding:16px;min-height:100vh",
          "data-testid": "tear-diff-review-root",
          "data-comment-count": String(state.comments.length),
          "data-drawer-open": model.drawerOpen ? "1" : "0",
          "data-last-prompt": model.lastPrompt
        })
        .children(
          h.button
            .attrs({ type: "button", "data-testid": "toggle-drawer-btn" })
            .on("click", () => ({ _tag: "ToggleDrawer" }))
            .children(model.drawerOpen ? "Close drawer" : "Open drawer"),
          model.drawerOpen
            ? h.div.children(
                renderChangesToolbar(h, {
                  totalFiles: visibleFiles.length,
                  currentIndex: state.activeFileIndex,
                  hideTests: state.hideTests,
                  hiddenTestCount: state.hideTests ? 1 : 0,
                  commentCount: state.comments.length,
                  onToggleHideTests: { _tag: "ToggleHideTests" },
                  onPrevFile: { _tag: "StepFile", delta: -1 },
                  onNextFile: { _tag: "StepFile", delta: 1 },
                  onSendReview: { _tag: "SendReview" }
                }),
                renderDiffReviewChips(h, {
                  comments: state.comments,
                  onRemove: (id) => ({ _tag: "RemoveComment", id }),
                  onSendReview: () => ({ _tag: "SendReview" })
                }),
                currentFile
                  ? DiffView(h, {
                      path: currentFile.file,
                      status: currentFile.status,
                      additions: currentFile.additions,
                      deletions: currentFile.deletions,
                      patch: currentFile.patch,
                      layout: "unified",
                      selectableLines: true,
                      selectedRange: activeRange,
                      comments: toDiffLineComments(state.comments, currentFile.file),
                      onSelectLine: (sel) => ({
                        _tag: "SelectLine",
                        file: sel.file,
                        side: sel.side,
                        line: sel.line
                      }),
                      renderDraftComposer: (range) =>
                        renderInlineCommentComposer(h, {
                          range,
                          value: model.draftText,
                          onInput: (text) => ({ _tag: "UpdateDraft", text }),
                          onSave: { _tag: "SaveDraft" },
                          onCancel: { _tag: "CancelDraft" }
                        }),
                      testId: "tear-diff-view"
                    })
                  : null
              )
            : null
        )
    }
  })

  void Effect.runPromise(
    BrowserHost.mount(root, Demo, undefined).pipe(
      Effect.provide(Layer.empty)
    )
  )
}

interface ReviewState {
  drawerOpen: boolean
  commentCount: number
  savedPrompt: string
}

const model = {
  init: (): ReviewState => ({
    drawerOpen: true,
    commentCount: 0,
    savedPrompt: ""
  }),
  choices: (s: ReviewState): ReadonlyArray<Choice<ReviewState>> => [
    choice("toggle-drawer", async (page) => {
      await page.getByTestId("toggle-drawer-btn").click()
      return { ...s, drawerOpen: !s.drawerOpen }
    }),
    ...(s.drawerOpen
      ? [
          choice("add-comment-alpha", async (page) => {
            await page.getByTestId("diff-line-select-new-2").click()
            await page.getByTestId("diff-line-select-new-3").click()
            await page.getByTestId("diff-comment-input").fill("Guard edge case")
            await page.getByTestId("diff-comment-save").click()
            return { ...s, commentCount: s.commentCount + 1 }
          }),
          choice("send-review", async (page) => {
            if (s.commentCount > 0) {
              await page.getByTestId("diff-send-review-btn").click()
              const prompt = await page.getByTestId("tear-diff-review-root").getAttribute("data-last-prompt")
              expect(prompt ?? "").toContain("src/alpha.ts")
              expect(prompt ?? "").toContain("L2-L3")
              return { ...s, savedPrompt: prompt ?? "" }
            }
            return s
          })
        ]
      : [])
  ],
  invariants: async (page, s: ReviewState) => {
    const countAttr = await page.getByTestId("tear-diff-review-root").getAttribute("data-comment-count")
    expect(Number(countAttr ?? "0")).toBe(s.commentCount)
  }
}

test(
  "DiffView tap-to-comment persists drafts across drawer close/reopen",
  browser({
    entry: import.meta.url,
    model,
    steps: 6,
    bug: "drop-review-draft-on-drawer-close"
  })
)
