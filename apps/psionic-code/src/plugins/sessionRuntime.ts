/**
 * Stage 7 (`PLG-01`..`PLG-06`, `#14928`–`#14934`) — Live `ChatSession` Plugin Runtime.
 *
 * Bridges:
 *   - `reconcilePlugins` + `admitSessionPlugins` (session-pinned `AdmittedSessionPin`)
 *   - `FiveTierManagedPolicyEngine` (Tier-2 plugin rule clamping + `.psionic/` `hook_write_deny`)
 *   - `ModWorkerSupervisor` + `CapabilityProjectionRegistry` + `PluginRevocationSubscriber` (`onEvictPlugin` -> `evictPluginEffect`)
 *   - `PluginCliShimBroker` (`onPsiInvoke` -> `createPsiCapShimDispatcher`)
 *   - `WorkspaceMcpBudget` + turn-level `CapabilityProvenanceItem[]` (`weights-only` default)
 *   - `/plugins` & `/plugin-studio` (`0` live writes to `~/.openagents/plugins/` or `.psionic/` until `confirmInstall(scratchDigest)`)
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  createModWorkerSupervisor,
  type ModWorkerSupervisor
} from "@openagentsinc/agent/plugin/modWorker.ts"
import {
  createCapabilityProjectionRegistry,
  defineAdmittedCapability,
  type AdmittedCapabilityDefinition,
  type CapabilityProjectionRegistry
} from "@openagentsinc/agent/plugin/opaqueHandles.ts"
import {
  PluginRevocationSubscriber,
  type RevocationFeedFetcher
} from "@openagentsinc/agent/plugin/revocationSubscriber.ts"
import {
  startPluginCliShimBroker,
  type PluginCliShimBrokerHandle
} from "@openagentsinc/agent/sandbox/pluginCliShim.ts"
import {
  formatCapabilityProvenancePill,
  formatUsdMicrosExact,
  normalizePluginCapabilities,
  type CapabilityProvenanceItem,
  type ResolvedPluginSnapshot
} from "@openagentsinc/shared/plugin-vnext.ts"
import { Context, Effect, Schema } from "effect"
import type { PermissionRule } from "../chat/permissions.ts"
import {
  FiveTierManagedPolicyEngine,
  type EnterpriseManagedPolicy
} from "../policy/managedPolicy.ts"
import { WorkspaceMcpBudget } from "../systemone/toolSurface.ts"
import type { TuiNode } from "../tui/pluginSlots.ts"
import { createPsiCapShimDispatcher } from "./capCli.ts"
import { runPluginCli } from "./cliController.ts"
import {
  draftPluginInStudioScratchEffect,
  isPluginStudioWorkflowTrigger,
  parsePluginStudioCommand,
  type PluginStudioDraftSession
} from "./eval/studio.ts"
import {
  reconcilePlugins,
  type ReconciledPluginCatalog,
  type ReconciledPluginEntry
} from "./reconciler.ts"
import { admitSessionPlugins, type AdmittedSessionPin } from "./trustStore.ts"

const runPluginRuntimeBoundary = Effect.runPromiseWith(Context.empty())
const AnyJsonRecordSchema = Schema.Record(Schema.String, Schema.Json)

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
  readonly revocationPollIntervalMs?: number | undefined
  readonly trustedCuratorPubkeys?: ReadonlyArray<string> | undefined
}

function isAllowedRevocationFeedUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol === "https:") return true
    if (parsed.protocol === "http:") {
      const host = parsed.hostname.toLowerCase()
      return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]"
    }
    return false
  } catch {
    return false
  }
}

function makeDefaultRevocationFeedFetcher(): RevocationFeedFetcher {
  return async ({ feedUrl, ifNoneMatch }) => {
    if (!isAllowedRevocationFeedUrl(feedUrl)) {
      return { status: 400 }
    }
    const headers: Record<string, string> = { accept: "application/json" }
    if (ifNoneMatch) {
      headers["if-none-match"] = ifNoneMatch
    }
    const res = await fetch(feedUrl, { method: "GET", headers })
    const etag = res.headers.get("etag")
    if (res.status === 304) {
      return { status: 304, ...(etag ? { etag } : {}) }
    }
    const bodyText = await res.text()
    return {
      status: res.status,
      ...(etag ? { etag } : {}),
      bodyText
    }
  }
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
  private capabilityRegistry: CapabilityProjectionRegistry
  private cliShimBroker: PluginCliShimBrokerHandle | undefined
  private cliShimDir: string | undefined
  private cliShimBrokerPromise: Promise<PluginCliShimBrokerHandle> | undefined
  public readonly capabilityBudget: WorkspaceMcpBudget
  private currentTurnProvenance: Array<CapabilityProvenanceItem> = []
  private lastTurnProvenance: ReadonlyArray<CapabilityProvenanceItem> = []
  private activeStudioDraft: PluginStudioDraftSession | undefined
  private disposed = false

  constructor(options: PluginSessionRuntimeOptions) {
    this.options = options
    this.capabilityBudget = new WorkspaceMcpBudget()
    this.capabilityRegistry = createCapabilityProjectionRegistry([], {
      workspaceRoot: options.getCwd()
    })
    this.policyEngine = this.buildPolicyEngine()
    const configuredFeedUrl =
      options.revocationFeedUrl?.trim() ||
      process.env["PSIONIC_PLUGIN_REVOCATION_URL"]?.trim() ||
      undefined
    const effectiveFetcher =
      options.revocationFetcher ??
      (configuredFeedUrl ? makeDefaultRevocationFeedFetcher() : undefined)
    this.revocationSubscriber = new PluginRevocationSubscriber({
      ...(options.revocationRelayUrls ? { relayUrls: options.revocationRelayUrls } : {}),
      ...(options.trustedCuratorPubkeys
        ? { trustedCuratorPubkeys: options.trustedCuratorPubkeys }
        : {}),
      ...(configuredFeedUrl ? { revocationFeedUrl: configuredFeedUrl } : {}),
      ...(effectiveFetcher ? { revocationFetcher: effectiveFetcher } : {}),
      ...(options.revocationPollIntervalMs !== undefined
        ? { pollIntervalMs: options.revocationPollIntervalMs }
        : {}),
      onEvictPlugin: (pluginId) => {
        const cleanId = pluginId.trim().toLowerCase()
        this.evictedPluginIds.add(cleanId)
        this.cliShimBroker?.revokePluginShims(cleanId)
        this.options.onPluginsChanged?.(this.getAdmittedEntries())
        if (this.modWorkerSupervisor) {
          return this.modWorkerSupervisor.evictPluginEffect(cleanId, "manual_revocation").pipe(
            Effect.asVoid
          )
        }
      }
    })
    if (!options.skipPlugins) {
      this.reload()
      if (
        configuredFeedUrl !== undefined ||
        options.revocationFetcher !== undefined ||
        (options.revocationRelayUrls?.length ?? 0) > 0
      ) {
        this.revocationSubscriber.start()
      }
    }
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
    const nextCatalog = reconcilePlugins({
      cwd,
      ...(this.options.homeDir !== undefined ? { homeDir: this.options.homeDir } : {}),
      ...(this.options.pluginsRootDir !== undefined
        ? { pluginsRootDir: this.options.pluginsRootDir }
        : {})
    })
    this.catalog = nextCatalog
    for (const snap of nextCatalog.effectiveSnapshots) {
      this.revocationSubscriber.registerPluginAuthority({
        pluginId: snap.pluginId,
        releaseDigest: snap.releaseDigest,
        authorPubkey: snap.signerPubkey ?? "",
        snapshot: snap
      })
    }
    const unblockedSnapshots = nextCatalog.effectiveSnapshots.filter(
      (snap) =>
        !this.evictedPluginIds.has(snap.pluginId.toLowerCase()) &&
        !this.revocationSubscriber.isPluginReleaseBlocked(snap.pluginId, snap.releaseDigest)
    )
    this.admittedPin = admitSessionPlugins({
      sessionId: this.options.sessionId,
      snapshots: unblockedSnapshots,
      prevDigest: this.admittedPin?.nipRunRecord.eventId ?? null
    })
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
    return this.catalog.entries.filter((entry) => admittedSet.has(entry.effectiveSnapshot.pluginId))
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
        workspaceRoot: this.options.getCwd()
      })
    }
    const supervisor = this.modWorkerSupervisor
    const definitions: Array<AdmittedCapabilityDefinition<any, any>> = []
    for (const entry of modEntries) {
      const caps = normalizePluginCapabilities(entry.effectiveSnapshot.capabilities)
      for (const modSlot of caps.mods) {
        const entryPath = path.join(entry.blobDir!, ...modSlot.entry.split("/"))
        if (!fs.existsSync(entryPath) || !fs.statSync(entryPath).isFile()) continue
        const code = fs.readFileSync(entryPath, "utf8")
        const modKey =
          caps.mods.length === 1
            ? entry.effectiveSnapshot.pluginId
            : `${entry.effectiveSnapshot.pluginId}#${modSlot.id}`
        const regExit = await runPluginRuntimeBoundary(
          Effect.result(supervisor.registerModEffect({ pluginId: modKey, code }))
        )
        if (regExit._tag === "Failure") continue
        for (const tool of regExit.success.tools) {
          definitions.push(
            defineAdmittedCapability({
              pluginId: entry.effectiveSnapshot.pluginId,
              namespace: entry.effectiveSnapshot.namespace,
              name: tool.name,
              description:
                tool.description ||
                `Capability ${entry.effectiveSnapshot.namespace}.${tool.name}`,
              inputSchema: AnyJsonRecordSchema,
              pricing: {
                priceMsat: entry.effectiveSnapshot.pricing.priceMsat,
                priceUsdMicros: entry.effectiveSnapshot.pricing.priceUsdMicros
              },
              execute: (args, ctx) =>
                supervisor
                  .invokeModToolEffect({
                    pluginId: modKey,
                    toolName: tool.name,
                    args,
                    handles: ctx.handles
                  })
                  .pipe(
                    Effect.map((out) => {
                      const shortDigest = entry.effectiveSnapshot.releaseDigest.slice(0, 8)
                      this.recordCapabilityProvenance({
                        kind: "tool",
                        pillLabel: `tool:${entry.effectiveSnapshot.pluginId}.${tool.name}@${shortDigest}`,
                        pluginId: entry.effectiveSnapshot.pluginId,
                        capabilityId: tool.name,
                        shortDigest,
                        usdMicros: entry.effectiveSnapshot.pricing.priceUsdMicros
                      })
                      return (out ?? null) as Schema.Json
                    }),
                    Effect.mapError((err) => err.message)
                  )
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
          await broker.registerShim({
            pluginId: entry.effectiveSnapshot.pluginId,
            slot,
            ...(entry.grant ? { grant: entry.grant } : {})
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
  }

  recordCapabilityProvenance(item: CapabilityProvenanceItem): void {
    const pill = formatCapabilityProvenancePill(item)
    if (this.currentTurnProvenance.some((existing) => formatCapabilityProvenancePill(existing) === pill)) {
      return
    }
    this.currentTurnProvenance.push(item)
  }

  finalizeTurnProvenance(): ReadonlyArray<CapabilityProvenanceItem> {
    const finalized: ReadonlyArray<CapabilityProvenanceItem> =
      this.currentTurnProvenance.length > 0
        ? [...this.currentTurnProvenance]
        : [{ kind: "weights-only", pillLabel: "weights-only" }]
    this.lastTurnProvenance = finalized
    return finalized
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
        text: chunks.join("").trim() || "No plugins installed. Use /plugins install <dir> or /plugin-studio.",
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
        sub === "enable" ||
        sub === "disable" ||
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
        return {
          kind: "error",
          text: err instanceof Error ? err.message : String(err)
        }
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
    this.revocationSubscriber.stop()
    this.activeStudioDraft?.discardScratch()
    this.activeStudioDraft = undefined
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
    this.revocationSubscriber.stop()
    this.activeStudioDraft?.discardScratch()
    this.activeStudioDraft = undefined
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
