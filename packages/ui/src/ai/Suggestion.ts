import type { Html } from "effect/ui/html"
import { primitiveButton } from "../primitives/ControlPrimitives.ts"

export interface SuggestionsOptions<Msg> {
  readonly items: ReadonlyArray<string>
  readonly onSelect: (prompt: string) => Msg
  readonly className?: string | undefined
}

/**
 * Quiet, single-row prompt starter chips standing below the centered empty composer.
 */
export const Suggestions = <Msg>(
  h: Html.H<Msg>,
  options: SuggestionsOptions<Msg>
) =>
  h.div
    .attrs({ "data-slot": "suggestions", "data-testid": "ai-suggestions" })
    .class(options.className ?? "")
    .children(
      ...options.items.map((prompt) =>
        primitiveButton(h)
          .key(prompt)
          .attrs({
            type: "button",
            "data-slot": "suggestion-chip"
          })
          .on("click", options.onSelect(prompt))
          .children(prompt)
      )
    )
