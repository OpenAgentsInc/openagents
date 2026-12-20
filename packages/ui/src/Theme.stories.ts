import { control, defineStories } from "./library/story.ts"
import { ThemeProvider } from "./Theme.ts"

export default defineStories({
  group: "Primitives",
  title: "ThemeProvider",
  tokens: ["--oa-void", "--oa-surface-0", "--oa-ink-primary"],
  args: {
    theme: control.select(["dark", "system", "light"], "dark"),
    label: control.text("Darklit surface")
  },
  render: (h, args) =>
    ThemeProvider(h, { theme: args.theme }).children(
      h.div
        .attrs({ "data-testid": "story-theme-provider" })
        .style({ padding: "16px", minWidth: "200px" })
        .children(args.label)
    ),
  stories: {
    Default: {
      play: ({ play, Locator }) =>
        play.expect(Locator.attr("data-theme", "dark")).toExist()
    },
    Modes: { matrix: { theme: "*" } }
  },
  budget: { words: 4 }
})
