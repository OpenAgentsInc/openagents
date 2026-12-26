import { Workflow } from "@openagentsinc/coalesce/server"
import { Effect, Schema } from "effect"

export const OnboardWorkspaceInput = Schema.Struct({
  workspaceId: Schema.String,
  ownerEmail: Schema.String,
  planUsdCents: Schema.Number
})
export type OnboardWorkspaceInput = Schema.Schema.Type<typeof OnboardWorkspaceInput>

export const OnboardWorkspaceOutput = Schema.Struct({
  workspaceId: Schema.String,
  approvedBy: Schema.String,
  completedAt: Schema.String
})
export type OnboardWorkspaceOutput = Schema.Schema.Type<typeof OnboardWorkspaceOutput>

export const ApprovalDecision = Schema.Struct({
  approved: Schema.Boolean,
  reviewerId: Schema.String
})

export const OnboardWorkspace = Workflow.define({
  name: "workspaces.onboard",
  input: OnboardWorkspaceInput,
  output: OnboardWorkspaceOutput,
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
