import { PsionicService } from "@openagentsinc/coalesce"
import { Agent, Tool } from "@openagentsinc/coalesce/ai"
import { Policy } from "@openagentsinc/coalesce/server"
import { Effect, Schema } from "effect"

export const EscalateTicketInput = Schema.Struct({
  ticketId: Schema.String,
  severity: Schema.Literals(["low", "normal", "high"]),
  summary: Schema.String
})
export type EscalateTicketInput = typeof EscalateTicketInput.Type

export const EscalateTicketTool = Tool.make({
  name: "escalate_ticket",
  description: "Escalate a billing or security support ticket to an on-call operator.",
  input: EscalateTicketInput,
  needsApproval: true,
  // Approval is confirmation, NOT authorization: `authorize` re-runs on workflow resume.
  authorize: (ctx) => Policy.authorize(ctx, "escalate", "SupportTicket"),
  execute: Effect.fn("EscalateTicketTool.execute")(function* (input: EscalateTicketInput) {
    const psionic = yield* PsionicService
    const redacted = yield* psionic.redact(input.summary)
    return {
      escalated: true,
      ticketId: input.ticketId,
      severity: input.severity,
      scrubbedSummary: redacted.scrubbedText
    }
  })
})

/**
 * 3-tier `PsionicService` agent (`LocalOnDevice` -> `PairedHost` -> `OpenAgentsCloud`
 * strictly via `https://openagents.com/api/v1`). Truncated `FinishReason::Length` steps
 * automatically drop partial tool calls before execution.
 */
export const SupportTriageAgent = Agent.define({
  name: "support-triage",
  model: "google/gemini-3.8-flash",
  tier: "OpenAgentsCloud",
  instructions:
    "Classify incoming workspace support requests, scrub secrets locally via PsionicService, and request operator confirmation before escalating high-severity issues.",
  tools: [EscalateTicketTool],
  timeoutMs: 45_000,
  maxSteps: 6
})
