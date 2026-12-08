import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { InteractionRecord } from "@openagentsinc/shared/interactions.ts"
import {
  ProjectLibraryItem,
  ProjectThreadSummary
} from "@openagentsinc/shared/teams-projects.ts"
import { Icon } from "../icons/index.ts"
import { primitiveButton } from "../primitives/ControlPrimitives.ts"
import { Button } from "../primitives/index.ts"
import { RingGlyph, type RingGlyphOptions } from "../RingGlyph.ts"

export type ProjectRightTab = "threads" | "context" | "scheduled"

export interface ProjectPaneHeaderOptions<Msg> {
  readonly activeTab: ProjectRightTab
  readonly waitingCount: number
  readonly searchOpen: boolean
  readonly expanded: boolean
  readonly isMobile?: boolean | undefined
  readonly onSelectTab: (tab: ProjectRightTab) => Msg
  readonly onNewThread: Msg
  readonly onToggleSearch: Msg
  readonly onToggleExpand: Msg
  readonly onClose: Msg
}

/**
 * Single 44px Darklit top bar for the right Project workspace pane:
 * `Threads [N]` | `Context` | `Scheduled` on the left, `+` `🔍` `⤢` `◫` on the right.
 */
export const ProjectPaneHeader = <Msg>(
  h: Html.H<Msg>,
  opts: ProjectPaneHeaderOptions<Msg>
) => {
  const iconBtn = (
    icon: "plus" | "search" | "maximize-2" | "minimize-2" | "panel-right" | "x",
    label: string,
    testId: string,
    onClick: Msg,
    active = false
  ) =>
    primitiveButton(h)
      .attrs({
        type: "button",
        title: label,
        "aria-label": label,
        "data-testid": testId,
        "data-active": active ? "true" : undefined
      })
      .class("oa-proj-tab !px-1.5")
      .on("click", onClick)
      .children(Icon(h, { name: icon, size: 14 }))

  return h.div
    .attrs({ "data-testid": "project-pane-header" })
    .class("oa-proj-pane-header")
    .children(
      h.div.attrs({ role: "tablist", "aria-label": "Project views" }).class("oa-proj-tabs").children(
        primitiveButton(h)
          .attrs({
            type: "button",
            role: "tab",
            "aria-selected": opts.activeTab === "threads" ? "true" : "false",
            "data-active": opts.activeTab === "threads" ? "true" : undefined,
            "data-testid": "project-tab-threads"
          })
          .class("oa-proj-tab")
          .on("click", opts.onSelectTab("threads"))
          .children(
            h.span("Threads"),
            opts.waitingCount > 0
              ? h.span
                  .attrs({ "data-testid": "project-tab-threads-count" })
                  .class("oa-proj-tab-count")
                  .children(String(opts.waitingCount))
              : null
          ),
        primitiveButton(h)
          .attrs({
            type: "button",
            role: "tab",
            "aria-selected": opts.activeTab === "context" ? "true" : "false",
            "data-active": opts.activeTab === "context" ? "true" : undefined,
            "data-testid": "project-tab-context"
          })
          .class("oa-proj-tab")
          .on("click", opts.onSelectTab("context"))
          .children(h.span("Context")),
        primitiveButton(h)
          .attrs({
            type: "button",
            role: "tab",
            "aria-selected": opts.activeTab === "scheduled" ? "true" : "false",
            "data-active": opts.activeTab === "scheduled" ? "true" : undefined,
            "data-testid": "project-tab-scheduled"
          })
          .class("oa-proj-tab")
          .on("click", opts.onSelectTab("scheduled"))
          .children(h.span("Scheduled"))
      ),
      h.div.class("oa-proj-pane-actions").children(
        iconBtn("plus", "New thread", "overview-new-thread-btn", opts.onNewThread),
        opts.activeTab === "threads"
          ? iconBtn(
              "search",
              "Search threads",
              "project-threads-search-toggle",
              opts.onToggleSearch,
              opts.searchOpen
            )
          : null,
        opts.isMobile === true
          ? iconBtn("x", "Close", "overview-close-mobile-btn", opts.onClose)
          : iconBtn(
              opts.expanded ? "minimize-2" : "maximize-2",
              opts.expanded ? "Restore split view" : "Expand",
              "overview-expand-btn",
              opts.onToggleExpand
            ),
        opts.isMobile !== true
          ? iconBtn("panel-right", "Hide panel", "project-pane-collapse-btn", opts.onClose)
          : null
      )
    )
}

