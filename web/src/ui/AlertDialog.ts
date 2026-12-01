import { AlertDialog as KitAlertDialog } from "@effect/ui-kit"
import type { Html } from "@effect/ui/html"
import type { UiSlot } from "./types.ts"

export interface AlertDialogOptions<Msg, R = never> {
  readonly key?: string | undefined
  readonly open: boolean
  readonly onCancel: Msg
  readonly onConfirm: Msg
  readonly title: string
  readonly description: string
  readonly confirmLabel?: string | undefined
  readonly cancelLabel?: string | undefined
  readonly confirmColor?: "danger" | "primary" | undefined
  readonly busy?: boolean | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
  readonly children?: UiSlot<Msg, R> | undefined
}

/**
 * Blocking Institute Noir confirmation modal backed by `@effect/ui-kit`'s `AlertDialog`.
 *
 * Always opens modal (`role="alertdialog"`, `aria-modal="true"`, background `inert` + iOS scroll lock),
 * ignores backdrop clicks so destructive decisions require an explicit button or Escape,
 * and puts initial focus on the safer Cancel action.
 */
export const AlertDialog = <Msg, R = never>(
  h: Html.H<Msg>,
  options: AlertDialogOptions<Msg, R>
) => {
  const busy = Boolean(options.busy)
  const confirmColor = options.confirmColor ?? "danger"
  return KitAlertDialog(h, {
    ...(options.key !== undefined ? { key: options.key } : {}),
    props: {
      open: options.open
    },
    onEmit: {
      RequestedClose: () => options.onCancel,
      RequestedOpen: () => undefined,
      Settled: () => undefined
    },
    view: (alertDialog) =>
      h.span.class("contents").children(
        alertDialog
          .portal(h.div.class("oa-dialog-portal"))
          ?.children(
            alertDialog.backdrop(h.div.class("oa-dialog-backdrop")),
            alertDialog
              .viewport(h.div.class("oa-dialog-viewport"))
              .children(
                alertDialog
                  .popup(
                    h.div
                      .class(
                        options.className
                          ? `oa-dialog-popup oa-alert-dialog-popup ${options.className}`
                          : "oa-dialog-popup oa-alert-dialog-popup"
                      )
                      .attrs({
                        "data-size": "sm",
                        "data-testid": options.testId ?? "oa-alert-dialog"
                      })
                  )
                  .children(
                    h.div.class("oa-dialog-header").children(
                      h.div.class("oa-dialog-heading").children(
                        alertDialog.title(h.h2.class("oa-dialog-title")).children(options.title),
                        alertDialog
                          .description(h.p.class("oa-dialog-description"))
                          .children(options.description)
                      )
                    ),
                    options.children !== undefined
                      ? h.div.class("oa-dialog-body oa-alert-dialog-body").children(options.children)
                      : null,
                    h.div.class("oa-alert-dialog-actions").children(
                      alertDialog
                        .initialFocus(
                          alertDialog.close(
                            h.button
                              .class("oa-btn")
                              .attrs({
                                type: "button",
                                "data-color": "secondary",
                                "data-variant": "outline",
                                "data-size": "sm",
                                "data-testid": "oa-alert-dialog-cancel"
                              })
                              .prop("disabled", busy)
                          )
                        )
                        .children(options.cancelLabel ?? "Cancel"),
                      h.button
                        .class("oa-btn")
                        .attrs({
                          type: "button",
                          "data-color": confirmColor,
                          "data-variant": "solid",
                          "data-size": "sm",
                          "data-testid": "oa-alert-dialog-confirm"
                        })
                        .prop("disabled", busy)
                        .on("click", options.onConfirm)
                        .children(busy ? "Working…" : (options.confirmLabel ?? "Confirm"))
                    )
                  )
              )
          )
      )
  })
}
