import type { Html } from "effect/ui/html"
import { Icon, type IconName } from "./Icon.ts"
import { RingGlyph, type RingGlyphOptions } from "./RingGlyph.ts"
import type { UiSlot } from "./types.ts"

/**
 * The one header (docs/design/DESIGN-SYSTEM.md §5.3).
 *
 * A leading control, a title at `--text-heading`, and one `···`. Nothing else.
 * The leading control is `>` while the sidebar is hidden, and the mark on
 * phone and in focus mode, where it opens the connector tree (§5.7). Every
 * other action lives in the menu.
 */
export interface ShellHeaderOptions<Msg> {
  readonly key?: string | undefined
  /**
   * `expand` shows `>`, `mark` shows the power symbol, `none` shows nothing.
   */
  readonly leading?: "expand" | "mark" | "none" | undefined
  readonly onLeading?: Msg | undefined
  /** The accessible name of the leading control. */
  readonly leadingLabel?: string | undefined
  readonly leadingTestId?: string | undefined
  /** At most 4 words when it is a place. A thread title truncates. */
  readonly title: string
  /** Keeps the title for assistive technology only, on a screen that shows no words. */
  readonly titleHidden?: boolean | undefined
  readonly titleTestId?: string | undefined
  /** The state of the thing in the title, such as the working arc. */
  readonly ring?: RingGlyphOptions | undefined
  /** The view dock of a thread, before `···`. Hidden in focus mode. */
  readonly dock?: UiSlot<Msg> | undefined
  /** Shows or hides the sidebar. Sits at the top left, before the title, never in the sidebar. */
  readonly sidebarToggle?:
    | { readonly open: boolean; readonly onToggle: Msg; readonly testId?: string | undefined }
    | undefined
  /** Shows or hides the right pane. Sits at the top right, before `···`. Hidden in focus mode. */
  readonly panelToggle?:
    | {
      readonly open: boolean
      readonly onToggle: Msg
      readonly label: string
      readonly icon?: IconName | undefined
      readonly title?: string | undefined
      readonly testId?: string | undefined
    }
    | undefined
  /** The one `···`. A `MoreMenu`. */
  readonly menu?: UiSlot<Msg> | undefined
  /** Focus mode: the menu is hidden. The leading control, title, and exit control stay. */
  readonly focus?: boolean | undefined
  /** Exits focus mode. Shown at the top right while `focus` is true. */
  readonly onExitFocus?: Msg | undefined
  readonly exitFocusTestId?: string | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
  /** Extra attributes for the shell that hosts it, such as a slot name. */
  readonly attrs?: Readonly<Record<string, string | undefined>> | undefined
}

export const ShellHeader = <Msg>(h: Html.H<Msg>, options: ShellHeaderOptions<Msg>) => {
  const leading = options.leading ?? "none"
  const focus = options.focus === true
  const leadingButton = leading === "none" ? null : (() => {
    const button = h.button
      .class("oa-shell-header-leading")
      .attrs({
        type: "button",
        "aria-label": options.leadingLabel ?? (leading === "mark" ? "Open navigation" : "Show sidebar"),
        "data-leading": leading,
        "data-testid": options.leadingTestId
      })
      .children(
        leading === "mark"
          ? RingGlyph(h, { state: "mark", size: 14, decorative: true })
          : Icon(h, { name: "chevron-right", size: 16 })
      )
    return options.onLeading !== undefined ? button.on("click", options.onLeading) : button
  })()
  const header = h.header
    .class(options.className ? `oa-shell-header ${options.className}` : "oa-shell-header")
    .attrs({
      ...options.attrs,
      "data-focus": focus ? "true" : undefined,
      "data-testid": options.testId
    })
    .children(
      h.div.class("oa-shell-header-start").children(
        leadingButton,
        options.sidebarToggle !== undefined
          ? h.button
            .class("oa-shell-header-toggle")
            .attrs({
              type: "button",
              "aria-label": options.sidebarToggle.open ? "Hide sidebar" : "Show sidebar",
              "aria-pressed": options.sidebarToggle.open ? "true" : "false",
              "data-testid": options.sidebarToggle.testId
            })
            .on("click", options.sidebarToggle.onToggle)
            .children(Icon(h, { name: "panel-left", size: 16 }))
          : null,
        options.ring !== undefined ? RingGlyph(h, options.ring) : null,
        h.h1
          .class(options.titleHidden === true ? "oa-shell-header-title oa-sr-only" : "oa-shell-header-title")
          .attrs({ "data-testid": options.titleTestId, title: options.titleHidden === true ? undefined : options.title })
          .children(options.title)
      ),
      focus && options.onExitFocus !== undefined
        ? h.div.class("oa-shell-header-end").children(
          h.button
            .class("oa-shell-header-exit-focus")
            .attrs({
              type: "button",
              "data-testid": options.exitFocusTestId ?? "exit-focus-btn"
            })
            .on("click", options.onExitFocus)
            .children(Icon(h, { name: "minimize-2", size: 14 }), h.span("Exit focus"))
        )
        : !focus &&
            (options.menu !== undefined || options.dock !== undefined || options.panelToggle !== undefined)
          ? h.div.class("oa-shell-header-end").children(
            options.dock ?? null,
            options.panelToggle !== undefined
              ? h.button
                .class("oa-shell-header-toggle")
                .attrs({
                  type: "button",
                  "aria-label": options.panelToggle.open
                    ? `Hide ${options.panelToggle.label}`
                    : `Show ${options.panelToggle.label}`,
                  "aria-pressed": options.panelToggle.open ? "true" : "false",
                  title: options.panelToggle.title,
                  "data-testid": options.panelToggle.testId
                })
                .on("click", options.panelToggle.onToggle)
                .children(Icon(h, { name: options.panelToggle.icon ?? "panel-right", size: 16 }))
              : null,
            options.menu ?? null
          )
          : null
    )
  return options.key !== undefined ? header.key(options.key) : header
}
