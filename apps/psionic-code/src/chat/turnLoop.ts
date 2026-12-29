/**
 * `ChatSession` multi-step turn adapter over `PsionicEngine`'s `TurnLoopService` (`TC-03` / `#14956`).
 */
import {
  TurnLoopService,
  type EngineChatMessage,
  type EngineImageAttachment,
  type PsionicEngineServices
} from "@openagentsinc/agent/psionic-engine/index.ts"
export {
  allocateSessionUniqueToolCallId,
  evaluateDuplicateRoundGuard,
  responseAsksConfirmationForDeferredEdits,
  responseAsksConfirmationToCommitOrPush,
  userPromptForbidsCommitOrPush,
  userPromptRequestsDirectAction,
  workspaceInstructionsRequireAutoCommitPush,
  type DuplicateRoundGuardInput,
  type DuplicateRoundGuardResult
} from "@openagentsinc/agent/psionic-engine/turn/turnHelpers.ts"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { formatTurnId } from "../contracts/ids.ts"
import type { ToolExecutionContext } from "../contracts/tool.ts"
import { attachConcurrentTurnMonitor } from "../systemone/monitor.ts"
import type {
  toWireToolDefinitions,
  WorkspaceTool,
  WorkspaceToolContext
} from "../tools/workspaceTools.ts"
import {
  isSingleSlotLocalEndpoint,
  type ChatImageAttachment,
  type ChatMessage,
  type ChatProviderError,
  type ChatTurnEvent
} from "./provider.ts"
import type { StreamTurnOptions } from "./sessionTypes.ts"
import {
  fromEngineTurnError,
  projectEngineEventToChatEvent
} from "@openagentsinc/agent/psionic-engine/turn/chatTurnEventProjection.ts"
import { createChatSessionTurnDriver } from "./turn/sessionTurnDriver.ts"
import type { PrefixAwareTurnLoopHost } from "./turnSystemOne.ts"

function mapChatImageToEngineImage(img: ChatImageAttachment): EngineImageAttachment {
  const mediaType: EngineImageAttachment["mediaType"] =
    img.mediaType === "image/jpeg" ||
    img.mediaType === "image/gif" ||
    img.mediaType === "image/webp"
      ? img.mediaType
      : "image/png"
  return {
    mediaType,
    base64Data: img.dataBase64,
    ...(img.sourcePath !== undefined ? { sourcePath: img.sourcePath } : {}),
    ...(img.width !== undefined ? { width: Math.round(img.width) } : {}),
    ...(img.height !== undefined ? { height: Math.round(img.height) } : {})
  }
}

function mapChatHistoryToEngineMessages(
  history: ReadonlyArray<ChatMessage>
): ReadonlyArray<EngineChatMessage> {
  return history.map((msg): EngineChatMessage => ({
    role: msg.role,
    content: msg.content,
    ...(msg.provenance !== undefined ? { provenance: msg.provenance } : {}),
    ...(msg.toolCallId !== undefined ? { toolCallId: msg.toolCallId } : {}),
    ...(msg.toolName !== undefined ? { toolName: msg.toolName } : {}),
    ...(msg.reasoningContent !== undefined ? { reasoningContent: msg.reasoningContent } : {}),
    ...(msg.reasoningItemId !== undefined ? { reasoningId: msg.reasoningItemId } : {}),
    ...(msg.reasoningEncryptedContent !== undefined
      ? { reasoningEncryptedContent: msg.reasoningEncryptedContent }
      : {}),
    ...(msg.thoughtSignature !== undefined ? { thoughtSignature: msg.thoughtSignature } : {}),
    ...(msg.images && msg.images.length > 0
      ? { images: msg.images.map(mapChatImageToEngineImage) }
      : {}),
    ...(msg.toolCalls && msg.toolCalls.length > 0
      ? {
          toolCalls: msg.toolCalls.map((tc) => ({
            id: tc.id,
            name: tc.name,
            arguments: tc.arguments,
            ...(tc.thoughtSignature !== undefined ? { thoughtSignature: tc.thoughtSignature } : {})
          }))
        }
      : {})
  }))
}

