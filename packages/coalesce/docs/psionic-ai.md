# 3-Tier Psionic AI & Agents

Coalesce treats **Psionic** as a first-class Effect v4 runtime capability across client, edge, workstation, and server environments via `PsionicService` (`@openagentsinc/coalesce`) and the high-level agent loop SDK (`@openagentsinc/coalesce/ai`).

## Unified 3-Tier Execution Architecture

Every inference, embedding, speech, and safety request executes against one `PsionicExecutionTier` (`"LocalOnDevice" | "PairedHost" | "OpenAgentsCloud"`):

| Tier | Execution Locus | Workloads & Governance |
| --- | --- | --- |
| **`LocalOnDevice`** | Mobile Metal/Vulkan + SIMD/CoreML, or Desktop Metal 4/CUDA | `FeZealotQ8` `96M` + `ZCT1` cartridges (`Zealot-Redact`, `Zealot-Gate`, `Zealot-Select`, `Zealot-Watchdog`, `dictation-clean`), Parakeet-TDT / Whisper `.pq8` clean `mmap`, compact `PQ4A` edge decoders, and optional non-gate `AppleFmRecap`. Pre-checked by `mhp_admit_model_load` (`MHP_MIN_JETSAM_FLOOR_BYTES = 402_653_184`, `MHP_DEFAULT_RESERVE_BYTES = 268_435_456`); escalates cleanly on `refused_headroom` or `refused_thermal`. |
| **`PairedHost`** (`Mode 1`) | User's Mac Studio, Linux workstation, or private Pylon (`PsionicDaemonServer`) | Resident `psionic-qwen4-serve` / `psionic-inkling-serve` over LAN, Tailscale, or `OA3E` v3 PQ tunnel. **Zero chat payloads traverse cloud servers.** |
| **`OpenAgentsCloud`** (`Mode 2`) | Strictly `https://openagents.com/api/v1` (`OPENAGENTS_CLOUD_API_V1_BASE`) | Confidential TEE `psionic-qwen4-conf`, `psionic-inkling-serve`, and **100% of Google/Gemini cloud calls** (`google/gemini-4-neon`, `google/gemini-4-carbon`, `google/gemini-4-hydrogen`, `google/gemini-3.8-flash`). Any non-OpenAgents cloud URL fails immediately with `PsionicServiceError("cloud_url_forbidden")`; missing auth fails with `"cloud_auth_missing"`. |

On-device `Zealot-Gate` enforces Layer-1 deterministic block dominance and strided `2,048`-token max-risk pooling (`PMB_SINGLE_PASS_MAX_TOKENS = 4_096`, `PMB_STRIDE_WINDOW_TOKENS = 2_048`, `PMB_STRIDE_STEP_TOKENS = 1_792`) so oversized tool inputs are never silently prefix-truncated.

## Defining Tools & Structured Agents (`@openagentsinc/coalesce/ai`)

```ts
import { Effect, Schema } from "effect"
import { OPENAGENTS_CLOUD_API_V1_BASE } from "@openagentsinc/coalesce"
import { Agent, runAgentLoop, Tool } from "@openagentsinc/coalesce/ai"
import { Policy } from "@openagentsinc/coalesce/server"
import { CreditInvoice } from "../models/CreditInvoice.js"
import { CreditInvoicePolicy, type AuthenticatedActor } from "../policies/CreditInvoicePolicy.js"

export const IssueCreditRefundTool = Tool.make({
  name: "issue_credit_refund",
  description: "Refunds a draft or disputed invoice back to USD account credits.",
  input: Schema.Struct({
    invoiceId: Schema.String,
    reason: Schema.String.pipe(Schema.minLength(4), Schema.maxLength(240))
  }),
  needsApproval: true,
  // Runs BOTH before creating the approval token AND again upon workflow resume!
  authorize: (ctx, input) =>
    Effect.gen(function* () {
      const actor = ctx.actor as AuthenticatedActor
      const invoice = yield* CreditInvoice.query().where("id", input.invoiceId).firstOrFail()
      yield* Policy.authorize(actor, CreditInvoicePolicy, "update", invoice)
    }),
  execute: (_ctx, input) =>
    Effect.gen(function* () {
      const updated = yield* CreditInvoice.update(input.invoiceId, { status: "void" })
      return { refundedInvoiceId: updated.id, status: updated.status }
    })
})

export const BillingSupportAgent = Agent.define({
  name: "billing-support",
  model: "google/gemini-4-carbon",
  tier: "OpenAgentsCloud",
  apiBaseUrl: OPENAGENTS_CLOUD_API_V1_BASE,
  instructions: "Assist workspace owners with USD credit invoices concisely.",
  tools: [IssueCreditRefundTool],
  maxSteps: 8,
  // Governs full provider HTTP turns directly—zero hardcoded 30s inner timeout clamp!
  timeoutMs: 180_000,
  schema: Schema.Struct({
    resolution: Schema.String,
    refundedInvoiceId: Schema.NullOr(Schema.String)
  })
})

export const runSupportTurn = (actor: AuthenticatedActor, prompt: string) =>
  runAgentLoop(BillingSupportAgent, {
    actor,
    prompt
  })
```

## P0 Safety Invariant: `FinishReason::Length` Truncated Tool-Call Drop

When an LLM hits its output token ceiling mid-generation (`finishReason === "length"`, `"max_tokens"`, or `"model_context_window_exceeded"`), providers can emit syntactically valid-looking partial JSON tool arguments (`{"path": "/etc"` instead of `{"path": "/etc/app/cache"}`) or half-streamed tool calls. Executing a truncated tool call can delete wrong paths, corrupt records, or charge wrong amounts.

`runAgentLoop` and `streamAgentLoop` enforce a mandatory **cross-provider P0 invariant**:
1. Whenever **any** step finishes with `finishReason === "length"` (or provider-equivalent `max_tokens` / `model_context_window_exceeded`), Coalesce **drops ALL tool calls from that step** across both non-streaming and streaming execution paths—even if individual tool JSON fragments happened to parse!
2. On streaming paths, any in-flight tool input stream is terminated immediately with a typed `ToolInputError("truncated_by_length")`.
3. Dropped tool calls are **excluded from subsequent conversation history** so later steps never encounter orphaned `tool_call_id` blocks without matching `tool_result` entries.

## Workflow-Backed Tool Approvals (`Approval ≠ Authorization`)

When `runAgentLoop` encounters a tool with `needsApproval: true` inside a durable [Workflow](./workflows.md):
1. Coalesce runs `tool.authorize(ctx, input)` first; unauthorized calls fail immediately without prompting.
2. Coalesce mints a typed `workflow_tokens` approval token (`ToolApproval`) and suspends the worker (`0` idle threads).
3. When a human confirms the approval card, Coalesce **re-loads the actor's live permissions and re-runs `tool.authorize(ctx, input)` before invoking `tool.execute`**—guaranteeing revoked roles cannot execute pre-approved mutations.

## Semantic Vector Search & `AiTestLayer`

Combine `PsionicService` embeddings with `Model.query().whereVectorSimilarTo(...)` (see [Query Builder](./queries.md)) for retrieval-augmented tools, and test deterministic multi-step loops—including simulated `finishReason: "length"` truncation—using `AiTestLayer` from `@openagentsinc/coalesce/testing`.
