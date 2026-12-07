import { DatePicker } from "./DatePicker.ts"
import { DateRangePicker } from "./DateRangePicker.ts"
import { control, defineStories } from "./library/story.ts"

export default defineStories({
  group: "Primitives",
  title: "DatePicker",
  covers: ["DateRangePicker"],
  spec: "COMPONENT-LIBRARY.md#32-primitives",
  status: "draft",
  tokens: ["--oa-surface-1", "--oa-hairline", "--oa-radius-card"],
  args: {
    picked: control.boolean(true),
    disabled: control.boolean(false)
  },
  render: (h, args, ctx) =>
    DatePicker(h, {
      key: ctx.key,
      props: {
        value: args.picked ? "2026-12-07" : null,
        today: "2026-12-07",
        placeholder: "Date",
        disabled: args.disabled,
        testId: "story-date"
      },
      onEmit: { Picked: ({ date }) => ctx.set("picked", date !== null) }
    }),
  stories: {
    Default: {},
    Empty: { args: { picked: false } },
    Disabled: { args: { disabled: true } },
    Range: {
      render: (h, args, ctx) =>
        DateRangePicker(h, {
          key: ctx.key,
          props: {
            value: args.picked ? { start: "2026-12-01", end: "2026-12-07" } : null,
            today: "2026-12-07",
            placeholder: "Dates",
            disabled: args.disabled,
            testId: "story-range"
          },
          onEmit: { Picked: ({ range }) => ctx.set("picked", range !== null) }
        }),
      budget: { words: 8 }
    }
  },
  // A date is a value: "Dec 7, 2026".
  budget: { words: 4 }
})
