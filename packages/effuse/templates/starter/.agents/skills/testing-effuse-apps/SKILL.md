---
name: testing-effuse-apps
description: Test Effuse HTTP routes, models, queues, durable workflows, AI agents, and OTel PII scrubbing with @openagentsinc/effuse/testing and @anomaly/tear.
---

# Testing Effuse Apps

Read the offline testing and telemetry guides before writing tests:

```sh
node .agents/skills/writing-effuse-apps/scripts/docs-path.mjs testing
node .agents/skills/writing-effuse-apps/scripts/docs-path.mjs tracing
```

## Subsystem Test Layers (`@openagentsinc/effuse/testing`)

Never hit live external networks, sleep on wall-clock timers, or mutate shared databases in unit/integration suites. Compose deterministic Effect layers instead:

- **`DbTestLayer` (`RefreshDatabase`)**: Isolated transactional/in-memory schema per test + `Factory` fixtures.
- **`QueueTestLayer` (`QueueTest`)**: Captures dispatched jobs, chains, and batches (`assertDispatched`, `assertBatchedJob`, `assertNothingDispatched`).
- **`WorkflowTestLayer` + `VirtualClock` (`VirtualClockLayer`)**: Drives 5-table durable workflow replay, token resumption, and instant time travel (`yield* VirtualClock.travel("3 days")`).
- **`MailTestLayer`, `NotificationTestLayer`, `StorageTestLayer`, `CacheTestLayer`, `EventTestLayer`, `BroadcastTestLayer`**: In-memory subsystem fakes with assertion helpers.
- **`HttpClientTestLayer`**: Stubs outbound HTTP responses without sockets.
- **`AiTestLayer`**: Deterministic scripted `EffuseAiProvider` completions, tool calls, `finishReason: "length"` truncation simulations, and embeddings.

## Property-Based & Deterministic Simulation Testing (`@anomaly/tear`)

- Use `@anomaly/tear` property tests (`*.pbt.test.ts`) for parsers, validators, rate-limit normalizers, and inflector invariants.
- Use stateful `@anomaly/tear` model tests (`*.tear.ts`) for concurrent queue workers and workflow step replay — replay any failure deterministically from its `tpbt1_` token.
- Include PII canary assertions verifying that secrets, SQL bind parameters, cookies, prompts, and upstream 422 bodies never appear outside the 34-field `EXPORTED_FIELDS` telemetry allowlist.
