import type { Html } from "effect/ui/html"
import { HintTriad } from "./HintTriad.ts"
import { Icon, type IconName } from "./Icon.ts"
import { InlinePair, type InlinePairOptions } from "./InlinePair.ts"
import { RingGlyph, type RingGlyphOptions } from "./RingGlyph.ts"
import type { UiSlot } from "./types.ts"
import { checkWordBudget } from "./WordBudget.ts"

/**
 * The flat row (docs/design/COMPONENT-LIBRARY.md §4.3).
 *
 * One item in a list or one setting. No border, no fill at rest and no
 * description: explanation is a `HintTriad`, named by `describedBy`. A row
 * holds at most one control. More actions go behind `···`.
 */
export interface RowOptions<Msg, R = never> {
  readonly key?: string | undefined
  /** The label. At most 4 words. Use `pair` for a thing and its value. */
  readonly label?: string | undefined
  /**
   * A name the person or the system gave, such as a thread title, in place of
   * the label. It isn't held to the label budget. It truncates on one line.
   */
  readonly title?: string | undefined
  /** A two-tone pair in place of the label. */
  readonly pair?: InlinePairOptions | undefined
  /** Optional compact secondary status line beneath the label or pair. */
  readonly subtitle?: string | undefined
  /** Optional `data-testid` for the secondary status line. */
  readonly subtitleTestId?: string | undefined
  /** Tone for the secondary status line. */
  readonly subtitleTone?: "muted" | "alert" | undefined
  /** A ring for an agent, thread or state. */
  readonly ring?: RingGlyphOptions | undefined
  /** A 16px icon. Ignored when `ring` is set. */
  readonly icon?: IconName | undefined
  /** The one control or ghost action at the right. */
  readonly control?: UiSlot<Msg, R> | undefined
  /** 32px in navigation, 44px in settings. Touch is always 44px. */
  readonly size?: "nav" | "settings" | undefined
  readonly selected?: boolean | undefined
  readonly disabled?: boolean | undefined
  /** Makes the label side a button. */
  readonly onSelect?: Msg | undefined
  /**
   * Marks a row that opens a fold under it. Set it with `onSelect`: the label
   * side is then the fold's button, with a chevron that turns when open.
   */
  readonly expanded?: boolean | undefined
  /** The id of the fold this row opens. */
  readonly controls?: string | undefined
  /** Makes the label side a link. When paired with `onSelect`, renders `<a href>` with plain-left-click SPA dispatch so right-click and Cmd/Ctrl+click open in a new tab natively. */
  readonly href?: string | undefined
  /** The id of the hint that explains this row. */
  readonly describedBy?: string | undefined
  /**
   * A hint that explains this row. It shows after 300ms of hover and on
   * keyboard focus, and it is the row's `aria-describedby`.
   */
  readonly hint?: RowHint | undefined
  readonly className?: string | undefined
  /** Extra `data-*` attributes on the row, such as an id a test or a host reads. */
  readonly attrs?: Readonly<Record<string, string | undefined>> | undefined
  readonly testId?: string | undefined
  /** A test id on the label side: the button or link a test clicks. */
  readonly mainTestId?: string | undefined
}

export interface RowHint {
  /** The id the row names in `aria-describedby`. Unique on the page. */
  readonly id: string
  /** One sentence, at most 12 words. */
  readonly sentence: string
  /** At most 2 words. Defaults to the row's label. */
  readonly name?: string | undefined
  /** Defaults to the row's icon. */
  readonly icon?: IconName | undefined
}

export const ROW_LABEL_WORDS = 4

