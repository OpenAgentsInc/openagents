// Firm reason: 1 (Extracted OpenAgentsCloudRouter-backed /v1/chat/completions, /v1/messages, and /v1/responses handlers for PlatformV1CoreService).
import { Effect } from "effect"
import {
  inferStatusModelFamily,
  recordGlobalStatusTokenSample
} from "./lib/statusTokenRing.ts"
import {
  estimatePayloadTokens,
  type V1ChatCompletionsRequest,
  type V1MessagesRequest,
  type V1ResponsesRequest
} from "@openagentsinc/shared/platform-v1.ts"
import {
  isEpisode289CapabilityRoute,
  type Episode289CapabilityRoute
} from "@openagentsinc/shared/test-time-capabilities.ts"
import {
  isOpenAgentsRoutedModel,
  OPENAGENTS_CLOUD_MODEL_ID,
  type CloudRouteDecision,
  type OpenAgentsCloudRouterApi
} from "./OpenAgentsCloudRouter.ts"

export const extractLastPromptText = (input: unknown): string => {
  if (typeof input === "string") return input.trim()
  if (Array.isArray(input)) {
    for (let i = input.length - 1; i >= 0; i--) {
      const item = input[i] as Record<string, unknown> | undefined
      if (!item) continue
      if (typeof item["content"] === "string") return item["content"].trim()
      if (Array.isArray(item["content"])) {
        const texts = (item["content"] as Array<Record<string, unknown>>)
          .map((b) => (typeof b["text"] === "string" ? b["text"] : ""))
          .filter(Boolean)
        if (texts.length > 0) return texts.join(" ").trim()
      }
    }
  }
  return "Ready."
}

export const formatPlatformV1RouteMetadata = (
  decision: CloudRouteDecision
): Record<string, unknown> => ({
  schema: decision.routeRecord.schema,
  receipt: decision.receipt.line,
  target: decision.receipt.target,
  model_identity: decision.routeRecord.model_identity,
  question_set_digest: decision.routeRecord.question_set_digest,
  chosen_station: decision.chosenStation,
  chosen_capability: decision.capabilityRoute,
  chosen_engine: decision.chosenEngine,
  chosen_effort: decision.chosenEffort,
  resolved_model: decision.resolvedModel,
  dispatch_substrate: decision.dispatchSubstrate,
  split_inference: decision.receipt.splitInference,
  latency_ms: decision.routeRecord.latency_ms,
  ...(decision.routeRecord.user_override !== undefined
    ? { user_override: decision.routeRecord.user_override }
    : {}),
  ...(decision.receipt.fallbackReason !== undefined
    ? { fallback_reason: decision.receipt.fallbackReason }
    : {}),
  ...(decision.receipt.onboardingDocPath !== undefined
    ? { onboarding_doc_path: decision.receipt.onboardingDocPath }
    : {}),
  ...(decision.receipt.toolHints !== undefined
    ? { tool_hints: decision.receipt.toolHints }
    : {})
})

