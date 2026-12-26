---
name: queues-and-workflows
description: Dispatch background jobs, chains, batches, unique locks, isolated cron schedules, and 5-table durable replay workflows in Coalesce.
---

# Queues, Scheduler & 5-Table Durable Workflows

Consult the offline async guides before writing background jobs, cron tasks, or multi-step workflows:

```sh
node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs --effuse queues
node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs --effuse workflows
node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs --effuse scheduling
node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs --effuse broadcasting
```

## Background Queues (`queue.ts`)

- Drivers: `sync`, `database`, `redis`, and `sqs` (with isolated per-queue IAM credentials).
- Define jobs with typed `Effect.Schema` payloads via `Job.define({ name, schema, tries, backoff, uniqueFor, handle })`.
- `unique` / `uniqueFor` dispatches return `Option.Option<JobId>` (`Option.none()` when deduplicated while an identical lock is active, `Option.some(jobId)` when enqueued).
- Compose ordered pipelines with `Queue.chain([...])` and fan-out groups with `Queue.batch([...])`.
- Workers honor `SERVER_SHUTDOWN_TIMEOUT` (`20_000 ms` default) for graceful in-flight drain.

## Cron Scheduler (`schedule.ts`)

- Guard recurring tasks against overlapping executions with distributed overlap mutexes (`withoutOverlapping`) and single-node cluster execution (`isolated: true` / `coalesce schedule:run --isolated`).

## 5-Table Durable Workflows (`workflow.ts`)

- Backed by 5 canonical SQL tables: `workflow_runs`, `workflow_steps`, `workflow_waits`, `workflow_tokens`, and `workflow_inbox`.
- Wrap every side-effecting operation inside `yield* run.step("step-name", () => ...)`: completed steps memoize their serialized output in `workflow_steps` for deterministic replay after restarts or waits.
- `yield* run.sleep("3 days")` persists a wake timestamp in `workflow_waits` and suspends with **zero idle worker fibers/threads held**.
- External human approvals, webhooks, and callbacks use typed tokens (`const token = yield* run.createToken(ApprovalSchema, "manager-approval")`), HMAC-signed resume URLs, or `yield* run.receive("inbox-name")`.
- Test multi-day sleeps and approval resumes in milliseconds using `WorkflowTestLayer` + `SimClock` (`yield* app.travel("3 days")`).
