/**
 * Compact Zeratul turn-loop integration hooks shared by `TurnLoopService` and `ChatSession`
 * (`sessionTurnDriver`), keeping both turn drivers concise while sharing identical System One
 * round preparation, post-tool ingestion, pre-stop verification, and telemetry finalization.
 */
import * as Effect from "effect/Effect"
import type { DecisionEndpoint } from "../../providers/systemOneDecision.ts"
import type { FileStateCache } from "../../tools/fileStateCache.ts"
import type { ToolWireDefinition } from "../../tools/workspaceTools.ts"
import {
  resolveTurnExecutionStrategy,
  type EngineChatMessage,
  type EngineImageAttachment,
  type TurnExecutionStrategy
} from "../contracts.ts"
import {
  LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER,
  ProviderRuntimeService,
  invalidatePsionicPrewarmKey,
  isLocalPsionicQwen4Endpoint,
  prewarmPsionicQwen4Prefix,
  probeEndpointServerInfo,
  type ChatEndpoint,
  type ChatImageAttachment,
  type ChatMessage,
  type ProviderRuntimeAdapter,
  type ProviderToolWireDefinition,
  type ReasoningEffortProfile,
  type WireToolChoice
} from "../providers/index.ts"
import {
  ZeratulTurnController,
  getOrCreateSessionZeratulMemory,
  recordSessionZeratulStatusSummary,
  recordSessionZeratulTelemetry,
  type ZeratulRoundPreparation
} from "./controller.ts"
import type { ZeratulTelemetryFrame } from "./telemetry.ts"
import type { ZeratulWorkingMemory } from "./workingMemory.ts"

export interface ZeratulTurnHooksInit {
  readonly executionStrategy?: TurnExecutionStrategy | undefined
  readonly model: string
  readonly isSubagentTurn?: boolean | undefined
  readonly sessionId: string
  readonly turnId: string
  readonly turnNumber: number
  readonly prompt: string
  readonly memory?: ZeratulWorkingMemory | undefined
  readonly fileStateCache?: FileStateCache | undefined
  readonly cwd?: string | undefined
  readonly displayCwd?: string | undefined
  readonly homeDir?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly explicitZealotEndpoint?: DecisionEndpoint | undefined
  readonly maxCraftedTokens?: number | undefined
  readonly executorInfo?: {
    readonly modelId?: string | undefined
    readonly variantId?: string | undefined
    readonly loraSha256?: string | undefined
    readonly dflashReady?: boolean | undefined
    readonly backend?: string | undefined
  } | undefined
  readonly onTrace?: ((frame: ZeratulTelemetryFrame) => void) | undefined
}

export interface ZeratulPreparedEngineRound {
  readonly prep: ZeratulRoundPreparation
  readonly systemPrompt: string
  readonly engineMessages: ReadonlyArray<EngineChatMessage>
  readonly chatMessages: ReadonlyArray<ChatMessage>
  readonly selectedTools: ReadonlyArray<ToolWireDefinition>
  readonly toolChoice?: WireToolChoice | undefined
  readonly recommendedEffort: "off" | "low" | "medium" | "high"
}

