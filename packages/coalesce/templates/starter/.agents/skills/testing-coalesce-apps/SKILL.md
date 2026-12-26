---
name: testing-coalesce-apps
description: Test Coalesce HTTP routes, models, queues, durable workflows, 3-tier AI agents, native bridge slots, and OTel PII scrubbing with @openagentsinc/coalesce/testing and @anomaly/tear.
---

# Testing Coalesce Apps

Read the offline testing and telemetry guides before writing tests:

```sh
node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs testing-coalesce
node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs --effuse testing
node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs --effuse tracing
```

## Subsystem Test Layers (`@openagentsinc/coalesce/testing`)

Never hit live external networks, sleep on wall-clock timers, or mutate shared databases in unit/integration suites. Compose deterministic Effect layers instead:

- **`DbTestLayer` (`RefreshDatabase`)**: Isolated transactional/in-memory schema per test + `Factory` fixtures.
- **`QueueTestLayer`**: Captures dispatched jobs, chains, and batches (`assertDispatched`, `assertBatchedJob`, `assertNothingDispatched`).
- **`WorkflowTestLayer` + `SimClock`**: Drives 5-table durable workflow replay, token resumption, and instant time travel (`yield* app.travel("3 days")`).
- **`MailTestLayer` & `HttpClientTestLayer`**: Captures outbound mailables and stubs upstream HTTP responses without sockets.
- **`AiTestLayer`**: Deterministic scripted `PsionicService` completions, tool calls, `finishReason: "length"` truncation simulations, and embeddings.
- **`CoalesceTearTestLayer`**: Stateful `@anomaly/tear` simulator for `CoalesceHostPort` capability grants, `CoalesceBinaryPort` (`CSHM` generation fences + LRU eviction), and `CoalesceSurfacePort` GPU surface leases.

## Property-Based & Deterministic Simulation Testing (`@anomaly/tear`)

- Use `@anomaly/tear` property tests (`*.pbt.test.ts`) for parsers, validators, rate-limit normalizers, and inflector invariants.
- Use stateful `@anomaly/tear` model tests (`*.tear.ts`) for concurrent queue workers, workflow step replay, and binary slot rings — replay any failure deterministically from its `tpbt1_` token.
- Include PII canary assertions verifying that secrets, SQL bind parameters, cookies, prompts, and upstream 422 bodies never appear outside the 34-field `EXPORTED_FIELDS` telemetry allowlist.
