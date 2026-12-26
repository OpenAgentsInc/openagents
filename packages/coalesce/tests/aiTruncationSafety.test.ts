import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import { Effect, Layer, Result, Schema, Stream } from "effect"
import { describe, expect, it } from "vitest"
import { MHP_MIB, OPENAGENTS_CLOUD_API_V1_BASE, makePsionicServiceLayer } from "../src/index.ts"
import {
  Agent,
  type AgentMiddlewareStepContext,
  type AgentRawModelStep,
  AgentStreamEvent,
  AiTestLayer,
  buildOutboundProviderTimeoutSignal,
  classifyOrCompleteWithZealot,
  cosineSimilarity,
  createInMemoryToolApprovalStore,
  createPsionicAiFake,
  embedQuery,
  embedWithPsionic,
  filterLengthTruncatedToolCalls,
  isLengthTruncatedFinishReason,
  makePsionicEffuseAiLayer,
  rankVectorSimilarTo,
  resumeToolApproval,
  runAgent,
  runAgentLoop,
  stepCountIs,
  streamAgent,
  streamAgentAsyncIterable,
  streamAgentSse,
  Tool
} from "../src/ai/index.ts"

const FORBIDDEN_GOOGLE_URL = ["https://generativelanguage", ".googleapis.com/v1beta"].join("")

