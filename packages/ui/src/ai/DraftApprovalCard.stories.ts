import type { EmailDraftRecord } from "@openagentsinc/shared/consumer-oauth.ts"
import { control, defineStories } from "../library/story.ts"
import { DraftApprovalCard } from "./DraftApprovalCard.ts"

const draft = (
  status: EmailDraftRecord["status"],
  priority: EmailDraftRecord["priority"]
): EmailDraftRecord => ({
  draftId: "story-draft",
  accountId: "story-account",
  connectionId: "story-connection",
  to: "dana@example.com",
  subject: "Board deck numbers",
  body: "Updated figures attached.",
  priority,
  status,
  approvalTokenHash: "story",
  createdAtMs: 0
})

/** An email draft waiting on you: an amber ring, the subject, the draft, the choices. */
export default defineStories({
  group: "Patterns",
  title: "DraftApprovalCard",
  spec: "COMPONENT-LIBRARY.md#41-ringglyph",
  status: "stable",
  tokens: ["--oa-sem-warn", "--oa-sem-ok", "--oa-hairline", "--oa-ink-primary", "--oa-ink-muted"],
  args: {
    status: control.select(["pending_approval", "approved_sent", "snoozed", "archived"], "pending_approval"),
    priority: control.select(["vip", "actionable", "fyi"], "vip"),
    submitting: control.boolean(false)
  },
  render: (h, args, ctx) =>
    h.div.attrs({ style: "width: 100%; max-width: 560px" }).children(
      DraftApprovalCard(h, {
        key: ctx.key,
        props: { draft: draft(args.status, args.priority), submitting: args.submitting },
        onEmit: {
          RequestedApproveAndSend: () => ctx.set("status", "approved_sent"),
          RequestedSaveEdit: () => ctx.action("Saved"),
          RequestedSnooze: () => ctx.set("status", "snoozed"),
          RequestedArchive: () => ctx.set("status", "archived")
        }
      })
    ),
  stories: {
    Default: {
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("draft-approval-subject")).toHaveText("Board deck numbers")
    },
    Sent: { args: { status: "approved_sent" } },
    Snoozed: { args: { status: "snoozed" } },
    Matrix: { matrix: { status: "*", priority: "*" } }
  },
  // Subject, recipient, the draft body, the safety line and four actions.
  budget: { words: 20 }
})
