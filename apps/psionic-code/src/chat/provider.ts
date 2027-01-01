import os from "node:os"
import * as Effect from "effect/Effect"
import {
  ChatEndpoint, ChatProviderError, ChatWireProtocol, ExecutionMode, FLAGSHIP_PSIONIC_PROBES, OPENAGENTS_HELIUM_MODEL_ID, OPENAGENTS_PQ4A_CONFIDENTIAL_MODEL_ID, OPENAGENTS_PQ4A_MODEL_ID, bindProviderRuntime, ensureV1BaseUrl, isSupportedLocalMistral5NanoModel, isSupportedLocalModel, isSupportedLocalMuseGlimmerModel, isSupportedLocalPq4aModel, isSupportedLocalZeratulModel, matchCatalogModel, optionToEndpoint, readEnv, resolveKnownCloudModel, type AvailableModelOption, type ProviderRuntimeAdapter, type ResolveEndpointOptions
} from "@openagentsinc/agent/psionic-engine/providers/index.ts"
import { isLocalRuntimeStoppedByUserFence } from "@openagentsinc/agent/sidecars/localModelQuickstartHelpers.ts"
import { cloudCapabilities } from "#capabilities/cloud"
import type { OpenAgentsStoredAuth } from "../auth/openagentsAuth.ts"
import { isExperimentalMistral5NanoEnabled, isExperimentalMuseGlimmerEnabled } from "../features.ts"
import { CloudEndpointBlockedError, assertLocalPsionicEndpointUrl, isForbiddenCloudEndpointUrl } from "../runtime/localInferenceGuard.ts"
import { isStrictLoopbackUrl } from "../runtime/loopback.ts"
import { resolveNetworkFetch } from "../runtime/network.ts"
import { PSIONIC_CODE_NAME, PSIONIC_CODE_VERSION } from "../version.ts"
import {
  discoverInstalledLocalPsionicModels, ensureLocalPsionicServer, ensureZeratulStackReady, getCachedPsionicServerInfo, inspectInstalledPq4aLoraCheckpoint, isPq4aLoraPath, localPsionicProviderName, normalizePsionicProbeCacheKey, probeLocalPsionicPq4aContention, probePsionicHealthGenerate, probePsionicServerInfo, probePsionicServerProps
} from "./localPsionic.ts"
import { CURRENT_MODEL_DEFAULT_EPOCH, readStoredPreferences, resolveEffectiveStoredModelPreference, saveStoredPreferences } from "./preferences.ts"
import { probeServerInfoEndpoints } from "./responsesWire.ts"
import { sanitizeMessagesForCloudEgress, sanitizeWorkspaceSnippetsForCloudEgress } from "../systemone/secretRedaction.ts"

export const psionicCodeProviderRuntime: ProviderRuntimeAdapter =
  Object.freeze<ProviderRuntimeAdapter>({
    appName: PSIONIC_CODE_NAME,
    appVersion: PSIONIC_CODE_VERSION,
    get cloud() {
      return cloudCapabilities
    },
    assertLocalPsionicEndpointUrl: (url, opts) => assertLocalPsionicEndpointUrl(url, opts),
    isForbiddenCloudEndpointUrl: (url) => isForbiddenCloudEndpointUrl(url),
    isCloudEndpointBlockedError: (err) => err instanceof CloudEndpointBlockedError,
    makeBlockedEndpointError: (url, reason, message) =>
      new CloudEndpointBlockedError(
        url,
        reason as "non-loopback-inference" | "forbidden-cloud-host",
        message
      ),
    normalizePsionicProbeCacheKey: (baseUrl) => normalizePsionicProbeCacheKey(baseUrl),
    getCachedPsionicServerInfo: (baseUrl) => getCachedPsionicServerInfo(baseUrl),
    probePsionicServerInfo: (url, opts) => probePsionicServerInfo(url, opts as any),
    probeServerInfoEndpoints: (url, opts) => probeServerInfoEndpoints(url, opts as any),
    probePsionicHealthGenerate: (url, opts) => probePsionicHealthGenerate(url, opts as any),
    readStoredStrictToolsPreference: (homeDir) => readStoredPreferences(homeDir)?.strictTools
  })

const boundProviderRuntime = bindProviderRuntime(psionicCodeProviderRuntime)

export const {
  shouldNegotiatePsionicWireV2, probeOpenAiModels, hasNegativeEndpointServerInfoCache, getCachedEndpointServerInfo, probeEndpointServerInfo, parseSseDataPayload, isVisionCapableEndpoint, buildDefaultSystemPrompt, buildOpenAgentsCloudEndpoint, markStrictToolsUnsupportedForEndpoint, buildResponsesChainCacheKey, clearResponsesChainStateForSession, supportsResponsesStoreEndpoint, supportsResponsesCompactEndpoint, serializeAnthropicSystemBlocks, serializeAnthropicMessages, resolveLocalPsionicFallbackEndpoints, buildSessionRetryOptions, parseNonStreamingCompletionResponse, recordProviderCacheTelemetry, getEndpointCacheTelemetry, serializeOpenAiMessages, isPsionicStrictToolsOptedOut, supportsStrictToolsEndpoint, supportsStructuralTagEndpoint, buildPsionicPrewarmKey, markPsionicPrefixWarmed, waitForActiveAgentToolStreamEnd, isPsionicPrefixWarmed, supportsMaxNewTokensZeroPrefixSeed, seedPsionicPromptPrefix, prewarmPsionicQwen4Prefix
} = boundProviderRuntime

export const buildProviderRequestSpec: typeof boundProviderRuntime.buildProviderRequestSpec = (
  endpoint, messages, tools, toolChoice, reasoningEffort, workspaceSnippets, stream, sessionId, recoveryMode, maxOutputTokens, extraOptions
) => boundProviderRuntime.buildProviderRequestSpec(endpoint, sanitizeMessagesForCloudEgress(endpoint, messages), tools, toolChoice, reasoningEffort, sanitizeWorkspaceSnippetsForCloudEgress(endpoint, workspaceSnippets), stream, sessionId, recoveryMode, maxOutputTokens, extraOptions)

export const requestNonStreamingChatTurnAsync: typeof boundProviderRuntime.requestNonStreamingChatTurnAsync =
  (endpoint, messages, options) => boundProviderRuntime.requestNonStreamingChatTurnAsync(endpoint, sanitizeMessagesForCloudEgress(endpoint, messages), options)

export const requestNonStreamingChatTurn: typeof boundProviderRuntime.requestNonStreamingChatTurn =
  (endpoint, messages, options) => boundProviderRuntime.requestNonStreamingChatTurn(endpoint, sanitizeMessagesForCloudEgress(endpoint, messages), options)

export const iterateSseEvents: typeof boundProviderRuntime.iterateSseEvents = (
  initialEndpoint, messages, tools, toolChoice, reasoningEffort, workspaceSnippets, signal, fetchImpl, retryOptions, sessionId, runEffect, recoveryMode, extraSpecOptions
) => boundProviderRuntime.iterateSseEvents(initialEndpoint, sanitizeMessagesForCloudEgress(initialEndpoint, messages), tools, toolChoice, reasoningEffort, sanitizeWorkspaceSnippetsForCloudEgress(initialEndpoint, workspaceSnippets), signal, fetchImpl, retryOptions, sessionId, runEffect, recoveryMode, extraSpecOptions)

export const streamChatTurn: typeof boundProviderRuntime.streamChatTurn = (endpoint, messages, options) =>
  boundProviderRuntime.streamChatTurn(
    endpoint,
    sanitizeMessagesForCloudEgress(endpoint, messages),
    options?.workspaceSnippets !== undefined
      ? { ...options, workspaceSnippets: sanitizeWorkspaceSnippetsForCloudEgress(endpoint, options.workspaceSnippets) }
      : options
  )

