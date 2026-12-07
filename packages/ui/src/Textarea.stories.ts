import { control, defineStories } from "./library/story.ts"
import { Textarea } from "./Textarea.ts"

export default defineStories({
  group: "Primitives",
  title: "Textarea",
  spec: "COMPONENT-LIBRARY.md#411-input-and-textarea",
  status: "draft",
  tokens: ["--oa-surface-1", "--oa-hairline", "--oa-hairline-strong", "--oa-radius-control"],
  args: {
    value: control.text(""),
    placeholder: control.text("Fix the login redirect"),
    variant: control.select(["outline", "soft"], "outline"),
    size: control.select(["sm", "md", "lg", "xl"], "md"),
    rows: control.number(3, { min: 1, max: 12, step: 1 }),
    invalid: control.boolean(false),
    disabled: control.boolean(false)
  },
  render: (h, args, ctx) =>
    Textarea(h, {
      value: args.value,
      placeholder: args.placeholder,
      variant: args.variant,
      size: args.size,
      rows: args.rows,
      invalid: args.invalid,
      disabled: args.disabled,
      attrs: { "aria-label": "Prompt" },
      onInput: (value) => ctx.set("value", value)
    }),
  stories: {
    Default: {},
    Invalid: { args: { invalid: true } },
    Disabled: { args: { disabled: true } },
    Matrix: { matrix: { variant: "*", size: "*" } }
  },
  budget: { words: 5 }
})
