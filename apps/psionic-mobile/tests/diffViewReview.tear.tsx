/**
 * Tear Browser Component Model Test (`@anomaly/tear-browser`, `*.tear.tsx`)
 * for tap-to-comment inline `DiffView` review, multi-file draft persistence
 * across drawer close/reopen, and deterministic `Send review (N)` serialization (#15060).
 */
import { Effect, Layer, Schema } from "effect"
import { BrowserHost, Html } from "effect/ui/html"
import { assert, choice, expect, test, type Choice } from "@anomaly/tear/mbt"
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

  Layer.launch(BrowserHost.mount(Demo, {}, root, { head: false })).pipe(Effect.runFork)
}

export type DiffReviewUiAction =
  | { readonly op: "toggleDrawer" }
  | { readonly op: "addCommentAlpha" }
  | { readonly op: "toggleHideTests" }
  | { readonly op: "stepFile"; readonly delta: -1 | 1 }
  | { readonly op: "sendReview" }

export interface DiffReviewUiSnapshot {
  readonly drawerOpen: boolean
  readonly commentCount: number
  readonly lastPrompt: string
  readonly jumpLabel: string
}

export interface DiffReviewModelState {
  drawerOpen: boolean
  commentCount: number
  hideTests: boolean
  activeFileIndex: number
}

const uiHost = browser<void, DiffReviewUiAction, DiffReviewUiSnapshot>({
  viewport: { width: 960, height: 640 },
  act: async (page, action) => {
    if (action.op === "toggleDrawer") {
      await page.getByTestId("toggle-drawer-btn").click()
      return { ok: true }
    }
    if (action.op === "addCommentAlpha") {
      await page.getByTestId("diff-line-select-new-2").click()
      await page.getByTestId("diff-line-select-new-3").click()
      await page.getByTestId("diff-comment-input").fill("Guard edge case")
      await page.getByTestId("diff-comment-save").click()
      return { ok: true }
    }
    if (action.op === "toggleHideTests") {
      await page.getByTestId("changes-hide-tests").click()
      return { ok: true }
    }
    if (action.op === "stepFile") {
      const btnId = action.delta < 0 ? "changes-prev-file" : "changes-next-file"
      const btn = page.getByTestId(btnId)
      if (await btn.isEnabled()) {
        await btn.click()
      }
      return { ok: true }
    }
    await page.getByTestId("diff-send-review-btn").click()
    return { ok: true }
  },
  observe: async (page) =>
    page.evaluate(() => {
      const root = document.querySelector('[data-testid="tear-diff-review-root"]')
      const jump = document.querySelector('[data-testid="changes-file-jump-label"]')
      return {
        drawerOpen: root?.getAttribute("data-drawer-open") === "1",
        commentCount: Number(root?.getAttribute("data-comment-count") ?? "0"),
        lastPrompt: root?.getAttribute("data-last-prompt") ?? "",
        jumpLabel: jump?.textContent ?? ""
      }
    })
})

export type DiffReviewSystemAction = { readonly ui: DiffReviewUiAction }

export default test<DiffReviewSystemAction, DiffReviewModelState, { ui: typeof uiHost }>({
  id: "mobile-diff-view-review",
  description: "DiffView tap-to-comment persists drafts across drawer close/reopen",
  bug: "drop-review-draft-on-drawer-close",
  maxSteps: 8,
  hosts: { ui: uiHost },

  state: () => ({
    drawerOpen: true,
    commentCount: 0,
    hideTests: false,
    activeFileIndex: 0
  }),

  choices(w): Choice<DiffReviewSystemAction>[] {
    const s = w.state
    const out: Choice<DiffReviewSystemAction>[] = [
      choice({ ui: { op: "toggleDrawer" } }, 3)
    ]
    if (s.drawerOpen) {
      out.push(choice({ ui: { op: "toggleHideTests" } }, 1))
      out.push(choice({ ui: { op: "stepFile", delta: 1 } }, 1))
      out.push(choice({ ui: { op: "stepFile", delta: -1 } }, 1))
      if (s.activeFileIndex === 0) {
        out.push(choice({ ui: { op: "addCommentAlpha" } }, 3))
      }
      if (s.commentCount > 0) {
        out.push(choice({ ui: { op: "sendReview" } }, 2))
      }
    }
    return out
  },

  reply(w, sent) {
    const raw = sent.action as unknown as DiffReviewUiAction | DiffReviewSystemAction
    const op = "ui" in raw ? raw.ui : raw
    if (op.op === "toggleDrawer") {
      w.state.drawerOpen = !w.state.drawerOpen
    } else if (op.op === "addCommentAlpha") {
      w.state.commentCount += 1
    } else if (op.op === "toggleHideTests") {
      w.state.hideTests = !w.state.hideTests
      w.state.activeFileIndex = 0
    } else if (op.op === "stepFile") {
      const visibleCount = w.state.hideTests ? 1 : FILES.length
      w.state.activeFileIndex = stepFileJumpIndex(w.state.activeFileIndex, visibleCount, op.delta)
    }
  },

  check(w) {
    const snap = w.snapshots.ui
    expect(snap.drawerOpen, "drawer-open-matches-model").toEqual(w.state.drawerOpen)
    assert(
      snap.commentCount === w.state.commentCount,
      "review-drafts-persist-across-drawer-toggle",
      `expected ${w.state.commentCount} review comments, observed ${snap.commentCount}`
    )
    if (snap.lastPrompt.length > 0) {
      assert(
        snap.lastPrompt.includes("src/alpha.ts") && snap.lastPrompt.includes("L2-L3"),
        "review-prompt-contains-range",
        `serialized prompt missing expected file/range: ${snap.lastPrompt}`
      )
    }
  }
})