const DEFAULT_GROUP_LIMIT = 5

export const ProjectThreadsPanelProps = Schema.Struct({
  threads: Schema.Array(ProjectThreadSummary),
  interactions: Schema.optional(Schema.Array(InteractionRecord)),
  libraryItems: Schema.optional(Schema.Array(ProjectLibraryItem)),
  selectedThreadId: Schema.optional(Schema.NullOr(Schema.String)),
  searchQuery: Schema.optional(Schema.String),
  nowMs: Schema.optional(Schema.Number),
  rowTestIdPrefix: Schema.optional(Schema.String)
})
export type ProjectThreadsPanelProps = typeof ProjectThreadsPanelProps.Type

export const ProjectThreadsPanelModel = Schema.Struct({
  waitingCollapsed: Schema.Boolean,
  workingCollapsed: Schema.Boolean,
  idleCollapsed: Schema.Boolean,
  waitingExpandedAll: Schema.Boolean,
  workingExpandedAll: Schema.Boolean,
  idleExpandedAll: Schema.Boolean
})
export type ProjectThreadsPanelModel = typeof ProjectThreadsPanelModel.Type

export const ProjectThreadsPanelMessage = UiSchema.TaggedEnum({
  ToggledGroup: { group: Schema.Literals(["waiting", "working", "idle"]) },
  ToggledShowMore: { group: Schema.Literals(["waiting", "working", "idle"]) },
  ClickedThread: { conversationId: Schema.String },
  ClickedArtifact: { itemId: Schema.String },
  ClickedFeedInteractionReply: { interactionId: Schema.String },
  ClickedResolveInteractionChoice: { interactionId: Schema.String, choiceId: Schema.String }
})
export type ProjectThreadsPanelMessage = typeof ProjectThreadsPanelMessage.Type

export const ProjectThreadsPanelEvents = UiSchema.TaggedEnum({
  SelectedThread: { conversationId: Schema.String },
  SelectedArtifact: { itemId: Schema.String },
  RequestedFeedInteractionReply: { interactionId: Schema.String },
  RequestedResolveInteractionChoice: { interactionId: Schema.String, choiceId: Schema.String }
})
export type ProjectThreadsPanelEvents = typeof ProjectThreadsPanelEvents.Type

