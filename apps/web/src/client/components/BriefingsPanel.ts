import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import {
  BriefingItemRecord,
  buildBriefingFiveVersionsPrompt,
  buildBriefingTalkPrompt
} from "@openagentsinc/shared/briefings.ts"
import { Icon } from "@openagentsinc/ui/icons"
import {
  Badge,
  Button,
  Card,
  EmptyMessage,
  LoadingIndicator
} from "@openagentsinc/ui/primitives"
import { SidebarIconButton } from "@openagentsinc/ui/workbench"
import {
  MuteBriefingTopicAck,
  MuteBriefingTopicCommand,
  RunBriefingsNowAck,
  RunBriefingsNowCommand,
  UpdateBriefingStatusAck,
  UpdateBriefingStatusCommand
} from "../queries/BriefingQueries.ts"

export const BriefingsPanelProps = Schema.Struct({
  items: Schema.Array(BriefingItemRecord),
  loading: Schema.optional(Schema.Boolean),
  sourceCount: Schema.optional(Schema.Number)
})
export type BriefingsPanelProps = typeof BriefingsPanelProps.Type

export const BriefingsPanelModel = Schema.Struct({
  savedIds: Schema.Array(Schema.String),
  mutedItemIds: Schema.Array(Schema.String),
  mutedTopics: Schema.Array(Schema.String),
  running: Schema.Boolean,
  notice: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String)
})
export type BriefingsPanelModel = typeof BriefingsPanelModel.Type

export const BriefingsPanelMessage = UiSchema.TaggedEnum({
  ClickedTalkToItem: { item: BriefingItemRecord },
  ClickedFiveVersions: { item: BriefingItemRecord },
  ClickedSaveToLibrary: { item: BriefingItemRecord },
  ClickedMuteTopic: { item: BriefingItemRecord, topic: Schema.String },
  ClickedRefreshBriefings: {},
  SettledStatusUpdate: { result: UpdateBriefingStatusAck },
  SettledMuteTopic: { result: MuteBriefingTopicAck },
  SettledRunBriefings: { result: RunBriefingsNowAck }
})
export type BriefingsPanelMessage = typeof BriefingsPanelMessage.Type

export const BriefingsPanelEmit = UiSchema.TaggedEnum({
  RequestedTalkToItem: { item: BriefingItemRecord, prompt: Schema.String },
  RequestedFiveVersions: { item: BriefingItemRecord, prompt: Schema.String },
  SavedToLibrary: { itemId: Schema.String },
  MutedTopic: { topic: Schema.String },
  RefreshedBriefings: {}
})
export type BriefingsPanelEmit = typeof BriefingsPanelEmit.Type

const pickMuteTopic = (item: BriefingItemRecord): string => {
  const firstTopic = item.topics[0]?.trim()
  if (firstTopic && firstTopic.length > 0) return firstTopic
  const firstWord = item.title
    .replace(/[^A-Za-z0-9\s-]+/g, " ")
    .split(/\s+/)
    .find((w) => w.length >= 4)
  return (firstWord ?? item.sourceLabel).toLowerCase()
}

