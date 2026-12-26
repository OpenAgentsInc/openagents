import { Workflow } from "@openagentsinc/effuse/server"
import { Effect, Schema } from "effect"

export const OnboardingWorkflowInput = Schema.Struct({
  workspaceId: Schema.String,
  ownerEmail: Schema.String,
  planUsdCents: Schema.Number
})
export type OnboardingWorkflowInput = Schema.Schema.Type<typeof OnboardingWorkflowInput>

export const OnboardingWorkflowOutput = Schema.Struct({
  workspaceId: Schema.String,
  approvedBy: Schema.String,
  completedAt: Schema.String
})
export type OnboardingWorkflowOutput = Schema.Schema.Type<typeof OnboardingWorkflowOutput>

export const ApprovalDecision = Schema.Struct({
  approved: Schema.Boolean,
  reviewerId: Schema.String
})

export const OnboardingWorkflow = Workflow.define({
  name: "workspaces.onboarding",
  input: OnboardingWorkflowInput,
  output: OnboardingWorkflowOutput,
  run: (run, input) =>
    Effect.gen(function* () {
      yield* run.step("record-welcome", () =>
        Effect.succeed({
          workspaceId: input.workspaceId,
          ownerEmail: input.ownerEmail
        })
      )

      yield* run.sleep("three-day-trial", "3 days")

      const decision = yield* run.waitForToken("billing-review", ApprovalDecision)

      const completedAt = yield* run.step("finalize-onboarding", () =>
        Effect.succeed("2026-12-28T00:00:00.000Z")
      )

      return {
        workspaceId: input.workspaceId,
        approvedBy: decision.approved ? decision.reviewerId : "auto-starter-tier",
        completedAt
      }
    })
})