export interface ZeratulTurnHooks {
  readonly active: boolean
  readonly controller: ZeratulTurnController | undefined
  readonly prepareRoundEffect: (input: {
    readonly roundIndex: number
    readonly baseSystemInstruction?: string | undefined
    readonly availableTools: ReadonlyArray<ToolWireDefinition>
    readonly appendEquivalentMessages: ReadonlyArray<{
      readonly role: "system" | "user" | "assistant" | "tool"
      readonly content: string
      readonly images?: ReadonlyArray<ChatImageAttachment | EngineImageAttachment> | undefined
    }>
  }) => Effect.Effect<ZeratulPreparedEngineRound | undefined>
  readonly ingestToolRecordsEffect: (
    records: ReadonlyArray<{
      readonly toolName: string
      readonly rawArgs?: string | undefined
      readonly ok: boolean
      readonly output: string
      readonly preview: string
    }>
  ) => Effect.Effect<void>
  readonly checkStopDirectiveEffect: (input: {
    readonly assistantText: string
    readonly roundIndex: number
    readonly maxRounds: number
  }) => Effect.Effect<
    | {
        readonly directive: string
        readonly label: string
        readonly latencyMs: number
        readonly fallback: boolean
      }
    | undefined
  >
  readonly prepareLocalQwen4WireMessagesEffect: (input: {
    readonly endpoint: ChatEndpoint
    readonly zeratulRound: ZeratulPreparedEngineRound | undefined
    readonly fallbackMessages: ReadonlyArray<ChatMessage>
    readonly toolsForWire: ReadonlyArray<ProviderToolWireDefinition>
    readonly reasoningEffort?: ReasoningEffortProfile | undefined
    readonly forceSynthesis?: boolean | undefined
    readonly fetchImpl?: typeof fetch | undefined
    readonly runtimeAdapter?: ProviderRuntimeAdapter | undefined
  }) => Effect.Effect<ReadonlyArray<ChatMessage>>
  readonly noteRoundCacheUsage: (cachedInputTokens?: number | undefined) => void
  readonly emitTelemetryOnce: (opts: {
    readonly roundsExecuted: number
    readonly aborted?: boolean | undefined
    readonly failed?: boolean | undefined
  }) => void
}

