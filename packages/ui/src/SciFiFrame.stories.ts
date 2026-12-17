import { control, defineStories } from "./library/story.ts"
import { SciFiFrame } from "./SciFiFrame.ts"

export default defineStories({
  group: "Primitives",
  title: "SciFiFrame",
  covers: ["SciFiFrame"],
  spec: "COMPONENT-LIBRARY.md",
  status: "draft",
  tokens: ["--oa-surface-1", "--oa-hairline", "--oa-ink-primary"],
  args: {
    variant: control.select(
      ["corners", "lines", "octagon", "kranox", "nefrex", "nero"],
      "corners"
    ),
    animated: control.boolean(false),
    label: control.text("Active")
  },
  render: (h, args) =>
    h.div
      .style({ position: "relative", padding: "12px 16px", minWidth: "160px" })
      .children(
        SciFiFrame(h, {
          variant: args.variant,
          animated: args.animated,
          testId: "scifi-frame-story"
        }),
        h.span.children(args.label)
      ),
  stories: {
    Default: {
      play: ({ play, Locator }) => play.expect(Locator.testId("scifi-frame-story")).toExist()
    },
    Variants: { matrix: { variant: "*" } }
  },
  budget: { words: 2 }
})
