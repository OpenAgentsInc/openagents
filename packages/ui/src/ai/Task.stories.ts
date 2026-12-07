import { control, defineStories } from "../library/story.ts"
import { TaskList } from "./Task.ts"

export default defineStories({
  group: "Patterns",
  title: "TaskList",
  spec: "COMPONENT-LIBRARY.md#422-executionrail",
  status: "draft",
  tokens: ["--oa-ink-body", "--oa-ink-muted", "--oa-sem-ok"],
  args: {
    progress: control.select(["none", "some", "all"], "some")
  },
  render: (h, args, ctx) =>
    h.div.attrs({ style: "width: 100%; max-width: 420px" }).children(
      TaskList(h, {
        key: `${ctx.key}/${args.progress}`,
        props: {
          todos: [
            { id: "a", content: "Read guard", status: args.progress === "none" ? "pending" : "completed" },
            {
              id: "b",
              content: "Fix redirect",
              status: args.progress === "all" ? "completed" : args.progress === "some" ? "in_progress" : "pending"
            },
            { id: "c", content: "Add test", status: args.progress === "all" ? "completed" : "pending" }
          ]
        }
      })
    ),
  stories: {
    Default: {},
    Progress: { matrix: { progress: "*" } }
  },
  // Three two-word steps and the group's own label.
  budget: { words: 12 }
})
