import fs from "node:fs"
import path from "node:path"
import {
  OpenCode
} from "@opencode/sdk/effect"
import {
  DynamicToolRegistry
} from "../dynamicTools.ts"
import {
  LspWorkspaceManager
} from "../lspNamespace.ts"
import {
  createConvexSyncPlugin
} from "../convexSyncPlugin.ts"
import {
  createWebSearchPlugin
} from "../webSearchPlugin.ts"
import {
  createRsiOpenCodePlugin
} from "../mcp/rsiOpenCodePlugin.ts"
import {
  AGENT_Q_PROVIDER_ID,
  createAgentQProviderPlugin
} from "../agentQProviderPlugin.ts"
import {
  createNeonProviderPlugin,
  DEFAULT_NEON_MODEL_ID,
  isConfidentialQwen4ModelId,
  OPENAGENTS_PROVIDER_ID
} from "../neonProviderPlugin.ts"
import {
  createPsionicProviderPlugin,
  DEFAULT_ERGO_CONTEXT_TOKENS,
  DEFAULT_ERGO_LOCAL_CONTEXT_TOKENS,
  isPsionicErgoLocalModelId,
  isPsionicErgoModelId,
  isPsionicQwen4ModelId,
  PSIONIC_PROVIDER_ID,
  resolvePsionicQwen4ContextLimit,
  type PsionicProviderPluginOptions,
  type PsionicTurnStatusUpdate,
  type PsionicTurnTelemetry
} from "../psionicProviderPlugin.ts"
import {
  createSubqProviderPlugin,
  SUBQ_PROVIDER_ID
} from "../subqProviderPlugin.ts"
import {
  createFireworksProviderPlugin,
  FIREWORKS_PROVIDER_ID
} from "../fireworksProviderPlugin.ts"
import {
  DEFAULT_PSIONIC_CONTEXT_TOKENS,
  resolveOaWorkerHarnessConfig,
  type OaHarnessDiagnostics
} from "../oaHarnessCore.ts"
import {
  createOaWorkerHarnessPlugin,
  type ActiveProviderAndContext
} from "../oaWorkerHarnessPlugin.ts"
import {
  type OlmicroShadowSidecarCoordinator
} from "../sidecars/olmicroLayer2Sidecars.ts"
import {
  createRemoteHostToolRouterPlugin,
  type RemoteHostExecutionWorldBinding
} from "../sandbox/remoteHostToolRouter.ts"
import {
  type OpenAgentsEngineOptions
} from "./engineTypes.ts"
import {
  defaultConfigBaseDir
} from "./sessionContextParsers.ts"
import { parseModelRef } from "./parseModelRef.ts"

export { parseModelRef }

export const resolvePsionicActiveContextTokens = (
  modelId: string,
  psionic?: PsionicProviderPluginOptions,
  fallbackWindowTokens?: number
): number => {
  if (isPsionicQwen4ModelId(modelId)) {
    return resolvePsionicQwen4ContextLimit(psionic?.getQwen4ContextLimit?.())
  }
  if (isPsionicErgoLocalModelId(modelId)) {
    const rawErgoLocal = psionic?.getErgoLocalContextLimit?.()
    return typeof rawErgoLocal === "number" && Number.isFinite(rawErgoLocal) && rawErgoLocal >= 4096
      ? Math.floor(rawErgoLocal)
      : DEFAULT_ERGO_LOCAL_CONTEXT_TOKENS
  }
  if (isPsionicErgoModelId(modelId)) {
    const rawErgo = psionic?.getErgoContextLimit?.()
    return typeof rawErgo === "number" && Number.isFinite(rawErgo) && rawErgo >= 4096
      ? Math.floor(rawErgo)
      : DEFAULT_ERGO_CONTEXT_TOKENS
  }
  const rawLimit = psionic?.getContextLimit()
  return typeof rawLimit === "number" && Number.isFinite(rawLimit) && rawLimit > 0
    ? Math.max(1024, Math.floor(rawLimit))
    : (fallbackWindowTokens ?? DEFAULT_PSIONIC_CONTEXT_TOKENS)
}

