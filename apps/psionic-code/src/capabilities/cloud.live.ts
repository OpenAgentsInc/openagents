/**
 * Live `#capabilities/cloud` adapter resolved under `--conditions=psionic-cloud`
 * (v0.3+ cloud builds and `test:cloud`).
 */
import { makeCloudProvidersRegistry } from "@openagentsinc/agent/psionic-engine/layers/cloudProvidersLayer.ts"
import { loadValidOpenAgentsAuth, type OpenAgentsStoredAuth } from "../auth/openagentsAuth.ts"
import {
  OPENCODE_CURATED_MODELS,
  OPENCODE_INFERENCE_BASE_URL,
  executeCustomProviderCommand,
  isLoopbackBaseUrl,
  readCustomProviders,
  resolveCustomProviderApiKey,
  resolveCustomProviderProtocol
} from "../chat/customProviders.ts"
import {
  probeEndpointServerInfo,
  type AvailableModelOption,
  type ChatWireProtocol
} from "../chat/provider.ts"
import {
  OPENAGENTS_CLOUD_CORE_MODELS,
  applyCloudPsionicWireHeaders,
  buildAnthropicRequestSpecImpl,
  buildOpenAgentsCloudEndpointImpl,
  isApprovedOpenAgentsPsionicCloudUrl,
  isVisionCapableEndpointImpl,
  parseAnthropicNonStreamingResponseImpl,
  parseAnthropicSsePayloadImpl,
  resolveCloudOpenAiReasoningEffort,
  resolveExplicitCloudSelectionImpl,
  selectDefaultCloudCatalogEndpoint,
  serializeAnthropicMessagesImpl,
  serializeAnthropicSystemBlocksImpl,
  serializeVisionOpenAiMessagesImpl
} from "../chat/providerCloud.ts"
import { invokeCloudGenerateImage } from "../chat/imageGenCloud.ts"
import { createRsiCloudTool, invokeOpenAgentsRsiAction } from "../chat/rsiCloud.ts"
import { createOpenAgentsCloudTool } from "../tools/openagentsCloudTool.ts"
import { RemoteControlBridge } from "../remote/remoteControl.ts"
import { isForbiddenCloudEndpointUrl } from "../runtime/localInferenceGuard.ts"
import { LazyOtlpExporter } from "../telemetry/otel.ts"
import type { CloudCapabilities } from "./cloud.types.ts"

const THIRD_PARTY_LOCAL_PROBES: ReadonlyArray<{
  readonly provider: string
  readonly baseUrl: string
}> = [
  { provider: "ollama", baseUrl: "http://127.0.0.1:11434/v1" },
  { provider: "lmstudio", baseUrl: "http://127.0.0.1:1234/v1" }
]

const normalizeBaseUrl = (raw: string): string => raw.trim().replace(/\/+$/, "")

const readEnv = (
  env: Readonly<Record<string, string | undefined>>,
  name: string
): string | undefined => {
  const val = env[name]?.trim()
  return val && val.length > 0 ? val : undefined
}

