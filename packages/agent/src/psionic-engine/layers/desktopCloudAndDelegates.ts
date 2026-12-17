/**
 * `DesktopCloudAndDelegatesLayer` — Pure Effect v4 Desktop & `OpenAgentsEngine` layer
 * (`Wave 4B` / `#14810`).
 *
 * Wires Desktop's cloud & local inference providers (`NeonProvider`, `AgentQSplitRouter`,
 * `PsionicLocal`, `Fireworks`, `SubQ`), plugins/tools (`Swarm`, `CoworkVm`, `ClaudeDelegate`,
 * `AntigravityDelegate`, `WebSearch`, `Rsi`, `RemoteHostToolRouter`, `ContainerToolRouter`,
 * `DynamicToolRegistry`), and hooks (`ConvexSync`, `OaWorkerHarness`) directly onto
 * `PsionicEngine` (`SessionRunner` + `ToolPipeline` + `TurnStepExecutor` + `SessionEventBus`)
 * and `ServerFetch.make` / `ServerConnection.resolve`.
 *
 * PURITY INVARIANT (`08-v02-local-only-audit.md`):
 * This module MUST NOT be statically imported from `packages/agent/src/psionic-engine/index.ts`
 * or any module bundled into `apps/psionic-code` `v0.2`.
 */
import fs from "node:fs"
import path from "node:path"
import type { Plugin } from "@opencode/plugin/effect"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import {
  createAgentQProviderPlugin,
  type AgentQProviderPluginOptions,
  type ResolvedAgentQInferenceRoute
} from "../../agentQProviderPlugin.ts"
import {
  resolve as resolveServerConnection,
  type ResolvedServerConnection,
  type ResolveServerConnectionOptions
} from "../../client/serverConnection.ts"
import { createConvexSyncPlugin } from "../../convexSyncPlugin.ts"
import {
  createAntigravityDelegatePlugin,
  type AntigravityDelegateOpenCodePluginOptions
} from "../../delegates/antigravityDelegatePlugin.ts"
import {
  createClaudeDelegatePlugin,
  type ClaudeDelegateOpenCodePluginOptions
} from "../../delegates/claudeDelegatePlugin.ts"
import { DynamicToolRegistry } from "../../dynamicTools.ts"
import type { OpenAgentsEngineOptions } from "../../engine/engineTypes.ts"
import {
  makePsionicRuntimeBackendLayer,
  PsionicBackendService,
  type PsionicRuntimeBackend
} from "../../engine/psionic-backend/index.ts"
import { defaultConfigBaseDir } from "../../engine/sessionContextParsers.ts"
import { createFireworksProviderPlugin } from "../../fireworksProviderPlugin.ts"
import { LspWorkspaceManager } from "../../lspNamespace.ts"
import { createRsiOpenCodePlugin } from "../../mcp/rsiOpenCodePlugin.ts"
import {
  createSwarmOpenCodePlugin,
  type SwarmOpenCodePluginOptions
} from "../../mcp/swarmOpenCodePlugin.ts"
import {
  createNeonProviderPlugin,
  DEFAULT_NEON_MODEL_ID,
  OPENAGENTS_PROVIDER_ID
} from "../../neonProviderPlugin.ts"
import { resolveOaWorkerHarnessConfig, type OaHarnessDiagnostics } from "../../oaHarnessCore.ts"
import { createOaWorkerHarnessPlugin, type ActiveProviderAndContext } from "../../oaWorkerHarnessPlugin.ts"
import {
  createPsionicProviderPlugin,
  type PsionicTurnStatusUpdate,
  type PsionicTurnTelemetry
} from "../../psionicProviderPlugin.ts"
import type { SessionContainerBinding } from "../../sandbox/containerToolRouter.ts"
import {
  createRemoteHostToolRouterPlugin,
  type RemoteHostExecutionWorldBinding
} from "../../sandbox/remoteHostToolRouter.ts"
import { make as makeServerFetch, type ServerFetchOptions } from "../../server/fetch.ts"
import type { OlmicroShadowSidecarCoordinator } from "../../sidecars/olmicroLayer2Sidecars.ts"
import { createSubqProviderPlugin } from "../../subqProviderPlugin.ts"
import { createWebSearchPlugin } from "../../webSearchPlugin.ts"
import {
  compilePsionicEngineLayer,
  type PsionicEngineServices
} from "../index.ts"

