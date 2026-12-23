import { Effect } from "effect"
import { control, defineStories } from "./library/story.ts"
import { ThemeSwitcher } from "./ThemeSwitcher.ts"

export default defineStories({
  group: "Primitives",
  title: "ThemeSwitcher",
  covers: ["ThemeSwitcher"],
  spec: "COMPONENT-LIBRARY.md",
  status: "stable",
  tokens: ["--oa-void", "--oa-surface-1", "--oa-hairline", "--oa-ink-primary"],
  args: {
    value: control.select(["darklit", "arcade", "psionic"], "darklit"),
    size: control.select(["sm", "md"], "md")
  },
  render: (h, args, ctx) =>
    ThemeSwitcher(h, {
      key: ctx.key,
      value: args.value,
      size: args.size,
      testId: "story-theme-switcher",
      onChange: (next) => ctx.set("value", next)
    }),
  stories: {
    Default: {
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.expect(Locator.testId("story-theme-switcher")).toHaveAttribute(
            "data-active-theme",
            "darklit"
          )
          yield* play.click(Locator.testId("story-theme-switcher-arcade"))
          yield* play.expect(Locator.testId("story-theme-switcher")).toHaveAttribute(
            "data-active-theme",
            "arcade"
          )
        })
    },
    Arcade: {
      args: { value: "arcade" }
    },
    Psionic: {
      args: { value: "psionic" }
    },
    Sizes: {
      matrix: { size: "*", value: "*" }
    }
  },
  budget: { words: 3 }
})
