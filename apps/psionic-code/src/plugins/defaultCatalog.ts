/**
 * Curated `psionic-defaults` First-Party & Gym-Promoted Plugin Catalog (`TC-05` `#14958`, `TC-06` `#14959`).
 * Strictly `<= 250` LOC and `0` static `plugins/first-party/*` imports.
 */
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import {
  MAX_SLEEP_SECONDS,
  SleepWakeupBus,
  type SleepWakeupEvent,
  type SleepWakeupSource
} from "../runtime/sleepWakeupBus.ts"
import { computeDirectoryReleaseDigest } from "./blobStore.ts"
import {
  buildQuarantineCapabilityKey,
  loadPluginManifestFile,
  normalizePluginCapabilities,
  normalizePluginManifestToSnapshot,
  resolvePluginManifestPath,
  type PluginManifestV2,
  type ResolvedPluginSnapshot
} from "./manifest.ts"
import {
  CONTAINER_LOGS_TOOL_NAME,
  CRON_CREATE_TOOL_NAME,
  CRON_DELETE_TOOL_NAME,
  CRON_LIST_TOOL_NAME,
  DEFAULT_FIRST_PARTY_PLUGIN_SPECS,
  GENERATE_IMAGE_TOOL_NAME,
  NOTEBOOK_EDIT_TOOL_NAME,
  NOTEBOOK_READ_TOOL_NAME,
  READ_IMAGE_TOOL_NAME,
  READ_PDF_TOOL_NAME,
  SLEEP_TOOL_NAME,
  SOVEREIGN_CONSULT_AGENT_TOOL_NAME,
  SOVEREIGN_DISCOVER_AGENTS_TOOL_NAME,
  SOVEREIGN_RELAY_HEALTH_TOOL_NAME,
  SOVEREIGN_SPAWN_AGENT_TOOL_NAME,
  SOVEREIGN_X402_QUOTE_TOOL_NAME,
  VNC_ACTION_TOOL_NAME,
  VNC_SCREENSHOT_TOOL_NAME,
  listHydratedPromotedCatalogItems,
  loadPromotedDefaultsRecords,
  recordPromotedDefaultPlugin,
  resolvePromotedDefaultPluginRecord,
  type FirstPartyPluginCatalogSpec,
  type PersistedPromotedDefaultRecord
} from "./promotedDefaultsCatalog.ts"
import type { QuarantineOptions } from "./quarantine.ts"
import {
  approvePluginCapability,
  installPluginFromDirectory,
  type InstallPluginOptions,
  type InstallPluginResult,
  type ReconciledPluginEntry
} from "./reconciler.ts"
import { setHostPluginEnablement } from "./trustStore.ts"

export {
  CONTAINER_LOGS_TOOL_NAME,
  CRON_CREATE_TOOL_NAME,
  CRON_DELETE_TOOL_NAME,
  CRON_LIST_TOOL_NAME,
  DEFAULT_FIRST_PARTY_PLUGIN_SPECS,
  GENERATE_IMAGE_TOOL_NAME,
  MAX_SLEEP_SECONDS,
  NOTEBOOK_EDIT_TOOL_NAME,
  NOTEBOOK_READ_TOOL_NAME,
  READ_IMAGE_TOOL_NAME,
  READ_PDF_TOOL_NAME,
  SLEEP_TOOL_NAME,
  SOVEREIGN_CONSULT_AGENT_TOOL_NAME,
  SOVEREIGN_DISCOVER_AGENTS_TOOL_NAME,
  SOVEREIGN_RELAY_HEALTH_TOOL_NAME,
  SOVEREIGN_SPAWN_AGENT_TOOL_NAME,
  SOVEREIGN_X402_QUOTE_TOOL_NAME,
  SleepWakeupBus,
  VNC_ACTION_TOOL_NAME,
  VNC_SCREENSHOT_TOOL_NAME,
  loadPromotedDefaultsRecords,
  recordPromotedDefaultPlugin,
  type FirstPartyPluginCatalogSpec,
  type PersistedPromotedDefaultRecord,
  type SleepWakeupEvent,
  type SleepWakeupSource
}

export type DefaultFirstPartyPluginId = string

export interface DefaultCatalogPluginEntry {
  readonly catalogSlug: "psionic-defaults"
  readonly pluginId: DefaultFirstPartyPluginId
  readonly sourceDir: string
  readonly manifest: PluginManifestV2
  readonly releaseDigest: string
  readonly snapshot: ResolvedPluginSnapshot
  readonly toolNames: ReadonlyArray<string>
}

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url))
let cachedBundledEntries: ReadonlyArray<DefaultCatalogPluginEntry> | undefined

export function resolveBundledFirstPartyRootDir(): string {
  const candidates = [
    path.resolve(MODULE_DIR, "../../plugins/first-party"),
    path.resolve(MODULE_DIR, "../plugins/first-party"),
    path.resolve(process.cwd(), "apps/psionic-code/plugins/first-party"),
    path.resolve(process.cwd(), "plugins/first-party")
  ]
  for (const cand of candidates) {
    if (fs.existsSync(path.join(cand, "oa-notebooks", "openagents-plugin.json"))) return cand
  }
  return candidates[0]!
}

