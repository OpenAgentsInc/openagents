import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { GlyphTile, GlyphTileMark } from "./GlyphTile.ts"
import { type IconName, IconName as IconNameSchema } from "./Icon.ts"
import type { UiSlot } from "./types.ts"
import { checkWordBudget } from "./WordBudget.ts"

/**
 * The hint triad (docs/design/DESIGN-SYSTEM.md §5.8,
 * docs/design/COMPONENT-LIBRARY.md §4.5).
 *
 * A glyph tile, the item's name and one sentence. It explains the item you
 * point at, and replaces descriptions, subtitles and long tooltips. It shows
 * after 300ms of hover, on keyboard focus, or on a long press, one at a time.
 * The same text is always in the page for `aria-describedby`, so hiding it
 * removes nothing for assistive technology.
 */

export const HINT_NAME_WORDS = 2
export const HINT_SENTENCE_WORDS = 12
export const HINT_HOVER_DELAY_MS = 300
export const HINT_LONG_PRESS_MS = 500

export interface HintTriadOptions<Msg, R = never> {
  /** The id the explained control names in `aria-describedby`. */
  readonly id: string
  readonly icon?: IconName | undefined
  readonly glyph?: UiSlot<Msg, R> | undefined
  /** At most 2 words. */
  readonly name: string
  /** One sentence, at most 12 words. */
  readonly sentence: string
  /** Whether the hint shows. A closed hint stays in the page for assistive technology. */
  readonly open: boolean
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

/** The view of one hint. `HintTiles` adds the timing and the one-at-a-time rule. */
export const HintTriad = <Msg, R = never>(h: Html.H<Msg>, options: HintTriadOptions<Msg, R>) => {
  checkWordBudget("HintTriad", "name", options.name, HINT_NAME_WORDS)
  checkWordBudget("HintTriad", "sentence", options.sentence, HINT_SENTENCE_WORDS)
  return h.div
    .class(options.className ? `oa-hint ${options.className}` : "oa-hint")
    .attrs({
      id: options.id,
      role: "tooltip",
      "data-open": options.open ? "true" : "false",
      "data-testid": options.testId
    })
    .children(
      GlyphTileMark(h, { icon: options.icon, glyph: options.glyph }),
      h.strong.class("oa-hint-name").children(options.name),
      h.span.class("oa-hint-sentence").children(options.sentence)
    )
}

// ---------------------------------------------------------------------------
// HintTiles: tiles that explain themselves
// ---------------------------------------------------------------------------

export const HintTileItem = Schema.Struct({
  id: Schema.String,
  icon: IconNameSchema,
  /** At most 2 words. Also the tile's accessible name. */
  name: Schema.String,
  /** One sentence, at most 12 words. */
  sentence: Schema.String,
  disabled: Schema.optional(Schema.Boolean)
})
export type HintTileItem = typeof HintTileItem.Type

export const HintTilesProps = Schema.Struct({
  /** The accessible name of the group. */
  label: Schema.String,
  items: Schema.Array(HintTileItem),
  /** The inverted tile. At most one. */
  activeId: Schema.optional(Schema.String),
  /** `current` marks the current view. `pressed` marks a toggle. */
  activeAs: Schema.optional(Schema.Literals(["pressed", "current"])),
  /** Where the hint sits relative to the tiles. */
  placement: Schema.optional(Schema.Literals(["below", "above", "beside"])),
  size: Schema.optional(Schema.Literals(["tile", "dock"])),
  hoverDelay: Schema.optional(Schema.Number),
  longPress: Schema.optional(Schema.Number),
  testId: Schema.optional(Schema.String)
})
export type HintTilesProps = typeof HintTilesProps.Type

const HintTilesModel = Schema.Struct({
  /** The one hint that shows. */
  openId: Schema.NullOr(Schema.String),
  focusedId: Schema.NullOr(Schema.String),
  hoveredId: Schema.NullOr(Schema.String),
  pressingId: Schema.NullOr(Schema.String),
  /** A long press showed a hint, so the click that ends it does not select. */
  heldId: Schema.NullOr(Schema.String)
})

const HintTilesMessage = UiSchema.TaggedEnum({
  PointerEntered: { id: Schema.String },
  PointerLeft: { id: Schema.String },
  Focused: { id: Schema.String },
  Blurred: { id: Schema.String },
  PressStarted: { id: Schema.String },
  PressEnded: { id: Schema.String },
  HintDue: { id: Schema.String },
  Clicked: { id: Schema.String },
  Dismissed: {}
})

export const HintTilesEvents = UiSchema.TaggedEnum({
  Selected: { id: Schema.String }
})
export type HintTilesEvents = typeof HintTilesEvents.Type

const WaitForHint = Command.make(
  "ui/HintTiles/WaitForHint",
  { args: { id: Schema.String, delay: Schema.Number }, mode: "switch" },
  ({ id, delay }) =>
    Effect.as(Effect.sleep(`${Math.max(0, delay)} millis`), HintTilesMessage.HintDue({ id }))
)

/**
 * A row of glyph tiles, each with a hint. It holds the timing: 300ms of
 * hover, keyboard focus at once, or a long press. Only one hint shows.
 */
export const HintTiles = Html.component({
  name: "HintTiles",
  props: HintTilesProps,
  model: HintTilesModel,
  message: HintTilesMessage,
  events: HintTilesEvents,
  restore: false
}).make({
  init: () => ({
    openId: null,
    focusedId: null,
    hoveredId: null,
    pressingId: null,
    heldId: null
  }),
  update: {
    PointerEntered: ($, { id }) =>
      $.evolve({ hoveredId: id }).run(
        WaitForHint.make({ id, delay: $.props.hoverDelay ?? HINT_HOVER_DELAY_MS })
      ),
    PointerLeft: ($, { id }) => {
      if ($.model.hoveredId !== id) return $.model
      return $.evolve({
        hoveredId: null,
        // Focus keeps its own hint. Otherwise leaving closes the hint.
        openId: $.model.focusedId
      }).run(Command.interrupt(WaitForHint))
    },
    Focused: ($, { id }) =>
      $.evolve({ focusedId: id, openId: id }).run(Command.interrupt(WaitForHint)),
    Blurred: ($, { id }) => {
      if ($.model.focusedId !== id) return $.model
      return $.evolve({
        focusedId: null,
        openId: $.model.openId === id ? null : $.model.openId
      })
    },
    PressStarted: ($, { id }) =>
      $.evolve({ pressingId: id, heldId: null, openId: null }).run(
        WaitForHint.make({ id, delay: $.props.longPress ?? HINT_LONG_PRESS_MS })
      ),
    PressEnded: ($, { id }) => {
      if ($.model.pressingId !== id) return $.model
      return $.evolve({ pressingId: null }).run(Command.interrupt(WaitForHint))
    },
    HintDue: ($, { id }) => {
      if ($.model.pressingId === id) return $.evolve({ openId: id, heldId: id })
      if ($.model.hoveredId === id) return $.evolve({ openId: id })
      return $.model
    },
    Clicked: ($, { id }) => {
      if ($.model.heldId === id) return $.evolve({ heldId: null })
      return $.evolve({ openId: null, heldId: null })
        .run(Command.interrupt(WaitForHint))
        .emit(HintTilesEvents.Selected({ id }))
    },
    Dismissed: ($) => $.evolve({ openId: null }).run(Command.interrupt(WaitForHint))
  },
  view: (h, model) => {
    const props = h.props
    const prefix = props.testId ?? "hint-tiles"
    const hintId = (id: string) => `${prefix}-hint-${id}`
    return h.div
      .class("oa-hint-tiles")
      .attrs({
        role: "group",
        "aria-label": props.label,
        "data-placement": props.placement ?? "below",
        "data-testid": props.testId
      })
      .children(
        h.div.class("oa-hint-tiles-row").children(
          ...props.items.map((item) =>
            GlyphTile(h, {
              key: `tile-${item.id}`,
              icon: item.icon,
              label: item.name,
              active: props.activeId === item.id,
              activeAs: props.activeAs,
              disabled: item.disabled,
              size: props.size,
              describedBy: hintId(item.id),
              testId: `${prefix}-tile-${item.id}`
            })
              .on("click", HintTilesMessage.Clicked({ id: item.id }))
              .on("pointerenter", ({ pointerType }) =>
                pointerType === "touch" ? undefined : HintTilesMessage.PointerEntered({ id: item.id }))
              .on("pointerleave", ({ pointerType }) =>
                pointerType === "touch" ? undefined : HintTilesMessage.PointerLeft({ id: item.id }))
              .on("pointerdown", ({ pointerType }) =>
                pointerType === "touch" || pointerType === "pen"
                  ? HintTilesMessage.PressStarted({ id: item.id })
                  : undefined)
              .on("pointerup", HintTilesMessage.PressEnded({ id: item.id }))
              .on("pointercancel", HintTilesMessage.PressEnded({ id: item.id }))
              .on("focus", ({ focusVisible }) =>
                focusVisible ? HintTilesMessage.Focused({ id: item.id }) : undefined)
              .on("blur", HintTilesMessage.Blurred({ id: item.id }))
              .on("keydown", ({ key }) =>
                key === "Escape" && model.openId !== null ? HintTilesMessage.Dismissed() : undefined)
          )
        ),
        h.div.class("oa-hint-slot").children(
          ...props.items.map((item) =>
            HintTriad(h, {
              id: hintId(item.id),
              icon: item.icon,
              name: item.name,
              sentence: item.sentence,
              open: model.openId === item.id,
              testId: hintId(item.id)
            }).key(`hint-${item.id}`)
          )
        )
      )
  }
})
