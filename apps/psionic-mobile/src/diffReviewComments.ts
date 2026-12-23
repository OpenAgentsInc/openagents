/**
 * Multi-file tap-to-comment inline diff review state, deterministic prompt
 * serialization, Hide tests filter, `1 / M files` jump navigation, and
 * pure-token UI helpers for the mobile Changes drawer (GH-15060).
 *
 * Zero hex literals (uses `--oa-*` tokens across `psionic`, `arcade`, `darklit`),
 * `Psionic Sans` chrome, `Psionic Mono` code/diff, `0` ALL-CAPS chrome labels,
 * `Button <= 3w`, `Heading <= 4w`.
 */
import type { Html } from "effect/ui/html"
import {
  formatDiffReviewCommentChipForPrompt,
  isTestFilePath,
  type DiffReviewCommentChip,
  type WorkspaceTurnCheckpointSummary
} from "@openagentsinc/shared/workspace.ts"
import {
  ArcadeButton,
  parseUnifiedDiffLines,
  type DiffLineComment,
  type DiffLineRange,
  type DiffLineSelection
} from "@openagentsinc/ui"

export {
  formatDiffReviewCommentChipForPrompt,
  isTestFilePath,
  type DiffReviewCommentChip,
  type WorkspaceTurnCheckpointSummary
}

export interface DiffReviewDraftState {
  readonly comments: ReadonlyArray<DiffReviewCommentChip>
  readonly selectedRange: DiffLineRange | undefined
  readonly draftText: string
  readonly editingCommentId: string | undefined
  readonly hideTests: boolean
  readonly activeFileIndex: number
  readonly activeTurnIndex: number | undefined
  readonly nextSeq: number
}

export function createDiffReviewDraftState(
  initial?: Partial<DiffReviewDraftState>
): DiffReviewDraftState {
  return {
    comments: initial?.comments ?? [],
    selectedRange: initial?.selectedRange,
    draftText: initial?.draftText ?? "",
    editingCommentId: initial?.editingCommentId,
    hideTests: initial?.hideTests ?? false,
    activeFileIndex: Math.max(0, initial?.activeFileIndex ?? 0),
    activeTurnIndex: initial?.activeTurnIndex,
    nextSeq: Math.max(1, initial?.nextSeq ?? 1)
  }
}

export function normalizeDiffLineRange(range: DiffLineRange): DiffLineRange {
  const startLine = Math.min(range.startLine, range.endLine)
  const endLine = Math.max(range.startLine, range.endLine)
  return {
    file: range.file,
    side: range.side,
    startLine,
    endLine
  }
}

/**
 * Tap-to-select line range handler:
 * - First tap starts a single-line range `[line, line]`.
 * - Second tap on the same file and side extends the range when `selection.extend`
 *   is true or when the tapped line differs from the current single-line anchor.
 * - Tapping a different file or side moves the selection there.
 */
export function selectDiffReviewLine(
  state: DiffReviewDraftState,
  selection: DiffLineSelection
): DiffReviewDraftState {
  const cur = state.selectedRange
  if (
    cur &&
    cur.file === selection.file &&
    cur.side === selection.side &&
    !state.editingCommentId &&
    (selection.extend === true || (cur.startLine === cur.endLine && cur.startLine !== selection.line))
  ) {
    return {
      ...state,
      selectedRange: normalizeDiffLineRange({
        file: selection.file,
        side: selection.side,
        startLine: cur.startLine,
        endLine: selection.line
      })
    }
  }

  return {
    ...state,
    editingCommentId: undefined,
    draftText: cur && cur.file === selection.file && cur.side === selection.side && cur.startLine === selection.line && cur.endLine === selection.line
      ? state.draftText
      : "",
    selectedRange: {
      file: selection.file,
      side: selection.side,
      startLine: selection.line,
      endLine: selection.line
    }
  }
}