export function runMultiStepTurn(
  host: PrefixAwareTurnLoopHost,
  input: {
    readonly userPrompt: string
    readonly baseWireTools: ReadonlyArray<ReturnType<typeof toWireToolDefinitions>[number]>
    readonly dynamicToolCandidates: ReadonlyArray<WorkspaceTool>
    readonly deferredCandidatePool: ReadonlyArray<WorkspaceTool>
    readonly toolMap: ReadonlyMap<string, WorkspaceTool>
    readonly toolContext: ToolExecutionContext & WorkspaceToolContext
    readonly options: StreamTurnOptions
    readonly refreshTurnToolSurfaceIfMutated?:
      | (() =>
          | {
              readonly wireTools: ReadonlyArray<ReturnType<typeof toWireToolDefinitions>[number]>
              readonly toolMap: ReadonlyMap<string, WorkspaceTool>
            }
          | undefined)
      | undefined
  }
): Stream.Stream<ChatTurnEvent, ChatProviderError, PsionicEngineServices> {
  return Stream.unwrap(
    Effect.gen(function* () {
      const turnLoop = yield* TurnLoopService
      const sessionId = host.getSessionId()
      const turnNumber = host.getTurns() + 1
      const turnId = formatTurnId(sessionId, turnNumber)
      const endpoint = host.getEndpoint()

      const driverBundle = createChatSessionTurnDriver(host, {
        turnId,
        turnNumber,
        userPrompt: input.userPrompt,
        baseWireTools: input.baseWireTools,
        dynamicToolCandidates: input.dynamicToolCandidates,
        deferredCandidatePool: input.deferredCandidatePool,
        toolMap: input.toolMap,
        toolContext: input.toolContext,
        options: input.options,
        refreshTurnToolSurfaceIfMutated: input.refreshTurnToolSurfaceIfMutated
      })

      const visibleTools: Array<WorkspaceTool> = []
      for (const wire of input.baseWireTools) {
        const found = input.toolMap.get(wire.name)
        if (found) {
          visibleTools.push(found)
        }
      }

      const engineStream = turnLoop.streamTurn({
        sessionId,
        turnNumber,
        userPrompt: input.userPrompt,
        ...(input.options.images && input.options.images.length > 0
          ? { images: input.options.images.map(mapChatImageToEngineImage) }
          : {}),
        cwd: host.getCwd(),
        additionalDirs: host.getAdditionalDirs(),
        baseUrl: endpoint.baseUrl,
        model: endpoint.model,
        provider: endpoint.provider,
        protocol: endpoint.protocol,
        executionStrategy: host.depth > 0 ? "kv-append" : endpoint.executionStrategy,
        apiKey: endpoint.apiKey,
        headers: endpoint.headers,
        systemPrompt: host.getFrozenSystemPrompt?.() ?? host.getSystemPrompt(),
        reasoningEffort: host.getReasoningEffort(),
        strictTools: endpoint.strictTools,
        singleSlotLocal: isSingleSlotLocalEndpoint(endpoint),
        contextWindowTokens: host.getEffectiveContextWindowTokens(),
        maxRounds: host.maxToolRounds,
        history: mapChatHistoryToEngineMessages(host.getHistory()),
        onHistoryCommitted: () => {
          // `ChatSession` history is committed losslessly inside `commitDoneFromEngine` / `activeCleanupFn`.
        },
        tools: visibleTools,
        deferredCandidatePool: input.deferredCandidatePool,
        fileStateCache: host.fileStateCache,
        signal: input.options.signal,
        fetchImpl: input.options.fetchImpl,
        commitPartialOnAbort: input.options.commitPartialOnAbort,
        sessionDriver: driverBundle.driver
      })

      const projectedChatStream: Stream.Stream<ChatTurnEvent, ChatProviderError> =
        engineStream.pipe(
          Stream.mapError((engineErr) =>
            fromEngineTurnError(engineErr, host.getEndpoint().provider)
          ),
          Stream.tapError((chatErr) =>
            Effect.sync(() => {
              driverBundle.handleEscapedTurnError(chatErr)
            })
          ),
          Stream.flatMap((engineEv) => {
            const projected = projectEngineEventToChatEvent(
              engineEv,
              driverBundle.sideStore,
              driverBundle.commitDoneFromEngine
            )
            return projected !== undefined ? Stream.make(projected) : Stream.empty
          })
        )

      const systemOneOn =
        host.getActivePluginSnapshot?.().isPluginEnabled("psionic/core-system-one") !== false

      return host.depth === 0 && systemOneOn
        ? attachConcurrentTurnMonitor(projectedChatStream, {
            userPrompt: input.userPrompt,
            decisionEndpoint: host.getLastDecisionEndpoint(),
            settings: host.getDecisionSettings(),
            store: host.decisionStore
          })
        : projectedChatStream
    })
  )
}