export interface DesktopCloudAndDelegatesLayerOptions extends OpenAgentsEngineOptions {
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
  readonly onStreamLoopAborted?: ((info: { readonly sessionId?: string | undefined; readonly reason: string; readonly channel: "text" | "tool_json" }) => void) | undefined
  readonly onStreamPhaseChange?: ((sessionId: string | undefined, phase: "no_output" | "thinking" | "tool_call" | "streaming") => void) | undefined
  readonly registerActiveStreamCanceller?: ((sessionId: string, cancel: (() => void) | null) => void) | undefined
  readonly onAuthLost?: ((info: { readonly sessionId?: string | undefined; readonly status: number; readonly reason: string }) => void) | undefined
  readonly consumeLatestStepReasoningTokens?: ((sessionID: string) => number | undefined) | undefined
  readonly hasPendingSessionApproval?: ((sessionID: string) => boolean) | undefined
  readonly lspWorkspaceManager?: LspWorkspaceManager | undefined
  readonly sidecarCoordinator?: OlmicroShadowSidecarCoordinator | undefined
  readonly getSessionContainer?: ((sessionID: string) => SessionContainerBinding | null) | undefined
  readonly getSessionRemoteExecution?: ((sessionID: string) => RemoteHostExecutionWorldBinding | null) | undefined
  readonly registerWorkspaceContextClearer?: ((clearer: (sessionId: string) => void) => void) | undefined
  readonly registerLocalQwenPrewarmBuilder?: ((builder: (input: { readonly providerID: string; readonly modelID?: string | undefined; readonly cwd?: string | undefined; readonly contextTokens?: number | undefined }) => Promise<{ readonly systemPrompt: string; readonly tools: ReadonlyArray<import("../../harness/prefixStability.ts").CanonicalOpenAiFunctionTool> }>) => void) | undefined
  readonly getSovereignDelegateOrchestrator?: (() => import("../../q/delegates/sovereignDelegates.ts").QSovereignDelegateOrchestrator | null | undefined) | undefined
  readonly getGitHubAuth?: ((sessionID?: string) => import("../../tools/githubTools.ts").GitHubToolsAuthConfig | null) | undefined
  readonly githubFetchImpl?: typeof fetch | undefined
  /** Optional Desktop-specific delegate & sidecar plugin bindings. */
  readonly agentQSplitRouter?: { readonly resolveInferenceRoute: (sessionId?: string) => Promise<ResolvedAgentQInferenceRoute | null | undefined> } | undefined
  readonly swarm?: SwarmOpenCodePluginOptions | undefined
  readonly coworkVmPlugin?: Plugin.Plugin | undefined
  readonly claudeDelegate?: ClaudeDelegateOpenCodePluginOptions | undefined
  readonly antigravityDelegate?: AntigravityDelegateOpenCodePluginOptions | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly serverConnection?: ResolveServerConnectionOptions | undefined
  readonly inProcessServerFetch?: ServerFetchOptions | undefined
}

export interface DesktopCloudAndDelegatesRuntime {
  readonly backend: PsionicRuntimeBackend
  readonly serverConnection?: ResolvedServerConnection | undefined
  readonly inProcessFetch?: ((request: Request) => Promise<Response>) | undefined
}

export class DesktopCloudAndDelegatesService extends Context.Service<
  DesktopCloudAndDelegatesService,
  DesktopCloudAndDelegatesRuntime
>()("@openagentsinc/agent/psionic-engine/layers/DesktopCloudAndDelegatesService") {}

