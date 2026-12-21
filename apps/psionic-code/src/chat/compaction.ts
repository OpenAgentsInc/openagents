/**
 * Layer 2 — Psionic Code Compaction adapter binding local/cloud provider & capability
 * hooks onto `@openagentsinc/agent/psionic-engine/compaction` (`TC-03` / `#14956`).
 */
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import {
  bindCompactionRuntime,
  type CompactionEndpointLike,
  type CompactionMessageLike,
  type CompactionResult as EngineCompactionResult,
  type CompactionRuntimeBindings,
  type DecisionCompactionResult as EngineDecisionCompactionResult,
  type ScoredHistoryChunk as EngineScoredHistoryChunk,
  type SmolscanCompactionResult as EngineSmolscanCompactionResult
} from "@openagentsinc/agent/psionic-engine/compaction/index.ts"
import { cloudCapabilities } from "#capabilities/cloud"
import { tbenchUiCapabilities } from "#capabilities/tbench-ui"
import type { OpenAgentsStoredAuth } from "../auth/openagentsAuth.ts"
import { assertLocalPsionicEndpointUrl } from "../runtime/localInferenceGuard.ts"
import { DEFAULT_DECISION_GATE_SETTINGS, resolveActiveDecisionEndpoint } from "./decisionGate.ts"
import { getCachedPsionicServerInfo } from "./localPsionic.ts"
import {
  BACKGROUND_SIDE_INFERENCE_RETRY_OPTIONS,
  ChatTurnEvent,
  OPENAGENTS_CARBON_MODEL_ID,
  buildOpenAgentsCloudEndpoint,
  getCachedEndpointServerInfo,
  isSingleSlotLocalEndpoint,
  requestNonStreamingChatTurn,
  requestNonStreamingChatTurnAsync,
  serializeResponsesInput,
  streamChatTurn,
  supportsResponsesCompactEndpoint,
  type ChatEndpoint,
  type ChatMessage,
  type ProviderRetryOptions,
  type ReasoningEffortProfile
} from "./provider.ts"
import { resolveSpillDirectory } from "./toolOutputSpill.ts"

