import { control, defineStories } from "./library/story.ts"
import { Switch } from "./Switch.ts"

export default defineStories({
  group: "Primitives",
  title: "Switch",
  spec: "COMPONENT-LIBRARY.md#32-primitives",
  status: "draft",
  tokens: ["--oa-ink-primary", "--oa-surface-2", "--oa-ease", "--oa-dur-fast"],
  args: {
    checked: control.boolean(true),
    disabled: control.boolean(false),
    label: control.text("Notifications"),
    labelPosition: control.select(["start", "end"], "end")
  },
  render: (h, args, ctx) =>
    Switch(h, {
      checked: args.checked,
      disabled: args.disabled,
      label: args.label,
      labelPosition: args.labelPosition,
      testId: "story-switch",
      onCheckedChange: (checked) => ctx.set("checked", checked)
    }),
  stories: {
    Default: {},
    Off: { args: { checked: false } },
    Disabled: { args: { disabled: true } },
    Matrix: { matrix: { checked: "*", disabled: "*" } }
  },
  budget: { words: 4 }
})
