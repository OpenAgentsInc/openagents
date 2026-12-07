import { control, defineStories } from "../library/story.ts"
import { TerminalBlock } from "./Tool.ts"

const outputs = {
  pass: "pnpm check\n0 errors",
  fail: "pnpm check\nsrc/Guard.ts(12,4): error TS2322"
} as const

export default defineStories({
  group: "Patterns",
  title: "TerminalBlock",
  spec: "COMPONENT-LIBRARY.md#429-code-surfaces-codeblock-diffview-terminalworkspace-fileeditor",
  status: "draft",
  tokens: ["--oa-surface-0", "--oa-hairline", "--text-code"],
  args: {
    result: control.select(["pass", "fail"], "pass")
  },
  render: (h, args, ctx) =>
    h.div.attrs({ style: "width: 100%; max-width: 520px" }).children(
      TerminalBlock(h, { keyPrefix: ctx.key, output: outputs[args.result] })
    ),
  stories: {
    Default: {},
    Results: { matrix: { result: "*" } }
  }
  // No budget: the words are command output.
})
