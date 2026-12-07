import { Mount } from "effect/ui"
import { ScrollArea as KitScrollArea } from "effect/ui/kit"
import type { Html } from "effect/ui/html"
import { Effect, Stream } from "effect"
import { attachScrollFadeMask } from "./dom/scrollFadeMask.ts"
import type { UiSlot } from "./types.ts"

const AttachScrollFadeMask = Mount.makeStream(
  "oa/ScrollAreaFadeMask",
  {},
  (node: HTMLElement) =>
    Stream.callback<never>(() =>
      Effect.acquireRelease(
        Effect.sync(() => attachScrollFadeMask(node)),
        (cleanup) => Effect.sync(cleanup)
      ).pipe(Effect.asVoid)
    )
)

export interface ScrollAreaOptions<Msg, R = never> {
  readonly key?: string | undefined
  readonly orientation?: "vertical" | "horizontal" | "both" | undefined
  readonly keepMountedScrollbars?: boolean | undefined
  /**
   * EdgeFade: mask the last `--oa-fade` of each overflowing edge. `true` fades
   * top and bottom, `"horizontal"` fades left and right.
   */
  readonly edgeFade?: boolean | "horizontal" | undefined
  /** @deprecated Use `edgeFade`. */
  readonly fadeEdges?: boolean | undefined
  readonly className?: string | undefined
  readonly viewportClassName?: string | undefined
  readonly contentClassName?: string | undefined
  readonly testId?: string | undefined
  readonly children: UiSlot<Msg, R>
}

/**
 * Custom-scrollbar container backed by `@effect/ui-kit`'s `ScrollArea`.
 *
 * Hides native scrollbars cleanly across WebKit/Chromium, publishes
 * `--scroll-area-overflow-*` CSS vars without re-rendering on scroll, and
 * makes overflowing viewports keyboard-focusable (`tabindex="0"`).
 */
export const ScrollArea = <Msg, R = never>(
  h: Html.H<Msg>,
  options: ScrollAreaOptions<Msg, R>
) => {
  const orientation = options.orientation ?? "vertical"
  const showVertical = orientation === "vertical" || orientation === "both"
  const showHorizontal = orientation === "horizontal" || orientation === "both"
  const keepMounted = Boolean(options.keepMountedScrollbars)
  const edgeFade =
    options.edgeFade === "horizontal"
      ? "horizontal"
      : options.edgeFade === true || options.fadeEdges === true
        ? "vertical"
        : undefined

  return KitScrollArea(h, {
    ...(options.key !== undefined ? { key: options.key } : {}),
    view: (scrollArea) =>
      scrollArea
        .root(
          h.div
            .class(
              options.className
                ? `oa-scroll-area ${options.className}`
                : "oa-scroll-area"
            )
            .attrs({
              "data-testid": options.testId ?? "oa-scroll-area"
            })
        )
        .children(
          scrollArea
            .viewport(
              (edgeFade !== undefined
                ? h.div.onMount(AttachScrollFadeMask()).attrs({ "data-edge-fade": edgeFade })
                : h.div
              ).class(
                options.viewportClassName
                  ? `oa-scroll-area-viewport ${options.viewportClassName}`
                  : "oa-scroll-area-viewport"
              )
            )
            .children(
              scrollArea
                .content(
                  h.div.class(
                    options.contentClassName
                      ? `oa-scroll-area-content ${options.contentClassName}`
                      : "oa-scroll-area-content"
                  )
                )
                .children(options.children)
            ),
          showVertical
            ? scrollArea.scrollbar({
              element: h.div.class("oa-scroll-area-bar"),
              thumb: h.div.class("oa-scroll-area-thumb"),
              orientation: "vertical",
              keepMounted
            })
            : null,
          showHorizontal
            ? scrollArea.scrollbar({
              element: h.div.class("oa-scroll-area-bar"),
              thumb: h.div.class("oa-scroll-area-thumb"),
              orientation: "horizontal",
              keepMounted
            })
            : null,
          orientation === "both"
            ? scrollArea.corner(h.div.class("oa-scroll-area-corner"))
            : null
        )
  })
}
