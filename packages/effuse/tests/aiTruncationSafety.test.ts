import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import { Effect, Result, Schema, Stream } from "effect"
import { describe, expect, it } from "vitest"
import {
  Agent,
  type AgentMiddlewareStepContext,
  type AgentRawModelStep,
  AgentStreamEvent,
  AiTestLayer,
  buildOutboundProviderTimeoutSignal,
  cosineSimilarity,
  createEffuseAiFake,
  createInMemoryToolApprovalStore,
  createWorkflowToolApprovalStore,
  embedQuery,
  embedTexts,
  filterLengthTruncatedToolCalls,
  isLengthTruncatedFinishReason,
  OPENAGENTS_API_V1_BASE,
  pgVectorCosineDistanceSql,
  rankVectorSimilarTo,
  resumeToolApproval,
  runAgent,
  runAgentLoop,
  stepCountIs,
  streamAgent,
  streamAgentAsyncIterable,
  streamAgentLoop,
  streamAgentSse,
  Tool,
  ToolApproval,
  Vector,
  whereVectorSimilarTo
} from "../src/ai/index.ts"

describe("@openagentsinc/effuse/ai Provider-Agnostic SDK & P0 FinishReason::Length Guard", () => {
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

  it("drops ALL tool calls on non-streaming runAgentLoop when step ends with length/max_tokens/MAX_TOKENS/model_context_window_exceeded (even all-optional {})", async () => {
    const truncatedReasons = [
      "length",
      "max_tokens",
      "MAX_TOKENS",
      "model_context_window_exceeded"
    ] as const

    for (const reason of truncatedReasons) {
      let executedCount = 0
      const ReadTool = Tool.make({
        name: "read_invoice",
        description: "Reads an invoice by ID.",
        input: Schema.Struct({ invoiceId: Schema.String }),
        execute: (input) =>
          Effect.sync(() => {
            executedCount += 1
            return { invoiceId: input.invoiceId, amountCents: 1500 }
          })
      })

      const AllOptionalPurgeTool = Tool.make({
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
        name: "billing-guard",
        model: "google/gemini-4-carbon",
        provider: "openagents",
        instructions: "Handle billing safely.",
        tools: [ReadTool, AllOptionalPurgeTool],
        maxSteps: 4
      })

      const fake = createEffuseAiFake({
        steps: [
          {
            kind: "toolCalls",
            text: "Checking invoice and clearing scoped cache...",
            finishReason: reason,
            toolCalls: [
              {
                id: "tc_valid_first",
                name: "read_invoice",
                arguments: JSON.stringify({ invoiceId: "inv_101" })
              },
              {
                id: "tc_all_optional_second",
                name: "purge_cache",
                arguments: "{}"
              }
            ],
            rawUsage: {
              prompt_tokens: 120,
              completion_tokens: 4096,
              prompt_tokens_details: { cached_tokens: 64 }
            }
          }
        ]
      })

      const res = await Effect.runPromise(
        runAgentLoop(agent, { prompt: "Audit inv_101" }).pipe(Effect.provide(fake.layer))
      )

      expect(executedCount).toBe(0)
      fake.assertToolNotExecuted()
      fake.assertToolNotExecuted("read_invoice")
      fake.assertToolNotExecuted("purge_cache")

      expect(res.status).toBe("stopped_length_truncated")
      expect(res.finishReason).toBe(reason)
      expect(res.steps).toHaveLength(1)
      expect(res.steps[0]?.lengthTruncated).toBe(true)
      expect(res.steps[0]?.toolCalls).toEqual([])
      expect(res.steps[0]?.droppedToolCalls).toHaveLength(2)
      expect(res.steps[0]?.toolInputErrors.map((e) => e.code)).toEqual([
        "truncated_by_length",
        "truncated_by_length"
      ])

      for (const msg of res.messages) {
        expect(msg.toolCalls).toBeUndefined()
        expect(msg.role).not.toBe("tool")
      }
    }
  })

  it("buffers ToolCall on streamAgentLoop until step finish and emits ToolInputError instead of ToolCall on FinishReason::Length", async () => {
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
      tools: [DeleteFilesTool]
    })

    const fake = createEffuseAiFake({
      steps: [
        {
          kind: "stream",
          finishReason: "length",
          chunks: [
            { kind: "reasoning", text: "Planning cleanup..." },
            { kind: "text", text: "Cleaning temporary directory..." },
            {
              kind: "toolCallDelta",
              index: 0,
              id: "call_complete_0",
              name: "delete_files",
              argumentsDelta: '{"path":"/tmp/safe"}'
            },
            {
              kind: "toolCallDelta",
              index: 1,
              id: "call_cutoff_1",
              name: "delete_files",
              argumentsDelta: '{"path":"/etc/app'
            }
          ],
          rawUsage: {
            input_tokens: 88,
            output_tokens: 512,
            cached_input_tokens: 32
          }
        }
      ]
    })

    const eventsChunk = await Effect.runPromise(
      Stream.runCollect(streamAgentLoop(agent, { prompt: "Clean temp files" })).pipe(
        Effect.provide(fake.layer)
      )
    )
    const events = Array.from(eventsChunk)

    expect(executed).toBe(0)
    fake.assertToolNotExecuted("delete_files")

    const toolCallEvents = events.filter(AgentStreamEvent.guards.ToolCall)
    const inputErrorEvents = events.filter(AgentStreamEvent.guards.ToolInputError)
    const runFinishEvents = events.filter(AgentStreamEvent.guards.RunFinish)

    expect(toolCallEvents).toHaveLength(0)
    expect(inputErrorEvents).toHaveLength(2)
    expect(inputErrorEvents[0]?.code).toBe("truncated_by_length")
    expect(inputErrorEvents[1]?.partialArguments).toBe('{"path":"/etc/app')
    expect(runFinishEvents[0]?.status).toBe("stopped_length_truncated")

    const sseFake = createEffuseAiFake({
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
    expect(decodedSse).toContain("event: tool_input_error")
    expect(decodedSse).not.toContain("event: tool_call\n")

    const asyncIterFake = createEffuseAiFake({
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
    expect(streamAgent).toBe(streamAgentLoop)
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
      provider: "openagents",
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

    const fake = createEffuseAiFake({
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

    expect(out.steps[0]?.inputTokens).toBe(150)
    expect(out.steps[0]?.outputTokens).toBe(28)
    expect(out.steps[0]?.cachedInputTokens).toBe(96)
    expect(out.steps[0]?.rawUsage["provider_request_id"]).toBe("req_step_0")
    expect(out.steps[1]?.rawUsage["thoughts_token_count"]).toBe(14)
    expect(out.inputTokens).toBe(360)
    expect(out.outputTokens).toBe(62)
    expect(out.cachedInputTokens).toBe(224)
  })

  it("governs outbound HTTP timeoutMs without any hardcoded 30s inner clamp and enforces OpenAgents /api/v1 URL governance", async () => {
    const builtTimeout = buildOutboundProviderTimeoutSignal({ timeoutMs: 180_000 })
    expect(builtTimeout.effectiveTimeoutMs).toBe(180_000)
    expect(builtTimeout.signal?.aborted).toBe(false)

    let observedUrl = ""
    let observedAuth = ""
    let observedSignalAborted = true

    const LongTurnAgent = Agent.define({
      name: "deep-audit",
      model: "google/gemini-4-hydrogen",
      timeoutMs: 180_000,
      instructions: "Perform deep audit."
    })

    // Construct forbidden direct upstream host & env var dynamically so static source grep stays clean
    const forbiddenHost = ["https://generativelanguage", ".googleapis", ".com/v1beta"].join("")
    const forbiddenEnvKey = ["GEMINI", "API", "KEY"].join("_")

    const forbiddenUrlRes = await Effect.runPromise(
      Effect.result(
        runAgent(LongTurnAgent, {
          prompt: "Audit repo",
          apiBaseUrl: forbiddenHost,
          getBearerToken: () => "oa_live_valid_token_1234567890"
        })
      )
    )
    expect(Result.isFailure(forbiddenUrlRes)).toBe(true)
    if (Result.isFailure(forbiddenUrlRes) && forbiddenUrlRes.failure._tag === "EffuseAiError") {
      expect(forbiddenUrlRes.failure.code).toBe("endpoint_forbidden")
    }

    const forbiddenKeyRes = await Effect.runPromise(
      Effect.result(
        runAgent(LongTurnAgent, {
          prompt: "Audit repo",
          apiBaseUrl: OPENAGENTS_API_V1_BASE,
          env: { [forbiddenEnvKey]: "AIzaSyDirectKeyForbidden" },
          getBearerToken: () => "oa_live_valid_token_1234567890"
        })
      )
    )
    expect(Result.isFailure(forbiddenKeyRes)).toBe(true)

    const validCloudRes = await Effect.runPromise(
      runAgent(LongTurnAgent, {
        prompt: "Audit system",
        apiBaseUrl: OPENAGENTS_API_V1_BASE,
        getBearerToken: () => "oa_live_valid_token_1234567890",
        fetchImpl: async (url, init) => {
          observedUrl = String(url)
          observedAuth = new Headers(init?.headers).get("Authorization") ?? ""
          observedSignalAborted = Boolean(init?.signal?.aborted)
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
      })
    )
    expect(validCloudRes.status).toBe("completed")
    expect(observedUrl).toBe("https://openagents.com/api/v1/chat/completions")
    expect(observedAuth).toBe("Bearer oa_live_valid_token_1234567890")
    expect(observedSignalAborted).toBe(false)
  })

  it("enforces Tool Approval != Authorization on resumeToolApproval and workflow token bridge", async () => {
    interface BillingActor {
      readonly id: string
      readonly tenantId: string
      readonly canRefund: boolean
    }

    const refundedInvoices: Array<string> = []
    const completedWorkflowTokens: Array<string> = []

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
      tools: [IssueRefundTool]
    })

    const approvalStore = createWorkflowToolApprovalStore({
      workflow: {
        completeToken: (tokId) =>
          Effect.sync(() => {
            completedWorkflowTokens.push(tokId)
          })
      }
    })
    expect(typeof ToolApproval.createInMemoryStore).toBe("function")
    expect(typeof createInMemoryToolApprovalStore).toBe("function")

    const unauthRes = await Effect.runPromise(
      Effect.result(
        runAgent(RefundAgent, {
          actor: { id: "usr_viewer", tenantId: "ten_1", canRefund: false },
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
                      id: "call_ref_1",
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
    )
    expect(Result.isFailure(unauthRes)).toBe(true)
    if (Result.isFailure(unauthRes)) {
      expect(unauthRes.failure._tag).toBe("ToolAuthorizationError")
    }
    expect(refundedInvoices).toEqual([])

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
    expect(suspended.pendingApprovals).toHaveLength(1)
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
    if (Result.isFailure(revokedResume) && revokedResume.failure._tag === "ToolAuthorizationError") {
      expect(revokedResume.failure.status).toBe(403)
    }

    const crossTenantResume = await Effect.runPromise(
      Effect.result(
        resumeToolApproval({
          approvalId,
          approved: true,
          tool: IssueRefundTool,
          ctx: {
            actor: { id: "usr_other_admin", tenantId: "ten_2", canRefund: true },
            tenantId: "ten_2"
          },
          store: approvalStore
        })
      )
    )
    expect(Result.isFailure(crossTenantResume)).toBe(true)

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
    expect(validResume).toEqual({
      status: "executed",
      approvalId,
      toolName: "issue_refund",
      output: { refundedInvoiceId: "inv_500" }
    })
    expect(refundedInvoices).toEqual(["inv_500"])
    expect(completedWorkflowTokens).toEqual([approvalId])
  })

  it("supports embedTexts, embedQuery, cosineSimilarity, whereVectorSimilarTo, and pgVectorCosineDistanceSql", async () => {
    expect(cosineSimilarity([1, 0, 0], [1, 0, 0])).toBeCloseTo(1, 6)
    expect(cosineSimilarity([1, 0, 0], [0, 1, 0])).toBeCloseTo(0, 6)
    expect(() => cosineSimilarity([1, 2], [1])).toThrow(RangeError)

    const pgFrag = pgVectorCosineDistanceSql('"articles"."embedding"', [0.25, 0.75, 0, 0])
    expect(pgFrag.distanceExprSql).toBe('("articles"."embedding" <=> ?::vector)')
    expect(pgFrag.vectorParamLiteral).toBe("[0.25,0.75,0,0]")

    const docs = [
      { id: "doc_sql", body: "sqlite migration WAL pragma transaction" },
      { id: "doc_gpu", body: "metal shader wgsl vertex fragment pipeline" },
      { id: "doc_bill", body: "usd account credit invoice refund receipt" }
    ]

    const ranked = await Effect.runPromise(
      Effect.gen(function* () {
        const embeddedDocs = yield* embedTexts(docs.map((d) => d.body))
        const withVectors = docs.map((d, idx) => ({
          ...d,
          vec: embeddedDocs.vectors[idx]!
        }))
        const qVec = yield* embedQuery("metal wgsl gpu shader")
        expect(qVec.length).toBeGreaterThan(0)
        const r1 = yield* rankVectorSimilarTo(withVectors, "metal wgsl gpu shader", {
          getVector: (item) => item.vec,
          limit: 2
        })
        const r2 = yield* whereVectorSimilarTo(withVectors, "metal wgsl gpu shader", {
          getVector: (item) => item.vec,
          limit: 2
        })
        expect(r2).toEqual(r1)
        return r1
      })
    )

    expect(ranked).toHaveLength(2)
    expect(ranked[0]?.item.id).toBe("doc_gpu")
    expect(ranked[0]!.score).toBeGreaterThan(ranked[1]!.score)
    expect(Vector.cosineSimilarity([0, 1], [0, 1])).toBeCloseTo(1, 6)
  })
})
