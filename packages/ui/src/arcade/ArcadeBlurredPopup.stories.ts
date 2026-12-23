import { Effect } from "effect"
import { control, defineStories } from "../library/story.ts"
import {
  ArcadeBlurredPopup,
  ArcadeTouchablePopupHandler
} from "./ArcadeBlurredPopup.ts"

export default defineStories({
  group: "Patterns",
  title: "ArcadeBlurredPopup",
  covers: ["ArcadeBlurredPopup", "ArcadeTouchablePopupHandler"],
  spec: "COMPONENT-LIBRARY.md",
  status: "stable",
  tokens: ["--oa-arcade-popup-bg", "--oa-arcade-popup-fg", "--oa-arcade-border", "--oa-arcade-btn-hud-bg"],
  args: {
    open: control.boolean(false),
    maxBlur: control.number(10, { min: 2, max: 20, step: 2 }),
    alignment: control.select(
      ["bottom-left", "bottom-right", "top-left", "top-right"],
      "bottom-left"
    )
  },
  render: (h, args, ctx) =>
    h.div.style({ display: "flex", gap: "16px", alignItems: "center" }).children(
      ArcadeBlurredPopup(h, {
        open: args.open,
        maxBlur: args.maxBlur,
        alignment: args.alignment,
        triggerLabel: "Actions",
        testId: "story-blurred-popup",
        onOpenChange: (next) => ctx.set("open", next),
        options: [
          {
            id: "reply",
            label: "Reply",
            icon: "corner-down-left",
            onSelect: ctx.set("open", false)
          },
          {
            id: "copy",
            label: "Copy link",
            icon: "copy",
            onSelect: ctx.set("open", false)
          }
        ]
      }),
      ArcadeTouchablePopupHandler(h, {
        label: "Hold options",
        onOpenPopup: ctx.set("open", true),
        onPress: ctx.action("tap"),
        testId: "story-popup-handler",
        children: h.span.style({ padding: "8px 12px" }).children("Hold")
      })
    ),
  stories: {
    Default: {
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.click(Locator.testId("story-blurred-popup-trigger"))
          yield* play.expect(Locator.testId("story-blurred-popup-menu")).toExist()
          yield* play.click(Locator.testId("story-blurred-popup-item-reply"))
          yield* play.expect(Locator.testId("story-blurred-popup-menu")).toBeAbsent()
        })
    },
    Open: {
      args: { open: true }
    }
  },
  budget: { words: 8 }
})
