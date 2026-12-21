/**
 * Curated `psionic-defaults` First-Party Plugin Catalog (`TC-05` `#14958`, `ZC-07` `#14975`, `ZC-08` `#14976`).
 * Strictly `<= 250` LOC and `0` static `plugins/first-party/*` imports.
 */
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { MAX_SLEEP_SECONDS, SleepWakeupBus, type SleepWakeupEvent, type SleepWakeupSource } from "../runtime/sleepWakeupBus.ts"
import { computeDirectoryReleaseDigest } from "./blobStore.ts"
import {
  buildQuarantineCapabilityKey, loadPluginManifestFile, normalizePluginCapabilities,
  normalizePluginManifestToSnapshot, resolvePluginManifestPath, type PluginManifestV2, type ResolvedPluginSnapshot
} from "./manifest.ts"
import {
  approvePluginCapability, installPluginFromDirectory,
  type InstallPluginOptions, type InstallPluginResult, type ReconciledPluginEntry
} from "./reconciler.ts"
import { setHostPluginEnablement } from "./trustStore.ts"

export const GENERATE_IMAGE_TOOL_NAME = "generate_image" as const
export const NOTEBOOK_READ_TOOL_NAME = "notebook_read" as const
export const NOTEBOOK_EDIT_TOOL_NAME = "notebook_edit" as const
export const READ_PDF_TOOL_NAME = "read_pdf" as const
export const CRON_CREATE_TOOL_NAME = "cron_create" as const
export const CRON_LIST_TOOL_NAME = "cron_list" as const
export const CRON_DELETE_TOOL_NAME = "cron_delete" as const
export const SLEEP_TOOL_NAME = "sleep" as const
export const CONTAINER_LOGS_TOOL_NAME = "container_logs" as const
export const READ_IMAGE_TOOL_NAME = "read_image" as const
export const VNC_SCREENSHOT_TOOL_NAME = "vnc_screenshot" as const
export const VNC_ACTION_TOOL_NAME = "vnc_action" as const
export const SOVEREIGN_RELAY_HEALTH_TOOL_NAME = "sovereign_relay_health" as const
export const SOVEREIGN_DISCOVER_AGENTS_TOOL_NAME = "sovereign_discover_agents" as const
export const SOVEREIGN_CONSULT_AGENT_TOOL_NAME = "sovereign_consult_agent" as const
export const SOVEREIGN_SPAWN_AGENT_TOOL_NAME = "sovereign_spawn_agent" as const
export const SOVEREIGN_X402_QUOTE_TOOL_NAME = "sovereign_x402_quote" as const

export { MAX_SLEEP_SECONDS, SleepWakeupBus, type SleepWakeupEvent, type SleepWakeupSource }

export interface FirstPartyPluginCatalogSpec {
  readonly pluginId: string
  readonly dirName: string
  readonly releaseDigest: string
  readonly tools: ReadonlyArray<string>
}

export const DEFAULT_FIRST_PARTY_PLUGIN_SPECS: ReadonlyArray<FirstPartyPluginCatalogSpec> = [
  {
    pluginId: "psionic/oa-image-gen",
    dirName: "oa-image-gen",
    releaseDigest: "bdb29a1cd3c496bf3982927a68dfcc826237a0d28c962717cba1071a2344c39d",
    tools: [GENERATE_IMAGE_TOOL_NAME]
  },
  {
    pluginId: "psionic/oa-notebooks",
    dirName: "oa-notebooks",
    releaseDigest: "ae25ba09e6d77695b0b57d4b6a41272edaa6d7dcdc2fad0989135588373eb200",
    tools: [NOTEBOOK_READ_TOOL_NAME, NOTEBOOK_EDIT_TOOL_NAME]
  },
  {
    pluginId: "psionic/oa-pdf",
    dirName: "oa-pdf",
    releaseDigest: "709ae6830258f8a0b25f788ec87c4595793cb21fbb7ef810d286c427ecd0c91c",
    tools: [READ_PDF_TOOL_NAME]
  },
  {
    pluginId: "psionic/oa-scheduler",
    dirName: "oa-scheduler",
    releaseDigest: "6b637c342912c32cbbe9a46324204c71450d843de241da9d3d4a78824e9bc270",
    tools: [CRON_CREATE_TOOL_NAME, CRON_LIST_TOOL_NAME, CRON_DELETE_TOOL_NAME, SLEEP_TOOL_NAME]
  },
  {
    pluginId: "psionic/oa-containers",
    dirName: "oa-containers",
    releaseDigest: "7f4a6e1c463b6e9ed0f9730995a765921f37ee951af8338069619d9aea84c166",
    tools: [CONTAINER_LOGS_TOOL_NAME, READ_IMAGE_TOOL_NAME, VNC_SCREENSHOT_TOOL_NAME, VNC_ACTION_TOOL_NAME]
  },
  {
    pluginId: "psionic/oa-sovereign",
    dirName: "oa-sovereign",
    releaseDigest: "972ec040b833d91fbd21fa4dd6e5b12f367036449a5124478f809c844db2b378",
    tools: [
      SOVEREIGN_RELAY_HEALTH_TOOL_NAME, SOVEREIGN_DISCOVER_AGENTS_TOOL_NAME,
      SOVEREIGN_CONSULT_AGENT_TOOL_NAME, SOVEREIGN_SPAWN_AGENT_TOOL_NAME, SOVEREIGN_X402_QUOTE_TOOL_NAME
    ]
  },
  ...(typeof __PSIONIC_FEATURE_TRACE_SELLER__ !== "undefined" && __PSIONIC_FEATURE_TRACE_SELLER__
    ? [{
        pluginId: "psionic/oa-trace-seller",
        dirName: "oa-trace-seller",
        releaseDigest: "977de2cb14e929cd0669bb06c82647a03b4d0bfae1498b8e45f5d0dcf1bcb46d",
        tools: [
          "dave_discover", "dave_negotiate", "dave_sell", "trace_seller_status", "trace_seller_scan",
          "trace_seller_prepare", "trace_seller_estimate", "trace_seller_sell", "spark_wallet_status", "spark_wallet_withdraw"
        ]
      }]
    : [])
]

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
let cachedCatalogEntries: ReadonlyArray<DefaultCatalogPluginEntry> | undefined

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

