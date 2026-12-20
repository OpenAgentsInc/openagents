import type { CapabilityAdmissionRequest } from "@openagentsinc/shared/capability-grants.ts"
import { control, defineStories } from "../library/story.ts"
import { CapabilityAdmissionCard } from "./CapabilityAdmissionCard.ts"

const makeRequest = (
  status: "pending" | "approved" | "rejected"
): CapabilityAdmissionRequest => ({
  requestId: "req-1",
  capabilityId: "cap-pr-summary",
  name: "Pull request summary",
  description: "Read repository diffs and summarize status checks.",
  version: "1.0.0",
  revision: 1,
  evalRunId: "eval-1",
  evalPassedCount: 4,
  evalTotalCount: 4,
  evalRanAtMs: 1_766_220_000_000,
  declaredEffects: {
    reads: true,
    writes: false,
    network: true,
    process: false,
    delegates: false
  },
  requestedEffects: {
    reads: true,
    writes: false,
    network: true,
    process: false,
    delegates: false
  },
  scope: {
    allowedPaths: ["packages/ui"],
    allowedHosts: ["api.github.com"],
    maxCallsPerRun: 5
  },
  status,
  createdAtMs: 1_766_220_000_000
})

export default defineStories({
  group: "Patterns",
  title: "CapabilityAdmissionCard",
  tokens: ["--oa-surface-1", "--oa-hairline", "--oa-radius-card"],
  args: {
    status: control.select(["pending", "approved", "rejected"], "pending"),
    submitting: control.boolean(false)
  },
  render: (h, args, ctx) =>
    h.div.attrs({ style: "width: 100%; max-width: 540px" }).children(
      CapabilityAdmissionCard(h, {
        key: `${ctx.key}-${args.status}`,
        props: {
          request: makeRequest(args.status),
          submitting: args.submitting,
          testId: `${ctx.key}-admission`
        },
        onEmit: {
          Approved: ({ capabilityId }) => ctx.action("Approved", capabilityId),
          Rejected: ({ capabilityId }) => ctx.action("Rejected", capabilityId)
        }
      })
    ),
  stories: {
    Default: {},
    Approved: { args: { status: "approved" } },
    Rejected: { args: { status: "rejected" } }
  }
})
