import { control, defineStories } from "../library/story.ts"
import { ArcadeActivityIndicator, ArcadeAnimatedArc } from "./ArcadeActivityIndicator.ts"

export default defineStories({
  group: "Primitives",
  title: "ArcadeActivityIndicator",
  covers: ["ArcadeActivityIndicator", "ArcadeAnimatedArc"],
  spec: "COMPONENT-LIBRARY.md",
  status: "stable",
  tokens: ["--oa-arcade-tint"],
  args: {
    type: control.select(["small", "large"], "large")
  },
  render: (h, args) =>
    ArcadeActivityIndicator(h, {
      type: args.type,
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
          .attrs({ viewBox: "0 0 64 64", width: "64", height: "64", "data-testid": "story-arcade-arc" })
          .children(ArcadeAnimatedArc(h, { cx: 32, cy: 32, radius: 22, rotationDeg: 30 }))
    }
  },
  budget: { words: 2 }
})
