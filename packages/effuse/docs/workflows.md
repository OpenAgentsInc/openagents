# Durable 5-Table Workflows

Effuse's `Workflow` engine (`workflow.ts` in `@openagentsinc/effuse/server`) provides crash-safe, deterministic multi-step orchestration, multi-day sleeps with **zero idle worker fibers**, typed human/webhook resume tokens, and message inboxes—all backed by **five ordinary SQL tables** in your existing SQLite, PostgreSQL, or MySQL database (zero external orchestrator cluster required).

## The Canonical 5-Table SQL Schema

| SQL Table | Responsibility |
| --- | --- |
| `workflow_runs` | Tracks each workflow instance (`id`, `workflow_name`, `status`, `input_json`, `output_json`, `error_json`, `attempt`, `locked_until`, `created_at`, `updated_at`). |
| `workflow_steps` | Append-only memoized journal of completed deterministic steps (`run_id`, `step_key`, `status`, `result_json`, `attempt`, `completed_at`). |
| `workflow_waits` | Timer wakeups for `run.sleep(key, duration)` (`run_id`, `step_key`, `wake_at`, `resumed_at`). Workers release the run immediately and pick it back up when `wake_at <= now`. |
| `workflow_tokens` | Typed external resume tokens & human approvals (`id`, `run_id`, `token_name`, `token_hash`, `payload_json`, `expires_at`, `consumed_at`). |
| `workflow_inbox` | Ordered, durable external signals delivered to running workflows via `run.receive(inboxName)` (`id`, `run_id`, `inbox_name`, `payload_json`, `consumed_at`, `created_at`). |

## Deterministic Replay Rules

Workflow definitions execute by replaying from the top on resume:
1. When execution reaches `yield* run.step("charge-card", fn)`, Effuse checks `workflow_steps` for `(run_id, "charge-card")`. If already `"completed"`, `run.step` returns the stored `result_json` immediately without re-invoking `fn`.
2. Keep non-deterministic I/O, random IDs, clock reads, and HTTP calls **inside `run.step(...)`** so replay reaches identical step keys in identical order.
3. When `run.sleep`, `run.waitForToken`, or `run.receive` has not yet resolved, Effuse suspends the Effect fiber cleanly, checkpoints the wait row, and frees the worker slot (`0` idle RAM/CPU while waiting days or weeks).

## Defining a Workflow (`Workflow.define`)

```ts
import { Effect, Schema } from "effect"
import { Workflow } from "@openagentsinc/effuse/server"

export const ApprovalDecisionSchema = Schema.Struct({
  approved: Schema.Boolean,
  reviewerId: Schema.String
})

export const OnboardingWorkflow = Workflow.define({
  name: "workspaces.onboarding",
  input: Schema.Struct({
    workspaceId: Schema.String,
    ownerEmail: Schema.String,
    planUsdCents: Schema.Number
  }),
  output: Schema.Struct({
    workspaceId: Schema.String,
    approvedBy: Schema.String,
    completedAt: Schema.String
  }),
  run: (run, input) =>
    Effect.gen(function* () {
      // 1. Memoized side-effecting step
      yield* run.step("record-welcome", () =>
        Effect.succeed({
          workspaceId: input.workspaceId,
          ownerEmail: input.ownerEmail
        })
      )

      // 2. Durable zero-worker sleep stored in workflow_waits
      yield* run.sleep("three-day-trial", "3 days")

      // 3. Suspend until a typed human/webhook approval token arrives
      const decision = yield* run.waitForToken("billing-review", ApprovalDecisionSchema)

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
```

## Starting, Inspecting & Completing Workflow Runs

```ts
import { Effect } from "effect"
import { Workflow } from "@openagentsinc/effuse/server"
import { OnboardingWorkflow } from "../workflows/OnboardingWorkflow.js"

export const startWorkspaceOnboarding = (workspaceId: string, ownerEmail: string) =>
  Effect.gen(function* () {
    const workflows = yield* Workflow
    const started = yield* workflows.start(OnboardingWorkflow, {
      workspaceId,
      ownerEmail,
      planUsdCents: 1_000 // $10.00 USD
    })

    // Deliver an external note to workflow_inbox
    yield* workflows.sendInbox(started.runId, "audit-notes", {
      note: "Requested during workspace signup"
    })

    return started.runId
  })

export const approvePendingOnboarding = (tokenId: string, reviewerId: string) =>
  Effect.gen(function* () {
    const workflows = yield* Workflow
    yield* workflows.resumeWithToken(tokenId, {
      approved: true,
      reviewerId
    })
  })
```

Run `effuse workflow:list` (or `effuse workflow:list --json`) to inspect all registered durable workflows. In tests, pair `WorkflowTestLayer` with `VirtualClock.travel("3 days")` to verify multi-day `run.sleep` and token-resume paths in `< 10 ms`. See [AI Agents, Tools & Vector Search](./ai.md) for human-in-the-loop agent tool approvals built on `workflow_tokens`.
