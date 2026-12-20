import { control, defineStories } from "../library/story.ts"
import { McpAppFrame } from "./McpAppFrame.ts"

export default defineStories({
  group: "Patterns",
  title: "McpAppFrame",
  tokens: ["--oa-surface-1", "--oa-hairline", "--oa-radius-card"],
  args: {
    title: control.text("Worker monitor"),
    serverName: control.text("ops-tools"),
    prefersBorder: control.boolean(true),
    showHeader: control.boolean(true)
  },
  render: (h, args, ctx) =>
    h.div.attrs({ style: "width: 100%; max-width: 560px" }).children(
      McpAppFrame(h, {
        key: `${ctx.key}-mcp-app`,
        props: {
          title: args.title,
          serverName: args.serverName,
          html: "<section><p>Queue healthy: 3 workers online</p></section>",
          prefersBorder: args.prefersBorder,
          showHeader: args.showHeader,
          initialHeight: 160,
          testId: `${ctx.key}-mcp-frame`
        },
        onEmit: {
          RequestedToolCall: ({ name }) => ctx.action("ToolCall", name),
          RequestedOpenLink: ({ url }) => ctx.action("OpenLink", url),
          SentAppMessage: ({ text }) => ctx.action("AppMessage", text),
          ChangedDisplayMode: ({ mode }) => ctx.action("DisplayMode", mode)
        }
      })
    ),
  stories: {
    Default: {},
    Chromeless: { args: { showHeader: false } },
    Borderless: { args: { prefersBorder: false } }
  },
  budget: { words: 25 }
})
