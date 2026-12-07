import { Effect } from "effect"
import { control, defineStories } from "../library/story.ts"
import { askIds, AsksScreen } from "./screens/asks.ts"

/**
 * Asks: every session with a question out, who it waits on and for how long.
 * A reply that came back is selected, with the question, the reply and the
 * one action that feeds it to the session.
 */
export default defineStories({
  group: "Screens",
  title: "Asks",
  status: "draft",
  layout: "fill",
  args: {
    selected: control.select(askIds, "refund-rules"),
    auto: control.boolean(false)
  },
  render: (h, args, ctx) =>
    AsksScreen(h, ctx, {
      selected: args.selected,
      auto: args.auto,
      onSelect: (id) => {
        const next = askIds.find((entry) => entry === id)
        return next === undefined ? ctx.action("Selected", id) : ctx.set("selected", next)
      },
      onAuto: (auto) => ctx.set("auto", auto)
    }),
  stories: {
    Default: {
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.expect(Locator.testId("ask-refund-rules")).toHaveAttribute("data-selected", "true")
          yield* play.click(Locator.testId("asks-send"))
          yield* play.expect(Locator.testId("library-story")).toHaveAttribute("data-last-action", "Sent refund-rules")
        })
    },
    Waiting: { args: { selected: "invoice-export" } }
  }
  // No budget: the rows are the person's sessions and their teammates' words.
})
