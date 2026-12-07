import type { PendingPermit } from "@openagentsinc/shared/wire.ts"
import { control, defineStories } from "../library/story.ts"
import { ApprovalCardView } from "./ApprovalCard.ts"

const permits: Record<"command" | "question" | "push", PendingPermit> = {
  command: {
    ticket: 7,
    kind: "permit",
    question: false,
    title: "Run shell command",
    command: "pnpm test",
    options: []
  },
  question: {
    ticket: 8,
    kind: "ask",
    question: true,
    title: "Which branch?",
    command: "",
    options: ["main", "release"]
  },
  push: {
    ticket: 9,
    kind: "permit",
    question: false,
    title: "Push to main",
    command: "git push origin main",
    options: []
  }
}

/** An approval: an amber ring, one line, the choices. Details open on demand. */
export default defineStories({
  group: "Patterns",
  title: "ApprovalCardView",
  spec: "COMPONENT-LIBRARY.md#41-ringglyph",
  status: "stable",
  tokens: ["--oa-sem-warn", "--oa-sem-ok", "--oa-sem-alert", "--oa-hairline", "--oa-ink-primary"],
  args: {
    permit: control.select(["command", "question", "push"], "command"),
    status: control.select(["idle", "submitting", "resolved", "failed"], "idle"),
    detailsOpen: control.boolean(false)
  },
  render: (h, args, ctx) =>
    h.div.attrs({ style: "width: 100%; max-width: 640px" }).children(
      ApprovalCardView(h, {
        permit: permits[args.permit],
        status: args.status,
        decision: args.status === "submitting" ? "allow" : null,
        error: args.status === "failed" ? "Network timeout" : null,
        className: "w-full",
        detailsOpen: args.detailsOpen,
        onToggleDetails: (open) => ctx.set("detailsOpen", open),
        onAllow: ctx.action("Allowed"),
        onDeny: ctx.action("Denied"),
        onSelectOption: (option) => ctx.action("Picked", option)
      })
    ),
  stories: {
    Default: {
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("approval-title")).toHaveText("Run shell command")
    },
    Question: { args: { permit: "question" } },
    Details: { args: { detailsOpen: true } },
    Resolved: { args: { status: "resolved" } },
    Failed: { args: { status: "failed" } },
    Submitting: { args: { status: "submitting" } },
    Push: { args: { permit: "push" } }
  },
  // The line, the command being approved, the choices, and `Details`.
  budget: { words: 14 }
})
