/**
 * Shared TypeScript contract for `#capabilities/cloud` subpath imports.
 *
 * Resolved to `cloud.disabled.ts` under default (v0.2 `local-psionic`) conditions
 * and `cloud.live.ts` under `--conditions=psionic-cloud` (v0.3+ / `test:cloud`).
 */
import type * as Effect from "effect/Effect"
import type * as Scope from "effect/Scope"
import type {
  InferenceProviderRegistryShape
} from "@openagentsinc/agent/psionic-engine/index.ts"
import type { SetupAuthControlAdapter } from "@openagentsinc/agent/protocol/setupAuthSchemas.ts"
import type { LiveSetupAuthAdapterOptions } from "@openagentsinc/agent/auth/setupAuthAdapter.ts"
import type { ModWorkerSupervisor } from "@openagentsinc/agent/plugin/modWorker.ts"
import type {
  EventFeedShape,
  PsionicSessionDriver,
  RemoteTunnelEndpointConfig,
  SessionHostCloudMirrorHandle,
  SessionHostShape
} from "@openagentsinc/agent/server/index.ts"
import type { OpenAgentsStoredAuth } from "../auth/openagentsAuth.ts"
import type { SessionCredentialVaultManager } from "../plugins/sessionCredentialVault.ts"
import type { ReasoningEffortProfile } from "../chat/preferences.ts"
import type {
  AvailableModelOption,
  ChatEndpoint,
  ChatMessage,
  ChatWireProtocol,
  ExecutionMode,
  NonStreamingChatTurnResult,
  ParsedSseChunk,
  ResolvedChatSelection,
  SerializeMultimodalOptions
} from "../chat/provider.ts"
import type {
  InvokeOpenAgentsRsiActionOptions,
  InvokeOpenAgentsRsiActionResult
} from "../chat/rsiCloud.ts"
import type { RsiLoopStore } from "../chat/rsiMode.ts"
import type {
  RemoteControlBridge,
  RemoteControlBridgeOptions
} from "../remote/remoteControl.ts"
import type {
  LazyOtlpExporterOptions,
  OtelMetricInput,
  OtelSpanInput,
  OtlpFlushResult
} from "../telemetry/otel.ts"
import type { ToolWireDefinition, WorkspaceTool } from "../tools/workspaceTools.ts"

export interface ProbedModelSummary {
  readonly id: string
  readonly label: string
  readonly aliases: ReadonlyArray<string>
  readonly contextLimit?: number | undefined
}

export type ProbeOpenAiModelsFn = (
  baseUrl: string,
  apiKey: string | undefined,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  extraHeaders?: Readonly<Record<string, string>>
) => Promise<ReadonlyArray<ProbedModelSummary>>

export interface CloudOtelExporterLike {
  readonly enabled: boolean
  readonly tracesEndpoint: string | undefined
  readonly metricsEndpoint: string | undefined
  recordSpan(span: OtelSpanInput): void
  recordMetric(metric: OtelMetricInput): void
  getPendingCounts(): { readonly spans: number; readonly metrics: number }
  flush(): Promise<OtlpFlushResult>
}

export interface CloudDiscoveryInput {
  readonly includeLocal: boolean
  readonly includeCloud: boolean
  readonly env: Readonly<Record<string, string | undefined>>
  readonly homeDir: string
  readonly fetchImpl: typeof fetch
  readonly probeOpenAiModels: ProbeOpenAiModelsFn
  readonly offlineOnly?: boolean | undefined
}

export interface CloudDiscoveryResult {
  readonly models: ReadonlyArray<AvailableModelOption>
  readonly cloudAuth?: OpenAgentsStoredAuth | undefined
}

export interface AnthropicSystemBlockLike {
  readonly type: "text"
  readonly text: string
  readonly cache_control?: { readonly type: "ephemeral" } | undefined
}