export * from "@openagentsinc/agent/psionic-engine/providers/index.ts"
export { probeServerInfoEndpoints }
export interface ResolvedChatSelection {
  readonly mode: ExecutionMode
  readonly endpoint: ChatEndpoint
  readonly catalog: ReadonlyArray<AvailableModelOption>
  readonly cloudAuth?: OpenAgentsStoredAuth | undefined
}

export interface DiscoveredCatalog {
  readonly models: ReadonlyArray<AvailableModelOption>
  readonly cloudAuth?: OpenAgentsStoredAuth | undefined
}
export const PSIONIC_ZERATUL_MODEL_ID = "psionic/zeratul" as const
export const PSIONIC_ZERATUL_PICKER_LABEL = "Zeratul · PQ4A + Zealot" as const
export const PSIONIC_ZERATUL_ALIASES = [
  "zeratul",
  "psionic/zeratul",
  "agent/zeratul"
] as const

export const OPENAGENTS_FULL_CATALOG_ADMIN_EMAIL = "chris@openagents.com" as const
export function isOpenAgentsFullCatalogAdmin(
  cloudAuth: { readonly email?: string | undefined } | null | undefined
): boolean {
  return (cloudAuth?.email ?? "").trim().toLowerCase() === OPENAGENTS_FULL_CATALOG_ADMIN_EMAIL
}
export function isPubliclyVisibleModelOption(model: {
  readonly id: string
  readonly provider?: string | undefined
  readonly userConfigured?: boolean | undefined
}): boolean {
  if (model.userConfigured === true) {
    return true
  }
  const lower = model.id.trim().toLowerCase()
  return (
    lower === PSIONIC_ZERATUL_MODEL_ID ||
    lower === "local/pq4a" ||
    lower === "local/mistral-5-nano" ||
    lower === "local/muse-glimmer-1.5" ||
    lower === OPENAGENTS_HELIUM_MODEL_ID ||
    isSupportedLocalZeratulModel(lower) ||
    isSupportedLocalPq4aModel(lower) ||
    isSupportedLocalMistral5NanoModel(lower) ||
    isSupportedLocalMuseGlimmerModel(lower)
  )
}
export function filterModelsForUserVisibility(
  models: ReadonlyArray<AvailableModelOption>,
  cloudAuth: { readonly email?: string | undefined } | null | undefined
): ReadonlyArray<AvailableModelOption> {
  if (isOpenAgentsFullCatalogAdmin(cloudAuth)) {
    return models
  }
  return models.filter((m) => isPubliclyVisibleModelOption(m))
}
export async function discoverAvailableModelsDetailed(
  options: ResolveEndpointOptions = {}
): Promise<DiscoveredCatalog> {
  const mode: ExecutionMode = cloudCapabilities.cloudEnabled ? (options.mode ?? "auto") : "local"
  const env = options.env ?? process.env
  const homeDir = options.homeDir ?? os.homedir()
  const fetchImpl = options.fetchImpl ?? resolveNetworkFetch(env)
  const includeLocal = mode !== "cloud"
  const includeCloud = cloudCapabilities.cloudEnabled && mode !== "local"
  const catalog: Array<AvailableModelOption> = []
  const installedLocalSpecs = includeLocal
    ? discoverInstalledLocalPsionicModels(homeDir, env as NodeJS.ProcessEnv)
    : []
  const installedPq4aSpec = installedLocalSpecs.find((s) => s.id === "local/pq4a")
  if (includeLocal) {
    const activeProbes = FLAGSHIP_PSIONIC_PROBES.filter((probe) => {
      if (probe.id === "local/mistral-5-nano") return isExperimentalMistral5NanoEnabled(env)
      if (probe.id === "local/muse-glimmer-1.5") return isExperimentalMuseGlimmerEnabled(env)
      return true
    })
    const flagshipResults = await Promise.all(
      activeProbes.map(async (probe) => {
        const models = await probeOpenAiModels(probe.baseUrl, undefined, fetchImpl, 900)
        const props =
          models.length > 0 ? await probePsionicServerProps(probe.port, fetchImpl, 500) : undefined
        return { probe, models, props }
      })
    )
    for (const { probe, models, props } of flagshipResults) {
      for (const m of models) {
        const resolvedContextLimit = props?.contextWindowTokens ?? m.contextLimit
        const cachedSummary = getCachedEndpointServerInfo(probe.baseUrl)
        const pq4aActive =
          probe.provider === "psionic-pq4a" && isPq4aLoraPath(props?.activeLoraPath)
        const activeCkpt =
          pq4aActive && props?.activeLoraPath
            ? inspectInstalledPq4aLoraCheckpoint(props.activeLoraPath)
            : undefined
        const mergedAliases = [
          ...(m.aliases ?? []),
          ...(probe.aliases ?? []),
          ...(m.id && m.id !== probe.id ? [m.id] : []),
          ...(probe.id === "local/pq4a" ? ["local/psionic-qwen4-35b-a3b"] : [])
        ]
        if (probe.id === "local/pq4a" && !catalog.some((c) => c.id === PSIONIC_ZERATUL_MODEL_ID)) {
          catalog.push({
            id: PSIONIC_ZERATUL_MODEL_ID, label: PSIONIC_ZERATUL_PICKER_LABEL, provider: "psionic-local", protocol: "openai", baseUrl: probe.baseUrl, executionStrategy: "zeratul-crafted", status: "live",
            ...(resolvedContextLimit !== undefined ? { contextLimit: resolvedContextLimit } : {}),
            ...(props?.maxSlots !== undefined ? { maxSlots: props.maxSlots } : {}),
            ...(cachedSummary?.capabilities !== undefined ? { capabilities: cachedSummary.capabilities } : {}),
            aliases: [...PSIONIC_ZERATUL_ALIASES],
            ...(installedPq4aSpec !== undefined ? { localPsionic: installedPq4aSpec } : {})
          })
        }
        catalog.push({
          id: probe.id,
          label: pq4aActive
            ? activeCkpt?.status === "previous-supported"
              ? "PQ4A 1214 — Psionic Qwen 4 Abliterated (Local · v24_L11_24)"
              : "PQ4A 1217 — Psionic Qwen 4 Abliterated (Local · v35_L11_24)"
            : probe.label,
          provider: probe.provider,
          protocol: "openai",
          baseUrl: probe.baseUrl,
          ...(probe.id === "local/pq4a" ? { executionStrategy: "kv-append" as const } : {}),
          status: "live",
          ...(resolvedContextLimit !== undefined ? { contextLimit: resolvedContextLimit } : {}),
          ...(props?.maxSlots !== undefined ? { maxSlots: props.maxSlots } : {}),
          ...(cachedSummary?.capabilities !== undefined
            ? { capabilities: cachedSummary.capabilities }
            : {}),
          aliases: Array.from(new Set(mergedAliases))
        })
      }
    }
  }
  let cloudAuth: OpenAgentsStoredAuth | undefined
  if (cloudCapabilities.cloudEnabled) {
    const cloudDiscovered = await cloudCapabilities.discoverCloudAndCustomModels({
      includeLocal,
      includeCloud,
      env,
      homeDir,
      fetchImpl,
      probeOpenAiModels
    })
    cloudAuth = cloudDiscovered.cloudAuth
    catalog.push(...cloudDiscovered.models)
  }
  if (includeLocal) {
    for (const spec of installedLocalSpecs) {
      const targetUrl = `http://127.0.0.1:${spec.port}/v1`
      const providerName = localPsionicProviderName(spec.kind)
      if (catalog.some((c) => c.baseUrl === targetUrl && c.provider === providerName)) continue
      const specAliases =
        spec.kind === "nemochonk"
          ? [
              "mistral-5-nano",
              "mistral-5-0-nano",
              "nemochonk",
              "nemochonk-nano",
              "local/nemochonk-nano",
              "local/psionic-nemochonk"
            ]
          : spec.kind === "glimmer"
            ? [
                "muse-glimmer-1.5",
                "muse-glimmer-15",
                "muse-glimmer",
                "glimmer-1.5",
                "glimmer",
                "local/glimmer",
                "local/psionic-glimmer"
              ]
            : [
                "pq4a-local",
                "local/psionic-pq4a",
                "local/psionic-qwen4-abliterated",
                "local/psionic-qwen4-35b-a3b",
                "pq4a",
                "qwen4-35b-a3b"
              ]
      if (spec.kind === "pq4a" && !catalog.some((c) => c.id === PSIONIC_ZERATUL_MODEL_ID)) {
        catalog.push({
          id: PSIONIC_ZERATUL_MODEL_ID,
          label: `${PSIONIC_ZERATUL_PICKER_LABEL} (Local)`,
          provider: "psionic-local",
          protocol: "openai",
          baseUrl: targetUrl,
          executionStrategy: "zeratul-crafted",
          status: "local-installed",
          aliases: [...PSIONIC_ZERATUL_ALIASES],
          localPsionic: spec
        })
      }
      catalog.push({
        id: spec.id,
        label: spec.label,
        provider: providerName,
        protocol: "openai",
        baseUrl: targetUrl,
        ...(spec.kind === "pq4a" ? { executionStrategy: "kv-append" as const } : {}),
        status: "local-installed",
        aliases: specAliases,
        localPsionic: spec
      })
    }
    const pq4aIdx = catalog.findIndex((c) => c.id === "local/pq4a")
    const firstSiblingIdx = catalog.findIndex(
      (c) => c.id === "local/mistral-5-nano" || c.id === "local/muse-glimmer-1.5"
    )
    if (pq4aIdx > firstSiblingIdx && firstSiblingIdx >= 0) {
      const [pq4aOpt] = catalog.splice(pq4aIdx, 1)
      if (pq4aOpt) catalog.splice(firstSiblingIdx, 0, pq4aOpt)
    }
    if (cloudCapabilities.cloudEnabled && isOpenAgentsFullCatalogAdmin(cloudAuth)) {
      catalog.push(
        ...(await cloudCapabilities.probeThirdPartyLocalServers(fetchImpl, probeOpenAiModels))
      )
    }
  }
  return { models: [...filterModelsForUserVisibility(catalog, cloudAuth)], cloudAuth }
}
export async function discoverAvailableModels(
  options: ResolveEndpointOptions = {}
): Promise<ReadonlyArray<AvailableModelOption>> {
  return (await discoverAvailableModelsDetailed(options)).models
}
export function withDownloadableLocalModelsForPicker(
  models: ReadonlyArray<AvailableModelOption>,
  options: {
    readonly homeDir?: string | undefined
    readonly env?: NodeJS.ProcessEnv | undefined
    readonly cloudAuth?: OpenAgentsStoredAuth | undefined
  } = {}
): ReadonlyArray<AvailableModelOption> {
  const homeDir = options.homeDir ?? os.homedir()
  const env = options.env ?? process.env
  const out = [...models]
  const installedSpecs = discoverInstalledLocalPsionicModels(homeDir, env)
  const hasLocalEntry = (canonicalId: string, port: number, provider: string): boolean =>
    out.some(
      (m) =>
        m.id.trim().toLowerCase() === canonicalId ||
        (m.provider === provider && m.baseUrl === `http://127.0.0.1:${port}/v1`) ||
        (canonicalId === "local/pq4a" && isSupportedLocalPq4aModel(m.id)) ||
        (canonicalId === "local/mistral-5-nano" && isSupportedLocalMistral5NanoModel(m.id)) ||
        (canonicalId === "local/muse-glimmer-1.5" && isSupportedLocalMuseGlimmerModel(m.id))
    )
  const hasZeratulEntry = out.some(
    (m) => m.id.trim().toLowerCase() === PSIONIC_ZERATUL_MODEL_ID || isSupportedLocalZeratulModel(m.id)
  )
  const livePq4aEntry = out.find(
    (m) => m.status === "live" && (m.id === "local/pq4a" || m.provider === "psionic-pq4a")
  )
  const installedPq4aForPicker = installedSpecs.find((s) => s.id === "local/pq4a")
  if (!hasZeratulEntry) {
    if (livePq4aEntry) {
      out.unshift({
        id: PSIONIC_ZERATUL_MODEL_ID, label: PSIONIC_ZERATUL_PICKER_LABEL, provider: "psionic-local", protocol: "openai", baseUrl: livePq4aEntry.baseUrl, executionStrategy: "zeratul-crafted", status: "live",
        ...(livePq4aEntry.contextLimit !== undefined ? { contextLimit: livePq4aEntry.contextLimit } : {}),
        ...(livePq4aEntry.maxSlots !== undefined ? { maxSlots: livePq4aEntry.maxSlots } : {}),
        aliases: [...PSIONIC_ZERATUL_ALIASES],
        ...(installedPq4aForPicker ? { localPsionic: installedPq4aForPicker } : {})
      })
    } else if (installedPq4aForPicker) {
      out.unshift({
        id: PSIONIC_ZERATUL_MODEL_ID, label: `${PSIONIC_ZERATUL_PICKER_LABEL} (Local)`, provider: "psionic-local", protocol: "openai", baseUrl: "http://127.0.0.1:8093/v1", executionStrategy: "zeratul-crafted", status: "local-installed", aliases: [...PSIONIC_ZERATUL_ALIASES], localPsionic: installedPq4aForPicker
      })
    } else {
      out.unshift({
        id: PSIONIC_ZERATUL_MODEL_ID, label: `${PSIONIC_ZERATUL_PICKER_LABEL} (Local · download in /models)`, provider: "psionic-local", protocol: "openai", baseUrl: "http://127.0.0.1:8093/v1", executionStrategy: "zeratul-crafted", status: "not-installed", aliases: [...PSIONIC_ZERATUL_ALIASES]
      })
    }
  }
  if (!hasLocalEntry("local/pq4a", 8093, "psionic-pq4a")) {
    const installedPq4a = installedSpecs.find((s) => s.id === "local/pq4a")
    if (installedPq4a) {
      out.push({
        id: "local/pq4a",
        label: installedPq4a.label,
        provider: "psionic-pq4a",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:8093/v1",
        status: "local-installed",
        aliases: [
          "pq4a-local",
          "local/psionic-pq4a",
          "local/psionic-qwen4-abliterated",
          "pq4a",
          "qwen4-35b-a3b"
        ],
        localPsionic: installedPq4a
      })
    } else {
      out.push({
        id: "local/pq4a",
        label: "PQ4A 1217 — Psionic Qwen 4 Abliterated (Local · download in /models)",
        provider: "psionic-pq4a",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:8093/v1",
        status: "not-installed",
        aliases: [
          "pq4a-local",
          "local/psionic-pq4a",
          "local/psionic-qwen4-abliterated",
          "pq4a",
          "qwen4-35b-a3b"
        ]
      })
    }
  }
  if (
    isExperimentalMistral5NanoEnabled(env) &&
    !hasLocalEntry("local/mistral-5-nano", 8095, "psionic-nemochonk")
  ) {
    const installedNano = installedSpecs.find((s) => s.id === "local/mistral-5-nano")
    const nemoBackend =
      process.platform === "linux"
        ? "Local CUDA"
        : process.platform === "win32"
          ? "Local GPU"
          : "Local Metal"
    if (installedNano) {
      out.push({
        id: "local/mistral-5-nano",
        label: installedNano.label,
        provider: "psionic-nemochonk",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:8095/v1",
        status: "local-installed",
        aliases: [
          "mistral-5-nano",
          "mistral-5-0-nano",
          "nemochonk",
          "nemochonk-nano",
          "local/nemochonk-nano",
          "local/psionic-nemochonk"
        ],
        localPsionic: installedNano
      })
    } else {
      out.push({
        id: "local/mistral-5-nano",
        label: `Mistral 5 Nano — NemoChonk 95B-A7B (${nemoBackend} · download in /models)`,
        provider: "psionic-nemochonk",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:8095/v1",
        status: "not-installed",
        aliases: [
          "mistral-5-nano",
          "mistral-5-0-nano",
          "nemochonk",
          "nemochonk-nano",
          "local/nemochonk-nano",
          "local/psionic-nemochonk"
        ]
      })
    }
  }
  if (
    isExperimentalMuseGlimmerEnabled(env) &&
    !hasLocalEntry("local/muse-glimmer-1.5", 8096, "psionic-glimmer")
  ) {
    const installedGlimmer = installedSpecs.find((s) => s.id === "local/muse-glimmer-1.5")
    const glimmerBackend =
      process.platform === "linux"
        ? "Local CUDA"
        : process.platform === "win32"
          ? "Local GPU"
          : "Local Metal"
    if (installedGlimmer) {
      out.push({
        id: "local/muse-glimmer-1.5",
        label: installedGlimmer.label,
        provider: "psionic-glimmer",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:8096/v1",
        status: "local-installed",
        aliases: [
          "muse-glimmer-1.5",
          "muse-glimmer-15",
          "muse-glimmer",
          "glimmer-1.5",
          "glimmer",
          "local/glimmer",
          "local/psionic-glimmer"
        ],
        localPsionic: installedGlimmer
      })
    } else {
      out.push({
        id: "local/muse-glimmer-1.5",
        label: `Muse Glimmer 1.5 — 30B + DFlash2 (${glimmerBackend} · download in /models)`,
        provider: "psionic-glimmer",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:8096/v1",
        status: "not-installed",
        aliases: [
          "muse-glimmer-1.5",
          "muse-glimmer-15",
          "muse-glimmer",
          "glimmer-1.5",
          "glimmer",
          "local/glimmer",
          "local/psionic-glimmer"
        ]
      })
    }
  }
  if (cloudCapabilities.cloudEnabled && !options.cloudAuth) {
    for (const loggedOutModel of cloudCapabilities.getLoggedOutPickerCloudModels(env)) {
      if (!out.some((m) => m.id.trim().toLowerCase() === loggedOutModel.id.toLowerCase())) {
        out.push(loggedOutModel)
      }
    }
  }
  return out
}
/**
 * Zero-network provisional selection used by headless `--max-budget-usd` pre-flight
 * refusal (#15033) so impossible budgets fail locally before opening any network
 * connection (e.g. `/api/v1/models` or `/api/auth/refresh` on `openagents.com`).
 *
 * Returns `undefined` whenever network/local probing is required to know the real
 * endpoint (for example, `mode === "auto"` without an explicit cloud model or URL,
 * or logged-out `--cloud` where the normal error path should run).
 */