export function cancelDiffReviewDraft(state: DiffReviewDraftState): DiffReviewDraftState {
  return {
    ...state,
    selectedRange: undefined,
    draftText: "",
    editingCommentId: undefined
  }
}

export function updateDiffReviewDraftText(
  state: DiffReviewDraftState,
  draftText: string
): DiffReviewDraftState {
  return { ...state, draftText }
}

/**
 * Extracts up to `contextRadius` surrounding lines around a selected line range
 * from a unified diff patch for deterministic prompt serialization.
 */
export function extractDiffHunkContext(
  patch: string,
  side: "old" | "new",
  startLine: number,
  endLine: number,
  contextRadius = 3
): string {
  if (!patch.trim()) return ""
  const lo = Math.min(startLine, endLine)
  const hi = Math.max(startLine, endLine)
  const lines = parseUnifiedDiffLines(patch)
  const codeIndices: Array<number> = []

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!
    if (line.kind === "hunk" || line.kind === "meta") continue
    const num = side === "old" ? line.oldNum : line.newNum
    if (num !== null && num >= lo && num <= hi) {
      codeIndices.push(i)
    }
  }

  if (codeIndices.length === 0) return ""
  const firstIdx = Math.max(0, codeIndices[0]! - Math.max(0, contextRadius))
  const lastIdx = Math.min(lines.length - 1, codeIndices[codeIndices.length - 1]! + Math.max(0, contextRadius))
  const snippet: Array<string> = []
  for (let i = firstIdx; i <= lastIdx; i += 1) {
    const line = lines[i]!
    if (line.kind === "hunk" || line.kind === "meta") continue
    snippet.push(line.text)
  }
  return snippet.join("\n").slice(0, 600)
}

export function saveDiffReviewComment(
  state: DiffReviewDraftState,
  options?: {
    readonly commentText?: string | undefined
    readonly patchByFile?: Readonly<Record<string, string>> | undefined
    readonly contextRadius?: number | undefined
  }
): DiffReviewDraftState {
  const range = state.selectedRange
  const text = (options?.commentText ?? state.draftText).trim()
  if (!range || text.length === 0) return state

  const normalized = normalizeDiffLineRange(range)
  const patch = options?.patchByFile?.[normalized.file]
  const codeSnippet = patch
    ? extractDiffHunkContext(
        patch,
        normalized.side,
        normalized.startLine,
        normalized.endLine,
        options?.contextRadius ?? 3
      )
    : undefined

  if (state.editingCommentId) {
    const updated = state.comments.map((chip) =>
      chip.id === state.editingCommentId
        ? {
            ...chip,
            path: normalized.file,
            side: normalized.side,
            startLine: normalized.startLine,
            endLine: normalized.endLine,
            comment: text,
            ...(codeSnippet ? { codeSnippet } : chip.codeSnippet ? { codeSnippet: chip.codeSnippet } : {})
          }
        : chip
    )
    return {
      ...state,
      comments: updated,
      selectedRange: undefined,
      draftText: "",
      editingCommentId: undefined
    }
  }

  const newChip: DiffReviewCommentChip = {
    id: `drc_${state.nextSeq}`,
    path: normalized.file,
    startLine: normalized.startLine,
    endLine: normalized.endLine,
    side: normalized.side,
    comment: text,
    ...(codeSnippet ? { codeSnippet } : {})
  }

  return {
    ...state,
    comments: [...state.comments, newChip],
    selectedRange: undefined,
    draftText: "",
    editingCommentId: undefined,
    nextSeq: state.nextSeq + 1
  }
}

export function editDiffReviewComment(
  state: DiffReviewDraftState,
  commentId: string
): DiffReviewDraftState {
  const target = state.comments.find((c) => c.id === commentId)
  if (!target) return state
  return {
    ...state,
    editingCommentId: target.id,
    draftText: target.comment,
    selectedRange: {
      file: target.path,
      side: target.side,
      startLine: target.startLine,
      endLine: target.endLine
    }
  }
}