export function buildDesktopCloudAndDelegatesPlugins(
  options: DesktopCloudAndDelegatesLayerOptions
): {
  readonly plugins: ReadonlyArray<Plugin.Plugin>
  readonly configDir: string
  readonly databasePath: string
  readonly effectiveSessionsDir: string | undefined
} {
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
    ...(options.getBillingTeamId !== undefined ? { getBillingTeamId: options.getBillingTeamId } : {}),
    ...(options.refreshAuthHeader !== undefined ? { refreshAuthHeader: options.refreshAuthHeader } : {}),
    requireAuth: options.requireAuth,
    ...(options.getPinnedContext !== undefined ? { getPinnedContext: options.getPinnedContext } : {}),
    ...(options.onNeonTelemetry !== undefined ? { onTelemetry: options.onNeonTelemetry } : {}),
    ...(options.onNeonTurnStatus !== undefined ? { onTurnStatus: options.onNeonTurnStatus } : {}),
    ...(options.enableRequestCompression !== undefined ? { enableRequestCompression: options.enableRequestCompression } : {}),
    ...(options.minCompressBytes !== undefined ? { minCompressBytes: options.minCompressBytes } : {}),
    ...(options.preserveThoughtSignatures !== undefined ? { preserveThoughtSignatures: options.preserveThoughtSignatures } : {}),
    enableStreamLoopGuard: resolvedHarness.enabled && resolvedHarness.streamLoopGuard,
    ...(options.onStreamLoopAborted !== undefined ? { onStreamLoopAborted: options.onStreamLoopAborted } : {}),
    ...(options.onStreamPhaseChange !== undefined ? { onStreamPhaseChange: options.onStreamPhaseChange } : {}),
    ...(options.registerActiveStreamCanceller !== undefined ? { registerActiveStreamCanceller: options.registerActiveStreamCanceller } : {}),
    ...(options.onAuthLost !== undefined ? { onAuthLost: options.onAuthLost } : {}),
    includeDefaultSystemNotice: !resolvedHarness.enabled
  })

  const harnessPlugin = createOaWorkerHarnessPlugin({
    getCwd: options.getCwd ?? (() => options.cwd),
    ...(options.getPinnedContext !== undefined ? { getPinnedContext: options.getPinnedContext } : {}),
    ...(options.getTimezone !== undefined ? { getTimezone: options.getTimezone } : {}),
    ...(options.getActiveProviderAndContext !== undefined ? { getActiveProviderAndContext: options.getActiveProviderAndContext } : {}),
    config: resolvedHarness,
    ...(options.harnessDiagnostics !== undefined ? { diagnostics: options.harnessDiagnostics } : {}),
    ...(options.isManualCompactionInFlight !== undefined ? { isManualCompactionInFlight: options.isManualCompactionInFlight } : {}),
    ...(options.onCompactionCompleted !== undefined ? { onCompactionCompleted: options.onCompactionCompleted } : {}),
    ...(options.onSamplingRepeatBumpChange !== undefined ? { onSamplingRepeatBumpChange: options.onSamplingRepeatBumpChange } : {}),
    ...(options.isAutonomousTurn !== undefined ? { isAutonomousTurn: options.isAutonomousTurn } : {}),
    ...(options.onTurnAcknowledged !== undefined ? { onTurnAcknowledged: options.onTurnAcknowledged } : {}),
    ...(options.dynamicToolRegistry !== undefined ? { dynamicToolRegistry: options.dynamicToolRegistry } : {}),
    ...(options.speculativeCompaction !== undefined ? { speculativeCompaction: options.speculativeCompaction } : {}),
    ...(effectiveSessionsDir !== undefined ? { sessionsDir: effectiveSessionsDir } : {}),
    ...(options.toolOutputQuotaBytes !== undefined ? { toolOutputQuotaBytes: options.toolOutputQuotaBytes } : {}),
    ...(effectiveStoresDir !== undefined ? { storesDir: effectiveStoresDir } : {}),
    ...(options.personalStoreScope !== undefined ? { personalStoreScope: options.personalStoreScope } : {}),
    ...(options.storeQuotaBytes !== undefined ? { storeQuotaBytes: options.storeQuotaBytes } : {}),
    ...(effectiveSearchDbPath !== undefined ? { searchDbPath: effectiveSearchDbPath } : {}),
    ...(effectiveProjectsDir !== undefined ? { projectsDir: effectiveProjectsDir } : {}),
    ...(options.localMemoryEncryptionKey !== undefined ? { localMemoryEncryptionKey: options.localMemoryEncryptionKey } : {}),
    ...(options.localTranscriptEncryptionKey !== undefined ? { localTranscriptEncryptionKey: options.localTranscriptEncryptionKey } : {}),
    ...(effectiveIndexDir !== undefined ? { indexDir: effectiveIndexDir } : {}),
    ...(options.consumeLatestStepReasoningTokens !== undefined ? { consumeLatestStepReasoningTokens: options.consumeLatestStepReasoningTokens } : {}),
    ...(options.hasPendingSessionApproval !== undefined ? { hasPendingSessionApproval: options.hasPendingSessionApproval } : {}),
    ...(options.lspWorkspaceManager !== undefined ? { lspWorkspaceManager: options.lspWorkspaceManager } : {}),
    ...(options.sidecarCoordinator !== undefined ? { sidecarCoordinator: options.sidecarCoordinator } : {}),
    ...(options.getSessionContainer !== undefined ? { getSessionContainer: options.getSessionContainer } : {}),
    ...((options.getSovereignDelegateOrchestrator !== undefined || options.sovereignDelegateOrchestrator !== undefined)
      ? { getSovereignDelegateOrchestrator: options.getSovereignDelegateOrchestrator ?? (() => options.sovereignDelegateOrchestrator) }
      : {}),
    ...(options.getEnabledExternalDelegates !== undefined ? { getEnabledExternalDelegates: options.getEnabledExternalDelegates } : {}),
    ...(options.getGitHubAuth !== undefined ? { getGitHubAuth: options.getGitHubAuth } : {}),
    ...(options.githubFetchImpl !== undefined ? { githubFetchImpl: options.githubFetchImpl } : {}),
    ...(options.registerLocalQwenPrewarmBuilder !== undefined ? { registerLocalQwenPrewarmBuilder: options.registerLocalQwenPrewarmBuilder } : {}),
    resolveConversationId: options.resolveConversationId
  })

  const agentQMerged: AgentQProviderPluginOptions = {
    ...(options.psionic?.ensureQwen4ServerBaseUrl ? { ensureQwen4ServerBaseUrl: options.psionic.ensureQwen4ServerBaseUrl } : {}),
    ...(options.psionic?.restartQwen4Server ? { restartQwen4Server: options.psionic.restartQwen4Server } : {}),
    ...(options.psionic?.getQwen4ContextLimit ? { getContextLimit: options.psionic.getQwen4ContextLimit } : {}),
    ...(options.psionic?.isQwen4VisionReady ? { isVisionReady: options.psionic.isQwen4VisionReady } : {}),
    ...(options.psionic?.isQwen4MtpActive ? { isMtpActive: options.psionic.isQwen4MtpActive } : {}),
    ...(options.psionic?.onTelemetry ? { onTelemetry: options.psionic.onTelemetry } : {}),
    ...(options.psionic?.onQwen4StreamProgress ? { onStreamProgress: options.psionic.onQwen4StreamProgress } : {}),
    ...(options.psionic?.onTurnStatus ? { onTurnStatus: options.psionic.onTurnStatus } : {}),
    ...(options.psionic?.shouldBumpSampling ? { shouldBumpSampling: options.psionic.shouldBumpSampling } : {}),
    ...(options.onStreamPhaseChange ? { onStreamPhaseChange: options.onStreamPhaseChange } : {}),
    ...(options.registerActiveStreamCanceller ? { registerActiveStreamCanceller: options.registerActiveStreamCanceller } : {}),
    ...(options.registerWorkspaceContextClearer ? { registerWorkspaceContextClearer: options.registerWorkspaceContextClearer } : {}),
    ...(options.agentQSplitRouter ? { resolveInferenceRoute: options.agentQSplitRouter.resolveInferenceRoute } : {}),
    ...options.agentQ,
    onClassEExecReceipt: (receipt) => {
      if (options.harnessDiagnostics) {
        options.harnessDiagnostics.qClassEExecCalls += 1
        if (!receipt.ok && receipt.code !== "constraint_refused") {
          options.harnessDiagnostics.qClassEExecRefusals += 1
        }
      }
      options.agentQ?.onClassEExecReceipt?.(receipt)
    }
  }

  const plugins: Array<Plugin.Plugin> = [
    createAgentQProviderPlugin(agentQMerged),
    neonPlugin,
    ...(options.psionic
      ? [
          createPsionicProviderPlugin({
            ...options.psionic,
            ...(options.onStreamPhaseChange !== undefined ? { onStreamPhaseChange: options.onStreamPhaseChange } : {}),
            ...(options.registerActiveStreamCanceller !== undefined ? { registerActiveStreamCanceller: options.registerActiveStreamCanceller } : {})
          })
        ]
      : []),
    ...(options.subq ? [createSubqProviderPlugin(options.subq)] : []),
    ...(options.fireworks ? [createFireworksProviderPlugin(options.fireworks)] : []),
    ...(options.rsi === false
      ? []
      : [
          createRsiOpenCodePlugin({
            getApiOrigin: () => apiOrigin,
            getAuthHeader: options.getAuthHeader,
            ...(options.refreshAuthHeader !== undefined ? { refreshAuthHeader: options.refreshAuthHeader } : {}),
            resolveCwd: options.getCwd ?? (() => options.cwd),
            resolveConversationId: options.resolveConversationId,
            ...(options.rsi ?? {})
          })
        ]),
    ...(options.swarm ? [createSwarmOpenCodePlugin(options.swarm)] : []),
    ...(options.coworkVmPlugin ? [options.coworkVmPlugin] : []),
    ...(options.claudeDelegate ? [createClaudeDelegatePlugin(options.claudeDelegate)] : []),
    ...(options.antigravityDelegate ? [createAntigravityDelegatePlugin(options.antigravityDelegate)] : []),
    harnessPlugin,
    createConvexSyncPlugin({
      resolveConversationId: options.resolveConversationId,
      ...(options.onStreamDelta !== undefined ? { onStreamDelta: options.onStreamDelta } : {}),
      ...(options.onTurnComplete !== undefined ? { onTurnComplete: options.onTurnComplete } : {})
    }),
    createWebSearchPlugin(),
    ...(options.getSessionRemoteExecution
      ? [
          createRemoteHostToolRouterPlugin({
            resolveSessionExecutionWorld: (sid) => options.getSessionRemoteExecution?.(sid) ?? null
          })
        ]
      : []),
    ...(options.extraPlugins ?? [])
  ]

  return { plugins, configDir, databasePath, effectiveSessionsDir }
}

