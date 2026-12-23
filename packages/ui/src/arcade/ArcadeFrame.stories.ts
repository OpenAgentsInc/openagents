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
  tokens: ["--oa-void", "--oa-arcade-border", "--oa-arcade-corner", "--oa-arcade-white"],
  args: {
    visible: control.boolean(true),
    highlighted: control.boolean(false),
    alwaysShowBorder: control.boolean(false),
    alwaysShowBackground: control.boolean(false),
    label: control.text("System ready")
  },
  render: (h, args) =>
    ArcadeFrame(h, {
      width: 220,
      height: 100,
      visible: args.visible,
      highlighted: args.highlighted,
      alwaysShowBorder: args.alwaysShowBorder,
      alwaysShowBackground: args.alwaysShowBackground,
      testId: "story-arcade-frame",
      children: args.label.length > 0 ? h.span.children(args.label) : undefined
    }),
  stories: {
    Default: {
      play: ({ play, Locator }) => play.expect(Locator.testId("story-arcade-frame")).toExist()
    },
    Highlighted: {
      args: { highlighted: true, label: "Armed" }
    },
    EmptyFrame: {
      args: { label: "" }
    },
    SvgParts: {
      render: (h) =>
        h.svg
          .attrs({
            viewBox: "0 0 200 60",
            width: "200",
            height: "60",
            "data-testid": "story-arcade-frame-svg"
          })
          .children(
            ArcadeScaler(h, {
              scaleOrigin: { x: 0, y: 0 },
              scale: 1,
              children: ArcadeFrameSquare(h, { x: 1.5, y: 1.5, size: 20, corner: "topLeft" })
            }),
            ArcadeScaler(h, {
              scaleOrigin: { x: 200, y: 60 },
              scale: 1,
              children: ArcadeFrameSquare(h, { x: 178.5, y: 38.5, size: 20, corner: "bottomRight" })
            }),
            ArcadeAnimatedRectBorder(h, { x: 3, y: 3, width: 194, height: 54, scale: 1 }),
            h.rect.class("oa-arcade-frame-bg").attrs({ x: "3", y: "3", width: "194", height: "54" }),
            h.rect
              .class("oa-arcade-frame-highlight")
              .attrs({ x: "3", y: "3", width: "194", height: "54", opacity: "0.2" })
          ),
      budget: { words: 2 }
    }
  },
  budget: { words: 4 }
})