export function deleteDiffReviewComment(
  state: DiffReviewDraftState,
  commentId: string
): DiffReviewDraftState {
  const nextComments = state.comments.filter((c) => c.id !== commentId)
  const clearingEdit = state.editingCommentId === commentId
  return {
    ...state,
    comments: nextComments,
    ...(clearingEdit
      ? { editingCommentId: undefined, draftText: "", selectedRange: undefined }
      : {})
  }
}

export function clearDiffReviewComments(state: DiffReviewDraftState): DiffReviewDraftState {
  return {
    ...state,
    comments: [],
    selectedRange: undefined,
    draftText: "",
    editingCommentId: undefined
  }
}

export function toDiffLineComments(
  comments: ReadonlyArray<DiffReviewCommentChip>,
  file?: string
): ReadonlyArray<DiffLineComment> {
  const filtered = file === undefined ? comments : comments.filter((c) => c.path === file)
  return filtered.map((c) => ({
    id: c.id,
    file: c.path,
    side: c.side,
    startLine: c.startLine,
    endLine: c.endLine,
    text: c.comment
  }))
}

export function sortDiffReviewCommentsDeterministic(
  comments: ReadonlyArray<DiffReviewCommentChip>
): ReadonlyArray<DiffReviewCommentChip> {
  return [...comments].sort((a, b) => {
    if (a.path !== b.path) return a.path < b.path ? -1 : 1
    if (a.side !== b.side) return a.side < b.side ? -1 : 1
    if (a.startLine !== b.startLine) return a.startLine - b.startLine
    if (a.endLine !== b.endLine) return a.endLine - b.endLine
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
  })
}

export function serializeDiffReviewForPrompt(
  comments: ReadonlyArray<DiffReviewCommentChip>,
  options?: {
    readonly patchByFile?: Readonly<Record<string, string>> | undefined
    readonly contextRadius?: number | undefined
  }
): string {
  if (comments.length === 0) return ""
  const sorted = sortDiffReviewCommentsDeterministic(comments)
  const sections = sorted.map((chip) => {
    const snippet =
      chip.codeSnippet && chip.codeSnippet.trim().length > 0
        ? chip.codeSnippet
        : options?.patchByFile?.[chip.path]
          ? extractDiffHunkContext(
              options.patchByFile[chip.path]!,
              chip.side,
              chip.startLine,
              chip.endLine,
              options.contextRadius ?? 3
            )
          : undefined
    return formatDiffReviewCommentChipForPrompt(
      snippet ? { ...chip, codeSnippet: snippet } : chip
    )
  })
  return `Review comments (${sorted.length}):\n\n${sections.join("\n\n")}`
}

export function serializeDiffReviewDraftState(state: DiffReviewDraftState): string {
  return JSON.stringify({
    comments: state.comments,
    hideTests: state.hideTests,
    activeFileIndex: state.activeFileIndex,
    activeTurnIndex: state.activeTurnIndex,
    nextSeq: state.nextSeq
  })
}

