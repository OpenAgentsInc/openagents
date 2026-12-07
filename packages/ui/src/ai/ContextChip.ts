import type { Html } from "effect/ui/html"
import { formatByteSize, middleTruncateFileName } from "@openagentsinc/shared/composer.ts"
import type {
  AttachmentCategory,
  ContextChipKind,
  ContextChipRecord,
  FileAttachmentRef
} from "@openagentsinc/shared/wire.ts"
import {
  formatDiffReviewCommentChipForPrompt,
  type DiffReviewCommentChip
} from "@openagentsinc/shared/workspace.ts"
import { Icon, type IconName } from "../Icon.ts"
import { RingGlyph } from "../RingGlyph.ts"
import { primitiveButton } from "../primitives/ControlPrimitives.ts"

export const diffReviewCommentToContextChip = (
  chip: DiffReviewCommentChip
): ContextChipRecord => {
  const lineRange =
    chip.startLine === chip.endLine ? `L${chip.startLine}` : `L${chip.startLine}-L${chip.endLine}`
  return {
    id: chip.id,
    kind: "citation",
    label: `${chip.path}:${lineRange}`,
    detail: chip.comment,
    refId: chip.path,
    meta: {
      source: "diff-review",
      path: chip.path,
      startLine: String(chip.startLine),
      endLine: String(chip.endLine),
      side: chip.side,
      comment: chip.comment,
      ...(chip.codeSnippet !== undefined ? { snippet: chip.codeSnippet } : {}),
      promptBlock: formatDiffReviewCommentChipForPrompt(chip)
    }
  }
}

export const contextChipIconName = (kind: ContextChipKind): IconName => {
  switch (kind) {
    case "file":
      return "file-text"
    case "pr":
      return "git-pull-request"
    case "thread":
      return "message-square"
    case "session":
      return "terminal"
    case "model":
      return "sparkles"
    case "citation":
      return "quote"
    case "image":
      return "image"
    case "slash":
      return "command"
    case "attachment":
      return "paperclip"
    case "preview-element":
      return "crosshair"
    case "preview-region":
      return "square"
    case "preview-annotation":
      return "pencil"
  }
}

export const fileAttachmentIconName = (category: AttachmentCategory): IconName => {
  switch (category) {
    case "code":
      return "file-code"
    case "xlsx":
    case "ods":
    case "csv":
      return "file-spreadsheet"
    case "image":
      return "image"
    case "pasted-text":
    case "text":
    case "pdf":
    case "docx":
    case "pptx":
    case "odt":
    case "odp":
    case "epub":
    case "ipynb":
    case "rtf":
      return "file-text"
    case "binary":
      return "paperclip"
  }
}

const contextChipPrefix = (kind: ContextChipKind): string => {
  switch (kind) {
    case "file":
      return "@"
    case "pr":
      return ""
    case "thread":
      return "@"
    case "session":
      return ""
    case "model":
      return "@"
    case "citation":
      return ""
    case "slash":
      return ""
    case "image":
    case "attachment":
    case "preview-element":
    case "preview-region":
    case "preview-annotation":
      return ""
  }
}

export interface ContextChipRenderOptions<Msg> {
  readonly chip: ContextChipRecord
  readonly removable?: boolean | undefined
  readonly onRemove?: ((id: string) => Msg) | undefined
  readonly compact?: boolean | undefined
}

export const renderContextChip = <Msg>(
  h: Html.H<Msg>,
  opts: ContextChipRenderOptions<Msg>
) => {
  const { chip, removable, onRemove, compact } = opts
  const isDiffReview = chip.meta?.["source"] === "diff-review"
  const isWebReader = chip.meta?.["source"] === "web-reader"
  const prefix = contextChipPrefix(chip.kind)
  const displayLabel =
    chip.kind === "citation"
      ? middleTruncateFileName(chip.label, compact ? 32 : 44)
      : middleTruncateFileName(
          prefix.length > 0 && !chip.label.startsWith(prefix)
            ? `${prefix}${chip.label}`
            : chip.label,
          compact ? 26 : 34
        )
  const diffNote =
    isDiffReview && !compact && chip.detail
      ? chip.detail.length > 48
        ? `${chip.detail.slice(0, 48)}…`
        : chip.detail
      : null
  const tooltip = chip.detail ? `${chip.label} — ${chip.detail}` : chip.label

  const thumbDataUrl = chip.meta?.["thumbDataUrl"]
  return h.span
    .class(compact ? "oa-context-chip oa-context-chip--compact" : "oa-context-chip")
    .attrs({
      "data-chip-kind": isWebReader ? "web-source" : chip.kind,
      "data-chip-id": chip.id,
      ...(isDiffReview && chip.meta?.["path"] ? { "data-chip-path": chip.meta["path"] } : {}),
      ...(isWebReader && chip.meta?.["url"] ? { "data-chip-url": chip.meta["url"] } : {}),
      "data-testid": "composer-context-chip",
      title: tooltip
    })
    .children(
      Icon(h, {
        name: isDiffReview
          ? "message-square"
          : isWebReader
            ? "globe"
            : contextChipIconName(chip.kind),
        size: 14,
        className: "shrink-0 opacity-75"
      }),
      thumbDataUrl && thumbDataUrl.startsWith("data:image/")
        ? h.img
            .class("oa-composer-context-chip-thumb")
            .attrs({ src: thumbDataUrl, alt: chip.label })
        : null,
      h.span.class("oa-context-chip-label").children(displayLabel),
      diffNote !== null ? h.span.class("oa-context-chip-meta").children(diffNote) : null,
      removable && onRemove
        ? primitiveButton(h)
            .class("oa-context-chip-remove")
            .attrs({
              type: "button",
              "aria-label": `Remove ${chip.label}`,
              title: `Remove ${chip.label}`,
              "data-testid": "composer-context-chip-remove"
            })
            .on("click", () => onRemove(chip.id))
            .children(Icon(h, { name: "x", size: 14 }))
        : null
    )
}

