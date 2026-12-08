import { defineStories } from "../library/story.ts"
import { ActionCard } from "./ActionCard.ts"

export default defineStories({
  group: "Patterns",
  title: "ActionCard",
  spec: "docs/audits/2026-12-08-ui-simplification-audit.md",
  status: "stable",
  tokens: ["--oa-surface-1", "--oa-hairline", "--oa-ink-primary", "--oa-ink-muted"],
  args: {},
  render: (h, _args, ctx) =>
    h.div.attrs({ style: "width: 100%; max-width: 520px" }).children(
      ActionCard(h, {
        key: ctx.key,
        props: {
          action: {
            id: "act_drive_demo",
            kind: "oauth",
            icon: "plug",
            title: "Connect Google Drive",
            detail: "Read and sync files from selected folders.",
            actionLabel: "Connect",
            href: "https://accounts.google.com/o/oauth2/v2/auth",
            external: true,
            provider: "google_drive"
          }
        }
      })
    ),
  stories: {
    Default: {},
    ChooseFolder: {
      render: (h, _args, ctx) =>
        h.div.attrs({ style: "width: 100%; max-width: 520px" }).children(
          ActionCard(h, {
            key: ctx.key,
            props: {
              action: {
                id: "act_folder_demo",
                kind: "folder",
                icon: "folder",
                title: "Choose folder",
                detail: "Grant workspace access on this Mac.",
                actionLabel: "Choose folder",
                actionId: "pick_folder"
              }
            }
          })
        )
    },
    AddCredits: {
      render: (h, _args, ctx) =>
        h.div.attrs({ style: "width: 100%; max-width: 520px" }).children(
          ActionCard(h, {
            key: ctx.key,
            props: {
              action: {
                id: "act_credits_demo",
                kind: "credits",
                icon: "gauge",
                title: "Add credits",
                detail: "Top up USD credits for cloud runs.",
                actionLabel: "Add credits",
                href: "/settings/usage"
              }
            }
          })
        )
    }
  }
})
