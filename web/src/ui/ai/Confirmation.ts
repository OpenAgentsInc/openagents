import type { Html } from "@effect/ui/html"
import { Icon, type IconName } from "../Icon.ts"
import type { UiSlot } from "../types.ts"

export const Item = <Msg>(
  h: Html.H<Msg>,
  options?: {
    readonly variant?: "outline" | "muted" | "default" | undefined
    readonly className?: string | undefined
    readonly attrs?: Record<string, string | undefined> | undefined
  }
) =>
  h.div
    .attrs({
      "data-slot": "item",
      "data-variant": options?.variant ?? "outline",
      ...options?.attrs
    })
    .class(options?.className ?? "")

export const ItemMedia = <Msg>(
  h: Html.H<Msg>,
  options: { readonly icon: IconName; readonly size?: number | undefined }
) =>
  h.div
    .attrs({ "data-slot": "item-media", "aria-hidden": "true" })
    .children(Icon(h, { name: options.icon, size: options.size ?? 15 }))

export const ItemContent = <Msg, R = never>(
  h: Html.H<Msg>,
  children: UiSlot<Msg, R>
) => h.div.attrs({ "data-slot": "item-content" }).children(children)

export const ItemTitle = <Msg, R = never>(
  h: Html.H<Msg>,
  children: UiSlot<Msg, R>
) => h.div.attrs({ "data-slot": "item-title" }).children(children)

export const ItemDescription = <Msg, R = never>(
  h: Html.H<Msg>,
  children: UiSlot<Msg, R>
) => h.div.attrs({ "data-slot": "item-description" }).children(children)

export const ItemActions = <Msg, R = never>(
  h: Html.H<Msg>,
  children: UiSlot<Msg, R>
) => h.div.attrs({ "data-slot": "item-actions" }).children(children)