export const resolveProviderDisplayLabel = (activeRef: {
  readonly providerID: string
  readonly id: string
}): string => {
  if (activeRef.providerID === AGENT_Q_PROVIDER_ID) return "Agent Q"
  if (
    activeRef.providerID === OPENAGENTS_PROVIDER_ID &&
    isConfidentialQwen4ModelId(String(activeRef.id))
  ) {
    return "Confidential Cloud · Psionic Qwen 4 Abliterated"
  }
  if (activeRef.providerID === SUBQ_PROVIDER_ID) return "SubQ Savant"
  if (activeRef.providerID === FIREWORKS_PROVIDER_ID) return "Fireworks AI"
  if (activeRef.providerID === PSIONIC_PROVIDER_ID) {
    if (isPsionicQwen4ModelId(String(activeRef.id))) return "Psionic Qwen 4 Abliterated"
    if (isPsionicErgoLocalModelId(String(activeRef.id))) return "Psionic Ergo Local (Metal 4)"
    if (isPsionicErgoModelId(String(activeRef.id))) return "Psionic Ergo 1.1T"
    return "Psionic Local"
  }
  return `${activeRef.providerID}/${activeRef.id}`
}

export const normalizeBase64ForAttachment = (raw: string): string => {
  let cleaned = raw.trim()
  if (cleaned.startsWith("data:")) {
    const comma = cleaned.indexOf(",")
    if (comma >= 0) cleaned = cleaned.slice(comma + 1)
  }
  cleaned = cleaned.replace(/\s+/g, "")
  const rem = cleaned.length % 4
  if (rem > 0) cleaned += "=".repeat(4 - rem)
  return cleaned
}

/**
 * Creates a scoped Effect `Layer` providing `OpenCode.Service` preconfigured with
 * OpenAgents' Neon provider and Convex sync Effect plugins (zero custom sandbox overlays;
 * uses OpenCode's native security and permission handling).
 */
