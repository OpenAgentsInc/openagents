import { Icon } from "./Icon.ts"
import { Input } from "./Input.ts"
import { control, defineStories } from "./library/story.ts"

export default defineStories({
  group: "Primitives",
  title: "Input",
  spec: "COMPONENT-LIBRARY.md#411-input-and-textarea",
  status: "draft",
  tokens: ["--oa-surface-1", "--oa-hairline", "--oa-hairline-strong", "--oa-radius-control"],
  args: {
    value: control.text(""),
    placeholder: control.text("ada@example.com"),
    variant: control.select(["outline", "soft"], "outline"),
    size: control.select(["sm", "md", "lg"], "md"),
    invalid: control.boolean(false),
    disabled: control.boolean(false),
    clearable: control.boolean(false)
  },
  render: (h, args, ctx) =>
    Input(h, {
      value: args.value,
      placeholder: args.placeholder,
      variant: args.variant,
      size: args.size,
      invalid: args.invalid,
      disabled: args.disabled,
      clearable: args.clearable,
      ariaLabel: "Email",
      testId: "story-input",
      onInput: (value) => ctx.set("value", value),
      onClear: ctx.set("value", "")
    }),
  stories: {
    Default: {},
    Filled: { args: { value: "ada@example.com", clearable: true } },
    Invalid: { args: { value: "ada@", invalid: true } },
    Disabled: { args: { disabled: true } },
    Search: {
      render: (h, args, ctx) =>
        Input(h, {
          value: args.value,
          placeholder: "Search threads",
          variant: args.variant,
          size: args.size,
          clearable: true,
          ariaLabel: "Search",
          startAdornment: Icon(h, { name: "search", size: 16 }),
          onInput: (value) => ctx.set("value", value),
          onClear: ctx.set("value", "")
        })
    },
    Matrix: { matrix: { variant: "*", size: "*" } }
  },
  budget: { words: 5 }
})
