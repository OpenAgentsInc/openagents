import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { Icon } from "../Icon.ts"
import { primitiveButton } from "../primitives/ControlPrimitives.ts"

export const TimelineMinimapMarkerKind = Schema.Literals([
  "user",
  "assistant",
  "tool",
  "error"
])
export type TimelineMinimapMarkerKind = typeof TimelineMinimapMarkerKind.Type

export const TimelineMinimapMarker = Schema.Struct({
  id: Schema.String,
  messageId: Schema.String,
  kind: TimelineMinimapMarkerKind,
  label: Schema.String,
  hasFindMatch: Schema.optional(Schema.Boolean)
})
export type TimelineMinimapMarker = typeof TimelineMinimapMarker.Type

export const TimelineMinimapProps = Schema.Struct({
  markers: Schema.Array(TimelineMinimapMarker),
  activeMessageId: Schema.optional(Schema.NullOr(Schema.String)),
  offsetForDetailsCard: Schema.optional(Schema.Boolean),
  testId: Schema.optional(Schema.String)
})
export type TimelineMinimapProps = typeof TimelineMinimapProps.Type

export const TimelineMinimapEvents = UiSchema.TaggedEnum({
  JumpedToMessage: { messageId: Schema.String },
  RequestedPrevTurn: {},
  RequestedNextTurn: {}
})
export type TimelineMinimapEvents = typeof TimelineMinimapEvents.Type

const TimelineMinimapModel = Schema.Struct({
  hoveredMarkerId: Schema.NullOr(Schema.String)
})

const TimelineMinimapMessage = UiSchema.TaggedEnum({
  ClickedMarker: { messageId: Schema.String },
  HoveredMarker: { markerId: Schema.NullOr(Schema.String) },
  ClickedPrev: {},
  ClickedNext: {}
})

const tickWidthClass = (kind: TimelineMinimapMarkerKind, active: boolean): string => {
  if (active) return "w-4 h-[3px] bg-primary"
  switch (kind) {
    case "user":
      return "w-3 h-[2px] bg-primary/70"
    case "assistant":
      return "w-2.5 h-[2px] bg-tertiary"
    case "tool":
      return "w-1.5 h-[1.5px] bg-tertiary/60"
    case "error":
      return "w-4 h-[3px] bg-primary"
  }
}

/**
 * Slim monochrome vertical timeline minimap rail along the right edge of the
 * conversation transcript. Displays tick markers for user, assistant, tool, and
 * error items with hover preview and click-to-jump navigation.
 */
