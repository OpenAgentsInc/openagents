/**
 * `DesktopCloudAndDelegatesLayer` — Pure Effect v4 Desktop & `OpenAgentsEngine` layer
 * (`Wave 4B` / `#14810`).
 *
 * Wires Desktop's cloud & local inference providers (`NeonProvider`, `AgentQSplitRouter`,
 * `PsionicLocal`, `Fireworks`, `SubQ`), plugins/tools (`Swarm`, `CoworkVm`, `ClaudeDelegate`,
 * `AntigravityDelegate`, `WebSearch`, `Rsi`, `RemoteHostToolRouter`, `ContainerToolRouter`,
 * `DynamicToolRegistry`), and hooks (`CloudSync`, `OaWorkerHarness`) directly onto
 * `PsionicEngine` (`SessionRunner` + `ToolPipeline` + `TurnStepExecutor` + `SessionEventBus`)
 * and `ServerFetch.make` / `ServerConnection.resolve`.
 *
 * PURITY INVARIANT (`08-v02-local-only-audit.md`):
 * This module MUST NOT be statically imported from `packages/agent/src/psionic-engine/index.ts`
 * or any module bundled into `apps/psionic-code` `v0.2`.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  CORE_PLUGIN_IDS,
  DOMAIN_FIRST_PARTY_PLUGIN_IDS,
  resolveActiveCorePluginIds
} from "@openagentsinc/shared/core-plugin-catalog.ts"
import type { Plugin } from "../../engine/pluginContract.ts"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import {
  resolve as resolveServerConnection,
  type ResolvedServerConnection,
  type ResolveServerConnectionOptions
} from "../../client/serverConnection.ts"
import {
  createCloudSyncPlugin,
  isCloudSyncPluginId,
  normalizeCloudSyncPluginId
} from "../../cloudSyncPlugin.ts"
import { DynamicToolRegistry } from "../../dynamicTools.ts"
import type { OpenAgentsEngineOptions } from "../../engine/engineTypes.ts"
import { makeDesktopPluginRuntimeLayer } from "./desktopPluginRuntime.ts"
import { PsionicBackendService, type PsionicRuntimeBackend } from "./desktopPluginTypes.ts"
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
import {
  createOaWorkerHarnessPlugin,
  type ActiveProviderAndContext
} from "../../oaWorkerHarnessPlugin.ts"
import {
  createPsionicProviderPlugin,
  type PsionicTurnStatusUpdate,
  type PsionicTurnTelemetry
} from "../../psionicProviderPlugin.ts"
import type { SessionContainerBinding } from "../../sandbox/containerToolRouter.ts"
import { make as makeServerFetch, type ServerFetchOptions } from "../../server/fetch.ts"
import type { OlmicroShadowSidecarCoordinator } from "../../sidecars/olmicroLayer2Sidecars.ts"
import { createWebSearchPlugin } from "../../webSearchPlugin.ts"
import { compilePsionicEngineLayer, type PsionicEngineServices } from "../index.ts"

export interface DesktopCloudAndDelegatesLayerOptions extends OpenAgentsEngineOptions {
  readonly resolveConversationId: (sessionId: string) => string | null
  readonly getAuthHeader: () => string | null
  readonly getApiOrigin?: (() => string) | undefined
  readonly getBillingTeamId?: (() => string | null) | undefined
  readonly getCwd?: ((sessionID?: string) => string) | undefined
  readonly getPinnedContext?: (() => string) | undefined
  readonly getTimezone?: (() => string) | undefined
  readonly getActiveProviderAndContext?:
    | ((sessionID?: string) => ActiveProviderAndContext)
    | undefined
  readonly harnessDiagnostics?: OaHarnessDiagnostics | undefined
  readonly isManualCompactionInFlight?: ((sessionID?: string) => boolean) | undefined
  readonly onCompactionCompleted?: ((sessionID: string) => void) | undefined
  readonly onSamplingRepeatBumpChange?:
    | ((sessionID: string, active: boolean, level?: 0 | 1 | 2) => void)
    | undefined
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
  readonly consumeLatestStepReasoningTokens?:
    | ((sessionID: string) => number | undefined)
    | undefined
  readonly hasPendingSessionApproval?: ((sessionID: string) => boolean) | undefined
  readonly lspWorkspaceManager?: LspWorkspaceManager | undefined
  readonly sidecarCoordinator?: OlmicroShadowSidecarCoordinator | undefined
  readonly getSessionContainer?: ((sessionID: string) => SessionContainerBinding | null) | undefined
  readonly registerLocalQwenPrewarmBuilder?:
    | ((
        builder: (input: {
          readonly providerID: string
          readonly modelID?: string | undefined
          readonly cwd?: string | undefined
          readonly contextTokens?: number | undefined
        }) => Promise<{
          readonly systemPrompt: string
          readonly tools: ReadonlyArray<
            import("../../harness/prefixStability.ts").CanonicalOpenAiFunctionTool
          >
        }>
      ) => void)
    | undefined
  readonly getGitHubAuth?:
    | ((sessionID?: string) => import("../../tools/githubTools.ts").GitHubToolsAuthConfig | null)
    | undefined
  readonly githubFetchImpl?: typeof fetch | undefined
  /** Optional Desktop-specific sidecar plugin bindings. */
  readonly swarm?: SwarmOpenCodePluginOptions | undefined
  readonly coworkVmPlugin?: Plugin.Plugin | undefined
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
  readonly isBareModelActive: boolean
  readonly effectiveDisableAllDefaults: boolean
  readonly mergedEnabledPlugins: ReadonlyArray<string>
  readonly mergedDisabledPlugins: ReadonlyArray<string>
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

  // Resolve Zero-Core plugin enablement across explicit engine options, OA_BARE_MODEL / OA_DISABLED_PLUGINS env,
  // and `<openagentsHome>/plugins/trust-ledger.json` (#14974).
  const hostOpenagentsDir = path.join(os.homedir(), ".openagents")
  const isCustomDatabasePath =
    options.databasePath !== undefined &&
    (databasePath === ":memory:" ||
      !path.resolve(databasePath).startsWith(`${path.resolve(hostOpenagentsDir)}${path.sep}`))
  const isIsolatedEngineStorage = isCustomConfigDir || isCustomDatabasePath
  const isolatedDefaultOaHome = isCustomConfigDir
    ? path.join(configDir, ".openagents")
    : options.sessionsDir?.trim()
      ? path.join(path.dirname(options.sessionsDir.trim()), ".openagents")
      : databasePath !== ":memory:"
        ? path.join(path.dirname(databasePath), ".openagents")
        : path.join(options.cwd?.trim() || configDir, ".openagents")
  const oaHome =
    options.openagentsHomeDir?.trim() ||
    process.env["OPENAGENTS_HOME"]?.trim() ||
    (isIsolatedEngineStorage ? isolatedDefaultOaHome : hostOpenagentsDir)
  let ledgerDisableAll = false
  const ledgerEnabled: Array<string> = []
  const ledgerDisabled: Array<string> = []
  try {
    const ledgerPath = path.join(oaHome, "plugins", "trust-ledger.json")
    if (fs.existsSync(ledgerPath)) {
      const parsed = JSON.parse(fs.readFileSync(ledgerPath, "utf8")) as {
        readonly disableAllDefaults?: boolean
        readonly scopedRules?: {
          readonly admin?: {
            readonly enabled?: ReadonlyArray<string>
            readonly disabled?: ReadonlyArray<string>
          }
          readonly user?: {
            readonly enabled?: ReadonlyArray<string>
            readonly disabled?: ReadonlyArray<string>
          }
          readonly profile?: {
            readonly enabled?: ReadonlyArray<string>
            readonly disabled?: ReadonlyArray<string>
          }
        }
      }
      if (parsed.disableAllDefaults === true) ledgerDisableAll = true
      for (const scope of [
        parsed.scopedRules?.admin,
        parsed.scopedRules?.user,
        parsed.scopedRules?.profile
      ]) {
        for (const e of scope?.enabled ?? []) if (typeof e === "string") ledgerEnabled.push(e)
        for (const d of scope?.disabled ?? []) if (typeof d === "string") ledgerDisabled.push(d)
      }
    }
  } catch {
    // Non-fatal: fall back to options / env defaults
  }

  const envBareModel =
    process.env["OA_BARE_MODEL"] === "1" || process.env["OA_BARE_MODEL"]?.toLowerCase() === "true"
  const envDisabled = (process.env["OA_DISABLED_PLUGINS"] ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0)

  const explicitEnabledArr = Array.isArray(options.enabledPlugins)
    ? options.enabledPlugins
    : options.enabledPlugins && typeof options.enabledPlugins === "object"
      ? Object.entries(options.enabledPlugins)
          .filter(([, v]) => v === true)
          .map(([k]) => k)
      : []
  const explicitDisabledFromRecord =
    options.enabledPlugins &&
    !Array.isArray(options.enabledPlugins) &&
    typeof options.enabledPlugins === "object"
      ? Object.entries(options.enabledPlugins)
          .filter(([, v]) => v === false)
          .map(([k]) => k)
      : []

  const mergedEnabledPlugins = [...ledgerEnabled, ...explicitEnabledArr].map(
    normalizeCloudSyncPluginId
  )
  const mergedDisabledPlugins = [
    ...ledgerDisabled,
    ...envDisabled,
    ...explicitDisabledFromRecord,
    ...(options.disabledPlugins ?? [])
  ].map(normalizeCloudSyncPluginId)
  const isCloudSyncDisabled = mergedDisabledPlugins.some(isCloudSyncPluginId)
  const effectiveDisableAllDefaults = options.disableAllDefaults === true || ledgerDisableAll
  const effectiveBareModel = options.bareModel === true || envBareModel

  const activeCorePluginIds = resolveActiveCorePluginIds({
    bareModel: effectiveBareModel,
    disableAllDefaults: effectiveDisableAllDefaults,
    enabledPlugins: mergedEnabledPlugins,
    disabledPlugins: mergedDisabledPlugins,
    includeDomainDefaults: true
  })
  const isBareModelActive = effectiveBareModel || activeCorePluginIds.size === 0

  const neonPlugin = createNeonProviderPlugin({
    getApiOrigin: () => (options.getApiOrigin?.()?.trim() || apiOrigin).replace(/\/+$/, ""),
    ...(options.inferenceUrl !== undefined
      ? { getInferenceUrl: () => options.inferenceUrl ?? "" }
      : {}),
    getAuthHeader: options.getAuthHeader,
    ...(options.getBillingTeamId !== undefined
      ? { getBillingTeamId: options.getBillingTeamId }
      : {}),
    ...(options.refreshAuthHeader !== undefined
      ? { refreshAuthHeader: options.refreshAuthHeader }
      : {}),
    requireAuth: options.requireAuth,
    ...(options.getPinnedContext !== undefined
      ? { getPinnedContext: options.getPinnedContext }
      : {}),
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
    enableStreamLoopGuard:
      !isBareModelActive && resolvedHarness.enabled && resolvedHarness.streamLoopGuard,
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
    includeDefaultSystemNotice: !isBareModelActive && !resolvedHarness.enabled,
    bareModel: isBareModelActive,
    disableAllDefaults: effectiveDisableAllDefaults,
    enabledPlugins: mergedEnabledPlugins,
    disabledPlugins: mergedDisabledPlugins
  })

  const harnessPlugin = createOaWorkerHarnessPlugin({
    getCwd: options.getCwd ?? (() => options.cwd),
    ...(options.getPinnedContext !== undefined
      ? { getPinnedContext: options.getPinnedContext }
      : {}),
    ...(options.getTimezone !== undefined ? { getTimezone: options.getTimezone } : {}),
    ...(options.getActiveProviderAndContext !== undefined
      ? { getActiveProviderAndContext: options.getActiveProviderAndContext }
      : {}),
    config: resolvedHarness,
    bareModel: isBareModelActive,
    disableAllDefaults: effectiveDisableAllDefaults,
    enabledPlugins: mergedEnabledPlugins,
    disabledPlugins: mergedDisabledPlugins,
    ...(options.harnessDiagnostics !== undefined
      ? { diagnostics: options.harnessDiagnostics }
      : {}),
    ...(options.isManualCompactionInFlight !== undefined
      ? { isManualCompactionInFlight: options.isManualCompactionInFlight }
      : {}),
    ...(options.onCompactionCompleted !== undefined
      ? { onCompactionCompleted: options.onCompactionCompleted }
      : {}),
    ...(options.onSamplingRepeatBumpChange !== undefined
      ? { onSamplingRepeatBumpChange: options.onSamplingRepeatBumpChange }
      : {}),
    ...(options.isAutonomousTurn !== undefined
      ? { isAutonomousTurn: options.isAutonomousTurn }
      : {}),
    ...(options.onTurnAcknowledged !== undefined
      ? { onTurnAcknowledged: options.onTurnAcknowledged }
      : {}),
    ...(options.dynamicToolRegistry !== undefined
      ? { dynamicToolRegistry: options.dynamicToolRegistry }
      : {}),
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
    ...(options.getGitHubAuth !== undefined ? { getGitHubAuth: options.getGitHubAuth } : {}),
    ...(options.githubFetchImpl !== undefined ? { githubFetchImpl: options.githubFetchImpl } : {}),
    ...(options.registerLocalQwenPrewarmBuilder !== undefined
      ? { registerLocalQwenPrewarmBuilder: options.registerLocalQwenPrewarmBuilder }
      : {}),
    resolveConversationId: options.resolveConversationId
  })

  const plugins: Array<Plugin.Plugin> = [
    neonPlugin,
    ...(options.psionic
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
      : []),
    ...(options.fireworks ? [createFireworksProviderPlugin(options.fireworks)] : []),
    ...(options.rsi === false || !activeCorePluginIds.has(CORE_PLUGIN_IDS.goalsRsi)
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
        ]),
    ...(options.swarm && activeCorePluginIds.has(CORE_PLUGIN_IDS.subagents)
      ? [createSwarmOpenCodePlugin(options.swarm)]
      : []),
    ...(options.coworkVmPlugin && activeCorePluginIds.has(DOMAIN_FIRST_PARTY_PLUGIN_IDS.containers)
      ? [options.coworkVmPlugin]
      : []),
    harnessPlugin,
    ...(isCloudSyncDisabled
      ? []
      : [
          createCloudSyncPlugin({
            resolveConversationId: options.resolveConversationId,
            ...(options.onStreamDelta !== undefined ? { onStreamDelta: options.onStreamDelta } : {}),
            ...(options.onTurnComplete !== undefined
              ? { onTurnComplete: options.onTurnComplete }
              : {})
          })
        ]),
    ...(activeCorePluginIds.has(CORE_PLUGIN_IDS.web) ? [createWebSearchPlugin()] : []),
    ...(isBareModelActive ? [] : (options.extraPlugins ?? []))
  ]

  return {
    plugins,
    configDir,
    databasePath,
    effectiveSessionsDir,
    isBareModelActive,
    effectiveDisableAllDefaults,
    mergedEnabledPlugins,
    mergedDisabledPlugins
  }
}

export function makeDesktopCloudAndDelegatesLayer(
  options: DesktopCloudAndDelegatesLayerOptions
): Layer.Layer<PsionicBackendService | DesktopCloudAndDelegatesService | PsionicEngineServices> {
  const {
    plugins,
    configDir,
    databasePath,
    effectiveSessionsDir,
    isBareModelActive,
    effectiveDisableAllDefaults,
    mergedEnabledPlugins,
    mergedDisabledPlugins
  } = buildDesktopCloudAndDelegatesPlugins(options)

  const engineLayer = compilePsionicEngineLayer({
    sessionId: "desktop-host"
  })

  const backendLayer = makeDesktopPluginRuntimeLayer({
    cwd: options.cwd,
    configDir,
    databasePath,
    sessionsDir: effectiveSessionsDir,
    defaultModel: `${OPENAGENTS_PROVIDER_ID}/${DEFAULT_NEON_MODEL_ID}`,
    plugins,
    bareModel: isBareModelActive,
    disableAllDefaults: effectiveDisableAllDefaults,
    enabledPlugins: mergedEnabledPlugins,
    disabledPlugins: mergedDisabledPlugins,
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
