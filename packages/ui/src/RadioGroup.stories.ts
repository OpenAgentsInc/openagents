import { control, defineStories } from "./library/story.ts"
import { RadioGroup } from "./RadioGroup.ts"

const values = ["fast", "balanced", "thorough"] as const

export default defineStories({
  group: "Primitives",
  title: "RadioGroup",
  spec: "COMPONENT-LIBRARY.md#32-primitives",
  status: "draft",
  tokens: ["--oa-ink-primary", "--oa-hairline-strong", "--oa-radius-full"],
  args: {
    value: control.select(values, "balanced"),
    direction: control.select(["row", "col"], "row"),
    disabled: control.boolean(false),
    marked: control.boolean(false)
  },
  render: (h, args, ctx) =>
    RadioGroup(h, {
      key: ctx.key,
      value: args.value,
      direction: args.direction,
      disabled: args.disabled,
      ariaLabel: "Effort",
      testId: "story-radio",
      options: [
        { value: "fast", label: "Fast" },
        {
          value: "balanced",
          label: "Balanced",
          ...(args.marked ? { ring: { state: "semantic" as const, tone: "info" as const, label: "Recommended" } } : {})
        },
        { value: "thorough", label: "Thorough" }
      ],
      onChange: (value) => {
        const next = values.find((entry) => entry === value)
        return next === undefined ? undefined : ctx.set("value", next)
      }
    }),
  stories: {
    Default: {},
    Column: { args: { direction: "col" } },
    Disabled: { args: { disabled: true } },
    Marked: {
      args: { marked: true, value: "fast" },
      play: ({ play, Locator }) => play.expect(Locator.attr("aria-label", "Recommended")).toExist()
    },
    Matrix: { matrix: { value: "*", direction: "*" } }
  },
  budget: { words: 3 }
})
