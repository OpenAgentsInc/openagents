// Firm reason: 6 (Approved @openagentsinc/ui Darklit modal rendering live MCP App interactive decision surfaces with revisions, share link, and Send-to-agent feedback loop, #14489).
import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { LibraryRevisionRecordSchema } from "@openagentsinc/shared/pro-work-and-surfaces.ts"
import { ProjectLibraryItem } from "@openagentsinc/shared/teams-projects.ts"
import { McpAppFrame } from "@openagentsinc/ui/ai"
import { Icon } from "@openagentsinc/ui/icons"
import { Alert, Badge, Button, Dialog, MarkdownView, Textarea } from "@openagentsinc/ui/primitives"
import { isMcpAppSurfaceLibraryItem } from "@openagentsinc/ui/workbench"
import {
  ExecuteProjectSurfaceBridgeCommand,
  ProjectSurfaceRevisionsQuery,
  SurfaceMutationAck
} from "../queries/ProPrimitivesQueries.ts"

export const ProjectArtifactSurfaceModalProps = Schema.Struct({
  projectId: Schema.String,
  artifact: ProjectLibraryItem,
  coordinatorConversationId: Schema.optional(Schema.String)
})
export type ProjectArtifactSurfaceModalProps = typeof ProjectArtifactSurfaceModalProps.Type

const ProjectArtifactSurfaceModalModel = Schema.Struct({
  selectedRevisionNumber: Schema.NullOr(Schema.Number),
  latestHtmlOverride: Schema.NullOr(Schema.String),
  feedbackDraft: Schema.String,
  busy: Schema.Boolean,
  copiedLink: Schema.Boolean,
  notice: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
  revRefresh: Schema.Number
})

const ProjectArtifactSurfaceModalMessage = UiSchema.TaggedEnum({
  Closed: {},
  PickedRevision: { revisionNumber: Schema.NullOr(Schema.Number) },
  UpdatedFeedbackDraft: { value: Schema.String },
  ClickedSendToAgent: {},
  ClickedCopyLink: {},
  CopiedLinkResult: { ok: Schema.Boolean },
  ReceivedBridgeToolCall: { name: Schema.String, argumentsJson: Schema.String },
  ReceivedBridgeAppMessage: { text: Schema.String },
  SettledBridge: { result: SurfaceMutationAck }
})

export const ProjectArtifactSurfaceModalEvents = UiSchema.TaggedEnum({
  Closed: {},
  MutatedSurface: {}
})

const CopySurfaceLinkCommand = Command.make(
  "openagents/CopySurfaceLink",
  { args: { url: Schema.String }, mode: "queue" },
  ({ url }) =>
    Effect.promise(async () => {
      try {
        if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(url)
          return ProjectArtifactSurfaceModalMessage.CopiedLinkResult({ ok: true })
        }
      } catch {
        // ignore clipboard permission errors
      }
      return ProjectArtifactSurfaceModalMessage.CopiedLinkResult({ ok: false })
    })
)

const buildSurfaceShareUrl = (projectId: string, itemId: string): string => {
  const path = `/projects/${encodeURIComponent(projectId)}?artifact=${encodeURIComponent(itemId)}`
  if (typeof window !== "undefined" && window.location?.origin) {
    return `${window.location.origin}${path}`
  }
  return path
}

const buildBridgePayloadFromToolCall = (
  name: string,
  argumentsJson: string,
  defaultConversationId: string | undefined
): string => {
  try {
    const parsed = JSON.parse(argumentsJson) as Record<string, unknown>
    if (
      parsed["action"] === "resolve_interactions" ||
      parsed["action"] === "submit_turn" ||
      parsed["action"] === "patch_work_items"
    ) {
      return JSON.stringify({
        ...parsed,
        ...(parsed["action"] === "submit_turn" &&
        !parsed["targetConversationId"] &&
        defaultConversationId
          ? { targetConversationId: defaultConversationId }
          : {})
      })
    }
    return JSON.stringify({
      action: "submit_turn",
      ...(defaultConversationId ? { targetConversationId: defaultConversationId } : {}),
      turnText: `[Surface Tool: ${name}] ${argumentsJson}`,
      summaryNote: `${name} invoked`
    })
  } catch {
    return JSON.stringify({
      action: "submit_turn",
      ...(defaultConversationId ? { targetConversationId: defaultConversationId } : {}),
      turnText: `[Surface Tool: ${name}] ${argumentsJson}`,
      summaryNote: `${name} invoked`
    })
  }
}

