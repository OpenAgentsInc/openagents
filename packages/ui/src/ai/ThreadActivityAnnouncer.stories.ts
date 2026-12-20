import { control, defineStories } from "../library/story.ts"
import { ThreadActivityAnnouncer } from "./ThreadActivityAnnouncer.ts"

export default defineStories({
  group: "Primitives",
  title: "ThreadActivityAnnouncer",
  args: {
    politeText: control.text("Assistant finished turn"),
    assertiveText: control.text("")
  },
  render: (h, args, ctx) =>
    ThreadActivityAnnouncer(h, {
      key: `${ctx.key}-announcer`,
      props: {
        politeText: args.politeText,
        assertiveText: args.assertiveText,
        testId: `${ctx.key}-thread-announcer`
      }
    }),
  stories: {
    Default: {},
    Alert: { args: { assertiveText: "Approval needed" } }
  },
  budget: { words: 6 }
})