const formatRelativeAge = (timestampMs: number): string => {
  if (timestampMs < 1_700_000_000_000) return ""
  const diffMs = Math.max(0, Date.now() - timestampMs)
  const mins = Math.floor(diffMs / 60_000)
  if (mins < 1) return "now"
  if (mins < 60) return `${mins}m`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours}h`
  const days = Math.floor(hours / 24)
  return `${days}d`
}

/**
 * Quiet monochrome signal-over-slop Daily Briefings list rendered inside the
 * Sidebar when the bottom `Briefings` shelf is selected.
 *
 * Strictly uses `src/ui/` controls + semantic design tokens (zero raw HTML
 * inputs/buttons, zero non-design-system color palettes).
 */
export const BriefingsPanel = Html.component({
  name: "BriefingsPanel",
  props: BriefingsPanelProps,
  model: BriefingsPanelModel,
  message: BriefingsPanelMessage,
  events: BriefingsPanelEmit,
  restore: false
}).make({
  init: () => ({
    savedIds: [],
    mutedItemIds: [],
    mutedTopics: [],
    running: false,
    notice: null,
    error: null
  }),
  update: {
    ClickedTalkToItem: ($, { item }) => {
      const prompt = buildBriefingTalkPrompt(item)
      return $.evolve({ error: null, notice: null })
        .emit(BriefingsPanelEmit.RequestedTalkToItem({ item, prompt }))
        .run(
          Command.map(
            UpdateBriefingStatusCommand.make({ itemId: item.itemId, status: "read" }),
            (result) => BriefingsPanelMessage.SettledStatusUpdate({ result })
          )
        )
    },
    ClickedFiveVersions: ($, { item }) => {
      const prompt = buildBriefingFiveVersionsPrompt(item)
      return $.evolve({ error: null, notice: null })
        .emit(BriefingsPanelEmit.RequestedFiveVersions({ item, prompt }))
        .run(
          Command.map(
            UpdateBriefingStatusCommand.make({ itemId: item.itemId, status: "read" }),
            (result) => BriefingsPanelMessage.SettledStatusUpdate({ result })
          )
        )
    },
    ClickedSaveToLibrary: ($, { item }) => {
      const nextSaved = $.model.savedIds.includes(item.itemId)
        ? $.model.savedIds
        : [...$.model.savedIds, item.itemId]
      return $.evolve({
        savedIds: nextSaved,
        error: null,
        notice: "Saved to Library"
      })
        .emit(BriefingsPanelEmit.SavedToLibrary({ itemId: item.itemId }))
        .run(
          Command.map(
            UpdateBriefingStatusCommand.make({ itemId: item.itemId, status: "saved" }),
            (result) => BriefingsPanelMessage.SettledStatusUpdate({ result })
          )
        )
    },
    ClickedMuteTopic: ($, { item, topic }) => {
      const cleanTopic = topic.trim().toLowerCase()
      const nextMutedIds = $.model.mutedItemIds.includes(item.itemId)
        ? $.model.mutedItemIds
        : [...$.model.mutedItemIds, item.itemId]
      const nextMutedTopics =
        cleanTopic.length > 0 && !$.model.mutedTopics.includes(cleanTopic)
          ? [...$.model.mutedTopics, cleanTopic]
          : $.model.mutedTopics
      return $.evolve({
        mutedItemIds: nextMutedIds,
        mutedTopics: nextMutedTopics,
        error: null,
        notice: `Muted "${cleanTopic}"`
      })
        .emit(BriefingsPanelEmit.MutedTopic({ topic: cleanTopic }))
        .run(
          Command.map(
            MuteBriefingTopicCommand.make({ topic: cleanTopic }),
            (result) => BriefingsPanelMessage.SettledMuteTopic({ result })
          )
        )
    },
    ClickedRefreshBriefings: ($) =>
      $.evolve({ running: true, error: null, notice: null }).run(
        Command.map(RunBriefingsNowCommand.make({}), (result) =>
          BriefingsPanelMessage.SettledRunBriefings({ result })
        )
      ),
    SettledStatusUpdate: ($, { result }) =>
      result._tag === "Failed" ? $.evolve({ error: result.message }) : $.model,
    SettledMuteTopic: ($, { result }) =>
      result._tag === "Failed" ? $.evolve({ error: result.message }) : $.model,
    SettledRunBriefings: ($, { result }) =>
      result._tag === "Completed"
        ? $.evolve({
            running: false,
            error: null,
            notice:
              result.ingestedCount > 0
                ? `${result.ingestedCount} new signal${result.ingestedCount === 1 ? "" : "s"}`
                : "Up to date"
          }).emit(BriefingsPanelEmit.RefreshedBriefings())
        : $.evolve({ running: false, error: result.message })
  },
  view: (h, model) => {
    const savedSet = new Set(model.savedIds)
    const mutedIdSet = new Set(model.mutedItemIds)
    const mutedTopicSet = new Set(model.mutedTopics)

    const visibleItems = h.props.items.filter((item) => {
      if (item.status === "muted" || mutedIdSet.has(item.itemId)) return false
      if (mutedTopicSet.size > 0) {
        const hay = `${item.title} ${item.summary} ${item.topics.join(" ")}`.toLowerCase()
        for (const t of mutedTopicSet) {
          if (item.topics.includes(t) || hay.includes(t)) return false
        }
      }
      return true
    })

    const isLoading = h.props.loading === true && visibleItems.length === 0

    return h.div
      .class("flex flex-col gap-2 px-1.5 py-1")
      .attrs({ "data-testid": "briefings-panel" })
      .children(
        h.div.class("flex items-center justify-between gap-1 px-1").children(
          h.span.class("inline-flex items-center gap-1.5 text-[11px] font-medium text-secondary").children(
            Icon(h, { name: "radio", size: 12, className: "shrink-0 text-tertiary" }),
            h.span("Briefings"),
            h.span
              .class("font-mono tabular-nums text-tertiary")
              .attrs({ "data-testid": "briefings-panel-count" })
              .children(String(visibleItems.length))
          ),
          SidebarIconButton(h, {
            icon: "refresh",
            size: "xs",
            label: "Run briefings now",
            title: "Refresh briefings now",
            testId: "briefings-refresh-btn",
            onClick: BriefingsPanelMessage.ClickedRefreshBriefings()
          })
        ),

        model.error
          ? h.div
              .class("rounded-md border border-default bg-surface-secondary px-2 py-1 text-[11px] text-secondary")
              .attrs({ role: "alert", "data-testid": "briefings-error" })
              .children(model.error)
          : null,

        model.notice && !model.error
          ? h.div
              .class("px-1 text-[11px] text-tertiary")
              .attrs({ "data-testid": "briefings-notice" })
              .children(model.notice)
          : null,

        isLoading
          ? h.div
              .class("flex items-center justify-center gap-2 py-6 text-xs text-tertiary")
              .attrs({ "data-testid": "briefings-loading" })
              .children(
                LoadingIndicator(h, { size: 14, label: "Loading briefings" }),
                h.span("Loading briefings…")
              )
          : visibleItems.length === 0
            ? h.div.class("px-0.5 py-3").attrs({ "data-testid": "briefings-empty" }).children(
                EmptyMessage(h, {
                  icon: "radio",
                  title: "No briefings yet",
                  description:
                    "Tell your agent which arXiv feeds, blogs, or HN topics to watch — high-signal cards appear here."
                })
              )
            : h.div
                .class("flex flex-col gap-1.5")
                .attrs({ "data-testid": "briefings-card-list" })
                .children(
                  ...visibleItems.map((item) => {
                    const isSaved = item.status === "saved" || savedSet.has(item.itemId)
                    const muteTarget = pickMuteTopic(item)
                    const age = formatRelativeAge(item.publishedAtMs || item.ingestedAtMs)
                    return Card(h, {
                      elevation: "secondary",
                      className: "p-2 flex flex-col gap-1.5"
                    })
                      .key(item.itemId)
                      .attrs({
                        "data-testid": `briefing-card-${item.itemId}`,
                        "data-status": isSaved ? "saved" : item.status
                      })
                      .children(
                        h.div.class("flex items-center justify-between gap-1.5 text-[10px] text-tertiary").children(
                          h.span.class("truncate font-medium").children(
                            age ? `${item.sourceLabel} · ${age}` : item.sourceLabel
                          ),
                          Badge(h, {
                            color: "secondary",
                            variant: "outline",
                            size: "sm",
                            className: "font-mono tabular-nums shrink-0",
                            children: String(item.signalScore)
                          })
                        ),
                        item.canonicalUrl
                          ? h.a
                              .class(
                                "text-xs font-medium leading-snug text-primary hover:underline line-clamp-2"
                              )
                              .attrs({
                                href: item.canonicalUrl,
                                target: "_blank",
                                rel: "noopener noreferrer",
                                "data-testid": `briefing-title-${item.itemId}`
                              })
                              .children(item.title)
                          : h.div
                              .class("text-xs font-medium leading-snug text-primary line-clamp-2")
                              .attrs({ "data-testid": `briefing-title-${item.itemId}` })
                              .children(item.title),
                        item.summary
                          ? h.p
                              .class("text-[11px] leading-snug text-secondary line-clamp-2")
                              .children(item.summary)
                          : null,
                        item.topics.length > 0
                          ? h.div.class("flex flex-wrap gap-1").children(
                              ...item.topics.slice(0, 3).map((topic) =>
                                h.span
                                  .key(topic)
                                  .class(
                                    "rounded border border-subtle bg-surface px-1.5 py-0.5 font-mono text-[10px] text-tertiary"
                                  )
                                  .children(topic)
                              )
                            )
                          : null,
                        h.div.class("flex flex-wrap items-center gap-1 pt-1 border-t border-subtle").children(
                          Button(h, {
                            color: "secondary",
                            variant: "soft",
                            size: "2xs",
                            attrs: { "data-testid": `briefing-talk-${item.itemId}` },
                            onClick: BriefingsPanelMessage.ClickedTalkToItem({ item }),
                            children: [
                              Icon(h, { name: "message-square", size: 11 }),
                              "Talk to it"
                            ]
                          }),
                          Button(h, {
                            color: "secondary",
                            variant: "ghost",
                            size: "2xs",
                            attrs: { "data-testid": `briefing-five-versions-${item.itemId}` },
                            onClick: BriefingsPanelMessage.ClickedFiveVersions({ item }),
                            children: [
                              Icon(h, { name: "layers", size: 11 }),
                              "5 versions"
                            ]
                          }),
                          Button(h, {
                            color: "secondary",
                            variant: isSaved ? "outline" : "ghost",
                            size: "2xs",
                            attrs: { "data-testid": `briefing-save-${item.itemId}` },
                            onClick: BriefingsPanelMessage.ClickedSaveToLibrary({ item }),
                            children: [
                              Icon(h, { name: isSaved ? "check" : "bookmark", size: 11 }),
                              isSaved ? "Saved" : "Save to Library"
                            ]
                          }),
                          Button(h, {
                            color: "secondary",
                            variant: "ghost",
                            size: "2xs",
                            attrs: {
                              title: `Mute topic "${muteTarget}"`,
                              "data-testid": `briefing-mute-${item.itemId}`
                            },
                            onClick: BriefingsPanelMessage.ClickedMuteTopic({
                              item,
                              topic: muteTarget
                            }),
                            children: [
                              Icon(h, { name: "bell-off", size: 11 }),
                              "Mute topic"
                            ]
                          })
                        )
                      )
                  })
                )
      )
  }
})
