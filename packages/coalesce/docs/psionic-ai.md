# 3-Tier Psionic AI & Agents

Coalesce treats **Psionic** as a first-class Effect `4.2.0` runtime capability across client, edge, paired workstation, and server environments via `PsionicService` (`@openagentsinc/coalesce`) and `makePsionicEffuseAiLayer` (`@openagentsinc/coalesce/ai`) layered directly over `@openagentsinc/effuse/ai`.

## Unified 3-Tier Execution Architecture

Every inference, embedding, speech, and safety request executes against one `PsionicExecutionTier` (`"LocalOnDevice" | "PairedHost" | "OpenAgentsCloud"`):

| Tier | Execution Locus | Workloads & Governance |
| --- | --- | --- |
| **`LocalOnDevice`** | Mobile Metal/Vulkan + SIMD/CoreML, or Desktop Metal 4/CUDA | `FeZealotQ8` `96M` + `ZCT1` cartridges (`Zealot-Redact`, `Zealot-Gate`, `Zealot-Select`, `Zealot-Watchdog`, `dictation-clean`), Parakeet-TDT / Whisper `.pq8` clean `mmap`, compact `PQ4A` edge decoders, and optional non-gate `AppleFmRecap`. Pre-checked by `admitMobileModelLoad` (`MHP_MIN_JETSAM_FLOOR_BYTES = 402_653_184`, `MHP_DEFAULT_RESERVE_BYTES = 268_435_456`); escalates cleanly on `refused_headroom` or `refused_thermal`. |
| **`PairedHost`** (`Mode 1`) | User's Mac Studio, Linux workstation, or private Pylon (`PsionicDaemonServer`) | Resident `psionic-qwen4-serve` / `psionic-inkling-serve` over LAN, Tailscale, or `OA3E` v3 PQ tunnel. **Zero chat payloads traverse cloud servers.** |
| **`OpenAgentsCloud`** (`Mode 2`) | Strictly `https://openagents.com/api/v1` (`OPENAGENTS_CLOUD_API_V1_BASE`) | Confidential TEE `psionic-qwen4-conf`, `psionic-inkling-serve`, and **100% of Google/Gemini cloud calls** (`google/gemini-4-neon`, `google/gemini-4-carbon`, `google/gemini-4-hydrogen`, `google/gemini-3.8-flash`). Any non-OpenAgents cloud URL or direct vendor key fails closed before outbound I/O. |

On-device `Zealot-Gate` enforces Layer-1 deterministic block dominance and strided `2,048`-token max-risk pooling (`PMB_SINGLE_PASS_MAX_TOKENS = 4_096`, `PMB_STRIDE_WINDOW_TOKENS = 2_048`, `PMB_STRIDE_STEP_TOKENS = 1_792`) so oversized tool inputs are never prefix-truncated.

## Plugging `PsionicService` into `EffuseAiProvider` (`makePsionicEffuseAiLayer`)

`makePsionicEffuseAiLayer` wires Coalesce's 3-tier `PsionicService` (including Tier-A `FeZealotQ8` secret redaction before outbound hops) directly into `@openagentsinc/effuse/ai`'s `EffuseAiProvider`:

```ts
import { OPENAGENTS_CLOUD_API_V1_BASE, makePsionicServiceLayer } from "@openagentsinc/coalesce"
import {
  Agent,
  classifyOrCompleteWithZealot,
  embedWithPsionic,
  makePsionicEffuseAiLayer,
  runAgentLoop,
  Tool
} from "@openagentsinc/coalesce/ai"
import { Policy } from "@openagentsinc/coalesce/server"
import { Effect, Layer, Schema } from "effect"

export interface SupportActor {
  readonly id: string
  readonly canRefund: boolean
}

export const RefundPolicy = Policy.define<SupportActor, { readonly invoiceId: string }>(
  "CreditRefund",
  {
    update: (actor) => Effect.succeed(actor.canRefund)
  }
)

export const IssueCreditRefundTool = Tool.make({
  name: "issue_credit_refund",
  description: "Refunds a disputed invoice back to USD account credits.",
  input: Schema.Struct({
    invoiceId: Schema.String,
    reason: Schema.String
  }),
  needsApproval: true,
  authorize: (input, ctx) =>
    Policy.authorize(ctx.actor as SupportActor, RefundPolicy, "update", {
      invoiceId: input.invoiceId
    }),
  execute: (input) =>
    Effect.succeed({
      refundedInvoiceId: input.invoiceId,
      creditedFormatted: "$10.00"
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
  timeoutMs: 180_000
})

const psionicLayer = makePsionicServiceLayer()
const aiLayer = makePsionicEffuseAiLayer({
  cloudBaseUrl: OPENAGENTS_CLOUD_API_V1_BASE,
  getCloudBearerToken: () => process.env["OPENAGENTS_API_KEY"] ?? null
}).pipe(Layer.provide(psionicLayer))

export const triageAndRunTurn = (actor: SupportActor, prompt: string) =>
  Effect.gen(function* () {
    const route = yield* classifyOrCompleteWithZealot(
      prompt,
      ["billing", "infrastructure"],
      { scrubSecretsFirst: true }
    )
    const embeddings = yield* embedWithPsionic([prompt])
    const result = yield* runAgentLoop(BillingSupportAgent, { actor, prompt })
    return { route, dimensions: embeddings.vectors[0]?.length ?? 0, result }
  }).pipe(Effect.provide(Layer.mergeAll(psionicLayer, aiLayer)))
```

## Cross-Tier `FinishReason::Length` Safety & Workflow Tool Approvals

Because `makePsionicEffuseAiLayer` implements `EffuseAiProvider`, all 3 Psionic tiers (`LocalOnDevice`, `PairedHost`, and `OpenAgentsCloud`) inherit Effuse's mandatory agent safety guarantees:

1. **`FinishReason::Length` Truncated Tool-Call Drop:** Whenever any step finishes with `"length"`, `"max_tokens"`, `"MAX_TOKENS"`, or `"model_context_window_exceeded"`, `runAgentLoop` and `streamAgentLoop` drop **all** tool calls from that step, emit `ToolInputError("truncated_by_length")`, execute `0` tools, and omit dropped calls from conversation history.
2. **`Approval != Authorization` on Resume:** Tools with `needsApproval: true` suspend cleanly via durable [5-Table Workflows](../../effuse/docs/workflows.md) and **re-run `tool.authorize`** against live actor permissions before executing on resume.

See [Effuse AI Agents, Tools & Vector Search](../../effuse/docs/ai.md) and [Query Builder](../../effuse/docs/queries.md) for `whereVectorSimilarTo` and `AiTestLayer` details.
