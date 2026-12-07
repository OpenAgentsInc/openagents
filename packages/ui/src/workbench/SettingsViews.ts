import { Html } from "effect/ui/html"

export const SettingsSectionHeader = <Msg>(
  h: Html.H<Msg>,
  options: {
    readonly title: string
    /** Off by default: a section needs a subtitle only when the title can't say it. */
    readonly description?: string | undefined
  }
) =>
  h.div.class("flex flex-col gap-1").children(
    h.h2.class("text-heading font-medium text-primary").children(options.title),
    options.description !== undefined && options.description !== ""
      ? h.p.class("text-xs text-secondary").children(options.description)
      : null
  )
