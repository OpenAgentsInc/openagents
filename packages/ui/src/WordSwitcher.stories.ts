import { Effect } from "effect"
import { control, defineStories } from "./library/story.ts"
import { WordSwitcher } from "./WordSwitcher.ts"

export default defineStories({
  group: "Primitives",
  title: "WordSwitcher",
  spec: "COMPONENT-LIBRARY.md#47-wordswitcher",
  status: "stable",
  tokens: ["--oa-ink-primary", "--oa-ink-faint", "--oa-ink-body", "--oa-hairline-strong", "--text-body"],
  args: {
    value: control.select(["text", "voice", "canvas"], "text"),
    count: control.select([2, 3], 2)
  },
  render: (h, args, ctx) =>
    WordSwitcher(h, {
      key: `${ctx.key}-switcher`,
      label: "Input",
      words: args.count === 2
        ? [{ value: "text", word: "Text" }, { value: "voice", word: "Voice" }]
        : [{ value: "text", word: "Text" }, { value: "voice", word: "Voice" }, { value: "canvas", word: "Canvas" }],
      value: args.value,
      onSelect: (value) => ctx.set("value", value),
      testId: "switcher"
    }),
  stories: {
    Default: {
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("switcher-text")).toHaveAttribute("aria-selected", "true")
    },
    Switches: {
      play: ({ play, Locator }) =>
        play.click(Locator.testId("switcher-voice")).pipe(
          Effect.andThen(play.expect(Locator.testId("switcher-voice")).toHaveAttribute("aria-selected", "true")),
          Effect.andThen(play.expect(Locator.testId("switcher-text")).toHaveAttribute("aria-selected", "false"))
        )
    },
    Voice: { args: { value: "voice" } },
    Three: { args: { count: 3 }, budget: { words: 3 } },
    Matrix: { args: { count: 3 }, matrix: { value: "*" }, budget: { words: 3 } }
  },
  budget: { words: 2 }
})
