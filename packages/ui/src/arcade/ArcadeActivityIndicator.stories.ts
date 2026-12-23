import { control, defineStories } from "../library/story.ts"
import { ArcadeActivityIndicator, ArcadeAnimatedArc } from "./ArcadeActivityIndicator.ts"

export default defineStories({
  group: "Primitives",
  title: "ArcadeActivityIndicator",
  covers: ["ArcadeActivityIndicator", "ArcadeAnimatedArc"],
  spec: "COMPONENT-LIBRARY.md",
  status: "stable",
  tokens: ["--oa-void", "--oa-arcade-tint"],
  args: {
    type: control.select(["small", "large"], "large")
  },
  render: (h, args) =>
    ArcadeActivityIndicator(h, {
      type: args.type,
      size: args.type === "large" ? 220 : 140,
      label: "Syncing",
      testId: "story-arcade-activity"
    }),
  stories: {
    Default: {
      play: ({ play, Locator }) => play.expect(Locator.testId("story-arcade-activity")).toExist()
    },
    Sizes: {
      matrix: { type: "*" }
    },
    StaticArc: {
      render: (h) =>
        h.svg
          .attrs({ viewBox: "0 0 80 80", width: "80", height: "80", "data-testid": "story-arcade-arc" })
          .children(ArcadeAnimatedArc(h, { cx: 40, cy: 40, radius: 26, strokeWidth: 8, rotationDeg: 30 }))
    }
  },
  budget: { words: 2 }
})
