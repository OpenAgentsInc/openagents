# Durable 5-Table Workflows

Coalesce's `Workflow` engine (`workflow.ts` in `@openagentsinc/coalesce/server`) provides crash-safe, deterministic multi-step orchestration, multi-day sleeps with **zero idle worker threads**, typed human/webhook resume tokens, and message inboxes—all backed by **five ordinary SQL tables** in your existing SQLite, PostgreSQL, or MySQL database (zero external orchestrator cluster required).

## The Canonical 5-Table SQL Schema

| SQL Table | Responsibility |
| --- | --- |
| `workflow_runs` | Tracks each workflow instance (`id`, `workflow_name`, `status`, `input_json`, `output_json`, `error_json`, `attempt`, `locked_until`, `created_at`, `updated_at`). |
| `workflow_steps` | Append-only memoized journal of completed deterministic steps (`run_id`, `step_key`, `status`, `result_json`, `attempt`, `completed_at`). |
| `workflow_waits` | Timer wakeups for `run.sleep(duration)` (`run_id`, `step_key`, `wake_at`, `resumed_at`). Workers release the run immediately and pick it back up when `wake_at <= now`. |
| `workflow_tokens` | Typed external resume tokens & human approvals (`id`, `run_id`, `token_name`, `token_hash`, `payload_json`, `expires_at`, `consumed_at`). |
| `workflow_inbox` | Ordered, durable external signals delivered to running workflows via `run.receive(inboxName)` (`id`, `run_id`, `inbox_name`, `payload_json`, `consumed_at`, `created_at`). |

## Deterministic Replay Rules

Workflow definitions execute by replaying from the top on resume:
1. When execution reaches `yield* run.step("charge-card", fn)`, Coalesce checks `workflow_steps` for `(run_id, "charge-card")`. If already `"completed"`, `run.step` returns the stored `result_json` immediately without re-invoking `fn`.
2. Keep non-deterministic I/O, random IDs, clock reads, and HTTP calls **inside `run.step(...)`** so replay reaches identical step keys in identical order.
3. When `run.sleep`, `run.waitForToken`, or `run.receive` has not yet resolved, Coalesce suspends the Effect fiber cleanly, checkpoints the wait row, and frees the worker slot (`0` idle RAM/CPU while waiting days or weeks).

## Defining a Workflow (`Workflow.define`)

```ts
import { Duration, Effect, Schema } from "effect"
import { Workflow } from "@openagentsinc/coalesce/server"

export const ApprovalDecisionSchema = Schema.Struct({
  approved: Schema.Boolean,
  reviewerId: Schema.String
})

export const EnterpriseCreditGrantWorkflow = Workflow.define({
  name: "billing.enterprise-credit-grant",
  input: Schema.Struct({
    accountId: Schema.String,
    amountUsdCents: Schema.Number
  }),
  output: Schema.Struct({
    granted: Schema.Boolean,
    finalAmountUsdCents: Schema.Number
  }),
  run: (run, input) =>
    Effect.gen(function* () {
      // 1. Memoized side-effecting step with automatic retries
      const riskCheck = yield* run.step(
        "evaluate-account-standing",
        () => Effect.succeed({ eligible: input.amountUsdCents <= 500_000 }),
        { retries: 3, backoff: Duration.seconds(2) }
      )

      if (!riskCheck.eligible) {
        return { granted: false, finalAmountUsdCents: 0 }
      }

      // 2. Typed resume token + HMAC-signed callback URL
      const approvalToken = yield* run.createToken("finance-approval", {
        schema: ApprovalDecisionSchema,
        expiresIn: Duration.days(7)
      })

      yield* run.step("notify-finance-channel", () =>
        Effect.logInfo(`Approval webhook ready: ${approvalToken.signedResumeUrl}`)
      )

      // Suspends worker with 0 idle threads until token is completed or expires
      const decision = yield* run.waitForToken(approvalToken)
      if (!decision.approved) {
        return { granted: false, finalAmountUsdCents: 0 }
      }

      // 3. Durable zero-worker sleep before settlement window
      yield* run.sleep("cooling-off-period", Duration.hours(24))

      // 4. Optional inbox signal check
      const cancellation = yield* run.receiveOptional("cancellation", {
        schema: Schema.Struct({ reason: Schema.String })
      })
      if (cancellation !== undefined) {
        return { granted: false, finalAmountUsdCents: 0 }
      }

      yield* run.step("credit-account-ledger", () =>
        Effect.logInfo(`Credited ${input.amountUsdCents} cents to ${input.accountId}`)
      )

      return { granted: true, finalAmountUsdCents: input.amountUsdCents }
    })
})
```

## Starting, Signalling & Completing Tokens

```ts
import { Effect } from "effect"
import { Workflow } from "@openagentsinc/coalesce/server"
import {
  ApprovalDecisionSchema,
  EnterpriseCreditGrantWorkflow
} from "../workflows/EnterpriseCreditGrantWorkflow.js"

export const startAndApproveGrant = (accountId: string) =>
  Effect.gen(function* () {
    const workflows = yield* Workflow
    const handle = yield* workflows.start(EnterpriseCreditGrantWorkflow, {
      accountId,
      amountUsdCents: 10_000 // $100.00 USD
    })

    // Deliver external message to workflow_inbox
    yield* workflows.sendInbox(handle.runId, "audit-notes", {
      note: "Requested during Q4 onboarding"
    })

    return handle.runId
  })

export const completeFinanceWebhook = (rawToken: string, reviewerId: string) =>
  Effect.gen(function* () {
    const workflows = yield* Workflow
    yield* workflows.completeToken(rawToken, ApprovalDecisionSchema, {
      approved: true,
      reviewerId
    })
  })
```

In tests, pair `WorkflowTestLayer` with `app.travel("24 hours")` (`SimClock`) to verify week-long `run.sleep` and token-expiry paths in `< 10 ms`. See [3-Tier Psionic AI](./psionic-ai.md) for human-in-the-loop agent tool approvals built on `workflow_tokens`.
