import { control, defineStories } from "../library/story.ts"
import { ThreadFindBar } from "./ThreadFindBar.ts"

export default defineStories({
  group: "Patterns",
  title: "ThreadFindBar",
  tokens: ["--oa-surface-1", "--oa-hairline", "--oa-radius-card"],
  args: {
    open: control.boolean(true),
    query: control.text("timeout"),
    caseSensitive: control.boolean(false),
    matchCount: control.number(4, { min: 0, max: 20, step: 1 })
  },
  render: (h, args, ctx) =>
    h.div
      .class("relative rounded-xl border border-subtle bg-surface")
      .attrs({ style: "width: 100%; max-width: 480px; min-height: 64px" })
      .children(
        ThreadFindBar(h, {
          key: `${ctx.key}-find`,
          props: {
            open: args.open,
            query: args.query,
            caseSensitive: args.caseSensitive,
            matchCount: args.matchCount,
            activeMatchIndex: 0,
            testId: `${ctx.key}-find-bar`
          },
          onEmit: {
            ChangedQuery: ({ query }) => ctx.set("query", query),
            ToggledCaseSensitive: () => ctx.set("caseSensitive", !args.caseSensitive),
            RequestedNext: () => ctx.action("Next"),
            RequestedPrev: () => ctx.action("Prev"),
            RequestedClose: () => ctx.set("open", false)
          }
        })
      ),
  stories: {
    Default: {},
    NoMatches: { args: { query: "missing", matchCount: 0 } },
    CaseSensitive: { args: { caseSensitive: true } }
  },
  budget: { words: 12 }
})
