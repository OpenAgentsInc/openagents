import {
  type Swipe,
  type ToastData,
  Toaster,
  ToasterRelay,
  ToastProvider as KitToastProvider,
  type ToastRequest
} from "effect/ui/kit"
import type { Html } from "effect/ui/html"
import { Icon } from "./Icon.ts"
import { RingGlyph } from "./RingGlyph.ts"
import type { UiSlot } from "./types.ts"

export {
  KitToastProvider as ToastProvider,
  Toaster,
  ToasterRelay,
  type ToastData,
  type ToastRequest
}

export interface ToastStackOptions<Msg, R = never> {
  readonly key?: string | undefined
  readonly timeout?: number | undefined
  readonly limit?: number | undefined
  readonly topLayer?: boolean | undefined
  readonly swipeDirections?: readonly Swipe.Direction[] | undefined
  readonly onDismissed?: ((id: string) => Msg) | undefined
  readonly viewportTestId?: string | undefined
  readonly children: UiSlot<Msg, R>
}

const renderToastViewport = <Msg>(
  h: Html.H<Msg>,
  toastProvider: Parameters<Parameters<typeof KitToastProvider<Msg, never>>[1]["view"]>[0],
  viewportTestId: string
) =>
  toastProvider
    .viewport(
      h.div
        .class("oa-toast-viewport")
        .attrs({
          "data-testid": viewportTestId
        })
    )
    .children(
      toastProvider.toasts.map((toast) =>
        toastProvider
          .root({
            element: h.div.class("oa-toast-root").attrs({
              "data-testid": `oa-toast-${toast.id}`
            }),
            toast
          })
          .children(
            toastProvider
              .content({
                element: h.div.class("oa-toast-content"),
                toast
              })
              .children(
                // A ring and one line. A second sentence is read out, not shown.
                h.div.class("flex min-w-0 items-center gap-2.5").children(
                  RingGlyph(h, { decorative: true }),
                  h.div.class("oa-toast-copy").children(
                    toast.title
                      ? toastProvider
                        .title({
                          element: h.div.class("oa-toast-title truncate"),
                          toast
                        })
                        .children(toast.title)
                      : null,
                    toast.description
                      ? toastProvider
                        .description({
                          element: h.p.class(
                            toast.title
                              ? "sr-only oa-sr-only"
                              : "oa-toast-description truncate"
                          ),
                          toast
                        })
                        .children(toast.description)
                      : null
                  )
                ),
                toastProvider
                  .close({
                    element: h.button
                      .class("oa-toast-close")
                      .attrs({
                        "aria-label": "Dismiss notification",
                        "data-testid": `oa-toast-close-${toast.id}`
                      }),
                    toast
                  })
                  .children(Icon(h, { name: "x", size: 14 }))
              )
          )
      )
    )

/**
 * Swipeable notification stack (a ring, one line, `×`) backed by `@effect/ui-kit`'s
 * `ToastProvider`. Any descendant component can send toasts via
 * `$.send(ToastProvider, { _tag: "RequestedAdd", toast })`.
 */
export const ToastStack = <Msg, R = never>(
  h: Html.H<Msg>,
  options: ToastStackOptions<Msg, R>
) => {
  const swipeDirections: readonly Swipe.Direction[] = options.swipeDirections ?? [
    "right",
    "down"
  ]
  const viewportTestId = options.viewportTestId ?? "oa-toast-viewport"
  return KitToastProvider(h, {
    ...(options.key !== undefined ? { key: options.key } : {}),
    props: {
      ...(options.timeout !== undefined ? { timeout: options.timeout } : {}),
      ...(options.limit !== undefined ? { limit: options.limit } : {}),
      ...(options.topLayer !== undefined ? { topLayer: options.topLayer } : {}),
      swipeDirections: [...swipeDirections]
    },
    ...(options.onDismissed !== undefined
      ? { onEmit: { Dismissed: ({ id }) => options.onDismissed!(id) } }
      : {}),
    view: (toastProvider) =>
      h.span.class("contents").children(
        options.children,
        renderToastViewport(h, toastProvider, viewportTestId)
      )
  })
}

/**
 * Variant of `ToastStack` that mounts `ToasterRelay` inside the provider so
 * Effect services can post toasts via the `Toaster` service (`Toaster.layer`).
 */
export const ToasterStack = <Msg, R = never>(
  h: Html.H<Msg>,
  options: ToastStackOptions<Msg, R>
) => {
  const swipeDirections: readonly Swipe.Direction[] = options.swipeDirections ?? [
    "right",
    "down"
  ]
  const viewportTestId = options.viewportTestId ?? "oa-toast-viewport"
  return KitToastProvider(h, {
    ...(options.key !== undefined ? { key: options.key } : {}),
    props: {
      ...(options.timeout !== undefined ? { timeout: options.timeout } : {}),
      ...(options.limit !== undefined ? { limit: options.limit } : {}),
      ...(options.topLayer !== undefined ? { topLayer: options.topLayer } : {}),
      swipeDirections: [...swipeDirections]
    },
    ...(options.onDismissed !== undefined
      ? { onEmit: { Dismissed: ({ id }) => options.onDismissed!(id) } }
      : {}),
    view: (toastProvider) =>
      h.span.class("contents").children(
        ToasterRelay(h, {}),
        options.children,
        renderToastViewport(h, toastProvider, viewportTestId)
      )
  })
}