export const makePlatformV1ChatCompletionHandlers = <TError>(deps: {
  readonly cloudRouter: OpenAgentsCloudRouterApi
  readonly makePrefixedId: (prefix: string) => string
  readonly mapRouteError: (message: string, status: number, code: string) => TError
}) => {
  const { cloudRouter, makePrefixedId, mapRouteError } = deps

  const maybeRouteTurn = (
    accountId: string,
    opts: {
      readonly model?: string | undefined
      readonly prompt: string
      readonly repo?: string | undefined
      readonly userOverride?: string | undefined
      readonly metadata?: Readonly<Record<string, string>> | undefined
    }
  ): Effect.Effect<CloudRouteDecision | null, TError> => {
    if (!isOpenAgentsRoutedModel(opts.model)) {
      return Effect.succeed(null)
    }
    const userOverride = opts.userOverride ?? opts.metadata?.["user_override"]
    const repo = opts.repo ?? opts.metadata?.["repo"]
    const rawCapHint = opts.metadata?.["capability_hint"]
    const capabilityHint: Episode289CapabilityRoute | undefined = isEpisode289CapabilityRoute(
      rawCapHint
    )
      ? rawCapHint
      : undefined
    return cloudRouter
      .routeTurn(accountId, {
        prompt: opts.prompt,
        requestedModel: opts.model ?? OPENAGENTS_CLOUD_MODEL_ID,
        ...(repo ? { repo } : {}),
        ...(userOverride ? { userOverride } : {}),
        ...(capabilityHint ? { capabilityHint } : {})
      })
      .pipe(Effect.mapError((err) => mapRouteError(err.message, err.status, err.code)))
  }

  return {
    createChatCompletion: (
      accountId: string,
      req: V1ChatCompletionsRequest
    ): Effect.Effect<
      {
        readonly completion: Record<string, unknown>
        readonly sseFrames?: ReadonlyArray<string>
        readonly routeReceipt?: string | undefined
      },
      TError
    > =>
      Effect.gen(function*() {
        const completionId = makePrefixedId("chatcmpl")
        const requestedModel =
          (req.model ?? OPENAGENTS_CLOUD_MODEL_ID).trim() || OPENAGENTS_CLOUD_MODEL_ID
        const promptText = extractLastPromptText(req.messages)
        const routed = yield* maybeRouteTurn(accountId, {
          model: requestedModel,
          prompt: promptText,
          repo: req.repo,
          userOverride: req.user_override,
          metadata: req.metadata
        })
        const effectiveModel = requestedModel
        const replyText = routed
          ? `[${routed.receipt.line}] Processed (${routed.resolvedModel}): ${promptText.slice(0, 400)}`
          : `Processed (${effectiveModel}): ${promptText.slice(0, 400)}`
        const inTokens = estimatePayloadTokens({ messages: req.messages, tools: req.tools })
        const outTokens = estimatePayloadTokens(replyText)
        const created = Math.floor(Date.now() / 1000)
        const routeMeta = routed ? formatPlatformV1RouteMetadata(routed) : undefined
        const completion: Record<string, unknown> = {
          id: completionId,
          object: "chat.completion",
          created,
          model: effectiveModel,
          choices: [
            {
              index: 0,
              message: {
                role: "assistant",
                content: replyText
              },
              finish_reason: "stop"
            }
          ],
          usage: {
            prompt_tokens: inTokens,
            completion_tokens: outTokens,
            total_tokens: inTokens + outTokens
          },
          ...(routeMeta ? { openagents_route: routeMeta } : {})
        }
        recordGlobalStatusTokenSample({
          surface: "api",
          modelFamily: inferStatusModelFamily(effectiveModel),
          plane: 2,
          prefillTokens: inTokens,
          decodeTokens: outTokens
        })
        if (!req.stream) {
          return { completion, routeReceipt: routed?.receipt.line }
        }
        const chunkBase = {
          id: completionId,
          object: "chat.completion.chunk",
          created,
          model: effectiveModel,
          ...(routeMeta ? { openagents_route: routeMeta } : {})
        }
        const sseFrames = [
          `data: ${JSON.stringify({ ...chunkBase, choices: [{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: null }] })}\n\n`,
          `data: ${JSON.stringify({ ...chunkBase, choices: [{ index: 0, delta: { content: replyText }, finish_reason: null }] })}\n\n`,
          `data: ${JSON.stringify({ ...chunkBase, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: inTokens, completion_tokens: outTokens, total_tokens: inTokens + outTokens } })}\n\n`,
          `data: [DONE]\n\n`
        ]
        return { completion, sseFrames, routeReceipt: routed?.receipt.line }
      }),

    createMessage: (
      accountId: string,
      req: V1MessagesRequest
    ): Effect.Effect<
      {
        readonly message: Record<string, unknown>
        readonly sseFrames?: ReadonlyArray<string>
        readonly routeReceipt?: string | undefined
      },
      TError
    > =>
      Effect.gen(function*() {
        const msgId = makePrefixedId("msg")
        const requestedModel =
          (req.model ?? OPENAGENTS_CLOUD_MODEL_ID).trim() || OPENAGENTS_CLOUD_MODEL_ID
        const promptText = extractLastPromptText(req.messages)
        const routed = yield* maybeRouteTurn(accountId, {
          model: requestedModel,
          prompt: promptText,
          repo: req.repo,
          userOverride: req.user_override,
          metadata: req.metadata
        })
        const replyText = routed
          ? `[${routed.receipt.line}] Processed (${routed.resolvedModel}): ${promptText.slice(0, 400)}`
          : `Processed (${requestedModel}): ${promptText.slice(0, 400)}`
        const inTokens = estimatePayloadTokens({ system: req.system, messages: req.messages })
        const outTokens = estimatePayloadTokens(replyText)
        const routeMeta = routed ? formatPlatformV1RouteMetadata(routed) : undefined
        const message: Record<string, unknown> = {
          id: msgId,
          type: "message",
          role: "assistant",
          model: requestedModel,
          content: [{ type: "text", text: replyText }],
          stop_reason: "end_turn",
          stop_sequence: null,
          usage: {
            input_tokens: inTokens,
            output_tokens: outTokens
          },
          ...(routeMeta ? { openagents_route: routeMeta } : {})
        }
        recordGlobalStatusTokenSample({
          surface: "api",
          modelFamily: inferStatusModelFamily(requestedModel),
          plane: 2,
          prefillTokens: inTokens,
          decodeTokens: outTokens
        })
        if (!req.stream) {
          return { message, routeReceipt: routed?.receipt.line }
        }
        const sseFrames = [
          `event: message_start\ndata: ${JSON.stringify({ type: "message_start", message: { ...message, content: [] } })}\n\n`,
          `event: content_block_start\ndata: ${JSON.stringify({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } })}\n\n`,
          `event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: replyText } })}\n\n`,
          `event: content_block_stop\ndata: ${JSON.stringify({ type: "content_block_stop", index: 0 })}\n\n`,
          `event: message_delta\ndata: ${JSON.stringify({ type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: outTokens } })}\n\n`,
          `event: message_stop\ndata: ${JSON.stringify({ type: "message_stop" })}\n\n`
        ]
        return { message, sseFrames, routeReceipt: routed?.receipt.line }
      }),

    createResponse: (
      accountId: string,
      req: V1ResponsesRequest
    ): Effect.Effect<
      {
        readonly response: Record<string, unknown>
        readonly sseFrames?: ReadonlyArray<string>
        readonly routeReceipt?: string | undefined
      },
      TError
    > =>
      Effect.gen(function*() {
        const respId = makePrefixedId("resp")
        const requestedModel =
          (req.model ?? OPENAGENTS_CLOUD_MODEL_ID).trim() || OPENAGENTS_CLOUD_MODEL_ID
        const promptText = extractLastPromptText(req.input)
        const routed = yield* maybeRouteTurn(accountId, {
          model: requestedModel,
          prompt: promptText,
          repo: req.repo,
          userOverride: req.user_override,
          metadata: req.metadata
        })
        const replyText = routed
          ? `[${routed.receipt.line}] Processed (${routed.resolvedModel}): ${promptText.slice(0, 400)}`
          : `Processed (${requestedModel}): ${promptText.slice(0, 400)}`
        const inTokens = estimatePayloadTokens({ instructions: req.instructions, input: req.input })
        const outTokens = estimatePayloadTokens(replyText)
        const routeMeta = routed ? formatPlatformV1RouteMetadata(routed) : undefined
        const response: Record<string, unknown> = {
          id: respId,
          object: "response",
          created_at: Math.floor(Date.now() / 1000),
          status: "completed",
          model: requestedModel,
          output: [
            {
              id: makePrefixedId("msg"),
              type: "message",
              role: "assistant",
              content: [{ type: "output_text", text: replyText }]
            }
          ],
          output_text: replyText,
          usage: {
            input_tokens: inTokens,
            output_tokens: outTokens,
            total_tokens: inTokens + outTokens
          },
          ...(routeMeta ? { openagents_route: routeMeta } : {})
        }
        recordGlobalStatusTokenSample({
          surface: "api",
          modelFamily: inferStatusModelFamily(requestedModel),
          plane: 2,
          prefillTokens: inTokens,
          decodeTokens: outTokens
        })
        if (!req.stream) {
          return { response, routeReceipt: routed?.receipt.line }
        }
        const sseFrames = [
          `event: response.created\ndata: ${JSON.stringify({ type: "response.created", response: { ...response, status: "in_progress", output: [] } })}\n\n`,
          `event: response.output_text.delta\ndata: ${JSON.stringify({ type: "response.output_text.delta", delta: replyText })}\n\n`,
          `event: response.completed\ndata: ${JSON.stringify({ type: "response.completed", response })}\n\n`
        ]
        return { response, sseFrames, routeReceipt: routed?.receipt.line }
      })
  }
}
