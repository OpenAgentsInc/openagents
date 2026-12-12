import type { Html } from "effect/ui/html"
import { Icon, type IconSize } from "./Icon.ts"
import type { UiChild } from "./types.ts"

export interface ExternalLinkOptions<Msg, C extends UiChild<Msg>> {
  readonly href: string
  readonly children: C
  readonly className?: string | undefined
  readonly iconSize?: IconSize | undefined
  readonly key?: string | undefined
  readonly attrs?: Record<string, string | undefined> | undefined
  readonly onClick?: Msg | undefined
}

/**
 * Reusable external anchor that always opens in a new tab (`target="_blank"`,
 * `rel="noopener noreferrer"`) with a diagonal up-right arrow next to its label.
 */
export const ExternalLink = <Msg, C extends UiChild<Msg>>(
  h: Html.H<Msg>,
  options: ExternalLinkOptions<Msg, C>
) => {
  const base = options.key !== undefined ? h.a.key(options.key) : h.a
  let el = base
    .class(options.className ? `oa-external-link ${options.className}` : "oa-external-link")
    .attrs({
      ...options.attrs,
      href: options.href,
      target: "_blank",
      rel: "noopener noreferrer"
    })

  if (options.onClick !== undefined) {
    el = el.on("click", options.onClick)
  }

  return el.children(
    h.span(options.children),
    Icon(h, {
      name: "arrow-up-right",
      size: options.iconSize ?? 14,
      className: "oa-external-link-icon"
    })
  )
}
