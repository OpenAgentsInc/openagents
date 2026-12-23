import { control, defineStories } from "../library/story.ts"
import {
  ArcadeAnimatedRectBorder,
  ArcadeFrame,
  ArcadeFrameSquare,
  ArcadeScaler
} from "./ArcadeFrame.ts"

export default defineStories({
  group: "Primitives",
  title: "ArcadeFrame",
  covers: [
    "ArcadeFrame",
    "ArcadeFrameSquare",
    "ArcadeAnimatedRectBorder",
    "ArcadeScaler"
  ],
  spec: "COMPONENT-LIBRARY.md",
  status: "stable",
  tokens: ["--oa-void", "--oa-arcade-border", "--oa-arcade-corner", "--oa-ink-primary"],
  args: {
    highlighted: control.boolean(false),
    alwaysShowBorder: control.boolean(false),
    alwaysShowBackground: control.boolean(true),
    label: control.text("System ready")
  },
  render: (h, args) =>
    ArcadeFrame(h, {
      highlighted: args.highlighted,
      alwaysShowBorder: args.alwaysShowBorder,
      alwaysShowBackground: args.alwaysShowBackground,
      testId: "story-arcade-frame",
      children: h.span.children(args.label)
    }),
  stories: {
    Default: {
      play: ({ play, Locator }) => play.expect(Locator.testId("story-arcade-frame")).toExist()
    },
    Highlighted: {
      args: { highlighted: true, label: "Armed" }
    },
    SvgParts: {
      render: (h) =>
        h.svg
          .attrs({ viewBox: "0 0 180 56", width: "180", height: "56", "data-testid": "story-arcade-frame-svg" })
          .children(
            ArcadeScaler(h, {
              scaleOrigin: { x: 0, y: 0 },
              scale: 1,
              children: ArcadeFrameSquare(h, { x: 2, y: 2, size: 12, corner: "topLeft" })
            }),
            ArcadeAnimatedRectBorder(h, { x: 4, y: 4, width: 172, height: 48, scale: 1 })
          ),
      budget: { words: 2 }
    }
  },
  budget: { words: 4 }
})
