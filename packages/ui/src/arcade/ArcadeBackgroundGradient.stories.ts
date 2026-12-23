import { InlinePair } from "../InlinePair.ts"
import { control, defineStories } from "../library/story.ts"
import { ArcadeBackgroundGradient } from "./ArcadeBackgroundGradient.ts"

export default defineStories({
  group: "Primitives",
  title: "ArcadeBackgroundGradient",
  covers: ["ArcadeBackgroundGradient"],
  spec: "COMPONENT-LIBRARY.md",
  status: "stable",
  tokens: ["--oa-void", "--oa-arcade-white"],
  args: {
    primary: control.text("Relay mesh"),
    muted: control.text("$12.00")
  },
  render: (h, args) =>
    ArcadeBackgroundGradient(h, {
      width: 256,
      height: 160,
      testId: "story-arcade-bg-gradient",
      children: InlinePair(h, { primary: args.primary, muted: args.muted })
    }),
  stories: {
    Default: {
      play: ({ play, Locator }) => play.expect(Locator.testId("story-arcade-bg-gradient")).toExist()
    },
    PureSlab: {
      render: (h) =>
        ArcadeBackgroundGradient(h, {
          width: 256,
          height: 160,
          testId: "story-arcade-bg-gradient-slab"
        }),
      budget: { words: 0 }
    }
  },
  budget: { words: 4 }
})
