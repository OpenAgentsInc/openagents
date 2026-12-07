import { Effect } from "effect"
import { control, defineStories } from "./library/story.ts"
import { ValueChip } from "./ValueChip.ts"

export default defineStories({
  group: "Primitives",
  title: "ValueChip",
  spec: "COMPONENT-LIBRARY.md#46-valuechip",
  status: "stable",
  tokens: [
    "--oa-hairline",
    "--oa-hairline-strong",
    "--oa-ink-body",
    "--oa-ink-primary",
    "--oa-ink-muted",
    "--oa-radius-control",
    "--text-ui"
  ],
  args: {
    value: control.text("Opus"),
    expanded: control.boolean(false),
    disabled: control.boolean(false)
  },
  render: (h, args, ctx) =>
    ValueChip(h, {
      value: args.value,
      label: "Model",
      expanded: args.expanded,
      disabled: args.disabled,
      onPress: ctx.set("expanded", !args.expanded),
      testId: "chip"
    }),
  stories: {
    Default: {
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("chip")).toHaveAttribute("aria-label", "Model: Opus")
    },
    Opens: {
      play: ({ play, Locator }) =>
        play.click(Locator.testId("chip")).pipe(
          Effect.andThen(play.expect(Locator.testId("chip")).toHaveAttribute("aria-expanded", "true"))
        )
    },
    Expanded: { args: { expanded: true } },
    Disabled: { args: { disabled: true } },
    Branch: { args: { value: "main" } },
    Schedule: { args: { value: "Weekly" } },
    TwoWords: { args: { value: "Fable 5" } },
    Named: {
      render: (h) =>
        ValueChip(h, { value: "Claude Opus 4.5", label: "Model", named: true, testId: "chip" }),
      budget: { words: 3 }
    },
    Matrix: { matrix: { expanded: "*", disabled: "*" } }
  },
  budget: { words: 2 }
})
