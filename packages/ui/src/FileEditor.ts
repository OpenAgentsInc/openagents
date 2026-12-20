import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { tokenizeCodeBlock } from "@openagentsinc/shared/syntax.ts"
import { parseDelimitedText } from "@openagentsinc/shared/workspace.ts"
import { Alert } from "./Alert.ts"
import { CopyButton } from "./Button.ts"
import { middleTruncateFilePath, renderSyntaxTokens } from "./DiffView.ts"
import { Icon } from "./Icon.ts"
import { MarkdownView } from "./Markdown.ts"

const FileEditorModeSchema = Schema.Literals(["code", "preview", "edit"])
type FileEditorMode = typeof FileEditorModeSchema.Type

export const FileEditorProps = Schema.Struct({
  path: Schema.String,
  content: Schema.String,
  language: Schema.String,
  bytes: Schema.Number,
  truncated: Schema.Boolean,
  canEdit: Schema.optional(Schema.Boolean),
  saving: Schema.optional(Schema.Boolean),
  saveError: Schema.optional(Schema.NullOr(Schema.String)),
  saveNotice: Schema.optional(Schema.NullOr(Schema.String)),
  isDesktop: Schema.optional(Schema.Boolean),
  testId: Schema.optional(Schema.String)
})
export type FileEditorProps = typeof FileEditorProps.Type

export const FileEditorEvents = UiSchema.TaggedEnum({
  RequestedSave: { path: Schema.String, content: Schema.String },
  RequestedOpenInEditor: { path: Schema.String },
  RequestedMentionLine: { path: Schema.String, line: Schema.Number }
})
export type FileEditorEvents = typeof FileEditorEvents.Type

const FileEditorModel = Schema.Struct({
  mode: FileEditorModeSchema,
  draftPath: Schema.String,
  draftContent: Schema.String,
  dirty: Schema.Boolean,
  codeFindQuery: Schema.String,
  tableFilter: Schema.String,
  tablePage: Schema.Number
})

const FileEditorMessage = UiSchema.TaggedEnum({
  SwitchedMode: { mode: FileEditorModeSchema },
  UpdatedDraft: { value: Schema.String },
  DiscardedDraft: {},
  RequestedSave: {},
  UpdatedCodeFind: { value: Schema.String },
  ClickedMentionLine: { line: Schema.Number },
  UpdatedTableFilter: { value: Schema.String },
  ChangedTablePage: { page: Schema.Number },
  ClickedOpenInEditor: {}
})

const CSV_PAGE_SIZE = 50

const fileKindFor = (path: string, language: string): "csv" | "tsv" | "json" | "markdown" | "text" => {
  const lower = path.toLowerCase()
  if (lower.endsWith(".csv")) return "csv"
  if (lower.endsWith(".tsv")) return "tsv"
  if (lower.endsWith(".json") || language === "json") return "json"
  if (lower.endsWith(".md") || lower.endsWith(".mdx") || language === "markdown") return "markdown"
  return "text"
}

const defaultModeFor = (path: string, language: string): FileEditorMode => {
  const kind = fileKindFor(path, language)
  if (kind === "csv" || kind === "tsv") return "preview"
  return "code"
}

const renderJsonPreview = <Msg>(h: Html.H<Msg>, content: string) => {
  try {
    const parsed: unknown = JSON.parse(content)
    const formatted = JSON.stringify(parsed, null, 2)
    const summary = Array.isArray(parsed)
      ? `Array (${parsed.length} item${parsed.length === 1 ? "" : "s"})`
      : typeof parsed === "object" && parsed !== null
        ? `Object (${Object.keys(parsed as Record<string, unknown>).length} keys)`
        : typeof parsed
    return h.div
      .class("oa-file-json-preview")
      .attrs({ "data-testid": "file-json-preview" })
      .children(
        h.div.class("oa-file-preview-meta").children(
          h.span.class("oa-file-editor-note").children(summary)
        ),
        h.pre.class("oa-file-json-pre").children(h.code(formatted))
      )
  } catch (err) {
    return h.div
      .class("oa-file-json-preview")
      .attrs({ "data-testid": "file-json-preview" })
      .children(
        Alert(h, {
          color: "warning",
          variant: "soft",
          title: "Invalid JSON",
          description: err instanceof Error ? err.message : String(err)
        })
      )
  }
}

