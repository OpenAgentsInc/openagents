import { control, defineStories } from "../library/story.ts"
import { ToolStep } from "./Tool.ts"

export default defineStories({
  group: "Patterns",
  title: "ToolStep",
  spec: "COMPONENT-LIBRARY.md#422-executionrail",
  status: "stable",
  tokens: ["--oa-surface-0", "--oa-hairline", "--oa-ink-muted", "--text-code"],
  args: {
    kind: control.select(["command", "view"], "command"),
    result: control.select(["pass", "fail", "timeout"], "pass"),
    defaultOpen: control.boolean(true)
  },
  render: (h, args, ctx) =>
    h.div.attrs({ style: "width: 100%; max-width: 540px" }).children(
      ToolStep(h, {
        key: `${ctx.key}/${args.kind}/${args.result}/${args.defaultOpen}`,
        props: {
          defaultOpen: args.defaultOpen,
          tool:
            args.kind === "view"
              ? {
                  id: "read-1",
                  kind: "view",
                  command: "",
                  path: "src/Guard.ts",
                  found: args.result !== "fail",
                  exit: null,
                  timedOut: false,
                  output: args.result === "fail" ? "" : "export const guard = () => true"
                }
              : {
                  id: "cmd-1",
                  kind: "command",
                  command: "pnpm check",
                  path: "",
                  found: true,
                  exit: args.result === "fail" ? 1 : 0,
                  timedOut: args.result === "timeout",
                  output:
                    args.result === "fail"
                      ? "src/Guard.ts(12,4): error TS2322"
                      : args.result === "timeout"
                        ? "Timed out"
                        : "0 errors"
                }
        }
      })
    ),
  stories: {
    Default: {
      play: ({ play, Locator }) => play.expect(Locator.testId("ai-tool-cmd-1")).toExist()
    },
    FileRead: { args: { kind: "view", result: "pass" } },
    Results: { matrix: { result: "*" } }
  }
})
