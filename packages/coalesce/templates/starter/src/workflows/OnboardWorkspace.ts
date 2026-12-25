import { Mail, Workflow } from "@openagentsinc/coalesce/server"
import { Effect, Schema } from "effect"

export const OnboardWorkspaceInput = Schema.Struct({
  workspaceId: Schema.String,
  ownerEmail: Schema.String,
  planUsdCents: Schema.Number
})
export type OnboardWorkspaceInput = typeof OnboardWorkspaceInput.Type

export const OnboardWorkspaceOutput = Schema.Struct({
  workspaceId: Schema.String,
  approvedBy: Schema.String,
  completedAt: Schema.String
})
export type OnboardWorkspaceOutput = typeof OnboardWorkspaceOutput.Type

const ApprovalDecision = Schema.Struct({
  approved: Schema.Boolean,
  reviewerId: Schema.String
})

/**
 * Durable 5-table workflow (`workflow_runs`, `workflow_steps`, `workflow_waits`,
 * `workflow_tokens`, `workflow_inbox`) demonstrating replay-safe steps, zero-worker
 * sleep suspension, and typed resume tokens.
 */
export const OnboardWorkspace = Workflow.define({
  name: "workspaces.onboard",
  input: OnboardWorkspaceInput,
  output: OnboardWorkspaceOutput,
  execute: (run, input) =>
    Effect.gen(function* () {
      yield* run.step("send-welcome-mail", () =>
        Effect.gen(function* () {
          const mail = yield* Mail
          yield* mail.send({
            to: input.ownerEmail,
            subject: "Welcome to Coalesce",
            mailable: "WorkspaceWelcome"
          })
          return { delivered: true }
        })
      )

      // Suspends in `workflow_waits` with zero idle worker fibers held.
      yield* run.sleep("3 days")

      const token = yield* run.createToken(ApprovalDecision, "billing-review")
      const decision = yield* token.wait({ timeout: "7 days" })

      const completedAt = yield* run.step("finalize-onboarding", () =>
        Effect.succeed(new Date().toISOString())
      )

      return {
        workspaceId: input.workspaceId,
        approvedBy: decision.approved ? decision.reviewerId : "auto-starter-tier",
        completedAt
      }
    })
})
