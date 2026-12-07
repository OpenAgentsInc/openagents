import { Effect, Schema } from "effect"
import { UiSchema } from "effect/ui"
import type { View } from "effect/ui"
import { Html, HtmlServer } from "effect/ui/html"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

const NoMessage = UiSchema.TaggedEnum({ Noop: {} })
export type NoMessage = typeof NoMessage.Type

let harnessCount = 0

/** Renders a function primitive to an HTML string through the kit's server renderer. */
export const renderView = (
  view: (h: Html.H<NoMessage>) => View.Input<NoMessage, never>
): Promise<string> => {
  harnessCount += 1
  const Harness = Html.component({
    name: `DarklitHarness${harnessCount}`,
    props: Schema.Struct({}),
    model: Schema.Struct({}),
    message: NoMessage,
    restore: false
  }).make({
    init: () => ({}),
    update: { Noop: ($) => $.model },
    view: (h) => h.div.attr("data-harness", "").children(view(h))
  })
  return Effect.runPromise(HtmlServer.renderToHtml(Harness, {})).then((r) => r.html)
}

/** The visible text of rendered HTML: tags and screen-reader-only text removed. */
export const visibleText = (html: string): string =>
  html
    .replace(/<span class="oa-sr-only"[^>]*>.*?<\/span>/gs, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&[a-z#0-9]+;/g, " ")
    .replace(/\s+/g, " ")
    .trim()

export const darklitCss = (): string =>
  readFileSync(
    fileURLToPath(new URL("../styles/darklit-primitives.css", import.meta.url)),
    "utf8"
  )

/**
 * The body of the first CSS rule whose selector list has a line that starts
 * with `selector`.
 */
export const cssRule = (css: string, selector: string): string => {
  const lines = css.split("\n")
  let offset = 0
  for (const line of lines) {
    if (line.trimStart().startsWith(selector)) {
      const open = css.indexOf("{", offset)
      const close = css.indexOf("}", open)
      return css.slice(open + 1, close)
    }
    offset += line.length + 1
  }
  throw new Error(`no rule for ${selector}`)
}
