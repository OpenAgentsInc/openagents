import { Checkbox } from "./Checkbox.ts"
import { control, defineStories } from "./library/story.ts"

export default defineStories({
  group: "Primitives",
  title: "Checkbox",
  spec: "COMPONENT-LIBRARY.md#32-primitives",
  status: "draft",
  tokens: ["--oa-ink-primary", "--oa-hairline-strong", "--oa-radius-control"],
  args: {
    checked: control.boolean(true),
    indeterminate: control.boolean(false),
    disabled: control.boolean(false),
    label: control.text("Require approval"),
    orientation: control.select(["left", "right"], "left")
  },
  render: (h, args, ctx) =>
    Checkbox(h, {
      key: ctx.key,
      checked: args.checked,
      indeterminate: args.indeterminate,
      disabled: args.disabled,
      label: args.label,
      orientation: args.orientation,
      testId: "story-checkbox",
      onCheckedChange: (checked) => ctx.set("checked", checked)
    }),
  stories: {
    Default: {},
    Unchecked: { args: { checked: false } },
    Indeterminate: { args: { indeterminate: true } },
    Disabled: { args: { disabled: true } },
    Matrix: { matrix: { checked: "*", disabled: "*" } }
  },
  budget: { words: 4 }
})