export interface FileAttachmentChipRenderOptions<Msg> {
  readonly file: FileAttachmentRef
  readonly removable?: boolean | undefined
  readonly onRemove?: ((id: string) => Msg) | undefined
  readonly compact?: boolean | undefined
}

export const renderFileAttachmentChip = <Msg>(
  h: Html.H<Msg>,
  opts: FileAttachmentChipRenderOptions<Msg>
) => {
  const { file, removable, onRemove, compact } = opts
  const displayName = middleTruncateFileName(file.name, compact ? 24 : 30)
  const pageSummary =
    typeof file.pageCount === "number" && file.pageCount > 0
      ? `${file.pageCount} ${file.pageCount === 1 ? "page" : "pages"}`
      : ""
  const metaText =
    file.status === "uploading"
      ? "Extracting…"
      : file.status === "error"
        ? file.error || "Failed"
        : pageSummary
          ? `${pageSummary} · ${formatByteSize(file.sizeBytes)}`
          : formatByteSize(file.sizeBytes)

  return h.span
    .class(compact ? "oa-context-chip oa-context-chip--compact" : "oa-context-chip")
    .attrs({
      "data-chip-kind": "attachment",
      "data-file-category": file.category,
      "data-file-status": file.status,
      "data-testid": "composer-file-attachment",
      title: `${file.name} (${file.mimeType}, ${formatByteSize(file.sizeBytes)}${pageSummary ? `, ${pageSummary}` : ""})`
    })
    .children(
      file.status === "uploading"
        ? RingGlyph(h, { state: "working", size: 12, decorative: true })
        : Icon(h, {
            name: fileAttachmentIconName(file.category),
            size: 14,
            className: "shrink-0 opacity-75"
          }),
      h.span.class("oa-context-chip-label").children(displayName),
      h.span.class("oa-context-chip-meta").children(metaText),
      removable && onRemove
        ? primitiveButton(h)
            .class("oa-context-chip-remove")
            .attrs({
              type: "button",
              "aria-label": `Remove ${file.name}`,
              title: `Remove ${file.name}`,
              "data-testid": "composer-file-attachment-remove"
            })
            .on("click", () => onRemove(file.id))
            .children(Icon(h, { name: "x", size: 14 }))
        : null
    )
}

export const UserMessageContextChips = <Msg>(
  h: Html.H<Msg>,
  opts: {
    readonly chips?: ReadonlyArray<ContextChipRecord> | undefined
    readonly fileAttachments?: ReadonlyArray<FileAttachmentRef> | undefined
  }
) => {
  const chips = opts.chips ?? []
  const files = opts.fileAttachments ?? []
  if (chips.length === 0 && files.length === 0) return null
  return h.div
    .class("oa-message-context-chips")
    .attrs({ "data-testid": "message-context-chips" })
    .children(
      ...chips.map((chip) => renderContextChip(h, { chip, compact: true })),
      ...files.map((file) => renderFileAttachmentChip(h, { file, compact: true }))
    )
}

export interface ContextChipOptions<Msg> {
  readonly chip: DiffReviewCommentChip
  readonly onRemove: (id: string) => Msg
}

export const ContextChip = <Msg>(h: Html.H<Msg>, options: ContextChipOptions<Msg>) =>
  renderContextChip(h, {
    chip: diffReviewCommentToContextChip(options.chip),
    removable: true,
    onRemove: options.onRemove
  })

export interface ContextChipStripOptions<Msg> {
  readonly chips: ReadonlyArray<DiffReviewCommentChip>
  readonly onRemove: (id: string) => Msg
  readonly onClearAll?: (() => Msg) | undefined
}

export const ContextChipStrip = <Msg>(
  h: Html.H<Msg>,
  options: ContextChipStripOptions<Msg>
) => {
  if (options.chips.length === 0) return null
  return h.div
    .class("oa-context-chip-strip")
    .attrs({ "data-testid": "composer-context-chips" })
    .children(
      ...options.chips.map((chip) => ContextChip(h, { chip, onRemove: options.onRemove })),
      options.onClearAll && options.chips.length > 1
        ? primitiveButton(h)
            .class("oa-context-chip-clear")
            .attrs({
              type: "button",
              "aria-label": "Clear all review comments",
              "data-testid": "composer-context-chips-clear"
            })
            .on("click", options.onClearAll)
            .children("Clear all")
        : null
    )
}