export const TimelineMinimap = Html.component({
  name: "TimelineMinimap",
  props: TimelineMinimapProps,
  model: TimelineMinimapModel,
  message: TimelineMinimapMessage,
  events: TimelineMinimapEvents,
  restore: false
}).make({
  init: () => ({ hoveredMarkerId: null }),
  update: {
    ClickedMarker: ($, { messageId }) =>
      $.emit(TimelineMinimapEvents.JumpedToMessage({ messageId })),
    HoveredMarker: ($, { markerId }) => $.evolve({ hoveredMarkerId: markerId }),
    ClickedPrev: ($) => $.emit(TimelineMinimapEvents.RequestedPrevTurn()),
    ClickedNext: ($) => $.emit(TimelineMinimapEvents.RequestedNextTurn())
  },
  view: (h, model) => {
    const { markers, activeMessageId, offsetForDetailsCard } = h.props
    if (markers.length === 0) return h.div.class("hidden")

    const hovered =
      model.hoveredMarkerId !== null
        ? markers.find((m) => m.id === model.hoveredMarkerId) ?? null
        : null
    const hasFindMatches = markers.some((m) => m.hasFindMatch === true)
    const autoHidden = markers.length < 3 && !hasFindMatches && hovered === null

    return h.aside
      .class(
        [
          "oa-timeline-minimap pointer-events-auto absolute right-2 top-1/2 -translate-y-1/2 z-10 hidden sm:flex flex-col items-center justify-between gap-1 py-1.5 px-1 w-7 max-h-[60%] rounded-full border border-subtle bg-surface-elevated/90 backdrop-blur-sm shadow-sm select-none transition-opacity duration-150",
          offsetForDetailsCard ? "xl:top-[64%]" : "",
          autoHidden ? "opacity-0 hover:opacity-100 focus-within:opacity-100" : "opacity-90 hover:opacity-100"
        ]
          .filter(Boolean)
          .join(" ")
      )
      .attrs({
        "aria-label": "Timeline minimap",
        "data-slot": "timeline-minimap",
        "data-auto-hidden": autoHidden ? "true" : undefined,
        "data-testid": h.props.testId ?? "timeline-minimap"
      })
      .children(
        primitiveButton(h)
          .class("inline-flex items-center justify-center w-5 h-5 rounded-full text-tertiary hover:text-primary hover:bg-surface-secondary cursor-pointer shrink-0")
          .attrs({
            type: "button",
            "aria-label": "Previous turn",
            title: "Previous turn",
            "data-testid": "minimap-prev-turn"
          })
          .on("click", TimelineMinimapMessage.ClickedPrev())
          .children(Icon(h, { name: "chevron-up", size: 12 })),

        h.div
          .class("flex-1 min-h-0 w-full flex flex-col items-end justify-center gap-1 py-1 overflow-y-auto no-scrollbar")
          .attrs({ role: "list", "aria-label": "Conversation markers" })
          .children(
            ...markers.map((marker) => {
              const isActive = marker.messageId === activeMessageId
              return primitiveButton(h)
                .key(marker.id)
                .class("group w-full py-0.5 flex items-center justify-end cursor-pointer focus-visible:outline-none")
                .attrs({
                  type: "button",
                  role: "listitem",
                  "aria-label": `Jump to ${marker.kind}: ${marker.label}`,
                  "aria-current": isActive ? "location" : undefined,
                  "data-marker-kind": marker.kind,
                  "data-active": isActive ? "true" : undefined,
                  "data-has-find-match": marker.hasFindMatch ? "true" : undefined,
                  "data-testid": `minimap-marker-${marker.messageId}`
                })
                .on("click", TimelineMinimapMessage.ClickedMarker({ messageId: marker.messageId }))
                .on("pointerenter", TimelineMinimapMessage.HoveredMarker({ markerId: marker.id }))
                .on("pointerleave", TimelineMinimapMessage.HoveredMarker({ markerId: null }))
                .on("focus", TimelineMinimapMessage.HoveredMarker({ markerId: marker.id }))
                .on("blur", TimelineMinimapMessage.HoveredMarker({ markerId: null }))
                .children(
                  h.span
                    .class(
                      [
                        "rounded-full transition-all group-hover:w-4",
                        tickWidthClass(marker.kind, isActive),
                        marker.hasFindMatch ? "ring-1 ring-current" : ""
                      ]
                        .filter(Boolean)
                        .join(" ")
                    )
                    .attrs({ "aria-hidden": "true" })
                )
            })
          ),

        primitiveButton(h)
          .class("inline-flex items-center justify-center w-5 h-5 rounded-full text-tertiary hover:text-primary hover:bg-surface-secondary cursor-pointer shrink-0")
          .attrs({
            type: "button",
            "aria-label": "Next turn",
            title: "Next turn",
            "data-testid": "minimap-next-turn"
          })
          .on("click", TimelineMinimapMessage.ClickedNext())
          .children(Icon(h, { name: "chevron-down", size: 12 })),

        hovered
          ? h.div
              .class("pointer-events-none absolute right-9 top-1/2 -translate-y-1/2 z-30 w-52 rounded-lg border border-default bg-surface-elevated px-2.5 py-1.5 text-[11px] text-primary shadow-md")
              .attrs({ "data-testid": "minimap-preview" })
              .children(
                h.div.class("font-mono uppercase text-[10px] text-tertiary mb-0.5").children(
                  hovered.kind
                ),
                h.div.class("line-clamp-2 text-primary").children(hovered.label)
              )
          : null
      )
  }
})