export function resolveDefaultFirstPartyPluginDir(idOrSlug: string): string | undefined {
  const clean = idOrSlug.trim().toLowerCase()
  const normalized = clean.startsWith("psionic/") ? clean : `psionic/${clean}`
  const spec = DEFAULT_FIRST_PARTY_PLUGIN_SPECS.find((s) => s.pluginId === normalized)
  const slug = spec ? spec.dirName : normalized.slice("psionic/".length)
  if (!/^[a-z0-9-]+$/.test(slug)) return undefined
  const dir = path.join(resolveBundledFirstPartyRootDir(), slug)
  return fs.existsSync(path.join(dir, "openagents-plugin.json")) ? dir : undefined
}

export function listDefaultFirstPartyCatalog(): ReadonlyArray<DefaultCatalogPluginEntry> {
  if (cachedCatalogEntries) return cachedCatalogEntries
  const root = resolveBundledFirstPartyRootDir()
  const out: Array<DefaultCatalogPluginEntry> = []
  for (const spec of DEFAULT_FIRST_PARTY_PLUGIN_SPECS) {
    const sourceDir = path.join(root, spec.dirName)
    const manifestPath = resolvePluginManifestPath(sourceDir)
    if (!manifestPath) continue
    const manifest = loadPluginManifestFile(manifestPath, { allowLegacyV1: false })
    const releaseDigest = computeDirectoryReleaseDigest(sourceDir).releaseDigest
    const snapshot = normalizePluginManifestToSnapshot({
      manifest, releaseDigest, sourceFormat: "openagents-v2", quarantineState: { status: "clean", pendingItems: [] }
    })
    out.push({
      catalogSlug: "psionic-defaults", pluginId: spec.pluginId, sourceDir,
      manifest, releaseDigest, snapshot, toolNames: spec.tools
    })
  }
  cachedCatalogEntries = out
  return out
}

export function buildUninstalledDefaultCatalogEntries(
  existingPluginIds: ReadonlySet<string>
): ReadonlyArray<ReconciledPluginEntry> {
  return listDefaultFirstPartyCatalog()
    .filter((item) => !existingPluginIds.has(item.pluginId))
    .map((item) => ({
      snapshot: item.snapshot, effectiveSnapshot: item.snapshot, installed: false, enabled: false,
      decidingScope: "default" as const, blobDir: null, integrityOk: true, grant: null,
      discoveryScope: "admin" as const, ignoredExecutableEntrypoints: []
    }))
}

export function installDefaultFirstPartyPlugin(
  pluginIdOrSlug: string,
  options: InstallPluginOptions & {
    readonly enable?: boolean | undefined
    readonly approveCapabilities?: boolean | undefined
  } = {}
): InstallPluginResult {
  const sourceDir = resolveDefaultFirstPartyPluginDir(pluginIdOrSlug)
  if (!sourceDir) throw new Error(`Unknown psionic-defaults first-party plugin '${pluginIdOrSlug}'.`)
  const installed = installPluginFromDirectory(sourceDir, { ...options, origin: "local", allowUnsignedLocal: true })
  if (options.approveCapabilities !== false) {
    const caps = normalizePluginCapabilities(installed.snapshot.capabilities)
    for (const mod of caps.mods) {
      approvePluginCapability(buildQuarantineCapabilityKey(installed.snapshot.pluginId, "mod", mod.id), {
        homeDir: options.homeDir, pluginsRootDir: options.pluginsRootDir
      })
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
