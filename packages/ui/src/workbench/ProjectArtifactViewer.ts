import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { ProjectLibraryItem } from "@openagentsinc/shared/teams-projects.ts"
import { McpAppFrame } from "../ai/index.ts"
import { Icon } from "../icons/index.ts"
import { DARKLIT_TOKENS } from "../tokens/index.ts"
import {
  Button,
  ButtonLink,
  Dialog,
  Image,
  MarkdownView,
  SegmentedControl,
  Textarea
} from "../primitives/index.ts"

const SUPPORTED_IMAGE_MIME_TYPES: ReadonlySet<string> = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif"
])

const escapeHtmlText = (value: string): string =>
  value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")

const wrapSvgInHtmlShell = (svgContent: string, title: string): string =>
  `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtmlText(title)}</title>
  <style>
    :root { color-scheme: dark; }
    html { margin: 0; height: 100%; overflow: hidden; overscroll-behavior: none; background: ${DARKLIT_TOKENS.void}; }
    body { margin: 0; position: fixed; inset: 0; overflow: auto; overscroll-behavior: none; background: ${DARKLIT_TOKENS.void}; display: flex; align-items: center; justify-content: center; padding: 16px; box-sizing: border-box; }
    svg { max-width: 100%; max-height: 100%; height: auto; display: block; }
  </style>
</head>
<body>${svgContent}</body>
</html>`

const isRawMarkupArtifact = (item: ProjectLibraryItem): boolean => {
  const mime = item.mimeType.trim().toLowerCase()
  const trimmed = item.content.trim()
  return (
    mime.includes("profile=mcp-app") ||
    mime === "text/html" ||
    mime.startsWith("text/html;") ||
    mime === "image/svg+xml" ||
    mime.startsWith("image/svg+xml;") ||
    /^<!doctype\s+html\b/i.test(trimmed) ||
    /^<html(\s|>)/i.test(trimmed) ||
    /^(?:<\?xml[\s\S]*?\?>\s*)?<svg(\s|>)/i.test(trimmed)
  )
}

export const detectArtifactInteractiveHtml = (
  item: ProjectLibraryItem
): { html: string; kind: "html" | "svg" | "mcp-app" } | null => {
  const mime = item.mimeType.trim().toLowerCase()
  const trimmed = item.content.trim()
  if (trimmed.length === 0) return null

  if (mime.includes("profile=mcp-app")) {
    return { html: item.content, kind: "mcp-app" }
  }

  if (
    mime === "text/html" ||
    mime.startsWith("text/html;") ||
    /^<!doctype\s+html\b/i.test(trimmed) ||
    /^<html(\s|>)/i.test(trimmed)
  ) {
    return { html: item.content, kind: "html" }
  }

  if (
    mime === "image/svg+xml" ||
    mime.startsWith("image/svg+xml;") ||
    /^(?:<\?xml[\s\S]*?\?>\s*)?<svg(\s|>)/i.test(trimmed)
  ) {
    return { html: wrapSvgInHtmlShell(trimmed, item.title), kind: "svg" }
  }

  const mcpAppFenceMatch = /```[ \t]*mcp-app\b[^\n]*\r?\n([\s\S]*?)```/i.exec(item.content)
  if (mcpAppFenceMatch?.[1] && mcpAppFenceMatch[1].trim().length > 0) {
    return { html: mcpAppFenceMatch[1].trim(), kind: "mcp-app" }
  }

  const htmlArtifactFenceMatch =
    /```[ \t]*html(?:[ \t]+|:)artifact\b[^\n]*\r?\n([\s\S]*?)```/i.exec(item.content)
  if (htmlArtifactFenceMatch?.[1] && htmlArtifactFenceMatch[1].trim().length > 0) {
    return { html: htmlArtifactFenceMatch[1].trim(), kind: "html" }
  }

  return null
}

export const isImageLibraryItem = (item: ProjectLibraryItem): boolean => {
  if (!item.storageId || item.storageId.trim().length === 0) return false
  const baseMime = item.mimeType.split(";")[0]?.trim().toLowerCase() ?? ""
  return SUPPORTED_IMAGE_MIME_TYPES.has(baseMime)
}

export const isPdfLibraryItem = (item: ProjectLibraryItem): boolean => {
  if (!item.storageId || item.storageId.trim().length === 0) return false
  const baseMime = item.mimeType.split(";")[0]?.trim().toLowerCase() ?? ""
  return baseMime === "application/pdf"
}

const hasExtractedDocumentText = (item: ProjectLibraryItem): boolean => {
  const trimmed = item.content.trim()
  return trimmed.length > 0 && !trimmed.startsWith("Binary file:") && !trimmed.startsWith("%PDF-")
}

const buildLibraryBlobUrl = (projectId: string, itemId: string): string =>
  `/api/projects/${encodeURIComponent(projectId)}/library/${encodeURIComponent(itemId)}/blob`

