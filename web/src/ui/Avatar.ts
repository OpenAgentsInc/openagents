import { Avatar as KitAvatar } from "@effect/ui-kit"
import type { Html } from "@effect/ui/html"
import { Icon, type IconName } from "./Icon.ts"
import type { UiChild } from "./types.ts"

export type AvatarColor =
  | "primary"
  | "secondary"
  | "success"
  | "info"
  | "discovery"
  | "danger"

export interface AvatarOptions {
  readonly key?: string | undefined
  readonly name?: string | undefined
  readonly imageUrl?: string | undefined
  readonly icon?: IconName | undefined
  readonly overflowCount?: number | undefined
  readonly size?: number | undefined
  readonly color?: AvatarColor | undefined
  readonly variant?: "soft" | "solid" | undefined
  readonly className?: string | undefined
}

const initialsFor = (name?: string): string => {
  if (!name) return "?"
  const parts = name.trim().split(/\s+/).filter((p) => p.length > 0)
  if (parts.length === 0) return "?"
  if (parts.length === 1) return parts[0]!.charAt(0).toUpperCase()
  return `${parts[0]!.charAt(0)}${parts[parts.length - 1]!.charAt(0)}`.toUpperCase()
}

export const Avatar = <Msg>(h: Html.H<Msg>, options: AvatarOptions) => {
  const size = options.size ?? 28
  const color = options.color ?? "secondary"
  const variant = options.variant ?? "soft"
  const cls = options.className ? `oa-avatar ${options.className}` : "oa-avatar"

  if (options.overflowCount !== undefined) {
    const formatted = String(options.overflowCount)
    return h.span
      .class(cls)
      .style({ "--avatar-size": `${size}px` })
      .attrs({
        "data-color": color,
        "data-variant": variant,
        role: "presentation"
      })
      .children(
        h.span
          .class("oa-avatar-overflow")
          .attr("data-letter-count", String(formatted.length))
          .children(h.span.class("oa-avatar-overflow-symbol").children("+"), formatted)
      )
  }

  if (options.imageUrl) {
    return KitAvatar(h, {
      ...(options.key !== undefined ? { key: options.key } : {}),
      props: { src: options.imageUrl },
      view: (avatar) =>
        avatar
          .root(
            h.span
              .class(cls)
              .style({ "--avatar-size": `${size}px` })
              .attrs({
                "data-color": color,
                "data-variant": variant
              })
          )
          .children(
            avatar.image(
              h.img
                .class("oa-avatar-image")
                .attr("alt", options.name ?? "Avatar")
            ),
            avatar
              .fallback(h.span.class("oa-avatar-initial"))
              ?.children(initialsFor(options.name))
          )
    })
  }

  return h.span
    .class(cls)
    .style({ "--avatar-size": `${size}px` })
    .attrs({
      "data-color": color,
      "data-variant": variant,
      role: "img",
      "aria-label": options.name ?? "Avatar"
    })
    .children(
      options.icon
        ? Icon(h, { name: options.icon, size: Math.round(size * 0.56) })
        : h.span.class("oa-avatar-initial").children(initialsFor(options.name))
    )
}

export const AvatarGroup = <Msg, C extends UiChild<Msg>>(
  h: Html.H<Msg>,
  options: {
    readonly stack?: "start" | "end" | undefined
    readonly size?: number | undefined
    readonly className?: string | undefined
    readonly children: C
  }
) => {
  const el = h.div
    .class(options.className ? `oa-avatar-group ${options.className}` : "oa-avatar-group")
    .attr("data-stack", options.stack ?? "end")
  return (options.size !== undefined ? el.style({ "--avatar-size": `${options.size}px` }) : el)
    .children(options.children)
}
