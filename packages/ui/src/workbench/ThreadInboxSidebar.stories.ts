import { control, defineStories } from "../library/story.ts"
import {
  renderSidebarComparisonGallery,
  ThreadInboxSidebar
} from "./ThreadInboxSidebar.ts"

export default defineStories({
  group: "Patterns",
  title: "ThreadInboxSidebar",
  status: "draft",
  layout: "fill",
  tokens: [
    "--oa-void",
    "--oa-surface-0",
    "--oa-surface-1",
    "--oa-surface-2",
    "--oa-surface-3",
    "--oa-hairline",
    "--oa-hairline-subtle",
    "--oa-hairline-strong",
    "--oa-ink-primary",
    "--oa-ink-body",
    "--oa-ink-muted",
    "--oa-ink-faint",
    "--oa-sem-warn",
    "--oa-sem-alert",
    "--oa-radius-control",
    "--oa-radius-card"
  ],
  args: {
    variant: control.select(["card", "hybrid", "hybrid-folders", "folder", "slim"], "card"),
    showDrafts: control.boolean(true),
    showSearch: control.boolean(true),
    showRowLayoutToggle: control.boolean(true),
    credits: control.text("$48.72")
  },
  render: (h, args, ctx) =>
    h.div
      .style({ padding: "20px", display: "flex", alignItems: "flex-start", gap: "20px" })
      .children(
        ThreadInboxSidebar(h, {
          key: `${ctx.key}-${args.variant}`,
          props: {
            variant: args.variant,
            showDrafts: args.showDrafts,
            showSearch: args.showSearch,
            showRowLayoutToggle: args.showRowLayoutToggle,
            creditsAmount: args.credits,
            height: "680px",
            testId: "thread-inbox-sidebar"
          }
        })
      ),
  stories: {
    CompareAll: {
      render: (h, _args, ctx) =>
        renderSidebarComparisonGallery(h, () => ctx.action("Selected", "current"))
    },
    FullCardInbox: {
      args: { variant: "card", showRowLayoutToggle: true }
    },
    HybridDarklit: {
      args: { variant: "hybrid", showRowLayoutToggle: false }
    },
    HybridFolders: {
      args: { variant: "hybrid-folders", showRowLayoutToggle: false }
    },
    SlimInbox: {
      args: { variant: "slim", showRowLayoutToggle: false }
    }
  }
})