export const FileEditor = Html.component({
  name: "FileEditor",
  props: FileEditorProps,
  model: FileEditorModel,
  message: FileEditorMessage,
  events: FileEditorEvents,
  restore: false
}).make({
  init: ($) => ({
    mode: defaultModeFor($.props.path, $.props.language),
    draftPath: $.props.path,
    draftContent: $.props.content,
    dirty: false,
    codeFindQuery: "",
    tableFilter: "",
    tablePage: 0
  }),
  update: {
    SwitchedMode: ($, { mode }) => {
      if (mode === "edit") {
        if ($.props.canEdit === false || $.props.truncated) return $
        const freshContent =
          $.model.draftPath === $.props.path && $.model.dirty
            ? $.model.draftContent
            : $.props.content
        return $.evolve({
          mode: "edit",
          draftPath: $.props.path,
          draftContent: freshContent
        })
      }
      return $.evolve({ mode })
    },
    UpdatedDraft: ($, { value }) =>
      $.evolve({
        draftPath: $.props.path,
        draftContent: value,
        dirty: value !== $.props.content
      }),
    DiscardedDraft: ($) =>
      $.evolve({
        draftPath: $.props.path,
        draftContent: $.props.content,
        dirty: false,
        mode: defaultModeFor($.props.path, $.props.language)
      }),
    RequestedSave: ($) => {
      if ($.props.canEdit === false || $.props.truncated || $.props.saving) return $
      const contentToSave =
        $.model.draftPath === $.props.path ? $.model.draftContent : $.props.content
      return $.evolve({ dirty: false }).emit(
        FileEditorEvents.RequestedSave({
          path: $.props.path,
          content: contentToSave
        })
      )
    },
    UpdatedCodeFind: ($, { value }) => $.evolve({ codeFindQuery: value }),
    ClickedMentionLine: ($, { line }) =>
      $.emit(FileEditorEvents.RequestedMentionLine({ path: $.props.path, line })),
    UpdatedTableFilter: ($, { value }) => $.evolve({ tableFilter: value, tablePage: 0 }),
    ChangedTablePage: ($, { page }) => $.evolve({ tablePage: Math.max(0, page) }),
    ClickedOpenInEditor: ($) =>
      $.emit(FileEditorEvents.RequestedOpenInEditor({ path: $.props.path }))
  },
  view: (h, model) => {
    const props = h.props
    const kind = fileKindFor(props.path, props.language)
    const hasRichPreview = kind === "csv" || kind === "tsv" || kind === "json" || kind === "markdown"
    const canEdit = props.canEdit !== false && !props.truncated
    const effectiveMode: FileEditorMode =
      model.mode === "preview" && !hasRichPreview
        ? "code"
        : model.mode === "edit" && !canEdit
          ? "code"
          : model.mode
    const activeDraft =
      model.draftPath === props.path && model.dirty ? model.draftContent : props.content
    const isDirty = model.draftPath === props.path && model.dirty

    const renderCsvPreview = () => {
      const table = parseDelimitedText(props.content, kind === "tsv" ? "\t" : ",")
      const needle = model.tableFilter.trim().toLowerCase()
      const filteredRows =
        needle.length > 0
          ? table.rows.filter((row) => row.some((cell) => cell.toLowerCase().includes(needle)))
          : table.rows
      const totalPages = Math.max(1, Math.ceil(filteredRows.length / CSV_PAGE_SIZE))
      const page = Math.min(model.tablePage, totalPages - 1)
      const start = page * CSV_PAGE_SIZE
      const pageRows = filteredRows.slice(start, start + CSV_PAGE_SIZE)

      return h.div
        .class("oa-csv-preview")
        .attrs({ "data-testid": "file-csv-preview" })
        .children(
          h.div.class("oa-csv-toolbar").children(
            h.input
              .class("oa-diff-find-input")
              .attrs({
                type: "text",
                placeholder: `Filter ${filteredRows.length} rows…`,
                "aria-label": "Filter table rows",
                "data-testid": "file-table-filter"
              })
              .value(model.tableFilter)
              .on("input", ({ value }) => FileEditorMessage.UpdatedTableFilter({ value })),
            h.span.class("text-xs text-tertiary shrink-0").children(
              `${table.headers.length} cols · ${filteredRows.length} rows${table.truncated ? "+" : ""}`
            )
          ),
          table.headers.length === 0
            ? h.div.class("px-3 py-4 text-xs text-tertiary").children("Empty table")
            : h.div.class("oa-csv-scroll").children(
                h.table.class("oa-csv-table").children(
                  h.thead.children(
                    h.tr.children(
                      h.th.class("oa-csv-rn").children("#"),
                      ...table.headers.map((col, idx) =>
                        h.th.key(`h-${idx}`).children(col || `Col ${idx + 1}`)
                      )
                    )
                  ),
                  h.tbody.children(
                    ...pageRows.map((row, rIdx) =>
                      h.tr.key(`r-${start + rIdx}`).children(
                        h.td.class("oa-csv-rn").children(String(start + rIdx + 1)),
                        ...table.headers.map((_, cIdx) =>
                          h.td.key(`c-${cIdx}`).children(row[cIdx] ?? "")
                        )
                      )
                    )
                  )
                )
              ),
          totalPages > 1
            ? h.div.class("oa-csv-pager").children(
                h.button
                  .class("oa-diff-ctrl-btn")
                  .attrs({ type: "button" })
                  .prop("disabled", page <= 0)
                  .on("click", () => FileEditorMessage.ChangedTablePage({ page: page - 1 }))
                  .children("Prev"),
                h.span.class("text-xs text-tertiary").children(
                  `Page ${page + 1} / ${totalPages}`
                ),
                h.button
                  .class("oa-diff-ctrl-btn")
                  .attrs({ type: "button" })
                  .prop("disabled", page >= totalPages - 1)
                  .on("click", () => FileEditorMessage.ChangedTablePage({ page: page + 1 }))
                  .children("Next")
              )
            : null
        )
    }

    return h.div
      .class("oa-file-editor")
      .attrs({
        "data-testid": props.testId ?? "workspace-file-editor",
        "data-editor-mode": effectiveMode
      })
      .children(
        h.div.class("oa-file-editor-bar").children(
          h.div.class("flex items-center gap-1").children(
            h.button
              .class("oa-diff-ctrl-btn")
              .attrs({
                type: "button",
                "data-active": effectiveMode === "code" ? "true" : undefined,
                "data-testid": "file-mode-code"
              })
              .on("click", () => FileEditorMessage.SwitchedMode({ mode: "code" }))
              .children(Icon(h, { name: "code", size: 14 }), h.span("Code")),
            hasRichPreview
              ? h.button
                  .class("oa-diff-ctrl-btn")
                  .attrs({
                    type: "button",
                    "data-active": effectiveMode === "preview" ? "true" : undefined,
                    "data-testid": "file-mode-preview"
                  })
                  .on("click", () => FileEditorMessage.SwitchedMode({ mode: "preview" }))
                  .children(
                    Icon(h, { name: kind === "csv" || kind === "tsv" ? "table" : "eye", size: 14 }),
                    h.span("Preview")
                  )
              : null,
            h.button
              .class("oa-diff-ctrl-btn")
              .attrs({
                type: "button",
                "data-active": effectiveMode === "edit" ? "true" : undefined,
                "data-testid": "file-mode-edit",
                title: canEdit
                  ? "Edit file inline"
                  : props.truncated
                    ? "Truncated files cannot be edited inline"
                    : "Read-only permission"
              })
              .prop("disabled", !canEdit)
              .on("click", () => FileEditorMessage.SwitchedMode({ mode: "edit" }))
              .children(Icon(h, { name: "square-pen", size: 14 }), h.span("Edit"))
          ),

          h.div.class("flex items-center gap-1.5").children(
            props.canEdit === false
              ? h.span
                  .class("oa-file-editor-note")
                  .attrs({ "data-testid": "file-readonly-badge" })
                  .children("Read-only")
              : null,
            isDirty ? h.span.class("oa-file-editor-note").children("Unsaved") : null,
            props.isDesktop
              ? h.button
                  .class("oa-diff-ctrl-btn")
                  .attrs({
                    type: "button",
                    "data-testid": "file-open-in-editor",
                    title: "Open file in desktop editor"
                  })
                  .on("click", () => FileEditorMessage.ClickedOpenInEditor())
                  .children(Icon(h, { name: "external-link", size: 14 }), h.span("Open"))
              : null
          )
        ),

        props.saveError
          ? Alert(h, {
              color: "danger",
              variant: "soft",
              title: "Save failed",
              description: props.saveError,
              attrs: { "data-testid": "file-save-error" }
            })
          : null,

        props.saveNotice
          ? h.div
              .class("px-2 py-1 text-xs text-secondary border border-default rounded-md bg-surface-subtle")
              .attrs({ role: "status", "data-testid": "file-save-notice" })
              .children(props.saveNotice)
          : null,

        effectiveMode === "edit"
          ? h.div.class("oa-file-edit-pane").children(
              h.textarea
                .class("oa-file-edit-textarea")
                .attrs({
                  rows: "18",
                  spellcheck: "false",
                  "aria-label": `Edit ${props.path}`,
                  "data-testid": "file-editor-textarea"
                })
                .value(activeDraft)
                .on("input", ({ value }) => FileEditorMessage.UpdatedDraft({ value }))
                .on(
                  "keydown",
                  (ev) => {
                    if ((ev.meta || ev.ctrl) && ev.key.toLowerCase() === "s") {
                      return FileEditorMessage.RequestedSave()
                    }
                    return undefined
                  },
                  { preventDefault: true }
                ),
              h.div.class("oa-file-edit-footer").children(
                h.span.class("text-xs text-tertiary").children("⌘S save"),
                h.div.class("flex items-center gap-1.5").children(
                  h.button
                    .class("oa-diff-ctrl-btn")
                    .attrs({ type: "button", "data-testid": "file-editor-discard" })
                    .on("click", () => FileEditorMessage.DiscardedDraft())
                    .children("Discard"),
                  h.button
                    .class("oa-diff-ctrl-btn oa-diff-ctrl-btn-primary")
                    .attrs({ type: "button", "data-testid": "file-editor-save" })
                    .prop("disabled", Boolean(props.saving) || !isDirty)
                    .on("click", () => FileEditorMessage.RequestedSave())
                    .children(
                      Icon(h, { name: "save", size: 14 }),
                      h.span(props.saving ? "Saving…" : "Save")
                    )
                )
              )
            )
          : effectiveMode === "preview"
            ? kind === "csv" || kind === "tsv"
              ? renderCsvPreview()
              : kind === "json"
                ? renderJsonPreview(h, props.content)
                : h.div
                    .class("oa-file-markdown-preview")
                    .attrs({ "data-testid": "file-markdown-preview" })
                    .children(MarkdownView(h, { content: props.content, copyKey: "file-preview" }))
            : (() => {
                const codeLines = props.content.split("\n")
                const langHint = props.language || props.path
                const displayPath = middleTruncateFilePath(props.path, 42)
                const findLower = model.codeFindQuery.trim().toLowerCase()
                const matchCount =
                  findLower.length > 0
                    ? codeLines.reduce(
                        (acc, line) => (line.toLowerCase().includes(findLower) ? acc + 1 : acc),
                        0
                      )
                    : 0
                return h.div
                  .class("oa-file-code-viewer")
                  .attrs({
                    "data-testid": "workspace-file-code",
                    "data-syntax-highlighted": "true"
                  })
                  .children(
                    h.div.class("oa-file-code-header").children(
                      h.span
                        .class("truncate font-mono text-xs text-secondary")
                        .attrs({ title: props.path })
                        .children(displayPath),
                      h.div.class("flex items-center gap-1.5").children(
                        h.input
                          .class("oa-diff-find-input")
                          .attrs({
                            type: "text",
                            placeholder: "Find…",
                            "aria-label": "Find in file",
                            "data-testid": "file-code-find"
                          })
                          .value(model.codeFindQuery)
                          .on("input", ({ value }) => FileEditorMessage.UpdatedCodeFind({ value })),
                        findLower.length > 0
                          ? h.span
                              .class("text-xs text-tertiary shrink-0")
                              .attrs({ "data-testid": "file-code-find-count" })
                              .children(`${matchCount}`)
                          : null,
                        CopyButton(h, {
                          key: `file-view-${props.path}-copy`,
                          props: {
                            copyValue: props.content,
                            size: "2xs",
                            variant: "ghost",
                            color: "secondary",
                            uniform: true,
                            ariaLabel: `Copy ${props.path}`
                          }
                        })
                      )
                    ),
                    h.div.class("oa-file-code-body").children(
                      ...(() => {
                        const highlightCap = 8_000
                        const blockTokens = tokenizeCodeBlock(
                          codeLines.slice(0, highlightCap).join("\n"),
                          langHint
                        )
                        return codeLines.map((line, idx) => {
                          const isMatch =
                            findLower.length > 0 && line.toLowerCase().includes(findLower)
                          return h.div
                            .key(`fl-${idx}`)
                            .class("oa-file-code-line")
                            .attrs({ "data-match": isMatch ? "true" : undefined })
                            .children(
                              h.button
                                .class("oa-file-code-ln")
                                .attrs({
                                  type: "button",
                                  title: `Mention @${props.path}:L${idx + 1} in composer`,
                                  "aria-label": `Mention line ${idx + 1}`
                                })
                                .on("click", () =>
                                  FileEditorMessage.ClickedMentionLine({ line: idx + 1 })
                                )
                                .children(String(idx + 1)),
                              h.span.class("oa-file-code-text").children(
                                ...(idx < blockTokens.length
                                  ? renderSyntaxTokens(h, blockTokens[idx]!)
                                  : [line])
                              )
                            )
                        })
                      })()
                    )
                  )
              })()
      )
  }
})
