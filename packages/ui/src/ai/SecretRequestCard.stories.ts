import type { SecretSourceSummary } from "@openagentsinc/shared/secrets.ts"
import { control, defineStories } from "../library/story.ts"
import { SecretRequestCard } from "./SecretRequestCard.ts"

const sampleSources: ReadonlyArray<SecretSourceSummary> = [
  {
    id: "op-cli",
    kind: "one_password_cli",
    label: "1Password",
    referencePlaceholder: "op://Staging/Webhook/secret",
    invalidReferenceMessage: "Enter a valid vault reference."
  }
]

export default defineStories({
  group: "Patterns",
  title: "SecretRequestCard",
  tokens: ["--oa-surface-1", "--oa-hairline", "--oa-radius-card"],
  args: {
    status: control.select(["pending", "saved", "declined"], "pending"),
    submitting: control.boolean(false)
  },
  render: (h, args, ctx) =>
    h.div.attrs({ style: "width: 100%; max-width: 520px" }).children(
      SecretRequestCard(h, {
        key: `${ctx.key}-${args.status}`,
        props: {
          item: {
            id: "sec-1",
            sessionId: "sess-1",
            label: "Webhook secret",
            reason: "Verify webhook signatures in staging.",
            status: args.status,
            createdAtMs: 1_766_220_000_000
          },
          sources: sampleSources,
          submitting: args.submitting,
          testId: `${ctx.key}-secret-card`
        },
        onEmit: {
          SubmittedDirect: ({ requestId }) => ctx.action("SubmittedDirect", requestId),
          SubmittedReference: ({ reference }) => ctx.action("SubmittedReference", reference),
          Declined: ({ requestId }) => ctx.action("Declined", requestId)
        }
      })
    ),
  stories: {
    Default: {},
    Saved: { args: { status: "saved" } },
    Declined: { args: { status: "declined" } }
  }
})
