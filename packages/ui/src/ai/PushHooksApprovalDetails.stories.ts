import { control, defineStories } from "../library/story.ts"
import { PushHooksApprovalDetails } from "./PushHooksApprovalDetails.ts"

export default defineStories({
  group: "Patterns",
  title: "PushHooksApprovalDetails",
  tokens: ["--oa-surface-1", "--oa-hairline", "--oa-radius-card"],
  args: {
    branch: control.text("main"),
    showNote: control.boolean(true)
  },
  render: (h, args) =>
    h.div.attrs({ style: "width: 100%; max-width: 520px" }).children(
      PushHooksApprovalDetails(h, {
        showNote: args.showNote,
        pushHooks: {
          branch: args.branch,
          remote: "origin",
          files: [".husky/pre-push"],
          commands: [
            {
              name: "pre-push",
              command: "pnpm test"
            }
          ],
          digest: "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"
        }
      })
    ),
  stories: {
    Default: {},
    Compact: { args: { showNote: false } }
  }
})
