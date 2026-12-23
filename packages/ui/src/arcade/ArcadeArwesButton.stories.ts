import { Effect } from "effect"
import { Icon } from "../Icon.ts"
import { control, defineStories } from "../library/story.ts"
import { ArcadeArwesButton } from "./ArcadeArwesButton.ts"

export default defineStories({
  group: "Primitives",
  title: "ArcadeArwesButton",
  covers: ["ArcadeArwesButton"],
  spec: "COMPONENT-LIBRARY.md",
  status: "stable",
  tokens: ["--oa-arcade-border", "--oa-arcade-corner", "--oa-arcade-tint", "--oa-ink-primary"],
  args: {
    label: control.text("Deploy node"),
    disabled: control.boolean(false),
    accentFont: control.boolean(false)
  },
  render: (h, args, ctx) =>
    ArcadeArwesButton(h, {
      label: args.label,
      disabled: args.disabled,
      accentFont: args.accentFont,
      leftAccessory: Icon(h, { name: "zap", size: 16 }),
      onClick: ctx.action("click"),
      testId: "story-arwes-button"
    }),
  stories: {
    Default: {
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.expect(Locator.testId("story-arwes-button")).toExist()
          yield* play.click(Locator.testId("story-arwes-button"))
        })
    },
    AccentWordmark: {
      args: { label: "Arcade", accentFont: true }
    },
    Disabled: {
      args: { disabled: true }
    }
  },
  budget: { words: 3 }
})