export async function resolveOfflinePreflightChatSelection(
  options: ResolveEndpointOptions = {}
): Promise<ResolvedChatSelection | undefined> {
  const env = options.env ?? process.env
  const homeDir = options.homeDir ?? os.homedir()
  const fetchImpl = options.fetchImpl ?? fetch
  const savedPrefs = readStoredPreferences(homeDir)
  const mode: ExecutionMode = cloudCapabilities.cloudEnabled
    ? (options.mode ?? savedPrefs?.mode ?? "auto")
    : "local"
  const explicitUrl =
    options.baseUrl ??
    readEnv(env, "PSIONIC_BASE_URL") ??
    readEnv(env, "OA_PSIONIC_QWEN4_URL") ??
    readEnv(env, "OA_PSIONIC_ERGO_LOCAL_URL") ??
    readEnv(env, "OA_PSIONIC_ERGO_URL")
  if (explicitUrl) {
    const baseUrl = ensureV1BaseUrl(explicitUrl)
    try {
      assertLocalPsionicEndpointUrl(baseUrl, { context: "Explicit inference URL" })
    } catch {
      return undefined
    }
    const apiKey = cloudCapabilities.cloudEnabled
      ? (options.apiKey ??
        readEnv(env, "PSIONIC_API_KEY") ??
        readEnv(env, "OA_PSIONIC_ERGO_API_KEY"))
      : undefined
    const explicitWireApi =
      options.wireApi ??
      (readEnv(env, "PSIONIC_WIRE_API")?.toLowerCase() === "responses"
        ? "responses"
        : undefined)
    const protocol: ChatWireProtocol =
      explicitWireApi === "responses" ? "openai-responses" : "openai"
    const model = options.model ?? readEnv(env, "PSIONIC_MODEL") ?? "psionic-default"
    return {
      mode,
      endpoint: {
        provider: "psionic",
        protocol,
        baseUrl,
        model,
        ...(apiKey ? { apiKey } : {})
      },
      catalog: []
    }
  }
  if (!cloudCapabilities.cloudEnabled) {
    return undefined
  }
  const applyStrategy = (sel: ResolvedChatSelection): ResolvedChatSelection =>
    options.executionStrategy !== undefined &&
    sel.endpoint.executionStrategy !== options.executionStrategy
      ? {
          ...sel,
          endpoint: { ...sel.endpoint, executionStrategy: options.executionStrategy }
        }
      : sel
  const explicitModel = options.model ?? readEnv(env, "PSIONIC_MODEL")
  const isCloudZeratul =
    mode === "cloud" &&
    explicitModel !== undefined &&
    isSupportedLocalZeratulModel(explicitModel)
  const effectiveExplicitModel = isCloudZeratul
    ? OPENAGENTS_PQ4A_CONFIDENTIAL_MODEL_ID
    : explicitModel
  const isExplicitCloudModel =
    effectiveExplicitModel !== undefined &&
    resolveKnownCloudModel(effectiveExplicitModel) !== undefined
  if (mode !== "cloud" && !(mode !== "local" && isExplicitCloudModel)) {
    return undefined
  }
  const cloudDiscovered = await cloudCapabilities.discoverCloudAndCustomModels({
    includeLocal: false,
    includeCloud: true,
    env,
    homeDir,
    fetchImpl,
    probeOpenAiModels,
    offlineOnly: true
  })
  const cloudAuth = cloudDiscovered.cloudAuth
  const catalog = [...filterModelsForUserVisibility(cloudDiscovered.models, cloudAuth)]
  const rawPreferred =
    effectiveExplicitModel ?? resolveEffectiveStoredModelPreference(savedPrefs)
  const preferredCloudZeratul =
    isCloudZeratul ||
    (mode === "cloud" && rawPreferred !== undefined && isSupportedLocalZeratulModel(rawPreferred))
  const preferredModel = preferredCloudZeratul
    ? OPENAGENTS_PQ4A_CONFIDENTIAL_MODEL_ID
    : rawPreferred
  const withCloudZeratul = (sel: ResolvedChatSelection): ResolvedChatSelection =>
    applyStrategy(
      preferredCloudZeratul
        ? {
            ...sel,
            endpoint: { ...sel.endpoint, executionStrategy: "zeratul-crafted" }
          }
        : sel
    )
  if (preferredModel) {
    const matched = matchCatalogModel(catalog, preferredModel)
    if (matched) {
      return withCloudZeratul({ mode, cloudAuth, endpoint: optionToEndpoint(matched), catalog })
    }
    if (effectiveExplicitModel || preferredCloudZeratul) {
      const targetCloudModel = effectiveExplicitModel ?? preferredModel
      try {
        const explicitCloud = cloudCapabilities.resolveExplicitCloudSelection({
          explicitModel: targetCloudModel,
          mode,
          cloudAuth,
          catalog,
          env
        })
        if (explicitCloud) return withCloudZeratul(explicitCloud)
      } catch {
        return undefined
      }
      const firstLive = catalog.find(
        (c) => c.status !== "local-installed" && c.status !== "not-installed"
      )
      if (firstLive) {
        return withCloudZeratul({
          mode,
          cloudAuth,
          endpoint: { ...optionToEndpoint(firstLive), model: targetCloudModel },
          catalog
        })
      }
    }
  }
  if (mode === "cloud") {
    try {
      const cloudDefault = cloudCapabilities.selectDefaultCloudCatalogEndpoint(catalog, mode)
      if (cloudDefault) {
        return applyStrategy({ mode, cloudAuth, endpoint: cloudDefault, catalog })
      }
    } catch {
      return undefined
    }
  }
  return undefined
}
export type ResolveChatSelectionOptions = ResolveEndpointOptions & {
  readonly preferDefaultZeratul?: boolean | undefined
}
export const resolveChatSelection = (
  options: ResolveChatSelectionOptions = {}
): Effect.Effect<ResolvedChatSelection, ChatProviderError> =>
  Effect.tryPromise({
    try: async (): Promise<ResolvedChatSelection> => {
      const env = options.env ?? process.env
      const noAutoStartLocal = readEnv(env, "PSIONIC_CODE_NO_AUTO_START_LOCAL") === "1"
      const homeDir = options.homeDir ?? os.homedir()
      const fetchImpl = options.fetchImpl ?? fetch
      const savedPrefs = readStoredPreferences(homeDir)
      const mode: ExecutionMode = cloudCapabilities.cloudEnabled
        ? (options.mode ?? savedPrefs?.mode ?? "auto")
        : "local"
      const explicitUrl =
        options.baseUrl ??
        readEnv(env, "PSIONIC_BASE_URL") ??
        readEnv(env, "OA_PSIONIC_QWEN4_URL") ??
        readEnv(env, "OA_PSIONIC_ERGO_LOCAL_URL") ??
        readEnv(env, "OA_PSIONIC_ERGO_URL")
      if (explicitUrl) {
        const baseUrl = ensureV1BaseUrl(explicitUrl)
        assertLocalPsionicEndpointUrl(baseUrl, { context: "Explicit inference URL" })
        const apiKey = cloudCapabilities.cloudEnabled
          ? (options.apiKey ??
            readEnv(env, "PSIONIC_API_KEY") ??
            readEnv(env, "OA_PSIONIC_ERGO_API_KEY"))
          : undefined
        const explicitWireApi =
          options.wireApi ??
          (readEnv(env, "PSIONIC_WIRE_API")?.toLowerCase() === "responses"
            ? "responses"
            : undefined)
        const protocol: ChatWireProtocol =
          explicitWireApi === "responses" ? "openai-responses" : "openai"
        const [probed, serverInfo] = await Promise.all([
          probeOpenAiModels(baseUrl, apiKey, fetchImpl, 2000),
          options.fetchImpl === undefined &&
          isStrictLoopbackUrl(baseUrl) &&
          !isForbiddenCloudEndpointUrl(baseUrl)
            ? probeEndpointServerInfo(baseUrl, apiKey, fetchImpl, 800)
            : Promise.resolve(undefined)
        ])
        const model =
          options.model ?? readEnv(env, "PSIONIC_MODEL") ?? probed[0]?.id ?? "psionic-default"
        const primaryContextLimit = serverInfo?.contextLimit ?? probed[0]?.contextLimit
        const primaryMaxSlots = serverInfo?.maxSlots
        const endpoint: ChatEndpoint = {
          provider: "psionic",
          protocol,
          baseUrl,
          model,
          ...(options.executionStrategy !== undefined
            ? { executionStrategy: options.executionStrategy }
            : {}),
          ...(apiKey ? { apiKey } : {}),
          ...(primaryContextLimit !== undefined ? { contextLimit: primaryContextLimit } : {}),
          ...(primaryMaxSlots !== undefined ? { maxSlots: primaryMaxSlots } : {})
        }
        const catalog: ReadonlyArray<AvailableModelOption> =
          probed.length > 0
            ? probed.map((m) => ({
                id: m.id,
                label: m.label,
                provider: "psionic",
                protocol,
                baseUrl,
                apiKey,
                ...(m.contextLimit !== undefined || serverInfo?.contextLimit !== undefined
                  ? { contextLimit: m.contextLimit ?? serverInfo?.contextLimit }
                  : {}),
                ...(primaryMaxSlots !== undefined ? { maxSlots: primaryMaxSlots } : {}),
                ...(serverInfo?.capabilities !== undefined
                  ? { capabilities: serverInfo.capabilities }
                  : {}),
                status: "live" as const,
                aliases: m.aliases
              }))
            : [
                {
                  id: model,
                  label: model,
                  provider: "psionic",
                  protocol,
                  baseUrl,
                  apiKey,
                  ...(primaryContextLimit !== undefined
                    ? { contextLimit: primaryContextLimit }
                    : {}),
                  ...(primaryMaxSlots !== undefined ? { maxSlots: primaryMaxSlots } : {}),
                  ...(serverInfo?.capabilities !== undefined
                    ? { capabilities: serverInfo.capabilities }
                    : {}),
                  status: "live" as const
                }
              ]
        return { mode, endpoint, catalog }
      }
      const applyRequestedStrategy = (sel: ResolvedChatSelection): ResolvedChatSelection => {
        if (
          options.executionStrategy === undefined ||
          sel.endpoint.executionStrategy === options.executionStrategy
        ) {
          return sel
        }
        return {
          ...sel,
          endpoint: { ...sel.endpoint, executionStrategy: options.executionStrategy }
        }
      }
      const explicitModel = options.model ?? readEnv(env, "PSIONIC_MODEL")
      if (
        cloudCapabilities.cloudEnabled &&
        options.fetchImpl === undefined &&
        mode !== "local" &&
        explicitModel !== undefined &&
        (resolveKnownCloudModel(explicitModel) !== undefined ||
          (mode === "cloud" && isSupportedLocalZeratulModel(explicitModel)))
      ) {
        const fastCloud = await resolveOfflinePreflightChatSelection(options)
        if (fastCloud) {
          if (fastCloud.endpoint.executionStrategy === "zeratul-crafted" && !noAutoStartLocal) {
            void ensureZeratulStackReady({
              homeDir,
              env: env as NodeJS.ProcessEnv,
              autoDownload: true,
              onProgress: options.onProgress
            }).catch(() => undefined)
          }
          return applyRequestedStrategy(fastCloud)
        }
      }
      const { models: catalog, cloudAuth } = await discoverAvailableModelsDetailed({
        ...options,
        mode,
        homeDir
      })
      const savedEffectiveModel =
        options.preferDefaultZeratul === true && !explicitModel && mode !== "cloud"
          ? undefined
          : resolveEffectiveStoredModelPreference(savedPrefs)
      const preferredModel = explicitModel ?? savedEffectiveModel
      if (
        cloudCapabilities.cloudEnabled &&
        mode === "cloud" &&
        preferredModel !== undefined &&
        isSupportedLocalZeratulModel(preferredModel)
      ) {
        options.onProgress?.("Connecting Zeratul to Confidential PQ4A (Cloud TEE)…")
        if (options.fetchImpl === undefined && !noAutoStartLocal) {
          void ensureZeratulStackReady({
            homeDir,
            env: env as NodeJS.ProcessEnv,
            autoDownload: true,
            onProgress: options.onProgress
          }).catch(() => undefined)
        }
        const matchedConf = matchCatalogModel(catalog, OPENAGENTS_PQ4A_CONFIDENTIAL_MODEL_ID)
        if (matchedConf) {
          return {
            mode,
            cloudAuth,
            endpoint: { ...optionToEndpoint(matchedConf), executionStrategy: "zeratul-crafted" },
            catalog
          }
        }
        const explicitConf = cloudCapabilities.resolveExplicitCloudSelection({
          explicitModel: OPENAGENTS_PQ4A_CONFIDENTIAL_MODEL_ID,
          mode,
          cloudAuth,
          catalog,
          env
        })
        if (explicitConf) {
          return {
            ...explicitConf,
            endpoint: { ...explicitConf.endpoint, executionStrategy: "zeratul-crafted" }
          }
        }
      }
      if (options.executionStrategy === "zeratul-crafted" && options.fetchImpl === undefined && !noAutoStartLocal) {
        void ensureZeratulStackReady({
          homeDir,
          env: env as NodeJS.ProcessEnv,
          autoDownload: true,
          onProgress: options.onProgress
        }).catch(() => undefined)
      }
      const migratedLegacyModelPref = !explicitModel && savedPrefs?.model !== undefined && savedEffectiveModel === undefined
      const installedSpecsById = new Map(discoverInstalledLocalPsionicModels(homeDir, env as NodeJS.ProcessEnv).map((s) => [s.id, s]))
      const persistZeratulMigration = (baseUrl: string): void => {
        if (!migratedLegacyModelPref || options.fetchImpl !== undefined) return
        try { saveStoredPreferences({ model: PSIONIC_ZERATUL_MODEL_ID, provider: "psionic-local", baseUrl, modelDefaultEpoch: CURRENT_MODEL_DEFAULT_EPOCH }, homeDir) } catch { /* best-effort */ }
      }
      const tryResolveCloudPq4aFallback = async (
        reason: string,
        fallbackStrategy: "zeratul-crafted" | "kv-append"
      ): Promise<ResolvedChatSelection | undefined> => {
        if (!cloudCapabilities.cloudEnabled || mode === "local") return undefined
        // Automatic non-ZDR fallback uses fast Cloud PQ4A (`openagents/pq4a`) so turns respond in ~1s
        // instead of stalling on saturated confidential TEE nodes (explicit `--zdr` / `openagents/pq4a-confidential` remains fail-closed on TEE).
        const matchedCloudPq4a = matchCatalogModel(catalog, OPENAGENTS_PQ4A_MODEL_ID)
        const hasCloudCreds =
          Boolean(cloudAuth?.accessToken) ||
          Boolean(readEnv(env, "OPENAGENTS_TOKEN")) ||
          Boolean(readEnv(env, "OPENAGENTS_API_KEY"))
        if (!matchedCloudPq4a && !hasCloudCreds) {
          return undefined
        }
        options.onProgress?.(
          `${reason} — falling back to Cloud PQ4A (${OPENAGENTS_PQ4A_MODEL_ID})…`
        )
        if (options.fetchImpl === undefined && !noAutoStartLocal) {
          void ensureZeratulStackReady({
            homeDir,
            env: env as NodeJS.ProcessEnv,
            autoDownload: true,
            onProgress: options.onProgress
          }).catch(() => undefined)
        }
        if (matchedCloudPq4a) {
          return applyRequestedStrategy({
            mode,
            cloudAuth,
            endpoint: {
              ...optionToEndpoint(matchedCloudPq4a),
              model: OPENAGENTS_PQ4A_MODEL_ID,
              executionStrategy: fallbackStrategy
            },
            catalog
          })
        }
        try {
          const explicitCloudPq4a = cloudCapabilities.resolveExplicitCloudSelection({
            explicitModel: OPENAGENTS_PQ4A_MODEL_ID,
            mode,
            cloudAuth,
            catalog,
            env
          })
          if (explicitCloudPq4a) {
            return applyRequestedStrategy({
              ...explicitCloudPq4a,
              endpoint: {
                ...explicitCloudPq4a.endpoint,
                model: OPENAGENTS_PQ4A_MODEL_ID,
                executionStrategy: fallbackStrategy
              }
            })
          }
        } catch {
          return undefined
        }
        return undefined
      }
      const awaitWithGrace = async (
        promise: Promise<unknown> | undefined,
        graceMs: number,
      ): Promise<void> => {
        if (!promise) return
        let timer: ReturnType<typeof setTimeout> | undefined
        try {
          await Promise.race([
            promise,
            new Promise<void>((resolve) => {
              timer = setTimeout(resolve, graceMs)
              timer.unref?.()
            }),
          ])
        } finally {
          if (timer !== undefined) clearTimeout(timer)
        }
      }
      const bootAndReturn = async (matched: AvailableModelOption): Promise<ResolvedChatSelection> => {
        const isZeratulTarget = matched.id === PSIONIC_ZERATUL_MODEL_ID || isSupportedLocalZeratulModel(matched.id)
        const isPq4aFamily = isZeratulTarget || matched.id === "local/pq4a" || matched.provider === "psionic-pq4a" || matched.localPsionic?.kind === "pq4a"
        const fallbackStrategy: "zeratul-crafted" | "kv-append" = isZeratulTarget ? "zeratul-crafted" : "kv-append"
        const localSpec = matched.localPsionic ?? (options.fetchImpl === undefined && (isZeratulTarget || matched.provider === "psionic-local" || matched.provider === "psionic-pq4a" || matched.provider === "psionic-nemochonk" || matched.provider === "psionic-glimmer") ? installedSpecsById.get(isZeratulTarget ? "local/pq4a" : matched.id) : undefined)
        let needsVerify = localSpec !== undefined && (matched.status === "local-installed" || (options.fetchImpl === undefined && !verifiedLocalPsionicPorts.has(localSpec.port)))
        const stoppedByFence = options.fetchImpl === undefined && isLocalRuntimeStoppedByUserFence(homeDir)
        if (isZeratulTarget && !stoppedByFence && !noAutoStartLocal) options.onProgress?.("Loading Zeratul (PQ4A + Zealot + Dragoon)…")
        const zealotReadyPromise = isZeratulTarget && options.fetchImpl === undefined && !stoppedByFence && !noAutoStartLocal
          ? ensureZeratulStackReady({ homeDir, env: env as NodeJS.ProcessEnv, autoDownload: true, onProgress: options.onProgress }).catch(() => undefined)
          : undefined

        // Always verify live port liveness & contention (never trust a stale `verifiedLocalPsionicPorts`
        // entry after a local server restarted or idled out!).
        if (isPq4aFamily) {
          const targetPort = localSpec?.port ?? 8093
          const contention = await probeLocalPsionicPq4aContention(targetPort, {
            fetchImpl,
            timeoutMs: 350,
            checkHeavyLock: options.fetchImpl === undefined
          })
          if (!contention.reachable && localSpec !== undefined) {
            verifiedLocalPsionicPorts.delete(localSpec.port)
            needsVerify = true
          }
          if (contention.contested && cloudCapabilities.cloudEnabled && mode !== "local") {
            await awaitWithGrace(zealotReadyPromise, 2_500)
            const cloudHit = await tryResolveCloudPq4aFallback(
              contention.reason ?? "Local PQ4A is busy",
              fallbackStrategy
            )
            if (cloudHit) return cloudHit
          }
        }

        if (localSpec && needsVerify) {
          if (stoppedByFence) {
            if (isPq4aFamily && cloudCapabilities.cloudEnabled && mode !== "local") {
              const cloudHit = await tryResolveCloudPq4aFallback("Local runtime stopped by user", fallbackStrategy)
              if (cloudHit) return cloudHit
            }
            throw new ChatProviderError({ message: "Local runtime stopped by user. Run 'psionic-code models start' or choose a Cloud model." })
          }
          if (noAutoStartLocal && options.fetchImpl === undefined) {
            const alreadyListening =
              (await probePsionicServerProps(localSpec.port, fetchImpl, 300)) !== undefined ||
              (await probeOpenAiModels(`http://127.0.0.1:${localSpec.port}/v1`, undefined, fetchImpl, 300)).length > 0
            if (!alreadyListening) {
              if (isPq4aFamily && cloudCapabilities.cloudEnabled && mode !== "local") {
                const cloudHit = await tryResolveCloudPq4aFallback("Local auto-start disabled", fallbackStrategy)
                if (cloudHit) return cloudHit
              }
              throw new ChatProviderError({
                message: "No local Psionic model is running (auto-start disabled by PSIONIC_CODE_NO_AUTO_START_LOCAL=1)."
              })
            }
          }
          let baseUrl: string
          try {
            const [bootedUrl] = await Promise.all([
              ensureLocalPsionicServer(localSpec, { onProgress: options.onProgress, fetchImpl, homeDir }),
              awaitWithGrace(zealotReadyPromise, 2_500)
            ])
            baseUrl = bootedUrl
          } catch (bootErr) {
            await awaitWithGrace(zealotReadyPromise, 1_000)
            if (isPq4aFamily && cloudCapabilities.cloudEnabled && mode !== "local") {
              const reason = (bootErr instanceof Error ? bootErr.message : String(bootErr)).split("\n")[0]?.trim() || "Local PQ4A failed to load"
              const cloudHit = await tryResolveCloudPq4aFallback(reason, fallbackStrategy)
              if (cloudHit) return cloudHit
            }
            throw bootErr
          }
          verifiedLocalPsionicPorts.add(localSpec.port)
          const [liveModels, bootedProps] = await Promise.all([
            probeOpenAiModels(baseUrl, undefined, fetchImpl, 2000),
            probePsionicServerProps(localSpec.port, fetchImpl, 500)
          ])
          const liveContextLimit = bootedProps?.contextWindowTokens ?? liveModels[0]?.contextLimit
          const liveMaxSlots = bootedProps?.maxSlots
          const liveMeta = {
            ...(liveContextLimit !== undefined ? { contextLimit: liveContextLimit } : {}),
            ...(liveMaxSlots !== undefined ? { maxSlots: liveMaxSlots } : {})
          }
          const liveId = isZeratulTarget ? PSIONIC_ZERATUL_MODEL_ID : localSpec.kind === "pq4a" ? "local/pq4a" : localSpec.kind === "nemochonk" ? "local/mistral-5-nano" : localSpec.kind === "glimmer" ? "local/muse-glimmer-1.5" : (liveModels[0]?.id ?? matched.id)
          const provider = isZeratulTarget ? "psionic-local" : localPsionicProviderName(localSpec.kind)
          const siblingIds = new Set(["local/pq4a", "local/mistral-5-nano", "local/muse-glimmer-1.5"].filter((id) => id !== (localSpec.kind === "pq4a" ? "local/pq4a" : liveId)))
          const updatedCatalog = catalog.map((item) => {
            if ((isZeratulTarget && item.id === PSIONIC_ZERATUL_MODEL_ID) || (localSpec.kind === "pq4a" && item.id === "local/pq4a")) {
              return { ...item, baseUrl, status: "live" as const, ...liveMeta }
            }
            if (item.id === matched.id) {
              return { ...item, id: liveId, provider, status: "live" as const, ...liveMeta, aliases: [...(item.aliases ?? []), matched.id] }
            }
            if (siblingIds.has(item.id) && item.status === "live") {
              const siblingSpec = item.localPsionic ?? installedSpecsById.get(item.id)
              if (siblingSpec) return { ...item, label: siblingSpec.label, status: "local-installed" as const, localPsionic: siblingSpec }
            }
            return item
          })
          if (isZeratulTarget) persistZeratulMigration(baseUrl)
          return applyRequestedStrategy({
            mode, cloudAuth, catalog: updatedCatalog,
            endpoint: {
              provider, protocol: "openai", baseUrl, model: liveId, ...liveMeta,
              ...(isZeratulTarget ? { executionStrategy: "zeratul-crafted" as const } : localSpec.kind === "pq4a" ? { executionStrategy: "kv-append" as const } : {})
            }
          })
        }
        await awaitWithGrace(zealotReadyPromise, 2_500)
        const resolvedEp = optionToEndpoint(matched)
        if (isZeratulTarget) persistZeratulMigration(resolvedEp.baseUrl)
        return applyRequestedStrategy({ mode, cloudAuth, endpoint: resolvedEp, catalog })
      }
      if (preferredModel) {
        if (
          !cloudCapabilities.cloudEnabled &&
          explicitModel &&
          !isSupportedLocalModel(explicitModel)
        ) {
          throw new ChatProviderError({
            message: `Model '${explicitModel}' is not supported in Psionic Code v0.2. Supported local models: 'local/pq4a', 'local/mistral-5-nano', 'local/muse-glimmer-1.5', 'psionic/zeratul'.`
          })
        }
        const matched = matchCatalogModel(catalog, preferredModel)
        if (matched) return bootAndReturn(matched)
        if (isSupportedLocalZeratulModel(preferredModel)) {
          const fallbackLivePq4a = catalog.find(
            (m) => m.status === "live" && (m.id === "local/pq4a" || m.provider === "psionic-pq4a")
          )
          if (fallbackLivePq4a) {
            return bootAndReturn({
              ...fallbackLivePq4a,
              id: PSIONIC_ZERATUL_MODEL_ID,
              label: PSIONIC_ZERATUL_PICKER_LABEL,
              provider: "psionic-local",
              executionStrategy: "zeratul-crafted",
              aliases: [...PSIONIC_ZERATUL_ALIASES]
            })
          }
        }
        if (explicitModel) {
          const explicitCloud = cloudCapabilities.resolveExplicitCloudSelection({
            explicitModel,
            mode,
            cloudAuth,
            catalog,
            env
          })
          if (explicitCloud) return applyRequestedStrategy(explicitCloud)
          const firstLive = catalog.find(
            (c) => c.status !== "local-installed" && c.status !== "not-installed"
          )
          if (firstLive) {
            const isCloudFallbackForLocalPq4a =
              mode !== "local" &&
              firstLive.provider === "openagents" &&
              (isSupportedLocalZeratulModel(explicitModel) ||
                isSupportedLocalPq4aModel(explicitModel))
            if (isCloudFallbackForLocalPq4a) {
              const fallbackStrategy = isSupportedLocalZeratulModel(explicitModel)
                ? ("zeratul-crafted" as const)
                : ("kv-append" as const)
              if (options.fetchImpl === undefined && !noAutoStartLocal) {
                void ensureZeratulStackReady({
                  homeDir,
                  env: env as NodeJS.ProcessEnv,
                  autoDownload: true,
                  onProgress: options.onProgress
                }).catch(() => undefined)
              }
              const cloudOpt =
                matchCatalogModel(catalog, OPENAGENTS_PQ4A_MODEL_ID) ?? firstLive
              return applyRequestedStrategy({
                mode,
                cloudAuth,
                endpoint: {
                  ...optionToEndpoint(cloudOpt),
                  model: OPENAGENTS_PQ4A_MODEL_ID,
                  executionStrategy: fallbackStrategy
                },
                catalog
              })
            }
            if (!isSupportedLocalModel(explicitModel) || isStrictLoopbackUrl(firstLive.baseUrl)) {
              return applyRequestedStrategy({
                mode,
                cloudAuth,
                endpoint: { ...optionToEndpoint(firstLive), model: explicitModel },
                catalog
              })
            }
          }
        }
      }
      // Startup Default Choice Rule: when local PQ4A is installed/live and the user has NOT
      // explicitly passed a different CLI/env model or post-v0.7 preference (and mode !== "cloud"),
      // default to `psionic/zeratul` and boot its full stack (PQ4A + Zealot)!
      if (!explicitModel && mode !== "cloud") {
        const readyZeratul = catalog.find((m) => m.id === PSIONIC_ZERATUL_MODEL_ID)
        if (readyZeratul && readyZeratul.status !== "not-installed") {
          return bootAndReturn(readyZeratul)
        }
      }
      if (mode !== "cloud") {
        const runningPq4a = catalog.find(
          (m) => m.status === "live" && m.provider === "psionic-pq4a"
        )
        if (runningPq4a) return bootAndReturn(runningPq4a)
      }
      if (cloudCapabilities.cloudEnabled && mode !== "local") {
        const cloudDefault = cloudCapabilities.selectDefaultCloudCatalogEndpoint(catalog, mode)
        if (cloudDefault) return applyRequestedStrategy({ mode, cloudAuth, endpoint: cloudDefault, catalog })
      }
      const installedPq4a = catalog.find(
        (m) => m.localPsionic !== undefined && m.localPsionic.kind === "pq4a"
      )
      if (installedPq4a) return bootAndReturn(installedPq4a)
      if (mode !== "cloud") {
        const runningFlagship = catalog.find(
          (m) =>
            m.status === "live" &&
            m.provider.startsWith("psionic-") &&
            m.provider !== "psionic-pylon"
        )
        if (runningFlagship) return bootAndReturn(runningFlagship)
      }
      const firstInstalled = catalog.find((m) => m.localPsionic !== undefined)
      if (firstInstalled) return bootAndReturn(firstInstalled)
      const runningPylon = catalog.find(
        (m) => m.status === "live" && m.provider === "psionic-pylon"
      )
      if (runningPylon) {
        return applyRequestedStrategy({ mode, cloudAuth, endpoint: optionToEndpoint(runningPylon), catalog })
      }
      const anyLive = catalog.find((m) => m.status === "live")
      if (anyLive) return applyRequestedStrategy({ mode, cloudAuth, endpoint: optionToEndpoint(anyLive), catalog })
      throw new ChatProviderError({
        message: cloudCapabilities.cloudEnabled
          ? "No chat-capable inference endpoint found. Run `psi login` for OpenAgents Cloud, " +
            "start a local Psionic server, pass --base-url <url>, or set ANTHROPIC_API_KEY / OPENAI_API_KEY."
          : "No local Psionic model is ready. Run `psionic-code setup`, open `/models`, or run `psionic-code models install pq4a`."
      })
    },
    catch: (error) =>
      error instanceof ChatProviderError
        ? error
        : new ChatProviderError({
            message: error instanceof Error ? error.message : String(error)
          })
  })