export const psionicCodeCompactionBindings: CompactionRuntimeBindings =
  Object.freeze<CompactionRuntimeBindings>({
    streamSummaryTurn: (endpoint, messages, options) =>
      Effect.gen(function* () {
        const rawRetry = options.retry as ProviderRetryOptions | undefined
        const effectiveRetry: ProviderRetryOptions = rawRetry
          ? {
              ...rawRetry,
              maxRetries: Math.min(1, Math.max(0, Math.floor(rawRetry.maxRetries ?? 0))),
              fallbackEndpoints: [],
              nonStreamingFallbackOnOverload: false
            }
          : BACKGROUND_SIDE_INFERENCE_RETRY_OPTIONS
        let rawDoneText = ""
        let sawReasoningChars = 0
        let finishReason: string | undefined
        let truncated = false
        yield* streamChatTurn(endpoint as ChatEndpoint, messages as ReadonlyArray<ChatMessage>, {
          toolChoice: "none",
          reasoningEffort: options.reasoningEffort as ReasoningEffortProfile | undefined,
          signal: options.signal,
          fetchImpl: options.fetchImpl,
          retry: effectiveRetry
        }).pipe(
          Stream.runForEach((event) =>
            Effect.sync(() => {
              if (ChatTurnEvent.guards.ReasoningDelta(event)) {
                sawReasoningChars += event.text.length
              } else if (ChatTurnEvent.guards.Done(event)) {
                rawDoneText = event.text
                if (event.reasoning) sawReasoningChars += event.reasoning.length
                finishReason = event.finishReason
                truncated = event.truncated === true
              }
            })
          )
        )
        return { rawDoneText, sawReasoningChars, finishReason, truncated }
      }),
    requestNonStreamingSummary: (endpoint, messages, options) =>
      requestNonStreamingChatTurn(
        endpoint as ChatEndpoint,
        messages as ReadonlyArray<ChatMessage>,
        {
          toolChoice: "none",
          fetchImpl: options.fetchImpl,
          signal: options.signal
        }
      ),
    requestNonStreamingSummaryAsync: (endpoint, messages, options) =>
      requestNonStreamingChatTurnAsync(
        endpoint as ChatEndpoint,
        messages as ReadonlyArray<ChatMessage>,
        {
          toolChoice: "none",
          fetchImpl: options.fetchImpl,
          signal: options.signal
        }
      ),
    supportsResponsesCompact: (endpoint) => supportsResponsesCompactEndpoint(endpoint),
    serializeResponsesCompactInput: (messages) =>
      serializeResponsesInput(messages as ReadonlyArray<ChatMessage>),
    resolveSmolscanEndpoint: (input) => {
      const cloudAuth = input.cloudAuth as OpenAgentsStoredAuth | undefined
      if (cloudCapabilities.cloudEnabled && input.mode !== "local" && cloudAuth?.accessToken) {
        return {
          ok: true,
          endpoint: buildOpenAgentsCloudEndpoint(
            cloudAuth,
            input.model ?? OPENAGENTS_CARBON_MODEL_ID,
            input.env
          )
        }
      }
      if (input.localEndpoint) {
        assertLocalPsionicEndpointUrl(input.localEndpoint.baseUrl, {
          context: "smolscanCompaction",
          enforceLocalOnly: true
        })
        if (isSingleSlotLocalEndpoint(input.localEndpoint) && !input.forceLocalAuxiliaryCall) {
          return { ok: false, reason: "local_single_slot_busy_fallback_to_shake" }
        }
        if (!input.forceLocalAuxiliaryCall) {
          return { ok: false, reason: "no_cloud_auth_fallback_to_shake" }
        }
        return { ok: true, endpoint: input.localEndpoint as CompactionEndpointLike }
      }
      return { ok: false, reason: "no_auxiliary_endpoint_available" }
    },
    canUseCloudSmolscan: (input) => {
      const auth = input.cloudAuth as OpenAgentsStoredAuth | undefined
      return cloudCapabilities.cloudEnabled && input.mode !== "local" && Boolean(auth?.accessToken)
    },
    formatVisualToolAction: (toolName, kind) =>
      tbenchUiCapabilities.formatVisualToolLedgerAction(toolName, kind),
    resolveDecisionEndpoint: (settings, rawCloudAuth) => {
      const auth = rawCloudAuth as OpenAgentsStoredAuth | undefined
      return resolveActiveDecisionEndpoint(
        { ...DEFAULT_DECISION_GATE_SETTINGS, ...settings },
        { cloudOrigin: auth?.origin, cloudApiKey: auth?.accessToken }
      )
    },
    lookupCachedMaxCtx: (baseUrl) => {
      const psionicInfo = getCachedPsionicServerInfo(baseUrl)?.info
      const psionicCtx = psionicInfo?.capacities?.max_ctx ?? psionicInfo?.max_ctx
      const genericCtx = getCachedEndpointServerInfo(baseUrl)?.contextLimit
      let best: number | undefined
      if (psionicCtx !== undefined && Number.isFinite(psionicCtx) && psionicCtx >= 2_048) {
        best = Math.floor(psionicCtx)
      }
      if (genericCtx !== undefined && Number.isFinite(genericCtx) && genericCtx >= 2_048) {
        best = best !== undefined ? Math.min(best, Math.floor(genericCtx)) : Math.floor(genericCtx)
      }
      return best
    },
    resolveSpillDir: (sessionId) =>
      resolveSpillDirectory(sessionId as Parameters<typeof resolveSpillDirectory>[0]),
    makeSystemOneNotice: (input) =>
      ChatTurnEvent.cases.SystemOneNotice.make({
        component: input.component as
          | "routing"
          | "permission"
          | "compaction"
          | "verify"
          | "subagent"
          | "mid_turn_compact"
          | "auto_compact"
          | "reactive_compact",
        summary: input.summary,
        latencyMs: input.latencyMs,
        fallback: input.fallback
      })
  })

const boundCompactionRuntime = bindCompactionRuntime(psionicCodeCompactionBindings)

export const {
  PsionicSpeculativeCompactionController,
  createPsionicBackgroundSummarizer,
  requestResponsesCompactEndpoint,
  compactConversationHistory,
  compactConversationWithDecision,
  compactHistoryWithDecision,
  runSmolscanCompaction,
  requestSmolscanMarks,
  foldMiddleMessagesIntoLedger,
  planProgressiveShakeCompaction,
  compactMidTurnMessages,
  resolveEffectiveEndpointContextWindow,
  buildSessionCompactionHost
} = boundCompactionRuntime

export type PsionicSpeculativeCompactionController = InstanceType<
  typeof boundCompactionRuntime.PsionicSpeculativeCompactionController
>
export * from "@openagentsinc/agent/psionic-engine/compaction/index.ts"
export type CompactionResult<TMessage extends CompactionMessageLike = ChatMessage> =
  EngineCompactionResult<TMessage>
export type DecisionCompactionResult<TMessage extends CompactionMessageLike = ChatMessage> =
  EngineDecisionCompactionResult<TMessage>
export type ScoredHistoryChunk<TMessage extends CompactionMessageLike = ChatMessage> =
  EngineScoredHistoryChunk<TMessage>
export type SmolscanCompactionResult<TMessage extends CompactionMessageLike = ChatMessage> =
  EngineSmolscanCompactionResult<TMessage>
