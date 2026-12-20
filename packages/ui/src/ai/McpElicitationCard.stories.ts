import { control, defineStories } from "../library/story.ts"
import { McpElicitationCard } from "./McpElicitationCard.ts"

export default defineStories({
  group: "Patterns",
  title: "McpElicitationCard",
  tokens: ["--oa-surface-1", "--oa-hairline", "--oa-radius-card"],
  args: {
    mode: control.select(["form", "url", "oauth"], "form"),
    submitting: control.boolean(false),
    disabled: control.boolean(false)
  },
  render: (h, args, ctx) =>
    h.div.attrs({ style: "width: 100%; max-width: 520px" }).children(
      McpElicitationCard(h, {
        key: `${ctx.key}-${args.mode}`,
        props: {
          requestKey: "elic-1",
          mode: args.mode,
          title: "Select deploy region",
          serverName: "cloud-tools",
          message: "Choose target region for staging deploy.",
          fields: [
            {
              name: "region",
              type: "string",
              title: "Region",
              required: true,
              enumValues: ["us-central", "eu-west"],
              enumLabels: ["Central", "West"],
              defaultValue: "us-central"
            }
          ],
          url: "https://openagents.com/consent",
          scopes: ["deploy:write"],
          submitting: args.submitting,
          disabled: args.disabled,
          testId: `${ctx.key}-elicitation`
        },
        onEmit: {
          Accepted: ({ contentJson }) => ctx.action("Accepted", contentJson),
          Declined: ({ requestKey }) => ctx.action("Declined", requestKey),
          Cancelled: ({ requestKey }) => ctx.action("Cancelled", requestKey)
        }
      })
    ),
  stories: {
    Default: {},
    UrlConsent: { args: { mode: "url" } },
    OauthPrompt: { args: { mode: "oauth" } }
  }
})