export function deserializeDiffReviewDraftState(raw: string | null | undefined): DiffReviewDraftState {
  if (!raw) return createDiffReviewDraftState()
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== "object" || parsed === null) return createDiffReviewDraftState()
    const rec = parsed as Record<string, unknown>
    const rawComments = Array.isArray(rec["comments"]) ? rec["comments"] : []
    const comments: Array<DiffReviewCommentChip> = []
    for (const item of rawComments) {
      if (typeof item !== "object" || item === null) continue
      const c = item as Record<string, unknown>
      if (
        typeof c["id"] === "string" &&
        typeof c["path"] === "string" &&
        typeof c["startLine"] === "number" &&
        typeof c["endLine"] === "number" &&
        (c["side"] === "old" || c["side"] === "new") &&
        typeof c["comment"] === "string"
      ) {
        comments.push({
          id: c["id"],
          path: c["path"],
          startLine: c["startLine"],
          endLine: c["endLine"],
          side: c["side"],
          comment: c["comment"],
          ...(typeof c["codeSnippet"] === "string" ? { codeSnippet: c["codeSnippet"] } : {})
        })
      }
    }
    const maxExistingSeq = comments.reduce((max, c) => {
      const m = /^drc_(\d+)$/.exec(c.id)
      const n = m ? Number.parseInt(m[1]!, 10) : 0
      return Math.max(max, n)
    }, 0)
    const nextSeq =
      typeof rec["nextSeq"] === "number" && Number.isFinite(rec["nextSeq"])
        ? Math.max(maxExistingSeq + 1, Math.floor(rec["nextSeq"]))
        : maxExistingSeq + 1
    return createDiffReviewDraftState({
      comments,
      hideTests: rec["hideTests"] === true,
      activeFileIndex:
        typeof rec["activeFileIndex"] === "number" && Number.isFinite(rec["activeFileIndex"])
          ? Math.max(0, Math.floor(rec["activeFileIndex"]))
          : 0,
      activeTurnIndex:
        typeof rec["activeTurnIndex"] === "number" && Number.isFinite(rec["activeTurnIndex"])
          ? Math.max(1, Math.floor(rec["activeTurnIndex"]))
          : undefined,
      nextSeq
    })
  } catch {
    return createDiffReviewDraftState()
  }
}

export function filterDiffFilesByTests<T extends { readonly file: string }>(
  files: ReadonlyArray<T>,
  hideTests: boolean
): ReadonlyArray<T> {
  if (!hideTests) return files
  return files.filter((item) => !isTestFilePath(item.file))
}

export function countHiddenTestFiles<T extends { readonly file: string }>(
  files: ReadonlyArray<T>
): number {
  let count = 0
  for (const item of files) {
    if (isTestFilePath(item.file)) count += 1
  }
  return count
}

export interface FileJumpState {
  readonly index: number
  readonly total: number
  readonly label: string
  readonly canPrev: boolean
  readonly canNext: boolean
}

export function resolveFileJumpState(
  totalFiles: number,
  currentIndex: number
): FileJumpState {
  const total = Math.max(0, Math.floor(totalFiles))
  if (total === 0) {
    return { index: 0, total: 0, label: "0 / 0 files", canPrev: false, canNext: false }
  }
  const index = Math.min(Math.max(0, Math.floor(currentIndex)), total - 1)
  return {
    index,
    total,
    label: `${index + 1} / ${total} files`,
    canPrev: index > 0,
    canNext: index < total - 1
  }
}

export function stepFileJumpIndex(
  currentIndex: number,
  totalFiles: number,
  delta: number
): number {
  if (totalFiles <= 0) return 0
  return Math.min(Math.max(0, currentIndex + delta), totalFiles - 1)
}

function formatChipLineLabel(chip: DiffReviewCommentChip): string {
  const lo = Math.min(chip.startLine, chip.endLine)
  const hi = Math.max(chip.startLine, chip.endLine)
  return lo === hi ? `L${lo}` : `L${lo}–L${hi}`
}

function shortFileName(filePath: string): string {
  const idx = filePath.lastIndexOf("/")
  return idx >= 0 ? filePath.slice(idx + 1) : filePath
}

export interface DiffReviewChipsProps<Msg> {
  readonly comments: ReadonlyArray<DiffReviewCommentChip>
  readonly onRemove: (commentId: string) => Msg
  readonly onEdit?: ((commentId: string) => Msg) | undefined
  readonly onSendReview?: (() => Msg) | undefined
}

