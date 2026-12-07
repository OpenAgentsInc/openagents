import { control, defineStories } from "../library/story.ts"
import { ActivityGroup } from "./ActivityGroup.ts"

/** The source of `ExecutionRail`: steps a turn took, folded into one group. */
export default defineStories({
  group: "Patterns",
  title: "ActivityGroup",
  spec: "COMPONENT-LIBRARY.md#422-executionrail",
  status: "draft",
  tokens: ["--oa-hairline", "--oa-ink-muted", "--text-code"],
  args: {
    streaming: control.boolean(false),
    defaultOpen: control.boolean(true)
  },
  render: (h, args, ctx) =>
    h.div.attrs({ style: "width: 100%; max-width: 560px" }).children(
      ActivityGroup(h, {
        key: `${ctx.key}/${args.defaultOpen ? "open" : "closed"}`,
        props: {
          streaming: args.streaming,
          durationMs: 14_000,
          defaultOpen: args.defaultOpen,
          items: [
            { id: "think", kind: "thought", text: "Read the route guard first.", running: false },
            { id: "read", kind: "view", path: "src/Guard.ts", found: true, output: "", running: false },
            {
              id: "check",
              kind: "command",
              command: "pnpm check",
              exit: 0,
              timedOut: false,
              output: "0 errors",
              durationMs: 2400,
              running: args.streaming
            }
          ]
        }
      })
    ),
  stories: {
    Default: {},
    Running: { args: { streaming: true } },
    Folded: { args: { defaultOpen: false } }
  }
  // No budget: step content is the agent's work.
})
