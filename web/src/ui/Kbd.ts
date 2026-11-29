import type { Html } from "@effect/ui/html"

export const Kbd = <Msg>(
  h: Html.H<Msg>,
  keys: string,
  className?: string | undefined
) =>
  h.kbd
    .class(className ? `oa-kbd ${className}` : "oa-kbd")
    .children(keys)
