# AI Agents, Tools & Vector Search

`@openagentsinc/effuse/ai` provides a provider-agnostic, pure-Effect v4 SDK for structured AI agents (`Agent.define`), schema-validated tools (`Tool.make`), streaming and non-streaming multi-step loops (`runAgentLoop`, `streamAgentLoop`), workflow-backed human approvals (`ToolApproval`), and vector similarity search (`Vector`).

## Provider-Agnostic `EffuseAiProvider` Architecture

All model invocations, token streams, embeddings, and text classifications route through the `EffuseAiProvider` `Context.Service` tag:
- In production OpenAgents deployments, configure the OpenAI-compatible gateway layer pointing strictly at `https://openagents.com/api/v1` (`OPENAGENTS_API_BASE`).
- Self-hosted or local deployments can provide any custom `EffuseAiProvider` `Layer` without modifying agent or tool definitions.
- Unit and property tests provide `AiTestLayer` (`@openagentsinc/effuse/testing` or `@openagentsinc/effuse/ai`) for `0 ms` deterministic scripted steps.

## Defining Tools & Structured Agents (`@openagentsinc/effuse/ai`)

```ts
import { Effect, Schema } from "effect"
import { Agent, runAgentLoop, Tool } from "@openagentsinc/effuse/ai"
import { Policy } from "@openagentsinc/effuse/server"
import { CreditInvoice } from "../models/CreditInvoice.js"
import { CreditInvoicePolicy, type AuthenticatedActor } from "../policies/CreditInvoicePolicy.js"

export const IssueCreditRefundInput = Schema.Struct({
  invoiceId: Schema.String,
  reason: Schema.String.pipe(Schema.check(Schema.isMinLength(4), Schema.isMaxLength(240)))
})
export type IssueCreditRefundInput = Schema.Schema.Type<typeof IssueCreditRefundInput>

export const IssueCreditRefundTool = Tool.make({
  name: "issue_credit_refund",
  description: "Refunds a draft invoice back to USD account credits.",
  input: IssueCreditRefundInput,
  needsApproval: true,
  // Runs BOTH before creating the approval token AND again upon workflow resume!
  authorize: (input, ctx) =>
    Effect.gen(function* () {
      const actor = ctx.actor as AuthenticatedActor
      const invoice = yield* CreditInvoice.findOrFail(input.invoiceId)
      yield* Policy.authorize(actor, CreditInvoicePolicy, "update", invoice)
    }),
  execute: (input) =>
    Effect.gen(function* () {
      const updated = yield* CreditInvoice.update(input.invoiceId, { status: "void" })
      return { refundedInvoiceId: updated.id, status: updated.status }
    })
})

export const SupportAgent = Agent.define({
  name: "support-agent",
  model: "google/gemini-3.8-flash",
  apiBaseUrl: "https://openagents.com/api/v1",
  instructions: "Assist workspace owners with USD credit invoices concisely.",
  tools: [IssueCreditRefundTool],
  maxSteps: 8,
  // Governs full provider HTTP turns directly—zero hidden 30s inner timeout clamp!
  timeoutMs: 180_000,
  schema: Schema.Struct({
    resolution: Schema.String,
    refundedInvoiceId: Schema.NullOr(Schema.String)
  })
})

export const runSupportTurn = (actor: AuthenticatedActor, prompt: string) =>
  runAgentLoop(SupportAgent, {
    actor,
    prompt
  })
```

## P0 Safety Invariant: `FinishReason::Length` Truncated Tool-Call Drop

When a model hits its output token ceiling mid-generation (`finishReason === "length"`, `"max_tokens"`, or `"model_context_window_exceeded"`), providers can emit syntactically valid-looking partial JSON tool arguments (`{"path": "/var"` instead of `{"path": "/var/tmp/session"}`) or cut-off streamed tool calls. Executing a truncated tool call can corrupt records or mutate wrong resources.

`runAgentLoop` and `streamAgentLoop` enforce a mandatory **cross-provider P0 invariant**:
1. Whenever **any** step finishes with `finishReason === "length"` (or `max_tokens` / `model_context_window_exceeded`), Effuse **drops ALL tool calls from that step** across both non-streaming and streaming execution paths—even if individual JSON fragments happened to parse.
2. On streaming paths, tool-call emission is buffered until step finish; cut-off tool calls emit a typed `ToolInputError` (`code: "truncated_by_length"`) and execute **`0` tools**.
3. Dropped tool calls are **excluded from subsequent conversation history** so later steps never encounter orphaned `tool_call_id` blocks without matching `tool_result` entries.

## Workflow-Backed Tool Approvals (`Approval != Authorization`)

When `runAgentLoop` encounters a tool with `needsApproval: true` inside a durable [Workflow](./workflows.md):
1. Effuse runs `tool.authorize(input, ctx)` first; unauthorized calls fail immediately without prompting.
2. Effuse mints a typed `workflow_tokens` approval token (`ToolApproval`) and suspends the worker (`0` idle fibers).
3. When a human confirms the approval request, Effuse **re-loads the actor's live permissions and re-runs `tool.authorize(input, ctx)` before invoking `tool.execute`**—guaranteeing revoked roles cannot execute pre-approved mutations.

## Vector Utilities & `AiTestLayer`

Use `cosineSimilarity` from `@openagentsinc/effuse/ai` alongside `Model.query().whereVectorSimilarTo(...)` (see [Query Builder](./queries.md)) for retrieval-augmented tools, and test multi-step loops—including simulated `finishReason: "length"` truncation—using `AiTestLayer`.
