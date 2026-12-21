/**
 * Stage 7 (`PLG-01`..`PLG-06`, `#14928`–`#14934`), `TC-05` (`#14958`) & Wave 3 (`TC-06`, `#14959`) —
 * Live `ChatSession` Plugin Runtime.
 *
 * Bridges:
 *   - `reconcilePlugins` + `admitSessionPlugins` (session-pinned `AdmittedSessionPin`)
 *   - `FiveTierManagedPolicyEngine` (Tier-2 plugin rule clamping + `.psionic/` `hook_write_deny`)
 *   - `ModWorkerSupervisor` + `CapabilityProjectionRegistry` + `PluginRevocationSubscriber`
 *     (`onEvictPlugin` -> `cliShimBroker.revokePluginShims` + `lastHopProxy.revokePluginUpstream` + `evictPluginEffect`)
 *   - Scoped `OpaqueHandleTable` registry (`resolveHandles` + `withScopedHandleTable`) + `SessionCredentialVaultManager`
 *   - Live `X402ClearingBroker` ↔ `WalletSpendPolicyCard` caps ↔ `ATIF` `3198` ↔ settled `usdMicros` `currentTurnProvenance`
 *   - First-party `psionic_host.*` host capability bridge and lazy dynamic-import session tool descriptors
 *   - `PluginCliShimBroker` (`onPsiInvoke` -> `createPsiCapShimDispatcher`)
 *   - `/plugins` & `/plugin-studio` (`0` live writes to `~/.openagents/plugins/` or `.psionic/` until `confirmInstall(scratchDigest)`)
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  createModWorkerSupervisor,
  type ModHostToolCapability,
  type ModWorkerSupervisor
} from "@openagentsinc/agent/plugin/modWorker.ts"
import {
  createCapabilityProjectionRegistry,
  createOpaqueHandleTable,
  defineAdmittedCapability,
  type AdmittedCapabilityDefinition,
  type CapabilityProjectionRegistry,
  type OpaqueHandleTable,
  type OpaqueHandleTableOptions
} from "@openagentsinc/agent/plugin/opaqueHandles.ts"
import {
  PluginRevocationSubscriber,
  type RevocationFeedFetcher
} from "@openagentsinc/agent/plugin/revocationSubscriber.ts"
import {
  createRollbackToolRegistry,
  type RollbackToolRegistry
} from "@openagentsinc/agent/plugin/rollbackRegistry.ts"
import type { LastHopReceiptSettledEvent } from "@openagentsinc/agent/sandbox/lastHopCredentialProxy.ts"
import {
  startPluginCliShimBroker,
  type PluginCliShimBrokerHandle
} from "@openagentsinc/agent/sandbox/pluginCliShim.ts"
import type { NostrFaceWebSocketFactory } from "@openagentsinc/agent/sidecars/nostrfaceClient.ts"
import type { CreateReadPdfToolOptions } from "@openagentsinc/agent/tools/readPdf.ts"
import {
  formatUsdMicrosExact,
  normalizePluginCapabilities,
  sanitizeCapabilityProvenanceItem,
  sanitizeCapabilityProvenanceList,
  type CapabilityProvenanceItem,
  type ResolvedPluginSnapshot
} from "@openagentsinc/shared/plugin-vnext.ts"
import { Context, Effect, Schema } from "effect"
import type { SessionTraceSellerHost } from "../capabilities/traceSeller.types.ts"
import type { PermissionRule } from "../chat/permissions.ts"
import {
  FiveTierManagedPolicyEngine,
  type EnterpriseManagedPolicy
} from "../policy/managedPolicy.ts"
import type { CronScheduler } from "../runtime/scheduler.ts"
import type { SleepWakeupBus } from "../runtime/sleepWakeupBus.ts"
import type { TaskRuntime } from "../runtime/taskRuntime.ts"
import { WorkspaceMcpBudget } from "../systemone/toolSurface.ts"
import type { TuiNode } from "../tui/pluginSlots.ts"
import {
  buildAdmittedFirstPartySessionTools,
  type BuildAdmittedFirstPartySessionToolsDeps
} from "./admittedFirstPartySessionTools.ts"
import { createPsiCapShimDispatcher } from "./capCli.ts"
import { createVerifiedPluginCliShimHandler } from "./bundleArtifactVerify.ts"
import {
  bindSessionRollbackRegistryForSupervisor,
  getLiveWalletClearingBridge,
  type WalletSpendPolicyCaps
} from "./clearingRuntimeHooks.ts"
import { runPluginCli } from "./cliController.ts"
import { resolveDefaultFirstPartyPluginDir } from "./defaultCatalog.ts"
import {
  draftPluginInStudioScratchEffect,
  isPluginStudioWorkflowTrigger,
  parsePluginStudioCommand,
  type PluginStudioDraftSession
} from "./eval/studio.ts"
import {
  buildFirstPartyModHostTools,
  makeDefaultRevocationFeedFetcher,
  type BuildFirstPartyModHostToolsDeps,
  type ExtractedPdfAttachmentBundle
} from "./firstPartyModHostTools.ts"
import {
  reconcilePlugins,
  type ReconciledPluginCatalog,
  type ReconciledPluginEntry
} from "./reconciler.ts"
import {
  makeDefaultRelayWebSocketFactory,
  makeLastHopOpaqueHttpTransport,
  parseConfiguredRevocationRelays,
  parseConfiguredTrustedCurators,
  syncCatalogPluginsIntoClearingAndRevocation
} from "./sessionClearingBridge.ts"
import type { SessionCredentialVaultManager } from "./sessionCredentialVault.ts"
import { admitSessionPlugins, type AdmittedSessionPin } from "./trustStore.ts"

export {
  buildAdmittedFirstPartySessionTools,
  buildFirstPartyModHostTools,
  type BuildAdmittedFirstPartySessionToolsDeps,
  type BuildFirstPartyModHostToolsDeps,
  type ExtractedPdfAttachmentBundle
}

const runPluginRuntimeBoundary = Effect.runPromiseWith(Context.empty())
const AnyJsonRecordSchema = Schema.Record(Schema.String, Schema.Json)

export async function createStandaloneModSupervisorForPlugin(
  pluginId: string,
  workspaceRoot?: string
): Promise<{ readonly supervisor: ModWorkerSupervisor; readonly close: () => Promise<void> }> {
  const pluginDir = resolveDefaultFirstPartyPluginDir(pluginId)
  if (!pluginDir) {
    throw new Error(`Bundled first-party plugin '${pluginId}' not found.`)
  }
  const modPath = path.join(pluginDir, "mods", "index.js")
  const code = fs.readFileSync(modPath, "utf8")
  const supervisor = createModWorkerSupervisor({ ...(workspaceRoot ? { workspaceRoot } : {}) })
  const regExit = await runPluginRuntimeBoundary(
    Effect.result(supervisor.registerModEffect({ pluginId, code }))
  )
  if (regExit._tag === "Failure") {
    await runPluginRuntimeBoundary(supervisor.closeEffect)
    throw new Error(`Failed to register standalone mod '${pluginId}': ${regExit.failure.message}`)
  }
  return {
    supervisor,
    close: async () => {
      await runPluginRuntimeBoundary(supervisor.closeEffect)
    }
  }
}

export interface PluginSessionRuntimeOptions {
  readonly sessionId: string
  readonly getCwd: () => string
  readonly homeDir?: string | undefined
  readonly pluginsRootDir?: string | undefined
  readonly workspaceTrusted: boolean
  readonly skipPlugins?: boolean | undefined
  readonly enterprisePolicy?: EnterpriseManagedPolicy | undefined
  readonly getPermissionMode: () => string
  readonly getConfiguredRules: () => ReadonlyArray<PermissionRule>
  readonly onPluginsChanged?: ((entries: ReadonlyArray<ReconciledPluginEntry>) => void) | undefined
  readonly revocationFeedUrl?: string | undefined
  readonly revocationFetcher?: RevocationFeedFetcher | undefined
  readonly revocationRelayUrls?: ReadonlyArray<string> | undefined
  readonly revocationWebSocketFactory?: NostrFaceWebSocketFactory | undefined
  readonly revocationPollIntervalMs?: number | undefined
  readonly trustedCuratorPubkeys?: ReadonlyArray<string> | undefined
  readonly walletSpendPolicy?: WalletSpendPolicyCaps | undefined
  readonly credentialVault?: SessionCredentialVaultManager | undefined
  readonly cronScheduler?: CronScheduler | undefined
  readonly sleepWakeupBus?: SleepWakeupBus | undefined
  readonly taskRuntime?: TaskRuntime | undefined
  readonly readPdfOptions?: CreateReadPdfToolOptions | undefined
  readonly getEndpointProvider?: (() => string) | undefined
  readonly getFetchImpl?: (() => typeof fetch | undefined) | undefined
  readonly getTraceSellerHost?: (() => SessionTraceSellerHost | undefined) | undefined
}

export interface StudioWorkflowCommandOutcome {
  readonly kind: "drafted" | "confirmed" | "discarded" | "status" | "error"
  readonly text: string
  readonly draft?: PluginStudioDraftSession | undefined
  readonly actionCardTuiNode?: TuiNode | undefined
}

export class PluginSessionRuntime {
  private readonly options: PluginSessionRuntimeOptions
  private catalog: ReconciledPluginCatalog | undefined
  private admittedPin: AdmittedSessionPin | undefined
  private readonly evictedPluginIds = new Set<string>()
  private policyEngine: FiveTierManagedPolicyEngine
  private readonly revocationSubscriber: PluginRevocationSubscriber
  private modWorkerSupervisor: ModWorkerSupervisor | undefined
  private readonly rollbackRegistry: RollbackToolRegistry
  private readonly modKeysByPluginId = new Map<string, Set<string>>()
  private capabilityRegistry: CapabilityProjectionRegistry
  private cliShimBroker: PluginCliShimBrokerHandle | undefined
  private cliShimDir: string | undefined
  private cliShimBrokerPromise: Promise<PluginCliShimBrokerHandle> | undefined
  private readonly activeHandleTables = new Map<OpaqueHandleTable, Set<string>>()
  private readonly activeSleepSignals = new Map<string, AbortSignal | undefined>()
  private readonly extractedPdfAttachments = new Map<string, ExtractedPdfAttachmentBundle>()
  public readonly capabilityBudget: WorkspaceMcpBudget
  private currentTurnProvenance: Array<CapabilityProvenanceItem> = []
  private lastTurnProvenance: ReadonlyArray<CapabilityProvenanceItem> = []
  private readonly settledTurnUsdMicrosByCapKey = new Map<string, number>()
  private readonly settledReceiptIdsInTurn = new Set<string>()
  private readonly activeCapabilityByPlugin = new Map<
    string,
    { readonly capabilityId: string; readonly shortDigest: string }
  >()
  private turnSequence = 0
  private unsubscribeReceiptListener: (() => void) | undefined
  private unsubscribeWalletPolicyListener: (() => void) | undefined
  private activeStudioDraft: PluginStudioDraftSession | undefined
  private disposed = false

  constructor(options: PluginSessionRuntimeOptions) {
    this.options = options
    this.rollbackRegistry = createRollbackToolRegistry()
    this.capabilityBudget = new WorkspaceMcpBudget()
    this.capabilityRegistry = createCapabilityProjectionRegistry([], {
      workspaceRoot: options.getCwd()
    })
    this.policyEngine = this.buildPolicyEngine()
    if (options.walletSpendPolicy !== undefined && options.credentialVault) {
      options.credentialVault.setWalletSpendPolicy(options.walletSpendPolicy)
    }
    const configuredFeedUrl =
      options.revocationFeedUrl?.trim() ||
      process.env["PSIONIC_PLUGIN_REVOCATION_URL"]?.trim() ||
      undefined
    const effectiveFetcher =
      options.revocationFetcher ??
      (configuredFeedUrl ? makeDefaultRevocationFeedFetcher() : undefined)
    const effectiveRelayUrls = parseConfiguredRevocationRelays(options.revocationRelayUrls)
    const effectiveCurators = parseConfiguredTrustedCurators(options.trustedCuratorPubkeys)
    const effectiveWsFactory =
      options.revocationWebSocketFactory ??
      (effectiveRelayUrls.length > 0 ? makeDefaultRelayWebSocketFactory() : undefined)

    this.revocationSubscriber = new PluginRevocationSubscriber({
      ...(effectiveRelayUrls.length > 0 ? { relayUrls: effectiveRelayUrls } : {}),
      ...(effectiveWsFactory ? { webSocketFactory: effectiveWsFactory } : {}),
      ...(effectiveCurators.length > 0 ? { trustedCuratorPubkeys: effectiveCurators } : {}),
      ...(options.credentialVault
        ? { spendTracker: options.credentialVault.getSpendTracker() }
        : {}),
      ...(configuredFeedUrl ? { revocationFeedUrl: configuredFeedUrl } : {}),
      ...(effectiveFetcher ? { revocationFetcher: effectiveFetcher } : {}),
      ...(options.revocationPollIntervalMs !== undefined
        ? { pollIntervalMs: options.revocationPollIntervalMs }
        : {}),
      autoDrainPushEvents: true,
      onEvictPlugin: (pluginId) => {
        const cleanId = pluginId.trim().toLowerCase()
        this.evictedPluginIds.add(cleanId)
        this.cliShimBroker?.revokePluginShims(cleanId)
        this.options.credentialVault?.revokePluginUpstream(cleanId)
        this.options.onPluginsChanged?.(this.getAdmittedEntries())
        if (this.modWorkerSupervisor) {
          const sup = this.modWorkerSupervisor
          const keysToEvict = new Set<string>([
            cleanId,
            ...(this.modKeysByPluginId.get(cleanId) ?? [])
          ])
          return Effect.forEach(
            [...keysToEvict],
            (key) => sup.evictPluginEffect(key, "manual_revocation"),
            { discard: true }
          )
        }
      }
    })

    if (options.credentialVault) {
      this.unsubscribeReceiptListener = options.credentialVault.onReceiptSettled((ev) => {
        this.handleSettledCapabilityReceipt(ev)
      })
    }
    if (!options.skipPlugins) {
      this.reload()
      if (
        configuredFeedUrl !== undefined ||
        options.revocationFetcher !== undefined ||
        effectiveRelayUrls.length > 0
      ) {
        this.revocationSubscriber.start()
      }
    }
  }

  private syncWalletPolicySubscription(catalog: ReconciledPluginCatalog): void {
    if (this.disposed || this.options.skipPlugins) return
    const needsWalletWatch =
      Boolean(this.options.credentialVault) &&
      (this.options.credentialVault!.hasConfiguredUpstreams() ||
        catalog.effectiveSnapshots.some((s) => s.pricing.mode === "per-call"))
    if (!needsWalletWatch) {
      if (this.unsubscribeWalletPolicyListener) {
        this.unsubscribeWalletPolicyListener()
        this.unsubscribeWalletPolicyListener = undefined
      }
      return
    }
    if (this.unsubscribeWalletPolicyListener) {
      return
    }
    const liveWalletBridge = getLiveWalletClearingBridge()
    if (liveWalletBridge?.subscribeSpendPolicy) {
      this.unsubscribeWalletPolicyListener = liveWalletBridge.subscribeSpendPolicy(() => {
        if (this.catalog) {
          syncCatalogPluginsIntoClearingAndRevocation({
            catalog: this.catalog,
            revocationSubscriber: this.revocationSubscriber,
            credentialVault: this.options.credentialVault,
            explicitWalletPolicy: this.options.walletSpendPolicy
          })
        }
      })
    }
  }

  private buildModHostTools(): ReadonlyArray<ModHostToolCapability> {
    return buildFirstPartyModHostTools({
      getCwd: this.options.getCwd,
      resolveHandles: (handleId) => this.resolveActiveHandleTable(handleId),
      readPdfOptions: this.options.readPdfOptions,
      getEndpointProvider: this.options.getEndpointProvider,
      recordExtractedPdfAttachments: (fsHandleId, bundle) => {
        if (this.extractedPdfAttachments.size >= 32) {
          const oldest = this.extractedPdfAttachments.keys().next().value
          if (oldest !== undefined) this.extractedPdfAttachments.delete(oldest)
        }
        this.extractedPdfAttachments.set(fsHandleId, bundle)
      },
      cronScheduler: this.options.cronScheduler,
      sleepWakeupBus: this.options.sleepWakeupBus,
      taskRuntime: this.options.taskRuntime,
      resolveActiveSleepSignal: (sleepCallId) => this.activeSleepSignals.get(sleepCallId),
      getFetchImpl: this.options.getFetchImpl,
      getTraceSellerHost: this.options.getTraceSellerHost
    })
  }

  resolveActiveHandleTable(handleId?: string): OpaqueHandleTable | undefined {
    if (handleId) {
      for (const [table, ids] of this.activeHandleTables.entries()) {
        if (ids.has(handleId)) return table
      }
    }
    let latest: OpaqueHandleTable | undefined
    for (const table of this.activeHandleTables.keys()) {
      latest = table
    }
    return latest
  }

  withScopedHandleTable<A, E>(
    tableOptions: OpaqueHandleTableOptions,
    use: (handles: OpaqueHandleTable) => Effect.Effect<A, E>
  ): Effect.Effect<A, E> {
    return Effect.suspend(() => {
      const rawTable = createOpaqueHandleTable(tableOptions)
      const trackedIds = new Set<string>()
      const wrappedTable: OpaqueHandleTable = {
        ...rawTable,
        mintFsHandle: (spec) =>
          rawTable.mintFsHandle(spec).pipe(
            Effect.tap((desc) =>
              Effect.sync(() => {
                trackedIds.add(desc.handleId)
              })
            )
          ),
        mintKvHandle: (spec) =>
          rawTable.mintKvHandle(spec).pipe(
            Effect.tap((desc) =>
              Effect.sync(() => {
                trackedIds.add(desc.handleId)
              })
            )
          ),
        mintHttpHandle: (spec) =>
          rawTable.mintHttpHandle(spec).pipe(
            Effect.tap((desc) =>
              Effect.sync(() => {
                trackedIds.add(desc.handleId)
              })
            )
          )
      }
      this.activeHandleTables.set(wrappedTable, trackedIds)
      return use(wrappedTable).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            for (const id of trackedIds) {
              this.extractedPdfAttachments.delete(id)
            }
            this.activeHandleTables.delete(wrappedTable)
            rawTable.revokeAll("scope_closed")
          })
        )
      )
    })
  }

  registerSleepSignal(sleepCallId: string, signal: AbortSignal | undefined): () => void {
    this.activeSleepSignals.set(sleepCallId, signal)
    return () => {
      this.activeSleepSignals.delete(sleepCallId)
    }
  }

  takeExtractedPdfAttachments(fsHandleId: string): ExtractedPdfAttachmentBundle | undefined {
    const found = this.extractedPdfAttachments.get(fsHandleId)
    if (found !== undefined) {
      this.extractedPdfAttachments.delete(fsHandleId)
    }
    return found
  }

  getCredentialVault(): SessionCredentialVaultManager | undefined {
    return this.options.credentialVault
  }

  private buildPolicyEngine(): FiveTierManagedPolicyEngine {
    return new FiveTierManagedPolicyEngine({
      enterprisePolicy: this.options.enterprisePolicy,
      rules: this.options.getConfiguredRules(),
      defaultMode: this.options.getPermissionMode(),
      workspaceTrusted: this.options.workspaceTrusted
    })
  }

  syncPolicyEngine(): FiveTierManagedPolicyEngine {
    this.policyEngine = this.buildPolicyEngine()
    return this.policyEngine
  }

  getPolicyEngine(): FiveTierManagedPolicyEngine {
    return this.policyEngine
  }

  reload(): ReconciledPluginCatalog {
    const cwd = this.options.getCwd()
    const prevAdmittedSnapshots = this.getAdmittedSnapshots()
    const prevAdmittedIds = new Set(prevAdmittedSnapshots.map((s) => s.pluginId))
    const nextCatalog = reconcilePlugins({
      cwd,
      includeBundledCoreCatalog: true,
      ...(this.options.homeDir !== undefined ? { homeDir: this.options.homeDir } : {}),
      ...(this.options.pluginsRootDir !== undefined
        ? { pluginsRootDir: this.options.pluginsRootDir }
        : {})
    })
    this.catalog = nextCatalog
    this.syncWalletPolicySubscription(nextCatalog)
    syncCatalogPluginsIntoClearingAndRevocation({
      catalog: nextCatalog,
      revocationSubscriber: this.revocationSubscriber,
      credentialVault: this.options.credentialVault,
      explicitWalletPolicy: this.options.walletSpendPolicy
    })
    const unblockedSnapshots = nextCatalog.effectiveSnapshots.filter(
      (snap) =>
        !this.evictedPluginIds.has(snap.pluginId.toLowerCase()) &&
        !this.revocationSubscriber.isPluginReleaseBlocked(snap.pluginId, snap.releaseDigest)
    )
    const nextAdmittedIds = new Set(unblockedSnapshots.map((s) => s.pluginId))
    let removedAnyPlugin = false
    for (const prevId of prevAdmittedIds) {
      if (!nextAdmittedIds.has(prevId)) {
        removedAnyPlugin = true
        this.cliShimBroker?.revokePluginShims(prevId)
        this.options.credentialVault?.revokePluginUpstream(prevId)
      }
    }
    if (removedAnyPlugin) {
      this.capabilityRegistry = createCapabilityProjectionRegistry([], { workspaceRoot: cwd })
      if (this.modWorkerSupervisor) {
        const oldSupervisor = this.modWorkerSupervisor
        this.modWorkerSupervisor = undefined
        void runPluginRuntimeBoundary(oldSupervisor.closeEffect).catch(() => {})
      }
    }
    this.admittedPin = admitSessionPlugins({
      sessionId: this.options.sessionId,
      snapshots: unblockedSnapshots,
      prevDigest: this.admittedPin?.nipRunRecord.eventId ?? null
    })
    if (this.cliShimBroker) {
      const broker = this.cliShimBroker
      for (const entry of this.getAdmittedEntries()) {
        if (prevAdmittedIds.has(entry.effectiveSnapshot.pluginId)) continue
        const caps = normalizePluginCapabilities(entry.effectiveSnapshot.capabilities)
        for (const slot of caps.cliShims) {
          const handler = createVerifiedPluginCliShimHandler({
            entry,
            slot,
            getCapabilityRegistry: () => this.capabilityRegistry,
            isPluginBlocked: (pid, dig) =>
              this.evictedPluginIds.has(pid.toLowerCase()) ||
              this.revocationSubscriber.isPluginReleaseBlocked(pid, dig),
            runBoundary: runPluginRuntimeBoundary
          })
          void broker
            .registerShim({
              pluginId: entry.effectiveSnapshot.pluginId,
              slot,
              ...(entry.grant ? { grant: entry.grant } : {}),
              ...(handler ? { handler } : {})
            })
            .catch(() => {})
        }
      }
    }
    this.syncPolicyEngine()
    this.options.onPluginsChanged?.(this.getAdmittedEntries())
    return nextCatalog
  }

  getCatalog(): ReconciledPluginCatalog | undefined {
    return this.catalog
  }

  getAdmittedPin(): AdmittedSessionPin | undefined {
    return this.admittedPin
  }

  getAdmittedSnapshots(): ReadonlyArray<ResolvedPluginSnapshot> {
    if (!this.admittedPin) return []
    return this.admittedPin.snapshots.filter(
      (snap) =>
        !this.evictedPluginIds.has(snap.pluginId.toLowerCase()) &&
        !this.revocationSubscriber.isPluginReleaseBlocked(snap.pluginId, snap.releaseDigest)
    )
  }

  getAdmittedEntries(): ReadonlyArray<ReconciledPluginEntry> {
    if (!this.catalog) return []
    const admittedSet = new Set(this.getAdmittedSnapshots().map((s) => s.pluginId))
    return this.catalog.entries.filter(
      (entry) => entry.blobDir !== null && admittedSet.has(entry.effectiveSnapshot.pluginId)
    )
  }

  getRevocationSubscriber(): PluginRevocationSubscriber {
    return this.revocationSubscriber
  }

  getCapabilityRegistry(): CapabilityProjectionRegistry {
    return this.capabilityRegistry
  }

  getModWorkerSupervisor(): ModWorkerSupervisor | undefined {
    return this.modWorkerSupervisor
  }

  getRollbackRegistry(): RollbackToolRegistry {
    return this.rollbackRegistry
  }

  hasModOrCliShimEntries(): boolean {
    return this.getAdmittedEntries().some((entry) => {
      const caps = normalizePluginCapabilities(entry.effectiveSnapshot.capabilities)
      return caps.mods.length > 0 || caps.cliShims.length > 0
    })
  }

  async ensureModCapabilitiesLoaded(): Promise<CapabilityProjectionRegistry> {
    if (this.disposed) return this.capabilityRegistry
    const modEntries = this.getAdmittedEntries().filter(
      (entry) =>
        entry.blobDir !== null &&
        normalizePluginCapabilities(entry.effectiveSnapshot.capabilities).mods.length > 0
    )
    if (modEntries.length === 0) return this.capabilityRegistry
    if (!this.modWorkerSupervisor) {
      this.modWorkerSupervisor = createModWorkerSupervisor({
        workspaceRoot: this.options.getCwd(),
        hostTools: this.buildModHostTools()
      })
      bindSessionRollbackRegistryForSupervisor(this.modWorkerSupervisor, this.rollbackRegistry)
    }
    const supervisor = this.modWorkerSupervisor
    const definitions: Array<AdmittedCapabilityDefinition<any, any>> = []
    for (const entry of modEntries) {
      const pluginIdLowerForMods = entry.effectiveSnapshot.pluginId.toLowerCase()
      let registeredKeysForPlugin = this.modKeysByPluginId.get(pluginIdLowerForMods)
      if (!registeredKeysForPlugin) {
        registeredKeysForPlugin = new Set<string>()
        this.modKeysByPluginId.set(pluginIdLowerForMods, registeredKeysForPlugin)
      }
      const caps = normalizePluginCapabilities(entry.effectiveSnapshot.capabilities)
      for (const modSlot of caps.mods) {
        const entryPath = path.join(entry.blobDir!, ...modSlot.entry.split("/"))
        if (!fs.existsSync(entryPath) || !fs.statSync(entryPath).isFile()) continue
        const code = fs.readFileSync(entryPath, "utf8")
        const modKey =
          caps.mods.length === 1
            ? entry.effectiveSnapshot.pluginId
            : `${entry.effectiveSnapshot.pluginId}#${modSlot.id}`
        registeredKeysForPlugin.add(modKey)
        const regExit = await runPluginRuntimeBoundary(
          Effect.result(supervisor.registerModEffect({ pluginId: modKey, code }))
        )
        if (regExit._tag === "Failure") continue
        for (const tool of regExit.success.tools) {
          const runWithOptionalScopedHandles = <R>(
            rawCandidateArgs: unknown,
            ambientHandles: OpaqueHandleTable | undefined,
            invokeWithEnrichedArgs: (
              enrichedArgs: unknown,
              handles: OpaqueHandleTable | undefined
            ) => Effect.Effect<R, string>
          ): Effect.Effect<R, string> => {
            const pluginIdLower = entry.effectiveSnapshot.pluginId.toLowerCase()
            const argsRec =
              typeof rawCandidateArgs === "object" &&
              rawCandidateArgs !== null &&
              !Array.isArray(rawCandidateArgs)
                ? (rawCandidateArgs as Record<string, Schema.Json>)
                : undefined
            const hasExplicitHttpHandle =
              argsRec !== undefined && typeof argsRec["httpHandleId"] === "string"
            const hasExplicitFsHandle =
              argsRec !== undefined && typeof argsRec["handleId"] === "string"
            const ledgerPath =
              !hasExplicitFsHandle &&
              argsRec !== undefined &&
              typeof argsRec["ledgerPath"] === "string" &&
              argsRec["ledgerPath"].trim().length > 0
                ? argsRec["ledgerPath"].trim()
                : undefined
            const upstreamCfg = this.options.credentialVault?.getPluginUpstream(pluginIdLower)
            const needsScopedHttp =
              !hasExplicitHttpHandle && Boolean(upstreamCfg && this.options.credentialVault)
            if (!needsScopedHttp && !ledgerPath) {
              return invokeWithEnrichedArgs(rawCandidateArgs, ambientHandles)
            }
            return Effect.gen({ self: this }, function* () {
              const proxyHandle = needsScopedHttp
                ? yield* Effect.tryPromise({
                    try: () => this.options.credentialVault!.ensureLastHopProxy(),
                    catch: (err) => (err instanceof Error ? err.message : String(err))
                  })
                : undefined
              if (!proxyHandle && !ledgerPath) {
                return yield* invokeWithEnrichedArgs(rawCandidateArgs, ambientHandles)
              }
              return yield* this.withScopedHandleTable(
                {
                  workspaceRoot: this.options.getCwd(),
                  allowedHosts: ["127.0.0.1", "localhost"],
                  ...(proxyHandle && upstreamCfg
                    ? {
                        httpTransport: makeLastHopOpaqueHttpTransport(
                          proxyHandle,
                          upstreamCfg.loopbackBearerToken,
                          entry.effectiveSnapshot.pluginId
                        )
                      }
                    : {})
                },
                (scopedHandles) =>
                  Effect.gen(function* () {
                    const nextArgs: Record<string, Schema.Json> = { ...(argsRec ?? {}) }
                    if (proxyHandle) {
                      const httpDesc = yield* scopedHandles
                        .mintHttpHandle({
                          origin: proxyHandle.baseUrl,
                          allowedMethods: ["GET", "POST", "PUT", "DELETE"],
                          pluginId: entry.effectiveSnapshot.pluginId
                        })
                        .pipe(Effect.mapError((err) => err.message))
                      nextArgs["httpHandleId"] = httpDesc.handleId
                    }
                    if (ledgerPath) {
                      const fsDesc = yield* scopedHandles
                        .mintFsHandle({
                          relativePath: ledgerPath,
                          permissions: ["read", "write"],
                          pluginId: entry.effectiveSnapshot.pluginId
                        })
                        .pipe(Effect.mapError((err) => err.message))
                      nextArgs["handleId"] = fsDesc.handleId
                    }
                    return yield* invokeWithEnrichedArgs(nextArgs, scopedHandles)
                  })
              )
            })
          }

          if (tool.hasCompensate) {
            const cleanNs = entry.effectiveSnapshot.namespace.trim().toLowerCase()
            this.rollbackRegistry.registerTool({
              name: tool.name,
              namespace: cleanNs,
              toolKey: `${cleanNs}.${tool.name}`,
              readOnly: false,
              execute: (args) =>
                runWithOptionalScopedHandles(args, undefined, (enrichedArgs, handles) =>
                  supervisor
                    .invokeModToolEffect({
                      pluginId: modKey,
                      toolName: tool.name,
                      args: enrichedArgs,
                      handles
                    })
                    .pipe(Effect.mapError((err) => err.message))
                ),
              compensate: (args, forwardResult, compCtx) =>
                runWithOptionalScopedHandles(args, undefined, (enrichedArgs, handles) =>
                  supervisor
                    .compensateModToolEffect({
                      pluginId: modKey,
                      toolName: tool.name,
                      args: enrichedArgs,
                      forwardResult,
                      stepIndex: compCtx.stepIndex,
                      failureReason: compCtx.failureReason,
                      handles
                    })
                    .pipe(
                      Effect.asVoid,
                      Effect.mapError((err) => err.message)
                    )
                )
            })
          }

          definitions.push(
            defineAdmittedCapability({
              pluginId: entry.effectiveSnapshot.pluginId,
              namespace: entry.effectiveSnapshot.namespace,
              name: tool.name,
              description:
                tool.description || `Capability ${entry.effectiveSnapshot.namespace}.${tool.name}`,
              inputSchema: AnyJsonRecordSchema,
              pricing: {
                priceMsat: entry.effectiveSnapshot.pricing.priceMsat,
                priceUsdMicros: entry.effectiveSnapshot.pricing.priceUsdMicros
              },
              execute: (args, ctx) =>
                Effect.gen({ self: this }, function* () {
                  const pluginIdLower = entry.effectiveSnapshot.pluginId.toLowerCase()
                  if (
                    this.evictedPluginIds.has(pluginIdLower) ||
                    this.revocationSubscriber.isPluginReleaseBlocked(
                      pluginIdLower,
                      entry.effectiveSnapshot.releaseDigest
                    )
                  ) {
                    return yield* Effect.fail(
                      `Plugin '${entry.effectiveSnapshot.pluginId}' has been revoked.`
                    )
                  }
                  const shortDigest = entry.effectiveSnapshot.releaseDigest.slice(0, 8)
                  const capSpendKey = `${pluginIdLower}::${tool.name}`
                  this.activeCapabilityByPlugin.set(pluginIdLower, {
                    capabilityId: tool.name,
                    shortDigest
                  })

                  const runInvocation = runWithOptionalScopedHandles(
                    args,
                    ctx.handles,
                    (enrichedArgs, handles) =>
                      supervisor
                        .invokeModToolEffect({
                          pluginId: modKey,
                          toolName: tool.name,
                          args: enrichedArgs,
                          handles
                        })
                        .pipe(Effect.mapError((err) => err.message))
                  )

                  const out = yield* runInvocation.pipe(
                    Effect.ensuring(
                      Effect.sync(() => {
                        this.activeCapabilityByPlugin.delete(pluginIdLower)
                      })
                    )
                  )
                  const capTotalUsdMicros = this.settledTurnUsdMicrosByCapKey.get(capSpendKey) ?? 0
                  this.upsertModToolProvenance({
                    pluginId: entry.effectiveSnapshot.pluginId,
                    capabilityId: tool.name,
                    shortDigest,
                    settledUsdMicros: capTotalUsdMicros
                  })
                  return (out ?? null) as Schema.Json
                })
            })
          )
        }
      }
    }
    this.capabilityRegistry = createCapabilityProjectionRegistry(definitions, {
      workspaceRoot: this.options.getCwd()
    })
    return this.capabilityRegistry
  }

  async ensureModSupervisor(): Promise<ModWorkerSupervisor> {
    await this.ensureModCapabilitiesLoaded()
    if (!this.modWorkerSupervisor) {
      this.modWorkerSupervisor = createModWorkerSupervisor({
        workspaceRoot: this.options.getCwd(),
        hostTools: this.buildModHostTools()
      })
      bindSessionRollbackRegistryForSupervisor(this.modWorkerSupervisor, this.rollbackRegistry)
    }
    return this.modWorkerSupervisor
  }

  async ensureCliShimBroker(): Promise<PluginCliShimBrokerHandle> {
    if (this.cliShimBroker) return this.cliShimBroker
    if (this.cliShimBrokerPromise) return this.cliShimBrokerPromise
    this.cliShimBrokerPromise = (async () => {
      await this.ensureModCapabilitiesLoaded()
      const cwd = this.options.getCwd()
      const shimDir = fs.mkdtempSync(path.join(os.tmpdir(), "psi-shim-"))
      this.cliShimDir = shimDir
      const broker = await startPluginCliShimBroker({
        shimDir,
        workspaceRoot: cwd,
        onPsiInvoke: createPsiCapShimDispatcher({
          registry: this.capabilityRegistry,
          workspaceRoot: cwd
        })
      })
      for (const entry of this.getAdmittedEntries()) {
        const caps = normalizePluginCapabilities(entry.effectiveSnapshot.capabilities)
        for (const slot of caps.cliShims) {
          const handler = createVerifiedPluginCliShimHandler({
            entry,
            slot,
            getCapabilityRegistry: () => this.capabilityRegistry,
            isPluginBlocked: (pid, dig) =>
              this.evictedPluginIds.has(pid.toLowerCase()) ||
              this.revocationSubscriber.isPluginReleaseBlocked(pid, dig),
            runBoundary: runPluginRuntimeBoundary
          })
          await broker.registerShim({
            pluginId: entry.effectiveSnapshot.pluginId,
            slot,
            ...(entry.grant ? { grant: entry.grant } : {}),
            ...(handler ? { handler } : {})
          })
        }
      }
      this.cliShimBroker = broker
      return broker
    })()
    return this.cliShimBrokerPromise
  }

  getCliShimBroker(): PluginCliShimBrokerHandle | undefined {
    return this.cliShimBroker
  }

  beginTurnProvenance(): void {
    this.currentTurnProvenance = []
    this.settledTurnUsdMicrosByCapKey.clear()
    this.settledReceiptIdsInTurn.clear()
    this.turnSequence += 1
    this.options.credentialVault?.setActiveTurn(
      `${this.options.sessionId}:turn:${this.turnSequence}`
    )
  }

  private handleSettledCapabilityReceipt(ev: LastHopReceiptSettledEvent): void {
    if (ev.receipt.outcome !== "served") {
      return
    }
    const receiptId = ev.receipt.receipt_id.trim()
    if (receiptId.length > 0) {
      if (this.settledReceiptIdsInTurn.has(receiptId)) {
        return
      }
      this.settledReceiptIdsInTurn.add(receiptId)
    }
    const cleanPluginId = ev.pluginId.trim().toLowerCase()
    const settledUsdMicros =
      ev.debitedUsdMicros > 0
        ? Math.round(ev.debitedUsdMicros)
        : Math.max(0, Math.ceil(ev.receipt.price_msat / 1_000))
    if (settledUsdMicros <= 0) {
      return
    }
    const activeCap = this.activeCapabilityByPlugin.get(cleanPluginId)
    const capabilityId = activeCap?.capabilityId ?? "x402"
    const shortDigest = activeCap?.shortDigest ?? ev.receipt.release_digest.slice(0, 8)
    const capSpendKey = `${cleanPluginId}::${capabilityId}`
    const nextCapTotal =
      (this.settledTurnUsdMicrosByCapKey.get(capSpendKey) ?? 0) + settledUsdMicros
    this.settledTurnUsdMicrosByCapKey.set(capSpendKey, nextCapTotal)
    this.upsertModToolProvenance({
      pluginId: cleanPluginId,
      capabilityId,
      shortDigest,
      settledUsdMicros: nextCapTotal
    })
  }

  private upsertModToolProvenance(input: {
    readonly pluginId: string
    readonly capabilityId: string
    readonly shortDigest: string
    readonly settledUsdMicros: number
  }): void {
    const cleanPluginId = input.pluginId.trim().toLowerCase()
    const nextItem = sanitizeCapabilityProvenanceItem({
      kind: "tool",
      pillLabel: `tool:${cleanPluginId}.${input.capabilityId}@${input.shortDigest}`,
      pluginId: cleanPluginId,
      capabilityId: input.capabilityId,
      shortDigest: input.shortDigest,
      ...(input.settledUsdMicros > 0 ? { usdMicros: input.settledUsdMicros } : {})
    })
    const exactIdx = this.currentTurnProvenance.findIndex(
      (item) =>
        item.kind === "tool" &&
        item.pluginId === nextItem.pluginId &&
        item.capabilityId === nextItem.capabilityId
    )
    if (exactIdx >= 0) {
      const prev = this.currentTurnProvenance[exactIdx]!
      const mergedUsd =
        nextItem.usdMicros !== undefined && nextItem.usdMicros > 0
          ? Math.max(prev.usdMicros ?? 0, nextItem.usdMicros)
          : prev.usdMicros
      this.currentTurnProvenance[exactIdx] = sanitizeCapabilityProvenanceItem({
        ...nextItem,
        ...(mergedUsd !== undefined && mergedUsd > 0 ? { usdMicros: mergedUsd } : {})
      })
      return
    }
    this.recordCapabilityProvenance(nextItem)
  }

  recordCapabilityProvenance(item: CapabilityProvenanceItem): void {
    const safeItem = sanitizeCapabilityProvenanceItem(item)
    if (this.currentTurnProvenance.some((existing) => existing.pillLabel === safeItem.pillLabel)) {
      return
    }
    this.currentTurnProvenance.push(safeItem)
  }

  finalizeTurnProvenance(): ReadonlyArray<CapabilityProvenanceItem> {
    const finalized: ReadonlyArray<CapabilityProvenanceItem> = sanitizeCapabilityProvenanceList(
      this.currentTurnProvenance
    ) ?? [{ kind: "weights-only", pillLabel: "weights-only" }]
    this.lastTurnProvenance = finalized
    return finalized
  }

  resetSessionProvenance(): void {
    this.currentTurnProvenance = []
    this.lastTurnProvenance = []
    this.settledTurnUsdMicrosByCapKey.clear()
    this.settledReceiptIdsInTurn.clear()
  }

  getCurrentTurnProvenance(): ReadonlyArray<CapabilityProvenanceItem> {
    return [...this.currentTurnProvenance]
  }

  getLastTurnProvenance(): ReadonlyArray<CapabilityProvenanceItem> {
    return this.lastTurnProvenance
  }

  executePluginsSlashCommand(rawArgs: string): {
    readonly text: string
    readonly openModal?: "plugins" | undefined
    readonly modalArgs?: string | undefined
    readonly mutated: boolean
  } {
    const trimmed = rawArgs.trim()
    const chunks: Array<string> = []
    if (trimmed.length === 0) {
      runPluginCli(["plugin", "list"], {
        cwd: this.options.getCwd(),
        ...(this.options.homeDir !== undefined ? { homeDir: this.options.homeDir } : {}),
        ...(this.options.pluginsRootDir !== undefined
          ? { pluginsRootDir: this.options.pluginsRootDir }
          : {}),
        writeStdout: (c) => chunks.push(c),
        writeStderr: (c) => chunks.push(c)
      })
      return {
        text:
          chunks.join("").trim() ||
          "No plugins installed. Use /plugins install <dir> or /plugin-studio.",
        openModal: "plugins",
        mutated: false
      }
    }
    const argv = trimmed.split(/\s+/).filter(Boolean)
    const sub = argv[0]?.toLowerCase() ?? ""
    const exitCode = runPluginCli(["plugin", ...argv], {
      cwd: this.options.getCwd(),
      ...(this.options.homeDir !== undefined ? { homeDir: this.options.homeDir } : {}),
      ...(this.options.pluginsRootDir !== undefined
        ? { pluginsRootDir: this.options.pluginsRootDir }
        : {}),
      writeStdout: (c) => chunks.push(c),
      writeStderr: (c) => chunks.push(c)
    })
    const mutated =
      exitCode === 0 &&
      (sub === "install" ||
        sub === "add" ||
        sub === "publish" ||
        sub === "promote" ||
        sub === "enable" ||
        sub === "disable" ||
        sub === "reset-defaults" ||
        sub === "reset" ||
        sub === "approve" ||
        sub === "remove" ||
        sub === "uninstall" ||
        sub === "rm")
    if (mutated) {
      this.reload()
    }
    return {
      text: chunks.join("").trim() || `Plugin command '${sub}' completed (exit ${exitCode}).`,
      mutated
    }
  }

  getActiveStudioDraft(): PluginStudioDraftSession | undefined {
    return this.activeStudioDraft && !this.activeStudioDraft.isDisposed()
      ? this.activeStudioDraft
      : undefined
  }

  executeSyncStudioSlashCommand(rawArgs: string): StudioWorkflowCommandOutcome | undefined {
    const tokens = rawArgs.trim().split(/\s+/).filter(Boolean)
    const sub = tokens[0]?.toLowerCase() ?? ""
    if (sub === "status") {
      const draft = this.getActiveStudioDraft()
      if (!draft) {
        return {
          kind: "status",
          text:
            "Plugin Studio: no active scratch draft.\n" +
            "Usage: /plugin-studio [namespace/name] [--tier data|declarative|sandboxed-mod] <workflow summary>\n" +
            "       /plugin-studio confirm <scratchDigest> | discard | status"
        }
      }
      return {
        kind: "status",
        draft,
        actionCardTuiNode: draft.actionCardTuiNode,
        text: formatStudioDraftText(draft)
      }
    }
    if (sub === "discard" || sub === "cancel") {
      const draft = this.getActiveStudioDraft()
      if (!draft) {
        return { kind: "discarded", text: "No active Plugin Studio scratch draft to discard." }
      }
      const pluginId = draft.manifest.pluginId
      draft.discardScratch()
      this.activeStudioDraft = undefined
      return {
        kind: "discarded",
        text: `Discarded scratch draft for ${pluginId} (0 live plugin files written).`
      }
    }
    if (sub === "confirm" || sub === "install") {
      const draft = this.getActiveStudioDraft()
      if (!draft) {
        return {
          kind: "error",
          text: "No active Plugin Studio scratch draft to confirm. Run /plugin-studio <workflow> first."
        }
      }
      const requestedDigest = tokens[1]?.trim() || draft.scratchDigest
      try {
        const installed = draft.confirmInstall(requestedDigest, {
          ...(this.options.homeDir !== undefined ? { homeDir: this.options.homeDir } : {}),
          ...(this.options.pluginsRootDir !== undefined
            ? { pluginsRootDir: this.options.pluginsRootDir }
            : {})
        })
        draft.discardScratch()
        this.activeStudioDraft = undefined
        this.reload()
        return {
          kind: "confirmed",
          text: `Installed and enabled ${installed.snapshot.pluginId}@${installed.snapshot.version} (digest ${installed.snapshot.releaseDigest.slice(0, 12)}, ${formatUsdMicrosExact(installed.snapshot.pricing.priceUsdMicros)}).`
        }
      } catch (err) {
        return { kind: "error", text: err instanceof Error ? err.message : String(err) }
      }
    }
    return undefined
  }

  async runStudioDraftAsync(rawInput: string): Promise<StudioWorkflowCommandOutcome> {
    const parsed = parsePluginStudioCommand(
      rawInput.trim().startsWith("/") || isPluginStudioWorkflowTrigger(rawInput)
        ? rawInput
        : `/plugin-studio ${rawInput}`
    )
    this.activeStudioDraft?.discardScratch()
    this.activeStudioDraft = undefined
    try {
      const draft = await runPluginRuntimeBoundary(
        draftPluginInStudioScratchEffect({
          sessionId: this.options.sessionId,
          ...(parsed.namespace ? { namespace: parsed.namespace } : {}),
          ...(parsed.name ? { name: parsed.name } : {}),
          ...(parsed.trustTier ? { trustTier: parsed.trustTier } : {}),
          workflowSummary: parsed.workflowSummary,
          cwd: this.options.getCwd(),
          ...(this.options.homeDir !== undefined ? { homeDir: this.options.homeDir } : {}),
          ...(this.options.pluginsRootDir !== undefined
            ? { pluginsRootDir: this.options.pluginsRootDir }
            : {})
        })
      )
      this.activeStudioDraft = draft
      return {
        kind: "drafted",
        draft,
        actionCardTuiNode: draft.actionCardTuiNode,
        text: formatStudioDraftText(draft)
      }
    } catch (err) {
      return {
        kind: "error",
        text: `Plugin Studio draft failed: ${err instanceof Error ? err.message : String(err)}`
      }
    }
  }

  disposeSync(): void {
    if (this.disposed) return
    this.disposed = true
    this.unsubscribeReceiptListener?.()
    this.unsubscribeReceiptListener = undefined
    this.unsubscribeWalletPolicyListener?.()
    this.unsubscribeWalletPolicyListener = undefined
    this.revocationSubscriber.stop()
    this.activeStudioDraft?.discardScratch()
    this.activeStudioDraft = undefined
    for (const table of this.activeHandleTables.keys()) {
      table.revokeAll("scope_closed")
    }
    this.activeHandleTables.clear()
    this.activeSleepSignals.clear()
    this.extractedPdfAttachments.clear()
    if (this.cliShimBroker) {
      const broker = this.cliShimBroker
      const shimDir = this.cliShimDir
      this.cliShimBroker = undefined
      this.cliShimDir = undefined
      void broker.close().finally(() => {
        if (shimDir) fs.rmSync(shimDir, { recursive: true, force: true })
      })
    }
    if (this.modWorkerSupervisor) {
      const sup = this.modWorkerSupervisor
      this.modWorkerSupervisor = undefined
      void runPluginRuntimeBoundary(sup.closeEffect)
    }
  }

  async disposeAsync(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    this.unsubscribeReceiptListener?.()
    this.unsubscribeReceiptListener = undefined
    this.unsubscribeWalletPolicyListener?.()
    this.unsubscribeWalletPolicyListener = undefined
    this.revocationSubscriber.stop()
    this.activeStudioDraft?.discardScratch()
    this.activeStudioDraft = undefined
    for (const table of this.activeHandleTables.keys()) {
      table.revokeAll("scope_closed")
    }
    this.activeHandleTables.clear()
    this.activeSleepSignals.clear()
    this.extractedPdfAttachments.clear()
    if (this.cliShimBroker) {
      const broker = this.cliShimBroker
      const shimDir = this.cliShimDir
      this.cliShimBroker = undefined
      this.cliShimDir = undefined
      await broker.close()
      if (shimDir) fs.rmSync(shimDir, { recursive: true, force: true })
    }
    if (this.modWorkerSupervisor) {
      const sup = this.modWorkerSupervisor
      this.modWorkerSupervisor = undefined
      await runPluginRuntimeBoundary(sup.closeEffect)
    }
  }
}

export function formatStudioDraftText(draft: PluginStudioDraftSession): string {
  const verdict = draft.evaluation.receipt.verdict
  const delta = (draft.evaluation.receipt.reach.wald.mean * 100).toFixed(1)
  const priceLabel = formatUsdMicrosExact(draft.manifest.pricing?.priceUsdMicros ?? 0)
  return [
    `Plugin Studio Scratch Draft (${draft.readyToInstall ? "READY" : "BLOCKED"} · 0 live files written):`,
    `  Plugin:      ${draft.manifest.pluginId}@${draft.manifest.version} (tier: ${draft.manifest.trustTier}, ${priceLabel})`,
    `  Scratch:     ${draft.scratchPluginDir}`,
    `  Digest:      ${draft.scratchDigest}`,
    `  Psionic Gym: validate=${draft.validation.ok ? "PASS" : "FAIL"} · eval=${verdict} (delta ${delta}%)`,
    draft.readyToInstall
      ? `  Confirm:     /plugin-studio confirm ${draft.scratchDigest}   (or /plugin-studio discard)`
      : "  Discard:     /plugin-studio discard"
  ].join("\n")
}
