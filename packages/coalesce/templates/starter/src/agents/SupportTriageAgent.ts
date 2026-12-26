import { Agent, Tool } from "@openagentsinc/coalesce/ai"
import { Policy } from "@openagentsinc/coalesce/server"
import { Effect, Schema } from "effect"

export const EscalateTicketInput = Schema.Struct({
  ticketId: Schema.String,
  severity: Schema.Literals(["low", "normal", "high"]),
  summary: Schema.String
})
export type EscalateTicketInput = Schema.Schema.Type<typeof EscalateTicketInput>

export const EscalateTicketTool = Tool.make({
  name: "escalate_ticket",
  description: "Escalate a billing or security support ticket to an on-call operator.",
  input: EscalateTicketInput,
  needsApproval: true,
  authorize: (_input, ctx) =>
    Policy.authorize(ctx.actor ?? { id: "usr_operator" }, "escalate", "SupportTicket"),
  execute: Effect.fn("EscalateTicketTool.execute")(function* (input: EscalateTicketInput) {
    return yield* Effect.succeed({
      escalated: true,
      ticketId: input.ticketId,
      severity: input.severity,
      scrubbedSummary: input.summary.replace(/sk-[A-Za-z0-9_-]+/g, "[REDACTED]")
    })
  })
})

export const SupportTriageAgent = Agent.define({
  name: "support-triage",
  model: "google/gemini-3.8-flash",
  tier: "OpenAgentsCloud",
  instructions:
    "Classify incoming workspace support requests and request operator confirmation before escalating high-severity issues.",
  tools: [EscalateTicketTool],
  timeoutMs: 45_000,
  maxSteps: 6
})
