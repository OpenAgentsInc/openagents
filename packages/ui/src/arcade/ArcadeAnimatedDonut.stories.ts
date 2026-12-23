import { control, defineStories } from "../library/story.ts"
import { ArcadeAnimatedDonut, ArcadeDonutChart } from "./ArcadeAnimatedDonut.ts"

export default defineStories({
  group: "Primitives",
  title: "ArcadeAnimatedDonut",
  covers: ["ArcadeAnimatedDonut", "ArcadeDonutChart"],
  spec: "COMPONENT-LIBRARY.md",
  status: "stable",
  tokens: ["--oa-arcade-tint", "--oa-hairline-subtle"],
  args: {
    progress: control.number(0.68, { min: 0, max: 1, step: 0.05 }),
    radius: control.number(26, { min: 14, max: 48, step: 2 })
  },
  render: (h, args) =>
    ArcadeAnimatedDonut(h, {
      percentageComplete: args.progress,
      radius: args.radius,
      label: "Upload progress",
      testId: "story-arcade-donut"
    }),
  stories: {
    Default: {
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("story-arcade-donut")).toHaveAttribute("aria-valuenow", "68")
    },
    AliasChart: {
      render: (h) =>
        ArcadeDonutChart(h, {
          percentageComplete: 0.9,
          radius: 24,
          testId: "story-arcade-donut-alias"
        })
    }
  },
  budget: { words: 2 }
})