export function resolveDefaultFirstPartyPluginDir(
  idOrSlug: string,
  options: QuarantineOptions = {}
): string | undefined {
  const clean = idOrSlug.trim().toLowerCase()
  const promoted = resolvePromotedDefaultPluginRecord(clean, options)
  if (promoted) return promoted.sourceDir
  const normalized = clean.startsWith("psionic/")
    ? clean
    : clean.includes("/")
      ? clean
      : `psionic/${clean}`
  if (!normalized.startsWith("psionic/")) return undefined
  const spec = DEFAULT_FIRST_PARTY_PLUGIN_SPECS.find((s) => s.pluginId === normalized)
  const slug = spec ? spec.dirName : normalized.slice("psionic/".length)
  if (!/^[a-z0-9-]+$/.test(slug)) return undefined
  const dir = path.join(resolveBundledFirstPartyRootDir(), slug)
  return fs.existsSync(path.join(dir, "openagents-plugin.json")) ? dir : undefined
}

export function listDefaultFirstPartyCatalog(
  options: QuarantineOptions = {}
): ReadonlyArray<DefaultCatalogPluginEntry> {
  if (!cachedBundledEntries) {
    const root = resolveBundledFirstPartyRootDir()
    const base: Array<DefaultCatalogPluginEntry> = []
    for (const spec of DEFAULT_FIRST_PARTY_PLUGIN_SPECS) {
      const sourceDir = path.join(root, spec.dirName)
      const manifestPath = resolvePluginManifestPath(sourceDir)
      if (!manifestPath) continue
      const manifest = loadPluginManifestFile(manifestPath, { allowLegacyV1: false })
      const releaseDigest = computeDirectoryReleaseDigest(sourceDir).releaseDigest
      const snapshot = normalizePluginManifestToSnapshot({
        manifest,
        releaseDigest,
        sourceFormat: "openagents-v2",
        quarantineState: { status: "clean", pendingItems: [] }
      })
      base.push({
        catalogSlug: "psionic-defaults",
        pluginId: spec.pluginId,
        sourceDir,
        manifest,
        releaseDigest,
        snapshot,
        toolNames: spec.tools
      })
    }
    cachedBundledEntries = base
  }
  const promoted = listHydratedPromotedCatalogItems(options)
  if (promoted.length === 0) return cachedBundledEntries
  const seen = new Set(cachedBundledEntries.map((e) => e.pluginId))
  return [...cachedBundledEntries, ...promoted.filter((p) => !seen.has(p.pluginId))]
}

export function buildUninstalledDefaultCatalogEntries(
  existingPluginIds: ReadonlySet<string>,
  options: QuarantineOptions = {}
): ReadonlyArray<ReconciledPluginEntry> {
  return listDefaultFirstPartyCatalog(options)
    .filter((item) => !existingPluginIds.has(item.pluginId))
    .map((item) => ({
      snapshot: item.snapshot,
      effectiveSnapshot: item.snapshot,
      installed: false,
      enabled: false,
      decidingScope: "default" as const,
      blobDir: null,
      integrityOk: true,
      grant: null,
      discoveryScope: "admin" as const,
      ignoredExecutableEntrypoints: []
    }))
}

export function installDefaultFirstPartyPlugin(
  pluginIdOrSlug: string,
  options: InstallPluginOptions & {
    readonly enable?: boolean | undefined
    readonly approveCapabilities?: boolean | undefined
  } = {}
): InstallPluginResult {
  const promoted = resolvePromotedDefaultPluginRecord(pluginIdOrSlug, options)
  const sourceDir =
    promoted?.sourceDir ?? resolveDefaultFirstPartyPluginDir(pluginIdOrSlug, options)
  if (!sourceDir)
    throw new Error(`Unknown psionic-defaults first-party plugin '${pluginIdOrSlug}'.`)
  const installed = installPluginFromDirectory(sourceDir, {
    ...options,
    origin: "local",
    allowUnsignedLocal: true,
    ...(promoted
      ? {
          expectedReleaseDigest: promoted.releaseDigest,
          nipExtCoord: promoted.nipExtCoord,
          nipCapCoord: promoted.nipCapCoord
        }
      : {})
  })
  if (options.approveCapabilities !== false) {
    const caps = normalizePluginCapabilities(installed.snapshot.capabilities)
    for (const mod of caps.mods) {
      approvePluginCapability(
        buildQuarantineCapabilityKey(installed.snapshot.pluginId, "mod", mod.id),
        { homeDir: options.homeDir, pluginsRootDir: options.pluginsRootDir }
      )
    }
    for (const shim of caps.cliShims) {
      approvePluginCapability(
        buildQuarantineCapabilityKey(installed.snapshot.pluginId, "cli-shim", shim.id),
        { homeDir: options.homeDir, pluginsRootDir: options.pluginsRootDir }
      )
    }
  }
  if (options.enable !== false) {
    setHostPluginEnablement(
      { pluginId: installed.snapshot.pluginId, scope: "user", enabled: true },
      { homeDir: options.homeDir, pluginsRootDir: options.pluginsRootDir }
    )
  }
  return installed
}