export const formatCompactAge = (updatedAtMs: number, nowMs: number): string => {
  if (!Number.isFinite(updatedAtMs) || updatedAtMs <= 0) return ""
  const deltaSec = Math.max(0, Math.floor((nowMs - updatedAtMs) / 1000))
  if (deltaSec < 60) return ""
  const mins = Math.floor(deltaSec / 60)
  if (mins < 60) return `${mins}m`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours}h`
  const days = Math.floor(hours / 24)
  if (days < 14) return `${days}d`
  const weeks = Math.floor(days / 7)
  return `${weeks}w`
}

const cleanThreadSummary = (thread: ProjectThreadSummary): string => {
  const raw =
    thread.blockedQuestion?.trim() ||
    thread.triageSummary?.trim() ||
    ""
  if (raw.length === 0) return ""
  // Suppress synthetic routing boilerplate as preview copy.
  if (/^Received follow-up from coordinator$/i.test(raw)) return ""
  if (/^Running in sandbox$/i.test(raw)) return "Working…"
  return raw
}

const ringForGroup = (group: "waiting" | "working" | "idle"): RingGlyphOptions => {
  switch (group) {
    case "waiting":
      return { state: "semantic", tone: "warn", size: 14, label: "Waiting on you" }
    case "working":
      return { state: "working", size: 14, label: "Working" }
    case "idle":
      return { state: "idle", size: 14, label: "Idle" }
  }
}

/**
 * Status-grouped project threads panel in Darklit.
 *
 * Groups threads by status (`Waiting on you`, `Working`, `Idle`) with
 * 1-click direct opening, 2-line clean status summaries, unread dots,
 * compact relative timestamps, optional artifact preview thumbnails,
 * and `Show more` expansion. Zero nested folders, zero dropdown cards.
 */
export const ProjectThreadsPanel = Html.component({
  name: "ProjectThreadsPanel",
  props: ProjectThreadsPanelProps,
  model: ProjectThreadsPanelModel,
  message: ProjectThreadsPanelMessage,
  events: ProjectThreadsPanelEvents,
  restore: false
}).make({
  init: () => ({
    waitingCollapsed: false,
    workingCollapsed: false,
    idleCollapsed: false,
    waitingExpandedAll: false,
    workingExpandedAll: false,
    idleExpandedAll: false
  }),

  update: {
    ToggledGroup: ($, { group }) =>
      group === "waiting"
        ? $.evolve({ waitingCollapsed: !$.model.waitingCollapsed })
        : group === "working"
          ? $.evolve({ workingCollapsed: !$.model.workingCollapsed })
          : $.evolve({ idleCollapsed: !$.model.idleCollapsed }),

    ToggledShowMore: ($, { group }) =>
      group === "waiting"
        ? $.evolve({ waitingExpandedAll: !$.model.waitingExpandedAll })
        : group === "working"
          ? $.evolve({ workingExpandedAll: !$.model.workingExpandedAll })
          : $.evolve({ idleExpandedAll: !$.model.idleExpandedAll }),

    ClickedThread: ($, { conversationId }) =>
      $.emit(ProjectThreadsPanelEvents.SelectedThread({ conversationId })),

    ClickedArtifact: ($, { itemId }) =>
      $.emit(ProjectThreadsPanelEvents.SelectedArtifact({ itemId })),

    ClickedFeedInteractionReply: ($, { interactionId }) =>
      $.emit(ProjectThreadsPanelEvents.RequestedFeedInteractionReply({ interactionId })),

    ClickedResolveInteractionChoice: ($, { choiceId, interactionId }) =>
      $.emit(
        ProjectThreadsPanelEvents.RequestedResolveInteractionChoice({ interactionId, choiceId })
      )
  },

  view: (h, model) => {
    const props = h.props
    const query = (props.searchQuery ?? "").trim().toLowerCase()
    const nowMs = props.nowMs ?? Date.now()
    const artifactByConv = new Map<string, ProjectLibraryItem>()
    for (const item of props.libraryItems ?? []) {
      if (item.sourceConversationId && !artifactByConv.has(item.sourceConversationId)) {
        artifactByConv.set(item.sourceConversationId, item)
      }
    }

    const matchesQuery = (t: ProjectThreadSummary): boolean => {
      if (query.length === 0) return true
      return (
        t.title.toLowerCase().includes(query) ||
        t.triageSummary.toLowerCase().includes(query) ||
        (t.blockedQuestion ?? "").toLowerCase().includes(query) ||
        t.branchName.toLowerCase().includes(query)
      )
    }

    const sorted = [...props.threads]
      .filter(matchesQuery)
      .sort((a, b) => b.updatedAtMs - a.updatedAtMs)

    const waitingThreads = sorted.filter(
      (t) => t.triageState === "waiting_on_user" || t.triageState === "ready_for_review"
    )
    const activeInteractions = (props.interactions ?? [])
      .filter((ixn) => {
        const isActive =
          ixn.state === "open" ||
          ixn.state === "viewed" ||
          ixn.state === "draft" ||
          ixn.hasPendingExternalReply
        if (!isActive) return false
        if (query.length === 0) return true
        return (
          ixn.title.toLowerCase().includes(query) ||
          ixn.prompt.toLowerCase().includes(query) ||
          (ixn.pendingExternalReply?.rawText ?? "").toLowerCase().includes(query)
        )
      })
      .sort((a, b) => {
        if (a.hasPendingExternalReply !== b.hasPendingExternalReply) {
          return a.hasPendingExternalReply ? -1 : 1
        }
        return b.updatedMs - a.updatedMs
      })
    const workingThreads = sorted.filter((t) => t.triageState === "working")
    const idleThreads = sorted.filter(
      (t) => t.triageState === "idle" || t.triageState === "resolved"
    )

    const renderWaitingAsks = () =>
      activeInteractions.map((ixn) => {
        const replyText = ixn.pendingExternalReply?.rawText?.trim() ?? ""
        const replySender = ixn.pendingExternalReply?.respondentLabel?.trim() ?? ""
        const summary =
          replyText.length > 0
            ? `${replySender ? `${replySender}: ` : ""}${replyText}`
            : ixn.prompt.trim()
        const age = formatCompactAge(ixn.updatedMs, nowMs)
        return h.div
          .key(`ixn-${ixn.interactionId}`)
          .attrs({ "data-testid": `waiting-ask-row-${ixn.interactionId}` })
          .class("oa-proj-thread-item px-2 py-1.5")
          .children(
            h.div.class("flex items-start gap-2").children(
              h.span.class("oa-proj-thread-glyph").children(RingGlyph(h, ringForGroup("waiting"))),
              h.div.class("oa-proj-thread-main").children(
                h.div.class("oa-proj-thread-title-row").children(
                  h.span.class("oa-proj-thread-title").children(ixn.title)
                ),
                summary.length > 0
                  ? h.span.class("oa-proj-thread-summary").children(summary)
                  : null,
                h.div.class("mt-1.5 flex flex-wrap items-center gap-1.5").children(
                  ixn.hasPendingExternalReply
                    ? Button(h, {
                        color: "primary",
                        variant: "solid",
                        size: "3xs",
                        attrs: { "data-testid": `waiting-ask-feed-${ixn.interactionId}` },
                        onClick: ProjectThreadsPanelMessage.ClickedFeedInteractionReply({
                          interactionId: ixn.interactionId
                        }),
                        children: "Feed into session"
                      })
                    : null,
                  !ixn.hasPendingExternalReply
                    ? ixn.choices.slice(0, 3).map((c) =>
                        Button(h, {
                          key: c.id,
                          color: c.recommended ? "primary" : "secondary",
                          variant: c.recommended ? "solid" : "outline",
                          size: "3xs",
                          attrs: {
                            "data-testid": `waiting-ask-choice-${ixn.interactionId}-${c.id}`
                          },
                          onClick: ProjectThreadsPanelMessage.ClickedResolveInteractionChoice({
                            interactionId: ixn.interactionId,
                            choiceId: c.id
                          }),
                          children: c.label
                        })
                      )
                    : null
                )
              ),
              h.div.class("oa-proj-thread-meta").children(
                age.length > 0 ? h.span.class("oa-proj-thread-age").children(age) : null,
                h.span.attrs({ "aria-label": "Needs attention" }).class("oa-proj-unread-dot")
              )
            )
          )
      })

    const renderGroup = (
      group: "waiting" | "working" | "idle",
      label: string,
      items: ReadonlyArray<ProjectThreadSummary>,
      collapsed: boolean,
      expandedAll: boolean
    ) => {
      const extraAskNodes = group === "waiting" ? renderWaitingAsks() : []
      const totalCount = items.length + extraAskNodes.length
      if (totalCount === 0) return null
      const limit = expandedAll || query.length > 0 ? items.length : DEFAULT_GROUP_LIMIT
      const visible = items.slice(0, limit)
      const hasMore = items.length > DEFAULT_GROUP_LIMIT && query.length === 0

      return h.section
        .key(`status-group-${group}`)
        .attrs({ "data-testid": `project-threads-group-${group}` })
        .class("oa-proj-status-group")
        .children(
          primitiveButton(h)
            .attrs({
              type: "button",
              "aria-expanded": collapsed ? "false" : "true",
              "data-testid": `project-threads-group-toggle-${group}`
            })
            .class("oa-proj-status-toggle")
            .on("click", ProjectThreadsPanelMessage.ToggledGroup({ group }))
            .children(
              h.span(`${label} · ${totalCount}`),
              Icon(h, {
                name: collapsed ? "chevron-right" : "chevron-down",
                size: 14
              })
            ),

          !collapsed
            ? h.div.class("oa-proj-thread-list").children(
                ...extraAskNodes,
                ...visible.map((t) => {
                  const summary = cleanThreadSummary(t)
                  const age = formatCompactAge(t.updatedAtMs, nowMs)
                  const showUnreadDot = t.unread === true || group === "waiting"
                  const selected = props.selectedThreadId === t.conversationId
                  const artifact = artifactByConv.get(t.conversationId)

                  return h.div
                    .key(t.conversationId)
                    .class("oa-proj-thread-item")
                    .children(
                      primitiveButton(h)
                        .attrs({
                          type: "button",
                          "data-testid": `${props.rowTestIdPrefix ?? "project-thread-row"}-${t.conversationId}`,
                          "data-selected": selected ? "true" : undefined
                        })
                        .class("oa-proj-thread-btn")
                        .on(
                          "click",
                          ProjectThreadsPanelMessage.ClickedThread({
                            conversationId: t.conversationId
                          })
                        )
                        .children(
                          h.span.class("oa-proj-thread-glyph").children(
                            RingGlyph(h, ringForGroup(group))
                          ),
                          h.div.class("oa-proj-thread-main").children(
                            h.div.class("oa-proj-thread-title-row").children(
                              h.span.class("oa-proj-thread-title").children(t.title),
                              t.executionTarget === "desktop"
                                ? h.span
                                    .attrs({ title: "Desktop" })
                                    .class("oa-proj-thread-device")
                                    .children(Icon(h, { name: "laptop", size: 14 }))
                                : null
                            ),
                            summary.length > 0
                              ? h.span.class("oa-proj-thread-summary").children(summary)
                              : null
                          ),
                          h.div.class("oa-proj-thread-meta").children(
                            age.length > 0
                              ? h.span.class("oa-proj-thread-age").children(age)
                              : null,
                            showUnreadDot
                              ? h.span
                                  .attrs({ "aria-label": "Needs attention" })
                                  .class("oa-proj-unread-dot")
                              : null
                          )
                        ),

                      artifact !== undefined
                        ? h.div.class("oa-proj-thread-artifact-wrap").children(
                            h.span
                              .attrs({ "aria-hidden": "true" })
                              .class("oa-proj-thread-artifact-elbow"),
                            primitiveButton(h)
                              .attrs({
                                type: "button",
                                "data-testid": `project-thread-artifact-${artifact.id}`
                              })
                              .class("oa-proj-thread-artifact-card")
                              .on(
                                "click",
                                ProjectThreadsPanelMessage.ClickedArtifact({
                                  itemId: artifact.id
                                })
                              )
                              .children(
                                h.span
                                  .class("oa-proj-thread-artifact-title")
                                  .children(artifact.title)
                              )
                          )
                        : null
                    )
                }),
                hasMore
                  ? primitiveButton(h)
                      .attrs({
                        type: "button",
                        "data-testid": `project-threads-show-more-${group}`
                      })
                      .class("oa-proj-show-more")
                      .on("click", ProjectThreadsPanelMessage.ToggledShowMore({ group }))
                      .children(expandedAll ? "Show less" : "Show more")
                  : null
              )
            : null
        )
    }

    if (sorted.length === 0 && activeInteractions.length === 0) {
      return h.div
        .attrs({ "data-testid": "project-threads-empty" })
        .class("flex flex-col items-center justify-center py-10 text-center text-xs text-tertiary")
        .children(query.length > 0 ? "No matching threads" : "No threads yet")
    }

    return h.div
      .attrs({ "data-testid": "project-threads-panel" })
      .class("flex flex-col gap-4")
      .children(
        renderGroup(
          "waiting",
          "Waiting on you",
          waitingThreads,
          model.waitingCollapsed,
          model.waitingExpandedAll
        ),
        renderGroup(
          "working",
          "Working",
          workingThreads,
          model.workingCollapsed,
          model.workingExpandedAll
        ),
        renderGroup(
          "idle",
          "Idle",
          idleThreads,
          model.idleCollapsed,
          model.idleExpandedAll
        )
      )
  }
})
