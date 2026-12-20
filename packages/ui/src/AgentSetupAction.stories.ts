import { AgentSetupAction } from "./AgentSetupAction.ts"
import { control, defineStories } from "./library/story.ts"

export default defineStories({
  group: "Patterns",
  title: "AgentSetupAction",
  tokens: ["--oa-hairline", "--oa-radius-pill"],
  args: {
    label: control.text("Agent setup"),
    copied: control.boolean(false),
    iconOnly: control.boolean(false),
    withRun: control.boolean(true),
    size: control.select(["xs", "sm", "md"], "xs")
  },
  render: (h, args, ctx) =>
    AgentSetupAction(h, {
      intentId: "workspace",
      prompt: "Configure workspace repository.",
      docsUrl: "https://openagents.com/AGENTS.md",
      label: args.label,
      copied: args.copied,
      iconOnly: args.iconOnly,
      size: args.size,
      onCopy: ctx.set("copied", true),
      onRunInAgentQ: args.withRun ? ctx.action("Run in Agent Q") : undefined
    }),
  stories: {
    Default: {},
    Copied: { args: { copied: true } },
    IconOnly: { args: { iconOnly: true } },
    Sizes: { matrix: { size: "*" } }
  },
  budget: { words: 12 }
})