export const Row = <Msg, R = never>(h: Html.H<Msg>, options: RowOptions<Msg, R>) => {
  checkWordBudget("Row", "label", options.label, ROW_LABEL_WORDS)
  const disabled = options.disabled === true
  const selected = options.selected === true
  const leading = options.ring !== undefined
    ? RingGlyph(h, { decorative: true, ...options.ring })
    : options.icon !== undefined
    ? Icon(h, { name: options.icon, size: 16, className: "oa-row-icon" })
    : null
  const text = options.pair !== undefined
    ? InlinePair(h, options.pair)
    : h.span
      .class("oa-row-label")
      .attrs({ title: options.title })
      .children(options.title ?? options.label ?? "")
  const body = options.subtitle !== undefined && options.subtitle.length > 0
    ? h.span.class("oa-row-stack").children(
        text,
        h.span
          .class(
            options.subtitleTone === "alert"
              ? "oa-row-subtitle oa-row-subtitle--alert"
              : "oa-row-subtitle"
          )
          .attrs({ "data-testid": options.subtitleTestId })
          .children(options.subtitle)
      )
    : text
  const content = [
    leading,
    body,
    options.expanded !== undefined
      ? Icon(h, { name: "chevron-right", size: 14, className: "oa-row-chevron" })
      : null
  ]
  const hint = options.hint
  const describedBy = options.describedBy ?? hint?.id
  const main = options.href !== undefined && !disabled
    ? (() => {
      let anchor = h.a
        .class("oa-row-main")
        .attrs({
          href: options.href,
          "aria-current": selected ? "page" : undefined,
          "aria-describedby": describedBy,
          "data-testid": options.mainTestId
        })
      if (options.onSelect !== undefined) {
        const msg = options.onSelect
        anchor = anchor.on(
          "click",
          (ev) => (ev.button === 0 && !ev.meta && !ev.ctrl && !ev.shift && !ev.alt ? msg : undefined),
          { preventDefault: true }
        )
      }
      return anchor.children(...content)
    })()
    : options.onSelect !== undefined
    ? h.button
      .class("oa-row-main")
      .attrs({
        type: "button",
        disabled: disabled ? "" : undefined,
        "aria-current": selected ? "true" : undefined,
        "aria-expanded": options.expanded === undefined
          ? undefined
          : options.expanded
          ? "true"
          : "false",
        "aria-controls": options.expanded === true ? options.controls : undefined,
        "aria-describedby": describedBy,
        "data-testid": options.mainTestId
      })
      .on("click", options.onSelect)
      .children(...content)
    : h.div
      .class("oa-row-main")
      .attrs({ "aria-describedby": describedBy, "data-testid": options.mainTestId })
      .children(...content)
  const row = h.div
    .class(options.className ? `oa-row ${options.className}` : "oa-row")
    .attrs({
      ...options.attrs,
      role: "listitem",
      "data-size": options.size ?? "nav",
      "data-selected": selected ? "true" : undefined,
      "data-expanded": options.expanded === true ? "true" : undefined,
      "data-disabled": disabled ? "true" : undefined,
      "aria-disabled": disabled ? "true" : undefined,
      "data-testid": options.testId
    })
    .children(
      main,
      options.control !== undefined
        ? h.span.class("oa-row-control").children(options.control)
        : null,
      hint !== undefined
        ? HintTriad(h, {
          id: hint.id,
          icon: hint.icon ?? options.icon ?? "info",
          name: hint.name ?? options.label ?? options.pair?.primary ?? "",
          sentence: hint.sentence,
          open: false,
          className: "oa-row-hint"
        }).attr("data-words", "skip") as unknown as UiSlot<Msg>
        : null
    )
  return options.key !== undefined ? row.key(options.key) : row
}

export interface RowListOptions<Msg, R = never> {
  /** The accessible name of the list. */
  readonly label: string
  /** Hairlines between rows. Off in navigation. */
  readonly dividers?: boolean | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
  readonly children: ReadonlyArray<UiSlot<Msg, R>>
}

/** A flat list of rows, with hairlines between them. */
export const RowList = <Msg, R = never>(h: Html.H<Msg>, options: RowListOptions<Msg, R>) =>
  h.div
    .class(options.className ? `oa-row-list ${options.className}` : "oa-row-list")
    .attrs({
      role: "list",
      "aria-label": options.label,
      "data-dividers": options.dividers === false ? "false" : "true",
      "data-testid": options.testId
    })
    .children(...options.children)