const formatArtifactSourceMarkdown = (
  item: ProjectLibraryItem,
  interactive: { readonly html: string; readonly kind: "html" | "svg" | "mcp-app" } | null
): string => {
  if (!interactive || !isRawMarkupArtifact(item)) {
    return item.content
  }
  const lang = interactive.kind === "svg" ? "xml" : "html"
  const fence = item.content.includes("```") ? "````" : "```"
  return `${fence}${lang}\n${item.content}\n${fence}`
}

export const ArtifactViewMode = Schema.Literals(["preview", "source"])
export type ArtifactViewMode = typeof ArtifactViewMode.Type

export const ProjectArtifactViewerProps = Schema.Struct({
  projectId: Schema.String,
  item: ProjectLibraryItem
})
export type ProjectArtifactViewerProps = typeof ProjectArtifactViewerProps.Type

export const ProjectArtifactViewerModel = Schema.Struct({
  viewMode: ArtifactViewMode,
  commentDraft: Schema.String
})
export type ProjectArtifactViewerModel = typeof ProjectArtifactViewerModel.Type

export const ProjectArtifactViewerMessage = UiSchema.TaggedEnum({
  RequestedCloseDialog: {},
  PickedViewMode: { mode: ArtifactViewMode },
  UpdatedCommentDraft: { value: Schema.String },
  SubmittedCommentForm: {},
  ClickedOpenSourceThread: {},
  SentMcpAppMessage: { text: Schema.String }
})
export type ProjectArtifactViewerMessage = typeof ProjectArtifactViewerMessage.Type

export const ProjectArtifactViewerEvents = UiSchema.TaggedEnum({
  RequestedClose: {},
  RequestedOpenSourceThread: { conversationId: Schema.String },
  SubmittedComment: { itemId: Schema.String, text: Schema.String },
  RequestedMcpAppMessage: { text: Schema.String }
})
export type ProjectArtifactViewerEvents = typeof ProjectArtifactViewerEvents.Type

