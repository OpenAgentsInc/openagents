import { WorkingDirPicker } from "./WorkingDirPicker.ts"
import { control, defineStories } from "./library/story.ts"

export default defineStories({
  group: "Primitives",
  title: "WorkingDirPicker",
  tokens: ["--oa-surface-1", "--oa-hairline", "--oa-radius-card"],
  args: {
    cwd: control.select(
      ["/Users/alex/work/openagents", "/Users/alex/work/docs", ""],
      "/Users/alex/work/openagents"
    ),
    disabled: control.boolean(false)
  },
  render: (h, args, ctx) =>
    WorkingDirPicker(h, {
      key: `${ctx.key}-cwd`,
      props: {
        cwd: args.cwd,
        recentCwds: ["/Users/alex/work/openagents", "/Users/alex/work/docs"],
        disabled: args.disabled,
        testId: `${ctx.key}-working-dir`
      },
      onEmit: {
        RequestedBrowse: () => ctx.action("Browse"),
        SelectedDirectory: ({ path }) =>
          path === "/Users/alex/work/openagents" || path === "/Users/alex/work/docs"
            ? ctx.set("cwd", path)
            : ctx.action("SelectedDirectory", path)
      }
    }),
  stories: {
    Default: {},
    Unset: { args: { cwd: "" } },
    Disabled: { args: { disabled: true } }
  },
  budget: { words: 16 }
})
