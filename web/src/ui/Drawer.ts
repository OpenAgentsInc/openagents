import {
  Drawer as KitDrawer,
  DrawerProvider as KitDrawerProvider,
  type DrawerSnapPoint,
  type DrawerSwipeDirection
} from "@effect/ui-kit"
import type { Html } from "@effect/ui/html"
import { Icon } from "./Icon.ts"
import type { UiSlot } from "./types.ts"

export type { DrawerSnapPoint, DrawerSwipeDirection }
export { KitDrawerProvider as DrawerProvider }

export interface DrawerOptions<Msg, R = never> {
  readonly key?: string | undefined
  readonly open: boolean
  readonly onClose: Msg
  readonly title: string
  readonly description?: string | undefined
  readonly hideHeader?: boolean | undefined
  readonly swipeDirection?: DrawerSwipeDirection | undefined
  readonly snapPoints?: readonly DrawerSnapPoint[] | undefined
  readonly snapPoint?: DrawerSnapPoint | null | undefined
  readonly onSnap?: ((snapPoint: DrawerSnapPoint) => Msg) | undefined
  readonly virtualKeyboard?: boolean | undefined
  readonly modal?: boolean | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
  readonly children: UiSlot<Msg, R>
}

/**
 * Swipe-to-dismiss edge sheet backed by `@effect/ui-kit`'s `Drawer`.
 *
 * Supports bottom/top/left/right edge sheets, optional snap points, virtual keyboard
 * viewport adjustment on mobile WebViews, and modal focus management.
 */
export const Drawer = <Msg, R = never>(h: Html.H<Msg>, options: DrawerOptions<Msg, R>) => {
  const direction: DrawerSwipeDirection = options.swipeDirection ?? "down"
  const hasSnapPoints = Boolean(options.snapPoints && options.snapPoints.length >= 2)
  return KitDrawer(h, {
    ...(options.key !== undefined ? { key: options.key } : {}),
    props: {
      open: options.open,
      modal: options.modal ?? true,
      swipeDirection: direction,
      virtualKeyboard: options.virtualKeyboard ?? true,
      ...(options.snapPoints !== undefined ? { snapPoints: [...options.snapPoints] } : {}),
      ...(options.snapPoint !== undefined ? { snapPoint: options.snapPoint } : {})
    },
    onEmit: {
      RequestedClose: () => options.onClose,
      RequestedOpen: () => undefined,
      Settled: () => undefined,
      Snapped: ({ snapPoint }) => options.onSnap?.(snapPoint)
    },
    view: (drawer) =>
      h.span.class("contents").children(
        drawer
          .portal(h.div.class("oa-dialog-portal"))
          ?.children(
            drawer.backdrop(h.div.class("oa-drawer-backdrop")),
            drawer
              .viewport(
                h.div
                  .class("oa-drawer-viewport")
                  .attrs({ "data-direction": direction })
              )
              .children(
                drawer
                  .popup(
                    h.div
                      .class(
                        options.className
                          ? `oa-drawer-popup ${options.className}`
                          : "oa-drawer-popup"
                      )
                      .attrs({
                        "data-direction": direction,
                        "data-testid": options.testId ?? "oa-drawer"
                      })
                  )
                  .children(
                    direction === "down" || direction === "up"
                      ? hasSnapPoints
                        ? drawer
                          .snapTrigger(
                            h.button
                              .class("oa-drawer-grabber")
                              .attrs({
                                type: "button",
                                "aria-label": `Resize ${options.title}`,
                                "data-testid": "oa-drawer-snap-trigger"
                              })
                          )
                          .children(h.span.class("oa-drawer-grabber-bar"))
                        : h.div
                          .class("oa-drawer-grabber")
                          .attrs({ "aria-hidden": "true" })
                          .children(h.span.class("oa-drawer-grabber-bar"))
                      : null,
                    options.hideHeader
                      ? drawer.title(h.h2.class("sr-only")).children(options.title)
                      : h.div.class("oa-dialog-header").children(
                        h.div.class("oa-dialog-heading").children(
                          drawer.title(h.h2.class("oa-dialog-title")).children(options.title),
                          options.description
                            ? drawer
                              .description(h.p.class("oa-dialog-description"))
                              .children(options.description)
                            : null
                        ),
                        drawer
                          .close(
                            h.button
                              .class("oa-btn oa-dialog-close")
                              .attrs({
                                "aria-label": "Close sheet",
                                "data-testid": "oa-drawer-close-btn",
                                "data-color": "secondary",
                                "data-variant": "ghost",
                                "data-size": "xs",
                                "data-uniform": ""
                              })
                          )
                          .children(Icon(h, { name: "x", size: 15 }))
                      ),
                    drawer.content(h.div.class("oa-drawer-body")).children(options.children)
                  )
              )
          )
      )
  })
}