export function makeDesktopCloudAndDelegatesLayer(
  options: DesktopCloudAndDelegatesLayerOptions
): Layer.Layer<PsionicBackendService | DesktopCloudAndDelegatesService | PsionicEngineServices> {
  const { plugins, configDir, databasePath, effectiveSessionsDir } =
    buildDesktopCloudAndDelegatesPlugins(options)

  const engineLayer = compilePsionicEngineLayer({
    sessionId: "desktop-host"
  })

  const backendLayer = makePsionicRuntimeBackendLayer({
    cwd: options.cwd,
    configDir,
    databasePath,
    sessionsDir: effectiveSessionsDir,
    defaultModel: `${OPENAGENTS_PROVIDER_ID}/${DEFAULT_NEON_MODEL_ID}`,
    plugins,
    fetchImpl: options.fetchImpl
  })

  const combinedServiceLayer = Layer.effect(
    DesktopCloudAndDelegatesService,
    Effect.gen(function* () {
      const backend = yield* PsionicBackendService
      const serverConnection = options.serverConnection
        ? yield* resolveServerConnection(options.serverConnection).pipe(
            Effect.orElseSucceed(() => undefined)
          )
        : undefined
      const inProcessFetch = options.inProcessServerFetch
        ? yield* makeServerFetch(options.inProcessServerFetch)
        : undefined
      return {
        backend,
        ...(serverConnection ? { serverConnection } : {}),
        ...(inProcessFetch ? { inProcessFetch } : {})
      } satisfies DesktopCloudAndDelegatesRuntime
    })
  ).pipe(Layer.provide(backendLayer))

  return Layer.mergeAll(engineLayer, backendLayer, combinedServiceLayer)
}

export { PsionicBackendService, type PsionicRuntimeBackend }