export const ProjectArtifactViewer = Html.component({
  name: "ProjectArtifactViewer",
  props: ProjectArtifactViewerProps,
  model: ProjectArtifactViewerModel,
  message: ProjectArtifactViewerMessage,
  events: ProjectArtifactViewerEvents,
  restore: false
}).make({
  init: () => ({
    viewMode: "preview" as const,
    commentDraft: ""
  }),

  update: {
    RequestedCloseDialog: ($) => $.emit(ProjectArtifactViewerEvents.RequestedClose()),

    PickedViewMode: ($, { mode }) => $.evolve({ viewMode: mode }),

    UpdatedCommentDraft: ($, { value }) => $.evolve({ commentDraft: value }),

    SubmittedCommentForm: ($) => {
      const text = $.model.commentDraft.trim()
      if (text.length === 0) return $.model
      return $.evolve({ commentDraft: "" }).emit(
        ProjectArtifactViewerEvents.SubmittedComment({
          itemId: $.props.item.id,
          text
        })
      )
    },

    ClickedOpenSourceThread: ($) => {
      const conversationId = $.props.item.sourceConversationId
      if (!conversationId) return $.model
      return $.emit(
        ProjectArtifactViewerEvents.RequestedOpenSourceThread({ conversationId })
      )
    },

    SentMcpAppMessage: ($, { text }) =>
      $.emit(ProjectArtifactViewerEvents.RequestedMcpAppMessage({ text }))
  },

  view: (h, model) => {
    const { projectId, item } = h.props
    const interactive = detectArtifactInteractiveHtml(item)
    const isImage = isImageLibraryItem(item)
    const isPdf = isPdfLibraryItem(item)
    const pdfHasText = isPdf && hasExtractedDocumentText(item)
    const hasBlob = Boolean(item.storageId && item.storageId.trim().length > 0)
    const blobUrl = buildLibraryBlobUrl(projectId, item.id)
    const showModeToggle = interactive !== null || pdfHasText
    const showToolbar = showModeToggle || hasBlob

    const mainContent =
      interactive !== null && model.viewMode === "preview"
        ? McpAppFrame(h, {
          key: `artifact-mcp-app-${item.id}`,
          props: {
            title: item.title,
            html: interactive.html,
            initialHeight: 380,
            prefersBorder: false,
            testId: "artifact-viewer-mcp-app"
          },
          onEmit: {
            SentAppMessage: ({ text }) =>
              ProjectArtifactViewerMessage.SentMcpAppMessage({ text }),
            RequestedToolCall: () => undefined,
            RequestedOpenLink: () => undefined
          }
        })
        : isPdf && model.viewMode === "preview"
          ? h.iframe
            .attrs({
              src: blobUrl,
              title: item.title,
              "data-testid": "artifact-viewer-pdf"
            })
            .class("h-[56vh] w-full rounded-lg border border-subtle bg-surface")
          : isImage
            ? h.div.class("flex flex-col items-center gap-3").children(
              Image(h, {
                src: blobUrl,
                alt: item.title,
                className: "max-h-[52vh] w-auto max-w-full rounded-lg object-contain",
                attrs: {
                  "data-testid": "artifact-viewer-image"
                }
              }),
              item.content.trim().length > 0
                ? h.div.class("w-full border-t border-subtle pt-3").children(
                  MarkdownView(h, { content: item.content })
                )
                : null
            )
            : MarkdownView(h, {
              content: formatArtifactSourceMarkdown(item, interactive)
            })

    return Dialog(h, {
      key: `artifact-viewer-${item.id}`,
      open: true,
      onClose: ProjectArtifactViewerMessage.RequestedCloseDialog(),
      title: item.title,
      description: `${item.folder} · ${item.mimeType}`,
      size: "lg",
      testId: "artifact-viewer-dialog",
      children: h.div.class("grid grid-cols-1 gap-4 lg:grid-cols-3").children(
        h.div.class("flex flex-col gap-2.5 lg:col-span-2").children(
          showToolbar
            ? h.div.class("flex flex-wrap items-center justify-between gap-2").children(
              showModeToggle
                ? SegmentedControl(h, {
                  key: `artifact-view-mode-${item.id}`,
                  value: model.viewMode,
                  size: "sm",
                  ariaLabel: "Artifact view mode",
                  testId: "artifact-viewer-mode-toggle",
                  options: [
                    { value: "preview", label: "Preview" },
                    { value: "source", label: isPdf ? "Extracted Text" : "Source" }
                  ],
                  onChange: (value) =>
                    value === "preview" || value === "source"
                      ? ProjectArtifactViewerMessage.PickedViewMode({ mode: value })
                      : undefined
                })
                : h.span(""),
              hasBlob
                ? ButtonLink(h, {
                  href: blobUrl,
                  external: true,
                  color: "secondary",
                  variant: "outline",
                  size: "xs",
                  attrs: {
                    target: "_blank",
                    rel: "noopener noreferrer",
                    "data-testid": "artifact-viewer-download-link"
                  },
                  children: [Icon(h, { name: "arrow-down", size: 14 }), h.span("Download")]
                })
                : null
            )
            : null,
          h.div
            .attrs({ "data-testid": "artifact-viewer-markdown" })
            .class(
              (interactive !== null || isPdf) && model.viewMode === "preview"
                ? "max-h-[60vh] overflow-y-auto rounded-xl border border-subtle bg-surface-secondary p-2 text-xs"
                : "max-h-[60vh] overflow-y-auto rounded-xl border border-subtle bg-surface-secondary p-4 text-xs"
            )
            .children(mainContent)
        ),
        h.div.class("flex flex-col gap-3").children(
          item.sourceConversationId
            ? Button(h, {
              color: "secondary",
              variant: "outline",
              size: "xs",
              attrs: { "data-testid": "artifact-viewer-source-thread-btn" },
              onClick: ProjectArtifactViewerMessage.ClickedOpenSourceThread(),
              children: [Icon(h, { name: "git-branch", size: 14 }), h.span("View source thread")]
            })
            : null,
          h.span.class("text-xs font-medium text-primary").children(
            `Comments (${item.comments.length})`
          ),
          h.div.class("flex max-h-56 flex-col gap-2 overflow-y-auto").children(
            item.comments.length === 0
              ? h.span.class("text-xs text-tertiary").children("No comments yet.")
              : h.div.class("flex flex-col gap-2").children(
                ...item.comments.map((cmt) =>
                  h.div
                    .key(cmt.id)
                    .class(
                      "flex flex-col gap-0.5 rounded-lg border border-subtle bg-surface-secondary p-2.5 text-xs"
                    )
                    .children(
                      h.span.class("font-medium text-primary").children(cmt.authorLabel),
                      h.span.class("text-secondary").children(cmt.text)
                    )
                )
              )
          ),
          h.div.class("flex flex-col gap-1.5").children(
            Textarea(h, {
              value: model.commentDraft,
              placeholder: "Leave a comment on this artifact…",
              rows: 2,
              size: "sm",
              attrs: {
                "aria-label": "Artifact comment",
                "data-testid": "artifact-comment-input"
              },
              onInput: (value) =>
                ProjectArtifactViewerMessage.UpdatedCommentDraft({ value })
            }),
            Button(h, {
              color: "primary",
              variant: "solid",
              size: "xs",
              disabled: model.commentDraft.trim().length === 0,
              attrs: { "data-testid": "artifact-comment-submit-btn" },
              onClick: ProjectArtifactViewerMessage.SubmittedCommentForm(),
              children: "Post Comment"
            })
          )
        )
      )
    })
  }
})
