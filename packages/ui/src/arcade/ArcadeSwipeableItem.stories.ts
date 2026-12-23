import { Effect } from "effect"
import { InlinePair } from "../InlinePair.ts"
import { control, defineStories } from "../library/story.ts"
import {
  ArcadeSwipeableItem,
  ArcadeTouchableFeedback
} from "./ArcadeGestures.ts"

export default defineStories({
  group: "Patterns",
  title: "ArcadeSwipeableItem",
  covers: ["ArcadeSwipeableItem", "ArcadeTouchableFeedback"],
  spec: "COMPONENT-LIBRARY.md",
  status: "stable",
  tokens: ["--oa-surface-0", "--oa-surface-1", "--oa-arcade-chip-bg", "--oa-arcade-tint"],
  args: {
    direction: control.select(["left", "right"], "left"),
    swipes: control.number(0, { min: 0, max: 20, step: 1 })
  },
  render: (h, args, ctx) =>
    h.div.style({ display: "flex", flexDirection: "column", gap: "12px", width: "320px" }).children(
      ArcadeSwipeableItem(h, {
        swipeDirection: args.direction,
        actionLabel: "Archive",
        onSwipeComplete: ctx.set("swipes", args.swipes + 1),
        testId: "story-arcade-swipe",
        children: InlinePair(h, { primary: "Deploy receipt", muted: `${args.swipes}` })
      }),
      ArcadeTouchableFeedback(h, {
        onClick: ctx.action("press"),
        testId: "story-arcade-touchable",
        children: h.span.children("Tap card")
      })
    ),
  stories: {
    Default: {
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.click(Locator.testId("story-arcade-swipe-action"))
          yield* play.expect(Locator.testId("story-arcade-swipe")).toExist()
        })
    }
  },
  budget: { words: 6 }
})