export function renderDiffReviewChips<Msg>(
  h: Html.H<Msg>,
  props: DiffReviewChipsProps<Msg>
) {
  if (props.comments.length === 0) return null
  const sorted = sortDiffReviewCommentsDeterministic(props.comments)
  return h.div
    .class("pm-diff-review-chips")
    .attrs({
      "data-testid": "diff-review-chips",
      role: "list",
      "aria-label": "Review comments"
    })
    .style({
      display: "flex",
      flexWrap: "wrap",
      alignItems: "center",
      gap: "6px",
      padding: "8px 0"
    })
    .children(
      ...sorted.map((chip) =>
        h.div
          .key(`chip-${chip.id}`)
          .class("pm-diff-review-chip")
          .attrs({
            role: "listitem",
            "data-testid": `diff-review-chip-${chip.id}`,
            "data-comment-path": chip.path
          })
          .style({
            display: "inline-flex",
            alignItems: "center",
            gap: "6px",
            minHeight: "32px",
            padding: "4px 8px",
            borderRadius: "8px",
            border: "1px solid var(--oa-hairline)",
            background: "var(--oa-surface-1)",
            color: "var(--oa-ink-primary)",
            fontSize: "12px",
            lineHeight: "16px"
          })
          .children(
            props.onEdit
              ? h.button
                  .attrs({
                    type: "button",
                    "aria-label": `Edit comment on ${chip.path}`
                  })
                  .style({
                    background: "transparent",
                    border: "0",
                    padding: "0",
                    color: "inherit",
                    font: "inherit",
                    cursor: "pointer"
                  })
                  .on("click", () => props.onEdit!(chip.id))
                  .children(`${shortFileName(chip.path)}:${formatChipLineLabel(chip)}`)
              : h.span.children(`${shortFileName(chip.path)}:${formatChipLineLabel(chip)}`),
            h.button
              .attrs({
                type: "button",
                "aria-label": `Remove comment on ${chip.path}`,
                "data-testid": `diff-review-chip-remove-${chip.id}`
              })
              .style({
                background: "transparent",
                border: "0",
                padding: "0 2px",
                minWidth: "24px",
                minHeight: "24px",
                color: "var(--oa-ink-muted)",
                font: "inherit",
                cursor: "pointer"
              })
              .on("click", () => props.onRemove(chip.id))
              .children("×")
          )
      ),
      props.onSendReview
        ? ArcadeButton(h, {
            key: "send-review-btn",
            preset: "hud",
            size: "sm",
            onClick: props.onSendReview(),
            testId: "diff-send-review-btn",
            text: `Send review (${sorted.length})`
          })
        : null
    )
}

export interface ChangesToolbarProps<Msg> {
  readonly totalFiles: number
  readonly currentIndex: number
  readonly hideTests: boolean
  readonly hiddenTestCount: number
  readonly commentCount: number
  readonly onToggleHideTests: Msg
  readonly onPrevFile: Msg
  readonly onNextFile: Msg
  readonly onSendReview?: Msg | undefined
}

export function renderChangesToolbar<Msg>(
  h: Html.H<Msg>,
  props: ChangesToolbarProps<Msg>
) {
  const jump = resolveFileJumpState(props.totalFiles, props.currentIndex)
  const hideLabel =
    props.hideTests && props.hiddenTestCount > 0
      ? `Show tests (${props.hiddenTestCount})`
      : "Hide tests"

  return h.div
    .class("pm-changes-toolbar")
    .attrs({
      "data-testid": "changes-toolbar",
      role: "toolbar",
      "aria-label": "Changes controls"
    })
    .style({
      display: "flex",
      alignItems: "center",
      justifyContent: "space-between",
      gap: "8px",
      padding: "8px 0",
      borderBottom: "1px solid var(--oa-hairline-subtle)",
      flexWrap: "wrap"
    })
    .children(
      h.div
        .style({ display: "inline-flex", alignItems: "center", gap: "6px" })
        .children(
          ArcadeButton(h, {
            key: "prev-file",
            preset: "hud",
            size: "sm",
            disabled: !jump.canPrev,
            onClick: props.onPrevFile,
            testId: "changes-prev-file",
            attrs: { "aria-label": "Previous file" },
            text: "Prev"
          }),
          h.span
            .attrs({
              "data-testid": "changes-file-jump-label",
              style:
                "font-size:12px;line-height:16px;color:var(--oa-ink-muted);font-variant-numeric:tabular-nums"
            })
            .children(jump.label),
          ArcadeButton(h, {
            key: "next-file",
            preset: "hud",
            size: "sm",
            disabled: !jump.canNext,
            onClick: props.onNextFile,
            testId: "changes-next-file",
            attrs: { "aria-label": "Next file" },
            text: "Next"
          })
        ),
      h.div
        .style({ display: "inline-flex", alignItems: "center", gap: "6px" })
        .children(
          ArcadeButton(h, {
            key: "toggle-hide-tests",
            preset: "hud",
            size: "sm",
            selected: props.hideTests,
            onClick: props.onToggleHideTests,
            testId: "changes-hide-tests",
            attrs: {
              "aria-pressed": props.hideTests ? "true" : "false",
              "data-variant": "ghost"
            },
            text: hideLabel
          }),
          props.commentCount > 0 && props.onSendReview !== undefined
            ? ArcadeButton(h, {
                key: "toolbar-send-review",
                preset: "hud",
                size: "sm",
                onClick: props.onSendReview,
                testId: "changes-send-review",
                text: `Send review (${props.commentCount})`
              })
            : null
        )
    )
}

