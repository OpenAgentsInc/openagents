// Firm reason: 6 (Approved @openagentsinc/ui monochrome Effect v4 workbench component for MCP Apps live interactive surface canvas host and artv_ revision selector).
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { LibraryRevisionRecordSchema } from "@openagentsinc/shared/pro-work-and-surfaces.ts"
import { ProjectLibraryItem } from "@openagentsinc/shared/teams-projects.ts"
import { McpAppFrame } from "../ai/index.ts"
import { Icon } from "../icons/index.ts"
import { Badge, Button, Input, Select } from "../primitives/index.ts"

export const isMcpAppSurfaceLibraryItem = (item: ProjectLibraryItem): boolean =>
  item.mimeType.trim().toLowerCase().includes("profile=mcp-app")

export const ProjectSurfaceCanvasPanelProps = Schema.Struct({
  surfaces: Schema.Array(ProjectLibraryItem),
  revisions: Schema.Array(LibraryRevisionRecordSchema),
  selectedItemId: Schema.NullOr(Schema.String),
  selectedRevisionNumber: Schema.NullOr(Schema.Number),
  latestHtmlOverride: Schema.optional(Schema.NullOr(Schema.String)),
  busy: Schema.optional(Schema.Boolean)
})
export type ProjectSurfaceCanvasPanelProps = typeof ProjectSurfaceCanvasPanelProps.Type

export const ProjectSurfaceCanvasPanelModel = Schema.Struct({
  composerOpen: Schema.Boolean,
  titleDraft: Schema.String,
  promptDraft: Schema.String
})
export type ProjectSurfaceCanvasPanelModel = typeof ProjectSurfaceCanvasPanelModel.Type

export const ProjectSurfaceCanvasPanelMessage = UiSchema.TaggedEnum({
  ToggledComposer: {},
  UpdatedTitleDraft: { value: Schema.String },
  UpdatedPromptDraft: { value: Schema.String },
  SubmittedPublishSurface: {},
  PickedSurfaceItem: { itemId: Schema.String },
  ClickedRevisionPill: { revisionNumber: Schema.NullOr(Schema.Number) },
  ReceivedBridgeToolCall: {
    itemId: Schema.String,
    name: Schema.String,
    argumentsJson: Schema.String
  },
  ReceivedBridgeAppMessage: {
    itemId: Schema.String,
    text: Schema.String
  }
})
export type ProjectSurfaceCanvasPanelMessage = typeof ProjectSurfaceCanvasPanelMessage.Type

export const ProjectSurfaceCanvasPanelEvents = UiSchema.TaggedEnum({
  PickedSurface: { itemId: Schema.String },
  PickedRevision: { revisionNumber: Schema.NullOr(Schema.Number) },
  RequestedPublishSurface: { title: Schema.String, prompt: Schema.String },
  RequestedSurfaceBridge: { itemId: Schema.String, payloadJson: Schema.String }
})
export type ProjectSurfaceCanvasPanelEvents = typeof ProjectSurfaceCanvasPanelEvents.Type

