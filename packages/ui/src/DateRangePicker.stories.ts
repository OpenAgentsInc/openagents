import { DateRangePicker } from "./DateRangePicker.ts"
import { control, defineStories } from "./library/story.ts"

export default defineStories({
  group: "Primitives",
  title: "DateRangePicker",
  spec: "COMPONENT-LIBRARY.md#32-primitives",
  tokens: ["--oa-surface-1", "--oa-hairline", "--oa-radius-card"],
  args: {
    picked: control.boolean(true),
    disabled: control.boolean(false)
  },
  render: (h, args, ctx) =>
    DateRangePicker(h, {
      key: `${ctx.key}-range`,
      props: {
        value: args.picked ? { start: "2026-12-10", end: "2026-12-20" } : null,
        today: "2026-12-20",
        placeholder: "Select dates",
        disabled: args.disabled,
        testId: `${ctx.key}-date-range`
      },
      onEmit: { Picked: ({ range }) => ctx.set("picked", range !== null) }
    }),
  stories: {
    Default: {},
    Empty: { args: { picked: false } },
    Disabled: { args: { disabled: true } }
  },
  budget: { words: 8 }
})