export interface InlineCommentComposerProps<Msg> {
  readonly range: DiffLineRange
  readonly value: string
  readonly isEditing?: boolean | undefined
  readonly onInput: (text: string) => Msg
  readonly onSave: Msg
  readonly onCancel: Msg
}

export function renderInlineCommentComposer<Msg>(
  h: Html.H<Msg>,
  props: InlineCommentComposerProps<Msg>
) {
  const normalized = normalizeDiffLineRange(props.range)
  const rangeLabel =
    normalized.startLine === normalized.endLine
      ? `L${normalized.startLine}`
      : `L${normalized.startLine}–L${normalized.endLine}`

  return h.div
    .class("pm-diff-comment-composer")
    .attrs({ "data-testid": "diff-comment-composer" })
    .style({
      display: "flex",
      flexDirection: "column",
      gap: "8px",
      padding: "10px",
      margin: "4px 0",
      borderRadius: "12px",
      border: "1px solid var(--oa-hairline-strong)",
      background: "var(--oa-surface-1)",
      color: "var(--oa-ink-primary)"
    })
    .children(
      h.div
        .style({
          fontSize: "12px",
          lineHeight: "16px",
          color: "var(--oa-ink-muted)",
          fontVariantNumeric: "tabular-nums"
        })
        .children(`${shortFileName(normalized.file)} ${rangeLabel}`),
      h.textarea
        .attrs({
          rows: "2",
          placeholder: "Add review note",
          "aria-label": `Review comment for ${rangeLabel}`,
          "data-testid": "diff-comment-input",
          value: props.value
        })
        .on("input", ({ value }) => props.onInput(value))
        .style({
          width: "100%",
          minHeight: "44px",
          borderRadius: "8px",
          border: "1px solid var(--oa-hairline)",
          background: "var(--oa-void)",
          color: "var(--oa-ink-primary)",
          fontSize: "13px",
          lineHeight: "18px",
          padding: "8px 10px",
          resize: "vertical"
        }),
      h.div
        .style({ display: "flex", justifyContent: "flex-end", gap: "8px" })
        .children(
          ArcadeButton(h, {
            key: "cancel-comment",
            preset: "hud",
            size: "sm",
            onClick: props.onCancel,
            testId: "diff-comment-cancel",
            attrs: { "data-variant": "ghost" },
            text: "Cancel"
          }),
          ArcadeButton(h, {
            key: "save-comment",
            preset: "hud",
            size: "sm",
            disabled: props.value.trim().length === 0,
            onClick: props.onSave,
            testId: "diff-comment-save",
            text: props.isEditing ? "Update" : "Save"
          })
        )
    )
}
