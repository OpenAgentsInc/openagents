import { defineStories } from "../library/story.ts"
import { ConnectorActionCard } from "./ConnectorActionCard.ts"

export default defineStories({
  group: "Patterns",
  title: "ConnectorActionCard",
  spec: "docs/specs/inline-connector-action-cards.md",
  status: "stable",
  tokens: ["--oa-hairline", "--oa-ink-muted", "--oa-sem-alert"],
  args: {},
  render: (h, _args, ctx) =>
    h.div.attrs({ style: "width: 100%; max-width: 560px" }).children(
      ConnectorActionCard(h, {
        key: ctx.key,
        props: {
          action: {
            key: "google_drive:reconnect:mnt_demo",
            provider: "google_drive",
            providerLabel: "Google Drive",
            actionKind: "reconnect",
            title: "Reconnect Google Drive",
            detail: "OAuth token refresh failed for Google Drive (HTTP 400).",
            statusLabel: "Auth expired",
            mountId: "mnt_demo",
            mountLabel: "Cakbam",
            accountHint: "chris@openagents.com",
            destinationHref: "/teams?tab=connectors",
            destinationLabel: "Open Connectors",
            destinationPathHint: "Teams → Connectors",
            accessMode: "read_write",
            canStartOAuth: true
          }
        }
      })
    ),
  stories: {
    Default: {}
  }
})