export const cloudCapabilities: CloudCapabilities = {
  cloudEnabled: true,
  remoteEnabled: true,
  otelEnabled: true,
  updaterEnabled: true,

  async discoverCloudAndCustomModels({
    includeLocal,
    includeCloud,
    env,
    homeDir,
    fetchImpl,
    probeOpenAiModels
  }) {
    const catalog: Array<AvailableModelOption> = []
    let cloudAuth: OpenAgentsStoredAuth | undefined

    if (includeCloud) {
      cloudAuth = await loadValidOpenAgentsAuth({ env, homeDir, fetchImpl })
      if (cloudAuth) {
        const oaBaseUrl = normalizeBaseUrl(
          readEnv(env, "OPENAGENTS_BASE_URL") ?? `${cloudAuth.origin}/api/v1`
        )
        const oaModels = await probeOpenAiModels(oaBaseUrl, cloudAuth.accessToken, fetchImpl, 3500)
        if (oaModels.length > 0) {
          for (const m of oaModels) {
            const coreMatch = OPENAGENTS_CLOUD_CORE_MODELS.find((c) => c.id === m.id)
            const mergedAliases = coreMatch
              ? [...new Set([...m.aliases, ...coreMatch.aliases])]
              : m.aliases
            catalog.push({
              id: m.id,
              label: m.label,
              provider: "openagents",
              protocol: "openai",
              baseUrl: oaBaseUrl,
              apiKey: cloudAuth.accessToken,
              status: "cloud",
              aliases: mergedAliases
            })
          }
        } else {
          for (const core of OPENAGENTS_CLOUD_CORE_MODELS) {
            catalog.push({
              id: core.id,
              label: core.label,
              provider: "openagents",
              protocol: "openai",
              baseUrl: oaBaseUrl,
              apiKey: cloudAuth.accessToken,
              status: "cloud",
              aliases: core.aliases
            })
          }
        }
      }

      const anthropicKey = readEnv(env, "ANTHROPIC_API_KEY")
      if (anthropicKey) {
        catalog.push({
          id: "claude-sonnet-4-5",
          label: "Claude Sonnet 4.5 (Anthropic BYOK)",
          provider: "anthropic",
          protocol: "anthropic",
          baseUrl: "https://api.anthropic.com/v1",
          apiKey: anthropicKey,
          status: "cloud",
          userConfigured: true
        })
      }

      const openaiKey = readEnv(env, "OPENAI_API_KEY")
      if (openaiKey) {
        catalog.push({
          id: "gpt-4o-mini",
          label: "GPT-4o Mini (OpenAI BYOK)",
          provider: "openai",
          protocol: "openai",
          baseUrl: "https://api.openai.com/v1",
          apiKey: openaiKey,
          status: "cloud",
          userConfigured: true
        })
      }

      const openrouterKey = readEnv(env, "OPENROUTER_API_KEY")
      if (openrouterKey) {
        catalog.push({
          id: "anthropic/claude-sonnet-4",
          label: "Claude Sonnet 4 (OpenRouter BYOK)",
          provider: "openrouter",
          protocol: "openai",
          baseUrl: "https://openrouter.ai/api/v1",
          apiKey: openrouterKey,
          status: "cloud",
          userConfigured: true
        })
      }

      const fireworksKey = readEnv(env, "FIREWORKS_API_KEY")
      if (fireworksKey) {
        catalog.push({
          id: "accounts/fireworks/models/deepseek-v3p1",
          label: "DeepSeek V3.1 (Fireworks BYOK)",
          provider: "fireworks",
          protocol: "openai",
          baseUrl: "https://api.fireworks.ai/inference/v1",
          apiKey: fireworksKey,
          status: "cloud",
          userConfigured: true
        })
      }
    }

    const customProviders = readCustomProviders(homeDir).filter((p) => p.enabled !== false)
    const registeredProviderIds = new Set<string>()
    const discoveryQueue: Array<{
      readonly provider: (typeof customProviders)[number]
      readonly protocol: ChatWireProtocol
      readonly baseUrl: string
      readonly apiKey: string | undefined
      readonly isLocal: boolean
      readonly pinnedIds: ReadonlySet<string>
    }> = []

    for (const cp of customProviders) {
      const baseUrl = normalizeBaseUrl(cp.baseUrl)
      const isLocal = isLoopbackBaseUrl(baseUrl)
      if (isLocal && !includeLocal) continue
      if (!isLocal && !includeCloud) continue
      const apiKey = resolveCustomProviderApiKey(cp, env)
      if (!isLocal && !apiKey) continue

      registeredProviderIds.add(cp.id.toLowerCase())
      const protocol = resolveCustomProviderProtocol(cp)
      const status = isLocal ? ("live" as const) : ("cloud" as const)
      const pinnedIds = new Set<string>()

      if (cp.models && cp.models.length > 0) {
        for (const model of cp.models) {
          const modelId = model.id.trim()
          if (modelId.length === 0) continue
          pinnedIds.add(modelId.toLowerCase())
          const qualifiedAlias = `${cp.id}/${modelId}`
          const aliases = [...new Set([qualifiedAlias, ...(model.aliases ?? [])])]
          catalog.push({
            id: modelId,
            label: model.label?.trim() || modelId,
            provider: cp.id,
            protocol,
            baseUrl,
            apiKey,
            headers: cp.headers,
            sessionHeader: cp.sessionHeader,
            contextLimit: model.contextLimit,
            status,
            aliases,
            userConfigured: true
          })
        }
      }

      const shouldDiscover =
        (protocol === "openai" || protocol === "openai-responses") &&
        (cp.discoverModels === true ||
          (cp.discoverModels !== false && (!cp.models || cp.models.length === 0)))
      if (shouldDiscover) {
        discoveryQueue.push({ provider: cp, protocol, baseUrl, apiKey, isLocal, pinnedIds })
      }
    }

    if (discoveryQueue.length > 0) {
      const discoveredCustom = await Promise.all(
        discoveryQueue.map(async (entry) => {
          const [models, serverInfo] = await Promise.all([
            probeOpenAiModels(
              entry.baseUrl,
              entry.apiKey,
              fetchImpl,
              entry.isLocal ? 1200 : 3000,
              entry.provider.headers
            ),
            entry.protocol === "anthropic" || isForbiddenCloudEndpointUrl(entry.baseUrl)
              ? Promise.resolve(undefined)
              : probeEndpointServerInfo(
                  entry.baseUrl,
                  entry.apiKey,
                  fetchImpl,
                  entry.isLocal ? 800 : 1800,
                  entry.provider.headers
                )
          ])
          return { entry, models, serverInfo }
        })
      )
      for (const { entry, models, serverInfo } of discoveredCustom) {
        const cp = entry.provider
        const status = entry.isLocal ? ("live" as const) : ("cloud" as const)
        const discoveredById = new Map(models.map((m) => [m.id.toLowerCase(), m]))

        if (entry.pinnedIds.size > 0) {
          for (let idx = 0; idx < catalog.length; idx += 1) {
            const existing = catalog[idx]!
            if (existing.provider !== cp.id) continue
            const matchedDiscovered = discoveredById.get(existing.id.toLowerCase())
            const resolvedContextLimit =
              existing.contextLimit ??
              matchedDiscovered?.contextLimit ??
              serverInfo?.contextLimit
            catalog[idx] = {
              ...existing,
              ...(resolvedContextLimit !== undefined ? { contextLimit: resolvedContextLimit } : {}),
              ...(serverInfo?.maxSlots !== undefined ? { maxSlots: serverInfo.maxSlots } : {}),
              ...(serverInfo?.capabilities !== undefined
                ? { capabilities: serverInfo.capabilities }
                : {})
            }
          }
        }

        for (const m of models) {
          if (entry.pinnedIds.has(m.id.toLowerCase())) continue
          const aliases = [...new Set([`${cp.id}/${m.id}`, ...m.aliases])]
          const resolvedContextLimit = m.contextLimit ?? serverInfo?.contextLimit
          catalog.push({
            id: m.id,
            label: m.label,
            provider: cp.id,
            protocol: entry.protocol,
            baseUrl: entry.baseUrl,
            apiKey: entry.apiKey,
            headers: cp.headers,
            sessionHeader: cp.sessionHeader,
            ...(resolvedContextLimit !== undefined ? { contextLimit: resolvedContextLimit } : {}),
            ...(serverInfo?.maxSlots !== undefined ? { maxSlots: serverInfo.maxSlots } : {}),
            ...(serverInfo?.capabilities !== undefined
              ? { capabilities: serverInfo.capabilities }
              : {}),
            status,
            aliases,
            userConfigured: true
          })
        }
      }
    }

    if (includeCloud && !registeredProviderIds.has("opencode")) {
      const opencodeKey = readEnv(env, "OPENCODE_API_KEY")
      if (opencodeKey) {
        for (const model of OPENCODE_CURATED_MODELS) {
          catalog.push({
            id: model.id,
            label: model.label ?? model.id,
            provider: "opencode",
            protocol: "openai",
            baseUrl: OPENCODE_INFERENCE_BASE_URL,
            apiKey: opencodeKey,
            sessionHeader: "x-opencode-session",
            contextLimit: model.contextLimit,
            status: "cloud",
            aliases: [...new Set([`opencode/${model.id}`, ...(model.aliases ?? [])])],
            userConfigured: true
          })
        }
      }
    }

    return { models: catalog, cloudAuth }
  },

  async probeThirdPartyLocalServers(fetchImpl, probeOpenAiModels) {
    const out: Array<AvailableModelOption> = []
    const otherResults = await Promise.all(
      THIRD_PARTY_LOCAL_PROBES.map(async (probe) => ({
        probe,
        models: await probeOpenAiModels(probe.baseUrl, undefined, fetchImpl, 900)
      }))
    )
    for (const { probe, models } of otherResults) {
      for (const m of models) {
        out.push({
          id: m.id,
          label: m.label,
          provider: probe.provider,
          protocol: "openai",
          baseUrl: probe.baseUrl,
          status: "live",
          aliases: m.aliases
        })
      }
    }
    return out
  },

  async refreshOpenAgentsAccessToken(fetchImpl) {
    const refreshed = await loadValidOpenAgentsAuth({ forceRefresh: true, fetchImpl }).catch(
      () => undefined
    )
    return refreshed?.accessToken
  },

  isOpenCodeInferenceUrl(normalizedBaseUrl) {
    return normalizedBaseUrl.toLowerCase().includes("opencode.ai/inference")
  },

  isApprovedOpenAgentsPsionicCloudUrl(rawUrl) {
    return isApprovedOpenAgentsPsionicCloudUrl(rawUrl)
  },

  applyCloudPsionicWireHeaders(headers, endpoint) {
    applyCloudPsionicWireHeaders(headers, endpoint)
  },

  buildOpenAgentsCloudEndpoint(cloudAuth, modelId, env) {
    return buildOpenAgentsCloudEndpointImpl(cloudAuth, modelId, env)
  },

  getLoggedOutPickerCloudModels(env = process.env) {
    const oaBaseUrl = normalizeBaseUrl(
      readEnv(env, "OPENAGENTS_BASE_URL") ?? "https://openagents.com/api/v1"
    )
    return [
      {
        id: "google/gemini-helium",
        label: "Gemini Helium",
        provider: "openagents",
        protocol: "openai",
        baseUrl: oaBaseUrl,
        status: "login-required",
        aliases: ["helium", "gemini-helium", "openagents/helium"]
      }
    ]
  },

  selectDefaultCloudCatalogEndpoint(catalog, mode) {
    return selectDefaultCloudCatalogEndpoint(catalog, mode)
  },

  resolveExplicitCloudSelection(input) {
    return resolveExplicitCloudSelectionImpl(input)
  },

  isVisionCapableEndpoint(endpoint) {
    return isVisionCapableEndpointImpl(endpoint)
  },

  serializeVisionOpenAiMessages(messages, preserveReasoning, targetEndpoint, multimodalOptions) {
    return serializeVisionOpenAiMessagesImpl(
      messages,
      preserveReasoning,
      targetEndpoint,
      multimodalOptions
    )
  },

  resolveCloudOpenAiReasoningEffort(normalizedBaseUrl, isDeepSeek, effort) {
    return resolveCloudOpenAiReasoningEffort(normalizedBaseUrl, isDeepSeek, effort)
  },

  parseAnthropicSsePayload(rawJson) {
    return parseAnthropicSsePayloadImpl(rawJson)
  },

  serializeAnthropicSystemBlocks(systemPrompt) {
    return serializeAnthropicSystemBlocksImpl(systemPrompt)
  },

  serializeAnthropicMessages(messages, targetModel, multimodalOptions) {
    return serializeAnthropicMessagesImpl(messages, targetModel, multimodalOptions)
  },

  buildAnthropicRequestSpec(input) {
    return buildAnthropicRequestSpecImpl(input)
  },

  parseAnthropicNonStreamingResponse(rec, endpointModel, elapsedMs) {
    return parseAnthropicNonStreamingResponseImpl(rec, endpointModel, elapsedMs)
  },

  executeCustomProviderSlashCommand(args, homeDir) {
    return executeCustomProviderCommand(args, homeDir ? { homeDir } : undefined)
  },

  createOtelExporter(options) {
    return new LazyOtlpExporter(options)
  },

  createRemoteSessionBridge(options) {
    const envRelayUrl = readEnv(process.env, "PSIONIC_REMOTE_CONTROL_URL")
    const envAuthToken = readEnv(process.env, "PSIONIC_REMOTE_CONTROL_TOKEN")
    const relayUrl =
      options.relayUrl ??
      options.transportOptions?.relayUrl ??
      options.transportOptions?.uploadUrl ??
      envRelayUrl
    const authToken = options.transportOptions?.authToken ?? envAuthToken
    const enableOa3e = options.enableOa3e ?? true
    const suppressIfComputerFocused =
      options.suppressIfComputerFocused ??
      options.transportOptions?.suppressIfComputerFocused ??
      true
    return new RemoteControlBridge({
      ...options,
      ...(relayUrl !== undefined ? { relayUrl } : {}),
      enableOa3e,
      suppressIfComputerFocused,
      transportOptions: {
        ...options.transportOptions,
        ...(relayUrl !== undefined
          ? {
              relayUrl,
              ...(/^https?:\/\//i.test(relayUrl) ? { uploadUrl: relayUrl } : {})
            }
          : {}),
        ...(authToken !== undefined ? { authToken } : {}),
        suppressIfComputerFocused
      }
    })
  },

  createRsiCloudTool(options) {
    return createRsiCloudTool(options)
  },

  createCloudApiTool(options) {
    return createOpenAgentsCloudTool(options)
  },

  invokeRsiCloudAction(options) {
    return invokeOpenAgentsRsiAction(options)
  },

  createEngineProviderRegistry(options) {
    return makeCloudProvidersRegistry({
      ...(options?.fetchImpl !== undefined ? { fetchImpl: options.fetchImpl } : {}),
      refreshAccessToken: (fetchFn) => cloudCapabilities.refreshOpenAgentsAccessToken(fetchFn)
    })
  },

  generateImage(input) {
    return invokeCloudGenerateImage(input)
  }
}