export const ProjectSurfaceCanvasPanel = Html.component({
  name: "ProjectSurfaceCanvasPanel",
  props: ProjectSurfaceCanvasPanelProps,
  model: ProjectSurfaceCanvasPanelModel,
  message: ProjectSurfaceCanvasPanelMessage,
  events: ProjectSurfaceCanvasPanelEvents,
  restore: false
}).make({
  init: () => ({
    composerOpen: false,
    titleDraft: "",
    promptDraft: "Keep Full Scope | Keep Reduced Scope | Defer Next Cycle | Cut"
  }),

  update: {
    ToggledComposer: ($) => $.evolve({ composerOpen: !$.model.composerOpen }),
    UpdatedTitleDraft: ($, { value }) => $.evolve({ titleDraft: value }),
    UpdatedPromptDraft: ($, { value }) => $.evolve({ promptDraft: value }),

    SubmittedPublishSurface: ($) => {
      const title = $.model.titleDraft.trim()
      const prompt = $.model.promptDraft.trim()
      if (!title) return $.model
      return $.evolve({
        composerOpen: false,
        titleDraft: ""
      }).emit(
        ProjectSurfaceCanvasPanelEvents.RequestedPublishSurface({
          title,
          prompt: prompt || title
        })
      )
    },

    PickedSurfaceItem: ($, { itemId }) =>
      $.emit(ProjectSurfaceCanvasPanelEvents.PickedSurface({ itemId })),

    ClickedRevisionPill: ($, { revisionNumber }) =>
      $.emit(ProjectSurfaceCanvasPanelEvents.PickedRevision({ revisionNumber })),

    ReceivedBridgeToolCall: ($, { itemId, name, argumentsJson }) => {
      if (name !== "surface_bridge") return $.model
      return $.emit(
        ProjectSurfaceCanvasPanelEvents.RequestedSurfaceBridge({
          itemId,
          payloadJson: argumentsJson
        })
      )
    },

    ReceivedBridgeAppMessage: ($, { itemId, text }) => {
      const trimmed = text.trim()
      if (!trimmed) return $.model
      return $.emit(
        ProjectSurfaceCanvasPanelEvents.RequestedSurfaceBridge({
          itemId,
          payloadJson: JSON.stringify({
            action: "submit_turn",
            turnText: trimmed,
            summaryNote: trimmed.slice(0, 120)
          })
        })
      )
    }
  },

  view: (h, model) => {
    const surfaces = h.props.surfaces
    const activeSurface =
      (h.props.selectedItemId
        ? surfaces.find((s) => s.id === h.props.selectedItemId)
        : undefined) ?? surfaces[0] ?? null

    const revisions = h.props.revisions
    const latestRevRecord = revisions[0] ?? null
    const latestRevNumber = latestRevRecord?.revision ?? 1
    const selectedRevNumber = h.props.selectedRevisionNumber
    const displayedRevRecord =
      selectedRevNumber !== null
        ? (revisions.find((r) => r.revision === selectedRevNumber) ?? latestRevRecord)
        : latestRevRecord
    const displayedRevNumber = displayedRevRecord?.revision ?? latestRevNumber
    const isHistorical =
      selectedRevNumber !== null &&
      latestRevRecord !== null &&
      displayedRevNumber !== latestRevNumber

    const activeHtml = activeSurface
      ? isHistorical && displayedRevRecord
        ? displayedRevRecord.content
        : (h.props.latestHtmlOverride ?? latestRevRecord?.content ?? activeSurface.content)
      : ""

    const summaryLine =
      displayedRevRecord?.bridgeActionSummary ??
      displayedRevRecord?.summary ??
      activeSurface?.summary ??
      ""

    const canPublish = !h.props.busy && model.titleDraft.trim().length > 0

    return h.div
      .attrs({ "data-testid": "project-surface-canvas-panel" })
      .class("flex flex-col gap-2.5")
      .children(
        h.div.class("flex items-center justify-between gap-2 px-0.5").children(
          h.div.class("flex items-center gap-1.5").children(
            h.span
              .class("text-[11px] font-semibold uppercase tracking-wide text-tertiary")
              .children("Decision Canvas"),
            activeSurface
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
              : null
          ),
          Button(h, {
            color: "secondary",
            variant: "outline",
            size: "3xs",
            attrs: { "data-testid": "new-surface-toggle-btn" },
            onClick: ProjectSurfaceCanvasPanelMessage.ToggledComposer(),
            children: [
              Icon(h, { name: "plus", size: 11 }),
              h.span(model.composerOpen ? "Close" : "Surface")
            ]
          })
        ),

        model.composerOpen
          ? h.div
              .attrs({ "data-testid": "new-surface-form" })
              .class("flex flex-col gap-2 rounded-xl border border-default bg-surface p-3")
              .children(
                Input(h, {
                  size: "sm",
                  placeholder: "Surface title (e.g. Q1 Scope Tradeoffs)...",
                  value: model.titleDraft,
                  attrs: { "data-testid": "surface-title-input" },
                  onInput: (value) =>
                    ProjectSurfaceCanvasPanelMessage.UpdatedTitleDraft({ value })
                }),
                Input(h, {
                  size: "sm",
                  placeholder: "Options separated by | (e.g. Keep Full | Reduce | Defer)...",
                  value: model.promptDraft,
                  attrs: { "data-testid": "surface-prompt-input" },
                  onInput: (value) =>
                    ProjectSurfaceCanvasPanelMessage.UpdatedPromptDraft({ value })
                }),
                h.div.class("flex justify-end").children(
                  Button(h, {
                    color: "primary",
                    variant: "solid",
                    size: "2xs",
                    disabled: !canPublish,
                    attrs: { "data-testid": "surface-publish-btn" },
                    onClick: ProjectSurfaceCanvasPanelMessage.SubmittedPublishSurface(),
                    children: h.props.busy ? "Publishing..." : "Publish Surface"
                  })
                )
              )
          : null,

        activeSurface
          ? h.div
              .attrs({ "data-testid": "project-surface-active-card" })
              .class("flex flex-col gap-2 rounded-xl border border-subtle bg-surface p-2.5")
              .children(
                surfaces.length > 1
                  ? Select(h, {
                      key: "project-surface-select",
                      props: {
                        value: activeSurface.id,
                        items: surfaces.map((s) => ({
                          value: s.id,
                          label: s.title
                        })),
                        size: "xs",
                        ariaLabel: "Select decision surface",
                        testId: "surface-item-select"
                      },
                      onEmit: {
                        Picked: ({ value }) =>
                          ProjectSurfaceCanvasPanelMessage.PickedSurfaceItem({ itemId: value })
                      }
                    })
                  : null,

                revisions.length > 0
                  ? h.div
                      .attrs({ "data-testid": "surface-revisions-strip" })
                      .class("flex flex-wrap items-center justify-between gap-2")
                      .children(
                        h.div.class("flex flex-wrap items-center gap-1").children(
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
                              onClick: ProjectSurfaceCanvasPanelMessage.ClickedRevisionPill({
                                revisionNumber: isLatest ? null : rev.revision
                              }),
                              children: `r${rev.revision}`
                            })
                          })
                        ),
                        displayedRevRecord
                          ? h.span
                              .attrs({ "data-testid": "surface-active-rev-id" })
                              .class("font-mono text-[10px] text-tertiary")
                              .children(displayedRevRecord.revisionId)
                          : null
                      )
                  : null,

                summaryLine
                  ? h.div
                      .attrs({ "data-testid": "surface-revision-summary" })
                      .class("truncate text-[11px] text-secondary")
                      .children(summaryLine)
                  : null,

                McpAppFrame(h, {
                  key: `mcp-surface-${activeSurface.id}-r${displayedRevNumber}-${activeHtml.length}`,
                  props: {
                    title: activeSurface.title,
                    serverName: "openagents.surface",
                    html: activeHtml,
                    initialHeight: 340,
                    confirmToolCalls: false,
                    prefersBorder: true,
                    testId: "project-surface-mcp-frame"
                  },
                  onEmit: {
                    RequestedToolCall: ({ name, argumentsJson }) =>
                      ProjectSurfaceCanvasPanelMessage.ReceivedBridgeToolCall({
                        itemId: activeSurface.id,
                        name,
                        argumentsJson
                      }),
                    SentAppMessage: ({ text }) =>
                      ProjectSurfaceCanvasPanelMessage.ReceivedBridgeAppMessage({
                        itemId: activeSurface.id,
                        text
                      }),
                    RequestedOpenLink: () => undefined
                  }
                })
              )
          : null
      )
  }
})
