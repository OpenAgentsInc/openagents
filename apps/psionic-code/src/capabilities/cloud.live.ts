/**
 * Live `#capabilities/cloud` adapter resolved under `--conditions=psionic-cloud`
 * (v0.3+ cloud builds and `test:cloud`).
 */
import http from "node:http"
import type { AddressInfo } from "node:net"
import os from "node:os"
import * as Effect from "effect/Effect"
import * as Queue from "effect/Queue"
import { encodePlaceholderHeaderValue } from "@openagentsinc/agent/sandbox/lastHopCredentialProxy.ts"
import { makeCloudProvidersRegistry } from "@openagentsinc/agent/psionic-engine/layers/cloudProvidersLayer.ts"
import { startSessionHostCloudMirrorEffect } from "@openagentsinc/agent/server/cloudMirror.ts"
import type { PsionicSessionDriver } from "@openagentsinc/agent/server/sessionTypes.ts"
import { decodeMirrorBase64Url } from "@openagentsinc/shared/cloud-mirror.ts"
import { makeDefaultZeroSpendGrant } from "@openagentsinc/shared/plugin-vnext.ts"
import {
  createLiveSetupAuthControlAdapter,
  loadValidOpenAgentsAuth,
  readStoredOpenAgentsAuth,
  resolveOpenAgentsOrigin,
  type OpenAgentsStoredAuth
} from "../auth/openagentsAuth.ts"
import {
  OPENCODE_CURATED_MODELS,
  OPENCODE_INFERENCE_BASE_URL,
  executeCustomProviderCommand,
  isLoopbackBaseUrl,
  readCustomProviders,
  resolveCustomProviderApiKey,
  resolveCustomProviderProtocol
} from "../chat/customProviders.ts"
import { parseAgentPermissionMode } from "../chat/permissions.ts"
import {
  readStoredPreferences,
  resolveEffectiveStoredModelPreference
} from "../chat/preferences.ts"
import {
  discoverAvailableModelsDetailed,
  isCloudPq4aModelId,
  matchCatalogModel,
  probeEndpointServerInfo,
  type AvailableModelOption,
  type ChatWireProtocol,
  type ExecutionMode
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
import {
  invokeCloudGenerateImage,
  resolveOpenAgentsGatewayV1Url
} from "../chat/imageGenCloud.ts"
import { createRsiCloudTool, invokeOpenAgentsRsiAction } from "../chat/rsiCloud.ts"
import { SessionCredentialVaultManager } from "../plugins/sessionCredentialVault.ts"
import { createOpenAgentsCloudTool } from "./openagentsCloudTool.ts"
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

  resolveNotifyRelayOrigin(env = process.env) {
    return normalizeBaseUrl(
      readEnv(env, "OA_NOTIFY_RELAY_ORIGIN") ?? "https://notify.openagents.com"
    )
  },

  async discoverCloudAndCustomModels({
    includeLocal,
    includeCloud,
    env,
    homeDir,
    fetchImpl,
    probeOpenAiModels,
    offlineOnly
  }) {
    const catalog: Array<AvailableModelOption> = []
    let cloudAuth: OpenAgentsStoredAuth | undefined

    if (includeCloud) {
      if (offlineOnly) {
        const envToken = readEnv(env, "OPENAGENTS_TOKEN") ?? readEnv(env, "OPENAGENTS_API_KEY")
        cloudAuth = envToken
          ? {
              origin: resolveOpenAgentsOrigin(env),
              accountId: "env",
              email: "",
              label: "Environment Token",
              accessToken: envToken,
              authKind: "api-key"
            }
          : readStoredOpenAgentsAuth(homeDir)
      } else {
        cloudAuth = await loadValidOpenAgentsAuth({ env, homeDir, fetchImpl })
      }
      if (cloudAuth) {
        const oaBaseUrl = normalizeBaseUrl(
          readEnv(env, "OPENAGENTS_BASE_URL") ?? `${cloudAuth.origin}/api/v1`
        )
        const oaModels = offlineOnly
          ? []
          : await probeOpenAiModels(oaBaseUrl, cloudAuth.accessToken, fetchImpl, 3500)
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

    if (!offlineOnly && discoveryQueue.length > 0) {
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
            entry.protocol === "anthropic" ||
            isForbiddenCloudEndpointUrl(entry.baseUrl) ||
            isApprovedOpenAgentsPsionicCloudUrl(entry.baseUrl) ||
            (!entry.isLocal && entry.protocol !== "openai-responses")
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

  readStoredCloudAuth(homeDir) {
    return readStoredOpenAgentsAuth(homeDir)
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
  },

  async prepareImageGenLastHop(input) {
    const env = input.env ?? process.env
    const fetchFn = input.fetchImpl ?? fetch

    let activeAuth: OpenAgentsStoredAuth | undefined = input.cloudAuth
    if (!activeAuth) {
      activeAuth = await loadValidOpenAgentsAuth({
        env,
        ...(input.homeDir ? { homeDir: input.homeDir } : {}),
        fetchImpl: fetchFn
      }).catch(() => undefined)
    }

    const envBearer = env["OPENAGENTS_TOKEN"]?.trim() || env["OPENAGENTS_API_KEY"]?.trim()
    const accessToken = activeAuth?.accessToken?.trim() || envBearer || ""
    if (accessToken.length === 0) {
      return {
        ok: false,
        status: 401,
        code: "unauthenticated",
        error:
          "Not logged in to OpenAgents Cloud. Run `psionic-code login` (or `/login`) to authenticate before using `generate_image`."
      }
    }

    const resolvedUrl = resolveOpenAgentsGatewayV1Url(activeAuth, env)
    if (!resolvedUrl.ok) {
      return {
        ok: false,
        status: 400,
        code: "invalid_gateway_url",
        error: resolvedUrl.error
      }
    }

    const realEndpointUrl = `${resolvedUrl.baseUrl}/images/generations`
    let relayServer: http.Server | undefined
    let effectiveUpstreamUrl = realEndpointUrl

    if (input.fetchImpl) {
      const customFetch = input.fetchImpl
      relayServer = http.createServer((req, res) => {
        const chunks: Array<Buffer> = []
        req.on("data", (c: Buffer) => chunks.push(c))
        req.on("end", () => {
          void (async () => {
            try {
              const fwdHeaders = new Headers()
              for (const [k, v] of Object.entries(req.headers)) {
                if (v === undefined) continue
                const lower = k.toLowerCase()
                if (lower === "host" || lower === "connection" || lower === "content-length") continue
                if (Array.isArray(v)) fwdHeaders.set(k, v.join(", "))
                else fwdHeaders.set(k, v)
              }
              const bodyText = Buffer.concat(chunks).toString("utf8")
              const upstreamResp = await customFetch(realEndpointUrl, {
                method: req.method ?? "POST",
                headers: fwdHeaders,
                body: bodyText,
                ...(input.signal ? { signal: input.signal } : {})
              })
              const respText = await upstreamResp.text()
              const outHeaders: Record<string, string> = {
                "content-type": upstreamResp.headers.get("content-type") ?? "application/json"
              }
              for (const hdrName of [
                "x-openagents-cost-micros",
                "x-oa-cost-usd-micros",
                "x-openagents-balance-micros",
                "x-oa-balance-usd-micros",
                "x-openagents-request-id"
              ]) {
                const hv = upstreamResp.headers.get(hdrName)
                if (hv !== null) outHeaders[hdrName] = hv
              }
              const hasX402Challenge =
                upstreamResp.headers.has("www-authenticate") ||
                upstreamResp.headers.has("x-payment-required") ||
                upstreamResp.headers.has("payment-required") ||
                upstreamResp.headers.has("x-402-challenge")
              if (upstreamResp.status === 402 && !hasX402Challenge) {
                outHeaders["x-oa-upstream-status"] = "402"
                res.writeHead(422, outHeaders)
              } else {
                res.writeHead(upstreamResp.status, outHeaders)
              }
              res.end(respText)
            } catch (err) {
              res.writeHead(502, { "content-type": "application/json" })
              res.end(
                JSON.stringify({
                  error: { message: err instanceof Error ? err.message : String(err) }
                })
              )
            }
          })()
        })
      })
      await new Promise<void>((resolve) => relayServer!.listen(0, "127.0.0.1", () => resolve()))
      const relayPort = (relayServer.address() as AddressInfo).port
      effectiveUpstreamUrl = `http://127.0.0.1:${relayPort}/api/v1/images/generations`
    }

    const parsedEffective = new URL(effectiveUpstreamUrl)
    const effectiveHost = parsedEffective.hostname.toLowerCase()
    const isLoopbackUpstream =
      effectiveHost === "127.0.0.1" || effectiveHost === "localhost" || effectiveHost === "::1"

    let ownedVaultMgr: SessionCredentialVaultManager | undefined
    const vaultMgr =
      input.credentialVault && !input.fetchImpl
        ? input.credentialVault
        : (ownedVaultMgr = new SessionCredentialVaultManager({
            allowPlainHttpTargets: parsedEffective.protocol === "http:",
            allowedHosts: [effectiveHost],
            ...(isLoopbackUpstream
              ? { proxyOptions: { allowedPrivateIpsForTests: ["127.0.0.1", "::1"] } }
              : {})
          }))

    let standaloneSupervisorClose: (() => Promise<void>) | undefined
    const cleanupAll = async (): Promise<void> => {
      if (standaloneSupervisorClose) {
        await standaloneSupervisorClose().catch(() => undefined)
      }
      if (ownedVaultMgr) {
        await ownedVaultMgr.dispose().catch(() => undefined)
      }
      if (relayServer) {
        const srv = relayServer
        relayServer = undefined
        await new Promise<void>((resolve) => srv.close(() => resolve()))
      }
    }

    try {
      const secretPlaceholder = vaultMgr.registerSecret("OA_IMAGE_GEN_TOKEN", accessToken, {
        allowedHosts: [effectiveHost]
      })
      vaultMgr.registerPluginUpstream({
        pluginId: "psionic/oa-image-gen",
        upstreamUrl: effectiveUpstreamUrl,
        grant: makeDefaultZeroSpendGrant({
          pluginId: "psionic/oa-image-gen",
          releaseDigest: "a".repeat(64),
          grantedAtMs: Date.now(),
          allowedHosts: [effectiveHost]
        })
      })
      const proxy = await vaultMgr.ensureLastHopProxy()
      if (!proxy) {
        await cleanupAll()
        return {
          ok: false,
          status: 502,
          code: "proxy_unavailable",
          error: "Failed to initialize LastHopCredentialProxy for psionic/oa-image-gen."
        }
      }

      let supervisor: import("@openagentsinc/agent/plugin/modWorker.ts").ModWorkerSupervisor
      if (input.invokeViaModWorker) {
        supervisor = await input.invokeViaModWorker()
      } else {
        const { createStandaloneModSupervisorForPlugin } = await import(
          "../plugins/sessionRuntime.ts"
        )
        const standalone = await createStandaloneModSupervisorForPlugin(
          "psionic/oa-image-gen",
          input.workspaceRoot
        )
        supervisor = standalone.supervisor
        standaloneSupervisorClose = standalone.close
      }

      const formatExact = (micros: number): string => {
        const safe = Number.isFinite(micros) && micros > 0 ? Math.trunc(micros) : 0
        if (safe === 0) return "$0.00"
        const dollars = safe / 1_000_000
        if (safe % 10_000 === 0) return `$${dollars.toFixed(2)}`
        return `$${dollars.toFixed(4).replace(/0+$/, "").replace(/\.$/, "")}`
      }
      const formatBal = (micros: number): string => {
        const safe = Number.isFinite(micros) && micros > 0 ? Math.trunc(micros) : 0
        if (safe > 0 && safe < 10_000) return "<$0.01"
        return `$${(safe / 1_000_000).toFixed(2)}`
      }

      return {
        ok: true,
        proxyOrigin: `http://127.0.0.1:${proxy.port}`,
        authPlaceholder: encodePlaceholderHeaderValue(secretPlaceholder),
        supervisor,
        dispatchLoopbackHttp: async (req) => {
          const resp = await fetch(req.url, {
            method: req.method,
            headers: req.headers,
            ...(req.body !== undefined ? { body: req.body } : {}),
            ...(input.signal ? { signal: input.signal } : {})
          })
          const outHeaders: Record<string, string> = {}
          resp.headers.forEach((val, key) => {
            outHeaders[key.toLowerCase()] = val
          })
          return {
            status: resp.status,
            headers: outHeaders,
            body: await resp.text()
          }
        },
        formatGatewayError: (status, rawBody) => {
          let parsed: Record<string, unknown> = {}
          try {
            const j: unknown = JSON.parse(rawBody)
            if (typeof j === "object" && j !== null && !Array.isArray(j)) {
              parsed = j as Record<string, unknown>
            }
          } catch {
            // ignore non-JSON body
          }
          const errObj =
            typeof parsed["error"] === "object" &&
            parsed["error"] !== null &&
            !Array.isArray(parsed["error"])
              ? (parsed["error"] as Record<string, unknown>)
              : null
          const code =
            (errObj && typeof errObj["code"] === "string" && errObj["code"]) ||
            (typeof parsed["code"] === "string" && parsed["code"]) ||
            (status === 402
              ? "insufficient_credits"
              : status === 401
                ? "unauthorized"
                : status === 429
                  ? "rate_limited"
                  : "gateway_error")
          if (status === 401) {
            return {
              ok: false,
              status: 401,
              code,
              error:
                "OpenAgents Cloud session expired or unauthorized. Run `psionic-code login` (or `/login`) and retry."
            }
          }
          if (status === 402 || code === "insufficient_credits") {
            const reqMicrosRaw =
              errObj?.["required_micros"] ??
              errObj?.["required_usd_micros"] ??
              parsed["required_micros"] ??
              parsed["required_usd_micros"]
            const balMicrosRaw =
              errObj?.["balance_micros"] ??
              errObj?.["balance_usd_micros"] ??
              parsed["balance_micros"] ??
              parsed["balance_usd_micros"]
            const reqMicros =
              typeof reqMicrosRaw === "number" && Number.isFinite(reqMicrosRaw)
                ? Math.max(0, Math.trunc(reqMicrosRaw))
                : undefined
            const balMicros =
              typeof balMicrosRaw === "number" && Number.isFinite(balMicrosRaw)
                ? Math.max(0, Math.trunc(balMicrosRaw))
                : undefined
            const costDetail =
              reqMicros !== undefined && balMicros !== undefined
                ? `Required: ${formatExact(reqMicros)} USD · Current balance: ${formatBal(balMicros)} USD.`
                : "Insufficient USD cloud credits."
            return {
              ok: false,
              status: 402,
              code: "insufficient_credits",
              ...(reqMicros !== undefined ? { requiredUsdMicros: reqMicros } : {}),
              ...(balMicros !== undefined ? { balanceUsdMicros: balMicros } : {}),
              error: `Insufficient OpenAgents Cloud credits for image generation. ${costDetail} Top up credits at https://openagents.com/settings/credits.`
            }
          }
          const upstreamMsg =
            (errObj && typeof errObj["message"] === "string" && errObj["message"].trim()) ||
            (typeof parsed["message"] === "string" && parsed["message"].trim()) ||
            rawBody.trim().slice(0, 300) ||
            `HTTP ${status}`
          return {
            ok: false,
            status,
            code,
            error: `Image generation failed (${code}, HTTP ${status}): ${upstreamMsg}`
          }
        },
        formatUsdAmounts: ({ costUsdMicros, balanceUsdMicros, rawCostUsd, rawBalanceUsd }) => ({
          costUsd:
            rawCostUsd && rawCostUsd.trim().length > 0 && costUsdMicros === 0
              ? rawCostUsd.trim()
              : formatExact(costUsdMicros),
          ...(balanceUsdMicros !== undefined
            ? { balanceUsd: formatBal(balanceUsdMicros) }
            : rawBalanceUsd && rawBalanceUsd.trim().length > 0
              ? { balanceUsd: rawBalanceUsd.trim() }
              : {})
        }),
        cleanup: cleanupAll
      }
    } catch (err) {
      await cleanupAll()
      return {
        ok: false,
        status: 502,
        code: "network_error",
        error: `Failed to reach OpenAgents image generation gateway: ${err instanceof Error ? err.message : String(err)}`
      }
    }
  },

  createAcpSessionDriver(input) {
    let cachedDriver: PsionicSessionDriver | undefined
    const loadDriver = Effect.suspend(() => {
      if (cachedDriver) return Effect.succeed(cachedDriver)
      return Effect.promise(() => import("../server/sessionDriver.ts")).pipe(
        Effect.map((mod) => {
          const parsedPermissionMode =
            input.permissionMode !== undefined
              ? parseAgentPermissionMode(input.permissionMode)
              : undefined
          cachedDriver = mod.makeChatSessionDriver({
            homeDir: input.homeDir,
            mode: input.mode,
            baseUrl: input.baseUrl,
            model: input.model,
            apiKey: input.apiKey,
            systemPrompt: input.systemPrompt,
            reasoningEffort: input.reasoningEffort,
            permissionMode: parsedPermissionMode,
            trustWorkspace: input.trustWorkspace,
            enforceWorkspaceTrust: input.enforceWorkspaceTrust,
            decisionSettings: input.decisionSettings as any,
            fetchImpl: input.fetchImpl,
            persistSession: input.persistSession
          })
          return cachedDriver
        })
      )
    })
    return {
      createSession: (ctx) => Effect.flatMap(loadDriver, (driver) => driver.createSession(ctx)),
      listPersistedSessions: (directory) =>
        Effect.flatMap(loadDriver, (driver) =>
          driver.listPersistedSessions ? driver.listPersistedSessions(directory) : Effect.succeed([])
        )
    }
  },

  async discoverAcpDefaultModels(input) {
    const homeDir = input.homeDir ?? os.homedir()
    const savedPrefs = readStoredPreferences(homeDir)
    const effectiveMode: ExecutionMode = input.mode ?? savedPrefs?.mode ?? "auto"
    const { models: catalog } = await discoverAvailableModelsDetailed({
      mode: effectiveMode,
      baseUrl: input.baseUrl,
      apiKey: input.apiKey,
      homeDir,
      fetchImpl: input.fetchImpl
    })
    if (catalog.length === 0) return undefined
    const preferredId =
      input.model ??
      readEnv(process.env, "PSIONIC_MODEL") ??
      resolveEffectiveStoredModelPreference(savedPrefs)
    const matchedPreferred = preferredId ? matchCatalogModel(catalog, preferredId) : undefined
    let defaultModel: string | undefined = matchedPreferred?.id
    if (!defaultModel && effectiveMode !== "cloud") {
      const readyZeratul = catalog.find(
        (m) => m.id === "psionic/zeratul" && m.status !== "not-installed"
      )
      if (readyZeratul) defaultModel = readyZeratul.id
    }
    if (!defaultModel && effectiveMode !== "cloud") {
      const runningPq4a = catalog.find(
        (m) => m.status === "live" && m.provider === "psionic-pq4a"
      )
      if (runningPq4a) defaultModel = runningPq4a.id
    }
    if (!defaultModel && effectiveMode !== "local") {
      try {
        defaultModel = selectDefaultCloudCatalogEndpoint(catalog, effectiveMode)?.model
      } catch {
        // Logged out in --cloud mode; fall through cleanly without throwing during options probe
      }
    }
    defaultModel ??= input.model ?? catalog[0]?.id ?? "local/pq4a"
    const availableModels = Array.from(new Set([defaultModel, ...catalog.map((m) => m.id)]))
    return { model: defaultModel, availableModels }
  },

  resolveRemoteTunnelEndpoint(env = process.env) {
    const baseDomain = normalizeBaseUrl(
      readEnv(env, "PSIONIC_TUNNEL_BASE_DOMAIN") ?? "tunnel.openagents.com"
    )
      .replace(/^https?:\/\//i, "")
      .toLowerCase()
    const bridgeHost = (readEnv(env, "PSIONIC_TUNNEL_BRIDGE_HOST") ?? baseDomain).toLowerCase()
    const rawPort = readEnv(env, "PSIONIC_TUNNEL_BRIDGE_PORT")
    const parsedPort = rawPort ? Number.parseInt(rawPort, 10) : Number.NaN
    const bridgePort =
      Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535 ? parsedPort : 8443
    const rawTls = readEnv(env, "PSIONIC_TUNNEL_BRIDGE_TLS")?.toLowerCase()
    const bridgeTls = rawTls ? rawTls !== "0" && rawTls !== "false" : true
    const controlOrigin = normalizeBaseUrl(
      readEnv(env, "PSIONIC_TUNNEL_CONTROL_ORIGIN") ??
        `${bridgeTls ? "https" : "http"}://${bridgeHost}:${bridgePort}`
    )
    return {
      baseDomain,
      controlOrigin,
      bridgeHost,
      bridgePort,
      bridgeTls
    }
  },

  startDaemonCloudMirrorEffect(input) {
    return Effect.gen(function* () {
      const homeDir = input.homeDir ?? os.homedir()
      const fsMod = yield* Effect.promise(() => import("node:fs"))
      const pathMod = yield* Effect.promise(() => import("node:path"))
      const { readStoredCloudSyncConfig, resolveCloudSyncConfigPath } = yield* Effect.promise(
        () => import("../modes/cloudSyncConfig.ts")
      )
      const fetchImpl = input.fetchImpl ?? globalThis.fetch
      const cfgFilePath = resolveCloudSyncConfigPath(homeDir)
      const cfgDirPath = pathMod.dirname(cfgFilePath)

      const resolveLiveConfig = () => {
        const cfg = readStoredCloudSyncConfig(homeDir)
        if (!cfg || !cfg.enabled || !cfg.mirrorKeyBase64Url) {
          return undefined
        }
        try {
          const mirrorKey32 = decodeMirrorBase64Url(cfg.mirrorKeyBase64Url)
          if (mirrorKey32.byteLength !== 32) return undefined
          return {
            enabled: true,
            originHostId: input.originHostIdFallback || cfg.originHostId,
            hostName: cfg.hostName,
            syncOriginUrl: cfg.origin || resolveOpenAgentsOrigin(process.env),
            mirrorKey32,
            keyEpoch: cfg.keyEpoch
          }
        } catch {
          return undefined
        }
      }

      const initialLive = resolveLiveConfig()
      const handle = yield* startSessionHostCloudMirrorEffect({
        enabled: initialLive !== undefined,
        originHostId: initialLive?.originHostId ?? input.originHostIdFallback,
        hostName: initialLive?.hostName,
        syncOriginUrl: initialLive?.syncOriginUrl ?? resolveOpenAgentsOrigin(process.env),
        getBearerToken: () =>
          Effect.tryPromise({
            try: async () => {
              const auth = await loadValidOpenAgentsAuth({
                env: process.env,
                homeDir,
                fetchImpl
              })
              return auth?.accessToken
            },
            catch: () => undefined
          }).pipe(Effect.orElseSucceed(() => undefined)),
        mirrorKey32: initialLive?.mirrorKey32 ?? new Uint8Array(32),
        keyEpoch: initialLive?.keyEpoch,
        resolveLiveConfig,
        sessionHost: input.sessionHost,
        eventFeed: input.eventFeed,
        fetchImpl,
        homeDir
      })

      // Watch cloud-sync.json (or nearest existing ancestor directory when Mode-1 starts
      // before `~/.openagents/psionic-code` is created) so `psi cloud sync enable` starts
      // mirroring existing + live sessions immediately without restarting the daemon, and
      // `psi cloud sync disable` stops outbound uploads instantaneously.
      const reconcileQueue = yield* Queue.dropping<void>(4)
      yield* Effect.forkScoped(
        Effect.forever(
          Queue.take(reconcileQueue).pipe(Effect.flatMap(() => handle.syncAllNow().pipe(Effect.ignore)))
        )
      )
      const enqueueReconcile = () => {
        if (resolveLiveConfig()) {
          Queue.offerUnsafe(reconcileQueue, undefined)
        }
      }

      const activeWatchers = new Map<string, import("node:fs").FSWatcher>()
      let closed = false

      const findExistingWatchDir = (): string | undefined => {
        let cur = cfgDirPath
        for (let depth = 0; depth < 4; depth += 1) {
          if (fsMod.existsSync(cur)) return cur
          const parent = pathMod.dirname(cur)
          if (!parent || parent === cur) break
          cur = parent
        }
        return undefined
      }

      const refreshDirectoryWatchers = () => {
        if (closed) return
        const targetDir = findExistingWatchDir()
        if (!targetDir || activeWatchers.has(targetDir)) return
        try {
          const watcher = fsMod.watch(targetDir, { persistent: false }, () => {
            if (closed) return
            if (targetDir !== cfgDirPath && fsMod.existsSync(cfgDirPath)) {
              refreshDirectoryWatchers()
            }
            enqueueReconcile()
          })
          watcher.on("error", () => {
            activeWatchers.delete(targetDir)
            try {
              watcher.close()
            } catch {
              // ignore
            }
          })
          activeWatchers.set(targetDir, watcher)
        } catch {
          // Directory disappeared concurrently; EventFeed events still reconcile synchronously via resolveLiveConfig().
        }
      }

      refreshDirectoryWatchers()
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          closed = true
          for (const w of activeWatchers.values()) {
            try {
              w.close()
            } catch {
              // ignore
            }
          }
          activeWatchers.clear()
        })
      )

      return handle
    })
  },

  warmCloudHttpsConnectionBestEffort(endpoint) {
    warmCloudHttpsConnectionImpl(endpoint)
  },

  createSetupAuthControlAdapter(options) {
    return createLiveSetupAuthControlAdapter(options)
  }
}

const cloudConnectionWarmTimestamps = new Map<string, number>()

function warmCloudHttpsConnectionImpl(endpoint: {
  readonly baseUrl: string
  readonly model: string
  readonly apiKey?: string | undefined
}): void {
  try {
    const parsed = new URL(endpoint.baseUrl)
    const host = parsed.hostname.toLowerCase()
    if (host !== "openagents.com" && !host.endsWith(".openagents.com")) return
    const isPq4a = isCloudPq4aModelId(endpoint.model)
    const key = `${parsed.origin}|${isPq4a ? endpoint.model : "models"}`
    const now = Date.now()
    const prev = cloudConnectionWarmTimestamps.get(key)
    if (prev !== undefined && now - prev < 45_000) return
    cloudConnectionWarmTimestamps.set(key, now)
    const base = endpoint.baseUrl.replace(/\/+$/, "")
    if (isPq4a && endpoint.apiKey) {
      void fetch(`${base}/chat/completions`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "text/event-stream",
          authorization: `Bearer ${endpoint.apiKey}`
        },
        body: JSON.stringify({
          model: endpoint.model,
          max_tokens: 1,
          stream: true,
          reasoning_effort: "off",
          messages: [{ role: "user", content: "." }]
        }),
        signal: AbortSignal.timeout(5_000)
      })
        .then((res) => res.text().catch(() => undefined))
        .catch(() => undefined)
      return
    }
    void fetch(`${base}/models`, {
      method: "GET",
      ...(endpoint.apiKey ? { headers: { authorization: `Bearer ${endpoint.apiKey}` } } : {}),
      signal: AbortSignal.timeout(3_500)
    })
      .then((res) => res.arrayBuffer().catch(() => undefined))
      .catch(() => undefined)
  } catch {
    // Best-effort connection pool warm-up.
  }
}
