import { Dialog as KitDialog } from "effect/ui/kit"
import type { Html } from "effect/ui/html"
import { shouldSuppressOutsidePressOnWindowRefocus } from "./dom/outsidePressGuard.ts"
import { Icon } from "./Icon.ts"
import type { UiSlot } from "./types.ts"

export interface DialogOptions<Msg, R = never> {
  readonly key?: string | undefined
  readonly open: boolean
  readonly onClose: Msg
  readonly title: string
  readonly description?: string | undefined
  readonly hideHeader?: boolean | undefined
  readonly size?: "sm" | "md" | "lg" | undefined
  readonly placement?: "center" | "top" | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
  readonly children: UiSlot<Msg, R>
}

export const Dialog = <Msg, R = never>(h: Html.H<Msg>, options: DialogOptions<Msg, R>) => {
  const size = options.size ?? "md"
  const placement = options.placement ?? "center"
  return KitDialog(h, {
    ...(options.key !== undefined ? { key: options.key } : {}),
    props: {
      open: options.open,
      modal: true
    },
    onEmit: {
      RequestedClose: () =>
        shouldSuppressOutsidePressOnWindowRefocus() ? undefined : options.onClose,
      RequestedOpen: () => undefined,
      Settled: () => undefined
    },
    view: (dialog) =>
      h.span.class("contents").children(
        dialog
          .portal(h.div.class("oa-dialog-portal"))
          ?.children(
            dialog.backdrop(h.div.class("oa-dialog-backdrop")),
            dialog
              .viewport(
                h.div
                  .class("oa-dialog-viewport")
                  .attrs({ "data-placement": placement })
              )
              .children(
                dialog
                  .popup(
                    h.div
                      .class(options.className ? `oa-dialog-popup ${options.className}` : "oa-dialog-popup")
                      .attrs({
                        "data-size": size,
                        "data-testid": options.testId
                      })
                  )
                  .children(
                    options.hideHeader
                      ? dialog.title(h.h2.class("sr-only")).children(options.title)
                      : h.div.class("oa-dialog-header").children(
                        h.div.class("oa-dialog-heading").children(
                          dialog.title(h.h2.class("oa-dialog-title")).children(options.title),
                          options.description
                            ? dialog
                              .description(h.p.class("oa-dialog-description"))
                              .children(options.description)
                            : null
                        ),
                        dialog
                          .close(
                            h.button
                              .class("oa-btn oa-dialog-close")
                              .attrs({
                                "aria-label": "Close dialog",
                                "data-testid": "oa-dialog-close-btn",
                                "data-color": "secondary",
                                "data-variant": "ghost",
                                "data-size": "xs",
                                "data-uniform": ""
                              })
                          )
                          .children(Icon(h, { name: "x", size: 16 }))
                      ),
                    h.div.class("oa-dialog-body").children(options.children)
                  )
              )
          )
      )
  })
}
