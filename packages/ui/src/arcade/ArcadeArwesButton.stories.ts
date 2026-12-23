import { Effect } from "effect"
import { control, defineStories } from "../library/story.ts"
import { ArcadeArwesButton, ArcadeArwesTextInput } from "./ArcadeArwesButton.ts"

export default defineStories({
  group: "Primitives",
  title: "ArcadeArwesButton",
  covers: ["ArcadeArwesButton", "ArcadeArwesTextInput"],
  spec: "COMPONENT-LIBRARY.md",
  status: "stable",
  tokens: ["--oa-void", "--oa-arcade-border", "--oa-arcade-corner", "--oa-arcade-white"],
  args: {
    label: control.text("Arcade"),
    highlighted: control.boolean(false),
    disabled: control.boolean(false),
    accentFont: control.boolean(false),
    inputValue: control.text("")
  },
  render: (h, args, ctx) =>
    ArcadeArwesButton(h, {
      label: args.label,
      highlighted: args.highlighted,
      disabled: args.disabled,
      accentFont: args.accentFont,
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
    Highlighted: {
      args: { label: "Arcade", highlighted: true }
    },
    AccentWordmark: {
      args: { label: "Arcade", accentFont: true }
    },
    ArwesInput: {
      render: (h, args, ctx) =>
        ArcadeArwesTextInput(h, {
          value: args.inputValue,
          placeholder: "Enter host",
          focused: true,
          onInput: (next) => ctx.set("inputValue", next),
          testId: "story-arwes-input"
        }),
      budget: { words: 3 }
    },
    Disabled: {
      args: { disabled: true }
    }
  },
  budget: { words: 3 }
})
