import { control, defineStories } from "./library/story.ts"
import { Select } from "./Select.ts"
import { SelectControl } from "./SelectControl.ts"

const models = [
  { value: "opus", label: "Opus" },
  { value: "sonnet", label: "Sonnet" },
  { value: "haiku", label: "Haiku" }
]

export default defineStories({
  group: "Primitives",
  title: "Select",
  covers: ["SelectControl"],
  spec: "COMPONENT-LIBRARY.md#412-menu-select-popover",
  status: "draft",
  tokens: ["--oa-surface-1", "--oa-hairline", "--oa-radius-card", "--oa-radius-control"],
  args: {
    value: control.select(["opus", "sonnet", "haiku"], "opus"),
    variant: control.select(["outline", "soft", "ghost"], "outline"),
    size: control.select(["2xs", "xs", "sm", "md", "lg"], "md"),
    disabled: control.boolean(false),
    invalid: control.boolean(false)
  },
  render: (h, args, ctx) =>
    Select(h, {
      key: ctx.key,
      props: {
        value: args.value,
        items: models,
        variant: args.variant,
        size: args.size,
        disabled: args.disabled,
        invalid: args.invalid,
        ariaLabel: "Model",
        testId: "story-select"
      },
      onEmit: {
        Picked: ({ value }) =>
          value === "opus" || value === "sonnet" || value === "haiku" ? ctx.set("value", value) : undefined
      }
    }),
  stories: {
    Default: {},
    Disabled: { args: { disabled: true } },
    Invalid: { args: { invalid: true } },
    Matrix: { matrix: { variant: "*", size: "*" } },
    Static: {
      render: (h, args) => SelectControl(h, { text: "Opus", variant: args.variant, size: "sm" })
    }
  },
  // The trigger and three items of at most three words.
  budget: { words: 4 }
})