export const ProjectArtifactSurfaceModal = Html.component({
  name: "ProjectArtifactSurfaceModal",
  props: ProjectArtifactSurfaceModalProps,
  model: ProjectArtifactSurfaceModalModel,
  message: ProjectArtifactSurfaceModalMessage,
  events: ProjectArtifactSurfaceModalEvents,
  queries: {
    revisions: {
      query: ProjectSurfaceRevisionsQuery,
      args: ($) =>
        isMcpAppSurfaceLibraryItem($.props.artifact)
          ? {
              projectId: $.props.projectId,
              itemId: $.props.artifact.id,
              refresh: $.model.revRefresh
            }
          : undefined
    }
  },
  restore: false
}).make({
  init: () => ({
    selectedRevisionNumber: null,
    latestHtmlOverride: null,
    feedbackDraft: "",
    busy: false,
    copiedLink: false,
    notice: null,
    error: null,
    revRefresh: 0
  }),

  update: {
    Closed: ($) => $.emit(ProjectArtifactSurfaceModalEvents.Closed()),

    PickedRevision: ($, { revisionNumber }) =>
      $.evolve({ selectedRevisionNumber: revisionNumber }),

    UpdatedFeedbackDraft: ($, { value }) => $.evolve({ feedbackDraft: value }),

    ClickedCopyLink: ($) =>
      $.evolve({ copiedLink: true }).run(
        CopySurfaceLinkCommand.make({
          url: buildSurfaceShareUrl($.props.projectId, $.props.artifact.id)
        })
      ),

    CopiedLinkResult: ($) => $.evolve({ copiedLink: true, notice: "Link copied." }),

    ClickedSendToAgent: ($) => {
      const text = $.model.feedbackDraft.trim()
      if (text.length === 0 || $.model.busy) return $.model
      const targetConv =
        $.props.artifact.sourceConversationId ?? $.props.coordinatorConversationId
      const payloadJson = JSON.stringify({
        action: "submit_turn",
        ...(targetConv ? { targetConversationId: targetConv } : {}),
        turnText: text,
        summaryNote: text.slice(0, 140)
      })
      return $.evolve({
        busy: true,
        feedbackDraft: "",
        notice: null,
        error: null
      }).run(
        Command.map(
          ExecuteProjectSurfaceBridgeCommand.make({
            projectId: $.props.projectId,
            itemId: $.props.artifact.id,
            payloadJson
          }),
          (result) => ProjectArtifactSurfaceModalMessage.SettledBridge({ result })
        )
      )
    },

    ReceivedBridgeToolCall: ($, { argumentsJson, name }) => {
      const targetConv =
        $.props.artifact.sourceConversationId ?? $.props.coordinatorConversationId
      const payloadJson = buildBridgePayloadFromToolCall(name, argumentsJson, targetConv)
      return $.evolve({ busy: true, notice: null, error: null }).run(
        Command.map(
          ExecuteProjectSurfaceBridgeCommand.make({
            projectId: $.props.projectId,
            itemId: $.props.artifact.id,
            payloadJson
          }),
          (result) => ProjectArtifactSurfaceModalMessage.SettledBridge({ result })
        )
      )
    },

    ReceivedBridgeAppMessage: ($, { text }) => {
      const clean = text.trim()
      if (clean.length === 0) return $.model
      const targetConv =
        $.props.artifact.sourceConversationId ?? $.props.coordinatorConversationId
      const payloadJson = JSON.stringify({
        action: "submit_turn",
        ...(targetConv ? { targetConversationId: targetConv } : {}),
        turnText: clean,
        summaryNote: clean.slice(0, 140)
      })
      return $.evolve({ busy: true, notice: null, error: null }).run(
        Command.map(
          ExecuteProjectSurfaceBridgeCommand.make({
            projectId: $.props.projectId,
            itemId: $.props.artifact.id,
            payloadJson
          }),
          (result) => ProjectArtifactSurfaceModalMessage.SettledBridge({ result })
        )
      )
    },

    SettledBridge: ($, { result }) =>
      result._tag === "Ok"
        ? $.evolve({
            busy: false,
            notice: result.message,
            error: null,
            selectedRevisionNumber: null,
            latestHtmlOverride: result.revision?.content ?? $.model.latestHtmlOverride,
            revRefresh: $.model.revRefresh + 1
          }).emit(ProjectArtifactSurfaceModalEvents.MutatedSurface())
        : $.evolve({
            busy: false,
            error: result.message
          })
  },

  view: (h, model) => {
    const artifact = h.props.artifact
    const isSurface = isMcpAppSurfaceLibraryItem(artifact)
    const revisions: ReadonlyArray<typeof LibraryRevisionRecordSchema.Type> =
      h.queries.revisions && AsyncResult.isSuccess(h.queries.revisions)
        ? h.queries.revisions.value.revisions
        : []
    const latestRevNumber = revisions[0]?.revision ?? 1
    const displayedRevNumber = model.selectedRevisionNumber ?? latestRevNumber
    const displayedRevRecord =
      revisions.find((r) => r.revision === displayedRevNumber) ?? revisions[0] ?? null
    const isHistorical =
      model.selectedRevisionNumber !== null && model.selectedRevisionNumber !== latestRevNumber
    const activeHtml = isHistorical
      ? (displayedRevRecord?.content ?? artifact.content)
      : (model.latestHtmlOverride ?? displayedRevRecord?.content ?? artifact.content)

    return Dialog(h, {
      key: `artifact-dialog-${artifact.id}`,
      open: true,
      title: artifact.title,
      size: "lg",
      testId: "project-artifact-dialog",
      onClose: ProjectArtifactSurfaceModalMessage.Closed(),
      children: h.div.class("flex max-h-[80vh] flex-col gap-3 overflow-y-auto p-4").children(
        // Top action & revision bar
        h.div.class("flex flex-wrap items-center justify-between gap-2").children(
          h.div.class("flex flex-wrap items-center gap-1.5").children(
            isSurface
              ? Badge(h, {
                  color: isHistorical ? "warning" : "secondary",
                  variant: "soft",
                  size: "sm",
                  pill: true,
                  attrs: { "data-testid": "surface-active-revision-badge" },
                  children: isHistorical
                    ? `r${displayedRevNumber} (historical)`
                    : `r${displayedRevNumber}`
                })
              : null,
            ...revisions.map((rev) => {
              const isLatest = rev.revision === latestRevNumber
              const isSelected = displayedRevNumber === rev.revision
              return Button(h, {
                key: `rev-pill-${rev.revisionId}`,
                color: isSelected ? "primary" : "secondary",
                variant: isSelected ? "solid" : "ghost",
                size: "3xs",
                attrs: {
                  "data-testid": `surface-rev-pill-${rev.revision}`,
                  title: rev.revisionId
                },
                onClick: ProjectArtifactSurfaceModalMessage.PickedRevision({
                  revisionNumber: isLatest ? null : rev.revision
                }),
                children: `r${rev.revision}`
              })
            }),
            displayedRevRecord
              ? h.span
                  .attrs({ "data-testid": "surface-active-rev-id" })
                  .class("font-mono text-xs text-tertiary")
                  .children(displayedRevRecord.revisionId)
              : null
          ),
          Button(h, {
            color: "secondary",
            variant: "outline",
            size: "2xs",
            attrs: { "data-testid": "surface-copy-link-btn" },
            onClick: ProjectArtifactSurfaceModalMessage.ClickedCopyLink(),
            children: [
              Icon(h, { name: model.copiedLink ? "check" : "copy", size: 14 }),
              h.span(model.copiedLink ? "Copied" : "Copy link")
            ]
          })
        ),

        model.error
          ? Alert(h, { color: "danger", variant: "soft", description: model.error })
          : null,
        model.notice
          ? Alert(h, { color: "info", variant: "soft", description: model.notice })
          : null,

        isSurface
          ? h.div.class("flex flex-col gap-3").children(
              McpAppFrame(h, {
                key: `mcp-surface-${artifact.id}-r${displayedRevNumber}-${activeHtml.length}`,
                props: {
                  title: artifact.title,
                  serverName: "openagents.surface",
                  html: activeHtml,
                  initialHeight: 440,
                  confirmToolCalls: false,
                  prefersBorder: true,
                  testId: "project-surface-mcp-frame"
                },
                onEmit: {
                  RequestedToolCall: ({ argumentsJson, name }) =>
                    ProjectArtifactSurfaceModalMessage.ReceivedBridgeToolCall({
                      name,
                      argumentsJson
                    }),
                  SentAppMessage: ({ text }) =>
                    ProjectArtifactSurfaceModalMessage.ReceivedBridgeAppMessage({ text }),
                  RequestedOpenLink: () => undefined
                }
              }),

              // Lavish feedback loop: add notes/decisions and send directly back to the agent thread
              h.div
                .attrs({ "data-testid": "surface-feedback-box" })
                .class("flex flex-col gap-2 rounded-lg border border-subtle bg-surface-tertiary p-3")
                .children(
                  Textarea(h, {
                    value: model.feedbackDraft,
                    placeholder: "Add notes or answer decisions, then send back to the agent…",
                    rows: 2,
                    size: "sm",
                    attrs: {
                      "aria-label": "Feedback for agent",
                      "data-testid": "surface-feedback-input"
                    },
                    onInput: (value) =>
                      ProjectArtifactSurfaceModalMessage.UpdatedFeedbackDraft({ value })
                  }),
                  h.div.class("flex items-center justify-between gap-2").children(
                    h.span
                      .class("text-xs text-tertiary")
                      .children("Sends feedback to the project thread and records a new revision."),
                    Button(h, {
                      color: "primary",
                      variant: "solid",
                      size: "xs",
                      loading: model.busy,
                      disabled: model.busy || model.feedbackDraft.trim().length === 0,
                      attrs: { "data-testid": "surface-send-to-agent-btn" },
                      onClick: ProjectArtifactSurfaceModalMessage.ClickedSendToAgent(),
                      children: "Send to agent"
                    })
                  )
                )
            )
          : MarkdownView(h, { content: artifact.content })
      )
    })
  }
})
