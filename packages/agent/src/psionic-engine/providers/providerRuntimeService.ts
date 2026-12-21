import { makeLocationNode } from "@openagentsinc/shared/effect"
import * as Context from "effect/Context"
import * as Layer from "effect/Layer"
import { isStrictLoopbackUrl } from "../../protocol/loopback.ts"
import type { ProbedServerInfoSummary } from "../responses/index.ts"

export interface PsionicHealthGenerateResultLike {
  readonly state: "healthy" | "busy" | "wedged" | "unsupported" | "unhealthy"
  readonly guidance: string
  readonly elapsedMs: number
  readonly httpStatus?: number | undefined
}

export interface CachedLocalPsionicInfoLike {
  readonly source?: string | undefined
  readonly info?:
    | {
        readonly zdr?: boolean | undefined
        readonly max_ctx?: number | undefined
        readonly capacities?: { readonly max_ctx?: number | undefined } | null | undefined
        readonly capabilities?:
          | {
              readonly strict_tools?: boolean | undefined
              readonly structural_tag?: boolean | undefined
              readonly responses_store?: boolean | undefined
              readonly responses_compact?: boolean | undefined
              readonly max_new_tokens_zero?: boolean | undefined
              readonly external_corpus?: boolean | undefined
            }
          | null
          | undefined
      }
    | null
    | undefined
}

export interface ProviderCloudRuntimeCapabilities {
  readonly cloudEnabled: boolean
  readonly isApprovedOpenAgentsPsionicCloudUrl: (url: string) => boolean
  readonly buildOpenAgentsCloudEndpoint: (
    cloudAuth: any,
    modelId: string,
    env?: Readonly<Record<string, string | undefined>>
  ) => any
  readonly isOpenCodeInferenceUrl: (url: string) => boolean
  readonly parseAnthropicSsePayload: (rawJson: unknown) => any
  readonly isVisionCapableEndpoint: (ep: any) => boolean
  readonly serializeVisionOpenAiMessages: (...args: Array<any>) => any
  readonly serializeAnthropicSystemBlocks: (systemPrompt: string) => any
  readonly serializeAnthropicMessages: (...args: Array<any>) => any
  readonly parseAnthropicNonStreamingResponse: (...args: Array<any>) => any
  readonly buildAnthropicRequestSpec: (input: any) => any
  readonly applyCloudPsionicWireHeaders: (headers: Headers, endpoint: any) => void
  readonly resolveCloudOpenAiReasoningEffort: (...args: Array<any>) => any
  readonly refreshOpenAgentsAccessToken: (fetchImpl: typeof fetch) => Promise<any>
}

export interface ProviderRuntimeAdapter {
  readonly appName: string
  readonly appVersion: string
  readonly cloud: ProviderCloudRuntimeCapabilities
  readonly assertLocalPsionicEndpointUrl: (
    url: string,
    options?: {
      readonly context?: string | undefined
      readonly enforceLocalOnly?: boolean | undefined
    }
  ) => string
  readonly isForbiddenCloudEndpointUrl: (url: string) => boolean
  readonly isCloudEndpointBlockedError: (err: unknown) => boolean
  readonly makeBlockedEndpointError: (url: string, reason: string, message?: string) => Error
  readonly normalizePsionicProbeCacheKey: (baseUrl: string) => string
  readonly getCachedPsionicServerInfo: (baseUrl: string) => CachedLocalPsionicInfoLike | undefined
  readonly probePsionicServerInfo: (
    baseUrl: string,
    options?: Record<string, unknown>
  ) => Promise<CachedLocalPsionicInfoLike | undefined>
  readonly probeServerInfoEndpoints: (
    baseUrl: string,
    options?: Record<string, unknown>
  ) => Promise<ProbedServerInfoSummary | undefined>
  readonly probePsionicHealthGenerate: (
    baseUrl: string,
    options?: Record<string, unknown>
  ) => Promise<PsionicHealthGenerateResultLike>
  readonly readStoredStrictToolsPreference: (homeDir?: string) => boolean | undefined
}

const LOCAL_ONLY_CLOUD_CAPABILITIES: ProviderCloudRuntimeCapabilities = Object.freeze({
  cloudEnabled: false,
  isApprovedOpenAgentsPsionicCloudUrl: () => false,
  buildOpenAgentsCloudEndpoint: () => {
    throw new Error("Cloud provider runtime is disabled in local-only mode")
  },
  isOpenCodeInferenceUrl: () => false,
  parseAnthropicSsePayload: () => undefined,
  isVisionCapableEndpoint: () => false,
  serializeVisionOpenAiMessages: () => [],
  serializeAnthropicSystemBlocks: (s: string) => s,
  serializeAnthropicMessages: () => [],
  parseAnthropicNonStreamingResponse: () => {
    throw new Error("Anthropic non-streaming parser is disabled in local-only mode")
  },
  buildAnthropicRequestSpec: () => {
    throw new Error("Anthropic request builder is disabled in local-only mode")
  },
  applyCloudPsionicWireHeaders: () => {},
  resolveCloudOpenAiReasoningEffort: () => undefined,
  refreshOpenAgentsAccessToken: async () => undefined
})

export const LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER: ProviderRuntimeAdapter = Object.freeze({
  appName: "Psionic Code",
  appVersion: "0.0.0",
  cloud: LOCAL_ONLY_CLOUD_CAPABILITIES,
  assertLocalPsionicEndpointUrl: (url: string) => url.trim(),
  isForbiddenCloudEndpointUrl: (url: string) => !isStrictLoopbackUrl(url.trim()),
  isCloudEndpointBlockedError: () => false,
  makeBlockedEndpointError: (url: string, reason: string, message?: string) =>
    new Error(message ?? `Blocked endpoint ${url} (${reason})`),
  normalizePsionicProbeCacheKey: (baseUrl: string) =>
    baseUrl.trim().replace(/\/+$/, "").replace(/\/v1$/i, "").toLowerCase(),
  getCachedPsionicServerInfo: () => undefined,
  probePsionicServerInfo: async () => undefined,
  probeServerInfoEndpoints: async () => undefined,
  probePsionicHealthGenerate: async () => ({
    state: "unsupported" as const,
    guidance: "",
    elapsedMs: 0
  }),
  readStoredStrictToolsPreference: () => undefined
})

export class ProviderRuntimeService extends Context.Service<
  ProviderRuntimeService,
  ProviderRuntimeAdapter
>()("@openagentsinc/agent/psionic-engine/ProviderRuntimeService") {}

export const ProviderRuntimeDefaultLayer = Layer.succeed(
  ProviderRuntimeService,
  LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER
)

export const ProviderRuntimeServiceNode = makeLocationNode({
  service: ProviderRuntimeService,
  layer: ProviderRuntimeDefaultLayer,
  deps: []
})
