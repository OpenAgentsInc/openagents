import { control, defineStories } from "./library/story.ts"
import { Slider } from "./Slider.ts"

export default defineStories({
  group: "Primitives",
  title: "Slider",
  spec: "COMPONENT-LIBRARY.md#32-primitives",
  status: "draft",
  tokens: ["--oa-ink-primary", "--oa-surface-2", "--oa-radius-full"],
  args: {
    value: control.number(64, { min: 0, max: 100, step: 1 }),
    label: control.text("Volume"),
    disabled: control.boolean(false)
  },
  render: (h, args, ctx) =>
    h.div.attrs({ style: "width: 240px" }).children(
      Slider(h, {
        key: ctx.key,
        value: args.value,
        min: 0,
        max: 100,
        step: 1,
        label: args.label,
        unit: "%",
        disabled: args.disabled,
        testId: "story-slider",
        onChange: (value) => ctx.set("value", value)
      })
    ),
  stories: {
    Default: {},
    Empty: { args: { value: 0 } },
    Full: { args: { value: 100 } },
    Disabled: { args: { disabled: true } }
  },
  // The label and its tabular value.
  budget: { words: 2 }
})
