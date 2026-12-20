import { control, defineStories } from "../library/story.ts"
import {
  DesktopMcpPanel,
  type DesktopMcpServerItem
} from "./DesktopMcpPanel.ts"

const SERVERS: ReadonlyArray<DesktopMcpServerItem> = [
  {
    id: "fs",
    name: "Filesystem",
    transport: "stdio",
    target: "mcp-filesystem",
    enabled: true,
    status: "connected",
    tools: ["read", "write"]
  },
  {
    id: "git",
    name: "Git",
    transport: "sse",
    target: "local/sse",
    enabled: false,
    status: "disabled",
    tools: ["diff"]
  }
]

export default defineStories({
  group: "Patterns",
  title: "DesktopMcpPanel",
  tokens: ["--oa-surface-0", "--oa-surface-1", "--oa-ink-primary", "--oa-hairline"],
  args: {
    showAddForm: control.boolean(false),
    transport: control.select(["stdio", "sse"], "stdio")
  },
  render: (h, args, ctx) =>
    h.div.style({ width: "560px" }).children(
      DesktopMcpPanel(h, {
        servers: SERVERS,
        showAddForm: args.showAddForm,
        draft: {
          name: "linear",
          transport: args.transport,
          target: "mcp-linear"
        },
        onToggleServer: (id) => ctx.action("ToggleServer", id),
        onRemoveServer: (id) => ctx.action("RemoveServer", id),
        onToggleAddForm: () => ctx.set("showAddForm", !args.showAddForm),
        onChangeDraftName: (name) => ctx.action("DraftName", name),
        onChangeDraftTransport: (transport) => ctx.set("transport", transport),
        onChangeDraftTarget: (target) => ctx.action("DraftTarget", target),
        onSubmitDraft: () => ctx.action("SubmitDraft")
      })
    ),
  stories: {
    Default: {
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("dk-mcp-panel")).toExist()
    },
    AddForm: { args: { showAddForm: true } }
  },
  budget: { words: 34 }
})