export interface BuildAnthropicRequestInput {
  readonly endpoint: ChatEndpoint
  readonly normalizedBaseUrl: string
  readonly headers: Headers
  readonly messages: ReadonlyArray<ChatMessage>
  readonly systemMessages: string
  readonly tools: ReadonlyArray<ToolWireDefinition>
  readonly toolChoice:
    | "auto"
    | "none"
    | "required"
    | { readonly type: "function"; readonly function: { readonly name: string } }
    | undefined
  readonly reasoningEffort: ReasoningEffortProfile | undefined
  readonly stream: boolean
}

export interface BuiltAnthropicRequestSpec {
  readonly isAnthropic: true
  readonly url: string
  readonly headers: Headers
  readonly body: string
  readonly systemMessages: string
}

export interface CloudCapabilities {
  readonly cloudEnabled: boolean
  readonly remoteEnabled: boolean
  readonly otelEnabled: boolean
  readonly updaterEnabled: boolean
  readonly resolveNotifyRelayOrigin: (
    env?: Readonly<Record<string, string | undefined>>
  ) => string | undefined
  readonly discoverCloudAndCustomModels: (
    input: CloudDiscoveryInput
  ) => Promise<CloudDiscoveryResult>
  readonly probeThirdPartyLocalServers: (
    fetchImpl: typeof fetch,
    probeOpenAiModels: ProbeOpenAiModelsFn
  ) => Promise<ReadonlyArray<AvailableModelOption>>
  readonly refreshOpenAgentsAccessToken: (
    fetchImpl: typeof fetch
  ) => Promise<string | undefined>
  readonly readStoredCloudAuth: (homeDir?: string) => OpenAgentsStoredAuth | undefined
  readonly isOpenCodeInferenceUrl: (normalizedBaseUrl: string) => boolean
  readonly isApprovedOpenAgentsPsionicCloudUrl: (rawUrl: string) => boolean
  readonly applyCloudPsionicWireHeaders: (
    headers: Headers,
    endpoint: Pick<ChatEndpoint, "provider" | "protocol" | "baseUrl">
  ) => void
  readonly buildOpenAgentsCloudEndpoint: (
    cloudAuth: OpenAgentsStoredAuth,
    modelId: string,
    env?: Readonly<Record<string, string | undefined>>
  ) => ChatEndpoint
  readonly getLoggedOutPickerCloudModels: (
    env?: Readonly<Record<string, string | undefined>>
  ) => ReadonlyArray<AvailableModelOption>
  readonly selectDefaultCloudCatalogEndpoint: (
    catalog: ReadonlyArray<AvailableModelOption>,
    mode: ExecutionMode
  ) => ChatEndpoint | undefined
  readonly resolveExplicitCloudSelection: (input: {
    readonly explicitModel: string
    readonly mode: ExecutionMode
    readonly cloudAuth: OpenAgentsStoredAuth | undefined
    readonly catalog: ReadonlyArray<AvailableModelOption>
    readonly env: Readonly<Record<string, string | undefined>>
  }) => ResolvedChatSelection | undefined
  readonly isVisionCapableEndpoint: (
    endpoint: Pick<ChatEndpoint, "model"> & {
      readonly provider?: string | undefined
      readonly protocol?: ChatWireProtocol | undefined
      readonly baseUrl?: string | undefined
    }
  ) => boolean
  readonly serializeVisionOpenAiMessages: (
    messages: ReadonlyArray<ChatMessage>,
    preserveReasoning: boolean,
    targetEndpoint?: Pick<ChatEndpoint, "model" | "baseUrl"> & {
      readonly provider?: string | undefined
      readonly protocol?: ChatWireProtocol | undefined
    },
    multimodalOptions?: SerializeMultimodalOptions
  ) => ReadonlyArray<object>
  readonly resolveCloudOpenAiReasoningEffort: (
    normalizedBaseUrl: string,
    isDeepSeek: boolean,
    effort: ReasoningEffortProfile | undefined
  ) => ReasoningEffortProfile | "max" | undefined
  readonly parseAnthropicSsePayload: (rawJson: unknown) => ParsedSseChunk | undefined
  readonly serializeAnthropicSystemBlocks: (
    systemPrompt: string
  ) => ReadonlyArray<AnthropicSystemBlockLike>
  readonly serializeAnthropicMessages: (
    messages: ReadonlyArray<ChatMessage>,
    targetModel?: string | undefined,
    multimodalOptions?: SerializeMultimodalOptions
  ) => ReadonlyArray<object>
  readonly buildAnthropicRequestSpec: (
    input: BuildAnthropicRequestInput
  ) => BuiltAnthropicRequestSpec
  readonly parseAnthropicNonStreamingResponse: (
    rec: Record<string, unknown>,
    endpointModel: string,
    elapsedMs: number
  ) => NonStreamingChatTurnResult
  readonly executeCustomProviderSlashCommand: (
    args: ReadonlyArray<string>,
    homeDir?: string
  ) => { readonly ok: boolean; readonly output: string; readonly changed?: boolean | undefined }
  readonly createOtelExporter: (options?: LazyOtlpExporterOptions) => CloudOtelExporterLike
  readonly createRemoteSessionBridge: (
    options: RemoteControlBridgeOptions
  ) => RemoteControlBridge | undefined
  readonly createRsiCloudTool: (options: {
    readonly store: RsiLoopStore
    readonly getCloudAuth: () => OpenAgentsStoredAuth | undefined
    readonly getCwd: () => string
  }) => WorkspaceTool | undefined
  readonly createCloudApiTool: (options: {
    readonly getCloudAuth?: (() => OpenAgentsStoredAuth | undefined) | undefined
    readonly getCwd: () => string
    readonly getHomeDir?: (() => string | undefined) | undefined
    readonly getFetchImpl?: (() => typeof fetch | undefined) | undefined
    readonly env?: Readonly<Record<string, string | undefined>> | undefined
  }) => WorkspaceTool | undefined
  readonly invokeRsiCloudAction: (
    options: InvokeOpenAgentsRsiActionOptions
  ) => Promise<InvokeOpenAgentsRsiActionResult>
  readonly createEngineProviderRegistry: (options?: {
    readonly fetchImpl?: typeof fetch | undefined
  }) => InferenceProviderRegistryShape | undefined
  readonly createAcpSessionDriver: (
    input: AcpSessionDriverFactoryInput
  ) => PsionicSessionDriver | undefined
  readonly discoverAcpDefaultModels: (
    input: AcpDefaultModelsInput
  ) => Promise<AcpDefaultModelsResult | undefined>
  readonly generateImage: (input: CloudGenerateImageInput) => Promise<CloudGenerateImageResult>
  readonly prepareImageGenLastHop: (
    input: PrepareImageGenLastHopInput
  ) => Promise<PrepareImageGenLastHopResult>
  readonly resolveRemoteTunnelEndpoint: (
    env?: Readonly<Record<string, string | undefined>>
  ) => RemoteTunnelEndpointConfig | undefined
  readonly startDaemonCloudMirrorEffect: (input: {
    readonly homeDir?: string | undefined
    readonly originHostIdFallback: string
    readonly sessionHost: SessionHostShape
    readonly eventFeed: EventFeedShape
    readonly fetchImpl?: typeof fetch | undefined
  }) => Effect.Effect<SessionHostCloudMirrorHandle | undefined, never, Scope.Scope>
  readonly warmCloudHttpsConnectionBestEffort: (endpoint: {
    readonly baseUrl: string
    readonly model: string
    readonly apiKey?: string | undefined
  }) => void
  readonly createSetupAuthControlAdapter: (
    options?: LiveSetupAuthAdapterOptions
  ) => (SetupAuthControlAdapter & { readonly disposeAttemptsEffect: () => Effect.Effect<void> }) | undefined
}

