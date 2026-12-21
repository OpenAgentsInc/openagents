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
  readonly info?: {
    readonly zdr?: boolean | undefined
    readonly max_ctx?: number | undefined
    readonly capacities?: { readonly max_ctx?: number | undefined } | null | undefined
    readonly capabilities?: {
      readonly strict_tools?: boolean | undefined
      readonly structural_tag?: boolean | undefined
      readonly responses_store?: boolean | undefined
      readonly responses_compact?: boolean | undefined
      readonly max_new_tokens_zero?: boolean | undefined
      readonly external_corpus?: boolean | undefined
    } | null | undefined
  } | null | undefined
}

export interface ProviderCloudRuntimeCapabilities {
  readonly cloudEnabled: boolean
  readonly isApprovedOpenAgentsPsionicCloudUrl: (url: string) => boolean
  readonly buildOpenAgentsCloudEndpoint: (cloudAuth: any, modelId: string, env?: Readonly<Record<string, string | undefined>>) => any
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

export interface ProviderRuntimeBindings {
  readonly appName: string
  readonly appVersion: string
  readonly cloud: ProviderCloudRuntimeCapabilities
  readonly assertLocalPsionicEndpointUrl: (
    url: string,
    options?: { readonly context?: string | undefined; readonly enforceLocalOnly?: boolean | undefined }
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

const defaultCloud: ProviderCloudRuntimeCapabilities = {
  cloudEnabled: false,
  isApprovedOpenAgentsPsionicCloudUrl: () => false,
  buildOpenAgentsCloudEndpoint: () => {
    throw new Error("Cloud provider runtime not registered")
  },
  isOpenCodeInferenceUrl: () => false,
  parseAnthropicSsePayload: () => undefined,
  isVisionCapableEndpoint: () => false,
  serializeVisionOpenAiMessages: () => [],
  serializeAnthropicSystemBlocks: (s) => s,
  serializeAnthropicMessages: () => [],
  parseAnthropicNonStreamingResponse: () => {
    throw new Error("Anthropic non-streaming parser not registered")
  },
  buildAnthropicRequestSpec: () => {
    throw new Error("Anthropic request builder not registered")
  },
  applyCloudPsionicWireHeaders: () => {},
  resolveCloudOpenAiReasoningEffort: () => undefined,
  refreshOpenAgentsAccessToken: async () => undefined
}

let activeBindings: ProviderRuntimeBindings = {
  appName: "Psionic Code",
  appVersion: "0.0.0",
  cloud: defaultCloud,
  assertLocalPsionicEndpointUrl: (url) => url.trim(),
  isForbiddenCloudEndpointUrl: (url) => !isStrictLoopbackUrl(url.trim()),
  isCloudEndpointBlockedError: () => false,
  makeBlockedEndpointError: (url, reason, message) => new Error(message ?? `Blocked endpoint ${url} (${reason})`),
  normalizePsionicProbeCacheKey: (baseUrl) => baseUrl.trim().replace(/\/+$/, "").replace(/\/v1$/i, "").toLowerCase(),
  getCachedPsionicServerInfo: () => undefined,
  probePsionicServerInfo: async () => undefined,
  probeServerInfoEndpoints: async () => undefined,
  probePsionicHealthGenerate: async () => ({ state: "unsupported", guidance: "", elapsedMs: 0 }),
  readStoredStrictToolsPreference: () => undefined
}

export function registerProviderRuntimeBindings(
  patch: Partial<ProviderRuntimeBindings>
): void {
  const next = Object.defineProperties(
    {},
    Object.getOwnPropertyDescriptors(activeBindings)
  ) as ProviderRuntimeBindings
  Object.defineProperties(next, Object.getOwnPropertyDescriptors(patch))
  activeBindings = next
}

export function getProviderRuntimeBindings(): ProviderRuntimeBindings {
  return activeBindings
}
