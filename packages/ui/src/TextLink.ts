import type { Html } from "effect/ui/html"
import { Icon } from "./Icon.ts"
import type { UiChild } from "./types.ts"

export interface TextLinkOptions<Msg, C extends UiChild<Msg>> {
  readonly href: string
  readonly color?: "primary" | "secondary" | undefined
  readonly underline?: boolean | undefined
  readonly external?: boolean | undefined
  readonly className?: string | undefined
  readonly attrs?: Record<string, string | undefined> | undefined
  readonly onClick?: Msg | undefined
  readonly children: C
}

export const TextLink = <Msg, C extends UiChild<Msg>>(
  h: Html.H<Msg>,
  options: TextLinkOptions<Msg, C>
) => {
  const isExternal = options.external ?? /^https?:\/\//.test(options.href)
  let el = h.a
    .class(options.className ? `oa-text-link ${options.className}` : "oa-text-link")
    .attrs({
      href: options.href,
      target: isExternal ? "_blank" : undefined,
      rel: isExternal ? "noopener noreferrer" : undefined,
      "data-color": options.color ?? "primary",
      "data-underline": options.underline !== false ? "" : undefined,
      ...options.attrs
    })

  if (options.onClick !== undefined) {
    el = el.on("click", options.onClick)
  }

  return el.children(
    options.children,
    isExternal ? Icon(h, { name: "arrow-up-right", size: 14, className: "oa-external-link-icon" }) : null
  )
}