export function createZeratulTurnHooks(init: ZeratulTurnHooksInit): ZeratulTurnHooks {
  const strategy = resolveTurnExecutionStrategy({
    executionStrategy: init.executionStrategy,
    model: init.model,
    isSubagentTurn: init.isSubagentTurn
  })
  if (strategy !== "zeratul-crafted") {
    return {
      active: false,
      controller: undefined,
      prepareRoundEffect: () => Effect.succeed(undefined),
      ingestToolRecordsEffect: () => Effect.void,
      checkStopDirectiveEffect: () => Effect.succeed(undefined),
      prepareLocalQwen4WireMessagesEffect: (req) => Effect.succeed(req.fallbackMessages),
      noteRoundCacheUsage: () => {},
      emitTelemetryOnce: () => {}
    }
  }

  const controller = new ZeratulTurnController({
    sessionId: init.sessionId,
    turnId: init.turnId,
    turnNumber: init.turnNumber,
    prompt: init.prompt,
    memory: init.memory ?? getOrCreateSessionZeratulMemory(init.sessionId),
    fileStateCache: init.fileStateCache,
    cwd: init.cwd,
    displayCwd: init.displayCwd,
    homeDir: init.homeDir,
    fetchImpl: init.fetchImpl,
    explicitZealotEndpoint: init.explicitZealotEndpoint,
    maxCraftedTokens: init.maxCraftedTokens,
    executorInfo: init.executorInfo ?? { modelId: init.model, backend: "metal" }
  })

  let emitted = false
  let prevCandidateSlicesPrefix: string | undefined
  let activePrefixState:
    | {
        readonly baseUrl: string
        readonly model: string
        readonly systemPrompt: string
        readonly tools: ReadonlyArray<ProviderToolWireDefinition>
        readonly strictTools?: boolean | undefined
        readonly reasoningEffort?: ReasoningEffortProfile | undefined
        readonly userPrefix: string
        readonly runtimeAdapter: ProviderRuntimeAdapter
      }
    | undefined
  let roundsSinceTaskPrefixHit = 0
  let lastRoundMissedCache = false
  return {
    active: true,
    controller,
    prepareRoundEffect: (req) =>
      Effect.gen(function* () {
        const normalizedAppendMessages: ReadonlyArray<ChatMessage> =
          req.appendEquivalentMessages.map((m) => {
            if (!m.images || m.images.length === 0) {
              return { role: m.role, content: m.content }
            }
            const chatImages: Array<ChatImageAttachment> = []
            for (const img of m.images) {
              const b64 = "dataBase64" in img ? img.dataBase64 : img.base64Data
              if (b64.length === 0) continue
              chatImages.push({
                mediaType: img.mediaType,
                dataBase64: b64,
                ...("label" in img && img.label ? { label: img.label } : {}),
                ...("sourcePath" in img && img.sourcePath ? { label: img.sourcePath } : {})
              })
            }
            return chatImages.length > 0
              ? { role: m.role, content: m.content, images: chatImages }
              : { role: m.role, content: m.content }
          })
        const prep = yield* controller.prepareRoundEffect({
          roundIndex: req.roundIndex,
          baseSystemInstruction: req.baseSystemInstruction,
          availableTools: req.availableTools,
          appendEquivalentMessages: normalizedAppendMessages
        })
        recordSessionZeratulStatusSummary(init.sessionId, prep.statusSummary)
        const engineMessages: ReadonlyArray<EngineChatMessage> = prep.compiled.messages
          .filter((m) => m.role !== "system")
          .map((m) => {
            const engineImages: ReadonlyArray<EngineImageAttachment> | undefined =
              m.images && m.images.length > 0
                ? m.images
                    .filter(
                      (img): img is ChatImageAttachment & {
                        readonly mediaType: EngineImageAttachment["mediaType"]
                      } =>
                        img.mediaType === "image/png" ||
                        img.mediaType === "image/jpeg" ||
                        img.mediaType === "image/gif" ||
                        img.mediaType === "image/webp"
                    )
                    .map((img) => ({
                      mediaType: img.mediaType,
                      base64Data: img.dataBase64,
                      ...(img.label ? { sourcePath: img.label } : {})
                    }))
                : undefined
            return {
              role: m.role,
              content: m.content,
              ...(engineImages && engineImages.length > 0 ? { images: engineImages } : {}),
              provenance: "UserAuthored" as const
            }
          })
        return {
          prep,
          systemPrompt: prep.compiled.systemPrompt,
          engineMessages,
          chatMessages: prep.compiled.messages,
          selectedTools: prep.selectedTools,
          ...(prep.toolChoice !== undefined ? { toolChoice: prep.toolChoice } : {}),
          recommendedEffort: prep.routeDecision.recommendedEffort
        }
      }),
    ingestToolRecordsEffect: (records) =>
      records.length > 0 ? controller.ingestToolRoundEffect(records) : Effect.void,
    checkStopDirectiveEffect: (req) =>
      req.roundIndex + 1 >= req.maxRounds
        ? Effect.succeed(undefined)
        : controller.checkStopCompletionEffect(req).pipe(
            Effect.map((v) =>
              !v.allowStop && v.directive
                ? {
                    directive: v.directive,
                    label: v.label,
                    latencyMs: v.latencyMs,
                    fallback: v.source === "layer1"
                  }
                : undefined
            )
          ),
    prepareLocalQwen4WireMessagesEffect: (req) =>
      Effect.gen(function* () {
        if (
          !req.zeratulRound ||
          req.fetchImpl !== undefined ||
          req.forceSynthesis ||
          req.toolsForWire.length === 0 ||
          !isLocalPsionicQwen4Endpoint(req.endpoint)
        ) {
          activePrefixState = undefined
          return req.fallbackMessages
        }
        const compiled = req.zeratulRound.prep.compiled
        if (compiled.stableTaskUserPrefix.length === 0) {
          activePrefixState = undefined
          return req.fallbackMessages
        }
        const useSlicesTier =
          compiled.stableWithSlicesUserPrefix !== undefined &&
          compiled.volatileAfterSlicesSuffix !== undefined &&
          compiled.volatileAfterSlicesSuffix.length > 0 &&
          (compiled.stableWithSlicesUserPrefix === prevCandidateSlicesPrefix ||
            req.zeratulRound.prep.prefetchedFiles !== undefined)
        prevCandidateSlicesPrefix = compiled.stableWithSlicesUserPrefix

        const activePrefix = useSlicesTier
          ? compiled.stableWithSlicesUserPrefix!
          : compiled.stableTaskUserPrefix
        const activeSuffix = useSlicesTier
          ? compiled.volatileAfterSlicesSuffix!
          : compiled.volatileAfterTaskSuffix

        if (activeSuffix.length === 0) {
          activePrefixState = undefined
          return req.fallbackMessages
        }

        const svcOpt = req.runtimeAdapter
          ? undefined
          : yield* Effect.serviceOption(ProviderRuntimeService)
        const runtimeAdapter: ProviderRuntimeAdapter =
          req.runtimeAdapter ??
          (svcOpt && svcOpt._tag === "Some" ? svcOpt.value : LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER)

        // Ensure `/server_info` strict_tools capability is populated in `runtimeAdapter` BEFORE
        // serializing tools for `/v1/prefix-prewarm`, matching `streamChatTurn` byte-for-byte.
        yield* Effect.promise(() =>
          probeEndpointServerInfo(
            req.endpoint.baseUrl,
            req.endpoint.apiKey,
            fetch,
            1_500,
            req.endpoint.headers,
            runtimeAdapter
          ).catch(() => undefined)
        )

        const strictOpts = {
          ...(req.endpoint.strictTools !== undefined
            ? { strictTools: req.endpoint.strictTools }
            : {}),
          ...(req.reasoningEffort !== undefined ? { reasoningEffort: req.reasoningEffort } : {}),
          userPrefixMessage: activePrefix
        }
        const fellBackAfterEvictionWindow = !useSlicesTier && roundsSinceTaskPrefixHit >= 3
        if (fellBackAfterEvictionWindow || lastRoundMissedCache) {
          invalidatePsionicPrewarmKey(
            req.endpoint.baseUrl,
            req.endpoint.model,
            req.zeratulRound.systemPrompt,
            req.toolsForWire,
            strictOpts,
            runtimeAdapter
          )
          lastRoundMissedCache = false
        }
        if (useSlicesTier) {
          roundsSinceTaskPrefixHit += 1
        } else {
          roundsSinceTaskPrefixHit = 0
        }

        yield* Effect.promise(() =>
          prewarmPsionicQwen4Prefix(
            req.endpoint,
            req.zeratulRound!.systemPrompt,
            req.toolsForWire,
            undefined,
            0,
            strictOpts,
            runtimeAdapter
          )
        )
        activePrefixState = {
          baseUrl: req.endpoint.baseUrl,
          model: req.endpoint.model,
          systemPrompt: req.zeratulRound.systemPrompt,
          tools: req.toolsForWire,
          strictTools: req.endpoint.strictTools,
          reasoningEffort: req.reasoningEffort,
          userPrefix: activePrefix,
          runtimeAdapter
        }
        const compiledUserImages = req.zeratulRound.chatMessages.find(
          (m) => m.role === "user" && m.images && m.images.length > 0
        )?.images
        return [
          { role: "system", content: req.zeratulRound.systemPrompt },
          { role: "user", content: activePrefix },
          {
            role: "user",
            content: activeSuffix,
            ...(compiledUserImages && compiledUserImages.length > 0
              ? { images: compiledUserImages }
              : {})
          }
        ]
      }),
    noteRoundCacheUsage: (cachedInputTokens) => {
      if (!activePrefixState) return
      if (cachedInputTokens !== undefined && cachedInputTokens === 0) {
        lastRoundMissedCache = true
        invalidatePsionicPrewarmKey(
          activePrefixState.baseUrl,
          activePrefixState.model,
          activePrefixState.systemPrompt,
          activePrefixState.tools,
          {
            ...(activePrefixState.strictTools !== undefined
              ? { strictTools: activePrefixState.strictTools }
              : {}),
            ...(activePrefixState.reasoningEffort !== undefined
              ? { reasoningEffort: activePrefixState.reasoningEffort }
              : {}),
            userPrefixMessage: activePrefixState.userPrefix
          },
          activePrefixState.runtimeAdapter
        )
      }
    },
    emitTelemetryOnce: (opts) => {
      if (emitted) return
      emitted = true
      const frame = controller.finalizeTurn(opts)
      recordSessionZeratulTelemetry(init.sessionId, frame)
      init.onTrace?.(frame)
    }
  }
}