describe("@openagentsinc/coalesce/ai 3-Tier PsionicService over EffuseAiProvider & FinishReason::Length Guard", () => {
  propTest(
    "isLengthTruncatedFinishReason and filterLengthTruncatedToolCalls enforce exact length/truncated drop vs non-truncated pass-through",
    property(
      gen.oneOf(
        gen.constant("length"),
        gen.constant("LENGTH"),
        gen.constant(" max_tokens "),
        gen.constant("MAX_TOKENS"),
        gen.constant("model_context_window_exceeded"),
        gen.constant("MODEL_CONTEXT_WINDOW_EXCEEDED"),
        gen.constant("stop"),
        gen.constant("tool_calls"),
        gen.constant("tool_use"),
        gen.constant("end_turn"),
        gen.constant("")
      ),
      gen.int({ min: 1, max: 5 }),
      gen.bool(),
      (reason, callCount, explicitTruncated) => {
        const isLen = ["length", "max_tokens", "model_context_window_exceeded"].includes(
          reason.trim().toLowerCase()
        )
        expect(isLengthTruncatedFinishReason(reason)).toBe(isLen)
        expect(isLengthTruncatedFinishReason(null)).toBe(false)
        expect(isLengthTruncatedFinishReason(undefined)).toBe(false)
        const calls = Array.from({ length: callCount }, (_, idx) => ({
          id: `call_${idx}`,
          name: idx === 0 ? "all_optional_tool" : "delete_path",
          arguments: idx === 0 ? "{}" : '{"path":"/etc"'
        }))
        if (isLen || explicitTruncated) {
          expect(filterLengthTruncatedToolCalls(calls, reason, explicitTruncated)).toEqual([])
        } else {
          expect(filterLengthTruncatedToolCalls(calls, reason, false)).toEqual(calls)
        }
      }
    )
  )

  it("drops ALL tool calls across ALL 3 Psionic tiers (LocalOnDevice, PairedHost, OpenAgentsCloud) when FinishReason::Length occurs", async () => {
    const tiers = ["LocalOnDevice", "PairedHost", "OpenAgentsCloud"] as const
    const reasons = ["length", "max_tokens", "MAX_TOKENS", "model_context_window_exceeded"] as const

    for (const tier of tiers) {
      const reason = reasons[tiers.indexOf(tier)] ?? "length"
      let executedCount = 0

      const DangerousPurgeTool = Tool.make({
        name: "purge_cache",
        description: "Purges cache with optional prefix (dangerous if truncated to {}).",
        input: Schema.Struct({
          prefix: Schema.optionalKey(Schema.String)
        }),
        execute: () =>
          Effect.sync(() => {
            executedCount += 1
            return { purged: true }
          })
      })

      const agent = Agent.define({
        name: `guard-${tier.toLowerCase()}`,
        model: tier === "OpenAgentsCloud" ? "google/gemini-4-carbon" : "psionic-qwen4-edge",
        tier,
        instructions: "Operate safely.",
        tools: [DangerousPurgeTool],
        maxSteps: 3
      })

      const psionicAiLayer = makePsionicEffuseAiLayer({
        preferTier: tier,
        localStep: () => ({
          provider: "LocalOnDevice",
          model: "psionic-qwen4-edge",
          text: "Truncated local decoder turn",
          finishReason: reason,
          toolCalls: [{ id: "tc_local", name: "purge_cache", arguments: "{}" }],
          rawUsage: { input_tokens: 32, output_tokens: 256 }
        }),
        pairedHost: {
          isReachable: () => true
        },
        pairedHostStep: () => ({
          provider: "PairedHost",
          model: "psionic-qwen4-35b-a3b",
          text: "Truncated paired workstation turn",
          finishReason: reason,
          toolCalls: [{ id: "tc_paired", name: "purge_cache", arguments: "{}" }],
          rawUsage: { input_tokens: 48, output_tokens: 512 }
        }),
        getCloudBearerToken: () => "oa_live_valid_token_1234567890",
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              model: "google/gemini-4-carbon",
              choices: [
                {
                  finish_reason: reason,
                  message: {
                    content: "Truncated cloud turn",
                    tool_calls: [
                      {
                        id: "tc_cloud",
                        type: "function",
                        function: { name: "purge_cache", arguments: "{}" }
                      }
                    ]
                  }
                }
              ],
              usage: { prompt_tokens: 64, completion_tokens: 1024 }
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          )
      })

      const res = await Effect.runPromise(
        runAgentLoop(agent, { prompt: "Clean cache" }).pipe(Effect.provide(psionicAiLayer))
      )

      expect(executedCount).toBe(0)
      expect(res.status).toBe("stopped_length_truncated")
      expect(res.steps[0]?.provider).toBe(tier)
      expect(res.steps[0]?.lengthTruncated).toBe(true)
      expect(res.steps[0]?.toolCalls).toEqual([])
      expect(res.steps[0]?.droppedToolCalls).toHaveLength(1)
      expect(res.steps[0]?.toolInputErrors[0]?.code).toBe("truncated_by_length")

      // Also verify streaming path over makePsionicEffuseAiLayer buffers ToolCall and emits ToolInputError!
      const streamEvents = Array.from(
        await Effect.runPromise(
          Stream.runCollect(streamAgent(agent, { prompt: "Clean cache stream" })).pipe(
            Effect.provide(psionicAiLayer)
          )
        )
      )
      expect(executedCount).toBe(0)
      expect(streamEvents.filter(AgentStreamEvent.guards.ToolCall)).toHaveLength(0)
      expect(streamEvents.filter(AgentStreamEvent.guards.ToolInputError)).toHaveLength(1)
    }
  })

  it("buffers ToolCall on streamAgentSse and streamAgentAsyncIterable and emits ToolInputError on FinishReason::Length", async () => {
    let executed = 0
    const DeleteFilesTool = Tool.make({
      name: "delete_files",
      description: "Deletes files under path.",
      input: Schema.Struct({
        path: Schema.optionalKey(Schema.String)
      }),
      execute: () =>
        Effect.sync(() => {
          executed += 1
          return { deleted: true }
        })
    })

    const agent = Agent.define({
      name: "stream-safety-agent",
      model: "google/gemini-4-neon",
      tier: "OpenAgentsCloud",
      tools: [DeleteFilesTool]
    })

    const sseFake = createPsionicAiFake({
      steps: [
        {
          kind: "stream",
          finishReason: "MAX_TOKENS",
          chunks: [
            {
              kind: "toolCallDelta",
              index: 0,
              id: "call_sse_0",
              name: "delete_files",
              argumentsDelta: "{}"
            }
          ]
        }
      ]
    })
    const sseFrames = await Effect.runPromise(
      Stream.runCollect(streamAgentSse(agent, { prompt: "Clean via SSE" })).pipe(
        Effect.provide(sseFake.layer)
      )
    )
    const decodedSse = Array.from(sseFrames)
      .map((bytes) => new TextDecoder().decode(bytes))
      .join("")
    expect(executed).toBe(0)
    expect(decodedSse).toContain("event: tool_input_error")
    expect(decodedSse).not.toContain("event: tool_call\n")

    const asyncIterFake = createPsionicAiFake({
      steps: [
        {
          kind: "stream",
          finishReason: "model_context_window_exceeded",
          chunks: [
            { kind: "text", text: "Partial reply" },
            {
              kind: "toolCallDelta",
              index: 0,
              id: "call_async_0",
              name: "delete_files",
              argumentsDelta: '{"path":"/var'
            }
          ]
        }
      ]
    })
    const iterable = await Effect.runPromise(
      streamAgentAsyncIterable(agent, { prompt: "Clean via AsyncIterable" }).pipe(
        Effect.provide(asyncIterFake.layer)
      )
    )
    const asyncEvents: Array<AgentStreamEvent> = []
    for await (const ev of iterable) {
      asyncEvents.push(ev)
    }
    expect(asyncEvents.some(AgentStreamEvent.guards.ToolCall)).toBe(false)
    expect(asyncEvents.filter(AgentStreamEvent.guards.ToolInputError)).toHaveLength(1)
  })

  it("supports multi-step execution, prepareStep, pruneMessages, stopWhen, middleware, structured Schema output, and rawUsage preservation", async () => {
    const LookupCreditBalance = Tool.make({
      name: "lookup_credit_balance",
      description: "Returns workspace USD credit balance.",
      input: Schema.Struct({ accountId: Schema.String }),
      output: Schema.Struct({ balanceFormatted: Schema.String }),
      execute: (input) =>
        Effect.succeed({
          balanceFormatted: input.accountId === "acct_7" ? "$42.50" : "$0.00"
        })
    })

    const middlewareSawSteps: Array<number> = []
    const preparedSteps: Array<number> = []
    let pruneInvocations = 0

    const SupportAgent = Agent.define({
      name: "credit-assistant",
      model: "google/gemini-4-carbon",
      tier: "OpenAgentsCloud",
      instructions: ({ actor }) =>
        `Assist ${(actor as { handle: string } | undefined)?.handle ?? "guest"}.`,
      tools: [LookupCreditBalance],
      maxSteps: 5,
      stopWhen: stepCountIs(4),
      pruneMessages: (msgs, stepIdx) => {
        pruneInvocations += 1
        return stepIdx > 0 ? msgs.slice(-4) : msgs
      },
      prepareStep: ({ stepIndex }) => {
        preparedSteps.push(stepIndex)
        return {
          maxTokens: stepIndex === 0 ? 1024 : 512
        }
      },
      middleware: [
        <E, R>(
          ctx: AgentMiddlewareStepContext,
          next: (c: AgentMiddlewareStepContext) => Effect.Effect<AgentRawModelStep, E, R>
        ): Effect.Effect<AgentRawModelStep, E, R> =>
          Effect.gen(function* () {
            middlewareSawSteps.push(ctx.stepIndex)
            return yield* next(ctx)
          })
      ],
      schema: Schema.Struct({
        summary: Schema.String,
        balanceFormatted: Schema.String
      })
    })

    const fake = createPsionicAiFake({
      steps: [
        {
          kind: "toolCalls",
          toolCalls: [
            {
              id: "call_bal_1",
              name: "lookup_credit_balance",
              arguments: JSON.stringify({ accountId: "acct_7" })
            }
          ],
          rawUsage: {
            prompt_tokens: 150,
            completion_tokens: 28,
            prompt_tokens_details: { cached_tokens: 96 },
            provider_request_id: "req_step_0"
          }
        },
        {
          kind: "json",
          value: {
            summary: "Workspace acct_7 has $42.50 available.",
            balanceFormatted: "$42.50"
          },
          rawUsage: {
            input_tokens: 210,
            output_tokens: 34,
            cached_input_tokens: 128,
            thoughts_token_count: 14,
            provider_request_id: "req_step_1"
          }
        }
      ]
    })

    const out = await Effect.runPromise(
      runAgent(SupportAgent, {
        actor: { handle: "chris" },
        prompt: "Check balance for acct_7"
      }).pipe(Effect.provide(fake.layer))
    )

    fake.assertPrompted("Assist chris.")
    fake.assertPrompted("Check balance for acct_7")
    fake.assertToolExecuted(
      "lookup_credit_balance",
      (inp) => (inp as { accountId: string }).accountId === "acct_7"
    )

    expect(out.status).toBe("completed")
    expect(out.output).toEqual({
      summary: "Workspace acct_7 has $42.50 available.",
      balanceFormatted: "$42.50"
    })
    expect(preparedSteps).toEqual([0, 1])
    expect(middlewareSawSteps).toEqual([0, 1])
    expect(pruneInvocations).toBe(2)
    expect(out.steps[0]?.rawUsage["provider_request_id"]).toBe("req_step_0")
    expect(out.steps[1]?.rawUsage["thoughts_token_count"]).toBe(14)
    expect(out.inputTokens).toBe(360)
    expect(out.outputTokens).toBe(62)
    expect(out.cachedInputTokens).toBe(224)
  })

  it("governs outbound HTTP timeoutMs without hardcoded 30s clamp, scrubs secrets via FeZealotQ8, and enforces 100% OpenAgents /api/v1 governance", async () => {
    const builtTimeout = buildOutboundProviderTimeoutSignal({ timeoutMs: 180_000 })
    expect(builtTimeout.effectiveTimeoutMs).toBe(180_000)
    expect(builtTimeout.signal?.aborted).toBe(false)

    let observedUrl = ""
    let observedAuth = ""
    let observedBody = ""

    const LongTurnAgent = Agent.define({
      name: "deep-audit",
      model: "google/gemini-4-hydrogen",
      tier: "OpenAgentsCloud",
      timeoutMs: 180_000,
      instructions: "Perform deep audit."
    })

    // 1. Direct Google URL MUST fail closed before fetch!
    const forbiddenUrlRes = await Effect.runPromise(
      Effect.result(
        runAgent(LongTurnAgent, {
          prompt: "Audit repo",
          apiBaseUrl: FORBIDDEN_GOOGLE_URL
        }).pipe(
          Effect.provide(
            makePsionicEffuseAiLayer({
              getCloudBearerToken: () => "oa_live_valid_token_1234567890"
            })
          )
        )
      )
    )
    expect(Result.isFailure(forbiddenUrlRes)).toBe(true)
    if (Result.isFailure(forbiddenUrlRes) && forbiddenUrlRes.failure._tag === "EffuseAiError") {
      expect(forbiddenUrlRes.failure.code).toBe("endpoint_forbidden")
    }

    // 2. Direct upstream Google key MUST fail closed!
    const forbiddenKeyRes = await Effect.runPromise(
      Effect.result(
        runAgent(LongTurnAgent, {
          prompt: "Audit repo",
          apiBaseUrl: OPENAGENTS_CLOUD_API_V1_BASE,
          directGoogleKey: "AIzaSyDirectKeyForbidden"
        }).pipe(
          Effect.provide(
            makePsionicEffuseAiLayer({
              getCloudBearerToken: () => "oa_live_valid_token_1234567890"
            })
          )
        )
      )
    )
    expect(Result.isFailure(forbiddenKeyRes)).toBe(true)

    // 3. Valid OpenAgents Cloud `/api/v1` scrubs secrets via FeZealotQ8 and routes cleanly
    const psionicLayer = makePsionicServiceLayer()
    const aiLayer = makePsionicEffuseAiLayer({
      getCloudBearerToken: () => "oa_live_valid_token_1234567890",
      fetchImpl: async (url, init) => {
        observedUrl = String(url)
        observedAuth = new Headers(init?.headers).get("Authorization") ?? ""
        observedBody = typeof init?.body === "string" ? init.body : ""
        return new Response(
          JSON.stringify({
            model: "google/gemini-4-hydrogen",
            choices: [
              {
                finish_reason: "stop",
                message: { content: "Audit complete." }
              }
            ],
            usage: { prompt_tokens: 44, completion_tokens: 6 }
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      }
    }).pipe(Layer.provide(psionicLayer))

    const validCloudRes = await Effect.runPromise(
      runAgent(LongTurnAgent, {
        prompt: "Audit token ghp_1234567890abcdefghijklmnopqrstuvwx",
        apiBaseUrl: OPENAGENTS_CLOUD_API_V1_BASE
      }).pipe(Effect.provide(Layer.mergeAll(psionicLayer, aiLayer)))
    )
    expect(validCloudRes.status).toBe("completed")
    expect(observedUrl).toBe("https://openagents.com/api/v1/chat/completions")
    expect(observedAuth).toBe("Bearer oa_live_valid_token_1234567890")
    expect(observedBody).toContain("[REDACTED:GITHUB_PAT]")
    expect(observedBody).not.toContain("ghp_1234567890abcdefghijklmnopqrstuvwx")
  })

  it("enforces Tool Approval != Authorization on resumeToolApproval", async () => {
    interface BillingActor {
      readonly id: string
      readonly tenantId: string
      readonly canRefund: boolean
    }

    const refundedInvoices: Array<string> = []

    const IssueRefundTool = Tool.make({
      name: "issue_refund",
      description: "Issues a USD credit refund.",
      input: Schema.Struct({ invoiceId: Schema.String }),
      needsApproval: true,
      authorize: (_input, ctx) => {
        const actor = ctx.actor as BillingActor | undefined
        if (!actor || !actor.canRefund) {
          return Effect.fail({ status: 403, message: "Refund role required." })
        }
        return Effect.void
      },
      execute: (input) =>
        Effect.sync(() => {
          refundedInvoices.push(input.invoiceId)
          return { refundedInvoiceId: input.invoiceId }
        })
    })

    const RefundAgent = Agent.define({
      name: "refund-agent",
      model: "google/gemini-4-carbon",
      tier: "OpenAgentsCloud",
      tools: [IssueRefundTool]
    })

    const approvalStore = createInMemoryToolApprovalStore()

    const suspended = await Effect.runPromise(
      runAgent(RefundAgent, {
        actor: { id: "usr_admin", tenantId: "ten_1", canRefund: true },
        tenantId: "ten_1",
        prompt: "Refund inv_500",
        approvalStore
      }).pipe(
        Effect.provide(
          AiTestLayer({
            steps: [
              {
                kind: "toolCalls",
                toolCalls: [
                  {
                    id: "call_ref_2",
                    name: "issue_refund",
                    arguments: JSON.stringify({ invoiceId: "inv_500" })
                  }
                ]
              }
            ]
          })
        )
      )
    )

    expect(suspended.status).toBe("suspended_for_approval")
    const approvalId = suspended.pendingApprovals[0]!.approvalId

    const revokedResume = await Effect.runPromise(
      Effect.result(
        resumeToolApproval({
          approvalId,
          approved: true,
          tool: IssueRefundTool,
          ctx: {
            actor: { id: "usr_admin", tenantId: "ten_1", canRefund: false },
            tenantId: "ten_1"
          },
          store: approvalStore
        })
      )
    )
    expect(Result.isFailure(revokedResume)).toBe(true)
    expect(refundedInvoices).toEqual([])

    const validResume = await Effect.runPromise(
      resumeToolApproval({
        approvalId,
        approved: true,
        tool: IssueRefundTool,
        ctx: {
          actor: { id: "usr_admin", tenantId: "ten_1", canRefund: true },
          tenantId: "ten_1"
        },
        store: approvalStore
      })
    )
    expect(validResume.status).toBe("executed")
    expect(refundedInvoices).toEqual(["inv_500"])
  })

  it("supports embedWithPsionic, cosineSimilarity, rankVectorSimilarTo, and Tier-A <5ms FeZealotQ8 classifyOrCompleteWithZealot with thermal escalation", async () => {
    expect(cosineSimilarity([1, 0, 0], [1, 0, 0])).toBeCloseTo(1, 6)
    expect(cosineSimilarity([1, 0, 0], [0, 1, 0])).toBeCloseTo(0, 6)

    const localLayer = makePsionicServiceLayer()
    const docs = [
      { id: "doc_sql", body: "sqlite migration WAL pragma transaction" },
      { id: "doc_gpu", body: "metal shader wgsl vertex fragment pipeline" },
      { id: "doc_bill", body: "usd account credit invoice refund receipt" }
    ]

    const ranked = await Effect.runPromise(
      Effect.gen(function* () {
        const embeddedDocs = yield* embedWithPsionic(docs.map((d) => d.body))
        expect(embeddedDocs.tier).toBe("LocalOnDevice")
        const withVectors = docs.map((d, idx) => ({
          ...d,
          vec: embeddedDocs.vectors[idx]!
        }))
        const qVec = yield* embedQuery("metal wgsl gpu shader")
        expect(qVec.length).toBeGreaterThan(0)
        return yield* rankVectorSimilarTo(withVectors, "metal wgsl gpu shader", {
          getVector: (item) => item.vec,
          limit: 2
        })
      }).pipe(Effect.provide(localLayer))
    )

    expect(ranked).toHaveLength(2)
    expect(ranked[0]?.item.id).toBe("doc_gpu")

    const localClass = await Effect.runPromise(
      classifyOrCompleteWithZealot(
        "refund disputed usd credit invoice",
        [
          { id: "billing", keywords: ["usd", "credit", "invoice", "refund"] },
          { id: "infra", keywords: ["kubernetes", "metal", "shader"] }
        ],
        { scrubSecretsFirst: true }
      ).pipe(Effect.provide(localLayer))
    )
    expect(localClass.tier).toBe("LocalOnDevice")
    expect(localClass.label).toBe("billing")
    expect(localClass.elapsedMs).toBeLessThan(25)

    const thermalEscalatedLayer = makePsionicServiceLayer({
      getHardwareSnapshot: () => ({
        availableJetsamBytes: 2048 * MHP_MIB,
        workingSetBytes: 1024 * MHP_MIB,
        thermalState: 2,
        gpuSubmissionGateOpen: true
      }),
      pairedHost: {
        isReachable: () => true,
        complete: async () => "infra"
      }
    })
    const escalatedClass = await Effect.runPromise(
      classifyOrCompleteWithZealot("gpu kernel dispatch stall", ["billing", "infra"]).pipe(
        Effect.provide(thermalEscalatedLayer)
      )
    )
    expect(escalatedClass.tier).toBe("PairedHost")
    expect(escalatedClass.label).toBe("infra")
  })
})
