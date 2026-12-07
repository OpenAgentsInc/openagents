import { Effect } from "effect"
import { control, defineStories } from "../library/story.ts"
import { memoryIds, MemoryScreen, memoryScopes } from "./screens/memory.ts"

/**
 * Memory in two scopes. Mine follows one person across every codebase. Team
 * is one store everyone searches by meaning. The search here has a question
 * typed, and the closest memory is open.
 */
export default defineStories({
  group: "Screens",
  title: "Memory",
  status: "draft",
  layout: "fill",
  args: {
    scope: control.select(memoryScopes, "team"),
    query: control.text("what happens when someone cancels late"),
    selected: control.select(memoryIds, "cutoff")
  },
  render: (h, args, ctx) =>
    MemoryScreen(h, ctx, {
      scope: args.scope,
      query: args.query,
      selected: args.selected,
      onScope: (value) => {
        const next = memoryScopes.find((entry) => entry === value)
        return next === undefined ? undefined : ctx.set("scope", next)
      },
      onQuery: (query) => ctx.set("query", query),
      onSelect: (id) => ctx.set("selected", id)
    }),
  stories: {
    Default: {
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.expect(Locator.testId("memory-cutoff")).toHaveAttribute("data-selected", "true")
          yield* play.expect(Locator.testId("memory-remember")).toExist()
        })
    },
    Mine: { args: { scope: "mine", query: "", selected: "tests" } }
  }
  // No budget: memories are what people wrote.
})