export interface AcpSessionDriverFactoryInput {
  readonly homeDir?: string | undefined
  readonly mode?: ExecutionMode | undefined
  readonly baseUrl?: string | undefined
  readonly model?: string | undefined
  readonly apiKey?: string | undefined
  readonly systemPrompt?: string | undefined
  readonly reasoningEffort?: ReasoningEffortProfile | undefined
  readonly permissionMode?: string | undefined
  readonly trustWorkspace?: boolean | undefined
  readonly enforceWorkspaceTrust?: boolean | undefined
  readonly decisionSettings?: Record<string, unknown> | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly persistSession?: boolean | undefined
}

export interface AcpDefaultModelsInput {
  readonly homeDir?: string | undefined
  readonly mode?: ExecutionMode | undefined
  readonly model?: string | undefined
  readonly baseUrl?: string | undefined
  readonly apiKey?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined
}

export interface AcpDefaultModelsResult {
  readonly model: string
  readonly availableModels: ReadonlyArray<string>
}

export interface PrepareImageGenLastHopInput {
  readonly cloudAuth?: OpenAgentsStoredAuth | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly homeDir?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly signal?: AbortSignal | undefined
  readonly timeoutMs?: number | undefined
  readonly workspaceRoot?: string | undefined
  readonly credentialVault?: SessionCredentialVaultManager | undefined
  readonly invokeViaModWorker?: (() => Promise<ModWorkerSupervisor>) | undefined
}