const verifiedLocalPsionicPorts = new Set<number>()
export function resetVerifiedLocalPsionicPortsForTest(): void {
  verifiedLocalPsionicPorts.clear()
}
export function isLocalPsionicPortVerifiedForTest(port: number): boolean {
  return verifiedLocalPsionicPorts.has(port)
}
export const resolveChatEndpoint = (
  options: ResolveEndpointOptions = {}
): Effect.Effect<ChatEndpoint, ChatProviderError> =>
  Effect.suspend(() => {
    const env = options.env ?? process.env
    const explicitUrl =
      options.baseUrl ??
      readEnv(env, "PSIONIC_BASE_URL") ??
      readEnv(env, "OA_PSIONIC_QWEN4_URL") ??
      readEnv(env, "OA_PSIONIC_ERGO_LOCAL_URL") ??
      readEnv(env, "OA_PSIONIC_ERGO_URL")
    const savedEffectiveModel = resolveEffectiveStoredModelPreference(readStoredPreferences(options.homeDir ?? os.homedir()))
    const effectiveRequestedModel = ((options.model ?? readEnv(env, "PSIONIC_MODEL")) ?? savedEffectiveModel)?.trim().toLowerCase()
    const wantsMistral5Nano = effectiveRequestedModel !== undefined && isSupportedLocalMistral5NanoModel(effectiveRequestedModel)
    const wantsMuseGlimmer = effectiveRequestedModel !== undefined && isSupportedLocalMuseGlimmerModel(effectiveRequestedModel)
    const wantsZeratul = effectiveRequestedModel === undefined || isSupportedLocalZeratulModel(effectiveRequestedModel)
    const wantsPq4a = effectiveRequestedModel !== undefined && isSupportedLocalPq4aModel(effectiveRequestedModel)
    const fastPort = wantsMistral5Nano ? 8095 : wantsMuseGlimmer ? 8096 : 8093
    if (
      explicitUrl ||
      options.mode === "cloud" ||
      options.executionStrategy !== undefined ||
      (!wantsZeratul && !wantsPq4a && !wantsMistral5Nano && !wantsMuseGlimmer) ||
      (options.fetchImpl === undefined && !verifiedLocalPsionicPorts.has(fastPort))
    ) {
      return resolveChatSelection(options).pipe(Effect.map((selection) => selection.endpoint))
    }
    const fastProvider = wantsMistral5Nano ? "psionic-nemochonk" : wantsMuseGlimmer ? "psionic-glimmer" : wantsZeratul ? "psionic-local" : "psionic-pq4a"
    const fastModel = wantsMistral5Nano ? "local/mistral-5-nano" : wantsMuseGlimmer ? "local/muse-glimmer-1.5" : wantsZeratul ? PSIONIC_ZERATUL_MODEL_ID : "local/pq4a"
    const fastExecutionStrategy = wantsZeratul ? ("zeratul-crafted" as const) : wantsPq4a ? ("kv-append" as const) : undefined
    const fetchImpl = options.fetchImpl ?? fetch
    return Effect.tryPromise({
      try: async (): Promise<ChatEndpoint | undefined> => {
        const [props, contention] = await Promise.all([
          probePsionicServerProps(fastPort, fetchImpl, 250),
          fastPort === 8093 && cloudCapabilities.cloudEnabled && options.mode !== "local"
            ? probeLocalPsionicPq4aContention(fastPort, {
                fetchImpl,
                timeoutMs: 250,
                checkHeavyLock: false
              })
            : Promise.resolve(undefined)
        ])
        if (contention?.contested) {
          return undefined
        }
        return props
          ? {
              provider: fastProvider, protocol: "openai", baseUrl: `http://127.0.0.1:${fastPort}/v1`, model: fastModel,
              ...(fastExecutionStrategy !== undefined ? { executionStrategy: fastExecutionStrategy } : {}),
              ...(props.contextWindowTokens !== undefined ? { contextLimit: props.contextWindowTokens } : {}),
              ...(props.maxSlots !== undefined ? { maxSlots: props.maxSlots } : {})
            }
          : undefined
      },
      catch: () => undefined
    }).pipe(
      Effect.orElseSucceed(() => undefined),
      Effect.flatMap((fastHit) =>
        fastHit !== undefined
          ? Effect.succeed(fastHit)
          : resolveChatSelection(options).pipe(Effect.map((selection) => selection.endpoint))
      )
    )
  })
