/**
 * Curated `psionic-defaults` First-Party Plugin Catalog (`TC-05`, `#14958`).
 *
 * Registers the 5 extracted non-core tool groups under `plugins/first-party/`:
 *   1. `psionic/oa-image-gen`  (`generate_image`)
 *   2. `psionic/oa-notebooks`  (`notebook_read`, `notebook_edit`)
 *   3. `psionic/oa-pdf`        (`read_pdf`)
 *   4. `psionic/oa-scheduler`  (`cron_create`, `cron_list`, `cron_delete`, `sleep`)
 *   5. `psionic/oa-containers` (`container_logs`, `read_image`, `vnc_screenshot`, `vnc_action`)
 *
 * Strictly `<= 250` LOC and 100% decoupled from `plugins/first-party/*` static module imports
 * so `src/cli.ts` cold-start and bundle graphs carry `0` plugin source modules.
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
  approvePluginCapability,
  installPluginFromDirectory,
  type InstallPluginOptions,
  type InstallPluginResult,
  type ReconciledPluginEntry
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

export {
  MAX_SLEEP_SECONDS,
  SleepWakeupBus,
  type SleepWakeupEvent,
  type SleepWakeupSource
}

export const DEFAULT_FIRST_PARTY_PLUGIN_SPECS = [
  {
    pluginId: "psionic/oa-image-gen",
    dirName: "oa-image-gen",
    releaseDigest: "4e1bd307bfb750e028ba75955bcac1151be9f09d601e7dad53d9f6f7c38f2ca6",
    tools: [GENERATE_IMAGE_TOOL_NAME]
  },
  {
    pluginId: "psionic/oa-notebooks",
    dirName: "oa-notebooks",
    releaseDigest: "ce495bc4a01d3ff879d447c1e243c9c63ffe263404b27090f0a10be15c2bf72b",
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
    tools: [
      CONTAINER_LOGS_TOOL_NAME,
      READ_IMAGE_TOOL_NAME,
      VNC_SCREENSHOT_TOOL_NAME,
      VNC_ACTION_TOOL_NAME
    ]
  }
] as const

export type DefaultFirstPartyPluginId = (typeof DEFAULT_FIRST_PARTY_PLUGIN_SPECS)[number]["pluginId"]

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
    if (fs.existsSync(path.join(cand, "oa-notebooks", "openagents-plugin.json"))) {
      return cand
    }
  }
  return candidates[0]!
}

export function resolveDefaultFirstPartyPluginDir(idOrSlug: string): string | undefined {
  const clean = idOrSlug.trim().toLowerCase()
  const normalized = clean.startsWith("psionic/") ? clean : `psionic/${clean}`
  const spec = DEFAULT_FIRST_PARTY_PLUGIN_SPECS.find((s) => s.pluginId === normalized)
  if (!spec) return undefined
  const dir = path.join(resolveBundledFirstPartyRootDir(), spec.dirName)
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
      manifest,
      releaseDigest,
      sourceFormat: "openagents-v2",
      quarantineState: { status: "clean", pendingItems: [] }
    })
    out.push({
      catalogSlug: "psionic-defaults",
      pluginId: spec.pluginId,
      sourceDir,
      manifest,
      releaseDigest,
      snapshot,
      toolNames: spec.tools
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
  const sourceDir = resolveDefaultFirstPartyPluginDir(pluginIdOrSlug)
  if (!sourceDir) {
    throw new Error(`Unknown psionic-defaults first-party plugin '${pluginIdOrSlug}'.`)
  }
  const installed = installPluginFromDirectory(sourceDir, {
    ...options,
    origin: "local",
    allowUnsignedLocal: true
  })
  if (options.approveCapabilities !== false) {
    const caps = normalizePluginCapabilities(installed.snapshot.capabilities)
    for (const mod of caps.mods) {
      approvePluginCapability(
        buildQuarantineCapabilityKey(installed.snapshot.pluginId, "mod", mod.id),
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