export type PrepareImageGenLastHopResult =
  | {
      readonly ok: true
      readonly proxyOrigin: string
      readonly authPlaceholder: string
      readonly supervisor: ModWorkerSupervisor
      readonly dispatchLoopbackHttp: (req: {
        readonly url: string
        readonly method: string
        readonly headers: Readonly<Record<string, string>>
        readonly body?: string | undefined
      }) => Promise<{
        readonly status: number
        readonly headers: Readonly<Record<string, string>>
        readonly body: string
      }>
      readonly formatGatewayError: (
        status: number,
        rawBody: string
      ) => Extract<CloudGenerateImageResult, { readonly ok: false }>
      readonly formatUsdAmounts: (input: {
        readonly costUsdMicros: number
        readonly balanceUsdMicros?: number | undefined
        readonly rawCostUsd?: string | undefined
        readonly rawBalanceUsd?: string | undefined
      }) => {
        readonly costUsd: string
        readonly balanceUsd?: string | undefined
      }
      readonly cleanup: () => Promise<void>
    }
  | Extract<CloudGenerateImageResult, { readonly ok: false }>

export interface CloudGenerateImageInput {
  readonly prompt: string
  readonly model?: string | undefined
  readonly aspectRatio?: "1:1" | "3:4" | "4:3" | "9:16" | "16:9" | undefined
  readonly size?: "512" | "1K" | "2K" | "4K" | undefined
  readonly count?: number | undefined
  readonly referenceImages?:
    | ReadonlyArray<{
        readonly data: string
        readonly mimeType: "image/png" | "image/jpeg" | "image/webp"
      }>
    | undefined
  readonly cloudAuth?: OpenAgentsStoredAuth | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly homeDir?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly signal?: AbortSignal | undefined
  readonly timeoutMs?: number | undefined
}

export type CloudGenerateImageResult =
  | {
      readonly ok: true
      readonly model: string
      readonly images: ReadonlyArray<{
        readonly b64Json: string
        readonly mimeType: "image/png" | "image/jpeg" | "image/webp"
        readonly revisedPrompt?: string | undefined
      }>
      readonly costUsdMicros: number
      readonly costUsd: string
      readonly balanceUsdMicros?: number | undefined
      readonly balanceUsd?: string | undefined
      readonly requestId?: string | undefined
    }
  | {
      readonly ok: false
      readonly status?: number | undefined
      readonly code: string
      readonly error: string
      readonly requiredUsdMicros?: number | undefined
      readonly balanceUsdMicros?: number | undefined
    }