export const makeOpenAgentsOpenCodeLayer = (
  options: OpenAgentsEngineOptions & {
    readonly resolveConversationId: (sessionId: string) => string | null
    readonly getAuthHeader: () => string | null
    readonly getApiOrigin?: (() => string) | undefined
    readonly getBillingTeamId?: (() => string | null) | undefined
    readonly getCwd?: ((sessionID?: string) => string) | undefined
    readonly getPinnedContext?: (() => string) | undefined
    readonly getTimezone?: (() => string) | undefined
    readonly getActiveProviderAndContext?: ((sessionID?: string) => ActiveProviderAndContext) | undefined
    readonly harnessDiagnostics?: OaHarnessDiagnostics | undefined
    readonly isManualCompactionInFlight?: ((sessionID?: string) => boolean) | undefined
    readonly onCompactionCompleted?: ((sessionID: string) => void) | undefined
    readonly onSamplingRepeatBumpChange?: ((sessionID: string, active: boolean, level?: 0 | 1 | 2) => void) | undefined
    readonly isAutonomousTurn?: ((sessionID: string) => boolean) | undefined
    readonly onTurnAcknowledged?: ((sessionID: string) => void) | undefined
    readonly dynamicToolRegistry?: DynamicToolRegistry | undefined
    readonly onNeonTelemetry?: ((telemetry: PsionicTurnTelemetry) => void) | undefined
    readonly onNeonTurnStatus?: ((status: PsionicTurnStatusUpdate) => void) | undefined
    readonly onStreamLoopAborted?:
      | ((info: {
          readonly sessionId?: string | undefined
          readonly reason: string
          readonly channel: "text" | "tool_json"
        }) => void)
      | undefined
    readonly onStreamPhaseChange?:
      | ((
          sessionId: string | undefined,
          phase: "no_output" | "thinking" | "tool_call" | "streaming"
        ) => void)
      | undefined
    readonly registerActiveStreamCanceller?:
      | ((sessionId: string, cancel: (() => void) | null) => void)
      | undefined
    readonly onAuthLost?:
      | ((info: {
          readonly sessionId?: string | undefined
          readonly status: number
          readonly reason: string
        }) => void)
      | undefined
    readonly consumeLatestStepReasoningTokens?: ((sessionID: string) => number | undefined) | undefined
    readonly hasPendingSessionApproval?: ((sessionID: string) => boolean) | undefined
    readonly lspWorkspaceManager?: LspWorkspaceManager | undefined
    readonly sidecarCoordinator?: OlmicroShadowSidecarCoordinator | undefined
    readonly getSessionContainer?:
      | ((sessionID: string) => import("../sandbox/containerToolRouter.ts").SessionContainerBinding | null)
      | undefined
    readonly getSessionRemoteExecution?:
      | ((sessionID: string) => RemoteHostExecutionWorldBinding | null)
      | undefined
    readonly registerWorkspaceContextClearer?:
      | ((clearer: (sessionId: string) => void) => void)
      | undefined
    readonly registerLocalQwenPrewarmBuilder?:
      | ((
          builder: (input: {
            readonly providerID: string
            readonly modelID?: string | undefined
            readonly cwd?: string | undefined
            readonly contextTokens?: number | undefined
          }) => Promise<{
            readonly systemPrompt: string
            readonly tools: ReadonlyArray<import("../harness/prefixStability.ts").CanonicalOpenAiFunctionTool>
          }>
        ) => void)
      | undefined
    readonly getSovereignDelegateOrchestrator?:
      | (() => import("../q/delegates/sovereignDelegates.ts").QSovereignDelegateOrchestrator | null | undefined)
      | undefined
    readonly getGitHubAuth?:
      | ((sessionID?: string) => import("../tools/githubTools.ts").GitHubToolsAuthConfig | null)
      | undefined
    readonly githubFetchImpl?: typeof fetch | undefined
  }
) => {
  const baseCfg = defaultConfigBaseDir()
  const defaultConfigDir = path.join(baseCfg, "opencode")
  const databasePath = options.databasePath ?? path.join(baseCfg, "opencode.db")
  const configDir =
    typeof options.configDir === "string" && options.configDir.trim().length > 0
      ? options.configDir.trim()
      : defaultConfigDir
  const isCustomConfigDir = path.resolve(configDir) !== path.resolve(defaultConfigDir)
  const effectiveSessionsDir =
    options.sessionsDir ?? (isCustomConfigDir ? path.join(configDir, "sessions") : undefined)
  const effectiveStoresDir =
    options.storesDir ?? (isCustomConfigDir ? path.join(configDir, "stores") : undefined)
  const effectiveProjectsDir =
    options.projectsDir ?? (isCustomConfigDir ? path.join(configDir, "projects") : undefined)
  const effectiveIndexDir =
    options.indexDir ?? (isCustomConfigDir ? path.join(configDir, "index") : undefined)
  const effectiveSearchDbPath =
    options.searchDbPath ??
    (isCustomConfigDir ? path.join(configDir, "agent", "conversation-search.sqlite") : undefined)
  const apiOrigin = (options.apiOrigin?.trim() || "https://openagents.com").replace(/\/+$/, "")

  fs.mkdirSync(configDir, { recursive: true })
  if (databasePath !== ":memory:") {
    fs.mkdirSync(path.dirname(databasePath), { recursive: true })
  }

  const resolvedHarness = resolveOaWorkerHarnessConfig(options.harness)

  const neonPlugin = createNeonProviderPlugin({
    getApiOrigin: () => (options.getApiOrigin?.()?.trim() || apiOrigin).replace(/\/+$/, ""),
    ...(options.inferenceUrl !== undefined ? { getInferenceUrl: () => options.inferenceUrl ?? "" } : {}),
    getAuthHeader: options.getAuthHeader,
    ...(options.getBillingTeamId !== undefined
      ? { getBillingTeamId: options.getBillingTeamId }
      : {}),
    ...(options.refreshAuthHeader !== undefined
      ? { refreshAuthHeader: options.refreshAuthHeader }
      : {}),
    requireAuth: options.requireAuth,
    ...(options.getPinnedContext !== undefined ? { getPinnedContext: options.getPinnedContext } : {}),
    ...(options.onNeonTelemetry !== undefined ? { onTelemetry: options.onNeonTelemetry } : {}),
    ...(options.onNeonTurnStatus !== undefined ? { onTurnStatus: options.onNeonTurnStatus } : {}),
    ...(options.enableRequestCompression !== undefined
      ? { enableRequestCompression: options.enableRequestCompression }
      : {}),
    ...(options.minCompressBytes !== undefined
      ? { minCompressBytes: options.minCompressBytes }
      : {}),
    ...(options.preserveThoughtSignatures !== undefined
      ? { preserveThoughtSignatures: options.preserveThoughtSignatures }
      : {}),
    enableStreamLoopGuard: resolvedHarness.enabled && resolvedHarness.streamLoopGuard,
    ...(options.onStreamLoopAborted !== undefined
      ? { onStreamLoopAborted: options.onStreamLoopAborted }
      : {}),
    ...(options.onStreamPhaseChange !== undefined
      ? { onStreamPhaseChange: options.onStreamPhaseChange }
      : {}),
    ...(options.registerActiveStreamCanceller !== undefined
      ? { registerActiveStreamCanceller: options.registerActiveStreamCanceller }
      : {}),
    ...(options.onAuthLost !== undefined ? { onAuthLost: options.onAuthLost } : {}),
    includeDefaultSystemNotice: !resolvedHarness.enabled
  })

  const harnessPlugin = createOaWorkerHarnessPlugin({
    getCwd: options.getCwd ?? (() => options.cwd),
    ...(options.getPinnedContext !== undefined ? { getPinnedContext: options.getPinnedContext } : {}),
    ...(options.getTimezone !== undefined ? { getTimezone: options.getTimezone } : {}),
    ...(options.getActiveProviderAndContext !== undefined
      ? { getActiveProviderAndContext: options.getActiveProviderAndContext }
      : {}),
    config: resolvedHarness,
    ...(options.harnessDiagnostics !== undefined ? { diagnostics: options.harnessDiagnostics } : {}),
    ...(options.isManualCompactionInFlight !== undefined
      ? { isManualCompactionInFlight: options.isManualCompactionInFlight }
      : {}),
    ...(options.onCompactionCompleted !== undefined
      ? { onCompactionCompleted: options.onCompactionCompleted }
      : {}),
    ...(options.onSamplingRepeatBumpChange !== undefined
      ? { onSamplingRepeatBumpChange: options.onSamplingRepeatBumpChange }
      : {}),
    ...(options.isAutonomousTurn !== undefined ? { isAutonomousTurn: options.isAutonomousTurn } : {}),
    ...(options.onTurnAcknowledged !== undefined ? { onTurnAcknowledged: options.onTurnAcknowledged } : {}),
    ...(options.dynamicToolRegistry !== undefined ? { dynamicToolRegistry: options.dynamicToolRegistry } : {}),
    ...(options.speculativeCompaction !== undefined
      ? { speculativeCompaction: options.speculativeCompaction }
      : {}),
    ...(effectiveSessionsDir !== undefined ? { sessionsDir: effectiveSessionsDir } : {}),
    ...(options.toolOutputQuotaBytes !== undefined
      ? { toolOutputQuotaBytes: options.toolOutputQuotaBytes }
      : {}),
    ...(effectiveStoresDir !== undefined ? { storesDir: effectiveStoresDir } : {}),
    ...(options.personalStoreScope !== undefined
      ? { personalStoreScope: options.personalStoreScope }
      : {}),
    ...(options.storeQuotaBytes !== undefined ? { storeQuotaBytes: options.storeQuotaBytes } : {}),
    ...(effectiveSearchDbPath !== undefined ? { searchDbPath: effectiveSearchDbPath } : {}),
    ...(effectiveProjectsDir !== undefined ? { projectsDir: effectiveProjectsDir } : {}),
    ...(options.localMemoryEncryptionKey !== undefined
      ? { localMemoryEncryptionKey: options.localMemoryEncryptionKey }
      : {}),
    ...(options.localTranscriptEncryptionKey !== undefined
      ? { localTranscriptEncryptionKey: options.localTranscriptEncryptionKey }
      : {}),
    ...(effectiveIndexDir !== undefined ? { indexDir: effectiveIndexDir } : {}),
    ...(options.consumeLatestStepReasoningTokens !== undefined
      ? { consumeLatestStepReasoningTokens: options.consumeLatestStepReasoningTokens }
      : {}),
    ...(options.hasPendingSessionApproval !== undefined
      ? { hasPendingSessionApproval: options.hasPendingSessionApproval }
      : {}),
    ...(options.lspWorkspaceManager !== undefined
      ? { lspWorkspaceManager: options.lspWorkspaceManager }
      : {}),
    ...(options.sidecarCoordinator !== undefined
      ? { sidecarCoordinator: options.sidecarCoordinator }
      : {}),
    ...(options.getSessionContainer !== undefined
      ? { getSessionContainer: options.getSessionContainer }
      : {}),
    ...((options.getSovereignDelegateOrchestrator !== undefined ||
      options.sovereignDelegateOrchestrator !== undefined)
      ? {
          getSovereignDelegateOrchestrator:
            options.getSovereignDelegateOrchestrator ??
            (() => options.sovereignDelegateOrchestrator)
        }
      : {}),
    ...(options.getEnabledExternalDelegates !== undefined
      ? { getEnabledExternalDelegates: options.getEnabledExternalDelegates }
      : {}),
    ...(options.getGitHubAuth !== undefined
      ? { getGitHubAuth: options.getGitHubAuth }
      : {}),
    ...(options.githubFetchImpl !== undefined
      ? { githubFetchImpl: options.githubFetchImpl }
      : {}),
    ...(options.registerLocalQwenPrewarmBuilder !== undefined
      ? { registerLocalQwenPrewarmBuilder: options.registerLocalQwenPrewarmBuilder }
      : {}),
    resolveConversationId: options.resolveConversationId
  })

  const convexPlugin = createConvexSyncPlugin({
    resolveConversationId: options.resolveConversationId,
    ...(options.onStreamDelta !== undefined ? { onStreamDelta: options.onStreamDelta } : {}),
    ...(options.onTurnComplete !== undefined ? { onTurnComplete: options.onTurnComplete } : {})
  })

  const webSearchPlugin = createWebSearchPlugin()

  const agentQPlugin = createAgentQProviderPlugin({
    ...(options.psionic?.ensureQwen4ServerBaseUrl
      ? { ensureQwen4ServerBaseUrl: options.psionic.ensureQwen4ServerBaseUrl }
      : {}),
    ...(options.psionic?.restartQwen4Server
      ? { restartQwen4Server: options.psionic.restartQwen4Server }
      : {}),
    ...(options.psionic?.getQwen4ContextLimit
      ? { getContextLimit: options.psionic.getQwen4ContextLimit }
      : {}),
    ...(options.psionic?.isQwen4VisionReady
      ? { isVisionReady: options.psionic.isQwen4VisionReady }
      : {}),
    ...(options.psionic?.isQwen4MtpActive
      ? { isMtpActive: options.psionic.isQwen4MtpActive }
      : {}),
    ...(options.psionic?.onTelemetry ? { onTelemetry: options.psionic.onTelemetry } : {}),
    ...(options.psionic?.onQwen4StreamProgress
      ? { onStreamProgress: options.psionic.onQwen4StreamProgress }
      : {}),
    ...(options.psionic?.onTurnStatus ? { onTurnStatus: options.psionic.onTurnStatus } : {}),
    ...(options.psionic?.shouldBumpSampling
      ? { shouldBumpSampling: options.psionic.shouldBumpSampling }
      : {}),
    ...(options.onStreamPhaseChange ? { onStreamPhaseChange: options.onStreamPhaseChange } : {}),
    ...(options.registerActiveStreamCanceller
      ? { registerActiveStreamCanceller: options.registerActiveStreamCanceller }
      : {}),
    ...(options.registerWorkspaceContextClearer
      ? { registerWorkspaceContextClearer: options.registerWorkspaceContextClearer }
      : {}),
    ...options.agentQ,
    onClassEExecReceipt: (receipt) => {
      if (options.harnessDiagnostics) {
        options.harnessDiagnostics.qClassEExecCalls += 1
        if (
          !receipt.ok &&
          receipt.code !== "constraint_refused"
        ) {
          options.harnessDiagnostics.qClassEExecRefusals += 1
        }
      }
      options.agentQ?.onClassEExecReceipt?.(receipt)
    }
  })

  const psionicPlugins = options.psionic
    ? [
        createPsionicProviderPlugin({
          ...options.psionic,
          ...(options.onStreamPhaseChange !== undefined
            ? { onStreamPhaseChange: options.onStreamPhaseChange }
            : {}),
          ...(options.registerActiveStreamCanceller !== undefined
            ? { registerActiveStreamCanceller: options.registerActiveStreamCanceller }
            : {})
        })
      ]
    : []
  const subqPlugins = options.subq
    ? [createSubqProviderPlugin(options.subq)]
    : []

  const fireworksPlugins = options.fireworks
    ? [createFireworksProviderPlugin(options.fireworks)]
    : []

  const rsiPlugins =
    options.rsi === false
      ? []
      : [
          createRsiOpenCodePlugin({
            getApiOrigin: () => apiOrigin,
            getAuthHeader: options.getAuthHeader,
            ...(options.refreshAuthHeader !== undefined
              ? { refreshAuthHeader: options.refreshAuthHeader }
              : {}),
            resolveCwd: options.getCwd ?? (() => options.cwd),
            resolveConversationId: options.resolveConversationId,
            ...(options.rsi ?? {})
          })
        ]

  const remoteExecutionPlugins = options.getSessionRemoteExecution
    ? [
        createRemoteHostToolRouterPlugin({
          resolveSessionExecutionWorld: (sid) => options.getSessionRemoteExecution?.(sid) ?? null
        })
      ]
    : []

  return OpenCode.layer({
    app: { name: "openagents", version: "1.0.0" },
    database: { path: databasePath },
    config: {
      directory: configDir,
      project: false,
      claude: false,
      content: JSON.stringify({
        model: `${OPENAGENTS_PROVIDER_ID}/${DEFAULT_NEON_MODEL_ID}`,
        ...(options.psionic !== undefined || options.agentQ !== undefined
          ? {
              // Use percentage buffer (10% of active context window) + bounded recent tail (`keep.tokens: 2048`
              // instead of OpenCode's 15,000-token default) so 32K/16K/8K local Inkling and 256K Agent Q free >= 50% of the
              // context window on compaction and never double-compact 1–2 turns later (#14223, #14376).
              compaction: {
                buffer: "10%",
                background: false,
                keep: { tokens: 2048 }
              }
            }
          : {})
      })
    },
    instructions: { claude: false },
    fs: { filewatcher: false, fff: false },
    plugins: [
      agentQPlugin,
      neonPlugin,
      ...psionicPlugins,
      ...subqPlugins,
      ...fireworksPlugins,
      ...rsiPlugins,
      harnessPlugin,
      convexPlugin,
      webSearchPlugin,
      ...remoteExecutionPlugins,
      ...(options.extraPlugins ?? [])
    ]
  })
}

